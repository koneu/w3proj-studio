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

test("an edit of the ground without cliffs (heights, ground tiles) plants the foliage again, on the new ground", async () => {
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { createElement: () => ({ setAttribute() {}, append() {} }), createTextNode: (t: string) => t };
  try {
    const { TerrainModels } = await import("./terrainmodels");
    const n = 9;
    const corners = Array.from({ length: n * n }, () => ({ height: 0, layer: 2, ramp: false, texture: 0, blight: false, hasWater: false }));
    const terrain = { width: n, height: n, offsetX: 0, offsetY: 0, tileset: "L", customTilesetsRaw: 1, groundTiles: ["Lgrs", "Lrok"], cliffTiles: [], corners };
    type Batch = { group: string; fixed: { data: Float32Array } };
    let batches: Batch[] = [];
    const table = "[Lgrs]\nDensity=20\nFoliageSnap=0\nModel=a.mdl\nWindStrength=1\n";
    const models = new TerrainModels({
      w3: { settings: { get: () => "high" }, game: { readText: async () => table } }, terrain, partial: null, partialHiddenAt: () => false,
      loader: { loadModels: async (group: string, plan: unknown[]) => ({ batches: plan.map(() => ({ group, gpu: { model: { extent: { min: [-9, -9, 0], max: [9, 9, 30] } } } })), failed: [] }) },
      renderer: { get batches() { return batches; }, setGroup: (_: string, b: Batch[]) => { batches = b; }, fixedDrawn: {}, groupShown: () => true },
      redraw() {}, artMode: () => "hd", foliageShown: () => true, ownTiles: () => undefined, disposed: () => false,
    } as never);
    const heights = () => batches.flatMap((b) => Array.from({ length: b.fixed.data.length / 16 }, (_, i) => b.fixed.data[i * 16 + 14]));
    await models.replanFoliage();
    const planted = heights().length;
    assert.ok(planted > 50);
    assert.ok(heights().every((z) => z === 0));
    for (const c of corners) c.height = 300;
    // Control: nothing said the ground changed, so what is planted stays.
    await models.replanFoliage();
    assert.ok(heights().every((z) => z === 0));
    models.groundEdited();
    await models.settleFoliage();
    assert.equal(heights().length, planted);
    assert.ok(heights().every((z) => z === 300), "the clumps stand on the raised ground");
    assert.deepEqual(models.foliageState().heights(), { top: 300, off: 0 });
    for (const c of corners) c.texture = 1;
    models.groundEdited();
    await models.settleFoliage();
    assert.equal(heights().length, 0, "rock has none");
    models.dispose();
  } finally { g.document = before; }
});
