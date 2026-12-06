// tests/fixtures/lossless-edges.json is read by crates/w3proj/src/lossless.rs too: invalid UTF-8, the private-use
// escapes themselves and zero bytes must decode, re-encode and count as zero-carrying alike on both sides.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFixture } from "../testhelpers/testutil";
import { decodeLossless, encodeLossless, encodesZero } from "./lossless";

type Case = { bytes: string; codePoints: number[]; zero: boolean; back: string };
const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("the edge cases decode, re-encode and report zero bytes as the fixture says", () => {
  const { cases } = JSON.parse(readFixture("lossless-edges.json")) as { cases: Case[] };
  assert.ok(cases.length >= 30 && cases.some((c) => c.zero) && cases.some((c) => !c.zero), "control: the cases are there");
  for (const c of cases) {
    const text = decodeLossless(hex(c.bytes));
    assert.deepEqual([...text].map((ch) => ch.codePointAt(0)), c.codePoints, `${c.bytes}: text`);
    assert.equal(encodesZero(text), c.zero, `${c.bytes}: zero`);
    assert.equal(hexOf(encodeLossless(text)), c.back, `${c.bytes}: back`);
  }
});
