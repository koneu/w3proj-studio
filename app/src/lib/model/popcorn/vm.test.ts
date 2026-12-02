// The PopcornFX script interpreter (vm.ts) on hand-written instruction streams: every operation's meaning, the
// operand and constant layouts, and what a damaged stream does. The meanings themselves were read off the game's
// files (docs/formats/popcornfx.md); popcorn.game.test.ts holds them against real effects.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32 } from "../../testhelpers/testutil";
import { Asm, con, none, reg } from "./testasm";
import { BIN, BIN2, COMPILE_AFTER, OP, TYPE, UN, bitsToFloat, compile, decode, floatToBits, interpret, lanes, run, swizzle, swizzleCode, type Host, type Program } from "./vm";

/** A host whose externals are plain arrays and whose one function sums its arguments' first lanes. */
function host(externals: number[][]) {
  const calls: { fn: number; obj: number; args: number[] }[] = [];
  const h: Host = {
    load(ext, R, off, n) { for (let k = 0; k < n; k++) R[off + k] = externals[ext][k] ?? 0; },
    store(ext, R, off, n) { externals[ext] = Array.from(R.subarray(off, off + n)); },
    call(fn, obj, R, d, n, args) {
      calls.push({ fn, obj, args: args.map((a) => R[a]) });
      if (d >= 0) for (let k = 0; k < n; k++) R[d + k] = args.reduce((s, a) => s + R[a], 0) + k;
    },
  };
  return { h, calls, externals };
}

const exec = (a: Asm, externals: number[][] = []) => {
  const env = host(externals);
  run(decode(a.bytes, a.constants), env.h);
  return env;
};
const near = (got: number[], want: number[], what = "") => {
  assert.equal(got.length, want.length, what);
  got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 1e-6, `${what} lane ${i}: ${g} is not ${want[i]}`));
};

test("load, arithmetic on a constant, store: the four operations and negation", () => {
  for (const [sub, want] of [[BIN.add, 10], [BIN.sub, 6], [BIN.mul, 16], [BIN.div, 4]] as const) {
    const a = new Asm();
    a.store(a.binary(sub, reg(1), a.load(reg(0), 0), a.constant(TYPE.float, 2)), 1);
    assert.deepEqual(exec(a, [[8], []]).externals[1], [want], `operation ${sub}`);
  }
  const a = new Asm();
  a.store(a.binary(BIN.neg, reg(1), a.load(reg(0), 0)), 1);
  assert.deepEqual(exec(a, [[8], []]).externals[1], [-8]);
});

test("vectors work lane by lane; a float3 constant repeats x y z through its slot", () => {
  const a = new Asm();
  const v = a.constant(TYPE.float3, 1, 2, 3);
  assert.deepEqual([...new Float32Array(a.constants.buffer.slice(0, 32))], [1, 2, 3, 1, 2, 3, 1, 2]);
  a.store(a.binary(BIN.mul, reg(1, TYPE.float3), a.load(reg(0, TYPE.float3), 0), v), 1);
  assert.deepEqual(exec(a, [[2, 2, 2], []]).externals[1], [2, 4, 6]);
});

test("integers: division truncates, the remainder; a bool constant is all ones or none", () => {
  const a = new Asm();
  const x = a.load(reg(0, TYPE.int), 0), seven = a.constant(TYPE.int, 7);
  a.store(a.binary(BIN.div, reg(1, TYPE.int), x, seven), 1);
  a.store(a.binary(BIN.mod, reg(2, TYPE.int), x, seven), 2);
  a.store(a.constant(TYPE.bool, 1), 3);
  a.store(a.constant(TYPE.bool, 0), 4);
  const e = exec(a, [[37], [], [], [], []]).externals;
  assert.deepEqual([e[1], e[2], e[3], e[4]], [[5], [2], [1], [0]]);
});

test("comparisons and logic: < <= > >= == != and, or, not", () => {
  const table: [number, number, number, number][] = [
    [BIN.lt, 1, 2, 1], [BIN.lt, 2, 2, 0], [BIN.le, 2, 2, 1], [BIN.le, 3, 2, 0], [BIN.gt, 3, 2, 1], [BIN.gt, 2, 2, 0],
    [BIN.ge, 2, 2, 1], [BIN.ge, 1, 2, 0], [BIN.eq, 2, 2, 1], [BIN.eq, 1, 2, 0], [BIN.ne, 1, 2, 1], [BIN.ne, 2, 2, 0],
  ];
  for (const [sub, x, y, want] of table) {
    const a = new Asm();
    a.store(a.binary(sub, reg(2, TYPE.bool), a.load(reg(0), 0), a.load(reg(1), 1)), 2);
    assert.deepEqual(exec(a, [[x], [y], []]).externals[2], [want], `${x} op${sub} ${y}`);
  }
  for (const [sub, x, y, want] of [[BIN.and, 1, 0, 0], [BIN.and, 1, 1, 1], [BIN.or, 1, 0, 1], [BIN.or, 0, 0, 0]] as const) {
    const a = new Asm();
    a.store(a.binary(sub, reg(2, TYPE.bool), a.load(reg(0, TYPE.bool), 0), a.load(reg(1, TYPE.bool), 1)), 2);
    assert.deepEqual(exec(a, [[x], [y], []]).externals[2], [want]);
  }
  const a = new Asm();
  a.store(a.binary(BIN.not, reg(1, TYPE.bool), a.load(reg(0, TYPE.bool), 0)), 1);
  assert.deepEqual(exec(a, [[0], []]).externals[1], [1]);
  // A vector compare gives a bool per lane; `all` folds them.
  const v = new Asm();
  const cmp = v.binary(BIN.eq, reg(2, TYPE.bool3), v.load(reg(0, TYPE.float3), 0), v.load(reg(1, TYPE.float3), 1));
  v.store(cmp, 2);
  v.store(v.unary(UN.all, reg(3, TYPE.bool), cmp), 3);
  const e = exec(v, [[1, 2, 3], [1, 5, 3], [], []]).externals;
  assert.deepEqual([e[2], e[3]], [[1, 0, 1], [0]]);
});

test("select takes its second value where the condition holds, the first elsewhere", () => {
  for (const [cond, want] of [[1, 20], [0, 10]]) {
    const a = new Asm();
    a.store(a.select(reg(1), a.constant(TYPE.float, 10), a.constant(TYPE.float, 20), a.load(reg(0, TYPE.bool), 0)), 1);
    assert.deepEqual(exec(a, [[cond], []]).externals[1], [want]);
  }
  // One bool for a whole vector, and a bool per lane.
  const a = new Asm();
  const lo = a.constant(TYPE.float3, 1, 2, 3), hi = a.constant(TYPE.float3, 7, 8, 9);
  a.store(a.select(reg(2, TYPE.float3), lo, hi, a.load(reg(0, TYPE.bool), 0)), 2);
  a.store(a.select(reg(3, TYPE.float3), lo, hi, a.load(reg(1, TYPE.bool3), 1)), 3);
  const e = exec(a, [[1], [0, 1, 0], [], []]).externals;
  assert.deepEqual([e[2], e[3]], [[7, 8, 9], [1, 8, 3]]);
});

test("unary operations", () => {
  const cases: [number, number, number][] = [
    [UN.sqrt, 9, 3], [UN.rsqrt, 4, 0.5], [UN.exp, 0, 1], [UN.exp, 1, Math.E], [UN.rcp, 4, 0.25], [UN.abs, -3, 3], [UN.sign, -3, -1], [UN.sign, 0, 0],
    [UN.fract, 2.25, 0.25], [UN.fract2, 7.5, 0.5], [UN.saturate, 1.5, 1], [UN.saturate, -2, 0], [UN.saturate, 0.3, 0.3],
    [UN.isFinite, 1, 1], [UN.isFinite, Infinity, 0],
  ];
  for (const [sub, x, want] of cases) {
    const a = new Asm();
    a.store(a.unary(sub, reg(1, sub === UN.isFinite ? TYPE.bool : TYPE.float), a.load(reg(0), 0)), 1);
    near(exec(a, [[x], []]).externals[1], [want], `unary ${sub}(${x})`);
  }
  const a = new Asm();
  a.store(a.unary(UN.sincos, reg(1, TYPE.float2), a.load(reg(0), 0)), 1);
  near(exec(a, [[Math.PI / 6], []]).externals[1], [0.5, Math.sqrt(3) / 2], "sincos is (sin, cos)");
});

test("min, max, pow, dot, cross and lerp", () => {
  for (const [sub, want] of [[BIN2.min, 2], [BIN2.max, 3], [BIN2.pow, 9]] as const) {
    const a = new Asm();
    a.store(a.binary2(sub, reg(2), a.load(reg(0), 0), a.load(reg(1), 1)), 2);
    near(exec(a, [[3], [2], []]).externals[2], [want]);
  }
  const a = new Asm();
  const x = a.load(reg(0, TYPE.float3), 0), y = a.load(reg(1, TYPE.float3), 1);
  a.store(a.binary2(BIN2.dot, reg(2), x, y), 2);
  a.store(a.binary2(BIN2.cross, reg(3, TYPE.float3), x, y), 3);
  a.store(a.lerp(reg(4, TYPE.float3), x, y, a.constant(TYPE.float3, 0.25, 0.25, 0.25)), 4);
  const e = exec(a, [[1, 0, 0], [0, 2, 0], [], [], []]).externals;
  assert.deepEqual([e[2], e[3], e[4]], [[0], [0, 0, 2], [0.75, 0.5, 0]]);
});

test("swizzles: components as a number in bijective base 6, with the constants 0 and 1", () => {
  // Codes seen in the game's files with what they must mean there.
  assert.deepEqual(swizzle(0), [0]);
  assert.deepEqual(swizzle(3), [3]);
  assert.deepEqual(swizzle(42), [0, 0, 0]);
  assert.deepEqual(swizzle(258), [0, 0, 0, 0]);
  assert.deepEqual(swizzle(12), [0, 1]);
  assert.deepEqual(swizzle(120), [0, 1, 2]);
  assert.deepEqual(swizzle(171), [3, 3, 3]);
  assert.deepEqual(swizzle(473), [-2, -2, -2, 0]);
  assert.deepEqual(swizzle(1338), [0, 0, 0, -2]);
  assert.deepEqual(swizzle(70), [-1, -1, 0]);
  for (let code = 0; code < 1554; code++) assert.equal(swizzleCode(swizzle(code)), code);

  const a = new Asm();
  const v = a.load(reg(0, TYPE.float4), 0);
  a.store(a.swizzle(reg(1, TYPE.float3), v, [2, 1, 0]), 1);
  a.store(a.swizzle(reg(2, TYPE.float4), v, [-2, -1, 3, 3]), 2);
  a.store(a.swizzle(reg(3), v, [3]), 3);
  // Into its own register.
  a.store(a.swizzle(v, v, [3, 2, 1, 0]), 4);
  const e = exec(a, [[5, 6, 7, 8], [], [], [], []]).externals;
  assert.deepEqual([e[1], e[2], e[3], e[4]], [[7, 6, 5], [1, 0, 8, 8], [8], [8, 7, 6, 5]]);
});

test("a vector is built from parts; casts copy", () => {
  const a = new Asm();
  const built = a.build(reg(2, TYPE.float4), a.load(reg(0, TYPE.float3), 0), a.load(reg(1), 1));
  a.store(built, 2);
  a.store(a.cast(OP.quatCast, reg(3, TYPE.quat), built), 3);
  a.store(a.cast(OP.intToFloat, reg(5), a.load(reg(4, TYPE.int), 4)), 5);
  const e = exec(a, [[1, 2, 3], [4], [], [], [9], []]).externals;
  assert.deepEqual([e[2], e[3], e[5]], [[1, 2, 3, 4], [1, 2, 3, 4], [9]]);
});

test("a call hands the host its function, its object and its arguments; no result is no write", () => {
  const a = new Asm();
  a.store(a.call(3, 1, reg(1, TYPE.float2), a.load(reg(0), 0), a.constant(TYPE.float, 2)), 2);
  a.call(0, -1, none, a.constant(TYPE.float, 7));
  const e = exec(a, [[5], [], []]);
  assert.deepEqual(e.calls, [{ fn: 3, obj: 1, args: [5, 2] }, { fn: 0, obj: -1, args: [7] }]);
  assert.deepEqual(e.externals[2], [7, 8]);
});

test("the three register files and constants of one index don't share a slot", () => {
  const a = new Asm();
  a.load({ index: 0, kind: 1, type: TYPE.float }, 0);
  a.load({ index: 0, kind: 2, type: TYPE.float }, 1);
  a.load({ index: 0, kind: 3, type: TYPE.float }, 2);
  const c = a.constant(TYPE.float, 100);
  a.store(a.binary(BIN.add, reg(1), { index: 0, kind: 1, type: TYPE.float }, { index: 0, kind: 2, type: TYPE.float }), 3);
  a.store(a.binary(BIN.add, reg(2), { index: 0, kind: 3, type: TYPE.float }, { ...c, kind: 0x10 }), 4);
  const e = exec(a, [[1], [2], [4], [], []]).externals;
  assert.deepEqual([e[3], e[4]], [[3], [104]]);
});

test("a float kept in an int lane survives the trip", () => {
  for (const x of [0, 1, 0.25, 0.999]) assert.equal(bitsToFloat(floatToBits(x)), Math.fround(x));
  assert.equal(floatToBits(1), 0x3f800000);
});

test("operand types have the lanes of their names", () => {
  assert.deepEqual([TYPE.float, TYPE.float2, TYPE.float3, TYPE.float4, TYPE.quat, TYPE.int, TYPE.int2, TYPE.int3, TYPE.bool, TYPE.bool3, TYPE.ptr, 0x99].map(lanes),
    [1, 2, 3, 4, 4, 1, 2, 3, 1, 3, 1, 0]);
});

test("what it doesn't know is refused whole: an opcode, a sub-operation, a cut, a bad operand, a swizzle of the wrong width", () => {
  const good = new Asm();
  good.store(good.binary(BIN.add, reg(1), good.load(reg(0), 0), good.constant(TYPE.float, 1)), 1);
  const bytes = good.bytes, pool = good.constants;
  assert.equal(decode(bytes, pool).instrs.length, 3);
  // Every cut inside an instruction.
  for (const cut of [1, 5, 8, 12, bytes.length - 1]) assert.throws(() => decode(bytes.subarray(0, cut), pool), /cut off/);
  assert.throws(() => decode(new Uint8Array([0x99]), pool), /unknown opcode 0x99/);
  const sub = bytes.slice(); sub[8] = 77; // the binary's sub-operation
  assert.throws(() => decode(sub, pool), /operation 0x4e\.77/);
  assert.throws(() => decode(bytes, new Uint8Array(0)), /constant 0 of 0/);
  const kind = bytes.slice(); kind[3] = 9; // the load's operand kind
  assert.throws(() => decode(kind, pool), /operand kind 9/);
  const type = bytes.slice(); type[4] = 0x7e;
  assert.throws(() => decode(type, pool), /operand type 126/);
  const w = new Asm();
  w.swizzle(reg(1, TYPE.float3), w.load(reg(0, TYPE.float4), 0), [0, 1]);
  assert.throws(() => decode(w.bytes, w.constants), /swizzle/);
  const lane = new Asm();
  lane.swizzle(reg(1), lane.load(reg(0, TYPE.float2), 0), [3]);
  assert.throws(() => decode(lane.bytes, lane.constants), /swizzle/, "a lane the source doesn't have");
  const b = new Asm();
  b.build(reg(1, TYPE.float4), b.load(reg(0, TYPE.float2), 0), con(0));
  assert.throws(() => decode(b.bytes, new Uint8Array(32)), /vector of 3 lanes for 4/);
  const missing = new Asm();
  missing.binary(BIN.add, reg(1), missing.load(reg(0), 0));
  assert.throws(() => decode(missing.bytes, missing.constants), /missing operand/);
});

test("a damaged script is decoded or refused, and what decodes runs", () => {
  // One of everything, then bytes of it changed.
  const a = new Asm();
  const x = a.load(reg(0, TYPE.float3), 0), k = a.constant(TYPE.float3, 1, 2, 3);
  const sum = a.binary(BIN.add, reg(1, TYPE.float3), x, k);
  const len = a.unary(UN.sqrt, reg(3), a.binary2(BIN2.dot, reg(2), sum, sum));
  const wide = a.swizzle(reg(4, TYPE.float3), len, [0, 0, 0]);
  const pick = a.select(reg(6, TYPE.float3), sum, wide, a.binary(BIN.lt, reg(5, TYPE.bool), len, a.constant(TYPE.float, 4)));
  a.store(a.lerp(reg(7, TYPE.float3), pick, x, wide), 1);
  a.store(a.call(0, 2, reg(9, TYPE.float4), a.build(reg(8, TYPE.float4), pick, len), len), 3);
  const good = a.bytes, pool = a.constants;
  const rnd = mulberry32(7);
  let ran = 0, refused = 0;
  for (let round = 0; round < 4000; round++) {
    const code = good.slice();
    for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) code[Math.floor(rnd() * code.length)] = Math.floor(rnd() * 256);
    let prog;
    try { prog = decode(code, pool); } catch (e) { assert.ok(e instanceof Error && /^popcorn script: /.test(e.message), String(e)); refused++; continue; }
    run(prog, host(Array.from({ length: prog.externals }, () => [1, 2, 3, 4])).h);
    ran++;
  }
  assert.ok(ran > 200 && refused > 200, `${ran} ran, ${refused} refused: the round needs both`);
});

/** The compiled form of a script does what the interpreter does, whatever the script: the same registers (bit for bit,
 *  NaN and -0 included), the same stores and calls in the same order, the same throw. */
function sameBothWays(prog: Program, what: string) {
  const a = { ...prog, regs: prog.regs.slice(), compiled: undefined, runs: 0 }, b = { ...prog, regs: prog.regs.slice(), compiled: undefined, runs: 0 };
  const externals = () => Array.from({ length: prog.externals }, () => [1.5, -2, 0, 4]);
  const ea = host(externals()), eb = host(externals());
  const fn = compile(b);
  assert.ok(fn, `${what}: compiles`);
  let ta = "", tb = "";
  try { interpret(a, ea.h); } catch (e) { ta = String(e); }
  try { fn!(b.regs, eb.h, b.K!, undefined); } catch (e) { tb = String(e); }
  assert.equal(tb, ta, `${what}: throws`);
  assert.deepEqual([...b.regs].map((v) => Object.is(v, -0) ? "-0" : String(v)), [...a.regs].map((v) => Object.is(v, -0) ? "-0" : String(v)), `${what}: registers`);
  assert.deepEqual(eb.externals, ea.externals, `${what}: stores`);
  assert.deepEqual(eb.calls, ea.calls, `${what}: calls`);
}

test("a compiled script does what the interpreter does: every operation, and damaged scripts", () => {
  const a = new Asm();
  const x = a.load(reg(0, TYPE.float3), 0), k = a.constant(TYPE.float3, 1, 2, 3), one = a.constant(TYPE.float, 3);
  const sum = a.binary(BIN.add, reg(1, TYPE.float3), x, k);
  for (const sub of [BIN.sub, BIN.mul, BIN.div, BIN.mod, BIN.lt, BIN.le, BIN.gt, BIN.ge, BIN.eq, BIN.ne, BIN.and, BIN.or]) a.store(a.binary(sub, reg(10 + sub, TYPE.float3), sum, one), 1);
  a.store(a.binary(BIN.neg, reg(30, TYPE.float3), sum), 1);
  a.store(a.binary(BIN.not, reg(31, TYPE.float3), sum), 1);
  a.store(a.binary(BIN.div, reg(32, TYPE.int), a.load(reg(33, TYPE.int), 0), a.constant(TYPE.int, 0)), 1);
  for (const sub of [UN.sqrt, UN.rsqrt, UN.exp, UN.rcp, UN.abs, UN.sign, UN.fract, UN.saturate, UN.sin, UN.expNeg, UN.isFinite]) a.store(a.unary(sub, reg(40 + sub, TYPE.float3), sum), 1);
  a.store(a.unary(UN.sincos, reg(90, TYPE.float2), sum), 1);
  a.store(a.unary(UN.all, reg(91), sum), 1);
  for (const sub of [BIN2.pow, BIN2.min, BIN2.max]) a.store(a.binary2(sub, reg(100 + sub, TYPE.float3), sum, k), 1);
  const dot = a.binary2(BIN2.dot, reg(2), sum, sum);
  a.store(a.binary2(BIN2.cross, reg(3, TYPE.float3), sum, k), 1);
  const len = a.unary(UN.sqrt, reg(4), dot);
  const wide = a.swizzle(reg(5, TYPE.float3), len, [0, 0, -1]);
  const pick = a.select(reg(6, TYPE.float3), sum, wide, a.binary(BIN.lt, reg(7, TYPE.bool), len, a.constant(TYPE.float, 4)));
  a.store(a.lerp(reg(8, TYPE.float3), pick, x, wide), 1);
  a.store(a.call(0, 2, reg(9, TYPE.float4), a.build(reg(10, TYPE.float4), pick, len), len), 3);
  const good = a.bytes, pool = a.constants;
  sameBothWays(decode(good, pool), "the script");
  const rnd = mulberry32(11);
  let same = 0;
  for (let round = 0; round < 2000; round++) {
    const code = good.slice();
    for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) code[Math.floor(rnd() * code.length)] = Math.floor(rnd() * 256);
    let prog;
    try { prog = decode(code, pool); } catch { continue; }
    sameBothWays(prog, `damaged script ${round}`);
    same++;
  }
  assert.ok(same > 100, `${same} damaged scripts compared`);
});

test("run interprets a script until it has run often, then runs its compiled form: the same results", () => {
  const a = new Asm();
  a.store(a.binary(BIN.mul, reg(1), a.load(reg(0), 0), a.constant(TYPE.float, 3)), 1);
  const prog = decode(a.bytes, a.constants);
  for (let i = 0; i < COMPILE_AFTER + 10; i++) {
    const env = host([[i], []]);
    run(prog, env.h);
    assert.deepEqual(env.externals[1], [i * 3], `run ${i}`);
    assert.equal(typeof prog.compiled, i < COMPILE_AFTER ? "undefined" : "function", `run ${i}`);
  }
});

test("a compiled script reads and writes a host's plain fields directly, and leaves the others to load and store", () => {
  const a = new Asm();
  a.store(a.binary(BIN.add, reg(2, TYPE.float2), a.load(reg(0, TYPE.float2), 0), a.load(reg(1, TYPE.float2), 1)), 2);
  const prog = decode(a.bytes, a.constants);
  for (let i = 0; i < COMPILE_AFTER + 5; i++) {
    // External 0 is a plain field at lane 4 and 2 one at lane 8 (the same numbers as `other` has for them); 1 is not.
    const f = new Float64Array([0, 0, 0, 0, 7 + i, 8, 0, 0, 0, 0, 0, 0]);
    const other: number[][] = [[7 + i, 8], [100, 200], []];
    const calls: number[] = [];
    const h: Host = {
      f,
      fieldBase: (ext) => (ext === 0 ? 4 : ext === 2 ? 8 : -1),
      load(ext, R, off, n) { calls.push(ext); for (let k = 0; k < n; k++) R[off + k] = other[ext][k] ?? 0; },
      store(ext, R, off, n) { calls.push(-ext); other[ext] = Array.from(R.subarray(off, off + n)); },
      call() { /* none */ },
    };
    run(prog, h);
    const want = [107 + i, 208];
    if (i < COMPILE_AFTER) assert.deepEqual([calls, other[2]], [[0, 1, -2], want], `run ${i}`);
    else assert.deepEqual([calls, [...f.subarray(8, 10)]], [[1], want], `run ${i}`);
  }
});

test("a compiled script with one host's field offsets written in isn't used for a host whose fields lie elsewhere", () => {
  const a = new Asm();
  a.store(a.binary(BIN.mul, reg(1), a.load(reg(0), 0), a.constant(TYPE.float, 3)), 1);
  const prog = decode(a.bytes, a.constants);
  // A host whose externals 0 and 1 are plain fields at `at0` and `at1`.
  const hostAt = (at0: number, at1: number, x: number) => {
    const f = new Float64Array(8);
    f[at0] = x;
    const h: Host = {
      f,
      fieldBase: (ext) => (ext === 0 ? at0 : ext === 1 ? at1 : -1),
      // The interpreter goes through load and store: they read and write the same fields.
      load(ext, R, off, n) { const o = ext === 0 ? at0 : at1; for (let k = 0; k < n; k++) R[off + k] = f[o + k]; },
      store(ext, R, off, n) { const o = ext === 0 ? at0 : at1; for (let k = 0; k < n; k++) f[o + k] = R[off + k]; },
      call() { /* none */ },
    };
    return { f, h };
  };
  for (let i = 0; i <= COMPILE_AFTER; i++) run(prog, hostAt(0, 1, i).h);
  assert.equal(typeof prog.compiled, "function");
  const same = hostAt(0, 1, 5);
  run(prog, same.h);
  assert.equal(same.f[1], 15, "the same layout: the compiled form");
  const moved = hostAt(4, 6, 5);
  run(prog, moved.h);
  assert.equal(moved.f[6], 15, "another layout: interpreted, its own fields");
  assert.equal(moved.f[1], 0, "nothing written where the first host's field was");
});
