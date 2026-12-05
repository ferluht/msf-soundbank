"""Extract and decode every phrase from a WT588D flash image: python3 -m wt588.extract img.bin outdir/"""
import os
import struct
import sys

if __package__ in (None, ''):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import flashimg, mdpcm  # noqa: E401
else:
    from . import flashimg, mdpcm


def phrases(img):
    """Yield (slot, record bytes) for populated slots, using the pointer table."""
    for i in range(flashimg.N_SLOTS):
        e = img[flashimg.PTR_TABLE + 8 * i:flashimg.PTR_TABLE + 8 * i + 8]
        a = e[2] | (e[3] & 0x7F) << 8 | (e[4] - 0x80) << 15 if e[4] != 0x81 else e[2] | e[3] << 8
        if img[a:a + 4] != b'WMdM':
            break  # ghost pointer: past the last real phrase
        n = img.find(b'\xff\x00WMdM', a) + 2 if i + 1 < flashimg.N_SLOTS else len(img)
        rec = img[a:n] if n > 1 else img[a:]
        if rec in (flashimg.STUB_SILENCE, flashimg.STUB_SILENCE_EVENT):
            break
        yield i, rec


def directory(img):
    out, pos = {}, flashimg.HEADER_END
    for a in range(flashimg.N_ADDR):
        if a == flashimg.DIR_SPLIT_ADDR:
            pos = flashimg.DIR_SPLIT_POS
        if img[pos] == 0xFF:
            pos += 0xFF
            continue
        blk, j, items = img[pos:pos + 0x100], 0, []
        while j < 0x100 and blk[j] == 0x44:
            items.append(blk[j + 1] << 8 | blk[j + 2]); j += 3
        out[a] = items
        pos += 0x100
    return out


def main():
    img = open(sys.argv[1], 'rb').read()
    outdir = sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    for slot, rec in phrases(img):
        pcm, rate = mdpcm.decode(rec)
        p = os.path.join(outdir, 'phrase_%03d.wav' % slot)
        mdpcm.write_wav(p, pcm, rate)
        print('%s  %d samples @ %d Hz' % (p, len(pcm), rate))
    for a, items in sorted(directory(img).items()):
        print('address %02X -> phrases %s' % (a, items))


if __name__ == '__main__':
    main()
