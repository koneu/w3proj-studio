// What a random object of a random group stands for, as Cycle Random Groups draws it: a concrete model from the pool
// the id names (YYU3 a level 3 creep, YYB a neutral passive building, YiI2 a permanent level 2 item), with the
// question mark above it, as the World Editor draws it (we-drive 2026-11-28, random-group-special.w3m). The game's
// own tables decide the pools; the pools here follow the game's rules (ChooseRandomCreep, ChooseRandomNPBuilding,
// ChooseRandomItemEx) but were not compared against the editor's pick lists, and the map's own object changes are
// not part of them.

import { ITEM_CLASSES, parseRandomId } from "../objects/randomids";

/** A unit of the game's tables, with what the pools go by. */
export interface PoolUnit { id: string; race: string; building: boolean; level: number; neutralBuilding: boolean }
/** An item of the game's tables. `itemClass`: an index into ITEM_CLASSES (1 and up; 0 stands for none known). */
export interface PoolItem { id: string; level: number; itemClass: number; pickRandom: boolean }
export interface RandomPools { units: readonly PoolUnit[]; items: readonly PoolItem[] }

/** The class of an item table's `class` value ("Permanent", "PowerUp", "Power Up"…): an index into ITEM_CLASSES, 0 for none. */
export function itemClassOf(value: string | undefined): number {
  const v = (value ?? "").toLowerCase().replace(/[^a-z]/g, "");
  return Math.max(0, ITEM_CLASSES.findIndex((c, i) => i > 0 && c.label.toLowerCase().replace(/[^a-z]/g, "") === v));
}

/** The ids a random object's id stands for in `pools`: a creep (a neutral hostile unit of the creeps' race that isn't a
 *  building or a hero, of the level unless any), a neutral passive building, or an item of the level and class that
 *  can be picked at random. Empty for an id that isn't a random object, or an empty pool. */
export function randomPool(randomId: string, pools: RandomPools): string[] {
  const r = parseRandomId(randomId);
  if (!r) return [];
  if (r.kind === "creep") {
    return pools.units.filter((u) => u.race === "creeps" && !u.building && !/^[A-Z]/.test(u.id) && (r.level < 0 || u.level === r.level)).map((u) => u.id);
  }
  if (r.kind === "building") return pools.units.filter((u) => u.neutralBuilding).map((u) => u.id);
  return pools.items.filter((i) => i.pickRandom && (r.level < 0 || i.level === r.level) && (r.itemClass === 0 || i.itemClass === r.itemClass)).map((i) => i.id);
}

/** One of `ids` by `seed` (stable for the same seed: an object keeps its model while nothing cycles), undefined when empty. */
export function pickFromPool(ids: readonly string[], seed: string): string | undefined {
  if (!ids.length) return undefined;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return ids[(h >>> 0) % ids.length];
}

/** Whether an id of a random group's line is a random object (a pool to draw from) rather than a plain type. */
export const isRandomLine = (id: string | undefined): boolean => id !== undefined && parseRandomId(id) !== undefined;
