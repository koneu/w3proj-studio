import assert from "node:assert/strict";
import { test } from "node:test";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import type { McpToolHandler, W3Api } from "../../extensions/api";
import { writeW3e } from "../../lib/terrain/w3e";
import { w3eToText } from "../../lib/terrain/w3etext";
import { openHeadlessTerrainDoc } from "./headlessdoc";
import { registerMcpTools } from "./mcptools";
import { newTerrain, type NewMapOptions } from "./newmap";

function slk(rows: string[][]) {
  const out = ["ID;PWXL;N;E"];
  rows.forEach((row, y) => row.forEach((v, x) => {
    if (v !== "") out.push(`C;X${x + 1};Y${y + 1};K"${v}"`);
  }));
  return [...out, "E"].join("\r\n");
}

/** `confirm`: the user's answer to an AI tool's question; `unsaved`: the files with unsaved changes. */
function makeFixture(w3iText?: string, opts: { ownEditor?: () => unknown; openPaths?: () => string[]; confirm?: () => Promise<boolean>; unsaved?: () => string[] } = {}) {
  /** What New Map did: the project made, the tabs closed, the project opened. */
  const switched: string[] = [];
  const terrain = newTerrain({
    width: 32,
    height: 32,
    tileset: "L",
    groundTiles: ["Ldrt", "Lgrs"],
    cliffTiles: ["CLdi"],
    baseTile: "Ldrt",
    layer: 2,
    water: "none",
    noise: false,
    customTiles: false,
  } as unknown as NewMapOptions);

  const projectFiles = new Map<string, string>([
    ["map/war3map.w3e.txt", w3eToText(writeW3e(terrain))],
    ["map/war3map.doo.json", JSON.stringify({ version: 8, subversion: 11, skinIds: true, doodads: [], specials: [] })],
    ["map/war3mapUnits.doo.json", JSON.stringify({ version: 8, subversion: 11, skinIds: true, units: [] })],
    ["map/war3map.w3i.json", w3iText ?? JSON.stringify({
      editorVersion: 6090,
      tileset: "L",
      playableWidth: 32,
      playableHeight: 32,
      cameraBounds: [0, 0, 0, 0, 0, 0, 0, 0],
      cameraComplements: [0, 0, 0, 0],
    })],
  ]);

  const gameFiles: Record<string, string> = {
    "UI\\WorldEditData.txt": "[TileSets]\r\nL=Lordaeron Summer\r\n",
    "TerrainArt\\Terrain.slk": slk([
      ["tileID", "comment", "walkable", "flyable", "buildable"],
      ["Ldrt", "Dirt", "1", "1", "1"],
      ["Lgrs", "Grass", "1", "1", "1"],
    ]),
    "TerrainArt\\CliffTypes.slk": slk([
      ["cliffID", "groundTile"],
      ["CLdi", "Ldrt"],
      ["CLgr", "Lgrs"],
    ]),
    "TerrainArt\\Water.slk": slk([["waterID", "height"], ["LSha", "-0.7"]]),
    "Doodads\\Doodads.slk": slk([["doodID", "pathTex"], ["LD00", "_"]]),
    "Doodads\\DoodadSkins.txt": "[LD00]\r\nfile=Doodads\\Test\r\nminScale=0.8\r\nmaxScale=1.2\r\ncanPlaceRandScale=1\r\nnumVar=1\r\n",
    "Units\\DestructableData.slk": slk([["DestructableID", "pathTex", "walkable"]]),
    "Units\\DestructableSkin.txt": "",
    "Units\\UnitData.slk": "ID;P\nE",
    "Units\\UnitBalance.slk": "ID;P\nE",
    "Units\\UnitSkin.txt": "",
    "Units\\ItemSkin.txt": "",
    "Units\\MiscGame.txt": "",
    "Units\\MiscData.txt": "",
    "Units\\AbilityData.slk": slk([["alias", "code"]]),
  };

  const settings = new Map<string, unknown>([["game.graphicsMode", "sd"]]);
  const edits: McpEditsService = {
    async edit(_title, change, follow) {
      const updates = await change(async (p) => projectFiles.get(p) ?? null);
      if (!updates.length) return false;
      for (const u of updates) {
        if (u.text === null) projectFiles.delete(u.path);
        else projectFiles.set(u.path, u.text);
      }
      await follow?.(false);
      return true;
    },
  };

  const w3 = {
    settings: {
      get: <T>(k: string, fallback?: T) => (settings.has(k) ? settings.get(k) : fallback) as T,
      set: () => Promise.resolve(),
      inspect: () => ({}),
    },
    game: {
      readText: async (p: string) => {
        if (p in gameFiles) return gameFiles[p];
        throw new Error(`not found: ${p}`);
      },
      readBytes: async (p: string) => {
        throw new Error(`not found: ${p}`);
      },
    },
    workspace: {
      project: () => ({ root: "/proj", opening: "open-1" }),
      files: () => [...projectFiles.keys()].map((path) => ({ path })),
      readText: async (p: string) => {
        const text = projectFiles.get(p);
        if (text === undefined) throw new Error(`missing: ${p}`);
        return text;
      },
      writeText: async (p: string, text: string) => { projectFiles.set(p, text); },
      readBytes: async (p: string) => {
        throw new Error(`unexpected binary read: ${p}`);
      },
      open: async () => { switched.push("open"); throw new Error("far enough"); },
    },
    editors: {
      activePath: () => null,
      openPaths: () => opts.openPaths?.() ?? [],
      unsavedPaths: () => opts.unsaved?.() ?? [],
      open: async () => undefined,
      saveAll: async () => undefined,
      closeAll: async () => { switched.push("closeAll"); },
    },
    window: {
      confirm: () => opts.confirm?.() ?? Promise.reject(new Error("unexpected question")),
      withProgress: <T>(_title: string, task: () => Promise<T>) => task(),
    },
    services: {
      get: async <T>(id: string) => {
        if (id === MCP_EDITS_SERVICE) return edits as unknown as T;
        throw new Error(`no service: ${id}`);
      },
    },
    backend: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "codec_canonicalize") return String(args.text);
        if (cmd === "fs_exists") return false;
        if (cmd === "project_create") { switched.push("create"); return null; }
        throw new Error(`unexpected backend invoke: ${cmd}`);
      },
    },
    mcp: {
      registerTool: (name: string, handler: McpToolHandler) => {
        tools.set(name, handler);
        return { dispose() {} };
      },
    },
  } as unknown as W3Api;

  const tools = new Map<string, McpToolHandler>();
  let liveEditorCalls = 0;
  let derivedCalls = 0;
  let rebuildSoonCalls = 0;

  registerMcpTools(w3, {
    liveEditor: async () => {
      liveEditorCalls++;
      throw new Error("liveEditor should not be called");
    },
    terrainDoc: async (use = "edit") => {
      const doc = await openHeadlessTerrainDoc(w3, {
        deriveSaved: async () => { derivedCalls++; },
      });
      if (use === "edit" && doc.locked) throw new Error(doc.locked);
      return doc;
    },
    ownEditor: () => (opts.ownEditor?.() ?? null) as ReturnType<Parameters<typeof registerMcpTools>[1]["ownEditor"]>,
    editorOf: () => null,
    refuseLostView: () => {},
    rebuildSoon: () => { rebuildSoonCalls++; },
    rebuilding: {
      run: (job) => job(),
      runWithin: async (job) => ({ ran: true, value: await job() }),
    },
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const fn = tools.get(name);
    assert.ok(fn, `tool ${name} registered`);
    return fn(args, { progress: () => {} });
  };

  return { call, projectFiles, switched, get liveEditorCalls() { return liveEditorCalls; }, get derivedCalls() { return derivedCalls; }, get rebuildSoonCalls() { return rebuildSoonCalls; } };
}

test("headless terrain document powers non-WebGL MCP tools without calling liveEditor", async () => {
  const f = makeFixture();

  const info = await f.call("terrain_info") as { tilesInMap: string[]; tilesets: { id: string }[] };
  assert.deepEqual(info.tilesInMap, ["Ldrt", "Lgrs"]);
  assert.equal(info.tilesets[0]?.id, "L");

  const tiles = await f.call("list_ground_tiles") as { tiles: { id: string }[] };
  assert.ok(tiles.tiles.some((t) => t.id === "Lgrs"));

  const route = await f.call("check_path", { from: [0, 0], to: [256, 256] }) as { walkable: boolean };
  assert.equal(route.walkable, true);

  const sculpted = await f.call("sculpt_terrain", { mode: "raise", amount: 64, left: -256, bottom: -256, right: 256, top: 256 }) as { corners: number };
  assert.ok(sculpted.corners > 0);

  const painted = await f.call("paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 }) as { corners: number };
  assert.ok(painted.corners > 0);

  const dryPlace = await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }], dryRun: true }) as { wouldPlace: number };
  assert.equal(dryPlace.wouldPlace, 1);

  const placed = await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }] }) as { placed: number };
  assert.equal(placed.placed, 1);
  const doo = JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: { id: string }[] };
  assert.equal(doo.doodads.length, 1);
  assert.equal(doo.doodads[0].id, "LD00");

  const cleanup = await f.call("clean_up_tiles", { dryRun: true }) as { dryRun: boolean; unusedTiles: string[] };
  assert.equal(cleanup.dryRun, true);

  await f.call("rebuild_map", { parts: ["wpm", "minimap"] });
  assert.equal(f.derivedCalls, 1);
  assert.ok(f.rebuildSoonCalls >= 3);
  assert.equal(f.liveEditorCalls, 0);
});

test("headless terrain document allows reads and blocks edits when war3map.w3i is unreadable", async () => {
  const f = makeFixture("{not valid json");

  const info = await f.call("terrain_info") as { tilesInMap: string[] };
  assert.deepEqual(info.tilesInMap, ["Ldrt", "Lgrs"]);

  await assert.rejects(
    () => f.call("sculpt_terrain", { mode: "raise", amount: 32, left: -128, bottom: -128, right: 128, top: 128 }),
    /war3map\.w3i/,
  );
  await assert.rejects(
    () => f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }] }),
    /war3map\.w3i/,
  );
  assert.equal(f.liveEditorCalls, 0);
});

test("new_map: an edit made while its question waits stops it, before a project is made or a tab closed", async () => {
  let unsaved: string[] = [];
  const typing = makeFixture(undefined, { unsaved: () => unsaved, confirm: async () => { unsaved = ["map/war3map.w3i.json"]; return true; } });
  await assert.rejects(typing.call("new_map", { name: "Next", folder: "/maps" }), /Not changed: map\/war3map\.w3i\.json has unsaved changes/);
  assert.deepEqual(typing.switched, []);
  // Control: nothing typed, the yes makes the map and closes the tabs.
  const quiet = makeFixture(undefined, { confirm: async () => true });
  await assert.rejects(quiet.call("new_map", { name: "Next", folder: "/maps" }), /far enough/);
  assert.deepEqual(quiet.switched, ["create", "closeAll", "open"]);
});

// app-smoke mcpReplaceSnap (CI, 2026-12-06): the terrain editor opened again (an outside change reported late) while an
// object tool applied Snap and Fix Doodads on Load through it; its session had ended, the rules did nothing, and the
// tool wrote the doodads as stored. The rules go through the editor that is there once it's done.
test("an object tool's open rules go through the terrain editor that replaced one closing under them", async () => {
  type Entry = { id: string; position: number[] };
  const ruled: string[] = [];
  let current: unknown = null;
  const editor = (name: string, rules: (list: Entry[]) => Promise<void>) => ({
    root: "/proj", ready: async () => {},
    handle: { objects: {
      openRules: async (list: Entry[]) => { ruled.push(name); await rules(list); },
      doodadLights: async () => () => null,
    } },
  });
  const second = editor("second", async (list) => { for (const e of list) e.position = [64, 64, 0]; });
  // The first one closes while it works (its session ends: nothing done) and the second comes a moment later.
  const first = editor("first", async () => { current = null; setTimeout(() => { current = second; }, 30); });
  current = first;
  const f = makeFixture(undefined, { ownEditor: () => current, openPaths: () => ["map/war3map.w3e.txt"] });
  f.projectFiles.set("map/war3map.doo.json", JSON.stringify({ version: 8, subversion: 11, skinIds: true, specials: [],
    doodads: [{ id: "LD00", skinId: "LD00", variation: 0, position: [10, 10, 0], angle: 0, scale: [1, 1, 1], flags: 2, life: 100, editorId: 0 }] }));
  await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 512, y: 512 }] });
  const doo = JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: Entry[] };
  assert.deepEqual(doo.doodads[0].position.slice(0, 2), [64, 64], `the stored doodad as the second editor's rules put it (rules by ${ruled.join(", ")})`);
  assert.deepEqual(ruled.slice(0, 2), ["first", "second"]);
});
