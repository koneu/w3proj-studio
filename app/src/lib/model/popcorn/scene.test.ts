// PopcornFX collisions (scene.ts): a particle's move against a small terrain's height field, and the effect script's
// `scene.intersect` answered through it (sim.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Corner, Terrain } from "../../terrain/w3e";
import { parseEffect } from "./effect";
import { intersectScene, NO_HIT, terrainScene, type PopcornScene } from "./scene";
import { PopcornSim, UNIT } from "./sim";
import { Asm, PkbWriter, reg, scriptRecord } from "./testasm";
import { TYPE } from "./vm";

/** A terrain of `rows` (from the north) of corner heights; `w` after a height: water at 50 over it. */
function terrain(rows: string[][]): Terrain {
  const height = rows.length, width = rows[0].length, corners: Corner[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cell = rows[height - 1 - y][x], ground = parseFloat(cell), hasWater = cell.endsWith("w");
    corners.push({ layer: 2, ramp: false, height: ground, rawHeight: ground * 4 + 0x2000, hasWater, water: hasWater ? 50 : -2137.6 } as Corner);
  }
  return { width, height, offsetX: 0, offsetY: 0, corners } as Terrain;
}
const flat = (z: number) => terrain([[`${z}`, `${z}`, `${z}`], [`${z}`, `${z}`, `${z}`], [`${z}`, `${z}`, `${z}`]]);
const near = (a: number[], b: number[], eps = 1e-3) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= eps);

test("a move that reaches the ground hits it where it does, with the ground's normal", () => {
  const scene = terrainScene(() => flat(20));
  // Straight down from 120 above a ground at 20: 100 to go.
  assert.ok(near(intersectScene(scene, [100, 100, 120], [0, 0, -1], 150), [0, 0, 1, 100]));
  // Slanted (a 3-4-5 triangle): from 80 above, 100 along the ray.
  assert.ok(near(intersectScene(scene, [50, 60, 100], [0.6, 0, -0.8], 400), [0, 0, 1, 100]));
  // The direction is a direction whatever its length.
  assert.ok(near(intersectScene(scene, [100, 100, 120], [0, 0, -7], 150), [0, 0, 1, 100]));
});

test("a sloped ground: the hit lies on it and the normal leans away from the climb", () => {
  // Rising 128 per 128 eastwards: z = x.
  const scene = terrainScene(() => terrain([["0", "128", "256"], ["0", "128", "256"], ["0", "128", "256"]]));
  const hit = intersectScene(scene, [64, 128, 300], [0, 0, -1], 400);
  assert.ok(near(hit, [-Math.SQRT1_2, 0, Math.SQRT1_2, 300 - 64]), `${hit}`);
  // A level move into the slope from the west, 8 above the ground where it starts: in 8 further east (z = x).
  const side = intersectScene(scene, [40, 128, 48], [1, 0, 0], 100);
  assert.ok(near(side, [-Math.SQRT1_2, 0, Math.SQRT1_2, 8]), `${side}`);
});

test("misses: a move that stops short, one going up, one along the ground, none at all", () => {
  const scene = terrainScene(() => flat(0));
  assert.deepEqual(intersectScene(scene, [100, 100, 120], [0, 0, -1], 119), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [100, 100, 120], [0, 0, 1], 1000), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [100, 100, 10], [1, 0, 0], 100), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [100, 100, 120], [0, 0, 0], 1000), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [100, 100, 120], [0, 0, -1], 0), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [NaN, 100, 120], [0, 0, -1], 200), [...NO_HIT]);
  // No terrain: nothing to hit.
  assert.deepEqual(intersectScene(terrainScene(() => null), [100, 100, 120], [0, 0, -1], 200), [...NO_HIT]);
});

test("a move that starts under the ground hits nothing, going down or coming up through it", () => {
  const scene = terrainScene(() => flat(50));
  assert.deepEqual(intersectScene(scene, [100, 100, 40], [0, 0, -1], 100), [...NO_HIT]);
  assert.deepEqual(intersectScene(scene, [100, 100, 40], [0, 0, 1], 100), [...NO_HIT]);
  // Exactly on it counts as under (a particle that landed doesn't hit again where it lies).
  assert.deepEqual(intersectScene(scene, [100, 100, 50], [0, 0, -1], 100), [...NO_HIT]);
});

test("water drawn above the ground is what a drop lands on", () => {
  // Ground at -100 under water at 50 in the west, dry ground at 0 in the east.
  const scene = terrainScene(() => terrain([["-100w", "-100w", "0", "0"], ["-100w", "-100w", "0", "0"], ["-100w", "-100w", "0", "0"]]));
  assert.ok(near(intersectScene(scene, [64, 128, 200], [0, 0, -1], 500), [0, 0, 1, 150]));
  assert.ok(near(intersectScene(scene, [3 * 128 - 10, 128, 200], [0, 0, -1], 500), [0, 0, 1, 200]));
});

test("a long move over rough ground finds the first ridge it meets, not a later one", () => {
  // Two ridges of 200 at x = 256 and x = 768, low ground between.
  const row = ["0", "0", "200", "0", "0", "0", "200", "0"];
  const scene = terrainScene(() => terrain([row, row, row]));
  const hit = intersectScene(scene, [0, 128, 150], [1, 0, 0], 1000);
  // The first ridge's west slope rises 200 over 128: at 150 that is 96 east of x = 128.
  assert.ok(Math.abs(hit[3] - (128 + 96)) < 0.5 && hit[0] < 0, `${hit}`);
});

/** An effect of one layer whose particle asks `scene.intersect` once from (1, 2, 3) straight down for `length` (the
 *  effect's units) and keeps the answer in its field `Hit`. */
function askingEffect(length: number) {
  const w = new PkbWriter();
  const a = new Asm();
  a.store(a.call(0, -1, reg(0, TYPE.float4), a.constant(TYPE.float3, 1, 2, 3), a.constant(TYPE.float3, 0, 0, -1), a.constant(TYPE.float, length),
    a.constant(TYPE.bool, 1), reg(8, TYPE.int), reg(9, TYPE.ptr)), 0);
  const field = (n: string) => w.rec("CLayerCompileCacheField", [[0, "u", w.str(n)]]);
  const layer = w.rec("CLayerCompileCache", [[2, "a", [field("Hit")]], [9, "u", scriptRecord(w, a, [["Hit", "float4"]], [["scene.intersect", -1]])]]);
  w.rec("CLayerGraphCompileCache", [[2, "a", [w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", layer]])]], [3, "a", [w.rec("CLayerGraphCompileCache_EventSlot", [[1, "i", 0xffffffff], [2, "a", [0]]])]]]);
  return parseEffect(w.bytes);
}
function hitOf(sim: PopcornSim): number[] {
  sim.start();
  sim.step(1 / 30, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), [0, -1000, 0]);
  return [...(sim as unknown as { layers: { parts: { f: Float64Array }[] }[] }).layers[0].parts[0].f.subarray(0, 4)];
}

test("an effect's scene.intersect is answered in its own units, by the scene it was given", () => {
  // The effect's (1, 2, 3) is the world's (100, 200, 300); the ground at 50 is 2.5 of its units below.
  const asked: number[][] = [];
  const scene: PopcornScene = { surfaceAt: (x, y) => { asked.push([x, y]); return 50; } };
  const sim = new PopcornSim(askingEffect(4));
  sim.scene = scene;
  const hit = hitOf(sim);
  assert.ok(near(hit, [0, 0, 1, 2.5]), `${hit}`);
  assert.deepEqual(asked[0], [100, 200]);
  // Too short a move, and no scene at all: no hit.
  const short = new PopcornSim(askingEffect(2));
  short.scene = scene;
  assert.deepEqual(hitOf(short), [...NO_HIT]);
  assert.deepEqual(hitOf(new PopcornSim(askingEffect(4))), [...NO_HIT]);
  assert.equal(UNIT, 100);
});

test("the terrain's surface under a drop: ground, or water above it, bilinear as the water is drawn", () => {
  // Water at 50 on two of the four corners of a tile whose ground is 0, 20, 60, 80: dry corners take the wet level.
  const t = terrain([["60", "80w", "0"], ["0w", "20", "0"], ["0", "0", "0"]]);
  const scene = terrainScene(() => t);
  const reference = (x: number, y: number) => {
    const fx = Math.min(Math.max(x / 128, 0), t.width - 1.000001), fy = Math.min(Math.max(y / 128, 0), t.height - 1.000001);
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const c = [t.corners[j * t.width + i], t.corners[j * t.width + i + 1], t.corners[(j + 1) * t.width + i], t.corners[(j + 1) * t.width + i + 1]];
    const ground = (c[0].height * (1 - u) + c[1].height * u) * (1 - v) + (c[2].height * (1 - u) + c[3].height * u) * v;
    const wet = c.filter((k) => k.hasWater);
    if (!wet.length || c.every((k) => k.water <= k.height)) return ground;
    const level = Math.max(...wet.map((k) => k.water)), w = c.map((k) => (k.hasWater ? k.water : level));
    const surface = (w[0] * (1 - u) + w[1] * u) * (1 - v) + (w[2] * (1 - u) + w[3] * u) * v;
    return surface > ground ? surface : ground;
  };
  let wet = 0;
  for (let x = -20; x <= 280; x += 17) for (let y = -20; y <= 280; y += 13) {
    const got = scene.surfaceAt(x, y);
    assert.ok(Math.abs(got - reference(x, y)) < 1e-9, `at ${x}, ${y}: ${got} is not ${reference(x, y)}`);
    if (got > 40) wet++;
  }
  assert.ok(wet > 3, "some places are water");
});
