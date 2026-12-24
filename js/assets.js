// assets.js: loads packed arrays, textures and sounds, with one progress counter.
import * as THREE from 'three';
export const prog = { need: 0, got: 0, cb: null, add(n = 1) { this.need += n; }, hit(n = 1) { this.got += n; this.cb?.(this.got / Math.max(1, this.need)); } };
const TYPES = { f4: Float32Array, u2: Uint16Array, i2: Int16Array, u1: Uint8Array, i1: Int8Array, u4: Uint32Array };
async function grab(url) {
  let err; for (let k = 0; k < 3; k++) { try { const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url); return r; } catch (e) { err = e; await new Promise(s => setTimeout(s, 400 * (k + 1))); } } throw err;
}
export async function pack(name) {
  prog.add(); const j = await (await grab('data/' + name + '.json')).json(), s = atob(j.z), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  const ab = await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer(), hl = new Uint32Array(ab, 0, 1)[0], h = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, hl)));
  const P = { m: h.m, has: n => n in h.a, get(n) { const [t, o, l] = h.a[n]; return new TYPES[t](ab, 4 + hl + o, l); }, undelta(n, k) { const [t, o, l] = h.a[n], a = new TYPES[t](ab.slice(4 + hl + o, 4 + hl + o + l * TYPES[t].BYTES_PER_ELEMENT)); for (let i = k; i < l; i++) a[i] += a[i - k]; return a; } };
  prog.hit(); return P;
}
export const json = async n => (await grab('data/' + n + '.json')).json();
// geometry of one packed part. Everything is padded to four components: GPUs like aligned data.
export function geo(P, n, g, o = {}) {
  const p = P.undelta(n + '.p', 3), nn = P.undelta(n + '.n', 3), u = P.undelta(n + '.u', 2), i = P.undelta(n + '.i', 1), N = p.length / 3, G = new THREE.BufferGeometry(), pos = new Float32Array(N * 3), nor = new Int8Array(N * 4), uv = new Float32Array(N * 2), [po, ps] = g.p, [uo, us] = g.u;
  for (let a = 0; a < N; a++) { for (let k = 0; k < 3; k++) { pos[a * 3 + k] = p[a * 3 + k] * ps[k] + po[k]; nor[a * 4 + k] = nn[a * 3 + k]; } uv[a * 2] = u[a * 2] * us[0] + uo[0]; uv[a * 2 + 1] = u[a * 2 + 1] * us[1] + uo[1]; }
  G.setAttribute('position', new THREE.BufferAttribute(pos, 3)); G.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); G.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); G.setIndex(new THREE.BufferAttribute(i, 1)); G.computeBoundingSphere(); return G;
}
export const tex = {}, state = { div: 1, aniso: 4, upload: null };
const jobs = {}; let busy = 0; const queue = []; const enter = () => busy < 3 ? (busy++, Promise.resolve()) : new Promise(r => queue.push(r)), leave = () => { const n = queue.shift(); if (n) n(); else busy--; };
export function texture(name, { srgb = true, rep = true, mip = true, file, keep = false } = {}) {
  if (jobs[name]) return jobs[name]; prog.add();
  return jobs[name] = (async () => { // download freely, but unpack only three pictures at a time: unpacked they are about a hundred times bigger
    const small = state.div > 1 && !keep, b = await (await grab((small ? 'tex/half/' : 'tex/') + (file || name))).blob(); await enter(); try { // lighter settings fetch the half-size set: a quarter of the data to download and unpack
      const how = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }; let im = await createImageBitmap(b, { ...how, imageOrientation: 'flipY' });
      const d = small ? state.div / 2 : 1; if (d > 1 && im.width > 256) { const w = Math.max(256, im.width / d), h = Math.max(4, im.height * w / im.width); const s = await createImageBitmap(im, { ...how, resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' }).catch(() => null); if (s) { im.close?.(); im = s; } }
      const t = new THREE.Texture(im); t.flipY = false; t.premultiplyAlpha = false; t.unpackAlignment = 4; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = rep ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.generateMipmaps = mip; t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = mip ? state.aniso : 1; t.needsUpdate = true; tex[name] = t;
      if (state.upload) { await state.upload(t); im.close?.(); } prog.hit(); return t;
    } finally { leave(); }
  })();
}
