// WebGL2 terrain: textured ground (Warcraft's corner-mask tile atlas), water,
// placed doodads/units as models, and point markers for objects without one.
// Cliff tiles get cliff models (see cliffs.ts); ramps stay sloped ground.

import { crispPixels, widenPixels } from "./crispline";
import type { DecodedImage } from "../../lib/image/index";
import { FOG_FS, FOG_VS, setFog, type Fog } from "../../lib/model/fog";
import { createTexture } from "../../lib/model/gltexture";
import { rayBox, rayMesh, unionBox } from "./meshpick";
import { frustumPlanes, sphereInView, worldSphere } from "../../lib/model/frustum";
import { BORDER_ALPHA_GLSL, bounds, compile, HD_BORDER_KNEE_GLSL, INSTANCE_BYTES,mat4, NO_TEAM, flushBones, noSunTexture, poseCost, poseNodes, REACHED_ALPHA_GLSL, standClock, type Clock, type EdgeShade, type HeightMap, type InstanceRuns, type Mat4, type ModelGpu, type Vec3, type GroundShadow } from "../../lib/model/renderer";
import type { Model } from "../../lib/model/mdx";
import type { SceneLight } from "../../lib/model/dnclight";
import { BAKED_SHADOW, BAKED_SHADOW_GLSL, GROUND_LIGHT_FS, groundFloor, groundLight, groundPow, HD_CURVE_GLSL, HD_EXPOSURE, hdLight, hdMarkerLight, hdModelLight, setGroundLight, setTone, shadeWrap, TONE_FS, type Tone } from "../../lib/model/tone";
import { setSunShadow, SUN_FS, sunShadowFrame, SunShadowMap, viewRays, type SunShadow } from "../../lib/model/sunshadow";
import { mirrorViewProj, ViewDepth } from "../../lib/model/viewdepth";
import { fitCanvas } from "../../lib/model/canvassize";
import { decode, encode, HD_MIRROR_FADE, HD_MIRROR_GAIN, HD_WATER_DEFAULTS, HD_WATER_GLSL, HD_WAVES, hdDepthExtra, hdReflectScale, hdSkyFlat, hdTintReflect, hdWaveLight, hdWaveShift, type HdWaterSettings } from "./hdwater";

/** Ground light without the map's lighting: an even light, slopes as bright as flat ground. The World Editor's view
 *  with Lighting off shows its planes falling 0.125 to 1.5 a tile within 0.03 of flat ground in SD and within 0.05 in HD
 *  (we-drive, branch fix-slope-light, 2026-12-02), where the soft ambient and light from the south-west this was took
 *  0.34 off a plane falling 1.5 a tile east. */
export const GROUND_DEFAULT: SceneLight = { dir: [0, 0, 1], diffuse: [0, 0, 0], ambient: [1, 1, 1] };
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

/** How long a frame of what moves by itself (placed objects' animation, particles) stays up at least: about 30 a second,
 *  two frames of a 60 Hz display (33.3 ms) less the frame's own lateness (drawn a little after the display's beat, a
 *  bound of 33 waited three beats every so often: 25 a second). */
export const ANIM_FRAME_MS = 28;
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

/** GLSL of waterShadowKeep's table: `vec3 waterShadeKeep(float depth)`, the keep in full shadow. */
const WATER_SHADE_GLSL = `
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

/** The playable map's rectangle (left, bottom, right, top in world units) round the tiles `edge` leaves (1 per tile
 *  past it, rows from the south); an empty one in the map's middle when there are none. */
export function playRect(t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, edge: ArrayLike<number>): [number, number, number, number] {
  const tilesX = Math.max(0, t.width - 1), tilesY = Math.max(0, t.height - 1);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    if (edge[y * tilesX + x]) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  if (x0 > x1) { const cx = t.offsetX + tilesX * 64, cy = t.offsetY + tilesY * 64; return [cx, cy, cx, cy]; }
  return [t.offsetX + x0 * 128, t.offsetY + y0 * 128, t.offsetX + x1 * 128, t.offsetY + y1 * 128];
}

import { particleDensity, ParticleInstance, ParticleRenderer, type SpriteItem } from "../../lib/model/particles";
import { PopcornInstance } from "../../lib/model/popcorn/instance";
import type { PopcornEffect } from "../../lib/model/popcorn/effect";
import { terrainScene } from "../../lib/model/popcorn/scene";
import { PopcornWeather } from "../../lib/model/popcorn/weather";
import { MOST_PARTICLES, placeWeather, viewBox, type WeatherBox, type WeatherEffect } from "../../lib/model/weather";
import type { Placed } from "./objects";
import { PHASES, phasesNamed } from "./animvariety";
import { campPaint, isCampUnit } from "./viewmodes";
import { cornerNormal, heightAt, pickGroundOn, mapEdgeTiles, playableEdgeTiles, rampLift, waterSurfaceAt, type Corner, type Terrain } from "../../lib/terrain/w3e";
import { BORDER_ALPHA, BORDER_PATCH, BORDER_SPREAD, borderReach, borderShade, borderShadeRect, borderStretch, darkWaterCorners, hdBorderKeep, type BorderSpread } from "../../lib/terrain/area";
import { lensMatrix, lensPoint, levelAxes, rollMatrix, rollPoint, unlensPoint, unrollPoint, viewDepthRange, type ViewLens } from "../../lib/terrain/cameras";
import { zoomPivotRow } from "./wheelzoom";
import { gridLines, regionOutline, type RegionBox } from "./viewcmds";

const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Ground tile textures are 4×4 cells of corner-transition shapes (a cell's
// index is a bitmask of the tile corners the texture covers); "extended"
// textures are twice as wide and add 16 full-tile variations. Negative cells
// stand for a variation and are resolved once the texture's size is known.
const GROUND_VS = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec2 aLocal; in float aCell; in float aShade;
uniform mat4 uViewProj; uniform float uExtended;
out vec2 vUV; out vec3 vNormal; out float vShade; out highp vec3 vWorld;
${FOG_VS}
void main() {
  vWorld = aPos;
  int cell = int(aCell);
  bool ext = uExtended > 0.5;
  if (cell < 0) {
    int v = -cell - 1;
    cell = ext ? (v < 16 ? 16 + v : (v == 16 ? 15 : 0)) : (v == 0 ? 0 : 15);
  }
  int c = cell % 16;
  vec2 cr = vec2(float(c % 4) + (cell >= 16 ? 4.0 : 0.0), float(c / 4));
  // Stay clear of the neighbouring cells when filtering.
  vec2 local = mix(vec2(0.02), vec2(0.98), aLocal);
  vUV = (cr + local) / vec2(ext ? 8.0 : 4.0, 4.0);
  vNormal = aNormal; vShade = aShade;
  gl_Position = uViewProj * vec4(aPos, 1.0);
  vFogDepth = gl_Position.w; vFogZ = aPos.z;
}`;
const GROUND_FS = `#version 300 es
precision mediump float;
in vec2 vUV; in vec3 vNormal; in float vShade; in highp vec3 vWorld;
uniform sampler2D uTex;
uniform vec3 uLightDir; uniform vec3 uDiffuse; uniform vec3 uAmbient;
// The ground's shadow map (one texel per 32 × 32 cell over uShadowRect: x, y, width, height): red the baked
// shadows, green the objects' shadow images, which lie half a cell to the north-east (uStampShift, in texels), blue those of them
// that lie on water too (the water shader reads red and blue).
// uShadowDark: how much of the picture a cell in full shadow of each takes away (0 without shadows).
uniform sampler2D uShadow; uniform highp vec4 uShadowRect; uniform vec2 uStampShift; uniform vec2 uShadowDark;
// SD: the border's shade (area.ts borderShade over uBorderRect, its reach and stretch: borderReach, borderStretch), drawn
// here rather than over the ground so an object's shadow image past the edge can give way to the ambient light
// (area.ts borderPatch); uBorderOn 0: none here (HD draws it over the picture, BORDER_HD_FS).
uniform highp sampler2D uBorder; uniform highp vec4 uBorderRect; uniform highp vec2 uBorderReach; uniform highp vec4 uBorderStretch; uniform float uBorderOn;
out vec4 outColor;
${FOG_FS}
${TONE_FS}
${GROUND_LIGHT_FS}
${BAKED_SHADOW_GLSL}
${SUN_FS}
${REACHED_ALPHA_GLSL}
${BORDER_ALPHA_GLSL}
void main() {
  vec4 c = texture(uTex, vUV);
  highp vec2 at = (vWorld.xy - uShadowRect.xy) / uShadowRect.zw;
  float baked = texture(uShadow, at).r;
  float stamped = texture(uShadow, at - uStampShift).g;
  // The baked cells blend towards a dark blue (BAKED_SHADOW, classic only), the objects' images take the same off all.
  float bakedShare = baked * uShadowDark.x / ${BAKED_SHADOW.mean.toFixed(3)};
  // HD: the models' real shadows from the sun (SUN_FS), which change the shading rather than darken the picture.
  float lit = sunLit(vWorld, vNormal);
  // The light by the ground's own rule (GROUND_LIGHT_FS: in HD the slopes lit steeper, the cosine to a power, a floor).
  vec3 light = groundLight(uAmbient, uDiffuse, groundNormal(vNormal), uLightDir, lit);
  vec3 lighted = toned(c.rgb, light) * vShade;
  vec3 col = toned(bakedShadow(c.rgb, bakedShare), light) * vShade * stampOver(bakedShare, stamped * uShadowDark.y);
  if (uBorderOn > 0.5) {
    float a = borderAlpha(uBorder, (vWorld.xy - uBorderRect.xy) / uBorderRect.zw, uBorderReach, uBorderStretch);
    // Under an object's shadow image the lit ground goes BORDER_PATCH's way instead, by the image's share where the
    // shade is full (area.ts borderPatch: the World Editor's lighter patch round a tree past the edge).
    float w = (uShadowDark.y > 0.0 ? stamped : 0.0) * clamp(a / ${(BORDER_ALPHA / 255).toFixed(6)}, 0.0, 1.0);
    vec3 patched = mix(lighted, vec3(${BORDER_PATCH.color.map((v) => v.toFixed(6)).join(", ")}), ${BORDER_PATCH.alpha.toFixed(6)});
    col = mix(col * (1.0 - a), patched, w);
  }
  outColor = vec4(fogged(col), c.a);
}`;

const COLOR_VS = `#version 300 es
in vec3 aPos; in vec4 aColor;
uniform mat4 uViewProj; uniform float uPointSize;
out vec4 vColor;
void main() { vColor = aColor; gl_Position = uViewProj * vec4(aPos, 1.0); gl_PointSize = uPointSize / gl_Position.w; }`;
const COLOR_FS = `#version 300 es
precision mediump float; in vec4 vColor; out vec4 outColor;
void main() { outColor = vColor; }`;
/** The most light drawLinearShapes keeps on a see-through shape (its light pass stores light / this in 8 bits). */
const SHAPE_LIGHT_SCALE = 8;

/** Solid editor marks (setShapes): a colour per corner lit by the scene's light and fogged as a placed model is
 *  (objectLight, in the graphics mode's tone), with no texture. */
const SHAPE_VS = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec4 aColor;
uniform mat4 uViewProj;
out vec4 vColor; out vec3 vNormal;
${FOG_VS}
void main() { vColor = aColor; vNormal = aNormal; gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z; }`;
const SHAPE_FS = `#version 300 es
precision mediump float; in vec4 vColor; in vec3 vNormal; out vec4 outColor;
uniform vec3 uLightDir; uniform vec3 uDiffuse; uniform vec3 uAmbient;
${TONE_FS}
${FOG_FS}
// uShapePass (drawLinearShapes): 0 the colour; 1 the light on the face (over SHAPE_LIGHT_SCALE); 2 how much fog it has.
uniform float uShapePass;
void main() {
  vec3 light = objectLight(uAmbient, uDiffuse, vNormal, uLightDir, 1.0);
  if (uShapePass > 1.5) {
    float f0 = fogged(vec3(0.0)).r;
    outColor = vec4(vec3(clamp(1.0 - (fogged(vec3(1.0)).r - f0), 0.0, 1.0)), vColor.a);
  } else if (uShapePass > 0.5) {
    outColor = vec4(clamp(max(light, vec3(0.0)) / ${SHAPE_LIGHT_SCALE.toFixed(1)}, 0.0, 1.0), vColor.a);
  } else {
    outColor = vec4(fogged(toned(vColor.rgb, light)), vColor.a);
  }
}`;

// HD's see-through shapes of one colour over the picture, blended before the picture's curve (drawLinearShapes): the
// picture before them (uScene, sRGB) brought back before its curve (hdUncurve), what of it the shapes let through
// (uKeep's red: their (1 - a) multiplied) and how much fog they have (its green: each face's over black), and the
// light on them blended in drawing order (uLight, over SHAPE_LIGHT_SCALE): their colour (uBase, sRGB) under that light
// after the exposure, fogged towards uFogColor, over the picture's own values, then through the curve.
const LINEAR_SHAPES_VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const LINEAR_SHAPES_FS = `#version 300 es
precision highp float; uniform sampler2D uScene; uniform sampler2D uKeep; uniform sampler2D uLight; uniform vec3 uBase; uniform vec3 uFogColor;
out vec4 outColor;
${HD_CURVE_GLSL}
vec3 dec(vec3 s) { return mix(pow((s + 0.055) / 1.055, vec3(2.4)), s / 12.92, vec3(lessThanEqual(s, vec3(0.04045)))); }
vec3 enc(vec3 l) { l = clamp(l, 0.0, 1.0); return mix(1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, l * 12.92, vec3(lessThanEqual(l, vec3(0.0031308)))); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 scene = texelFetch(uScene, p, 0).rgb;
  vec2 k = texelFetch(uKeep, p, 0).rg;
  float keep = k.r, cover = 1.0 - keep;
  if (cover < 0.002) { outColor = vec4(scene, 1.0); return; }
  vec3 light = texelFetch(uLight, p, 0).rgb * ${SHAPE_LIGHT_SCALE.toFixed(1)};
  vec3 x = hdSaturated(dec(uBase) * light * ${HD_EXPOSURE.toFixed(3)});
  x = mix(x, cover * hdUncurve(dec(uFogColor)), clamp(k.g / cover, 0.0, 1.0));
  outColor = vec4(enc(hdCurve(x + keep * hdUncurve(dec(scene)))), 1.0);
}`;

// Water: the tileset's animated texture (one copy per tile) under a colour that goes from
// "shallow min" to "shallow max" as the water deepens to 64/128 of a cliff layer (from 10/128),
// then from "deep min" to "deep max" until 72/128 (TerrainArt\Water.slk).
const WATER_VS = `#version 300 es
in vec3 aPos; in vec2 aUv; in float aDepth; in float aDark;
uniform mat4 uViewProj;
uniform vec4 uShallowMin; uniform vec4 uShallowMax; uniform vec4 uDeepMin; uniform vec4 uDeepMax;
out vec2 vUv; out float vDepth; out highp vec3 vWorld; out float vDark; out vec4 vRamp;
${FOG_VS}
void main() {
  vUv = aUv; vDepth = aDepth; vDark = aDark; vWorld = aPos;
  // The ramp's colour at the corner, blended across the tile by the pixel (the World Editor's classic water: a shore tile
  // goes from the lake's colour to the dry corners' alpha over its whole width, cut at its edge, where a ramp by the
  // pixel's own depth stays clear over the first half).
  const float minDepth = 10.0 / 128.0, deepLevel = 64.0 / 128.0, maxDepth = 72.0 / 128.0;
  vRamp = aDepth <= deepLevel
    ? mix(uShallowMin, uShallowMax, clamp((aDepth - minDepth) / (deepLevel - minDepth), 0.0, 1.0))
    : mix(uDeepMin, uDeepMax, clamp((aDepth - deepLevel) / (maxDepth - deepLevel), 0.0, 1.0));
  gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z;
}`;
const WATER_FS = `#version 300 es
precision mediump float;
in vec2 vUv; in float vDepth; in highp vec3 vWorld; in float vDark; in vec4 vRamp;
// Past the playable map the water is dark: classic black, vDark per corner (darkWaterCorners), fading over a tile; HD by
// the pixel, hard, inside the playable rectangle uPlayRect (left, bottom, right, top: hdWaterEdge), down to the border's
// HD share (HD_WATER_EDGE_KEEP). uEdgeDark 0 when the border isn't shown.
uniform float uEdgeDark; uniform highp vec4 uPlayRect;
uniform sampler2D uTex;
// Classic: how bright the light makes the water (waterLight; the map's water tint is in the ramp: waterRamp).
uniform float uLight;
// The ground's shadow map (see GROUND_FS): on the water the baked shadows (doodads) and the images of objects whose
// shadow lies on water (blue).
uniform sampler2D uShadow; uniform highp vec4 uShadowRect; uniform vec2 uStampShift; uniform vec2 uShadowDark;
// HD (uTone 2): hdwater.ts in linear light over the picture so far (uBed, the scene copied before the water), the
// tileset's deep colour uHdWater (uHdShallow in the shallows), the reflection's scale and dimming uReflect
// (hdReflectScale), and the waves: the game's water normal map uWave, its two layers' sizes (world units per repeat)
// and where they have drifted to (uWaveSize, uWaveShift), its mean red and green uWaveMean and the light a wave adds
// (uWaveLight: hdWaveLight; 0 without the map).
// uDepthExtra: how much deeper the tileset's water hides the bed than it is (hdwater.ts HD_DEPTH_EXTRA, hdTableDepth).
uniform vec3 uHdWater; uniform vec3 uHdShallow; uniform sampler2D uBed; uniform vec2 uReflect; uniform vec4 uSkyFlat; uniform float uDepthExtra;
uniform sampler2D uWave; uniform highp vec2 uWaveSize; uniform highp vec4 uWaveShift; uniform vec2 uWaveMean; uniform vec3 uWaveLight;
// The game's sky cube the water mirrors (setWaterCube), uCubeOn 1 where it was read.
uniform samplerCube uSkyCube; uniform float uCubeOn;
// HD: the depth picture of the models under the water (uSceneOn 1; drawWaterDepth), at the view's size (uViewSize), from
// the eye uEye looking along uForward with the projection's near and far planes (uNearFar).
uniform highp sampler2D uScene; uniform float uSceneOn; uniform highp vec2 uViewSize;
uniform highp vec3 uEye; uniform highp vec3 uForward; uniform highp vec2 uNearFar;
// HD: the mirror of the models standing in the water (uMirrorOn 1; drawWaterMirror), its depth (1 where none is) and
// the depth's scale (mirrorViewProj's k).
uniform sampler2D uMirror; uniform highp sampler2D uMirrorDepth; uniform float uMirrorOn; uniform highp float uMirrorK;
out vec4 outColor;
${FOG_FS}
${TONE_FS}
${SUN_FS}
${HD_WATER_GLSL}
${WATER_SHADE_GLSL}
// The water a pixel shows (world units): the bed's depth, or less where a model under the surface is nearer than the bed,
// by how far below the surface its point seen lies (viewdepth.ts waterSeenDepth, eyeDistance).
float seenDepth(float bed) {
  if (uSceneOn < 0.5) return bed;
  highp float d = texture(uScene, gl_FragCoord.xy / uViewSize).r;
  // Nothing drawn there, or a model in front of the water (above it): the bed.
  if (d >= 1.0 || d <= gl_FragCoord.z) return bed;
  highp float n = uNearFar.x, f = uNearFar.y;
  highp float behind = 2.0 * n * f / (f + n - (2.0 * d - 1.0) * (f - n));
  highp float here = dot(vWorld - uEye, uForward);
  highp float seenZ = uEye.z + (vWorld.z - uEye.z) * behind / max(here, 1.0);
  return min(bed, max(vWorld.z - seenZ, 0.0));
}
float waterShadow() {
  highp vec2 at = (vWorld.xy - uShadowRect.xy) / uShadowRect.zw;
  return max(texture(uShadow, at).r * uShadowDark.x, texture(uShadow, at - uStampShift).b * uShadowDark.y);
}
void main() {
  vec4 c = vRamp;
  vec4 t = texture(uTex, vUv);
  if (uTone > 1.5) {
    // The bed, the deep colour and the sky's reflection by the depth and the water's thickness along the camera's axis
    // (hdWaterAt, hdWaterPath), the depth being that of the water in front of what's behind (seenDepth); the sky along the
    // view reflected on the flat surface (the cube, or hdSky).
    float depth = seenDepth(vDepth * 128.0) * t.a;
    // In high precision: the squares of world distances overflow medium precision (16-bit floats on some drivers).
    highp vec3 view = normalize(vWorld - uEye);
    vec3 w = hdWaterAt(depth, hdWaterPath(hdTableDepth(depth, uDepthExtra), view, normalize(uForward)));
    vec3 bed = srgbDec(texelFetch(uBed, ivec2(gl_FragCoord.xy), 0).rgb);
    // The waves: the game's water normal map, two layers drifting against each other (hdwater.ts HD_WAVES), away
    // from its mean adds to the reflection or takes from it (hdWaveLean, HD_WAVE_LIGHT): the mean stays.
    highp vec2 p = vec2(vWorld.x, -vWorld.y);
    vec2 lean = (texture(uWave, p / uWaveSize.x + uWaveShift.xy).rg + texture(uWave, p / uWaveSize.y + uWaveShift.zw).rg - 2.0 * uWaveMean) * 2.0;
    // A tileset with a sky of its own reflects it alike in every direction, with weaker waves (hdwater.ts HD_SKY_FLAT:
    // uSkyFlat.w the waves' share, 0 for the others).
    bool flatSky = uSkyFlat.w > 0.0;
    // The others reflect the game's sky cube along the mirrored view near the horizon and the fitted sky higher up
    // (uCubeOn 1; hdwater.ts HD_CUBE_GAIN, hdCubeDir, HD_CUBE_TO_SKY), else the fitted sky alone (hdSky), and grazing
    // views add the cube's green, whatever the reflectivity (hdGraze; none without the cube: hdReflected).
    vec3 rr = vec3(view.xy, -view.z);
    vec3 cubeAt = srgbDec(texture(uSkyCube, vec3(rr.x, rr.z, -rr.y)).rgb);
    vec3 skyAt = uCubeOn > 0.5 ? mix(cubeAt * HD_CUBE_GAIN, hdSky(rr), hdCubeToSky(rr.z)) : hdSky(rr);
    float green = flatSky || uCubeOn < 0.5 ? 0.0 : hdGraze(view) * cubeAt.g;
    vec3 above = flatSky ? uSkyFlat.rgb : skyAt;
    // A model standing in the water is mirrored in place of the sky behind it (HD_MIRROR_GAIN of its colour), what stood
    // near the surface only: fading out by the height it stood at (HD_MIRROR_FADE; viewdepth.ts mirroredHeight).
    if (uMirrorOn > 0.5) {
      highp vec2 at = gl_FragCoord.xy / uViewSize;
      highp float md = texture(uMirrorDepth, at).r;
      if (md < 1.0) {
        highp float along = length(vWorld - uEye), down = -view.z, cosine = dot(view, normalize(uForward));
        highp float den = down - 2.0 * md * cosine / uMirrorK;
        highp float stood = den > 0.0 ? (down * along / den - along) * down : 1e9;
        float keep = 1.0 - smoothstep(${HD_MIRROR_FADE[0].toFixed(1)}, ${HD_MIRROR_FADE[1].toFixed(1)}, stood);
        above = mix(above, srgbDec(texture(uMirror, at).rgb) * ${HD_MIRROR_GAIN.toFixed(4)}, keep);
      }
    }
    vec3 sky = (above + uWaveLight * (flatSky ? uSkyFlat.w : 1.0) * hdWaveLean(lean, view)) * uReflect.x + vec3(0.0, green, 0.0);
    float dimmed = 1.0 - w.z * uReflect.y;
    // The tileset's deep colour, towards its shallow colour in shallow water (the same where it has none).
    vec3 own = w.y * mix(srgbDec(uHdWater), srgbDec(uHdShallow), hdShallowAt(depth));
    // The models' real shadows fall on the water too, keeping WATER_SHADE_KEEP of its own colour and reflection by
    // depth, all of it from 10 to 12 deep (waterShadowKeep); past the playable map those are black (the bed
    // seen through stays the border's dark ground).
    vec3 shade = mix(waterShadeKeep(depth), vec3(1.0), sunLit(vWorld, vec3(0.0, 0.0, 1.0)));
    highp vec2 inside = min(vWorld.xy - uPlayRect.xy, uPlayRect.zw - vWorld.xy);
    float lit = mix(1.0, ${HD_WATER_EDGE_KEEP.toFixed(5)}, (1.0 - smoothstep(${HD_WATER_EDGE[0].toFixed(1)}, ${HD_WATER_EDGE[1].toFixed(1)}, min(inside.x, inside.y))) * uEdgeDark);
    vec3 through = w.x * bed * dimmed;
    vec3 water = (own * dimmed + w.z * sky) * shade * lit * (1.0 - waterShadow());
    // The bed came fogged already: the fog goes over the water's part only.
    vec3 c = srgbEnc(through + water);
    outColor = vec4(mix(c, fogged(c), 1.0 - w.x), 1.0);
    return;
  }
  // Classic: the ramp's colour times the light's level (waterLight), no brighter than white, under the texture.
  vec4 w = t * vec4(min(c.rgb * uLight, vec3(1.0)), c.a);
  outColor = vec4(fogged(w.rgb * (1.0 - vDark * uEdgeDark) * (1.0 - waterShadow())), w.a);
}`;

/** Texture unit of HD water's depth picture of the models (drawWaterDepth): past the water's others and every unit the
 *  model shader samples (MODEL_TEXTURE_UNITS). It stays bound there after the water is drawn, and the next frame's
 *  models are drawn into it: on the ground shadows' unit (6), as it was, WebGL refused every one of those draws (a
 *  feedback loop), the picture stayed empty and the water hid all of a model under it as it hides the bed (a footman
 *  on a 100 deep bed showed only its plume). */
export const WATER_DEPTH_UNIT = 10;
/** Texture units of HD water's mirror of the models standing in it and of its depth (drawWaterMirror): past the model
 *  shader's units too, for the same reason. */
export const WATER_MIRROR_UNIT = 11, WATER_MIRROR_DEPTH_UNIT = 12;
/** Texture unit of the picture HD water lies over (copyScene). */
const WATER_BED_UNIT = 7;
/** Texture unit of the normal map of HD water's waves (setWaterWave). */
const WATER_WAVE_UNIT = 8;
/** Texture unit of HD water's sky cube (setWaterCube). */
const WATER_CUBE_UNIT = 9;
/**
 * How far below the eye the sky model's middle lies, in its drawn radius: its horizon shows 11° below the eye's level.
 * The editor's game view (we-drive, HD, branch feat-hd-water-sky, 2026-12-02: Blizzard Sky over wt-L.w3x from 340,
 * the strip above the map's edge) shows the bright band of clouds over the sky texture's horizon there: 186, 222, 225
 * against Studio's 95, 126, 134 with the sky's middle at the eye (its upper clouds), 183, 212, 216 lowered by 0.2 of
 * the radius (0.4: its dark sea). The sky is drawn unlit (the HD skies' layers carry no Unshaded flag, but the editor's
 * is as bright as the texture).
 */
const SKY_DROP = 0.2;

/** Tiles around a water tile whose models count as possibly under its surface (wetLevels), and how far above the
 *  surface a model's origin may be and still count (underWater). */
const WET_REACH = 1, WET_MARGIN = 16;

/**
 * Per tile (row by row, `tilesX` × `tilesY`), the highest water surface within `reach` tiles of it, -Infinity where
 * there's none: a model standing on such a tile no higher than about that level may show through HD water (the water
 * pass's depth picture of the models takes only those: underWater). `surface(x, y)`: a tile's highest surface, null
 * without water.
 */
export function wetLevels(tilesX: number, tilesY: number, surface: (x: number, y: number) => number | null, reach = WET_REACH): Float32Array {
  const own = new Float32Array(tilesX * tilesY).fill(-Infinity);
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) own[y * tilesX + x] = surface(x, y) ?? -Infinity;
  // Spread along the rows, then along the columns: the highest within the square around each tile.
  const rows = new Float32Array(own.length).fill(-Infinity), out = new Float32Array(own.length).fill(-Infinity);
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, x - reach); k <= Math.min(tilesX - 1, x + reach); k++) m = Math.max(m, own[y * tilesX + k]);
    rows[y * tilesX + x] = m;
  }
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, y - reach); k <= Math.min(tilesY - 1, y + reach); k++) m = Math.max(m, rows[k * tilesX + x]);
    out[y * tilesX + x] = m;
  }
  return out;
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

/** What of a corner the water reads. */
type WaterCorner = Pick<Corner, "height" | "water" | "hasWater" | "layer">;

/**
 * A tile's water, its four corners given in any fixed order: the surface height and the depth (world units; how clear
 * the water is) at each, or null where no water is drawn (no corner has water, or the ground is above the surface at
 * all four).
 *
 * Corners without water (the shore) keep their own stored level, so the surface tilts from the lake's level down to it
 * and the ground cuts it off where the two cross: a dry corner stored far below (the default, -89.6 on Lordaeron; -346
 * under map 03's bank) gives a hard edge part-way across the tile (53% of the way for 100 deep over -89.6), one stored
 * at the lake's level a smooth fade. As the World Editor draws it (we-drive, SD, a round
 * lake 100 deep with its shore corners at 0: the stepped outline, the chamfers at the north-east corners, a dry
 * band cut off at the ground; against Studio's flat surface the mean difference of the lake 13.0, with the tilt 9.3).
 * Their depth is their own level's, as the World Editor fades it. On a cliff tile the dry corners are on the cliff top,
 * but the wall goes down into the water: they keep the wet corners' level and depth (no fade to clear at the wall).
 */
export function waterTile(cs: readonly WaterCorner[]): { z: number[]; depth: number[] } | null {
  if (!cs.some((c) => c.hasWater) || cs.every((c) => c.water <= c.height)) return null;
  const wet = cs.filter((c) => c.hasWater);
  const level = Math.max(...wet.map((c) => c.water));
  const cliff = !cs.every((c) => c.layer === cs[0].layer);
  const wetDepth = Math.max(...wet.map((c) => c.water - c.height));
  return {
    z: cs.map((c) => (c.hasWater || !cliff ? c.water : level)),
    depth: cs.map((c) => (!c.hasWater && cliff ? wetDepth : c.water - c.height)),
  };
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
const WATER_DEFAULT: WaterLook = {
  frames: [], rate: 1, lit: true,
  shallowMin: [0.12, 0.32, 0.5, 0.25], shallowMax: [0.12, 0.32, 0.5, 0.6], deepMin: [0.12, 0.32, 0.5, 0.6], deepMax: [0.1, 0.27, 0.45, 0.85],
};

// Building ground marks (splats): a texture draped over the ground, tinted, lit like the ground.
const SPLAT_VS = `#version 300 es
in vec3 aPos; in vec2 aUv;
uniform mat4 uViewProj;
out vec2 vUv; out highp vec3 vWorld;
${FOG_VS}
void main() { vUv = aUv; vWorld = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z; }`;
const SPLAT_FS = `#version 300 es
precision mediump float;
in vec2 vUv; in highp vec3 vWorld;
// uLight lit, uShadeLight in the sun's full shadow (HD's real shadows, SUN_FS).
uniform sampler2D uTex; uniform vec4 uColor; uniform vec3 uLight; uniform vec3 uShadeLight;
out vec4 outColor;
${FOG_FS}
${TONE_FS}
${SUN_FS}
void main() {
  vec4 c = texture(uTex, vUv) * uColor;
  vec3 light = mix(uShadeLight, uLight, sunLit(vWorld, vec3(0.0, 0.0, 1.0)));
  outColor = vec4(fogged(toned(c.rgb, light)), c.a);
}`;

// Ground overlay: a texture spread over the map (one texel per 32×32 pathing
// cell), e.g. the pathing editor's view.
const OVERLAY_VS = `#version 300 es
in vec3 aPos;
uniform mat4 uViewProj; uniform vec4 uRect;
out vec2 vUV;
${FOG_VS}
void main() { vUV = (aPos.xy - uRect.xy) / uRect.zw; gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z; }`;
// uReach: the border's dark grown (REACHED_ALPHA_GLSL, area.ts borderReach); 0 for the other layers.
const OVERLAY_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; uniform vec2 uReach; out vec4 outColor;
${FOG_FS}
${REACHED_ALPHA_GLSL}
void main() { outColor = texture(uTex, vUV); outColor.a = reachedAlpha(uTex, vUV, uReach); if (outColor.a < 0.01) discard; outColor.rgb = fogged(outColor.rgb); }`;

// The View layers of regions and Pathing - Ground: the World Editor blends them over the picture (water included) in
// linear light, not in sRGB: a colour of alpha a over a pixel d comes out as enc((1 - a) dec(d) + a dec(c)) (we-drive,
// 2026-11-14, regions of eight colours over land and water: 193 against 194 for pure colour at alpha 0.53 over black,
// 208 against 209 over the grass's 125). The pixels under it are the picture so far, copied (TerrainRenderer.sceneCopy).
const LINEAR_OVERLAY_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; uniform sampler2D uDst; out vec4 outColor;
vec3 dec(vec3 s) { return mix(pow((s + 0.055) / 1.055, vec3(2.4)), s / 12.92, vec3(lessThanEqual(s, vec3(0.04045)))); }
vec3 enc(vec3 l) { l = max(l, vec3(0.0)); return mix(1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, l * 12.92, vec3(lessThanEqual(l, vec3(0.0031308)))); }
void main() {
  vec4 c = texture(uTex, vUV);
  if (c.a < 0.01) discard;
  vec3 d = texelFetch(uDst, ivec2(gl_FragCoord.xy), 0).rgb;
  outColor = vec4(enc(mix(dec(d), dec(c.rgb), c.a)), 1.0);
}`;

// The border's shade in HD (area.ts hdBorderKeep): the World Editor's HD picture multiplies the linear light under it
// by the shade's 1 - a taken as sRGB, dec(1 - a), not the sRGB value by 1 - a as SD and OVERLAY_FS do. The pixels under
// it are the picture so far, copied (TerrainRenderer.copyScene); the fog goes over the dark part as OVERLAY_FS's.
// uKnee: the full shade's alpha for the fade's knee (area.ts hdBorderKnee), 0 for none.
const BORDER_HD_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; uniform sampler2D uDst; uniform vec2 uReach; uniform float uKnee; out vec4 outColor;
${FOG_FS}
${REACHED_ALPHA_GLSL}
${HD_BORDER_KNEE_GLSL}
vec3 dec(vec3 s) { return mix(pow((s + 0.055) / 1.055, vec3(2.4)), s / 12.92, vec3(lessThanEqual(s, vec3(0.04045)))); }
vec3 enc(vec3 l) { l = max(l, vec3(0.0)); return mix(1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, l * 12.92, vec3(lessThanEqual(l, vec3(0.0031308)))); }
void main() {
  float a = hdBorderKnee(reachedAlpha(uTex, vUV, uReach), uKnee);
  if (a < 0.01) discard;
  float keep = dec(vec3(1.0 - a)).r;
  vec3 d = texelFetch(uDst, ivec2(gl_FragCoord.xy), 0).rgb;
  outColor = vec4(enc(mix(dec(fogged(vec3(0.0))), dec(d), keep)), 1.0);
}`;

// Grid lines over the ground, drawn per pixel so any map size costs the same: up to three sets of lines (finest first,
// every uSteps[i] world units from the map's corner, in uColors[i]), each fading out once its cells are too small to tell
// apart, the coarser lying over the finer.
const GRID_VS = `#version 300 es
in vec3 aPos;
uniform mat4 uViewProj;
out highp vec2 vW;
${FOG_VS}
void main() { vW = aPos.xy; gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z; }`;
const GRID_FS = `#version 300 es
precision highp float; in vec2 vW; uniform vec2 uOrigin; uniform float uSteps[3]; uniform int uLevels; uniform vec4 uColors[3]; out vec4 outColor;
${FOG_FS}
// p: the point from the grid's origin; fw: fwidth(p), taken once in main. A derivative inside the loop below (it ends
// on a uniform) is undefined on Direct3D, where Windows' WebGL runs (ANGLE): the lines came out faded to nothing there.
// fwidth(p / step) is fwidth(p) / step, the step being the same for the whole draw.
float lineAt(vec2 p, vec2 fw, float step) {
  vec2 g = p / step, w = max(fw / step, vec2(1e-6));
  vec2 d = abs(fract(g - 0.5) - 0.5) / w;
  // About a pixel wide and solid, as the World Editor's lines (solid within 0.4 of a pixel, gone at 0.9).
  return clamp(2.0 * (0.9 - min(d.x, d.y)), 0.0, 1.0) * (1.0 - smoothstep(0.2, 0.45, max(w.x, w.y)));
}
void main() {
  vec3 rgb = vec3(0.0); float a = 0.0;
  vec2 p = vW - uOrigin, fw = fwidth(p);
  for (int i = 0; i < 3; i++) {
    if (i >= uLevels) break;
    float ai = uColors[i].a * lineAt(p, fw, uSteps[i]);
    rgb = uColors[i].rgb * ai + rgb * (1.0 - ai);
    a = ai + a * (1.0 - ai);
  }
  if (a < 0.02) discard;
  outColor = vec4(fogged(rgb / a), a);
}`;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** A ground-following circle (selection, brush outline). */
export interface Ring {
  x: number;
  y: number;
  /** Height of the ring when it doesn't follow the ground: round a doodad that has a height of its own. */
  z?: number;
  r: number;
  rgb: Vec3;
  /** A square outline (half side `r`) instead of a circle. */
  square?: boolean;
  /** A closed line through these points (x, y; on the ground or at `z`) instead of a circle: `x`, `y`, `r` unused. */
  outline?: readonly (readonly [number, number])[];
  /** An `outline` drawn as the editor draws its camera bounds: one pixel wide, each pixel fully covered (the canvas
   *  smooths a GL line over two pixels at half strength). */
  crisp?: boolean;
  /** With `crisp`: two pixels wide (each pixel also fills its right and lower neighbour), as the editor's selected camera circle. */
  wide?: boolean;
  /** A disc (half transparent, in the ring's colour) instead of a line; needs `r`. */
  filled?: boolean;
}

export interface Marker {
  x: number;
  y: number;
  z: number;
  rgb: Vec3;
}

/** What a placed object is, for picking. */
export interface PickInfo {
  /** Object data kind: w3d, w3b, w3u or w3t. */
  kind: string;
  id: string;
  /** Base object of a custom id. */
  base?: string;
  /** Position in the placement file's list. */
  index: number;
  placed: Placed;
  model: string;
  /** Model scale on top of the placement's own (units' skin scale). */
  extraScale: number;
  /** The scales it's drawn within (objects.ts scaleRange: a doodad type's minScale to maxScale); none: as stored. */
  scaleRange?: readonly [number, number];
}

export interface ObjectInstance {
  world: Mat4;
  team: number;
  /** Which of its model's start moments it stands in (animvariety instancePhase, 0 to PHASES - 1; none: the first),
   *  so copies of one model move out of step in one draw. */
  phase?: number;
  pick?: PickInfo;
  /** World-space bounding sphere [x, y, z, r]. */
  sphere?: [number, number, number, number];
  /** The model's own bounding sphere [x, y, z, r], in model space: `sphere` is it placed by `world`. */
  bounds?: readonly [number, number, number, number];
  /** Drawn with another instance (a doodad's click helper): `world` is the owner's world times `local`, made again
   *  each frame, so it moves and turns with the owner. Such an instance has no `pick` of its own. */
  follows?: { owner: ObjectInstance; local: Mat4 };
}

/** One model placed any number of times; `group` is a toggle name (e.g. "doodads"). */
/** Most placed models whose PopcornFX effects run in one frame. */
const MOST_POPCORN = 48;

/** Particle emitters drawn for a batch's instances: the model's own, or (`classic`) those of the
 *  game's classic model for a Reforged one whose effects are PopcornFX. */
export interface EffectSource {
  model: Model;
  textures: (WebGLTexture | null)[];
  nodeWorld: Mat4[];
  clock: Clock;
  classic: boolean;
  /** The model's PopcornFX emitters (CORN): the effect of each (null: none) and their pictures by name as they load.
   *  The pictures are in `textures` too, which is what keeps a loader from deleting them. */
  popcorn?: { effects: (PopcornEffect | null)[]; textures: Map<string, WebGLTexture | null> };
}

/** The order object groups are drawn in; others come after, in the order they came. */
export const GROUP_ORDER = ["cliffs", "specials", "shoreline", "doodads", "units"];

/** Whether a group's particles are drawn after the water, over it: the shoreline's waves. The World Editor's foam on a
 *  shore tile whose surface tilts down to its dry corners lies over that water (SD, `make-water-lake.mjs --depth 100`,
 *  16 frames with and without the map's shore waves, branch fix-foam-dots 2026-12-03); drawn before it, as every other
 *  model's particles are (a footman's under the surface stays under it), the water covered most of it. */
export function particlesAfterWater(group: string): boolean {
  return group === "shoreline";
}

/** The particles of a placed model (doodad, unit, shore wave, …) as the World Editor runs them at a particle detail
 *  (terrain.particles.detail): at its default, medium, half each emitter's steady emission rate. At the model's own
 *  rate Studio's shore foam had twice the light of the editor's (SD, `make-water-lake.mjs --depth 100`). Weather
 *  keeps its own rates. */
export function placedParticles(model: Model, detail: unknown, random: () => number = Math.random): ParticleInstance {
  return new ParticleInstance(model, random, undefined, particleDensity(detail));
}

/** The batches with one group's replaced, at the group's place in GROUP_ORDER. */
export function withGroup<B extends { group: string }>(batches: readonly B[], group: string, replacement: readonly B[]): B[] {
  const rank = (g: string) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };
  const others = batches.filter((b) => b.group !== group);
  const at = others.findIndex((b) => rank(b.group) > rank(group));
  return at < 0 ? [...others, ...replacement] : [...others.slice(0, at), ...replacement, ...others.slice(at)];
}

export interface ObjectBatch {
  group: string;
  gpu: ModelGpu;
  instances: ObjectInstance[];
  effects?: EffectSource;
  /** Bend the model onto the ground height map (cliffs). */
  followGround?: boolean;
  /** Drawn see-through with this colour and alpha, among the blended layers (start buildings). */
  tint?: [number, number, number, number];
  /** Every layer's colour is multiplied by this (r, g, b in 0-1; a unit's Tinting Color), nothing else changes. */
  paint?: [number, number, number];
  /** Only the editor shows it (start locations, start buildings): left out in game view (`showEditorOnly`). */
  editorOnly?: boolean;
  /** Copies that never move (the ground's foliage, `instances` empty): their world matrices one after the other
   *  (INSTANCE_BYTES each, uploaded once), in chunks culled whole by a sphere [x, y, z, r] instead of one by one. */
  fixed?: FixedInstances;
  /** DrawOptions.alphaMip of its cut-out layers (the foliage's grass). */
  alphaMip?: number;
  /** Foliage.txt's WindStrength: the clumps sway by it (sway.ts); 0 or none: still. */
  wind?: number;
}

/** ObjectBatch.fixed. */
export interface FixedInstances {
  data: Float32Array;
  chunks: { first: number; count: number; sphere: [number, number, number, number] }[];
}

/** The runs of fixed instances to draw: the chunks in view (`inView`), neighbours in the buffer joined into one run. */
export function fixedRuns(chunks: FixedInstances["chunks"], inView: (sphere: [number, number, number, number]) => boolean): InstanceRuns["runs"] {
  const runs: InstanceRuns["runs"] = [];
  for (const c of chunks) {
    if (!c.count || !inView(c.sphere)) continue;
    const last = runs[runs.length - 1];
    if (last && last.first + last.count === c.first) last.count += c.count;
    else runs.push({ team: NO_TEAM, first: c.first, count: c.count });
  }
  return runs;
}

/** Whether a batch's models standing in HD water go into its depth picture (drawWaterDepth), so the water over them
 *  is as shallow as it is to them. Not see-through previews, cliffs or the shoreline's waves; nor the editor's own
 *  marks (start locations and their start buildings, `editorOnly`): the World Editor shows the start location's ring
 *  under HD water, coloured by it as the ground there, where in the depth picture the water over the flat ring
 *  thinned to nothing and the ring lay on top. */
export function inWaterDepth(b: Pick<ObjectBatch, "group" | "tint" | "followGround" | "editorOnly">): boolean {
  return !b.tint && !b.followGround && b.group !== "shoreline" && !b.editorOnly;
}

/** Whether water is drawn anywhere over the rectangle (x0, y0 its south-west corner), sampled every 32 units. */
export function rectHasWater(t: Terrain, x0: number, y0: number, w: number, h: number): boolean {
  const nx = Math.max(1, Math.ceil(w / 32)), ny = Math.max(1, Math.ceil(h / 32));
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) if (waterSurfaceAt(t, x0 + (w * i) / nx, y0 + (h * j) / ny) !== null) return true;
  return false;
}

/** Whether a batch's objects cast HD's real shadows: not see-through previews, the shoreline's waves or the cliffs.
 *  The World Editor's HD view casts nothing from cliffs, nor from the ground itself: cliff.w3m's picture is the same
 *  with View > Shadows on and off (we-drive, 2026-11-09). */
export function castsSunShadow(b: Pick<ObjectBatch, "group" | "instances" | "tint" | "followGround">): boolean {
  return b.instances.length > 0 && !b.tint && !b.followGround && b.group !== "cliffs" && b.group !== "shoreline";
}

/** Whether a light has a sun to cast HD's real shadows: a lighting model with ambient light alone has none (the World
 *  Editor's HD view shows no shadow under one: make-light-hd.mjs --sun 0 --amb 1, we-drive 2026-12-03, where Studio drew
 *  the trees' shadows lighter than the lit ground, its shade's ambient). */
export function hasSun(light: Pick<SceneLight, "diffuse"> | null): boolean {
  return !!light && Math.max(...light.diffuse) > 0;
}

/** How high over a cliff level a cliff model's foot is lit as the ground (DrawOptions.cliffFoot). Both art sets'
 *  straight cliffs rise to 17 and then 31 units before the face: in the classic ones that is all grass, in Reforged's
 *  the rock already starts above 17 (compared with the World Editor, docs/testing/lighting-and-shadows.md). */
export const CLIFF_FOOT = { classic: 40, hd: 17 };

/** How a batch's models take the border's shade past the playable map (EdgeShade's mode). The World Editor (we-drive,
 *  game view on and off, branch border-shade-models, 2026-11-13; docs/testing/terrain-and-water.md "Border shade"): the cliffs and the special
 *  doodads, which are the ground's, as the ground and per pixel ("pixel": a cliff fades across the edge as the ground,
 *  three tiles past it a hollow keeps 0.146 of its colour, the SD ground 0.149); units, items and start locations black,
 *  whole, when the tile under them lies past the edge ("tile": a footman at the edge's corner line is lit, one 64
 *  further out black, in both modes); doodads and trees so in SD, and in HD the whole model as the ground at its origin
 *  ("object": a tree on the corner line is shaded whole, a hay cart 32 inside lit; three tiles out a tree keeps 0.107,
 *  a hay cart 0.071, the HD ground 0.088). The shore's waves lie on the border's black water: black. */
export function edgeMode(b: Pick<ObjectBatch, "group" | "followGround">, tone: Tone): EdgeShade["mode"] {
  // The ground's foliage (HD only) fades per pixel as the ground under it: the editor's clumps in the fade keep the
  // ground's light there (checker map, `--look -3600,0,1200,270`, columns 870 to 900: green 69 on ground of 71), where
  // "object"'s unspread shade at their origins left Studio's twice as bright as the ground (119 on 59; branch
  // fix-rain-grass, 2026-12-02).
  if (b.group === "cliffs" || b.group === "foliage" || b.followGround) return "pixel";
  return b.group === "doodads" && tone === 2 ? "object" : "tile";
}

/** Which of the map's two lights a batch's models take (the unit light: the World Editor's for units; lighting.ts
 *  ownLightFile says which of war3map.w3l's slots that is): units, doodads and trees the unit light, the ground's own
 *  models (cliffs, special doodads, the shore's waves) the terrain light. On light-slots-*.w3x (make-light-slots.mjs:
 *  a green first slot, a magenta second, each switched off in turn; we-drive, branch we-compare-13, 2026-11-19, game
 *  view) the editor's rocks and trees went with the first slot, as the footmen, in SD (rock 45, 40, 19 with both, 47,
 *  47, 20 with the first alone, 85, 45, 33 with the second alone) and in HD, and the ground with the second. */
export function lightSlotOf(group: string): "unit" | "terrain" {
  return group === "units" || group === "doodads" ? "unit" : "terrain";
}

/** A copy of the picture so far in a texture (TerrainRenderer.copyPicture). */
interface PictureCopy { tex: WebGLTexture; width: number; height: number }

interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
  /** A closed line drawn one pixel wide without smoothing (`Ring.crisp`): its corners (x, y, z, ...) and colour. */
  crisp?: { points: number[]; rgb: Vec3; wide?: boolean };
  /** Triangles of a disc (`Ring.filled`) instead of a closed line. */
  filled?: boolean;
  /** Solid marks with a corner of alpha under 1 (shapesSeeThrough): blended, without writing depth. */
  seeThrough?: boolean;
  /** Solid marks' one colour (shapesTint), null when their corners differ. */
  tint?: Vec3 | null;
}

/** Whether a set of solid marks (setShapes' triangles, 10 floats a corner) is see-through: some corner's alpha under 1.
 *  Such a set is blended over what's drawn and writes no depth, so each face blends over those behind it whatever the
 *  order: as the World Editor draws its camera model (blended at alpha 0.5, the lens showing through the box). */
export function shapesSeeThrough(triangles: readonly number[]): boolean {
  for (let i = 9; i < triangles.length; i += 10) if (triangles[i] < 1) return true;
  return false;
}

/** The light solid marks (setShapes: the camera model) are lit by: in HD the camera model's (tone.ts hdMarkerLight) of
 *  the units' light, in SD that light as it is, without the map's lighting the ground's even light (GROUND_DEFAULT:
 *  with Lighting off the editor's camera model keeps its colour on every face). */
export function shapeLight(tone: Tone, unitLight: SceneLight | null): SceneLight {
  if (!unitLight) return GROUND_DEFAULT;
  return tone === 2 ? hdMarkerLight(unitLight) : unitLight;
}

/** The one colour (r, g, b in 0..1) of a set of solid marks (setShapes' triangles), or null when their corners' colours
 *  differ or there are none: HD blends a see-through set of one colour before the picture's curve (drawLinearShapes). */
export function shapesTint(triangles: readonly number[]): Vec3 | null {
  if (triangles.length < 10) return null;
  const tint: Vec3 = [triangles[6], triangles[7], triangles[8]];
  if (!tint.every((v) => Number.isFinite(v))) return null;
  for (let i = 10; i + 9 < triangles.length; i += 10) {
    if (triangles[i + 6] !== tint[0] || triangles[i + 7] !== tint[1] || triangles[i + 8] !== tint[2]) return null;
  }
  return tint;
}

/** The sun's shadow map (HD): texels each way, how far above the ground in view a caster can stand and still be in
 *  it (flying units, tall trees and buildings), and how far from the eye (in camera distances) shadows are drawn. */
const SUN_MAP_SIZE = 2048, SUN_CASTER_HEIGHT = 800, SUN_REACH = 4;

/** Texture slot of the tileset's blight (beyond any ground tile index). */
export const BLIGHT_TEXTURE = 100;

/** A weather's emitter doesn't animate: it has one still node. */
const WEATHER_CLOCK = { frame: 0, seqStart: 0, seqEnd: 0, time: 0 };
const WEATHER_NODES = [new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])];

/** The View toggles' picture. `top`: the part drawn after the water at the border (alpha over). `linear`: `tex` itself is
 *  drawn after the water too, blended in linear light over what is there (LINEAR_OVERLAY_FS). */
interface ViewLayer { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture; top?: WebGLTexture; under?: WebGLTexture; linear?: boolean }

/** The y (the view's height 2, up positive) of the point a camera's roll turns the picture about: the camera target's, at zoomPivotRow of a view `cssHeight` high. */
const rollPivotY = (cssHeight: number): number => {
  const h = Math.max(1, cssHeight);
  return 1 - (2 * zoomPivotRow(h)) / h;
};

export class TerrainRenderer {
  readonly gl: WebGL2RenderingContext;
  // Made by makeGpu (from the constructor, and again in contextRestored).
  private groundProg!: WebGLProgram;
  private colorProg!: WebGLProgram;
  private shapeProg!: WebGLProgram;
  private ground!: WebGLVertexArrayObject;
  /** Index range per ground texture, in draw order. */
  private ranges: { texture: number; offset: number; count: number }[] = [];
  private textures: ({ tex: WebGLTexture; extended: boolean } | null)[];
  private placeholder!: WebGLTexture;
  private water!: Mesh;
  private waterProg!: WebGLProgram;
  /** The tileset's water (see setWaterLook); the default ramp until then. */
  private waterLook: WaterLook = WATER_DEFAULT;
  /** Water frame shown by the last render (the view redraws when it changes). */
  private waterFrameShown = -1;
  /** HD water's waves: the game's water normal map and its mean red and green (meanRedGreen); null until it's read
   *  (and where the game has none): flat water. */
  private waterWave: { tex: WebGLTexture; mean: [number, number] } | null = null;
  /** HD water's sky cube (setWaterCube); null until it's read and where the game has none. */
  private waterCube: WebGLTexture | null = null;
  /** A black cube bound in place of waterCube when there is none (a sampler always has a texture). */
  private waterCubeBlank!: WebGLTexture;
  /** When the water was last drawn (performance.now): HD's waves have drifted on since (animating). */
  private waterWaveShown = 0;
  /** White texture for untextured water. */
  private waterWhite!: WebGLTexture;
  /** The map's water tint as stored (b, g, r, a in 0–255; see waterRamp) when tinting is on; null: none. */
  waterTint: number[] | null = null;
  /** The map's HD water settings (war3map.w3i's `water`: the reflection's strength, hdwater.ts). */
  hdWater: HdWaterSettings = HD_WATER_DEFAULTS;
  private splatProg!: WebGLProgram;
  /** Splat meshes by texture path and blend mode. */
  private splats: { texture: string; blend: number; color: number[]; vao: WebGLVertexArrayObject; count: number }[] = [];
  private splatTextures = new Map<string, WebGLTexture>();
  /** View > Shadows: the ground's shadow map (setShadowMap) and the units' shadow textures (setUnitShadows). */
  showShadows = true;
  /** How shadows are drawn (see viewshadows.ts SHADOW_LOOK): how much of the ground's picture a cell in full baked
   *  shadow and in an object's shadow image takes away, how much a unit's shadow texture at full alpha does, and
   *  how far (world units, east and north) the objects' shadow images lie from their cells. */
  shadowLook: { baked: number; stamp: number; unit: number; stampShift: [number, number] } = { baked: 0, stamp: 0, unit: 0, stampShift: [0, 0] };
  private shadowMap: WebGLTexture | null = null;
  /** No shadow anywhere: what the ground samples without a shadow map. */
  private noShadow!: WebGLTexture;
  private unitShadows: { texture: string; wet: boolean; vao: WebGLVertexArrayObject; count: number }[] = [];
  /** HD: the sun's shadow map of the models (sunshadow.ts), made on first use. */
  private sunMap: SunShadowMap | null = null;
  /** The last frame's: whether it cast the models' real shadows (HD, the map's lighting on, View > Shadows), how big a
   *  texel of the shadow map was on the ground, and how many instances cast into it. For tests and measuring. */
  readonly sunShadowState = { drawn: false, texel: 0, casters: 0 };
  /** The ground's lowest and highest point (water included), for fitting the shadow map; null: worked out again. */
  private heightRange: [number, number] | null = null;
  private overlayProg: WebGLProgram | null = null;
  private overlay: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture } | null = null;
  /** The dark over the map's border: its own layer, as tools use the overlay. */
  private border: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture } | null = null;
  showBorder = true;
  /** What the View toggles show over the ground (Height Map, Pathing - Naval, Camera Objects), one texture; tools keep `overlay`. */
  private viewLayer: ViewLayer | null = null;
  private held: { viewLayer: ViewLayer | null } | null = null;
  /** Grid lines every this many world units (0: none). */
  gridStep = 0;
  private gridProg: WebGLProgram | null = null;
  private gridMesh: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } | null = null;
  /** The map's fog, and whether it's shown. */
  fog: Fog | null = null;
  showFog = true;
  /** A sky model drawn around the camera, and the radius it reaches at scale 1. */
  sky: { gpu: ModelGpu; radius: number } | null = null;
  showSky = true;
  private markers = new Map<string, Mesh>();
  /** Named sets of solid editor marks (the Camera Objects layer's cameras): coloured triangles, see setShapes. */
  private shapes = new Map<string, Mesh>();
  private selection: Mesh[] = [];
  showWater = true;
  /** The map's day/night lighting at the chosen hour: terrain (ground, cliffs) and
   *  units (doodads too: lightSlotOf); null: a neutral default light. */
  terrainLight: SceneLight | null = null;
  unitLight: SceneLight | null = null;
  /** How lit colours become pixels: the graphics mode's (tone.ts). */
  tone: Tone = 2;

  /** A map light as it's drawn: in HD the editor's response to it (hdLight). */
  private drawnLight(l: SceneLight | null): SceneLight | null {
    return l && this.tone === 2 ? hdLight(l) : l;
  }
  /** A map light as the HD models take it (hdModelLight): what isn't part of the ground. */
  private modelLight(l: SceneLight | null): SceneLight | null {
    return l && this.tone === 2 ? hdModelLight(l) : l;
  }

  /** The light on a flat surface (normal straight up: water, building marks), shaded as the ground is
   *  (shadeWrap); without the map's lighting the even light, 1. `sun` is already drawnLight's; `lit` how much of the
   *  sun gets there (0: in the real shadows' full shadow, see tone.ts sunLight). */
  private flatLight(sun: SceneLight | null, lit = 1): number[] {
    if (!sun) return [1, 1, 1];
    const wrap = shadeWrap(this.tone, sun), floor = groundFloor(this.tone, sun);
    return [0, 1, 2].map((k) => groundLight(sun.ambient[k], sun.diffuse[k], [0, 0, 1], sun.dir, wrap, sun.fill ?? 0, lit, floor, groundPow(this.tone)));
  }
  /** Particle effects (fires, glows, …) of placed objects. */
  showEffects = true;
  /** How many particles placed objects emit: terrain.particles.detail ("low", "medium", "high"; placedParticles). */
  particleDetail: unknown = "medium";
  /** Info Display's tint: the units placed with the target acquisition "camp" (-2) are drawn in CAMP_TINT (viewmodes.ts). */
  campTint = false;
  private particleRenderer: ParticleRenderer | null = null;
  /** Particles per placed object (new instances after a rebuild start fresh). */
  private particleStates = new WeakMap<ObjectInstance, ParticleInstance>();
  /** The last frame's PopcornFX effects: placed models whose emitters ran, and the quads drawn for them. */
  popcornDrawn = { instances: 0, quads: 0 };
  /** The PopcornFX emitters of placed Reforged models, running. */
  private popcornStates = new WeakMap<ObjectInstance, PopcornInstance>();
  /** What their particles collide with (`scene.intersect`): the ground and the water over it. */
  private readonly popcornScene = terrainScene(() => this.terrain);
  private lastParticleTime = -1;
  /** The time step of this frame's particles (seconds), for the pass drawn after the water. */
  private particleDt = 0;
  /** The map's weather: over its box, or following the view without one. In HD a weather whose model has PopcornFX
   *  effects runs them (`popcorn`, with their pictures by game path) instead of the table row's particles. */
  weather: { effect: WeatherEffect; particles: ParticleInstance; texture: WebGLTexture | null; box: WeatherBox | null;
    popcorn: PopcornWeather | null; pictures: Map<string, WebGLTexture | null> }[] = [];
  /** The last frame's PopcornFX weather: weathers on, particles alive, quads drawn, and those by picture. */
  weatherDrawn: { running: number; particles: number; quads: number; pictures: Record<string, number> } = { running: 0, particles: 0, quads: 0, pictures: {} };
  showWeather = true;
  /** Object groups (models and markers) that aren't drawn. */
  hiddenGroups = new Set<string>();
  /** Lit as the game is (the map's lighting on): the pair of the World Editor's game view. */
  gameView = false;
  /** The ground textured, as a wireframe (lines on black, no cliff models), or not drawn (View > Terrain). */
  groundLook: "textured" | "wireframe" | "hidden" = "textured";
  /** Batches marked `editorOnly` (the start locations and their start buildings) are drawn and picked. */
  showEditorOnly = true;
  /** Blighted ground shows the blight; off, its own tile (the ground is built again: see terrainChanged). */
  showBlight = true;
  /** Named sets of rings drawn over everything but the selection (the light ranges). */
  private ringSets = new Map<string, Mesh[]>();
  /** The wireframe of View > Terrain > Wireframe, made when first drawn and again after the ground changed. */
  private terrainWire: Mesh | null = null;

  /** Whether a group's objects are drawn: not hidden by its toggle, and not the shoreline waves in HD with the
   *  lighting on. The World Editor's HD game view draws no shoreline waves (map 03, we-drive 2026-11-08); its
   *  classic game view, and either mode without game view, does. */
  groupShown(group: string): boolean {
    if (group === "cliffs" && this.groundLook !== "textured") return false;
    return !this.hiddenGroups.has(group) && !(group === "shoreline" && this.gameView && this.tone === 2);
  }
  /** Whether a batch is drawn and can be picked: its group is shown, and it isn't an editor-only one hidden. */
  batchShown(b: Pick<ObjectBatch, "group" | "editorOnly">): boolean {
    return this.groupShown(b.group) && (this.showEditorOnly || !b.editorOnly);
  }
  /** A model previewing a placement (drawn see-through; red when `ok` is false). */
  ghost: { gpu: ModelGpu; world: Mat4; team: number; ok: boolean } | null = null;
  /** Several at once, for what's being pasted. */
  ghosts: NonNullable<TerrainRenderer["ghost"]>[] = [];
  readonly batches: ObjectBatch[] = [];

  /** Puts the batches of one group in place of its old ones. Groups keep a fixed order, so what is
   *  drawn over what (see-through layers blend in drawing order) doesn't follow which group
   *  finished loading first. */
  setGroup(group: string, batches: ObjectBatch[]) {
    const next = withGroup(this.batches, group, batches);
    this.batches.length = 0;
    this.batches.push(...next);
    // The instance buffers of batches that are gone go with them.
    const kept = new Set(next);
    for (const store of [this.instanceBuffers, this.campBuffers, this.sunInstanceBuffers, this.wetInstanceBuffers, this.fixedBuffers]) {
      for (const [b, buf] of store) if (!kept.has(b)) { this.gl.deleteBuffer(buf.buffer); store.delete(b); }
    }
  }

  /** Per batch with fixed instances, their buffer (filled once). */
  private fixedBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The last frame's fixed instances (the ground's foliage): batches drawn, instances in view. */
  readonly fixedDrawn = { batches: 0, instances: 0 };

  /** A batch's fixed instances in view (all without `planes`), from its buffer, uploaded on first use. */
  private gatherFixed(b: ObjectBatch, fixed: FixedInstances, planes: Float32Array | null): InstanceRuns {
    const gl = this.gl;
    let entry = this.fixedBuffers.get(b);
    if (!entry) {
      entry = { buffer: gl.createBuffer(), bytes: fixed.data.byteLength };
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, fixed.data, gl.STATIC_DRAW);
      this.fixedBuffers.set(b, entry);
    }
    return { buffer: entry.buffer, runs: fixedRuns(fixed.chunks, (s) => !planes || sphereInView(planes, s)) };
  }

  /** The models and effects this draws or holds now (batches, sky, ghosts): what a loader must not delete. */
  inUse(): { gpus: ModelGpu[]; effects: (EffectSource | undefined)[] } {
    return {
      gpus: [...this.batches.map((b) => b.gpu), ...(this.sky ? [this.sky.gpu] : []), ...[this.ghost, ...this.ghosts].flatMap((g) => (g ? [g.gpu] : []))],
      effects: this.batches.map((b) => b.effects),
    };
  }

  /** Per batch, a GPU buffer of the world matrices of its instances in view, filled at each frame. */
  private instanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  private campBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances that cast into the sun's shadow map (in view of the sun, not of the camera). */
  private sunInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances in view that may show through HD water (underWater), drawn into `waterDepth`. */
  private wetInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** HD: the depth picture of the models under water (viewdepth.ts), made on first use. */
  private waterDepth: ViewDepth | null = null;
  /** HD: the mirror of the models standing in water (drawWaterMirror), made on first use. */
  private waterMirror: ViewDepth | null = null;
  /** The last frame's: whether HD water read the depth picture of models under it, how many were in it, and how many
   *  models its mirror held (drawWaterMirror). */
  readonly waterDepthState = { drawn: false, models: 0, mirrored: 0 };
  /** Room to gather a batch's matrices before they're uploaded. */
  private instanceData = new Float32Array(16 * 1024);

  /** Fills a batch's instance buffer with its instances in view (all of them without `planes`), in runs
   *  of one player colour, and says what's where. */
  private gatherInstances(b: ObjectBatch, planes: Float32Array | null, store = this.instanceBuffers,
    opts: { from?: readonly ObjectInstance[]; wet?: ObjectInstance[] } = {}): InstanceRuns {
    const gl = this.gl;
    const byTeam = new Map<number, ObjectInstance[]>();
    let n = 0;
    // `from`: these instead of the batch's; `wet`: collects those in view that stand in the water (underWater).
    const { from = b.instances, wet } = opts;
    for (const inst of from) {
      if (inst.follows) {
        inst.world = mat4.mul(inst.follows.owner.world, inst.follows.local);
        if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
      }
      if (planes && inst.sphere && !sphereInView(planes, inst.sphere)) continue;
      if (wet && this.underWater(inst.world)) wet.push(inst);
      let list = byTeam.get(inst.team);
      if (!list) byTeam.set(inst.team, (list = []));
      list.push(inst);
      n++;
    }
    const runs: InstanceRuns["runs"] = [];
    let entry = store.get(b);
    if (!entry) store.set(b, (entry = { buffer: gl.createBuffer(), bytes: 0 }));
    if (!n) return { buffer: entry.buffer, runs };
    if (this.instanceData.length < n * 16) this.instanceData = new Float32Array(Math.max(n * 16, this.instanceData.length * 2));
    const data = this.instanceData;
    let at = 0;
    for (const [team, list] of byTeam) {
      runs.push({ team, first: at, count: list.length });
      for (const inst of list) {
        data.set(inst.world, at * 16);
        // The phase rides in the world matrix's element that a placement leaves 0 (lib/model INSTANCE_BYTES).
        data[at * 16 + 3] = inst.phase ?? 0;
        at++;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    if (entry.bytes < n * INSTANCE_BYTES) {
      entry.bytes = Math.max(n, 16, (entry.bytes / INSTANCE_BYTES) * 2) * INSTANCE_BYTES;
      gl.bufferData(gl.ARRAY_BUFFER, entry.bytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 16);
    return { buffer: entry.buffer, runs };
  }
  /** Camera: looks at `target` from `distance` away. */
  yaw = -Math.PI / 2;
  pitch = 0.95;
  /** Vertical field of view (radians). */
  fov = Math.PI / 4;
  /** The far plane's depth from the eye: the view's far clipping (lib/terrain/cameras.ts ViewClipping), not the zoom's. */
  farZ = 50000;
  /** The preview of a camera object: its roll (radians) and near clipping; 0 and null for the editor view. */
  roll = 0;
  nearZ: number | null = null;
  /** A lens after the projection (app-drive's World Editor eye, lib/terrain/cameras.ts ViewLens); null for none. */
  lens: ViewLens | null = null;
  distance: number;
  target: Vec3;
  readonly center: Vec3;
  /** Ground heights without cliff layers, for models that follow the terrain. */
  private heightMap!: HeightMap;
  /** Tiles covered by cliff models and the cliff ground rim, kept for rebuilds. */
  private cliffTiles = new Set<number>();
  private groundOverrides = new Map<number, number>();
  /** Brush outline under the pointer (editing tools). */
  private brush: Mesh | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly terrain: Terrain, partial: Parameters<TerrainRenderer["setPartial"]>[0] = null) {
    // Opaque: blended layers (leaves, the boundary's shade) would otherwise leave the picture part see-through,
    // and the page behind lightened them, as pale ghosts in a fog that hides everything else.
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.textures = terrain.groundTiles.map(() => null);
    this.partial = partial && { hidden: partial.hiddenTiles, halo: partial.haloTiles, locked: partial.locked.map((index) => ({ index, corner: { ...terrain.corners[index] } })) };
    this.makeGpu();

    const t = terrain, w = (t.width - 1) * 128, h = (t.height - 1) * 128;
    this.center = [t.offsetX + w / 2, t.offsetY + h / 2, 0];
    this.target = [...this.center];
    this.distance = Math.max(w, h) * 0.9;
  }

  /** What every frame needs on the GPU: the programs, the small textures, and the ground, water, height map and
   *  border made from the terrain (with the cliffs' tiles and the playable map as set). */
  private makeGpu() {
    const gl = this.gl;
    this.groundProg = compile(gl, GROUND_VS, GROUND_FS);
    this.colorProg = compile(gl, COLOR_VS, COLOR_FS);
    this.shapeProg = compile(gl, SHAPE_VS, SHAPE_FS);
    this.waterProg = compile(gl, WATER_VS, WATER_FS);
    this.splatProg = compile(gl, SPLAT_VS, SPLAT_FS);
    this.waterWhite = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.waterWhite);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.waterCubeBlank = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.waterCubeBlank);
    for (let f = 0; f < 6; f++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.noShadow = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.noShadow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    this.placeholder = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.placeholder);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([110, 110, 100, 255]));
    this.ground = this.buildGround(this.cliffTiles, this.groundOverrides);
    this.water = this.buildWater();
    this.heightMap = this.buildHeightMap();
    this.refreshBorder();
  }

  /** Per setter (and name), its last call: what contextRestored makes again on the new context. A call that clears
   *  takes its entry out. */
  private replays = new Map<string, () => void>();
  /** The weather's textures as given (setWeatherTexture, setWeatherPicture), for contextRestored. */
  private weatherImages = new WeakMap<TerrainRenderer["weather"][number], DecodedImage>();
  private weatherPictures = new WeakMap<TerrainRenderer["weather"][number], Map<string, DecodedImage>>();

  /**
   * The canvas's context was lost and is back: the same context object, with nothing on it any more. The GPU side is
   * made again from what this holds (the terrain, the cliffs' tiles, the playable map, the camera and every toggle stay
   * as they are), and each setter's last call is made again (replays): ground and water textures, ground marks,
   * shadows, overlays, layers, rings, markers and shapes. What came from the view's model loader (the batches, the
   * sky, the placement previews) is emptied: the view loads it again with a loader on the new context. Nothing made
   * before the loss is deleted: it went with the old context.
   */
  contextRestored() {
    this.vaoBuffers.clear();
    for (const store of [this.instanceBuffers, this.campBuffers, this.sunInstanceBuffers, this.wetInstanceBuffers, this.fixedBuffers]) store.clear();
    this.batches.length = 0;
    this.sky = null;
    this.ghost = null;
    this.ghosts = [];
    this.particleRenderer = null;
    this.particleStates = new WeakMap();
    this.popcornStates = new WeakMap();
    this.lastParticleTime = -1;
    this.sunMap = null;
    this.waterDepth = null;
    this.waterMirror = null;
    this.sceneCopy = this.keepCopy = this.overCopy = null;
    this.linearShapesProg = this.emptyVao = null;
    this.crispVao = this.crispBuf = null;
    this.overlayProg = this.gridProg = this.linearProg = this.borderHdProg = null;
    this.gridMesh = null;
    this.terrainWire = null;
    this.overlay = this.border = null;
    this.borderMarks = null;
    this.viewLayer = null;
    this.held = null;
    this.brush = this.regionOutlines = null;
    this.selection = [];
    this.markers.clear();
    this.shapes.clear();
    this.ringSets.clear();
    this.splats = [];
    this.splatTextures.clear();
    this.unitShadows = [];
    this.shadowMap = null;
    this.textures = this.textures.map(() => null);
    this.waterLook = { ...this.waterLook, frames: this.waterLook.frames.map(() => null) };
    this.waterFrameShown = -1;
    this.waterWave = null;
    this.waterCube = null;
    this.ranges = [];
    this.makeGpu();
    for (const w of this.weather) {
      const img = this.weatherImages.get(w);
      w.texture = img ? createTexture(this.gl, img, { repeat: [false, false] }) : null;
      for (const [name, pic] of this.weatherPictures.get(w) ?? []) w.pictures.set(name, createTexture(this.gl, pic, { repeat: [false, false] }));
    }
    for (const again of [...this.replays.values()]) again();
  }

  private corner(x: number, y: number) {
    return this.terrain.corners[y * this.terrain.width + x];
  }

  /** Normal at a corner from its neighbours' heights. */
  private normal(x: number, y: number): Vec3 {
    return cornerNormal(this.terrain, x, y);
  }

  /** Rebuilds the ground without the tiles that cliff models cover, with
   *  ground textures replaced at some corners (corner index → texture). */
  setCliffTiles(tiles: Set<number>, overrides = new Map<number, number>()) {
    this.cliffTiles = tiles;
    this.groundOverrides = overrides;
    this.freeVao(this.ground);
    this.ranges = [];
    this.ground = this.buildGround(tiles, overrides);
  }

  /** A partial load (lib/terrain/openset.ts): tiles not drawn (a corner of them in a closed subterrain), tiles drawn
   *  dimmed (in the halo, locked), and the corners no edit may change (they get their values of now back at every
   *  terrainChanged, so a stroke or an undo over them changes nothing there). Null: everything open. */
  private partial: { hidden: Uint8Array; halo: Uint8Array; locked: { index: number; corner: Terrain["corners"][number] }[] } | null = null;

  setPartial(p: { hiddenTiles: Uint8Array; haloTiles: Uint8Array; locked: readonly number[] } | null) {
    this.partial = p && { hidden: p.hiddenTiles, halo: p.haloTiles, locked: p.locked.map((index) => ({ index, corner: { ...this.terrain.corners[index] } })) };
    this.terrainChanged();
  }

  /** Whether a tile is left out (partial load). */
  tileHidden(x: number, y: number): boolean {
    return !!this.partial?.hidden[y * (this.terrain.width - 1) + x];
  }

  /** Puts the corners outside the open subterrains (a partial load) back as they were loaded, whatever changed them; true
   *  when one had changed. */
  restoreLocked(): boolean {
    let changed = false;
    for (const { index, corner } of this.partial?.locked ?? []) {
      const c = this.terrain.corners[index];
      if ((Object.keys(corner) as (keyof typeof corner)[]).some((k) => c[k] !== corner[k])) {
        Object.assign(c, corner);
        changed = true;
      }
    }
    return changed;
  }

  /** Rebuilds everything derived from the corners after an edit. */
  terrainChanged() {
    const gl = this.gl;
    this.restoreLocked();
    this.setCliffTiles(this.cliffTiles, this.groundOverrides);
    this.heightRange = null;
    this.freeVao(this.water.vao);
    this.water = this.buildWater();
    if (this.terrainWire) { this.freeVao(this.terrainWire.vao); this.terrainWire = null; }
    // Same size, new heights: the overlays' meshes only get new positions.
    for (const layer of [this.overlay, this.border, this.viewLayer, this.held?.viewLayer, this.gridMesh]) if (layer) this.reshapeOverlay(layer.pos);
    // The marks of the tiles past the playable map are part of the corners too.
    this.refreshBorder();
    gl.bindTexture(gl.TEXTURE_2D, this.heightMap.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.terrain.width, this.terrain.height, gl.RED, gl.FLOAT, this.groundHeights());
  }

  private groundHeights(): Float32Array {
    return new Float32Array(this.terrain.corners.map((c) => c.height - (c.layer - 2) * 128));
  }

  private buildGround(skip = new Set<number>(), overrides = new Map<number, number>()): WebGLVertexArrayObject {
    const t = this.terrain, gl = this.gl;
    // Quads per texture so each texture is one draw call.
    const perTexture: number[][] = t.groundTiles.map(() => []);
    const normals: Vec3[] = [];
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) normals.push(this.normal(x, y));

    for (let y = 0; y < t.height - 1; y++) {
      for (let x = 0; x < t.width - 1; x++) {
        if (skip.has(y * (t.width - 1) + x) || this.partial?.hidden[y * (t.width - 1) + x]) continue;
        const bl = this.corner(x, y), br = this.corner(x + 1, y), tl = this.corner(x, y + 1), tr = this.corner(x + 1, y + 1);
        // Blight covers everything, so it gets its own slot drawn last.
        const tex = (cx: number, cy: number) => (this.corner(cx, cy).blight && this.showBlight ? BLIGHT_TEXTURE : overrides.get(cy * t.width + cx) ?? this.corner(cx, cy).texture);
        const [tBl, tBr, tTl, tTr] = [tex(x, y), tex(x + 1, y), tex(x, y + 1), tex(x + 1, y + 1)];
        const used = [...new Set([tBl, tBr, tTl, tTr])].sort((a, b) => a - b);
        // Tiles at the camera boundary are shown darkened, like the editor does.
        // The halo of a partial load (read-only) is dimmed too.
        const shade = (bl.boundary || br.boundary || tl.boundary || tr.boundary ? 0.35 : 1) * (this.partial?.halo[y * (t.width - 1) + x] ? 0.4 : 1);
        used.forEach((id, i) => {
          const cell = i === 0
            ? -1 - bl.variation
            : (tTl === id ? 8 : 0) | (tTr === id ? 4 : 0) | (tBl === id ? 2 : 0) | (tBr === id ? 1 : 0);
          const quad = perTexture[id] ?? (perTexture[id] = []);
          const push = (cx: number, cy: number, u: number, v: number) => {
            const c = this.corner(cx, cy), n = normals[cy * t.width + cx];
            quad.push(t.offsetX + cx * 128, t.offsetY + cy * 128, c.height + rampLift(t, cx, cy), n[0], n[1], n[2], u, v, cell, shade);
          };
          // Image rows run top-down: the tile's north edge is v = 0.
          push(x, y, 0, 1); push(x + 1, y, 1, 1); push(x + 1, y + 1, 1, 0); push(x, y + 1, 0, 0);
        });
      }
    }

    const floats = perTexture.reduce((n, q) => n + q.length, 0);
    const data = new Float32Array(floats);
    const quads = floats / 40;
    const index = new Uint32Array(quads * 6);
    let fo = 0, qo = 0;
    perTexture.forEach((q, texture) => {
      if (!q.length) return;
      data.set(q, fo);
      const n = q.length / 40;
      this.ranges.push({ texture, offset: qo * 6, count: n * 6 });
      for (let i = 0; i < n; i++) {
        const b = (qo + i) * 4;
        index.set([b, b + 1, b + 2, b, b + 2, b + 3], (qo + i) * 6);
      }
      fo += q.length;
      qo += n;
    });

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(this.groundProg, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 40, offset * 4);
    };
    attr("aPos", 3, 0); attr("aNormal", 3, 3); attr("aLocal", 2, 6); attr("aCell", 1, 8); attr("aShade", 1, 9);
    const ib = this.buf(vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return vao;
  }

  private buildHeightMap(): HeightMap {
    const t = this.terrain, gl = this.gl;
    const data = this.groundHeights();
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, t.width, t.height, 0, gl.RED, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return { texture, x: t.offsetX, y: t.offsetY, width: t.width, height: t.height };
  }

  private colorMesh(data: number[]): Mesh {
    const gl = this.gl, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const b = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(this.colorProg, "aPos"), col = gl.getAttribLocation(this.colorProg, "aColor");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(col);
    gl.vertexAttribPointer(col, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    return { vao, count: data.length / 7 };
  }

  /** Water tiles: position, texture coordinate (one copy per tile), depth in cliff layers. */
  private buildWater(): Mesh {
    const t = this.terrain, gl = this.gl, out: number[] = [];
    const surfaces = new Float32Array((t.width - 1) * (t.height - 1)).fill(NaN);
    const dark = darkWaterCorners(t, this.edgeTiles());
    for (let y = 0; y < t.height - 1; y++) {
      for (let x = 0; x < t.width - 1; x++) {
        if (this.partial?.hidden[y * (t.width - 1) + x]) continue;
        const cs = [this.corner(x, y), this.corner(x + 1, y), this.corner(x + 1, y + 1), this.corner(x, y + 1)];
        const tile = waterTile(cs);
        if (!tile) continue;
        surfaces[y * (t.width - 1) + x] = Math.max(...tile.z);
        const v = cs.map((_, i) => {
          const dx = i === 1 || i === 2 ? 1 : 0, dy = i >= 2 ? 1 : 0;
          return [t.offsetX + (x + dx) * 128, t.offsetY + (y + dy) * 128, tile.z[i], dx, 1 - dy, tile.depth[i] / 128, dark[(y + dy) * t.width + x + dx]];
        });
        // Split from the south-east to the north-west corner, as the World Editor's water is (a lone dry corner at the
        // north-east cuts a chamfer there, one at the north-west only fades its own half).
        out.push(...v[0], ...v[1], ...v[3], ...v[1], ...v[2], ...v[3]);
      }
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(this.waterProg, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, offset * 4);
    };
    attr("aPos", 3, 0); attr("aUv", 2, 3); attr("aDepth", 1, 5); attr("aDark", 1, 6);
    gl.bindVertexArray(null);
    this.wet = wetLevels(t.width - 1, t.height - 1, (x, y) => {
      const s = surfaces[y * (t.width - 1) + x];
      return Number.isNaN(s) ? null : s;
    });
    return { vao, count: out.length / 7 };
  }

  /** Per tile, the highest water surface near it (wetLevels), made with the water. */
  private wet: Float32Array = new Float32Array(0);

  /** Whether a placed model stands in the water near it, so that parts of it may show through: its origin (where it's
   *  drawn: a swimming unit's or a ship's on the surface, a unit wading through a ford on the bed) at most a little
   *  above the surface. Trees and buildings on the shore stand above it; flying units fly above it. */
  private underWater(world: Mat4): boolean {
    const t = this.terrain, tx = Math.floor((world[12] - t.offsetX) / 128), ty = Math.floor((world[13] - t.offsetY) / 128);
    if (tx < 0 || ty < 0 || tx >= t.width - 1 || ty >= t.height - 1) return false;
    return world[14] < this.wet[ty * (t.width - 1) + tx] + WET_MARGIN;
  }

  /** Building ground marks: squares (half-size `scale`) draped over the ground in 32-unit
   *  cells, grouped by texture, blend mode and colour. */
  setSplats(list: { x: number; y: number; scale: number; texture: string; blend: number; color: number[] }[]) {
    this.replay("splats", list.length ? () => this.setSplats(list) : null);
    for (const s of this.splats) this.freeVao(s.vao);
    const groups = new Map<string, { texture: string; blend: number; color: number[]; data: number[] }>();
    for (const s of list) {
      const key = `${s.texture}|${s.blend}|${s.color.join(",")}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { texture: s.texture, blend: s.blend, color: s.color, data: [] }));
      this.drapeQuad(g.data, s.x - s.scale, s.y - s.scale, 2 * s.scale, 2 * s.scale);
    }
    this.splats = [...groups.values()].map((g) => ({ texture: g.texture, blend: g.blend, color: g.color, vao: this.drapedVao(g.data), count: g.data.length / 5 }));
  }

  /** A texture's square draped over the ground in 32-unit cells: position and texture coordinate per vertex. */
  private drapeQuad(data: number[], x0: number, y0: number, w: number, h: number, onWater = false) {
    const t = this.terrain;
    const nx = Math.max(1, Math.ceil(w / 32)), ny = Math.max(1, Math.ceil(h / 32));
    const v = (i: number, j: number) => {
      const x = x0 + (w * i) / nx, y = y0 + (h * j) / ny;
      return [x, y, (onWater ? Math.max(heightAt(t, x, y), waterSurfaceAt(t, x, y) ?? -Infinity) : heightAt(t, x, y)) + 2, i / nx, 1 - j / ny];
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      data.push(...v(i, j), ...v(i + 1, j), ...v(i + 1, j + 1), ...v(i, j), ...v(i + 1, j + 1), ...v(i, j + 1));
    }
  }

  private drapedVao(data: number[]): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(this.splatProg, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 20, offset * 4);
    };
    attr("aPos", 3, 0); attr("aUv", 2, 3);
    gl.bindVertexArray(null);
    return vao;
  }

  /** The ground's shadow map: three values per 32 × 32 cell (baked, objects' images, those of them that lie on water too; 0 lit, 255 in shadow, see
   *  viewshadows.ts groundShadows), rows from the south, over the whole map; null: none. Filtered between cells, as
   *  the World Editor softens it. */
  setShadowMap(values: Uint8Array | null, width = 0, height = 0) {
    this.replay("shadowMap", values && (() => this.setShadowMap(values, width, height)));
    const gl = this.gl;
    if (!values) { if (this.shadowMap) gl.deleteTexture(this.shadowMap); this.shadowMap = null; return; }
    if (gl.isContextLost()) return;
    this.shadowMap ??= gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, values);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** The units' shadows: textures (by path; their images come through setSplatTexture) draped over the ground,
   *  each over its rectangle (x0, y0 the south-west corner). One with `onWater` that reaches water lies on the water's
   *  surface (drawn after the water), the others on the ground. */
  setUnitShadows(list: { x0: number; y0: number; w: number; h: number; texture: string; onWater?: boolean }[]) {
    this.replay("unitShadows", list.length ? () => this.setUnitShadows(list) : null);
    for (const s of this.unitShadows) this.freeVao(s.vao);
    const groups = new Map<string, { texture: string; wet: boolean; data: number[] }>();
    for (const s of list) {
      const wet = !!s.onWater && rectHasWater(this.terrain, s.x0, s.y0, s.w, s.h);
      const key = `${wet ? 1 : 0}|${s.texture}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { texture: s.texture, wet, data: [] }));
      this.drapeQuad(g.data, s.x0, s.y0, s.w, s.h, wet);
    }
    this.unitShadows = [...groups.values()].map((g) => ({ texture: g.texture, wet: g.wet, vao: this.drapedVao(g.data), count: g.data.length / 5 }));
  }

  /** The units' shadows over the ground (`wet` false) or over the water's surface (true): the picture under them
   *  darkened by the texture's alpha. */
  private drawUnitShadows(wet: boolean, viewProj: Float32Array, fog: Fog | null, noSun: WebGLTexture) {
    const gl = this.gl, list = this.unitShadows.filter((s) => s.wet === wet);
    if (!list.length) return;
    gl.useProgram(this.splatProg);
    setSunShadow(gl, (name) => gl.getUniformLocation(this.splatProg, name), null, noSun);
    setFog(gl, (name) => gl.getUniformLocation(this.splatProg, name), fog);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.splatProg, "uViewProj"), false, viewProj);
    gl.uniform1i(gl.getUniformLocation(this.splatProg, "uTex"), 0);
    setTone(gl, (name) => gl.getUniformLocation(this.splatProg, name), this.tone);
    gl.uniform4f(gl.getUniformLocation(this.splatProg, "uColor"), 0, 0, 0, this.shadowLook.unit);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    for (const s of list) {
      const tex = this.splatTextures.get(s.texture.toLowerCase());
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindVertexArray(s.vao);
      gl.drawArrays(gl.TRIANGLES, 0, s.count);
    }
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  setSplatTexture(path: string, img: DecodedImage) {
    this.replay(`splatTexture ${path.toLowerCase()}`, () => this.setSplatTexture(path, img));
    this.splatTextures.set(path.toLowerCase(), createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** The tileset's water (frames are filled in by setWaterFrame as they load). */
  setWaterLook(look: Omit<WaterLook, "frames">, frames: number) {
    // The frames of the look before go with it (a reload of the tileset's art sets the look again). The look itself
    // stays through a lost context (contextRestored): only its frames are made again.
    for (const old of this.waterLook.frames) if (old) this.gl.deleteTexture(old);
    for (let i = 0; i < this.waterLook.frames.length; i++) this.replay(`waterFrame ${i}`, null);
    this.waterLook = { ...look, frames: new Array(frames).fill(null) };
    this.waterFrameShown = -1;
  }

  setWaterFrame(i: number, img: DecodedImage) {
    if (i >= this.waterLook.frames.length) return;
    this.replay(`waterFrame ${i}`, () => this.setWaterFrame(i, img));
    const old = this.waterLook.frames[i];
    if (old) this.gl.deleteTexture(old);
    this.waterLook.frames[i] = createTexture(this.gl, img, { repeat: [true, true] });
  }

  /** The normal map of HD water's waves (the game's ReplaceableTextures\Water\Water_Normal); null takes it away. */
  setWaterWave(img: DecodedImage | null) {
    this.replay("waterWave", img && (() => this.setWaterWave(img)));
    if (this.waterWave) this.gl.deleteTexture(this.waterWave.tex);
    const mean = img && meanRedGreen(img);
    this.waterWave = img && mean ? { tex: createTexture(this.gl, img, { repeat: [true, true] }), mean } : null;
  }

  /** HD water's sky cube: six square faces of one size (+x, −x, +y, −y, +z, −z, as a DDS cube stores them; the cube's
   *  y is up: hdwater.ts hdCubeDir), or null to take it away. Faces of other sizes, or not six, set none. */
  setWaterCube(faces: readonly DecodedImage[] | null) {
    const gl = this.gl;
    const size = faces?.[0]?.width ?? 0;
    const ok = !!faces && faces.length === 6 && size > 0 && faces.every((f) => f.width === size && f.height === size);
    this.replay("waterCube", ok ? () => this.setWaterCube(faces) : null);
    if (this.waterCube) gl.deleteTexture(this.waterCube);
    this.waterCube = null;
    if (!ok) return;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
    faces.forEach((f, i) => gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.mip(0).rgba));
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, wrap, gl.CLAMP_TO_EDGE);
    this.waterCube = tex;
  }

  /** The water animation frame for now. */
  private waterFrame(): number {
    const n = this.waterLook.frames.length;
    return n > 1 ? Math.floor((performance.now() / 1000) * this.waterLook.rate) % n : 0;
  }

  /** View > Terrain > Wireframe: every tile's edges and one diagonal, green, as the World Editor draws it. */
  private buildTerrainWire(): Mesh {
    const t = this.terrain, out: number[] = [];
    const p = (x: number, y: number) => [t.offsetX + x * 128, t.offsetY + y * 128, this.corner(x, y).height + rampLift(t, x, y), 0.15, 0.85, 0.15, 0.9];
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      if (x + 1 < t.width) out.push(...p(x, y), ...p(x + 1, y));
      if (y + 1 < t.height) out.push(...p(x, y), ...p(x, y + 1));
      if (x + 1 < t.width && y + 1 < t.height) out.push(...p(x, y), ...p(x + 1, y + 1));
    }
    return this.colorMesh(out);
  }

  /** Shows an RGBA texture over the ground (`width` × `height` texels, rows from
   *  the south, covering the whole map); null removes it. Re-calling with the
   *  same size only re-uploads the pixels. */
  /** Everything shown, whatever the user switched off, apart from what the tool asks to `hide`,
   *  until the function it returns runs: a tool sees the map, not this person's way of looking at it. */
  showEverything(hide: { groups: string[]; water: boolean } = { groups: [], water: false }) {
    const { hiddenGroups, showWater, showEffects, overlay, showBorder, showFog, showSky, showWeather, viewLayer, gridStep, groundLook, showEditorOnly, ringSets } = this;
    // The view layer is put aside, not dropped: a layer set while this lasts goes there, and is what comes back.
    this.held = { viewLayer };
    this.groundLook = "textured";
    this.showEditorOnly = true;
    this.ringSets = new Map();
    this.hiddenGroups = new Set(hide.groups);
    this.showWater = !hide.water;
    this.showEffects = true;
    this.overlay = null;
    this.viewLayer = null;
    this.gridStep = 0;
    this.showBorder = false;
    this.showFog = false;
    this.showSky = false;
    this.showWeather = false;
    const overlayAgain = this.replays.get("overlay");
    return () => {
      this.setGroundOverlay(null);
      // The overlay put aside comes back (Object.assign below), and with it what a lost context makes again.
      this.replay("overlay", overlayAgain ?? null);
      const held = this.held;
      this.held = null;
      // Rings set while this lasted (none: the picture is taken in one go) replace the ones put aside.
      for (const [name, rings] of this.ringSets) { ringSets.get(name)?.forEach((r) => this.freeVao(r.vao)); ringSets.set(name, rings); }
      Object.assign(this, { hiddenGroups, showWater, showEffects, overlay, showBorder, showFog, showSky, showWeather, viewLayer: held?.viewLayer ?? null, gridStep, groundLook, showEditorOnly, ringSets });
    };
  }

  setGroundOverlay(rgba: Uint8Array | null, width = 0, height = 0) {
    this.replay("overlay", rgba && (() => this.setGroundOverlay(rgba, width, height)));
    const gl = this.gl;
    if (!rgba) {
      if (this.overlay) { this.freeVao(this.overlay.vao); gl.deleteTexture(this.overlay.tex); }
      this.overlay = null;
      return;
    }
    if (!this.overlayProgram()) return;
    if (!this.overlay) {
      const tex = gl.createTexture()!;
      this.overlay = { ...this.overlayMesh(), tex };
    }
    this.uploadOverlay(this.overlay.tex, rgba, width, height);
  }

  /** The View toggles' picture (one texel per pathing cell, rows from the south); null removes it. */
  setViewLayer(rgba: Uint8Array | null, width = 0, height = 0, top: Uint8Array | null = null, linear = false, under: Uint8Array | null = null) {
    this.replay("viewLayer", rgba && (() => this.setViewLayer(rgba, width, height, top, linear, under)));
    const gl = this.gl;
    // While showEverything lasts the layer lives in `held`; the picture taken doesn't show it.
    const slot = this.held ?? (this as unknown as NonNullable<TerrainRenderer["held"]>);
    if (!rgba) {
      if (slot.viewLayer) {
        this.freeVao(slot.viewLayer.vao); gl.deleteTexture(slot.viewLayer.tex);
        if (slot.viewLayer.top) gl.deleteTexture(slot.viewLayer.top);
        if (slot.viewLayer.under) gl.deleteTexture(slot.viewLayer.under);
      }
      slot.viewLayer = null;
      return;
    }
    if (!this.overlayProgram()) return;
    slot.viewLayer ??= { ...this.overlayMesh(), tex: gl.createTexture()! };
    this.uploadOverlay(slot.viewLayer.tex, rgba, width, height);
    slot.viewLayer.linear = linear;
    // `top`: the part drawn after the water (over the border: Pathing - Ground and Regions show over water there).
    if (top) { slot.viewLayer.top ??= gl.createTexture()!; this.uploadOverlay(slot.viewLayer.top, top, width, height); }
    else if (slot.viewLayer.top) { gl.deleteTexture(slot.viewLayer.top); slot.viewLayer.top = undefined; }
    // `under`: a part blended in linear light but under the water (HD's naval view: under the border's black water).
    if (under) { slot.viewLayer.under ??= gl.createTexture()!; this.uploadOverlay(slot.viewLayer.under, under, width, height); }
    else if (slot.viewLayer.under) { gl.deleteTexture(slot.viewLayer.under); slot.viewLayer.under = undefined; }
  }

  /** The w3i's camera complements (left, right, bottom, top, in tiles), which say where the playable map ends; null
   *  until the editor has read them (or when the w3i can't say), and the terrain's own marks stand in. */
  private complements: number[] | null = null;

  /** The playable map as the w3i's camera complements leave it (null: the terrain's marks stand in). The border's
   *  shade and its black water follow; nothing is made again when they didn't change. */
  setPlayable(complements: readonly number[] | null): boolean {
    const next = complements ? [...complements] : null;
    if (JSON.stringify(next) === JSON.stringify(this.complements)) return false;
    this.complements = next;
    this.refreshBorder();
    this.freeVao(this.water.vao);
    this.water = this.buildWater();
    return true;
  }

  /** The tiles past the playable map (1 per tile, rows from the south): by the w3i's complements, as the World Editor
   *  draws them (w3e.ts playableEdgeTiles), else by the terrain's marks. */
  edgeTiles(): Uint8Array {
    return this.complements ? playableEdgeTiles(this.terrain, this.complements) : mapEdgeTiles(this.terrain);
  }

  /** The border's shade over the tiles past the playable map (edgeTiles, area.ts borderShade): made with the
   *  renderer, after each change of the corners and when the playable map changes (setPlayable). */
  refreshBorder() {
    if (!this.overlayProgram()) return;
    // Most edits leave the edge alone, and a big map's shade has millions of texels: made again only when it moved.
    const marks = this.edgeTiles(), spread = BORDER_SPREAD[this.tone === 2 ? "hd" : "sd"];
    if (this.border && this.borderMarks && sameBytes(marks, this.borderMarks) && spread === this.borderSpread) return;
    this.borderMarks = marks;
    this.borderSpread = spread;
    this.playRect = playRect(this.terrain, marks);
    const { rgba, width, height } = borderShade(this.terrain, marks, spread);
    this.border ??= { ...this.overlayMesh(), tex: this.gl.createTexture()! };
    this.uploadOverlay(this.border.tex, rgba, width, height, true);
  }
  /** The marks the border's shade was made from. */
  private borderMarks: Uint8Array | null = null;
  /** How far in it reaches (area.ts BORDER_SPREAD, by the graphics mode it was made in): made again when that changes. */
  private borderSpread: BorderSpread = BORDER_SPREAD.hd;
  /** The playable rectangle round them, for HD water's dark edge (playRect). */
  private playRect: [number, number, number, number] = [0, 0, 0, 0];

  /** Where the border's texture lies in the world (x, y, width, height): its texels on the pathing cells' corners or
   *  middles, as it was made (area.ts borderShadeRect). */
  private borderRect(): [number, number, number, number] {
    return borderShadeRect(this.terrain, this.borderSpread);
  }

  /** The border's shade for the placed models (EdgeShade: cliffs, doodads, specials, units, items, start locations,
   *  the shore's waves), from the ground's own texture, so what's shaded as the ground fades out over the same first
   *  playable cell; each batch takes it as edgeMode says. Null when the ground's shade isn't drawn (Boundary off, or
   *  no textured ground). */
  private edgeShade(textured: boolean): EdgeShade | null {
    if (!textured || !this.showBorder || !this.border) return null;
    // Four texels a tile (borderShade: one per pathing cell's corner or middle; the one at 4 t + 2 lies in tile t).
    return { texture: this.border.tex, rect: this.borderRect(), tiles: [this.terrain.offsetX, this.terrain.offsetY, 128, 4], mode: "pixel", reach: borderReach(this.terrain, this.borderSpread), stretch: borderStretch(this.terrain, this.borderSpread), knee: this.borderKnee() };
  }

  /** The full shade's alpha for HD's fade knee (area.ts hdBorderKnee), 0 where the shade made has none. */
  private borderKnee(): number {
    return this.borderSpread.knee ? BORDER_ALPHA / 255 : 0;
  }

  /** Whether the ground's shader draws the border's shade (SD with the shade shown: GROUND_FS, so an object's shadow
   *  image past the edge can lighten it as the World Editor's does), rather than the overlay after it. */
  private borderInGround(textured: boolean): boolean {
    return textured && this.showBorder && !!this.border && this.tone !== 2;
  }

  /** The overlay program, compiled the first time; null once the context is gone (the editor closed
   *  while a file was still being read for a layer): a shader can't compile then, and nothing is drawn anyway. */
  private overlayProgram(): WebGLProgram | null {
    if (this.gl.isContextLost()) return null;
    return (this.overlayProg ??= compile(this.gl, OVERLAY_VS, OVERLAY_FS));
  }

  /** `smooth`: drawn blended between the texels (the border's shade), else a texel's square each. */
  private uploadOverlay(tex: WebGLTexture, rgba: Uint8Array, width: number, height: number, smooth = false) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const filter = smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Every buffer made for a vertex array, so that dropping the array drops them too. */
  private vaoBuffers = new Map<WebGLVertexArrayObject, WebGLBuffer[]>();
  private buf(vao: WebGLVertexArrayObject): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    const list = this.vaoBuffers.get(vao);
    if (list) list.push(b); else this.vaoBuffers.set(vao, [b]);
    return b;
  }
  private freeVao(vao: WebGLVertexArrayObject) {
    for (const b of this.vaoBuffers.get(vao) ?? []) this.gl.deleteBuffer(b);
    this.vaoBuffers.delete(vao);
    this.gl.deleteVertexArray(vao);
  }

  /** Corner positions for the overlay meshes, a little above the ground. */
  private overlayPositions(): Float32Array {
    const t = this.terrain;
    const pos = new Float32Array(t.width * t.height * 3);
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      const o = (y * t.width + x) * 3;
      pos[o] = t.offsetX + x * 128; pos[o + 1] = t.offsetY + y * 128; pos[o + 2] = this.corner(x, y).height + rampLift(t, x, y) + 2;
    }
    return pos;
  }

  /** The ground changed height: the same mesh, new positions. */
  private reshapeOverlay(pos: WebGLBuffer) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.overlayPositions());
  }

  /** Ground-hugging tile quads for the overlay (positions only). */
  private overlayMesh(prog = this.overlayProg!): { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } {
    const t = this.terrain, gl = this.gl;
    const idx = new Uint32Array((t.width - 1) * (t.height - 1) * 6);
    let k = 0;
    for (let y = 0; y < t.height - 1; y++) for (let x = 0; x < t.width - 1; x++) {
      const a = y * t.width + x, b = a + 1, c = a + t.width, d = c + 1;
      idx.set([a, b, d, a, d, c], k); k += 6;
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const pos = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, this.overlayPositions(), gl.DYNAMIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 12, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buf(vao));
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: idx.length, pos };
  }

  /** Replaces a named group of point markers (e.g. "doodads", "units"). */
  setMarkers(name: string, markers: Marker[]) {
    this.replay(`markers ${name}`, () => this.setMarkers(name, markers));
    const old = this.markers.get(name);
    if (old) this.freeVao(old.vao);
    this.markers.set(name, this.colorMesh(markers.flatMap((m) => [m.x, m.y, m.z + 8, m.rgb[0] / 255, m.rgb[1] / 255, m.rgb[2] / 255, 1])));
  }

  /** Replaces a named set of solid marks: triangles, 10 floats per corner (x, y, z, the face's normal, then r, g, b, a
   *  in 0..1: the colour before light), drawn with depth over the ground and models and lit as the units are
   *  (SHAPE_FS); null or [] removes it. Like the view layer, left out of showEverything's picture. */
  setShapes(name: string, triangles: readonly number[] | null) {
    this.replay(`shapes ${name}`, triangles?.length ? () => this.setShapes(name, triangles) : null);
    const old = this.shapes.get(name);
    if (old) this.freeVao(old.vao);
    this.shapes.delete(name);
    if (!triangles?.length) return;
    const gl = this.gl, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf(vao));
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(triangles), gl.STATIC_DRAW);
    for (const [attr, size, at] of [["aPos", 3, 0], ["aNormal", 3, 12], ["aColor", 4, 24]] as const) {
      const loc = gl.getAttribLocation(this.shapeProg, attr);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 40, at);
    }
    gl.bindVertexArray(null);
    this.shapes.set(name, { vao, count: Math.floor(triangles.length / 10), seeThrough: shapesSeeThrough(triangles), tint: shapesTint(triangles) });
  }

  /** How many corners each set of shapes has (for tests and the app's state). */
  shapeCounts(): Record<string, number> {
    return Object.fromEntries([...this.shapes].map(([name, m]) => [name, m.count]));
  }

  /** What the renderer holds to draw (for measuring, TerrainEditorHandle.renderStats): the ground's quads (one per tile
   *  and texture layer), the water's triangles, per object group the batches (models) and instances. */
  renderStats(): { groundQuads: number; waterTriangles: number; groups: Record<string, { batches: number; instances: number }> } {
    const groups: Record<string, { batches: number; instances: number }> = {};
    for (const b of this.batches) {
      const g = (groups[b.group] ??= { batches: 0, instances: 0 });
      g.batches++;
      g.instances += b.instances.length;
    }
    return { groundQuads: this.ranges.reduce((n, r) => n + r.count / 6, 0), waterTriangles: this.water.count / 3, groups };
  }

  /** How many rings each named set has (setRings; for tests and the app's state). */
  ringCounts(): Record<string, number> {
    return Object.fromEntries([...this.ringSets].map(([name, rings]) => [name, rings.length]));
  }

  setGroundTexture(i: number, img: DecodedImage) {
    this.replay(`groundTexture ${i}`, () => this.setGroundTexture(i, img));
    // Deeper mip levels would blend neighbouring cells together.
    const tex = createTexture(this.gl, img, { repeat: [false, false], maxLevel: Math.max(0, Math.log2(img.height / 4) - 3) });
    const old = this.textures[i];
    this.textures[i] = { tex, extended: img.width > img.height };
    if (old) this.gl.deleteTexture(old.tex);
  }

  /** Camera position. */
  eye(): Vec3 {
    return [
      this.target[0] + this.distance * Math.cos(this.pitch) * Math.cos(this.yaw),
      this.target[1] + this.distance * Math.cos(this.pitch) * Math.sin(this.yaw),
      this.target[2] + this.distance * Math.sin(this.pitch),
    ];
  }

  /** World-space ray through a canvas point (CSS pixels). Matches render()'s camera. */
  ray(px: number, py: number): { origin: Vec3; dir: Vec3 } {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const eye = this.eye();
    const f = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
    const { right: r, up: u } = levelAxes(f);
    // A rolled picture is the level one turned (rollPoint): the point of the level picture that is here.
    const [lx, ly] = unlensPoint((px / w) * 2 - 1, 1 - (py / h) * 2, this.lens);
    const [x, y] = unrollPoint(lx, ly, this.roll, w / h, rollPivotY(this.canvas.clientHeight));
    const t = Math.tan(this.fov / 2), nx = x * t * (w / h), ny = y * t;
    return { origin: eye, dir: norm([f[0] + r[0] * nx + u[0] * ny, f[1] + r[1] * nx + u[1] * ny, f[2] + r[2] * nx + u[2] * ny]) };
  }

  /** Ground height (layers and ramps included) at a world point, bilinear between corners. */
  groundHeight(x: number, y: number): number {
    return heightAt(this.terrain, x, y);
  }

  /** The nearest placed object a ray hits. With `radiusOf`, objects are
   *  upright cylinders of that radius (their footprint) standing at their
   *  position up to the top of the model (a doodad or destructable with a model: its bounding box); otherwise the model's bounding sphere.
   *  `extra` are objects drawn without a model of their own (the stand-ins of
   *  objects shown as markers), picked the same way; a hidden group's are left out too. */
  pickObject(ray: { origin: Vec3; dir: Vec3 }, radiusOf?: (inst: ObjectInstance) => number | undefined,
    extra: readonly { group: string; inst: ObjectInstance }[] = []): ObjectInstance | null {
    const { origin: o, dir: d } = ray;
    let best: ObjectInstance | null = null, bestT = Infinity;
    const sources = [...this.batches.map((b) => ({ group: b.group, instances: b.instances, editorOnly: b.editorOnly, box: b.gpu?.model ? bounds(b.gpu.model) : undefined, geosets: b.gpu?.model?.geosets, gpu: b.gpu as ModelGpu | undefined })),
      ...extra.map((s) => ({ group: s.group, instances: [s.inst], editorOnly: s.inst.pick?.id === "sloc", box: undefined, geosets: undefined, gpu: undefined }))];
    for (const b of sources) {
      // By the toggles alone: what's left out otherwise (the shoreline) has nothing to pick. Nor have the start
      // locations in game view.
      if (this.hiddenGroups.has(b.group) || (b.editorOnly && !this.showEditorOnly)) continue;
      for (const inst of b.instances) {
        // A doodad's click helper picks its doodad, by the helper's own sphere.
        const target = inst.follows?.owner ?? inst, pick = target.pick;
        if (!pick || !inst.sphere) continue;
        const [cx, cy, cz, sr] = inst.sphere;
        const r = inst.follows ? undefined : radiusOf?.(inst);
        let t = Infinity;
        // A doodad or destructable is picked by its model (the World Editor, doodad-pick-we), when the ray is near it
        // at all (the model's box is inside its bounding sphere); its footprint's cylinder (below) picks it too, so
        // that a model of next to no triangles under the click (a rune's ring) can still be hit at its foot.
        const meshed = !inst.follows && !!b.box && (pick.kind === "w3d" || pick.kind === "w3b");
        if (meshed) {
          const ox = o[0] - cx, oy = o[1] - cy, oz = o[2] - cz;
          const p = ox * d[0] + oy * d[1] + oz * d[2], q = ox * ox + oy * oy + oz * oz - sr * sr;
          if (p * p - q >= 0) {
            // Where the model is drawn: an animated one (a swaying tree) by its vertices in the pose of the instance's
            // phase, in the box of those and the standing pose's; one its pose doesn't move by the model's own.
            const posed = typeof b.gpu?.posedMesh === "function" ? b.gpu.posedMesh(inst.phase ?? 0) : null;
            const box = posed?.box ? unionBox(b.box!, posed.box) : b.box!, geosets = posed?.geosets ?? b.geosets;
            if (rayBox(box, inst.world, o, d) < Infinity) t = geosets?.some((g) => g.lod === 0 && g.faces.length >= 3) ? rayMesh(geosets, inst.world, o, d) : rayBox(box, inst.world, o, d);
          }
        }
        if (r === undefined) {
          if (!meshed) {
            const ox = o[0] - cx, oy = o[1] - cy, oz = o[2] - cz;
            const p = ox * d[0] + oy * d[1] + oz * d[2], q = ox * ox + oy * oy + oz * oz - sr * sr;
            const disc = p * p - q;
            if (disc >= 0) t = -p - Math.sqrt(disc);
          }
        } else {
          const [px, py, pz] = pick.placed.position;
          const bottom = pz - 16, top = Math.max(pz + 32, cz + sr * 0.8);
          // Side of the cylinder (the xy circle), then its top cap.
          const ox = o[0] - px, oy = o[1] - py;
          const a = d[0] * d[0] + d[1] * d[1], bq = ox * d[0] + oy * d[1], c = ox * ox + oy * oy - r * r;
          const disc = bq * bq - a * c;
          if (a > 1e-9 && disc >= 0) {
            const t0 = (-bq - Math.sqrt(disc)) / a, t1 = (-bq + Math.sqrt(disc)) / a;
            for (const tt of [t0, t1]) {
              const z = o[2] + d[2] * tt;
              if (tt > 0 && z >= bottom && z <= top) { t = Math.min(t, tt); break; }
            }
          }
          if (Math.abs(d[2]) > 1e-9) {
            const tc = (top - o[2]) / d[2];
            const hx = o[0] + d[0] * tc - px, hy = o[1] + d[1] * tc - py;
            if (tc > 0 && hx * hx + hy * hy <= r * r) t = Math.min(t, tc);
          }
        }
        if (t > 0 && t < bestT) { bestT = t; best = target; }
      }
    }
    return best;
  }

  /** Where a ray meets the ground, or null if it misses the map. */
  pickGround(ray: { origin: Vec3; dir: Vec3 }): Vec3 | null {
    return pickGroundOn(this.terrain, ray, this.distance * 10);
  }

  /** Marks spots with rings that follow the ground; null or [] clears them. */
  setSelection(sel: Ring | Ring[] | null) {
    for (const m of this.selection) this.freeVao(m.vao);
    const rings = sel === null ? [] : Array.isArray(sel) ? sel : [sel];
    this.replay("selection", rings.length ? () => this.setSelection(rings) : null);
    this.selection = rings.map((r) => this.ring(r, rings.length > 50 ? 16 : 64));
  }

  /** A named set of rings (the light ranges), drawn until replaced; [] removes it. A ring with `z` stays at that
   *  height, the others follow the ground. */
  setRings(name: string, rings: readonly Ring[]) {
    this.replay(`rings ${name}`, rings.length ? () => this.setRings(name, rings) : null);
    this.ringSets.get(name)?.forEach((m) => this.freeVao(m.vao));
    if (rings.length) this.ringSets.set(name, rings.map((r) => this.ring(r, rings.length > 50 ? 24 : 64)));
    else this.ringSets.delete(name);
  }

  /** Canvas point (CSS pixels) of a world point, or null behind the camera. Inverse of ray(). */
  project(p: Vec3): [number, number] | null {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const eye = this.eye();
    const f = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
    const { right: r, up: u } = levelAxes(f);
    const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    if (z <= 0) return null;
    const t = Math.tan(this.fov / 2);
    const [rx, ry] = rollPoint((d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / z / (t * (w / h)), (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / z / t, this.roll, w / h, rollPivotY(this.canvas.clientHeight));
    const [nx, ny] = lensPoint(rx, ry, this.lens);
    return [((nx + 1) / 2) * w, ((1 - ny) / 2) * h];
  }

  /** The Regions layer's outlines (viewcmds.ts regionOutline: the dim band in the region's colour and the black line on
   *  the ground along each box's edges, drawn after the layer's fill, over the border too); null or none removes them. */
  setRegionOutlines(boxes: readonly RegionBox[] | null) {
    this.replay("regionOutlines", boxes?.length ? () => this.setRegionOutlines(boxes) : null);
    if (this.regionOutlines) this.freeVao(this.regionOutlines.vao);
    this.regionOutlines = null;
    if (!boxes?.length) return;
    const data: number[] = [];
    for (const b of boxes) {
      const tri = regionOutline(b);
      const c = b.color ?? { red: 255, green: 255, blue: 255 };
      for (let i = 0; i < tri.length; i += 4) {
        const s = tri[i + 2] / 255;
        data.push(tri[i], tri[i + 1], this.groundHeight(tri[i], tri[i + 1]) + 3, c.red * s, c.green * s, c.blue * s, tri[i + 3]);
      }
    }
    if (data.length) this.regionOutlines = this.colorMesh(data);
  }
  private regionOutlines: Mesh | null = null;

  /** The ground's shadows as the ground and what is part of it are drawn with them. */
  private groundShadow(standIns: boolean): GroundShadow {
    const shadowMap = this.showShadows ? this.shadowMap : null;
    const width = (this.terrain.width - 1) * 128, height = (this.terrain.height - 1) * 128, look = this.shadowLook;
    return {
      texture: shadowMap ?? this.noShadow,
      rect: [this.terrain.offsetX, this.terrain.offsetY, width, height],
      shift: [look.stampShift[0] / width, look.stampShift[1] / height],
      // The real shadows take the objects' shadow images' place (they stand in for them without a shadow map).
      dark: [shadowMap ? look.baked : 0, shadowMap && standIns ? look.stamp : 0],
    };
  }

  /** The brush outline (editing tools); null hides it. */
  setBrush(b: Ring | null) {
    this.replay("brush", b && (() => this.setBrush(b)));
    if (this.brush) this.freeVao(this.brush.vao);
    this.brush = b ? this.ring(b) : null;
  }

  /** Keeps `again` as what contextRestored makes again under `key`; null takes the entry out. */
  private replay(key: string, again: (() => void) | null) {
    if (again) this.replays.set(key, again); else this.replays.delete(key);
  }

  private ring(r: Ring, segments = 64): Mesh {
    const data: number[] = [];
    const [cr, cg, cb] = [r.rgb[0] / 255, r.rgb[1] / 255, r.rgb[2] / 255];
    if (r.outline) {
      for (const [x, y] of r.outline) data.push(x, y, (r.z ?? this.groundHeight(x, y)) + 4, cr, cg, cb, 1);
      const mesh = this.colorMesh(data);
      if (r.crisp) mesh.crisp = { points: r.outline.flatMap(([x, y]) => [x, y, (r.z ?? this.groundHeight(x, y)) + 4]), rgb: r.rgb, wide: r.wide };
      return mesh;
    }
    if (r.filled) {
      // A fan of triangles round the middle, at the ring's height (the ground's under the middle without one).
      const z = (r.z ?? this.groundHeight(r.x, r.y)) + 4;
      const rim = (i: number) => [r.x + Math.cos((i / segments) * Math.PI * 2) * r.r, r.y + Math.sin((i / segments) * Math.PI * 2) * r.r];
      for (let i = 0; i < segments; i++) {
        const [ax, ay] = rim(i), [bx, by] = rim(i + 1);
        data.push(r.x, r.y, z, cr, cg, cb, 0.5, ax, ay, z, cr, cg, cb, 0.5, bx, by, z, cr, cg, cb, 0.5);
      }
      return { ...this.colorMesh(data), filled: true };
    }
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      let dx = Math.cos(a), dy = Math.sin(a);
      // Square: the same directions pushed out to the square's edge.
      if (r.square) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx /= m; dy /= m; }
      const x = r.x + dx * r.r, y = r.y + dy * r.r;
      data.push(x, y, (r.z ?? this.groundHeight(x, y)) + 4, r.rgb[0] / 255, r.rgb[1] / 255, r.rgb[2] / 255, 1);
    }
    return this.colorMesh(data);
  }

  /** Placed objects play their Stand animation (see setAnimate). */
  private animate = true;
  private animStart = performance.now();
  /** A moment (ms into the animation) the placed objects are posed at instead of the running one, for pictures that
   *  must match (TerrainEditorHandle.holdAnimation); null: it runs. */
  heldAnimTime: number | null = null;
  /** Milliseconds into the placed objects' animation now. */
  /** The share of the foliage's WindStrength that sways it (TerrainEditorHandle.foliageWind). */
  windScale = 1;
  /** The wind that sways a batch's clumps now (DrawOptions.sway); none for a batch without WindStrength. */
  private swayOf(b: ObjectBatch): { time: number; strength: number } | undefined {
    return b.wind && this.windScale > 0 ? { time: this.animate ? this.animTime() / 1000 : 0, strength: b.wind * this.windScale } : undefined;
  }
  private animTime(): number { return this.heldAnimTime ?? performance.now() - this.animStart; }
  /** When the last frame with animated objects was drawn (they redraw about 30 times a second). */
  private lastAnimFrame = 0;

  /** Where a model's Stand animation is now, for what follows it (a light's pulsing ring): its clock and global
   *  sequence lengths. The start of the sequence while objects stand still. */
  standMoment(gpu: ModelGpu): { clock: Clock; globalSeqs: number[] } {
    const base = standClock(gpu.model, gpu.props), t = this.animate ? this.animTime() : 0;
    const clock: Clock = { ...base, frame: base.seqStart + (t % Math.max(1, base.seqEnd - base.seqStart)), time: t };
    return { clock, globalSeqs: gpu.model.globalSequences };
  }

  /** Placed objects play their Stand animation in a loop, or stand still at its start. */
  setAnimate(on: boolean) {
    this.animate = on;
    if (!on) for (const gpu of new Set(this.batches.map((b) => b.gpu))) gpu.pose(standClock(gpu.model, gpu.props, gpu.variant));
  }

  /** Poses the placed models at the current moment of their Stand animation (one pose per
   *  model and start moment its instances name, animvariety), and the classic models whose effects stand in. Only models
   *  with an instance in view (`inView`) are posed, and those whose particles follow their pose
   *  (near objects have particles in view) or that a placement preview shows: the others are posed
   *  when they come into view, before they're drawn. */
  private poseAnimated(inView: ReadonlySet<ObjectBatch>) {
    const t = this.animTime();
    const at =(c: Clock, phase = 0): Clock => {
      const span = Math.max(1, c.seqEnd - c.seqStart), moment = t + phase * span;
      return { ...c, frame: c.seqStart + (moment % span), time: moment };
    };
    const previewed = new Set([this.ghost, ...this.ghosts].map((g) => g?.gpu));
    const shown = this.batches.filter((b) => this.groupShown(b.group) && (inView.has(b) || b.effects || previewed.has(b.gpu)));
    const named = phasesNamed(shown);
    const posed = new Set<ModelGpu>();
    for (const b of shown) {
      if (!posed.has(b.gpu) && b.gpu.model.sequences.length) {
        posed.add(b.gpu);
        const stand = standClock(b.gpu.model, b.gpu.props, b.gpu.variant), mask = named.get(b.gpu) ?? 1;
        const top = 32 - Math.clz32(mask);
        b.gpu.posePhases(Array.from({ length: top }, (_, k) => (k === 0 || mask & (1 << k) ? at(stand, b.gpu.phase + k / PHASES) : null)));
      }
      const fx = b.effects;
      if (fx?.classic) {
        fx.clock = at(standClock(fx.model, b.gpu.props, b.gpu.variant), b.gpu.phase);
        fx.nodeWorld = poseNodes(fx.model, fx.clock);
      }
    }
  }

  /** Whether the view changes by itself (animation, particles, water): then it's redrawn. */
  get animating(): boolean {
    if (this.showWater && this.water.count && this.waterLook.frames.length > 1 && this.waterFrame() !== this.waterFrameShown) return true;
    // HD's waves drift whether or not the tileset's classic water has frames (Outland's has one): 15 pictures a second.
    if (this.showWater && this.water.count && this.tone === 2 && this.waterWave && performance.now() - this.waterWaveShown > 66) return true;
    if (this.animate && performance.now() - this.lastAnimFrame > ANIM_FRAME_MS
      && this.batches.some((b) => (b.wind && this.windScale > 0 && b.fixed && this.groupShown(b.group)) || b.instances.length && b.gpu.model.sequences.length && this.groupShown(b.group))) return true;
    // Particles move on by the time since their last step (steady emission, exact flight: lib/model/particles), so 30
    // steps a second look as 60 do: they redraw at the animation's rate too.
    if (performance.now() - this.lastFrameAt <= ANIM_FRAME_MS) return false;
    if (this.showWeather && this.weather.length) return true;
    return this.showEffects && this.batches.some((b) => b.instances.length && b.effects && this.groupShown(b.group));
  }
  /** When the last frame was drawn (performance.now). */
  private lastFrameAt = -Infinity;

  /** Weather to draw from now on. */
  /** Weather to draw from now on. `popcorn`: the effects of the weather's HD model, run instead of the row's particles
   *  (none, or empty: the row's particles). The textures of the weather it replaces are deleted. */
  setWeather(list: { effect: WeatherEffect; box: WeatherBox | null; popcorn?: readonly PopcornEffect[] | null }[]) {
    for (const old of this.weather) {
      if (old.texture) this.gl.deleteTexture(old.texture);
      for (const tex of old.pictures.values()) if (tex) this.gl.deleteTexture(tex);
    }
    this.weather = list.map(({ effect, box, popcorn }) => {
      const run = popcorn?.length ? new PopcornWeather(popcorn, effect.height) : null;
      if (run) run.scene = this.popcornScene;
      return { effect, box, particles: new ParticleInstance(effect.model, Math.random, MOST_PARTICLES), texture: null, popcorn: run, pictures: new Map() };
    });
    return this.weather;
  }

  /** The texture of a weather's particles. A weather no longer shown (setWeather replaced it) is left alone. */
  setWeatherTexture(w: TerrainRenderer["weather"][number], img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    this.weatherImages.set(w, img);
    if (w.texture) this.gl.deleteTexture(w.texture);
    w.texture = createTexture(this.gl, img, { repeat: [false, false] });
  }

  /** A picture of a weather's PopcornFX effects by its game path (effectTextures). As setWeatherTexture. */
  setWeatherPicture(w: TerrainRenderer["weather"][number], name: string, img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    const pictures = this.weatherPictures.get(w) ?? new Map<string, DecodedImage>();
    pictures.set(name, img);
    this.weatherPictures.set(w, pictures);
    const old = w.pictures.get(name);
    if (old) this.gl.deleteTexture(old);
    w.pictures.set(name, createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** Steps and draws the particles of placed objects near the view. */
  /** `afterWater`: the second pass, after the water: only the groups `particlesAfterWater` names, stepped by the first
   *  pass's time step; the first pass draws the others and the weather. */
  private drawParticles(viewProj: Mat4, eye: Vec3, fog: Fog | null, afterWater = false) {
    let dt = this.particleDt;
    if (!afterWater) {
      const now = performance.now();
      dt = this.lastParticleTime < 0 ? 0 : Math.min(0.1, (now - this.lastParticleTime) / 1000);
      this.lastParticleTime = now;
      this.particleDt = dt;
    }
    // Far objects aren't simulated (they keep their particles until the view comes back).
    const reach = this.distance * 2.5 + 1024;
    const items: Parameters<ParticleRenderer["draw"]>[2] = [];
    const sprites: SpriteItem[] = [];
    if (!afterWater) this.popcornDrawn = { instances: 0, quads: 0 };
    const popcorn: { b: ObjectBatch; inst: ObjectInstance; away: number }[] = [];
    for (const b of this.showEffects ? this.batches : []) {
      const fx = b.effects;
      if (!fx || !this.groupShown(b.group) || particlesAfterWater(b.group) !== afterWater) continue;
      for (const inst of b.instances) {
        const away = Math.hypot(inst.world[12] - this.target[0], inst.world[13] - this.target[1]);
        if (away > reach) continue;
        if (fx.popcorn) {
          popcorn.push({ b, inst, away });
          if (!fx.model.particleEmitters2.length && !fx.model.ribbons.length) continue;
        }
        let p = this.particleStates.get(inst);
        if (!p) this.particleStates.set(inst, (p = placedParticles(fx.model, this.particleDetail)));
        else p.density = particleDensity(this.particleDetail);
        // A model's own emitters follow its current pose; a classic stand-in has its own.
        p.step(dt, fx.classic ? fx.clock : b.gpu.poseClock, fx.classic ? fx.nodeWorld : b.gpu.nodeWorld, inst.world);
        items.push({ particles: p, textures: fx.textures, world: inst.world });
      }
    }
    // PopcornFX effects run their own scripts for every particle: the nearest to what the camera looks at get to,
    // the others wait as they are (seen from far enough for more to be in reach, they are a few pixels each).
    if (popcorn.length > MOST_POPCORN) popcorn.sort((x, y) => x.away - y.away).length = MOST_POPCORN;
    for (const { b, inst } of popcorn) {
      const fx = b.effects!, source = fx.popcorn!;
      let pop = this.popcornStates.get(inst);
      if (!pop || pop.model !== fx.model) {
        this.popcornStates.set(inst, (pop = new PopcornInstance(fx.model, source.effects)));
        pop.scene = this.popcornScene;
      }
      pop.step(dt, b.gpu.poseClock, b.gpu.nodeWorld, inst.world, eye);
      const batches = pop.quads(eye);
      if (batches.length) sprites.push({ batches, textures: source.textures, linear: this.tone === 2 });
      this.popcornDrawn.instances++;
      for (const q of batches) this.popcornDrawn.quads += q.quads.length / 54;
    }
    if (!afterWater) this.weatherDrawn = { running: 0, particles: 0, quads: 0, pictures: {} };
    if (this.showWeather && !afterWater) for (const w of this.weather) {
      if (w.popcorn) {
        // HD: the model's effects around what the camera looks at, a region's while that is inside it (popcorn/weather.ts).
        const [x, y] = this.target;
        w.popcorn.step(dt, w.box, x, y, this.groundHeight(x, y), eye);
        const batches = w.popcorn.quads(eye);
        if (batches.length) sprites.push({ batches, textures: w.pictures });
        if (w.popcorn.running) this.weatherDrawn.running++;
        this.weatherDrawn.particles += w.popcorn.count;
        for (const q of batches) {
          this.weatherDrawn.quads += q.quads.length / 54;
          this.weatherDrawn.pictures[q.texture] = (this.weatherDrawn.pictures[q.texture] ?? 0) + q.quads.length / 54;
        }
        continue;
      }
      const box = w.box ?? viewBox(this.target[0], this.target[1]);
      const world = placeWeather(w.effect, box, w.box ? this.groundHeight((box.left + box.right) / 2, (box.bottom + box.top) / 2) : this.target[2]);
      w.particles.step(dt, WEATHER_CLOCK, WEATHER_NODES, world);
      items.push({ particles: w.particles, textures: [w.texture], world, fogged: w.effect.fogged });
    }
    if (!items.length && !sprites.length) return;
    this.particleRenderer ??= new ParticleRenderer(this.gl);
    this.particleRenderer.draw(viewProj, eye, items, fog, sprites);
  }

  /** CPU time of the frames drawn (ms, by performance.now): all of render, posing the placed models
   *  in it, the particles, and HD water's depth picture of the models in it (drawWaterDepth). For measuring (see
   *  TerrainEditorHandle.frameCost). */
  readonly frameCost = { frames: 0, frameMs: 0, poseMs: 0, particleMs: 0, waterMs: 0, uploadMs: 0, listMs: 0, uploads: 0, drawMs: 0 };

  render() {
    const started = performance.now();
    this.lastFrameAt = started;
    try {
      this.drawFrame();
    } finally {
      this.frameCost.frames++;
      this.frameCost.frameMs += performance.now() - started;
    }
  }

  private drawFrame() {
    const gl = this.gl;
    // The border's shade follows the graphics mode (set after the renderer was made).
    if (this.border && this.borderSpread !== BORDER_SPREAD[this.tone === 2 ? "hd" : "sd"]) this.refreshBorder();
    const [w, h] = fitCanvas(this.canvas, devicePixelRatio);
    const { near, far } = viewDepthRange(this.distance, this.farZ, this.nearZ);
    const level = mat4.mul(
      mat4.perspective(this.fov, w / Math.max(1, h), near, far),
      mat4.lookAt(this.eye(), this.target, [0, 0, 1]),
    );
    // A camera's roll turns the finished picture about the camera target's point (rollPoint).
    const rolled = this.roll ? mat4.mul(rollMatrix(this.roll, w / Math.max(1, h), rollPivotY(this.canvas.clientHeight)), level) : level;
    const viewProj = this.lens ? mat4.mul(lensMatrix(this.lens), rolled) : rolled;
    const terrainLight = this.drawnLight(this.terrainLight), unitLight = this.drawnLight(this.unitLight);
    const terrainModelLight = this.modelLight(this.terrainLight), unitModelLight = this.modelLight(this.unitLight);

    // Placed objects in view, and (HD's real shadows) those that cast into it, posed before anything is drawn: the
    // sun's shadow map is drawn first. Cliffs aren't culled: the ground they follow moves them up in the shader.
    const planes = frustumPlanes(viewProj);
    const gathered: [ObjectBatch, InstanceRuns, boolean?][] = [];
    // HD water reads a depth picture of the models in view that stand in it (drawWaterDepth), found on the way.
    const wetWanted = this.tone === 2 && this.showWater && this.water.count > 0;
    const wet = new Map<ObjectBatch, ObjectInstance[]>();
    this.fixedDrawn.batches = this.fixedDrawn.instances = 0;
    for (const b of this.batches) {
      if (b.fixed) {
        // The ground's foliage: culled by chunk, from a buffer filled once; it neither casts nor shows through water.
        if (!this.batchShown(b)) continue;
        const list = this.gatherFixed(b, b.fixed, planes);
        if (!list.runs.length) continue;
        gathered.push([b, list]);
        this.fixedDrawn.batches++;
        for (const r of list.runs) this.fixedDrawn.instances += r.count;
        continue;
      }
      if (!this.batchShown(b) || !b.instances.length) continue;
      const found: ObjectInstance[] | undefined = wetWanted && inWaterDepth(b) ? [] : undefined;
      // Info Display's tint: the camp units of a units batch are gathered apart and drawn flat (campTint).
      const camp = this.campTint && b.group === "units" ? b.instances.filter((i) => isCampUnit(i.pick?.placed)) : [];
      if (camp.length) {
        const rest = b.instances.filter((i) => !camp.includes(i));
        const own = this.gatherInstances(b, planes, this.instanceBuffers, { from: rest, wet: found });
        if (own.runs.length) gathered.push([b, own]);
        const tinted = this.gatherInstances(b, planes, this.campBuffers, { from: camp, wet: found });
        if (tinted.runs.length) gathered.push([b, tinted, true]);
        if (found?.length) wet.set(b, found);
        continue;
      }
      const list = this.gatherInstances(b, b.followGround ? null : planes, this.instanceBuffers, { wet: found });
      if (list.runs.length) gathered.push([b, list]);
      if (found?.length) wet.set(b, found);
    }
    // Shadows fall from the units' sun (map 03's footmen's to the north-east, as its unit light, not to the east as its
    // terrain light: we-drive), the ground's where the map has no unit light.
    const sunFit = this.sunFit(w, h, unitLight ?? terrainLight);
    const casting: [ObjectBatch, InstanceRuns][] = [];
    if (sunFit) {
      const sunPlanes = frustumPlanes(sunFit.viewProj);
      for (const b of this.batches) {
        if (b.fixed) {
          // The ground's foliage casts too, culled by chunk as it is drawn.
          if (!this.batchShown(b) || b.tint) continue;
          const own = this.gatherFixed(b, b.fixed, sunPlanes);
          if (own.runs.length) casting.push([b, own]);
          continue;
        }
        if (!this.casts(b)) continue;
        const list = this.gatherInstances(b, b.followGround ? null : sunPlanes, this.sunInstanceBuffers);
        if (list.runs.length) casting.push([b, list]);
      }
    }
    if (this.animate) {
      const started = performance.now(), up = poseCost.uploadMs, list = poseCost.listMs, uploads = poseCost.uploads;
      // Only what's in view moves: a model that only casts into it keeps the pose it was last seen in (a model never
      // posed yet is, so its shadow isn't missing), which saves half a millisecond on GoldRush's trees.
      this.poseAnimated(new Set([...gathered.map(([b]) => b), ...casting.filter(([b]) => b.gpu.fullPoses === 0).map(([b]) => b)]));
      // Every model's new bones in one upload.
      flushBones(gl);
      this.lastAnimFrame = performance.now();
      this.frameCost.poseMs += this.lastAnimFrame - started;
      this.frameCost.uploadMs += poseCost.uploadMs - up;
      this.frameCost.listMs += poseCost.listMs - list;
      this.frameCost.uploads += poseCost.uploads - uploads;
    }
    const sun = sunFit ? this.drawSunMap(sunFit, casting) : null;
    this.sunShadowState.drawn = !!sun;
    this.sunShadowState.texel = sun ? sun.texel : 0;
    this.sunShadowState.casters = sun ? casting.reduce((n, [, l]) => n + l.runs.reduce((k, r) => k + r.count, 0), 0) : 0;
    const noSun = noSunTexture(gl);
    const waterStarted = performance.now();
    const seen = this.drawWaterDepth(viewProj, wet, w, h);
    // The mirror's depth scale: every point up to twice the fade's top kept, near and far (mirrorViewProj).
    const mirrorK = near / HD_MIRROR_FADE[1];
    const mirror = this.drawWaterMirror(viewProj, wet, w, h, mirrorK, { sun, unit: unitModelLight, terrain: terrainModelLight });
    this.frameCost.waterMs += performance.now() - waterStarted;
    // The classic view's objects' shadows (images and textures): in SD, and in HD only in place of real shadows that
    // couldn't be drawn (a GPU without the shadow map). HD without the map's lighting has none at all, as the editor.
    // A light without a sun casts nothing (hasSun), stand-ins neither.
    const standIns = this.tone !== 2 || (!sun && !!terrainLight && hasSun(unitLight ?? terrainLight));

    gl.viewport(0, 0, w, h);
    // Past the end of the fog there's nothing to see, so the background is the fog too. The fog counts from
    // the eye as in the game, also from further out than the game's camera: zoomed out, a near fog covers
    // everything, as it does there (the view's Fog box turns it off).
    const fog = this.showFog && this.fog ? this.fog : null;
    // With the terrain as a wireframe or hidden, the World Editor shows black behind it, and past the map's edge too
    // (we-drive, map 03 and HillsbradCreek, 2026-11-12: 0, 0, 0 there; Studio's was 28, 31, 36).
    const textured = this.groundLook === "textured";
    const back = textured && fog ? fog.color : [0, 0, 0];
    gl.clearColor(back[0], back[1], back[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);

    // The sky: behind everything, around the camera, as far as the view reaches, unlit and lowered by SKY_DROP.
    if (this.sky && this.showSky) {
      const s = (far * 0.7) / Math.max(1, this.sky.radius), [x, y, z] = this.eye();
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      this.sky.gpu.draw(viewProj, new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z - SKY_DROP * far * 0.7, 1]), { onTop: true, unshaded: true, pass: "all", fog: fog?.overSky ? fog : null });
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    }

    // Ground: lowest texture first, the others blend over it.
    gl.useProgram(this.groundProg);
    setFog(gl, (name) => gl.getUniformLocation(this.groundProg, name), fog);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.groundProg, "uViewProj"), false, viewProj);
    const groundSun = terrainLight ?? GROUND_DEFAULT;
    setSunShadow(gl, (name) => gl.getUniformLocation(this.groundProg, name), sun, noSun);
    setTone(gl, (name) => gl.getUniformLocation(this.groundProg, name), this.tone, groundSun);
    setGroundLight(gl, (name) => gl.getUniformLocation(this.groundProg, name), this.tone, groundSun);
    gl.uniform3fv(gl.getUniformLocation(this.groundProg, "uLightDir"), groundSun.dir);
    gl.uniform3fv(gl.getUniformLocation(this.groundProg, "uDiffuse"), groundSun.diffuse);
    gl.uniform3fv(gl.getUniformLocation(this.groundProg, "uAmbient"), groundSun.ambient);
    gl.uniform1i(gl.getUniformLocation(this.groundProg, "uTex"), 0);
    const shadowMap = this.showShadows ? this.shadowMap : null;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, shadowMap ?? this.noShadow);
    gl.uniform1i(gl.getUniformLocation(this.groundProg, "uShadow"), 1);
    const under = this.groundShadow(standIns);
    gl.uniform4f(gl.getUniformLocation(this.groundProg, "uShadowRect"), ...under.rect);
    gl.uniform2f(gl.getUniformLocation(this.groundProg, "uStampShift"), ...under.shift);
    gl.uniform2f(gl.getUniformLocation(this.groundProg, "uShadowDark"), ...under.dark);
    // SD's border shade goes with the ground (GROUND_FS); HD's over the picture after it (drawHdBorder).
    const borderInGround = this.borderInGround(textured);
    gl.uniform1f(gl.getUniformLocation(this.groundProg, "uBorderOn"), borderInGround ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, borderInGround && this.border ? this.border.tex : this.noShadow);
    gl.uniform1i(gl.getUniformLocation(this.groundProg, "uBorder"), 2);
    if (borderInGround) {
      const rect = this.borderRect(), reach = borderReach(this.terrain, this.borderSpread), stretch = borderStretch(this.terrain, this.borderSpread);
      gl.uniform4f(gl.getUniformLocation(this.groundProg, "uBorderRect"), rect[0], rect[1], rect[2], rect[3]);
      gl.uniform2f(gl.getUniformLocation(this.groundProg, "uBorderReach"), reach[0], reach[1]);
      gl.uniform4f(gl.getUniformLocation(this.groundProg, "uBorderStretch"), stretch[0], stretch[1], stretch[2], stretch[3]);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.ground);
    for (const r of textured ? this.ranges : []) {
      const t = this.textures[r.texture];
      gl.bindTexture(gl.TEXTURE_2D, t?.tex ?? this.placeholder);
      gl.uniform1f(gl.getUniformLocation(this.groundProg, "uExtended"), t?.extended ? 1 : 0);
      gl.drawElements(gl.TRIANGLES, r.count, gl.UNSIGNED_INT, r.offset * 4);
    }

    // What lies on the ground goes with it when the terrain is hidden.
    const onGround = this.groundLook !== "hidden";
    // The border's dark first: the View layers and the tools' marks go over it, as the World Editor's naval view
    // lies over the map's edge. They lie under the water, which is drawn later (but not Regions and Pathing - Ground
    // alone: `linear`, drawn after the water, as the editor's lie over it at any depth).
    for (const layer of onGround ? [textured && this.showBorder ? this.border : null, this.viewLayer?.linear ? null : this.viewLayer, this.overlay] : []) {
      if (!layer || !this.overlayProg) continue;
      if (layer === this.border && this.tone === 2) { this.drawHdBorder(viewProj, fog); continue; }
      if (layer === this.border && borderInGround) continue;
      const t = this.terrain;
      gl.useProgram(this.overlayProg);
      // The border is part of the map, and fades with it. What a tool shows has to stay readable.
      setFog(gl, (name) => gl.getUniformLocation(this.overlayProg as WebGLProgram, name), layer === this.border ? fog : null);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.overlayProg, "uViewProj"), false, viewProj);
      // The border's texels sit on the pathing cells' corners or middles (borderRect), the layers' on the cells.
      const rect = layer === this.border ? this.borderRect() : [t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128];
      gl.uniform4f(gl.getUniformLocation(this.overlayProg, "uRect"), rect[0], rect[1], rect[2], rect[3]);
      const reach = layer === this.border ? borderReach(t, this.borderSpread) : [0, 0];
      gl.uniform2f(gl.getUniformLocation(this.overlayProg, "uReach"), reach[0], reach[1]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.tex);
      gl.uniform1i(gl.getUniformLocation(this.overlayProg, "uTex"), 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(layer.vao);
      gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      if (layer === this.viewLayer && this.viewLayer.under) this.drawLinearLayer(viewProj, this.viewLayer.under);
    }
    // A layer drawn after the water whose `under` part still lies under it.
    if (onGround && this.viewLayer?.linear && this.viewLayer.under) this.drawLinearLayer(viewProj, this.viewLayer.under);

    if (this.gridStep > 0 && onGround) this.drawGrid(viewProj);

    // Building ground marks, on the ground under the objects.
    if (this.splats.length && !this.hiddenGroups.has("units") && textured) {
      gl.useProgram(this.splatProg);
      setFog(gl, (name) => gl.getUniformLocation(this.splatProg, name), fog);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.splatProg, "uViewProj"), false, viewProj);
      gl.uniform1i(gl.getUniformLocation(this.splatProg, "uTex"), 0);
      setTone(gl, (name) => gl.getUniformLocation(this.splatProg, name), this.tone);
      setSunShadow(gl, (name) => gl.getUniformLocation(this.splatProg, name), sun, noSun);
      const lit = this.flatLight(terrainLight), shade = this.flatLight(terrainLight, 0);
      gl.uniform3f(gl.getUniformLocation(this.splatProg, "uLight"), lit[0], lit[1], lit[2]);
      gl.uniform3f(gl.getUniformLocation(this.splatProg, "uShadeLight"), shade[0], shade[1], shade[2]);
      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      for (const s of this.splats) {
        const tex = this.splatTextures.get(s.texture.toLowerCase());
        if (!tex) continue;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform4fv(gl.getUniformLocation(this.splatProg, "uColor"), s.color);
        gl.blendFunc(gl.SRC_ALPHA, s.blend === 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(s.vao);
        gl.drawArrays(gl.TRIANGLES, 0, s.count);
      }
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    // The units' shadows: the ground under them darkened by the texture's alpha. Not with the real shadows (HD), whose
    // stand-ins they are.
    const unitShadowsOn = this.showShadows && standIns && !this.hiddenGroups.has("units");
    if (unitShadowsOn) this.drawUnitShadows(false, viewProj, fog, noSun);

    // Placed objects (gathered and posed above): every opaque layer, then every blended one; each model once per layer
    // for all its instances in view. Past the playable map they're shaded as the ground there, by the same texture.
    const edge = this.edgeShade(textured);
    const edges = new Map<EdgeShade["mode"], EdgeShade>();
    const drawStarted = performance.now();
    for (const pass of ["opaque", "blended"] as const) {
      for (const [b, list, flat] of gathered) {
        const unitSlot = lightSlotOf(b.group) === "unit";
        const light = (b.followGround || b.group === "cliffs" ? (unitSlot ? unitLight : terrainLight) : unitSlot ? unitModelLight : terrainModelLight) ?? undefined;
        // A see-through batch is blended whole, after everything opaque (which then shows through it).
        if (b.tint && pass === "opaque") continue;
        const mode = edgeMode(b, this.tone);
        const shade = edge && (edges.get(mode) ?? edges.set(mode, { ...edge, mode }).get(mode));
        // What is part of the ground (cliffs, special doodads) is lit and shadowed as the ground, a cliff's foot too.
        b.gpu.drawInstances(viewProj, list, { pass: b.tint ? "all" : pass, heightMap: b.followGround ? this.heightMap : undefined, light, fog, tint: b.tint, paint: flat ? campPaint(b.paint) : b.paint, tone: this.tone, sun, edge: shade, alphaMip: b.alphaMip, sway: this.swayOf(b),
          groundShadow: b.followGround && textured ? under : null, cliffFoot: b.group === "cliffs" ? CLIFF_FOOT[this.tone === 2 ? "hd" : "classic"] : 0 });
      }
    }
    this.frameCost.drawMs += performance.now() - drawStarted;
    if (this.showEffects || this.showWeather) {
      const started = performance.now();
      this.drawParticles(viewProj, this.eye(), fog);
      this.frameCost.particleMs += performance.now() - started;
    }
    else this.lastParticleTime = -1;
    // Placement preview: see-through, red where the object doesn't fit.
    for (const g of this.ghost ? [this.ghost, ...this.ghosts] : this.ghosts) {
      g.gpu.draw(viewProj, g.world, { team: g.team, pass: "all", tint: [1, 1, 1, 0.75], mix: g.ok ? undefined : [1, 0.1, 0.1, 0.65], onTop: true });
    }
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.colorProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.colorProg, "uViewProj"), false, viewProj);
    gl.uniform1f(gl.getUniformLocation(this.colorProg, "uPointSize"), 5000);
    if (this.groundLook === "wireframe") {
      this.terrainWire ??= this.buildTerrainWire();
      gl.bindVertexArray(this.terrainWire.vao);
      gl.drawArrays(gl.LINES, 0, this.terrainWire.count);
    }
    gl.disable(gl.BLEND);
    for (const [name, m] of this.markers) {
      // "starts": start locations without their model, shown and hidden with the units, and left out in game view.
      if (this.hiddenGroups.has(name) || (name === "starts" && (this.hiddenGroups.has("units") || !this.showEditorOnly))) continue;
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.POINTS, 0, m.count);
    }
    // Solid marks (camera objects): both sides of each opaque face, the faces turned to the eye of a see-through set
    // (the editor's camera model, whose material isn't two-sided); not in a picture taken by showEverything.
    if (this.shapes.size && !this.held) {
      // Lit as shapeLight says. With Lighting off the editor's camera model keeps its own colour on every face, as the
      // ground does (GROUND_DEFAULT; we-drive 2026-12-03, HD). In HD a see-through set of one colour blends before the
      // picture's curve (drawLinearShapes), else over the finished picture.
      const light = shapeLight(this.tone, this.unitLight);
      gl.useProgram(this.shapeProg);
      const where = (name: string) => gl.getUniformLocation(this.shapeProg, name);
      gl.uniformMatrix4fv(where("uViewProj"), false, viewProj);
      setTone(gl, where, this.tone, light);
      setFog(gl, where, fog);
      gl.uniform3fv(where("uLightDir"), light.dir);
      gl.uniform3fv(where("uDiffuse"), light.diffuse);
      gl.uniform3fv(where("uAmbient"), light.ambient);
      gl.uniform1f(where("uShapePass"), 0);
      gl.disable(gl.CULL_FACE);
      const linear: Mesh[] = [];
      for (const m of this.shapes.values()) {
        if (m.seeThrough && m.tint && this.tone === 2) { linear.push(m); continue; }
        if (m.seeThrough) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.CULL_FACE); }
        gl.bindVertexArray(m.vao);
        gl.drawArrays(gl.TRIANGLES, 0, m.count);
        if (m.seeThrough) { gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.CULL_FACE); }
      }
      if (linear.length) this.drawLinearShapes(linear, where, fog);
      gl.enable(gl.CULL_FACE);
      gl.useProgram(this.colorProg);
    }
    if (this.showWater && this.water.count) {
      const look = this.waterLook, frame = this.waterFrame(), groundShadow = this.groundShadow(standIns);
      this.waterFrameShown = frame;
      this.waterWaveShown = performance.now();
      gl.useProgram(this.waterProg);
      setSunShadow(gl, (name) => gl.getUniformLocation(this.waterProg, name), sun, noSun);
      setFog(gl, (name) => gl.getUniformLocation(this.waterProg, name), fog);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.waterProg, "uViewProj"), false, viewProj);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uTex"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, groundShadow.texture);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uShadow"), 1);
      gl.uniform4f(gl.getUniformLocation(this.waterProg, "uShadowRect"), ...groundShadow.rect);
      gl.uniform2f(gl.getUniformLocation(this.waterProg, "uStampShift"), ...groundShadow.shift);
      gl.uniform2f(gl.getUniformLocation(this.waterProg, "uShadowDark"), ...groundShadow.dark);
      gl.activeTexture(gl.TEXTURE0);
      const ramp = waterRamp(look, this.waterTint);
      for (const [name, v] of [["uShallowMin", ramp.shallowMin], ["uShallowMax", ramp.shallowMax], ["uDeepMin", ramp.deepMin], ["uDeepMax", ramp.deepMax]] as const) {
        gl.uniform4fv(gl.getUniformLocation(this.waterProg, name), v);
      }
      setTone(gl, (name) => gl.getUniformLocation(this.waterProg, name), this.tone);
      gl.uniform3fv(gl.getUniformLocation(this.waterProg, "uHdWater"), hdWaterColor(this.terrain.tileset, this.waterTint));
      gl.uniform3fv(gl.getUniformLocation(this.waterProg, "uHdShallow"), hdWaterShallow(this.terrain.tileset, this.waterTint));
      const [reflect, dim] = hdReflectScale(this.hdWater);
      gl.uniform2f(gl.getUniformLocation(this.waterProg, "uReflect"), reflect * hdTintReflect(this.waterTint), dim);
      const flatSky = hdSkyFlat(this.terrain.tileset);
      gl.uniform4fv(gl.getUniformLocation(this.waterProg, "uSkyFlat"), flatSky ? [...flatSky.sky, flatSky.waves] : [0, 0, 0, 0]);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uDepthExtra"), hdDepthExtra(this.terrain.tileset));
      // The waves' normal map, drifted to where it is now (a texture is always bound to the sampler).
      const wave = this.waterWave;
      gl.activeTexture(gl.TEXTURE0 + WATER_WAVE_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, wave?.tex ?? this.waterWhite);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uWave"), WATER_WAVE_UNIT);
      gl.uniform2fv(gl.getUniformLocation(this.waterProg, "uWaveSize"), HD_WAVES.map((l) => l.size));
      gl.uniform4fv(gl.getUniformLocation(this.waterProg, "uWaveShift"), hdWaveShift(performance.now() / 1000));
      gl.uniform2fv(gl.getUniformLocation(this.waterProg, "uWaveMean"), wave?.mean ?? [0, 0]);
      gl.uniform3fv(gl.getUniformLocation(this.waterProg, "uWaveLight"), wave ? hdWaveLight(this.hdWater) : [0, 0, 0]);
      gl.activeTexture(gl.TEXTURE0 + WATER_CUBE_UNIT);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.waterCube ?? this.waterCubeBlank);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uSkyCube"), WATER_CUBE_UNIT);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uCubeOn"), this.waterCube ? 1 : 0);
      // HD water blends over the picture so far itself, in linear light (hdwater.ts): a copy of it before the water.
      const hd = this.tone === 2;
      gl.activeTexture(gl.TEXTURE0 + WATER_BED_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, hd ? this.copyScene() : this.waterWhite);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uBed"), WATER_BED_UNIT);
      // The border's black water goes with the border's shade (the Boundary switch, and the textured ground it lies on).
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uEdgeDark"), this.showBorder && textured ? 1 : 0);
      gl.uniform4fv(gl.getUniformLocation(this.waterProg, "uPlayRect"), this.playRect);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uLight"), look.lit ? waterLight(this.unitLight ?? this.terrainLight) : 1);
      // The models' depth picture (a texture of its own is always bound to the sampler, as for the shadow map).
      const eye = this.eye(), forward = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
      gl.activeTexture(gl.TEXTURE0 + WATER_DEPTH_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, seen ?? this.waterWhite);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uScene"), WATER_DEPTH_UNIT);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uSceneOn"), seen ? 1 : 0);
      gl.uniform2f(gl.getUniformLocation(this.waterProg, "uViewSize"), w, h);
      gl.uniform3f(gl.getUniformLocation(this.waterProg, "uEye"), eye[0], eye[1], eye[2]);
      gl.uniform3f(gl.getUniformLocation(this.waterProg, "uForward"), forward[0], forward[1], forward[2]);
      gl.uniform2f(gl.getUniformLocation(this.waterProg, "uNearFar"), near, far);
      // The mirror of the models standing in the water (drawWaterMirror; textures of their own bound when there's none).
      gl.activeTexture(gl.TEXTURE0 + WATER_MIRROR_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, mirror?.color ?? this.waterWhite);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uMirror"), WATER_MIRROR_UNIT);
      gl.activeTexture(gl.TEXTURE0 + WATER_MIRROR_DEPTH_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, mirror?.depth ?? this.waterWhite);
      gl.uniform1i(gl.getUniformLocation(this.waterProg, "uMirrorDepth"), WATER_MIRROR_DEPTH_UNIT);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uMirrorOn"), mirror ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.waterProg, "uMirrorK"), mirrorK);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, look.frames[frame] ?? look.frames.find((f) => f) ?? this.waterWhite);
      if (hd) gl.disable(gl.BLEND);
      else gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(this.water.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.water.count);
      gl.depthMask(true);
      gl.enable(gl.BLEND);
      // The rings below use the colour program (its view matrix is still set).
      gl.useProgram(this.colorProg);
    }
    // The units' shadows that lie on the water's surface, over the water just drawn.
    if (unitShadowsOn) this.drawUnitShadows(true, viewProj, fog, noSun);
    // The shoreline's waves over the water (particlesAfterWater).
    if (this.showEffects) {
      const started = performance.now(), culled = gl.isEnabled(gl.CULL_FACE);
      this.drawParticles(viewProj, this.eye(), fog, true);
      this.frameCost.particleMs += performance.now() - started;
      // What follows is drawn in the state the water left (the particles' renderer turns culling back on).
      if (!culled) gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.colorProg);
    }
    // Regions and Pathing - Ground over the playable map: after the water, blended in linear light (setViewLayer's `linear`).
    if (onGround && this.viewLayer?.linear) this.drawLinearLayer(viewProj);
    // The View layers' part over the border, over the water too (setViewLayer's `top`).
    if (onGround && this.viewLayer?.top && this.overlayProg) {
      const layer = this.viewLayer, t = this.terrain, prog = this.overlayProg;
      gl.useProgram(prog);
      setFog(gl, (name) => gl.getUniformLocation(prog, name), null);
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, "uViewProj"), false, viewProj);
      gl.uniform4f(gl.getUniformLocation(prog, "uRect"), t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.top!);
      gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(layer.vao);
      gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      gl.useProgram(this.colorProg);
    }
    // Rings stay visible through trees and water.
    gl.disable(gl.DEPTH_TEST);
    if (onGround && this.regionOutlines && !this.held) {
      gl.useProgram(this.colorProg);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.regionOutlines.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.regionOutlines.count);
    }
    for (const ring of [...[...this.ringSets.values()].flat(), ...this.selection, this.brush]) {
      if (!ring) continue;
      if (ring.crisp) { this.drawCrisp(ring.crisp, viewProj); continue; }
      gl.bindVertexArray(ring.vao);
      if (ring.filled) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, ring.count);
      } else gl.drawArrays(gl.LINE_LOOP, 0, ring.count);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  private crispVao: WebGLVertexArrayObject | null = null;
  private crispBuf: WebGLBuffer | null = null;

  /** A closed line of world points as pixels (crispPixels), each one point of size 1 at its centre, so none is shared
   *  between two pixels. */
  private drawCrisp(line: NonNullable<Mesh["crisp"]>, viewProj: Float32Array) {
    const gl = this.gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const out: number[] = [], [cr, cg, cb] = [line.rgb[0] / 255, line.rgb[1] / 255, line.rgb[2] / 255];
    const pixels = line.wide ? widenPixels(crispPixels(line.points, viewProj, W, H)) : crispPixels(line.points, viewProj, W, H);
    for (let i = 0; i < pixels.length; i += 2) out.push((pixels[i] + 0.5) / W * 2 - 1, 1 - (pixels[i + 1] + 0.5) / H * 2, 0, cr, cg, cb, 1);
    if (!out.length) return;
    if (!this.crispVao) {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      this.crispBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.crispBuf);
      const pos = gl.getAttribLocation(this.colorProg, "aPos"), col = gl.getAttribLocation(this.colorProg, "aColor");
      gl.enableVertexAttribArray(pos); gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(col); gl.vertexAttribPointer(col, 4, gl.FLOAT, false, 28, 12);
      this.crispVao = vao;
    }
    gl.bindVertexArray(this.crispVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.crispBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.DYNAMIC_DRAW);
    const ident = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.colorProg, "uViewProj"), false, ident);
    gl.uniform1f(gl.getUniformLocation(this.colorProg, "uPointSize"), 1);
    gl.drawArrays(gl.POINTS, 0, out.length / 7);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.colorProg, "uViewProj"), false, viewProj);
    gl.uniform1f(gl.getUniformLocation(this.colorProg, "uPointSize"), 5000);
  }

  /** Whether a batch casts into the sun's shadow map: one that's drawn and castsSunShadow. */
  private casts(b: ObjectBatch): boolean {
    return castsSunShadow(b) && this.batchShown(b);
  }

  /** The ground's lowest and highest point, water included. */
  private groundRange(): [number, number] {
    let lo = Infinity, hi = -Infinity;
    const t = this.terrain;
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      const c = this.corner(x, y), z = c.height + rampLift(t, x, y);
      lo = Math.min(lo, z); hi = Math.max(hi, z, c.hasWater ? c.water : -Infinity);
    }
    return lo <= hi ? [lo, hi] : [0, 0];
  }

  /**
   * The sun's shadow map for this frame, fitted to the view (sunshadow.ts), or null where the World Editor casts no
   * real shadows: they're HD's (its classic view has war3map.shd and the stand-in images instead), need the map's
   * lighting (with View > Lighting off the editor's HD view has none, we-drive 2026-11-09), View > Shadows, the
   * textured ground, and something to cast.
   */
  private sunFit(w: number, h: number, light: SceneLight | null) {
    if (this.tone !== 2 || !this.showShadows || !light || !hasSun(light) || this.groundLook !== "textured" || this.gl.isContextLost()) return null;
    if (!this.batches.some((b) => this.casts(b))) return null;
    const eye = this.eye(), t = this.terrain;
    const [zMin, zMax] = (this.heightRange ??= this.groundRange());
    return sunShadowFrame(light.dir, {
      eye, rays: viewRays(eye, this.target, this.fov, w / Math.max(1, h), this.lens), zMin, zMax, reach: this.distance * SUN_REACH,
      rect: [t.offsetX, t.offsetY, t.offsetX + (t.width - 1) * 128, t.offsetY + (t.height - 1) * 128],
    }, SUN_CASTER_HEIGHT, SUN_MAP_SIZE);
  }

  /** Draws what casts into the sun's shadow map: depth only, pushed back a little against a surface shadowing itself. */
  private drawSunMap(fit: NonNullable<ReturnType<TerrainRenderer["sunFit"]>>, casting: [ObjectBatch, InstanceRuns][]): SunShadow | null {
    const gl = this.gl;
    this.sunMap ??= new SunShadowMap(gl, SUN_MAP_SIZE);
    if (!this.sunMap.begin()) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    for (const [b, list] of casting) b.gpu.drawInstances(fit.viewProj, list, { shadowPass: true, heightMap: b.followGround ? this.heightMap : undefined, alphaMip: b.alphaMip, sway: this.swayOf(b) });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    return this.sunMap.end(fit.lookup, fit.texel);
  }

  /**
   * HD water's depth picture: the models in view that stand in the water (underWater), drawn from
   * the camera into a depth texture of the view's size, opaque layers only (as into the sun's map). The water shader
   * reads it to see how much water lies in front of a model under the surface (the World Editor shows a swimming naga's
   * body through the water: we-drive, branch render-fixes-6). Null when there's nothing to draw or no texture.
   */
  private drawWaterDepth(viewProj: Mat4, found: ReadonlyMap<ObjectBatch, readonly ObjectInstance[]>, w: number, h: number): WebGLTexture | null {
    this.waterDepthState.drawn = false;
    this.waterDepthState.models = 0;
    if (!found.size) return null;
    const wet: [ObjectBatch, InstanceRuns][] = [];
    let models = 0;
    for (const [b, from] of found) {
      wet.push([b, this.gatherInstances(b, null, this.wetInstanceBuffers, { from })]);
      models += from.length;
    }
    const gl = this.gl;
    this.waterDepth ??= new ViewDepth(gl);
    if (!this.waterDepth.begin(w, h)) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    for (const [b, list] of wet) b.gpu.drawInstances(viewProj, list, { shadowPass: true });
    const tex = this.waterDepth.end();
    this.waterDepthState.drawn = !!tex;
    this.waterDepthState.models = tex ? models : 0;
    return tex;
  }

  /**
   * HD water's mirror of the models standing in it (the same as the depth picture's): each drawn lit as in the
   * picture, mirrored in the water's surface where it stands with only what stood above the surface (mirrorViewProj),
   * into a colour picture of the view's size and its depth (only for what's drawn there). The water shader puts it in
   * place of the sky it reflects (the World Editor's mirrored copy of a tree or a footman in a lake, we-drive
   * 2026-12-03). Null when there's nothing to mirror or no picture.
   */
  private drawWaterMirror(viewProj: Mat4, found: ReadonlyMap<ObjectBatch, readonly ObjectInstance[]>, w: number, h: number, k: number,
    lit: { sun: SunShadow | null; unit: SceneLight | null; terrain: SceneLight | null }): { color: WebGLTexture; depth: WebGLTexture } | null {
    this.waterDepthState.mirrored = 0;
    if (!found.size) return null;
    const t = this.terrain;
    const groups = mirrorGroups(found, (x, y) => waterSurfaceAt(t, x, y));
    if (!groups.length) return null;
    const gl = this.gl;
    this.waterMirror ??= new ViewDepth(gl, true);
    if (!this.waterMirror.begin(w, h)) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // The mirror turns the triangles' winding round.
    gl.frontFace(gl.CW);
    let models = 0;
    for (const { level, batches } of groups) {
      const mirrored = mirrorViewProj(viewProj, level, k);
      for (const [b, from] of batches) {
        const list = this.gatherInstances(b, null, this.wetInstanceBuffers, { from });
        const light = (lightSlotOf(b.group) === "unit" ? lit.unit : lit.terrain) ?? undefined;
        // The opaque layers only (cut-out leaves among them): the blended ones' glow is lost in the faint mirror.
        b.gpu.drawInstances(mirrored, list, { pass: "opaque", light, tone: this.tone, sun: lit.sun, paint: b.paint, alphaMip: b.alphaMip, sway: this.swayOf(b) });
        models += from.length;
      }
    }
    gl.frontFace(gl.CCW);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const depth = this.waterMirror.end(), color = this.waterMirror.colorTexture;
    if (!depth || !color) return null;
    this.waterDepthState.mirrored = models;
    return { color, depth };
  }

  /** Grid lines over the ground; the larger the cell, the stronger the line. */
  private drawGrid(viewProj: Mat4) {
    const gl = this.gl, t = this.terrain;
    this.gridProg ??= compile(gl, GRID_VS, GRID_FS);
    this.gridMesh ??= this.overlayMesh(this.gridProg);
    gl.useProgram(this.gridProg);
    setFog(gl, (name) => gl.getUniformLocation(this.gridProg as WebGLProgram, name), null);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.gridProg, "uViewProj"), false, viewProj);
    gl.uniform2f(gl.getUniformLocation(this.gridProg, "uOrigin"), t.offsetX, t.offsetY);
    // As the World Editor's: the medium grid keeps the large one's yellow lines, the small one both (gridLines).
    const lines = gridLines(this.gridStep);
    gl.uniform1i(gl.getUniformLocation(this.gridProg, "uLevels"), lines.length);
    gl.uniform1fv(gl.getUniformLocation(this.gridProg, "uSteps"), new Float32Array([0, 1, 2].map((i) => lines[i]?.step ?? 1)));
    gl.uniform4fv(gl.getUniformLocation(this.gridProg, "uColors"), new Float32Array([0, 1, 2].flatMap((i) => lines[i]?.rgba ?? [0, 0, 0, 0])));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(this.gridMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.gridMesh.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
  }

  /** The picture so far, for the layers that blend over it themselves (drawLinearLayer); made the size of the canvas. */
  private sceneCopy: PictureCopy | null = null;
  private linearProg: WebGLProgram | null = null;

  /** The picture so far copied into sceneCopy (made again at another size); returns its texture, bound to the active
   *  texture unit. */
  private copyScene(): WebGLTexture {
    this.sceneCopy = this.copyPicture(this.sceneCopy);
    return this.sceneCopy.tex;
  }

  /** The picture so far copied into `old` (made again at another size, or made when null), bound to the active
   *  texture unit. */
  private copyPicture(old: PictureCopy | null): PictureCopy {
    const gl = this.gl;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    let copy = old;
    if (!copy || copy.width !== w || copy.height !== h) {
      if (copy) gl.deleteTexture(copy.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // RGB: the canvas has no alpha, and a copy into a texture with more channels than the framebuffer fails.
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      copy = { tex, width: w, height: h };
    }
    gl.bindTexture(gl.TEXTURE_2D, copy.tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
    return copy;
  }

  /** drawLinearShapes' copies of the picture: what the shapes let through and their fog, and the light on them. */
  private keepCopy: PictureCopy | null = null;
  private overCopy: PictureCopy | null = null;
  private linearShapesProg: WebGLProgram | null = null;
  private emptyVao: WebGLVertexArrayObject | null = null;

  /**
   * See-through shapes of one colour (the camera model at alpha 0.5) blended over the picture before its curve, in
   * linear light, as HD's picture blends: each face over the one before in drawing order, without writing depth, and
   * only the faces turned to the eye (the model's material isn't two-sided). we-drive (branch fix-cam-lit-water,
   * 2026-12-03, HD): seen from behind the World Editor's model is blue 255 over brown ground lit and 246 with Lighting
   * off, and seen from the side over cliff.w3m's lit grass one face lets half of the grass through yet stays blue 255,
   * which a blend of the finished colours can't give (188 at most). The picture is copied, then cleared and the faces
   * drawn three times: to multiply white by their (1 - a) (what they let through, red) and to blend their fog over
   * black (green), then to blend the light on them over black; the copies are put together in LINEAR_SHAPES_FS. The
   * shape program is in use, its uniforms set (uShapePass 0); on return blending is off and depth written.
   */
  private drawLinearShapes(meshes: readonly Mesh[], where: (name: string) => WebGLUniformLocation | null, fog: Fog | null) {
    const gl = this.gl;
    const back = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const groups = new Map<string, { tint: Vec3; meshes: Mesh[] }>();
    for (const m of meshes) {
      if (!m.tint) continue;
      const key = m.tint.join(",");
      const group = groups.get(key) ?? groups.set(key, { tint: m.tint, meshes: [] }).get(key)!;
      group.meshes.push(m);
    }
    const prog = (this.linearShapesProg ??= compile(gl, LINEAR_SHAPES_VS, LINEAR_SHAPES_FS));
    for (const { tint, meshes: set } of groups.values()) {
      const drawAll = () => { for (const m of set) { gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.count); } };
      gl.useProgram(this.shapeProg);
      gl.activeTexture(gl.TEXTURE0);
      const scene = this.copyScene();
      gl.depthMask(false);
      gl.enable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.colorMask(true, false, false, false);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      drawAll();
      gl.colorMask(false, true, false, false);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(where("uShapePass"), 2);
      drawAll();
      gl.colorMask(true, true, true, true);
      gl.activeTexture(gl.TEXTURE1);
      this.keepCopy = this.copyPicture(this.keepCopy);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(where("uShapePass"), 1);
      drawAll();
      gl.uniform1f(where("uShapePass"), 0);
      gl.activeTexture(gl.TEXTURE2);
      this.overCopy = this.copyPicture(this.overCopy);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(prog);
      gl.uniform1i(gl.getUniformLocation(prog, "uScene"), 0);
      gl.uniform1i(gl.getUniformLocation(prog, "uKeep"), 1);
      gl.uniform1i(gl.getUniformLocation(prog, "uLight"), 2);
      gl.uniform3fv(gl.getUniformLocation(prog, "uBase"), tint);
      const fogColor = fog?.color ?? [0, 0, 0];
      gl.uniform3f(gl.getUniformLocation(prog, "uFogColor"), fogColor[0], fogColor[1], fogColor[2]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene);
      gl.bindVertexArray((this.emptyVao ??= gl.createVertexArray()));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.clearColor(back[0], back[1], back[2], back[3]);
    gl.depthMask(true);
    gl.useProgram(this.shapeProg);
  }

  /** The view layer's `tex` (or another of its textures), blended over the picture in linear light (LINEAR_OVERLAY_FS). */
  private drawLinearLayer(viewProj: Mat4, tex?: WebGLTexture) {
    const gl = this.gl, layer = this.viewLayer, t = this.terrain;
    if (!layer || gl.isContextLost()) return;
    const prog = (this.linearProg ??= compile(gl, OVERLAY_VS, LINEAR_OVERLAY_FS));
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.copyScene());
    gl.useProgram(prog);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "uViewProj"), false, viewProj);
    gl.uniform4f(gl.getUniformLocation(prog, "uRect"), t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128);
    gl.uniform1i(gl.getUniformLocation(prog, "uDst"), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex ?? layer.tex);
    gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.bindVertexArray(layer.vao);
    gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.useProgram(this.colorProg);
  }

  private borderHdProg: WebGLProgram | null = null;

  /** The border's shade in HD, over the picture so far in linear light (BORDER_HD_FS, area.ts hdBorderKeep). */
  private drawHdBorder(viewProj: Mat4, fog: Fog | null) {
    const gl = this.gl, layer = this.border;
    if (!layer || gl.isContextLost()) return;
    const prog = (this.borderHdProg ??= compile(gl, OVERLAY_VS, BORDER_HD_FS));
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.copyScene());
    gl.useProgram(prog);
    setFog(gl, (name) => gl.getUniformLocation(prog, name), fog);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "uViewProj"), false, viewProj);
    const rect = this.borderRect(), reach = borderReach(this.terrain, this.borderSpread);
    gl.uniform4f(gl.getUniformLocation(prog, "uRect"), rect[0], rect[1], rect[2], rect[3]);
    gl.uniform2f(gl.getUniformLocation(prog, "uReach"), reach[0], reach[1]);
    gl.uniform1f(gl.getUniformLocation(prog, "uKnee"), this.borderKnee());
    gl.uniform1i(gl.getUniformLocation(prog, "uDst"), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, layer.tex);
    gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.bindVertexArray(layer.vao);
    gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
  }

  dispose() {
    this.setRegionOutlines(null);
    for (const copy of [this.sceneCopy, this.keepCopy, this.overCopy]) if (copy) this.gl.deleteTexture(copy.tex);
    this.sceneCopy = this.keepCopy = this.overCopy = null;
    this.sunMap?.dispose();
    this.sunMap = null;
    this.waterDepth?.dispose();
    this.waterDepth = null;
    this.waterMirror?.dispose();
    this.waterMirror = null;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
