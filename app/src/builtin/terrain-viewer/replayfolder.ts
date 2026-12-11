// Many replays at once: the replays of a folder that were played on the open map, read through the backend's
// replay_folder_list / replay_folder_read (Rust, w3proj::replay), and what their building orders say: per expansion
// mine in how many replays a town hall was ordered near it and when (the median), and per start the median times of the
// first buildings. One computation for the terrain view's "Replay: Open Folder…" (replaylayer.ts) and `w3proj replay
// <folder>` (headless/replayfolder.ts, which the CLI prints a table of). A replay holds orders, not where units went:
// "taken" means a town hall was ordered there, which the game may have refused or the player cancelled.

import type { W3Api } from "../../extensions/api";
import type { BackendCommand } from "../../extensions/backendcommands";
import { joinPath } from "../../lib/paths";
import { loadPlacedFile } from "./placement";
import { clock, mapKey, type ReplayData, type ReplayOrder } from "./replaydata";
import { MAIN_RANGE } from "./fairness";

/** A town hall's order counts as taking a mine when its point lies within this (world units) of the mine. A town hall
 *  stands about 350 to 450 from the mine it serves; 700 leaves room for the way players place it. */
export const EXPANSION_RADIUS = 700;
/** How many of a start's first non-town-hall buildings the report times. */
export const OPENING_COUNT = 3;
/** The building codes that are town halls (the three races' tiers; the Tree of Life's tiers and the undead's halls). */
export const TOWN_HALLS: readonly string[] = ["htow", "hkee", "hcas", "ogre", "ostr", "ofrt", "etol", "etoa", "eten", "unpl", "unp1", "unp2"];

/** Names of the melee races' buildings for the report; a code not here is shown as its code. */
export const BUILDING_NAMES: Readonly<Record<string, string>> = {
  htow: "Town Hall", hkee: "Keep", hcas: "Castle", hhou: "Farm", halt: "Altar of Kings", hbar: "Barracks", hlum: "Lumber Mill", hbla: "Blacksmith",
  hwtw: "Scout Tower", hgtw: "Guard Tower", hctw: "Cannon Tower", hatw: "Arcane Tower", harm: "Workshop", hars: "Arcane Sanctum", hgra: "Gryphon Aviary", hvlt: "Arcane Vault",
  ogre: "Great Hall", ostr: "Stronghold", ofrt: "Fortress", oalt: "Altar of Storms", obar: "Barracks", ofor: "Forge", otrb: "Orc Burrow", owtw: "Watch Tower",
  osld: "Spirit Lodge", otto: "Tauren Totem", ovln: "Voodoo Lounge", obea: "Beastiary",
  etol: "Tree of Life", etoa: "Tree of Ages", eten: "Tree of Eternity", eate: "Altar of Elders", eaom: "Ancient of War", eaoe: "Ancient of Lore", eaow: "Ancient of Wind",
  edob: "Hunter's Hall", edos: "Chimaera Roost", emow: "Moon Well", etrp: "Ancient Protector", eden: "Ancient of Wonders",
  unpl: "Necropolis", unp1: "Halls of the Dead", unp2: "Black Citadel", uaod: "Altar of Darkness", usep: "Crypt", ugrv: "Graveyard", uzig: "Ziggurat", ubon: "Boneyard",
  utod: "Temple of the Damned", uslh: "Slaughterhouse", usap: "Sacrificial Pit", utom: "Tomb of Relics",
};

export type SkipKind = "other map" | "unreadable" | "older version";
export interface Skipped { file: string; kind: SkipKind; message: string }
/** A replay of the map, as far as the report needs it. */
export interface FolderReplay { file: string; data: ReplayData }

export interface FolderRead {
  /** Files in the folder. */
  total: number;
  replays: FolderReplay[];
  skipped: Skipped[];
  /** Stopped by the caller before every file was read. */
  cancelled: boolean;
}

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * Every replay of `folder` that was played on the map `map` (a map's name or path: compared as mapKey does), the others
 * skipped with the reason. `progress` is called after each file; `cancelled` is asked before each. Throws when the
 * folder can't be listed. A replay of no map name at all is taken as of this map (the way Replay: Open… asks).
 */
export async function readFolder(invoke: Invoke, folder: string, map: string, opts: { progress?: (done: number, total: number) => void; cancelled?: () => boolean } = {}): Promise<FolderRead> {
  const names = (await invoke("replay_folder_list", { folder })) as string[];
  const out: FolderRead = { total: names.length, replays: [], skipped: [], cancelled: false };
  const ours = mapKey(map);
  for (let i = 0; i < names.length; i++) {
    if (opts.cancelled?.()) { out.cancelled = true; break; }
    const file = names[i];
    const got = (await invoke("replay_folder_read", { path: joinPath(folder, file) })) as { replay?: ReplayData; skipped?: { kind: string; message: string } };
    if (got.replay) {
      const theirs = mapKey(got.replay.mapPath);
      if (theirs && ours && theirs !== ours) out.skipped.push({ file, kind: "other map", message: `played on ${theirs}, not ${ours}` });
      else out.replays.push({ file, data: got.replay });
    } else {
      out.skipped.push({ file, kind: got.skipped?.kind === "older" ? "older version" : "unreadable", message: got.skipped?.message ?? "not read" });
    }
    opts.progress?.(i + 1, names.length);
  }
  return out;
}

/** What the report needs of the map. Starts' `player` is the 0-based player number. */
export interface FolderMap { starts: { x: number; y: number; player: number }[]; mines: { x: number; y: number; gold: number }[] }

export interface Expansion { index: number; x: number; y: number; gold: number; taken: number; medianMs: number | null; medianText: string }
export interface Opening { rank: number; unit: string; name: string; count: number; medianMs: number; medianText: string }
export interface StartOpenings { index: number; player: number; x: number; y: number; replays: number; openings: Opening[] }
export interface FolderReport {
  /** Replays of the map that went in. */
  replays: number;
  /** Files in the folder. */
  files: number;
  skipped: Skipped[];
  skippedCount: Record<SkipKind, number>;
  cancelled: boolean;
  radius: number;
  openingCount: number;
  townHalls: string[];
  expansions: Expansion[];
  starts: StartOpenings[];
  /** What the numbers go by and what is missing, in plain words. */
  notes: string[];
  /** One plain sentence on what was read. */
  summary: string;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.floor((s[m - 1] + s[m]) / 2);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The legend's and the CLI's first line: what went in and what was skipped, with the reasons. */
export function summaryText(read: Pick<FolderRead, "total" | "cancelled">, replays: number, skippedCount: Record<SkipKind, number>, map: string): string {
  if (!read.total) return "The folder holds no replay (.w3g file).";
  const skipped = skippedCount["other map"] + skippedCount.unreadable + skippedCount["older version"];
  const why = [skippedCount["other map"] ? `${skippedCount["other map"]} of another map` : "", skippedCount.unreadable ? `${skippedCount.unreadable} unreadable` : "", skippedCount["older version"] ? `${skippedCount["older version"]} of an older version` : ""].filter(Boolean);
  if (!replays) return `None of the ${plural(read.total, "replay")} was played on ${mapKey(map) || "this map"}${skipped ? ` (${why.join(", ")})` : ""}.`;
  const cut = read.cancelled ? ` (stopped early: ${replays + skipped} of ${read.total} files read)` : "";
  return `${plural(replays, "replay")} of ${mapKey(map) || "this map"} read${skipped ? `, ${skipped} skipped: ${why.join(", ")}` : ""}${cut}.`;
}

/** The builds of the replay's players: orders to place a building, with the slot of the player who gave it. */
function builds(r: ReplayData): { o: ReplayOrder; slot: number }[] {
  const slot = new Map(r.players.filter((p) => !p.observer).map((p) => [p.id, p.slot]));
  return r.orders.filter((o) => o.kind === "build" && o.unit && slot.has(o.player)).map((o) => ({ o, slot: slot.get(o.player)! }));
}

/**
 * The report of `read` for the map `map` (its starts and mines): per expansion mine (a mine no start owns: none within
 * MAIN_RANGE of a start) in how many replays a town hall was ordered within the radius of it, and the median of the
 * time of the first such order in each; per start the first OPENING_COUNT buildings that aren't town halls, by rank:
 * the building most often there and the median time of the rank over the replays that have it. A start's player in a
 * replay is the one whose slot is the start's player number (a map whose slots are in another order than its players
 * is read wrongly: the report says so in its notes).
 */
export function foldReplays(read: FolderRead, map: FolderMap, mapName: string, o: { radius?: number; openingCount?: number; townHalls?: readonly string[] } = {}): FolderReport {
  const radius = o.radius ?? EXPANSION_RADIUS, openingCount = o.openingCount ?? OPENING_COUNT, halls = new Set(o.townHalls ?? TOWN_HALLS);
  const skippedCount: Record<SkipKind, number> = { "other map": 0, unreadable: 0, "older version": 0 };
  for (const s of read.skipped) skippedCount[s.kind]++;
  const owned = (m: { x: number; y: number }) => map.starts.some((s) => Math.hypot(m.x - s.x, m.y - s.y) <= MAIN_RANGE);
  const expansionMines = map.mines.filter((m) => !owned(m));
  const times = expansionMines.map((): number[] => []);
  const ranks = map.starts.map((): { unit: string; t: number }[][] => Array.from({ length: openingCount }, () => []));
  const seen = map.starts.map(() => 0);
  for (const { data } of read.replays) {
    const all = builds(data).sort((a, b) => a.o.timeMs - b.o.timeMs);
    const first = new Map<number, number>();
    for (const { o: b } of all) {
      if (!halls.has(b.unit!)) continue;
      expansionMines.forEach((m, i) => { if (!first.has(i) && Math.hypot(b.x - m.x, b.y - m.y) <= radius) first.set(i, b.timeMs); });
    }
    for (const [i, t] of first) times[i].push(t);
    map.starts.forEach((s, k) => {
      const mine = all.filter((b) => b.slot === s.player && !halls.has(b.o.unit!)).slice(0, openingCount);
      if (!data.players.some((p) => !p.observer && p.slot === s.player)) return;
      seen[k]++;
      mine.forEach((b, r) => ranks[k][r].push({ unit: b.o.unit!, t: b.o.timeMs }));
    });
  }
  const text = (ms: number | null) => (ms === null ? "-" : clock(ms));
  const expansions = expansionMines.map((m, i): Expansion => {
    const med = median(times[i]);
    return { index: i + 1, x: Math.round(m.x), y: Math.round(m.y), gold: m.gold, taken: times[i].length, medianMs: med, medianText: text(med) };
  });
  const starts = map.starts.map((s, k): StartOpenings => ({
    index: k + 1, player: s.player, x: Math.round(s.x), y: Math.round(s.y), replays: seen[k],
    openings: ranks[k].flatMap((got, r): Opening[] => {
      if (!got.length) return [];
      const count = new Map<string, number>();
      for (const g of got) count.set(g.unit, (count.get(g.unit) ?? 0) + 1);
      const unit = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      const med = median(got.map((g) => g.t))!;
      return [{ rank: r + 1, unit, name: BUILDING_NAMES[unit] ?? unit, count: got.length, medianMs: med, medianText: text(med) }];
    }),
  }));
  const notes: string[] = [
    `Taken: a town hall (${[...halls].join(", ")}) ordered within ${radius} of the mine, the first such order of a replay counted; the game may have refused it or the player cancelled it.`,
    `Openings: each start's first ${openingCount} buildings that are no town hall, by order given; the player at a start is the one in the slot of the start's player number.`,
  ];
  if (!map.starts.length) notes.push("This map has no start locations: every gold mine counts as an expansion and no opening is listed.");
  if (!map.mines.length) notes.push("This map has no gold mines.");
  else if (!expansionMines.length) notes.push("Every gold mine of this map is a start's own: there is no expansion to time.");
  return { replays: read.replays.length, files: read.total, skipped: read.skipped, skippedCount, cancelled: read.cancelled, radius, openingCount, townHalls: [...halls], expansions, starts, notes, summary: summaryText(read, read.replays.length, skippedCount, mapName) };
}

/** All orders of the read replays as one replay for the heat map (players by slot are kept apart only by the id 0). */
export function mergedOrders(read: FolderRead): ReplayData {
  const orders = read.replays.flatMap((r) => r.data.orders.map((o) => ({ ...o, player: 0, selection: 0 })));
  const longest = read.replays.reduce((m, r) => Math.max(m, r.data.lengthMs), 0);
  const first = read.replays[0]?.data;
  return {
    version: first?.version ?? 0, build: first?.build ?? 0, multiplayer: false, lengthMs: longest, gameName: "", mapPath: first?.mapPath ?? "", creator: "",
    players: [], orders, chat: [], coverage: { dataBytes: 0, parsedBytes: 0, unparsedBytes: 0, cutBlocks: 0, wholeBlocks: 0, unknownActions: {}, trustedMs: longest }, warnings: [],
  };
}

/** The saved project's start locations and gold mines (what the Fairness report and the Analysis layers go by). */
export async function mapFactsOf(w3: W3Api): Promise<FolderMap> {
  const file = await loadPlacedFile(w3, "war3mapUnits.doo", "units");
  const list = (file?.list ?? []) as unknown as { id: string; position: number[]; player?: number; gold?: number }[];
  return {
    starts: list.filter((u) => u.id === "sloc").map((u) => ({ x: u.position[0], y: u.position[1], player: u.player ?? 0 })),
    mines: list.filter((u) => u.id === "ngol").map((u) => ({ x: u.position[0], y: u.position[1], gold: u.gold ?? 0 })),
  };
}

/** Reads `folder` for the open project's map and works the report out: what "Replay: Open Folder…" and `w3proj replay
 *  <folder>` both show. The project at the start is the one it is about: a switch meanwhile throws. */
export async function folderReport(w3: W3Api, folder: string, opts: { progress?: (done: number, total: number) => void; cancelled?: () => boolean } = {}): Promise<{ read: FolderRead; report: FolderReport }> {
  const project = w3.workspace.project();
  if (!project) throw new Error("Open or import a project first.");
  const same = () => w3.workspace.project()?.root === project.root;
  const [facts, read] = await Promise.all([mapFactsOf(w3), readFolder((c, a) => w3.backend.invoke(c as BackendCommand, a), folder, project.default_output, opts)]);
  if (!same()) throw new Error("The project changed meanwhile; the replays were not counted.");
  return { read, report: foldReplays(read, facts, project.default_output) };
}
