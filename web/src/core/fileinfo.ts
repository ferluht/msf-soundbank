// Original properties of an audio file, read from its header (not from the browser's decoded,
// resampled copy).

export interface FileInfo {
  format: string;          // "WAV", "MP3", ...
  rate?: number;           // Hz
  bits?: number;           // PCM/FLAC only; lossy formats have no bit depth
  float?: boolean;
  channels?: number;
  kbps?: number;           // stated (CBR / nominal) bit rate
  vbr?: boolean;
  lossy: boolean;
}

const MP3_KBPS = {
  v1: [[], [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],      // index by layer: 1 = Layer III
    [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448]],
  v2: [[], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256]],
};

export function probe(buf: Uint8Array): FileInfo | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => (o + 4 <= buf.length ? String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]) : '');

  if (tag(0) === 'RIFF' && tag(8) === 'WAVE') {
    for (let pos = 12; pos + 8 <= buf.length;) {
      const size = dv.getUint32(pos + 4, true), b = pos + 8;
      if (tag(pos) === 'fmt ' && b + 16 <= buf.length) {
        let fmt = dv.getUint16(b, true), bits = dv.getUint16(b + 14, true);
        if (fmt === 0xfffe && size >= 26 && b + 26 <= buf.length) { bits = dv.getUint16(b + 18, true) || bits; fmt = dv.getUint16(b + 24, true); }
        const lossy = fmt !== 1 && fmt !== 3;
        return { format: 'WAV', rate: dv.getUint32(b + 4, true), channels: dv.getUint16(b + 2, true), lossy,
          bits: lossy ? undefined : bits, float: fmt === 3, kbps: lossy ? (dv.getUint32(b + 8, true) * 8) / 1000 : undefined };
      }
      pos = b + size + (size & 1);
    }
    return { format: 'WAV', lossy: false };
  }

  if (tag(0) === 'FORM' && (tag(8) === 'AIFF' || tag(8) === 'AIFC')) {
    for (let pos = 12; pos + 8 <= buf.length;) {
      const size = dv.getUint32(pos + 4), b = pos + 8;
      if (tag(pos) === 'COMM' && b + 18 <= buf.length) {
        const exp = ((buf[b + 8] & 0x7f) << 8) | buf[b + 9];
        const rate = Math.round(dv.getUint32(b + 10) * 2 ** (exp - 16383 - 31));
        return { format: 'AIFF', channels: dv.getUint16(b), bits: dv.getUint16(b + 6), rate, lossy: false };
      }
      pos = b + size + (size & 1);
    }
    return { format: 'AIFF', lossy: false };
  }

  if (tag(0) === 'fLaC' && buf.length >= 26) {
    // STREAMINFO: sample rate (20 bits), channels-1 (3), bits-1 (5), starting at byte 18
    const rate = (buf[18] << 12) | (buf[19] << 4) | (buf[20] >> 4);
    return { format: 'FLAC', rate, channels: ((buf[20] >> 1) & 7) + 1, bits: (((buf[20] & 1) << 4) | (buf[21] >> 4)) + 1, lossy: false };
  }

  if (tag(0) === 'OggS' && buf.length >= 64) {
    const p = 28;  // first page: 27-byte header + 1 segment
    if (buf[p] === 1 && tag(p + 1) === 'vorb') {
      const nominal = dv.getInt32(p + 20, true);
      return { format: 'Ogg Vorbis', channels: buf[p + 11], rate: dv.getUint32(p + 12, true), kbps: nominal > 0 ? nominal / 1000 : undefined, vbr: true, lossy: true };
    }
    if (tag(p) === 'Opus' && tag(p + 4) === 'Head') {
      return { format: 'Opus', channels: buf[p + 9], rate: dv.getUint32(p + 12, true) || 48000, vbr: true, lossy: true };
    }
    return { format: 'Ogg', lossy: true };
  }

  if (tag(4) === 'ftyp') {
    // mp4a sample entry: 6 reserved, 2 data-ref, 8 reserved, channels, sample size, 4 more, rate (16.16)
    for (let t = 8; t + 32 <= buf.length; t++) {
      if (buf[t] === 0x6d && tag(t) === 'mp4a') {
        const ch = dv.getUint16(t + 20), rate = dv.getUint16(t + 28);
        if (ch >= 1 && ch <= 8 && rate >= 8000) return { format: 'AAC (M4A)', channels: ch, rate, lossy: true };
      }
    }
    return { format: 'MP4/M4A', lossy: true };
  }

  // MP3: skip an ID3v2 tag, then the first frame header
  let o = 0;
  if (tag(0).startsWith('ID3') && buf.length >= 10) {
    o = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)) + (buf[5] & 0x10 ? 10 : 0);
  }
  for (const end = Math.min(buf.length - 4, o + 65536); o < end; o++) {
    if (buf[o] !== 0xff || (buf[o + 1] & 0xe0) !== 0xe0) continue;
    const ver = (buf[o + 1] >> 3) & 3, layer = (buf[o + 1] >> 1) & 3;
    const bi = buf[o + 2] >> 4, si = (buf[o + 2] >> 2) & 3;
    if (ver === 1 || layer === 0 || bi === 0 || bi === 15 || si === 3) continue;
    const v1 = ver === 3;
    const rate = [44100, 48000, 32000][si] / (v1 ? 1 : ver === 2 ? 2 : 4);
    const mono = buf[o + 3] >> 6 === 3;
    const side = v1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const x = tag(o + 4 + side);
    const vbr = x === 'Xing' || tag(o + 36) === 'VBRI';
    return { format: ['', 'MP3', 'MP2', 'MP1'][layer], rate, channels: mono ? 1 : 2, kbps: (v1 ? MP3_KBPS.v1 : MP3_KBPS.v2)[layer][bi], vbr, lossy: true };
  }
  return null;
}

/** "MP3 · 192 kbps VBR · 44.1 kHz · stereo" style summary. `sec` lets lossy formats show an average bit rate. */
export function describe(info: FileInfo | null, bytes: number, sec: number): string {
  if (!info) return 'unknown format';
  const parts = [info.format];
  if (info.lossy) {
    const avg = sec > 0 ? (bytes * 8) / sec / 1000 : 0;
    const kb = info.vbr || !info.kbps ? avg : info.kbps;
    if (kb) parts.push(`${Math.round(kb)} kbps ${info.vbr ? 'VBR' : info.kbps ? 'CBR' : '(avg)'}`.trim());
  } else if (info.bits) parts.push(`${info.bits} bit${info.float ? ' float' : ''}`);
  if (info.rate) parts.push(`${+(info.rate / 1000).toFixed(3)} kHz`);
  if (info.channels) parts.push(info.channels === 1 ? 'mono' : info.channels === 2 ? 'stereo' : `${info.channels} ch`);
  return parts.join(' · ');
}
