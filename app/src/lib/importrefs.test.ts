import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../extensions/api";
import { usedImports } from "./importrefs";

/** A project of `files` (path → text), as much of the workspace as usedImports asks for. */
function projectOf(files: Record<string, string>): W3Api {
  const list = Object.keys(files).map((path) => ({ path }));
  return {
    workspace: {
      files: () => list,
      readText: async (p: string) => files[p] ?? "",
      readBytes: async (p: string) => new TextEncoder().encode(files[p] ?? ""),
    },
  } as unknown as W3Api;
}

test("usedImports: a file refers to other imports, not to itself", async () => {
  const imports = ["war3mapImported\\a.txt", "war3mapImported\\b.blp", "war3mapImported\\c.blp"];
  const used = await usedImports(projectOf({
    "map/war3mapImported/a.txt": "war3mapImported\\\\a.txt war3mapImported\\\\b.blp",
    "map/war3mapImported/b.blp": "",
    "map/war3map.j": "call Foo(\"war3mapImported\\\\C.blp\")",
  }), imports);
  assert.deepEqual([...used].sort(), ["war3mapImported\\b.blp", "war3mapImported\\c.blp"]);
  // Control: only the file's own name in its own text counts for nothing.
  const own = await usedImports(projectOf({ "map/war3mapImported/a.txt": "war3mapImported\\\\a.txt" }), imports);
  assert.equal(own.size, 0);
});

test("usedImports: thousands of imports and files don't cost a lookup of every import for each file", async () => {
  const n = 3000;
  const imports = Array.from({ length: n }, (_, i) => `war3mapImported\\f${i}.txt`);
  const files = Object.fromEntries(imports.map((i, k) => [`map/${i.replace(/\\/g, "/")}`, `nothing ${k}`]));
  const started = performance.now();
  const used = await usedImports(projectOf(files), imports);
  const took = performance.now() - started;
  assert.equal(used.size, 0);
  // The lookup of each file's own import took a path made for each of the 3000 imports, 9 million in all: seconds.
  assert.ok(took < 1500, `took ${Math.round(took)} ms`);
});
