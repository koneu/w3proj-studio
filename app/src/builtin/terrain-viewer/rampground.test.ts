import assert from "node:assert/strict";
import { test } from "node:test";
import type { Terrain } from "../../lib/terrain/w3e";
import { planCliffs, type CliffType } from "./cliffs";

const type = (cliffID: string, groundTile: string): CliffType =>
  ({ cliffID, cliffModelDir: "Cliffs", rampModelDir: "CliffTrans", texDir: "TerrainArt\\LordaeronSummer", texFile: cliffID, groundTile });
const types = new Map([type("CLdi", "Ldrt"), type("CLgr", "Lgrs")].map((c) => [c.cliffID, c]));
const GRASS_CLIFF = "TerrainArt\\LordaeronSummer\\CLgr.blp";

/** A plateau one level up (corners 8..16 both ways, Grass Cliff: the cliff list CLdi CLgr numbers it 1) with a ramp down
 *  its south face, as make-shadow-probes.mjs's shadow-ramps has it (`wide`: corners 11..13 of rows 6..8 flagged, those
 *  on the cliff and the ramp's carrying type 1, every other corner the 15 of none) or as the editor's Ramp tool
 *  leaves it (we-drive on plateau.w3x: one column, 12, rows 6..8, whose lowest row holds a 15 as the ground does). Ground all
 *  Ldrt. */
function plateauWithRamp(wide: boolean): Terrain {
  const width = 25, height = 25;
  const plateau = (x: number, y: number) => x >= 8 && x <= 16 && y >= 8 && y <= 16;
  const ramp = (x: number, y: number) => (wide ? x >= 11 && x <= 13 : x === 12) && y >= 6 && y <= 8;
  const near = (x: number, y: number) => x >= 7 && x <= 17 && y >= 7 && y <= 17;
  const corners = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width), high = plateau(x, y);
    const typed = wide ? near(x, y) || ramp(x, y) : y >= 7 && y <= 8 && x >= 7 && x <= 17 || near(x, y) && y > 8;
    return {
      height: high ? 128 : 0, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: typed ? 1 : 15, layer: high ? 3 : 2,
      ramp: ramp(x, y), blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    };
  });
  return { version: 12, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi", "CLgr"],
    width, height, offsetX: 0, offsetY: 0, trailer: new Uint8Array(0), corners };
}

for (const wide of [true, false]) {
  test(`a ${wide ? "three-wide" : "one-column"} ramp's side pieces take the cliff's ground and look, so the grass blends round them`, () => {
    const t = plateauWithRamp(wide);
    const plan = planCliffs(t, types, () => true);
    const pieces = plan.requests.filter((r) => r.path.includes("CliffTrans"));
    assert.equal(pieces.flatMap((r) => r.tiles).length, 4, "control: the ramp has two side pieces of two tiles");
    // Both pieces wear the grass cliff's texture, though the bottom-left corner of one of them is a 15 (the first type's).
    assert.deepEqual(pieces.map((r) => r.replaceable?.[11]), [GRASS_CLIFF, GRASS_CLIFF]);
    const grass = (x: number, y: number) => plan.groundOverrides.get(y * t.width + x) === 1;
    // The pieces' corners, west and east of the ramp: Grass Cliff's ground (1), whatever the tile's own corner says.
    const [west, east] = wide ? [10, 13] : [11, 12];
    for (const x of [west, west + 1, east, east + 1]) for (const y of [6, 7, 8]) assert.ok(grass(x, y), `corner ${x},${y}`);
    // A corner far from the plateau and its ramp keeps what it has.
    assert.equal(plan.groundOverrides.get(2 * t.width + 2), undefined);
  });
}

test("the ramp's own middle corner keeps its painted ground, so the grass blends into it across the mouth", () => {
  const t = plateauWithRamp(true);
  const plan = planCliffs(t, types, () => true);
  assert.equal(plan.groundOverrides.get(7 * t.width + 12), undefined);
});

/** Level 3 west of x 6 (rows 0..11) and one corner sticking out of that east face at (7, 6); a ramp down the face, corners
 *  x 6..8 of rows 2..`top` flagged. Older Studio's Ramp brush flagged up to row 5, beside the bend (ramp-black-polygon,
 *  2026-11-14; the brush now stops at row 4). Grass Cliff on every corner. */
function bentFaceRamp(top: number): Terrain {
  const width = 12, height = 12;
  const high = (x: number, y: number) => x <= 6 || (x === 7 && y === 6);
  const corners = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    return {
      height: high(x, y) ? 128 : 0, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 1, layer: high(x, y) ? 3 : 2,
      ramp: x >= 6 && x <= 8 && y >= 2 && y <= top, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    };
  });
  return { version: 12, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi", "CLgr"],
    width, height, offsetX: 0, offsetY: 0, trailer: new Uint8Array(0), corners };
}

test("a ramp row ending beside a bent cliff gets ordinary cliffs there, not a side piece that leaves a hole", () => {
  const tw = 11;
  const pieceTiles = (t: Terrain) => planCliffs(t, types, () => true).requests.filter((r) => r.path.includes("CliffTrans")).flatMap((r) => r.tiles).sort((a, b) => a - b);
  // Control: the ramp that stops a row short of the bend has both side pieces, south (row 1) and north (row 4).
  assert.deepEqual(pieceTiles(bentFaceRamp(4)), [1 * tw + 6, 1 * tw + 7, 4 * tw + 6, 4 * tw + 7]);
  // Up to the row beside the bend: the north block's far middle corner (7, 6) is a level up, so no piece there; its two
  // tiles are ordinary cliffs that meet the bend's cliff.
  const t = bentFaceRamp(5);
  assert.deepEqual(pieceTiles(t), [1 * tw + 6, 1 * tw + 7]);
  const plan = planCliffs(t, types, () => true);
  const cliffAt = (i: number) => plan.requests.find((r) => r.path.includes("Cliffs\\Cliffs") && r.tiles.includes(i))?.path;
  assert.match(cliffAt(5 * tw + 6) ?? "", /CliffsBBBA\d\.mdx$/);
  assert.match(cliffAt(5 * tw + 7) ?? "", /CliffsABAA\d\.mdx$/);
});
