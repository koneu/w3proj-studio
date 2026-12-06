// Distance fog: what a map's fog settings do to whatever is drawn, shared by the ground, the water and
// the models, so that everything fades together.

import type { UniformGl } from "./uniformcache";

export interface Fog {
  /** 0 linear between start and end, 1 and 2 exponential by density, 3 height (linear by depth, thickening below
   *  heightStart down to heightEnd), 4 and 5 the new exponentials (by density, from start on, all fog at end). */
  style: number;
  /** Height style: fog is none at and above heightStart, full at and below heightEnd (the terrain fog block's Height Start / End). */
  heightStart?: number;
  heightEnd?: number;
  start: number;
  end: number;
  density: number;
  /** r, g, b in 0–1. */
  color: [number, number, number];
  /** The most fog there is, 0 to 1 (the terrain fog block's Max Opacity); absent: 1, as a map without the block. */
  maxOpacity?: number;
  /** The sky is fogged too (the block's Draw Fog Over Sky); absent: not. */
  overSky?: boolean;
  /** Mixed in linear light (Reforged's view, viewFog), not over the sRGB values; absent: sRGB. */
  linear?: boolean;
}

const TERRAIN_FOG = 0x2000;

/** A map's fog, or null when its "Fog" option is off: most maps hold values they don't use. Stored blue first. A map of
 *  the newer format (the 3.0 terrain fog block, war3map.w3i `terrainFog`) adds its Max Opacity and Draw Fog Over Sky. */
export function fogOf(info: { flags?: number; fog?: { style: number; start: number; end: number; density: number; color: number[] }; terrainFog?: { maxOpacity?: unknown; drawOverSky?: unknown; heightStart?: unknown; heightEnd?: unknown } }): Fog | null {
  const fog = info.fog;
  if (!fog || !((info.flags ?? 0) & TERRAIN_FOG)) return null;
  const [b, g, r] = fog.color;
  const out: Fog = { style: fog.style, start: fog.start, end: fog.end, density: fog.density, color: [r / 255, g / 255, b / 255] };
  const block = info.terrainFog;
  if (block && typeof block === "object") {
    if (typeof block.maxOpacity === "number" && Number.isFinite(block.maxOpacity)) out.maxOpacity = Math.max(0, Math.min(1, block.maxOpacity));
    if (typeof block.heightStart === "number" && Number.isFinite(block.heightStart)) out.heightStart = block.heightStart;
    if (typeof block.heightEnd === "number" && Number.isFinite(block.heightEnd)) out.heightEnd = block.heightEnd;
    if (typeof block.drawOverSky === "number" && block.drawOverSky !== 0) out.overSky = true;
  }
  return out;
}

/** What the terrain view draws of a map's fog (fogOf), as the World Editor's view does in its graphics mode (`classic`:
 *  SD). Measured with we-drive on 2026-12-05 (make-picture-checks.mjs fog maps, the game's camera at 1650, fog from 500
 *  to 3000, density 0.0005 and 0.002): the New Exponential styles (4, 5) draw no fog at all in Classic or Reforged (the
 *  picture is the fogless one's, every band within 0.005 of it); in Classic, Height (3) is drawn as Linear whatever the
 *  height range (Height Start / End 300 / 0 and 100 / -100 over ground at 0 gave the Linear map's amounts, 0.32, 0.25,
 *  0.18 from the top) and Max Opacity 0.5 changes nothing (Linear, Exponential and Height as with 1). Reforged mixes
 *  the fog in linear light (`linear`): the amounts fit there, not over the sRGB values (fogAmount). */
export function viewFog(fog: Fog | null | undefined, classic: boolean): Fog | null {
  if (!fog || fog.style >= 4) return null;
  if (!classic) return { ...fog, linear: true };
  const { maxOpacity: _cap, heightStart: _hs, heightEnd: _he, ...rest } = fog;
  return { ...rest, style: fog.style === 3 ? 0 : fog.style };
}

/** A fog for something drawn in a blend mode that isn't plain alpha (a particle's filter mode: 0 blend, 1 additive,
 *  2 modulate, 3 modulate 2x, 4 alpha key) or null for a thing the table says is not fogged: it fades toward the
 *  colour that changes nothing (fogColorForBlend), as a model's layers do. */
export function particleFog(fog: Fog | null | undefined, filter: number, fogged = true): Fog | null {
  if (!fog || !fogged) return null;
  const model = [2, 3, 5, 6, 1][filter] ?? 2;
  return { ...fog, color: fogColorForBlend(model, fog.color) };
}

/** How much fog is at a depth, 0 to 1: what the shader's `fogged` works out. `depth` is the view depth from the eye in
 *  world units, whatever the camera looks at: zoomed out, a near fog covers everything there too. The amount is the
 *  square of Direct3D's fixed-function fog (Linear from start to end; Exponential 1 - 1/e^(depth·density), Exponential 2
 *  1 - 1/e^((depth·density)²), the density per world unit as stored) times Max Opacity: so the World Editor's view draws
 *  it (we-drive 2026-12-05, make-picture-checks fog maps; every 40-row band from cameras 1000, 1650 and 2500 away, the
 *  view depth from Studio's own Linear picture): Linear 500 to 3000 at depth 935, 1208, 1739, 2446, 2997 gave 0.030,
 *  0.080, 0.246, 0.607, 0.998 (the squares of 0.174, 0.283, 0.496, 0.778, 0.999), and starts 0 and 1000 at depth 1552
 *  0.268 and 0.076 ((1552/3000)², (552/2000)²); Exponential 1 and 2 (0.0005) 0.291 and 0.205 there (0.540², 0.452²).
 *  Reforged's Max Opacity 0.5 scales it by 0.243 (0.5²), mixed in linear light. Density 0.5 is still fog all over from
 *  the game's camera (1650 away), as the game shows. */
export function fogAmount(f: Pick<Fog, "style" | "start" | "end" | "density"> & { maxOpacity?: number; heightStart?: number; heightEnd?: number }, depth: number, z = 0): number {
  const a = d3dFog(f, depth, z) * (f.maxOpacity ?? 1);
  return a * a;
}

/** Direct3D's fog amount (before the square fogAmount takes). */
function d3dFog(f: Pick<Fog, "style" | "start" | "end" | "density"> & { heightStart?: number; heightEnd?: number }, depth: number, z: number): number {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const linear = f.end > f.start ? clamp((depth - f.start) / (f.end - f.start)) : depth >= f.end ? 1 : 0;
  if (f.style === 0) return linear;
  if (f.style === 3) {
    // Height: the distance fog, thickest below heightEnd and gone above heightStart.
    const hs = f.heightStart ?? 0, he = f.heightEnd ?? 0;
    return linear * (hs > he ? clamp((hs - z) / (hs - he)) : z <= he ? 1 : 0);
  }
  if (f.style >= 4) {
    // New exponentials: from the start on, all fog at the end.
    const e = Math.max(0, depth - f.start) * f.density;
    return (f.end > f.start && depth >= f.end ? 1 : clamp(1 - Math.exp(f.style === 4 ? -e : -e * e)));
  }
  const d = Math.max(0, depth) * f.density;
  return clamp(1 - Math.exp(f.style === 1 ? -d : -d * d));
}

/** The fog colour for a model layer's filter mode: a layer that adds to or multiplies what's behind it has to
 *  fade to what changes nothing there (black for additive, white for modulate, grey for modulate 2x), or a
 *  fogged tree's additive leaves would light up as a brighter ghost in a fog that hides everything else. */
export function fogColorForBlend(filterMode: number, color: readonly [number, number, number]): [number, number, number] {
  if (filterMode === 3 || filterMode === 4) return [0, 0, 0];
  if (filterMode === 5) return [1, 1, 1];
  if (filterMode >= 6) return [0.5, 0.5, 0.5];
  return [color[0], color[1], color[2]];
}

/** For vertex shaders: declares vFogDepth, to be set to gl_Position.w. */
export const FOG_VS = "out float vFogDepth; out float vFogZ;";

/** For fragment shaders: fogged(rgb). */
export const FOG_FS = `in float vFogDepth; in float vFogZ;
uniform vec4 uFogColor; uniform vec3 uFogRange; uniform float uFogStyle; uniform vec2 uFogHeight;
float fogFactor() {
  // The colour's alpha is the most fog there is (0: none, a thing that isn't fogged).
  if (uFogColor.a <= 0.0) return 0.0;
  float amount;
  float lin = uFogRange.y > uFogRange.x ? clamp((vFogDepth - uFogRange.x) / (uFogRange.y - uFogRange.x), 0.0, 1.0) : (vFogDepth >= uFogRange.y ? 1.0 : 0.0);
  if (uFogStyle < 0.5) amount = lin;
  else if (uFogStyle > 4.5) {
    float e = min(max(vFogDepth - uFogRange.x, 0.0) * uFogRange.z, 20.0);
    amount = (uFogRange.y > uFogRange.x && vFogDepth >= uFogRange.y) ? 1.0 : clamp(1.0 - exp(-e * e), 0.0, 1.0);
  } else if (uFogStyle > 3.5) {
    float e = min(max(vFogDepth - uFogRange.x, 0.0) * uFogRange.z, 20.0);
    amount = (uFogRange.y > uFogRange.x && vFogDepth >= uFogRange.y) ? 1.0 : clamp(1.0 - exp(-e), 0.0, 1.0);
  } else if (uFogStyle > 2.5) {
    amount = lin * (uFogHeight.x > uFogHeight.y ? clamp((uFogHeight.x - vFogZ) / (uFogHeight.x - uFogHeight.y), 0.0, 1.0) : (vFogZ <= uFogHeight.y ? 1.0 : 0.0));
  } else {
    // Past 20 it's all fog anyway; the cap keeps the square inside mediump's range.
    float d = min(max(vFogDepth, 0.0) * uFogRange.z, 20.0);
    amount = clamp(1.0 - exp(uFogStyle < 1.5 ? -d : -d * d), 0.0, 1.0);
  }
  // Squared, times the most fog (fogAmount).
  float m = amount * uFogColor.a;
  return m * m;
}
uniform float uFogLinear;
vec3 fogged(vec3 c) {
  float f = fogFactor();
  if (f <= 0.0) return c;
  // Reforged mixes in linear light (Fog.linear).
  if (uFogLinear > 0.5) return pow(mix(pow(max(c, vec3(0.0)), vec3(2.2)), pow(uFogColor.rgb, vec3(2.2)), f), vec3(1.0 / 2.2));
  return mix(c, uFogColor.rgb, f);
}`;

/** Sets the shader's fog; null turns it off. */
export function setFog(gl: UniformGl, where: (name: string) => WebGLUniformLocation | null, fog: Fog | null | undefined) {
  gl.uniform4f(where("uFogColor"), fog?.color[0] ?? 0, fog?.color[1] ?? 0, fog?.color[2] ?? 0, fog ? fog.maxOpacity ?? 1 : 0);
  gl.uniform3f(where("uFogRange"), fog?.start ?? 0, fog?.end ?? 0, fog?.density ?? 0);
  gl.uniform1f(where("uFogStyle"), fog?.style ?? 0);
  gl.uniform2f(where("uFogHeight"), fog?.heightStart ?? 0, fog?.heightEnd ?? 0);
  gl.uniform1f(where("uFogLinear"), fog?.linear ? 1 : 0);
}
