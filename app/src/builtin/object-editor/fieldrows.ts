// The Object Editor's field table rows: a field's value and what it inherits, its row with the reset button, the
// field menu (copy, paste, reset, Auto Fill Levels), the range and Gameplay Constant notes, and the raw table of
// modifications without metadata.

import { h } from "../../workbench/dom";
import { keyOf } from "../../lib/keys";
import { rangeNote } from "../../lib/objects/limits";
import { constantWarning } from "../../lib/objects/constlimits";
import type { FieldMeta, ValueType } from "../../lib/objects/metadata";
import { inheritedMod, setOverrideField } from "./campaignoverride";
import { effectiveText, fieldTooltip, findMod, LEVEL_FIELD, levelsOf, newMod, overRange as modOverRange, pasteRefusal, rawAdd, rawKind, removeMod, resetTitle, rowClass, rowValue } from "./fieldtable";
import { autoFill, autoFillText, negativeRefused, NEGATIVE_REALS_SETTING } from "./objectedit";
import { modLists, primaryMods, type Mod, type Obj } from "./objectlist";
import { valueEditor } from "./valueeditor";
import type { EditorState } from "./editorstate";

/** A field value copied by the field menu: goes into any field of the same type. */
let fieldClip: { type: string; value: number | string } | null = null;

export function levelCount(st: EditorState, o: Obj) {
  const { kd } = st;
  if (!kd) return 1;
  const lf = LEVEL_FIELD[st.kind];
  const override = lf ? findMod(o, lf, 0)?.m.value : undefined;
  const theirs = lf && override === undefined ? inheritedMod(st.campaignOf(o) as never, lf, 0)?.value : undefined;
  return levelsOf(override, theirs, kd.levels(o.base));
}

/** Current value of a field: the modification, else the inherited one. */
export function effective(st: EditorState, o: Obj, f: FieldMeta, level: number): string {
  const found = findMod(o, f.id, level);
  return effectiveText(found, st.inheritedOf(o, f, level));
}
/** Sets a field; creates a modification only if it differs from the inherited value. */
export function setValue(st: EditorState, o: Obj, f: FieldMeta, level: number, v: number | string) {
  // An override of a campaign object keeps only what differs from the campaign's (campaignoverride.ts).
  setOverrideField(o as never, st.campaignOf(o) as never, f.id, level, v, st.inheritedOf(o, f, level), () => {
    return newMod(f, level, v, st.optInts) as never;
  });
}
export function resetValue(o: Obj, f: FieldMeta, level: number) {
  const found = findMod(o, f.id, level);
  if (found) removeMod(found);
}

/** Whether an object sets a field past the World Editor's range. Only what the map sets
 *  counts: inherited values are the game's own. */
function overRange(o: Obj, f: FieldMeta, level: number) {
  return modOverRange(findMod(o, f.id, level), f);
}
/** A value past what a Gameplay Constant (or the unit's own clamp) lets the game use, when the map
 *  made it so (see constantWarning); null otherwise. */
function overConstant(st: EditorState, o: Obj, f: FieldMeta, level: number) {
  const { kd } = st;
  if (!kd || st.kind !== "w3u") return null;
  const found = findMod(o, f.id, level);
  const value = found ? found.m.value : (st.inheritedOf(o, f, level) ?? "");
  const warning = constantWarning(f.id, value, !!found, st.gameplayLimits, (id) => {
    const other = kd.fieldById.get(id);
    if (!other) return undefined;
    const m = findMod(o, id, 0);
    return { value: m ? m.m.value : (kd.defaultValue(o.base, other, 0) ?? ""), set: !!m };
  });
  return warning?.setByMap ? warning : null;
}
export const overLimit = (st: EditorState, o: Obj, f: FieldMeta, level: number) => overRange(o, f, level) || !!overConstant(st, o, f, level);
/** Puts a number field's range, and a Gameplay Constant it runs into, in its tooltip, under what the tooltip
 *  already says. */
export function withRange(st: EditorState, cell: HTMLElement, f: FieldMeta, objs: Obj[], level: number) {
  const constant = objs.map((o) => overConstant(st, o, f, level)).find((w) => w);
  const note = [rangeNote(f.range, objs.some((o) => overRange(o, f, level))), constant?.text ?? ""].filter(Boolean).join("\n");
  const target = cell.matches("input") ? cell : cell.querySelector("input");
  if (note && target) target.title = [target.title, note].filter(Boolean).join("\n");
  if (constant) cell.dataset.constantLimit = constant.text;
  return cell;
}
export const outsideToggle = (st: EditorState, label: string) => h("label", { title: "Show only values past the World Editor's range, or past what Gameplay Constants let the game use" },
  h("input", { type: "checkbox", checked: st.outsideOnly, onchange: (e: Event) => { st.outsideOnly = (e.target as HTMLInputElement).checked; st.renderDetail(); } }), ` ${label}`);

/** The World Editor's Auto Fill Levels, with its preview. */
function openAutoFill(st: EditorState, o: Obj, f: FieldMeta, levels: number) {
  const text = f.valueType === "string";
  const number = (label: string, value: string, step = "any") => {
    const input = h("input", { type: "number", step, value, oninput: preview });
    return { input, row: h("div.terrain-sel-row", {}, h("span.muted", {}, label), input) };
  };
  const fromEl = h("select", { onchange: () => { base.input.value = effective(st, o, f, Number(fromEl.value)); baseText.value = effective(st, o, f, Number(fromEl.value)); preview(); } },
    ...Array.from({ length: levels }, (_, i) => h("option", { value: String(i + 1) }, String(i + 1))));
  const base = number("Base value", effective(st, o, f, 1)), previous = number("Previous value factor", "1"), level = number("Level factor", "0"), constant = number("Constant factor", "0");
  const baseText = h("input", { value: effective(st, o, f, 1), oninput: preview }), mark = h("input", { value: "#", size: 3, maxLength: 8, oninput: preview });
  const rows = h("div.obj-autofill-rows");
  const values = () => {
    const from = Number(fromEl.value);
    if (text) return autoFillText(baseText.value, mark.value, from, levels);
    // A real the game reads as unsigned takes no level below 0 while Allow negative real values is off, as in the
    // World Editor's Auto Fill Levels (its preview shows 0.00 where the sum is negative).
    const floor = negativeRefused(f.valueType, -1, st.w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true) ? 0 : undefined;
    const raw = autoFill({ from, to: levels, base: Number(base.input.value), previous: Number(previous.input.value), level: Number(level.input.value), constant: Number(constant.input.value) }, floor);
    return raw.map((r) => ({ level: r.level, value: f.valueType === "int" ? Math.round(r.value) : Math.round(r.value * 1000) / 1000 }));
  };
  function preview() { rows.replaceChildren(...values().map((r) => h("div.terrain-sel-row", {}, h("span.muted", {}, `Level ${r.level}`), h("span", {}, String(r.value))))); }
  const close = () => { overlay.remove(); };
  const apply = () => {
    for (const r of values()) setValue(st, o, f, r.level, r.value);
    close();
    st.markDirty([o]);
    st.renderDetail();
  };
  const overlay = h("div.picker-overlay", { onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(); }, onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(); } },
    h("div.picker.obj-autofill", {},
      h("h3", {}, `Auto Fill Levels: ${f.label}`),
      h("div.terrain-sel-row", {}, h("span.muted", {}, "Start from level"), fromEl),
      ...(text
        ? [h("div.terrain-sel-row", {}, h("span.muted", {}, "Base text"), baseText), h("div.terrain-sel-row", {}, h("span.muted", {}, "Replace with level"), mark)]
        : [base.row, previous.row, level.row, constant.row]),
      h("div.terrain-sel-sub.muted", {}, "Preview"), rows,
      h("div.obj-toolbar-buttons", {}, h("button.primary-inline", { onclick: apply }, "OK"), h("button", { onclick: close }, "Cancel"))));
  st.el.append(overlay);
  preview();
  (text ? baseText : base.input).focus();
}

/** Right-click on a field, as in the World Editor. */
function fieldMenu(st: EditorState, o: Obj, f: FieldMeta, level: number, levels: number, current: number | string, e: MouseEvent) {
  const { w3 } = st;
  e.preventDefault();
  const held = fieldClip, fits = !!held && held.type === f.valueType;
  w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, [
    { label: "Copy value", run: () => { fieldClip = { type: f.valueType, value: current }; } },
    { label: "Paste value", disabled: !fits, hint: pasteRefusal(held, f.valueType), run: () => {
      const value = (held as { value: number | string }).value;
      // A negative real is refused here as when typed (the editor has no field paste; its Paste Ability copies whole objects).
      const why = typeof value === "number" ? negativeRefused(f.valueType, value, w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true) : null;
      if (why) { void w3.window.showWarning(`${value} ${why}.`); return; }
      setValue(st, o, f, level, value); st.markDirty([o]); st.renderDetail();
    } },
    { label: "Reset to default", disabled: !findMod(o, f.id, level), run: () => { resetValue(o, f, level); st.markDirty([o]); st.renderDetail(); } },
    ...(levels > 1 ? ["-" as const, { label: "Auto Fill Levels…", run: () => openAutoFill(st, o, f, levels) }] : []),
  ]);
}

export function fieldRow(st: EditorState, o: Obj, f: FieldMeta, level: number, levels: number) {
  const found = findMod(o, f.id, level);
  const def = st.inheritedOf(o, f, level);
  const inherited = !found;
  const current = rowValue(found, def, f.valueType);
  const commit = (v: number | string) => {
    setValue(st, o, f, level, v);
    st.markDirty([o]);
    st.renderDetail();
  };
  const over = overLimit(st, o, f, level);
  return h(rowClass(inherited, !!over), { "data-field": f.id, "data-level": String(level), oncontextmenu: (e: MouseEvent) => fieldMenu(st, o, f, level, levels, current, e) },
    h("td", { title: fieldTooltip(f) },
      h("span.obj-field-label", {}, f.label),
      h("code", {}, f.id)),
    h("td.muted", {}, levels > 1 ? String(level) : ""),
    h("td", {}, withRange(st, valueEditor(st, f.valueType, f.type, current, inherited, commit, undefined, undefined, f.id), f, [o], level)),
    h("td", {}, found
      ? h("button.icon-button", {
          title: resetTitle(def, !!st.campaignOf(o)),
          onclick: () => { removeMod(found); st.markDirty([o]); st.renderDetail(); },
        }, "↺")
      : null),
  );
}

/** Raw table for mods without metadata (or when game data is unavailable). */
export function rawTable(st: EditorState, o: Obj, mods: Mod[], title: string) {
  const { w3 } = st;
  if (!mods.length && st.kd) return null;
  const hasLevels = mods.some((m) => m.level !== undefined) || st.optInts;
  const newField = h("input", { placeholder: "field", maxLength: 4, size: 6 });
  const newType = h("select", {}, ...["string", "int", "real", "unreal"].map((t) => h("option", { value: t }, t)));
  const newLevel = h("input", { placeholder: "lvl", size: 3, value: "0" });
  const newValue = h("input", { placeholder: "value" });
  const add = () => {
    const made = rawAdd({ field: newField.value, type: newType.value as ValueType, level: newLevel.value, value: newValue.value, hasLevels, allowNegative: w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true });
    if ("warning" in made) return w3.window.showWarning(made.warning);
    primaryMods(o).push(made.mod);
    st.markDirty([o]);
    st.renderDetail();
  };
  return h("section.obj-section", {},
    h("h3", {}, title),
    h("table.obj-table.obj-raw-table", {},
      h("tbody", {},
        ...mods.map((m) =>
          h("tr.modified", {},
            h("td", {}, h("code", {}, m.field)),
            h("td.muted", {}, rawKind(m)),
            h("td", {}, valueEditor(st, m.type, m.type, m.value, false, (v) => { m.value = v; st.markDirty([o]); }, undefined, undefined, m.field)),
            h("td", {}, h("button.icon-button", { title: "Remove modification", onclick: () => {
              for (const l of modLists(o)) { const i = l.mods.indexOf(m); if (i >= 0) l.mods.splice(i, 1); }
              st.markDirty([o]); st.renderDetail();
            } }, "×")),
          ),
        ),
        h("tr.obj-add", {},
          h("td", {}, newField), h("td", {}, newType, hasLevels ? newLevel : null),
          h("td", {}, newValue), h("td", {}, h("button", { onclick: add }, "Add")),
        ),
      ),
    ),
  );
}
