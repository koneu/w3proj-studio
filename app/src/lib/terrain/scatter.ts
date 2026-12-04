// Scatter's loose pattern (the Object Placer's brush, builtin/terrain-objects): a jittered grid over a round brush.
// The random numbers come from a seed, so the same brush gives the same points again: the preview under the pointer
// keeps its shape while the pointer moves, and a click places what the preview showed.

/** A random source in [0, 1) that gives the same numbers for the same seed (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A new seed for `seeded`. */
export const newSeed = (): number => Math.floor(Math.random() * 0x100000000);

/** How far apart the loose pattern's objects stand: the footprint's longer side (32 a cell; none: 128), at least 64,
 *  and wider at a lower density (0.05 to 1: the share of the closest packing's objects per area). */
export function scatterSpacing(cells: { width: number; height: number } | null, density: number): number {
  const d = Math.min(1, Math.max(0.05, Number.isFinite(density) ? density : 1));
  return Math.max(64, cells ? Math.max(cells.width, cells.height) * 32 : 128) / Math.sqrt(d);
}

/** The loose pattern's points relative to the brush's centre, rows from the south: a grid `spacing` apart, each point
 *  moved by up to 0.3 of it either way, those within `radius` of the centre. `each` is called once for every grid
 *  point, kept or not, after its two numbers were taken from `random` (the caller's own random numbers per point go
 *  there: a point then keeps its numbers whichever points are left out); its result comes back with the point. */
export function scatterPoints<T>(radius: number, spacing: number, random: () => number, each: () => T): { dx: number; dy: number; extra: T }[] {
  const out: { dx: number; dy: number; extra: T }[] = [];
  if (!(spacing > 0) || !(radius >= 0)) return out;
  for (let gy = -radius; gy <= radius; gy += spacing) {
    for (let gx = -radius; gx <= radius; gx += spacing) {
      const dx = gx + (random() - 0.5) * spacing * 0.6, dy = gy + (random() - 0.5) * spacing * 0.6;
      const extra = each();
      if (Math.hypot(dx, dy) <= radius) out.push({ dx, dy, extra });
    }
  }
  return out;
}
