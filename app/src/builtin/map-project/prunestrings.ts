// Strings nothing refers to leave war3map.wts when the map is packed, as the World Editor drops them on every save.
//
// What the World Editor keeps (we-drive saves of scratch maps, 2026-11-13): the strings its own data names, the map
// info's fields, object fields whose whole value is a reference, GUI trigger parameters whose whole value is one, and
// the sounds' dialogue keys (numbers in war3map.w3s, not TRIGSTR_ text). It drops a string even where only the custom
// script (war3map.wct), the map script, a region's or a camera's name, the imports list, a variable's initial value, a
// trigger's description, a trigger comment or a Custom Script action still refers to it, and leaves those references
// pointing at nothing. Studio keeps every string any file of the map still refers to (TRIGSTR_ anywhere in a text or
// raw map file, and the dialogue keys): lib/formats/mapdoc stringRefsInMap. The strings that stay keep their numbers
// (the editor doesn't renumber either), their comments and their order; the editor rewrites the whole file, in order,
// without comments other than the ones it makes for object fields. The languages' tables (`_Locales\x.w3mod\war3map.wts`)
// stay as they are, as the editor's save leaves them: their translations stay, and Move Texts numbers past them
// (lib/formats/movetexts).
//
// A campaign project: its war3campaign.wts keeps every string its own files or any chapter map's files refer to (a
// chapter is played with the campaign's data), and each chapter map (`maps/<chapter>/`, a project of its own) has its
// war3map.wts pruned as a map's, from its own files, with its own record (`maps/<chapter>/.w3proj/`): each is a map the
// editor saves. The same as `w3proj pack` (crates/w3proj/src/project/pack.rs pack_bytes_with).
//
// One undoable edit (the MCP edit log, like Move Texts), after every editor is saved and the map script settled;
// refused while anything is still unsaved, as an unsaved editor may hold references the files don't have yet.
//
// What goes is recorded (.w3proj/pruned-strings.json, lib/formats/prunedstrings): an editor's undo can bring a reference
// back, and the next pack restores such a string with its old number and text before it drops anything.

import type { W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import { stringRefsInMap } from "../../lib/formats/mapdoc";
import { readPrunedStrings, recordPrunedStrings, restorePrunedStrings } from "../../lib/formats/prunedstrings";
import { pruneStrings, readWts, writeWts } from "../../lib/formats/wts";
import { chapterView } from "./namestrings";

const WTS = "map/war3map.wts";
const CAMPAIGN_WTS = "map/war3campaign.wts";
const CAMPAIGN_INFO = /^map\/war3campaign\.w3f(\.json)?$/i;
/** A chapter map's file in a campaign project: its folder (`maps/<chapter>/`). */
const CHAPTER_FILE = /^(maps\/[^/]+\/)map\//i;

/** A chapter map's part of the outcome: its folder (`maps/<chapter>`), as for the project's own table. */
export interface ChapterPrune { folder: string; dropped: number[]; restored: number[] }

/** `dropped`: the string numbers that went; `restored`: dropped ones put back because something refers to them again
 *  (lib/formats/prunedstrings); `kept`: why nothing was looked at (unsaved editors), else null. Of the project's own
 *  table, war3map.wts, or `table` when it is another (a campaign's war3campaign.wts). `chapters`: a campaign's chapter
 *  maps whose table changed, only when there is one. */
export interface PruneOutcome { dropped: number[]; restored: number[]; kept: string | null; table?: string; chapters?: ChapterPrune[] }

/** One table to prune: `prefix` "" for the project's own, `maps/<chapter>/` for a chapter's. */
interface Table { prefix: string; path: string; campaign: boolean }

/** See the top. Throws when a file can't be read (a table, or one that may refer to strings): nothing is dropped. */
export async function dropUnusedStrings(w3: W3Api): Promise<PruneOutcome> {
  const root = w3.workspace.project()?.root;
  if (!root) return { dropped: [], restored: [], kept: "no project is open" };
  // What refers to strings is searched in the listed files: only once every file is listed (a list still being read
  // right after an open would drop what the files missing from it use).
  await w3.workspace.filesReady();
  if (w3.workspace.project()?.root !== root) throw new Error("the project changed meanwhile");
  const listed = () => w3.workspace.files().map((f) => f.path);
  const has = (path: string) => listed().some((p) => p.toLowerCase() === path.toLowerCase());
  const campaign = listed().some((p) => CAMPAIGN_INFO.test(p));
  const ownPath = campaign ? CAMPAIGN_WTS : WTS;
  const chapterPrefixes = [...new Set(listed().map((p) => CHAPTER_FILE.exec(p)?.[1]).filter((p): p is string => !!p))].sort();
  const tables: Table[] = [
    ...(has(ownPath) ? [{ prefix: "", path: ownPath, campaign }] : []),
    ...chapterPrefixes.filter((prefix) => has(prefix + WTS)).map((prefix) => ({ prefix, path: prefix + WTS, campaign: false })),
  ];
  /** The project's own table's name, given only when it isn't war3map.wts. */
  const named = campaign ? { table: CAMPAIGN_WTS.slice(4) } : {};
  if (!tables.length) return { dropped: [], restored: [], kept: null, ...named };
  const unsaved = w3.editors.unsavedPaths();
  if (unsaved.length) return { dropped: [], restored: [], kept: `${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes`, ...named };
  let results: { prefix: string; dropped: number[]; restored: number[] }[] = [];
  const changed = () => { if (w3.workspace.project()?.root !== root) throw new Error("the project changed meanwhile"); };
  /** A chapter's files as its own project lists them. */
  const own = (prefix: string, files: string[]) => files.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  const change = async (read: (path: string) => Promise<string | null>) => {
    changed();
    results = [];
    const files = listed();
    const out: { path: string; text: string }[] = [];
    // Every table is worked out before anything is written: one that can't be read stops them all.
    const work: { t: Table; wts: string; back: string; text: string; dropped: number[]; restored: number[]; record: Map<number, string> }[] = [];
    for (const t of tables) {
      // Absent is no table; there but unreadable throws (never taken for empty).
      const wts = await read(t.path);
      if (wts === null) continue;
      const view = t.prefix ? chapterView(w3, t.prefix) : w3;
      const refs = await stringRefsInMap(view, t.prefix ? own(t.prefix, files) : files);
      // A campaign's table: what its chapter maps refer to stays too.
      if (t.campaign) for (const prefix of chapterPrefixes) await stringRefsInMap(chapterView(w3, prefix), own(prefix, files), undefined, refs);
      // What earlier drops took that something refers to again comes back first, with its number and text; a record
      // that can't be read throws (nothing restored, nothing dropped).
      const record = await readPrunedStrings(view);
      changed();
      const back = restorePrunedStrings(wts, record, refs);
      const r = pruneStrings(back.text, refs);
      work.push({ t, wts, back: back.text, text: r.text, dropped: r.dropped, restored: back.restored, record });
    }
    for (const w of work) {
      // The record before the table: a string is never gone without it.
      changed();
      await recordPrunedStrings(w.t.prefix ? chapterView(w3, w.t.prefix) : w3, w.back, w.dropped, w.text, w.record);
      results.push({ prefix: w.t.prefix, dropped: w.dropped, restored: w.restored });
      if (w.text !== w.wts) out.push({ path: w.t.path, text: w.text });
    }
    return out;
  };
  const outcome = (done: boolean): PruneOutcome => {
    const mine = done ? results.find((r) => !r.prefix) : undefined;
    const out: PruneOutcome = { dropped: mine?.dropped ?? [], restored: mine?.restored ?? [], kept: null, ...named };
    const chapters = done ? results.filter((r) => r.prefix && (r.dropped.length || r.restored.length))
      .map((r) => ({ folder: r.prefix.slice(0, -1), dropped: r.dropped, restored: r.restored })) : [];
    if (chapters.length) out.chapters = chapters;
    return out;
  };
  const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE).catch(() => null);
  if (edits) return outcome(await edits.edit("Drop Unused Strings", change));
  // Without the edit log (the MCP extension off): the same, written only when the tables are still as they were read.
  const read = (path: string) => readWts(w3.workspace, path).catch((e) => {
    if (has(path)) throw e;
    return null;
  });
  const before = new Map<string, string | null>();
  for (const t of tables) before.set(t.path, await read(t.path));
  const out = await change(async (p) => (before.has(p) ? before.get(p)! : read(p)));
  if (!out.length) return outcome(true);
  for (const f of out) if ((await read(f.path)) !== before.get(f.path)) throw new Error(`${f.path.slice(f.path.lastIndexOf("/") + 1)} changed meanwhile`);
  if (w3.editors.unsavedPaths().length) throw new Error("an editor has unsaved changes meanwhile");
  for (const f of out) await writeWts(w3.workspace, f.path, f.text);
  return outcome(true);
}
