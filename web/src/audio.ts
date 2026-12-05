import { pcm16To12 } from './core/mdpcm.ts';
import { wavToPcm12 } from './core/wav.ts';
import { describe, probe, type FileInfo } from './core/fileinfo.ts';
import { RATE_CODE } from './core/flashimg.ts';
import { crush } from './core/render.ts';

let ctx: AudioContext | null = null;
export const audioCtx = () => (ctx ??= new AudioContext());

export interface Source {
  name: string;
  /** mono float samples at srcRate (decoded by the browser) */
  mono: Float32Array;
  srcRate: number;
  /** set when the file is a plain PCM WAV: exact (WT_App-identical) conversion is possible */
  wav?: { pcm: Int16Array; rate: number };
  /** bit depth from the file header (WAV/AIFF/FLAC); undefined for lossy formats */
  bits?: number;
  /** original file properties from its header */
  info?: FileInfo | null;
  /** e.g. "MP3 · 192 kbps CBR · 44.1 kHz · stereo" */
  props?: string;
  /** the original file, unchanged (saved into projects) */
  bytes?: Uint8Array;
}

export interface Params {
  midRate: number;   // stage 2 (resample) rate; 0 = the file's own rate
  bits: number;      // stage 2 bit depth (bitcrusher)
  rate: number;      // stage 3: chip sample rate
  normalize: boolean; trim: boolean; gainDb: number;
}

export async function loadSource(file: File): Promise<Source> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const wav = wavToPcm12(bytes) ?? undefined;
  const buf = await audioCtx().decodeAudioData(bytes.buffer.slice(0) as ArrayBuffer);
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  const info = probe(bytes);
  return { name: file.name, mono, srcRate: buf.sampleRate, wav, info, bits: info?.bits, props: describe(info, bytes.length, buf.duration), bytes };
}

/** Is the bit-exact WAV path usable with these params? */
export const isExact = (s: Source, p: Params) =>
  !!s.wav && s.wav.rate === p.rate && (!p.midRate || p.midRate === s.wav.rate) && !p.normalize && !p.trim && p.gainDb === 0
  && p.bits >= 12 && p.rate in RATE_CODE;

async function lowpassed(x: Float32Array, rate: number, cutoff: number): Promise<Float32Array> {
  const oc = new OfflineAudioContext(1, x.length, rate);
  const b = oc.createBuffer(1, x.length, rate);
  b.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
  const src = oc.createBufferSource();
  src.buffer = b;
  const f1 = oc.createBiquadFilter(), f2 = oc.createBiquadFilter();
  f1.type = f2.type = 'lowpass';
  f1.frequency.value = f2.frequency.value = cutoff;
  src.connect(f1); f1.connect(f2); f2.connect(oc.destination);
  src.start();
  return (await oc.startRendering()).getChannelData(0);
}

/** [start, end) of x with leading and trailing silence removed ("delete silence"), keeping a 10 ms margin. */
export function silenceBounds(x: Float32Array, rate: number): [number, number] {
  const th = 0.004, margin = Math.round(rate * 0.01);
  let a = 0, b = x.length;
  while (a < b && Math.abs(x[a]) < th) a++;
  while (b > a && Math.abs(x[b - 1]) < th) b--;
  return [Math.max(0, a - margin), Math.min(x.length, b + margin)];
}

async function resampleTo(x: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to) return x.slice();
  if (to < from) x = await lowpassed(x, from, to * 0.45);
  const n = Math.floor((x.length * to) / from);
  const y = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) {
    const t = i * r, i0 = Math.floor(t), fr = t - i0;
    y[i] = x[i0] * (1 - fr) + (x[Math.min(i0 + 1, x.length - 1)] ?? 0) * fr;
  }
  return y;
}

/**
 * Source -> stage 2 (resampled: midRate, delete silence, gain, bit depth) -> stage 3 input
 * (the chip rate, 12-bit unsigned PCM). Returns both so each can be listened to.
 */
export async function process(s: Source, p: Params): Promise<{ pcm: Int16Array; mid: Float32Array; midRate: number }> {
  if (isExact(s, p)) return { pcm: s.wav!.pcm, mid: s.mono, midRate: s.srcRate };
  const midRate = p.midRate || s.info?.rate || s.srcRate;
  let x = await resampleTo(s.mono, s.srcRate, midRate);
  if (p.trim) { const [a, b] = silenceBounds(x, midRate); x = x.slice(a, b); }
  let g = Math.pow(10, p.gainDb / 20);
  if (p.normalize) {
    let pk = 0;
    for (const v of x) pk = Math.max(pk, Math.abs(v));
    if (pk > 0) g = 0.97 / pk;
  }
  for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(32767 / 32768, crush(x[i] * g, p.bits)));
  const z = await resampleTo(x, midRate, p.rate);
  const i16 = new Int16Array(z.length);
  for (let i = 0; i < z.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(z[i] * 32767)));
  return { pcm: pcm16To12(i16), mid: x, midRate };
}

let playing: AudioBufferSourceNode | null = null;
/** Playback speed of the chip clock knob (also shifts pitch, like the real oscillator); applies live. */
let speed = 1;
let volume = 1;
let master: GainNode | null = null;
/** Master volume (0..1, linear gain) of everything the page plays. */
export function setVolume(x: number) { volume = x; if (master) master.gain.value = x; }
function out() {
  if (!master) { master = audioCtx().createGain(); master.gain.value = volume; master.connect(audioCtx().destination); }
  return master;
}
export function setSpeed(x: number) { speed = x; if (playing) playing.playbackRate.value = x; }
export function stop() { try { playing?.stop(); } catch { /* already stopped */ } playing = null; }
export function playInt16(pcm: ArrayLike<number>, rate: number, onEnd?: () => void) {
  playFloat(Float32Array.from(pcm), rate, onEnd);
}
/**
 * Sample-and-hold resampling: each input sample is held flat for its whole period, the way the
 * chip's DAC/PWM output steps between values with no reconstruction filter. Each output sample is
 * the exact average of that staircase over its own period, which keeps the in-band images
 * (rate - f, rate + f, ...) audible.
 */
export function zohResample(x: ArrayLike<number>, inRate: number, outRate: number): Float32Array {
  const r = inRate / outRate;
  const n = Math.floor(x.length / r);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = i * r, b = a + r;
    let acc = 0, t = a;
    while (t < b - 1e-9) {
      const k = Math.floor(t), e = Math.min(b, k + 1);
      acc += x[Math.min(k, x.length - 1)] * (e - t);
      t = e;
    }
    y[i] = acc / r;
  }
  return y;
}

/** Play signed 16-bit samples as the chip outputs them: stepped, at the chip's real sample rate. */
export function playHardware(pcm: ArrayLike<number>, chipHz: number, onEnd?: () => void) {
  const c = audioCtx();
  const y = zohResample(pcm, chipHz, c.sampleRate);
  playFloat(y, c.sampleRate, onEnd);
}

function playFloat(y: Float32Array, rate: number, onEnd?: () => void) {
  stop();
  const c = audioCtx();
  void c.resume();
  const b = c.createBuffer(1, Math.max(1, y.length), rate);
  const d = b.getChannelData(0);
  for (let i = 0; i < y.length; i++) d[i] = y[i] / 32768;
  const n = c.createBufferSource();
  n.buffer = b; n.playbackRate.value = speed; n.connect(out());
  n.onended = () => { if (playing === n) playing = null; onEnd?.(); };
  n.start();
  playing = n;
}

export function playSource(s: Source, onEnd?: () => void) {
  stop();
  const c = audioCtx();
  void c.resume();
  const b = c.createBuffer(1, Math.max(1, s.mono.length), s.srcRate);
  b.copyToChannel(s.mono as Float32Array<ArrayBuffer>, 0);
  const n = c.createBufferSource();
  n.buffer = b; n.connect(out());
  n.onended = () => { if (playing === n) playing = null; onEnd?.(); };
  n.start();
  playing = n;
}
