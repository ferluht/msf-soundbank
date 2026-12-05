# wt588 — open toolchain for WT588D voice-chip flash images

This project replaces Waytronic's Windows-only "WT588D VoiceChip" software (Beta 1.6). It turns WAV files
into the SPI-flash image (`.bin`) that a WT588D module plays from. The output is byte-identical to the
original software's for every project in this repo.

## Quick start

```sh
# compile WAVs straight to an image: address 00 plays a.wav, address 01 plays b.wav then c.wav
python3 wt588/compile.py --wav 00:a.wav --wav 01:b.wav,c.wav out.bin

# compile an existing WT VoiceChip project (.winproj + its .sound/ folder)
python3 wt588/compile.py path/to/project.winproj out.bin [--search extra/wav/dir]

# inspect / listen: decode every phrase of an image to WAV and print the address map
python3 wt588/extract.py image.bin outdir/
```

Write the resulting `.bin` to the module's SPI flash (W25Q32-class) at address 0 with any SPI programmer,
for example a CH341A. See `docs/00-overview-and-findings.md` §1.

Accepted input: PCM WAV, 8- or 16-bit, mono or stereo. Recommended rates are 4–22 kHz in 2 kHz steps; the
sample rate is stored as-is, with no resampling. Limits: 220 addresses and 510 phrases.

## Web UI

A browser app that does the whole job: audio files in, flash image out. Full documentation: `docs/03-web-ui.md`.

```sh
cd web && npm install
npm run dev     # or: npm run build -> static web/dist/
npm test        # unit tests (codec/image == Python, DSP, file probing, zip)
npm run e2e     # browser smoke test of both pages (after npm run build)
```

- `index.html`, **Octave Card**: firmware for a 12-key credit-card instrument (C–B; black keys on addresses 00–04,
  B on 05, C–A on 06–0B; an MCU triggers the chip over three-line serial). Drop one sample and it is
  pitch-detected and repitched across the keys, or give single keys their own samples.
- `advanced.html`: general builder with any sounds on any of the 220 addresses, plus the same card preview.
- Both pages: listen to every sound in three versions (original / resampled / chip, played as the hardware
  outputs it); choose the resample rate, bit depth (lo-fi bitcrusher) and chip rate; load a compiled `.bin` back;
  save and open projects (`.wtproj` = zip of `project.json` + the original audio files).

## Layout

| Path | What |
|---|---|
| `wt588/mdpcm.py` | the audio codec (encoder, decoder, WAV reading) |
| `wt588/flashimg.py` | flash image builder |
| `wt588/winproj.py` | `.winproj` project-file parser |
| `wt588/compile.py`, `wt588/extract.py` | command-line tools |
| `docs/01-format-spec.md` | **complete format specification** (image layout, codec, project file) |
| `docs/02-re-methodology.md` | how it was reverse-engineered: environment, function map, debugging recipes |
| `docs/00-overview-and-findings.md` | project goal, hardware notes, plan |
| `re/STATUS.md` | current status and resume point |
| `re/findings.md` | full chronological research log (rounds 1–12 contain superseded codec theories) |
| `re/test_all.py` | regression suite (`--oracle` also compares against the real DLL under Wine) |
| `re/native/` | native Wine harness that calls the original encoder (the "oracle") |
| `re/gdb/` | gdb-python tracing scripts used to reverse the encoder live |
| `samples/`, `projt/` | original software, compiled reference images, test projects and WAVs |
| `web/` | the browser app (see `docs/03-web-ui.md`) |
| `docs/03-web-ui.md` | web UI: pages, audio pipeline, project format, source map, testing |
| `test_image/` | hardware test images (`octave/` is confirmed working on the board) |

## Status

- The codec and the image format are fully reverse-engineered and verified byte for byte against WT VoiceChip.
- **Validated on real hardware (2026-10-01):** a 13-tone image built by this toolchain plays correctly on
  every address (three-line serial + DAC).
- The web UI is done and in use (`docs/03-web-ui.md`).
- Not done:
  - browser flashing (WebUSB to a CH341A; the current workflow is download + flashrom);
  - a few rarely used chip options, implemented from disassembly but not seen in any reference image (listed in
    `re/STATUS.md`).
