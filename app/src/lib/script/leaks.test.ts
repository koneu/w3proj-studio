// Handle leaks in script text: each kind of leak, and for each the same code with the handle removed, returned, stored or
// handed on, which must stay quiet (a lint that can't tell them apart is worse than none).

import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptLeaks } from "./leaks";

const GAME = new Set(["GetLocationX", "GetLocationY", "RemoveLocation", "DestroyGroup", "DestroyEffect", "DestroyTimer", "CreateUnitAtLoc", "GroupEnumUnitsInRange", "ForGroup", "FirstOfGroup",
  "TimerStart", "PauseTimer", "SaveGroupHandle", "BlzSetSpecialEffectScale", "Location", "GetUnitLoc", "CreateGroup", "AddSpecialEffect", "CreateTimer", "GetUnitsInRangeOfLocAll", "SetUnitPositionLoc", "GetRectCenter", "KillUnit"]);
const isGame = (n: string) => GAME.has(n);
const jass = (body: string, head = "function F takes unit u returns nothing") => `${head}\n${body}\nendfunction\n`;
const found = (text: string, lua = false) => scriptLeaks(text, lua, isGame).map((l) => [l.fn, l.type, l.made, l.how, l.line]);

test("JASS: a location kept in a local and never removed, a handle passed on to a reading function, and a dropped group are leaks", () => {
  assert.deepEqual(found(jass("    local location l = GetUnitLoc(u)\n    call CreateUnitAtLoc(Player(0), 'hfoo', l, 0)")), [["F", "location", "GetUnitLoc", "local", 2]]);
  assert.deepEqual(found(jass("    call KillUnit(GetLocationX(GetUnitLoc(u)))")), [["F", "location", "GetUnitLoc", "argument", 2]]);
  assert.deepEqual(found(jass("    call CreateGroup()")), [["F", "group", "CreateGroup", "dropped", 2]]);
  // Assigned later with set, and a group from a BJ function.
  assert.deepEqual(found(jass("    local group g\n    set g = GetUnitsInRangeOfLocAll(500., GetUnitLoc(u))\n    call ForGroup(g, null)")),
    [["F", "group", "GetUnitsInRangeOfLocAll", "local", 3], ["F", "location", "GetUnitLoc", "argument", 3]]);
});

test("JASS: removed, returned, stored in a global, array or field, handed to the map's own function, or under bj_wantDestroyGroup is quiet", () => {
  const quiet = (body: string, head?: string) => assert.deepEqual(found(jass(body, head)), [], body);
  quiet("    local location l = GetUnitLoc(u)\n    call CreateUnitAtLoc(Player(0), 'hfoo', l, 0)\n    call RemoveLocation(l)\n    set l = null");
  quiet("    call RemoveLocation(GetUnitLoc(u))");
  quiet("    call DestroyEffect(AddSpecialEffect(\"a.mdl\", 0., 0.))");
  quiet("    local location l = GetUnitLoc(u)\n    return l", "function F takes unit u returns location");
  quiet("    return GetUnitLoc(u)", "function F takes unit u returns location");
  quiet("    set udg_Spot = GetUnitLoc(u)");
  quiet("    set udg_Spots[3] = GetUnitLoc(u)");
  quiet("    set this.spot = GetUnitLoc(u)", "method M takes unit u returns nothing");
  quiet("    local location l = GetUnitLoc(u)\n    set udg_Spot = l");
  quiet("    local location l = GetUnitLoc(u)\n    call Remember(l)");
  quiet("    call Remember(GetUnitLoc(u))");
  quiet("    local group g = CreateGroup()\n    call SaveGroupHandle(udg_Hash, 0, 0, g)");
  quiet("    set bj_wantDestroyGroup = true\n    call ForGroup(GetUnitsInRangeOfLocAll(500., udg_P), null)");
  // A parameter or a global as the target is not followed.
  quiet("    set p = GetUnitLoc(u)", "function F takes location p returns nothing");
  // A made timer started and left to its callback, a permanent effect nobody could remove.
  quiet("    local timer t = CreateTimer()\n    call TimerStart(t, 1., false, null)");
  quiet("    call AddSpecialEffect(\"a.mdl\", 0., 0.)");
  // The same text in a comment or a string.
  quiet("    // local location l = GetUnitLoc(u)\n    call Foo(\"GetUnitLoc(u)\")");
  // A function the game doesn't have of that name, or a map's own function of the same name as a maker's use.
  quiet("    local location l = Foo(u)");
});

test("JASS: a library's methods and functions are looked at one by one, each with its own locals", () => {
  const text = "library L\nfunction A takes unit u returns nothing\n    local location l = GetUnitLoc(u)\nendfunction\nfunction B takes unit u returns nothing\n    local location l = GetUnitLoc(u)\n    call RemoveLocation(l)\nendfunction\nendlibrary\n";
  assert.deepEqual(found(text), [["A", "location", "GetUnitLoc", "local", 3]]);
  // CRLF: the offset is where the editor counts it.
  const crlf = text.replace(/\n/g, "\r\n");
  const l = scriptLeaks(crlf, false, isGame)[0];
  assert.equal(l.line, 3);
  assert.equal(text.slice(l.offset, l.offset + 11), "GetUnitLoc(");
});

test("Lua: the same rules", () => {
  const lua = (body: string, head = "function F(u)") => `${head}\n${body}\nend\n`;
  assert.deepEqual(found(lua("  local l = GetUnitLoc(u)\n  CreateUnitAtLoc(Player(0), FourCC('hfoo'), l, 0)"), true), [["F", "location", "GetUnitLoc", "local", 2]]);
  assert.deepEqual(found(lua("  KillUnit(GetLocationX(GetUnitLoc(u)))"), true), [["F", "location", "GetUnitLoc", "argument", 2]]);
  assert.deepEqual(found(lua("  for i = 1, 3 do\n    local g = CreateGroup()\n    GroupEnumUnitsInRange(g, 0, 0, 5, nil)\n  end"), true), [["F", "group", "CreateGroup", "local", 3]]);
  const quiet = (body: string, head?: string) => assert.deepEqual(found(lua(body, head), true), [], body);
  quiet("  local l = GetUnitLoc(u)\n  RemoveLocation(l)");
  quiet("  local l = GetUnitLoc(u)\n  return l");
  quiet("  udg_Spot = GetUnitLoc(u)");
  quiet("  Spots[u] = GetUnitLoc(u)");
  quiet("  self.spot = GetUnitLoc(u)");
  quiet("  local l = GetUnitLoc(u)\n  Remember(l)");
  quiet("  local l = GetUnitLoc(u)\n  t.spot = l");
  quiet("  local l = GetUnitLoc(u)\n  TimerStart(CreateTimer(), 1, false, function() RemoveLocation(l) end)");
  quiet("  -- local l = GetUnitLoc(u)\n  local s = [[GetUnitLoc(u)]]");
  quiet("  local g = CreateGroup()\n  bj_wantDestroyGroup = true");
  // The function that holds a closure isn't judged; the closure's own locals are.
  quiet("  local l = GetUnitLoc(u)\n  local f = function() return l end");
  assert.deepEqual(found(lua("  local f = function(x)\n    local l = GetUnitLoc(x)\n  end"), true), [["f", "location", "GetUnitLoc", "local", 3]]);
});

test("hostile text does not hang or throw", () => {
  for (const t of ["function", "function F takes", "function F takes nothing returns nothing\n local location l = GetUnitLoc(", "((((((", "'", "\"", "--[[", "do do do end", "function F()\n local l = GetUnitLoc(u"]) {
    scriptLeaks(t, false, isGame);
    scriptLeaks(t, true, isGame);
  }
  scriptLeaks("function F()\n".repeat(2000) + "end\n".repeat(2000), true, isGame);
});
