import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_BUILD, NO_WALK, NO_WATER } from "../../lib/terrain/pathing";
import { drawnGroundTiles, floatingLevelAt, groundHeight, heightAt, type Corner, type Terrain } from "../../lib/terrain/w3e";
import * as aitools from "./aitools";
import { boundsOf, freeShapeOf, inFreeShape, groundKind, groupSkipped, pocketSpots, twinPlace, withTwin, replaceByType, entryLook, restoreEntry, replaceableBy, replaceableKinds, dress, followGround, groundSlot, heightColors, heightGrid, hiddenInPicture, lineSpots, paintCorners, paintPath, pathingColors, replacePlaced, roughenCorners, rowSpots, seededRandom, setCliffType, setWater, swapTiles, scatterSpots, sculptCorners, spotsAround, terrainSummary, textMap, viewOfArea, pointsOf } from "./aitools";
import { beyondPlayable, distanceToLine, isKeptClear, parseArea, playableArea } from "../../lib/terrain/area";
import { mulberry32 } from "../../lib/testhelpers/testutil";

/** Repeatable numbers in 0..1. */
const seeded = (seed = 1) => mulberry32(seed);
const box = { left: 0, bottom: 0, right: 1024, top: 1024 };

test("an area is a region by name, or a rectangle, or none", () => {
  const regions = [{ name: "Grove", left: 1, bottom: 2, right: 3, top: 4 }];
  assert.deepEqual(parseArea({ region: "grove" }, regions), regions[0]);
  assert.deepEqual(parseArea({ left: 0, bottom: 0, right: 8, top: 8 }, regions), { left: 0, bottom: 0, right: 8, top: 8 });
  assert.equal(parseArea({}, regions), null);
  assert.throws(() => parseArea({ region: "Nowhere" }, regions), /no region/);
  assert.throws(() => parseArea({ left: 0 }, regions), /all of left/);
  assert.throws(() => parseArea({ left: 9, bottom: 0, right: 1, top: 8 }, regions), /below right/);
});

test("scattered spots stay inside, sit on the pathing grid and spread over the area", () => {
  const spots = scatterSpots(box, 128, "box", seeded());
  assert.ok(spots.length > 40, `${spots.length}`);
  for (const s of spots) {
    assert.ok(s.x >= 0 && s.x <= 1024 && s.y >= 0 && s.y <= 1024);
    assert.equal(s.x % 32, 0);
    assert.equal(s.y % 32, 0);
  }
  assert.ok(spots.some((s) => s.x < 256 && s.y < 256) && spots.some((s) => s.x > 768 && s.y > 768));
});

test("an ellipse has no corners and thins out at its edge", () => {
  const spots = scatterSpots(box, 64, "ellipse", seeded());
  const r = (s: { x: number; y: number }) => Math.hypot(s.x - 512, s.y - 512) / 512;
  assert.ok(spots.every((s) => r(s) <= 1));
  const density = (a: number, b: number) => spots.filter((s) => r(s) >= a && r(s) < b).length / (b * b - a * a);
  assert.ok(density(0.85, 1) < density(0, 0.5) / 2);
});

const tree = { numVar: 5, randScale: true, minScale: 0.8, maxScale: 1.2, fixedRot: null };

/** 16 × 16 tiles from (0, 0), flat at level 2, height 0. */
function field(): Terrain {
  const c = { height: 0, water: 0, texture: 0, variation: 0, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0 } as Corner;
  return { tileset: "A", groundTiles: ["Adrt", "Agrs"], width: 17, height: 17, offsetX: 0, offsetY: 0, corners: Array.from({ length: 289 }, () => ({ ...c })) } as unknown as Terrain;
}
const hill = { left: 0, bottom: 0, right: 2048, top: 2048 };
const at = (t: Terrain, x: number, y: number) => groundHeight(t.corners[y * t.width + x]);

test("a hill is highest in the middle and fades to nothing, so it has no step", () => {
  const t = field();
  const changed = sculptCorners(t, hill, "ellipse", "raise", 100);
  assert.equal(at(t, 8, 8), 100);
  assert.equal(at(t, 0, 0), 0);
  assert.equal(at(t, 0, 8), 0, "the edge itself");
  assert.ok(at(t, 4, 8) > 30 && at(t, 4, 8) < 70);
  for (let x = 0; x < 16; x++) assert.ok(Math.abs(at(t, x + 1, 8) - at(t, x, 8)) < 25, "steep steps would need a cliff");
  assert.ok(changed.length > 100 && changed.includes(8 * 17 + 8));
});

test("lowering, flattening and smoothing", () => {
  const t = field();
  sculptCorners(t, hill, "ellipse", "lower", 50);
  assert.equal(at(t, 8, 8), -50);
  sculptCorners(t, hill, "ellipse", "flatten", 0);
  assert.equal(at(t, 8, 8), 0);
  const bumpy = field();
  bumpy.corners[8 * 17 + 8].rawHeight += 400;
  sculptCorners(bumpy, hill, "ellipse", "smooth", undefined);
  assert.ok(at(bumpy, 8, 8) < 20, "a spike goes");
});

/** A field whose ground is `raw` (the stored word) everywhere. */
function fieldAt(raw: number): Terrain {
  const t = field();
  for (const c of t.corners) { c.rawHeight = raw; c.height = (raw - 0x2000) / 4; }
  return t;
}
const same = (t: Terrain) => JSON.stringify(t.corners);

test("a tool's ground past the stored word is refused whole, with nothing changed, not cut off there", () => {
  const top = fieldAt(0x7fff - 40), bottom = fieldAt(-0x8000 + 40);
  const cases: [string, Terrain, (t: Terrain) => unknown][] = [
    ["raise", top, (t) => sculptCorners(t, hill, "ellipse", "raise", 100)],
    ["lower", bottom, (t) => sculptCorners(t, hill, "ellipse", "lower", 100)],
    ["flatten above", field(), (t) => sculptCorners(t, hill, "ellipse", "flatten", 7000)],
    ["flatten below", field(), (t) => sculptCorners(t, hill, "box", "flatten", -20000)],
    ["roughen", top, (t) => roughenCorners(t, hill, "box", 1000, seeded())],
    ["lake", bottom, (t) => setWater(t, hill, "ellipse", "lake", [])],
  ];
  for (const [what, t, edit] of cases) {
    const was = same(t);
    assert.throws(() => edit(t), /^Error: Not done: the ground at \d+ corners? would go past the lowest or highest ground height a map can store \(-10240 to 6143\.75/, what);
    assert.equal(same(t), was, `${what}: nothing changed`);
  }
  // Up to the word's end is fine.
  const t = field();
  sculptCorners(t, hill, "box", "flatten", 6143.75);
  assert.equal(at(t, 8, 8), 6143.75);
});

test("a levelled path whose ground would pass the stored word is refused whole", () => {
  // Column 8 on cliff level 15, column 9 on level 0, both high: levelling column 9 towards the path between them
  // would lift it past 6143.75.
  const t = fieldAt(0x2000 + 6100 * 4);
  for (let y = 0; y < 17; y++) { t.corners[y * 17 + 8].layer = 15; t.corners[y * 17 + 9].layer = 0; }
  for (const c of t.corners) c.height = (c.rawHeight - 0x2000) / 4 + (c.layer - 2) * 128;
  const was = same(t);
  assert.throws(() => paintPath(t, [[8 * 128 + 64, 0], [8 * 128 + 64, 2048]], 256, 1, 0, true, seeded()), /Not done: the ground at \d+ corners/);
  assert.equal(same(t), was);
});

test("smoothing doesn't pull heights across a cliff", () => {
  const t = field();
  for (let y = 0; y < 17; y++) for (let x = 9; x < 17; x++) { t.corners[y * 17 + x].layer = 4; t.corners[y * 17 + x].rawHeight += 400; }
  sculptCorners(t, hill, "ellipse", "smooth", undefined);
  assert.equal(at(t, 8, 8), 0);
});

test("the map's boundary stays as it is", () => {
  const t = field();
  t.corners[8 * 17 + 8].boundary = true;
  sculptCorners(t, hill, "ellipse", "raise", 100);
  assert.equal(at(t, 8, 8), 0);
  assert.ok(at(t, 7, 8) > 0, "control: its neighbour is raised");
});

test("a seed repeats a painted patch, tile variations included", () => {
  const paint = (seed: number) => { const t = field(); paintCorners(t, hill, "ellipse", 1, 0.3, seededRandom(seed)); return t.corners.map((c) => [c.texture, c.variation]); };
  assert.deepEqual(paint(5), paint(5));
  assert.notDeepEqual(paint(5), paint(6));
});

test("painting a patch: its middle is solid and its edge frays", () => {
  const t = field();
  const changed = paintCorners(t, hill, "ellipse", 1, 0.4, seeded());
  assert.equal(t.corners[8 * 17 + 8].texture, 1);
  assert.equal(t.corners[8 * 17 + 7].texture, 1);
  assert.equal(t.corners[0].texture, 0);
  const n = t.corners.filter((c) => c.texture === 1).length;
  assert.equal(changed.length, n);
  const solid = field();
  assert.ok(paintCorners(solid, hill, "ellipse", 1, 0, seeded()).length > n, "edge 0 paints all of it");
  assert.equal(paintCorners(solid, hill, "ellipse", 1, 0, seeded()).length, 0, "what has the tile doesn't change");
});

test("a tile not in the map's list gets a slot, while there's room", () => {
  const t = field();
  const own = [t.customTilesets, t.customTilesetsRaw];
  assert.equal(groundSlot(t, "Agrs"), 1);
  assert.deepEqual(t.groundTiles, ["Adrt", "Agrs"], "a tile it has changes nothing");
  assert.deepEqual([t.customTilesets, t.customTilesetsRaw], own);
  assert.equal(groundSlot(t, "Lgrs"), 2);
  assert.deepEqual([t.customTilesets, t.customTilesetsRaw], [true, 1]);
  // A version 11 file's corner holds 4 bits: 16 tiles. A version 12's holds 6: 64, the World Editor's limit too.
  const sixteen = () => Array.from({ length: 16 }, (_, i) => `T${i}`);
  t.version = 11;
  t.groundTiles = sixteen();
  assert.throws(() => groundSlot(t, "Lgrs"), /already has 16/);
  t.version = 12;
  t.groundTiles = sixteen();
  assert.equal(groundSlot(t, "Lgrs"), 16);
  t.groundTiles = Array.from({ length: 64 }, (_, i) => `T${i}`);
  assert.throws(() => groundSlot(t, "Lgrs"), /already has 64/);
});

test("custom tilesets 0: the paint tools' slot is the one drawn as the tile (the tileset's own list, not the file's)", () => {
  // The we-spec map custom-tilesets-rev6-0: the file's list the own one reversed, drawn as the own one.
  const own = ["Ldrt", "Ldro", "Ldrg", "Lrok", "Lgrs", "Lgrd"];
  const rev6 = () => { const t = field(); t.tileset = "L"; t.groundTiles = [...own].reverse(); t.customTilesetsRaw = 0; t.customTilesets = false; return t; };
  for (const tile of own) {
    const t = rev6(), slot = groundSlot(t, tile, [], own);
    assert.equal(drawnGroundTiles(t, own)[slot], tile, `${tile}: the slot painted is drawn as ${tile}`);
    assert.deepEqual([t.groundTiles, t.customTilesetsRaw], [[...own].reverse(), 0], "a tile drawn already changes nothing");
  }
  // few3 (Lgrs Lrok Ldrt, drawn Ldrt Ldro Ldrg): Lgrs is in the file's list but no slot is drawn with it. It is the
  // own list's fifth: the list grows with the own tiles up to it, the flag stays 0 (the World Editor's slot 4).
  const few = field();
  Object.assign(few, { tileset: "L", groundTiles: ["Lgrs", "Lrok", "Ldrt"], customTilesetsRaw: 0, customTilesets: false });
  const before = drawnGroundTiles(few, own);
  const slot = groundSlot(few, "Lgrs", [], own);
  assert.equal(slot, 4);
  assert.deepEqual(drawnGroundTiles(few, own).slice(0, 3), before, "the other slots keep their look");
  assert.deepEqual([few.groundTiles, few.customTilesetsRaw], [["Lgrs", "Lrok", "Ldrt", "Lrok", "Lgrs"], 0]);
  // painted with it: the corners are drawn as the tile asked
  paintCorners(few, hill, "box", slot, 0, seeded());
  assert.equal(drawnGroundTiles(few, own)[few.corners[8 * 17 + 8].texture], "Lgrs");
  // A tile not of the tileset: the file's list becomes the one drawn, then the tile is added (the flag 1), each slot
  // drawn as before.
  const other = rev6(), was = drawnGroundTiles(other, own);
  const snow = groundSlot(other, "Wsnw", [], own);
  assert.deepEqual([snow, other.customTilesetsRaw, drawnGroundTiles(other, own)], [6, 1, [...was, "Wsnw"]]);
  // The cliff type tools look the tile up the same way: Ldrt's cliff on a map whose file's list lacks Ldrt but whose
  // slot 0 is drawn with it adds no tile, and the flag stays 0.
  const cliffy = field();
  Object.assign(cliffy, { tileset: "L", groundTiles: ["Lgrd", "Lgrs", "Lrok"], cliffTiles: ["CLgr"], customTilesetsRaw: 0, customTilesets: false });
  for (const c of cliffy.corners.slice(0, 17 * 4)) c.layer = 3;
  setCliffType(cliffy, hill, "box", "Ldrt", [{ cliffID: "CLdi", groundTile: "Ldrt" }, { cliffID: "CLgr", groundTile: "Lgrs" }], own);
  assert.deepEqual([cliffy.groundTiles, cliffy.customTilesetsRaw, cliffy.cliffTiles], [["Lgrd", "Lgrs", "Lrok"], 0, ["CLgr", "CLdi"]]);
  assert.deepEqual(drawnGroundTiles(cliffy, own), ["Ldrt", "Ldro", "Ldrg"], "drawn as before");
  // With the flag set the file's list counts, as before.
  const set = rev6();
  set.customTilesetsRaw = 1;
  assert.equal(groundSlot(set, "Ldrt", [], own), 5);
});

test("the AI cliff tool takes a third cliff type, and refuses one a corner can't name", () => {
  const own = ["Ldrt", "Ldro", "Ldrg", "Lrok", "Lgrs", "Lgrd"];
  const kinds = [{ cliffID: "CLdi", groundTile: "Ldrt" }, { cliffID: "CLgr", groundTile: "Lgrs" }, { cliffID: "CAdi", groundTile: "Adrt" },
    ...Array.from({ length: 14 }, (_, i) => ({ cliffID: `C${String(i).padStart(3, "0")}`, groundTile: `G${String(i).padStart(3, "0")}` }))];
  const cliffy = (cliffTiles: string[]) => {
    const t = field();
    Object.assign(t, { tileset: "L", groundTiles: [...own], cliffTiles, customTilesetsRaw: 0, customTilesets: false });
    for (const c of t.corners.slice(0, 17 * 4)) c.layer = 3;
    return t;
  };
  const three = cliffy(["CLdi", "CLgr"]);
  const changed = setCliffType(three, hill, "box", "Adrt", kinds, own);
  assert.deepEqual(three.cliffTiles, ["CLdi", "CLgr", "CAdi"]);
  assert.ok(changed.length && changed.every((i) => three.corners[i].cliffTexture === 2), "the corners got number 2");
  // A full list (15) can't take CAdi; a list where Adrt's cliff is the 16th can't paint it.
  const fifteen = kinds.slice(3, 17).map((k) => k.cliffID);
  assert.throws(() => setCliffType(cliffy(["CLdi", ...fifteen]), hill, "box", "Adrt", kinds, own), /cliff list is full \(15 entries/);
  assert.throws(() => setCliffType(cliffy(["CLdi", ...fifteen, "CAdi"]), hill, "box", "Adrt", kinds, own), /entry 15 of the map's cliff list/);
});

test("objects near the change follow the ground, except doodads with a fixed height", () => {
  const t = field();
  const changed = sculptCorners(t, hill, "ellipse", "raise", 100);
  const on = { position: [1024, 1024, 0] }, fixed = { position: [1024, 1024, 0], flags: 6 }, far = { position: [9000, 9000, 7] };
  assert.equal(followGround([on, fixed, far], t, changed, true), 1);
  assert.equal(on.position[2], heightAt(t, 1024, 1024));
  assert.equal(fixed.position[2], 0);
  assert.equal(far.position[2], 7);
  const unit = { position: [1024, 1024, 0], flags: 6 };
  assert.equal(followGround([unit], t, changed, false), 1, "the flag is a doodad's");
  assert.equal(followGround([on], t, [], true), 0);
});

test("a floating doodad follows the edited ground onto the water, a plain one onto the bed", () => {
  const t = field();
  const changed = setWater(t, hill, "ellipse", "lake", []);
  const pad = { id: "ZPlp", position: [1024, 1024, 0] }, plant = { id: "ZPfw", position: [1024, 1024, 0] };
  const floats = (id: string) => id === "ZPlp";
  assert.equal(followGround([pad, plant], t, changed, true, floats), 2);
  const water = floatingLevelAt(t, 1024, 1024);
  assert.ok(water !== null && water > heightAt(t, 1024, 1024), "the lake has water over its bed there");
  assert.equal(pad.position[2], water, "on the water");
  assert.equal(plant.position[2], heightAt(t, 1024, 1024), "on the bed");
  // Units never float by this rule, whatever their id.
  const unit = { id: "ZPlp", position: [1024, 1024, 0] };
  followGround([unit], t, changed, false, floats);
  assert.equal(unit.position[2], heightAt(t, 1024, 1024));
});

test("the height grid has north first and stays small", () => {
  const t = field();
  sculptCorners(t, hill, "ellipse", "raise", 100);
  const small = heightGrid(t, { left: 0, bottom: 0, right: 512, top: 1024 });
  assert.equal(small.rows.length, 9);
  assert.equal(small.rows[0].length, 5);
  assert.equal(small.rows[0][4], Math.round(heightAt(t, 512, 1024)));
  assert.equal(small.rows[8][0], 0);
  assert.ok(heightGrid({ ...t }, { left: 0, bottom: 0, right: 12800, top: 12800 }).cellSize === 512);
});

test("height colours run from blue to red, with lines between levels", () => {
  const t = field();
  sculptCorners(t, hill, "ellipse", "raise", 100);
  const { rgba, width, height } = heightColors(t);
  assert.deepEqual([width, height, rgba.length], [64, 64, 64 * 64 * 4]);
  const px = (x: number, y: number) => [...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  assert.ok(px(1, 1)[2] > px(1, 1)[0], "low is blue");
  assert.ok(px(32, 32)[0] > px(32, 32)[2], "high is red");
  assert.ok(Array.from({ length: 64 }, (_, x) => px(x, 32)).some((p) => p[0] === 0 && p[3] === 220), "a line crosses the slope");
});

test("the playable area comes from the map's border, and leaving it is said", () => {
  const t = { offsetX: -4096, offsetY: -4096, width: 65, height: 65 };
  const p = playableArea({ cameraComplements: [6, 6, 4, 8] }, t);
  assert.deepEqual(p, { left: -3328, right: 3328, bottom: -3584, top: 3072 });
  assert.equal(beyondPlayable({ left: 0, bottom: 0, right: 100, top: 100 }, p), null);
  assert.match(beyondPlayable({ left: -3500, bottom: 0, right: 100, top: 3200 }, p) ?? "", /west and north/);
});

test("keep-clear places: areas, and lines with a width", () => {
  assert.equal(distanceToLine(5, 3, [[0, 0], [10, 0]]), 3);
  assert.equal(distanceToLine(13, 4, [[0, 0], [10, 0]]), 5);
  assert.equal(distanceToLine(1, 1, [[1, 1]]), 0);
  const keep = [{ left: 0, bottom: 0, right: 10, top: 10 }, { points: [[100, 0], [200, 0]] as [number, number][], width: 40 }];
  assert.equal(isKeptClear(5, 5, keep), true);
  assert.equal(isKeptClear(150, 19, keep), true);
  assert.equal(isKeptClear(150, 21, keep), false);
});

test("a path paints along its line, frays at its sides and ends, and leaves the rest", () => {
  const t = field();
  const changed = paintPath(t, [[256, 1024], [1792, 1024]], 256, 1, 0.5, false, seeded());
  assert.equal(t.corners[8 * 17 + 8].texture, 1);
  assert.equal(t.corners[2 * 17 + 8].texture, 0);
  assert.equal(t.corners[0].texture, 0);
  assert.ok(changed.includes(8 * 17 + 8));
  assert.ok(changed.length > 8 && changed.length < 40);
  const hard = field();
  assert.ok(paintPath(hard, [[256, 1024], [1792, 1024]], 256, 1, 0, false, seeded()).length > changed.length, "fraying leaves out some of what a hard edge paints");
});

test("a thin path stays in one piece, whatever the fraying does", () => {
  const t = field();
  paintPath(t, [[100, 180], [1900, 1770]], 90, 1, 1, false, () => 0.99);
  for (let n = 0; n <= 40; n++) {
    const x = Math.round((100 + 45 * n) / 128), y = Math.round((180 + 39.75 * n) / 128);
    assert.equal(t.corners[y * 17 + x].texture, 1, `${x},${y}`);
  }
});

test("a thin path's line far off the map costs no more than its part on the map", () => {
  const t = field();
  const started = performance.now();
  paintPath(t, [[0, 1000], [1e11, 1000]], 90, 1, 1, false, () => 0.99);
  assert.ok(performance.now() - started < 1000, "not stepped 32 units at a time past the map");
  // On the map it's still in one piece.
  for (let x = 0; x < 17; x++) assert.equal(t.corners[8 * 17 + x].texture, 1, `${x}`);
});

test("a line's points are finite numbers: a path to Infinity is refused, not painted over the whole map", () => {
  assert.deepEqual(pointsOf([[0, 0], [10, 5]]), [[0, 0], [10, 5]]);
  for (const bad of [[[0, 0], [Infinity, 0]], [[0, 0], [0, NaN]], [[0, 0]], [[0, 0], [1]], "x"]) assert.throws(() => pointsOf(bad), /at least two/, JSON.stringify(bad));
});

test("rows, lines and scatters too many to place are refused before they're made", () => {
  assert.throws(() => rowSpots({ left: 0, bottom: 0, right: 1500, top: 1500 }, 1, 1, 0, seededRandom(1)), /spots/);
  assert.throws(() => rowSpots({ left: 0, bottom: 0, right: 1e12, top: 1e12 }, 64, 64, 0, seededRandom(1)), /spots/);
  assert.throws(() => lineSpots([0, 0], [2e6, 0], 1, 0), /spots/);
  assert.throws(() => lineSpots([0, 0], [1e300, 0], 64, 0), /spots/);
  // A scatter is walked only where the map is: an area far past it costs what the map does.
  const map = { left: 0, bottom: 0, right: 4096, top: 4096 };
  const spots = scatterSpots({ left: -1e5, bottom: -1e5, right: 1e5, top: 1e5 }, 64, "box", seededRandom(1), map);
  assert.ok(spots.length > 3000 && spots.length < 6000, `${spots.length}`);
  assert.ok(spots.every((s) => s.x >= -192 && s.x <= 4096 + 192 && s.y >= -192 && s.y <= 4096 + 192), "within a few spacings of the map");
  // Inside the map the walk is the same as without it.
  assert.deepEqual(scatterSpots(box, 96, "ellipse", seededRandom(3), map), scatterSpots(box, 96, "ellipse", seededRandom(3)));
});

test("a seed repeats a layout, and another seed doesn't", () => {
  const spots = (seed: number) => scatterSpots(box, 96, "ellipse", seededRandom(seed));
  assert.deepEqual(spots(7), spots(7));
  assert.notDeepEqual(spots(7), spots(8));
  const r = seededRandom(1), all = Array.from({ length: 1000 }, r);
  assert.ok(all.every((v) => v >= 0 && v < 1) && Math.abs(all.reduce((a, b) => a + b) / 1000 - 0.5) < 0.05);
});

test("rows cover an area evenly, stay in it, and can be loosened", () => {
  const spots = rowSpots({ left: 0, bottom: 0, right: 400, top: 200 }, 100, 100, 0, seededRandom(1));
  assert.deepEqual(spots.map((s) => [s.x, s.y]), [[50, 50], [150, 50], [250, 50], [350, 50], [50, 150], [150, 150], [250, 150], [350, 150]]);
  const loose = rowSpots({ left: 0, bottom: 0, right: 400, top: 200 }, 100, 100, 10, seededRandom(1));
  assert.ok(loose.every((s, i) => Math.abs(s.x - spots[i].x) <= 10) && loose.some((s, i) => s.x !== spots[i].x));
});

test("the pathing picture tells free, cliffs, water, what stands there and destructables apart", () => {
  const free = 0x40, cliff = 0x40 | 0x02, water = 0;
  const rgba = pathingColors(new Uint8Array([free, cliff, water, free, free]), new Uint8Array([0, 0, 0, 1, 1]), new Uint8Array([0, 0, 0, 0, 1]));
  const px = (i: number) => [...rgba.slice(i * 4, i * 4 + 4)];
  assert.equal(px(0)[3], 0);
  assert.deepEqual(px(1), [230, 30, 30, 170]);
  assert.deepEqual(px(2), [60, 150, 255, 90]);
  assert.deepEqual(px(3), [255, 150, 0, 170]);
  assert.deepEqual(px(4), [170, 70, 230, 170], "a tree shows as what it is");
  const doodad = pathingColors(new Uint8Array([cliff]), new Uint8Array([1]), new Uint8Array([0]));
  assert.deepEqual([...doodad.slice(0, 4)], [255, 150, 0, 170], "a doodad is in the pathing map too, and still shows as standing there");
});

test("a flattened path levels the ground across it towards its middle", () => {
  const t = field();
  for (let i = 8 * 17; i < 9 * 17; i++) t.corners[i].rawHeight += 400;
  const crown = at(t, 8, 8);
  paintPath(t, [[0, 896], [2048, 896]], 512, 1, 0, true, seeded());
  assert.ok(at(t, 8, 8) < crown, "a bump beside the line is brought down");
  assert.equal(t.corners[0].rawHeight, 0x2000);
});

test("a tileset change swaps the tileset's own tiles, slot by slot, and keeps others", () => {
  const got = swapTiles(["Ldrt", "Lgrs", "Vcbp", "Lrok"], ["Ldrt", "Lrok", "Lgrs", "Lgrd"], ["Fdrt", "Frok", "Fgrs", "Fgrd"]);
  assert.deepEqual(got.tiles, ["Fdrt", "Frok", "Vcbp", "Fgrs"]);
  assert.deepEqual(got.kept, ["Vcbp"]);
});

test("a tile that stays doesn't get a second slot when a tileset changes", () => {
  const { tiles, kept } = swapTiles(["Ldrt", "Lgrs", "Alvd", "Lrok"], ["Ldrt", "Lgrs", "Lrok"], ["Alvd", "Adrt", "Agrs", "Arok"]);
  assert.deepEqual(kept, ["Alvd"]);
  assert.equal(new Set(tiles).size, tiles.length, tiles.join());
  assert.equal(tiles[2], "Alvd", "it stays in its slot");
});

test("a tileset with fewer tiles repeats its last, so no slot is lost", () => {
  assert.deepEqual(swapTiles(["A", "B", "C"], ["A", "B", "C"], ["X", "Y"]).tiles, ["X", "Y", "Y"]);
});

test("objects swap types where they stand, in an area if given", () => {
  const list = [
    { id: "LTlt", position: [0, 0, 5], variation: 7, skinId: "LTlt" },
    { id: "LTlt", position: [900, 0, 5], variation: 1 },
    { id: "ARrk", position: [0, 0, 5] },
  ];
  assert.equal(replacePlaced(list, { LTlt: "FTtw" }, { left: -10, bottom: -10, right: 10, top: 10 }, () => 4), 1);
  assert.deepEqual(list[0], { id: "FTtw", position: [0, 0, 5], variation: 3, skinId: "FTtw" });
  assert.equal(list[1].id, "LTlt");
  assert.equal(replacePlaced(list, { LTlt: "FTtw" }, null, () => 4), 1);
  assert.equal(list[1].variation, 1);
  assert.equal("skinId" in list[1], false);
  assert.equal(list[2].id, "ARrk");
});

test("a replace follows the new kind's life: barrel to destructable and back, units untouched", () => {
  const kinds: Record<string, string> = { LTbr: "w3d", LTcr: "w3b", hfoo: "w3u", hpea: "w3u" };
  const kindOf = (id: string) => kinds[id];
  const list: { id: string; position: number[]; life?: number }[] = [{ id: "LTbr", position: [0, 0, 0], life: 255 }, { id: "LTcr", position: [1, 0, 0], life: 50 }, { id: "hfoo", position: [2, 0, 0] }];
  assert.equal(replacePlaced(list, { LTbr: "LTcr" }, null, () => 1, kindOf), 1);
  assert.equal(list[0].life, 100);
  assert.equal(replacePlaced(list, { LTcr: "LTbr" }, null, () => 1, kindOf), 2);
  assert.deepEqual(list.map((e) => e.life), [255, 255, undefined]);
  assert.equal(replacePlaced(list, { hfoo: "hpea" }, null, () => 1, kindOf), 1);
  assert.equal(list[2].life, undefined);
  // Without the kind (control: the old behaviour) the life stays.
  const old = [{ id: "LTbr", position: [0, 0, 0], life: 255 }];
  replacePlaced(old, { LTbr: "LTcr" }, null, () => 1);
  assert.equal(old[0].life, 255);
});

test("a picture can leave things out, water with its shoreline", () => {
  assert.deepEqual(hiddenInPicture(undefined), { groups: [], water: false });
  assert.deepEqual(hiddenInPicture(["doodads", "units"]), { groups: ["doodads", "units"], water: false });
  assert.deepEqual(hiddenInPicture(["water"]), { groups: ["shoreline"], water: true });
  assert.throws(() => hiddenInPicture(["terrain"]), /hide lists any of/);
  assert.throws(() => hiddenInPicture("doodads"), /hide lists any of/);
});

test("a line's pieces fill it from end to end, so corners meet, and are turned along it", () => {
  const east = lineSpots([0, 0], [400, 0], 100, 90);
  assert.deepEqual(east.map((s) => s.x), [50, 150, 250, 350]);
  assert.ok(east.every((s) => s.facing === 90));
  assert.equal(lineSpots([0, 0], [0, 400], 100, 90)[0].facing, 180);
  assert.equal(lineSpots([0, 0], [-400, 0], 100, 90)[0].facing, 270);
  assert.equal(lineSpots([0, 0], [10, 0], 100, 0).length, 1, "at least one");
  assert.equal(lineSpots([0, 0], [1000, 0], 190, 90).length, 6, "1000 / 190: rather a little overlap than gaps");
});

test("looking for room goes outwards, on the pathing grid", () => {
  const spots = spotsAround(320, 320);
  assert.ok(spots.every(([x, y]) => x % 32 === 0 && y % 32 === 0));
  const d = (s: [number, number]) => Math.hypot(s[0] - 320, s[1] - 320);
  assert.ok(d(spots[0]) < 50 && d(spots.at(-1)!) > 250);
});

test("a size range is used instead of the type's", () => {
  const e = { variation: 0, angle: 0, scale: [1, 1, 1] as [number, number, number] };
  dress(e, tree, { scaleRange: [0.3, 0.5] }, true, seeded());
  assert.ok(e.scale[0] >= 0.3 && e.scale[0] <= 0.5);
});

test("scattered things differ, within what their type allows", () => {
  const random = seeded();
  const made = Array.from({ length: 50 }, () => {
    const e = { variation: 0, angle: 0, scale: [1, 1, 1] as [number, number, number] };
    dress(e, tree, {}, true, random);
    return e;
  });
  assert.ok(new Set(made.map((e) => e.variation)).size > 2);
  assert.ok(made.every((e) => e.variation < 5 && e.scale[0] >= 0.8 && e.scale[0] <= 1.2 && e.scale[0] === e.scale[2]));
  assert.ok(new Set(made.map((e) => e.angle)).size > 40);
});

test("what's asked for wins, a type's fixed facing wins over that, and units don't vary by themselves", () => {
  const e = { variation: 0, angle: 0, scale: [1, 1, 1] as [number, number, number] };
  dress(e, tree, { variation: 3, facing: 180, scale: 2 }, true, seeded());
  assert.deepEqual(e, { variation: 3, angle: Math.PI, scale: [2, 2, 2] });
  // A variation the type hasn't got is refused, not moved to its last one (decision 2026-11-15), and nothing changes.
  for (const variation of [9, 5, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => dress(e, tree, { variation, facing: 0 }, true, seeded()), /variation goes from 0 to 4/);
    assert.deepEqual(e, { variation: 3, angle: Math.PI, scale: [2, 2, 2] });
  }
  dress(e, { ...tree, fixedRot: 90 }, { facing: 180 }, true, seeded());
  assert.equal(e.angle, Math.PI / 2);
  const unit = { variation: 0, angle: 1, scale: [1, 1, 1] as [number, number, number] };
  dress(unit, tree, {}, false, seeded());
  assert.deepEqual(unit, { variation: 0, angle: 1, scale: [1, 1, 1] });
});

/** 8 × 8 tiles from (0, 0); pathing cells are 32 wide, row 0 in the south. */
function ground(edit: (cell: (tx: number, ty: number, flags: number) => void) => void) {
  const c = { height: 100, water: 0, texture: 0, layer: 2, ramp: false, blight: false, hasWater: false } as Corner;
  const t = { tileset: "A", groundTiles: ["Adrt", "Agrs"], width: 9, height: 9, offsetX: 0, offsetY: 0, corners: Array.from({ length: 81 }, () => ({ ...c })) } as unknown as Terrain;
  const p = { width: 32, height: 32, cells: new Uint8Array(32 * 32).fill(NO_WATER) };
  edit((tx, ty, flags) => { for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) p.cells[(ty * 4 + y) * 32 + tx * 4 + x] = flags; });
  return { t, p };
}

test("the text map has north on top and tells ground, water and blocked apart", () => {
  const { t, p } = ground((tile) => {
    tile(0, 7, NO_WATER | NO_WALK);
    tile(7, 0, 0);
    tile(1, 0, NO_WATER | NO_BUILD);
  });
  const map = textMap(t, p, { left: 0, bottom: 0, right: 1024, top: 1024 });
  assert.equal(map.rows.length, 8);
  assert.equal(map.rows[0], "#.......");
  assert.equal(map.rows[7], ".,.....~");
  assert.deepEqual([map.left, map.top, map.cellSize], [0, 1024, 128]);
});

test("one blocked cell is enough to show: a tree is that small", () => {
  const { t, p } = ground(() => {});
  p.cells[33] = NO_WATER | NO_WALK;
  const map = textMap(t, p, { left: 0, bottom: 0, right: 1024, top: 1024 });
  assert.equal(map.rows[7], "#.......");
  assert.equal(map.rows[6], "........");
});

test("a big area stays a small map", () => {
  const { t, p } = ground(() => {});
  const wide = { ...t, width: 513, offsetX: -8192, offsetY: -8192 } as Terrain;
  const map = textMap(wide, { ...p, width: 512, height: 512, cells: new Uint8Array(512 * 512).fill(NO_WATER) }, { left: -8192, bottom: -8192, right: 8192, top: 8192 });
  assert.ok(map.rows.length <= 64 && map.rows[0].length <= 64, `${map.rows.length}`);
  assert.equal(map.cellSize, 256);
});

test("the summary counts what's inside only", () => {
  const { t, p } = ground(() => {});
  t.corners[0].height = 300;
  t.corners[1].texture = 1;
  t.corners[10].hasWater = true;
  t.corners[10].water = 200;
  t.corners[80].layer = 5;
  const got = terrainSummary(t, p, { left: 0, bottom: 0, right: 128, top: 128 });
  assert.deepEqual(got.height, { lowest: 100, highest: 300 });
  assert.deepEqual(got.cliffLevels, [2]);
  assert.equal(got.percent.water, 25);
  assert.deepEqual(got.groundTiles, [{ id: "Adrt", percent: 75 }, { id: "Agrs", percent: 25 }]);
  assert.throws(() => terrainSummary(t, p, { left: 9000, bottom: 9000, right: 9500, top: 9500 }), /outside/);
});

test("the summary names tiles as drawn: with the custom tilesets flag 0 by the tileset's own list", () => {
  const { t, p } = ground(() => {});
  t.corners[1].texture = 1;
  const area = { left: 0, bottom: 0, right: 128, top: 128 };
  // The file says Adrt, Agrs; the tileset's own list (with the flag 0 what each slot is drawn with) Agrs, Avin.
  t.customTilesetsRaw = 0;
  assert.deepEqual(terrainSummary(t, p, area, ["Agrs", "Avin"]).groundTiles, [{ id: "Agrs", percent: 75 }, { id: "Avin", percent: 25 }]);
  t.customTilesetsRaw = 1;
  assert.deepEqual(terrainSummary(t, p, area, ["Agrs", "Avin"]).groundTiles, [{ id: "Adrt", percent: 75 }, { id: "Agrs", percent: 25 }], "control: the flag set, the file's");
});

test("the camera for an area looks at its middle, with room around it", () => {
  const v = viewOfArea({ left: 0, bottom: 0, right: 2000, top: 1000 }, 40, 2, Math.PI / 2, "top");
  assert.deepEqual(v.target, [1000, 500, 40]);
  assert.ok(Math.abs(v.distance - 600) < 0.001);
  assert.ok(v.pitch > viewOfArea(box, 0, 1, 1, "angled").pitch && viewOfArea(box, 0, 1, 1, "angled").pitch > viewOfArea(box, 0, 1, 1, "low").pitch);
  assert.equal(viewOfArea({ left: 0, bottom: 0, right: 1, top: 1 }, 0, 1, 1, "top").distance, 400);
});

test("a selection is offered what it can become", () => {
  assert.deepEqual(replaceableKinds(["w3d"]), ["w3d", "w3b"]);
  assert.deepEqual(replaceableKinds(["w3b"]), ["w3b", "w3d"], "trees open on destructables");
  assert.deepEqual(replaceableKinds(["w3b", "w3d"]), ["w3b", "w3d"]);
  assert.deepEqual(replaceableKinds(["w3u"]), ["w3u"]);
  assert.deepEqual(replaceableKinds(["w3t"]), ["w3t"]);
  assert.deepEqual(replaceableKinds(["w3u", "w3d"]).sort(), ["w3b", "w3d", "w3u"]);
  assert.equal(replaceableBy("w3d", "w3b"), true, "a tree can become a destructable");
  assert.equal(replaceableBy("w3u", "w3d"), false, "a unit can't become a doodad: they're in different files");
  assert.equal(replaceableBy("w3t", "w3u"), false);
});

test("a replace's snapshot restores the whole entry: life, scale and flags come back exactly", () => {
  const kinds: Record<string, string> = { LTbr: "w3d", LTcr: "w3b" };
  const kindOf = (id: string) => kinds[id];
  const list: { id: string; skinId?: string; position: number[]; life?: number; scale?: number[]; flags?: number; extra?: number }[] = [
    { id: "LTbr", skinId: "LTbr", position: [1, 2, 3], life: 255, scale: [1, 1, 1], flags: 2 },
    { id: "LTcr", skinId: "LTcr", position: [4, 5, 6], life: 100, scale: [2, 2, 2] },
  ];
  const start = structuredClone(list);
  const before = list.map(entryLook);
  replacePlaced(list, { LTbr: "LTcr", LTcr: "LTbr" }, null, () => 1, kindOf);
  list[0].scale = [3, 3, 3]; list[0].flags = 7; list[1].extra = 1;
  assert.notDeepEqual(list, start);
  list.forEach((e, i) => restoreEntry(e, before[i]));
  assert.deepEqual(list, start);
  // Control: restoring only id, skinId and variation (the old undo) leaves the life changed.
  const old = structuredClone(start);
  replacePlaced(old, { LTbr: "LTcr" }, null, () => 1, kindOf);
  old[0].id = "LTbr"; old[0].skinId = "LTbr";
  assert.notEqual(old[0].life, start[0].life);
});

test("replace_objects sets the life of the new kind: 100 as destructable, 255 as doodad", () => {
  const types: Record<string, { numVar: number; kind: string }> = { LTbr: { numVar: 1, kind: "w3d" }, LTcr: { numVar: 1, kind: "w3b" } };
  const look = (id: string) => types[id];
  const list = [{ id: "LTbr", skinId: "LTbr", position: [0, 0, 0], life: 255 }];
  assert.equal(replaceByType(list, { LTbr: "LTcr" }, null, look), 1);
  assert.equal(list[0].life, 100);
  assert.equal(replaceByType(list, { LTcr: "LTbr" }, null, look), 1);
  assert.equal(list[0].life, 255);
});

test("a replace keeps the variation within what the new type has, and a type with none or an unknown one gives variation 0", () => {
  const types: Record<string, { numVar: number }> = { Few: { numVar: 2 }, Many: { numVar: 9 }, None: { numVar: 0 } };
  const entry = (id: string) => ({ id, position: [0, 0, 0], variation: 5 });
  const run = (to: string) => { const e = [entry("Many")]; replaceByType(e, { Many: to }, null, (id) => types[id]); return e[0].variation; };
  assert.equal(run("Few"), 1, "clamped to the last one");
  assert.equal(run("Many"), 5, "control: a type with enough keeps it");
  assert.equal(run("None"), 0, "no variations: 0, not -1");
  assert.equal(run("Unknown"), 0, "a type the lookup doesn't know counts as one variation");
});

test("set_water argument validation refuses mixing points with region or box coordinates", () => {
  const checkWaterArgs = (aitools as { checkWaterArgs?: (args: Record<string, unknown>) => unknown }).checkWaterArgs;
  assert.equal(typeof checkWaterArgs, "function");
  const pts = [[0, 0], [512, 512]];
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: pts, left: 0, bottom: 0 }), /not both/);
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: pts, left: 0, bottom: 0, right: 512, top: 512 }), /not both/);
  assert.throws(() => checkWaterArgs!({ mode: "lake", points: pts, region: "River" }), /not both/);
  assert.throws(() => checkWaterArgs!({ mode: "lake", region: "River", left: 0 }), /not both/);
  assert.throws(() => checkWaterArgs!({ mode: "bogus", points: pts }), /mode must be/);
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: [[0, 0]] }), /at least two/);
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: [[0, Number.NaN], [100, 100]] }), /at least two/);
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: pts, width: 64 }), /at least 128/);
  assert.throws(() => checkWaterArgs!({ mode: "ford", points: pts, width: Number.NaN }), /at least 128/);
  assert.deepEqual(checkWaterArgs!({ mode: "ford", points: pts }), { mode: "ford", points: pts, width: 384 });
  assert.deepEqual(checkWaterArgs!({ mode: "lake", left: 0, bottom: 0, right: 512, top: 512 }), { mode: "lake", points: undefined, width: 384 });
  assert.deepEqual(checkWaterArgs!({ mode: "shallow", region: "Lake" }), { mode: "shallow", points: undefined, width: 384 });
});

test("setWater ford and lake are idempotent when run again over the same line or area", () => {
  const snap = (t: Terrain) => t.corners.map((c) => [c.rawHeight, c.rawWater, c.hasWater]);
  const line = { points: [[256, 256], [1792, 1792]] as [number, number][], width: 512 };
  const tFord = field();
  const c1 = setWater(tFord, line, "ellipse", "ford", []);
  assert.ok(c1.length > 0);
  const after1 = snap(tFord);
  const mid = tFord.corners[8 * 17 + 8];
  assert.ok(mid.hasWater && mid.water - mid.height > 36 && mid.water - mid.height < 40, `ford depth: ${mid.water - mid.height}`);
  assert.deepEqual(setWater(tFord, line, "ellipse", "ford", []), []);
  assert.deepEqual(snap(tFord), after1);

  // Deepening an existing ford into a lake preserves the water surface and becomes idempotent on the next lake call.
  const cDeep = setWater(tFord, line, "ellipse", "lake", []);
  assert.ok(cDeep.length > 0);
  assert.equal(tFord.corners[8 * 17 + 8].rawWater, mid.rawWater);
  assert.ok(tFord.corners[8 * 17 + 8].water - tFord.corners[8 * 17 + 8].height > 100);
  const afterLake = snap(tFord);
  assert.deepEqual(setWater(tFord, line, "ellipse", "lake", []), []);
  assert.deepEqual(snap(tFord), afterLake);

  // Widening an existing ford keeps the middle depth and surface intact.
  const tWiden = field();
  setWater(tWiden, { points: line.points, width: 256 }, "ellipse", "ford", []);
  const narrowMid = tWiden.corners[8 * 17 + 8].rawHeight;
  const narrowWater = tWiden.corners[8 * 17 + 8].rawWater;
  const cWide = setWater(tWiden, line, "ellipse", "ford", []);
  assert.ok(cWide.length > 0);
  assert.equal(tWiden.corners[8 * 17 + 8].rawHeight, narrowMid);
  assert.equal(tWiden.corners[8 * 17 + 8].rawWater, narrowWater);

  // Area (ellipse) lake and ford are also idempotent.
  for (const mode of ["ford", "lake"] as const) {
    const tArea = field();
    assert.ok(setWater(tArea, hill, "ellipse", mode, []).length > 0);
    const snapArea = snap(tArea);
    assert.deepEqual(setWater(tArea, hill, "ellipse", mode, []), []);
    assert.deepEqual(snap(tArea), snapArea);
  }
});

test("set_cliff_level dries water the raised ground covers, as the cliff brush does, and keeps water still above it", () => {
  const corner = () => ({ height: 0, rawHeight: 0x2000, rawWater: 0x2000, water: 40, hasWater: true, layer: 2, ramp: false, cliffTexture: 15, groundTexture: 0, boundary: false });
  const t = { width: 9, height: 9, offsetX: 0, offsetY: 0, tileset: "L", groundTiles: ["Ldrt"], cliffTiles: ["CLdi"], corners: Array.from({ length: 81 }, corner) } as unknown as Terrain;
  const area = { left: 128, bottom: 128, right: 384, top: 384 };
  aitools.setCliffs(t, area, "box", { level: 3 }, [{ cliffID: "CLdi", groundTile: "Ldrt" }]);
  const raised = t.corners[2 * 9 + 2], beside = t.corners[7 * 9 + 7];
  assert.equal(raised.layer, 3, "control: the area went up");
  assert.equal(raised.hasWater, false, "ground 128 up, over a surface at 40: dry");
  assert.equal(beside.hasWater, true, "control: outside the area the water stays");
  // Lowered ground stays wet.
  for (const c of t.corners) c.hasWater = true;
  aitools.setCliffs(t, area, "box", { level: 1 }, [{ cliffID: "CLdi", groundTile: "Ldrt" }]);
  assert.equal(t.corners[2 * 9 + 2].hasWater, true);
});

test("skipped places are grouped by reason, with a few places each", () => {
  const skipped = [
    ...Array.from({ length: 40 }, (_, i) => ({ index: i, id: "LTlt", x: i * 128, y: 0, reason: "there's something in the way" })),
    { index: 40, id: "LTlt", x: 10, y: 20, reason: "its twin at 120, -340 has no room: there's water there" },
    { index: 41, id: "LTlt", x: 30, y: 40, reason: "its twin at -55.5, 900 has no room: there's water there" },
    { index: 42, id: "LTlt", x: 1, y: 2, reason: 'it\'s on the reserved area "Base 1" (ignoreReserved: true places it there anyway)' },
  ];
  assert.deepEqual(groupSkipped(skipped), [
    { reason: "there's something in the way", count: 40, at: [[0, 0], [128, 0], [256, 0]] },
    { reason: "its twin has no room: there's water there", count: 2, at: [[10, 20], [30, 40]] },
    { reason: 'it\'s on the reserved area "Base 1" (ignoreReserved: true places it there anyway)', count: 1, at: [[1, 2]] },
  ]);
  assert.deepEqual(groupSkipped([]), []);
});

test("a pocket is rings of spots round a clearing, open toward its mouth", () => {
  const p = pocketSpots(1000, -500, 448, 320, 90, 2);
  // Nothing in the clearing, nothing past the second ring.
  const far = p.map((s) => Math.hypot(s.x - 1000, s.y + 500));
  assert.ok(Math.min(...far) >= 448 && Math.max(...far) <= 448 + 2 * 128 + 1, `${Math.min(...far)} to ${Math.max(...far)}`);
  // The mouth, to the north: no spot within half the opening of the line north from the middle.
  assert.ok(!p.some((s) => s.y > -500 && Math.abs(s.x - 1000) < 160), "the mouth is open");
  // The other three sides are closed: neighbours on the inner ring stand no further apart than a tree and a half.
  const inner = p.filter((s) => Math.hypot(s.x - 1000, s.y + 500) < 448 + 128).sort((a, b) => Math.atan2(a.y + 500, a.x - 1000) - Math.atan2(b.y + 500, b.x - 1000));
  const gaps = inner.map((s, i) => Math.hypot(s.x - inner[(i + 1) % inner.length].x, s.y - inner[(i + 1) % inner.length].y));
  assert.equal(gaps.filter((g) => g > 192).length, 1, "one gap: the mouth");
  assert.ok(Math.max(...gaps) >= 320, `the mouth is ${Math.max(...gaps)} wide`);
  // Turned: the mouth to the west.
  assert.ok(!pocketSpots(0, 0, 448, 320, 180, 1).some((s) => s.x < 0 && Math.abs(s.y) < 160));
  // An opening wider than the ring leaves the far half only.
  assert.ok(pocketSpots(0, 0, 300, 5000, 0, 1).every((s) => s.x < 0));
});

test("a place is land, shore or water by the water showing at its tile's corners", () => {
  const t = field();
  const wet = (x: number, y: number) => { const c = t.corners[y * t.width + x]; c.hasWater = true; c.water = 50; };
  // A lake over corners 4..8 by 4..8.
  for (let y = 4; y <= 8; y++) for (let x = 4; x <= 8; x++) wet(x, y);
  assert.equal(groundKind(t, 6 * 128 + 10, 6 * 128 + 10), "water");
  assert.equal(groundKind(t, 3 * 128 + 10, 6 * 128 + 10), "shore");
  assert.equal(groundKind(t, 1 * 128 + 10, 1 * 128 + 10), "land");
  // Water under the ground doesn't show: land.
  const dry = t.corners[12 * t.width + 12];
  dry.hasWater = true;
  dry.water = -20;
  assert.equal(groundKind(t, 12 * 128 - 10, 12 * 128 - 10), "land");
  // Off the map: the edge tile's.
  assert.equal(groundKind(t, -500, -500), "land");
});

test("a mirrored ground change is done at the place and at its twin, as one change", () => {
  const t = field(); // 16 x 16 tiles from (0, 0): its middle is (1024, 1024)
  assert.deepEqual(twinPlace([256, 512] as const, t), [1792, 1536]);
  assert.deepEqual(twinPlace({ left: 128, bottom: 256, right: 512, top: 384, name: "hill" }, t), { left: 1536, bottom: 1664, right: 1920, top: 1792, name: "hill's twin" });
  assert.deepEqual(twinPlace({ points: [[0, 0], [128, 256]] as [number, number][], width: 96 }, t), { points: [[2048, 2048], [1920, 1792]], width: 96 });
  // A hill in the south-west, mirrored: the same hill in the north-east, and the corners of both are reported.
  const hillAt = { left: 0, bottom: 0, right: 512, top: 512 };
  const one = sculptCorners(field(), hillAt, "ellipse", "raise", 100);
  const changed = withTwin(true, hillAt, (g, a) => sculptCorners(g, a, "ellipse", "raise", 100))(t);
  assert.equal(changed.length, one.length * 2);
  for (let y = 0; y <= 16; y++) for (let x = 0; x <= 16; x++) assert.equal(at(t, x, y), at(t, 16 - x, 16 - y), `corner ${x}, ${y} and its twin`);
  assert.ok(at(t, 2, 2) > 50 && at(t, 8, 8) === 0);
  // Without mirror only the place; a mirror that isn't true or false is refused.
  const alone = field();
  withTwin(undefined, hillAt, (g, a) => sculptCorners(g, a, "ellipse", "raise", 100))(alone);
  assert.ok(at(alone, 2, 2) > 50 && at(alone, 14, 14) === 0);
  assert.throws(() => withTwin("yes", hillAt, () => []), /mirror must be true or false/);
});

test("a free shape is a polygon's inside or a band along a line", () => {
  // An L of six corners.
  const ell = freeShapeOf([[0, 0], [400, 0], [400, 100], [100, 100], [100, 400], [0, 400]], undefined)!;
  assert.deepEqual(boundsOf(ell), { left: 0, right: 400, bottom: 0, top: 400 });
  assert.equal(inFreeShape(ell, 50, 300), true);
  assert.equal(inFreeShape(ell, 300, 50), true);
  assert.equal(inFreeShape(ell, 300, 300), false, "the L's notch");
  assert.equal(inFreeShape(ell, -10, 50), false);
  // A band 100 wide along a bent line.
  const band = freeShapeOf([[0, 0], [1000, 0], [1000, 500]], 100)!;
  assert.deepEqual(boundsOf(band), { left: -50, right: 1050, bottom: -50, top: 550 });
  assert.equal(inFreeShape(band, 500, 40), true);
  assert.equal(inFreeShape(band, 500, 60), false);
  assert.equal(inFreeShape(band, 1040, 300), true);
  assert.equal(inFreeShape(band, 900, 300), false);
  // What isn't a shape is said.
  assert.equal(freeShapeOf(undefined, 100), null);
  assert.throws(() => freeShapeOf([[0, 0], [1, 1]], undefined), /at least three, or a width/);
  assert.throws(() => freeShapeOf([[0, 0]], 50), /at least two points/);
  assert.throws(() => freeShapeOf([[0, 0], [1, 1]], 0), /width must be above 0/);
  assert.throws(() => freeShapeOf([[0, "a"]], 5), /points must be a list of \[x, y\]/);
});

test("fill_basin, water_level and set_water spread make a lake in a lowered pit with no cliff", () => {
  const t = field();
  // A pit lowered by the height tools (sculpt_terrain lower): no cliff level moves.
  sculptCorners(t, { left: 512, bottom: 512, right: 1536, top: 1536 }, "ellipse", "lower", 120);
  const layers = t.corners.map((c) => c.layer), heights = t.corners.map((c) => c.rawHeight);
  const changed = aitools.fillBasinAt(t, 1024, 1024, { depth: 80, limit: 1000 });
  const wet = t.corners.flatMap((c, i) => (c.hasWater ? [i] : []));
  assert.ok(wet.length > 4 && wet.every((i) => changed.includes(i)), `${wet.length} wet`);
  assert.ok(wet.every((i) => t.corners[i].water > t.corners[i].height), "every wet corner under the surface");
  assert.equal(t.corners[0].hasWater, false, "the flat beyond stays dry");
  assert.deepEqual(t.corners.map((c) => c.layer), layers);
  assert.deepEqual(t.corners.map((c) => c.rawHeight), heights);
  // The water there is the surface the next fill takes; a point on dry flat ground with no depth to reach is refused.
  assert.throws(() => aitools.fillBasinAt(t, 0, 0, { depth: 80, limit: 10 }), /more than 10 corners/);
  assert.throws(() => aitools.fillBasinAt(t, 99999, 0, { depth: 80, limit: 10 }), /outside the map/);
  // Up by 30: more corners; down by 30 again: as before.
  aitools.shiftWaterAt(t, 1024, 1024, 30, 1000);
  const wider = t.corners.filter((c) => c.hasWater).length;
  assert.ok(wider > wet.length, `${wider} after raising, ${wet.length} before`);
  aitools.shiftWaterAt(t, 1024, 1024, -30, 1000);
  assert.equal(t.corners.filter((c) => c.hasWater).length, wet.length);
  assert.throws(() => aitools.shiftWaterAt(t, 0, 0, 10, 1000), /no water there/);
  // Spread over the whole field: the level of the pit's water, only below it.
  const dryField = field();
  sculptCorners(dryField, { left: 512, bottom: 512, right: 1536, top: 1536 }, "ellipse", "lower", 120);
  assert.throws(() => setWater(dryField, hill, "box", "spread", []), /no water to spread/);
  setWater(dryField, hill, "box", "spread", [], -40);
  assert.ok(dryField.corners.some((c) => c.hasWater) && dryField.corners.every((c) => !c.hasWater || c.water > c.height));
  assert.throws(() => aitools.checkWaterArgs({ mode: "lake", surface: 3, left: 0, bottom: 0, right: 1, top: 1 }), /for mode spread/);
});

test("noise adds seeded smooth noise inside the shape, fading to nothing at its edge; erode wears a hill down and keeps the total", () => {
  const a = field(), b = field(), c = field();
  const done = aitools.noiseCorners(a, hill, "ellipse", 20, 5, 4);
  aitools.noiseCorners(b, hill, "ellipse", 20, 5, 4);
  aitools.noiseCorners(c, hill, "ellipse", 20, 6, 4);
  assert.deepEqual(a.corners.map((k) => k.rawHeight), b.corners.map((k) => k.rawHeight), "the same seed, the same ground");
  assert.notDeepEqual(a.corners.map((k) => k.rawHeight), c.corners.map((k) => k.rawHeight));
  assert.ok(done.length > 100 && a.corners.every((k) => Math.abs(groundHeight(k)) <= 20));
  assert.equal(at(a, 0, 0), 0, "nothing at the shape's corner");
  assert.equal(at(a, 0, 8), 0, "nothing on its edge");
  // A box round part of the map: nothing outside it moves.
  const part = field();
  aitools.noiseCorners(part, { left: 512, bottom: 512, right: 1536, top: 1536 }, "box", 20, 5, 4);
  assert.ok(part.corners.every((k, i) => (i % 17 >= 4 && i % 17 <= 12 && Math.floor(i / 17) >= 4 && Math.floor(i / 17) <= 12) || k.rawHeight === 0x2000));
  const hillT = field();
  sculptCorners(hillT, hill, "ellipse", "raise", 200);
  const sum = () => hillT.corners.reduce((n, k) => n + k.rawHeight, 0), total = sum(), top = at(hillT, 8, 8);
  const eroded = aitools.erodeCorners(hillT, hill, "ellipse", 10, 8);
  assert.ok(eroded.length > 50 && at(hillT, 8, 8) < top);
  assert.equal(sum(), total);
});

test("missingTextureNote names the textures objects use and their types, up to ten, and nothing when none is used", () => {
  const one = { texture: "Textures\\Whale.blp", error: "not found", ids: ["NWwh", "ZWbg"] };
  assert.equal(aitools.missingTextureNote([]), "");
  assert.equal(aitools.missingTextureNote([{ ...one, ids: [] }]), "");
  assert.match(aitools.missingTextureNote([one]), /Textures\\Whale\.blp \(used by NWwh, ZWbg\): not found$/);
  const many = aitools.missingTextureNote(Array.from({ length: 12 }, (_, i) => ({ ...one, texture: `T${i}` })));
  assert.ok(many.includes("T9 ") && !many.includes("T10 ") && many.endsWith("and 2 more"), many);
});
