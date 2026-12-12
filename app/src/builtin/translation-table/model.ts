// What the Translation Table holds of the map's string tables between saves: the tables as read or last saved (`base`),
// the texts typed in the tab (`EditSet`), and the save, which writes each table through saveTableTexts
// (lib/formats/wtssave), the write path of Map Properties, Game Settings and the Campaign Editor: only the strings typed
// here are rewritten, onto the file as it is now, everything else of it (comments, order, line ends, byte order mark,
// what no string reads) byte for byte, and no number changes. A translation a language's table lacks is added at its end
// (localewts addLocaleStrings).

import { saveTableTexts, type WtsSaveIo } from "../../lib/formats/wtssave";
import { StringTable, WtsCutError, wtsCuts, type NewString } from "../../lib/formats/wts";

/** One string table of the map as the tab holds it. */
export interface TableState {
  /** Project path: map/war3map.wts, or a language's map/_Locales/<locale>.w3mod/war3map.wts. */
  path: string;
  /** The locale folder's name; null for war3map.wts. */
  locale: string | null;
  /** The file as read or last saved here ("" when war3map.wts isn't there: no strings). */
  base: string;
  /** war3map.wts isn't there: nothing of it can be edited. */
  absent?: boolean;
  /** The file is there but can't be read: shown as such, never written. */
  error?: string;
}

const key = (path: string, num: number) => `${num}\n${path}`;
const split = (k: string) => { const at = k.indexOf("\n"); return { num: Number(k.slice(0, at)), path: k.slice(at + 1) }; };

/** The texts typed in the tab, by table and number, with undo by snapshots (lib/undo History): a snapshot is the typed
 *  texts; a string typed for the first time keeps its text from before (`originals`), so an undo past a save puts that
 *  back rather than what the save wrote. */
export class EditSet {
  private texts = new Map<string, string>();
  /** The text a string had before its first edit here; undefined: the table hadn't the string. */
  private originals = new Map<string, string | undefined>();

  /** The text shown for a string: typed here, else the table's. */
  value(t: TableState, num: number, table = new StringTable(t.base)): string | undefined {
    return this.texts.get(key(t.path, num)) ?? table.get(num);
  }

  /** Whether the string was typed here (and not undone). */
  has(path: string, num: number) { return this.texts.has(key(path, num)); }

  /** The numbers of a table typed here. */
  numbers(path: string): number[] {
    return [...this.texts.keys()].map(split).filter((k) => k.path === path).map((k) => k.num);
  }

  /** Takes a typed text. False, nothing changed, when it is the text shown already. */
  set(t: TableState, num: number, text: string, table = new StringTable(t.base)): boolean {
    const k = key(t.path, num);
    const now = this.texts.get(k) ?? table.get(num);
    // A text area gives "\n" line ends; a table in CRLF holds "\r\n": the same text (a save writes the file's own).
    if (now !== undefined && now.replace(/\r\n/g, "\n") === text.replace(/\r\n/g, "\n")) return false;
    if (!this.originals.has(k)) this.originals.set(k, table.get(num));
    this.texts.set(k, text);
    return true;
  }

  /** The typed texts, as a history entry. */
  snapshot(): string {
    return JSON.stringify([...this.texts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  }

  /** Puts the typed texts back to a snapshot; a string typed since goes back to its text from before. One the table
   *  hadn't before (an added translation) is no longer typed: what a save wrote of it stays. */
  restore(snap: string) {
    const s = new Map(JSON.parse(snap) as [string, string][]);
    this.texts.clear();
    for (const [k, was] of this.originals) {
      const v = s.has(k) ? s.get(k) : was;
      if (v !== undefined) this.texts.set(k, v);
    }
  }

  /** Forgets every typed text (the tables were read again with nothing unsaved). */
  clear() { this.texts.clear(); this.originals.clear(); }

  /** What a save writes into each table: the texts of strings it has, and the strings to add (a language's table
   *  lacking a number war3map.wts has; an empty text adds nothing). */
  pending(tables: readonly TableState[]): { table: TableState; texts: [number, string][]; add: NewString[] }[] {
    const out = new Map<string, { table: TableState; texts: [number, string][]; add: NewString[] }>();
    const parsed = new Map(tables.map((t) => [t.path, new StringTable(t.base)]));
    for (const [k, text] of this.texts) {
      const { num, path } = split(k);
      const table = tables.find((t) => t.path === path);
      if (!table || table.error || table.absent) continue;
      const st = parsed.get(path)!;
      let entry = out.get(path);
      if (!entry) out.set(path, (entry = { table, texts: [], add: [] }));
      if (st.has(num)) entry.texts.push([num, text]);
      else if (table.locale !== null && text !== "") entry.add.push({ num, text: text.replace(/\r\n/g, "\n"), comment: null });
    }
    return [...out.values()].filter((e) => e.add.length || e.texts.some(([n, t]) => parsed.get(e.table.path)!.get(n) !== t));
  }
}

/** Saves the typed texts into their tables (each through saveTableTexts, onto the file as it is now), and takes each
 *  table's file as written for its `base`. Nothing is written when any text would be cut by the game (WtsCutError).
 *  A table that fails stops the save: the ones before are written (and based on that), the rest not. */
export async function saveEdits(io: WtsSaveIo, tables: TableState[], edits: EditSet, editor = "the Translation Table"): Promise<number> {
  const work = edits.pending(tables);
  const cuts = wtsCuts(work.flatMap((w) => [...w.texts, ...w.add.map((a): [number, string] => [a.num, a.text])]));
  if (cuts.length) throw new WtsCutError(cuts);
  let written = 0;
  for (const w of work) {
    let merged: string | null;
    try {
      merged = await saveTableTexts(io, w.table.path, editor, w.table.base, w.texts, w.add);
    } catch (e) {
      // Every table is called war3map.wts: the path says which.
      if (e instanceof WtsCutError) throw e;
      throw new Error(`${w.table.path}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    if (merged !== null) { w.table.base = merged; written++; }
  }
  return written;
}
