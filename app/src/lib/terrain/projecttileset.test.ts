import assert from "node:assert/strict";
import { test } from "node:test";
import { projectTileset, tilesetOfW3e } from "./projecttileset";
import { w3eFromText } from "./w3etext";

const text = (tileset: string) => `W3E version 12\ntileset ${tileset}\ncustom-tilesets 1\nground Ldrt Lgrs Lrok\ncliffs CLdi\ncorners 2 2\noffset -64 bits:3f000000\n`
  + "\n[height] all 0\n\n[water] all 100\n\n[water-bits] all 0\n\n[texture] all 0\n\n[variation] all 0\n\n[cliff-variation] all 0\n\n[cliff-texture] all f\n\n[layer] all 2\n\n[flags] all 0\n";

/** A workspace with the given files (path to text or bytes), and whether a project is open. */
const fakeW3 = (files: Record<string, string | Uint8Array>, open = true) => ({
  workspace: {
    project: () => (open ? { root: "/p" } : null),
    files: () => Object.keys(files).map((path) => ({ path })),
    readText: async (p: string) => { const f = files[p]; if (typeof f !== "string") throw new Error("not text"); return f; },
    readBytes: async (p: string) => { const f = files[p]; if (!(f instanceof Uint8Array)) throw new Error("not bytes"); return f; },
  },
}) as unknown as Parameters<typeof projectTileset>[0];

test("the tileset letter is read from a binary and from a text terrain file", async () => {
  assert.equal(tilesetOfW3e(w3eFromText(text("A"))), "A");
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e": w3eFromText(text("N")) })), "N");
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e.txt": text("L") })), "L");
});

test("no project, no terrain, or a terrain that isn't one gives no tileset (control: a terrain does)", async () => {
  const bytes = w3eFromText(text("A"));
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e": bytes }, false)), undefined);
  assert.equal(await projectTileset(fakeW3({ "map/war3map.j": "x" })), undefined);
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e": new Uint8Array(40) })), undefined);
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e": bytes.subarray(0, 6) })), undefined);
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e.txt": "garbage" })), undefined);
  assert.equal(await projectTileset(fakeW3({ "map/war3map.w3e": bytes })), "A");
});

test("a header whose tileset byte isn't a letter gives none", () => {
  const bytes = w3eFromText(text("A")).slice();
  bytes[8] = 0x31;
  assert.equal(tilesetOfW3e(bytes), undefined);
});
