// A kept map script (code no trigger makes, so it isn't regenerated) still gets the places of its start locations
// from war3map.w3i: in the game the players start where config's DefineStartLocation puts them. CrazyHeroSiegeAI_v2.0
// (we-compare v8-empty-skinids-crazyhero, 2026-12-02): a map without start locations, whose terrain-view save added
// them at the valid places nearest the w3i's starts and moved the players' starts there, kept its script with the old
// places, so every player started away from its start location.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { activate } from "./index";
import { readFixture } from "../../lib/testhelpers/testutil";

const ROOT = "/maps/KeptStarts";

/** The mini map's w3i (player 0, its start at 0,0) and `script` as its tracked war3map.j; `dirty`: the script has
 *  unsaved changes in an editor. */
function project(script: string, dirty = false) {
  const files: Record<string, string> = { "map/war3map.w3i.json": readFixture("mini-map", "map", "war3map.w3i.json"), "map/war3map.j": script };
  const written = new Map<string, string>();
  const commands = new Map<string, (...a: unknown[]) => unknown>();
  const none = { dispose() {} };
  const notFound = (p: string) => new Error(`${p}: No such file or directory (os error 2)`);
  const read = async (p: string) => {
    if (written.has(p)) return written.get(p)!;
    const f = files[p];
    if (f === undefined) throw notFound(p);
    return f;
  };
  const w3 = {
    output: { channel: () => ({ append() {} }) },
    services: { provide: () => none },
    settings: { get: () => undefined },
    game: { readText: async () => "", read: async (p: string) => { throw notFound(p); } },
    window: { showInfo: async () => undefined, showWarning: () => new Promise(() => {}), showError: async () => undefined, notify: () => new Promise(() => {}) },
    editors: { isDirty: (p: string) => dirty && p === "map/war3map.j", registerProvider: () => none, open: async () => {} },
    commands: {
      register: (id: string, f: (...a: unknown[]) => unknown) => { commands.set(id, f); return none; },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: () => none },
    workspace: {
      project: () => ({ root: ROOT, name: "KeptStarts", manifest: {}, default_output: "" }),
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      resolve: (p: string) => `${ROOT}/${p}`,
      readText: read,
      readBytes: async (p: string) => new TextEncoder().encode(await read(p)),
      writeText: async (p: string, t: string) => { written.set(p, t); },
      writeBytes: async (p: string, b: Uint8Array) => { written.set(p, new TextDecoder().decode(b)); },
      onDidChange: () => none,
      onDidSave: () => none,
      readTriggers: async () => null,
    },
    backend: {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "script_state") return { mode: "kept" };
        if (command === "fs_exists") return (args.path as string) in files;
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        throw new Error(`unexpected ${command}`);
      },
    },
  };
  const ctx: ExtensionContext = { extensionId: "w3.mapScript", extensionPath: null, subscriptions: [] };
  activate(w3 as unknown as W3Api, ctx);
  const run = (id: string, ...a: unknown[]) => Promise.race([
    Promise.resolve(commands.get(id)!(...a)),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${id} is still waiting (a question nobody answers?)`)), 5000)),
  ]);
  return { written, run };
}

/** A script with code of its own (kept, not regenerated) whose config puts player 0's start location at `x`, `y`. */
const kept = (x: string, y: string, eol = "\r\n") => [
  "function OwnAi takes nothing returns nothing", "    call DoNothing()", "endfunction", "",
  "function config takes nothing returns nothing", "    call SetPlayers(1)", `    call DefineStartLocation(0, ${x}, ${y})`, "endfunction", "",
  "function main takes nothing returns nothing", "    call OwnAi()", "endfunction", "",
].join(eol);

test("a kept script's start locations move to the players' starts in war3map.w3i; the rest of it stays", async () => {
  const p = project(kept("-4480.0", "-6210.0"));
  await p.run("w3.script.generate");
  // The w3i's player 0 starts at 0,0: only those numbers changed, line ends and the map's own code kept.
  assert.equal(p.written.get("map/war3map.j"), kept("0.0", "0.0"));
});

test("a kept script whose start locations are already there, or that has unsaved changes, isn't written", async () => {
  const there = project(kept("0", "0.0"));
  await there.run("w3.script.generate");
  assert.equal(there.written.has("map/war3map.j"), false);
  const dirty = project(kept("-4480.0", "-6210.0"), true);
  await dirty.run("w3.script.generate");
  assert.equal(dirty.written.has("map/war3map.j"), false);
});
