import assert from "node:assert/strict";
import { test } from "node:test";
import { refuseStrayDrops } from "./nodrop";

function fake() {
  const fns = new Map<string, (e: any) => void>();
  return { fns, addEventListener: (t: string, f: any) => fns.set(t, f), removeEventListener: (t: string) => fns.delete(t) };
}
const event = (taken = false, types = ["Files"]) => ({ defaultPrevented: taken, prevented: false, dataTransfer: { dropEffect: "copy", types }, preventDefault() { this.prevented = true; } });

test("a drop nobody took is refused, so the webview doesn't navigate to the file", () => {
  const t = fake();
  refuseStrayDrops(t);
  const over = event(), drop = event();
  t.fns.get("dragover")!(over);
  t.fns.get("drop")!(drop);
  assert.equal(over.prevented, true);
  assert.equal(over.dataTransfer.dropEffect, "none");
  assert.equal(drop.prevented, true);
});

test("a drop a handler took is left alone, and the listeners come off", () => {
  const t = fake();
  const off = refuseStrayDrops(t);
  const over = event(true);
  t.fns.get("dragover")!(over);
  assert.equal(over.prevented, false);
  assert.equal(over.dataTransfer.dropEffect, "copy");
  off();
  assert.equal(t.fns.size, 0);
});

test("files from outside on WebKitGTK (only text/uri-list) are refused too, a link dragged inside the page isn't", () => {
  const t = fake();
  refuseStrayDrops(t);
  const over = event(false, ["text/uri-list", "text/html"]);
  t.fns.get("dragover")!(over);
  assert.equal(over.prevented, true, "a real drag from a GTK file source in Xvfb carried these types");
  assert.equal(over.dataTransfer.dropEffect, "none");
  t.fns.get("dragstart")!(event());
  const link = event(false, ["text/uri-list"]);
  t.fns.get("dragover")!(link);
  assert.equal(link.prevented, false, "a drag that started in the page");
  t.fns.get("dragend")!(event());
  const again = event(false, ["text/uri-list"]);
  t.fns.get("dragover")!(again);
  assert.equal(again.prevented, true, "after its end, one from outside again");
});

test("a drag of a row inside the page that no target took stays not offered", () => {
  const t = fake();
  refuseStrayDrops(t);
  const over = event(false, ["text/plain"]), drop = event(false, ["text/plain"]);
  t.fns.get("dragover")!(over);
  t.fns.get("drop")!(drop);
  assert.equal(over.prevented, false);
  assert.equal(over.dataTransfer.dropEffect, "copy");
  assert.equal(drop.prevented, false);
});
