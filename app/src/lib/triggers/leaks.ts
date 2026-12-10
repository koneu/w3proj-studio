// Handles GUI triggers make and never remove, and the quick fix for the mechanical case.
//
// What makes one is read from the game's TriggerData as loaded: a call (a "function that returns a value") whose return
// type is a handle that has to be removed. Used inline in a condition or action, nothing holds it afterwards: "Position of
// unit" in "Create unit at point" leaves a location behind on every run. A call that is the value of "Set variable" is
// stored (the trigger, or another, may remove it) and not reported.
//
// Not reported: calls that return a handle they didn't make (EXISTING), a group under bj_wantDestroyGroup (a Custom
// Script line right before the action), events (they run once), disabled lines and triggers, and, for special effects,
// a trigger that refers to the last created effect or has a Custom Script that mentions an effect.

import { addVariable } from "./addvariable";
import { ACTION, CONDITION, type TriggerData, type TriggerFunction } from "./triggerdata";
import type { Eca, Param, TriggerFile, TriggerItem } from "./wtg";

/** The return types of calls that are handles to remove, and the script function that removes each. */
export const HANDLE_REMOVERS: Record<string, string> = {
  location: "RemoveLocation", group: "DestroyGroup", force: "DestroyForce", effect: "DestroyEffect", lightning: "DestroyLightning", timer: "DestroyTimer",
};

/** Calls of those types that give back a handle that already exists (the last created one, a saved one, the expired
 *  timer, the constant group of all players), so nothing is made. */
export const EXISTING = /^(?:GetLastCreated\w*|Load\w+HandleBJ|GetExpiredTimer|GetPlayersAll)$/;

/** Actions that make a special effect (the one a later "Last created special effect" is). */
const EFFECT_ACTIONS = /^AddSpecialEffect/;
/** What a trigger that handles its effect uses: Destroy/Remove Special Effect (also after a time), the last created
 *  effect read back, one saved to a hashtable. */
const EFFECT_USES = /^(?:Destroy|Remove)Effect|^GetLastCreatedEffectBJ$|^SaveEffectHandleBJ$/;

/** The variable each type's quick fix makes. */
const VARIABLE_NAMES: Record<string, string> = { location: "TempPoint", group: "TempGroup", force: "TempForce", effect: "TempEffect", lightning: "TempLightning", timer: "TempTimer" };

export interface GuiLeakCall {
  /** The function (script name) and its name as the editor shows it. */
  name: string;
  displayName: string;
  type: string;
  remove: string;
  /** Where the call is in the line: the indexes of the parameters from the line's own down to it (-1: an array index). */
  at: number[];
}

export interface GuiLeak {
  trigger: TriggerItem;
  /** The condition or action (indexes through the children). */
  path: number[];
  /** The line as the editor names it ("Create Units At Point"). */
  line: string;
  /** What it makes inline: calls. A special effect action is `effect` (no calls). */
  calls: GuiLeakCall[];
  effect?: { name: string; displayName: string };
  /** Whether the quick fix applies: an action (not a condition) with calls. */
  fixable: boolean;
}

const WANT_DESTROY = /bj_wantDestroyGroup\s*=\s*true/i;

/** The leaks of every enabled GUI trigger. */
export function guiLeaks(file: TriggerFile, data: TriggerData): GuiLeak[] {
  const out: GuiLeak[] = [];
  const find = (kind: number, name: string): TriggerFunction | undefined => data.functions[kind]?.get(name) ?? data.find(kind, name);
  for (const t of file.items) {
    if (!("ecas" in t) || t.type !== 8 || !t.enabled || t.isCustom || t.isComment) continue;
    const trigger: TriggerItem = t;
    const used = new Set<string>();
    let customMentionsEffect = false;
    let firstEffect: GuiLeak | null = null;
    const noteCalls = (p: Param | undefined) => {
      if (!p) return;
      if (p.call) { used.add(p.call.name); p.call.params.forEach(noteCalls); }
      noteCalls(p.index);
    };
    const calls = (p: Param, at: number[], stored: boolean, group: boolean, found: GuiLeakCall[]) => {
      if (p.type === 2 && p.call?.name) {
        const f = find(p.call.kind, p.call.name);
        if (f && p.call.hasParams && p.call.params.length === f.args.length) {
          const type = f.returns ?? "";
          if (!stored && HANDLE_REMOVERS[type] && !EXISTING.test(f.scriptName) && !EXISTING.test(f.name) && !(type === "group" && group)) {
            found.push({ name: f.scriptName, displayName: f.displayName, type, remove: HANDLE_REMOVERS[type], at });
          }
          p.call.params.forEach((q, j) => calls(q, [...at, j], false, group, found));
        }
      } else if (p.type === 1 && p.index) calls(p.index, [...at, -1], false, group, found);
    };
    const walk = (list: Eca[], prefix: number[]) => list.forEach((e, i) => {
      if (!e.enabled) return;
      const path = [...prefix, i];
      used.add(e.name);
      e.params.forEach(noteCalls);
      if (e.name === "CustomScriptCode" && /effect/i.test(e.params[0]?.value ?? "")) customMentionsEffect = true;
      // Events run once; their calls aren't looked at.
      const f = e.kind === CONDITION || e.kind === ACTION ? find(e.kind, e.name) : undefined;
      if (f && e.params.length === f.args.length) {
        const before = list[i - 1];
        const wantsGroup = !!before?.enabled && before.name === "CustomScriptCode" && WANT_DESTROY.test(before.params[0]?.value ?? "");
        const found: GuiLeakCall[] = [];
        e.params.forEach((p, j) => calls(p, [j], e.name === "SetVariable" && j === 1, wantsGroup, found));
        if (found.length) out.push({ trigger, path, line: f.displayName, calls: found, fixable: e.kind === ACTION });
        if (e.kind === ACTION && EFFECT_ACTIONS.test(f.scriptName) && !firstEffect) {
          firstEffect = { trigger, path, line: f.displayName, calls: [], effect: { name: f.scriptName, displayName: f.displayName }, fixable: false };
        }
      }
      walk(e.children, path);
    });
    walk(t.ecas, []);
    if (firstEffect && !customMentionsEffect && ![...used].some((n) => EFFECT_USES.test(n))) out.push(firstEffect);
  }
  return out;
}

/** The text a Custom Script line that removes `variable` has. */
const removeLine = (remove: string, variable: string, lua: boolean) => `${lua ? "" : "call "}${remove}(udg_${variable})`;

/** Stores the leaking calls of one line in variables before it, and removes them after it, in `file` (changed in place;
 *  hand it a copy). The line is found by trigger id and path and must still have the leaks it had when it was listed, or
 *  nothing changes and it throws. Returns the names of the variables used. */
export function fixGuiLeak(file: TriggerFile, data: TriggerData, target: { id: number; path: number[] }, lua: boolean): string[] {
  const leak = guiLeaks(file, data).find((l) => l.trigger.id === target.id && l.path.length === target.path.length && l.path.every((n, i) => n === target.path[i]));
  if (!leak || !leak.fixable || !leak.calls.length) throw new Error("The trigger changed since it was checked, or this line can't be fixed mechanically. Nothing was changed.");
  let list = leak.trigger.ecas;
  for (const n of target.path.slice(0, -1)) list = list[n].children;
  const index = target.path[target.path.length - 1];
  const line = list[index];
  const used = new Set<string>();
  const made: { variable: string; remove: string }[] = [];
  const pre: Eca[] = [];
  /** The parameter at `at` of the line, to read and to put another in its place. */
  const holder = (at: number[]): { get: () => Param; set: (p: Param) => void } => {
    let get = (): Param => line.params[at[0]], set = (p: Param) => { line.params[at[0]] = p; };
    for (const n of at.slice(1)) {
      const outer = get();
      if (n === -1) { get = () => outer.index!; set = (p) => { outer.index = p; }; }
      else { get = () => outer.call!.params[n]; set = (p) => { outer.call!.params[n] = p; }; }
    }
    return { get, set };
  };
  const variableFor = (type: string): string => {
    const base = VARIABLE_NAMES[type] ?? "TempHandle";
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}${n}`;
      if (used.has(name)) continue;
      const have = file.variables.find((v) => v.name.toLowerCase() === name.toLowerCase());
      if (have && (have.type !== type || have.isArray)) continue;
      if (!have) addVariable(file, { name, type, isArray: false, arraySize: 1, initialValue: "" });
      used.add(name);
      return name;
    }
  };
  const copyBranch = (e: Eca): Eca => (line.group === undefined ? e : { ...e, group: line.group });
  // Deepest first: a call inside another leaking call is stored before the one around it uses it.
  for (const c of [...leak.calls].sort((a, b) => b.at.length - a.at.length)) {
    const h = holder(c.at);
    const call = h.get();
    const variable = variableFor(c.type);
    pre.push(copyBranch({ kind: ACTION, name: "SetVariable", enabled: true, params: [{ type: 1, value: variable }, call], children: [] }));
    h.set({ type: 1, value: variable });
    made.push({ variable, remove: c.remove });
  }
  const post = made.map((m): Eca => copyBranch({ kind: ACTION, name: "CustomScriptCode", enabled: true, params: [{ type: 3, value: removeLine(m.remove, m.variable, lua) }], children: [] }));
  list.splice(index + 1, 0, ...post);
  list.splice(index, 0, ...pre);
  return made.map((m) => m.variable);
}
