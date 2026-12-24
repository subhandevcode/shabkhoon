// gfx.js: the renderer. One lighting shader for everything (baked light + live sun + live point lights),
// two shadow maps, and the film-style finishing pass (light shafts, bloom, exposure, colour, grain).
import * as THREE from 'three';
import { Batch } from './batch.js';
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), { min, max, exp, pow } = Math;

export const TIERS = {   // px: render scale cap, tex: texture divider, ms: MSAA samples, sh: static shadow size, soft: blurred shadow edges
  ultra: { px: 1.5, tex: 1, ms: 4, sh: 4096, dsh: 1536, vol: 20, ao: 1, bloom: 1, dist: 220, soft: 1 },
  high: { px: 1, tex: 1, ms: 4, sh: 4096, dsh: 1024, vol: 14, ao: 1, bloom: 1, dist: 200, soft: 1 },
  medium: { px: .85, tex: 2, ms: 2, sh: 2048, dsh: 1024, vol: 8, ao: 0, bloom: 1, dist: 170, soft: 1 },
  basic: { px: .85, tex: 2, ms: 0, sh: 2048, dsh: 1024, vol: 0, ao: 0, bloom: 1, dist: 160, lite: 1 },   // lite: the short lighting and the compact picture format
  low: { px: .62, tex: 4, ms: 0, sh: 2048, dsh: 512, vol: 0, ao: 0, bloom: 1, dist: 140, lite: 1 },
};
export const ORDER = ['low', 'basic', 'medium', 'high', 'ultra'];
// The one graphics context of the page. null means the browser has 3D switched off.
export function openContext(canvas) {
  let why = ''; canvas.addEventListener('webglcontextcreationerror', e => { why = e.statusMessage || why; }, { once: true });
  for (const p of ['high-performance', 'default']) { try { const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: p }); if (gl && !gl.isContextLost()) return { gl, why }; } catch (e) { why = e.message; } }
  return { gl: null, why };
}
export function chipName(gl) { try { const e = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); } catch { return ''; } }
export function chooseTier(name, phone, gb = 8) { // start modestly: a smooth game matters more than one extra effect
  const n = name.toLowerCase(); let t = 'basic';
  if (/swiftshader|llvmpipe|software|basic render|warp/.test(n)) return 'low';
  if (phone) return /apple gpu|adreno.*(7[3-9]|8)\d/.test(n) ? 'basic' : 'low';
  if (/rtx|gtx 1[06][6-8]0|radeon (rx|pro) ?(5[6-9]|6[6-9]|7[6-9]|90)\d\d|arc.*[ab][57]\d0|apple m\d (pro|max|ultra)/.test(n)) t = 'high';
  else if (/geforce|gtx|quadro|radeon (rx|pro)|radeon.*[67][468]0m|iris.*xe|arc|apple m\d/.test(n)) t = 'medium';
  return gb <= 4 ? ORDER[Math.max(0, ORDER.indexOf(t) - 1)] : t;
}


// ---------------------------------------------------------------- shared GLSL
const COMMON = `
precision highp float; precision highp sampler2DShadow;
#define PI 3.14159265
float lum(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }`;

// A shadow lookup that never needs to know its neighbours. On Windows textureLod would become an instruction that Direct3D
// allows only outside loops and only in the fragment stage, so there it is written another way.
export const SHADOW = `
#ifdef D3D
#define SH(s,p) textureGrad(s,p,vec2(0.),vec2(0.))
#else
#define SH(s,p) textureLod(s,p,0.)
#endif
`;

const VERT = `
in vec3 position; in vec3 normal; in vec2 uv;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
#ifdef TINT
in vec4 color; centroid out vec4 vC;
#endif
#ifdef LM
in vec2 uv1; centroid out vec2 vL;
#endif
#ifdef VL
in vec3 light; centroid out vec3 vE;
#endif
#ifdef SKIN
in vec4 skinIndex; in vec4 skinWeight; uniform vec4 bq[24]; uniform vec3 bt[24];
vec3 qr(vec4 q, vec3 v){ return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v); }
#endif
#ifdef VIEWMODEL
uniform mat4 vmP;
#endif
out vec3 vW, vN; out vec2 vU;
void main(){
  vec3 p=position, n=normal;
  #ifdef SKIN
    vec3 q=vec3(0.), m=vec3(0.); for(int i=0;i<4;i++){ int b=int(skinIndex[i]+.5); float w=skinWeight[i]; if(w<.004) continue; q+=w*(qr(bq[b],p)+bt[b]); m+=w*qr(bq[b],n); } p=q; n=m;
  #endif
  vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz;
  #ifdef WORLDN
    vN=n;
  #else
    vN=mat3(modelMatrix)*n;
  #endif
  vU=uv;
  #ifdef TINT
    vC=color; vC.rgb*=2.;
  #endif
  #ifdef LM
    vL=uv1;
  #endif
  #ifdef VL
    vE=light;
  #endif
  #ifdef VIEWMODEL
    gl_Position=vmP*viewMatrix*w; gl_Position.z=gl_Position.z*.06-.94*gl_Position.w;
  #else
    gl_Position=projectionMatrix*viewMatrix*w;
  #endif
}`;

export const LIGHT = `
uniform sampler2DShadow sS, sD; uniform sampler2D tEnv;
layout(std140) uniform Light { mat4 mS, mD; vec4 uSun, uSunC, uEye, uFogC, uFogS, fogP, uMisc, uLog, plP[4], plC[4], plD[4]; }; // sent once per frame for all materials together
#define sunD uSun.xyz
#define sunC uSunC.xyz
#define eye uEye.xyz
#define fogC uFogC.xyz
#define fogS uFogS.xyz
#define shPx uMisc.xy
#define envK uMisc.z
#define eSky uMisc.w
#define lg uLog.xy
#define eK uLog.z
vec3 unlog(vec3 c){ c=clamp(c,0.,1.); return (exp2(c*(lg.y-lg.x)+lg.x)-exp2(lg.x))*eK; }
${SHADOW}#ifdef LITE
// The same picture for small graphics chips: one shadow lookup per map where the full version takes five and four, mirror
// images only on smooth or metal surfaces, and powers written as multiplications.
float shadow(vec3 w, vec3 n, float nl){
  vec3 p=(mS*vec4(w+n*(.03+.06*(1.-nl)),1.)).xyz; float s=any(lessThan(p.xy,vec2(0.)))||any(greaterThan(p.xy,vec2(1.)))?1.:SH(sS,p); if(s<=0.) return 0.;
  vec3 b=(mD*vec4(w+n*.03,1.)).xyz; vec2 e=abs(b.xy-.5); float m=max(e.x,e.y); return m<.49?min(s,mix(SH(sD,b),1.,smoothstep(.42,.49,m))):s; }
vec3 env(vec3 r, float ro){ vec2 u=vec2(atan(r.z,r.x)*.15915494+.5,asin(clamp(r.y,-1.,1.))*.31830989+.5); return textureLod(tEnv,u,ro*6.5).rgb; }
vec3 fog(vec3 c, vec3 w){ vec3 d=w-eye; float l=length(d); d/=l; float t=d.y*fogP.z, od=fogP.x*l+fogP.y*exp(-max(eye.y,0.)*fogP.z)*(abs(t)>1e-4?(1.-exp(-l*t))/t:l), s=max(dot(d,sunD),0.); s*=s; s*=s*s; float a=s*.55; s*=s; return mix(c,fogC+fogS*(a+s*s*s*.8),(1.-exp(-od))*fogP.w); }
vec3 shade(vec3 alb, vec3 N0, vec3 N, float ro, float mt, vec3 E, vec3 w, float em){
  vec3 V=normalize(eye-w), F0=mix(vec3(.04),alb,mt), dc=alb*(1.-mt), c=dc*E; float nv=max(dot(N,V),.02), a=max(ro*ro,.012), a2=a*a, fr=1.-nv; fr*=fr*fr*fr*fr; vec3 Fe=F0+(max(vec3(1.-ro),F0)-F0)*fr;
  vec3 sp=E*Fe*.7; float mk=mt>.1?1.:smoothstep(.64,.42,ro); if(mk>0.) sp=mix(sp,env(reflect(-V,N),ro)*envK*Fe*(min(1.,lum(E)/eSky)*(1.-ro*.35)),mk); c+=sp;
  float nl=dot(N,sunD), g0=dot(N0,sunD); if(nl>0.&&g0>-.05){ float s=shadow(w,N0,max(g0,0.))*smoothstep(-.05,.12,g0); if(s>0.){ vec3 H=normalize(V+sunD); float nh=max(dot(N,H),0.), vh=max(dot(V,H),.32), d=nh*nh*(a2-1.)+1.; c+=sunC*nl*s*(dc+F0*min(a2/(4.*d*d*vh*vh*(ro+.5)),40.)); } }
  for(int i=0;i<NL;i++){ if(plP[i].w<=0.) continue;
  #ifdef VIEWMODEL
    if(plD[i].w>-1.) continue;
  #endif
    vec3 l=plP[i].xyz-w; float d2=dot(l,l), r=plP[i].w; if(d2>r*r) continue; l*=inversesqrt(d2); float at=1.-d2/(r*r); at*=at/(d2+.12); if(plD[i].w>-1.) at*=smoothstep(plD[i].w,mix(plD[i].w,1.,.45),dot(-l,plD[i].xyz)); c+=plC[i].xyz*(at*max(dot(N,l),0.))*(dc+F0*.5); }
  return c+alb*em; }
#else
float shadow(vec3 w, vec3 n, float nl){
  vec3 q=w+n*(.018+.05*(1.-nl)); vec4 a=mS*vec4(q,1.); vec3 p=a.xyz; float s=0.;
  #ifdef SOFT
    vec2 o=shPx*1.15; float r=ign(gl_FragCoord.xy)*6.283; vec2 c=vec2(cos(r),sin(r)); mat2 R=mat2(c.x,c.y,-c.y,c.x);
    s+=SH(sS,vec3(p.xy+R*vec2(.0,.42)*o,p.z)); s+=SH(sS,vec3(p.xy+R*vec2(-.85,-.35)*o,p.z)); s+=SH(sS,vec3(p.xy+R*vec2(.92,-.28)*o,p.z)); s+=SH(sS,vec3(p.xy+R*vec2(.15,-1.05)*o,p.z)); s+=SH(sS,vec3(p.xy+R*vec2(-.55,.95)*o,p.z)); s*=.2;
  #else
    s=SH(sS,p);
  #endif
  if(any(lessThan(p.xy,vec2(0.)))||any(greaterThan(p.xy,vec2(1.)))) s=1.;
  vec4 b=mD*vec4(w+n*.03,1.); vec2 e=abs(b.xy-.5);
  if(s>0.&&max(e.x,e.y)<.49){ float d=0.; vec2 k=vec2(1./DSH); d+=SH(sD,b.xyz+vec3(-.6*k.x,-.6*k.y,0.)); d+=SH(sD,b.xyz+vec3(.6*k.x,-.6*k.y,0.)); d+=SH(sD,b.xyz+vec3(-.6*k.x,.6*k.y,0.)); d+=SH(sD,b.xyz+vec3(.6*k.x,.6*k.y,0.)); s=min(s,mix(d*.25,1.,smoothstep(.42,.49,max(e.x,e.y)))); }
  return s; }
vec3 env(vec3 r, float ro){ vec2 u=vec2(atan(r.z,r.x)*.15915494+.5,asin(clamp(r.y,-1.,1.))*.31830989+.5); return textureLod(tEnv,u,ro*6.5).rgb; }
vec3 fog(vec3 c, vec3 w){ vec3 d=w-eye; float l=length(d); d/=l; float h=fogP.y*exp(-max(eye.y,0.)*fogP.z); float t=d.y*fogP.z; float od=fogP.x*l+h*(abs(t)>1e-4?(1.-exp(-l*t))/t:l); float f=1.-exp(-od); float s=max(dot(d,sunD),0.); return mix(c,fogC+fogS*(pow(s,6.)*.55+pow(s,40.)*.8),f*fogP.w); }
vec3 shade(vec3 alb, vec3 N0, vec3 N, float ro, float mt, vec3 E, vec3 w, float em){
  vec3 V=normalize(eye-w); float nv=max(dot(N,V),.02), a=max(ro*ro,.012), a2=a*a; vec3 F0=mix(vec3(.04),alb,mt), dc=alb*(1.-mt), c=dc*E;
  float occ=min(1.,lum(E)/eSky); vec3 R=reflect(-V,N); vec2 ab=vec2(-1.04,1.04)*(min(pow(1.-ro,2.),exp2(-9.28*nv))*(1.-ro)+.0425*0.+ro*-.0275*0.+ .022)+vec2(1.-ro*.45,0.); vec3 Fe=F0+(max(vec3(1.-ro),F0)-F0)*pow(1.-nv,5.);
  c+=env(R,ro)*envK*Fe*mix(occ,occ*occ,ro*.0)*(1.-ro*.35);
  float nl=dot(N,sunD), g0=dot(N0,sunD); if(nl>0.&&g0>-.05){ float s=shadow(w,N0,max(g0,0.))*smoothstep(-.05,.12,g0); if(s>0.){ vec3 H=normalize(V+sunD); float nh=max(dot(N,H),0.), vh=max(dot(V,H),0.), d=nh*nh*(a2-1.)+1.; float D=a2/(PI*d*d), k=a*.5, G=.25/((nv*(1.-k)+k)*(nl*(1.-k)+k)); vec3 F=F0+(1.-F0)*pow(1.-vh,5.); c+=sunC*nl*s*(dc+F*min(D*G,24.)*PI); } }
  for(int i=0;i<NL;i++){ if(plP[i].w<=0.) continue;
  #ifdef VIEWMODEL
    if(plD[i].w>-1.) continue;
  #endif
    vec3 l=plP[i].xyz-w; float d2=dot(l,l), r=plP[i].w; if(d2>r*r) continue; l/=sqrt(d2); float at=pow(1.-min(d2/(r*r),1.),2.)/(d2+.12), nl2=max(dot(N,l),0.); if(plD[i].w>-1.) at*=smoothstep(plD[i].w,mix(plD[i].w,1.,.45),dot(-l,plD[i].xyz)); vec3 H=normalize(V+l); float nh=max(dot(N,H),0.), d=nh*nh*(a2-1.)+1.; c+=plC[i].xyz*at*nl2*(dc+F0*min(a2/(d*d)*.25,12.)); }
  return c+alb*em; }
#endif`;

const FRAG = `
uniform sampler2D tA, tN; uniform vec3 tint; uniform float emis, nK, roK, gloss, hurt, mtl;
#ifdef BLEND2
uniform sampler2D tA2, tN2;
#endif
#ifdef LM
uniform sampler2D tLM; centroid in vec2 vL;
#endif
#ifdef VL
centroid in vec3 vE;
#endif
#ifdef CUBE
uniform vec3 amb[6];
#endif
#ifdef TINT
centroid in vec4 vC;
#endif
in vec3 vW, vN; in vec2 vU; layout(location=0) out vec4 o0;
vec3 cube(vec3 n){ vec3 s=n*n;
  #ifdef CUBE
  return s.x*(n.x>0.?amb[0]:amb[1])+s.y*(n.y>0.?amb[2]:amb[3])+s.z*(n.z>0.?amb[4]:amb[5]);
  #else
  return vec3(0.);
  #endif
}
float hemi(vec3 n){ return .62+.38*n.y+.10*dot(n,sunD); }
void main(){
  vec4 A=texture(tA,vU); vec3 nr=texture(tN,vU).rgb;
  #ifdef CUTOUT
    if(A.a<.45) discard;
  #endif
  vec3 al=A.rgb*tint; float mt=0.;
  #ifdef METAL
    mt=clamp(A.a*2.-1.,0.,1.);
  #endif
  mt=max(mt,mtl);
  #ifdef BLEND2
    vec4 B=texture(tA2,vU*.83+.31); vec3 n2=texture(tN2,vU*.83+.31).rgb; float k=smoothstep(.30,.70,vC.a+(lum(B.rgb)-lum(A.rgb))*.9); al=mix(al,B.rgb,k); nr=mix(nr,n2,k);
  #endif
  #ifdef TINT
    al*=vC.rgb;
  #endif
  vec3 N0=normalize(vN+vec3(0.,1e-4,0.)); if(!gl_FrontFacing) N0=-N0; vec3 N=N0; vec2 xy=(nr.rg*2.-1.)*nK;
  #ifndef FLATN
  #ifdef LITE
  vec3 p1=dFdx(vW), p2=dFdy(vW), fv=vW-eye; vec2 u1=dFdx(vU), u2=dFdy(vU); if(dot(fv,fv)<700.) { vec3 a=cross(p2,N0), b=cross(N0,p1), T=a*u1.x+b*u2.x, B=a*u1.y+b*u2.y; float m=max(dot(T,T),dot(B,B)); if(m>0.){ float s=inversesqrt(m); N=normalize(T*s*xy.x+B*s*xy.y+N0*sqrt(max(1.-dot(xy,xy),.05))); } }
  #else
  { vec3 p1=dFdx(vW), p2=dFdy(vW); vec2 u1=dFdx(vU), u2=dFdy(vU); vec3 a=cross(p2,N0), b=cross(N0,p1), T=a*u1.x+b*u2.x, B=a*u1.y+b*u2.y; float m=max(dot(T,T),dot(B,B)); if(m>0.){ float s=inversesqrt(m); N=normalize(T*s*xy.x+B*s*xy.y+N0*sqrt(max(1.-dot(xy,xy),.05))); } }
  #endif
  #endif
  float ro=clamp(nr.b*roK+(1.-roK)*.0,.06,1.);
  #ifdef LM
    vec3 E=unlog(texture(tLM,vL).rgb)*clamp(hemi(N)/hemi(N0),.45,1.6);
  #elif defined(VL)
    vec3 E=unlog(vE)*clamp(hemi(N)/hemi(N0),.45,1.6);
  #elif defined(CUBE)
    vec3 E=cube(N);
  #else
    vec3 E=vec3(eSky);
  #endif
  vec3 c=shade(al,N0,N,ro,mt,E,vW,emis);
  #ifdef SKIN
  { vec3 Vd=normalize(eye-vW); float rm=pow(1.-max(dot(N,Vd),0.),3.); c+=al*E*.22+(cube(vec3(0.,1.,0.))+cube(-Vd))*rm*.085*(.4+.6*clamp(N.y*.5+.5,0.,1.)); }   // light around the outline keeps people readable in deep shade
  #endif
  #ifdef SKINTONE
    float wr=clamp(dot(N,sunD)*.5+.5,0.,1.); c+=al*vec3(1.,.35,.2)*sunC*.05*wr;
  #endif
  c+=hurt*vec3(.35,.02,.01)*.15; if(!(lum(c)<1e4&&lum(c)>=0.)) c=vec3(0.);
  #ifdef DBGF
    if(!gl_FrontFacing) c=vec3(3.,0.,0.);
  #endif
  #ifdef DECAL
    o0=vec4(fog(c,vW),A.a*vC.a*tintA);
  #else
    o0=vec4(fog(c,vW),1.);
  #endif
}`;

const GLASSF = `
in vec3 vW, vN; in vec2 vU; layout(location=0) out vec4 o0; uniform float op, occ; uniform vec3 tint;
void main(){ vec3 N=normalize(vN), V=normalize(eye-vW); if(dot(N,V)<0.) N=-N; float g=fract(sin(dot(floor(vW.xz*1.7+vW.yy*1.3),vec2(12.99,78.2)))*43758.5); N=normalize(N+(g-.5)*.05); float f=.05+.95*pow(1.-max(dot(N,V),0.),5.); vec3 r=env(reflect(-V,N),.12)*envK*occ; float s=max(dot(reflect(-V,N),sunD),0.); r+=sunC*pow(s,600.)*8.*shadow(vW,N,1.); o0=vec4(fog(r*f+tint,vW)*1.,clamp(op+f*.8,0.,1.)); }`;

export class Gfx {
  constructor(canvas, tier, gl, chip = '') {
    this.tier = tier; this.T = TIERS[tier]; this.d3d = /direct3d/i.test(chip) || !!window.__d3d; const r = this.r = new THREE.WebGLRenderer({ canvas, context: gl, antialias: false, stencil: false, depth: false }); r.debug.checkShaderErrors = !!window.__manual;
    r.outputColorSpace = THREE.LinearSRGBColorSpace; r.toneMapping = THREE.NoToneMapping; r.autoClear = false; r.info.autoReset = false;
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = true; this.vm = new THREE.Scene(); this.trans = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(72, 1, .06, 420); this.cam.layers.enableAll(); this.vmP = new THREE.Matrix4(); this.vmFov = 56;
    this.maxAniso = min(8, r.capabilities.getMaxAnisotropy()); this.scale = 1; this.t = 0;
    const dt = (s) => { const d = new THREE.DepthTexture(s, s, THREE.UnsignedIntType); d.format = THREE.DepthFormat; d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter; const rt = new THREE.WebGLRenderTarget(s, s, { depthTexture: d, depthBuffer: true, format: THREE.RedFormat, type: THREE.UnsignedByteType, generateMipmaps: false }); return rt; };
    const S = min(this.T.sh, r.capabilities.maxTextureSize); this.rtS = dt(S); this.rtD = dt(this.T.dsh); this.camS = new THREE.OrthographicCamera(); this.camD = new THREE.OrthographicCamera(); this.dcast = [];
    this.tEnv = new THREE.WebGLRenderTarget(512, 256, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, depthBuffer: false });
    const z4 = () => [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0));
    this.U = {   // uniforms every lit material shares
      sS: { value: this.rtS.depthTexture }, sD: { value: this.rtD.depthTexture }, mS: { value: new THREE.Matrix4() }, mD: { value: new THREE.Matrix4() }, sunD: { value: V3(0, 1, 0) }, sunC: { value: V3(1, 1, 1) }, eye: { value: V3() }, tEnv: { value: this.tEnv.texture }, envK: { value: 1 }, eSky: { value: .5 },
      shPx: { value: new THREE.Vector2(1 / S, 1 / S) }, plP: { value: z4() }, plC: { value: [0, 1, 2, 3].map(() => V3()) }, plD: { value: z4() }, fogC: { value: V3(.8, .78, .7) }, fogS: { value: V3() }, fogP: { value: new THREE.Vector4(.0016, .004, .08, 1) }, lg: { value: new THREE.Vector2(-9, 3) }, eK: { value: 1 }, tLM: { value: null }, vmP: { value: this.vmP }, time: { value: 0 },
    };
    // the same values once more as one block of memory on the graphics chip, in the order of the shader's Light block
    this.light1 = new THREE.UniformsGroup(); this.light1.setName('Light').setUsage(THREE.DynamicDrawUsage); this.kinds = new Map(); this.first1 = new THREE.Scene(); this.first1.matrixWorldAutoUpdate = false; this.LB = [new THREE.Matrix4(), new THREE.Matrix4(), ...Array.from({ length: 20 }, () => new THREE.Vector4())]; for (const v of this.LB) this.light1.add(new THREE.Uniform(v));
    r.setOpaqueSort((a, b) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || (a.material.kind ?? 99) - (b.material.kind ?? 99) || a.material.id - b.material.id || a.z - b.z || a.id - b.id); // same program next to same program
    this.lights = []; this.batches = []; this.flat = this.px([128, 128, 200, 255]); this.white = this.px([255, 255, 255, 255], true); this.depthMat = {};
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.qs = new THREE.Scene(); this.qs.add(this.quad); this.buildPost();
  }
  px(c, srgb) { const t = new THREE.DataTexture(new Uint8Array(c), 1, 1); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true; return t; }
  // -------- material factory: d = list of feature flags, u = own uniforms --------
  mat(d = {}, u = {}, o = {}) {
    const def = { ...d, DSH: this.T.dsh + '.', NL: this.tier === 'low' || this.tier === 'basic' ? 2 : 4 }; if (this.d3d) def.D3D = 1; if (this.T.lite) def.LITE = 1; else if (this.T.soft) def.SOFT = 1; let frag = FRAG.replace('tintA', 'opac').replace('uniform float emis,', 'uniform float opac, emis,'); if (d.GLASS) frag = GLASSF;
    const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, defines: def, vertexShader: COMMON + VERT.replace('in vec3 position; in vec3 normal; in vec2 uv;\nuniform mat4 modelMatrix, viewMatrix, projectionMatrix;', '').replace('in vec4 color;', d.TINT ? 'in vec4 color;' : ''), fragmentShader: COMMON + LIGHT + frag,
      uniforms: { sS: this.U.sS, sD: this.U.sD, tEnv: this.U.tEnv, tLM: this.U.tLM, vmP: this.U.vmP, tA: { value: this.white }, tN: { value: this.flat }, tint: { value: V3(1, 1, 1) }, emis: { value: 0 }, nK: { value: 1 }, roK: { value: 1 }, gloss: { value: 0 }, hurt: { value: 0 }, opac: { value: 1 }, op: { value: .4 }, occ: { value: 1 }, mtl: { value: 0 }, ...u }, forceSinglePass: true, ...o });
    m.uniformsGroups = [this.light1]; const k = JSON.stringify(def) + (d.GLASS ? 'g' : ''); m.kind = this.kinds.get(k) ?? this.kinds.size; this.kinds.set(k, m.kind); return m;
  }
  // -------- sun, sky, fog for a level --------
  setSky(s) {     // s: {tex, sun:Vector3, sunC:[r,g,b], exp, K, fog..}
    this.sky = s; this.U.sunD.value.copy(s.sun).normalize(); this.U.sunC.value.set(...s.sunC); this.U.fogC.value.set(...s.fogC); this.U.fogS.value.set(...s.fogS); this.U.fogP.value.set(...s.fogP); this.U.eSky.value = s.eSky; this.U.envK.value = s.envK ?? 1; this.U.lg.value.set(...s.log); this.U.tLM.value = s.lm;
    const f = `${COMMON} uniform sampler2D tS; uniform vec3 sunD, gC, gS, gnd; uniform float K, stars; in vec2 q; out vec4 o0; uniform mat4 iVP; uniform vec3 eye; uniform float mode;
      void main(){ vec3 d; if(mode>.5){ float a=(q.x-.5)*6.2831853, e=(q.y-.5)*PI; d=vec3(cos(e)*cos(a),sin(e),cos(e)*sin(a)); } else { vec4 p=iVP*vec4(q*2.-1.,1.,1.); d=normalize(p.xyz/p.w-eye); }
        vec2 u=vec2(atan(d.z,d.x)*.15915494+.5,asin(clamp(d.y,-1.,1.))*.31830989+.5); vec3 c=textureLod(tS,vec2(u.x,max(u.y,.502)),0.).rgb; c=c*c*K; float s=max(dot(d,sunD),0.); c+=gS*(pow(s,18.)*.10+pow(s,120.)*.5+pow(s,2200.)*14.)*(mode>.5?.6:1.); c=mix(c,gnd,smoothstep(.0,-.10,d.y)); o0=vec4(c,1.); }`;
    this.skyM = new THREE.ShaderMaterial({ name: 'sky', glslVersion: THREE.GLSL3, depthWrite: false, depthTest: true, depthFunc: THREE.LessEqualDepth, vertexShader: 'out vec2 q; void main(){ q=position.xy*.5+.5; gl_Position=vec4(position.xy,1.,1.); }', fragmentShader: f, uniforms: { tS: { value: s.tex }, sunD: this.U.sunD, gC: this.U.fogC, gS: { value: V3(...s.glow) }, gnd: { value: V3(...s.gnd) }, K: { value: s.K }, stars: { value: 0 }, iVP: { value: new THREE.Matrix4() }, eye: this.U.eye, mode: { value: 1 } } });
    this.pass(this.skyM, this.tEnv); this.skyM.uniforms.mode.value = 0; this.skyMesh ||= new THREE.Mesh(this.quad.geometry); this.skyMesh.material = this.skyM; this.skyMesh.frustumCulled = false; this.skyMesh.renderOrder = 50; this.scene.add(this.skyMesh); this.expT = s.exp; this.grade = s.grade;
  }
  depthOverride(skin) { const k = skin ? 's' : 'n'; return this.depthMat[k] ||= skin; }
  castMat(skinned, u) { return new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, defines: skinned ? { SKIN: 1 } : {}, vertexShader: `${COMMON}
      #ifdef SKIN
      in vec4 skinIndex; in vec4 skinWeight; uniform vec4 bq[24]; uniform vec3 bt[24]; vec3 qr(vec4 q, vec3 v){ return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v); }
      #endif
      void main(){ vec3 p=position;
      #ifdef SKIN
        vec3 q=vec3(0.); for(int i=0;i<4;i++){ int b=int(skinIndex[i]+.5); q+=skinWeight[i]*(qr(bq[b],p)+bt[b]); } p=q;
      #endif
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.); }`, fragmentShader: 'out vec4 o; void main(){ o=vec4(1.); }', uniforms: u || {}, polygonOffset: true, polygonOffsetFactor: 1.6, polygonOffsetUnits: 3 }); }
  // depth only, pushed back by a hair so that the real surface always wins against its own outline
  shapeMat(side) { return new THREE.ShaderMaterial({ name: 'shape', glslVersion: THREE.GLSL3, side, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2, vertexShader: 'void main(){ vec4 w=modelMatrix*vec4(position,1.); gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'out vec4 o; void main(){ o=vec4(0.); }' }); }
  fit(cam, center, sun, half, halfV, depth) { // light camera whose texture axes follow the long side of the map
    cam.left = -half; cam.right = half; cam.top = halfV; cam.bottom = -halfV; cam.near = 1; cam.far = depth * 2; cam.up.set(0, 0, -1); cam.position.copy(sun).multiplyScalar(depth).add(center); cam.lookAt(center); cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
  }
  static bias = new THREE.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);
  async staticShadow(meshes, box, cb) {
    const sun = this.U.sunD.value, c = box.getCenter(V3()); this.fit(this.camS, c, sun, 10, 10, 160); const v = this.camS.matrixWorldInverse, b = new THREE.Box3(), p = V3(); for (let i = 0; i < 8; i++) { p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(v); b.expandByPoint(p); }
    const m = this.camS; m.left = b.min.x; m.right = b.max.x; m.bottom = b.min.y; m.top = b.max.y; m.near = max(.5, -b.max.z - 40); m.far = -b.min.z + 4; m.updateProjectionMatrix(); this.U.mS.value.copy(Gfx.bias).multiply(m.projectionMatrix).multiply(m.matrixWorldInverse); this.U.shPx.value.set(1 / this.rtS.width * 1.2, 1 / this.rtS.height * 1.2);
    const s = new THREE.Scene(), all = meshes.map(o => [o, o.parent, o.frustumCulled]); s.overrideMaterial = this.sMat ||= this.castMat(false); s.matrixWorldAutoUpdate = false; this.r.setRenderTarget(this.rtS); this.r.clear();
    for (const o of meshes) o.show?.(true); for (let k = 0; k < all.length; k += 4) { // four at a time: this is also when their geometry travels to the graphics chip
      const part = all.slice(k, k + 4); for (const [o] of part) { o.updateMatrixWorld(true); s.children.push(o); o.frustumCulled = false; } this.r.setRenderTarget(this.rtS); this.r.render(s, m); for (const [o, p, f] of part) { o.parent = p; o.frustumCulled = f; } s.children.length = 0; this.r.setRenderTarget(null); cb?.(min(1, (k + 4) / all.length)); await this.settle(); }
  }
  dynShadow(center) {   // people, doors: follows the player in whole-texel steps
    const sun = this.U.sunD.value, h = 17, c = this.camD; this.fit(c, V3(0, 0, 0), sun, h, h, 60); const q = center.clone().applyMatrix4(c.matrixWorldInverse), t = 2 * h / this.T.dsh; q.x = Math.round(q.x / t) * t; q.y = Math.round(q.y / t) * t; q.applyMatrix4(c.matrixWorld); this.fit(c, q.sub(sun.clone().multiplyScalar(60)).add(sun.clone().multiplyScalar(60)), sun, h, h, 60);
    this.U.mD.value.copy(Gfx.bias).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse); this.r.setRenderTarget(this.rtD); this.r.clear(); if (this.dcast.length) { const s = this.dsc ||= new THREE.Scene(); s.matrixWorldAutoUpdate = false; s.children.length = 0; for (const o of this.dcast) if (o.visible !== false && (!o.on || o.on())) s.children.push(o); this.r.render(s, c); s.children.length = 0; } this.r.setRenderTarget(null);
  }
  // Give the graphics chip time to finish what it was sent. A browser kills a page whose single job runs for too long.
  async settle() { const gl = this.r.getContext(), f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); for (let i = 0; f && i < 900; i++) { await new Promise(r => setTimeout(r, i < 4 ? 1 : 8)); if (gl.isContextLost()) throw new Error('context lost'); if (gl.clientWaitSync(f, 0, 0) !== gl.TIMEOUT_EXPIRED) break; } if (f) gl.deleteSync(f); }
  async upload(t) { this.r.initTexture(t); await this.settle(); }
  async compile(scenes, cb, mark) {
    const seen = new Map(), add = (o, s) => { if (o.isPoints || o.isLine) return; for (const m of [o.material].flat()) if (m?.isShaderMaterial) { const k = m.vertexShader.length + '|' + m.fragmentShader.length + '|' + JSON.stringify(m.defines) + m.side + m.transparent + !!o.isBatchedMesh; if (!seen.has(k)) seen.set(k, [m, o, s]); } };
    for (const s of scenes) s.traverse(o => add(o, s)); for (const m of [...Object.values(this.P), this.skyM]) add({ material: m }, this.qs); add({ material: this.sMat ||= this.castMat(false), isBatchedMesh: true }, this.qs); const L = [...seen.values()]; let n = 0; this.syncLight();
    const r = this.r, tiny = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }), sc = new THREE.Scene(), dot = new THREE.Mesh(this.quad.geometry); dot.frustumCulled = false; const dots = new Batch(this.quad.geometry, dot.material, [{ i0: 0, n: 6 }]); for (const t of [this.rtS, this.rtD]) { r.setRenderTarget(t); r.clear(); }
    for (let i = 0; i < L.length; i += 3) { // first the browser's part of the work, then one tiny draw each, which is when the driver does its part
      const part = L.slice(i, i + 3); mark?.(`shaders ${i + 1}-${i + part.length} of ${L.length}: ${part.map(([m]) => m.name || Object.keys(m.defines || {}).filter(k => !/^(DSH|NL|D3D|SOFT)$/.test(k)).join('+') || 'plain').join(', ')}`); await Promise.all(part.map(([m, o, s]) => { const h = o.isObject3D ? o : o.isBatchedMesh ? new Batch(this.quad.geometry, m, [{ i0: 0, n: 6 }]) : new THREE.Mesh(this.quad.geometry, m), old = h.material; h.material = m; const p = r.compileAsync(h, this.cam, s.isScene ? s : this.qs); h.material = old; return p; }));
      r.setRenderTarget(tiny); for (const [m, o] of part) { const d = o.isBatchedMesh ? dots : dot; d.material = m; sc.children[0] = d; r.render(sc, this.cam); } r.setRenderTarget(null); n = min(L.length, i + 3); cb?.(n / L.length); await this.settle();
    } tiny.dispose(); return L.length;
  }
  pass(m, rt) { this.quad.material = m; this.r.setRenderTarget(rt); this.r.render(this.qs, this.quadCam); }
  fs(f, u, o = {}) { return new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: 'out vec2 q; void main(){ q=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }', fragmentShader: COMMON + '\nin vec2 q; layout(location=0) out vec4 o0;\n' + f, defines: this.d3d ? { D3D: 1 } : {}, uniforms: u, ...o }); }

  // ================= finishing =================
  buildPost() {
    const n = () => ({ value: null }), T = this.T;
    const DEP = 'uniform sampler2D tD; uniform mat4 iP; uniform vec2 nf; float dz(vec2 u){ float d=textureLod(tD,u,0.).r; if(d<.062) return .35; float z=d*2.-1.; return 2.*nf.x*nf.y/(nf.y+nf.x-z*(nf.y-nf.x)); }';
    this.P = {
      down: this.fs('uniform sampler2D t; uniform vec2 px; uniform float first; vec3 s(vec2 o){ vec3 c=textureLod(t,q+o*px,0.).rgb; if(first>.5){ if(!(lum(c)<1e4)) c=vec3(0.); c=min(c,vec3(40.))/(1.+lum(c)*.10); } return c; } void main(){ vec3 a=s(vec2(0.))*.25+(s(vec2(-1.,-1.))+s(vec2(1.,-1.))+s(vec2(-1.,1.))+s(vec2(1.,1.)))*.125+(s(vec2(-2.,0.))+s(vec2(2.,0.))+s(vec2(0.,-2.))+s(vec2(0.,2.)))*.0625; o0=vec4(a,1.); }', { t: n(), px: { value: new THREE.Vector2() }, first: { value: 0 } }),
      up: this.fs('uniform sampler2D t; uniform vec2 px; uniform float k; void main(){ vec3 c=textureLod(t,q,0.).rgb*4.; for(int i=0;i<4;i++){ vec2 d=vec2(i%2==0?-1.:1.,i<2?-1.:1.); c+=textureLod(t,q+d*px,0.).rgb+2.*textureLod(t,q+(i<2?vec2(d.x,0.):vec2(0.,d.x))*px,0.).rgb; } o0=vec4(c/16.*k,1.); }', { t: n(), px: { value: new THREE.Vector2() }, k: { value: 1 } }, { blending: THREE.AdditiveBlending, transparent: true }),
      lum: this.fs('uniform sampler2D t; void main(){ float s=0.,w=0.; for(int y=0;y<12;y++) for(int x=0;x<16;x++){ vec2 u=(vec2(x,y)+.5)/vec2(16.,12.); float k=1.3-1.1*length(u-vec2(.5,.45)); s+=log2(max(lum(textureLod(t,u,0.).rgb),1e-5))*k; w+=k; } o0=vec4(s/w,0.,0.,1.); }', { t: n() }),
      adapt: this.fs('uniform sampler2D t,p; uniform float k; uniform vec4 e; void main(){ float l=textureLod(t,vec2(.5),0.).r, o=textureLod(p,vec2(.5),0.).r; float g=clamp((e.x-l)*e.y+e.z*0.,e.z,e.w); o0=vec4(k>=1.?g:mix(o,g,k*(g<o?1.6:1.)),0.,0.,1.); }', { t: n(), p: n(), k: { value: 1 }, e: { value: new THREE.Vector4(-1.6, .7, -.5, 2.2) } }),
      ao: this.fs(DEP + `uniform vec2 px; uniform vec4 pr; vec3 vp(vec2 u){ float z=dz(u); return vec3((u*2.-1.)*pr.xy*z,-z); }
        void main(){ vec3 p=vp(q); float z=-p.z; if(z>45.){ o0=vec4(1.); return; } vec3 a=vp(q+vec2(px.x,0.))-p, b=p-vp(q-vec2(px.x,0.)), c=vp(q+vec2(0.,px.y))-p, d=p-vp(q-vec2(0.,px.y)); vec3 n=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(c.z)<abs(d.z)?c:d));
          float r=ign(gl_FragCoord.xy)*6.283, R=clamp(.55/z*pr.z,.004,.12), s=0.; for(int i=0;i<9;i++){ float f=(float(i)+.5)/9., t=r+float(i)*2.4; vec2 o=vec2(cos(t),sin(t)*pr.w)*R*sqrt(f); vec3 v=vp(q+o)-p; float l=dot(v,v); s+=max(dot(v,n)-.012*z*.1-.01,0.)/(l+.02)*smoothstep(.75,.2,sqrt(l)); } o0=vec4(clamp(1.-s*.17,0.,1.),z/60.,0.,1.); }`, { tD: n(), iP: n(), nf: { value: new THREE.Vector2() }, px: { value: new THREE.Vector2() }, pr: { value: new THREE.Vector4() } }),
      vol: this.fs(DEP + `${SHADOW} uniform sampler2DShadow sS; uniform mat4 mS, iVP; uniform vec3 eye, sunD, sunC; uniform float den, fr; void main(){ float z=dz(q); vec4 w=iVP*vec4(q*2.-1.,.5,1.); vec3 d=normalize(w.xyz/w.w-eye); vec3 f=-vec3(iVP[2][0],iVP[2][1],iVP[2][2]); float L=min(z*1.12,46.), st=L/float(VN), t=st*fract(ign(gl_FragCoord.xy)+fr), a=0.; for(int i=0;i<VN;i++){ vec3 p=eye+d*t; vec3 u=(mS*vec4(p,1.)).xyz; float s=SH(sS,u); a+=s*exp(-t*.035)*(1.+.8*exp(-max(p.y,0.)*.5)); t+=st; } float c=dot(d,sunD), g=.72, ph=(1.-g*g)/(4.*PI*pow(1.+g*g-2.*g*c,1.5))+.035; o0=vec4(sunC*a*st*ph*den,1.); }`.replace(/VN/g, String(max(1, T.vol))), { tD: n(), iP: n(), nf: { value: new THREE.Vector2() }, sS: this.U.sS, mS: this.U.mS, iVP: { value: new THREE.Matrix4() }, eye: this.U.eye, sunD: this.U.sunD, sunC: this.U.sunC, den: { value: .02 }, fr: { value: 0 } }),
      blur: this.fs('uniform sampler2D t; uniform vec2 d; uniform float mode; void main(){ vec4 c=textureLod(t,q,0.); float w=1.; vec4 s=c; for(int i=-3;i<=3;i++){ if(i==0) continue; vec4 e=textureLod(t,q+d*float(i),0.); float k=exp(-float(i*i)*.12)*(mode>.5?1.:exp(-abs(e.g-c.g)*160.)); s+=e*k; w+=k; } o0=s/w; }', { t: n(), d: { value: new THREE.Vector2() }, mode: { value: 0 } }),
      final: this.fs(`#include <tonemapping_pars_fragment>
        uniform sampler2D t,tB,tV,tO,tX,tD; uniform vec2 px; uniform float time, ads, nvg, dmg, blackout, flash, slow, fxaa, bl, ex, hasV, hasO; uniform vec4 gr; uniform vec3 lift, gain; uniform sampler2D tM;
        float n1(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233))+time*3.7)*43758.5453); }
        vec3 src(vec2 u){ return textureLod(t,u,0.).rgb; }
        vec3 aa(vec2 u){ vec3 m=src(u); if(fxaa<.5) return m; vec3 a=src(u+px*vec2(-.5,-.5)),b=src(u+px*vec2(.5,-.5)),c=src(u+px*vec2(-.5,.5)),d=src(u+px*vec2(.5,.5)); float la=log2(lum(a)+.01),lb=log2(lum(b)+.01),lc=log2(lum(c)+.01),ld=log2(lum(d)+.01); vec2 g=vec2(-((la+lb)-(lc+ld)),((la+lc)-(lb+ld))); float r=1./(min(abs(g.x),abs(g.y))+.06); g=clamp(g*r,-6.,6.)*px; return .5*(src(u+g*-.17)+src(u+g*.17)); }
        void main(){ vec2 c=q-.5; float r2=dot(c,c); vec2 u=q; vec3 h; float ca=.0009+.007*dmg+.004*slow;
          if(ca>.0012){ h.r=src(u-c*ca*r2*4.).r; h.g=aa(u).g; h.b=src(u+c*ca*r2*4.).b; } else h=aa(u);
          float dp=textureLod(tD,q,0.).r, gun=step(dp,.0605); vec3 b=textureLod(tB,q,0.).rgb;
          if(hasO>.5) h*=mix(1.,textureLod(tO,q,0.).r,gun>.5?0.:.85);
          if(hasV>.5) h+=textureLod(tV,q,0.).rgb;
          if(ads>.01){ // while aiming, the back of the rifle is too close for the eye to focus on
            float R=ads*12./(720.*px.y), cb=gun*smoothstep(.29,.09,.012/max(1.-dp/.06,1e-4)), w=0.; vec3 z=vec3(0.); for(int i=0;i<16;i++){ float a=float(i)*2.39996, rr=sqrt((float(i)+.5)/16.); vec2 o=q+vec2(cos(a),sin(a))*rr*R*px; float d2=textureLod(tD,o,0.).r, cs=step(d2,.0605)*smoothstep(.29,.09,.012/max(1.-d2/.06,1e-4)); if(rr<=max(cs,cb)){ z+=src(o); w+=1.; } }
            if(w>.5) h=cb>.05?(h+z)/(1.+w):mix(h,z/w,w/16.); }
          h=mix(h,b,bl); h*=exp2(textureLod(tX,vec2(.5),0.).r+ex); h+=flash;
          if(nvg>.0){ float l=lum(h*vec3(1.1,1.,.75)); l=1.-exp(-l*5.5); l=pow(l,.80); l+=(n1(floor(gl_FragCoord.xy*.5))-.5)*.10*(1.2-l); vec3 g=mix(vec3(.004,.030,.018),vec3(.42,1.,.66),l)*l+pow(l,5.)*.28; g*=smoothstep(.36,.10,r2)*.95+.05; h=mix(h,g*g*1.15,nvg); }
          vec3 o=nvg>.5?h:AgXToneMapping(h); o=pow(max(o,0.),vec3(1./2.2));
          if(nvg<.5){ o=(o-.5)*gr.x+.5; float l=lum(o); o=mix(vec3(l),o,gr.y); o=o*gain+lift*(1.-o); o=mix(o,o*o*(3.-2.*o),gr.z); }
          float vg=1.-r2*(.62+.9*dmg); o*=vg; o=mix(o,vec3(lum(o))*vec3(1.05,.86,.82),dmg*.62); o.r+=dmg*r2*.55;
          o+=(n1(gl_FragCoord.xy)-.5)*(.030*(1.-lum(o)*.6)); o*=1.-blackout; o0=vec4(clamp(o,0.,1.),1.); }`,
        { t: n(), tB: n(), tV: n(), tO: n(), tX: n(), tD: n(), tM: n(), px: { value: new THREE.Vector2() }, time: this.U.time, ads: { value: 0 }, nvg: { value: 0 }, dmg: { value: 0 }, blackout: { value: 0 }, flash: { value: 0 }, slow: { value: 0 }, fxaa: { value: T.ms ? 0 : 1 }, bl: { value: .016 }, ex: { value: 0 }, hasV: { value: 0 }, hasO: { value: 0 }, gr: { value: new THREE.Vector4(1.14, 1.16, .42, 0) }, lift: { value: V3(.0, .006, .016) }, gain: { value: V3(1.02, 1., .965) }, toneMappingExposure: { value: 1 } }),
      copy: this.fs('uniform sampler2D t; void main(){ o0=textureLod(t,q,0.); }', { t: n() }),
    };
    for (const k in this.P) this.P[k].name = k;
    const one = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }; this.rtL = new THREE.WebGLRenderTarget(1, 1, one); this.rtX = [new THREE.WebGLRenderTarget(1, 1, one), new THREE.WebGLRenderTarget(1, 1, one)]; this.first = true;
  }
  resize(w, h) {
    const T = this.T, s = min(window.devicePixelRatio || 1, 2) * T.px * this.scale, cap = { ultra: 2560, high: 1920, medium: 1440, basic: 1280, low: 960 }[this.tier]; let W = Math.round(w * s), H = Math.round(h * s); if (W > cap) { H = Math.round(H * cap / W); W = cap; } W = max(320, W); H = max(180, H);
    this.r.setPixelRatio(1); this.r.setSize(W, H, false); this.w = W; this.h = H; this.cam.aspect = W / H; this.aspect = W / H;
    [this.rt, ...(this.mips || []), this.rtA, this.rtA2, this.rtV, this.rtV2].forEach(x => x?.dispose()); const hf = { ...(T.lite ? { type: THREE.UnsignedInt101111Type, format: THREE.RGBFormat } : { type: THREE.HalfFloatType, format: THREE.RGBAFormat }), depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    const d = new THREE.DepthTexture(W, H, THREE.UnsignedIntType); d.minFilter = d.magFilter = THREE.NearestFilter; this.rt = new THREE.WebGLRenderTarget(W, H, { ...hf, depthBuffer: true, depthTexture: d, samples: T.ms });
    this.mips = []; let a = W, b = H; for (let i = 0; i < 6; i++) { a = max(2, a >> 1); b = max(2, b >> 1); this.mips.push(new THREE.WebGLRenderTarget(a, b, hf)); }
    const hw = W >> 1, hh = H >> 1; if (T.ao) { this.rtA = new THREE.WebGLRenderTarget(hw, hh, hf); this.rtA2 = new THREE.WebGLRenderTarget(hw, hh, hf); } if (T.vol) { const k = this.tier === 'medium' ? 3 : 2; this.rtV = new THREE.WebGLRenderTarget(W / k | 0, H / k | 0, hf); this.rtV2 = new THREE.WebGLRenderTarget(W / k | 0, H / k | 0, hf); }
  }
  syncLight() {
    const U = this.U, [mS, mD, sun, sunC, eye, fC, fS, fP, ms, lg, ...pl] = this.LB, v3 = (o, a, w = 0) => o.set(a.x, a.y, a.z, w); mS.copy(U.mS.value); mD.copy(U.mD.value); v3(sun, U.sunD.value); v3(sunC, U.sunC.value); v3(eye, U.eye.value); v3(fC, U.fogC.value); v3(fS, U.fogS.value); fP.copy(U.fogP.value);
    ms.set(U.shPx.value.x, U.shPx.value.y, U.envK.value, U.eSky.value); lg.set(U.lg.value.x, U.lg.value.y, U.eK.value, 0); for (let i = 0; i < 4; i++) { pl[i].copy(U.plP.value[i]); v3(pl[4 + i], U.plC.value[i]); pl[8 + i].copy(U.plD.value[i]); }
  }
  light(p, c, r, life = 0, dir = null, cone = -1) { const l = { p: p.clone ? p.clone() : p, c, r, life, t: 0, dir, cone, k: 1 }; this.lights.push(l); return l; }
  updateLights(dt) {
    this.lights = this.lights.filter(l => l.life === 0 ? !l.dead : (l.t += dt) < l.life); const e = this.cam.position, L = this.lights.map(l => [l, l.p.distanceTo(e) / l.r - (l.pri || 0)]).sort((a, b) => a[1] - b[1]).slice(0, 4), U = this.U;
    for (let i = 0; i < 4; i++) { const l = L[i]?.[0]; if (!l) { U.plP.value[i].w = 0; continue; } const k = l.k * (l.life ? pow(1 - l.t / l.life, 2) : 1); U.plP.value[i].set(l.p.x, l.p.y, l.p.z, l.r); U.plC.value[i].set(l.c[0] * k, l.c[1] * k, l.c[2] * k); l.dir ? U.plD.value[i].set(l.dir.x, l.dir.y, l.dir.z, l.cone) : U.plD.value[i].set(0, 0, 0, -2); }
  }
  render(dt, st = {}) {
    const r = this.r, c = this.cam, P = this.P, U = this.U, T = this.T; this.t += dt; U.time.value = this.t % 997; r.info.reset(); c.updateMatrixWorld(true); c.updateProjectionMatrix(); U.eye.value.setFromMatrixPosition(c.matrixWorld);
    const f = 1 / Math.tan(this.vmFov * Math.PI / 360); this.vmP.set(f / this.aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, -(8 + .012) / (8 - .012), -2 * 8 * .012 / (8 - .012), 0, 0, -1, 0); this.updateLights(dt);
    const vp = (this._vp ||= new THREE.Matrix4()).multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).invert(); this.skyM.uniforms.iVP.value.copy(vp);
    this.dynShadow(this._dc ||= V3());
    const F0 = this.eyeF ||= new THREE.Frustum(); F0.setFromProjectionMatrix((this._pv ||= new THREE.Matrix4()).multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)); const vis = this.seen?.(U.eye.value); for (const b of this.batches) { for (const q of b.parts) q.on = (!vis || q.k < 0 || vis[q.k >> 3] >> (q.k & 7) & 1) && F0.intersectsBox(q.box); b.show(); } for (const z of this.first1.children) z.show();
    this.syncLight(); r.setRenderTarget(this.rt); r.clear(); if (this.first1.children.length && !this.noFirst) r.render(this.first1, c); r.render(this.scene, c); r.render(this.vm, c); r.render(this.trans, c); if (st.stats) this.stats = { calls: r.info.render.calls, tris: r.info.render.triangles };
    const tx = this.rt.texture, D = this.rt.depthTexture, F = P.final.uniforms;
    // bloom chain
    let src = tx, pw = this.w, ph = this.h; for (let i = 0; i < this.mips.length; i++) { const m = this.mips[i]; P.down.uniforms.t.value = src; P.down.uniforms.px.value.set(1 / pw, 1 / ph); P.down.uniforms.first.value = i ? 0 : 1; this.pass(P.down, m); src = m.texture; pw = m.width; ph = m.height; }
    P.lum.uniforms.t.value = this.mips[3].texture; this.pass(P.lum, this.rtL); const [xa, xb] = this.rtX; P.adapt.uniforms.t.value = this.rtL.texture; P.adapt.uniforms.p.value = xa.texture; P.adapt.uniforms.k.value = this.first ? 1 : 1 - exp(-dt * 1.5); P.adapt.uniforms.e.value.set(...this.expT); this.pass(P.adapt, xb); this.rtX = [xb, xa]; this.first = false;
    r.autoClear = false; for (let i = this.mips.length - 1; i > 0; i--) { const m = this.mips[i - 1]; P.up.uniforms.t.value = this.mips[i].texture; P.up.uniforms.px.value.set(1 / m.width, 1 / m.height); P.up.uniforms.k.value = .72; this.pass(P.up, m); }
    if (T.ao) { const u = P.ao.uniforms; u.tD.value = D; u.nf.value.set(c.near, c.far); u.px.value.set(1 / this.w, 1 / this.h); const t = Math.tan(c.fov * Math.PI / 360); u.pr.value.set(t * this.aspect, t, .5 / t, this.aspect); this.pass(P.ao, this.rtA); const b = P.blur.uniforms; b.mode.value = 0; b.t.value = this.rtA.texture; b.d.value.set(1 / this.rtA.width, 0); this.pass(P.blur, this.rtA2); b.t.value = this.rtA2.texture; b.d.value.set(0, 1 / this.rtA.height); this.pass(P.blur, this.rtA); F.tO.value = this.rtA.texture; } F.hasO.value = T.ao ? 1 : 0;
    const vol = T.vol && this.sky.vol > 0; if (vol) { const u = P.vol.uniforms; u.tD.value = D; u.nf.value.set(c.near, c.far); u.iVP.value.copy(vp); u.den.value = this.sky.vol; u.fr.value = (this.t * 7.13) % 1; this.pass(P.vol, this.rtV); const b = P.blur.uniforms; b.mode.value = 1; b.t.value = this.rtV.texture; b.d.value.set(1.2 / this.rtV.width, 0); this.pass(P.blur, this.rtV2); b.t.value = this.rtV2.texture; b.d.value.set(0, 1.2 / this.rtV.height); this.pass(P.blur, this.rtV); F.tV.value = this.rtV.texture; } F.hasV.value = vol ? 1 : 0;
    F.t.value = tx; F.tB.value = this.mips[0].texture; F.tX.value = this.rtX[0].texture; F.tD.value = D; F.px.value.set(1 / this.w, 1 / this.h); for (const k of ['ads', 'nvg', 'dmg', 'blackout', 'flash', 'slow', 'ex']) F[k].value = st[k] || 0; if (!T.ms) F.ads.value = 0; if (this.grade) { F.gr.value.set(...this.grade.gr); F.lift.value.set(...this.grade.lift); F.gain.value.set(...this.grade.gain); } this.pass(P.final, null);
  }
}
