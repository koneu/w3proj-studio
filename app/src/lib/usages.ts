// Find usages: every place of the map that refers to an object (by its id), a trigger variable or an imported file.
// Pure: the callers hand in what they read (the object data, the triggers, the scripts, the placed objects, the map
// info), each search function looks at one kind of place, and all give the same `Usage` shape, which the Usages view
// lists and opens. The search for an import's path in the project's files is lib/formats/pathrefs and
// builtin/import-manager/references.ts; `fileUsages` only turns its answer into this shape.
//
// The places an object or a variable is referred to are one list, REF_KINDS: each kind finds its references and
// rewrites them (Change Object Id, Rename Variable: lib/rename.ts), so a kind the search learns can't be forgotten by
// the rename.

import { countPathRefs, samePathRef } from "./formats/pathrefs";
import { modsOf, replaceIds, tokensOf, type RefObject } from "./objects/refs";
import { matchesInText, replaceInCode, type ScriptLanguage } from "./script/codespans";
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
  | { kind: "sound"; name: string }
  /** A tile of the terrain (a special doodad's). */
  | { kind: "tile"; x: number; y: number }
  | { kind: "info" };

/** The kinds of place, in the order the view lists them. */
export const CATEGORIES = ["Triggers", "Scripts", "Object fields", "Drop tables", "Placed objects", "Map info", "Sounds", "Files"] as const;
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

/** An object in script: its rawcode (rawcodePattern), and the global the generator writes for a placed object of the
 *  type (gg_unit_h001_0003, gg_item_…, gg_dest_…), which holds the id in its name. */
export function objectPattern(id: string): RegExp {
  return new RegExp(`'${esc(id)}'|FourCC\\(\\s*["']${esc(id)}["']\\s*\\)|(?<![A-Za-z0-9_])gg_(?:unit|item|dest)_${esc(id)}_\\d+(?![A-Za-z0-9_])`, "g");
}

/** A variable's name in script: the global the generator writes for a GUI variable, udg_<name>, as a whole word. */
export function variablePattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_])udg_${esc(name)}(?![A-Za-z0-9_])`, "g");
}

const patternOf = (s: Subject): RegExp | null =>
  s.kind === "object" ? objectPattern(s.id) : s.kind === "variable" ? variablePattern(s.name) : null;

/** What a match of patternOf(subject) becomes when the subject is called `to` now. */
function renamedMatch(s: Subject, match: string, to: string): string {
  if (s.kind === "variable") return `udg_${to}`;
  if (s.kind !== "object") return match;
  const g = /^gg_(?:unit|item|dest)_/.exec(match);
  // The id sits right after the prefix, or right after the first quote (a rawcode, FourCC's string).
  const at = g ? g[0].length : match.search(/["']/) + 1;
  return match.slice(0, at) + to + match.slice(at + s.id.length);
}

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
  /** The type whose look it shows (Reforged skins). */
  skinId?: unknown;
  /** A random placement's picks (lib/terrain/entryids.ts). */
  randomId?: unknown;
  randomUnits?: { id?: unknown }[];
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
  group(units.filter((p) => p.id !== id && listOf(p.inventory).some((x) => x?.id === id)), "In an inventory", () => "carries it");
  group(units.filter((p) => p.id !== id && listOf(p.abilities).some((x) => x?.id === id)), "As a modified ability", () => "has this ability");
  group([...units, ...doodads].filter((p) => p.id !== id && p.skinId === id), "With its look", () => "shows it as its skin");
  group(units.filter((p) => p.id !== id && (p.randomId === id || listOf(p.randomUnits).some((x) => x?.id === id))), "As a random pick", () => "may be placed as it");
  return out;
}

/** A special doodad of war3map.doo (a cliff or ramp piece the terrain places): its type and tile. */
export interface SpecialEntry { id?: unknown; x?: unknown; y?: unknown }

/** The special doodads of the type, as one usage with each (by its tile) under it. */
export function specialUsages(specials: readonly SpecialEntry[] | undefined, id: string, nameOf: (id: string) => string): Usage[] {
  const these = listOf<SpecialEntry | null>(specials).filter((p): p is SpecialEntry => p?.id === id);
  if (!these.length) return [];
  const tile = (p: SpecialEntry): Place => ({ kind: "tile", x: Number(p.x) || 0, y: Number(p.y) || 0 });
  const children = these.map<Usage>((p) => ({ category: "Placed objects", label: `${nameOf(id)} at tile (${Number(p.x) || 0}, ${Number(p.y) || 0})`, detail: "special doodad", count: 1, place: tile(p) }));
  return [{ category: "Placed objects", label: `Special doodads: ${nameOf(id)} (${id})`, detail: `${these.length} placed`, count: these.length, place: children[0].place, children }];
}

/** A list of the file's (anything else: none), its entries as `T` (each still checked where it's used). */
const listOf =<T = { id?: unknown } | null>(v: unknown): T[] => (Array.isArray(v) ? v : []);

/** The map info's (war3map.w3i) own references: the tech and upgrade availability of players and the random groups'
 *  lines. The item tables are drop tables (dropUsages). */
interface InfoJson { techs?: { id?: unknown }[]; upgrades?: { id?: unknown }[]; unitTables?: { number?: number; name?: string; lines?: { ids?: unknown[] }[] }[] }
export function mapInfoUsages(info: unknown, id: string): Usage[] {
  if (!info || typeof info !== "object") return [];
  const w = info as InfoJson, out: Usage[] = [];
  const n = (list: unknown) => listOf<{ id?: unknown }>(list).filter((x) => x?.id === id).length;
  if (n(w.techs)) out.push({ category: "Map info", label: "Techtree availability", detail: "map info (players' available techs)", count: n(w.techs), place: { kind: "info" } });
  if (n(w.upgrades)) out.push({ category: "Map info", label: "Upgrade availability", detail: "map info (players' upgrades)", count: n(w.upgrades), place: { kind: "info" } });
  for (const t of listOf<NonNullable<InfoJson["unitTables"]>[number]>(w.unitTables)) {
    const c = listOf<{ ids?: unknown[] }>(t?.lines).reduce((s, l) => s + listOf(l?.ids).filter((x) => x === id).length, 0);
    if (c) out.push({ category: "Map info", label: `Random group ${t.name ? `${t.name} (${t.number})` : t.number}`, detail: "map info random group", count: c, place: { kind: "info" } });
  }
  return out;
}

/** The map's sounds (war3map.w3s, the Sound Editor's list) whose file is the import. */
export function soundFileUsages(sounds: readonly { name?: unknown; file?: unknown }[] | undefined, path: string): Usage[] {
  const out: Usage[] = [];
  for (const s of listOf<{ name?: unknown; file?: unknown } | null>(sounds)) {
    if (typeof s?.file !== "string" || typeof s.name !== "string" || !samePathRef(s.file, path)) continue;
    out.push({ category: "Sounds", label: `Sound ${s.name.replace(/^gg_snd_/, "")}`, detail: "its sound file", count: 1, place: { kind: "sound", name: s.name } });
  }
  return out;
}

/** The sound list's own file: its references are the sounds (soundFileUsages) when those are known. */
const SOUND_LIST = /^map\/war3map\.w3s(\.json)?$/i;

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
  /** The special doodads (war3map.doo's `specials`); absent: none. */
  specials?: SpecialEntry[];
  itemTables: unknown;
  /** The map info (war3map.w3i as its file holds it): availability and random groups; absent: not searched. */
  mapInfo?: unknown;
  nameOf: (id: string) => string;
  /** Imports: the file search's answer for the path (the caller runs it: it reads the project's files). */
  files?: { files: { path: string; count: number }[]; raw: string[]; built: { path: string; lines: number[] }[] };
  /** The map's sounds (the Sound Editor's list, its unsaved changes included): an import is found as a sound's file.
   *  Absent: the sound list's file is searched as a file. */
  sounds?: { name: string; file: string }[];
  /** The map's script language: the triggers' custom script is in it (script files go by their extension). */
  language?: ScriptLanguage;
  /** For a rewrite: whether an object field is meant to hold ids (its metadata type); one that isn't (a tooltip naming
   *  the id) is left as it is. Absent: every field counts. */
  holdsIds?: (ext: string, field: string) => boolean;
}

/** What a rename is about: an object (its id) or a variable (its name). */
export type RenameSubject = Exclude<Subject, { kind: "import" }>;

/** One kind of place an object or a variable is referred to: how the search finds the references, and how a rename
 *  rewrites them in the same sources, in place. `rewrite` changes what is a reference and gives back, as usages, what
 *  it left: the subject only mentioned as text (in a string, a comment, a field not meant to hold ids). */
export interface RefKind {
  readonly id: string;
  readonly subjects: readonly RenameSubject["kind"][];
  find(subject: RenameSubject, s: UsageSources): Usage[];
  rewrite(subject: RenameSubject, to: string, s: UsageSources): Usage[];
}

const CUSTOM_SCRIPT = "CustomScriptCode";
const fileLanguage = (path: string): ScriptLanguage => (/\.lua$/i.test(path) ? "lua" : "jass");
const times = (n: number) => (n === 1 ? "1 mention" : `${n} mentions`);

/** How a subject is mentioned as text: an object's id as a word ("h001", 'h001', inside gg_unit_h001_0003), a
 *  variable as udg_<name>. What a rename leaves in strings and comments is counted by it. */
export function mentionPattern(s: RenameSubject): RegExp {
  return s.kind === "object" ? new RegExp(`(?<![A-Za-z0-9])${esc(s.id)}(?![A-Za-z0-9])`, "g") : variablePattern(s.name);
}

/** The places a text file mentions the subject as text (a file no reference kind reads: an AI script, a table), as
 *  "Files" usages for what a rename leaves. */
export function textMentions(path: string, text: string, s: RenameSubject): Usage[] {
  const n = (text.match(mentionPattern(s)) ?? []).length;
  return n ? [{ category: "Files", label: path, detail: `${times(n)}, not read as a reference`, count: n, place: { kind: "file", path } }] : [];
}

/** A script text with the subject's references in code rewritten; how many mentions are left in strings and comments. */
function rewriteCode(subject: RenameSubject, to: string, text: string, lang: ScriptLanguage): { text: string; left: number } {
  const r = replaceInCode(text, patternOf(subject)!, (m) => renamedMatch(subject, m[0], to), lang);
  return { text: r.text, left: matchesInText(r.text, mentionPattern(subject), lang).length };
}

/** GUI triggers: object parameters, variable parameters, and script text in their parameters. In a Custom Script
 *  action's code a reference in code is rewritten (one in a string or comment there is left); in any other text
 *  parameter (a message) it is only a mention. A variable parameter holding a placed object's global is code. */
function rewriteTriggers(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  const file = s.triggers;
  if (!file) return [];
  const re = patternOf(subject)!, mention = mentionPattern(subject);
  const lang = s.language ?? "jass";
  const left: Usage[] = [];
  for (const it of file.items) {
    if (!("ecas" in it) || it.type === 16 || it.isComment) continue;
    let n = 0;
    const visit = (p: Param, code: boolean) => {
      if (subject.kind === "variable" && p.type === 1 && p.value === subject.name) p.value = to;
      else if (subject.kind === "object" && p.type !== 1 && p.value === subject.id) p.value = to;
      else if (typeof p.value === "string" && p.value) {
        if (p.type === 1) { re.lastIndex = 0; p.value = p.value.replace(re, (m) => renamedMatch(subject, m, to)); }
        else if (code) { const r = rewriteCode(subject, to, p.value, lang); p.value = r.text; n += r.left; }
        else { mention.lastIndex = 0; n += (p.value.match(mention) ?? []).length; }
      }
      const call = p.call;
      call?.params.forEach((q) => visit(q, call.name === CUSTOM_SCRIPT));
      if (p.index) visit(p.index, false);
    };
    const walk = (e: Eca) => { e.params.forEach((p) => visit(p, e.name === CUSTOM_SCRIPT)); e.children.forEach(walk); };
    it.ecas.forEach(walk);
    if (n) left.push({ category: "Triggers", label: `Trigger ${it.name}`, detail: `${times(n)} in a text parameter or a script's string or comment`, count: n, place: { kind: "trigger", name: it.name } });
  }
  return left;
}

/** The custom script header and the custom-text triggers' texts: references in code. */
function rewriteCustomText(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  const custom = s.custom;
  if (!custom) return [];
  const lang = s.language ?? "jass";
  const left: Usage[] = [];
  const one = (text: string | null, label: string, name: string): string | null => {
    if (!text) return text;
    const r = rewriteCode(subject, to, text, lang);
    if (r.left) left.push({ category: "Triggers", label, detail: `${times(r.left)} in a string or comment`, count: r.left, place: { kind: "trigger", name } });
    return r.text;
  };
  const named = s.triggers ? textTriggers(s.triggers) : [];
  custom.texts.forEach((t, i) => { if (named[i]) custom.texts[i] = one(t, `Trigger ${named[i].name}`, named[i].name); });
  custom.header = one(custom.header, "Custom script header", "");
  return left;
}

/** Script files (JASS, Lua by the extension): references in code. */
function rewriteScripts(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  const left: Usage[] = [];
  for (const f of s.scripts) {
    const lang = fileLanguage(f.path);
    const r = rewriteCode(subject, to, f.text, lang);
    f.text = r.text;
    if (!r.left) continue;
    // Where the entry opens: the first mention left.
    const at = matchesInText(f.text, mentionPattern(subject), lang)[0] ?? 0;
    const line = f.text.slice(0, at).split(/\r\n|\r|\n/).length;
    left.push({ category: "Scripts", label: `${f.path}:${line}`, detail: `${times(r.left)} in a string or comment`, count: r.left, place: { kind: "script", path: f.path, line } });
  }
  return left;
}

/** Other objects' fields: the id in a field meant to hold ids is rewritten (separators stay); in another (a tooltip)
 *  it is left, as a mention. */
function rewriteObjectFields(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  if (subject.kind !== "object") return [];
  const id = subject.id, swap = new Map([[id, to]]), left: Usage[] = [];
  for (const { ext, label, objects } of s.kinds) {
    for (const o of objects) {
      const self = o.id ?? o.base;
      if (self === id) continue;
      for (const m of modsOf(o)) {
        if (typeof m.value !== "string" || !tokensOf(m.value).includes(id)) continue;
        if (!s.holdsIds || s.holdsIds(ext, m.field ?? "")) m.value = replaceIds(m.value, swap);
        else left.push({ category: "Object fields", label: `${label}: ${s.nameOf(self)} (${self})`, detail: `field ${m.field ?? ""} is text, not a list of ids`, count: tokensOf(m.value).filter((t) => t === id).length, place: { kind: "object", ext, id: self, field: m.field || undefined } });
      }
    }
  }
  return left;
}

/** An `{ id }` entry's id, when it is `from`. */
const swapId = (x: { id?: unknown } | null | undefined, from: string, to: string) => { if (x && x.id === from) x.id = to; };

/** Drop tables: placed units' and destructibles' item sets, the map info's item tables. */
function rewriteDrops(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  if (subject.kind !== "object") return [];
  for (const p of [...s.units, ...s.doodads]) for (const set of setsOf(p.itemSets)) for (const d of set) swapId(d, subject.id, to);
  if (Array.isArray(s.itemTables)) for (const t of s.itemTables as { sets?: unknown }[]) for (const set of setsOf(t?.sets)) for (const d of set) swapId(d, subject.id, to);
  return [];
}

/** Placed objects: their type, look, random picks, carried items and abilities. */
function rewritePlaced(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  if (subject.kind !== "object") return [];
  const id = subject.id;
  for (const p of [...s.units, ...s.doodads]) {
    const e = p as PlacedEntry & Record<string, unknown>;
    for (const k of ["id", "skinId", "randomId"] as const) if (e[k] === id) e[k] = to;
    for (const k of ["inventory", "abilities", "randomUnits"] as const) for (const x of listOf<{ id?: unknown }>(e[k])) swapId(x, id, to);
  }
  return [];
}

/** Special doodads: their type. */
function rewriteSpecials(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  if (subject.kind === "object") for (const p of listOf<SpecialEntry | null>(s.specials)) if (p && p.id === subject.id) p.id = to;
  return [];
}

/** The map info's availability lists and random groups. */
function rewriteMapInfo(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  if (subject.kind !== "object" || !s.mapInfo || typeof s.mapInfo !== "object") return [];
  const w = s.mapInfo as InfoJson, id = subject.id;
  for (const x of [...listOf<{ id?: unknown }>(w.techs), ...listOf<{ id?: unknown }>(w.upgrades)]) swapId(x, id, to);
  for (const t of listOf<NonNullable<InfoJson["unitTables"]>[number]>(w.unitTables)) {
    for (const l of listOf<{ ids?: unknown[] }>(t?.lines)) {
      const ids = l?.ids;
      if (Array.isArray(ids)) ids.forEach((x, i) => { if (x === id) ids[i] = to; });
    }
  }
  return [];
}

/** Every kind of place an object or a variable is referred to: what findUsages searches and a rename rewrites. */
export const REF_KINDS: readonly RefKind[] = [
  { id: "triggers", subjects: ["object", "variable"], find: (x, s) => triggerUsages(s.triggers, x), rewrite: rewriteTriggers },
  { id: "customText", subjects: ["object", "variable"], find: (x, s) => customTextUsages(s.triggers, s.custom, x), rewrite: rewriteCustomText },
  { id: "scripts", subjects: ["object", "variable"], find: (x, s) => s.scripts.flatMap((f) => scriptUsages(f.path, f.text, x, f.generated)), rewrite: rewriteScripts },
  { id: "objectFields", subjects: ["object"], find: (x, s) => (x.kind === "object" ? objectFieldUsages(s.kinds, x.id, s.nameOf) : []), rewrite: rewriteObjectFields },
  { id: "drops", subjects: ["object"], find: (x, s) => (x.kind === "object" ? dropUsages(s.units, s.doodads, s.itemTables, x.id, s.nameOf) : []), rewrite: rewriteDrops },
  { id: "placed", subjects: ["object"], find: (x, s) => (x.kind === "object" ? placedUsages(s.units, s.doodads, x.id, s.nameOf) : []), rewrite: rewritePlaced },
  { id: "specials", subjects: ["object"], find: (x, s) => (x.kind === "object" ? specialUsages(s.specials, x.id, s.nameOf) : []), rewrite: rewriteSpecials },
  { id: "mapInfo", subjects: ["object"], find: (x, s) => (x.kind === "object" ? mapInfoUsages(s.mapInfo, x.id) : []), rewrite: rewriteMapInfo },
];

/** The kinds that apply to a subject. */
export const refKindsFor = (subject: RenameSubject): RefKind[] => REF_KINDS.filter((k) => k.subjects.includes(subject.kind));

const byCategory = (a: Usage, b: Usage) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category);

// ---- Strings of the string table ------------------------------------------------------------------------------------

/** The TRIGSTR_n numbers of a text, each with how often. */
function trigstrCounts(text: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const m of text.matchAll(/TRIGSTR_(\d+)/g)) out.set(Number(m[1]), (out.get(Number(m[1])) ?? 0) + 1);
  return out;
}

/** Where the map refers to the strings of its string table (war3map.wts), by number (TRIGSTR_n, zero-padded or not):
 *  the GUI triggers (any parameter, a variable's initial value, a trigger's comment), the custom script text, the script
 *  files, the object fields, the map info's fields (its name, the players', the forces', the loading and prologue
 *  screens'). Each number's usages in the view's order. The Translation Table shows the first and a count. */
export function stringUsages(s: Pick<UsageSources, "triggers" | "custom" | "scripts" | "kinds" | "mapInfo" | "nameOf">): Map<number, Usage[]> {
  const out = new Map<number, Usage[]>();
  const add = (counts: Map<number, number>, usage: (n: number, count: number) => Usage) => {
    for (const [n, c] of counts) {
      const list = out.get(n);
      if (list) list.push(usage(n, c)); else out.set(n, [usage(n, c)]);
    }
  };
  const uses = (c: number) => (c === 1 ? "1 use" : `${c} uses`);
  const file = s.triggers;
  if (file) {
    for (const it of file.items) {
      if (!("ecas" in it)) continue;
      const counts = new Map<number, number>();
      const take = (text: unknown) => { if (typeof text === "string" && text) for (const [n, c] of trigstrCounts(text)) counts.set(n, (counts.get(n) ?? 0) + c); };
      const visit = (p: Param) => { take(p.value); p.call?.params.forEach(visit); if (p.index) visit(p.index); };
      const walk = (e: Eca) => { e.params.forEach(visit); e.children.forEach(walk); };
      it.ecas.forEach(walk);
      take(it.description);
      add(counts, (_, c) => ({ category: "Triggers", label: `Trigger ${it.name}`, detail: `${uses(c)} in its events, conditions, actions or comment`, count: c, place: { kind: "trigger", name: it.name } }));
    }
    for (const v of file.variables) {
      add(trigstrCounts(v.initialValue ?? ""), (_, c) => ({ category: "Triggers", label: `Variable ${v.name}`, detail: "its initial value", count: c, place: { kind: "trigger", name: "" } }));
    }
  }
  if (s.custom) {
    const named = file ? textTriggers(file) : [];
    const lines = (text: string | null | undefined, label: string, name: string) => {
      (text ?? "").split(/\r\n|\r|\n/).forEach((l, i) => add(trigstrCounts(l), (_, c) => ({ category: "Triggers", label, detail: `line ${i + 1}: ${l.trim().slice(0, 160)}`, count: c, place: { kind: "trigger", name } })));
    };
    s.custom.texts.forEach((t, i) => { if (named[i]) lines(t, `Trigger ${named[i].name}`, named[i].name); });
    lines(s.custom.header, "Custom script header", "");
  }
  for (const f of s.scripts) {
    f.text.split(/\r\n|\r|\n/).forEach((l, i) => add(trigstrCounts(l), (_, c) => ({ category: "Scripts", label: `${f.path}:${i + 1}`, detail: l.trim().slice(0, 160), count: c, place: { kind: "script", path: f.path, line: i + 1 } })));
  }
  for (const { ext, label, objects } of s.kinds) {
    for (const o of objects) {
      const self = o.id ?? o.base;
      for (const m of modsOf(o)) {
        if (typeof m.value !== "string") continue;
        add(trigstrCounts(m.value), (_, c) => ({ category: "Object fields", label: `${label}: ${s.nameOf(self)} (${self})`, detail: m.field ? `field ${m.field}` : undefined, count: c, place: { kind: "object", ext, id: self, field: m.field || undefined } }));
      }
    }
  }
  if (s.mapInfo && typeof s.mapInfo === "object") {
    // Every string of the map info's JSON, by where it is ("players[0].name").
    const walk = (v: unknown, at: string) => {
      if (typeof v === "string") { add(trigstrCounts(v), (_, c) => ({ category: "Map info", label: `Map info: ${at}`, detail: "Map Properties", count: c, place: { kind: "info" } })); return; }
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`)); return; }
      if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
    };
    walk(s.mapInfo, "");
  }
  for (const list of out.values()) list.sort(byCategory);
  return out;
}

/** All usages of a subject in the sources, listed by category in the view's order. */
export function findUsages(subject: Subject, s: UsageSources): Usage[] {
  if (subject.kind === "import") {
    const refs = s.files ?? { files: [], raw: [], built: [] };
    // With the sounds known, the sound list's file is listed as its sounds, each opening in the Sound Editor.
    const files = s.sounds ? { ...refs, files: refs.files.filter((f) => !SOUND_LIST.test(f.path)), raw: refs.raw.filter((p) => !SOUND_LIST.test(p)) } : refs;
    return [...fileUsages(files), ...objectPathUsages(s.kinds, subject.path, s.nameOf), ...(s.sounds ? soundFileUsages(s.sounds, subject.path) : [])].sort(byCategory);
  }
  return refKindsFor(subject).flatMap((k) => k.find(subject, s)).sort(byCategory);
}

/** Rewrites every reference of the subject in the sources (in place) to `to`, kind by kind; what was only mentioned as
 *  text, and left, as usages. The subject's own definition (the object, the variable) is the caller's. */
export function rewriteUsages(subject: RenameSubject, to: string, s: UsageSources): Usage[] {
  return refKindsFor(subject).flatMap((k) => k.rewrite(subject, to, s)).sort(byCategory);
}

/** A usage found in a campaign's chapter map kept as a project of its own under `base` ("maps/<dir>/"), as the campaign
 *  project lists it: its label led by the chapter, and its place the chapter's file that holds it (a script's line
 *  stays one); `triggers`: the chapter's trigger file (map/triggers/triggers.json or map/war3map.wtg). */
export function inSubproject(u: Usage, base: string, chapter: string, triggers: string): Usage {
  const file = (p: Place): Place => {
    switch (p.kind) {
      case "script": return p.path.toLowerCase().startsWith(base.toLowerCase()) ? p : { ...p, path: base + p.path };
      case "file": return p.path.toLowerCase().startsWith(base.toLowerCase()) ? p : { kind: "file", path: base + p.path };
      case "trigger": return { kind: "file", path: base + triggers };
      case "object": return { kind: "file", path: `${base}map/war3map.${p.ext}.json` };
      // A placed object's place: the placed units' file (a doodad's is told apart by its label).
      case "point": return { kind: "file", path: `${base}map/war3mapUnits.doo.json` };
      case "tile": return { kind: "file", path: `${base}map/war3map.doo.json` };
      case "sound": return { kind: "file", path: `${base}map/war3map.w3s.json` };
      case "info": return { kind: "file", path: `${base}map/war3map.w3i.json` };
    }
  };
  return { ...u, label: `${chapter}: ${u.label}`, place: file(u.place), children: u.children?.map((c) => ({ ...c, place: file(c.place) })) };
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
