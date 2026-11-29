import assert from "node:assert/strict";
import { test } from "node:test";
import { countOf, overviewCacheText, overviewKey, overviewPicture, readOverviewCache } from "./subterrainoverview";
import type { Corner, Terrain } from "./w3e";

const corner = (texture: number): Corner => ({
  height: 0, water: 0, texture, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0, texExtra: 0,
});
/** A canvas of `w` × `h` corners, slot 0 everywhere but slot 1 in the north-east quarter. */
function canvas(w: number, h: number): Terrain {
  const corners: Corner[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) corners.push(corner(x >= w / 2 && y >= h / 2 ? 1 : 0));
  return { width: w, height: h, corners } as unknown as Terrain;
}
const colors: [number, number, number][] = [[200, 0, 0], [0, 200, 0]];
const px = (p: { width: number; rgba: Uint8ClampedArray }, x: number, row: number) => [...p.rgba.slice((row * p.width + x) * 4, (row * p.width + x) * 4 + 3)];

test("the overview picture is the subterrain's own part of the ground, north up", () => {
  const t = canvas(8, 8);
  const ne = overviewPicture(t, { x: 4, y: 4, w: 4, h: 4 }, (i) => colors[i]);
  assert.deepEqual([ne.width, ne.height], [4, 4]);
  assert.deepEqual(px(ne, 1, 1).map((v) => v > 0), [false, true, false], "the north-east quarter is slot 1");
  const sw = overviewPicture(t, { x: 0, y: 0, w: 4, h: 4 }, (i) => colors[i]);
  assert.deepEqual(px(sw, 1, 1).map((v) => v > 0), [true, false, false], "control: the south-west quarter is slot 0");
  // A rectangle half in slot 0, half in slot 1: its north half is green, its south half red.
  const mixed = overviewPicture(t, { x: 4, y: 2, w: 4, h: 4 }, (i) => colors[i]);
  assert.ok(px(mixed, 1, 0)[1] > 0 && px(mixed, 1, 0)[0] === 0, "north row of the crop");
  assert.ok(px(mixed, 1, 3)[0] > 0 && px(mixed, 1, 3)[1] === 0, "south row of the crop");
});

test("a large subterrain is shrunk to the side, a rectangle outside the canvas gives no picture", () => {
  const big = overviewPicture(canvas(200, 100), { x: 0, y: 0, w: 200, h: 100 }, (i) => colors[i], 50);
  assert.deepEqual([big.width, big.height], [50, 25]);
  assert.equal(big.rgba.length, 50 * 25 * 4);
  assert.deepEqual(overviewPicture(canvas(8, 8), { x: 20, y: 20, w: 4, h: 4 }, () => [0, 0, 0]).width, 0);
});

test("object counts: absent is 0, one that is there but can't be read throws", () => {
  assert.equal(countOf(null, "units", "a/units.json"), 0);
  assert.equal(countOf(JSON.stringify({ units: [{}, {}, {}] }), "units", "a/units.json"), 3);
  assert.throws(() => countOf("{ not json", "doodads", "a/doodads.json"), /a\/doodads\.json can't be read/);
  assert.throws(() => countOf(JSON.stringify({ doodads: 4 }), "doodads", "a/doodads.json"), /no doodads list/);
});

test("the key follows the subterrain's own files and terrain.json, nothing else", () => {
  const f = (path: string, size = 1, modified = 1) => ({ path, size, modified });
  const base = [f("map/terrain/terrain.json"), f("map/terrain/sw/terrain.txt"), f("map/terrain/ne/terrain.txt"), f("map/other.txt")];
  const key = overviewKey(base, "sw");
  assert.equal(overviewKey([...base].reverse(), "sw"), key, "the order of the list doesn't matter");
  assert.equal(overviewKey(base.map((x) => (x.path === "map/terrain/ne/terrain.txt" ? f(x.path, 9, 9) : x)), "sw"), key, "another subterrain's file");
  assert.equal(overviewKey(base.map((x) => (x.path === "map/other.txt" ? f(x.path, 9) : x)), "sw"), key, "a file elsewhere");
  assert.notEqual(overviewKey(base.map((x) => (x.path === "map/terrain/sw/terrain.txt" ? f(x.path, 2) : x)), "sw"), key, "its own file");
  assert.notEqual(overviewKey([...base, f("map/terrain/sw/units.json")], "sw"), key, "a new file of its own");
  assert.notEqual(overviewKey(base.map((x) => (x.path === "map/terrain/terrain.json" ? f(x.path, 1, 2) : x)), "sw"), key, "terrain.json");
});

test("a cache file gives the overview back for its key only; anything else reads as no cache", () => {
  const o = { width: 2, height: 1, rgba: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), counts: { units: 1, doodads: 2, regions: 3 } };
  const text = overviewCacheText("k1", o);
  const back = readOverviewCache(text, "k1");
  assert.deepEqual(back && [...back.rgba], [...o.rgba]);
  assert.deepEqual(back?.counts, o.counts);
  assert.equal(readOverviewCache(text, "k2"), null, "another key");
  assert.equal(readOverviewCache(null, "k1"), null);
  assert.equal(readOverviewCache("{ not json", "k1"), null);
  assert.equal(readOverviewCache(JSON.stringify({ ...JSON.parse(text), width: 9 }), "k1"), null, "a picture that doesn't fit its size");
  assert.equal(readOverviewCache(JSON.stringify({ ...JSON.parse(text), counts: { units: -1, doodads: 0, regions: 0 } }), "k1"), null);
});
