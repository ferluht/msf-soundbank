import { decode } from './core/mdpcm.ts';

/**
 * Min/max waveform of x into a canvas sized by CSS. `center` is the zero level (0x800 for the
 * chip's 12-bit samples); samples outside `keep` are drawn dimmed.
 */
export function drawWave(cv: HTMLCanvasElement, x: ArrayLike<number>, opts: { center?: number; keep?: [number, number] } = {}) {
  const c0 = opts.center ?? 0;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const g = cv.getContext('2d')!;
  g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const ink = css.getPropertyValue('--accent').trim(), dim = css.getPropertyValue('--line').trim();
  const n = x.length;
  let pk = 0;
  for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(x[i] - c0));
  const sc = ((h / 2) * 0.95) / (pk || 1);
  const [k0, k1] = opts.keep ?? [0, n];
  g.fillStyle = dim; g.fillRect(0, h / 2, w, 1 / dpr);
  for (let px = 0; px < w; px++) {
    const a = Math.floor((px / w) * n), b = Math.max(a + 1, Math.floor(((px + 1) / w) * n));
    let lo = 0, hi = 0;
    for (let i = a; i < Math.min(b, n); i++) { const v = x[i] - c0; if (v < lo) lo = v; if (v > hi) hi = v; }
    g.fillStyle = b > k0 && a < k1 ? ink : dim;
    g.fillRect(px, h / 2 - hi * sc, 1, Math.max(1, (hi - lo) * sc));
  }
}

const cache = new WeakMap<Uint8Array, number[]>();
/** Decoded 12-bit samples of a phrase record (cached per record). */
export function decoded(rec: Uint8Array): number[] {
  let p = cache.get(rec);
  if (!p) { p = decode(rec).pcm; cache.set(rec, p); }
  return p;
}
