// For tests only: an assembler for PopcornFX scripts (vm.ts) and a writer for the `.pkb` container (pkb.ts), with a
// small made-up effect built from them. Nothing here comes from a game file.

import { OP, TYPE, lanes, swizzleCode } from "./vm";

export type Operand = { index: number; kind: number; type: number };
/** A stream register, a constant of the pool, and "no operand". */
export const reg = (index: number, type: number = TYPE.float): Operand => ({ index, kind: 3, type });
export const con = (index: number, type: number = TYPE.float): Operand => ({ index, kind: 0, type });
export const none: Operand = { index: 0xffff, kind: 0xff, type: 0xff };

/** Writes instructions and their constant pool. */
export class Asm {
  private code: number[] = [];
  private pool: number[][] = [];

  private operand(o: Operand) { this.code.push(o.index & 255, o.index >> 8, o.kind, o.type); }
  private u16(v: number) { this.code.push(v & 255, (v >> 8) & 255); }

  /** A constant: its lanes fill the slot's 32 bytes over and over. Ints and bools are stored as such. */
  constant(type: number, ...value: number[]): Operand {
    const n = lanes(type), slot = new Uint8Array(32), v = new DataView(slot.buffer);
    for (let i = 0; i < 8; i++) {
      const x = value[i % n] ?? 0;
      if (type >= TYPE.float) v.setFloat32(i * 4, x, true);
      else if (type >= TYPE.int) v.setInt32(i * 4, x, true);
      else v.setUint32(i * 4, x ? 0xffffffff : 0, true);
    }
    this.pool.push([...slot]);
    return con(this.pool.length - 1, type);
  }

  load(dst: Operand, ext: number) { this.code.push(OP.load); this.operand(dst); this.u16(ext); return dst; }
  store(src: Operand, ext: number) { this.code.push(OP.store); this.operand(src); this.u16(ext); }
  binary(sub: number, dst: Operand, a: Operand, b: Operand = none) { this.code.push(OP.binary, sub); this.operand(dst); this.operand(a); this.operand(b); return dst; }
  unary(sub: number, dst: Operand, a: Operand) { this.code.push(OP.unary, sub); this.operand(dst); this.operand(a); return dst; }
  binary2(sub: number, dst: Operand, a: Operand, b: Operand) { this.code.push(OP.binary2, sub); this.operand(dst); this.operand(a); this.operand(b); return dst; }
  lerp(dst: Operand, a: Operand, b: Operand, t: Operand) { this.code.push(OP.ternary, 0); this.operand(dst); this.operand(a); this.operand(b); this.operand(t); return dst; }
  select(dst: Operand, otherwise: Operand, then: Operand, condition: Operand) { this.code.push(OP.select); this.operand(dst); this.operand(otherwise); this.operand(then); this.operand(condition); return dst; }
  /** `pick`: per lane the source lane, -1 for 0, -2 for 1. */
  swizzle(dst: Operand, a: Operand, pick: number[]) {
    const code = swizzleCode(pick);
    this.code.push(OP.swizzle, code & 255, 0, code >> 8);
    this.operand(dst); this.operand(a);
    return dst;
  }
  build(dst: Operand, ...parts: Operand[]) { this.code.push(OP.build, parts.length - 1); this.operand(dst); for (const p of parts) this.operand(p); return dst; }
  cast(op: number, dst: Operand, a: Operand) { this.code.push(op); this.operand(dst); this.operand(a); return dst; }
  call(fn: number, obj: number, dst: Operand, ...args: Operand[]) {
    this.code.push(OP.call, dst === none ? 0 : 2);
    this.u16(obj < 0 ? 0xffff : obj); this.u16(fn);
    this.code.push(args.length);
    this.operand(dst);
    for (const a of args) { this.code.push(8); this.operand(a); }
    return dst;
  }
  /** Raw bytes, for what the assembler has no word for. */
  raw(...bytes: number[]) { this.code.push(...bytes); }

  get bytes(): Uint8Array { return new Uint8Array(this.code); }
  get constants(): Uint8Array { return new Uint8Array(this.pool.flat()); }

  /** The script as a CCompilerBlobCache's field 2: nine u32 of header, the constants, the code (padded to 4). */
  get blob(): Uint8Array {
    const code = this.bytes, pool = this.constants, padded = Math.ceil(code.length / 4) * 4;
    const out = new Uint8Array(36 + pool.length + padded), v = new DataView(out.buffer);
    v.setUint32(8, pool.length, true);
    v.setUint32(12, code.length, true);
    out.set(pool, 36);
    out.set(code, 36 + pool.length);
    return out;
  }
}

type Field = [id: number, type: "u" | "i" | "f" | "b" | "a" | "af" | "f3" | "x" | "r", value: number | number[] | Uint8Array];

/** Writes a `.pkb`: records of classes with numbered fields, strings at the end. */
export class PkbWriter {
  private strings: string[] = [];
  private records: number[][] = [];

  str(s: string): number {
    let i = this.strings.indexOf(s);
    if (i < 0) { this.strings.push(s); i = this.strings.length - 1; }
    return i;
  }

  /** Adds a record; returns its reference (index plus one). */
  rec(cls: string, fields: Field[]): number {
    const b: number[] = [];
    const u16 = (v: number) => b.push(v & 255, (v >> 8) & 255);
    const u32 = (v: number) => b.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
    const f32 = (v: number) => b.push(...new Uint8Array(new Float32Array([v]).buffer));
    b.push(0x20);
    u32(this.str(cls));
    u16(fields.length);
    for (const [id, type, value] of fields) {
      u16(id);
      if (type === "u" || type === "i") u32(value as number);
      else if (type === "f") f32(value as number);
      else if (type === "b") b.push(value as number);
      else if (type === "f3") for (const x of value as number[]) f32(x);
      else if (type === "x") b.push(...(value as Uint8Array));
      else if (type === "r") { const raw = value as Uint8Array; u32(raw.length / 4); b.push(...raw); }
      else { const list = value as number[]; u32(list.length); for (const x of list) (type === "a" ? u32 : f32)(x); }
    }
    this.records.push(b);
    return this.records.length;
  }

  get bytes(): Uint8Array {
    // Class names come first in the string table.
    const classes = 1;
    const head = 0x20 + 4 * (2 * classes - 1);
    const body = this.records.flatMap((r) => [r.length & 255, (r.length >> 8) & 255, (r.length >> 16) & 255, r.length >>> 24, ...r]);
    const table: number[] = [];
    for (const s of this.strings) table.push(s.length, ...[...s].map((c) => c.charCodeAt(0)));
    const out = new Uint8Array(head + body.length + 4 + table.length), v = new DataView(out.buffer);
    v.setUint32(0, 0xca000b11, true);
    out.set([2, 5, 1, 1], 4);
    v.setUint32(0x10, classes, true);
    v.setUint32(0x14, head + body.length, true);
    out.set(body, head);
    v.setUint32(head + body.length, this.strings.length, true);
    out.set(table, head + body.length + 4);
    return out;
  }
}

/** A script record with its externals (name, type name) and functions (name, the external it belongs to or -1). */
export function scriptRecord(w: PkbWriter, asm: Asm, externals: [string, string][], functions: [string, number][] = []): number {
  const ext = externals.map(([name, type]) => w.rec("CCompilerBlobCacheExternal", [[0, "u", w.str(name)], [1, "u", w.str(type)]]));
  const fns = functions.map(([name, obj]) => w.rec("CCompilerBlobCacheFunctionDef", obj >= 0 ? [[0, "u", w.str(name)], [1, "u", obj]] : [[0, "u", w.str(name)]]));
  return w.rec("CCompilerBlobCache", [[2, "r", asm.blob], [3, "a", ext], [4, "a", fns]]);
}

/** What miniEffect's numbers are: the spark layer makes `rate` particles a second that live `life` seconds, start at
 *  `offset` from the emitter, grow to `size` and have `colour`. */
export const MINI = { rate: 10, life: 0.5, offset: [0, 0, 1], size: 2, colour: [1, 0.5, 0.25, 1], texture: "_HD.w3mod/Textures/FX/Made/Up.tif" };

/** A whole made-up effect: a root layer that fires `Signal` once, an emitter layer that lives while the effect runs
 *  and spawns `MINI.rate` sparks a second, and the sparks with a billboard renderer. `sizeByScale`: the sparks' size
 *  is also multiplied by the `Game.Scale` attribute, as a script that scales itself would. */
export function miniEffect({ sizeByScale = false } = {}): Uint8Array {
  const w = new PkbWriter();
  w.str("CParticleEffect");
  const field = (name: string) => w.rec("CLayerCompileCacheField", [[0, "u", w.str(name)]]);
  const event = (name: string) => w.rec("CLayerCompileCacheEvent", [[0, "u", w.str(name)]]);

  // Root: one event at the start, then it ends.
  const root = new Asm();
  {
    const yes = root.constant(TYPE.bool, 1), one = root.constant(TYPE.float, 1), zero = root.constant(TYPE.int, 0);
    const gen = root.call(0, -1, reg(0, TYPE.int3), yes, one, reg(9, TYPE.ptr));
    const payload = root.call(1, 1, reg(1, TYPE.int), zero, gen, reg(9, TYPE.ptr));
    root.call(2, 1, none, payload, reg(9, TYPE.ptr), reg(9, TYPE.ptr));
    root.store(one, 0);
  }
  const rootScript = scriptRecord(w, root, [["self.lifeRatio", "float"], ["Signal", "particleEvent"]], [["trigger", -1], ["initPayload", 1], ["kick", 1]]);
  const rootLayer = w.rec("CLayerCompileCache", [[2, "a", [field("self.lifeRatio"), field("self.invLife")]], [5, "a", [event("Signal")]], [9, "u", rootScript]]);

  // Emitter: `rate` sparks a second while the effect runs.
  const init = new Asm();
  init.store(init.constant(TYPE.int2, 0, 0), 0);
  const emitterInit = scriptRecord(w, init, [["Carry", "int2"]]);
  const em = new Asm();
  {
    const running = em.call(0, -1, reg(0, TYPE.bool), reg(9, TYPE.ptr));
    em.call(1, -1, none, em.binary(11, reg(1, TYPE.bool), running), reg(9, TYPE.ptr));
    const amount = em.binary(2, reg(3), em.load(reg(2), 1), em.constant(TYPE.float, MINI.rate));
    const gen = em.call(2, -1, reg(5, TYPE.int3), em.load(reg(4, TYPE.int2), 0), amount, em.constant(TYPE.float, 1), em.constant(TYPE.float, 0), em.constant(TYPE.float, 1), reg(9, TYPE.ptr));
    em.store(em.swizzle(reg(6, TYPE.int2), gen, [0, 1]), 0);
    const payload = em.call(3, 2, reg(7, TYPE.int), em.constant(TYPE.int, 0), gen, reg(9, TYPE.ptr));
    em.call(4, 2, none, payload, reg(9, TYPE.ptr), reg(9, TYPE.ptr));
  }
  const emitterScript = scriptRecord(w, em, [["Carry", "int2"], ["scene.dt", "float"], ["__e_Child", "particleEvent"]],
    [["effect.isRunning", -1], ["self.kill", -1], ["generate", -1], ["initPayload", 2], ["kick", 2]]);
  const emitterLayer = w.rec("CLayerCompileCache", [[2, "a", [field("self.lifeRatio"), field("self.invLife"), field("Carry")]], [5, "a", [event("__e_Child")]], [9, "u", emitterScript], [10, "a", [emitterInit]]]);

  // Sparks.
  const born = new Asm();
  born.store(born.constant(TYPE.float, 1 / MINI.life), 0);
  born.store(born.call(0, -1, reg(0, TYPE.float3), born.constant(TYPE.float3, ...MINI.offset), born.constant(TYPE.int, 19), reg(9, TYPE.ptr)), 1);
  const sparkInit = scriptRecord(w, born, [["self.invLife", "float"], ["Position", "float3"]], [["xform_l2w_f_masked", -1]]);
  const live = new Asm();
  const grown = live.binary(2, reg(1), live.load(reg(0), 0), live.constant(TYPE.float, MINI.size));
  live.store(sizeByScale ? live.binary(2, reg(3), grown, live.load(reg(2), 3)) : grown, 1);
  live.store(live.constant(TYPE.float4, ...MINI.colour), 2);
  const sparkScript = scriptRecord(w, live, [["self.lifeRatio", "float"], ["Size", "float"], ["Color", "float4"], ...(sizeByScale ? [["__a_Game.Scale", "float"] as [string, string]] : [])]);
  const input = (which: number, fieldIndex: number, name?: string) => w.rec("CLayerCompileCacheRendererParticleInput",
    name ? [[0, "u", which], [1, "u", fieldIndex], [2, "u", w.str(name)]] : [[0, "u", which], [1, "u", fieldIndex]]);
  const on = new Uint8Array(16).fill(255);
  const renderer = w.rec("CLayerCompileCacheRenderer", [
    [1, "a", [input(0, 2), input(1, 3), input(100, 4, "Color")]],
    [2, "a", [
      w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("GeometryBillboard")], [2, "x", on]]),
      w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("Diffuse.DiffuseMap")], [1, "u", 12], [3, "u", w.str(MINI.texture)]]),
    ]],
  ]);
  const sparkLayer = w.rec("CLayerCompileCache", [
    [2, "a", [field("self.lifeRatio"), field("self.invLife"), field("Position"), field("Size"), field("Color")]],
    [8, "a", [renderer]], [9, "u", sparkScript], [10, "a", [sparkInit]]]);

  const slot = (layer: number) => w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", layer]]);
  const eventSlot = (name: string | null, source: number, targets: number[]) => w.rec("CLayerGraphCompileCache_EventSlot",
    name === null ? [[1, "i", source], [2, "a", targets]] : [[0, "u", w.str(name)], [1, "i", source], [2, "a", targets]]);
  w.rec("CLayerGraphCompileCache", [
    [2, "a", [slot(rootLayer), slot(emitterLayer), slot(sparkLayer)]],
    [3, "a", [eventSlot(null, 0xffffffff, [0]), eventSlot("Signal", 0, [1]), eventSlot("__e_Child", 1, [2])]],
  ]);
  return w.bytes;
}
