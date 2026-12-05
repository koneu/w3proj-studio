// The terrain view's GLSL: the ground, the editor's colour lines and shapes, the water (classic and HD), the ground
// marks, the overlays and View layers, HD's border shade and the grid. The renderer (renderer.ts) compiles them and
// sets their uniforms; what each uniform is stands beside its shader.

import { FOG_FS, FOG_VS } from "../../lib/model/fog";
import { BORDER_ALPHA_GLSL, HD_BORDER_KNEE_GLSL, MODEL_LINEAR_SCALE, REACHED_ALPHA_GLSL } from "../../lib/model/renderer";
import { BAKED_SHADOW, BAKED_SHADOW_GLSL, GROUND_LIGHT_FS, HD_CURVE_GLSL, HD_EXPOSURE, SRGB_GLSL, TONE_FS } from "../../lib/model/tone";
import { SUN_FS } from "../../lib/model/sunshadow";
import { POINT_LIGHTS_GLSL } from "../../lib/model/pointlights";
import { BORDER_ALPHA, BORDER_PATCH } from "../../lib/terrain/area";
import { HD_MIRROR_FADE, HD_MIRROR_GAIN, HD_WATER_GLSL } from "./hdwater";
import { HD_WATER_EDGE, HD_WATER_EDGE_KEEP, WATER_SHADE_GLSL } from "./waterlook";

// Ground tile textures are 4×4 cells of corner-transition shapes (a cell's
// index is a bitmask of the tile corners the texture covers); "extended"
// textures are twice as wide and add 16 full-tile variations. Negative cells
// stand for a variation and are resolved once the texture's size is known.
const GROUND_VS = `#version 300 es
layout(location = 0) in vec3 aPos; in vec3 aNormal; in vec2 aLocal; in float aCell; in float aShade;
uniform mat4 uViewProj; uniform float uExtended;
out vec2 vUV; out vec3 vNormal; out float vShade; out highp vec3 vWorld;
// The placed models' lights per terrain corner (POINT_LIGHTS_GLSL; SD only, uPointCount 0 otherwise): what the
// corner's light takes of them up to its full light (1) with the sun's and the ambient light; blended across the tile.
out vec3 vPoint;
uniform mediump vec3 uLightDir; uniform mediump vec3 uDiffuse; uniform mediump vec3 uAmbient;
${POINT_LIGHTS_GLSL}
${FOG_VS}
void main() {
  vWorld = aPos;
  vPoint = vec3(0.0);
  if (uPointCount > 0) {
    vec3 n = normalize(aNormal);
    vec3 base = uAmbient + uDiffuse * max(dot(n, normalize(uLightDir)), 0.0);
    vPoint = min(pointLights(aPos, n), max(vec3(1.0) - base, vec3(0.0)));
  }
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
in vec2 vUV; in vec3 vNormal; in float vShade; in highp vec3 vWorld; in vec3 vPoint;
uniform sampler2D uTex;
uniform vec3 uLightDir; uniform vec3 uDiffuse; uniform vec3 uAmbient;
// The ground's shadow map (one texel per 32 × 32 cell over uShadowRect: x, y, width, height): red the baked
// shadows, green the objects' shadow images (uStampShift, in texels: none since 2026-12-05, SHADOW_LOOK), blue those of them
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
  // The placed models' lights, per corner (vPoint).
  light += vPoint;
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
    outColor = vec4(vec3(clamp(1.0 - fogFactor(), 0.0, 1.0)), vColor.a);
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
${SRGB_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 scene = texelFetch(uScene, p, 0).rgb;
  vec2 k = texelFetch(uKeep, p, 0).rg;
  float keep = k.r, cover = 1.0 - keep;
  if (cover < 0.002) { outColor = vec4(scene, 1.0); return; }
  vec3 light = texelFetch(uLight, p, 0).rgb * ${SHAPE_LIGHT_SCALE.toFixed(1)};
  vec3 x = hdSaturated(srgbToLinear(uBase) * light * ${HD_EXPOSURE.toFixed(3)});
  x = mix(x, cover * hdUncurve(srgbToLinear(uFogColor)), clamp(k.g / cover, 0.0, 1.0));
  outColor = vec4(linearToSrgb(hdCurve(x + keep * hdUncurve(srgbToLinear(scene)))), 1.0);
}`;

// HD's blended model layers (filter modes 2..4), composited over the opaque picture before its curve (drawFrame):
// uScene is brought back before the curve (hdUncurve), attenuated by uKeep (product of (1 - a) from blend layers),
// added to uOver (linear HDR light scaled by 1/MODEL_LINEAR_SCALE), and passed back through the HD curve.
const LINEAR_MODEL_FS = `#version 300 es
precision highp float; uniform sampler2D uScene; uniform sampler2D uKeep; uniform sampler2D uOver;
out vec4 outColor;
${HD_CURVE_GLSL}
${SRGB_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 scene = texelFetch(uScene, p, 0).rgb;
  float keep = texelFetch(uKeep, p, 0).r;
  vec3 over = texelFetch(uOver, p, 0).rgb;
  if (keep > 0.998 && over.r + over.g + over.b < 0.002) { outColor = vec4(scene, 1.0); return; }
  vec3 lin = over * ${MODEL_LINEAR_SCALE.toFixed(1)} + keep * hdUncurve(srgbToLinear(scene));
  outColor = vec4(linearToSrgb(hdCurve(lin)), 1.0);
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
// The ground's shadow map (see GROUND_FS): on the water the images of objects whose shadow lies on water (blue); the
// baked shadows' weight is 0 there (waterlook.ts waterShadowDark: only the bed under the water is shadowed).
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
    vec3 bed = srgbToLinear(texelFetch(uBed, ivec2(gl_FragCoord.xy), 0).rgb);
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
    vec3 cubeAt = srgbToLinear(texture(uSkyCube, vec3(rr.x, rr.z, -rr.y)).rgb);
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
        above = mix(above, srgbToLinear(texture(uMirror, at).rgb) * ${HD_MIRROR_GAIN.toFixed(4)}, keep);
      }
    }
    vec3 sky = (above + uWaveLight * (flatSky ? uSkyFlat.w : 1.0) * hdWaveLean(lean, view)) * uReflect.x + vec3(0.0, green, 0.0);
    float dimmed = 1.0 - w.z * uReflect.y;
    // The tileset's deep colour, towards its shallow colour in shallow water (the same where it has none).
    vec3 own = w.y * mix(srgbToLinear(uHdWater), srgbToLinear(uHdShallow), hdShallowAt(depth));
    // The models' real shadows fall on the water too, keeping WATER_SHADE_KEEP of its own colour and reflection by
    // depth, all of it from 10 to 12 deep (waterShadowKeep); past the playable map those are black (the bed
    // seen through stays the border's dark ground).
    vec3 shade = mix(waterShadeKeep(depth), vec3(1.0), sunLit(vWorld, vec3(0.0, 0.0, 1.0)));
    highp vec2 inside = min(vWorld.xy - uPlayRect.xy, uPlayRect.zw - vWorld.xy);
    float lit = mix(1.0, ${HD_WATER_EDGE_KEEP.toFixed(5)}, (1.0 - smoothstep(${HD_WATER_EDGE[0].toFixed(1)}, ${HD_WATER_EDGE[1].toFixed(1)}, min(inside.x, inside.y))) * uEdgeDark);
    vec3 through = w.x * bed * dimmed;
    vec3 water = (own * dimmed + w.z * sky) * shade * lit * (1.0 - waterShadow());
    // The bed came fogged already: the fog goes over the water's part only.
    vec3 c = linearToSrgb(through + water);
    outColor = vec4(mix(c, fogged(c), 1.0 - w.x), 1.0);
    return;
  }
  // Classic: the ramp's colour times the light's level (waterLight), no brighter than white, under the texture.
  vec4 w = t * vec4(min(c.rgb * uLight, vec3(1.0)), c.a);
  outColor = vec4(fogged(w.rgb * (1.0 - vDark * uEdgeDark) * (1.0 - waterShadow())), w.a);
}`;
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
const OVERLAY_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; out vec4 outColor;
${FOG_FS}
void main() { outColor = texture(uTex, vUV); if (outColor.a < 0.01) discard; outColor.rgb = fogged(outColor.rgb); }`;

// The View layers of regions and Pathing - Ground: the World Editor blends them over the picture (water included) in
// linear light, not in sRGB: a colour of alpha a over a pixel d comes out as linearToSrgb((1 - a) srgbToLinear(d) + a srgbToLinear(c)) (we-drive,
// 2026-11-14, regions of eight colours over land and water: 193 against 194 for pure colour at alpha 0.53 over black,
// 208 against 209 over the grass's 125). The pixels under it are the picture so far, copied (TerrainRenderer.sceneCopy).
const LINEAR_OVERLAY_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; uniform sampler2D uDst; out vec4 outColor;
${SRGB_GLSL}
void main() {
  vec4 c = texture(uTex, vUV);
  if (c.a < 0.01) discard;
  vec3 d = texelFetch(uDst, ivec2(gl_FragCoord.xy), 0).rgb;
  outColor = vec4(linearToSrgb(mix(srgbToLinear(d), srgbToLinear(c.rgb), c.a)), 1.0);
}`;

// The border's shade in HD (area.ts hdBorderKeep): the World Editor's HD picture multiplies the linear light under it
// by the shade's 1 - a taken as sRGB, srgbToLinear(1 - a), not the sRGB value by 1 - a as SD and OVERLAY_FS do. The pixels under
// it are the picture so far, copied (TerrainRenderer.copyScene); the fog goes over the dark part as OVERLAY_FS's.
// uKnee: the full shade's alpha for the fade's knee (area.ts hdBorderKnee), 0 for none.
const BORDER_HD_FS = `#version 300 es
precision highp float; in vec2 vUV; uniform sampler2D uTex; uniform sampler2D uDst; uniform vec2 uReach; uniform float uKnee; out vec4 outColor;
${FOG_FS}
${REACHED_ALPHA_GLSL}
${HD_BORDER_KNEE_GLSL}
${SRGB_GLSL}
void main() {
  float a = hdBorderKnee(reachedAlpha(uTex, vUV, uReach), uKnee);
  if (a < 0.01) discard;
  float keep = srgbToLinear(vec3(1.0 - a)).r;
  vec3 d = texelFetch(uDst, ivec2(gl_FragCoord.xy), 0).rgb;
  outColor = vec4(linearToSrgb(mix(srgbToLinear(fogged(vec3(0.0))), srgbToLinear(d), keep)), 1.0);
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

// Depth-only ground shader for soft-particle scene depth (shares ground VAOs with aPos at location 0).
const GROUND_DEPTH_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
void main() { gl_Position = uViewProj * vec4(aPos, 1.0); }`;
const GROUND_DEPTH_FS = `#version 300 es
precision mediump float;
void main() {}`;

export {
  GROUND_VS, GROUND_FS, GROUND_DEPTH_VS, GROUND_DEPTH_FS, COLOR_VS, COLOR_FS, SHAPE_LIGHT_SCALE, SHAPE_VS, SHAPE_FS, LINEAR_SHAPES_VS, LINEAR_SHAPES_FS, LINEAR_MODEL_FS,
  WATER_VS, WATER_FS, SPLAT_VS, SPLAT_FS, OVERLAY_VS, OVERLAY_FS, LINEAR_OVERLAY_FS, BORDER_HD_FS, GRID_VS, GRID_FS,
};
