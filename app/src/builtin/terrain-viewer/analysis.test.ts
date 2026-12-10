import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_WALK } from "../../lib/terrain/pathing";
import { scaleSwitch, shownView } from "./viewmodes";
import { initialViewState } from "./viewcmds";
import { blockedShare, densityGrid, paintGrid, rampColour, VIRIDIS, walkDistance } from "./analysis";

test("densityGrid counts what stands in each block of 4 x 4 cells (128 units), and leaves out what is off the grid", () => {
  // An 8 x 8 cell grid at offset -128: four blocks, the first covering x and y from -128 to 0.
  const at = (x: number, y: number) => ({ position: [x, y, 0] });
  const g = densityGrid([at(-100, -100), at(-1, -1), at(0, -128), at(10, 10), at(127, 127), at(-129, 0), at(128, 0), at(NaN, 0)], -128, -128, 8, 8);
  assert.deepEqual([g.bw, g.bh], [2, 2]);
  assert.deepEqual([...g.counts], [2, 1, 0, 2]);
  assert.equal(g.max, 2);
  // A grid that isn't a whole number of blocks has a short block at its edge.
  assert.deepEqual([densityGrid([at(140, 5)], 0, 0, 5, 3).bw, densityGrid([at(140, 5)], 0, 0, 5, 3).bh], [2, 1]);
  assert.equal(densityGrid([at(140, 5)], 0, 0, 5, 3).counts[1], 1);
});

test("blockedShare is the share of NO_WALK cells in each block, a short block at the edge counting its own cells", () => {
  const w = 6, h = 4, cells = new Uint8Array(w * h);
  // The first block (columns 0-3, rows 0-3): four of its sixteen cells; the second (columns 4-5): both its two cells in row 0, and a flag that isn't NO_WALK.
  for (const [x, y] of [[0, 0], [1, 0], [2, 2], [3, 3]]) cells[y * w + x] = NO_WALK;
  cells[0 * w + 4] = NO_WALK | 0x08; cells[0 * w + 5] = NO_WALK; cells[1 * w + 4] = 0x08;
  const s = blockedShare(cells, w, h, NO_WALK);
  assert.deepEqual([s.bw, s.bh], [2, 1]);
  assert.equal(s.share[0], 4 / 16);
  assert.equal(s.share[1], 2 / 8);
  assert.equal(blockedShare(new Uint8Array(w * h).fill(NO_WALK), w, h, NO_WALK).share[1], 1);
});

test("walkDistance goes round a wall, and leaves cells behind it unreachable", async () => {
  // 7 x 5 cells, a wall in column 3 with a gap in row 4; the source at (1, 0).
  const w = 7, h = 5, blocked = new Uint8Array(w * h);
  for (let y = 0; y < 4; y++) blocked[y * w + 3] = 1;
  const d = (await walkDistance(blocked, w, h, [[1, 0]]))!;
  const at = (x: number, y: number) => d[y * w + x];
  assert.equal(at(1, 0), 0);
  assert.equal(at(2, 0), 32);
  assert.ok(Math.abs(at(2, 1) - 32 * Math.SQRT2) < 0.01);
  // The straight line to (5, 0) is walled: the way through the gap at (3, 4) is longer than the 4 cells apart.
  assert.ok(at(5, 0) > 32 * 4 + 32);
  assert.ok(Number.isFinite(at(6, 0)));
  // A full wall: nothing behind it is reached, and the nearer of two sources wins.
  const closed = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) closed[y * w + 3] = 1;
  const e = (await walkDistance(closed, w, h, [[0, 0]]))!;
  assert.equal(e[0 * w + 6], Infinity);
  assert.equal(e[0 * w + 2], 64);
  const two = (await walkDistance(closed, w, h, [[0, 0], [6, 0]]))!;
  assert.equal(two[0 * w + 6], 0);
  assert.equal(two[0 * w + 4], 64);
  // A diagonal step doesn't cut the corner of a blocked cell.
  const corner = new Uint8Array(4); corner[1] = 1; // 2 x 2: (1, 0) blocked
  const c = (await walkDistance(corner, 2, 2, [[0, 0]]))!;
  assert.equal(c[3], 64);
});

test("walkDistance on a hand-made grid gives the exact lengths round the wall", async () => {
  // 5 x 3, wall in column 2 for rows 0 and 1, gap at row 2. From (0, 0) to (4, 0): down to row 2 and up again.
  const w = 5, h = 3, blocked = new Uint8Array(w * h);
  blocked[0 * w + 2] = 1; blocked[1 * w + 2] = 1;
  const d = (await walkDistance(blocked, w, h, [[0, 0]]))!;
  // (0,0) -> (1,1) diagonal -> (2,2) diagonal -> (3,1) diagonal -> (4,0) diagonal; the corners are free of walls at (1,2)/(2,1)? (2,1) is blocked, so
  // the step (1,1) -> (2,2) is refused: the way is (1,1) -> (1,2) -> (2,2) -> (3,2)... computed by hand below.
  const D = 32 * Math.SQRT2;
  // (0,0)->(1,1) D; (1,1)->(1,2) 32; (1,2)->(2,2) 32; (2,2)->(3,1): corner (2,1) is blocked, refused; (2,2)->(3,2) 32; (3,2)->(4,1) D; (4,1)->(4,0) 32.
  assert.ok(Math.abs(d[0 * w + 4] - (D + 32 + 32 + 32 + D + 32)) < 0.01, String(d[4]));
});

test("walkDistance in slices gives the same as at once, and stops when cancelled", async () => {
  const w = 100, h = 100, blocked = new Uint8Array(w * h);
  for (let y = 0; y < 99; y++) blocked[y * w + 50] = 1;
  let slices = 0, t = 0;
  // A clock that jumps every call, so each check is past the slice.
  const sliced = (await walkDistance(blocked, w, h, [[0, 0]], { sliceMs: 1, now: () => (t += 5), yieldNow: async () => { slices++; } }))!;
  const whole = (await walkDistance(blocked, w, h, [[0, 0]]))!;
  assert.ok(slices > 3, `${slices} slices`);
  assert.deepEqual([...sliced], [...whole]);
  let calls = 0;
  const stopped = await walkDistance(blocked, w, h, [[0, 0]], { sliceMs: 1, now: () => (t += 5), yieldNow: async () => {}, cancelled: () => ++calls > 1 });
  assert.equal(stopped, null);
});

test("walkDistance: sources off the grid are ignored, and no source leaves everything unreachable", async () => {
  const d = (await walkDistance(new Uint8Array(9), 3, 3, [[-1, 0], [3, 3], [1.5, 1]]))!;
  assert.ok([...d].every((v) => v === Infinity));
});

test("rampColour runs through the viridis stops and clamps", () => {
  assert.deepEqual(rampColour(0), [...VIRIDIS[0]]);
  assert.deepEqual(rampColour(1), [...VIRIDIS[VIRIDIS.length - 1]]);
  assert.deepEqual(rampColour(-4), rampColour(0));
  assert.deepEqual(rampColour(NaN), rampColour(0));
  assert.deepEqual(rampColour(0.5), [...VIRIDIS[5]]);
  // Brightness rises along the ramp (it reads as one scale).
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (let i = 1; i < 11; i++) assert.ok(lum(rampColour(i / 10)) > lum(rampColour((i - 1) / 10)));
});

test("paintGrid paints blocks on the ramp and leaves skipped and unreachable cells clear", () => {
  // Two blocks of 2 x 2 cells in a 4 x 2 picture: 0 (skipped) and 10 (the top of the scale).
  const { rgba, painted } = paintGrid([0, 10], 2, 2, 4, 2, 0, 10, 0.5, (v) => v === 0);
  assert.equal(painted, 4);
  assert.equal(rgba[3], 0);
  assert.deepEqual([...rgba.slice(2 * 4, 2 * 4 + 4)], [...VIRIDIS[10], 128]);
  const inf = paintGrid([Infinity, 5], 2, 1, 2, 1, 0, 10);
  assert.equal(inf.painted, 1);
});

test("an Analysis layer or the height map turned on switches the other scales off, and game view shows none", () => {
  assert.deepEqual(scaleSwitch("analysisDensity"), { heights: false, analysisBlocked: false, analysisDistance: false, replayOrders: false });
  assert.deepEqual(scaleSwitch("heights"), { analysisDensity: false, analysisBlocked: false, analysisDistance: false, replayOrders: false });
  // The Replay layer colours the ground too (its dots, its heat map): one of the scales.
  assert.deepEqual(scaleSwitch("replayOrders"), { heights: false, analysisDensity: false, analysisBlocked: false, analysisDistance: false });
  assert.deepEqual(scaleSwitch("pathing"), {});
  const on = { ...initialViewState("large"), analysisDensity: true, analysisBlocked: true, analysisDistance: true, replayOrders: true, lighting: true, fog: false, weather: false };
  const game = shownView(on, true);
  assert.deepEqual([game.analysisDensity, game.analysisBlocked, game.analysisDistance, game.replayOrders], [false, false, false, false]);
  assert.equal(shownView(on, false).analysisBlocked, true);
});
