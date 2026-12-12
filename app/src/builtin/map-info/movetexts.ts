// Move Texts to String Table (w3.strings.moveToTable): lib/formats/movetexts.ts on the open project, as one undoable edit
// (the MCP edit log, like Adjust Map String IDs): refused while anything is unsaved, every file read again inside the
// edit, undone in one step. The triggers (map/triggers/) take part with the game's TriggerData.txt; only the files of
// the items whose texts moved are written (the backend's plan), so the moved texts are all that changes.

import type { W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import { requireMap, STRING_REF_TEXT_FILE, stringRefsInMap } from "../../lib/formats/mapdoc";
import { readPrunedStrings, recordPrunedStrings } from "../../lib/formats/prunedstrings";
import { isLocaleWts } from "../../lib/formats/localewts";
import { moveTexts, OBJECT_KINDS, type MoveTextsResult, type TextMapInfo, type TextObjectFile } from "../../lib/formats/movetexts";
import { loadKind, type KindData } from "../../lib/objects/metadata";
import { parseTriggerData, type TriggerData } from "../../lib/triggers/triggerdata";
import type { TriggerFile } from "../../lib/triggers/wtg";
import { isTriggerLayoutPath, TRIGGERS_ROOT, WTG_RAW, type ProjectTriggers } from "../../lib/triggers/project";

/** What reading a string table (war3map.wts, or `path`) failing says: a file that isn't UTF-8 text gets a plain
 *  sentence, anything else stays. */
export function wtsReadError(e: unknown, path = "war3map.wts"): unknown {
  return (e as Error)?.name === "NotUtf8Error" || /not valid UTF-8/.test(String(e))
    ? new Error(`${path} isn't UTF-8 text, so no texts were moved. Nothing changed.`) : e;
}

const WTS = "map/war3map.wts";
const INFO = "map/war3map.w3i";

/** `triggers`: why the triggers' texts weren't looked at, if they weren't (no game data, a file the codec's writer
 *  wouldn't give back byte for byte). */
export interface MoveTextsOutcome { moved: number; dropped: number; kept: string[]; raw: string[]; locales: string[]; triggers?: string }

/** The game's metadata of the kinds whose fields move, for the comments; a kind it can't read (no game) gives none. */
async function gameData(w3: W3Api, kinds: string[]): Promise<Map<string, KindData>> {
  const out = new Map<string, KindData>();
  await Promise.all(kinds.map(async (kind) => {
    const data = await loadKind(w3, kind).catch(() => null);
    if (data) out.set(kind, data);
  }));
  return out;
}

/** See the top. Gives what was done; nothing to do is no edit. */
export async function moveTextsToStringTable(w3: W3Api): Promise<MoveTextsOutcome> {
  const root = requireMap(w3).root;
  // Which strings are used and which tables there are come from the file list: only once it has every file (right
  // after an open it may not yet; a string only an unlisted file refers to would be dropped).
  await w3.workspace.filesReady();
  if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
  const listed = () => new Map(w3.workspace.files().map((f) => [f.path.toLowerCase(), f.path] as [string, string]));
  const has = (path: string) => listed().has(path.toLowerCase());
  const objectFiles = OBJECT_KINDS.flatMap((kind) => [false, true].map((skin) => ({ kind, skin, path: `map/war3map${skin ? "Skin" : ""}.${kind}` })));
  const data = await gameData(w3, [...new Set(objectFiles.filter((f) => has(`${f.path}.json`)).map((f) => f.kind))]);
  // The triggers' parameter types; without them the triggers stay as they are (their references still count). Read
  // whether or not the file list names map/triggers/ yet: right after a project opens it may not.
  const trigData: TriggerData | null = await w3.game.readText("UI\\TriggerData.txt").then((t) => parseTriggerData(t), () => null);
  // A map script still due from the last save is written first: the references it holds are searched below, and it's
  // what the map's data makes (a script that isn't, kept by the Map Script extension, counts as it is).
  await w3.commands.execute("w3.script.settle").catch(() => {});
  if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
  const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
  let result: MoveTextsResult | null = null;
  let raw: string[] = [];
  let triggersSkipped: string | undefined;
  const done = await edits.edit("Move Texts to String Table", async (read) => {
    if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
    const files = listed();
    // Absent is null; there but unreadable (or not JSON) throws, so it never passes for empty.
    const readJson = async <T>(path: string): Promise<T | null> => {
      const text = await read(path);
      if (text === null) return null;
      try { return JSON.parse(text) as T; } catch { throw new Error(`${path} is there but can't be read; nothing was changed.`); }
    };
    const wts = await read(WTS).catch((e) => { throw wtsReadError(e); });
    // The languages' tables get the new strings too; one that is there but can't be read stops here.
    const locales: { path: string; wts: string }[] = [];
    for (const path of files.values()) {
      if (!isLocaleWts(path)) continue;
      const text = await read(path).catch((e) => { throw wtsReadError(e, path); });
      if (text !== null) locales.push({ path, wts: text });
    }
    const info = await readJson<TextMapInfo>(`${INFO}.json`);
    const objects: { path: string; kind: string; skin: boolean; doc: TextObjectFile }[] = [];
    for (const f of objectFiles) {
      const doc = await readJson<TextObjectFile>(`${f.path}.json`);
      if (doc) objects.push({ path: `${f.path}.json`, kind: f.kind, skin: f.skin, doc });
    }
    // The triggers: only with the game's parameter types. The trigger folders (map/triggers/) are read in one call,
    // however their files are laid out; saved, only the files of the items whose texts moved change (the backend's plan
    // writes no file whose content stays). A raw war3map.wtg stays as it is (listed in `raw`): it reads only with the
    // game's TriggerData.txt, and this edit writes text files.
    let triggers: { path: string; doc: TriggerFile; data: TriggerData } | null = null;
    let layout: ProjectTriggers | null = null;
    triggersSkipped = undefined;
    // Read directly, whether or not the file list names map/triggers/ yet: right after a project opens it may not.
    layout = await w3.workspace.readTriggers().catch((e) => { throw new Error(`map/triggers/ is there but can't be read (${String((e as Error)?.message ?? e)}); nothing was changed.`); });
    if (layout) {
      if (!trigData) triggersSkipped = "the game's TriggerData.txt can't be read, so the triggers' texts weren't moved";
      else triggers = { path: TRIGGERS_ROOT, doc: structuredClone(layout.file), data: trigData };
    }
    const edited = new Set([WTS, `${INFO}.json`, ...objects.map((o) => o.path)].map((p) => p.toLowerCase()));
    // What else refers to strings: every text file of the map, and the map's own files kept raw (as bytes). The trigger
    // folders' files are the triggers, when they take part.
    const otherRefs = await stringRefsInMap(w3, files.values(), (lower) => edited.has(lower) || (!!triggers && isTriggerLayoutPath(lower)));
    raw = [];
    for (const [lower, path] of files) {
      if (edited.has(lower) || STRING_REF_TEXT_FILE.test(path) || edited.has(`${lower}.json`)) continue;
      if (lower === INFO || lower === WTG_RAW || objectFiles.some((f) => f.path.toLowerCase() === lower)) raw.push(path);
    }
    // Numbers an earlier drop took stay taken (a reference may come back); a record that can't be read stops here.
    const record = await readPrunedStrings(w3);
    if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
    // A kind whose Skin file is kept raw gets no Skin file of the project's form next to it: its fields stay put.
    const noSkin = new Set(objectFiles.filter((f) => f.skin && files.has(f.path.toLowerCase()) && !files.has(`${f.path}.json`.toLowerCase())).map((f) => f.kind));
    result = moveTexts({
      wts, locales, info, objects, triggers, otherTexts: [], otherRefs, reserved: record.keys(), recorded: record, noSkin,
      describe: (kind, field) => {
        const f = data.get(kind)?.fieldById.get(field);
        return f && f.field && f.label ? { field: f.field, label: f.label } : undefined;
      },
      baseName: (kind, base) => data.get(kind)?.names.get(base),
    });
    const out: { path: string; text: string | null }[] = [];
    if (result.triggers && layout) {
      const plan = await w3.workspace.planTriggers({ file: result.triggers.doc, custom: layout.custom, stored: layout.stored });
      for (const f of plan.write) out.push(f);
      for (const p of plan.delete) out.push({ path: p, text: null });
    }
    for (const o of result.objects) {
      out.push({ path: o.path, text: await w3.backend.invoke<string>("objects_canonicalize", { name: o.path, text: JSON.stringify(o.doc) }) });
    }
    if (result.info) {
      out.push({ path: `${INFO}.json`, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path: `${INFO}.json`, text: JSON.stringify(result.info) }) });
    }
    // The languages' tables, then the main one last: written after the files that refer to their new strings.
    for (const l of result.locales) out.push({ path: l.path, text: l.wts });
    // The main table: What it drops is recorded first, so an
    // undo that brings a reference back gets the string back on the next pack.
    if (result.wts !== null) {
      if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
      if (wts !== null && result.dropped.length) await recordPrunedStrings(w3, wts, result.dropped, result.wts, record);
      out.push({ path: WTS, text: result.wts });
    }
    return out;
  });
  const r = result as MoveTextsResult | null;
  const kept = r ? r.kept.map((k) => `${k.where}: ${k.why}`) : [];
  const outcome: MoveTextsOutcome = { moved: done && r ? r.added.length : 0, dropped: done && r ? r.dropped.length : 0, kept, raw,
    locales: done && r ? r.locales.map((l) => l.path) : [], ...(triggersSkipped ? { triggers: triggersSkipped } : {}) };
  const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
  const notes = [
    kept.length ? ` ${plural(kept.length, "text")} stay${kept.length === 1 ? "s" : ""} literal: ${kept.slice(0, 3).join("; ")}${kept.length > 3 ? "; …" : ""}.` : "",
    raw.length ? ` ${raw.join(", ")} ${raw.length === 1 ? "is" : "are"} kept raw, so ${raw.length === 1 ? "its" : "their"} texts weren't moved.` : "",
    triggersSkipped ? ` ${triggersSkipped[0].toUpperCase()}${triggersSkipped.slice(1)}.` : "",
  ].join("");
  if (!done) {
    void w3.window.showInfo(`No texts to move, and no strings to drop.${notes}`);
    return outcome;
  }
  const what = [
    outcome.moved ? `Moved ${plural(outcome.moved, "text")} into war3map.wts${outcome.locales.length ? ` (and into ${plural(outcome.locales.length, "language's table", "languages' tables")}, to be translated there)` : ""}` : "",
    outcome.dropped ? `${outcome.moved ? "dropped" : "Dropped"} ${plural(outcome.dropped, "string")} nothing refers to` : "",
  ].filter(Boolean).join("; ");
  void w3.window.showInfo(`${what}.${notes}`, "Undo")
    .then((a) => { if (a === "Undo") void w3.commands.execute("w3.mcp.undo").catch((e) => w3.window.showError(String(e))); });
  return outcome;
}
