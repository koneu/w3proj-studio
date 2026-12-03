// HD water as the World Editor draws it (we-drive, HD, branch water-render-we, 2026-11-14; docs/testing/terrain-and-water.md "HD water"):
// in linear light, the bed seen through the water, the water's own colour by its depth, and a reflection of the sky
// that depends on where the view looks (the editor's water is lighter towards the west and the south: its environment
// map is bright there), scaled by the map's water settings (war3map.w3i: reflectivity, environment map reflectivity).
//
//   out = enc(through(p) · dec(bed) + own(p) · dec(deep) + reflect(d) · (k · sky(R) + green − dim · (through · bed + own · deep)))
//
// sky(R) the game's sky cube along R near the horizon, HD_SKY higher up (HD_CUBE_GAIN, HD_CUBE_TO_SKY; HD_SKY alone where
// the cube isn't read), green the cube's green along R at
// grazing views, in the green channel only (hdGraze; none without the cube).
//
// d the depth (world units, ground to surface), p the water's thickness along the camera's axis (hdWaterPath: the view's
// path through it, d over the cosine of the view's angle from straight down, times the cosine of the view's angle from
// the camera's axis, less as the camera tilts: HD_WATER_TILT), deep the tileset's deep colour (hdWaterColor; towards its shallow
// colour in shallow water where it has one: hdShallowAt), R the view reflected on
// a flat surface, k = reflectivity / 10 · environment map reflectivity / 100, dim = HD_REFLECT_DIM · reflectivity / 10.
// The water shader (renderer.ts WATER_FS) does the same through HD_WATER_GLSL; hdWaterPixel is the same in TypeScript.

/** Depths (world units) of the reflection's and the shallow colour's tables below: the eight bands of the measuring
 *  maps, 0 and the depth where all is water. */
export const HD_WATER_DEPTHS = [0, 4, 12, 24, 38.4, 64, 96, 200] as const;
/**
 * The water's thicknesses along the camera's axis (world units, hdWaterPath) of HD_WATER_THROUGH and HD_WATER_OWN.
 */
export const HD_WATER_PATHS = [0, 4, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96, 104, 112, 120, 128, 148] as const;
/**
 * How much of the bed shows through (linear light) and how much of the tileset's deep colour is added, by the water's
 * thickness along the camera's axis (hdWaterPath): the view's path through it times the cosine of the view's angle from
 * that axis, what a depth picture's difference gives, and less the more the camera tilts from straight down
 * (HD_WATER_TILT). Looking straight down (we-drive, HD, game view, branch we-look-hd2, 2026-11-20: Lordaeron maps of
 * bands 8 to 800 deep, the w3i's reflectivity 0, `--look 0,Y,1200,270,70,90` over each band's middle, against the dry
 * ground's 133.8, 92.9, 27.6 there) the editor's water is one colour across the whole picture, also at its sides, 28°
 * off straight down, where the path through it is 13 % longer (96 deep: red 24 to 30 in every column): not the path.
 * The bed's share there at 8 to 112 deep: 0.861, 0.761, 0.643, 0.481, 0.397, 0.315, 0.243, 0.190, 0.127, 0.049, 0.005
 * (8, 16, 24, 40, 48, 56, 64, 72, 80, 96, 112), none from 128, the tables' knots. Through the angle of attack 304
 * (branch hd-deep-water's boxes, and the same session's 48 and 80 deep) the share is alike in the three columns of a
 * row and falls from the bottom row to the top as the thickness grows (0.98 to 1.49 of the depth), not as the path does
 * (the side columns' longer than the middle's). View Entire Map looks straight down as well (64 × 64 maps: the 96 deep
 * band 23 to 28, 44, 59 against the look's 27, 44, 58; 128 deep and more the deep colour alone). Fitted together with
 * HD_WATER_TILT on both: band means within 1.6 levels straight down and through 304, Barrens within 1.5 (not fitted on).
 */
export const HD_WATER_THROUGH = [1, 0.925, 0.861, 0.762, 0.646, 0.567, 0.484, 0.401, 0.314, 0.239, 0.197, 0.133, 0.073, 0.047, 0.024, 0.005, 0.002, 0, 0] as const;
export const HD_WATER_OWN = [0, 0.026, 0.061, 0.116, 0.171, 0.222, 0.272, 0.328, 0.399, 0.461, 0.501, 0.567, 0.669, 0.696, 0.782, 0.84, 0.863, 0.988, 1] as const;
/**
 * How much less water a camera tilted from straight down counts (hdWaterPath: the thickness times 1 − HD_WATER_TILT ×
 * (1 − the sine of the camera's angle below the horizon)). Through the same thickness the editor's angle of attack 304
 * shows more of the bed than its straight-down camera, in one session alike (48 deep: 0.42 of it where straight down
 * shows 0.36 at that thickness; 80 deep 0.124 against 0.098): as through 0.90 to 0.96 of the thickness. Fitted on
 * those two cameras only. A camera nearer the horizon counts no less than 304 does (HD_TILT_MOST).
 */
export const HD_WATER_TILT = 0.38;
/**
 * The most the tilt counts (1 − the sine of the camera's angle below the horizon, at most this): the angle of attack
 * 304's. Cameras flatter than that show no more of the bed (we-drive, HD, game view, branch feat-hd-water-sky,
 * 2026-12-02: wt-L.w3x with the w3i's reflectivity 0, `--look center,1200,A,70,R` at 330 and 340 turned to the four
 * sides): taken further, as before, the bed showed 10 to 30 % brighter than the editor's in the bottom half (red 121
 * against 79 linear ×1000 at 340 looking south), and the pictures' mean difference at 330 and 340 was 0.2 to 2.4 higher.
 */
export const HD_TILT_MOST = 0.17;
/** The flattest view the path is taken for (the cosine of its angle from straight down): a view along the surface
 *  would make the path endless. */
export const HD_PATH_FLATTEST = 0.2;
/**
 * How much of the reflection water of a depth shows (the same maps, reflectivity 10, over Water off, through
 * hdWaterPixel; 1.4 levels mean, 6 at most over all bands, five columns and the four tilesets). Water 30 to 60 deep
 * shows a little more of it than deep water.
 */
export const HD_REFLECT_DEPTH = [0, 0.09, 0.365, 0.925, 1.155, 1.025, 1.005, 1] as const;
/**
 * How much darker the reflection-less colour gets per 10 of the w3i's reflectivity (environment map reflectivity 0
 * against reflectivity 0: deep Lordaeron water 0, 45, 65 against 0, 48, 69, 0.887 of it in linear light).
 */
export const HD_REFLECT_DIM = 0.113;
/**
 * How much of a tileset's shallow colour its water has instead of the deep colour, by depth (linear light; the depths
 * HD_SHALLOW_DEPTHS): Sunken Ruins' water is turquoise in the shallows and blue in the deep (renderer.ts HD_SHALLOW),
 * which one colour can't give. In the editor's game view (branch hd-deep-water, 2026-11-20: its bands 8 to 200 deep
 * with the reflection off, the bed's share by the path) the water's own colour is the same from 8 to 56 deep, two
 * thirds of the way to the deep colour at 64 and the deep colour from 72: Water.slk's shallow and deep levels (64 and
 * 72 of 128). Band means within 2 levels from 8 to 64 deep. (The View Entire Map fit before, branch water-waves-we,
 * went down from 24 to 96.)
 */
export const HD_SHALLOW_DEPTHS = [0, 60, 72] as const;
export const HD_SHALLOW_SHARE = [1, 1, 0] as const;
/**
 * The sky the water reflects (linear light, at the w3i's default reflectivity 10 and environment map reflectivity 100),
 * by the reflected view R (unit, z up): a second-order spherical-harmonic fit per channel (constant, x, y, z, xy, yz,
 * xz, x² − y², 3z² − 1) over 37,000 blocks of 16 × 16 pixels of deep water seen through ten cameras (eight turns of the
 * editor's opening camera at 3000, two at 1500) and View Entire Map: 3.1 levels mean per block, under 2 per picture
 * (the ripples are most of the rest). Brightest where R points west, south and up; reflectivity 20 and 40 gave twice
 * and four times it, environment map reflectivity 50 half (the same pictures). R is taken no flatter than
 * HD_SKY_LOWEST above the horizon, the flattest the cameras saw.
 */
export const HD_SKY: readonly (readonly number[])[] = [
  [-0.03199, 0.0499, 0.00366, 0.1136, 0.03531, -0.05683, -0.12811, 0.00374, -0.01953],
  [-0.01279, 0.04512, -0.00611, 0.08642, 0.0296, -0.04034, -0.12253, 0.00487, -0.01268],
  [-0.01282, 0.03061, -0.02115, 0.0862, 0.02473, -0.01201, -0.09247, 0.0027, -0.01523],
];
export const HD_SKY_LOWEST = 0.54;
/**
 * How much of a model's colour (linear light, as drawn) HD water reflects where the model standing in it is mirrored,
 * in place of HD_SKY (renderer.ts drawWaterMirror). The World Editor mirrors a footman and a tree standing in a lake
 * under their waterline (we-drive, HD, 2026-12-03, make-water-lake.mjs 40 deep, `--look 1408,256,1000,330`): the
 * footman's red shield lifts the water's red by about 20 levels there.
 */
export const HD_MIRROR_GAIN = 0.13;
/**
 * Only what stands near the surface shows in the water's mirror: fully up to the first height above the surface (world
 * units), fading out to the second (smoothstep). The editor mirrors the lower part of a footman 40 deep and a tree's
 * trunk 100 deep, not the tree's crown, which a flat mirror would show in the lake in front of it (we-drive, HD,
 * 2026-12-03, `--look 1408,256,1000,330`).
 */
export const HD_MIRROR_FADE: readonly [number, number] = [20, 60];

/**
 * Per tileset, a sky the water reflects alike in every direction (linear light, at the default settings), in place of
 * HD_SKY: the water's environment map isn't the same sky everywhere. Every tileset of the editor's list but Outland
 * showed Lordaeron's within 3 levels (we-drive, HD, 2026-11-17, branch we-terrain-2: eight bands of depth over all
 * eighteen tilesets, View Entire Map; the black-based Felwood, Dungeon and Underground too, 49, 56, 56 against 49, 56,
 * 56 at the first band); Outland's deep water showed 23, 10, 11 (96 to 800 deep) where Lordaeron's sky gave 62, 63, 59.
 * Through the opening camera turned to the four sides over 200 deep water (branch we-compare-13, 2026-11-19) its red
 * stayed 22 to 25 in every part of every picture, where Lordaeron's sky darkened to that mean (a tint, before) gave 15
 * to 38 (brightest looking south and west, as HD_SKY); green and blue are 7 to 21 in patches with straight edges (the
 * environment map's faces, which this doesn't draw), 13 on the mean. So no direction: 23, 13, 13 everywhere deep.
 * `waves`: how much of HD_WAVE_LIGHT its waves have. The editor's deep Outland water varies by 3.4, 3.5, 5.1 levels
 * (standard deviation over 300 x 200 pixels); the full wave light, made for Lordaeron's brighter sky, gave 7, 12, 10
 * with a quarter of the pixels cut at black, which lifted the mean by 6 levels.
 */
export interface FlatSky { sky: readonly [number, number, number]; waves: number }
export const HD_SKY_FLAT: Record<string, FlatSky> = { O: { sky: [0.0086, 0.004, 0.004], waves: 0.2 } };

/** HD_SKY_FLAT of a tileset, null for the others (they reflect HD_SKY). */
export const hdSkyFlat = (tileset: string): FlatSky | null => HD_SKY_FLAT[tileset.toUpperCase()] ?? null;

/**
 * Per tileset, how much deeper (world units) its water hides the bed than its depth says: the bed's share and the deep
 * colour's (HD_WATER_THROUGH, HD_WATER_OWN) are taken for the depth plus this. Outland's (we-drive, HD, game view,
 * branch we-remeasure-hd, 2026-11-20: wt-O with bands 128, 160 and 200 deep at Lordaeron's surface, 25.6, 57.6 and 97.6
 * under Outland's, whose Water.slk height is -1.5 against -0.7; straight down and through the angle of attack 304 over
 * each band, the dry nv-O's 80.4, 21.7, 0 for the bed): the editor's red 51.7, 34.0, 22.3 straight down and 46.9, 28.3,
 * 23.7 through 304, where the plain depth gave 65.6, 48.8, 28.1 and 64.1, 44.6, 24.3; 28 more gives every one within 1
 * level of red (0.6 mean; 20 and 36 are 3 off). The other tilesets' bands fit the depth itself (hd-deep-water,
 * we-look-hd2). Why Outland's water is thicker isn't known (its texture is TeamColor, its alpha ramp 255 throughout).
 */
export const HD_DEPTH_EXTRA: Record<string, number> = { O: 28 };
/** The depth (world units) from which HD_DEPTH_EXTRA counts in full: less in shallower water, none at the shore, so
 *  the water doesn't hide more bed as soon as it starts. A guess: the shallowest band measured was 25.6 deep. */
export const HD_DEPTH_EXTRA_FULL = 16;

/** HD_DEPTH_EXTRA of a tileset, 0 for the others. */
export const hdDepthExtra = (tileset: string): number => HD_DEPTH_EXTRA[tileset.toUpperCase()] ?? 0;

/** The depth the bed's and the deep colour's tables are taken for: `depth` plus the tileset's `extra` (HD_DEPTH_EXTRA),
 *  that in full from HD_DEPTH_EXTRA_FULL deep, less towards the shore. */
export function hdTableDepth(depth: number, extra: number): number {
  if (!(depth > 0)) return depth;
  return depth + extra * Math.min(1, depth / HD_DEPTH_EXTRA_FULL);
}

/** The map's HD water settings that the picture depends on (war3map.w3i's `water`: 0–100 each); the defaults a new
 *  map has (10, 100) when the file has none. */
export interface HdWaterSettings { reflectivity: number; environment: number; waves: number }
export const HD_WATER_DEFAULTS: HdWaterSettings = { reflectivity: 10, environment: 100, waves: 100 };
/** The settings the reflection goes by. */
export type HdReflectSettings = Pick<HdWaterSettings, "reflectivity" | "environment">;

/** The w3i's `water` block as HdWaterSettings (reflectivity, environmentMapReflectivity, wavesNormalMapStrength): the
 *  defaults for what's missing or not a number. */
export function hdWaterSettings(water: unknown): HdWaterSettings {
  const w = (water && typeof water === "object" ? water : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : d);
  return {
    reflectivity: num(w.reflectivity, HD_WATER_DEFAULTS.reflectivity), environment: num(w.environmentMapReflectivity, HD_WATER_DEFAULTS.environment),
    waves: num(w.wavesNormalMapStrength, HD_WATER_DEFAULTS.waves),
  };
}

/** The reflection's scale (k) and the dimming of the rest (dim) for these settings: the shader's uReflect. */
export function hdReflectScale(s: HdReflectSettings): [number, number] {
  return [(s.reflectivity / 10) * (s.environment / 100), HD_REFLECT_DIM * (s.reflectivity / 10)];
}

/**
 * How much of its reflection HD water keeps under the map's water tint (war3map.w3i, stored blue, green, red, alpha;
 * null when its tinting is off): 1 untinted or white, 0.83 + 0.17 green² of the tint's green (0 to 1) otherwise. Measured
 * (we-drive, HD, game view, branch fix-water-cluster, 2026-11-29; make-water-tilesets.mjs --tint with the w3i's
 * reflectivity 10, the 200 deep Lordaeron band through `--look 0,-1472,1200,304,70,90`, six frames 0.7 s apart each):
 * the red, which has only the reflection in it there (the deep colour has none), is 0.83 of the untinted one under
 * 255, 64, 64, 0.95 under 64, 255, 64, and in single frames 0.86 under 255, 128, 128, 0.83 under grey 128 and 0.87
 * under 64, 64, 255; so the reflection is smaller as the tint's green is, not by its red or its brightness. With
 * 255, 64, 64 the six frames' linear mean of the band was 0.01594, 0.03014, 0.02748 against Studio's 0.0181, 0.03274,
 * 0.02917 before this.
 */
export function hdTintReflect(tint: readonly number[] | null): number {
  if (!tint) return 1;
  const g = Math.min(1, Math.max(0, (Number.isFinite(tint[1]) ? tint[1] : 255) / 255));
  return 0.83 + 0.17 * g * g;
}

const table = (t: readonly number[], d: number, D: readonly number[] = HD_WATER_DEPTHS): number => {
  if (!(d > 0)) return t[0];
  for (let i = 1; i < D.length; i++) if (d <= D[i]) return t[i - 1] + ((t[i] - t[i - 1]) * (d - D[i - 1])) / (D[i] - D[i - 1]);
  return t[D.length - 1];
};

/** The thickness of water of a depth (world units) along the camera's axis as the tables count it: the view's path
 *  through it (the depth over the cosine of the view's angle from straight down, no flatter than HD_PATH_FLATTEST)
 *  times the cosine of the view's angle from the camera's axis, less by the camera's tilt (HD_WATER_TILT). `view` from
 *  the eye to the point and `forward` the camera's axis, any length; a camera looking straight down when not given. */
export function hdWaterPath(depth: number, view: readonly number[], forward: readonly number[] = [0, 0, -1]): number {
  const len = Math.hypot(view[0], view[1], view[2]), flen = Math.hypot(forward[0], forward[1], forward[2]);
  const path = depth / Math.max(len > 0 ? -view[2] / len : 1, HD_PATH_FLATTEST);
  if (!(len > 0 && flen > 0)) return path;
  const along = (view[0] * forward[0] + view[1] * forward[1] + view[2] * forward[2]) / (len * flen);
  return path * Math.max(along, HD_PATH_FLATTEST) * (1 - HD_WATER_TILT * Math.min(1 + forward[2] / flen, HD_TILT_MOST));
}

/** HD water at a depth (world units) seen along a path through it (world units, hdWaterPath; the depth itself
 *  looking straight down): the bed's share, the deep colour's (by the path), the reflection's (by the depth). */
export function hdWaterAt(depth: number, path = depth): { through: number; own: number; reflect: number } {
  return { through: table(HD_WATER_THROUGH, path, HD_WATER_PATHS), own: table(HD_WATER_OWN, path, HD_WATER_PATHS), reflect: table(HD_REFLECT_DEPTH, depth) };
}

/** How much of the tileset's shallow colour (against its deep colour) water of a depth has. */
export function hdShallowAt(depth: number): number {
  return table(HD_SHALLOW_SHARE, depth, HD_SHALLOW_DEPTHS);
}

/** The reflected view as the sky is looked up with: unit, at least HD_SKY_LOWEST up. */
function skyDir(r: readonly number[]): [number, number, number] {
  const len = Math.hypot(r[0], r[1], r[2]) || 1;
  let [x, y, z] = [r[0] / len, r[1] / len, r[2] / len];
  if (z < HD_SKY_LOWEST) {
    const flat = Math.hypot(x, y) || 1, side = Math.sqrt(1 - HD_SKY_LOWEST ** 2);
    [x, y, z] = [(x / flat) * side, (y / flat) * side, HD_SKY_LOWEST];
  }
  return [x, y, z];
}

/** The sky the water reflects along R (linear light, at the default settings; never below 0). */
export function hdSky(r: readonly number[]): [number, number, number] {
  const [x, y, z] = skyDir(r);
  const f = [1, x, y, z, x * y, y * z, x * z, x * x - y * y, 3 * z * z - 1];
  return HD_SKY.map((c) => Math.max(0, c.reduce((a, v, i) => a + v * f[i], 0))) as [number, number, number];
}

/**
 * The game's water sky cube (terrain-viewer groundart.ts HD_WATER_CUBE) as a lookup: its colour (linear light) along a
 * direction of the cube's own axes (hdCubeDir). Where it is read, the water reflects it in place of HD_SKY.
 */
export type SkyCube = (dir: readonly number[]) => readonly [number, number, number];
/** A direction R (z up) as the cube is looked up: the cube's y is up, so (x, z, −y) (hdwatercube.test.ts). */
export const hdCubeDir = (r: readonly number[]): [number, number, number] => [r[0], r[2], -r[1]];
/**
 * How much of the cube the water reflects along R (linear light, red, green, blue; at the w3i's default reflectivity 10
 * and environment map reflectivity 100, which scale it as they scale HD_SKY). The cube's second half, looked up
 * along R as it is, without a share by the view's angle: the editor's reflection (its reflectivity 10 picture less its
 * reflectivity 0 one, the same view; reflectivity 20 gives twice that) is grey and follows the cube's brightness near
 * the horizon too (we-drive, HD, game view, branch feat-hd-water-sky, 2026-12-02, wt-L.w3x, `--look center,1200,340,70,R`,
 * linear ×1000 at 6 to 17° below the horizon: looking west 69, south 40 to 72, east 12 to 19, north 5, where the cube's
 * west is its brightest, its north darkest), and gets no stronger towards it (40 at 6°, 72 at 17° looking south). 0.105
 * (the gain that fits HD_SKY's shape) made the pictures up to 3.1 levels further from the editor's than this.
 */
export const HD_CUBE_GAIN: readonly [number, number, number] = [0.09, 0.09, 0.0874];
/**
 * Where the reflection goes from the cube to HD_SKY: R's height (its z, unit) from which HD_SKY takes over, smoothly, to
 * where it has it all. HD_SKY was fitted where the camera looks steeply (270 to 304) and fits the editor there better
 * than the cube (304 looking west: mean difference 5.0 with HD_SKY above 0.7, 6.7 with the cube everywhere); near
 * the horizon, which it doesn't reach (HD_SKY_LOWEST), the cube is better at every angle measured (330 and 340: 0.1 to
 * 4.9 levels; straight down the cube alone was 1.7 better looking east, 0.2 north).
 */
export const HD_CUBE_TO_SKY: readonly [number, number] = [0.5, 0.7];

/** HD_SKY's share of the reflection along a direction R of height `z` (unit): 0 to HD_CUBE_TO_SKY[0], 1 from [1]. */
export function hdCubeToSky(z: number): number {
  const t = Math.min(1, Math.max(0, (z - HD_CUBE_TO_SKY[0]) / (HD_CUBE_TO_SKY[1] - HD_CUBE_TO_SKY[0])));
  return t * t * (3 - 2 * t);
}
/**
 * Green the water adds at grazing views, by the cube's green along R, whatever the w3i's reflectivity says (it is there
 * at reflectivity 0 too, red and blue untouched): share · (1 − cos)^power · cube green, cos the view's angle from straight
 * down. The same pictures with reflectivity 0: deep Lordaeron water at 340 is 0, 87, 60 (linear ×1000) looking south
 * where its own colour is 0, 30, 60, looking west 0, 114, 59, east 0, 48, 60, north 0, 36, 60 (the cube's green along R
 * in that order), the excess falling from 55 at 8° below the horizon to 8 at 29° (looking south): share 0.24 and power
 * 4.6 fit that fall; 0.2 the pictures, which the waves blur.
 */
export const HD_GRAZE = { share: 0.2, power: 4.6 } as const;

/** HD_GRAZE's factor of the cube's green for a view (from the eye to the point; any length). */
export function hdGraze(view: readonly number[]): number {
  const len = Math.hypot(view[0], view[1], view[2]) || 1;
  return HD_GRAZE.share * (1 - Math.min(1, Math.max(0, -view[2] / len))) ** HD_GRAZE.power;
}

/** What the water reflects along R and the green it adds at its view (both linear light, at the default settings):
 *  where there is a cube, the cube's near the horizon and HD_SKY higher up (HD_CUBE_TO_SKY), and the cube's green;
 *  else HD_SKY and no green (HD_SKY doesn't reach the horizon, where it is). */
export function hdReflected(r: readonly number[], view: readonly number[], cube: SkyCube | null = null): { sky: [number, number, number]; green: number } {
  const fitted = hdSky(r);
  if (!cube) return { sky: fitted, green: 0 };
  const len = Math.hypot(r[0], r[1], r[2]) || 1;
  const c = cube(hdCubeDir([r[0] / len, r[1] / len, r[2] / len]));
  const share = hdCubeToSky(r[2] / len);
  return { sky: [0, 1, 2].map((i) => c[i] * HD_CUBE_GAIN[i] * (1 - share) + fitted[i] * share) as [number, number, number], green: hdGraze(view) * c[1] };
}

/**
 * HD water's waves (the editor's blotches; we-drive, HD, branch water-waves-we, 2026-11-14: 200 deep Lordaeron water
 * seen straight down from 1500 and 3000 and through the opening camera, several pictures a second or so apart). Seen
 * straight down the pattern is the green channel of the game's water normal map (ReplaceableTextures\Water\Water_Normal:
 * the surface's lean to north and south, ridges lying east-west): its autocorrelation falls to half over 24 world
 * units east-west and 9 north-south, as the map's green at 1024 units a repeat (12.7 and 4.8 of its 512 texels; its
 * red, the lean to east and west, is as wide as long: 7.8 and 9.7). Two pictures a few seconds apart match where one
 * is moved north-east and, as well, where it is moved south-west, by 45 units a second each way east and north: two
 * layers drifting against each other. `size`: world units per repeat; `drift`: world units a second (x east, y
 * north); `offset`: where a layer starts (repeats; the second lies a quarter repeat off, so the two never lie on each
 * other).
 */
export const HD_WAVES: readonly { size: number; drift: readonly [number, number]; offset: readonly [number, number] }[] = [
  { size: 1024, drift: [45, 45], offset: [0, 0] },
  { size: 1024, drift: [-45, -45], offset: [0.25, 0.25] },
];
/**
 * How much light a wave adds to or takes from the reflection (linear light, red, green, blue), per unit of lean
 * (hdWaveLean), at the w3i's default wave strength 100 and reflection settings. The editor's waves are about as
 * strong whatever the sky behind them: 0.003 to 0.008 in green (standard deviation without the smooth trend, 16 px)
 * over water whose reflection is 0.013 to 0.08, the same pattern in all three channels (correlation 0.9), red and
 * blue three quarters of green. An amount added, which a wave and its opposite cancel: the water's mean colour
 * (linear light) stays as it is without waves, which is what hdwater's other tables are fitted on.
 */
export const HD_WAVE_LIGHT: readonly [number, number, number] = [0.041, 0.055, 0.041];
/**
 * How much of the normal map's red (the lean to east and west) the pattern has beside its green, per unit of the
 * view's level part (0 looking straight down, 0.56 through the opening camera at its middle): none seen straight
 * down, and through the opening camera, turned north, east and west, about as much as green (1.5 times the red,
 * whose spread is two thirds of green's): the blotches there are half as long for their width (autocorrelation 7.6
 * by 4.1 px from 3000; green alone gives 10.7 by 3.3, with the red 7.9 by 4.2).
 */
export const HD_WAVE_RED = 2.7;
/** The spread of the normal map's red against its green's (0.053 and 0.079 of the −1 to 1 range). */
const WAVE_RED_SPREAD = 0.67;

/**
 * A wave's lean as the reflection shows it: the two layers' summed green and red away from their means (`green`,
 * `red`; the map's range −1 to 1), the red by how level the view is (`view`: from the eye to the point, any length),
 * scaled so the pattern keeps its strength whatever the mix.
 */
export function hdWaveLean(red: number, green: number, view: readonly number[]): number {
  const level = Math.hypot(view[0], view[1]) / (Math.hypot(view[0], view[1], view[2]) || 1);
  const share = HD_WAVE_RED * level;
  return (green + share * red) / Math.sqrt(1 + (share * WAVE_RED_SPREAD) ** 2);
}

/** Where the two layers have drifted to after `seconds` (the texture coordinates' offsets, 0–1: x and y of the first,
 *  then of the second; y counts down the texture, so north is minus). */
export function hdWaveShift(seconds: number): [number, number, number, number] {
  const part = (v: number) => v - Math.floor(v);
  // The time is folded first: 32-bit uniforms couldn't hold a day's seconds times the drift exactly.
  const at = (l: (typeof HD_WAVES)[number], k: 0 | 1) => {
    const speed = ((k ? 1 : -1) * l.drift[k]) / l.size;
    return part(l.offset[k] + (speed ? (seconds % (1 / Math.abs(speed))) * speed : 0));
  };
  const [a, b] = HD_WAVES;
  return [at(a, 0), at(a, 1), at(b, 0), at(b, 1)];
}

/** The waves' light for a map's settings (the shader's uWaveLight): HD_WAVE_LIGHT at wave strength 100, none at 0. */
export function hdWaveLight(s: Pick<HdWaterSettings, "waves">): [number, number, number] {
  return HD_WAVE_LIGHT.map((v) => v * (s.waves / 100)) as [number, number, number];
}

export const decode = (v: number): number => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const encode = (l: number): number => { const c = Math.min(1, Math.max(0, l)); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); };

/**
 * One pixel of HD water (sRGB 0–255): over a bed of colour `bed` (sRGB 0–255), `depth` deep, the tileset's deep colour
 * `deep` (sRGB 0–1, hdWaterColor), seen along the view `view` (from the eye to the point; any length), with the map's
 * water settings; `shallow` the tileset's shallow colour where it has one (sRGB 0–1, hdWaterShallow; else the deep colour
 * all the way); `lean` where a wave is (the normal map's green away from its mean, both layers added: HD_WAVE_LIGHT;
 * 0 for flat water); `flatSky` the tileset's sky where it has one of its own (hdSkyFlat); `forward` the camera's axis
 * (any length; straight down when not given: hdWaterPath); `extra` the tileset's HD_DEPTH_EXTRA (hdDepthExtra); `cube`
 * the game's sky cube where it was read (hdReflected; HD_SKY without). What the water shader draws, without its shadows,
 * edge and fog.
 */
export function hdWaterPixel(bed: readonly number[], depth: number, deep: readonly number[], view: readonly number[], settings: HdReflectSettings & { waves?: number } = HD_WATER_DEFAULTS, shallow: readonly number[] = deep, lean = 0, flatSky: FlatSky | null = null, forward: readonly number[] = [0, 0, -1], extra = 0, cube: SkyCube | null = null): [number, number, number] {
  const { through, own, reflect } = hdWaterAt(depth, hdWaterPath(hdTableDepth(depth, extra), view, forward));
  const [k, dim] = hdReflectScale(settings);
  const seen = hdReflected([view[0], view[1], -view[2]], view, cube);
  const sky = flatSky?.sky ?? seen.sky;
  // The grazing green: not on a tileset with a sky of its own (not measured there).
  const green = flatSky ? 0 : seen.green;
  const wave = hdWaveLight({ waves: settings.waves ?? HD_WATER_DEFAULTS.waves }).map((v) => v * (flatSky?.waves ?? 1));
  const share = hdShallowAt(depth);
  return [0, 1, 2].map((i) => {
    const colour = decode(deep[i] * 255) + (decode(shallow[i] * 255) - decode(deep[i] * 255)) * share;
    const under = through * decode(bed[i]) + own * colour;
    return encode(under + reflect * (k * (sky[i] + wave[i] * lean) + (i === 1 ? green : 0) - dim * under));
  }) as [number, number, number];
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const arr = (t: readonly number[]) => `float[${t.length}](${t.map(f).join(", ")})`;
const sky = (k: number) => `vec3(${HD_SKY.map((c) => f(c[k])).join(", ")})`;

/** GLSL of `table` over the knots `knots` (held in the constant `KNOTS`): `float NAME(float t[n], float d)`. */
const tableGlsl = (name: string, knots: string, k: readonly number[]) => `
const float ${knots}[${k.length}] = ${arr(k)};
float ${name}(float t[${k.length}], float d) {
  if (d <= 0.0) return t[0];
  for (int i = 1; i < ${k.length}; i++) if (d <= ${knots}[i]) return mix(t[i - 1], t[i], (d - ${knots}[i - 1]) / (${knots}[i] - ${knots}[i - 1]));
  return t[${k.length - 1}];
}`;

/** GLSL of the above: hdWaterPath, hdWaterAt (as vec3 through, own, reflect), hdShallowAt, hdTableDepth, hdSky,
 *  hdGraze, HD_CUBE_GAIN, hdCubeToSky, hdWaveLean, srgbDec, srgbEnc. */
export const HD_WATER_GLSL = `${tableGlsl("hdTable", "HD_DEPTHS", HD_WATER_DEPTHS)}${tableGlsl("hdPathTable", "HD_PATHS", HD_WATER_PATHS)}${tableGlsl("hdShallowTable", "HD_SHALLOW_DEPTHS", HD_SHALLOW_DEPTHS)}
// view: unit, from the eye to the point; forward: unit, the camera's axis.
float hdWaterPath(float d, vec3 view, vec3 forward) {
  return d / max(-view.z, ${f(HD_PATH_FLATTEST)}) * max(dot(view, forward), ${f(HD_PATH_FLATTEST)}) * (1.0 - ${f(HD_WATER_TILT)} * min(1.0 + forward.z, ${f(HD_TILT_MOST)}));
}
// view: unit, from the eye to the point.
float hdGraze(vec3 view) { return ${f(HD_GRAZE.share)} * pow(1.0 - clamp(-view.z, 0.0, 1.0), ${f(HD_GRAZE.power)}); }
const vec3 HD_CUBE_GAIN = vec3(${HD_CUBE_GAIN.map(f).join(", ")});
float hdCubeToSky(float z) { return smoothstep(${f(HD_CUBE_TO_SKY[0])}, ${f(HD_CUBE_TO_SKY[1])}, z); }
vec3 hdWaterAt(float d, float p) {
  return vec3(hdPathTable(${arr(HD_WATER_THROUGH)}, p), hdPathTable(${arr(HD_WATER_OWN)}, p), hdTable(${arr(HD_REFLECT_DEPTH)}, d));
}
float hdShallowAt(float d) { return hdShallowTable(${arr(HD_SHALLOW_SHARE)}, d); }
float hdTableDepth(float d, float extra) { return d <= 0.0 ? d : d + extra * min(1.0, d / ${f(HD_DEPTH_EXTRA_FULL)}); }
// r: unit (normalised in high precision by the caller).
vec3 hdSky(vec3 r) {
  if (r.z < ${f(HD_SKY_LOWEST)}) r = vec3(normalize(r.xy + vec2(1e-6, 0.0)) * ${f(Math.sqrt(1 - HD_SKY_LOWEST ** 2))}, ${f(HD_SKY_LOWEST)});
  vec3 c = ${sky(0)} + ${sky(1)} * r.x + ${sky(2)} * r.y + ${sky(3)} * r.z + ${sky(4)} * (r.x * r.y) + ${sky(5)} * (r.y * r.z)
    + ${sky(6)} * (r.x * r.z) + ${sky(7)} * (r.x * r.x - r.y * r.y) + ${sky(8)} * (3.0 * r.z * r.z - 1.0);
  return max(c, vec3(0.0));
}
// lean: the layers' summed red and green away from their means (−1 to 1); view: unit, from the eye to the point.
float hdWaveLean(vec2 lean, vec3 view) {
  float share = ${f(HD_WAVE_RED)} * length(view.xy);
  return (lean.y + share * lean.x) / sqrt(1.0 + share * share * ${f(WAVE_RED_SPREAD ** 2)});
}
vec3 srgbDec(vec3 s) { return mix(pow((s + 0.055) / 1.055, vec3(2.4)), s / 12.92, vec3(lessThanEqual(s, vec3(0.04045)))); }
vec3 srgbEnc(vec3 l) { l = clamp(l, 0.0, 1.0); return mix(1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, l * 12.92, vec3(lessThanEqual(l, vec3(0.0031308)))); }
`;
