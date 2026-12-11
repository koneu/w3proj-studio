// The visual map diff: what differs between an older state of the map (a git commit's files) and the map as the view
// holds it now. Pure: old and new terrain give one change mask per tile, old and new placed objects give the lists of
// added, removed and moved or changed ones. mapdifflayer.ts reads the old state and draws this.

import { doodadNumber } from "../../lib/terrain/dooversion";
import type { Corner, Terrain } from "../../lib/terrain/w3e";

/** The kinds of change a terrain tile can have, as bits of its mask. */
export const CHANGE = { height: 1, tile: 2, cliff: 4, water: 8 } as const;
export type ChangeKind = keyof typeof CHANGE;
export const CHANGE_KINDS = Object.keys(CHANGE) as ChangeKind[];

/** The colour of each kind (RGB), and of a tile with more than one kind: orange, blue, red, cyan, magenta. */
export const CHANGE_RGB: Record<ChangeKind | "mixed", [number, number, number]> = {
  height: [255, 160, 0], tile: [60, 130, 255], cliff: [235, 50, 50], water: [0, 220, 220], mixed: [235, 60, 235],
};

/** What the terrain part of the diff found. */
export interface TerrainDiff {
  /** One mask per tile of the current terrain (width - 1 by height - 1 of its corners), row by row. */
  tiles: Uint8Array;
  tilesX: number;
  tilesY: number;
  /** Tiles per kind of change alone, tiles with more than one kind, and all changed tiles. */
  counts: Record<ChangeKind | "mixed" | "total", number>;
  /** Set when the two maps differ in size and only the part they share was compared. */
  note: string | null;
}

/** What of a terrain the comparison reads. */
export type TerrainFacts = Pick<Terrain, "width" | "height" | "offsetX" | "offsetY" | "groundTiles" | "cliffTiles" | "corners">;

const TILE = 128;
const WATER_LEVEL = 0x3fff;
const name = (list: readonly string[], i: number) => list[i] ?? `#${i}`;

/** The kinds of change (a mask of CHANGE) between a corner as it was and as it is. A ground tile counts by its name, as
 *  the lists of two commits may be in another order; the corner's variation of it counts with it. */
export function cornerChange(was: Corner, wasTiles: TerrainFacts, now: Corner, nowTiles: TerrainFacts): number {
  let m = 0;
  if (was.rawHeight !== now.rawHeight) m |= CHANGE.height;
  if (name(wasTiles.groundTiles, was.texture) !== name(nowTiles.groundTiles, now.texture) || was.variation !== now.variation) m |= CHANGE.tile;
  if (was.layer !== now.layer || name(wasTiles.cliffTiles, was.cliffTexture) !== name(nowTiles.cliffTiles, now.cliffTexture)) m |= CHANGE.cliff;
  if (was.hasWater !== now.hasWater || (now.hasWater && (was.rawWater & WATER_LEVEL) !== (now.rawWater & WATER_LEVEL))) m |= CHANGE.water;
  return m;
}

/** The tiles of `now` that differ from `was`: a tile has a kind of change when any of its four corners does. Two maps of
 *  another size are compared where they overlap (they must start on the same tile grid); a corner with no partner is
 *  skipped. Null with the reason when the grids can't be lined up. */
export function diffTerrain(was: TerrainFacts, now: TerrainFacts): TerrainDiff | { error: string } {
  const dx = (now.offsetX - was.offsetX) / TILE, dy = (now.offsetY - was.offsetY) / TILE;
  if (!Number.isInteger(dx) || !Number.isInteger(dy)) return { error: "the old map starts at another place than a whole tile away from this one" };
  const tilesX = now.width - 1, tilesY = now.height - 1;
  if (tilesX < 1 || tilesY < 1) return { error: "this map has no tiles" };
  // The corner (x, y) of `now` is the corner (x + dx, y + dy) of `was`.
  const change = (x: number, y: number): number => {
    const ox = x + dx, oy = y + dy;
    if (x < 0 || y < 0 || x >= now.width || y >= now.height || ox < 0 || oy < 0 || ox >= was.width || oy >= was.height) return 0;
    return cornerChange(was.corners[oy * was.width + ox], was, now.corners[y * now.width + x], now);
  };
  const tiles = new Uint8Array(tilesX * tilesY);
  const counts = { height: 0, tile: 0, cliff: 0, water: 0, mixed: 0, total: 0 };
  const per = new Uint8Array(now.width * now.height);
  for (let y = 0; y < now.height; y++) for (let x = 0; x < now.width; x++) per[y * now.width + x] = change(x, y);
  for (let y = 0; y < tilesY; y++) {
    for (let x = 0; x < tilesX; x++) {
      const m = per[y * now.width + x] | per[y * now.width + x + 1] | per[(y + 1) * now.width + x] | per[(y + 1) * now.width + x + 1];
      if (!m) continue;
      tiles[y * tilesX + x] = m;
      counts.total++;
      const kinds = CHANGE_KINDS.filter((k) => m & CHANGE[k]);
      if (kinds.length === 1) counts[kinds[0]]++; else counts.mixed++;
    }
  }
  const same = was.width === now.width && was.height === now.height && !dx && !dy;
  const note = same ? null : `The map's size differs from the commit's (${was.width - 1} x ${was.height - 1} tiles, now ${tilesX} x ${tilesY}): only the part they share is compared.`;
  return { tiles, tilesX, tilesY, counts, note };
}

/** The colour a mask is drawn in. */
export function maskRgb(mask: number): [number, number, number] | null {
  if (!mask) return null;
  const kinds = CHANGE_KINDS.filter((k) => mask & CHANGE[k]);
  return CHANGE_RGB[kinds.length === 1 ? kinds[0] : "mixed"];
}

/** The tiles' picture over the ground: W x H pixels of RGBA, W = 4 x the tiles across (one pixel per pathing cell, the
 *  format of the other ground layers); a changed tile is a tinted square of 4 x 4 pixels. */
export function paintDiff(d: Pick<TerrainDiff, "tiles" | "tilesX" | "tilesY">, alpha = 0.6): Uint8Array {
  const W = d.tilesX * 4, H = d.tilesY * 4, rgba = new Uint8Array(W * H * 4), a = Math.round(alpha * 255);
  for (let ty = 0; ty < d.tilesY; ty++) {
    for (let tx = 0; tx < d.tilesX; tx++) {
      const c = maskRgb(d.tiles[ty * d.tilesX + tx]);
      if (!c) continue;
      for (let y = ty * 4; y < ty * 4 + 4; y++) {
        for (let x = tx * 4; x < tx * 4 + 4; x++) {
          const i = (y * W + x) * 4;
          rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = a;
        }
      }
    }
  }
  return rgba;
}

// ---- placed objects ----------------------------------------------------------------------------

/** What of a placed unit, item, doodad or destructable the comparison reads. */
export interface PlacedFacts {
  id: string;
  position: readonly number[];
  angle?: number;
  scale?: readonly number[];
  variation?: number;
  player?: number;
}

/** A creation number (editorId, a version-13 doodad's first trailer value) that identifies its object: not unset, not
 *  absent. */
export const hasNumber = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n !== 0xffffffff;

export interface ObjectDiff<T> {
  added: T[];
  removed: T[];
  /** Same object in both, with another place, type, facing, size, variation or owner; `moved`: another place. */
  changed: { was: T; now: T; moved: boolean }[];
}

const near = (a: number | undefined, b: number | undefined, eps: number) => (a === undefined || b === undefined ? a === b : Math.abs(a - b) <= eps);
const nearList = (a: readonly number[] | undefined, b: readonly number[] | undefined, eps: number) =>
  a === undefined || b === undefined ? a === b : a.length === b.length && a.every((v, i) => near(v, b[i], eps));

/** Whether two entries are the same object in the same state, and whether the place is what differs. Places count to a
 *  hundredth of a unit (the files keep them as 32-bit floats), angles and sizes to a ten-thousandth. A place is x and y:
 *  a unit's height follows the ground, so a hill raised under it isn't a move. */
function sameState(a: PlacedFacts, b: PlacedFacts): { same: boolean; moved: boolean } {
  const moved = !nearList(a.position.slice(0, 2), b.position.slice(0, 2), 0.01);
  const same = !moved && a.id === b.id && near(a.angle, b.angle, 1e-4) && nearList(a.scale, b.scale, 1e-4) && (a.variation ?? 0) === (b.variation ?? 0) && (a.player ?? 0) === (b.player ?? 0);
  return { same, moved };
}

const placeKey = (e: PlacedFacts) => `${e.id}@${Math.round(e.position[0] * 100)},${Math.round(e.position[1] * 100)}`;

/** The objects added, removed, and moved or changed between `was` and `now`. Entries are matched by creation number
 *  (`numberOf`); one without a usable number is matched by type and place with another that has none either, and is
 *  added or removed when no such partner is left; so is one whose number the other side lacks. A number used twice on
 *  its side identifies nothing: its entries match by type and place. */
export function diffObjects<T extends PlacedFacts>(was: readonly T[], now: readonly T[], numberOf: (e: T) => unknown): ObjectDiff<T> {
  const out: ObjectDiff<T> = { added: [], removed: [], changed: [] };
  const matched = (a: T, b: T) => { const { same, moved } = sameState(a, b); if (!same) out.changed.push({ was: a, now: b, moved }); };
  // A number identifies its object only once on its side; the entries of a number used twice match by place, like the ones without.
  const index = (list: readonly T[]) => {
    const m = new Map<number, T[]>();
    for (const e of list) { const n = numberOf(e); if (hasNumber(n)) (m.get(n) ?? m.set(n, []).get(n)!).push(e); }
    return m;
  };
  const wasBy = index(was), nowBy = index(now);
  const numbered = (e: T, by: Map<number, T[]>) => { const n = numberOf(e); return hasNumber(n) && by.get(n)!.length === 1; };
  const usedWas = new Set<T>(), usedNow = new Set<T>();
  for (const [n, nows] of nowBy) {
    const wases = wasBy.get(n);
    if (nows.length === 1 && wases?.length === 1) { matched(wases[0], nows[0]); usedWas.add(wases[0]); usedNow.add(nows[0]); }
  }
  // The rest without a usable number by type and place (two at one place are paired in order); one with a number of its
  // own and no partner of it is added or removed, even where another stands now.
  const free = new Map<string, T[]>();
  for (const e of was) if (!usedWas.has(e) && !numbered(e, wasBy)) (free.get(placeKey(e)) ?? free.set(placeKey(e), []).get(placeKey(e))!).push(e);
  for (const e of now) {
    if (usedNow.has(e)) continue;
    const partner = numbered(e, nowBy) ? undefined : free.get(placeKey(e))?.shift();
    if (partner) { usedWas.add(partner); matched(partner, e); } else out.added.push(e);
  }
  for (const e of was) if (!usedWas.has(e)) out.removed.push(e);
  return out;
}

/** The marks of added, removed and moved or changed objects (RGB; the legend of the view and of `w3proj diff-images`). */
export const MARK_RGB = { added: [61, 220, 74], removed: [255, 77, 77], moved: [255, 210, 31] } as const satisfies Record<string, readonly [number, number, number]>;
export type MarkKind = keyof typeof MARK_RGB;

/** What the whole-map comparison reads of a map's two placed-object files: the units and items, and the doodads and
 *  destructables. */
export interface PlacedLists<T extends PlacedFacts = PlacedFacts> { units: readonly T[]; doodads: readonly T[] }

/** Both kinds of placed object compared: units by their editor id, doodads by their creation number (what the terrain
 *  view's Compare with Commit and `w3proj diff-images` both ask). */
export function diffPlaced<T extends PlacedFacts>(was: PlacedLists<T>, now: PlacedLists<T>): { units: ObjectDiff<T>; doodads: ObjectDiff<T> } {
  return {
    units: diffObjects(was.units, now.units, (e) => (e as { editorId?: unknown }).editorId),
    doodads: diffObjects(was.doodads, now.doodads, (e) => doodadNumber(e as unknown as Record<string, unknown>)),
  };
}
