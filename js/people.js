// people.js: bodies. Motion-captured legs, procedural aim and hands on the weapon, falling bodies.
import * as THREE from 'three';
import { pack, geo, texture } from './assets.js';
import { join } from './batch.js';
import { V, clamp, lerp, damp, smooth, rnd } from './world.js';
const { sin, cos, abs, max, min, floor, hypot, PI, sqrt, atan2, acos, exp } = Math;
export const PAR = [-1, 0, 1, 2, 3, 4, 3, 6, 7, 8, 3, 10, 11, 12, 0, 14, 15, 16, 0, 18, 19, 20, 5, 5];
export const wrap = a => { a = (a + PI) % (2 * PI); if (a < 0) a += 2 * PI; return a - PI; };
const Q = () => new THREE.Quaternion(), UP = V(0, 1, 0), X = V(1, 0, 0), Z = V(0, 0, 1);
const t1 = V(), t2 = V(), t3 = V(), t4 = V(), t5 = V(), t6 = V(), q1 = Q(), q2 = Q(), q3 = Q(), m1 = new THREE.Matrix4();
// rotation that carries the frame (d0, p0) onto (d, p): d = bone direction, p = where the joint points
const frame = (out, d, p) => { const a = t4.copy(d).normalize(), c = t5.crossVectors(a, p).normalize(), b = t6.crossVectors(c, a); return out.setFromRotationMatrix(m1.makeBasis(a, b, c)); };
export const swing = (out, d0, p0, d, p) => { frame(q2, d0, p0).invert(); return frame(out, d, p).multiply(q2); };

// weapons as seen in other people's hands: butt, grip and support points in weapon space
export const HOLD = {
  barq: { mesh: 'barq3', tex: 'barq', butt: [0, -.028, .012], R: [.010, -.062, -.128], L: [-.030, -.060, -.385], mag: [0, -.16, -.335], muz: [0, .0, -.80], eject: [.03, .01, -.33] },
  ak: { mesh: 'ak', tex: 'ak', butt: [0, .035, .262], R: [.008, -.045, .052], L: [-.028, .015, -.205], mag: [0, -.12, -.20], muz: [0, .055, -.60], eject: [.03, .07, -.10] },
};
const L3 = a => V(a[0], a[1], a[2]);

export class People {
  constructor(g) { this.g = g; this.kinds = {}; this.guns = {}; }
  async load(kinds, gunPack) {
    const T = {}; const [C, ...ps] = await Promise.all([pack('clips'), ...kinds.map(k => pack('ch_' + k)), ...kinds.flatMap(k => [texture(`c_${k}_a.webp`, { rep: false }).then(t => { T[k + 'a'] = t; }), texture(`c_${k}_n.jpg`, { srgb: false, rep: false }).then(t => { T[k + 'n'] = t; })])]);
    this.clips = {}; for (const [k, c] of Object.entries(C.m)) this.clips[k] = { n: c.f, sp: c.sp, T: (c.f - 1) / c.fps, q: C.get(k + '.q'), y: C.get(k + '.y') };
    kinds.forEach((k, i) => { const P = ps[i], K = this.kinds[k] = { rest: P.m.rest.map(L3), hand: {}, parts: P.m.parts, ta: T[k + 'a'], tn: T[k + 'n'], geo: {} }; for (const s of 'LR') K.hand[s] = Object.fromEntries(Object.entries(P.m.hand[s]).map(([a, b]) => [a, L3(b)])); for (const l of 'ml') { const d = P.m.lod[l], G = geo(P, l, d); G.setAttribute('skinIndex', new THREE.BufferAttribute(P.get(l + '.j'), 4)); G.setAttribute('skinWeight', new THREE.BufferAttribute(P.get(l + '.w'), 4, true)); G.boundingSphere = new THREE.Sphere(V(0, .9, 0), 1.7); K.geo[l] = { g: G, sub: d.sub }; } });
    gunPack = await gunPack; for (const h of Object.values(HOLD)) { const parts = Object.keys(gunPack.m.g[h.mesh]).filter(p => p !== 'glass').map(p => this.g.gunGeo(h.mesh, p)), a = g => g.attributes; this.guns[h.mesh] = [join(parts.map(g => ({ a: { position: a(g).position.array, normal: a(g).normal.array, uv: a(g).uv.array }, index: g.index.array })), { position: [3], normal: [4, true], uv: [2] }).geometry]; } // a soldier's rifle never comes apart: one piece, one draw command
  }
}

export class Body {
  constructor(g, kind, o = {}) {
    const K = this.K = g.people.kinds[kind], G = g.gfx; this.g = g; this.kind = kind; this.q = Array.from({ length: 24 }, Q); this.p = Array.from({ length: 24 }, () => V()); this.pos = V(); this.yaw = 0; this.ay = 0; this.ap = 0; this.vel = V(); this.ph = rnd(); this.it = rnd(5); this.crouch = 0; this.raise = 1; this.alive = 0; this.kick = 0; this.rl = 0; this.fl = V(); this.jaw = 0; this.blink = rnd(3); this.lean = 0; this.mode = 'gun'; this.throwT = 0;
    this.amb = Array.from({ length: 6 }, () => V(.2, .2, .2)); this.ambT = Array.from({ length: 6 }, () => V(.2, .2, .2)); this.ambC = 0; const bq = { value: Array.from({ length: 24 }, () => new THREE.Vector4(0, 0, 0, 1)) }, bt = { value: Array.from({ length: 24 }, () => V()) }; this.bq = bq; this.bt = bt;
    const amb = { value: this.amb }, mat = this.mat = G.mat({ SKIN: 1, CUBE: 1, CUTOUT: 1 }, { tA: { value: K.ta }, tN: { value: K.tn }, bq, bt, amb, tint: { value: V(...(o.tint || [1, 1, 1])) }, nK: { value: 1 }, roK: { value: 1.3 } }, { side: THREE.DoubleSide });
    // body parts that follow each other in the buffer are drawn in one go
    const show = o.parts || K.parts; this.root = new THREE.Group(); this.lod = {}; for (const l of 'ml') { const s = K.geo[l], gg = new THREE.BufferGeometry(); for (const [n, a] of Object.entries(s.g.attributes)) gg.setAttribute(n, a); gg.setIndex(s.g.index); gg.boundingSphere = s.g.boundingSphere; let run = null; s.sub.forEach(([a, b], i) => { if (!show.includes(K.parts[i]) || b <= a) return; if (run && run[1] === a) run[1] = b; else { if (run) gg.addGroup(run[0] * 3, (run[1] - run[0]) * 3, 0); run = [a, b]; } }); if (run) gg.addGroup(run[0] * 3, (run[1] - run[0]) * 3, 0); const m = new THREE.Mesh(gg, [mat]); m.visible = l === 'm'; this.root.add(m); this.lod[l] = m; }
    const sm = this.sm = new THREE.Mesh(this.lod.l.geometry, [G.castMat(true, { bq, bt })]); sm.matrixAutoUpdate = false; sm.frustumCulled = false; sm.on = () => this.root.visible; G.dcast.push(sm); G.scene.add(this.root);
    this.gunN = o.gun; if (o.gun) { const h = this.hold = HOLD[o.gun]; this.gun = new THREE.Group(); const gm = G.mat({ CUBE: 1, METAL: 1 }, { tA: { value: g.gunTex[h.tex + 'a'] }, tN: { value: g.gunTex[h.tex + 'n'] }, amb }); this.gunMag = null; for (const [i, ge] of g.people.guns[h.mesh].entries()) { const m = new THREE.Mesh(ge, gm); this.gun.add(m); const s = new THREE.Mesh(ge, g.world.dcm); s.matrixAutoUpdate = false; s.frustumCulled = false; s.src = m; s.on = () => this.gun.visible && this.root.visible; s.onBeforeShadowSync = () => s.matrixWorld.copy(m.matrixWorld); G.dcast.push(s); (this.gs ||= []).push(s); } G.scene.add(this.gun); this.gun.matrixAutoUpdate = false; }
    this.acc = new Float32Array(88); this.py = 0; this.len = {}; const r = K.rest, L = (a, b) => r[a].distanceTo(r[b]); this.len = { th: L(14, 15), ca: L(15, 16), ua: L(7, 8), fa: L(8, 9) }; this.muz = V(); this.rag = null;
  }
  dispose() { const G = this.g.gfx; G.scene.remove(this.root); this.mat.dispose(); for (const l of 'ml') this.lod[l].geometry.index = null; const kill = new Set([this.sm, ...(this.gs || [])]); G.dcast = G.dcast.filter(o => !kill.has(o)); if (this.gun) G.scene.remove(this.gun); }
  clip(n, ph, w) { // add one clip frame to the pose accumulator
    if (w < .002) return; const c = this.g.people.clips[n], A = this.acc, t = (ph - floor(ph)) * (c.n - 1), i = min(c.n - 2, floor(t)), f = t - i, a = i * 88, b = a + 88, q = c.q, s = w / 32767;
    for (let k = 0; k < 88; k += 4) { const g = 1 - f, x = q[a + k] * g + q[b + k] * f, y = q[a + k + 1] * g + q[b + k + 1] * f, z = q[a + k + 2] * g + q[b + k + 2] * f, v = q[a + k + 3] * g + q[b + k + 3] * f, d = A[k] * x + A[k + 1] * y + A[k + 2] * z + A[k + 3] * v, e = d < 0 ? -s : s; A[k] += x * e; A[k + 1] += y * e; A[k + 2] += z * e; A[k + 3] += v * e; } this.py += (c.y[i * 3 + 1] * (1 - f) + c.y[i * 3 + 4] * f) * w;
  }
  fk(from = 1) { const r = this.K.rest, p = this.p, q = this.q; for (let b = from; b < 24; b++) { const a = PAR[b]; p[b].subVectors(r[b], r[a]).applyQuaternion(q[a]).add(p[a]); } }
  leg(h, tgt, pole) { this.ik(h, h + 1, h + 2, this.len.th, this.len.ca, tgt, pole, Z); }
  ik(a, b, c, la, lb, tgt, pole, p0) {
    const P = this.p, r = this.K.rest, d = t1.subVectors(tgt, P[a]), L = clamp(d.length(), .05, (la + lb) * .999); d.normalize(); const x = (la * la - lb * lb + L * L) / (2 * L), h = sqrt(max(0, la * la - x * x)); const n = t2.copy(pole).addScaledVector(d, -pole.dot(d)); if (n.lengthSq() < 1e-6) n.set(0, 0, 1); n.normalize(); P[b].copy(P[a]).addScaledVector(d, x).addScaledVector(n, h); P[c].copy(P[a]).addScaledVector(d, L); const nn = n.clone();
    swing(this.q[a], t1.subVectors(r[b], r[a]).clone(), p0, t2.subVectors(P[b], P[a]).clone(), nn); swing(this.q[b], t1.subVectors(r[c], r[b]).clone(), p0, t2.subVectors(P[c], P[b]).clone(), nn);
  }
  update(dt, cam) {
    if (this.rag) { this.ragdoll(dt); this.finish(dt, cam); return; }
    const A = this.acc, sp = hypot(this.vel.x, this.vel.z), C = this.g.people.clips; this.it += dt; A.fill(0); this.py = 0;
    if (this.mode === 'sit') { this.clip('sit', this.it / C.sit.T, 1); this.finishPose(); this.p[0].set(0, this.py + this.K.rest[0].y - .895, 0); this.fk(); this.face(dt); this.finish(dt, cam); return; }
    // hips follow the way we walk, the chest follows the way we aim
    const mv = atan2(this.vel.x, this.vel.z); let back = false; if (sp > .35) { let d = wrap(mv - this.ay); if (abs(d) > 1.95) { back = true; d = wrap(d + PI); } const want = this.ay + clamp(d, -1.05, 1.05); this.yaw += wrap(want - this.yaw) * (1 - exp(-9 * dt)); } else { const d = wrap(this.ay - this.yaw); if (abs(d) > .85 || this.turn) { this.turn = abs(d) > .08; this.yaw += clamp(d, -4.2 * dt, 4.2 * dt); if (this.turn) this.ph += dt * .8; } }
    const N = [['idle', 0], ['walk', 1.01], ['walkf', 1.5], ['run', 2.88], ['sprint', 5.84]], W = [0, 0, 0, 0, 0]; let i = 0; while (i < 3 && sp > N[i + 1][1]) i++; const f = clamp((sp - N[i][1]) / (N[i + 1][1] - N[i][1])); W[i] = 1 - f; W[i + 1] = f; if (this.turn && sp < .35) { W[0] = .35; W[1] = .65; } let st = 0, sw = 0; for (let k = 1; k < 5; k++) { const c = C[N[k][0]]; st += W[k] * c.sp * c.T; sw += W[k]; } if (sw > .01 && sp > .05) this.ph += (back ? -1 : 1) * dt * sp / max(.7, st / sw); 
    this.clip('idle', this.it / C.idle.T, W[0]); for (let k = 1; k < 5; k++) this.clip(N[k][0], this.ph, W[k]); this.finishPose();
    const c = this.crouch, r = this.K.rest, p = this.p, q = this.q; p[0].set(0, this.py + r[0].y - .895, 0); this.fk(14 - 13);
    if (this.mode === 'gun') {
      const ry = wrap(this.ay - this.yaw), ap = this.ap, up = this.raise, fast = smooth(3.4, 5.2, sp) * (1 - this.fireK), aw = lerp(.86, .35, fast) * lerp(.55, 1, up);
      const FL = p[16].clone(), FR = p[20].clone(); if (c > .02 || this.lean) { const k = c * (1 - sw * .7); FL.z += .17 * k; FL.x += .05 * k; FR.z -= .22 * k; FR.x -= .04 * k; p[0].y -= c * .37; p[0].z -= c * .05; p[0].x += this.lean * .16; q[0].premultiply(q1.setFromAxisAngle(X, c * .20)); }
      const br = sin(this.it * 1.7) * .012, lw = .10 + c * .22 + fast * .20, bl = -.38 * up * (1 - fast); const S = (b, k) => { q3.setFromAxisAngle(UP, ry * k + bl * k); q3.multiply(q1.setFromAxisAngle(X, -ap * k + lw * k + br)); q3.multiply(q1.setFromAxisAngle(Z, -this.lean * .28 * k)); if (this.fl.lengthSq() > 1e-5) q3.premultiply(q1.setFromAxisAngle(t1.copy(this.fl).normalize(), this.fl.length() * k)); q[b].slerp(q3, aw); }; S(1, .34); S(2, .62); S(3, .92); this.fk(1); q[6].slerp(q[3], .8); q[10].slerp(q[3], .8);
      const hd = q1.setFromAxisAngle(UP, clamp(ry, -1.3, 1.3)).multiply(q2.setFromAxisAngle(X, -ap * .9 + .05 * up + this.kick * -.05)).multiply(q3.setFromAxisAngle(Z, .10 * up * (1 - fast))); q[4].copy(q[3]).slerp(hd, .5); q[5].copy(hd); this.fk(1);
      if (c > .02 || this.lean) { const kn = t3.set(.10, 0, 1).applyAxisAngle(UP, 0).clone(); this.leg(14, FL, kn); this.leg(18, FR, t3.set(-.16, 0, 1).clone()); this.fkFeet(); }
      this.arms(dt, ry, ap, up, fast);
    } else if (this.mode === 'walk') { const ry = clamp(wrap(this.ay - this.yaw), -.9, .9); q[5].premultiply(q1.setFromAxisAngle(UP, ry * .8)); this.fk(1); }
    this.face(dt); this.kick = damp(this.kick, 0, 14, dt); this.fl.multiplyScalar(exp(-7 * dt)); this.finish(dt, cam);
  }
  get fireK() { return this._fk || 0; } set fireK(v) { this._fk = v; }
  fkFeet() { const r = this.K.rest; for (const h of [14, 18]) this.p[h + 3].subVectors(r[h + 3], r[h + 2]).applyQuaternion(this.q[h + 2]).add(this.p[h + 2]); }
  finishPose() { const A = this.acc; for (let b = 0; b < 22; b++) { const k = b * 4, l = 1 / (hypot(A[k], A[k + 1], A[k + 2], A[k + 3]) || 1); this.q[b].set(A[k] * l, A[k + 1] * l, A[k + 2] * l, A[k + 3] * l); } this.q[22].copy(this.q[5]); this.q[23].copy(this.q[5]); }
  arms(dt, ry, ap, up, fast) {
    const h = this.hold, p = this.p, q = this.q; if (!h) return; const low = 1 - up, dA = t3.set(sin(ry), 0, cos(ry)); const yw = ry + lerp(0, .72, max(low, fast)), pt = lerp(ap, -.55, low * (1 - fast)) * (1 - fast) + fast * .55 + this.kick * .05; const D = V(sin(yw) * cos(pt), sin(pt), cos(yw) * cos(pt)), Rt = V().crossVectors(D, UP).normalize(), U = V().crossVectors(Rt, D), gq = (this.gq ||= Q()).setFromRotationMatrix(m1.makeBasis(Rt, U, t1.copy(D).negate())); gq.multiply(q1.setFromAxisAngle(Z, -.06));
    const S = V().copy(p[11]).addScaledVector(dA, .055 - this.kick * .035).add(t1.set(.055 * cos(ry), .012 - low * .10 - fast * .16, -.055 * sin(ry))); const G = (this.gp ||= V()).copy(S).sub(L3(h.butt).applyQuaternion(gq)); this.gd = D;
    const gun = v => L3(v).applyQuaternion(gq).add(G), dir = (x, y, z) => V(x, y, z).applyQuaternion(gq); const H = this.K.hand;
    const hand = (s, w, f, k) => { const b = s === 'R' ? 13 : 9, a = s === 'R' ? 11 : 7, pole = s === 'R' ? V(-.75, -.75, -.25) : V(.55, -.85, .05); pole.applyAxisAngle(UP, ry); this.ik(a, a + 1, a + 2, this.len.ua, this.len.fa, w, pole, t6.set(0, 0, -1).clone()); swing(q[b], H[s].f, H[s].k, f, k); }; hand('R', gun(h.R), dir(0, -.22, -.97), dir(0, .97, -.22));
    let L = gun(h.L), f = dir(.52, .30, -.80), k = dir(-.80, .10, -.58); if (this.rl > 0) { const t = 1 - this.rl, mg = gun(h.mag), belt = V(.17, .02, .12).applyQuaternion(q[0]).add(p[0]); const e = (a, b) => smooth(a, b, t); L.lerp(mg, e(0, .18)); L.lerp(belt, e(.26, .44)); L.lerp(mg, e(.50, .68)); L.lerp(gun(h.L), e(.80, 1)); const m = e(0, .18) * (1 - e(.8, 1)); f.lerp(dir(.15, .75, -.6), m); k.lerp(dir(-.4, .3, -.85), m); f.normalize(); }
    if (this.throwT > 0) { const t = 1 - this.throwT, w = V(.32, lerp(1.35, 1.85, smooth(0, .45, t)), lerp(-.25, .62, smooth(.45, .8, t))).applyAxisAngle(UP, ry); L.lerp(w, smooth(0, .25, t) * (1 - smooth(.85, 1, t))); f.lerp(V(0, .8, .6).applyAxisAngle(UP, ry), .8).normalize(); }
    hand('L', L, f, k); this.muzL = gun(h.muz); this.ejL = gun(h.eject);
  }
  face(dt) { this.blink -= dt; if (this.blink < 0) this.blink = rnd(1.8, 5); const b = this.blink < .16 ? sin((.16 - this.blink) / .16 * PI) : 0; this.q[22].copy(this.q[5]).multiply(q1.setFromAxisAngle(X, this.jaw * .20)); this.q[23].copy(this.q[5]).multiply(q1.setFromAxisAngle(X, b * .55 + this.squint * .1)); this.fk(22); }
  get squint() { return this.mode === 'gun' ? this.raise : 0; }
  finish(dt, cam) {
    const r = this.K.rest, B = this.bq.value, T = this.bt.value; for (let b = 0; b < 24; b++) { const q = this.q[b]; B[b].set(q.x, q.y, q.z, q.w); T[b].copy(r[b]).applyQuaternion(q).negate().add(this.p[b]); }
    const R = this.root; R.position.copy(this.pos); R.rotation.y = this.rag ? this.rag.yaw : this.yaw; R.updateMatrixWorld(true); this.sm.matrixWorld.copy(R.matrixWorld); const d = cam ? cam.position.distanceTo(this.pos) : 0; const near = d < (this.g.gfx.tier === 'low' ? 9 : 24); this.lod.m.visible = near; this.lod.l.visible = !near;
    if (this.gun) { if (this.drop) this.dropGun(dt); else { this.gun.matrix.compose(this.gp || UP, this.gq || q1.identity(), t1.set(1, 1, 1)).premultiply(R.matrixWorld); this.gun.matrixWorldNeedsUpdate = true; if (this.muzL) this.muz.copy(this.muzL).applyMatrix4(R.matrixWorld); } }
    if ((this.ambC -= dt) < 0) { this.ambC = .12 + rnd(.06); t1.copy(this.pos); t1.y += this.rag ? .4 : 1.1; this.g.world.probe(t1, this.ambT); } const k = 1 - exp(-8 * dt); for (let i = 0; i < 6; i++) this.amb[i].lerp(this.ambT[i], k);
  }
  world(b, out = V()) { return out.copy(this.p[b]).applyMatrix4(this.root.matrixWorld); }
  headPos(out = V()) { return out.set(0, .09, .03).applyQuaternion(this.q[5]).add(this.p[5]).applyMatrix4(this.root.matrixWorld); }
  // ray against head, chest and limbs
  hit(o, d, far) {
    if (t1.subVectors(this.pos, o).addScaledVector(d, -t1.dot(d)).lengthSq() > 5) return null; let best = far, part = null; const seg = (a, b, r, n) => { const u = t2.subVectors(b, a), w = t3.subVectors(o, a), A = u.dot(u), B = u.dot(d), D = d.dot(w), E = u.dot(w), den = A - B * B; let s = den > 1e-6 ? clamp((E - B * D) / den) : 0, t = B * s - D; if (t < 0) return; const px = o.x + d.x * t - a.x - u.x * s, py = o.y + d.y * t - a.y - u.y * s, pz = o.z + d.z * t - a.z - u.z * s, m = px * px + py * py + pz * pz; if (m < r * r) { const h = t - sqrt(r * r - m); if (h < best) { best = max(0, h); part = n; } } };
    const h = this.headPos(V()), n = this.world(4), pl = this.world(0); seg(h, t4.copy(h).setY(h.y + .04).clone(), .125, 'head'); seg(pl, n, .205, 'body'); for (const a of [14, 18]) { const k = this.world(a + 1); seg(this.world(a), k, .10, 'leg'); seg(k, this.world(a + 2), .085, 'leg'); } for (const a of [7, 11]) seg(this.world(a), this.world(a + 1), .07, 'arm'); return part ? { t: best, part } : null;
  }
  // ================= falling =================
  fall(imp, at) {
    const M = this.root.matrixWorld, id = [0, 3, 5, 7, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19, 20], R = this.rag = { yaw: this.yaw, id, x: {}, o: {}, L: [], t: 0, still: 0, q0: this.q.map(q => q.clone()), d0: {} }; const inv = R.inv = M.clone().invert(); R.M = M.clone();
    for (const b of id) { R.x[b] = this.world(b); R.o[b] = R.x[b].clone().addScaledVector(this.vel, -1 / 60); } R.x[24] = this.headPos(V()).setY(this.headPos(V()).y + .1); R.o[24] = R.x[24].clone().addScaledVector(this.vel, -1 / 60);
    const j = (a, b, k = 1) => R.L.push([a, b, R.x[a].distanceTo(R.x[b]), k]); j(0, 3); j(3, 5); j(5, 24); j(3, 24, .6); j(3, 7); j(3, 11); j(7, 11); j(0, 7, .8); j(0, 11, .8); j(7, 8); j(8, 9); j(11, 12); j(12, 13); j(0, 14); j(0, 18); j(14, 18); j(3, 14, .8); j(3, 18, .8); j(14, 15); j(15, 16); j(18, 19); j(19, 20); j(5, 7, .7); j(5, 11, .7); j(7, 14, .35); j(11, 18, .35);
    const near = at || R.x[3]; for (const b of [...id, 24]) { const w = exp(-R.x[b].distanceToSquared(near) * 5) + .22; R.o[b].addScaledVector(imp, -w / 60); } const buck = rnd(.6, 1.6); R.o[15].addScaledVector(V(sin(this.yaw), 0, cos(this.yaw)), -buck / 60); R.o[19].addScaledVector(V(sin(this.yaw), 0, cos(this.yaw)), -buck / 60);
    const dir = (a, b) => this.p[b].clone().sub(this.p[a]).normalize(); for (const [a, b] of [[7, 8], [8, 9], [11, 12], [12, 13], [14, 15], [15, 16], [18, 19], [19, 20], [5, 24]]) R.d0[a] = b === 24 ? V(0, 1, 0).applyQuaternion(this.q[5]) : dir(a, b); R.tor = this.torso(R, true); this.drop = this.gun ? { v: this.vel.clone().multiplyScalar(.5).add(V(rnd(-.8, .8), rnd(.5, 1.6), rnd(-.8, .8))), w: V(rnd(-5, 5), rnd(-4, 4), rnd(-5, 5)), rest: false } : null;
  }
  torso(R, init) { // two frames: hips and chest, from particles
    const f = (a, l, r) => { const y = t1.subVectors(a[1], a[0]).normalize().clone(), x = t2.subVectors(l, r).normalize().clone(), z = V().crossVectors(x, y).normalize(); x.crossVectors(y, z); return Q().setFromRotationMatrix(m1.makeBasis(x, y, z)); }, x = R.x, h = f([x[0], x[3]], x[14], x[18]), c = f([x[0], x[5]], x[7], x[11]); if (init) return [h, c]; return [h, c];
  }
  ragdoll(dt) {
    const R = this.rag, W = this.g.world; if (R.still > 1) return; R.t += dt; const n = min(4, Math.ceil(dt * 60 / 1.01)), h = min(dt / n, 1 / 40); let mv = 0; const all = [...R.id, 24], rad = { 0: .12, 3: .13, 5: .09, 24: .09 };
    for (let s = 0; s < n; s++) {
      for (const b of all) { const x = R.x[b], o = R.o[b], vx = (x.x - o.x) * .985, vy = (x.y - o.y) * .985, vz = (x.z - o.z) * .985; o.copy(x); x.x += vx; x.y += vy - 9.8 * h * h; x.z += vz; mv += abs(vx) + abs(vy) + abs(vz); }
      for (let k = 0; k < 7; k++) {
        for (const [a, b, l, w] of R.L) { const A = R.x[a], B = R.x[b], d = t1.subVectors(B, A), m = d.length() || 1e-4, e = (m - l) / m * .5 * w; A.addScaledVector(d, e); B.addScaledVector(d, -e); }
        for (const b of all) { const x = R.x[b], r = rad[b] || .06; const fl = W.floor(x.x, x.z, x.y + .1, .02) + r; if (x.y < fl && fl - x.y < .6) { x.y = fl; const o = R.o[b]; o.x += (x.x - o.x) * .45; o.z += (x.z - o.z) * .45; o.y = lerp(o.y, x.y, .6); } if (k === 0 && (b === 0 || b === 5 || b === 3 || b === 16 || b === 20 || b === 9 || b === 13)) W.push(x, r * .8, x.y - .15, .3); }
      }
    }
    if (R.t > 1.2 && mv < .05 || R.t > 7) R.still += .1 + dt; else R.still = 0;
    // particles back to bone rotations
    const [h0, c0] = R.tor, [h1, c1] = this.torso(R), inv = q3.setFromRotationMatrix(R.M).invert().clone(), md = V().setFromMatrixPosition(R.M); this.pos.copy(md); const conj = (a, b) => inv.clone().multiply(b.clone().multiply(a.clone().invert())).multiply(inv.clone().invert()), dh = conj(h0, h1), dc = conj(c0, c1); const q = this.q, S = (b, d) => q[b].copy(d).multiply(R.q0[b]); S(0, dh); q1.copy(dh).slerp(dc, .33); S(1, q1.clone()); q1.copy(dh).slerp(dc, .66); S(2, q1.clone()); S(3, dc); S(6, dc); S(10, dc); S(4, dc);
    const loc = b => R.x[b].clone().sub(md).applyQuaternion(inv); const lim = (a, b, base) => { const d = loc(b).sub(loc(a)).normalize(), e = R.d0[a].clone().applyQuaternion(base); q1.setFromUnitVectors(e, d); q[a].copy(q1).multiply(base).multiply(R.q0[a]); return q1.clone().multiply(base); }; const nk = lim(5, 24, dc); q[22].copy(q[5]); q[23].copy(q[5]).multiply(q1.setFromAxisAngle(X, .5)); for (const [a, b, c] of [[7, 8, 9], [11, 12, 13]]) { const u = lim(a, b, dc), f = lim(b, c, u); q[c].copy(f).multiply(R.q0[c]); } for (const [a, b, c] of [[14, 15, 16], [18, 19, 20]]) { const u = lim(a, b, dh), f = lim(b, c, u); q[c].copy(f).multiply(R.q0[c]); q[c + 1].copy(f).multiply(R.q0[c + 1]); }
    this.p[0].copy(loc(0)); this.fk(1);
  }
  dropGun(dt) { const d = this.drop, m = this.gun; if (!d.init) { d.init = true; d.p = V(); d.q = Q(); m.matrixWorld.decompose(d.p, d.q, t1); d.m = V(0, 0, this.gunN === 'ak' ? -.15 : -.38); d.p.add(d.m.clone().applyQuaternion(d.q)); } if (d.rest) return; d.v.y -= 9.8 * dt; d.p.addScaledVector(d.v, dt); const l = d.w.length(); if (l > .01) d.q.premultiply(q1.setFromAxisAngle(t1.copy(d.w).divideScalar(l), l * dt)); const f = this.g.world.floor(d.p.x, d.p.z, d.p.y + .2, .02) + .03; if (d.p.y < f) { d.p.y = f; if (d.v.y < -1.2) this.g.snd?.('clang', { pos: d.p, vol: .25, rate: rnd(1.4, 1.8) }); d.v.y *= -.25; d.v.x *= .5; d.v.z *= .5; d.w.multiplyScalar(.4); d.n = (d.n || 0) + 1; const side = V(1, 0, 0).applyQuaternion(d.q), tq = Q().setFromUnitVectors(side, V(0, side.y < 0 ? -1 : 1, 0)); d.q.slerp(tq.multiply(d.q), d.n > 1 ? 1 : .6); if (d.n > 2) d.rest = true; } m.matrix.compose(t1.copy(d.p).sub(t2.copy(d.m).applyQuaternion(d.q)), d.q, t3.set(1, 1, 1)); m.matrixWorldNeedsUpdate = true; }
}
