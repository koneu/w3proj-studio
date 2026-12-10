// describe_style's answer: a region's relief, tiles, doodads, trees and water in a few lines a map builder can copy from,
// in place of a screenshot, a tile list and a dump of every object. Pure over the data it is given (mcptools.ts reads it).

import type { Area } from "../../lib/terrain/area";
import { inArea } from "../../lib/terrain/area";
import { clumping, detectChains, groupChains, type Clumping, type StylePoint } from "./placedstyle";
import { slopeStats, tileOnSlopes, waterFacts, type StyleGrid } from "./stylestats";

export interface StyleInput {
  terrain: StyleGrid;
  /** The region; null: the whole map. */
  area: Area | null;
  /** A tile slot's tile id, as drawn. */
  tileOf(slot: number): string;
  /** Every placed doodad and destructable of the map (a region is cut out here). */
  doodads: readonly StylePoint[];
  /** An object type's name, if known. */
  nameOf(id: string): string | undefined;
  /** Whether a type is a tree. */
  isTree(id: string): boolean;
  /** Creep camps and gold mines in the whole map (positions), cut to the region here. */
  camps?: readonly { centre: [number, number]; level: number; creeps: number }[];
  mines?: readonly [number, number][];
}

const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
const list = (rows: readonly { tile: string; percent: number }[]) => rows.map((r) => `${r.tile} ${r.percent}%`).join(", ");
const word = (k: Clumping) => (k === "clumped" ? "clumped" : k === "even" ? "evenly spaced" : "sprinkled");

/** The report. `limits`: most types and chains listed (small, so the answer stays about 4 KB). */
export function describeStyle(input: StyleInput) {
  const { terrain, area } = input;
  const slopes = slopeStats(terrain, area);
  if (!slopes.corners) throw new Error("That area is outside the map.");
  const tiles = tileOnSlopes(slopes.allTiles, slopes.steepTiles, slopes.flatTiles, input.tileOf);
  const inside = area ? input.doodads.filter((p) => inArea(p.x, p.y, area)) : [...input.doodads];
  const width = area ? area.right - area.left : (terrain.width - 1) * 128, height = area ? area.top - area.bottom : (terrain.height - 1) * 128;
  const treePts = inside.filter((p) => input.isTree(p.id)), otherPts = inside.filter((p) => !input.isTree(p.id));
  const named = (id: string) => ({ id, ...(input.nameOf(id) ? { name: input.nameOf(id) } : {}) });
  const counts = (pts: readonly StylePoint[]) => {
    const m = new Map<string, number>();
    for (const p of pts) m.set(p.id, (m.get(p.id) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };

  // Doodads: types, density, chains, clumping.
  const byType = counts(otherPts);
  // Doodads and trees apart: a row among the trees isn't lost in their density, and a packed forest isn't a chain.
  const chains = groupChains([...detectChains(otherPts), ...detectChains(treePts)]).slice(0, 5);
  const patterns = byType.filter(([, n]) => n >= 6).slice(0, 6).flatMap(([id, n]) => {
    const c = clumping(otherPts.filter((p) => p.id === id), otherPts);
    return c ? [{ ...named(id), count: n, pattern: word(c.kind), ratio: c.ratio }] : [];
  });
  const doodads = {
    count: otherPts.length,
    per1000Squared: Math.round((otherPts.length / Math.max(1, (width * height) / 1e6)) * 10) / 10,
    types: byType.slice(0, 12).map(([id, n]) => ({ ...named(id), count: n })),
    ...(byType.length > 12 ? { moreTypes: byType.length - 12 } : {}),
    chains: chains.length ? chains.map((c) => ({ what: c.what, chains: c.chains, objects: c.objects, spacing: c.spacing, from: c.example.from, to: c.example.to })) : "no clear chain",
    clumping: patterns.length ? patterns : "no clear pattern (under 6 of a type, or one type is most of them)",
  };

  // Trees: mix, and whether the accent (minority) type is clumped or sprinkled.
  const mix = counts(treePts);
  const accentId = mix.length > 1 ? mix.slice(1).find(([, n]) => n >= 6 && n <= 0.4 * treePts.length)?.[0] : undefined;
  const accent = accentId ? clumping(treePts.filter((p) => p.id === accentId), treePts) : null;
  const trees = {
    count: treePts.length,
    mix: mix.slice(0, 6).map(([id, n]) => ({ ...named(id), percent: share(n, treePts.length) })),
    accent: accentId && accent ? { ...named(accentId), percent: share(mix.find(([id]) => id === accentId)![1], treePts.length), pattern: word(accent.kind), ratio: accent.ratio } : "no clear accent tree (none with 6 or more that is under 40% of the trees)",
  };

  const water = waterFacts(terrain, area);
  const camps = (input.camps ?? []).filter((c) => !area || inArea(c.centre[0], c.centre[1], area));
  const mines = (input.mines ?? []).filter((m) => !area || inArea(m[0], m[1], area));
  return {
    area: area ?? "whole map",
    ground: {
      corners: slopes.corners,
      steepPercent: Object.fromEntries(slopes.steep.map((s) => [`${s.over}+`, s.percent])),
      cliffEdgePercent: slopes.cliffEdgePercent,
      ...(slopes.typicalSlopeStep !== null ? { typicalSlopeStep: slopes.typicalSlopeStep } : {}),
      ...(slopes.typicalCliffLevels !== null ? { typicalCliffLevels: slopes.typicalCliffLevels } : {}),
      terraces: slopes.terraces.length ? slopes.terraces : "no clear terraces",
      relief: slopes.relief,
    },
    tiles: { share: list(tiles.tiles), onSteepGround: list(tiles.onSteep), onFlatGround: list(tiles.onFlat), finding: tiles.finding ?? "No tile prefers steep ground." },
    doodads,
    trees,
    water: water ?? "none",
    ...(input.camps || input.mines ? { melee: { camps: camps.map((c) => ({ at: [Math.round(c.centre[0]), Math.round(c.centre[1])], level: c.level, creeps: c.creeps })), mines: mines.length } } : {}),
    units: "Steep = height difference to a neighbouring corner per tile (128 units) of 48 or more; a cliff edge has a neighbour on another cliff level. Chain spacing is between neighbours. clumping compares each type with a random pick of as many of the same set: ratio under 0.75 clumped, over 1.3 evenly spaced.",
  };
}

