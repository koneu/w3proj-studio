import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../extensions/api";
import { isImportName, sizeReport, sizeRows, type PackedSizes } from "./sizereport";

const sizes: PackedSizes = {
  files: [
    { name: "war3mapImported\\big.blp", size: 9000, packed: 5000 },
    { name: "war3mapImported\\model.mdl", size: 3000, packed: 1000 },
    { name: "war3map.w3u", size: 800, packed: 400 },
    { name: "war3mapPreview.tga", size: 300, packed: 300 },
    { name: "Units\\Human\\Footman\\Footman.mdx", size: 200, packed: 200 },
    { name: "(listfile)", size: 100, packed: 90 },
  ],
  overhead: 1010,
  total: 8000,
};

test("sizeRows: unused imports, map files, files loaded by name and replaced game files", () => {
  const r = sizeRows(sizes, new Set(["war3mapimported\\model.mdl"]), new Set(["units\\human\\footman\\footman.mdx"]));
  const by = (n: string) => r.rows.find((x) => x.name === n)!;
  assert.equal(by("war3mapImported\\big.blp").unused, true, "nothing names it");
  assert.equal(by("war3mapImported\\model.mdl").unused, false, "named");
  assert.equal(by("war3map.w3u").note, "map file");
  assert.equal(by("(listfile)").unused, false);
  assert.equal(by("war3mapPreview.tga").note, "loaded by name");
  assert.equal(by("war3mapPreview.tga").unused, false);
  assert.equal(by("Units\\Human\\Footman\\Footman.mdx").note, "replaces a game file");
  assert.deepEqual(r.unused, { count: 1, packed: 5000 });
  assert.equal(r.gameChecked, true);
  assert.equal(by("war3mapImported\\big.blp").share, 5000 / 8000);
  // Control: a replaced game file the game wasn't asked about is judged by its references.
  const blind = sizeRows(sizes, new Set(), null);
  assert.equal(blind.rows.find((x) => x.name.startsWith("Units"))!.unused, true);
  assert.equal(blind.gameChecked, false);
});

test("isImportName: the map's own files, the archive's lists and chapter maps are not imports", () => {
  for (const n of ["war3map.j", "war3mapMap.blp", "(listfile)", "(attributes)", "war3mapSkin.w3u", "_Locales\\deDE.w3mod\\war3map.wts", "chapter1.w3x"]) assert.equal(isImportName(n), false, n);
  for (const n of ["war3mapImported\\a.mdx", "war3mapPreview.tga", "Sounds\\x.wav", "_HD.w3mod\\units\\a.mdx"]) assert.equal(isImportName(n), true, n);
});

/** A workspace of `files` (path → text) that answers pack_sizes with `packed`. */
function projectOf(files: Record<string, string>, packed: PackedSizes, root = "/p"): { w3: W3Api; calls: unknown[]; project: { root: string } | null } {
  const state = { project: { root } as { root: string } | null };
  const calls: unknown[] = [];
  const w3 = {
    workspace: {
      project: () => state.project,
      filesReady: async () => {},
      files: () => Object.keys(files).map((path) => ({ path })),
      readText: async (p: string) => files[p] ?? "",
      readBytes: async (p: string) => new TextEncoder().encode(files[p] ?? ""),
    },
    backend: { invoke: async (cmd: string, args: unknown) => { calls.push([cmd, args]); return packed; } },
    game: { resolveMany: async (names: string[]) => names.map(() => null) },
  } as unknown as W3Api;
  return { w3, calls, get project() { return state.project; }, set project(v) { state.project = v; } };
}

test("sizeReport: an import a unit's model field names is used, one nothing names is unused, in any spelling", async () => {
  const { w3, calls } = projectOf({
    "map/war3map.w3u.json": JSON.stringify({ custom: [{ id: "h000", mods: [{ field: "umdl", value: "WAR3MAPIMPORTED\\model.mdx" }] }] }),
    "map/war3mapImported/model.mdl": "",
    "map/war3mapImported/big.blp": "",
  }, sizes);
  const r = await sizeReport(w3, { attributes: true });
  assert.deepEqual(calls, [["pack_sizes", { root: "/p", attributes: true }]]);
  assert.equal(r.rows.find((x) => x.name === "war3mapImported\\model.mdl")!.unused, false, ".mdl named as .mdx in other case");
  assert.equal(r.rows.find((x) => x.name === "war3mapImported\\big.blp")!.unused, true);
  assert.equal(r.rows.reduce((n, x) => n + x.packed, r.overhead), r.total, "the files and the overhead are the total");
});

test("sizeReport: a project that changed while it worked gets no answer", async () => {
  const p = projectOf({}, sizes);
  p.w3.backend.invoke = (async () => { p.project = { root: "/other" }; return sizes; }) as never;
  await assert.rejects(sizeReport(p.w3), /project changed/);
  p.project = null;
  await assert.rejects(sizeReport(p.w3), /no project/);
});
