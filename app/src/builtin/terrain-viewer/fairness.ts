// Fairness report per start: the start locations of a map side by side on what a player gets near the start: walking
// distance to the own gold mine, to the nearest expansion mine and to each creep camp (camps matched between starts by
// rank of distance), the lumber within a walk, and the free room to build. The computation is pure (the terrain editor's
// tab, the MCP tool and `w3proj fairness` all come here; fairnesstool.ts reads the map into its input). The walking
// distance is analysis.ts's own (the Analysis layer's), one run per start.

import { CELL, walkDistance } from "./analysis";

/** A mine is a start's own when it lies within this (straight line) of it; the rest are expansions (meleefacts.ts uses 1150 too). */
export const MAIN_RANGE = 1150;
/** The most camp ranks the table has rows for; a map with more camps says so in a note. */
export const CAMP_RANKS = 8;
/** The defaults of the three choices; the tolerance is the setting `terrain.fairness.tolerance`. */
export const DEFAULTS = { tolerance: 15, walkRange: 1500, radius: 900 } as const;
/** What counts as no difference whatever the share: a distance within two cells, a count within one. */
const FLOOR = { distance: CELL * 2, count: 1, level: 0 } as const;

export interface FairnessInput {
  /** The cells a unit can't walk on (1), `w` x `h`, the first cell at (offsetX, offsetY). */
  grid: { blocked: Uint8Array; width: number; height: number; offsetX: number; offsetY: number };
  /** 1 where a building may stand and nothing stands (walkable, not no-build). */
  buildable: Uint8Array;
  starts: { x: number; y: number; player: number }[];
  mines: { x: number; y: number; gold: number }[];
  camps: { x: number; y: number; level: number; creeps: number }[];
  trees: readonly (readonly [number, number])[];
  /** Percent a measure may differ between starts before it is marked. */
  tolerance?: number;
  /** Lumber: trees within this walking distance (world units) of the start. */
  walkRange?: number;
  /** Room: buildable cells within this straight distance (world units) of the start. */
  radius?: number;
}

export interface FairnessCell {
  /** The number compared; null: none (no mine, no camp at this rank, or not reachable on foot). */
  value: number | null;
  /** As the table shows it. */
  text: string;
  /** The spot on the map (the mine, the camp, or the start for lumber and room). */
  at: [number, number];
  /** The row differs and this start has its highest or its lowest value. */
  marked: boolean;
}

export interface FairnessRow {
  id: string;
  label: string;
  unit: "distance" | "count" | "level";
  cells: FairnessCell[];
  /** (highest - lowest) / highest in percent over the starts that have a value; null with fewer than two. */
  spread: number | null;
  /** Beyond the tolerance (and the floor), or one start reaches what another can't. */
  differs: boolean;
}

export interface FairnessReport {
  starts: { index: number; player: number; x: number; y: number }[];
  tolerance: number;
  walkRange: number;
  radius: number;
  rows: FairnessRow[];
  /** How many rows differ. */
  differing: number;
  /** Plain statements: one start, no mines, no camps, a truncation. */
  notes: string[];
}

const round = (n: number) => Math.round(n);

/** The cells whose middle is at most `ring` and a half cells from `at` (cells from the grid's first), low and high: as
 *  many on either side. Most objects stand on a cell's edge, where counting from the cell `at` falls in would take one
 *  more on the high side: a mine (8 cells wide) was then reached from the north and east only, and mirrored starts
 *  got different walks to it. */
const cellsRound = (at: number, ring: number): [number, number] => [Math.ceil(at - ring - 1), Math.floor(at + ring)];

/** How far from their middle (cells) mines, camps and trees are looked for open ground: past a mine's 8 blocked cells, and
 *  past the 4 of a tree with a 4x4 pathing texture (with less, every such tree counted as out of reach). */
const RING = { mine: 4, camp: 2, tree: 2 } as const;

/** The shortest walk to anything within `ring` cells of (x, y): a mine, a tree or a building stands on blocked cells, so the nearest open one is where a unit gets to. */
function reach(dist: Float32Array, w: number, h: number, offsetX: number, offsetY: number, x: number, y: number, ring: number): number {
  const [x0, x1] = cellsRound((x - offsetX) / CELL, ring), [y0, y1] = cellsRound((y - offsetY) / CELL, ring);
  let best = Infinity;
  for (let ny = y0; ny <= y1; ny++) {
    for (let nx = x0; nx <= x1; nx++) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const d = dist[ny * w + nx];
      if (d < best) best = d;
    }
  }
  return best;
}

const walkText = (d: number | null) => (d === null ? "unreachable" : String(round(d)));

/** Marks a row: its spread, whether it differs, and the extremes. */
function judge(row: Omit<FairnessRow, "spread" | "differs">, tolerance: number): FairnessRow {
  const have = row.cells.filter((c) => c.value !== null) as (FairnessCell & { value: number })[];
  const missing = row.cells.length - have.length;
  let spread: number | null = null, differs = false;
  if (row.cells.length >= 2) {
    if (have.length >= 2) {
      const hi = Math.max(...have.map((c) => c.value)), lo = Math.min(...have.map((c) => c.value));
      spread = hi > 0 ? ((hi - lo) / hi) * 100 : 0;
      differs = hi - lo > FLOOR[row.unit] && spread > tolerance;
    }
    // One start gets what another doesn't (a mine or camp that one can't walk to, or has none of).
    if (have.length >= 1 && missing >= 1) differs = true;
  }
  if (differs) {
    const values = have.map((c) => c.value), hi = Math.max(...values), lo = Math.min(...values);
    for (const c of row.cells) c.marked = c.value === null ? true : have.length >= 2 && (c.value === hi || c.value === lo) && hi !== lo;
  }
  return { ...row, spread: spread === null ? null : Math.round(spread * 10) / 10, differs };
}

/** The report for the starts of `input` (see the file header). */
export async function computeFairness(input: FairnessInput, opts: { cancelled?: () => boolean } = {}): Promise<FairnessReport | null> {
  const tolerance = input.tolerance !== undefined && Number.isFinite(input.tolerance) && input.tolerance >= 0 ? input.tolerance : DEFAULTS.tolerance;
  const walkRange = input.walkRange !== undefined && Number.isFinite(input.walkRange) && input.walkRange > 0 ? input.walkRange : DEFAULTS.walkRange;
  const radius = input.radius !== undefined && Number.isFinite(input.radius) && input.radius > 0 ? input.radius : DEFAULTS.radius;
  const { grid, starts, mines, camps, trees } = input;
  const { width: w, height: h, offsetX, offsetY } = grid;
  const notes: string[] = [];
  const report: FairnessReport = { starts: starts.map((s, i) => ({ index: i + 1, player: s.player, x: round(s.x), y: round(s.y) })), tolerance, walkRange, radius, rows: [], differing: 0, notes };
  if (!starts.length) { notes.push("This map has no start locations, so there is nothing to compare."); return report; }
  if (starts.length === 1) notes.push("This map has one start location: there is nothing to compare it with, so no measure is marked.");
  if (!mines.length) notes.push("This map has no gold mines: the mine rows are empty.");
  else if (!mines.some((m) => starts.some((s) => Math.hypot(m.x - s.x, m.y - s.y) <= MAIN_RANGE))) notes.push(`No gold mine lies within ${MAIN_RANGE} of a start: the own-mine row is empty.`);
  if (!camps.length) notes.push("This map has no creep camps: the camp rows are empty.");

  // One walk per start, from its own cell (on an edge between cells, from those beside it, so that mirrored starts walk
  // alike); the distance is walked, round what stands in the way.
  const dists: Float32Array[] = [];
  for (const s of starts) {
    if (opts.cancelled?.()) return null;
    const [x0, x1] = cellsRound((s.x - offsetX) / CELL, 0), [y0, y1] = cellsRound((s.y - offsetY) / CELL, 0);
    const from = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as [number, number][];
    const d = await walkDistance(grid.blocked, w, h, from, { cancelled: opts.cancelled });
    if (!d) return null;
    dists.push(d);
  }
  const walk = (i: number, x: number, y: number, ring: number): number | null => {
    const d = reach(dists[i], w, h, offsetX, offsetY, x, y, ring);
    return Number.isFinite(d) ? d : null;
  };
  const cell = (value: number | null, text: string, at: [number, number]): FairnessCell => ({ value, text, at: [round(at[0]), round(at[1])], marked: false });
  const rows: FairnessRow[] = [];
  const add = (r: Omit<FairnessRow, "spread" | "differs">) => rows.push(judge(r, tolerance));

  // Mines: a start's own is the nearest one within MAIN_RANGE; an expansion is a mine no start owns, the nearest by walking.
  const owned = new Set(mines.filter((m) => starts.some((s) => Math.hypot(m.x - s.x, m.y - s.y) <= MAIN_RANGE)));
  add({ id: "mine.own", label: "Walk to the own gold mine", unit: "distance", cells: starts.map((s, i) => {
    const mine = mines.filter((m) => Math.hypot(m.x - s.x, m.y - s.y) <= MAIN_RANGE).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y))[0];
    if (!mine) return cell(null, "none", [s.x, s.y]);
    const d = walk(i, mine.x, mine.y, RING.mine);
    return cell(d, walkText(d), [mine.x, mine.y]);
  }) });
  add({ id: "mine.expansion", label: "Walk to the nearest expansion mine", unit: "distance", cells: starts.map((s, i) => {
    let best: { d: number; m: (typeof mines)[number] } | null = null;
    for (const m of mines) {
      if (owned.has(m)) continue;
      const d = walk(i, m.x, m.y, RING.mine);
      if (d !== null && (!best || d < best.d)) best = { d, m };
    }
    return best ? cell(best.d, walkText(best.d), [best.m.x, best.m.y]) : cell(null, mines.some((m) => !owned.has(m)) ? "unreachable" : "none", [s.x, s.y]);
  }) });

  // Camps: by rank of walking distance from each start, with the camp's total creep level.
  const ranked = starts.map((_, i) => camps.map((c) => ({ c, d: walk(i, c.x, c.y, RING.camp) })).sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity)));
  const ranks = Math.min(CAMP_RANKS, camps.length);
  if (camps.length > CAMP_RANKS) notes.push(`The map has ${camps.length} creep camps; the table compares the ${CAMP_RANKS} nearest to each start.`);
  for (let k = 0; k < ranks; k++) {
    const at = (i: number) => ranked[i][k];
    add({ id: `camp.${k + 1}.walk`, label: `Walk to camp ${k + 1}`, unit: "distance", cells: starts.map((_, i) => {
      const r = at(i);
      return cell(r.d, r.d === null ? "unreachable" : `${round(r.d)}`, [r.c.x, r.c.y]);
    }) });
    add({ id: `camp.${k + 1}.level`, label: `Camp ${k + 1}: total creep level`, unit: "level", cells: starts.map((_, i) => {
      const r = at(i);
      return cell(r.d === null ? null : r.c.level, r.d === null ? "unreachable" : `${r.c.level} (${r.c.creeps} creep${r.c.creeps === 1 ? "" : "s"})`, [r.c.x, r.c.y]);
    }) });
  }

  // Lumber: trees a walk of at most walkRange away.
  add({ id: "lumber", label: `Trees within a ${walkRange} walk`, unit: "count", cells: starts.map((s, i) => {
    let n = 0;
    for (const [x, y] of trees) { const d = reach(dists[i], w, h, offsetX, offsetY, x, y, RING.tree); if (d <= walkRange) n++; }
    return cell(n, String(n), [s.x, s.y]);
  }) });

  // Room: free buildable cells within a straight radius.
  add({ id: "room", label: `Free building room within ${radius} (cells)`, unit: "count", cells: starts.map((s) => {
    const r = radius / CELL, cx = (s.x - offsetX) / CELL - 0.5, cy = (s.y - offsetY) / CELL - 0.5;
    let n = 0;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        if (input.buildable[y * w + x] && Math.hypot(x - cx, y - cy) * CELL <= radius) n++;
      }
    }
    return cell(n, String(n), [s.x, s.y]);
  }) });

  // One start has nothing to compare with.
  if (starts.length < 2) for (const r of rows) { r.differs = false; r.spread = null; for (const c of r.cells) c.marked = false; }
  report.rows = rows;
  report.differing = rows.filter((r) => r.differs).length;
  return report;
}
