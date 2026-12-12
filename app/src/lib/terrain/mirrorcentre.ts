// Where the mirror tools turn the map: the middle of the whole map, the border included (twinPlace, twinOf), not the
// middle of the playable part. When the two differ (the World Editor's default margins 6, 6, 4, 8 put the playable
// middle 256 south of the map's), the strip along one side has no twin, and the other side's twin lies in the border.

import { inArea, playableArea, type Area } from "./area";

type Grid = { offsetX: number; offsetY: number; width: number; height: number };

export interface MirrorCentre {
  /** What mirror: true turns the map around. */
  mirrorsAround: [number, number];
  playableCentre: [number, number];
  /** Said when the two differ by more than a pathing cell; absent when they agree. */
  warning?: string;
}

/** Where a call's `mirror` turns things around when it is not the map's middle: mirrorCentre "playable" turns them around
 *  the playable area's middle (`area`: the playable area; its edges lie on corners). A twin is (left + right - x,
 *  bottom + top - y), for corners (they land on corners), cell middles (on cell middles: an odd count of playable
 *  cells puts the centre on a cell middle, an even count on a corner, either way each lands on the grid) and free
 *  positions (exact alike). A twin that falls outside `area` is skipped and counted, never written: a source in the
 *  border has none. `skippedCorners`: how many changed corners had none in the last ground change. */
export class MirrorAbout {
  skippedCorners = 0;
  constructor(readonly area: Area) {}
}

/** Whether a tool's `mirror` is on: true, or a MirrorAbout the call's mirrorCentre made of it. */
export const mirrorOn = (m: unknown): boolean => m === true || m instanceof MirrorAbout;

/** Throws unless `mirror` is as a tool takes it. */
export function checkMirror(m: unknown): void {
  if (m !== undefined && typeof m !== "boolean" && !(m instanceof MirrorAbout)) throw new Error("mirror must be true or false.");
}

/** The area whose middle the twins turn around: the playable area of a MirrorAbout, else `whole` (the whole map). */
export const mirrorArea = (m: unknown, whole: Area): Area => (m instanceof MirrorAbout ? m.area : whole);

/** The whole map's rectangle, border included, as the corners' places. */
export const gridArea = (t: Grid): Area => ({ left: t.offsetX, bottom: t.offsetY, right: t.offsetX + (t.width - 1) * 128, top: t.offsetY + (t.height - 1) * 128 });

/** The sums a twin is taken from: twin x = sx - x, twin y = sy - y. */
export function mirrorSums(m: unknown, t: Grid): [number, number] {
  const a = mirrorArea(m, gridArea(t));
  return [a.left + a.right, a.bottom + a.top];
}

/** Whether a twin may land at x, y: inside the map and, with a MirrorAbout, inside the playable area. */
export const twinMayLand = (m: unknown, whole: Area, x: number, y: number): boolean => inArea(x, y, whole) && (!(m instanceof MirrorAbout) || inArea(x, y, m.area));

/** A ground change done by `mine` and, with `mirror`, by `twinned` at the twin too: the corners of both. With a
 *  MirrorAbout the twin's change stays inside the playable area (what it did to corners outside is put back, as the
 *  source's change left them) and the source's corners whose twin would lie outside it are counted in skippedCorners. */
export function mirroredChange<T extends Grid & { corners?: object[] }>(mirror: unknown, t: T, mine: () => number[], twinned: () => number[]): number[] {
  checkMirror(mirror);
  const a = mine();
  if (!mirrorOn(mirror)) return a;
  if (!(mirror instanceof MirrorAbout)) return [...new Set([...a, ...twinned()])];
  const [sx, sy] = mirrorSums(mirror, t);
  const at = (i: number): [number, number] => [t.offsetX + (i % t.width) * 128, t.offsetY + Math.floor(i / t.width) * 128];
  const corners = t.corners ?? [], outside: number[] = [];
  for (let i = 0; i < corners.length; i++) { const [x, y] = at(i); if (!inArea(x, y, mirror.area)) outside.push(i); }
  const kept = new Map(outside.map((i) => [i, { ...corners[i] }] as const));
  const b = twinned();
  for (const [i, was] of kept) Object.assign(corners[i], was);
  mirror.skippedCorners = a.filter((i) => { const [x, y] = at(i); return !inArea(sx - x, sy - y, mirror.area); }).length;
  return [...new Set([...a, ...b.filter((i) => !kept.has(i))])];
}

/** The centre of the whole map as the mirror tools use it, and of the playable part, with a warning when they differ. */
export function mirrorCentre(info: { cameraComplements?: number[] }, t: Grid): MirrorCentre {
  const mirrorsAround: [number, number] = [t.offsetX + ((t.width - 1) * 128) / 2, t.offsetY + ((t.height - 1) * 128) / 2];
  const p: Area = playableArea(info, t);
  const playableCentre: [number, number] = [(p.left + p.right) / 2, (p.bottom + p.top) / 2];
  const dx = playableCentre[0] - mirrorsAround[0], dy = playableCentre[1] - mirrorsAround[1];
  if (Math.hypot(dx, dy) <= 32) return { mirrorsAround, playableCentre };
  const strip = [Math.abs(dx) > 32 ? `${Math.round(2 * Math.abs(dx))} wide along the ${dx > 0 ? "east" : "west"} edge` : "", Math.abs(dy) > 32 ? `${Math.round(2 * Math.abs(dy))} deep along the ${dy > 0 ? "north" : "south"} edge` : ""].filter(Boolean).join(" and ");
  return {
    mirrorsAround, playableCentre,
    warning: `The playable area's centre (${playableCentre.map(Math.round).join(", ")}) is not the point the mirror tools turn around (${mirrorsAround.map(Math.round).join(", ")}): a strip ${strip} of the playable area has no twin inside it. Mirror only what has its twin in the playable area, give the mirror tools mirrorCentre "playable" to turn around the playable area's centre, or make the map with new_map centred.`,
  };
}
