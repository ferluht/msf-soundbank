"""WT588D flash image (.winproj.bin) builder, byte-exact with WT_App.exe's "Compile (Save BIN)".

Reverse-engineered from WT_App.exe (WT588D VoiceChip Beta 1.6), compile handler fcn.00417310:

  0x00000  header: FF 08 <mode> FF <pwm> FF <busy_high> <pull_high> <key pairs>   (0x417543..)
  0x0001C  first unused address + 1 (0xDD if all 220 used)                          (0x41797e)
  0x0001E  flash size code: 2/3/4/5/6 = 2/4/8/16/32 Mbit                            (0x4179e9)
  0x0010A  mode 3 only: 24 key addresses                                            (0x417933)
  0x00130  address directory, addresses 0..125; 0x10010: addresses 126..219         (0x417a4b)
           used address: 256 bytes = items ("44 00 <phrase>" / silence) + FF fill
           unused address: 255 x FF  (so used addresses shift the end of the region)
  0x16F00  first 256 bytes of w70640_A3_Ext_Spi_Code.bin (ships with WT VoiceChip)  (0x418e25)
  0x17000  510 x 8-byte phrase pointer entries                                      (0x418a79)
  0x17FF0  510 phrase records; unused slots hold the encoded 10 ms silence stub
Gaps that are never written read back as 0x00 (file extended by seeking past EOF).
"""
import struct
import warnings

N_SLOTS = 510
N_ADDR = 220
HEADER_END = 0x130
DIR_SPLIT_ADDR, DIR_SPLIT_POS = 126, 0x10010
CFG_BLOCK = 0x16F00
PTR_TABLE = 0x17000
REC_BASE = 0x17FF0
EMPTY_STRIDE = 0x44   # WT_App's assumed stub size in pointer bookkeeping (real stub is 44 bytes)

# 0x16F00..0x16FFF: WT_App reads the first 256 bytes of <install dir>/w70640_A3_Ext_Spi_Code.bin
CFG_BLOCK_DATA = bytes.fromhex(
    '1d0804000000010101110152016301740185019601a701b80139014adc') + bytes(0x100 - 29)

# silence10ms.wav (41 samples @ 8 kHz) as encoded by MelodyConverter.dll: canonical path, and the
# variant produced when the DLL's uninitialised "end event" fires (see mdpcm.encode_pcm12)
STUB_SILENCE = bytes.fromhex(
    '574d644d401f827f00010000000000000000028000000000000000000000028040000000010000000000ff00')
STUB_SILENCE_EVENT = bytes.fromhex(
    '574d644d401f827f00010000000000000000028000000000000000000000028000000000000000000000ff00')

# WT_App.exe 0x418c80..: sample rate -> (prescaler byte, timer reload byte)
RATE_CODE = {
    4000: (0x90, 0xFF), 6000: (0x90, 0xAA), 8000: (0x90, 0x7F),
    10000: (0x50, 0xCC), 12000: (0x50, 0xAA), 14000: (0x50, 0x91), 16000: (0x50, 0x7F),
    18000: (0x10, 0xE3), 20000: (0x10, 0xCC), 22000: (0x10, 0xB9),
}
DEFAULT_RATE_CODE = (0x90, 0x7F)

# Options dialog (WT_App dialog 135, OnOK @0x40c320) -> COptions -> header.
# Control mode index as stored in COptions[1] / doc+0x1d0, and header byte 2 (switch @0x417576).
MODES = {
    'one_line': 0,     # "One Line Mode"           (serial, one data line)
    'three_line': 1,   # "Three Line Mode"         (serial: CS/CLK/DATA)
    'mp3': 2,          # "MP3 Mode"                (hidden in the UI)
    'matrix': 3,       # "3 x 8 Matrix Mode"       (24 keys; addresses written at 0x10A)
    'parallel': 4,     # "Parallel port mode"
    'extended': 5,     # "Extended Mode"           (hidden; header byte 2 is uninitialised -> unsupported)
    'key': 6,          # "Key Mode"
}
MODE_BYTE = {0: 0x02, 1: 0x03, 2: 0x04, 3: 0x08, 4: 0x0B, 6: 0x05}

# CKey trigger types (WT_App 0x41f287 string table, "Key Setup" dialog)
TRIGGER_TYPES = ['no function', 'edge retrigger', 'edge no retrigger', 'level hold loop',
                 'level loop', 'on/off', 'next unloop', 'prev unloop', 'next loop', 'prev loop',
                 'level unloop', 'pause', 'vol+', 'vol-', 'stop']

# "Flash :" combo (main window) / .winprojflash CFlashSize index -> Mbit; header 0x1E = 6 - index
FLASH_MBIT = [32, 16, 8, 4, 2]


class Options:
    """Project options (COptions + CKey + CEquation + CFlashSize).

    mode       : control mode, a MODES name or index
    dac        : sound output, True = DAC, False = PWM          (COptions[2] == 1 means DAC)
    busy_low   : BUSY pin active level LOW (True) / High (False) (COptions[3] == 1 means LOW)
    pull_high  : "Pull High Resistor" checkbox                  (COptions[4])
    key_types  : 24 CKey trigger types (indices into TRIGGER_TYPES)
    key_addrs  : 24 CEquation addresses played by keys 1..24
    flash_mbit : target flash size (32/16/8/4/2)
    """

    def __init__(self, mode='key', dac=False, busy_low=True, pull_high=True, key_types=None,
                 key_addrs=None, flash_mbit=32):
        self.mode = MODES[mode] if isinstance(mode, str) else mode
        if self.mode not in MODE_BYTE:
            raise ValueError('control mode %r is not supported (hidden "Extended" mode)' % mode)
        self.dac, self.busy_low, self.pull_high = dac, busy_low, pull_high
        self.key_types = key_types if key_types is not None else [1] * 24
        self.key_addrs = key_addrs if key_addrs is not None else list(range(24))
        if flash_mbit not in FLASH_MBIT:
            raise ValueError('flash size must be one of %s Mbit' % FLASH_MBIT)
        self.flash_mbit = flash_mbit

    @classmethod
    def from_coptions(cls, coptions, key_types, key_addrs, flash_index=0):
        return cls(mode=coptions[1], dac=coptions[2] == 1, busy_low=coptions[3] == 1,
                   pull_high=bool(coptions[4]), key_types=key_types, key_addrs=key_addrs,
                   flash_mbit=FLASH_MBIT[flash_index])

    @property
    def flash_bytes(self):
        return self.flash_mbit * 1024 * 1024 // 8


# Settings found in the reference images:
#   CrossOver-built projects (projt/*): Key Mode, PWM, busy LOW, pull-high, 32 Mbit
#   older Windows builds (12_samples, empty, ...): Three Line Mode, DAC, busy LOW, pull-high, 32 Mbit
#   (the Windows builds are the ones already confirmed playing on real hardware)
OPTIONS_CROSSOVER = Options()
OPTIONS_WINDOWS_OLD = Options(mode='three_line', dac=True)


def _kt(t):
    return t if 0 <= t <= 14 else 0xFF


def _ka(a):
    return a if 0 <= a <= 0xDC else 0xFF


def header(opts, used_addrs):
    h = bytearray(HEADER_END)
    h[0:3] = bytes([0xFF, 0x08, MODE_BYTE[opts.mode]])
    h[3:8] = bytes([0xFF, 0 if opts.dac else 1, 0xFF, 0 if opts.busy_low else 1,
                    1 if opts.pull_high else 0])
    pos = 8
    t, a = opts.key_types, opts.key_addrs
    pairs = []
    if opts.mode == 0:
        pairs = [(0xFF, 0xFF) if i == 3 else (_kt(t[i]), _ka(a[i])) for i in range(10)]
    elif opts.mode == 1:
        pairs = [(0xFF, 0xFF) if i in (1, 2, 3) else (_kt(t[i]), _ka(a[i])) for i in range(10)]
    elif opts.mode == 2:
        pairs = [(0xFF, 0xFF)] * 6 + [(_kt(t[i]), _ka(a[i])) for i in range(7, 10)]
    elif opts.mode == 4:
        pairs = [(_kt(t[0]), _ka(a[0]))] + [(0xFF, 0xFF)] * 9
    elif opts.mode == 6:
        pairs = [(_kt(t[i]), _ka(a[i])) for i in range(10)]
    for p in pairs:
        h[pos:pos + 2] = bytes(p)
        pos += 2
    if opts.mode == 3:
        h[0x10A:0x10A + 24] = bytes(_ka(x) for x in a[:24])
    first_unused = next((i for i in range(N_ADDR) if i not in used_addrs), None)
    h[0x1C] = 0xDD if first_unused is None else _ka(first_unused + 1)
    h[0x1E] = 6 - FLASH_MBIT.index(opts.flash_mbit)
    return bytes(h)


def address_block(items):
    """items: list of ('phrase', index) or ('silence', ms)."""
    out = bytearray()
    for kind, v in items:
        if kind == 'phrase':
            out += bytes([0x44, (v >> 8) & 0xFF, v & 0xFF])
        else:  # silence, WT_App 0x417de8 (not covered by test images yet)
            ms = v
            while ms > 0:
                if ms >= 1000:
                    out += bytes([0x81, ms // 1000])
                    ms -= (ms // 1000) * 1000
                elif ms >= 250:
                    out += bytes([0x80, ms // 250])
                    ms -= (ms // 250) * 250
                else:
                    out += bytes([0x80, ms])
                    break
    assert len(out) <= 0x100, 'too many items for one address'
    return bytes(out) + b'\xff' * (0x100 - len(out))


def addr3(a):
    """3-byte flash address as written by WT_App (0x418929..)."""
    if a > 0x10000:
        return bytes([a & 0xFF, 0x80 | ((a >> 8) & 0x7F), 0x80 + (a >> 15)])
    return bytes([a & 0xFF, (a >> 8) & 0xFF, 0x81])


def pointer_table(records):
    addrs = [REC_BASE]
    for r in records:
        addrs.append(addrs[-1] + len(r))
    a = addrs[len(records)]
    addrs = addrs[:len(records)]
    while len(addrs) < N_SLOTS:
        a += EMPTY_STRIDE
        addrs.append(a)
    out = bytearray()
    for i in range(N_SLOTS):
        if i < len(records):
            rate = struct.unpack_from('<H', records[i], 4)[0]
            if rate not in RATE_CODE:
                warnings.warn('phrase %d: %d Hz has no chip timer setting; WT_App would write the '
                              '8 kHz code and it will play at the wrong speed. Use 4000-22000 Hz in '
                              '2 kHz steps.' % (i, rate))
            code = RATE_CODE.get(rate, DEFAULT_RATE_CODE)
        else:
            code = DEFAULT_RATE_CODE
        out += bytes(code) + addr3(addrs[i]) + b'\x88\x01\xff'
    return bytes(out)


def build(records, addresses, opts=OPTIONS_CROSSOVER, stub=None):
    """records: encoded phrase records (import order).
    addresses: {address: [items]} where an item is a phrase index or ('silence', ms).
    stub: encoded silence10ms.wav record for unused slots (defaults to the canonical one)."""
    if stub is None:
        stub = STUB_SILENCE
    assert len(records) <= N_SLOTS
    img = bytearray(header(opts, set(addresses)))
    pos = HEADER_END
    buf = {}
    for a in range(N_ADDR):
        if a == DIR_SPLIT_ADDR:
            pos = DIR_SPLIT_POS
        items = addresses.get(a)
        if items:
            norm = [('phrase', x) if isinstance(x, int) else x for x in items]
            blk = address_block(norm)
        else:
            blk = b'\xff' * 0xFF
        buf[pos] = blk
        pos += len(blk)
    for p, blk in buf.items():
        if len(img) < p:
            img += bytes(p - len(img))
        img[p:p + len(blk)] = blk
    for p, blk in ((CFG_BLOCK, CFG_BLOCK_DATA), (PTR_TABLE, pointer_table(records))):
        if len(img) < p:
            img += bytes(p - len(img))
        img[p:p + len(blk)] = blk
    img = img[:REC_BASE] + bytes(max(0, REC_BASE - len(img)))
    for r in records:
        img += r
    img += stub * (N_SLOTS - len(records))
    if len(img) > opts.flash_bytes:
        raise ValueError('image is %d bytes, larger than the %d Mbit flash' % (len(img), opts.flash_mbit))
    return bytes(img)
