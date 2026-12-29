import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileInfo } from "../../extensions/api";
import { changesBetween, changeSummary, checkpointName, checkpointState, checkpointTime, extrasOf, fingerprint, isExtra, inCheckpoint, newestFirst, recoveredOf, toPrune, type Manifest } from "./checkpoints";

test("a checkpoint's name carries its time, for maps and campaigns", () => {
  const at = new Date(2026, 10, 5, 9, 7, 3);
  assert.match(checkpointName("C:\\p\\build\\My Map.w3x", at), /^My Map 2026-11-05 09-07-03[+-]\d{4}\.w3x$/);
  assert.match(checkpointName("C:/p/build/Saga.w3n", at), /^Saga 2026-11-05 09-07-03[+-]\d{4}\.w3n$/);
  assert.equal(checkpointTime("My Map 2026-11-05 09-07-03.w3x"), at.getTime());
  assert.equal(checkpointTime("My Map.w3x"), null);
  for (const bad of ["2026-13-45 99-99-99", "2026-02-30 10-00-00", "2026-11-05 24-00-00"]) assert.equal(checkpointTime(`M ${bad}.w3x`), null, bad);
  assert.equal(checkpointTime("My Map 2026-11-05.w3x"), null);
});

test("newest first; other files don't count", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "notes.txt", "a 2026-03-01 00-00-00.w3x", "a 2026-02-01 00-00-00.w3x"];
  assert.deepEqual(newestFirst(names).map((c) => c.name), ["a 2026-03-01 00-00-00.w3x", "a 2026-02-01 00-00-00.w3x", "a 2026-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 2), ["a 2026-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 5), []);
});

test("pruning always leaves the newest, and never touches other files", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "a 2026-03-01 00-00-00.w3x", "precious.w3x"];
  assert.deepEqual(toPrune(names, 0), ["a 2026-01-01 00-00-00.w3x"]);
});

test("recovered checkpoints count toward the number kept and go with the others, oldest first", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "a 2026-03-01 00-00-00.w3x", "recovered/a 2025-01-01 00-00-00.w3x"];
  assert.deepEqual(toPrune(names, 1), ["recovered/a 2025-01-01 00-00-00.w3x", "a 2026-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 2), ["recovered/a 2025-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 3), []);
  // The list of regular checkpoints doesn't have them.
  assert.deepEqual(newestFirst(names).map((c) => c.name), ["a 2026-03-01 00-00-00.w3x", "a 2026-01-01 00-00-00.w3x"]);
  // A recovered one is younger than an old regular one: the regular one goes first.
  assert.deepEqual(toPrune(["a 2020-01-01 00-00-00.w3x", "recovered/a 2026-01-01 00-00-00.w3x", "a 2026-03-01 00-00-00.w3x"], 2), ["a 2020-01-01 00-00-00.w3x"]);
});

test("a recovered checkpoint without a time in its name is timed by its file's last write; one without any is the oldest", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "recovered/x.w3x", "recovered/y.w3x", "recovered/z.w3x"];
  const times: Record<string, number> = { "recovered/x.w3x": new Date(2026, 5, 1).getTime(), "recovered/y.w3x": new Date(2019, 5, 1).getTime() };
  assert.deepEqual(toPrune(names, 2, (n) => times[n] ?? null), ["recovered/z.w3x", "recovered/y.w3x"]);
});

test("pruning never returns a protected name (one being restored), though it still counts", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "a 2026-02-01 00-00-00.w3x", "recovered/old.w3x"];
  assert.deepEqual(toPrune(names, 1, () => 0, new Set(["recovered/old.w3x"])), ["a 2026-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 1, () => 0), ["recovered/old.w3x", "a 2026-01-01 00-00-00.w3x"], "control: unprotected, it goes");
});

test("what changed between two checkpoints' files, and how it reads", () => {
  const before: Manifest = { "map/a": "1:x", "map/b": "2:y", "map/gone": "3:z" };
  const after: Manifest = { "map/a": "1:x", "map/b": "2:CHANGED", "map/new": "4:w", "map/also": "5:v" };
  const c = changesBetween(before, after);
  assert.deepEqual(c, { added: ["map/also", "map/new"], changed: ["map/b"], removed: ["map/gone"] });
  assert.equal(changeSummary(c), "1 changed, 2 added, 1 removed");
  assert.equal(changeSummary(changesBetween(before, before)), "no changes");
  assert.equal(changeSummary({ added: [], changed: [], removed: ["x"] }), "1 removed");
  // The same size with other contents is a change (the hash), a stamp without a hash falls back to the time.
  assert.notEqual(fingerprint({ size: 4, modified: 1, hash: "aa" }), fingerprint({ size: 4, modified: 1, hash: "bb" }));
  assert.notEqual(fingerprint({ size: 4, modified: 1 }), fingerprint({ size: 4, modified: 2 }));
  assert.deepEqual([inCheckpoint("map/war3map.j"), inCheckpoint("maps/ch1/map/x"), inCheckpoint("build/x"), inCheckpoint("mapx/y")], [true, true, false, false]);
});

test("recovered checkpoints: files directly in recovered/, with the time their name carries or none", () => {
  const names = ["a 2026-01-01 00-00-00.w3x", "recovered/a 2025-01-01 00-00-00.w3x", "recovered\\stray.w3x", "recovered/deeper/b 2025-01-01 00-00-00.w3x", "other/c 2025-01-01 00-00-00.w3x"];
  assert.deepEqual(recoveredOf(names), [
    { name: "recovered/a 2025-01-01 00-00-00.w3x", time: new Date(2025, 0, 1).getTime() },
    { name: "recovered\\stray.w3x", time: null },
  ]);
  // Not among the regular ones, but pruned with them (deeper folders and other folders never).
  assert.deepEqual(newestFirst(names).map((c) => c.name), ["a 2026-01-01 00-00-00.w3x"]);
  assert.deepEqual(toPrune(names, 0), ["recovered\\stray.w3x", "recovered/a 2025-01-01 00-00-00.w3x"]);
});

test("when a checkpoint is due", () => {
  const file = (modified: number, size = 10): FileInfo => ({ path: "map/x", size, modified });
  const min = 60_000, big = 1 << 30;
  assert.equal(checkpointState([file(100)], null, 200, 5 * min, big), "due", "the first comes at once");
  assert.equal(checkpointState([], null, 200, 5 * min, big), "unchanged");
  assert.equal(checkpointState([file(100)], 200, 10 * min, 5 * min, big), "unchanged");
  assert.equal(checkpointState([file(300)], 200, 2 * min, 5 * min, big), "wait");
  assert.equal(checkpointState([file(300)], 200, 6 * min, 5 * min, big), "due");
  assert.equal(checkpointState([file(300, big + 1)], 200, 6 * min, 5 * min, big), "too large");
});

test("what a checkpoint keeps beside its pack: .w3proj and unnamed, a chapter's too, not caches, backups or map files", () => {
  for (const p of [".w3proj/pathing.json", ".w3proj/formats/a/b.json", "unnamed/x.bin", "maps/Ch 1/.w3proj/pruned-strings.json", "maps/Ch 1/unnamed/y"]) assert.ok(isExtra(p), p);
  for (const p of [".w3proj/derived/x", ".w3proj/replaced-scripts/a.j", ".w3proj/extensions/e/index.js", "map/war3map.j", "maps/Ch 1/map/war3map.w3e", ".w3proj", "maps/.w3proj/x", "build/a"]) assert.ok(!isExtra(p), p);
});

test("a checkpoint's kept files are found by its name; without the complete marker it is an older one", () => {
  const names = ["A 2026-11-05 09-07-03.w3x", "A 2026-11-05 09-07-03.w3x.extra/.w3proj/pathing.json", "A 2026-11-05 09-07-03.w3x.extra/.complete", "B 2026-11-05 10-00-00.w3x", "B 2026-11-05 10-00-00.w3x.extra/.w3proj/x"];
  assert.deepEqual(extrasOf(names, "A 2026-11-05 09-07-03.w3x"), { files: [".w3proj/pathing.json"], complete: true });
  assert.equal(extrasOf(names, "B 2026-11-05 10-00-00.w3x").complete, false, "half written: not trusted");
  assert.deepEqual(extrasOf(names, "C.w3x"), { files: [], complete: false });
  assert.deepEqual(newestFirst(names).map((c) => c.name), ["B 2026-11-05 10-00-00.w3x", "A 2026-11-05 09-07-03.w3x"], "the kept files are no checkpoints");
});

test("a name tells its offset from UTC: in the hour the clocks go back, the later checkpoint is the newer one", () => {
  // Germany, 2026-10-25: 02:50 summer time, then 02:10 winter time 20 minutes later.
  const before = "a 2026-10-25 02-50-00+0200.w3x", after = "a 2026-10-25 02-10-00+0100.w3x";
  assert.equal(checkpointTime(before), Date.UTC(2026, 9, 25, 0, 50));
  assert.equal(checkpointTime(after), Date.UTC(2026, 9, 25, 1, 10));
  assert.deepEqual(newestFirst([before, after]).map((c) => c.name), [after, before]);
  assert.deepEqual(toPrune([after, before], 1), [before]);
  assert.equal(checkpointTime("a 2026-01-01 00-00-00-0330.w3x"), Date.UTC(2026, 0, 1, 3, 30));
  for (const bad of ["2026-02-30 10-00-00+0100", "2026-01-01 10-00-00+9900", "2026-01-01 10-00-00+01"]) assert.equal(checkpointTime(`a ${bad}.w3x`), null, bad);
  const at = new Date(2026, 6, 5, 9, 7, 3);
  assert.match(checkpointName("a.w3x", at), /^a 2026-07-05 09-07-03[+-]\d{4}\.w3x$/);
  assert.equal(checkpointTime(checkpointName("a.w3x", at)), at.getTime());
});
