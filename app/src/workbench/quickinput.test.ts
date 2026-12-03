import assert from "node:assert/strict";
import { test } from "node:test";
import { SHOWN_MAX, stepActive } from "./quickinput";

test("the arrow keys keep the highlight on an entry the list shows", () => {
  assert.equal(stepActive(0, 1, 3), 1);
  assert.equal(stepActive(2, 1, 3), 2, "the last stays the last");
  assert.equal(stepActive(0, -1, 3), 0, "the first stays the first");
  // More matches than the list shows (every command): ArrowDown stops at the last one shown, where Enter takes it.
  assert.equal(stepActive(SHOWN_MAX - 1, 1, 5000), SHOWN_MAX - 1);
  assert.equal(stepActive(SHOWN_MAX - 2, 1, 5000), SHOWN_MAX - 1);
  // No matches: the first, never -1.
  assert.equal(stepActive(0, 1, 0), 0);
  assert.equal(stepActive(0, -1, 0), 0);
});
