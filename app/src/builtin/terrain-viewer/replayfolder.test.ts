import assert from "node:assert/strict";
import { test } from "node:test";
import { changedSince, foldReplays, mapIdentity, median, mergedOrders, readFolder, rememberedEntry, summaryText, EXPANSION_RADIUS, type FolderMap, type FolderRead, type FolderReplay, type Skipped } from "./replayfolder";
import { mapMatch, mapNameMd5, recordedMatch, type RecordedMap, type ReplayData, type ReplayOrder } from "./replaydata";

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
  assert.equal(foldReplays(read([], []), MAP, "m").summary, "The folder holds no replay (.w3g or .nwg file).");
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

const MD5 = "e2524b1b34635b27fcd15b2468c342bc", SHA1 = "de18dd80cfaa320972e85aa7cc1a912162bc78a6";
/** A replay as the NetEase platform names its map: the file's MD5, upper case, forward slashes. */
const nwg = (md5 = MD5) => replay(`Maps/dz/rpg/${md5.toUpperCase()}.w3x`, [move(1, 1, 0, 0)]);

test("a replay is this map's by its file name, the MD5 its name is, or the SHA-1 in its settings", () => {
  const id = { name: "C:\\p\\build\\Tide.w3x", md5: [MD5], sha1: [SHA1] };
  assert.equal(mapNameMd5(`Maps/dz/rpg/${MD5.toUpperCase()}.w3x`), MD5);
  assert.equal(mapNameMd5(`maps\\x\\${MD5}.W3M`), MD5);
  assert.equal(mapNameMd5(`Maps/${MD5.slice(1)}.w3x`), "", "31 digits");
  assert.equal(mapNameMd5("Maps/Tide.w3x"), "");
  assert.equal(mapMatch(replay("maps\\W3C\\tide.w3x", []), id), "name");
  assert.equal(mapMatch(replay("", []), id), "name", "a replay of no map name is taken, as before");
  assert.equal(mapMatch(nwg(), id), "md5");
  assert.equal(mapMatch({ mapPath: "maps\\Renamed.w3x", mapSha1: SHA1 }, id), "sha1");
  // Controls: another hash, or no hashes known (no packed map), isn't this map; the name alone still is.
  assert.equal(mapMatch(nwg("0".repeat(32)), id), null);
  assert.equal(mapMatch({ mapPath: "maps\\Renamed.w3x", mapSha1: "1".repeat(40) }, id), null);
  assert.equal(mapMatch(nwg(), "C:\\p\\build\\Tide.w3x"), null);
  assert.equal(mapMatch(replay("Maps/Tide.w3x", []), "Tide.w3x"), "name");
});

test("readFolder counts by hash, groups the other map names, and counts a group or every replay on request", async () => {
  const files: Record<string, unknown> = {
    "a.w3g": { replay: replay("Maps/Test/Tide.w3x", []) },
    "b.nwg": { replay: nwg() },
    "c.w3g": { replay: { ...replay("maps\\Renamed.w3x", []), mapSha1: SHA1 } },
    "d.nwg": { replay: nwg("a".repeat(32)) },
    "e.nwg": { replay: nwg("a".repeat(32)) },
    "f.w3g": { replay: replay("Maps/Elsewhere.w3x", []) },
  };
  const invoke = async (cmd: string, args: Record<string, unknown>) => cmd === "replay_folder_list" ? Object.keys(files) : files[String(args.path).split("/").pop()!];
  const id = { name: "/p/build/Tide.w3x", md5: [MD5], sha1: [SHA1] };
  const got = await readFolder(invoke, "/r", id);
  assert.deepEqual(got.replays.map((r) => [r.file, r.by]), [["a.w3g", "name"], ["b.nwg", "md5"], ["c.w3g", "sha1"]]);
  assert.deepEqual(got.skipped.map((s) => [s.file, s.map]), [["d.nwg", "a".repeat(32)], ["e.nwg", "a".repeat(32)], ["f.w3g", "elsewhere"]]);
  const r = foldReplays(got, MAP, id.name);
  assert.deepEqual(r.otherMaps, [{ name: "a".repeat(32), count: 2 }, { name: "elsewhere", count: 1 }], "most first");
  assert.equal(r.summary, "3 replays of tide read (2 by the map file's hash), 3 skipped: 3 of another map.");
  assert.equal(r.byHash, 2);
  // The group counted as this map (its name as printed, any case or with the extension), then every replay.
  const counted = await readFolder(invoke, "/r", id, { countMaps: [`${"A".repeat(32)}.w3x`] });
  assert.deepEqual(counted.replays.filter((x) => x.by === "counted").map((x) => x.file), ["d.nwg", "e.nwg"]);
  const cr = foldReplays(counted, MAP, id.name, { countMaps: [`${"A".repeat(32)}.w3x`] });
  assert.deepEqual([cr.replays, cr.byRequest, cr.counted, cr.otherMaps], [5, 2, ["a".repeat(32)], [{ name: "elsewhere", count: 1 }]]);
  assert.match(cr.summary, /^5 replays of tide read \(2 by the map file's hash, 2 counted as this map on request\), 1 skipped/);
  const all = await readFolder(invoke, "/r", id, { anyMap: true });
  assert.deepEqual([all.replays.length, all.skipped.length], [6, 0]);
  // Control: without the hashes, the .nwg and the renamed .w3g are skipped too.
  assert.deepEqual((await readFolder(invoke, "/r", id.name)).replays.map((x) => x.file), ["a.w3g"]);
});

test("mapIdentity hashes the release output and the test copy; a missing file is passed over, an unreadable one said", async () => {
  const asked: unknown[] = [];
  const invoke = async (cmd: string, args: Record<string, unknown>) => {
    asked.push([cmd, args.paths ?? args.root]);
    return cmd === "replay_map_sources" ? { maps: [], problems: [] } : [{ path: "/p/build/Tide.w3x", md5: MD5, sha1: SHA1 }, { path: "/p/build/test/Tide.w3x", error: "permission denied" }];
  };
  const { identity, hashed } = await mapIdentity(invoke, "/p", "/p/build/Tide.w3x");
  assert.deepEqual(asked, [["replay_map_hashes", ["/p/build/Tide.w3x", "/p/build/test/Tide.w3x"]], ["replay_map_sources", "/p"]]);
  assert.deepEqual(identity, { name: "/p/build/Tide.w3x", md5: [MD5], sha1: [SHA1], names: [] });
  const r = foldReplays(read([]), MAP, "m", { hashed });
  assert.ok(r.notes.some((n) => n.includes("/p/build/test/Tide.w3x") && n.includes("permission denied")), r.notes.join("\n"));
  const missing = await mapIdentity(async (cmd) => cmd === "replay_map_sources" ? {} : [{ path: "/p/build/Tide.w3x", missing: true }, { path: "/p/build/test/Tide.w3x", missing: true }], "/p", "/p/build/Tide.w3x");
  assert.deepEqual([missing.identity.md5, foldReplays(read([]), MAP, "m", { hashed: missing.hashed }).notes.some((n) => n.includes("couldn't be hashed"))], [[], false]);
});

test("the heat map's replay holds every read replay's orders", () => {
  const merged = mergedOrders(read([file("a", [move(1000, 1, 1, 2), build(2000, 2, "hbar", 3, 4)]), file("b", [move(500, 1, 5, 6)])]));
  assert.equal(merged.orders.length, 3);
  assert.deepEqual(merged.orders.map((o) => [o.x, o.y]), [[1, 2], [3, 4], [5, 6]]);
  assert.equal(merged.lengthMs, 600_000);
  assert.equal(mergedOrders(read([])).orders.length, 0);
});

// The map identities a project records (w3proj.toml [[replay.maps]]): the import source's SHA-1 and MD5, a file added,
// a group's name or MD5 remembered. Made up: the hashes are of no real map.
const SRC_SHA1 = "5".repeat(40), SRC_MD5 = "6".repeat(32), KEPT_MD5 = "7".repeat(32);
const RECORDED: RecordedMap[] = [
  { from: "import", file: "Tide Original.w3x", size: 10, sha1: SRC_SHA1, md5: SRC_MD5, date: "2026-12-01T10:00:00Z", map_digest: "then" },
  { from: "remembered", name: "tide-old", date: "2026-12-02T10:00:00Z", map_digest: "then" },
  { from: "remembered", md5: KEPT_MD5 },
];
/** The backend's answers: the project's own packed map (MD5/SHA1 above), the recorded identities, the map digest now. */
function backend(files: Record<string, unknown>, o: { recorded?: RecordedMap[] | Error; digest?: string | null } = {}) {
  const asked: string[] = [];
  const invoke = async (cmd: string, args: Record<string, unknown>) => {
    asked.push(cmd);
    if (cmd === "replay_map_hashes") return [{ path: "/p/build/Tide.w3x", md5: MD5, sha1: SHA1 }, { path: "/p/build/test/Tide.w3x", missing: true }];
    if (cmd === "replay_map_sources") { if (o.recorded instanceof Error) throw o.recorded; return { maps: o.recorded ?? RECORDED, problems: [] }; }
    if (cmd === "replay_map_digest") return o.digest === undefined ? "now" : o.digest;
    return cmd === "replay_folder_list" ? Object.keys(files) : files[String(args.path).split("/").pop()!];
  };
  return { invoke, asked };
}
const RECORDED_FILES: Record<string, unknown> = {
  "own.nwg": { replay: nwg() },
  "src.w3g": { replay: { ...replay("maps\\Download\\Tide Original.w3x", []), mapSha1: SRC_SHA1.toUpperCase() } },
  "src.nwg": { replay: nwg(SRC_MD5) },
  "old.w3g": { replay: replay("Maps/W3C/Tide-Old.w3x", []) },
  "kept.nwg": { replay: nwg(KEPT_MD5) },
  "other.w3g": { replay: replay("Maps/Elsewhere.w3x", []) },
};

test("replays match by each kind of recorded identity: the import source's SHA-1 and MD5, a remembered name and MD5", async () => {
  const { invoke } = backend(RECORDED_FILES);
  const { identity, own, recorded } = await mapIdentity(invoke, "/p", "/p/build/Tide.w3x");
  assert.deepEqual(own, { name: "/p/build/Tide.w3x", md5: [MD5], sha1: [SHA1] }, "own: the packed files alone");
  assert.deepEqual([identity.md5, identity.sha1, identity.names], [[MD5, SRC_MD5, KEPT_MD5], [SHA1, SRC_SHA1], ["tide-old"]]);
  const got = await readFolder(invoke, "/r", identity);
  assert.deepEqual(got.replays.map((r) => [r.file, r.by]), [["own.nwg", "md5"], ["src.w3g", "sha1"], ["src.nwg", "md5"], ["old.w3g", "name"], ["kept.nwg", "md5"]]);
  assert.deepEqual(got.skipped.map((s) => s.file), ["other.w3g"]);
  assert.equal(recordedMatch((RECORDED_FILES["src.w3g"] as { replay: ReplayData }).replay, recorded.maps)?.from, "import");
  // Control: without the recorded identities only the project's own packed map's replay goes in.
  assert.deepEqual((await readFolder(invoke, "/r", own)).replays.map((r) => r.file), ["own.nwg"]);
  // An identity removed no longer counts its replays.
  const fewer = await mapIdentity(backend(RECORDED_FILES, { recorded: RECORDED.slice(0, 2) }).invoke, "/p", "/p/build/Tide.w3x");
  assert.deepEqual((await readFolder(invoke, "/r", fewer.identity)).skipped.map((s) => s.file), ["kept.nwg", "other.w3g"]);
});

test("a group is remembered by its MD5 when its name is one, else by its name, and then counts without the button", async () => {
  assert.deepEqual(rememberedEntry("A".repeat(32)), { md5: "a".repeat(32) });
  assert.deepEqual(rememberedEntry("Elsewhere.w3x"), { name: "elsewhere" });
  const { invoke } = backend(RECORDED_FILES, { recorded: [{ from: "remembered", ...rememberedEntry("elsewhere") }] });
  const { identity } = await mapIdentity(invoke, "/p", "/p/build/Tide.w3x");
  assert.deepEqual((await readFolder(invoke, "/r", identity)).replays.find((r) => r.file === "other.w3g")?.by, "name");
});

test("a manifest whose identities can't be read is said, not taken as none", async () => {
  const { invoke } = backend(RECORDED_FILES, { recorded: new Error("w3proj.toml: expected a value") });
  const { identity, recorded } = await mapIdentity(invoke, "/p", "/p/build/Tide.w3x");
  assert.deepEqual(identity.sha1, [SHA1]);
  const r = foldReplays(await readFolder(invoke, "/r", identity), MAP, "/p/build/Tide.w3x", { recorded });
  assert.ok(r.notes.some((n) => n.includes("couldn't be read") && n.includes("expected a value")), r.notes.join("\n"));
});

test("replays that went in through a recorded identity of a map changed since get one line; the digest is asked only then", async () => {
  const { invoke, asked } = backend(RECORDED_FILES);
  const { identity, own, recorded } = await mapIdentity(invoke, "/p", "/p/build/Tide.w3x");
  const got = await readFolder(invoke, "/r", identity);
  const line = await changedSince(invoke, "/p", got, own, recorded.maps);
  assert.equal(line, "3 replays went in through a map recorded for this project (Tide Original.w3x, recorded 2026-12-01; tide-old, recorded 2026-12-02), and the project's map has changed since: their orders may point at places that moved.");
  assert.equal(foldReplays(got, MAP, "m", { recorded, changed: line }).changed, line);
  // Through the import source alone: said so.
  const src = { ...got, replays: got.replays.filter((r) => r.file.startsWith("src")) };
  assert.match((await changedSince(invoke, "/p", src, own, recorded.maps))!, /^2 replays went in through the map file this project was imported from \(Tide Original\.w3x, recorded 2026-12-01\)/);
  // Control: the map as it was then: no line.
  assert.equal(await changedSince(backend(RECORDED_FILES, { digest: "then" }).invoke, "/p", got, own, recorded.maps), undefined);
  // Only the project's own packed map's replay (and an entry with no digest): the digest isn't asked.
  asked.length = 0;
  const ownOnly = { ...got, replays: got.replays.filter((r) => r.file === "own.nwg" || r.file === "kept.nwg") };
  assert.equal(await changedSince(invoke, "/p", ownOnly, own, recorded.maps), undefined);
  assert.deepEqual(asked, []);
  assert.equal(foldReplays(ownOnly, MAP, "m", { recorded }).changed, undefined);
});
