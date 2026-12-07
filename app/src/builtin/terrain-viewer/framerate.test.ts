// What moves by itself redraws about 30 times a second: placed objects' animation and their particles (and weather) alike
// (renderer.ts animating). Particles step by the time since their last step, so fewer frames show the same particles
// (particles.test.ts "stepped half as often").
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANIM_FRAME_MS, TerrainRenderer } from "./renderer";

const animating = Object.getOwnPropertyDescriptor(TerrainRenderer.prototype, "animating")!.get!;

/** A view with one placed object with particles and no animation of its own, its last frame `ago` ms back. */
function view(ago: number, over: Record<string, unknown> = {}) {
  const now = performance.now();
  return {
    showWater: false, water: { count: 0 }, animate: true, lastAnimFrame: now, showWeather: true, weather: [], showEffects: true,
    batches: [{ group: "doodads", instances: [{}], effects: {}, gpu: { model: { sequences: [] } } }], groupShown: () => true,
    lastFrameAt: now - ago, ...over,
  };
}

test("particles in view redraw at the animation's rate, not at every display frame", (t) => {
  // A clock that stands still: a busy machine pausing for a millisecond between the view and the question isn't a frame.
  t.mock.method(performance, "now", () => 10_000);
  assert.equal(animating.call(view(5)), false, "5 ms after a frame: not yet");
  assert.equal(animating.call(view(ANIM_FRAME_MS - 1)), false);
  assert.equal(animating.call(view(ANIM_FRAME_MS + 2)), true, "a frame later: redrawn");
  // Weather alike.
  const rain = { showEffects: false, weather: [{}] };
  assert.equal(animating.call(view(5, rain)), false);
  assert.equal(animating.call(view(40, rain)), true);
  // Control: nothing with particles or weather in the map never redraws by itself.
  assert.equal(animating.call(view(1000, { batches: [], weather: [] })), false);
});
