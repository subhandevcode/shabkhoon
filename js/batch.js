// batch.js: the map in a few big buffers.
// Every draw command costs the processor time, no matter how small the piece is, and a small laptop manages only a few hundred
// per frame. So all pieces that share a material sit in one buffer, and one command draws the list of pieces that are in view.
import * as THREE from 'three';
export class Batch extends THREE.Mesh {
  constructor(geometry, material, parts) { // parts: [{ i0, n, box, id }], in the order they have in the index
    super(geometry, material); const N = parts.length; this.parts = parts; this.isBatchedMesh = true; this.matrixAutoUpdate = false; this.frustumCulled = false;
    this._multiDrawStarts = new Int32Array(N); this._multiDrawCounts = new Int32Array(N); this._multiDrawCount = 0;
    this._multiDrawInstances = this._matricesTexture = this._indirectTexture = this._colorsTexture = this.colorTexture = null; this.show(true); // fields that three.js expects on every batch
  }
  // List the pieces to draw. Neighbours in the buffer become one entry. With all = true everything is drawn.
  show(all) {
    const S = this._multiDrawStarts, C = this._multiDrawCounts; let k = -1, end = -1;
    for (const p of this.parts) { if (!all && !(p.src || p).on) continue; if (p.i0 === end) C[k] += p.n; else { k++; S[k] = p.i0 * 4; C[k] = p.n; } end = p.i0 + p.n; }
    this._multiDrawCount = k + 1; this.visible = k >= 0; return this;
  }
}
// Glue pieces together. Each one is { a: { name: array }, index, id, ... }, spec says what an array means: { name: [size, normalized] }
export function join(list, spec, material) {
  const G = new THREE.BufferGeometry(), names = Object.keys(spec); let nv = 0, ni = 0; for (const p of list) { p.v = p.a.position.length / 3; nv += p.v; ni += p.index.length; }
  for (const k of names) { const [size, norm] = spec[k], A = new list[0].a[k].constructor(nv * size); let o = 0; for (const p of list) { A.set(p.a[k], o); o += p.a[k].length; } G.setAttribute(k, new THREE.BufferAttribute(A, size, norm)); }
  const ix = new Uint32Array(ni), all = new THREE.Box3(), parts = []; let v0 = 0, i0 = 0;
  for (const p of list) { const s = p.index, n = s.length, box = new THREE.Box3().setFromArray(p.a.position); for (let i = 0; i < n; i++) ix[i0 + i] = s[i] + v0; parts.push({ i0, n, box, id: p.id }); all.union(box); p.i0 = i0; v0 += p.v; i0 += n; }
  G.setIndex(new THREE.BufferAttribute(ix, 1)); G.boundingBox = all; G.boundingSphere = all.getBoundingSphere(new THREE.Sphere()); return new Batch(G, material, parts);
}
// Only the shape of the large surfaces, for a first quick pass that settles which surface is in front. After it the expensive
// lighting runs once per pixel; without it nearly every pixel of this map was lit twice.
export function skeleton(batches, material, least = .02) {
  const take = []; let nv = 0, ni = 0; for (const b of batches) { const P = b.geometry.attributes.position.array, I = b.geometry.index.array; for (const q of b.parts) { let area = 0; for (let i = q.i0; i < q.i0 + q.n; i += 3) { const a = I[i] * 3, b2 = I[i + 1] * 3, c = I[i + 2] * 3, x = P[b2] - P[a], y = P[b2 + 1] - P[a + 1], z = P[b2 + 2] - P[a + 2], u = P[c] - P[a], v = P[c + 1] - P[a + 1], w = P[c + 2] - P[a + 2]; area += Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) / 2; } if (area / (q.n / 3) > least) { let lo = 1e9, hi = 0; for (let i = q.i0; i < q.i0 + q.n; i++) { const k = I[i]; if (k < lo) lo = k; if (k > hi) hi = k; } take.push({ q, P, I, lo, hi }); nv += hi - lo + 1; ni += q.n; } } }
  const G = new THREE.BufferGeometry(), pos = new Float32Array(nv * 3), ix = new Uint32Array(ni), parts = []; let v = 0, i0 = 0;
  for (const { q, P, I, lo, hi } of take) { pos.set(P.subarray(lo * 3, (hi + 1) * 3), v * 3); for (let i = 0; i < q.n; i++) ix[i0 + i] = I[q.i0 + i] - lo + v; parts.push({ i0, n: q.n, src: q }); v += hi - lo + 1; i0 += q.n; }
  G.setAttribute('position', new THREE.BufferAttribute(pos, 3)); G.setIndex(new THREE.BufferAttribute(ix, 1)); G.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200); return new Batch(G, material, parts);
}
