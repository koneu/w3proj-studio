import assert from "node:assert/strict";
import { test } from "node:test";
import { scatterPoints, scatterSpacing, seeded } from "./scatter";

test("seeded gives the same numbers for the same seed, in [0, 1)", () => {
  const a = seeded(42), b = seeded(42), c = seeded(43);
  const as = Array.from({ length: 50 }, a), bs = Array.from({ length: 50 }, b), cs = Array.from({ length: 50 }, c);
  assert.deepEqual(as, bs);
  assert.notDeepEqual(as, cs);
  assert.ok(as.every((v) => v >= 0 && v < 1));
  assert.equal(new Set(as).size, 50);
});

test("scatterSpacing goes by the footprint's longer side, at least 64, and widens at a lower density", () => {
  assert.equal(scatterSpacing(null, 1), 128);
  assert.equal(scatterSpacing({ width: 1, height: 1 }, 1), 64);
  assert.equal(scatterSpacing({ width: 4, height: 8 }, 1), 256);
  assert.equal(scatterSpacing(null, 0.25), 256);
  assert.ok(Math.abs(scatterSpacing(null, 0) - 128 / Math.sqrt(0.05)) < 1e-9);
  assert.equal(scatterSpacing(null, 7), 128);
  assert.equal(scatterSpacing(null, NaN), 128);
});

test("scatterPoints gives the same points for the same seed, all in the brush, none closer than 0.4 of the spacing", () => {
  const run = (seed: number) => scatterPoints(512, 128, seeded(seed), () => 0);
  const a = run(7);
  assert.deepEqual(a, run(7));
  assert.notDeepEqual(a, run(8));
  assert.ok(a.length > 30, String(a.length));
  assert.ok(a.every((p) => Math.hypot(p.dx, p.dy) <= 512));
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    assert.ok(Math.hypot(a[i].dx - a[j].dx, a[i].dy - a[j].dy) >= 128 * 0.4 - 1e-9);
  }
});

test("scatterPoints takes each point's own numbers whether or not the point is kept", () => {
  // The caller's numbers per point don't shift when the radius leaves other points out.
  const random = seeded(3);
  let calls = 0;
  const kept = scatterPoints(200, 128, random, () => { calls++; return random(); });
  assert.equal(calls, 16);
  assert.ok(kept.length > 0 && kept.length < 16, String(kept.length));
  const again = seeded(3), all: number[] = [];
  for (let i = 0; i < 16; i++) { again(); again(); all.push(again()); }
  assert.ok(kept.every((p) => all.includes(p.extra)));
});

test("scatterPoints is empty for a spacing that isn't positive", () => {
  assert.deepEqual(scatterPoints(512, 0, seeded(1), () => 0), []);
});
