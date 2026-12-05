import assert from "node:assert/strict";
import { test } from "node:test";
import { lightFalloff, MAX_POINT_LIGHTS, pickPointLights, pointLightArrays, pointLightAt, POINT_LIGHTS_GLSL, type PointLight } from "./pointlights";
import { LIGHT_FIXED_DEFAULTS } from "./mdx";

// The classic lamp post LOlp (intensity 11, white, quadratic falloff 0.0005, linear and damping 0) at TimeOfDay 4, as
// the World Editor's SD view lit flat ground's corners (we-drive, branch feat-night-ground-lights, 2026-12-05,
// make-picture-checks.mjs nlamp1 and night, looked at straight down): the red light each corner had over the night's
// alone, in shares of the noon ground's (0.45 there at night), the light fitted at (72, 32, 93) in the view's frame.
// Corners nearer the lamp were full (1.0, the clamp) and say nothing of the falloff.
const LAMP: PointLight = { pos: [72, 32, 93], color: [11, 11, 11], falloff: [0, 0, 0.0005] };
const MEASURED: [number, number, number][] = [
  [-128, 0, 0.18], [256, 0, 0.20], [0, -128, 0.25], [128, -128, 0.27], [-128, 128, 0.14], [256, 128, 0.16],
  [0, 256, 0.12], [128, 256, 0.13], [-128, -128, 0.10], [256, -128, 0.11], [0, -256, 0.07], [384, 0, 0.05], [-256, 0, 0.05],
];

test("a lamp post's light on flat ground falls off as the editor's: intensity times the cosine over quadratic d²", () => {
  // Each corner within 15 % (or 0.015: two levels of the dark ground), all of them within 10 % on the whole.
  let got = 0, wanted = 0;
  for (const [x, y, want] of MEASURED) {
    const [r] = pointLightAt(LAMP, [x, y, 0], [0, 0, 1]);
    assert.ok(Math.abs(r - want) <= Math.max(0.15 * want, 0.015), `corner ${x},${y}: ${r.toFixed(3)} against the editor's ${want}`);
    got += r; wanted += want;
  }
  assert.ok(Math.abs(got / wanted - 1) <= 0.1, `in all ${got.toFixed(3)} against ${wanted.toFixed(3)}`);
});

test("a falloff that isn't the editor's misses the measurements (the check can fail)", () => {
  // Linear between the attenuation start (80) and end (200), as the Light Ranges' numbers might suggest: nothing
  // past 200, where the editor still had 0.05 to 0.20.
  const linear = (d: number) => Math.max(0, Math.min(1, (200 - d) / 120));
  const misses = MEASURED.filter(([x, y, want]) => {
    const d = Math.hypot(x - LAMP.pos[0], y - LAMP.pos[1], LAMP.pos[2]);
    return Math.abs(linear(d) - want) > Math.max(0.12 * want, 0.015);
  });
  assert.ok(misses.length >= MEASURED.length / 2, `${misses.length} of ${MEASURED.length} missed`);
});

test("the light comes in the file's colour order, scaled by the cosine, and none from behind", () => {
  const red: PointLight = { pos: [0, 0, 100], color: [2, 0, 0], falloff: [0, 0, 0.0005] };
  const [r, g, b] = pointLightAt(red, [0, 0, 0], [0, 0, 1]);
  assert.ok(Math.abs(r - 2 / (0.0005 * 100 * 100)) < 1e-9);
  assert.deepEqual([g, b], [0, 0]);
  assert.deepEqual(pointLightAt(red, [0, 0, 0], [0, 0, -1]), [0, 0, 0]);
  // Linear and damping count as written; a falloff of nothing gives no light (rather than infinity).
  const lin: PointLight = { pos: [0, 0, 10], color: [1, 1, 1], falloff: [1, 0.1, 0] };
  assert.ok(Math.abs(pointLightAt(lin, [0, 0, 0], [0, 0, 1])[0] - 1 / 2) < 1e-9);
  assert.deepEqual(pointLightAt({ ...lin, falloff: [0, 0, 0] }, [0, 0, 0], [0, 0, 1]), [0, 0, 0]);
});

test("the falloff is the light's version 1600 values, the editor's defaults before them, garbage none", () => {
  assert.deepEqual(lightFalloff({ fixed: { color: [1, 1, 1], intensity: 11, shadowStart: 0, shadowEnd: 0, quadratic: 0.0005, linear: 0.01, damping: 0.2 } }), [0.2, 0.01, 0.0005]);
  assert.deepEqual(lightFalloff({}), [LIGHT_FIXED_DEFAULTS.damping, LIGHT_FIXED_DEFAULTS.linear, LIGHT_FIXED_DEFAULTS.quadratic]);
  assert.deepEqual(lightFalloff({ fixed: { color: [1, 1, 1], intensity: 1, shadowStart: 0, shadowEnd: 0, quadratic: NaN, linear: -1, damping: Infinity } }), [0, 0, 0]);
});

test("a frame takes the lights nearest the camera's target, at most MAX_POINT_LIGHTS, into fixed arrays", () => {
  const lights: PointLight[] = Array.from({ length: 50 }, (_, i) => ({ pos: [i * 100, 0, 50], color: [1, 1, 1], falloff: [0, 0, 0.001] }));
  const picked = pickPointLights(lights, [2000, 0]);
  assert.equal(picked.length, MAX_POINT_LIGHTS);
  assert.equal(picked[0].pos[0], 2000);
  assert.ok(picked.every((l) => Math.abs(l.pos[0] - 2000) <= 1600));
  const a = pointLightArrays(picked.slice(0, 3), 0.5);
  assert.equal(a.count, 3);
  assert.equal(a.pos.length, MAX_POINT_LIGHTS * 4);
  assert.deepEqual([...a.color.slice(0, 4)], [0.5, 0.5, 0.5, 0]);
  // Made again into the same arrays.
  const b = pointLightArrays(picked.slice(0, 1), 1, a);
  assert.equal(b, a);
  assert.equal(b.count, 1);
  assert.ok(POINT_LIGHTS_GLSL.includes(`uPointPos[${MAX_POINT_LIGHTS}]`));
});
