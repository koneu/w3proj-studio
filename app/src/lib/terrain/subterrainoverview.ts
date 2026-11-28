// The Subterrains view's overview of each subterrain: a small picture of its ground and the counts of its units, doodads
// and regions, made from its files (not from an open editor, so closed subterrains have them too) and cached under
// build/overview/ (git-ignored), one file per subterrain. A cache file holds the key of the files it was made from;
// it is made again when that key changes (a subterrain's own files, or terrain.json: palette, rectangles).

import { layoutPicture, type Rgb } from "./layoutpicture";
import type { Terrain } from "./w3e";

export const OVERVIEW_FOLDER = "build/overview";
export const OVERVIEW_FORMAT = "w3proj.overview/1";
/** The longest side of the picture in pixels. */
export const OVERVIEW_SIDE = 56;

export interface OverviewCounts { units: number; doodads: number; regions: number }

export interface Overview {
  /** The picture, `width` × `height` RGBA, north up. */
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  counts: OverviewCounts;
}

/** What a cache file holds. */
interface CacheFile { format: typeof OVERVIEW_FORMAT; key: string; width: number; height: number; rgba: string; counts: OverviewCounts }

interface FileStat { path: string; size: number; modified: number }

/** What a subterrain's overview was made from: the size and time of its files and of terrain.json. */
export function overviewKey(files: readonly FileStat[], folder: string): string {
  const own = `map/terrain/${folder}/`;
  return files
    .filter((f) => f.path === "map/terrain/terrain.json" || f.path.startsWith(own))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}:${f.size}:${f.modified}`).join("|");
}

/** How many entries a placement file holds under `key`. Absent file: 0; a file that is there but can't be read
 *  throws, as an overview made from it would say 0 for objects that exist. */
export function countOf(text: string | null, key: "units" | "doodads" | "regions", what: string): number {
  if (text === null) return 0;
  let doc: unknown;
  try { doc = JSON.parse(text); } catch (e) { throw new Error(`${what} can't be read: ${e instanceof Error ? e.message : String(e)}`); }
  const list = doc && typeof doc === "object" ? (doc as Record<string, unknown>)[key] : undefined;
  if (!Array.isArray(list)) throw new Error(`${what} has no ${key} list`);
  return list.length;
}

/** The part of the terrain's picture (layoutPicture) over the rectangle (x, y, w, h) in corners, north up, shrunk so its
 *  longer side is at most `side` pixels (each pixel the mean of the corners it covers). */
export function overviewPicture(t: Pick<Terrain, "width" | "height" | "corners">, rect: { x: number; y: number; w: number; h: number },
  tileColor: (slot: number) => Rgb, side = OVERVIEW_SIDE): { width: number; height: number; rgba: Uint8ClampedArray } {
  const full = layoutPicture(t, tileColor);
  const x0 = Math.max(0, rect.x), y0 = Math.max(0, rect.y);
  const w = Math.max(0, Math.min(t.width, rect.x + rect.w) - x0), h = Math.max(0, Math.min(t.height, rect.y + rect.h) - y0);
  if (!w || !h) return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
  const k = Math.max(1, Math.ceil(Math.max(w, h) / side));
  const width = Math.ceil(w / k), height = Math.ceil(h / k);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const cx = px * k + dx, cy = py * k + dy;
          if (cx >= w || cy >= h) continue;
          // Picture rows run from the north: corner row y is picture row H - 1 - y; the rectangle's north row is first.
          const row = t.height - 1 - (y0 + h - 1 - cy), col = x0 + cx;
          const at = (row * t.width + col) * 4;
          sum[0] += full[at]; sum[1] += full[at + 1]; sum[2] += full[at + 2];
          n++;
        }
      }
      const o = (py * width + px) * 4;
      rgba[o] = sum[0] / n; rgba[o + 1] = sum[1] / n; rgba[o + 2] = sum[2] / n; rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}

const toBase64 = (b: Uint8ClampedArray) => {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};
const fromBase64 = (t: string) => Uint8ClampedArray.from(atob(t), (c) => c.charCodeAt(0));

/** The text of a cache file. */
export function overviewCacheText(key: string, o: Overview): string {
  const file: CacheFile = { format: OVERVIEW_FORMAT, key, width: o.width, height: o.height, rgba: toBase64(o.rgba), counts: o.counts };
  return JSON.stringify(file);
}

/** The overview a cache file holds when it was made from `key`; null when it is another one, or the text isn't a cache
 *  file of this format (then it is made again, and the file written over). */
export function readOverviewCache(text: string | null, key: string): Overview | null {
  if (text === null) return null;
  try {
    const f = JSON.parse(text) as Partial<CacheFile>;
    if (f?.format !== OVERVIEW_FORMAT || f.key !== key || typeof f.rgba !== "string" || !Number.isInteger(f.width) || !Number.isInteger(f.height)) return null;
    const c = f.counts;
    if (!c || ![c.units, c.doodads, c.regions].every((n) => Number.isInteger(n) && n >= 0)) return null;
    const rgba = fromBase64(f.rgba);
    if (rgba.length !== f.width! * f.height! * 4) return null;
    return { width: f.width!, height: f.height!, rgba, counts: { units: c.units, doodads: c.doodads, regions: c.regions } };
  } catch {
    return null;
  }
}

/** The cache file of a subterrain's folder. */
export const overviewCachePath = (folder: string) => `${OVERVIEW_FOLDER}/${folder}.json`;
