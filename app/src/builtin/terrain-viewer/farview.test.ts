import assert from "node:assert/strict";
import { test } from "node:test";
import { isFarView, keepPicture, KEEP_FRAMES, pixelsPerUnit, poseDue, poseEvery, sameGather, sameMatrix, sizeOnScreen, type GatherScene } from "./farview";

test("Echo Isles seen whole (the view's opening distance) is a far view; the game camera's distance isn't", () => {
  const fov = Math.PI / 4, h = 673;
  assert.equal(isFarView(pixelsPerUnit(h, fov, 14745.6)), true, "Echo Isles opens 14 746 away: a tile about 7 pixels");
  assert.equal(isFarView(pixelsPerUnit(h, fov, 1650)), false, "control: 1650 away a tile is about 63 pixels");
  assert.equal(isFarView(pixelsPerUnit(h, fov, 4000)), false, "a view zoomed out a good way is still near enough");
  // A taller canvas shows more pixels per tile: far begins further out.
  assert.equal(isFarView(pixelsPerUnit(1000, fov, 6000)), false);
  assert.equal(isFarView(pixelsPerUnit(1000, fov, 9000)), true);
});

test("a model's size on screen: its bounding radius over its distance from the eye, at the view's scale", () => {
  const s = { eye: [0, 0, 0] as [number, number, number], scale: 800 };
  assert.equal(sizeOnScreen([0, 1000, 0, 50], s), 40);
  assert.equal(sizeOnScreen([0, 2000, 0, 50], s), 20, "twice as far, half as large");
  assert.equal(sizeOnScreen(undefined, s), Infinity, "an instance without a sphere counts as large");
  assert.ok(Number.isFinite(sizeOnScreen([0, 0, 0, 50], s)), "the eye inside the sphere: no division by nothing");
});

test("far out, small models are posed every second or fourth frame, large ones every frame, spread over the frames", () => {
  assert.equal(poseEvery(80), 1);
  assert.equal(poseEvery(40), 2, "Echo Isles' trees seen whole");
  assert.equal(poseEvery(8), 4);
  // Over KEEP_FRAMES frames each model of a group posed every 4th is posed once, and the group's poses are spread.
  for (const slot of [0, 1, 2, 3, 7]) assert.equal([0, 1, 2, 3].filter((f) => poseDue(f, 4, slot)).length, 1, `slot ${slot}`);
  assert.deepEqual([0, 1, 2, 3].map((f) => [0, 1, 2, 3].filter((slot) => poseDue(f, 4, slot)).length), [1, 1, 1, 1]);
  assert.ok([0, 1, 2, 3].every((f) => poseDue(f, 1, 5)), "control: every frame");
});

/** Which frames draw a picture of a phase, frame by frame: `timeOnly[i]` says whether frame i was drawn only because
 *  time moved on. */
function drawnFrames(phase: number, timeOnly: boolean[], far = true): number[] {
  let drawnAt = -1;
  const drawn: number[] = [];
  timeOnly.forEach((t, frame) => {
    if (keepPicture(frame, drawnAt, phase, t, far)) return;
    drawnAt = frame;
    drawn.push(frame);
  });
  return drawn;
}

test("a far view's picture is drawn on its phase's frames and kept between, only in frames drawn because time moved on", () => {
  assert.equal(KEEP_FRAMES, 4);
  const idle = Array.from({ length: 12 }, () => true);
  assert.deepEqual(drawnFrames(0, idle), [0, 4, 8]);
  assert.deepEqual(drawnFrames(2, idle), [0, 1, 2, 6, 10], "until the first frame of its phase it's drawn every frame");
  // A frame drawn for a change (an edit, the camera) draws it anew; the frames after it draw it again until its phase.
  const edited = idle.map((t, i) => t && i !== 5);
  assert.deepEqual(drawnFrames(0, edited), [0, 4, 5, 6, 7, 8]);
  assert.deepEqual(drawnFrames(0, idle, false), idle.map((_, i) => i), "control: a near view draws it every frame");
});

test("the objects a frame found are taken again only over the same batches, instances, switches and camera", () => {
  const a = { name: "a" }, b = { name: "b" }, insts = [{}, {}], none: object[] = [];
  const scene = (over: Partial<GatherScene["batches"][number]> = {}, flags = "true|false"): GatherScene => ({
    batches: [{ b: a, instances: insts, count: 2, shown: true, casts: true, ...over }, { b, instances: none, count: 0, shown: true, casts: false }],
    flags,
  });
  assert.equal(sameGather(scene(), scene()), true);
  assert.equal(sameGather(scene(), scene({ b: { name: "a" } })), false, "a batch replaced (setGroup)");
  assert.equal(sameGather(scene(), scene({ instances: [...insts] })), false, "its instances replaced");
  assert.equal(sameGather(scene(), scene({ count: 3 })), false, "an instance added");
  assert.equal(sameGather(scene(), scene({ shown: false })), false, "a group hidden");
  assert.equal(sameGather(scene(), scene({ casts: false })), false);
  assert.equal(sameGather(scene(), scene({}, "false|false")), false, "HD water or the camp tint switched");
  assert.equal(sameGather(scene(), { ...scene(), batches: scene().batches.slice(0, 1) }), false);
  assert.equal(sameMatrix(new Float32Array([1, 2]), new Float32Array([1, 2])), true);
  assert.equal(sameMatrix(new Float32Array([1, 2]), new Float32Array([1, 2.0001])), false);
  assert.equal(sameMatrix(null, new Float32Array([1, 2])), false);
});
