"""Clean-room reimplementation of WT588D's "MDM" audio codec (MelodyConverter.dll C_MDPCMEncDec).

Reverse-engineered from MelodyConverter.dll (WT588D VoiceChip Beta 1.6):
  ConvertWAVToMDM -> C_MdmFile::vt164 -> fcn.1003c6f0 (block loop)
  C_MDPCMEncDec::vt8  @0x1003cb90  block split (long/short)
  C_MDPCMEncDec::vt12 @0x1003cc80  block encoder
  C_MDPCMEncDec::vt4  @0x1003c980  decoder

Format of an encoded phrase (".rbf" / a "WMdM" record in the flash image):
  "WMdM" | u16 sample_rate | blocks... | 0xFF 0x00
Each block:
  u16 LE header = (s9 << 7) | (k << 3) | (is_short << 1)
     s9: first reconstructed sample of the block, quantized to 9 bits (12-bit value >> 3)
     k : step index into STEP_TABLE (4 bits)
  then ceil((n-1)/8) groups of 5 bytes for the remaining n-1 samples:
     1 sign byte (bit i set => code i negative), 4 bytes of 4-bit magnitudes, low nibble first.
Long blocks hold 65 samples (42 bytes), short blocks 17 samples (12 bytes).
"""
import struct
import wave

LONG, SHORT = 65, 17
QMAX, QMIN = 15, -15
FIRST_BITS = 9
# (max |first difference| threshold, step) -- table at MelodyConverter.dll 0x1009f988
STEP_TABLE = [(123 + 124 * k, 8 * (k + 1)) for k in range(16)]


def _cdiv(a, b):
    """C-style integer division (truncate toward zero)."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q


def _s16(v):
    v &= 0xFFFF
    return v - 0x10000 if v & 0x8000 else v


def split_blocks(n):
    """C_MDPCMEncDec::vt8: returns (n_long, n_short, pad)."""
    if n <= SHORT:
        return 0, 1, SHORT - n
    a, r = divmod(n, LONG)
    b, rem = divmod(r, SHORT)
    best = (a, b, rem)
    while a > 0 and best[2] > 0 and a > b:
        r += LONG
        a -= 1
        b, rem = divmod(r, SHORT)
        if rem < best[2]:
            best = (a, b, rem)
    a, b, rem = best
    if rem:
        b += 1
    return a, b, a * LONG + b * SHORT - n


def _decay(v, mode):
    """Value used for samples past the end of input (padding)."""
    if mode == 0:
        if v > 0x807:
            return v - 16
        if v < 0x7F0:
            return v + 16
        if v > 0x7FF:
            return v - 8
        if v < 0x7F8:
            return v + 8
        return v
    if mode == 1:
        if v > 16:
            return v - 16
        if v > 7:
            return v - 8
    return v


class Encoder:
    def __init__(self, pred=0x7FF, mode=0):
        self.pred = pred
        self.mode = mode

    def encode_block(self, pcm, start, n):
        """C_MDPCMEncDec::vt12. Returns (k, codes[n])."""
        total = len(pcm)
        # pass 1: largest first difference in the block
        prev, maxd = self.pred, 0
        for i in range(n):
            if start + i < total:
                cur = pcm[start + i]
            else:
                cur = _decay(prev, self.mode)
            d = abs(_s16(cur - prev))
            maxd = max(maxd, d)
            prev = cur
        k = len(STEP_TABLE) - 1
        for i, (thr, _) in enumerate(STEP_TABLE):
            if maxd <= thr:
                k = i
                break
        step = STEP_TABLE[k][1]
        # pass 2: quantize
        pred, codes = self.pred, []
        for i in range(n):
            if start + i < total:
                d = _s16(pcm[start + i] - pred)
            else:
                d = _s16(_decay(pred, self.mode) - pred)
            if d > 0:
                q = _cdiv(d + _cdiv(step, 2), step)
            else:
                q = _cdiv(d - _cdiv(step, 2), step)
            q = max(QMIN, min(QMAX, q))
            pred += q * step
            while pred > 0xFFF:
                pred -= step
                q -= 1
            while pred < 0:
                pred += step
                q += 1
            if i == 0 and FIRST_BITS < 12:
                sh = 12 - FIRST_BITS
                pred = ((_s16(pred - 0x800) >> sh) << sh) + 0x800
            codes.append(q)
            if i == 0:
                first = pred
        self.pred = pred
        return k, first, codes


def pack_block(k, first, codes, is_short):
    out = bytearray(struct.pack('<H', ((first >> 3) << 7) | (k << 3) | (int(is_short) << 1)))
    rest = codes[1:]
    for g in range(0, len(rest), 8):
        grp = rest[g:g + 8]
        mags = [abs(c) for c in grp] + [0] * (8 - len(grp))
        out.append(sum(1 << i for i, c in enumerate(grp) if c < 0))
        out += bytes(mags[j] | (mags[j + 1] << 4) for j in range(0, 8, 2))
    return bytes(out)


def pcm16_to_12(samples):
    return [_cdiv(s, 16) + 0x800 for s in samples]


def wav_to_pcm12(path):
    """Read a PCM WAV the way MelodyConverter.dll does: each channel -> signed 12-bit
    (16-bit: x/16 truncating; 8-bit: (b-128)*16), stereo averaged with C truncation, +0x800.
    The sample rate is stored in the record header as-is (no resampling)."""
    w = wave.open(path, 'rb')
    ch, width, n = w.getnchannels(), w.getsampwidth(), w.getnframes()
    raw = w.readframes(n)
    if width == 2:
        vals = [_cdiv(v, 16) for v in struct.unpack('<%dh' % (n * ch), raw)]
    elif width == 1:
        vals = [(b - 128) * 16 for b in raw]
    else:
        raise ValueError('unsupported sample width %d' % width)
    if ch == 1:
        mono = vals
    elif ch == 2:
        mono = [_cdiv(a + b, 2) for a, b in zip(vals[0::2], vals[1::2])]
    else:
        raise ValueError('unsupported channel count %d' % ch)
    return [v + 0x800 for v in mono], w.getframerate()


def _encode_segment(enc, pcm, out):
    n_long, n_short, _pad = split_blocks(len(pcm))
    pos = 0
    for n, cnt, short in ((LONG, n_long, False), (SHORT, n_short, True)):
        for _ in range(cnt):
            k, first, codes = enc.encode_block(pcm, pos, n)
            out += pack_block(k, first, codes, short)
            pos += n


# MelodyConverter.dll's segment loop (fcn.10039f60 -> C_MdmFile::vt132) reads an uninitialised
# dword in front of an empty event list and treats it as an "end event" if it is <= N-1. When that
# happens the phrase is split: an exact-fit prefix, then the tail padded with 0x7FF into one short
# block (instead of one segment with decay padding). The garbage value depends on the heap state:
# large (no event) in the Windows builds seen so far, 0x10008 in a standalone Wine process, and
# <= 40 inside one CrossOver WT_App session. event_threshold=None means "never" (canonical).
WINE_GARBAGE = 0x10008


def encode_pcm12(pcm, rate, wine_quirk=False, event_threshold=None):
    enc = Encoder()
    out = bytearray(b'WMdM' + struct.pack('<H', rate))
    n = len(pcm)
    if wine_quirk:
        event_threshold = WINE_GARBAGE
    if event_threshold is not None and n - 1 >= event_threshold:
        fit = (n // LONG) * LONG + ((n % LONG) // SHORT) * SHORT
        _encode_segment(enc, pcm[:fit], out)
        tail = pcm[fit:]  # may be empty: the DLL still emits one padded short block
        _encode_segment(enc, tail + [0x7FF] * (SHORT - len(tail)), out)
    elif n < SHORT:  # nothing fits a whole block: tail path, padded with 0x7FF (not decay)
        _encode_segment(enc, pcm + [0x7FF] * (SHORT - n), out)
    else:
        _encode_segment(enc, pcm, out)
    out += b'\xff\x00'
    return bytes(out)


def encode_wav(path, wine_quirk=False, event_threshold=None):
    pcm, rate = wav_to_pcm12(path)
    return encode_pcm12(pcm, rate, wine_quirk, event_threshold)


def decode(rec):
    """Decode a WMdM record back to 12-bit PCM (mirrors C_MDPCMEncDec::vt4)."""
    assert rec[:4] == b'WMdM'
    rate = struct.unpack_from('<H', rec, 4)[0]
    pos, out, pred = 6, [], None
    while pos + 1 < len(rec) and not (rec[pos] == 0xFF and rec[pos + 1] == 0x00 and pos + 2 == len(rec)):
        hdr = struct.unpack_from('<H', rec, pos)[0]
        n = SHORT if hdr & 2 else LONG
        step = STEP_TABLE[(hdr >> 3) & 15][1]
        pred = (hdr >> 7) << 3
        out.append(pred)
        pos += 2
        for g in range((n - 1 + 7) // 8):
            sb = rec[pos]
            for j in range(8):
                if g * 8 + j >= n - 1:
                    break
                m = (rec[pos + 1 + j // 2] >> (4 * (j & 1))) & 15
                pred = max(0, min(0xFFF, pred + (-m if sb >> j & 1 else m) * step))
                out.append(pred)
            pos += 5
    return out, rate


def write_wav(path, pcm12, rate):
    """Write decoded 12-bit samples as a 16-bit mono WAV."""
    w = wave.open(path, 'wb')
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
    w.writeframes(struct.pack('<%dh' % len(pcm12), *[max(-32768, min(32767, (v - 0x800) * 16)) for v in pcm12]))
    w.close()
