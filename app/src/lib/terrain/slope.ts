// How steep the ground is at a corner: the one definition the AI tools share (paint_slopes, make_terrace, the answers
// of sculpt_terrain, line_rim_blockers; the describing tools may read it too).
//
// The slope at a corner is the largest height difference to one of its eight neighbours, per tile of distance: a side
// neighbour is one tile (128 world units) away, a diagonal one sqrt(2) tiles. Heights are the ground's world heights
// (Corner.height). A neighbour on another cliff level is left out: that step is a cliff, not a slope. A corner with no
// neighbour on its own level has slope 0. The unit is world height units per tile: 128 is a rise of one cliff level
// over one tile, 64 half of it.

import type { Corner, Terrain } from "./w3e";

/** What a slope number means, for tool answers. */
export const SLOPE_UNIT = "world height units per tile (128 across); 128 is one cliff level per tile";

type Grid = Pick<Terrain, "width" | "height"> & { corners: readonly Pick<Corner, "height" | "layer">[] };

const NEIGHBOURS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [-1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/** The slope at corner (x, y), in SLOPE_UNIT. 0 outside the grid. */
export function cornerSlope(t: Grid, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x < t.width && y < t.height)) return 0;
  const c = t.corners[y * t.width + x];
  let most = 0;
  for (const [dx, dy, d] of NEIGHBOURS) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
    const n = t.corners[ny * t.width + nx];
    if (n.layer !== c.layer) continue;
    const s = Math.abs(n.height - c.height) / d;
    if (s > most) most = s;
  }
  return most;
}

/** cornerSlope for every corner, rows from the south (index y * width + x). */
export function slopeGrid(t: Grid): Float32Array {
  const out = new Float32Array(t.width * t.height);
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) out[y * t.width + x] = cornerSlope(t, x, y);
  return out;
}

/** The steepest slope at the corners given (indices) and their neighbours, which a change of those corners also
 *  makes steeper or gentler. 0 for none. */
export function steepestNear(t: Grid, corners: Iterable<number>): number {
  const seen = new Set<number>();
  let most = 0;
  for (const i of corners) {
    const x = i % t.width, y = Math.floor(i / t.width);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
      const k = ny * t.width + nx;
      if (seen.has(k)) continue;
      seen.add(k);
      most = Math.max(most, cornerSlope(t, nx, ny));
    }
  }
  return most;
}

/** From this slope on, a tool's answer says that slopes made from height stay walkable (WALKABLE_NOTE). */
export const STEEP_NOTE_SLOPE = 64;

/** What the game does with a slope made from height. Facts from lib/terrain/pathing.ts (what a save writes into
 *  war3map.wpm): a cell is blocked by a cliff (corners on different cliff levels, no ramp), water deeper than the
 *  tileset's limit, a tile type that can't be walked, and doodad and destructable footprints; never by height. */
export const WALKABLE_NOTE = "Slopes made from height never block ground units in the game, however steep: only cliffs, deep water, unwalkable tiles and objects do. To wall a slope, line it with line_rim_blockers or use set_cliff_level.";
