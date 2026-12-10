// Trigger templates: ready-made triggers the trigger editor inserts (command "Triggers: Insert Template…"). A template
// has a GUI form (events, conditions and actions built from the game's TriggerData, with the variables it needs) and/or
// a script form (the text of a custom script trigger, JASS and/or Lua). This file is the part that doesn't touch the
// editor: it checks what a template hands over (extensions write them) and turns it into items for a trigger file.
// The editor puts the plan in as one edit, so it is one undo step and saves like any other trigger.

import { ident } from "../script/jass";
import { createVariables } from "./pastevars";
import type { TriggerData } from "./triggerdata";
import { allocItemId, type Eca, type TriggerFile, type TriggerItem, type Variable } from "./wtg";

/** A variable a template needs: made in the map when it isn't there (same name and type: the map's own is used). */
export interface TemplateVariable { name: string; type: string; isArray?: boolean; arraySize?: number; initialValue?: string }

/** One trigger of a GUI template: its events, conditions and actions as `.gui.json` has them (kind 0, 1, 2; a
 *  parameter is a preset or number {type 0}, variable {1}, call {2, with `call`} or text {3, not quoted}). */
export interface TemplateGuiTrigger { name: string; description?: string; initiallyOff?: boolean; runOnInit?: boolean; ecas: Eca[] }

export interface TemplateGui { variables?: TemplateVariable[]; triggers: TemplateGuiTrigger[] }

/** A script text; a function gets the name the trigger ends up with (`ident`: as `InitTrig_<ident>` spells it). */
export type TemplateText = string | ((names: { name: string; ident: string }) => string);

/** The script form: one custom script trigger, in JASS (JASS maps) and/or Lua (Lua maps). */
export interface TemplateScript { name: string; description?: string; variables?: TemplateVariable[]; jass?: TemplateText; lua?: TemplateText }

export interface TriggerTemplate {
  /** Unique ("me.templates.spawner"). */
  id: string;
  /** Shown in the quick pick. */
  title: string;
  description?: string;
  /** The GUI form. Built when it's inserted, with the game's TriggerData; throws (with a message for the user) when the
   *  game data lacks something it needs. */
  gui?: (data: TriggerData) => TemplateGui;
  script?: TemplateScript;
}

export type TemplateForm = "gui" | "script";

/** The forms a template can be inserted in, in a map written in `language`. */
export function templateForms(t: TriggerTemplate, language: "jass" | "lua"): TemplateForm[] {
  return [...(t.gui ? ["gui" as const] : []), ...(t.script?.[language] !== undefined ? ["script" as const] : [])];
}

export interface TemplatePlan {
  /** Variables to create (the map lacks them). */
  variables: Variable[];
  /** In order, with their custom text (null: GUI). `id` and `parent` are the editor's to set. */
  triggers: { item: TriggerItem; text: string | null }[];
}

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

function checkEca(e: unknown, where: string, depth = 0): void {
  const x = e as Partial<Eca> | null;
  if (!x || typeof x !== "object" || !Number.isInteger(x.kind) || typeof x.name !== "string" || !x.name || typeof x.enabled !== "boolean" || !Array.isArray(x.params) || !Array.isArray(x.children) || depth > 32) {
    throw new Error(`${where}: a line isn't a trigger line (kind, name, enabled, params, children).`);
  }
  const param = (p: unknown, d: number) => {
    const q = p as { type?: unknown; value?: unknown; call?: { name?: unknown; params?: unknown }; index?: unknown } | null;
    if (!q || typeof q !== "object" || !Number.isInteger(q.type) || typeof q.value !== "string" || d > 32) throw new Error(`${where}: ${x.name} has a parameter that isn't one (type, value).`);
    if (q.call) { if (typeof q.call.name !== "string" || !Array.isArray(q.call.params)) throw new Error(`${where}: ${x.name} has a call without a name or parameters.`); q.call.params.forEach((c) => param(c, d + 1)); }
    if (q.index) param(q.index, d + 1);
  };
  x.params.forEach((p) => param(p, 0));
  x.children.forEach((c) => checkEca(c, where, depth + 1));
}

/** A name nothing in the file has: `base`, else `base 2`, `base 3`… (compared without case). */
function freeName(taken: Set<string>, base: string): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name.toLowerCase())) { taken.add(name.toLowerCase()); return name; }
  }
}

function checkName(name: unknown, what: string): string {
  if (typeof name !== "string" || !name.trim() || /[\0\r\n]/.test(name)) throw new Error(`The template's ${what} needs a name.`);
  return name.trim();
}

/** What inserting `t` in `form` into `file` adds, or an error with the reason, changing nothing. A variable the map has
 *  with another type is refused (its triggers would change meaning); one with the same type is used as it is. */
export function planTemplate(file: Pick<TriggerFile, "variables" | "items">, t: TriggerTemplate, form: TemplateForm, opts: { language: "jass" | "lua"; data: TriggerData }): TemplatePlan {
  let wanted: TemplateVariable[] = [];
  const made: { name: string; description: string; ecas: Eca[]; text: string | null; run: boolean; off: boolean; script: boolean }[] = [];
  const taken = new Set(file.items.map((i) => i.name.toLowerCase()));
  if (form === "gui") {
    if (!t.gui) throw new Error(`"${t.title}" has no GUI form.`);
    const g = t.gui(opts.data);
    if (!g || !Array.isArray(g.triggers) || !g.triggers.length) throw new Error(`"${t.title}" made no trigger.`);
    wanted = g.variables ?? [];
    for (const [i, x] of g.triggers.entries()) {
      const name = checkName(x?.name, `trigger ${i + 1}`);
      if (!Array.isArray(x.ecas)) throw new Error(`${name}: no lines.`);
      x.ecas.forEach((e) => checkEca(e, name));
      made.push({ name, description: x.description ?? "", ecas: structuredClone(x.ecas), text: null, run: !!x.runOnInit, off: !!x.initiallyOff, script: false });
    }
  } else {
    const s = t.script;
    const src = s?.[opts.language];
    if (!s || src === undefined) throw new Error(`"${t.title}" has no ${opts.language === "lua" ? "Lua" : "JASS"} script form.`);
    wanted = s.variables ?? [];
    const name = freeName(taken, checkName(s.name, "script"));
    const text = typeof src === "function" ? src({ name, ident: ident(name) }) : src;
    if (typeof text !== "string" || text.includes("\0")) throw new Error(`"${t.title}": the script isn't text.`);
    made.push({ name, description: s.description ?? "", ecas: [], text, run: false, off: false, script: true });
  }
  if (form === "gui") for (const m of made) m.name = freeName(taken, m.name);
  const variables: Variable[] = [];
  for (const v of wanted) {
    if (typeof v?.name !== "string" || !NAME.test(v.name)) throw new Error(`"${t.title}": "${String(v?.name)}" isn't a variable name.`);
    const type = opts.data.types.get(v.type);
    if (!type?.global) throw new Error(`"${t.title}": variable ${v.name} has type "${v.type}", which this game's data doesn't know as a variable type.`);
    const have = file.variables.find((x) => x.name.toLowerCase() === v.name.toLowerCase());
    if (have) {
      if (have.type !== v.type || have.isArray !== !!v.isArray) throw new Error(`This map already has a variable ${have.name} (${have.type}${have.isArray ? " array" : ""}); "${t.title}" needs ${v.name} as ${v.type}${v.isArray ? " array" : ""}. Nothing was inserted.`);
      continue;
    }
    if (variables.some((x) => x.name.toLowerCase() === v.name.toLowerCase())) continue;
    const initialValue = v.initialValue ?? "";
    variables.push({ name: v.name, type: v.type, unknown: 1, isArray: !!v.isArray, arraySize: v.isArray ? v.arraySize ?? 1 : 1, initialized: initialValue !== "", initialValue, id: 0, parent: -1 });
  }
  const triggers = made.map((m) => ({
    text: m.text,
    item: { type: 8, name: m.name, description: m.description, isComment: 0, id: 0, enabled: true, isCustom: m.script, initiallyOff: m.off, runOnInit: m.run, parent: 0, ecas: m.ecas } as TriggerItem,
  }));
  return { variables, triggers };
}

/** Puts a plan into `file`: the variables it lacks, then the triggers where `at` says (asked after the variables are in,
 *  as a Reforged file lists them as items too), their ids from the file and their custom texts into `texts`. Returns the
 *  new triggers. Throws before changing anything when a Reforged file has no category for the variables. */
export function insertPlan(file: TriggerFile, texts: Map<TriggerItem, string | null>, plan: TemplatePlan, at: () => { parent: number; index: number }): TriggerItem[] {
  if (plan.variables.length && file.reforged && !file.items.some((i) => i.type === 4 || i.type === 1)) throw new Error("This map has no trigger category to put the variables in.");
  createVariables(file, plan.variables, plan.variables.map((v) => v.name));
  const { parent, index } = at();
  return plan.triggers.map(({ item, text }, k) => {
    // In the file before the next id is asked for (ids of other formats count the items there).
    const t: TriggerItem = { ...item, id: allocItemId(file, item.type), parent };
    file.items.splice(index + k, 0, t);
    texts.set(t, text);
    return t;
  });
}

/** The templates registered so far (what the Trigger Editor's service keeps): ids are unique. */
export class TemplateRegistry {
  private list: TriggerTemplate[] = [];
  register(template: TriggerTemplate): { dispose(): void } {
    if (!template || typeof template.id !== "string" || !template.id || typeof template.title !== "string" || !template.title) throw new Error("A trigger template needs an id and a title.");
    if (!template.gui && !template.script) throw new Error(`The trigger template ${template.id} has neither a GUI nor a script form.`);
    if (this.list.some((t) => t.id === template.id)) throw new Error(`There's already a trigger template ${template.id}.`);
    this.list.push(template);
    return { dispose: () => { this.list = this.list.filter((t) => t !== template); } };
  }
  all(): TriggerTemplate[] { return [...this.list]; }
  get(id: string): TriggerTemplate | undefined { return this.list.find((t) => t.id === id); }
}
