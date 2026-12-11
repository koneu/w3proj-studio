// What the Drop Tables overview reads from the app (dropoverview.ts is the computation): the open terrain editor's
// drop source (placed objects with their drops, the map's item tables, the start locations), the names of the objects and
// items, the item data's costs and levels (the game's, the map's own changes over them) and the map's Melee flag. The tab
// and the MCP tool list_drops both come through loadOverview, so they give the same rows and marks.

import type { W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type ObjectsService } from "../../extensions/services";
import { parseSlk } from "../../lib/formats/text";
import { MELEE_MAP } from "../../lib/terrain/owner";
import { overview, type ItemFacts, type Overview, type OverviewTable, type OverviewUnit } from "./dropoverview";
import type { DropperInfo, DropsSource } from "./dropstab";
import { creepLevel } from "./dropsview";
import { objectMods } from "./pathmap";
import { dropsOf } from "./unitprops";

/** ITEM_CLASSES' order (randomids.ts) as ItemData.slk's class column names them; 0 is any class. */
const SLK_CLASS = ["", "permanent", "charged", "powerup", "artifact", "purchasable", "campaign", "miscellaneous"];

const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The items' costs and levels: ItemData.slk, the map's own changes (war3map.w3t) over it. A table that can't be read
 *  leaves its numbers unknown, so the gold isn't counted; the names come from `names`. */
export async function itemFacts(w3: W3Api, names: ReadonlyMap<string, string>): Promise<ItemFacts> {
  const slk = await w3.game.readText("Units\\ItemData.slk").then((t) => parseSlk(t), () => []);
  const mods = await objectMods(w3, "war3map.w3t").catch(() => new Map<string, { base: string; mods: Map<string, unknown> }>());
  const rows = new Map(slk.map((r) => [r.itemID, r]));
  const field = (id: string, mod: string, col: string): number | undefined => {
    const own = mods.get(id);
    const v = own?.mods.has(mod) ? num(own.mods.get(mod)) : undefined;
    if (v !== undefined) return v;
    const row = rows.get(id) ?? rows.get(own?.base ?? "");
    return row ? num(row[col] ?? row[col.toLowerCase()]) : undefined;
  };
  // A random item's cost: the mean over the game's items it can be (pickRandom), as the game picks among them.
  const pool = slk.filter((r) => num(r.pickRandom) === 1 && num(r.goldcost) !== undefined);
  return {
    name: (id) => names.get(id),
    gold: (id) => field(id, "igol", "goldcost"),
    level: (id) => field(id, "ilev", "Level"),
    randomGold: (itemClass, level) => {
      const cls = SLK_CLASS[itemClass];
      const fits = pool.filter((r) => (!cls || String(r.class ?? "").toLowerCase().replace(/\s/g, "") === cls) && (level < 0 || num(r.Level ?? r.level) === level));
      return fits.length ? fits.reduce((s, r) => s + num(r.goldcost)!, 0) / fits.length : undefined;
    },
  };
}

/** The map's Melee flag (war3map.w3i); null when the file isn't there or can't be read. */
async function meleeFlag(w3: W3Api): Promise<boolean | null> {
  try {
    if (!w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.w3i.json")) return null;
    const flags = (JSON.parse(await w3.workspace.readText("map/war3map.w3i.json")) as { flags?: unknown } | null)?.flags;
    return typeof flags === "number" ? (flags & MELEE_MAP) !== 0 : null;
  } catch { return null; }
}

export interface LoadedOverview {
  overview: Overview;
  /** The placed object behind each unit row's `ref`. */
  info: Map<string, DropperInfo>;
}

/** The overview of the drops the source holds, now. Names read once per call; throws what the source throws. */
export async function loadOverview(w3: W3Api, src: DropsSource): Promise<LoadedOverview> {
  const [all, tables, starts, melee] = await Promise.all([src.droppers(), src.tables(), src.starts(), meleeFlag(w3)]);
  const svc = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
  const typeNames = new Map<string, string>(), itemNames = new Map<string, string>();
  const tableList: OverviewTable[] | null = tables.list;
  const itemIds = [...new Set([
    ...all.flatMap((d) => { const x = dropsOf(d.entry); return x.mode === "custom" ? x.sets.flat().map((it) => it.id) : []; }),
    ...(tableList ?? []).flatMap((t) => t.sets.flat().map((it) => it.id)),
  ])];
  if (svc) {
    await Promise.all([
      ...[...new Set(all.map((d) => d.entry.id))].map((id) => svc.name(id, ["w3u", "w3b", "w3d"]).then((n) => { if (n) typeNames.set(id, n); }, () => {})),
      ...itemIds.map((id) => svc.name(id, ["w3t"]).then((n) => { if (n) itemNames.set(id, n); }, () => {})),
    ]);
  }
  const info = new Map<string, DropperInfo>();
  const units: OverviewUnit[] = [];
  all.forEach((d, i) => {
    // Destructables and doodads are many (every tree): only those that drop are listed. Units are listed all, for the camps.
    const drops = dropsOf(d.entry);
    if (d.kind !== "w3u" && drops.mode === "none") return;
    const ref = `u${i}`, p = (d.entry as { player?: number }).player;
    info.set(ref, d);
    units.push({
      ref, id: d.entry.id, name: typeNames.get(d.entry.id) ?? d.entry.id, kind: d.kind === "w3u" ? "unit" : "destructable",
      x: d.entry.position[0], y: d.entry.position[1], ...(p !== undefined && d.kind === "w3u" ? { player: p } : {}),
      owner: p === undefined || d.kind !== "w3u" ? "" : src.ownerName(p),
      ...(d.kind === "w3u" ? { level: creepLevel(d.entry, d.facts) } : {}), drops,
    });
  });
  const items = await itemFacts(w3, itemNames);
  return { overview: overview({ units, tables: tableList, starts, melee, items }), info };
}
