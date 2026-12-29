// The melee guide's worked example (mcp-server/guides/example.md), run call by call through the tools on the game's own
// data: it has to do what it says. Skipped without the game (and the release CLI that reads it); the corpus tier needs it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { gameFiles } from "../lib/testhelpers/gamefiles";
import { skipOrFail } from "../lib/testhelpers/testutil";
import { exampleCalls, MELEE_EXAMPLE } from "../builtin/mcp-server/guides";
import { makeFixture } from "../builtin/terrain-viewer/toolfixture";

test("the example's calls all work, and give the numbers the guide quotes", async (ctx) => {
  const gameFile = (p: string) => gameFiles([p.replace(/\\/g, "/")])[0]?.bytes ?? null;
  if (!gameFile("Units/UnitData.slk")) return skipOrFail(ctx, "no game or release CLI (.game-path, target/release/w3proj)");
  // As new_map makes the default size: 96 x 96 tiles, 6 round the playable 84 x 84 (here without its start location).
  const w3i = JSON.stringify({ editorVersion: 6090, tileset: "L", playableWidth: 84, playableHeight: 84, cameraBounds: [-4864, -4992, 4864, 4608, -4864, 4608, 4864, -4992], cameraComplements: [6, 6, 6, 6], players: [{}, {}] });
  const f = makeFixture(w3i, { size: 96, gameFile });
  const answers: { name: string; answer: Record<string, unknown> }[] = [];
  for (const [name, args] of exampleCalls(MELEE_EXAMPLE.text)) answers.push({ name, answer: await f.call(name, args) as Record<string, unknown> });
  const of = (name: string) => answers.filter((a) => a.name === name).map((a) => a.answer);
  for (const a of of("place_objects")) assert.equal(a.skipped, 0, JSON.stringify(a));
  for (const a of of("set_water")) { assert.equal(a.surface, 24); assert.equal(a.lowBank, undefined, JSON.stringify(a)); }
  assert.deepEqual(of("check_path").map((a) => [a.walkable, a.length]), [[true, 12698], [true, 12698], [true, 5038]]);
  const [melee] = of("check_melee") as unknown as { errors: number; findings: { rule: string }[]; measures: { starts: { mine: number; nearestTree: number; treesWithin1000: number }[] } }[];
  assert.equal(melee.errors, 0);
  assert.deepEqual(melee.findings.map((x) => x.rule), ["camps"]);
  assert.deepEqual(melee.measures.starts.map((s) => [s.mine, s.nearestTree, s.treesWithin1000]), [[771, 580, 47], [771, 580, 47]]);
  // A mirrored map: nothing differs, and the lumber is counted.
  const [fair] = of("fairness_report") as unknown as { differing: number; rows: { id: string; cells: { value: number }[] }[] }[];
  assert.equal(fair.differing, 0);
  const lumber = fair.rows.find((r) => r.id === "lumber")!.cells.map((c) => c.value);
  assert.ok(lumber[0] > 20 && lumber[0] === lumber[1], String(lumber));
});
