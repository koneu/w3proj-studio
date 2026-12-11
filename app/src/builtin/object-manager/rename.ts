// Rename across the map: Change Object Id… (a custom object's rawcode) and Rename Variable… (a trigger variable), with
// every reference following, in every file at once, as one undoable edit (the MCP edit log, as Adjust Map String IDs).
//
// The references are the search's (lib/usages.ts REF_KINDS) over the project's files as saved: object data (and their
// Skin halves), placed units and doodads, the map info, the trigger folders, the script files. Their JSON is changed in
// place (lib/formats/jsonsplice: only the changed strings are written; everything else stays byte for byte), the
// triggers through the backend's own trigger writer (only changed files). Nothing is written while an editor has
// unsaved changes (the edit log refuses, naming them), a file kept raw or outside map/ that would need a change refuses
// the whole rename (naming it), and what only mentions the subject as text (a string, a comment, a tooltip, a file no
// kind reads) stays as it is and is listed as not changed. A preview in the Usages view comes first.

import type { Disposable, W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, OBJECTS_SERVICE, type McpEditsService, type ObjectsService } from "../../extensions/services";
import { readTextFile } from "../../lib/formats/wts";
import { orNullIfMissing } from "../../lib/oserror";
import { spliceJson, type SpliceDoc } from "../../lib/formats/jsonsplice";
import { requireMap } from "../../lib/formats/mapdoc";
import { findCampaign, readCampaignObjects } from "../../lib/objects/campaign";
import { typeHoldsIds } from "../../lib/objects/idfields";
import { loadKind } from "../../lib/objects/metadata";
import { objectIdProblem, renameInSources, variableNameProblem, type IdOwner } from "../../lib/rename";
import { scriptHash, SCRIPT_STAMP } from "../../lib/script/guard";
import { terrainPath } from "../../lib/terrain/w3etext";
import { isTriggerLayoutPath, readTriggerFiles, TRIGGERS_DIR, TRIGGERS_ROOT, wtgPath, WTG_RAW, WCT_RAW } from "../../lib/triggers/project";
import { parseTriggerData } from "../../lib/triggers/triggerdata";
import type { CustomTextFile, TriggerFile } from "../../lib/triggers/wtg";
import { textMentions, type RenameSubject, type Usage, type UsageSources } from "../../lib/usages";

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

/** A map file as JSON: its project form, changed in place, or a raw file read through its codec (never written). */
interface Doc { path: string; json: unknown; splice: SpliceDoc | null; was: string }

/** What a rename would do: the references (by kind, for the preview), what it leaves, the files it writes; or why it
 *  can't be done. `key` tells whether the files are still as the preview read them. */
export interface RenamePlan {
  title: string;
  usages: Usage[];
  left: Usage[];
  writes: { path: string; text: string | null }[];
  key: string;
}

const SCRIPT = /\.(j|lua)$/i;
/** Text files whose mentions of the subject are listed as left (no kind reads them as references). */
const TEXT_FILE = /\.(txt|slk|ai|ini|fdf|json|wts|md|toml|j|lua)$/i;
const lower = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/** Reads the map's referencing files (through `read`, the edit log's reader inside the edit) and renames the subject in
 *  them: the plan. Throws, naming the reason, when it can't be done (nothing written then). */
export async function planRename(w3: W3Api, read: (path: string) => Promise<string | null>, subject: RenameSubject, to: string, env: RenameEnv): Promise<RenamePlan> {
  const root = requireMap(w3, "rename in").root;
  await w3.workspace.filesReady();
  const files = w3.workspace.files().map((f) => f.path);
  const listed = (p: string) => files.find((f) => lower(f) === lower(p));
  const stillHere = () => { if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile."); };
  if (files.some((f) => /^map\/war3campaign\.w3f(\.json)?$/i.test(f))) throw new Error("This is a campaign project: change ids and variables in its chapter maps.");

  /** A map file by its name under map/ ("war3map.w3u"): its JSON form, else the raw file (read only), else null. */
  const docOf = async (name: string): Promise<Doc | null> => {
    const json = listed(`map/${name}.json`);
    if (json) {
      const text = await read(json);
      if (text === null) return null;
      let splice: SpliceDoc;
      try { splice = spliceJson(text); } catch (e) { throw new Error(`Not changed: ${json} is there but isn't readable JSON (${(e as Error).message}), so the references in it can't be told.`); }
      return { path: json, json: splice.doc, splice, was: "" };
    }
    const raw = listed(`map/${name}`);
    if (!raw) return null;
    let decoded: unknown;
    try { decoded = JSON.parse(await w3.backend.invoke<string>("codec_decode", { root, path: raw })); } catch (e) {
      throw new Error(`Not changed: ${raw} can't be read (${(e as Error)?.message ?? e}), so the references in it can't be told.`);
    }
    return { path: raw, json: decoded, splice: null, was: JSON.stringify(decoded) };
  };

  // Object data: each kind's file and its Skin half (one list per kind, as the search looks at them).
  const docs: Doc[] = [];
  const kinds: UsageSources["kinds"] = [];
  for (const [ext, label] of OBJECT_KINDS) {
    const objects: UsageSources["kinds"][number]["objects"] = [];
    for (const name of [`war3map.${ext}`, `war3mapSkin.${ext}`]) {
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
    if (!d) return [];
    const list = (d.json as Record<string, unknown>)?.[key];
    if (!Array.isArray(list)) throw new Error(`Not changed: ${d.path} has no list of ${key}, so the references in it can't be told.`);
    docs.push(d);
    return list as UsageSources["units"];
  };
  const units = await placedOf("war3mapUnits.doo", "units");
  const doodads = await placedOf("war3map.doo", "doodads");
  const info = await docOf("war3map.w3i");
  if (info) docs.push(info);
  const doodadDoc = docs.find((d) => /war3map\.doo(\.json)?$/i.test(d.path));
  // Special doodads (cliffs and the like) hold doodad ids no reference kind rewrites.
  if (subject.kind === "object" && (doodadDoc?.json as { specials?: { id?: unknown }[] } | undefined)?.specials?.some?.((x) => x?.id === subject.id)) {
    throw new Error(`Not changed: special doodads in ${doodadDoc!.path} are of type ${subject.id}, which this can't change.`);
  }

  // The triggers: the trigger folders through the backend, or raw war3map.wtg / .wct (read only).
  const wtg = wtgPath(w3.workspace.files());
  let triggers: TriggerFile | null = null, custom: CustomTextFile | null = null;
  let layout: Awaited<ReturnType<W3Api["workspace"]["readTriggers"]>> = null;
  if (wtg && lower(wtg) === TRIGGERS_ROOT) {
    layout = await w3.workspace.readTriggers();
    if (!layout) throw new Error(`Not changed: ${TRIGGERS_DIR}/ can't be read, so the references in the triggers can't be told.`);
    triggers = structuredClone(layout.file);
    custom = structuredClone(layout.custom);
  } else if (wtg) {
    try {
      const r = await readTriggerFiles(w3.workspace, wtg, async () => parseTriggerData(await w3.game.readText("UI\\TriggerData.txt")));
      triggers = r.file;
      custom = r.custom;
    } catch (e) {
      throw new Error(`Not changed: ${wtg} is kept raw and can't be read (${(e as Error)?.message ?? e}), so the references in the triggers can't be told.`);
    }
  }
  const triggersWere = JSON.stringify([triggers, custom]);
  stillHere();

  // Script files: every .j and .lua of the project but the trigger folders' (their texts are the triggers' own) and
  // build/. The map script only where nothing makes it again: a generated one is the triggers' (made after the save),
  // and so is a kept one Studio wrote last (its stamp: the save after the rename regenerates it).
  const scripts: UsageSources["scripts"] = [];
  const scriptsWere = new Map<string, string>();
  for (const path of files) {
    if (!SCRIPT.test(path) || /^build\//i.test(path) || isTriggerLayoutPath(path) || /^\.w3proj\//i.test(path)) continue;
    const isMapScript = /^map\/war3map\.(j|lua)$/i.test(path);
    if (isMapScript && layout?.script === "generated") continue;
    // One outside map/ is never written (a change there refuses), so it isn't read through the edit's reader.
    const text = await (/^map\//i.test(path) ? read(path) : readTextFile(w3.workspace, path))
      .catch((e) => { throw new Error(`Not changed: ${path} can't be read (${(e as Error)?.message ?? e}), so the references in it can't be told.`); });
    if (text === null) continue;
    if (isMapScript && triggers) {
      // A stamp that is there but can't be read refuses: whose script it is can't be told.
      const stamp = await orNullIfMissing(w3.workspace.readText(SCRIPT_STAMP));
      if (stamp !== null && stamp.trim() === scriptHash(text)) continue;
    }
    scripts.push({ path, text, generated: false });
    scriptsWere.set(path, text);
  }
  stillHere();

  const sources: UsageSources = {
    triggers, custom, scripts, kinds, units, doodads,
    itemTables: (info?.json as { itemTables?: unknown } | undefined)?.itemTables,
    mapInfo: info?.json, nameOf: env.nameOf,
    language: layout?.language ?? "jass",
    holdsIds: env.holdsIds,
  };

  // Allowed? Checked against the map as it is now.
  let title: string;
  if (subject.kind === "object") {
    const kind = kinds.find((k) => k.objects.some((o) => o.id === subject.id));
    const own = kind?.objects.find((o) => o.id === subject.id);
    if (!kind || !own) throw new Error(`${subject.id} isn't a custom object of this map.`);
    const owner = (id: string): IdOwner => {
      const k = kinds.find((x) => x.objects.some((o) => o.id === id));
      return k ? { by: "custom", label: k.label, name: env.nameOf(id) } : env.gameOwner(id);
    };
    const problem = objectIdProblem({ from: subject.id, to, ext: kind.ext, base: own.base }, owner);
    if (problem) throw new Error(problem);
    title = `Change Object Id ${subject.id} to ${to}`;
  } else {
    if (!triggers) throw new Error("This map has no triggers, so it has no variables.");
    const problem = variableNameProblem(subject.name, to, triggers.variables.map((v) => v.name));
    if (problem) throw new Error(problem);
    title = `Rename Variable ${subject.name} to ${to}`;
  }

  const { usages, left } = renameInSources(subject, to, sources);

  // What it writes. A file that can't take the change refuses all of it: never half a rename.
  const writes: RenamePlan["writes"] = [];
  const cant = (path: string, why: string) => new Error(`Not changed: ${path} ${why}, so ${subject.kind === "object" ? `${subject.id} can't get its new id` : `${subject.name} can't be renamed`} everywhere.`);
  for (const d of docs) {
    if (d.splice) {
      let text: string | null;
      try { text = d.splice.text(); } catch (e) { throw cant(d.path, `can't be changed in place (${(e as Error).message})`); }
      if (text !== null) writes.push({ path: d.path, text });
    } else if (JSON.stringify(d.json) !== d.was) throw cant(d.path, "is kept raw in this project and refers to it");
  }
  if (JSON.stringify([triggers, custom]) !== triggersWere) {
    if (!layout) throw cant(wtg ?? WTG_RAW, `is kept raw in this project${custom ? ` (with ${WCT_RAW})` : ""} and refers to it`);
    const plan = await w3.workspace.planTriggers({ file: triggers!, custom: custom!, stored: layout.stored });
    writes.push(...plan.write, ...plan.delete.map((path) => ({ path, text: null })));
  }
  for (const f of scripts) {
    if (f.text === scriptsWere.get(f.path)) continue;
    if (!/^map\//i.test(f.path)) throw cant(f.path, "is outside map/ (where this changes files) and refers to it");
    writes.push({ path: f.path, text: f.text });
  }
  stillHere();

  // Mentions in files no kind reads as references: listed, never changed.
  const handled = new Set([...docs.map((d) => lower(d.path)), ...scripts.map((f) => lower(f.path))]);
  for (const path of files) {
    // The object and terrain folders' files are what the flat files read above are made of.
    if (!/^map\//i.test(path) || !TEXT_FILE.test(path) || handled.has(lower(path)) || isTriggerLayoutPath(path) || /^map\/(objects|terrain)\//i.test(path)) continue;
    if (/^map\/war3map\.(j|lua)$/i.test(path)) continue;
    const text = await readTextFile(w3.workspace, path).catch(() => null);
    if (text !== null) left.push(...textMentions(path, text, subject));
  }
  stillHere();

  const key = JSON.stringify({ u: usages.map((u) => [u.label, u.count]), l: left.map((u) => [u.label, u.count]), w: writes.map((w) => w.path) });
  return { title, usages, left, writes, key };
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
  for (const [ext, label] of OBJECT_KINDS) {
    const path = `map/war3map.${ext}.json`;
    if (!listed.has(path)) continue;
    let f: { custom?: { id?: unknown }[] } | null = null;
    try { f = JSON.parse(await w3.workspace.readText(path)); } catch { f = null; }
    for (const o of Array.isArray(f?.custom) ? f.custom : []) if (typeof o?.id === "string") out.push({ id: o.id, ext, label });
  }
  return out;
}

/** What the Usages view shows of a plan: the references that change and what stays. */
export interface RenamePreview { title: string; usages: Usage[]; left: Usage[] }

const count = (list: readonly Usage[]) => list.reduce((n, u) => n + u.count, 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function registerRename(w3: W3Api, preview: (p: RenamePreview | null) => Promise<void>): Disposable {
  const fail = (e: unknown) => { void w3.window.showError(String((e as Error)?.message ?? e)); };
  let running = false;

  /** Asks, shows the preview, applies. The plan's summary, or null when it was cancelled. */
  const rename = async (subject: RenameSubject, to: string): Promise<{ references: number; places: number; files: string[]; left: number } | null> => {
    if (running) throw new Error("A rename is under way: wait for it to end.");
    running = true;
    try {
      const root = requireMap(w3, "rename in").root;
      // The edit log refuses while anything is unsaved; said before the preview, naming the files.
      if (w3.editors.unsavedPaths().length) await w3.editors.saveViewOnly();
      const unsaved = w3.editors.unsavedPaths();
      if (unsaved.length) throw new Error(`Not changed: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes in the editor. Save or discard them first, then try again.`);
      const env = await gameEnv(w3);
      const disk = (path: string) => readTextFile(w3.workspace, path).catch((e) => {
        if (w3.workspace.files().some((f) => lower(f.path) === lower(path))) throw e;
        return null;
      });
      const plan = await w3.window.withProgress("Finding what changes…", () => planRename(w3, disk, subject, to, env));
      if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");
      await preview({ title: `${plan.title} (preview)`, usages: plan.usages, left: plan.left });
      const n = count(plan.usages), stays = count(plan.left);
      const text = `${plan.title}: ${plural(n, "reference")} in ${plural(plan.usages.length, "place")} change, in ${plural(plan.writes.length, "file")} (the Usages view lists them)`
        + (stays ? `; ${plural(stays, "mention")} as text (in a string, a comment, a tooltip) ${stays === 1 ? "stays" : "stay"} as ${stays === 1 ? "it is" : "they are"}` : "")
        + ". Change it?";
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
      const id = await editIt(plan.title, async (read) => {
        if (w3.workspace.project()?.root !== root) throw new Error("Not changed: another project was opened meanwhile.");
        // Worked out again from the files as they are now: what was previewed must still be what happens.
        const now = await planRename(w3, read, subject, to, env);
        if (now.key !== plan.key) throw new Error("Not changed: the map changed after the preview. Run it again to see what changes now.");
        written = now.writes.map((w) => w.path);
        return now.writes;
      }, async () => { await reopen(); });
      if (id === null) { void w3.window.showInfo("Nothing to change."); return { references: 0, places: 0, files: [], left: count(plan.left) }; }
      let offer: Disposable | null = null;
      const undo = async () => {
        offer?.dispose();
        if (id < 0 || !edits.undoEdit) { await w3.commands.execute("w3.mcp.undo"); return; }
        const undone = await edits.undoEdit(id);
        void w3.window.showInfo(undone ? `Undone: ${undone}` : `"${plan.title}" can't be undone here: another edit came after it.`);
      };
      const reported = () => undo().catch(fail);
      if (id >= 0 && edits.newest) {
        const newest = edits.newest.bind(edits);
        offer = w3.editors.offerUndo({ label: plan.title, live: () => w3.workspace.project()?.root === root && newest() === id, undo: reported });
      }
      await preview({ title: `${plan.title}: done`, usages: plan.usages, left: plan.left });
      void w3.window.showInfo(`${plan.title}: ${plural(n, "reference")} changed in ${plural(written.length, "file")}. Ctrl+Z takes it back.`, "Undo")
        .then((a) => { if (a === "Undo") void reported(); });
      return { references: n, places: plan.usages.length, files: written, left: stays };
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
