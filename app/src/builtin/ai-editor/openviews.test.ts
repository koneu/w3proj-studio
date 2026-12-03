import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenViews } from "./openviews";

test("the AI commands act on the active AI tab, else the one used last; closing one leaves the others", () => {
  const views = new OpenViews<string>();
  assert.equal(views.current(null), null, "none open");
  views.opened("a.wai", "A");
  views.opened("b.wai", "B");
  // A's tab in front again: Export Script exports A, not B (opened last).
  assert.equal(views.current("a.wai"), "A");
  // The map's terrain in front: the AI tab used last.
  assert.equal(views.current("map/war3map.w3e"), "B");
  views.shown("a.wai");
  assert.equal(views.current("map/war3map.w3e"), "A");
  // Closing B leaves A for the commands (not "Open an AI file first").
  views.closed("B");
  assert.equal(views.current(null), "A");
  views.closed("A");
  assert.equal(views.current("a.wai"), null);
});
