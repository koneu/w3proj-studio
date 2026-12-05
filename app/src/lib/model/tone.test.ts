import assert from "node:assert/strict";
import { test } from "node:test";
import { BAKED_SHADOW, bakedShadow, classicGroundLight, BAKED_SHADOW_GLSL, stampOver, facing, GAME_LIGHT_FILL, GROUND_LIGHT_FS, groundFloor, groundLight, groundModelFloor, groundNormal, groundPow, HD_GROUND, HD_MODEL, HD_MODEL_LIFT, hdKeep, hdTilt, HD_EXPOSURE, HD_SATURATION, HD_CURVE_GLSL, hdLight, hdMarkerLight, hdModelLight, hdPixel, hdTone, hdUntone, objectLight, shadeWrap, SUN_SHADE, sunAmbient, sunFacing, sunLight, toneOf } from "./tone";
import type { SceneLight } from "./dnclight";
import { cornerNormal, type Corner, type Terrain } from "../terrain/w3e";

const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} not within ${tol} of ${b}`);

test("the graphics mode picks the picture's tone: classic for SD, HD for the rest", () => {
  assert.equal(toneOf("sd"), 1);
  assert.equal(toneOf("hd"), 2);
  assert.equal(toneOf("de"), 2);
  assert.equal(toneOf(undefined), 2, "the app's default mode is HD");
});

/** The factor a light gives flat ground (normal straight up) after hdLight and shadeWrap, relative to the
 *  editor's light without a lighting model (exposure only): the k of the tone curve's fit over the exposure. */
function flatFactor(l: SceneLight): number {
  return surfaceFactor(l, [0, 0, 1]);
}
/** The same for a surface of normal `n`. */
function surfaceFactor(l: SceneLight, n: number[]): number {
  const h = hdLight(l);
  return h.ambient[1] + h.diffuse[1] * facing(n, h.dir, shadeWrap(2, h));
}
const sun = (intensity: number, dir: [number, number, number], ambient = 0, shadow = 0): SceneLight =>
  ({ dir, diffuse: [intensity, intensity, intensity], ambient: [ambient, ambient, ambient], shadow });
const UP: [number, number, number] = [0, 0, 1];
const SOUTH_WEST: [number, number, number] = [-0.675, -0.406, 0.616];

test("HD: lighting models' light as the World Editor's pictures measured it (k / 0.70, we-drive 2026-11-08)", () => {
  // Measured: the tone curve fitted to each picture gave k; 0.70 is the editor's own light.
  near(flatFactor(sun(1, UP)), 0.701 / 0.7, 0.03, "sun 1 straight down");
  near(flatFactor(sun(0.5, UP)), 0.56 / 0.7, 0.07, "sun 0.5");
  near(flatFactor(sun(2, UP)), 1.0 / 0.7, 0.12, "sun 2");
  near(flatFactor(sun(1, SOUTH_WEST)), 0.419 / 0.7, 0.05, "sun 1 from the south-west, 52° from straight up");
  near(flatFactor(sun(0, UP, 1)), 0.869 / 0.7, 0.05, "ambient 1 alone");
  near(flatFactor(sun(0, UP, 0.5)), 0.577 / 0.7, 0.06, "ambient 0.5 alone");
  // Map 03 (Lordaeron's HD model at 06:00): its light in RGB and its sun; the HD models' ambient is -0.03.
  near(flatFactor({ dir: [-0.392, -0.169, 0.904], diffuse: [1.026, 1.026, 1.199], ambient: [-0.03, -0.03, -0.03], shadow: 0.265 }), 0.625 / 0.7, 0.05, "map 03's game light");
});

test("HD: a shadow intensity above 0 lifts the shading toward the full sun (cliff.w3m's own lighting)", () => {
  // Sun 1.95 from the south-west with shadow intensity 5.85 gave k 2.47; the same sun with 0 gives about 0.55.
  const withShadow = flatFactor(sun(1.95, SOUTH_WEST, 0, 5.85)), without = flatFactor(sun(1.95, SOUTH_WEST));
  near(without, 0.563 / 0.7, 0.1, "without");
  assert.ok(withShadow > 3 * without, `with shadow intensity 5.85: ${withShadow} against ${without}`);
  near(withShadow, 2.47 / 0.7, 0.6, "with");
  // Straight down it changes nothing (measured: 0.715 with 5.85 against 0.701 with 0).
  near(flatFactor(sun(1, UP, 0, 5.85)), flatFactor(sun(1, UP)), 1e-9, "straight down");
});

test("HD: the shadow intensity lifts cliff walls as much as flat ground, and ambient beside a sun adds as it reads", () => {
  // cliff.w3m's unit lighting at 06:00 (sun 1.94 from the south-west, ambient 0.168, 0.168, 0.196) with one value
  // changed at a time; its south walls (normal straight south) and grass, light factor from the pictures (we-drive).
  const cliff = (shadow: number, ambient = 0.2): SceneLight =>
    ({ dir: SOUTH_WEST, diffuse: [1.942, 1.942, 1.942], ambient: [0.84 * ambient, 0.84 * ambient, 0.98 * ambient], shadow });
  const SOUTH = [0, -1, 0];
  for (const [shadow, wall, grass] of [[0, 0.708, 0.917], [1, 1.22, 1.446], [2, 1.672, 2.128], [3, 2.14, NaN], [5.85, 3.81, NaN]]) {
    near(surfaceFactor(cliff(shadow), SOUTH), wall, 0.15, `wall, shadow intensity ${shadow}`);
    if (!Number.isNaN(grass)) near(surfaceFactor(cliff(shadow), [0, 0, 1]), grass, 0.15, `grass, shadow intensity ${shadow}`);
  }
  // The lift per unit of shadow intensity is the same on both (a lift by the wall's own cosine was half again more).
  const perUnit = (n: number[]) => surfaceFactor(cliff(1), n) - surfaceFactor(cliff(0), n);
  near(perUnit(SOUTH), perUnit([0, 0, 1]), 1e-9, "walls and ground");
  near(surfaceFactor(cliff(5.85, 0), SOUTH), 3.63, 0.2, "wall, ambient 0");
  near(surfaceFactor(cliff(0, 0), [0, 0, 1]), 0.779, 0.06, "grass, ambient 0, shadow 0");
});

test("HD: the picture's curve is the light without the exposure up to the middle, ACES above, and white sooner near the top (the editor's shoulder)", () => {
  const aces = (x: number) => (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  for (const x of [0, 0.002, 0.02, 0.1]) near(hdTone(x), x / HD_EXPOSURE, 1e-9, `x ${x}: no toe`);
  assert.ok(hdTone(0.02) > aces(0.02) * 2, "far above ACES's toe in the dark");
  assert.ok(hdTone(0.1) > aces(0.1), "above it still at 0.1");
  for (const x of [0.2, 0.3]) near(hdTone(x), aces(x), 0.01, `x ${x}`);
  near(hdTone(0.45), 0.649, 0.005, "lifted from ACES's 0.581");
  near(hdTone(0.6), 0.917, 0.005, "lifted from 0.673");
  assert.equal(hdTone(0.7), 1, "white where ACES is still at 0.71");
  assert.equal(hdTone(50), 1);
  assert.equal(hdTone(-1), 0);
  for (let x = 0; x < 2; x += 0.01) assert.ok(hdTone(x + 0.01) >= hdTone(x), `rising at ${x}`);
});

/** hdPixel in sRGB levels (0–255). */
const pixel = (base: number[], light: number) => hdPixel(base.map((v) => v / 255), [light, light, light]).map((v) => v * 255);

test("HD: dark ground shows as dark as its texture with the editor's own light, not crushed (we-drive 2026-11-12)", () => {
  // Studio's even light on flat ground is 1.01 (HD_EXPOSURE); the editor's View > Lighting off pictures of new maps.
  const cave = pixel([30, 26, 25], 1.01), ice = pixel([29, 45, 49], 1.01);
  [30, 25, 24].forEach((v, c) => near(cave[c], v, 2.5, `Dungeon's Cave_Dirt, channel ${c}`));
  [27, 46, 49].forEach((v, c) => near(ice[c], v, 2.5, `Icecrown's Ice_Dirt, channel ${c}`));
  // Darker light keeps the order and goes to black.
  assert.ok(pixel([30, 26, 25], 0.5)[0] < cave[0] && pixel([30, 26, 25], 0)[0] === 0);
});

test("HD: grass's red and blue stay near 0 (the saturation), its green as the editor shows it", () => {
  // Lords_Grass_Diffuse 20, 124, 18 shows as 3, 131, 0 in the editor (light about 1.1 there).
  const g = pixel([20, 124, 18], 1.1);
  assert.ok(g[0] <= 6 && g[2] <= 6, `red and blue ${g[0]}, ${g[2]}`);
  near(g[1], 131, 6, "green");
  // A grey keeps its grey: the saturation moves only what differs from the luminance.
  const grey = pixel([60, 60, 60], 1.01);
  near(grey[0], grey[1], 1e-6, "grey red");
  near(grey[2], grey[1], 1e-6, "grey blue");
  assert.ok(HD_SATURATION > 1 && HD_SATURATION < 1.2);
});

test("HD's real shadows: lit, the shading is facing()'s; between, it goes over smoothly", () => {
  const l = sun(1.95, SOUTH_WEST, 0.2, 5.85);
  for (const n of [[0, 0, 1], [0, -1, 0], [0.3, 0.2, 0.9], [-1, 0, 0]]) {
    near(sunFacing(n, l.dir, 5.85, 1), facing(n, l.dir, 5.85), 1e-12, `normal ${n}`);
    const half = sunFacing(n, l.dir, 5.85, 0.5), none = sunFacing(n, l.dir, 5.85, 0), full = sunFacing(n, l.dir, 5.85, 1);
    near(half, (none + full) / 2, 1e-12, `half lit, normal ${n}`);
  }
  assert.equal(sunAmbient(1), 1);
  assert.equal(sunAmbient(0), SUN_SHADE.ambient);
  assert.equal(sunAmbient(7), 1, "clamped");
});

test("HD's real shadows: the light in a shadow as the World Editor's pictures measured it (we-drive 2026-11-09)", () => {
  // A test map on cliff.w3m's flat ground under its lighting at 06:00 (sun from the south-west, 52° from straight up,
  // ambient colour 0.84 in green) with the sun's intensity, the ambient's and the shadow intensity changed one at a
  // time: the light in a footman's and a gryphon's shadow over the editor's own light (green, tone curve inverted).
  const inShadow = (intensity: number, ambient: number, shadow: number) => {
    const h = hdLight(sun(intensity, SOUTH_WEST, 0.84 * ambient, shadow));
    return h.ambient[1] * sunAmbient(0) + h.diffuse[1] * sunFacing([0, 0, 1], h.dir, shadeWrap(2, h), 0);
  };
  const lit = (intensity: number, ambient: number, shadow: number) => flatFactor(sun(intensity, SOUTH_WEST, 0.84 * ambient, shadow));
  for (const [i, a, s, measured, tol] of [
    [1.95, 0.2, 0, 0.314, 0.04], [1, 0.2, 0, 0.314, 0.04], [1.95, 0, 0, 0, 0.03],
    [1.95, 0.2, 2, 2.675, 0.35], [1, 0.2, 2, 1.889, 0.3], [1.95, 0, 2, 2.593, 0.4],
  ]) near(inShadow(i, a, s), measured, tol, `sun ${i}, ambient ${a}, shadow intensity ${s}`);
  // Darker than the lit ground without shadow intensity, about as light at 1 (the editor's shadows all but vanish),
  // lighter above: cliff.w3m's 5.85 gives yellow shadows on orange sand (1.64 times the lit ground's light, in blue).
  assert.ok(inShadow(1.95, 0.2, 0) < 0.4 * lit(1.95, 0.2, 0));
  near(inShadow(1.95, 0.2, 1) / lit(1.95, 0.2, 1), 1, 0.15, "shadow intensity 1");
  near(inShadow(1.95, 0.2, 5.85) / lit(1.95, 0.2, 5.85), 1.64, 0.15, "shadow intensity 5.85");
});

test("HD's real shadows under the game's own lighting keep about 0.37 of the ground's light (map 03's footmen, we-drive)", () => {
  // Lordaeron's HD terrain model at 06:00 (no ambient, shadow intensity 0.265). we-drive, branch we-shadows-1
  // (2026-11-18, HD, game view off, Shadows on over off, the pixels taken back to linear light, medians of the darker
  // half of each shadow): map 03's footmen 0.375 of the lit ground's light in green (Studio 0.55 before, 0.37 now);
  // make-water-shadows.mjs (dirt under trees, footmen and a gryphon) 0.36 to 0.39 on Lordaeron Summer at dawn, noon and
  // dusk and on Barrens at dawn and dusk (Studio 0.53 to 0.56 before, 0.36 to 0.38 now). The 0.50 of branch
  // render-fixes-5 was the same shadow read through ACES's toe, which the picture's curve no longer has (hdTone).
  const l = hdLight({ dir: [-0.392, -0.169, 0.904], diffuse: [1.026, 1.026, 1.199], ambient: [-0.03, -0.03, -0.03], shadow: 0.265, fill: GAME_LIGHT_FILL });
  const at = (lit: number) => sunLight(l.ambient[1], l.diffuse[1], [0, 0, 1], l.dir, shadeWrap(2, l), l.fill ?? 0, lit);
  near(at(0) / at(1), 0.375, 0.03, "with the game's fill");
  near(at(1), facing([0, 0, 1], l.dir, shadeWrap(2, l)) * l.diffuse[1], 1e-12, "lit: the fill changes nothing");
  // A map's own lighting model has none: the same light without it is nearly black in shadow.
  assert.ok(sunLight(l.ambient[1], l.diffuse[1], [0, 0, 1], l.dir, shadeWrap(2, l), 0, 0) / at(1) < 0.1);
  assert.equal(hdLight({ dir: [0, 0, 1], diffuse: [1, 1, 1], ambient: [0, 0, 0] }).fill, undefined);
});

test("under the game's own lighting the fill lights every surface of a model alike, also those turned from the sun", () => {
  // TwistedMeadows (Lordaeron's HD terrain model, 06:00): the editor's tree trunks on their side away from the sun and
  // the trees in shadow keep about half the light of lit ground, where the light model alone leaves them nearly black.
  const l = hdLight({ dir: [-0.392, -0.169, 0.904], diffuse: [1.026, 1.026, 1.199], ambient: [-0.03, -0.03, -0.03], shadow: 0.265, fill: GAME_LIGHT_FILL });
  const wrap = shadeWrap(2, l);
  const at = (n: number[], lit: number, k = 1, fill = l.fill ?? 0) => objectLight(l.ambient[k], l.diffuse[k], n, l.dir, wrap, fill, lit);
  const flat = at([0, 0, 1], 1);
  const away = [0.392, 0.169, -0.2];
  assert.ok(at(away, 1) >= GAME_LIGHT_FILL * flat, `turned away, lit: ${at(away, 1)} under ${GAME_LIGHT_FILL * flat}`);
  assert.ok(at(away, 0) >= GAME_LIGHT_FILL * flat, "turned away, in shadow");
  near(flat, sunLight(l.ambient[1], l.diffuse[1], [0, 0, 1], l.dir, wrap, l.fill ?? 0, 1), 1e-12, "facing up and lit: as the ground");
  near(at([0, 0, 1], 0) / flat, 0.55, 0.05, "facing up in shadow: about the ground's share");
  // Blue's light is bluer (the model's diffuse colour), and so is the fill.
  assert.ok(at(away, 0, 2) > at(away, 0, 1));
  // The ground keeps its slopes: lit, the fill changes nothing there (TwistedMeadows' slopes away from the sun).
  near(sunLight(l.ambient[1], l.diffuse[1], away, l.dir, wrap, l.fill ?? 0, 1), sunLight(l.ambient[1], l.diffuse[1], away, l.dir, wrap, 0, 1), 1e-12, "ground");
  // A map's own lighting model has no fill: turned away from the sun is nearly black.
  assert.ok(at(away, 1, 1, 0) < 0.1 * flat);
});

test("the classic picture (and the model viewer) shade by the cosine alone", () => {
  const l = sun(1, SOUTH_WEST, 0, 5.85);
  assert.equal(shadeWrap(1, l), 0);
  assert.equal(shadeWrap(0, l), 0);
  assert.equal(shadeWrap(undefined, l), 0);
  assert.equal(shadeWrap(2, l), 5.85);
  assert.equal(shadeWrap(2, sun(1, UP)), 0);
  assert.equal(shadeWrap(2, { dir: UP, diffuse: [1, 1, 1], ambient: [0, 0, 0] }), 0, "a light without the field");
});

/** The light on a model surface of normal `n` under a map light, as the shaders work it out (hdModelLight, objectLight). */
function modelFactor(l: SceneLight, n: number[], lit = 1): number {
  const m = hdModelLight(l);
  return objectLight(m.ambient[1], m.diffuse[1], n, m.dir, shadeWrap(2, m), m.fill ?? 0, lit, m.floor?.[1] ?? 0);
}

test("HD models: the sun gives every surface a floor and the rest goes with n.l (we-drive, fix/lighting-cluster)", () => {
  const side: number[] = [1, 0, 0];
  // The editor's sun-alone numbers over its unlit picture, at n.l 0 and 0.9 for intensity 0.5, 1, 2: 0.39 / 0.52 / 0.75 and
  // 0.85 / 1.11 / 1.49: the ratios between intensities (the gains are those scaled to the pictures).
  const floor = (i: number) => modelFactor(sun(i, UP), side);
  near(floor(0.5) / floor(1), 0.39 / 0.52, 0.06, "the floor at sun 0.5 over sun 1");
  near(floor(2) / floor(1), 0.75 / 0.52, 0.04, "the floor at sun 2 over sun 1");
  const top = (i: number) => modelFactor(sun(i, UP), UP);
  near(top(0.5) / top(1), 0.85 / 1.11, 0.04, "flat at sun 0.5 over sun 1");
  near(top(2) / top(1), 1.49 / 1.11, 0.05, "flat at sun 2 over sun 1");
  assert.ok(floor(1) > 0.3 * top(1), "a wall turned from the sun is not black");
  assert.ok(top(1) > floor(1) * 1.8, "a surface facing the sun gets about twice the floor's light");
});

test("HD models: ambient light alone, and none at all without light (we-drive, fix/lighting-cluster)", () => {
  near(modelFactor(sun(0, UP, 1), UP) / modelFactor(sun(0, UP, 0.5), UP), 1.04 / 0.6, 0.12, "ambient 1 over 0.5");
  assert.equal(modelFactor(sun(0, UP, 0), UP), 0, "no sun and no ambient: black");
  assert.equal(modelFactor(sun(0, UP, -0.03), UP), 0, "the game's negative ambient is none");
  // The ambient is the same on a wall as on top (the editor's 0.60 / 1.04 at n.l 0 and 0.72 / 1.2 at 0.9 differ by the picture's tone).
  assert.equal(modelFactor(sun(0, UP, 1), [1, 0, 0]), modelFactor(sun(0, UP, 1), UP));
});

test("HD models: the ground's light response and the fill don't reach them; the shadow intensity's lift does, as ambient", () => {
  const l: SceneLight = { ...sun(1, SOUTH_WEST, 0, 5.85), fill: GAME_LIGHT_FILL };
  const m = hdModelLight(l);
  assert.equal(m.shadow, undefined, "no shadow intensity: shadeWrap is 0");
  assert.equal(m.fill, undefined);
  assert.equal(shadeWrap(2, m), 0);
  near(m.diffuse[0], HD_MODEL.slope.gain, 1e-9, "sun 1: the slope's gain");
  near(m.floor![0], HD_MODEL.floor.gain, 1e-9, "sun 1: the floor's gain");
  // The lift (1 - z) × the intensity of the ground's sun, with the ambient: on every face, in the sun's shadow too.
  near(m.ambient[0], HD_MODEL_LIFT * (1 - 0.616 / Math.hypot(...SOUTH_WEST)) * 5.85, 1e-6, "the lift");
  near(modelFactor(l, [1, 0, 0], 0), m.ambient[1], 1e-9, "in full shadow it keeps the lift");
  assert.deepEqual(hdModelLight(sun(1, UP, 0, 5.85)).ambient, [0, 0, 0], "the sun straight down lifts nothing");
  // hdLight (the ground) is another response and is unchanged.
  near(hdLight(l).diffuse[0], 1, 1e-9, "the ground's diffuse power of 1 is 1");
  assert.equal(hdLight(l).floor, undefined);
});

test("HD models under a map's own light with a large shadow intensity (make-light-hd.mjs, we-drive, fix-map-lights)", () => {
  // cliff.w3m's light (sun 1.94 52° from straight down, ambient 0.17, shadow intensity 5.85) over the farm, the rocks
  // and the trees: the editor's models over Studio's (linear grey) were 1.36 / 2.46 / 1.86 without the lift, 1.02 /
  // 1.04 / 0.93 with it; the same light with shadow intensity 0: 1.00 / 1.01 / 1.06 (unchanged). A roof facing up,
  // linear light, against the light without the lift (what Studio drew):
  const cliff = sun(1.942, [0, -0.788, 0.616], 0.17, 5.85);
  const flat = (l: SceneLight) => modelFactor(l, UP);
  const before = flat(cliff) - hdModelLight(cliff).ambient[1] + 0.17;
  near(flat(cliff) / before, 2.9, 0.15, "the lift about triples a roof's light");
  near(flat({ ...cliff, shadow: 0 }), before, 1e-9, "shadow intensity 0: no lift");
  // Barrens' game light (shadow intensity 0.35, ambient none): Studio's models were 0.96 / 0.96 / 0.95 of the editor's.
  const barrens: SceneLight = { dir: [-0.508, -0.509, 0.695], diffuse: [0.772, 0.772, 0.902], ambient: [0, 0, 0], shadow: 0.35 };
  near(flat(barrens) / flat({ ...barrens, shadow: 0 }), 1.1, 0.03, "the game's light: about 10 % more");
});

test("HD camera model: an HD model's light plus the ground's lift by the shadow intensity (we-drive, fix-cam-lit-water)", () => {
  // The box of a camera seen from behind (its normal 0, -0.559, 0.829) under Lordaeron's and Ashenvale's game lights at
  // 06:00 (sun 0.77 / 0.90 blue, ambient 0, shadow 0.35) and cliff.w3m's own (sun 1.94, ambient 0.17, shadow 5.85):
  // the editor gave it about 1.1 to 1.15 and 5 of the light, an HD model's light (hdModelLight) 1.05 and 1.7.
  const box = [0, -0.559, 0.829];
  const onBox = (l: SceneLight) => {
    const m = hdMarkerLight(l);
    return objectLight(m.ambient[1], m.diffuse[1], box, m.dir, shadeWrap(2, m), m.fill ?? 0, 1, m.floor?.[1] ?? 0);
  };
  const lordaeron: SceneLight = { dir: [-0.5083, -0.509, 0.6946], diffuse: [0.772, 0.772, 0.902], ambient: [0, 0, 0], shadow: 0.35, fill: GAME_LIGHT_FILL };
  const cliff: SceneLight = { dir: [-0.6755, -0.4059, 0.6157], diffuse: [1.942, 1.942, 1.942], ambient: [0.168, 0.168, 0.196], shadow: 5.85 };
  near(onBox(lordaeron), 1.14, 0.03, "Lordaeron at 06:00");
  near(onBox(cliff), 4.66, 0.1, "cliff.w3m's light");
  // Since branch fix-map-lights every HD model gets the lift (HD_MODEL_LIFT): the camera model is one of them.
  near(modelFactor(lordaeron, box), 1.14, 0.03, "an HD model's light, Lordaeron");
  near(modelFactor(cliff, box), 4.66, 0.1, "an HD model's light, cliff.w3m");
  for (const l of [sun(1, SOUTH_WEST), sun(1, SOUTH_WEST, 0, 2), lordaeron, cliff]) assert.deepEqual(hdMarkerLight(l), hdModelLight(l));
  const lifted = hdMarkerLight(sun(1, SOUTH_WEST, 0, 2));
  near(lifted.ambient[0] - hdModelLight(sun(1, SOUTH_WEST)).ambient[0], (1 - 0.616 / Math.hypot(...SOUTH_WEST)) * 2, 1e-6, "(1 - z) × the shadow intensity of the ground's sun");
  assert.equal(shadeWrap(2, lifted), 0, "no lift by the normal: shadeWrap stays 0");
});

test("hdUntone: the value the curve takes to a picture's level, the least for white", () => {
  for (const y of [0, 0.002, 0.05, 0.2, 0.5, 0.8, 0.95, 0.999]) near(hdTone(hdUntone(y)), y, 1e-5, `round trip of ${y}`);
  const white = hdUntone(1);
  near(hdTone(white), 1, 1e-9, "white");
  assert.ok(hdTone(white * 0.999) < 1, `the least white: ${white}`);
  assert.ok(hdUntone(0.3) < hdUntone(0.6), "rises");
  assert.match(HD_CURVE_GLSL, /float hdUncurve1\(float y\)/);
  assert.match(HD_CURVE_GLSL, new RegExp(`v / ${HD_EXPOSURE.toFixed(3)}`), "the shaders' curve has the exposure's floor");
});

/** The sRGB colour (0..1) that hdPixel turns into `picture` (sRGB 0..255) under `light`. */
function baseFor(picture: readonly number[], light: readonly number[]): number[] {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  let base = [0.5, 0.5, 0.5];
  for (let i = 0; i < 200; i++) {
    const got = hdPixel(base, light);
    base = base.map((b, k) => Math.min(1, srgb((lin(b) * lin(picture[k] / 255)) / Math.max(1e-9, lin(got[k])))));
  }
  return base;
}
const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

test("HD models in the sun's shadow keep the ambient alone: the trees' trunks under their crowns (we-drive, fix-hd-cliff-tree-light)", () => {
  // A trunk's side under the crown (normal sideways, in full shadow) and a surface facing up, lit.
  const side = [1, 0, 0];
  // Sun 1 straight down alone: the editor's trunks are black there.
  near(modelFactor(sun(1, UP), side, 0), 0, 1e-9, "sun alone, in shadow");
  assert.ok(modelFactor(sun(1, UP), side, 1) > 0.5, "control: the same side lit keeps the sun's floor");
  // Sun 1 and ambient 0.3: the editor's trunk (the left tree, x 225..265, y 220..280 at 384,-512,450,304,70,90) is
  // 78, 55, 29 lit and 145, 105, 62 with Lighting off: 0.27 of its unlit light (linear, red); Studio's floor and 1.87
  // times the ambient made it 150, 108, 66 (1.1).
  const l = sun(1, UP, 0.3);
  const m = hdModelLight(l);
  const base = baseFor([145, 105, 62], [1, 1, 1]);
  const shaded = [0, 1, 2].map((k) => objectLight(m.ambient[k], m.diffuse[k], side, m.dir, 0, 0, 0, m.floor![k]));
  const got = hdPixel(base, shaded).map((v) => v * 255);
  near(linear(got[0]) / linear(145), linear(78) / linear(145), 0.06, "sun 1 and ambient 0.3, in shadow, red kept");
  for (let k = 0; k < 3; k++) near(got[k], [78, 55, 29][k], 12, `sun 1 and ambient 0.3, in shadow, ${"rgb"[k]}`);
  assert.ok(modelFactor(l, UP, 0) < modelFactor(l, UP, 1), "shadow takes the sun's part");
  near(modelFactor(sun(0, UP, 1), UP, 0), modelFactor(sun(0, UP, 1), UP, 1), 1e-9, "ambient alone: in shadow or not, the same");
});

test("HD cliffs: a face turned from the sun keeps a floor of the shadow intensity (shadow-terrain.w3x, we-drive, fix-hd-cliff-tree-light)", () => {
  // Lordaeron's terrain light at 06:00 (as in the slopes' test below); the two-level cliff at `--look
  // 1536,-2688,2200,304,70,R`, the face's mean sRGB (columns 300..400, rows 592..624 at R 180).
  const h = hdLight({ dir: [-0.392, -0.169, 0.904], diffuse: [1.026, 1.026, 1.199], ambient: [-0.03, -0.03, -0.03], shadow: 0.265 });
  const wrap = shadeWrap(2, h), floor = groundModelFloor(2, h);
  const at = (n: number[], f: number) => [0, 1, 2].map((k) => groundLight(h.ambient[k], h.diffuse[k], n, h.dir, wrap, 0, 1, f));
  // R 180, the east face (turned from the sun): Studio with the shadow intensity's lift alone 16.6, 10.9, 2.2; the
  // editor 35.3, 26.0, 8.5.
  const east = [1, 0, 0];
  const base = baseFor([16.6, 10.9, 2.2], at(east, 0));
  const got = hdPixel(base, at(east, floor)).map((v) => v * 255);
  for (let k = 0; k < 3; k++) near(got[k], [35.3, 26.0, 8.5][k], 5, `the east face, ${"rgb"[k]}`);
  // R 0 and 90 (the west and south faces, which the sun lights: cosine 0.39 and 0.17) keep their light.
  for (const n of [[-1, 0, 0], [0, -1, 0]]) assert.deepEqual(at(n, floor), at(n, 0), `the face ${n}`);
  assert.equal(groundModelFloor(1, h), 0, "SD: none");
  // The models keep the flat lift: the ground's lift by the surface (groundLight's `hd`, uGroundHd 0 for models) would
  // light the face otherwise (since branch fix-hd-slopes-hyjal the ground's own floor is smaller than theirs).
  assert.notDeepEqual([0, 1, 2].map((k) => groundLight(h.ambient[k], h.diffuse[k], east, h.dir, wrap, 0, 1, floor, 1, true)), at(east, floor));
});

test("classic ground under a full baked shadow cell: the editor's dirt and grass (shadow-terrain.w3x, we-drive SD)", () => {
  // Mean sRGB colours of one region with View > Shadows off and on (branch fix-shadow-region, 2026-12-03, the 304 look
  // 2300,-2400,2200): the dirt east of the two-level cliff and the cliff grass beside it.
  const cases: [string, number[], number[]][] = [
    ["dirt", [143.73, 100.1, 53.51], [77.61, 55.8, 38.51]],
    ["grass", [26.34, 97.5, 16.04], [18.7, 54.28, 19.26]],
  ];
  for (const [name, off, on] of cases) {
    const got = bakedShadow(off.map((v) => v / 255), 1).map((v) => v * 255);
    for (let i = 0; i < 3; i++) {
      // Within 0.05 of the editor's kept share, and 1.5 levels.
      near(got[i] / off[i], on[i] / off[i], 0.05, `${name} ${"rgb"[i]} kept`);
      near(got[i], on[i], 1.5, `${name} ${"rgb"[i]}`);
    }
  }
  // No shadow leaves the colour (HD, which draws no baked cells, included).
  assert.deepEqual(bakedShadow([0.5, 0.4, 0.3], 0), [0.5, 0.4, 0.3]);
  // An object's image alone takes its share off; over a full baked cell it takes only what the cell's mean hasn't.
  near(stampOver(0, 0.41), 0.59, 1e-9, "image alone");
  assert.equal(stampOver(1, 0.2), 1, "a lighter image over a full cell adds nothing");
  near(stampOver(1, 0.41) * (1 - BAKED_SHADOW.mean), 0.59, 1e-9, "a darker image keeps its own share");
  assert.match(BAKED_SHADOW_GLSL, /vec3 bakedShadow\(vec3 col, float share\)/);
  assert.match(BAKED_SHADOW_GLSL, /float stampOver\(float share, float dark\)/);
  assert.ok(BAKED_SHADOW_GLSL.includes("vec3(0.02039, 0.01255, 0.04157)"), "the GLSL lift is BAKED_SHADOW.add");
});

// The ground's slopes (make-ramp-normals.mjs's plain planes, we-drive 2026-12-02, branch fix-slope-light): the editor's
// light on a plane falling `s` a tile east (negative: west), lit over its Lighting off, the tone curve inverted (HD).

/** The corner normal (w3e.ts cornerNormal) in the middle of a plane falling `s` a tile towards the east. */
function planeNormal(s: number): [number, number, number] {
  const corners: Corner[] = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) corners.push({ layer: 2, ramp: false, height: -s * 128 * x, rawHeight: 0x2000 - s * 512 * x } as Corner);
  return cornerNormal({ width: 5, height: 3, offsetX: 0, offsetY: 0, corners } as Terrain, 2, 1);
}
/** The ground's light (green) on the plane falling `s` a tile under `l` in `tone`, as the ground shader takes it. */
function planeLight(l: SceneLight, s: number, tone: 1 | 2): number {
  const h = tone === 2 ? hdLight(l) : l;
  return groundLight(h.ambient[1], h.diffuse[1], groundNormal(tone, planeNormal(s)), h.dir, shadeWrap(tone, h), 0, 1, groundFloor(tone, h), groundPow(tone), tone === 2);
}
/** A sun of intensity 1 `tilt` degrees from straight down towards the west (lightmodel.mjs), no ambient, no shadow intensity. */
const westSun = (tilt: number): SceneLight => sun(1, [-Math.sin((tilt * Math.PI) / 180), 0, Math.cos((tilt * Math.PI) / 180)]);

test("HD ground: slopes under Lordaeron's game light as dark as the editor's, away from the sun and towards it", () => {
  // DNCLordaeronTerrain (HD) at 06:00 as lightAt reads it.
  const lordaeron: SceneLight = { dir: [-0.392, -0.169, 0.904], diffuse: [1.026, 1.026, 1.199], ambient: [-0.03, -0.03, -0.03], shadow: 0.265 };
  // Measured again through the editor's own eye (branch fix-map-lights, 2026-12-03; make-ramp-normals.mjs without --sun,
  // the same looks and pixels as the map's own suns below): lit over unlit, sRGB. The plain cosine was 0.2 to 0.3 off
  // from 0.5 to 1.0 (linear); with fix-map-lights' tilt table this model was 0.062 off (the plane falling 1.5 east,
  // 0.044 to 0.054 on the steep ones west), within 0.035 since the shadow intensity lifts by the surface.
  const editor: [number, number][] = [[0, 0.94], [0.125, 0.909], [0.25, 0.859], [0.375, 0.77], [0.5, 0.615], [0.75, 0.42], [1, 0.342], [1.5, 0.316],
    [-0.125, 0.966], [-0.25, 0.984], [-0.375, 0.994], [-0.5, 0.953], [-0.75, 0.905], [-1, 0.838], [-1.5, 0.835]];
  for (const [s, want] of editor) near(dirtRatio(planeLight(lordaeron, s, 2)), want, 0.035, `plane falling ${s} a tile east`);
});

test("HD ground: lit as if about twice as steep (the editor's planes under a sun 45° from the west)", () => {
  const l = westSun(45);
  const facing = [0.25, 0.5, 0.75, 1, 1.5].map((s) => planeLight(l, -s, 2));
  assert.equal(facing.indexOf(Math.max(...facing)), 1, `the plane falling 0.5 towards the sun is the brightest (${facing.map((v) => v.toFixed(2))})`);
  near(planeLight(l, 0.5, 2), 0.022, 0.03, "the plane falling 0.5 away from it is dark");
  near(planeLight(l, 0.25, 2), 0.367, 0.06, "the plane falling 0.25 away from it");
  // Straight down the editor's planes falling 0.5 / 1.0 keep 0.65 / 0.23 of flat ground's light, the classic 0.89 / 0.71.
  assert.ok(planeLight(westSun(0), 0.5, 2) < 0.75, `straight down, 0.5: ${planeLight(westSun(0), 0.5, 2)}`);
  assert.ok(planeLight(westSun(0), 1, 2) < 0.5, `straight down, 1.0: ${planeLight(westSun(0), 1, 2)}`);
  near(planeLight(westSun(0), 0.5, 1), 0.893, 0.01, "classic, straight down, 0.5");
});

test("HD ground: the shadow intensity keeps a floor on the ground turned from the sun; without it none", () => {
  const away = (shadow: number) => planeLight({ ...westSun(45), shadow }, 1, 2);
  near(away(0), 0, 1e-9, "no shadow intensity: black");
  assert.ok(away(0.265) >= HD_GROUND.floor * 0.265 * hdKeep(hdTilt(1)) - 1e-12, `at least the floor (${away(0.265)})`);
  // The ground turned far from the sun keeps the floor alone: the plane falling 1.5 a tile away from a sun 70° up.
  near(planeLight({ ...westSun(70), shadow: 0.265 }, 1.5, 2), HD_GROUND.floor * 0.265 * hdKeep(hdTilt(1.5)), 1e-9, "the floor");
  // Lit ground keeps its light: flat under the 45° sun gets the cosine and the lift by the surface, no floor.
  const k = HD_GROUND.lift;
  near(planeLight({ ...westSun(45), shadow: 0.265 }, 0, 2), Math.SQRT1_2 ** HD_GROUND.pow + 0.265 * k.gain * (1 - Math.SQRT1_2) * (Math.SQRT1_2 + k.wrap), 1e-9, "flat");
});

/** The sRGB ratio lit over unlit of the HD picture of the planes' dirt (Ldrt, its mean unlit colour) under `light`. */
function dirtRatio(light: number): number {
  const base = [148 / 255, 105 / 255, 36 / 255];
  const sum = (l: number) => hdPixel(base, [l, l, l]).reduce((a, b) => a + b, 0);
  return sum(light) / sum(1);
}

test("HD ground under a map's own sun: make-ramp-normals.mjs's planes as the editor's (we-drive, fix-map-lights)", () => {
  // Branch fix-map-lights, 2026-12-03, `--sun 1 --tilt 0/45/70` (towards the west; no ambient, no shadow intensity),
  // straight-down looks 0,Y,3000,270,70,90 through the editor's own eye: lit over unlit, sRGB, 21 x 21 pixels at 25
  // corners a plane (falling `s` a tile east; negative west, towards the sun). Studio's lit view drew these planes about
  // 0.02 darker than this model of its picture says (the dirt's mean colour, not each pixel).
  const editor: [number, number, number][] = [
    [0, 0, 0.99], [0, 0.125, 0.987], [0, 0.25, 0.965], [0, 0.375, 0.909], [0, 0.5, 0.784], [0, 0.75, 0.597], [0, 1, 0.482], [0, 1.5, 0.42],
    [45, 0, 0.777], [45, 0.125, 0.707], [45, 0.25, 0.595], [45, 0.375, 0.387], [45, 0.5, 0.072], [45, -0.125, 0.835], [45, -0.25, 0.9],
    [45, -0.375, 0.958], [45, -0.5, 0.97], [45, -0.75, 0.963], [45, -1, 0.91], [45, -1.5, 0.901],
    [70, 0, 0.468], [70, 0.125, 0.343], [70, 0.25, 0.129], [70, -0.125, 0.578], [70, -0.25, 0.692], [70, -0.375, 0.812], [70, -0.5, 0.894],
    [70, -0.75, 0.964], [70, -1, 0.941], [70, -1.5, 0.951],
  ];
  // Before: straight down 0.575 on the plane falling 1.5 (the editor's 0.42), flat at 70° 0.578 (0.468), the 70° sun's
  // plane falling 0.125 towards it 0.734 (0.578). fix-map-lights' table left 0.048 straight down (1.5 a tile) and 0.058
  // under the 70° sun (1.0 towards it); with the refit and HD_GROUND.keep within 0.03.
  for (const [tilt, s, want] of editor) near(dirtRatio(planeLight(westSun(tilt), s, 2)), want, 0.035, `sun ${tilt}°, plane falling ${s}`);
  // The tilt table: gentle slopes as they are, steep ones much steeper; the GLSL has the same table.
  near(hdTilt(0.125), 0.12, 1e-9, "0.125");
  near(hdTilt(1), 2.24, 1e-9, "1.0");
  near(hdTilt(0.625), (0.9 + 1.82) / 2, 1e-9, "between pairs");
  near(hdTilt(2), 2.83 + (2.83 - 2.24), 1e-9, "past the last pair, its rise");
  assert.match(GROUND_LIGHT_FS, /if \(t <= 0\.7500\) return 0\.9000 \+ 3\.680000 \* \(t - 0\.5000\);/);
  // The share of the sun steep ground keeps: none taken off gentle ground, held past the last pair.
  near(hdKeep(0.1), 1, 1e-9, "gentle");
  near(hdKeep(2.24), 0.94, 1e-9, "1.0 a tile");
  near(hdKeep(10), 0.95, 1e-9, "past the last pair");
  assert.match(GROUND_LIGHT_FS, /float hdKeep\(float t\)/);
  assert.match(GROUND_LIGHT_FS, /uGroundPow/);
  assert.equal(groundPow(1), 1, "classic: the plain cosine");
});

test("HD ground: the shadow intensity lifts by the surface (make-ramp-normals.mjs --shadow, we-drive, fix-hd-slopes-hyjal)", () => {
  // Branch fix-hd-slopes-hyjal, 2026-12-03, the same planes, looks and pixels (`--sun 1 --tilt T --shadow S`), the
  // editor's lit over unlit, sRGB: [tilt, shadow intensity, flat, then per fall 0.125 .. 1.5 a tile east, west].
  const falls = [0.125, 0.25, 0.375, 0.5, 0.75, 1, 1.5];
  const editor: [number, number, number, number[], number[]][] = [
    [25, 0, 0.918, [0.872, 0.802, 0.677, 0.484, 0.076, 0.005, 0.001], [0.951, 0.98, 0.992, 0.967, 0.861, 0.798, 0.758]],
    [25, 0.265, 0.936, [0.901, 0.85, 0.761, 0.626, 0.392, 0.338, 0.321], [0.96, 0.982, 0.993, 0.978, 0.905, 0.864, 0.838]],
    [25, 1, 0.982, [0.974, 0.968, 0.951, 0.899, 0.761, 0.693, 0.664], [0.984, 0.989, 0.996, 1.005, 1.013, 1.018, 1.018]],
    [0, 1, 0.992, [0.991, 0.99, 0.988, 0.982, 0.95, 0.929, 0.915], [0.994, 0.997, 0.999, 0.99, 0.933, 0.901, 0.882]],
    [45, 1, 0.966, [0.956, 0.934, 0.872, 0.767, 0.545, 0.468, 0.443], [0.97, 0.979, 0.984, 0.989, 1.004, 1.021, 1.028]],
  ];
  // With the lift (1 - z) × the intensity the sun straight down left the plane falling 1.0 at 0.52 where the editor's
  // is 0.92, and the 45° sun's far planes at 0.70 against 0.44 to 0.47 (0.26 off); within 0.035 now.
  for (const [tilt, shadow, flat, east, west] of editor) {
    const l = { ...westSun(tilt), shadow };
    near(dirtRatio(planeLight(l, 0, 2)), flat, 0.035, `sun ${tilt}°, shadow ${shadow}, flat`);
    falls.forEach((s, i) => {
      near(dirtRatio(planeLight(l, s, 2)), east[i], 0.035, `sun ${tilt}°, shadow ${shadow}, plane falling ${s} east`);
      near(dirtRatio(planeLight(l, -s, 2)), west[i], 0.035, `sun ${tilt}°, shadow ${shadow}, plane falling ${s} west`);
    });
  }
  // Classic: no lift, the plain cosine (shadeWrap is 0).
  near(planeLight({ ...westSun(0), shadow: 1 }, 1, 1), Math.SQRT1_2, 1e-9, "classic, straight down, 1.0");
  assert.match(GROUND_LIGHT_FS, /uGroundHd > 0\.5/);
});

test("HD ground under cliff.w3m's own light: the floor holds the shadow intensity's lift (we-drive, fix-map-lights)", () => {
  // cliff.w3m (sun 1.94 52° from straight up, ambient 0.17, shadow intensity 5.85), its opening view, the sand east of
  // the grass: 140, 98, 27 unlit and 250, 195, 67 lit in the editor; Studio added the floor on top of the lift: 248,
  // 237, 95. The green's level (the red is white in both).
  const cliff: SceneLight = { dir: [-0.6755, -0.4059, 0.6157], diffuse: [1.942, 1.942, 1.942], ambient: [0.168, 0.168, 0.196], shadow: 5.85 };
  const h = hdLight(cliff);
  const light = [0, 1, 2].map((k) => groundLight(h.ambient[k], h.diffuse[k], [0, 0, 1], h.dir, shadeWrap(2, h), 0, 1, groundFloor(2, h), groundPow(2), true));
  const base = baseFor([140, 98, 27], [1, 1, 1]);
  near(hdPixel(base, light)[1] * 255, 195, 10, "the sand's green");
});

test("classic ground: the plain cosine to the corner normals (the editor's SD planes within 0.01)", () => {
  const editor: [number, number, number][] = [[0, 0.25, 0.968], [0, 0.5, 0.893], [0, 1, 0.705], [45, 0.25, 0.515], [45, 0.5, 0.319], [45, 0.75, 0.146], [45, -0.25, 0.854], [45, -0.5, 0.944], [45, 0, 0.705]];
  for (const [tilt, s, want] of editor) near(planeLight(westSun(tilt), s, 1), want, 0.012, `sun ${tilt}° from the west, plane falling ${s}`);
  assert.deepEqual(groundNormal(1, planeNormal(0.75)), planeNormal(0.75));
  assert.equal(groundFloor(1, { ...westSun(45), shadow: 5 }), 0);
});

test("the classic view lights its terrain with a white ambient light at the light's ambient intensity", () => {
  // Lordaeron's terrain light at noon and at 18:00 (TimeOfDay 3): the same sun and intensities, a darker ambient colour
  // at dusk. The editor's SD ground was the same to the pixel at both (we-drive, feat-night-ground-lights).
  const sun: [number, number, number] = [-0.675, -0.406, 0.616];
  const noon: SceneLight = { dir: sun, diffuse: [1.295, 1.295, 1.295], ambient: [0.168, 0.168, 0.196], levels: [0.2, 1.3] };
  const dusk: SceneLight = { ...noon, ambient: [0.13, 0.108, 0.181] };
  assert.deepEqual(classicGroundLight(noon).ambient, [0.2, 0.2, 0.2]);
  assert.deepEqual(classicGroundLight(dusk), classicGroundLight(noon));
  // An ambient light of 0.8 coloured 1, 0.5, 0 lit the editor's SD ground 0.80, 0.80, 0.79 of noon's.
  assert.deepEqual(classicGroundLight({ ...noon, diffuse: [0, 0, 0], ambient: [0.8, 0.4, 0], levels: [0.8, 0] }).ambient, [0.8, 0.8, 0.8]);
  // Its night (the night's sun colour, ambient intensity 0.2): 0.46, 0.64, 0.84 of the noon ground, whose light is full.
  const night = classicGroundLight({ ...noon, diffuse: [0.407, 0.693, 1.039], ambient: [0.063, 0.107, 0.16] });
  const lit = (l: SceneLight, k: number) => Math.min(1, groundLight(l.ambient[k], l.diffuse[k], [0, 0, 1], l.dir, shadeWrap(1, l), 0, 1, groundFloor(1, l), groundPow(1)));
  [0.46, 0.64, 0.84].forEach((want, k) => near(lit(night, k) / lit(classicGroundLight(noon), k), want, 0.03, `channel ${k}`));
  // A light that isn't a lighting model's (no levels) is left as it is.
  const plain: SceneLight = { dir: sun, diffuse: [1, 1, 1], ambient: [0.3, 0.2, 0.1] };
  assert.equal(classicGroundLight(plain), plain);
});
