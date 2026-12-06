// WebGL2 rendering of parsed MDX models: GPU skinning (bone matrices in a
// float texture), keyframe animation, Warcraft blend modes, team colour.
// Particles, ribbons and texture animations are not drawn.

import { fogColorForBlend, FOG_FS, FOG_VS, setFog, type Fog } from "./fog";
import type { DecodedImage } from "../image/index";
import { createTexture, emissiveSlot, isOpaqueTexture } from "./gltexture";
import { DEAD_LOOK, deadSequence, standSequences } from "./stand";
import { SWAY_GLSL } from "./sway";
import { BILLBOARD_GLSL, billboardNodes } from "./billboard";
import type { Extent, Model, TextureAnim, Track } from "./mdx";
import { ParticleInstance, ParticleRenderer } from "./particles";
import { PopcornInstance } from "./popcorn/instance";
import type { PopcornEffect } from "./popcorn/effect";
import type { SceneLight } from "./dnclight";
import { BAKED_SHADOW, BAKED_SHADOW_GLSL, GROUND_LIGHT_FS, groundFloor, groundModelFloor, groundPow, HD_CURVE_GLSL, HD_EXPOSURE, HD_METAL_AMBIENT, setTone, TONE_FS, type Tone } from "./tone";
import { depthTexture, setSunShadow, SUN_FS, SUN_UNIT, type SunShadow } from "./sunshadow";
import { POINT_LIGHTS_GLSL, setPointLights, type PointLightArrays } from "./pointlights";
import { fitCanvas } from "./canvassize";
import { UniformCache } from "./uniformcache";

/** Shading without a scene light (model viewer): soft ambient plus a light from the front left. */
export const DEFAULT_LIGHT: SceneLight = { dir: [0.4, -0.3, 0.85], diffuse: [0.7, 0.7, 0.7], ambient: [0.45, 0.45, 0.45] };

export type Vec3 = [number, number, number];
export type Mat4 = Float32Array;

// ------------------------------------------------------------------ math

export const mat4 = {
  identity(): Mat4 { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
  mul(a: Mat4, b: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return out;
  },
  perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
    const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far);
    return m;
  },
  lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
    const z = norm(sub(eye, target)), x = norm(cross(up, z)), y = cross(z, x), m = mat4.identity();
    m[0] = x[0]; m[4] = x[1]; m[8] = x[2];
    m[1] = y[0]; m[5] = y[1]; m[9] = y[2];
    m[2] = z[0]; m[6] = z[1]; m[10] = z[2];
    m[12] = -dot(x, eye); m[13] = -dot(y, eye); m[14] = -dot(z, eye);
    return m;
  },
  /** T(pivot) · T(t) · R(q) · S(s) · T(-pivot), into `out` (all of it written). */
  node(pivot: Vec3, t: Vec3, q: number[], s: Vec3, out: Mat4 = new Float32Array(16)): Mat4 {
    const x = q[0], y = q[1], z = q[2], w = q[3], m = out;
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    // The rotation's columns, each scaled (no array made: poses do this for every node each frame).
    const s0 = s[0], s1 = s[1], s2 = s[2];
    m[0] = (1 - 2 * (yy + zz)) * s0; m[1] = 2 * (xy + wz) * s0; m[2] = 2 * (xz - wy) * s0; m[3] = 0;
    m[4] = 2 * (xy - wz) * s1; m[5] = (1 - 2 * (xx + zz)) * s1; m[6] = 2 * (yz + wx) * s1; m[7] = 0;
    m[8] = 2 * (xz + wy) * s2; m[9] = 2 * (yz - wx) * s2; m[10] = (1 - 2 * (xx + yy)) * s2; m[11] = 0;
    m[15] = 1;
    // translation = pivot + t - (R·S)·pivot
    for (let rr = 0; rr < 3; rr++) {
      m[12 + rr] = pivot[rr] + t[rr] - (m[rr] * pivot[0] + m[4 + rr] * pivot[1] + m[8 + rr] * pivot[2]);
    }
    return m;
  },
};
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ------------------------------------------------------------------ animation

export interface Clock {
  /** Current frame within the sequence interval. */
  frame: number;
  seqStart: number;
  seqEnd: number;
  /** Milliseconds since start, for global sequences. */
  time: number;
  /** The pose stays at `frame`: the sequence isn't played (a destructable placed dead, at its Death's end). */
  hold?: boolean;
}

/** What sampling a track's key times found last: whether they never go down (as the format has them;
 *  checked once per list), the keys of the interval asked for last, and the key the last moment came
 *  after. A pose asks for the same interval frame after frame, at moments a little later each time. */
interface KeyLookup { sorted: boolean; start: number; end: number; first: number; last: number; at: number }
const keyLookups = new WeakMap<Uint32Array, KeyLookup>();
function keyLookup(times: Uint32Array): KeyLookup {
  let k = keyLookups.get(times);
  if (!k) {
    let sorted = true;
    for (let i = 1; i < times.length && sorted; i++) if (times[i] < times[i - 1]) sorted = false;
    k = { sorted, start: NaN, end: NaN, first: -1, last: -1, at: -1 };
    keyLookups.set(times, k);
  }
  return k;
}

/** The first index in [lo, hi) whose time is at least `v` (`orAbove` false) or above it (true), or hi; times in order. */
function firstFrom(times: Uint32Array, lo: number, hi: number, v: number, orAbove: boolean): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (orAbove ? times[mid] > v : times[mid] >= v) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** Key k of a track into out (made `size` long). */
function keyInto(values: Float32Array, size: number, k: number, out: number[]): number[] {
  out.length = size;
  for (let j = 0; j < size; j++) out[j] = values[k * size + j];
  return out;
}

/** Samples a track; `fallback` when it has no key inside the interval. */
export function sample(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[]): number[] {
  return sampleInto(track, clock, globalSeqs, fallback, []);
}

/** sample() for a layer's alpha and texture animation: where none of the track's keys lies in the sequence, the game
 *  holds the last key before the sequence (the classic Necropolis's walls, faded in over "birth", stand in "Stand").
 *  Where none is before it either: a texture animation shows the track's first key, a layer's alpha (`noneBefore`
 *  "fallback") its static value: DefendCaster's shockwave layer, whose alpha keys (0, 1, 0, 0.74, 0) all lie in "Birth"
 *  after "Nothing", is seen in "Nothing" in the World Editor (we-drive SD, pc-defend.w3x, branch we-picture-checks). */
export function sampleHeld(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], noneBefore: "first" | "fallback" = "first"): number[] {
  return sampleHeldInto(track, clock, globalSeqs, fallback, [], noneBefore);
}

/** sampleHeld() into `out`, as sampleInto() does. */
export function sampleHeldInto(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], out: number[], noneBefore: "first" | "fallback" = "first"): number[] {
  const v = sampleInto(track, clock, globalSeqs, fallback, out);
  if (v !== fallback || !track || track.times.length === 0) return v;
  // The latest key before the sequence (keys may be stored out of order), else the first or the fallback.
  const times = track.times, start = clock.seqStart;
  let held = -1;
  if (track.globalSeq < 0) for (let k = 0; k < times.length; k++) if (times[k] < start && (held < 0 || times[k] >= times[held])) held = k;
  if (held < 0 && noneBefore === "fallback" && track.globalSeq < 0) return fallback;
  return keyInto(track.values, track.size, Math.max(held, 0), out);
}

/** sample(), with the value written into `out` (made `size` long) instead of a new array: `out`, or
 *  `fallback` itself when the track has no key inside the interval. For poses, which sample thousands
 *  of tracks a frame. */
export function sampleInto(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], out: number[]): number[] {
  if (!track || track.times.length === 0) return fallback;
  let t = clock.frame, start = clock.seqStart, end = clock.seqEnd;
  const { times, values, size } = track;
  if (track.globalSeq >= 0) {
    const dur = globalSeqs[track.globalSeq] ?? 0;
    // A global sequence of length 0 holds a constant: the first key, wherever it sits
    // (e.g. shoreline emitters keep their sideways turn there).
    if (dur <= 0) return keyInto(values, size, 0, out);
    start = 0; end = dur; t = clock.time % dur;
  }
  let first = -1, last = -1, i: number;
  const lookup = keyLookup(times), sorted = lookup.sorted;
  if (sorted) {
    // The keys of every sequence are in one list, in time order: the sequence's are found by halving,
    // once for as long as the same interval is asked for.
    if (lookup.start !== start || lookup.end !== end) {
      first = firstFrom(times, 0, times.length, start, false);
      last = firstFrom(times, first, times.length, end, true) - 1;
      if (first > last) first = last = -1;
      lookup.start = start; lookup.end = end; lookup.first = first; lookup.last = last;
    } else {
      first = lookup.first; last = lookup.last;
    }
  } else {
    for (let k = 0; k < times.length; k++) {
      if (times[k] < start || times[k] > end) continue;
      if (first < 0) first = k;
      last = k;
    }
  }
  if (first < 0) return fallback;
  if (t <= times[first] || first === last) return keyInto(values, size, first, out);
  if (t >= times[last]) return keyInto(values, size, last, out);
  // The last key at or before t (t is between the first and the last key here): the one of the last
  // moment when it still is, else found by halving.
  if (sorted) {
    const h = lookup.at;
    i = h >= first && h < last && times[h] <= t && times[h + 1] > t ? h : Math.min(last - 1, Math.max(first, firstFrom(times, first, last + 1, t, true) - 1));
    lookup.at = i;
  } else i = first;
  while (i < last && times[i + 1] <= t) i++;
  const a = i, b = i + 1, u = (t - times[a]) / (times[b] - times[a]);
  if (track.interp === 0) return keyInto(values, size, a, out);
  out.length = size;
  const A = a * size, B = b * size;
  if (size === 4) {
    // Quaternions: slerp for all interpolation types (the shorter way round).
    let d = values[A] * values[B] + values[A + 1] * values[B + 1] + values[A + 2] * values[B + 2] + values[A + 3] * values[B + 3];
    const sign = d < 0 ? -1 : 1;
    d = Math.abs(d);
    if (d > 0.9995) {
      for (let k = 0; k < 4; k++) out[k] = values[A + k] + (sign * values[B + k] - values[A + k]) * u;
      const l = Math.hypot(out[0], out[1], out[2], out[3]);
      for (let k = 0; k < 4; k++) out[k] = out[k] / l;
      return out;
    }
    const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - u) * th) / s, wb = Math.sin(u * th) / s;
    for (let k = 0; k < 4; k++) out[k] = values[A + k] * wa + sign * values[B + k] * wb;
    return out;
  }
  if (track.interp === 1 || !track.inTan || !track.outTan) {
    for (let k = 0; k < size; k++) out[k] = values[A + k] + (values[B + k] - values[A + k]) * u;
    return out;
  }
  const ot = track.outTan, it = track.inTan;
  if (track.interp === 2) {
    // Hermite
    const u2 = u * u, u3 = u2 * u;
    const h1 = 2 * u3 - 3 * u2 + 1, h2 = -2 * u3 + 3 * u2, h3 = u3 - 2 * u2 + u, h4 = u3 - u2;
    for (let k = 0; k < size; k++) out[k] = h1 * values[A + k] + h2 * values[B + k] + h3 * ot[A + k] + h4 * it[B + k];
    return out;
  }
  // Bezier
  const iu = 1 - u;
  for (let k = 0; k < size; k++) out[k] = iu * iu * iu * values[A + k] + 3 * iu * iu * u * ot[A + k] + 3 * iu * u * u * it[B + k] + u * u * u * values[B + k];
  return out;
}

const IDENTITY3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** A layer's texture coordinate transform (column-major 3×3) at a moment: scaled and turned
 *  about the texture's centre, then moved; identity without an animation. */
export function textureMatrix(anim: TextureAnim | undefined, clock: Clock, globalSeqs: number[]): Float32Array {
  return anim ? textureMatrixInto(anim, clock, globalSeqs, new Float32Array(9)) : IDENTITY3;
}

/** textureMatrix() of an animation into `out` (all of it written). */
function textureMatrixInto(anim: TextureAnim, clock: Clock, globalSeqs: number[], out: Float32Array): Float32Array {
  const tr = sampleHeldInto(anim.translation, clock, globalSeqs, NO_MOVE, TEX_T);
  const tx = tr[0], ty = tr[1];
  const q = sampleHeldInto(anim.rotation, clock, globalSeqs, NO_TURN, TEX_R);
  const sc = sampleHeldInto(anim.scaling, clock, globalSeqs, NO_SCALE, TEX_S);
  const sx = sc[0], sy = sc[1];
  // Only the turn about Z applies to a 2D texture.
  const angle = 2 * Math.atan2(q[2], q[3]);
  const c = Math.cos(angle), s = Math.sin(angle);
  const ax = c * sx, ay = s * sx, bx = -s * sy, by = c * sy;
  // uv' = centre + R·S·(uv − centre) + t
  out[0] = ax; out[1] = ay; out[2] = 0; out[3] = bx; out[4] = by; out[5] = 0;
  out[6] = 0.5 + tx - (ax + bx) * 0.5; out[7] = 0.5 + ty - (ay + by) * 0.5; out[8] = 1;
  return out;
}
const TEX_T: number[] = [], TEX_R: number[] = [], TEX_S: number[] = [];

/** Nodes parents first (cached per model). */
const nodeOrders = new WeakMap<Model, number[]>();
function nodeOrder(model: Model): number[] {
  let order = nodeOrders.get(model);
  if (!order) {
    const depth = (id: number, guard = 0): number => {
      const n = model.nodes[id];
      return !n || n.parentId < 0 || guard > 256 ? 0 : 1 + depth(n.parentId, guard + 1);
    };
    order = model.nodes.map((n, i) => (n ? i : -1)).filter((i) => i >= 0).sort((a, b) => depth(a) - depth(b));
    nodeOrders.set(model, order);
  }
  return order;
}

/** A node's translation, rotation and scaling without a key (read only). */
const NO_MOVE = [0, 0, 0], NO_TURN = [0, 0, 0, 1], NO_SCALE = [1, 1, 1];

/** Model-space matrix of every node (by object id) at a moment of an animation. */
export function poseNodes(model: Model, clock: Clock): Mat4[] {
  return poseNodesInto(model, clock, []);
}

/** poseNodes() into `world`: the matrices already in it are written over (a pose made frame after frame makes no new
 *  ones), the missing ones made. */
export function poseNodesInto(model: Model, clock: Clock, world: Mat4[]): Mat4[] {
  // The samples go into the same three arrays node after node: mat4.node only reads them.
  const T = POSE_T, R = POSE_R, S = POSE_S, pivot = POSE_PIVOT;
  // Which nodes this pose has made: a parent only counts once it has (a broken file's parent loop, or a parent posed
  // after its child, finds last pose's matrix in `world`, which poseNodes never had).
  if (posedStamp.length < model.nodes.length) posedStamp = new Uint32Array(Math.max(model.nodes.length, posedStamp.length * 2));
  const stamp = ++poseStamp;
  for (const id of nodeOrder(model)) {
    const n = model.nodes[id];
    pivot[0] = model.pivots[id * 3] ?? 0; pivot[1] = model.pivots[id * 3 + 1] ?? 0; pivot[2] = model.pivots[id * 3 + 2] ?? 0;
    const t = sampleInto(n.translation, clock, model.globalSequences, NO_MOVE, T) as Vec3;
    const r = sampleInto(n.rotation, clock, model.globalSequences, NO_TURN, R);
    const s = sampleInto(n.scaling, clock, model.globalSequences, NO_SCALE, S) as Vec3;
    const parent = n.parentId >= 0 && posedStamp[n.parentId] === stamp ? world[n.parentId] : undefined;
    posedStamp[id] = stamp;
    // A child's own matrix is only a step on the way: it's made in a scratch matrix.
    const out = world[id] ?? (world[id] = new Float32Array(16));
    if (parent) mat4.mul(parent, mat4.node(pivot, t, r, s, LOCAL), out); else mat4.node(pivot, t, r, s, out);
  }
  return world;
}
/** poseNodesInto's samples, node after node (nothing keeps them past the node's matrix). */
const POSE_T: number[] = [], POSE_R: number[] = [], POSE_S: number[] = [], POSE_PIVOT: Vec3 = [0, 0, 0];
let posedStamp = new Uint32Array(256), poseStamp = 0;
/** poseNodes' scratch matrix for a child node's own transform. */
const LOCAL = new Float32Array(16);

/** Whether a track gives the same value at every moment of a sequence (or of its global sequence),
 *  going by what sample() does: no key or one key in it, or keys that are all the same and are
 *  interpolated without tangents. Hermite and Bezier curves bend between equal keys, so they count as moving. */
export function trackStill(track: Track | undefined, seqStart: number, seqEnd: number, globalSeqs: number[]): boolean {
  if (!track || track.times.length === 0) return true;
  let start = seqStart, end = seqEnd;
  if (track.globalSeq >= 0) {
    const dur = globalSeqs[track.globalSeq] ?? 0;
    if (dur <= 0) return true;
    start = 0; end = dur;
  }
  const { times, values, size } = track;
  let first = -1, keys = 0;
  for (let i = 0; i < times.length; i++) {
    if (times[i] < start || times[i] > end) continue;
    keys++;
    if (first < 0) { first = i; continue; }
    for (let k = 0; k < size; k++) if (values[i * size + k] !== values[first * size + k]) return false;
  }
  if (keys < 2 || track.interp === 0) return true;
  // Equal quaternions are slerped into themselves only when they're of unit length (slerp normalises).
  if (size === 4) return Math.abs(Math.hypot(values[first * 4], values[first * 4 + 1], values[first * 4 + 2], values[first * 4 + 3]) - 1) < 1e-4;
  return track.interp === 1 || !track.inTan || !track.outTan;
}

/** Whether nothing a pose gives (node matrices, geoset opacity and colour, layer opacity, texture and
 *  texture transform) changes during the sequence from `seqStart` to `seqEnd`: then posing it again is the same pose. */
export function poseStill(model: Model, seqStart: number, seqEnd: number): boolean {
  const gs = model.globalSequences, still = (t: Track | undefined) => trackStill(t, seqStart, seqEnd, gs);
  for (const n of model.nodes) if (n && !(still(n.translation) && still(n.rotation) && still(n.scaling))) return false;
  for (const ga of model.geosetAnims) if (!still(ga.alphaTrack) || !still(ga.colorTrack)) return false;
  for (const mat of model.materials) for (const l of mat.layers) if (!still(l.alphaTrack) || !still(l.textureTrack)) return false;
  for (const ta of model.textureAnims) if (ta && !(still(ta.translation) && still(ta.rotation) && still(ta.scaling))) return false;
  return true;
}

/** standClock's Stand animations per model (its sequence list) and look (the props joined). */
const standChoices = new WeakMap<Model["sequences"], Map<string, Model["sequences"]>>();

/** The Stand animations of a look (see ./stand), chosen once per model and look. */
export function standChoice(model: Model, props: readonly string[] = []): Model["sequences"] {
  // Asked for every animated model each frame: the choice (words of every animation name) is made once per look.
  let looks = standChoices.get(model.sequences);
  if (!looks) standChoices.set(model.sequences, (looks = new Map()));
  const look = props.join(",");
  let stands = looks.get(look);
  if (!stands) {
    const dead = props.includes(DEAD_LOOK) ? deadSequence(model.sequences) : undefined;
    looks.set(look, (stands = dead ? [dead] : standSequences(model.sequences, props)));
  }
  return stands;
}

/** The start of the Stand animation of a look (see ./stand): how placed objects stand. `variant` picks among the
 *  model's Stand, Stand 2, … (any whole number: it wraps). */
export function standClock(model: Model, props: readonly string[] = [], variant = 0): Clock {
  const stands = standChoice(model, props);
  const stand = stands[stands.length ? ((Math.trunc(variant) % stands.length) + stands.length) % stands.length : 0];
  // A destructable placed dead stands at the last frame of its Death animation, not played (stand.ts deadSequence).
  if (stand && props.includes(DEAD_LOOK) && stand === deadSequence(model.sequences)) return { frame: stand.end, seqStart: stand.start, seqEnd: stand.end, time: 0, hold: true };
  return { frame: stand?.start ?? 0, seqStart: stand?.start ?? 0, seqEnd: stand?.end ?? 0, time: 0 };
}

// ------------------------------------------------------------------ team colours

export const TEAM_COLORS: [string, Vec3][] = [
  ["Red", [255, 3, 3]], ["Blue", [0, 66, 255]], ["Teal", [28, 230, 185]], ["Purple", [84, 0, 129]],
  ["Yellow", [255, 252, 1]], ["Orange", [254, 138, 14]], ["Green", [32, 192, 0]], ["Pink", [229, 91, 176]],
  ["Gray", [149, 150, 151]], ["Light Blue", [126, 191, 241]], ["Dark Green", [16, 98, 70]], ["Brown", [78, 42, 4]],
  ["Maroon", [155, 0, 0]], ["Navy", [0, 0, 195]], ["Turquoise", [0, 234, 255]], ["Violet", [190, 0, 254]],
  ["Wheat", [235, 205, 135]], ["Peach", [248, 164, 139]], ["Mint", [191, 255, 128]], ["Lavender", [220, 185, 235]],
  ["Coal", [40, 40, 40]], ["Snow", [235, 240, 255]], ["Emerald", [0, 120, 30]], ["Peanut", [164, 111, 51]],
];

/** A run's team for models that show no player colour (the ground's foliage, whose ORM textures' alpha isn't a team
 *  colour mask: it would turn their grass red): the colour multiplies by white, the team colour texture is white. */
export const NO_TEAM = -1;
const WHITE_RGB: Vec3 = [255, 255, 255];

/** The slot each texture fills in the model's HD layers (diffuse, normal, ORM: the first three of a layer's list), as
 *  the suffix of its set's files. A texture in no HD layer isn't in the map. */
export function hdSlots(model: Pick<Model, "materials">): Map<number, "_Diffuse" | "_Normal" | "_ORM"> {
  const slot = new Map<number, "_Diffuse" | "_Normal" | "_ORM">();
  for (const mat of model.materials) for (const l of mat.layers) {
    if (l.textureIds.length >= 3) (["_Diffuse", "_Normal", "_ORM"] as const).forEach((s, k) => slot.set(l.textureIds[k], s));
  }
  return slot;
}

/** Textures for replaceable ids other than team colour/glow. */
export const REPLACEABLE: Record<number, string> = {
  11: "ReplaceableTextures\\Cliff\\Cliff0.blp",
  31: "ReplaceableTextures\\LordaeronTree\\LordaeronSummerTree.blp",
  32: "ReplaceableTextures\\AshenvaleTree\\AshenTree.blp",
  33: "ReplaceableTextures\\BarrensTree\\BarrensTree.blp",
  34: "ReplaceableTextures\\NorthrendTree\\NorthTree.blp",
  35: "ReplaceableTextures\\Mushroom\\MushroomTree.blp",
  36: "ReplaceableTextures\\RuinsTree\\RuinsTree.blp",
  37: "ReplaceableTextures\\OutlandMushroomTree\\MushroomTree.blp",
};

// ------------------------------------------------------------------ shaders

/** The border shade's uniforms (EdgeShade), the same in both stages: the texture spread over uEdgeRect (x, y, width,
 *  height), the tiles' grid uEdgeTiles (x, y of the first tile, its size, texels per tile), uEdgeMode (0: none,
 *  1: per pixel, 2: per instance by the shade at its origin, 3: per instance, full where the tile under its origin is
 *  shaded). */
const EDGE_UNIFORMS = "uniform highp sampler2D uEdge; uniform highp vec4 uEdgeRect; uniform highp vec4 uEdgeTiles; uniform highp float uEdgeMode; uniform highp vec2 uEdgeReach; uniform highp vec4 uEdgeStretch;";

/** The border shade's alpha at `uv`, its dark grown by `r` (texture units, x and y; area.ts BorderSpread.reach): the
 *  largest of the texel there and one `r` away along each axis, so a straight fade moves `r` further into the playable
 *  map, unchanged in shape. The ground's shade (terrain-viewer GROUND_FS, OVERLAY_FS, BORDER_HD_FS) and the models'
 *  (edgeShade) read it alike. highp whatever the shader's default: a big map's texture coordinates at mediump are
 *  4 units apart near its far edge (the SD fade came out in 4 pixel steps on the east edge). */
export const REACHED_ALPHA_GLSL = `highp float reachedAlpha(sampler2D t, highp vec2 uv, highp vec2 r) {
  highp float a = texture(t, uv).a;
  if (r.x <= 0.0 && r.y <= 0.0) return a;
  return max(a, max(max(texture(t, uv - vec2(r.x, 0.0)).a, texture(t, uv + vec2(r.x, 0.0)).a), max(texture(t, uv - vec2(0.0, r.y)).a, texture(t, uv + vec2(0.0, r.y)).a)));
}`;

/** The border shade's alpha with its fade stretched (area.ts borderStretch: s.xy the further reach in texture units,
 *  s.z the stretch over a cell, s.w the full shade; all 0: reachedAlpha as it is), as area.ts stretchedBorderAlpha:
 *  the fade made longer by the stretch on its lit side, its dark end where it was. Needs REACHED_ALPHA_GLSL before it. */
export const BORDER_ALPHA_GLSL = `highp float borderAlpha(sampler2D t, highp vec2 uv, highp vec2 r, highp vec4 s) {
  highp float a0 = reachedAlpha(t, uv, r);
  if (s.z <= 0.0 || s.w <= 0.0) return a0;
  highp float a1 = reachedAlpha(t, uv, r + s.xy);
  highp float l0 = clamp(1.0 - a0 / s.w, 0.0, 1.0), l1 = clamp(1.0 - a1 / s.w, 0.0, 1.0);
  if (l0 - l1 < 1e-4) return a0;
  highp float lit = (l1 > 1e-3 ? l1 + s.z : l0) / (1.0 + s.z);
  return s.w * (1.0 - clamp(lit, 0.0, 1.0));
}`;

/** HD's border fade with its knee (area.ts hdBorderKnee): `a` the shade's alpha with its plain fade, `full` the full
 *  shade's (0: no knee, `a` as it is). */
export const HD_BORDER_KNEE_GLSL = `highp float hdBorderKnee(highp float a, highp float full) {
  if (a <= 0.0 || full <= 0.0 || a >= full) return max(a, 0.0);
  highp float t = 1.0 - a / full, dark = 1.0 - full, mid = sqrt(dark);
  return 1.0 - (t < 0.5 ? mix(dark, mid, 2.0 * t) : mix(mid, 1.0, 2.0 * t - 1.0));
}`;

const VS = `#version 300 es
precision highp float;
in vec3 aPos; in vec3 aNormal; in vec2 aUV; in vec2 aUV2; in vec4 aBones; in vec4 aWeights;
// The instance's world transform: one per instance, so every copy of a model in a batch is one draw.
in mat4 aWorld;
uniform mat4 uViewProj;
// Texture animation (TXAN) of the layer: identity without one.
uniform mat3 uTexMatrix;
// The layer's texture coordinate set (CoordId): 1 takes aUV2 (the geoset's second set, else its first).
uniform float uCoord;
uniform highp sampler2D uBones;
// The start moments (phases) of the animation posed one after the other in uBones from texel uBoneBase on (the model's
// range of the texture every model shares: BoneStore): x how many, y texels apart. An instance names its phase in its
// world matrix's element [0][3], which a placement leaves 0 (see INSTANCE_BYTES).
uniform ivec2 uPhases; uniform int uBoneBase;
// Optional ground height map (RGBA32F, one texel per terrain corner: r = ground height without layers,
// gba = terrain cornerNormal): cliff models follow it. uHeightRect = world x/y of corner (0,0), corners per row/col.
uniform highp sampler2D uHeight; uniform float uUseHeight; uniform vec4 uHeightRect; uniform float uCliffFoot;
// The wind (sway.ts): x the time in seconds, y the strength; 0 strength: still.
uniform vec2 uSway;
${EDGE_UNIFORMS}
out vec3 vNormal; out vec2 vUV; out highp vec3 vWorldPos; out float vFlat;
// The border shade of the whole instance, at its origin (EdgeShade's "object" and "tile").
flat out float vEdge;
${FOG_VS}
float instanceEdge() {
  if (uEdgeMode < 1.5) return 0.0;
  highp vec2 o = aWorld[3].xy;
  if (uEdgeMode < 2.5) return texture(uEdge, (o - uEdgeRect.xy) / uEdgeRect.zw).a;
  // The texel in the middle of the tile under the origin: its cells all lie in that tile, so it's shaded exactly where
  // the tile lies past the playable map.
  ivec2 t = ivec2(floor((o - uEdgeTiles.xy) / uEdgeTiles.z) * uEdgeTiles.w + 0.5 * uEdgeTiles.w);
  return texelFetch(uEdge, clamp(t, ivec2(0), textureSize(uEdge, 0) - 1), 0).a > 0.0 ? 1.0 : 0.0;
}
${SWAY_GLSL}
vec4 groundAt(vec2 p) {
  vec2 g = clamp((p - uHeightRect.xy) / 128.0, vec2(0.0), uHeightRect.zw - 1.0);
  ivec2 i0 = ivec2(floor(g)), i1 = min(i0 + 1, ivec2(uHeightRect.zw) - 1);
  vec2 f = g - vec2(i0);
  vec4 a = mix(texelFetch(uHeight, i0, 0), texelFetch(uHeight, ivec2(i1.x, i0.y), 0), f.x);
  vec4 b = mix(texelFetch(uHeight, ivec2(i0.x, i1.y), 0), texelFetch(uHeight, i1, 0), f.x);
  return mix(a, b, f.y);
}
mat4 bone(float id, int at) {
  int i = at + int(id) * 4;
  return mat4(texelFetch(uBones, ivec2(i % 1024, i / 1024), 0), texelFetch(uBones, ivec2((i + 1) % 1024, (i + 1) / 1024), 0),
              texelFetch(uBones, ivec2((i + 2) % 1024, (i + 2) / 1024), 0), texelFetch(uBones, ivec2((i + 3) % 1024, (i + 3) / 1024), 0));
}
${BILLBOARD_GLSL}
void main() {
  mat4 placed = aWorld;
  int phase = max(int(placed[0][3] + 0.5), 0) % max(uPhases.x, 1);
  placed[0][3] = 0.0;
  int at = uBoneBase + phase * uPhases.y;
  mat4 m = aWeights.x * bone(aBones.x, at) + aWeights.y * bone(aBones.y, at) + aWeights.z * bone(aBones.z, at) + aWeights.w * bone(aBones.w, at);
  if (aWeights.x + aWeights.y + aWeights.z + aWeights.w < 0.001) m = mat4(1.0);
  vNormal = mat3(placed) * mat3(m) * aNormal;
  vUV = (uTexMatrix * vec3(uCoord > 0.5 ? aUV2 : aUV, 1.0)).xy;
  vec4 world = placed * m * vec4(aPos, 1.0);
  // Bones on billboarded nodes (billboard.ts) face the screen: each bone's share placed apart.
  if (uBillboards > 0 && aWeights.x + aWeights.y + aWeights.z + aWeights.w >= 0.001) {
    vec3 p = vec3(0.0), n = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      float w = aWeights[i];
      if (w <= 0.0) continue;
      mat4 toWorld = placed * bone(aBones[i], at);
      int k = billboardOf(aBones[i]);
      if (k < 0) { p += w * (toWorld * vec4(aPos, 1.0)).xyz; n += w * mat3(toWorld) * aNormal; }
      else { p += w * billboardPlace(toWorld, uBillboard[k].xyz, aPos); n += w * billboardAxes() * aNormal; }
    }
    world = vec4(p, 1.0);
    vNormal = n;
  }
  if (uSway.y > 0.0) world.xy += swayOffset(uSway.x, uSway.y, world.z - placed[3].z, placed[3].xy, world.xy);
  vFlat = 0.0;
  if (uUseHeight > 0.5) {
    vec4 g = groundAt(world.xy);
    world.z += g.r;
    // A cliff's top and foot are ground: shaded with the terrain's corner normal there (without layers or jumps),
    // not the model's own or layer-stripped finite difference.
    vec3 n = normalize(vNormal);
    float flatness = smoothstep(0.85, 0.95, n.z);
    // A cliff model's strip along its foot rises to the face with the face's tilted normals, which differ between a
    // tile's two sides: lit by them, each tile's foot is a dark block. The World Editor shows it lit as the ground.
    // (The face's own vertices at a level's height look sideways, n.z about 0.1.)
    if (uCliffFoot > 0.0 && n.z > 0.3 && mod(aPos.z + 0.5, 128.0) <= uCliffFoot + 0.5) flatness = 1.0;
    if (uCliffFoot > 0.0 && n.z > 0.75 && abs(mod(aPos.z, 128.0) - 64.0) <= 1.0) flatness = 1.0;
    vFlat = flatness;
    if (flatness > 0.0) vNormal = mix(n, normalize(g.gba), flatness);
  }
  vWorldPos = world.xyz;
  vEdge = instanceEdge();
  gl_Position = uViewProj * world;
  vFogDepth = gl_Position.w;
  vFogZ = world.z;
}`;

/** Upper bound of pre-curve linear light stored in 8-bit overCopy when compositing HD blended model layers. */
export const MODEL_LINEAR_SCALE = 4;

const FS = `#version 300 es
precision mediump float;
in vec3 vNormal; in vec2 vUV; in highp vec3 vWorldPos; in float vFlat;
uniform sampler2D uTex; uniform vec4 uColor; uniform float uAlphaTest; uniform float uUnshaded; uniform float uAlphaMip;
// uShadowPass 1: drawing the sun's shadow map (depth only): what the alpha test keeps casts.
uniform float uShadowPass;
// uMipCap (DrawOptions.mipCap): the diffuse texture read at most at this mip level; below 0: the hardware's choice.
uniform float uMipCap;
// uLinearPass 0: normal draw; 1: pre-curve linear HDR colour scaled by MODEL_LINEAR_SCALE; 2: keep pass (1, 0, 0, c.a).
uniform float uLinearPass;
// uOpaque 1: an opaque layer (filter mode None), whose texture's alpha doesn't count (layerAlpha).
uniform float uOpaque;
// HD materials: the ORM texture's alpha masks where team colour goes.
uniform sampler2D uOrm; uniform float uHd; uniform vec3 uTeam; uniform vec4 uMix;
// HD materials' emissive texture (slot 3): light of its own, added unlit; uGlow 0 without one.
uniform sampler2D uEmissive; uniform float uGlow;
// Scene light: direction toward it, diffuse and ambient colour (intensity included).
uniform vec3 uLightDir; uniform vec3 uDiffuse; uniform vec3 uAmbient;
// The map's border shade (EdgeShade): how far the colour goes to uEdgeColor, as the ground under the shade's overlay goes
// to black. uEdgeMode 1: the shade's alpha at the pixel's world x, y; 2 and 3: worked out per instance (vEdge).
${EDGE_UNIFORMS}
uniform vec3 uEdgeColor;
uniform highp float uEdgeKnee;
flat in float vEdge;
// The ground's shadows (GroundShadow), for the models that are part of the ground; uGroundDark 0 for the others.
uniform float uGroundLit; uniform sampler2D uGroundShadow; uniform highp vec4 uGroundRect; uniform vec2 uGroundShift; uniform vec2 uGroundDark;
uniform float uFlatPow; uniform float uFlatFloor;
out vec4 outColor;
${FOG_FS}
${TONE_FS}
${HD_CURVE_GLSL}
${GROUND_LIGHT_FS}
${BAKED_SHADOW_GLSL}
${SUN_FS}
${REACHED_ALPHA_GLSL}
${BORDER_ALPHA_GLSL}
${HD_BORDER_KNEE_GLSL}
${POINT_LIGHTS_GLSL}
float edgeShade() {
  if (uEdgeMode < 0.5) return 0.0;
  return uEdgeMode < 1.5 ? borderAlpha(uEdge, (vWorldPos.xy - uEdgeRect.xy) / uEdgeRect.zw, uEdgeReach, uEdgeStretch) : vEdge;
}
// The shade over a colour: SD's plain mix towards uEdgeColor; HD's in linear light, keeping srgbToLinear(1 - s) of
// the colour's light, as the ground under the border (terrain-viewer BORDER_HD_FS, area.ts hdBorderKeep).
vec3 edged(vec3 c, float s) {
  if (s <= 0.0) return c;
  if (uTone < 1.5) return mix(c, fogged(uEdgeColor), s);
  s = hdBorderKnee(s, uEdgeKnee);
  return linearToSrgb(mix(srgbToLinear(fogged(uEdgeColor)), srgbToLinear(c), srgbToLinear(vec3(1.0 - s)).r));
}
void main() {
  vec4 c = texture(uTex, vUV);
  if (uMipCap >= 0.0) {
    highp vec2 texel = vUV * vec2(textureSize(uTex, 0));
    highp vec2 d = max(abs(dFdx(texel)), abs(dFdy(texel)));
    c = textureLod(uTex, vUV, min(max(0.0, log2(max(max(d.x, d.y), 1e-6))), uMipCap));
  }
  // uAlphaMip (DrawOptions.alphaMip): the alpha grows with the mip level read, so thin cut-out shapes (grass blades),
  // whose alpha the smaller mips average away, stay as thick from afar as up close.
  if (uAlphaMip > 0.0) {
    highp vec2 texel = vUV * vec2(textureSize(uTex, 0));
    highp vec2 d = max(abs(dFdx(texel)), abs(dFdy(texel)));
    c.a *= 1.0 + max(0.0, log2(max(max(d.x, d.y), 1e-6))) * uAlphaMip;
  }
  c.a *= uColor.a;
  if (uOpaque > 0.5) c.a = uColor.a;
  if (c.a < uAlphaTest) discard;
  if (uShadowPass > 0.5) { outColor = vec4(1.0); return; }
  if (uLinearPass > 1.5) { outColor = vec4(1.0, 0.0, 0.0, c.a); return; }
  if (uHd > 0.5) c.rgb = mix(c.rgb, c.rgb * uTeam, texture(uOrm, vUV).a);
  c.rgb *= uColor.rgb;
  float lit = uUnshaded > 0.5 ? 1.0 : sunLit(vWorldPos, vNormal);
  // What is part of the ground is lit as the ground is (groundLight, with its floor uGroundFloor: tone.ts
  // HD_GROUND_MODEL_FLOOR): objectLight's fill would light a cliff's face that looks away from the sun half as bright as
  // flat ground.
  // HD metals take less of the ambient light (HD_METAL_AMBIENT).
  vec3 amb = uAmbient;
  if (uHd > 0.5 && uTone > 1.5) { vec4 o = texture(uOrm, vUV); amb *= 1.0 - ${HD_METAL_AMBIENT.toFixed(3)} * o.b; }
  vec3 light;
  if (uUnshaded > 0.5) light = vec3(1.0);
  else if (uGroundLit > 0.5) {
    light = groundLight(uAmbient, uDiffuse, vNormal, uLightDir, lit);
    if (vFlat > 0.0 && uTone > 1.5) {
      vec3 flatL = groundLightWith(uAmbient, uDiffuse, hdGroundNormal(vNormal), uLightDir, lit, 1.0, uFlatPow, uFlatFloor);
      light = mix(light, flatL, vFlat);
    }
  } else {
    light = objectLight(amb, uDiffuse, vNormal, uLightDir, lit);
  }
  // The placed models' lights (POINT_LIGHTS_GLSL; DrawOptions.points), on all but the unshaded.
  if (uPointCount > 0 && uUnshaded < 0.5) light += pointLights(vWorldPos, normalize(vNormal));
  vec3 glow = uGlow > 0.5 ? texture(uEmissive, vUV).rgb * uColor.rgb : vec3(0.0);
  // The ground's baked shadow goes on the texture, before the light (tone.ts BAKED_SHADOW); an object's shadow image after it.
  float bakedShare = 0.0, stampLeft = 1.0;
  if (uGroundDark.x + uGroundDark.y > 0.0) {
    highp vec2 at = (vWorldPos.xy - uGroundRect.xy) / uGroundRect.zw;
    bakedShare = texture(uGroundShadow, at).r * uGroundDark.x / ${BAKED_SHADOW.mean.toFixed(3)};
    stampLeft = stampOver(bakedShare, texture(uGroundShadow, at - uGroundShift).g * uGroundDark.y);
  }
  if (uLinearPass > 0.5) {
    vec3 base = bakedShadow(c.rgb, bakedShare);
    vec3 x = hdSaturated((srgbToLinear(clamp(base, 0.0, 1.0)) * max(light, vec3(0.0)) + srgbToLinear(clamp(glow, 0.0, 1.0))) * ${HD_EXPOSURE.toFixed(3)}) * stampLeft;
    if (uMix.a > 0.0) x = mix(x, hdUncurve(srgbToLinear(uMix.rgb)), uMix.a);
    float f = fogFactor();
    if (f > 0.0) x = mix(x, hdUncurve(srgbToLinear(uFogColor.rgb)), f);
    float e = edgeShade();
    if (e > 0.0) {
      e = hdBorderKnee(e, uEdgeKnee);
      float ke = srgbToLinear(vec3(clamp(1.0 - e, 0.0, 1.0))).r;
      x = mix(hdUncurve(srgbToLinear(fogged(uEdgeColor))), x, ke);
    }
    outColor = vec4(clamp(x / ${MODEL_LINEAR_SCALE.toFixed(1)}, 0.0, 1.0), c.a);
    return;
  }
  vec3 col = tonedGlow(bakedShadow(c.rgb, bakedShare), light, glow) * stampLeft;
  outColor = vec4(edged(fogged(mix(col, uMix.rgb, uMix.a)), edgeShade()), c.a);
}`;

const LINE_VS = `#version 300 es
in vec3 aPos; uniform mat4 uViewProj;
void main() { gl_Position = uViewProj * vec4(aPos, 1.0); }`;
const LINE_FS = `#version 300 es
precision mediump float; uniform vec4 uColor; out vec4 outColor;
void main() { outColor = uColor; }`;

export function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(log ?? "shader error");
    }
    return s;
  };
  const p = gl.createProgram()!;
  const shaders: WebGLShader[] = [];
  try {
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = shader(type, src);
      shaders.push(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link error");
    return p;
  } catch (e) {
    gl.deleteProgram(p);
    throw e;
  } finally {
    // A shader that is attached lives as long as its program; the program is what's kept (and deleted).
    for (const s of shaders) gl.deleteShader(s);
  }
}

// ------------------------------------------------------------------ GPU model

/** A vertex array and where its instance attributes point now, so they're only set again when that changes. */
interface InstancedVao {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer | null;
  first: number;
}

interface GpuGeoset {
  vao: InstancedVao;
  indexCount: number;
  /** The wireframe's vertex array and index count: made at the first wireframe draw (few views ever show one). */
  wire: () => { vao: InstancedVao; count: number };
  /** Deletes what upload made: the vertex array, its buffers, and the wireframe's array and indices if wire() made them. */
  free: () => void;
  materialId: number;
  geosetId: number;
}

export interface Stats {
  vertices: number;
  triangles: number;
  geosets: number;
  nodes: number;
  textures: number;
}

/** The model's stored extent, or (when it's empty, as in many HD models)
 *  the bind-pose box of the full-detail geosets. */
export function bounds(model: Model): Pick<Extent, "min" | "max"> {
  const e = model.extent;
  if (e.max.some((v, i) => v > e.min[i])) return e;
  let box = geosetBounds.get(model);
  if (!box) geosetBounds.set(model, (box = boundsOfGeosets(model)));
  return box;
}

/** The bind-pose boxes made so far: a walk over every vertex, asked for at each plan of the cliffs and the objects. */
const geosetBounds = new WeakMap<Model, Pick<Extent, "min" | "max">>();

function boundsOfGeosets(model: Model): Pick<Extent, "min" | "max"> {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const g of model.geosets) {
    if (g.lod > 0) continue;
    for (let i = 0; i < g.positions.length; i++) {
      const v = g.positions[i]!, k = i % 3;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return min[0] <= max[0] ? { min, max } : { min: [-50, -50, 0], max: [50, 50, 100] };
}

/** The (up to) four bones of every vertex of a geoset and their weights, as the shader takes them (aBones, aWeights):
 *  HD skin weights, or a classic vertex group's bones, weighed alike. */
function vertexBones(g: Model["geosets"][number]): { bones: Float32Array; weights: Float32Array } {
  const n = g.positions.length / 3;
  const bones = new Float32Array(n * 4), weights = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    if (g.skin) {
      for (let k = 0; k < 4; k++) {
        bones[v * 4 + k] = g.groups[g.skin[v * 8 + k]]?.[0] ?? 0;
        weights[v * 4 + k] = g.skin[v * 8 + 4 + k] / 255;
      }
    } else {
      const group = g.groups[g.vertexGroups[v]] ?? [];
      const used = group.slice(0, 4);
      used.forEach((id, k) => { bones[v * 4 + k] = id; weights[v * 4 + k] = 1 / used.length; });
    }
  }
  return { bones, weights };
}

/** What a pick reads of a geoset (terrain-viewer meshpick rayMesh). */
export type PickGeoset = Pick<Model["geosets"][number], "positions" | "faces" | "lod">;
/** A model's geosets as a pose draws them (ModelGpu.posedMesh), and the box of their full-detail vertices (null: none). */
export interface PosedMesh { geosets: readonly PickGeoset[]; box: { min: Vec3; max: Vec3 } | null }

/** vertexBones per geoset, made when a pick first needs them. */
const pickBones = new WeakMap<Model["geosets"][number], { bones: Float32Array; weights: Float32Array }>();

/** A geoset's vertices moved by bone matrices as the shader moves them (VS main: the weighed sum of the vertex's bones'
 *  matrices; none weighed: where it is), the matrices read from `data` (column-major, node id × 16 floats after `at`). */
function skinnedPositions(g: Model["geosets"][number], data: Float32Array, at: number): Float32Array {
  let skin = pickBones.get(g);
  if (!skin) pickBones.set(g, (skin = vertexBones(g)));
  const { bones, weights } = skin, p = g.positions, n = p.length / 3, out = new Float32Array(p.length);
  for (let v = 0; v < n; v++) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const w0 = weights[v * 4], w1 = weights[v * 4 + 1], w2 = weights[v * 4 + 2], w3 = weights[v * 4 + 3];
    if (w0 + w1 + w2 + w3 < 0.001) { out[v * 3] = x; out[v * 3 + 1] = y; out[v * 3 + 2] = z; continue; }
    let ox = 0, oy = 0, oz = 0;
    for (let j = 0; j < 4; j++) {
      const w = weights[v * 4 + j];
      if (w === 0) continue;
      const o = at + bones[v * 4 + j] * 16;
      ox += w * (data[o] * x + data[o + 4] * y + data[o + 8] * z + data[o + 12]);
      oy += w * (data[o + 1] * x + data[o + 5] * y + data[o + 9] * z + data[o + 13]);
      oz += w * (data[o + 2] * x + data[o + 6] * y + data[o + 10] * z + data[o + 14]);
    }
    out[v * 3] = ox; out[v * 3 + 1] = oy; out[v * 3 + 2] = oz;
  }
  return out;
}

/** How many moments of a sequence the phases past the first are blended from (ModelGpu.posePhases). */
export const PHASE_BINS = 64;

/** Bytes per instance in an instance buffer: its world matrix, 16 floats, column-major. Element 3 (column 0, row 3),
 *  0 in any placement, carries the instance's phase instead: which of the start moments posePhases posed it stands in
 *  (0 for the first; the shader reads it and puts the 0 back). */
export const INSTANCE_BYTES = 64;

/** Instances of one model to draw together, one draw per layer: their world matrices one after the
 *  other in `buffer` (INSTANCE_BYTES each), in runs of one player colour. Only layers that show the
 *  player colour are drawn run by run. */
export interface InstanceRuns {
  buffer: WebGLBuffer | null;
  /** Consecutive instances of one player colour: the first one's index in the buffer, and how many. */
  runs: { team: number; first: number; count: number }[];
}

const UNIFORMS = ["uViewProj", "uBones", "uPhases", "uBoneBase", "uTex", "uOrm", "uEmissive", "uGlow", "uHd", "uTeam", "uColor", "uAlphaTest", "uAlphaMip", "uMipCap", "uUnshaded", "uOpaque", "uHeight", "uUseHeight", "uHeightRect", "uCliffFoot", "uSway", "uGroundShadow", "uGroundLit", "uGroundRect", "uGroundShift", "uGroundDark", "uGroundHd", "uGroundPow", "uGroundFloor", "uFlatPow", "uFlatFloor", "uMix", "uFogColor", "uFogRange", "uFogStyle", "uTone", "uShadeWrap", "uSunFill", "uFloor", "uLightDir", "uDiffuse", "uAmbient", "uTexMatrix", "uCoord", "uShadowPass", "uLinearPass", "uSunShadow", "uSunLookup", "uSunOn", "uSunTexel", "uSunStep", "uEdge", "uEdgeRect", "uEdgeTiles", "uEdgeMode", "uEdgeColor", "uEdgeReach", "uEdgeStretch", "uEdgeKnee", "uBillboard", "uBillboards", "uPointCount", "uPointPos", "uPointColor", "uPointFall"] as const;

/** Texture unit of the border shade (EdgeShade): past the sun's map (5) and the ground's shadows (6). */
const EDGE_UNIT = 7;
/** The texture unit of a ground model's shadows (GroundShadow). */
const GROUND_SHADOW_UNIT = 6;
/** Every texture unit the model shader samples (bones, diffuse, ORM, height, emissive, the sun's map, the ground's
 *  shadows, the border shade). A texture a model draw renders into (a depth picture) must not stay bound on one of
 *  these: WebGL refuses every draw of that program into it (a feedback loop), whether the sampler is read or not. */
export const MODEL_TEXTURE_UNITS: readonly number[] = [0, 1, 2, 3, 4, SUN_UNIT, GROUND_SHADOW_UNIT, EDGE_UNIT];

/** What a layer of a filter mode turns into under the border shade, at full shade: black for what covers or adds,
 *  and for a layer that multiplies what's behind it the colour that changes nothing there (fogColorForBlend), since
 *  what's behind it is shaded already. */
export const edgeColorForBlend = (filterMode: number) => fogColorForBlend(filterMode, [0, 0, 0]);

/** sampleInto's fallback and result for one value at a time (pose: a layer's opacity, a geoset's colour; read at once). */
const SAMPLE_FALLBACK: number[] = [0], SAMPLE_OUT: number[] = [];

/** Whether a posed layer is drawn in a pass of drawInstances: opaque and blended layers in their own passes, the HD
 *  linear passes' layers (DrawOptions.linearPass), and not when its pose makes it clear. */
function drawsLayer(d: { blended: boolean; mode: number; alpha: number }, pass: "opaque" | "blended" | "all", lp: DrawOptions["linearPass"]): boolean {
  if ((pass === "opaque" && d.blended) || (pass === "blended" && !d.blended)) return false;
  if (lp === "color" && (d.mode < 2 || d.mode > 4)) return false;
  if (lp === "keep" && d.mode !== 2) return false;
  if (lp === "rest" && d.mode >= 2 && d.mode <= 4) return false;
  return d.alpha > 0.01;
}

/** Uploads what the poses wrote into a bone store since its last upload (BoneStore.flush), timed into poseCost. */
function flushStore(store: BoneStore) {
  if (!store.pending) return;
  const started = performance.now();
  store.flush();
  poseCost.uploadMs += performance.now() - started;
  poseCost.uploads++;
}

/** Uploads the bones every model of the context posed since the last draw, now (the first draw does it anyway): so a
 *  frame's poses are timed with the posing. */
export function flushBones(gl: WebGL2RenderingContext) {
  flushStore(shared(gl).bones);
}

/** Texels in a row of the bone texture (BoneStore); a matrix is 4 of them. */
const BONE_ROW = 1024;

/** Every model's bone matrices in one float texture per context (RGBA32F, BONE_ROW texels a row, a matrix 4 texels in
 *  a row's order), each model in a range of texels of its own (alloc). Poses write into `data` and say which texels
 *  they wrote (written); the first draw after them uploads all of those in one call (flush). So a frame's poses are one
 *  upload, not one per model, and a model whose pose didn't change adds nothing to it. */
export class BoneStore {
  readonly texture: WebGLTexture;
  data: Float32Array;
  rows: number;
  /** Free ranges of texels, [start, length], in order of start, none touching another. */
  private gaps: [number, number][];
  /** The texels written since the last upload: [lo, hi). */
  private lo = Infinity;
  private hi = 0;
  /** Uploads made (flush's and the texture's growth): for tests. */
  uploads = 0;

  constructor(private readonly gl: WebGL2RenderingContext, rows = 4) {
    this.rows = rows;
    this.data = new Float32Array(rows * BONE_ROW * 4);
    this.gaps = [[0, rows * BONE_ROW]];
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, BONE_ROW, rows, 0, gl.RGBA, gl.FLOAT, this.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  /** The start (texel) of a range of `texels` of its own, all zero (an unposed model draws as nothing, as with a texture
   *  of its own). The texture grows when no gap is long enough. */
  alloc(texels: number): number {
    texels = Math.max(1, Math.ceil(texels));
    for (;;) {
      for (let i = 0; i < this.gaps.length; i++) {
        const [start, length] = this.gaps[i];
        if (length < texels) continue;
        if (length === texels) this.gaps.splice(i, 1); else this.gaps[i] = [start + texels, length - texels];
        this.data.fill(0, start * 4, (start + texels) * 4);
        this.written(start, texels);
        return start;
      }
      this.grow(texels);
    }
  }

  /** Gives a range back (alloc's start and length). */
  release(start: number, texels: number) {
    texels = Math.max(1, Math.ceil(texels));
    const gaps = this.gaps;
    let i = 0;
    while (i < gaps.length && gaps[i][0] < start) i++;
    gaps.splice(i, 0, [start, texels]);
    // Joined with the gap after it, then with the one before.
    if (i + 1 < gaps.length && gaps[i][0] + gaps[i][1] === gaps[i + 1][0]) { gaps[i][1] += gaps[i + 1][1]; gaps.splice(i + 1, 1); }
    if (i > 0 && gaps[i - 1][0] + gaps[i - 1][1] === gaps[i][0]) { gaps[i - 1][1] += gaps[i][1]; gaps.splice(i, 1); }
  }

  /** `texels` texels from `start` on were written in `data`: the next flush uploads them. */
  written(start: number, texels: number) {
    if (start < this.lo) this.lo = start;
    if (start + texels > this.hi) this.hi = start + texels;
  }

  /** Whether texels are waiting for an upload. */
  get pending(): boolean { return this.lo < this.hi; }

  /** Uploads what was written since the last upload, in one call (the rows from the first texel written to the last). */
  flush() {
    if (this.lo >= this.hi) return;
    const gl = this.gl, r0 = Math.floor(this.lo / BONE_ROW), r1 = Math.min(this.rows, Math.ceil(this.hi / BONE_ROW));
    this.lo = Infinity; this.hi = 0;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r0, BONE_ROW, r1 - r0, gl.RGBA, gl.FLOAT, this.data.subarray(r0 * BONE_ROW * 4, r1 * BONE_ROW * 4));
    this.uploads++;
  }

  /** Room for `texels` more at the end at least: twice the rows, or more. The whole texture is made again (its data
   *  uploaded with it). */
  private grow(texels: number) {
    const gl = this.gl, last = this.gaps.at(-1), end = this.rows * BONE_ROW;
    // A gap that reaches the end grows into the new rows.
    const needed = texels - (last && last[0] + last[1] === end ? last[1] : 0);
    let rows = this.rows * 2;
    while ((rows - this.rows) * BONE_ROW < needed) rows *= 2;
    const data = new Float32Array(rows * BONE_ROW * 4);
    data.set(this.data);
    this.data = data;
    if (last && last[0] + last[1] === end) last[1] += (rows - this.rows) * BONE_ROW;
    else this.gaps.push([end, (rows - this.rows) * BONE_ROW]);
    this.rows = rows;
    this.lo = Infinity; this.hi = 0;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, BONE_ROW, rows, 0, gl.RGBA, gl.FLOAT, data);
    this.uploads++;
  }
}

/** Resources shared by every model drawn into one context. */
interface Shared {
  prog: WebGLProgram;
  u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  /** First of the four attribute locations of the instance's world matrix (-1: none). */
  world: number;
  /** Room for one instance, for models drawn one at a time (draw). */
  one: WebGLBuffer | null;
  white: WebGLTexture;
  /** 1×1 team colour and generated team glow, per player colour. */
  team: WebGLTexture[];
  glow: WebGLTexture[];
  /** A 1×1 depth texture lit everywhere: the shadow sampler's when there's no shadow map (see sunshadow.ts). */
  noSun: WebGLTexture;
  /** The context was lost since these were made: they are gone, and are made again on the next use. */
  stale: boolean;
  /** Every model's bone matrices. */
  bones: BoneStore;
  /** The program's uniforms: every one is set through this (drawInstances). */
  uc: UniformCache;
}
const sharedByContext = new WeakMap<WebGL2RenderingContext, Shared>();

function shared(gl: WebGL2RenderingContext): Shared {
  let s = sharedByContext.get(gl);
  // A context that was lost and restored is the same object, but what was made on it before is gone:
  // everything is made again. (Not asked of the GPU each time: hundreds of models are made while a map opens.)
  if (s?.stale && !gl.isContextLost()) s = undefined;
  if (!s) {
    const solid = (rgba: number[]) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
      return t;
    };
    const glow = (rgb: Vec3) => {
      const n = 64, data = new Uint8Array(n * n * 4), t = gl.createTexture()!;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const d = Math.hypot(x - n / 2 + 0.5, y - n / 2 + 0.5) / (n / 2), a = Math.max(0, 1 - d) ** 2;
        data.set([rgb[0], rgb[1], rgb[2], Math.round(a * 255)], (y * n + x) * 4);
      }
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      return t;
    };
    const prog = compile(gl, VS, FS);
    const one = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, one);
    gl.bufferData(gl.ARRAY_BUFFER, INSTANCE_BYTES, gl.DYNAMIC_DRAW);
    s = {
      // Made on a lost context, they're nothing already.
      stale: gl.isContextLost(),
      prog,
      u: Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)])) as Shared["u"],
      world: gl.getAttribLocation(prog, "aWorld"),
      one,
      white: solid([255, 255, 255, 255]),
      team: TEAM_COLORS.map(([, c]) => solid([...c, 255])),
      glow: TEAM_COLORS.map(([, c]) => glow(c)),
      noSun: depthTexture(gl, 1, new Uint16Array([65535]))!,
      bones: new BoneStore(gl),
      uc: new UniformCache(gl),
    };
    sharedByContext.set(gl, s);
    const made = s;
    // (The unit tests' stand-in context has a canvas without events.)
    gl.canvas.addEventListener?.("webglcontextlost", () => { made.stale = true; }, { once: true });
  }
  return s;
}

/** Uploads a decoded image with mipmaps. `flags` is the MDX texture's: bit 0
 *  wraps width, bit 1 wraps height. */
export type DrawPass = "opaque" | "blended" | "all";

export interface DrawOptions {
  /** Player colour index (TEAM_COLORS). */
  team?: number;
  fog?: Fog | null;
  /** Fog the layers too that are flagged Unfogged (shading flag 0x20): a sky under the map's Draw Fog Over Sky, whose
   *  own layers all carry the flag. */
  fogUnfogged?: boolean;
  wireframe?: boolean;
  /** Opaque layers, blended layers, or both (opaque first). */
  pass?: DrawPass;
  /** HD pre-curve linear blend sub-pass: "keep" blends alpha transmission, "color" outputs scaled linear HDR, "rest" draws modulate layers (mode >= 5). */
  linearPass?: "color" | "keep" | "rest";
  /** Raise vertices and shade flat/foot parts using a terrain RGBA32F map (height without layers + cornerNormal). */
  heightMap?: HeightMap;
  /** The ground's shadows on a model that is part of the ground (cliffs, special doodads): it darkens as the ground
   *  round it does. */
  groundShadow?: GroundShadow | null;
  /** A cliff model: its foot, up to this height over a cliff level where it still faces mostly up, is lit as the
   *  ground (0 or none: nowhere but where it is flat). */
  cliffFoot?: number;
  /** Multiplies colour and opacity (r, g, b, a in 0–1); every layer is then blended (ghost previews). */
  tint?: [number, number, number, number];
  /** Multiplies the layers' colour only (r, g, b in 0-1), nothing else: a unit's Tinting Color. */
  paint?: [number, number, number];
  /** Blends the shaded colour toward rgb by amount (r, g, b, amount in 0–1), e.g. red for "can't place". */
  mix?: [number, number, number, number];
  /** Draw over everything (no depth test), e.g. a preview that must stay visible. */
  onTop?: boolean;
  /** Draw only what lies behind what is drawn so far (the depth test turned round, no depth written): the part of a
   *  preview that is in the ground or behind something. */
  behind?: boolean;
  /** Every layer unshaded (its texture's colour, no light), whatever its flags say: a sky, which the game draws so. */
  unshaded?: boolean;
  /** Scene light (default: DEFAULT_LIGHT). */
  light?: SceneLight;
  /** The placed models' omni lights (pointlights.ts) added to the scene light; none: only the scene light. */
  points?: PointLightArrays | null;
  /** How the lit colour becomes a pixel (tone.ts; default 0, colour × light). */
  tone?: Tone;
  /** The sun's shadow map the model is shaded with (HD; sunshadow.ts); none: all lit. */
  sun?: SunShadow | null;
  /** Draws into the sun's shadow map instead (depth only): the layers that hide what's behind them (opaque and
   *  alpha-tested ones), from both sides, with their alpha test. */
  shadowPass?: boolean;
  /** The map's border shade over the model (the terrain's shade past the playable map); none: not shaded. */
  edge?: EdgeShade | null;
  /** How much a cut-out layer's alpha grows per mip level read (0 or none: not at all): thin shapes such as the
   *  ground foliage's grass blades, whose alpha the smaller mips average under the cut, keep their size afar. */
  alphaMip?: number;
  /** The finest-detail cap on the diffuse texture's mip level (none: the hardware's choice): the World Editor draws the
   *  ground foliage's blades from the full-size texture at every distance, thin and crisp, where the small mips blur
   *  them into the ground. */
  mipCap?: number;
  /** The wind that sways the instances (sway.ts): the time in seconds and the strength (Foliage.txt's WindStrength). */
  sway?: { time: number; strength: number };
}

/** A texture whose alpha says per world x, y how far toward black a pixel goes (the border shade over the ground: area.ts
 *  borderShade), read with its filtering over `rect` (x, y, width, height in world units). `mode` (the terrain viewer's
 *  edgeMode): "pixel" shades each pixel by the texture there, "object" a whole instance by the texture at its origin,
 *  "tile" makes an instance black when the tile under its origin is shaded (`tiles`: x, y of the first tile, its size,
 *  texels per tile; the texel in a tile's middle tells). */
export interface EdgeShade {
  texture: WebGLTexture;
  rect: readonly [number, number, number, number];
  tiles: readonly [number, number, number, number];
  mode: "pixel" | "object" | "tile";
  /** "pixel": the dark grown by so much along x and y, in texture units (REACHED_ALPHA_GLSL); none when left out. */
  reach?: readonly [number, number];
  /** "pixel": the fade stretched (area.ts borderStretch: further reach x, y, the stretch over a cell, the full shade;
   *  BORDER_ALPHA_GLSL); none when left out. */
  stretch?: readonly [number, number, number, number];
  /** HD: the full shade's alpha for the fade's knee (HD_BORDER_KNEE_GLSL, area.ts hdBorderKnee); none when left out. */
  knee?: number;
}

const EDGE_MODES = { pixel: 1, object: 2, tile: 3 } as const;

/** The ground's shadow map as the ground's shader samples it: red the baked shadows, green the objects' shadow
 *  images; `rect` the world x, y, width and height it covers, `shift` the images' offset in texture units, `dark`
 *  how much of the picture a full shadow of each takes away. */
export interface GroundShadow {
  texture: WebGLTexture;
  rect: [number, number, number, number];
  shift: [number, number];
  dark: [number, number];
}

/** The depth texture shaders read as "no shadow anywhere" in this context (setSunShadow's fallback). */
export function noSunTexture(gl: WebGL2RenderingContext): WebGLTexture {
  return shared(gl).noSun;
}

export interface HeightMap {
  texture: WebGLTexture;
  /** World position of corner (0, 0). */
  x: number;
  y: number;
  /** Corners per row / column. */
  width: number;
  height: number;
}

/** The filter mode a layer is drawn with. A blend layer (2) with a texture that has no transparency, at full
 *  opacity, covers what is behind it like an opaque one does: drawn as one, it goes under the blended layers
 *  in front of it and hides what is behind it, instead of being painted over all of them in the file's order
 *  (ShimmeringPortal's disc). Any fade (alpha under 1) is the layer blending again. */
export function effectiveFilterMode(filterMode: number, alpha: number, opaqueTexture: boolean): number {
  return filterMode === 2 && alpha >= 0.999 && opaqueTexture ? 0 : filterMode;
}

/** How a layer of this (effective) filter mode uses alpha: the alpha test's threshold, and whether the texture's
 *  alpha counts. An opaque layer (0, None) draws its texture whole, whatever its alpha channel holds: HD models'
 *  diffuse textures often have alpha 0 throughout (Wood_Debris_Barrels_01, YCde), which a test on the texture's
 *  alpha threw away entirely. Transparent (1) cuts at 0.75; the blended modes drop only what is all but clear. */
export function layerAlpha(mode: number): { test: number; textureAlpha: boolean } {
  return { test: mode === 1 ? 0.75 : 0.01, textureAlpha: mode !== 0 };
}

type Layer = Model["materials"][number]["layers"][number];

/** A Set that counts its changes, so a user can tell it changed without comparing its contents. */
export class VersionedSet<T> extends Set<T> {
  version = 0;
  add(v: T) { if (!this.has(v)) this.version++; return super.add(v); }
  delete(v: T) { const had = super.delete(v); if (had) this.version++; return had; }
  clear() { if (this.size) this.version++; super.clear(); }
}

/** CPU time (ms, by performance.now) the poses spent uploading bones and making their layers' draw list, and how many
 *  bone uploads they made, summed over every model since the counter was last reset: for measuring a frame's parts
 *  (the terrain view's frameCost). */
export const poseCost = { uploadMs: 0, listMs: 0, uploads: 0 };

/** One model's GPU resources in a WebGL2 context: pose it for a moment of an
 *  animation, then draw it any number of times. */
export class ModelGpu {
  /** GPU texture per model texture; null until loaded. */
  readonly textures: (WebGLTexture | null)[];
  /** Model textures that can't be loaded (not those still loading). A missing ORM texture masks nothing out: the
   *  World Editor draws the whole model in the player colour (the 3.0 art's AbominationCIN names HD textures). */
  readonly unavailable = new Set<number>();
  /** Hidden geosets (by index); HD lower-detail copies start hidden. */
  readonly hidden = new VersionedSet<number>();
  readonly stats: Stats;
  /** The look it stands in (the unit's Animprops): models with one are loaded once per look. */
  props: readonly string[] = [];
  /** Which of the model's Stand animations it stands in, and how far into it (0-1 of its length) the clock starts:
   *  placed instances are spread over several of these (terrain-viewer/animvariety). */
  variant = 0;
  phase = 0;
  private sh: Shared;
  private geosets: GpuGeoset[] = [];
  /** Where the model's bone matrices are in the context's bone texture (BoneStore): every phase posed, one after the
   *  other, from texel `boneBase` on, `boneStride` texels each (4 per node id). -1: none (disposed). */
  private boneBase: number;
  private readonly boneStride: number;
  /** How many phases the model's range has room for, and how many the last pose filled (posePhases). */
  private phaseRoom = 1;
  private phasesPosed = 1;
  /** The frames of the phases past the first at the last posePhases (NaN: not posed, or a phase no instance named). */
  private phaseFrames: number[] = [];
  /** The sequence (start, end) of the first phase at the last posePhases. */
  private phaseSpan = [NaN, NaN];
  private nodeOrder: number[];
  /** The billboarded nodes (billboard.ts billboardNodes): pivot and id of each, for the shader. */
  private readonly billboards: Float32Array;
  /** The layers to draw at the last pose, with what the pose gives them: opacity (layer times geoset),
   *  colour (r, g, b), texture coordinate transform and texture. Every instance shares them. */
  private draws: { g: GpuGeoset; layer: Layer; prio: number; blended: boolean; mode: number; alpha: number; texIndex: number; color: number[]; texMatrix: Float32Array }[] = [];
  /** Poses the model at several moments at once, its phases: `clocks[0]` as pose() does (layers, geoset animation,
   *  the nodes particles follow), and the bones of every other one into rows of their own of the bone texture, where
   *  an instance naming that phase (INSTANCE_BYTES) takes them. So the copies of one model move out of step and are
   *  still one draw. A null clock is a phase no instance names: left as it was. A sequence in which nothing moves
   *  needs only the first. The other phases' bones come from poses at PHASE_BINS moments of the sequence, made once
   *  each and blended between (phaseBones): posing every phase anew each frame cost GoldRush's view 7 times the
   *  posing time. */
  posePhases(clocks: readonly (Clock | null)[]) {
    const first = clocks[0];
    if (this.freed || !first) return;
    this.pose(first);
    if (clocks.length < 2 || this.posed.still) return;
    const store = this.sh.bones, stride = this.boneStride;
    if (this.phaseRoom < clocks.length) {
      // A longer range of its own, the first phase taken along; the phases past it are posed below.
      const base = store.alloc(stride * clocks.length);
      store.data.copyWithin(base * 4, this.boneBase * 4, (this.boneBase + stride) * 4);
      store.release(this.boneBase, stride * this.phaseRoom);
      this.boneBase = base;
      this.phaseRoom = clocks.length;
      this.phaseFrames = [];
    }
    // A phase at the frame of the last time, in the same sequence, is as it was: its bones depend on nothing else (but
    // with nodes on global sequences, which move by the clock's time: posed anew).
    const sameSpan = this.phaseSpan[0] === first.seqStart && this.phaseSpan[1] === first.seqEnd && !this.globalMoves();
    this.phaseSpan[0] = first.seqStart; this.phaseSpan[1] = first.seqEnd;
    let lo = Infinity, hi = 0;
    for (let k = 1; k < clocks.length; k++) {
      const c = clocks[k];
      if (!c) { this.phaseFrames[k] = NaN; continue; }
      if (sameSpan && this.phaseFrames[k] === c.frame && c.seqStart === first.seqStart && c.seqEnd === first.seqEnd) continue;
      this.phaseFrames[k] = c.frame;
      this.phaseBones(c, (this.boneBase + k * stride) * 4);
      lo = Math.min(lo, k); hi = k + 1;
    }
    if (lo < hi) { store.written(this.boneBase + lo * stride, (hi - lo) * stride); this.bonesVersion++; }
    this.phasesPosed = clocks.length;
  }

  /** Whether a node moves by a global sequence: then a pose depends on more than the sequence's frame. */
  private globalMoves(): boolean {
    return (this.globalNodes ??= this.model.nodes.some((n) => n && [n.translation, n.rotation, n.scaling].some((t) => t && t.globalSeq >= 0 && t.times.length > 1)));
  }

  /** Poses of the sequence at PHASE_BINS moments evenly over it (bin b at seqStart + b × span / PHASE_BINS), each
   *  the node matrices in nodeOrder: made when first asked for, for the sequence of the last ask. */
  private bins: { start: number; end: number; poses: (Float32Array | undefined)[] } | null = null;
  /** Whether a node moves by a global sequence (globalMoves): then a pose depends on more than the sequence's frame (no
   *  bins). */
  private globalNodes: boolean | null = null;
  /** The node matrices of a phase posed exactly (phaseBones), made over each time. */
  private phaseWorld: Mat4[] = [];

  /** Writes a phase's bone matrices into the bone store's data from float `at` on: blended between the two bins around
   *  its frame. */
  private phaseBones(c: Clock, at: number) {
    const m = this.model, order = this.nodeOrder, span = c.seqEnd - c.seqStart, data = this.sh.bones.data;
    if (this.globalMoves() || !(span > 0)) {
      const world = poseNodesInto(m, c, this.phaseWorld);
      for (const id of order) data.set(world[id], at + id * 16);
      return;
    }
    let bins = this.bins;
    if (!bins || bins.start !== c.seqStart || bins.end !== c.seqEnd) this.bins = bins = { start: c.seqStart, end: c.seqEnd, poses: [] };
    const bin = (b: number): Float32Array => {
      let p = bins.poses[b];
      if (!p) {
        const world = poseNodes(m, { frame: c.seqStart + (b * span) / PHASE_BINS, seqStart: c.seqStart, seqEnd: c.seqEnd, time: 0 });
        p = bins.poses[b] = new Float32Array(order.length * 16);
        order.forEach((id, k) => p!.set(world[id], k * 16));
      }
      return p;
    };
    const pos = Math.min(Math.max(((c.frame - c.seqStart) / span) * PHASE_BINS, 0), PHASE_BINS), b0 = Math.floor(pos) % PHASE_BINS, f = pos - Math.floor(pos);
    const a = bin(b0), b = f > 0 ? bin((b0 + 1) % PHASE_BINS) : a, out = data;
    for (let k = 0; k < order.length; k++) {
      const o = at + order[k] * 16, from = k * 16;
      for (let i = 0; i < 16; i++) out[o + i] = a[from + i] + (b[from + i] - a[from + i]) * f;
    }
  }

  /** How many phases the last pose filled (posePhases): an instance naming one past them stands in the first. */
  get phases(): number { return this.phasesPosed; }

  /** The model's range of the context's bone texture (BoneStore): its first texel, the texels per phase, and how many
   *  phases it has room for. For tests. */
  get boneRange(): { base: number; stride: number; room: number } { return { base: this.boneBase, stride: this.boneStride, room: this.phaseRoom }; }

  /** Counts the changes to the model's bones (a pose or a phase posed anew): what posedGeosets made stays good until it changes. */
  private bonesVersion = 0;
  private posedCache: { version: number; byPhase: Map<number, PosedMesh | null> } = { version: -1, byPhase: new Map() };

  /** The geosets with their vertices where the last pose draws them for an instance naming `phase` (INSTANCE_BYTES; one
   *  past the phases posed wraps, as in the shader), the full-detail ones skinned by the bones, and the box of those:
   *  what a click picks (terrain-viewer meshpick). Null when the model's own geosets are where it is drawn: never posed,
   *  or a pose that moves no vertex (every bone where it stands). Made once per pose and phase. */
  posedMesh(phase = 0): PosedMesh | null {
    const m = this.model;
    if (this.freed || this.fullPoses === 0) return null;
    const k = (Math.max(Math.floor(phase + 0.5), 0) || 0) % Math.max(this.phasesPosed, 1);
    const cache = this.posedCache;
    if (cache.version !== this.bonesVersion) { cache.version = this.bonesVersion; cache.byPhase.clear(); }
    let made = cache.byPhase.get(k);
    if (made !== undefined) return made;
    const data = this.sh.bones.data, at = (this.boneBase + k * this.boneStride) * 4;
    // A pose in which every node's matrix is the identity draws the vertices as they are stored.
    let moved = false;
    for (const id of this.nodeOrder) {
      const o = at + id * 16;
      for (let i = 0; i < 16 && !moved; i++) if (data[o + i] !== (i % 5 === 0 ? 1 : 0)) moved = true;
      if (moved) break;
    }
    made = null;
    if (moved) {
      const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
      const geosets = m.geosets.map((g): PickGeoset => {
        if (g.lod !== 0) return g;
        const positions = skinnedPositions(g, data, at);
        for (let i = 0; i < positions.length; i++) {
          const v = positions[i], c = i % 3;
          if (v < min[c]) min[c] = v;
          if (v > max[c]) max[c] = v;
        }
        return { positions, faces: g.faces, lod: g.lod };
      });
      made = { geosets, box: min[0] <= max[0] ? { min, max } : null };
    }
    cache.byPhase.set(k, made);
    return made;
  }

  /** The posed layers in the order their file modes give, and those of them that are blend layers. */
  private base: ModelGpu["draws"] = [];
  private blend2: ModelGpu["draws"] = [];
  /** The order classified() made last, and the blend layers' modes it was made for. */
  private classCache: { modes: number[]; list: ModelGpu["draws"] } | null = null;
  private geoAlpha = new Map<number, number>();
  private geoColor = new Map<number, number[]>();
  private clock: Clock = { frame: 0, seqStart: 0, seqEnd: 0, time: 0 };
  /** The sequence (start, end) of the last full pose, whether nothing moves in it (see poseStill), and
   *  the version of `hidden` it was made with. */
  private posed = { start: NaN, end: NaN, still: false, hidden: -1, frame: NaN, time: NaN };
  /** Full poses made (not counting those a still sequence skipped): for tests. */
  fullPoses = 0;
  /** Model-space matrix of every node (by object id) at the last pose; emitters follow them. */
  nodeWorld: Mat4[] = [];
  /** The moment of the last pose. */
  get poseClock(): Clock { return this.clock; }

  constructor(readonly gl: WebGL2RenderingContext, readonly model: Model) {
    this.sh = shared(gl);
    this.textures = model.textures.map(() => null);

    // The highest id in use. Not `Math.max(...nodes.map())`: a gap in the ids (a node chunk that only warned, collision
    // shapes in between) is a hole in the array, which spreads as undefined and makes the maximum NaN.
    let maxId = 0;
    model.nodes.forEach((n, i) => { if (n && i > maxId) maxId = i; });
    this.boneStride = (maxId + 1) * 4;
    this.boneBase = this.sh.bones.alloc(this.boneStride);

    this.nodeOrder = nodeOrder(model);
    this.billboards = billboardNodes(model);

    let vertices = 0, triangles = 0;
    model.geosets.forEach((g, gi) => {
      this.geosets.push(this.upload(g, gi));
      vertices += g.positions.length / 3;
      triangles += g.faces.length / 3;
      if (g.lod > 0) this.hidden.add(gi);
    });
    this.stats = { vertices, triangles, geosets: model.geosets.length, nodes: this.nodeOrder.length, textures: model.textures.length };
  }

  /** Paths to load for the model's textures; replaceable ids resolve through
   *  `replaceable` first (e.g. a destructable's own tree texture). */
  texturePaths(replaceable: Record<number, string> = {}): (string | null)[] {
    // In HD layers a replaceable texture names a set: X_Diffuse, X_Normal, X_ORM.
    const slot = hdSlots(this.model);
    return this.model.textures.map((t, i) => {
      if (t.replaceableId === 0) return t.path;
      const p = replaceable[t.replaceableId] ?? REPLACEABLE[t.replaceableId];
      const s = slot.get(i);
      return p && s ? p.replace(/\.blp$/i, `${s}.blp`) : p ?? null;
    });
  }

  private upload(g: Model["geosets"][number], geosetId: number): GpuGeoset {
    const gl = this.gl, n = g.positions.length / 3;
    const { bones, weights } = vertexBones(g);
    const prog = this.sh.prog;
    // By data: a geoset without a second UV set gives its first to both attributes, in one buffer.
    const buffers = new Map<Float32Array, WebGLBuffer>();
    const attr = (name: string, data: Float32Array, size: number) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc < 0) return;
      let b = buffers.get(data);
      if (!b) {
        b = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        buffers.set(data, b);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    const uvs = g.uvs.length ? g.uvs : new Float32Array(n * 2);
    const uvs2 = g.uvs2 && g.uvs2.length >= n * 2 ? g.uvs2 : uvs;
    const attributes = () => {
      attr("aPos", g.positions, 3);
      attr("aNormal", g.normals, 3);
      attr("aUV", uvs, 2);
      attr("aUV2", uvs2, 2);
      attr("aBones", bones, 4);
      attr("aWeights", weights, 4);
      // The world matrix, a column per location, steps once per instance; its buffer is set at the draw.
      const w = this.sh.world;
      if (w >= 0) for (let k = 0; k < 4; k++) { gl.enableVertexAttribArray(w + k); gl.vertexAttribDivisor(w + k, 1); }
    };
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    attributes();
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.faces, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    // Wireframe: same vertex buffers, line indices.
    let made: { vao: InstancedVao; count: number } | null = null;
    let wireIndices: WebGLBuffer | null = null;
    const wire = () => {
      if (made) return made;
      const lines = new Uint16Array(g.faces.length * 2);
      for (let i = 0, o = 0; i + 2 < g.faces.length; i += 3) {
        const a = g.faces[i], b = g.faces[i + 1], c = g.faces[i + 2];
        lines[o++] = a; lines[o++] = b; lines[o++] = b; lines[o++] = c; lines[o++] = c; lines[o++] = a;
      }
      const wireVao = gl.createVertexArray()!;
      gl.bindVertexArray(wireVao);
      attributes();
      const lb = wireIndices = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lb);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lines, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return (made = { vao: { vao: wireVao, buffer: null, first: -1 }, count: lines.length });
    };
    const free = () => {
      gl.deleteVertexArray(vao);
      for (const b of buffers.values()) gl.deleteBuffer(b);
      gl.deleteBuffer(ib);
      if (made) gl.deleteVertexArray(made.vao.vao);
      if (wireIndices) gl.deleteBuffer(wireIndices);
    };
    return { vao: { vao, buffer: null, first: -1 }, indexCount: g.faces.length, wire, free, materialId: g.materialId, geosetId };
  }

  private freed = false;
  /** Whether dispose() ran: a disposed model poses and draws nothing. */
  get disposed() { return this.freed; }

  /** Gives its range of the bone texture back and deletes every vertex array and buffer this made (the wireframe's only
   *  if a wireframe was drawn). Not the textures in `textures`: whoever made them owns them (the terrain's ObjectLoader
   *  shares them between models). Safe to call twice, and after the context was lost (what was on it is gone already). */
  dispose() {
    if (this.freed) return;
    this.freed = true;
    this.sh.bones.release(this.boneBase, this.boneStride * this.phaseRoom);
    if (this.gl.isContextLost()) return;
    for (const g of this.geosets) g.free();
  }

  /** Bone matrices and geoset animation state for a moment of an animation. Nothing is done again for the moment of
   *  the last pose (or any moment of a sequence in which nothing moves) while the geosets shown stay the same; the
   *  bones go to the GPU at the next draw (BoneStore.flush), with every other model's posed since. */
  pose(clock: Clock) {
    if (this.freed) return;
    const m = this.model;
    this.clock = clock;
    this.phasesPosed = 1;
    // A sequence in which nothing moves gives the same pose at every moment: posed once, it stays
    // (unless the geosets shown changed). The clock still moves on, for the particles that follow it.
    const p = this.posed, sameSpan = p.start === clock.seqStart && p.end === clock.seqEnd;
    if (!sameSpan) p.still = poseStill(m, clock.seqStart, clock.seqEnd);
    const sameHidden = p.hidden === this.hidden.version;
    if (sameSpan && sameHidden && (p.still || (p.frame === clock.frame && p.time === clock.time))) return;
    p.start = clock.seqStart; p.end = clock.seqEnd; p.hidden = this.hidden.version; p.frame = clock.frame; p.time = clock.time;
    this.fullPoses++;
    const world = poseNodesInto(m, clock, this.nodeWorld);
    const store = this.sh.bones, data = store.data, at = this.boneBase * 4;
    for (const id of this.nodeOrder) data.set(world[id], at + id * 16);
    store.written(this.boneBase, this.boneStride);
    this.bonesVersion++;
    const listStart = performance.now();
    if (!sameHidden || !this.layersMade) this.makeLayers();

    const gs = m.globalSequences, one = SAMPLE_FALLBACK, out = SAMPLE_OUT;
    for (const ga of m.geosetAnims) {
      one[0] = ga.alpha;
      this.geoAlpha.set(ga.geosetId, sampleInto(ga.alphaTrack, clock, gs, one, out)[0]);
      // A colour track's keys are stored blue, green, red: the World Editor draws RuneArt's key (0, 0, 1) red, the lava
      // cracks' red, GCracks' (1, 0.85, 0) cyan (we-look-4). The static colour is red, green, blue as stored: a key
      // (1, 0, 0) is blue there and a static (1, 0, 0) red, AzsharaStatue's static (0.31, 0.78, 0.86) a teal pedestal,
      // ShimmeringPortal's (0.47, 0, 0.99) a violet rim (we-specials-5, SD and HD). `sampleInto` gives the static colour
      // itself where no key falls in the sequence.
      const c = sampleInto(ga.colorTrack, clock, gs, ga.color, out), color = this.geoColor.get(ga.geosetId)!;
      if (c === ga.color) { color[0] = c[0]; color[1] = c[1]; color[2] = c[2]; } else { color[0] = c[2]; color[1] = c[1]; color[2] = c[0]; }
    }
    // The layers' values at this moment, in place: their list stays (makeLayers).
    for (const d of this.draws) {
      const geoAlpha = this.geoAlpha.get(d.g.geosetId) ?? 1, layer = d.layer;
      // A geoset its animation hides draws nothing (alpha 0 is never drawn).
      if (geoAlpha <= 0.01) { d.alpha = 0; continue; }
      one[0] = layer.alpha;
      // An opaque layer (filter mode None) doesn't take its layer alpha: the classic Necropolis's team colour layer,
      // whose alpha track holds only zeros, shows its roofs' red in the World Editor (we-drive, SD, 2026-12-02).
      d.alpha = layer.filterMode === 0 ? geoAlpha : sampleHeldInto(layer.alphaTrack, clock, gs, one, out, "fallback")[0] * geoAlpha;
      if (layer.textureTrack) { one[0] = layer.textureIds[0]; d.texIndex = sampleInto(layer.textureTrack, clock, gs, one, out)[0]; }
      const anim = m.textureAnims[layer.textureAnimId];
      if (anim) textureMatrixInto(anim, clock, gs, d.texMatrix);
    }
    poseCost.listMs += performance.now() - listStart;
  }

  /** Whether the layers' list was made (makeLayers), and how many times it was: for tests. */
  private layersMade = false;
  layerLists = 0;

  /** The list of layers to draw, made when the geosets shown change (the values in it are the pose's): every layer of
   *  every geoset shown, in the file's order, those that are blend layers, and all of them opaque ones first (by
   *  priority plane) as their file modes give. */
  private makeLayers() {
    const m = this.model;
    this.layersMade = true;
    this.layerLists++;
    this.geoColor.clear();
    for (const ga of m.geosetAnims) if (!this.geoColor.has(ga.geosetId)) this.geoColor.set(ga.geosetId, [1, 1, 1]);
    this.draws = [];
    for (const g of this.geosets) {
      if (this.hidden.has(g.geosetId)) continue;
      const mat = m.materials[g.materialId];
      if (!mat) continue;
      const color = this.geoColor.get(g.geosetId) ?? [1, 1, 1];
      for (const layer of mat.layers) {
        const texMatrix = m.textureAnims[layer.textureAnimId] ? new Float32Array(9) : IDENTITY3;
        this.draws.push({ g, layer, prio: mat.priorityPlane, blended: layer.filterMode >= 2, mode: layer.filterMode, alpha: 0, texIndex: layer.textureIds[0], color, texMatrix });
      }
    }
    this.blend2 = this.draws.filter((d) => d.layer.filterMode === 2);
    this.base = this.draws.slice().sort((a, b) => Number(a.blended) - Number(b.blended) || a.prio - b.prio);
    this.classCache = null;
  }

  /** The posed layers with the filter mode each is drawn with, opaque ones first. A blend layer's class depends on its
   *  opacity at the pose and on its texture, which arrives after the first pose (and a still model is posed once), so
   *  it is worked out at every draw; the order is only made again when one of them changed class. */
  private classified() {
    if (!this.blend2.length) return this.base;
    const m = this.model, c = this.classCache;
    // `base` has every blend layer as blended (its file mode): any drawn as opaque now needs its own order.
    let changed = false, same = c !== null;
    for (let i = 0; i < this.blend2.length; i++) {
      const d = this.blend2[i], tex = m.textures[d.texIndex];
      const mode = effectiveFilterMode(2, d.alpha, !tex?.replaceableId && isOpaqueTexture(this.textures[d.texIndex]));
      if (mode !== 2) changed = true;
      if (c && c.modes[i] !== mode) same = false;
      d.mode = mode;
      d.blended = mode >= 2;
    }
    if (same && c) return c.list;
    const list = changed ? this.draws.slice().sort((a, b) => Number(a.blended) - Number(b.blended) || a.prio - b.prio) : this.base;
    this.classCache = { modes: this.blend2.map((d) => d.mode), list };
    this.layerSorts++;
    return list;
  }
  /** How many times classified() put the layers in order: for tests. */
  layerSorts = 0;

  /** The layers as the next draw takes them (classified): for tests. */
  get drawList(): readonly { layer: Layer; mode: number; alpha: number; texIndex: number }[] { return this.classified(); }

  /** Whether any visible layer uses blend or additive modes (2..4) suited for HD pre-curve linear compositing. */
  hasLinearBlended(): boolean {
    return this.classified().some((l) => l.blended && l.alpha > 0.01 && l.mode >= 2 && l.mode <= 4);
  }

  /** Draws the posed model with a world transform. */
  draw(viewProj: Mat4, world: Mat4, opts: DrawOptions = {}) {
    const gl = this.gl, sh = this.sh;
    if (this.freed) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, sh.one);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, world, 0, 16);
    this.drawInstances(viewProj, { buffer: sh.one, runs: [{ team: opts.team ?? 0, first: 0, count: 1 }] }, opts);
  }

  /** Draws the posed model once for each instance in `instances`: one draw call per layer, or per layer
   *  and run of one player colour for the layers that show it. `opts.team` is not used: each run has its own. */
  drawInstances(viewProj: Mat4, instances: InstanceRuns, opts: DrawOptions = {}) {
    if (this.freed) return;
    const runs = instances.runs;
    let total = 0;
    for (const r of runs) total += r.count;
    if (!total || !instances.buffer) return;
    const gl = this.gl, m = this.model, sh = this.sh, u = sh.u;
    const shadow = opts.shadowPass === true;
    const lp = shadow ? undefined : opts.linearPass;
    // The shadow map holds what hides the sun: opaque layers (and blend layers drawn as opaque, see classified).
    const pass = shadow ? "opaque" : opts.pass ?? "all";
    // The layers this pass draws (drawsLayer); none: nothing is set or drawn (a model without blend layers in the
    // blended pass, one hidden by its animation).
    const layers = this.classified().filter((d) => drawsLayer(d, pass, lp));
    if (!layers.length) {
      // The depth state a draw leaves, as after one that drew.
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      return;
    }
    // Every uniform through the cache (UniformCache): most are as the last model's draw left them.
    const uc = sh.uc;
    const where = (name: string) => (u as Record<string, WebGLUniformLocation | null>)[name] ?? null;
    gl.useProgram(sh.prog);
    uc.uniform1f(u.uShadowPass, shadow ? 1 : 0);
    uc.uniform1f(u.uLinearPass, lp === "keep" ? 2 : lp === "color" ? 1 : 0);
    // Never the map being drawn into as a texture at the same time.
    setSunShadow(uc, where, shadow ? null : opts.sun, sh.noSun);
    uc.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.activeTexture(gl.TEXTURE1);
    // The poses made since the last draw, every model's, go up in one upload.
    flushStore(sh.bones);
    gl.bindTexture(gl.TEXTURE_2D, sh.bones.texture);
    uc.uniform1i(u.uBones, 1);
    uc.uniform2i(u.uPhases, this.phasesPosed, this.boneStride);
    uc.uniform1i(u.uBoneBase, this.boneBase);
    uc.uniform1i(u.uBillboards, this.billboards.length / 4);
    if (this.billboards.length) uc.uniform4fv(u.uBillboard, this.billboards);
    uc.uniform1i(u.uOrm, 2);
    uc.uniform1i(u.uEmissive, 4);
    const hm = opts.heightMap;
    uc.uniform1f(u.uUseHeight, hm ? 1 : 0);
    uc.uniform2f(u.uSway, opts.sway?.time ?? 0, opts.sway?.strength ?? 0);
    uc.uniform1f(u.uCliffFoot, hm ? opts.cliffFoot ?? 0 : 0);
    if (hm) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, hm.texture);
      uc.uniform1i(u.uHeight, 3);
      uc.uniform4f(u.uHeightRect, hm.x, hm.y, hm.width, hm.height);
    }
    // The shadow map's fragments stop after the alpha test: colour, fog and light don't count there (every other draw
    // sets them again).
    if (!shadow) {
      const mx = opts.mix ?? [0, 0, 0, 0];
      uc.uniform4f(u.uMix, mx[0], mx[1], mx[2], mx[3]);
      setFog(uc, where, opts.fog);
      const light = opts.light ?? DEFAULT_LIGHT;
      setTone(uc, where, opts.tone, light);
      uc.uniform3f(u.uLightDir, light.dir[0], light.dir[1], light.dir[2]);
      uc.uniform3f(u.uDiffuse, light.diffuse[0], light.diffuse[1], light.diffuse[2]);
      uc.uniform3f(u.uAmbient, light.ambient[0], light.ambient[1], light.ambient[2]);
      setPointLights(uc, where, opts.points ?? null);
      const under = opts.groundShadow;
      uc.uniform1f(u.uGroundLit, under ? 1 : 0);
      // The models lit as the ground keep a floor of the sun turned from it (tone.ts HD_GROUND_MODEL_FLOOR), not the
      // ground's steeper slopes nor its power of the cosine.
      uc.uniform1f(u.uGroundHd, 0);
      uc.uniform1f(u.uGroundPow, 1);
      uc.uniform1f(u.uGroundFloor, under ? groundModelFloor(opts.tone, light) : 0);
      uc.uniform1f(u.uFlatPow, groundPow(opts.tone));
      uc.uniform1f(u.uFlatFloor, under ? groundFloor(opts.tone, light) : 0);
      gl.activeTexture(gl.TEXTURE0 + GROUND_SHADOW_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, under?.texture ?? sh.white);
      uc.uniform1i(u.uGroundShadow, GROUND_SHADOW_UNIT);
      uc.uniform4f(u.uGroundRect, ...(under?.rect ?? [0, 0, 1, 1]));
      uc.uniform2f(u.uGroundShift, ...(under?.shift ?? [0, 0]));
      uc.uniform2f(u.uGroundDark, ...(under?.dark ?? [0, 0]));
      const edge = opts.edge;
      uc.uniform1f(u.uEdgeMode, edge ? EDGE_MODES[edge.mode] : 0);
      gl.activeTexture(gl.TEXTURE0 + EDGE_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, edge?.texture ?? sh.white);
      uc.uniform1i(u.uEdge, EDGE_UNIT);
      if (edge) {
        uc.uniform4f(u.uEdgeRect, edge.rect[0], edge.rect[1], edge.rect[2], edge.rect[3]);
        uc.uniform4f(u.uEdgeTiles, edge.tiles[0], edge.tiles[1], edge.tiles[2], edge.tiles[3]);
      }
      uc.uniform2f(u.uEdgeReach, edge?.reach?.[0] ?? 0, edge?.reach?.[1] ?? 0);
      uc.uniform4f(u.uEdgeStretch, edge?.stretch?.[0] ?? 0, edge?.stretch?.[1] ?? 0, edge?.stretch?.[2] ?? 0, edge?.stretch?.[3] ?? 0);
      uc.uniform1f(u.uEdgeKnee, edge?.knee ?? 0);
    }
    gl.activeTexture(gl.TEXTURE0);
    uc.uniform1i(u.uTex, 0);
    // Runs that follow each other in the buffer are drawn in one call where the colour doesn't show.
    let contiguous = true;
    for (let i = 1; i < runs.length; i++) if (runs[i].first !== runs[i - 1].first + runs[i - 1].count) contiguous = false;
    const tint = opts.tint ?? [1, 1, 1, 1];
    const paint = opts.paint ?? [1, 1, 1];
    const teamRgb = (team: number) => (team === NO_TEAM ? WHITE_RGB : TEAM_COLORS[team]?.[1] ?? TEAM_COLORS[0][1]);

    for (const { g, layer, mode, alpha, color, texMatrix, texIndex } of layers) {
      uc.uniform4f(u.uColor, color[0] * tint[0] * paint[0], color[1] * tint[1] * paint[1], color[2] * tint[2] * paint[2], alpha * tint[3]);
      uc.uniformMatrix3fv(u.uTexMatrix, false, texMatrix);
      uc.uniform1f(u.uCoord, layer.coordId === 1 ? 1 : 0);
      const tex = m.textures[texIndex];
      // Team colour (1) and team glow (2) are textures of the player's colour.
      // (The shadow map takes the shape only: a team colour texture is opaque, and colours don't count.)
      const teamTexture = shadow ? null : tex?.replaceableId === 1 ? sh.team : tex?.replaceableId === 2 ? sh.glow : null;
      if (!teamTexture) gl.bindTexture(gl.TEXTURE_2D, (tex?.replaceableId === 1 && shadow ? null : this.textures[texIndex]) ?? sh.white);
      // HD layers list [diffuse, normal, ORM, emissive, team colour, environment]; the ORM's alpha masks the player colour.
      const orm = !shadow && layer.textureIds.length >= 3 ? this.textures[layer.textureIds[2]] ?? (this.unavailable.has(layer.textureIds[2]) ? sh.white : null) : null;
      uc.uniform1f(u.uHd, orm ? 1 : 0);
      if (orm) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, orm);
        gl.activeTexture(gl.TEXTURE0);
      }
      const emissive = !shadow && emissiveSlot(m, layer) !== null ? this.textures[layer.textureIds[3]] : null;
      uc.uniform1f(u.uGlow, emissive ? 1 : 0);
      if (emissive) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, emissive);
        gl.activeTexture(gl.TEXTURE0);
      }

      const sf = layer.shadingFlags;
      uc.uniform1f(u.uUnshaded, sf & 0x1 || opts.unshaded ? 1 : 0);
      if (sf & 0x10) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }
      if (sf & 0x40) gl.disable(gl.DEPTH_TEST); else gl.enable(gl.DEPTH_TEST);
      const rule = layerAlpha(mode);
      uc.uniform1f(u.uOpaque, rule.textureAlpha ? 0 : 1);
      uc.uniform1f(u.uAlphaTest, rule.test * (opts.tint?.[3] ?? 1));
      uc.uniform1f(u.uAlphaMip, opts.alphaMip ?? 0);
      uc.uniform1f(u.uMipCap, opts.mipCap ?? -1);
      switch (mode) {
        case 0: case 1: gl.disable(gl.BLEND); gl.depthMask(true); break;
        case 2: gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); break;
        case 3: case 4: gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); gl.depthMask(false); break;
        case 5: gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.SRC_COLOR); gl.depthMask(false); break;
        default: gl.enable(gl.BLEND); gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR); gl.depthMask(false);
      }
      if (lp === "keep") { gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      // Shading flag 0x20: the layer isn't fogged.
      if (opts.fog) { const fc = fogColorForBlend(mode, opts.fog.color); uc.uniform4f(u.uFogColor, fc[0], fc[1], fc[2], sf & 0x20 && !opts.fogUnfogged ? 0 : opts.fog.maxOpacity ?? 1); }
      if (opts.edge && !shadow) { const ec = edgeColorForBlend(mode); uc.uniform3f(u.uEdgeColor, ec[0], ec[1], ec[2]); }
      if (sf & 0x80) gl.depthMask(false);
      if (opts.onTop) gl.disable(gl.DEPTH_TEST);
      if (opts.behind) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.GREATER); gl.depthMask(false); }
      if (opts.tint && mode <= 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      // Into the shadow map: depth only, every face (a leaf card or a cloak casts from both sides), always tested.
      if (shadow) { gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); }
      const wire = opts.wireframe ? g.wire() : null;
      const v = wire ? wire.vao : g.vao;
      const prim = wire ? gl.LINES : gl.TRIANGLES, count = wire ? wire.count : g.indexCount;
      gl.bindVertexArray(v.vao);
      if (!teamTexture && !orm && contiguous) {
        this.pointInstances(v, instances.buffer, runs[0].first);
        gl.drawElementsInstanced(prim, count, gl.UNSIGNED_SHORT, 0, total);
        continue;
      }
      for (const r of runs) {
        if (!r.count) continue;
        if (teamTexture) gl.bindTexture(gl.TEXTURE_2D, teamTexture[r.team] ?? sh.white);
        if (orm) { const rgb = teamRgb(r.team); uc.uniform3f(u.uTeam, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255); }
        this.pointInstances(v, instances.buffer, r.first);
        gl.drawElementsInstanced(prim, count, gl.UNSIGNED_SHORT, 0, r.count);
      }
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    if (opts.behind) gl.depthFunc(gl.LEQUAL);
  }

  /** Points a vertex array's world matrix attribute at an instance buffer from instance `first` on (it stays set in the array). */
  private pointInstances(v: InstancedVao, buffer: WebGLBuffer, first: number) {
    const loc = this.sh.world;
    if (loc < 0 || (v.buffer === buffer && v.first === first)) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let k = 0; k < 4; k++) gl.vertexAttribPointer(loc + k, 4, gl.FLOAT, false, INSTANCE_BYTES, first * INSTANCE_BYTES + k * 16);
    v.buffer = buffer;
    v.first = first;
  }
}

// ------------------------------------------------------------------ viewer

/** A single model on its own canvas, with an orbit camera and a ground grid. */
export class ModelRenderer {
  readonly gl: WebGL2RenderingContext;
  readonly gpu: ModelGpu;
  private lineProg: WebGLProgram;
  private grid: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number };
  private team = 0;
  /** Particle emitters (none: null). */
  private particles: ParticleInstance | null;
  private particleRenderer: ParticleRenderer | null;
  /** Effects from another model (see setEffectModel), with its own textures. */
  private effectModel: Model | null = null;
  private effectTextures: (WebGLTexture | null)[] = [];
  /** The model's PopcornFX emitters running (see setPopcorn), and their pictures by name. */
  private popcorn: PopcornInstance | null = null;
  private popcornTextures = new Map<string, WebGLTexture | null>();
  private lastTime = -1;
  wireframe = false;
  /** Draw particle effects. */
  showParticles = true;
  showGrid = true;
  /** Camera orbit around `target`. */
  yaw = -Math.PI / 2;
  pitch = 0.35;
  distance: number;
  target: Vec3;

  constructor(readonly canvas: HTMLCanvasElement, readonly model: Model) {
    const gl = canvas.getContext("webgl2", { antialias: true, premultipliedAlpha: false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.gpu = new ModelGpu(gl, model);
    this.lineProg = compile(gl, LINE_VS, LINE_FS);
    this.grid = this.makeGrid();
    this.particles = model.particleEmitters2.length || model.ribbons.length ? new ParticleInstance(model) : null;
    this.particleRenderer = this.particles ? new ParticleRenderer(gl) : null;
    const e = bounds(model);
    this.target = [(e.min[0] + e.max[0]) / 2, (e.min[1] + e.max[1]) / 2, (e.min[2] + e.max[2]) / 2];
    this.distance = Math.max(80, Math.hypot(e.max[0] - e.min[0], e.max[1] - e.min[1], e.max[2] - e.min[2]) * 1.4);
  }

  get hidden() { return this.gpu.hidden; }
  get stats() { return this.gpu.stats; }

  setTeamColor(index: number) {
    this.team = index;
  }

  /** Paths to load for the model's textures (replaceables resolved). */
  texturePaths(replaceable: Record<number, string> = {}): (string | null)[] {
    return this.gpu.texturePaths(replaceable);
  }

  /** Texture `i` can't be loaded (see ModelGpu.unavailable). */
  textureUnavailable(i: number) {
    this.gpu.unavailable.add(i);
  }

  setTexture(i: number, img: DecodedImage) {
    if (this.freed) return;
    const { flags } = this.model.textures[i];
    const old = this.gpu.textures[i];
    this.gpu.textures[i] = createTexture(this.gl, img, { repeat: [(flags & 1) !== 0, (flags & 2) !== 0] });
    if (old) this.gl.deleteTexture(old);
  }

  private makeGrid() {
    const gl = this.gl, lines: number[] = [], size = 512, step = 64;
    for (let i = -size; i <= size; i += step) lines.push(i, -size, 0, i, size, 0, -size, i, 0, size, i, 0);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.lineProg, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return { vao, buffer: b, count: lines.length / 3 };
  }

  render(clock: Clock) {
    if (this.freed) return;
    const gl = this.gl;
    const [w, h] = fitCanvas(this.canvas, devicePixelRatio);
    gl.viewport(0, 0, w, h);
    // Multi-layer materials draw several layers at the same depth.
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0.11, 0.12, 0.14, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const eye: Vec3 = [
      this.target[0] + this.distance * Math.cos(this.pitch) * Math.cos(this.yaw),
      this.target[1] + this.distance * Math.cos(this.pitch) * Math.sin(this.yaw),
      this.target[2] + this.distance * Math.sin(this.pitch),
    ];
    const viewProj = mat4.mul(mat4.perspective(Math.PI / 4, w / Math.max(1, h), this.distance / 100, this.distance * 20), mat4.lookAt(eye, this.target, [0, 0, 1]));

    if (this.showGrid) {
      gl.useProgram(this.lineProg);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, "uViewProj"), false, viewProj);
      gl.uniform4f(gl.getUniformLocation(this.lineProg, "uColor"), 0.3, 0.32, 0.36, 1);
      gl.bindVertexArray(this.grid.vao);
      gl.drawArrays(gl.LINES, 0, this.grid.count);
    }

    this.gpu.pose(clock);
    const world = mat4.identity();
    this.gpu.draw(viewProj, world, { team: this.team, wireframe: this.wireframe });
    // Seconds since the last frame (a pause or a hidden tab doesn't burst particles).
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, (clock.time - this.lastTime) / 1000));
    this.lastTime = clock.time;
    if (this.popcorn) {
      const team = TEAM_COLORS[this.team]?.[1];
      if (team) this.popcorn.teamColor = [team[0] / 255, team[1] / 255, team[2] / 255];
      this.popcorn.step(dt, clock, this.gpu.nodeWorld, world, eye);
      if (this.showParticles && !this.wireframe) {
        this.particleRenderer ??= new ParticleRenderer(gl);
        this.particleRenderer.draw(viewProj, eye, [], null, [{ batches: this.popcorn.quads(eye), textures: this.popcornTextures }]);
      }
    }
    if (this.particles && this.particleRenderer) {
      const fx = this.effectModel;
      if (fx) {
        // The effect model's own animation of the same name, at the same point in it.
        const name = this.model.sequences.find((s) => s.start === clock.seqStart && s.end === clock.seqEnd)?.name;
        const s = fx.sequences.find((x) => x.name === name) ?? fx.sequences[0];
        const at = s ? Math.min(s.end, s.start + (clock.frame - clock.seqStart)) : 0;
        const fxClock: Clock = { frame: at, seqStart: s?.start ?? 0, seqEnd: s?.end ?? 0, time: clock.time };
        this.particles.step(dt, fxClock, poseNodes(fx, fxClock), world);
      } else {
        this.particles.step(dt, clock, this.gpu.nodeWorld, world);
      }
      if (this.showParticles && !this.wireframe) {
        this.particleRenderer.draw(viewProj, eye, [{ particles: this.particles, textures: fx ? this.effectTextures : this.gpu.textures, world }]);
      }
    }
  }

  /** Draws another model's particle emitters and ribbons instead of this one's: for a Reforged
   *  model whose effects are PopcornFX (not drawn), its classic copy's. Its textures come by
   *  setEffectTexture. */
  setEffectModel(m: Model) {
    if (!this.gl.isContextLost()) {
      for (const t of this.effectTextures) if (t) this.gl.deleteTexture(t);
    }
    this.effectModel = m;
    this.effectTextures = m.textures.map(() => null);
    this.particles = new ParticleInstance(m);
    this.particleRenderer ??= new ParticleRenderer(this.gl);
  }

  setEffectTexture(i: number, img: DecodedImage) {
    if (this.freed) return;
    if (!this.effectModel) return;
    const old = this.effectTextures[i];
    if (old && !this.gl.isContextLost()) this.gl.deleteTexture(old);
    const { flags } = this.effectModel.textures[i];
    this.effectTextures[i] = createTexture(this.gl, img, { repeat: [(flags & 1) !== 0, (flags & 2) !== 0] });
  }

  /** Draws the model's PopcornFX emitters (CORN) with these effects, one per emitter (null: not there). Their
   *  pictures come by setPopcornTexture. */
  setPopcorn(effects: readonly (PopcornEffect | null)[]) {
    this.popcorn = new PopcornInstance(this.model, effects);
    for (const t of this.popcornTextures.values()) if (t && !this.gl.isContextLost()) this.gl.deleteTexture(t);
    this.popcornTextures.clear();
  }

  /** `name`: the texture as the effect's renderers name it (Renderer.texture). */
  setPopcornTexture(name: string, img: DecodedImage) {
    if (this.freed || !this.popcorn) return;
    const old = this.popcornTextures.get(name);
    if (old) this.gl.deleteTexture(old);
    this.popcornTextures.set(name, createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** Particles alive now (0 without emitters). */
  get particleCount() { return (this.particles?.count ?? 0) + (this.popcorn?.count ?? 0); }
  get hasParticles() { return this.particles !== null || this.popcorn !== null; }

  dispose() {
    this.freed = true;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private freed = false;

  /** Deletes what this renderer made on its context, one object at a time, so the context stays good for other
   *  models on it (dispose() takes the whole context). The shared shader and team textures of the context stay.
   *  Safe to call twice and after the context was lost; the renderer draws nothing afterwards. */
  free() {
    if (this.freed) return;
    this.freed = true;
    this.gpu.dispose();
    const gl = this.gl;
    if (gl.isContextLost()) return;
    for (const t of [...this.gpu.textures, ...this.effectTextures, ...this.popcornTextures.values()]) if (t) gl.deleteTexture(t);
    gl.deleteVertexArray(this.grid.vao);
    gl.deleteBuffer(this.grid.buffer);
    gl.deleteProgram(this.lineProg);
    this.particleRenderer?.dispose();
  }
}
