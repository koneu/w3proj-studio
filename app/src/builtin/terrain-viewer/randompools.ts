// The pools Cycle Random Groups draws random objects from (lib/terrain/randompool.ts), read from the game's tables.

import type { W3Api } from "../../extensions/api";
import { loadKind } from "../../lib/objects/metadata";
import { itemClassOf, type RandomPools } from "../../lib/terrain/randompool";

const PLAYABLE_RACES = new Set(["human", "orc", "undead", "nightelf"]);

/** The game's units and items as the pools see them (the map's own object changes aren't part of it). */
export async function loadRandomPools(w3: W3Api): Promise<RandomPools> {
  const [units, items] = await Promise.all([loadKind(w3, "w3u"), loadKind(w3, "w3t")]);
  const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? n : -2; };
  const unit = (id: string, field: string) => { const f = units.fieldById.get(field); return (f && units.defaultValue(id, f, 0)) ?? ""; };
  const item = (id: string, field: string) => { const f = items.fieldById.get(field); return (f && items.defaultValue(id, f, 0)) ?? ""; };
  return {
    units: units.baseIds.map((id) => {
      const race = unit(id, "urac").trim().toLowerCase(), building = unit(id, "ubdg").trim() === "1";
      return { id, race, building, level: num(unit(id, "ulev")), neutralBuilding: building && unit(id, "unbm").trim() === "1" && !PLAYABLE_RACES.has(race) };
    }),
    items: items.baseIds.map((id) => ({ id, level: num(item(id, "ilev")), itemClass: itemClassOf(item(id, "icla")), pickRandom: item(id, "iprn").trim() === "1" })),
  };
}
