import assert from "node:assert/strict";
import { test } from "node:test";
import { cornerSlope, slopeStats, terraceLevels, tileOnSlopes, waterFacts, type StyleCorner, type StyleGrid } from "./stylestats";

/** A grid from a height function; layer follows `layerOf`, the tile slot `tileOf`. */
function grid(w: number, h: number, height: (x: number, y: number) => number, layerOf: (x: number, y: number) => number = () => 2, tileOf: (x: number, y: number) => number = () => 0, extra?: (x: number, y: number) => Partial<StyleCorner>): StyleGrid {
  const corners: StyleCorner[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) corners.push({ height: height(x, y), layer: layerOf(x, y), texture: tileOf(x, y), ...extra?.(x, y) });
  return { width: w, height: h, offsetX: 0, offsetY: 0, corners };
}

test("the slope of a corner is its biggest height difference to a neighbour", () => {
  const g = grid(3, 3, (x, y) => (x === 1 && y === 1 ? 100 : 0));
  assert.deepEqual(cornerSlope(g, 1, 1), { slope: 100, cliff: false });
  assert.deepEqual(cornerSlope(g, 0, 1), { slope: 100, cliff: false });
  assert.ok(Math.abs(cornerSlope(g, 0, 0).slope - 100 / Math.SQRT2) < 1e-9, "a diagonal neighbour counts, over its longer way (as paint_slopes counts)");
  const stepped = grid(3, 1, (x) => (x === 2 ? 128 : 0), (x) => (x === 2 ? 3 : 2));
  assert.deepEqual(cornerSlope(stepped, 1, 0), { slope: 0, cliff: true }, "a step to another cliff level is a cliff, not a slope");
});

test("a flat map has no steep corners and no terraces", () => {
  const s = slopeStats(grid(20, 20, () => 0), null);
  assert.equal(s.steep[0].percent, 0);
  assert.deepEqual(s.terraces, []);
  assert.match(s.relief, /^Mostly flat/);
  assert.equal(s.typicalSlopeStep, null);
});

/** Plateaus at 0, 256 and 512 (corner columns 0-7, 12-19, 24-31), joined by slopes of 64 per tile (4 steps each). */
const terraced = (x: number) => (x < 8 ? 0 : x < 12 ? (x - 7) * 64 : x < 20 ? 256 : x < 24 ? 256 + (x - 19) * 64 : 512);

test("terraces are the heights many corners sit at; slopes between them are the relief, not cliffs", () => {
  const g = grid(32, 8, (x) => terraced(x));
  const s = slopeStats(g, null);
  assert.deepEqual(s.terraces.map((t) => Math.round(t.height / 32)), [0, 8, 16], "three levels: 0, 256 and 512, as the middle of their 16 bin");
  assert.ok(s.terraces.every((t) => t.percent >= 15));
  assert.equal(s.typicalSlopeStep, 64);
  assert.equal(s.cliffEdgePercent, 0);
  assert.match(s.relief, /^Height slopes make the relief, not cliffs/);
  // Over the 96 threshold nothing is steep: the slopes are 64 per tile.
  assert.equal(s.steep[1].percent, 0);
  assert.ok(s.steep[0].percent > 15);
});

test("real cliffs: a step of one cliff level with the layer changing", () => {
  const g = grid(20, 8, (x) => (x < 10 ? 0 : 128), (x) => (x < 10 ? 2 : 3));
  const s = slopeStats(g, null);
  assert.equal(s.cliffEdgePercent, 10, "the two columns beside the step");
  assert.equal(s.typicalCliffLevels, 1);
  assert.match(s.relief, /^Real cliffs make the relief/);
});

test("a region counts its own corners", () => {
  const g = grid(32, 8, (x) => terraced(x));
  const west = slopeStats(g, { left: 0, right: 6 * 128, bottom: 0, top: 7 * 128 });
  assert.equal(west.corners, 7 * 8);
  assert.equal(west.steep[0].percent, 0);
  assert.deepEqual(west.terraces, [], "one level is no terrace");
});

test("a tile on the slopes is named when it holds most of the steep corners and few of the flat ones", () => {
  // Rock (slot 1) on the slopes, grass (slot 0) on the plateaus.
  const g = grid(32, 8, (x) => terraced(x), () => 2, (x) => (x >= 7 && x <= 11) || (x >= 19 && x <= 23) ? 1 : 0);
  const s = slopeStats(g, null);
  const t = tileOnSlopes(s.allTiles, s.steepTiles, s.flatTiles, (slot) => ["Lgrs", "Lrok"][slot]);
  assert.equal(t.onSteep[0].tile, "Lrok");
  assert.equal(t.onSteep[0].percent, 100);
  assert.equal(t.onFlat[0].tile, "Lgrs");
  assert.match(t.finding ?? "", /Lrok lies on the slopes: 100% of the steep corners, but 0% of the flat ground/);
});

test("no finding when the tile is as common on flat ground, or the slopes are few", () => {
  const g = grid(32, 8, (x) => terraced(x), () => 2, (x, y) => (x + y) % 2);
  const s = slopeStats(g, null);
  assert.equal(tileOnSlopes(s.allTiles, s.steepTiles, s.flatTiles, (slot) => ["Lgrs", "Lrok"][slot]).finding, null, "the checkerboard lies everywhere");
  assert.equal(tileOnSlopes([0, 1], [1, 1, 1], [0], (slot) => ["Lgrs", "Lrok"][slot]).finding, null, "three steep corners are too few");
});

test("terraceLevels needs two clear levels", () => {
  assert.deepEqual(terraceLevels([]), []);
  assert.deepEqual(terraceLevels(Array.from({ length: 100 }, (_, i) => i)), [], "an even slope has no level");
  const two = [...Array(50).fill(0), ...Array(50).fill(128)];
  assert.equal(terraceLevels(two).length, 2);
  assert.deepEqual(terraceLevels([...Array(90).fill(0), ...Array(60).fill(40)]), [], "levels under 64 apart are one: not two");
});

test("water: share and depth class", () => {
  const dry = grid(4, 4, () => 0);
  assert.equal(waterFacts(dry, null), null);
  const wet = grid(4, 4, () => 0, () => 2, () => 0, (x) => ({ hasWater: x < 2, water: 40 }));
  assert.deepEqual(waterFacts(wet, null), { percent: 50, meanDepth: 40, deepest: 40, depth: "shallow" });
  const deep = grid(4, 4, () => 0, () => 2, () => 0, () => ({ hasWater: true, water: 200 }));
  assert.equal(waterFacts(deep, null)?.depth, "deep");
  assert.equal(waterFacts(grid(2, 2, () => 100, () => 2, () => 0, () => ({ hasWater: true, water: 40 })), null), null, "a water level under the ground is no water");
});
