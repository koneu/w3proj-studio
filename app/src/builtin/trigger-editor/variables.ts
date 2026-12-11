// The variables table of the trigger editor (the World Editor's Variable
// Editor): name, type, array size and initial value of the map's global
// variables (udg_…). Renaming updates the GUI triggers that use a variable;
// deleting one resets those parameters; a used variable keeps its type.

import { escapeRegExp } from "../../lib/regexp";
import type { W3Api } from "../../extensions/api";
import type { TriggerEditorHandle } from "../../extensions/services";
import { filterTriggerTyping, typedInitialValue, typedTriggerNumber } from "../../lib/triggers/literals";
import type { TriggerData } from "../../lib/triggers/triggerdata";
import type { Item, Param, TriggerFile, Variable } from "../../lib/triggers/wtg";
import { h } from "../../workbench/dom";
import { askIfUsed, type DeleteVerdict } from "../../lib/usageguard";

const VARIABLE = 1;
/** Base types whose initial value is typed in. */
const TYPED = ["integer", "real", "string", "StringExt", "boolean"];

export interface VariableHost {
  handle: TriggerEditorHandle;
  /** A new id for a tree item of `type` (Reforged numbering). */
  allocId(type: number): number;
  /** The category a new item goes into (Reforged files list variables in categories). */
  category(): { parent: number; index: number };
  select(variable: Variable): void;
  /** Custom script text that can name variables (map header, custom-text triggers). */
  scripts(): { get(): string | null; set(text: string): void }[];
}

/** A name field (a trigger's, a category's, a variable's). Committing it renames, which can ask a question (the name in
 *  custom script), so the editor's flush leaves it out; instead a save commits it first (TriggerView.commitName) and
 *  the tab counts as unsaved while the focused field holds text that isn't the name yet. */
export interface NameField {
  /** The name it shows when nothing is typed. */
  name(): string;
  /** Renames to what is typed, or puts the name back (nothing or the same typed, the rename refused). One at a time:
   *  a call while one runs (the field's `change` as a save's question takes the focus) gets that one. */
  commit(): Promise<void>;
}
export const nameFields = new WeakMap<HTMLInputElement, NameField>();

/** Makes `input` a name field: `rename` on its `change`, and for a save (see NameField). */
export function nameField(input: HTMLInputElement, name: () => string, rename: (to: string) => Promise<boolean>): HTMLInputElement {
  let running: Promise<void> | null = null;
  const run = async () => {
    const to = input.value.trim();
    if (!to || to === name() || !(await rename(to))) { if (input.isConnected) input.value = name(); }
  };
  const commit = () => (running ??= run().finally(() => { running = null; }));
  input.addEventListener("change", () => void commit());
  nameFields.set(input, { name, commit });
  return input;
}

/** udg_<name> as a whole identifier. */
const scriptRef = (name: string) => new RegExp(`(?<![A-Za-z0-9_])udg_${escapeRegExp(name)}(?![A-Za-z0-9_])`, "g");

/** "Custom Script" actions in GUI triggers (their one parameter is script text). */
function customScriptParams(file: TriggerFile): Param[] {
  const out: Param[] = [];
  type E = { name: string; params: Param[]; children: E[] };
  const visit = (e: E) => { if (e.name === "CustomScriptCode" && e.params[0]) out.push(e.params[0]); e.children.forEach(visit); };
  for (const it of file.items) if ("ecas" in it) (it.ecas as E[]).forEach(visit);
  return out;
}

/** How often udg_<name> appears in custom script (texts, header, Custom Script actions). */
export function scriptUses(host: VariableHost, name: string): number {
  const re = scriptRef(name);
  const count = (t: string | null) => (t ? t.match(re)?.length ?? 0 : 0);
  return host.scripts().reduce((n, s) => n + count(s.get()), 0)
    + customScriptParams(host.handle.file).reduce((n, p) => n + count(p.value), 0);
}

/** Renames udg_<from> to udg_<to> in custom script. Run inside an edit. */
export function renameInScripts(host: VariableHost, from: string, to: string): void {
  for (const s of host.scripts()) {
    const t = s.get();
    if (t && scriptRef(from).test(t)) s.set(t.replace(scriptRef(from), () => `udg_${to}`));
  }
  for (const p of customScriptParams(host.handle.file)) p.value = p.value.replace(scriptRef(from), () => `udg_${to}`);
}

/** Every parameter that names a variable (array indexes and nested calls included). */
export function variableParams(file: TriggerFile, name?: string): Param[] {
  const out: Param[] = [];
  const visitP = (p: Param) => {
    if (p.type === VARIABLE && (name === undefined || p.value === name)) out.push(p);
    p.call?.params.forEach(visitP);
    if (p.index) visitP(p.index);
  };
  type E = { params: Param[]; children: E[] };
  const visitE = (e: E) => { e.params.forEach(visitP); e.children.forEach(visitE); };
  for (const it of file.items) if ("ecas" in it) (it.ecas as E[]).forEach(visitE);
  return out;
}

export const validName = (s: string) => /^[A-Za-z][A-Za-z0-9_]*$/.test(s) && !s.endsWith("_");

function treeItem(file: TriggerFile, v: Variable): Extract<Item, { type: 64 }> | undefined {
  return file.items.find((i): i is Extract<Item, { type: 64 }> => i.type === 64 && i.id === v.id);
}

export function newVariable(host: VariableHost): void {
  const ed = host.handle;
  ed.edit("New variable", () => {
    const file = ed.file;
    const taken = new Set(file.variables.map((v) => v.name));
    let name = "NewVariable";
    for (let n = 2; taken.has(name); n++) name = `NewVariable${n}`;
    const v: Variable = { name, type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: file.variables.length, parent: -1 };
    if (file.reforged) {
      const { parent, index } = host.category();
      v.id = host.allocId(64);
      v.parent = parent;
      file.items.splice(index, 0, { type: 64, id: v.id, name, parent });
    }
    file.variables.push(v);
    host.select(v);
  });
}

/** Deletes `v`, after asking when triggers use it (their parameters become unset). */
export async function deleteVariable(w3: W3Api, host: VariableHost, v: Variable, opts: { cut?: boolean; asked?: DeleteVerdict } = {}): Promise<void> {
  const ed = host.handle;
  // Used in script text or a custom text too: the question names every place (Usages), and replaces the plain one.
  const where = opts.cut ? "unused" : opts.asked ?? await askIfUsed(w3, [{ kind: "variable", name: v.name }]);
  if (where === "no") return;
  const uses = where === "yes" ? 0 : variableParams(ed.file, v.name).length;
  // Cut keeps the uses: they refer to the variable again once it's pasted (under its name).
  if (uses) {
    const c = opts.cut
      ? await w3.window.showWarning(`${v.name} is used ${uses} time${uses === 1 ? "" : "s"} in triggers. Those uses stay and work again when you paste it; until then the map script can't be compiled.`, "Cut", "Cancel")
      : await w3.window.askDelete(`${v.name} is used ${uses} time${uses === 1 ? "" : "s"} in triggers. Delete it and clear those parameters?`, "Delete");
    if (c !== true && c !== "Cut") return;
  }
  ed.edit(`${opts.cut ? "Cut" : "Delete"} ${v.name}`, () => {
    const file = ed.file;
    if (!opts.cut) for (const p of variableParams(file, v.name)) { p.type = -1; p.value = ""; delete p.call; delete p.index; }
    file.variables = file.variables.filter((x) => x.id !== v.id || x.name !== v.name);
    if (file.reforged) {
      file.items = file.items.filter((i) => !(i.type === 64 && i.id === v.id));
      file.counts[6]?.deleted.push(v.id);
    } else file.variables.forEach((x, i) => { x.id = i; });
  });
}

/** The table of `vars`, editable when the trigger file is. */
export function variablesTable(w3: W3Api, host: VariableHost, vars: Variable[]): HTMLElement {
  const ed = host.handle, data = ed.data, editable = ed.editable;
  const addButton = editable ? h("button", { onclick: () => newVariable(host) }, "New variable") : null;
  if (!vars.length) return h("div", {}, h("p.muted", {}, "No variables."), addButton);
  const rows = vars.map((v) => (editable ? editRow(w3, host, data, v) : viewRow(ed, data, v)));
  return h("div", {},
    h("table.trig-vars-table", {},
      h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Type"), h("th", {}, "Array"), h("th", {}, "Initial value"), editable ? h("th") : null)),
      h("tbody", {}, ...rows)),
    addButton ? h("div.trig-vars-actions", {}, addButton) : null);
}

function viewRow(ed: TriggerEditorHandle, data: TriggerData, v: Variable): HTMLElement {
  return h("tr", {},
    h("td", {}, h("code", { title: `udg_${v.name} in the script` }, v.name)),
    h("td", {}, data.types.get(v.type)?.name ?? v.type),
    h("td", {}, v.isArray ? `[${v.arraySize}]` : ""),
    h("td", {}, v.initialized
      ? data.presets.get(v.initialValue)?.name ?? ed.display.string?.(v.initialValue) ?? v.initialValue
      : h("span.muted", {}, "default")));
}

/** Renames a variable as one undo step: the GUI parameters using it follow, custom script after a question.
 *  False if not renamed (the same name, a bad or taken one, the question dismissed). */
export async function renameVariable(w3: W3Api, host: VariableHost, v: Variable, n: string): Promise<boolean> {
  const ed = host.handle;
  if (n === v.name) return false;
  const clash = ed.file.variables.some((x) => x !== v && x.name === n);
  if (!validName(n) || clash) {
    w3.window.showError(clash ? `There already is a variable ${n}.` : "Names start with a letter and use letters, digits and _ (not at the end).");
    return false;
  }
  // Custom script isn't updated by the World Editor; here it's offered.
  let scripts = false;
  const inScript = scriptUses(host, v.name);
  if (inScript) {
    const c = await w3.window.showWarning(`udg_${v.name} appears ${inScript} time${inScript === 1 ? "" : "s"} in custom script. Rename it there too?`,
      "Rename in script too", "Only GUI triggers");
    if (c === undefined) return false;
    scripts = c === "Rename in script too";
  }
  // While the question was open the variable may have gone or been renamed (undo, another edit).
  const target = ed.file.variables.find((x) => x.id === v.id && x.name === v.name);
  if (!target) return false;
  ed.edit(`Rename ${v.name}`, () => {
    if (scripts) renameInScripts(host, target.name, n);
    for (const p of variableParams(ed.file, target.name)) p.value = n;
    const it = treeItem(ed.file, target);
    if (it) it.name = n;
    target.name = n;
  });
  return true;
}

function editRow(w3: W3Api, host: VariableHost, data: TriggerData, v: Variable): HTMLElement {
  const ed = host.handle;
  const used = () => variableParams(ed.file, v.name).length;

  const name = nameField(h("input.trig-var-name", { type: "text", value: v.name, title: `udg_${v.name} in the script` }),
    () => v.name, (to) => renameVariable(w3, host, v, to));

  const globalTypes = [...data.types].filter(([, t]) => t.global);
  if (!data.types.get(v.type)?.global) globalTypes.unshift([v.type, { name: v.type, global: true }]);
  const type = h("select", { onchange: () => {
    if (used()) {
      w3.window.showError(`${v.name} is used in triggers; its type can't change.`);
      type.value = v.type;
      return;
    }
    ed.edit(`Change type of ${v.name}`, () => {
      const target = current();
      target.type = type.value;
      target.initialized = false;
      target.initialValue = "";
    });
  } }, ...globalTypes.map(([k, t]) => h("option", { value: k, selected: k === v.type }, t.name)));

  const current = () => ed.file.variables.find((x) => x.id === v.id && x.name === v.name)!;
  const isArray = h("input", { type: "checkbox", checked: v.isArray, title: "Array", onchange: () => {
    if (used()) {
      w3.window.showError(`${v.name} is used in triggers; it can't become ${v.isArray ? "a single value" : "an array"}.`);
      isArray.checked = v.isArray;
      return;
    }
    ed.edit(`Change ${v.name}`, () => { current().isArray = isArray.checked; if (!isArray.checked) current().arraySize = 1; });
  } });
  const size = h("input.trig-var-size", { type: "number", min: 1, max: 32768, value: v.arraySize, disabled: !v.isArray, title: "Array size", onchange: () => {
    const n = Math.round(Number(size.value));
    if (!(n >= 1 && n <= 32768)) { size.value = String(v.arraySize); return; }
    ed.edit(`Change ${v.name}`, () => { current().arraySize = n; });
  } });

  const del = h("button.trig-var-del", { title: "Delete variable", onclick: () => void deleteVariable(w3, host, v) }, "✕");
  return h("tr", {},
    h("td", {}, name), h("td", {}, type), h("td", {}, h("label.trig-var-array", {}, isArray, size)),
    h("td", {}, initialValue(w3, host, data, v, current)), h("td", {}, del));
}

/** Presets of the type to pick from, a typed value for numbers, text and object codes, else nothing. */
function initialValue(w3: W3Api, host: VariableHost, data: TriggerData, v: Variable, current: () => Variable): HTMLElement {
  const ed = host.handle;
  const set = (value: string | null) => ed.edit(`Initial value of ${v.name}`, () => {
    const t = current();
    t.initialized = value !== null;
    t.initialValue = value ?? "";
  });
  const base = data.types.get(v.type)?.base ?? v.type;
  const presets = [...data.presets].filter(([, p]) => p.type === v.type);
  if (presets.length || base === "boolean") {
    const options: [string, string][] = presets.length ? presets.map(([k, p]) => [k, p.name]) : [["true", "True"], ["false", "False"]];
    if (v.initialized && !options.some(([k]) => k === v.initialValue)) options.push([v.initialValue, v.initialValue]);
    const sel = h("select", { onchange: () => set(sel.value === "" ? null : sel.value) },
      h("option", { value: "", selected: !v.initialized }, "default"),
      ...options.map(([k, n]) => h("option", { value: k, selected: v.initialized && k === v.initialValue }, n)));
    return sel;
  }
  const typed = TYPED.includes(base) || /code$/.test(v.type);
  if (!typed) return h("span.muted", {}, "default");
  // A value the variable can't hold (literals.ts) is refused with a word, and the box shows the value kept.
  const input = h("input.trig-var-value", { type: "text", value: v.initialized ? v.initialValue : "", placeholder: "default",
    oninput: () => { const f = filterTriggerTyping(/code$/.test(v.type) ? "" : base, input.value); if (f !== input.value) input.value = f; },
    onchange: () => {
    // Integer and Real boxes take the World Editor's limits (±1e9, float32, wrap); the rest as before.
    const r = (base === "integer" || base === "real") && !/code$/.test(v.type) ? typedTriggerNumber(base, input.value) : typedInitialValue(base, v.type, input.value);
    if ("refused" in r) {
      void w3.window.showError(`Initial value of ${v.name}: ${r.refused}`);
      input.value = v.initialized ? v.initialValue : "";
      return;
    }
    set(r.value);
  } });
  return input;
}
