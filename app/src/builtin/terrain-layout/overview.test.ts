import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { W3Api } from "../../extensions/api";
import { fixturePath } from "../../lib/testhelpers/testutil";
import { isOverview, loadOverviews } from "./overview";

// The mini map's ground (5×3 corners) cut into a west (corners 0–2) and an east subterrain (3–4).
const W3E = readFileSync(`${fixturePath("mini-map")}/map/war3map.w3e.txt`, "utf8");
const LAYOUT = JSON.stringify({ subterrains: [
  { name: "west", folder: "west", x: 0, y: 0, w: 3, h: 3 },
  { name: "east", folder: "east", x: 3, y: 0, w: 2, h: 3 },
] });

/** A fake project: files with a modified counter each, the cache writes counted, terrain_whole counted. */
function project() {
  const files = new Map<string, { text: string; modified: number }>([
    ["map/terrain/terrain.json", { text: LAYOUT, modified: 1 }],
    ["map/terrain/west/terrain.txt", { text: "x", modified: 1 }],
    ["map/terrain/east/terrain.txt", { text: "x", modified: 1 }],
    ["map/terrain/west/units.json", { text: JSON.stringify({ units: [{}, {}] }), modified: 1 }],
    ["map/terrain/east/doodads.json", { text: JSON.stringify({ doodads: [{}, {}, {}] }), modified: 1 }],
    ["map/terrain/east/regions.json", { text: JSON.stringify({ regions: [{}] }), modified: 1 }],
  ]);
  const log = { whole: 0, writes: [] as string[] };
  const w3 = {
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => [...files].map(([path, f]) => ({ path, size: f.text.length, modified: f.modified })),
      readText: async (p: string) => { const f = files.get(p); if (!f) throw new Error(`${p}: not found (os error 2)`); return f.text; },
      writeText: async (p: string, text: string) => { log.writes.push(p); files.set(p, { text, modified: 1 }); },
    },
    backend: { invoke: async (cmd: string) => { if (cmd !== "terrain_whole") throw new Error(cmd); log.whole++; return { text: W3E, subterrains: [] }; } },
  } as unknown as W3Api;
  return { w3, files, log };
}
const colors = async () => (slot: number): [number, number, number] => [slot * 60, 100, 100];

test("the overviews hold the pictures and counts, written to build/overview and read back without drawing again", async () => {
  const p = project();
  const first = (await loadOverviews(p.w3, colors, 0))!;
  const west = first.get("west"), east = first.get("east");
  assert.ok(isOverview(west) && isOverview(east), JSON.stringify([west, east]));
  assert.deepEqual(west.counts, { units: 2, doodads: 0, regions: 0 });
  assert.deepEqual(east.counts, { units: 0, doodads: 3, regions: 1 });
  assert.deepEqual([west.width, west.height, east.width, east.height], [3, 3, 2, 3]);
  assert.deepEqual(p.log.writes.sort(), ["build/overview/east.json", "build/overview/west.json"]);
  assert.equal(p.log.whole, 1);

  p.log.writes.length = 0;
  const again = (await loadOverviews(p.w3, colors, 0))!;
  assert.equal(p.log.whole, 1, "current caches: the ground isn't assembled again");
  assert.deepEqual(p.log.writes, []);
  assert.deepEqual(again.get("east"), east);
});

test("a change in one subterrain's files makes only its overview again", async () => {
  const p = project();
  await loadOverviews(p.w3, colors, 0);
  p.log.writes.length = 0;
  p.files.set("map/terrain/east/units.json", { text: JSON.stringify({ units: [{}, {}, {}, {}] }), modified: 2 });
  const after = (await loadOverviews(p.w3, colors, 0))!;
  assert.deepEqual(p.log.writes, ["build/overview/east.json"]);
  assert.equal(p.log.whole, 2);
  const east = after.get("east");
  assert.ok(isOverview(east));
  assert.equal(east.counts.units, 4);
  // The cache file isn't the project's terrain: writing it didn't make the next run draw again.
  p.log.writes.length = 0;
  await loadOverviews(p.w3, colors, 0);
  assert.deepEqual(p.log.writes, []);
});

test("an object file that is there but can't be read gives that subterrain an error, not a count of 0", async () => {
  const p = project();
  p.files.set("map/terrain/west/units.json", { text: "{ not json", modified: 1 });
  const got = (await loadOverviews(p.w3, colors, 0))!;
  const west = got.get("west");
  assert.ok(west && !isOverview(west) && /west\/units\.json can't be read/.test(west.error));
  assert.ok(isOverview(got.get("east")), "the other one is drawn");
  assert.ok(!p.log.writes.includes("build/overview/west.json"), "nothing is cached for it");
});

test("a damaged cache file is made again", async () => {
  const p = project();
  await loadOverviews(p.w3, colors, 0);
  p.files.set("build/overview/west.json", { text: "{ not json", modified: 1 });
  p.log.writes.length = 0;
  const got = (await loadOverviews(p.w3, colors, 0))!;
  assert.ok(isOverview(got.get("west")));
  assert.deepEqual(p.log.writes, ["build/overview/west.json"]);
});
