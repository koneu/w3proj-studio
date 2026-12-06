// CliffPlanner.plan, which plans the cliffs again only round the corners a stamp changed, against planCliffs over the
// whole map after random layer, ramp and cliff type stamps: on a made-up map full of ramps, and on a real map's terrain.

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { mainCheckout } from "../../lib/testhelpers/gamefiles";
import { mulberry32, skipOrFail } from "../../lib/testhelpers/testutil";
import { CliffPlanner, planCliffs, type CliffPlan, type CliffType } from "./cliffs";

/** What a plan draws, comparable with deepEqual: the requests in order (model, texture, tiles, where the instances
 *  stand), the ground overrides (in corner order: the Map's own order isn't part of the plan), the hidden and extra tiles. */
const drawn = (p: CliffPlan) => ({
  requests: p.requests.map((r) => ({ path: r.path, texture: r.replaceable[11], key: r.retextureKey, tiles: r.tiles, at: r.instances.map((i) => Array.from(i.world)) })),
  overrides: [...p.groundOverrides].sort((a, b) => a[0] - b[0]), hidden: p.hiddenTiles, extra: p.extraGround,
});

/** Cliff types for the map's cliff list: the second's ground tile not in the ground list and an upper tile nobody lists
 *  (the classic plan's extra ground tiles), its variations 2 and one ramp model missing (the fall-backs). */
function typesFor(t: Terrain): { types: Map<string, CliffType>; exists: (p: string) => boolean } {
  const types = new Map<string, CliffType>();
  t.cliffTiles.forEach((id, k) => types.set(id, {
    cliffID: id, cliffModelDir: k % 2 ? "CityCliffs" : "Cliffs", rampModelDir: "CliffTrans", texDir: "TerrainArt\\Test", texFile: id,
    groundTile: k === 1 ? "Xnew" : t.groundTiles[k % t.groundTiles.length], upperTile: k === 0 ? "Xtop" : "_",
  }));
  return { types, exists: (p) => !/2\.mdx$/.test(p) && !/AAHL0/.test(p) };
}

/** A stamp as the layer tools make it: a square of corners raised or lowered a level, given or cleared the ramp flag
 *  (in a row or a column, as the Ramp tool leaves them), given a cliff type or a cliff variation. */
function stamp(t: Terrain, rnd: () => number) {
  const W = t.width, H = t.height, size = 1 + Math.floor(rnd() * 5), x0 = Math.floor(rnd() * W), y0 = Math.floor(rnd() * H);
  const kind = Math.floor(rnd() * 6), level = Math.floor(rnd() * 3), row = rnd() < 0.5;
  for (let y = y0; y < Math.min(H, y0 + size); y++) for (let x = x0; x < Math.min(W, x0 + size); x++) {
    const c = t.corners[y * W + x];
    if (kind === 0) c.layer = Math.max(0, Math.min(15, c.layer + 1));
    else if (kind === 1) c.layer = Math.max(0, c.layer - 1);
    else if (kind === 2) c.layer = 2 + level;
    else if (kind === 3) c.ramp = row ? y === y0 : x === x0;
    else if (kind === 4) c.cliffTexture = rnd() < 0.3 ? 15 : Math.floor(rnd() * t.cliffTiles.length);
    else c.cliffVariation = Math.floor(rnd() * 4);
  }
}

/** Random stamps, each followed by plan(), compared with planCliffs over the whole map; the number of plans that kept
 *  some of the last plan's requests (the same objects). `narrow` sets the planner's reach (the control). */
function stamps(t: Terrain, rounds: number, seed: number, classic: boolean, narrow?: { reach: number }) {
  const { types, exists } = typesFor(t), rnd = mulberry32(seed), hidden = new Set([3, 4, 5, (t.width - 1) * 5 + 7]);
  const planner = new CliffPlanner(t, types, exists, classic);
  if (narrow) Object.assign(planner, narrow);
  let before = planner.full(hidden), kept = 0;
  for (let round = 0; round < rounds; round++) {
    stamp(t, rnd);
    const now = planner.plan(hidden);
    assert.deepEqual(drawn(now), drawn(planCliffs(t, types, exists, hidden, classic)), `${classic ? "classic" : "HD"}, stamp ${round}`);
    if (now.requests.some((r) => before.requests.includes(r))) kept++;
    before = now;
  }
  return kept;
}

/** A 60×50 map of three cliff types, terraced, with rows and columns of ramp flags across the terraces' edges. */
function rampyMap(): Terrain {
  const width = 61, height = 51, rnd = mulberry32(5);
  const corners = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    return {
      height: 0, water: 0, texture: 0, variation: 0, cliffVariation: Math.floor(rnd() * 3), cliffTexture: rnd() < 0.2 ? 15 : (x >> 4) % 3,
      layer: 2 + ((x >> 3) + (y >> 3)) % 3, ramp: (x % 8 === 0 && y % 3 !== 0) || (y % 8 === 7 && x % 5 === 1), blight: false, hasWater: false,
      boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    };
  });
  return { version: 12, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Ldrt", "Lgrs", "Lrok"], cliffTiles: ["CLdi", "CLgr", "CWsn"],
    width, height, offsetX: -30 * 128, offsetY: -25 * 128, trailer: new Uint8Array(0), corners };
}

for (const classic of [false, true]) {
  test(`plans again round random stamps what a whole plan makes, ${classic ? "classic" : "HD"} (a map full of ramps)`, () => {
    const t = rampyMap();
    assert.ok(planCliffs(t, typesFor(t).types, typesFor(t).exists).requests.some((r) => r.path.includes("CliffTrans")), "the map has ramp sides");
    const kept = stamps(t, 400, classic ? 21 : 22, classic);
    assert.ok(kept > 300, `most plans keep requests of the last one (${kept} of 400)`);
  });
}

test("control: a planner that plans again too near the stamp differs from a whole plan", () => {
  assert.throws(() => stamps(rampyMap(), 400, 22, false, { reach: 1 }), /stamp \d+/);
});

test("a cliff list or hidden tiles that changed plan the whole map; nothing changed gives the last plan back", () => {
  const t = rampyMap(), { types, exists } = typesFor(t), planner = new CliffPlanner(t, types, exists);
  const first = planner.plan();
  assert.equal(planner.plan(), first, "nothing changed");
  t.cliffTiles = ["CLgr", "CLdi", "CWsn"];
  assert.deepEqual(drawn(planner.plan()), drawn(planCliffs(t, types, exists)), "a new cliff list");
  const hidden = new Set([100, 101, 160]);
  assert.deepEqual(drawn(planner.plan(hidden)), drawn(planCliffs(t, types, exists, hidden)), "new hidden tiles");
  assert.equal(planner.fits(t, types, exists, false), true);
  assert.equal(planner.fits(t, new Map(types), exists, false), false, "other cliff types need a new planner");
});

/** The w3e of a map of smoketest_maps through the release CLI; null without either. */
function realW3e(name: string): Uint8Array | null {
  const where = mainCheckout();
  if (!where) return null;
  const exe = `w3proj${process.platform === "win32" ? ".exe" : ""}`;
  const bin = [process.env.W3PROJ_BIN, join(where.repo, "target", "release", exe), join(where.main, "target", "release", exe)].find((p) => p && existsSync(p));
  const map = join(process.env.W3PROJ_CORPUS ?? join(where.main, "smoketest_maps"), "blizzard", name);
  if (!bin || !existsSync(map)) return null;
  const r = spawnSync(bin, ["cat", map, "war3map.w3e"], { maxBuffer: 1 << 26 });
  return r.status === 0 ? new Uint8Array(r.stdout) : null;
}

test("plans again round random stamps what a whole plan makes, on (2)LastRefuge's terrain", (ctx) => {
  const w3e = realW3e("(2)LastRefuge_S2_v1.5.w3x");
  if (!w3e) return skipOrFail(ctx, "no real map or release CLI (smoketest_maps/blizzard, target/release/w3proj)");
  for (const classic of [false, true]) {
    const t = parseW3e(w3e);
    assert.ok(planCliffs(t, typesFor(t).types, typesFor(t).exists).requests.some((r) => r.path.includes("CliffTrans")), "the map has ramp sides");
    stamps(t, 150, classic ? 31 : 32, classic);
  }
});
