// How a lit colour becomes a pixel, per graphics mode, as the World Editor shows it (measured with we-drive,
// 2026-11-08: flat ground of cliff.w3m under lighting models made for the purpose, pictures fitted per channel):
//
// - Classic (SD): texture × light, the light clamped to 1 per channel, as fixed-function lighting does. The editor's
//   ground is the same with View > Lighting on, off and in game view, on map 03 (light 0.97) and on cliff.w3m (1.36).
// - HD (Reforged): the texture taken as sRGB to linear light, multiplied by the light and an exposure, a little more
//   saturated (HD_SATURATION), through the ACES filmic curve (Narkowicz's fit) with the editor's shoulder, never
//   darker than the light without the exposure (hdTone), and back to sRGB. The saturation takes grass's red and blue
//   to nearly 0 (Lords_Grass_Diffuse 20, 124, 18 shows as 3, 131, 0), while dark grey ground keeps its colour; the
//   fit is 4 levels rms on bright pictures, where a plain multiply is 13–16 off. The editor's own light (View >
//   Lighting off) is exposure 0.70 on the texture.
//
// The lighting models' light reaches the HD picture weaker than it reads (see hdLight).

import type { SceneLight } from "./dnclight";
import type { UniformGl } from "./uniformcache";

/** 0: colour × light as it is (the model viewer); 1: classic (SD); 2: HD. */
export type Tone = 0 | 1 | 2;

/** The tone of a graphics mode setting ("sd", "hd", "de"; HD unless it's "sd"). */
export const toneOf = (graphicsMode: string | undefined): Tone => (graphicsMode === "sd" ? 1 : 2);

/** Exposure of the HD picture: what the editor's light without a lighting model (View > Lighting off) gives the
 *  texture, fitted on map 03 and cliff.w3m (0.70 and 0.71) against Studio's even light (1.01 on flat ground). */
export const HD_EXPOSURE = 0.7;

/**
 * The HD picture's shoulder: near white the editor's picture is brighter than the ACES curve, which reaches white
 * only slowly. Fitted (we-drive, 2026-11-08) on cliff.w3m's walls (red and green) and grass (green) under twelve
 * lighting variants together with the light of hdLight and shadeWrap: o + 46 o^10.4 (1 - o), o the curve's linear
 * value, white from o = 0.69 (sRGB 218) on, and the same as the curve below about 0.5 (sRGB 190). Plain ACES was 10.5
 * levels rms off (the bright grass 238 against 214, the walls' red 226 against 205), this 3.9.
 */
export const HD_SHOULDER = { gain: 46, power: 10.4 };

/**
 * A linear light value (texture × light × exposure) through the HD picture's curve, linear 0–1 out: ACES (Narkowicz's
 * fit) with the editor's shoulder (HD_SHOULDER), but never darker than the value without the exposure (x /
 * HD_EXPOSURE). The two meet at about sRGB 120; above, the curve is as fitted (it is about that value there anyway).
 * Below, ACES's toe made dark ground far too dark: the editor's HD view with View > Lighting off shows dark textures
 * as they are (we-drive, 2026-11-12, new flat 64×64 maps: Dungeon's Cave_Dirt_Diffuse, mean 30, 26, 25, as 30, 25,
 * 24; Icecrown's Ice_Dirt 29, 45, 49 as 27, 46, 49, level by level from sRGB 18 to 59), where the toe gave 13, 9, 8
 * and 12, 25, 28. The shaders' `toned` does the same per channel.
 */
export function hdTone(x: number): number {
  const v = Math.max(0, x);
  const o = Math.min(1, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14));
  return Math.min(1, Math.max(o + HD_SHOULDER.gain * o ** HD_SHOULDER.power * (1 - o), v / HD_EXPOSURE));
}

/** The linear light value hdTone takes to `y` (0–1, linear): the least that reaches it, for white the least that
 *  gives white (the curve rises where it isn't white yet). The picture's own values brought back before the curve,
 *  for blending over them there (the HD camera model: renderer.ts drawLinearShapes). GLSL: HD_CURVE_GLSL's
 *  `hdUncurve`. */
export function hdUntone(y: number): number {
  let lo = 0, hi = HD_UNTONE_MAX;
  for (let i = 0; i < HD_UNTONE_STEPS; i++) {
    const m = (lo + hi) / 2;
    if (hdTone(m) < y) lo = m; else hi = m;
  }
  return hi;
}
const HD_UNTONE_MAX = 16, HD_UNTONE_STEPS = 24;


/**
 * The HD picture's saturation, of the linear colour before the curve (hdSaturate): what keeps grass's red and blue
 * near 0 without ACES's toe (hdTone), where a darker curve would also darken grey ground. Fitted on map 03 (grass
 * 8, 120, 10 as with the toe, which matched the editor) and checked on Mount Hyjal's grass, whose darkest tenth of
 * red and blue is 0 in the editor's picture as with it (both 2026-11-12). Dark grey ground (Cave_Dirt) is all but
 * unchanged by it.
 */
export const HD_SATURATION = 1.05;

/** Rec. 709 luminance weights of linear light. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/** A linear colour (texture × light × exposure) with the HD picture's saturation (HD_SATURATION), before the curve
 *  (hdTone). The shaders' `toned` does the same. */
export function hdSaturate(rgb: readonly number[]): [number, number, number] {
  const l = LUMA[0] * rgb[0] + LUMA[1] * rgb[1] + LUMA[2] * rgb[2];
  return [0, 1, 2].map((c) => Math.max(0, l + HD_SATURATION * (rgb[c] - l))) as [number, number, number];
}

/** For fragment shaders: `hdSaturated(x)` (hdSaturate), `hdCurve(x)` (hdTone per channel, linear in and out) and
 *  `hdUncurve(y)` (hdUntone per channel). */
export const HD_CURVE_GLSL = `
vec3 hdSaturated(vec3 x) { float l = dot(x, vec3(${LUMA.join(", ")})); return max(vec3(l) + ${HD_SATURATION.toFixed(3)} * (x - vec3(l)), vec3(0.0)); }
float hdCurve1(float v) {
  v = max(v, 0.0);
  float o = min(1.0, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14));
  return min(1.0, max(o + ${HD_SHOULDER.gain.toFixed(3)} * pow(o, ${HD_SHOULDER.power.toFixed(3)}) * (1.0 - o), v / ${HD_EXPOSURE.toFixed(3)}));
}
vec3 hdCurve(vec3 v) { return vec3(hdCurve1(v.r), hdCurve1(v.g), hdCurve1(v.b)); }
float hdUncurve1(float y) {
  float lo = 0.0, hi = ${HD_UNTONE_MAX.toFixed(1)};
  for (int i = 0; i < ${HD_UNTONE_STEPS}; i++) { float m = 0.5 * (lo + hi); if (hdCurve1(m) < y) lo = m; else hi = m; }
  return hi;
}
vec3 hdUncurve(vec3 y) { return vec3(hdUncurve1(y.r), hdUncurve1(y.g), hdUncurve1(y.b)); }`;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** The HD picture's colour (sRGB, 0–1) of a texture colour `base` (sRGB, 0–1) under a light: the shaders' `toned` in HD. */
export function hdPixel(base: readonly number[], light: readonly number[]): [number, number, number] {
  const x = hdSaturate([0, 1, 2].map((c) => toLinear(Math.min(1, Math.max(0, base[c]))) * Math.max(0, light[c]) * HD_EXPOSURE));
  return x.map((v) => toSrgb(hdTone(v))) as [number, number, number];
}

/** How much a surface of normal `n` gets of a sun from `l`: the cosine, and in HD the lift by the shadow intensity
 *  (`wrap`, see shadeWrap), the same for every surface. The shaders' `facing` does the same. */
export function facing(n: readonly number[], l: readonly number[], wrap: number): number {
  const ln = Math.hypot(l[0], l[1], l[2]) || 1, nn = Math.hypot(n[0], n[1], n[2]) || 1;
  const d = Math.max(0, (n[0] * l[0] + n[1] * l[1] + n[2] * l[2]) / (ln * nn));
  return d + (1 - Math.max(0, l[2] / ln)) * wrap;
}

/**
 * The HD view's shading in its real shadows (sunshadow.ts), against the lit shading (facing, shadeWrap): measured
 * (we-drive, 2026-11-09) on a test map on cliff.w3m's flat ground under its lighting (sun 52° from straight up, at
 * 06:00) with one value changed at a time, the light in a footman's and a gryphon's shadow over the editor's own light
 * (the tone curve inverted per pixel, green):
 * - with shadow intensity 0 the shadow is the ambient alone: black without ambient, 0.31 with ambient 0.2 whether the
 *   sun's intensity is 1 or 1.95, where Studio's ambient is 0.17: `ambient` 1.87 times it, none of the sun's cosine;
 * - the shadow intensity lifts the shadow about twice as much as the lit ground (2.05–2.55 times its (1 - z) per unit
 *   over sun 1 and 1.95, ambient 0 and 0.2, shadow intensity 2; 1.98 at 5.85): `lift` 2.2. So the shadow is as light
 *   as the lit ground at shadow intensity 1 (the editor's shadows all but vanish there), lighter above it: cliff.w3m's
 *   5.85 gives shadows 1.64 times the lit ground's light (yellow on orange sand).
 */
export const SUN_SHADE = { ambient: 1.87, lift: 2.2 };

/**
 * The game's own HD lighting models (Environment\DNC\…, _HD.w3mod) give the real shadows a light of their own that a
 * map's lighting model doesn't: map 03 (Lordaeron's HD models: no ambient, shadow intensity 0.27 and 0.35) keeps 0.51
 * of the lit ground's light in a footman's shadow (green; red 0.49, blue 0.68), where the light model alone (SUN_SHADE)
 * leaves 0.06; cliff.w3m's own models with no ambient leave black, also with the HD models' ambient -0.03 (we-drive,
 * 2026-11-09). On the ground it is added in shadow as this share of the lit light (sunLight).
 *
 * On the models it lights every surface alike, lit or not (branch render-fixes-5, TwistedMeadows under the same
 * models, we-drive HD, Shadows on over off, the tone curve inverted per pixel): the editor's tree trunks on their side
 * away from the sun were 79, 52, 22 (sRGB) with Shadows off, where Studio's light model alone gave 24, 11, 3 (objectLight).
 * Not so on the ground: lit there the same way, TwistedMeadows' slopes turned from the sun came out 16 levels brighter
 * than the editor's. The ground in the trees' shadows kept 0.52–0.60 of its light (median, green; map 03's footmen's
 * 0.50).
 */
export const GAME_LIGHT_FILL = 0.5;

/**
 * The share of the lit ground's light the game's own HD lighting leaves in the real shadows on the ground (sunLight),
 * where GAME_LIGHT_FILL is the models'. GAME_LIGHT_FILL's 0.5 was fitted on the ground with ACES's toe in the curve
 * (the editor's 0.50 under map 03's footmen, the curve inverted); without the toe (hdTone, 2026-11-12) the dark ground
 * is linear, and the same fill made Studio's shadows lighter than the editor's. Measured (we-drive, branch
 * we-shadows-1, 2026-11-18, HD, game view off, Shadows on over off; make-water-shadows.mjs on Lordaeron Summer and
 * Barrens, Map Preferences' Time of Day dawn, noon and dusk): the ground under trees, footmen and a gryphon keeps 0.37
 * of its light (linear, red and green; 0.33 to 0.38 over all six) at every hour and on both tilesets, where Studio kept
 * 0.55. With the sunFacing share in shadow (about 0.06 at those suns) this fill gives the 0.37.
 */
export const GAME_SHADOW_FILL = 0.31;

/** The light at a point of normal `n` that gets `lit` of the sun, from the light lit (ambient + diffuse × facing) and in
 *  full shadow (sunAmbient, sunFacing at 0, and the light's fill share of the lit light, GAME_SHADOW_FILL of
 *  GAME_LIGHT_FILL's): between the two by `lit`. The ground's (objectLight is the models'). The shaders' `sunLight`
 *  does the same per channel. */
export function sunLight(ambient: number, diffuse: number, n: readonly number[], l: readonly number[], wrap: number, fill: number, lit: number): number {
  const full = ambient + diffuse * facing(n, l, wrap);
  const shade = ambient * sunAmbient(0) + diffuse * sunFacing(n, l, wrap, 0) + fill * GROUND_FILL * full;
  const v = Math.min(1, Math.max(0, lit));
  return shade + (full - shade) * v;
}

/** The ground's fill against the light's (GAME_LIGHT_FILL, the models'). */
const GROUND_FILL = GAME_SHADOW_FILL / GAME_LIGHT_FILL;

/** The light on a model at a point of normal `n` that gets `lit` of the sun (`floor`: the light every surface gets, HD_MODEL): the fill share (`fill`, the game's own
 *  lighting: GAME_LIGHT_FILL) of the light on flat ground (normal straight up) on every surface, lit or in shadow, and
 *  the light model's own the rest (lit: ambient, floor and the sun's cosine; in full shadow what HD_MODEL_SHADE
 *  keeps), so a surface facing up keeps its light. The shaders'
 *  `objectLight` does the same per channel. */
export function objectLight(ambient: number, diffuse: number, n: readonly number[], l: readonly number[], wrap: number, fill: number, lit: number, floor = 0): number {
  const f = Math.min(1, Math.max(0, fill));
  const level = ambient + floor + diffuse * facing([0, 0, 1], l, wrap);
  const full = ambient + floor + diffuse * facing(n, l, wrap);
  const shade = ambient * HD_MODEL_SHADE.ambient + diffuse * sunFacing(n, l, wrap, 0);
  const v = Math.min(1, Math.max(0, lit));
  return f * level + (1 - f) * (shade + (full - shade) * v);
}

/**
 * What a model keeps in the sun's real shadow (objectLight): the ambient light times `ambient`, and none of the sun's
 * floor (HD_MODEL.floor), which goes with the sun as its cosine part does. Measured (we-drive through the editor's own
 * eye, branch fix-hd-cliff-tree-light, 2026-12-03, gpu, game view, `make-light-hd.mjs` close-ups at 450 on the trees):
 * under a sun alone straight down the trunks under their crowns are black in the editor; under sun 1 and ambient 0.3
 * they kept 0.27 of their unlit light, where Studio's floor and the ground's 1.87 times the ambient (SUN_SHADE) made
 * them 1.2 (the trees' blue 3.7 times the editor's).
 */
export const HD_MODEL_SHADE = { ambient: 1 };

/** facing() at a point that gets `lit` of the sun (1 lit, 0 in full shadow, between at the soft edge): no cosine in
 *  shadow, the shadow intensity's lift SUN_SHADE.lift times stronger. The shaders' `sunFacing` does the same. */
export function sunFacing(n: readonly number[], l: readonly number[], wrap: number, lit: number): number {
  const ln = Math.hypot(l[0], l[1], l[2]) || 1, nn = Math.hypot(n[0], n[1], n[2]) || 1;
  const d = Math.max(0, (n[0] * l[0] + n[1] * l[1] + n[2] * l[2]) / (ln * nn));
  const v = Math.min(1, Math.max(0, lit));
  return d * v + (1 - Math.max(0, l[2] / ln)) * wrap * (SUN_SHADE.lift + (1 - SUN_SHADE.lift) * v);
}

/** What the ambient light counts for at a point that gets `lit` of the sun: SUN_SHADE.ambient in full shadow, 1 lit.
 *  The shaders' `sunAmbient` does the same. */
export function sunAmbient(lit: number): number {
  const v = Math.min(1, Math.max(0, lit));
  return SUN_SHADE.ambient + (1 - SUN_SHADE.ambient) * v;
}

const glsl = (v: number) => v.toFixed(3);

/** For fragment shaders: `toned(base, light)`, base an sRGB colour (a texture's), light the scene light on it,
 *  `tonedGlow(base, light, glow)` the same with a colour of its own added unlit (an HD emissive texture), and
 *  `facing(n, l)`, how much a surface of normal n gets of a light from l (as facing above), and `sunFacing(n, l, lit)`
 *  and `sunAmbient(lit)` for a point that gets `lit` of the sun (as sunFacing and sunAmbient above), and
 *  `sunLight(ambient, diffuse, n, l, lit)`, the light there on the ground, `objectLight(…)` on a model (as sunLight and
 *  objectLight above; uSunFill the light's fill). */
/** GLSL: sRGB to linear light and back (the standard curve; linearToSrgb clamps to 0–1 first). For a shader that
 *  doesn't include TONE_FS (which has them). */
export const SRGB_GLSL = `vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}`;

export const TONE_FS = `uniform float uTone; uniform float uShadeWrap; uniform float uSunFill; uniform vec3 uFloor;
float facing(vec3 n, vec3 l) {
  vec3 L = normalize(l);
  return max(dot(normalize(n), L), 0.0) + (1.0 - max(L.z, 0.0)) * uShadeWrap;
}
float sunFacing(vec3 n, vec3 l, float lit) {
  vec3 L = normalize(l);
  float v = clamp(lit, 0.0, 1.0);
  return max(dot(normalize(n), L), 0.0) * v + (1.0 - max(L.z, 0.0)) * uShadeWrap * mix(${glsl(SUN_SHADE.lift)}, 1.0, v);
}
float sunAmbient(float lit) { return mix(${glsl(SUN_SHADE.ambient)}, 1.0, clamp(lit, 0.0, 1.0)); }
vec3 sunLight(vec3 ambient, vec3 diffuse, vec3 n, vec3 l, float lit) {
  vec3 full = ambient + diffuse * facing(n, l);
  vec3 shade = ambient * sunAmbient(0.0) + diffuse * sunFacing(n, l, 0.0) + uSunFill * ${glsl(GROUND_FILL)} * full;
  return mix(shade, full, clamp(lit, 0.0, 1.0));
}
vec3 objectLight(vec3 ambient, vec3 diffuse, vec3 n, vec3 l, float lit) {
  float f = clamp(uSunFill, 0.0, 1.0);
  vec3 level = ambient + uFloor + diffuse * facing(vec3(0.0, 0.0, 1.0), l);
  vec3 full = ambient + uFloor + diffuse * facing(n, l);
  vec3 shade = ambient * ${glsl(HD_MODEL_SHADE.ambient)} + diffuse * sunFacing(n, l, 0.0);
  return f * level + (1.0 - f) * mix(shade, full, clamp(lit, 0.0, 1.0));
}
${SRGB_GLSL}
vec3 tonedGlow(vec3 base, vec3 light, vec3 glow) {
  if (uTone > 1.5) {
    vec3 x = (srgbToLinear(clamp(base, 0.0, 1.0)) * max(light, vec3(0.0)) + srgbToLinear(clamp(glow, 0.0, 1.0))) * ${HD_EXPOSURE.toFixed(3)};
    float luma = dot(x, vec3(${LUMA.join(", ")}));
    x = max(vec3(luma) + ${HD_SATURATION.toFixed(3)} * (x - vec3(luma)), vec3(0.0));
    vec3 o = min((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3(1.0));
    return linearToSrgb(max(o + ${glsl(HD_SHOULDER.gain)} * pow(o, vec3(${glsl(HD_SHOULDER.power)})) * (1.0 - o), x / ${HD_EXPOSURE.toFixed(3)}));
  }
  if (uTone > 0.5) return base * clamp(light, 0.0, 1.0) + glow;
  return base * light + glow;
}
vec3 toned(vec3 base, vec3 light) { return tonedGlow(base, light, vec3(0.0)); }`;

/** Sets a shader's tone, and how it shades for this light (shadeWrap). */
export function setTone(gl: UniformGl, where: (name: string) => WebGLUniformLocation | null, tone: Tone | undefined, light?: SceneLight | null) {
  gl.uniform1f(where("uTone"), tone ?? 0);
  gl.uniform1f(where("uShadeWrap"), shadeWrap(tone, light));
  gl.uniform1f(where("uSunFill"), tone === 2 ? Math.max(0, light?.fill ?? 0) : 0);
  const floor = tone === 2 ? light?.floor : undefined;
  gl.uniform3f(where("uFloor"), floor?.[0] ?? 0, floor?.[1] ?? 0, floor?.[2] ?? 0);
}

/**
 * How far HD shading lifts every surface by the light's shadow intensity: its share of the sun d (the cosine to it)
 * becomes d + (1 - z) × intensity, z the cosine of the sun to straight up. So the lift is the same on walls as on
 * flat ground (where it is d + (1 - d) × intensity), and none with the sun straight down. Measured (we-drive,
 * 2026-11-08, cliff.w3m's lighting with one value changed at a time; the light factor from the picture's tone): with
 * the sun 52° from straight up at intensity 1.95, shadow intensity 0, 1, 2, 3, 5.85 gave the south walls 0.71, 1.22,
 * 1.67, 2.14, 3.81 and the grass 0.92, 1.45, 2.13 and up: the same 0.5 more per unit, which is 1.32 × (1 - 0.62).
 * A lift by the surface's own (1 - d) whitened the walls (0.75 per unit). The classic picture shades by the cosine
 * alone, as does a light without the field.
 */
export function shadeWrap(tone: Tone | undefined, light?: SceneLight | null): number {
  return tone === 2 ? Math.max(0, light?.shadow ?? 0) : 0;
}

/**
 * How the HD view lights the ground's slopes, where the classic view lights them by the cosine to the corner normals
 * (w3e.ts cornerNormal) as they are. Measured (we-drive, branch fix-slope-light, 2026-12-02, straight-down looks at
 * `make-ramp-normals.mjs`'s planes falling 0.125 to 1.5 a tile east and west, lit over Lighting off, the tone curve
 * inverted per pixel; Lordaeron's game light at 06:00 and the map's own sun of intensity 1 straight down, 45° and
 * 70° from straight up towards the west):
 * - `slope`: the HD ground is lit as if it were about twice as steep. Under the sun 45° from the west the planes facing
 *   it are brightest at a fall of 0.5 a tile (a 45° tilt when doubled; 1.0 without) and those turned away from it are
 *   dark from 0.5 on (the cosine's 0 when doubled), the 70° sun the same; with the sun straight down the planes falling
 *   0.5 / 1.0 a tile keep 0.65 / 0.23 of flat ground's light, steeper than even the doubled cosine (0.71 / 0.45), and
 *   the classic view's 0.89 / 0.71 is the plain cosine (the classic pictures fit it within 0.01). 1.85 rather than 2:
 *   the gentle planes turned from Lordaeron's and the 45° sun (0.25 to 0.5 a tile) came out 0.06 too dark at 2 (sRGB
 *   ratio), and Lordaeron's steep ones as dark as the editor's either way.
 * - `floor`: the light's shadow intensity keeps a floor of light on the ground turned from the sun, this share of it
 *   (Lordaeron's 0.265: the planes falling 1.0 and 1.5 a tile east, away from its sun, kept 0.135 and 0.112 of the
 *   unlit light, where the cosine leaves the shadeWrap lift alone, 0.025; 0.45 makes their pictures' ratio the
 *   editor's); with shadow intensity 0 none (the 45° and 70° suns' far planes went black). Ground the sun lights more
 *   than the floor keeps as it was (the shadow intensity's lift on lit ground stays shadeWrap's, fitted on flat ground
 *   and walls).
 *
 * Measured again (we-drive through the editor's own eye, branch fix-map-lights, 2026-12-03, gpu, the same planes and
 * looks; Studio in its lit view, whose ground has no fog; the light to each plane's sRGB ratio through hdPixel): the
 * doubled slope held for the 45° sun but not straight down (Studio's planes falling 0.75 to 1.5 were 0.15 to 0.2 too
 * light there), and flat ground under the 45° and 70° suns was 0.04 / 0.1 too light. Fitted over the 45°, 70° and
 * straight-down suns and Lordaeron's light at once:
 * - `tilt`: the tangent of the tilt the ground is lit at for its own (pairs, linearly between, the last pair's rise on
 *   past it): a gentle slope as it is (0.125 a tile lit as 0.12), steeper ones ever more (0.5 as 0.88, 0.75 as 1.82,
 *   1.0 as 2.36, 1.5 as 2.8);
 * - `pow`: the cosine to the sun counts to this power: flat ground under the 45° and 70° suns keeps 0.61 / 0.23 of its
 *   light straight down (cos^1.35: 0.63 / 0.23);
 * - `floor`: the least share of the shadow intensity a surface the sun reaches gets (cosine and lift together, where
 *   the old floor came on top of the lift: the same light on Lordaeron's planes turned from its sun, 0.144); under
 *   cliff.w3m's light (shadow intensity 5.85, sun 52° from straight up) flat ground got the floor on top of its lift,
 *   6.6 where the editor's sand needs about 4.4 (green 237 against the editor's 195): now 4.65.
 * Editor / Studio before / after (sRGB lit over unlit, the worst plane before): straight down 0.414 / 0.589 / 0.473
 * (1.5 a tile), 45° 0.072 / 0.184 / 0.117 (0.5 away from the sun), 70° 0.578 / 0.719 / 0.566 (0.125 towards it), flat at
 * 70° 0.47 / 0.56 / 0.46; Lordaeron's worst 0.078 off before, 0.063 after. Left about 0.06 on the steepest planes, where
 * straight down wants them darker and Lordaeron's wants them lighter.
 *
 * That was the shadow intensity (branch fix-hd-slopes-hyjal, 2026-12-03, the same planes and looks with the map's own
 * sun 25° from straight up and shadow intensity 0, 0.265 and 1, straight down with 1 and 45° with 1): it lifts the HD
 * ground by the surface, not by the sun's height alone. Straight down with shadow intensity 1 the plane falling 1.0 a
 * tile is 0.92 where 0 leaves 0.48 (the old lift, (1 - z) × the intensity, is none there); the sun 25° up with 0.265
 * gives Lordaeron's planes (the plane falling 1.0 east 0.338 against Lordaeron's 0.342, west 0.864 against 0.838), with
 * 0 the far planes are black. Per unit of the intensity the lift is about 1 - c (c: the cosine of the tilted normal to
 * the sun) while c is above 0.4, at most about 0.6 where c is near 0, and falls off as the plane turns away (the 45°
 * sun's far planes 0.23 to 0.32); steep planes get a little more. Fitted over all nine lights at once (the 45°, 70°,
 * straight-down suns, Lordaeron's light, the 25° sun with 0 / 0.265 / 1, straight down and 45° with 1, and cliff.w3m's
 * sand):
 * - `tilt`, `pow` as above, refitted;
 * - `lift`: on the ground the sun reaches, intensity × (`gain` (1 - c) max(0, c + `wrap`) + `steep` (1 - n.z)), n the
 *   tilted normal (flat ground under cliff.w3m's sun 52° up: 0.44 per unit, where (1 - z) gave 0.38; in the sun's
 *   real shadows the lift stays (1 - z) × the intensity, SUN_SHADE);
 * - `keep`: the sun's share left on steep ground (by the tangent of the tilted normal): 0.98 from a plane falling 0.375
 *   a tile, 0.94 from 1.0 (the planes facing the 45° and 70° suns are 0.9 to 0.95, not 1);
 * - `floor`: the least share of the intensity the ground the sun reaches keeps (the 45° sun's far planes).
 * Worst plane (sRGB lit over unlit, this model of the picture against the editor's) before / after: straight down 0.048
 * / 0.019, 45° 0.043 / 0.019, 70° 0.058 / 0.027, Lordaeron 0.062 / 0.031, the 25° sun 0.047 / 0.021 (0), – / 0.018
 * (0.265), – / 0.025 (1), straight down with 1 – / 0.023, 45° with 1 0.26 / 0.034; cliff.w3m's sand green 199 / 191
 * (the editor's 195).
 */
export const HD_GROUND = {
  tilt: [[0, 0], [0.125, 0.12], [0.25, 0.28], [0.375, 0.53], [0.5, 0.9], [0.75, 1.82], [1, 2.24], [1.5, 2.83]] as readonly (readonly [number, number])[],
  pow: 1.44,
  lift: { gain: 1.05, wrap: 0.46, steep: 0.12 },
  keep: [[0, 1], [0.28, 1], [0.53, 0.985], [0.9, 0.98], [1.82, 0.98], [2.24, 0.94], [2.83, 0.95]] as readonly (readonly [number, number])[],
  floor: 0.23,
};

/** Linearly between `pairs` (x rising); past the last pair its rise goes on when `extend`, else its value holds (and
 *  before the first the first value). */
function piecewise(pairs: readonly (readonly [number, number])[], t: number, extend: boolean): number {
  if (!extend && t >= pairs[pairs.length - 1][0]) return pairs[pairs.length - 1][1];
  if (t <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) if (t <= pairs[i][0] || i === pairs.length - 1) return pairs[i - 1][1] + ((pairs[i][1] - pairs[i - 1][1]) * (t - pairs[i - 1][0])) / (pairs[i][0] - pairs[i - 1][0]);
  return t;
}
/** `piecewise` as a GLSL function `float name(float t)`. */
function piecewiseGlsl(name: string, pairs: readonly (readonly [number, number])[], extend: boolean): string {
  const segs = pairs.slice(1).map(([x, y], i, a) => {
    const [x0, y0] = pairs[i];
    const seg = `return ${y0.toFixed(4)} + ${((y - y0) / (x - x0)).toFixed(6)} * (t - ${x0.toFixed(4)});`;
    return i === a.length - 1 && extend ? `  ${seg}` : `  if (t <= ${x.toFixed(4)}) ${seg}`;
  });
  if (!extend) segs.push(`  return ${pairs[pairs.length - 1][1].toFixed(4)};`);
  return `float ${name}(float t) {\n  if (t <= ${pairs[0][0].toFixed(4)}) return ${pairs[0][1].toFixed(4)};\n${segs.join("\n")}\n}`;
}

/** The tangent of the tilt HD lights the ground at for a tilt of tangent `t` (HD_GROUND.tilt). GLSL: `hdTilt`. */
export function hdTilt(t: number): number {
  return piecewise(HD_GROUND.tilt, t, true);
}
/** The share of the sun HD leaves on ground lit at a tilt of tangent `t` (HD_GROUND.keep). GLSL: `hdKeep`. */
export function hdKeep(t: number): number {
  return piecewise(HD_GROUND.keep, t, false);
}
const HD_TILT_GLSL = `${piecewiseGlsl("hdTilt", HD_GROUND.tilt, true)}
${piecewiseGlsl("hdKeep", HD_GROUND.keep, false)}`;

/** The normal the ground is lit with in tone `tone`: in HD, `n` tilted as HD_GROUND.tilt says (the ground shader's
 *  `groundNormal` does the same). */
export function groundNormal(tone: Tone | undefined, n: readonly number[]): [number, number, number] {
  const h = Math.hypot(n[0], n[1]);
  const k = tone === 2 && h > 0 && n[2] > 0 ? (hdTilt(h / n[2]) * n[2]) / h : 1;
  const x = n[0] * k, y = n[1] * k, z = n[2], l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** The power the cosine to the sun counts to on the ground in tone `tone` (HD_GROUND.pow in HD, else 1). */
export function groundPow(tone: Tone | undefined): number {
  return tone === 2 ? HD_GROUND.pow : 1;
}

/** The least light (a share of the light's diffuse colour, the cosine and the shadow intensity's lift together) the
 *  ground the sun reaches keeps (HD_GROUND.floor): in HD the light's shadow intensity times HD_GROUND.floor, else none. */
export function groundFloor(tone: Tone | undefined, light?: SceneLight | null): number {
  return tone === 2 ? HD_GROUND.floor * Math.max(0, light?.shadow ?? 0) : 0;
}

/**
 * The floor of the sun's light the HD view leaves on the models that are part of the ground (cliffs, special doodads:
 * lit as the ground, sunLight) where they turn from the sun, as a share of the light's shadow intensity (the ground's
 * is HD_GROUND.floor). Measured (we-drive through the editor's own eye, branch fix-hd-cliff-tree-light, 2026-12-03,
 * shadow-terrain.w3x under Lordaeron's game light, shadow intensity 0.265, gpu, game view off, `--look
 * 1536,-2688,2200,304,70,180`): the two-level cliff's east face, turned from the sun, is 35, 27, 8 in the editor where
 * the shadow intensity's lift alone (shadeWrap) gave 15, 10, 2 and the ground's 0.45 gave 45, 33, 10 (linear light
 * 4.5 times the lift's, where the editor's is 3.5 times: 0.26); the faces the sun lights (R 0 and 90, cosine 0.39 and
 * 0.17) keep their light. Since branch fix-map-lights the floor holds the shadow intensity's lift too (groundLight), so
 * the same face's light is 0.26 + 0.096 (Lordaeron's terrain sun's lift a unit of the intensity): 0.355.
 */
export const HD_GROUND_MODEL_FLOOR = 0.355;

/** groundFloor for the models lit as the ground (HD_GROUND_MODEL_FLOOR). */
export function groundModelFloor(tone: Tone | undefined, light?: SceneLight | null): number {
  return tone === 2 ? HD_GROUND_MODEL_FLOOR * Math.max(0, light?.shadow ?? 0) : 0;
}

/** The light on the ground at a point of (already groundNormal'd) normal `n` that gets `lit` of the sun: sunLight with
 *  the cosine to the power `pow` (groundPow), and where the cosine and the shadow intensity's lift together stay below
 *  `floor` (groundFloor), the diffuse light up to it where the sun reaches. `hd` (the HD ground): where the sun
 *  reaches, the shadow intensity lifts by the surface (HD_GROUND.lift) and steep ground keeps HD_GROUND.keep of the
 *  sun; in the sun's shadow the lift stays (1 - z) × the intensity. The ground shader's `groundLight` does the same per
 *  channel (`hd` by uGroundHd). */
export function groundLight(ambient: number, diffuse: number, n: readonly number[], l: readonly number[], wrap: number, fill: number, lit: number, floor: number, pow = 1, hd = false): number {
  const ln = Math.hypot(l[0], l[1], l[2]) || 1, nn = Math.hypot(n[0], n[1], n[2]) || 1;
  const c = (n[0] * l[0] + n[1] * l[1] + n[2] * l[2]) / (ln * nn);
  const d = Math.max(0, c) ** pow;
  const flatLift = (1 - Math.max(0, l[2] / ln)) * wrap;
  let lift = flatLift, keep = 1;
  if (hd) {
    const z = n[2] / nn, k = HD_GROUND.lift;
    lift = wrap * (k.gain * (1 - c) * Math.max(0, c + k.wrap) + k.steep * (1 - z));
    keep = hdKeep(z > 0 ? Math.sqrt(Math.max(0, 1 - z * z)) / z : Infinity);
  }
  const full = ambient + diffuse * keep * (d + lift);
  const shade = ambient * sunAmbient(0) + diffuse * flatLift * SUN_SHADE.lift + fill * GROUND_FILL * full;
  const v = Math.min(1, Math.max(0, lit));
  return shade + (full - shade) * v + diffuse * keep * Math.max(0, floor - d - lift) * v;
}

/** For the ground's fragment shader (after TONE_FS): `groundNormal(n)` and `groundLight(ambient, diffuse, n, l, lit)`
 *  as above, by the uniforms uGroundHd (1: HD_GROUND's tilt, lift and keep, else the normal and lift as they are),
 *  uGroundPow (groundPow) and uGroundFloor (groundFloor). */
export const GROUND_LIGHT_FS = `uniform float uGroundHd; uniform float uGroundPow; uniform float uGroundFloor;
${HD_TILT_GLSL}
vec3 hdGroundNormal(vec3 n) {
  float h = length(n.xy);
  if (h <= 0.0 || n.z <= 0.0) return normalize(n);
  return normalize(vec3(n.xy * (hdTilt(h / n.z) * n.z / h), n.z));
}
vec3 groundNormal(vec3 n) {
  return uGroundHd > 0.5 ? hdGroundNormal(n) : normalize(n);
}
vec3 groundLightWith(vec3 ambient, vec3 diffuse, vec3 n, vec3 l, float lit, float hd, float gpow, float gfloor) {
  vec3 L = normalize(l), N = normalize(n);
  float c = dot(N, L);
  float d = pow(max(c, 0.0), gpow);
  float flatLift = (1.0 - max(L.z, 0.0)) * uShadeWrap;
  float lift = flatLift, keep = 1.0;
  if (hd > 0.5) {
    lift = uShadeWrap * (${glsl(HD_GROUND.lift.gain)} * (1.0 - c) * max(c + ${glsl(HD_GROUND.lift.wrap)}, 0.0) + ${glsl(HD_GROUND.lift.steep)} * (1.0 - N.z));
    keep = N.z > 0.0 ? hdKeep(sqrt(max(1.0 - N.z * N.z, 0.0)) / N.z) : ${glsl(HD_GROUND.keep[HD_GROUND.keep.length - 1][1])};
  }
  vec3 full = ambient + diffuse * keep * (d + lift);
  vec3 shade = ambient * sunAmbient(0.0) + diffuse * flatLift * ${glsl(SUN_SHADE.lift)} + uSunFill * ${glsl(GROUND_FILL)} * full;
  float v = clamp(lit, 0.0, 1.0);
  return mix(shade, full, v) + diffuse * keep * max(gfloor - d - lift, 0.0) * v;
}
vec3 groundLight(vec3 ambient, vec3 diffuse, vec3 n, vec3 l, float lit) {
  return groundLightWith(ambient, diffuse, n, l, lit, uGroundHd, uGroundPow, uGroundFloor);
}`;

/**
 * A map light as the classic (SD) view lights its terrain with it: the ambient light white at the light's ambient
 * intensity, its colour left out (the sun's colour stays). Measured with we-drive (branch feat-night-ground-lights,
 * 2026-12-05, SD game view, flat ground; make-picture-checks.mjs ambcolor, time1..4, night): a lighting model of the
 * map's own with no sun and an ambient light of intensity 0.8 coloured 1, 0.5, 0 gave 0.80, 0.80, 0.79 of the noon
 * ground (HD: orange, the colour taken); Lordaeron's ground at 18:00 (TimeOfDay 3, whose ambient colour is darker than
 * noon's while its intensity and sun stay) was noon's to the pixel, and its night 0.46, 0.64, 0.84 of the noon ground,
 * where the night's ambient colour would give 0.33, 0.55, 0.81. Unchanged without its levels (not a lighting model's).
 */
export function classicGroundLight(l: SceneLight): SceneLight {
  const a = l.levels?.[0];
  return typeof a === "number" && Number.isFinite(a) ? { ...l, ambient: [a, a, a] } : l;
}

/** Sets the ground shader's GROUND_LIGHT_FS uniforms for tone `tone` and `light`. */
export function setGroundLight(gl: WebGL2RenderingContext, where: (name: string) => WebGLUniformLocation | null, tone: Tone | undefined, light?: SceneLight | null) {
  gl.uniform1f(where("uGroundHd"), tone === 2 ? 1 : 0);
  gl.uniform1f(where("uGroundPow"), groundPow(tone));
  gl.uniform1f(where("uGroundFloor"), groundFloor(tone, light));
}

/**
 * A lighting model's light (lightAt) as it reaches the HD picture. Fitted on lighting models with one directional
 * light (we-drive, flat ground; the factor the light gives the texture after the exposure, from the tone curve's fit):
 * the sun's intensity 0.5, 1, 2 straight down gave 0.80, 1, 1.43 of the intensity 1 light, linear in the angle
 * (0.62 at 52° from straight up, the same from the south, north and east: no shine); ambient alone 0.5 and 1 gave
 * 0.82 and 1.24, 0.2 gave 0.57. So the diffuse colour goes in as colour^0.42 (per channel) and the ambient as
 * 1.24 × colour^0.52; negative ambient (the HD models' -0.03) is none. Map 03's game lighting (Lordaeron's HD model at
 * 06:00) then gives 0.92 against the editor's 0.89.
 *
 * Beside a sun the ambient adds only as it reads: cliff.w3m's lighting (sun 1.95 from 52°, ambient colour 0.84 at
 * 06:00) with ambient intensity 0, 0.2 and 1 lit its walls 3.63, 3.81, 4.65 and, at shadow intensity 0, walls and
 * grass 0.18 and 0.14 more for 0.2 (1.24 × colour^0.52 would be 0.49).
 *
 * The shadow intensity changes the shading, not the light: see shadeWrap.
 */
export function hdLight(l: SceneLight): SceneLight {
  const pow = (v: number, p: number) => Math.max(0, v) ** p;
  const sun = Math.max(...l.diffuse) > 0;
  const ambient = (v: number) => (sun ? Math.max(0, v) : 1.24 * pow(v, 0.52));
  return {
    dir: l.dir, shadow: l.shadow, ...(l.fill !== undefined ? { fill: l.fill } : {}),
    diffuse: [pow(l.diffuse[0], 0.42), pow(l.diffuse[1], 0.42), pow(l.diffuse[2], 0.42)],
    ambient: [ambient(l.ambient[0]), ambient(l.ambient[1]), ambient(l.ambient[2])],
  };
}

/**
 * The light HD models get from a lighting model, as the World Editor shows it (branch fix/lighting-cluster, 2026-11-29,
 * we-drive HD, game view, `make-light-hd.mjs` maps with one white sun and ambient light each; close-ups of footmen,
 * rocks, a hay cart, a granary, a farm and a barracks). Per pixel, the editor's picture over its own View > Lighting off
 * picture, against the model's geometric normal from Studio, binned by n.l (linear light), the sun alone straight down
 * of intensity 0.5 / 1 / 2 gave 0.39 / 0.52 / 0.75 at n.l 0 and 0.85 / 1.11 / 1.49 at n.l 0.9: a floor the sun gives
 * every surface, even those turned from it (`floor.gain` * I^`floor.pow`), and a part that goes with n.l
 * (`slope.gain` * I^`slope.pow`, the ground's diffuse power 0.42: hdLight). Ambient alone, intensity 0.5 / 1: 0.60 /
 * 1.04 at every n.l, hardly more at 0.9 (`ambient.gain` * A^`ambient.pow`). The gains are those relative numbers
 * scaled to the pictures themselves (the editor's models over Studio's, mean over the six models' pixels, per light:
 * sun alone 0.5 / 1 / 2 and from 52°: 1.0, ambient alone 0.5 / 1: 0.98, sun 1 and ambient 0.3: 0.9). Before, in the
 * ground's response (hdLight) with no floor, the editor's models were 1.7 to 2.5 times Studio's under a sun alone and
 * 0.3 to 0.97 under ambient alone. The ground's response stays hdLight's (the editor's ground and its models take
 * different light), and the shadow intensity's lift (shadeWrap) doesn't reach the models: with it, the game's own light
 * (Barrens, shadow intensity 0.27) made the models 18 % too bright, without 7 % (with the old `we:` camera; through the
 * editor's own eye the lift does reach them: HD_MODEL_LIFT).
 *
 * Measured again through the editor's own eye (branch fix-hd-cliff-tree-light, 2026-12-03, gpu, close-ups at 450 on
 * the farm, the rocks and the trees, which now sit on the editor's pixels; the models' pixels from Studio's unlit
 * pictures with and without them): ambient 1 alone came out 1.05 / 1.37 / 1.04 (editor over Studio, linear grey) with
 * the gain 0.86 (the trees' 1.04 only through the lighter shade the ground's 1.87 times the ambient gave their trunks):
 * 1.03. Beside a sun the ambient adds as it reads (`besideSun` times A, as the ground's: hdLight): the trunks under the
 * crowns, which get the ambient alone, are 79, 57, 30 under sun 1 and ambient 0.3 where 1.03 * A^0.79 made them 91,
 * 66, 38, and the three models' lit pixels were 3 to 10 % lighter than the editor's there but not under a sun alone.
 */
export const HD_MODEL = {
  floor: { gain: 0.57, pow: 0.5 },
  slope: { gain: 0.71, pow: 0.42 },
  ambient: { gain: 1.03, pow: 0.79 },
  besideSun: 1,
};

/** How much of a metal's colour the ambient light leaves out of an HD model: the ORM texture's metallic channel (blue)
 *  takes this share off the ambient (the footman's silver plates took 0.4 of Studio's ambient light with none of it
 *  taken, against the editor's: 0.9 with this, the stone and wood of the buildings, with little metal, about 1). */
export const HD_METAL_AMBIENT = 0.6;

/** A lighting model's light (lightAt) as it reaches an HD model (HD_MODEL): the sun's part that goes with n.l as
 *  `diffuse`, the ambient as `ambient`, the sun's floor as `floor`. */
export function hdModelLight(l: SceneLight): SceneLight {
  const pow = (v: number, p: number) => Math.max(0, v) ** p;
  const k = (g: { gain: number; pow: number }, v: readonly number[]): [number, number, number] => [g.gain * pow(v[0], g.pow), g.gain * pow(v[1], g.pow), g.gain * pow(v[2], g.pow)];
  const sun = Math.max(...l.diffuse) > 0;
  const own = sun ? k({ gain: HD_MODEL.besideSun, pow: 1 }, l.ambient) : k(HD_MODEL.ambient, l.ambient);
  // The ground's lift by the shadow intensity (HD_MODEL_LIFT), on every face, lit or in the sun's shadow: with the ambient.
  const lift = shadowLift(l), sunColour = hdLight(l).diffuse;
  const ambient = own.map((a, i) => a + HD_MODEL_LIFT * sunColour[i] * lift) as [number, number, number];
  return { dir: l.dir, diffuse: k(HD_MODEL.slope, l.diffuse), ambient, floor: k(HD_MODEL.floor, l.diffuse) };
}

/** shadeWrap's lift of a light: (1 - z) × its shadow intensity, z the cosine of its sun to straight up. */
function shadowLift(l: SceneLight): number {
  const len = Math.hypot(l.dir[0], l.dir[1], l.dir[2]) || 1;
  return (1 - Math.max(0, l.dir[2] / len)) * Math.max(0, l.shadow ?? 0);
}

/**
 * The share of the ground's lift by the shadow intensity (shadeWrap: (1 - z) × the intensity, of the ground's sun
 * hdLight) an HD model gets on every face, lit or in the sun's real shadow, beside its own light (hdModelLight).
 * Measured (we-drive through the editor's own eye, branch fix-map-lights, 2026-12-03, gpu, game view,
 * `make-light-hd.mjs` close-ups at 450 on the farm, the rocks and the trees; editor over Studio, linear grey): under
 * cliff.w3m's light (sun 1.94 52° from straight down, ambient 0.17, shadow intensity 5.85) without it 1.36 / 2.46 /
 * 1.86, the same light with shadow intensity 0 1.00 / 1.01 / 1.06, Barrens' own game light (shadow intensity 0.35)
 * 1.09 / 1.04 / 1.05: the lift reaches the models, as it does the editor's camera model (hdMarkerLight, branch
 * fix-cam-lit-water). The 18 % too bright that fix/lighting-cluster saw with it on the game's light came with the old
 * `we:` camera, which put Studio's models 6 to 45 px off the editor's.
 */
export const HD_MODEL_LIFT = 1;

/**
 * The light the World Editor's camera model (Objects\CameraHelper, the Camera Objects layer) gets in HD: an HD model's
 * (hdModelLight) plus the lift the ground gets from the light's shadow intensity (shadeWrap's (1 - z) × intensity, of
 * the ground's sun hdLight), the same on every face. we-drive (branch fix-cam-lit-water, 2026-12-03, HD, Lighting on
 * at 06:00, the box of a camera seen from behind, the face's n.l 0.86 / 0.74; the tone curve and the linear blend
 * taken off): Lordaeron's and Ashenvale's game lights (shadow 0.35) gave the box about 1.1 to 1.15 of the light,
 * cliff.w3m's own (sun 1.95 from 52°, shadow 5.85) about 5; an HD model's light gives 1.05 and 1.7, with the models'
 * own share of the lift 1.12 and 3.8, this 1.14 and 4.7. Not an unlit model: Lighting off it keeps its colour, lit on
 * cliff.w3m it is light cyan. With drawLinearShapes' blend Studio's box seen from behind came out 80, 114, 255 against
 * the editor's 87, 118, 255 on plateau.w3x (Lordaeron), 78, 115, 255 against 83, 115, 255 on 12b_RoC_Orc04Interlude
 * (Ashenvale) and 158, 225, 255 against 168, 231, 255 on cliff.w3m (was 47, 81, 181 against 90, 110, 241 on the first).
 * Left: cliff.w3m's cameras seen from the side, red 110 to 114 against 122 to 147.
 * Since branch fix-map-lights every HD model gets that lift (HD_MODEL_LIFT), so this is hdModelLight.
 */
export function hdMarkerLight(l: SceneLight): SceneLight {
  return hdModelLight(l);
}

/**
 * A full cell of the baked shadow map (war3map.shd) in the classic view: the texture's colour (sRGB, 0..1) becomes
 * `colour * keep + add` before the light, a blend towards a dark blue rather than a plain darkening (we-drive, SD,
 * shadow-terrain.w3x with its calculated shadows, game view off, View > Shadows on and off, branch fix-shadow-region
 * 2026-12-03). On flat ground (the classic light clamped to 1) per channel the line through the on over off means of
 * the dirt and the cliff grass in the full shadow, green (whose two means are alike) from a least-squares line over the
 * pixels (0.527 / 3.4 there): keep 0.505, 0.525, 0.52, add 5.2, 3.2, 10.6 of 255. The dirt keeps 0.54, 0.56, 0.72 of
 * each channel (the per-channel factor fitted on 2026-11-29), but the dark grass keeps 0.71, 0.56 and 1.20: its blue
 * gets lighter in the shadow, which no factor gives. A cliff face turned from the sun gets about a third of that lift
 * (its pixels: blue 0.48 x off + 3.2), as the lift is lit with the surface. `mean` is the share a full cell gets in
 * viewshadows.ts SHADOW_LOOK.baked (uShadowDark.x), which the shaders divide by. Shaders: `BAKED_SHADOW_GLSL`.
 */
export const BAKED_SHADOW = { keep: [0.505, 0.525, 0.52], add: [5.2 / 255, 3.2 / 255, 10.6 / 255], mean: 0.35 } as const;

/** A classic texture colour (sRGB, 0..1) under `share` of a full baked shadow cell (0..1), before the light.
 *  GLSL: `bakedShadow`. */
export function bakedShadow(rgb: readonly number[], share: number): [number, number, number] {
  return [0, 1, 2].map((i) => rgb[i] * (1 - share * (1 - BAKED_SHADOW.keep[i])) + share * BAKED_SHADOW.add[i]) as [number, number, number];
}

/** What an object's shadow image that takes `dark` off every channel still takes off the lit picture where `share` of
 *  a baked cell already lies: the darker of the two, by the baked cell's mean (BAKED_SHADOW.mean). GLSL: `stampOver`. */
export function stampOver(share: number, dark: number): number {
  return Math.min(1, (1 - dark) / (1 - share * BAKED_SHADOW.mean));
}
const glslVec = (v: readonly number[]) => `vec3(${v.map((x) => x.toFixed(5)).join(", ")})`;
export const BAKED_SHADOW_GLSL = `
// The classic view's baked shadow (tone.ts BAKED_SHADOW, bakedShadow): \`share\` of a full war3map.shd cell, on the texture.
vec3 bakedShadow(vec3 col, float share) {
  return col * (vec3(1.0) - share * (vec3(1.0) - ${glslVec(BAKED_SHADOW.keep)})) + share * ${glslVec(BAKED_SHADOW.add)};
}
// An object's shadow image (\`dark\` off every channel) over it (tone.ts stampOver): the factor left for the lit picture.
float stampOver(float share, float dark) { return min(1.0, (1.0 - dark) / (1.0 - share * ${BAKED_SHADOW.mean.toFixed(3)})); }`;
