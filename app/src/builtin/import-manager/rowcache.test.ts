import { test } from "node:test";
import assert from "node:assert/strict";
import { RowCache } from "./rowcache";

test("an unchanged row is reused; a changed one is built again", () => {
  const c = new RowCache<{ n: number }>();
  const keys = Array.from({ length: 1604 }, (_, i) => `k${i}`);
  const draw = (sig: (k: string) => string) => keys.map((k) => c.get(k, sig(k), () => ({ n: c.built })));
  const first = draw(() => "a");
  assert.equal(c.built, 1604);
  // A redraw for a filter keystroke or a click: nothing changed, nothing rebuilt.
  const again = draw(() => "a");
  assert.equal(c.built, 1604);
  assert.ok(first.every((el, i) => el === again[i]));
  // One row's file changed: just that row.
  const third = draw((k) => (k === "k7" ? "b" : "a"));
  assert.equal(c.built, 1605);
  assert.notEqual(third[7], first[7]);
  assert.equal(third[8], first[8]);
});

test("pruned rows are built again when they return", () => {
  const c = new RowCache<object>();
  c.get("a", "x", () => ({})); c.get("b", "x", () => ({}));
  c.prune(new Set(["a"]));
  assert.deepEqual([...c.entries()].map(([k]) => k), ["a"]);
  c.get("b", "x", () => ({}));
  assert.equal(c.built, 3);
});
