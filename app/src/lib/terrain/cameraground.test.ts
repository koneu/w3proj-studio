import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cameraGroundAt, markerGroundAt } from "./cameraground";
import { heightAt, parseW3e, type Corner, type Terrain } from "./w3e";
import { mainCheckout } from "../testhelpers/gamefiles";
import { skipOrFail } from "../testhelpers/testutil";

/** A map of `size` corners a side round 0, 0, every corner at `height(x, y)` (corner indices) on layer 2. */
function ground(size: number, height: (x: number, y: number) => number): Terrain {
  const corners: Corner[] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) corners.push({ layer: 2, height: height(x, y), ramp: false } as Corner);
  const half = ((size - 1) / 2) * 128;
  return { width: size, height: size, offsetX: -half, offsetY: -half, corners } as Terrain;
}

test("cameraGroundAt: flat ground is its own height, a hill's top lower and its foot higher, as the editor's camera", () => {
  const flat = ground(33, () => 96);
  for (const [x, y] of [[0, 0], [500, -300], [-2048, 2048], [9000, 0]]) assert.ok(Math.abs(cameraGroundAt(flat, x, y) - 96) < 1e-9, `${x}, ${y}`);
  // A round hill of 200 with a bell's width of 4 tiles: the camera's ground is the hill smoothed by a bell of 3.5
  // tiles, so its top comes out at 200 * 4² / (4² + 3.5²) (two bells make one of the summed widths).
  const hill = ground(65, (x, y) => 200 * Math.exp(-((x - 32) ** 2 + (y - 32) ** 2) / (2 * 4 * 4)));
  assert.equal(heightAt(hill, 0, 0), 200);
  const top = cameraGroundAt(hill, 0, 0);
  assert.ok(Math.abs(top - (200 * 16) / (16 + 3.5 * 3.5)) < 1, `top ${top}`);
  // Twelve tiles out the ground is nearly down (2.2) and the camera still stands on the hill's foot (8.8).
  const foot = cameraGroundAt(hill, 12 * 128, 0);
  assert.ok(heightAt(hill, 12 * 128, 0) < 2.5 && foot > 8, `foot ${foot}`);
  // Between corners: bilinear between the smoothed corners, so it moves smoothly and stays between them.
  const a = cameraGroundAt(hill, 128, 0), b = cameraGroundAt(hill, 256, 0), mid = cameraGroundAt(hill, 192, 0);
  assert.ok(Math.abs(mid - (a + b) / 2) < 1e-9);
});

test("markerGroundAt: a camera object's marker stands on the ground itself, not on the camera's smoothed ground", () => {
  // The hill of the editor's pictures (we-drive 2026-12-03): 384 high, a bell 4 corners wide.
  const hill = ground(65, (x, y) => 384 * Math.exp(-((x - 32) ** 2 + (y - 32) ** 2) / (2 * 4 * 4)));
  assert.equal(markerGroundAt(hill, 0, 0), 384, "on the top");
  assert.ok(cameraGroundAt(hill, 0, 0) < 230, "control: the view's ground there is 166 lower");
  for (const [x, y] of [[300, -200], [64, 64], [1500, 900]]) assert.equal(markerGroundAt(hill, x, y), heightAt(hill, x, y));
  assert.equal(markerGroundAt(ground(9, () => 96), 100, 100), 96, "flat ground: the same either way");
});

test("cameraGroundAt: water doesn't lift the camera, over a 100 deep lake it stands on the bed as the editor's", () => {
  // we-drive (branch fix-cam-lit-water, 2026-12-03, make-water-lake.mjs, a round lake 6 corners wide round 1024, 256 on
  // ground 0): free cameras made from camera objects of Z offset 0 viewed in the lake (distance 350, 500, 800 and
  // 1500, angle of attack 304 and 330; at the middle, 3 and 6 corners out and outside) stood at Pos Absolute Z
  // distance × sin(angle) over 0 (0.00 to 0.04 off) at depth 20, 60 and 100, and the shore lies on the same pixels
  // in the editor's picture and Studio's (within 2 px).
  const lake = ground(65, () => 0);
  lake.corners.forEach((c, i) => {
    const x = i % 65, y = Math.floor(i / 65);
    if ((x - 40) ** 2 + (y - 34) ** 2 <= 36) { c.hasWater = true; c.water = 100; }
  });
  for (const [x, y] of [[1024, 256], [1100, 256], [1408, 256], [1792, 256], [-512, 256]]) assert.equal(cameraGroundAt(lake, x, y), 0, `${x}, ${y}`);
});

test("cameraGroundAt: a plateau counts its layer, at the map's edge the edge corners stand in, odd sizes hold", () => {
  // A level-3 plateau (128 up: a corner's height counts its layer) east of corner 20: half way between its edge's
  // corners the camera stands half way up.
  const plateau = ground(41, (x) => (x > 20 ? 128 : 0));
  plateau.corners.forEach((c) => { if (c.height) c.layer = 3; });
  assert.ok(Math.abs(cameraGroundAt(plateau, 64, 0) - 64) < 1e-6, "half way at the edge");
  assert.ok(cameraGroundAt(plateau, -64, 0) > 40 && heightAt(plateau, -64, 0) === 0, "a tile off it the camera still rises");
  assert.ok(Math.abs(cameraGroundAt(plateau, 2560, 0) - 128) < 1e-6, "up on it, far from the edge");
  // Past the edge: as at the edge.
  assert.equal(cameraGroundAt(plateau, 1e6, 0), cameraGroundAt(plateau, 2560, 0));
  assert.equal(cameraGroundAt(plateau, -1e6, -1e6), cameraGroundAt(plateau, -2560, -2560));
  // One corner, no corners, a number that isn't one: no throw, no NaN.
  assert.ok(Math.abs(cameraGroundAt(ground(1, () => 7), 50, 50) - 7) < 1e-9);
  assert.equal(cameraGroundAt({ width: 0, height: 0, offsetX: 0, offsetY: 0, corners: [] } as unknown as Terrain, 0, 0), 0);
  assert.equal(cameraGroundAt(plateau, Number.NaN, 0), 0);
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

test("cameraGroundAt on (2)AutumnLeaves_S2: the World Editor's camera height at both measured spots", (ctx) => {
  const w3e = realW3e("(2)AutumnLeaves_S2_v2.0.w3x");
  if (!w3e) return skipOrFail(ctx, "no real map or release CLI (smoketest_maps/blizzard, target/release/w3proj)");
  const t = parseW3e(w3e);
  // we-drive 2026-11-26 (cameraground.ts): camera objects of Z offset 0, distance 1500, angle of attack 304. The
  // editor's free camera from the view at 1792, 2048 stood at Pos Absolute Z 1493.49, its target 1500 sin 56° under it;
  // at 0, 0 the view stood 33 (rounded) under Studio's on the ground. Studio on the ground stood 37 and 33 too high.
  const rise = 1500 * Math.sin((56 * Math.PI) / 180);
  assert.ok(Math.abs(heightAt(t, 1792, 2048) - (1493.49 - rise) - 37) < 0.5, "the ground is where it was measured from");
  assert.ok(Math.abs(cameraGroundAt(t, 1792, 2048) + rise - 1493.49) < 0.5, `1792, 2048: ${cameraGroundAt(t, 1792, 2048)}`);
  assert.ok(Math.abs(cameraGroundAt(t, 0, 0) - (heightAt(t, 0, 0) - 33)) < 1, `0, 0: ${cameraGroundAt(t, 0, 0)}`);
});
