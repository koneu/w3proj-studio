import assert from "node:assert/strict";
import { test } from "node:test";
import { readMapExtra } from "../../lib/formats/mapextra";
import { skyList } from "../../lib/terrain/skies";
import { mapFixedHour, mapSkyPath, shownSkyPath } from "./mapprefs";

const skies = skyList("[SkyModels]\n00=Environment\\Sky\\A.mdl,WESTRING_A\n02=Environment\\Sky\\Felwood.mdl,WESTRING_B\n", "WESTRING_B=Felwood Sky\n");

test("war3mapExtra.txt's SkyModel names the sky the view shows, by its number in the game's list", () => {
  assert.equal(mapSkyPath(readMapExtra("[MapExtraInfo]\nSkyModel=2\nTimeOfDay=3\n"), skies), "Environment\\Sky\\Felwood.mdl");
  assert.equal(mapSkyPath(readMapExtra("[MapExtraInfo]\nSkyModel=0\n"), skies), "Environment\\Sky\\A.mdl");
  // Left out ("Use Editor Preference"), a number the game doesn't list, or nothing readable: the view's own sky.
  assert.equal(mapSkyPath(readMapExtra("[MapExtraInfo]\nEnforceTerrainLimits=true\n"), skies), null);
  assert.equal(mapSkyPath(readMapExtra("[MapExtraInfo]\nSkyModel=9\n"), skies), null);
  assert.equal(mapSkyPath(readMapExtra("[MapExtraInfo]\nSkyModel=x\n"), skies), null);
  assert.equal(mapSkyPath(readMapExtra(""), skies), null);
  assert.equal(mapSkyPath(readMapExtra("SkyModel=2\n"), skies), null, "only [MapExtraInfo] counts");
});

test("the sky drawn: the map's, else the view's own, else in game view the World Editor's own preference (the list's first)", () => {
  const none = readMapExtra(""), felwood = readMapExtra("[MapExtraInfo]\nSkyModel=2\n");
  // Game view, nothing chosen: the editor's "Sky Model=0", whether View > Sky is on or not.
  assert.equal(shownSkyPath(none, skies, "", true), "Environment\\Sky\\A.mdl");
  // Outside game view nothing chosen draws none, as a fresh editor's View > Sky is off.
  assert.equal(shownSkyPath(none, skies, "", false), "");
  // The view's own choice and the map's win over it, in and out of game view.
  assert.equal(shownSkyPath(none, skies, "Environment\\Sky\\Felwood.mdl", true), "Environment\\Sky\\Felwood.mdl");
  assert.equal(shownSkyPath(felwood, skies, "", true), "Environment\\Sky\\Felwood.mdl");
  assert.equal(shownSkyPath(felwood, skies, "Environment\\Sky\\A.mdl", false), "Environment\\Sky\\Felwood.mdl");
  // A game list without sky 0 (not read yet): none.
  assert.equal(shownSkyPath(none, [], "", true), "");
});

test("war3mapExtra.txt's TimeOfDay fixes the hour the view is lit at: dawn 6, noon 12, dusk 18, midnight 0", () => {
  const hour = (n: number) => mapFixedHour(readMapExtra(`[MapExtraInfo]\nTimeOfDay=${n}\n`));
  assert.deepEqual([1, 2, 3, 4].map(hour), [6, 12, 18, 0]);
  // Not fixed (0), absent, or a number the editor doesn't offer: the view's own hour.
  assert.deepEqual([0, 5, -1].map(hour), [null, null, null]);
  assert.equal(mapFixedHour(readMapExtra("")), null);
});

test("the hours are the World Editor's: a lighting model whose sun's red runs with the hour read them back", () => {
  // we-drive, SD, branch feat-night-ground-lights (make-picture-checks.mjs hour0..hour4): the map's own lighting
  // model with the sun's red hour / 24, green 0.5, blue 1 - hour / 24; the ground's red over green at TimeOfDay 0 (not
  // fixed: the editor stands at 06:00), 1, 2, 3 and 4. 18:00 lit as noon on Lordaeron's own lighting comes from the
  // classic ground's white ambient light (tone.ts classicGroundLight), not from another hour.
  const redOverGreen = [0.7111, 0.7111, 1.4329, 2.1545, 0];
  const measured = redOverGreen.map((r) => (6 * r) / redOverGreen[0]);
  [1, 2, 3, 4].forEach((t) => {
    const h = mapFixedHour(readMapExtra(`[MapExtraInfo]\nTimeOfDay=${t}\n`))!;
    assert.ok(Math.abs(h - measured[t]) < 0.3, `TimeOfDay ${t}: ${h} against the editor's ${measured[t].toFixed(2)}`);
  });
});
