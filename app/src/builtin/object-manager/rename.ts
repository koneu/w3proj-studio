// Rename across the map: Change Object Id… (a custom object's rawcode) and Rename Variable… (a trigger variable), with
// every reference following, in every file at once, as one undoable edit (the MCP edit log, as Adjust Map String IDs).
//
// The references are the search's (lib/usages.ts REF_KINDS) over the project's files as saved: object data (and their
// Skin halves), placed units, doodads and special doodads, the map info, the trigger folders, the script files. Their
// JSON is changed in place (lib/formats/jsonsplice: only the changed strings are written; everything else stays byte for
// byte), the triggers through the backend's own trigger writer (only changed files). In a campaign project the campaign's
// own object data and every chapter map kept unpacked under maps/<dir>/ are read and changed the same way, all in the one
// edit. An editor with unsaved changes whose state can take the change (a text editor, the Object Editor, the Trigger
// Editor: EditorInstance.live) is read and changed instead of its file, as one undo step of its own, and stays unsaved;
// the edit log leaves its file alone, and Undo takes back the files and those steps together. Any other unsaved editor
// is saved first, after the command asked about exactly those. A file kept raw or a script outside map/ that would need
// a change refuses the whole rename and the preview lists exactly those files; a chapter map kept packed can't be
// looked into (it was kept packed because it can't be unpacked whole), so it is left out and named. What only mentions
// the subject as text (a string, a comment, a tooltip, a file no kind reads) stays as it is and is listed as not
// changed. A preview in the Usages view comes first.

import type { Disposable, LiveModel, LiveStep, W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, OBJECTS_SERVICE, type McpEditsService, type ObjectsService } from "../../extensions/services";
import { readTextFile } from "../../lib/formats/wts";
import { orNullIfMissing } from "../../lib/oserror";
import { spliceJson, type SpliceDoc } from "../../lib/formats/jsonsplice";
import { requireMap } from "../../lib/formats/mapdoc";
import { findCampaign, readCampaignObjects } from "../../lib/objects/campaign";
import { typeHoldsIds } from "../../lib/objects/idfields";
import { loadKind } from "../../lib/objects/metadata";
import { joinPath } from "../../lib/paths";
import { objectIdProblem, renameInSources, renameObjectDefinition, variableNameProblem, type IdOwner } from "../../lib/rename";
import { scriptHash, SCRIPT_STAMP } from "../../lib/script/guard";
import { terrainPath } from "../../lib/terrain/w3etext";
import { isTriggerLayoutPath, readTriggerFiles, TRIGGERS_DIR, TRIGGERS_ROOT, wtgPath, WTG_RAW, WCT_RAW, type ProjectTriggers, type TriggersPlan } from "../../lib/triggers/project";
import { parseTriggerData } from "../../lib/triggers/triggerdata";
import type { CustomTextFile, TriggerFile } from "../../lib/triggers/wtg";
import { findUsages, inSubproject, rewriteUsages, textMentions, type RenameSubject, type Usage, type UsageSources } from "../../lib/usages";

/** The object kinds: their files and the label of one object. */
export const OBJECT_KINDS: readonly [ext: string, label: string][] = [
  ["w3u", "Unit"], ["w3t", "Item"], ["w3b", "Destructable"], ["w3d", "Doodad"], ["w3a", "Ability"], ["w3h", "Buff"], ["w3q", "Upgrade"],
];

/** What a rename needs to know besides the files: which object fields hold ids, who has an id, an object's name. */
export interface RenameEnv {
  holdsIds(ext: string, field: string): boolean;
  /** Who has an id outside the map's own custom objects (the game, a campaign). */
  gameOwner(id: string): IdOwner;
  nameOf(id: string): string;
}

/** A map file as JSON: its project form, changed in place, or a raw file read through its codec (never written).
 *  `path`: the project path; `rel`: the path in its map project (Scope). `was`: the text as read (the project form's
 *  file, or the raw file's decoded JSON). */
interface Doc { path: string; rel: string; json: unknown; splice: SpliceDoc | null; was: string }

/** A file that keeps the rename from being done, and why: kept raw, outside map/. */
export interface Blocker { path: string; why: string }

/** The editors with unsaved changes whose state the rename reads and changes instead of their files (LiveModel), by
 *  their path in lower case. */
export type LiveEditors = ReadonlyMap<string, LiveModel>;

/** An editor's state the rename read: `was`, its JSON as read (the editor must still have it when the change goes in);
 *  `state`, the copy the rename changes. */
export interface LiveUse { path: string; model: LiveModel; was: string; state: unknown }

/** What a rename would do: the references (by kind, for the preview), what it leaves, the files it writes; or why it
 *  can't be done. `key` tells whether the files are still as the preview read them. */
export interface RenamePlan {
  title: string;
  usages: Usage[];
  left: Usage[];
  writes: { path: string; text: string | null }[];
  /** The files that change as the user knows them: an object kind's flat file for the object folders' files written. */
  shown: string[];
  /** The editors whose unsaved state changes instead of their files. */
  live: LiveUse[];
  /** What the rename can't look into, and so doesn't change: a campaign's chapter maps kept packed. */
  unsearched: string[];
  key: string;
}

/** A rename refused for files it can't change or look into (Blocker): the preview still shows what it would change,
 *  and these files. */
export class RenameBlocked extends Error {
  constructor(message: string, readonly title: string, readonly usages: Usage[], readonly left: Usage[], readonly blockers: Blocker[]) { super(message); }
}

const SCRIPT = /\.(j|lua)$/i;
/** Text files whose mentions of the subject are listed as left (no kind reads them as references). */
const TEXT_FILE = /\.(txt|slk|ai|ini|fdf|json|wts|md|toml|j|lua)$/i;
/** A campaign's chapter map kept packed in its map/ folder (the Campaign Editor's mapPlace). */
const PACKED_CHAPTER = /^map\/[^/]+\.w3[mx]$/i;
const lower = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/** One map project a rename reads and writes: the open project (base ""), or a campaign's chapter map kept unpacked as
 *  a project of its own under maps/<dir>/ (base "maps/<dir>/"). `files`: its files, relative to it; `root`: its folder
 *  on disk; `prefix`: what its object data files are called (a campaign's own: war3campaign). */
interface Scope { base: string; dir: string | null; root: string; prefix: "war3map" | "war3campaign"; files: string[] }

/** What a rename read of one map project, and the sources the reference kinds work on (changed in place). */
interface ScopeRead {
  scope: Scope;
  docs: Doc[];
  sources: UsageSources;
  layout: ProjectTriggers | null;
  wtg: string | null;
  /** The custom script texts as the trigger files hold them (the object `sources.custom` is). */
  custom: CustomTextFile | null;
  triggersWere: string;
  /** The script files as read, by project path. */
  scriptsWere: Map<string, string>;
  /** The Trigger Editor's unsaved state, read instead of the trigger files. */
  liveTriggers: LiveUse | null;
}

/** An open editor of `kind` with unsaved changes on `path`, its state read once per plan (every read of it in the plan
 *  gets the same copy); null for none. */
type LiveRead = (path: string, kind: LiveModel["kind"]) => LiveUse | null;
const noLive: LiveRead = () => null;

/** The chapter maps of a campaign project kept unpacked under maps/<dir>/ (each a project: its w3proj.toml). */
function chapterDirs(files: readonly string[]): string[] {
  return files.flatMap((f) => { const m = /^maps\/([^/]+)\/w3proj\.toml$/i.exec(f.replace(/\\/g, "/")); return m ? [m[1]] : []; });
}

/** Reads a map project's referencing files: object data, placed objects, the map info, the triggers, the scripts. Throws,
 *  naming it, when a file that is there can't be read (its references can't be told). */
async function readScope(w3: W3Api, read: (path: string) => Promise<string | null>, scope: Scope, env: RenameEnv, stillHere: () => void, liveRead: LiveRead): Promise<ScopeRead> {
  const { base } = scope;
  const listed = (p: string) => scope.files.find((f) => lower(f) === lower(p));
  /** A map file by its name under map/ ("war3map.w3u"): its JSON form, else the raw file (read only), else null. */
  const docOf = async (name: string): Promise<Doc | null> => {
    const json = listed(`map/${name}.json`);
    if (json) {
      const text = await read(base + json);
      if (text === null) return null;
      let splice: SpliceDoc;
      try { splice = spliceJson(text); } catch (e) { throw new Error(`Not changed: ${base}${json} is there but isn't readable JSON (${(e as Error).message}), so the references in it can't be told.`); }
      return { path: base + json, rel: json, json: splice.doc, splice, was: text };
    }
    const raw = listed(`map/${name}`);
    if (!raw) return null;
    let decoded: unknown;
    try { decoded = JSON.parse(await w3.backend.invoke<string>("codec_decode", { root: scope.root, path: raw })); } catch (e) {
      throw new Error(`Not changed: ${base}${raw} can't be read (${(e as Error)?.message ?? e}), so the references in it can't be told.`);
    }
    return { path: base + raw, rel: raw, json: decoded, splice: null, was: JSON.stringify(decoded) };
  };

  // Object data: each kind's file and its Skin half (one list per kind, as the search looks at them).
  const docs: Doc[] = [];
  const kinds: UsageSources["kinds"] = [];
  for (const [ext, label] of OBJECT_KINDS) {
    const objects: UsageSources["kinds"][number]["objects"] = [];
    // An Object Editor with unsaved changes holds the kind (its Skin file merged in): its objects, not the files.
    const editor = liveRead(`${base}map/${scope.prefix}.${ext}.json`, "objects");
    if (editor) {
      const f = editor.state as { original?: unknown; custom?: unknown };
      if (!Array.isArray(f?.custom) || !Array.isArray(f.original)) throw new Error(`Not changed: the editor of ${editor.path} holds no object lists, so the references in it can't be told.`);
      objects.push(...(f.original as typeof objects), ...(f.custom as typeof objects));
      kinds.push({ ext, label, objects });
      continue;
    }
    for (const name of [`${scope.prefix}.${ext}`, `${scope.prefix}Skin.${ext}`]) {
      const d = await docOf(name);
      if (!d) continue;
      const f = d.json as { original?: unknown; custom?: unknown };
      if (!Array.isArray(f?.custom) || !Array.isArray(f.original)) throw new Error(`Not changed: ${d.path} isn't object data as the editor writes it, so the references in it can't be told.`);
      docs.push(d);
      objects.push(...(f.original as typeof objects), ...(f.custom as typeof objects));
    }
    kinds.push({ ext, label, objects });
  }
  const placedOf = async (name: string, key: string) => {
    const d = await docOf(name);
    if (!d) return { list: [] as UsageSources["units"], doc: null };
    const list = (d.json as Record<string, unknown>)?.[key];
    if (!Array.isArray(list)) throw new Error(`Not changed: ${d.path} has no list of ${key}, so the references in it can't be told.`);
    docs.push(d);
    return { list: list as UsageSources["units"], doc: d };
  };
  const units = (await placedOf("war3mapUnits.doo", "units")).list;
  const doo = await placedOf("war3map.doo", "doodads");
  const specials = (doo.doc?.json as { specials?: unknown } | undefined)?.specials;
  if (specials !== undefined && !Array.isArray(specials)) throw new Error(`Not changed: ${doo.doc!.path} has special doodads that aren't a list, so the references in it can't be told.`);
  const info = await docOf("war3map.w3i");
  if (info) docs.push(info);

  // The triggers: the trigger folders through the backend, or raw war3map.wtg / .wct (read only).
  const wtg = wtgPath(scope.files.map((path) => ({ path })));
  let triggers: TriggerFile | null = null, custom: CustomTextFile | null = null;
  let layout: ProjectTriggers | null = null;
  const readLayout = () => (base ? w3.backend.invoke<ProjectTriggers | null>("triggers_read", { root: scope.root }) : w3.workspace.readTriggers());
  // A Trigger Editor with unsaved changes holds the triggers and their texts: its state, not the files (which are still
  // read for the map's language and whose script it is).
  const liveTriggers = wtg ? liveRead(base + (lower(wtg) === TRIGGERS_ROOT ? TRIGGERS_DIR : wtg), "triggers") : null;
  if (liveTriggers) {
    const s = liveTriggers.state as { file?: TriggerFile; custom?: CustomTextFile } | null;
    if (!Array.isArray(s?.file?.items) || !Array.isArray(s.file.variables) || !s.custom) throw new Error(`Not changed: the Trigger Editor holds no triggers as this reads them, so the references in them can't be told.`);
    triggers = s.file;
    custom = s.custom;
    if (lower(wtg!) === TRIGGERS_ROOT) {
      layout = await readLayout();
      if (!layout) throw new Error(`Not changed: ${base}${TRIGGERS_DIR}/ can't be read, so whose the map script is can't be told.`);
    }
  } else if (wtg && lower(wtg) === TRIGGERS_ROOT) {
    layout = await readLayout();
    if (!layout) throw new Error(`Not changed: ${base}${TRIGGERS_DIR}/ can't be read, so the references in the triggers can't be told.`);
    triggers = structuredClone(layout.file);
    custom = structuredClone(layout.custom);
  } else if (wtg) {
    try {
      const io = { readTriggers: readLayout, readBytes: (p: string) => w3.workspace.readBytes(base + p) };
      const r = await readTriggerFiles(io, wtg, async () => parseTriggerData(await w3.game.readText("UI\\TriggerData.txt")));
      triggers = r.file;
      custom = r.custom;
    } catch (e) {
      throw new Error(`Not changed: ${base}${wtg} is kept raw and can't be read (${(e as Error)?.message ?? e}), so the references in the triggers can't be told.`);
    }
  }
  const triggersWere = JSON.stringify([triggers, custom]);
  stillHere();

  // Script files: every .j and .lua of the project but the trigger folders' (their texts are the triggers' own) and
  // build/. The map script only where nothing makes it again: a generated one is the triggers' (made after the save),
  // and so is a kept one Studio wrote last (its stamp: the save after the rename regenerates it).
  const scripts: UsageSources["scripts"] = [];
  const scriptsWere = new Map<string, string>();
  for (const rel of scope.files) {
    if (!SCRIPT.test(rel) || /^build\//i.test(rel) || isTriggerLayoutPath(rel) || /^\.w3proj\//i.test(rel)) continue;
    const isMapScript = /^map\/war3map\.(j|lua)$/i.test(rel);
    if (isMapScript && layout?.script === "generated") continue;
    const path = base + rel;
    // One outside map/ is never written (a change there refuses), so it isn't read through the edit's reader.
    const text = await (/^map\//i.test(rel) ? read(path) : readTextFile(w3.workspace, path))
      .catch((e) => { throw new Error(`Not changed: ${path} can't be read (${(e as Error)?.message ?? e}), so the references in it can't be told.`); });
    if (text === null) continue;
    if (isMapScript && triggers) {
      // A stamp that is there but can't be read refuses: whose script it is can't be told.
      const stamp = await orNullIfMissing(w3.workspace.readText(base + SCRIPT_STAMP));
      if (stamp !== null && stamp.trim() === scriptHash(text)) continue;
    }
    scripts.push({ path, text, generated: false });
    scriptsWere.set(path, text);
  }
  stillHere();

  const sources: UsageSources = {
    triggers, custom, scripts, kinds, units, doodads: doo.list, specials: specials as UsageSources["specials"],
    itemTables: (info?.json as { itemTables?: unknown } | undefined)?.itemTables,
    mapInfo: info?.json, nameOf: env.nameOf,
    language: layout?.language ?? "jass",
    holdsIds: env.holdsIds,
  };
  return { scope, docs, sources, layout, wtg, custom, triggersWere, scriptsWere, liveTriggers };
}

/** Reads the map's referencing files (through `read`, the edit log's reader inside the edit) and renames the subject in
 *  them: the plan. In a campaign project: the campaign's own object data and its chapter maps kept unpacked under
 *  maps/. Throws, naming the reason, when it can't be done (nothing written then); RenameBlocked when files it can't
 *  change or look into keep it from being done. */
export async function planRename(w3: W3Api, diskRead: (path: string) => Promise<string | null>, subject: RenameSubject, to: string, env: RenameEnv, live: LiveEditors = new Map()): Promise<RenamePlan> {
  const root = requireMap(w3, "rename in").root;
  // The open editors' unsaved state, each read once: a text editor's file is read from it (wherever the rename reads
  // that file), its change goes into it instead of the file.
  const uses = new Map<string, LiveUse>();
  const liveRead: LiveRead = (path, kind) => {
    const key = lower(path), model = live.get(key);
    if (!model || model.kind !== kind) return null;
    let u = uses.get(key);
    if (!u) {
      const state = model.read();
      uses.set(key, (u = { path, model, was: JSON.stringify(state), state }));
    }
    return u;
  };
  const read = async (path: string) => {
    const u = liveRead(path, "text");
    return u ? u.state as string : diskRead(path);
  };
  await w3.workspace.filesReady();
  const files = w3.workspace.files().map((f) => f.path);
  const stillHere = () => { if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile."); };
  const campaign = files.some((f) => /^map\/war3campaign\.w3f(\.json)?$/i.test(f));
  if (campaign && subject.kind === "variable") throw new Error("A campaign has no variables of its own: rename a variable in the chapter map that has it.");

  const scopes: Scope[] = [{ base: "", dir: null, root, prefix: campaign ? "war3campaign" : "war3map", files: campaign ? files.filter((f) => !/^maps\//i.test(f)) : files }];
  if (campaign) {
    for (const dir of chapterDirs(files)) {
      const base = `maps/${dir}/`;
      scopes.push({ base, dir, root: joinPath(root, "maps", dir), prefix: "war3map", files: files.filter((f) => lower(f).startsWith(lower(base))).map((f) => f.slice(base.length)) });
    }
  }
  const reads: ScopeRead[] = [];
  for (const scope of scopes) reads.push(await readScope(w3, read, scope, env, stillHere, liveRead));
  const own = reads[0];

  // Allowed? Checked against the map (and a campaign's chapters) as it is now.
  let title: string;
  if (subject.kind === "object") {
    const kind = own.sources.kinds.find((k) => k.objects.some((o) => o.id === subject.id));
    const mine = kind?.objects.find((o) => o.id === subject.id);
    if (!kind || !mine) throw new Error(`${subject.id} isn't a custom object of this ${campaign ? "campaign" : "map"}.`);
    const owner = (id: string): IdOwner => {
      for (const r of reads) {
        const k = r.sources.kinds.find((x) => x.objects.some((o) => o.id === id));
        if (k) return { by: "custom", label: k.label, name: r.scope.dir ? `${env.nameOf(id)} in the chapter map ${r.scope.dir}` : env.nameOf(id) };
      }
      return env.gameOwner(id);
    };
    const problem = objectIdProblem({ from: subject.id, to, ext: kind.ext, base: mine.base }, owner);
    if (problem) throw new Error(problem);
    title = `Change Object Id ${subject.id} to ${to}`;
  } else {
    const triggers = own.sources.triggers;
    if (!triggers) throw new Error("This map has no triggers, so it has no variables.");
    const problem = variableNameProblem(subject.name, to, triggers.variables.map((v) => v.name));
    if (problem) throw new Error(problem);
    title = `Rename Variable ${subject.name} to ${to}`;
  }

  // The map's (the campaign's) own files, then each chapter's: there the object's references follow, and a chapter's
  // own object of that id (one that takes the campaign's place there) gets the new id too.
  const { usages, left } = renameInSources(subject, to, own.sources);
  for (const r of reads.slice(1)) {
    const s = r.sources, chapter = (u: Usage) => inSubproject(u, r.scope.base, r.scope.dir!, r.wtg ?? TRIGGERS_ROOT);
    usages.push(...findUsages(subject, s).map(chapter));
    if (subject.kind === "object") renameObjectDefinition(s.kinds, subject.id, to);
    left.push(...rewriteUsages(subject, to, s).map(chapter));
  }

  // What it writes. A file that can't take the change, or can't be looked into, refuses all of it: never half a rename.
  const writes: RenamePlan["writes"] = [];
  const blockers: Blocker[] = [];
  const cant = (path: string, why: string) => new Error(`Not changed: ${path} ${why}, so ${subject.kind === "object" ? `${subject.id} can't get its new id` : `${subject.name} can't be renamed`} everywhere.`);
  /** Paths as the user knows them (an object kind's flat file rather than the object folders' files it comes to). */
  const shown: string[] = [];
  for (const r of reads) {
    const base = r.scope.base;
    const folders = await objectFolders(read, r.scope, cant);
    for (const d of r.docs) {
      if (d.splice) {
        let text: string | null;
        try { text = d.splice.text(); } catch (e) { throw cant(d.path, `can't be changed in place (${(e as Error).message})`); }
        if (text === null) continue;
        shown.push(d.path);
        if (!(await folders.take(d))) writes.push({ path: d.path, text });
      } else if (JSON.stringify(d.json) !== d.was) blockers.push({ path: d.path, why: "is kept raw in this project and refers to it" });
    }
    writes.push(...await folders.writes());
    const s = r.sources;
    // A Trigger Editor's state (LiveUse.state holds the same objects) takes the change itself: its save writes it.
    if (!r.liveTriggers && JSON.stringify([s.triggers, s.custom]) !== r.triggersWere) {
      if (!r.layout) blockers.push({ path: base + (r.wtg ?? WTG_RAW), why: `is kept raw in this project${s.custom ? ` (with ${base}${WCT_RAW})` : ""} and refers to it` });
      else {
        const save = { file: s.triggers!, custom: r.custom!, stored: r.layout.stored };
        const plan = base ? await w3.backend.invoke<TriggersPlan>("triggers_plan", { root: r.scope.root, save }) : await w3.workspace.planTriggers(save);
        writes.push(...plan.write.map((w) => ({ path: base + w.path, text: w.text })), ...plan.delete.map((path) => ({ path: base + path, text: null })));
        shown.push(...plan.write.map((w) => base + w.path), ...plan.delete.map((p) => base + p));
      }
    }
    for (const f of s.scripts) {
      if (f.text === r.scriptsWere.get(f.path)) continue;
      if (!/^map\//i.test(f.path.slice(base.length))) { blockers.push({ path: f.path, why: "is outside map/ (where this changes files) and refers to it" }); continue; }
      writes.push({ path: f.path, text: f.text });
      shown.push(f.path);
    }
  }
  // A text editor's file takes its change in the editor instead (it was read from there); one that wasn't read from
  // there (the trigger plan's files) can't, so nothing is changed.
  for (let i = writes.length - 1; i >= 0; i--) {
    const w = writes[i], m = live.get(lower(w.path));
    if (!m) continue;
    const u = uses.get(lower(w.path));
    if (!u || m.kind !== "text" || w.text === null) throw cant(w.path, "has unsaved changes in its editor, which this can't change there");
    u.state = w.text;
    writes.splice(i, 1);
  }
  const changedLive = [...uses.values()].filter((u) => JSON.stringify(u.state) !== u.was);
  // A chapter map kept packed can't be looked into without unpacking it, which these maps can't be (not all of their
  // files can be named, so they can't be packed back as they were): the rename goes on without them and says so.
  const unsearched = campaign ? files.filter((f) => PACKED_CHAPTER.test(f)) : [];
  stillHere();

  // Mentions in files no kind reads as references: listed, never changed.
  for (const r of reads) {
    const base = r.scope.base;
    const handled = new Set([...r.docs.map((d) => lower(d.rel)), ...r.sources.scripts.map((f) => lower(f.path.slice(base.length)))]);
    for (const rel of r.scope.files) {
      // The object and terrain folders' files are what the flat files read above are made of.
      if (!/^map\//i.test(rel) || !TEXT_FILE.test(rel) || handled.has(lower(rel)) || isTriggerLayoutPath(rel) || /^map\/(objects|terrain)\//i.test(rel)) continue;
      if (/^map\/war3map\.(j|lua)$/i.test(rel)) continue;
      const text = await readTextFile(w3.workspace, base + rel).catch(() => null);
      if (text === null) continue;
      const found = textMentions(base + rel, text, subject);
      left.push(...(r.scope.dir ? found.map((u) => inSubproject(u, base, r.scope.dir!, r.wtg ?? TRIGGERS_ROOT)) : found));
    }
  }
  stillHere();

  if (blockers.length) {
    const what = subject.kind === "object" ? `${subject.id} can't get its new id` : `${subject.name} can't be renamed`;
    throw new RenameBlocked(`Not changed: ${blockers.map((b) => `${b.path} ${b.why}`).join("; ")}, so ${what} everywhere.`, title, usages, left, blockers);
  }
  const key = JSON.stringify({ u: usages.map((u) => [u.label, u.count]), l: left.map((u) => [u.label, u.count]), w: writes.map((w) => w.path), e: changedLive.map((u) => u.path), n: unsearched });
  return { title, usages, left, writes, shown: shown.filter((p) => !live.has(lower(p))), live: changedLive, unsearched, key };
}

/** In a campaign project: the usages of each object in its chapter maps kept unpacked under maps/ (their saved files),
 *  by subject, labelled with the chapter; and what couldn't be searched (a chapter whose files can't be read, a chapter
 *  map kept packed). Nothing for another project. */
export async function chapterUsages(w3: W3Api, ids: readonly string[], nameOf: (id: string) => string): Promise<{ usages: Usage[][]; unreadable: string[] }> {
  const root = w3.workspace.project()?.root;
  const files = w3.workspace.files().map((f) => f.path);
  const out = { usages: ids.map((): Usage[] => []), unreadable: [] as string[] };
  if (!root || !ids.length || !files.some((f) => /^map\/war3campaign\.w3f(\.json)?$/i.test(f))) return out;
  const stillHere = () => { if (w3.workspace.project()?.root !== root) throw new Error("The project changed while the usages were searched."); };
  const read = (path: string) => readTextFile(w3.workspace, path).catch((e) => { if (files.some((f) => lower(f) === lower(path))) throw e; return null; });
  const env: RenameEnv = { holdsIds: () => true, gameOwner: () => null, nameOf };
  for (const dir of chapterDirs(files)) {
    const base = `maps/${dir}/`;
    let r: ScopeRead;
    try {
      r = await readScope(w3, read, { base, dir, root: joinPath(root, "maps", dir), prefix: "war3map", files: files.filter((f) => lower(f).startsWith(lower(base))).map((f) => f.slice(base.length)) }, env, stillHere, noLive);
    } catch (e) {
      stillHere();
      out.unreadable.push(`${base} (${(e as Error)?.message ?? e})`);
      continue;
    }
    ids.forEach((id, i) => out.usages[i].push(...findUsages({ kind: "object", id }, r.sources).map((u) => inSubproject(u, base, dir, r.wtg ?? TRIGGERS_ROOT))));
  }
  for (const f of files) if (PACKED_CHAPTER.test(f)) out.unreadable.push(`${f} (a chapter map kept packed)`);
  return out;
}

/** Each object kind's folder under map/objects/ (object_layout.rs KINDS). */
const KIND_FOLDERS: Record<string, string> = { w3u: "units", w3t: "items", w3b: "destructables", w3d: "doodads", w3a: "abilities", w3h: "buffs", w3q: "upgrades" };
/** An object file's halves, by the flat file's half (0: war3map.*, 1: war3mapSkin.*). */
const HALF_KEYS = ["data", "skin"] as const;
const TABLES = ["original", "custom"] as const;

/** The bytes of an id as object data JSON holds it (objdata.rs Id): four printable characters, or `0x` and eight hex
 *  digits for any other; null for neither. */
function idBytes(id: string): number[] | null {
  if (/^[\x20-\x7e]{4}$/.test(id)) return [...id].map((c) => c.charCodeAt(0));
  const hex = /^0x([0-9a-fA-F]{8})$/.exec(id)?.[1];
  return hex ? [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null;
}

/** The name of an object's file in the object folders (object_layout.rs file_stem): the id, with `~` and a hex digit
 *  marking its upper-case letters; `0x` and the id's bytes in hex for an id with other characters, or one Windows keeps
 *  for a device (com1). Null for what isn't an id. */
export function objectFileStem(id: string): string | null {
  const b = idBytes(id);
  if (!b) return null;
  const alnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  if (b.every(alnum)) {
    const s = String.fromCharCode(...b);
    const mask = b.reduce((m, c) => (m << 1) | (c >= 65 && c <= 90 ? 1 : 0), 0);
    if (mask) return `${s}~${mask.toString(16)}`;
    if (!/^(com|lpt)[0-9]$/.test(s)) return s;
  }
  return `0x${b.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

type FlatObject = Record<string, unknown> & { base?: unknown; id?: unknown };

/**
 * Where the project keeps object kinds as one file per object (map/objects/, object_layout.rs), the flat files the
 * app reads (`map/war3map.w3u.json`) are made from those, and a write of a flat file is cut into them again, one half
 * at a time: an object whose id changes would lose its place in `order.txt` that way (its old file goes with the
 * second half, and a new one isn't listed), and an undo couldn't put it back. So the change of such a kind is written
 * into the object folders' own files instead: each changed object's file changed in place (its new id in a file of
 * that name), its line in `order.txt` naming the new file. Plain files: undo puts them back byte for byte.
 */
async function objectFolders(read: (path: string) => Promise<string | null>, scope: Scope, cant: (path: string, why: string) => Error) {
  const base = scope.base;
  const listed = (p: string) => scope.files.find((f) => lower(f) === lower(p));
  const rootPath = listed("map/objects/objects.json");
  let kinds: Record<string, unknown> = {};
  if (rootPath) {
    const text = await read(base + rootPath);
    try { kinds = (JSON.parse(text ?? "") as { files?: Record<string, unknown> }).files ?? {}; } catch { throw cant(base + rootPath, "is there but isn't readable JSON"); }
  }
  /** The object files changed, by their path now (in the scope). */
  const changed = new Map<string, { path: string; splice: SpliceDoc; was: string; to: string; order: string }>();
  return {
    /** Takes a changed flat object file into the object folders' files; false when its kind isn't kept there. */
    async take(d: Doc): Promise<boolean> {
      const m = /^map\/war3(?:map|campaign)(skin)?\.(w3[utbdahq])\.json$/i.exec(d.rel);
      const folder = m && KIND_FOLDERS[m[2].toLowerCase()];
      const half = m?.[1] ? 1 : 0;
      const halves = folder ? kinds[folder] as Record<string, unknown> | undefined : undefined;
      if (!folder || halves?.[HALF_KEYS[half]] === undefined) return false;
      const was = JSON.parse(d.was) as Record<string, FlatObject[]>, now = d.json as Record<string, FlatObject[]>;
      for (const [t, table] of TABLES.entries()) {
        const a = was[table] ?? [], b = now[table] ?? [];
        if (a.length !== b.length) throw cant(d.path, "would change its list of objects");
        for (let k = 0; k < a.length; k++) {
          if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
          const key = String(t ? a[k].id : a[k].base), next = String(t ? b[k].id : b[k].base);
          const stem = objectFileStem(key), nextStem = objectFileStem(next);
          if (!stem || !nextStem || a[k].base !== b[k].base || (!t && a[k].id !== b[k].id)) throw cant(d.path, `has ${key}, whose file in map/objects/ this can't work out`);
          const dir = `map/objects/${folder}/${table}`;
          let o = changed.get(`${dir}/${stem}.json`.toLowerCase());
          if (!o) {
            const path = listed(`${dir}/${stem}.json`);
            const text = path ? await read(base + path) : null;
            if (!path || text === null) throw cant(`${base}${dir}/${stem}.json`, `isn't there (the file of ${key})`);
            let splice: SpliceDoc;
            try { splice = spliceJson(text); } catch (e) { throw cant(base + path, `is there but isn't readable JSON (${(e as Error).message})`); }
            if ((t ? (splice.doc as FlatObject)?.id : (splice.doc as FlatObject)?.base) !== key) throw cant(base + path, `isn't the file of ${key}`);
            o = { path, splice, was: text, to: path, order: `${dir}/order.txt` };
            changed.set(path.toLowerCase(), o);
          }
          const doc = o.splice.doc as Record<string, unknown>;
          const at = o.path;
          const mismatch = () => cant(base + at, `doesn't hold what ${d.path} says ${key} has`);
          if (t && key !== next) { doc.id = next; o.to = `${dir}/${nextStem}.json`; }
          for (const f of Object.keys(a[k])) {
            if (f !== "base" && f !== "id") carryStrings(doc[HALF_KEYS[half]], f, a[k][f], b[k][f], mismatch);
          }
        }
      }
      return true;
    },
    /** The object folders' files to write (project paths): each changed object's (under its new name, the old one
     *  deleted) and the `order.txt` lines naming renamed ones. */
    async writes(): Promise<{ path: string; text: string | null }[]> {
      const out: { path: string; text: string | null }[] = [];
      const orders = new Map<string, Map<string, string>>();
      for (const o of changed.values()) {
        let text: string | null;
        try { text = o.splice.text(); } catch (e) { throw cant(base + o.path, `can't be changed in place (${(e as Error).message})`); }
        if (o.to === o.path) { if (text !== null) out.push({ path: base + o.path, text }); continue; }
        if (listed(o.to)) throw cant(base + o.to, "is there already");
        out.push({ path: base + o.path, text: null }, { path: base + o.to, text: text ?? o.was });
        const stem = (p: string) => p.slice(p.lastIndexOf("/") + 1, -".json".length);
        if (!orders.has(o.order)) orders.set(o.order, new Map());
        orders.get(o.order)!.set(stem(o.path), stem(o.to));
      }
      for (const [order, renamed] of orders) {
        const path = listed(order);
        // None: the default order (by id), which the new id gives a place of its own in.
        if (!path) continue;
        const text = await read(base + path);
        if (text === null) continue;
        const lines = text.split("\n").map((line) => {
          const cr = line.endsWith("\r") ? "\r" : "";
          const name = renamed.get((cr ? line.slice(0, -1) : line).trim());
          return name === undefined ? line : `${name}${cr}`;
        });
        const next = lines.join("\n");
        if (next !== text) out.push({ path: base + path, text: next });
      }
      return out;
    },
  };
}

/** Puts the strings that differ between `before` and `after` (`into[key]` as the flat file had it, and as the rename
 *  left it) into `into[key]`, which must hold the same; anything else changed fails through `mismatch`. */
function carryStrings(into: unknown, key: string | number, before: unknown, after: unknown, mismatch: () => Error): void {
  if (before === after) return;
  const node = into as Record<string | number, unknown> | undefined;
  if (typeof before === "string" && typeof after === "string") {
    if (node?.[key] !== before) throw mismatch();
    node[key] = after;
    return;
  }
  if (!before || !after || typeof before !== "object" || typeof after !== "object" || Array.isArray(before) !== Array.isArray(after)) throw mismatch();
  const b = before as Record<string, unknown>, a = after as Record<string, unknown>;
  if (Object.keys(b).length !== Object.keys(a).length) throw mismatch();
  for (const k of Object.keys(b)) carryStrings(node?.[key], Array.isArray(b) ? Number(k) : k, b[k], a[k], mismatch);
}

/** The environment of a rename from the game's object data (which fields hold ids, the game's ids) and the campaign's
 *  objects of a chapter map. Throws, saying why, when that can't be told. */
async function gameEnv(w3: W3Api): Promise<RenameEnv> {
  const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
  const types = new Map<string, Map<string, string>>();
  const game = new Map<string, string>();
  for (const [ext] of OBJECT_KINDS) {
    let kd: Awaited<ReturnType<typeof loadKind>>;
    try { kd = await loadKind(w3, ext); } catch (e) {
      throw new Error(`The game's object data couldn't be read (${(e as Error)?.message ?? e}), so it can't be told which fields hold ids and which ids the game has.`);
    }
    types.set(ext, new Map(kd.fields.map((f) => [f.id, f.type])));
    for (const id of kd.baseIds) game.set(id, kd.names.get(id) ?? id);
  }
  // A chapter map's campaign has custom objects of its own, which the map sees as if they were its.
  const campaign = await findCampaign(w3);
  const theirs = new Set<string>();
  if (campaign) {
    for (const [ext] of OBJECT_KINDS) {
      const f = await readCampaignObjects<{ custom?: { id?: unknown }[] }>(w3, campaign, ext);
      for (const o of f?.custom ?? []) if (typeof o?.id === "string") theirs.add(o.id);
    }
  }
  // The map's custom objects by the names the Object Editor shows (labels of the preview).
  const names = new Map<string, string>();
  if (objects) {
    for (const id of await customIds(w3)) {
      const n = await objects.name(id.id).catch(() => undefined);
      if (n) names.set(id.id, n);
    }
  }
  return {
    holdsIds: (ext, field) => typeHoldsIds(types.get(ext)?.get(field)),
    gameOwner: (id) => (game.has(id) ? { by: "game", name: `${game.get(id)} (${id})` } : theirs.has(id) ? { by: "custom", label: "campaign object", name: id } : null),
    nameOf: (id) => names.get(id) ?? game.get(id) ?? id,
  };
}

/** The map's custom objects as their saved files list them (for picking one and naming them); a file that can't be
 *  read lists none (the rename itself reads them strictly). */
async function customIds(w3: W3Api): Promise<{ id: string; ext: string; label: string }[]> {
  const out: { id: string; ext: string; label: string }[] = [];
  const listed = new Set(w3.workspace.files().map((f) => lower(f.path)));
  // A campaign's own objects are war3campaign.*.
  const prefix = listed.has("map/war3campaign.w3f.json") || listed.has("map/war3campaign.w3f") ? "war3campaign" : "war3map";
  for (const [ext, label] of OBJECT_KINDS) {
    const path = `map/${prefix}.${ext}.json`;
    if (!listed.has(path)) continue;
    let f: { custom?: { id?: unknown }[] } | null = null;
    try { f = JSON.parse(await w3.workspace.readText(path)); } catch { f = null; }
    for (const o of Array.isArray(f?.custom) ? f.custom : []) if (typeof o?.id === "string") out.push({ id: o.id, ext, label });
  }
  return out;
}

/** What the Usages view shows of a plan: the references that change, what stays, and the files that keep it from being
 *  done (a refused rename's). */
export interface RenamePreview { title: string; usages: Usage[]; left: Usage[]; blockers?: Blocker[]; unsearched?: string[] }

const LAYOUT_OR_RAW_TRIGGERS = /^map\/(triggers\/|war3map\.(wtg|wct)$)/i;
const OBJECT_FILE = /^map\/war3(map|campaign)\.w3[utbdahq]\.json$/i;

/** Whether the rename can take its change into the unsaved state `m` of the editor of `path` (a project path) instead
 *  of the file: a text editor on a file it reads as text (not the trigger files, which it reads through the backend,
 *  nor a script outside map/, which it never changes), the Object Editor of a kind's object file, the Trigger Editor. */
export function takesLive(path: string, m: LiveModel | null, others: readonly LiveModel[] = []): boolean {
  if (!m) return false;
  const p = path.replace(/\\/g, "/");
  // A chapter map's files under maps/<dir>/ in a campaign project are its own map/ folder.
  const rel = p.replace(/^maps\/[^/]+\//i, "");
  if (m.kind === "text") {
    if (LAYOUT_OR_RAW_TRIGGERS.test(rel) || (SCRIPT.test(p) && !/^map\//i.test(rel))) return false;
    // A file another such editor holds (an Object Editor's Skin file) would be read from that one.
    return !others.some((o) => o !== m && o.paths.some((q) => lower(q) === lower(p)));
  }
  if (m.kind === "objects") return OBJECT_FILE.test(rel);
  return m.kind === "triggers" && p === rel && /^map\/(triggers|war3map\.wtg)$/i.test(p);
}

/** Before a rename: the editors with unsaved changes (other than view state). Those whose state it can change instead
 *  of their files (takesLive) stay as they are; the others are saved, after the user agreed for exactly those files
 *  (the rename reads and writes the saved files and never writes behind such an editor's back). The editors it changes
 *  in place, by path; null when the user said no; throws when a file still has unsaved changes after its save. */
export async function saveFirst(w3: W3Api, title: string): Promise<Map<string, LiveModel> | null> {
  if (w3.editors.unsavedPaths().length) await w3.editors.saveViewOnly();
  const sort = () => {
    const unsaved = w3.editors.unsavedPaths();
    const models = unsaved.map((p) => w3.editors.live(p));
    const found = models.filter((m): m is LiveModel => !!m);
    const live = new Map<string, LiveModel>(), rest: string[] = [];
    unsaved.forEach((p, i) => { if (takesLive(p, models[i], found)) live.set(lower(p), models[i]!); else rest.push(p); });
    return { live, rest };
  };
  const { rest } = sort();
  if (rest.length) {
    const answer = await w3.window.showWarning(`${title}: ${rest.join(", ")} ${rest.length === 1 ? "has" : "have"} unsaved changes in an editor the rename can't change: save ${rest.length === 1 ? "it" : "them"} first?`, "Save and Continue", "Cancel");
    if (answer !== "Save and Continue") return null;
    for (const p of rest) await w3.editors.save(p);
  }
  const now = sort();
  if (now.rest.length) throw new Error(`Not changed: ${now.rest.join(", ")} still ${now.rest.length === 1 ? "has" : "have"} unsaved changes in the editor.`);
  return now.live;
}

const count = (list: readonly Usage[]) => list.reduce((n, u) => n + u.count, 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function registerRename(w3: W3Api, preview: (p: RenamePreview | null) => Promise<void>): Disposable {
  const fail = (e: unknown) => { void w3.window.showError(String((e as Error)?.message ?? e)); };
  let running = false;

  /** Asks, shows the preview, applies. The plan's summary, or null when it was cancelled. */
  const rename = async (subject: RenameSubject, to: string): Promise<{ references: number; places: number; files: string[]; left: number; editors: string[]; unsearched: string[] } | null> => {
    if (running) throw new Error("A rename is under way: wait for it to end.");
    running = true;
    try {
      const root = requireMap(w3, "rename in").root;
      // Editors whose unsaved state can't take the change are asked about before the preview, naming the files; the
      // others take it in their state.
      const what = subject.kind === "object" ? `Change Object Id ${subject.id}` : `Rename Variable ${subject.name}`;
      const live = await saveFirst(w3, what);
      if (!live) return null;
      if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");
      const env = await gameEnv(w3);
      const disk = (path: string) => readTextFile(w3.workspace, path).catch((e) => {
        if (w3.workspace.files().some((f) => lower(f.path) === lower(path))) throw e;
        return null;
      });
      let plan: RenamePlan;
      try {
        plan = await w3.window.withProgress("Finding what changes…", () => planRename(w3, disk, subject, to, env, live));
      } catch (e) {
        // Refused for files it can't change: the preview lists what it would change and exactly those files.
        if (e instanceof RenameBlocked && w3.workspace.project()?.root === root) await preview({ title: `${e.title} (refused)`, usages: e.usages, left: e.left, blockers: e.blockers });
        throw e;
      }
      if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");
      await preview({ title: `${plan.title} (preview)`, usages: plan.usages, left: plan.left, unsearched: plan.unsearched });
      const n = count(plan.usages), stays = count(plan.left);
      const editorsSaid = plan.live.length ? ` and in the unsaved ${plan.live.length === 1 ? "editor" : "editors"} of ${plan.live.map((u) => u.path).join(", ")} (${plan.live.length === 1 ? "it stays" : "they stay"} unsaved)` : "";
      const unsearchedSaid = plan.unsearched.length
        ? ` Not searched and not changed: ${plan.unsearched.join(", ")} (${plan.unsearched.length === 1 ? "a chapter map" : "chapter maps"} kept packed; a reference there keeps the old ${subject.kind === "object" ? "id" : "name"}).`
        : "";
      const text = `${plan.title}: ${plural(n, "reference")} in ${plural(plan.usages.length, "place")} change, in ${plural(plan.shown.length, "file")}${editorsSaid} (the Usages view lists them)`
        + (stays ? `; ${plural(stays, "mention")} as text (in a string, a comment, a tooltip) ${stays === 1 ? "stays" : "stay"} as ${stays === 1 ? "it is" : "they are"}` : "")
        + `.${unsearchedSaid} Change it?`;
      const answer = await w3.window.showWarning(text, "Change", "Cancel");
      if (answer !== "Change") return null;
      if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");

      const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
      const editIt = edits.editRecord ? edits.editRecord.bind(edits) : (t: string, c: Parameters<McpEditsService["edit"]>[1], f?: Parameters<McpEditsService["edit"]>[2]) => edits.edit(t, c, f).then((ok) => (ok ? -1 : null));
      const terrain = terrainPath(w3.workspace.files().map((f) => f.path));
      let written: string[] = [];
      /** The open editors of what changed start anew (their undo held the old names), after the edit and its undo. */
      const reopen = async () => {
        if (w3.workspace.project()?.root !== root) return;
        const open = new Set(w3.editors.openPaths().map(lower));
        const paths = new Set(written.filter((p) => open.has(lower(p))));
        if (written.some(isTriggerLayoutPath)) paths.add(TRIGGERS_DIR);
        if (terrain && open.has(lower(terrain)) && written.some((p) => /^map\/war3map(units)?\.doo|^map\/war3map(skin)?\.w3[iutbd]/i.test(p))) paths.add(terrain);
        const kept: string[] = [];
        for (const p of paths) if ((await w3.editors.reopen(p)) > 0) kept.push(p);
        if (kept.length) void w3.window.showWarning(`${kept.join(", ")} kept ${kept.length === 1 ? "its" : "their"} undo history through "${plan.title}": an undo there can bring back the old ${subject.kind === "object" ? "id" : "name"}.`);
      };
      // The editors that keep their unsaved state through the edit (the change goes into theirs): never written.
      const held = [...live.values()].flatMap((m) => m.paths);
      if (held.length && !edits.editRecord) throw new Error("Not changed: this edit log can't leave unsaved editors as they are. Save them first.");
      /** The changes the open editors took (each one undo step of theirs). */
      const steps: { path: string; step: LiveStep }[] = [];
      /** The editors handed on are still the unsaved ones of their files: one saved or closed meanwhile would leave its
       *  file with the old name (saved: its file is read instead; closed: its unsaved state is gone). */
      const stillLive = () => {
        const gone = [...live.values()].filter((m) => w3.editors.live(m.paths[0]) !== m).map((m) => m.paths[0]);
        if (gone.length) throw new Error(`Not changed: ${gone.join(", ")} ${gone.length === 1 ? "was" : "were"} saved or closed while this was worked out. Try again.`);
      };
      const change: Parameters<McpEditsService["edit"]>[1] = async (read) => {
        if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");
        stillLive();
        // Worked out again from the files and editors as they are now: what was previewed must still be what happens.
        const now = await planRename(w3, read, subject, to, env, live);
        if (now.key !== plan.key) throw new Error("Not changed: the map changed after the preview. Run it again to see what changes now.");
        // The editors still hold what this was worked out from (nothing awaited from here to their change).
        stillLive();
        const edited = now.live.filter((u) => JSON.stringify(u.model.read()) !== u.was);
        if (edited.length) throw new Error(`Not changed: ${edited.map((u) => u.path).join(", ")} ${edited.length === 1 ? "was" : "were"} edited while this was worked out. Try again.`);
        for (const u of now.live) steps.push({ path: u.path, step: u.model.apply(u.state, plan.title) });
        written = now.shown;
        return now.writes;
      };
      let id: number | null;
      try {
        id = held.length ? await edits.editRecord!(plan.title, change, async () => { await reopen(); }, undefined, { held }) : await editIt(plan.title, change, async () => { await reopen(); });
      } catch (e) {
        // The files weren't written: the editors' change goes too.
        const kept = [...steps].reverse().filter((s) => !s.step.undo()).map((s) => s.path);
        if (kept.length) throw new Error(`${(e as Error)?.message ?? e} ${kept.join(", ")} ${kept.length === 1 ? "was" : "were"} edited meanwhile and ${kept.length === 1 ? "keeps" : "keep"} the change, unsaved: Undo there takes it back.`);
        throw e;
      }
      if (id === null && !steps.length) { void w3.window.showInfo("Nothing to change."); return { references: 0, places: 0, files: [], left: count(plan.left), editors: [], unsearched: plan.unsearched }; }
      const editorPaths = steps.map((s) => s.path);
      let offer: Disposable | null = null;
      /** The editors' steps can still be taken back (each is its editor's newest). */
      const editorsUndoable = () => steps.every((s) => s.step.undoable());
      const undo = async () => {
        offer?.dispose();
        const stuck = steps.filter((s) => !s.step.undoable());
        if (stuck.length) { void w3.window.showWarning(`"${plan.title}" can't be undone here: ${stuck.map((s) => s.path).join(", ")} ${stuck.length === 1 ? "was" : "were"} edited after it (Undo there takes back the editor's own steps).`); return; }
        if (id !== null) {
          if (id < 0 || !edits.undoEdit) { await w3.commands.execute("w3.mcp.undo"); return; }
          const undone = await edits.undoEdit(id, { held });
          if (!undone) { void w3.window.showInfo(`"${plan.title}" can't be undone here: another edit came after it.`); return; }
        }
        // The files are back: the editors' change goes too, newest first.
        const left = [...steps].reverse().filter((s) => !s.step.undo());
        if (left.length) void w3.window.showWarning(`"${plan.title}": the files are back, but ${left.map((s) => s.path).join(", ")} ${left.length === 1 ? "was" : "were"} edited meanwhile and ${left.length === 1 ? "keeps" : "keep"} the new ${subject.kind === "object" ? "id" : "name"}.`);
        else void w3.window.showInfo(`Undone: ${plan.title}`);
      };
      const reported = () => undo().catch(fail);
      if (id === null || (id >= 0 && edits.newest)) {
        const newest = edits.newest?.bind(edits);
        offer = w3.editors.offerUndo({ label: plan.title, live: () => w3.workspace.project()?.root === root && (id === null || newest?.() === id) && editorsUndoable(), undo: reported, editors: editorPaths });
      }
      await preview({ title: `${plan.title}: done`, usages: plan.usages, left: plan.left, unsearched: plan.unsearched });
      const inEditors = editorPaths.length ? ` and in the unsaved ${editorPaths.length === 1 ? "editor" : "editors"} of ${editorPaths.join(", ")} (save ${editorPaths.length === 1 ? "it" : "them"} to keep it)` : "";
      void w3.window.showInfo(`${plan.title}: ${plural(n, "reference")} changed in ${plural(written.length, "file")}${inEditors}. Ctrl+Z takes it back.${unsearchedSaid}`, "Undo")
        .then((a) => { if (a === "Undo") void reported(); });
      return { references: n, places: plan.usages.length, files: written, left: stays, editors: editorPaths, unsearched: plan.unsearched };
    } finally {
      running = false;
    }
  };

  /** The custom object to change, picked. */
  const pickObject = async (): Promise<string | undefined> => {
    requireMap(w3, "rename in");
    const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
    const items: { label: string; description: string; value: string }[] = [];
    for (const o of await customIds(w3)) items.push({ label: (await objects?.name(o.id).catch(() => undefined)) ?? o.id, description: `${o.label} ${o.id}`, value: o.id });
    if (!items.length) throw new Error("This map has no custom objects.");
    return (await w3.window.quickPick(items, { placeholder: "Change Object Id: which custom object?" }))?.value;
  };
  const pickVariable = async (): Promise<string | undefined> => {
    requireMap(w3, "rename in");
    const layout = await w3.workspace.readTriggers();
    const names = layout?.file.variables.map((v) => v.name) ?? [];
    if (!names.length) throw new Error("This map has no variables.");
    return (await w3.window.quickPick(names.map((n) => ({ label: n, value: n })), { placeholder: "Rename Variable: which variable?" }))?.value;
  };

  const subs: Disposable[] = [
    // Palette: asks which and what; menus give the object or variable; tools and the smoke give both.
    w3.commands.register("w3.usages.changeObjectId", async (id?: unknown, to?: unknown) => {
      try {
        const from = typeof id === "string" && id ? id : await pickObject();
        if (!from) return null;
        const next = typeof to === "string" ? to : (await w3.window.inputBox({ prompt: `New id for ${from} (four letters or digits; every reference follows)`, value: from }))?.trim();
        if (next === undefined) return null;
        return await rename({ kind: "object", id: from }, next);
      } catch (e) { fail(e); throw e; }
    }),
    w3.commands.register("w3.usages.renameVariable", async (name?: unknown, to?: unknown) => {
      try {
        const from = typeof name === "string" && name ? name.replace(/^udg_/, "") : await pickVariable();
        if (!from) return null;
        const next = typeof to === "string" ? to : (await w3.window.inputBox({ prompt: `New name for ${from} (its GUI and script references follow)`, value: from }))?.trim();
        if (next === undefined) return null;
        return await rename({ kind: "variable", name: from }, next.replace(/^udg_/, ""));
      } catch (e) { fail(e); throw e; }
    }),
  ];
  return { dispose: () => { for (const s of subs) s.dispose(); } };
}
