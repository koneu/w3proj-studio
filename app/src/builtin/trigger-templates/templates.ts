// The built-in trigger templates, written for this project (nothing is copied from the game's maps or from other
// people's systems). Each is a TriggerTemplate (lib/triggers/templates.ts) that the extension registers through the same
// registerTemplate call other extensions use. The GUI ones are built from the game's TriggerData and throw a message when
// it lacks a function they use; none of them leaks a handle (the Problems check "leaks" stays silent on them).

import { ACTION, CALL, CONDITION, EVENT, type TriggerData } from "../../lib/triggers/triggerdata";
import type { TriggerTemplate } from "../../lib/triggers/templates";
import type { Eca, Param } from "../../lib/triggers/wtg";

const PRESET = 0, VARIABLE = 1, FUNCTION = 2, VALUE = 3;

const preset = (value: string): Param => ({ type: PRESET, value });
const variable = (value: string): Param => ({ type: VARIABLE, value });
/** A typed-in number or text (text isn't quoted: the compiler does that). */
const value = (v: string): Param => ({ type: VALUE, value: v });
const call = (name: string, ...params: Param[]): Param => ({ type: FUNCTION, value: name, call: { kind: CALL, name, hasParams: true, params, trailer: 0 } });
const line = (kind: number, name: string, params: Param[], children: Eca[] = [], group?: number): Eca =>
  ({ kind, ...(group === undefined ? {} : { group }), name, enabled: true, params, children });
const event = (name: string, ...params: Param[]) => line(EVENT, name, params);
const condition = (name: string, params: Param[], group?: number) => line(CONDITION, name, params, [], group);
const action = (name: string, params: Param[], children: Eca[] = [], group?: number) => line(ACTION, name, params, children, group);
const comment = (text: string, group?: number) => action("CommentString", [value(text)], [], group);

/** Throws, naming what is missing, unless the game's TriggerData has every function and preset `eca` and its calls use
 *  (an older game, or a game without the part of the editor a template needs). */
function need(data: TriggerData, title: string, ecas: Eca[], presets: string[] = []): void {
  const missing = new Set<string>();
  const callOf = (p: Param) => {
    if (p.type === PRESET && !p.value.match(/^[\d.-]+$/) && !data.presets.has(p.value)) missing.add(p.value);
    if (p.call) { if (!data.find(p.call.kind, p.call.name)) missing.add(p.call.name); p.call.params.forEach(callOf); }
  };
  const visit = (e: Eca) => { if (!data.find(e.kind, e.name)) missing.add(e.name); e.params.forEach(callOf); e.children.forEach(visit); };
  ecas.forEach(visit);
  for (const p of presets) if (!data.presets.has(p)) missing.add(p);
  if (missing.size) throw new Error(`"${title}" can't be built: this game's TriggerData has no ${[...missing].join(", ")}.`);
}

const GUI_DAMAGE = "Unit Takes Damage";
const DAMAGE_NOTE = "Uses the Generic Unit Event \"Unit Is Damaged\", which patch 1.31 added: it fires for every unit in the map. On older patches that event doesn't exist; use the Specific Unit Event \"Unit Is Damaged\" and register it for each unit instead.";

export const BUILTIN_TEMPLATES: TriggerTemplate[] = [
  {
    id: "w3.triggerTemplates.repeatingTimer",
    title: "Repeating Timer with Hashtable Data",
    description: "A timer that ticks a few times, keeping its counters in a hashtable under its handle id; start, callback and cleanup functions",
    script: {
      name: "Repeating Timer",
      description: "A repeating timer whose data lives in the hashtable variable TimerData. Start it with <name>_Start(period, ticks); it stops and cleans up after the last tick.",
      variables: [{ name: "TimerData", type: "hashtable" }],
      jass: ({ ident }) => [
        `// Repeating timer. Its data is kept in the hashtable udg_TimerData under the timer's handle id:`,
        `// child 0 = ticks so far, child 1 = ticks wanted.`,
        ``,
        `// Cleanup: forgets the timer's data and destroys it.`,
        `function ${ident}_Stop takes timer t returns nothing`,
        `    call FlushChildHashtable(udg_TimerData, GetHandleId(t))`,
        `    call PauseTimer(t)`,
        `    call DestroyTimer(t)`,
        `endfunction`,
        ``,
        `// Callback: runs every period.`,
        `function ${ident}_Tick takes nothing returns nothing`,
        `    local timer t = GetExpiredTimer()`,
        `    local integer key = GetHandleId(t)`,
        `    local integer done = LoadInteger(udg_TimerData, key, 0) + 1`,
        `    local integer wanted = LoadInteger(udg_TimerData, key, 1)`,
        `    call SaveInteger(udg_TimerData, key, 0, done)`,
        `    call BJDebugMsg("Tick " + I2S(done) + " of " + I2S(wanted))`,
        `    if done >= wanted then`,
        `        call ${ident}_Stop(t)`,
        `    endif`,
        `    set t = null`,
        `endfunction`,
        ``,
        `// Start: a timer that ticks (the parameter) times, period seconds apart.`,
        `function ${ident}_Start takes real period, integer ticks returns timer`,
        `    local timer t = CreateTimer()`,
        `    call SaveInteger(udg_TimerData, GetHandleId(t), 0, 0)`,
        `    call SaveInteger(udg_TimerData, GetHandleId(t), 1, ticks)`,
        `    call TimerStart(t, period, true, function ${ident}_Tick)`,
        `    return t`,
        `endfunction`,
        ``,
        `function InitTrig_${ident} takes nothing returns nothing`,
        `    if udg_TimerData == null then`,
        `        set udg_TimerData = InitHashtable()`,
        `    endif`,
        `    call ${ident}_Start(1.0, 5)`,
        `endfunction`,
        ``,
      ].join("\n"),
      lua: ({ ident }) => [
        `-- Repeating timer. Its data is kept in the hashtable udg_TimerData under the timer's handle id:`,
        `-- child 0 = ticks so far, child 1 = ticks wanted.`,
        ``,
        `-- Cleanup: forgets the timer's data and destroys it.`,
        `function ${ident}_Stop(t)`,
        `    FlushChildHashtable(udg_TimerData, GetHandleId(t))`,
        `    PauseTimer(t)`,
        `    DestroyTimer(t)`,
        `end`,
        ``,
        `-- Callback: runs every period.`,
        `function ${ident}_Tick()`,
        `    local t = GetExpiredTimer()`,
        `    local key = GetHandleId(t)`,
        `    local done = LoadInteger(udg_TimerData, key, 0) + 1`,
        `    local wanted = LoadInteger(udg_TimerData, key, 1)`,
        `    SaveInteger(udg_TimerData, key, 0, done)`,
        `    BJDebugMsg("Tick " .. I2S(done) .. " of " .. I2S(wanted))`,
        `    if done >= wanted then`,
        `        ${ident}_Stop(t)`,
        `    end`,
        `end`,
        ``,
        `-- Start: a timer that ticks (the parameter) times, period seconds apart.`,
        `function ${ident}_Start(period, ticks)`,
        `    local t = CreateTimer()`,
        `    SaveInteger(udg_TimerData, GetHandleId(t), 0, 0)`,
        `    SaveInteger(udg_TimerData, GetHandleId(t), 1, ticks)`,
        `    TimerStart(t, period, true, ${ident}_Tick)`,
        `    return t`,
        `end`,
        ``,
        `function InitTrig_${ident}()`,
        `    if udg_TimerData == nil then`,
        `        udg_TimerData = InitHashtable()`,
        `    end`,
        `    ${ident}_Start(1.0, 5)`,
        `end`,
        ``,
      ].join("\n"),
    },
  },
  {
    id: "w3.triggerTemplates.unitTakesDamage",
    title: GUI_DAMAGE,
    description: "Reacts to damage dealt to any unit (Generic Unit Event, patch 1.31 or newer)",
    gui: (data) => {
      const ecas = [
        event("TriggerRegisterAnyUnitEventBJ", preset("PlayerUnitEventDamaged")),
        condition("OperatorCompareReal", [call("GetEventDamage"), preset("OperatorGreater"), value("0")]),
        comment("Damage Taken is the damage dealt, Damage Source the unit that dealt it, Triggering Unit the one hurt."),
        action("DisplayTextToForce", [call("GetPlayersAll"), call("OperatorString", value("Damage taken: "), call("R2S", call("GetEventDamage")))]),
      ];
      need(data, GUI_DAMAGE, ecas);
      return { triggers: [{ name: GUI_DAMAGE, description: DAMAGE_NOTE, ecas }] };
    },
    script: {
      name: GUI_DAMAGE,
      description: DAMAGE_NOTE,
      jass: ({ ident }) => [
        `// ${DAMAGE_NOTE}`,
        `function Trig_${ident}_Conditions takes nothing returns boolean`,
        `    return GetEventDamage() > 0`,
        `endfunction`,
        ``,
        `function Trig_${ident}_Actions takes nothing returns nothing`,
        `    // GetTriggerUnit() was hurt, GetEventDamageSource() dealt GetEventDamage().`,
        `    call DisplayTextToForce(GetPlayersAll(), "Damage taken: " + R2S(GetEventDamage()))`,
        `endfunction`,
        ``,
        `function InitTrig_${ident} takes nothing returns nothing`,
        `    set gg_trg_${ident} = CreateTrigger()`,
        `    call TriggerRegisterAnyUnitEventBJ(gg_trg_${ident}, EVENT_PLAYER_UNIT_DAMAGED)`,
        `    call TriggerAddCondition(gg_trg_${ident}, Condition(function Trig_${ident}_Conditions))`,
        `    call TriggerAddAction(gg_trg_${ident}, function Trig_${ident}_Actions)`,
        `endfunction`,
        ``,
      ].join("\n"),
      lua: ({ ident }) => [
        `-- ${DAMAGE_NOTE}`,
        `function Trig_${ident}_Conditions()`,
        `    return GetEventDamage() > 0`,
        `end`,
        ``,
        `function Trig_${ident}_Actions()`,
        `    -- GetTriggerUnit() was hurt, GetEventDamageSource() dealt GetEventDamage().`,
        `    DisplayTextToForce(GetPlayersAll(), "Damage taken: " .. R2S(GetEventDamage()))`,
        `end`,
        ``,
        `function InitTrig_${ident}()`,
        `    gg_trg_${ident} = CreateTrigger()`,
        `    TriggerRegisterAnyUnitEventBJ(gg_trg_${ident}, EVENT_PLAYER_UNIT_DAMAGED)`,
        `    TriggerAddCondition(gg_trg_${ident}, Condition(Trig_${ident}_Conditions))`,
        `    TriggerAddAction(gg_trg_${ident}, Trig_${ident}_Actions)`,
        `end`,
        ``,
      ].join("\n"),
    },
  },
  {
    id: "w3.triggerTemplates.dialogTwoButtons",
    title: "Dialog with Two Buttons",
    description: "Shows a Yes/No dialog at map start and a trigger that tells which button was clicked; makes the dialog and button variables",
    gui: (data) => {
      const dialog = () => variable("QuestionDialog");
      const show = [
        event("MapInitializationEvent"),
        action("DialogSetMessageBJ", [dialog(), value("Do you want to continue?")]),
        action("DialogAddButtonBJ", [dialog(), value("Yes")]),
        action("SetVariable", [variable("QuestionYes"), call("GetLastCreatedButtonBJ")]),
        action("DialogAddButtonBJ", [dialog(), value("No")]),
        action("SetVariable", [variable("QuestionNo"), call("GetLastCreatedButtonBJ")]),
        action("DialogDisplayBJ", [preset("ShowHideShow"), dialog(), preset("Player00")]),
      ];
      const answer = [
        event("TriggerRegisterDialogEventBJ", dialog()),
        action("IfThenElseMultiple", [], [
          condition("OperatorCompareButton", [call("GetClickedButtonBJ"), preset("OperatorEqualENE"), variable("QuestionYes")], 0),
          action("DisplayTextToForce", [call("GetPlayersAll"), value("Yes was clicked.")], [], 1),
          action("DisplayTextToForce", [call("GetPlayersAll"), value("No was clicked.")], [], 2),
        ]),
      ];
      need(data, "Dialog with Two Buttons", [...show, ...answer]);
      return {
        variables: [{ name: "QuestionDialog", type: "dialog" }, { name: "QuestionYes", type: "button" }, { name: "QuestionNo", type: "button" }],
        triggers: [
          { name: "Question Dialog Show", description: "Fills the dialog QuestionDialog with a title and two buttons and shows it to player 1 when the map starts.", runOnInit: true, ecas: show },
          { name: "Question Dialog Answer", description: "Runs when a button of QuestionDialog is clicked; Clicked Dialog Button is compared with the two button variables.", ecas: answer },
        ],
      };
    },
  },
  {
    id: "w3.triggerTemplates.periodicGroup",
    title: "Periodic Pick of Units in a Region",
    description: "Every two seconds, picks the units in a region and does something with each; removes its group and point (no leak)",
    gui: (data) => {
      const ecas = [
        event("TriggerRegisterTimerEventPeriodic", value("2")),
        comment("The playable map area is the region here: put your own region in its place."),
        action("SetVariable", [variable("TempGroup"), call("GetUnitsInRectAll", call("GetPlayableMapRect"))]),
        action("ForGroupMultiple", [variable("TempGroup")], [
          action("SetVariable", [variable("TempPoint"), call("GetUnitLoc", call("GetEnumUnit"))], [], 0),
          comment("Do something with the Picked Unit and its position TempPoint here.", 0),
          action("RemoveLocation", [variable("TempPoint")], [], 0),
        ]),
        action("DestroyGroup", [variable("TempGroup")]),
      ];
      need(data, "Periodic Pick of Units in a Region", ecas);
      return {
        variables: [{ name: "TempGroup", type: "group" }, { name: "TempPoint", type: "location" }],
        triggers: [{ name: "Periodic Pick", description: "Picks the units in a region every 2 seconds. The group and the point are stored in variables and removed, so nothing leaks.", ecas }],
      };
    },
  },
];
