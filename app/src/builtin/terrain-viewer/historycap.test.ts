import test from "node:test";
import assert from "node:assert/strict";
import { capHistory } from "./history";
import { SaveMark } from "./savemark";
import { CornerUndo } from "../../lib/terrain/cliffs";
import type { Corner, Terrain } from "../../lib/terrain/w3e";

const steps = (n: number, bytes = 0) => Array.from({ length: n }, (_, i) => ({ id: i, bytes }));

test("past the step cap the oldest steps go and the saved position moves with them", () => {
  const h = steps(7), m = new SaveMark();
  m.begin(5); m.finish();
  assert.equal(capHistory(h, m, 5), 2);
  assert.deepEqual(h.map((s) => (s as { id: number }).id), [2, 3, 4, 5, 6]);
  assert.equal(m.isDirty(3), false, "the step that was saved at 5 is now at 3");
  assert.equal(m.isDirty(5), true);
});

test("a saved step that was dropped leaves the history dirty everywhere", () => {
  const h = steps(6), m = new SaveMark();
  m.begin(1); m.finish();
  capHistory(h, m, 3);
  for (let at = 0; at <= 3; at++) assert.equal(m.isDirty(at), true);
});

test("the byte cap counts from the newest step, and the newest stays whatever its size", () => {
  const h = steps(5, 10), m = new SaveMark();
  assert.equal(capHistory(h, m, 100, 25), 3, "two steps of 10 fit under 25");
  assert.equal(h.length, 2);
  const big = steps(3, 1000);
  assert.equal(capHistory(big, new SaveMark(), 100, 25), 2);
  assert.equal(big.length, 1);
});

test("under the caps nothing goes", () => {
  const h = steps(4, 1);
  assert.equal(capHistory(h, new SaveMark(), 4, 100), 0);
  assert.equal(h.length, 4);
});

const corner = (n: number): Corner => ({ height: n / 4 + 128, water: n * 0.5 - 3, texture: n % 16, variation: n % 32, cliffVariation: n % 5, cliffTexture: n % 15,
  layer: 2 + (n % 3), ramp: n % 2 === 0, blight: n % 3 === 0, hasWater: n % 5 === 0, boundary: n % 7 === 0, rawHeight: n - 0x8000 + 40000, rawWater: n * 37 % 0x10000, texExtra: n % 64 });

test("packed corners restore every field, flags and negative words included, and report their size", () => {
  const t = { width: 300, height: 1, corners: Array.from({ length: 300 }, (_, i) => corner(i)) } as unknown as Terrain;
  const was = structuredClone(t.corners), log = new CornerUndo();
  for (let i = 0; i < 300; i += 2) { log.touch(t, i); log.touch(t, i); }
  for (let i = 0; i < 300; i += 2) t.corners[i] = corner(i + 1000);
  const after = structuredClone(t.corners), s = log.step(t);
  assert.equal(s.corners.length, 150);
  assert.ok(s.bytes > 0 && s.bytes < 150 * 2 * 60);
  s.undo();
  assert.deepEqual(t.corners, was);
  s.redo();
  assert.deepEqual(t.corners, after);
});
