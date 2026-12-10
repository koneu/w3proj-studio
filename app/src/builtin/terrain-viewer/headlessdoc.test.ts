import assert from "node:assert/strict";
import { test } from "node:test";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import type { McpToolHandler, W3Api } from "../../extensions/api";
import { writeW3e } from "../../lib/terrain/w3e";
import { w3eToText } from "../../lib/terrain/w3etext";
import { projectOpening } from "../../lib/formats/mapdoc";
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

/** An opaque magenta picture of 4 x 4 cells: what a tree blocks. */
function treeTga(): Uint8Array {
  const head = new Uint8Array(18);
  head[2] = 2; head[12] = 4; head[14] = 4; head[16] = 24;
  return new Uint8Array([...head, ...Array.from({ length: 16 }, () => [255, 0, 255]).flat()]);
}

/** `confirm`: the user's answer to an AI tool's question; `unsaved`: the files with unsaved changes; `queued`: edits go
 *  one after the other, bound to their project, as through the real edit list; `project`: the project open now; `liveEditor`: the terrain editor. */
function makeFixture(w3iText?: string, opts: { ownEditor?: () => unknown; openPaths?: () => string[]; confirm?: () => Promise<boolean>; unsaved?: () => string[];
  queued?: boolean; project?: () => { root: string; open: number }; liveEditor?: () => Promise<unknown>; checkpoint?: () => void; create?: () => void; beforeWrite?: () => Promise<void> } = {}) {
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
    "Doodads\\Doodads.slk": slk([["doodID", "pathTex"], ["LD00", "_"], ["LD01", "PathTextures\\4x4Default.tga"]]),
    "Doodads\\DoodadSkins.txt": "[LD00]\r\nfile=Doodads\\Test\r\nminScale=0.8\r\nmaxScale=1.2\r\ncanPlaceRandScale=1\r\nnumVar=1\r\n[LD01]\r\nfile=Doodads\\Rock\r\nminScale=1\r\nmaxScale=1\r\nnumVar=1\r\n",
    "Units\\DestructableData.slk": slk([["DestructableID", "pathTex", "walkable"], ["LTlt", "PathTextures\\4x4Default.tga", "0"], ["LTl2", "PathTextures\\4x4Default.tga", "0"]]),
    "Units\\DestructableSkin.txt": "[LTlt]\r\nfile=Doodads\\Tree\r\nminScale=0.8\r\nmaxScale=1.2\r\nnumVar=1\r\n[LTl2]\r\nfile=Doodads\\Tree2\r\nminScale=0.8\r\nmaxScale=1.2\r\nnumVar=1\r\n",
    "Units\\UnitData.slk": "ID;P\nE",
    "Units\\UnitBalance.slk": "ID;P\nE",
    "Units\\UnitSkin.txt": "",
    "Units\\ItemSkin.txt": "",
    "Units\\MiscGame.txt": "",
    "Units\\MiscData.txt": "",
    "Units\\AbilityData.slk": slk([["alias", "code"]]),
  };

  const settings = new Map<string, unknown>([["game.graphicsMode", "sd"]]);
  const project = opts.project ?? (() => ({ root: "/proj", open: 1 }));
  // The edit list as mcp-server/edits.ts keeps it (edits.test.ts): one edit at a time, bound to the project opening given.
  let turn: Promise<unknown> = Promise.resolve();
  const edits: McpEditsService = {
    edit(title, change, follow, startedIn) {
      if (!opts.queued) return direct.edit(title, change, follow);
      const at = startedIn === undefined ? projectOpening(project()) : startedIn;
      const bound = () => { if (projectOpening(project()) !== at) throw new Error(`Not changed ("${title}"): another project was opened while it was under way.`); };
      const run = async () => { bound(); return direct.edit(title, change, follow, bound); };
      const mine = turn.then(run, run);
      turn = mine.catch(() => {});
      return mine;
    },
  };
  const direct = {
    async edit(_title: string, change: Parameters<McpEditsService["edit"]>[1], follow?: Parameters<McpEditsService["edit"]>[2], bound?: () => void) {
      const updates = await change(async (p) => { bound?.(); return projectFiles.get(p) ?? null; });
      if (!updates.length) return false;
      await opts.beforeWrite?.();
      bound?.();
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
      read: async (p: string) => {
        if (p === "PathTextures\\4x4Default.tga") return treeTga();
        throw new Error(`not found: ${p}`);
      },
    },
    commands: {
      execute: async (id: string) => {
        if (id !== "w3.checkpoints.create") throw new Error(`unexpected command: ${id}`);
        opts.checkpoint?.();
      },
    },
    workspace: {
      project,
      files: () => [...projectFiles.keys()].map((path) => ({ path })),
      readText: async (p: string) => {
        const text = projectFiles.get(p);
        if (text === undefined) throw new Error(`/proj/${p}: No such file or directory (os error 2)`);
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
        if (cmd === "project_create") { switched.push("create"); opts.create?.(); return null; }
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
      if (opts.liveEditor) return await opts.liveEditor() as Awaited<ReturnType<Parameters<typeof registerMcpTools>[1]["liveEditor"]>>;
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

  return { call, projectFiles, switched, settings, terrain, get liveEditorCalls() { return liveEditorCalls; }, get derivedCalls() { return derivedCalls; }, get rebuildSoonCalls() { return rebuildSoonCalls; } };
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

test("new_map: an edit or another project while the game's files are read or the project is made stops it", async () => {
  let unsaved: string[] = [];
  const typing = makeFixture(undefined, { unsaved: () => unsaved, confirm: async () => true, create: () => { unsaved = ["map/war3map.w3i.json"]; } });
  await assert.rejects(typing.call("new_map", { name: "Next", folder: "/maps" }), /unsaved changes.*Next.* was made already/);
  assert.deepEqual(typing.switched, ["create"], "no tab closed");
  let open = 1;
  const switching = makeFixture(undefined, { project: () => ({ root: "/proj", open }), confirm: async () => { open = 2; return true; } });
  await assert.rejects(switching.call("new_map", { name: "Next", folder: "/maps" }), /another project was opened/);
  assert.deepEqual(switching.switched, []);
});

type PlacedRow = { id: string; position: number[] };
const doodadsOf = (f: { projectFiles: Map<string, string> }) => (JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: PlacedRow[] }).doodads;
/** How many pairs of 4 x 4 trees cover the same ground. */
const overlaps = (list: PlacedRow[]) => list.reduce((n, a, i) => n + list.slice(i + 1).filter((b) => Math.abs(a.position[0] - b.position[0]) < 128 && Math.abs(a.position[1] - b.position[1]) < 128).length, 0);

test("object tools started together don't place onto each other", async () => {
  const at = { id: "LTlt", x: 512, y: 512 }, box = { left: -512, bottom: -512, right: 512, top: 512 };
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", { objects: [at] }],
    ["scatter_objects", { ids: ["LTlt"], ...box, shape: "box", density: 1 }],
    ["fill_rows", { id: "LTlt", ...box, spacingX: 128, spacingY: 128 }],
    ["fill_forest", { ids: ["LTlt"], avoid: [{ left: 1200, bottom: 1200, right: 1500, top: 1500 }], ways: 0 }],
  ];
  for (const [name, args] of calls) {
    const f = makeFixture(undefined, { queued: true });
    const both = await Promise.allSettled([f.call(name, { ...args, seed: 1 }), f.call(name, { ...args, seed: 2 })]);
    assert.equal(both[0].status, "fulfilled", `${name}: ${String((both[0] as PromiseRejectedResult).reason)}`);
    const list = doodadsOf(f);
    assert.ok(list.length > 0, name);
    assert.equal(overlaps(list), 0, `${name}: of ${list.length}`);
  }
  // Control: the count sees two trees on one spot.
  const f = makeFixture(undefined, { queued: true });
  await Promise.all([1, 2].map(() => f.call("place_objects", { objects: [at], ignoreRoom: true })));
  assert.equal(overlaps(doodadsOf(f)), 1);
});

test("an object moved while the ground under its new place is raised stands on the new ground", async () => {
  let writing: (() => void) | null = null, hold: Promise<void> | null = null;
  const f = makeFixture(undefined, { queued: true, beforeWrite: async () => { writing?.(); await hold; } });
  await f.call("place_objects", { objects: [{ id: "LD00", x: -1024, y: -1024 }] });
  const before = doodadsOf(f)[0].position[2];
  // The move starts while the raised ground is about to be written, and gets as far as it can before it is.
  let release = () => {};
  hold = new Promise((r) => { release = r; });
  const started = new Promise<void>((r) => { writing = r; });
  const raising = f.call("sculpt_terrain", { mode: "raise", amount: 64, left: -256, bottom: -256, right: 256, top: 256, shape: "box" });
  await started;
  const moving = f.call("move_object", { kind: "doodads", index: 0, id: "LD00", x: 0, y: 0 });
  await new Promise((r) => setTimeout(r, 50));
  release();
  await Promise.all([raising, moving]);
  const [moved] = doodadsOf(f);
  assert.deepEqual(moved.position.slice(0, 2), [0, 0]);
  assert.ok(moved.position[2] > before + 32, `z ${moved.position[2]}, was ${before}`);
});

test("a tool whose project is switched while it reads writes nothing into the one open now", async () => {
  let open = 1;
  const f = makeFixture(undefined, { queued: true, project: () => ({ root: "/proj", open }) });
  const was = new Map(f.projectFiles);
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }],
    ["scatter_objects", { ids: ["LTlt"], left: -512, bottom: -512, right: 512, top: 512 }],
    ["paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 }],
    ["reserve_area", { name: "base", left: 0, bottom: 0, right: 512, top: 512, mirror: true }],
  ];
  for (const [name, args] of calls) {
    const running = f.call(name, args);
    open++;
    await assert.rejects(running, /another project was opened/, name);
    assert.deepEqual(f.projectFiles, was, name);
  }
  // Control: without a switch each is written.
  for (const [name, args] of calls) await f.call(name, args);
  assert.notDeepEqual(f.projectFiles, was);
});

test("a file that says where there is room, there but unreadable, stops the placing tools before anything is written", async () => {
  const tree = { objects: [{ id: "LTlt", x: 512, y: 512 }] };
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", tree],
    ["scatter_objects", { ids: ["LTlt"], left: -512, bottom: -512, right: 512, top: 512 }],
    ["fill_forest", { ids: ["LTlt"], avoid: [{ left: 1200, bottom: 1200, right: 1500, top: 1500 }], ways: 0 }],
    ["check_path", { from: [0, 0], to: [256, 256] }],
  ];
  for (const name of ["war3map.doo", "war3mapUnits.doo", "war3map.w3d", "war3map.w3b", "war3map.w3u"]) {
    for (const [tool, args] of calls) {
      const f = makeFixture();
      f.projectFiles.set(`map/${name}.json`, "{ half");
      const was = new Map(f.projectFiles);
      await assert.rejects(f.call(tool, args), new RegExp(`${name.replace(".", "\\.")} can't be read`), `${tool}, ${name}`);
      assert.deepEqual(f.projectFiles, was, `${tool}, ${name}`);
    }
  }
  // A map without these files has nothing there: the tools work (the doodads' own file is what they write).
  for (const [tool, args] of calls) {
    const f = makeFixture();
    f.projectFiles.delete("map/war3mapUnits.doo.json");
    await f.call(tool, args);
  }
  // A ground tool needs no unit data.
  const ground = makeFixture();
  ground.projectFiles.set("map/war3map.w3u.json", "{ half");
  await ground.call("paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 });
});

test("reserved areas that can't be read aren't none: nothing is placed, reserved or released, and the file stays", async () => {
  const RESERVED = ".w3proj/reserved-areas.json", area = { left: 256, bottom: 256, right: 768, top: 768 };
  const calls: [string, Record<string, unknown>][] = [
    ["list_reserved_areas", {}],
    ["reserve_area", { name: "new", ...area }],
    ["release_area", { name: "base" }],
    ["place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }],
    ["scatter_objects", { ids: ["LTlt"], ...area }],
    ["fill_rows", { id: "LTlt", ...area, spacingX: 128, spacingY: 128 }],
  ];
  for (const text of ["[{ half", "{}", "[{\"name\":\"base\"}]", "[null]"]) {
    for (const [tool, args] of calls) {
      const f = makeFixture();
      f.projectFiles.set(RESERVED, text);
      const was = new Map(f.projectFiles);
      await assert.rejects(f.call(tool, args), /reserved-areas\.json can't be read/, `${tool}, ${text}`);
      assert.deepEqual(f.projectFiles, was);
    }
  }
  // Control: no file is none reserved, and what is reserved is read back.
  const f = makeFixture();
  assert.deepEqual(await f.call("list_reserved_areas"), []);
  await f.call("reserve_area", { name: "base", ...area });
  await f.call("reserve_area", { name: "road", points: [[0, 0], [512, 0]], width: 256 });
  assert.deepEqual((await f.call("list_reserved_areas") as { name: string }[]).map((r) => r.name), ["base", "road"]);
  await assert.rejects(f.call("place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }), /reserved area/);
});

/** A terrain editor for set_tileset and resize_map that keeps what they asked of it. */
function fakeEditor(f: () => ReturnType<typeof makeFixture>) {
  const done: string[] = [];
  let removals = 0;
  const handle = {
    get terrain() { return f().terrain; },
    setTileset: () => { done.push("setTileset"); },
    replaceGroundTiles: () => { done.push("tiles"); },
    setMapTileset: async () => { done.push("mapTileset"); },
    resizeRemovals: async () => removals,
    resizeMap: async () => { done.push("resize"); return { removed: removals }; },
  };
  return { done, set removals(n: number) { removals = n; }, editor: { handle, locked: null } };
}

test("set_tileset and resize_map look again after the question and the checkpoint", async () => {
  const run = async (tool: string, args: Record<string, unknown>, during: (s: { type(): void; switchProject(): void; editTerrain(): void; more(): void }) => void) => {
    let unsaved: string[] = [], open = 1;
    const e = fakeEditor(() => f);
    const f: ReturnType<typeof makeFixture> = makeFixture(undefined, {
      unsaved: () => unsaved, project: () => ({ root: "/proj", open }), liveEditor: async () => e.editor, confirm: async () => true,
      checkpoint: () => during({
        type: () => { unsaved = ["map/war3map.w3i.json"]; }, switchProject: () => { open = 2; }, more: () => { e.removals = 3; },
        editTerrain: () => { f.terrain.groundTiles.reverse(); f.terrain.offsetX -= 128; },
      }),
    });
    const error = await f.call(tool, args).then(() => null, (x: Error) => x.message);
    return { error, done: e.done };
  };
  for (const [tool, args, made] of [["set_tileset", { tileset: "L" }, ["setTileset", "tiles", "mapTileset"]], ["resize_map", { right: 32 }, ["resize"]]] as const) {
    const typed = await run(tool, args, (s) => s.type());
    assert.match(typed.error ?? "", /unsaved changes/, tool);
    assert.deepEqual(typed.done, [], tool);
    const switched = await run(tool, args, (s) => s.switchProject());
    assert.match(switched.error ?? "", /another project was opened/, tool);
    assert.deepEqual(switched.done, [], tool);
    const edited = await run(tool, args, (s) => s.editTerrain());
    assert.match(edited.error ?? "", /changed meanwhile/, tool);
    assert.deepEqual(edited.done, [], tool);
    // Control: nothing happened meanwhile.
    const quiet = await run(tool, args, () => {});
    assert.equal(quiet.error, null, tool);
    assert.deepEqual(quiet.done, made, tool);
  }
  const more = await run("resize_map", { right: 32 }, (s) => s.more());
  assert.match(more.error ?? "", /changed meanwhile/, "more objects would go than were asked about");
  assert.deepEqual(more.done, []);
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

test("place_objects overlap allow places a chain of doodads the default skips in part, and answers with a summary", async () => {
  const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "LD01", x: -512 + i * 96, y: 0, facing: 0 }));
  const skip = makeFixture();
  const refused = await skip.call("place_objects", { kind: "doodads", objects: chain(8) }) as { placed: number; skipped: number; skippedByReason: { reason: string; count: number; at: number[][] }[] };
  assert.ok(refused.placed < 8 && refused.skipped === 8 - refused.placed, JSON.stringify(refused));
  assert.ok(refused.skippedByReason.length <= 2 && refused.skippedByReason.every((g) => g.at.length <= 3));
  assert.equal(refused.skippedByReason.reduce((n, g) => n + g.count, 0), refused.skipped);
  // overlap "skip" spelled out is the default.
  const spelled = makeFixture();
  assert.equal(((await spelled.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "skip" })) as { placed: number }).placed, refused.placed);
  const allow = makeFixture();
  const dry = await allow.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "allow", dryRun: true }) as { wouldPlace: number; skipped: number };
  assert.deepEqual([dry.wouldPlace, dry.skipped], [8, 0]);
  const placed = await allow.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "allow" }) as { placed: number; skipped: number };
  assert.deepEqual([placed.placed, placed.skipped], [8, 0]);
  assert.equal(doodadsOf(allow).length, 8);
  // Control: allow is for doodads over doodads only. A tree (destructable) stands in the way as before, a place off the map is refused.
  await allow.call("place_objects", { objects: [{ id: "LTlt", x: 1024, y: 1024 }] });
  const over = { kind: "doodads", overlap: "allow", objects: [{ id: "LD01", x: 1024, y: 1024 }, { id: "LD01", x: 99999, y: 0 }] };
  await assert.rejects(allow.call("place_objects", over), /LTlt stands there.*off the map/);
  // Control: with one free spot among them the call places that one and summarises the other two.
  const some = await allow.call("place_objects", { ...over, objects: [...over.objects, { id: "LD01", x: 0, y: 800 }] }) as { placed: number; skipped: number };
  assert.deepEqual([some.placed, some.skipped], [1, 2]);
  await assert.rejects(allow.call("place_objects", { kind: "doodads", overlap: "some", objects: chain(1) }), /overlap must be/);
});

test("fill_forest mix clumps puts the types in groups, the same for a seed, with the counts", async () => {
  const f = makeFixture();
  const args = { ids: ["LTlt", "LTlt", "LTlt", "LTl2"], avoid: [{ left: 1500, bottom: 1500, right: 1800, top: 1800 }], ways: 0, seed: 7, dryRun: true };
  type Answer = { wouldPlant: number; byType: Record<string, number>; clustering: number; clumps?: number; mix?: string };
  const mixed = await f.call("fill_forest", args) as Answer;
  const clumped = await f.call("fill_forest", { ...args, mix: "clumps", clumpSize: 512 }) as Answer;
  assert.equal(mixed.clumps, undefined);
  assert.ok(clumped.clumps! > 5 && clumped.mix === "clumps", JSON.stringify(clumped));
  assert.equal(Object.values(clumped.byType).reduce((a, b) => a + b, 0), clumped.wouldPlant);
  assert.ok(clumped.wouldPlant === mixed.wouldPlant && clumped.byType.LTl2 > 0, JSON.stringify(clumped));
  assert.ok(clumped.clustering > mixed.clustering + 0.15, `${clumped.clustering} vs ${mixed.clustering}`);
  assert.deepEqual(await f.call("fill_forest", { ...args, mix: "clumps", clumpSize: 512 }), clumped);
  await assert.rejects(f.call("fill_forest", { ...args, clumpSize: 512 }), /clumpSize is for/);
  await assert.rejects(f.call("fill_forest", { ...args, mix: "blobs" }), /mix must be/);
});
