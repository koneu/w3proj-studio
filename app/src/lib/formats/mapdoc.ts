// Reading a map's files whichever form they're in, for code that only looks at them.

import type { W3Api } from "../../extensions/api";
import { readWts, StringTable } from "./wts";
import { isFilesProject, noMapSentence } from "../projectkind";
import { refsIn } from "./movetexts";
import { prunedTextsOf, readPrunedStrings, resolveWithPruned } from "./prunedstrings";
import { localeNumbers, localeTablesOf } from "./localewts";
import { errorText } from "../oserror";
import { toArchiveName } from "./archivepath";
import { parseW3e } from "../terrain/w3e";
import { readTerrainBytes, terrainPath } from "../terrain/w3etext";

/** A map file as its JSON: the project's .json, or the raw file through its codec; null if there's neither. */
export const readMapDoc = async <T>(w3: W3Api, path: string): Promise<T | null> => {
  const root = w3.workspace.project()?.root;
  const text = await w3.workspace.readText(path).catch(() =>
    (root ? w3.backend.invoke<string>("codec_decode", { root, path: path.replace(/\.json$/, "") }).catch(() => null) : null));
  if (text === null) return null;
  try { return JSON.parse(text) as T; } catch { return null; }
};

/** Like readMapDoc, but tells a file that isn't there (null) from one that is there and can't be read
 *  (throws, naming it): for code that acts on what it finds, where "unreadable" must never pass for "empty".
 *  `read`: how the document is read (readMapDoc, or a cache of its results). */
export const readMapDocStrict = async <T>(w3: W3Api, path: string, read: (w3: W3Api, path: string) => Promise<unknown> = readMapDoc): Promise<T | null> => {
  const doc = (await read(w3, path)) as T | null;
  if (doc !== null) return doc;
  const there = async (p: string) => w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(p) }).catch(() => true);
  if ((await there(path)) || (await there(path.replace(/\.json$/, "")))) throw new Error(`${path} is there but can't be read.`);
  return null;
};

/** Files that may refer to strings and are read as text (latin1: a reference is plain ASCII). */
export const STRING_REF_TEXT_FILE = /^map\/.*\.(json|j|lua|txt|fdf|toc|ai|slk|ini)$/i;
/** The map's own files by archive name, at the root or in a language's folder (`_Locales\deDE.w3mod\war3map.w3i`: the
 *  game reads a language's copy of a file in place of the map's). */
const RAW_ARCHIVE_NAME = /^(?:_locales\\[^\\/]+\.w3mod\\)?war3(?:map|campaign)[^\\/]*$/i;
/** Whether a project path is one of the map's own files kept raw (no codec), searched as bytes: `map/war3map*`,
 *  `map/war3campaign*`, and those of a language's folder, also where unpack escaped the archive name's `\` into one
 *  file (`map/_Locales%2FdeDE.w3mod%2Fwar3map.w3i`). Rust: wts.rs `is_raw_ref_file`. */
export function isStringRefRawFile(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  // An escaped `/` in a name is one in the archive name, which the game reads as a `\`.
  return /^map\//i.test(p) && RAW_ARCHIVE_NAME.test(toArchiveName(p.slice(4)).replace(/\//g, "\\"));
}

/** The sounds file: its dialogue sounds name their strings by number (dialogueTextKey, speakerNameKey), not as
 *  TRIGSTR_ text. */
const SOUNDS_FILE = "map/war3map.w3s";

/** The string numbers a sounds document (w3proj.sounds JSON) names in its dialogue keys, added to `into`. */
export function soundKeysIn(doc: unknown, into = new Set<number>()): Set<number> {
  const sounds = (doc as { sounds?: unknown } | null)?.sounds;
  if (!Array.isArray(sounds)) return into;
  for (const s of sounds) {
    for (const k of [(s as Record<string, unknown>)?.dialogueTextKey, (s as Record<string, unknown>)?.speakerNameKey]) {
      if (typeof k === "number" && Number.isSafeInteger(k) && k >= 0) into.add(k);
    }
  }
  return into;
}

/** Every TRIGSTR number the map's files refer to (`paths`: the project's files; string tables, `.wts`, and those
 *  `skip` names in lower case are left out), added to `into`: TRIGSTR_ anywhere in a text file or a raw map file, and
 *  the dialogue keys of the sounds file. New strings are numbered after these, so a reference to a string the table
 *  lacks doesn't come to show a new text (Move Texts, the Sound Editor's dialogue keys), and the strings that aren't
 *  among them are the ones a save drops. A file that can't be read throws (a raw sounds file too, which is read
 *  through its codec): an unknown reference is never taken for none. */
export async function stringRefsInMap(w3: W3Api, paths: Iterable<string>, skip: (lower: string) => boolean = () => false,
  into = new Set<number>()): Promise<Set<number>> {
  for (const path of paths) {
    const lower = path.replace(/\\/g, "/").toLowerCase();
    if (skip(lower) || lower.endsWith(".wts")) continue;
    if (!STRING_REF_TEXT_FILE.test(lower) && !isStringRefRawFile(path)) continue;
    const text = new TextDecoder("latin1").decode(await w3.workspace.readBytes(path));
    refsIn(text, into);
    if (lower === `${SOUNDS_FILE}.json`) {
      let doc: unknown;
      try { doc = JSON.parse(text); } catch { throw new Error(`${path} is there but can't be read, so the strings its dialogue sounds use can't be told.`); }
      soundKeysIn(doc, into);
    } else if (lower === SOUNDS_FILE) {
      // Kept raw: its keys are binary numbers, so the codec reads it.
      const root = w3.workspace.project()?.root;
      const json = root ? await w3.backend.invoke<string>("codec_decode", { root, path: path.replace(/\\/g, "/") }).catch(() => null) : null;
      let doc: unknown = null;
      try { doc = json === null ? null : JSON.parse(json); } catch { /* below */ }
      if (doc === null) throw new Error(`${path} is kept raw and can't be read, so the strings its dialogue sounds use can't be told.`);
      soundKeysIn(doc, into);
    }
  }
  return into;
}

/** The string numbers a new string must go after: those the map's files refer to (stringRefsInMap), those an earlier
 *  drop recorded (lib/formats/prunedstrings), which come back when a reference does, and every number of the languages'
 *  tables (lib/formats/localewts), whose own strings would show in place of a new one. Throws when any can't be read.
 *  `main`: the table the new strings go into, map/war3map.wts or a campaign's map/war3campaign.wts; its languages'
 *  tables are the ones that count (localeTablesOf). */
export async function stringNumbersTaken(w3: W3Api, paths: Iterable<string>, main = "map/war3map.wts"): Promise<Set<number>> {
  const list = [...paths];
  const locales = localeTablesOf(main, list).map((path) => readWts(w3.workspace, path)
    .catch((e) => { throw new Error(`${path} is there but can't be read (${errorText(e)}), so the string numbers it uses can't be told.`); }));
  const [refs, record, tables] = await Promise.all([stringRefsInMap(w3, list), readPrunedStrings(w3), Promise.all(locales)]);
  for (const n of record.keys()) refs.add(n);
  localeNumbers(tables, refs);
  return refs;
}

/** Turns "TRIGSTR_012" into the text in war3map.wts (`path`: another string table, such as a campaign's
 *  map/war3campaign.wts); anything else stays. A string an earlier pack dropped and something refers to again (an
 *  undo) shows its recorded text until the next pack puts it back (prunedstrings prunedTextsOf). */
export async function mapStrings(w3: W3Api, path = "map/war3map.wts"): Promise<(value: string) => string> {
  const text = await readWts(w3.workspace, path).catch(() => null);
  if (text === null) return (value) => value;
  return resolveWithPruned(new StringTable(text), await prunedTextsOf(w3, path));
}

/** The project's JSON form of a map file. A file kept raw can't be changed as text, so that fails. */
export function jsonPathOf(w3: W3Api, name: string): string {
  const path = `map/${name}.json`, files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  if (!files.has(path.toLowerCase()) && files.has(`map/${name}`.toLowerCase())) throw new Error(`${name} is kept raw in this project, so it can't be edited here.`);
  return path;
}

/** What the terrain file says about the map: its own tileset, which is the one that counts, and
 *  its grid. Null without a terrain file. */
export async function terrainFacts(w3: W3Api): Promise<{ tileset: string; offsetX: number; offsetY: number; width: number; height: number } | null> {
  const path = terrainPath(w3.workspace.files().map((f) => f.path));
  if (!path) return null;
  const t = parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }));
  return { tileset: t.tileset, offsetX: t.offsetX, offsetY: t.offsetY, width: t.width, height: t.height };
}

/** For tools: the project, or a clear failure. */
export function requireProject(w3: W3Api) {
  const project = w3.workspace.project();
  if (!project) throw new Error("No project is open in W3Proj Studio.");
  return project;
}

/** For tools that work on the map: the open project, or a clear failure: none is open, or it is a files project (a folder
 *  opened for its files, w3proj.toml `[project] kind = "files"`), which has no map. */
export function requireMap(w3: W3Api, what = "work on") {
  const project = requireProject(w3);
  if (isFilesProject(project)) throw new Error(noMapSentence(project.root, what));
  return project;
}

/** Which opening of which project `project` is (ProjectInfo.open with its folder), null for none: an AI edit started
 *  in one writes nothing once another is open (mcp-server/edits.ts EditIO.opening), the same folder opened again too. */
export function projectOpening(project: { root: string; open?: number } | null | undefined): string | null {
  return project ? `${project.open ?? ""}\n${project.root}` : null;
}

/** For code that decides by files() whether a file is there (to create it, start it empty, or refuse): the open
 *  project once its whole file list is read. Right after an open the list may not be yet, and a file not listed yet
 *  isn't an absent one. Throws when none is open, the list can't be read, or another project was opened meanwhile
 *  (`root`: the one asked about, if it was taken earlier). */
export async function projectWithFiles(w3: W3Api, root = requireProject(w3).root) {
  await w3.workspace.filesReady();
  const project = w3.workspace.project();
  if (project?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
  return project;
}

/** Cuts a list for a tool's answer, saying how much there was. */
export const capped = <T>(list: T[], limit: unknown, fallback: number) => {
  const most = typeof limit === "number" && limit > 0 ? limit : fallback;
  return { total: list.length, shown: Math.min(most, list.length), items: list.slice(0, most) };
};
