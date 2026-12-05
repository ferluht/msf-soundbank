import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodePcm12, decode } from '../src/core/mdpcm.ts';
import { wavToPcm12 } from '../src/core/wav.ts';
import { build, parse, type Item, type Options } from '../src/core/flashimg.ts';

const g = JSON.parse(readFileSync(new URL('./golden.json', import.meta.url), 'utf8'));
const fromHex = (s: string) => Uint8Array.from(Buffer.from(s, 'hex'));
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');

test('codec matches Python', () => {
  for (const c of g.codec) assert.equal(toHex(encodePcm12(c.pcm, c.rate)), c.rec);
});
test('decoder round-trips length', () => {
  for (const c of g.codec) {
    const d = decode(fromHex(c.rec));
    assert.equal(d.rate, c.rate);
    assert.ok(d.pcm.length >= c.pcm.length);
  }
});
test('WAV reader matches Python', () => {
  for (const w of g.wavs) {
    const r = wavToPcm12(fromHex(w.wav))!;
    assert.equal(r.rate, w.rate);
    assert.deepEqual(Array.from(r.pcm), w.pcm);
  }
});
test('image builder matches Python', () => {
  for (const im of g.images) {
    const opts: Options = { mode: im.mode, dac: im.dac, busyLow: im.busyLow, pullHigh: im.pullHigh,
      keyTypes: im.keyTypes, keyAddrs: im.keyAddrs, flashMbit: 32 };
    const addrs = new Map<number, Item[]>(Object.entries(im.addresses).map(([k, v]) => [Number(k), v as Item[]]));
    const img = build(im.records.map(fromHex), addrs, opts);
    assert.equal(toHex(img), im.img, `${im.mode} dac=${im.dac}`);
    const p = parse(img);
    assert.equal(p.records.length, im.records.length);
    p.records.forEach((r, i) => assert.equal(toHex(r), im.records[i]));
  }
});
