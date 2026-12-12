// Pure parts of the AI object tools (remove_objects, fill_forest, place_objects warnings, fill_rows): what they pick,
// thin and count, apart from the editor, so tests call the same code the tools do.

import { inArea, isKeptClear, type Area, type KeepClear } from "../../lib/terrain/area";

/** A place's twin: the map turned half round its middle. */
const twinAt = (x: number, y: number, whole: Area): [number, number] => [whole.left + whole.right - x, whole.bottom + whole.top - y];

export interface Removable { id: string; position: readonly number[]; player?: number }
export type RemoveFilter = "trees" | "blocking";
export const REMOVE_FILTERS: readonly RemoveFilter[] = ["trees", "blocking"];

/** The ids a remove call names: `id` (one) and `ids` (several), checked. Null when it names none. */
export function removeIds(id: unknown, ids: unknown): string[] | null {
  if (id !== undefined && typeof id !== "string") throw new Error("id must be a type of four characters.");
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === "string" && i.length === 4))) throw new Error("ids must list types of four characters.");
  const all = [...(typeof id === "string" ? [id] : []), ...((ids as string[] | undefined) ?? [])];
  return all.length ? [...new Set(all)] : null;
}

/** `filter` as a tool gave it, checked. */
export function removeFilterOf(filter: unknown): RemoveFilter | null {
  if (filter === undefined) return null;
  if (!REMOVE_FILTERS.includes(filter as RemoveFilter)) throw new Error(`filter must be one of: ${REMOVE_FILTERS.join(", ")}.`);
  return filter as RemoveFilter;
}

/**
 * What remove_objects takes out by id, owner, area and kind. With `whole` (mirror) an object also goes when its twin
 * lies in the area: the area and its twin are cleared by one test on the object's own place, so the same objects go on
 * both sides, and a place on the line between the two goes once. `here` counts those in the area itself, `there`
 * those taken for its twin's sake only.
 */
export function selectRemovals<T extends Removable>(list: readonly T[], o: {
  ids?: readonly string[] | null; player?: number; area?: Area | null; whole?: Area | null; matches?: (e: T) => boolean;
  /** Whether a place is in the area, when it is a polygon or a path (lib/terrain/shapes.ts inShape); else the rectangle. */
  contains?: (x: number, y: number) => boolean;
}): { gone: Set<T>; here: number; there: number } {
  const gone = new Set<T>();
  let here = 0, there = 0;
  for (const e of list) {
    if (o.ids && !o.ids.includes(e.id)) continue;
    if (typeof o.player === "number" && e.player !== o.player - 1) continue;
    if (o.matches && !o.matches(e)) continue;
    const [x, y] = e.position;
    if (o.area) {
      const area = o.area, inside = o.contains ?? ((px: number, py: number) => inArea(px, py, area));
      const direct = inside(x, y);
      if (!direct && !(o.whole && inside(...twinAt(x, y, o.whole)))) continue;
      if (direct) here++; else there++;
    }
    gone.add(e);
  }
  return { gone, here, there };
}

/** The twin of a reserved place (as reserve_area's mirror keeps it), for a map `whole`. */
export function twinKeep<P extends KeepClear>(place: P, whole: Area): P {
  // `whole`: the area whose middle the twin turns around (the map's, or the playable area's with mirrorCentre).
  if ("points" in place) return { ...place, points: place.points.map(([x, y]) => twinAt(x, y, whole)) } as P;
  const [right, top] = twinAt(place.left, place.bottom, whole), [left, bottom] = twinAt(place.right, place.top, whole);
  return { ...place, left, bottom, right, top } as P;
}

/** The words for a doodad or destructable put on a reserved area with ignoreReserved. */
export const reservedWarning = (id: string, x: number, y: number, area: string) =>
  `${id} at ${Math.round(x)}, ${Math.round(y)} stands on the reserved area "${area}" (placed because ignoreReserved is on).`;

/** The warnings for objects put on reserved places with ignoreReserved: one each, the first `show` told in full. */
export function reservedWarnings(placed: readonly { id: string; x: number; y: number }[], reserved: readonly (KeepClear & { name: string })[], show = 20): { count: number; warnings: string[] } {
  const warnings: string[] = [];
  let count = 0;
  for (const p of placed) {
    const on = reserved.find((r) => isKeptClear(p.x, p.y, [r]));
    if (!on) continue;
    count++;
    if (warnings.length < show) warnings.push(reservedWarning(p.id, p.x, p.y, on.name));
  }
  return { count, warnings };
}

/** Spots split by whether they lie in water: `inWater(x, y)` true. */
export function splitWater<T extends { x: number; y: number }>(spots: readonly T[], inWater: (x: number, y: number) => boolean): { dry: T[]; wet: number } {
  const dry = spots.filter((s) => !inWater(s.x, s.y));
  return { dry, wet: spots.length - dry.length };
}

/**
 * Thins forest spots to about `target`, or to the share `keep` (0 to 1) of them: spots drop at random, and with `twin`
 * a spot and its twin stay or go together, so a mirrored forest stays alike on both halves. A spot whose twin isn't
 * one of the spots stands alone. Never more than `target`.
 */
export function thinSpots<T extends { x: number; y: number }>(spots: readonly T[], o: { target?: number; keep?: number }, random: () => number, twin?: (x: number, y: number) => [number, number]): T[] {
  const want = o.target !== undefined ? o.target : o.keep !== undefined ? Math.round(spots.length * o.keep) : spots.length;
  if (want >= spots.length) return [...spots];
  const key = (x: number, y: number) => `${Math.round(x)},${Math.round(y)}`;
  const at = new Map(spots.map((s) => [key(s.x, s.y), s]));
  const used = new Set<T>(), groups: T[][] = [];
  for (const s of spots) {
    if (used.has(s)) continue;
    used.add(s);
    const other = twin ? at.get(key(...twin(s.x, s.y))) : undefined;
    if (other && !used.has(other)) { used.add(other); groups.push([s, other]); } else groups.push([s]);
  }
  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [groups[i], groups[j]] = [groups[j], groups[i]];
  }
  const out: T[] = [];
  for (const g of groups) if (out.length + g.length <= want) out.push(...g);
  // Back in their own order, as the plan gave them.
  const kept = new Set(out);
  return spots.filter((s) => kept.has(s));
}

/** `count` (a target number of trees) and `keep` (a share) as fill_forest was given them, checked. */
export function thinningOf(count: unknown, keep: unknown): { target?: number; keep?: number } {
  if (count !== undefined && keep !== undefined) throw new Error("Give targetCount or thin, not both.");
  if (count !== undefined && !(typeof count === "number" && Number.isInteger(count) && count >= 1)) throw new Error("targetCount must be a whole number, 1 or more.");
  if (keep !== undefined && !(typeof keep === "number" && keep > 0 && keep <= 1)) throw new Error("thin must be above 0, at most 1: the share of the trees to keep.");
  return { ...(count !== undefined ? { target: count as number } : {}), ...(keep !== undefined ? { keep: keep as number } : {}) };
}
