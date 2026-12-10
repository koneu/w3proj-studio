// The built-in trigger templates against TriggerData as the tests load it (a made-up table with the signatures they use;
// the game's own table too, where the game is there): each builds, inserts into a Reforged and a classic trigger file
// as the editor does (insertPlan), passes the trigger check without an error, leaks nothing, compiles, and survives the
// file's write and read unchanged. And the registry the extension API offers: a test extension adds a template.

import assert from "node:assert/strict";
import { test } from "node:test";
import { gameFiles } from "../../lib/testhelpers/gamefiles";
import { skipOrFail } from "../../lib/testhelpers/testutil";
import { scriptLeaks } from "../../lib/script/leaks";
import { triggersSection } from "../../lib/script/triggers";
import { insertPlan, planTemplate, templateForms, type TemplateForm, type TriggerTemplate } from "../../lib/triggers/templates";
import { guiLeaks } from "../../lib/triggers/leaks";
import { defaultTriggerFile } from "../../lib/triggers/defaults";
import { parseTriggerData, type TriggerData } from "../../lib/triggers/triggerdata";
import { validateTriggers } from "../../lib/triggers/validate";
import { parseWct, parseWtg, textTriggers, writeWct, writeWtg, type CustomTextFile, type Param, type TriggerFile, type TriggerItem } from "../../lib/triggers/wtg";
import { BUILTIN_TEMPLATES } from "./templates";

const DATA = parseTriggerData(`
[TriggerTypes]
integer=0,1,1,Integer
real=0,1,1,Real
string=0,1,1,String
StringExt=0,0,0,Text,string
boolean=0,1,0,Boolean
unit=0,1,1,Unit
player=0,1,1,Player
force=0,1,0,Player Group
group=0,1,0,Unit Group
location=0,1,1,Point
rect=0,1,1,Region
dialog=0,1,0,Dialog
button=0,1,0,Dialog Button
hashtable=0,1,0,Hashtable
playerunitevent=0,0,0,Player Unit Event
ComparisonOperator=0,0,0,Comparison
EqualNotEqualOperator=0,0,0,Equal or Not
showhideoption=0,0,0,Show or Hide
scriptcode=0,0,0,Script Code,string
AnyGlobal=0,0,0,Any Variable
[TriggerParams]
PlayerUnitEventDamaged=1,playerunitevent,EVENT_PLAYER_UNIT_DAMAGED,Is Damaged
OperatorGreater=0,ComparisonOperator,">",Greater Than
OperatorEqualENE=0,EqualNotEqualOperator,"==",Equal To
ShowHideShow=0,showhideoption,true,Show
Player00=0,player,Player(0),Player 1 (Red)
[TriggerEvents]
MapInitializationEvent=0,nothing
TriggerRegisterTimerEventPeriodic=0,real
TriggerRegisterAnyUnitEventBJ=0,playerunitevent
TriggerRegisterDialogEventBJ=0,dialog
[TriggerConditions]
OperatorCompareReal=0,real,ComparisonOperator,real
OperatorCompareButton=0,button,EqualNotEqualOperator,button
[TriggerActions]
CommentString=0,scriptcode
SetVariable=0,AnyGlobal,Null
IfThenElseMultiple=1,nothing
DisplayTextToForce=0,force,StringExt
DialogSetMessageBJ=0,dialog,StringExt
DialogAddButtonBJ=0,dialog,StringExt
DialogDisplayBJ=0,showhideoption,dialog,player
ForGroupMultiple=0,group
_ForGroupMultiple_ScriptName=ForGroupBJ
RemoveLocation=0,location
DestroyGroup=0,group
[TriggerCalls]
GetEventDamage=0,0,real
GetPlayersAll=0,0,force
OperatorString=0,1,string,string,string
R2S=0,1,string,real
GetLastCreatedButtonBJ=0,0,button
GetClickedButtonBJ=0,0,button
GetUnitsInRectAll=0,0,group,rect
GetPlayableMapRect=0,1,rect
GetUnitLoc=0,1,location,unit
GetEnumUnit=0,0,unit
`);

/** A classic (not Reforged) trigger file with one category, like the older maps have. */
const classic = (): TriggerFile => ({
  reforged: false, version: 7, counts: [], unknown: 2, variables: [],
  items: [{ type: 4, id: 0, name: "Triggers", isComment: 0, expanded: 1, parent: -1 }],
} as unknown as TriggerFile);
/** A new map's Reforged file without its melee trigger (the made-up table has no melee functions). */
const reforged = (): TriggerFile => { const f = defaultTriggerFile("Test"); f.items = f.items.filter((i) => i.type !== 8); return f; };

const isGame = (n: string) => !/^(?:Trig_|Repeating_Timer_|Unit_Takes_Damage)/.test(n);

/** Every (template, form, language, file) the built-ins make. */
function cases(data: TriggerData) {
  const out: { name: string; t: TriggerTemplate; form: TemplateForm; language: "jass" | "lua"; file: () => TriggerFile }[] = [];
  for (const t of BUILTIN_TEMPLATES) for (const language of ["jass", "lua"] as const) for (const form of templateForms(t, language)) {
    if (form === "gui" && language === "lua") continue;
    for (const [kind, file] of [["Reforged", reforged], ["classic", classic]] as const) out.push({ name: `${t.title} / ${form} / ${language} / ${kind}`, t, form, language, file });
  }
  void data;
  return out;
}

function checkAll(data: TriggerData) {
  const seen = { gui: 0, script: 0 };
  for (const c of cases(data)) {
    const file = c.file();
    const texts = new Map<TriggerItem, string | null>();
    const plan = planTemplate(file, c.t, c.form, { language: c.language, data });
    const made = insertPlan(file, texts, plan, () => ({ parent: file.items.find((i) => i.type === 4)!.id, index: file.items.length }));
    seen[c.form]++;
    assert.ok(made.length >= 1, c.name);
    // The variables it needs are there with the types it asked for.
    for (const v of plan.variables) assert.ok(file.variables.some((x) => x.name === v.name && x.type === v.type), `${c.name}: ${v.name}`);
    const custom: CustomTextFile = { reforged: file.reforged, version: 1, comment: "", header: null, texts: textTriggers(file).map((t) => texts.get(t) ?? null) };
    // No error from the trigger check (the scripts of the file as the check reads them).
    const errors = validateTriggers(file, data, { scripts: custom.texts, language: c.language }).filter((i) => i.severity === "error");
    assert.deepEqual(errors.map((e) => e.message), [], c.name);
    // No leak, GUI or script.
    assert.deepEqual(guiLeaks(file, data), [], c.name);
    for (const t of custom.texts) if (t) assert.deepEqual(scriptLeaks(t, c.language === "lua", isGame), [], c.name);
    // Compiles to a script that runs the trigger.
    const section = triggersSection({ data, triggers: file, custom, lua: c.language === "lua" });
    for (const t of made) assert.ok(section.includes(`InitTrig_${t.name.replace(/ /g, "_")}`), `${c.name}: InitTrig_${t.name}`);
    // The files' write and read give the same back.
    const back = parseWtg(writeWtg(file), data);
    assert.deepEqual(back, file, c.name);
    assert.deepEqual(writeWtg(back), writeWtg(file), c.name);
    const wct = parseWct(writeWct(custom), textTriggers(file).length);
    assert.deepEqual(wct.texts.map((t) => t ?? null), custom.texts.map((t) => t ?? null), c.name);
    // Ids are free of each other.
    const ids = file.items.filter((i) => i.type === 8).map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, `${c.name}: ids ${ids}`);
  }
  assert.ok(seen.gui >= 6 && seen.script >= 6, `GUI and script forms were both built (${seen.gui}, ${seen.script})`);
}

test("every built-in template builds, passes the trigger check, leaks nothing, compiles and survives the file's write and read", () => {
  checkAll(DATA);
});

test("the built-in templates build against the game's own TriggerData too", (t) => {
  const f = gameFiles(["War3.w3mod:ui/triggerdata.txt"])[0];
  if (!f) return skipOrFail(t, "the game's UI\\TriggerData.txt isn't readable here");
  checkAll(parseTriggerData(new TextDecoder("utf-8").decode(f.bytes)));
});

test("the four built-ins: timer (script), damage (GUI and script), dialog and periodic pick (GUI)", () => {
  const by = Object.fromEntries(BUILTIN_TEMPLATES.map((t) => [t.title, t]));
  assert.equal(BUILTIN_TEMPLATES.length, 4);
  assert.deepEqual(templateForms(by["Repeating Timer with Hashtable Data"], "jass"), ["script"]);
  assert.deepEqual(templateForms(by["Unit Takes Damage"], "lua"), ["gui", "script"]);
  assert.deepEqual(templateForms(by["Dialog with Two Buttons"], "jass"), ["gui"]);
  assert.deepEqual(templateForms(by["Periodic Pick of Units in a Region"], "lua"), ["gui"]);
  // The timer keeps its data in a hashtable and has a start, a callback and a cleanup.
  const text = (by["Repeating Timer with Hashtable Data"].script!.jass as (n: { name: string; ident: string }) => string)({ name: "T", ident: "T" });
  assert.match(text, /function T_Start /);
  assert.match(text, /function T_Tick /);
  assert.match(text, /function T_Stop /);
  assert.match(text, /FlushChildHashtable\(udg_TimerData/);
});

test("control: the leaks check does catch a leaky template, so its silence on the built-ins means something", () => {
  const leaky: TriggerTemplate = {
    id: "t.leaky", title: "Leaky",
    gui: () => ({ triggers: [{ name: "Leaky", ecas: [{ kind: 2, name: "DestroyGroup", enabled: true, children: [], params: [{ type: 2, value: "GetUnitsInRectAll", call: { kind: 3, name: "GetUnitsInRectAll", hasParams: true, trailer: 0, params: [{ type: 2, value: "GetPlayableMapRect", call: { kind: 3, name: "GetPlayableMapRect", hasParams: true, trailer: 0, params: [] } as unknown as Param["call"] } as Param] } }] }, { kind: 2, name: "ForGroupMultiple", enabled: true, children: [], params: [{ type: 2, value: "GetUnitsInRectAll", call: { kind: 3, name: "GetUnitsInRectAll", hasParams: true, trailer: 0, params: [{ type: 0, value: "x" }] } }] }] }] }),
  };
  const file = reforged();
  insertPlan(file, new Map(), planTemplate(file, leaky, "gui", { language: "jass", data: DATA }), () => ({ parent: file.items.find((i) => i.type === 4)!.id, index: file.items.length }));
  assert.ok(guiLeaks(file, DATA).length >= 1);
  // The trigger check catches a line the game doesn't know (the control for its silence).
  const unknown = reforged();
  insertPlan(unknown, new Map(), planTemplate(unknown, { id: "t.u", title: "U", gui: () => ({ triggers: [{ name: "U", ecas: [{ kind: 2, name: "NoSuchAction", enabled: true, params: [], children: [] }] }] }) }, "gui", { language: "jass", data: DATA }), () => ({ parent: 1, index: unknown.items.length }));
  assert.equal(validateTriggers(unknown, DATA).filter((i) => i.severity === "error").length, 1);
  // And a script that never removes its point is a script leak.
  assert.ok(scriptLeaks("function F takes nothing returns nothing\n    local location l = Location(0.0, 0.0)\n    call BJDebugMsg(R2S(GetLocationX(l)))\nendfunction\n", false, isGame).length >= 1);
});

test("a template that can't be inserted changes nothing: a variable of another type, a function the game lacks, a bad shape", () => {
  const by = Object.fromEntries(BUILTIN_TEMPLATES.map((t) => [t.title, t]));
  const file = reforged();
  file.variables.push({ name: "TempGroup", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0, parent: -1 });
  const before = JSON.stringify(file);
  assert.throws(() => planTemplate(file, by["Periodic Pick of Units in a Region"], "gui", { language: "jass", data: DATA }), /already has a variable TempGroup \(integer\)/);
  const noDamage = parseTriggerData("[TriggerEvents]\nMapInitializationEvent=0,nothing\n");
  assert.throws(() => planTemplate(reforged(), by["Unit Takes Damage"], "gui", { language: "jass", data: noDamage }), /TriggerData has no .*PlayerUnitEventDamaged/);
  assert.throws(() => planTemplate(reforged(), by["Dialog with Two Buttons"], "script", { language: "jass", data: DATA }), /no JASS script form/);
  assert.throws(() => planTemplate(reforged(), { id: "t.bad", title: "Bad", gui: () => ({ triggers: [{ name: "X", ecas: [{ nope: 1 } as never] }] }) }, "gui", { language: "jass", data: DATA }), /isn't a trigger line/);
  assert.throws(() => planTemplate(reforged(), { id: "t.v", title: "V", script: { name: "V", jass: "x", variables: [{ name: "bad name", type: "integer" }] } }, "script", { language: "jass", data: DATA }), /isn't a variable name/);
  assert.equal(JSON.stringify(file), before);
});

test("the same template inserted twice gets its own names and shares the variables", () => {
  const t = BUILTIN_TEMPLATES[0];
  const file = classic(), texts = new Map<TriggerItem, string | null>();
  const at = () => ({ parent: 0, index: file.items.length });
  insertPlan(file, texts, planTemplate(file, t, "script", { language: "jass", data: DATA }), at);
  insertPlan(file, texts, planTemplate(file, t, "script", { language: "jass", data: DATA }), at);
  assert.deepEqual(file.items.filter((i) => i.type === 8).map((i) => i.name), ["Repeating Timer", "Repeating Timer 2"]);
  assert.equal(file.variables.filter((v) => v.name === "TimerData").length, 1);
  // The second one's functions carry its own name.
  const texts2 = [...texts.values()];
  assert.match(texts2[1]!, /InitTrig_Repeating_Timer_2/);
  assert.doesNotMatch(texts2[1]!, /InitTrig_Repeating_Timer takes/);
});
