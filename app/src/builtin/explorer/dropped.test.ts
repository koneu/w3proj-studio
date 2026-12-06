import assert from "node:assert/strict";
import { test } from "node:test";
import { copyingDrag, cssPoint, diskPaths, droppedFromPaths, osDragTypes, takeDropped, walkEntry, type DropEntry, type DropItem } from "./dropped";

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

test("a drop given as paths is flattened below its folder's name, empty folders kept", () => {
  const items: DropItem[] = [
    { path: "/home/u/pack", name: "pack", dir: true, entries: ["a.blp", "sub/", "sub/c.mdx", "empty/"] },
    { path: "/home/u/x.txt", name: "x.txt", dir: false, entries: [] },
  ];
  assert.deepEqual(droppedFromPaths(items).map((d) => [d.rel, d.from ?? null]),
    [["pack", null], ["pack/a.blp", "/home/u/pack/a.blp"], ["pack/sub", null], ["pack/sub/c.mdx", "/home/u/pack/sub/c.mdx"], ["pack/empty", null], ["x.txt", "/home/u/x.txt"]]);
  assert.throws(() => droppedFromPaths([{ path: "/x", name: "..", dir: false, entries: [] }]), /that can be copied/);
});

test("Windows paths are joined with their own separator", () => {
  assert.equal(droppedFromPaths([{ path: "C:\\Users\\u\\pack", name: "pack", dir: true, entries: ["sub/c.mdx"] }])[1].from, "C:\\Users\\u\\pack\\sub\\c.mdx");
});

test("the pointer of a drag-drop event is scaled to CSS pixels", () => {
  assert.deepEqual(cssPoint({ x: 300, y: 150 }, 1.5), { x: 200, y: 100 });
  assert.deepEqual(cssPoint({ x: 3, y: 4 }, 0), { x: 3, y: 4 });
});

test("a drag of rows copies with Ctrl (Alt on a Mac) or when the system chose the copy effect", () => {
  const e = (ctrlKey: boolean, altKey: boolean, dropEffect: string) => ({ ctrlKey, altKey, dataTransfer: { dropEffect } });
  assert.equal(copyingDrag(e(true, false, "move"), false), true);
  assert.equal(copyingDrag(e(false, false, "copy"), false), true, "WebKitGTK: no key state, the effect says it");
  assert.equal(copyingDrag(e(false, false, "move"), false), false);
  assert.equal(copyingDrag(e(true, false, "move"), true), false, "Ctrl on a Mac isn't copy");
  assert.equal(copyingDrag(e(false, true, "none"), true), true);
});

test("files from the file manager are known by their URIs too (WebKitGTK shows no Files type)", () => {
  // What WebKitGTK gave a real drag from a GTK file source in Xvfb (app-smoke "explorer native drag").
  assert.equal(osDragTypes(["text/uri-list", "text/html"]), true);
  assert.equal(osDragTypes(["Files"]), true, "WebView2");
  assert.equal(osDragTypes(["text/plain"]), false, "the Explorer's own row drag");
  assert.equal(osDragTypes([]), false);
  assert.equal(osDragTypes(undefined), false);
});

test("a link dropped from a browser isn't taken for a file", () => {
  assert.deepEqual(diskPaths(["/home/me/a.blp", "https://example.com/x", "file:///odd", "", "C:\\maps\\b.mdx"]), ["/home/me/a.blp", "C:\\maps\\b.mdx"]);
});
