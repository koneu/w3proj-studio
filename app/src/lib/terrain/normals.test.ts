import assert from "node:assert/strict";
import { test } from "node:test";
import { cornerNormal, type Corner, type Terrain } from "./w3e";

/** Rows from the north, a char per corner: a digit is its cliff layer, `r` a ramp corner on layer 2, `R` one on layer 3.
 *  Ground height is `slope` per x. */
function land(rows: string[], slope = 0): Terrain {
  const height = rows.length, width = rows[0].length;
  const corners: Corner[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const ch = rows[height - 1 - y][x];
    const ramp = ch === "r" || ch === "R";
    const layer = ch === "r" ? 2 : ch === "R" ? 3 : Number(ch);
    corners.push({ layer, ramp, rawHeight: x * slope * 4 + 0x2000, height: x * slope + (layer - 2) * 128 } as Corner);
  }
  return { width, height, offsetX: 0, offsetY: 0, corners } as Terrain;
}
const tilt = (n: number[]) => (Math.acos(n[2]) * 180) / Math.PI;

test("flat ground beside a cliff has an upright normal", () => {
  // Layer 3 in the north (rows y=3,4), layer 2 below; the cliff runs between y=2 and y=3.
  const t = land(["33333", "33333", "22222", "22222", "22222"]);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    assert.ok(tilt(cornerNormal(t, x, y)) < 1e-6, `corner ${x},${y} is ${tilt(cornerNormal(t, x, y))} degrees off`);
  }
});

test("a real slope still tilts, on any layer", () => {
  const t = land(["33333", "33333", "22222", "22222", "22222"], 32);
  const want = (Math.atan((32 * 2) / 256) * 180) / Math.PI;
  assert.ok(Math.abs(tilt(cornerNormal(t, 2, 0)) - want) < 1e-6);
  assert.ok(Math.abs(tilt(cornerNormal(t, 2, 4)) - want) < 1e-6);
  assert.ok(cornerNormal(t, 2, 0)[0] < 0, "tilts away from the rising side");
});

test("a ramp slopes across its layers", () => {
  const t = land(["2rrR3", "2rrR3", "2rrR3"]);
  const n = cornerNormal(t, 2, 1);
  assert.ok(tilt(n) > 20, `ramp tilts (${tilt(n)})`);
  assert.ok(n[0] < 0, "rises to the east");
});

test("ground beside a ramp is not tilted by the ramp's layers", () => {
  const t = land(["22222", "2rRR3", "22222"]);
  assert.ok(tilt(cornerNormal(t, 0, 1)) < 1e-6);
});

const deg = (slope: number) => (Math.atan(slope) * 180) / Math.PI;

test("a one-row ramp shades its end corners as the slope they draw", () => {
  const t = land(["22233", "2rrR3", "22222"]);
  // Drawn heights along the row: 0, 0, 64, 128, 128 at 128 per tile.
  assert.ok(Math.abs(tilt(cornerNormal(t, 1, 1)) - deg(64 / 256)) < 1e-6, `low end ${tilt(cornerNormal(t, 1, 1))}`);
  assert.ok(Math.abs(tilt(cornerNormal(t, 3, 1)) - deg(64 / 256)) < 1e-6, `high end ${tilt(cornerNormal(t, 3, 1))}`);
  assert.ok(Math.abs(tilt(cornerNormal(t, 2, 1)) - deg(128 / 256)) < 1e-6, "middle");
});

test("the sides of a ramp and a cliff beside it stay upright across the ramp", () => {
  const t = land(["22233", "2rrR3", "22222"]);
  for (const x of [1, 2, 3]) for (const y of [0, 2]) {
    const n = cornerNormal(t, x, y);
    assert.ok(Math.abs(n[1]) < 1e-6, `corner ${x},${y} has no tilt across the ramp (${n[1]})`);
  }
  assert.ok(Math.abs(cornerNormal(t, 3, 1)[1]) < 1e-6, "ramp corner next to the cliff");
});

test("a ramp corner's slope reaches two corners out where the other side is a ramp corner, over 256 (we-drive, fix-hd-slopes-hyjal)", () => {
  // A ramp climbing east over x 2..4 (layer 2 to 3), rows y 1..5, on ground rising north by 32 a tile; north of the
  // ramp's high end (4,6) the ground is a layer down.
  const rows = ["2222233", "22rrR33", "22rrR33", "22rrR33", "22rrR33", "22rrR33", "2222333"];
  const t = land(rows);
  for (const c of t.corners) {
    const y = t.corners.indexOf(c) / t.width | 0;
    c.height += 32 * y;
    c.rawHeight += 128 * y;
  }
  const n = (x: number, y: number) => { const v = cornerNormal(t, x, y); return [-v[0] / v[2], -v[1] / v[2]]; };
  // Across the ramp in its middle: drawn heights at y-2 and y+2 over 256 (the plain difference over two tiles: 0.25).
  assert.ok(Math.abs(n(3, 3)[1] - 0.5) < 1e-9, `middle corner, across: ${n(3, 3)[1]}`);
  assert.ok(Math.abs(n(2, 3)[1] - 0.5) < 1e-9, `low end, across: ${n(2, 3)[1]}`);
  // Along the climb the middle corner spans x-2..x+2: 224 - 96 over 256.
  assert.ok(Math.abs(n(3, 3)[0] - 0.5) < 1e-9, `middle corner, along: ${n(3, 3)[0]}`);
  // The ramp's first and last rows: one corner out to each side (across the ramp, no cross-axis lift jump),
  // 64 - 0 over 256 (0.25).
  assert.ok(Math.abs(n(3, 1)[1] - 0.25) < 1e-9, `first row, across: ${n(3, 1)[1]}`);
  assert.ok(Math.abs(n(3, 5)[1] - 0.25) < 1e-9, `last row, across: ${n(3, 5)[1]}`);
  // Across the ramp with both immediate neighbours on the same layer: local 2-tile difference over 128 avoids the cliff
  // two corners away at (4,6).
  assert.ok(Math.abs(n(4, 4)[1] - 0.5) < 1e-9, `beside the cliff: ${n(4, 4)[1]}`);
  // Ramp high-end corner directly south of a non-ramp cliff step keeps the true ground slope rather than crossing it.
  assert.ok(Math.abs(n(4, 5)[1] - 0.25) < 1e-9, `high-end before cliff: ${n(4, 5)[1]}`);
});

test("an edge corner tilts as much as the slope it is on", () => {
  const t = land(["22222", "22222", "22222"], 32);
  const want = deg(32 / 128);
  assert.ok(Math.abs(tilt(cornerNormal(t, 0, 1)) - want) < 1e-6, `west edge ${tilt(cornerNormal(t, 0, 1))}`);
  assert.ok(Math.abs(tilt(cornerNormal(t, 4, 1)) - want) < 1e-6, "east edge");
  assert.ok(Math.abs(tilt(cornerNormal(t, 2, 1)) - want) < 1e-6, "inside");
});
