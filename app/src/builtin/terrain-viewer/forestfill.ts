// fill_forest: forest over everything that isn't kept free, with ways left between the kept places. An AI that
// scatters trees over open ground gets tree islands (clumps armies walk round on every side); filling what isn't
// base, road, clearing or shop gives walls with ways through them, as ladder maps have.
//
// The kept places are the reserved areas (reserve_area). Between them ways of a given width stay free: the shortest
// walks on the ground as it is, along the edges of the smallest tree that joins every kept place (so each is
// reached, without a way from each to each).

import { distanceToLine } from "../../lib/terrain/area";
import { checkPath, type Grid } from "./pathcheck";

type Point = [number, number];
export interface Anchor { name: string; at: Point }
export interface ForestWay { from: string; to: string; length: number; points: Point[] }

export interface ForestPlan {
  /** Where trees go: `spacing` apart, on the grid of that spacing. */
  spots: { x: number; y: number }[];
  /** The ways left free between the kept places. */
  ways: ForestWay[];
  /** Kept places no way on foot joins to the others (water or cliffs between): nothing is left free toward them. */
  unreached: string[];
}

/** The edges of the smallest tree joining the anchors, by straight distance (Prim's). */
export function joinEdges(anchors: readonly Anchor[]): [number, number][] {
  if (anchors.length < 2) return [];
  const d = (a: number, b: number) => Math.hypot(anchors[a].at[0] - anchors[b].at[0], anchors[a].at[1] - anchors[b].at[1]);
  const inTree = new Set([0]), edges: [number, number][] = [];
  while (inTree.size < anchors.length) {
    let best: [number, number] | null = null, bestLength = Infinity;
    for (const a of inTree) for (let b = 0; b < anchors.length; b++) {
      if (inTree.has(b)) continue;
      const length = d(a, b);
      if (length < bestLength) { bestLength = length; best = [a, b]; }
    }
    edges.push(best!);
    inTree.add(best![1]);
  }
  return edges;
}

/**
 * Where the forest goes. `kept(x, y)`: a place that stays free whatever else (reserved areas, what the caller adds);
 * `inside(x, y)`: where trees may stand at all (the playable map); `ways`: how wide the ways between the anchors stay
 * (0: none are left); `spacing`: a tree's footprint. With `twin`, a spot is planted only when its twin (the map
 * turned half round) is free too, and the ways' twins stay free: both halves come out alike. A spot whose twin lies
 * outside `inside` is planted (the playable map's border is wider in the north than the south).
 */
export function forestPlan(g: Grid, o: {
  anchors: readonly Anchor[]; kept: (x: number, y: number) => boolean; inside: (x: number, y: number) => boolean;
  ways: number; spacing: number; twin?: (x: number, y: number) => Point;
}): ForestPlan {
  const out: ForestPlan = { spots: [], ways: [], unreached: [] };
  const reached = new Set<number>();
  if (o.ways > 0) for (const [a, b] of joinEdges(o.anchors)) {
    const from = o.anchors[a], to = o.anchors[b];
    // An anchor on blocked ground (a mine, a building) stands in its own way: from the nearest free place then.
    const free = (p: Point): Point => checkPath(g, p, p, 32, 2).nearestFree ?? p;
    const report = checkPath(g, free(from.at), free(to.at), 32, 400);
    if (!report.route) continue;
    reached.add(a).add(b);
    out.ways.push({ from: from.name, to: to.name, length: Math.round(report.length ?? 0), points: report.route });
  }
  if (o.ways > 0 && o.anchors.length > 1) out.unreached = o.anchors.filter((_, i) => !reached.has(i)).map((a) => a.name);
  const onWay = (x: number, y: number) => out.ways.some((w) => distanceToLine(x, y, w.points) <= o.ways / 2 + o.spacing / 2);
  const free = (x: number, y: number) => o.kept(x, y) || onWay(x, y);
  const blocked = (x: number, y: number) => {
    const cx = Math.floor((x - g.offsetX) / 32), cy = Math.floor((y - g.offsetY) / 32);
    return cx < 0 || cy < 0 || cx >= g.width || cy >= g.height || g.blocked[cy * g.width + cx] === 1;
  };
  const s = o.spacing, right = g.offsetX + g.width * 32, top = g.offsetY + g.height * 32;
  for (let y = Math.ceil(g.offsetY / s) * s + s / 2; y < top; y += s) {
    for (let x = Math.ceil(g.offsetX / s) * s + s / 2; x < right; x += s) {
      if (!o.inside(x, y) || blocked(x, y) || free(x, y)) continue;
      // A twin past the playable map (its border isn't the same on every side) is no ground to keep alike: planted.
      if (o.twin) { const [tx, ty] = o.twin(x, y); if (o.inside(tx, ty) && (blocked(tx, ty) || free(tx, ty))) continue; }
      out.spots.push({ x, y });
    }
  }
  return out;
}

/** Integer hash of a clump site's cell and the seed, as a number from 0 up to 1 (a cell's jitter and its type). */
function siteHash(cx: number, cy: number, seed: number, salt: number): number {
  let h = (Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cy | 0, 0x165667b1) ^ Math.imul((seed | 0) + salt, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * The tree type of each spot when types come in clumps (fill_forest mix "clumps"): the spots are cut into Voronoi cells
 * round sites, one jittered site in each square of `size` units, and each cell gets one type, drawn per site from the
 * `types` weights (an id repeated is drawn more often). Deterministic for a seed; no state, so a spot's type doesn't
 * depend on the other spots. `type[i]` is an index into `weights` (the draw), `clump[i]` the cell's number (cells are
 * numbered in the order their first spot comes).
 */
export function clumpTypes(spots: readonly { x: number; y: number }[], weights: number, size: number, seed: number): { type: number[]; clump: number[]; clumps: number } {
  const type: number[] = [], clump: number[] = [], numbered = new Map<string, number>();
  const site = (cx: number, cy: number) => [(cx + 0.15 + 0.7 * siteHash(cx, cy, seed, 1)) * size, (cy + 0.15 + 0.7 * siteHash(cx, cy, seed, 2)) * size] as const;
  for (const s of spots) {
    const gx = Math.floor(s.x / size), gy = Math.floor(s.y / size);
    let best = Infinity, bx = gx, by = gy;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const [sx, sy] = site(gx + dx, gy + dy), d = (sx - s.x) ** 2 + (sy - s.y) ** 2;
      if (d < best) { best = d; bx = gx + dx; by = gy + dy; }
    }
    const key = `${bx},${by}`;
    if (!numbered.has(key)) numbered.set(key, numbered.size);
    clump.push(numbered.get(key)!);
    type.push(Math.min(weights - 1, Math.floor(siteHash(bx, by, seed, 3) * weights)));
  }
  return { type, clump, clumps: numbered.size };
}

/**
 * How much the types are in groups: the share of the points whose nearest other point (within `reach` units) is of the
 * same type, over those that have one near. Types mixed per tree give about the sum of squares of their shares (for
 * one accent in five: 0.68); in clumps it nears 1.
 */
export function sameTypeShare(points: readonly { x: number; y: number; type: string }[], reach = 192): number {
  const cell = new Map<string, number[]>();
  points.forEach((p, i) => {
    const k = `${Math.floor(p.x / reach)},${Math.floor(p.y / reach)}`;
    (cell.get(k) ?? cell.set(k, []).get(k)!).push(i);
  });
  let same = 0, counted = 0;
  points.forEach((p, i) => {
    const gx = Math.floor(p.x / reach), gy = Math.floor(p.y / reach);
    let best = reach * reach + 1, near = -1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const j of cell.get(`${gx + dx},${gy + dy}`) ?? []) {
      if (j === i) continue;
      const d = (points[j].x - p.x) ** 2 + (points[j].y - p.y) ** 2;
      if (d < best) { best = d; near = j; }
    }
    if (near < 0) return;
    counted++;
    if (points[near].type === p.type) same++;
  });
  return counted ? Math.round((same / counted) * 1000) / 1000 : 0;
}
