// Changing object data for the MCP tools, the way the Object Editor changes it.

import type { FieldMeta } from "../../lib/objects/metadata";
import type { CopyObject, Plan } from "../../lib/objects/copydeps";
import { encodesZero } from "../../lib/formats/lossless";

export interface EditMod { field: string; type: string; level?: number; data?: number; value: number | string; end?: string }
export interface EditObject { base: string; id?: string; end?: string; sets?: { flag: number; mods: EditMod[] }[]; mods?: EditMod[] }
export interface EditFile { format: string; version: number; original: EditObject[]; custom: EditObject[] }

/** These kinds store a level and a data number with every value. */
const OPT_INTS = new Set(["w3a", "w3d", "w3q"]);

const lists = (o: EditObject): EditMod[][] => (o.sets ? o.sets.map((s) => s.mods) : [(o.mods ??= [])]);

/** The setting "Allow negative real values" (the World Editor's preference): unreal fields take values below 0. */
export const NEGATIVE_REALS_SETTING = "objectEditor.allowNegativeReals";

/** Whether a typed `text` is a negative number for an unreal field while negative reals are off: the World Editor's
 *  Modify Selected Field makes it 0 (Cast Range 350, typed -7, shows 0.000, as does a typed -2 over 0). */
export function clampsToZero(valueType: string, text: string, allowNegative: boolean): boolean {
  return valueType === "unreal" && text.trim() !== "" && Number(text) < 0 && !allowNegative;
}

/** Why `n` can't be a value of a field of `valueType`, or null if it can: an unreal below 0 unless negative
 *  reals are allowed (the World Editor's preference). */
export function negativeRefused(valueType: string, n: number, allowNegative: boolean): string | null {
  return valueType === "unreal" && n < 0 && !allowNegative ? "can't be negative (the setting Allow negative real values lets it)" : null;
}

/** Why `n` doesn't fit a field of `valueType` as the file stores it, or null if it does: an int is a 32-bit whole
 *  number, a real or unreal a 32-bit float (a number past its range would be stored as infinity). Refused, never
 *  wrapped or overflowed. */
export function rangeRefused(valueType: string, n: number): string | null {
  if (valueType === "int" && (n < -2147483648 || n > 2147483647)) return "is past the range of a whole number (-2147483648 to 2147483647)";
  if ((valueType === "real" || valueType === "unreal") && !Number.isFinite(Math.fround(n))) return "is past the range of a real number (about -3.4e38 to 3.4e38)";
  return null;
}

/** Why a text can't be a string value: object data ends its strings with byte 0, so one inside (U+0000, or U+10FF00
 *  which stands for it) would cut the file short; the pack refuses it too (crates/w3proj objdata.rs). Null if it can. */
export function stringRefused(text: string): string | null {
  return encodesZero(text) ? "holds a zero byte (U+0000), which object data can't store" : null;
}

/** Why `n` can't be a value of a field of `valueType` (rangeRefused, then negativeRefused), or null if it can. */
export function valueRefused(valueType: string, n: number, allowNegative: boolean): string | null {
  return rangeRefused(valueType, n) ?? negativeRefused(valueType, n, allowNegative);
}

/** What's typed as a value of a field; throws if it can't be one. `allowNegative`: the setting Allow negative
 *  real values (unreal fields take values below 0). */
export function fieldValue(f: Pick<FieldMeta, "id" | "label" | "valueType">, value: unknown, opts: { allowNegative?: boolean } = {}): number | string {
  if (f.valueType === "string") {
    const s = String(value);
    const refused = stringRefused(s);
    if (refused) throw new Error(`${f.label} (${f.id}): the text ${refused}.`);
    return s;
  }
  const n = Number(value);
  if (value === "" || value === null || typeof value === "boolean" || !Number.isFinite(n)) throw new Error(`${f.label} (${f.id}) takes a number.`);
  if (f.valueType === "int" && !Number.isInteger(n)) throw new Error(`${f.label} (${f.id}) takes a whole number.`);
  const refused = valueRefused(f.valueType, n, opts.allowNegative === true);
  if (refused) throw new Error(`${f.label} (${f.id}) ${refused}.`);
  return n;
}

/** The level a call means: repeating fields have 1 and up, others none. */
export function fieldLevel(f: Pick<FieldMeta, "id" | "label" | "repeat">, level: unknown): number {
  if (f.repeat <= 0) {
    if (level !== undefined && level !== 0) throw new Error(`${f.label} (${f.id}) has no levels.`);
    return 0;
  }
  const n = level === undefined ? 1 : Number(level);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${f.label} (${f.id}) needs a level from 1.`);
  return n;
}

/** `value` null takes the field back to the game's value. */
export function setObjectField(o: EditObject, kind: string, f: FieldMeta, level: number, value: number | string | null, gameValue: string | undefined) {
  const all = lists(o);
  const where = all.find((mods) => mods.some((m) => m.field === f.id && (m.level ?? 0) === level));
  const found = where?.find((m) => m.field === f.id && (m.level ?? 0) === level);
  if (value === null) {
    if (where && found) where.splice(where.indexOf(found), 1);
    return;
  }
  if (found) { found.value = value; return; }
  if (String(value) === String(gameValue ?? "")) return;
  const mod: EditMod = { field: f.id, type: f.valueType, value };
  if (OPT_INTS.has(kind)) { mod.level = level; mod.data = f.data; } else if (level) mod.level = level;
  all[0].push(mod);
}

/** Adds a game object to the file's changed ones if it isn't there, and gives the object to change. */
export function objectToEdit(file: EditFile, id: string, exists: boolean): EditObject {
  const known = file.custom.find((o) => o.id === id) ?? file.original.find((o) => o.base === id);
  if (known) return known;
  if (!exists) throw new Error(`There's no object "${id}" in this map or the game.`);
  const o: EditObject = file.version >= 3 ? { base: id, mods: [] } : { base: id, end: id, mods: [] };
  file.original.push(o);
  return o;
}

export function addCustomObject(file: EditFile, base: string, id: string): EditObject {
  const o: EditObject = file.version >= 3 ? { base, id, mods: [] } : { base, id, end: id, mods: [] };
  file.custom.push(o);
  return o;
}

/** What a copied object holds: its own texts, not references to this map's string table. Those would
 *  mean nothing in another map, and here renaming the copy would rename the original. */
export function copyOf(o: EditObject, text: (value: string) => string | null): EditObject {
  const copy = structuredClone(o);
  for (const mods of lists(copy)) {
    for (const m of mods) {
      const own = typeof m.value === "string" ? text(m.value) : null;
      if (own !== null) m.value = own;
    }
  }
  return copy;
}

/** A new custom object from a copy, standard or custom, under its own id. */
export function pastedObject(copied: EditObject, id: string, version: number): EditObject {
  const o = structuredClone(copied);
  o.id = id;
  if (version >= 3) delete o.end; else o.end = id;
  return o;
}

/** A new custom object that starts as a copy of a custom one: the same game object underneath and the same
 *  changes, with texts of its own (`source` as copyOf gives it). `under` is the campaign's object that `source`
 *  overrides, also as copyOf gives it: an override holds only the fields the chapter changed, so the campaign's come
 *  first and the override's go over them. */
export function basedOnCustom(source: EditObject, id: string, version: number, under?: EditObject): EditObject {
  if (!under) return pastedObject(source, id, version);
  const o = pastedObject(under, id, version);
  const same = (a: EditMod, b: EditMod) => a.field === b.field && (a.level ?? 0) === (b.level ?? 0);
  const put = (mods: EditMod[], m: EditMod) => {
    const at = mods.findIndex((x) => same(x, m));
    if (at >= 0) mods[at] = structuredClone(m); else mods.push(structuredClone(m));
  };
  if (source.sets) {
    // Sets of the same flag are one list; a field set in another set of the campaign's is replaced there.
    o.sets ??= [{ flag: 0, mods: o.mods ?? [] }];
    delete o.mods;
    for (const set of source.sets) {
      for (const m of set.mods) {
        const holds = o.sets.find((x) => x.mods.some((y) => same(y, m))) ?? o.sets.find((x) => x.flag === set.flag);
        if (holds) put(holds.mods, m); else o.sets.push({ flag: set.flag, mods: [structuredClone(m)] });
      }
    }
  } else {
    for (const m of source.mods ?? []) put(lists(o).find((l) => l.some((x) => same(x, m))) ?? lists(o)[0], m);
  }
  return o;
}

/** Removes a custom object, or a game object's changes. False if the map has neither. */
export function removeObject(file: EditFile, id: string): boolean {
  for (const [list, match] of [[file.custom, (o: EditObject) => o.id === id], [file.original, (o: EditObject) => o.base === id]] as const) {
    const at = list.findIndex(match);
    if (at >= 0) { list.splice(at, 1); return true; }
  }
  return false;
}

export interface AutoFill { from: number; to: number; base: number; previous: number; level: number; constant: number }

/** The World Editor's Auto Fill Levels: level `from` gets the base value, and each after it the one before
 *  times `previous`, plus its level times `level`, plus `constant`. `floor`: the lowest value a level takes (0 for
 *  a real the game reads as unsigned while Allow negative real values is off): a level below it takes the floor, and
 *  the next level goes on from the floor, not from what it would have been (the editor's preview of base 1, previous 1,
 *  level factor 4, constant -10 over 3 levels: 1.00, 0.00, 2.00; we-drive 2026-11-17). */
export function autoFill(o: AutoFill, floor?: number): { level: number; value: number }[] {
  const low = (v: number) => (floor !== undefined && v < floor ? floor : v);
  const out = [{ level: o.from, value: low(o.base) }];
  for (let n = o.from + 1; n <= o.to; n++) out.push({ level: n, value: low(out[out.length - 1].value * o.previous + n * o.level + o.constant) });
  return out;
}

/** The same for text: `mark` in the base text stands for the level. */
export function autoFillText(text: string, mark: string, from: number, to: number): { level: number; value: string }[] {
  const out: { level: number; value: string }[] = [];
  for (let n = from; n <= to; n++) out.push({ level: n, value: mark ? text.split(mark).join(String(n)) : text });
  return out;
}

/** Takes in objects from a file: what's there under the same id, or base for game objects, is replaced. */
export function mergeObjects(file: EditFile, imported: Pick<EditFile, "original" | "custom">) {
  let added = 0, replaced = 0;
  const take = (list: EditObject[], items: EditObject[], same: (a: EditObject, b: EditObject) => boolean) => {
    for (const o of items) {
      const at = list.findIndex((x) => same(x, o));
      if (at >= 0) { list[at] = structuredClone(o); replaced++; } else { list.push(structuredClone(o)); added++; }
    }
  };
  take(file.custom, imported.custom ?? [], (a, b) => a.id === b.id);
  take(file.original, imported.original ?? [], (a, b) => a.base === b.base);
  return { added, replaced };
}

/** Holds the plan against the ids the map has now (`ids`: id to kind, custom objects of every kind, Skin-only
 *  ones too, and the game's and campaign's): a new object must not take an id that is used, and an overwrite
 *  must find an object of its own kind. Throws, naming the id, when the map changed since the plan was made. */
export function assertPlanFits(plan: Plan, ids: ReadonlyMap<string, string>): void {
  for (const w of plan.writes) {
    const has = ids.get(w.object.id!);
    if (w.overwrites ? has !== w.ext : has !== undefined) throw new Error(`${w.object.id} ${has === undefined ? "is gone from" : "is used in"} the map (it changed while the paste was being asked). Nothing was pasted.`);
  }
}

/** A Skin file without the entries of objects that were overwritten: the fields they had there are in the
 *  object written, and an entry left behind would go on supplying values the new object doesn't have.
 *  Null when it holds none of them. */
export function withoutSkinEntries(skin: EditFile, ids: ReadonlySet<string | undefined>): EditFile | null {
  if (!skin.custom.some((o) => ids.has(o.id))) return null;
  return { ...skin, custom: skin.custom.filter((o) => !ids.has(o.id)) };
}

/** What an object holds, to tell later whether it is still the same. */
export const signature = (o: unknown) => JSON.stringify(o ?? null);

/** Whether an earlier answer still holds: every object it left in the map (id to signature) is there as it was. */
export function answerHolds(targets: ReadonlyMap<string, string>, now: (id: string) => unknown): boolean {
  return [...targets].every(([id, sig]) => signature(now(id)) === sig);
}

/** Whether a project (its file paths) keeps a kind's Skin file raw only: it can't be changed as text. `prefix`: a
 *  campaign's are war3campaignSkin.*. */
export function rawOnlySkin(paths: readonly string[], ext: string, prefix = "war3map"): boolean {
  const files = new Set(paths.map((p) => p.toLowerCase()));
  const name = `map/${prefix.toLowerCase()}skin.${ext}`;
  return !files.has(`${name}.json`) && files.has(name);
}

/** "B000: 2 objects, 1 placed"; `placed` null when the placements couldn't be read. */
export function describeUse(id: string, use: { objects: number; placed: number | null }): string {
  return `${id}: ${use.objects} object${use.objects === 1 ? "" : "s"}, ${use.placed ?? "an unknown number of"} placed`;
}

/** The kinds a plan writes to. */
export const kindsOf = (plan: Plan) => [...new Set(plan.writes.map((w) => w.ext))];

/** Puts a plan's objects into a file: new ones at the end, overwritten ones in place. */
export function writeInto(file: EditFile, ext: string, plan: Plan): CopyObject[] {
  const made: CopyObject[] = [];
  const mine = plan.writes.filter((x) => x.ext === ext);
  // Checked before anything is written, against the file as it is now: the plan was made earlier,
  // and an id used since then must stop the paste, not be pushed a second time.
  for (const w of mine) {
    const taken = file.custom.some((x) => x.id === w.object.id);
    if (!w.overwrites && taken) throw new Error(`${w.object.id} is used in the map already (it changed while the paste was being asked). Nothing was pasted.`);
    if (w.overwrites && w.object.id !== w.overwrites) throw new Error(`An overwrite of ${w.overwrites} would write ${w.object.id}.`);
  }
  for (const w of mine) {
    const o = pastedObject(w.object as EditObject, w.object.id!, file.version) as CopyObject;
    const at = w.overwrites ? file.custom.findIndex((x) => x.id === w.overwrites) : -1;
    if (at >= 0) file.custom[at] = o as EditObject; else file.custom.push(o as EditObject);
    made.push(o);
  }
  return made;
}

/** One line telling what pasting a map piece did: its objects all come as the types the placed objects use. */
export function summaryTypes(plan: Plan): string {
  const added = plan.items.filter((i) => i.fate === "add" || i.fate === "overwritten" || i.fate === "renamed").length;
  const used = plan.items.filter((i) => i.fate === "same" || i.fate === "kept").length;
  return `Added ${added} object${added === 1 ? "" : "s"} to the map for the pasted ones${used ? `; ${used} ${used === 1 ? "was" : "were"} there already` : ""}.`;
}

/** One line telling what a paste did. */
export function summary(plan: Plan): string {
  const count = (fates: string[]) => plan.items.filter((i) => fates.includes(i.fate)).length;
  const chosen = count(["chosen"]), along = count(["add", "overwritten", "renamed"]), used = count(["same", "kept"]);
  const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
  return `Pasted ${n(chosen, "object")}${along ? ` and ${n(along, "object")} they refer to` : ""}${used ? `; ${n(used, "object")} they refer to ${used === 1 ? "was" : "were"} in the map already` : ""}.`;
}
