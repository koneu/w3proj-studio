// What a running PopcornFX effect asks of the world it is in: `scene.intersect`, the game's collision of a particle's
// move with the ground (rain splashes, debris that lands, …). Studio's world is the terrain's height field, so a
// ray is marched over it instead of cast at meshes: a few height lookups a particle, fast enough for hundreds a frame.
// Everything here is in game units (sim.ts turns the effect's units into them).

import { heightAt, waterSurfaceAt, type Terrain } from "../../terrain/w3e";

/** The world an effect runs in. `surfaceAt`: the height of what particles land on at a place: the ground, or water
 *  above it; not finite where there is nothing. */
export interface PopcornScene { surfaceAt(x: number, y: number): number }

/** A map's terrain as the scene: the ground, or the water where it is drawn above the ground. `terrain` is asked at
 *  each lookup (the view's terrain is replaced as the map is edited); without one there is nothing to hit. */
export function terrainScene(terrain: () => Terrain | null): PopcornScene {
  return {
    surfaceAt(x, y) {
      const t = terrain();
      if (!t || !t.corners.length || !Number.isFinite(x) || !Number.isFinite(y)) return NaN;
      const ground = heightAt(t, x, y), water = waterSurfaceAt(t, x, y);
      return water !== null && water > ground ? water : ground;
    },
  };
}

/** No hit: the normal is 0 and the distance endless (the scripts test the distance with "is finite"). */
export const NO_HIT: readonly number[] = [0, 0, 0, Infinity];

/** Horizontal step of the march: a quarter of a terrain cell, inside which the ground is close to flat. */
const STEP = 32;
/** Most samples of one ray (a long ray is rare: particles move a few units a frame); a longer one takes longer steps. */
const MOST_STEPS = 64;
/** Bisections of the step in which the ray goes under: to about a 250th of the step. */
const REFINE = 8;
/** Half the distance over which the surface's normal is taken. */
const SLOPE = 8;

/** Where the ray from `start` along `dir` (normalized here) first goes under the scene's surface within `length`:
 *  (normal x, y, z, distance), or NO_HIT. A ray that starts under the surface hits nothing (the surface is one-sided,
 *  as a mesh's triangles are), so a particle that is below stays free instead of hitting at every step. */
export function intersectScene(scene: PopcornScene, start: readonly number[], dir: readonly number[], length: number): number[] {
  const [sx, sy, sz] = start;
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(dl > 1e-12) || !(length > 0) || !Number.isFinite(length) || !Number.isFinite(sx + sy + sz)) return [...NO_HIT];
  const dx = dir[0] / dl, dy = dir[1] / dl, dz = dir[2] / dl;
  // Height above the surface at distance t along the ray; NaN where there is no surface.
  const above = (t: number) => sz + dz * t - scene.surfaceAt(sx + dx * t, sy + dy * t);
  if (!(above(0) > 0)) return [...NO_HIT];
  const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil((length * Math.hypot(dx, dy)) / STEP)));
  let t0 = 0;
  for (let i = 1; i <= steps; i++) {
    const t1 = (length * i) / steps, now = above(t1);
    if (now <= 0) {
      // Under between t0 and t1: halve the span, keeping one end above and the other under.
      let lo = t0, hi = t1;
      for (let k = 0; k < REFINE; k++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) lo = mid; else hi = mid;
      }
      // Between the two ends by their heights (exact on a flat stretch).
      const a = above(lo), b = above(hi), t = a > 0 && b <= 0 ? lo + ((hi - lo) * a) / (a - b) : hi;
      const hx = sx + dx * t, hy = sy + dy * t;
      const gx = (scene.surfaceAt(hx + SLOPE, hy) - scene.surfaceAt(hx - SLOPE, hy)) / (2 * SLOPE);
      const gy = (scene.surfaceAt(hx, hy + SLOPE) - scene.surfaceAt(hx, hy - SLOPE)) / (2 * SLOPE);
      const nx = Number.isFinite(gx) ? -gx : 0, ny = Number.isFinite(gy) ? -gy : 0, nl = Math.hypot(nx, ny, 1);
      return [nx / nl, ny / nl, 1 / nl, t];
    }
    // No surface there: the ray leaves the world without a hit.
    if (!(now > 0)) return [...NO_HIT];
    t0 = t1;
  }
  return [...NO_HIT];
}
