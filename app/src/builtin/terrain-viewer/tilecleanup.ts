// The map's ground tile list: what uses each tile, and changing the list with the corners following
// (Tiles…: order, remove, clean up). A tile is in use where corners are painted with it, and also where a
// cliff is drawn with its cliff type: a cliff type (the w3e's cliff list, see cliffList) belongs to a ground tile, so
// a tile no corner shows can still be what a cliff is made of.

import { MAX_CLIFF_TYPES, cliffSlot, cliffTileType } from "../../lib/terrain/cliffs";
import { customTilesFlag } from "../../lib/terrain/tilesets";
import type { Terrain } from "../../lib/terrain/w3e";
import { cliffList, type CliffType } from "./cliffs";

/** Per ground tile (by index in the map's list): corners painted with it, and cliff tiles drawn with its cliff type. */
export interface TileUse { ground: number[]; cliffs: number[] }

/** What uses each of the map's ground tiles. A cliff tile is one whose corners aren't all on one layer and not all
 *  ramp (where planCliffs draws a cliff or ramp model); its type is cliffTileType's, as the renderer takes it, or the
 *  bottom-left rule's where that gives a type more tiles. */
export function tileUse(t: Terrain, types: ReadonlyMap<string, CliffType>): TileUse {
  const ground = t.groundTiles.map(() => 0), cliffs = t.groundTiles.map(() => 0);
  for (const c of t.corners) if (c.texture < ground.length) ground[c.texture]++;
  const list = cliffList(t, types);
  const owner = list.map((type) => (type ? t.groundTiles.indexOf(type.groundTile) : -1));
  // A type the bottom-left rule still draws tiles with counts as well (kept on the safe side: clifflist.ts cliffEntryUse).
  const old = cliffTypeUse(t, types, true);
  cliffTypeUse(t, types).forEach((n, type) => { if (owner[type] >= 0) cliffs[owner[type]] += Math.max(n, old[type] ?? 0); });
  return { ground, cliffs };
}

/** Cliff tiles drawn with each cliff type, by its number in the w3e's cliff list (cliffList): a tile as tileUse counts
 *  it (cliffTileType), an entry the game doesn't define meaning the first type (none when that one isn't
 *  defined either). No ground tile list is involved,
 *  so it is the same whatever the "custom tilesets" flag (Replace Cliff Type's counts). `bottomLeft`: the type of the
 *  tile's bottom-left corner instead, a 15 or a number past the list the first type (the rule Studio drew and counted
 *  by before cliffTileType; clifflist.ts keeps an entry it still counts). */
export function cliffTypeUse(t: Terrain, types: ReadonlyMap<string, CliffType>, bottomLeft = false): number[] {
  const list = cliffList(t, types), use = list.map(() => 0);
  if (!list.length) return use;
  const at = (x: number, y: number) => t.corners[y * t.width + x];
  for (let y = 0; y < t.height - 1; y++) {
    for (let x = 0; x < t.width - 1; x++) {
      const bl = at(x, y), cs = [bl, at(x, y + 1), at(x + 1, y + 1), at(x + 1, y)];
      if (cs.every((c) => c.layer === bl.layer) || cs.every((c) => c.ramp)) continue;
      const type = bottomLeft ? cliffSlot(bl.cliffTexture) : cliffTileType(t, x, y, list.length);
      if (list[type]) use[type]++;
      else if (list[0]) use[0]++;
    }
  }
  return use;
}

/** The ground tiles (CliffTypes.slk groundTile, then upperTile where it has one) of the cliff types cliffs are drawn
 *  with, once each, in the order of
 *  their first cliff tile, the tiles taken row by row from the south (y 0) and west to east: a tile as cliffTypeUse
 *  counts it. The World Editor's save adds those the ground list lacks at its end, in this order (we-compare
 *  cliff-ground-*, branch we-compare-9: a type only listed, or only on flat corners or on the top corners of cliff
 *  tiles, adds nothing; two types add the one met first from the south first, whatever their cliff list order;
 *  savedTerrain). The type is cliffTileType's: on ct-g.w3x, whose cliff tiles' bottom-left corners hold 15, the save
 *  appended Oaby, Osmb (COrd's ground and upper tile) and Ysqd (we-compare cliff-type-save-w3e, branch
 *  fix-cliff-type-rules). Empty when the game's cliff types aren't known. */
export function cliffGroundInUse(t: Terrain, types: ReadonlyMap<string, Pick<CliffType, "groundTile" | "upperTile">>): string[] {
  const list = t.cliffTiles.map((id) => types.get(id));
  const out: string[] = [];
  if (!list.length) return out;
  const at = (x: number, y: number) => t.corners[y * t.width + x];
  for (let y = 0; y < t.height - 1; y++) {
    for (let x = 0; x < t.width - 1; x++) {
      const bl = at(x, y), cs = [bl, at(x, y + 1), at(x + 1, y + 1), at(x + 1, y)];
      if (cs.every((c) => c.layer === bl.layer) || cs.every((c) => c.ramp)) continue;
      const type = list[cliffTileType(t, x, y, list.length)] ?? list[0];
      for (const ground of [type?.groundTile, type?.upperTile]) if (ground && ground !== "_" && !out.includes(ground)) out.push(ground);
    }
  }
  return out;
}

/** The tiles nothing uses, by index. */
export function unusedTiles(use: TileUse): number[] {
  return use.ground.flatMap((n, i) => (n === 0 && use.cliffs[i] === 0 ? [i] : []));
}

/** A removal of several tiles at once: the new list, and where each old index goes (a removed tile's to its
 *  replacement's new index). */
export interface RemovalPlan { tiles: string[]; map: (oldIndex: number) => number; removed: string[] }

/** Plans taking the tiles `remove` (indices) out of the list. A tile in use needs a replacement in `replace`
 *  (its index → the index of a tile that stays); its corners and cliffs get that one. A tile nothing uses needs
 *  none. Throws with what's wrong: at least one tile stays, and a replacement is a tile that stays. */
export function planRemoval(tiles: readonly string[], remove: readonly number[], replace: ReadonlyMap<number, number>, use: TileUse): RemovalPlan {
  const gone = new Set(remove);
  for (const i of gone) if (!Number.isInteger(i) || i < 0 || i >= tiles.length) throw new Error(`There is no ground tile ${i} in the map's list (0 to ${tiles.length - 1}).`);
  if (!gone.size) throw new Error("No ground tile to remove.");
  if (gone.size >= tiles.length) throw new Error("A map needs at least one ground tile: keep one.");
  const kept = tiles.map((_, i) => i).filter((i) => !gone.has(i));
  const newIndex = new Map(kept.map((old, i) => [old, i]));
  const to = new Map<number, number>();
  for (const i of gone) {
    const used = (use.ground[i] ?? 0) + (use.cliffs[i] ?? 0) > 0;
    const r = replace.get(i);
    if (r === undefined) {
      if (used) throw new Error(`${tiles[i]} is in use (${use.ground[i]} corners, ${use.cliffs[i]} cliff tiles): say which tile replaces it.`);
      to.set(i, 0);
      continue;
    }
    const n = newIndex.get(r);
    if (n === undefined) throw new Error(`${tiles[i]} can't be replaced by ${tiles[r] ?? r}: that one ${r >= 0 && r < tiles.length ? "is removed too" : "isn't in the list"}.`);
    to.set(i, n);
  }
  return {
    tiles: kept.map((i) => tiles[i]),
    map: (old) => to.get(old) ?? newIndex.get(old) ?? Math.min(old, kept.length - 1),
    removed: [...gone].sort((a, b) => a - b).map((i) => tiles[i]),
  };
}

/** Gives the terrain a new ground tile list: `map` takes each old index to its new one. Corners are repainted,
 *  cliff types follow (a type that stays keeps its cliffs; a removed one's cliffs take the cliff type of the tile
 *  that replaced its ground tile, else that of the corner's ground, else the first), the stored cliff list is the
 *  new ground list's cliff types in its order then the old entries whose ground tile wasn't removed (a mere reorder
 *  keeps the cliff list unchanged), and the custom tiles flag follows the list (`own`: the tileset's own
 *  list, see customTilesFlag). */
export function applyTileList(t: Terrain, tiles: readonly string[], map: (oldIndex: number) => number, types: ReadonlyMap<string, CliffType>, own: readonly string[] | undefined): void {
  const beforeGround = [...t.groundTiles], beforeCliffs = [...t.cliffTiles];
  const oldCliffs = cliffList(t, types);
  // The stored list: the cliff types of the new ground list in its order, then the old entries that don't belong to a
  // removed tile (types the game doesn't define, and those whose ground wasn't in the list).
  const byGround = new Map([...types.values()].map((c) => [c.groundTile, c.cliffID]));
  const derived = tiles.flatMap((g) => { const id = byGround.get(g); return id ? [id] : []; });
  const removed = new Set(beforeGround.filter((g) => !tiles.includes(g)));
  // A reorder (the same tiles, none added or removed) keeps the cliff list as it is: rebuilt from the ground order it
  // would bring back a cliff type the user removed in the Cliffs… panel.
  const reorder = tiles.length === beforeGround.length && [...tiles].sort().join() === [...beforeGround].sort().join();
  const cliffs = reorder ? beforeCliffs : [...derived,...beforeCliffs.filter((id) => !derived.includes(id) && !removed.has(types.get(id)?.groundTile ?? ""))];
  // Refused before anything changes: a list grown past what a corner can name (a list that long already may stay).
  if (cliffs.length > MAX_CLIFF_TYPES && cliffs.length > beforeCliffs.length) {
    throw new Error(`These ground tiles would make the cliff list ${cliffs.length} long (${cliffs.join(", ")}), but a corner can name only ${MAX_CLIFF_TYPES}: remove cliff types first.`);
  }
  t.groundTiles = [...tiles];
  t.cliffTiles = cliffs;
  const newCliffs = cliffList(t, types);
  const cliffOf = (tile: string | undefined) => newCliffs.findIndex((c) => !!c && c.groundTile === tile);
  for (const c of t.corners) {
    c.texture = map(c.texture);
    if (c.cliffTexture < 15 && oldCliffs.length) {
      const type = oldCliffs[c.cliffTexture];
      const same = type ? newCliffs.indexOf(type) : -1;
      const replaced = same < 0 && type ? cliffOf(tiles[map(beforeGround.indexOf(type.groundTile))]) : -1;
      c.cliffTexture = same >= 0 ? same : replaced >= 0 ? replaced : Math.max(0, cliffOf(tiles[c.texture]));
    }
  }
  t.customTilesetsRaw = customTilesFlag(t.groundTiles, own);
  t.customTilesets = t.customTilesetsRaw !== 0;
}
