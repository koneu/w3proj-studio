// Find usages: every place of the map that refers to an object (by its id), a trigger variable or an imported file.
// Pure: the callers hand in what they read (the object data, the triggers, the scripts, the placed objects, the map
// info's item tables), each search function looks at one kind of place, and all give the same `Usage` shape, which the
// Usages view lists and opens. The search for an import's path in the project's files is lib/formats/pathrefs and
// builtin/import-manager/references.ts; `fileUsages` only turns its answer into this shape.

import { countPathRefs, samePathRef } from "./formats/pathrefs";
import { modsOf, tokensOf, type RefObject } from "./objects/refs";
import { textTriggers, type Eca, type Param, type TriggerFile } from "./triggers/wtg";

/** What is looked for. */
export type Subject =
  | { kind: "object"; id: string }
  | { kind: "variable"; name: string }
  | { kind: "import"; path: string };

/** Where a usage is: what opening it goes to. */
export type Place =
  | { kind: "trigger"; name: string }
  | { kind: "script"; path: string; line: number }
  | { kind: "object"; ext: string; id: string; field?: string }
  | { kind: "point"; x: number; y: number; id?: string; editorId?: number }
  | { kind: "file"; path: string }
  | { kind: "info" };

/** The kinds of place, in the order the view lists them. */
export const CATEGORIES = ["Triggers", "Scripts", "Object fields", "Drop tables", "Placed objects", "Files"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Usage {
  category: Category;
  /** What refers to it: "Unit: Footman", "Trigger Init", "war3map.lua:12". */
  label: string;
  /** How: the field, the line's text, "drops it (25%)". */
  detail?: string;
  /** How many times it refers (several fields of one object, many placed objects of a type). */
  count: number;
  place: Place;
  /** Each of the places behind a count (the placed objects of a type); `place` is the first of them. */
  children?: Usage[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A JASS rawcode ('h001') or Lua FourCC("h001") / FourCC('h001') of an id, as a regular expression source. */
export function rawcodePattern(id: string): RegExp {
  return new RegExp(`'${esc(id)}'|FourCC\\(\\s*["']${esc(id)}["']\\s*\\)`, "g");
}

/** A variable's name in script: the global the generator writes for a GUI variable, udg_<name>, as a whole word. */
export function variablePattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_])udg_${esc(name)}(?![A-Za-z0-9_])`, "g");
}

const patternOf = (s: Subject): RegExp | null =>
  s.kind === "object" ? rawcodePattern(s.id) : s.kind === "variable" ? variablePattern(s.name) : null;

/** A script's text with the parts the generator writes for every global left empty (the globals blocks, InitGlobals,
 *  CreateRegions, CreateCameras), the lines kept: a variable is declared and initialised there whether used or not. */
export function blankGenerated(script: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, "");
  return script
    .replace(/^[ \t]*globals\b[\s\S]*?^[ \t]*endglobals\b/gim, blank)
    .replace(/^[ \t]*function[ \t]+(?:InitGlobals|CreateRegions|CreateCameras)\b[\s\S]*?^[ \t]*endfunction\b/gim, blank)
    .replace(/^function[ \t]+(?:InitGlobals|CreateRegions|CreateCameras)[ \t]*\([\s\S]*?^end\b/gm, blank);
}

/** The lines of a text the subject's pattern matches, with the number of matches and the line's trimmed text. */
function matchLines(text: string, re: RegExp): { line: number; count: number; text: string }[] {
  const out: { line: number; count: number; text: string }[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0;
    const n = (lines[i].match(re) ?? []).length;
    if (n) out.push({ line: i + 1, count: n, text: lines[i].trim().slice(0, 160) });
  }
  return out;
}

/** The map script's or another script file's lines (JASS and Lua) that refer to an object (rawcode literals) or a GUI
 *  variable (udg_<name>). `generated`: the file is what the generator writes from the GUI triggers, so the lines it
 *  writes for every global don't count. */
export function scriptUsages(path: string, text: string, subject: Subject, generated = false): Usage[] {
  const re = patternOf(subject);
  if (!re) return [];
  return matchLines(generated ? blankGenerated(text) : text, re).map((m) => ({
    category: "Scripts", label: `${path}:${m.line}`, detail: m.text, count: m.count, place: { kind: "script", path, line: m.line },
  }));
}

/** Custom script text of the triggers (the header and each custom-text trigger's body), by the trigger it belongs to.
 *  `texts` is in the order of `textTriggers(file)`, as war3map.wct holds it. The header is a place of its own. */
export function customTextUsages(file: TriggerFile | null, custom: { header: string | null; texts: (string | null)[] } | null, subject: Subject): Usage[] {
  const re = patternOf(subject);
  if (!re || !custom) return [];
  const out: Usage[] = [];
  const add = (name: string, text: string | null | undefined, header: boolean) => {
    for (const m of matchLines(text ?? "", re)) {
      out.push({ category: "Triggers", label: header ? "Custom script header" : `Trigger ${name}`, detail: `line ${m.line}: ${m.text}`, count: m.count, place: { kind: "trigger", name } });
    }
  };
  const named = file ? textTriggers(file) : [];
  custom.texts.forEach((t, i) => { if (named[i]) add(named[i].name, t, false); });
  add("", custom.header, true);
  return out;
}

/** The GUI triggers whose actions, conditions or events refer to the subject: an object id as a parameter or inside a
 *  Custom Script / text parameter (rawcode literals), a variable as a variable parameter or udg_<name> in a text. */
export function triggerUsages(file: TriggerFile | null, subject: Subject): Usage[] {
  if (!file || subject.kind === "import") return [];
  const re = patternOf(subject)!;
  const out: Usage[] = [];
  for (const it of file.items) {
    if (!("ecas" in it) || it.type === 16 || it.isComment) continue;
    let count = 0;
    const visit = (p: Param) => {
      if (subject.kind === "variable" && p.type === 1 && p.value === subject.name) count++;
      else if (subject.kind === "object" && p.type !== 1 && p.value === subject.id) count++;
      else if (typeof p.value === "string" && p.value) { re.lastIndex = 0; count += (p.value.match(re) ?? []).length; }
      p.call?.params.forEach(visit);
      if (p.index) visit(p.index);
    };
    const walk = (e: Eca) => { e.params.forEach(visit); e.children.forEach(walk); };
    it.ecas.forEach(walk);
    if (count) out.push({ category: "Triggers", label: `Trigger ${it.name}`, detail: count === 1 ? "1 use in its events, conditions or actions" : `${count} uses in its events, conditions or actions`, count, place: { kind: "trigger", name: it.name } });
  }
  return out;
}

/** One kind of the map's object data, as the Object Manager reads it; `label` is the kind's singular ("Unit"). */
export interface ObjectKind { ext: string; label: string; objects: (RefObject & { id?: string })[] }

/** The objects whose fields hold the id (an ability list, a trained unit, an upgrade, a requirement, a buff …): one
 *  usage per object and field, an object's own id not counted. `holdsIds` (by field id) narrows it to fields meant to
 *  hold ids; without it every text field counts. */
export function objectFieldUsages(kinds: readonly ObjectKind[], id: string, nameOf: (id: string) => string, holdsIds?: (field: string) => boolean): Usage[] {
  const out: Usage[] = [];
  for (const { ext, label, objects } of kinds) {
    for (const o of objects) {
      const self = o.id ?? o.base;
      if (self === id) continue;
      const perField = new Map<string, number>();
      for (const m of modsOf(o)) {
        if (typeof m.value !== "string" || (holdsIds && !holdsIds(m.field ?? ""))) continue;
        const n = tokensOf(m.value).filter((t) => t === id).length;
        if (n) perField.set(m.field ?? "", (perField.get(m.field ?? "") ?? 0) + n);
      }
      for (const [field, count] of perField) {
        out.push({ category: "Object fields", label: `${label}: ${nameOf(self)} (${self})`, detail: field ? `field ${field}` : undefined, count, place: { kind: "object", ext, id: self, field: field || undefined } });
      }
    }
  }
  return out;
}

/** Objects whose fields name an imported file (a model, an icon, a sound), by the path with or without its extension. */
export function objectPathUsages(kinds: readonly ObjectKind[], path: string, nameOf: (id: string) => string): Usage[] {
  const out: Usage[] = [];
  for (const { ext, label, objects } of kinds) {
    for (const o of objects) {
      const self = o.id ?? o.base;
      for (const m of modsOf(o)) {
        if (typeof m.value !== "string" || !m.value) continue;
        if (!(m.value.split(/[,;]/).some((v) => samePathRef(v.trim(), path)) || countPathRefs(m.value, path))) continue;
        out.push({ category: "Object fields", label: `${label}: ${nameOf(self)} (${self})`, detail: m.field ? `field ${m.field}` : undefined, count: 1, place: { kind: "object", ext, id: self, field: m.field || undefined } });
      }
    }
  }
  return out;
}

/** A drop set as the map files hold it: [{ id, chance }] per set. */
type DropSets = { id?: unknown; chance?: unknown }[][];
interface PlacedEntry {
  id: string;
  position?: number[];
  editorId?: number;
  itemSets?: unknown;
  itemTable?: unknown;
  inventory?: { id?: unknown }[];
  abilities?: { id?: unknown }[];
}

const setsOf = (v: unknown): DropSets => (Array.isArray(v) ? v.filter(Array.isArray) as DropSets : []);
const at = (p: PlacedEntry): Place => ({ kind: "point", x: p.position?.[0] ?? 0, y: p.position?.[1] ?? 0, id: p.id, editorId: typeof p.editorId === "number" ? p.editorId : undefined });
const coords = (p: PlacedEntry) => `(${Math.round(p.position?.[0] ?? 0)}, ${Math.round(p.position?.[1] ?? 0)})`;
const dropCount = (sets: DropSets, id: string) => sets.reduce((n, s) => n + s.filter((d) => d?.id === id).length, 0);

/** Drop tables that hold the id: the item sets of placed units and destructibles, and the map's item tables (map info). */
export function dropUsages(units: readonly PlacedEntry[], doodads: readonly PlacedEntry[], itemTables: unknown, id: string, nameOf: (id: string) => string): Usage[] {
  const out: Usage[] = [];
  const placed = (list: readonly PlacedEntry[], what: string) => {
    for (const p of list) {
      const n = dropCount(setsOf(p.itemSets), id);
      if (n) out.push({ category: "Drop tables", label: `${what}: ${nameOf(p.id)} ${coords(p)}`, detail: "drops it", count: n, place: at(p) });
    }
  };
  placed(units, "Placed unit or item");
  placed(doodads, "Placed destructible");
  if (Array.isArray(itemTables)) {
    for (const t of itemTables as { number?: number; name?: string; sets?: unknown }[]) {
      const n = dropCount(setsOf(t?.sets), id);
      if (n) out.push({ category: "Drop tables", label: `Item table ${t.name ? `${t.name} (${t.number})` : t.number}`, detail: "map item table", count: n, place: { kind: "info" } });
    }
  }
  return out;
}

/** Placed objects of the type (units, items, destructibles, doodads), one usage per kind with the placed ones as its
 *  children, counted; units that carry the item or have the ability, as one usage with those as children. */
export function placedUsages(units: readonly PlacedEntry[], doodads: readonly PlacedEntry[], id: string, nameOf: (id: string) => string): Usage[] {
  const out: Usage[] = [];
  const group = (list: readonly PlacedEntry[], what: string, detail: (p: PlacedEntry) => string) => {
    if (!list.length) return;
    const children = list.map<Usage>((p) => ({ category: "Placed objects", label: `${nameOf(p.id)} ${coords(p)}`, detail: detail(p), count: 1, place: at(p) }));
    out.push({ category: "Placed objects", label: `${what}: ${nameOf(id)} (${id})`, detail: `${list.length} placed`, count: list.length, place: children[0].place, children });
  };
  group([...units, ...doodads].filter((p) => p.id === id), "Placed", () => "placed here");
  group(units.filter((p) => p.id !== id && (p.inventory ?? []).some((x) => x?.id === id)), "In an inventory", () => "carries it");
  group(units.filter((p) => p.id !== id && (p.abilities ?? []).some((x) => x?.id === id)), "As a modified ability", () => "has this ability");
  return out;
}

/** An import's references found by the file search (builtin/import-manager/references.ts `findPathRefs`), as usages. */
export function fileUsages(refs: { files: { path: string; count: number }[]; raw: string[]; built: { path: string; lines: number[] }[] }): Usage[] {
  return [
    ...refs.files.map<Usage>((f) => ({ category: "Files", label: f.path, detail: f.count === 1 ? "1 use" : `${f.count} uses`, count: f.count, place: { kind: "file", path: f.path } })),
    ...refs.raw.map<Usage>((p) => ({ category: "Files", label: p, detail: "binary map data mentions it", count: 1, place: { kind: "file", path: p } })),
    ...refs.built.map<Usage>((b) => ({ category: "Files", label: `${b.path}:${b.lines[0]}`, detail: "a script line builds a path like it", count: b.lines.length, place: { kind: "script", path: b.path, line: b.lines[0] } })),
  ];
}

/** Everything a search looks at; what is missing is not searched. */
export interface UsageSources {
  triggers: TriggerFile | null;
  custom: { header: string | null; texts: (string | null)[] } | null;
  /** The script files (path and text); the map script of a map with GUI triggers has `generated`. */
  scripts: { path: string; text: string; generated: boolean }[];
  kinds: ObjectKind[];
  units: PlacedEntry[];
  doodads: PlacedEntry[];
  itemTables: unknown;
  nameOf: (id: string) => string;
  /** Imports: the file search's answer for the path (the caller runs it: it reads the project's files). */
  files?: { files: { path: string; count: number }[]; raw: string[]; built: { path: string; lines: number[] }[] };
}

/** All usages of a subject in the sources, listed by category in the view's order. */
export function findUsages(subject: Subject, s: UsageSources): Usage[] {
  const all: Usage[] = [];
  if (subject.kind === "object") {
    all.push(
      ...triggerUsages(s.triggers, subject), ...customTextUsages(s.triggers, s.custom, subject),
      ...s.scripts.flatMap((f) => scriptUsages(f.path, f.text, subject, f.generated)),
      ...objectFieldUsages(s.kinds, subject.id, s.nameOf),
      ...dropUsages(s.units, s.doodads, s.itemTables, subject.id, s.nameOf),
      ...placedUsages(s.units, s.doodads, subject.id, s.nameOf),
    );
  } else if (subject.kind === "variable") {
    all.push(
      ...triggerUsages(s.triggers, subject), ...customTextUsages(s.triggers, s.custom, subject),
      ...s.scripts.flatMap((f) => scriptUsages(f.path, f.text, subject, f.generated)),
    );
  } else {
    all.push(...fileUsages(s.files ?? { files: [], raw: [], built: [] }), ...objectPathUsages(s.kinds, subject.path, s.nameOf));
  }
  return all.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

/** The usages as a question's text: how many uses and the first `max` places. Null when there are none. */
export function usageSummary(what: string, usages: readonly Usage[], max = 5): string | null {
  if (!usages.length) return null;
  const n = usages.reduce((t, u) => t + u.count, 0);
  const first = usages.slice(0, max).map((u) => (u.detail ? `${u.label} (${u.detail})` : u.label));
  return `${what} is used ${n} time${n === 1 ? "" : "s"} in ${usages.length} place${usages.length === 1 ? "" : "s"}: ${first.join("; ")}${usages.length > max ? `; and ${usages.length - max} more` : ""}.`;
}

/** The imports nothing refers to, with their sizes (`sizeOf`: bytes, 0 when the project has no such file), largest first
 *  and the total. `used`: lower-case paths something refers to. */
export function unusedImportsReport(imports: readonly string[], used: ReadonlySet<string>, sizeOf: (path: string) => number): { rows: { path: string; size: number }[]; total: number } {
  const seen = new Set<string>();
  const rows: { path: string; size: number }[] = [];
  for (const path of imports) {
    const key = path.toLowerCase();
    if (used.has(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({ path, size: sizeOf(path) });
  }
  rows.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
  return { rows, total: rows.reduce((n, r) => n + r.size, 0) };
}
