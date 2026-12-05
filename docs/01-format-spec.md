# WT588D flash image format (WT VoiceChip Beta 1.6)

Reverse-engineered from `WT_App.exe` and `MelodyConverter.dll`. A reference implementation lives in
`wt588/`. It reproduces WT_App's output byte-for-byte: run `python3 re/test_all.py` to check.
The `.bin` is written to the SPI flash at address 0, unchanged.

## 1. Image layout

| Offset | Size | Contents |
|---|---|---|
| `0x00000` | 0x130 | Header (§2) |
| `0x00130` | … | Address directory, addresses 0–125 (§3) |
| `0x10010` | … | Address directory, addresses 126–219 |
| `0x16F00` | 0x100 | First 256 bytes of `w70640_A3_Ext_Spi_Code.bin` (a file in the WT VoiceChip install directory): `1d 08 04 00 00 00 01 01 01 11 01 52 …`, then zeros |
| `0x17000` | 510×8 | Phrase pointer table (§4) |
| `0x17FF0` | … | 510 phrase records back to back (§5). Unused slots hold the 44-byte encoded `silence10ms.wav` |

Bytes in gaps that are never written are `0x00`.

## 2. Header

```
00: FF 08 <mode> FF <out> FF <busy> <pull> <key pairs: (trigger type, address) ...>
1C: first unused address + 1   (0xDD if all 220 addresses are used)
1E: flash size code            2/3/4/5/6 = 2/4/8/16/32 Mbit  (.winprojflash CFlashSize index 4..0)
```

These fields come from WT_App's **Options** dialog (resource 135, OnOK at `0x40c320`) through `COptions`.

| Byte | Option | Values |
|---|---|---|
| 2 | Control Mode | One Line `02`, Three Line `03`, MP3 `04` (hidden in the UI), 3×8 Matrix `08`, Parallel port `0B`, Key Mode `05`. Extended (hidden) writes an uninitialised byte, so it isn't supported. |
| 4 | Sound Output | `00` = DAC, `01` = PWM (`COptions[2]==1` means DAC) |
| 6 | Busy Mode | `00` = BUSY active LOW, `01` = High (`COptions[3]==1` means LOW) |
| 7 | Pull High Resistor | `01` = on |

The key pairs come from **Key Setup** (`CKey`, the trigger type) and **Equation Setup** (`CEquation`, the address played).
Trigger types:

| Value | Type |
|---|---|
| 0 | no function |
| 1 | edge retrigger |
| 2 | edge no retrigger |
| 3 | level hold loop |
| 4 | level loop |
| 5 | on/off |
| 6 | next unloop |
| 7 | prev unloop |
| 8 | next loop |
| 9 | prev loop |
| 10 | level unloop |
| 11 | pause |
| 12 | vol+ |
| 13 | vol− |
| 14 | stop |

Layout by mode:

| Mode | Key table |
|---|---|
| Key | keys 1–10 |
| Three Line | key 1, then keys 2–4 as `FF FF`, then keys 5–10 |
| One Line | keys 1–3, then key 4 as `FF FF`, then keys 5–10 |
| Parallel | key 1, then 9 × `FF FF` |
| MP3 | 6 × `FF FF`, then keys 8–10 |
| 3×8 Matrix | no pairs; instead the 24 key addresses at `0x10A` |

Values out of range (type > 14, address > 0xDC) are written as `FF`.

Not written to the image: "External Mode" (`COptions[0]`) and "BackGround Music" (hidden).

## 3. Address directory

For each address 0..219 in order, written sequentially from `0x130`. The write position jumps to `0x10010` at address 126.

- **Unused address:** 255 bytes of `FF`.
- **Used address:** a 256-byte block of items followed by `FF` fill. Phrase item: `44 <idx hi> <idx lo>`, where idx is the phrase slot. Silence item (derived from code, not yet seen in an image): `81 <seconds>` / `80 <n>`.

Because used blocks are one byte longer, every used address pushes the end of the region out by one byte.

## 4. Pointer table entry (8 bytes per slot)

```
<prescaler> <reload> <addr3 of record> 88 01 FF
addr3(a) = a & 0xFF, 0x80 | (a >> 8 & 0x7F), 0x80 + (a >> 15)       (a > 0x10000)
```

Rate → (prescaler, reload):

| Rate (Hz) | Prescaler | Reload |
|---|---|---|
| 4000 | 90 | FF |
| 6000 | 90 | AA |
| 8000 | 90 | 7F |
| 10000 | 50 | CC |
| 12000 | 50 | AA |
| 14000 | 50 | 91 |
| 16000 | 50 | 7F |
| 18000 | 10 | E3 |
| 20000 | 10 | CC |
| 22000 | 10 | B9 |

Any other rate uses `90 7F`, which plays at the wrong speed; `wt588` warns about this. The values imply a ~4.096 MHz timer.

Unused slots get `90 7F` plus a ghost address: end of the last phrase + 0x44·(j+1). WT_App assumes a 68-byte stub here, but the stub it actually writes is 44 bytes.

## 5. Phrase record (MDPCM)

```
"WMdM" | u16 sample_rate | blocks... | FF 00
```

**Input conversion.** Samples become 12-bit unsigned values. 16-bit samples: `x/16 + 0x800` with C truncation. 8-bit samples: `(b-128)*16 + 0x800`. Stereo: convert each channel to 12-bit, then take the truncating average. There is no resampling.

**Blocks.** All long blocks (65 samples) come first, then short blocks (17 samples). For N samples:
- If N ≤ 17: one short block, padded with `0x7FF`.
- Otherwise start with `a = N//65`, `r = N%65`. While `a > b` and the remainder `r%17` is nonzero, move one long block's worth into `r` (`a -= 1`, `r += 65`) and keep the (a, b) with the smallest remainder.
- If a remainder is left, add one short block. Samples past the end decay toward `0x800` in steps of ±16, then ±8.

**Encoding a block of n samples, with predictor `pred` (starts at `0x7FF`):**
1. `maxd` = the largest |first difference| over the block, starting from `pred`.
2. `k` = the first index with `maxd ≤ 123 + 124k` (else 15); `step = 8(k+1)`.
3. For each sample: `d = x - pred`, `q = (d ± step/2) / step` (truncating, sign of d), clamped to ±15; `pred += q·step`, pulled back into 0..0xFFF by whole steps.
4. After the first sample of the block, re-quantize `pred` to 9 bits: `((pred-0x800) >> 3 << 3) + 0x800`.

**Packing:**
- `u16 LE = (pred_after_first >> 3) << 7 | k << 3 | is_short << 1`
- then for the remaining n-1 codes, in groups of 8: one sign byte (bit i set = code i negative), then 4 bytes of 4-bit magnitudes, low nibble first.
- A long block is therefore 42 bytes and a short block 12 bytes.

**Decoding:** start each block at `pred = (hdr >> 7) << 3`, then `pred += ±mag · step` per code, clamped to 0..0xFFF.

**Build quirk.** MelodyConverter.dll reads an uninitialised dword in front of an empty event list. If that value is ≤ N-1, the phrase is instead encoded as an exact-fit prefix (`65a + 17·((N%65)//17)` samples) plus one 17-sample tail padded with `0x7FF`. The value depends on heap state: no effect in the Windows builds seen, 0x10008 in a standalone Wine process, ≤ 40 in one CrossOver session. `mdpcm.encode_pcm12(event_threshold=...)` reproduces any of these.

## 6. `.winproj` project file (MFC CArchive)

```
CKey      : 24 x i32 trigger types
CEquation : 24 x i32 key addresses
COptions  : 5 x i32 (external_mode, control_mode, dac, busy_low, pull_high), CString, i32
u32 phrase_count, phrase_count x item
220 x (u32 count, count x item)          address assignments
u32 0
item = u32 kind(1 = phrase), CString path, CString name, u32 rate, bits, ?, duration_ms, wav_bytes
```

WT_App keeps a copy of each imported WAV in `<project>.winproj.sound/`. `<project>.winprojflash`
holds `CFlashSize` with one u32: the flash combo index (0 = 32 Mbit … 4 = 2 Mbit).
