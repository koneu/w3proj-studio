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
  const names = Array.from({ length: n }, (_, i) => `war3mapImported\\f${i}.txt`);
  const files = Object.fromEntries(names.map((i, k) => [`map/${i.replace(/\\/g, "/")}`, `nothing ${k}`]));
  // Counts how often an import of the list is read: a lookup of every import for each file is n * n = 9 million.
  let reads = 0;
  const imports = new Proxy(names, { get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); } });
  const used = await usedImports(projectOf(files), imports);
  assert.equal(used.size, 0);
  assert.ok(reads < 10 * n, `${reads} reads of the import list for ${n} imports and files`);
});

test("usedImports: raw binary data is searched like before (case, non-ASCII bytes, extension dropped)", async () => {
  const bytes = new Uint8Array([0xff, 0x00, ...new TextEncoder().encode("Textures\\Rock.BLP"), 0x80, ...new TextEncoder().encode("units\\Orc.MDX")]);
  const w3 = {
    workspace: { files: () => [{ path: "map/war3map.w3u" }], readText: async () => "", readBytes: async () => bytes },
  } as unknown as W3Api;
  const used = await usedImports(w3, ["Textures\\rock.blp", "units\\orc.mdl", "units\\other.mdx"]);
  assert.deepEqual([...used].sort(), ["Textures\\rock.blp", "units\\orc.mdl"]);
});
