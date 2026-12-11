// Reading Test Map's recordings back (recording.ts): the newest run's chunk files, the Preload files' records, tracks
// and deaths; and what a stranger's or a damaged file in the game's folder does (nothing but be passed over).

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHUNK_LINES, chunkName, MAX_CHUNKS, MAX_RUN_BYTES, newestRun, preloadStrings, readChunk, readRecording, recordingKey, recordingRun, typeText, type ListedFile } from "./recording";
import { mulberry32 } from "./testhelpers/testutil";

/** A chunk file as the game writes the Preload buffer (docs/formats/test-recording.md). */
const file = (records: string[], nl = "\r\n") => ["function PreloadFiles takes nothing returns nothing", "", "\tcall PreloadStart()", ...records.map((r) => `\tcall Preload( "${r}" )`), "\tcall PreloadEnd( 0.0 )", "", "endfunction", ""].join(nl);
const head = (n: number, t = 0) => `w3ps 1 m run1 ${n} 2000 ${t}`;

test("the newest run is the one whose chunk 0 is newest; its chunks follow while they are there and not an earlier game's", () => {
  const f = (name: string, mtimeMs: number, size = 10): ListedFile => ({ name, mtimeMs, size });
  const files = [
    f("m-old-0.txt", 1000), f("m-old-1.txt", 2000),
    f("m-new-0.txt", 50_000), f("m-new-1.txt", 60_000), f("m-new-2.txt", 70_000),
    // An earlier game of the same test copy went on longer: its chunk 3 is older than this game's chunk 0.
    f("m-new-3.txt", 40_000), f("m-new-4.txt", 80_000),
    // Another map's, a newer one; not a recording's name; a chunk number with a leading zero.
    f("other-x-0.txt", 99_000), f("m-new.txt", 99_000), f("m-new-05.txt", 99_000),
  ];
  const r = newestRun(files, "m");
  assert.equal(r?.run, "new");
  assert.deepEqual(r?.files.map((x) => x.name), ["m-new-0.txt", "m-new-1.txt", "m-new-2.txt"]);
  assert.equal(newestRun(files, "nothing"), null);
  // A run without chunk 0 (it was cut) isn't one.
  assert.equal(newestRun([f("m-a-1.txt", 5)], "m"), null);
  // Names compare without case (a Windows folder).
  assert.equal(newestRun([f("M-A-0.TXT", 5)], "m")?.run, "a");
});

test("a run is capped at MAX_CHUNKS files and MAX_RUN_BYTES, and says so", () => {
  const many = Array.from({ length: MAX_CHUNKS + 5 }, (_, n) => ({ name: chunkName("m", "r", n), mtimeMs: 1000 + n, size: 1 }));
  const r = newestRun(many, "m")!;
  assert.equal(r.files.length, MAX_CHUNKS);
  assert.match(r.stopped ?? "", /more than 10000 chunk files/);
  const big = [0, 1, 2].map((n) => ({ name: chunkName("m", "r", n), mtimeMs: 1000, size: MAX_RUN_BYTES / 2 - 1 }));
  const b = newestRun(big, "m")!;
  assert.equal(b.files.length, 2);
  assert.match(b.stopped ?? "", /more than 64 MB/);
});

test("only call Preload( \"…\" ) lines are records: the function around them, other calls and junk are passed over", () => {
  const text = ["function PreloadFiles takes nothing returns nothing", "  call PreloadStart()", "call Preload( \"a b\" )", "\tcall Preload(\"c\")\r", "call Preload( \"no end\"", "call Preload( \"x\" ) extra", "callPreload( \"y\" )", "call Preloader( \"z\" )", `call Preload( "${"q".repeat(400)}" )`, "call PreloadEnd( 0.0 )", "endfunction"].join("\n");
  assert.deepEqual(preloadStrings(text), ["a b", "c"]);
  assert.deepEqual(preloadStrings(file(["one", "two"], "\n")), ["one", "two"]);
  assert.equal(preloadStrings(Array(100).fill("call Preload( \"r\" )").join("\n"), 10).length, 10, "at most max");
});

test("a chunk whose header isn't its own (another map, run, chunk or version) counts as none; records before a header are skipped", () => {
  assert.ok(readChunk(file([head(0)]), "m", "run1", 0));
  for (const h of ["w3ps 1 x run1 0 2000 0", "w3ps 1 m run2 0 2000 0", "w3ps 1 m run1 1 2000 0", "w3ps 3 m run1 0 2000 0"]) assert.equal(readChunk(file([h]), "m", "run1", 0), null, h);
  assert.equal(readChunk(file(["p 1 2 0 3 0 0"]), "m", "run1", 0), null, "no header");
  const c = readChunk(file(["p 1 2 0 3 0 0", head(0), "w3ps 1 m run1 0 2000 0"]), "m", "run1", 0);
  assert.equal(c, null, "a second header in one file");
});

test("records out of range or of the wrong shape are counted as skipped, not taken", () => {
  const bad = ["p 1 2 0 3 4", "p 1 2 0 3 4 5 6", "p -1 2 0 3 4 5", "p 1 0 0 3 4 5", "p 1 2 40 3 4 5", "p 1 2 0 3 9999999 5", "p 1.5 2 0 3 4 5", "p 1 2 0 x 4 5",
    "d 1 2 0 3 -1 4 5", "d 1 2 0 3 4 5", "c 99", "c", "z 1 2", "p 99999999999999 2 0 3 4 5"];
  const c = readChunk(file([head(0), ...bad, "p 10 7 1 3 -4 5"]), "m", "run1", 0)!;
  assert.equal(c.skipped, bad.length);
  assert.deepEqual(c.points, [{ t: 10, unit: 7, owner: 1, type: 3, x: -4, y: 5 }]);
});

test("tracks: a unit's points in time order across chunks, a death ends its track, the number reused by a new unit starts another", () => {
  const c0 = file([head(0), "c 5 1", "p 2000 10 0 100 0 0", "p 2000 11 1 100 64 0", "d 2500 11 1 100 10 70 0", "p 4000 10 0 100 32 0"]);
  const c1 = file([head(1, 10000), "p 12000 10 0 100 96 0", "p 12000 11 0 200 500 500", "d 12500 12 1 300 0 7 7"]);
  const r = readRecording([c0, c1], "m", "run1");
  assert.equal(r.chunks, 2);
  assert.equal(r.endMs, 12500);
  assert.deepEqual(r.colors, [5, 1]);
  assert.deepEqual(r.tracks.map((t) => [t.unit, t.type, t.points.map((p) => p.x), t.death ? t.death.killer : -1]), [
    [10, 100, [0, 32, 96], -1],
    [11, 100, [64, 70], 10],
    [11, 200, [500], -1],
    // Made and killed between two ticks, by nothing known (0).
    [12, 300, [7], 0],
  ]);
  assert.equal(r.deaths.length, 2);
  // A chunk of another run in the middle ends the recording there, said.
  const cut = readRecording([c0, file(["w3ps 1 m other 1 2000 0"])], "m", "run1");
  assert.equal(cut.chunks, 1);
  assert.match(cut.stopped ?? "", /chunk 1/);
});

test("hostile files: random bytes, cut and spliced recordings never throw and stay within their caps (seeded)", () => {
  const seed = 0x5eed_2026;
  const rand = mulberry32(seed);
  const good = file([head(0), "c 0 1", ...Array.from({ length: 50 }, (_, i) => `p ${i * 100} ${i + 1} ${i % 3} 1751543663 ${i * 10} ${-i * 10}`), "d 6000 3 2 1751543663 1 30 -30"]);
  let read = 0, empty = 0;
  for (let round = 0; round < 400; round++) {
    let text: string;
    const kind = round % 4;
    if (kind === 0) text = Array.from({ length: Math.floor(rand() * 4000) }, () => String.fromCharCode(Math.floor(rand() * 256))).join("");
    else if (kind === 1) text = good.slice(0, Math.floor(rand() * good.length));
    else if (kind === 2) { const a = Math.floor(rand() * good.length), b = Math.floor(rand() * good.length); text = good.slice(0, Math.min(a, b)) + good.slice(Math.max(a, b)) + good.slice(Math.min(a, b), Math.max(a, b)); }
    else text = good.replace(/\d/g, (d) => (rand() < 0.05 ? String.fromCharCode(33 + Math.floor(rand() * 90)) : d));
    const r = readRecording([text], "m", "run1");
    if (r.chunks) read++; else empty++;
    assert.ok(r.tracks.length <= 52 && r.deaths.length <= 1 && Number.isFinite(r.endMs), `seed ${seed} round ${round}`);
  }
  // Count what happened: some damaged files still read, some don't.
  assert.ok(read > 50 && empty > 50, `read ${read}, empty ${empty} (seed ${seed})`);
});

test("a file of one huge line, or of far more records than a chunk holds, is read only up to its caps, quickly", () => {
  const t0 = Date.now();
  assert.deepEqual(preloadStrings("call Preload( \"" + "x".repeat(8 << 20)), []);
  const huge = file([head(0), ...Array(CHUNK_LINES * 10).fill("p 1 2 0 3 4 5")]);
  const c = readChunk(huge, "m", "run1", 0)!;
  assert.equal(c.points.length, CHUNK_LINES * 4 - 1, "records past four chunks' worth are not read");
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
});

test("names: the map key, run ids and type ids", () => {
  assert.equal(recordingKey("Maps/Test/WorldEditTestMap.w3x"), "worldedittestmap");
  assert.equal(recordingKey(""), "map");
  assert.equal(recordingKey("x".repeat(80) + ".w3m").length, 40);
  assert.equal(recordingRun(1_800_000_000_000), (1_800_000_000_000).toString(36));
  assert.equal(typeText(0x68666f6f), "hfoo");
  assert.equal(typeText(5), "5");
});

test("version 2 adds the trigger trace's g records; a version 1 file still opens, its g lines are not records", () => {
  const v2 = (n: number, ...r: string[]) => file([`w3ps 2 m run1 ${n} 2000 0`, "c 0 1", ...r]);
  const rec = readRecording([
    v2(0, "p 2000 7 0 5 1 1", "g 10 Start 200 200", "g 1500 Other_Trigger 1 0", "g 5 Late 3 2"),
    v2(1, "g 2010 Start 200 150"),
  ], "m", "run1");
  assert.equal(rec.version, 2);
  assert.deepEqual(rec.triggers, [
    { t: 5, name: "Late", fires: 3, passes: 2 }, { t: 10, name: "Start", fires: 200, passes: 200 },
    { t: 1500, name: "Other_Trigger", fires: 1, passes: 0 }, { t: 2010, name: "Start", fires: 200, passes: 150 },
  ]);
  assert.equal(rec.endMs, 2010, "a trigger record moves the recording's end");
  assert.equal(rec.skipped, 0);
  // Version 1: the same file with its old header reads, the g line isn't known there.
  const old = readRecording([file([head(0), "p 2000 7 0 5 1 1", "g 10 Start 2 2"])], "m", "run1");
  assert.equal(old.version, 1);
  assert.deepEqual(old.triggers, []);
  assert.equal(old.tracks.length, 1);
  assert.equal(old.skipped, 1);
  // A mix of versions across chunks reads; the highest is reported.
  assert.equal(readRecording([file([head(0)]), v2(1, "g 3 A 1 1")], "m", "run1").version, 2);
});

test("hostile g records are passed over: bad numbers, names, counts; and a flood is capped", () => {
  const bad = ["g", "g 1 A 1", "g -1 A 1 1", "g 1 A 0 0", "g 1 A 1 2", "g 1 A b 1", "g 1 a-b 1 1", `g 1 ${"n".repeat(61)} 1 1`, "g 1  1 1", "g 1 A 1 1 1", "g 99999999999999 A 1 1", "g 1 A 1 -1", "g 1.5 A 1 1"];
  const rec = readRecording([file(["w3ps 2 m run1 0 2000 0", ...bad, "g 1 Fine 1 1"])], "m", "run1");
  assert.deepEqual(rec.triggers.map((t) => t.name), ["Fine"]);
  assert.equal(rec.skipped, bad.length);
  const rnd = mulberry32(7);
  const chars = ["g", " ", "1", "-", "A", "_", "9", "x"];
  const lines = Array.from({ length: 3000 }, () => Array.from({ length: Math.floor(rnd() * 20) }, () => chars[Math.floor(rnd() * chars.length)]).join(""));
  const fuzz = readRecording([file(["w3ps 2 m run1 0 2000 0", ...lines])], "m", "run1");
  for (const t of fuzz.triggers) assert.ok(t.fires >= 1 && t.passes <= t.fires && /^\w{1,60}$/.test(t.name) && t.t >= 0);
});
