import assert from "node:assert/strict";
import { test } from "node:test";
import type { Terrain } from "../../lib/terrain/w3e";
import { changesLighting, isShadowFile, objectFileEffects, outsideChangeRoute, terrainChangeOf, viewFileEffects } from "./reload";

const project = { projectObjects: true, cycling: false };

test("objectFileEffects: map properties read the races again, and the random groups only while a line is shown", () => {
  const w3i = objectFileEffects("map/war3map.w3i.json", project);
  assert.deepEqual(w3i, { races: true, randomGroups: false, mapLists: true, facts: false, startGold: false, objects: null });
  assert.equal(objectFileEffects("map/war3map.w3i.json", { projectObjects: true, cycling: true }).randomGroups, true);
  // Control: a game map's view (no placed objects of the project) reads neither, nor the placed objects.
  const game = objectFileEffects("map/war3map.w3i.json", { projectObjects: false, cycling: true });
  assert.equal(game.races, false);
  assert.equal(game.randomGroups, false);
});

test("objectFileEffects: object data loads the placed objects again, unit data with the footprints, item data without", () => {
  assert.deepEqual(objectFileEffects("map/war3map.w3u.json", project).objects, { imports: false, pathing: true });
  assert.deepEqual(objectFileEffects("map/war3map.w3t.json", project).objects, { imports: false, pathing: false });
  assert.equal(objectFileEffects("map/war3map.w3u.json", project).facts, true, "the types' facts too");
  // Imported art: the imports read anew.
  assert.deepEqual(objectFileEffects("map/Units/Footman.mdx", project).objects, { imports: true, pathing: false });
  // Ability data: the start gold, and no reload of the placed objects.
  const w3a = objectFileEffects("map/war3map.w3a.json", project);
  assert.equal(w3a.startGold, true);
  assert.equal(w3a.objects, null);
  // Control: the same file in a game map's view reloads nothing placed, and a file the view doesn't read changes nothing.
  assert.equal(objectFileEffects("map/war3map.w3u.json", { projectObjects: false, cycling: false }).objects, null);
  assert.deepEqual(objectFileEffects("map/war3map.j", project), { races: false, randomGroups: false, mapLists: false, facts: false, startGold: false, objects: null });
});

test("the view's own loads: weather, border, preferences, lighting and the shadow map each by their file", () => {
  assert.deepEqual(viewFileEffects("map/war3map.w3i.json"), { weather: true, border: true, mapExtra: false });
  assert.deepEqual(viewFileEffects("map/war3map.w3r.json"), { weather: true, border: false, mapExtra: false });
  assert.deepEqual(viewFileEffects("map/war3mapExtra.txt"), { weather: false, border: false, mapExtra: true });
  assert.ok(changesLighting("map/war3map.w3l.json") && changesLighting("map/war3map.w3i") && changesLighting("map/Environment/DNC/x.mdl"));
  assert.ok(isShadowFile("map/war3map.shd") && isShadowFile("MAP/WAR3MAP.SHD"));
  // Control: the doodads change none of them.
  assert.deepEqual(viewFileEffects("map/war3map.doo.json"), { weather: false, border: false, mapExtra: false });
  assert.equal(changesLighting("map/war3map.doo.json"), false);
  assert.equal(isShadowFile("map/war3map.wpm"), false);
});

test("outsideChangeRoute: view data and imports as after a save, the terrain and the placed objects in place", () => {
  const doc = "map/war3map.w3e";
  assert.equal(outsideChangeRoute("map/war3map.w3i.json", doc, true), "viewData");
  assert.equal(outsideChangeRoute("map/war3map.shd", doc, true), "viewData");
  assert.equal(outsideChangeRoute("map/units/footman.mdx", doc, true), "imports");
  assert.equal(outsideChangeRoute("map/war3map.doo.json", doc, true), "inPlace");
  assert.equal(outsideChangeRoute("map/war3map.w3e", "map/War3map.w3e", true), "inPlace");
  // Control: a game map's view takes everything in place.
  assert.equal(outsideChangeRoute("map/war3map.w3i.json", doc, false), "inPlace");
  assert.equal(outsideChangeRoute("map/units/footman.mdx", doc, false), "inPlace");
});

const ground = (o: Partial<Terrain> = {}): Terrain => ({
  width: 5, height: 5, offsetX: -256, offsetY: -256, tileset: "L", groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi"],
  customTilesetsRaw: 1, ...o,
} as Terrain);

test("terrainChangeOf: another size or place opens again; tile lists and the tileset say what is read again", () => {
  assert.deepEqual(terrainChangeOf(ground(), ground({ width: 9 })), { reopen: true });
  assert.deepEqual(terrainChangeOf(ground(), ground({ offsetY: 0 })), { reopen: true });
  assert.deepEqual(terrainChangeOf(ground(), ground({ groundTiles: ["Ldrt", "Lgrs", "Lrok"] })), { reopen: false, tilesChanged: true, tilesetChanged: false });
  assert.deepEqual(terrainChangeOf(ground(), ground({ cliffTiles: ["CLgr"] })), { reopen: false, tilesChanged: true, tilesetChanged: false });
  assert.deepEqual(terrainChangeOf(ground(), ground({ customTilesetsRaw: 0 })), { reopen: false, tilesChanged: true, tilesetChanged: false });
  assert.deepEqual(terrainChangeOf(ground(), ground({ tileset: "B" })), { reopen: false, tilesChanged: false, tilesetChanged: true });
  // Control: the same lists (the corners changed only) read nothing again.
  assert.deepEqual(terrainChangeOf(ground(), ground()), { reopen: false, tilesChanged: false, tilesetChanged: false });
});
