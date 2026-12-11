// Rename across the map: Change Object Id (a custom object's rawcode) and Rename Variable (a trigger variable), with
// every reference following. Pure: what is allowed (objectIdProblem, variableNameProblem) and the rename of the sources
// in place (renameInSources): the subject's own definition here, its references kind by kind through lib/usages.ts
// REF_KINDS, the same list the search uses. Reading and writing the files is builtin/object-manager/rename.ts.

import { modsOf, type RefMod } from "./objects/refs";
import { parseRandomId } from "./objects/randomids";
import type { TriggerFile } from "./triggers/wtg";
import { findUsages, rewriteUsages, type RenameSubject, type Usage, type UsageSources } from "./usages";

/** A variable's name as the trigger editor takes it: a letter first, letters, digits and _ after, not _ at the end. */
export const validVariableName = (s: string): boolean => /^[A-Za-z][A-Za-z0-9_]*$/.test(s) && !s.endsWith("_");

/** Who has an id already: a custom object of the map (its kind's label and name), a game object, or none. */
export type IdOwner = { by: "custom"; label: string; name: string } | { by: "game"; name: string } | null;

/** Why `to` can't be the new id of the custom object `from` (its kind `ext`, based on `base`), or null when it can.
 *  `owner` says who has an id already (the map's custom objects of every kind, the game's objects, a campaign's). */
export function objectIdProblem(o: { from: string; to: string; ext: string; base: string }, owner: (id: string) => IdOwner): string | null {
  const { from, to } = o;
  if (to === from) return `${from} is its id already.`;
  if (!/^[A-Za-z0-9]{4}$/.test(to)) return `"${to}" isn't an object id: it takes four letters (A-Z, a-z) or digits.`;
  // The game tells a hero by its id's first letter: a capital one is a hero, anything else isn't.
  if (o.ext === "w3u") {
    const hero = /^[A-Z]/.test(o.base), capital = /^[A-Z]/.test(to);
    if (hero && !capital) return `${o.base} is a hero, and a hero's id starts with a capital letter (A-Z): the game tells heroes by it.`;
    if (!hero && capital) return `Only a hero's id starts with a capital letter (the game tells heroes by it), and ${o.base} isn't one: start it with a small letter or a digit.`;
  }
  if (parseRandomId(to)) return `${to} stands for a random object in random groups and item tables, so no object can have it.`;
  const has = owner(to);
  if (has?.by === "custom") return `${to} is taken: the map's ${has.label.toLowerCase()} ${has.name} has it.`;
  if (has?.by === "game") return `${to} is taken: it's the id of the game's ${has.name}.`;
  return null;
}

/** Why `to` can't be the new name of variable `from` (`names`: the map's variables), or null when it can. Names that
 *  differ only in case are taken too: the World Editor keeps them apart nowhere. */
export function variableNameProblem(from: string, to: string, names: readonly string[]): string | null {
  if (to === from) return `${from} is its name already.`;
  if (!validVariableName(to)) return `"${to}" isn't a variable name: names start with a letter and use letters, digits and _ (not at the end).`;
  const clash = names.find((n) => n !== from && n.toLowerCase() === to.toLowerCase());
  if (clash !== undefined) return `There already is a variable ${clash}.`;
  return null;
}

type Mod = RefMod & { end?: unknown };
type Obj = { id?: unknown; base?: unknown; end?: unknown; mods?: Mod[]; sets?: { mods: Mod[] }[] };

/** Gives the custom object `from` the id `to` in every file of the kinds (the main file and its Skin half): its id, and
 *  the end tokens older files repeat it in. How many entries changed. */
export function renameObjectDefinition(kinds: UsageSources["kinds"], from: string, to: string): number {
  let n = 0;
  for (const k of kinds) {
    for (const o of k.objects as Obj[]) {
      if (o.id !== from) continue;
      o.id = to;
      if (o.end === from) o.end = to;
      for (const m of modsOf(o)) if (m.end === from) m.end = to;
      n++;
    }
  }
  return n;
}

/** Gives the variable `from` the name `to`: the variable, and its node in a Reforged trigger tree. False when there is
 *  no such variable. */
export function renameVariableDefinition(file: TriggerFile, from: string, to: string): boolean {
  const v = file.variables.find((x) => x.name === from);
  if (!v) return false;
  v.name = to;
  for (const it of file.items) if (it.type === 64 && it.id === v.id && it.name === from) it.name = to;
  return true;
}

/** What a rename did to the sources: the references it found (and rewrote), and what it left as text. */
export interface RenameResult { usages: Usage[]; left: Usage[] }

/**
 * Renames the subject in the sources, in place: its definition (the object in its kind's files, the variable in the
 * trigger file), then every reference kind by kind (REF_KINDS). Throws, changing nothing, when the definition isn't
 * there. The object's own fields that name it follow too (they are found as another object's once it has the new id).
 */
export function renameInSources(subject: RenameSubject, to: string, s: UsageSources): RenameResult {
  const usages = findUsages(subject, s);
  if (subject.kind === "object") {
    if (!s.kinds.some((k) => k.objects.some((o) => o.id === subject.id))) throw new Error(`${subject.id} isn't a custom object of this map.`);
    renameObjectDefinition(s.kinds, subject.id, to);
  } else {
    if (!s.triggers?.variables.some((v) => v.name === subject.name)) throw new Error(`This map has no variable ${subject.name}.`);
    renameVariableDefinition(s.triggers, subject.name, to);
  }
  return { usages, left: rewriteUsages(subject, to, s) };
}
