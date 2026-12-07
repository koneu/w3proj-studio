// The vJASS extension's compile and check ask the backend for the project's trust (workspace_trust) before JassHelper
// gets a script that reads files or starts programs: the project the script was made from, not the one open by then.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { SCRIPT_LANGUAGES_SERVICE, TRIGGERS_SERVICE, type ScriptLanguage, type TriggerEditorHandle } from "../../extensions/services";
import type { TriggerItem } from "../../lib/triggers/wtg";
import { activate, type VjassUiState } from "./core";

const IMPORT = '//! import "a.j"\r\n';

async function app(trust: Record<string, boolean | null>) {
  const started: string[] = [], asked: string[] = [];
  let root = "/one", language: ScriptLanguage | undefined, kind: { render(el: unknown, t: unknown, ed: unknown): unknown } | undefined;
  /** Runs while the check's script is being made. */
  let duringSource = () => {};
  const none = { dispose() {} };
  const w3 = {
    settings: { get: (k: string) => (k === "vjass.jassHelper" ? "/jh/jasshelper.exe" : undefined) },
    commands: { register: () => none },
    game: { readText: async () => "" },
    workspace: {
      project: () => ({ root }), files: () => [], writeText: async () => {}, readTriggers: async () => null,
      readText: async (p: string) => { if (p.endsWith("output.j")) return "compiled"; throw new Error(`${p} (os error 2)`); },
      readBytes: async (p: string) => { throw new Error(`${p} (os error 2)`); },
    },
    backend: {
      invoke: async (cmd: string, a: Record<string, unknown> = {}) => {
        if (cmd === "workspace_trust") { asked.push(String(a.root)); return { trusted: trust[String(a.root)] ?? null, extensions: false }; }
        if (cmd === "fs_exists") return !String(a.path).endsWith("compileerrors.txt");
        if (cmd === "tool_temp_dir") return "/tmp/t";
        if (cmd === "tool_run") { started.push(String(a.exe)); return { code: 0, stdout: "", stderr: "" }; }
        return null;
      },
    },
    services: {
      get: async (id: string) => {
        if (id === SCRIPT_LANGUAGES_SERVICE) return { register: (l: ScriptLanguage) => { language = l; return none; }, source: async () => { duringSource(); return IMPORT; } };
        if (id === TRIGGERS_SERVICE) return { registerKind: (k: typeof kind) => { kind = k; return none; } };
        throw new Error(`no ${id}`);
      },
    },
  } as unknown as W3Api;
  let state: VjassUiState | undefined;
  activate(w3, { subscriptions: [] } as unknown as ExtensionContext, (_el, _t, _ed, _code, s) => { state = s; });
  await new Promise((done) => setTimeout(done, 0));
  const item = { id: 1, type: 8, name: "T", isCustom: true, enabled: true } as unknown as TriggerItem;
  const ed = { file: { items: [item] }, customFile: () => ({ header: "", comment: "", texts: [IMPORT] }), customText: () => IMPORT } as unknown as TriggerEditorHandle;
  kind!.render({}, item, ed);
  return {
    started, asked,
    compile: (script: string, from?: string) => language!.compile({ ...(from ? { root: from } : {}), script, commonJ: "", blizzardJ: "" }),
    check: () => state!.checkText(ed, item),
    open: (r: string) => { root = r; },
    onSource: (f: () => void) => { duringSource = f; },
  };
}

test("compile: a script with //! import runs in a trusted folder only; never asked, refused and no project count as not trusted", async () => {
  const a = await app({ "/trusted": true, "/refused": false });
  assert.equal(await a.compile(IMPORT, "/trusted"), "compiled");
  assert.equal(a.started.length, 1);
  for (const root of ["/refused", "/never-asked", undefined]) await assert.rejects(a.compile(IMPORT, root), /JassHelper wasn't started/, String(root));
  assert.equal(a.started.length, 1, "not started again");
  // Without such a directive it runs anywhere.
  assert.equal(await a.compile("function a takes nothing returns nothing\r\nendfunction\r\n", "/never-asked"), "compiled");
});

test("Check with JassHelper asks for the trust of the project its script was made from, also when another opens meanwhile", async () => {
  const a = await app({ "/one": null, "/two": true });
  a.onSource(() => a.open("/two"));
  await assert.rejects(a.check(), /JassHelper wasn't started: line 1 .*\/\/! import "a\.j"/);
  assert.deepEqual([a.asked, a.started], [["/one"], []]);
  // Control: in the trusted project the same check runs.
  const b = await app({ "/one": true });
  assert.match((await b.check()).status, /no errors/);
  assert.equal(b.started.length, 1);
});
