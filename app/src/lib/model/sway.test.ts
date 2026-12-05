import assert from "node:assert/strict";
import { test } from "node:test";
import { SWAY_BLADE, SWAY_GLSL, SWAY_PER_STRENGTH, SWAY_REACH, swayOffset, swayPhase } from "./sway";

const len = (v: [number, number]) => Math.hypot(v[0], v[1]);

test("sway: the root stands, the tip moves", () => {
  for (const t of [0, 0.7, 3.1, 12]) assert.deepEqual(swayOffset(t, 25, 0, 100, 200), [0, 0], "a vertex at the base");
  let most = 0;
  for (let t = 0; t < 10; t += 0.05) most = Math.max(most, len(swayOffset(t, 25, SWAY_REACH, 100, 200)));
  assert.ok(most > 0.5, `the tip moves ${most.toFixed(2)} units`);
  assert.ok(most <= SWAY_PER_STRENGTH * 25 + 1e-9, "and stays a breeze");
});

test("sway: the tips tremble by a couple of units about where they stand, as the World Editor's (no lean)", () => {
  // we-drive 2026-12-05, a 48x48 Lgrs field at High, 1400 away: the editor's frames 1.2 to 16 s apart differ in 3,000
  // to 11,000 pixels (mean 7,500), single pixels at the tips. Studio at SWAY_PER_STRENGTH 0.03 (blades from the
  // full-size texture): 6,538 to 9,780 (mean 8,471) for 1.4 to 12 s, 6,264 for 0.7 s; at 0.06 12,268 to 18,902; before
  // (a lean of up to 65 units, blurred blades) 31,940 in 0.7 s.
  assert.equal(SWAY_PER_STRENGTH, 0.03);
  let most = 0, sum = 0, n = 0;
  for (let t = 0; t < 60; t += 0.01, n++) {
    const [dx, dy] = swayOffset(t, 50, SWAY_REACH, 100, 200);
    most = Math.max(most, Math.hypot(dx, dy));
    sum += dx;
  }
  assert.ok(most > 1 && most <= 1.5 + 1e-9, `a WindStrength-50 tip (Lgrs's first grass) travels ${most.toFixed(2)} units each way`);
  assert.ok(Math.abs(sum / n) < 0.1, `about its rest: the mean offset ${(sum / n).toFixed(3)}`);
});

test("sway: higher bends more, and a stronger wind bends more", () => {
  const at = (strength: number, h: number) => len(swayOffset(1.3, strength, h, 5, 9));
  assert.ok(at(25, 40) > at(25, 20) && at(25, 20) > at(25, 5));
  assert.ok(at(50, 30) > at(25, 30));
  assert.ok(Math.abs(at(50, 30) - 2 * at(25, 30)) < 1e-9, "in proportion to the strength");
});

test("sway: WindStrength 0 stands still, at any time", () => {
  for (const t of [0, 1, 5.5, 100]) assert.deepEqual(swayOffset(t, 0, 40, 3, 4), [0, 0]);
  assert.deepEqual(swayOffset(1, -5, 40, 3, 4), [0, 0]);
  assert.deepEqual(swayOffset(1, NaN, 40, 3, 4), [0, 0]);
});

test("sway: it moves in time, and clumps don't move in lockstep", () => {
  assert.notDeepEqual(swayOffset(0, 25, 40, 10, 10), swayOffset(1, 25, 40, 10, 10));
  const phases = new Set<string>();
  for (let i = 0; i < 20; i++) phases.add(swayPhase(i * 37, i * 91).toFixed(3));
  assert.ok(phases.size > 15, "phases differ between clumps");
  assert.notDeepEqual(swayOffset(2, 25, 40, 10, 10), swayOffset(2, 25, 40, 300, 700));
  assert.deepEqual(swayOffset(2, 25, 40, 10, 10), swayOffset(2, 25, 40, 10, 10), "one clump's phase is stable");
});

test("sway: blades of one clump sway out of step, by where each vertex is (the World Editor's blade-fine motion)", () => {
  // we-drive 2026-12-05, Turtle Rock at High, frames 0.7 s apart: the editor's changed pixels were a fine pattern of
  // blades (4-neighbour share 0.18), Studio's whole clumps moving as one changed in blobs.
  const clump = [100, 200] as const;
  const tips = [0, 15, 30].map((dx) => swayOffset(1.1, 25, SWAY_REACH, clump[0], clump[1], clump[0] + dx, clump[1]));
  assert.notDeepEqual(tips[0], tips[1]);
  assert.notDeepEqual(tips[1], tips[2]);
  assert.deepEqual(swayOffset(1.1, 25, SWAY_REACH, 100, 200), swayOffset(1.1, 25, SWAY_REACH, 100, 200, 100, 200), "the clump's own place by default");
  assert.match(SWAY_GLSL, new RegExp(`vec2\\(${SWAY_BLADE[0]}, ${SWAY_BLADE[1]}\\)`), "the shader phases by the vertex too");
});

test("sway: the shader carries the same constants", () => {
  assert.match(SWAY_GLSL, new RegExp(`/ ${SWAY_REACH}\\.0`));
  assert.match(SWAY_GLSL, /vec2 swayOffset\(/);
});
