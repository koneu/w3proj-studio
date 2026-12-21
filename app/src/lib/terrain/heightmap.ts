// Height maps: the ground heights of the terrain corners as a 16-bit greyscale picture and back, and the two
// terrain brushes that work on heights alone: seeded smooth noise and thermal erosion.
//
// Heights are counted in quarter world units ("words": the stored ground word minus 0x2000, so 4 words are one world
// unit and the values are whole numbers). A height map's pixel is one terrain corner; row 0 is the north (the highest y).
// The picture's text chunk `W3ProjHeightMap` names the range it maps: `min=-12.5;max=300;layers=ground` (world units; `layers=cliff`
// when the cliff level's part, (layer - 2) × 128, is in the heights). With that range an import of the same file gives
// the same stored words back exactly: a span of at most 65535 words keeps every word a distinct pixel value.

import { decodeGrayPng, encodeGrayPng, type GrayImage } from "../image/gray";
import type { Terrain } from "./w3e";

/** The stored ground word of a ground height of 0. */
export const FLAT_WORD = 0x2000;
const WORD_MIN = -0x8000, WORD_MAX = 0x7fff;
/** The text chunk's keyword. */
export const HEIGHT_TEXT_KEY = "W3ProjHeightMap";
/** The cliff level's part of a corner's height, in words: (layer - 2) × 128 world units. */
const layerWords = (layer: number) => (layer - 2) * 512;

/** A rectangle of corners, from the south-west one to the north-east one, both inclusive. */
export interface CornerRect { x0: number; y0: number; x1: number; y1: number }

/** The corners to work on: a rectangle, and which of its corners count (null: all). */
export interface HeightPlace { rect: CornerRect; mask: ReadonlySet<number> | null }

/** The whole map as a place. */
export const wholePlace = (t: Pick<Terrain, "width" | "height">): HeightPlace => ({ rect: { x0: 0, y0: 0, x1: t.width - 1, y1: t.height - 1 }, mask: null });

/** The smallest rectangle round some corners (indices), and the corners themselves as the mask; null for none. */
export function placeOf(t: Pick<Terrain, "width">, corners: readonly number[]): HeightPlace | null {
  if (!corners.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of corners) {
    const x = i % t.width, y = Math.floor(i / t.width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { rect: { x0, y0, x1, y1 }, mask: new Set(corners) };
}

/** A corner's height in words, with or without its cliff level's part. */
export const wordOf = (c: { rawHeight: number; layer: number }, cliffs: boolean) => c.rawHeight - FLAT_WORD + (cliffs ? layerWords(c.layer) : 0);

/** What an export is made of: the heights of the rectangle's corners, row 0 north, and the range they span (words). */
export interface HeightExport { width: number; height: number; pixels: Uint16Array; min: number; max: number; cliffs: boolean }

/** The 16-bit picture of the rectangle's ground heights: the lowest word is 0, the highest 65535 (all 0 on flat ground). */
export function heightPixels(t: Terrain, rect: CornerRect, cliffs: boolean): HeightExport {
  const width = rect.x1 - rect.x0 + 1, height = rect.y1 - rect.y0 + 1;
  if (!(width > 0 && height > 0) || rect.x0 < 0 || rect.y0 < 0 || rect.x1 >= t.width || rect.y1 >= t.height) throw new Error("That area is outside the map.");
  const words = new Int32Array(width * height);
  let min = Infinity, max = -Infinity;
  for (let r = 0; r < height; r++) {
    for (let x = 0; x < width; x++) {
      const w = wordOf(t.corners[(rect.y1 - r) * t.width + rect.x0 + x], cliffs);
      words[r * width + x] = w;
      if (w < min) min = w;
      if (w > max) max = w;
    }
  }
  const span = max - min, pixels = new Uint16Array(words.length);
  // A span past 65535 words (only with the cliff levels in: 16 levels of 512 words and a ground word of 65536 values)
  // loses the odd word; the file's note says so.
  if (span > 0) for (let i = 0; i < words.length; i++) pixels[i] = Math.round((words[i] - min) * 65535 / span);
  return { width, height, pixels, min, max, cliffs };
}

const world = (words: number) => String(words / 4);

/** The text chunk of an export. */
export function heightText(e: Pick<HeightExport, "min" | "max" | "cliffs">): string {
  return `min=${world(e.min)};max=${world(e.max)};layers=${e.cliffs ? "cliff" : "ground"}`;
}

/** The range a text chunk names (in words), or null when it has none that can be read. */
export function readHeightText(text: Record<string, string>): { min: number; max: number; cliffs: boolean } | null {
  const m = /^min=(-?[0-9.]+);max=(-?[0-9.]+);layers=(ground|cliff)$/.exec(text[HEIGHT_TEXT_KEY] ?? "");
  if (!m) return null;
  const min = Math.round(Number(m[1]) * 4), max = Math.round(Number(m[2]) * 4);
  return Number.isFinite(min) && Number.isFinite(max) && min <= max ? { min, max, cliffs: m[3] === "cliff" } : null;
}

/** The PNG file of an export. */
export function encodeHeightMap(e: HeightExport): Promise<Uint8Array> {
  return encodeGrayPng(e.width, e.height, e.pixels, 16, { [HEIGHT_TEXT_KEY]: heightText(e) });
}

/** A height map read: the grey values as parts of 0 to 1 (rows top to bottom), and the range its file names, if any. */
export interface HeightImage { width: number; height: number; grey: Float64Array; range: { min: number; max: number; cliffs: boolean } | null; bits: number; max: number; raw: Uint16Array }

/** Reads a PNG file as a height map (8 or 16 bit grey, or a colour picture by its luminance). */
export async function readHeightMap(file: Uint8Array): Promise<HeightImage> {
  const img: GrayImage = await decodeGrayPng(file);
  const grey = new Float64Array(img.grey.length);
  for (let i = 0; i < grey.length; i++) grey[i] = img.grey[i] / img.max;
  return { width: img.width, height: img.height, grey, range: readHeightText(img.text), bits: img.bits, max: img.max, raw: img.grey };
}

/** The picture's value at a point of a grid of `w` × `h` samples laid over its `sw` × `sh` pixels with the first and
 *  last of each row and column on the picture's edges (bilinear). Identity when the sizes are the same. */
export function resample(grey: ArrayLike<number>, sw: number, sh: number, w: number, h: number): Float64Array {
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = h > 1 ? y * (sh - 1) / (h - 1) : 0, y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = w > 1 ? x * (sw - 1) / (w - 1) : 0, x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const top = grey[y0 * sw + x0] * (1 - tx) + grey[y0 * sw + x1] * tx, bottom = grey[y1 * sw + x0] * (1 - tx) + grey[y1 * sw + x1] * tx;
      out[y * w + x] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

/** How an import sets heights: black is `min`, white `max` (world units); replace the heights or add to them. */
export interface ImportOptions { min: number; max: number; mode: "replace" | "add"; cliffs: boolean }

/** What an import did: the corners whose word changed (indices), and how many heights went past what a word holds
 *  (they stop at its end, as a brush stops there). */
export interface ImportResult { changed: number[]; clamped: number }

/** Sets the ground heights of `place` from a height map, resampled (bilinear) to the place's rectangle. Corners outside
 *  the place's mask stay. Cliff levels, ramps, water and everything else of a corner stay: only its ground word moves.
 *  A picture of the place's own size with the range its file names (heightPixels) gives back the words it was made from.
 *  `touch` is told of each corner before it changes (an undo log). */
export function importHeights(t: Terrain, place: HeightPlace, img: Pick<HeightImage, "width" | "height" | "grey">, o: ImportOptions, touch: (i: number) => void = () => {}): ImportResult {
  const { rect } = place;
  const w = rect.x1 - rect.x0 + 1, h = rect.y1 - rect.y0 + 1;
  if (!(o.min <= o.max) || !Number.isFinite(o.min) || !Number.isFinite(o.max)) throw new Error("The height range must have the lowest height first, both numbers.");
  if (o.mode !== "replace" && o.mode !== "add") throw new Error('mode must be "replace" or "add".');
  const grey = img.width === w && img.height === h ? img.grey : resample(img.grey, img.width, img.height, w, h);
  const lo = Math.round(o.min * 4), span = Math.round(o.max * 4) - lo;
  const changed: number[] = [];
  let clamped = 0;
  for (let r = 0; r < h; r++) {
    for (let x = 0; x < w; x++) {
      const i = (rect.y1 - r) * t.width + rect.x0 + x;
      if (place.mask && !place.mask.has(i)) continue;
      const c = t.corners[i];
      const g = Math.min(1, Math.max(0, grey[r * w + x]));
      const word = lo + Math.round(g * span);
      const part = o.cliffs ? layerWords(c.layer) : 0;
      const wanted = o.mode === "add" ? c.rawHeight + word : word + FLAT_WORD - part;
      const raw = Math.max(WORD_MIN, Math.min(WORD_MAX, wanted));
      if (raw !== wanted) clamped++;
      if (raw === c.rawHeight) continue;
      touch(i);
      setWord(t, i, raw);
      changed.push(i);
    }
  }
  return { changed, clamped };
}

/** Stores a ground word on a corner, with the height derived from it. */
export function setWord(t: Terrain, i: number, raw: number) {
  const c = t.corners[i];
  c.rawHeight = raw;
  c.height = (raw - FLAT_WORD) / 4 + (c.layer - 2) * 128;
}

/** The range an import of this file is pre-filled with, in world units: the file's own, else 0 to 255 for an 8-bit
 *  picture and 0 to 1024 for a 16-bit one (a guess the person changes). */
export function defaultRange(img: Pick<HeightImage, "range" | "bits">): { min: number; max: number; cliffs: boolean } {
  return img.range ? { ...img.range, min: img.range.min / 4, max: img.range.max / 4 } : { min: 0, max: img.bits === 16 ? 1024 : 256, cliffs: false };
}

// ---- smooth noise ---------------------------------------------------------------------------------------------

/** A 32-bit hash of a lattice point and a seed, as a number from -1 to 1. */
function lattice(seed: number, x: number, y: number): number {
  let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 0x80000000 - 1;
}

/** Smooth value noise at a point (in corners), from -1 to 1: hills of about `scale` corners across, with finer ones on
 *  them (a second layer of half the size, a third of the weight). The same seed gives the same noise at the same place. */
export function smoothNoise(seed: number, scale: number, x: number, y: number): number {
  const layer = (s: number, salt: number) => {
    const fx = x / s, fy = y / s, gx = Math.floor(fx), gy = Math.floor(fy);
    const ease = (k: number) => k * k * (3 - 2 * k);
    const tx = ease(fx - gx), ty = ease(fy - gy);
    const a = lattice(seed + salt, gx, gy), b = lattice(seed + salt, gx + 1, gy), c = lattice(seed + salt, gx, gy + 1), d = lattice(seed + salt, gx + 1, gy + 1);
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  };
  return layer(scale, 0) * 0.75 + layer(scale / 2, 1013) * 0.25;
}

/** Adds smooth noise to the ground words of `ids`: each corner by `amount` words times the noise at its place, times
 *  `weight(i)` (1 where unspecified). The same seed, scale and corners give the same heights. With `twin` (a corner's place,
 *  in corners, to its mirrored one's) a place and its twin get the same noise. Returns the corners that changed. */
export function addNoise(t: Terrain, ids: readonly number[], seed: number, scale: number, amount: number, weight: (i: number) => number = () => 1, touch: (i: number) => void = () => {}, twin?: (x: number, y: number) => [number, number]): number[] {
  // Both places' noise together: as strong as one's (two that differ add up to the root of two as much), never past it.
  const noise = (x: number, y: number) => (twin ? Math.max(-1, Math.min(1, (smoothNoise(seed, scale, x, y) + smoothNoise(seed, scale, ...twin(x, y))) * Math.SQRT1_2)) : smoothNoise(seed, scale, x, y));
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error("The noise's scale must be above 0.");
  const changed: number[] = [];
  for (const i of ids) {
    const x = i % t.width, y = Math.floor(i / t.width);
    const raw = Math.max(WORD_MIN, Math.min(WORD_MAX, Math.round(t.corners[i].rawHeight + noise(x, y) * amount * weight(i))));
    if (raw === t.corners[i].rawHeight) continue;
    touch(i);
    setWord(t, i, raw);
    changed.push(i);
  }
  return changed;
}

// ---- erosion --------------------------------------------------------------------------------------------------

/** Thermal erosion of the corners `ids`, in whole words. Each pass visits the corners in order (the second pass the
 *  other way round, and so on, so no direction wins) and, from every corner, moves material to each of its 8
 *  neighbours that is in `ids`, on the same cliff level and lower by more than `talus` words: a quarter of the excess
 *  over the talus (at least one word, when the excess is 2 or more), taken from the higher and added to the lower one. A peak thus gives to its
 *  slopes and a hollow takes from its rim, until no step is steeper than the talus. Whole words move from one corner
 *  to another, so the sum of the heights stays exactly (the stored word's ends stop a move that would pass them).
 *  Corners outside `ids` are never read or changed; `touch` is told of a corner before it first changes. Returns the corners that changed. */
export function erode(t: Terrain, ids: readonly number[], passes: number, talus: number, touch: (i: number) => void = () => {}): number[] {
  if (!Number.isInteger(passes) || passes < 1) throw new Error("passes must be a whole number of at least 1.");
  if (!(talus >= 0) || !Number.isFinite(talus)) throw new Error("The talus must be 0 or more.");
  const inside = new Set(ids), before = new Map<number, number>();
  const order = [...ids].sort((a, b) => a - b);
  for (const i of order) before.set(i, t.corners[i].rawHeight);
  const near = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const limit = Math.round(talus);
  for (let p = 0; p < passes; p++) {
    const walk = p % 2 ? [...order].reverse() : order;
    for (const i of walk) {
      const x = i % t.width, y = Math.floor(i / t.width), c = t.corners[i];
      for (const [dx, dy] of near) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
        const j = ny * t.width + nx;
        if (!inside.has(j)) continue;
        const o = t.corners[j];
        if (o.layer !== c.layer) continue;
        const d = c.rawHeight - o.rawHeight;
        if (d <= limit) continue;
        // At least one word, but never so much that the two pass each other.
        const excess = d - limit, move = Math.max(excess >= 2 ? 1 : 0, Math.floor(excess / 4));
        if (move < 1) continue;
        // Never past the stored word's ends: the move is cut to what both corners can take.
        const m = Math.min(move, c.rawHeight - WORD_MIN, WORD_MAX - o.rawHeight);
        if (m <= 0) continue;
        touch(i); touch(j);
        c.rawHeight -= m; c.height -= m / 4;
        o.rawHeight += m; o.height += m / 4;
      }
    }
  }
  const changed: number[] = [];
  for (const i of order) if (t.corners[i].rawHeight !== before.get(i)) changed.push(i);
  return changed;
}

/** The same file as a PNG round trip in one step, for callers that hold the terrain: pixels in, bytes out. */
export async function exportHeightMap(t: Terrain, place: HeightPlace, cliffs: boolean): Promise<{ png: Uint8Array; info: HeightExport }> {
  const info = heightPixels(t, place.rect, cliffs);
  return { png: await encodeHeightMap(info), info };
}
