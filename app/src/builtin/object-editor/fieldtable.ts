// The Object Editor's field table as plain functions over data: which modification a field has, what it shows,
// whether it is marked as modified, how typed text becomes a value. index.ts wires them to the DOM.

import { outside } from "../../lib/objects/limits";
import type { FieldMeta, ValueType } from "../../lib/objects/metadata";
import { stringRefused, valueRefused } from "./objectedit";
import { modLists, type Mod, type Obj } from "./objectlist";

/** Kinds whose mods carry level and data-pointer fields. */
export const OPT_INTS = new Set(["w3a", "w3d", "w3q"]);
/** Fields that override the number of levels. */
export const LEVEL_FIELD: Record<string, string> = { w3a: "alev", w3q: "glvl" };

/** The modification of a field at a level, with the list holding it. */
export function findMod(o: Obj, field: string, level: number): { mods: Mod[]; m: Mod } | null {
  for (const { mods } of modLists(o)) {
    const m = mods.find((m) => m.field === field && (m.level ?? 0) === level);
    if (m) return { mods, m };
  }
  return null;
}

/** Number of levels: the object's own level field, else its campaign's, else the base's; at least 1. */
export const levelsOf = (own: unknown, theirs: unknown, base: unknown): number => Math.max(1, Number(own ?? theirs ?? base) || 1);

/** Current value of a field as text: the modification, else the inherited one. */
export const effectiveText = (found: { m: Mod } | null, inherited: number | string | undefined): string => String(found ? found.m.value : (inherited ?? ""));

/** What a field row edits: the modification's value, else the inherited one, else an empty one of its type. */
export function rowValue(found: { m: Mod } | null, inherited: number | string | undefined, type: ValueType): number | string {
  return found ? found.m.value : (inherited ?? (type === "string" ? "" : 0));
}

/** The modification a new value makes (level and data pointer only for the kinds that have them). */
export function newMod(f: FieldMeta, level: number, v: number | string, optInts: boolean): Mod {
  const mod: Mod = { field: f.id, type: f.valueType, value: v };
  if (optInts) { mod.level = level; mod.data = f.data; }
  else if (level) mod.level = level;
  return mod;
}

/** Removes a found modification from its list. */
export function removeMod(found: { mods: Mod[]; m: Mod }): void {
  found.mods.splice(found.mods.indexOf(found.m), 1);
}

/** Whether an object sets a field past the World Editor's range (only what the map sets counts). */
export const overRange = (found: { m: Mod } | null, f: FieldMeta): boolean => !!found && outside(f.range, found.m.value);

/** The row's class: marked modified when the object sets it, and flagged when it is past a limit. */
export const rowClass = (inherited: boolean, over: boolean) => `tr${inherited ? "" : ".modified"}${over ? ".obj-over" : ""}` as "tr" | `tr.${string}`;

/** A field's label cell tooltip. */
export const fieldTooltip = (f: FieldMeta): string => `${f.category} · ${f.type}${f.slk ? ` · ${f.slk}.${f.field}` : ""}`;

/** The reset button's tooltip: the value it goes back to, if there is one. */
export const resetTitle = (inherited: number | string | undefined, ofCampaign: boolean): string =>
  inherited !== undefined ? `Reset to ${ofCampaign ? "the campaign's" : "inherited"} value: ${inherited}` : "Remove modification";

/** A raw table row's second cell. */
export const rawKind = (m: Mod): string => `${m.type}${m.level !== undefined ? ` · lvl ${m.level}` : ""}`;

/** Typed text as a value of a type; null when it isn't one (or is refused, see valueRefused). */
export function parseValue(type: ValueType, text: string, allowNegative: boolean): number | string | null {
  if (type === "string") return stringRefused(text) ? null : text;
  const n = Number(text);
  if (text.trim() === "" || Number.isNaN(n) || (type === "int" && !Number.isInteger(n))) return null;
  if (valueRefused(type, n, allowNegative)) return null;
  return n;
}

/** What a value box holds: nothing when the values of a multi-selection differ, else the value (a string through `show`). */
export const boxValue = (type: ValueType, current: number | string, mixed: boolean, show: (s: string) => string): string =>
  mixed ? "" : type === "string" ? show(String(current)) : String(current);

/** The distinct values of a multi-selection as shown ("(empty)" for none). */
export const mixedShown = (mixed: string[], resolve: (v: string) => string, show: (s: string) => string): string[] =>
  [...new Set(mixed)].map((v) => show(resolve(v)) || "(empty)");

/** The hint in a box that holds differing values: the first four, then an ellipsis. */
export const mixedPlaceholder = (shown: string[]): string => `mixed: ${shown.slice(0, 4).join(" / ")}${shown.length > 4 ? " / …" : ""}`;

/** The note beside a checkbox. */
export const boolNote = (mixed: boolean, inherited: boolean): string => (mixed ? "mixed" : inherited ? "inherited" : "");

/** A value box's class suffix. */
export const valueClass = (inherited: boolean, mixed: boolean): string => `${inherited ? ".inherited" : ""}${mixed ? ".mixed" : ""}`;

/** The fields every object shares, each once per level when it repeats: [{ f, level }] (level 0: one value). */
export function commonFields(lists: FieldMeta[][], levels: number): { f: FieldMeta; level: number }[] {
  const sets = lists.map((l) => new Set(l));
  const fields = lists[0].filter((f) => sets.every((s) => s.has(f)));
  return fields.flatMap((f) => (f.repeat > 0 ? Array.from({ length: levels }, (_, i) => ({ f, level: i + 1 })) : [{ f, level: 0 }]));
}

/** Whether a field shows under the field search (already lower-cased; empty shows all). */
export const fieldMatches = (q: string, f: { label: string; id: string }): boolean => !q || `${f.label} ${f.id}`.toLowerCase().includes(q);

/** The levels a field is listed at: each of `levels` when it repeats, else the single level 0. */
export const fieldLevels = (f: { repeat: number }, levels: number): number[] => (f.repeat > 0 ? Array.from({ length: levels }, (_, i) => i + 1) : [0]);

/** Whether a field row is hidden by the "modified only" and "outside limits" toggles. */
export const hiddenByToggles = (modifiedOnly: boolean, outsideOnly: boolean, modified: boolean, over: boolean): boolean => (modifiedOnly && !modified) || (outsideOnly && !over);

/** What the field table says when no field is listed. */
export const noFieldsText = (outsideOnly: boolean, modifiedOnly: boolean): string =>
  outsideOnly ? "No values outside the World Editor's range or the Gameplay Constants." : modifiedOnly ? "No modified fields." : "No fields match.";

/** The note beside the level count of an object. */
export const levelsNote = (n: number): string => `${n} level${n === 1 ? "" : "s"}`;

/** The class of a multi-selection row: modified when any selected object sets the field. */
export const multiRowClass = (anyModified: boolean, over: boolean) => `tr${anyModified ? ".modified" : ""}${over ? ".obj-over" : ""}` as "tr" | `tr.${string}`;

/** Whether the selected objects share one value (shown), or differ (their values listed). */
export const sharesValue = (values: string[]): boolean => new Set(values).size === 1;

/** The reset button's text when a pasted value would be refused: null when it may be set. */
export const pasteRefusal = (held: { type: string } | null, type: string): string | undefined => (held && held.type !== type ? "The copied value is of another type." : undefined);

/** What the raw table's add row makes of its inputs: the modification, or the warning to show. */
export function rawAdd(input: { field: string; type: ValueType; level: string; value: string; hasLevels: boolean; allowNegative: boolean }): { mod: Mod } | { warning: string } {
  if (input.field.length !== 4) return { warning: "Field ids are exactly four characters, e.g. unam." };
  const value = parseValue(input.type, input.value, input.allowNegative);
  if (value === null) {
    if (input.type === "string") return { warning: `The text ${stringRefused(input.value)}.` };
    const why = valueRefused(input.type, Number(input.value), input.allowNegative);
    return { warning: why ? `${input.value} ${why}.` : `"${input.value}" is not a valid ${input.type}.` };
  }
  const mod: Mod = { field: input.field, type: input.type, value };
  if (input.hasLevels) { mod.level = Number(input.level || 0); mod.data = 0; }
  return { mod };
}
