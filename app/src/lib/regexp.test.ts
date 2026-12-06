import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeRegExp } from "./regexp";

test("escapeRegExp: a name with regex syntax matches only itself", () => {
  for (const name of ["a(b", "a.b", "x$1", "[x", "a|b", "a\\b", "plain_1"]) {
    assert.ok(new RegExp(`^${escapeRegExp(name)}$`).test(name), name);
  }
  // the control: unescaped, "." matches any character and "(" throws
  assert.ok(new RegExp("^a.b$").test("axb"));
  assert.ok(!new RegExp(`^${escapeRegExp("a.b")}$`).test("axb"));
  assert.throws(() => new RegExp("a(b"));
  assert.doesNotThrow(() => new RegExp(escapeRegExp("a(b")));
});
