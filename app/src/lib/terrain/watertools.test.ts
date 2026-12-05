import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePathing, NO_BUILD, NO_WALK, NO_WATER } from "./pathing";
import { parseW3e, setGroundHeight, writeW3e, type Terrain } from "./w3e";
import { basin, fillBasin, fillSurface, FILL_LIMIT, groundOf, isWater, levelFor, levelOf, nearestWaterLevel, shiftBody, shoreLevels, spreadWater, surfaceOf, waterBody } from "./watertools";

/** A flat 32 × 32 Lordaeron map at cliff level 2 (ground 0), dry, with the default water word. */
function flatMap(): Terrain {
  const width = 33, height = 33;
  return {
    version: 11, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi", "CLgr"],
    width, height, offsetX: -16 * 128, offsetY: -16 * 128, trailer: new Uint8Array(0),
    corners: Array.from({ length: width * height }, () => {
      const c = {
        height: 0, water: -89.6, texture: 1, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2,
        ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
      };
      setGroundHeight(c, 0);
      return c;
    }),
  };
}

const at = (t: Terrain, x: number, y: number) => y * t.width + x;
/** A bowl round corner (16, 16) made with the height tools (no cliff): the middle at -128, the 8 round it at -64. */
function bowl(): Terrain {
  const t = flatMap();
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) setGroundHeight(t.corners[at(t, 16 + dx, 16 + dy)], dx || dy ? -64 : -128);
  return t;
}
const level = (t: Terrain, z: number) => { const l = levelFor(t, z); assert.equal(typeof l, "number", String(l)); return l as number; };
const flagged = (t: Terrain) => t.corners.flatMap((c, i) => (c.hasWater ? [i] : []));
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.25, `${a} is not ${b}`);
const grounds = (t: Terrain) => t.corners.map((c) => [c.rawHeight, c.layer, c.height]);

test("a level's surface and back: the 14 bits, and a surface past them is refused", () => {
  const t = flatMap();
  near(surfaceOf(t, level(t, -19.6)), -19.6);
  assert.equal(levelFor(t, -19.6), 70 * 4 + 0x2000);
  assert.match(String(levelFor(t, 5000)), /can't be stored/);
  assert.match(String(levelFor(t, -5000)), /can't be stored/);
  assert.equal(typeof levelFor(t, surfaceOf(t, 0x3fff)), "number", "the highest level itself fits (control)");
});

test("Spread Water flags the corners under its surface, leaves the ground and the cliff levels, and the rest dry", () => {
  const t = bowl(), before = grounds(t);
  const all = t.corners.map((_, i) => i);
  const changed = spreadWater(t, all, level(t, -20), () => {});
  assert.deepEqual(flagged(t).sort((a, b) => a - b), [15, 16, 17].flatMap((y) => [15, 16, 17].map((x) => at(t, x, y))), "the 9 corners of the bowl, nothing on the flat");
  assert.deepEqual(grounds(t), before, "no ground or cliff level moved");
  assert.ok(flagged(t).every((i) => isWater(t, i) && Math.abs(t.corners[i].water + 20) < 0.25));
  // The dry ring round it got the level word, without the flag (the shore's surface stays level).
  const shore = at(t, 18, 16);
  assert.equal(t.corners[shore].hasWater, false);
  assert.equal(levelOf(t, shore), level(t, -20));
  assert.ok(changed.includes(shore));
  assert.equal(levelOf(t, at(t, 20, 16)), 0x2000, "two corners out: untouched");
  // A surface under the bowl's floor wets nothing (control).
  const low = bowl();
  assert.deepEqual(spreadWater(low, all, level(low, -200), () => {}), []);
  assert.equal(flagged(low).length, 0);
});

test("Spread Water's 'also above ground' flags every corner of the brush; dryAbove dries the wet ones above", () => {
  const t = bowl(), corners = [at(t, 16, 16), at(t, 20, 20)];
  spreadWater(t, corners, level(t, -20), () => {}, { aboveGround: true });
  assert.equal(t.corners[at(t, 20, 20)].hasWater, true, "flagged with its ground above the surface");
  assert.equal(isWater(t, at(t, 20, 20)), false, "and holds no water there");
  spreadWater(t, corners, level(t, -100), () => {}, { dryAbove: true });
  assert.equal(t.corners[at(t, 20, 20)].hasWater, false);
  assert.equal(t.corners[at(t, 16, 16)].hasWater, true);
  near(t.corners[at(t, 16, 16)].water, -100);
});

test("Spread Water's level: the nearest water's, the corner's own first; null without water", () => {
  const t = flatMap();
  assert.equal(nearestWaterLevel(t, 16, 16), null);
  const a = level(t, 10), b = level(t, 20);
  t.corners[at(t, 2, 2)].hasWater = true; t.corners[at(t, 2, 2)].rawWater = a; t.corners[at(t, 2, 2)].water = surfaceOf(t, a);
  t.corners[at(t, 10, 10)].hasWater = true; t.corners[at(t, 10, 10)].rawWater = b; t.corners[at(t, 10, 10)].water = surfaceOf(t, b);
  assert.equal(nearestWaterLevel(t, 12, 12), b);
  assert.equal(nearestWaterLevel(t, 3, 3), a);
  // A flagged corner whose surface is under its ground is no water.
  t.corners[at(t, 11, 11)].hasWater = true;
  assert.equal(nearestWaterLevel(t, 11, 11), b);
});

test("Fill Basin fills the corners below the surface joined to the click, and nothing else", () => {
  const t = bowl();
  // A second pit far away, and one corner only diagonal to the bowl: neither is joined to it.
  setGroundHeight(t.corners[at(t, 5, 5)], -100);
  setGroundHeight(t.corners[at(t, 18, 18)], -100);
  const before = grounds(t);
  const r = fillBasin(t, at(t, 16, 16), level(t, -20), () => {});
  assert.ok("area" in r, JSON.stringify(r));
  assert.equal(r.area.length, 9);
  assert.equal(t.corners[at(t, 5, 5)].hasWater, false, "a pit not joined to it stays dry");
  assert.equal(t.corners[at(t, 18, 18)].hasWater, false, "a corner joined only across a diagonal stays dry");
  assert.deepEqual(grounds(t), before);
  // The pathing map: the bowl's middle tiles are water, the flat beyond is dry ground.
  const p = generatePathing({ terrain: t, margins: [0, 0, 0, 0], tileRules: new Map() }), w = (t.width - 1) * 4;
  const cell = (x: number, y: number) => p[16 + y * w + x];
  assert.equal(cell(16 * 4, 16 * 4) & NO_WATER, 0, "water in the pathing map");
  assert.ok(cell(16 * 4, 16 * 4) & NO_BUILD);
  assert.ok(cell(8 * 4, 8 * 4) & NO_WATER, "dry ground away from it (control)");
});

test("Fill Basin's depth decides walking: deeper than 52 in the middle can't be walked", () => {
  const t = bowl();
  // The click on the middle at -128 with a depth of 100: surface -28, so the middle is 100 deep and the ring 36.
  const z = fillSurface(t, at(t, 16, 16), 100);
  assert.equal(z, -28);
  assert.ok(Math.abs(surfaceOf(t, level(t, z)) - z) <= 0.125, "stored to a quarter unit");
  const r = fillBasin(t, at(t, 16, 16), level(t, z), () => {});
  assert.ok("area" in r);
  const p = generatePathing({ terrain: t, margins: [0, 0, 0, 0], tileRules: new Map() }), w = (t.width - 1) * 4;
  assert.ok(p[16 + (16 * 4) * w + 16 * 4] & NO_WALK, "the deep middle");
  // On water already there, the surface is that water's.
  near(fillSurface(t, at(t, 16, 17), 500), surfaceOf(t, level(t, -28)));
  assert.equal(fillSurface(t, at(t, 16, 17), 500, 7), 7, "a given surface wins");
});

test("Fill Basin refuses a surface that would run over the rim, and ground above it, and changes nothing", () => {
  const t = bowl(), before = JSON.stringify(t.corners);
  const over = fillBasin(t, at(t, 16, 16), level(t, 10), () => {}, 500);
  assert.ok("refused" in over && /more than 500 corners/.test(over.refused), JSON.stringify(over));
  assert.equal(JSON.stringify(t.corners), before);
  const dry = fillBasin(t, at(t, 0, 0), level(t, -20), () => {});
  assert.ok("refused" in dry && /not below/.test(dry.refused));
  assert.equal(JSON.stringify(t.corners), before);
  assert.equal(basin(t, [at(t, 16, 16)], 10, FILL_LIMIT)?.length, 33 * 33, "the whole map under the limit: every corner (control)");
});

test("Raise Water widens a body over the corners it now covers, Lower Water dries what comes out", () => {
  const t = bowl();
  fillBasin(t, at(t, 16, 16), level(t, -100), () => {});
  assert.deepEqual(flagged(t), [at(t, 16, 16)], "only the middle under -100");
  const body = waterBody(t, at(t, 16, 16));
  assert.deepEqual(body, [at(t, 16, 16)]);
  // Up by 60 world units (240 stored): -40 covers the ring at -64.
  const up = shiftBody(t, body, 240, () => {});
  assert.ok("area" in up, JSON.stringify(up));
  assert.equal(flagged(t).length, 9);
  assert.ok(flagged(t).every((i) => Math.abs(t.corners[i].water - surfaceOf(t, level(t, -100) + 240)) < 1e-9));
  // Down again from a corner of the ring (a click beside the water finds it too).
  const down = shiftBody(t, waterBody(t, at(t, 18, 16)), -240, () => {});
  assert.ok("area" in down);
  assert.deepEqual(flagged(t), [at(t, 16, 16)]);
  assert.equal(t.corners[at(t, 15, 16)].hasWater, false);
  assert.equal(levelOf(t, at(t, 15, 16)), level(t, -100), "the dried corner keeps the new level word for the shore");
  assert.deepEqual(waterBody(t, at(t, 5, 5)), [], "no water near: no body");
  // A corner flagged at the lake's level but above its surface (the editor's saves flag most corners) holds no water:
  // it is no part of the body, and moving the body leaves its flag.
  const flaggedDry = t.corners[at(t, 17, 18)];
  flaggedDry.hasWater = true; flaggedDry.rawWater = levelOf(t, at(t, 16, 16)); flaggedDry.water = t.corners[at(t, 16, 16)].water;
  assert.deepEqual(waterBody(t, at(t, 16, 16)), [at(t, 16, 16)]);
  shiftBody(t, waterBody(t, at(t, 16, 16)), 240, () => {});
  shiftBody(t, waterBody(t, at(t, 16, 16)), -240, () => {});
  assert.equal(flaggedDry.hasWater, true, "a flagged corner above the water keeps its flag");
  assert.ok("refused" in shiftBody(t, [], 4, () => {}));
});

test("Raise Water refuses past the stored range and past the limit", () => {
  const t = bowl();
  fillBasin(t, at(t, 16, 16), level(t, -100), () => {});
  const before = JSON.stringify(t.corners);
  const body = waterBody(t, at(t, 16, 16));
  assert.ok("refused" in shiftBody(t, body, 0x4000, () => {}));
  const leak = shiftBody(t, body, 4 * 200, () => {}, 100);
  assert.ok("refused" in leak && /more than 100/.test(leak.refused));
  assert.equal(JSON.stringify(t.corners), before);
});

test("the shore keeps another body's level word", () => {
  const t = flatMap();
  const a = level(t, 10), b = level(t, 20);
  const c = t.corners[at(t, 12, 10)];
  c.hasWater = true; c.rawWater = b; c.water = surfaceOf(t, b);
  shoreLevels(t, [at(t, 10, 10)], a, () => {});
  assert.equal(levelOf(t, at(t, 11, 10)), 0x2000, "beside the other water: untouched");
  assert.equal(levelOf(t, at(t, 9, 10)), a);
});

test("the tools' corners go through the file: flags and levels saved and read back, the map edge bit kept", () => {
  const t = bowl();
  t.corners[at(t, 16, 16)].rawWater |= 0x4000;
  fillBasin(t, at(t, 16, 16), level(t, -30), () => {});
  const back = parseW3e(writeW3e(t));
  assert.deepEqual(back.corners.map((c) => [c.hasWater, c.rawWater, c.rawHeight, c.layer]), t.corners.map((c) => [c.hasWater, c.rawWater, c.rawHeight, c.layer]));
  assert.equal(back.corners[at(t, 16, 16)].rawWater & 0x4000, 0x4000);
  assert.equal(groundOf(back, at(t, 16, 16)), -128);
});
