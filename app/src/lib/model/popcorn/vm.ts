// The bytecode of a baked PopcornFX effect (a `.pkb`'s CCompilerBlobCache), decoded and run.
//
// Worked out from the game's 2,233 files alone (docs/formats/popcornfx.md): no PopcornFX code or
// documentation of the baked format was used. A script is straight-line code over registers (no
// jumps): load a particle field or scene value, compute, call a named function of the runtime,
// store. Every operand is four bytes: u16 index, u8 kind (constant, or one of three register
// files), u8 type.
//
// Here every operand becomes an offset into one Float64Array (four lanes per slot: x, y, z, w),
// the constants behind the registers, so an instruction is a loop over its lanes.

/** Operand kinds. */
const KIND_CONST = 0, KIND_UNIFORM = 1, KIND_SCALAR = 2, KIND_STREAM = 3, KIND_CONST_FLAGGED = 0x10, KIND_NONE = 0xff;

/** Operand types (the field type enum of the file plus one). */
export const TYPE = { ptr: 0, bool: 2, bool2: 3, bool3: 4, bool4: 5, int: 0x1a, int2: 0x1b, int3: 0x1c, int4: 0x1d, float: 0x20, float2: 0x21, float3: 0x22, float4: 0x23, quat: 0x25 } as const;

/** How many lanes a value of an operand type has (0: not a type this reader knows). */
export function lanes(type: number): number {
  switch (type) {
    case TYPE.ptr: case TYPE.bool: case TYPE.int: case TYPE.float: return 1;
    case TYPE.bool2: case TYPE.int2: case TYPE.float2: return 2;
    case TYPE.bool3: case TYPE.int3: case TYPE.float3: return 3;
    case TYPE.bool4: case TYPE.int4: case TYPE.float4: case TYPE.quat: return 4;
    default: return 0;
  }
}
const isInt = (type: number) => type >= TYPE.int && type <= TYPE.int4;
const isBool = (type: number) => type >= TYPE.bool && type <= TYPE.bool4;

export const OP = { quatCast: 0x4a, intToFloat: 0x4b, build: 0x4c, swizzle: 0x4d, binary: 0x4e, unary: 0x4f, binary2: 0x50, ternary: 0x51, select: 0x52, call: 0x53, load: 0x43, store: 0x44 } as const;

/** Sub-operations of OP.binary. */
export const BIN = { add: 0, sub: 1, mul: 2, div: 3, mod: 4, neg: 5, and: 8, or: 9, not: 11, lt: 12, le: 13, gt: 14, ge: 15, eq: 16, ne: 17 } as const;
/** Sub-operations of OP.unary. 22 and 23 both act as a fractional part where the game's scripts use them (a looped
 *  cursor); `sin` (3 uses in the game) and `expNeg` (9 uses) are guesses. */
export const UN = { sqrt: 0, rsqrt: 1, sincos: 7, exp: 13, rcp: 17, abs: 18, sign: 19, fract: 22, fract2: 23, saturate: 24, sin: 36, expNeg: 44, all: 49, isFinite: 51 } as const;
/** Sub-operations of OP.binary2. */
export const BIN2 = { pow: 25, min: 27, max: 28, dot: 29, cross: 30 } as const;

/** One decoded instruction. Offsets (`d`, `a`, `b`, `c`, `args`) are into the register array; -1: none. */
export interface Instr {
  op: number;
  sub: number;
  /** Destination offset and its lanes. */
  d: number; n: number;
  /** Whether the destination is an integer (division truncates). */
  int: boolean;
  a: number; an: number;
  b: number; bn: number;
  c: number; cn: number;
  /** load/store: the external's index. call: the function's. */
  ref: number;
  /** call: the external the function belongs to (-1: none). */
  obj: number;
  /** call: argument offsets; build: source offsets. */
  args: number[];
  argN: number[];
  /** swizzle: per destination lane the source lane, or -1 for 0 and -2 for 1. */
  pick: number[];
}

export interface Program {
  instrs: Instr[];
  /** Registers and constants: four lanes per slot. Constants are filled in; the rest is scratch. */
  regs: Float64Array;
  /** How many externals and functions the instructions name (the caller checks its lists against these). */
  externals: number;
  functions: number;
  /** How often `run` has run it, and (once that is often) its compiled form (`compile`); null: it can't be compiled. */
  runs?: number;
  compiled?: Compiled | null;
  /** The field offsets the compiled form has written in (field, offset), and the host last checked to match them. */
  layout?: [number, number][];
  layoutOk?: unknown;
  /** The compiled form's argument lists. */
  K?: number[][];
}

/** A script as a JavaScript function over its registers; `K` is the instructions' argument lists. */
export type Compiled = (R: Float64Array, h: Host, K: number[][], F: Float64Array | undefined) => void;

/** What a script reaches outside itself. */
export interface Host {
  /** Writes the external `ext` (`n` lanes) at `R[off…]`. */
  load(ext: number, R: Float64Array, off: number, n: number): void;
  store(ext: number, R: Float64Array, off: number, n: number): void;
  /** Calls function `fn` (of external `obj`, -1: a free function); the result goes to `R[d…]` (d = -1: none). */
  call(fn: number, obj: number, R: Float64Array, d: number, n: number, args: number[], argN: number[]): void;
  /** Optional, for compiled scripts: where in `f` the external `ext` lives (-1: not a plain lane array: `load` and
   *  `store` take it), and the array now (the particle's fields). */
  fieldBase?(ext: number): number;
  readonly f?: Float64Array;
}

/** Most register slots and instructions one script may have (the game's largest: about 13,000 and 6,000). */
const MAX_SLOTS = 1 << 17, MAX_INSTRS = 1 << 16;

/** The swizzle of a 12-bit code: the components as a number in bijective base 6 less one (x, y, z, w, 0, 1 are the
 *  digits 1–6, first component lowest). Returns per lane the source lane, -1 for 0 and -2 for 1. */
export function swizzle(code: number): number[] {
  const out: number[] = [];
  let v = code + 1;
  while (v > 0 && out.length < 5) {
    let d = v % 6;
    if (d === 0) d = 6;
    out.push(d <= 4 ? d - 1 : d === 5 ? -1 : -2);
    v = (v - d) / 6;
  }
  return out;
}

/** The code of a swizzle (see swizzle). */
export function swizzleCode(pick: number[]): number {
  let v = 0;
  for (let i = pick.length - 1; i >= 0; i--) v = v * 6 + (pick[i] >= 0 ? pick[i] + 1 : pick[i] === -1 ? 5 : 6);
  return v - 1;
}

/** Decodes a script. `header`: the blob's nine u32 (constant bytes at [2], code bytes at [3], register counts of the
 *  three files at [6], [7], [8]); `constants`: the pool (32 bytes a slot); `code`: the instructions. Throws on
 *  anything it doesn't know: a script is run whole or not at all. */
export function decode(code: Uint8Array, constants: Uint8Array): Program {
  const view = new DataView(code.buffer, code.byteOffset, code.byteLength);
  const pool = new DataView(constants.buffer, constants.byteOffset, constants.byteLength);
  const poolSlots = Math.floor(constants.byteLength / 32);
  // Slots: registers by (kind, index), constants by (index, type).
  const slots = new Map<number, number>();
  const constInit: { slot: number; index: number; type: number }[] = [];
  let p = 0, externals = 0, functions = 0;
  const need = (n: number) => { if (p + n > code.length) throw new Error(`popcorn script: cut off at ${p}`); };
  const u8 = () => { need(1); return code[p++]; };
  const u16 = () => { need(2); const v = view.getUint16(p, true); p += 2; return v; };
  const slotOf = (key: number) => {
    let s = slots.get(key);
    if (s === undefined) {
      if (slots.size >= MAX_SLOTS) throw new Error("popcorn script: too many registers");
      slots.set(key, (s = slots.size));
    }
    return s;
  };
  /** Reads an operand: [offset, lanes, type]; offset -1 for "none". */
  const operand = (): [number, number, number] => {
    const index = u16(), kind = u8(), type = u8();
    if (kind === KIND_NONE) return [-1, 0, type];
    const n = lanes(type);
    if (!n) throw new Error(`popcorn script: operand type ${type} at ${p - 4}`);
    if (kind === KIND_CONST || kind === KIND_CONST_FLAGGED) {
      if (index >= poolSlots) throw new Error(`popcorn script: constant ${index} of ${poolSlots}`);
      const key = 0x40000000 + index * 256 + type;
      const fresh = !slots.has(key);
      const slot = slotOf(key);
      if (fresh) constInit.push({ slot, index, type });
      return [slot * 4, n, type];
    }
    if (kind !== KIND_UNIFORM && kind !== KIND_SCALAR && kind !== KIND_STREAM) throw new Error(`popcorn script: operand kind ${kind} at ${p - 4}`);
    return [slotOf(kind * 0x1000000 + index) * 4, n, type];
  };
  const instrs: Instr[] = [];
  while (p < code.length) {
    if (instrs.length >= MAX_INSTRS) throw new Error("popcorn script: too many instructions");
    const at = p, op = u8();
    const ins: Instr = { op, sub: 0, d: -1, n: 0, int: false, a: -1, an: 0, b: -1, bn: 0, c: -1, cn: 0, ref: -1, obj: -1, args: [], argN: [], pick: [] };
    const dst = () => { const [o, n, t] = operand(); ins.d = o; ins.n = n; ins.int = isInt(t); return t; };
    const srcA = () => { [ins.a, ins.an] = operand(); };
    const srcB = () => { [ins.b, ins.bn] = operand(); };
    const srcC = () => { [ins.c, ins.cn] = operand(); };
    switch (op) {
      case OP.load: dst(); ins.ref = u16(); externals = Math.max(externals, ins.ref + 1); break;
      case OP.store: srcA(); ins.ref = u16(); externals = Math.max(externals, ins.ref + 1); break;
      case OP.quatCast: case OP.intToFloat: dst(); srcA(); break;
      case OP.build: {
        const count = u8() + 1;
        dst();
        let total = 0;
        for (let i = 0; i < count; i++) { const [o, n] = operand(); ins.args.push(o); ins.argN.push(n); total += n; }
        if (total !== ins.n || ins.args.includes(-1)) throw new Error(`popcorn script: vector of ${total} lanes for ${ins.n} at ${at}`);
        break;
      }
      case OP.swizzle: {
        const lo = u8(); u8(); const hi = u8();
        const t = dst(); srcA();
        void t;
        ins.pick = swizzle(lo | (hi & 15) << 8);
        if (ins.pick.length !== ins.n || ins.pick.some((k) => k >= ins.an)) throw new Error(`popcorn script: swizzle at ${at}`);
        break;
      }
      case OP.binary: ins.sub = u8(); { const t = dst(); srcA(); srcB(); if (isBool(t) && ins.sub < BIN.and) throw new Error(`popcorn script: arithmetic into a bool at ${at}`); } break;
      case OP.unary: ins.sub = u8(); dst(); srcA(); break;
      case OP.binary2: ins.sub = u8(); dst(); srcA(); srcB(); break;
      case OP.ternary: ins.sub = u8(); dst(); srcA(); srcB(); srcC(); break;
      case OP.select: dst(); srcA(); srcB(); srcC(); break;
      case OP.call: {
        u8(); // flags: 2 when the call has a result
        const obj = u16(), fn = u16(), count = u8();
        ins.obj = obj === 0xffff ? -1 : obj;
        ins.ref = fn;
        functions = Math.max(functions, fn + 1);
        if (ins.obj >= 0) externals = Math.max(externals, ins.obj + 1);
        dst();
        for (let i = 0; i < count; i++) { u8(); const [o, n] = operand(); ins.args.push(o); ins.argN.push(n); }
        break;
      }
      default: throw new Error(`popcorn script: unknown opcode 0x${op.toString(16)} at ${at}`);
    }
    const known = op === OP.binary ? BIN : op === OP.unary ? UN : op === OP.binary2 ? BIN2 : op === OP.ternary ? { lerp: 0 } : null;
    if (known && !Object.values(known).includes(ins.sub)) throw new Error(`popcorn script: operation 0x${op.toString(16)}.${ins.sub} at ${at}`);
    // Operands an instruction can't do without.
    const needs = op === OP.call ? [] : op === OP.store ? [ins.a] : op === OP.load || op === OP.build ? [ins.d]
      : op === OP.binary && (ins.sub === BIN.neg || ins.sub === BIN.not) ? [ins.d, ins.a]
        : op === OP.binary || op === OP.binary2 ? [ins.d, ins.a, ins.b] : op === OP.ternary || op === OP.select ? [ins.d, ins.a, ins.b, ins.c] : [ins.d, ins.a];
    if (needs.includes(-1)) throw new Error(`popcorn script: missing operand at ${at}`);
    instrs.push(ins);
  }
  const regs = new Float64Array(slots.size * 4);
  for (const c of constInit) {
    const n = lanes(c.type), base = c.index * 32;
    for (let k = 0; k < n; k++) {
      // A constant fills its 32 bytes with its lanes over and over (a float3 as x y z x y z x y).
      const o = base + k * 4;
      regs[c.slot * 4 + k] = isInt(c.type) ? pool.getInt32(o, true) : isBool(c.type) ? (pool.getUint32(o, true) ? 1 : 0) : pool.getFloat32(o, true);
    }
  }
  return { instrs, regs, externals, functions };
}

const f32 = new Float32Array(1), i32 = new Int32Array(f32.buffer);
/** The float whose bits are the int `v`, and back: the scripts keep a spawner's fraction in an int lane. */
export const bitsToFloat = (v: number) => { i32[0] = v; return f32[0]; };
export const floatToBits = (v: number) => { f32[0] = v; return i32[0]; };

/** Runs after which a script is compiled: the game's effects run each of their scripts for every particle of every
 *  frame, which is where an interpreter's dispatch costs most; one that runs a few times stays interpreted. */
export const COMPILE_AFTER = 64;

/** Runs a script once (for one particle): interpreted, and compiled once it has run often. */
export function run(prog: Program, host: Host): void {
  let fn = prog.compiled;
  if (fn === undefined) {
    prog.runs = (prog.runs ?? 0) + 1;
    if (prog.runs > COMPILE_AFTER) { fn = prog.compiled = compile(prog, host); prog.layoutOk = host; }
  }
  // The compiled form has the first host's field offsets written in: another host (a layer with another field layout)
  // uses it only if it puts every field read there at the same offset, checked once per host.
  if (fn && prog.layoutOk !== host) {
    if ((prog.layout ?? []).every(([ref, o]) => (host.fieldBase?.(ref) ?? -1) === o)) prog.layoutOk = host;
    else fn = null;
  }
  if (fn) fn(prog.regs, host, prog.K!, host.f);
  else interpret(prog, host);
}

/** The script as a JavaScript function that does what `interpret` does, one statement a lane: no dispatch, offsets
 *  written in. Everything in the source is a number taken from the decoded script (an offset, a lane count, an
 *  operation), never text from the file. Null when it can't be made (a runtime without `new Function`). */
export function compile(prog: Program, host?: Host): Compiled | null {
  try {
    const out: string[] = [];
    const K: number[][] = [];
    const layout: [number, number][] = [];
    const baseOf = (ref: number) => { const o = host?.fieldBase?.(ref) ?? -1; layout.push([ref, o]); return o; };
    for (const I of prog.instrs) {
      const { d, n, a, b, c } = I;
      const R = (o: number, k: number) => `R[${o + k}]`;
      // Lane k of an operand with `lanes` lanes, read broadcast when it has one.
      const rd = (o: number, lanes: number, k: number) => R(o, lanes === 1 ? 0 : k);
      switch (I.op) {
        // An operation the compiler doesn't know: no compiled form at all (the interpreter runs the script).
        default: return null;
        case OP.load: {
          const o = baseOf(I.ref);
          if (o >= 0) for (let k = 0; k < n; k++) out.push(`${R(d, k)}=F[${o + k}];`);
          else out.push(`h.load(${I.ref},R,${d},${n});`);
          break;
        }
        case OP.store: {
          const o = baseOf(I.ref);
          if (o >= 0) for (let k = 0; k < I.an; k++) out.push(`F[${o + k}]=${R(a, k)};`);
          else out.push(`h.store(${I.ref},R,${a},${I.an});`);
          break;
        }
        case OP.call:
          K.push(I.args, I.argN);
          out.push(`h.call(${I.ref},${I.obj},R,${d},${n},K[${K.length - 2}],K[${K.length - 1}]);`);
          break;
        case OP.quatCast: case OP.intToFloat:
          for (let k = 0; k < n; k++) out.push(`${R(d, k)}=${R(a, k < I.an ? k : 0)};`);
          break;
        case OP.build: {
          let k = 0;
          for (let i = 0; i < I.args.length; i++) for (let j = 0; j < I.argN[i]; j++) out.push(`${R(d, k++)}=${R(I.args[i], j)};`);
          break;
        }
        case OP.swizzle: {
          out.push(`{const x=R[${a}],y=R[${a + 1}],z=R[${a + 2}],w=R[${a + 3}];`);
          for (let k = 0; k < n; k++) {
            const s = I.pick[k];
            out.push(`${R(d, k)}=${s === 0 ? "x" : s === 1 ? "y" : s === 2 ? "z" : s === 3 ? "w" : s === -1 ? "0" : "1"};`);
          }
          out.push("}");
          break;
        }
        case OP.binary: {
          for (let k = 0; k < n; k++) {
            const x = rd(a, I.an, k), y = b < 0 ? "0" : rd(b, I.bn, k), dst = R(d, k);
            switch (I.sub) {
              case BIN.add: out.push(`${dst}=${x}+${y};`); break;
              case BIN.sub: out.push(`${dst}=${x}-${y};`); break;
              case BIN.mul: out.push(`${dst}=${x}*${y};`); break;
              case BIN.div: out.push(I.int ? `{const y=${y};${dst}=y===0?0:Math.trunc(${x}/y);}` : `${dst}=${x}/${y};`); break;
              case BIN.mod: out.push(`{const y=${y};${dst}=y===0?0:${x}%y;}`); break;
              case BIN.neg: out.push(`${dst}=-${x};`); break;
              case BIN.and: out.push(`${dst}=${x}!==0&&${y}!==0?1:0;`); break;
              case BIN.or: out.push(`${dst}=${x}!==0||${y}!==0?1:0;`); break;
              case BIN.not: out.push(`${dst}=${x}!==0?0:1;`); break;
              case BIN.lt: out.push(`${dst}=${x}<${y}?1:0;`); break;
              case BIN.le: out.push(`${dst}=${x}<=${y}?1:0;`); break;
              case BIN.gt: out.push(`${dst}=${x}>${y}?1:0;`); break;
              case BIN.ge: out.push(`${dst}=${x}>=${y}?1:0;`); break;
              case BIN.eq: out.push(`${dst}=${x}===${y}?1:0;`); break;
              case BIN.ne: out.push(`${dst}=${x}!==${y}?1:0;`); break;
              default: out.push(`throw new Error("popcorn script: binary operation ${I.sub | 0}");`);
            }
          }
          break;
        }
        case OP.unary: {
          if (I.sub === UN.sincos) { out.push(`{const x=R[${a}];R[${d}]=Math.sin(x);R[${d + 1}]=Math.cos(x);}`); break; }
          if (I.sub === UN.all) {
            out.push(`R[${d}]=${Array.from({ length: I.an }, (_, k) => `R[${a + k}]!==0`).join("&&") || "true"}?1:0;`);
            break;
          }
          for (let k = 0; k < n; k++) {
            const x = R(a, k), dst = R(d, k);
            switch (I.sub) {
              case UN.sqrt: out.push(`${dst}=Math.sqrt(${x});`); break;
              case UN.rsqrt: out.push(`${dst}=1/Math.sqrt(${x});`); break;
              case UN.exp: out.push(`${dst}=Math.exp(${x});`); break;
              case UN.rcp: out.push(`${dst}=1/${x};`); break;
              case UN.abs: out.push(`${dst}=Math.abs(${x});`); break;
              case UN.sign: out.push(`{const x=${x};${dst}=x>0?1:x<0?-1:0;}`); break;
              case UN.fract: case UN.fract2: out.push(`{const x=${x};${dst}=x-Math.floor(x);}`); break;
              case UN.saturate: out.push(`{const x=${x};${dst}=x<0?0:x>1?1:x;}`); break;
              case UN.sin: out.push(`${dst}=Math.sin(${x});`); break;
              case UN.expNeg: out.push(`${dst}=Math.exp(-${x});`); break;
              case UN.isFinite: out.push(`${dst}=Number.isFinite(${x})?1:0;`); break;
              default: out.push(`throw new Error("popcorn script: unary operation ${I.sub | 0}");`);
            }
          }
          break;
        }
        case OP.binary2: {
          if (I.sub === BIN2.dot) { out.push(`R[${d}]=0${Array.from({ length: I.an }, (_, k) => `+R[${a + k}]*R[${b + k}]`).join("")};`); break; }
          if (I.sub === BIN2.cross) {
            out.push(`{const x=R[${a + 1}]*R[${b + 2}]-R[${a + 2}]*R[${b + 1}],y=R[${a + 2}]*R[${b}]-R[${a}]*R[${b + 2}],z=R[${a}]*R[${b + 1}]-R[${a + 1}]*R[${b}];R[${d}]=x;R[${d + 1}]=y;R[${d + 2}]=z;}`);
            break;
          }
          for (let k = 0; k < n; k++) {
            const x = R(a, k), y = R(b, I.bn === 1 ? 0 : k), dst = R(d, k);
            switch (I.sub) {
              case BIN2.pow: out.push(`${dst}=Math.pow(${x},${y});`); break;
              case BIN2.min: out.push(`{const x=${x},y=${y};${dst}=x<y?x:y;}`); break;
              case BIN2.max: out.push(`{const x=${x},y=${y};${dst}=x>y?x:y;}`); break;
              default: out.push(`throw new Error("popcorn script: binary operation 2.${I.sub | 0}");`);
            }
          }
          break;
        }
        case OP.ternary: {
          if (I.sub !== 0) { out.push(`throw new Error("popcorn script: ternary operation ${I.sub | 0}");`); break; }
          for (let k = 0; k < n; k++) out.push(`{const x=${R(a, k)};${R(d, k)}=x+(${R(b, k)}-x)*${rd(c, I.cn, k)};}`);
          break;
        }
        case OP.select:
          for (let k = 0; k < n; k++) out.push(`${R(d, k)}=${rd(c, I.cn, k)}!==0?${rd(b, I.bn, k)}:${rd(a, I.an, k)};`);
          break;
      }
    }
    const fn = new Function("R", "h", "K", "F", out.join("\n")) as Compiled;
    prog.K = K;
    prog.layout = layout;
    return fn;
  } catch {
    return null;
  }
}

/** Runs a script once, instruction by instruction (see `run`). */
export function interpret(prog: Program, host: Host): void {
  const R = prog.regs;
  for (const I of prog.instrs) {
    const { d, n, a, b, c } = I;
    switch (I.op) {
      case OP.load: host.load(I.ref, R, d, n); break;
      case OP.store: host.store(I.ref, R, a, I.an); break;
      case OP.call: host.call(I.ref, I.obj, R, d, n, I.args, I.argN); break;
      case OP.quatCast: case OP.intToFloat: for (let k = 0; k < n; k++) R[d + k] = R[a + (k < I.an ? k : 0)]; break;
      case OP.build: {
        let k = 0;
        for (let i = 0; i < I.args.length; i++) for (let j = 0; j < I.argN[i]; j++) R[d + k++] = R[I.args[i] + j];
        break;
      }
      case OP.swizzle: {
        // The source may be the destination's own slot: read first.
        const x = R[a], y = R[a + 1], z = R[a + 2], w = R[a + 3];
        for (let k = 0; k < n; k++) {
          const s = I.pick[k];
          R[d + k] = s === 0 ? x : s === 1 ? y : s === 2 ? z : s === 3 ? w : s === -1 ? 0 : 1;
        }
        break;
      }
      case OP.binary: {
        const bs = I.bn === 1 ? 0 : 1, as = I.an === 1 ? 0 : 1;
        // One loop per operation (the operation is the same in every lane).
        switch (I.sub) {
          case BIN.add: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] + (b < 0 ? 0 : R[b + k * bs]); break;
          case BIN.sub: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] - (b < 0 ? 0 : R[b + k * bs]); break;
          case BIN.mul: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] * (b < 0 ? 0 : R[b + k * bs]); break;
          case BIN.div:
            if (I.int) for (let k = 0; k < n; k++) { const y = b < 0 ? 0 : R[b + k * bs]; R[d + k] = y === 0 ? 0 : Math.trunc(R[a + k * as] / y); }
            else for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] / (b < 0 ? 0 : R[b + k * bs]);
            break;
          case BIN.mod: for (let k = 0; k < n; k++) { const y = b < 0 ? 0 : R[b + k * bs]; R[d + k] = y === 0 ? 0 : R[a + k * as] % y; } break;
          case BIN.neg: for (let k = 0; k < n; k++) R[d + k] = -R[a + k * as]; break;
          case BIN.and: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] !== 0 && (b < 0 ? 0 : R[b + k * bs]) !== 0 ? 1 : 0; break;
          case BIN.or: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] !== 0 || (b < 0 ? 0 : R[b + k * bs]) !== 0 ? 1 : 0; break;
          case BIN.not: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] !== 0 ? 0 : 1; break;
          case BIN.lt: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] < (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          case BIN.le: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] <= (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          case BIN.gt: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] > (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          case BIN.ge: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] >= (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          case BIN.eq: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] === (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          case BIN.ne: for (let k = 0; k < n; k++) R[d + k] = R[a + k * as] !== (b < 0 ? 0 : R[b + k * bs]) ? 1 : 0; break;
          default: throw new Error(`popcorn script: binary operation ${I.sub}`);
        }
        break;
      }
      case OP.unary: {
        if (I.sub === UN.sincos) { const x = R[a]; R[d] = Math.sin(x); R[d + 1] = Math.cos(x); break; }
        if (I.sub === UN.all) { let v = 1; for (let k = 0; k < I.an; k++) if (R[a + k] === 0) v = 0; R[d] = v; break; }
        for (let k = 0; k < n; k++) {
          const x = R[a + k];
          let v: number;
          switch (I.sub) {
            case UN.sqrt: v = Math.sqrt(x); break;
            case UN.rsqrt: v = 1 / Math.sqrt(x); break;
            case UN.exp: v = Math.exp(x); break;
            case UN.rcp: v = 1 / x; break;
            case UN.abs: v = Math.abs(x); break;
            case UN.sign: v = x > 0 ? 1 : x < 0 ? -1 : 0; break;
            case UN.fract: case UN.fract2: v = x - Math.floor(x); break;
            case UN.saturate: v = x < 0 ? 0 : x > 1 ? 1 : x; break;
            case UN.sin: v = Math.sin(x); break;
            case UN.expNeg: v = Math.exp(-x); break;
            case UN.isFinite: v = Number.isFinite(x) ? 1 : 0; break;
            default: throw new Error(`popcorn script: unary operation ${I.sub}`);
          }
          R[d + k] = v;
        }
        break;
      }
      case OP.binary2: {
        if (I.sub === BIN2.dot) { let v = 0; for (let k = 0; k < I.an; k++) v += R[a + k] * R[b + k]; R[d] = v; break; }
        if (I.sub === BIN2.cross) {
          const x = R[a + 1] * R[b + 2] - R[a + 2] * R[b + 1], y = R[a + 2] * R[b] - R[a] * R[b + 2], z = R[a] * R[b + 1] - R[a + 1] * R[b];
          R[d] = x; R[d + 1] = y; R[d + 2] = z;
          break;
        }
        const bs = I.bn === 1 ? 0 : 1;
        for (let k = 0; k < n; k++) {
          const x = R[a + k], y = R[b + k * bs];
          switch (I.sub) {
            case BIN2.pow: R[d + k] = Math.pow(x, y); break;
            case BIN2.min: R[d + k] = x < y ? x : y; break;
            case BIN2.max: R[d + k] = x > y ? x : y; break;
            default: throw new Error(`popcorn script: binary operation 2.${I.sub}`);
          }
        }
        break;
      }
      case OP.ternary: {
        // The only one in the game's files: lerp(a, b, t).
        if (I.sub !== 0) throw new Error(`popcorn script: ternary operation ${I.sub}`);
        const cs = I.cn === 1 ? 0 : 1;
        for (let k = 0; k < n; k++) R[d + k] = R[a + k] + (R[b + k] - R[a + k]) * R[c + k * cs];
        break;
      }
      case OP.select: {
        // (a, b, condition): b where the condition holds, else a.
        const cs = I.cn === 1 ? 0 : 1, as = I.an === 1 ? 0 : 1, bs = I.bn === 1 ? 0 : 1;
        for (let k = 0; k < n; k++) R[d + k] = R[c + k * cs] !== 0 ? R[b + k * bs] : R[a + k * as];
        break;
      }
    }
  }
}
