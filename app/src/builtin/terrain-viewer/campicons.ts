// Export Minimap's "Include Creep Camp Icons": one icon per creep camp, on the camp's first creep, in a colour by the
// camp's level (the levels of its creeps added up). Measured in the World Editor's export (docs/testing/minimaps.md,
// tests/we-compare/minimap-camps.json, map camps-g.w3x): a camp is the grouping of clusters.ts (832 from its first
// creep); 9 is weak (green), 10 and 19 middle (orange), 20 and 30 tough (red), as UI\MiscData.txt's [Minimap] says; a
// hero counts by its own level, any other creep by its type's (a murloc written with level 5 stays 1). The icon is
// MinimapIconCreepCampSmall for weak and middle camps, ...Large (a rounder picture, the same 16 pixels across) for tough ones.

import type { Rgb } from "./minimap";
import { campGroups } from "./clusters";

/** UI\MiscData.txt's [Minimap]: the totals where a camp turns middle and tough, and the three colours. */
export interface CampStyle { middle: number; tough: number; weak: Rgb; middleColor: Rgb; toughColor: Rgb }

/** The game's own values (MinimapMiddleCampThreshold 10, …Tough… 20, …WeakCampColor 255,0,200,0 as alpha,red,green,blue). */
export const DEFAULT_CAMP_STYLE: CampStyle = { middle: 10, tough: 20, weak: [0, 200, 0], middleColor: [255, 128, 0], toughColor: [220, 0, 0] };

/** The style from MiscData.txt's text: what is missing or isn't a number stays the game's value. */
export function campStyle(miscData: string): CampStyle {
  const section = /^\s*\[Minimap\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/im.exec(miscData)?.[1] ?? "";
  const value = (key: string) => new RegExp(`^\\s*${key}\\s*=\\s*([^\\r\\n/]*)`, "im").exec(section)?.[1]?.trim();
  const count = (key: string, fallback: number) => { const n = Number(value(key)); return value(key) !== undefined && Number.isFinite(n) ? n : fallback; };
  const colour = (key: string, fallback: Rgb): Rgb => {
    const n = (value(key) ?? "").split(",").map((s) => Number(s.trim()));
    return n.length === 4 && n.every((v) => Number.isFinite(v) && v >= 0 && v <= 255) ? [n[1], n[2], n[3]] : fallback;
  };
  const d = DEFAULT_CAMP_STYLE;
  return {
    middle: count("MinimapMiddleCampThreshold", d.middle), tough: count("MinimapToughCampThreshold", d.tough),
    weak: colour("MinimapWeakCampColor", d.weak), middleColor: colour("MinimapMiddleCampColor", d.middleColor), toughColor: colour("MinimapToughCampColor", d.toughColor),
  };
}

/** A creep: where it stands and its level (undefined: not known, counted as 0). Only Neutral Hostile units are creeps. */
export interface CampCreep { x: number; y: number; level?: number }

/** One icon per camp: at the camp's first creep (the order of `creeps`, the map's unit order), the colour by the
 *  levels added up (middle from `style.middle`, tough from `style.tough`). */
export function campMarks(creeps: readonly CampCreep[], style: CampStyle = DEFAULT_CAMP_STYLE): { x: number; y: number; rgb: Rgb; total: number; tough: boolean }[] {
  return campGroups(creeps, (c) => [c.x, c.y]).map((group) => {
    const total = group.reduce((n, c) => n + (c.level ?? 0), 0);
    const tough = total >= style.tough;
    return { x: group[0].x, y: group[0].y, rgb: tough ? style.toughColor : total >= style.middle ? style.middleColor : style.weak, total, tough };
  });
}
