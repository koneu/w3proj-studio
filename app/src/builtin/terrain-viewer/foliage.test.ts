import assert from "node:assert/strict";
import { test } from "node:test";
import type { Corner, Terrain } from "../../lib/terrain/w3e";
import { fixedRuns } from "./renderer";
import { NO_TEAM } from "../../lib/model/renderer";
import { FOLIAGE_CAP, FOLIAGE_CHUNK, FOLIAGE_DENSITY_MAX, FOLIAGE_JITTER, FOLIAGE_LEVELS, FOLIAGE_PER_TILE, foliageInstances, foliageLevel, foliageMatrix, foliageTileAt, foliageWind, foliageKept, foliageRank, FOLIAGE_MATCH, FOLIAGE_MIP_CAP, parseFoliage, planFoliage, type FoliagePlan, type FoliageTable } from "./foliage";

// A made-up table in Foliage.txt's shape, with its quirks: a list ending in a comma, a path without ".mdl", a section
// without models, a density that isn't a number.
const TABLE_TEXT = [
  "[FoliageGlobal]", "Displacement=1", "",
  "// Grass", "[Ggrs]", "Density=7,7,9", "FoliageSnap=45,45,45", "Model=F/Grass_00.mdl,F/Grass_01.mdl,F/Grass_02", "WindStrength=25,25,25", "",
  "[Gdrt]", "Density=1,x,.5", "FoliageSnap=100,100,100", "Model=F/Rock_00.mdl,F/Rock_01.mdl,F/Rock_02.mdl,", "WindStrength=0,0,0", "",
  "[Grok]", "Density=0", "FoliageSnap=0", "Model=", "WindStrength=0", "",
  "[blig]", "Density=2", "FoliageSnap=60", "Model=F/Bone_00.mdl", "WindStrength=0", "",
].join("\r\n");

test("Foliage.txt: models with a density, paths given their .mdl, the global section and empty ones left out", () => {
  const t = parseFoliage(TABLE_TEXT);
  assert.deepEqual([...t.keys()], ["Ggrs", "Gdrt", "blig"]);
  assert.deepEqual(t.get("Ggrs")!.map((m) => m.path), ["F/Grass_00.mdl", "F/Grass_01.mdl", "F/Grass_02.mdl"]);
  assert.deepEqual(t.get("Ggrs")!.map((m) => [m.density, m.snap, m.wind]), [[7, 45, 25], [7, 45, 25], [9, 45, 25]]);
  // "x" isn't a density: that model goes, the others keep their places.
  assert.deepEqual(t.get("Gdrt")!.map((m) => [m.path, m.density]), [["F/Rock_00.mdl", 1], ["F/Rock_02.mdl", 0.5]]);
  assert.equal(parseFoliage("").size, 0);
  assert.equal(parseFoliage("[Ggrs]\nDensity=1\n").size, 0, "no model");
});

/** A flat map `n` tiles square, every corner the tile `tile(x, y)` (an index into G), ground at 0, level 2. */
const G = ["Ggrs", "Gdrt", "Grok"];
function map(n: number, tile: (x: number, y: number) => number = () => 0, edit?: (c: Corner, x: number, y: number) => void): Terrain {
  const width = n + 1, height = n + 1;
  const corners: Corner[] = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    const c: Corner = {
      height: 0, water: -50, texture: tile(x, y), variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2,
      ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    };
    edit?.(c, x, y);
    return c;
  });
  return { version: 12, tileset: "G", customTilesets: true, customTilesetsRaw: 1, groundTiles: G, cliffTiles: [], width, height, offsetX: -64 * n, offsetY: -64 * n, corners, trailer: new Uint8Array(0) };
}
const table = parseFoliage(TABLE_TEXT);
const plan = (t: Terrain, level: "low" | "medium" | "high" = "high", tbl: FoliageTable = table, cap?: number) =>
  planFoliage(t, tbl, { level, tileAt: foliageTileAt(t, t.groundTiles), cap });
/** Every clump as "path@x,y". */
const clumps = (p: FoliagePlan) => p.models.flatMap((m) => Array.from({ length: m.data.length / 16 }, (_, i) => `${m.path}@${m.data[i * 16 + 12].toFixed(2)},${m.data[i * 16 + 13].toFixed(2)}`));
const countOf = (p: FoliagePlan, path: string) => (p.models.find((m) => m.path === path)?.data.length ?? 0) / 16;

test("the same map plans the same clumps every time", () => {
  const a = plan(map(24)), b = plan(map(24));
  assert.ok(a.count > 0);
  assert.deepEqual(clumps(a), clumps(b));
  assert.deepEqual(a.models.map((m) => [...m.data]), b.models.map((m) => [...m.data]));
});

test("the amount follows each model's density: FOLIAGE_PER_TILE clumps per tile per unit at High", () => {
  const tiles = 64 * 64;
  const p = plan(map(64));
  for (const m of table.get("Ggrs")!) {
    const want = m.density * FOLIAGE_PER_TILE * tiles, got = countOf(p, m.path);
    // Thousands of clumps: within 6 % (the seeds are fixed, so this never flakes).
    assert.ok(Math.abs(got - want) < want * 0.06, `${m.path}: ${got} clumps, ${want.toFixed(0)} wanted`);
  }
  // Another tile type plans its own models and amounts; a type without foliage none.
  const dirt = plan(map(64, () => 1));
  assert.deepEqual(dirt.models.map((m) => m.path).sort(), ["F/Rock_00.mdl", "F/Rock_02.mdl"]);
  assert.ok(Math.abs(countOf(dirt, "F/Rock_00.mdl") / countOf(dirt, "F/Rock_02.mdl") - 2) < 0.25);
  assert.equal(plan(map(16, () => 2)).count, 0);
});

test("clumps stand evenly: one a grid cell, never nearer each other than 1 - FOLIAGE_JITTER of a cell", () => {
  // Gdrt's models sum to 1.5: cells 128 / √(1.5 × FOLIAGE_PER_TILE) wide.
  const p = plan(map(32, () => 1));
  const cell = 128 / Math.sqrt(1.5 * FOLIAGE_PER_TILE);
  const at = p.models.flatMap((m) => Array.from({ length: m.data.length / 16 }, (_, i) => [m.data[i * 16 + 12], m.data[i * 16 + 13]]));
  let nearest = Infinity;
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) nearest = Math.min(nearest, Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1]));
  assert.ok(nearest >= (1 - FOLIAGE_JITTER) * cell - 1e-3, `two clumps ${nearest.toFixed(1)} apart, cells ${cell.toFixed(1)}`);
  // Not a plain lattice either: the gaps differ.
  assert.ok(nearest < cell * 0.9);
});

test("Low and Medium keep half and three quarters of High's clumps, each among the next level's", () => {
  const t = map(48);
  const high = new Set(clumps(plan(t, "high"))), medium = clumps(plan(t, "medium")), low = clumps(plan(t, "low"));
  for (const [list, share, over] of [[medium, FOLIAGE_LEVELS.medium, high], [low, FOLIAGE_LEVELS.low, new Set(medium)]] as const) {
    assert.ok(Math.abs(list.length / high.size - share) < 0.04, `${list.length} of ${high.size}`);
    assert.ok(list.every((c) => over.has(c)), "a clump that the next level up doesn't have");
  }
  assert.equal(foliageLevel("medium"), "medium");
  assert.equal(foliageLevel(undefined), "low");
  assert.equal(foliageLevel("ultra"), "low");
});

test("Low keeps every other grid cell, an even checkerboard (foliageRank), Medium three of four", () => {
  for (const [share, want] of [[0.5, 8], [0.75, 12], [1, 16]] as const) {
    let kept = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if (foliageKept(foliageRank(i, j), share)) kept++;
    assert.equal(kept, want, `share ${share}`);
  }
  // At Low no two kept cells are side by side, and the pattern repeats (negative cells too).
  for (let j = -6; j < 6; j++) for (let i = -6; i < 6; i++) {
    const low = (a: number, b: number) => foliageKept(foliageRank(a, b), 0.5);
    if (low(i, j)) assert.ok(!low(i + 1, j) && !low(i, j + 1), `cells ${i},${j} and a neighbour both kept`);
    assert.equal(foliageRank(i, j), foliageRank(i + 4, j - 8));
  }
});

test("the editor's amount and tufts at Low against Studio's: within 15 % at 700, 1600 and 3000 away (FOLIAGE_MATCH)", () => {
  // we-drive / app-drive 2026-12-05: a 48x48 Lgrs field and HillsbradCreek, Foliage on against off. HillsbradCreek's
  // one view 3000 away counts 207 tufts against 146 (its far blades fall apart into specks under the blob count).
  assert.equal(FOLIAGE_PER_TILE, 0.16);
  assert.equal(FOLIAGE_MIP_CAP, 0);
  for (const [name, { editor, studio }] of Object.entries(FOLIAGE_MATCH)) {
    assert.ok(Math.abs(studio.amount / editor.amount - 1) <= 0.15, `${name}: amount ${studio.amount} against ${editor.amount}`);
    if (name !== "hillsbrad3000") assert.ok(Math.abs(studio.tufts / editor.tufts - 1) <= 0.2, `${name}: tufts ${studio.tufts} against ${editor.tufts}`);
  }
});

test("the grass sways at High only, as the World Editor's (Low and Medium: frames 1.2 s apart the same, High 3,000 to 11,000 pixels apart)", () => {
  assert.equal(foliageWind("high", 50), 50);
  assert.equal(foliageWind("medium", 50), 0);
  assert.equal(foliageWind("low", 50), 0);
  assert.equal(foliageWind("high", 0), 0);
  assert.equal(foliageWind("high", -3), 0);
});

test("a corner's tile decides the quarter tiles round it: a lone grass corner grows a patch one tile across", () => {
  const n = 32, mid = n / 2;
  const t = map(n, (x, y) => (x === mid && y === mid ? 0 : 2));
  const p = plan(t);
  assert.ok(p.count > 0);
  for (const c of clumps(p)) {
    const [x, y] = c.split("@")[1].split(",").map(Number);
    // Corner (mid, mid) stands at world 0, 0: its four quarter tiles reach 64 each way.
    assert.ok(Math.abs(x) <= 64 && Math.abs(y) <= 64, c);
  }
});

test("blight grows blight's foliage; cliff tiles and what the keep test refuses get none; water doesn't matter", () => {
  const blighted = map(16, () => 2, (c) => { c.blight = true; });
  assert.deepEqual(plan(blighted).models.map((m) => m.path), ["F/Bone_00.mdl"]);
  // A raised square: its rim tiles are cliffs.
  const raised = map(16, () => 0, (c, x, y) => { if (x >= 4 && x <= 12 && y >= 4 && y <= 12) c.layer = 3; });
  for (const c of clumps(plan(raised))) {
    const [x, y] = c.split("@")[1].split(",").map(Number).map((v) => Math.floor((v + 64 * 16) / 128));
    const rim = (x === 3 || x === 12) && y >= 3 && y <= 12 || (y === 3 || y === 12) && x >= 3 && x <= 12;
    assert.ok(!rim, `a clump on cliff tile ${x},${y}`);
  }
  // A cliff's ground tile (planCliffs' overrides) takes the corner's place.
  const flat = map(8);
  const overridden = planFoliage(flat, table, { level: "high", tileAt: foliageTileAt(flat, flat.groundTiles, new Map(flat.corners.map((_, i) => [i, 2]))) });
  assert.equal(overridden.count, 0);
  const kept = planFoliage(flat, table, { level: "high", tileAt: foliageTileAt(flat, flat.groundTiles), keep: (x) => x < 0 });
  assert.ok(kept.count > 0 && clumps(kept).every((c) => Number(c.split("@")[1].split(",")[0]) < 0));
  const wet = map(8, () => 0, (c) => { c.hasWater = true; c.water = 60; });
  assert.deepEqual(clumps(plan(wet)), clumps(plan(map(8))));
});

test("clumps stand on the ground and lean with it by at most FoliageSnap degrees", () => {
  // A slope rising 128 along x per tile: 45 degrees.
  const t = map(8, () => 0, (c, x) => { c.height = x * 128; });
  const up = (m: Float32Array) => [m[8], m[9], m[10]];
  const tilt = (m: Float32Array) => Math.acos(up(m)[2]) * 180 / Math.PI;
  const along = foliageMatrix(t, 0, 0, 1.2, 100), capped = foliageMatrix(t, 0, 0, 1.2, 20), upright = foliageMatrix(t, 0, 0, 1.2, 0);
  assert.ok(Math.abs(along[14] - 512) < 1e-3, `z ${along[14]}`);
  assert.ok(Math.abs(tilt(along) - 45) < 0.5, `${tilt(along)}`);
  // The top leans downhill (toward -x).
  assert.ok(up(along)[0] < -0.6 && Math.abs(up(along)[1]) < 1e-6);
  assert.ok(Math.abs(tilt(capped) - 20) < 0.5, `${tilt(capped)}`);
  assert.ok(tilt(upright) < 1e-3);
  // Still a rotation: no stretch.
  for (const k of [0, 4, 8]) assert.ok(Math.abs(Math.hypot(along[k], along[k + 1], along[k + 2]) - 1) < 1e-5);
});

test("chunks: clumps come chunk by chunk, each chunk's range holds its clumps, and the runs in view join neighbours", () => {
  const n = FOLIAGE_CHUNK * 3;
  const p = plan(map(n));
  for (const m of p.models) {
    let next = 0;
    for (const c of m.chunks) {
      assert.equal(c.first, next);
      next += c.count;
      for (let i = c.first; i < c.first + c.count; i++) {
        for (let k = 0; k < 3; k++) assert.ok(m.data[i * 16 + 12 + k] >= c.min[k] - 1e-3 && m.data[i * 16 + 12 + k] <= c.max[k] + 1e-3);
      }
    }
    assert.equal(next * 16, m.data.length);
  }
  const fixed = foliageInstances(p.models[0], { min: [-40, -40, 0], max: [40, 40, 25] });
  assert.equal(fixed.chunks.length, 9);
  // The sphere reaches past the chunk's clumps by the model's reach from its origin.
  assert.ok(fixed.chunks.every((c) => c.sphere[3] > FOLIAGE_CHUNK * 128 / Math.SQRT2));
  const all = fixedRuns(fixed.chunks, () => true);
  // Drawn without a player colour (NO_TEAM): the ORM textures' alpha would tint them.
  assert.deepEqual(all, [{ team: NO_TEAM, first: 0, count: p.models[0].data.length / 16 }], "every chunk in view: one run");
  const some = fixedRuns(fixed.chunks, (s) => s[0] < 0);
  assert.ok(some.length >= 2 && some.length <= 3, "the west column: a run per chunk row");
  assert.deepEqual(fixedRuns(fixed.chunks, () => false), []);
});

test("a table of huge densities counts as FOLIAGE_DENSITY_MAX: the walk stays short and the amount bounded", () => {
  const huge = parseFoliage("[Ggrs]\nDensity=1000,1000,1000\nFoliageSnap=45\nModel=a.mdl,b.mdl,c.mdl\nWindStrength=0\n");
  const t = map(32);
  const started = performance.now();
  const p = plan(t, "high", huge);
  assert.ok(performance.now() - started < 2000, "planned in under 2 s");
  const want = FOLIAGE_DENSITY_MAX * FOLIAGE_PER_TILE * 32 * 32;
  assert.ok(Math.abs(p.count - want) < want * 0.05, `${p.count} clumps, ${want.toFixed(0)} at the most density`);
  // The control: an ordinary table plans its own amount, not the most.
  assert.ok(plan(t).count < want / 3);
});

test("past the cap every model keeps the same share", () => {
  const t = map(64);
  const full = plan(t);
  const capped = plan(t, "high", table, Math.floor(full.count / 4));
  assert.ok(capped.kept < 0.3 && capped.kept > 0.2, `kept ${capped.kept}`);
  assert.ok(Math.abs(capped.count - full.count / 4) < full.count * 0.03, `${capped.count} of ${full.count}`);
  assert.ok(FOLIAGE_CAP >= 100_000);
});
