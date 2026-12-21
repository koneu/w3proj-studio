// For tests only: a small flat map project with made-up game data, and the terrain tools registered over it, as they run
// without an open terrain editor (headlessdoc.ts).

import { MCP_EDITS_SERVICE, PROBLEMS_SERVICE, type McpEditsService, type ProblemsService } from "../../extensions/services";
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
 *  one after the other, bound to their project, as through the real edit list; `project`: the project open now; `liveEditor`: the terrain editor;
 *  `problems`: the Problems service, when there is one;
 *  `size`: the map's tiles a side (32); `gameFile`: the installed game's files (gamefiles.ts) instead of the made-up ones. */
export function makeFixture(w3iText?: string, opts: { problems?: Pick<ProblemsService, "invisibleModels">; size?: number; gameFile?: (path: string) => Uint8Array | null; ownEditor?: () => unknown; openPaths?: () => string[]; confirm?: () => Promise<boolean>; unsaved?: () => string[];
  queued?: boolean; project?: () => { root: string; open: number }; liveEditor?: () => Promise<unknown>; checkpoint?: () => void; create?: () => void; beforeWrite?: () => Promise<void> } = {}) {
  const size = opts.size ?? 32;
  /** What New Map did: the project made, the tabs closed, the project opened. */
  const switched: string[] = [];
  const terrain = newTerrain({
    width: size,
    height: size,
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
      playableWidth: size,
      playableHeight: size,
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
    "Units\\UnitWeapons.slk": "ID;P\nE",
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
        const real = opts.gameFile?.(p);
        if (real) return new TextDecoder().decode(real).replace(/^\uFEFF/, "");
        if (!opts.gameFile && p in gameFiles) return gameFiles[p];
        throw new Error(`not found: ${p}`);
      },
      readBytes: async (p: string) => {
        throw new Error(`not found: ${p}`);
      },
      read: async (p: string) => {
        const real = opts.gameFile?.(p);
        if (real) return real;
        if (!opts.gameFile && p === "PathTextures\\4x4Default.tga") return treeTga();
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
        if (id === PROBLEMS_SERVICE && opts.problems) return opts.problems as unknown as T;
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
    if (!fn) throw new Error(`${name} is not registered`);
    return fn(args, { progress: () => {} });
  };

  return { call, projectFiles, switched, settings, terrain, get liveEditorCalls() { return liveEditorCalls; }, get derivedCalls() { return derivedCalls; }, get rebuildSoonCalls() { return rebuildSoonCalls; } };
}
