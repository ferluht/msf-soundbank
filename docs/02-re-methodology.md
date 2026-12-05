# Reverse-engineering methodology and reference

This document covers how the WT588D build pipeline was reversed in rounds 13–14 (2026-10-01): the
environment, the binaries' function map, the tools in `re/`, and the pitfalls that cost earlier rounds
time. The format itself is in `01-format-spec.md`.

## 1. Environment (Ubuntu 24.04 x86_64)

Native x86 Wine is the key ingredient. On the earlier M4 Mac (CrossOver, Rosetta-style translation) `winedbg`
attach and `+relay` didn't work, and the project stalled in a custom Unicorn emulator.

```sh
sudo dpkg --add-architecture i386 && sudo apt-get update
sudo apt-get install wine wine32:i386 wine64 xvfb xdotool radare2 mingw-w64 gdb \
     linux-tools-$(uname -r) openjdk-21-jdk-headless
WINEPREFIX=~/.wine-wt588 WINEARCH=win32 wineboot -i      # 32-bit prefix used by all scripts
sudo sysctl kernel.perf_event_paranoid=-1                 # only for perf profiling (resets on reboot)
```

Harnesses are built with `i686-w64-mingw32-gcc -O1 -static -o x.exe x.c`. Ghidra wasn't needed in
the end: radare2 5.5 plus objdump was enough. r2 recovers MSVC RTTI names (`method.C_Class.virtual_N`) after `aaa`.

## 2. The oracle: calling the real encoder natively

`re/native/rbf_harness.c` calls `MelodyConverter.dll!ConvertWAVToMDM(wav, wav+".rbf", wav+".rbf")`. The
signature (3 × `char*`, the 2nd and 3rd identical) was read from WT_App's call site at `0x41a542`.

The earlier rounds' "quality = 15" was a misread `std::string` SSO-capacity initialiser
(`mov [esp+0x98], 0xf`), and their "quality used as a filename" crash was simply an integer passed where a path
belongs. The output is `<wav>.rbf` (the encoded record) plus `<wav>.rbf.h` (the same bytes as a C array).
WT_App splices the `.rbf` into the image and deletes it, which is why file-watching for `.mdm` never found
anything.

`re/native/encode.sh file.wav` wraps the harness. It takes about 0.5 s per file.

## 3. Finding the code: profiling, then call counting

1. **perf** on one harness run (`perf record -F 20000 -- wine rbf_harness.exe x.wav`, then
   `perf report --sort dso,sym`): all codec time was in MelodyConverter.dll; CSnd.dll and WLPCCodecDll.dll
   were idle. perf reports RVAs for PE images, and the image base is `0x10000000`. Hot spots were mapped to functions with
   the `afl` list from r2.
2. **gdb call counting** (`re/gdb/count_hits.py`): a non-stopping breakpoint on every codec/MDM-file method from the RTTI
   list (`re/gdb/codec_methods_bp.txt`). For a 1600-sample WAV, `C_MDPCMEncDec::vt12` ran 32 times, once per
   block, which identified the block encoder.
3. **State dumps** at function entry and exit (`dump_encoder_state.py`, `dump_block_codes.py`) gave the step
   table, clamp range, the 12-bit input array, and the per-block code bytes. With the codes in hand, the bit packing was solved by
   eye against the `.rbf`.
4. **Differential testing**: the Python reimplementation vs the oracle over adversarial inputs (`re/test_all.py --oracle`).

### Attaching gdb to a Wine process

`re/gdb/run_traced.sh <wav> <script.py>` does the whole dance:
- run `rbf_harness_dbg.exe`, which LoadLibrary's the DLL, prints `READY`, then polls for a file named `go`;
- find the process with `pgrep`;
- run `sudo gdb -p PID -batch -ex 'source script.py' -ex continue`, then create `go`.

`sudo` is needed because Ubuntu's `ptrace_scope=1` blocks attaching to non-children. The DLL loads at its preferred base `0x10000000`, so
addresses from r2 work directly. Breakpoint classes return `False` from `stop()` so the target never pauses.
Results go to `$WT588_OUT`.

| Script | Purpose |
|---|---|
| `count_hits.py` | hit count and first-hit order per method |
| `callers.py` | return addresses (who calls what) |
| `dump_encoder_state.py` | encoder object, step table, PCM input, per-call args |
| `dump_block_codes.py` | code bytes emitted per block, plus C_MdmFile packer calls |
| `split_args.py` | block-split arguments |
| `segments.py` | segment-driver calls |
| `event_garbage.py` | the uninitialised value behind the build quirk |

`re/asmrange.py file.asm lo hi` prints an address range from an `objdump -d -M intel` listing.

## 4. Function map

### MelodyConverter.dll (base 0x10000000)

| Address | Function |
|---|---|
| `0x100013a0` | `ConvertWAVToMDM` (export, stdcall, 3 × char*) |
| `0x1004ef47` | DllMain (CRT entry) |
| `0x1003a5e0` | `C_MdmFile::vt120` (called once per conversion; role not traced) |
| `0x10039ef0` | `C_MdmFile::vt128` → `fcn.10039f60`, the segment loop (event iteration, build quirk) |
| `0x10027500` | `C_MdmFile::vt132`: next event from the event list (reads `list[-1]` when the list is empty) |
| `0x10039700` | `C_MdmFile::vt164`: encode one segment (calls the split and block loop, repacks headers) |
| `0x10039ad0` | `C_MdmFile::vt168`: event/silence record writer (types 3/4 via vt152) |
| `0x1003c6b0` | buffer-size helper; calls vt8 |
| `0x1003c6f0` | block loop: all long blocks, then all short blocks |
| `0x1003cb90` | `C_MDPCMEncDec::vt8`: long/short block split |
| `0x1003cc80` | `C_MDPCMEncDec::vt12`: block encoder |
| `0x1003c980` | `C_MDPCMEncDec::vt4`: decoder |
| `0x1003c630` | `C_MDPCMEncDec` constructor (16 steps, clamp ±15, table at `0x1009f988`) |

Other codec classes exist for other WT chip families: `C_ADPCMEncDec*`, `C_EnhancedADPCM*`,
`C_MSADPCM`, `C_DVIADPCM`, `C_Mdm6BitFile`, `C_Clp*File`, and `C_WlpcFile` (the LPC codec in
WLPCCodecDll.dll). WT588D's MDM path does not use them.

### WT_App.exe (base 0x400000)

| Address | Function |
|---|---|
| `0x417310` | "Compile (Save BIN)" handler (menu id `0x800c`, found via the MFC message map) |
| `0x417543`–`0x417a46` | header: mode switch (jump tables `0x419158`, `0x419174`), options, 0x1C, 0x1E |
| `0x417a4b`–`0x417f24` | address directory (255/256-byte blocks, jump to 0x10010 at address 126) |
| `0x418745`–`0x418a77` | 3-byte address chain (phrases, then ghost +0x44 slots) |
| `0x418a79`–`0x418e05` | pointer table, rate → (prescaler, reload) switch at `0x418c80` |
| `0x418e3a` | 0x16F00 config block (from doc+0x2c4) |
| `0x41a1d0` | LoadLibrary("MelodyConverter.dll") + `ConvertWAVToMDM(wav, wav.rbf, wav.rbf)` |
| `0x41a710`, `0x41d6e0` | identity value mappers (trigger type 0–14, address 0–0xDC) |
| `0x40b590` | `COptions::Serialize` (vtable `0x46a200`, CRuntimeClass `0x47abc4`) |
| `0x40bfd0` / `0x40c320` | Options dialog (resource 135): DoDataExchange / OnOK (radio buttons → control mode 0..6, DAC, busy, pull-high) |
| `0x40c550` | copies the dialog result into the struct stored at doc+0x1cc..0x1e0 |
| `0x41f287` | trigger-type name table (CKey values 0..14) |
| `0x4191b0` | flash-size check: "Flash :" combo index → 32/16/8/4/2 Mbit |
| `0x418e25` | reads 256 bytes from `w70640_A3_Ext_Spi_Code.bin` (path at doc+0x2c4) → image 0x16F00 |
| `0x416331` | document load: copies COptions fields into doc+0x1cc..0x1dc |

## 5. Pitfalls and lessons

- **Earlier codec theories were wrong.** Rounds 1–12 treated the stream as an LPC/MELP vocoder with
  40/56-bit frames and fields f1–f6/g1–g4. In reality it is block DPCM: 2-byte headers, sign bytes, and nibble
  magnitudes. The "frames" were artefacts of the 5-byte sign+nibble groups. `WLPCCodecDll.dll!Encode` is a
  different chip's codec and never matched production output, for that reason.
- **Software preview isn't a decode.** WT_App's preview plays the cached source WAV (round-5 correction).
- **Same input, different builds.** The DLL reads uninitialised heap memory (spec §5), so the same WAV can
  encode differently between runs and environments. Compare against reference images with
  `event_threshold` ∈ {None, 0x10008, 0}.
- **Test-phrase files are hand-made.** `samples/test_phrase*_01H*.bin` were patched by earlier rounds for
  hardware experiments; they aren't genuine compiler output.
- **One build is truncated.** `projt/t21.winproj/t21.winproj.bin` is short (0x15DB2 bytes, no records), probably an aborted compile. The real chirp image is
  `samples/chirp_probe.winproj.bin`.
- **The emulator is obsolete.** `re/pe_emu.py` (Unicorn PE emulator) and the `mdm_try*.py`/`encode_*.py`
  scripts are no longer needed; they are kept for history.

## 6. Mapping of test projects to reference images

| Project (`projt/`) | Reference image | Build threshold |
|---|---|---|
| t11 (10-phrase codec probe) | `samples/codec_probe.winproj.bin` | 0x10008 |
| t12 (stride A→B) | `samples/stride_AB.winproj.bin` | 0x10008 |
| t13 (stride B→A) | `projt/t13.winproj/t13.winproj.bin` | 0x10008 |
| t14 (2 phrases on one address) | `samples/combo_address.winproj.bin` | 0x10008 |
| t21 (chirps) | `samples/chirp_probe.winproj.bin` | 0 |
| t3 (len_short; WAV in `samples/len_test`) | `samples/len_short.winproj.bin` | 0x10008 |
| t4 (len_long) | `samples/len_long.winproj.bin` | 0x10008 |
| t31 (05.wav, no address) | `projt/t31.winproj/t31.winproj.bin` | 0x10008 |
| — (Windows build, WAVs in `samples/12_samples`) | `samples/12_samples.winproj.bin` | none (canonical) |

The threshold only makes a difference for phrases longer than 65,545 samples (t31) or for the 41-sample
silence stub (t21). The rest are identical under either canonical or 0x10008.

## 7. Decoding UI options (round 15)

The dialog templates were parsed directly with `pefile` (DLGTEMPLATEEX) to get control IDs and labels. Each
`DDX_Control` member at offset X has its HWND at X+0x20, and OnOK queries those HWNDs with
`BM_GETCHECK` (0xF0). That ties each radio button to the value it stores. Combo-box strings that are added at runtime
were found by cross-referencing their `.rdata` addresses with the code that pushes them, which gives the index order.
