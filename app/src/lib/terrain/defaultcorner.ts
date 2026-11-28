// A split terrain's default corner (map/terrain/terrain.json "defaultCorner", docs/terrain-subterrains-spec.md section
// 2): not a field of war3map.w3e but Studio's, what every corner outside all subterrains is. On disk those corners
// aren't stored at all; the map holds them as this value. So changing it changes those corners (their ground, height,
// water, cliff), and nothing else: a corner in a subterrain keeps its own, and Map Size's new strips copy the old edge,
// the default corner only deciding whether such a strip needs a subterrain of its own (terrain_layout.rs cover_growth).
// With every corner in a subterrain (an unpack's one subterrain "main") it fills nothing. The Terrain Settings tab sets
// the uncovered corners; the save's write (terrain_layout.rs write_flat, followed_default) takes their one value as the
// new default corner.

import { playableEdgeTiles, waterOffsetOf, type Corner, type Terrain } from "./w3e";

/** A corner as terrain.json's defaultCorner and war3map.w3e.txt's grids write it: `height` and `water` without the
 *  file's 0x2000 offset (quarter world units), `flags` 1 ramp, 2 blight, 4 water, 8 boundary. */
export interface CornerFields {
  height: number;
  water: number;
  waterBits: number;
  texture: number;
  textureBits: number;
  variation: number;
  cliffVariation: number;
  cliffTexture: number;
  layer: number;
  flags: number;
}

/** The fields in terrain.json's order, with the values the file holds (docs/schemas/terrain.schema.json, the bits of
 *  war3map.w3e): version 11 narrows `texture` to 0–15 and `textureBits` to 0 (cornerFieldsProblem). */
export const CORNER_FIELDS: readonly { key: keyof CornerFields; min: number; max: number; label: string }[] = [
  { key: "height", min: -0x8000 - 0x2000, max: 0x7fff - 0x2000, label: "Height (quarter units)" },
  { key: "water", min: -0x2000, max: 0x3fff - 0x2000, label: "Water level (quarter units)" },
  { key: "waterBits", min: 0, max: 3, label: "Water bits (1: past the playable map)" },
  { key: "texture", min: 0, max: 63, label: "Ground tile (slot)" },
  { key: "textureBits", min: 0, max: 63, label: "Texture bits (version 12)" },
  { key: "variation", min: 0, max: 31, label: "Ground variation" },
  { key: "cliffVariation", min: 0, max: 7, label: "Cliff variation" },
  { key: "cliffTexture", min: 0, max: 15, label: "Cliff type (15: none)" },
  { key: "layer", min: 0, max: 15, label: "Cliff level" },
  { key: "flags", min: 0, max: 15, label: "Flags (1 ramp, 2 blight, 4 water, 8 boundary)" },
];

export function cornerFields(c: Corner): CornerFields {
  return {
    height: c.rawHeight - 0x2000,
    water: (c.rawWater & 0x3fff) - 0x2000,
    waterBits: c.rawWater >> 14,
    texture: c.texture,
    textureBits: c.texExtra,
    variation: c.variation,
    cliffVariation: c.cliffVariation,
    cliffTexture: c.cliffTexture,
    layer: c.layer,
    flags: (c.ramp ? 1 : 0) | (c.blight ? 2 : 0) | (c.hasWater ? 4 : 0) | (c.boundary ? 8 : 0),
  };
}

/** The corner `f` stands for, its world heights as parseW3e reads them for `t` (its water offset). */
export function cornerFromFields(f: CornerFields, t: Pick<Terrain, "waterOffset">): Corner {
  const rawHeight = f.height + 0x2000, w = f.water + 0x2000;
  return {
    height: (rawHeight - 0x2000) / 4 + (f.layer - 2) * 128,
    water: (w - 0x2000) / 4 - waterOffsetOf(t),
    texture: f.texture,
    variation: f.variation,
    cliffVariation: f.cliffVariation,
    cliffTexture: f.cliffTexture,
    layer: f.layer,
    ramp: (f.flags & 1) !== 0,
    blight: (f.flags & 2) !== 0,
    hasWater: (f.flags & 4) !== 0,
    boundary: (f.flags & 8) !== 0,
    rawHeight,
    rawWater: (w & 0x3fff) | (f.waterBits << 14),
    texExtra: f.textureBits,
  };
}

export const sameFields = (a: CornerFields, b: CornerFields) => CORNER_FIELDS.every(({ key }) => a[key] === b[key]);

/** Why `f` can't be the default corner of `t`, or null: a field that isn't a whole number in its range, a ground tile
 *  past the map's list (a corner naming no tile is nothing the paint tools make), and for version 11 a tile past 15
 *  or texture bits (the codec and terrain.json's check refuse them). */
export function cornerFieldsProblem(f: CornerFields, t: Pick<Terrain, "version" | "groundTiles">): string | null {
  for (const { key, min, max, label } of CORNER_FIELDS) {
    const v = f[key];
    if (!Number.isInteger(v) || v < min || v > max) return `${label} must be a whole number from ${min} to ${max}`;
  }
  if (f.texture >= t.groundTiles.length) return `the map's ground tiles are slots 0 to ${t.groundTiles.length - 1}, there is no slot ${f.texture}`;
  if (t.version === 11 && f.texture > 15) return "w3e version 11 names ground tiles 0 to 15";
  if (t.version === 11 && f.textureBits !== 0) return "w3e version 11 has no texture bits";
  return null;
}

/** Why the corners `idx` can't all be `f` once saved, or null: the terrain editor's save marks the corners past the
 *  playable map (water bit 1, markMapEdge from Map Properties' camera bounds `complements`, as the World Editor's save
 *  does; the top row and right column never), so a default corner whose bit disagrees, or uncovered corners the save
 *  marks differently, would leave them unlike and every save refused. No complements: the save marks nothing. */
export function edgeMarkProblem(t: Pick<Terrain, "width" | "height">, complements: readonly number[] | null | undefined, idx: readonly number[], f: CornerFields): string | null {
  if (!complements || !idx.length) return null;
  const tilesX = t.width - 1, past = playableEdgeTiles(t, complements);
  const mark = (i: number) => {
    const x = i % t.width, y = Math.floor(i / t.width);
    return x < tilesX && y < t.height - 1 && past[y * tilesX + x] ? 1 : 0;
  };
  const m = mark(idx[0]);
  if (idx.some((i) => mark(i) !== m)) return "the corners outside every subterrain lie partly past the playable map and partly not, and the save marks those past it (water bit 1, from Map Properties' camera bounds), so they can't all be one corner: make the subterrains cover one part";
  if ((f.waterBits & 1) !== m) return `the save gives these corners water bits ${(f.waterBits & ~1) | m}, as they lie ${m ? "past" : "on or inside"} the playable map (Map Properties' camera bounds)`;
  return null;
}

/** What the tab needs of map/terrain/terrain.json: the canvas, the default corner and the subterrains' rectangles. */
export interface LayoutFacts {
  corners: [number, number];
  defaultCorner: CornerFields;
  subterrains: { name: string; x: number; y: number; w: number; h: number }[];
}

/** terrain.json's facts; an error says what isn't there (the file is the backend's to check in full). */
export function parseLayoutFacts(text: string): LayoutFacts {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const corners = doc.corners, dc = doc.defaultCorner as Record<string, unknown> | undefined, subs = doc.subterrains;
  const int = (v: unknown) => typeof v === "number" && Number.isInteger(v);
  if (!Array.isArray(corners) || corners.length !== 2 || !corners.every(int)) throw new Error("terrain.json has no corners [width, height]");
  if (!dc || typeof dc !== "object" || !CORNER_FIELDS.every(({ key }) => int(dc[key]))) throw new Error("terrain.json's defaultCorner is incomplete");
  if (!Array.isArray(subs) || !subs.every((s) => s && ["x", "y", "w", "h"].every((k) => int((s as Record<string, unknown>)[k])))) throw new Error("terrain.json's subterrains have no rectangles");
  const defaultCorner = Object.fromEntries(CORNER_FIELDS.map(({ key }) => [key, dc[key] as number])) as unknown as CornerFields;
  return {
    corners: [corners[0], corners[1]],
    defaultCorner,
    subterrains: (subs as Record<string, unknown>[]).map((s) => ({ name: String(s.name ?? ""), x: s.x as number, y: s.y as number, w: s.w as number, h: s.h as number })),
  };
}

/** The corners (indices, row 0 the south one) of a `width` × `height` canvas that lie in none of the rectangles. */
export function uncoveredCorners(width: number, height: number, subs: readonly { x: number; y: number; w: number; h: number }[]): number[] {
  const covered = new Uint8Array(width * height);
  for (const s of subs) {
    for (let y = Math.max(0, s.y); y < Math.min(height, s.y + s.h); y++) covered.fill(1, y * width + Math.max(0, s.x), y * width + Math.min(width, s.x + s.w));
  }
  const out: number[] = [];
  for (let i = 0; i < covered.length; i++) if (!covered[i]) out.push(i);
  return out;
}
