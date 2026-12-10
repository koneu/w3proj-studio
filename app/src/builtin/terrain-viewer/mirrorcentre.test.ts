import assert from "node:assert/strict";
import { test } from "node:test";
import { mirrorCentre } from "../../lib/terrain/mirrorcentre";
import { twinPlace } from "./aitools";

test("it is the point the mirror tools really turn around (twinPlace)", () => {
  const c = mirrorCentre({ cameraComplements: [2, 6, 0, 0] }, { offsetX: -1000, offsetY: -200, width: 17, height: 9 });
  const [x, y] = twinPlace([100, 50] as const, { offsetX: -1000, offsetY: -200, width: 17, height: 9 });
  assert.deepEqual([c.mirrorsAround[0] * 2 - 100, c.mirrorsAround[1] * 2 - 50], [x, y]);
  assert.match(c.warning ?? "", /along the (west|east) edge/);
});
