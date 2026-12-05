# WT588D Open Flashing Project — Findings & Plan

Goal: replace the Windows XP-only proprietary "WT VoiceChip" programmer software and its
dedicated USB programmer hardware with an open toolchain (Python library + generic SPI
programmer, ideally with a web-based flashing UI) for loading audio samples onto WT588D
sound chips.

## Status (2026-10-01): format and codec fully reversed — open-source compiler works

The full WAV -> flash image build is reverse-engineered and reimplemented in pure Python (`wt588/`),
byte-identical to WT VoiceChip's own output for every project in the repo (`python3 re/test_all.py`).
The codec turned out to be a simple block-adaptive DPCM ("MDPCM"), not an LPC vocoder. Spec:
`docs/01-format-spec.md`; resume point: `re/STATUS.md`. Remaining: flash a generated image to real
hardware, and the web/SPI-flasher phases of the plan below.

## 1. Hardware findings

The WT588D does **not** have a proprietary storage/programming interface. Audio samples are
stored on an ordinary external **SPI NOR flash chip** (Winbond-style), wired to the WT588D
via standard CLK / DO (MISO) / DI (MOSI) / CS / RESET lines.

This means the "expensive obsolete programmer" is just a generic SPI flash programmer in
disguise — no proprietary protocol to reverse-engineer on the hardware side. Confirmed by:

- **[DDiexd3267/wt588d_STANDALONE_noprogrammer](https://github.com/DDiexd3267/wt588d_STANDALONE_noprogrammer)**
  — documents wiring the flash chip's SPI pins directly to a CH341A (or any SPI-capable MCU)
  and flashing a `.bin` with standard tools (ASProgrammer, flashrom-style utilities). No
  custom protocol involved. References the WT55U02 datasheet for the SPI flash pinout.

**Conclusion:** the hardware problem is already solved by the community. A ~$3 CH341A clone,
or an Arduino running a thin SPI-passthrough sketch, can replace the original programmer
today. The only remaining hardware work is wiring/adapter details for whichever WT588D
module variant we target, and (for the web-UI goal) a small SPI-bridge firmware that speaks
WebSerial/WebUSB.

## 2. Software findings — the actual gap

**Nobody has published an open implementation of the `.bin` compiler** — i.e. how the
"WT VoiceChip" Windows tool turns a folder of WAV files into the flash image the WT588D
expects (header / sample offset table + compressed audio payload, and whatever audio codec
Waytronic uses — likely a proprietary or standard ADPCM variant).

Existing GitHub projects only cover *triggering playback* of an already-programmed chip
(one-wire / three-wire control modes), not generating the flash contents:

| Repo | What it actually does |
|---|---|
| [ACDCLabs/WT588D](https://github.com/ACDCLabs/WT588D) | Arduino library to trigger playback (three-line serial mode). Includes `FlashReader`/`FlashLoader` sketches but these move raw bytes, not compile a format from WAVs. |
| [tfk/WT588D](https://github.com/tfk/WT588D) | Same idea, one-line mode, tested on WT588D-U-32M. |
| [rydepier/WT588D-U32M-audio-record-replay-board](https://github.com/rydepier/WT588D-U32M-audio-record-replay-board) | Usage examples (KEY mode), no format/protocol RE. |
| [rydepier/Arduino-talking-clock-with-WT588D---U-32M](https://github.com/rydepier/Arduino-talking-clock-with-WT588D---U-32M) | Application example built on the above library. |
| [jcard0na/arduino-audio-loader-WT588D](https://github.com/jcard0na/arduino-audio-loader-WT588D) | Attempted Arduino-based flash loader; author notes it never fully worked — likely a format mismatch, consistent with the format being undocumented. |
| [DDiexd3267/wt588d_STANDALONE_noprogrammer](https://github.com/DDiexd3267/wt588d_STANDALONE_noprogrammer) | Solves the hardware side (see above); still relies on the proprietary Windows tool to produce the `.bin`. |
| bodtx/BuzzBox, NorbertD/WT588D, chowki/WT588D-20TSSOP, young-nights/verify-wt588d-demo, amodenov/test_former_wt588D | Smaller/unrelated projects (control wiring, Eagle library, demo/test boards) — no format RE. |

No project encodes WAV → WT588D flash image, or documents the header/table/codec structure.
**This is the missing piece and the core value of this project.**

## 3. Reference documents (not yet reviewed in depth)

- Elechouse "WT588D-U Voice Module" instructions (PDF)
- Elechouse "WT588D CHIP & MODULE" detailed info (PDF)
- Elechouse "WT588D software user manual" (PDF)
- WT55U02 Online Application Manual (referenced by DDiexd3267's repo for SPI flash pinout)

These may describe playback/control modes but are not confirmed to document the flash
binary layout — that will need to come from direct hex analysis (see Plan, Phase 1).

## 4. Plan

1. **Reverse-engineer the flash `.bin` format** (current phase)
   - Generate controlled test cases from the original WT VoiceChip software: minimal
     single-sample projects varying one variable at a time (sample length, sample count,
     playback mode), export the compiled `.bin` for each.
   - Hex-diff the outputs to isolate the header / offset-table structure from the audio
     payload region.
   - Identify the audio codec (raw PCM vs ADPCM vs proprietary compression) by comparing
     payload size/content against the source WAV.
2. **Python encoder library** (`wt588d-tools`) — build a correct flash image from a folder
   of WAV files, replicating the format learned in Phase 1.
3. **SPI flasher backend** — drive a CH341A (via `pyusb`/existing `ch341prog`-style
   libraries) or an Arduino SPI-passthrough sketch from Python to write the generated image,
   no proprietary programmer or Windows required.
4. **Web UI** — WebSerial/WebUSB page (Chrome) talking to the Arduino/CH341A bridge directly
   from the browser: drag in WAV files, hit flash, done. No install needed beyond the bridge
   firmware.

## 5. Open items / inputs needed from user

- [ ] Existing `.bin` file(s) from a working device, for initial hex analysis (`samples/`)
- [ ] A small set of controlled test `.bin` exports from the original software (see Phase 1
      bullet above) — highest-value next input, since it lets us isolate structure cleanly
      instead of reverse-engineering from an unknown "real" file alone
- [ ] Which WT588D module/variant is the actual target (affects flash size, pinout, and
      possibly format version)
