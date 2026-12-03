import assert from "node:assert/strict";
import { test } from "node:test";
import { nestedTerrainProject, nestedTerrainText } from "./chapterterrain";

test("nestedTerrainProject: a chapter's terrain inside its campaign is its folder's, the project's own none", () => {
  assert.equal(nestedTerrainProject("maps/Forsaken08.w3x/map/war3map.w3e.txt"), "maps/Forsaken08.w3x");
  assert.equal(nestedTerrainProject("maps/Ch 1.w3x/map/war3map.w3e"), "maps/Ch 1.w3x");
  assert.equal(nestedTerrainProject("maps/A.w3x/map/WAR3MAP.W3E.TXT"), "maps/A.w3x");
  assert.equal(nestedTerrainProject("maps/A.w3x/map/x/map/war3map.w3e.txt"), "maps/A.w3x/map/x");
  // The open project's own terrain, and files that aren't a terrain.
  assert.equal(nestedTerrainProject("map/war3map.w3e.txt"), null);
  assert.equal(nestedTerrainProject("map/war3map.w3e"), null);
  assert.equal(nestedTerrainProject("maps/A.w3x/map/war3map.doo.json"), null);
  assert.equal(nestedTerrainProject("maps/A.w3x/war3map.w3e"), null);
  assert.equal(nestedTerrainProject("imports/x.w3e"), null);
});

test("nestedTerrainText names the chapter and why its terrain isn't shown here", () => {
  const t = nestedTerrainText("maps/Forsaken08.w3x");
  assert.match(t, /terrain of Forsaken08\.w3x/);
  assert.match(t, /doodads, units/);
});
