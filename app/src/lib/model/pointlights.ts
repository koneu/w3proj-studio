// The omni lights of placed models (MDX LITE, type 0: lamp posts, braziers, torches) lighting the terrain view's ground.
// Measured with we-drive against the World Editor (branch feat-night-ground-lights, 2026-12-05, flat Lordaeron map at
// TimeOfDay 4, one lamp post LOlp looked at straight down; tests/fixtures/we-specs/make-picture-checks.mjs nlamp1,
// plamp*; target/evidence/feat-night-ground-lights):
//
//   - What a light adds to the light on a surface is its colour (the file's order read as red, green, blue: a lamp whose
//     colour was changed to 1, 0, 0 lit the red channel only) times its intensity times the cosine between the surface's
//     normal and the way to the light, over damping + linear * d + quadratic * d^2 (d the distance to the light; the
//     values of the light's version 1600 block, lib/model/mdx.ts LightFixed, LIGHT_FIXED_DEFAULTS before it): the
//     classic lamp post (intensity 11, quadratic 0.0005, the rest 0) fitted 21130 * cos / d^2 against 22000 (rms 0.004 of
//     the day's light over 56 terrain corners 160 to 570 away), intensity 2 instead of 11 3450 against 4000.
//   - Its attenuation start and end change nothing: a lamp with end 400 or start 0 drew the same picture, and the light
//     reaches far past the end (still 0.01 of the day's light 570 away from a lamp whose end is 200).
//   - The ground is lit per terrain corner, the sum clamped to the day's full light there and blended across the tile
//     (the lit ground round a lamp is a square of corners). A cliff's face, doodads and units near a lamp are lit too.
//   - A day picture didn't change: the ground's light is full by day already.
//   - The HD view drew none of it: the same maps in HD showed no lamp post's light on the ground (2 to 5 levels near
//     the lamp, noise), so the terrain view lights by them in SD only.
//   - With many lights the editor lit the ground by blocks of 8 x 8 tiles, each with some of the lights near it and some
//     dark (make-picture-checks.mjs nlamps200: 200 lamp posts 192 apart); here every spot takes the MAX_POINT_LIGHTS
//     nearest the camera's target.

import type { ModelLight } from "./mdx";
import { LIGHT_FIXED_DEFAULTS } from "./mdx";
import type { UniformGl } from "./uniformcache";

/** A light placed in the world: where it is, its colour times its intensity (red, green, blue), and its falloff
 *  (damping, linear, quadratic: the light it gives over damping + linear * d + quadratic * d^2). */
export interface PointLight {
  pos: [number, number, number];
  color: [number, number, number];
  falloff: [number, number, number];
}

/** The most lights the ground takes in one frame (the nearest to the camera's target: pickPointLights). */
export const MAX_POINT_LIGHTS = 32;

/** No light closer than this (world units): a light whose damping is 0 would give an infinite light at its point. */
const NEAREST = 1;

/** The falloff a model light gives the ground: its version 1600 values, the World Editor's defaults before them. */
export function lightFalloff(light: Pick<ModelLight, "fixed">): [number, number, number] {
  const f = light.fixed ?? LIGHT_FIXED_DEFAULTS;
  const ok = (v: number) => (Number.isFinite(v) && v >= 0 ? v : 0);
  return [ok(f.damping), ok(f.linear), ok(f.quadratic)];
}

/** What one light adds to the light on a surface at `p` facing `n` (unit length): red, green, blue. */
export function pointLightAt(l: PointLight, p: readonly number[], n: readonly number[]): [number, number, number] {
  const v = [l.pos[0] - p[0], l.pos[1] - p[1], l.pos[2] - p[2]];
  const d = Math.max(NEAREST, Math.hypot(v[0], v[1], v[2]));
  const cos = Math.max(0, (v[0] * n[0] + v[1] * n[1] + v[2] * n[2]) / d);
  const den = l.falloff[0] + l.falloff[1] * d + l.falloff[2] * d * d;
  if (!(den > 0)) return [0, 0, 0];
  return [l.color[0] * cos / den, l.color[1] * cos / den, l.color[2] * cos / den];
}

/** The lights for a frame: at most `max`, the nearest to `target` (x, y), in that order. */
export function pickPointLights(lights: readonly PointLight[], target: readonly number[], max = MAX_POINT_LIGHTS): PointLight[] {
  if (lights.length <= max) return [...lights];
  const d2 = (l: PointLight) => (l.pos[0] - target[0]) ** 2 + (l.pos[1] - target[1]) ** 2;
  return [...lights].sort((a, b) => d2(a) - d2(b)).slice(0, max);
}

/** The lights as the shaders take them (POINT_LIGHTS_GLSL): positions, colours and falloffs, four floats each. */
export function pointLightArrays(lights: readonly PointLight[], scale = 1, into?: PointLightArrays): PointLightArrays {
  const n = Math.min(lights.length, MAX_POINT_LIGHTS);
  const pos = into?.pos ?? new Float32Array(MAX_POINT_LIGHTS * 4), color = into?.color ?? new Float32Array(MAX_POINT_LIGHTS * 4), falloff = into?.falloff ?? new Float32Array(MAX_POINT_LIGHTS * 4);
  for (let i = 0; i < n; i++) {
    const l = lights[i];
    pos.set(l.pos, i * 4);
    color.set(l.color.map((c) => c * scale), i * 4);
    falloff.set(l.falloff, i * 4);
  }
  if (into) { into.count = n; return into; }
  return { count: n, pos, color, falloff };
}
export interface PointLightArrays { count: number; pos: Float32Array; color: Float32Array; falloff: Float32Array }

/** The shaders' sum of the lights (pointLightAt for each): `pointLights(p, n)`, n of unit length. Highp throughout, so
 *  the vertex and fragment shaders of one program can both declare it. */
export const POINT_LIGHTS_GLSL = `uniform highp int uPointCount;
uniform highp vec4 uPointPos[${MAX_POINT_LIGHTS}]; uniform highp vec4 uPointColor[${MAX_POINT_LIGHTS}]; uniform highp vec4 uPointFall[${MAX_POINT_LIGHTS}];
highp vec3 pointLights(highp vec3 p, highp vec3 n) {
  highp vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_POINT_LIGHTS}; i++) {
    if (i >= uPointCount) break;
    highp vec3 v = uPointPos[i].xyz - p;
    highp float d = max(length(v), ${NEAREST.toFixed(1)});
    highp float c = max(dot(n, v) / d, 0.0);
    highp vec3 f = uPointFall[i].xyz;
    highp float den = f.x + f.y * d + f.z * d * d;
    if (den > 0.0) sum += uPointColor[i].rgb * (c / den);
  }
  return sum;
}`;

/** Sets POINT_LIGHTS_GLSL's uniforms (none: count 0). */
export function setPointLights(gl: UniformGl, where: (name: string) => WebGLUniformLocation | null, arrays: PointLightArrays | null) {
  gl.uniform1i(where("uPointCount"), arrays?.count ?? 0);
  if (!arrays || arrays.count === 0) return;
  gl.uniform4fv(where("uPointPos"), arrays.pos);
  gl.uniform4fv(where("uPointColor"), arrays.color);
  gl.uniform4fv(where("uPointFall"), arrays.falloff);
}
