// How the terrain view's water looks, as numbers: what a model's shadow keeps of HD water by depth (and its GLSL), HD
// water's dark edge inside the playable map, the models HD water mirrors, classic water's light and colour ramp under
// a map's tint, and HD water's deep and shallow colours per tileset under a tint. Pure: the renderer (renderer.ts) and
// its water shader take them from here; the measurements behind each are in its comment.

import type { DecodedImage } from "../../lib/image/index";
import type { SceneLight } from "../../lib/model/dnclight";
import { decode, encode } from "./hdwater";
import { BORDER_ALPHA, hdBorderKeep } from "../../lib/terrain/area";

/** How much of HD water's own colour and reflection a model's real shadow on it keeps (linear, by channel) at each of
 *  WATER_SHADE_DEPTHS (world units; the first's keep up to it, the last's from the last on, linearly between:
 *  waterShadowKeep). From 10 to 12 deep none is taken: there the shadow shows only on the bed seen through, with the
 *  ground's share, tone.ts GAME_SHADOW_FILL.
 *  Measured with scripts/water-shadows.mjs (we-drive, HD, gpu, lakes 8 to 300 deep with a tree scaled 2 in each and no
 *  units; linear means over each shadow's core): the first fit (2026-11-22, game view off, Shadows on against off, four
 *  frames each) took 0.9 / 0.585 / 0.78 from 70 deep on and none up to 12, linearly between. In the game view
 *  (`--game-view on`, 2026-11-29: Shadows is locked there, so the pictures with no shadow are the same map without the
 *  trees) the editor keeps more at 45 to 100 deep (green 0.644 at 70 against 0.580 from that rule, 0.618 at 80 against
 *  0.566; the same from 130 deep, 0.58) and more of its red from 100 deep (1.0 against 0.825): the keep per depth
 *  is what each of those needs, from the same two renderings' A + B × keep (see the test): Studio's green and blue now
 *  within 0.012 of the editor's on average (before 0.02). At 8 deep and shallower the editor's shadow takes a quarter of
 *  the water's blue reflection (2026-12-02, three rounds: blue kept 0.568, 0.496, 0.576 with 4, 4 and 8 frames, mean
 *  0.547; green 0.447 as the bed's): Studio took none (0.633); with all its own light taken it keeps 0.291 / 0.390,
 *  so the keep is 0.75 in blue and 0.97 in green (Studio 0.548 after against the 8-frame round's 0.576; 6 deep 0.516 against
 *  0.527). 10 deep matched without (0.674 against 0.677). 12 deep scatters most between the editor's rounds (0.695, 0.607,
 *  0.589 against Studio's 0.707): left as it was. */
const WATER_SHADE_DEPTHS = [8, 10, 12, 20, 30, 45, 60, 70, 80, 100, 130] as const;

const WATER_SHADE_KEEP: readonly (readonly [number, number, number])[] = [
  [1, 0.97, 0.75], [1, 1, 1], [1, 1, 1], [0.996, 0.86, 0.93], [0.974, 0.79, 0.91], [0.962, 0.808, 0.888], [0.926, 0.708, 0.84],
  [0.93, 0.69, 0.826], [0.94, 0.66, 0.788], [1, 0.611, 0.772], [1, 0.598, 0.782],
];

/** What a model's real shadow keeps of HD water's own colour and reflection, by channel, at a depth (world units) with
 *  `lit` (0 in full shadow to 1 lit) of the sun: WATER_SHADE_KEEP by WATER_SHADE_DEPTHS, the first's up to the
 *  first and the last's from the last on, linearly between. The water shader (WATER_FS) does the same. */
export function waterShadowKeep(depth: number, lit: number): [number, number, number] {
  const D = WATER_SHADE_DEPTHS, K = WATER_SHADE_KEEP;
  const l = Math.min(1, Math.max(0, lit));
  let full: readonly [number, number, number] = K[K.length - 1];
  if (!(depth > D[0])) full = K[0];
  else for (let i = 1; i < D.length; i++) {
    if (depth <= D[i]) {
      const t = (depth - D[i - 1]) / (D[i] - D[i - 1]);
      full = K[i - 1].map((v, c) => v + (K[i][c] - v) * t) as [number, number, number];
      break;
    }
  }
  return full.map((k) => 1 - (1 - k) * (1 - l)) as [number, number, number];
}

/**
 * How much the ground's shadow map takes from the water's surface (the water shader's uShadowDark), from the ground's
 * [baked, images]: the images of objects whose shadow lies on water as on the ground, the baked map (war3map.shd: cliffs,
 * trees, doodads) nothing. The World Editor's classic view (we-drive SD, pc-water.w3x of make-picture-checks.mjs: a lake
 * 60 deep up to a cliff's foot, branch we-picture-checks): under a barracks' image the water is as dark as Studio's
 * (region mean 64.8, 64.6, 135.6 against 65.0, 65.0, 136.1), but in the cliff's shd cells it keeps 0.69, 0.82, 0.96 of
 * the open water's colour (the shadowed bed showing through; the surface isn't darkened), where Studio's surface took the
 * baked 0.35 off: 0.59, 0.61, 0.64.
 */
export function waterShadowDark(groundDark: readonly [number, number]): [number, number] {
  return [0, groundDark[1]];
}

/** GLSL of waterShadowKeep's table: `vec3 waterShadeKeep(float depth)`, the keep in full shadow. */
export const WATER_SHADE_GLSL = `
const float WS_D[${WATER_SHADE_DEPTHS.length}] = float[${WATER_SHADE_DEPTHS.length}](${WATER_SHADE_DEPTHS.map((v) => v.toFixed(1)).join(", ")});
const vec3 WS_K[${WATER_SHADE_KEEP.length}] = vec3[${WATER_SHADE_KEEP.length}](${WATER_SHADE_KEEP.map((k) => `vec3(${k.map((v) => v.toFixed(3)).join(", ")})`).join(", ")});
vec3 waterShadeKeep(float d) {
  if (d <= WS_D[0]) return WS_K[0];
  for (int i = 1; i < ${WATER_SHADE_DEPTHS.length}; i++) if (d <= WS_D[i]) return mix(WS_K[i - 1], WS_K[i], (d - WS_D[i - 1]) / (WS_D[i] - WS_D[i - 1]));
  return WS_K[${WATER_SHADE_KEEP.length - 1}];
}`;

/** HD water's dark edge: dark up to the first of these distances (world units) inside the playable map, its colour
 *  back in full at the second, by the pixel. The World Editor's HD water goes dark that far inside, hard, on all four
 *  sides alike (we-drive, 2026-11-13, from above: half its colour 39 to 46 pixels inside, a tenth 24 to 29). Fitted in
 *  the oblique game view (2026-11-19, make-water-tilesets.mjs wt-L.w3x, `--look ±3200,-1472,1200,304,70,0|180`, the
 *  west and east edges across the view over 96 deep water): the editor's blue goes from a tenth to nine tenths of the
 *  way between 31.6 and 40.6 units inside, half at 35; with [10, 42] Studio's did between 13.8 and 38.4, half at 22.6
 *  (11 pixels nearer the edge); with these 31.7, 35.3, 40.6 in the sRGB picture. */
export const HD_WATER_EDGE = [30, 44.5] as const;
/** What HD water keeps of its own colour and reflection past HD_WATER_EDGE: the border's HD shade (area.ts
 *  hdBorderKeep, 0.0185), not black (docs/testing/branch-rounds.md, branch we-compare-15). */
export const HD_WATER_EDGE_KEEP = hdBorderKeep(BORDER_ALPHA / 255);

/** The share of its own colour and reflection HD water keeps `inside` world units inside the playable map (linear
 *  light, HD_WATER_EDGE_KEEP to 1); `edge` the two distances, HD_WATER_EDGE. The water shader (WATER_FS) does the same. */
export function hdWaterEdgeLit(inside: number, edge: readonly [number, number] = HD_WATER_EDGE): number {
  const t = Math.min(1, Math.max(0, (inside - edge[0]) / (edge[1] - edge[0])));
  return 1 + (HD_WATER_EDGE_KEEP - 1) * (1 - t * t * (3 - 2 * t));
}

/**
 * The models HD water mirrors (drawWaterMirror), by the surface they're mirrored in: `levelAt(x, y)` the water's surface
 * at a model's origin (null: no water there, not mirrored), levels within a quarter unit of each other one mirror. A
 * model whose bounding sphere stays under the surface has nothing to mirror.
 */
export function mirrorGroups<B, I extends { world: ArrayLike<number>; sphere?: readonly number[] }>(found: ReadonlyMap<B, readonly I[]>, levelAt: (x: number, y: number) => number | null): { level: number; batches: Map<B, I[]> }[] {
  const byLevel = new Map<number, Map<B, I[]>>();
  for (const [b, list] of found) for (const inst of list) {
    const s = levelAt(inst.world[12], inst.world[13]);
    if (s === null || !Number.isFinite(s)) continue;
    if (inst.sphere && inst.sphere[2] + inst.sphere[3] <= s) continue;
    const key = Math.round(s * 4) / 4;
    let batches = byLevel.get(key);
    if (!batches) byLevel.set(key, (batches = new Map()));
    let own = batches.get(b);
    if (!own) batches.set(b, (own = []));
    own.push(inst);
  }
  return [...byLevel].map(([level, batches]) => ({ level, batches }));
}

/** A tileset's water: animation frames (by index; null until loaded), frames per second, the colour ramp (r, g, b, a
 *  in 0–1) and whether the map's lighting lights it (Water.slk's `lighting`: not Dungeon's, Underground's, Felwood's). */
export interface WaterLook {
  frames: (WebGLTexture | null)[];
  rate: number;
  shallowMin: number[]; shallowMax: number[]; deepMin: number[]; deepMax: number[];
  lit: boolean;
}

/**
 * How bright a lighting model's light makes classic water: its ambient intensity plus its intensity by how steeply it
 * shines down, without the light's colours, and of the unit light, not the terrain's. The ramp's colour times this, no
 * brighter than white, goes under the texture (WATER_FS). As the World Editor draws it (we-drive, SD, 06:00, branch
 * water-waves-we, 2026-11-14; deep Lordaeron water, 39, 46, 136 with View > Lighting off, under each tileset's lights
 * through the w3i's light environment): Lordaeron's 43, 50, 149 (1.09 of unlit; 0.3 + 1.3 × 0.616 = 1.10), Ashenvale's
 * 51, 59, 175 (1.30; 0.5 + 0.80), Felwood's 48, 55, 163 (1.20; 0.4 + 0.80), Dalaran's 60, 69, 181 (1.51; 0.7 + 0.80, the
 * blue stopping at white: 192 × 1.5 > 255), Dungeon's and Underground's 17, 20, 55 (0.41; 0.4, their unit light shines
 * upwards). The same grey in every channel although the lights' ambient colours differ, and the terrain lights
 * (Dungeon's 1.41) don't fit. Night is not measured. A light without levels (not a lighting model's): its brightest
 * channels. No light (View > Lighting off): 1.
 */
export function waterLight(light: SceneLight | null): number {
  if (!light) return 1;
  const up = Math.max(0, light.dir[2] / (Math.hypot(light.dir[0], light.dir[1], light.dir[2]) || 1));
  const [ambient, diffuse] = light.levels ?? [Math.max(...light.ambient), Math.max(...light.diffuse)];
  return Math.max(0, ambient) + Math.max(0, diffuse) * up;
}

type WaterRamp = Pick<WaterLook, "shallowMin" | "shallowMax" | "deepMin" | "deepMax">;

/** The colour ramp the water is drawn with (the shader multiplies the texture by it). The map's water tint
 *  (war3map.w3i, stored blue, green, red, alpha; null when its tinting is off) multiplies the ramp, as the World
 *  Editor draws it in SD: 03b_Water_Tint's red tint (255, 100, 100) over Lordaeron's blue ramp and texture is a dark
 *  purple there (we-drive, SD, 2026-11-13: deep water 39, 19, 53 unlit; ramp times tint times the texture's mean
 *  gives 39, 17, 54). The game draws it plainly red instead; the user chose the editor's look. Its alpha scales the
 *  ramp's, so the shallows still fade out at the shore. */
export function waterRamp(look: WaterRamp, tint: number[] | null): WaterRamp {
  if (!tint) return { shallowMin: look.shallowMin, shallowMax: look.shallowMax, deepMin: look.deepMin, deepMax: look.deepMax };
  const [b, g, r, a = 255] = tint;
  const apply = (c: number[]) => [c[0] * (r / 255), c[1] * (g / 255), c[2] * (b / 255), c[3] * (a / 255)];
  return { shallowMin: apply(look.shallowMin), shallowMax: apply(look.shallowMax), deepMin: apply(look.deepMin), deepMax: apply(look.deepMax) };
}

/**
 * The tileset's deep HD water colour (sRGB 0–255) without the sky's reflection (hdwater.ts adds that): the 200 and 800
 * deep bands of flat maps with the w3i's reflectivity 0, View Entire Map (we-drive, HD, branch water-render-we,
 * 2026-11-14; all eighteen tilesets of the editor's list; Felwood, Dungeon, Underground and Outland are black). The
 * same depth tables fit all (hdwater.ts: mostly within 3 levels; Underground's 109 deep 11 off in blue; Sunken Ruins'
 * shallows have a colour of their own, HD_SHALLOW). Reforged's water doesn't take its colour from Water.slk's HD
 * ramp (Lordaeron's is green, 0, 200, 80; Northrend's near white; Barrens' pink). The colours measured before (map 03's lake 22, 57, 73; Cityscape's city pool
 * 50, 61, 121; Murgul Oasis) had the reflection in them.
 */
export const HD_DEEP: Record<string, readonly [number, number, number]> = {
  L: [0, 48, 69], F: [0, 48, 69], W: [0, 48, 69], Q: [0, 48, 69], V: [0, 49, 69], A: [0, 39, 71], B: [6, 31, 27],
  N: [0, 39, 21], I: [0, 38, 21], Y: [36, 48, 126], X: [6, 34, 51], Z: [0, 91, 171], K: [5, 11, 4], J: [20, 22, 7],
  C: [0, 0, 0], D: [0, 0, 0], G: [0, 0, 0], O: [0, 0, 0],
};

/**
 * What a map's water tint leaves of HD water's own colour, per tileset (linear light, red, green, blue): per channel no
 * more than this times the tint's channel (0–1) squared, the water's own colour being the lesser of the two (a white
 * tint is the water untinted). Measured (we-drive, HD, game view, branch we-remeasure-hd, 2026-11-20: maps from
 * make-water-tilesets.mjs --tint with the w3i's reflectivity 0, the 200 deep band through
 * `--look 0,-1472,1200,304,70,90`). Lordaeron (untinted 0, 47.7, 69): grey tints 255, 224, 192, 160, 128, 96, 64 gave
 * blue 69, 59, 50, 41, 31, 22, 12 and green 47.7, 48.7, 47.3, 47.2, 48.1, 41, 25; one channel at 64 and the others at
 * 255 the same in that channel (255, 64, 64: 0, 25, 12; 64, 255, 64: 0, 48, 12; 64, 64, 255: 0, 25, 69; 255, 128, 64:
 * 0, 48.7, 12), so each channel by its own tint. Sunken Ruins (0, 91, 175): 128 gave 0, 43, 106, 64 0, 18, 52.
 * Northrend (0, 36 to 39, 21): 128 gave 0, 39, 21, 64 0, 22, 14. Within 2.1 levels everywhere. So the bound isn't the
 * deep colour scaled alike on every tileset (Lordaeron's green keeps its full colour down to the tint 128, Sunken Ruins'
 * falls with the square from 255 on). Red can't be seen on these three (their deep red is 0): taken as green's.
 * Lordaeron's Fall, Winter, Village and Village Fall (the same deep colour) as Lordaeron, Icecrown as Northrend; any
 * other tileset falls with the square in every channel (its deep colour as the bound), not measured. The bed seen
 * through isn't tinted (red at 96 deep 9 to 12 under every grey tint on Lordaeron).
 */
const TINT_L = [0.156, 0.156, 0.06] as const, TINT_N = [0.127, 0.127, 0.07] as const;
export const HD_TINT_CAP: Record<string, readonly [number, number, number]> = {
  L: TINT_L, F: TINT_L, W: TINT_L, Q: TINT_L, V: TINT_L, Z: [0.105, 0.105, 0.56], N: TINT_N, I: TINT_N,
};

/** HD water's own colour `own` (sRGB 0–255) on a tileset whose deep colour is `deep` under a map's water tint
 *  (war3map.w3i, stored blue, green, red, alpha; null when its tinting is off): HD_TINT_CAP, sRGB 0–1. A colour other
 *  than the deep one (Sunken Ruins' shallow colour, not measured tinted) is bound in the same proportion to itself. */
function tintedHd(tileset: string, own: readonly number[], deep: readonly number[], tint: readonly number[] | null): [number, number, number] {
  if (!tint) return [own[0] / 255, own[1] / 255, own[2] / 255];
  const cap = HD_TINT_CAP[tileset.toUpperCase()];
  const t = [tint[2], tint[1], tint[0]].map((v) => Math.min(1, Math.max(0, (Number.isFinite(v) ? v : 255) / 255)));
  return [0, 1, 2].map((i) => {
    const o = decode(own[i]), d = decode(deep[i]);
    const bound = cap && d > 0 ? (cap[i] / d) * o : o;
    const tinted = bound * t[i] * t[i];
    return tinted >= o ? own[i] / 255 : encode(tinted) / 255;
  }) as [number, number, number];
}

/**
 * The water's deep colour in HD (sRGB, 0–1): the tileset's (HD_DEEP; Northrend's for one not measured), under the map's
 * water tint (`tint`: war3map.w3i's, stored blue, green, red, alpha; null when its tinting is off) no more than
 * HD_TINT_CAP allows.
 */
export function hdWaterColor(tileset: string, tint: readonly number[] | null): [number, number, number] {
  const deep = HD_DEEP[tileset.toUpperCase()] ?? HD_DEEP.N;
  return tintedHd(tileset, deep, deep, tint);
}

/**
 * The tilesets whose shallow HD water has another colour than the deep (sRGB 0–255): Sunken Ruins' is turquoise over
 * its blue. From the editor's game view (branch hd-deep-water, 2026-11-20: bands 8 to 200 deep with the w3i's
 * reflectivity 0, the bed's share taken away by hdwater.ts's path tables): the colour the water itself needs is
 * 0, 122 to 124, 164 to 170 in every band from 8 to 56 deep, 0, 115, 171 at 64, the deep colour from 72; how much of it
 * a depth has is hdwater.ts HD_SHALLOW_SHARE. (View Entire Map, branch water-render-we, gave 0, 142, 181 with the bed's
 * share by the depth alone.) The others' shallow bands fit their deep colour within 3 levels (Cityscape's blue 5 at 64
 * deep).
 */
export const HD_SHALLOW: Record<string, readonly [number, number, number]> = { Z: [0, 123, 167] };

/** The water's shallow colour in HD (sRGB, 0–1): the tileset's where it has one (HD_SHALLOW), else its deep colour
 *  (hdWaterColor: one colour at every depth); under the map's water tint as the deep colour (not measured on Sunken
 *  Ruins). */
export function hdWaterShallow(tileset: string, tint: readonly number[] | null): [number, number, number] {
  const own = HD_SHALLOW[tileset.toUpperCase()];
  return own ? tintedHd(tileset, own, HD_DEEP[tileset.toUpperCase()] ?? HD_DEEP.N, tint) : hdWaterColor(tileset, tint);
}

/** An image's mean red and green (0–1), from a small mip level; null if it can't be decoded. For the water's normal
 *  map: the lean its waves go around (the game's is a little off the middle, 0.496 and 0.481). */
export function meanRedGreen(img: DecodedImage): [number, number] | null {
  try {
    let level = 0;
    while (level + 1 < img.mipCount && img.height >> (level + 1) >= 16) level++;
    const { rgba } = img.mip(level);
    let red = 0, green = 0;
    for (let p = 0; p < rgba.length; p += 4) { red += rgba[p]; green += rgba[p + 1]; }
    const n = (rgba.length / 4) * 255;
    return rgba.length ? [red / n, green / n] : null;
  } catch {
    return null;
  }
}

/** Until the game's water is known: an untextured blue-grey ramp. */
export const WATER_DEFAULT: WaterLook = {
  frames: [], rate: 1, lit: true,
  shallowMin: [0.12, 0.32, 0.5, 0.25], shallowMax: [0.12, 0.32, 0.5, 0.6], deepMin: [0.12, 0.32, 0.5, 0.6], deepMax: [0.1, 0.27, 0.45, 0.85],
};
