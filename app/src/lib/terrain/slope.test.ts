import assert from "node:assert/strict";
import { test } from "node:test";
import { cornerSlope, slopeGrid, steepestNear } from "./slope";

/** A 5 × 5 grid of corners on level 2 with heights from `h(x, y)`. */
function grid(h: (x: number, y: number) => number, layer: (x: number, y: number) => number = () => 2) {
  const corners = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) corners.push({ height: h(x, y), layer: layer(x, y) });
  return { width: 5, height: 5, corners };
}

test("flat ground has slope 0 everywhere", () => {
  assert.ok(slopeGrid(grid(() => 37)).every((s) => s === 0));
});

test("a ramp along x has its rise per tile as slope; diagonal neighbours count over sqrt 2 tiles", () => {
  const g = grid((x) => x * 64);
  assert.equal(cornerSlope(g, 2, 2), 64);
  // Along a diagonal the difference is 64 over 1.41 tiles: less than the side neighbour's.
  const d = grid((x, y) => (x + y) * 50);
  // Side neighbours differ by 50, diagonal (1, 1) by 100 over sqrt 2: 70.7.
  assert.ok(Math.abs(cornerSlope(d, 2, 2) - 100 / Math.SQRT2) < 1e-9);
});

test("the steepest neighbour counts, up or down; corners at the map's edge look only inward", () => {
  const g = grid((x, y) => (x === 2 && y === 2 ? 300 : 0));
  assert.equal(cornerSlope(g, 2, 2), 300);
  assert.equal(cornerSlope(g, 1, 2), 300);
  assert.ok(Math.abs(cornerSlope(g, 1, 1) - 300 / Math.SQRT2) < 1e-9);
  assert.equal(cornerSlope(g, 0, 0), 0);
  assert.equal(cornerSlope(g, 9, 9), 0, "outside the grid");
});

test("a step to another cliff level is a cliff, not a slope", () => {
  const g = grid((x) => (x >= 3 ? 128 : 0), (x) => (x >= 3 ? 3 : 2));
  assert.equal(cornerSlope(g, 2, 2), 0);
  assert.equal(cornerSlope(g, 3, 2), 0);
  // The same height step on one level is a slope of 128.
  assert.equal(cornerSlope(grid((x) => (x >= 3 ? 128 : 0)), 2, 2), 128);
});

test("steepestNear looks at the corners given and their neighbours", () => {
  const g = grid((x, y) => (x === 4 && y === 4 ? 200 : 0));
  assert.equal(steepestNear(g, [0]), 0);
  // Corner (3, 3) is a neighbour of (2, 2)'s ring and sees (4, 4) diagonally.
  assert.ok(Math.abs(steepestNear(g, [2 * 5 + 2]) - 200 / Math.SQRT2) < 1e-9);
  assert.equal(steepestNear(g, []), 0);
});
