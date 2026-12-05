import { test } from 'node:test';
import assert from 'node:assert/strict';

test('chip rates follow the timer', async () => {
  const { chipRate } = await import('../src/core/flashimg.ts');
  assert.equal(chipRate(16000), 16000);
  assert.equal(chipRate(8000), 8000);
  assert.ok(Math.abs(chipRate(22000) - 22021.5) < 0.1);
  assert.ok(Math.abs(chipRate(18000) - 17964.9) < 0.1);
});

test('sample-and-hold keeps the staircase and its images', async () => {
  const { zohResample } = await import('../src/audio.ts');
  // integer ratio: each input sample becomes 3 identical outputs
  assert.deepEqual(Array.from(zohResample([1, 2, 3], 1000, 3000)), [1, 1, 1, 2, 2, 2, 3, 3, 3]);
  // 1 kHz tone at 16 kHz -> 48 kHz: image at 15 kHz must survive (a clean resampler removes it)
  const x = Array.from({ length: 16000 }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 16000));
  const y = zohResample(x, 16000, 48000);
  const amp = (f: number) => { let re = 0, im = 0; for (let i = 0; i < y.length; i++) { re += y[i] * Math.cos(2 * Math.PI * f * i / 48000); im += y[i] * Math.sin(2 * Math.PI * f * i / 48000); } return 2 * Math.hypot(re, im) / y.length; };
  const a1 = amp(1000), a15 = amp(15000);
  assert.ok(a1 > 0.9, `fundamental ${a1}`);
  assert.ok(a15 / a1 > 0.04 && a15 / a1 < 0.12, `image ratio ${a15 / a1}`);  // ZOH theory: sinc(15/16)/sinc(1/16) ≈ 0.067
});

test('bitcrusher quantizes to the requested depth and is off at 12 bit', async () => {
  const { crush } = await import('../src/core/render.ts');
  assert.equal(crush(0.123456, 12), 0.123456);
  const lv = new Set<number>();
  for (let v = -1; v <= 1; v += 0.001) lv.add(crush(v, 3));
  assert.equal(lv.size, 8);                       // 3 bits -> 8 levels
});

test('fractional bit depth gives a fractional number of levels', async () => {
  const { crush } = await import('../src/core/render.ts');
  const count = (b: number) => { const s = new Set<number>(); for (let v = -1; v <= 1; v += 1e-4) s.add(crush(v, b)); return s.size; };
  assert.equal(count(3), 8);
  assert.equal(count(4), 16);
  const c35 = count(3.5);
  assert.ok(c35 > 8 && c35 < 16, `3.5 bit -> ${c35} levels`);  // 2^3.5 ≈ 11.3
  assert.equal(crush(0.3, 32), 0.3);
});

test('original file properties come from the header', async () => {
  const { probe, describe } = await import('../src/core/fileinfo.ts');
  const { readFileSync, existsSync } = await import('node:fs');
  const want: Record<string, string> = {
    's16_mono_44k.wav': 'WAV · 16 bit · 44.1 kHz · mono',
    's24_stereo_48k.wav': 'WAV · 24 bit · 48 kHz · stereo',
    'f32_mono_44k.wav': 'WAV · 32 bit float · 44.1 kHz · mono',
    'u8_mono_22k.wav': 'WAV · 8 bit · 22.05 kHz · mono',
    's16_stereo_44k.aiff': 'AIFF · 16 bit · 44.1 kHz · stereo',
    's24_mono_96k.flac': 'FLAC · 24 bit · 96 kHz · mono',
    'cbr128_stereo_44k.mp3': 'MP3 · 128 kbps CBR · 44.1 kHz · stereo',
    'vbr_mono_22k.mp3': 'MP3 · * kbps VBR · 22.05 kHz · mono',
    'vorbis_stereo_44k.ogg': 'Ogg Vorbis · * kbps VBR · 44.1 kHz · stereo',
    'opus_mono.ogg': 'Opus · * kbps VBR · 48 kHz · mono',  // Opus always runs at 48 kHz
    'aac_stereo_44k.m4a': 'AAC (M4A) · * kbps (avg) · 44.1 kHz · stereo',
  };
  for (const [f, w] of Object.entries(want)) {
    const u = new URL('./fixtures/' + f, import.meta.url);
    if (!existsSync(u)) continue;
    const buf = new Uint8Array(readFileSync(u));
    const got = describe(probe(buf), buf.length, 1);
    assert.match(got, new RegExp('^' + w.replace(/[.()]/g, '\\$&').replace('*', '\\d+') + '$'), f);
  }
  assert.equal(probe(new Uint8Array(64)), null);
});

test('project zip round-trips, and reads deflated entries too', async () => {
  const { zip, unzip, crc32 } = await import('../src/core/zip.ts');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const files = [{ name: 'project.json', data: new TextEncoder().encode('{"a":1}') },
    { name: 'audio/base/smpl é.wav', data: Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 255) }];
  const back = await unzip(zip(files));
  for (const f of files) assert.deepEqual(back.get(f.name), f.data);
  // a zip made by the system zip tool (deflate), as when someone re-zips a project by hand
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/ztest');
  writeFileSync(dir + '/a.txt', 'hello hello hello hello hello hello');
  execFileSync('zip', ['-q', '-9', 'x.zip', 'a.txt'], { cwd: dir });
  const z = await unzip(new Uint8Array(readFileSync(dir + '/x.zip')));
  assert.equal(new TextDecoder().decode(z.get('a.txt')), 'hello hello hello hello hello hello');
});
