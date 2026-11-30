// w3.script.settle must wait for the full opened() chain (adopt -> refreshChapter -> refreshGenerated -> noticeNoLanguage),
// and refreshGenerated must not race against an already-queued write or a project switch.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { activate } from "./index";
import { readFixture } from "../../lib/testhelpers/testutil";
import { defaultTriggerFile } from "../../lib/triggers/defaults";
import { TRIGGERS_ROOT } from "../../lib/triggers/project";
import { textTriggers } from "../../lib/triggers/wtg";

function makeHarness(opts: {
  initialRoot?: string;
  generateOnSave?: boolean;
  onScriptState?: (root: string, call: number) => Promise<Record<string, unknown>>;
  onWrite?: (root: string, path: string, text: string) => void;
} = {}) {
  let root = opts.initialRoot ?? "/maps/GenA";
  let currentProject: { root: string; name: string; manifest: Record<string, unknown>; default_output: string } | null =
    { root, name: "Gen", manifest: {}, default_output: "" };
  const files: Record<string, string> = {
    "map/war3map.w3i.json": readFixture("mini-map", "map", "war3map.w3i.json"),
    [TRIGGERS_ROOT]: JSON.stringify(defaultTriggerFile()),
  };
  const written = new Map<string, string>();
  const logs: string[] = [];
  const commands = new Map<string, (...a: unknown[]) => unknown>();
  const changeListeners: (() => void)[] = [];
  const saveListeners: ((path: string) => void)[] = [];
  let recorded = 0;
  let stateCalls = 0;
  let writeCount = 0;
  const none = { dispose() {} };
  const notFound = (p: string) => new Error(`${p}: No such file or directory (os error 2)`);
  const read = async (p: string) => {
    const key = `${root}:${p}`;
    if (written.has(key)) return written.get(key)!;
    if (p in files) return files[p];
    throw notFound(p);
  };
  const w3 = {
    output: { channel: () => ({ append: (line: string) => logs.push(line) }) },
    services: { provide: () => none, get: async () => null },
    settings: { get: (k: string) => (k === "script.generateOnSave" ? (opts.generateOnSave ?? true) : undefined) },
    game: { readText: async () => "", read: async (p: string) => { throw notFound(p); } },
    window: { showInfo: async () => undefined, showWarning: async () => undefined, showError: async () => undefined, notify: async () => undefined },
    editors: { isDirty: () => false, registerProvider: () => none, open: async () => {} },
    commands: {
      register: (id: string, f: (...a: unknown[]) => unknown) => { commands.set(id, f); return none; },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: () => none },
    workspace: {
      project: () => currentProject,
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      resolve: (p: string) => `${root}/${p}`,
      readText: read,
      readBytes: async (p: string) => new TextEncoder().encode(await read(p)),
      writeText: async (p: string, t: string) => {
        written.set(`${root}:${p}`, t);
        if (p === "map/war3map.j") writeCount++;
        opts.onWrite?.(root, p, t);
      },
      writeBytes: async (p: string, b: Uint8Array) => {
        const t = new TextDecoder().decode(b);
        written.set(`${root}:${p}`, t);
        if (p === "map/war3map.j") writeCount++;
        opts.onWrite?.(root, p, t);
      },
      delete: async () => {},
      refresh: async () => {},
      onDidChange: (f: () => void) => { changeListeners.push(f); return none; },
      onDidSave: (f: (path: string) => void) => { saveListeners.push(f); return none; },
      readTriggers: async () => {
        const file = JSON.parse(await read(TRIGGERS_ROOT));
        return { file, custom: { reforged: file.reforged, version: 1, comment: "", header: null, texts: textTriggers(file).map(() => null) }, files: [], headerFile: null, stored: {}, language: "jass", script: "generated", warnings: [] };
      },
    },
    backend: {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "script_state") {
          stateCalls++;
          if (opts.onScriptState) return opts.onScriptState(String(args.root), stateCalls);
          return recorded > 0
            ? { mode: "generated", freshness: "fresh", stored: true }
            : { mode: "generated", freshness: "stale", stored: false, why: "no derived script" };
        }
        if (command === "script_sources") return { "map/war3map.w3i.json": "h1" };
        if (command === "script_record") { recorded++; return undefined; }
        if (command === "fs_exists") return (args.path as string) in files;
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        throw new Error(`unexpected ${command}`);
      },
    },
  };
  const ctx: ExtensionContext = { extensionId: "w3.mapScript", extensionPath: null, subscriptions: [] };
  activate(w3 as unknown as W3Api, ctx);
  return {
    written,
    logs,
    get recorded() { return recorded; },
    get writeCount() { return writeCount; },
    settle: () => commands.get("w3.script.settle")!() as Promise<void>,
    save: (path: string) => { for (const f of saveListeners) f(path); },
    switchProject: (nextRoot: string | null) => {
      root = nextRoot ?? "";
      currentProject = nextRoot ? { root: nextRoot, name: "Next", manifest: {}, default_output: "" } : null;
      for (const f of changeListeners) f();
    },
  };
}

test("w3.script.settle waits for opened()'s refreshGenerated to finish", async () => {
  // Delay script_state slightly so refreshGenerated sits behind adopt() if settle() doesn't await the opening chain.
  const h = makeHarness({
    onScriptState: async () => {
      await new Promise((r) => setTimeout(r, 25));
      return h.recorded > 0
        ? { mode: "generated", freshness: "fresh", stored: true }
        : { mode: "generated", freshness: "stale", stored: false, why: "no derived script" };
    },
  });
  await h.settle();
  assert.equal(h.written.has("/maps/GenA:map/war3map.j"), true, `settle() must not resolve before refreshGenerated writes the missing generated script (logs: ${h.logs.join(" | ")})`);
  assert.equal(h.recorded, 1, "settle() must wait until script_record completes");
});

test("refreshGenerated does not re-write after a queued save already made the script fresh", async () => {
  let releaseFirstState!: () => void;
  const firstStateGate = new Promise<void>((r) => { releaseFirstState = r; });
  let calls = 0;
  const h = makeHarness({
    onScriptState: async () => {
      calls++;
      if (calls === 1) await firstStateGate;
      return h.recorded > 0
        ? { mode: "generated", freshness: "fresh", stored: true }
        : { mode: "generated", freshness: "stale", stored: false, why: "no derived script" };
    },
  });
  // Queue a save write immediately while opened()'s adopt() is running.
  h.save("map/war3map.w3r.json");
  const settling = h.settle();
  releaseFirstState();
  await settling;
  assert.equal(h.writeCount, 1, `a queued write and refreshGenerated must not both regenerate the script (logs: ${h.logs.join(" | ")})`);
});

test("switching projects during opened() stops the old project's refreshGenerated from writing into the new one", async () => {
  let stateCalls = 0;
  const h = makeHarness({
    onScriptState: async (r) => {
      stateCalls++;
      if (r === "/maps/GenA" && stateCalls === 1) {
        await new Promise((res) => setTimeout(res, 20));
      }
      return { mode: "generated", freshness: "stale", stored: false, why: "no derived script" };
    },
  });
  h.switchProject("/maps/GenB");
  await h.settle();
  assert.equal(h.written.has("/maps/GenA:map/war3map.j"), false, "aborted GenA must not write after switch");
  assert.equal(h.written.has("/maps/GenB:map/war3map.j"), true, `new GenB must generate its own script (logs: ${h.logs.join(" | ")})`);
});
