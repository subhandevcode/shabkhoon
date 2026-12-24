// world.js: the place itself. Meshes, baked light, collision, sight lines and the walking grid.
import * as THREE from 'three';
import { pack, geo, texture, json } from './assets.js';
import { join, skeleton } from './batch.js';
const { sin, cos, abs, max, min, floor, hypot, PI, sqrt } = Math;
export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), clamp = (x, a = 0, b = 1) => max(a, min(b, x)), lerp = (a, b, t) => a + (b - a) * t, damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }, rnd = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a), pick = a => a[Math.random() * a.length | 0];
const PLAIN = { iron: [.10, .085, .075, .62, .4], wire: [.018, .018, .02, .6, 0], pvc: [.46, .45, .42, .55, 0], plast: [1, 1, 1, .42, 0], paint: [1, 1, 1, .5, 0], rubber: [.022, .021, .02, .85, 0], cotton: [.74, .71, .63, .98, 0], dark: [.012, .011, .010, .95, 0] };
const METAL = { corr: .35, rcorr: .1, shut1: .2, shut2: .2, mblue: .15, mgreen: .15, rust: .1, rust2: .1, chk: .5 };
const NAV = .5, X0 = -39, Z0 = -67, NW = 156, NH = 276;
export const CELL = 13; // props are grouped per 13 m square, so that whole squares can be skipped when they are out of view

export class World {
  constructor(g) { this.g = g; this.boxes = []; this.static = []; this.dyn = {}; this.amb = Array.from({ length: 6 }, () => V()); }
  async load(kind) {
    // everything is asked for as early as possible, so that the connection and all processor cores have work from the first moment
    this.kind = kind; const G = this.g.gfx, night = kind === 'night', files = [pack('world'), pack('props'), pack('light_' + kind), json('pvs').catch(() => null)], T = {}, jobs = [], get = (k, f, o) => jobs.push(texture(f, o).then(t => T[k] = t));
    for (const [k, f] of [['decal', 'decal.webp'], ['sign', 'sign.jpg'], ['sign2', 'mill.webp'], ['sign3', 'plan.jpg'], ['decalm', 'cont.webp']]) get(k + '_a', f, { rep: false }); get('lm', `lm_${kind}.webp`, { srgb: false, rep: false, mip: false, keep: true }); get('sky', `sky_${kind}.webp`, { srgb: false, mip: false, keep: true });
    const W = this.W = await files[0], need = new Set(['dirt']); for (const c of W.m.chunks) need.add(c.m); for (const d of Object.values(W.m.dyn)) for (const m of Object.keys(d.s)) need.add(m);
    for (const m of need) if (!(m in PLAIN) && !['glass', 'dglass', 'skyl', 'lamp', 'lampn', 'decal', 'decalm', 'sign', 'sign2', 'sign3'].includes(m)) { get(m + '_a', `w_${m}_a.webp`); get(m + '_n', `w_${m}_n.jpg`, { srgb: false }); }
    const P = this.P = await files[1]; for (let i = 0; i < P.m.sheets; i++) { get(`pa_${i}_a`, `pa_${i}_a.webp`, { rep: false }); get(`pa_${i}_n`, `pa_${i}_n.jpg`, { srgb: false, rep: false }); }
    this.L = await files[2]; const S = await files[3]; this.S = S && { ...S, at: new Map(S.names.map((n, i) => [n, i])), cells: Object.fromEntries(Object.entries(S.cells).map(([k, b]) => [k, Uint8Array.from(atob(b), c => c.charCodeAt(0))])) }; this.g.trace?.('map read');
    await Promise.all(jobs); this.T = T; this.g.trace?.('map pictures'); await new Promise(r => setTimeout(r, 0)); this.root = new THREE.Group(); this.root.matrixAutoUpdate = false; G.scene.add(this.root); this.troot = new THREE.Group(); G.trans.add(this.troot); this.build(); this.g.trace?.('map built'); this.collide(W.m.boxes); this.lamps = W.m.lamps; return this;
  }
  mats(m, lay) { // one material per surface and light source
    const G = this.g.gfx, k = m + lay; if ((this._m ||= {})[k]) return this._m[k]; const T = this.T, d = { TINT: 1, WORLDN: 1, [lay === 'lm' ? 'LM' : 'VL']: 1 }, u = {}; let o = {};
    if (m in PLAIN) { const c = PLAIN[m]; u.tint = { value: V(c[0], c[1], c[2]) }; d.FLATN = 1; u.tN = { value: G.px([128, 128, c[3] * 255, 255]) }; if (c[4]) u.mtl = { value: c[4] }; }
    else if (m === 'glass' || m === 'dglass') return this._m[k] = G.mat({ GLASS: 1, WORLDN: 1 }, { op: { value: m === 'glass' ? .93 : .90 }, tint: { value: V(.004, .005, .005) } }, { transparent: true, depthWrite: false });
    else if (m === 'skyl') return this._m[k] = G.mat({ GLASS: 1, WORLDN: 1 }, { op: { value: .72 }, tint: { value: this.kind === 'day' ? V(.62, .66, .70) : V(.002, .003, .004) } }, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
    else if (m === 'lamp' || m === 'lampn') { const on = m === 'lamp' || this.kind === 'night'; u.emis = { value: on ? 26 : 0 }; d.FLATN = 1; delete d.VL; }
    else if (/^(decal|sign2|decalm)$/.test(m)) { u.tA = { value: T[m + '_a'] }; d.DECAL = 1; d.FLATN = 1; u.tN = { value: G.px([128, 128, 205, 255]) }; o = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }; }
    else if (m === 'sign' || m === 'sign3') { u.tA = { value: T[m + '_a'] }; d.FLATN = 1; u.tN = { value: G.px([128, 128, 120, 255]) }; }
    else { u.tA = { value: T[m + '_a'] }; u.tN = { value: T[m + '_n'] }; if (METAL[m]) u.mtl = { value: METAL[m] }; if (m === 'ground') { d.BLEND2 = 1; u.tA2 = { value: T.dirt_a }; u.tN2 = { value: T.dirt_n }; } }
    return this._m[k] = G.mat(d, u, o);
  }
  build() {
    const { W, L, P, T } = this, G = this.g.gfx, Mx = W.m, sets = new Map(), put = (key, make, piece) => { let e = sets.get(key); if (!e) sets.set(key, e = { ...make(), list: [] }); e.list.push(piece); }; let i = 0;
    for (const c of Mx.chunks) { // walls, floors, pipes: pieces with the same surface and the same kind of light go together
      const n = 'c' + i, g = geo(W, n, c), N = c.v, A = g.attributes, lm = c.l === 'lm', a = { position: A.position.array, normal: A.normal.array, uv: A.uv.array, color: W.undelta(n + '.c', 4) };
      if (lm) a.uv1 = W.undelta(n + '.g', 2); else { const q = a.light = new Uint8Array(N * 4); if (L.has(n)) { const l = L.undelta(n, 3); for (let k = 0; k < N; k++) { q[k * 4] = l[k * 3]; q[k * 4 + 1] = l[k * 3 + 1]; q[k * 4 + 2] = l[k * 3 + 2]; } } }
      put(c.m + c.l, () => ({ mat: this.mats(c.m, c.l), order: /^(decal|sign2|decalm)$/.test(c.m) ? 1 : 3, casts: !/^lamp|^wire/.test(c.m), spec: { position: [3], normal: [4, true], uv: [2], color: [4, true], ...(lm ? { uv1: [2, true] } : { light: [4, true] }) } }), { a, index: g.index.array, id: n }); i++;
    }
    // props: merged per texture sheet and map cell
    const base = {}, B = {}; const M = new THREE.Matrix4(), q = new THREE.Quaternion(), R = PI / 180, qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1); let pj = 0;
    for (const it of Mx.inst) {
      const [nm, x, y, z, yw, rx, rz, s, alt] = it; q.setFromAxisAngle(Y, yw * R).multiply(qa.setFromAxisAngle(X, rx * R)).multiply(qb.setFromAxisAngle(Z, rz * R)); M.compose(V(x, y, z), q, V(s, s, s));
      for (const sb of P.m.p[nm].s) {
        const id = pj++, lt = L.has('p' + id) ? L.undelta('p' + id, 3) : null; const b = base[sb.n] ||= { g: geo(P, sb.n, sb), t: P.m.tx[sb.t] }, sh = sb.glass ? (sb.lit ? (/^(lampW|sec)$/.test(nm) ? 'litn' : 'lit') : 'gl') : b.t ? b.t[0] : 'k', cx = clamp(floor((x + 39) / CELL), 0, 5), cz = clamp(floor((z + 67) / CELL), 0, 10), k = sh + '|' + (abs(x) > 44 ? 99 : cz * 6 + cx); (B[k] ||= { sh, n: 0, ni: 0, l: [] }).l.push([b, M.clone(), lt, alt, nm === 'brl1']); B[k].n += sb.v; B[k].ni += b.g.index.count;
      }
    }
    for (const [k, b] of Object.entries(B)) {
      const pos = new Float32Array(b.n * 3), nor = new Int8Array(b.n * 4), uv = new Uint16Array(b.n * 2), li = new Uint8Array(b.n * 4), ix = new Uint32Array(b.ni); let o = 0, oi = 0; const isG = b.sh === 'gl';
      const drums = []; for (const [bs, m, lt, alt, drum] of b.l) {
        const q0 = bs.g, p = q0.attributes.position.array, nn = q0.attributes.normal.array, u = q0.attributes.uv.array, id = q0.index.array, N = p.length / 3, t = bs.t || [0, 0, 0, 1, 1], E = m.elements, s = 1 / hypot(E[0], E[1], E[2]);
        for (let a = 0; a < N; a++) {
          const x = p[a * 3], y = p[a * 3 + 1], z = p[a * 3 + 2], w = o + a, a0 = nn[a * 4], a1 = nn[a * 4 + 1], a2 = nn[a * 4 + 2]; pos[w * 3] = E[0] * x + E[4] * y + E[8] * z + E[12]; pos[w * 3 + 1] = E[1] * x + E[5] * y + E[9] * z + E[13]; pos[w * 3 + 2] = E[2] * x + E[6] * y + E[10] * z + E[14];
          nor[w * 4] = (E[0] * a0 + E[4] * a1 + E[8] * a2) * s; nor[w * 4 + 1] = (E[1] * a0 + E[5] * a1 + E[9] * a2) * s; nor[w * 4 + 2] = (E[2] * a0 + E[6] * a1 + E[10] * a2) * s; uv[w * 2] = (t[1] + u[a * 2] * t[3]) * 65535; uv[w * 2 + 1] = (t[2] + u[a * 2 + 1] * t[4]) * 65535; if (lt) { li[w * 4] = lt[a * 3]; li[w * 4 + 1] = lt[a * 3 + 1]; li[w * 4 + 2] = lt[a * 3 + 2]; }
        }
        for (let a = 0; a < id.length; a++) ix[oi + a] = id[a] + o; if (drum) drums.push({ p: V(E[12], E[13], E[14]), i0: oi, n: id.length, hp: 45 }); o += N; oi += id.length;
      }
      let m; if (typeof b.sh === 'number') m = this['pm' + b.sh] ||= G.mat({ VL: 1, WORLDN: 1, METAL: 1 }, { tA: { value: T[`pa_${b.sh}_a`] }, tN: { value: T[`pa_${b.sh}_n`] } }, { side: THREE.DoubleSide }); else if (isG) m = this.pmg ||= G.mat({ GLASS: 1, WORLDN: 1 }, { occ: { value: .4 }, op: { value: .25 }, tint: { value: V(.01, .01, .01) } }, { transparent: true, depthWrite: false }); else if (b.sh === 'lit') m = this.pml ||= G.mat({ WORLDN: 1, FLATN: 1 }, { emis: { value: this.kind === 'night' ? 5 : .9 }, tint: { value: V(1, .84, .6) } }); else if (b.sh === 'litn') m = this.pmln ||= G.mat({ VL: 1, WORLDN: 1, FLATN: 1 }, { emis: { value: this.kind === 'night' ? 5 : 0 }, tint: { value: this.kind === 'night' ? V(1, .84, .6) : V(.30, .30, .29) }, tN: { value: G.px([128, 128, 90, 255]) } }); else m = this.pmk ||= G.mat({ VL: 1, WORLDN: 1, FLATN: 1 }, { tint: { value: V(.02, .02, .022) }, tN: { value: G.px([128, 128, 60, 255]) } });
      const piece = { a: { position: pos, normal: nor, uv, light: li }, index: ix, id: 'p' + k, drums }; put('prop ' + b.sh, () => ({ mat: m, order: 3, casts: !isG && !/^lit/.test(b.sh), spec: { position: [3], normal: [4, true], uv: [2, true], light: [4, true] } }), piece);
    }
    // one buffer per material, with the arrays dropped once the graphics chip has them (only the drums still need theirs)
    const drop = function () { this.array = null; }; G.batches = []; G.seen = p => this.seen(p); for (const { mat, order, casts, spec, list } of sets.values()) {
      const me = join(list, spec, mat), tr = mat.transparent; me.renderOrder = tr ? order : 0; for (const q of me.parts) q.k = this.S?.at.get(q.id) ?? -1; (tr ? this.troot : this.root).add(me); G.batches.push(me); if (!tr && casts) this.static.push(me); let own = false;
      for (const q of list) for (const d of q.drums || []) { d.i0 += q.i0; d.g = me.geometry; (this.drums ||= []).push(d); own = true; } for (const a of Object.values(me.geometry.attributes)) a.onUpload(drop); if (!own) me.geometry.index.onUpload(drop);
    }
    for (const side of [THREE.FrontSide, THREE.DoubleSide]) { const z = skeleton(this.static.filter(b => b.material.side === side), G.shapeMat(side)); z.geometry.attributes.position.onUpload(drop); z.geometry.index.onUpload(drop); if (z.parts.length) G.first1.add(z); }
    for (const b of Object.values(base)) b.g.dispose();
    for (const [n, d] of Object.entries(Mx.dyn)) { const gr = new THREE.Group(); gr.position.set(...d.o); for (const [m, s] of Object.entries(d.s)) { const g = geo(W, `d.${n}.${m}`, s); g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(W.get(`d.${n}.${m}.c`)), 4, true)); const u = { amb: { value: Array.from({ length: 6 }, () => V(.1, .1, .1)) } }, pl = PLAIN[m]; if (pl) { u.tint = { value: V(pl[0], pl[1], pl[2]) }; } else { u.tA = { value: T[m + '_a'] }; u.tN = { value: T[m + '_n'] }; } const me = new THREE.Mesh(g, G.mat({ TINT: 1, CUBE: 1, ...(pl ? { FLATN: 1 } : {}) }, u)); gr.add(me); G.dcast.push(Object.assign(new THREE.Mesh(g, this.dcm ||= G.castMat(false)), { parentRef: gr, src: me })); } G.scene.add(gr); this.dyn[n] = { g: gr, a: 0, o: V(...d.o) }; }
    for (const o of G.dcast) if (o.parentRef) { o.matrixAutoUpdate = false; o.onBeforeShadowSync = () => { o.src.updateWorldMatrix(true, false); o.matrixWorld.copy(o.src.matrixWorld); }; }
  }
  lampsOn(on) { for (const [k, m] of Object.entries(this._m)) if (/^lamp/.test(k)) m.uniforms.emis.value = on && (!/^lampn/.test(k) || this.kind === 'night') ? 26 : 0; const v = this.kind === 'night' ? 5 : .9; if (this.pml) this.pml.uniforms.emis.value = on ? v : 0; if (this.pmln) this.pmln.uniforms.emis.value = on && this.kind === 'night' ? 5 : 0; }
  popDrum(d) { d.gone = true; const I = d.g.index, a = I.array; d.ix = a.slice(d.i0, d.i0 + d.n); a.fill(a[d.i0], d.i0, d.i0 + d.n); I.addUpdateRange(d.i0, d.n); I.needsUpdate = true; for (const b of this.boxes) if (b.on && Math.hypot(b.x - d.p.x, b.z - d.p.z) < .12 && b.y1 < 1.3) { b.on = false; d.box = b; } }
  resetDrums() { for (const d of this.drums || []) { d.hp = 45; if (d.gone) { d.gone = false; if (d.box) d.box.on = true; const I = d.g.index; I.array.set(d.ix, d.i0); I.addUpdateRange(d.i0, d.n); I.needsUpdate = true; } } }
  dispose() { const G = this.g.gfx; G.batches = []; for (const z of G.first1.children) { z.geometry.dispose(); z.material.dispose(); } G.first1.clear(); G.scene.remove(this.root); G.trans.remove(this.troot); for (const r of [this.root, this.troot]) r.traverse(o => o.geometry?.dispose()); for (const d of Object.values(this.dyn)) { G.scene.remove(d.g); d.g.traverse(o => o.geometry?.dispose()); } G.dcast = G.dcast.filter(o => !o.parentRef); for (const m of Object.values(this._m)) m.dispose(); }
  // ================= light lookups on the processor =================
  probe(p, out) {
    const b = this.W.m.probe, [nx, ny, nz] = b.n, A = this.pb ||= this.L.get('probe'), l = this.W.m.log[this.kind], k = (l[1] - l[0]) / 255, e = this._ex ||= Float32Array.from({ length: 256 }, (_, i) => Math.pow(2, i * k + l[0]) - Math.pow(2, l[0])); const fx = clamp((p.x - b.x0) / b.dx, 0, nx - 1.001), fz = clamp((p.z - b.z0) / b.dx, 0, nz - 1.001); let iy = 0; while (iy < ny - 2 && p.y > b.py[iy + 1]) iy++; const fy = clamp((p.y - b.py[iy]) / (b.py[iy + 1] - b.py[iy])), ix = floor(fx), iz = floor(fz), tx = fx - ix, tz = fz - iz;
    for (let f = 0; f < 6; f++) { let r = 0, g = 0, c = 0; for (let j = 0; j < 8; j++) { const w = (j & 1 ? tx : 1 - tx) * (j & 2 ? tz : 1 - tz) * (j & 4 ? fy : 1 - fy); if (w < .001) continue; const o = (((iy + (j >> 2 & 1)) * nz + iz + (j >> 1 & 1)) * nx + ix + (j & 1)) * 18 + f * 3; r += e[A[o]] * w; g += e[A[o + 1]] * w; c += e[A[o + 2]] * w; } out[f].set(r, g, c).multiplyScalar(this.g.gfx.U.eK.value); } return out;
  }
  // Which pieces can be seen from here at all (worked out beforehand, see data/pvs.json). null: unknown, draw everything.
  seen(p) { const S = this.S; if (!S || p.y > 3.4) return null; const i = floor((p.x - S.X0) / S.R), j = floor((p.z - S.Z0) / S.R); return i < 0 || i >= S.NX ? null : S.cells[j * S.NX + i] || null; }
  sunAt(p) { const d = this.g.gfx.U.sunD.value; return d.y > 0 && !this.ray(p, d, 90) ? 1 : 0; }
  // ================= collision =================
  collide(B) {
    for (const b of B) this.addBox({ x: b[0], z: b[1], hx: b[2], hz: b[3], c: cos(b[4]), s: sin(b[4]), y0: b[5], y1: b[6], surf: b[7], ramp: b.length > 8, lo: b[8] || 0, on: true });
    this.bounds = [[0, 76, 60, 4], [0, -68, 60, 3], [-44, 0, 6, 90], [44, 0, 6, 90]].map(b => this.addBox({ x: b[0], z: b[1], hx: b[2], hz: b[3], c: 1, s: 0, y0: -2, y1: 40, surf: 'stone', on: true, inv: true })); this.grid = null; this.buildNav();
  }
  addBox(b) { b.r = hypot(b.hx, b.hz); this.boxes.push(b); this.grid = null; return b; }
  near(x, z) {   // boxes that touch a 4 m cell
    if (!this.grid) { const g = this.grid = new Map(); for (const b of this.boxes) { const ex = abs(b.hx * b.c) + abs(b.hz * b.s) + .7, ez = abs(b.hx * b.s) + abs(b.hz * b.c) + .7; for (let i = floor((b.x - ex) / 4); i <= floor((b.x + ex) / 4); i++) for (let j = floor((b.z - ez) / 4); j <= floor((b.z + ez) / 4); j++) { const k = i * 1000 + j; let l = g.get(k); if (!l) g.set(k, l = []); l.push(b); } } }
    return this.grid.get(floor(x / 4) * 1000 + floor(z / 4)) || [];
  }
  height() { return 0; }
  local(b, x, z) { const dx = x - b.x, dz = z - b.z; return [dx * b.c - dz * b.s, dx * b.s + dz * b.c]; }
  top(b, lz) { return b.ramp ? lerp(b.lo, b.y1, clamp((b.hz - lz) / (2 * b.hz))) : b.y1; }
  floor(x, z, y, r = .2) { let h = 0, su = 'ground'; for (const b of this.near(x, z)) { if (!b.on || b.inv) continue; const dx = x - b.x, dz = z - b.z, lx = dx * b.c - dz * b.s, lz = dx * b.s + dz * b.c; if (abs(lx) < b.hx + r && abs(lz) < b.hz + r) { const t = this.top(b, lz); if (t <= y + .5 && t > h) { h = t; su = b.surf; } } } this.surf = h ? su : this.inside(x, z) ? 'floor' : 'ground'; return h; }
  inside(x, z) { return x > -14 && x < 26 && z > -48 && z < -20 || x > -11.6 && x < -5.6 && z > 36.3 && z < 41.3 || x > 5.6 && x < 15 && z > 36.7 && z < 42.9; }
  ceiling(x, z, y) { let c = 1e9; for (const b of this.near(x, z)) { if (!b.on || b.ramp || b.inv || b.y0 < y) continue; const [lx, lz] = this.local(b, x, z); if (abs(lx) < b.hx + .2 && abs(lz) < b.hz + .2) c = min(c, b.y0); } return c; }
  push(pos, r, y, h) {
    for (let k = 0; k < 3; k++) for (const b of this.near(pos.x, pos.z)) {
      if (!b.on) continue; const [lx, lz] = this.local(b, pos.x, pos.z); if (abs(lx) > b.hx + r || abs(lz) > b.hz + r) continue; if (this.top(b, lz) <= y + .48 || b.y0 >= y + h) continue;
      const cx = clamp(lx, -b.hx, b.hx), cz = clamp(lz, -b.hz, b.hz); let dx = lx - cx, dz = lz - cz, d = hypot(dx, dz), ox, oz;
      if (d > 1e-5) { if (d >= r) continue; ox = dx / d * (r - d); oz = dz / d * (r - d); } else { const px = b.hx + r - abs(lx), pz = b.hz + r - abs(lz); if (px < pz) { ox = px * Math.sign(lx || 1); oz = 0; } else { ox = 0; oz = pz * Math.sign(lz || 1); } }
      pos.x += ox * b.c + oz * b.s; pos.z += -ox * b.s + oz * b.c;
    }
  }
  ray(o, d, maxD = 200, opt = 0) {   // opt 1: thin things do not stop it (sight), 2: ignore invisible walls (bullets)
    let best = maxD, hb = null, hax = 0, hs = 0; const ox = o.x, oy = o.y, oz = o.z, vx0 = d.x, vy = d.y, vz0 = d.z;
    if (vy < -1e-6) { const t = -oy / vy; if (t < best) { best = t; hax = 1; hs = 1; hb = 1; } }
    for (const b of this.boxes) {
      if (!b.on || opt && (b.inv || opt === 1 && b.surf === 'thin')) continue; const dx = ox - b.x, dz = oz - b.z, tc = -(dx * vx0 + dz * vz0), R = b.r + .01; if (tc < -R || tc - R > best) { if (dx * dx + dz * dz > R * R) continue; } const q = dx * dx + dz * dz - tc * tc / max(1e-6, vx0 * vx0 + vz0 * vz0); if (q > R * R) continue;
      const lx = dx * b.c - dz * b.s, lz = dx * b.s + dz * b.c, vx = vx0 * b.c - vz0 * b.s, vz = vx0 * b.s + vz0 * b.c; let t0 = 0, t1 = best, ax = -1, sg = 0;
      if (abs(vx) < 1e-8) { if (abs(lx) > b.hx) continue; } else { let a = (-b.hx - lx) / vx, c = (b.hx - lx) / vx, s = -1; if (a > c) { const t = a; a = c; c = t; s = 1; } if (a > t0) { t0 = a; ax = 0; sg = s; } if (c < t1) t1 = c; if (t0 > t1) continue; }
      if (abs(vz) < 1e-8) { if (abs(lz) > b.hz) continue; } else { let a = (-b.hz - lz) / vz, c = (b.hz - lz) / vz, s = -1; if (a > c) { const t = a; a = c; c = t; s = 1; } if (a > t0) { t0 = a; ax = 2; sg = s; } if (c < t1) t1 = c; if (t0 > t1) continue; }
      if (abs(vy) < 1e-8) { if (oy < b.y0 || oy > b.y1) continue; } else { let a = (b.y0 - oy) / vy, c = (b.y1 - oy) / vy, s = -1; if (a > c) { const t = a; a = c; c = t; s = 1; } if (a > t0) { t0 = a; ax = 1; sg = s; } if (c < t1) t1 = c; if (t0 > t1) continue; }
      if (ax < 0) continue; if (b.ramp) { let ok = false; for (let t = t0; t <= t1; t += .1) if (oy + vy * t <= this.top(b, lz + vz * t) && oy + vy * t >= this.top(b, lz + vz * t) - .35) { t0 = t; ok = true; break; } if (!ok) continue; ax = 1; sg = 1; }
      if (t0 < best) { best = t0; hb = b; hax = ax; hs = sg; }
    }
    if (!hb) return null; const n = V(); if (hax === 1) n.set(0, hs, 0); else if (hax === 0) n.set(hs * hb.c, 0, -hs * hb.s); else n.set(hs * hb.s, 0, hs * hb.c); const p = V(ox + vx0 * best, oy + vy * best, oz + vz0 * best); return { t: best, n, p, box: hb === 1 ? null : hb, surf: hb === 1 ? (this.inside(p.x, p.z) ? 'stone' : 'dirt') : hb.surf === 'thin' ? 'metal' : hb.surf };
  }
  sees(a, b) { const d = (this._sd ||= V()).subVectors(b, a), l = d.length(); if (l < .01) return true; d.divideScalar(l); return !this.ray(a, d, l - .12, 1); }
  setBox(b, on) { b.on = on; this.buildNav(); }
  // ================= walking grid, half-metre cells =================
  buildNav() {
    const n = this.nav = new Uint8Array(NW * NH), lo = this.navLow = new Uint8Array(NW * NH);
    for (const b of this.boxes) {
      if (!b.on || b.ramp && false) continue; if (b.y0 > 1.7 || b.y1 < .48) continue; const m = b.ramp ? .1 : .30, ex = abs(b.hx * b.c) + abs(b.hz * b.s) + m, ez = abs(b.hx * b.s) + abs(b.hz * b.c) + m;
      for (let j = max(0, floor((b.z - ez - Z0) / NAV)); j <= min(NH - 1, floor((b.z + ez - Z0) / NAV)); j++) for (let i = max(0, floor((b.x - ex - X0) / NAV)); i <= min(NW - 1, floor((b.x + ex - X0) / NAV)); i++) { const [lx, lz] = this.local(b, X0 + (i + .5) * NAV, Z0 + (j + .5) * NAV); if (abs(lx) < b.hx + m && abs(lz) < b.hz + m) { const k = j * NW + i; n[k] = 1; if (!b.inv) lo[k] = max(lo[k], b.y1 > 1.75 ? 2 : b.y1 > .74 ? 1 : 0); } }
    }
    const st = [this.cell(0, 57)], seen = new Uint8Array(NW * NH), nn = [1, -1, NW, -NW]; if (this.navSeed) st.push(...this.navSeed.map(p => this.cell(p[0], p[1]))); while (st.length) { const k = st.pop(); if (k < 0 || k >= seen.length || seen[k] || n[k]) continue; seen[k] = 1; for (const d of nn) st.push(k + d); } for (let k = 0; k < n.length; k++) if (!n[k] && !seen[k]) n[k] = 3;
    this.cover = []; for (let j = 1; j < NH - 1; j++) for (let i = 1; i < NW - 1; i++) { const k = j * NW + i; if (n[k]) continue; let c = 0, nx = 0, nz = 0; for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const q = lo[k + dx + dz * NW]; if (q) { c = max(c, q === 1 ? 2 : 1); nx += dx; nz += dz; } } if (c && (i + j) % 2 === 0) this.cover.push({ x: X0 + (i + .5) * NAV, z: Z0 + (j + .5) * NAV, low: c === 2, nx, nz, by: null }); }
    this._g = new Float32Array(NW * NH); this._from = new Int32Array(NW * NH); this._st = new Uint32Array(NW * NH); this._id = 0;
  }
  cell(x, z) { const i = floor((x - X0) / NAV), j = floor((z - Z0) / NAV); return i < 0 || j < 0 || i >= NW || j >= NH ? -1 : j * NW + i; }
  free(x, z) { const c = this.cell(x, z); return c >= 0 && !this.nav[c]; }
  nearFree(x, z) { if (this.free(x, z)) return [x, z]; for (let r = .5; r < 8; r += .5) for (let a = 0; a < 16; a++) { const X = x + r * cos(a * PI / 8), Z = z + r * sin(a * PI / 8); if (this.free(X, Z)) return [X, Z]; } return [x, z]; }
  path(ax, az, bx, bz, avoid) {
    [ax, az] = this.nearFree(ax, az);[bx, bz] = this.nearFree(bx, bz); const n = NW, s = this.cell(ax, az), e = this.cell(bx, bz); if (s < 0 || e < 0) return null; if (s === e) return [[bx, bz]];
    const g = this._g, from = this._from, st = this._st, id = ++this._id, ex = e % n, ey = floor(e / n), H = [], K = []; g[s] = 0; from[s] = -1; st[s] = id; let it = 0, ok = false;
    const push = (f, v) => { let i = H.length; H.push(f); K.push(v); while (i) { const p = (i - 1) >> 1; if (H[p] <= f) break; H[i] = H[p]; K[i] = K[p]; i = p; } H[i] = f; K[i] = v; }, pop = () => { const r = K[0], f = H.pop(), v = K.pop(), m = H.length; if (m) { let i = 0; for (; ;) { let c = 2 * i + 1; if (c >= m) break; if (c + 1 < m && H[c + 1] < H[c]) c++; if (H[c] >= f) break; H[i] = H[c]; K[i] = K[c]; i = c; } H[i] = f; K[i] = v; } return r; }; push(0, s);
    while (H.length && it++ < 26000) {
      const c = pop(); if (c === e) { ok = true; break; } const cx = c % n, cy = (c / n) | 0, gc = g[c]; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const x = cx + dx, y = cy + dy; if (x < 1 || y < 1 || x >= n - 1 || y >= NH - 1) continue; const k = y * n + x; if (this.nav[k] || dx && dy && (this.nav[cy * n + x] || this.nav[y * n + cx])) continue; let w = dx && dy ? 1.414 : 1; if (this.navLow[k + 1] || this.navLow[k - 1] || this.navLow[k + n] || this.navLow[k - n]) w += .5; if (avoid) { const d = hypot(X0 + (x + .5) * NAV - avoid.x, Z0 + (y + .5) * NAV - avoid.z); if (d < avoid.r) w += (avoid.r - d) * .5; } const ng = gc + w; if (st[k] !== id || ng < g[k] - 1e-4) { st[k] = id; g[k] = ng; from[k] = c; const hx = abs(ex - x), hy = abs(ey - y); push(ng + max(hx, hy) + .414 * min(hx, hy), k); } }
    }
    if (!ok) return null; const P = []; for (let c = e; c !== -1; c = from[c]) P.push([X0 + (c % n + .5) * NAV, Z0 + (((c / n) | 0) + .5) * NAV]); P.reverse(); const out = []; let i = 0; while (i < P.length - 1) { let j = min(P.length - 1, i + 24); while (j > i + 1 && !this.walk(P[i], P[j])) j--; out.push(P[j]); i = j; } return out.length ? out : [P[0]];
  }
  walk(a, b) { const d = hypot(b[0] - a[0], b[1] - a[1]), k = Math.ceil(d * 4); for (let i = 1; i < k; i++) { const t = i / k; if (!this.free(lerp(a[0], b[0], t), lerp(a[1], b[1], t))) return false; } return true; }
  update(dt) { for (const d of Object.values(this.dyn)) { if (d.to !== undefined && d.a !== d.to) { const s = d.v = (d.v || 0) * Math.exp(-dt * 1.3); d.a += s * dt; if (d.v > 0 && d.a > d.to || d.v < 0 && d.a < d.to) { d.a = d.to + (d.a - d.to) * -.0; d.v = 0; } d.g.rotation.y = d.a; } } }
  lightDyn() { for (const d of Object.values(this.dyn)) { const p = d.o.clone(); p.y = 1.4; p.z += .4; for (const m of d.g.children) this.probe(p, m.material.uniforms.amb.value); } }
}
