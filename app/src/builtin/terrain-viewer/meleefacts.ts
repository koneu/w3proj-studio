// What check_melee and check_path go by, from a map's ground and placed objects: the open terrain editor's (the MCP
// tools, index.ts) or the saved project files' (`w3proj check` without the app, src/headless/check.ts). One body for
// both, so the command line answers what the app's tools answer for the same saved map.

import type { W3Api } from "../../extensions/api";
import type { TerrainToolGroup } from "../../extensions/services";
import { parseSlk } from "../../lib/formats/text";
import { NO_WALK, NO_WATER } from "../../lib/terrain/pathing";
import { mapEdgeTiles, onBoundary, parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { openness, ringAround } from "./meleeshape";
import type { Measured, MeasuredPlaces } from "./meleemotifs";
import type { Reference } from "./meleefeatures";
import reference from "./meleereference.json";
import { readTerrainBytes, terrainPath } from "../../lib/terrain/w3etext";
import { campsOf, checkMelee, unitLevels } from "./meleecheck";
import type { Placed } from "./objectskins";
import { Occupancy } from "./occupancy";
import { DEFAULT_UNIT_SIZE, checkPath, clearance, nearestObject, narrowStrips, widestFrom, widthOf, type Grid, type PathReport } from "./pathcheck";
import { buildPathingMap, loadPathingData, objectMods, requireRead, ROOM_SOURCES, specialsOf, type PathingData } from "./pathmap";
import { loadPlacedFile } from "./placement";
import { applyTilesetWater } from "./wateroffset";

/** A map's ground and what stands on it. */
export interface WalkSource {
  terrain: Terrain;
  /** The pathing map as made from terrain and doodads, the Pathing tool's overrides applied. */
  pathing(): Promise<{ cells: Uint8Array; width: number; height: number }>;
  /** Cells where doodads, destructables and buildings stand in the way (the pathing map leaves them out). */
  blockers(objectsOnly?: boolean): Promise<Uint8Array>;
  /* objectsOnly: not the ground's own no-walk cells (deep water a ship sails). */
  /** The placed units, items, doodads and destructables. */
  list(): readonly Placed[];
  /** A custom object's base id. */
  baseOf(id: string): string | undefined;
}

/** The saved project's ground and objects, as the terrain editor would hold them right after opening it (the live
 *  source in index.ts): the terrain with its tileset's water, the placement files, the pathing map made from them
 *  with the Pathing tool's saved overrides (`groups`' filterSavedPathing), and what stands in the way.
 *  `read`: an imported file, else the game's (projectfiles.ts readFile); `baseOf`: custom ids' bases.
 *  Throws when the project has no terrain, or when a file that is there can't be read: a placement file that can't be
 *  read isn't taken as empty (that would call a blocked map open). */
export async function projectWalkSource(w3: W3Api, opts: {
  read: (path: string) => Promise<Uint8Array>;
  baseOf: (id: string) => string | undefined;
  groups: readonly Pick<TerrainToolGroup, "filterSavedPathing">[];
}): Promise<WalkSource> {
  const path = terrainPath(w3.workspace.files().map((f) => f.path));
  if (!path) throw new Error("the project has no terrain (map/war3map.w3e or war3map.w3e.txt)");
  const terrain = await applyTilesetWater(w3, parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) })));
  const [dooFile, unitsFile] = await Promise.all([loadPlacedFile(w3, "war3map.doo", "doodads"), loadPlacedFile(w3, "war3mapUnits.doo", "units")]);
  let data: Promise<PathingData> | null = null;
  return {
    terrain,
    pathing: async () => {
      const doodads = dooFile?.list ?? [];
      const { wpm } = await buildPathingMap(w3, terrain, doodads, opts.read, w3.settings.get<number>("terrain.pathing.deepWater"), specialsOf(dooFile?.doc));
      const v = new DataView(wpm.buffer, wpm.byteOffset);
      const width = v.getUint32(8, true), height = v.getUint32(12, true);
      for (const g of opts.groups) await g.filterSavedPathing?.(wpm.subarray(16), width, height);
      return { cells: wpm.slice(16), width, height };
    },
    blockers: async (objectsOnly) => {
      const d = await (data ??= loadPathingData(w3, opts.read, opts.baseOf));
      requireRead(d, ROOM_SOURCES);
      // Units walk off and items are walked over: of those, only buildings stay in the way (as the open editor's).
      const buildings = (unitsFile?.list ?? []).filter((e) => d.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" }));
      const placed = [...(dooFile?.list ?? []).map((entry) => ({ entry, kind: "w3d" })), ...buildings];
      return objectsOnly ? Occupancy.mask(terrain, d, placed) : (await Occupancy.build(terrain, d, placed)).blocked;
    },
    list: () => [...(unitsFile?.list ?? []), ...(dooFile?.list ?? [])],
    baseOf: opts.baseOf,
  };
}

/** How a unit moves: "walk" is stopped by the pathing map's no-walk cells, "float" (ships) by its no-water cells. */
export type Movement = "walk" | "float";

/** What a unit can't walk on (or, for "float", sail on): the pathing map (which already applies walkable destructables
 *  and manual pathing overrides), and the placed objects that stand in the way. Using objects-only blockers avoids
 *  re-blocking bridges and stairs that Occupancy.build doesn't know about. */
export async function walkGrid(src: WalkSource, movement: Movement = "walk"): Promise<Grid> {
  return (await groundOf(src, movement)).grid;
}

/** The walk grid with the pathing cells it was made from (their flags, for what else a cell says: no-build) and what stands in the way. */
export async function groundOf(src: WalkSource, movement: Movement = "walk"): Promise<{ grid: Grid; cells: Uint8Array; blockers: Uint8Array }> {
  const [pathing, blockers] = await Promise.all([src.pathing(), src.blockers(true)]);
  const t = src.terrain;
  const painted = (i: number) => onBoundary(t, t.offsetX + ((i % pathing.width) + 0.5) * 32, t.offsetY + (Math.floor(i / pathing.width) + 0.5) * 32);
  const grid = { blocked: pathing.cells.map((c, i) => (c & (movement === "float" ? NO_WATER : NO_WALK) || blockers[i] || painted(i) ? 1 : 0)), width: pathing.width, height: pathing.height, offsetX: t.offsetX, offsetY: t.offsetY };
  return { grid, cells: pathing.cells, blockers };
}

/** What stands by the tight or stuck place of a report: usually the reason. */
export function withNeighbour<T extends { narrowest?: { at: [number, number] }; stuckAt?: [number, number] }>(src: Pick<WalkSource, "list">, report: T) {
  const place = report.stuckAt ?? report.narrowest?.at;
  const near = place ? nearestObject(src.list(), place) : null;
  return near ? { ...report, standingNearby: { id: near.id, position: near.position } } : report;
}

/** check_path: whether a unit of `unitSize` gets from `from` to `to`, and what stands by where it gets stuck. */
export async function pathReport(src: WalkSource, from: [number, number], to: [number, number], unitSize = DEFAULT_UNIT_SIZE, movement: Movement = "walk"): Promise<PathReport & { standingNearby?: { id: string; position: number[] } }> {
  return withNeighbour(src, checkPath(await walkGrid(src, movement), from, to, unitSize));
}

/** The placed units as the melee checks read them, and a unit type's level (the map's own over the game's): what
 *  camps (campsOf) are made from. `placed` are the entries themselves (a gold mine's `gold` is in them). */
export async function meleeUnits(w3: W3Api, src: WalkSource) {
  const [balance, unitMods] = await Promise.all([w3.game.readText("Units\\UnitBalance.slk"), objectMods(w3, "war3map.w3u")]);
  // The map's own levels (ulev in its unit object data) over the game's.
  const level = unitLevels(parseSlk(balance), unitMods, (id) => src.baseOf(id));
  const placed = src.list() as unknown as (Placed & { player?: number; targetAcquisition?: number; itemTable?: number; itemSets?: unknown[]; randomLevel?: string; gold?: number })[];
  const units = placed.filter((e) => e.player !== undefined).map((e) => ({
    id: e.id, x: e.position[0], y: e.position[1], player: e.player as number, acquisition: e.targetAcquisition ?? -1,
    drops: (e.itemTable ?? -1) >= 0 || (e.itemSets ?? []).length > 0,
    ...(e.id.startsWith("Y") ? { randomLevel: parseInt((e.randomLevel ?? "").slice(0, 2), 16) || 0 } : {}),
  }));
  return { placed, units, level };
}

/** What the melee tools go by: units, trees, routes, and how wide things are. */
export async function meleeFacts(w3: W3Api, src: WalkSource, size: number) {
  const [weapons, destructables, game, data, grid, { placed, units, level }] = await Promise.all([
    w3.game.readText("Units\\UnitWeapons.slk"), w3.game.readText("Units\\DestructableData.slk"),
    w3.game.readText("Units\\MiscGame.txt"), w3.game.readText("Units\\MiscData.txt"), walkGrid(src), meleeUnits(w3, src),
  ]);
  const sights = new Map(parseSlk(weapons).map((r) => [r.unitWeaponID, Number(r.acquire)]));
  const isTree = new Set(parseSlk(destructables).filter((r) => r.targType === "tree").map((r) => r.DestructableID));
  const lookup = <T,>(map: Map<string, T>, id: string) => map.get(id) ?? map.get(src.baseOf(id) ?? "");
  const trees = placed.filter((e) => e.player === undefined && (isTree.has(e.id) || isTree.has(src.baseOf(e.id) ?? ""))).map((e) => [e.position[0], e.position[1]] as [number, number]);
  const at = (u: { x: number; y: number }): [number, number] => [u.x, u.y];
  const starts = units.filter((u) => u.id === "sloc"), mines = units.filter((u) => u.id === "ngol"), taverns = units.filter((u) => u.id === "ntav");
  const routes: { name: string; to?: [number, number]; points?: [number, number][]; problem?: string }[] = [];
  const way = (name: string, from: [number, number], to: [number, number], target?: [number, number], owner?: number) => {
    let report = checkPath(grid, from, to, size, 200);
    // A mine or a building at the end stands in its own way.
    if (!report.walkable && report.nearestFree) report = checkPath(grid, from, report.nearestFree, size, 200);
    routes.push(report.route ? { name, ...(target ? { to: target } : {}), points: report.route, ...(owner === undefined ? { length: report.length } : { from: owner, length: report.length }) } : { name, problem: report.problem ?? "no way through" });
  };
  for (let i = 0; i < starts.length; i++) for (let j = i + 1; j < starts.length; j++) way(`Start ${i + 1} to start ${j + 1}`, at(starts[i]), at(starts[j]));
  for (const [i, s] of starts.entries()) {
    const gap = (m: typeof s) => Math.hypot(m.x - s.x, m.y - s.y);
    for (const m of mines.filter((x) => gap(x) > 1150).sort((a, b) => gap(a) - gap(b)).slice(0, 3)) way(`Start ${i + 1} to the mine at ${Math.round(m.x)}, ${Math.round(m.y)}`, at(s), at(m), at(m), i);
    for (const t of taverns.slice(0, 1)) way(`Start ${i + 1} to the tavern`, at(s), at(t), at(t));
  }
  const number = (text: string, key: string, fallback: number) => Number(new RegExp(`^${key}=(\\d+)`, "m").exec(text)?.[1] ?? fallback);
  const widest = starts.map((s) => widestFrom(grid, at(s)));
  const t = src.terrain, counts = new Map<number, number>();
  for (const c of t.corners) if (!c.boundary) counts.set(c.layer, (counts.get(c.layer) ?? 0) + 1);
  const commonLevel = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const levelAt = (x: number, y: number) => t.corners[Math.round((y - t.offsetY) / 128) * t.width + Math.round((x - t.offsetX) / 128)]?.layer ?? 0;
  // Inside the playable map: not past its edge (the tiles the World Editor marks from the camera bounds), not on Boundary.
  const edge = mapEdgeTiles(t);
  const playable = (x: number, y: number) => {
    const tx = Math.floor((x - t.offsetX) / 128), ty = Math.floor((y - t.offsetY) / 128);
    return tx >= 0 && ty >= 0 && tx < t.width - 1 && ty < t.height - 1 && !edge[ty * (t.width - 1) + tx] && !onBoundary(t, x, y);
  };
  return { grid, widest, units, trees, routes, levelAt, commonLevel, playable, levels: level, sights: (id: string) => lookup(sights, id), number, game, data };
}

/** Shops of a melee map: the neutral buildings players buy at (the marketplace, tavern, laboratory, merchant,
 *  mercenary camps, dragon roost, shipyard). */
const SHOP = /^(ngme|ntav|ngad|nmrk|ndrk|ndru|ndrr|ndrg|ndro|ndrz|nshp|nmer|nmr.)$/;

/** A two-player map's places for melee_motif (meleemotifs.ts), each as its measures only: every camp that guards no
 *  mine, each start's nearest other mine, and every shop. A development measure: scripts/melee-reference.mjs runs it
 *  over the game's maps and keeps the spans. */
export async function meleePlaces(w3: W3Api, src: WalkSource): Promise<MeasuredPlaces> {
  const f = await meleeFacts(w3, src, DEFAULT_UNIT_SIZE);
  const g = f.grid, room = clearance(g);
  const starts = f.units.filter((u) => u.id === "sloc"), mines = f.units.filter((u) => u.id === "ngol"), shops = f.units.filter((u) => u.player === 27 && SHOP.test(u.id));
  const camps = campsOf(f.units, { level: f.levels });
  const guard = (c: { centre: [number, number] }) => mines.some((m) => Math.hypot(m.x - c.centre[0], m.y - c.centre[1]) < 750);
  const at = (x: number, y: number): Measured => {
    const cx = Math.floor((x - g.offsetX) / 32), cy = Math.floor((y - g.offsetY) / 32), ring = ringAround(g, x, y);
    // The room at the middle: the widest clearance within 256 of it (a mine or a shop fills the middle itself).
    let most = 0;
    for (let b = -8; b <= 8; b++) for (let a = -8; a <= 8; a++) if (cx + a >= 0 && cy + b >= 0 && cx + a < g.width && cy + b < g.height) most = Math.max(most, room[(cy + b) * g.width + cx + a]);
    return { closed: Math.round(ring.closed * 100) / 100, ways: ring.ways, widest: ring.widest, room: most * 32 };
  };
  const naturals = starts.flatMap((s) => mines.filter((m) => Math.hypot(m.x - s.x, m.y - s.y) > 1150).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y)).slice(0, 1));
  return {
    "camp pocket": camps.filter((c) => !guard(c)).map((c) => at(c.centre[0], c.centre[1])),
    natural: [...new Set(naturals)].map((m) => at(m.x, m.y)),
    "shop clearing": shops.map((s) => at(s.x, s.y)),
  };
}

/** check_melee: the map against what ladder maps do. */
export async function meleeReport(w3: W3Api, src: WalkSource, unitSize = DEFAULT_UNIT_SIZE): Promise<ReturnType<typeof checkMelee>> {
  const f = await meleeFacts(w3, src, unitSize);
  const open = openness(f.grid);
  // The pathing cells of the playable map, for how much of it is walkable.
  let playableCells = 0;
  for (let i = 0; i < f.grid.blocked.length; i++) {
    if (f.playable(f.grid.offsetX + ((i % f.grid.width) + 0.5) * 32, f.grid.offsetY + (Math.floor(i / f.grid.width) + 0.5) * 32)) playableCells++;
  }
  return checkMelee({
    unitSize,
    units: f.units, trees: f.trees, routes: f.routes, level: f.levels, sight: f.sights,
    callForHelp: f.number(f.game, "CreepCallForHelp", 600), shopNotify: f.number(f.data, "NeutralUseNotifyRadius", 900),
    narrow: narrowStrips(f.grid), levelAt: f.levelAt, commonLevel: f.commonLevel,
    ringAt: (x, y) => ringAround(f.grid, x, y), openShare: open.share, playable: f.playable,
    walkableCells: open.walkable, playableCells, reference: reference as Reference,
    widestTo: (x, y) => {
      // Creeps and what stands by a camp fill its middle: the way to the place beside it counts.
      let best = 0;
      const { width: w, height: h, offsetX, offsetY } = f.grid;
      const cx = Math.floor((x - offsetX) / 32), cy = Math.floor((y - offsetY) / 32);
      for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
        if (cx + a < 0 || cy + b < 0 || cx + a >= w || cy + b >= h) continue;
        for (const field of f.widest) best = Math.max(best, field[(cy + b) * w + cx + a]);
      }
      return widthOf(best);
    },
  });
}
