// The Drop Tables overview as plain data: one row per drop of every placed creep, every placed object that drops
// something and every map item table, grouped by creep camp (as the Analysis layers find them), with the expected number
// of items and gold per camp and for the map, and, on a melee map, the marks the melee guide's rules give. No page and no
// game data in here: the tab (dropoverviewtab.ts) and the MCP tool list_drops (dropoverviewdata.ts) both read their facts
// and call overview(), so they give the same rows and marks. Sorting and filtering of the rows are here too.

import { parseRandomId } from "../../lib/objects/randomids";
import { campGroups } from "./clusters";
import { NEUTRAL_HOSTILE, isEmptyItem } from "./dropsview";
import { CAMP_RANKS } from "./fairness";
import type { DropItem, Drops } from "./unitprops";

/** A placed object that can drop items, as the overview reads it. */
export interface OverviewUnit {
  /** Whatever names this object to the caller (the tab maps it back to the placed entry). */
  ref: string;
  id: string;
  name: string;
  /** A unit or building (owned by a player), or a destructable. */
  kind: "unit" | "destructable";
  x: number;
  y: number;
  /** From 0; absent for a destructable. */
  player?: number;
  owner: string;
  /** The unit's level as a camp counts it; absent when unknown. */
  level?: number;
  drops: Drops;
}

export interface OverviewTable { number: number; name: string; sets: DropItem[][] }

/** What the overview needs to know of items, from the game's and the map's item data. All may answer undefined. */
export interface ItemFacts {
  name(id: string): string | undefined;
  /** A fixed item's gold cost. */
  gold(id: string): number | undefined;
  /** A fixed item's level. */
  level(id: string): number | undefined;
  /** The average gold cost of the items a random item of this class (0 any, 1 Permanent …, as randomids.ts ITEM_CLASSES)
   *  and level (-1 any) can be; undefined when not known. */
  randomGold(itemClass: number, level: number): number | undefined;
}

export interface OverviewInput {
  units: readonly OverviewUnit[];
  /** The map's item tables; null when war3map.w3i couldn't be read. */
  tables: readonly OverviewTable[] | null;
  /** The start locations (for mirrored camps). */
  starts: readonly (readonly [number, number])[];
  /** Whether the map is a melee map (the w3i's flag); null when that isn't known. Marks are given only when true. */
  melee: boolean | null;
  items: ItemFacts;
}

// ---- the melee rules ----------------------------------------------------------------------------

/** How far a drop's level may be from the guide's levels for the camp's total level before it is marked. */
export const LEVEL_TOLERANCE = 1;

/** The melee guide's "Item drops" table: a camp's total level range and the item levels it drops. */
export const GUIDE_DROPS: readonly { from: number; to: number; levels: readonly number[] }[] = [
  { from: 3, to: 8, levels: [1] }, { from: 8, to: 11, levels: [2] }, { from: 11, to: 14, levels: [1, 2] },
  { from: 14, to: 17, levels: [1, 3] }, { from: 18, to: 21, levels: [2, 4] }, { from: 21, to: 23, levels: [2, 5] }, { from: 23, to: 26, levels: [2, 6] },
];

/** The item levels the guide gives a camp of this total level: the rows it falls in, the nearest row outside the table. */
export function guideLevels(total: number): number[] {
  const rows = GUIDE_DROPS.filter((r) => total >= r.from && total <= r.to);
  const use = rows.length ? rows : [total < GUIDE_DROPS[0].from ? GUIDE_DROPS[0] : GUIDE_DROPS[GUIDE_DROPS.length - 1]];
  return [...new Set(use.flatMap((r) => r.levels))].sort((a, b) => a - b);
}

export type MarkRule = "owner" | "fixed item" | "drop level" | "powerup level" | "no drop" | "set total" | "mirrored camps";
export interface Mark { rule: MarkRule; text: string }

/** Each rule as the view lists it when it applies them. */
export const RULES: readonly { rule: MarkRule; text: string }[] = [
  { rule: "owner", text: "Drops belong to creeps (Neutral Hostile): a drop on a unit of another owner is marked." },
  { rule: "fixed item", text: "A creep drops a random item of a level and class, never a hand-picked item (melee guide, Item drops)." },
  { rule: "drop level", text: `A random item's level is within ${LEVEL_TOLERANCE} of a level the guide's table gives for the camp's total level (3 to 8: 1; 8 to 11: 2; 11 to 14: 1, 2; 14 to 17: 1, 3; 18 to 21: 2, 4; 21 to 23: 2, 5; 23 to 26: 2, 6), and not Any level.` },
  { rule: "powerup level", text: "Power-ups exist at levels 1 and 2 only." },
  { rule: "no drop", text: "A creep camp drops something (check_melee's drops rule: every measured camp does)." },
  { rule: "set total", text: "The chances of a set add up to 100: less leaves a chance of nothing, more makes the game pick by shares." },
  { rule: "mirrored camps", text: `Camps at the same rank of straight distance from each start (the ${CAMP_RANKS} nearest) drop alike; the Fairness Report ranks by walking distance.` },
];

// ---- rows ---------------------------------------------------------------------------------------

export interface DropRow {
  /** Unique within an overview. */
  key: string;
  /** A unit's (or destructable's) `ref`; "table:<number>" for a row of a map item table. */
  ref: string;
  source: "unit" | "table";
  /** The group it is in: a camp's or a table's title, else the object's name. */
  group: string;
  groupKey: string;
  /** Who drops: the unit's name, or the table's name. */
  who: string;
  /** The unit's level (a creep's or hero's). */
  level?: number;
  owner?: string;
  x?: number;
  y?: number;
  /** The object drops from this map item table (its rows are the table's sets, read here); absent for own sets. */
  via?: number;
  /** The set's number from 1; 0 for a row that has no set (nothing drops, a table that isn't in the map). */
  set: number;
  /** The item's place in its set from 0; -1 for a row with no item. */
  index: number;
  itemId: string;
  /** The item's name, or the random item in words ("any Permanent level 3"). */
  item: string;
  /** A random item: its class ("any class" for Any Class) and level (-1 any); fixed: the item's own, when known. */
  random: boolean;
  itemClass?: string;
  itemLevel?: number;
  chance?: number;
  /** What the set's chances add up to. */
  setTotal?: number;
  /** Own sets of a placed object: the chance, the item and a random item's class and level can be edited in place. */
  editable: boolean;
  marks: Mark[];
}

export interface GroupSummary {
  key: string;
  title: string;
  kind: "camp" | "object" | "table";
  /** A camp's total level and its strongest creep's. */
  level?: number;
  strongest?: number;
  centre?: [number, number];
  creeps?: number;
  /** How many of its objects drop something. */
  droppers: number;
  expectedItems: number;
  /** Gold of the items expected, where their cost is known; null when none is. */
  expectedGold: number | null;
  /** Items whose cost isn't known (left out of the gold). */
  unpriced: number;
  /** The refs of its objects (for showing them). */
  refs: string[];
  marks: Mark[];
}

export interface Overview {
  /** Whether marks were given (a melee map). */
  marked: boolean;
  melee: boolean | null;
  rules: readonly { rule: MarkRule; text: string }[];
  rows: DropRow[];
  groups: GroupSummary[];
  total: { expectedItems: number; expectedGold: number | null; unpriced: number; droppers: number; camps: number; marked: number };
  /** Plain statements: no drops, a table that isn't in the map, tables not readable. */
  notes: string[];
}

const hostile = (u: OverviewUnit) => u.kind === "unit" && u.player === NEUTRAL_HOSTILE;
const round = (n: number) => Math.round(n * 100) / 100;
/** "Level 2 / Permanent" pieces of a random item id; undefined for a fixed item. */
function randomOf(id: string): { itemClass: number; level: number; text: string; cls: string } | undefined {
  const r = parseRandomId(id);
  if (!r || r.kind !== "item") return undefined;
  const cls = CLASS_NAMES[r.itemClass] ?? "any class";
  const filter = [r.equipment === undefined ? "" : EQUIPMENT[r.equipment] ?? "", r.tag === undefined ? "" : TAGS[r.tag] ?? ""].filter(Boolean);
  const text = `any ${cls} ${r.level < 0 ? "any level" : `level ${r.level}`}${filter.length ? ` (${filter.join(", ")})` : ""}`;
  return { itemClass: r.itemClass, level: r.level, text, cls };
}
const CLASS_NAMES = ["class", "Permanent", "Charged", "Power Up", "Artifact", "Purchasable", "Campaign", "Miscellaneous"];
const EQUIPMENT = ["no equipment type", "Head", "Chest", "Gloves", "Boots", "Ring", "Primary", "Offhand", "Trinket"];
const TAGS = ["undefined tag", "Droppable", "Quest Reward", "Boss Drop", "Secret", "Puzzle", "World", "Shop"];

/** The overview of a map's drops. */
export function overview(input: OverviewInput): Overview {
  const { items } = input;
  const marked = input.melee === true;
  const tables = input.tables ?? [];
  const tableOf = new Map(tables.map((t) => [t.number, t]));
  const notes: string[] = [];
  if (input.tables === null) notes.push("The map's item tables couldn't be read (war3map.w3i): rows that use a table are left out.");
  const rows: DropRow[] = [];
  const groups: GroupSummary[] = [];

  // Camps: neutral hostile creeps standing together (clusters.ts, as the melee check and the Analysis layers find them).
  const creeps = input.units.filter(hostile);
  const camps = campGroups(creeps, (u) => [u.x, u.y]).map((list, i) => {
    const known = list.map((u) => u.level).filter((l): l is number => l !== undefined);
    return {
      list, title: `Camp ${i + 1}`, key: `camp:${i}`, total: known.reduce((a, b) => a + b, 0), strongest: known.length ? Math.max(...known) : 0,
      centre: [list.reduce((n, u) => n + u.x, 0) / list.length, list.reduce((n, u) => n + u.y, 0) / list.length] as [number, number],
    };
  });
  // North first, then west (as the Item Drops tab numbers them): rows of 1024 so a camp a little lower keeps its place.
  camps.sort((a, b) => Math.floor(b.centre[1] / 1024) - Math.floor(a.centre[1] / 1024) || a.centre[0] - b.centre[0]);
  camps.forEach((c, i) => { c.title = `Camp ${i + 1}`; c.key = `camp:${i}`; });
  const campOf = new Map<OverviewUnit, (typeof camps)[number]>();
  for (const c of camps) for (const u of c.list) campOf.set(u, c);

  const stat = new Map<string, { items: number; gold: number; priced: boolean; unpriced: number; droppers: Set<string> }>();
  const statOf = (key: string) => { let s = stat.get(key); if (!s) stat.set(key, s = { items: 0, gold: 0, priced: false, unpriced: 0, droppers: new Set() }); return s; };

  /** The rows of a set's items; adds the set's expected items and gold to `into`. */
  const setRows = (set: readonly DropItem[], k: number, base: Omit<DropRow, "key" | "set" | "index" | "itemId" | "item" | "random" | "chance" | "setTotal" | "itemClass" | "itemLevel" | "marks" | "editable">, keyOf: string, into: ReturnType<typeof statOf> | null, editable: boolean): DropRow[] => {
    const total = set.reduce((s, it) => s + it.chance, 0), whole = Math.max(100, total);
    const out: DropRow[] = [];
    set.forEach((it, j) => {
      const r = randomOf(it.id);
      const empty = isEmptyItem(it.id);
      const fixedLevel = r || empty ? undefined : items.level(it.id);
      out.push({
        ...base, key: `${keyOf}/${k}/${j}`, set: k + 1, index: j, itemId: it.id, item: empty ? "Nothing" : r ? r.text : items.name(it.id) ?? it.id,
        random: !!r, ...(r ? { itemClass: r.cls, itemLevel: r.level } : fixedLevel !== undefined ? { itemLevel: fixedLevel } : {}),
        chance: it.chance, setTotal: total, editable, marks: [],
      });
      if (into && !empty) {
        const share = it.chance / whole;
        into.items += share;
        const gold = r ? items.randomGold(r.itemClass, r.level) : items.gold(it.id);
        if (gold === undefined) into.unpriced += share; else { into.gold += share * gold; into.priced = true; }
      }
    });
    return out;
  };

  const pushGroup = (g: Omit<GroupSummary, "droppers" | "expectedItems" | "expectedGold" | "unpriced" | "marks">) => {
    const s = statOf(g.key);
    const out: GroupSummary = { ...g, droppers: s.droppers.size, expectedItems: round(s.items), expectedGold: s.priced ? Math.round(s.gold) : null, unpriced: round(s.unpriced), marks: [] };
    groups.push(out);
    return out;
  };

  // Placed objects: the camps' creeps first, in camp order; then every other object that drops.
  const unitRows = new Map<OverviewUnit, DropRow[]>();
  const rowsOfUnit = (u: OverviewUnit, groupKey: string, groupTitle: string): DropRow[] => {
    const base = { ref: u.ref, source: "unit" as const, group: groupTitle, groupKey, who: u.name, owner: u.owner, x: u.x, y: u.y, ...(u.level !== undefined ? { level: u.level } : {}) };
    const into = statOf(groupKey);
    const out: DropRow[] = [];
    if (u.drops.mode === "custom") {
      u.drops.sets.forEach((set, k) => out.push(...setRows(set, k, base, `${u.ref}`, into, true)));
    } else if (u.drops.mode === "table") {
      const t = tableOf.get(u.drops.table);
      if (t) t.sets.forEach((set, k) => out.push(...setRows(set, k, { ...base, via: t.number }, `${u.ref}#${t.number}`, into, false)));
      else if (input.tables !== null) {
        out.push({ ...base, key: `${u.ref}/missing`, set: 0, index: -1, itemId: "", item: `Item table #${u.drops.table} isn't in the map`, random: false, editable: false, marks: [], via: u.drops.table });
        notes.push(`${u.name} at ${Math.round(u.x)}, ${Math.round(u.y)} drops from item table #${u.drops.table}, which isn't in the map: the script leaves its drops out.`);
      }
    }
    if (out.some((r) => r.index >= 0)) into.droppers.add(u.ref);
    unitRows.set(u, out);
    return out;
  };

  for (const c of camps) {
    const list = c.list.flatMap((u) => rowsOfUnit(u, c.key, c.title));
    rows.push(...list);
    pushGroup({ key: c.key, title: c.title, kind: "camp", level: c.total, strongest: c.strongest, centre: c.centre, creeps: c.list.length, refs: c.list.map((u) => u.ref) });
    if (!list.some((r) => r.index >= 0)) {
      // A camp that drops nothing has no row of its own: this one stands for it, so it can be found and shown.
      rows.push({ key: `${c.key}/none`, ref: c.list[0].ref, source: "unit", group: c.title, groupKey: c.key, who: c.list[0].name, owner: c.list[0].owner, x: c.centre[0], y: c.centre[1], level: c.total, set: 0, index: -1, itemId: "", item: "Nothing drops", random: false, editable: false, marks: [] });
    }
  }
  for (const u of input.units.filter((x) => !campOf.has(x))) {
    const title = `${u.name} at ${Math.round(u.x)}, ${Math.round(u.y)}`, key = `object:${u.ref}`;
    const list = rowsOfUnit(u, key, title);
    if (!list.length) continue;
    rows.push(...list);
    pushGroup({ key, title, kind: "object", refs: [u.ref] });
  }
  // The map's item tables, each with who uses it.
  for (const t of tables) {
    const key = `table:${t.number}`, title = `${t.name} (table #${t.number})`;
    const into = statOf(key);
    t.sets.forEach((set, k) => rows.push(...setRows(set, k, { ref: key, source: "table", group: title, groupKey: key, who: t.name }, key, into, false)));
    if (!t.sets.length) rows.push({ key: `${key}/empty`, ref: key, source: "table", group: title, groupKey: key, who: t.name, set: 0, index: -1, itemId: "", item: "No sets", random: false, editable: false, marks: [] });
    const users = input.units.filter((u) => u.drops.mode === "table" && u.drops.table === t.number);
    if (users.length) into.droppers.add(key);
    pushGroup({ key, title, kind: "table", refs: users.map((u) => u.ref) });
  }

  if (!rows.length) notes.push("Nothing on the map drops items: no creep camps, no placed object with drops and no map item table.");

  // ---- marks (a melee map only) ----
  const total = { expectedItems: 0, expectedGold: null as number | null, unpriced: 0, droppers: 0, camps: camps.length, marked: 0 };
  for (const g of groups) {
    if (g.kind === "table") continue;
    total.expectedItems += g.expectedItems; total.unpriced += g.unpriced; total.droppers += g.droppers;
    if (g.expectedGold !== null) total.expectedGold = (total.expectedGold ?? 0) + g.expectedGold;
  }
  total.expectedItems = round(total.expectedItems);
  total.unpriced = round(total.unpriced);

  if (marked) {
    const unitOfRef = new Map(input.units.map((u) => [u.ref, u]));
    const usedByCreep = new Set<number>();
    for (const u of creeps) if (u.drops.mode === "table") usedByCreep.add(u.drops.table);
    const mark = (r: DropRow, rule: MarkRule, text: string) => { r.marks.push({ rule, text }); };
    for (const r of rows) {
      if (r.index < 0) continue;
      const u = r.source === "unit" ? unitOfRef.get(r.ref) : undefined;
      const creep = u ? hostile(u) : r.source === "table" && r.set >= 1 && usedByCreep.has(Number(r.ref.slice(6)));
      if (u && u.kind === "unit" && u.player !== NEUTRAL_HOSTILE) mark(r, "owner", `${u.owner} owns it: in a melee map the creeps drop items (Neutral Hostile).`);
      if (creep && !r.random && !isEmptyItem(r.itemId)) mark(r, "fixed item", "A fixed item on a creep: the melee guide gives creeps random items of a level and class.");
      if (r.setTotal !== undefined && r.setTotal !== 100 && r.set > 0) mark(r, "set total", `The set's chances add up to ${r.setTotal}%, not 100%.`);
      if (r.random && r.itemClass === "Power Up" && r.itemLevel !== undefined && r.itemLevel > 2) mark(r, "powerup level", `Power-ups exist at levels 1 and 2 only, not ${r.itemLevel}.`);
      const camp = u ? campOf.get(u) : undefined;
      if (camp && creep && r.random) {
        const want = guideLevels(camp.total);
        if (r.itemLevel === -1) mark(r, "drop level", `Any level: the guide gives ${camp.title} (total level ${camp.total}) level ${want.join(" or ")}.`);
        else if (r.itemLevel !== undefined && Math.min(...want.map((l) => Math.abs(l - r.itemLevel!))) > LEVEL_TOLERANCE) {
          mark(r, "drop level", `Level ${r.itemLevel} is far from the level ${want.join(" or ")} the guide gives a camp of total level ${camp.total} (tolerance ${LEVEL_TOLERANCE}).`);
        }
      }
    }
    for (const g of groups) {
      if (g.kind === "camp" && g.droppers === 0) {
        g.marks.push({ rule: "no drop", text: `${g.title} (total level ${g.level}) drops nothing, so it isn't worth fighting.` });
        const stand = rows.find((r) => r.key === `${g.key}/none`);
        if (stand) stand.marks.push(g.marks[0]);
      }
    }
    // Mirrored camps: the camps at one rank of distance from each start drop alike.
    const starts = input.starts;
    if (starts.length >= 2 && camps.length) {
      const sig = (c: (typeof camps)[number]) => c.list.map((u) => JSON.stringify(u.drops.mode === "none" ? "" : u.drops)).sort().join("|");
      const ranked = starts.map((s) => [...camps].sort((a, b) => Math.hypot(a.centre[0] - s[0], a.centre[1] - s[1]) - Math.hypot(b.centre[0] - s[0], b.centre[1] - s[1])));
      for (let k = 0; k < Math.min(CAMP_RANKS, camps.length); k++) {
        const at = [...new Set(ranked.map((r) => r[k]))];
        if (at.length < 2 || new Set(at.map(sig)).size === 1) continue;
        for (const c of at) {
          const others = at.filter((o) => o !== c).map((o) => o.title).join(", ");
          const m: Mark = { rule: "mirrored camps", text: `${c.title} is at rank ${k + 1} from a start, as ${others}, and drops differently.` };
          groups.find((g) => g.key === c.key)?.marks.push(m);
          const own = rows.filter((r) => r.groupKey === c.key);
          for (const r of own) r.marks.push(m);
        }
      }
    }
    total.marked = new Set([...rows.filter((r) => r.marks.length).map((r) => r.groupKey), ...groups.filter((g) => g.marks.length).map((g) => g.key)]).size;
  } else {
    notes.push(input.melee === null ? "Whether this is a melee map isn't known (war3map.w3i), so the melee rules aren't applied." : "This isn't a melee map (its Melee flag is off), so the melee rules aren't applied.");
  }
  return { marked, melee: input.melee, rules: marked ? RULES : [], rows, groups, total, notes };
}

// ---- sorting and filtering ----------------------------------------------------------------------

export type ColumnKey = "group" | "who" | "level" | "owner" | "position" | "set" | "item" | "class" | "itemLevel" | "chance" | "marks";
export const COLUMNS: readonly { key: ColumnKey; label: string; numeric: boolean }[] = [
  { key: "group", label: "Group", numeric: false }, { key: "who", label: "Drops from", numeric: false }, { key: "level", label: "Level", numeric: true },
  { key: "owner", label: "Owner", numeric: false }, { key: "position", label: "Position", numeric: true }, { key: "set", label: "Set", numeric: true },
  { key: "item", label: "Item", numeric: false }, { key: "class", label: "Class", numeric: false }, { key: "itemLevel", label: "Item level", numeric: true },
  { key: "chance", label: "Chance %", numeric: true }, { key: "marks", label: "Marks", numeric: false },
];

/** A cell as text (what a filter looks in and the table shows); "" for none. */
export function cellText(r: DropRow, key: ColumnKey): string {
  switch (key) {
    case "group": return r.group;
    case "who": return r.who;
    case "level": return r.level === undefined ? "" : String(r.level);
    case "owner": return r.owner ?? "";
    case "position": return r.x === undefined ? "" : `${Math.round(r.x)}, ${Math.round(r.y ?? 0)}`;
    case "set": return r.set ? String(r.set) : "";
    case "item": return r.item;
    case "class": return r.itemClass ?? "";
    case "itemLevel": return r.itemLevel === undefined ? "" : r.itemLevel < 0 ? "any" : String(r.itemLevel);
    case "chance": return r.chance === undefined ? "" : String(r.chance);
    case "marks": return r.marks.map((m) => m.rule).join(", ");
  }
}

const numberOf = (r: DropRow, key: ColumnKey): number | null => {
  switch (key) {
    case "level": return r.level ?? null;
    case "position": return r.x ?? null;
    case "set": return r.set || null;
    case "itemLevel": return r.itemLevel ?? null;
    case "chance": return r.chance ?? null;
    default: return null;
  }
};

/** The rows sorted by a column (stable; rows without a value last, either way); the input isn't changed. */
export function sortRows(rows: readonly DropRow[], key: ColumnKey, descending: boolean): DropRow[] {
  const numeric = COLUMNS.find((c) => c.key === key)?.numeric ?? false;
  const sign = descending ? -1 : 1;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    const [x, y] = numeric ? [numberOf(a.r, key), numberOf(b.r, key)] : [cellText(a.r, key), cellText(b.r, key)];
    const none = (v: number | string | null) => v === null || v === "";
    if (none(x) !== none(y)) return none(x) ? 1 : -1;
    if (!none(x)) {
      const c = typeof x === "number" ? x - (y as number) : (x as string).localeCompare(y as string, undefined, { sensitivity: "base", numeric: true });
      if (c) return c * sign;
      if (key === "position") return ((a.r.y ?? 0) - (b.r.y ?? 0)) * sign || a.i - b.i;
    }
    return a.i - b.i;
  }).map((x) => x.r);
}

/** The rows whose cells contain each filter's text (case ignored); an empty filter lets all through. */
export function filterRows(rows: readonly DropRow[], filters: Partial<Record<ColumnKey, string>>): DropRow[] {
  const active = Object.entries(filters).filter(([, v]) => v && v.trim()).map(([k, v]) => [k as ColumnKey, v!.trim().toLowerCase()] as const);
  return active.length ? rows.filter((r) => active.every(([k, v]) => cellText(r, k).toLowerCase().includes(v))) : [...rows];
}

/** One line for a camp or the map: "3 creeps · level 9 · 1.2 items · 540 gold". */
export function summaryText(s: Pick<GroupSummary, "droppers" | "expectedItems" | "expectedGold" | "unpriced">): string {
  const gold = s.expectedGold === null ? "gold unknown" : `${s.expectedGold} gold${s.unpriced ? ` (${s.unpriced} item${s.unpriced === 1 ? "" : "s"} unpriced left out)` : ""}`;
  return `${s.expectedItems} item${s.expectedItems === 1 ? "" : "s"} expected · ${gold}`;
}
