// The pools Cycle Random Groups draws random objects from (lib/terrain/randompool.ts): the game's tables, with the
// map's own object data on top.

import type { W3Api } from "../../extensions/api";
import { loadKind } from "../../lib/objects/metadata";
import { itemClassOf, withMapObjects, type RandomPools } from "../../lib/terrain/randompool";
import { mapObjectData } from "./projectfiles";

/** The game's units and items as the pools see them. An item's level is its `ilvo` (Level (Unclassified)), as the
 *  World Editor's pools have it (randompool.ts). */
export async function loadGamePools(w3: W3Api): Promise<RandomPools> {
  const [units, items] = await Promise.all([loadKind(w3, "w3u"), loadKind(w3, "w3t")]);
  const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? n : -2; };
  const unit = (id: string, field: string) => { const f = units.fieldById.get(field); return (f && units.defaultValue(id, f, 0)) ?? ""; };
  const item = (id: string, field: string) => { const f = items.fieldById.get(field); return (f && items.defaultValue(id, f, 0)) ?? ""; };
  return {
    units: units.baseIds.map((id) => ({
      id, race: unit(id, "urac").trim().toLowerCase(), building: unit(id, "ubdg").trim() === "1", level: num(unit(id, "ulev")), minimapIcon: unit(id, "unbm").trim() === "1",
    })),
    items: items.baseIds.map((id) => ({ id, level: num(item(id, "ilvo")), itemClass: itemClassOf(item(id, "icla")), pickRandom: item(id, "iprn").trim() === "1" })),
  };
}

/** The pools of the map as it is now: `game` with the saved object data of the project on top. `key` tells the map's
 *  object data apart from another's, to know when the pools are to be made again. */
export async function loadRandomPools(w3: W3Api, game: RandomPools): Promise<{ pools: RandomPools; key: string }> {
  const { art } = await mapObjectData(w3);
  const files = art.filter((f) => f.kind === "w3u" || f.kind === "w3t");
  return { pools: withMapObjects(game, files), key: JSON.stringify(files) };
}
