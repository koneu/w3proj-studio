import assert from "node:assert/strict";
import { test } from "node:test";
import { mirrorCentre } from "./mirrorcentre";

// 96 x 96 tiles around the origin, as a new map: 97 corners, offset -6144.
const grid = { offsetX: -6144, offsetY: -6144, width: 97, height: 97 };

test("the World Editor's margins put the playable middle 256 south of where the mirror turns", () => {
  const c = mirrorCentre({ cameraComplements: [6, 6, 4, 8] }, grid);
  assert.deepEqual(c.mirrorsAround, [0, 0]);
  assert.deepEqual(c.playableCentre, [0, -256]);
  assert.match(c.warning ?? "", /\(0, -256\).*\(0, 0\).*512 deep along the south edge/);
});

test("equal margins agree, and say nothing", () => {
  const c = mirrorCentre({ cameraComplements: [6, 6, 6, 6] }, grid);
  assert.deepEqual(c.playableCentre, [0, 0]);
  assert.equal(c.warning, undefined);
  assert.equal(mirrorCentre({}, grid).warning, undefined, "no margins: the whole map is playable");
});
