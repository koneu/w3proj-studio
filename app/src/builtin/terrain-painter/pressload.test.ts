// A press whose ground tile is still loading (ed.ensureGroundTile, which may read the game's files): the stroke it starts
// must end like any other. Let go, the tool ended or the tab closed meanwhile it never starts, except that a click let go
// paints its one dab as a whole stroke; a stroke running at dispose is ended (its timer too).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import type { TerrainEditorHandle, TerrainToolGroupInstance } from "../../extensions/services";
import type { Corner, Terrain } from "../../lib/terrain/w3e";
import { activate } from "./index";

/** Just enough of the DOM for the painter's toolbar (see strokeend.test.ts). */
class FakeElement {
  className = ""; hidden = false; style = {}; value = ""; src = "";
  attrs = new Map<string, string>();
  listeners = new Map<string, ((e: unknown) => void)[]>();
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  addEventListener(k: string, f: (e: unknown) => void) { this.listeners.set(k, [...(this.listeners.get(k) ?? []), f]); }
  append() {} replaceChildren() {} focus() {}
}
const elements: FakeElement[] = [];
const g = globalThis as Record<string, unknown>;
g.HTMLTextAreaElement ??= class {};
g.HTMLInputElement ??= class {};
g.HTMLSelectElement ??= class {};
g.document ??= { createElement: () => { const e = new FakeElement(); elements.push(e); return e; }, createTextNode: () => ({}), createElementNS: () => new FakeElement() };

function flat(): Terrain {
  const corners: Corner[] = [];
  for (let i = 0; i < 12 * 5; i++) {
    corners.push({ layer: 2, ramp: false, height: 0, rawHeight: 0x2000, hasWater: false, water: -2137.6, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 0, blight: false, boundary: false, rawWater: 0, texExtra: 0 } as Corner);
  }
  return { version: 11, tileset: "L", customTilesets: true, customTilesetsRaw: 1, groundTiles: ["Ldrt", "Lrok"], cliffTiles: ["CLdi"], width: 12, height: 5, offsetX: 0, offsetY: 0, corners, trailer: new Uint8Array(0) };
}

/** The painter on `terrain`; `loadTile` resolves the tile a Paint press waits for. `intervals`: timers running. */
async function painter(terrain: Terrain, toolTitle?: string) {
  let create: ((ed: TerrainEditorHandle) => TerrainToolGroupInstance) | null = null;
  const none = { dispose() {} };
  const w3 = {
    services: { get: async () => ({ registerToolGroup: (grp: { create: typeof create }) => { create = grp.create; return none; } }) },
    settings: { get: (_k: string, d?: unknown) => d },
    workspace: { project: () => null, readText: async () => { throw new Error("no file"); }, filesReady: async () => {}, files: () => [], onDidSave: () => none },
    game: { readText: async () => "" },
    window: { showWarning: async () => undefined },
    editors: { registerProvider: () => none, open: async () => {} },
    commands: { register: () => none, execute: async () => {} },
  } as unknown as W3Api;
  activate(w3, { extensionId: "w3.terrainPainter", extensionPath: null, subscriptions: [] } as ExtensionContext);
  await new Promise((r) => setTimeout(r, 0));
  const commits: unknown[] = [];
  let loadTile: (i: number | null) => void = () => {};
  const known: Record<string, unknown> = {
    terrain, editable: true,
    defaultCliffType: () => 0, claimDefaultCliffType: () => null, cliffGroundTiles: () => [],
    commitTerrain: (c: unknown) => { commits.push(c); },
    ensureGroundTile: () => new Promise<number | null>((r) => { loadTile = r; }),
  };
  const ed = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => []) }) as unknown as TerrainEditorHandle;
  elements.length = 0;
  const p = create!(ed);
  if (toolTitle) for (const f of elements.find((e) => e.attrs.get("title")?.startsWith(toolTitle))!.listeners.get("click") ?? []) f({});
  return { p, commits, loadTile: (i: number | null = 1) => loadTile(i) };
}

const at = (x: number, down = true) => ({ ground: [x, 256, 0], event: { clientX: x, clientY: 256 }, down } as never);
const painted = (t: Terrain) => t.corners.filter((c) => c.texture === 1).length;
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Counts the timers started and cleared while `f` runs. */
function timers() {
  const live = new Set<unknown>();
  const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
  globalThis.setInterval = ((f: () => void, ms: number) => { const t = real.set(f, ms); live.add(t); return t; }) as typeof setInterval;
  globalThis.clearInterval = ((t: never) => { live.delete(t); real.clear(t); }) as typeof clearInterval;
  return { live, restore() { for (const t of live) real.clear(t as never); globalThis.setInterval = real.set; globalThis.clearInterval = real.clear; } };
}

test("control: a held Paint press paints and the release commits it as one stroke", async () => {
  const terrain = flat();
  const { p, commits, loadTile } = await painter(terrain);
  p.pointerDown!(at(512));
  loadTile();
  await settle();
  assert.ok(painted(terrain) > 0, "painted");
  assert.equal(commits.length, 0, "still held");
  p.pointerUp!(at(512, false));
  assert.equal(commits.length, 1);
});

test("a click let go before the tile loaded paints its one dab as a complete stroke", async () => {
  const terrain = flat();
  const { p, commits, loadTile } = await painter(terrain);
  p.pointerDown!(at(512));
  p.pointerUp!(at(512, false));
  loadTile();
  await settle();
  assert.ok(painted(terrain) > 0, "the click painted");
  assert.equal(commits.length, 1, "as a stroke that ended (one undo step)");
});

test("a press whose tool ended before the tile loaded starts no stroke", async () => {
  const terrain = flat();
  const { p, commits, loadTile } = await painter(terrain);
  p.pointerDown!(at(512));
  p.pointerUp!(at(512, false));
  p.deactivate!();
  loadTile();
  await settle();
  assert.equal(painted(terrain), 0);
  assert.equal(commits.length, 0);
  // The next press isn't affected by the old one.
  p.pointerDown!(at(512));
  loadTile();
  await settle();
  p.pointerUp!(at(512, false));
  assert.equal(commits.length, 1);
});

test("a press still held when the tool ended doesn't leave a stroke open", async () => {
  const terrain = flat();
  const { p, commits, loadTile } = await painter(terrain);
  p.pointerDown!(at(512));
  p.deactivate!();
  loadTile();
  await settle();
  assert.equal(painted(terrain), 0);
  p.pointerUp!(at(512, false));
  assert.equal(commits.length, 0, "nothing to commit");
  assert.equal(painted(terrain), 0);
});

test("a press whose editor closed before the tile loaded starts no stroke", async () => {
  const terrain = flat();
  const { p, commits, loadTile } = await painter(terrain);
  p.pointerDown!(at(512));
  p.dispose!();
  loadTile();
  await settle();
  assert.equal(painted(terrain), 0);
  assert.equal(commits.length, 0);
});

test("dispose drops a stroke that is running: its timer cleared, nothing committed into the closing editor", async () => {
  const t = timers();
  try {
    const terrain = flat();
    const { p, commits } = await painter(terrain, "Raise:");
    p.pointerDown!(at(512));
    assert.equal(t.live.size, 1, "a Raise press holds its timer");
    p.dispose!();
    assert.equal(t.live.size, 0, "the timer is cleared");
    p.pointerUp!(at(512, false));
    assert.equal(commits.length, 0, "the closing editor gets no edit");
  } finally { t.restore(); }
});
