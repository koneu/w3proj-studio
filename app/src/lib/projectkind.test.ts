import assert from "node:assert/strict";
import { test } from "node:test";
import { isFilesProject, noMapSentence } from "./projectkind";
import { requireMap } from "./formats/mapdoc";
import type { W3Api } from "../extensions/api";

const w3With = (project: unknown) => ({ workspace: { project: () => project } }) as unknown as W3Api;

test("only a manifest with [project] kind = \"files\" is a files project", () => {
  assert.equal(isFilesProject({ manifest: { project: { kind: "files" } } }), true);
  for (const p of [null, undefined, {}, { manifest: null }, { manifest: { format: 1 } }, { manifest: { project: {} } }, { manifest: { project: { kind: "map" } } }]) {
    assert.equal(isFilesProject(p as never), false, JSON.stringify(p));
  }
});

test("the sentence names the folder, the key and what was asked", () => {
  assert.equal(noMapSentence("/p", "pack"), `/p is a files project (w3proj.toml [project] kind = "files"): it has no map to pack`);
});

test("requireMap fails for no project and for a files project, and gives a map project", () => {
  const map = { root: "/m", manifest: { format: 1 } };
  assert.equal(requireMap(w3With(map)), map);
  assert.throws(() => requireMap(w3With(null)), /No project is open/);
  assert.throws(() => requireMap(w3With({ root: "/f", manifest: { project: { kind: "files" } } }), "check"),
    /^Error: \/f is a files project \(w3proj\.toml \[project\] kind = "files"\): it has no map to check$/);
});
