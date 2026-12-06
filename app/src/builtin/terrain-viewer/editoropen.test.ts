// What a terrain editor opens on (editoropen.ts): a project switch or a closed tab during one of its reads opens
// nothing, so an old project's editor never lists itself as the new project's own terrain editor.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorDocument, W3Api } from "../../extensions/api";
import { readFixture } from "../../lib/testhelpers/testutil";
import { openTerrainFiles } from "./editoropen";

const W3E = readFixture("mini-map", "map", "war3map.w3e.txt");
const PATH = "map/war3map.w3e.txt";

/** A fake app with a project at `root` holding the mini map's terrain and map info. The game's water table (read
 *  while the terrain is made) waits for `waterRead`'s release; `reads` lists what the workspace was asked. */
function setup(path = PATH) {
  const state = { root: "/projects/a" as string | null };
  const reads: string[] = [];
  let release!: () => void;
  const waterRead = new Promise<void>((done) => { release = done; });
  const w3 = {
    workspace: {
      project: () => (state.root ? { root: state.root } : null),
      files: () => [{ path: PATH }, { path: "map/war3map.w3i.json" }],
      readText: async (p: string) => { reads.push(p); return p.endsWith(".w3i.json") ? "{}" : W3E; },
      exists: async () => false,
    },
    game: { readText: async () => { await waterRead; return ""; } },
  } as unknown as W3Api;
  const doc = { path, readText: async () => W3E, readBytes: async () => new Uint8Array() } as unknown as EditorDocument;
  const el = { append: () => {} } as unknown as HTMLElement;
  return { state, reads, release, w3, doc, el };
}

test("the terrain read with the same project open: what the editor is made from", async () => {
  const { release, w3, doc, el, reads } = setup();
  const opening = openTerrainFiles(w3, el, doc);
  release();
  const opened = await opening;
  assert.ok(opened);
  assert.equal(opened.terrain.width > 1, true);
  assert.equal(opened.lockedText, null);
  // The map info was read to tell whether the terrain opens locked.
  assert.ok(reads.includes("map/war3map.w3i.json"));
});

test("another project opened while the terrain is read: nothing is opened, nothing of the new one read", async () => {
  const { state, release, w3, doc, el, reads } = setup();
  const opening = openTerrainFiles(w3, el, doc);
  state.root = "/projects/b";
  release();
  assert.equal(await opening, null);
  assert.deepEqual(reads.filter((p) => p.endsWith(".w3i.json")), []);
});

test("the project closed while the terrain is read: nothing is opened", async () => {
  const { state, release, w3, doc, el } = setup();
  const opening = openTerrainFiles(w3, el, doc);
  state.root = null;
  release();
  assert.equal(await opening, null);
});

test("the tab closed while the terrain is read: nothing is opened", async () => {
  const { release, w3, doc, el } = setup();
  let closed = false;
  const opening = openTerrainFiles(w3, el, doc, () => closed);
  closed = true;
  release();
  assert.equal(await opening, null);
});

test("another project opened while the map info is read: nothing is opened", async () => {
  const { state, release, w3, doc, el } = setup();
  release();
  const ws = (w3 as unknown as { workspace: { readText(p: string): Promise<string> } }).workspace;
  const read = ws.readText;
  ws.readText = async (p) => { const t = await read(p); if (p.endsWith(".w3i.json")) state.root = "/projects/b"; return t; };
  assert.equal(await openTerrainFiles(w3, el, doc), null);
});

test("a game map's terrain belongs to no project: a project opened meanwhile doesn't stop it", async () => {
  const { state, release, w3, doc, el } = setup();
  const opening = openTerrainFiles(w3, el, { ...doc, path: "game:Maps/x.w3x:map/war3map.w3e.txt", readOnly: true } as unknown as EditorDocument);
  state.root = "/projects/b";
  release();
  assert.ok(await opening);
});
