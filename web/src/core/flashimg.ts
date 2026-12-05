// Port of wt588/flashimg.py — WT588D flash image builder (byte-exact with WT_App.exe).
export const N_SLOTS = 510;
export const N_ADDR = 220;
const HEADER_END = 0x130;
const DIR_SPLIT_ADDR = 126;
const DIR_SPLIT_POS = 0x10010;
const CFG_BLOCK = 0x16f00;
const PTR_TABLE = 0x17000;
export const REC_BASE = 0x17ff0;
const EMPTY_STRIDE = 0x44;

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((h) => parseInt(h, 16)));
const CFG_BLOCK_DATA = (() => {
  const b = new Uint8Array(0x100);
  b.set(hex('1d0804000000010101110152016301740185019601a701b80139014adc'));
  return b;
})();
export const STUB_SILENCE = hex('574d644d401f827f00010000000000000000028000000000000000000000028040000000010000000000ff00');

export const RATE_CODE: Record<number, [number, number]> = {
  4000: [0x90, 0xff], 6000: [0x90, 0xaa], 8000: [0x90, 0x7f],
  10000: [0x50, 0xcc], 12000: [0x50, 0xaa], 14000: [0x50, 0x91], 16000: [0x50, 0x7f],
  18000: [0x10, 0xe3], 20000: [0x10, 0xcc], 22000: [0x10, 0xb9],
};
export const RATES = Object.keys(RATE_CODE).map(Number);
/** Timer clock per prescaler code: the pairs above fit clock / (reload + 1) with a 4.096 MHz base. */
const PRESCALER_HZ: Record<number, number> = { 0x90: 1_024_000, 0x50: 2_048_000, 0x10: 4_096_000 };
/** The rate the chip actually plays a phrase at (e.g. 22000 -> ~22022 Hz). */
export function chipRate(rate: number): number {
  const [pre, reload] = RATE_CODE[rate] ?? [0x90, 0x7f];
  return PRESCALER_HZ[pre] / (reload + 1);
}

export type Mode = 'one_line' | 'three_line' | 'matrix' | 'parallel' | 'key';
const MODE_IDX: Record<Mode, number> = { one_line: 0, three_line: 1, matrix: 3, parallel: 4, key: 6 };
const MODE_BYTE: Record<number, number> = { 0: 0x02, 1: 0x03, 3: 0x08, 4: 0x0b, 6: 0x05 };
export const TRIGGER_TYPES = ['no function', 'edge retrigger', 'edge no retrigger', 'level hold loop', 'level loop',
  'on/off', 'next unloop', 'prev unloop', 'next loop', 'prev loop', 'level unloop', 'pause', 'vol+', 'vol-', 'stop'];

export interface Options {
  mode: Mode;
  dac: boolean;       // true = DAC, false = PWM
  busyLow: boolean;
  pullHigh: boolean;
  keyTypes: number[]; // 24
  keyAddrs: number[]; // 24
  flashMbit: 32 | 16 | 8 | 4 | 2;
}
export const FLASH_MBIT = [32, 16, 8, 4, 2];
export const defaultOptions = (): Options => ({
  mode: 'three_line', dac: true, busyLow: true, pullHigh: true,
  keyTypes: Array(24).fill(1), keyAddrs: Array.from({ length: 24 }, (_, i) => i), flashMbit: 32,
});

export type Item = { phrase: number } | { silenceMs: number };

const kt = (t: number) => (t >= 0 && t <= 14 ? t : 0xff);
const ka = (a: number) => (a >= 0 && a <= 0xdc ? a : 0xff);

function header(o: Options, used: Set<number>): Uint8Array {
  const h = new Uint8Array(HEADER_END);
  const m = MODE_IDX[o.mode];
  h.set([0xff, 0x08, MODE_BYTE[m], 0xff, o.dac ? 0 : 1, 0xff, o.busyLow ? 0 : 1, o.pullHigh ? 1 : 0]);
  const t = o.keyTypes, a = o.keyAddrs;
  const NA: [number, number] = [0xff, 0xff];
  const k = (i: number): [number, number] => [kt(t[i]), ka(a[i])];
  const idx = [...Array(10).keys()];
  let pairs: [number, number][] = [];
  if (m === 0) pairs = idx.map((i) => (i === 3 ? NA : k(i)));
  else if (m === 1) pairs = idx.map((i) => (i >= 1 && i <= 3 ? NA : k(i)));
  else if (m === 4) pairs = [k(0), ...Array(9).fill(NA)];
  else if (m === 6) pairs = idx.map(k);
  pairs.forEach((p, i) => h.set(p, 8 + 2 * i));
  if (m === 3) h.set(a.slice(0, 24).map(ka), 0x10a);
  let first = -1;
  for (let i = 0; i < N_ADDR; i++) if (!used.has(i)) { first = i; break; }
  h[0x1c] = first < 0 ? 0xdd : ka(first + 1);
  h[0x1e] = 6 - FLASH_MBIT.indexOf(o.flashMbit);
  return h;
}

export function addressBlock(items: Item[]): Uint8Array {
  const out: number[] = [];
  for (const it of items) {
    if ('phrase' in it) out.push(0x44, (it.phrase >> 8) & 0xff, it.phrase & 0xff);
    else {
      let ms = it.silenceMs;
      while (ms > 0) {
        if (ms >= 1000) { out.push(0x81, Math.floor(ms / 1000)); ms -= Math.floor(ms / 1000) * 1000; }
        else if (ms >= 250) { out.push(0x80, Math.floor(ms / 250)); ms -= Math.floor(ms / 250) * 250; }
        else { out.push(0x80, ms); break; }
      }
    }
  }
  if (out.length > 0x100) throw new Error('too many items for one address');
  const b = new Uint8Array(0x100).fill(0xff);
  b.set(out);
  return b;
}

const addr3 = (a: number) =>
  a > 0x10000 ? [a & 0xff, 0x80 | ((a >> 8) & 0x7f), 0x80 + (a >> 15)] : [a & 0xff, (a >> 8) & 0xff, 0x81];

function pointerTable(records: Uint8Array[]): Uint8Array {
  const addrs: number[] = [];
  let a = REC_BASE;
  for (const r of records) { addrs.push(a); a += r.length; }
  while (addrs.length < N_SLOTS) { a += EMPTY_STRIDE; addrs.push(a); }
  const out = new Uint8Array(N_SLOTS * 8);
  for (let i = 0; i < N_SLOTS; i++) {
    const rate = i < records.length ? records[i][4] | (records[i][5] << 8) : 8000;
    const code = RATE_CODE[rate] ?? [0x90, 0x7f];
    out.set([...code, ...addr3(addrs[i]), 0x88, 0x01, 0xff], i * 8);
  }
  return out;
}

export function build(records: Uint8Array[], addresses: Map<number, Item[]>, opts: Options): Uint8Array {
  if (records.length > N_SLOTS) throw new Error(`too many phrases (${records.length} > ${N_SLOTS})`);
  const total = REC_BASE + records.reduce((s, r) => s + r.length, 0) + STUB_SILENCE.length * (N_SLOTS - records.length);
  const limit = (opts.flashMbit * 1024 * 1024) / 8;
  if (total > limit) throw new Error(`image is ${total} bytes, larger than the ${opts.flashMbit} Mbit flash`);
  const img = new Uint8Array(total);
  img.set(header(opts, new Set([...addresses].filter(([, v]) => v.length).map(([k]) => k))));
  let pos = HEADER_END;
  for (let a = 0; a < N_ADDR; a++) {
    if (a === DIR_SPLIT_ADDR) pos = DIR_SPLIT_POS;
    const items = addresses.get(a);
    if (items && items.length) { img.set(addressBlock(items), pos); pos += 0x100; }
    else { img.fill(0xff, pos, pos + 0xff); pos += 0xff; }
  }
  img.set(CFG_BLOCK_DATA, CFG_BLOCK);
  img.set(pointerTable(records), PTR_TABLE);
  let p = REC_BASE;
  for (const r of records) { img.set(r, p); p += r.length; }
  for (let i = records.length; i < N_SLOTS; i++) { img.set(STUB_SILENCE, p); p += STUB_SILENCE.length; }
  return img;
}

/** Parse an existing image: address map + decoded-ready records. */
export function parse(img: Uint8Array) {
  const records: Uint8Array[] = [];
  const tag = (o: number) => img[o] === 0x57 && img[o + 1] === 0x4d && img[o + 2] === 0x64 && img[o + 3] === 0x4d;
  const starts: number[] = [];
  for (let i = 0; i < N_SLOTS; i++) {
    const e = PTR_TABLE + 8 * i;
    const a = img[e + 4] !== 0x81 ? img[e + 2] | ((img[e + 3] & 0x7f) << 8) | ((img[e + 4] - 0x80) << 15) : img[e + 2] | (img[e + 3] << 8);
    if (!tag(a)) break;
    starts.push(a);
  }
  const ends = (s: number) => {
    for (let o = s + 6; o + 1 < img.length; o++) if (img[o] === 0xff && img[o + 1] === 0 && (o + 2 >= img.length || tag(o + 2))) return o + 2;
    return img.length;
  };
  for (const s of starts) {
    const r = img.slice(s, ends(s));
    if (r.length === STUB_SILENCE.length && r.every((v, i) => v === STUB_SILENCE[i])) break;
    records.push(r);
  }
  const addresses = new Map<number, Item[]>();
  let pos = HEADER_END;
  for (let a = 0; a < N_ADDR; a++) {
    if (a === DIR_SPLIT_ADDR) pos = DIR_SPLIT_POS;
    if (img[pos] === 0xff) { pos += 0xff; continue; }
    const items: Item[] = [];
    for (let j = 0; j < 0x100 && img[pos + j] === 0x44; j += 3) items.push({ phrase: (img[pos + j + 1] << 8) | img[pos + j + 2] });
    addresses.set(a, items);
    pos += 0x100;
  }
  return { records, addresses };
}
