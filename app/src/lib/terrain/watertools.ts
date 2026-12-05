// Water without cliffs: the painter's Water tools (Spread Water, Fill Basin, Raise and Lower Water) and the AI tools
// that share their corner math.
//
// In war3map.w3e every corner has its own water flag and stored water level (the low 14 bits of its water word). The
// game and the World Editor draw water on a tile where a corner is flagged and the surface lies above the ground, and
// the pathing map goes by the depth (lib/terrain/pathing.ts: deeper than DEEP_WATER can't be walked), whatever the
// cliff levels are. So none of these tools touch a cliff level or a ground height: they set flags and levels only.
//
// The dry corners beside new water get its level word too, without the flag (shoreLevels): a shore tile's surface is
// drawn through its dry corners' own words (groundmesh.ts), so a dry corner left at the default word would pull the
// surface at the shore down to it. The World Editor's water brush does the same round its stamp (tools.ts applyLayer).

import { rampLift, setWaterLevel, waterLevelWanted, waterOffsetOf, WATER_LEVEL_MAX, WATER_LEVEL_MIN, type Terrain } from "./w3e";

/** A corner's stored water level (the water word's low 14 bits). */
export const levelOf = (t: Terrain, i: number): number => t.corners[i].rawWater & 0x3fff;

/** World height of the surface a stored level puts the water at, as this terrain reads its corners (waterOffsetOf). */
export const surfaceOf = (t: Terrain, level: number): number => (level - 0x2000) / 4 - waterOffsetOf(t);

/** World height of a corner's ground for water: with its cliff level and a ramp's lift (as dryIfAbove and the pathing
 *  map measure the depth). */
export function groundOf(t: Terrain, i: number): number {
  return t.corners[i].height + rampLift(t, i % t.width, Math.floor(i / t.width));
}

/** Whether a corner holds water: flagged, and the surface above its ground. */
export function isWater(t: Terrain, i: number): boolean {
  const c = t.corners[i];
  return c.hasWater && c.water > groundOf(t, i);
}

/** The stored level that puts the surface at world height `z`, or why it can't be stored (the 14 bits' range): a value
 *  past its field is refused, never cut off (TESTING.md "Refused values"). */
export function levelFor(t: Terrain, z: number): number | string {
  if (!Number.isFinite(z)) return "The water height must be a number.";
  const level = waterLevelWanted(z, waterOffsetOf(t));
  const lo = surfaceOf(t, WATER_LEVEL_MIN), hi = surfaceOf(t, WATER_LEVEL_MAX);
  if (level < WATER_LEVEL_MIN || level > WATER_LEVEL_MAX) return `A water surface at ${Math.round(z * 100) / 100} can't be stored: a map's water lies between ${lo} and ${hi} on this tileset.`;
  return level;
}

/** The level of the water nearest corner (x, y) (by distance; the corner itself first), or null when the map has none. */
export function nearestWaterLevel(t: Terrain, x: number, y: number): number | null {
  let best = Infinity, level: number | null = null;
  for (let j = 0; j < t.height; j++) for (let i = 0; i < t.width; i++) {
    const d = (i - x) ** 2 + (j - y) ** 2;
    if (d >= best) continue;
    const k = j * t.width + i;
    if (!isWater(t, k)) continue;
    best = d;
    level = levelOf(t, k);
  }
  return level;
}

/** Gives the dry corners beside (one of the 8 round) the corners `wet` the stored level `level`, without the flag, so
 *  the surface at the shore stays level. A dry corner beside other water of another level keeps its word. `touch`
 *  sees each corner before it changes; the changed corners. */
export function shoreLevels(t: Terrain, wet: readonly number[], level: number, touch: (i: number) => void): number[] {
  const W = t.width, H = t.height, out: number[] = [];
  const seen = new Set<number>();
  for (const i of wet) {
    const x = i % W, y = Math.floor(i / W);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy, n = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(n)) continue;
      seen.add(n);
      const c = t.corners[n];
      if (c.hasWater || levelOf(t, n) === level) continue;
      let other = false;
      for (let ey = -1; ey <= 1 && !other; ey++) for (let ex = -1; ex <= 1; ex++) {
        const mx = nx + ex, my = ny + ey;
        if (mx < 0 || my < 0 || mx >= W || my >= H) continue;
        const m = my * W + mx;
        if (t.corners[m].hasWater && levelOf(t, m) !== level) { other = true; break; }
      }
      if (other) continue;
      touch(n);
      setWaterLevel(c, level, waterOffsetOf(t));
      c.hasWater = false;
      out.push(n);
    }
  }
  return out;
}

/** Sets the water flag and level `level` on corner `i`; whether it changed. */
function wet(t: Terrain, i: number, level: number, touch: (i: number) => void): boolean {
  const c = t.corners[i];
  if (c.hasWater && levelOf(t, i) === level) return false;
  touch(i);
  setWaterLevel(c, level, waterOffsetOf(t));
  return true;
}

/** Spread Water over the corners `corners`: each takes the water flag and the level `level`; cliff levels and ground
 *  stay. A corner whose ground is at or above the surface stays as it is, unless `aboveGround` (then it is flagged with
 *  the surface under its ground, which draws nothing there). `dryAbove` (Raise and Lower Water over the brush): such a
 *  corner turns dry instead. Wet corners of another level take this one. The changed corners, the shore's included. */
export function spreadWater(t: Terrain, corners: Iterable<number>, level: number, touch: (i: number) => void, opts: { aboveGround?: boolean; dryAbove?: boolean } = {}): number[] {
  const z = surfaceOf(t, level), out: number[] = [], wetted: number[] = [];
  for (const i of corners) {
    if (groundOf(t, i) >= z && !opts.aboveGround) {
      const c = t.corners[i];
      if (opts.dryAbove && c.hasWater) {
        touch(i);
        c.hasWater = false;
        out.push(i);
      }
      continue;
    }
    if (wet(t, i, level, touch)) { out.push(i); wetted.push(i); }
  }
  return [...out, ...shoreLevels(t, wetted, level, touch)];
}

/** How many corners Fill Basin and Raise Water fill at most by default (about a 140 × 140 tile lake). */
export const FILL_LIMIT = 20000;

/** The corners water with its surface at world height `z` reaches from the corners `from`: those whose ground lies
 *  below it, joined side by side (not across a diagonal), up to the ground above the surface and the map's edge. More
 *  than `limit` corners: null (the surface leaks over the basin's rim). */
export function basin(t: Terrain, from: readonly number[], z: number, limit = FILL_LIMIT): number[] | null {
  const W = t.width, H = t.height;
  const seen = new Uint8Array(W * H), out: number[] = [];
  const queue: number[] = [];
  for (const i of from) if (i >= 0 && i < W * H && !seen[i] && groundOf(t, i) < z) { seen[i] = 1; queue.push(i); }
  while (queue.length) {
    const i = queue.pop()!;
    out.push(i);
    if (out.length > limit) return null;
    const x = i % W, y = Math.floor(i / W);
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = ny * W + nx;
      if (seen[n]) continue;
      seen[n] = 1;
      if (groundOf(t, n) < z) queue.push(n);
    }
  }
  return out.sort((a, b) => a - b);
}

/** The surface Fill Basin fills to from corner `i`: `surface` when given, else the water there (when it holds water),
 *  else its ground plus `depth`. */
export function fillSurface(t: Terrain, i: number, depth: number, surface?: number): number {
  if (surface !== undefined) return surface;
  return isWater(t, i) ? surfaceOf(t, levelOf(t, i)) : groundOf(t, i) + depth;
}

export type WaterResult = { changed: number[]; area: number[] } | { refused: string };

/** Fill Basin from corner `start` to the stored level `level`: every corner the basin reaches (basin) takes the flag
 *  and the level, the shore its level word. Refused (nothing changed) when it would fill more than `limit` corners, or
 *  when the ground at `start` is above the surface. */
export function fillBasin(t: Terrain, start: number, level: number, touch: (i: number) => void, limit = FILL_LIMIT): WaterResult {
  const z = surfaceOf(t, level);
  if (groundOf(t, start) >= z) return { refused: `The ground there (${round(groundOf(t, start))}) is not below the water surface (${round(z)}): nothing to fill.` };
  const area = basin(t, [start], z, limit);
  if (!area) return { refused: `Not filled: water at ${round(z)} would cover more than ${limit} corners from there (it runs over the basin's rim). Choose a lower surface, or a larger limit.` };
  const changed = spreadWater(t, area, level, touch);
  return { changed, area };
}

/** The body of water corner `i` belongs to: the corners holding water (isWater) at its level joined to it side by side;
 *  when `i` itself holds none, the body of the nearest such corner within `reach` corners. Empty: no water there.
 *  Flagged corners above their surface are no part of it: the World Editor's saves flag most of a map's corners (on
 *  SnowareBay 23,671 of 25,921 were flagged, 5,788 held water), and a body of those would dry them all. */
export function waterBody(t: Terrain, i: number, reach = 2): number[] {
  const W = t.width, H = t.height;
  let start = -1;
  const x0 = i % W, y0 = Math.floor(i / W);
  let best = Infinity;
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
    const x = x0 + dx, y = y0 + dy, d = dx * dx + dy * dy;
    if (x < 0 || y < 0 || x >= W || y >= H || d >= best || !isWater(t, y * W + x)) continue;
    best = d;
    start = y * W + x;
  }
  if (start < 0) return [];
  const level = levelOf(t, start);
  const seen = new Uint8Array(W * H), out: number[] = [], queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const k = queue.pop()!;
    out.push(k);
    const x = k % W, y = Math.floor(k / W);
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = ny * W + nx;
      if (seen[n]) continue;
      seen[n] = 1;
      if (levelOf(t, n) === level && isWater(t, n)) queue.push(n);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Raise or Lower Water on a body of water (waterBody): its level moves by `step` stored units (a quarter of a world
 *  unit each); the corners the new surface reaches from it (basin) take the flag, those of the body it no longer covers
 *  turn dry (keeping the new level word, for the shore). Refused (nothing changed) past the stored range or `limit`. */
export function shiftBody(t: Terrain, body: readonly number[], step: number, touch: (i: number) => void, limit = FILL_LIMIT): WaterResult {
  if (!body.length) return { refused: "There is no water there to raise or lower." };
  const level = levelOf(t, body[0]) + Math.round(step);
  if (level < WATER_LEVEL_MIN || level > WATER_LEVEL_MAX) return { refused: `Not changed: the water would go ${step > 0 ? "above the highest" : "below the lowest"} surface a map can store (${surfaceOf(t, step > 0 ? WATER_LEVEL_MAX : WATER_LEVEL_MIN)}).` };
  const z = surfaceOf(t, level);
  const area = basin(t, body, z, limit);
  if (!area) return { refused: `Not raised: water at ${round(z)} would cover more than ${limit} corners (it runs over the basin's rim).` };
  const kept = new Set(area), changed: number[] = [];
  for (const i of body) {
    if (kept.has(i)) continue;
    const c = t.corners[i];
    touch(i);
    setWaterLevel(c, level, waterOffsetOf(t));
    c.hasWater = false;
    changed.push(i);
  }
  changed.push(...spreadWater(t, area, level, touch));
  return { changed: [...new Set(changed)], area };
}

const round = (v: number) => Math.round(v * 100) / 100;
