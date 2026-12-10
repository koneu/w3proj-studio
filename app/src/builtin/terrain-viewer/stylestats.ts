// The ground of a region as numbers a map builder can copy: how steep it is, its terraces, which tile lies on steep
// and which on flat ground, the water. Pure functions over the terrain's corners (describe_style, stylereport.ts).

import { inArea, type Area } from "../../lib/terrain/area";
import { cornerSlope as sharedSlope } from "../../lib/terrain/slope";

/** The corner data these read: a Terrain's, or a hand-made table in a test. */
export interface StyleCorner { height: number; layer: number; texture: number; hasWater?: boolean; water?: number }
export interface StyleGrid { width: number; height: number; offsetX: number; offsetY: number; corners: readonly StyleCorner[] }

/** A pathing-cell-wide look: corners this far apart (a tile). */
const TILE = 128;
/** Steep corners: height difference to a neighbouring corner, per tile, from this on. A cliff level is 128; the ramps
 *  and hills a sculpted map has are 40 to 100. */
export const STEEP = [48, 96] as const;
/** A flat corner: under this to every neighbour. */
export const FLAT = 16;

export interface CornerSlope {
  /** The steepest step to a neighbour on the same cliff level, per tile (lib/terrain/slope.ts). */
  slope: number;
  /** A neighbour on another cliff level: a real cliff edge, not a slope of the ground. */
  cliff: boolean;
}

/** The slope at corner (x, y), as every tool counts it (lib/terrain/slope.ts: the steepest step to one of the eight
 *  neighbours on the same cliff level, per tile), so that a number read here can be given to paint_slopes or
 *  line_rim_blockers. `cliff`: a side neighbour is on another cliff level. */
export function cornerSlope(t: StyleGrid, x: number, y: number): CornerSlope {
  const here = t.corners[y * t.width + x];
  let cliff = false;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
    if (t.corners[ny * t.width + nx].layer !== here.layer) cliff = true;
  }
  return { slope: sharedSlope(t, x, y), cliff };
}

const median = (v: readonly number[]) => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

export interface TerraceLevel { height: number; percent: number }

/** The heights many corners sit at (terraces): peaks of a histogram in bins of 16 that hold at least `minShare` of the
 *  corners within ±24 of them, the higher of two peaks closer than 64 kept out. Fewer than two: none (a slope or a
 *  plain is no terrace). */
export function terraceLevels(heights: readonly number[], minShare = 0.06): TerraceLevel[] {
  if (!heights.length) return [];
  const BIN = 16;
  const lo = Math.floor(Math.min(...heights) / BIN), hi = Math.floor(Math.max(...heights) / BIN);
  const bins = new Array<number>(hi - lo + 1).fill(0);
  for (const h of heights) bins[Math.floor(h / BIN) - lo]++;
  const around = (i: number) => (bins[i - 1] ?? 0) + bins[i] + (bins[i + 1] ?? 0);
  const peaks: { i: number; n: number }[] = [];
  for (let i = 0; i < bins.length; i++) {
    const n = around(i);
    if (n < minShare * heights.length) continue;
    // A local maximum within three bins either side (ties go to the first).
    let top = true;
    for (let k = Math.max(0, i - 3); k <= Math.min(bins.length - 1, i + 3); k++) if (k !== i && (around(k) > n || (around(k) === n && k < i))) top = false;
    if (top) peaks.push({ i, n });
  }
  const kept = peaks.filter((p) => !peaks.some((q) => q !== p && Math.abs(q.i - p.i) * BIN < 64 && (q.n > p.n || (q.n === p.n && q.i < p.i))));
  if (kept.length < 2) return [];
  return kept.sort((a, b) => a.i - b.i).map((p) => ({ height: Math.round((p.i + lo + 0.5) * BIN), percent: pct(p.n, heights.length) }));
}

export interface SlopeStats {
  corners: number;
  /** Share (percent) of corners at least this steep, per tile: [48, 96]. */
  steep: { over: number; percent: number }[];
  /** Share of corners next to another cliff level. */
  cliffEdgePercent: number;
  /** The typical (median) height difference at the steep corners that are no cliff edge, and the cliff levels a cliff edge spans. */
  typicalSlopeStep: number | null;
  typicalCliffLevels: number | null;
  terraces: TerraceLevel[];
  /** In words: what the relief is made of. */
  relief: string;
  /** Per steep / flat corner: its tile slot (for tileOnSlopes). */
  allTiles: number[];
  steepTiles: number[];
  flatTiles: number[];
}

/** Slope statistics of the corners inside `area` (all when null). */
export function slopeStats(t: StyleGrid, area: Area | null): SlopeStats {
  const heights: number[] = [], allTiles: number[] = [], steepTiles: number[] = [], flatTiles: number[] = [], slopeSteps: number[] = [], cliffSteps: number[] = [];
  const over = STEEP.map(() => 0);
  let corners = 0, cliffEdges = 0;
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      if (area && !inArea(t.offsetX + x * TILE, t.offsetY + y * TILE, area)) continue;
      const c = t.corners[y * t.width + x], { slope, cliff } = cornerSlope(t, x, y);
      corners++;
      heights.push(c.height);
      allTiles.push(c.texture);
      STEEP.forEach((s, i) => { if (slope >= s) over[i]++; });
      if (cliff) {
        cliffEdges++;
        cliffSteps.push(maxLayerGap(t, x, y));
      } else if (slope >= STEEP[0]) slopeSteps.push(slope);
      if (slope >= STEEP[0]) steepTiles.push(c.texture);
      else if (slope < FLAT) flatTiles.push(c.texture);
    }
  }
  const terraces = terraceLevels(heights);
  const steepShare = pct(over[0], corners), cliffShare = pct(cliffEdges, corners), slopeCorners = slopeSteps.length;
  let relief: string;
  if (steepShare < 3 && cliffShare < 3) relief = "Mostly flat: under 3% of the corners are steep or on a cliff edge.";
  else if (cliffEdges > 2 * slopeCorners) relief = `Real cliffs make the relief: ${cliffShare}% of the corners lie on a cliff edge, ${pct(slopeCorners, corners)}% on steep slopes of the ground.`;
  else if (slopeCorners > 2 * cliffEdges) relief = `Height slopes make the relief, not cliffs: ${pct(slopeCorners, corners)}% of the corners are steep ground (${steepShare}% at ${STEEP[0]}+ per tile), ${cliffShare}% lie on a cliff edge.`;
  else relief = `Cliffs and steep slopes both: ${cliffShare}% of the corners on a cliff edge, ${pct(slopeCorners, corners)}% on steep slopes.`;
  return {
    corners, steep: STEEP.map((s, i) => ({ over: s, percent: pct(over[i], corners) })), cliffEdgePercent: cliffShare,
    typicalSlopeStep: slopeSteps.length ? Math.round(median(slopeSteps) / 8) * 8 : null,
    typicalCliffLevels: cliffSteps.length ? median(cliffSteps) : null,
    terraces, relief, allTiles, steepTiles, flatTiles,
  };
}

/** The biggest difference in cliff levels between a corner and its four neighbours. */
function maxLayerGap(t: StyleGrid, x: number, y: number): number {
  const here = t.corners[y * t.width + x];
  let gap = 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
    gap = Math.max(gap, Math.abs(t.corners[ny * t.width + nx].layer - here.layer));
  }
  return gap;
}

export interface TileUse { tile: string; percent: number }
export interface TileOnSlopes {
  /** Share of the region's corners per tile, most first. */
  tiles: TileUse[];
  /** Per tile: its share of the steep corners, and of the flat ones. */
  onSteep: TileUse[];
  onFlat: TileUse[];
  /** One sentence when a tile lies mostly on steep ground (and is rarer on flat); null otherwise. */
  finding: string | null;
}

/** Which tile lies on steep and which on flat ground. `names` turns a slot into its tile id; `slotsAll` are the
 *  tile slots of all corners of the region. The finding needs 12 or more steep corners, one tile with at least half of
 *  them and at least twice its share on flat ground (the "rock on the slopes" of a hand-made map). */
export function tileOnSlopes(slotsAll: readonly number[], steep: readonly number[], flat: readonly number[], names: (slot: number) => string): TileOnSlopes {
  const share = (slots: readonly number[]) => {
    const n = new Map<string, number>();
    for (const s of slots) n.set(names(s), (n.get(names(s)) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([tile, count]) => ({ tile, percent: pct(count, slots.length) }));
  };
  const tiles = share(slotsAll), onSteep = share(steep), onFlat = share(flat);
  let finding: string | null = null;
  const top = onSteep[0];
  if (top && steep.length >= 12 && top.percent >= 50) {
    const flatShare = onFlat.find((u) => u.tile === top.tile)?.percent ?? 0;
    if (top.percent >= 2 * flatShare) finding = `${top.tile} lies on the slopes: ${top.percent}% of the steep corners, but ${flatShare}% of the flat ground. The relief is steep ground painted with ${top.tile}.`;
  }
  return { tiles: tiles.slice(0, 8), onSteep: onSteep.slice(0, 4), onFlat: onFlat.slice(0, 4), finding };
}

export interface WaterFacts { percent: number; meanDepth: number; deepest: number; depth: "shallow" | "medium" | "deep" }

/** Water over the region: its share of the corners and how deep it is (surface above ground), null for none. */
export function waterFacts(t: StyleGrid, area: Area | null): WaterFacts | null {
  let corners = 0, wet = 0, sum = 0, deepest = 0;
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      if (area && !inArea(t.offsetX + x * TILE, t.offsetY + y * TILE, area)) continue;
      const c = t.corners[y * t.width + x];
      corners++;
      if (c.hasWater && (c.water ?? -Infinity) > c.height) {
        wet++;
        const d = (c.water as number) - c.height;
        sum += d;
        deepest = Math.max(deepest, d);
      }
    }
  }
  if (!wet) return null;
  const mean = sum / wet;
  return { percent: pct(wet, corners), meanDepth: Math.round(mean), deepest: Math.round(deepest), depth: mean < 60 ? "shallow" : mean < 160 ? "medium" : "deep" };
}
