// Port of wt588/mdpcm.py — WT588D "MDM" block-adaptive DPCM codec. Must stay byte-exact with the Python reference.
export const LONG = 65;
export const SHORT = 17;
const QMAX = 15;
const QMIN = -15;
const STEPS = Array.from({ length: 16 }, (_, k) => ({ thr: 123 + 124 * k, step: 8 * (k + 1) }));

const cdiv = (a: number, b: number) => Math.trunc(a / b);
const s16 = (v: number) => ((v & 0xffff) ^ 0x8000) - 0x8000;

export function splitBlocks(n: number): [number, number, number] {
  if (n <= SHORT) return [0, 1, SHORT - n];
  let a = Math.floor(n / LONG);
  let r = n % LONG;
  let b = Math.floor(r / SHORT);
  let rem = r % SHORT;
  let best: [number, number, number] = [a, b, rem];
  while (a > 0 && best[2] > 0 && a > b) {
    r += LONG;
    a -= 1;
    b = Math.floor(r / SHORT);
    rem = r % SHORT;
    if (rem < best[2]) best = [a, b, rem];
  }
  let [ba, bb, brem] = best;
  if (brem) bb += 1;
  return [ba, bb, ba * LONG + bb * SHORT - n];
}

function decay(v: number): number {
  if (v > 0x807) return v - 16;
  if (v < 0x7f0) return v + 16;
  if (v > 0x7ff) return v - 8;
  if (v < 0x7f8) return v + 8;
  return v;
}

class Encoder {
  pred = 0x7ff;

  encodeBlock(pcm: ArrayLike<number>, start: number, n: number) {
    const total = pcm.length;
    let prev = this.pred;
    let maxd = 0;
    for (let i = 0; i < n; i++) {
      const cur = start + i < total ? pcm[start + i] : decay(prev);
      maxd = Math.max(maxd, Math.abs(s16(cur - prev)));
      prev = cur;
    }
    let k = STEPS.length - 1;
    for (let i = 0; i < STEPS.length; i++) {
      if (maxd <= STEPS[i].thr) { k = i; break; }
    }
    const step = STEPS[k].step;
    let pred = this.pred;
    const codes: number[] = [];
    let first = 0;
    for (let i = 0; i < n; i++) {
      const d = start + i < total ? s16(pcm[start + i] - pred) : s16(decay(pred) - pred);
      let q = d > 0 ? cdiv(d + cdiv(step, 2), step) : cdiv(d - cdiv(step, 2), step);
      q = Math.max(QMIN, Math.min(QMAX, q));
      pred += q * step;
      while (pred > 0xfff) { pred -= step; q -= 1; }
      while (pred < 0) { pred += step; q += 1; }
      if (i === 0) pred = ((s16(pred - 0x800) >> 3) << 3) + 0x800;
      codes.push(q);
      if (i === 0) first = pred;
    }
    this.pred = pred;
    return { k, first, codes };
  }
}

function packBlock(k: number, first: number, codes: number[], isShort: boolean, out: number[]) {
  const hdr = ((first >> 3) << 7) | (k << 3) | (isShort ? 2 : 0);
  out.push(hdr & 0xff, (hdr >> 8) & 0xff);
  const rest = codes.slice(1);
  for (let g = 0; g < rest.length; g += 8) {
    const grp = rest.slice(g, g + 8);
    const mags = grp.map(Math.abs);
    while (mags.length < 8) mags.push(0);
    let sb = 0;
    grp.forEach((c, i) => { if (c < 0) sb |= 1 << i; });
    out.push(sb);
    for (let j = 0; j < 8; j += 2) out.push(mags[j] | (mags[j + 1] << 4));
  }
}

function encodeSegment(enc: Encoder, pcm: ArrayLike<number>, out: number[]) {
  const [nl, ns] = splitBlocks(pcm.length);
  let pos = 0;
  for (const [n, cnt, short] of [[LONG, nl, false], [SHORT, ns, true]] as const) {
    for (let i = 0; i < cnt; i++) {
      const { k, first, codes } = enc.encodeBlock(pcm, pos, n);
      packBlock(k, first, codes, short, out);
      pos += n;
    }
  }
}

/** pcm: 12-bit unsigned samples (0..0xFFF, silence = 0x800). Returns a "WMdM" phrase record. */
export function encodePcm12(pcm: ArrayLike<number>, rate: number): Uint8Array {
  const enc = new Encoder();
  const out: number[] = [0x57, 0x4d, 0x64, 0x4d, rate & 0xff, (rate >> 8) & 0xff];
  const n = pcm.length;
  if (n < SHORT) {
    const padded = Array.from(pcm as ArrayLike<number>);
    while (padded.length < SHORT) padded.push(0x7ff);
    encodeSegment(enc, padded, out);
  } else {
    encodeSegment(enc, pcm, out);
  }
  out.push(0xff, 0x00);
  return Uint8Array.from(out);
}

/** Decode a WMdM record back to 12-bit PCM. */
export function decode(rec: Uint8Array): { pcm: number[]; rate: number } {
  const rate = rec[4] | (rec[5] << 8);
  let pos = 6;
  const out: number[] = [];
  while (pos + 1 < rec.length && !(rec[pos] === 0xff && rec[pos + 1] === 0 && pos + 2 === rec.length)) {
    const hdr = rec[pos] | (rec[pos + 1] << 8);
    const n = hdr & 2 ? SHORT : LONG;
    const step = STEPS[(hdr >> 3) & 15].step;
    let pred = (hdr >> 7) << 3;
    out.push(pred);
    pos += 2;
    for (let g = 0; g < Math.ceil((n - 1) / 8); g++) {
      const sb = rec[pos];
      for (let j = 0; j < 8 && g * 8 + j < n - 1; j++) {
        const m = (rec[pos + 1 + (j >> 1)] >> (4 * (j & 1))) & 15;
        pred = Math.max(0, Math.min(0xfff, pred + ((sb >> j) & 1 ? -m : m) * step));
        out.push(pred);
      }
      pos += 5;
    }
  }
  return { pcm: out, rate };
}

/** Signed 16-bit PCM -> 12-bit unsigned, exactly as MelodyConverter does (truncating /16). */
export function pcm16To12(s: ArrayLike<number>): Int16Array {
  const o = new Int16Array(s.length);
  for (let i = 0; i < s.length; i++) o[i] = Math.trunc(s[i] / 16) + 0x800;
  return o;
}

/** Decoded 12-bit -> signed 16-bit for playback. */
export function pcm12ToInt16(p: ArrayLike<number>): Int16Array {
  const o = new Int16Array(p.length);
  for (let i = 0; i < p.length; i++) o[i] = Math.max(-32768, Math.min(32767, (p[i] - 0x800) * 16));
  return o;
}
