// A kept vJASS script is never compiled by JassHelper on an open or a save (user decision 2026-11-22): only the
// explicit requests (here build_script) and pack run it. Counted on the language's compile function.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { SCRIPT_LANGUAGES_SERVICE, type ScriptLanguagesService } from "../../extensions/services";
import { activate } from "./index";
import { readFixture } from "../../lib/testhelpers/testutil";

const ROOT = "/maps/Kept";
const KEPT = "//globals from MyLibrary:\nglobals\nendglobals\n";

function project(mode: "kept" | "generated" = "kept", withLanguage = true) {
  const warnings: string[] = [];
  const files: Record<string, string> = {
    "map/war3map.w3i.json": readFixture("mini-map", "map", "war3map.w3i.json"),
    "map/war3map.j": KEPT,
  };
  const written = new Map<string, string>();
  const commands = new Map<string, (...a: unknown[]) => unknown>();
  const tools = new Map<string, () => Promise<unknown>>();
  const saved: ((path: string) => void)[] = [];
  let service: ScriptLanguagesService | undefined;
  const none = { dispose() {} };
  const notFound = (p: string) => new Error(`${p}: No such file or directory (os error 2)`);
  const read = async (p: string) => {
    if (written.has(p)) return written.get(p)!;
    if (!(p in files)) throw notFound(p);
    return files[p];
  };
  const w3 = {
    output: { channel: () => ({ append(m: string) { if (process.env.DBG) console.log(m); } }) },
    services: { provide: (id: string, s: unknown) => { if (id === SCRIPT_LANGUAGES_SERVICE) service = s as ScriptLanguagesService; return none; } },
    settings: { get: (key: string) => (key === "script.generateOnSave" ? true : undefined) },
    game: { readText: async () => "", read: async (p: string) => { throw notFound(p); } },
    window: { showInfo: async () => undefined, showWarning: async (m: string) => { warnings.push(m); return undefined; }, showError: async () => undefined, notify: async () => undefined },
    editors: { isDirty: () => false, registerProvider: () => none, open: async () => {} },
    commands: {
      register: (id: string, f: (...a: unknown[]) => unknown) => { commands.set(id, f); return none; },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: (name: string, f: () => Promise<unknown>) => { tools.set(name, f); return none; } },
    workspace: {
      project: () => ({ root: ROOT, name: "Kept", manifest: {}, default_output: "" }),
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      resolve: (p: string) => `${ROOT}/${p}`,
      readText: read,
      readBytes: async (p: string) => new TextEncoder().encode(await read(p)),
      writeText: async (p: string, t: string) => { written.set(p, t); },
      writeBytes: async (p: string, b: Uint8Array) => { written.set(p, new TextDecoder().decode(b)); },
      onDidChange: () => none,
      onDidSave: (f: (path: string) => void) => { saved.push(f); return none; },
      readTriggers: async () => null,
    },
    backend: {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "script_state") return { mode };
        if (command === "script_sources") return {};
        if (command === "script_record") return null;
        if (command === "fs_exists") return (args.path as string) in files;
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        throw new Error(`unexpected ${command}`);
      },
    },
  };
  const ctx: ExtensionContext = { extensionId: "w3.mapScript", extensionPath: null, subscriptions: [] };
  activate(w3 as unknown as W3Api, ctx);
  let compiles = 0, live = 0, peak = 0;
  const reports: unknown[] = [];
  let fail = false;
  if (withLanguage) service!.register({
    id: "vjass", title: "vJASS (JassHelper)", detect: ({ script }) => script.includes("//globals from"),
    compile: async ({ script }) => {
      compiles++; live++; peak = Math.max(peak, live);
      await new Promise((done) => setTimeout(done, 100));
      live--;
      if (fail) throw new Error("JassHelper: Line 3: boom");
      // JassHelper's output carries its marker, which is how a compiled map is told afterwards.
      return `//globals from MyLibrary:\n${script}`;
    },
    compiled: async (e) => { reports.push(e); },
  });
  return {
    warnings, compiles: () => compiles, peak: () => peak, reports, failing: (v: boolean) => { fail = v; }, written,
    save: async (path: string) => { for (const f of saved) f(path); await commands.get("w3.script.settle")!(); },
    build: () => tools.get("build_script")!(),
  };
}

test("a save never runs JassHelper for a kept vJASS script; build_script does", async () => {
  const p = project();
  await p.save("map/war3mapUnits.doo.json");
  await p.save("map/war3map.w3i.json");
  assert.equal(p.compiles(), 0);
  await p.build().catch(() => {});
  assert.equal(p.compiles(), 1, "control: an explicit request compiles");
});

const later = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("a save of a generated vJASS script compiles it in the background, once for a burst, one run at a time", async () => {
  const p = project("generated");
  await p.save("map/war3mapUnits.doo.json");
  await p.save("map/war3map.w3i.json");
  assert.equal(p.compiles(), 0, "a save doesn't wait for JassHelper");
  await later(2200);
  assert.equal(p.compiles(), 1, "the burst compiled once, after it");
  assert.deepEqual(p.reports, [null], "the language was told it worked");
  assert.ok([...p.written.keys()].some((k) => /war3map\.j$/.test(k)), "the compiled script was written");
  // A failed compile is told to the language (the Problems view).
  p.failing(true);
  await p.save("map/war3mapUnits.doo.json");
  await later(2200);
  assert.equal(p.compiles(), 2);
  assert.equal(p.reports.length, 2);
  assert.match(String((p.reports[1] as unknown as Error).message), /boom/);
  assert.equal(p.peak(), 1, "never two runs at once");
});

test("a generated vJASS script that is stale when the project opens is compiled in the background, with no save", async () => {
  const p = project("generated");
  assert.equal(p.compiles(), 0);
  await later(2500);
  assert.equal(p.compiles(), 1);
  assert.deepEqual(p.reports, [null]);
});

test("with the vJASS extension off a vJASS map is told about when it opens, with what to do", async () => {
  const p = project("kept", false);
  await later(300);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /vJASS/);
  assert.match(p.warnings[0], /Extensions view/);
  assert.equal(p.compiles(), 0);
});
