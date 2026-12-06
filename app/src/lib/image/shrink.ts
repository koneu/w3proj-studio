// An image without its largest mip levels, as if the file had been stored smaller: what a texture few pixels on screen
// needs of it (lib/model/texturestream.ts). Pure, so a decode worker does it and only the part used comes back.

import { blockDataSize } from "./dxt.ts";
import type { BlockLevel, DecodedImage, Mip } from "./index.ts";

/** An image is never shrunk below this side (the root of width times height, in texels): 2048×2048 of BC3 takes 5.6 MB,
 *  256×256 takes 87 KB, so every texture of a large map can stay loaded at this size. */
export const SMALL_SIDE = 256;

/** What an image shrunk was: its file's size, how many levels were left off, and how many could be at most. */
export interface Shrunk { width: number; height: number; level: number; most: number }

export type ShrunkImage = DecodedImage & { from: Shrunk };

/** How many of an image's largest levels can be left off. Blocks: a level stored in the file that a GPU takes as a top
 *  level (its sides multiples of 4). Anything else is halved, as long as both sides are even, so that it comes out as
 *  the mip levels made of the whole picture do. */
export function droppable(image: Pick<DecodedImage, "width" | "height" | "blocks">): number {
  let most = 0;
  if (image.blocks) {
    const levels = image.blocks.levels;
    for (let i = 1; i < levels.length; i++) {
      const l = levels[i];
      if (l.width !== image.width >> i || l.height !== image.height >> i || l.width % 4 || l.height % 4 || !l.width || !l.height) break;
      if (l.data.length < blockDataSize(image.blocks.format, l.width, l.height)) break;
      most = i;
    }
    return most;
  }
  for (let w = image.width, h = image.height; w > 1 && h > 1 && w % 2 === 0 && h % 2 === 0; w >>= 1, h >>= 1) most++;
  return most;
}

/** The smallest level of a `width`×`height` image whose side is still at least `need` texels (and SMALL_SIDE), at most
 *  level `most`. */
export function levelForNeed(width: number, height: number, need: number, most: number): number {
  const side = Math.sqrt(width * height), least = Math.max(need, SMALL_SIDE);
  let level = 0;
  while (level < most && side / 2 ** (level + 1) >= least) level++;
  return level;
}

/** A picture at half its size, each texel the mean of four (both sides even). */
export function halve(m: Mip): Mip {
  const width = m.width >> 1, height = m.height >> 1, s = m.rgba, rgba = new Uint8ClampedArray(width * height * 4), row = m.width * 4;
  for (let y = 0, d = 0; y < height; y++) {
    for (let x = 0, o = y * 2 * row; x < width; x++, o += 8) {
      for (let c = 0; c < 4; c++, d++) rgba[d] = (s[o + c] + s[o + 4 + c] + s[o + row + c] + s[o + row + 4 + c] + 2) >> 2;
    }
  }
  return { width, height, rgba };
}

/** The block levels in one buffer of their own: the file's others needn't be kept (or sent) for them. */
function compact(levels: readonly BlockLevel[]): BlockLevel[] {
  const all = new Uint8Array(levels.reduce((n, l) => n + l.data.length, 0));
  let at = 0;
  return levels.map((l) => {
    all.set(l.data, at);
    at += l.data.length;
    return { width: l.width, height: l.height, data: all.subarray(at - l.data.length, at) };
  });
}

/** `image` without its `drop` largest levels (droppable says how many can go). An image shrunk before is shrunk further. */
export function dropLevels(image: DecodedImage & { from?: Shrunk }, drop: number): ShrunkImage {
  const was = image.from ?? { width: image.width, height: image.height, level: 0, most: droppable(image) };
  const from = { ...was, level: was.level + drop };
  if (!drop) return { ...image, from };
  const { format, hasAlpha } = image, width = image.width >> drop, height = image.height >> drop;
  if (image.blocks) {
    return {
      format, hasAlpha, width, height, from, mipCount: image.mipCount - drop,
      blocks: { format: image.blocks.format, levels: compact(image.blocks.levels.slice(drop)) },
      mip: (level) => image.mip(level + drop),
    };
  }
  let top: Mip | undefined;
  const make = () => { let m = image.mip(0); for (let i = 0; i < drop; i++) m = halve(m); return m; };
  return {
    format, hasAlpha, width, height, from, mipCount: 1,
    mip: (level) => { if (level !== 0) throw new Error(`mip ${level} out of range`); return (top ??= make()); },
  };
}

/** `image` at the smallest size that still has `need` texels along a side (levelForNeed). */
export function shrinkImage(image: DecodedImage, need: number): ShrunkImage {
  return dropLevels(image, levelForNeed(image.width, image.height, need, droppable(image)));
}
