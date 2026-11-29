import assert from "node:assert/strict";
import { test } from "node:test";
import { gridLines } from "./viewcmds";
import { SUBTERRAIN_RGB } from "./viewmodes";

test("the subterrain overlay's colour is far from every grid line's colour (orange was lost among the yellow)", () => {
  for (const step of [32, 128, 512]) {
    for (const g of gridLines(step)) {
      const d = Math.hypot(...SUBTERRAIN_RGB.map((c, i) => c - g.rgba[i] * 255));
      assert.ok(d > 150, `step ${g.step}: distance ${d}`);
    }
  }
  assert.ok(Math.hypot(...SUBTERRAIN_RGB.map((c, i) => c - [255, 196, 64][i])) > 150, "and from the old orange");
});
