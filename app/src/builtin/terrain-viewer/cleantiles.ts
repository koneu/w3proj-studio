// The Terrain tab's tile clean-up as one change (the AI tool clean_up_tiles): unused ground tiles, tiles replaced by
// others, and unused cliff types out of the map's lists.

import type { Terrain } from "../../lib/terrain/w3e";
import type { CliffType } from "./cliffs";
import { applyCliffRemoval, cliffEntryUse, planCliffRemoval } from "./clifflist";
import { applyTileList, planRemoval, tileUse, unusedTiles } from "./tilecleanup";

/** What a tile clean-up (the AI tool clean_up_tiles) removes, and the lists afterwards. */
export interface TileCleanup {
  removedTiles: string[];
  /** Tiles in use that were removed too, and the tile their corners and cliffs got. */
  replaced: { tile: string; by: string; corners: number; cliffTiles: number }[];
  removedCliffTypes: string[];
  groundTiles: string[];
  cliffTypes: string[];
}

/** The Terrain tab's tile clean-up on `t`, which it changes: with `tiles` the ground tiles nothing uses (tileUse; a
 *  list nothing uses at all keeps its first), and the tiles of `replace` (id → id of a tile that stays), whose corners
 *  and cliffs get the replacement, as Clean up… does (planRemoval, applyTileList); then with `cliffs` the cliff list's
 *  entries nothing uses (no corner names one, no cliff is drawn with it and none was by the bottom-left rule:
 *  cliffEntryUse), as the Cliffs… panel
 *  removes them, one entry always staying. Throws with the reason before anything changes. `own`: the tileset's own
 *  ground list (the custom tiles flag, see applyTileList). */
export function cleanUpTiles(t: Terrain, types: ReadonlyMap<string, CliffType>, opts: { tiles: boolean; cliffs: boolean; replace: ReadonlyMap<string, string> }, own: readonly string[] | undefined): TileCleanup {
  const out: TileCleanup = { removedTiles: [], replaced: [], removedCliffTypes: [], groundTiles: [], cliffTypes: [] };
  const index = (id: string) => {
    const i = t.groundTiles.indexOf(id);
    if (i < 0) throw new Error(`${id} isn't one of the map's ground tiles (${t.groundTiles.join(", ")}).`);
    return i;
  };
  const replace = new Map<number, number>();
  for (const [from, to] of opts.replace) replace.set(index(from), index(to));
  const use = tileUse(t, types);
  // A tile another one goes to stays, used or not.
  const targets = new Set(replace.values());
  const unused = opts.tiles ? unusedTiles(use).filter((i) => !targets.has(i)) : [];
  const remove = new Set([...(unused.length === t.groundTiles.length ? unused.slice(1) : unused), ...replace.keys()]);
  if (remove.size) {
    const plan = planRemoval(t.groundTiles, [...remove], replace, use);
    const before = [...t.groundTiles];
    for (const [from, to] of replace) out.replaced.push({ tile: before[from], by: before[to], corners: use.ground[from] ?? 0, cliffTiles: use.cliffs[from] ?? 0 });
    applyTileList(t, plan.tiles, plan.map, types, own);
    out.removedTiles = plan.removed;
  }
  if (opts.cliffs) {
    // From the end: an entry's removal renumbers only those after it.
    for (let i = t.cliffTiles.length - 1; i >= 0 && t.cliffTiles.length > 1; i--) {
      const u = cliffEntryUse(t, types);
      if ((u.corners[i] ?? 0) + (u.tiles[i] ?? 0) + (u.bottomLeft?.[i] ?? 0) > 0) continue;
      const plan = planCliffRemoval(t.cliffTiles, i, undefined, u);
      applyCliffRemoval(t, plan);
      out.removedCliffTypes.unshift(plan.removed);
    }
  }
  out.groundTiles = [...t.groundTiles];
  out.cliffTypes = [...t.cliffTiles];
  return out;
}
