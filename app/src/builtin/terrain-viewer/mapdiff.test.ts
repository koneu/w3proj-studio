import assert from "node:assert/strict";
import { test } from "node:test";
import type { Corner } from "../../lib/terrain/w3e";
import { CHANGE, CHANGE_RGB, diffObjects, diffTerrain, maskRgb, paintDiff, type TerrainFacts } from "./mapdiff";

const corner = (over: Partial<Corner> = {}): Corner => ({
  height: 0, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false,
  rawHeight: 8192, rawWater: 0x4000, texExtra: 0, ...over,
});
const map = (w: number, h: number, over: Partial<TerrainFacts> = {}): TerrainFacts => ({
  width: w, height: h, offsetX: -512, offsetY: -512, groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi", "CLgr"],
  corners: Array.from({ length: w * h }, () => corner()), ...over,
});
const at = (t: TerrainFacts, x: number, y: number, over: Partial<Corner>) => { t.corners[y * t.width + x] = { ...t.corners[y * t.width + x], ...over }; };
const ok = (r: ReturnType<typeof diffTerrain>) => { assert.ok(!("error" in r), JSON.stringify(r)); return r as Exclude<typeof r, { error: string }>; };

test("equal maps differ nowhere", () => {
  const d = ok(diffTerrain(map(5, 5), map(5, 5)));
  assert.equal(d.counts.total, 0);
  assert.equal(d.note, null);
  assert.ok(d.tiles.every((m) => m === 0));
});

test("one raised corner tints the four tiles around it, as a height change", () => {
  const was = map(5, 5), now = map(5, 5);
  at(now, 2, 2, { rawHeight: 9000 });
  const d = ok(diffTerrain(was, now));
  assert.equal(d.counts.total, 4);
  assert.equal(d.counts.height, 4);
  assert.deepEqual([...d.tiles.keys()].filter((i) => d.tiles[i]).sort((a, b) => a - b), [1 * 4 + 1, 1 * 4 + 2, 2 * 4 + 1, 2 * 4 + 2]);
  assert.ok([...d.tiles].every((m) => m === 0 || m === CHANGE.height));
});

test("each kind of change has its own bit and a mix its own colour", () => {
  const was = map(5, 5), now = map(5, 5);
  at(now, 0, 0, { texture: 1 });
  at(now, 4, 0, { layer: 3 });
  at(now, 0, 4, { hasWater: true });
  at(now, 4, 4, { rawHeight: 1 });
  at(now, 4, 4, { layer: 1 });
  const d = ok(diffTerrain(was, now));
  assert.equal(d.tiles[0], CHANGE.tile);
  assert.equal(d.tiles[3], CHANGE.cliff);
  assert.equal(d.tiles[3 * 4], CHANGE.water);
  assert.equal(d.tiles[15], CHANGE.height | CHANGE.cliff);
  assert.deepEqual([d.counts.tile, d.counts.cliff, d.counts.water, d.counts.height, d.counts.mixed, d.counts.total], [1, 1, 1, 0, 1, 4]);
  assert.deepEqual(maskRgb(CHANGE.height | CHANGE.cliff), CHANGE_RGB.mixed);
  assert.deepEqual(maskRgb(CHANGE.tile), CHANGE_RGB.tile);
  assert.equal(maskRgb(0), null);
});

test("ground tiles count by name, so a list in another order isn't a change; cliff types too", () => {
  const was = map(3, 3, { groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi", "CLgr"] });
  const now = map(3, 3, { groundTiles: ["Lgrs", "Ldrt"], cliffTiles: ["CLgr", "CLdi"] });
  for (const t of was.corners) t.texture = 0;
  for (const t of now.corners) t.texture = 1;
  at(was, 1, 1, { cliffTexture: 0 });
  at(now, 1, 1, { cliffTexture: 1 });
  assert.equal(ok(diffTerrain(was, now)).counts.total, 0);
  at(now, 1, 1, { cliffTexture: 0 });
  assert.equal(ok(diffTerrain(was, now)).counts.cliff, 4);
});

test("water counts by its level where there is water, not by what is stored where there is none; the map-edge bit is no change", () => {
  const was = map(3, 3), now = map(3, 3);
  at(was, 1, 1, { rawWater: 0x4000 + 100 });
  at(now, 1, 1, { rawWater: 100 });
  assert.equal(ok(diffTerrain(was, now)).counts.total, 0);
  at(was, 1, 1, { hasWater: true, rawWater: 100 });
  at(now, 1, 1, { hasWater: true, rawWater: 0x4000 + 100 });
  assert.equal(ok(diffTerrain(was, now)).counts.total, 0, "the map-edge bit");
  at(now, 1, 1, { hasWater: true, rawWater: 150 });
  assert.equal(ok(diffTerrain(was, now)).counts.water, 4);
});

test("another size: the shared part is compared and said so; another grid can't be", () => {
  const was = map(4, 4), now = map(6, 6);
  at(now, 5, 5, { rawHeight: 1 });
  at(now, 1, 1, { rawHeight: 1 });
  const d = ok(diffTerrain(was, now));
  assert.equal(d.counts.total, 4, "the corner outside the old map has no partner");
  assert.match(d.note ?? "", /size differs/);
  // The old map starts one tile further south-west: its corner (1, 1) is the new corner (0, 0).
  const shifted = map(4, 4, { offsetX: -512 - 128, offsetY: -512 - 128 });
  const moved = map(4, 4);
  at(shifted, 1, 1, { rawHeight: 1 });
  at(moved, 0, 0, { rawHeight: 1 });
  at(moved, 2, 2, { rawHeight: 5 });
  assert.equal(ok(diffTerrain(shifted, moved)).counts.total, 4, "only the corner (2, 2) differs, the shifted one lines up");
  assert.match((diffTerrain(map(4, 4, { offsetX: -500 }), map(4, 4)) as { error: string }).error, /whole tile/);
});

test("the picture has the tile's 4 x 4 pixels in its colour", () => {
  const d = ok(diffTerrain(map(3, 3), (() => { const n = map(3, 3); at(n, 0, 0, { texture: 1 }); return n; })()));
  const rgba = paintDiff(d);
  assert.equal(rgba.length, 8 * 8 * 4);
  const px = (x: number, y: number) => [...rgba.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)];
  assert.deepEqual(px(3, 3).slice(0, 3), CHANGE_RGB.tile);
  assert.ok(px(3, 3)[3] > 0);
  assert.equal(px(4, 0)[3], 0);
  assert.equal(px(0, 4)[3], 0);
});

// ---- objects ----

const unit = (id: string, x: number, y: number, n: number | undefined, over: Record<string, unknown> = {}) => ({ id, position: [x, y, 0], angle: 0, scale: [1, 1, 1], player: 0, editorId: n, ...over });
const numberOf = (e: { editorId?: number }) => e.editorId;

test("objects: added, removed and moved by creation number, nothing else", () => {
  const was = [unit("hfoo", 0, 0, 1), unit("hfoo", 100, 0, 2), unit("hfoo", 200, 0, 3), unit("ngol", 300, 0, 4)];
  const now = [unit("hfoo", 0, 0, 1), unit("hfoo", 100, 50, 2), unit("hfoo", 400, 0, 5), unit("ngol", 300, 0, 4)];
  const d = diffObjects(was, now, numberOf);
  assert.deepEqual(d.added.map((e) => e.editorId), [5]);
  assert.deepEqual(d.removed.map((e) => e.editorId), [3]);
  assert.deepEqual(d.changed.map((c) => [c.now.editorId, c.moved]), [[2, true]]);
});

test("objects: a unit that turned, changed owner or type is changed but not moved; sub-hundredth shifts are the file's rounding", () => {
  const was = [unit("hfoo", 0, 0, 1), unit("hfoo", 10, 0, 2), unit("hfoo", 20, 0, 3), unit("hfoo", 30, 0, 4)];
  const now = [unit("hfoo", 0.004, 0, 1, { angle: 1 }), unit("hfoo", 10, 0, 2, { player: 3 }), unit("hkni", 20, 0, 3), unit("hfoo", 30.001, 0, 4)];
  const d = diffObjects(was, now, numberOf);
  assert.deepEqual(d.changed.map((c) => [c.now.editorId, c.moved]), [[1, false], [2, false], [3, false]]);
  assert.equal(d.added.length + d.removed.length, 0);
});

test("objects without creation numbers match by type and place; an unmatched one is added or removed", () => {
  const none = [undefined, 0xffffffff, -1];
  for (const n of none) {
    const was = [unit("LTlt", 0, 0, n), unit("LTlt", 0, 0, n), unit("LTlt", 64, 0, n)];
    const now = [unit("LTlt", 0, 0, n), unit("LTlt", 0, 0, n), unit("LTlt", 64, 64, n)];
    const d = diffObjects(was, now, numberOf);
    assert.deepEqual([d.added.length, d.removed.length, d.changed.length], [1, 1, 0], `number ${n}`);
    assert.deepEqual(d.removed[0].position, [64, 0, 0]);
    assert.deepEqual(d.added[0].position, [64, 64, 0]);
  }
});

test("objects: a numbered one isn't paired with another by place; a number used twice on its side matches by place", () => {
  const d = diffObjects([unit("hfoo", 0, 0, 1)], [unit("hfoo", 0, 0, 2)], numberOf);
  assert.deepEqual([d.added.length, d.removed.length], [1, 1]);
  const twice = diffObjects([unit("hfoo", 0, 0, 7), unit("hfoo", 5, 0, 7)], [unit("hfoo", 0, 0, 7), unit("hfoo", 5, 0, 7)], numberOf);
  assert.deepEqual([twice.added.length, twice.removed.length, twice.changed.length], [0, 0, 0]);
  const gone = diffObjects([unit("hfoo", 0, 0, 7), unit("hfoo", 5, 0, 7)], [unit("hfoo", 0, 0, 7), unit("hfoo", 9, 0, 7)], numberOf);
  assert.deepEqual([gone.added.length, gone.removed.length, gone.changed.length], [1, 1, 0]);
});

test("objects: a unit lifted by a hill under it (only its height differs) hasn't moved", () => {
  const d = diffObjects([unit("hfoo", 5, 6, 1, { position: [5, 6, 0] })], [unit("hfoo", 5, 6, 1, { position: [5, 6, 128] })], numberOf);
  assert.deepEqual([d.added.length, d.removed.length, d.changed.length], [0, 0, 0]);
});

test("equal lists differ nowhere, empty lists too", () => {
  const list = [unit("hfoo", 1, 2, 1), unit("ngol", 3, 4, 2)];
  const d = diffObjects(list, structuredClone(list), numberOf);
  assert.deepEqual([d.added.length, d.removed.length, d.changed.length], [0, 0, 0]);
  assert.deepEqual(diffObjects([], [], numberOf), { added: [], removed: [], changed: [] });
});
