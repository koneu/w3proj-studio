import assert from "node:assert/strict";
import { test } from "node:test";
import { SWAY_GLSL, SWAY_PER_STRENGTH, SWAY_REACH, swayOffset, swayPhase } from "./sway";

const len = (v: [number, number]) => Math.hypot(v[0], v[1]);

test("sway: the root stands, the tip moves", () => {
  for (const t of [0, 0.7, 3.1, 12]) assert.deepEqual(swayOffset(t, 25, 0, 100, 200), [0, 0], "a vertex at the base");
  let most = 0;
  for (let t = 0; t < 10; t += 0.05) most = Math.max(most, len(swayOffset(t, 25, SWAY_REACH, 100, 200)));
  assert.ok(most > 3, `the tip moves ${most.toFixed(2)} units`);
  assert.ok(most < SWAY_PER_STRENGTH * 25 * SWAY_REACH * 2, "and stays a breeze");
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

test("sway: the shader carries the same constants", () => {
  assert.match(SWAY_GLSL, new RegExp(`/ ${SWAY_REACH}\\.0`));
  assert.match(SWAY_GLSL, /vec2 swayOffset\(/);
});
