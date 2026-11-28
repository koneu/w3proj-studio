import assert from "node:assert/strict";
import { test } from "node:test";
import { CORNER_FIELDS, cornerFields, cornerFieldsProblem, cornerFromFields, edgeMarkProblem, parseLayoutFacts, sameFields, uncoveredCorners, type CornerFields } from "./defaultcorner";
import { parseW3e, w3eVersionProblem, writeW3e, type Terrain } from "./w3e";
import { w3eFromText, w3eToText } from "./w3etext";
import { readFixture } from "../testhelpers/testutil";

const miniMap = () => parseW3e(w3eFromText(readFixture("mini-map", "map", "war3map.w3e.txt")));

/** Every field away from 0 and the default, version 12 (texture past 15, texture bits). */
const ODD: CornerFields = { height: -300, water: 77, waterBits: 1, texture: 40, textureBits: 5, variation: 17, cliffVariation: 6, cliffTexture: 14, layer: 13, flags: 9 };

test("a corner's fields go to the corner the file reads back and back again (every bit of each field)", () => {
  const t = miniMap();
  t.version = 12;
  t.groundTiles = Array.from({ length: 64 }, (_, i) => `L${String(i).padStart(3, "0")}`);
  for (const f of [ODD, { ...ODD, height: CORNER_FIELDS[0].min, water: CORNER_FIELDS[1].max, waterBits: 3 }, { ...ODD, height: CORNER_FIELDS[0].max, water: CORNER_FIELDS[1].min, flags: 6 }]) {
    t.corners[4] = cornerFromFields(f, t);
    const back = parseW3e(writeW3e(t));
    assert.deepEqual(cornerFields(back.corners[4]), f);
    // The world heights as parseW3e works them out, so the view draws the corner as a reopened map does.
    assert.deepEqual(back.corners[4], t.corners[4]);
  }
});

test("a default corner is refused out of its range, past the tile list, and for version 11 past 15 or with texture bits", () => {
  const t: Pick<Terrain, "version" | "groundTiles"> = { version: 12, groundTiles: Array.from({ length: 41 }, () => "Ldrt") };
  assert.equal(cornerFieldsProblem(ODD, t), null, "control: it fits version 12 with 41 tiles");
  assert.match(cornerFieldsProblem({ ...ODD, layer: 16 }, t) ?? "", /Cliff level must be a whole number from 0 to 15/);
  assert.match(cornerFieldsProblem({ ...ODD, variation: 1.5 }, t) ?? "", /Ground variation/);
  assert.match(cornerFieldsProblem({ ...ODD, height: NaN }, t) ?? "", /Height/);
  assert.match(cornerFieldsProblem({ ...ODD, texture: 41 }, t) ?? "", /slots 0 to 40, there is no slot 41/);
  assert.match(cornerFieldsProblem({ ...ODD, textureBits: 0 }, { ...t, version: 11 }) ?? "", /version 11 names ground tiles 0 to 15/);
  assert.match(cornerFieldsProblem({ ...ODD, texture: 3 }, { ...t, version: 11 }) ?? "", /version 11 has no texture bits/);
  assert.equal(cornerFieldsProblem({ ...ODD, texture: 3, textureBits: 0 }, { ...t, version: 11 }), null);
});

test("the corners in no subterrain, and terrain.json's facts", () => {
  // 4 × 3 corners, a rectangle over the two west columns of the south two rows.
  assert.deepEqual(uncoveredCorners(4, 3, [{ x: 0, y: 0, w: 2, h: 2 }]), [2, 3, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(uncoveredCorners(4, 3, [{ x: 0, y: 0, w: 4, h: 3 }]), []);
  assert.deepEqual(uncoveredCorners(2, 2, [{ x: 1, y: 1, w: 5, h: 5 }]), [0, 1, 2], "a rectangle reaching past the canvas is cut");
  const facts = parseLayoutFacts(JSON.stringify({ corners: [4, 3], defaultCorner: ODD, subterrains: [{ name: "a", x: 0, y: 0, w: 2, h: 2 }] }));
  assert.deepEqual(facts, { corners: [4, 3], defaultCorner: ODD, subterrains: [{ name: "a", x: 0, y: 0, w: 2, h: 2 }] });
  assert.ok(sameFields(facts.defaultCorner, ODD) && !sameFields(facts.defaultCorner, { ...ODD, flags: 1 }));
  assert.throws(() => parseLayoutFacts(JSON.stringify({ corners: [4, 3], defaultCorner: { ...ODD, layer: undefined }, subterrains: [] })), /defaultCorner is incomplete/);
  assert.throws(() => parseLayoutFacts("{"));
});

test("the save's map-edge marks: a default corner whose water bit they'd undo, or uncovered corners they mark unlike, is refused", () => {
  // 5 × 3 corners (4 × 2 tiles); camera bounds 1 tile in on every side: every tile is past the playable map, so the
  // save marks every corner but the top row and the right column (lib/terrain/w3e.ts markMapEdge).
  const t = { width: 5, height: 3 }, all = [1, 1, 1, 1], north = [10, 11, 12, 13, 14], f = { ...ODD, waterBits: 0 };
  assert.equal(edgeMarkProblem(t, all, north, f), null, "the top row: never marked");
  assert.match(edgeMarkProblem(t, all, north, { ...f, waterBits: 3 }) ?? "", /water bits 2, as they lie on or inside/);
  assert.match(edgeMarkProblem(t, all, [0, 5, 10], f) ?? "", /partly past the playable map and partly not/);
  assert.match(edgeMarkProblem(t, all, [0, 1, 5], f) ?? "", /water bits 1, as they lie past/);
  assert.equal(edgeMarkProblem(t, all, [0, 1, 5], { ...f, waterBits: 1 }), null);
  assert.equal(edgeMarkProblem(t, [0, 0, 0, 0], [0, 1, 5], f), null, "inside the playable map: unmarked");
  assert.equal(edgeMarkProblem(t, null, [0, 10], { ...f, waterBits: 1 }), null, "no camera bounds: the save marks nothing");
});

test("w3e version 11 to 12 and back gives the same bytes and text (the mini map's terrain); only the corner layout changes", () => {
  const text = readFixture("mini-map", "map", "war3map.w3e.txt");
  const bytes = w3eFromText(text), t = parseW3e(bytes);
  assert.equal(t.version, 11);
  assert.equal(w3eVersionProblem(t, 12), null);
  const up = writeW3e({ ...t, version: 12 });
  assert.equal(up.length - bytes.length, t.corners.length, "one byte more per corner");
  assert.deepEqual(parseW3e(up).corners, t.corners);
  assert.equal(w3eVersionProblem(parseW3e(up), 11), null);
  const down = writeW3e({ ...parseW3e(up), version: 11 });
  assert.deepEqual(down, bytes);
  assert.equal(w3eToText(down), text);
  // The text only changes in its first line.
  assert.equal(w3eToText(up), text.replace("W3E version 11", "W3E version 12"));
});

test("w3e version 12 to 11 is refused, naming why, where 11 can't hold the map", () => {
  const t = miniMap();
  t.version = 12;
  const refused = (change: (t: Terrain) => void, why: RegExp) => {
    const c = structuredClone(t);
    change(c);
    assert.match(w3eVersionProblem(c, 11) ?? "", why);
  };
  refused((c) => { c.groundTiles = Array.from({ length: 17 }, () => "Ldrt"); }, /17 ground tiles and version 11 holds 16/);
  refused((c) => { c.groundTiles = Array.from({ length: 17 }, () => "Ldrt"); c.corners[6].texture = 16; }, /17 ground tiles/);
  refused((c) => { c.corners[6].texture = 16; }, /corner 1, 1 has ground tile 16/);
  refused((c) => { c.corners[2].texExtra = 3; }, /corner 2, 0 has texture bits 3/);
  assert.match(w3eVersionProblem(t, 13) ?? "", /no w3e version 13/);
  // Control: 16 tiles and tile 15 fit.
  const fits = structuredClone(t);
  fits.groundTiles = Array.from({ length: 16 }, () => "Ldrt");
  fits.corners[6].texture = 15;
  assert.equal(w3eVersionProblem(fits, 11), null);
});
