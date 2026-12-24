// arsenal.js: weapon meshes, textures and what each weapon can do.
import { pack, geo, texture } from './assets.js';
export const GUNS = {
  barq: { name: 'BARQ-7', sub: { ur: 'Assault rifle', en: 'Assault rifle' }, auto: true, rpm: 740, dmg: 31, mag: 30, res: 180, max: 240, hip: .026, ads: .0011, bloom: .0040, rec: [.42, .16], kick: .020, zoom: 48, adsT: .20, rl: 1.95, rle: 2.55, fall: [28, 70, .62], head: 2.4, move: 1, snd: 'barq', n: 4, vol: .95, pen: 1 },
  bolt: { name: 'NISHANA .308', sub: { ur: 'Sniper rifle', en: 'Sniper rifle' }, rpm: 46, dmg: 135, mag: 5, res: 30, max: 40, hip: .07, ads: .0001, bloom: .02, rec: [3.0, .6], kick: .075, zoom: 14, scope: true, adsT: .30, rl: 2.9, rle: 3.3, fall: [90, 170, .8], head: 2.6, move: .94, cycle: 1.05, snd: 'bolt', n: 2, vol: 1, pen: 2 },
  pistol: { name: 'SHAHEEN 9', sub: { ur: 'Pistol', en: 'Pistol' }, rpm: 420, dmg: 34, mag: 12, res: 48, max: 72, hip: .020, ads: .0022, bloom: .008, rec: [1.0, .3], kick: .032, zoom: 58, adsT: .14, rl: 1.45, rle: 1.85, fall: [14, 34, .5], head: 2.4, move: 1.06, snd: 'pistol', n: 3, vol: .9, pen: 0 },
};
export const ORDER = ['barq', 'bolt', 'pistol'];
export class Arsenal {
  async load() {
    const T = this.tex = {}, names = ['barq', 'pistol', 'bolt', 'bolt2', 'mk2', 'ak', 'glove', 'sleeve']; const [P] = await Promise.all([pack('guns'), ...names.flatMap(n => [texture(`g_${n}_a.webp`, { rep: n === 'sleeve' }).then(t => { T[n + 'a'] = t; }), texture(`g_${n}_n.jpg`, { srgb: false, rep: n === 'sleeve' }).then(t => { T[n + 'n'] = t; })])]); this.P = P; this.G = {}; return this;
  }
  geo(mesh, part) { return this.G[mesh + '.' + part] ||= geo(this.P, mesh + '.' + part, this.P.m.g[mesh][part]); }
  parts(mesh) { return Object.keys(this.P.m.g[mesh]); }
}
