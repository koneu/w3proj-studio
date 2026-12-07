// How large a picture the decoders take. The sizes come from the file, and decoding allocates and walks them.

/** As much along a side as a graphics card takes. */
export const MAX_SIDE = 16384;

/** Refuses a picture larger than that. */
export function checkSize(width: number, height: number) {
  if (width > MAX_SIDE || height > MAX_SIDE) throw new Error(`image of ${width}×${height}`);
}
