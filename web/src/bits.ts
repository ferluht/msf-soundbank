// Bit-depth (bitcrusher) choices shared by both pages.
export const BIT_DEPTHS = [32, 24, 16, 14, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3];
export const MAX_BITS = 32;
export const clampBits = (b: number) => Math.round(Math.max(1, Math.min(MAX_BITS, b)) * 10) / 10;

/** The list, plus the file's own depth when it isn't in it. */
const listFor = (original?: number) =>
  original && !BIT_DEPTHS.includes(original) ? [...BIT_DEPTHS, original].sort((a, b) => b - a) : BIT_DEPTHS;

/** True when `bits` needs the free-form (fractional) box rather than a list entry. */
export const isCustomBits = (bits: number, original?: number) => !listFor(original).includes(bits);

/** <option>s for a bit-depth <select>: the list, the file's own depth marked "original", then "Custom…". */
export function bitDepthOptions(bits: number, original: number | undefined, custom: boolean): string {
  return listFor(original).map((b) =>
    `<option value="${b}" ${!custom && b === bits ? 'selected' : ''}>${b} bit${b === original ? ' (original)' : ''}</option>`).join('')
    + `<option value="custom" ${custom ? 'selected' : ''}>Custom…</option>`;
}
