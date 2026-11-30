// Deduplicating JassHelper during pack: w3.script.followFlags and w3.script.forPack / map-project prepare
// compile at most once for a generated or Studio-owned vJASS script, update destructable GAME_PLACED flags
// accurately, never touch flags when the script on disk was hand-edited or comes from the World Editor, keep
// w3.scriptDiff compiling on demand, and never reuse a stale cached script across edits, options or projects.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorProvider, ExtensionContext, W3Api } from "../../extensions/api";
import { SCRIPT_LANGUAGES_SERVICE, type ScriptLanguage, type ScriptLanguagesService } from "../../extensions/services";
import { SCRIPT_STAMP, scriptHash } from "../../lib/script/guard";
import { readFixture } from "../../lib/testhelpers/testutil";
import { defaultTriggerFile } from "../../lib/triggers/defaults";
import { activate as activateScript } from "./index";

const fixture = (name: string): string => readFixture("mini-map", "map", name);

const DEST_SLK = 'ID;PWXL;N;E\nC;Y1;X1;K"DestructableID"\nC;Y2;X1;K"ATtr"\nC;Y3;X1;K"LOtr"\nE\n';
const GAME_COMMON = "native KillDestructable takes destructable d returns nothing\n";
const GAME_BLIZZARD = "function DoNothing takes nothing returns nothing\nendfunction\n";

interface HarnessOpts {
  mode?: "generated" | "kept" | null;
  freshness?: "fresh" | "stale";
  stored?: boolean;
  withVjass?: boolean;
  /** Initial files overriding the mini-map base. */
  files?: Record<string, string>;
  /** Triggers file and custom script referencing gg_dest_ATtr_0000 by default. */
  triggerScript?: string;
}

function makeHarness(opts: HarnessOpts = {}) {
  let root = "/maps/PackDedup";
  let projectObj = { root, name: "PackDedup", manifest: {}, default_output: `${root}/build/PackDedup.w3x` };
  let mode: "generated" | "kept" | null = opts.mode !== undefined ? opts.mode : "generated";
  let freshness: "fresh" | "stale" = opts.freshness ?? "stale";
  let stored = opts.stored ?? (mode === "generated");
  const triggerFile = defaultTriggerFile("Melee");
  triggerFile.items.push({ id: 20, type: 8, name: "Tree", description: "", isComment: 0, enabled: true, isCustom: true, initiallyOff: false, runOnInit: false, parent: 0, ecas: [] });

  const info = JSON.parse(fixture("war3map.w3i.json")) as Record<string, unknown>;
  const doo = JSON.parse(fixture("war3map.doo.json")) as { doodads: { id: string; flags: number; editorId: number }[] };
  // Ensure ATtr (0) and LOtr (1) both start with GAME_PLACED = 2.
  doo.doodads[0].flags = 2;
  doo.doodads[1].flags = 2;

  const files = new Map<string, string>([
    ["map/war3map.w3i.json", JSON.stringify(info)],
    ["map/war3map.doo.json", JSON.stringify(doo)],
    ["map/war3mapUnits.doo.json", fixture("war3mapUnits.doo.json")],
    ["map/war3map.wts", fixture("war3map.wts")],
    ...(opts.files ? Object.entries(opts.files) : []),
  ]);

  let triggerScript = opts.triggerScript ?? "library TreeLib\r\n    function UseTree takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n";
  let commonText = GAME_COMMON;
  const settings = new Map<string, unknown>([
    ["script.generateOnSave", true],
    ["vjass.debug", false],
    ["vjass.optimize", false],
  ]);
  const settingsListeners: ((k: string) => void)[] = [];
  const changeListeners: (() => void)[] = [];
  const savedListeners: ((path: string) => void)[] = [];
  const commands = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const providers = new Map<string, EditorProvider>();
  let langService: ScriptLanguagesService | undefined;
  let recordedSources: Record<string, string> | null = null;
  let compileCount = 0;
  let compileNonce = 0;
  let onCompile: (() => Promise<void> | void) | undefined;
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
    out["triggers"] = scriptHash(triggerScript);
    return out;
  };

  const logs: string[] = [];
  const w3 = {
    output: { channel: () => ({ append(m: string) { logs.push(m); if (process.env.DBG) console.error(m); }, clear() {}, show() {} }) },
    statusBar: { add: () => ({ text: "", tooltip: "", dispose() {} }) },
    services: {
      provide: (id: string, s: unknown) => {
        if (id === SCRIPT_LANGUAGES_SERVICE) langService = s as ScriptLanguagesService;
        return none;
      },
      get: async () => null,
    },
    settings: {
      get: (k: string, d?: unknown) => (settings.has(k) ? settings.get(k) : d),
      onDidChange: (fn: (k: string) => void) => { settingsListeners.push(fn); return none; },
    },
    game: {
      readText: async (p: string) => {
        if (p === "Units\\DestructableData.slk") return DEST_SLK;
        if (p === "Scripts\\common.j") return commonText;
        if (p === "Scripts\\Blizzard.j") return GAME_BLIZZARD;
        return "";
      },
      read: async (p: string) => { throw notFound(p); },
    },
    window: {
      showInfo: async () => undefined,
      showWarning: async () => undefined,
      showError: async () => undefined,
      notify: async () => undefined,
      withProgress: (_t: string, fn: () => Promise<unknown>) => fn(),
    },
    editors: {
      isDirty: () => false,
      unsavedPaths: () => [],
      saveAll: async () => 0,
      registerProvider: (id: string, p: EditorProvider) => { providers.set(id, p); return none; },
      open: async () => {},
    },
    commands: {
      register: (id: string, fn: (...a: unknown[]) => unknown) => {
        commands.set(id, async (...a) => fn(...a));
        return none;
      },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: () => none },
    workspace: {
      project: () => projectObj,
      files: () => [...files.keys()].map((path) => ({ path, size: 1, modified: 1 })),
      filesReady: async () => {},
      resolve: (p: string) => (p.startsWith("/") ? p : `${root}/${p}`),
      readText: read,
      readBytes: async (p: string) => new TextEncoder().encode(await read(p)),
      writeText: async (p: string, t: string) => {
        files.set(p, t);
        if (mode === "generated" && p === "map/war3map.j") stored = true;
      },
      writeBytes: async (p: string, b: Uint8Array) => {
        files.set(p, new TextDecoder().decode(b));
        if (mode === "generated" && p === "map/war3map.j") stored = true;
      },
      delete: async (p: string) => { files.delete(p); },
      onDidChange: (fn: () => void) => { changeListeners.push(fn); return none; },
      onDidSave: (fn: (path: string) => void) => { savedListeners.push(fn); return none; },
      readTriggers: async () => (mode === null ? null : {
        file: triggerFile,
        custom: { reforged: true, version: 1, comment: "", header: null, texts: [null, triggerScript] },
        files: ["map/triggers/Melee.j", "map/triggers/Tree.j"], headerFile: null, stored: {}, language: "jass", script: mode, warnings: [],
      }),
    },
    backend: {
      listen: async () => none,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "script_state") {
          if (mode !== "generated") return { mode, stored: false };
          const now = snapshotSources();
          const same = recordedSources !== null && JSON.stringify(recordedSources) === JSON.stringify(now);
          const effective = freshness === "fresh" && same ? "fresh" : "stale";
          return { mode: "generated", freshness: stored ? effective : "stale", stored, changed: [] };
        }
        if (command === "script_sources") return snapshotSources();
        if (command === "script_record") {
          recordedSources = { ...(args.sources as Record<string, string>) };
          freshness = "fresh";
          return null;
        }
        if (command === "fs_exists") return files.has(String(args.path));
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        if (command === "project_strays") return [];
        if (command === "project_files_partial") return { files: [], unreadable: [] };
        throw new Error(`unexpected ${command}`);
      },
    },
  };

  const subscriptions: { dispose(): void }[] = [];
  activateScript(w3 as unknown as W3Api, { extensionId: "w3.mapScript", extensionPath: null, subscriptions } as unknown as ExtensionContext);

  const registerVjass = (): ScriptLanguage => {
    const lang: ScriptLanguage = {
      id: "vjass",
      title: "vJASS (JassHelper)",
      jassHelper: true,
      detect: ({ texts, script }) => texts.some((t) => /\blibrary\b/.test(t)) || script.includes("//globals from"),
      compile: async ({ script, switches }) => {
        compileCount++;
        await onCompile?.();
        const tag = switches ? ` switches=${JSON.stringify(switches)}` : "";
        return `//globals from TreeLib:\n//compiled#${++compileNonce} opt=${String(settings.get("vjass.optimize"))}${tag}\n${script}`;
      },
    };
    langService!.register(lang);
    return lang;
  };
  if (opts.withVjass !== false) registerVjass();

  const doodadFlags = () => (JSON.parse(files.get("map/war3map.doo.json")!) as { doodads: { flags: number }[] }).doodads.map((d) => d.flags);
  const run = (id: string, ...a: unknown[]) => commands.get(id)!(...a);

  return {
    files,
    logs,
    doodadFlags,
    compiles: () => compileCount,
    run,
    providers,
    setTriggerScript: (s: string) => { triggerScript = s; freshness = "stale"; },
    triggerSave: (p: string, content: string) => {
      files.set(p, content);
      for (const fn of savedListeners) fn(p);
    },
    saveFile: async (p: string, content: string) => {
      files.set(p, content);
      for (const fn of savedListeners) fn(p);
      await commands.get("w3.script.settle")!();
    },
    scriptState: () => w3.backend.invoke("script_state", { root }) as Promise<{ mode: string | null; freshness?: string }>,
    setCommon: (s: string) => { commonText = s; },
    setSetting: (k: string, v: unknown) => {
      settings.set(k, v);
      for (const fn of settingsListeners) fn(k);
    },
    setOnCompile: (fn: (() => Promise<void> | void) | undefined) => { onCompile = fn; },
    switchProject: (nextRoot: string) => {
      root = nextRoot;
      projectObj = { root, name: nextRoot, manifest: {}, default_output: `${root}/build/out.w3x` };
      for (const fn of changeListeners) fn();
    },
    markFresh: (scriptText: string) => {
      files.set("map/war3map.j", scriptText);
      files.set(SCRIPT_STAMP, `${scriptHash(scriptText)}\n`);
      recordedSources = snapshotSources();
      stored = true;
      freshness = "fresh";
    },
    setMode: (m: "generated" | "kept" | null) => { mode = m; },
    dispose: () => { for (const s of subscriptions) s.dispose(); },
  };
}

test("generated stale vJASS script: followFlags({ deferStale: true }) + forPack (in either order) compiles once and updates destructable flags", async () => {
  const h = makeHarness({ mode: "generated", freshness: "stale" });
  await h.run("w3.script.followFlags", { deferStale: true });
  assert.equal(h.compiles(), 0, "deferStale skips compiling stale generated script before forPack");
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1, "JassHelper compile runs once across followFlags + forPack");
  assert.deepEqual(h.doodadFlags(), [0, 2], "referenced ATtr cleared GAME_PLACED, unreferenced LOtr kept it");
  assert.equal((await h.run("w3.script.followFlags", { deferStale: true }), h.compiles()), 1, "a subsequent followFlags does not recompile");

  const rev = makeHarness({ mode: "generated", freshness: "stale" });
  await rev.run("w3.script.forPack");
  await rev.run("w3.script.followFlags", { deferStale: true });
  assert.equal(rev.compiles(), 1, "JassHelper compile runs once across forPack + followFlags");
  assert.deepEqual(rev.doodadFlags(), [0, 2]);
});

test("standalone w3.script.followFlags on a stale generated script still compiles and checks disk script", async () => {
  const mismatch = makeHarness({ mode: "generated", freshness: "stale", files: { "map/war3map.j": "// stale script on disk\n" } });
  await mismatch.run("w3.script.followFlags");
  assert.equal(mismatch.compiles(), 1, "standalone followFlags compiles when deferStale is not set");
  assert.deepEqual(mismatch.doodadFlags(), [2, 2], "mismatched disk script leaves destructable flags untouched");

  // When the script on disk actually matches what Studio compiles (e.g., stale only in record), standalone followFlags updates flags.
  const seed = makeHarness({ mode: "generated", freshness: "stale" });
  await seed.run("w3.script.forPack");
  const compiled = seed.files.get("map/war3map.j")!;
  const matching = makeHarness({ mode: "generated", freshness: "stale", stored: true, files: { "map/war3map.j": compiled } });
  await matching.run("w3.script.followFlags");
  assert.equal(matching.compiles(), 1);
  assert.deepEqual(matching.doodadFlags(), [0, 2], "standalone followFlags updates flags when disk script matches");
});

test("generated stale vJASS script: pack sequence with string-table edits between followFlags and forPack compiles once and ends fresh", async () => {
  const info = JSON.parse(fixture("war3map.w3i.json")) as { players: { name: string }[]; name: string };
  const h = makeHarness({
    mode: "generated",
    freshness: "stale",
    files: { "map/war3map.w3i.json": JSON.stringify(info) },
  });
  await h.run("w3.script.followFlags", { deferStale: true });
  // Simulate map-project prepare's namesToStringTable / dropUnusedStrings editing w3i and wts and settling before forPack.
  info.players[0].name = "TRIGSTR_005";
  info.name = "";
  await h.saveFile("map/war3map.w3i.json", JSON.stringify(info));
  await h.saveFile("map/war3map.wts", `${fixture("war3map.wts")}\r\nSTRING 99\r\n{\r\nExtra\r\n}\r\n`);
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1, "pack sequence compiles JassHelper only once even when w3i/wts change between followFlags and forPack");
  assert.deepEqual(h.doodadFlags(), [0, 2]);
  assert.equal((await h.scriptState()).freshness, "fresh", "script_record includes updated war3map.doo.json from followFlags");
});

test("generated fresh vJASS script: followFlags + forPack updates destructable flags without redundant compiles (even on fresh session with empty cache)", async () => {
  const h = makeHarness({ mode: "generated", freshness: "stale" });
  // Compile once (e.g., background regen or previous pack).
  await h.run("w3.script.generate", { quiet: true });
  assert.equal(h.compiles(), 1);
  // Simulate editor leaving war3map.doo flags behind (ATtr back to 2) while script is fresh & stamped.
  const doo = JSON.parse(h.files.get("map/war3map.doo.json")!) as { doodads: { flags: number }[] };
  doo.doodads[0].flags = 2;
  h.files.set("map/war3map.doo.json", JSON.stringify(doo));
  h.markFresh(h.files.get("map/war3map.j")!);
  assert.deepEqual(h.doodadFlags(), [2, 2], "control: ATtr starts with GAME_PLACED = 2");

  await h.run("w3.script.followFlags", { deferStale: true });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1, "no extra JassHelper run during pack for an already-compiled script");
  assert.deepEqual(h.doodadFlags(), [0, 2], "destructable flags still updated accurately");

  // Also in a fresh session (empty compile cache) where the generated script on disk is already fresh & stamped:
  const compiledText = h.files.get("map/war3map.j")!;
  const freshSession = makeHarness({ mode: "generated", freshness: "fresh" });
  freshSession.markFresh(compiledText);
  await freshSession.run("w3.script.followFlags");
  // followFlags updates doo (0 compiles), then forPack compiles once because doo changed (1 compile total, never 2).
  await freshSession.run("w3.script.forPack");
  assert.ok(freshSession.compiles() <= 1, `expected at most 1 compile, got ${freshSession.compiles()}`);
  assert.deepEqual(freshSession.doodadFlags(), [0, 2]);
});

test("map without a tracked script (noTrackedScript) and plain JASS with EnableJassHelper=true compile once", async () => {
  const noScript = makeHarness({ mode: "kept" });
  await noScript.run("w3.script.followFlags");
  assert.equal(noScript.compiles(), 0, "missing script does not compile in followFlags");
  await noScript.run("w3.script.forPack");
  assert.equal(noScript.compiles(), 1, "forPack compiles once when map has no script");
  assert.deepEqual(noScript.doodadFlags(), [0, 2]);

  const plainWithExtra = makeHarness({
    mode: "generated",
    freshness: "stale",
    triggerScript: "function UseTreePlain takes nothing returns nothing\r\n    call KillDestructable( gg_dest_ATtr_0000 )\r\nendfunction\r\n",
    files: { "map/war3mapExtra.txt": "[MapExtraInfo]\nEnableJassHelper=true\n" },
  });
  await plainWithExtra.run("w3.script.followFlags");
  await plainWithExtra.run("w3.script.forPack");
  assert.equal(plainWithExtra.compiles(), 1, "EnableJassHelper map compiles once across followFlags + forPack");
  assert.deepEqual(plainWithExtra.doodadFlags(), [0, 2]);
});

test("Studio-owned kept vJASS script: followFlags + forPack reuses compiled script; hand-edited kept script leaves flags alone", async () => {
  const h = makeHarness({ mode: "kept" });
  await h.run("w3.script.generate", { quiet: true });
  assert.equal(h.compiles(), 1);

  // Reset ATtr flag to 2 on disk while kept script matches Studio's compiled output.
  const doo = JSON.parse(h.files.get("map/war3map.doo.json")!) as { doodads: { flags: number }[] };
  doo.doodads[0].flags = 2;
  h.files.set("map/war3map.doo.json", JSON.stringify(doo));
  assert.deepEqual(h.doodadFlags(), [2, 2], "control: ATtr starts with GAME_PLACED = 2");
  await h.run("w3.script.followFlags", { deferStale: true });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1, "Studio-owned kept script reuses cached compile");
  assert.deepEqual(h.doodadFlags(), [0, 2], "destructable flags updated when script matches");

  // Hand-edited / World-Editor kept script (differs from Studio output): flags must NOT be touched.
  doo.doodads[0].flags = 2;
  h.files.set("map/war3map.doo.json", JSON.stringify(doo));
  h.files.set("map/war3map.j", "//globals from TreeLib:\n// hand-edited\nfunction main takes nothing returns nothing\nendfunction\n");
  await h.run("w3.script.followFlags", { deferStale: true });
  await h.run("w3.script.forPack");
  assert.deepEqual(h.doodadFlags(), [2, 2], "hand-edited kept script must not touch destructable flags");
});

test("hand-edited kept vJASS script with empty cache compiles at most once and never touches destructable flags", async () => {
  const h = makeHarness({
    mode: "kept",
    files: { "map/war3map.j": "//globals from WorldEditor:\nfunction main takes nothing returns nothing\nendfunction\n" },
  });
  await h.run("w3.script.followFlags", { deferStale: true });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1);
  assert.deepEqual(h.doodadFlags(), [2, 2], "World Editor kept script leaves destructable flags untouched");
});

test("w3.scriptDiff (Show Difference) keeps compiling on demand via generate(true)", async () => {
  const h = makeHarness({ mode: "generated", freshness: "stale" });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1);
  const diffProvider = h.providers.get("w3.scriptDiff");
  assert.ok(diffProvider, "w3.scriptDiff provider is registered");
  const fakeEl = { classList: { add() {} }, replaceChildren() {} } as unknown as HTMLElement;
  // In Node without DOM, h() throws after Promise.all([readScript, generate(true)]) completes.
  await Promise.resolve(diffProvider.resolve(fakeEl, { path: "w3:script-diff:map/war3map.j" } as never)).catch(() => {});
  assert.equal(h.compiles(), 2, "Show Difference always compiles on demand rather than reusing pack cache");
});

test("cached compiled script is invalidated when triggers, switches, common.j, settings or project change", async () => {
  const h = makeHarness({ mode: "generated", freshness: "stale" });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 1);
  const firstScript = h.files.get("map/war3map.j")!;

  // 1. Trigger change -> cache misses.
  h.setTriggerScript("library TreeLib\r\n    function UseTree2 takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n");
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 2);
  assert.notEqual(h.files.get("map/war3map.j"), firstScript);

  // 2. Option (vjass.optimize) change -> cache misses even though trigger text didn't change.
  h.setSetting("vjass.optimize", true);
  h.files.set("map/war3map.j", "// stale");
  h.setTriggerScript("library TreeLib\r\n    function UseTree2 takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n");
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 3);
  assert.match(h.files.get("map/war3map.j") ?? "", /opt=true/);

  // 3. war3mapExtra.txt switches change -> cache misses.
  h.files.set("map/war3mapExtra.txt", "[MapExtraInfo]\nEnableJassHelper=true\nEnableJassHelperDebug=true\n");
  h.setTriggerScript("library TreeLib\r\n    function UseTree2 takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n");
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 4);
  assert.match(h.files.get("map/war3map.j") ?? "", /"debug":true/);

  // 4. common.j change -> cache misses.
  h.setCommon(`${GAME_COMMON}native ExtraNative takes nothing returns nothing\n`);
  h.setTriggerScript("library TreeLib\r\n    function UseTree2 takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n");
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 5);

  // 5. Project switch during compile does not poison the new project's cache.
  h.setTriggerScript("library TreeLib\r\n    function UseTree3 takes nothing returns nothing\r\n        call KillDestructable( gg_dest_ATtr_0000 )\r\n    endfunction\r\nendlibrary\r\n");
  h.setOnCompile(() => { h.switchProject("/maps/Other"); });
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 6);
  h.setOnCompile(undefined);
  await h.run("w3.script.forPack");
  assert.equal(h.compiles(), 7, "new project does not reuse compile from previous project");
});

test("concurrent doodad save during language.compile is neither dropped nor falsely recorded as fresh", async () => {
  const h = makeHarness({ mode: "generated", freshness: "stale" });
  try {
    h.setOnCompile(() => {
      h.setOnCompile(undefined);
      const edited = JSON.parse(h.files.get("map/war3map.doo.json")!) as { doodads: { position: number[]; flags: number }[] };
      edited.doodads[0].position[0] = 256;
      h.triggerSave("map/war3map.doo.json", JSON.stringify(edited));
    });
    await h.run("w3.script.forPack");
    assert.equal((await h.scriptState()).freshness, "stale", "concurrent doodad edit during compile leaves script_state stale");
    await new Promise((r) => setTimeout(r, 950));
    assert.ok(h.logs.some((l) => l.startsWith("saved map/war3map.doo.json:")), `concurrent doodad save timer was not cancelled: ${h.logs.join(" | ")}`);
  } finally {
    h.dispose();
  }
});
