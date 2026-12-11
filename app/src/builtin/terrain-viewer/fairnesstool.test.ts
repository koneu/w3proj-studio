// The fairness_report tool's reading (fairnesstool.ts): a map's placed objects and the game's tables become the
// report's input: starts, mines (nearest own, expansion), camps with their levels, trees by the destructable table,
// buildable cells from the pathing flags. The handler's arguments and the settings' defaults.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { NO_BUILD } from "../../lib/terrain/pathing";
import { parseW3e } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { readFixture } from "../../lib/testhelpers/testutil";
import { fairnessReport, fairnessSettings, fairnessTool } from "./fairnesstool";
import type { WalkSource } from "./meleefacts";

const terrain = parseW3e(w3eFromText(readFixture("mini-map", "map", "war3map.w3e.txt")));
const WIDTH = (terrain.width - 1) * 4, HEIGHT = (terrain.height - 1) * 4;

/** A SYLK table of these columns and rows, as the game's .slk files are. */
const slk = (cols: string[], rows: string[][]) => ["ID;P", ...[cols, ...rows].flatMap((r, y) => r.map((v, x) => `C;Y${y + 1};X${x + 1};K"${v}"`))].join("\n");

/** The cell centre (column, row) in world units. */
const at = (cx: number, cy: number): [number, number] => [terrain.offsetX + cx * 32 + 16, terrain.offsetY + cy * 32 + 16];

function w3(settings: Record<string, number> = {}): W3Api {
  const tables: Record<string, string> = {
    "Units\\UnitBalance.slk": slk(["unitBalanceID", "level"], [["ngnb", "3"], ["ngol", "0"]]),
    "Units\\DestructableData.slk": slk(["DestructableID", "targType"], [["LTlt", "tree"], ["BTtw", "debris"]]),
  };
  return {
    workspace: { project: () => ({ root: "/p" }), files: () => [], readText: async () => "", readBytes: async () => new Uint8Array() },
    game: { readText: async (p: string) => tables[p] ?? "" },
    settings: { get: (k: string) => settings[k] },
    backend: { invoke: async () => { throw new Error("no backend"); } },
  } as unknown as W3Api;
}

/** Two starts, a mine at each (gold 12500 and 5000), a camp of two level-3 creeps, three trees and a rock, a no-build cell. */
function map(): WalkSource {
  const unit = (id: string, [x, y]: [number, number], player: number, extra: object = {}) => ({ id, position: [x, y, 0], angle: 0, scale: [1, 1, 1], player, ...extra });
  const doodad = (id: string, [x, y]: [number, number]) => ({ id, position: [x, y, 0], angle: 0, scale: [1, 1, 1], variation: 0 });
  const list = [
    unit("sloc", at(1, 4), 0), unit("sloc", at(14, 4), 1),
    unit("ngol", at(1, 1), 15, { gold: 12500 }), unit("ngol", at(14, 1), 15, { gold: 5000 }),
    unit("ngnb", at(7, 6), 24), unit("ngnb", at(8, 6), 24),
    doodad("LTlt", at(3, 3)), doodad("LTlt", at(4, 3)), doodad("LTlt", at(12, 3)), doodad("BTtw", at(6, 3)),
  ];
  return {
    terrain,
    pathing: async () => { const cells = new Uint8Array(WIDTH * HEIGHT); cells[0] = NO_BUILD; return { cells, width: WIDTH, height: HEIGHT }; },
    blockers: async () => new Uint8Array(WIDTH * HEIGHT),
    list: () => list as never,
    baseOf: () => undefined,
  };
}

test("the report reads starts, mines, camps with levels, trees by the destructable table and room from the pathing flags", async () => {
  const r = (await fairnessReport(w3(), map(), { radius: 10000 }))!;
  assert.equal(r.starts.length, 2);
  assert.equal(r.starts[1].player, 1);
  const rows = new Map(r.rows.map((x) => [x.id, x]));
  assert.ok(rows.get("mine.own")!.cells.every((c) => c.value !== null), "each start has a mine within reach");
  assert.equal(rows.get("camp.1.level")!.cells[0].text, "6 (2 creeps)", "two level-3 creeps from UnitBalance.slk");
  // The rock isn't a tree; the first start has the two near trees in reach, the second one.
  assert.deepEqual(rows.get("lumber")!.cells.map((c) => c.value), [3, 3], "all three trees are within a walk of 1500 on this small map");
  // Room: every cell of the map within a huge radius, but the one no-build cell.
  assert.equal(rows.get("room")!.cells[0].value, WIDTH * HEIGHT - 1);
  assert.equal(r.radius, 10000);
});

test("a tree beyond the walk range isn't counted (control for the range)", async () => {
  const r = (await fairnessReport(w3(), map(), { walkRange: 150 }))!;
  const lumber = r.rows.find((x) => x.id === "lumber")!;
  assert.deepEqual(lumber.cells.map((c) => c.value), [2, 1], "near the first start: two trees, near the second one");
  assert.ok(!lumber.differs, "one tree apart is within the floor");
});

test("the tool takes its numbers from the arguments over the settings, and refuses bad ones", async () => {
  const doc = { terrain };
  const tool = (settings: Record<string, number>) => fairnessTool(w3(settings), async () => doc, () => map(), () => fairnessSettings(w3(settings)));
  const fromSettings = (await tool({ "terrain.fairness.tolerance": 40, "terrain.fairness.walkRange": 700, "terrain.fairness.radius": 300 })({})) as { tolerance: number; walkRange: number; radius: number };
  assert.deepEqual([fromSettings.tolerance, fromSettings.walkRange, fromSettings.radius], [40, 700, 300]);
  const given = (await tool({ "terrain.fairness.tolerance": 40 })({ tolerance: 0, radius: 200 })) as { tolerance: number; walkRange: number; radius: number };
  assert.deepEqual([given.tolerance, given.walkRange, given.radius], [0, 1500, 200], "arguments win; what neither gives is the default");
  await assert.rejects(tool({})({ radius: 0 }), /radius must be a number above 0/);
  await assert.rejects(tool({})({ tolerance: "ten" }), /tolerance must be a number of 0 or more/);
});

test("a map without start locations answers plainly", async () => {
  const src = map();
  const bare: WalkSource = { ...src, list: () => src.list().filter((e) => e.id !== "sloc") };
  const r = (await fairnessReport(w3(), bare))!;
  assert.deepEqual(r.rows, []);
  assert.match(r.notes[0], /no start locations/);
});
