// Browser smoke test for the builder page. Builds nothing itself: run `npm run build` first.
//   npm run e2e            (starts `vite preview` on a free port, runs, stops it)
// Needs a Chromium: set CHROME=/path/to/chrome, else Playwright's cache is searched.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const WEB = new URL('..', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'wt588-e2e-'));

function chrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = join(homedir(), '.cache/ms-playwright');
  for (const d of existsSync(cache) ? readdirSync(cache).sort().reverse() : []) {
    const p = join(cache, d, 'chrome-linux64/chrome');
    if (d.startsWith('chromium-') && existsSync(p)) return p;
  }
  throw new Error('no Chromium found: set CHROME=...');
}

// 16-bit mono WAV: a plucked sawtooth at `hz` with `pad` seconds of silence on both sides
function pluck(name, hz, sec, pad = 0) {
  const R = 44100, n = Math.round(R * (sec + 2 * pad)), d = Buffer.alloc(44 + 2 * n);
  d.write('RIFF', 0); d.writeUInt32LE(36 + 2 * n, 4); d.write('WAVEfmt ', 8); d.writeUInt32LE(16, 16);
  d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(R, 24); d.writeUInt32LE(2 * R, 28);
  d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write('data', 36); d.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) {
    const t = i / R - pad;
    let v = 0;
    if (t >= 0 && t < sec) for (let h = 1; h < 10; h++) v += Math.sin(2 * Math.PI * hz * h * t) / h;
    v *= t >= 0 && t < sec ? 0.35 * Math.exp(-2 * t) * Math.min(1, t / 0.003) : 0;
    d.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + 2 * i);
  }
  const p = join(tmp, name); writeFileSync(p, d); return p;
}

const port = 4600 + Math.floor(Math.random() * 300);
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: WEB, stdio: 'ignore' });
const FILE = !!process.env.FILE;   // FILE=1: open dist/index.html straight from disk, no server
const URL0 = FILE ? `file://${WEB}dist/index.html` : `http://127.0.0.1:${port}/`;
for (let i = 0; !FILE; i++) { try { await fetch(URL0); break; } catch { if (i > 50) throw new Error('vite preview did not start'); await new Promise((r) => setTimeout(r, 200)); } }

// --no-turbofan: headless Chromium on the dev box crashes on hot loops under TurboFan
const browser = await chromium.launch({ executablePath: chrome(), args: ['--no-sandbox', '--disable-dev-shm-usage', '--js-flags=--no-turbofan', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(() => {
  delete window.showSaveFilePicker;  // use the download fallback
  const orig = AudioContext.prototype.createBuffer;
  AudioContext.prototype.createBuffer = function (...a) { window.__lastBuf = { len: a[1], rate: a[2] }; return orig.apply(this, a); };
});
const p = await ctx.newPage();
p.on('dialog', (d) => d.accept(d.defaultValue()));   // the build asks for a file name (no save dialog in this fallback path)
p.on('console', (m) => { if (process.env.FILE) console.log('console:', m.text().slice(0,200)); });
const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
const choose = async (sel, files) => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click(sel)]); await fc.setFiles(files); };
const download = async (sel, name) => { const [d] = await Promise.all([p.waitForEvent('download'), p.click(sel)]); const f = join(tmp, name); await d.saveAs(f); return readFileSync(f); };
const settle = async () => { await p.waitForTimeout(400); await p.waitForFunction(() => !document.querySelector('.key.busy'), null, { timeout: 30000 }); };
const ok = (msg) => console.log('  ok  ' + msg);

const A3 = pluck('pluck_A3.wav', 220, 2), PAD = pluck('padded.wav', 220, 2, 0.5), HIT = pluck('hit.wav', 880, 0.3);
try {
  console.log('Builder');
  await p.goto(URL0);
  const widths = () => p.$$eval('#akeys .key.white', (e) => e.map((x) => Math.round(x.getBoundingClientRect().width)).join());
  const w0 = await widths();
  await choose('#pick', [PAD, A3, HIT, A3, PAD]);
  await p.waitForFunction(() => [...document.querySelectorAll('.sound .meta:not(.props)')].filter((m) => m.textContent.includes('KB')).length === 5, null, { timeout: 40000 });
  await p.locator('.sound').nth(0).dragTo(p.locator('#akeys .key').nth(0)); await p.waitForTimeout(200);
  assert.match(await p.getAttribute('#akeys .key >> nth=0', 'title'), /address 06 .*padded\.wav/); ok('drag sound onto C key -> address 06');
  assert.equal(await widths(), w0); ok('keys keep their width');
  await p.click('#akeys .key >> nth=0'); await p.waitForTimeout(150);
  assert.equal(await p.textContent('.addr.sel .num'), '06'); ok('clicking a key selects its address');
  await p.$eval('#library', (el) => { el.scrollTop = el.scrollHeight; });
  const top = await p.$eval('#library', (el) => el.scrollTop);
  await p.locator('.sound').nth(4).locator('[data-v=chip]').click(); await p.waitForTimeout(200);
  assert.equal(await p.$eval('#library', (el) => el.scrollTop), top); ok('play keeps the library scroll position');
  const s0 = p.locator('.sound').nth(0);
  await s0.locator('[data-p=trim]').check(); await p.waitForTimeout(800);
  await p.locator('.sound').nth(0).locator('[data-v=orig]').click(); await p.waitForTimeout(100);
  const b = await p.evaluate(() => window.__lastBuf);
  assert.ok(Math.abs(b.len / b.rate - 3) < 0.05, `original ${b.len / b.rate}s`); ok('original plays untouched, silence included');
  const adv1 = await download('#build', 'adv1.bin');
  await download('#save-proj', 'adv.wtproj');
  await p.goto(URL0); await choose('#open-proj', join(tmp, 'adv.wtproj'));
  await p.waitForFunction(() => [...document.querySelectorAll('.sound .meta:not(.props)')].filter((m) => m.textContent.includes('KB')).length === 5, null, { timeout: 40000 });
  await p.waitForTimeout(500);
  assert.ok((await download('#build', 'adv2.bin')).equals(adv1)); ok('project round trip rebuilds identical firmware');

  assert.deepEqual(errs, []); ok('no page errors');
  console.log('PASS');
} finally {
  await browser.close();
  server.kill();
}
