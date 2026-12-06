import assert from "node:assert/strict";
import { test } from "node:test";
import type { DisplayContext } from "../../lib/triggers/display";
import { ACTION, CONDITION, EVENT, type TriggerData } from "../../lib/triggers/triggerdata";
import { textTriggers, type Eca, type TriggerFile, type TriggerItem } from "../../lib/triggers/wtg";
import { addScriptTrigger, addVariable, exportedTriggers, findTrigger, mapFileName, removeTrigger, removeVariable, variableUses, scriptWarning, triggerDetail, triggerList, variableArgs } from "./triggerinfo";

// No TriggerData here: functions show as name(arguments).
const ctx = { data: { find: () => undefined, categories: new Map() } as unknown as TriggerData } as DisplayContext;
const eca = (kind: number, name: string, over: Partial<Eca> = {}): Eca => ({ kind, name, enabled: true, params: [], children: [], ...over });
const trigger = (name: string, parent: number, over: Partial<TriggerItem> = {}) => ({
  type: 8, name, description: "", isComment: 0, id: 100, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent, ecas: [], ...over,
}) as TriggerItem;

const file = {
  variables: [{ name: "Count", type: "integer", isArray: false, initialValue: "0" }],
  items: [
    { type: 4, id: 1, name: "Setup", isComment: 0, expanded: 1, parent: -1 },
    trigger("Init", 1),
    trigger("Script", 1, { isCustom: true }),
    trigger("Lost", 77, { enabled: false }),
    { type: 16, name: "A note", description: "", isComment: 1, id: 5, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 1, ecas: [] },
  ],
} as unknown as TriggerFile;

test("the list goes by category, keeps triggers without one, and leaves comments out", () => {
  const list = triggerList(file, false);
  assert.equal(list.triggers, 3);
  assert.deepEqual(list.categories.map((c) => [c.category, c.triggers.map((t) => `${t.name}:${t.form}`)]),
    [["Setup", ["Init:gui", "Script:script"]], ["", ["Lost:gui"]]]);
  assert.equal("variables" in list, false);
  assert.deepEqual(triggerList(file, true).variables, [{ name: "Count", type: "integer", isArray: false, initialValue: "0" }]);
});

test("names are found whatever their case", () => {
  assert.equal(findTrigger(file, "init")?.name, "Init");
  assert.equal(findTrigger(file, "A note"), null);
  assert.equal(findTrigger(file, "nothing"), null);
});

test("a GUI trigger reads as its events, conditions and actions, nested and with what's off marked", () => {
  const t = trigger("Fight", 1, { description: "TRIGSTR_1", ecas: [
    eca(EVENT, "Start"),
    eca(CONDITION, "Check"),
    eca(ACTION, "Off", { enabled: false }),
    eca(ACTION, "IfThenElseMultiple", { children: [
      eca(CONDITION, "Test", { group: 0 }),
      eca(ACTION, "Win", { group: 1 }),
      eca(ACTION, "Lose", { group: 2 }),
    ] }),
  ] });
  const got = triggerDetail(t, null, ctx, () => "Starts the fight");
  assert.equal(got.description, "Starts the fight");
  assert.deepEqual(got.events, ["Start()"]);
  assert.deepEqual(got.conditions, ["Check()"]);
  assert.deepEqual(got.actions, [
    "(disabled) Off()",
    "IfThenElseMultiple()",
    "    If - Conditions",
    "        Test()",
    "    Then - Actions",
    "        Win()",
    "    Else - Actions",
    "        Lose()",
  ]);
});

test("a new script trigger goes last in its category, with its text at the same place", () => {
  const made = () => {
    const f = structuredClone(file);
    f.items.splice(1, 0, { type: 4, id: 2, name: "Later", isComment: 0, expanded: 1, parent: -1 });
    return f;
  };
  const f = made(), scripts = { reforged: false, version: 1, comment: "", header: "", texts: ["a", "b", "c"] };
  const t = addScriptTrigger(f, scripts, "New", "code");
  assert.equal(f.items[f.items.indexOf(t) - 1].name, "A note");
  assert.deepEqual([t.type, t.isCustom, t.parent], [8, true, 1]);
  const order = f.items.filter((i) => i.type === 8).map((i) => i.name);
  assert.deepEqual(order, ["Init", "Script", "Lost", "New"].filter((n) => order.includes(n)));
  assert.equal(scripts.texts[order.indexOf("New")], "code");
  assert.equal(scripts.texts.length, 4);
  assert.equal(addScriptTrigger(made(), { ...scripts, texts: [] }, "Inside", "", "later").parent, 2);
  assert.throws(() => addScriptTrigger(made(), scripts, "init", "x"), /already something named/);
  assert.throws(() => addScriptTrigger(made(), scripts, "X", "x", "Nowhere"), /no category/);
});

test("a script without its init function is said to be a library", () => {
  assert.equal(scriptWarning("Flame Wall", "function InitTrig_Flame_Wall takes nothing returns nothing"), null);
  assert.match(scriptWarning("Flame Wall", "function Other takes nothing returns nothing") ?? "", /InitTrig_Flame_Wall/);
});

test("reforged files get a real trigger too, not a script item, and count it", () => {
  const f = { reforged: true, counts: Array.from({ length: 8 }, () => ({ count: 0, deleted: [] })), variables: [], items: [{ type: 4, id: 2 << 24, name: "C", isComment: 0, expanded: 1, parent: -1 }] } as unknown as TriggerFile;
  const t = addScriptTrigger(f, { reforged: true, version: 1, comment: "", header: "", texts: [] }, "New", "code");
  assert.equal(t.type, 8);
  assert.equal(t.isCustom, true);
  assert.equal(t.id, 3 << 24);
  assert.equal(f.counts[3].count, 1);
});

test("removing a trigger takes its text along, not another's", () => {
  const f = structuredClone(file), scripts = { reforged: false, version: 1, comment: "", header: "", texts: ["a", "b", "c"] };
  removeTrigger(f, scripts, findTrigger(f, "Script")!);
  assert.deepEqual(scripts.texts, ["a", "c"]);
  assert.equal(findTrigger(f, "Script"), null);
  assert.equal(findTrigger(f, "Lost")?.name, "Lost");
});

test("a variable in use stays, and the answer says where", () => {
  const v = { name: "Heat", type: "real", isArray: false, arraySize: 1, initialValue: "" };
  const f = structuredClone(file), scripts = { header: "", texts: textTriggers(f).map(() => "") } as unknown as Parameters<typeof removeVariable>[1];
  addVariable(f, v);
  addScriptTrigger(f, scripts, "Burn", "call BJDebugMsg(R2S(udg_Heat))", undefined);
  assert.throws(() => removeVariable(f, scripts, "Heat"), /Heat is still used by: Burn/);
  (scripts as { texts: string[] }).texts.fill("call DoNothing()");
  (scripts as { header: string }).header = "// udg_Heat";
  assert.throws(() => removeVariable(f, scripts, "Heat"), /custom script/);
  (scripts as { header: string }).header = "// udg_Heater is another";
  assert.equal(removeVariable(f, scripts, "heat"), "Heat", "any case, and only the whole name counts");
  assert.ok(!f.variables.some((x) => x.name === "Heat"));
  assert.throws(() => removeVariable(f, scripts, "Heat"), /no variable/);
  f.variables.forEach((x, i) => assert.equal(x.id, i));
});

test("a Reforged variable leaves its category, and its number isn't used again", () => {
  const v = { name: "Heat", type: "real", isArray: false, arraySize: 1, initialValue: "" };
  const r = { reforged: true, counts: Array.from({ length: 8 }, () => ({ count: 0, deleted: [] as number[] })), variables: [], items: [{ type: 4, id: 2 << 24, name: "Home", isComment: 0, expanded: 1, parent: -1 }] } as unknown as TriggerFile;
  addVariable(r, v);
  const id = r.variables[0].id;
  removeVariable(r, { header: "", texts: [] } as unknown as Parameters<typeof removeVariable>[1], "Heat");
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.counts[6].deleted, [id]);
});

test("variables: names are unique; Reforged lists them in a category and counts them", () => {
  const v = { name: "Heat", type: "real", isArray: false, arraySize: 1, initialValue: "" };
  const f = structuredClone(file);
  addVariable(f, v);
  assert.deepEqual([f.variables[1].name, f.variables[1].parent, f.variables[1].id], ["Heat", -1, 1]);
  assert.throws(() => addVariable(f, { ...v, name: "heat" }), /already a variable/);
  assert.equal(f.variables[1].initialized, false);
  const r = { reforged: true, counts: Array.from({ length: 8 }, () => ({ count: 0, deleted: [] })), variables: [], items: [{ type: 4, id: 2 << 24, name: "C", isComment: 0, expanded: 1, parent: -1 }] } as unknown as TriggerFile;
  addVariable(r, { ...v, initialValue: "1.0" });
  assert.deepEqual([r.variables[0].id, r.variables[0].parent, r.variables[0].initialized], [6 << 24, 2 << 24, true]);
  assert.equal(r.items[1].type, 64);
  assert.equal(r.counts[6].count, 1);
});

test("add_trigger_variable refuses a size or initial value the file or script can't hold, before anything changes; the edges are taken", () => {
  for (const size of [0, 32769, 1.5, -1, 1e10, "4"]) assert.throws(() => variableArgs("integer", "integer", size, ""), /size must be a whole number from 1 to 32768/, String(size));
  for (const [base, init] of [["integer", "2147483648"], ["integer", "1.5"], ["integer", "many"], ["real", "1e39"], ["real", "far"]]) {
    assert.throws(() => variableArgs(base, base, undefined, init), /initialValue: /, `${base} ${init}`);
  }
  assert.deepEqual(variableArgs("integer", "integer", 32768, "-2147483648"), { arraySize: 32768, initialValue: "-2147483648" });
  assert.deepEqual(variableArgs("integer", "integer", 1, "2147483647"), { arraySize: 1, initialValue: "2147483647" });
  assert.deepEqual(variableArgs("real", "real", undefined, "2"), { arraySize: 1, initialValue: "2.00" }, "as the Variables table writes a real");
  assert.deepEqual(variableArgs("unit", "unit", undefined, undefined), { arraySize: 1, initialValue: "" });
});

test("a trigger in script gives its text", () => {
  const got = triggerDetail(trigger("Script", 1, { isCustom: true }), "function x takes nothing returns nothing", ctx, (v) => v);
  assert.equal(got.script, "function x takes nothing returns nothing");
  assert.equal("actions" in got, false);
});

test("the map file name is the pack output's file name", () => {
  assert.equal(mapFileName("/p/s/build/s.w3x"), "s.w3x");
  assert.equal(mapFileName("C:\\p\\s\\build\\My Map.w3m"), "My Map.w3m");
  assert.equal(mapFileName("/c/maps/Chapter01.w3m/build/Chapter01.w3m.w3x"), "Chapter01.w3m");
  assert.equal(mapFileName(undefined), undefined);
  assert.equal(mapFileName(""), undefined);
});

test("Export Triggers names a Reforged file's root after the map file and leaves the trigger file as it is", () => {
  const reforged = {
    reforged: true, version: 7, counts: [], unknown: 2, variables: [],
    items: [{ type: 1, id: 0, name: "Untitled", isComment: 0, expanded: 0, parent: -1 }, { type: 4, id: 0x02000000, name: "Initialization", isComment: 0, expanded: 0, parent: 0 }],
  } as TriggerFile;
  const out = exportedTriggers(reforged, "s.w3m");
  assert.deepEqual(out.items.map((i) => i.name), ["s.w3m", "Initialization"]);
  assert.equal(reforged.items[0].name, "Untitled", "the editor's file keeps its root");
  assert.equal(exportedTriggers(reforged, undefined), reforged);
  // A classic file has no root.
  assert.equal(exportedTriggers(file, "s.w3m"), file);
});

test("categories sharing an id (World Editor maps): list_triggers and a new script trigger go by the tree's structure", () => {
  const cat = (name: string) => ({ type: 4 as const, id: 0x2000003, name, isComment: 0, expanded: 1, parent: 0 });
  const f: TriggerFile = {
    reforged: true, version: 7, unknown: 2, counts: Array.from({ length: 8 }, () => ({ count: 9, deleted: [] })), variables: [],
    items: [{ type: 1, id: 0, name: "Map", isComment: 0, expanded: 1, parent: -1 }, cat("Initialization"), trigger("Melee Initialization", 0x2000003, { id: 0x3000001 }) as TriggerItem,
      cat("MapEvents"), trigger("Boss Dies", 0x2000003, { id: 0x3000002 }) as TriggerItem],
  };
  assert.deepEqual(triggerList(f, false).categories.map((c) => [c.category, c.triggers.map((t) => t.name)]), [["Initialization", ["Melee Initialization"]], ["MapEvents", ["Boss Dies"]]]);
  const scripts = { reforged: true, version: 1, comment: "", header: null, texts: [null, null] };
  addScriptTrigger(f, scripts, "Added", "// x", "Initialization");
  // Right after Initialization's own contents, not after the other category's trigger with its id.
  assert.deepEqual(f.items.map((i) => i.name), ["Map", "Initialization", "Melee Initialization", "Added", "MapEvents", "Boss Dies"]);
  assert.deepEqual(scripts.texts, [null, "// x", null]);
});

test("variableUses: a name with regex syntax is searched as text", () => {
  const file = { items: [], variables: [] } as unknown as TriggerFile;
  const scripts = { header: "set udg_axb = 1\nset udg_a(b = 2", texts: [] } as never;
  assert.deepEqual(variableUses(file, scripts, "a.b"), []);
  assert.deepEqual(variableUses(file, scripts, "a(b"), ["the map's custom script"]);
  assert.deepEqual(variableUses(file, { header: "udg_a.b", texts: [] } as never, "a.b"), ["the map's custom script"]);
});
