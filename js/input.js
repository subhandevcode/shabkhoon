// input.js: keyboard, mouse, gamepad and touch all write into one `inp` object,
// so the rest of the game never cares which device you use.
export const inp = { mx: 0, mz: 0, lx: 0, ly: 0, fire: false, ads: false, sprint: false, crouch: false, jump: false, hit: {}, touch: false, locked: false, sens: 1, adsToggle: false, pad: false };
const keys = {}, press = k => { inp.hit[k] = true; };
export const take = k => { const v = inp.hit[k]; inp.hit[k] = false; return v; };
const BIND = { KeyR: 'reload', KeyE: 'use', KeyF: 'use', KeyG: 'nade', KeyV: 'melee', Digit1: 'w1', Digit2: 'w2', Digit3: 'w3', KeyQ: 'swap', Escape: 'pause', KeyP: 'pause', Space: 'jump', KeyC: 'crouch', ControlLeft: 'crouch', KeyN: 'nvg', KeyT: 'torch' };
let canvas, active = () => false, fireM = false, adsM = false, T = {};
export function initInput(cv, isActive) {
  canvas = cv; active = isActive;
  addEventListener('keydown', e => { if (e.repeat) return; keys[e.code] = true; if (active()) { if (BIND[e.code]) press(BIND[e.code]); if (/^(Space|Tab|Arrow|Digit|Control)/.test(e.code) || (e.ctrlKey && /Key[WASDRCEG]/.test(e.code))) e.preventDefault(); } });
  addEventListener('keyup', e => { keys[e.code] = false; });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; fireM = adsM = false; });
  cv.addEventListener('mousedown', e => { if (!active()) return; if (!inp.locked && !inp.touch) { tried++; lock(); if (!inp.free) return; } if (e.button === 0) fireM = true; if (e.button === 2) adsM = inp.adsToggle ? !adsM : true; e.preventDefault(); });
  addEventListener('mouseup', e => { if (e.button === 0) fireM = false; if (e.button === 2 && !inp.adsToggle) adsM = false; });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  addEventListener('wheel', e => { if (active()) press(e.deltaY > 0 ? 'next' : 'prev'); }, { passive: true });
  addEventListener('mousemove', e => { cur.x = e.clientX / innerWidth; cur.y = e.clientY / innerHeight; if (!active() || inp.touch) return; if (inp.locked || inp.free && e.buttons >= 0) { const c = v => Math.max(-160, Math.min(160, v)); inp.lx += c(e.movementX); inp.ly += c(e.movementY); } });
  document.addEventListener('pointerlockchange', () => { const was = inp.locked; inp.locked = document.pointerLockElement === cv; if (inp.locked) { tried = 0; inp.free = false; } if (was && !inp.locked && active()) press('pause'); });
  document.addEventListener('pointerlockerror', refused);
}
// A browser may refuse to lock the mouse (no recent click, or a page that is not allowed to). Two refused clicks in a row
// mean it never will, and the game switches to plain mouse movement.
let tried = 0; const refused = () => { if (tried > 1) inp.free = true; };
export function lock() { if (inp.touch) return; try { const p = canvas.requestPointerLock({ unadjustedMovement: true }); p?.catch?.(() => { try { canvas.requestPointerLock()?.catch?.(refused); } catch { refused(); } }); } catch { refused(); } }
export function unlock() { document.exitPointerLock?.(); fireM = false; adsM = false; }

export function initTouch(root) {          // left thumb = move, right thumb = look, buttons on top
  const stick = root.querySelector('#stick'), nub = root.querySelector('#nub'), pads = {}; let mv = null, lk = null;
  const zone = root.querySelector('#tzone');
  zone.addEventListener('touchstart', e => { inp.touch = true; for (const t of e.changedTouches) { if (t.clientX < innerWidth * .42 && !mv) { mv = { id: t.identifier, x: t.clientX, y: t.clientY }; stick.style.cssText = `left:${t.clientX}px;top:${t.clientY}px;opacity:1`; } else if (!lk) lk = { id: t.identifier, x: t.clientX, y: t.clientY }; } e.preventDefault(); }, { passive: false });
  const move = e => { for (const t of e.changedTouches) { if (mv && t.identifier === mv.id) { let x = (t.clientX - mv.x) / 52, y = (t.clientY - mv.y) / 52; const l = Math.hypot(x, y); T.sprint = l > 1.35 && y < -.8; if (l > 1) { x /= l; y /= l; } T.x = x; T.z = y; nub.style.transform = `translate(${x * 34}px,${y * 34}px)`; } for (const L of [lk, pads.look]) if (L && t.identifier === L.id) { inp.lx += (t.clientX - L.x) * 2.1; inp.ly += (t.clientY - L.y) * 2.1; L.x = t.clientX; L.y = t.clientY; } } if (e.cancelable) e.preventDefault(); };
  const end = e => { for (const t of e.changedTouches) { if (mv && t.identifier === mv.id) { mv = null; T.x = T.z = 0; T.sprint = false; nub.style.transform = ''; stick.style.opacity = .35; stick.style.left = stick.style.top = ''; } if (lk && t.identifier === lk.id) lk = null; } };
  zone.addEventListener('touchmove', move, { passive: false }); zone.addEventListener('touchend', end); zone.addEventListener('touchcancel', end);
  root.querySelectorAll('[data-b]').forEach(b => { const k = b.dataset.b; b.addEventListener('touchstart', e => { inp.touch = true; e.preventDefault(); const t = e.changedTouches[0]; if (k === 'fire') { T.fire = true; pads.look = { id: t.identifier, x: t.clientX, y: t.clientY }; } else if (k === 'use') setUse(true); else if (k === 'ads') { T.ads = !T.ads; b.classList.toggle('on', T.ads); } else press(k); }, { passive: false }); b.addEventListener('touchmove', move, { passive: false }); const up = () => { if (k === 'fire') { T.fire = false; pads.look = null; } if (k === 'use') setUse(false); }; b.addEventListener('touchend', up); b.addEventListener('touchcancel', up); });
}
export const resetTouch = () => { T = {}; document.querySelectorAll('[data-b].on').forEach(b => b.classList.remove('on')); fireM = adsM = false; };
let pb = []; const cur = { x: .5, y: .5 };
export function poll(dt) {
  if (inp.free && !inp.locked && !inp.touch && active()) { const e = v => v > .90 ? (v - .90) * 10 : v < .10 ? (v - .10) * 10 : 0; inp.lx += e(cur.x) * 1500 * dt; inp.ly += e(cur.y) * 700 * dt; }
  const k = keys; let x = (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0) + (T.x || 0), z = (k.KeyS || k.ArrowDown ? 1 : 0) - (k.KeyW || k.ArrowUp ? 1 : 0) + (T.z || 0), f = fireM || T.fire, a = adsM || T.ads, s = k.ShiftLeft || k.ShiftRight || T.sprint;
  const g = navigator.getGamepads?.()?.[0]; if (g) { const dz = v => Math.abs(v) < .14 ? 0 : v; x += dz(g.axes[0]); z += dz(g.axes[1]); const ax = dz(g.axes[2]), ay = dz(g.axes[3]); inp.lx += ax * Math.abs(ax) * 1500 * dt; inp.ly += ay * Math.abs(ay) * 1000 * dt; const B = i => g.buttons[i]?.pressed; f ||= B(7); a ||= B(6); s ||= B(10); const M = { 0: 'jump', 1: 'crouch', 2: 'reload', 3: 'swap', 5: 'nade', 11: 'melee', 9: 'pause', 4: 'use', 12: 'nvg', 13: 'torch' }; for (const i in M) { if (B(i) && !pb[i]) { press(M[i]); if (i == 2) press('use'); } pb[i] = B(i); } inp.pad = true; }
  const l = Math.hypot(x, z); if (l > 1) { x /= l; z /= l; } inp.mx = x; inp.mz = z; inp.fire = !!f; inp.ads = !!a; inp.sprint = !!s; inp.jumpHeld = !!k.Space;
}
let useTouch = false;
export const useHeld = () => !!(keys.KeyE || keys.KeyF || useTouch || navigator.getGamepads?.()?.[0]?.buttons[2]?.pressed);
export const setUse = v => { useTouch = v; };
