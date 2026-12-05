// Generator of the trigger tree the app smoke check `luaGuiTriggers` writes into a new Lua map: 32 triggers of varied kinds
// in nested folders (trigger-folders spec, section 5): GUI triggers with events, conditions and actions, variables and
// arrays, If / Then / Else and loops, custom script lines, a disabled trigger and a disabled line, trigger comments,
// script items and a hand written custom-text trigger. Self-made content only; the functions are the game's own
// TriggerData.txt names (the app reads the game's data for them), the names and texts are invented.
//
// `luaGuiTriggers()` gives { file (a TriggerFile as lib/triggers/wtg.ts reads it), texts (custom text by trigger name,
// `header` the map header), convert (GUI triggers the check converts to custom text through the app), counts }.
// Run as a script it prints that as JSON: `node tests/fixtures/lua-gui-triggers/make.mjs > tree.json`.

import { pathToFileURL } from "node:url";

const T = { root: 1, library: 2, category: 4, trigger: 8, comment: 16, script: 32, variable: 64 };
const INDEX = { 1: 0, 2: 1, 4: 2, 8: 3, 16: 4, 32: 5, 64: 6 };

// Parameters: preset (type 0), variable (1), function call (2), string (3).
const preset = (value) => ({ type: /^(-?[0-9][0-9.]*|true|false|hfoo)$/.test(String(value)) ? 3 : 0, value: String(value) });
const text = (value) => ({ type: 3, value: JSON.stringify(value) });
const variable = (name, index) => ({ type: 1, value: name, ...(index ? { index } : {}) });
const call = (name, ...params) => ({ type: 2, value: name, call: { kind: 3, name, hasParams: params.length > 0, params, trailer: 0 } });
const code = (value) => ({ type: 3, value });

// ECAs: event (0), condition (1), action (2); `group` in a block's children: 0 if / loop, 1 then, 2 else.
const eca = (kind, name, params = [], children = [], enabled = true) => ({ kind, name, enabled, params, children });
const event = (name, ...params) => eca(0, name, params);
const cond = (name, ...params) => eca(1, name, params);
const act = (name, ...params) => eca(2, name, params);
const grouped = (group, { kind, ...rest }) => ({ kind, group, ...rest });
const set = (name, value, index) => act("SetVariable", variable(name, index), value);
const say = (what) => act("DisplayTextToForce", call("GetPlayersAll"), text(what));
const compare = (a, op, b) => cond("OperatorCompareInteger", a, preset(op), b);
const ifThenElse = (conds, thens, elses = []) => eca(2, "IfThenElseMultiple", [], [
  ...conds.map((e) => grouped(0, e)), ...thens.map((e) => grouped(1, e)), ...elses.map((e) => grouped(2, e))]);
const loop = (from, to, body) => eca(2, "ForLoopAMultiple", [preset(from), preset(to)], body.map((e) => grouped(0, e)));

export function luaGuiTriggers() {
  const items = [], variables = [], texts = {}, next = new Map();
  const id = (type) => { const n = next.get(type) ?? 0; next.set(type, n + 1); return (INDEX[type] << 24) | n; };
  items.push({ type: T.root, id: 0, name: "Lua GUI Map", isComment: 0, expanded: 1, parent: -1 });
  next.set(T.root, 1);
  const folder = (name, parent) => { const f = { type: T.category, id: id(T.category), name, isComment: 0, expanded: 1, parent }; items.push(f); return f.id; };
  const trigger = (parent, name, ecas, o = {}) => {
    items.push({ type: T.trigger, name, description: o.description ?? "", isComment: 0, id: id(T.trigger), enabled: o.enabled ?? true,
      isCustom: false, initiallyOff: o.initiallyOff ?? false, runOnInit: o.runOnInit ?? false, parent, ecas });
  };
  const custom = (parent, name, body, o = {}) => {
    items.push({ type: T.trigger, name, description: o.description ?? "", isComment: 0, id: id(T.trigger), enabled: true, isCustom: true,
      initiallyOff: false, runOnInit: false, parent, ecas: [] });
    texts[name] = body;
  };
  const note = (parent, name, description) => items.push({ type: T.comment, name, description, isComment: 1, id: id(T.comment), enabled: true,
    isCustom: false, initiallyOff: false, runOnInit: false, parent, ecas: [] });
  const script = (parent, name, body) => {
    items.push({ type: T.script, name, description: "", isComment: 0, id: id(T.script), enabled: true, isCustom: true, initiallyOff: false, runOnInit: false, parent, ecas: [] });
    texts[name] = body;
  };
  const global = (parent, name, type, o = {}) => {
    const v = { name, type, unknown: 1, isArray: !!o.size, arraySize: o.size ?? 1, initialized: o.initial !== undefined, initialValue: o.initial ?? "", id: id(T.variable), parent };
    variables.push(v);
    items.push({ type: T.variable, id: v.id, name, parent });
  };

  const setup = folder("Setup", 0), players = folder("Players", setup), regions = folder("Regions", setup);
  const game = folder("Game", 0), waves = folder("Waves", game), boss = folder("Boss", waves);
  const utility = folder("Utility", 0), notes = folder("Notes", 0);

  global(setup, "Score", "integer", { initial: "0" });
  global(setup, "Lives", "integer", { initial: "3" });
  global(players, "Names", "string", { size: 12, initial: "" });
  global(players, "Gold", "integer", { size: 12, initial: "100" });
  global(game, "Wave", "integer", { initial: "1" });
  global(game, "Over", "boolean", { initial: "false" });
  global(0, "BossUnit", "unit");
  global(0, "GameTimer", "timer");
  global(0, "Spawns", "integer", { size: 8, initial: "0" });
  global(0, "Ratio", "real", { initial: "0.5" });

  const score = variable("Score"), lives = variable("Lives"), wave = variable("Wave");
  const index = call("GetForLoopIndexA");

  // Setup
  trigger(setup, "Init Variables", [event("MapInitializationEvent"), set("Score", preset(0)), set("Lives", preset(3)), set("Wave", preset(1)),
    set("Over", preset("false")), set("Ratio", preset("0.5")), set("Spawns", preset(4), preset(1)), set("Spawns", preset(6), preset(2))],
  { description: "Starts every counter.\nSecond line of the description: ümläut, \"quotes\" and a backslash \\ here.", runOnInit: true });
  trigger(setup, "Init Game", [event("MapInitializationEvent"),
    loop(1, 12, [set("Gold", preset(100), index), set("Names", text("Free slot"), index)]),
    act("StartTimerBJ", variable("GameTimer"), preset("PeriodicOptionPeriodic"), preset("30"))]);
  trigger(players, "Player Names", [event("MapInitializationEvent"),
    loop(1, 4, [set("Names", call("GetPlayerName", call("ConvertedPlayer", index)), index)]), say("Names are set")]);
  trigger(players, "Player Gold", [event("TriggerRegisterTimerEventPeriodic", preset("5")),
    cond("OperatorCompareBoolean", variable("Over"), preset("OperatorEqualENE"), preset("false")),
    act("SetPlayerState", preset("Player00"), preset("PlayerStateGold"), call("OperatorInt", variable("Gold", preset(1)), preset("OperatorAdd"), preset(10)))]);
  trigger(players, "Player Dies", [event("TriggerRegisterPlayerUnitEventSimple", preset("Player00"), preset("PlayerUnitEventDeath")),
    set("Lives", call("OperatorInt", lives, preset("OperatorSubtract"), preset(1))), say("A life is lost")]);
  trigger(regions, "Region Enter", [event("TriggerRegisterEnterRectSimple", call("GetPlayableMapRect")),
    compare(score, "OperatorGreaterEq", preset(1)), act("CreateNUnitsAtLoc", preset(2), preset("hfoo"), preset("Player00"), call("GetRectCenter", call("GetPlayableMapRect")), preset("270.0")),
    set("Score", call("OperatorInt", score, preset("OperatorAdd"), preset(2)))]);
  trigger(regions, "Region Disabled", [event("TriggerRegisterTimerEventSingle", preset("1")), say("Never shown")], { enabled: false, description: "Off on purpose." });
  note(regions, "Region Notes", "Comment trigger: regions are the whole playable map here.");

  // Game
  trigger(game, "Start Game", [event("MapInitializationEvent"), say("Welcome to the test map"), set("Over", preset("false"))], { runOnInit: true });
  trigger(game, "Score Up", [event("TriggerRegisterTimerEventPeriodic", preset("2")),
    set("Score", call("OperatorInt", score, preset("OperatorAdd"), preset(1))),
    ifThenElse([compare(score, "OperatorGreaterEq", preset(10))], [say("Ten points"), act("TriggerExecute", variable("gg_trg_Game_Over"))], [say("Keep going")])]);
  trigger(game, "Lives Down", [event("TriggerRegisterPlayerUnitEventSimple", preset("Player00"), preset("PlayerUnitEventDeath")),
    compare(lives, "OperatorGreater", preset(0)), set("Lives", call("OperatorInt", lives, preset("OperatorSubtract"), preset(1)))]);
  trigger(game, "Game Over", [event("TriggerRegisterTimerEventSingle", preset("600")), act("PauseGameOn"), say("Game over"), set("Over", preset("true"))], { initiallyOff: true });
  trigger(game, "Victory", [event("TriggerRegisterPlayerEventVictory", preset("Player00")), say("You won"), act("PauseGameOff")]);
  trigger(game, "Timer Check", [event("TriggerRegisterTimerExpireEventBJ", variable("GameTimer")), set("Wave", call("OperatorInt", wave, preset("OperatorAdd"), preset(1))),
    set("Ratio", preset("0.75")), eca(2, "DisplayTimedTextToForce", [call("GetPlayersAll"), preset("4.5"), text("Next wave")], [], false)]);
  trigger(waves, "Wave One", [event("TriggerRegisterTimerEventSingle", preset("10")),
    act("CreateNUnitsAtLoc", preset(3), preset("hfoo"), preset("Player00"), call("GetRectCenter", call("GetPlayableMapRect")), preset("0.0")),
    act("PolledWait", preset("2.5")), say("Wave one is out")]);
  trigger(waves, "Wave Two", [event("TriggerRegisterTimerEventSingle", preset("60")),
    compare(wave, "OperatorEqual", preset(2)),
    ifThenElse([compare(score, "OperatorLess", preset(5))], [say("Easy")], [ifThenElse([compare(score, "OperatorLess", preset(8))], [say("Medium")], [say("Hard")])])]);
  trigger(waves, "Wave Three", [event("TriggerRegisterTimerEventSingle", preset("120")), loop(1, 3, [say("Spawning"), act("PolledWait", preset("1.0"))]),
    set("Spawns", preset(0), preset(3)), act("CustomScriptCode", code("udg_Wave = udg_Wave + 1"))]);
  trigger(waves, "Wave Convert A", [event("TriggerRegisterTimerEventPeriodic", preset("15")), set("Wave", call("OperatorInt", wave, preset("OperatorAdd"), preset(1))), say("Convert me")]);
  trigger(boss, "Boss Spawn", [event("TriggerRegisterTimerEventSingle", preset("300")),
    act("CreateNUnitsAtLoc", preset(1), preset("hfoo"), preset("Player00"), call("GetRectCenter", call("GetPlayableMapRect")), preset("90.0")),
    set("BossUnit", call("GetLastCreatedUnit")), act("SetUnitLifePercentBJ", variable("BossUnit"), preset("50.0"))]);
  trigger(boss, "Boss Dies", [event("TriggerRegisterAnyUnitEventBJ", preset("PlayerUnitEventDeath")),
    cond("OperatorCompareUnit", call("GetDyingUnit"), preset("OperatorEqualENE"), variable("BossUnit")),
    say("The boss is dead"), act("RemoveUnit", call("GetDyingUnit")), set("Score", call("OperatorInt", score, preset("OperatorAdd"), preset(100)))]);
  note(boss, "Boss Notes", "The boss waits five minutes.\nIt has half its life.");
  trigger(boss, "Boss Convert B", [event("TriggerRegisterUnitEvent", variable("BossUnit"), preset("UnitEventDamaged")), act("KillUnit", variable("BossUnit")),
    ifThenElse([cond("OperatorCompareBoolean", variable("Over"), preset("OperatorEqualENE"), preset("true"))], [say("Already over")])]);

  // Utility: custom script lines, script items, a hand written custom-text trigger, trigger control
  trigger(utility, "Debug Script", [event("TriggerRegisterTimerEventSingle", preset("3")), act("CustomScriptCode", code("local x = 1 + 1")),
    act("CustomScriptCode", code("print(\"debug \" .. tostring(x))")), act("CustomScriptCode", code("udg_Ratio = udg_Ratio * 2"))]);
  script(utility, "Lua Helpers", [
    "-- Helpers written by hand: a library item.",
    "LuaGuiHelpers = {}",
    "function LuaGuiHelpers.Clamp(value, low, high)",
    "  if value < low then return low end",
    "  if value > high then return high end",
    "  return value",
    "end",
    ""].join("\r\n"));
  script(utility, "Lua Counter", [
    "local counter = 0",
    "function LuaGuiCount()",
    "  counter = counter + 1",
    "  return counter",
    "end",
    "-- no final newline"].join("\n"));
  custom(utility, "Hand Written", [
    "function Trig_Hand_Written_Actions()",
    "  DisplayTextToPlayer(Player(0), 0, 0, \"hand written, \" .. LuaGuiCount())",
    "end",
    "",
    "function InitTrig_Hand_Written()",
    "  gg_trg_Hand_Written = CreateTrigger()",
    "  TriggerRegisterTimerEventSingle(gg_trg_Hand_Written, 7.0)",
    "  TriggerAddAction(gg_trg_Hand_Written, Trig_Hand_Written_Actions)",
    "end",
    ""].join("\r\n"), { description: "Written as Lua from the start." });
  trigger(utility, "Trigger Control", [event("MapInitializationEvent"), act("DisableTrigger", variable("gg_trg_Game_Over")), act("EnableTrigger", variable("gg_trg_Game_Over"))]);
  trigger(utility, "Time Of Day", [event("TriggerRegisterTimerEventSingle", preset("0.5")), act("SetTimeOfDay", preset("6.0")), act("SetTimeOfDayScalePercentBJ", preset("50.0"))]);
  trigger(utility, "Pause Toggle", [event("TriggerRegisterTimerEventPeriodic", preset("90")), act("PauseGameOn"), act("PolledWait", preset("0.1")), act("PauseGameOff")]);

  // Notes: comments and a trigger whose name and description need care on disk
  note(notes, "Read Me", "This map is made by tests/fixtures/lua-gui-triggers/make.mjs.\nIt has no purpose but the tests.");
  note(notes, "-----", "");
  trigger(notes, "Name With Spaces & Marks", [event("MapInitializationEvent"), say("Odd name")], { description: "Line one\r\nLine two with a tab\there." });
  trigger(notes, "Unicode Äöü Trigger", [event("TriggerRegisterTimerEventSingle", preset("9")), say("Überraschung")]);

  const counts = Array.from({ length: 8 }, () => ({ count: 0, deleted: [] }));
  for (const [type, n] of next) counts[INDEX[type]].count = n;
  // Reforged ids are only unique inside their type: the tree keeps them as numbers the app and the codec both read.
  // The tree order: each folder's children follow it, in the order they were made (the folders were made first).
  const ordered = [];
  const emit = (parent) => { for (const i of items) if (i.parent === parent && i.type !== T.root) { ordered.push(i); if (i.type === T.category) emit(i.id); } };
  ordered.push(items[0]);
  emit(0);
  const file = { reforged: true, version: 7, counts, unknown: 2, variables, items: ordered };
  texts.header = ["-- Header of the Lua GUI map", "LuaGuiHeaderValue = 42", ""].join("\r\n");
  const convert = ["Wave Convert A", "Boss Convert B"];
  return { file, texts, convert, counts: { gui: items.filter((i) => i.type === T.trigger && !i.isCustom).length, all: items.filter((i) => i.type === T.trigger || i.type === T.script || i.type === T.comment).length } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(`${JSON.stringify(luaGuiTriggers(), null, 2)}\n`);
