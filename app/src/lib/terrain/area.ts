// A part of the map a tool talks about: a region of the map by name, or a rectangle.

import type { W3Api } from "../../extensions/api";
import { readMapDoc } from "../formats/mapdoc";
import type { Terrain } from "./w3e";

export interface Area { left: number; bottom: number; right: number; top: number; name?: string }
interface AreaArgs { region?: unknown; left?: unknown; bottom?: unknown; right?: unknown; top?: unknown }

export const inArea = (x: number, y: number, a: Area) => x >= a.left && x <= a.right && y >= a.bottom && y <= a.top;

/** The playable part of a map: what's inside its border of unplayable tiles. */
export function playableArea(info: { cameraComplements?: number[] }, t: { offsetX: number; offsetY: number; width: number; height: number }): Area {
  const [left, right, bottom, top] = info.cameraComplements ?? [0, 0, 0, 0];
  return {
    left: t.offsetX + left * 128, right: t.offsetX + (t.width - 1 - right) * 128,
    bottom: t.offsetY + bottom * 128, top: t.offsetY + (t.height - 1 - top) * 128,
  };
}

/** The terrain's grid as the border's rules read it. */
type EdgeGrid = Pick<Terrain, "width" | "height">;

/** Per axis (x, y), whether the border's shade reaches a further half cell into the playable map (its texels on the
 *  pathing cells' middles, dark beside a cell past the edge: the fade over the second half of the first playable cell
 *  and the first half of the next) or not (its texels on the cells' corners: the fade over the first playable cell).
 *  The World Editor's HD shade reaches in on all four sides, its SD shade on the west and east only (we-drive,
 *  2026-11-19, make-water-tilesets.mjs --dry L, game view, `--look` 128 inside each edge across the view at 1200: the
 *  fade's half 37 units inside on every side in HD; in SD 30.6 west, 39.0 east, 13.5 south, 22.4 north; Studio's
 *  corners gave 18 on every side). `shift`: the whole shade moved by so many world units (x, y; borderShadeRect): the
 *  editor's SD shade lies about 4 units south-west of a centred one on every tileset (its halves 30.6 / 39.0 west /
 *  east and 13.5 / 22.4 south / north are 34.8 and 18 apart from 4.2 and 4.45 to the west and south; branch
 *  we-compare-18 on nv-A, F, W, D and L, both camera turns: Studio's centred fade 2 to 3.4 px further in on the west and
 *  south, 5 to 11 px further out on the east and north). `reach`: the dark grown by so many world units on every side
 *  (the renderers' REACHED_ALPHA_GLSL, borderReach), the fade moved that much further in: what the texels' places leave,
 *  37 against 32 units in HD (the editor's fade 4 to 5 px further in on every side and tileset, the same rounds), 2.5
 *  in SD (the halves 34.8 and 18 against 32 and 16); a pair: x and y apart. `stretch`: along the spread axes the fade
 *  made so many world units longer than its cell, its dark end where it was (borderStretch, stretchedBorderAlpha).
 *  The editor's SD fade on the west and east edges (we-drive 2026-12-02, checker map, game view from above at 1200,
 *  about a pixel a unit, the ground's texture divided out by a copy whose playable part reaches 2 tiles further)
 *  starts 0.8 and 1.5 pixels further in than Studio's did and runs 33.3 and 31.3 pixels against its 30.5, so Studio was
 *  up to 9 (west) and 11 (east) levels brighter mid-fade: x reach 3.7, stretch 3 and the shift's x -4.5 bring both
 *  within 2 (area.test.ts). */
export interface BorderSpread { x: boolean; y: boolean; shift?: readonly [number, number]; reach?: number | readonly [number, number]; stretch?: number; knee?: boolean }
/** HD: `knee` (hdBorderKnee), and the reach that puts the kneed fade's dark and lit ends on the editor's (we-drive
 *  2026-12-02, the checker map as for SD above, west and east: the editor's fade from 871 to 902.6 and 281 to 312.3
 *  pixels, Studio's straight one with reach 5 2 to 3 pixels further in and up to 12.5 levels brighter mid-fade). */
export const BORDER_SPREAD: Readonly<Record<"sd" | "hd", BorderSpread>> = Object.freeze({
  sd: Object.freeze({ x: true, y: false, shift: Object.freeze([-4.5, -4] as const), reach: Object.freeze([3.7, 2.5] as const), stretch: 3 }),
  hd: Object.freeze({ x: true, y: true, reach: 3, knee: true }),
});

/** The World Editor's HD fade across the border's edge is two straight pieces in the share it keeps (1 - a), not one:
 *  from the full shade's 1 - `full` to its square root over the first half of the cell, on to 1 over the second, as if
 *  two shades of half the dark lay one after the other (we-drive 2026-12-02, HD, the checker map from above at 1200
 *  against the copy whose playable part reaches 2 tiles further, the alpha fitted per column under hdBorderKeep's
 *  rule: west 0.850 at pixel 871, 0.604 at 887 (sqrt 0.145 is 0.381, a 0.619), 0 at 902.6; east the same mirrored, 281
 *  to 312.3; Studio's straight fade was 0.51 at the editor's 0.62). `a` the shade's alpha with its plain linear fade
 *  (0 to 1); from `full` on (a tile mode's full black) it stays. lib/model/renderer.ts HD_BORDER_KNEE_GLSL does the
 *  same in the shaders. */
export function hdBorderKnee(a: number, full = BORDER_ALPHA / 255): number {
  if (!(a > 0) || !(full > 0) || a >= full) return Math.max(0, a);
  const t = 1 - a / full, dark = 1 - full, mid = Math.sqrt(dark);
  const keep = t < 0.5 ? dark + (mid - dark) * 2 * t : mid + (1 - mid) * (2 * t - 1);
  return 1 - keep;
}

/** `spread.reach` in borderShade's texture units over borderShadeRect (x, y), for the shaders' reachedAlpha. */
export function borderReach(t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, spread: BorderSpread): [number, number] {
  const [, , w, h] = borderShadeRect(t, spread), r = spread.reach ?? 0;
  const [rx, ry] = typeof r === "number" ? [r, r] : r;
  return [w > 0 ? rx / w : 0, h > 0 ? ry / h : 0];
}

/** The pathing cell: one texel of borderShade, the length of its plain fade. */
const BORDER_CELL = 32;

/** `spread.stretch` for the shaders' borderAlpha (lib/model/renderer.ts BORDER_ALPHA_GLSL): the further reach in
 *  texture units along the spread axes (x, y), the stretch over one cell (k), and the full shade's alpha (0 to 1). All
 *  0 without a stretch: the plain reachedAlpha. */
export function borderStretch(t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, spread: BorderSpread): [number, number, number, number] {
  const s = spread.stretch ?? 0;
  if (!(s > 0) || (!spread.x && !spread.y)) return [0, 0, 0, 0];
  const [, , w, h] = borderShadeRect(t, spread);
  return [spread.x && w > 0 ? s / w : 0, spread.y && h > 0 ? s / h : 0, s / BORDER_CELL, BORDER_ALPHA / 255];
}

/** The stretched fade (borderStretch), as BORDER_ALPHA_GLSL works it out: `a0` the shade's alpha with the plain reach,
 *  `a1` with the reach grown by the stretch along the spread axes, `k` the stretch over a cell, `full` the full shade.
 *  Across an edge of a spread axis the plain fade lights 1 - a0 / full of the way over 32 units from its dark end and
 *  the grown one the same k cells further in, so the lit share of a 32 (1 + k) unit fade is (that of a1 + k) / (1 + k)
 *  (or, within k of the dark end, where a1 is still full, that of a0 / (1 + k)). Where the grown reach changes nothing
 *  (an edge of the other axis, all lit, all dark) the plain alpha stays. */
export function stretchedBorderAlpha(a0: number, a1: number, k: number, full: number): number {
  if (!(k > 0) || !(full > 0)) return a0;
  const l0 = Math.min(1, Math.max(0, 1 - a0 / full)), l1 = Math.min(1, Math.max(0, 1 - a1 / full));
  if (l0 - l1 < 1e-4) return a0;
  const lit = (l1 > 1e-3 ? l1 + k : l0) / (1 + k);
  return full * (1 - Math.min(1, Math.max(0, lit)));
}

/** Past the playable map, under an object's shadow image (the classic view's stamps), the World Editor's SD ground
 *  goes `alpha` of the way from the lit ground to the dark blue `color` (0 to 1), not under the border's black shade:
 *  a soft lighter patch round the black trees there (we-drive 2026-12-02, SD, game view from above at 1200, a checker
 *  map with six LTlt trees past the west edge against the same map without them, and with them inside for the lit
 *  ground: the patch's core 0.30 G + (8.7, 9.3, 18.3) on grass and dirt alike, green 44 on grass where the shade leaves
 *  16, 40 on dirt where it leaves 15; the shadow image inside the map is 0.51 G + (5, 4, 12) the same way). */
export const BORDER_PATCH = Object.freeze({ alpha: 0.7, color: Object.freeze([12.4 / 255, 13.3 / 255, 26.1 / 255] as const) });

/** The ground past the playable map with BORDER_PATCH (per channel, 0 to 1): `shaded` the ground under the border's
 *  shade, `lit` the ground's lit colour, `stamped` the shadow image's share there (0 to 1), `a` the shade's alpha. The
 *  patch takes the stamp's share where the shade is full, less as the shade fades out into the playable map, none
 *  inside it. The ground shader (terrain-viewer GROUND_FS) does the same. */
export function borderPatch(shaded: readonly number[], lit: readonly number[], stamped: number, a: number, full = BORDER_ALPHA / 255): number[] {
  const w = Math.min(1, Math.max(0, stamped)) * Math.min(1, Math.max(0, full > 0 ? a / full : 0));
  return shaded.map((v, i) => {
    const patch = lit[i] + (BORDER_PATCH.color[i] - lit[i]) * BORDER_PATCH.alpha;
    return v + (patch - v) * w;
  });
}

/** The dark over the map's border: black at BORDER_ALPHA over each tile past the playable map (`edge`: 1 per tile,
 *  rows from the south; w3e.ts playableEdgeTiles, as the World Editor goes by the w3i). One RGBA texel per corner of the
 *  pathing cells (`4 * tiles + 1` along an axis, row 0 in the south), dark where any cell around it is past the
 *  playable map: drawn smoothly between the corners, the dark fades out over the first playable cell (we-drive, map
 *  03's west edge, 2026-11-12: from green 16 to 107 over 13 pixels, a cell's width there). Along an axis `spread`
 *  says (BORDER_SPREAD), one texel per cell's middle instead (`4 * tiles`), dark where the cell or one beside it is past:
 *  the same fade half a cell further in. borderShadeRect says where the texture lies. */
export function borderShade(t: EdgeGrid, edge: ArrayLike<number>, spread: BorderSpread = { x: false, y: false }): { rgba: Uint8Array; width: number; height: number } {
  const tilesX = Math.max(0, t.width - 1), tilesY = Math.max(0, t.height - 1);
  const width = tilesX * 4 + (spread.x ? 0 : 1), height = tilesY * 4 + (spread.y ? 0 : 1), rgba = new Uint8Array(width * height * 4);
  const past = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < tilesX * 4 && cy < tilesY * 4 && edge[(cy >> 2) * tilesX + (cx >> 2)] === 1;
  // The cells a texel looks at along an axis: the two either side of a corner (texel i: cells i - 1 and i), or a
  // middle's own and the two beside it (cells i - 1 to i + 1).
  const xTo = spread.x ? 1 : 0, yTo = spread.y ? 1 : 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let dark = false;
    for (let dy = -1; dy <= yTo && !dark; dy++) for (let dx = -1; dx <= xTo && !dark; dx++) dark = past(x + dx, y + dy);
    if (dark) rgba[(y * width + x) * 4 + 3] = BORDER_ALPHA;
  }
  return { rgba, width, height };
}

/** Where borderShade's texture lies in the world (x, y, width, height), so that its texels sit on the cells' corners
 *  (half a cell past the terrain's rim) or, along an axis `spread` says, on the cells' middles (the terrain itself);
 *  moved by `spread.shift`. */
export function borderShadeRect(t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, spread: BorderSpread = { x: false, y: false }): [number, number, number, number] {
  const half = 16, w = Math.max(0, t.width - 1) * 128, h = Math.max(0, t.height - 1) * 128;
  const [sx, sy] = spread.shift ?? [0, 0];
  return [t.offsetX - (spread.x ? 0 : half) + sx, t.offsetY - (spread.y ? 0 : half) + sy, w + (spread.x ? 0 : 2 * half), h + (spread.y ? 0 : 2 * half)];
}
/** How dark the border is: the World Editor's border ground keeps about 14.5 % of its colour (map 03, green 16 of 110
 *  just inside, we-drive 2026-11-12; Studio's 165 kept 35 %, green 39). */
export const BORDER_ALPHA = 218;

/** What HD keeps of a colour under the border's shade of alpha `a` (0 to 1), as a factor on its linear light: the World
 *  Editor's HD picture takes the shade's 1 - a as an sRGB value to linear light and multiplies by it, dec(1 - a), so
 *  at BORDER_ALPHA 0.0185 where SD keeps 0.145 of the sRGB value (we-drive 2026-11-19, ws-A and ws-L of
 *  make-water-tilesets.mjs --shore, from above: Lordaeron's land 133.2, 92.6, 26.3 kept 14.5, 7.0, 1.0 past the edge,
 *  this gives 13.7, 6.6, 0.6; Ashenvale's 31.1, 34.7, 44.7 kept 1.0, 1.0, 1.8, this 0.8, 1.0, 1.5; SD keeps 0.145 of the
 *  sRGB value on both, Studio's plain blend). The dark ground's sRGB toe makes it darker than the share on dark ground.
 *  renderer.ts BORDER_HD_FS and the models' edge shade (lib/model/renderer.ts) do the same in their shaders. */
export function hdBorderKeep(a: number): number {
  const s = Math.min(1, Math.max(0, 1 - a));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Per corner (row 0 in the south), 1 where the classic water is black: the tile north-east of it (the one whose lower
 *  left corner it is; on the last row and column the tile beside it) lies past the playable map (`edge`, as
 *  borderShade's). Drawn smoothly between the corners, as the World Editor's SD water: it fades over the last border
 *  tile on the west and south sides and over the last playable tile on the east and north (we-drive, 2026-11-13, a copy
 *  of the empty map with lakes across each edge, from above: half its colour 77 and 69 pixels outside the west and
 *  south edges, 80 and 70 inside the east and north, a tile about 130 pixels). HD water goes by the pixel instead
 *  (renderer.ts HD_WATER_EDGE). */
export function darkWaterCorners(t: EdgeGrid, edge: ArrayLike<number>): Uint8Array {
  const tilesX = Math.max(0, t.width - 1), tilesY = Math.max(0, t.height - 1);
  const out = new Uint8Array(t.width * t.height);
  if (!tilesX || !tilesY) return out;
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
    if (edge[Math.min(y, tilesY - 1) * tilesX + Math.min(x, tilesX - 1)]) out[y * t.width + x] = 1;
  }
  return out;
}

/** Says when an area reaches past the playable part; null when it doesn't. */
export function beyondPlayable(area: Area, playable: Area): string | null {
  const sides = [area.left < playable.left && "west", area.right > playable.right && "east", area.bottom < playable.bottom && "south", area.top > playable.top && "north"].filter(Boolean);
  return sides.length ? `This area runs past the playable map to the ${sides.join(" and ")}. Units and items can't stand there, and nobody walks there; trees and doodads can, as the map's backdrop.` : null;
}

/** Whether a placed object may stand here regardless of what the ground says, since the border
 *  counts as blocked in the pathing map: trees and doodads past the playable map, within the whole
 *  map. Ladder maps keep up to a fifth of their doodads out there, and no units. */
export function isBackdrop(kind: string, x: number, y: number, playable: Area | null, whole: Area) {
  return (kind === "w3d" || kind === "w3b") && !!playable && !inArea(x, y, playable) && inArea(x, y, whole);
}

/** A place to keep free: an area, or a line of points with a width. */
export type KeepClear = Area | { points: [number, number][]; width: number };

/** Shortest distance from a point to a line of points. */
export function distanceToLine(x: number, y: number, points: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i], [bx, by] = points[Math.min(i + 1, points.length - 1)];
    const dx = bx - ax, dy = by - ay, span = dx * dx + dy * dy;
    const k = span ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / span)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + k * dx), y - (ay + k * dy)));
  }
  return best;
}

export const isKeptClear = (x: number, y: number, keep: readonly KeepClear[]) =>
  keep.some((k) => ("points" in k ? distanceToLine(x, y, k.points) <= k.width / 2 : inArea(x, y, k)));

/** Null when `args` name no area. */
export function parseArea(args: AreaArgs, regions: readonly Area[]): Area | null {
  if (typeof args.region === "string") {
    const wanted = args.region.toLowerCase();
    const r = regions.find((x) => x.name?.toLowerCase() === wanted);
    if (!r) throw new Error(`There's no region "${args.region}". list_regions gives them.`);
    return { left: r.left, bottom: r.bottom, right: r.right, top: r.top, name: r.name };
  }
  const box = [args.left, args.bottom, args.right, args.top];
  if (box.every((n) => n === undefined)) return null;
  if (!box.every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("An area needs a region, or all of left, bottom, right and top.");
  const [left, bottom, right, top] = box as number[];
  if (left >= right || bottom >= top) throw new Error("left must be below right, and bottom below top.");
  return { left, bottom, right, top };
}

/** The area `args` name, reading the map's regions if it's one of them. */
export async function readArea(w3: W3Api, args: AreaArgs): Promise<Area | null> {
  if (typeof args.region !== "string") return parseArea(args, []);
  return parseArea(args, (await readMapDoc<{ regions: (Area & { name: string })[] }>(w3, "map/war3map.w3r.json"))?.regions ?? []);
}
