import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import type { TerrainToolGroup } from "../../extensions/services";
import { activate, FILE } from "./core";

/** The pathing group's filter of a pathing map made with no terrain editor open, over a project whose overrides `read` gives. */
async function filter(read: () => Promise<string>) {
  const groups: TerrainToolGroup[] = [], warnings: string[] = [];
  const w3 = {
    services: { get: async () => ({ registerToolGroup: (g: TerrainToolGroup) => { groups.push(g); return { dispose() {} }; } }) },
    workspace: { readText: (p: string) => (p === FILE ? read() : Promise.reject(new Error(`unexpected ${p}`))) },
    window: { showWarning: (m: string) => { warnings.push(m); } },
  } as unknown as W3Api;
  activate(w3, { subscriptions: [] } as unknown as ExtensionContext);
  await new Promise((r) => setTimeout(r, 0));
  const cells = new Uint8Array(16).fill(8);
  const error = await Promise.resolve(groups[0].filterSavedPathing!(cells, 4, 4)).then(() => null, (e: Error) => e.message);
  return { cells: [...cells], error, warnings };
}

const file = (width: number, height: number) => JSON.stringify({ format: "w3proj.pathing/1", width, height, cells: [[1, 0, 2, 8]] });
const plain = Array.from({ length: 16 }, () => 8);

test("pathing overrides that are there but can't be read stop the pathing map, naming the file; a missing file has none", async () => {
  const bad: [string, () => Promise<string>][] = [
    ["not JSON", async () => "{ cells: oops"],
    ["not an overrides file", async () => JSON.stringify({ hello: 1 })],
    ["locked", () => Promise.reject(`${FILE}: The process cannot access the file. (os error 32)`)],
    ["not UTF-8", () => Promise.reject("NOT_UTF8")],
  ];
  for (const [what, read] of bad) {
    const r = await filter(read);
    assert.match(r.error ?? "", /^\.w3proj\/pathing\.json can't be read \(/, what);
    assert.deepEqual(r.cells, plain, what);
  }
  for (const gone of [`${FILE}: No such file or directory (os error 2)`, `${FILE}: The system cannot find the path specified. (os error 3)`]) {
    assert.deepEqual(await filter(() => Promise.reject(gone)), { cells: plain, error: null, warnings: [] });
  }
  // Control: a good file is applied; one of another size is ignored, and that is said.
  assert.deepEqual((await filter(async () => file(4, 4))).cells, plain.map((c, i) => (i === 1 ? 2 : c)));
  const other = await filter(async () => file(8, 8));
  assert.deepEqual([other.cells, other.error, other.warnings.length], [plain, null, 1]);
});
