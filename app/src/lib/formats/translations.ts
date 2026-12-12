// The Translation Table's model (builtin/translation-table): a map's string tables side by side, one row per string
// number, a column for war3map.wts and one per language's table (`map/_Locales/deDE.w3mod/war3map.wts`, see
// localewts.ts), with the marks a translator looks for: a translation missing, one the same as the main text, one whose
// colour codes or field references differ from the main text's (the usual translation mistake), and a string nothing
// in the map refers to. Plus the CSV a translator edits (number, main text, translation) and what importing one would
// change. Pure: the editor reads and writes the files, through the same write path as the other editors of war3map.wts.

import { toArchiveName } from "./archivepath";
import { StringTable, wtsCutLines } from "./wts";

/** The languages the game knows, by the locale folder's name (`_Locales\deDE.w3mod`), with the name the game gives
 *  each in its language menu. */
export const GAME_LOCALES: readonly { id: string; name: string }[] = [
  { id: "deDE", name: "Deutsch" },
  { id: "enUS", name: "English (US)" },
  { id: "esES", name: "Español (EU)" },
  { id: "esMX", name: "Español (AL)" },
  { id: "frFR", name: "Français" },
  { id: "itIT", name: "Italiano" },
  { id: "jaJP", name: "日本語" },
  { id: "koKR", name: "한국어" },
  { id: "plPL", name: "Polski" },
  { id: "ptBR", name: "Português (BR)" },
  { id: "ruRU", name: "Русский" },
  { id: "thTH", name: "ไทย" },
  { id: "zhCN", name: "简体中文" },
  { id: "zhTW", name: "繁體中文" },
];

/** The language tables a map holds (`paths`: the project's files), in either form localeOfTable reads. */
export const localeTablePaths = (paths: Iterable<string>): string[] => [...paths].filter((p) => localeOfTable(p) !== null);

/** The game's name for a locale folder's name (any case), or null for one it doesn't know. */
export function localeName(locale: string): string | null {
  return GAME_LOCALES.find((l) => l.id.toLowerCase() === locale.toLowerCase())?.name ?? null;
}

/** The locale of a language's table by its project path (`map/_Locales/deDE.w3mod/war3map.wts` → "deDE", either
 *  slash), also where unpack escaped the archive name's `/` into one file (`map/_Locales%2FdeDE.w3mod%2Fwar3map.wts`:
 *  Blizzard's maps store their tables so); null for another path. */
export function localeOfTable(path: string): string | null {
  const p = path.replace(/\\/g, "/");
  if (!/^map\//i.test(p)) return null;
  return /^_locales\/([^/]+)\.w3mod\/war3map\.wts$/i.exec(toArchiveName(p.slice(4)).replace(/\\/g, "/"))?.[1] ?? null;
}

/** Where a new language's table goes in the project: the archive name `_Locales\<locale>.w3mod\war3map.wts`, as the
 *  game's maps hold theirs and pack packs it. */
export const localeTablePath = (locale: string) => `map/_Locales/${locale}.w3mod/war3map.wts`;

/** Whether a name is a locale folder's name the game could read (four letters, as `deDE`). */
export const isLocaleId = (s: string) => /^[a-z]{2}[A-Z]{2}$/.test(s);

const norm = (s: string) => s.replace(/\r\n/g, "\n");

/** The colour codes (`|cAARRGGBB` by its colour, the game ignores the alpha; `|r`) and field references
 *  (`<A000,DataA1>`, `<A000,DataA1,%>`) of a text, sorted: what a translation must keep, whatever order its words take. */
export function codeTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\|c[0-9a-f]{2}([0-9a-f]{6})|\|r|<([A-Za-z0-9]{4}),([A-Za-z][A-Za-z0-9_]*)(,%)?>/gi)) {
    if (m[1]) out.push(`|c${m[1].toLowerCase()}`);
    else if (m[2]) out.push(`<${m[2]},${m[3]}${m[4] ?? ""}>`);
    else out.push("|r");
  }
  return out.sort();
}

/** Whether a translation's colour codes or field references differ from the main text's. */
export function codesDiffer(main: string, translation: string): boolean {
  const a = codeTokens(main), b = codeTokens(translation);
  return a.length !== b.length || a.some((t, i) => t !== b[i]);
}

/** One string number across the tables. */
export interface TranslationRow {
  num: number;
  /** Its text in war3map.wts; undefined: war3map.wts hasn't the number (a language's own string). */
  main: string | undefined;
  /** Its text in each language's table, in the order of the tables; undefined: that table hasn't it. */
  texts: (string | undefined)[];
  /** Per language: war3map.wts has it and the language's table doesn't. */
  missing: boolean[];
  /** Per language: the translation is the main text (line ends aside). */
  same: boolean[];
  /** Per language: the translation's colour codes or field references differ from the main text's. */
  codes: boolean[];
  /** Nothing in the map refers to it (a save of the World Editor would drop it); null: not known. */
  unused: boolean | null;
}

/** A table's strings: its file's text, or its strings by number (as an editor shows them, typed texts included). */
export type Strings = string | ReadonlyMap<number, string>;
const asMap = (t: Strings): ReadonlyMap<number, string> => (typeof t === "string" ? new Map(new StringTable(t).entries()) : t);

/** The rows of the tables: every number any of them has, ascending. `main`: war3map.wts (null: there's none),
 *  `locales`: the languages' tables, `refs`: every number the map refers to (null: not known, nothing is called
 *  unused). */
export function translationRows(main: Strings | null, locales: readonly Strings[], refs: ReadonlySet<number> | null): TranslationRow[] {
  const m = asMap(main ?? ""), ls = locales.map(asMap);
  const nums = new Set<number>();
  for (const t of [m, ...ls]) for (const n of t.keys()) nums.add(n);
  return [...nums].sort((a, b) => a - b).map((num) => {
    const mainText = m.get(num);
    const texts = ls.map((t) => t.get(num));
    return {
      num, main: mainText, texts,
      missing: texts.map((t) => mainText !== undefined && t === undefined),
      same: texts.map((t) => mainText !== undefined && t !== undefined && norm(t) === norm(mainText)),
      codes: texts.map((t) => mainText !== undefined && t !== undefined && codesDiffer(mainText, t)),
      unused: refs ? !refs.has(num) : null,
    };
  });
}

/** What the table shows: every row, or those marked for one language (missing, same as main, codes differing), or the
 *  unused ones. */
export type RowFilter = { kind: "all" } | { kind: "missing" | "same" | "codes"; locale: number } | { kind: "unused" };

/** The rows a filter and a search (in the number, any text, case aside) let through. */
export function filterRows(rows: readonly TranslationRow[], filter: RowFilter, search = ""): TranslationRow[] {
  const q = search.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter.kind === "missing" || filter.kind === "same" || filter.kind === "codes") { if (!r[filter.kind][filter.locale]) return false; }
    else if (filter.kind === "unused" && r.unused !== true) return false;
    if (!q) return true;
    return String(r.num) === q || [r.main, ...r.texts].some((t) => t !== undefined && t.toLowerCase().includes(q));
  });
}

/** Per language: how many strings are missing, the same as the main text, with differing codes. */
export function markCounts(rows: readonly TranslationRow[], locales: number): { missing: number; same: number; codes: number }[] {
  const out = Array.from({ length: locales }, () => ({ missing: 0, same: 0, codes: 0 }));
  for (const r of rows) {
    for (let i = 0; i < locales; i++) {
      if (r.missing[i]) out[i].missing++;
      if (r.same[i]) out[i].same++;
      if (r.codes[i]) out[i].codes++;
    }
  }
  return out;
}

/** A row's text as the table sorts it: the main text, or a language's (-1: the number). */
export type SortColumn = { by: "num" } | { by: "main" } | { by: "locale"; index: number } | { by: "usage" };

/** The rows sorted (stable; a missing text sorts last). `usage`: what a row's usage column says, for `by: "usage"`. */
export function sortRows(rows: readonly TranslationRow[], col: SortColumn, descending: boolean, usage: (r: TranslationRow) => string = () => ""): TranslationRow[] {
  const key = (r: TranslationRow): string | number | undefined =>
    col.by === "num" ? r.num : col.by === "main" ? r.main : col.by === "usage" ? usage(r) || undefined : r.texts[col.index];
  const out = rows.map((r, i) => ({ r, i, k: key(r) }));
  out.sort((a, b) => {
    if (a.k === undefined || b.k === undefined) return a.k === b.k ? a.i - b.i : a.k === undefined ? 1 : -1;
    const c = typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : String(a.k).localeCompare(String(b.k));
    return (descending ? -c : c) || a.i - b.i;
  });
  return out.map((x) => x.r);
}

// ---- CSV ------------------------------------------------------------------------------------------------------------

/** A CSV field: quoted when it holds a quote, a comma or a line end (quotes doubled). */
const csvField = (s: string) => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s);

/** One language as a CSV a translator edits: a header, then number, main text, translation, a row per string of
 *  war3map.wts (a missing translation empty). Line ends inside a text are "\n", rows end in "\r\n", a byte order mark
 *  first (spreadsheets read it as UTF-8). */
export function exportCsv(rows: readonly TranslationRow[], locale: number): string {
  const lines = ["number,main,translation"];
  for (const r of rows) {
    if (r.main === undefined) continue;
    lines.push([String(r.num), norm(r.main), norm(r.texts[locale] ?? "")].map(csvField).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** The records of a CSV (RFC 4180: quoted fields may hold commas, quotes doubled and line ends; rows end in "\n" or
 *  "\r\n"), each with the line it starts on. A byte order mark first is skipped; a blank line is no record. Throws for a
 *  quote left open or text after a closing quote. */
export function parseCsv(text: string): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0, line = 1;
  while (i < text.length) {
    const start = line, cells: string[] = [];
    for (;;) {
      let cell = "";
      if (text[i] === "\"") {
        const open = line;
        i++;
        for (;;) {
          if (i >= text.length) throw new Error(`line ${open}: a quote is opened and never closed.`);
          const c = text[i];
          if (c === "\"") {
            if (text[i + 1] === "\"") { cell += "\""; i += 2; continue; }
            i++;
            break;
          }
          if (c === "\n") line++;
          cell += c;
          i++;
        }
        if (i < text.length && text[i] !== "," && text[i] !== "\n" && !(text[i] === "\r" && text[i + 1] === "\n")) {
          throw new Error(`line ${line}: text after a closing quote.`);
        }
        cell = cell.replace(/\r\n/g, "\n");
      } else {
        while (i < text.length && text[i] !== "," && text[i] !== "\n" && !(text[i] === "\r" && text[i + 1] === "\n")) cell += text[i++];
      }
      cells.push(cell);
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "\r") i++;
      if (text[i] === "\n") { i++; line++; }
      break;
    }
    if (!(cells.length === 1 && cells[0] === "")) out.push({ line: start, cells });
  }
  return out;
}

/** What importing a CSV into a language's table would do. */
export interface CsvImport {
  /** The strings whose translation changes: `before` undefined when the table hasn't the number yet (it is added). */
  changes: { num: number; before: string | undefined; after: string; mainChanged: boolean }[];
  /** Rows whose translation is the table's already. */
  unchanged: number;
  /** Rows with no translation (an empty cell): nothing is done with them. */
  empty: number;
  /** Rows that aren't taken, and why. */
  refused: { line: number; num: number | null; why: string }[];
}

/** What importing `csv` (exportCsv's columns: number, main text, translation; a header row is skipped) into the
 *  language's table `table` would change, against war3map.wts `main`. Refused: a number war3map.wts and the table
 *  haven't, a number twice, a row that isn't number + main + translation, a translation the game would cut (a `}`).
 *  `mainChanged`: the CSV's main text isn't war3map.wts's now (the main text changed since the export). Throws for a
 *  CSV that can't be read. */
export function importCsv(csv: string, main: Strings | null, table: Strings): CsvImport {
  const m = asMap(main ?? ""), t = asMap(table);
  const out: CsvImport = { changes: [], unchanged: 0, empty: 0, refused: [] };
  const seen = new Set<number>();
  const records = parseCsv(csv);
  records.forEach((rec, i) => {
    const first = rec.cells[0]?.trim() ?? "";
    if (i === 0 && !/^\d+$/.test(first)) return; // the header
    if (!/^\d+$/.test(first) || !Number.isSafeInteger(Number(first))) { out.refused.push({ line: rec.line, num: null, why: `"${first.slice(0, 20)}" isn't a string number` }); return; }
    const num = Number(first);
    if (rec.cells.length !== 3) { out.refused.push({ line: rec.line, num, why: `${rec.cells.length} columns, not 3 (number, main, translation)` }); return; }
    if (seen.has(num)) { out.refused.push({ line: rec.line, num, why: "the number is in the file twice" }); return; }
    seen.add(num);
    if (!m.has(num) && !t.has(num)) { out.refused.push({ line: rec.line, num, why: "the map has no string of this number" }); return; }
    const after = rec.cells[2];
    if (after === "") { out.empty++; return; }
    const cut = wtsCutLines(after);
    if (cut.length) { out.refused.push({ line: rec.line, num, why: `the translation has a "}" (line ${cut.join(", ")} of its text), where the game would cut it` }); return; }
    const before = t.get(num);
    if (before !== undefined && norm(before) === after) { out.unchanged++; return; }
    const mainNow = m.get(num);
    out.changes.push({ num, before, after, mainChanged: mainNow !== undefined && norm(mainNow) !== rec.cells[1] });
  });
  return out;
}
