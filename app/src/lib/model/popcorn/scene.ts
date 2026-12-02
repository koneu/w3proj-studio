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
      const ground = heightAt(t, x, y), water = waterSurfaceAt(t, x, y, ground);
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
  const out = [0, 0, 0, 0];
  intersectInto(scene, start[0], start[1], start[2], dir[0], dir[1], dir[2], length, out);
  return out;
}

/** intersectScene without arrays: the result goes into `out` (four numbers). The rain asks this for each of its drops
 *  every frame. */
export function intersectInto(scene: PopcornScene, sx: number, sy: number, sz: number, ux: number, uy: number, uz: number, length: number, out: number[]): void {
  const dl = Math.hypot(ux, uy, uz);
  if (!(dl > 1e-12) || !(length > 0) || !Number.isFinite(length) || !Number.isFinite(sx + sy + sz)) return none(out);
  const dx = ux / dl, dy = uy / dl, dz = uz / dl;
  // Height above the surface at distance t along the ray; NaN where there is no surface.
  if (!(sz - scene.surfaceAt(sx, sy) > 0)) return none(out);
  const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil((length * Math.hypot(dx, dy)) / STEP)));
  let t0 = 0;
  for (let i = 1; i <= steps; i++) {
    const t1 = (length * i) / steps, now = sz + dz * t1 - scene.surfaceAt(sx + dx * t1, sy + dy * t1);
    if (now <= 0) {
      // Under between t0 and t1: halve the span, keeping one end above and the other under.
      let lo = t0, hi = t1;
      for (let k = 0; k < REFINE; k++) {
        const mid = (lo + hi) / 2;
        if (sz + dz * mid - scene.surfaceAt(sx + dx * mid, sy + dy * mid) > 0) lo = mid; else hi = mid;
      }
      // Between the two ends by their heights (exact on a flat stretch).
      const a = sz + dz * lo - scene.surfaceAt(sx + dx * lo, sy + dy * lo), b = sz + dz * hi - scene.surfaceAt(sx + dx * hi, sy + dy * hi);
      const t = a > 0 && b <= 0 ? lo + ((hi - lo) * a) / (a - b) : hi;
      const hx = sx + dx * t, hy = sy + dy * t;
      const gx = (scene.surfaceAt(hx + SLOPE, hy) - scene.surfaceAt(hx - SLOPE, hy)) / (2 * SLOPE);
      const gy = (scene.surfaceAt(hx, hy + SLOPE) - scene.surfaceAt(hx, hy - SLOPE)) / (2 * SLOPE);
      const nx = Number.isFinite(gx) ? -gx : 0, ny = Number.isFinite(gy) ? -gy : 0, nl = Math.hypot(nx, ny, 1);
      out[0] = nx / nl; out[1] = ny / nl; out[2] = 1 / nl; out[3] = t;
      return;
    }
    // No surface there: the ray leaves the world without a hit.
    if (!(now > 0)) return none(out);
    t0 = t1;
  }
  return none(out);
}

function none(out: number[]) { out[0] = 0; out[1] = 0; out[2] = 0; out[3] = Infinity; }
