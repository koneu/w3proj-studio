import test from "node:test";
import assert from "node:assert/strict";
import { cameraOf, scrollOf } from "./viewstate";

test("a scroll position is a finite number from 0", () => {
  assert.equal(scrollOf(0), 0);
  assert.equal(scrollOf(12.6), 13);
  for (const bad of [-1, NaN, Infinity, "5", null, undefined, {}]) assert.equal(scrollOf(bad), undefined);
});

test("a camera comes back only when every number is usable", () => {
  const good = { camera: { target: [1, 2, 3], distance: 1500, yaw: 0.5, pitch: 1 } };
  assert.deepEqual(cameraOf(good), { target: [1, 2, 3], distance: 1500, yaw: 0.5, pitch: 1 });
  assert.deepEqual(cameraOf(JSON.parse(JSON.stringify(good))), cameraOf(good));
  for (const bad of [null, undefined, 5, {}, { camera: null }, { camera: { target: [1, 2], distance: 1, yaw: 0, pitch: 0 } },
    { camera: { target: [1, 2, NaN], distance: 1, yaw: 0, pitch: 0 } }, { camera: { target: [1, 2, 3], distance: 0, yaw: 0, pitch: 0 } },
    { camera: { target: [1, 2, 3], distance: 5, yaw: "0", pitch: 0 } }, { camera: { target: [1, 2, 3], distance: 5, yaw: 0 } },
    { camera: { target: [1e12, 2, 3], distance: 5, yaw: 0, pitch: 0 } }]) assert.equal(cameraOf(bad), null, JSON.stringify(bad));
});
