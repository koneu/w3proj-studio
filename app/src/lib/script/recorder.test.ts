// Test Map's recorder in a map script: where it goes, that the app's JASS and Lua checks (against the game's common.j
// and Blizzard.j) and its leaks lint are silent on it, the limits it keeps (Preload strings, chunk files, the JASS op
// limit), and that what it would write reads back through lib/recording.ts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkJass, envFrom } from "../jass/check";
import { checkLua, luaApiFrom, luaKnownNames } from "../lua/check";
import { chunkName, readRecording, recordingKey, RECORDING_FOLDER } from "../recording";
import { gameFiles, mainCheckout } from "../testhelpers/gamefiles";
import { skipOrFail } from "../testhelpers/testutil";
import { scriptLeaks } from "./leaks";
import { BATCH, jassRecorder, luaRecorder, recordIntervalMs, withRecorder, type RecorderOptions } from "./recorder";

const O: RecorderOptions = { key: "my_map", run: "lz3k2a1b", intervalMs: 2000 };

/** A map script laid out as the World Editor writes one (CRLF, globals, main with locals). */
const JASS_MAP = [
  "//===========================================================================",
  "// Map Script",
  "globals",
  "    // Generated",
  "    rect gg_rct_Start = null",
  "endglobals",
  "",
  "function InitGlobals takes nothing returns nothing",
  "endfunction",
  "",
  "function CreateRegions takes nothing returns nothing",
  "    set gg_rct_Start = Rect(-256.0, -256.0, 256.0, 256.0)",
  "endfunction",
  "",
  "//===========================================================================",
  "function main takes nothing returns nothing",
  "    local integer i = 0",
  "    // a comment among the locals",
  "    local real r = 1.0",
  "    call SetCameraBounds(-1024.0, -1024.0, 1024.0, 1024.0, -1024.0, 1024.0, 1024.0, -1024.0)",
  "    call CreateRegions()",
  "    call InitBlizzard()",
  "    call InitGlobals()",
  "endfunction",
  "",
  "function config takes nothing returns nothing",
  "    call SetMapName(\"x\")",
  "endfunction",
  "",
].join("\r\n");

const LUA_MAP = "function InitGlobals()\nend\n\nfunction main()\n  SetCameraBounds(-1024.0, -1024.0, 1024.0, 1024.0, -1024.0, 1024.0, 1024.0, -1024.0)\n  InitBlizzard()\n  InitGlobals()\nend\n\nfunction config()\n  SetMapName(\"x\")\nend\n";

/** The game's common.j and Blizzard.j as the app's JASS check takes them, and common.ai's text; null without the game. */
function gameApi() {
  const [common, blizzard, ai] = ["War3.w3mod:Scripts/common.j", "War3.w3mod:Scripts/Blizzard.j", "War3.w3mod:Scripts/common.ai"]
    .map((n) => gameFiles([n]).map((f) => new TextDecoder().decode(f.bytes))[0]);
  return common && blizzard && ai ? { env: envFrom([common, blizzard], undefined, ["common.j", "Blizzard.j"]), ai } : null;
}

test("JASS: globals in the map's globals block, functions before main, the call after main's locals; CRLF kept", () => {
  const out = withRecorder("war3map.j", JASS_MAP, O);
  const lines = out.split("\r\n");
  assert.ok(!/[^\r]\n/.test(out), "every line ends in CRLF as the script's");
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
  assert.equal(at(/^globals$/) + 2, at(/hashtable w3ps_rec_seen/), "right after globals and the recorder's comment");
  assert.ok(at(/^endglobals$/) > at(/integer w3ps_rec_now/));
  assert.ok(at(/^function w3ps_rec_Init/) < at(/^function main/) && at(/^function w3ps_rec_Init/) > at(/^function CreateRegions/));
  const main = at(/^function main/);
  assert.deepEqual(lines.slice(main + 1, main + 5), ["    local integer i = 0", "    // a comment among the locals", "    local real r = 1.0", "    call w3ps_rec_Init()"]);
  // Without the recorder's three insertions, the script is what it was.
  const rec = jassRecorder(O);
  const without = [...lines];
  const cut = (block: string[]) => {
    const i = without.findIndex((_, k) => block.every((b, j) => without[k + j] === b));
    assert.ok(i >= 0, `the block starting ${block[0]} is there whole`);
    without.splice(i, block.length);
  };
  cut([rec.init]);
  cut(rec.functions);
  cut(rec.globals);
  assert.equal(without.join("\r\n"), JASS_MAP);
  assert.equal(lines.filter((l) => /^globals$/.test(l)).length, 1);
});

test("JASS: a script without a globals block gets one before its first function; without main it is refused, and twice too", () => {
  const bare = "function main takes nothing returns nothing\nendfunction\n";
  const out = withRecorder("war3map.j", bare, O).split("\n");
  assert.equal(out[0], "globals");
  assert.ok(out.indexOf("endglobals") < out.findIndex((l) => l.startsWith("function ")));
  assert.equal(out[out.indexOf("function main takes nothing returns nothing") + 1], "    call w3ps_rec_Init()");
  assert.throws(() => withRecorder("war3map.j", "function config takes nothing returns nothing\nendfunction\n", O), /no "function main/);
  assert.throws(() => withRecorder("war3map.j", withRecorder("war3map.j", bare, O), O), /already holds/);
  assert.throws(() => withRecorder("war3map.wtg", bare, O), /isn't a map script/);
});

test("Lua: appended, main runs the recorder after itself; the script's own text is untouched", () => {
  const out = withRecorder("war3map.lua", LUA_MAP, O);
  assert.ok(out.startsWith(LUA_MAP));
  assert.match(out, /local w3ps_rec_main = main\n {2}function main\(\)\n {4}w3ps_rec_main\(\)\n {4}w3ps_rec_init\(\)/);
  assert.ok(out.endsWith("end\n"));
});

test("the options are checked: a key or run that could break out of a string is refused", () => {
  for (const bad of [{ ...O, key: "a\"b" }, { ...O, key: "a\\b" }, { ...O, run: "x y" }, { ...O, intervalMs: 0 }, { ...O, key: "" }]) {
    assert.throws(() => jassRecorder(bad), /recorder's/, JSON.stringify(bad));
    assert.throws(() => luaRecorder(bad), /recorder's/);
  }
  assert.equal(recordIntervalMs(2), 2000);
  assert.equal(recordIntervalMs(0.1), 500);
  assert.equal(recordIntervalMs(600), 60_000);
  assert.equal(recordIntervalMs("3"), 2000);
  assert.equal(recordingKey("C:\\Maps\\My Map (2).w3x"), "my_map__2_");
});

test("the JASS recorder passes the app's JASS check against the game's common.j and Blizzard.j", (ctx) => {
  const api = gameApi();
  if (!api) return skipOrFail(ctx, "no game or release CLI");
  const out = withRecorder("war3map.j", JASS_MAP, O);
  const problems = checkJass(out, api.env).filter((d) => d.severity === "error" || out.slice(d.from, d.to).includes("w3ps"));
  assert.deepEqual(problems.map((d) => `${d.message} at ${JSON.stringify(out.slice(d.from, d.to))}`), []);
  // Control: the check sees the recorder (a name it calls that doesn't exist is an error).
  const broken = out.replace("call PreloadGenStart()", "call PreloadGenStartX()");
  assert.ok(checkJass(broken, api.env).some((d) => d.severity === "error"), "a broken recorder fails the check");
});

test("the Lua recorder passes the app's Lua check (syntax and unknown names) against the game's API", (ctx) => {
  const api = gameApi();
  if (!api) return skipOrFail(ctx, "no game or release CLI");
  const out = withRecorder("war3map.lua", LUA_MAP, O);
  const known = luaKnownNames(luaApiFrom(api.env, api.ai), [out]);
  assert.deepEqual(checkLua(out, known).map((p) => `${p.message} at ${JSON.stringify(out.slice(p.from, p.to))}`), []);
  const broken = out.replace("PreloadGenStart()", "PreloadGenStartX()");
  assert.deepEqual(checkLua(broken, luaKnownNames(luaApiFrom(api.env, api.ai), [broken])).map((p) => p.message), ["Unknown function PreloadGenStartX"]);
});

test("the leaks lint is silent on both recorders (its group, timers and trigger are kept for the game)", (ctx) => {
  const api = gameApi();
  if (!api) return skipOrFail(ctx, "no game or release CLI");
  const isGame = (n: string) => api.env.functions.has(n);
  assert.deepEqual(scriptLeaks(withRecorder("war3map.j", JASS_MAP, O), false, isGame), []);
  assert.deepEqual(scriptLeaks(withRecorder("war3map.lua", LUA_MAP, O), true, isGame), []);
  // Control: the lint does look at such code.
  assert.equal(scriptLeaks("function F takes nothing returns nothing\n    local group g = CreateGroup()\n    call GroupClear(g)\nendfunction\n", false, isGame).length, 1);
});

test("the recorder only reads the game: no native that changes a unit, a selection, a player or the game", () => {
  const changers = /\b(?:Set\w+|Create(?:Unit|Item|Destructable)\w*|Kill\w+|Remove(?!Unit)\w*|RemoveUnit|Select\w*|ClearSelection|Issue\w+|Pause(?!Timer)\w*|Show\w+|Add(?!\w*Action)\w+|Display\w*|Player(?:Set|Add)\w*|Force\w+|Custom(?:Victory|Defeat)\w*|Blz\w+)\s*\(/g;
  for (const text of [jassRecorder(O).functions.join("\n"), luaRecorder(O)]) {
    const used = [...text.matchAll(changers)].map((m) => m[0]);
    assert.deepEqual(used, [], "natives that change something");
  }
});

test("each Preload string stays under 200 characters at its longest numbers, and a tick's thread looks at 64 units", () => {
  const big = "4294967295", neg = "-2147483648";
  const jass = jassRecorder({ ...O, key: "k".repeat(40), run: "z".repeat(12), intervalMs: 3_600_000 }).functions.join("\n");
  // Every Preload( … ) argument with each I2S(…) at its widest.
  for (const m of jass.matchAll(/(?:Preload|w3ps_rec_Line|PreloadGenEnd)\((.*)\)\s*$/gm)) {
    const widest = m[1].replace(/I2S\((?:[^()]|\([^()]*\))*\)/g, `"${neg}"`).replace(/"\s*\+\s*"/g, "").replace(/^"|"$/g, "").replace(/\\\\/g, "\\");
    if (m[1] === "s") continue;
    assert.ok(widest.length < 200, `${widest.length}: ${widest}`);
  }
  // The colour record: "c" and 28 numbers of up to 10 digits... the game's colours are 0-23.
  assert.ok(`c${` ${big}`.repeat(28)}`.length < 320 && `c${" 23".repeat(28)}`.length < 200);
  assert.match(jass, new RegExp(`exitwhen u == null or n >= ${BATCH}`));
  assert.match(jass, /call ExecuteFunc\("w3ps_rec_Batch"\)/);
  assert.match(jass, /PreloadGenEnd\("w3proj-studio\\\\k{40}-z{12}-" \+ I2S\(w3ps_rec_chunk\) \+ "\.txt"\)/);
  assert.equal(RECORDING_FOLDER, "w3proj-studio");
});

/**
 * A stand-in of the game for the recorder's JASS: its Preload calls and file writes, run by the reader's simulator of
 * what the functions do. Not an interpreter: it follows the recorder's lines by its constants (BATCH, CHUNK_TICKS) and
 * the strings its source builds, so a change to either that the reader can't follow fails here.
 */
test("what the recorder writes (its own record strings, filled in) reads back as tracks and deaths", () => {
  const src = jassRecorder(O).functions.join("\n");
  // The record strings as the source builds them, with their I2S parts named.
  const pLine = /w3ps_rec_Line\("p " \+ I2S\(w3ps_rec_now\) \+ " " \+ I2S\(id\) \+ " " \+ I2S\(p\) \+ " " \+ I2S\(t\) \+ " " \+ I2S\(x\) \+ " " \+ I2S\(y\)\)/;
  const dLine = /w3ps_rec_Line\("d " \+ I2S\(w3ps_rec_Now\(\)\) \+ " " \+ I2S\(GetHandleId\(v\)\) \+ " " \+ I2S\(GetPlayerId\(GetOwningPlayer\(v\)\)\) \+ " " \+ I2S\(GetUnitTypeId\(v\)\) \+ " " \+ I2S\(kid\) \+ " " \+ I2S\(R2I\(GetUnitX\(v\)\)\) \+ " " \+ I2S\(R2I\(GetUnitY\(v\)\)\)\)/;
  const head = /Preload\("w3ps 1 my_map lz3k2a1b " \+ I2S\(w3ps_rec_chunk\) \+ " 2000 " \+ I2S\(w3ps_rec_Now\(\)\)\)/;
  assert.match(src, pLine);
  assert.match(src, dLine);
  assert.match(src, head);
  // Two chunk files as the game would write them around the Preload calls.
  const file = (lines: string[]) => ["function PreloadFiles takes nothing returns nothing", "", "\tcall PreloadStart()", ...lines.map((l) => `\tcall Preload( "${l}" )`), "\tcall PreloadEnd( 0.0 )", "", "endfunction", ""].join("\r\n");
  const hfoo = 0x68666f6f;
  const c0 = file(["w3ps 1 my_map lz3k2a1b 0 2000 0", "c 0 1 2", "p 2000 1048577 0 1751543663 -100 200", "p 2000 1048578 1 1751543663 500 500", "d 3100 1048578 1 1751543663 1048577 480 470"]);
  const c1 = file(["w3ps 1 my_map lz3k2a1b 1 2000 10000", "c 0 1 2", "p 12000 1048577 0 1751543663 300 200"]);
  const rec = readRecording([c0, c1], recordingKey("My_Map.w3x"), "lz3k2a1b");
  assert.equal(rec.chunks, 2);
  assert.equal(rec.intervalMs, 2000);
  assert.equal(rec.endMs, 12000);
  assert.deepEqual(rec.tracks.map((t) => [t.unit, t.type === hfoo, t.points.map((p) => [p.t, p.x, p.y]), t.death?.killer ?? null]), [
    [1048577, true, [[2000, -100, 200], [12000, 300, 200]], null],
    [1048578, true, [[2000, 500, 500], [3100, 480, 470]], 1048577],
  ]);
  assert.equal(chunkName("my_map", "lz3k2a1b", 1), "my_map-lz3k2a1b-1.txt");
});

test("the fixture's map script takes the recorder too (the mini map's war3map.j)", () => {
  const where = mainCheckout();
  const script = readFileSync(join(where?.repo ?? join(process.cwd(), ".."), "tests", "fixtures", "mini-map", "map", "war3map.j"), "utf8");
  const out = withRecorder("war3map.j", script, O);
  assert.ok(out.includes("call w3ps_rec_Init()") && out.includes("function w3ps_rec_Tick"));
});
