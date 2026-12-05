import './style.css';
import InlineWorker from './worker.ts?worker&inline';
import { decode, encodePcm12, pcm12ToInt16 } from './core/mdpcm.ts';
import {
  build, chipRate, parse, defaultOptions, RATES, REC_BASE, STUB_SILENCE, N_SLOTS, N_ADDR,
  type Item, type Options,
} from './core/flashimg.ts';
import { decoded, drawWave } from './wave.ts';
import { bitDepthOptions, clampBits, isCustomBits } from './bits.ts';
import { saveFile, unzip, zip } from './core/zip.ts';
import { cardHtml, KEY_ADDR, mountControls, PC_KEYS, pcKey, renderKeys } from './keyboard.ts';
import { NOTE_NAMES } from './core/render.ts';
import { loadSource, process, isExact, playHardware, playSource, setSpeed, setVolume, stop, type Params, type Source } from './audio.ts';

const FLASH_BYTES = (32 * 1024 * 1024) / 8;
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

interface Sound {
  id: number;
  name: string;
  src: Source | null;       // null = imported from an existing .bin (already encoded, not editable)
  params: Params;
  rec: Uint8Array | null;   // encoded WMdM record
  busy: boolean;
  error?: string;
  gen: number;
  customBits?: boolean;     // show the free-form bit-depth box
  mid?: { pcm: Float32Array; rate: number };  // stage 2 (resampled) audio, for listening
}

let nextId = 1;
const sounds: Sound[] = [];
const addresses = new Map<number, number[]>(); // address -> sound ids
let selected = 0;
// fixed chip settings: three-line serial + DAC, the setup confirmed on hardware
const opts: Options = defaultOptions();
type Version = 'orig' | 'mid' | 'chip';
const VERSION_LABEL: Record<Version, string> = { orig: 'Original', mid: 'Resampled', chip: 'Chip' };
const VERSION_HELP: Record<Version, string> = {
  orig: 'The file itself',
  mid: 'After the resample rate, delete silence, gain and bit depth: before the chip format',
  chip: 'Encoded to the chip format and decoded back: what the flash holds',
};
const MID_RATES = [0, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 6000, 4000];
let playing: { id: number; v: Version } | null = null;
let playToken = 0;

// ---------- encoding ----------
// The encoder runs in a worker when the browser allows it. Opened straight from disk (file://) some browsers refuse
// blob workers, so on any worker failure the same encoder runs on the main thread instead.
let worker: Worker | null = null;
try { worker = new InlineWorker(); } catch { worker = null; }
const pending = new Map<number, { res: (rec: Uint8Array) => void; pcm: Int16Array; rate: number }>();
let jobId = 0;
function workerFailed() {
  worker = null;
  for (const [id, j] of pending) { j.res(encodePcm12(j.pcm, j.rate)); pending.delete(id); }
}
if (worker) {
  worker.onmessage = (e) => { pending.get(e.data.id)?.res(e.data.rec); pending.delete(e.data.id); };
  worker.onerror = (e) => { e.preventDefault(); workerFailed(); };
}
const encodeInWorker = (pcm: Int16Array, rate: number) =>
  new Promise<Uint8Array>((res) => {
    if (!worker) { res(encodePcm12(pcm, rate)); return; }
    const id = ++jobId; pending.set(id, { res, pcm, rate });
    try { worker.postMessage({ id, pcm, rate }); } catch { workerFailed(); }
  });

async function reprocess(s: Sound) {
  if (!s.src) return;
  const gen = ++s.gen;
  s.busy = true; s.error = undefined;
  renderLibrary();
  try {
    const { pcm, mid, midRate } = await process(s.src, s.params);
    if (pcm.length === 0) throw new Error('empty after processing');
    const rec = await encodeInWorker(pcm.slice(), s.params.rate);
    if (gen !== s.gen) return;
    s.rec = rec; s.mid = { pcm: mid, rate: midRate };
  } catch (err) {
    if (gen !== s.gen) return;
    s.error = String((err as Error).message ?? err); s.rec = null; s.mid = undefined;
  }
  s.busy = false;
  renderLibrary(); renderMeter();
}

/** Add files to the library; with `target`, also append each new sound to that address. */
async function addFiles(files: FileList | File[], target?: number) {
  for (const f of Array.from(files)) {
    if (f.name.toLowerCase().endsWith('.bin')) { await importBin(f); continue; }
    if (f.name.toLowerCase().endsWith('.wtproj')) { await openProject(f); continue; }
    try {
      const src = await loadSource(f);
      const rate = src.wav ? RATES.reduce((x, y) => (Math.abs(y - src.wav!.rate) < Math.abs(x - src.wav!.rate) ? y : x)) : 16000;
      const s: Sound = { id: nextId++, name: f.name, src, params: { midRate: 0, bits: Math.min(32, src.bits ?? 32), rate, normalize: false, trim: false, gainDb: 0 }, rec: null, busy: true, gen: 0 };
      sounds.push(s);
      if (target !== undefined) addresses.set(target, [...(addresses.get(target) ?? []), s.id]);
      void reprocess(s);
    } catch {
      toast(`Can't decode "${f.name}". The browser doesn't support this format or the file has no audio.`);
    }
  }
  renderLibrary();
}

// ---------- project files: a zip of project.json + the original audio, unchanged ----------
const PROJECT_APP = 'wt588-builder';
let projectName = 'wt588_project.wtproj';

async function saveProject() {
  const files: { name: string; data: Uint8Array }[] = [];
  const json = {
    app: PROJECT_APP, version: 1, selected,
    sounds: sounds.map((s, i) => {
      const file = s.src?.bytes ? `audio/${i}/${s.name}` : `chip/${i}.wmdm`;
      const data = s.src?.bytes ?? s.rec;
      if (data) files.push({ name: file, data });
      return { name: s.name, file: data ? file : undefined, encoded: !s.src, params: s.params, customBits: s.customBits };
    }),
    addresses: Object.fromEntries([...addresses].map(([a, ids]) => [a, ids.map((id) => sounds.findIndex((s) => s.id === id))])),
  };
  files.unshift({ name: 'project.json', data: new TextEncoder().encode(JSON.stringify(json, null, 2)) });
  const saved = await saveFile(zip(files), projectName, 'WT588 project', '.wtproj');
  if (saved) { projectName = saved; toast(`Saved project ${saved}.`); }
}

async function openProject(f: File) {
  let entries: Map<string, Uint8Array>, json: {
    app: string; selected?: number; addresses: Record<string, number[]>;
    sounds: { name: string; file?: string; encoded: boolean; params: Params; customBits?: boolean }[];
  };
  try {
    entries = await unzip(new Uint8Array(await f.arrayBuffer()));
    json = JSON.parse(new TextDecoder().decode(entries.get('project.json')));
    if (json.app !== PROJECT_APP) throw new Error(json.app ? `made by ${json.app}` : 'no project.json');
  } catch (err) { toast(`Can't open “${f.name}” as a WT588 project (${(err as Error).message}).`); return; }
  stop(); playing = null;
  const loaded: Sound[] = [];
  try {
    for (const j of json.sounds) {
      const data = j.file ? entries.get(j.file) : undefined;
      if (!data) throw new Error(`missing audio for ${j.name}`);
      const s: Sound = j.encoded
        ? { id: nextId++, name: j.name, src: null, params: j.params, rec: data, busy: false, gen: 0 }
        : { id: nextId++, name: j.name, src: await loadSource(new File([data as BlobPart], j.name)), params: j.params, rec: null, busy: true, gen: 0, customBits: j.customBits };
      loaded.push(s);
    }
  } catch (err) { toast(`“${f.name}” is damaged: ${(err as Error).message}.`); return; }
  sounds.length = 0; sounds.push(...loaded);
  addresses.clear();
  for (const [a, idx] of Object.entries(json.addresses)) {
    const ids = idx.map((i) => loaded[i]?.id).filter((x): x is number => x !== undefined);
    if (ids.length) addresses.set(Number(a), ids);
  }
  selected = json.selected ?? 0;
  projectName = f.name;
  for (const s of loaded) if (s.src) void reprocess(s);
  renderLibrary(); renderAddresses(); renderMeter();
  toast(`Opened project ${f.name}.`);
}

async function importBin(f: File) {
  const img = new Uint8Array(await f.arrayBuffer());
  try {
    const { records, addresses: am } = parse(img);
    const ids = records.map((rec, i) => {
      const { rate } = decode(rec);
      const s: Sound = { id: nextId++, name: `${f.name} #${i}`, src: null, params: { midRate: 0, bits: 12, rate, normalize: false, trim: false, gainDb: 0 }, rec, busy: false, gen: 0 };
      sounds.push(s);
      return s.id;
    });
    for (const [a, items] of am) addresses.set(a, items.filter((x): x is { phrase: number } => 'phrase' in x).map((x) => ids[x.phrase]).filter((x) => x !== undefined));
    toast(`Imported ${records.length} phrases from ${f.name}`);
  } catch (e) { toast(`Not a readable WT588 image: ${(e as Error).message}`); }
  renderLibrary(); renderAddresses(); renderMeter();
}

// ---------- sizes ----------
const usedIds = () => { const u = new Set<number>(); for (const l of addresses.values()) l.forEach((i) => u.add(i)); return u; };
function usage() {
  const used = usedIds();
  const list = sounds.filter((s) => used.has(s.id));
  const audio = list.reduce((n, s) => n + (s.rec?.length ?? 0), 0);
  const total = REC_BASE + audio + STUB_SILENCE.length * Math.max(0, N_SLOTS - list.length);
  const secs = list.reduce((n, s) => n + (s.rec ? ((s.rec.length - 8) / 42) * 65 / s.params.rate : 0), 0);
  return { list, total, secs, busy: list.some((s) => s.busy || !s.rec) };
}

// ---------- rendering ----------
function renderMeter() {
  const u = usage();
  const pct = Math.min(100, (u.total / FLASH_BYTES) * 100);
  const over = u.total > FLASH_BYTES;
  $('#meter-fill').style.width = pct + '%';
  $('#meter-fill').classList.toggle('over', over);
  $('#meter-text').textContent =
    `${(u.total / 1048576).toFixed(2)} / 4.00 MB · ${u.list.length}/${N_SLOTS} phrases · ${fmtTime(u.secs)} of audio`;
  const btn = $<HTMLButtonElement>('#build');
  btn.disabled = over || u.busy || u.list.length === 0;
  btn.title = over ? 'Over 32 Mbit — remove sounds or lower sample rates' : u.busy ? 'Encoding…' : u.list.length === 0 ? 'Assign a sound to an address first' : '';
}
const fmtTime = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : s.toFixed(1) + ' s');

function renderLibrary() {
  renderCardKeys();
  const el = $('#library');
  const keepScroll = el.scrollTop;
  if (!sounds.length) { el.innerHTML = '<p class="hint">Drop audio files here, or use “Add files”.<br>WAV, MP3, AAC/M4A, MP4, OGG, FLAC — whatever your browser can decode.</p>'; return; }
  el.innerHTML = '';
  const used = usedIds();
  for (const s of sounds) {
    const card = document.createElement('div');
    card.className = 'sound' + (used.has(s.id) ? ' used' : '');
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer!.setData('text/sound', String(s.id)); e.dataTransfer!.effectAllowed = 'copy';
      // the dragged card shrinks to an icon the size of a key button on the board
      const key = document.querySelector<HTMLElement>('#akeys .key');
      const px = Math.round((key?.offsetWidth || 60) * 110 / 140);
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost'; ghost.textContent = '♪';
      ghost.style.cssText = `width:${px}px;height:${px}px;font-size:${Math.round(px * .55)}px`;
      document.body.appendChild(ghost);
      e.dataTransfer!.setDragImage(ghost, px / 2, px / 2);
      setTimeout(() => ghost.remove());
    });
    const exact = s.src ? isExact(s.src, s.params) : true;
    const customBits = !!s.src && (!!s.customBits || isCustomBits(s.params.bits, s.src.bits));
    const secs = s.rec ? ((s.rec.length - 8) / 42) * 65 / s.params.rate : 0;
    const vbtn = (v: Version) => `<button data-v="${v}" title="${VERSION_HELP[v]}" ${v === 'mid' && !s.mid ? 'disabled' : v === 'chip' && !s.rec ? 'disabled' : ''}>${playing?.id === s.id && playing.v === v ? '■' : '▶'} ${s.src ? `${['orig', 'mid', 'chip'].indexOf(v) + 1} · ` : ''}${VERSION_LABEL[v]}</button>`;
    card.innerHTML = `
      <div class="row1">
        <span class="name" title="${esc(s.name)}">${esc(s.name)}</span>
        <button class="icon" data-act="add" title="Append to address ${hex2(selected)}">＋</button>
        <button class="icon" data-act="del" title="Remove from library">✕</button>
      </div>
      ${s.src?.props ? `<div class="meta props">${esc(s.src.props)}</div>` : ''}
      ${s.rec ? '<canvas class="wave" title="Decoded audio: what the chip will play"></canvas>' : ''}
      <div class="listen">${(s.src ? ['orig'] : ['chip']).map((v) => vbtn(v as Version)).join('')}</div>
      <div class="meta">${s.busy ? 'encoding…' : s.error ? `<span class="err">${esc(s.error)}</span>` : s.rec ? `${fmtTime(secs)} · ${(s.rec.length / 1024).toFixed(1)} KB` : ''}
        ${s.src ? (exact ? ' · <span class="ok" title="Bit-identical to WT VoiceChip output">exact</span>' : ' · resampled') : ' · from .bin'}</div>
      ${s.src ? `<div class="params">
        <span class="stage">2 · resample</span>
        ${vbtn('mid')}
        <label><input type="checkbox" data-p="trim" ${s.params.trim ? 'checked' : ''}> delete silence</label>
        <label><input type="checkbox" data-p="normalize" ${s.params.normalize ? 'checked' : ''}> normalize</label>
        <label>gain <input type="number" data-p="gainDb" step="1" min="-24" max="24" value="${s.params.gainDb}" ${s.params.normalize ? 'disabled' : ''}> dB</label>
        <span class="break"></span>
        <label>rate <select data-p="midRate">${MID_RATES.map((r) => `<option value="${r}" ${r === s.params.midRate ? 'selected' : ''}>${r ? `${+(r / 1000).toFixed(3)} kHz` : `original${s.src!.info?.rate ? ` (${+(s.src!.info.rate / 1000).toFixed(3)} kHz)` : ''}`}</option>`).join('')}</select></label>
        <label title="Bitcrusher. 12 bit and up = clean (chip resolution). Custom allows any depth, fractions too.">bits <select data-bits>${bitDepthOptions(s.params.bits, s.src.bits, customBits)}</select>${customBits ? `<input type="number" data-p="bits" min="1" max="32" step="0.1" value="${s.params.bits}">` : ''}</label>
        <span class="stage">3 · chip</span>
        ${vbtn('chip')}
        <label>rate <select data-p="rate">${[...RATES].reverse().map((r) => `<option value="${r}" ${r === s.params.rate ? 'selected' : ''}>${r / 1000} kHz</option>`).join('')}</select></label>
      </div>` : ''}`;
    card.querySelectorAll<HTMLButtonElement>('[data-v]').forEach((b) => (b.onclick = () => togglePlay(s, b.dataset.v as Version)));
    card.querySelector<HTMLElement>('[data-act=add]')!.onclick = () => addTo(selected, s.id);
    card.querySelector<HTMLElement>('[data-act=del]')!.onclick = () => {
      sounds.splice(sounds.indexOf(s), 1);
      for (const [a, l] of addresses) { const n = l.filter((i) => i !== s.id); n.length ? addresses.set(a, n) : addresses.delete(a); }
      renderLibrary(); renderAddresses(); renderMeter();
    };
    const bs = card.querySelector<HTMLSelectElement>('[data-bits]');
    if (bs) bs.onchange = () => {
      if (bs.value === 'custom') { s.customBits = true; renderLibrary(); return; }
      s.customBits = false; s.params.bits = Number(bs.value); void reprocess(s);
    };
    card.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-p]').forEach((inp) => {
      inp.onchange = () => {
        const k = inp.dataset.p as keyof Params;
        (s.params as unknown as Record<string, number | boolean>)[k] = inp instanceof HTMLInputElement && inp.type === 'checkbox' ? inp.checked : Number(inp.value);
        if (k === 'bits') s.params.bits = clampBits(Number(inp.value) || 32);
        void reprocess(s);
      };
    });
    el.appendChild(card);
    if (s.rec) drawWave(card.querySelector('canvas')!, decoded(s.rec), { center: 0x800 });
  }
  el.scrollTop = keepScroll;
}

function togglePlay(s: Sound, v: Version) {
  stop();
  keyPlaying = -1;
  const token = ++playToken;
  if (playing?.id === s.id && playing.v === v) { playing = null; renderLibrary(); return; }
  const done = () => { if (token === playToken) { playing = null; renderLibrary(); } };
  if (v === 'orig' && s.src) playSource(s.src, done);  // the untouched file, silence included
  else if (v === 'mid' && s.mid) playSource({ name: s.name, mono: s.mid.pcm, srcRate: s.mid.rate }, done);
  else if (v === 'chip' && s.rec) {
    const pcm = pcm12ToInt16(decoded(s.rec)), rate = s.rec[4] | (s.rec[5] << 8);
    playHardware(pcm, chipRate(rate), done);  // stepped at the chip's real rate, as the DAC pin outputs it
  } else return;
  playing = { id: s.id, v };
  renderLibrary();
}

function addTo(a: number, id: number) {
  const l = addresses.get(a) ?? [];
  if (l.length >= 80) { toast('Too many items in one address'); return; }
  addresses.set(a, [...l, id]);
  selected = a;
  renderLibrary(); renderAddresses(); renderMeter();
}

// ---------- card preview: the 12 keys as wired on the board ----------
let keyPlaying = -1;
function renderCardKeys() {
  renderKeys($('#akeys'), (k) => {
    const a = KEY_ADDR[k];
    const items = (addresses.get(a) ?? []).map((id) => sounds.find((x) => x.id === id)!).filter(Boolean);
    return {
      title: `${NOTE_NAMES[k]} → address ${hex2(a)} · key “${PC_KEYS[k].toUpperCase()}”${items.length ? ` · ${items.map((x) => x.name).join(' + ')}` : ' · empty: drop a sound here'}`,
      sub: items.length ? items[0].name.replace(/\.[^.]+$/, '') + (items.length > 1 ? ` +${items.length - 1}` : '') : undefined,
      sel: selected === a, down: keyPlaying === k, busy: items.some((x) => x.busy), empty: !items.length,
    };
  }, {
    click: (k) => { selected = KEY_ADDR[k]; playAddress(k); renderAddresses(); renderLibrary(); },
    drop: (k, e) => {
      const a = KEY_ADDR[k];
      if (e.dataTransfer?.getData('text/sound') || e.dataTransfer?.getData('text/chip')) drop(e, a, (addresses.get(a) ?? []).length);
      else if (e.dataTransfer?.files.length) { selected = a; void addFiles(e.dataTransfer.files, a); }
    },
  });
}

/** Play everything assigned to a key's address, one after another, as the chip outputs it. */
function playAddress(k: number) {
  stop();
  const token = ++playToken;
  playing = null;
  const recs = (addresses.get(KEY_ADDR[k]) ?? []).map((id) => sounds.find((x) => x.id === id)?.rec).filter((r): r is Uint8Array => !!r);
  if (!recs.length) { keyPlaying = -1; return; }
  keyPlaying = k;
  const next = (i: number) => {
    if (token !== playToken) return;
    if (i >= recs.length) { keyPlaying = -1; renderCardKeys(); return; }
    const r = recs[i];
    playHardware(pcm12ToInt16(decoded(r)), chipRate(r[4] | (r[5] << 8)), () => next(i + 1));
  };
  next(0);
}

function renderAddresses() {
  renderCardKeys();
  const el = $('#addresses');
  const keepScroll = el.scrollTop;
  el.innerHTML = '';
  for (let a = 0; a < N_ADDR; a++) {
    const items = addresses.get(a) ?? [];
    if (!items.length && a !== selected) continue;
    const row = document.createElement('div');
    row.className = 'addr' + (a === selected ? ' sel' : '');
    row.innerHTML = `<span class="num">${hex2(a)}</span><div class="chips"></div>`;
    const chips = row.querySelector('.chips')!;
    items.forEach((id, idx) => {
      const s = sounds.find((x) => x.id === id)!;
      const c = document.createElement('span');
      c.className = 'chip'; c.draggable = true;
      c.innerHTML = `${esc(s.name)} <b title="Remove">✕</b>`;
      c.querySelector('b')!.onclick = (e) => {
        e.stopPropagation();
        const n = items.filter((_, i) => i !== idx); n.length ? addresses.set(a, n) : addresses.delete(a);
        renderLibrary(); renderAddresses(); renderMeter();
      };
      c.ondragstart = (e) => { e.dataTransfer!.setData('text/chip', `${a}:${idx}`); e.dataTransfer!.effectAllowed = 'move'; };
      c.ondragover = (e) => e.preventDefault();
      c.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop(e, a, idx); };
      chips.appendChild(c);
    });
    if (!items.length) chips.innerHTML = '<span class="empty">empty — drop a sound here</span>';
    row.onclick = () => { selected = a; renderAddresses(); renderLibrary(); };
    row.ondragover = (e) => { e.preventDefault(); row.classList.add('over'); };
    row.ondragleave = () => row.classList.remove('over');
    row.ondrop = (e) => { e.preventDefault(); drop(e, a, items.length); };
    el.appendChild(row);
  }
  el.scrollTop = keepScroll;
}

function drop(e: DragEvent, a: number, at: number) {
  const sid = e.dataTransfer!.getData('text/sound');
  const chip = e.dataTransfer!.getData('text/chip');
  const l = [...(addresses.get(a) ?? [])];
  if (sid) l.splice(at, 0, Number(sid));
  else if (chip) {
    const [fa, fi] = chip.split(':').map(Number);
    const src = [...(addresses.get(fa) ?? [])];
    const [moved] = src.splice(fi, 1);
    if (fa === a) { l.splice(fi, 1); l.splice(at > fi ? at - 1 : at, 0, moved); }
    else { l.splice(at, 0, moved); src.length ? addresses.set(fa, src) : addresses.delete(fa); }
  }
  l.length ? addresses.set(a, l) : addresses.delete(a);
  selected = a;
  renderLibrary(); renderAddresses(); renderMeter();
}

// ---------- build ----------
let buildName = 'wt588_firmware.bin';
async function buildImage() {
  const u = usage();
  const index = new Map(u.list.map((s, i) => [s.id, i]));
  const map = new Map<number, Item[]>();
  for (const [a, ids] of addresses) map.set(a, ids.map((id) => ({ phrase: index.get(id)! })));
  const img = build(u.list.map((s) => s.rec!), map, opts);
  // ask for the build name and the place to save it (save dialog; browsers without one ask for the name)
  const saved = await saveFile(img, buildName, 'WT588 firmware', '.bin', 'application/octet-stream', true);
  if (!saved) return;
  buildName = saved;
  toast(`Built ${saved} — ${img.length} bytes. Program it at flash address 0.`);
}

let toastTimer = 0;
function toast(msg: string) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (t.hidden = true), 6000);
}

// ---------- shell ----------
$('#app').innerHTML = `
<header><h1>MSF SoundBank programmer</h1><span class="sub">runs entirely in your browser — nothing is uploaded</span></header>
<main>
  <section class="pane" id="lib-pane">
    <div class="pane-head"><h2>Sounds</h2><button id="pick">Add files…</button><button id="pick-bin" title="Load a compiled firmware image: its sounds and address map">Load .bin…</button><input id="file" type="file" multiple accept="audio/*,video/mp4,.mp4,.m4a,.aac,.mp3,.wav,.bin,.wtproj" hidden></div>
    <div id="library" class="scroll"></div>
  </section>
  <section class="pane" id="addr-pane">
    <div class="addr-card">${cardHtml('akeys', 'click to play · drop sounds on keys · A W S E D F…')}</div>
    <div class="pane-head"><h2>Addresses</h2></div>
    <div id="addresses" class="scroll"></div>
  </section>
</main>
<footer>
  <div class="meter"><div id="meter-fill"></div></div>
  <span id="meter-text"></span>
  <button id="open-proj" title="Open a saved project (.wtproj)">Open project…</button>
  <button id="save-proj" title="Save sounds, settings and addresses to a .wtproj file">Save project…</button>
  <button id="build" class="primary" disabled>Build firmware (.bin)</button>
</footer>
<div id="toast" hidden></div>`;
$<HTMLInputElement>('#file').onchange = (e) => { void addFiles((e.target as HTMLInputElement).files!); (e.target as HTMLInputElement).value = ''; };
$('#pick').onclick = () => $<HTMLInputElement>('#file').click();
$('#save-proj').onclick = () => void saveProject();
$('#open-proj').onclick = () => {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.wtproj';
  i.onchange = () => i.files?.[0] && void openProject(i.files[0]);
  i.click();
};
$('#pick-bin').onclick = () => {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.bin,application/octet-stream';
  i.onchange = () => i.files?.[0] && void importBin(i.files[0]);
  i.click();
};
$('#build').onclick = buildImage;
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (e.dataTransfer?.files.length) { e.preventDefault(); void addFiles(e.dataTransfer.files); } });
document.addEventListener('keydown', (e) => {
  const k = pcKey(e);
  if (k >= 0) { selected = KEY_ADDR[k]; playAddress(k); renderAddresses(); renderLibrary(); }
  else if (e.key === 'Escape') stopAll();
});
/** Stop everything that is playing: the card's stop button and Esc. */
function stopAll() { stop(); playToken++; keyPlaying = -1; playing = null; renderLibrary(); renderCardKeys(); }
mountControls($('#akeys').parentElement!, { stop: stopAll, speed: setSpeed, volume: setVolume });
renderLibrary(); renderAddresses(); renderMeter();
