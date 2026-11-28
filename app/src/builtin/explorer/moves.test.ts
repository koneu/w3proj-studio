import assert from "node:assert/strict";
import { test } from "node:test";
import { copyName, expandMoves, planCopies, planDrops, planMoves, takenOnDisk } from "./moves";

const none = () => false;

test("files and folders move into a folder, or to the top", () => {
  assert.deepEqual(planMoves(["map/a.txt", "docs"], "other", none), { moves: [["map/a.txt", "other/a.txt"], ["docs", "other/docs"]], problem: null });
  assert.deepEqual(planMoves(["map/sub/a.txt"], "", none).moves, [["map/sub/a.txt", "a.txt"]]);
});

test("what's inside a selected folder goes with it", () => {
  assert.deepEqual(planMoves(["docs", "docs/a.txt", "docs/x/b.txt"], "other", none).moves, [["docs", "other/docs"]]);
  assert.deepEqual(planMoves(["docs", "docs2/a.txt"], "other", none).moves.length, 2);
});

test("already there: nothing to do", () => {
  assert.deepEqual(planMoves(["map/a.txt"], "map", none), { moves: [], problem: null });
  assert.deepEqual(planMoves(["Map/a.txt"], "map", none), { moves: [], problem: null });
});

test("not into itself", () => {
  assert.match(planMoves(["docs"], "docs", none).problem!, /into itself/);
  assert.match(planMoves(["docs"], "docs/sub", none).problem!, /into itself/);
  assert.equal(planMoves(["docs"], "docs2", none).problem, null);
});

test("a name that's taken, on disk or by another moved file", () => {
  assert.match(planMoves(["a/x.txt"], "b", (p) => p === "b/x.txt").problem!, /b\/x.txt already exists/);
  assert.match(planMoves(["a/x.txt", "c/X.txt"], "b", none).problem!, /already exists/);
});

test("nothing happens when one of them can't move", () => {
  assert.deepEqual(planMoves(["a/ok.txt", "docs"], "docs/sub", none).moves, []);
});

test("what the project needs stays", () => {
  assert.match(planMoves(["map"], "other", none).problem!, /has to stay/);
  assert.match(planMoves(["w3proj.toml"], "other", none).problem!, /has to stay/);
  assert.equal(planMoves(["map/w3proj.toml"], "other", none).problem, null);
});

test("takenOnDisk asks the disk, not the file list", async () => {
  const moves = [["a/x.txt", "b/x.txt"], ["a/y.txt", "b/y.txt"]] as const;
  const asked: string[] = [];
  const disk = new Set(["b/y.txt"]);
  const ask = async (p: string) => { asked.push(p); return disk.has(p); };
  assert.equal(await takenOnDisk(moves, ask), "b/y.txt already exists.");
  assert.deepEqual(asked, ["b/x.txt", "b/y.txt"]);
  // Control: nothing there, no problem.
  assert.equal(await takenOnDisk(moves, async () => false), null);
  // Can't be told: not free.
  assert.match((await takenOnDisk(moves, async () => { throw new Error("denied"); }))!, /b\/x\.txt can't be checked: denied/);
});

test("copy names are VS Code's: name copy.ext, name copy 2.ext", () => {
  assert.equal(copyName("a.txt", () => false), "a copy.txt");
  assert.equal(copyName("a.txt", (n) => n === "a copy.txt"), "a copy 2.txt");
  assert.equal(copyName("a.tar.gz", () => false), "a.tar copy.gz");
  assert.equal(copyName(".hidden", () => false), ".hidden copy");
  assert.equal(copyName("v1.2", () => false, true), "v1.2 copy");
  assert.equal(copyName("noext", (n) => n === "noext copy"), "noext copy 2");
});

test("copying into another folder keeps the name; a name in use gets the copy name", () => {
  const has = new Set(["other/a.txt"]);
  const exists = (p: string) => has.has(p);
  assert.deepEqual(planCopies(["docs/a.txt", "docs/b.txt"], "other", exists).moves, [["docs/a.txt", "other/a copy.txt"], ["docs/b.txt", "other/b.txt"]]);
  // Into its own folder: beside the original.
  assert.deepEqual(planCopies(["other/a.txt"], "other", exists).moves, [["other/a.txt", "other/a copy.txt"]]);
  // Two sources with one name.
  assert.deepEqual(planCopies(["x/a.txt", "y/a.txt"], "z", exists).moves, [["x/a.txt", "z/a.txt"], ["y/a.txt", "z/a copy.txt"]]);
  // Case: another case counts as taken.
  assert.deepEqual(planCopies(["docs/A.TXT"], "other", exists, () => false).moves, [["docs/A.TXT", "other/A.TXT"]]);
});

test("a folder is copied with what's in it, not into itself; map and the manifest stay", () => {
  assert.deepEqual(planCopies(["docs", "docs/a.txt"], "other", none).moves, [["docs", "other/docs"]]);
  assert.match(planCopies(["docs"], "docs/sub", none).problem ?? "", /into itself/);
  assert.match(planCopies(["map"], "other", none).problem ?? "", /can't be copied/);
  assert.deepEqual(planCopies(["docs"], "other", (p) => p === "other/docs", (p) => p === "docs").moves, [["docs", "other/docs copy"]]);
});

test("files dropped from outside take their names, or the copy name", () => {
  const exists = (p: string) => p === "map/a.blp";
  assert.deepEqual(planDrops(["a.blp", "b.blp", "b.blp"], "map", exists), ["map/a copy.blp", "map/b.blp", "map/b copy.blp"]);
  assert.deepEqual(planDrops(["x"], "", exists), ["x"]);
});

test("expandMoves lists each file and folder of a moved folder, parents first, and a moved file alone", () => {
  const files = ["map/a/x.txt", "map/a/sub/y.txt", "map/b.txt", "map/ab/z.txt"];
  const folders = ["map", "map/a", "map/a/sub", "map/a/empty", "map/ab"];
  const r = expandMoves([["map/a", "map/to/a"], ["map/b.txt", "map/to/b.txt"]], files, folders);
  assert.deepEqual(r.files, [["map/a/x.txt", "map/to/a/x.txt"], ["map/a/sub/y.txt", "map/to/a/sub/y.txt"], ["map/b.txt", "map/to/b.txt"]]);
  assert.deepEqual(r.dirs, [["map/a", "map/to/a"], ["map/a/sub", "map/to/a/sub"], ["map/a/empty", "map/to/a/empty"]]);
});

test("expandMoves matches in any case, not a folder that only starts with the same letters", () => {
  const r = expandMoves([["map/A", "map/t/A"]], ["map/a/x.txt", "map/ab/y.txt"], ["map/a", "map/ab"]);
  assert.deepEqual(r.files, [["map/a/x.txt", "map/t/A/x.txt"]]);
  assert.deepEqual(r.dirs, [["map/a", "map/t/A"]]);
});
