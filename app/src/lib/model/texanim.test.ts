import assert from "node:assert/strict";
import { test } from "node:test";
import type { Track } from "./mdx";
import { sample, sampleHeld, textureMatrix, type Clock } from "./renderer";

const clock: Clock = { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 };
const still = (values: number[]): Track => ({ interp: 0, globalSeq: -1, times: new Uint32Array([0]), values: new Float32Array(values), size: values.length });
/** Applies a column-major 3×3 to (u, v). */
const apply = (m: Float32Array, u: number, v: number) => [m[0] * u + m[3] * v + m[6], m[1] * u + m[4] * v + m[7]].map((x) => +x.toFixed(6) + 0);

test("no animation: texture coordinates unchanged", () => {
  assert.deepEqual(apply(textureMatrix(undefined, clock, []), 0.3, 0.7), [0.3, 0.7]);
});

test("translation moves, rotation and scaling turn about the texture's centre", () => {
  assert.deepEqual(apply(textureMatrix({ translation: still([0.25, -0.5, 0]) }, clock, []), 0.1, 0.9), [0.35, 0.4]);
  // A quarter turn about Z: (1, 0.5) → (0.5, 1); the centre stays.
  const quarter = textureMatrix({ rotation: still([0, 0, Math.SQRT1_2, Math.SQRT1_2]) }, clock, []);
  assert.deepEqual(apply(quarter, 1, 0.5), [0.5, 1]);
  assert.deepEqual(apply(quarter, 0.5, 0.5), [0.5, 0.5]);
  assert.deepEqual(apply(textureMatrix({ scaling: still([2, 2, 1]) }, clock, []), 1, 1), [1.5, 1.5]);
});

test("a track on a global sequence of length 0 is constant: its first key, wherever it sits", () => {
  const turned: Track = { interp: 0, globalSeq: 0, times: new Uint32Array([3633]), values: new Float32Array([0, 0.698, 0, -0.716]), size: 4 };
  assert.deepEqual(sample(turned, clock, [0], [0, 0, 0, 1]).map((v) => +v.toFixed(3)), [0, 0.698, 0, -0.716]);
});

test("a texture animation with no key inside or before the sequence shows its first key; a layer alpha its static value", () => {
  const away = (values: number[], at = 5000): Track => ({ interp: 1, globalSeq: -1, times: new Uint32Array([at, at + 100]), values: new Float32Array([...values, ...values]), size: values.length });
  assert.deepEqual(sampleHeld(away([0.25]), clock, [], [1]), [0.25]);
  assert.deepEqual(sampleHeld(away([0.25]), clock, [], [1], "fallback"), [1]);
  assert.deepEqual(apply(textureMatrix({ translation: away([0.25, -0.5, 0]) }, clock, []), 0.1, 0.9), [0.35, 0.4]);
  // Control: a key inside the sequence still wins, and no track gives the fallback.
  assert.deepEqual(sampleHeld(away([0.25], 500), clock, [], [1]), [0.25]);
  assert.deepEqual(sampleHeld(undefined, clock, [], [1]), [1]);
  // Control: other tracks (bones) keep the fallback.
  assert.deepEqual(sample(away([0.25]), clock, [], [1]), [1]);
});

test("a layer's animation with no key inside the sequence but keys before it holds the last key before it", () => {
  // The classic Necropolis (War3.w3mod buildings/undead/Necropolis): its walls' layer fades in over "birth" (0 at 3333,
  // 0 at 60833, 1 at 63333) and has no key in "Stand" (213333 to 216667); the World Editor shows the walls standing
  // (we-drive, SD, 2026-12-02). Its first key would hide them.
  const walls: Track = { interp: 1, globalSeq: -1, times: new Uint32Array([3333, 60833, 63333, 226667, 284167, 286667]), values: new Float32Array([0, 0, 1, 0, 0, 1]), size: 1 };
  const stand: Clock = { frame: 213333, seqStart: 213333, seqEnd: 216667, time: 0 };
  assert.deepEqual(sampleHeld(walls, stand, [], [1]), [1]);
  assert.deepEqual(sampleHeld(walls, { ...stand, frame: 215000 }, [], [1]), [1]);
  // Another sequence after the fade-in holds its last key too; keys stored out of order still find the last one before.
  assert.deepEqual(sampleHeld(walls, { frame: 100000, seqStart: 100000, seqEnd: 200000, time: 0 }, [], [0.5]), [1]);
  const shuffled: Track = { ...walls, times: new Uint32Array([63333, 3333, 226667]), values: new Float32Array([1, 0, 0]) };
  assert.deepEqual(sampleHeld(shuffled, stand, [], [0.5]), [1]);
});
