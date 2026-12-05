# Web UI

A browser app in `web/` (Vite + TypeScript, no framework, no backend) that turns audio files into WT588D
flash images. Everything runs client-side. The codec and image builder are TypeScript ports of `wt588/`
and are golden-tested against the Python output.

```sh
cd web
npm install
npm run dev        # dev server
npm run build      # type-check + static build into web/dist/
npm test           # unit tests (node --test): codec/image vs Python goldens, bitcrusher, file probing, zip
npm run e2e        # browser smoke test of the page (needs a build; see "Testing")
```

**Current deployment (2026-10-01):** the user opens it through a `cloudflared` tunnel that points at
`vite preview --port 4588 --host 127.0.0.1`, which serves `web/dist`. After any change, run
`npm run build` and the tunnel serves the new files (the user reloads). Neither process is managed by
this repo. Check `ps aux | grep -E 'vite|cloudflared'`.

## Pages

| URL | Source | Purpose |
|---|---|---|
| `index.html` | `src/main.ts`, `style.css` | **MSF SoundBank programmer** (the only page): any sounds on any of the 220 addresses |

The Octave Card page (a one-sample, 12-key repitching builder) and `advanced.html` were removed on 2026-10-01.
The builder is now the only page, served at the root.

The page builds with fixed chip options: **three-line serial + DAC, BUSY low, pull-high, 32 Mbit**
(`defaultOptions()` in `core/flashimg.ts`). This is the setup confirmed on the user's board. The chip-option UI
was removed on request. The download is the unpadded image.

## The target device

A credit-card-sized board with 12 tactile keys, one octave C–B. An MCU reads the keys and sends the address
to the WT588D over three-line serial. Key → address wiring (`KEY_ADDR` in `src/keyboard.ts`):

| Key | C | C♯ | D | D♯ | E | F | F♯ | G | G♯ | A | A♯ | B |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Address | 06 | 00 | 07 | 01 | 08 | 09 | 02 | 0A | 03 | 0B | 04 | 05 |

The card preview is the real board drawing (`web/src/assets/msf_soundbank.svg`, shown as an `<img>`) with a transparent
`.key` button over each switch; positions are in board units in `KEY_POS` (`src/keyboard.ts`). Swap the SVG and
re-measure `KEY_POS` if the board layout changes.

Two more board controls are live in the preview (`mountControls` in `src/keyboard.ts`): the push button next to the USB
port stops everything that is playing (same as Esc), and the left pot is pitch / sample rate: drag, scroll or arrow keys set
playback speed x0.5..x1.29 (pitch moves with it, like the real oscillator), double-click resets to x1. It applies live to the
running sound and to later sounds. The right pot is the volume (master gain, audio taper, defaults to maximum;
double-click resets). Both are preview only and do not affect the built firmware.

Addresses are 0-based. WT VoiceChip's UI shows them 1-based ("01H" = protocol 00), but nothing is reserved.

## Audio pipeline: three versions of every sound

1. **Original**: the file as the browser decodes it (`decodeAudioData`, mono mix, at the AudioContext rate).
2. **Resampled**: the user's sample rate ("Original" = the file's own rate from its header) and bit depth,
   plus pitch shift, length/fades, delete silence, gain and normalize. Float PCM.
3. **Chip**: resampled to the chip rate (4–22 kHz in 2 kHz steps), converted to 12-bit
   (`x/16 + 0x800`), encoded to MDPCM, and decoded back. This is exactly what the flash holds.

Each version can be played. Chip playback is always **"as hardware"**: decoded samples at the chip's
real timer rate, with sample-and-hold steps and no reconstruction filter (`playHardware` +
`zohResample` in `audio.ts`, `chipRate()` in `core/flashimg.ts`, e.g. 22000 → 22021.5 Hz).

- **Bit depth** (stage 2) is a bitcrusher (`crush()` in `core/render.ts`): quantize to `bits` bits,
  fractions allowed. 12 bits and up is a no-op. List: 32 24 16 14 12 11 10 9 8 7 6 5 4 3, then
  "Custom…" (number box, 1–32 in 0.1 steps). If the file's own depth isn't in the list, it's inserted and
  marked "(original)" (`src/bits.ts`). The default is the file's depth from its header, or 32 for lossy formats.
- **The chip's bit depth is fixed** (4-bit DPCM codes, 12-bit DAC). The user asked to "select chip bit
  depth", and we asked whether that meant the chip sample rate. No answer as of 2026-10-01. The only lead
  for a real choice is an unexplored `C_Mdm6BitFile` class in MelodyConverter.dll, never seen in a WT588D
  image and not hardware-tested.

Where it lives:
- `audio.ts` `process()` (stage 2 via biquad lowpass + linear interpolation, then stage 3).
  When the input is a PCM WAV at a chip rate and nothing is processed, it takes the **exact path**: the
  WAV's samples go straight to the encoder, so the output is byte-identical to WT VoiceChip (shown as
  "exact" on the sound).

## Builder (`index.html`)

- **Sounds pane**: each sound shows file properties, the waveform of the chip decode, ▶ 1/2/3 and size.
  Then come the settings, grouped by stage: **2 · resample** (delete silence / normalize / gain on one line,
  then rate and bits) and **3 · chip** (rate). "Original" always plays the untouched file, silence included, even with delete silence on. Re-renders keep the
  scroll position.
- **Card preview** above the Addresses list (`keyboard.ts`): the user's real board drawing
  (`src/assets/msf_soundbank.svg`, supplied 2026-10-06) with a transparent button over each of the 12 switches. Each key
  shows its note, address and the assigned sound name (ellipsized) under the switch. Click or PC key = select the
  address and play all its items in sequence. Drop a sound card or a file from disk onto a key to assign it.
  Other controls on the drawing (preview only, they do not affect the built firmware):
  - **Stop button** (next to the USB port): stops everything playing, same as Esc.
  - **Left pot = pitch / sample rate:** drag, scroll, arrow keys; speed x0.5..x1.29 with pitch following (like the oscillator),
    detent at x1, double-click resets. Applies live to the running sound.
  - **Right pot = volume:** master gain with an audio taper (position squared), default maximum, double-click resets.
  - The two pots, stop button and keys are HTML overlays positioned in board units (`KEY_POS`, `STOP_POS`,
    `CLOCK_POS`, `VOL_POS` in `keyboard.ts`; viewBox 1552.3 x 990.8). If the SVG changes, re-measure them (switch
    centres are the `r=31.4` circles in the SVG's `Layer_4`). The USB-C port, jack and the second pot's pin are only drawn.
- **Addresses list**: only addresses that have sounds, plus the selected one. Drag sounds/chips between
  addresses, ✕ to remove. To reach an empty address, click a card key or use ＋ on a sound, which appends
  it to the selected address. (The "show all 220" checkbox was removed on request.)

## Projects (`.wtproj`)

A plain ZIP (`core/zip.ts`: writes stored entries, reads stored or deflated ones) with `project.json`
plus the original audio files byte for byte. Save uses `showSaveFilePicker` where available (Chrome),
else a download. The page also accepts a dropped `.wtproj`.

- `app: "wt588-builder"`:: `sounds[]` (name, file, params, `encoded` for .bin-sourced records in
  `chip/<i>.wmdm`) plus `addresses` (address → sound indices) and `selected`.

Opening a project rebuilds firmware byte-identical to what was built before saving (checked by the e2e
test).

## Source map

| File | What |
|---|---|
| `src/core/mdpcm.ts`, `flashimg.ts`, `wav.ts` | ports of the Python codec, image builder, WAV reader. Also `parse()` for .bin and `chipRate()` |
| `src/core/render.ts` | `crush` (bitcrusher), `NOTE_NAMES` |
| `src/core/fileinfo.ts` | header probe: WAV (incl. extensible/float), AIFF, FLAC, MP3 (CBR/VBR via Xing/VBRI), Ogg Vorbis/Opus, M4A |
| `src/core/zip.ts` | project zip read/write, `saveFile()` |
| `src/audio.ts` | loading (`loadSource`: decode + probe + original bytes), `process()`, playback (master gain node, `setSpeed`, `setVolume`), `zohResample` |
| `src/keyboard.ts`, `keyboard.css`, `assets/msf_soundbank.svg` | the card preview (board drawing, key overlays, stop/clock/volume controls) + `KEY_ADDR` |
| `src/bits.ts` | bit-depth list / custom entry |
| `src/wave.ts` | waveform drawing, cached decode |
| `src/main.ts`, `worker.ts`, `style.css` | the page |
| `test/golden.test.ts` (+`gen_golden.py`) | TS codec/image == Python |
| `test/render.test.ts` (+`fixtures/`) | bitcrusher, chip rates, ZOH, file probe (ffmpeg-made fixtures), zip |
| `e2e/smoke.mjs` | Playwright smoke test of the page |

## Testing

- `npm test`: 10 unit tests.
- `npm run e2e`: needs `npm run build` first. It starts its own `vite preview` on a random port, drives the
  page in headless Chromium, and checks key behaviours, including byte-identical project and .bin round
  trips. It uses Playwright's Chromium from `~/.cache/ms-playwright` (or `CHROME=...`).
- **Gotcha:** headless Chromium on the dev box crashes on any hot JS loop under TurboFan ("Target
  crashed"). The script passes `--js-flags=--no-turbofan`. It's an environment quirk, not an app bug.
- To check an image on the Python side: `python3 wt588/extract.py image.bin outdir/` (decode + address
  map).

## Hardware results (2026-10-01)

- `test_image/octave/*` (13 sine tones on addresses 00–0C, three-line + DAC): **all addresses play
  correctly** on the user's board. Format, codec and multi-phrase pointers are confirmed on hardware.
- The first test image (`test_image/wt588d_test_12addr_mode1.bin`) gave a short click on most addresses,
  while key 1 played address 00 fine. The cause was never pinned down: the image layout matched the
  proven Windows images, and triggering was the likely suspect. The octave images that followed worked.
- Pure sines sound slightly noisy. That's expected: 4-bit DPCM gives about 40–44 dB SNR on a sine at 16 kHz
  (worse at higher pitch), and a per-block optimal-step encoder gains under 0.5 dB. Use 22 kHz for the best
  result.
- Not modelled in the preview: the user's amplifier/speaker, and the PWM carrier (PWM mode unused).

## Open items

- The meaning of "chip bit depth" (see above).
- Browser flashing via WebUSB to a CH341A: offered, not wanted for now (download .bin + flashrom).
