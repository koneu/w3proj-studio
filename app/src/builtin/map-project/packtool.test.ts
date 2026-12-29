import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedLike } from "../../lib/release";
import { packMap, type PackToolDeps } from "./packtool";

const group = (...problems: { severity: "error" | "warning"; message: string }[]) => ({ id: "jass", title: "Map script", problems }) as unknown as CheckedLike;

function project(over: Partial<PackToolDeps> = {}) {
  const did: string[] = [];
  const deps: PackToolDeps = {
    root: () => "/p", unsaved: () => [],
    prepare: async () => { did.push("prepare"); },
    runChecked: async () => { did.push("check"); return { checks: [group({ severity: "warning", message: "w" })], disabled: [], ignored: 0 }; },
    pack: async () => { did.push("pack"); return { output: "/p/build/M.w3x", files: 12, bytes: 3456, warnings: [] }; },
    ...over,
  };
  return { did, deps };
}

test("pack_map prepares, checks and packs, and answers with the path", async () => {
  const { did, deps } = project();
  assert.deepEqual(await packMap(deps, {}), { path: "/p/build/M.w3x", bytes: 3456, files: 12, problems: "0 errors, 1 warning" });
  assert.deepEqual(did, ["prepare", "check", "pack"]);
});

test("pack_map with unsaved changes touches nothing", async () => {
  const { did, deps } = project({ unsaved: () => ["map/war3map.w3i.json"] });
  await assert.rejects(packMap(deps, {}), /map\/war3map\.w3i\.json has unsaved changes, and packing would save them/);
  assert.deepEqual(did, []);
});

test("pack_map stops at errors, naming them, unless told to go on", async () => {
  const bad = { runChecked: async () => ({ checks: [group({ severity: "error", message: "line 3" }, { severity: "warning", message: "w" })], disabled: [], ignored: 0 }) };
  const { did, deps } = project(bad);
  await assert.rejects(packMap(deps, {}), /Not packed: 1 error, 1 warning\. jass: line 3\. Fix them .*ignoreProblems: true/);
  assert.deepEqual(did, ["prepare"]);
  assert.equal((await packMap(deps, { ignoreProblems: true })).path, "/p/build/M.w3x");
  await assert.rejects(packMap(deps, { ignoreProblems: "yes" }), /true or false/);
});

test("pack_map packs nothing when another project is opened under it, or the check was of none", async () => {
  let root = "/p";
  const { did, deps } = project({ root: () => root, prepare: async () => { root = "/other"; } });
  await assert.rejects(packMap(deps, {}), /Another project was opened/);
  assert.deepEqual(did, []);
  await assert.rejects(packMap(project({ runChecked: async () => ({ checks: [], disabled: [], ignored: 0 }) }).deps, {}), /weren't the open project's/);
});
