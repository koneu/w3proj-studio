// The fairness report of a map (fairness.ts) made from its ground and placed objects (a WalkSource): the one reading
// the terrain editor's tab, the MCP tool `fairness_report` and `w3proj fairness` (headless/fairness.ts) share.

import type { W3Api } from "../../extensions/api";
import { parseSlk } from "../../lib/formats/text";
import { NO_BUILD } from "../../lib/terrain/pathing";
import { computeFairness, type FairnessReport } from "./fairness";
import { campsOf } from "./meleecheck";
import { groundOf, meleeUnits, type WalkSource } from "./meleefacts";

export interface FairnessOptions { tolerance?: number; walkRange?: number; radius?: number }

/** The report for the map `src` holds; null when `cancelled` says so meanwhile. Throws what the reading of the game's tables or the map throws. */
export async function fairnessReport(w3: W3Api, src: WalkSource, opts: FairnessOptions & { cancelled?: () => boolean } = {}): Promise<FairnessReport | null> {
  const [{ grid, cells }, { placed, units, level }, destructables] = await Promise.all([groundOf(src), meleeUnits(w3, src), w3.game.readText("Units\\DestructableData.slk")]);
  if (opts.cancelled?.()) return null;
  const isTree = new Set(parseSlk(destructables).filter((r) => r.targType === "tree").map((r) => r.DestructableID));
  const trees = placed.filter((e) => e.player === undefined && (isTree.has(e.id) || isTree.has(src.baseOf(e.id) ?? ""))).map((e) => [e.position[0], e.position[1]] as [number, number]);
  const buildable = new Uint8Array(grid.blocked.length);
  for (let i = 0; i < buildable.length; i++) buildable[i] = !grid.blocked[i] && !(cells[i] & NO_BUILD) ? 1 : 0;
  return computeFairness({
    grid, buildable, trees,
    starts: units.filter((u) => u.id === "sloc").map((u) => ({ x: u.x, y: u.y, player: u.player })),
    mines: placed.filter((e) => e.id === "ngol").map((e) => ({ x: e.position[0], y: e.position[1], gold: e.gold ?? 0 })),
    camps: campsOf(units, { level }).map((c) => ({ x: c.centre[0], y: c.centre[1], level: c.level, creeps: c.creeps.length })),
    tolerance: opts.tolerance, walkRange: opts.walkRange, radius: opts.radius,
  }, { cancelled: opts.cancelled });
}

/** A number the caller gave, or undefined; anything else that isn't undefined is refused. */
function positive(args: Record<string, unknown>, key: string, allowZero = false): number | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) throw new Error(`${key} must be a ${allowZero ? "number of 0 or more" : "number above 0"}.`);
  return v;
}

/** The fairness_report handler. `terrainDoc` and `walkSource` are mcptools.ts's own; `defaults` the settings' values. */
export function fairnessTool<D>(w3: W3Api, terrainDoc: (use?: "edit" | "read") => Promise<D>, walkSource: (doc: D) => WalkSource, defaults: () => FairnessOptions = () => ({})) {
  return async (args: Record<string, unknown>) => {
    const opts = { ...defaults(), ...Object.fromEntries(Object.entries({ tolerance: positive(args, "tolerance", true), walkRange: positive(args, "walkRange"), radius: positive(args, "radius") }).filter(([, v]) => v !== undefined)) };
    const report = await fairnessReport(w3, walkSource(await terrainDoc("read")), opts);
    if (!report) throw new Error("fairness_report was cancelled.");
    return report;
  };
}

/** The settings' choices (terrain.fairness.*): the tolerance in percent, the lumber walk and the room radius in world units. */
export function fairnessSettings(w3: W3Api): FairnessOptions {
  const n = (key: string) => { const v = w3.settings.get<number>(key); return typeof v === "number" && Number.isFinite(v) ? v : undefined; };
  return { tolerance: n("terrain.fairness.tolerance"), walkRange: n("terrain.fairness.walkRange"), radius: n("terrain.fairness.radius") };
}
