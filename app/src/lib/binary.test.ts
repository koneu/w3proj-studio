// The bytes of the trigger and AI files: what is written reads back, a cut-off file is refused where it ends, and a
// number its field can't hold is refused instead of wrapped.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ByteReader, ByteWriter } from "./binary";
import { decodeLossless } from "./formats/lossless";

test("what ByteWriter writes, ByteReader reads back, little-endian", () => {
  const b = new ByteWriter().raw("WTG!").u32(0xfffffffe).i32(-2).id("hfoo").id("ab").str("Fußsoldat").bytes(new Uint8Array([9])).done();
  assert.deepEqual([...b.subarray(4, 8)], [0xfe, 0xff, 0xff, 0xff]);
  const r = new ByteReader(b);
  assert.equal(decodeLossless(r.bytes(4)), "WTG!");
  assert.equal(r.u32(), 0xfffffffe);
  assert.equal(r.i32(), -2);
  assert.equal(r.id(), "hfoo");
  assert.equal(r.id(), "ab\0\0", "a short id is padded with zeros");
  assert.equal(r.str(), "Fußsoldat");
  assert.equal(r.done, false);
  assert.deepEqual([...r.bytes(1)], [9]);
  assert.equal(r.done, true);
});

test("a string that isn't UTF-8 comes back byte for byte", () => {
  const latin1 = new Uint8Array([0x46, 0xfc, 0x72, 0]);
  const s = new ByteReader(latin1).str();
  assert.deepEqual(new ByteWriter().str(s).done(), latin1);
});

test("a read past the end is refused and says where; a string without its zero too", () => {
  const r = new ByteReader(new Uint8Array([1, 0, 0]));
  assert.throws(() => r.u32(), /truncated: 4 bytes wanted at 0, the file ends at 3/);
  assert.throws(() => r.i32(), /truncated/);
  assert.throws(() => r.f32(), /truncated/);
  assert.throws(() => r.id(), /truncated/);
  assert.throws(() => r.bytes(4), /truncated/);
  assert.equal(r.o, 0, "nothing was read");
  assert.deepEqual([...r.bytes(3)], [1, 0, 0], "control: what is there reads");
  assert.throws(() => new ByteReader(new Uint8Array([0x41, 0x42])).str(), /unterminated string at 0/);
  // Inside a view of a larger buffer, the end is the view's.
  const big = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.throws(() => new ByteReader(big.subarray(2, 5)).u32(), /truncated/);
  assert.equal(new ByteReader(big.subarray(4, 8)).u32(), 0x08070605);
});

test("a number its field can't hold is refused, never wrapped", () => {
  const w = new ByteWriter("the AI file");
  for (const bad of [-1, 0x100000000, 1.5, Number.NaN]) assert.throws(() => w.u32(bad), /doesn't fit an unsigned 32-bit field of the AI file/, String(bad));
  for (const bad of [0x80000000, -0x80000001, 0.5]) assert.throws(() => w.i32(bad), /doesn't fit a signed 32-bit field of the AI file/, String(bad));
  assert.equal(w.done().length, 0, "nothing written");
  assert.equal(new ByteWriter().u32(0xffffffff).i32(-0x80000000).i32(0x7fffffff).done().length, 12, "control: the limits fit");
});
