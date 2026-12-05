// The wind's sway of the ground foliage (Foliage.txt's WindStrength): a vertex shader displacement, driven by time, the
// strength, the vertex's height above the clump's base (roots stand, tips move) and a phase per clump and per blade (by
// where the vertex is: SWAY_BLADE) so the blades don't move in lockstep, not even within a clump. The same arithmetic is
// here in TypeScript (for the test) and as GLSL (SWAY_GLSL, built from the same constants), which the model shader
// includes. The World Editor sways the grass at High only (foliage.ts foliageWind).
//
// Measured against the World Editor (we-drive 2026-12-05, a 48x48 Lgrs field of make-foliage.mjs, no haze, fog or
// weather, High, the editor's angle-304 camera 1400 away; docs/testing/foliage.md "Wind"): two frames 1.2 to 16 s apart
// differ in 3,000 to 11,000 pixels (mean 7,500, the same past 1.2 s), single pixels at the blades' tips (4-neighbour
// share 0.00): the tips tremble by about a pixel (1 to 2 world units there) about where they stand, with no lean.
// Studio's sway before was 20 to 30 times that (31,940 pixels in 0.7 s, whole blades).

/** The wind's direction in the ground plane (radians). */
export const SWAY_DIRECTION = 0.6;
/** Sideways travel of a tip per unit of strength, at SWAY_REACH high (world units, each way about its rest). Fitted to
 *  the editor's frame pairs (see the top): at WindStrength 50 (Lgrs's first grass) a tip travels about 1.5 units. With
 *  the blades drawn from the full-size texture (foliage.ts FOLIAGE_MIP_CAP) and the clumps of FOLIAGE_PER_TILE 0.16,
 *  Studio's held frames change 6,538 to 9,780 pixels for 1.4 to 12 s (mean 8,471), 6,264 for 0.7 s; 0.06 gave 12,268
 *  to 18,902. */
export const SWAY_PER_STRENGTH = 0.03;
/** The height (world units) at which a blade bends its full share; lower parts bend by the square of their share. */
export const SWAY_REACH = 48;
/** Radians per second of the main wave and the second one riding it. */
export const SWAY_SPEED = [1.7, 3.1] as const;
/** How far the phase changes per world unit along x and y (a gust crossing the field), and the share of a clump's own
 *  random phase. */
export const SWAY_WAVE = [0.004, 0.003] as const;

/** How far the phase changes per world unit of a vertex's own position (x, y): blades a few units apart within one clump
 *  sway out of step, as the World Editor's do (its changed pixels are single pixels at the tips, scattered over all the
 *  grass, not whole clumps). */
export const SWAY_BLADE = [0.05, 0.037] as const;

/** A clump's own phase (radians) from where it stands: stable per clump, spread over the circle. */
export function swayPhase(x: number, y: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * Math.PI * 2 + x * SWAY_WAVE[0] + y * SWAY_WAVE[1];
}

/** How far a vertex `height` above its clump's base moves (world x, y) at `time` seconds, for the clump at (x, y), the
 *  vertex itself at (vx, vy) (the clump's place when not given). */
export function swayOffset(time: number, strength: number, height: number, x: number, y: number, vx = x, vy = y): [number, number] {
  if (!(strength > 0) || !(height > 0)) return [0, 0];
  const share = height / SWAY_REACH;
  const phase = swayPhase(x, y) + vx * SWAY_BLADE[0] + vy * SWAY_BLADE[1];
  // About the blade's rest, both ways: the editor's blades don't lean.
  const wave = (Math.sin(time * SWAY_SPEED[0] + phase) + 0.4 * Math.sin(time * SWAY_SPEED[1] + phase * 1.7)) / 1.4;
  const bend = strength * SWAY_PER_STRENGTH * share * Math.min(share, 1.5) * wave;
  return [Math.cos(SWAY_DIRECTION) * bend, Math.sin(SWAY_DIRECTION) * bend];
}

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** GLSL for the model shader: `vec2 swayOffset(float time, float strength, float height, vec2 at, vec2 vertex)`. */
export const SWAY_GLSL = `
vec2 swayOffset(float time, float strength, float height, vec2 at, vec2 vertex) {
  if (strength <= 0.0 || height <= 0.0) return vec2(0.0);
  float share = height / ${f(SWAY_REACH)};
  float s = sin(dot(at, vec2(12.9898, 78.233))) * 43758.5453;
  float phase = fract(s) * 6.2831853 + at.x * ${f(SWAY_WAVE[0])} + at.y * ${f(SWAY_WAVE[1])} + dot(vertex, vec2(${f(SWAY_BLADE[0])}, ${f(SWAY_BLADE[1])}));
  float wave = (sin(time * ${f(SWAY_SPEED[0])} + phase) + 0.4 * sin(time * ${f(SWAY_SPEED[1])} + phase * 1.7)) / 1.4;
  float bend = strength * ${f(SWAY_PER_STRENGTH)} * share * min(share, 1.5) * wave;
  return vec2(cos(${f(SWAY_DIRECTION)}), sin(${f(SWAY_DIRECTION)})) * bend;
}`;
