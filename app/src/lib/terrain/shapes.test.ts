import assert from "node:assert/strict";
import { test } from "node:test";
import { cornersNear, inShape, outsideDistance, shapeBounds, shapeCorners, shapeOf, twinShape, withTwinShape, MAX_SHAPE_POINTS, type ToolShape } from "./shapes";

/** A grid of 17 × 17 corners from (0, 0), 128 apart. */
const grid = { width: 17, height: 17, offsetX: 0, offsetY: 0 };
const xy = (i: number) => [(i % grid.width) * 128, Math.floor(i / grid.width) * 128];
const set = (s: ToolShape) => new Set(shapeCorners(grid, s).map(({ i }) => i));
const corner = (x: number, y: number) => y * grid.width + x;

/** The ground tools' rule for boxes and ellipses before the shared rasteriser: every corner of the map walked. */
function oldCornersIn(area: { left: number; bottom: number; right: number; top: number }, shape: "box" | "ellipse") {
  const out: { i: number; r: number }[] = [];
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const dx = Math.abs(x * 128 - (area.left + area.right) / 2) / ((area.right - area.left) / 2);
    const dy = Math.abs(y * 128 - (area.bottom + area.top) / 2) / ((area.top - area.bottom) / 2);
    const r = shape === "ellipse" ? Math.hypot(dx, dy) : Math.max(dx, dy);
    if (r <= 1) out.push({ i: corner(x, y), r });
  }
  return out;
}

test("a box and an ellipse give the corners, reach and order the ground tools always had", () => {
  for (const area of [{ left: 0, bottom: 0, right: 2048, top: 2048 }, { left: 300, bottom: -500, right: 1100, top: 700 }, { left: -4000, bottom: -4000, right: 9000, top: 9000 }, { left: 512, bottom: 512, right: 512, top: 1024 }]) {
    for (const kind of ["box", "ellipse"] as const) assert.deepEqual(shapeCorners(grid, { kind, area }), oldCornersIn(area, kind), `${kind} ${JSON.stringify(area)}`);
  }
});

test("a polygon takes the corners inside it, its outline included, 0 at its deepest and 1 at the outline", () => {
  const square: ToolShape = { kind: "polygon", points: [[256, 256], [1280, 256], [1280, 1280], [256, 1280]] };
  const inside = shapeCorners(grid, square);
  // 2..10 on both axes: 9 × 9 corners.
  assert.equal(inside.length, 81);
  assert.ok(inside.every(({ i }) => { const [x, y] = xy(i); return x >= 256 && x <= 1280 && y >= 256 && y <= 1280; }));
  const r = new Map(inside.map((c) => [c.i, c.r]));
  assert.equal(r.get(corner(6, 6)), 0, "the middle is the deepest corner");
  assert.equal(r.get(corner(2, 6)), 1, "on the outline");
  assert.ok(Math.abs((r.get(corner(4, 6)) as number) - 0.5) < 1e-9);
});

test("a concave polygon leaves its notch out", () => {
  // An L: the square 0..1024 without its north-east quarter 512..1024 × 512..1024.
  const l: ToolShape = { kind: "polygon", points: [[0, 0], [1024, 0], [1024, 512], [512, 512], [512, 1024], [0, 1024]] };
  const s = set(l);
  assert.ok(s.has(corner(1, 1)) && s.has(corner(7, 1)) && s.has(corner(1, 7)));
  assert.ok(!s.has(corner(6, 6)) && !s.has(corner(7, 7)), "the notch");
  assert.ok(s.has(corner(4, 6)) && s.has(corner(6, 4)), "the inner outline counts");
  assert.ok(!inShape(l, 800, 800) && inShape(l, 200, 800) && inShape(l, 800, 200));
  assert.ok(outsideDistance(l, 768, 768) > 255 && outsideDistance(l, 768, 768) <= 256.0001);
});

test("a path is a band width wide along its points, round at the ends, bending with them", () => {
  const path: ToolShape = { kind: "path", points: [[256, 512], [1536, 512], [1536, 1792]], width: 256 };
  const s = set(path);
  // Within 128 of the line: rows 3..5 along the first leg, columns 11..13 along the second.
  for (let x = 2; x <= 12; x++) for (const y of [3, 4, 5]) assert.ok(s.has(corner(x, y)), `${x}, ${y}`);
  for (let y = 4; y <= 14; y++) for (const x of [11, 12, 13]) assert.ok(s.has(corner(x, y)), `${x}, ${y}`);
  assert.ok(!s.has(corner(4, 6)) && !s.has(corner(4, 2)), "past half the width");
  assert.ok(!s.has(corner(1, 3)), "the round end: 128 out and 128 to the side is further than 128");
  assert.ok(s.has(corner(1, 4)), "the end itself reaches half the width");
  const r = new Map(shapeCorners(grid, path).map((c) => [c.i, c.r]));
  assert.equal(r.get(corner(5, 4)), 0);
  assert.equal(r.get(corner(5, 5)), 1);
});

test("shapes past the map are clipped to it; one wholly outside has no corners", () => {
  const huge: ToolShape = { kind: "polygon", points: [[-1e9, -1e9], [1e9, -1e9], [0, 1e9]] };
  assert.equal(shapeCorners(grid, huge).length, 17 * 17);
  const half: ToolShape = { kind: "path", points: [[-5000, 1024], [1024, 1024]], width: 256 };
  assert.ok(shapeCorners(grid, half).every(({ i }) => i >= 0 && i < 17 * 17));
  assert.equal(shapeCorners(grid, { kind: "polygon", points: [[5000, 5000], [6000, 5000], [6000, 6000]] }).length, 0);
  assert.equal(cornersNear(grid, { kind: "box", area: { left: 4000, bottom: 0, right: 5000, top: 100 } }, 256).length, 0);
});

test("cornersNear measures how far outside each corner is", () => {
  const box: ToolShape = { kind: "box", area: { left: 512, bottom: 512, right: 1024, top: 1024 } };
  const near = new Map(cornersNear(grid, box, 256).map((c) => [c.i, c.d]));
  assert.equal(near.get(corner(6, 6)), 0);
  assert.equal(near.get(corner(9, 6)), 128);
  assert.equal(near.get(corner(10, 6)), 256);
  assert.equal(near.get(corner(11, 6)), undefined);
  assert.ok(Math.abs((near.get(corner(9, 9)) as number) - Math.hypot(128, 128)) < 1e-9);
  // An ellipse's distance runs along the line to its middle.
  const ellipse: ToolShape = { kind: "ellipse", area: { left: 0, bottom: 0, right: 1024, top: 1024 } };
  assert.equal(outsideDistance(ellipse, 1280, 512), 256);
  assert.equal(outsideDistance(ellipse, 600, 500), 0);
});

test("a tool's shape arguments: points make a polygon, or a path with a width; mixes are refused", () => {
  const area = { left: 0, bottom: 0, right: 100, top: 100 };
  assert.deepEqual(shapeOf({}, area), { kind: "ellipse", area });
  assert.deepEqual(shapeOf({ shape: "box" }, area), { kind: "box", area });
  assert.equal(shapeOf({}, null), null);
  assert.deepEqual(shapeOf({ points: [[0, 0], [1, 0], [0, 1]] }, null), { kind: "polygon", points: [[0, 0], [1, 0], [0, 1]] });
  assert.deepEqual(shapeOf({ points: [[0, 0], [1, 0]], width: 64 }, null), { kind: "path", points: [[0, 0], [1, 0]], width: 64 });
  assert.throws(() => shapeOf({ points: [[0, 0], [1, 0]] }, null), /at least 3/);
  assert.throws(() => shapeOf({ shape: "path", points: [[0, 0], [1, 0]] }, null), /width above 0/);
  assert.throws(() => shapeOf({ shape: "polygon", points: [[0, 0], [1, 0], [0, 1]], width: 3 }, null), /a polygon has none/);
  assert.throws(() => shapeOf({ points: [[0, 0], [1, 0], [0, 1]] }, area), /not both/);
  assert.throws(() => shapeOf({ shape: "polygon" }, null), /needs points/);
  assert.throws(() => shapeOf({ shape: "star" }, area), /shape must be one of/);
  assert.throws(() => shapeOf({ points: [[0, 0], [1e400, 0], [0, 1]] }, null), /list of \[x, y\]/);
  assert.throws(() => shapeOf({ points: Array.from({ length: MAX_SHAPE_POINTS + 1 }, (_, i) => [i, i % 7]) }, null), /the most/);
  assert.throws(() => shapeOf({ width: 5 }, area), /width is for a path/);
});

test("a shape's twin is turned half round the map, and withTwinShape changes both as one", () => {
  const p: ToolShape = { kind: "polygon", points: [[0, 0], [512, 0], [0, 512]] };
  assert.deepEqual(twinShape(p, grid), { kind: "polygon", points: [[2048, 2048], [1536, 2048], [2048, 1536]] });
  assert.deepEqual(shapeBounds(twinShape({ kind: "path", points: [[0, 0], [256, 0]], width: 100 }, grid)), { left: 1792 - 50, right: 2048 + 50, bottom: 2048 - 50, top: 2048 + 50 });
  const seen: ToolShape[] = [];
  const both = withTwinShape(true, p, (_t, s) => { seen.push(s); return s === p ? [1, 2] : [2, 3]; })(grid);
  assert.deepEqual(both.sort(), [1, 2, 3]);
  assert.equal(seen.length, 2);
  assert.throws(() => withTwinShape("yes", p, () => []), /mirror must be true or false/);
});
