import assert from "node:assert/strict";
import { test } from "node:test";
import { cliffDataOf } from "./terrainmodels";

const SLK = ["ID;PWXL;N;E", "C;Y1;X1;K\"cliffID\"", "C;X2;K\"groundTile\"", "C;Y2;X1;K\"CLdi\"", "C;X2;K\"Ldrt\"", "C;Y3;X1;K\"CLgr\"", "C;X2;K\"Lgrs\"", "E"].join("\n");
const LIST = [
  "War3.w3mod:Doodads/Terrain/Cliffs/CliffsAAAB0.mdx",
  "War3.w3mod:_HD.w3mod:Doodads/Terrain/Cliffs/CliffsAAAB1.mdx",
  "War3.w3mod:_DE.w3mod:Doodads/Terrain/Cliffs/CliffsAAAB2.mdx",
];

test("cliffDataOf: the cliff types by id, and only the files of the graphics mode's art layers", () => {
  const sd = cliffDataOf(SLK, LIST, "sd");
  assert.deepEqual([...sd.types.keys()], ["CLdi", "CLgr"]);
  assert.equal(sd.types.get("CLgr")?.groundTile, "Lgrs");
  // Paths are matched without the layer, in any case and with either slash.
  assert.equal(sd.exists("Doodads\\Terrain\\Cliffs\\cliffsAAAB0.mdx"), true);
  assert.equal(sd.exists("Doodads/Terrain/Cliffs/CliffsAAAB1.mdx"), false, "classic art has no HD variation");
  const hd = cliffDataOf(SLK, LIST, "hd");
  assert.equal(hd.exists("Doodads/Terrain/Cliffs/CliffsAAAB1.mdx"), true);
  assert.equal(hd.exists("Doodads/Terrain/Cliffs/CliffsAAAB2.mdx"), false, "HD leaves out the 3.0 art");
  // Control: another mode takes every layer, so the same file the others refuse is there.
  assert.equal(cliffDataOf(SLK, LIST, "de").exists("Doodads/Terrain/Cliffs/CliffsAAAB2.mdx"), true);
});
