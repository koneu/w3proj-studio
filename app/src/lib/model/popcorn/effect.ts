// A baked PopcornFX effect as the simulation (sim.ts) needs it: its layers with their particle fields, samplers,
// scripts, events and renderers, read out of the records of a `.pkb` (pkb.ts). See docs/formats/popcornfx.md.

import { list, num, parsePkb, raw, ref, str, type Pkb, type PkbRecord } from "./pkb";
import { decode, type Program } from "./vm";

export interface Curve {
  kind: "curve";
  /** Values per key (1–4). */
  dim: number;
  times: number[];
  /** `dim` per key. */
  values: number[];
  /** Per key the incoming then the outgoing slope (`dim` each), already times the length of the segment on that
   *  side. Null: straight lines between the keys. */
  tangents: number[] | null;
}

/** Shape types (field 15): 0 box, 1 sphere, 2 an ellipsoid (a sphere with a scale), 3 cylinder, 4 capsule, 5 cone, 6 mesh. */
export interface Shape {
  kind: "shape";
  type: number;
  position: number[];
  /** Degrees around x, y, z. */
  euler: number[];
  box: number[];
  radius: number;
  innerRadius: number;
  height: number;
  scale: number[];
}

export type Sampler = Curve | Shape
  | { kind: "turbulence"; strength: number; scale: number }
  | { kind: "events"; times: number[] }
  | { kind: "other" };

export interface Script {
  program: Program;
  /** Name and type name of each external (`self.lifeRatio`/`float`, `__sampler_0`/`samplerCurve1C`, …). */
  externals: { name: string; type: string }[];
  /** Name of each function and the external it belongs to (-1: a free function). */
  functions: { name: string; obj: number }[];
}

/** Billboard modes (BillboardingMode): 0 faces the screen, 1 the camera position, 2 a quad along its axis, 3 and 4 the
 *  same with the size added at both ends, 5 a quad in the plane of its normal. */
export interface Renderer {
  kind: "billboard" | "ribbon" | "other";
  /** Game path of the texture (`War3.w3mod:_HD.w3mod:Textures/…dds`), "" when the game doesn't store it. */
  texture: string;
  /** Transparent.Type: 0 additive, 1 additive without alpha, 2 alpha blend, 3 premultiplied. */
  blend: number;
  mode: number;
  /** Atlas columns and rows (1, 1 without). */
  atlas: [number, number];
  /** Field index of each input, -1 when the renderer doesn't take it. */
  position: number; size: number; size2: number; enabled: number; rotation: number; axis: number; normal: number; color: number; textureId: number;
  /** Material that bends the picture behind it (not drawn). */
  distortion: boolean;
  /** SoftParticles.SoftnessDistance in effect units when SoftParticles is enabled, 0 otherwise. */
  softness: number;
}

export interface Layer {
  /** Particle fields by index. */
  fields: string[];
  fieldIndex: Map<string, number>;
  samplers: Map<string, Sampler>;
  /** Run once for a new particle, and every step for each particle. Null: none. */
  init: Script | null;
  evolve: Script | null;
  /** A script of this layer couldn't be decoded: the layer isn't simulated. */
  broken: boolean;
  /** Payload names of the event that spawns this layer's particles, by index. */
  inputs: string[];
  /** Events this layer raises: the layers they spawn into and their payload names by index. */
  outputs: Map<string, { targets: number[]; payload: string[] }>;
  renderers: Renderer[];
}

export interface PopcornEffect {
  layers: Layer[];
  /** Layers that get a particle when the effect starts. */
  start: number[];
  /** Defaults of the effect's attributes (`Game.Scale`, …), four lanes each. */
  attributes: Map<string, number[]>;
  warnings: string[];
}

/** Where the game stores a texture a renderer names: `_HD.w3mod/Textures/x.tif` is `War3.w3mod:_HD.w3mod:Textures/x.dds`.
 *  Those under `Popcorn/` aren't stored ("" here). */
export function texturePath(name: string): string {
  const m = /^(_(?:HD|DE)\.w3mod)\/(.+)\.[A-Za-z0-9]+$/i.exec(name.replace(/\\/g, "/"));
  return m ? `War3.w3mod:${m[1]}:${m[2]}.dds` : "";
}

function sampler(rec: PkbRecord | null | undefined): Sampler {
  if (!rec) return { kind: "other" };
  const floats = (id: number) => list(rec, id);
  const vec = (id: number, dflt: number[]) => { const x = rec.f[id]; return Array.isArray(x) && x.length === 3 && x.every(Number.isFinite) ? x : dflt; };
  switch (rec.cls) {
    case "CParticleNodeSamplerData_Curve": {
      const dim = Math.min(4, Math.max(1, num(rec, 9, 1)));
      const times = floats(16), values = floats(17), tangents = floats(18);
      const n = times.length;
      if (rec.partial || !n || values.length !== n * dim || ![...times, ...values].every(Number.isFinite)) return { kind: "other" };
      for (let i = 1; i < n; i++) if (times[i] < times[i - 1]) return { kind: "other" };
      const smooth = tangents.length === 2 * n * dim && tangents.every(Number.isFinite) && num(rec, 14, 0) === 0;
      return { kind: "curve", dim, times, values, tangents: smooth ? tangents : null };
    }
    case "CParticleNodeSamplerData_Shape": {
      const f = (id: number, dflt: number) => { const x = num(rec, id, dflt); return Number.isFinite(x) ? x : dflt; };
      return { kind: "shape", type: num(rec, 15, 0), position: vec(13, [0, 0, 0]), euler: vec(14, [0, 0, 0]), box: vec(16, [1, 1, 1]),
        radius: f(17, 1), innerRadius: f(18, 0), height: f(20, 0), scale: vec(22, [1, 1, 1]) };
    }
    case "CParticleNodeSamplerData_Turbulence": {
      const strength = num(rec, 11, 1), scale = num(rec, 12, 1);
      return { kind: "turbulence", strength: Number.isFinite(strength) ? strength : 1, scale: Number.isFinite(scale) && scale > 0 ? scale : 1 };
    }
    case "CParticleNodeSamplerData_EventStream": {
      const times = floats(10).filter(Number.isFinite);
      return { kind: "events", times: times.length ? times : [0] };
    }
    default: return { kind: "other" };
  }
}

function script(pkb: Pkb, id: number): Script {
  const rec = ref(pkb, id, "CCompilerBlobCache");
  const blob = raw(rec, 2);
  if (!rec || rec.partial || !blob || blob.length < 36) throw new Error("no script");
  const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const constBytes = v.getUint32(8, true), codeBytes = v.getUint32(12, true);
  if (constBytes % 32 || 36 + constBytes + codeBytes > blob.length) throw new Error("script sizes");
  const program = decode(blob.subarray(36 + constBytes, 36 + constBytes + codeBytes), blob.subarray(36, 36 + constBytes));
  const externals = list(rec, 3).map((e) => { const x = ref(pkb, e, "CCompilerBlobCacheExternal"); return { name: str(pkb, x, 0), type: str(pkb, x, 1) }; });
  const functions = list(rec, 4).map((e) => {
    const x = ref(pkb, e, "CCompilerBlobCacheFunctionDef");
    const obj = x && typeof x.f[1] === "number" && x.f[1] < externals.length ? x.f[1] : -1;
    return { name: str(pkb, x, 0), obj };
  });
  if (program.externals > externals.length || program.functions > functions.length) throw new Error("script names an external it doesn't have");
  return { program, externals, functions };
}

function renderer(pkb: Pkb, rec: PkbRecord, fieldCount: number): Renderer {
  const props = new Map<string, PkbRecord>();
  for (const id of list(rec, 2)) { const p = ref(pkb, id, "CLayerCompileCacheRendererProperty"); if (p) props.set(str(pkb, p, 0), p); }
  const ints = (name: string): number[] | null => {
    const b = raw(props.get(name), 2);
    if (!b || b.length < 16) return null;
    const v = new DataView(b.buffer, b.byteOffset, 16);
    return [v.getInt32(0, true), v.getInt32(4, true), v.getInt32(8, true), v.getInt32(12, true)];
  };
  const on = (name: string) => ints(name)?.[0] === -1;
  const float0 = (name: string): number | null => {
    const b = raw(props.get(name), 2);
    return b && b.length >= 4 ? new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true) : null;
  };
  const softDist = float0("SoftParticles.SoftnessDistance");
  const out: Renderer = {
    kind: on("GeometryBillboard") ? "billboard" : on("GeometryRibbon") ? "ribbon" : "other",
    texture: texturePath(str(pkb, props.get("Diffuse.DiffuseMap"), 3)),
    blend: ints("Transparent.Type")?.[0] ?? 0,
    mode: ints("BillboardingMode")?.[0] ?? 0,
    atlas: [1, 1],
    position: -1, size: -1, size2: -1, enabled: -1, rotation: -1, axis: -1, normal: -1, color: -1, textureId: -1,
    distortion: /distortion/i.test(str(pkb, rec, 3)),
    softness: on("SoftParticles") ? (softDist !== null && Number.isFinite(softDist) ? Math.max(0, softDist) : 1) : 0,
  };
  if (props.has("EnableRendering") && !on("EnableRendering")) out.kind = "other";
  const sub = on("Atlas") ? ints("Atlas.SubDiv") : null;
  if (sub && sub[0] >= 1 && sub[0] <= 64 && sub[1] >= 1 && sub[1] <= 64) out.atlas = [sub[0], sub[1]];
  for (const id of list(rec, 1)) {
    const input = ref(pkb, id, "CLayerCompileCacheRendererParticleInput");
    if (!input) continue;
    const field = num(input, 1, 0), which = num(input, 0, 0), name = str(pkb, input, 2);
    if (field >= fieldCount) continue;
    if (which >= 100) {
      if (name === "Color") out.color = field;
      else if (name === "TextureID") out.textureId = field;
      continue;
    }
    switch (which) {
      case 0: out.position = field; break;
      case 1: out.size = field; break;
      case 2: out.enabled = field; break;
      case 4: out.axis = field; break;
      case 5: out.normal = field; break;
      case 6: out.rotation = field; break;
      case 7: out.size2 = field; break;
    }
  }
  return out;
}

/** Most layers an effect may have (the game's largest has 120). */
const MAX_LAYERS = 4096, MAX_FIELDS = 2048;

export function buildEffect(pkb: Pkb): PopcornEffect {
  const warnings: string[] = [];
  const attributes = new Map<string, number[]>();
  for (const rec of pkb.records) {
    if (rec?.cls !== "CParticleAttributeDeclaration") continue;
    const name = str(pkb, rec, 0), b = raw(rec, 13), type = num(rec, 1, 31);
    if (!name) continue;
    // A float's default is 1 when the declaration couldn't be read that far: most are multipliers.
    let value = [1, 1, 1, 1];
    if (!rec.partial || b) {
      value = [0, 0, 0, 0];
      if (b && b.length >= 16) {
        const v = new DataView(b.buffer, b.byteOffset, 16);
        for (let k = 0; k < 4; k++) { const x = type >= 31 ? v.getFloat32(k * 4, true) : v.getInt32(k * 4, true); value[k] = Number.isFinite(x) ? x : 0; }
      }
    }
    attributes.set(name, value);
  }

  const graph = pkb.records.find((r) => r?.cls === "CLayerGraphCompileCache") ?? null;
  const layerSlots = list(graph, 2).slice(0, MAX_LAYERS).map((id) => ref(pkb, id, "CLayerGraphCompileCache_LayerSlot"));
  const eventSlots = list(graph, 3).map((id) => ref(pkb, id, "CLayerGraphCompileCache_EventSlot"));
  const inRange = (t: number) => t < layerSlots.length;
  const payloadNames = (event: PkbRecord | null) => list(event, 2).map((id) => str(pkb, ref(pkb, id, "CLayerCompileCacheEventPayload"), 0));

  const layers: Layer[] = layerSlots.map((slot, index) => {
    const rec = ref(pkb, num(slot, 0), "CLayerCompileCache");
    const layer: Layer = { fields: [], fieldIndex: new Map(), samplers: new Map(), init: null, evolve: null, broken: false, inputs: [], outputs: new Map(), renderers: [] };
    if (!rec || rec.partial) { layer.broken = true; warnings.push(`layer ${index}: not read`); return layer; }
    // The game's layers have up to about 100 fields: one that claims thousands is damage (each particle holds them all).
    if (list(rec, 2).length > MAX_FIELDS) { layer.broken = true; warnings.push(`layer ${index}: ${list(rec, 2).length} fields`); return layer; }
    layer.fields = list(rec, 2).map((id) => str(pkb, ref(pkb, id, "CLayerCompileCacheField"), 0));
    layer.fields.forEach((name, i) => { if (!layer.fieldIndex.has(name)) layer.fieldIndex.set(name, i); });
    for (const id of list(rec, 7)) {
      const s = ref(pkb, id, "CLayerCompileCacheSampler");
      if (s) layer.samplers.set(str(pkb, s, 0), sampler(pkb.records[num(s, 1) - 1]));
    }
    try {
      const inits = list(rec, 10);
      if (inits.length) layer.init = script(pkb, inits[0]);
      if (typeof rec.f[9] === "number") layer.evolve = script(pkb, rec.f[9]);
    } catch (e) {
      layer.broken = true;
      warnings.push(`layer ${index}: ${e instanceof Error ? e.message : String(e)}`);
    }
    layer.inputs = payloadNames(ref(pkb, num(rec, 12), "CLayerCompileCacheEvent"));
    for (const id of list(rec, 5)) {
      const event = ref(pkb, id, "CLayerCompileCacheEvent");
      const name = str(pkb, event, 0);
      if (!event || !name) continue;
      // The graph's event slot of that name whose source is this layer (a source left out is layer 0).
      const targets = eventSlots.filter((s) => s && str(pkb, s, 0) === name && num(s, 1, 0) === index).flatMap((s) => list(s, 2)).filter(inRange);
      layer.outputs.set(name, { targets, payload: payloadNames(event) });
    }
    for (const id of list(rec, 8)) {
      const r = ref(pkb, id, "CLayerCompileCacheRenderer");
      if (r) layer.renderers.push(renderer(pkb, r, layer.fields.length));
    }
    return layer;
  });
  // The slot without a source layer is the effect's start.
  const start = eventSlots.filter((s) => s && num(s, 1, 0) === -1).flatMap((s) => list(s, 2)).filter(inRange);
  return { layers, start, attributes, warnings };
}

export function parseEffect(bytes: Uint8Array): PopcornEffect {
  return buildEffect(parsePkb(bytes));
}

/** The game paths of the pictures an effect's drawn renderers use. */
export function effectTextures(effect: PopcornEffect): string[] {
  const out = new Set<string>();
  for (const l of effect.layers) if (!l.broken) for (const r of l.renderers) if (r.kind !== "other" && !r.distortion && r.texture) out.add(r.texture);
  return [...out];
}

/** Whether an effect has something this viewer draws: a billboard or ribbon with a picture the game stores, in a
 *  layer whose scripts were read. */
export function drawable(effect: PopcornEffect): boolean {
  return effect.start.length > 0 && effect.layers.some((l) => !l.broken && l.renderers.some((r) => r.kind !== "other" && !r.distortion && r.position >= 0));
}
