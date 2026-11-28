import test from "node:test";
import assert from "node:assert/strict";
import { layoutKey, readLayout, writeLayout, type SideLayout } from "./viewmemory";

test("the layout key is the project's, ignoring a trailing slash, and is not the tabs' key", () => {
  assert.equal(layoutKey("/home/u/maps/MyMap/"), layoutKey("/home/u/maps/MyMap"));
  assert.notEqual(layoutKey("/home/u/maps/MyMap"), layoutKey("/home/u/maps/mymap"));
  assert.ok(layoutKey("/a").startsWith("w3.layout:"));
  const BS = String.fromCharCode(92);
  assert.equal(layoutKey(["C:", "Maps", "X", ""].join(BS)), layoutKey(["c:", "maps", "x"].join(BS)));
});

test("a layout comes back as it was written", () => {
  const l: SideLayout = { container: "w3.objects", hidden: false, width: 333, collapsed: ["a", "b"], scroll: { explorer: 120, "w3.objects": 40 } };
  assert.deepEqual(readLayout(writeLayout(l)), l);
});

test("a missing, broken or odd layout gives what is usable and never throws", () => {
  assert.deepEqual(readLayout(null), {});
  assert.deepEqual(readLayout(""), {});
  assert.deepEqual(readLayout("{nope"), {});
  assert.deepEqual(readLayout("[1,2]"), {});
  assert.deepEqual(readLayout("42"), {});
  const odd = readLayout(JSON.stringify({ container: 5, hidden: "yes", width: 5, collapsed: ["ok", 3, null], scroll: { a: -1, b: "x", c: 7.4, d: null, e: 1e12 } }));
  assert.deepEqual(odd, { collapsed: ["ok"], scroll: { c: 7 } });
  assert.equal(readLayout(JSON.stringify({ width: 99999 })).width, undefined);
  assert.equal(readLayout(JSON.stringify({ width: 280 })).width, 280);
});
