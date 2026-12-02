import assert from "node:assert/strict";
import { test } from "node:test";
import { weatherOn } from "./weather";

test("weatherOn: the map's weather always, a region's while the camera looks inside it (edges included)", () => {
  const box = { left: -128, right: 128, bottom: 0, top: 256 };
  assert.equal(weatherOn(null, 1e6, -1e6), true);
  assert.equal(weatherOn(box, 0, 100), true);
  assert.equal(weatherOn(box, 128, 256), true);
  assert.equal(weatherOn(box, 128.5, 100), false);
  assert.equal(weatherOn(box, 0, -1), false);
  assert.equal(weatherOn(box, NaN, 100), false);
});
