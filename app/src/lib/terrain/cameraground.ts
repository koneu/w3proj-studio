// The ground a camera stands over: the height a camera's target (the terrain view's, a camera object's with its Z
// offset) is counted from. Not the ground itself (heightAt) but the ground smoothed over a few tiles round it.

import { heightAt, rampLift, type Terrain } from "./w3e";

/** How far the smoothing reaches: the bell's width (one standard deviation), in tiles. */
export const CAMERA_GROUND_SIGMA = 3.5;
/** The corners counted on each side of one (three standard deviations; the rest weighs less than 0.3 %). */
const REACH = Math.ceil(3 * CAMERA_GROUND_SIGMA);
/** One axis' weights, from -REACH to REACH, summing to 1. */
const WEIGHTS = (() => {
  const w = Array.from({ length: 2 * REACH + 1 }, (_, i) => Math.exp(-((i - REACH) ** 2) / (2 * CAMERA_GROUND_SIGMA ** 2)));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / sum);
})();

/**
 * The height a camera's target stands on at a world position: every corner's height (layers and ramps counted, as
 * heightAt) smoothed by a bell of CAMERA_GROUND_SIGMA tiles, then bilinear between the corners; past the map's edge
 * the edge corners count. Flat ground gives its height; a hill's top comes out lower and its foot higher.
 *
 * The World Editor's (and the game's) camera target with Z offset 0 doesn't sit on the ground on hills (we-drive
 * 2026-11-26, SD, (2)AutumnLeaves_S2, camera objects of Z offset 0, distance 1500, angle of attack 304, View Selected
 * Camera, Create Free Camera): at 1792, 2048, where the ground is 286.5, the free camera's Pos Absolute Z 1493.49 puts
 * the target at 249.9; at 0, 0 (ground 56.5) the view stood 33 units lower than on the ground, at 23.5. Of the
 * kernels tried (boxes and discs of every width, coarser grids, a shift along the view) only a bell fits both, with
 * one width: 249.8 and 23.0 (repeated 3x3 or 5x5 blurs of the same width give the same within half a unit).
 */
export function cameraGroundAt(t: Terrain, wx: number, wy: number): number {
  if (!t.width || !t.height || t.corners.length < t.width * t.height) return 0;
  const fx = Math.min(Math.max((wx - t.offsetX) / 128, 0), t.width - 1);
  const fy = Math.min(Math.max((wy - t.offsetY) / 128, 0), t.height - 1);
  if (!Number.isFinite(fx) || !Number.isFinite(fy)) return 0;
  const x = Math.floor(fx), y = Math.floor(fy);
  const u = fx - x, v = fy - y;
  // The corners' heights in the window the four smoothed corners need (REACH round each), edges held.
  const side = 2 * REACH + 2;
  const h = new Float64Array(side * side);
  for (let j = 0; j < side; j++) {
    const cy = Math.min(t.height - 1, Math.max(0, y - REACH + j));
    for (let i = 0; i < side; i++) {
      const cx = Math.min(t.width - 1, Math.max(0, x - REACH + i));
      h[j * side + i] = t.corners[cy * t.width + cx].height + rampLift(t, cx, cy);
    }
  }
  const smoothed = (di: number, dj: number) => {
    let s = 0;
    for (let j = 0; j <= 2 * REACH; j++) {
      let row = 0;
      for (let i = 0; i <= 2 * REACH; i++) row += WEIGHTS[i] * h[(j + dj) * side + i + di];
      s += WEIGHTS[j] * row;
    }
    return s;
  };
  return (smoothed(0, 0) * (1 - u) + smoothed(1, 0) * u) * (1 - v) + (smoothed(0, 1) * (1 - u) + smoothed(1, 1) * u) * v;
}

/**
 * The height a camera object's marker (cameras.ts cameraMarkers, markerHandles) stands its target on: the ground itself
 * (heightAt), not the smoothed ground the camera's view counts from. On a hill 384 high (a bell 4 corners wide, where
 * cameraGroundAt gives 218 on its top) the World Editor drew the marker of a camera on the top 70 to 80 pixels higher
 * against Studio's than one on flat ground, seen alike from behind at 2600 and 1200 (we-drive 2026-12-03, HD), which
 * the ground's 166 more fit; on flat ground the two are the same.
 */
export function markerGroundAt(t: Terrain, wx: number, wy: number): number {
  return heightAt(t, wx, wy);
}
