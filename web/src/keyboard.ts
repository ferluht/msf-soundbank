// The card preview: 12 keys C–B as wired on the board. Shared by both pages.
import logoSvg from './assets/msf_logo.svg?inline';
import boardSvg from './assets/msf_soundbank.svg?inline';
import './keyboard.css';
import { NOTE_NAMES } from './core/render.ts';

export const N_KEYS = 12;
export const BLACK = new Set([1, 3, 6, 8, 10]);
// Board wiring: black keys on 00-04, white keys on 05-0B (C D E F G A = 06-0B, B = 05).
//                      C     C#    D     D#    E     F     F#    G     G#    A     A#    B
export const KEY_ADDR = [0x06, 0x00, 0x07, 0x01, 0x08, 0x09, 0x02, 0x0a, 0x03, 0x0b, 0x04, 0x05];
export const PC_KEYS = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j'];
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface KeyView {
  title: string;
  sub?: string;     // short text under the address (e.g. what's assigned)
  sel?: boolean; down?: boolean; busy?: boolean; empty?: boolean;
  own?: boolean;    // dot: the key has its own sound
  warn?: boolean;   // "!" marker
}

// Where each key's tactile switch sits in the board drawing (src/assets/msf_soundbank.svg, viewBox 1552.3 x 990.8).
export const BOARD_W = 1552.3, BOARD_H = 990.8;
const BTN = 110;  // switch body, board units
const KEY_POS: [number, number][] = [
  [182.2, 810.5], [278.6, 522], [379.2, 810.8], [479.9, 522.7], [576.4, 810.5], [773.4, 810.9],
  [869.7, 521.1], [971.5, 810.7], [1072.3, 521.6], [1168.3, 810.8], [1274.4, 521.6], [1365.7, 810.4],
];
const BOARD_URL = boardSvg;

/** The board drawing; the keys (transparent buttons over the switches) go into the element with id `keysId`. */
export const cardHtml = (keysId: string, hint: string) => `
  <div class="card" aria-label="Card preview">
    <img class="board" src="${BOARD_URL}" alt="" draggable="false">
    <div id="${keysId}" class="keyboard"></div>
    <div class="brand" aria-label="MSF SoundBank"><img src="${logoSvg}" alt="MSF" draggable="false"><span>SoundBank</span></div>
    <div class="controls"></div>
  </div>
  <div class="card-hint mute small">${hint}</div>`;

export function renderKeys(el: HTMLElement, view: (k: number) => KeyView, on: { click(k: number): void; drop?(k: number, e: DragEvent): void }) {
  el.innerHTML = '';
  for (let k = 0; k < N_KEYS; k++) {
    const v = view(k);
    const black = BLACK.has(k);
    const b = document.createElement('button');
    b.className = `key ${black ? 'black' : 'white'}` + (v.sel ? ' sel' : '') + (v.down ? ' down' : '') + (v.busy ? ' busy' : '')
      + (v.empty ? ' empty' : '') + (v.own ? ' custom' : '');
    const [cx, cy] = KEY_POS[k];
    b.style.left = `${(cx - 70) / BOARD_W * 100}%`;
    b.style.top = `${(cy - BTN / 2) / BOARD_H * 100}%`;
    b.title = v.title;
    b.innerHTML = `<span class="nn">${NOTE_NAMES[k]}</span><span class="ad">${hex2(KEY_ADDR[k])}</span>`
      + (v.sub ? `<span class="sub">${esc(v.sub)}</span>` : '')
      + (v.own ? '<span class="dot" aria-label="own sound"></span>' : '')
      + (v.warn ? '<span class="warn" aria-label="warning">!</span>' : '');
    b.onclick = () => on.click(k);
    if (on.drop) {
      b.ondragover = (e) => { e.preventDefault(); b.classList.add('over'); };
      b.ondragleave = () => b.classList.remove('over');
      b.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); b.classList.remove('over'); on.drop!(k, e); };
    }
    el.appendChild(b);
  }
}

/** A W S E D F T G Y H U J -> key index, ignoring typing in form fields. */
export function pcKey(e: KeyboardEvent): number {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input,select,textarea')) return -1;
  return PC_KEYS.indexOf(e.key.toLowerCase());
}

// Board controls: the push button next to the USB port stops everything; the left pot is the chip clock
// (speed + pitch), the right pot is the volume.
const STOP_POS = [1062.8, 239], CLOCK_POS = [248, 132], VOL_POS = [1301, 132];
const SWEEP = 135;                       // degrees each side of 12 o'clock
export const SPEED_MIN = 0.5, SPEED_MAX = 1.29;   // x0.5 at full left, x1 at 12 o'clock, x1.29 at full right
const speedAt = (a: number) => (a < 0 ? SPEED_MIN : SPEED_MAX) ** (Math.abs(a) / SWEEP);
export const VOL_DEFAULT = 1;            // knob position 0..1
const pct = (x: number, y: number) => `left:${x / BOARD_W * 100}%;top:${y / BOARD_H * 100}%`;

interface KnobCfg {
  name: string; title: string; pos: number[]; start: number;      // start: initial angle in degrees
  detent?: boolean;                                                // snap to 0 deg near 12 o'clock
  label(angle: number): string; apply(angle: number): void;
}

function mountKnob(box: HTMLElement, c: KnobCfg) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="ctl knob" style="${pct(c.pos[0], c.pos[1])}" tabindex="0" role="slider" aria-label="${c.name}" title="${c.title}"><i></i></div>
    <div class="knob-read" style="${pct(c.pos[0], 300)}"></div>`;
  const knob = wrap.querySelector<HTMLElement>('.knob')!, read = wrap.querySelector<HTMLElement>('.knob-read')!;
  box.append(...wrap.children);
  let angle = 0;
  const set = (a: number) => {
    angle = Math.max(-SWEEP, Math.min(SWEEP, a));
    if (c.detent && Math.abs(angle) < 4) angle = 0;
    knob.style.setProperty('--rot', `${angle}deg`);
    read.textContent = c.label(angle);
    c.apply(angle);
  };
  const pointerAngle = (e: PointerEvent) => {
    const r = knob.getBoundingClientRect();
    return Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180 / Math.PI;
  };
  knob.onpointerdown = (e) => { knob.setPointerCapture(e.pointerId); set(pointerAngle(e)); };
  knob.onpointermove = (e) => { if (knob.hasPointerCapture(e.pointerId)) set(pointerAngle(e)); };
  knob.ondblclick = () => set(c.start);
  knob.onwheel = (e) => { e.preventDefault(); set(angle - Math.sign(e.deltaY) * 9); };
  knob.onkeydown = (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 9 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -9 : 0;
    if (d) { e.preventDefault(); e.stopPropagation(); set(angle + d); }
  };
  set(c.start);
}

export function mountControls(card: HTMLElement, h: { stop(): void; speed(x: number): void; volume(x: number): void }) {
  const box = card.querySelector<HTMLElement>('.controls')!;
  box.innerHTML = `<button class="ctl stop" style="${pct(STOP_POS[0], STOP_POS[1])}" title="Kill: stop everything (Esc)" aria-label="Kill"></button>
    <div class="knob-read" style="${pct(STOP_POS[0], 300)}">kill</div>`;
  box.querySelector<HTMLElement>('.stop')!.onclick = () => h.stop();
  mountKnob(box, {
    name: 'Pitch / sample rate', pos: CLOCK_POS, start: 0, detent: true,
    title: 'Pitch / sample rate: lowers the sample rate, slowing playback and dropping the pitch · drag or scroll · double-click resets',
    label: (a) => `pitch/sample rate ×${speedAt(a).toFixed(2)}`,
    apply: (a) => h.speed(speedAt(a)),
  });
  const pos = (a: number) => (a + SWEEP) / (2 * SWEEP);   // 0 at full left .. 1 at full right
  mountKnob(box, {
    name: 'Volume', pos: VOL_POS, start: VOL_DEFAULT * 2 * SWEEP - SWEEP,
    title: 'Volume: drag or scroll · double-click resets',
    label: (a) => `volume ${Math.round(pos(a) * 100)}%`,
    apply: (a) => h.volume(pos(a) ** 2),                   // audio taper
  });
}
