// Note names and the stage-2 bitcrusher.

export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** Bitcrusher: quantize a [-1, 1] sample to `bits` bits (mid-tread). 12+ bits is the chip's own resolution: no-op. */
export function crush(v: number, bits: number): number {
  if (!(bits < 12)) return v;            // also NaN
  const q = 2 ** (Math.max(1, bits) - 1);
  return Math.max(-q, Math.min(q - 1, Math.round(v * q))) / q;
}
