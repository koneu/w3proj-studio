import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameMeter, fpsText } from "./fps";

test("steady 60 fps averages 16.7 ms", () => {
  const m = new FrameMeter();
  for (let t = 0; t <= 2000; t += 1000 / 60) m.record(t);
  const s = m.sample(2000);
  assert.equal(s.idle, false);
  if (s.idle) return;
  assert.ok(Math.abs(s.fps - 60) < 1, `${s.fps}`);
  assert.ok(Math.abs(s.avgMs - 16.67) < 0.5);
  assert.ok(Math.abs(s.worstMs - 16.67) < 0.5);
});

test("the worst frame shows a hitch; old frames fall out of the window", () => {
  const m = new FrameMeter();
  for (const t of [0, 10, 20, 30, 130, 140, 150]) m.record(t);
  const s = m.sample(150);
  assert.equal(s.idle, false);
  if (!s.idle) { assert.equal(s.worstMs, 100); assert.equal(s.frames, 6); }
  // Control: a second later with no frames, the hitch is gone and the view is idle.
  assert.equal(m.sample(1600).idle, true);
});

test("no or one frame is idle, not 0 fps", () => {
  const m = new FrameMeter();
  assert.equal(m.sample(500).idle, true);
  m.record(100);
  assert.equal(m.sample(200).idle, true);
  assert.match(fpsText(m.sample(200)), /idle/);
});

test("15 fps by eye reads 15", () => {
  const m = new FrameMeter();
  for (let i = 0; i < 40; i++) m.record(i * 66.7);
  const s = m.sample(39 * 66.7);
  assert.ok(!s.idle && Math.abs(s.fps - 15) < 0.5);
});
