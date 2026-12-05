// The wind's sway of the ground foliage (Foliage.txt's WindStrength): a vertex shader displacement, driven by time, the
// strength, the vertex's height above the clump's base (roots stand, tips move) and a phase per clump and per blade (by
// where the vertex is: SWAY_BLADE) so the blades don't move in lockstep, not even within a clump. The same arithmetic is here in TypeScript (for the test) and as GLSL (SWAY_GLSL, built from
// the same constants), which the model shader includes. How far the editor's blades really bend is not measured: the
// constants are chosen to look like a breeze at WindStrength 25 (the game's grass).

/** The wind's direction in the ground plane (radians). */
export const SWAY_DIRECTION = 0.6;
/** Sideways travel of a tip per unit of strength and of height, at SWAY_REACH high. Doubled on 2026-12-05 towards the
 *  World Editor's frame pair (Turtle Rock, High, 0.7 s apart: 122,972 pixels changed by more than 30; Studio's 53,430
 *  with 0.006, 59,833 with this); the rest of the gap is the blades' contrast, not their travel. */
export const SWAY_PER_STRENGTH = 0.012;
/** The height (world units) at which a blade bends its full share; lower parts bend by the square of their share. */
export const SWAY_REACH = 48;
/** Radians per second of the main wave and the second one riding it. */
export const SWAY_SPEED = [1.7, 3.1] as const;
/** How far the phase changes per world unit along x and y (a gust crossing the field), and the share of a clump's own
 *  random phase. */
export const SWAY_WAVE = [0.004, 0.003] as const;

/** How far the phase changes per world unit of a vertex's own position (x, y): blades a few units apart within one clump
 *  sway out of step, as the World Editor's do (we-drive 2026-12-05, Turtle Rock at High, two pictures 0.7 s apart: the
 *  changed pixels a fine, blade-wide pattern over all the grass, where whole clumps moving as one changed in blobs). */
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
  // Mostly leaning with the wind, a gust now and then: the wave never goes far back against it.
  const wave = 0.55 + 0.45 * Math.sin(time * SWAY_SPEED[0] + phase) + 0.2 * Math.sin(time * SWAY_SPEED[1] + phase * 1.7);
  const bend = strength * SWAY_PER_STRENGTH * SWAY_REACH * share * Math.min(share, 1.5) * wave;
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
  float wave = 0.55 + 0.45 * sin(time * ${f(SWAY_SPEED[0])} + phase) + 0.2 * sin(time * ${f(SWAY_SPEED[1])} + phase * 1.7);
  float bend = strength * ${f(SWAY_PER_STRENGTH)} * ${f(SWAY_REACH)} * share * min(share, 1.5) * wave;
  return vec2(cos(${f(SWAY_DIRECTION)}), sin(${f(SWAY_DIRECTION)})) * bend;
}`;
