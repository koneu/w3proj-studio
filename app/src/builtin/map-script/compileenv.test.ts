// What the map script's compile is given: the common.j and Blizzard.j the editors' checks take (w3.jassEnv base: the
// map's own, else a chapter map's campaign's), as saved; and, for a map whose preferences turn JassHelper on
// (war3mapExtra.txt EnableJassHelper), JassHelper's language over a plain JASS script too, with the map's switches, as
// the World Editor's save does (docs/testing/saved-data-rules.md "Map preferences").

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { SCRIPT_LANGUAGES_SERVICE, type ScriptLanguage, type ScriptLanguagesService } from "../../extensions/services";
import { activate } from "./index";
import { readFixture } from "../../lib/testhelpers/testutil";

const fixture = (name: string): string => readFixture("mini-map", "map", name);
const CHAPTER = "/camp/maps/Chapter.w3x";
const PLAIN = "/maps/Plain";
const KEPT = "//globals from MyLibrary:\nglobals\nendglobals\n";
const GAME_COMMON = "native GetUnitX takes unit whichUnit returns real\n";
const GAME_BLIZZARD = "function GameBlizzard takes nothing returns nothing\nendfunction\n";

type Compiled = Parameters<ScriptLanguage["compile"]>[0];

/** A project at `root` around the map script extension. `files`: the project's text files by project path, and the
 *  campaign project's by absolute path (a value of null: there but unreadable). `language`: registered as a script
 *  language; what its compile gets is kept. */
function project(root: string, files: Record<string, string | null>, language: Partial<ScriptLanguage> = {}, info: Record<string, unknown> = {}) {
  const all: Record<string, string | null> = { "map/war3map.w3i.json": JSON.stringify({ ...JSON.parse(fixture("war3map.w3i.json")), ...info }), ...files };
  const written = new Map<string, string>();
  const commands = new Map<string, (...a: unknown[]) => unknown>();
  const saved: ((path: string) => void)[] = [];
  let service: ScriptLanguagesService | undefined;
  const none = { dispose() {} };
  const notFound = (p: string) => new Error(`${p}: No such file or directory (os error 2)`);
  const read = async (p: string) => {
    if (written.has(p)) return written.get(p)!;
    if (!(p in all)) throw notFound(p);
    if (all[p] === null) throw new Error(`${p}: Permission denied (os error 13)`);
    return all[p]!;
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  const w3 = {
    output: { channel: () => ({ append() {} }) },
    services: { provide: (id: string, s: unknown) => { if (id === SCRIPT_LANGUAGES_SERVICE) service = s as ScriptLanguagesService; return none; } },
    settings: { get: (key: string) => (key === "script.generateOnSave" ? true : undefined) },
    game: {
      readText: async (p: string) => (p === "Scripts\\common.j" ? GAME_COMMON : p === "Scripts\\Blizzard.j" ? GAME_BLIZZARD : ""),
      read: async (p: string) => { throw notFound(p); },
    },
    window: { showInfo: async () => undefined, showWarning: async () => undefined, showError: async () => undefined, notify: async () => undefined },
    editors: { isDirty: () => false, registerProvider: () => none, open: async () => {} },
    commands: {
      register: (id: string, f: (...a: unknown[]) => unknown) => { commands.set(id, f); return none; },
      execute: async (id: string, ...a: unknown[]) => commands.get(id)?.(...a),
    },
    mcp: { registerTool: () => none },
    workspace: {
      project: () => ({ root, name: "Map", manifest: {}, default_output: "" }),
      files: () => Object.keys(all).filter((p) => p.startsWith("map/")).map((path) => ({ path, size: 1, modified: 1 })),
      resolve: (p: string) => (p.startsWith("/") ? p : `${root}/${p}`),
      readText: read,
      readBytes: async (p: string) => enc(await read(p)),
      writeText: async (p: string, t: string) => { written.set(p, t); },
      writeBytes: async (p: string, b: Uint8Array) => { written.set(p, new TextDecoder().decode(b)); },
      onDidChange: () => none,
      onDidSave: (f: (path: string) => void) => { saved.push(f); return none; },
      readTriggers: async () => null,
    },
    backend: {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "fs_exists") return (args.path as string) in all;
        if (command === "codec_canonicalize") return args.text;
        if (command === "codec_decode") throw notFound(String(args.path));
        if (command === "project_files_partial") {
          const at = `${args.root as string}/`;
          return { files: Object.keys(all).filter((p) => p.startsWith(at)).map((p) => ({ path: p.slice(at.length), size: 1, modified: 1 })), unreadable: [] };
        }
        throw new Error(`unexpected ${command}`);
      },
      readBytes: async (p: string) => enc(await read(p)),
    },
  };
  const ctx: ExtensionContext = { extensionId: "w3.mapScript", extensionPath: null, subscriptions: [] };
  activate(w3 as unknown as W3Api, ctx);
  const compiled: Compiled[] = [];
  service!.register({
    id: "test", title: "Test language", detect: () => false, ...language,
    compile: async (opts) => { compiled.push(opts); return `// COMPILED\n${opts.script}`; },
  });
  return {
    compiled, written,
    generate: () => commands.get("w3.script.generate")!({ quiet: true }) as Promise<void>,
    save: async (path: string) => { for (const f of saved) f(path); await commands.get("w3.script.settle")!(); },
  };
}

// ---- 1. which common.j and Blizzard.j ----

const VJASS = { detect: ({ script }: { script: string }) => script.includes("//globals from") };

test("a chapter map's compile gets its campaign's Scripts\\common.j and Blizzard.j, as the editors' checks do", async () => {
  const campaignCommon = `${GAME_COMMON}native CampaignOnly takes nothing returns nothing\n`;
  const p = project(CHAPTER, {
    "map/war3map.j": KEPT,
    "/camp/map/war3campaign.w3f.json": "{}",
    "/camp/map/Scripts/common.j": campaignCommon,
    "/camp/map/Scripts/Blizzard.j": "function CampaignBlizzard takes nothing returns nothing\nendfunction\n",
  }, VJASS);
  await p.generate();
  assert.equal(p.compiled.length, 1);
  assert.equal(p.compiled[0].commonJ, campaignCommon, "the campaign's common.j, not the game's");
  assert.match(p.compiled[0].blizzardJ, /CampaignBlizzard/, "the campaign's Blizzard.j");
});

test("a chapter map's own common.j and Blizzard.j win over its campaign's; a map without any gets the game's", async () => {
  const own = `${GAME_COMMON}native MapOnly takes nothing returns nothing\n`;
  const p = project(CHAPTER, {
    "map/war3map.j": KEPT, "map/Scripts/common.j": own, "map/Scripts/Blizzard.j": "// map's Blizzard.j\n",
    "/camp/map/war3campaign.w3f.json": "{}", "/camp/map/Scripts/common.j": `${GAME_COMMON}native CampaignOnly takes nothing returns nothing\n`,
  }, VJASS);
  await p.generate();
  assert.equal(p.compiled[0].commonJ, own);
  assert.equal(p.compiled[0].blizzardJ, "// map's Blizzard.j\n");
  const plain = project(PLAIN, { "map/war3map.j": KEPT }, VJASS);
  await plain.generate();
  assert.deepEqual([plain.compiled[0].commonJ, plain.compiled[0].blizzardJ], [GAME_COMMON, GAME_BLIZZARD], "control: the game's files");
});

test("a campaign's common.j that lacks the game's natives isn't used (the game's is, as for the map's own)", async () => {
  const p = project(CHAPTER, { "map/war3map.j": KEPT, "/camp/map/war3campaign.w3f.json": "{}", "/camp/map/Scripts/common.j": "native Old takes nothing returns nothing\n" }, VJASS);
  await p.generate();
  assert.equal(p.compiled[0].commonJ, GAME_COMMON);
});

// ---- 2. Enable JassHelper on a plain JASS map ----

const JASSHELPER = { jassHelper: true };
const EXTRA_ON = "[MapExtraInfo]\nEnableJassHelper=true\nEnableJassHelperDebug=true\n";

test("a plain JASS map with Enable JassHelper gets its script compiled by JassHelper, with the map's switches", async () => {
  const p = project(PLAIN, { "map/war3mapExtra.txt": EXTRA_ON }, JASSHELPER);
  await p.generate();
  assert.equal(p.compiled.length, 1, "JassHelper's language compiles the plain script");
  assert.deepEqual(p.compiled[0].switches, { debug: true, optimizer: false, vjass: true });
  assert.match(p.compiled[0].script, /^function main takes nothing returns nothing$/m, "it gets the generated script");
  assert.match(p.written.get("map/war3map.j") ?? "", /^\/\/ COMPILED\n/, "and its output is the saved script");
});

test("without Enable JassHelper (no file, off, or only the switches) the plain script is written as it is", async () => {
  for (const extra of [undefined, "", "[MapExtraInfo]\nEnableJassHelper=false\nEnableJassHelperDebug=true\n", "[MapExtraInfo]\nTimeOfDay=2\n"]) {
    const p = project(PLAIN, extra === undefined ? {} : { "map/war3mapExtra.txt": extra }, JASSHELPER);
    await p.generate();
    assert.equal(p.compiled.length, 0, JSON.stringify(extra));
    assert.match(p.written.get("map/war3map.j") ?? "", /^function main takes nothing returns nothing$/m);
    assert.doesNotMatch(p.written.get("map/war3map.j") ?? "", /COMPILED/);
  }
});

test("Enable JassHelper takes only a JassHelper language, and not for a Lua map", async () => {
  const other = project(PLAIN, { "map/war3mapExtra.txt": EXTRA_ON }, {});
  await other.generate();
  assert.equal(other.compiled.length, 0, "a language that isn't JassHelper isn't picked by the map's preference");
  const lua = project(PLAIN, { "map/war3mapExtra.txt": EXTRA_ON }, JASSHELPER, { scriptType: 1 });
  await lua.generate();
  assert.equal(lua.compiled.length, 0);
  assert.ok(lua.written.has("map/war3map.lua"));
});

test("a vJASS map's compile gets the map's switches too; a war3mapExtra.txt that can't be read fails the generation", async () => {
  const vjass = project(PLAIN, { "map/war3map.j": KEPT, "map/war3mapExtra.txt": "[MapExtraInfo]\nEnableJassHelper=true\nEnableJassHelperVJass=false\n" }, { ...VJASS, ...JASSHELPER });
  await vjass.generate();
  assert.deepEqual(vjass.compiled[0].switches, { debug: false, optimizer: false, vjass: false });
  const off = project(PLAIN, { "map/war3map.j": KEPT }, { ...VJASS, ...JASSHELPER });
  await off.generate();
  assert.equal(off.compiled[0].switches, undefined, "no switches from a map that doesn't turn JassHelper on");
  // Unreadable is not absent: no plain script is written in place of JassHelper's.
  const broken = project(PLAIN, { "map/war3mapExtra.txt": null }, JASSHELPER);
  await assert.rejects(broken.generate(), /war3mapExtra\.txt couldn't be read/);
  assert.equal(broken.written.has("map/war3map.j"), false);
});

test("a save doesn't run JassHelper for a plain map with Enable JassHelper (as for vJASS); saving war3mapExtra.txt is a script input", async () => {
  const p = project(PLAIN, { "map/war3mapExtra.txt": EXTRA_ON }, JASSHELPER);
  await p.save("map/war3mapExtra.txt");
  assert.equal(p.compiled.length, 0, "deferred to pack and Regenerate Map Script");
  assert.equal(p.written.has("map/war3map.j"), false, "nor is the plain script written in its place");
  const off = project(PLAIN, { "map/war3mapExtra.txt": "" }, JASSHELPER);
  await off.save("map/war3mapExtra.txt");
  assert.ok(off.written.has("map/war3map.j"), "control: a save of the preferences makes the script");
});
