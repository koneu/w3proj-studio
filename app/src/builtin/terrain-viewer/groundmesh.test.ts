import assert from "node:assert/strict";
import { test } from "node:test";
import { groundHeight, mapEdgeTiles, parseW3e, setGroundHeight, setLayer, type Terrain } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { mulberry32, readFixture } from "../../lib/testhelpers/testutil";
import { TerrainMeshes, type MeshInputs } from "./groundmesh";

/** A 40×36 tile map with hills, cliff levels, ramps, water, blight and boundary scattered over it (seeded), its ground
 *  tiles and variations from the mini map's list. */
function hillyMap(): Terrain {
  const mini = parseW3e(w3eFromText(readFixture("mini-map", "map", "war3map.w3e.txt")));
  const width = 41, height = 37, rnd = mulberry32(3);
  const corners = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    const layer = 2 + (x > 12 && x < 26 && y > 10 ? 1 : 0);
    const c = {
      height: 0, water: 0, texture: Math.floor(rnd() * mini.groundTiles.length), variation: Math.floor(rnd() * 18), cliffVariation: 0, cliffTexture: 0,
      layer, ramp: (x === 12 || x === 13) && y > 14 && y < 18, blight: rnd() < 0.05, hasWater: x < 8 && y < 8, boundary: x < 2 || y > height - 3,
      rawHeight: 0x2000, rawWater: 0x2000 | (x < 3 ? 0x4000 : 0), texExtra: 0,
    };
    setGroundHeight(c, Math.sin(x / 3) * 60 + Math.cos(y / 4) * 40 + rnd() * 10);
    c.water = 30;
    return c;
  });
  return { ...mini, width, height, offsetX: -20 * 128, offsetY: -18 * 128, corners };
}

/** What a whole build makes from the terrain as it is now, against what `m` holds after its updates. */
function assertSameAsWhole(m: TerrainMeshes, inputs: MeshInputs, what: string) {
  const whole = new TerrainMeshes(m.terrain, m.chunk);
  whole.build(inputs);
  for (let k = 0; k < whole.ground.length; k++) {
    assert.deepEqual(m.ground[k].ranges, whole.ground[k].ranges, `${what}: chunk ${k}'s ground draws`);
    assert.deepEqual(m.ground[k].data, whole.ground[k].data, `${what}: chunk ${k}'s ground vertices`);
    assert.deepEqual(m.water[k], whole.water[k], `${what}: chunk ${k}'s water vertices`);
  }
  assert.deepEqual(m.surfaces, whole.surfaces, `${what}: water surfaces`);
  assert.deepEqual(m.wet, whole.wet, `${what}: wet levels`);
}

/** Random edits of a patch of corners: every field the ground and the water are made from. */
function randomEdit(t: Terrain, rnd: () => number): [number, number, number, number] {
  const W = t.width, size = 1 + Math.floor(rnd() * 4), x0 = Math.floor(rnd() * W), y0 = Math.floor(rnd() * t.height);
  const kind = Math.floor(rnd() * 8);
  for (let y = y0; y < Math.min(t.height, y0 + size); y++) for (let x = x0; x < Math.min(W, x0 + size); x++) {
    const c = t.corners[y * W + x];
    if (kind === 0) setGroundHeight(c, groundHeight(c) + (rnd() - 0.5) * 200);
    else if (kind === 1) setLayer(c, c.layer + (rnd() < 0.5 ? -1 : 1));
    else if (kind === 2) c.ramp = !c.ramp;
    else if (kind === 3) { c.hasWater = !c.hasWater; c.water = c.height + (rnd() - 0.3) * 150; }
    else if (kind === 4) { c.texture = Math.floor(rnd() * t.groundTiles.length); c.variation = Math.floor(rnd() * 18); }
    else if (kind === 5) c.blight = !c.blight;
    else if (kind === 6) c.boundary = !c.boundary;
    else c.rawWater ^= 0x4000;
  }
  return [x0, y0, Math.min(W - 1, x0 + size - 1), Math.min(t.height - 1, y0 + size - 1)];
}

test("chunks made again after random edits are what a whole build makes", () => {
  const t = hillyMap(), rnd = mulberry32(7);
  // Small chunks, so that edits cross their edges all the time.
  const m = new TerrainMeshes(t, 5);
  let inputs: MeshInputs = { skip: new Set(), overrides: new Map(), hidden: null, halo: null, showBlight: true, edge: () => mapEdgeTiles(t) };
  m.build(inputs);
  const tilesX = t.width - 1, tiles = tilesX * (t.height - 1);
  for (let round = 0; round < 300; round++) {
    const step = rnd();
    if (step < 0.75) randomEdit(t, rnd);
    else if (step < 0.85) inputs = { ...inputs, skip: new Set(Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => Math.floor(rnd() * tiles))) };
    else if (step < 0.95) inputs = { ...inputs, overrides: new Map(Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => [Math.floor(rnd() * t.corners.length), Math.floor(rnd() * 3)])) };
    else inputs = { ...inputs, showBlight: !inputs.showBlight };
    m.update(inputs);
    assertSameAsWhole(m, inputs, `round ${round}`);
  }
});

test("an update told the box of the edit makes what a whole build makes; a box that misses the edit does not", () => {
  const t = hillyMap(), rnd = mulberry32(11);
  const m = new TerrainMeshes(t, 5);
  const inputs: MeshInputs = { skip: new Set(), overrides: new Map(), hidden: null, halo: null, showBlight: true, edge: () => mapEdgeTiles(t) };
  m.build(inputs);
  for (let round = 0; round < 200; round++) {
    const box = randomEdit(t, rnd);
    m.update(inputs, box);
    assertSameAsWhole(m, inputs, `round ${round}`);
  }
  // Control: an edit outside the box is not seen (the whole-map comparison is skipped), so the picture is stale.
  setGroundHeight(t.corners[t.width * 20 + 20], 900);
  m.update(inputs, [1, 1, 3, 3]);
  assert.throws(() => assertSameAsWhole(m, inputs, "missed"));
  m.update(inputs);
  assertSameAsWhole(m, inputs, "found by the full comparison");
  assert.deepEqual(m.update(inputs, [1, 1, 0, 0]), { ground: [], water: [], corners: null }, "an empty box looks at nothing");
});

test("a brush stamp makes again only the chunks round it", () => {
  const t = hillyMap();
  const m = new TerrainMeshes(t, 4);
  const inputs: MeshInputs = { skip: new Set(), overrides: new Map(), hidden: null, halo: null, showBlight: true, edge: () => mapEdgeTiles(t) };
  m.build(inputs);
  assert.deepEqual(m.update(inputs), { ground: [], water: [], corners: null }, "nothing changed, nothing made");
  // A Raise stamp of size 1: the 3×3 corners round (6, 6) up.
  for (let y = 5; y <= 7; y++) for (let x = 5; x <= 7; x++) setGroundHeight(t.corners[y * t.width + x], groundHeight(t.corners[y * t.width + x]) + 64);
  const changes = m.update(inputs);
  assert.ok(changes.ground.length > 0 && changes.ground.length < m.chunksX * m.chunksY, `${changes.ground.length} of ${m.chunksX * m.chunksY} chunks`);
  assert.ok(changes.corners, "the corners moved");
  assertSameAsWhole(m, inputs, "after the stamp");
});

test("a partial load's tiles change everything; the comparison sees a chunk not made again", () => {
  const t = hillyMap();
  const m = new TerrainMeshes(t, 5);
  const tiles = (t.width - 1) * (t.height - 1);
  let inputs: MeshInputs = { skip: new Set(), overrides: new Map(), hidden: null, halo: null, showBlight: true, edge: () => mapEdgeTiles(t) };
  m.build(inputs);
  const hidden = new Uint8Array(tiles).fill(0, 0), halo = new Uint8Array(tiles);
  hidden.fill(1, 0, 40);
  halo.fill(1, 40, 80);
  inputs = { ...inputs, hidden, halo };
  assert.equal(m.update(inputs).ground.length, m.chunksX * m.chunksY);
  assertSameAsWhole(m, inputs, "partial");
  // Control: an edit the meshes weren't told of is caught.
  setGroundHeight(t.corners[t.width * 3 + 3], 500);
  assert.throws(() => assertSameAsWhole(m, inputs, "stale"));
});
