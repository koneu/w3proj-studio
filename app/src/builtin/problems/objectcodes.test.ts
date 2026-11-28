// Object codes in triggers and custom script: each rule on made-up data, each with a control that must stay quiet (a
// code the game or the map has, a place that isn't judged), and the checks through the Problems run.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import type { FunctionSig } from "../../lib/jass/check";
import { parseTriggerData } from "../../lib/triggers/triggerdata";
import type { Eca, Param, TriggerFile } from "../../lib/triggers/wtg";
import { fakeReadTriggers } from "../../lib/testhelpers/triggers";
import { badScriptCodes, badTriggerCodes, knownObjectIds, type KnownIds } from "./objectcodes";
import { mapChecks } from "./mapchecks";
import { RunScope } from "./runscope";

const known: KnownIds = new Map([
  ["w3u", new Set(["hfoo", "h000"])], ["w3t", new Set(["ratf"])], ["w3a", new Set(["Aatk", "A000"])],
  ["w3h", new Set(["BTLF"])], ["w3b", new Set(["ATtr"])], ["w3d", new Set(["LTlt"])], ["w3q", new Set(["Rhme"])],
]);

const DATA = parseTriggerData(`
[TriggerTypes]
integer=0,1,1,Integer
string=0,1,1,String
unit=0,1,1,Unit
unitcode=0,1,1,Unit-Type,integer
itemcode=0,1,1,Item-Type,integer
abilcode=0,1,1,Ability,integer
buffcode=0,1,1,Buff,integer
techcode=0,1,1,Tech-type,integer
destructablecode=0,1,1,Destructable-Type,integer
scriptcode=0,0,0,Script Code,string
AnyGlobal=0,0,0,Any Variable
[TriggerActions]
MakeUnit=0,unitcode,integer
GiveItem=0,itemcode
AddAbil=0,unit,abilcode
Research=0,techcode
SetVariable=0,AnyGlobal,Null
CustomScriptCode=0,scriptcode
IfThenElseMultiple=0
[TriggerCalls]
Wrap=0,0,integer,unitcode
`);

const code = (value: string): Param => ({ type: 3, value });
const eca = (name: string, params: Param[], extra: Partial<Eca> = {}): Eca => ({ kind: 2, name, enabled: true, params, children: [], ...extra } as Eca);
const file = (ecas: Eca[], trigger: Record<string, unknown> = {}, variables: { name: string; type: string }[] = []): TriggerFile => ({
  reforged: true, version: 7, counts: [], unknown: 2, variables: variables as TriggerFile["variables"],
  items: [{ type: 8, name: "Spawn", description: "", isComment: false, id: 7, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas, ...trigger }],
} as unknown as TriggerFile);
const found = (f: TriggerFile, ids: KnownIds = known) => badTriggerCodes(f, DATA, ids).map((i) => [i.severity, i.where, i.param, i.message]);

test("a GUI code of a code type that names no object of that kind is a warning at its line and parameter", () => {
  assert.deepEqual(found(file([eca("MakeUnit", [code("hfxx"), code("1")]), eca("GiveItem", [code("zzzz")]), eca("AddAbil", [{ type: 0, value: "UnitNull" }, code("Aatk")])])), [
    ["warning", "Action 1", [0], "MakeUnit, parameter 1 (Unit-Type): hfxx isn't a unit type of the game or this map"],
    ["warning", "Action 2", [0], "GiveItem, parameter 1 (Item-Type): zzzz isn't an item type of the game or this map"],
  ]);
  // Controls: the game's code, a map's custom code (hfoo, h000), and a code of another kind than the parameter's.
  assert.deepEqual(found(file([eca("MakeUnit", [code("hfoo"), code("1")]), eca("MakeUnit", [code("h000"), code("1")]), eca("AddAbil", [{ type: 0, value: "X" }, code("A000")])])), []);
  assert.equal(found(file([eca("MakeUnit", [code("Aatk"), code("1")])])).length, 1, "an ability is no unit type");
});

test("a tech is an upgrade or a unit type; random ids, empty and long values, disabled lines and wrapped calls", () => {
  assert.deepEqual(found(file([eca("Research", [code("Rhme")]), eca("Research", [code("hfoo")]), eca("Research", [code("Qqqq")])])).map((r) => r[1]), ["Action 3"]);
  assert.deepEqual(found(file([eca("GiveItem", [code("YiI1")]), eca("MakeUnit", [code("uDNR"), code("1")]), eca("MakeUnit", [code(""), code("1")]), eca("MakeUnit", [code("12"), code("1")])])), []);
  // A disabled line isn't in the script.
  assert.deepEqual(found(file([eca("MakeUnit", [code("hfxx"), code("1")], { enabled: false })])), []);
  // A code nested in a call, in a child line, and in SetVariable's value (the variable's type).
  const nested = eca("MakeUnit", [{ type: 2, value: "", call: { kind: 3, name: "Wrap", hasParams: true, params: [code("hfxx")] } }, code("1")]);
  assert.deepEqual(found(file([eca("IfThenElseMultiple", [], { children: [nested] })])).map((r) => [r[1], r[2]]), [["Action 1 › If 1", [0, 0]]]);
  assert.equal(found(file([eca("SetVariable", [{ type: 1, value: "Boss" }, code("hfxx")])], {}, [{ name: "Boss", type: "unitcode" }])).length, 1);
  assert.deepEqual(found(file([eca("SetVariable", [{ type: 1, value: "Boss" }, code("hfoo")])], {}, [{ name: "Boss", type: "unitcode" }])), []);
  assert.deepEqual(found(file([eca("SetVariable", [{ type: 1, value: "N" }, code("hfxx")])], {}, [{ name: "N", type: "integer" }])), [], "an integer variable's value isn't a code");
});

test("a disabled trigger's dead code is information, not a warning; a kind without game data isn't judged", () => {
  const f = file([eca("MakeUnit", [code("hfxx"), code("1")])], { enabled: false });
  assert.deepEqual(found(f).map((r) => r[0]), ["info"]);
  const noBuffs = new Map(known);
  noBuffs.delete("w3u");
  assert.deepEqual(found(file([eca("MakeUnit", [code("hfxx"), code("1")])]), noBuffs), []);
});

// ---- script text ----

const natives = new Map<string, FunctionSig>([
  ["CreateUnit", { params: [{ name: "id", type: "player" }, { name: "unitid", type: "integer" }, { name: "x", type: "real" }], returns: "unit", native: true, constant: false }],
  ["UnitAddAbility", { params: [{ name: "whichUnit", type: "unit" }, { name: "abilityId", type: "integer" }], returns: "boolean", native: true, constant: false }],
  ["CreateItem", { params: [{ name: "itemid", type: "integer" }], returns: "item", native: true, constant: false }],
  ["SetTerrainType", { params: [{ name: "terrainType", type: "integer" }], returns: "nothing", native: true, constant: false }],
  ["IssueNeutralImmediateOrderById", { params: [{ name: "unitId", type: "integer" }], returns: "boolean", native: true, constant: false }],
  ["UnitApplyTimedLife", { params: [{ name: "whichUnit", type: "unit" }, { name: "buffId", type: "integer" }], returns: "nothing", native: true, constant: false }],
  ["MyCreate", { params: [{ name: "unitid", type: "integer" }], returns: "nothing", native: false, constant: false }],
]);
const codes = (text: string, lua = false) => badScriptCodes(text, lua, natives, known).map((c) => [c.line, c.code, c.call, c.param]);

test("a rawcode that is a native's object-id argument and names nothing is found, at its line", () => {
  assert.deepEqual(codes("function f takes nothing returns nothing\n    call CreateUnit(Player(0), 'hfxx', 0.0)\n    call UnitAddAbility(u, 'Azzz')\nendfunction\n"), [
    [2, "hfxx", "CreateUnit", "unitid"], [3, "Azzz", "UnitAddAbility", "abilityId"],
  ]);
  // Controls: the game's and the map's codes; nested calls are looked into, in an If too.
  assert.deepEqual(codes("call CreateUnit(Player(0), 'hfoo', 0.0)\ncall UnitAddAbility(CreateUnit(p, 'h000', 1.0), 'A000')\n"), []);
  assert.deepEqual(codes("call UnitAddAbility(CreateUnit(p, 'hfxx', 1.0), 'A000')\n"), [[1, "hfxx", "CreateUnit", "unitid"]]);
});

test("only a whole argument of a typed parameter counts: not comments, strings, other parameters, the map's own functions", () => {
  assert.deepEqual(codes("// call CreateUnit(p, 'hfxx', 0.0)\ncall BJDebugMsg(\"CreateUnit(p, 'hfxx', 0.0)\")\n"), []);
  assert.deepEqual(codes("call SetTerrainType('Zzzz')\ncall MyCreate('hfxx')\ncall Unknown('hfxx')\n"), [], "other parameter, not a native, no signature");
  assert.deepEqual(codes("call UnitApplyTimedLife(u, 'BTLF')\n"), [], "buffId: the game's own timed life buff isn't in its tables");
  assert.deepEqual(codes("call IssueNeutralImmediateOrderById('hfxx')\n"), [], "named so, but left out by name");
  assert.deepEqual(codes("call CreateUnit(p, 'hfxx' + 1, 0.0)\ncall CreateUnit(p, code, 0.0)\ncall CreateUnit(p, 'hf', 0.0)\n"), [], "an expression, a variable, a short code");
  assert.deepEqual(codes("/* call CreateUnit(p, 'hfxx', 0.0) */\ncall CreateItem('ratf')\n"), []);
  assert.deepEqual(codes("call CreateItem('rat\\'')\n"), []);
});

test("Lua writes the code as FourCC, JASS may too; a Lua string alone is no rawcode", () => {
  assert.deepEqual(codes("CreateUnit(Player(0), FourCC(\"hfxx\"), 0.0)\nCreateItem(FourCC('ratf'))\n-- CreateItem(FourCC(\"zzzz\"))\n", true), [[1, "hfxx", "CreateUnit", "unitid"]]);
  assert.deepEqual(codes("CreateItem('zzzz')\nlocal function CreateItem(a) end\n", true), [], "a single-quoted Lua string is not a code");
  assert.deepEqual(codes("call CreateItem(FourCC('zzzz'))\n"), [[1, "zzzz", "CreateItem", "itemid"]]);
  assert.deepEqual(codes("--[[ CreateItem(FourCC(\"zzzz\")) ]]\nCreateItem(FourCC(\"ratf\"))\n", true), []);
});

test("hostile text doesn't hang or throw", () => {
  for (const t of ["CreateUnit(", "CreateUnit('", "CreateUnit(p, 'hfx", "'''''", "CreateUnit((((", "\"unclosed\nCreateUnit(p,'hfxx',0)", "/* never closed CreateUnit(p, 'hfxx', 0)", "--[[ open", "[=[ open", "\0\0CreateItem('zzzz')", ")))))"]) {
    codes(t); codes(t, true);
  }
  assert.deepEqual(codes("\"unclosed\ncall CreateItem('zzzz')\n"), [[2, "zzzz", "CreateItem", "itemid"]], "a string ends at its line");
  codes("CreateItem(".repeat(5000) + "'zzzz'");
});

// ---- the known ids ----

test("the known ids are the game's and the map's custom ones; an unreadable file throws, a kind without game data is left out", async () => {
  const w3 = { workspace: { project: () => ({ root: "/p" }), files: () => [], readText: async () => { throw new Error("no"); } } } as unknown as W3Api;
  const game = async (_: W3Api, kind: string) => ({ baseIds: kind === "w3h" ? [] : kind === "w3u" ? ["hfoo"] : ["x" + kind] });
  const docs: Record<string, unknown> = { "map/war3map.w3u.json": { custom: [{ id: "h001" }] }, "map/war3campaign.w3a.json": { custom: [{ id: "A001" }] } };
  const ids = await knownObjectIds(w3, game as never, async (p) => docs[p] ?? null);
  assert.deepEqual([...ids.get("w3u")!].sort(), ["h001", "hfoo", "sloc"]);
  assert.ok(ids.get("w3a")!.has("A001") && ids.get("w3a")!.has("xw3a"));
  assert.equal(ids.has("w3h"), false);
  await assert.rejects(knownObjectIds(w3, game as never, async (p) => { if (p === "map/war3map.w3t.json") throw new Error("broken"); return null; }), /broken/);
});

// ---- the checks ----

const TRIGGER_DATA_FILE = `
[TriggerTypes]
integer=0,1,1,Integer
string=0,1,1,String
unitcode=0,1,1,Unit-Type,integer
scriptcode=0,0,0,Script Code,string
[TriggerActions]
MakeUnit=0,unitcode,integer
_MakeUnit_DisplayName="Make Unit"
CustomScriptCode=0,scriptcode
`;
const COMMON = "native CreateUnit takes player id, integer unitid, real x returns unit\nnative CreateItem takes integer itemid returns item\n";

function app(files: Record<string, string>): W3Api {
  return {
    workspace: {
      project: () => ({ root: "/p", name: "p" }),
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      readText: async (p: string) => { if (p in files) return files[p]; throw new Error(`no ${p}`); },
      readTriggers: fakeReadTriggers((p) => files[p]),
      exists: async (p: string) => p in files,
    },
    game: { readText: async (p: string) => { if (p === "UI\\TriggerData.txt") return TRIGGER_DATA_FILE; if (/common\.j$/i.test(p)) return COMMON; if (/blizzard\.j$/i.test(p)) return ""; throw new Error(`no ${p}`); }, resolveMany: async () => [] },
    backend: { invoke: async () => { throw new Error("not here"); } },
  } as unknown as W3Api;
}
const wtg = (ecas: unknown[], trigger: Record<string, unknown> = {}, texts?: (string | null)[]) => JSON.stringify({
  reforged: true, version: 7, counts: [], unknown: 2, variables: [], texts,
  items: [{ type: 8, name: "Spawn", description: "", isComment: 0, id: 50331649, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas, ...trigger }],
});
async function run(id: string, files: Record<string, string>, ids: KnownIds = known) {
  const w3 = app(files), scope = new RunScope(w3);
  scope.objectIds = async () => ids;
  return mapChecks(w3, () => scope).find((c) => c.id === id)!.run();
}
const make = (value: string, enabled = true) => ({ kind: 2, name: "MakeUnit", enabled, params: [{ type: 3, value }, { type: 3, value: "1" }], children: [] });

test("the trigger check lists a dead code with the trigger's click target; a good code and no trigger file are quiet", async () => {
  const found = await run("triggerCodes", { "map/triggers/triggers.json": wtg([make("hfxx"), make("hfoo")]) });
  assert.deepEqual(found.map((p) => [p.severity, p.message, p.location]), [["warning", "Action 1: Make Unit, parameter 1 (Unit-Type): hfxx isn't a unit type of the game or this map", "Spawn"]]);
  assert.deepEqual(found[0].reveal, { command: "w3.triggers.reveal", args: ["Spawn", { id: 50331649, path: [0], param: [0] }] });
  assert.deepEqual(await run("triggerCodes", { "map/triggers/triggers.json": wtg([make("hfoo")]) }), []);
  assert.deepEqual(await run("triggerCodes", { "map/war3map.w3i.json": "{}" }), []);
  const off = await run("triggerCodes", { "map/triggers/triggers.json": wtg([make("hfxx")], { enabled: false }) });
  assert.deepEqual(off.map((p) => [p.severity, p.message.endsWith("(disabled trigger)")]), [["info", true]]);
});

test("an unreadable object file is said, not taken for no objects", async () => {
  const w3 = app({ "map/triggers/triggers.json": wtg([make("hfxx")]) }), scope = new RunScope(w3);
  scope.objectIds = async () => { throw new Error("war3map.w3u.json: broken"); };
  const got = await mapChecks(w3, () => scope).find((c) => c.id === "triggerCodes")!.run();
  assert.equal(got.length, 1);
  assert.match(got[0].message, /weren't checked: .*broken/);
});

test("the script check finds codes in the header, custom text and Custom Script actions", async () => {
  const header = "function Boot takes nothing returns nothing\n    call CreateItem('zzzz')\nendfunction\n";
  const files = {
    "map/triggers/triggers.json": wtg(
      [{ kind: 2, name: "CustomScriptCode", enabled: true, params: [{ type: 3, value: "call CreateUnit(Player(0), 'hfxx', 0.0)" }], children: [] }],
      {},
      [null],
    ),
    "map/triggers/header.j": header,
  };
  const got = await run("scriptCodes", files);
  assert.deepEqual(got.map((p) => [p.severity, p.location, p.message]), [
    ["warning", "map/triggers/header.j:2", "line 2: CreateItem, parameter itemid: 'zzzz' isn't an item type of the game or this map"],
    ["warning", "Spawn", "Action 1: Custom Script, line 1: CreateUnit, parameter unitid: 'hfxx' isn't a unit type of the game or this map"],
  ]);
  assert.deepEqual(got[1].reveal, { command: "w3.triggers.reveal", args: ["Spawn", { id: 50331649, path: [0], param: [0] }] });
  // Controls: good codes, a disabled line, and the same text with no trigger file.
  const clean = { ...files, "map/triggers/header.j": "call CreateItem('ratf')\n", "map/triggers/triggers.json": wtg([{ kind: 2, name: "CustomScriptCode", enabled: false, params: [{ type: 3, value: "call CreateItem('zzzz')" }], children: [] }], {}, [null]) };
  assert.deepEqual(await run("scriptCodes", clean), []);
  assert.deepEqual(await run("scriptCodes", { "map/war3map.w3i.json": "{}" }), []);
});

test("References in triggers: a dead gg_ name is an error in a trigger that runs, information in a disabled one", async () => {
  const line = { kind: 2, name: "MakeUnit", enabled: true, params: [{ type: 1, value: "gg_rct_Gone" }, { type: 3, value: "1" }], children: [] };
  const live = await run("triggerRefs", { "map/triggers/triggers.json": wtg([line]) });
  assert.deepEqual(live.map((p) => [p.severity, p.message]), [["error", "region Gone doesn't exist in this map"]]);
  const off = await run("triggerRefs", { "map/triggers/triggers.json": wtg([line], { enabled: false }) });
  assert.deepEqual(off.map((p) => [p.severity, p.message]), [["info", "region Gone doesn't exist in this map (disabled trigger)"]]);
});
