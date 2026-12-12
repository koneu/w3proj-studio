// What the terrain shape tools (make_terrace, paint_slopes, line_rim_blockers, and sculpt_terrain's answer) work out.
// No editor state in here: mcptools.ts passes the terrain, as for aitools.ts.

import { distanceToLine } from "../../lib/terrain/area";
import { mirrorSums } from "../../lib/terrain/mirrorcentre";
import { pointList, shapeCorners, twinShape, type Point, type ToolShape } from "../../lib/terrain/shapes";
import { slopeGrid, steepestNear, STEEP_NOTE_SLOPE, WALKABLE_NOTE } from "../../lib/terrain/slope";
import { planTerrace, type TerraceOptions, type TerraceRamp } from "../../lib/terrain/terrace";
import { groundFits, groundHeight, randomVariation, setGroundHeight, type Terrain } from "../../lib/terrain/w3e";
import { groundLimitText } from "./limits";

const TILE = 128;

/** A band along a line: a ramp of make_terrace, a way line_rim_blockers leaves open. */
export function bandsOf(list: unknown, name: string, fallbackWidth?: number): TerraceRamp[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`${name} must be a list of { points: [[x, y], …], width }.`);
  return list.map((b: unknown, k) => {
    const item = b as { points?: unknown; width?: unknown } | null;
    const points = pointList(item?.points, 2, `${name}[${k}].points`);
    const width = item?.width ?? fallbackWidth;
    if (typeof width !== "number" || !Number.isFinite(width) || !(width > 0)) throw new Error(`${name}[${k}] needs a width above 0, in world units.`);
    return { points, width };
  });
}

/** The ground heights of every corner, to tell what an edit moved (heightChange). */
export const groundHeights = (t: Terrain): Float64Array => Float64Array.from(t.corners, groundHeight);

/** How far the corners an edit changed moved: the most and the mean (of those that moved), world units, rounded to
 *  a hundredth; and the steepest slope at and next to them afterwards (slope.ts), with the note on walking when it is
 *  steep. */
export function heightReport(before: ArrayLike<number>, t: Terrain, touched: readonly number[]) {
  let max = 0, sum = 0, moved = 0;
  for (const i of touched) {
    const d = Math.abs(groundHeight(t.corners[i]) - before[i]);
    if (d === 0) continue;
    moved++;
    sum += d;
    max = Math.max(max, d);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  const maxSlope = round(steepestNear(t, touched));
  return {
    heightChange: { cornersMoved: moved, max: round(max), mean: moved ? round(sum / moved) : 0 },
    maxSlope,
    ...(maxSlope >= STEEP_NOTE_SLOPE ? { walkable: WALKABLE_NOTE } : {}),
  };
}

function refuseGroundPast(heights: Iterable<number>) {
  let past = 0;
  for (const g of heights) if (!groundFits(g)) past++;
  if (past) throw new Error(groundLimitText(past));
}

/** Paints corners with a ground slot (a random variation each, as the brush): those that had another. */
function paint(t: Terrain, corners: Iterable<number>, slot: number, random: () => number): number[] {
  const changed: number[] = [];
  for (const i of corners) {
    const c = t.corners[i];
    if (c.texture === slot) continue;
    c.texture = slot;
    c.variation = randomVariation(random);
    changed.push(i);
  }
  return changed;
}

export interface TerraceCounts { cornersRaised: number; cornersLowered: number; topCorners: number; slopeCorners: number; slopeCornersPainted: number; topCornersPainted: number; rampCorners: number; rampsCut: number; rampsAsked: number }

/** make_terrace on `t`: the plan (lib/terrain/terrace.ts) made, its slope painted `slopeSlot` and its top `topSlot`
 *  (ground slots, groundSlot; undefined: unpainted), the ramps' floors left unpainted. Refused whole when a height
 *  would go past what the file holds. The changed corners, and `counts` added up (a mirrored call runs twice). */
export function makeTerrace(t: Terrain, s: ToolShape, o: TerraceOptions, slots: { slope?: () => number; top?: () => number }, random: () => number, counts: TerraceCounts): number[] {
  const plan = planTerrace(t, s, o);
  if (!plan.top.length && !plan.slope.length) throw new Error("That shape has no ground in the map.");
  refuseGroundPast(plan.heights.values());
  const changed = new Set<number>();
  for (const [i, g] of plan.heights) {
    const c = t.corners[i], was = c.rawHeight, before = groundHeight(c);
    setGroundHeight(c, g);
    if (c.rawHeight === was) continue;
    changed.add(i);
    if (groundHeight(c) > before) counts.cornersRaised++; else counts.cornersLowered++;
  }
  if (slots.slope) for (const i of paint(t, plan.slope, slots.slope(), random)) { changed.add(i); counts.slopeCornersPainted++; }
  if (slots.top) for (const i of paint(t, plan.top, slots.top(), random)) { changed.add(i); counts.topCornersPainted++; }
  counts.topCorners += plan.top.length;
  counts.slopeCorners += plan.slope.length;
  counts.rampCorners += plan.ramp.length;
  counts.rampsCut += plan.rampsCut;
  counts.rampsAsked += o.ramps.length;
  return [...changed];
}

/** make_terrace's twin: the shape and its ramps turned half round the map. */
export function twinTerrace(s: ToolShape, o: TerraceOptions, t: Terrain, mirror?: unknown): [ToolShape, TerraceOptions] {
  const [sx, sy] = mirrorSums(mirror, t);
  return [twinShape(s, t, mirror), { ...o, ramps: o.ramps.map((r) => ({ ...r, points: r.points.map(([x, y]) => [sx - x, sy - y] as Point) })) }];
}

/** The corners paint_slopes paints: not the map's unplayable boundary, slope (slope.ts cornerSlope) above `above` and,
 *  with `below`, under it; in `shape` when given, else anywhere. Slopes are those of the ground before the painting. */
export function slopeSelection(t: Terrain, above: number, below: number | undefined, shape: ToolShape | null): number[] {
  const slopes = slopeGrid(t);
  const where = shape ? shapeCorners(t, shape).map(({ i }) => i) : t.corners.map((_, i) => i);
  return where.filter((i) => !t.corners[i].boundary && slopes[i] > above && (below === undefined || slopes[i] < below));
}

/** paint_slopes on `t`: the selection painted `slot` (a ground slot). The selected and the changed corners. */
export function paintSlopes(t: Terrain, above: number, below: number | undefined, shape: ToolShape | null, slot: number, random: () => number) {
  const selected = slopeSelection(t, above, below, shape);
  return { selected, changed: paint(t, selected, slot, random) };
}

/** Adds, for two chosen corners diagonal to each other with neither shared side neighbour chosen, one of those
 *  neighbours (the higher, or the one `prefer` likes), so blockers on them touch along a side: a unit can't slip
 *  between two that meet at a point only. `allowed`: whether a corner may be chosen. */
function closeDiagonals(t: Terrain, chosen: Set<number>, allowed: (i: number) => boolean, prefer: (i: number) => number) {
  for (const i of [...chosen]) {
    const x = i % t.width, y = Math.floor(i / t.width);
    for (const [dx, dy] of [[1, 1], [1, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= t.width || ny >= t.height || !chosen.has(ny * t.width + nx)) continue;
      const a = y * t.width + nx, b = ny * t.width + x;
      if (chosen.has(a) || chosen.has(b)) continue;
      const pick = [a, b].filter(allowed).sort((p, q) => prefer(q) - prefer(p))[0];
      if (pick !== undefined) chosen.add(pick);
    }
  }
}

export interface RimPlan {
  /** Where blockers go: world positions of terrain corners. */
  spots: Point[];
  /** Corners left without a blocker because a way to keep open runs there. */
  keptOpen: number;
}

/** Whether a world point lies on one of the ways to keep open. */
const onWay = (ways: readonly TerraceRamp[], x: number, y: number) => ways.some((w) => distanceToLine(x, y, w.points) <= w.width / 2);

/** The height of the neighbour (of eight, on the corner's cliff level) that makes a corner's slope (slope.ts
 *  cornerSlope): the other end of its steepest step. The corner's own height when it has none. */
function steepestNeighbourHeight(t: Terrain, x: number, y: number): number {
  const c = t.corners[y * t.width + x];
  let most = -1, h = c.height;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy;
    if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= t.width || ny >= t.height) continue;
    const n = t.corners[ny * t.width + nx];
    if (n.layer !== c.layer) continue;
    const s = Math.abs(n.height - c.height) / (dx && dy ? Math.SQRT2 : 1);
    if (s > most) { most = s; h = n.height; }
  }
  return h;
}

/** The top rim of the ground steeper than `above` (slope.ts cornerSlope), in `shape` when given: each steep corner
 *  that is the upper end of its steepest step and has a side neighbour that isn't steep: where the slope begins below
 *  the top (its foot, the lower end, is left out). One blocker
 *  per corner (128 apart, a 4 × 4 cell blocker each covers its tile round it, so they touch), diagonals closed. Corners
 *  on `keepOpen` and on the unplayable boundary are left out. */
export function rimSpots(t: Terrain, above: number, shape: ToolShape | null, keepOpen: readonly TerraceRamp[]): RimPlan {
  const slopes = slopeGrid(t);
  const within = shape ? new Set(shapeCorners(t, shape).map(({ i }) => i)) : null;
  const pos = (i: number): Point => [t.offsetX + (i % t.width) * TILE, t.offsetY + Math.floor(i / t.width) * TILE];
  const steep = (i: number) => slopes[i] > above && !t.corners[i].boundary && (!within || within.has(i));
  const chosen = new Set<number>();
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
    const i = y * t.width + x;
    if (!steep(i)) continue;
    const c = t.corners[i];
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => nx >= 0 && ny >= 0 && nx < t.width && ny < t.height).map(([nx, ny]) => ny * t.width + nx);
    // The upper end of its steepest step (not the foot), and the steep ground ends beside it.
    if (c.height >= steepestNeighbourHeight(t, x, y) && sides.some((n) => slopes[n] <= above && t.corners[n].layer === c.layer)) chosen.add(i);
  }
  return spotsFrom(t, chosen, keepOpen, pos, (i) => steep(i));
}

/** Blockers along a line of points (closed: back to the first too), on the corners nearest it every 32 units, diagonals
 *  closed; corners on `keepOpen` and on the unplayable boundary left out. */
export function lineSpots(t: Terrain, points: readonly Point[], closed: boolean, keepOpen: readonly TerraceRamp[]): RimPlan {
  const pos = (i: number): Point => [t.offsetX + (i % t.width) * TILE, t.offsetY + Math.floor(i / t.width) * TILE];
  const chosen = new Set<number>();
  const line = closed ? [...points, points[0]] : points;
  for (let k = 0; k + 1 < line.length; k++) {
    const [ax, ay] = line[k], [bx, by] = line[k + 1];
    const steps = Math.min(100_000, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 32)));
    for (let n = 0; n <= steps; n++) {
      const x = Math.round((ax + ((bx - ax) * n) / steps - t.offsetX) / TILE), y = Math.round((ay + ((by - ay) * n) / steps - t.offsetY) / TILE);
      if (x >= 0 && y >= 0 && x < t.width && y < t.height) chosen.add(y * t.width + x);
    }
  }
  return spotsFrom(t, chosen, keepOpen, pos, () => true);
}

function spotsFrom(t: Terrain, chosen: Set<number>, keepOpen: readonly TerraceRamp[], pos: (i: number) => Point, allowed: (i: number) => boolean): RimPlan {
  const open = (i: number) => onWay(keepOpen, ...pos(i));
  closeDiagonals(t, chosen, (i) => allowed(i) && !open(i) && !t.corners[i].boundary, (i) => t.corners[i].height);
  let keptOpen = 0;
  const spots: Point[] = [];
  for (const i of [...chosen].sort((a, b) => a - b)) {
    if (t.corners[i].boundary) continue;
    if (open(i)) { keptOpen++; continue; }
    spots.push(pos(i));
  }
  return { spots, keptOpen };
}
