import assert from "node:assert/strict";
import { test } from "node:test";
import { foldReplays, median, mergedOrders, readFolder, summaryText, EXPANSION_RADIUS, type FolderMap, type FolderRead, type FolderReplay, type Skipped } from "./replayfolder";
import type { ReplayData, ReplayOrder } from "./replaydata";

const build = (timeMs: number, player: number, unit: string, x: number, y: number): ReplayOrder =>
  ({ timeMs, player, kind: "build", orderId: 0, unit, x, y, onObject: false, selection: 0 });
const move = (timeMs: number, player: number, x: number, y: number): ReplayOrder =>
  ({ timeMs, player, kind: "move", orderId: 851986, x, y, onObject: false, selection: 1 });

/** Player ids 1 and 2 sit in slots 0 and 1; id 3 is an observer. */
function replay(mapPath: string, orders: ReplayOrder[]): ReplayData {
  const p = (id: number, observer = false) => ({ id, name: `P${id}`, slot: id - 1, team: id - 1, color: id - 1, race: "human", computer: false, observer, actions: 0, orders: 0 });
  return {
    version: 10200, build: 7003, multiplayer: true, lengthMs: 600_000, gameName: "", mapPath, creator: "", players: [p(1), p(2), p(3, true)], orders, chat: [],
    coverage: { dataBytes: 1, parsedBytes: 1, unparsedBytes: 0, cutBlocks: 0, wholeBlocks: 1, unknownActions: {}, trustedMs: 600_000 }, warnings: [],
  };
}

/** Two starts (players 0 and 1) with their own mines, an expansion mine nobody takes and two that are taken sometimes. */
const MAP: FolderMap = {
  starts: [{ x: -2000, y: 0, player: 0 }, { x: 2000, y: 0, player: 1 }],
  mines: [{ x: -1600, y: 0, gold: 12500 }, { x: 1600, y: 0, gold: 12500 }, { x: 0, y: 2000, gold: 8000 }, { x: 0, y: -2000, gold: 5000 }, { x: 4000, y: 4000, gold: 3000 }],
};
const file = (name: string, orders: ReplayOrder[]): FolderReplay => ({ file: name, data: replay("Maps/m.w3x", orders) });
const read = (replays: FolderReplay[], skipped: Skipped[] = [], total = replays.length + skipped.length): FolderRead => ({ total, replays, skipped, cancelled: false });

test("an expansion is counted per replay once, at the first town hall ordered near it, with the median of those times", () => {
  const r = foldReplays(read([
    // Takes the north mine at 60 s (a second hall there later doesn't count) and the south one at 200 s.
    file("a", [build(60_000, 1, "htow", 0, 2300), build(90_000, 1, "htow", 50, 2300), build(200_000, 2, "ogre", 0, -2300)]),
    // North at 120 s; a barracks near the south mine is no town hall.
    file("b", [build(120_000, 2, "etol", 100, 1900), build(10_000, 1, "hbar", 0, -2100)]),
    // Nowhere near either; the far mine's hall is just outside the radius.
    file("c", [build(30_000, 1, "unpl", 0, 2000 + EXPANSION_RADIUS + 1), build(40_000, 3, "htow", 0, 2000)]),
  ]), MAP, "Maps/m.w3x");
  assert.equal(r.replays, 3);
  assert.equal(r.expansions.length, 3, "the two own mines are no expansion");
  const [north, south, far] = r.expansions;
  assert.deepEqual([north.taken, north.medianMs, north.medianText], [2, 90_000, "1:30"]);
  assert.deepEqual([south.taken, south.medianMs, south.medianText], [1, 200_000, "3:20"]);
  assert.deepEqual([far.taken, far.medianMs, far.medianText], [0, null, "-"], "an expansion never taken says so");
  // Control: a wider radius takes the hall of replay c that the default leaves out (an observer's order never counts).
  assert.equal(foldReplays(read([file("c", [build(30_000, 1, "unpl", 0, 2000 + EXPANSION_RADIUS + 1)])]), MAP, "m", { radius: EXPANSION_RADIUS + 5 }).expansions[0].taken, 1);
  assert.equal(r.radius, EXPANSION_RADIUS);
});

test("a start's first buildings are the first three that aren't town halls, by rank, with the commonest building and the median time", () => {
  const r = foldReplays(read([
    file("a", [build(10_000, 1, "htow", -1900, 0), build(20_000, 1, "hhou", 0, 0), build(40_000, 1, "hbar", 0, 0), build(50_000, 1, "hlum", 0, 0), build(70_000, 1, "hbla", 0, 0), build(15_000, 2, "ohou", 0, 0)]),
    file("b", [build(30_000, 1, "hhou", 0, 0), build(60_000, 1, "hlum", 0, 0)]),
    file("c", [build(25_000, 1, "hbar", 0, 0), build(35_000, 1, "hhou", 0, 0), build(55_000, 1, "hhou", 0, 0)]),
  ]), MAP, "m");
  const [one, two] = r.starts;
  assert.equal(one.replays, 3);
  // Rank 1: hhou 20 s, hhou 30 s, hbar 25 s -> hhou (two of three), median 25 s. Rank 2: hbar 40, hlum 60, hhou 35 -> a three-way tie, the code first alphabetically: hbar; median 40 s. Rank 3: hlum 50, hhou 55: a tie, hhou -> 52.5 s.
  assert.deepEqual(one.openings.map((o) => [o.rank, o.unit, o.name, o.count, o.medianMs]), [[1, "hhou", "Farm", 3, 25_000], [2, "hbar", "Barracks", 3, 40_000], [3, "hhou", "Farm", 2, 52_500]]);
  assert.equal(one.openings[0].medianText, "0:25");
  assert.deepEqual(two.openings.map((o) => [o.rank, o.unit, o.name, o.count]), [[1, "ohou", "ohou", 1]], "a code without a name shows as itself");
  assert.equal(one.openings.length, 3, "no more than three");
});

test("skipped files are counted by reason and said in the summary; nothing for this map answers plainly", () => {
  const skipped: Skipped[] = [
    { file: "x", kind: "other map", message: "" }, { file: "y", kind: "other map", message: "" }, { file: "z", kind: "unreadable", message: "cut off" }, { file: "w", kind: "older version", message: "10036" },
  ];
  const r = foldReplays(read([file("a", [build(1000, 1, "hbar", 0, 0)])], skipped), MAP, "Maps/Some Map.w3x");
  assert.deepEqual(r.skippedCount, { "other map": 2, unreadable: 1, "older version": 1 });
  assert.equal(r.summary, "1 replay of some map read, 4 skipped: 2 of another map, 1 unreadable, 1 of an older version.");
  assert.equal(foldReplays(read([], []), MAP, "m").summary, "The folder holds no replay (.w3g file).");
  const none = foldReplays(read([], skipped), MAP, "m");
  assert.equal(none.summary, "None of the 4 replays was played on m (2 of another map, 1 unreadable, 1 of an older version).");
  assert.deepEqual([none.replays, none.expansions.map((e) => e.taken), none.starts.map((s) => s.openings.length)], [0, [0, 0, 0], [0, 0]]);
  const stopped = summaryText({ total: 10, cancelled: true }, 3, { "other map": 0, unreadable: 0, "older version": 0 }, "m");
  assert.equal(stopped, "3 replays of m read (stopped early: 3 of 10 files read).");
});

test("a map without starts or without mines says so, and the medians are the middle value", () => {
  const empty = foldReplays(read([file("a", [build(5, 1, "htow", 0, 0)])]), { starts: [], mines: [] }, "m");
  assert.deepEqual([empty.expansions, empty.starts], [[], []]);
  assert.ok(empty.notes.some((n) => n.includes("no start locations")) && empty.notes.some((n) => n.includes("no gold mines")));
  const own = foldReplays(read([file("a", [])]), { starts: MAP.starts, mines: MAP.mines.slice(0, 2) }, "m");
  assert.ok(own.notes.some((n) => n.includes("no expansion to time")));
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 10]), 2, "even count: the two middle ones, rounded down");
});

test("readFolder reads each file through the backend, skips another map's, and reports progress and a cancel", async () => {
  const files: Record<string, unknown> = {
    "a.w3g": { replay: replay("Maps/Test/m.w3x", [move(1, 1, 0, 0)]) },
    "b.w3g": { replay: replay("Maps/Other.w3x", []) },
    "c.w3g": { skipped: { kind: "unreadable", message: "not a Warcraft III replay" } },
    "d.w3g": { skipped: { kind: "older", message: "build 10036" } },
  };
  const calls: string[] = [];
  const invoke = async (cmd: string, args: Record<string, unknown>) => {
    calls.push(`${cmd} ${String(args.folder ?? args.path)}`);
    return cmd === "replay_folder_list" ? Object.keys(files) : files[String(args.path).split("/").pop()!];
  };
  const seen: [number, number][] = [];
  const got = await readFolder(invoke, "/r", "C:\\maps\\M.w3x", { progress: (d, t) => seen.push([d, t]) });
  assert.deepEqual(got.replays.map((r) => r.file), ["a.w3g"], "the map's name matches whatever folder or extension");
  assert.deepEqual(got.skipped.map((s) => [s.file, s.kind]), [["b.w3g", "other map"], ["c.w3g", "unreadable"], ["d.w3g", "older version"]]);
  assert.deepEqual(seen, [[1, 4], [2, 4], [3, 4], [4, 4]]);
  assert.equal(got.total, 4);
  assert.ok(calls.includes("replay_folder_read /r/a.w3g"), calls.join("\n"));
  // Cancelled after two files: the rest isn't read, and the report says it stopped.
  let n = 0;
  const cut = await readFolder(invoke, "/r", "m", { cancelled: () => n++ >= 2 });
  assert.deepEqual([cut.replays.length + cut.skipped.length, cut.cancelled], [2, true]);
  assert.match(foldReplays(cut, MAP, "m").summary, /stopped early: 2 of 4 files read/);
});

test("the heat map's replay holds every read replay's orders", () => {
  const merged = mergedOrders(read([file("a", [move(1000, 1, 1, 2), build(2000, 2, "hbar", 3, 4)]), file("b", [move(500, 1, 5, 6)])]));
  assert.equal(merged.orders.length, 3);
  assert.deepEqual(merged.orders.map((o) => [o.x, o.y]), [[1, 2], [3, 4], [5, 6]]);
  assert.equal(merged.lengthMs, 600_000);
  assert.equal(mergedOrders(read([])).orders.length, 0);
});
