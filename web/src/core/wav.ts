// Minimal PCM WAV reader matching mdpcm.wav_to_pcm12 (8/16-bit, mono/stereo) -> 12-bit unsigned samples.
export function wavToPcm12(buf: Uint8Array): { pcm: Int16Array; rate: number } | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (buf.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let pos = 12, fmt: { ch: number; rate: number; bits: number; tag: number } | null = null;
  while (pos + 8 <= buf.length) {
    const id = tag(pos);
    const size = dv.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = { tag: dv.getUint16(body, true), ch: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits: dv.getUint16(body + 14, true) };
    } else if (id === 'data') {
      if (!fmt || fmt.tag !== 1 || (fmt.bits !== 8 && fmt.bits !== 16) || (fmt.ch !== 1 && fmt.ch !== 2)) return null;
      const end = Math.min(body + size, buf.length);
      const bps = fmt.bits / 8;
      const n = Math.floor((end - body) / (bps * fmt.ch));
      const ch = (i: number, c: number) => {
        const o = body + (i * fmt!.ch + c) * bps;
        return bps === 2 ? Math.trunc(dv.getInt16(o, true) / 16) : (buf[o] - 128) * 16;
      };
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) {
        pcm[i] = (fmt.ch === 1 ? ch(i, 0) : Math.trunc((ch(i, 0) + ch(i, 1)) / 2)) + 0x800;
      }
      return { pcm, rate: fmt.rate };
    }
    pos = body + size + (size & 1);
  }
  return null;
}

