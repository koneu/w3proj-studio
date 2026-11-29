// What a random object of a random group stands for, as Cycle Random Groups draws it: a concrete model from the pool
// the id names (YYU3 a level 3 creep, YYB a neutral passive building, YiI2 a permanent level 2 item), with the
// question mark above it, as the World Editor draws it (we-drive 2026-11-28, random-group-special.w3m). The game's
// own tables decide the pools, with the map's own object data on top (we-drive, 2026-11-29, make-pools.mjs, SD):
// - the map's custom units and buildings are drawn: a custom creep of level 20 (ulev) in YYUD, a custom neutral
//   building (Neutral Building - Shows Minimap Icon on) in YYB, as their own models; a custom unit of a playable race
//   (urac) or a building without the icon is not;
// - an item's level in the pool is its Level (Unclassified), ilvo (oldLevel in ItemData.slk), not Level: the
//   game's permanent items of Level 3 are in no level's pool but their oldLevel's, and a custom item whose Level (ilev)
//   was changed stays at its base's ilvo; its class (icla) and Include As Random Choice (iprn) count as set;
// - a random item with an equipment type or a tag (the "Z" ids of a drop table) is drawn as no item at all, only the
//   question mark.

import { ITEM_CLASSES, parseRandomId } from "../objects/randomids";

/** A unit of the game's tables, with what the pools go by. */
export interface PoolUnit { id: string; race: string; building: boolean; level: number; minimapIcon: boolean }
/** An item of the game's tables. `level`: its Level (Unclassified), see above. `itemClass`: an index into ITEM_CLASSES
 *  (1 and up; 0 stands for none known). */
export interface PoolItem { id: string; level: number; itemClass: number; pickRandom: boolean }
export interface RandomPools { units: readonly PoolUnit[]; items: readonly PoolItem[] }

const PLAYABLE_RACES = new Set(["human", "orc", "undead", "nightelf"]);
/** A neutral passive building: a building that shows a minimap icon and isn't of a playable race. */
export const neutralBuilding = (u: PoolUnit): boolean => u.building && u.minimapIcon && !PLAYABLE_RACES.has(u.race);

/** An object of a map's (or campaign's) object data file: a custom one (`id`, from `base`) or a changed original. */
interface MapObject { id?: string; base: string; mods?: { field?: string; value?: unknown }[]; sets?: { mods: { field?: string; value?: unknown }[] }[] }
/** A map's object data file of one kind (w3u, w3t), as its project JSON (builtin/terrain-viewer ObjectArt). */
export interface MapObjectFile { kind: string; original?: MapObject[]; custom?: MapObject[] }

const flag = (v: unknown): boolean => v === true || String(v).trim() === "1";
const whole = (v: unknown, otherwise: number): number => { const n = Number(v); return Number.isFinite(n) ? n : otherwise; };

/** The pools with a map's object data applied, files in the order they apply (later ones win): a custom object starts as
 *  its base's entry (one whose base isn't known is left out), and the fields that decide a pool are taken from what
 *  the map sets. */
export function withMapObjects(pools: RandomPools, files: readonly MapObjectFile[]): RandomPools {
  const units = new Map(pools.units.map((u) => [u.id, u]));
  const items = new Map(pools.items.map((i) => [i.id, i]));
  for (const f of files) {
    if (f.kind !== "w3u" && f.kind !== "w3t") continue;
    for (const o of [...(f.original ?? []), ...(f.custom ?? [])]) {
      const id = o.id ?? o.base;
      const mods = [...(o.mods ?? []), ...(o.sets ?? []).flatMap((x) => x.mods)];
      const value = (field: string) => mods.filter((m) => m.field === field).at(-1)?.value;
      const set = (field: string) => mods.some((m) => m.field === field);
      if (f.kind === "w3u") {
        const base = units.get(id) ?? units.get(o.base);
        if (!base) continue;
        units.set(id, {
          ...base, id,
          race: set("urac") ? String(value("urac")).trim().toLowerCase() : base.race,
          building: set("ubdg") ? flag(value("ubdg")) : base.building,
          level: set("ulev") ? whole(value("ulev"), -2) : base.level,
          minimapIcon: set("unbm") ? flag(value("unbm")) : base.minimapIcon,
        });
      } else {
        const base = items.get(id) ?? items.get(o.base);
        if (!base) continue;
        items.set(id, {
          ...base, id,
          level: set("ilvo") ? whole(value("ilvo"), -2) : base.level,
          itemClass: set("icla") ? itemClassOf(String(value("icla"))) : base.itemClass,
          pickRandom: set("iprn") ? flag(value("iprn")) : base.pickRandom,
        });
      }
    }
  }
  return { units: [...units.values()], items: [...items.values()] };
}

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
  if (r.kind === "building") return pools.units.filter(neutralBuilding).map((u) => u.id);
  // The editor draws no item for a random item with an equipment type or a tag (see the top).
  if (r.equipment !== undefined || r.tag !== undefined) return [];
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
