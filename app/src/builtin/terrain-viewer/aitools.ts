// What the MCP tools work out for placing things and looking at a map. No editor state in here:
// a tool passes what it read, and `random` so that tests can repeat a result.

import { checkMirror, mirroredChange, mirrorOn, mirrorSums } from "../../lib/terrain/mirrorcentre";
import { NO_BUILD, NO_WALK, NO_WATER } from "../../lib/terrain/pathing";
import { addNoise, erode } from "../../lib/terrain/heightmap";
import { distanceToLine, inArea, type Area } from "../../lib/terrain/area";
import { diagonalStepBlock, dryIfAbove, matchCliffTypes, MAX_CLIFF_TYPES, rampClick, toggleRamp } from "../../lib/terrain/cliffs";
import { specialsAfterCliffs, type SpecialTexture } from "../../lib/terrain/specialfit";
import { flattenWaterRim } from "../../lib/terrain/waterrim";
import { shapeCorners, type ToolShape } from "../../lib/terrain/shapes";
import { fillBasin, fillSurface, levelFor, nearestWaterLevel, shiftBody, spreadWater, waterBody } from "../../lib/terrain/watertools";
import { defaultCliffToAdd, weDefaultCliffType, type CliffLook } from "./cliffs";
import { groundLimitText } from "./limits";
import { variationText } from "./values";
import { savedLife } from "./doodadrules";
import { doodadGround } from "./objheights";
import { maxGroundTiles, drawnGroundTiles, paintSlot, groundFits, groundHeight, heightAt, onBoundary, randomVariation, setGroundHeight, setLayer, setWaterLevel, settleDrawnList, waterLevelAt, waterLevelWanted, waterOffsetOf, WATER_OFFSET, type Terrain } from "../../lib/terrain/w3e";

const TILE = 128;
/** The longest side of a text map, in characters. */
const MAP_SIZE = 64;

/** The most spots a tool's layout may have: more can't be placed anyway (placeObjects takes a few thousand), and
 *  working them out would hang the app or run it out of memory (a tiny spacing, an area far past the map). */
export const MAX_SPOTS = 1_000_000;

/** Refuses a layout of `count` spots past MAX_SPOTS (and one that can't be counted), before any is made. */
function refuseTooMany(count: number) {
  if (!(count <= MAX_SPOTS)) throw new Error(`Nothing was done: that makes ${Number.isFinite(count) ? Math.round(count) : "endless"} spots, and ${MAX_SPOTS} is the most. Give a smaller area or line, or a larger spacing.`);
}

/** Spots on a jittered grid, like the Scatter brush, on the pathing grid. The outer part of an
 *  ellipse thins out, so a forest doesn't end in a line. With `within` (the whole map) only the grid near it is
 *  walked: a spot further out can't stand anywhere. Inside it the spots are the same as without it. */
export function scatterSpots(area: Area, spacing: number, shape: Shape, random: () => number, within?: Area) {
  const out: { x: number; y: number }[] = [];
  const cx = (area.left + area.right) / 2, cy = (area.bottom + area.top) / 2;
  const rx = (area.right - area.left) / 2, ry = (area.top - area.bottom) / 2;
  /** The first grid line at or a spacing before `near`, from `low` on. */
  const firstFrom = (low: number, near: number | undefined) => {
    const first = low + spacing / 2, skip = near === undefined ? 0 : Math.max(0, Math.floor((near - spacing - first) / spacing));
    return skip ? first + skip * spacing : first;
  };
  const x0 = firstFrom(area.left, within?.left), y0 = firstFrom(area.bottom, within?.bottom);
  const x1 = within ? Math.min(area.right, within.right + spacing) : area.right, y1 = within ? Math.min(area.top, within.top + spacing) : area.top;
  refuseTooMany(Math.max(0, Math.ceil((x1 - x0) / spacing)) * Math.max(0, Math.ceil((y1 - y0) / spacing)));
  for (let gy = y0; gy < y1; gy += spacing) {
    for (let gx = x0; gx < x1; gx += spacing) {
      const x = Math.round((gx + (random() - 0.5) * spacing * 0.6) / 32) * 32;
      const y = Math.round((gy + (random() - 0.5) * spacing * 0.6) / 32) * 32;
      if (!inArea(x, y, area)) continue;
      if (shape === "ellipse") {
        const r = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (r > 1 || (r > 0.7 && random() > (1 - r) / 0.3)) continue;
      }
      out.push({ x, y });
    }
  }
  return out;
}

export interface Dressing { facing?: number; scale?: number; scaleRange?: [number, number]; variation?: number }
interface Look { numVar: number; randScale: boolean; minScale: number; maxScale: number; fixedRot: number | null }
interface Dressed { variation: number; angle: number; scale: [number, number, number] }

/** What makes placed objects differ. What's asked for wins; with `vary` the rest is random within
 *  what the object's type allows, as the Scatter brush does. */
export function dress(e: Dressed, look: Look | null, asked: Dressing, vary: boolean, random: () => number) {
  const variations = look?.numVar ?? 1;
  // A variation the type hasn't got is refused (placedValueProblem checks it first), not moved to its last one.
  if (asked.variation !== undefined && !(Number.isInteger(asked.variation) && asked.variation >= 0 && asked.variation < variations)) throw new Error(variationText(variations));
  if (asked.scaleRange) {
    const k = asked.scaleRange[0] + random() * (asked.scaleRange[1] - asked.scaleRange[0]);
    e.scale = [k, k, k];
  }
  if (asked.variation !== undefined) e.variation = asked.variation;
  else if (vary && variations > 1) e.variation = Math.floor(random() * variations);
  const degrees = look?.fixedRot ?? asked.facing;
  if (degrees !== undefined && degrees !== null) e.angle = (degrees * Math.PI) / 180;
  else if (vary) e.angle = random() * Math.PI * 2;
  if (asked.scale !== undefined) e.scale = [asked.scale, asked.scale, asked.scale];
  else if (!asked.scaleRange && vary && look?.randScale && look.maxScale > look.minScale) {
    const k = look.minScale + random() * (look.maxScale - look.minScale);
    e.scale = [k, k, k];
  }
}

interface Pathing { cells: Uint8Array; width: number; height: number }

/** A text map of an area: rows from the north, one character for `step` tiles. */
export function textMap(t: Terrain, p: Pathing, area: Area) {
  const tiles = Math.ceil(Math.max(area.right - area.left, area.top - area.bottom) / TILE);
  const step = Math.max(1, Math.ceil(tiles / MAP_SIZE)), size = step * TILE;
  const x0 = Math.floor((area.left - t.offsetX) / size) * size + t.offsetX;
  const y0 = Math.floor((area.bottom - t.offsetY) / size) * size + t.offsetY;
  const symbol = (wx: number, wy: number) => {
    let free = 0, walk = 0, water = 0, blocked = 0;
    for (let cy = (wy - t.offsetY) / 32; cy < (wy + size - t.offsetY) / 32; cy++) {
      for (let cx = (wx - t.offsetX) / 32; cx < (wx + size - t.offsetX) / 32; cx++) {
        if (cx < 0 || cy < 0 || cx >= p.width || cy >= p.height) continue;
        const c = p.cells[cy * p.width + cx];
        if (!(c & NO_WATER)) water++;
        else if (c & NO_WALK) blocked++;
        else if (c & NO_BUILD) walk++;
        else free++;
      }
    }
    // A tree covers a sixteenth of a tile, so anything blocked at all shows.
    const most = Math.max(free, walk, water);
    return !most && !blocked ? " " : blocked ? "#" : most === water ? "~" : most === walk ? "," : ".";
  };
  const rows: string[] = [];
  for (let wy = y0 + Math.floor((area.top - y0 - 1) / size) * size; wy >= y0; wy -= size) {
    let row = "";
    for (let wx = x0; wx < area.right; wx += size) row += symbol(wx, wy);
    rows.push(row);
  }
  return { left: x0, top: y0 + (rows.length * size), cellSize: size, rows };
}

export type Shape = "ellipse" | "box";

/** Numbers in 0..1 from a seed: the same seed gives the same layout. */
export function seededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A tool's area as a shape: `area` itself when it is one (a polygon or a path, lib/terrain/shapes.ts), else the
 *  rectangle with `shape`. */
const asShape = (area: Area | ToolShape, shape: Shape): ToolShape => ("kind" in area ? area : { kind: shape, area });

/** The corners of an area that aren't the map's unplayable boundary, with their reach (0 in the middle, 1 at the
 *  edge): the shared rasteriser (shapes.ts shapeCorners). */
function cornersIn(t: Terrain, area: Area | ToolShape, shape: Shape) {
  return shapeCorners(t, asShape(area, shape)).filter(({ i }) => !t.corners[i].boundary);
}

/** A cliff type of the game (CliffTypes.slk) and the ground tile it belongs to; with its model folder and texture,
 *  the tileset's default cliff type can be told (tilesetDefaultCliff, set_water's). */
export interface CliffKind { cliffID: string; groundTile: string; upperTile?: string; cliffModelDir?: string; texFile?: string }

/** Remembers which corners shared terrain code changed. */
class Touched {
  readonly corners = new Set<number>();
  touch(_t: Terrain, i: number) { this.corners.add(i); }
}

/** What a corner's cliff type number means: the ground tile of each entry of the w3e's cliff list (see cliffList),
 *  "" for one the game doesn't define. */
function cliffGrounds(t: Terrain, kinds: readonly CliffKind[]) {
  return t.cliffTiles.map((id) => kinds.find((k) => k.cliffID === id)?.groundTile ?? "");
}

/** Cliffs next to changed corners take the type of their ground, as after a brush stroke. All the
 *  corners changed, those of the cliffs included. `own`: the tileset's own ground list (see groundSlot). */
export function withCliffTypes(t: Terrain, changed: number[], kinds: readonly CliffKind[], cliffTile?: string, own?: readonly string[], stamp?: ReadonlySet<number>) {
  const grounds = cliffGrounds(t, kinds), log = new Touched();
  for (const i of changed) log.corners.add(i);
  let fixed: number | undefined;
  if (cliffTile !== undefined) {
    if (kinds.some((k) => k.groundTile === cliffTile)) { cliffSlot(t, cliffTile, kinds, own); grounds.splice(0, grounds.length, ...cliffGrounds(t, kinds)); }
    fixed = grounds.indexOf(cliffTile);
    if (fixed < 0) throw new Error(`"${cliffTile}" has no cliff. The map's cliffs are those of: ${grounds.filter((g) => g).join(", ") || "none"}. list_ground_tiles marks the tiles that have one.`);
    if (fixed >= MAX_CLIFF_TYPES) throw new Error(`"${cliffTile}"'s cliff is entry ${fixed} of the map's cliff list, but a corner can name only the first ${MAX_CLIFF_TYPES} (0 to ${MAX_CLIFF_TYPES - 1}). Use the cliff of one of: ${grounds.slice(0, MAX_CLIFF_TYPES).filter((g) => g).join(", ")}.`);
  }
  matchCliffTypes(t, stamp ? [...changed, ...stamp] : changed, grounds, log, fixed, stamp);
  return [...log.corners];
}

/** The corners a cliff tool's area types whether or not a cliff touches them, as the editor's cliff brush types the
 *  corners of its stencil round each stamp (lib/terrain/cliffs.ts cliffTypeStencil): the area's corners and the 3×3
 *  round each, which is that stencil's rule for every brush shape the editor has no measured table for. */
export function cliffStamp(t: Terrain, inside: readonly { i: number }[]): Set<number> {
  const out = new Set<number>();
  for (const { i } of inside) {
    const x = i % t.width, y = Math.floor(i / t.width);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (x + dx >= 0 && y + dy >= 0 && x + dx < t.width && y + dy < t.height) out.add((y + dy) * t.width + x + dx);
    }
  }
  return out;
}

/** Takes away the whole ramp a corner belongs to: part of one is no way up. The corners go on `changed`. */
function dropRamp(t: Terrain, i: number, changed: number[]) {
  if (!t.corners[i].ramp) return;
  const todo = [i];
  while (todo.length) {
    const k = todo.pop() as number;
    if (!t.corners[k]?.ramp) continue;
    t.corners[k].ramp = false;
    changed.push(k);
    const x = k % t.width;
    todo.push(...(x > 0 ? [k - 1] : []), ...(x < t.width - 1 ? [k + 1] : []), k - t.width, k + t.width);
  }
}

/** The corner nearest the middle of those given. */
const middleOf = (corners: readonly { i: number; r: number }[]) => corners.reduce((a, b) => (b.r < a.r ? b : a));

/** Brings the ground of an area to one cliff level: `level`, or `by` levels from where the middle
 *  of the area is. The changed corners, with their ramps gone: a ramp needs the levels it was
 *  built on. */
export function setCliffs(t: Terrain, area: Area, shape: Shape, target: { level?: number; by?: number }, kinds: readonly CliffKind[], cliffTile?: string, own?: readonly string[]) {
  const inside = cornersIn(t, area, shape);
  if (!inside.length) throw new Error("That area has no ground in the map.");
  const level = target.level ?? t.corners[middleOf(inside).i].layer + (target.by ?? 0);
  if (level < 0 || level > 15) throw new Error(`Cliff levels go from 0 to 15, and this would be ${level}.`);
  return toLevels(t, inside, () => level, kinds, cliffTile, own);
}

/** setCliffs' change: each corner of `inside` to its own level. */
function toLevels(t: Terrain, inside: readonly { i: number }[], levelOf: (i: number) => number, kinds: readonly CliffKind[], cliffTile?: string, own?: readonly string[]) {
  const changed: number[] = [];
  for (const { i } of inside) {
    const c = t.corners[i], level = levelOf(i);
    if (c.layer === level) continue;
    setLayer(c, level);
    dropRamp(t, i, changed);
    changed.push(i);
  }
  // The corners round the area take the cliff type too, cliff or not, and also where no level moved, as under the
  // editor's cliff brush (cliffStamp).
  const all = withCliffTypes(t, changed, kinds, cliffTile, own, cliffStamp(t, inside));
  // Ground raised over its water dries, as with the cliff brushes (dryAboveWater).
  for (const i of changed) dryIfAbove(t, i, () => {});
  return all;
}

/** What a character of set_ground_grid stands for: a ground tile, or a cliff level. */
export type GridValue = string | number;
/** The most characters a grid may have, along either side. */
const MAX_GRID = 512;

/** set_ground_grid's rows as places (world units, on the corners) with what each gets. Row 0 is the north and character 0
 *  the west, as terrain_info's map and heights are; the first character's north-west corner is at `left`, `top`, and
 *  each covers `cellSize` east and south. A space, and a dot the legend doesn't name, leave the ground as it is. */
export function gridPlaces(args: { rows?: unknown; legend?: unknown; left?: unknown; top?: unknown; cellSize?: unknown }): { points: [number, number][]; values: GridValue[] } {
  const { rows, legend, left, top } = args, size = args.cellSize ?? TILE;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_GRID || !rows.every((r) => typeof r === "string" && r.length <= MAX_GRID)) throw new Error(`rows must be 1 to ${MAX_GRID} strings of up to ${MAX_GRID} characters, from the north.`);
  if (typeof left !== "number" || typeof top !== "number" || left % TILE || top % TILE) throw new Error(`left and top must be multiples of ${TILE}: the corner the first character starts at (north-west).`);
  if (typeof size !== "number" || !(size >= TILE && size <= 4096) || size % TILE) throw new Error(`cellSize must be a multiple of ${TILE}, up to 4096.`);
  if (!legend || typeof legend !== "object" || Array.isArray(legend) || !Object.keys(legend).length) throw new Error('legend must say what each character is, like { "g": "Lgrs", "3": 3 }.');
  const means = new Map(Object.entries(legend as Record<string, unknown>));
  for (const [k, v] of means) {
    if ([...k].length !== 1 || k.length !== 1) throw new Error(`legend: "${k}" must be one character.`);
    if (!(typeof v === "string" && v.length === 4) && !(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 15)) throw new Error(`legend "${k}" must be a ground tile of four characters, like "Lgrs", or a cliff level from 0 to 15.`);
  }
  const points: [number, number][] = [], values: GridValue[] = [], per = size / TILE;
  for (const [r, row] of (rows as string[]).entries()) {
    for (let c = 0; c < row.length; c++) {
      const v = means.get(row[c]) as GridValue | undefined;
      if (v === undefined) {
        if (row[c] === " " || row[c] === ".") continue;
        throw new Error(`rows[${r}] has "${row[c]}" (character ${c + 1}), which legend doesn't name.`);
      }
      for (let b = 0; b < per; b++) for (let a = 0; a < per; a++) {
        points.push([left + (c * per + a) * TILE, top - (r * per + b) * TILE]);
        values.push(v);
      }
      refuseTooMany(points.length);
    }
  }
  if (!points.length) throw new Error("rows names no ground to change.");
  return { points, values };
}

/** set_ground_grid: each place (gridPlaces) gets its tile or cliff level, levels first. Places off the map and on its
 *  unplayable boundary are left out. The changed corners. */
export function setGroundGrid(t: Terrain, points: readonly (readonly [number, number])[], values: readonly GridValue[], kinds: readonly CliffKind[], random: () => number, cliffTile?: string, own?: readonly string[]) {
  const levels = new Map<number, number>(), tiles = new Map<number, string>();
  points.forEach(([x, y], k) => {
    const cx = Math.round((x - t.offsetX) / TILE), cy = Math.round((y - t.offsetY) / TILE), i = cy * t.width + cx, v = values[k];
    if (cx < 0 || cy < 0 || cx >= t.width || cy >= t.height || t.corners[i].boundary) return;
    if (typeof v === "number") levels.set(i, v); else tiles.set(i, v);
  });
  if (!levels.size && !tiles.size) throw new Error("That grid has no ground in the map.");
  const all = new Set<number>(levels.size ? toLevels(t, [...levels.keys()].map((i) => ({ i })), (i) => levels.get(i)!, kinds, cliffTile, own) : []);
  const slots = new Map<string, number>(), painted: number[] = [];
  for (const [i, tile] of tiles) {
    let slot = slots.get(tile);
    if (slot === undefined) slots.set(tile, slot = groundSlot(t, tile, kinds, own));
    const c = t.corners[i];
    if (c.texture === slot) continue;
    c.texture = slot;
    c.variation = randomVariation(random);
    painted.push(i);
  }
  if (painted.length) for (const i of withCliffTypes(t, painted, kinds)) all.add(i);
  return [...all];
}

/** Gives the cliffs of an area the look of a ground tile's cliff, adding that tile to the map's list
 *  if needed: any tileset's cliffs work. The changed corners. */
export function setCliffType(t: Terrain, area: Area, shape: Shape, tile: string, kinds: readonly CliffKind[], own?: readonly string[]) {
  const inside = cornersIn(t, area, shape);
  if (!inside.length) throw new Error("That area has no ground in the map.");
  if (!kinds.some((k) => k.groundTile === tile)) throw new Error(`"${tile}" has no cliff. list_ground_tiles marks the tiles that have one.`);
  cliffSlot(t, tile, kinds, own);
  const grounds = cliffGrounds(t, kinds), log = new Touched(), type = grounds.indexOf(tile);
  if (type >= MAX_CLIFF_TYPES) throw new Error(`"${tile}"'s cliff is entry ${type} of the map's cliff list, but a corner can name only the first ${MAX_CLIFF_TYPES} (0 to ${MAX_CLIFF_TYPES - 1}). Use the cliff of one of: ${grounds.slice(0, MAX_CLIFF_TYPES).filter((g) => g).join(", ")}.`);
  // Cliff or not, with the corners round the area, as the editor's cliff brush types its stencil (cliffStamp).
  const stamp = cliffStamp(t, inside);
  matchCliffTypes(t, stamp, grounds, log, type, stamp);
  return [...log.corners];
}

export type WaterMode = "shallow" | "deep" | "dry" | "ford" | "lake" | "spread";

/** The corner nearest a world point; refused outside the map. */
function cornerAt(t: Terrain, x: number, y: number): number {
  const cx = Math.round((x - t.offsetX) / 128), cy = Math.round((y - t.offsetY) / 128);
  if (!(cx >= 0 && cy >= 0 && cx < t.width && cy < t.height)) throw new Error(`${x}, ${y} is outside the map.`);
  return cy * t.width + cx;
}

/** fill_basin: the painter's Fill at a world point (lib/terrain/watertools.ts fillBasin), the surface `surface` or the
 *  water there or the ground plus `depth`. Throws why when it would fill nothing or too much. The changed corners. */
export function fillBasinAt(t: Terrain, x: number, y: number, opts: { surface?: number; depth: number; limit: number }): number[] {
  const i = cornerAt(t, x, y);
  const level = levelFor(t, fillSurface(t, i, opts.depth, opts.surface));
  if (typeof level === "string") throw new Error(level);
  const r = fillBasin(t, i, level, () => {}, opts.limit);
  if ("refused" in r) throw new Error(r.refused);
  return r.changed;
}

/** water_level: the painter's Water + and Water − at a world point: the body of water there moves by `by` world units
 *  (rounded to the stored quarter units). Throws why when refused. The changed corners. */
export function shiftWaterAt(t: Terrain, x: number, y: number, by: number, limit: number): number[] {
  const r = shiftBody(t, waterBody(t, cornerAt(t, x, y)), Math.round(by * 4), () => {}, limit);
  if ("refused" in r) throw new Error(r.refused);
  return r.changed;
}

/** Depth in the middle of sloped water. Units walk through up to 52 (the game's limit in this app's
 *  pathing); 38 is what the game's shallow water has, 102 the usual depth of Echo Isles' sea. */
const SLOPED_DEPTH = { ford: 38, lake: 102 } as const;
/** How far in from its rim, as part of the way to the middle, a slope takes to reach full depth. */
const BANK = 0.45;
/** The deepest water a unit wades through in this app's pathing (see SLOPED_DEPTH). */
const WADE_LIMIT = 52;

/** Corners within `width` of a line, as cornersIn gives them: r is 0 on the line, 1 at its edge. */
function cornersAlong(t: Terrain, points: readonly [number, number][], width: number) {
  const out: { i: number; r: number }[] = [];
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      const i = y * t.width + x, r = distanceToLine(t.offsetX + x * TILE, t.offsetY + y * TILE, points) / (width / 2);
      if (r <= 1 && !t.corners[i].boundary) out.push({ i, r });
    }
  }
  return out;
}

/** Water with no cliff around it, as real maps mostly have: on one cliff level, the ground slopes
 *  down under the surface, so units can walk in. The surface goes by dry ground, or by water that's
 *  there already. Ground only goes down, except that a ford's bed comes up out of water too deep to wade. Corners on other cliff levels stay. */
function slopedWater(t: Terrain, inside: readonly { i: number; r: number }[], depth: number, raiseDeep = false) {
  const offset = waterOffsetOf(t);
  const showing = inside.filter(({ i }) => t.corners[i].hasWater && t.corners[i].water > t.corners[i].height);
  const from = t.corners[middleOf(inside).i];
  const rawSurface = showing.length ? t.corners[middleOf(showing).i].water : from.height - 8;
  const level = waterLevelAt(rawSurface, offset);
  // Use the actual quantized surface when it fits 14 bits, and slope from its bank (`surface + 8`) rather than
  // each corner's current height, so running ford or lake again over the same place changes nothing.
  const surface = level === waterLevelWanted(rawSurface, offset) ? (level - 0x2000) / 4 - offset : rawSurface;
  const top = surface + 8, bottom = surface - depth, changed: number[] = [];
  const grounds = inside.filter(({ i }) => t.corners[i].layer === from.layer).map(({ i, r }) => {
    const c = t.corners[i];
    const k = Math.min(1, (1 - r) / BANK), s = k * k * (3 - 2 * k);
    const target = top + (bottom - top) * s;
    // A ford over water that is too deep to wade (more than units walk through) brings its bed up to the ford's depth;
    // shallower water and dry ground only ever go down, so running it again over a ford changes nothing.
    const tooDeep = raiseDeep && c.hasWater && c.water > c.height && c.water - c.height > WADE_LIMIT;
    return { i, ground: target < c.height || (tooDeep && target > c.height) ? target - (c.layer - 2) * TILE : null };
  });
  refuseGroundPast(grounds.flatMap((g) => (g.ground === null ? [] : [g.ground])));
  for (const { i, ground } of grounds) {
    const c = t.corners[i];
    const before = c.rawHeight, beforeWater = c.rawWater, wet = c.hasWater;
    if (ground !== null) setGroundHeight(c, ground);
    dropRamp(t, i, changed);
    setWaterLevel(c, level, offset);
    if (c.rawHeight !== before || !wet || (c.rawWater & 0x3fff) !== (beforeWater & 0x3fff)) changed.push(i);
  }
  return changed;
}

/** Validates the arguments of MCP `set_water`: refuses mixing `points` with a `region` or rectangle,
 *  or a `region` with a rectangle. */
export function checkWaterArgs(args: Record<string, unknown>): { mode: WaterMode; points?: [number, number][]; width: number } {
  const { mode, points, width } = args;
  if (mode !== "ford" && mode !== "lake" && mode !== "shallow" && mode !== "deep" && mode !== "dry" && mode !== "spread") {
    throw new Error("mode must be ford, lake, shallow, deep, dry or spread.");
  }
  if (args.surface !== undefined && !(mode === "spread" && typeof args.surface === "number" && Number.isFinite(args.surface))) {
    throw new Error("surface is a number, for mode spread.");
  }
  const hasPoints = points !== undefined;
  const hasRegion = args.region !== undefined;
  const hasBox = [args.left, args.bottom, args.right, args.top].some((v) => v !== undefined);
  if (hasPoints && (hasRegion || hasBox)) {
    throw new Error("Give points, or a region or rectangle (left, bottom, right, top), not both.");
  }
  if (hasRegion && hasBox) {
    throw new Error("Give a region, or left, bottom, right and top, not both.");
  }
  if (hasPoints && !(Array.isArray(points) && points.length >= 2 && points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n))))) {
    throw new Error("points must be at least two [x, y].");
  }
  if (width !== undefined && !(typeof width === "number" && Number.isFinite(width) && width >= 128)) {
    throw new Error("width must be at least 128.");
  }
  return { mode, points: hasPoints ? (points as [number, number][]) : undefined, width: typeof width === "number" ? width : 384 };
}

/** Puts water on an area or along a line. `ford` and `lake` slope in with no cliff around them.
 *  `shallow` and `deep` are the brushes': the ground one or two levels down, the surface just below
 *  where the ground was, so a cliff goes all round. They go by dry ground in the area, so widening
 *  a lake keeps its surface. `dry` only takes the water away: the ground stays down. The changed corners. */
export function setWater(t: Terrain, place: Area | { points: readonly [number, number][]; width: number }, shape: Shape, mode: WaterMode, kinds: readonly CliffKind[], spreadSurface?: number) {
  const inside = "points" in place ? cornersAlong(t, place.points, place.width) : cornersIn(t, place, shape);
  if (!inside.length) throw new Error("That area has no ground in the map.");
  if (mode === "ford" || mode === "lake") return slopedWater(t, inside, SLOPED_DEPTH[mode], mode === "ford");
  if (mode === "spread") {
    // The painter's Spread Water (lib/terrain/watertools.ts): the surface given, else the water nearest the middle.
    const m = middleOf(inside).i;
    const level = spreadSurface !== undefined ? levelFor(t, spreadSurface) : nearestWaterLevel(t, m % t.width, Math.floor(m / t.width));
    if (level === null) throw new Error("The map has no water to spread: give surface (the water's world height).");
    if (typeof level === "string") throw new Error(level);
    return spreadWater(t, inside.map(({ i }) => i), level, () => {});
  }
  const changed: number[] = [];
  if (mode === "dry") {
    for (const { i } of inside) if (t.corners[i].hasWater) { t.corners[i].hasWater = false; changed.push(i); }
    return changed;
  }
  const dry = inside.filter(({ i }) => !t.corners[i].hasWater);
  const from = t.corners[middleOf(dry.length ? dry : inside).i];
  const layer = dry.length ? from.layer - (mode === "deep" ? 2 : 1) : from.layer;
  if (layer < 0) throw new Error(`The ground here is at cliff level ${from.layer}, too low for ${mode} water. Raise it with set_cliff_level first.`);
  const surface = dry.length ? waterLevelAt(from.height - WATER_OFFSET) : from.rawWater & 0x3fff;
  const all = new Set(inside.map(({ i }) => i));
  const wet = inside.map(({ i }) => i).filter((i) => { const c = t.corners[i]; return !(c.layer === layer && c.hasWater && (c.rawWater & 0x3fff) === surface); });
  changed.push(...flattenWaterRim(t, wet, all, () => {}));
  const own = new Set<number>();
  for (const { i } of inside) {
    const c = t.corners[i];
    if (c.layer === layer && c.hasWater && (c.rawWater & 0x3fff) === surface) continue;
    setLayer(c, layer);
    dropRamp(t, i, changed);
    setWaterLevel(c, surface, waterOffsetOf(t));
    changed.push(i);
    own.add(i);
  }
  if (!changed.length) return changed;
  // As the World Editor's Shallow and Deep brushes (tools.ts retypeCliffs): the palette's default cliff type, on the
  // corners turned into water too, not only on the cliffs round them.
  const fixed = waterCliffType(t, kinds), log = new Touched();
  for (const i of changed) log.corners.add(i);
  matchCliffTypes(t, changed, cliffGrounds(t, kinds), log, fixed, own);
  return [...log.corners];
}

/** What terrain_screenshot says of textures its view couldn't read (OpenedEditor.missingTextures): those placed objects
 *  use, up to ten, with the objects' types, so nobody has to find out by trial which of them looks wrong. "" for none. */
export function missingTextureNote(missing: readonly { texture: string; error: string; ids: string[] }[]): string {
  const used = missing.filter((m) => m.ids.length);
  if (!used.length) return "";
  const each = used.slice(0, 10).map((m) => `${m.texture} (used by ${m.ids.slice(0, 10).join(", ")}${m.ids.length > 10 ? ` and ${m.ids.length - 10} more` : ""}): ${m.error.slice(0, 160)}`);
  return `These textures couldn't be read, so the objects using them look wrong in the picture:\n${each.join("\n")}${used.length > 10 ? `\nand ${used.length - 10} more` : ""}`;
}

/** What set_water tells of the water at the corners it changed: the surface's world height (each, where they differ), and
 *  `lowBank`, the dry corners beside it whose ground lies below that surface: the water can't meet the ground there, so it
 *  ends in the square steps of the tiles. */
export function shoreReport(t: Terrain, changed: readonly number[]) {
  const surfaces = new Set<number>(), low = new Map<number, number>();
  for (const i of changed) {
    const c = t.corners[i];
    if (!c.hasWater || c.water <= c.height) continue;
    surfaces.add(Math.round(c.water));
    const x = i % t.width, y = Math.floor(i / t.width);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= t.width || y + dy >= t.height) continue;
      const k = (y + dy) * t.width + x + dx, o = t.corners[k];
      // On another cliff level a cliff is the edge.
      if (!o.hasWater && !o.boundary && o.layer === c.layer && o.height < c.water) low.set(k, Math.max(low.get(k) ?? 0, c.water - o.height));
    }
  }
  if (!surfaces.size) return {};
  const heights = [...surfaces].sort((a, b) => a - b), deepest = [...low].sort((a, b) => b[1] - a[1]);
  return {
    surface: heights.length === 1 ? heights[0] : heights.slice(0, 20),
    ...(low.size ? { lowBank: {
      corners: low.size, mostBelow: Math.round(deepest[0][1]),
      at: deepest.slice(0, 5).map(([k]) => [t.offsetX + (k % t.width) * TILE, t.offsetY + Math.floor(k / t.width) * TILE] as [number, number]),
      note: "The dry ground beside the water lies below its surface there, so the water ends in square steps. Raise the bank above the surface (sculpt_terrain raise, or flatten with an amount), or carry the water on with set_water spread.",
    } } : {}),
  };
}

/** The cliff type number set_water's shallow and deep water give their cliffs: the one the World Editor's water brush
 *  takes with its palette left as it opens (weDefaultCliffType), the tileset's default appended to the map's cliff list
 *  first when the list lacks it and has room (defaultCliffToAdd). we-compare set-water-brush (flat.w3x, cliff list CLdi
 *  CLgr, all Dirt): the editor's size 3 square typed the 5 × 5 water corners and the ring round them Grass Cliff, 1,
 *  where Studio's set_water gave the cliff corners Dirt Cliff (their ground tile's), 0. Undefined when it can't be told
 *  (`kinds` without model folders and textures, or no such entry): each cliff then takes its ground tile's. */
function waterCliffType(t: Terrain, kinds: readonly CliffKind[]): number | undefined {
  const looks = new Map<string, CliffLook>();
  for (const k of kinds) if (k.cliffModelDir !== undefined && k.texFile !== undefined) looks.set(k.cliffID, { cliffID: k.cliffID, cliffModelDir: k.cliffModelDir, texFile: k.texFile });
  if (!looks.size) return undefined;
  const add = defaultCliffToAdd(t.cliffTiles, t.tileset, looks, MAX_CLIFF_TYPES);
  if (add) t.cliffTiles.push(add);
  const at = weDefaultCliffType(t.cliffTiles.map((id) => looks.get(id)), t.tileset, looks);
  return at >= 0 && at < MAX_CLIFF_TYPES ? at : undefined;
}

/** Whether painted Boundary keeps an object of `kind` off a place: units and items can't stand on a tile with a corner
 *  painted Boundary; doodads, destructables and start locations can (as past the map's edge). */
export const boundaryRefuses = (t: Terrain, kind: string, id: string, x: number, y: number) =>
  (kind === "w3u" || kind === "w3t") && id !== "sloc" && onBoundary(t, x, y);

/** Why something can't stand at a place, as far as can be told from what's known there. `what` is the object that was
 *  refused, when known: painted Boundary refuses some kinds only (boundaryRefuses), before anything else is asked. */
export function whyNoRoom(t: Terrain, p: Pathing, standing: { id: string; position: readonly number[] } | null, x: number, y: number,
  what?: { kind: string; id: string }, blockedBy?: { at: readonly [number, number]; object?: { id: string; position: readonly number[] } } | null) {
  if (what && boundaryRefuses(t, what.kind, what.id, x, y)) return "it's on the map's boundary: a corner of this tile is painted Boundary, and units and items can't stand there";
  if (standing) return `${standing.id} stands there, at ${Math.round(standing.position[0])}, ${Math.round(standing.position[1])}`;
  const at = (cx: number, cy: number) => (cx >= 0 && cy >= 0 && cx < t.width && cy < t.height ? t.corners[cy * t.width + cx] : undefined);
  const tileAt = (wx: number, wy: number) => {
    const tx = Math.floor((wx - t.offsetX) / TILE), ty = Math.floor((wy - t.offsetY) / TILE);
    return [at(tx, ty), at(tx + 1, ty), at(tx, ty + 1), at(tx + 1, ty + 1)].filter((c): c is NonNullable<typeof c> => !!c);
  };
  const cliff = (corners: ReturnType<typeof tileAt>) => new Set(corners.map((c) => c.layer)).size > 1, wet = (corners: ReturnType<typeof tileAt>) => corners.some((c) => c.hasWater && c.water > c.height);
  const q = tileAt(x, y);
  if (cliff(q)) return "a cliff runs through there";
  if (wet(q)) return "there's water there (ignoreRoom places it anyway)";
  const cell = p.cells[Math.floor((y - t.offsetY) / 32) * p.width + Math.floor((x - t.offsetX) / 32)] ?? 0;
  if (cell & NO_WALK) return "the ground there can't be walked or built on, so it's the tile, or an object's pathing";
  if (cell & NO_BUILD) return "the ground there can't be built on, so it's the tile, or water close by";
  if (!blockedBy) return "the spot itself is free, but this object's footprint reaches something beside it";
  // What the footprint reaches, looked at as the spot itself was: an object, else the ground there.
  const [bx, by] = blockedBy.at, near = tileAt(bx, by), place = ` at ${Math.round(bx)}, ${Math.round(by)}`;
  const ground = ((p.cells[Math.floor((by - t.offsetY) / 32) * p.width + Math.floor((bx - t.offsetX) / 32)] ?? NO_WALK) & NO_WALK) !== 0;
  const reached = blockedBy.object ? `${blockedBy.object.id} at ${Math.round(blockedBy.object.position[0])}, ${Math.round(blockedBy.object.position[1])}`
    : !ground ? `another object of this call${place}` : cliff(near) ? `a cliff${place}` : wet(near) ? `water${place}` : `ground that can't be walked on${place}`;
  return `the spot itself is free, but this object's footprint reaches ${reached}`;
}

/** A place's twin on the other side of the map: turned 180° around the middle. */
export const twinOf = (x: number, y: number, whole: Area): [number, number] => [whole.left + whole.right - x, whole.bottom + whole.top - y];

/** Builds a ramp on the cliff edge at a place, or takes one away. `width` is in tiles. The changed
 *  corners. Throws what's in the way. */
export function setRamp(t: Terrain, x: number, y: number, width: number, remove: boolean) {
  const tx = Math.floor((x - t.offsetX) / TILE), ty = Math.floor((y - t.offsetY) / TILE);
  const at = (cx: number, cy: number) => (cx >= 0 && cy >= 0 && cx < t.width && cy < t.height ? t.corners[cy * t.width + cx] : undefined);
  const onRamp = [at(tx, ty), at(tx + 1, ty), at(tx, ty + 1), at(tx + 1, ty + 1)].some((c) => c?.ramp);
  if (onRamp && !remove) throw new Error("There's a ramp here already. Use remove to take it away.");
  if (!onRamp && remove) throw new Error("There's no ramp here.");
  const log = new Touched();
  const problem = toggleRamp(t, x, y, Math.round(width / 2), log);
  // A diagonal cliff has no straight edge: where the click is at a low step of one, what the Ramp tool builds there
  // (the World Editor's 3x3 block round the step; width doesn't matter). A removal went above, as for any ramp.
  if (problem && !remove && diagonalStepBlock(t, x, y) && rampClick(t, x, y, log).done === "built") return [...log.corners];
  if (problem) throw new Error(`${problem.replace(/^Click (a|the)/, "It needs $1").replace("(try a smaller Size)", "(try a smaller width)")} terrain_info shows the cliff levels.`);
  return [...log.corners];
}

export type DropKind = "any" | "permanent" | "charged" | "powerup" | "artifact" | "purchasable" | "campaign" | "miscellaneous";
const DROP_LETTER: Record<DropKind, string> = { any: "Y", permanent: "i", charged: "j", powerup: "k", artifact: "l", purchasable: "m", campaign: "n", miscellaneous: "o" };
/** What a placed unit can be told besides where it stands. */
export interface UnitChoices { camp?: unknown; acquireRange?: unknown; gold?: unknown; drops?: unknown }
interface UnitEntry { targetAcquisition?: number; gold?: number; itemSets?: { id: string; chance: number }[][] }

/** Applies what a tool asked of a placed unit, or with no entry only checks it. Each drop is one
 *  item set: a random item of that kind and level, as the game's melee maps have them. */
export function setUnitChoices(o: UnitChoices, e?: UnitEntry) {
  if (o.camp !== undefined && typeof o.camp !== "boolean") throw new Error("camp must be true or false.");
  if (o.acquireRange !== undefined && !(typeof o.acquireRange === "number" && o.acquireRange > 0 && o.acquireRange <= 5000)) throw new Error("acquireRange must be a distance above 0, up to 5000.");
  if (o.acquireRange !== undefined && o.camp === true) throw new Error("Give camp or acquireRange, not both.");
  if (o.gold !== undefined && !(Number.isInteger(o.gold) && (o.gold as number) >= 0 && (o.gold as number) <= 1000000)) throw new Error("gold must be a whole number up to 1000000.");
  const drops = o.drops === undefined ? undefined : o.drops as { level?: unknown; kind?: unknown }[];
  if (drops !== undefined && !Array.isArray(drops)) throw new Error("drops must be a list of { level, kind }.");
  const sets = drops?.map(({ level, kind }) => {
    if (level !== "any" && !(Number.isInteger(level) && (level as number) >= 0 && (level as number) <= 8)) throw new Error("A drop's level is 0 to 8, or \"any\".");
    const letter = DROP_LETTER[(kind ?? "any") as DropKind];
    if (!letter) throw new Error(`A drop's kind is one of ${Object.keys(DROP_LETTER).join(", ")}.`);
    return [{ id: `Y${letter}I${level === "any" ? "/" : (level as number)}`, chance: 100 }];
  });
  if (!e) return;
  if (o.camp !== undefined) e.targetAcquisition = o.camp ? -2 : -1;
  if (o.acquireRange !== undefined) e.targetAcquisition = o.acquireRange as number;
  if (o.gold !== undefined) e.gold = o.gold as number;
  if (sets) e.itemSets = sets;
}

/** The slot of a ground tile, added to the map's list if needed, with its cliff type if it has one
 *  (`kinds`), as painting with the brush does. The slot is the one drawn as the tile: with the w3e flag "custom
 *  tilesets" 0 that goes by the tileset's own list (`own`, w3e.ts paintSlot), not the file's, and before a tile is
 *  added the file's list becomes the one drawn (settleDrawnList), so the other slots keep their look. */
export function groundSlot(t: Terrain, tile: string, kinds: readonly CliffKind[] = [], own?: readonly string[]): number {
  const at = paintSlot(t, tile, own);
  if (at >= 0) return at;
  if (t.groundTiles.length >= maxGroundTiles(t)) throw new Error(`This map already has ${t.groundTiles.length} ground tiles (${t.groundTiles.join(", ")}), the most its file can hold. Use one of those.`);
  settleDrawnList(t, own);
  t.groundTiles.push(tile);
  // The list no longer matches the tileset's own: the game goes by this flag.
  t.customTilesets = true;
  t.customTilesetsRaw = 1;
  // Its cliff type joins while the cliff list has room; a full list keeps its cliffs (cliffSlot refuses where one is wanted).
  const cliff = kinds.find((k) => k.groundTile === tile);
  if (cliff && !t.cliffTiles.includes(cliff.cliffID) && t.cliffTiles.length < MAX_CLIFF_TYPES) t.cliffTiles.push(cliff.cliffID);
  return t.groundTiles.length - 1;
}

/** groundSlot for a tile whose cliff is wanted: its cliff type is added to the w3e's cliff list also when the tile was
 *  in the ground list already without it (cliff type numbers follow that list, see cliffList). */
function cliffSlot(t: Terrain, tile: string, kinds: readonly CliffKind[], own?: readonly string[]) {
  groundSlot(t, tile, kinds, own);
  const cliff = kinds.find((k) => k.groundTile === tile);
  if (cliff && !t.cliffTiles.includes(cliff.cliffID)) {
    if (t.cliffTiles.length >= MAX_CLIFF_TYPES) throw new Error(`The map's cliff list is full (${t.cliffTiles.length} entries, a corner can name ${MAX_CLIFF_TYPES}): ${cliff.cliffID}, ${tile}'s cliff, can't join it. Use the cliff of one of: ${cliffGrounds(t, kinds).slice(0, MAX_CLIFF_TYPES).filter((g) => g).join(", ")}.`);
    t.cliffTiles.push(cliff.cliffID);
  }
}

/** Paints corners with a tile. `edge` (0 to 1) is how much of the outside thins out, so the
 *  patch doesn't end in a line. The changed corners. */
export function paintCorners(t: Terrain, area: Area, shape: Shape, slot: number, edge: number, random: () => number) {
  const changed: number[] = [];
  for (const { i, r } of cornersIn(t, area, shape)) {
    if (edge > 0 && r > 1 - edge && random() > (1 - r) / edge) continue;
    const c = t.corners[i];
    if (c.texture === slot) continue;
    c.texture = slot;
    c.variation = randomVariation(random);
    changed.push(i);
  }
  return changed;
}

/** The part of the way from a to b (0 at a, 1 at b) that runs through `box`, or null where none does. */
export function segmentPart(ax: number, ay: number, bx: number, by: number, box: Area): [number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  // Liang–Barsky: each side cuts off what lies past it.
  for (const [p, q] of [[-dx, ax - box.left], [dx, box.right - ax], [-dy, ay - box.bottom], [dy, box.top - ay]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    if (!(t0 <= t1)) return null;
  }
  return [t0, t1];
}

/** Paints a trail along points, frayed along its sides and at its ends. With `flatten` the ground
 *  across it is levelled towards the height along its middle. The changed corners. */
export function paintPath(t: Terrain, points: readonly [number, number][], width: number, slot: number, edge: number, flatten: boolean, random: () => number) {
  const half = width / 2, changed = new Set<number>();
  const middle = (x: number, y: number) => {
    let best: [number, number] = points[0], gap = Infinity;
    for (let i = 0; i + 1 < points.length; i++) {
      const [ax, ay] = points[i], [bx, by] = points[i + 1], dx = bx - ax, dy = by - ay, span = dx * dx + dy * dy || 1;
      const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / span)), px = ax + k * dx, py = ay + k * dy, d = Math.hypot(x - px, y - py);
      if (d < gap) { gap = d; best = [px, py]; }
    }
    return best;
  };
  // Heights are read before any changes, and along the way, or the path would dig into itself.
  const before = flatten ? { ...t, corners: t.corners.map((c) => ({ ...c })) } : t;
  // The levelled heights, worked out (and refused past the stored word) before anything changes.
  const levelled = new Map<number, number>();
  if (flatten) {
    for (let y = 0; y < t.height; y++) {
      for (let x = 0; x < t.width; x++) {
        const i = y * t.width + x, c = t.corners[i], wx = t.offsetX + x * TILE, wy = t.offsetY + y * TILE;
        const r = distanceToLine(wx, wy, points) / half;
        if (c.boundary || r > 1) continue;
        const [mx, my] = middle(wx, wy);
        const w = 0.5 + 0.5 * Math.cos(Math.PI * r), layerLift = (c.layer - 2) * TILE;
        const g = groundHeight(c), target = heightAt(before, mx, my) - layerLift;
        levelled.set(i, g + (target - g) * w);
      }
    }
    refuseGroundPast(levelled.values());
  }
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      const i = y * t.width + x, c = t.corners[i], wx = t.offsetX + x * TILE, wy = t.offsetY + y * TILE;
      if (c.boundary) continue;
      const r = distanceToLine(wx, wy, points) / half;
      if (r > 1) continue;
      const g = levelled.get(i);
      if (g !== undefined) {
        const raw = c.rawHeight;
        setGroundHeight(c, g);
        if (c.rawHeight !== raw) changed.add(i);
      }
      if ((edge > 0 && r > 1 - edge && random() > (1 - r) / edge) || c.texture === slot) continue;
      c.texture = slot;
      c.variation = randomVariation(random);
      changed.add(i);
    }
  }
  // Ground has a tile per corner, 128 apart: a thin line can pass between them and break up. The
  // corners nearest the line itself are always painted, so it stays in one piece.
  // Only the steps over the map are walked: a point far past it (or a segment of endless length) costs nothing more.
  const map = { left: t.offsetX - TILE, bottom: t.offsetY - TILE, right: t.offsetX + t.width * TILE, top: t.offsetY + t.height * TILE };
  for (let k = 0; k + 1 < points.length; k++) {
    const [ax, ay] = points[k], [bx, by] = points[k + 1], steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 32));
    const part = segmentPart(ax, ay, bx, by, map);
    if (!part || !Number.isFinite(steps)) continue;
    for (let n = Math.max(0, Math.floor(part[0] * steps)), last = Math.min(steps, Math.ceil(part[1] * steps)); n <= last; n++) {
      const x = Math.round((ax + ((bx - ax) * n) / steps - t.offsetX) / TILE), y = Math.round((ay + ((by - ay) * n) / steps - t.offsetY) / TILE);
      if (x < 0 || y < 0 || x >= t.width || y >= t.height) continue;
      const i = y * t.width + x, c = t.corners[i];
      if (c.boundary || c.texture === slot) continue;
      c.texture = slot;
      c.variation = randomVariation(random);
      changed.add(i);
    }
  }
  return [...changed];
}

export type SculptMode = "raise" | "lower" | "flatten" | "smooth" | "roughen";

/** Smooth random height, from about -1 to 1: broad swells with smaller bumps on them. */
function bumps(random: () => number, hashed?: number) {
  const layer = (size: number) => {
    const grid = new Map<string, number>();
    const at = (x: number, y: number) => {
      const key = `${x},${y}`;
      // With `hashed`, a cell's value is that of its place and the seed alone, not of the order it is asked in.
      if (!grid.has(key)) grid.set(key, hashed === undefined ? random() * 2 - 1 : seededRandom(hashed + size * 7919 + x * 104729 + y * 1299709)() * 2 - 1);
      return grid.get(key) as number;
    };
    const ease = (k: number) => k * k * (3 - 2 * k);
    return (x: number, y: number) => {
      const gx = Math.floor(x / size), gy = Math.floor(y / size), fx = ease(x / size - gx), fy = ease(y / size - gy);
      const bottom = at(gx, gy) + (at(gx + 1, gy) - at(gx, gy)) * fx, top = at(gx, gy + 1) + (at(gx + 1, gy + 1) - at(gx, gy + 1)) * fx;
      return bottom + (top - bottom) * fy;
    };
  };
  const wide = layer(6), middle = layer(3), small = layer(2);
  return (x: number, y: number) => wide(x, y) * 0.6 + middle(x, y) * 0.3 + small(x, y) * 0.1;
}

/** Makes ground uneven as real maps are, up to `amount` up or down, fading to nothing at the edge.
 *  Ramps and water stay: bumps there would break a way up or a ford's depth. The changed corners. */
export function roughenCorners(t: Terrain, area: Area | ToolShape, shape: Shape, amount: number, random: () => number, symmetricSeed?: number) {
  const bump = bumps(random, symmetricSeed), changed: number[] = [];
  // Symmetric: a corner and its twin (the map turned half round) get the same bump, whichever half is roughened.
  const noise = symmetricSeed === undefined ? bump : (x: number, y: number) => (bump(x, y) + bump(t.width - 1 - x, t.height - 1 - y)) * Math.SQRT1_2;
  const next = cornersIn(t, area, shape).filter(({ i }) => !t.corners[i].ramp && !t.corners[i].hasWater)
    .map(({ i, r }) => ({ i, g: groundHeight(t.corners[i]) + noise(i % t.width, Math.floor(i / t.width)) * amount * Math.min(1, (1 - r) / 0.25) }));
  refuseGroundPast(next.map((n) => n.g));
  for (const { i, g } of next) {
    const c = t.corners[i], before = c.rawHeight;
    setGroundHeight(c, g);
    if (c.rawHeight !== before) changed.push(i);
  }
  return changed;
}

/** How smooth works: `strength` (0 to 1) is the share of the way to the neighbours' average a corner goes in one pass
 *  (times the fade towards the edge), `passes` how often that is done, each from the heights the last one left. */
export interface SmoothOptions { strength?: number; passes?: number }

/** Reshapes the ground, strongest in the middle and fading to nothing at the edge, so it makes no
 *  steps. flatten goes towards `amount`, or the area's average; smooth stays within a cliff level. `area` may be a
 *  polygon or path (shapes.ts), which `shape` then doesn't change. */
export function sculptCorners(t: Terrain, area: Area | ToolShape, shape: Shape, mode: SculptMode, amount: number | undefined, hardEdge = false, smooth: SmoothOptions = {}) {
  if (hardEdge && mode !== "flatten") throw new Error("hardEdge is for flatten: the other modes always fade out at the edge.");
  const strength = smooth.strength ?? 1, passes = smooth.passes ?? 1;
  if (!(strength >= 0 && strength <= 1)) throw new Error("strength must be from 0 to 1.");
  if (!(Number.isInteger(passes) && passes >= 1 && passes <= MAX_SMOOTH_PASSES)) throw new Error(`passes must be a whole number from 1 to ${MAX_SMOOTH_PASSES}.`);
  if (mode !== "smooth" && (smooth.strength !== undefined || smooth.passes !== undefined)) throw new Error("strength and passes are for smooth.");
  const inside = cornersIn(t, area, shape);
  // hardEdge: every corner of the area goes all the way, with no fade ring, so the edge is a step.
  const fade = (r: number) => hardEdge ? 1 : 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, r));
  if (mode === "smooth") {
    // Changed: what differs after all passes from before them.
    const raw = inside.map(({ i }) => t.corners[i].rawHeight);
    for (let n = 0; n < passes; n++) smoothPass(t, inside, (r) => fade(r) * strength);
    return inside.filter(({ i }, k) => t.corners[i].rawHeight !== raw[k]).map(({ i }) => i);
  }
  const heights = t.corners.map(groundHeight);
  const level = amount ?? inside.reduce((sum, { i }) => sum + heights[i], 0) / Math.max(1, inside.length);
  const next = inside.map(({ i, r }) => {
    const g = heights[i], w = fade(r);
    return mode === "raise" ? g + (amount ?? 64) * w : mode === "lower" ? g - (amount ?? 64) * w : g + (level - g) * w;
  });
  refuseGroundPast(next);
  const changed: number[] = [];
  for (const [k, { i }] of inside.entries()) {
    const before = t.corners[i].rawHeight;
    setGroundHeight(t.corners[i], next[k]);
    if (t.corners[i].rawHeight !== before) changed.push(i);
  }
  return changed;
}

/** sculpt_terrain's noise: smooth noise (lib/terrain/heightmap.ts smoothNoise) of `seed` and `scale` (corners per hill)
 *  added to the shape's ground, up to `amount` world units up or down, fading to nothing at the edge. A height past the
 *  stored word stops at its end, as a brush's. The same seed, scale and shape give the same ground. `symmetric` (a tool's
 *  mirror): a corner and its twin round that middle get the same noise. The changed corners. */
export function noiseCorners(t: Terrain, area: Area | ToolShape, shape: Shape, amount: number, seed: number, scale: number, symmetric?: unknown) {
  const inside = cornersIn(t, area, shape), fade = new Map(inside.map(({ i, r }) => [i, 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, r))] as const));
  return addNoise(t, inside.map(({ i }) => i), seed, scale, amount * 4, (i) => fade.get(i) ?? 0, undefined, mirrorOn(symmetric) ? twinCorner(symmetric, t) : undefined);
}

/** A corner's place (in corners) to that of its twin round `mirror`'s middle. */
const twinCorner = (mirror: unknown, t: Terrain) => {
  const [sx, sy] = mirrorSums(mirror, t), across = (sx - 2 * t.offsetX) / TILE, up = (sy - 2 * t.offsetY) / TILE;
  return (x: number, y: number): [number, number] => [across - x, up - y];
};

/** sculpt_terrain's erode: thermal erosion (lib/terrain/heightmap.ts erode) over the shape's corners, `passes` times, with
 *  steps over `talus` world units per corner worn down. The total height stays. The changed corners. */
export function erodeCorners(t: Terrain, area: Area | ToolShape, shape: Shape, passes: number, talus: number) {
  return erode(t, cornersIn(t, area, shape).map(({ i }) => i), passes, Math.round(talus * 4));
}

/** The most passes erode takes in one call. */
export const MAX_ERODE_PASSES = 200;

/** The most passes smooth takes in one call. */
export const MAX_SMOOTH_PASSES = 50;

/** One pass of smooth: each corner goes `weight(r)` of the way to the average of itself and its eight neighbours on its
 *  own cliff level, all from the heights before the pass. */
function smoothPass(t: Terrain, inside: readonly { i: number; r: number }[], weight: (r: number) => number) {
  const heights = t.corners.map(groundHeight);
  const around = (i: number) => {
    const x = i % t.width, y = Math.floor(i / t.width);
    let sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ox = x + dx, oy = y + dy;
        if (ox < 0 || oy < 0 || ox >= t.width || oy >= t.height) continue;
        const o = oy * t.width + ox;
        if (t.corners[o].layer === t.corners[i].layer) { sum += heights[o]; n++; }
      }
    }
    return sum / n;
  };
  const next = inside.map(({ i, r }) => heights[i] + (around(i) - heights[i]) * weight(r));
  refuseGroundPast(next);
  const changed: number[] = [];
  for (const [k, { i }] of inside.entries()) {
    const before = t.corners[i].rawHeight;
    setGroundHeight(t.corners[i], next[k]);
    if (t.corners[i].rawHeight !== before) changed.push(i);
  }
  return changed;
}

/** Refuses ground heights the stored word can't hold (setGroundHeight would cut them off there), before anything is
 *  changed: the tool's shape would come out other than asked. */
function refuseGroundPast(heights: Iterable<number>) {
  let past = 0;
  for (const g of heights) if (!groundFits(g)) past++;
  if (past) throw new Error(groundLimitText(past));
}

/** After a cliff change by a tool: takes the special doodads that no longer fit their cliff out of the doodads file's
 *  `specials` (lib/terrain/specialfit.ts, as a brush stroke does); `open` limits it to the open part of a partial load.
 *  The ids of those taken out. */
export function dropFallenSpecials(file: Record<string, unknown>, t: Terrain, tex: (id: string) => SpecialTexture | null | undefined, open?: (corner: number) => boolean): string[] {
  if (!Array.isArray(file.specials)) return [];
  const { kept, removed } = specialsAfterCliffs(t, file.specials, tex, open);
  if (removed.length) file.specials = kept;
  return removed.map((s) => s.id);
}

interface Follower { id?: string; position: number[]; flags?: number }

/** Puts objects near changed corners back on the ground, as the terrain editor does: all units and
 *  items, and doodads unless they have a fixed height (flag 4); a doodad of a type `floats` names goes on the water
 *  where there is water, one of a destructable type with an Elevation Sample Radius (`radius`) on the mean of the ground
 *  round it (objheights.ts doodadGround). How many moved. */
export function followGround(list: Follower[], t: Terrain, corners: number[], doodads: boolean, floats: (id: string) => boolean = () => false, radius: (id: string) => number = () => 0) {
  if (!corners.length) return 0;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const i of corners) {
    const x = i % t.width, y = Math.floor(i / t.width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  // Tiles next to a changed corner change too; the ground a sampling destructable reads reaches half a tile further.
  const around = (m: number) => ({ left: t.offsetX + (x0 - m) * TILE, right: t.offsetX + (x1 + m) * TILE, bottom: t.offsetY + (y0 - m) * TILE, top: t.offsetY + (y1 + m) * TILE });
  const near = around(1), wider = around(1.5);
  let moved = 0;
  for (const p of list) {
    if (doodads && (p.flags ?? 0) & 4) continue;
    const typed = doodads && p.id !== undefined, r = typed ? radius(p.id!) : 0;
    if (!inArea(p.position[0], p.position[1], r > 0 ? wider : near)) continue;
    const z = doodadGround(t, p.position[0], p.position[1], typed && floats(p.id!), r);
    if (Math.abs(z - p.position[2]) > 0.01) { p.position = [p.position[0], p.position[1], z]; moved++; }
  }
  return moved;
}

/** Ground heights of an area as rows of numbers from the north, at most 33 × 33. */
export function heightGrid(t: Terrain, area: Area) {
  const step = Math.max(1, Math.ceil(Math.max(area.right - area.left, area.top - area.bottom) / TILE / 32));
  const size = step * TILE;
  const left = Math.ceil((area.left - t.offsetX) / size) * size + t.offsetX;
  const top = Math.floor((area.top - t.offsetY) / size) * size + t.offsetY;
  const rows: number[][] = [];
  for (let y = top; y >= area.bottom; y -= size) {
    const row: number[] = [];
    for (let x = left; x <= area.right; x += size) row.push(Math.round(heightAt(t, x, y)));
    rows.push(row);
  }
  return { left, top, cellSize: size, rows };
}

/** An area's ground in a few numbers: how its heights are spread, per cliff level and in all. `flat`: the share (percent)
 *  of corners at their level's plain height. */
export function heightSummary(t: Terrain, area: Area) {
  const byLevel = new Map<number, number[]>();
  t.corners.forEach((c, i) => {
    if (!inArea(t.offsetX + (i % t.width) * TILE, t.offsetY + Math.floor(i / t.width) * TILE, area)) return;
    const list = byLevel.get(c.layer) ?? [];
    list.push(c.height);
    byLevel.set(c.layer, list);
  });
  const spread = (heights: number[], plain: (k: number) => boolean) => {
    const s = [...heights].sort((a, b) => a - b), part = (k: number) => Math.round(s[Math.round((s.length - 1) * k)]);
    return { corners: s.length, lowest: part(0), low: part(0.1), median: part(0.5), high: part(0.9), highest: part(1), flat: Math.round((heights.filter((_, k) => plain(k)).length / s.length) * 100) };
  };
  const levels = [...byLevel].sort((a, b) => a[0] - b[0]);
  if (!levels.length) throw new Error("That area is outside the map.");
  const plainOf = (level: number) => (level - 2) * TILE, all = levels.flatMap(([level, hs]) => hs.map((h) => ({ h, flat: h === plainOf(level) })));
  return {
    all: spread(all.map((a) => a.h), (k) => all[k].flat),
    byCliffLevel: levels.map(([level, hs]) => ({ level, ...spread(hs, (k) => hs[k] === plainOf(level)) })),
    note: "World heights. low and high: a tenth of the corners lies below, a tenth above. flat: percent of the corners at the cliff level's plain height.",
  };
}

/** A colour for every pathing cell (rows from the south): blue low to red high, with a dark line
 *  every `step` units of height, so a picture shows slopes that the light hides. */
export function heightColors(t: Terrain, step = 32) {
  const width = (t.width - 1) * 4, height = (t.height - 1) * 4;
  const zs = new Float32Array(width * height);
  let low = Infinity, high = -Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const z = heightAt(t, t.offsetX + (x + 0.5) * 32, t.offsetY + (y + 0.5) * 32);
      zs[y * width + x] = z;
      low = Math.min(low, z);
      high = Math.max(high, z);
    }
  }
  const rgba = new Uint8Array(width * height * 4), span = Math.max(1, high - low);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, band = Math.floor(zs[i] / step), k = (zs[i] - low) / span;
      const line = (x > 0 && Math.floor(zs[i - 1] / step) !== band) || (y > 0 && Math.floor(zs[i - width] / step) !== band);
      rgba.set(line ? [0, 0, 0, 220] : [Math.round(255 * k), 90, Math.round(255 * (1 - k)), 110], i * 4);
    }
  }
  return { rgba, width, height };
}

/** The map's tile list after changing tileset, slot by slot: the old tileset's tiles become the new
 *  one's, and a tile from elsewhere, added on purpose, stays. No corner changes slot. */
export function swapTiles(current: readonly string[], oldOwn: readonly string[], newOwn: readonly string[]) {
  let next = 0;
  const kept = current.filter((tile) => !oldOwn.includes(tile));
  // A tile that stays takes its slot already: it mustn't get a second one.
  const free = newOwn.filter((tile) => !kept.includes(tile));
  const tiles = current.map((tile) => (oldOwn.includes(tile) ? free[Math.min(next++, free.length - 1)] ?? tile : tile));
  return { tiles, kept };
}

/** Swaps placed objects for other types, keeping where they stand. A variation the new type
 *  hasn't got becomes one it has; with `kindOf` the life follows the new kind (doodadrules.ts savedLife). How many changed. */
export function replacePlaced(list: { id: string; position: readonly number[]; variation?: number; skinId?: string; life?: number }[], swaps: Readonly<Record<string, string>>, area: Area | null, variations: (id: string) => number, kindOf?: (id: string) => string | undefined) {
  let changed = 0;
  for (const e of list) {
    const to = swaps[e.id];
    if (!to || (area && !inArea(e.position[0], e.position[1], area))) continue;
    e.id = to;
    if ("skinId" in e) e.skinId = to;
    if (e.variation !== undefined) e.variation = Math.min(e.variation, Math.max(0, variations(to) - 1));
    // A doodad that becomes a destructable or the reverse gets the life the World Editor saves for its new kind.
    if (e.life !== undefined && kindOf) e.life = savedLife(e.life, kindOf(to));
    changed++;
  }
  return changed;
}

/** replace_objects' swap: `look` is the object-type lookup the tool has (variation count and kind), so a swap between
 *  a doodad and a destructable gets the life of its new kind, as the editor's own Replace does. */
export function replaceByType(list: Parameters<typeof replacePlaced>[0], swaps: Readonly<Record<string, string>>, area: Area | null, look: (id: string) => { numVar?: number; kind?: string } | null | undefined) {
  return replacePlaced(list, swaps, area, (id) => look(id)?.numVar ?? 1, (id) => look(id)?.kind);
}

/** A whole placed entry as it is now, for an undo that restores it exactly (life, scale, flags and all). */
export const entryLook = <T extends object>(e: T): T => structuredClone(e);

/** Puts `look` (from entryLook) back into `e`: every field as it was, one it hadn't got removed again. */
export function restoreEntry<T extends object>(e: T, look: T): void {
  const keep = structuredClone(look) as Record<string, unknown>;
  for (const k of Object.keys(e)) if (!(k in keep)) delete (e as Record<string, unknown>)[k];
  Object.assign(e, keep);
}

/** What a selection can become, its own kind first (the picker opens there): doodads and destructables share a
 *  file, units and items each stay what they are. */
export function replaceableKinds(kinds: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const k of kinds) for (const to of k === "w3d" ? ["w3d", "w3b"] : k === "w3b" ? ["w3b", "w3d"] : [k]) out.add(to);
  return [...out];
}

/** Whether something of kind `from` can become kind `to`. */
export const replaceableBy = (from: string, to: string) => replaceableKinds([from]).includes(to);

/** Pieces along a line, turned to run along it, each centred in its own stretch, so the row starts
 *  and ends at the line's ends and two lines meet in a corner. `facingOffset` is the facing (degrees) that makes a model follow the line. */
export function lineSpots(from: [number, number], to: [number, number], spacing: number, facingOffset: number) {
  const dx = to[0] - from[0], dy = to[1] - from[1], length = Math.hypot(dx, dy);
  // Rounded up: pieces overlapping a little look better than gaps.
  const count = Math.max(1, Math.ceil(length / spacing - 0.05));
  refuseTooMany(count);
  const facing = (((Math.atan2(dy, dx) * 180) / Math.PI + facingOffset) % 360 + 360) % 360;
  return Array.from({ length: count }, (_, i) => ({ x: from[0] + (dx * (i + 0.5)) / count, y: from[1] + (dy * (i + 0.5)) / count, facing }));
}

/** Rows across an area, for fields and orchards; `jitter` (units) keeps them from looking ruled. */
export function rowSpots(area: Area, spacingX: number, spacingY: number, jitter: number, random: () => number) {
  refuseTooMany(Math.max(0, Math.ceil((area.right - area.left) / spacingX)) * Math.max(0, Math.ceil((area.top - area.bottom) / spacingY)));
  const out: { x: number; y: number }[] = [];
  for (let y = area.bottom + spacingY / 2; y < area.top; y += spacingY) {
    for (let x = area.left + spacingX / 2; x < area.right; x += spacingX) {
      out.push({ x: x + (random() - 0.5) * 2 * jitter, y: y + (random() - 0.5) * 2 * jitter });
    }
  }
  return out;
}

/** A colour for every pathing cell (rows from the south), for a picture of what stops a unit:
 *  red for cliffs and the like, orange for what stands there for good, purple for destructables,
 *  which can be destroyed, blue for water, clear for free. */
export function pathingColors(cells: Uint8Array, standing: Uint8Array, destructables: Uint8Array) {
  const rgba = new Uint8Array(cells.length * 4);
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (destructables[i]) rgba.set([170, 70, 230, 170], i * 4);
    else if (standing[i]) rgba.set([255, 150, 0, 170], i * 4);
    else if (c & NO_WALK) rgba.set(c & NO_WATER ? [230, 30, 30, 170] : [30, 90, 240, 170], i * 4);
    else if (!(c & NO_WATER)) rgba.set([60, 150, 255, 90], i * 4);
  }
  return rgba;
}

/** Where to look for room when a spot is taken: rings around it, nearest first, on the pathing grid. */
export function spotsAround(x: number, y: number, reach = 320): [number, number][] {
  const out: [number, number][] = [];
  for (let d = 32; d <= reach; d += 32) {
    for (let a = 0; a < 8 + d / 16; a++) {
      const angle = (a / (8 + d / 16)) * Math.PI * 2;
      out.push([Math.round((x + Math.cos(angle) * d) / 32) * 32, Math.round((y + Math.sin(angle) * d) / 32) * 32]);
    }
  }
  return out;
}

/** What the ground in an area is like. Its tiles are named as drawn: with the w3e's "custom tilesets" flag 0 by the
 *  tileset's own list (`own`, w3e.ts drawnGroundTiles), not the file's. */
export function terrainSummary(t: Terrain, p: Pathing, area: Area, own?: readonly string[]) {
  const counts = new Map<string, number>();
  const drawn = drawnGroundTiles(t, own);
  const layers = new Set<number>();
  let lowest = Infinity, highest = -Infinity, corners = 0, water = 0, ramps = 0, blight = 0;
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      if (!inArea(t.offsetX + x * TILE, t.offsetY + y * TILE, area)) continue;
      const c = t.corners[y * t.width + x];
      corners++;
      const tile = drawn[c.texture] ?? String(c.texture);
      counts.set(tile, (counts.get(tile) ?? 0) + 1);
      layers.add(c.layer);
      lowest = Math.min(lowest, c.height);
      highest = Math.max(highest, c.height);
      if (c.hasWater && c.water > c.height) water++;
      if (c.ramp) ramps++;
      if (c.blight) blight++;
    }
  }
  if (!corners) throw new Error("That area is outside the map.");
  const share = (n: number) => Math.round((n / corners) * 100);
  return {
    area, tileset: t.tileset,
    height: { lowest: Math.round(lowest), highest: Math.round(highest) },
    cliffLevels: [...layers].sort((a, b) => a - b),
    percent: { water: share(water), ramps: share(ramps), blight: share(blight) },
    groundTiles: [...counts].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, percent: share(n) })),
    map: textMap(t, p, area),
    legend: { ".": "free ground", ",": "walkable, can't build", "#": "at least partly blocked: cliffs, trees, doodads", "~": "water" },
  };
}

const HIDEABLE = ["doodads", "units", "cliffs", "water"];

/** What a picture leaves out, as the renderer knows it. Throws for anything else. */
export function hiddenInPicture(hide: unknown) {
  const list = hide === undefined ? [] : hide;
  if (!Array.isArray(list) || !list.every((h) => HIDEABLE.includes(h))) throw new Error(`hide lists any of: ${HIDEABLE.join(", ")}.`);
  const water = list.includes("water");
  // Waves along the shore belong to the water.
  return { groups: [...list.filter((h) => h !== "water"), ...(water ? ["shoreline"] : [])] as string[], water };
}

const PITCH = { top: 1.5, angled: 0.95, low: 0.42 };
export type ViewAngle = keyof typeof PITCH;

/** The camera that shows an area, north up: top is almost straight down, low shows the skyline. */
export function viewOfArea(area: Area, ground: number, aspect: number, fov: number, angle: ViewAngle) {
  const width = area.right - area.left, height = area.top - area.bottom;
  const fit = Math.max(height, width / aspect) * 1.2;
  return {
    target: [(area.left + area.right) / 2, (area.bottom + area.top) / 2, ground] as [number, number, number],
    yaw: -Math.PI / 2, pitch: PITCH[angle], distance: Math.max(400, fit / 2 / Math.tan(fov / 2)),
  };
}

/** What a placing tool skipped, by reason: one line per reason with how many and the first few places, instead of a
 *  line per spot (a field of 400 rows mostly "no room" otherwise fills the answer). Places inside a reason's text
 *  ("its twin at 120, -340 …") are left out of the key, so they group. `indexes`: also which of the call's objects they
 *  were, up to that many per reason (`moreIndexes` counts the rest). */
export function groupSkipped(skipped: readonly { index?: number; x: number; y: number; reason: string }[], examples = 3, indexes = 0) {
  const groups = new Map<string, { reason: string; count: number; at: [number, number][]; indexes?: string; moreIndexes?: number }>(), which = new Map<string, number[]>();
  for (const s of skipped) {
    const reason = s.reason.replace(/ at -?\d+(?:\.\d+)?, -?\d+(?:\.\d+)?/g, "");
    const g = groups.get(reason) ?? { reason, count: 0, at: [] };
    g.count++;
    if (g.at.length < examples) g.at.push([Math.round(s.x), Math.round(s.y)]);
    groups.set(reason, g);
    if (indexes && s.index !== undefined) {
      const list = which.get(reason) ?? [];
      list.push(s.index);
      which.set(reason, list);
    }
  }
  for (const [reason, list] of which) {
    // One line of text: a list of numbers takes a line each in the answer.
    groups.get(reason)!.indexes = list.slice(0, indexes).join(", ");
    if (list.length > indexes) groups.get(reason)!.moreIndexes = list.length - indexes;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

export type GroundKind = "land" | "shore" | "water";
export const GROUND_KINDS: readonly GroundKind[] = ["land", "shore", "water"];

/** What the tile under a place is: land (no water shows on it), water (it shows at all four corners) or shore
 *  (at some). Lily pads belong on water, rushes on the shore, bushes on land. */
export function groundKind(t: Terrain, x: number, y: number): GroundKind {
  const tx = Math.min(t.width - 2, Math.max(0, Math.floor((x - t.offsetX) / 128))), ty = Math.min(t.height - 2, Math.max(0, Math.floor((y - t.offsetY) / 128)));
  const wet = [[tx, ty], [tx + 1, ty], [tx, ty + 1], [tx + 1, ty + 1]].filter(([cx, cy]) => { const c = t.corners[cy * t.width + cx]; return c.hasWater && c.water > c.height; }).length;
  return wet === 0 ? "land" : wet === 4 ? "water" : "shore";
}

/** A horseshoe of trees round a place: rings `spacing` apart from `radius` outward, each a row of spots `spacing`
 *  apart along it, left open where the mouth is (`opening` wide at the inner ring, toward `direction` in degrees,
 *  0 east and 90 north). The clearing inside `radius` stays free: that is where the camp goes. */
export function pocketSpots(x: number, y: number, radius: number, opening: number, direction: number, rings: number, spacing = 128): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const toward = (direction * Math.PI) / 180;
  for (let k = 0; k < rings; k++) {
    const r = radius + spacing / 2 + k * spacing;
    const count = Math.max(6, Math.round((2 * Math.PI * r) / spacing));
    // The mouth keeps its width outward: the gap's half angle is that of a chord `opening` long (a tree's half kept off each side).
    const half = Math.asin(Math.min(1, (opening / 2 + spacing / 2) / r));
    for (let i = 0; i < count; i++) {
      const a = (i * 2 * Math.PI) / count;
      const off = Math.abs(((a - toward + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      if (off < half) continue;
      out.push({ x: x + r * Math.cos(a), y: y + r * Math.sin(a) });
    }
  }
  return out;
}

/** The twin of a place for a mirrored ground change: the map turned half round its middle. */
export function twinPlace<P extends Area | { points: readonly [number, number][]; width: number } | readonly [number, number]>(place: P, t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, mirror?: unknown): P {
  const [sx, sy] = mirrorSums(mirror, t);
  if (Array.isArray(place)) return [sx - (place as readonly number[])[0], sy - (place as readonly number[])[1]] as unknown as P;
  if ("points" in (place as object)) { const line = place as { points: readonly [number, number][]; width: number }; return { ...line, points: line.points.map(([x, y]) => [sx - x, sy - y] as [number, number]) } as unknown as P; }
  const a = place as Area;
  return { ...a, left: sx - a.right, right: sx - a.left, bottom: sy - a.top, top: sy - a.bottom, ...(a.name ? { name: `${a.name}'s twin` } : {}) } as unknown as P;
}

/** A ground change done at a place and, with `mirror`, at its twin too, as one change: the corners of both. */
export function withTwin<P extends Parameters<typeof twinPlace>[0]>(mirror: unknown, place: P, change: (t: Terrain, place: P) => number[]): (t: Terrain) => number[] {
  checkMirror(mirror);
  return (t) => mirroredChange(mirror, t, () => change(t, place), () => change(t, twinPlace(place, t, mirror)));
}

/** A place scatter_objects fills that is neither a box nor an ellipse: the inside of a polygon (three points or
 *  more), or a band `width` wide along a line of points (a hedge, a shore, a road's edge). */
export type FreeShape = { polygon: [number, number][] } | { line: [number, number][]; width: number };

/** A line of at least two points as a tool gave it; throws for anything else. A number past what a double holds
 *  (JSON's 1e400 is Infinity) is refused too: a line to it has no length to step along, and every distance to it is
 *  NaN, which no "too far" test turns down (a path to it painted the whole map). */
export function pointsOf(points: unknown): [number, number][] {
  if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)))) throw new Error("points must be at least two [x, y].");
  return points as [number, number][];
}

/** `points` and `width` as a tool gave them: a band along the line with a width, a polygon without. */
export function freeShapeOf(points: unknown, width: unknown): FreeShape | null {
  if (points === undefined) return null;
  if (!Array.isArray(points) || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)))) throw new Error("points must be a list of [x, y].");
  const list = points as [number, number][];
  if (width !== undefined) {
    if (typeof width !== "number" || !(width > 0)) throw new Error("width must be above 0: how wide the band along the points is.");
    if (list.length < 2) throw new Error("A band needs at least two points.");
    return { line: list, width };
  }
  if (list.length < 3) throw new Error("points without a width are a polygon: give at least three, or a width for a band along them.");
  return { polygon: list };
}

/** The rectangle a free shape lies in. */
export function boundsOf(shape: FreeShape): Area {
  const pts = "polygon" in shape ? shape.polygon : shape.line, pad = "polygon" in shape ? 0 : shape.width / 2;
  return { left: Math.min(...pts.map((p) => p[0])) - pad, right: Math.max(...pts.map((p) => p[0])) + pad, bottom: Math.min(...pts.map((p) => p[1])) - pad, top: Math.max(...pts.map((p) => p[1])) + pad };
}

/** Whether a place lies in a free shape: inside the polygon (its edges crossed an odd number of times to the east),
 *  or within half the width of the line. */
export function inFreeShape(shape: FreeShape, x: number, y: number): boolean {
  if ("line" in shape) {
    let best = Infinity;
    for (let i = 0; i + 1 < shape.line.length; i++) {
      const [ax, ay] = shape.line[i], [bx, by] = shape.line[i + 1], dx = bx - ax, dy = by - ay, span = dx * dx + dy * dy;
      const k = span ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / span)) : 0;
      best = Math.min(best, Math.hypot(x - ax - k * dx, y - ay - k * dy));
    }
    return best <= shape.width / 2;
  }
  let inside = false;
  const p = shape.polygon;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
