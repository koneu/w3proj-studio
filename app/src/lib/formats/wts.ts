// war3map.wts (trigger strings): `STRING <n> [// comment] { text }`.
// Edits replace only the text of changed blocks, so the rest of the file
// (comments, order, line endings) stays byte-identical.
//
// A table's text is its bytes as lossless.ts reads them (readWts, writeWts): a table in an old map's code page (not
// UTF-8) keeps those bytes as private-use characters and can be edited all the same. Every character of the format
// itself (STRING, digits, spaces, braces, `//`, line ends) is ASCII, which lossless keeps as it is, so blocks are found
// where they are in the bytes, as crates/w3proj/src/wts.rs finds them.

import { decodeLossless, encodeLossless } from "./lossless";

/** A string table's text from its bytes (any bytes: see the top); `wtsBytes` gives the same bytes back. */
export const wtsText = (bytes: Uint8Array): string => decodeLossless(bytes);

/** The bytes of a string table's text (one from `wtsText`, edited or not). */
export const wtsBytes = (text: string): Uint8Array => encodeLossless(text);

/** Whether a file is a string table, to be read with `readWts`. */
export const isWtsPath = (path: string): boolean => /\.wts$/i.test(path);

/** Reads a string table (war3map.wts, war3campaign.wts, a language's copy) as text, whatever its encoding. Rejects as
 *  `io.readBytes` does (a missing file: not found). */
export async function readWts(io: { readBytes(path: string): Promise<Uint8Array> }, path: string): Promise<string> {
  return wtsText(await io.readBytes(path));
}

/** Writes a string table's text as `readWts` read it: its own bytes where it isn't UTF-8. */
export function writeWts<T>(io: { writeBytes(path: string, bytes: Uint8Array): Promise<T> }, path: string, text: string): Promise<T> {
  return io.writeBytes(path, wtsBytes(text));
}

/** Files read as lossless text: string tables, and the map script, which holds their strings (lib/script/guard
 *  readScriptFile). */
export const isLosslessPath = (path: string): boolean => isWtsPath(path) || /(^|[\\/])war3map\.(j|lua)$/i.test(path);

/** Any text file of a project, a string table or the map script read as `readWts` reads (for what edits any file: the
 *  MCP edit log). */
export function readTextFile(io: { readText(path: string): Promise<string>; readBytes(path: string): Promise<Uint8Array> }, path: string): Promise<string> {
  return isLosslessPath(path) ? readWts(io, path) : io.readText(path);
}

/** Writes what `readTextFile` read. */
export async function writeTextFile(io: { writeText(path: string, text: string): Promise<unknown>; writeBytes(path: string, bytes: Uint8Array): Promise<unknown> },
  path: string, text: string): Promise<void> {
  await (isLosslessPath(path) ? writeWts(io, path, text) : io.writeText(path, text));
}

/** A header `STRING <digits> [// …\n]* {` + `\r*\n`: where it starts, where its digits are, its number, where its
 *  text starts. */
interface Header { at: number; digits: number; digitsEnd: number; num: number; end: number }

/** JavaScript's `\s` (all of it lies in the Basic Multilingual Plane, so one UTF-16 unit each). */
function isSpace(c: number): boolean {
  return c === 0x20 || (c >= 0x09 && c <= 0x0d) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
    || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
}

/** The parser's searches over one text, read by hand rather than by regex:
 *    header:   /STRING\s+(\d+)\s*(?:\/\/[^\n]*\n\s*)*\{\r*\n/
 *    close:    /(?:\r?\n)?(?<!\\)\}/  (the first `}` without a `\` right before it, anywhere: see findClose)
 *  but a run of `//` lines is read once however many header searches meet it (every `STRING` inside the run starts
 *  one; a regex read the rest of the run for each, quadratic time). The Rust port (crates/w3proj/src/wts.rs) is
 *  the same reader. */
export class WtsReader {
  /** Start of a `//` line (as the header's comment group meets it) → where the run of them ends. */
  private runs = new Map<number, number>();

  constructor(private text: string) {}

  private skipSpace(at: number): number {
    const t = this.text;
    while (at < t.length && isSpace(t.charCodeAt(at))) at++;
    return at;
  }

  /** `(?:\/\/[^\n]*\n\s*)*` from `at`: where it ends. */
  private comments(at: number): number {
    const t = this.text;
    const seen: number[] = [];
    let p = at, end: number;
    for (;;) {
      const known = this.runs.get(p);
      if (known !== undefined) { end = known; break; }
      if (!t.startsWith("//", p)) { end = p; break; }
      const nl = t.indexOf("\n", p + 2);
      if (nl < 0) { end = p; break; }
      seen.push(p);
      p = this.skipSpace(nl + 1);
    }
    for (const s of seen) this.runs.set(s, end);
    return end;
  }

  /** The header pattern anchored at `at`. */
  headerAt(at: number): Header | null {
    const t = this.text;
    if (!t.startsWith("STRING", at)) return null;
    const digits = this.skipSpace(at + 6);
    if (digits === at + 6) return null;
    let digitsEnd = digits;
    while (digitsEnd < t.length && t.charCodeAt(digitsEnd) >= 0x30 && t.charCodeAt(digitsEnd) <= 0x39) digitsEnd++;
    if (digitsEnd === digits) return null;
    const p = this.comments(this.skipSpace(digitsEnd));
    if (t.charCodeAt(p) !== 0x7b) return null; // {
    // `\r*\n`: a stray carriage return before the line feed (`{\r\r\n`) still ends the header line, as the game reads it
    let q = p + 1;
    while (t.charCodeAt(q) === 0x0d) q++;
    if (t.charCodeAt(q) !== 0x0a) return null;
    return { at, digits, digitsEnd, num: Number(t.slice(digits, digitsEnd)), end: q + 1 };
  }

  /** The first header from `from`. */
  findHeader(from: number): Header | null {
    for (let i = this.text.indexOf("STRING", from); i >= 0; i = this.text.indexOf("STRING", i + 1)) {
      const h = this.headerAt(i);
      if (h) return h;
    }
    return null;
  }

  /** Where the text that starts at `from` ends, as the World Editor reads it (we-drive, 2026-11-15, map 24's texts and
   *  variants saved again by the editor): at the first `}` that has no `\` right before it, wherever it is in a line
   *  ("Name ends }" is "Name ends ", " }" on a line of its own ends the text too, a header in between doesn't stop it).
   *  The line end right before that `}` isn't part of the text. `index`: where the text ends; `brace`: the `}`; `end`:
   *  after it. A `\}` stays in the text, backslash and all. `{` means nothing. */
  findClose(from: number): { index: number; brace: number; end: number } | null {
    const t = this.text;
    let i = t.indexOf("}", from);
    while (i > 0 && t.charCodeAt(i - 1) === 0x5c) i = t.indexOf("}", i + 1); // `\}`
    if (i < 0) return null;
    let index = i;
    if (index > from && t.charCodeAt(index - 1) === 0x0a) {
      index--;
      if (index > from && t.charCodeAt(index - 1) === 0x0d) index--;
    }
    return { index, brace: i, end: i + 1 };
  }
}

/** One `STRING n { text }` block: `text.slice(from, to)` is the text, `text.slice(to, end)` what closes it (a line end
 *  and the `}`, or the `}` alone when it doesn't start a line); `head` its header. */
interface Block { head: Header; num: number; from: number; to: number; end: number; lineEnd: boolean }

/** The blocks of a file, as the World Editor reads them: a block's text ends at its first `}` that has no `\` right
 *  before it (WtsReader.findClose), and what follows up to the next header is read by nothing. A last block without
 *  such a `}` stays unread. */
function scan(text: string, r = new WtsReader(text)): Block[] {
  const blocks: Block[] = [];
  let pos = 0;
  for (;;) {
    const h = r.findHeader(pos);
    if (!h) return blocks;
    const c = r.findClose(h.end);
    if (!c) return blocks;
    blocks.push({ head: h, num: h.num, from: h.end, to: c.index, end: c.end, lineEnd: c.index < c.brace });
    pos = c.end;
  }
}

/** A string whose text the game would cut: its number and the lines (1-based) where it would end. */
export interface WtsCut { num: number; lines: number[] }

/** The lines (1-based) of a string's text that hold a `}` the string would end at when the file is read again: any
 *  `}` without a `\` right before it, wherever it is in its line. The World Editor reads a string up to there and drops
 *  the rest ("Name ends }" comes back "Name ends ", a " }" line ends the string too: we-drive, 2026-11-15), the game
 *  showed map 24's name and description without their " }" (user, 2026-11-15), and the World Editor itself writes such
 *  a text unchanged when it is typed: there is no way to keep a `}` in war3map.wts. Empty: safe. */
export function wtsCutLines(value: string): number[] {
  const lines = value.split(/\r?\n/);
  const out: number[] = [];
  lines.forEach((l, i) => { if (/(^|[^\\])\}/.test(l)) out.push(i + 1); });
  if (out.length) return out;
  const norm = value.replace(/\r\n/g, "\n");
  // Read back as a file with either line end writes it (the control for anything the line check misses). A text
  // ending in a lone `\r` loses that `\r` to the `\r\n}` of a file with `\n` line ends (the close takes it): nothing
  // is cut, so that isn't refused.
  for (const eol of ["\n", "\r\n"]) {
    const want = norm.replace(/\n/g, eol);
    const back = new StringTable(`STRING 1${eol}{${eol}${want}${eol}}${eol}`).get(1);
    if (back === want || (eol === "\n" && back !== undefined && `${back}\r` === want)) continue;
    return [Math.min(lines.length, (back ?? "").split("\n").length)];
  }
  return [];
}

/** The strings among `values` whose text would be cut (see wtsCutLines). */
export function wtsCuts(values: Iterable<[number, string]>): WtsCut[] {
  const out: WtsCut[] = [];
  for (const [num, text] of values) {
    const lines = wtsCutLines(text);
    if (lines.length) out.push({ num, lines });
  }
  return out.sort((a, b) => a.num - b.num);
}

/** What's wrong with the strings, for a refusal. */
export function wtsCutMessage(cuts: WtsCut[]): string {
  const which = cuts.map((c) => `string ${c.num} (line ${c.lines.join(", ")})`).join(", ");
  return `${cuts.length === 1 ? "A text has" : `${cuts.length} texts have`} a "}": ${which}. `
    + "The game ends a text of the string table at its first \"}\" and drops the \"}\" and everything after it, and there is no "
    + "way to keep one there. Remove the \"}\" or use another character.";
}

/** Thrown instead of writing a string the game would cut. */
export class WtsCutError extends Error {
  constructor(public cuts: WtsCut[], prefix = "Not saved: ") {
    super(prefix + wtsCutMessage(cuts));
    this.name = "WtsCutError";
  }
}

/** Text outside every string of a war3map.wts as written by hand: what follows a block's end before the next
 *  header, other than blank and `//` lines. A `}` typed inside a text ends the string there, and the
 *  rest of the text lands out here, where nothing reads it. Lines are 1-based. */
export function wtsStrayLines(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let line = 1, counted = 0; // line of text[counted]
  const lineAt = (i: number) => { for (; counted < i; counted++) if (text.charCodeAt(counted) === 10) line++; return line; };
  const r = new WtsReader(text);
  for (const b of scan(text, r)) {
    // the gap ends at the next header (the next block's, or one this parser couldn't close)
    const h = r.findHeader(b.end);
    const gap = text.slice(b.end, h ? h.at : text.length);
    let at = b.end;
    for (const l of gap.split("\n")) {
      const t = l.trim();
      if (t && !t.startsWith("//")) out.push({ line: lineAt(at), text: t });
      at += l.length + 1;
    }
  }
  return out;
}

export class StringTable {
  private values = new Map<number, string>();
  private changed = new Set<number>();

  constructor(private text: string) {
    for (const b of scan(text)) this.values.set(b.num, text.slice(b.from, b.to));
  }

  /** "TRIGSTR_003" / "TRIGSTR_3" → 3, anything else → null. */
  static ref(value: string): number | null {
    const m = /^TRIGSTR_(\d+)$/.exec(value);
    return m ? Number(m[1]) : null;
  }

  has(n: number) {
    return this.values.has(n);
  }

  get(n: number): string | undefined {
    return this.values.get(n);
  }

  entries(): IterableIterator<[number, string]> {
    return this.values.entries();
  }

  /** The text behind a "TRIGSTR_n" value; other values are returned as they are. */
  resolve(value: string): string {
    const n = StringTable.ref(value);
    return n === null ? value : this.values.get(n) ?? value;
  }

  /** Changes a string the table has. A number it lacks is ignored (serialize rewrites blocks, it adds none: a new string
   *  goes in with appendStrings), so the table isn't dirty with a string no save would write. */
  set(n: number, value: string) {
    if (!this.values.has(n) || this.values.get(n) === value) return;
    this.values.set(n, value);
    this.changed.add(n);
  }

  get dirty() {
    return this.changed.size > 0;
  }

  /** The changed strings whose text the game would cut (see wtsCutLines): serialize refuses them. */
  cuts(): WtsCut[] {
    return wtsCuts([...this.changed].filter((n) => this.values.has(n)).map((n) => [n, this.values.get(n)!] as [number, string]));
  }

  /** The file with changed blocks rewritten. Every write of the string table goes through here, so a
   *  changed text the game would cut is refused (WtsCutError) rather than written and silently cut. */
  serialize(): string {
    const cuts = this.cuts();
    if (cuts.length) throw new WtsCutError(cuts);
    const eol = this.text.includes("\r\n") ? "\r\n" : "\n";
    let out = "", at = 0;
    for (const b of scan(this.text)) {
      if (!this.changed.has(b.num)) continue;
      // an unchanged block stays as it is; a changed one whose `}` didn't start a line gets a line end before it (what
      // followed the `}` stays: nothing reads it)
      out += this.text.slice(at, b.from) + this.values.get(b.num)!.replace(/\r?\n/g, eol);
      at = b.to;
      if (!b.lineEnd) out += eol;
    }
    return out + this.text.slice(at);
  }

  markSaved() {
    this.text = this.serialize();
    this.changed.clear();
  }

  /** Reloads the table from `text` (e.g. the file as saved, with other editors' strings). */
  rebase(text: string) {
    this.text = text;
    this.values.clear();
    this.changed.clear();
    for (const b of scan(text)) this.values.set(b.num, text.slice(b.from, b.to));
  }

  /** The file to save when several editors edit it: `current` (the file on disk now, possibly
   *  saved by another editor meanwhile) with only the strings that `edited` changed compared
   *  with `base` (the file as that editor read or last saved it). Writing `edited` as a whole
   *  would undo the other editors' saved strings. */
  static merge(base: string, edited: StringTable, current: string): string {
    const before = new StringTable(base);
    const out = new StringTable(current);
    const same = (a: string | undefined, b: string | undefined) => a?.replace(/\r\n/g, "\n") === b?.replace(/\r\n/g, "\n");
    for (const [n, v] of edited.entries()) {
      if (!same(before.get(n), v) && out.has(n) && !same(out.get(n), v)) out.set(n, v);
    }
    return out.serialize();
  }
}

// ---- Adjust Map String IDs ---------------------------------------------------------------------

/** The World Editor's Adjust Map String IDs: `ids` maps a string's number to its new one. Every number that stays or
 *  goes must end up used once; a number the file doesn't have, a negative or a fractional one is refused. Throws why.
 *  `reserved`: numbers no string may take, those an earlier drop recorded that the table doesn't have
 *  (lib/formats/prunedstrings): a reference to one can come back, and must not show another string's text.
 *  `localeOnly`: the numbers only a language's table has (lib/formats/localewts localeOnlyNumbers), with its path: no
 *  string may take one either, or that language would show its string in place of the renumbered one. */
export function checkStringIds(table: StringTable, ids: ReadonlyMap<number, number>, reserved: ReadonlySet<number> = new Set(),
  localeOnly: ReadonlyMap<number, string> = new Map()) {
  for (const [from, to] of ids) {
    if (!table.has(from)) throw new Error(`There's no string ${from}.`);
    if (!Number.isSafeInteger(to) || to < 0) throw new Error(`${to} isn't a string ID (a whole number from 0).`);
    if (to !== from && reserved.has(to)) {
      throw new Error(`String ${to} was dropped as unused when the map was packed, and comes back if something refers to it again, so another string can't take its ID.`);
    }
    if (to !== from && localeOnly.has(to)) {
      throw new Error(`String ${to} is in ${localeOnly.get(to)} but not in war3map.wts (a language's own string), so another string can't take its ID.`);
    }
  }
  const seen = new Map<number, number>();
  for (const [n] of table.entries()) {
    const to = ids.get(n) ?? n;
    const other = seen.get(to);
    if (other !== undefined) throw new Error(`Strings ${other} and ${n} would both be ${to}.`);
    seen.set(to, n);
  }
}

/** The IDs from `start` up in the order of the current numbers (Adjust's renumbering of the whole table): only the
 *  strings whose number changes. The `reserved` numbers (see checkStringIds; the languages' own numbers too) are
 *  stepped over. */
export function compactStringIds(table: StringTable, start = 1, reserved: ReadonlySet<number> = new Set()): Map<number, number> {
  const nums = [...table.entries()].map(([n]) => n).sort((a, b) => a - b);
  const out = new Map<number, number>();
  let to = start;
  for (const n of nums) {
    while (reserved.has(to)) to++;
    if (n !== to) out.set(n, to);
    to++;
  }
  return out;
}

/** war3map.wts with the numbers of its STRING headers changed by `ids` (see checkStringIds); everything else, the
 *  texts and the order included, stays byte for byte. A zero-padded number keeps its width. */
export function renumberWts(text: string, ids: ReadonlyMap<number, number>): string {
  let out = "", at = 0;
  for (const b of scan(text)) {
    const to = ids.get(b.num);
    if (to === undefined || to === b.num) continue;
    const { digits, digitsEnd } = b.head;
    out += text.slice(at, digits) + String(to).padStart(digitsEnd - digits, "0");
    at = digitsEnd;
  }
  return out + text.slice(at);
}

/** A new string block for appendStrings: `text` with "\n" line ends; `comment` a line of its own ("// …") or none. */
export interface NewString { num: number; text: string; comment?: string | null }

/** `text` (a war3map.wts, "" for a new one) with `blocks` added at the end as the World Editor writes them, a blank line
 *  between blocks and the file's line ends (`eol`). Everything before stays byte for byte. The caller makes sure the
 *  numbers are free and the texts would read back whole (wtsCutLines). */
export function appendStrings(text: string, blocks: readonly NewString[], eol: string): string {
  if (!blocks.length) return text;
  let out = text;
  if (out.replace(/^﻿/, "").trim() !== "") {
    if (!out.endsWith("\n")) out += eol;
    if (!/\n[ \t]*\r?\n$/.test(out)) out += eol;
  }
  for (const b of blocks) {
    out += `STRING ${b.num}${eol}${b.comment ? `// ${b.comment}${eol}` : ""}{${eol}${b.text.replace(/\n/g, eol)}${eol}}${eol}${eol}`;
  }
  return out;
}

/** war3map.wts with the comments of the blocks in `comments` replaced: a block's `//` lines between its STRING line and
 *  its `{` give way to the one comment given (`// comment`), or to none for null. The header's number keeps its
 *  digits; the text and everything else stays byte for byte. */
export function setStringComments(text: string, comments: ReadonlyMap<number, string | null>, eol: string): string {
  if (!comments.size) return text;
  let out = "", at = 0;
  for (const b of scan(text)) {
    if (!comments.has(b.num)) continue;
    const brace = text.lastIndexOf("{", b.head.end - 1);
    const comment = comments.get(b.num);
    const head = `${text.slice(b.head.at, b.head.digitsEnd)}${eol}${comment ? `// ${comment}${eol}` : ""}`;
    if (text.slice(b.head.at, brace) === head) continue;
    out += text.slice(at, b.head.at) + head;
    at = brace;
  }
  return out + text.slice(at);
}

/** war3map.wts without the blocks of `nums`: each goes from its STRING header up to the next header (or the end of the
 *  file), so the blank line after it goes too. Everything else stays byte for byte. */
export function removeStrings(text: string, nums: ReadonlySet<number>): string {
  if (!nums.size) return text;
  let out = "", at = 0;
  const r = new WtsReader(text);
  for (const b of scan(text, r)) {
    if (!nums.has(b.num)) continue;
    const next = r.findHeader(b.end);
    out += text.slice(at, b.head.at);
    at = next ? next.at : text.length;
  }
  return out + text.slice(at);
}

/** war3map.wts without the strings nothing refers to (`referenced`: every TRIGSTR number the map's files use), as the
 *  World Editor drops them on every save. The strings that stay keep their numbers, comments and order, and the rest
 *  of the file stays byte for byte (the World Editor writes the whole file anew: no comments but its own, numbers in
 *  order). `dropped`: the numbers that went, ascending; none gives `text` itself. Throws rather than give a table in
 *  which a kept string doesn't read back as it was. */
export function pruneStrings(text: string, referenced: ReadonlySet<number>): { text: string; dropped: number[] } {
  const table = new StringTable(text);
  const dropped = [...new Set(scan(text).map((b) => b.num))].filter((n) => !referenced.has(n)).sort((a, b) => a - b);
  if (!dropped.length) return { text, dropped };
  const out = removeStrings(text, new Set(dropped));
  const back = new StringTable(out);
  for (const [n, v] of table.entries()) {
    if (referenced.has(n) && back.get(n) !== v) throw new Error(`string ${n} wouldn't stay as it is; no strings were dropped.`);
  }
  for (const n of dropped) if (back.has(n)) throw new Error(`string ${n} wouldn't go; no strings were dropped.`);
  return { text: out, dropped };
}

/** A text with its TRIGSTR_ references changed by `ids` (JSON, scripts, custom text): a zero-padded number keeps its
 *  width ("TRIGSTR_007" for 7 → 12 becomes "TRIGSTR_012"). Null when nothing in it changes. */
export function renumberStringRefs(text: string, ids: ReadonlyMap<number, number>): string | null {
  let changed = false;
  const out = text.replace(/TRIGSTR_(\d+)/g, (m, d: string) => {
    const to = ids.get(Number(d));
    if (to === undefined || to === Number(d)) return m;
    changed = true;
    return `TRIGSTR_${String(to).padStart(d.length, "0")}`;
  });
  return changed ? out : null;
}

/** Strings from `incoming`, a translation say, put into the map's `current` file by their numbers. Only the
 *  changed blocks are rewritten; numbers the map doesn't have stay out, as nothing would use them. */
export function importStrings(current: string, incoming: string) {
  const table = new StringTable(current), next = new StringTable(incoming);
  let changed = 0, unknown = 0;
  for (const [n, value] of next.entries()) {
    if (!table.has(n)) { unknown++; continue; }
    if (table.get(n)!.replace(/\r\n/g, "\n") === value.replace(/\r\n/g, "\n")) continue;
    table.set(n, value);
    changed++;
  }
  return { text: table.serialize(), changed, unknown };
}
