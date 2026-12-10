// The shape of the part of the map a tool works on, and the terrain corners in it: one parser and one rasteriser for
// every tool that takes an area (sculpt_terrain, remove_objects, make_terrace, paint_slopes, line_rim_blockers, and the
// box and ellipse of the other ground tools through aitools.ts cornersIn).
//
// A box or an ellipse fills a rectangle (a region, or left, bottom, right and top). A polygon is the inside of three or
// more points (even-odd: a self-crossing polygon has holes where it crosses). A path is a band `width` wide along a line
// of two or more points, with round ends. Coordinates are world units.

import { distanceToLine, inArea, type Area } from "./area";

export type Point = [number, number];
export type ToolShape =
  | { kind: "box"; area: Area }
  | { kind: "ellipse"; area: Area }
  | { kind: "polygon"; points: Point[] }
  | { kind: "path"; points: Point[]; width: number };

export const SHAPE_KINDS = ["ellipse", "box", "polygon", "path"] as const;
/** The most points a polygon or path may have: each corner of the map is measured against every edge. */
export const MAX_SHAPE_POINTS = 500;

type Place = { width: number; height: number; offsetX: number; offsetY: number };
const TILE = 128;

const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n));

/** A list of points as a tool gave it, at least `least` of them; throws for anything else (a number past what a double
 *  holds, as JSON's 1e400, too: every distance to it would be NaN, which no "too far" test turns down). */
export function pointList(points: unknown, least: number, what = "points"): Point[] {
  if (!Array.isArray(points) || !points.every(isPoint)) throw new Error(`${what} must be a list of [x, y].`);
  if (points.length < least) throw new Error(`${what} needs at least ${least} [x, y].`);
  if (points.length > MAX_SHAPE_POINTS) throw new Error(`${what} has ${points.length} points; ${MAX_SHAPE_POINTS} is the most.`);
  return points.map((p) => [p[0], p[1]] as Point);
}

/** The shape a tool's arguments name: `shape` (ellipse, box, polygon or path), `points`, `width`, with the area the tool
 *  read (a region or a rectangle, null for none). Points without shape are a polygon, or a path when a width is given.
 *  Null when they name no area. Throws for a mix (points and a rectangle) or a shape without what it needs. */
export function shapeOf(args: { shape?: unknown; points?: unknown; width?: unknown }, area: Area | null): ToolShape | null {
  const { shape, points, width } = args;
  if (shape !== undefined && !SHAPE_KINDS.includes(shape as never)) throw new Error(`shape must be one of ${SHAPE_KINDS.join(", ")}.`);
  if (points === undefined) {
    if (shape === "polygon" || shape === "path") throw new Error(`shape ${shape} needs points: [[x, y], …]${shape === "path" ? " and a width" : ""}.`);
    if (width !== undefined) throw new Error("width is for a path: give points too.");
    return area ? { kind: shape === "box" ? "box" : "ellipse", area } : null;
  }
  if (area) throw new Error("Give points, or a region or rectangle (left, bottom, right, top), not both.");
  if (shape === "box" || shape === "ellipse") throw new Error(`shape ${shape} takes a region or a rectangle; points are for polygon or path.`);
  const path = shape === "path" || (shape === undefined && width !== undefined);
  if (!path) {
    if (width !== undefined) throw new Error("width is for a path (shape path); a polygon has none.");
    return { kind: "polygon", points: pointList(points, 3) };
  }
  if (typeof width !== "number" || !Number.isFinite(width) || !(width > 0)) throw new Error("A path needs a width above 0, in world units.");
  return { kind: "path", points: pointList(points, 2), width };
}

/** What a tool's answer and its undo step call a shape. */
export function shapeName(s: ToolShape): string {
  return s.kind === "polygon" ? "a polygon" : s.kind === "path" ? "a path" : s.area.name ?? "an area";
}

/** The rectangle a shape lies in. */
export function shapeBounds(s: ToolShape): Area {
  if (s.kind === "box" || s.kind === "ellipse") return { left: s.area.left, bottom: s.area.bottom, right: s.area.right, top: s.area.top };
  const pad = s.kind === "path" ? s.width / 2 : 0;
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const [x, y] of s.points) { left = Math.min(left, x); right = Math.max(right, x); bottom = Math.min(bottom, y); top = Math.max(top, y); }
  return { left: left - pad, right: right + pad, bottom: bottom - pad, top: top + pad };
}

/** Distance from a point to a polygon's outline (closed). */
function outlineDistance(points: readonly Point[], x: number, y: number): number {
  return distanceToLine(x, y, [...points, points[0]]);
}

/** Whether a point is inside a polygon (even-odd), or on its outline. */
function inPolygon(points: readonly Point[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside || outlineDistance(points, x, y) < 1e-6;
}

/** Whether a world point lies in a shape (its edge included). */
export function inShape(s: ToolShape, x: number, y: number): boolean {
  if (s.kind === "box") return inArea(x, y, s.area);
  if (s.kind === "ellipse") return boxReach(s.area, "ellipse", x, y) <= 1;
  if (s.kind === "path") return distanceToLine(x, y, s.points) <= s.width / 2;
  return inPolygon(s.points, x, y);
}

/** How far a point is from the middle of a box or ellipse: 0 there, 1 at its edge, more outside. */
function boxReach(area: Area, kind: "box" | "ellipse", x: number, y: number) {
  const dx = Math.abs(x - (area.left + area.right) / 2) / ((area.right - area.left) / 2);
  const dy = Math.abs(y - (area.bottom + area.top) / 2) / ((area.top - area.bottom) / 2);
  return kind === "ellipse" ? Math.hypot(dx, dy) : Math.max(dx, dy);
}

/** How far a point lies outside a shape, in world units: 0 inside or on its edge. An ellipse's is measured along the
 *  line to its middle. */
export function outsideDistance(s: ToolShape, x: number, y: number): number {
  if (s.kind === "box" || (s.kind === "ellipse" && !(s.area.right > s.area.left && s.area.top > s.area.bottom))) {
    const a = s.area, dx = Math.max(a.left - x, 0, x - a.right), dy = Math.max(a.bottom - y, 0, y - a.top);
    return Math.hypot(dx, dy);
  }
  if (s.kind === "ellipse") {
    const r = boxReach(s.area, "ellipse", x, y);
    if (r <= 1) return 0;
    return Math.hypot(x - (s.area.left + s.area.right) / 2, y - (s.area.bottom + s.area.top) / 2) * (1 - 1 / r);
  }
  if (s.kind === "path") return Math.max(0, distanceToLine(x, y, s.points) - s.width / 2);
  return inPolygon(s.points, x, y) ? 0 : outlineDistance(s.points, x, y);
}

/** The corner columns and rows a rectangle (grown by `pad` world units) can touch, clipped to the map; one more each
 *  side than rounding gives, so a corner on the edge is never lost to a rounding error (the tests decide). */
function cornerRange(t: Place, b: Area, pad: number) {
  const x0 = Math.max(0, Math.floor((b.left - pad - t.offsetX) / TILE) - 1), x1 = Math.min(t.width - 1, Math.ceil((b.right + pad - t.offsetX) / TILE) + 1);
  const y0 = Math.max(0, Math.floor((b.bottom - pad - t.offsetY) / TILE) - 1), y1 = Math.min(t.height - 1, Math.ceil((b.top + pad - t.offsetY) / TILE) + 1);
  // A NaN edge (a degenerate rectangle) walks nothing.
  return Number.isFinite(x0 + x1 + y0 + y1) ? { x0, x1, y0, y1 } : { x0: 0, x1: -1, y0: 0, y1: -1 };
}

/** The terrain corners in a shape (outside the map left out), each with its reach r: 0 in the middle, 1 at the edge.
 *  Box and ellipse: by the rectangle's middle and sides (the ground tools' rule since they had only these). Path: the
 *  distance from the line over half the width. Polygon: 1 less the distance to the outline over the deepest corner's.
 *  Rows from the south, west to east in each. */
export function shapeCorners(t: Place, s: ToolShape): { i: number; r: number }[] {
  const out: { i: number; r: number }[] = [];
  const { x0, x1, y0, y1 } = cornerRange(t, shapeBounds(s), 0);
  const inside: { i: number; d: number }[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * t.width + x, wx = t.offsetX + x * TILE, wy = t.offsetY + y * TILE;
      if (s.kind === "box" || s.kind === "ellipse") {
        const r = boxReach(s.area, s.kind, wx, wy);
        if (r <= 1) out.push({ i, r });
      } else if (s.kind === "path") {
        const r = distanceToLine(wx, wy, s.points) / (s.width / 2);
        if (r <= 1) out.push({ i, r });
      } else if (inPolygon(s.points, wx, wy)) inside.push({ i, d: outlineDistance(s.points, wx, wy) });
    }
  }
  if (s.kind !== "polygon") return out;
  const deepest = inside.reduce((m, c) => Math.max(m, c.d), 0);
  return inside.map(({ i, d }) => ({ i, r: deepest > 0 ? 1 - d / deepest : 1 }));
}

/** The terrain corners within `reach` world units of a shape, inside it too (d 0), with their distance outside it. */
export function cornersNear(t: Place, s: ToolShape, reach: number): { i: number; d: number }[] {
  const out: { i: number; d: number }[] = [];
  const { x0, x1, y0, y1 } = cornerRange(t, shapeBounds(s), reach);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = outsideDistance(s, t.offsetX + x * TILE, t.offsetY + y * TILE);
      if (d <= reach) out.push({ i: y * t.width + x, d });
    }
  }
  return out;
}

/** A shape's twin: the map turned half round its middle. */
export function twinShape(s: ToolShape, t: Place): ToolShape {
  const sx = 2 * t.offsetX + (t.width - 1) * TILE, sy = 2 * t.offsetY + (t.height - 1) * TILE;
  if (s.kind === "box" || s.kind === "ellipse") {
    const a = s.area;
    return { kind: s.kind, area: { left: sx - a.right, right: sx - a.left, bottom: sy - a.top, top: sy - a.bottom, ...(a.name ? { name: `${a.name}'s twin` } : {}) } };
  }
  const points = s.points.map(([x, y]) => [sx - x, sy - y] as Point);
  return s.kind === "path" ? { kind: "path", points, width: s.width } : { kind: "polygon", points };
}

/** A ground change made in a shape and, with `mirror`, in its twin too, as one change: the corners of both. */
export function withTwinShape<T extends Place>(mirror: unknown, s: ToolShape, change: (t: T, s: ToolShape) => number[]): (t: T) => number[] {
  if (mirror !== undefined && typeof mirror !== "boolean") throw new Error("mirror must be true or false.");
  return (t) => (mirror === true ? [...new Set([...change(t, s), ...change(t, twinShape(s, t))])] : change(t, s));
}
