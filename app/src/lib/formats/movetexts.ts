// Move Texts to String Table: what the World Editor does to a map's texts when it saves it, as a command of its own
// (Studio's save keeps the texts where they are; packing only drops unused strings: builtin/map-project/prunestrings.ts). Literal texts of some object fields and of the players' and forces' names
// go into war3map.wts as new strings, the fields then refer to them ("TRIGSTR_007"), and strings nothing refers to any
// more leave the table.
//
// What the World Editor moves (we-drive on a copy of cliff.w3m with literal texts, 2026-11-10): the object fields
// below, in the main object files and the Skin ones; the players' and forces' names. It leaves literal: models,
// races, target lists (umdl, urac, ua1p, atar), the map's name, author, description, suggested players, and the
// loading-screen and prologue texts. Empty texts stay literal (Firebrand Exarchate Race, saved by it, has some).
// Its new strings go on after the highest number; each object string gets a comment naming the kind, the object and
// the field, as `// Units: h000 (Lit Unit), Tip (Tooltip - Basic)`; levels share it. An upgrade's comment names the
// game's upgrade it is based on (all its level names, "Iron Forged Swords,Steel Forged Swords,…"), even when the map
// renames it.
//
// Claims, comments and the Skin files (we-drive, 2026-11-25 and 28, inputs of tests/fixtures/we-specs/make-object-texts.mjs;
// docs/testing/object-text-strings.md): a field's text (a reference's: its string's) takes the lowest-numbered string
// of the table with that text that nothing has claimed yet, else a new one; what else refers to strings (players'
// names, scripts, the triggers, the map's name) holds its strings first. Every string an object field claims gets the
// comment, the map's own replaced. The fields go into the kind's Skin file in the order the editor reads them (the main
// file's, the Skin file's in place of the same field, then the Skin file's own); a field both files have keeps the Skin
// file's text; a reference to a string the table lacks is dropped from both files.
//
// Triggers (we-drive, 2026-11-13, copies of cliff.w3m with GUI triggers holding literals of many parameter kinds;
// evidence in target/evidence/movetexts-triggers of branch movetexts-triggers): every literal whose parameter is of
// type StringExt moves, in events, conditions and actions alike, in calls (StringCase's text) and in If/Then/Else
// branches, in disabled ECAs and disabled triggers, empty ones too, and each occurrence gets its own string (two
// actions with the same text take two numbers). Their strings have no comment and come before the players' names and
// the objects. Literals of type string (string comparisons, OperatorString's parts, Set Variable's value) and
// stringnoformat (chat strings, game cache keys), file paths, custom script code, comments, variables' initial
// values, trigger names and descriptions, and the custom texts (war3map.wct) stay as they are. The generated
// war3map.j then says "TRIGSTR_003" where it said "lit display". The editor moves a text with a line starting with
// "}" too, which cuts it in the table; here it stays literal.
//
// The full list of fields (we-drive, 2026-11-13, a literal in every text field of every kind, and in the art, tech
// and data fields that take text; evidence in target/evidence/moveto-fields): the Text category of each kind, but
// not the abilities' order strings (aord, aoru, aoro, aorf) nor the art one (uepa); and the upgrades' class and
// effects (gcls, gef1-gef4), but not their codes (gco1-gco4). Icons, models, sounds, attachment points, tech lists,
// tilesets, categories, races and an ability's data stay literal.
//
// A map's per-language string tables (`_Locales\deDE.w3mod\war3map.wts`, one per language; the game's own melee maps
// carry eleven, each a full copy of war3map.wts with every number translated or not): the World Editor's save leaves
// them byte for byte (we-drive, 2026-11-13, a copy of lit.w3m with a German table holding 1-3 and a German-only 50,
// target/evidence/movetexts-locales): its new strings are missing there, the string it dropped from war3map.wts stays
// there, and it numbers its new strings without looking at them, so its string 50 took the number of the German-only
// one. (It keeps such a table only when war3map.imp lists it; one it doesn't list is gone after the save.) Move Texts
// does better: its new strings go into every language's table too, with the same text and comment (to be translated
// there; a table that replaces war3map.wts whole would otherwise show the bare reference), and they are numbered after
// every number of every table. Strings it drops leave war3map.wts only: a language's table keeps its translations, and
// its numbers stay taken.

import { StringTable, appendStrings, removeStrings, setStringComments, wtsCutLines } from "./wts";
import { addLocaleStrings, localeNumbers, wtsEol } from "./localewts";
import type { TriggerData } from "../triggers/triggerdata";
import type { Eca, Param, TriggerFile } from "../triggers/wtg";

/** A trigger parameter typed in as text (wtg parameter type 3). */
const LITERAL = 3;

export { LOCALE_WTS } from "./localewts";

/** The object fields whose literal texts move. */
export const MOVED_FIELDS: ReadonlySet<string> = new Set([
  // Units and items.
  "unam", "unsf", "utip", "utub", "ides", "upro", "uhot", "utpr", "uawt", "ucun", "ucut",
  // Destructables, doodads.
  "bnam", "bsuf", "dnam",
  // Abilities.
  "anam", "ansf", "atp1", "aub1", "aut1", "auu1", "aret", "arut", "ahky", "auhk", "arhk",
  // Buffs/effects.
  "fnam", "fnsf", "ftip", "fube",
  // Upgrades.
  "gnam", "gnsf", "gtp1", "gub1", "ghk1", "gcls", "gef1", "gef2", "gef3", "gef4",
]);

/** The object kinds in the order their strings are numbered (the World Editor's Object Editor tabs). */
export const OBJECT_KINDS = ["w3u", "w3t", "w3b", "w3d", "w3a", "w3h", "w3q"] as const;

/** A kind as the World Editor's comments name it. */
export const KIND_LABELS: Record<string, string> = {
  w3u: "Units", w3t: "Items", w3b: "Destructibles", w3d: "Doodads", w3a: "Abilities", w3h: "Buffs/Effects", w3q: "Upgrades",
};

/** The name field of each kind, for the object's name in a comment. Upgrades have none: theirs is the game's. */
const NAME_FIELD: Record<string, string | undefined> = { w3u: "unam", w3t: "unam", w3b: "bnam", w3d: "dnam", w3a: "anam", w3h: "fnam" };

/** A field's metadata column and label as the World Editor's comments give them (English game data): for when the
 *  game's metadata can't be read. */
export const FALLBACK_FIELDS: Record<string, { field: string; label: string }> = {
  unam: { field: "Name", label: "Name" },
  unsf: { field: "EditorSuffix", label: "Name - Editor Suffix" },
  utip: { field: "Tip", label: "Tooltip - Basic" },
  utub: { field: "Ubertip", label: "Tooltip - Extended" },
  ides: { field: "Description", label: "Description" },
  upro: { field: "Propernames", label: "Proper Names" },
  uhot: { field: "Hotkey", label: "Hotkey" },
  utpr: { field: "Revivetip", label: "Tooltip - Revive" },
  uawt: { field: "Awakentip", label: "Tooltip - Awaken" },
  ucun: { field: "Casterupgradename", label: "Caster Upgrade Names" },
  ucut: { field: "Casterupgradetip", label: "Caster Upgrade Tips" },
  bnam: { field: "Name", label: "Name" },
  bsuf: { field: "EditorSuffix", label: "Editor Suffix" },
  dnam: { field: "Name", label: "Name" },
  anam: { field: "Name", label: "Name" },
  ansf: { field: "EditorSuffix", label: "Editor Suffix" },
  atp1: { field: "Tip", label: "Tooltip - Normal" },
  aub1: { field: "Ubertip", label: "Tooltip - Normal - Extended" },
  aut1: { field: "Untip", label: "Tooltip - Turn Off" },
  auu1: { field: "Unubertip", label: "Tooltip - Turn Off - Extended" },
  aret: { field: "Researchtip", label: "Tooltip - Learn" },
  arut: { field: "Researchubertip", label: "Tooltip - Learn - Extended" },
  ahky: { field: "Hotkey", label: "Hotkey - Normal" },
  auhk: { field: "Unhotkey", label: "Hotkey - Turn Off" },
  arhk: { field: "Researchhotkey", label: "Hotkey - Learn" },
  fnam: { field: "EditorName", label: "Name (Editor Only)" },
  fnsf: { field: "EditorSuffix", label: "Editor Suffix" },
  ftip: { field: "Bufftip", label: "Tooltip" },
  fube: { field: "Buffubertip", label: "Tooltip - Extended" },
  gnam: { field: "Name", label: "Name" },
  gnsf: { field: "EditorSuffix", label: "Editor Suffix" },
  gtp1: { field: "Tip", label: "Tooltip" },
  gub1: { field: "Ubertip", label: "Tooltip - Extended" },
  ghk1: { field: "Hotkey", label: "Hotkey" },
  gcls: { field: "class", label: "Class" },
  gef1: { field: "effect1", label: "Effect 1" },
  gef2: { field: "effect2", label: "Effect 2" },
  gef3: { field: "effect3", label: "Effect 3" },
  gef4: { field: "effect4", label: "Effect 4" },
};

export interface TextMod { field: string; type?: string; level?: number; data?: number; value: unknown; [key: string]: unknown }
export interface TextObject { base: string; id?: string; mods?: TextMod[]; sets?: { flag?: number; mods: TextMod[] }[]; [key: string]: unknown }
export interface TextObjectFile { original?: TextObject[]; custom?: TextObject[]; [key: string]: unknown }
export interface TextMapInfo { players?: { name?: unknown }[]; forces?: { name?: unknown }[]; [key: string]: unknown }

export interface MoveTextsInput {
  /** war3map.wts, or null when the map has none (one is made). */
  wts: string | null;
  /** The languages' string tables (`map/_Locales/deDE.w3mod/war3map.wts`), path as given: the new strings go into each
   *  too, and no new string takes a number one of them has. */
  locales?: { path: string; wts: string }[];
  /** war3map.w3i as its JSON, or null. */
  info: TextMapInfo | null;
  /** The object files as their JSON: main (war3map.w3u) and Skin (war3mapSkin.w3u) ones, any order. */
  objects: { path: string; kind: string; skin: boolean; doc: TextObjectFile }[];
  /** The map's other texts that may refer to strings (scripts, triggers, other JSON forms): nothing they refer to is
   *  dropped. */
  otherTexts: Iterable<string>;
  /** Strings referred to from files that can't be read as text (raw map files). */
  otherRefs?: Iterable<number>;
  /** Numbers no new string may take, though nothing refers to them now: the strings an earlier drop recorded
   *  (lib/formats/prunedstrings), which come back with their old texts when a reference does. */
  reserved?: Iterable<number>;
  /** The texts of those recorded strings: an object field that refers to one keeps its text (packing puts the string
   *  back), where a reference to a string neither has is dropped. */
  recorded?: ReadonlyMap<number, string>;
  /** The kinds whose Skin file can't be written (one kept raw): their fields stay in the main file. */
  noSkin?: ReadonlySet<string>;
  /** A field's metadata column and label (the game's metadata); FALLBACK_FIELDS where it gives none. */
  describe?(kind: string, field: string): { field: string; label: string } | undefined;
  /** A game object's name, for a comment on an object that doesn't name itself. */
  baseName?(kind: string, base: string): string | undefined;
  /** The triggers (the tree of map/triggers/, `path` naming it), with the game's TriggerData.txt for the parameters'
   *  types: its StringExt literals move. */
  triggers?: { path: string; doc: TriggerFile; data: Pick<TriggerData, "find"> } | null;
}

/** A text left literal, and why. */
export interface KeptText { where: string; why: string }

export interface MoveTextsResult {
  /** The new war3map.wts, or null when it stays as it is. */
  wts: string | null;
  /** The languages' tables that changed (paths as given): each with the new strings added. */
  locales: { path: string; wts: string }[];
  /** The new war3map.w3i JSON, or null when it stays. */
  info: TextMapInfo | null;
  /** The new trigger file (path as given), or null when it stays. */
  triggers: { path: string; doc: TriggerFile } | null;
  /** The object files that changed (paths as given), with their new JSON. */
  objects: { path: string; doc: TextObjectFile }[];
  /** The new strings' numbers, in order. */
  added: number[];
  /** The numbers of the strings dropped (nothing referred to them). */
  dropped: number[];
  /** Texts that stay literal although their field moves. */
  kept: KeptText[];
}

/** A reference as the World Editor writes it: at least three digits. */
export const stringRef = (n: number) => `TRIGSTR_${String(n).padStart(3, "0")}`;

/** Every string number a text refers to ("TRIGSTR_7", "TRIGSTR_007"). */
export function refsIn(text: string, into = new Set<number>()): Set<number> {
  for (const m of text.matchAll(/TRIGSTR_(\d+)/g)) into.add(Number(m[1]));
  return into;
}

/** A mod with the flag of the set it is in (undefined: the object has no sets). */
interface FlaggedMod { mod: TextMod; flag: number | undefined }
const flaggedMods = (o: TextObject): FlaggedMod[] =>
  (o.sets ? o.sets.flatMap((s) => (s.mods ?? []).map((mod) => ({ mod, flag: s.flag }))) : (o.mods ?? []).map((mod) => ({ mod, flag: undefined })));
const modsOf = (o: TextObject): TextMod[] => flaggedMods(o).map((f) => f.mod);
const keyOf = (o: TextObject) => o.id || o.base;
/** One field of an object: the same field, level and data (and set) in the main and the Skin file is one. */
const modKey = ({ mod, flag }: FlaggedMod) => `${flag ?? 0}/${mod.field}/${mod.level ?? 0}/${mod.data ?? 0}`;
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const norm = (s: string) => s.replace(/\r\n/g, "\n");
/** A field whose text moves: a moved field holding text. */
const movable = (m: TextMod) => MOVED_FIELDS.has(m.field) && (m.type === undefined || m.type === "string") && typeof m.value === "string";

/** The Skin file next to a main object file (`map/war3map.w3u.json` → `map/war3mapSkin.w3u.json`). */
export function skinPathOf(path: string): string {
  const out = path.replace(/(^|[\\/])war3map\./i, "$1war3mapSkin.");
  return out === path ? `${path}.skin` : out;
}

/** The objects' moved fields without their values: the references left once they have moved. */
const withoutMovable = (doc: TextObjectFile) => JSON.stringify(doc, (k, v) => (k === "value" ? undefined : v))
  + JSON.stringify([...(doc.original ?? []), ...(doc.custom ?? [])].flatMap(modsOf).filter((m) => !movable(m)).map((m) => m.value));

/** Removes `drop` from an object, its sets too. */
function removeMods(o: TextObject, drop: ReadonlySet<TextMod>) {
  if (o.sets) for (const s of o.sets) s.mods = (s.mods ?? []).filter((m) => !drop.has(m));
  else if (o.mods) o.mods = o.mods.filter((m) => !drop.has(m));
}

/** Adds `mod` to an object, into the set of `flag` where it has sets. */
function addMod(o: TextObject, mod: TextMod, flag: number | undefined) {
  if (!o.sets && (flag ?? 0) !== 0) { o.sets = [{ flag: 0, mods: o.mods ?? [] }]; delete o.mods; }
  if (o.sets) {
    let set = o.sets.find((s) => (s.flag ?? 0) === (flag ?? 0));
    if (!set) o.sets.push(set = { flag: flag ?? 0, mods: [] });
    (set.mods ??= []).push(mod);
  } else (o.mods ??= []).push(mod);
}

/** See the top. Pure: the inputs are left as they are; the result holds what changed. Throws rather than give a
 *  table that wouldn't read back as written. */
export function moveTexts(input: MoveTextsInput): MoveTextsResult {
  const table = input.wts === null ? null : new StringTable(input.wts);
  const recorded = input.recorded ?? new Map<number, string>();
  /** The text a reference stands for: the table's, else a recorded one's; undefined when neither has it. */
  const textOf = (n: number) => table?.get(n) ?? recorded.get(n);
  const resolve = (v: string) => { const n = StringTable.ref(v); return n === null ? v : (textOf(n) ?? v); };
  const otherTexts = [...input.otherTexts];
  // New numbers go on after the highest string, and after the highest reference and recorded dropped string too: a
  // reference to a string the table lacks would otherwise come to show a new text. Not after an object's moved field's
  // reference: it either stands for a string of the table (or the record) or is dropped (the World Editor's string 50,
  // which the table lacked, didn't count either).
  let next = 1;
  if (table) for (const [n] of table.entries()) next = Math.max(next, n + 1);
  const before = new Set<number>(input.otherRefs ?? []);
  for (const t of otherTexts) refsIn(t, before);
  refsIn(JSON.stringify(input.info ?? null), before);
  for (const f of input.objects) refsIn(withoutMovable(f.doc), before);
  if (input.triggers) refsIn(JSON.stringify(input.triggers.doc), before);
  for (const n of before) next = Math.max(next, n + 1);
  for (const n of input.reserved ?? []) next = Math.max(next, n + 1);
  // And after every number of the languages' tables: a string only one of them has would otherwise show there in place
  // of the new one.
  const locales = input.locales ?? [];
  for (const n of localeNumbers(locales.map((l) => l.wts))) next = Math.max(next, n + 1);
  const blocks: { num: number; text: string; comment: string | null }[] = [];
  const kept: KeptText[] = [];
  /** The text in a new string (no check: the caller made sure it reads back). */
  const add = (text: string, comment: string | null) => {
    const num = next++;
    blocks.push({ num, text, comment });
    return num;
  };
  /** Whether a text stays literal because the game would cut it in the table (noted in `kept`). */
  const cut = (text: string, where: string) => {
    if (!wtsCutLines(text).length) return false;
    kept.push({ where, why: "it has a \"}\", where the game would end the string" });
    return true;
  };
  /** The text's new reference, or null when it stays literal. */
  const take = (value: unknown, comment: string | null, where: string, empty = false): string | null => {
    if (typeof value !== "string" || (value === "" && !empty) || StringTable.ref(value) !== null) return null;
    const text = norm(value);
    return cut(text, where) ? null : stringRef(add(text, comment));
  };

  // Strings are claimed by text (the World Editor's save): a text takes the lowest-numbered string of the table with
  // that text that nothing has claimed yet, else a new one. What else refers to strings (scripts, the triggers, the map's
  // other texts, raw files) holds its strings first; those keep their numbers and aren't claimed by text.
  const claimed = new Set<number>(input.otherRefs ?? []);
  const infoRest = input.info ? { ...input.info, players: undefined, forces: undefined } : null;
  for (const t of otherTexts) refsIn(t, claimed);
  refsIn(JSON.stringify(infoRest), claimed);
  if (input.triggers) refsIn(JSON.stringify(input.triggers.doc), claimed);
  const byText = new Map<string, number[]>();
  for (const [n, v] of [...(table?.entries() ?? [])].sort((a, b) => a[0] - b[0])) {
    const k = norm(v);
    if (!byText.has(k)) byText.set(k, []);
    byText.get(k)!.push(n);
  }
  /** The number of an unclaimed string with this text, claimed now; null when there's none. */
  const claim = (text: string): number | null => {
    const n = byText.get(norm(text))?.find((x) => !claimed.has(x));
    if (n === undefined) return null;
    claimed.add(n);
    return n;
  };
  /** Comments to write on strings of the table that a field claimed. */
  const comments = new Map<number, string | null>();

  // The triggers' StringExt literals first, without comments, empty ones too: trigger by trigger in the file's order, each
  // ECA's parameters (and the calls in them, depth first) before its children.
  let triggers: { path: string; doc: TriggerFile } | null = null;
  if (input.triggers) {
    const { path, data } = input.triggers;
    const doc = structuredClone(input.triggers.doc);
    let changed = false;
    const param = (p: Param, type: string, where: string) => {
      if (p.type === LITERAL && type === "StringExt") {
        const ref = take(p.value, null, where, true);
        if (ref) { p.value = ref; changed = true; }
      }
      if (p.call) {
        const args = data.find(p.call.kind, p.call.name)?.args ?? [];
        p.call.params.forEach((q, k) => param(q, args[k] ?? "", `${where} > ${p.call!.name}`));
      }
      if (p.index) param(p.index, "integer", where);
    };
    const eca = (e: Eca, where: string) => {
      const args = data.find(e.kind, e.name)?.args ?? [];
      e.params.forEach((p, k) => param(p, args[k] ?? "", `${where}: ${e.name}`));
      for (const c of e.children ?? []) eca(c, where);
    };
    for (const item of doc.items) {
      if ("ecas" in item) for (const e of item.ecas ?? []) eca(e, `${path}: ${oneLine(item.name)}`);
    }
    if (changed) triggers = { path, doc };
  }

  // The players' and forces' names, without comments: a reference keeps its string (and claims it, so no object takes
  // it: the World Editor's "Player 1"), a literal takes an unclaimed string with its text or a new one.
  let info: TextMapInfo | null = null;
  if (input.info) {
    const copy = structuredClone(input.info);
    let changed = false;
    const named = (o: { name?: unknown }, where: string) => {
      if (typeof o.name !== "string" || o.name === "") return;
      const n = StringTable.ref(o.name);
      if (n !== null) { claimed.add(n); return; }
      const reused = claim(o.name);
      const ref = reused !== null ? stringRef(reused) : take(o.name, null, where);
      if (ref) { o.name = ref; changed = true; }
    };
    copy.players?.forEach((p, i) => named(p, `player ${i + 1}'s name`));
    copy.forces?.forEach((f, i) => named(f, `force ${i + 1}'s name`));
    if (changed) info = copy;
  }

  // The object files, kind by kind: the game's objects, then the map's own, in the main file's order (then the objects
  // only the Skin file has), each with its main file's fields and then its Skin file's. A field both files have is the
  // Skin file's, in the main one's place (as the World Editor reads them); the main one's is lost. Every moved field
  // ends up in the Skin file: its text claimed by text (a reference stands for its string's text; one to a string
  // neither the table nor the record has is dropped from both files), an empty text or one the game would cut literal.
  type Copy = MoveTextsInput["objects"][number] & { changed: boolean; created?: boolean };
  const copies: Copy[] = input.objects.map((f) => ({ ...f, doc: structuredClone(f.doc), changed: false }));
  for (const kind of OBJECT_KINDS) {
    const mainFile = copies.find((f) => f.kind === kind && !f.skin);
    let skinFile = copies.find((f) => f.kind === kind && f.skin);
    if (!mainFile && !skinFile) continue;
    const intoSkin = !input.noSkin?.has(kind);
    for (const list of ["original", "custom"] as const) {
      // Pairs: the n-th object of an id in the main file goes with the n-th of that id in the Skin file.
      const skinObjects = skinFile?.doc[list] ?? [];
      const used = new Set<TextObject>();
      const pairs: { main?: TextObject; skin?: TextObject }[] = [];
      for (const o of mainFile?.doc[list] ?? []) {
        const s = skinObjects.find((x) => !used.has(x) && keyOf(x) === keyOf(o));
        if (s) used.add(s);
        pairs.push({ main: o, skin: s });
      }
      for (const s of skinObjects) if (!used.has(s)) pairs.push({ skin: s });
      for (const pair of pairs) {
        const first = (pair.main ?? pair.skin)!;
        const k = keyOf(first);
        const mainMods = pair.main ? flaggedMods(pair.main).filter((f) => movable(f.mod)) : [];
        const skinMods = pair.skin ? flaggedMods(pair.skin).filter((f) => movable(f.mod)) : [];
        if (!mainMods.length && !skinMods.length) continue;
        // The fields as the World Editor reads them: the main file's, a Skin one in its place, then the Skin file's own.
        const skinByKey = new Map(skinMods.map((f) => [modKey(f), f]));
        const merged: (FlaggedMod & { fromSkin: boolean })[] = [];
        const taken = new Set<FlaggedMod>();
        for (const f of mainMods) {
          const s = skinByKey.get(modKey(f));
          if (s && !taken.has(s)) { taken.add(s); merged.push({ ...s, fromSkin: true }); } else if (!s) merged.push({ ...f, fromSkin: false });
        }
        for (const s of skinMods) if (!taken.has(s)) merged.push({ ...s, fromSkin: true });
        const nameField = NAME_FIELD[kind];
        const named = nameField === undefined ? undefined
          : merged.find((f) => f.mod.field === nameField && f.mod.value !== "")?.mod;
        const name = oneLine(named ? norm(resolve(named.value as string)) : (input.baseName?.(kind, first.base) ?? first.base));
        // Moved, the main object loses its moved fields; where they go depends on the Skin file.
        const drop = new Set<TextMod>([...mainMods.map((f) => f.mod), ...skinMods.map((f) => f.mod)]);
        /** Each field read, with its new form (`src`: as it was); a dropped one has none. */
        const out: { src: (typeof merged)[number]; mod: TextMod }[] = [];
        for (const f of merged) {
          const m = f.mod, value = m.value as string;
          const where = `${(f.fromSkin ? skinFile : mainFile)!.path}: ${k} ${m.field}${m.level ? ` level ${m.level}` : ""}`;
          const about = input.describe?.(kind, m.field) ?? FALLBACK_FIELDS[m.field] ?? { field: m.field, label: m.field };
          const comment = `${KIND_LABELS[kind]}: ${k} (${name}), ${oneLine(about.field)} (${oneLine(about.label)})`;
          let text = value;
          const n = StringTable.ref(value);
          if (n !== null) {
            const t = textOf(n);
            if (t === undefined) continue; // a reference to a string that isn't there: gone
            text = t;
          }
          text = norm(text);
          let moved: string = value;
          if (text !== "" && !cut(text, where)) {
            const reused = claim(text);
            if (reused !== null) comments.set(reused, comment);
            moved = stringRef(reused ?? add(text, comment));
          } else if (n !== null) moved = text; // a reference to an empty string: the empty text, literal
          out.push({ src: f, mod: moved === value ? m : { ...m, value: moved } });
        }
        /** A field's new form, by the field as it was; none: it goes. */
        const after = new Map(out.map((o) => [o.src.mod, o.mod]));
        const fix = (o: TextObject, own: ReadonlySet<TextMod>) => {
          const one = (mods: TextMod[]) => mods.flatMap((m) => (!own.has(m) ? [m] : after.has(m) ? [after.get(m)!] : []));
          if (o.sets) for (const s of o.sets) s.mods = one(s.mods ?? []);
          else if (o.mods) o.mods = one(o.mods);
        };
        if (!intoSkin) {
          // No Skin file to write: each field stays in its file (the main one's that the Skin file's hides goes).
          if (pair.main) fix(pair.main, new Set(mainMods.map((f) => f.mod)));
          if (pair.skin) fix(pair.skin, new Set(skinMods.map((f) => f.mod)));
        } else {
          if (pair.main) removeMods(pair.main, drop);
          let target = pair.skin;
          if (!target && out.length) {
            if (!skinFile) {
              const from = mainFile!;
              skinFile = { path: skinPathOf(from.path), kind, skin: true, changed: true, created: true,
                doc: { ...(from.doc.format !== undefined ? { format: from.doc.format } : {}), ...(from.doc.version !== undefined ? { version: from.doc.version } : {}), original: [], custom: [] } };
              copies.push(skinFile);
            }
            const { mods: _m, sets: _s, ...head } = pair.main!;
            target = { ...structuredClone(head) } as TextObject;
            if (pair.main!.sets) target.sets = []; else target.mods = [];
            (skinFile.doc[list] ??= []).push(target);
          }
          if (target) {
            // The moved fields in the order they are read (the World Editor's Skin file), after the Skin object's others.
            removeMods(target, new Set(skinMods.map((f) => f.mod)));
            for (const o of out) addMod(target, o.mod, o.src.flag);
          }
        }
      }
    }
    for (const f of [mainFile, skinFile]) if (f) f.changed = f.created || JSON.stringify(f.doc) !== JSON.stringify(input.objects.find((x) => x.path === f.path)?.doc);
  }

  // What still refers to strings: the files as they are after the move.
  const refs = new Set<number>(input.otherRefs ?? []);
  for (const t of otherTexts) refsIn(t, refs);
  refsIn(JSON.stringify(info ?? input.info ?? null), refs);
  for (const f of copies) refsIn(JSON.stringify(f.doc), refs);
  if (input.triggers) refsIn(JSON.stringify((triggers ?? input.triggers).doc), refs);
  const dropped = table ? [...table.entries()].map(([n]) => n).filter((n) => !refs.has(n)) : [];
  const droppedSet = new Set(dropped);

  let wts: string | null = null;
  // The strings of the table a field claimed get the World Editor's comment, in place of their own.
  const recommented = input.wts === null ? null : setStringComments(input.wts, comments, wtsEol(input.wts));
  if (blocks.length || dropped.length || recommented !== input.wts) {
    const base = recommented ?? "﻿";
    const out = appendStrings(removeStrings(base, droppedSet), blocks, wtsEol(input.wts));
    // Read back: every new string whole, every old one but the dropped as it was.
    const back = new StringTable(out);
    for (const b of blocks) {
      if (back.get(b.num)?.replace(/\r\n/g, "\n") !== b.text) throw new Error(`string ${b.num} wouldn't read back as written; nothing was changed.`);
    }
    if (table) {
      for (const [n, v] of table.entries()) {
        if (!droppedSet.has(n) && back.get(n) !== v) throw new Error(`string ${n} wouldn't stay as it is; nothing was changed.`);
      }
    }
    wts = out;
  }
  // The languages' tables: the new strings added, nothing dropped (each keeps its translations).
  const localeOut: { path: string; wts: string }[] = [];
  if (blocks.length) {
    for (const l of locales) localeOut.push({ path: l.path, wts: addLocaleStrings(l.path, l.wts, blocks) });
  }
  return {
    wts, locales: localeOut, info, triggers,
    objects: copies.filter((f) => f.changed).map((f) => ({ path: f.path, doc: f.doc })),
    added: blocks.map((b) => b.num), dropped, kept,
  };
}
