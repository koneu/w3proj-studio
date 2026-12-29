// Can a unit get from here to there? Answers it on a grid of blocked cells, so a tool can test a
// layout without running the game. This is a good stand-in for the game's pathing, not the same.

import { distanceToLine, type Area } from "../../lib/terrain/area";

/** Pathing cells are this wide. */
const CELL = 32;

/** The collision size (a radius) the path tools assume when none is given: the Footman's, 31 in the game's
 *  UnitBalance.slk (`w3proj game slk Units/UnitBalance.slk hfoo --col unitbalanceid,collision`). The same room as
 *  32 (roomFor), but named after the unit instead of a magic number; a Peasant is 16, a Rifleman 32. */
export const DEFAULT_UNIT_SIZE = 31;

/** Cells a unit needs, as a square: the game's own answer (World Editor map `30_Pathing_Walk`, played 2026-11-22):
 *  a Footman (collision 31) gets through a 2-cell (64) gap between posts and between trees, a Peasant (16) does NOT get
 *  through 1 cell (32). So no unit needs less than 2 cells, and a bigger one needs twice its collision size in cells
 *  (33 to 48: 3; unmeasured above 32, the doubling is the old guess). */
const roomFor = (unitSize: number) => Math.max(2, Math.ceil((2 * unitSize) / CELL));

export interface Grid { blocked: Uint8Array; width: number; height: number; offsetX: number; offsetY: number }

/** For every cell, how many cells away the nearest blocked one or the map's edge is. */
export function clearance(g: Pick<Grid, "blocked" | "width" | "height">): Uint16Array {
  const { blocked, width: w, height: h } = g, c = new Uint16Array(w * h);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : c[y * w + x]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      c[y * w + x] = blocked[y * w + x] ? 0 : 1 + Math.min(at(x - 1, y), at(x, y - 1), at(x - 1, y - 1), at(x + 1, y - 1));
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (c[i]) c[i] = Math.min(c[i], 1 + Math.min(at(x + 1, y), at(x, y + 1), at(x + 1, y + 1), at(x - 1, y + 1)));
    }
  }
  return c;
}

/** For every cell, the side (in cells) of the biggest free square with this cell as its lower left corner; 0 on a
 *  blocked cell, and the map's edge counts as blocked. A unit that needs k cells fits where this is at least k, and
 *  a way k cells wide has k here along it (unlike `clearance`, which can't tell 1 cell from 2 beside a wall). */
export function fit(g: Pick<Grid, "blocked" | "width" | "height">): Uint16Array {
  const { blocked, width: w, height: h } = g, s = new Uint16Array(w * h);
  const at = (x: number, y: number) => (x >= w || y >= h ? 0 : s[y * w + x]);
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      s[y * w + x] = blocked[y * w + x] ? 0 : Math.min(4096, 1 + Math.min(at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)));
    }
  }
  return s;
}

/** The side of the biggest free square around a unit that stands with its square's lower left cell on `i` (what `fit`
 *  gives for the cells it starts at), up to 16. */
function covering(c: Uint16Array, w: number, i: number, room: number): number {
  const x = i % w, y = Math.floor(i / w);
  let best = Math.min(c[i], 16);
  for (let b = 0; b < 16 && y - b >= 0; b++) {
    for (let a = 0; a < 16 && x - a >= 0; a++) {
      const v = Math.min(c[(y - b) * w + x - a], 16);
      if (v >= Math.max(a, b) + room) best = Math.max(best, v);
    }
  }
  return best;
}

/** Where a unit can stand, by its square's lower left cell: 1 where a square of the size asked for is free. */
type Standing = { ok: Uint8Array; w: number; h: number; room: number };
const standing = (c: Uint16Array, w: number, h: number, room: number): Standing => {
  const ok = new Uint8Array(w * h);
  for (let i = 0; i < ok.length; i++) if (c[i] >= room) ok[i] = 1;
  return { ok, w, h, room };
};

/** The cells a point (in cells from the grid's corner) touches: one, or on an edge between cells those on both sides, so
 *  that a point and its mirrored twin touch mirrored cells. */
function touched([px, py]: Point, w: number, h: number): number[] {
  const out: number[] = [];
  for (let y = Math.max(0, Math.ceil(py) - 1); y <= Math.min(h - 1, Math.floor(py)); y++) {
    for (let x = Math.max(0, Math.ceil(px) - 1); x <= Math.min(w - 1, Math.floor(px)); x++) out.push(y * w + x);
  }
  return out;
}

type Point = readonly [number, number];
interface End { i: number; off: number }

/** Where a unit stands that is at `p` (in cells): with its middle there, up to half a cell off. Where it has no room for
 *  that, beside a tree or a wall, anywhere it still covers the point's cell or one next to it: a unit can stand beside
 *  a tree, and the way to it isn't blocked. `off`: how far its middle is from the point. */
function endsAt(s: Standing, c: Uint16Array, p: Point): End[] {
  const { ok, w, h, room } = s, half = room / 2, out = new Map<number, number>();
  const off = (x: number, y: number) => Math.max(Math.abs(x + half - p[0]), Math.abs(y + half - p[1]));
  const near = new Set<number>();
  for (const i of touched(p, w, h)) {
    if (!c[i]) continue;
    const x = i % w;
    for (const o of [i, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (o >= 0 && o < w * h && c[o]) near.add(o);
  }
  for (const i of near) {
    const x = i % w, y = Math.floor(i / w);
    for (let b = 0; b < room && b <= y; b++) for (let a = 0; a < room && a <= x; a++) if (ok[i - b * w - a]) out.set(i - b * w - a, off(x - a, y - b));
  }
  const all = [...out].map(([i, d]) => ({ i, off: d })), there = all.filter((e) => e.off <= 0.5);
  return there.length ? there : all;
}

/** The squares one step from `i`, into `out`, each twice its cell, plus 1 for a diagonal step; corners aren't cut.
 *  Returns how many. Plain numbers in one array: this runs for every cell of a big map. */
function steps({ ok, w, h }: Standing, i: number, out: Int32Array): number {
  const x = i % w, east = x < w - 1 && ok[i + 1] === 1, west = x > 0 && ok[i - 1] === 1;
  const north = i + w < w * h && ok[i + w] === 1, south = i >= w && ok[i - w] === 1;
  let n = 0;
  if (east) out[n++] = (i + 1) * 2;
  if (west) out[n++] = (i - 1) * 2;
  if (north) out[n++] = (i + w) * 2;
  if (south) out[n++] = (i - w) * 2;
  if (east && north && ok[i + w + 1]) out[n++] = (i + w + 1) * 2 + 1;
  if (east && south && ok[i - w + 1]) out[n++] = (i - w + 1) * 2 + 1;
  if (west && north && ok[i + w - 1]) out[n++] = (i + w - 1) * 2 + 1;
  if (west && south && ok[i - w - 1]) out[n++] = (i - w - 1) * 2 + 1;
  return n;
}

/** Whether any way leads from one end to the other. */
function joined(s: Standing, from: readonly End[], to: readonly End[]): boolean {
  const seen = new Uint8Array(s.ok.length), goal = new Set(to.map((e) => e.i)), todo = from.map((e) => e.i), next = new Int32Array(8);
  for (const i of todo) seen[i] = 1;
  while (todo.length) {
    const i = todo.pop() as number;
    if (goal.has(i)) return true;
    for (let k = steps(s, i, next) - 1; k >= 0; k--) {
      const o = next[k] >> 1;
      if (!seen[o]) { seen[o] = 1; todo.push(o); }
    }
  }
  return false;
}

/** A step's length in whole numbers, so that equally long ways compare equal: 99 / 70 is the root of 2 to 5 digits. */
const STRAIGHT = 70, DIAGONAL = 99, offCost = (e: End) => Math.round(e.off * STRAIGHT);

/** How far it is to every place from `from` (in STRAIGHT a cell), nearest first; -1 where no way leads. Ends early once
 *  all of `until` are settled. */
function walk(s: Standing, from: readonly End[], until: readonly End[] = []): Int32Array {
  const dist = new Int32Array(s.ok.length).fill(-1), done = new Uint8Array(s.ok.length), queue: number[][] = [];
  const goal = new Set(until.map((e) => e.i)), wanted = goal.size, next = new Int32Array(8);
  let waiting = 0;
  const reach = (i: number, d: number) => {
    if (dist[i] !== -1 && dist[i] <= d) return;
    dist[i] = d;
    (queue[d] ??= []).push(i);
    waiting++;
  };
  for (const e of from) reach(e.i, offCost(e));
  for (let d = 0; waiting; d++) {
    const now = queue[d];
    if (!now) continue;
    delete queue[d];
    for (const i of now) {
      waiting--;
      if (done[i]) continue;
      done[i] = 1;
      if (wanted) goal.delete(i);
      for (let k = steps(s, i, next) - 1; k >= 0; k--) if (!done[next[k] >> 1]) reach(next[k] >> 1, d + (next[k] & 1 ? DIAGONAL : STRAIGHT));
    }
    if (wanted && !goal.size) break;
  }
  // Reached but not settled when it ended: maybe not the shortest.
  for (let i = 0; i < dist.length; i++) if (!done[i]) dist[i] = -1;
  return dist;
}

/** The shortest way between two ends: its places in order, its length in cells, and the tightest place between them (how
 *  wide the free square around the unit is). Of ways equally short the one with the widest tightest place counts, so the
 *  answer is the same for a way and its mirrored twin, whichever a search would find first. Null: there is none. */
function shortestWay(s: Standing, c: Uint16Array, from: readonly End[], to: readonly End[]): { way: number[]; length: number; least: number; tight: number[] } | null {
  const dist = walk(s, from, to), whole = (e: End) => dist[e.i] + offCost(e);
  const reached = to.filter((e) => dist[e.i] !== -1);
  if (!reached.length) return null;
  const short = reached.reduce((a, e) => Math.min(a, whole(e)), Infinity), goals = reached.filter((e) => whole(e) === short);
  const starts = new Map(from.map((e) => [e.i, e]));
  const isStart = (i: number) => { const e = starts.get(i); return e !== undefined && dist[i] === offCost(e); };
  const next = new Int32Array(8);
  const before = (i: number) => [...next.subarray(0, steps(s, i, next))].filter((n) => dist[n >> 1] !== -1 && dist[n >> 1] + (n & 1 ? DIAGONAL : STRAIGHT) === dist[i]).map((n) => n >> 1);
  // Every place on a shortest way, then from the start on the widest that leads to each.
  const back = new Map<number, number[]>(), todo = goals.map((e) => e.i);
  while (todo.length) {
    const i = todo.pop() as number;
    if (back.has(i)) continue;
    const prev = before(i);
    back.set(i, prev);
    todo.push(...prev);
  }
  const width = new Map<number, number>(), prev = new Map<number, number>(), around = new Map<number, number>();
  const roomAt = (i: number) => { let v = around.get(i); if (v === undefined) around.set(i, v = covering(c, s.w, i, s.room)); return v; };
  // The tightest place on the way to `i`, without `i` itself and without the start.
  for (const [i, list] of [...back].sort((a, b) => dist[a[0]] - dist[b[0]])) {
    if (isStart(i)) { width.set(i, Infinity); continue; }
    let best = -1;
    for (const o of list) {
      const v = Math.min(width.get(o) as number, prev.has(o) ? roomAt(o) : Infinity);
      if (v > best) { best = v; prev.set(i, o); }
    }
    width.set(i, best);
  }
  const end = goals.reduce((a, e) => ((width.get(e.i) as number) > (width.get(a.i) as number) ? e : a));
  const way = [end.i];
  for (let i = end.i; prev.has(i);) { i = prev.get(i) as number; way.push(i); }
  way.reverse();
  let length = (starts.get(way[0]) as End).off + end.off;
  for (let k = 1; k < way.length; k++) length += way[k] % s.w !== way[k - 1] % s.w && Math.floor(way[k] / s.w) !== Math.floor(way[k - 1] / s.w) ? Math.SQRT2 : 1;
  const least = width.get(end.i) as number;
  return { way, length, least, tight: way.slice(1, -1).filter((i) => roomAt(i) === least) };
}

/** Of the places a unit gets to from `from`, the one nearest to `p`: where it is stuck. Null: it can't stand at the start. */
function stuckNear(s: Standing, from: readonly End[], p: Point): number | null {
  const dist = walk(s, from), half = s.room / 2;
  let best: number | null = null, gap = Infinity;
  for (let i = 0; i < dist.length; i++) {
    if (dist[i] === -1) continue;
    const g = Math.max(Math.abs(i % s.w + half - p[0]), Math.abs(Math.floor(i / s.w) + half - p[1]));
    if (g < gap || (g === gap && dist[i] < dist[best as number])) { best = i; gap = g; }
  }
  return best;
}

/** The closest open cell, looking outwards; null if there's none near. */
function nearestOpen(c: Uint16Array, w: number, h: number, cell: number): number | null {
  const x = cell % w, y = Math.floor(cell / w);
  for (let r = 1; r < 64; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
        if (c[(y + dy) * w + x + dx]) return (y + dy) * w + x + dx;
      }
    }
  }
  return null;
}

/** Where a unit that comes from `from` ends up at something that stands in its own way (`goal`, a mine or a building, whose
 *  own cells are blocked): of the open cells nearest to it, on whichever side, the one with the shortest walk. A cell is
 *  reached when a unit standing on it is (its square covers the cell). Null where none is reached. A place and its mirrored twin get mirrored cells, which
 *  nearestOpen's first hit in reading order doesn't give. */
function nearestReached(c: Uint16Array, w: number, h: number, goal: Point, from: Point, room: number): number | null {
  const near: { i: number; r: number }[] = [], [gx, gy] = goal;
  let first = Infinity;
  for (let y = Math.max(0, Math.floor(gy) - 16); y <= Math.min(h - 1, Math.floor(gy) + 16); y++) {
    for (let x = Math.max(0, Math.floor(gx) - 16); x <= Math.min(w - 1, Math.floor(gx) + 16); x++) {
      if (!c[y * w + x]) continue;
      const r = Math.max(Math.abs(x + 0.5 - gx), Math.abs(y + 0.5 - gy));
      near.push({ i: y * w + x, r });
      first = Math.min(first, r);
    }
  }
  const s = standing(c, w, h, room), dist = walk(s, endsAt(s, c, from));
  let best: number | null = null, least = Infinity, straight = Infinity;
  for (const { i, r } of near) {
    if (r > first) continue;
    const x = i % w, y = Math.floor(i / w), line = Math.hypot(x + 0.5 - from[0], y + 0.5 - from[1]);
    for (let b = 0; b < room && b <= y; b++) for (let a = 0; a < room && a <= x; a++) {
      const d = dist[i - b * w - a];
      if (d === -1 || d > least || (d === least && line >= straight)) continue;
      best = i; least = d; straight = line;
    }
  }
  return best;
}

/** Walkable ground a unit of this size can't reach from the map's biggest connected part: a sealed
 *  gate, a pasture cut in two. With `within`, only pockets touching that area. Smaller pockets than
 *  `smallest` cells are left out: the gaps between trees would drown out the rest. So are pockets that hold no free
 *  square `minWidth` world units wide (the default 0 keeps all): between canopy trees, whose footprint is smaller than
 *  the spacing, the gaps are real walkable cells nothing can use, and they would drown out the pockets that matter.
 *  `leftOutNarrow` counts those left out for that. */
export function findPockets(g: Grid, unitSize: number, within: Area | null, smallest = 16, minWidth = 0) {
  const { width: w, height: h } = g, c = fit(g), room = roomFor(unitSize);
  const label = new Int32Array(w * h).fill(-1), stack = new Int32Array(w * h);
  const parts: { cells: number; left: number; right: number; bottom: number; top: number; sample: number; widest: number }[] = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || c[start] < room) continue;
    const id = parts.length, part = { cells: 0, left: w, right: 0, bottom: h, top: 0, sample: start, widest: 0 };
    parts.push(part);
    let n = 0;
    stack[n++] = start;
    label[start] = id;
    while (n) {
      const i = stack[--n], x = i % w, y = Math.floor(i / w);
      part.cells++;
      part.widest = Math.max(part.widest, c[i]);
      part.left = Math.min(part.left, x); part.right = Math.max(part.right, x);
      part.bottom = Math.min(part.bottom, y); part.top = Math.max(part.top, y);
      for (const o of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (o >= 0 && label[o] === -1 && c[o] >= room) { label[o] = id; stack[n++] = o; }
      }
    }
  }
  const main = parts.reduce((best, p) => (p.cells > (best?.cells ?? 0) ? p : best), parts[0] as typeof parts[number] | undefined);
  // The cells are lower left corners of the unit's square: the ground it covers goes room - 1 cells further.
  const worldBox = (p: typeof parts[number]) => ({
    left: g.offsetX + p.left * CELL, right: g.offsetX + (p.right + room) * CELL, bottom: g.offsetY + p.bottom * CELL, top: g.offsetY + (p.top + room) * CELL,
  });
  const needSide = Math.ceil(minWidth / CELL);
  let leftOutNarrow = 0;
  const pockets = parts
    .filter((p) => p !== main && p.cells >= smallest)
    .filter((p) => { const b = worldBox(p); return !within || (b.left < within.right && b.right > within.left && b.bottom < within.top && b.top > within.bottom); })
    .filter((p) => { if (p.widest >= needSide) return true; leftOutNarrow++; return false; })
    .sort((a, b) => b.cells - a.cells);
  return {
    unitSize, mainGround: main?.cells ?? 0,
    ...(needSide > 1 ? { minWidth, leftOutNarrow } : {}),
    ...(main ? { mainAt: [g.offsetX + (main.sample % w + 0.5) * CELL, g.offsetY + (Math.floor(main.sample / w) + 0.5) * CELL] as [number, number] } : {}),
    pockets: pockets.slice(0, 50).map((p) => ({ cells: p.cells, box: worldBox(p), somewhereInside: [g.offsetX + (p.sample % w + 0.5) * CELL, g.offsetY + (Math.floor(p.sample / w) + 0.5) * CELL] as [number, number] })),
    ...(pockets.length > 50 ? { morePockets: pockets.length - 50 } : {}),
  };
}

export interface RouteReport {
  walkable: boolean;
  unitSize: number;
  corridorWidth: number;
  length?: number;
  narrowest?: { width: number; at: [number, number] };
  /** Not walkable: the leg that failed, counted from 0, and how far it got. */
  failedLeg?: number;
  stuckAt?: [number, number];
  problem?: string;
  nearestFree?: [number, number];
}

/** Whether a unit can follow a line of points, staying within a corridor around it: a road test
 *  in one go, which fails if the only way round leaves the road. */
export function checkRoute(g: Grid, points: [number, number][], unitSize: number, corridorWidth: number): RouteReport {
  const { width: w, height: h } = g, base = { unitSize, corridorWidth };
  const cellOf = ([x, y]: [number, number]) => {
    const cx = Math.floor((x - g.offsetX) / CELL), cy = Math.floor((y - g.offsetY) / CELL);
    return cx < 0 || cy < 0 || cx >= w || cy >= h ? -1 : cy * w + cx;
  };
  const world = (i: number): [number, number] => [g.offsetX + (i % w + 0.5) * CELL, g.offsetY + (Math.floor(i / w) + 0.5) * CELL];
  const stops = points.map(([x, y]): Point => [(x - g.offsetX) / CELL, (y - g.offsetY) / CELL]);
  const outside = points.findIndex((p) => cellOf(p) < 0);
  if (outside >= 0) return { ...base, walkable: false, problem: `Point ${outside} is outside the map.` };
  const c = fit(g);
  const closed = stops.findIndex((p) => touched(p, w, h).every((i) => !c[i]));
  if (closed >= 0) {
    const free = nearestOpen(c, w, h, cellOf(points[closed]));
    return { ...base, walkable: false, failedLeg: Math.max(0, closed - 1), problem: `Point ${closed} is inside something that blocks.`, ...(free !== null ? { nearestFree: world(free) } : {}) };
  }
  const half = corridorWidth / 2;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const room = roomFor(unitSize);
  /** The middle of a unit's square, from its lower left cell. */
  const middleOf = (i: number, size: number): [number, number] => [g.offsetX + (i % w + size / 2) * CELL, g.offsetY + (Math.floor(i / w) + size / 2) * CELL];
  /** Where a square of `size` cells fits with its middle in the corridor. The size is measured against what's really
   *  there, not the corridor's own edge. */
  const inside = new Map<number, Standing>();
  const insideOf = (size: number) => {
    let s = inside.get(size);
    if (s) return s;
    const ok = new Uint8Array(w * h), edge = size / 2 + 1;
    const x0 = Math.max(0, Math.floor((Math.min(...xs) - half - g.offsetX) / CELL - edge)), x1 = Math.min(w - 1, Math.ceil((Math.max(...xs) + half - g.offsetX) / CELL));
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - half - g.offsetY) / CELL - edge)), y1 = Math.min(h - 1, Math.ceil((Math.max(...ys) + half - g.offsetY) / CELL));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      if (c[i] >= size && distanceToLine(...middleOf(i, size), points) <= half) ok[i] = 1;
    }
    inside.set(size, s = { ok, w, h, room: size });
    return s;
  };
  const top = c.reduce((a, b) => Math.max(a, b), 0);
  // The tightest place of the corridor itself, found along the widest way through each leg: that
  // doesn't depend on the unit, or on which side of the road a shortest way happens to hug.
  let length = 0, tightest: [number, number] | null = null, widest = Infinity;
  for (let leg = 0; leg + 1 < stops.length; leg++) {
    const way = (size: number) => { const s = insideOf(size); return { s, from: endsAt(s, c, stops[leg]), to: endsAt(s, c, stops[leg + 1]) }; };
    const own = way(room), found = shortestWay(own.s, c, own.from, own.to);
    if (!found) {
      const stuck = stuckNear(own.s, own.from, stops[leg + 1]);
      return { ...base, walkable: false, failedLeg: leg, stuckAt: stuck === null ? points[leg] : middleOf(stuck, room), problem: "The unit can't get along here without leaving the corridor." };
    }
    length += found.length;
    let low = room, high = top;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2), { s, from, to } = way(middle);
      if (joined(s, from, to)) low = middle; else high = middle - 1;
    }
    const best = way(low), wide = low === room ? found : shortestWay(best.s, c, best.from, best.to);
    if (wide?.tight.length && wide.least <= widest) { widest = wide.least; tightest = middleOf(wide.tight[Math.floor(wide.tight.length / 2)], low); }
  }
  return { ...base, walkable: true, length: Math.round(length * CELL), ...(tightest ? { narrowest: { width: widest * CELL, at: tightest } } : {}) };
}

/** The placed object closest to a point, within `reach`: what's probably making a place tight. */
export function nearestObject<T extends { position: readonly number[] }>(list: readonly T[], at: readonly number[], reach = 160): T | null {
  let best: T | null = null, gap = reach;
  for (const p of list) {
    const d = Math.hypot(p.position[0] - at[0], p.position[1] - at[1]);
    if (d <= gap) { best = p; gap = d; }
  }
  return best;
}

/** How wide a way a cell's clearance leaves. */
export const widthOf = (c: number) => Math.max(0, c * 2 - 1) * CELL;

/** For every cell, the clearance of the widest way there from `start`: one pass, however many
 *  places are asked about, by taking the widest ground first. */
export function widestFrom(g: Grid, start: [number, number]): Uint16Array {
  const { width: w, height: h } = g, c = clearance(g), best = new Uint16Array(w * h);
  let top = 0;
  for (let i = 0; i < c.length; i++) if (c[i] > top) top = c[i];
  const from = Math.floor((start[1] - g.offsetY) / CELL) * w + Math.floor((start[0] - g.offsetX) / CELL);
  if (from < 0 || from >= w * h) return best;
  const levels: number[][] = Array.from({ length: top + 1 }, () => []);
  best[from] = top;
  levels[top].push(from);
  for (let level = top; level > 0; level--) {
    const todo = levels[level];
    while (todo.length) {
      const i = todo.pop() as number;
      if (best[i] !== level) continue;
      const x = i % w;
      for (const o of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (o < 0 || o >= w * h) continue;
        const v = Math.min(level, c[o]);
        if (v > best[o]) { best[o] = v; levels[v].push(o); }
      }
    }
  }
  return best;
}

/** Walkable ground no wide stretch reaches: stray little paths between trees and cliffs. */
export function narrowStrips(g: Grid, smallest = 40) {
  const { width: w, height: h, blocked } = g, c = clearance(g), wide = 7;
  const open = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (c[i] < wide) continue;
    const x = i % w, y = Math.floor(i / w);
    for (let b = -wide; b <= wide; b++) {
      for (let a = -wide; a <= wide; a++) {
        const k = (y + b) * w + x + a;
        if (a * a + b * b <= wide * wide && x + a >= 0 && x + a < w && k >= 0 && k < w * h) open[k] = 1;
      }
    }
  }
  const usable = (i: number) => !blocked[i] && c[i] >= 2;
  const seen = new Uint8Array(w * h), strips: { cells: number; at: [number, number] }[] = [];
  let walkable = 0, thin = 0;
  for (let i = 0; i < w * h; i++) {
    if (!usable(i)) continue;
    walkable++;
    if (open[i]) continue;
    thin++;
    if (seen[i]) continue;
    seen[i] = 1;
    const stack = [i];
    let cells = 0;
    while (stack.length) {
      const k = stack.pop() as number;
      cells++;
      const x = k % w;
      for (const o of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) {
        if (o >= 0 && o < w * h && !seen[o] && !open[o] && usable(o)) { seen[o] = 1; stack.push(o); }
      }
    }
    if (cells >= smallest) strips.push({ cells, at: [g.offsetX + (i % w + 0.5) * CELL, g.offsetY + (Math.floor(i / w) + 0.5) * CELL] });
  }
  return { percent: walkable ? (100 * thin) / walkable : 0, strips: strips.sort((a, b) => b.cells - a.cells) };
}

export interface PathReport {
  /** A unit of this collision size gets through. */
  walkable: boolean;
  /** World units. */
  unitSize: number;
  /** Set when `walkable`: the shortest way this unit fits through, and its tightest place. */
  length?: number;
  narrowest?: { width: number; at: [number, number] };
  /** How wide the widest way between the two is; bigger than `narrowest` if there's a wider detour. */
  widestWay?: number;
  /** Some points of the way. */
  route?: [number, number][];
  /** Why not. */
  problem?: string;
  /** A start or end on blocked ground: a place to stand beside it, the one with the shortest walk from the other end. */
  nearestFree?: [number, number];
  /** Not walkable: how far a unit gets towards the goal. */
  stuckAt?: [number, number];
  /** Not walkable: the largest collision size that would get through, 0 if none. */
  largestUnitThatFits?: number;
}

/** Whether a unit of `unitSize` (the game's collision size, a radius) can walk from one point to another. */
export function checkPath(g: Grid, start: [number, number], goal: [number, number], unitSize: number, points = 12): PathReport {
  const { width: w, height: h } = g;
  const cell = ([x, y]: [number, number]) => {
    const cx = Math.floor((x - g.offsetX) / CELL), cy = Math.floor((y - g.offsetY) / CELL);
    return cx < 0 || cy < 0 || cx >= w || cy >= h ? -1 : cy * w + cx;
  };
  const world = (i: number): [number, number] => [g.offsetX + (i % w + 0.5) * CELL, g.offsetY + (Math.floor(i / w) + 0.5) * CELL];
  const inCells = ([x, y]: [number, number]): Point => [(x - g.offsetX) / CELL, (y - g.offsetY) / CELL];
  if (cell(start) < 0 || cell(goal) < 0) return { walkable: false, unitSize, problem: `${cell(start) < 0 ? "The start" : "The end"} is outside the map.` };
  const c = fit(g), needed = roomFor(unitSize), from = inCells(start), to = inCells(goal);
  /** The middle of a unit's square, from its lower left cell. */
  const middleOf = (i: number): [number, number] => [world(i)[0] + (needed / 2 - 0.5) * CELL, world(i)[1] + (needed / 2 - 0.5) * CELL];
  const shut = (p: Point) => touched(p, w, h).every((i) => !c[i]);
  if (shut(from) || shut(to)) {
    // From the other end, where that is open: the side a unit walking between the two gets to.
    const atStart = shut(from), [blocked, other] = atStart ? [from, to] : [to, from];
    const free = (shut(other) ? null : nearestReached(c, w, h, blocked, other, needed)) ?? nearestOpen(c, w, h, cell(atStart ? start : goal));
    return { walkable: false, unitSize, problem: `${atStart ? "The start" : "The end"} is inside something that blocks, or on ground that can't be walked: that says nothing about the way to it.`, ...(free !== null ? { nearestFree: world(free) } : {}) };
  }
  let low = 0, high = c.reduce((a, b) => Math.max(a, b), 0);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2), s = standing(c, w, h, middle);
    if (joined(s, endsAt(s, c, from), endsAt(s, c, to))) low = middle; else high = middle - 1;
  }
  const s = standing(c, w, h, needed), first = endsAt(s, c, from);
  const found = low >= needed ? shortestWay(s, c, first, endsAt(s, c, to)) : null;
  if (!found) {
    const stuck = stuckNear(s, first, to);
    return { walkable: false, unitSize, problem: low ? "The way through is too narrow for this unit." : "There's no way through.", stuckAt: stuck === null ? start : middleOf(stuck), largestUnitThatFits: low >= 2 ? low * (CELL / 2) : 0 };
  }
  const { way, least, tight } = found, every = Math.max(1, Math.ceil(way.length / points));
  return {
    walkable: true, unitSize, length: start[0] === goal[0] && start[1] === goal[1] ? 0 : Math.round(found.length * CELL),
    // The middle of the tightest stretch, not where it starts.
    narrowest: tight.length ? { width: least * CELL, at: middleOf(tight[Math.floor(tight.length / 2)]) } : { width: needed * CELL, at: middleOf(way[0]) },
    widestWay: low * CELL,
    route: [start, ...way.filter((_, k) => k && k % every === 0).map(middleOf), goal],
  };
}
