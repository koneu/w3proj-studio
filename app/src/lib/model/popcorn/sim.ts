// One running PopcornFX effect: its layers' particles, spawned by events and moved by the effect's own scripts
// (vm.ts), and the quads its renderers draw. See docs/formats/popcornfx.md for what was worked out and what is a
// stand-in (turbulence, shape collisions, spatial layers, meshes). `scene.intersect` asks the scene (scene.ts).
//
// The effect lives in PopcornFX's units: 1 is 100 of the game's (an aura's ring has a size of 0.55, gravity is
// (0, 0, -10)). Positions go into the simulation divided by UNIT and come out multiplied by it (times the emitter's
// scale: PopcornSim.step).

import type { Mat4, Vec3 } from "../renderer";
import { QUAD_FLOATS, Quads } from "../quads";
import type { Curve, Layer, PopcornEffect, Renderer, Sampler, Script, Shape } from "./effect";
import { intersectInto, NO_HIT, type PopcornScene } from "./scene";
import { bitsToFloat, floatToBits, run, type Host } from "./vm";

export const UNIT = 100;

/** Most particles one layer of one effect keeps, and most a single event spawns. */
const MAX_PER_LAYER = 600, MAX_PER_EVENT = 200;
/** Most script instructions one step of one effect runs (the game's heaviest effect needs about a tenth). */
const MAX_WORK = 8_000_000;

/** Where a particle's "local" space is: null is the effect's emitter as it stands now. */
interface Origin { p: number[]; r: number[] }

interface Particle {
  /** Four lanes per field. */
  f: Float64Array;
  origin: Origin | null;
  /** Payload values by the layer's input index (null: not sent). */
  payload: (number[] | null)[];
  dead: boolean;
  /** Spawn order within the layer. */
  serial: number;
}

/** `kept`: a kick queued it, so it may not be reused (the payload and element pools below). */
interface PayloadElement { prev: number[]; cur: number[]; code: number; kept: boolean }
interface Payload { count: number; first: number; elements: (PayloadElement | undefined)[]; kept: boolean }
interface Spawn { count: number; first: number; names: string[]; elements: (PayloadElement | undefined)[]; parent: Particle | null }

const Ext = { field: 0, dt: 1, time: 2, attribute: 3, other: 4 } as const;
interface ExtLink { kind: number; index: number; name: string; sampler: Sampler | null }

const FN = [
  "rand", "vrand", "sample", "samplePosition", "effect.isRunning", "effect.age", "effect.position", "effect.axisUp", "effect.axisForward",
  "effect.axisSide", "self.kill", "hsv2rgb", "rgb2hsv", "generate", "duration", "trigger", "initPayload", "buildPayloadElement", "appendPayload",
  "kick", "extractPayloadElement", "xform", "scene.orientation_f_norm", "orientation_axisSide", "orientation_axisUp", "orientation_axisForward",
  "rotate", "radians.rotate", "orientation_mult", "view.position", "view.distance", "scene.intersect", "noHit", "zero", "one", "infinite",
] as const;
type Fn = (typeof FN)[number];
const F_rand = 0, F_vrand = 1, F_sample = 2, F_samplePosition = 3, F_effect_isRunning = 4, F_effect_age = 5, F_effect_position = 6, F_effect_axisUp = 7, F_effect_axisForward = 8, F_effect_axisSide = 9, F_self_kill = 10, F_hsv2rgb = 11, F_rgb2hsv = 12, F_generate = 13, F_duration = 14, F_trigger = 15, F_initPayload = 16, F_buildPayloadElement = 17, F_appendPayload = 18, F_kick = 19, F_extractPayloadElement = 20, F_xform = 21, F_scene_orientation_f_norm = 22, F_orientation_axisSide = 23, F_orientation_axisUp = 24, F_orientation_axisForward = 25, F_rotate = 26, F_radians_rotate = 27, F_orientation_mult = 28, F_view_position = 29, F_view_distance = 30, F_scene_intersect = 31, F_noHit = 32, F_zero = 33, F_one = 34, F_infinite = 35;
/** The function's number (the order of FN). */
const FN_CODE = new Map<string, number>(FN.map((n, i) => [n, i]));

interface FnLink { fn: Fn; /** Its number, for the dispatch. */ code: number; obj: ExtLink | null; point: boolean; inverse: boolean; identity: boolean }

interface Linked { script: Script; ext: ExtLink[]; fns: FnLink[]; /** FnLinks made for a call that names another external than the function's, by function and external. */ variants: Map<number, FnLink> }

interface LayerState {
  def: Layer;
  index: number;
  parts: Particle[];
  queue: Spawn[];
  init: Linked | null;
  evolve: Linked | null;
  life: number;
  invLife: number;
  serial: number;
}

/** A group of quads with one picture and blend mode. `quads`: six vertices each of position 3, uv 2, colour 4
 *  (ParticleRenderer's layout); `filter`: its blend modes (0 blend, 1 additive); `softness`: soft-particle fade
 *  distance in game units when enabled. The array is the effect's own, filled again by the next PopcornSim.quads. */
export interface SpriteBatch { texture: string; filter: number; quads: Float32Array; softness?: number }

function link(layer: Layer, script: Script | null): Linked | null {
  if (!script) return null;
  const ext: ExtLink[] = script.externals.map(({ name }) => {
    const field = layer.fieldIndex.get(name);
    if (field !== undefined) return { kind: Ext.field, index: field, name, sampler: null };
    if (name === "scene.dt") return { kind: Ext.dt, index: 0, name, sampler: null };
    if (name === "scene.time") return { kind: Ext.time, index: 0, name, sampler: null };
    if (name.startsWith("__a_")) return { kind: Ext.attribute, index: 0, name: name.slice(4), sampler: null };
    return { kind: Ext.other, index: 0, name, sampler: layer.samplers.get(name) ?? null };
  });
  const fns: FnLink[] = script.functions.map(({ name, obj }) => {
    const o = obj >= 0 ? ext[obj] : null, type = obj >= 0 ? script.externals[obj].type : "";
    const base: FnLink = { fn: "zero", code: F_zero, obj: o, point: false, inverse: false, identity: false };
    const x = /^xform_(l2w|w2l|w2w)_([fd])_masked$/.exec(name);
    if (x) return { ...base, fn: "xform", code: F_xform, point: x[2] === "f", inverse: x[1] === "w2l", identity: x[1] === "w2w" };
    if (type === "SpatialLayerType") return name === "closestF3" ? { ...base, fn: "infinite", code: F_infinite } : base;
    if (name.startsWith("extractPayloadElement")) return { ...base, fn: "extractPayloadElement", code: F_extractPayloadElement };
    if (name === "generate" || name === "duration" || (FN as readonly string[]).includes(name)) return { ...base, fn: name as Fn, code: FN_CODE.get(name)! };
    if (name === "intersect" || name === "project") return { ...base, fn: "noHit", code: F_noHit };
    if (name === "contains") return { ...base, fn: "one", code: F_one };
    return base;
  });
  return { script, ext, fns, variants: new Map() };
}

const quatToMat = (x: number, y: number, z: number, w: number): number[] => {
  const l = Math.hypot(x, y, z, w);
  if (!(l > 1e-12)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  x /= l; y /= l; z /= l; w /= l;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
  ];
};
/** `r` (3×3, columns) times the vector. */
const rot = (r: number[], x: number, y: number, z: number): number[] => [r[0] * x + r[3] * y + r[6] * z, r[1] * x + r[4] * y + r[7] * z, r[2] * x + r[5] * y + r[8] * z];
const rotInv = (r: number[], x: number, y: number, z: number): number[] => [r[0] * x + r[1] * y + r[2] * z, r[3] * x + r[4] * y + r[5] * z, r[6] * x + r[7] * y + r[8] * z];
/** A vector turned by a quaternion (x, y, z, w). */
const quatRotate = (q: number[], v: number[]): number[] => rot(quatToMat(q[0], q[1], q[2], q[3]), v[0], v[1], v[2]);

/** A curve at `t`: Hermite between its keys (or straight lines), held before the first and after the last. */
export function sampleCurve(c: Curve, t: number, out: Float64Array | number[], off = 0): void {
  const { times, values, tangents, dim } = c, n = times.length;
  let i = 0;
  if (!(t > times[0])) { for (let k = 0; k < dim; k++) out[off + k] = values[k]; return; }
  if (t >= times[n - 1]) { for (let k = 0; k < dim; k++) out[off + k] = values[(n - 1) * dim + k]; return; }
  while (i + 2 < n && t >= times[i + 1]) i++;
  const span = times[i + 1] - times[i], u = span > 0 ? (t - times[i]) / span : 0;
  const u2 = u * u, u3 = u2 * u;
  for (let k = 0; k < dim; k++) {
    const p0 = values[i * dim + k], p1 = values[(i + 1) * dim + k];
    if (!tangents) { out[off + k] = p0 + (p1 - p0) * u; continue; }
    const m0 = tangents[(i * 2 + 1) * dim + k], m1 = tangents[(i + 1) * 2 * dim + k];
    out[off + k] = (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1;
  }
}

/** A random point of a shape. Shapes are stored as authored, y up: the result is turned to the scripts' z up
 *  (x, y, z) -> (x, -z, y), as the baked scripts' own constants are. */
export function sampleShape(s: Shape, rnd: () => number): number[] {
  let x = 0, y = 0, z = 0;
  const ring = (inner: number, outer: number) => {
    const a = rnd() * Math.PI * 2, r = Math.sqrt(inner * inner + (outer * outer - inner * inner) * rnd());
    x = Math.cos(a) * r; z = Math.sin(a) * r;
  };
  switch (s.type) {
    case 0: x = (rnd() - 0.5) * s.box[0]; y = (rnd() - 0.5) * s.box[1]; z = (rnd() - 0.5) * s.box[2]; break;
    case 1: case 2: {
      const inner = Math.min(Math.abs(s.innerRadius), Math.abs(s.radius)), outer = Math.abs(s.radius);
      const r = Math.cbrt(inner ** 3 + (outer ** 3 - inner ** 3) * rnd());
      const cz = rnd() * 2 - 1, a = rnd() * Math.PI * 2, sz = Math.sqrt(1 - cz * cz);
      x = Math.cos(a) * sz * r; y = cz * r; z = Math.sin(a) * sz * r;
      if (s.type === 2) { x *= s.scale[0]; y *= s.scale[1]; z *= s.scale[2]; }
      break;
    }
    case 3: case 4: ring(Math.min(Math.abs(s.innerRadius), Math.abs(s.radius)), Math.abs(s.radius)); y = (rnd() - 0.5) * s.height; break;
    case 5: { const h = rnd(); ring(0, Math.abs(s.radius) * (1 - h)); y = h * s.height; break; }
    default: break;
  }
  // Turned by its angles (degrees around x, then y, then z), then moved.
  const [ex, ey, ez] = s.euler.map((d) => (d * Math.PI) / 180);
  if (ex) { const c = Math.cos(ex), n = Math.sin(ex); [y, z] = [y * c - z * n, y * n + z * c]; }
  if (ey) { const c = Math.cos(ey), n = Math.sin(ey); [x, z] = [x * c + z * n, -x * n + z * c]; }
  if (ez) { const c = Math.cos(ez), n = Math.sin(ez); [x, y] = [x * c - y * n, x * n + y * c]; }
  x += s.position[0]; y += s.position[1]; z += s.position[2];
  return [x, -z, y];
}

function hsv2rgb(h: number, s: number, v: number): number[] {
  h = (h - Math.floor(h)) * 6;
  s = Math.min(1, Math.max(0, s));
  const i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  return i === 0 ? [v, t, p] : i === 1 ? [q, v, p] : i === 2 ? [p, v, t] : i === 3 ? [p, q, v] : i === 4 ? [t, p, v] : [v, p, q];
}
/** hsv2rgb into `out[o..o+2]` (the arguments may be that very slot). */
function hsv2rgbInto(out: Float64Array, o: number, h: number, s: number, v: number) {
  h = (h - Math.floor(h)) * 6;
  s = Math.min(1, Math.max(0, s));
  const i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  switch (i) {
    case 0: out[o] = v; out[o + 1] = t; out[o + 2] = p; break;
    case 1: out[o] = q; out[o + 1] = v; out[o + 2] = p; break;
    case 2: out[o] = p; out[o + 1] = v; out[o + 2] = t; break;
    case 3: out[o] = p; out[o + 1] = q; out[o + 2] = v; break;
    case 4: out[o] = t; out[o + 1] = p; out[o + 2] = v; break;
    default: out[o] = v; out[o + 1] = p; out[o + 2] = q; break;
  }
}
function rgb2hsvInto(out: Float64Array, o: number, r: number, g: number, b: number) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  out[o] = h / 6; out[o + 1] = max > 0 ? d / max : 0; out[o + 2] = max;
}
function rgb2hsv(r: number, g: number, b: number): number[] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, max > 0 ? d / max : 0, max];
}

/** One effect at one emitter. Step it with the emitter's place, then ask for its quads. */
export class PopcornSim implements Host {
  private layers: LayerState[];
  private attributes = new Map<string, number[]>();
  /** Seconds since the effect was started, and since this simulation was made. */
  age = 0;
  time = 0;
  running = false;
  private dt = 0;
  /** The emitter: position (PopcornFX units), rotation (3×3) and its uniform scale. */
  private at: number[] = [0, 0, 0];
  private turn: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  private scale = 1;
  /** Game units in one of the effect's: UNIT times the emitter's scale (see step). */
  private unit = UNIT;
  private eye: number[] = [0, 0, 0];
  // What the script being run works on.
  private state!: LayerState;
  private part!: Particle;
  private linked!: Linked;
  private work = 0;
  // The payloads and elements the script run now has built (the first `np` and `ne` of the pools, which a script run
  // refills: most runs kick nothing, and a kicked one is replaced by a new object).
  private payloads: Payload[] = [];
  private elements: PayloadElement[] = [];
  private np = 0;
  private ne = 0;
  /** Script failures seen (a script that throws stops its layer). */
  readonly errors: string[] = [];
  /** The world the effect's particles collide with (`scene.intersect`); null: nothing to hit. */
  scene: PopcornScene | null = null;

  constructor(readonly effect: PopcornEffect, private random: () => number = Math.random, private limit = MAX_PER_LAYER) {
    this.layers = effect.layers.map((def, index) => ({
      def, index, parts: [], queue: [], serial: 0,
      init: def.broken ? null : link(def, def.init), evolve: def.broken ? null : link(def, def.evolve),
      life: def.fieldIndex.get("self.lifeRatio") ?? -1, invLife: def.fieldIndex.get("self.invLife") ?? -1,
    }));
    for (const [name, v] of effect.attributes) this.attributes.set(name, v);
  }

  /** Particles alive now. */
  get count() { return this.layers.reduce((n, l) => n + l.parts.length, 0); }

  /** An attribute of the effect (`Game.EmissionRateMultiplier`, `Game.TeamColor`, …): up to four lanes. */
  setAttribute(name: string, value: number[]) {
    this.attributes.set(name, [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 0]);
  }

  /** Starts the effect anew: its start layers get their particle. What is alive stays. */
  start() {
    this.running = true;
    this.age = 0;
    for (const t of this.effect.start) this.layers[t]?.queue.push({ count: 1, first: 0, names: [], elements: [], parent: null });
  }

  /** Stops emitting: the scripts see the effect as not running and let their particles end. */
  stop() { this.running = false; }

  /** Drops every particle. */
  clear() { for (const l of this.layers) { l.parts.length = 0; l.queue.length = 0; } }

  /** Advances `dt` seconds. `emitter`: the emitter's matrix to the world (game units); `eye`: the camera.
   *  The whole effect is as large as the emitter's scale (x axis) says: its places, sizes, speeds and gravity. The
   *  World Editor's HD torch (LOth: its PopcornFX emitter on a node scaled 0.5, scripts that never read the scale)
   *  shows a flame half as large as the effect's own numbers, and one placed at 1.2 a flame 1.5 times one at 0.8
   *  (we-drive, 2026-12-02). A script's own use of the scale (xform) is in that already. */
  step(dt: number, emitter: Mat4, eye?: Vec3) {
    if (!(dt >= 0) || !Number.isFinite(dt)) return;
    this.dt = dt;
    this.time += dt;
    this.age += dt;
    const sx = Math.hypot(emitter[0], emitter[1], emitter[2]) || 1, sy = Math.hypot(emitter[4], emitter[5], emitter[6]) || 1, sz = Math.hypot(emitter[8], emitter[9], emitter[10]) || 1;
    const unit = (this.unit = Number.isFinite(sx) && sx > 1e-6 ? UNIT * sx : UNIT);
    this.at = [emitter[12] / unit, emitter[13] / unit, emitter[14] / unit];
    this.turn = [emitter[0] / sx, emitter[1] / sx, emitter[2] / sx, emitter[4] / sy, emitter[5] / sy, emitter[6] / sy, emitter[8] / sz, emitter[9] / sz, emitter[10] / sz];
    this.scale = 1;
    if (eye) this.eye = [eye[0] / unit, eye[1] / unit, eye[2] / unit];
    this.work = 0;
    for (const state of this.layers) {
      if (!state.evolve && !state.init && !state.queue.length && !state.parts.length) continue;
      for (const p of state.parts) this.evolve(state, p, dt);
      // What events asked for since this layer's last turn: each new particle is set up and lives the rest of the step.
      const queue = state.queue;
      state.queue = [];
      for (const spawn of queue) this.spawn(state, spawn, dt);
      let keep = 0;
      for (const p of state.parts) if (!p.dead) state.parts[keep++] = p;
      state.parts.length = keep;
    }
  }

  private exec(state: LayerState, linked: Linked, p: Particle): boolean {
    // A step has a budget of instructions: an effect made to be heavy slows down instead of holding the frame.
    this.work += linked.script.program.instrs.length;
    if (this.work > MAX_WORK) return true;
    this.state = state; this.part = p; this.linked = linked;
    this.np = 0; this.ne = 0;
    try {
      run(linked.script.program, this);
      return true;
    } catch (e) {
      // A script this reader can't run: the layer stops rather than drawing something made up.
      if (this.errors.length < 8) this.errors.push(`layer ${state.index}: ${e instanceof Error ? e.message : String(e)}`);
      state.init = state.evolve = null;
      state.parts.length = 0;
      state.queue.length = 0;
      return false;
    }
  }

  private evolve(state: LayerState, p: Particle, dt: number) {
    if (p.dead) return;
    const saved = this.dt;
    this.dt = dt;
    if (state.life >= 0 && state.invLife >= 0) {
      const inv = p.f[state.invLife * 4], life = p.f[state.life * 4];
      // An endless rate ends the particle on its first step, whatever the step.
      p.f[state.life * 4] = inv === Infinity ? 1 : Math.min(1, life + (Number.isFinite(inv) && inv > 0 ? inv * dt : 0));
    }
    if (state.evolve && !this.exec(state, state.evolve, p)) { this.dt = saved; return; }
    this.dt = saved;
    if (state.life >= 0 && !(p.f[state.life * 4] < 1)) p.dead = true;
  }

  private spawn(state: LayerState, s: Spawn, dt: number) {
    const def = state.def;
    if (def.broken) return;
    const count = Math.min(s.count, MAX_PER_EVENT);
    // Where the event sent each of the layer's inputs (its elements' index), looked up once for all its particles.
    const kinds = def.inputs, sentTo = kinds.map((name) => s.names.indexOf(name));
    const posK = s.names.indexOf("Position"), oriK = s.names.indexOf("Orientation");
    for (let i = 0; i < count; i++) {
      if (state.parts.length >= this.limit) return;
      // How far through the step this one comes: the last of them at its end.
      const t = (i + 1) / count;
      const p: Particle = { f: new Float64Array(def.fields.length * 4), origin: s.parent?.origin ?? null, payload: [], dead: false, serial: state.serial++ };
      const payload = p.payload;
      for (let j = 0; j < kinds.length; j++) {
        const name = kinds[j];
        payload.push(this.sent(s, sentTo[j], i, t) ?? (
          name === "EmittedCount" ? [s.first + i]
            : name === "LifeRatio" ? [s.parent && this.lifeOf(s.parent) || 0]
              : name === "Size" ? [1] : name === "Color" ? [1, 1, 1, 1] : null));
      }
      const position = this.sent(s, posK, i, t);
      if (position && position.length >= 3) {
        const orientation = this.sent(s, oriK, i, t);
        const r = orientation && orientation.length >= 4 ? quatToMat(orientation[0], orientation[1], orientation[2], orientation[3]) : p.origin?.r ?? [...this.turn];
        p.origin = { p: position.slice(0, 3), r };
      }
      state.parts.push(p);
      if (state.init && !this.exec(state, state.init, p)) return;
      this.evolve(state, p, dt * (1 - t));
    }
  }

  /** What the event `s` sent through its element `k` to its particle `i` (of `t` through the step): the element's
   *  value between its two ends, or the particle's number; null: nothing. */
  private sent(s: Spawn, k: number, i: number, t: number): number[] | null {
    const e = k >= 0 ? s.elements[k] : undefined;
    if (!e) return null;
    if (e.code >> 8 === 3) return [s.first + i];
    const { prev, cur } = e, out: number[] = [];
    for (let j = 0; j < cur.length; j++) { const c = cur[j], a = prev[j] ?? c; out.push(a + (c - a) * t); }
    return out;
  }

  private tmp4 = [0, 0, 0, 0];
  private hit = [0, 0, 0, 0];
  private parentLife = new WeakMap<Particle, number>();
  private lifeOf(p: Particle): number { return this.parentLife.get(p) ?? 0; }

  // ---------------------------------------------------------------- Host

  fieldBase(ext: number): number { const e = this.linked.ext[ext]; return e.kind === Ext.field ? e.index * 4 : -1; }
  get f(): Float64Array { return this.part.f; }

  load(ext: number, R: Float64Array, off: number, n: number): void {
    const e = this.linked.ext[ext];
    switch (e.kind) {
      case Ext.field: { const f = this.part.f, o = e.index * 4; for (let k = 0; k < n; k++) R[off + k] = f[o + k]; break; }
      case Ext.dt: R[off] = this.dt; break;
      case Ext.time: R[off] = this.time; break;
      case Ext.attribute: {
        const v = this.attributes.get(e.name);
        for (let k = 0; k < n; k++) R[off + k] = v ? v[k] : 1;
        break;
      }
      default: for (let k = 0; k < n; k++) R[off + k] = 0;
    }
  }

  store(ext: number, R: Float64Array, off: number, n: number): void {
    const e = this.linked.ext[ext];
    if (e.kind !== Ext.field) return;
    const f = this.part.f, o = e.index * 4;
    for (let k = 0; k < n; k++) f[o + k] = R[off + k];
  }

  // The call being run (see call): where its result goes and its arguments.
  private cd = -1;
  private cn = 0;
  private cR: Float64Array = new Float64Array(0);
  private cArgs: number[] = [];
  private cArgN: number[] = [];
  private put(v: number[]) { const R = this.cR, d = this.cd; if (d >= 0) for (let k = 0, n = this.cn; k < n; k++) R[d + k] = v[k] ?? 0; }
  /** put([a]), put([a, b, c]) and put([a, b, c, e]) without the array. */
  private put1(a: number) { const R = this.cR, d = this.cd; if (d >= 0) { R[d] = a; for (let k = 1, n = this.cn; k < n; k++) R[d + k] = 0; } }
  private put3(a: number, b: number, c: number) {
    const R = this.cR, d = this.cd, n = this.cn;
    if (d < 0) return;
    if (n > 0) R[d] = a;
    if (n > 1) R[d + 1] = b;
    if (n > 2) R[d + 2] = c;
    for (let k = 3; k < n; k++) R[d + k] = 0;
  }
  private put4(a: number, b: number, c: number, e: number) {
    const R = this.cR, d = this.cd, n = this.cn;
    if (d < 0) return;
    if (n > 0) R[d] = a;
    if (n > 1) R[d + 1] = b;
    if (n > 2) R[d + 2] = c;
    if (n > 3) R[d + 3] = e;
    for (let k = 4; k < n; k++) R[d + k] = 0;
  }
  private vec(i: number, len = this.cArgN[i] ?? 0): number[] { const o = this.cArgs[i], R = this.cR, out: number[] = []; for (let k = 0; k < len; k++) out.push(o >= 0 ? R[o + k] : 0); return out; }
  /** vec(i) into `to` (no new array). */
  private fillVec(to: number[], i: number) {
    const o = this.cArgs[i], len = this.cArgN[i] ?? 0, R = this.cR;
    to.length = len;
    for (let k = 0; k < len; k++) to[k] = o >= 0 ? R[o + k] : 0;
  }
  private arg(i: number) { const o = this.cArgs[i]; return o >= 0 ? this.cR[o] : 0; }

  call(fn: number, obj: number, R: Float64Array, d: number, n: number, args: number[], argN: number[]): void {
    const F = this.linked.fns[fn], rnd = this.random;
    // The call names the external it works on (one `sample` serves every curve of a script).
    let L = F;
    if (obj >= 0 && this.linked.ext[obj] !== F.obj) {
      const key = fn * 65536 + obj;
      L = this.linked.variants.get(key) as FnLink;
      if (!L) this.linked.variants.set(key, (L = { ...F, obj: this.linked.ext[obj] }));
    }
    this.cd = d; this.cn = n; this.cR = R; this.cArgs = args; this.cArgN = argN;
    const origin = this.part.origin;
    const at = origin ? origin.p : this.at, turn = origin ? origin.r : this.turn;
    switch (L.code) {
      case F_rand: for (let k = 0; k < n; k++) { const a = R[args[0] + (argN[0] > 1 ? k : 0)], b = R[args[1] + (argN[1] > 1 ? k : 0)]; if (d >= 0) R[d + k] = a + (b - a) * rnd(); } break;
      case F_vrand: {
        const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - z * z);
        const len = args.length >= 3 ? this.arg(0) + (this.arg(1) - this.arg(0)) * rnd() : 1;
        this.put([Math.cos(a) * s * len, Math.sin(a) * s * len, z * len]);
        break;
      }
      case F_sample: {
        const s = L.obj?.sampler;
        if (s?.kind === "curve") {
          if (d >= 0) {
            const tmp = this.tmp4;
            tmp.fill(0);
            sampleCurve(s, this.arg(0), tmp);
            for (let k = 0; k < n; k++) R[d + k] = tmp[k];
          }
        } else if (s?.kind === "turbulence") {
          // A stand-in for PopcornFX's turbulence field: a smooth field of the same reach and strength.
          const [x, y, z] = this.vec(0, 3), q = 1 / s.scale;
          const w = (a: number, b: number, c: number) => Math.sin(a * q * 1.7 + b * q * 2.3 + 1.3) * Math.cos(c * q * 1.9 + a * q * 0.7 + 0.5);
          this.put([w(x, y, z) * s.strength, w(y, z, x) * s.strength, w(z, x, y) * s.strength]);
        } else this.put([]);
        break;
      }
      case F_samplePosition: { const s = L.obj?.sampler; this.put(s?.kind === "shape" ? sampleShape(s, rnd) : [0, 0, 0]); break; }
      case F_effect_isRunning: this.put1(this.running ? 1 : 0); break;
      case F_effect_age: this.put1(this.age); break;
      case F_effect_position: this.put(this.at); break;
      case F_effect_axisSide: this.put(this.turn.slice(0, 3)); break;
      case F_effect_axisForward: this.put(this.turn.slice(3, 6)); break;
      case F_effect_axisUp: this.put(this.turn.slice(6, 9)); break;
      case F_self_kill: if (this.arg(0) !== 0) this.part.dead = true; break;
      case F_hsv2rgb: {
        const o = args[0];
        if (o >= 0 && d >= 0 && n >= 4) { const w = R[o + 3]; hsv2rgbInto(R, d, R[o], R[o + 1], R[o + 2]); R[d + 3] = w; break; }
        const v = this.vec(0, 4); this.put([...hsv2rgb(v[0], v[1], v[2]), v[3]]);
        break;
      }
      case F_rgb2hsv: {
        const o = args[0];
        if (o >= 0 && d >= 0 && n >= 4) { const w = R[o + 3]; rgb2hsvInto(R, d, R[o], R[o + 1], R[o + 2]); R[d + 3] = w; break; }
        const v = this.vec(0, 4); this.put([...rgb2hsv(v[0], v[1], v[2]), v[3]]);
        break;
      }
      case F_generate: {
        if (L.obj) {
          // An event stream: (carry, previous age, age, …): the events whose time lies in [previous age, age).
          const s = L.obj.sampler, prev = this.arg(1), now = this.arg(2);
          const times = s?.kind === "events" ? s.times : [0];
          const count = times.filter((t) => t >= prev && t < now).length;
          this.put3(R[args[0]], R[args[0] + 1] + count, count);
          break;
        }
        // (carry, amount, per, …): `amount / per` more particles are due; the carry keeps the fraction (a float in
        // an int lane) and how many were made.
        const per = this.arg(2);
        let due = bitsToFloat(R[args[0]]) + (per > 0 ? this.arg(1) / per : this.arg(1));
        if (!Number.isFinite(due) || due < 0) due = 0;
        const count = Math.min(MAX_PER_EVENT, Math.floor(due));
        due = Math.min(1, due - Math.floor(due));
        this.put3(floatToBits(due), R[args[0] + 1] + count, count);
        break;
      }
      case F_duration: { const s = L.obj?.sampler; this.put([s?.kind === "events" ? Math.max(...s.times) : 0]); break; }
      // (condition, moment, ctx): one particle when the condition holds. The moment is where in the step it happens
      // (1 its end; a collision passes how far through its move the particle hit), not a count.
      case F_trigger: this.put3(0, 0, this.arg(0) !== 0 ? 1 : 0); break;
      case F_initPayload: {
        const R = this.cR, o = this.cArgs[1], g1 = o >= 0 ? R[o + 1] : 0, g2 = o >= 0 ? R[o + 2] : 0;
        let pl = this.payloads[this.np];
        if (!pl || pl.kept) this.payloads[this.np] = pl = { count: 0, first: 0, elements: [], kept: false };
        pl.count = g2; pl.first = g1 - g2; pl.elements.length = 0;
        this.np++;
        this.put1(this.np);
        break;
      }
      case F_buildPayloadElement: {
        let e = this.elements[this.ne];
        if (!e || e.kept) this.elements[this.ne] = e = { prev: [], cur: [], code: 0, kept: false };
        this.fillVec(e.prev, 1); this.fillVec(e.cur, 2);
        e.code = this.arg(3);
        this.ne++;
        this.put1(this.ne);
        break;
      }
      case F_appendPayload: {
        const pi = this.arg(0) - 1, ei = this.arg(2) - 1, p = pi >= 0 && pi < this.np ? this.payloads[pi] : undefined, e = ei >= 0 && ei < this.ne ? this.elements[ei] : undefined, index = this.arg(1);
        if (p && e && index >= 0 && index < 64) p.elements[index] = e;
        this.put1(this.arg(0));
        break;
      }
      case F_kick: {
        const pi = this.arg(0) - 1, p = pi >= 0 && pi < this.np ? this.payloads[pi] : undefined, out = L.obj ? this.state.def.outputs.get(L.obj.name) : undefined;
        if (!p || !out || !(p.count > 0)) break;
        if (this.state.life >= 0) this.parentLife.set(this.part, this.part.f[this.state.life * 4]);
        for (const t of out.targets) {
          const target = this.layers[t];
          if (target && target.queue.length < 4096) { p.kept = true; for (const e of p.elements) if (e) e.kept = true; target.queue.push({ count: p.count, first: p.first, names: out.payload, elements: p.elements, parent: this.part }); }
        }
        break;
      }
      case F_extractPayloadElement: this.put(this.part.payload[this.arg(0)] ?? []); break;
      case F_xform: {
        const v = this.vec(0, 3), mask = this.arg(1);
        if (L.identity) { this.put(v); break; }
        let [x, y, z] = v;
        if (L.inverse) {
          if (L.point && mask & 1) { x -= at[0]; y -= at[1]; z -= at[2]; }
          if (mask & 2) [x, y, z] = rotInv(turn, x, y, z);
          if (mask & 4) { x /= this.scale; y /= this.scale; z /= this.scale; }
        } else {
          if (mask & 4) { x *= this.scale; y *= this.scale; z *= this.scale; }
          if (mask & 2) [x, y, z] = rot(turn, x, y, z);
          if (L.point && mask & 1) { x += at[0]; y += at[1]; z += at[2]; }
        }
        this.put([x, y, z]);
        break;
      }
      case F_scene_orientation_f_norm: {
        // The turn that takes "forward" (y) to the direction, by the shortest way.
        const o = this.cArgs[0], R = this.cR;
        const x = o >= 0 ? R[o] : 0, y = o >= 0 ? R[o + 1] : 0, z = o >= 0 ? R[o + 2] : 0, l = Math.hypot(x, y, z);
        if (!(l > 1e-12)) { this.put4(0, 0, 0, 1); break; }
        const dx = x / l, dy = y / l, dz = z / l;
        if (dy < -0.999999) { this.put4(0, 0, 1, 0); break; }
        const ql = Math.hypot(dz, 0, -dx, 1 + dy);
        this.put4(dz / ql, 0 / ql, -dx / ql, (1 + dy) / ql);
        break;
      }
      case F_orientation_axisSide: this.put(quatRotate(this.vec(0, 4), [1, 0, 0])); break;
      case F_orientation_axisForward: this.put(quatRotate(this.vec(0, 4), [0, 1, 0])); break;
      case F_orientation_axisUp: this.put(quatRotate(this.vec(0, 4), [0, 0, 1])); break;
      case F_rotate: this.put(quatRotate(this.vec(1, 4), this.vec(0, 3))); break;
      case F_radians_rotate: {
        const axis = this.vec(1, 3), l = Math.hypot(...axis) || 1, h = this.arg(2) / 2, s = Math.sin(h) / l;
        this.put(quatRotate([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)], this.vec(0, 3)));
        break;
      }
      case F_orientation_mult: {
        const [ax, ay, az, aw] = this.vec(0, 4), [bx, by, bz, bw] = this.vec(1, 4);
        this.put([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]);
        break;
      }
      case F_view_position: this.put(this.eye); break;
      case F_view_distance: { const v = this.vec(0, 3); this.put1(Math.hypot(v[0] - this.eye[0], v[1] - this.eye[1], v[2] - this.eye[2])); break; }
      case F_scene_intersect: {
        // (start, direction, length, …) of the particle's move, in the world: (normal, distance) of the first hit.
        const scene = this.scene;
        if (!scene) { this.put(NO_HIT as number[]); break; }
        const R = this.cR, o = this.cArgs[0], v = this.cArgs[1], hit = this.hit;
        const u = this.unit;
        intersectInto(scene, (o >= 0 ? R[o] : 0) * u, (o >= 0 ? R[o + 1] : 0) * u, (o >= 0 ? R[o + 2] : 0) * u, v >= 0 ? R[v] : 0, v >= 0 ? R[v + 1] : 0, v >= 0 ? R[v + 2] : 0, this.arg(2) * u, hit);
        hit[3] /= u;
        this.put(hit);
        break;
      }
      case F_noHit: this.put([...NO_HIT]); break;
      case F_infinite: this.put([Infinity, Infinity, Infinity, Infinity]); break;
      case F_one: this.put([1, 1, 1, 1]); break;
      default: this.put([]);
    }
  }

  // ---------------------------------------------------------------- drawing

  /** The quads of the particles now, in game units, by picture and blend mode. `eye`: the camera (quads face it). */
  quads(eye: Vec3): SpriteBatch[] {
    const batches: { key: string; texture: string; filter: number; softness: number; list: Quads }[] = [];
    for (const state of this.layers) {
      if (!state.parts.length) continue;
      for (const r of state.def.renderers) {
        if (r.kind === "other" || r.distortion || r.position < 0) continue;
        const filter = r.blend === 2 || r.blend === 3 ? 0 : 1;
        // SoftnessDistance is in world units (UNIT = 100), independent of emitter node scale.
        const softness = r.softness > 0 ? r.softness * UNIT : 0;
        const key = `${r.texture}|${filter}|${softness}`;
        let b = batches.find((x) => x.key === key);
        if (!b) {
          const list = (this.lists[batches.length] ??= new Quads());
          list.length = 0;
          batches.push((b = { key, texture: r.texture, filter, softness, list }));
        }
        if (r.kind === "ribbon") ribbon(b.list, state.parts, r, eye, this.unit);
        else for (const p of state.parts) billboard(b.list, p.f, r, eye, this.unit);
      }
    }
    const out: SpriteBatch[] = [];
    for (const { texture, filter, softness, list } of batches) if (list.length) out.push({ texture, filter, quads: list.view(), ...(softness > 0 ? { softness } : {}) });
    return out;
  }
  /** What quads() fills, a list per batch. */
  private readonly lists: Quads[] = [];
}

const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: number[]): number[] => { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0]; };

const COLOUR = [0, 0, 0, 0];
/** Colour of a particle for a renderer into COLOUR: its field (HDR, kept below 8), white without one. "Additive without
 *  alpha" draws at full strength. False when it isn't seen. */
function colour(f: Float64Array, r: Renderer): boolean {
  const o = r.color * 4, c = COLOUR;
  if (r.color >= 0) { c[0] = f[o]; c[1] = f[o + 1]; c[2] = f[o + 2]; c[3] = f[o + 3]; } else { c[0] = c[1] = c[2] = c[3] = 1; }
  if (r.blend === 1) c[3] = 1;
  for (let k = 0; k < 4; k++) c[k] = Number.isFinite(c[k]) ? Math.min(8, Math.max(0, c[k])) : 0;
  c[3] = Math.min(1, c[3]);
  return c[3] > 0 && c[0] + c[1] + c[2] > 0;
}

function shown(f: Float64Array, r: Renderer): boolean {
  return r.enabled < 0 || f[r.enabled * 4] !== 0;
}

// Scratch of billboard: the quad's right and up vectors.
let rx = 0, ry = 0, rz = 0, ux = 0, uy = 0, uz = 0;
/** The unit vector of (x, y, z) into (ox, oy, oz) of the scratch above, `which` 0: right, 1: up; zero when too short. */
function setUnit(which: number, x: number, y: number, z: number) {
  const l = Math.hypot(x, y, z), k = l > 1e-9 ? 1 / l : 0;
  if (which === 0) { rx = x * k; ry = y * k; rz = z * k; } else { ux = x * k; uy = y * k; uz = z * k; }
}

/** `gameUnits`: game units in one of the effect's (PopcornSim.unit). */
function billboard(out: Quads, f: Float64Array, r: Renderer, eye: Vec3, gameUnits: number) {
  if (!shown(f, r)) return;
  if (!colour(f, r)) return;
  const c = COLOUR, c0 = c[0], c1 = c[1], c2 = c[2], c3 = c[3];
  const po = r.position * 4;
  const px = f[po] * gameUnits, py = f[po + 1] * gameUnits, pz = f[po + 2] * gameUnits;
  let w = r.size >= 0 ? f[r.size * 4] : 1, h = w;
  if (r.size2 >= 0) { w = f[r.size2 * 4]; h = f[r.size2 * 4 + 1]; }
  w *= gameUnits; h *= gameUnits;
  if (!Number.isFinite(px + py + pz) || !Number.isFinite(w) || !Number.isFinite(h) || (w === 0 && h === 0)) return;
  // The unit vector to the eye.
  let ex = eye[0] - px, ey = eye[1] - py, ez = eye[2] - pz;
  const el = Math.hypot(ex, ey, ez), ek = el > 1e-9 ? 1 / el : 0;
  ex *= ek; ey *= ek; ez *= ek;
  const ao = r.axis * 4, ax = r.axis >= 0 ? f[ao] : 0, ay = r.axis >= 0 ? f[ao + 1] : 0, az = r.axis >= 0 ? f[ao + 2] : 1;
  if (r.mode === 5) {
    // In the plane of its normal, "up" along its axis.
    const no = r.normal * 4;
    let nx = r.normal >= 0 ? f[no] : 0, ny = r.normal >= 0 ? f[no + 1] : 0, nz = r.normal >= 0 ? f[no + 2] : 1;
    const nl = Math.hypot(nx, ny, nz), nk = nl > 1e-9 ? 1 / nl : 0;
    nx *= nk; ny *= nk; nz *= nk;
    setUnit(0, ny * az - nz * ay, nz * ax - nx * az, nx * ay - ny * ax);
    if (!rx && !ry && !rz) setUnit(0, 0, nz, -ny);
    ux = ry * nz - rz * ny; uy = rz * nx - rx * nz; uz = rx * ny - ry * nx;
  } else if (r.mode >= 2 && r.mode <= 4) {
    // Along its axis, turned toward the camera; its length is the axis's (plus the size at both ends for 3 and 4).
    const len = Math.hypot(ax, ay, az) * gameUnits;
    setUnit(1, ax, ay, az);
    setUnit(0, uy * ez - uz * ey, uz * ex - ux * ez, ux * ey - uy * ex);
    h = len / 2 + (r.mode === 2 ? 0 : h);
    if (!(h > 0)) return;
  } else {
    setUnit(0, -ey, ex, 0);
    if (!rx && !ry && !rz) { rx = 1; ry = 0; rz = 0; }
    setUnit(1, ey * rz - ez * ry, ez * rx - ex * rz, ex * ry - ey * rx);
  }
  // Turned in its plane (degrees), except those along an axis.
  const angle = r.rotation >= 0 && (r.mode < 2 || r.mode === 5) ? (f[r.rotation * 4] * Math.PI) / 180 : 0;
  if (angle && Number.isFinite(angle)) {
    const cs = Math.cos(angle), sn = Math.sin(angle);
    const nrx = rx * cs + ux * sn, nry = ry * cs + uy * sn, nrz = rz * cs + uz * sn;
    const nux = ux * cs - rx * sn, nuy = uy * cs - ry * sn, nuz = uz * cs - rz * sn;
    rx = nrx; ry = nry; rz = nrz; ux = nux; uy = nuy; uz = nuz;
  }
  const cols = r.atlas[0], rows = r.atlas[1];
  let cell = r.textureId >= 0 ? Math.floor(f[r.textureId * 4]) : 0;
  cell = Number.isFinite(cell) ? ((cell % (cols * rows)) + cols * rows) % (cols * rows) : 0;
  const u0 = (cell % cols) / cols, v0 = Math.floor(cell / cols) / rows, u1 = u0 + 1 / cols, v1 = v0 + 1 / rows;
  const wx = rx * w, wy = ry * w, wz = rz * w, hx = ux * h, hy = uy * h, hz = uz * h;
  let o = out.add(QUAD_FLOATS);
  const d = out.data;
  for (let i = 0; i < 6; i++, o += 9) {
    // Corners (-1,-1), (1,-1), (1,1), (-1,-1), (1,1), (-1,1).
    const sx = i === 1 || i === 2 || i === 4 ? 1 : -1, sy = i === 2 || i === 4 || i === 5 ? 1 : -1;
    d[o] = px + sx * wx + sy * hx; d[o + 1] = py + sx * wy + sy * hy; d[o + 2] = pz + sx * wz + sy * hz;
    d[o + 3] = sx > 0 ? u1 : u0; d[o + 4] = sy > 0 ? v0 : v1;
    d[o + 5] = c0; d[o + 6] = c1; d[o + 7] = c2; d[o + 8] = c3;
  }
}

/** A ribbon through a layer's particles in the order they were made, as wide as their size, facing the camera. */
function ribbon(out: Quads, parts: Particle[], r: Renderer, eye: Vec3, gameUnits: number) {
  const points: { p: number[]; w: number; c: number[] }[] = [];
  for (const part of [...parts].sort((a, b) => a.serial - b.serial)) {
    const f = part.f, c = shown(f, r) && colour(f, r) ? [...COLOUR] : null;
    const po = r.position * 4, p = [f[po] * gameUnits, f[po + 1] * gameUnits, f[po + 2] * gameUnits];
    const w = (r.size >= 0 ? f[r.size * 4] : 1) * gameUnits;
    if (c && p.every(Number.isFinite) && Number.isFinite(w)) points.push({ p, w, c });
  }
  const n = points.length;
  if (n < 2) return;
  const sides = points.map((pt, i) => {
    const a = points[Math.max(0, i - 1)].p, b = points[Math.min(n - 1, i + 1)].p;
    const side = unit(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [eye[0] - pt.p[0], eye[1] - pt.p[1], eye[2] - pt.p[2]]));
    return [side[0] * pt.w, side[1] * pt.w, side[2] * pt.w];
  });
  const v = (i: number, s: number) => { const { p, c } = points[i], d = sides[i]; out.vertex(p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s, i / (n - 1), s > 0 ? 0 : 1, c[0], c[1], c[2], c[3]); };
  for (let i = 0; i + 1 < n; i++) {
    v(i, 1); v(i, -1); v(i + 1, -1);
    v(i, 1); v(i + 1, -1); v(i + 1, 1);
  }
}
