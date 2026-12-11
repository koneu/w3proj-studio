// A map as a top-down picture drawn in software, for `w3proj diff-images` (headless/diffimages.ts): the minimap's own
// render of the ground and the water (minimap.ts renderMinimap, the whole map, no grain, hard tile edges), height shading
// over it, the placed objects as dots, and for the third picture the differences of mapdiff.ts on top: changed tiles
// tinted, added, removed and moved objects marked. Pure: no window, no GPU, no game files (the colours come in).

import type { Terrain } from "../../lib/terrain/w3e";
import { CHANGE_KINDS, CHANGE_RGB, MARK_RGB, maskRgb, type MarkKind, type ObjectDiff, type PlacedFacts, type PlacedLists, type TerrainDiff } from "./mapdiff";
import { minimapFrame, renderMinimap, type MinimapInput, type Rgb } from "./minimap";

/** What colours the ground and the water: the minimap's lookups of the tile types (MinimapInput's). */
export type GroundLook = Pick<MinimapInput, "tileColor" | "cliffColor" | "waterColor" | "waterAlpha" | "drawnTiles">;

/** A map as drawn: its terrain and placed objects. */
export interface PictureMap extends PlacedLists { terrain: Terrain }

/** A mark over the picture: a kind and a world point. */
export interface Mark { kind: MarkKind; x: number; y: number }

export interface Picture {
  width: number;
  height: number;
  /** RGBA, rows top to bottom (north up). */
  rgba: Uint8ClampedArray;
  /** World point to pixel of this picture. */
  toPixel: (wx: number, wy: number) => [number, number];
}

export interface Overlay {
  /** Tiles to tint (diffTerrain's, in the drawn map's tiles). */
  tiles?: Pick<TerrainDiff, "tiles" | "tilesX" | "tilesY">;
  marks?: readonly Mark[];
}

/** The longest side picture size a run may ask for. */
export const MAX_PICTURE_SIDE = 4096;
export const DEFAULT_PICTURE_SIDE = 1024;

/** Units and items, and doodads and destructables, as dots. */
export const UNIT_DOT: Rgb = [250, 250, 250];
export const DOODAD_DOT: Rgb = [30, 60, 25];
/** How strongly a changed tile is tinted (0 to 1). */
export const TINT_ALPHA = 0.55;

/** A stand-in for the game's tile colours (a map drawn without the game): a colour from each tile type's id, stable
 *  between runs, so two commits draw the same ground the same. */
export function placeholderLook(): GroundLook {
  const cache = new Map<string, Rgb>();
  return {
    tileColor: (id) => {
      let c = cache.get(id);
      if (!c) {
        let hash = 2166136261;
        for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
        c = [70 + ((hash >>> 0) % 120), 70 + ((hash >>> 8) % 120), 50 + ((hash >>> 16) % 100)];
        cache.set(id, c);
      }
      return c;
    },
    waterColor: [0, 0, 192],
  };
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Height shading, per corner: lighter higher up, and lit from the north-west, so slopes and cliffs show. */
function shades(t: Terrain): Float32Array {
  const { width, height, corners } = t;
  let lo = Infinity, hi = -Infinity;
  for (const c of corners) { if (c.height < lo) lo = c.height; if (c.height > hi) hi = c.height; }
  const range = hi - lo || 1;
  const at = (x: number, y: number) => corners[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))].height;
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // The ground falling away to the south-east is lit; a step of half a tile is the strongest light there is.
      const slope = (at(x - 1, y) - at(x + 1, y) + at(x, y + 1) - at(x, y - 1)) / 128;
      out[y * width + x] = 0.82 + 0.3 * ((at(x, y) - lo) / range) + Math.max(-0.25, Math.min(0.25, slope * 0.25));
    }
  }
  return out;
}

function square(rgba: Uint8ClampedArray, W: number, H: number, cx: number, cy: number, radius: number, rgb: readonly number[]) {
  for (let y = Math.max(0, Math.round(cy - radius)); y <= Math.min(H - 1, Math.round(cy + radius)); y++) {
    for (let x = Math.max(0, Math.round(cx - radius)); x <= Math.min(W - 1, Math.round(cx + radius)); x++) {
      const i = (y * W + x) * 4;
      rgba[i] = rgb[0]; rgba[i + 1] = rgb[1]; rgba[i + 2] = rgb[2]; rgba[i + 3] = 255;
    }
  }
}

/** The map from above, its longest side `size` pixels (the drawn area cropped to the map: a square map is square). The
 *  whole map is drawn, the unplayable border included. */
export function drawPicture(map: PictureMap, look: GroundLook, size: number, overlay: Overlay = {}): Picture {
  const t = map.terrain;
  const N = Math.max(8, Math.min(MAX_PICTURE_SIDE, Math.round(size)));
  const frame = minimapFrame(t, [0, 0, 0, 0], N, true);
  const [left, top, W, H] = frame.box;
  const square0 = renderMinimap({ ...look, terrain: t, margins: [0, 0, 0, 0], objects: [], size: N, wholeMap: true, params: { groundNoise: 0, blurPasses: 0, groundBrightness: 1 } });
  const rgba = new Uint8ClampedArray(W * H * 4);
  const shade = shades(t);
  const [sx, sy] = frame.scale;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const from = ((y + top) * N + x + left) * 4, to = (y * W + x) * 4;
      // The corner the pixel lies at (the minimap's rule: a tile's south-west point colours the tile).
      const cx = Math.min(t.width - 1, Math.floor(x / sx)), cy = Math.min(t.height - 1, Math.floor((H - 1 - y) / sy));
      const k = shade[cy * t.width + cx];
      rgba[to] = clamp(square0[from] * k); rgba[to + 1] = clamp(square0[from + 1] * k); rgba[to + 2] = clamp(square0[from + 2] * k); rgba[to + 3] = 255;
    }
  }
  const toPixel = (wx: number, wy: number): [number, number] => { const [px, py] = frame.toPixel(wx, wy); return [px - left, py - top]; };

  const tint = overlay.tiles;
  if (tint) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const [wx, wy] = frame.toWorld(x + left + 0.5, y + top + 0.5);
        const tx = Math.floor((wx - t.offsetX) / 128), ty = Math.floor((wy - t.offsetY) / 128);
        if (tx < 0 || ty < 0 || tx >= tint.tilesX || ty >= tint.tilesY) continue;
        const c = maskRgb(tint.tiles[ty * tint.tilesX + tx]);
        if (!c) continue;
        const i = (y * W + x) * 4;
        for (let k = 0; k < 3; k++) rgba[i + k] = rgba[i + k] * (1 - TINT_ALPHA) + c[k] * TINT_ALPHA;
      }
    }
  }
  const dot = Math.min(4, Math.max(1, Math.round(Math.max(sx, sy) * 0.4)));
  for (const [list, rgb] of [[map.doodads, DOODAD_DOT], [map.units, UNIT_DOT]] as const) {
    for (const o of list) {
      const [px, py] = toPixel(o.position[0], o.position[1]);
      square(rgba, W, H, px, py, dot - 1, rgb);
    }
  }
  // A mark is a dark square with a coloured one inside: it shows over any ground.
  const side = Math.min(6, Math.max(3, Math.round(Math.max(sx, sy) * 0.5)));
  for (const m of overlay.marks ?? []) {
    const [px, py] = toPixel(m.x, m.y);
    square(rgba, W, H, px, py, side, [0, 0, 0]);
    square(rgba, W, H, px, py, side - 1, MARK_RGB[m.kind]);
  }
  return { width: W, height: H, rgba, toPixel };
}

/** The marks of the objects that differ: added and moved where they are now, removed where they were. */
export function marksOf(...diffs: ObjectDiff<PlacedFacts>[]): Mark[] {
  const out: Mark[] = [];
  for (const d of diffs) {
    for (const e of d.added) out.push({ kind: "added", x: e.position[0], y: e.position[1] });
    for (const e of d.removed) out.push({ kind: "removed", x: e.position[0], y: e.position[1] });
    for (const c of d.changed) out.push({ kind: "moved", x: c.now.position[0], y: c.now.position[1] });
  }
  return out;
}

const hex = (c: readonly number[]) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** What the differences came to, and the colours that mark them (the legend). */
export interface DiffSummary {
  /** Tiles that differ, per kind of change alone, in more than one kind, and in all. */
  tiles: { height: number; tile: number; cliff: number; water: number; mixed: number; total: number };
  /** Objects: added, removed, and moved or changed. */
  objects: { added: number; removed: number; moved: number; total: number };
  /** Per kind of placed object. */
  units: { added: number; removed: number; moved: number };
  doodads: { added: number; removed: number; moved: number };
  /** Why the terrain wasn't compared, or only in part. */
  note: string | null;
  /** True when nothing differs. */
  same: boolean;
  legend: { tiles: Record<string, string>; objects: Record<string, string> };
}

const count = (d: ObjectDiff<PlacedFacts>) => ({ added: d.added.length, removed: d.removed.length, moved: d.changed.length });

export function summarize(terrain: Pick<TerrainDiff, "counts" | "note"> | { error: string }, units: ObjectDiff<PlacedFacts>, doodads: ObjectDiff<PlacedFacts>): DiffSummary {
  const tiles = "error" in terrain ? { height: 0, tile: 0, cliff: 0, water: 0, mixed: 0, total: 0 } : { ...terrain.counts };
  const u = count(units), d = count(doodads);
  const objects = { added: u.added + d.added, removed: u.removed + d.removed, moved: u.moved + d.moved, total: 0 };
  objects.total = objects.added + objects.removed + objects.moved;
  const legend = {
    tiles: { ...Object.fromEntries(CHANGE_KINDS.map((k) => [k, hex(CHANGE_RGB[k])])), mixed: hex(CHANGE_RGB.mixed) },
    objects: { added: hex(MARK_RGB.added), removed: hex(MARK_RGB.removed), moved: hex(MARK_RGB.moved) },
  };
  const note = "error" in terrain ? `The terrain can't be compared: ${terrain.error}.` : terrain.note;
  return { tiles, objects, units: u, doodads: d, note, same: tiles.total === 0 && objects.total === 0 && !("error" in terrain), legend };
}
