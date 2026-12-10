// A terrace made from height (make_terrace): the ground in a shape goes to one height, with a slope round it that runs
// back to the ground as it was, and ramps where given paths cross that slope. No cliff level changes: the slope is
// ground, walkable in the game however steep (slope.ts WALKABLE_NOTE).

import { distanceToLine } from "./area";
import { cornersNear, type Point, type ToolShape } from "./shapes";
import { groundHeight, type Terrain } from "./w3e";

export type TerraceProfile = "linear" | "smooth";
export interface TerraceRamp { points: Point[]; width: number }
export interface TerraceOptions {
  /** The top's ground height (world units, on the corner's own cliff level, as sculpt_terrain flatten's amount). */
  height: number;
  /** How far out from the shape's edge the slope runs, world units. */
  slopeWidth: number;
  profile: TerraceProfile;
  ramps: readonly TerraceRamp[];
  /** How far out a ramp runs, world units: longer than slopeWidth, so gentler. */
  rampLength: number;
}
export interface TerracePlan {
  /** Every corner that gets a new ground height, with it. */
  heights: Map<number, number>;
  /** The corners of the flat top (in the shape), of the slope round it (ramps left out), and of the ramps' floors. */
  top: number[];
  slope: number[];
  ramp: number[];
  /** How many of the ramps cross the slope (have floor corners on it). */
  rampsCut: number;
}

/** The share of the way back to the old ground at `k` (0 at the top's edge, 1 at the slope's foot). */
export function profileAt(profile: TerraceProfile, k: number): number {
  const c = Math.min(1, Math.max(0, k));
  return profile === "smooth" ? c * c * (3 - 2 * c) : c;
}

/** Works out a terrace on `t` without changing it. A corner `d` world units outside the shape lies on the slope while
 *  d is below the slope's run: slopeWidth, or on a ramp's floor (within half its width of its line) rampLength, with a
 *  linear profile; beside a floor the run goes from rampLength back to slopeWidth over slopeWidth, so the ramp's sides
 *  are as steep as the slope. Its new height is the top's plus the profile's share of the way to its own. Corners on the
 *  map's unplayable boundary stay. */
export function planTerrace(t: Terrain, s: ToolShape, o: TerraceOptions): TerracePlan {
  const W = o.slopeWidth, L = Math.max(o.rampLength, W);
  const plan: TerracePlan = { heights: new Map(), top: [], slope: [], ramp: [], rampsCut: 0 };
  const cut = new Set<number>();
  for (const { i, d } of cornersNear(t, s, o.ramps.length ? L : W)) {
    const c = t.corners[i];
    if (c.boundary) continue;
    if (d === 0) {
      plan.heights.set(i, o.height);
      plan.top.push(i);
      continue;
    }
    const x = t.offsetX + (i % t.width) * 128, y = t.offsetY + Math.floor(i / t.width) * 128;
    // How far outside the nearest ramp's floor the corner is (≤ 0 on it), and which ramp that is.
    let q = Infinity, nearest = -1;
    for (const [k, r] of o.ramps.entries()) {
      const off = distanceToLine(x, y, r.points) - r.width / 2;
      if (off < q) { q = off; nearest = k; }
    }
    const onFloor = q <= 0;
    const run = onFloor ? L : q < W ? L + ((W - L) * q) / W : W;
    if (d >= run) continue;
    const share = profileAt(onFloor ? "linear" : o.profile, d / run);
    const g = groundHeight(c);
    plan.heights.set(i, o.height + (g - o.height) * share);
    if (onFloor) { plan.ramp.push(i); cut.add(nearest); } else plan.slope.push(i);
  }
  plan.rampsCut = cut.size;
  return plan;
}
