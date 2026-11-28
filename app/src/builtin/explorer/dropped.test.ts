import assert from "node:assert/strict";
import { test } from "node:test";
import { takeDropped, walkEntry, type DropEntry } from "./dropped";

const file = (name: string): DropEntry => ({ isFile: true, isDirectory: false, name, file: (ok) => ok({ name } as File) });
const dir = (name: string, kids: DropEntry[], batch = 2): DropEntry => ({
  isFile: false, isDirectory: true, name,
  createReader: () => { let at = 0; return { readEntries: (ok) => { const part = kids.slice(at, at + batch); at += batch; ok(part); } }; },
});

test("a dropped folder is read to its end, in batches, empty folders kept", async () => {
  const tree = dir("pack", [file("a.blp"), file("b.blp"), dir("sub", [file("c.mdx")]), dir("empty", [])]);
  assert.deepEqual((await walkEntry(tree)).map((d) => [d.rel, !!d.file]), [["pack", false], ["pack/a.blp", true], ["pack/b.blp", true], ["pack/sub", false], ["pack/sub/c.mdx", true], ["pack/empty", false]]);
});

test("a name that is a path is refused", async () => {
  await assert.rejects(walkEntry(file("..")), /that can be copied/);
  await assert.rejects(walkEntry(file("a/b")), /that can be copied/);
});

test("without entries the plain files are used", async () => {
  const dt = { items: [], files: [{ name: "x.txt" }] } as unknown as DataTransfer;
  assert.deepEqual((await takeDropped(dt)).map((d) => d.rel), ["x.txt"]);
  const withEntries = { items: [{ kind: "file", webkitGetAsEntry: () => dir("d", [file("y")]), getAsFile: () => null }], files: [] } as unknown as DataTransfer;
  assert.deepEqual((await takeDropped(withEntries)).map((d) => d.rel), ["d", "d/y"]);
});

test("a file whose entry can't be read falls back to the item's File", async () => {
  const broken: DropEntry = { isFile: true, isDirectory: false, name: "x.txt", file: (_ok, err) => err(new Error("Path does not exist")) };
  const dt = { items: [{ kind: "file", webkitGetAsEntry: () => broken, getAsFile: () => ({ name: "x.txt" }) }], files: [] } as unknown as DataTransfer;
  assert.deepEqual((await takeDropped(dt)).map((d) => d.rel), ["x.txt"]);
  const none = { items: [{ kind: "file", webkitGetAsEntry: () => broken, getAsFile: () => null }], files: [] } as unknown as DataTransfer;
  await assert.rejects(takeDropped(none), /Path does not exist/);
});
