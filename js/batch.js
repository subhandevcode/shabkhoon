// batch.js: the map in a few big buffers.
// Every draw command costs the processor time, no matter how small the piece is, and a small laptop manages only a few hundred
// per frame. So all pieces that share a material sit in one buffer, and one command draws the list of pieces that are in view.
import * as THREE from 'three';
export class Batch extends THREE.Mesh {
  constructor(geometry, material, parts) { // parts: [{ i0, n, box, id }], in the order they have in the index
    super(geometry, material); const N = parts.length; this.parts = parts; this.isBatchedMesh = true; this.matrixAutoUpdate = false; this.frustumCulled = false;
    this._multiDrawStarts = new Int32Array(N); this._multiDrawCounts = new Int32Array(N); this._multiDrawCount = 0;
    this._multiDrawInstances = this._matricesTexture = this._indirectTexture = this._colorsTexture = this.colorTexture = null; this.show(); // fields that three.js expects on every batch
  }
  // List the pieces to draw. Neighbours in the buffer become one entry. Without a test everything is drawn.
  show(test) {
    const S = this._multiDrawStarts, C = this._multiDrawCounts; let k = -1, end = -1;
    for (const p of this.parts) { if (test && !test(p)) continue; if (p.i0 === end) C[k] += p.n; else { k++; S[k] = p.i0 * 4; C[k] = p.n; } end = p.i0 + p.n; }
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
