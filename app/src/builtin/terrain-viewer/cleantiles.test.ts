import assert from "node:assert/strict";
import { test } from "node:test";
import { setGroundHeight, type Terrain } from "../../lib/terrain/w3e";
import type { CliffType } from "./cliffs";
import { cleanUpTiles } from "./cleantiles";

const type = (cliffID: string, groundTile: string) => ({ cliffID, groundTile, cliffModelDir: "Cliffs", rampModelDir: "CliffTrans", texDir: "", texFile: "" }) as CliffType;
const TYPES = new Map([type("CLdi", "Ldrt"), type("CLgr", "Lgrs"), type("CLro", "Lrok")].map((c) => [c.cliffID, c]));
const NONE = new Map<string, string>();

/** 8 × 8 tiles of Lgrs (texture 1) at level 2, no corner naming a cliff type (15). */
function flat(groundTiles = ["Ldrt", "Lgrs", "Lrok", "Lgrd"]): Terrain {
  const width = 9, height = 9;
  return {
    version: 12, tileset: "L", customTilesets: true, customTilesetsRaw: 1, groundTiles, cliffTiles: ["CLdi", "CLgr", "CLro"],
    width, height, offsetX: 0, offsetY: 0, trailer: new Uint8Array(0),
    corners: Array.from({ length: width * height }, () => {
      const c = {
        height: 0, water: 0, texture: 1, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2,
        ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
      };
      setGroundHeight(c, 0);
      return c;
    }),
  };
}
const corner = (t: Terrain, x: number, y: number) => t.corners[y * t.width + x];
/** A one-corner mesa at (4, 4) whose four cliff tiles are of cliff type `cliff`. */
function mesa(t: Terrain, cliff: number) {
  corner(t, 4, 4).layer = 3;
  for (const [x, y] of [[3, 3], [4, 3], [3, 4], [4, 4]]) corner(t, x, y).cliffTexture = cliff;
}

test("the unused ground tiles go, and the cliff types that went with them", () => {
  const t = flat();
  const r = cleanUpTiles(t, TYPES, { tiles: true, cliffs: false, replace: NONE }, undefined);
  assert.deepEqual(r.removedTiles, ["Ldrt", "Lrok", "Lgrd"]);
  assert.deepEqual(t.groundTiles, ["Lgrs"]);
  assert.deepEqual(r.groundTiles, ["Lgrs"]);
  assert.deepEqual(t.cliffTiles, ["CLgr"], "the removed tiles' cliff types leave the cliff list (applyTileList)");
  assert.ok(t.corners.every((c) => c.texture === 0), "the corners follow the list");
  assert.deepEqual(r.replaced, []);
});

test("the unused cliff types go from the end, one staying; ground tiles stay without tiles", () => {
  const t = flat();
  mesa(t, 1);
  const r = cleanUpTiles(t, TYPES, { tiles: false, cliffs: true, replace: NONE }, undefined);
  assert.deepEqual(r.removedCliffTypes, ["CLdi", "CLro"]);
  assert.deepEqual(t.cliffTiles, ["CLgr"]);
  assert.ok([[3, 3], [4, 3], [3, 4], [4, 4]].every(([x, y]) => corner(t, x, y).cliffTexture === 0), "the mesa's corners follow CLgr to 0");
  assert.deepEqual(t.groundTiles, ["Ldrt", "Lgrs", "Lrok", "Lgrd"]);

  const none = flat();
  const all = cleanUpTiles(none, TYPES, { tiles: false, cliffs: true, replace: NONE }, undefined);
  assert.deepEqual(all.removedCliffTypes, ["CLgr", "CLro"], "nothing names any: the first stays");
  assert.deepEqual(none.cliffTiles, ["CLdi"]);
});

test("a tile in use is replaced: its corners and cliffs go to the tile that stays, which isn't removed as unused", () => {
  const t = flat();
  mesa(t, 1);
  const r = cleanUpTiles(t, TYPES, { tiles: true, cliffs: true, replace: new Map([["Lgrs", "Ldrt"]]) }, undefined);
  assert.deepEqual(r.replaced, [{ tile: "Lgrs", by: "Ldrt", corners: 81, cliffTiles: 4 }]);
  assert.deepEqual(r.removedTiles, ["Lgrs", "Lrok", "Lgrd"]);
  assert.deepEqual(t.groundTiles, ["Ldrt"]);
  assert.deepEqual(t.cliffTiles, ["CLdi"]);
  assert.ok(t.corners.every((c) => c.texture === 0));
  assert.ok([[3, 3], [4, 3], [3, 4], [4, 4]].every(([x, y]) => corner(t, x, y).cliffTexture === 0), "the mesa is made of Ldrt's cliff");
});

test("a refused clean-up changes nothing", () => {
  for (const replace of [new Map([["Xxxx", "Ldrt"]]), new Map([["Lgrs", "Xxxx"]]), new Map([["Lgrs", "Lgrs"]])]) {
    const t = flat(), before = JSON.stringify(t.corners) + t.groundTiles.join() + t.cliffTiles.join();
    assert.throws(() => cleanUpTiles(t, TYPES, { tiles: true, cliffs: true, replace }, undefined));
    assert.equal(JSON.stringify(t.corners) + t.groundTiles.join() + t.cliffTiles.join(), before);
  }
});

test("nothing to do changes nothing", () => {
  const t = flat(["Lgrs"]);
  t.cliffTiles = ["CLgr"];
  const r = cleanUpTiles(t, TYPES, { tiles: true, cliffs: true, replace: NONE }, undefined);
  assert.deepEqual([r.removedTiles, r.removedCliffTypes, r.replaced], [[], [], []]);
  assert.deepEqual([t.groundTiles, t.cliffTiles], [["Lgrs"], ["CLgr"]]);
});

test("clean-up keeps a cliff type and its ground tile that only the bottom-left rule draws with (Hammerfall: corners on 15)", () => {
  // The mesa's top corner names CLgr, the rest hold 15: cliffTileType draws all four tiles CLgr, the bottom-left rule
  // three of them CLdi (entry 0), whose ground tile Ldrt no corner shows.
  const run = (allNamed: boolean) => {
    const t = flat();
    corner(t, 4, 4).layer = 3;
    for (const [x, y] of allNamed ? [[3, 3], [4, 3], [3, 4], [4, 4]] : [[4, 4]]) corner(t, x, y).cliffTexture = 1;
    cleanUpTiles(t, TYPES, { tiles: true, cliffs: true, replace: NONE }, undefined);
    return [t.groundTiles, t.cliffTiles];
  };
  assert.deepEqual(run(false), [["Ldrt", "Lgrs"], ["CLdi", "CLgr"]]);
  assert.deepEqual(run(true), [["Lgrs"], ["CLgr"]], "the control: every bottom-left corner names CLgr");
});
