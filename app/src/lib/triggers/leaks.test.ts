// Leaked handles in GUI triggers and the quick fix: made-up TriggerData in the layout of the game's, a leak per kind, and
// for each the same trigger written with the remove by hand (or storing the value) as the control that must stay quiet.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixGuiLeak, guiLeaks } from "./leaks";
import { parseTriggerData } from "./triggerdata";
import type { Eca, Param, TriggerFile, TriggerItem } from "./wtg";

const DATA = parseTriggerData(`
[TriggerTypes]
integer=0,1,1,Integer
real=0,1,1,Real
unit=0,1,1,Unit
unitcode=0,1,1,Unit-Type,integer
player=0,1,1,Player
location=0,1,1,Point
group=0,1,1,Unit Group
force=0,1,1,Player Group
effect=0,1,1,Special Effect
rect=0,1,1,Region
modelfile=0,1,1,Model File
scriptcode=0,0,0,Script Code,string
AnyGlobal=0,0,0,Any Variable
[TriggerEvents]
MapInit=0
[TriggerConditions]
NearEnough=0,location,real
_NearEnough_DisplayName="Near enough"
[TriggerActions]
MakeUnit=0,unitcode,player,location
_MakeUnit_DisplayName="Create Unit At Point"
ForGroupBJ=0,group
_ForGroupBJ_DisplayName="Pick Every Unit in Group"
SetVariable=0,AnyGlobal,Null
CustomScriptCode=0,scriptcode
RemoveLocation=0,location
AddSpecialEffectLocBJ=0,location,modelfile
_AddSpecialEffectLocBJ_DisplayName="Create Special Effect At Point"
DestroyEffectBJ=0,effect
IfThenElseMultiple=0
Hurt=0,force
[TriggerCalls]
GetUnitLoc=0,1,location,unit
_GetUnitLoc_DisplayName="Position of Unit"
GetRectCenter=0,1,location,rect
_GetRectCenter_DisplayName="Center of Region"
GetUnitsInRangeOfLocAll=0,0,group,real,location
_GetUnitsInRangeOfLocAll_DisplayName="Units Within Range of Point"
GetLastCreatedGroup=0,0,group
GetLastCreatedEffectBJ=0,0,effect
GetPlayersAll=0,0,force
GetForceOfPlayer=0,0,force,player
TriggerUnit=0,0,unit
`);

const P = {
  call: (name: string, params: Param[] = []): Param => ({ type: 2, value: name, call: { kind: 3, name, hasParams: true, params, trailer: 0 } }),
  variable: (value: string): Param => ({ type: 1, value }),
  value: (value: string): Param => ({ type: 3, value }),
  preset: (value: string): Param => ({ type: 0, value }),
};
const eca = (kind: number, name: string, params: Param[], children: Eca[] = [], extra: Partial<Eca> = {}): Eca => ({ kind, name, enabled: true, params, children, ...extra });
const act = (name: string, params: Param[], children: Eca[] = [], extra: Partial<Eca> = {}) => eca(2, name, params, children, extra);
const script = (text: string) => act("CustomScriptCode", [P.value(text)]);
const trigger = (ecas: Eca[], extra: Partial<TriggerItem> = {}): TriggerItem => ({
  type: 8, name: "Spawn", description: "", isComment: 0, id: 50331649, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas, ...extra,
} as TriggerItem);
const fileOf = (ecas: Eca[], extra: Partial<TriggerItem> = {}, variables: TriggerFile["variables"] = []): TriggerFile => ({ reforged: false, version: 4, counts: [], unknown: 2, variables, items: [trigger(ecas, extra)] });
const makeAt = (loc: Param) => act("MakeUnit", [P.value("hfoo"), P.preset("PlayerRed"), loc]);
const leaks = (f: TriggerFile) => guiLeaks(f, DATA).map((l) => [l.path, l.calls.map((c) => `${c.displayName}>${c.remove}`), l.effect?.displayName, l.fixable]);

test("a call that makes a point or a group, used inline in an action, is a leak; each way of not leaking is quiet", () => {
  assert.deepEqual(leaks(fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))])), [[[0], ["Position of Unit>RemoveLocation"], undefined, true]]);
  // Nested: the point inside the group call, and the group in the loop line.
  const nested = fileOf([act("ForGroupBJ", [P.call("GetUnitsInRangeOfLocAll", [P.value("300"), P.call("GetRectCenter", [P.variable("gg_rct_A")])])], [])]);
  assert.deepEqual(leaks(nested), [[[0], ["Units Within Range of Point>DestroyGroup", "Center of Region>RemoveLocation"], undefined, true]]);
  // A condition says so too, but can't be fixed mechanically.
  assert.deepEqual(leaks(fileOf([eca(1, "NearEnough", [P.call("GetUnitLoc", [P.call("TriggerUnit")]), P.value("1")])])), [[[0], ["Position of Unit>RemoveLocation"], undefined, false]]);
  // Controls: stored in a variable (and removed by hand), a variable used, a handle that already exists, a disabled line, a disabled trigger, an event.
  const byHand = fileOf([act("SetVariable", [P.variable("TempPoint"), P.call("GetUnitLoc", [P.call("TriggerUnit")])]), makeAt(P.variable("TempPoint")), script("call RemoveLocation(udg_TempPoint)")]);
  assert.deepEqual(leaks(byHand), []);
  assert.deepEqual(leaks(fileOf([act("ForGroupBJ", [P.call("GetLastCreatedGroup")]), act("Hurt", [P.call("GetPlayersAll")])])), []);
  assert.deepEqual(leaks(fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))].map((e) => ({ ...e, enabled: false })))), []);
  assert.deepEqual(leaks(fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))], { enabled: false })), []);
  assert.deepEqual(leaks(fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))], { isCustom: true })), []);
  assert.deepEqual(leaks(fileOf([eca(0, "MapInit", [])])), []);
  // A new force each time is a leak too; bj_wantDestroyGroup right before a group line says it's cleaned up.
  assert.deepEqual(leaks(fileOf([act("Hurt", [P.call("GetForceOfPlayer", [P.preset("PlayerRed")])])])), [[[0], ["GetForceOfPlayer>DestroyForce"], undefined, true]]);
  const group = act("ForGroupBJ", [P.call("GetUnitsInRangeOfLocAll", [P.value("300"), P.variable("Spot")])]);
  assert.equal(guiLeaks(fileOf([group]), DATA).length, 1);
  assert.equal(guiLeaks(fileOf([script("set bj_wantDestroyGroup = true"), group]), DATA).length, 0);
  // The one before the line only: another line between doesn't count.
  assert.equal(guiLeaks(fileOf([script("set bj_wantDestroyGroup = true"), script("call DoNothing()"), group]), DATA).length, 1);
});

test("a special effect made and never destroyed in the trigger is a leak; destroying it, reading it back or a Custom Script about it is not", () => {
  const make = () => act("AddSpecialEffectLocBJ", [P.variable("Spot"), P.value("a.mdl")]);
  assert.deepEqual(leaks(fileOf([make()])), [[[0], [], "Create Special Effect At Point", false]]);
  assert.deepEqual(leaks(fileOf([make(), act("DestroyEffectBJ", [P.call("GetLastCreatedEffectBJ")])])), []);
  assert.deepEqual(leaks(fileOf([make(), act("SetVariable", [P.variable("Fx"), P.call("GetLastCreatedEffectBJ")])])), []);
  assert.deepEqual(leaks(fileOf([make(), script("call DestroyEffect(bj_lastCreatedEffect)")])), []);
});

test("the quick fix stores the handle before the line, uses the variable, removes it after and makes the variable once", () => {
  const f = fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))]);
  const names = fixGuiLeak(f, DATA, { id: 50331649, path: [0] }, false);
  assert.deepEqual(names, ["TempPoint"]);
  assert.deepEqual(f.variables.map((v) => [v.name, v.type, v.isArray]), [["TempPoint", "location", false]]);
  const t = f.items[0] as TriggerItem;
  assert.deepEqual(t.ecas.map((e) => e.name), ["SetVariable", "MakeUnit", "CustomScriptCode"]);
  assert.deepEqual(t.ecas[0].params[0], P.variable("TempPoint"));
  assert.equal(t.ecas[0].params[1].call?.name, "GetUnitLoc");
  assert.deepEqual(t.ecas[1].params[2], P.variable("TempPoint"));
  assert.equal(t.ecas[2].params[0].value, "call RemoveLocation(udg_TempPoint)");
  // The trigger is clean afterwards, and fixing it again has nothing to do.
  assert.deepEqual(guiLeaks(f, DATA), []);
  assert.throws(() => fixGuiLeak(f, DATA, { id: 50331649, path: [0] }, false), /Nothing was changed/);
  // Lua maps get the Lua form of the line.
  const g = fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))]);
  fixGuiLeak(g, DATA, { id: 50331649, path: [0] }, true);
  assert.equal((g.items[0] as TriggerItem).ecas[2].params[0].value, "RemoveLocation(udg_TempPoint)");
});

test("the quick fix of a line with a point inside a group call, in a branch, with a variable that is already there", () => {
  const inner = act("ForGroupBJ", [P.call("GetUnitsInRangeOfLocAll", [P.value("300"), P.call("GetRectCenter", [P.variable("gg_rct_A")])])], [], { group: 1 });
  const f = fileOf([act("IfThenElseMultiple", [], [inner])], {}, [{ name: "TempPoint", type: "location", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0, parent: -1 }]);
  fixGuiLeak(f, DATA, { id: 50331649, path: [0, 0] }, false);
  const branch = (f.items[0] as TriggerItem).ecas[0].children;
  assert.deepEqual(branch.map((e) => [e.name, e.group]), [["SetVariable", 1], ["SetVariable", 1], ["ForGroupBJ", 1], ["CustomScriptCode", 1], ["CustomScriptCode", 1]]);
  // The point first (existing variable reused), then the group built on it.
  assert.deepEqual(branch[0].params[0], P.variable("TempPoint"));
  assert.equal(branch[0].params[1].call?.name, "GetRectCenter");
  assert.deepEqual(branch[1].params[0], P.variable("TempGroup"));
  assert.deepEqual(branch[1].params[1].call?.params[1], P.variable("TempPoint"));
  assert.deepEqual(branch[2].params[0], P.variable("TempGroup"));
  assert.deepEqual(branch.slice(3).map((e) => e.params[0].value).sort(), ["call DestroyGroup(udg_TempGroup)", "call RemoveLocation(udg_TempPoint)"]);
  assert.deepEqual(f.variables.map((v) => v.name), ["TempPoint", "TempGroup"]);
  assert.deepEqual(guiLeaks(f, DATA), []);
  // A variable of that name but another type or an array isn't taken over: the next name is.
  const h = fileOf([makeAt(P.call("GetUnitLoc", [P.call("TriggerUnit")]))], {}, [{ name: "TempPoint", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0, parent: -1 }]);
  assert.deepEqual(fixGuiLeak(h, DATA, { id: 50331649, path: [0] }, false), ["TempPoint2"]);
});

test("a condition's line and a trigger that changed meanwhile are refused with nothing changed", () => {
  const cond = fileOf([eca(1, "NearEnough", [P.call("GetUnitLoc", [P.call("TriggerUnit")]), P.value("1")])]);
  const before = JSON.stringify(cond);
  assert.throws(() => fixGuiLeak(cond, DATA, { id: 50331649, path: [0] }, false), /Nothing was changed/);
  assert.throws(() => fixGuiLeak(cond, DATA, { id: 1, path: [0] }, false), /Nothing was changed/);
  assert.equal(JSON.stringify(cond), before);
});
