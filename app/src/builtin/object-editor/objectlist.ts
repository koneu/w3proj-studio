// The Object Editor's list as plain functions over data: what an object's mods are, which objects a filter
// lets through and in what order, how a click changes the selection. index.ts wires them to the DOM.

import type { ValueType } from "../../lib/objects/metadata";

// Mirrors w3proj::objdata's JSON (format "w3proj.objects/1").
export interface Mod { field: string; type: ValueType; level?: number; data?: number; value: number | string; end?: string }
export interface ObjSet { flag: number; mods: Mod[] }
export interface Obj { base: string; id?: string; end?: string; sets?: ObjSet[]; mods?: Mod[] }

/** The mod lists of an object: one per set, else its own (made if it has none yet). */
export function modLists(o: Obj): { label: string; mods: Mod[] }[] {
  if (o.sets) return o.sets.map((s) => ({ label: `Set (flag ${s.flag})`, mods: s.mods }));
  o.mods ??= [];
  return [{ label: "", mods: o.mods }];
}

/** Whether an object has any modification. */
export const hasMods = (o: Obj): boolean => modLists(o).some((l) => l.mods.length > 0);

/** The mod list new modifications go to (the first set). */
export const primaryMods = (o: Obj): Mod[] => modLists(o)[0].mods;

/** The text a filter is looked for in: base, id, name and the game data's search text, lower-cased by the caller's filter. */
export function matchesFilter(filter: string, o: Obj, name: string, searchText: string): boolean {
  return !filter || `${o.base} ${o.id ?? ""} ${name} ${searchText}`.toLowerCase().includes(filter);
}

/**
 * The objects a list shows: in the file's order or, with `sortByName`, ordered by `sortKey`, and only those the
 * filter (already lower-cased) matches on their listed `name`.
 */
export function listedObjects(objs: Obj[], o: { filter: string; sortByName: boolean; name: (o: Obj) => string; sortKey: (o: Obj) => string; searchText: (base: string) => string }): Obj[] {
  const sorted = o.sortByName ? [...objs].sort((a, b) => o.sortKey(a).localeCompare(o.sortKey(b))) : objs;
  return sorted.filter((x) => matchesFilter(o.filter, x, o.name(x), o.searchText(x.base)));
}

/** A game object under the "Standard" headings: the object, its plain name and the label shown. */
export interface StandardEntry { o: Obj; name: string; label: string }

/** Whether a standard object matches a filter (its base, listed label and search text; it has no id). */
export function matchesStandard(filter: string, e: { o: Obj; label: string }, searchText: string): boolean {
  return `${e.o.base} ${e.label} ${searchText}`.toLowerCase().includes(filter);
}

/** The order of a standard group's rows: by label, then base id. */
export function sortStandard<T extends { o: Obj; label: string }>(entries: T[]): T[] {
  return entries.sort((a, b) => a.label.localeCompare(b.label) || a.o.base.localeCompare(b.o.base));
}

/** The key an object is remembered by across redraws and undo: custom ones by id, game ones by base. */
export const objectKey = (o: Obj): string => (o.id ? `c:${o.id}` : `o:${o.base}`);

/** Shift-click: everything between the selected object and the clicked one in the visible order. */
export function rangeSelection(visible: Obj[], selected: Obj, clicked: Obj): Set<Obj> {
  const [a, b] = [visible.indexOf(selected), visible.indexOf(clicked)].sort((x, y) => x - y);
  return new Set(visible.slice(a, b + 1));
}

/**
 * Ctrl-click, in place: a selected object leaves the selection (unless it is the only one), any other joins it.
 * Returns the object that is then the selected one.
 */
export function toggleSelection(selection: Set<Obj>, selected: Obj | null, clicked: Obj): Obj | null {
  if (selection.has(clicked) && selection.size > 1) {
    selection.delete(clicked);
    return selected === clicked ? [...selection][0] : selected;
  }
  selection.add(clicked);
  return clicked;
}

/** The selection in the list's order, then those not visible (filtered away) in the order they were selected. */
export function orderedSelection(visible: Obj[], selection: ReadonlySet<Obj>): Obj[] {
  return visible.filter((o) => selection.has(o)).concat([...selection].filter((o) => !visible.includes(o)));
}

/** The icon path an object sets itself (its art field, if modified with a text), else undefined. */
export const ownIconOf = (o: Obj, iconField: string | undefined): string | number | undefined =>
  iconField ? modLists(o).flatMap((l) => l.mods).find((m) => m.field === iconField && typeof m.value === "string")?.value : undefined;

/** What a list row shows, as one string: a row is made again only when this changed. */
export const rowShows = (parts: { ofCampaign: boolean; overrides: boolean; id: string | null; base: string; name: string; baseName: string; ownIcon: string | number | null; hasData: boolean; graphicsMode: string; clash: boolean }): string =>
  JSON.stringify([parts.ofCampaign, parts.overrides, parts.id, parts.base, parts.name, parts.baseName, parts.ownIcon, parts.hasData, parts.graphicsMode, parts.clash]);

/** Standard objects without modifications are cleaned up; those `which` accepts only. Returns the list kept. */
export const keptStandard = (original: Obj[], which: (o: Obj) => boolean): Obj[] => original.filter((o) => hasMods(o) || !which(o));
