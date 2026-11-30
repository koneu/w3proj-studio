// End-to-end pack preparation (map-project prepare + map-script followFlags / forPack): a vJASS map with
// namesToStringTable and dropUnusedStrings edits still compiles JassHelper at most once and ends fresh with updated
// destructable GAME_PLACED flags, while a hand-edited kept script leaves destructable flags untouched.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../extensions/api";
import { SCRIPT_LANGUAGES_SERVICE, type ScriptLanguage, type ScriptLanguagesService } from "../extensions/services";
import { activate as activateProject } from "../builtin/map-project/index";
import { activate as activateScript } from "../builtin/map-script/index";
import { scriptHash } from "../lib/script/guard";
import { readFixture } from "../lib/testhelpers/testutil";
import { defaultTriggerFile } from "../lib/triggers/defaults";

const fixture = (name: string): string => readFixture("mini-map", "map", name);
const DEST_SLK = 'ID;PWXL;N;E\nC;Y1;X1;K"DestructableID"\nC;Y2;X1;K"ATtr"\nC;Y3;X1;K"LOtr"\nE\n';

function prepareProject(opts: { mode: "generated" | "kept"; files?: Record<string, string> }) {
  const root = "/maps/PreparePack";
  const triggerFile = defaultTriggerFile("Melee");
  triggerFile.items.push({ id: 20, type: 8, name: "Tree", description: "", isComment: 0, enabled: true, isCustom: true, initiallyOff: false, runOnInit: false, parent: 0, ecas: [] });
  const triggerScript = "library TreeLib\r\n    function UseTree takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n";

  const info = JSON.parse(fixture("war3map.w3i.json")) as { players: { name: string }[]; name: string };
  info.players[0].name = "Player One";
  info.name = "TRIGSTR_999";
  const doo = JSON.parse(fixture("war3map.doo.json")) as { doodads: { flags: number }[] };
  doo.doodads[0].flags = 2;
  doo.doodads[1].flags = 2;

  const files = new Map<string, string>([
    ["map/war3map.w3i.json", JSON.stringify(info)],
    ["map/war3map.doo.json", JSON.stringify(doo)],
    ["map/war3mapUnits.doo.json", fixture("war3mapUnits.doo.json")],
    ["map/war3map.wts", `${fixture("war3map.wts")}\r\nSTRING 99\r\n{\r\nUnused\r\n}\r\n`],
    ...(opts.files ? Object.entries(opts.files) : []),
  ]);

  let recordedSources: Record<string, string> | null = null;
  let stored = false;
  let compileCount = 0;
  let langService: ScriptLanguagesService | undefined;
  const commands = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const none = { dispose() {} };
  const notFound = (p: string) => new Error(`${p}: No such file or directory (os error 2)`);
  const read = async (p: string) => {
    const v = files.get(p);
    if (v === undefined) throw notFound(p);
    return v;
  };
  const snapshotSources = () => {
    const out: Record<string, string> = {};
    for (const [k, v] of files) {
      if (k.startsWith("map/") && !/^map\/war3map\.(j|lua)$/i.test(k)) out[k.slice(4)] = scriptHash(v);
    }
    return out;
  };

  const w3 = {
    output: { channel: () => ({ append() {}, clear() {}, show() {} }) },
    statusBar: { add: () => ({ text: "", tooltip: "", dispose() {} }) },
    services: {
      provide: (id: string, s: unknown) => { if (id === SCRIPT_LANGUAGES_SERVICE) langService = s as ScriptLanguagesService; return none; },
      get: async () => null,
    },
    settings: { get: (k: string, d?: unknown) => (k === "script.generateOnSave" ? true : d), onDidChange: () => none },
    game: {
      readText: async (p: string) => (p === "Units\\DestructableData.slk" ? DEST_SLK : ""),
      read: async (p: string) => { throw notFound(p); },
    },
    window: { showInfo: async () => undefined, showWarning: async () => undefined, showError: async () => undefined, notify: async () => undefined, withProgress: (_t: string, fn: () => Promise<unknown>) => fn() },
    editors: { isDirty: () => false, unsavedPaths: () => [], saveAll: async () => 0, registerProvider: () => none, open: async () => {} },
    commands: {
      register: (id: string, fn: (...a: unknown[]) => unknown) => { commands.set(id, async (...a) => fn(...a)); return none; },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: () => none },
    workspace: {
      project: () => ({ root, name: "PreparePack", manifest: {}, default_output: `${root}/build/out.w3x` }),
      files: () => [...files.keys()].map((path) => ({ path, size: 1, modified: 1 })),
      filesReady: async () => {},
      resolve: (p: string) => `${root}/${p}`,
      readText: read,
      readBytes: async (p: string) => new TextEncoder().encode(await read(p)),
      writeText: async (p: string, t: string) => { files.set(p, t); if (opts.mode === "generated" && p === "map/war3map.j") stored = true; },
      writeBytes: async (p: string, b: Uint8Array) => { files.set(p, new TextDecoder().decode(b)); if (opts.mode === "generated" && p === "map/war3map.j") stored = true; },
      delete: async (p: string) => { files.delete(p); },
      onDidChange: () => none,
      onDidSave: () => none,
      readTriggers: async () => ({
        file: triggerFile,
        custom: { reforged: true, version: 1, comment: "", header: null, texts: [null, triggerScript] },
        files: ["map/triggers/Melee.j", "map/triggers/Tree.j"], headerFile: null, stored: {}, language: "jass", script: opts.mode, warnings: [],
      }),
    },
    backend: {
      listen: async () => none,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "script_state") {
          if (opts.mode !== "generated") return { mode: opts.mode, stored: false };
          const same = recordedSources !== null && JSON.stringify(recordedSources) === JSON.stringify(snapshotSources());
          return { mode: "generated", freshness: stored && same ? "fresh" : "stale", stored, changed: [] };
        }
        if (command === "script_sources") return snapshotSources();
        if (command === "script_record") { recordedSources = { ...(args.sources as Record<string, string>) }; return null; }
        if (command === "fs_exists") return files.has(String(args.path));
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        if (command === "project_strays") return [];
        if (command === "project_files_partial") return { files: [], unreadable: [] };
        throw new Error(`unexpected ${command}`);
      },
    },
  };

  activateScript(w3 as unknown as W3Api, { extensionId: "w3.mapScript", extensionPath: null, subscriptions: [] } as ExtensionContext);
  activateProject(w3 as unknown as W3Api, { extensionId: "w3.mapProject", extensionPath: null, subscriptions: [] } as ExtensionContext);
  const lang: ScriptLanguage = {
    id: "vjass",
    title: "vJASS (JassHelper)",
    detect: ({ texts, script }) => texts.some((t) => /\blibrary\b/.test(t)) || script.includes("//globals from"),
    compile: async ({ script }) => { compileCount++; return `//globals from TreeLib:\n${script}`; },
  };
  langService!.register(lang);

  return {
    compiles: () => compileCount,
    preparePack: () => commands.get("w3.project.preparePack")!(),
    doodadFlags: () => (JSON.parse(files.get("map/war3map.doo.json")!) as { doodads: { flags: number }[] }).doodads.map((d) => d.flags),
    scriptState: () => w3.backend.invoke("script_state", { root }) as Promise<{ mode: string; freshness?: string }>,
  };
}

test("w3.project.preparePack on a generated vJASS map compiles once, updates destructable flags and ends fresh", async () => {
  const p = prepareProject({ mode: "generated" });
  await p.preparePack();
  assert.equal(p.compiles(), 1, "JassHelper compiled once across full preparePack");
  assert.deepEqual(p.doodadFlags(), [0, 2]);
  assert.equal((await p.scriptState()).freshness, "fresh");
});

test("w3.project.preparePack on a hand-edited kept vJASS map compiles at most once and leaves destructable flags alone", async () => {
  const p = prepareProject({
    mode: "kept",
    files: { "map/war3map.j": "//globals from WorldEditor:\nfunction main takes nothing returns nothing\nendfunction\n" },
  });
  await p.preparePack();
  assert.equal(p.compiles(), 1);
  assert.deepEqual(p.doodadFlags(), [2, 2]);
});
