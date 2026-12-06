// The same binary files as crates/w3proj/tests/trigger_cross.rs (tests/fixtures/trigger-cross, written by its
// generate.mjs): this side's parser and writer must give each file back byte for byte, as the Rust side does, and
// the nesting limit must fall at the same level in both. Keeps wtg.ts and wtg.rs/wct.rs from drifting apart.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fixturePath, readFixture } from "../testhelpers/testutil";
import { parseTriggerData } from "./triggerdata";
import { parseWct, parseWtg, writeWct, writeWtg } from "./wtg";

const bytes = (name: string) => new Uint8Array(readFileSync(fixturePath("trigger-cross", name)));
const data = parseTriggerData(readFixture("trigger-cross", "TriggerData.txt"));

for (const name of ["reforged.wtg", "classic7.wtg", "classic4.wtg", "depth128.wtg"]) {
  test(`${name}: read and written back unchanged`, () => {
    const b = bytes(name);
    assert.deepEqual(writeWtg(parseWtg(b, data)), b);
    // Control: a byte more is not accepted, so the equality is not vacuous.
    const longer = new Uint8Array(b.length + 1);
    longer.set(b);
    assert.throws(() => parseWtg(longer, data));
  });
}

test("depth129.wtg is refused for its nesting, one level past depth128.wtg", () => {
  assert.throws(() => parseWtg(bytes("depth129.wtg"), data), /nested more than 128 levels/);
});

for (const [name, triggers] of [["reforged.wct", 4], ["classic.wct", 3], ["classic0.wct", 2]] as const) {
  test(`${name}: read and written back unchanged`, () => {
    const b = bytes(name);
    assert.deepEqual(writeWct(parseWct(b, triggers)), b);
    assert.throws(() => parseWct(b, triggers + 1), "a wrong trigger count is refused or the file reads short");
  });
}
