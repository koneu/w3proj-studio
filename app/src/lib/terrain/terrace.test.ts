import assert from "node:assert/strict";
import { test } from "node:test";
import { planTerrace, profileAt, type TerraceOptions } from "./terrace";
import type { ToolShape } from "./shapes";
import type { Corner, Terrain } from "./w3e";

/** 32 × 32 tiles from (0, 0), flat at level 2, ground 0. */
function flat(n = 33): Terrain {
  const c = { height: 0, water: 0, texture: 0, variation: 0, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0 } as Corner;
  return { tileset: "L", groundTiles: ["Ldrt", "Lgrs"], width: n, height: n, offsetX: 0, offsetY: 0, corners: Array.from({ length: n * n }, () => ({ ...c })) } as unknown as Terrain;
}
const at = (x: number, y: number) => y * 33 + x;
const square: ToolShape = { kind: "polygon", points: [[1536, 1536], [2560, 1536], [2560, 2560], [1536, 2560]] };
const base: TerraceOptions = { height: 192, slopeWidth: 256, profile: "linear", ramps: [], rampLength: 768 };

test("the profile runs from the top (0) to the old ground (1): linear evenly, smooth flat at both ends", () => {
  assert.equal(profileAt("linear", 0.25), 0.25);
  assert.equal(profileAt("smooth", 0), 0);
  assert.equal(profileAt("smooth", 0.5), 0.5);
  assert.equal(profileAt("smooth", 1), 1);
  assert.ok(profileAt("smooth", 0.1) < 0.1 && profileAt("smooth", 0.9) > 0.9);
  assert.equal(profileAt("linear", 7), 1);
});

test("a terrace: the shape at its height, a linear slope slopeWidth wide round it, the ground beyond untouched", () => {
  const plan = planTerrace(flat(), square, base);
  // The top: corners 12..20 on both axes.
  assert.equal(plan.top.length, 81);
  assert.equal(plan.heights.get(at(16, 16)), 192);
  assert.equal(plan.heights.get(at(12, 16)), 192, "on the outline");
  // 128 out of 256: half way back to 0.
  assert.equal(plan.heights.get(at(11, 16)), 96);
  assert.equal(plan.heights.get(at(10, 16)), undefined, "the slope's foot, 256 out, is the old ground");
  assert.ok(plan.slope.includes(at(11, 16)) && !plan.slope.includes(at(10, 16)));
  assert.equal(plan.ramp.length, 0);
  assert.equal(plan.rampsCut, 0);
  // Lowering works the same way down.
  assert.equal(planTerrace(flat(), square, { ...base, height: -128 }).heights.get(at(11, 16)), -64);
});

test("a ramp runs rampLength out, linear, on its floor; beside it the run goes back to slopeWidth", () => {
  // A ramp from the top's middle west, out past the foot.
  const ramp = { points: [[2048, 2048], [512, 2048]] as [number, number][], width: 256 };
  const plan = planTerrace(flat(), square, { ...base, ramps: [ramp] });
  assert.equal(plan.rampsCut, 1);
  // On the floor (y 16, within 128 of the line: rows 15 to 17): 128 out of 768.
  assert.ok(Math.abs((plan.heights.get(at(11, 16)) as number) - 192 * (1 - 128 / 768)) < 1e-9);
  assert.ok(Math.abs((plan.heights.get(at(7, 16)) as number) - 192 * (1 - 640 / 768)) < 1e-9);
  assert.equal(plan.heights.get(at(6, 16)), undefined, "the ramp's foot");
  for (const y of [15, 16, 17]) assert.ok(plan.ramp.includes(at(11, y)) && !plan.slope.includes(at(11, y)), `row ${y}`);
  // Two rows further out (256 from the floor, a whole slopeWidth) the slope is as without the ramp.
  assert.equal(plan.heights.get(at(11, 19)), 96);
  // The ramp is gentler than the slope: along it, steps of 32 per tile against 96.
  assert.ok(Math.abs((plan.heights.get(at(10, 16)) as number) - (plan.heights.get(at(11, 16)) as number)) <= 32 + 1e-9);
  // A ramp that never reaches the slope is no ramp.
  assert.equal(planTerrace(flat(), square, { ...base, ramps: [{ points: [[2000, 2000], [2100, 2100]], width: 128 }] }).rampsCut, 0);
});

test("the map's unplayable boundary stays", () => {
  const t = flat();
  for (let x = 0; x < 33; x++) t.corners[at(x, 0)].boundary = true;
  const plan = planTerrace(t, { kind: "box", area: { left: 0, bottom: 0, right: 1024, top: 1024 } }, base);
  assert.ok(![...plan.heights.keys()].some((i) => i < 33));
});
