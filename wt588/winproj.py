"""Parser for WT VoiceChip .winproj project files (MFC CArchive serialisation of the document)."""
import struct


class Reader:
    def __init__(self, data):
        self.d, self.p = data, 0

    def u16(self):
        v = struct.unpack_from('<H', self.d, self.p)[0]; self.p += 2; return v

    def u32(self):
        v = struct.unpack_from('<I', self.d, self.p)[0]; self.p += 4; return v

    def i32(self):
        v = struct.unpack_from('<i', self.d, self.p)[0]; self.p += 4; return v

    def cstring(self):
        n = self.d[self.p]; self.p += 1
        if n == 0xFF:
            n = self.u16()
        s = self.d[self.p:self.p + n]; self.p += n
        return s.decode('mbcs' if False else 'latin-1')

    def class_tag(self, name):
        tag = self.u16()
        assert tag == 0xFFFF, 'expected new-class tag, got %#x' % tag
        self.u16()  # schema
        n = self.u16()
        got = self.d[self.p:self.p + n].decode(); self.p += n
        assert got == name, (got, name)


def parse_item(r):
    """One phrase/item record: type (1 = phrase; other = silence item), path, name, 5 dwords."""
    kind = r.u32()
    path = r.cstring(); name = r.cstring()
    rate, bits, unk, dur_ms, size = (r.u32() for _ in range(5))
    return dict(kind=kind, path=path, name=name, rate=rate, bits=bits, unk=unk, dur_ms=dur_ms,
                size=size)


def parse(data):
    r = Reader(data)
    r.class_tag('CKey'); key_types = [r.i32() for _ in range(24)]
    r.class_tag('CEquation'); key_addrs = [r.i32() for _ in range(24)]
    r.class_tag('COptions')
    opts = [r.i32() for _ in range(5)]; opt_str = r.cstring(); opt_last = r.i32()
    n = r.u32()
    phrases = []
    for _ in range(n):
        phrases.append(parse_item(r))
    addresses = {}
    for a in range(220):
        cnt = r.u32()
        items = []
        for _ in range(cnt):
            items.append(parse_item(r))
        if cnt:
            addresses[a] = items
    tail = data[r.p:]
    return dict(key_types=key_types, key_addrs=key_addrs, options=opts, opt_str=opt_str,
                opt_last=opt_last, phrases=phrases, addresses=addresses, tail=tail)


def parse_flash(data):
    """<project>.winprojflash: CFlashSize object holding the "Flash :" combo index (0 = 32 Mbit)."""
    r = Reader(data)
    r.class_tag('CFlashSize')
    return r.u32()
