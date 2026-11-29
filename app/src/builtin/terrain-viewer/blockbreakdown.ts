// explain_open_ground: what keeps units off the ground of a map or a rectangle, cell by cell and by cause, so a
// check_melee finding about open ground (or a path that doesn't go) can be answered with "trees here, cliffs there".

import { BLOCKED, NO_WALK } from "../../lib/terrain/pathing";
import type { Terrain } from "../../lib/terrain/w3e";
import { groundKind } from "./aitools";

export const CAUSES = ["open", "cliffs", "water", "ground", "destructables", "doodads", "border"] as const;
export type Cause = (typeof CAUSES)[number];

/** What each cause means, for the answer. */
export const CAUSE_TEXT: Record<Cause, string> = {
  open: "walkable, nothing in the way",
  cliffs: "cliff walls (the tile's corners lie on different levels)",
  water: "deep water, or water over its whole tile",
  ground: "other unwalkable ground (a tile that can't be walked on, the pathing map's edge)",
  destructables: "destructables: trees, rocks, gates (standing ones, bridges don't count)",
  doodads: "doodads and buildings that stand in the way (units and items are walked round, so they aren't counted)",
  border: "past the playable map, or painted Boundary",
};

export interface BreakdownInput {
  terrain: Terrain;
  /** The pathing map's cells, row 0 in the south. */
  pathing: { cells: Uint8Array; width: number; height: number };
  /** Per cell, 1 where a doodad or building stands in the way, and where a destructable does. */
  standing: Uint8Array;
  destructables: Uint8Array;
  /** Whether a place is past the playable map or on Boundary. */
  outside: (x: number, y: number) => boolean;
}

/** The cause of one cell, the ground's first: a tree on a cliff is the cliff's. */
export function causeOf(f: BreakdownInput, i: number): Cause {
  const { terrain: t, pathing: p } = f;
  const x = t.offsetX + ((i % p.width) + 0.5) * 32, y = t.offsetY + (Math.floor(i / p.width) + 0.5) * 32;
  if (f.outside(x, y)) return "border";
  if (p.cells[i] & NO_WALK) {
    if (groundKind(t, x, y) === "water" || (!(p.cells[i] & BLOCKED) && groundKind(t, x, y) !== "land")) return "water";
    return onCliff(t, x, y) ? "cliffs" : "ground";
  }
  if (f.destructables[i]) return "destructables";
  if (f.standing[i]) return "doodads";
  return "open";
}

/** Whether the tile under a place has corners on different cliff levels. */
function onCliff(t: Terrain, x: number, y: number): boolean {
  const tx = Math.min(t.width - 2, Math.max(0, Math.floor((x - t.offsetX) / 128))), ty = Math.min(t.height - 2, Math.max(0, Math.floor((y - t.offsetY) / 128)));
  const levels = [[tx, ty], [tx + 1, ty], [tx, ty + 1], [tx + 1, ty + 1]].map(([cx, cy]) => t.corners[cy * t.width + cx].layer);
  return levels.some((l) => l !== levels[0]);
}

export type Counts = Record<Cause, number>;
const empty = (): Counts => ({ open: 0, cliffs: 0, water: 0, ground: 0, destructables: 0, doodads: 0, border: 0 });
export interface Area { left: number; bottom: number; right: number; top: number }

/** The cells of `area` by cause, and (`rows` × `cols` > 1) of each part of it the same way. */
export function blockBreakdown(f: BreakdownInput, area: Area, rows = 1, cols = 1) {
  const { terrain: t, pathing: p } = f;
  const x0 = Math.max(0, Math.floor((area.left - t.offsetX) / 32)), x1 = Math.min(p.width, Math.ceil((area.right - t.offsetX) / 32));
  const y0 = Math.max(0, Math.floor((area.bottom - t.offsetY) / 32)), y1 = Math.min(p.height, Math.ceil((area.top - t.offsetY) / 32));
  const total = empty();
  const parts = Array.from({ length: rows * cols }, () => empty());
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const cause = causeOf(f, y * p.width + x);
    total[cause]++;
    const col = Math.min(cols - 1, Math.floor(((x - x0) / (x1 - x0)) * cols)), row = Math.min(rows - 1, Math.floor(((y - y0) / (y1 - y0)) * rows));
    parts[row * cols + col][cause]++;
  }
  const percent = (c: Counts) => {
    const n = CAUSES.reduce((s, k) => s + c[k], 0);
    return { cells: n, counts: c, percent: Object.fromEntries(CAUSES.map((k) => [k, n ? Math.round((c[k] / n) * 1000) / 10 : 0])) as Counts };
  };
  const w = (x1 - x0) * 32, h = (y1 - y0) * 32, left = t.offsetX + x0 * 32, bottom = t.offsetY + y0 * 32;
  return {
    area: { left, bottom, right: left + w, top: bottom + h },
    ...percent(total),
    ...(rows * cols > 1 ? { parts: parts.map((c, i) => {
      const row = Math.floor(i / cols), col = i % cols;
      return { area: { left: Math.round(left + (w * col) / cols), bottom: Math.round(bottom + (h * row) / rows), right: Math.round(left + (w * (col + 1)) / cols), top: Math.round(bottom + (h * (row + 1)) / rows) }, ...percent(c) };
    }) } : {}),
  };
}
