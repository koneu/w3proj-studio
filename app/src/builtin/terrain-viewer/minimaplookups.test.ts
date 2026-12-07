import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { markImport } from "../../lib/modecache";
import type { Terrain } from "../../lib/terrain/w3e";
import { batched, clearTileColors, MINIMAP_LOOKUPS, minimapBase, minimapGround, minimapObjects, MinimapStopped } from "./minimapgen";
import type { Placed } from "./objectskins";

// How the doodads' colours are looked up: each type once, several at a time, drawn in the doodads' order all the same;
// kept for the next picture; stopped when nobody waits for it.

const tick = () => new Promise<void>((done) => setTimeout(done, 1));
const at = (id: string, i: number) => ({ id, position: [i, 0, 0] as [number, number, number] });

test("minimapObjects: types looked up once, at most MINIMAP_LOOKUPS at a time, and the objects in the doodads' order whichever ends first", async () => {
  const types = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const rows = new Map(types.map((id) => [id, { showInMM: "1", useMMColor: "0", pathTex: "none" }]));
  const doodads = Array.from({ length: 200 }, (_, i) => at(types[(i * 7) % 20], i));
  let running = 0, most = 0;
  const asked: string[] = [], ended: string[] = [];
  const objects = await minimapObjects(doodads, {
    rows, bases: new Map(), footprint: async () => 1,
    modelColor: async (type) => {
      asked.push(type);
      most = Math.max(most, ++running);
      // The first asked for take longest.
      for (let i = 20 - Number(type.slice(1)); i > 0; i--) await tick();
      running--;
      ended.push(type);
      return [Number(type.slice(1)), 0, 0];
    },
  });
  assert.deepEqual([...asked].sort(), [...types].sort(), "each type once");
  assert.equal(most, MINIMAP_LOOKUPS);
  assert.notDeepEqual(ended, asked, "control: they didn't end in the order they were asked for");
  assert.deepEqual(objects.map((o) => [o.x, o.rgb[0]]), doodads.map((d, i) => [i, Number(d.id.slice(1))]));
});

test("minimapObjects: the doodads as they stood when asked, whatever is moved or changed during the lookups", async () => {
  const rows = new Map(["a", "b"].map((id) => [id, { showInMM: "1", useMMColor: "0", pathTex: "none" }]));
  const doodads = [at("a", 1), at("b", 2)];
  const objects = await minimapObjects(doodads, { rows, bases: new Map(), footprint: async () => 1, modelColor: async (type) => {
    doodads[0].position[0] = 99;
    doodads[1].id = "gone";
    await tick();
    return type === "a" ? [1, 1, 1] : [2, 2, 2];
  } });
  assert.deepEqual(objects.map((o) => [o.x, o.rgb[0]]), [[1, 1], [2, 2]]);
});

test("minimapObjects: stopped, it looks up nothing more and gives no half picture", async () => {
  const types = Array.from({ length: 30 }, (_, i) => `t${i}`);
  const rows = new Map(types.map((id) => [id, { showInMM: "1", useMMColor: "0", pathTex: "none" }]));
  let live = true, asked = 0;
  const tables = { rows, bases: new Map(), footprint: async () => 1, modelColor: async (): Promise<[number, number, number]> => { if (++asked === 8) live = false; await tick(); return [1, 2, 3]; } };
  await assert.rejects(minimapObjects(types.map(at), tables, () => live), MinimapStopped);
  await tick();
  await tick();
  assert.ok(asked >= 8 && asked < 8 + MINIMAP_LOOKUPS, `${asked} asked`);
  // Nothing of the stopped one holds the next one's places.
  live = true;
  assert.equal((await minimapObjects(types.map(at), { ...tables, modelColor: async () => [1, 2, 3] }, () => live)).length, 30);
});

test("batched: what is asked for at once, and while a call is on its way, goes together; a failed call fails its own asks only", async () => {
  const calls: string[][] = [];
  const get = batched(async (keys: string[]) => { calls.push(keys); await tick(); if (keys.includes("bad")) throw new Error("no"); return keys.map((k) => k.toUpperCase()); });
  const first = ["a", "b"].map(get);
  await Promise.resolve();
  await Promise.resolve();
  const second = ["bad", "c"].map((k) => get(k).catch((e: Error) => e.message));
  assert.deepEqual(await Promise.all(first), ["A", "B"]);
  assert.deepEqual(await Promise.all(second), ["no", "no"]);
  assert.equal(await get("d"), "D");
  assert.deepEqual(calls, [["a", "b"], ["bad", "c"], ["d"]]);
  await assert.rejects(batched(async () => [])("x"), /1 asked for, 0 answered/);
});

const slk = (rows: string[][]) => ["ID;PWXL;N;E", ...rows.flatMap((row, y) => row.map((v, x) => `C;X${x + 1};Y${y + 1};K"${v}"`)), "E"].join("\r\n");
const KINDS = ["One0", "Two0", "Old0"];
const tables: Record<string, string> = {
  "TerrainArt\\Terrain.slk": slk([["tileID", "dir", "file"], ["Qdrt", "TerrainArt\\Q", "Q_Dirt"]]),
  "TerrainArt\\CliffTypes.slk": slk([["cliffID", "texDir", "texFile"]]),
  "TerrainArt\\Water.slk": slk([["waterID", "height", "mmAlpha", "mmRed", "mmGreen", "mmBlue"]]),
  "Doodads\\Doodads.slk": slk([["doodID", "showInMM", "useMMColor", "pathTex"], ...KINDS.map((id) => [id, "1", "0", "PathTextures\\P.tga"])]),
  "Units\\DestructableData.slk": slk([["DestructableID"]]),
  "Doodads\\DoodadSkins.txt": KINDS.map((id) => `[${id}]\r\nnumVar=1\r\nfile=Doodads\\Q\\${id}`).join("\r\n"),
};
function tga([r, g, b]: number[]): Uint8Array {
  const t = new Uint8Array(18 + 4);
  t[2] = 2; t[12] = 1; t[14] = 1; t[16] = 32; t[17] = 0x28;
  t.set([b, g, r, 255], 18);
  return t;
}
const mdl = (texture: string) => new TextEncoder().encode(`Version { FormatVersion 800, }\nModel "m" { NumGeosets 0, BlendTime 150, }\nTextures 1 {\n\tBitmap { Image "${texture}", }\n}\n`);
const terrain = { width: 3, height: 3, offsetX: 0, offsetY: 0, tileset: "Q", groundTiles: ["Qdrt"], cliffTiles: [],
  corners: Array.from({ length: 9 }, () => ({ texture: 0, layer: 2, height: 0, water: 0, hasWater: false })) } as unknown as Terrain;

/** A game whose Old0 is stored in the 3.0 art layer only, all types showing one texture; `imports` are the map's own. */
function game() {
  const files = new Map<string, Uint8Array>([
    ["TerrainArt\\Q\\Q_Dirt.blp", tga([50, 60, 70])], ["PathTextures\\P.tga", tga([255, 255, 255])], ["Textures\\Q.blp", tga([10, 20, 30])],
    ...KINDS.map((id) => [`Doodads\\Q\\${id}.mdx`, mdl("Textures\\Q.blp")] as const),
  ]);
  const imports = new Map<string, Uint8Array>(), reads: string[] = [], resolves: string[][] = [];
  const state = { fail: "", mode: "hd" };
  const w3 = {
    settings: { get: (k: string) => (k === "game.graphicsMode" ? state.mode : undefined) },
    game: {
      readText: async (p: string) => tables[p] ?? "",
      resolveMany: async (paths: string[]) => { resolves.push(paths); await tick(); return paths.map((p) => (p.includes("Old0") ? `War3.w3mod:_de.w3mod:${p}` : `War3.w3mod:${p}`)); },
    },
    workspace: { files: () => [] },
  } as unknown as W3Api;
  const read = async (p: string) => {
    reads.push(p);
    await tick();
    if (p === state.fail) throw new Error("the storage is busy");
    const own = imports.get(p);
    if (own) return markImport(own);
    const f = files.get(p);
    if (!f) throw new Error(`not found: ${p}`);
    return f;
  };
  const colors = async (live?: () => boolean) => (await minimapBase(w3, terrain, KINDS.map(at) as unknown as Placed[], read, live)).objects.map((o) => o.rgb);
  return { w3, read, imports, reads, resolves, state, colors };
}

test("minimapBase: a texture several types show is read once, the next picture reads nothing, and where files are stored is asked in batches", async () => {
  clearTileColors();
  const g = game();
  const want = [[10, 20, 30], [10, 20, 30], [183, 183, 183]];
  assert.deepEqual(await g.colors(), want, "the one in the 3.0 layer only is grey in HD");
  for (const p of ["Textures\\Q.blp", "PathTextures\\P.tga", "Doodads\\Q\\One0.mdx"]) assert.equal(g.reads.filter((r) => r === p).length, 1, p);
  assert.equal(g.reads.some((r) => r.includes("Old0")), false);
  assert.deepEqual(g.resolves[0], KINDS.map((id) => `Doodads\\Q\\${id}.mdx`));
  const before = g.reads.length;
  assert.deepEqual(await g.colors(), want);
  assert.equal(g.reads.length, before, "kept");
  // Another graphics mode has its own files; the game's read again: so are these.
  g.state.mode = "de";
  assert.deepEqual(await g.colors(), [[10, 20, 30], [10, 20, 30], [10, 20, 30]]);
  g.state.mode = "hd";
  const inHd = g.reads.length;
  clearTileColors();
  await g.colors();
  assert.ok(g.reads.length > inHd, "control: forgotten, read again");
});

test("minimapBase: a colour from the map's own file, or one a read failed for, isn't kept for the next picture", async () => {
  clearTileColors();
  const g = game();
  g.imports.set("Textures\\Q.blp", tga([200, 0, 0]));
  assert.deepEqual((await g.colors())[0], [200, 0, 0]);
  g.imports.set("Textures\\Q.blp", tga([0, 200, 0]));
  assert.deepEqual((await g.colors())[0], [0, 200, 0], "the changed import");
  g.imports.clear();
  g.state.fail = "Textures\\Q.blp";
  assert.notDeepEqual((await g.colors())[0], [10, 20, 30], "control: unreadable now");
  g.state.fail = "Doodads\\Q\\One0.mdx";
  assert.deepEqual((await g.colors()).slice(0, 2), [[10, 20, 30], [10, 20, 30]], "the model was read before: kept");
  clearTileColors();
  assert.deepEqual((await g.colors()).slice(0, 2), [[183, 183, 183], [10, 20, 30]]);
  g.state.fail = "";
  assert.deepEqual((await g.colors())[0], [10, 20, 30], "read again once it can be");
  // The ground's too: it is read while the map opens.
  clearTileColors();
  const tile = async () => (await minimapGround(g.w3, terrain, g.read)).tileColor("Qdrt");
  g.state.fail = "TerrainArt\\Q\\Q_Dirt.blp";
  assert.deepEqual(await tile(), [128, 128, 128]);
  g.state.fail = "";
  assert.deepEqual(await tile(), [50, 60, 70]);
});

test("minimapBase: a stopped picture doesn't spoil the one that takes over, and reads no further", async () => {
  clearTileColors();
  const g = game();
  let live = true;
  const first = assert.rejects(g.colors(() => live), MinimapStopped);
  while (!g.reads.some((r) => r.endsWith(".mdx"))) await tick();
  live = false;
  const second = g.colors();
  await first;
  assert.deepEqual(await second, [[10, 20, 30], [10, 20, 30], [183, 183, 183]]);
  assert.equal(g.reads.filter((r) => r === "Doodads\\Q\\One0.mdx").length, 1, "what was on its way is shared");

  clearTileColors();
  const alone = game();
  live = true;
  const stopped = assert.rejects(alone.colors(() => live), MinimapStopped);
  while (!alone.reads.some((r) => r.endsWith(".mdx"))) await tick();
  live = false;
  await stopped;
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(alone.reads.includes("Textures\\Q.blp"), false, "the models' textures aren't read any more");
});

test("a map info or object data that is there but can't be read stops the minimap, naming the file", async () => {
  const g = game();
  const withFile = (name: string, text: string) => ({ ...g.w3, workspace: { ...g.w3.workspace, files: () => [{ path: `map/${name}.json` }], readText: async () => text } }) as unknown as W3Api;
  const base = (w3: W3Api) => minimapBase(w3, terrain, KINDS.map(at) as unknown as Placed[], g.read);
  for (const name of ["war3map.w3i", "war3map.w3d", "war3map.w3b"]) {
    await assert.rejects(base(withFile(name, "{ half")), new RegExp(`${name.replace(".", "\\.")} can't be read`));
    await base(withFile(name, "{}"));
  }
  assert.deepEqual((await base(withFile("war3map.w3i", JSON.stringify({ cameraComplements: [1, 2, 3, 4] })))).margins, [1, 2, 3, 4], "control: it is read");
});

test("minimapGround: the ground's colours without a doodad's table or model read, the same as the whole picture's", async () => {
  clearTileColors();
  const g = game();
  const ground = await minimapGround(g.w3, terrain, g.read);
  assert.deepEqual(g.reads, ["TerrainArt\\Q\\Q_Dirt_Diffuse.blp", "TerrainArt\\Q\\Q_Dirt.blp"]);
  const whole = await minimapBase(g.w3, terrain, KINDS.map(at) as unknown as Placed[], g.read);
  assert.deepEqual([ground.tileColor("Qdrt"), ground.margins, ground.waterColor], [[50, 60, 70], whole.margins, whole.waterColor]);
  assert.equal("objects" in ground, false);
  assert.equal(whole.objects.length, 3);
});
