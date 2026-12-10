// Where the mirror tools turn the map: the middle of the whole map, the border included (twinPlace, twinOf), not the
// middle of the playable part. When the two differ (the World Editor's default margins 6, 6, 4, 8 put the playable
// middle 256 south of the map's), the strip along one side has no twin, and the other side's twin lies in the border.

import { playableArea, type Area } from "./area";

type Grid = { offsetX: number; offsetY: number; width: number; height: number };

export interface MirrorCentre {
  /** What mirror: true turns the map around. */
  mirrorsAround: [number, number];
  playableCentre: [number, number];
  /** Said when the two differ by more than a pathing cell; absent when they agree. */
  warning?: string;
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
    warning: `The playable area's centre (${playableCentre.map(Math.round).join(", ")}) is not the point the mirror tools turn around (${mirrorsAround.map(Math.round).join(", ")}): a strip ${strip} of the playable area has no twin inside it. Mirror only what has its twin in the playable area, or make the map with new_map centred.`,
  };
}
