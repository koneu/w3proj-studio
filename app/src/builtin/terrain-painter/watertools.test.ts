// The Water tools as the painter runs them: through a Stroke, one undo step, and a refused click leaves none.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setGroundHeight, type Terrain } from "../../lib/terrain/w3e";
import { fillBasin, levelFor, shiftBody, spreadWater, waterBody } from "../../lib/terrain/watertools";
import { brushCorners, cornerBrush, Stroke } from "./tools";

function pit(): Terrain {
  const width = 17, height = 17;
  const t: Terrain = {
    version: 11, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Lgrs"], cliffTiles: ["CLdi"],
    width, height, offsetX: -8 * 128, offsetY: -8 * 128, trailer: new Uint8Array(0),
    corners: Array.from({ length: width * height }, () => ({
      height: 0, water: -89.6, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2,
      ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    })),
  };
  for (let y = 6; y <= 10; y++) for (let x = 6; x <= 10; x++) setGroundHeight(t.corners[y * width + x], -100);
  return t;
}
const snapshot = (t: Terrain) => JSON.stringify(t.corners);

test("Fill through a stroke is one undo step; redo brings it back", () => {
  const t = pit(), before = snapshot(t);
  const s = new Stroke("fill");
  const r = fillBasin(t, 8 * 17 + 8, levelFor(t, -40) as number, (i) => s.touch(t, i));
  assert.ok("area" in r && r.area.length === 25);
  assert.equal(s.finish(t), true);
  const after = snapshot(t);
  s.undo(t);
  assert.equal(snapshot(t), before);
  s.redo(t);
  assert.equal(snapshot(t), after);
});

test("a refused Fill or Water + changes nothing and leaves no step", () => {
  const t = pit(), before = snapshot(t);
  const s = new Stroke("fill");
  const r = fillBasin(t, 8 * 17 + 8, levelFor(t, 10) as number, (i) => s.touch(t, i), 50);
  assert.ok("refused" in r);
  assert.equal(s.finish(t), false);
  assert.equal(snapshot(t), before);
  const up = new Stroke("waterUp");
  assert.ok("refused" in shiftBody(t, waterBody(t, 8 * 17 + 8), 40, (i) => up.touch(t, i)), "no water to raise");
  assert.equal(up.finish(t), false);
});

test("Spread with the painter's brush wets the pit's corners under it, not the dry ground round it", () => {
  const t = pit();
  const s = new Stroke("spread");
  const b = cornerBrush(t, 0, 0, 5);
  const changed = spreadWater(t, brushCorners(t, b), levelFor(t, -40) as number, (i) => s.touch(t, i));
  assert.ok(changed.length > 0);
  assert.ok(t.corners.every((c) => !c.hasWater || c.height === -100), "only the pit's floor");
  assert.equal(t.corners.filter((c) => c.hasWater).length, 25, "size 5 reaches the whole 5 x 5 pit");
  assert.equal(s.finish(t), true);
});
