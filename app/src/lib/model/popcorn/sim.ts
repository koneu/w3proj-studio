// One running PopcornFX effect: its layers' particles, spawned by events and moved by the effect's own scripts
// (vm.ts), and the quads its renderers draw. See docs/formats/popcornfx.md for what was worked out and what is a
// stand-in (turbulence, shape collisions, spatial layers, meshes). `scene.intersect` asks the scene (scene.ts).
//
// The effect lives in PopcornFX's units: 1 is 100 of the game's (an aura's ring has a size of 0.55, gravity is
// (0, 0, -10)). Positions go into the simulation divided by UNIT and come out multiplied by it.

import type { Mat4, Vec3 } from "../renderer";
import type { Curve, Layer, PopcornEffect, Renderer, Sampler, Script, Shape } from "./effect";
import { intersectScene, NO_HIT, type PopcornScene } from "./scene";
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

interface PayloadElement { prev: number[]; cur: number[]; code: number }
interface Payload { count: number; first: number; elements: (PayloadElement | undefined)[] }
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
interface FnLink { fn: Fn; obj: ExtLink | null; point: boolean; inverse: boolean; identity: boolean }

interface Linked { script: Script; ext: ExtLink[]; fns: FnLink[] }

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
 *  (ParticleRenderer's layout); `filter`: its blend modes (0 blend, 1 additive). */
export interface SpriteBatch { texture: string; filter: number; quads: number[] }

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
    const base: FnLink = { fn: "zero", obj: o, point: false, inverse: false, identity: false };
    const x = /^xform_(l2w|w2l|w2w)_([fd])_masked$/.exec(name);
    if (x) return { ...base, fn: "xform", point: x[2] === "f", inverse: x[1] === "w2l", identity: x[1] === "w2w" };
    if (type === "SpatialLayerType") return { ...base, fn: name === "closestF3" ? "infinite" : "zero" };
    if (name.startsWith("extractPayloadElement")) return { ...base, fn: "extractPayloadElement" };
    if (name === "generate" || name === "duration" || (FN as readonly string[]).includes(name)) return { ...base, fn: name as Fn };
    if (name === "intersect" || name === "project") return { ...base, fn: "noHit" };
    if (name === "contains") return { ...base, fn: "one" };
    return base;
  });
  return { script, ext, fns };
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
  private eye: number[] = [0, 0, 0];
  // What the script being run works on.
  private state!: LayerState;
  private part!: Particle;
  private linked!: Linked;
  private work = 0;
  private payloads: Payload[] = [];
  private elements: PayloadElement[] = [];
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

  /** Advances `dt` seconds. `emitter`: the emitter's matrix to the world (game units); `eye`: the camera. */
  step(dt: number, emitter: Mat4, eye?: Vec3) {
    if (!(dt >= 0) || !Number.isFinite(dt)) return;
    this.dt = dt;
    this.time += dt;
    this.age += dt;
    const sx = Math.hypot(emitter[0], emitter[1], emitter[2]) || 1, sy = Math.hypot(emitter[4], emitter[5], emitter[6]) || 1, sz = Math.hypot(emitter[8], emitter[9], emitter[10]) || 1;
    this.at = [emitter[12] / UNIT, emitter[13] / UNIT, emitter[14] / UNIT];
    this.turn = [emitter[0] / sx, emitter[1] / sx, emitter[2] / sx, emitter[4] / sy, emitter[5] / sy, emitter[6] / sy, emitter[8] / sz, emitter[9] / sz, emitter[10] / sz];
    this.scale = sx;
    if (eye) this.eye = [eye[0] / UNIT, eye[1] / UNIT, eye[2] / UNIT];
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
    this.payloads.length = 0; this.elements.length = 0;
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
    for (let i = 0; i < count; i++) {
      if (state.parts.length >= this.limit) return;
      // How far through the step this one comes: the last of them at its end.
      const t = (i + 1) / count;
      const p: Particle = { f: new Float64Array(def.fields.length * 4), origin: s.parent?.origin ?? null, payload: [], dead: false, serial: state.serial++ };
      const sent = (name: string): number[] | null => {
        const k = s.names.indexOf(name), e = k >= 0 ? s.elements[k] : undefined;
        if (!e) return null;
        if (e.code >> 8 === 3) return [s.first + i];
        return e.cur.map((c, j) => { const a = e.prev[j] ?? c; return a + (c - a) * t; });
      };
      p.payload = def.inputs.map((name) => sent(name) ?? (
        name === "EmittedCount" ? [s.first + i]
          : name === "LifeRatio" ? [s.parent && this.lifeOf(s.parent) || 0]
            : name === "Size" ? [1] : name === "Color" ? [1, 1, 1, 1] : null));
      const position = sent("Position"), orientation = sent("Orientation");
      if (position && position.length >= 3) {
        const r = orientation && orientation.length >= 4 ? quatToMat(orientation[0], orientation[1], orientation[2], orientation[3]) : p.origin?.r ?? [...this.turn];
        p.origin = { p: position.slice(0, 3), r };
      }
      state.parts.push(p);
      if (state.init && !this.exec(state, state.init, p)) return;
      this.evolve(state, p, dt * (1 - t));
    }
  }

  private parentLife = new WeakMap<Particle, number>();
  private lifeOf(p: Particle): number { return this.parentLife.get(p) ?? 0; }

  // ---------------------------------------------------------------- Host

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

  call(fn: number, obj: number, R: Float64Array, d: number, n: number, args: number[], argN: number[]): void {
    const F = this.linked.fns[fn], rnd = this.random;
    // The call names the external it works on (one `sample` serves every curve of a script).
    const L = obj >= 0 && this.linked.ext[obj] !== F.obj ? { ...F, obj: this.linked.ext[obj] } : F;
    const set = (v: number[]) => { if (d >= 0) for (let k = 0; k < n; k++) R[d + k] = v[k] ?? 0; };
    const vec = (i: number, len = argN[i] ?? 0): number[] => { const o = args[i], out: number[] = []; for (let k = 0; k < len; k++) out.push(o >= 0 ? R[o + k] : 0); return out; };
    const arg = (i: number) => (args[i] >= 0 ? R[args[i]] : 0);
    const origin = this.part.origin;
    const at = origin ? origin.p : this.at, turn = origin ? origin.r : this.turn;
    switch (L.fn) {
      case "rand": for (let k = 0; k < n; k++) { const a = R[args[0] + (argN[0] > 1 ? k : 0)], b = R[args[1] + (argN[1] > 1 ? k : 0)]; if (d >= 0) R[d + k] = a + (b - a) * rnd(); } break;
      case "vrand": {
        const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - z * z);
        const len = args.length >= 3 ? arg(0) + (arg(1) - arg(0)) * rnd() : 1;
        set([Math.cos(a) * s * len, Math.sin(a) * s * len, z * len]);
        break;
      }
      case "sample": {
        const s = L.obj?.sampler;
        if (s?.kind === "curve") {
          if (d >= 0) { for (let k = s.dim; k < n; k++) R[d + k] = 0; const tmp = [0, 0, 0, 0]; sampleCurve(s, arg(0), tmp); for (let k = 0; k < n; k++) R[d + k] = tmp[k]; }
        } else if (s?.kind === "turbulence") {
          // A stand-in for PopcornFX's turbulence field: a smooth field of the same reach and strength.
          const [x, y, z] = vec(0, 3), q = 1 / s.scale;
          const w = (a: number, b: number, c: number) => Math.sin(a * q * 1.7 + b * q * 2.3 + 1.3) * Math.cos(c * q * 1.9 + a * q * 0.7 + 0.5);
          set([w(x, y, z) * s.strength, w(y, z, x) * s.strength, w(z, x, y) * s.strength]);
        } else set([]);
        break;
      }
      case "samplePosition": { const s = L.obj?.sampler; set(s?.kind === "shape" ? sampleShape(s, rnd) : [0, 0, 0]); break; }
      case "effect.isRunning": set([this.running ? 1 : 0]); break;
      case "effect.age": set([this.age]); break;
      case "effect.position": set(this.at); break;
      case "effect.axisSide": set(this.turn.slice(0, 3)); break;
      case "effect.axisForward": set(this.turn.slice(3, 6)); break;
      case "effect.axisUp": set(this.turn.slice(6, 9)); break;
      case "self.kill": if (arg(0) !== 0) this.part.dead = true; break;
      case "hsv2rgb": { const v = vec(0, 4); set([...hsv2rgb(v[0], v[1], v[2]), v[3]]); break; }
      case "rgb2hsv": { const v = vec(0, 4); set([...rgb2hsv(v[0], v[1], v[2]), v[3]]); break; }
      case "generate": {
        if (L.obj) {
          // An event stream: (carry, previous age, age, …): the events whose time lies in [previous age, age).
          const s = L.obj.sampler, prev = arg(1), now = arg(2);
          const times = s?.kind === "events" ? s.times : [0];
          const count = times.filter((t) => t >= prev && t < now).length;
          set([R[args[0]], R[args[0] + 1] + count, count]);
          break;
        }
        // (carry, amount, per, …): `amount / per` more particles are due; the carry keeps the fraction (a float in
        // an int lane) and how many were made.
        const per = arg(2);
        let due = bitsToFloat(R[args[0]]) + (per > 0 ? arg(1) / per : arg(1));
        if (!Number.isFinite(due) || due < 0) due = 0;
        const count = Math.min(MAX_PER_EVENT, Math.floor(due));
        due = Math.min(1, due - Math.floor(due));
        set([floatToBits(due), R[args[0] + 1] + count, count]);
        break;
      }
      case "duration": { const s = L.obj?.sampler; set([s?.kind === "events" ? Math.max(...s.times) : 0]); break; }
      // (condition, moment, ctx): one particle when the condition holds. The moment is where in the step it happens
      // (1 its end; a collision passes how far through its move the particle hit), not a count.
      case "trigger": set([0, 0, arg(0) !== 0 ? 1 : 0]); break;
      case "initPayload": {
        const g = vec(1, 3);
        this.payloads.push({ count: g[2], first: g[1] - g[2], elements: [] });
        set([this.payloads.length]);
        break;
      }
      case "buildPayloadElement": this.elements.push({ prev: vec(1), cur: vec(2), code: arg(3) }); set([this.elements.length]); break;
      case "appendPayload": {
        const p = this.payloads[arg(0) - 1], e = this.elements[arg(2) - 1], index = arg(1);
        if (p && e && index >= 0 && index < 64) p.elements[index] = e;
        set([arg(0)]);
        break;
      }
      case "kick": {
        const p = this.payloads[arg(0) - 1], out = L.obj ? this.state.def.outputs.get(L.obj.name) : undefined;
        if (!p || !out || !(p.count > 0)) break;
        if (this.state.life >= 0) this.parentLife.set(this.part, this.part.f[this.state.life * 4]);
        for (const t of out.targets) {
          const target = this.layers[t];
          if (target && target.queue.length < 4096) target.queue.push({ count: p.count, first: p.first, names: out.payload, elements: p.elements, parent: this.part });
        }
        break;
      }
      case "extractPayloadElement": set(this.part.payload[arg(0)] ?? []); break;
      case "xform": {
        const v = vec(0, 3), mask = arg(1);
        if (L.identity) { set(v); break; }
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
        set([x, y, z]);
        break;
      }
      case "scene.orientation_f_norm": {
        // The turn that takes "forward" (y) to the direction, by the shortest way.
        const [x, y, z] = vec(0, 3), l = Math.hypot(x, y, z);
        if (!(l > 1e-12)) { set([0, 0, 0, 1]); break; }
        const dx = x / l, dy = y / l, dz = z / l;
        if (dy < -0.999999) { set([0, 0, 1, 0]); break; }
        const q = [dz, 0, -dx, 1 + dy], ql = Math.hypot(...q);
        set(q.map((c) => c / ql));
        break;
      }
      case "orientation_axisSide": set(quatRotate(vec(0, 4), [1, 0, 0])); break;
      case "orientation_axisForward": set(quatRotate(vec(0, 4), [0, 1, 0])); break;
      case "orientation_axisUp": set(quatRotate(vec(0, 4), [0, 0, 1])); break;
      case "rotate": set(quatRotate(vec(1, 4), vec(0, 3))); break;
      case "radians.rotate": {
        const axis = vec(1, 3), l = Math.hypot(...axis) || 1, h = arg(2) / 2, s = Math.sin(h) / l;
        set(quatRotate([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)], vec(0, 3)));
        break;
      }
      case "orientation_mult": {
        const [ax, ay, az, aw] = vec(0, 4), [bx, by, bz, bw] = vec(1, 4);
        set([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]);
        break;
      }
      case "view.position": set(this.eye); break;
      case "view.distance": { const v = vec(0, 3); set([Math.hypot(v[0] - this.eye[0], v[1] - this.eye[1], v[2] - this.eye[2])]); break; }
      case "scene.intersect": {
        // (start, direction, length, …) of the particle's move, in the world: (normal, distance) of the first hit.
        const scene = this.scene;
        if (!scene) { set([...NO_HIT]); break; }
        const [x, y, z] = vec(0, 3), hit = intersectScene(scene, [x * UNIT, y * UNIT, z * UNIT], vec(1, 3), arg(2) * UNIT);
        set([hit[0], hit[1], hit[2], hit[3] / UNIT]);
        break;
      }
      case "noHit": set([...NO_HIT]); break;
      case "infinite": set([Infinity, Infinity, Infinity, Infinity]); break;
      case "one": set([1, 1, 1, 1]); break;
      default: set([]);
    }
  }

  // ---------------------------------------------------------------- drawing

  /** The quads of the particles now, in game units, by picture and blend mode. `eye`: the camera (quads face it). */
  quads(eye: Vec3): SpriteBatch[] {
    const batches = new Map<string, SpriteBatch>();
    for (const state of this.layers) {
      if (!state.parts.length) continue;
      for (const r of state.def.renderers) {
        if (r.kind === "other" || r.distortion || r.position < 0) continue;
        const filter = r.blend === 2 || r.blend === 3 ? 0 : 1;
        const key = `${r.texture}|${filter}`;
        let b = batches.get(key);
        if (!b) batches.set(key, (b = { texture: r.texture, filter, quads: [] }));
        if (r.kind === "ribbon") ribbon(b.quads, state.parts, r, eye);
        else for (const p of state.parts) billboard(b.quads, p.f, r, eye);
      }
    }
    return [...batches.values()].filter((b) => b.quads.length);
  }
}

const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: number[]): number[] => { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0]; };

/** Colour of a particle for a renderer: its field (HDR, kept below 8), white without one. "Additive without alpha"
 *  draws at full strength. */
function colour(f: Float64Array, r: Renderer): number[] | null {
  const o = r.color * 4;
  const c = r.color >= 0 ? [f[o], f[o + 1], f[o + 2], f[o + 3]] : [1, 1, 1, 1];
  if (r.blend === 1) c[3] = 1;
  for (let k = 0; k < 4; k++) c[k] = Number.isFinite(c[k]) ? Math.min(8, Math.max(0, c[k])) : 0;
  c[3] = Math.min(1, c[3]);
  return c[3] > 0 && c[0] + c[1] + c[2] > 0 ? c : null;
}

function shown(f: Float64Array, r: Renderer): boolean {
  return r.enabled < 0 || f[r.enabled * 4] !== 0;
}

function billboard(out: number[], f: Float64Array, r: Renderer, eye: Vec3) {
  if (!shown(f, r)) return;
  const c = colour(f, r);
  if (!c) return;
  const po = r.position * 4;
  const pos = [f[po] * UNIT, f[po + 1] * UNIT, f[po + 2] * UNIT];
  let w = r.size >= 0 ? f[r.size * 4] : 1, h = w;
  if (r.size2 >= 0) { w = f[r.size2 * 4]; h = f[r.size2 * 4 + 1]; }
  w *= UNIT; h *= UNIT;
  if (!pos.every(Number.isFinite) || !Number.isFinite(w) || !Number.isFinite(h) || (w === 0 && h === 0)) return;
  const toEye = unit([eye[0] - pos[0], eye[1] - pos[1], eye[2] - pos[2]]);
  let right: number[], up: number[];
  const axis = r.axis >= 0 ? [f[r.axis * 4], f[r.axis * 4 + 1], f[r.axis * 4 + 2]] : [0, 0, 1];
  if (r.mode === 5) {
    // In the plane of its normal, "up" along its axis.
    const normal = unit(r.normal >= 0 ? [f[r.normal * 4], f[r.normal * 4 + 1], f[r.normal * 4 + 2]] : [0, 0, 1]);
    right = unit(cross(normal, axis));
    if (!right[0] && !right[1] && !right[2]) right = unit(cross(normal, [1, 0, 0]));
    up = cross(right, normal);
  } else if (r.mode >= 2 && r.mode <= 4) {
    // Along its axis, turned toward the camera; its length is the axis's (plus the size at both ends for 3 and 4).
    const len = Math.hypot(axis[0], axis[1], axis[2]) * UNIT;
    up = unit(axis);
    right = unit(cross(up, toEye));
    h = len / 2 + (r.mode === 2 ? 0 : h);
    if (!(h > 0)) return;
  } else {
    right = unit(cross([0, 0, 1], toEye));
    if (!right[0] && !right[1] && !right[2]) right = [1, 0, 0];
    up = unit(cross(toEye, right));
  }
  // Turned in its plane (degrees), except those along an axis.
  const angle = r.rotation >= 0 && (r.mode < 2 || r.mode === 5) ? (f[r.rotation * 4] * Math.PI) / 180 : 0;
  if (angle && Number.isFinite(angle)) {
    const cs = Math.cos(angle), sn = Math.sin(angle);
    [right, up] = [right.map((x, k) => x * cs + up[k] * sn), up.map((x, k) => x * cs - right[k] * sn)];
  }
  const [cols, rows] = r.atlas;
  let cell = r.textureId >= 0 ? Math.floor(f[r.textureId * 4]) : 0;
  cell = Number.isFinite(cell) ? ((cell % (cols * rows)) + cols * rows) % (cols * rows) : 0;
  const u0 = (cell % cols) / cols, v0 = Math.floor(cell / cols) / rows, u1 = u0 + 1 / cols, v1 = v0 + 1 / rows;
  const corner = (sx: number, sy: number, u: number, v: number) => out.push(
    pos[0] + right[0] * w * sx + up[0] * h * sy, pos[1] + right[1] * w * sx + up[1] * h * sy, pos[2] + right[2] * w * sx + up[2] * h * sy,
    u, v, c[0], c[1], c[2], c[3]);
  corner(-1, -1, u0, v1); corner(1, -1, u1, v1); corner(1, 1, u1, v0);
  corner(-1, -1, u0, v1); corner(1, 1, u1, v0); corner(-1, 1, u0, v0);
}

/** A ribbon through a layer's particles in the order they were made, as wide as their size, facing the camera. */
function ribbon(out: number[], parts: Particle[], r: Renderer, eye: Vec3) {
  const points: { p: number[]; w: number; c: number[] }[] = [];
  for (const part of [...parts].sort((a, b) => a.serial - b.serial)) {
    const f = part.f, c = shown(f, r) ? colour(f, r) : null;
    const po = r.position * 4, p = [f[po] * UNIT, f[po + 1] * UNIT, f[po + 2] * UNIT];
    const w = (r.size >= 0 ? f[r.size * 4] : 1) * UNIT;
    if (c && p.every(Number.isFinite) && Number.isFinite(w)) points.push({ p, w, c });
  }
  const n = points.length;
  if (n < 2) return;
  const sides = points.map((pt, i) => {
    const a = points[Math.max(0, i - 1)].p, b = points[Math.min(n - 1, i + 1)].p;
    const side = unit(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [eye[0] - pt.p[0], eye[1] - pt.p[1], eye[2] - pt.p[2]]));
    return [side[0] * pt.w, side[1] * pt.w, side[2] * pt.w];
  });
  const v = (i: number, s: number) => { const { p, c } = points[i], d = sides[i]; out.push(p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s, i / (n - 1), s > 0 ? 0 : 1, c[0], c[1], c[2], c[3]); };
  for (let i = 0; i + 1 < n; i++) {
    v(i, 1); v(i, -1); v(i + 1, -1);
    v(i, 1); v(i + 1, -1); v(i + 1, 1);
  }
}
