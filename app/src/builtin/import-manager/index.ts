// Import Manager: the map's imported files (war3map.imp) like the World
// Editor's Import Manager. Imported files are ordinary files in the project's
// map folder; the list says which of them the map registers and under which
// archive path. Changes apply at once: the files on disk move, and the list is
// written right after (so the two never disagree).

import { RowCache, placeRows } from "../../lib/rowcache";
import { DueTimer } from "../../lib/settle";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { IMPORTS_SERVICE, type ImportsService } from "../../extensions/services";
import { Listeners } from "../../lib/listeners";
import { formatBytes, h } from "../../workbench/dom";
import { findPathRefs, findPathRefsOf, updatePathRefs } from "./references";
import { soundSiblings } from "./siblings";
import { clickSelection } from "../../lib/selection";
import { BusyQueue } from "../../lib/busyqueue";
import { projectOpening, projectWithFiles, requireMap } from "../../lib/formats/mapdoc";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { FILTERS, capList, nextSort, passes, sortRows, totals, typeOptions, type FilterValues, type RowFacts, type Sort, type SortKey } from "./view";
import { archivePath, CAMPAIGN_IMPORT_FOLDER, classicPathOf, CUSTOM_PATH_FLAGS, entryCandidates, hasModeVersions, IMPORT_FOLDER, importPath, importRows, importTreePath, isMapFile, isJunkFile, kindOf, modeMove, newEntryFlags, pathForUse, projectPath, rowEntries, rowMoves, samePath, sidePathOf, SIDES, takenWithVersions, unlistedFiles, type ImportEntry, type ImportRow, type Side, type UseIn } from "../../lib/imports";
import { bringsTextures, followingTextures, modelTextures, shownEntry, SIDE_NAME, SIDE_PREFER, textureHeld, texturesToMove, versionsToAdd, versionToAdd } from "./versions";
import type { FileInfo } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { ModelPreview } from "../../lib/model/preview";
import { previewKey } from "./previewkind";
import { replaceFile, stepReplace, UNDO_LIMIT, type ReplaceFs, type ReplaceStep } from "./replace";
import { keepFiles, removeStep, stepRemove, type RemoveStep } from "./remove";
import { stepPath, type PathFs, type PathStep } from "./path";
import { listWriter } from "./listwrite";
import { findCampaign } from "../../lib/objects/campaign";
import { editMapDoc } from "../../extensions/mcpdocs";
import { restoreScroll } from "../../lib/scrollrestore";
import { readMapDocStrict } from "../../lib/formats/mapdoc";
import { addImport, describeImports, emptyImports, importTarget, removeImport, type ToolImportsDoc } from "./tools";
import { cleanedList, cleanupIsEmpty, cleanupSummary, entriesWithoutFile, entryGameNames, importCleanup, type ImportCleanup } from "../../lib/importcleanup";
import { PreviewPlayer, soundFromBytes } from "../../lib/audio/preview";
import { askIfUsed } from "../../lib/usageguard";

/** The import list: the map's, or in a campaign project the campaign's. */
const lists = (campaign: boolean) => {
  const raw = campaign ? "map/war3campaign.imp" : "map/war3map.imp";
  return { RAW: raw, FILE: `${raw}.json` };
};
/** Files above this size aren't opened in a viewer (they're read whole into the window). */
const MAX_OPEN = 256 * 1024 * 1024;
/** Longest side the preview needs: the first mip level at least this large is drawn. */
const PREVIEW_SIDE = 320;
/** A folder with more files than this is confirmed first (it's easily the wrong folder). */
const CONFIRM_FOLDER = 100;
/** The unlisted files shown under the table; the rest stay behind the path filter. */
const UNLISTED_SHOWN = 200;

interface ImportsDoc { format?: string; version: number; files: ImportEntry[] }
/** A file to import: absolute source, and for folder imports its path inside the folder. */
interface ImportSource { src: string; relative?: string }
const entryKey = (e: ImportEntry) => e.path.toLowerCase();
const plural = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;
/** The answers to removing entries whose files are in the project. */
const REMOVE_ONLY = "Remove from list", REMOVE_AND_DELETE = "Remove and delete file";
/** The open Import Manager that can change files (for its commands). */
let openView: ImportView | null = null;

/** ImportsService.onDidEdit's listeners, and the open editors' lists (the project's map list only, newest last). */
const importEdits = new Listeners();
const openLists: { root: string; list: ImportsDoc }[] = [];

/** How long import_file waits for the user's answer, as the terrain tools' questions do. */
const IMPORT_CONFIRM_TIME = 90_000;

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const service: ImportsService = {
    liveImports: (root) => { const o = openLists.filter((e) => e.root === root).at(-1); return o ? o.list.files.map((f) => f.path) : null; },
    onDidEdit: (listener) => importEdits.add(listener),
  };
  ctx.subscriptions.push(w3.services.provide(IMPORTS_SERVICE, service));
  /** What the import tools go by: the project's list (the campaign's in a campaign project), its folder and its files. */
  const importFacts = async () => {
    await projectWithFiles(w3);
    const files = new Map(w3.workspace.files().map((f) => [f.path.replace(/\\/g, "/").toLowerCase(), { path: f.path, size: f.size }]));
    const campaign = files.has("map/war3campaign.w3f.json") || files.has("map/war3campaign.w3f");
    const name = campaign ? "war3campaign.imp" : "war3map.imp";
    // A list that is there and can't be read refuses: read as empty, it would be written over.
    const doc = (await readMapDocStrict<ToolImportsDoc>(w3, `map/${name}.json`)) ?? emptyImports();
    if (!Array.isArray(doc.files)) throw new Error(`map/${name}.json has no file list.`);
    return { files, name, folder: campaign ? CAMPAIGN_IMPORT_FOLDER : IMPORT_FOLDER, doc };
  };
  ctx.subscriptions.push(
    w3.mcp.registerTool("list_imports", async () => {
      const { files, folder, doc } = await importFacts();
      const paths = [...files.values()].map((f) => f.path);
      return { imports: describeImports(doc, files, folder), unlisted: unlistedFiles(paths, doc.files, folder).map((p) => archivePath(p)) };
    }),
    w3.mcp.registerTool("import_file", async ({ source, path }) => {
      if (typeof source !== "string" || !source.trim()) throw new Error("source must be the file's full path on this computer.");
      const from = source.trim();
      // The import is of the project open now: once another is open (a switch, or this folder opened again), nothing
      // more is copied, listed or deleted, since the workspace's paths are the open project's.
      const startedIn = projectOpening(w3.workspace.project());
      const switched = () => projectOpening(w3.workspace.project()) !== startedIn;
      if (!(await w3.backend.invoke<boolean>("fs_exists", { path: from }).catch(() => false))) throw new Error(`There's no file ${from} on this computer.`);
      // Any file of this computer can be named: the user says yes to this one first (it would be packed into the map,
      // and read_file reads it back), unless they turned the question off.
      if (w3.settings.get<boolean>("mcp.confirmImport", true) !== false) {
        const asked = Date.now();
        const agreed = await w3.window.confirm(`AI request: copy ${from} from this computer into the map${typeof path === "string" && path.trim() ? ` as ${path.trim()}` : ""}? It is packed into the map, and AI tools can read it there.`, "Import", IMPORT_CONFIRM_TIME);
        if (!agreed) {
          if (Date.now() - asked >= IMPORT_CONFIRM_TIME - 500) throw new Error("Nobody answered in Studio within 90 seconds, so nothing was imported. Tell the user to look there, and try again.");
          throw new Error("The user said no in Studio, so nothing was imported. Ask them what they'd like instead.");
        }
        // The yes was for the project open when it was asked.
        if (switched()) throw new Error("Not imported: the open project changed while the user was asked.");
      }
      const { files, name, folder, doc } = await importFacts();
      const target = importTarget(doc, files, from, path, folder);
      // Asked before anything is copied: the list's edit below is refused while an editor has unsaved changes.
      const unsaved = w3.editors.unsavedPaths();
      if (unsaved.length) throw new Error(`Not imported: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes in the editor. Ask the user to save or discard them first.`);
      if (switched()) throw new Error("Not imported: another project was opened meanwhile.");
      // Copied in the backend: an import can be far larger than the webview can hold.
      const { copied, error } = await w3.window.withProgress(`Importing ${target.archive}`, () => w3.workspace.copyMany([[from, target.file]]));
      if (!copied) throw new Error(`Not imported: ${error ?? "the file couldn't be copied"}`);
      // The copy went into the project the import started in; its list there isn't the open one's.
      if (switched()) throw new Error(`Not imported: another project was opened while the file was copied. ${target.file} was copied into the project the import started in, but isn't on its import list.`);
      try {
        await editMapDoc<ToolImportsDoc>(w3, name, `Import ${target.archive}`, (list) => { list.files ??= []; addImport(list, target.archive); }, emptyImports, startedIn);
      } catch (e) {
        // The file without its entry would be packed into the map all the same; once another project is open, the
        // path is that one's.
        if (!switched()) await w3.workspace.delete(target.file).catch(() => {});
        throw e;
      }
      return { imported: target.archive, file: target.file, note: "undo_last_edit takes the entry off the list again, not the file out of the map folder: remove_import with deleteFile does both." };
    }),
    w3.mcp.registerTool("remove_import", async ({ path, deleteFile }) => {
      if (deleteFile !== undefined && typeof deleteFile !== "boolean") throw new Error("deleteFile must be true or false.");
      const startedIn = projectOpening(w3.workspace.project());
      const { files, name, folder } = await importFacts();
      let gone: ReturnType<typeof removeImport> | null = null;
      await editMapDoc<ToolImportsDoc>(w3, name, `Remove import ${String(path)}`, (list) => { gone = removeImport(list, files, path, folder); }, undefined, startedIn);
      const r = gone as ReturnType<typeof removeImport> | null;
      if (!r) throw new Error("Nothing was changed.");
      if (!r.file) return `Removed ${r.entry.path} from the import list. Its file wasn't in the project.`;
      if (deleteFile !== true) return `Removed ${r.entry.path} from the import list. Its file ${r.file} stays in the map folder, so it is still packed into the map and used by the game: deleteFile: true deletes it too.`;
      // The path is the open project's: one opened meanwhile keeps its file.
      if (projectOpening(w3.workspace.project()) !== startedIn) throw new Error(`Removed ${r.entry.path} from the import list, but another project was opened meanwhile, so ${r.file} wasn't deleted.`);
      await w3.workspace.delete(r.file);
      return `Removed ${r.entry.path} from the import list and deleted ${r.file}. undo_last_edit puts the entry back, not the file.`;
    }),
    w3.commands.register("w3.imports.open", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      // Which list (the map's or the campaign's, JSON or raw) from the whole file list, not one still being read.
      await projectWithFiles(w3);
      const files = new Set(w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
      const { RAW, FILE } = lists(files.has("map/war3campaign.w3f.json") || files.has("map/war3campaign.w3f"));
      if (!files.has(FILE) && files.has(RAW)) { await w3.editors.open(RAW, "w3.importManager"); return; }
      // A map without imports opens an empty list; the file is written with the first import.
      await w3.editors.open(FILE, "w3.importManager");
    }),
    // Archive paths of files in the map folder into the import list (the Problems view's "Add to import list").
    w3.commands.register("w3.imports.add", (paths: string[]) => addQueue(() => addToList(w3, paths))),
    w3.commands.register(SELECT_ALL_COMMAND, async () => {
      if (!openView) throw new Error("Open the Import Manager first.");
      openView.selectAll();
    }),
    w3.commands.register(REMOVE_COMMAND, async () => {
      if (!openView) throw new Error("Open the Import Manager first.");
      openView.removeSelected();
    }),
    w3.commands.register("w3.imports.replace", async () => {
      if (!openView) throw new Error("Open the Import Manager and select a file first.");
      await openView.replaceSelected();
    }),
    // The selected import's other version (Reforged for a plain file, Classic for a Reforged one), or the import of
    // `path` (an archive path, either version; the Problems view's fixes), picked on disk.
    w3.commands.register("w3.imports.addVersion", async (path?: string, side?: Side) => {
      if (typeof path === "string" && path) {
        await w3.commands.execute("w3.imports.open");
        if (!openView?.isListOf(w3.workspace.project()?.root)) throw new Error("The Import Manager can't change this project's list.");
        openView.selectPath(path);
      }
      if (!openView) throw new Error("Open the Import Manager and select a file first.");
      await openView.addVersionSelected(side);
    }),
    // The selected import's 3.0 version (`_DE.w3mod\`).
    w3.commands.register("w3.imports.addDeVersion", async () => {
      if (!openView) throw new Error("Open the Import Manager and select a file first.");
      await openView.addVersionSelected("de");
    }),
    // Change path (with its Update references question) and Remove (undoable) of the import `path`, in the Import
    // Manager, which is opened and shows the row: the Object Manager's Rename and Delete of an import.
    w3.commands.register("w3.imports.renamePath", async (path: string, to: string) => {
      if (typeof path !== "string" || typeof to !== "string" || !to.trim()) throw new Error("Name the import and its new path.");
      await withRow(w3, path, (view, row) => view.changePathOf(row, to));
    }),
    // The Explorer moved a file of map/ (project paths): when the import list holds it, Change path does the move (the
    // entry and the file, one undo step, with the Update references question). "unlisted": not an import, nothing done.
    w3.commands.register("w3.imports.moveFile", async (from: string, to: string): Promise<"moved" | "failed" | "unlisted"> => {
      if (typeof from !== "string" || typeof to !== "string") throw new Error("Name the file and its new path.");
      const { folder, doc } = await importFacts();
      const arch = archivePath(from);
      const listed = /^map\//i.test(from) && !isMapFile(arch) && doc.files.some((e) => samePath(classicPathOf(e.path), classicPathOf(arch)) || samePath(classicPathOf(`${folder}\\${e.path}`), classicPathOf(arch)));
      if (!listed) return "unlisted";
      await w3.commands.execute("w3.imports.open");
      if (!openView?.isListOf(w3.workspace.project()?.root)) throw new Error("The Import Manager can't change this project's list.");
      const view = openView;
      const row = view.selectPath(archivePath(from));
      return (await view.changePathOf(row, archivePath(to))) ? "moved" : "failed";
    }),
    // Several files moved inside map/ by the Explorer (project paths, [from, to] each): the listed ones move as one
    // Change path. `done`: the ones handled (the rest is the caller's); empty when none is listed or it failed.
    w3.commands.register("w3.imports.moveFiles", async (pairs: [string, string][]): Promise<{ done: string[]; ok: boolean }> => {
      if (!Array.isArray(pairs)) throw new Error("Name the files and their new paths.");
      const { folder, doc } = await importFacts();
      const listed = pairs.some(([from]) => {
        const arch = archivePath(from);
        return /^map\//i.test(from) && !isMapFile(arch) && doc.files.some((e) => samePath(classicPathOf(e.path), classicPathOf(arch)) || samePath(classicPathOf(`${folder}\\${e.path}`), classicPathOf(arch)));
      });
      if (!listed) return { done: [], ok: true };
      await w3.commands.execute("w3.imports.open");
      if (!openView?.isListOf(w3.workspace.project()?.root)) throw new Error("The Import Manager can't change this project's list.");
      return openView.moveFilesOf(pairs);
    }),
    // Where the project's files refer to imports (references.ts findPathRefsOf), for Find Usages and the question before
    // a delete: `items` are { from: archive path, skip: the file's own project path }, one answer each.
    w3.commands.register("w3.imports.findRefs", (items: unknown) => {
      if (!Array.isArray(items) || items.some((i) => typeof i?.from !== "string" || typeof i?.skip !== "string")) throw new Error("w3.imports.findRefs takes a list of { from, skip }.");
      return findPathRefsOf(w3, items);
    }),
    w3.commands.register("w3.imports.removePath", async (path: string) => {
      if (typeof path !== "string" || !path) throw new Error("Name the import to remove.");
      await withRow(w3, path, (view, row) => view.removeRows([row]));
    }),
    // Clean up import list (lib/importcleanup.ts), previewed, as one undo step; the Problems view's import messages
    // offer it. True when the list was changed.
    w3.commands.register("w3.imports.cleanUp", async () => {
      await w3.commands.execute("w3.imports.open");
      if (!openView?.isListOf(w3.workspace.project()?.root)) throw new Error("The Import Manager can't change this project's list.");
      return openView.cleanUp();
    }),
    w3.editors.registerProvider("w3.importManager", {
      async resolve(el, doc) {
        const raw = !doc.path.toLowerCase().endsWith(".json");
        const root = requireMap(w3).root;
        let isNew = !raw && !w3.workspace.files().some((f) => f.path.toLowerCase() === doc.path.toLowerCase());
        const list: ImportsDoc = isNew ? { format: "w3proj.imports/1", version: 1, files: [] }
          : JSON.parse(raw ? await w3.backend.invoke<string>("codec_decode", { root, path: doc.path }) : await doc.readText());
        list.files ??= [];
        // Written after every change (the files on disk have changed already), one write at a time (listwrite.ts).
        const writeList = listWriter({
          snapshot: () => JSON.stringify(list),
          persist: async (text) => {
            if (raw) await w3.backend.invoke("codec_write", { root, path: doc.path, text: JSON.stringify({ format: "w3proj.imports/1", ...JSON.parse(text) }) });
            else await doc.writeText(await w3.backend.invoke<string>("codec_canonicalize", { root, path: doc.path, text }));
            if (isNew) { isNew = false; await w3.workspace.refresh(); }
          },
          setDirty: (d) => doc.setDirty(d),
        });
        // Every change of the list is written (and told to the Object Manager and the like).
        const write = Object.assign(() => { const r = writeList(); importEdits.fire(); return r; }, { save: writeList.save });
        const campaign = /war3campaign\.imp(\.json)?$/i.test(doc.path);
        const view = new ImportView(w3, el, list, write, !doc.readOnly, campaign ? CAMPAIGN_IMPORT_FOLDER : IMPORT_FOLDER);
        const listed = { root, list };
        if (!campaign) openLists.push(listed);
        view.pendingScroll = (doc.viewState as { scroll?: number } | null | undefined)?.scroll;
        view.render();
        const stop = w3.workspace.onDidChange(() => view.render());
        // The preview shows the version of the graphics mode set.
        const stopMode = w3.settings.onDidChange((key) => { if (key === "game.graphicsMode") view.modeChanged(); });
        if (!doc.readOnly) openView = view;
        // Replace File is the one change here with a way back (the others act on the files at once, as there).
        return { viewState: () => ({ scroll: view.scrollTop() }), save: () => write.save(), undo: () => view.step(-1), redo: () => view.step(1), dispose: () => { const at = openLists.indexOf(listed); if (at >= 0) { openLists.splice(at, 1); importEdits.fire(); } view.disposed = true; view.searchTimer.cancel(); view.stopScroll(); view.dropModelPreview(); view.sound.stop(); stop.dispose(); stopMode.dispose(); if (openView === view) openView = null; } };
      },
    }),
  );
}

/** Opens the Import Manager, selects the row of `path` and runs `f` on it. */
async function withRow(w3: W3Api, path: string, f: (view: ImportView, row: ImportRow) => Promise<boolean>): Promise<void> {
  await w3.commands.execute("w3.imports.open");
  if (!openView?.isListOf(w3.workspace.project()?.root)) throw new Error("The Import Manager can't change this project's list.");
  const view = openView;
  const row = view.selectPath(path);
  // A failure was shown by the view itself.
  await f(view, row);
}

/** Adds to the list one at a time: two adds reading and writing the list at once would lose an entry. */
let addTail: Promise<unknown> = Promise.resolve();
function addQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = addTail.then(task, task);
  addTail = run.catch(() => {});
  return run;
}

/** Lists archive paths in the project's import list (the campaign's in a campaign project), with the flags new
 *  imports get; paths listed already stay as they are. Through the open Import Manager, whose list is the one in
 *  memory, else into the file: the project's JSON, or the raw file through its codec, or a new JSON list. A list that
 *  is there and can't be read throws, nothing written. */
async function addToList(w3: W3Api, paths: string[]): Promise<void> {
  const root = w3.workspace.project()?.root;
  if (!root) throw new Error("Open or import a project first.");
  if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== "string" || !p)) throw new Error("No archive paths to add.");
  if (openView?.isListOf(root)) { await openView.add(paths); return; }
  // A list not listed yet (right after an open) would be written anew, without its entries.
  await projectWithFiles(w3, root);
  if (openView?.isListOf(root)) { await openView.add(paths); return; }
  const files = new Set(w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
  const { RAW, FILE } = lists(files.has("map/war3campaign.w3f.json") || files.has("map/war3campaign.w3f"));
  const raw = !files.has(FILE) && files.has(RAW);
  let list: ImportsDoc;
  try {
    const text = raw ? await w3.backend.invoke<string>("codec_decode", { root, path: RAW }) : files.has(FILE) ? await w3.workspace.readText(FILE) : null;
    list = text === null ? { format: "w3proj.imports/1", version: 1, files: [] } : JSON.parse(text);
    if (!Array.isArray(list?.files)) throw new Error("no file list");
  } catch (e) {
    throw new Error(`${raw ? RAW : FILE} can't be read (${(e as Error).message ?? e}); nothing was added.`);
  }
  const fresh = paths.filter((p, i) => !list.files.some((f) => samePath(f.path, p)) && paths.findIndex((q) => samePath(q, p)) === i);
  if (!fresh.length) return;
  list.files.push(...fresh.map((path) => ({ flags: newEntryFlags(path), path })));
  const text = raw ? JSON.stringify({ format: "w3proj.imports/1", ...list }) : await w3.backend.invoke<string>("codec_canonicalize", { root, path: FILE, text: JSON.stringify(list) });
  // Another project meanwhile, or the Import Manager opened on this one (its list in memory would be written over).
  if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was added.");
  if (openView?.isListOf(root)) { await openView.add(paths); return; }
  if (raw) await w3.backend.invoke("codec_write", { root, path: RAW, text });
  else await w3.workspace.writeText(FILE, text);
  await w3.workspace.refresh();
}

/** Whether two clean-ups of the same list do the same: the same entries go, the same paths come. */
const samePlan = (a: ImportCleanup, b: ImportCleanup) => a.drop.length === b.drop.length && a.add.length === b.add.length
  && a.drop.every((d, i) => d.entry === b.drop[i].entry) && a.add.every((e, i) => e.path === b.add[i].path && e.flags === b.add[i].flags);
/** Whether `list` holds exactly `entries` (the same objects, in order). */
const sameEntries = (list: readonly ImportEntry[], entries: readonly ImportEntry[]) => list.length === entries.length && list.every((e, i) => e === entries[i]);

/** The keys of the list (Ctrl+A, Delete): commands bound under this context (extension.json). */
export const IMPORT_CONTEXT = "importManager";
export const SELECT_ALL_COMMAND = "w3.imports.selectAll";
export const REMOVE_COMMAND = "w3.imports.removeSelected";

class ImportView {
  /** Selected rows (ImportRow.key: a file and its Reforged version are one row); render() drops what the filter hides,
   *  so that actions only ever touch rows that can be seen. */
  private selected = new Set<string>();
  private anchor: string | null = null;
  /** The rows as shown (selection ranges, Ctrl+A). */
  private shown: ImportRow[] = [];
  private query = "";
  /** The list's sort and filters: what is shown only (view.ts), never the saved list or its order. */
  private sort: Sort | null = null;
  private filters: FilterValues = {};
  /** "Use in" for the next imports of models and textures (lib/imports.ts UseIn). */
  private useIn: UseIn = "both";
  /** The image last previewed (the list redraws often; decoding it each time would be slow). */
  private preview_: { key: string; canvas: HTMLCanvasElement } | null = null;
  /** The model previewed (one WebGL context at a time: a new one replaces it, none when a non-model is selected). */
  private modelPreview: { key: string; view: ModelPreview; failed: boolean } | null = null;
  /** Replace File, Remove, Change path and Clean up steps, for undo and redo; `at` of them are done. A clean-up keeps
   *  the list before and after it (the same entry objects, which the other steps find their entries by). */
  private history: ({ replace: ReplaceStep } | { remove: RemoveStep<ImportEntry> } | { path: PathStep<ImportEntry> }
    | { list: { before: ImportEntry[]; after: ImportEntry[] } })[] = [];
  private at = 0;
  /** A replace, undo or redo is writing: another replace is refused meanwhile, undo and redo wait for it (in order;
   *  dropped when the editor closes or another project opens). */
  private queue = new BusyQueue(() => !this.disposed && this.w3.workspace.project()?.root === this.root);
  private get busy() { return this.queue.busy; }
  private readonly root: string | undefined;
  /** The editor closed: a replace that was waiting for a file choice stops, waiting undo and redo steps too. */
  disposed = false;

  constructor(private w3: W3Api, private el: HTMLElement, private list: ImportsDoc, private write: () => Promise<void>, private editable: boolean,
    private folder: string) {
    this.root = w3.workspace.project()?.root;
    el.classList.add("imp-editor");
    el.tabIndex = -1;
    addKeyContext(el, UNDO_CONTEXT);
    addKeyContext(el, IMPORT_CONTEXT);
    el.addEventListener("keydown", (e) => {
      // The filter field keeps its own keys (Ctrl+Z there takes back what was typed).
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      // Replace File's undo and redo, as the title bar's buttons.
      const step = undoStepOf(w3.keybindings.commandsFor(e));
      if (step) {
        e.preventDefault();
        this.step(step === "undo" ? -1 : 1);
        return;
      }
      // Select All and Delete are commands bound under this editor's context (extension.json), so they can be rebound.
      const own = w3.keybindings.commandsFor(e).find((c) => c === SELECT_ALL_COMMAND || c === REMOVE_COMMAND);
      if (own) {
        e.preventDefault();
        w3.commands.execute(own).catch((err) => w3.window.showError(String((err as Error).message ?? err)));
      }
    });
    this.render();
  }

  selectAll() {
    this.selected = new Set(this.shown.map((r) => r.key));
    this.render();
  }
  removeSelected() {
    if (this.editable && this.selected.size) this.remove(this.shown.filter((r) => this.selected.has(r.key)));
  }

  /** Project files by lower-case project path, with sizes. */
  private files() {
    return new Map(this.w3.workspace.files().map((f) => [f.path.replace(/\\/g, "/").toLowerCase(), f]));
  }
  /** The project file an entry stands for (sounds may be stored under another extension). */
  private fileOf(e: ImportEntry, files = this.files()): FileInfo | undefined {
    for (const c of entryCandidates(e, this.folder)) { const f = files.get(c.toLowerCase()); if (f) return f; }
    return undefined;
  }
  /** The path the game uses for an entry: standard-path entries found in the import folder get it in front. */
  private shownPath(e: ImportEntry, f: FileInfo | undefined): string {
    const inFolder = f?.path.replace(/\\/g, "/").toLowerCase().startsWith(`map/${this.folder.toLowerCase()}/`);
    return inFolder && !e.path.toLowerCase().startsWith(`${this.folder.toLowerCase()}\\`) ? `${this.folder}\\${e.path}` : e.path;
  }
  private taken(path: string) {
    return this.list.files.some((f) => samePath(f.path, path)) || this.files().has(projectPath(path).toLowerCase());
  }
  /** The list as rows: an import and its Reforged version (`_HD.w3mod\…`) are one. */
  private rows(files = this.files()): ImportRow[] {
    return importRows(this.list.files, (e) => this.shownPath(e, this.fileOf(e, files)));
  }
  /** The graphics mode set (game.graphicsMode): which version of a row the previews show. */
  private mode() {
    return this.w3.settings.get<string>("game.graphicsMode") ?? "hd";
  }
  /** Another graphics mode: the previews show its version. */
  modeChanged() {
    this.preview_ = null;
    this.dropModelPreview();
    this.render();
  }
  /** Selects the row of an archive path (either version), as the Problems view's fixes name it. */
  selectPath(path: string): ImportRow {
    // A standard-path entry is listed by its name inside the import folder.
    const row = this.rows().find((r) => samePath(r.path, classicPathOf(path))) ?? this.rows().find((r) => samePath(r.path, `${this.folder}\\${classicPathOf(path)}`));
    if (!row) throw new Error(`${path} isn't in the import list.`);
    // A filter that hides the row would drop the selection.
    this.query = "";
    this.selected = new Set([row.key]);
    this.anchor = row.key;
    this.render();
    return row;
  }
  /** False when `f` failed (its error is shown). */
  private async run(label: string, f: () => Promise<void>): Promise<boolean> {
    let ok = true;
    try { await f(); } catch (e) { ok = false; void this.w3.window.showError(`${label}: ${(e as Error).message ?? e}`); }
    this.render();
    return ok;
  }

  // ---- actions ----------------------------------------------------------------------
  private importFiles() {
    void this.run("Import", async () => {
      const picked = await this.w3.window.pickFiles({ title: "Import files into the map" });
      if (picked.length) await this.importAll(picked.map((src) => ({ src })));
    });
  }
  /** A folder with what's below it: its structure stays, below the import folder. */
  private importFolder() {
    void this.run("Import", async () => {
      const dir = await this.w3.window.pickFolder({ title: "Import a folder into the map" });
      if (!dir) return;
      const base = dir.replace(/[\\/]+$/, "");
      const name = base.split(/[\\/]/).pop() ?? "";
      const found = await this.w3.workspace.listFolder(dir);
      const files = found.filter((f) => !isJunkFile(f));
      if (!files.length) { void this.w3.window.showInfo(`${dir} has no files to import.`); return; }
      if (files.length > CONFIRM_FOLDER) {
        const c = await this.w3.window.showWarning(`Import ${plural(files.length, "file")} from ${dir}?`, "Import", "Cancel");
        if (c !== "Import") return;
      }
      // A drive root has no name of its own.
      await this.importAll(files.map((f) => ({ src: `${base}/${f}`, relative: name.endsWith(":") ? f : `${name}/${f}` })));
    });
  }
  private async importAll(sources: ImportSource[]) {
    // A map or campaign is more likely meant to become a project of its own.
    const maps = sources.filter((s) => /\.w3[mxn]$/i.test(s.src));
    if (sources.length === 1 && maps.length) {
      const src = sources[0].src;
      const c = await this.w3.window.showWarning(`${src.split(/[\\/]/).pop()} is a map or campaign. Import it into this map as a file anyway?`,
        "Import as file", "Open as new project…", "Cancel");
      if (c === "Open as new project…") { await this.w3.commands.execute("w3.project.importMap", src); return; }
      if (c !== "Import as file") return;
    } else if (maps.length) {
      const c = await this.w3.window.showWarning(`${maps.length} of these ${maps.length === 1 ? "is a map or campaign" : "are maps or campaigns"}. Import as files too?`, "Import as files", "Skip them", "Cancel");
      if (c === "Skip them") sources = sources.filter((s) => !maps.includes(s));
      else if (c !== "Import as files") return;
    }
    if (!sources.length) return;
    const existing = this.files();
    const used = new Set(this.list.files.map(entryKey));
    // Also against the batch itself, which isn't on disk or in the list yet, and against each name's other version (an
    // unrelated file there would stand in for it in the other graphics mode).
    const takenOne = (p: string) => used.has(p.toLowerCase()) || existing.has(projectPath(p).toLowerCase());
    const taken = (p: string) => takenWithVersions(p, takenOne);
    const use = this.useIn;
    const paths = sources.map((s) => {
      const plain = s.relative ? importTreePath(s.relative, taken, this.folder) : importPath(s.src, taken, this.folder);
      // Reforged only / 3.0 only: models and textures below _HD.w3mod\ / _DE.w3mod\ (the object data names the plain path all the same).
      const path = pathForUse(plain, use);
      used.add(path.toLowerCase());
      return path;
    });
    // Copied in the backend: imports can be far larger than the webview can hold.
    const title = paths.length === 1 ? `Importing ${paths[0]}` : `Importing ${plural(paths.length, "file")}`;
    const { copied, error } = await this.w3.window.withProgress(title, () =>
      this.w3.workspace.copyMany(sources.map((s, i) => [s.src, projectPath(paths[i])])));
    const done = paths.slice(0, copied);
    // What was copied is listed even if a later file failed: the list and the disk agree.
    this.list.files.push(...done.map((path) => ({ flags: newEntryFlags(path), path })));
    if (done.length) await this.write();
    this.select(done);
    if (error) throw new Error(`${done.length} of ${paths.length} imported, then: ${error}`);
    if (done.length > 1) void this.w3.window.showInfo(`Imported ${plural(done.length, "file")}${use === "reforged" ? " (models and textures for Reforged only)" : use === "de" ? " (models and textures for 3.0 only)" : ""}.`);
    // A model for one graphics mode (also in a folder): the textures it names that the map doesn't hold yet and that lie next
    // to it on disk can go into the same mode's folder, asked once for all the models.
    if (use !== "both") {
      const side: Side = use === "reforged" ? "reforged" : use === "de" ? "de" : "classic";
      await this.bringTextures(done.flatMap((path, i) => (bringsTextures(path) ? [{ src: sources[i].src, model: path, side }] : [])));
    }
    if (use === "classic" && done.some(hasModeVersions)) {
      // A note, not a question: the import is done either way.
      const one = done.length === 1 ? done[0] : null;
      void this.w3.window.showInfo(`Imported for Classic. Reforged reads ${one ? "it" : "them"} too until ${one ? "it has" : "each has"} a Reforged version.`, ...(one ? ["Add Reforged Version…"] : []))
        .then(async (pick) => {
          if (!one || pick !== "Add Reforged Version…" || !this.isListOf(this.w3.workspace.project()?.root)) return;
          this.select([one]);
          await this.addVersionSelected();
        });
    }
  }
  /** Asks whether the textures a model names that lie next to it on disk (`src`) go into the map with it, at the
   *  model's graphics mode's path (`reforged`: below _HD.w3mod\), and imports them. Textures whose path is taken stay
   *  out; a model that can't be read brings none. */
  private async bringTextures(models: { src: string; model: string; side: Side }[]) {
    const found: { file: string; archive: string }[] = [];
    let side: Side | undefined;
    for (const m of models) {
      let bytes: Uint8Array;
      try { bytes = await this.w3.backend.readBytes(m.src); } catch { continue; }
      const textures = modelTextures(bytes);
      if (!textures) continue;
      const dir = m.src.replace(/[\\/][^\\/]*$/, "");
      const more = await followingTextures(dir, textures, (a) => sidePathOf(a, m.side),
        (f) => this.w3.backend.invoke<boolean>("fs_exists", { path: f }).catch(() => false), (a) => this.taken(a) || found.some((f) => samePath(f.archive, a)),
        (t) => textureHeld(t, m.side, (a) => this.taken(a)));
      found.push(...more);
      side = m.side;
    }
    if (!found.length || this.disposed || !side) return;
    const mode = SIDE_NAME[side];
    const names = found.map((t) => t.archive).join(", ");
    const who = models.length === 1 ? models[0].model.split("\\").pop() : plural(models.length, "model");
    const c = await this.w3.window.showInfo(`${who} names ${plural(found.length, "texture")} the map doesn't hold, found next to ${models.length === 1 ? "it" : "them"}: ${names}. Import ${found.length === 1 ? "it" : "them"} for ${mode} too?`, "Import textures", "Skip");
    if (c !== "Import textures" || this.disposed || this.w3.workspace.project()?.root !== this.root) return;
    // Taken meanwhile (another action during the question): left out.
    const fresh = found.filter((t) => !this.taken(t.archive));
    const { copied, error } = await this.w3.window.withProgress(`Importing ${plural(fresh.length, "texture")}`, () =>
      this.w3.workspace.copyMany(fresh.map((t) => [t.file, projectPath(t.archive)])));
    const done = fresh.slice(0, copied);
    this.list.files.push(...done.map((t) => ({ flags: newEntryFlags(t.archive), path: t.archive })));
    if (done.length) await this.write();
    if (error) throw new Error(`${done.length} of ${fresh.length} textures imported, then: ${error}`);
  }
  private select(paths: string[]) {
    this.selected = new Set(paths.map((p) => classicPathOf(p).toLowerCase()));
    this.anchor = paths.length ? classicPathOf(paths[paths.length - 1]).toLowerCase() : null;
  }
  private register(path: string) {
    void this.run("Add", () => this.add([path]));
  }
  /** Lists files of the map folder (archive paths) that aren't listed yet, and selects them. */
  async add(paths: string[]) {
    const fresh = paths.filter((p, i) => !this.list.files.some((f) => samePath(f.path, p)) && paths.findIndex((q) => samePath(q, p)) === i);
    if (fresh.length) {
      this.list.files.push(...fresh.map((path) => ({ flags: newEntryFlags(path), path })));
      await this.write();
    }
    this.select(paths);
    this.render();
  }
  /** Whether this is the open, changeable list of the project `root`. */
  isListOf(root: string | undefined) {
    return !this.disposed && this.editable && !!root && this.root === root;
  }
  /** Moves a row's files and entries: an import and its Reforged version move together (the Reforged one into its
   *  folder), so what names the plain path finds both. */
  private changePath(row: ImportRow, to: string) { void this.changePathOf(row, to); }
  /** The same, for a caller that waits for it: false when it failed (its error is shown). */
  changePathOf(row: ImportRow, to: string): Promise<boolean> {
    return this.run("Change path", async () => {
      to = to.trim().replace(/\//g, "\\").replace(/^\\+/, "");
      const files = this.files();
      const pathOf = (e: ImportEntry) => this.shownPath(e, this.fileOf(e, files));
      const moves = rowMoves(row, to, pathOf).filter((m) => !samePath(m.from, m.to));
      if (!to || !moves.length) return;
      // The game takes a sound under its other formats too: offer to move those with it.
      const inRow = new Set(moves.map((m) => m.entry));
      const others = this.list.files.filter((e) => !inRow.has(e)).map((e) => ({ path: pathOf(e), entry: e }));
      const siblings = moves.flatMap((m) => soundSiblings(others, m.from, m.to));
      if (siblings.length) {
        const names = siblings.map((s) => s.from).join(", ");
        const pick = await this.w3.window.showInfo(`${names} ${siblings.length === 1 ? "is" : "are"} the same sound in another format, which the game plays too. Move ${siblings.length === 1 ? "it" : "them"} with it?`, "Move them too", "Only this one");
        if (pick === undefined) return;
        if (pick === "Move them too") moves.push(...siblings);
      }
      await this.movePaths(moves, files, true);
    });
  }
  /** The Explorer moved files inside map/ (project paths, [from, to] each): the ones on the list move as one Change
   *  path (one undo step, one Update references question for all); `done` names those; the rest isn't touched. */
  async moveFilesOf(pairs: [string, string][]): Promise<{ done: string[]; ok: boolean }> {
    const done: string[] = [];
    const ok = await this.run("Change path", async () => {
      const files = this.files();
      const key = (p: string) => p.replace(/\\/g, "/").toLowerCase();
      const moves: { entry: ImportEntry; from: string; to: string }[] = [];
      for (const [from, to] of pairs) {
        const hit = this.list.files.filter((e) => { const f = this.fileOf(e, files); return f && key(f.path) === key(from); });
        for (const entry of hit) moves.push({ entry, from: this.shownPath(entry, this.fileOf(entry, files)), to: archivePath(to) });
        if (hit.length) done.push(from);
      }
      const real = moves.filter((m) => !samePath(m.from, m.to));
      if (real.length) await this.movePaths(real, files);
    });
    return { done: ok ? done : [], ok };
  }
  /** Moves entries and their files (`from` as the entry is shown), then offers to change what refers to them. One undo step. */
  /** `withTextures`: a Change path of one row (a model's versions), whose textures that nothing else uses may follow it. */
  private async movePaths(moves: { entry: ImportEntry; from: string; to: string }[], files: Map<string, FileInfo>, withTextures = false) {
    if (moves.some((m) => m.to.split("\\").some((part) => part === ".." || part === ""))) throw new Error("Not a valid path.");
    // A move onto the row's own other path (the case of a name changed) isn't a clash.
    const own = new Set(moves.map((m) => m.from.toLowerCase()));
    const seen = new Set<string>();
    for (const m of moves) {
      if (seen.has(m.to.toLowerCase())) throw new Error(`${m.to} would be taken twice.`);
      seen.add(m.to.toLowerCase());
    }
    const clash = moves.find((m) => !own.has(m.to.toLowerCase()) && this.taken(m.to));
    if (clash) throw new Error(`${clash.to} is already in the map.`);
    let changed = false;
    const step: PathStep<ImportEntry> = { moves: [], refs: [] };
    try {
      for (const m of moves) {
        const f = this.fileOf(m.entry, files);
        const before = { path: m.entry.path, flags: m.entry.flags };
        if (f) await this.moveFile(f.path, projectPath(m.to));
        // A standard-path entry (name inside the import folder) now has a path of its own.
        if (m.entry.path !== m.from) m.entry.flags = CUSTOM_PATH_FLAGS;
        m.entry.path = m.to;
        step.moves.push({ entry: m.entry, before, after: { path: m.entry.path, flags: m.entry.flags }, file: f ? { from: f.path, to: projectPath(m.to) } : undefined });
        changed = true;
      }
    } finally {
      // Also after a failed second move: the list says where the first file went.
      if (changed) {
        this.history.splice(this.at, this.history.length, { path: step });
        this.at = this.history.length;
        await this.write();
      }
    }
    // The data names the plain path, whichever versions moved.
    const renames: { from: string; to: string; file: string }[] = [];
    for (const m of moves) {
      const r = { from: classicPathOf(m.from), to: classicPathOf(m.to), file: projectPath(m.to) };
      if (!samePath(r.from, r.to) && !renames.some((x) => samePath(x.from, r.from))) renames.push(r);
    }
    this.select([...new Set(renames.map((r) => r.to))].concat(renames.length ? [] : [classicPathOf(moves[0].to)]));
    if (!renames.length) return;
    // A model's textures in its old folder that nothing else uses can move with it.
    if (withTextures) {
      await this.moveTextures(moves, step);
      if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
    }
    // What used the old paths (object data, triggers, scripts, models) can follow.
    const found = new Map<string, number>();
    const raws = new Set<string>();
    const all = await findPathRefsOf(this.w3, renames.map((r) => ({ from: r.from, skip: r.file })));
    const per = renames.map((r, i) => ({ r, refs: all[i] }));
    for (const { refs } of per) {
      for (const x of refs.files) found.set(x.path, (found.get(x.path) ?? 0) + x.count);
      for (const x of refs.raw) raws.add(x);
    }
    const raw = raws.size ? ` Not changeable (kept in binary form; run "Sync Project from .w3x…" again to get them as text): ${[...raws].map((p) => p.slice(4)).join(", ")}.` : "";
    const built = new Map<string, Set<number>>();
    for (const { refs } of per) for (const b of refs.built) { const set = built.get(b.path) ?? new Set<number>(); b.lines.forEach((l) => set.add(l)); built.set(b.path, set); }
    const joined = built.size ? ` Not followed (a script builds the path from pieces; check by hand): ${[...built].map(([p, ls]) => `${p.slice(4)} line ${[...ls].sort((a, b) => a - b).join(", ")}`).join("; ")}.` : "";
    if (!found.size) {
      void this.w3.window.showInfo(`Moved. Nothing in the map's text files or models used the old path${renames.length === 1 ? "" : "s"}.${raw}${joined}`);
      return;
    }
    const count = [...found.values()].reduce((n, c) => n + c, 0);
    const list = [...found].map(([p, c]) => `${p.slice(4)} (${c})`).join(", ");
    const pick = await this.w3.window.showInfo(`Moved. ${count} reference${count === 1 ? "" : "s"} to the old path${renames.length === 1 ? "" : "s"} in ${list}.${raw}${joined}`, "Update references", "Keep them");
    if (pick !== "Update references") return;
    // The files as they were, for undo (bytes: exactly, whatever the editors would make of them).
    const paths = [...found.keys()];
    const olds = await Promise.all(paths.map((p) => this.w3.workspace.readBytes(p)));
    for (const { r, refs } of per) if (refs.files.length) await updatePathRefs(this.w3, refs, r.from, r.to);
    for (const [i, p] of paths.entries()) step.refs.push({ path: p, before: olds[i], after: await this.w3.workspace.readBytes(p) });
    void this.w3.window.showInfo(`Updated ${count} reference${count === 1 ? "" : "s"} to ${renames.length === 1 ? renames[0].to : `${renames.length} paths`}.`);
  }
  /** After a model moved (`moves`, its versions; `step`: the undo step of it): offers to move the textures the model
   *  names that sit in its old folder and are imports that no other file uses (texturesToMove, findPathRefs) to its new
   *  folder, and renames them in the moved model. The moves and the model's old bytes join `step`: one undo. */
  private async moveTextures(moves: { entry: ImportEntry; from: string; to: string }[], step: PathStep<ImportEntry>) {
    const root = this.root;
    const modelFiles = moves.map((m) => projectPath(m.to));
    if (!bringsTextures(moves[0].to)) return;
    const textures: { path: string; replaceableId: number }[] = [];
    for (const f of modelFiles) {
      try { textures.push(...(modelTextures(await this.w3.workspace.readBytes(f)) ?? [])); } catch { /* a version that can't be read names none */ }
    }
    const files = this.files();
    const pathOf = (e: ImportEntry) => this.shownPath(e, this.fileOf(e, files));
    const own = new Set(moves.map((m) => m.to.toLowerCase()));
    const rows = this.rows(files);
    const candidates = texturesToMove(textures, classicPathOf(moves[0].from), classicPathOf(moves[0].to),
      (plain) => rows.find((r) => samePath(r.path, plain) || samePath(r.path, `${this.folder}\\${plain}`)));
    const movable: typeof candidates = [];
    for (const c of candidates) {
      if (rowEntries(c.row).some((e) => own.has(pathOf(e).toLowerCase()))) continue;
      const targets = rowMoves(c.row, c.to, pathOf);
      if (targets.some((m) => this.taken(m.to))) continue;
      const refs = await findPathRefs(this.w3, c.row.path, modelFiles[0]);
      if (refs.raw.length || refs.files.some((r) => !modelFiles.some((f) => samePath(f, r.path)))) continue;
      movable.push(c);
    }
    if (!movable.length || this.disposed || this.w3.workspace.project()?.root !== root) return;
    const names = movable.map((c) => c.row.path).join(", ");
    const pick = await this.w3.window.showInfo(`The model names ${plural(movable.length, "texture")} in its old folder that nothing else uses: ${names}. Move ${movable.length === 1 ? "it" : "them"} to the model's new folder too?`, "Move textures", "Leave them");
    // Another project, or the step undone during the question: nothing is moved.
    const last = this.history[this.at - 1];
    if (pick !== "Move textures" || this.disposed || this.w3.workspace.project()?.root !== root || !last || !("path" in last) || last.path !== step) return;
    const now = this.files();
    const befores = await Promise.all(modelFiles.map(async (f) => (now.has(f.toLowerCase()) ? this.w3.workspace.readBytes(f) : null)));
    for (const c of movable) {
      // Taken meanwhile, or no longer in the list: left out.
      if (!c.row.classic && !c.row.reforged && !c.row.de) continue;
      const targets = rowMoves(c.row, c.to, pathOf);
      if (targets.some((m) => this.taken(m.to)) || !targets.every((m) => this.list.files.includes(m.entry))) continue;
      for (const m of targets) {
        const f = this.fileOf(m.entry, now);
        const before = { path: m.entry.path, flags: m.entry.flags };
        try {
          if (f) await this.moveFile(f.path, projectPath(m.to));
        } finally {
          // As Change path: a failed second move leaves the list saying where the first file went.
          if (!f || this.files().has(projectPath(m.to).toLowerCase())) {
            if (m.entry.path !== m.from) m.entry.flags = CUSTOM_PATH_FLAGS;
            m.entry.path = m.to;
            step.moves.push({ entry: m.entry, before, after: { path: m.entry.path, flags: m.entry.flags }, file: f ? { from: f.path, to: projectPath(m.to) } : undefined });
          }
        }
      }
      for (const [i, f] of modelFiles.entries()) {
        if (befores[i]) await updatePathRefs(this.w3, { files: [{ path: f, count: 1 }], raw: [], built: [] }, c.named, c.renamed);
      }
    }
    for (const [i, f] of modelFiles.entries()) {
      const before = befores[i];
      if (before) step.refs.push({ path: f, before, after: await this.w3.workspace.readBytes(f) });
    }
    await this.write();
    this.render();
  }
  /** Moves one version of a row to another graphics mode (lib/imports.ts modeMove). What the map's data names is the
   *  plain path, which stays, so no references change. One step of Change path's undo. */
  private changeMode(row: ImportRow, side: Side, to: Side) {
    void this.run("Change graphics mode", async () => {
      const files = this.files();
      const move = modeMove(row, side, to, (e) => this.shownPath(e, this.fileOf(e, files)));
      if (!move) return;
      if (this.taken(move.to)) throw new Error(`${move.to} is already in the map.`);
      const f = this.fileOf(move.entry, files);
      const before = { path: move.entry.path, flags: move.entry.flags };
      if (f) await this.moveFile(f.path, projectPath(move.to));
      move.entry.path = move.to;
      move.entry.flags = move.flags;
      const step: PathStep<ImportEntry> = { moves: [{ entry: move.entry, before, after: { path: move.to, flags: move.flags },
        file: f ? { from: f.path, to: projectPath(move.to) } : undefined }], refs: [] };
      this.history.splice(this.at, this.history.length, { path: step });
      this.at = this.history.length;
      await this.write();
      this.select([classicPathOf(move.to)]);
    });
  }
  /** Removes entries from the list. Entries whose files are in the project ask whether the files go too: a file left
   *  in the map folder without an entry is still packed into the map and used by the game (the Problems view warns
   *  of it), so that is never done without saying so. */
  private remove(rows: ImportRow[], only?: typeof SIDES[number][]) { void this.removeRows(rows, only); }
  /** The same, for a caller that waits for it: false when it failed (its error is shown). */
  removeRows(rows: ImportRow[], only?: typeof SIDES[number][]): Promise<boolean> {
    return this.run("Remove", async () => {
      const versions = rows.length === 1 ? SIDES.filter((s) => rows[0][s]) : [];
      // A row with several versions asks which of them go (Remove both / one side / Cancel); the buttons of the
      // detail pane name the side up front. Removing one leaves the other as a row of its own.
      let chosen = only;
      if (!chosen && versions.length > 1) {
        const all = versions.length === 2 ? "Remove both" : "Remove all";
        const answer = await this.w3.window.showWarning(`${rows[0].path} has ${versions.slice(0, -1).map((s) => SIDE_NAME[s]).join(", ")} and ${SIDE_NAME[versions[versions.length - 1]]} versions. Which should be removed from the import list?`,
          all, ...versions.map((s) => `Remove ${SIDE_NAME[s]} only`), "Cancel");
        if (answer === all) chosen = versions;
        else { const side = versions.find((s) => answer === `Remove ${SIDE_NAME[s]} only`); if (!side) return; chosen = [side]; }
      }
      let entries = chosen ? chosen.flatMap((s) => rows[0][s] ?? []) : rows.flatMap(rowEntries);
      const picked = chosen ?? versions;
      const what = versions.length > 1 ? (picked.length === 1 ? `the ${SIDE_NAME[picked[0]]} version of ${rows[0].path}` : `${rows[0].path} (its ${picked.slice(0, -1).map((s) => SIDE_NAME[s]).join(", ")} and ${SIDE_NAME[picked[picked.length - 1]]} versions)`) : entries.length === 1 ? entries[0].path : `${entries.length.toLocaleString()} entries`;
      // Entries something still refers to: the question names where (Usages), then the one below goes on as before.
      if (!only && (await askIfUsed(this.w3, entries.filter((e) => e.path).map((e) => ({ kind: "import" as const, path: e.path })))) === "no") return;
      if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
      const asked = [...new Set(entries.flatMap((e) => this.fileOf(e)?.path ?? []))];
      let withFiles = false;
      if (!asked.length) {
        const none = entries.length === 1 ? "Its file isn't in the project." : "None of their files is in the project.";
        if (!(await this.w3.window.askDelete(`Remove ${what} from the import list? ${none}`, "Remove"))) return;
      } else {
        const files = asked.length === 1 ? (entries.length === 1 ? "Its file" : "1 of their files") : `${asked.length} of their files`;
        const answer = await this.w3.window.showWarning(`Remove ${what} from the import list? ${files} ${asked.length === 1 ? "is" : "are"} in the project: `
          + `kept, ${asked.length === 1 ? "it is" : "they are"} still packed into the map and used by the game, without an entry.`, REMOVE_ONLY, REMOVE_AND_DELETE, "Cancel");
        if (answer !== REMOVE_ONLY && answer !== REMOVE_AND_DELETE) return;
        withFiles = answer === REMOVE_AND_DELETE;
      }
      // The editor closed or another project opened during the question: nothing is done.
      if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
      if (this.busy) throw new Error("Another change is still being written.");
      // Files too large to keep for undo: asked, as with Replace File.
      if (withFiles) {
        const sizes = asked.reduce((n, p) => n + (this.files().get(p.toLowerCase())?.size ?? 0), 0);
        if (sizes > UNDO_LIMIT && !(await this.w3.window.confirm(`${what} has files too large to keep for undo: deleting them can't be taken back.`, "Remove", 60000))) return;
        if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
        if (this.busy) throw new Error("Another change is still being written.");
      }
      let error: string | null = null, count = 0, total = 0;
      await this.queue.hold(async () => {
        // Entries another action removed meanwhile are left out; the files as they are now.
        entries = entries.filter((e) => this.list.files.includes(e));
        const files = this.files();
        const fileOf = new Map(entries.map((e) => [e, withFiles ? this.fileOf(e, files)?.path : undefined]));
        // Sound entries of different extensions can stand for the same file.
        const paths = [...new Set([...fileOf.values()].filter((p): p is string => !!p))];
        const kept = paths.length ? await keepFiles(this.replaceFs(), paths) : [];
        const res = paths.length ? await this.w3.window.withProgress(`Removing ${plural(entries.length, "file")}`, () => this.w3.workspace.deleteMany(paths))
          : { deleted: 0, error: null };
        error = res.error;
        const left = new Set(paths.slice(res.deleted));
        const gone = new Set(entries.filter((e) => !left.has(fileOf.get(e) ?? "")));
        const step = removeStep(this.list.files, gone, kept.filter((f) => !left.has(f.path)));
        this.list.files = this.list.files.filter((f) => !gone.has(f));
        count = gone.size; total = entries.length;
        if (gone.size) { this.history.splice(this.at, this.history.length, { remove: step }); this.at = this.history.length; }
        await this.write();
      });
      this.select([]);
      if (error) throw new Error(`${count} of ${total} removed, then: ${error}`);
    });
  }
  /** Clean up import list: entries without a name and entries whose file is neither in the map nor provided by the game
   *  go, files of the map folder the list doesn't name come in (lib/importcleanup.ts). Previewed first (the whole change
   *  can be written to the Output panel), then done as one undo step; only the list changes, no file. True when the
   *  list was changed. */
  cleanUp(): Promise<boolean> {
    let changed = false;
    return this.run("Clean up", async () => {
      const projectFiles = () => [...this.files().values()].map((f) => f.path);
      // Which of the entries the map lacks the game or a chapter map's campaign provides (asked once: the plan is made
      // again after the question). Unknown isn't "not provided": the entries would go.
      const lacking = entriesWithoutFile(projectFiles(), this.list.files, this.folder);
      const names = [...new Set(lacking.flatMap((e) => entryGameNames(e, this.folder)))];
      let found: Set<string>;
      const inCampaign = new Set<string>();
      try {
        const where = names.length ? await this.w3.game.resolveMany(names) : [];
        found = new Set(names.filter((_, i) => where[i]).map((n) => n.toLowerCase()));
      } catch (e) {
        throw new Error(`the game's files can't be read to tell which listed files it provides (${(e as Error).message ?? e}); nothing was changed.`);
      }
      const campaign = lacking.length ? await findCampaign(this.w3, this.root) : undefined;
      if (campaign !== undefined) {
        const list = await this.w3.backend.invoke<{ files: FileInfo[]; unreadable: { path: string; error: string }[] }>("project_files_partial", { root: campaign });
        const bad = list.unreadable.find((u) => /^map(\/|$)/i.test(u.path.replace(/\\/g, "/")));
        if (bad) throw new Error(`the campaign's files (${campaign}) can't be listed (${bad.path}: ${bad.error}); nothing was changed.`);
        for (const f of list.files) inCampaign.add(f.path.replace(/\\/g, "/").toLowerCase());
      }
      if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
      const provided = (e: ImportEntry) => entryGameNames(e, this.folder).some((n) => found.has(n.toLowerCase()))
        || entryCandidates(e, this.folder).some((c) => inCampaign.has(c.toLowerCase()));
      const plan = () => importCleanup(projectFiles(), this.list.files, this.folder, provided);
      const shown = plan();
      if (cleanupIsEmpty(shown)) { void this.w3.window.showInfo(cleanupSummary(shown)); return; }
      for (;;) {
        const answer = await this.w3.window.showWarning(cleanupSummary(shown), "Clean up", "Show the changes", "Cancel");
        if (answer === "Show the changes") { this.writeCleanup(shown); continue; }
        if (answer !== "Clean up") return;
        break;
      }
      // The editor closed or another project opened during the question: nothing is done.
      if (this.disposed || this.w3.workspace.project()?.root !== this.root) return;
      if (this.busy) throw new Error("Another change is still being written.");
      await this.queue.hold(async () => {
        // As things are now: a list or files changed during the question aren't cleaned up unseen.
        const now = plan();
        if (!samePlan(now, shown)) throw new Error("The import list or the map's files changed meanwhile; nothing was changed. Run it again to see the new changes.");
        const before = [...this.list.files];
        const after = cleanedList(before, now);
        const history = this.history.slice(), at = this.at;
        this.list.files = after;
        this.history.splice(this.at, this.history.length, { list: { before, after: [...after] } });
        this.at = this.history.length;
        try { await this.write(); } catch (e) {
          // Not written: the list and its history as they were.
          this.list.files = before;
          this.history = history;
          this.at = at;
          throw e;
        }
        changed = true;
      });
      this.select(shown.add.map((e) => e.path));
      const removed = shown.drop.length;
      void this.w3.window.showInfo(`Cleaned up the import list: ${removed.toLocaleString()} ${removed === 1 ? "entry" : "entries"} removed, ${plural(shown.add.length, "file")} added. Undo takes it back.`);
    }).then((ok) => ok && changed);
  }
  /** The whole of a clean-up in the Output panel ("Import Manager"). */
  private writeCleanup(c: ImportCleanup) {
    const out = this.w3.output.channel("Import Manager");
    out.append(cleanupSummary(c, 0));
    for (const d of c.drop) out.append(`  - ${d.reason === "blank" ? `(entry ${d.index + 1}, no name)` : d.entry.path}`);
    for (const e of c.keptProvided) out.append(`  = ${e.path} (the game or the campaign provides it)`);
    for (const e of c.add) out.append(`  + ${e.path}`);
    out.show();
  }
  /** Moves a project file; an editor tab open on it follows to the new path (closed and opened again), so it shows the file as it is there. Unsaved changes in it refuse the move. */
  private async moveFile(from: string, to: string): Promise<void> {
    const key = (p: string) => p.replace(/\\/g, "/").toLowerCase();
    const editors = this.w3.editors;
    if (editors.isDirty(from)) throw new Error(`${from} has unsaved changes in an editor; save or close it first.`);
    const tabs = editors.openPaths().filter((p) => key(p) === key(from));
    for (const p of tabs) await editors.close(p);
    try { await this.w3.workspace.rename(from, to); }
    catch (e) { for (const p of tabs) await editors.open(p).catch(() => {}); throw e; }
    if (tabs.length) await editors.open(to);
  }
  private pathFs(): PathFs {
    return { ...this.replaceFs(), rename: (a, b) => this.moveFile(a, b), isDirty: (p) => this.w3.editors.isDirty(p) };
  }
  /** The workspace as a replace uses it. */
  private replaceFs(): ReplaceFs {
    const ws = this.w3.workspace;
    return {
      readBytes: (p) => ws.readBytes(p), writeBytes: (p, b) => ws.writeBytes(p, b), copy: (a, b) => ws.copy(a, b), delete: (p) => ws.delete(p),
      size: (p) => this.files().get(p.toLowerCase())?.size,
    };
  }
  /** Replace File: the entry keeps its path and flags, the project file (`file`) gets the content of a file chosen
   *  on disk, as one undo step. Editors showing the file take the new content (it is saved through the workspace). */
  replace(e: ImportEntry, file: string) {
    void this.run("Replace", async () => {
      if (this.busy) throw new Error("Another replace is still being written.");
      const root = this.w3.workspace.project()?.root;
      const src = await this.w3.window.pickFile({ title: `Replace ${e.path} with` });
      // The editor closed or another project opened during the choice: nothing is done.
      if (!src || this.disposed || this.w3.workspace.project()?.root !== root) return;
      const ext = (p: string) => (/\.([^.\\/]+)$/.exec(p)?.[1] ?? "").toLowerCase();
      if (ext(src) !== ext(e.path) && !(await this.w3.window.confirm(`${src.split(/[\\/]/).pop()} isn't a .${ext(e.path) || "(no extension)"} file. It is stored as ${e.path} anyway, and what uses that path reads it as such.`, "Replace", 60000))) return;
      const size = this.files().get(file.toLowerCase())?.size ?? 0;
      if (size > UNDO_LIMIT && !(await this.w3.window.confirm(`${e.path} is too large to keep for undo: replacing it can't be taken back.`, "Replace", 60000))) return;
      if (this.disposed || this.w3.workspace.project()?.root !== root || this.busy) return;
      await this.queue.hold(async () => {
        const step = await this.w3.window.withProgress(`Replacing ${e.path}`, () => replaceFile(this.replaceFs(), file, src));
        this.history.splice(this.at, this.history.length, { replace: step });
        this.at = this.history.length;
      });
      this.preview_ = null;
      void this.w3.window.showInfo(`Replaced ${e.path}.`);
    });
  }
  /** Replace File on the one selected entry (the command). */
  async replaceSelected() {
    const sel = this.shown.filter((r) => this.selected.has(r.key));
    if (sel.length !== 1) throw new Error("Select one imported file to replace.");
    let e = rowEntries(sel[0])[0];
    // A row with several versions: which one.
    const sides = SIDES.filter((s) => sel[0][s]);
    if (sides.length > 1) {
      const c = await this.w3.window.showInfo(`Replace which version of ${sel[0].path}?`, ...sides.map((s) => `${SIDE_NAME[s]} version`), "Cancel");
      const side = sides.find((s) => c === `${SIDE_NAME[s]} version`);
      if (!side) return;
      e = sel[0][side]!;
    }
    const f = this.fileOf(e);
    if (!f) throw new Error(`${e.path} isn't in the project's map folder.`);
    this.replace(e, f.path);
  }
  /** "Add Reforged Version…" / "Add Classic Version…" / "Add 3.0 Version…" on the one selected row (the command): `side`'s,
   *  else the likeliest (Reforged for a plain file, Classic for a Reforged one; 3.0 only when named). */
  async addVersionSelected(side?: Side) {
    const sel = this.shown.filter((r) => this.selected.has(r.key));
    if (sel.length !== 1) throw new Error("Select one imported file to add a version to.");
    if (!versionToAdd(sel[0], side)) throw new Error(`${sel[0].path} has ${side ? `a ${SIDE_NAME[side]} version` : "all of its versions"} already.`);
    await this.addVersion(sel[0], side);
  }
  /** Picks a file on disk and stores it as the row's other version: below _HD.w3mod\ for a plain import, at the plain
   *  path for a Reforged one; the same name, so the object data's one path finds the version of each graphics mode. A
   *  model's textures next to it can come along (asked). */
  private addVersion(row: ImportRow, side?: Side): Promise<boolean> {
    return this.run("Add version", async () => {
      const add = versionToAdd(row, side);
      if (!add) return;
      const mode = SIDE_NAME[add.side];
      const root = this.w3.workspace.project()?.root;
      const src = await this.w3.window.pickFile({ title: `${mode} version of ${row.path}` });
      if (!src || this.disposed || this.w3.workspace.project()?.root !== root) return;
      const ext = (p: string) => (/\.([^.\\/]+)$/.exec(p)?.[1] ?? "").toLowerCase();
      if (ext(src) !== ext(row.path) && !(await this.w3.window.confirm(`${src.split(/[\\/]/).pop()} isn't a .${ext(row.path) || "(no extension)"} file. It is stored as ${add.path} anyway, and what uses that path reads it as such.`, "Add", 60000))) return;
      // The row's other version arrived meanwhile, or a file of that name: nothing is written over.
      if (this.disposed || this.w3.workspace.project()?.root !== root || !this.list.files.includes(rowEntries(row)[0])) return;
      if (this.taken(add.path)) throw new Error(`${add.path} is already in the map.`);
      await this.w3.window.withProgress(`Adding ${add.path}`, () => this.w3.workspace.copy(src, projectPath(add.path)));
      this.list.files.push({ flags: add.flags, path: add.path });
      await this.write();
      this.select([add.path]);
      this.render();
      if (bringsTextures(add.path)) await this.bringTextures([{ src, model: add.path, side: add.side }]);
      void this.w3.window.showInfo(`Added the ${mode} version: ${add.path}.`);
    });
  }
  /** Undo (-1) or redo (1) of Replace File, Remove and Change path; pressed while a replace (or another step) is writing, it runs after that. */
  step(dir: -1 | 1) {
    this.queue.step(() => {
      const step = dir < 0 ? this.history[this.at - 1] : this.history[this.at];
      if (!step) return;
      return this.run(`${dir < 0 ? "Undo" : "Redo"} ${"remove" in step ? "Remove" : "path" in step ? "Change path" : "list" in step ? "Clean up" : "Replace File"}`, async () => {
        if ("list" in step) {
          const [from, to] = dir < 0 ? [step.list.after, step.list.before] : [step.list.before, step.list.after];
          if (!sameEntries(this.list.files, from)) throw new Error("The import list changed since; it isn't put back.");
          const was = this.list.files;
          this.list.files = [...to];
          try { await this.write(); } catch (e) { this.list.files = was; throw e; }
          this.select([]);
        } else if ("path" in step) {
          await stepPath(this.pathFs(), this.list, step.path, dir);
          await this.write();
          this.select(step.path.moves.length ? [classicPathOf((dir < 0 ? step.path.moves[0].before : step.path.moves[0].after).path)] : []);
        } else if ("remove" in step) {
          await stepRemove(this.replaceFs(), this.list, step.remove, dir);
          await this.write();
        } else await stepReplace(this.replaceFs(), step.replace, dir);
        this.at += dir;
        this.preview_ = null;
      });
    });
  }

  /** `file`: the project file (its name may differ from the listed path for sounds). */
  private exportFile(path: string, file: string) {
    void this.run("Export", async () => {
      const target = await this.w3.window.pickSaveFile({ title: "Export file", defaultPath: path.split("\\").pop() });
      if (!target) return;
      await this.w3.window.withProgress(`Exporting ${path}`, () => this.w3.workspace.copy(file, target));
      void this.w3.window.showInfo(`Exported to ${target}`);
    });
  }
  /** Several files into a folder, each at its place in the map (names can repeat across folders). */
  private exportMany(files: string[]) {
    void this.run("Export", async () => {
      const dir = await this.w3.window.pickFolder({ title: "Export files to…" });
      if (!dir) return;
      const pairs = files.map((f): [string, string] => [f, `${dir}/${f.replace(/^map\//, "")}`]);
      const exists = await Promise.all(pairs.map(([, to]) => this.w3.backend.invoke<boolean>("fs_exists", { path: to })));
      const clashes = exists.filter(Boolean).length;
      if (clashes) {
        const c = await this.w3.window.showWarning(`${plural(clashes, "file")} already in ${dir}. Overwrite?`, "Overwrite", "Cancel");
        if (c !== "Overwrite") return;
      }
      const { copied, error } = await this.w3.window.withProgress(`Exporting ${plural(pairs.length, "file")}`, () => this.w3.workspace.copyMany(pairs));
      if (error) throw new Error(`${copied} of ${pairs.length} exported, then: ${error}`);
      void this.w3.window.showInfo(`Exported ${plural(copied, "file")} to ${dir}`);
    });
  }
  private openFile(path: string, file: string) {
    // Sounds play here; other files open in the viewer their type has.
    if (kindOf(path) === "Sound") {
      // One at a time: another Play stops the one before, closing the editor stops it (one whose file is still
      // being read then doesn't start at all).
      void this.run("Play", async () => {
        const s = await this.sound.play(async () => soundFromBytes(await this.w3.workspace.readBytes(file)));
        if (s) await s.audio.play().catch((e) => { if ((e as Error)?.name !== "AbortError") throw e; });
      });
      return;
    }
    void this.w3.editors.open(file).catch((e) => this.w3.window.showError(String(e)));
  }

  // ---- view -------------------------------------------------------------------------
  /** Redraws from the files and list as they are now. */
  render() {
    this.base = null;
    this.frame = null;
    this.searchTimer.cancel();
    this.draw();
  }
  /** What the list is drawn from, worked out once per render(): typing in the filter, sorting and the filter lists
   *  redraw from it (draw()) instead of reading the whole project again. */
  private base: { files: Map<string, FileInfo>; facts: RowFacts[]; lower: string[][]; allRows: ImportRow[]; unlisted: string[]; total: number } | null = null;
  private getBase() {
    if (this.base) return this.base;
    const files = this.files();
    const allRows = this.rows(files);
    const facts = allRows.map((row): RowFacts => ({ row, size: rowEntries(row).reduce((n, e) => n + (this.fileOf(e, files)?.size ?? 0), 0) }));
    const lower = allRows.map((r) => [r.path.toLowerCase(), ...rowEntries(r).map((e) => e.path.toLowerCase())]);
    // Files in the map folder that the list doesn't register (and that aren't the map's own); the Problems view warns
    // of each (the same rule: lib/imports.ts unlistedFiles).
    const unlisted = unlistedFiles([...files.values()].map((f) => f.path), this.list.files, this.folder).map(archivePath);
    const total = this.list.files.reduce((n, e) => n + (this.fileOf(e, files)?.size ?? 0), 0);
    return (this.base = { files, facts, lower, allRows, unlisted, total });
  }
  private draw() {
    const { files, allRows, total } = this.getBase();
    const q = this.query.trim().toLowerCase();
    const base = this.base!;
    const matching = base.facts.filter((_, i) => !q || base.lower[i].some((p) => p.includes(q))).filter((f) => passes(f, this.filters));
    const listedFacts = sortRows(matching, this.sort);
    const listed = listedFacts.map((f) => f.row);
    const unlisted = base.unlisted.filter((p) => !q || p.toLowerCase().includes(q));
    this.shown = listed;
    const shownKeys = new Set(listed.map((r) => r.key));
    for (const k of this.selected) if (!shownKeys.has(k)) this.selected.delete(k);

    this.rowCache.prune(new Set(allRows.map((r) => r.key)));
    const frame = this.frameFor(allRows);
    frame.count.textContent = matching.length === allRows.length ? `${this.list.files.length} imported · ${formatBytes(total)}`
      : `${totals(listedFacts).entries} of ${this.list.files.length} imported · ${formatBytes(totals(listedFacts).size)} of ${formatBytes(total)}`;
    // Only the table's rows and what follows them change on a key: the toolbar and its search box stay as they are.
    const rows = listed.map((r) => this.rowEl(r, files));
    frame.thead.replaceChildren(h("tr", {}, this.sortHeader("path", "Path in the map"), this.sortHeader("type", "Type"), this.sortHeader("size", "Size"), h("th", { title: "Import flags (war3map.imp)" }, "Flags")));
    placeRows(frame.tbody, rows);
    const capped = capList(unlisted, UNLISTED_SHOWN);
    frame.body.replaceChildren(
      ...(listed.length ? [frame.table] : [h("p.muted", {}, q || Object.values(this.filters).some(Boolean) ? "No imported file matches." : "No imported files yet.")]),
      ...(unlisted.length ? [h("h3", {}, `Files in the map that aren't listed (${unlisted.length})`),
        h("p.muted", {}, "They are packed into the map, but the World Editor's Import Manager doesn't show them."),
        h("div.imp-unlisted", {}, ...capped.shown.map((p) => h("div.imp-unlisted-row", {}, h("span.imp-path", {}, p),
          ...(this.editable ? [h("button", { onclick: () => this.register(p) }, "Add to list")] : []))),
        ...(capped.more ? [h("p.muted", {}, `… and ${capped.more} more: filter by path to see them.`)] : []))] : []));
    frame.detail.replaceChildren(this.detailPane(files));
    // The list's place as its tab last had it (viewState), put back once the rows are there.
    if (this.pendingScroll !== undefined) { this.stopScroll(); this.stopScroll = restoreScroll(frame.main, this.pendingScroll); this.pendingScroll = undefined; }
  }

  /** The parts of the view that stay while the list is redrawn (a key in the search box, a sort, a filter): built when
   *  the view is rendered from the files again, or when it was taken out of the page. */
  private frame: { main: HTMLElement; count: HTMLElement; thead: HTMLElement; tbody: HTMLElement; table: HTMLElement; body: HTMLElement; detail: HTMLElement } | null = null;
  /** The search box acts this long after the last key. */
  searchTimer = new DueTimer(() => { if (!this.disposed) this.draw(); }, 150);
  private frameFor(allRows: ImportRow[]) {
    if (this.frame && this.el.contains(this.frame.main)) return this.frame;
    const search = h("input.imp-search", { type: "search", placeholder: "Filter by path", value: this.query,
      oninput: () => { this.query = search.value; this.searchTimer.schedule(); } });
    // Which graphics modes the next imports of models and textures are for.
    const USE_IN: [UseIn, string, string][] = [
      ["both", "Both graphics modes", "Models and textures go to their plain path: Classic and Reforged both read it"],
      ["classic", "Classic (plain path)", "The plain path, which Classic reads. Reforged reads it too until the map has a _HD.w3mod\\ version of the file: nothing in the game's layers hides a plain file from Reforged (a file below _HD.w3mod\\ always wins there, so it can only replace it), so it can't be made Classic only. Add Reforged Version… gives Reforged its own"],
      ["reforged", "Reforged only", "Models and textures go below _HD.w3mod\\ (the object data names the plain path): only Reforged reads them"],
      ["de", "3.0 only", "Models and textures go below _DE.w3mod\\ (the object data names the plain path): only 3.0 reads them"]];
    const useIn = h("select.imp-use-in", { title: USE_IN.find((u) => u[0] === this.useIn)?.[2] ?? "",
      onchange: () => { this.useIn = useIn.value as UseIn; this.render(); } },
    ...USE_IN.map(([value, label, title]) => h("option", { value, title, selected: value === this.useIn }, label))) as HTMLSelectElement;
    const count = h("span.muted.imp-count", { title: "Entries and size shown, out of all imported" });
    const toolbar = h("div.imp-toolbar", {},
      ...(this.editable ? [h("button.primary", { onclick: () => this.importFiles() }, "Import files…"), h("button", { onclick: () => this.importFolder() }, "Import folder…"),
        h("button.imp-cleanup", { title: "Removes entries without a name or without a file, and lists the map's files that aren't listed: previewed first, Ctrl+Z takes it back", onclick: () => void this.cleanUp() }, "Clean up list…"),
        h("label.imp-use-label", {}, "Use in", useIn)] : []),
      search, ...this.filterBoxes(allRows), count);
    const thead = h("thead", {}), tbody = h("tbody", {});
    const table = h("table.imp-table", {}, thead, tbody);
    const body = h("div.imp-body", {});
    const main = h("div.imp-main", {}, toolbar, body);
    const detail = h("div.imp-detail", {});
    this.el.replaceChildren(main, detail);
    return (this.frame = { main, count, thead, tbody, table, body, detail });
  }

  /** The detail pane's content for the selection. */
  private detailPane(files: Map<string, FileInfo>): HTMLElement {
    const sel = this.shown.filter((r) => this.selected.has(r.key));
    return sel.length > 1 ? this.detailMany(sel, files)
      : sel.length ? this.detail(sel[0], files)
      : h("p.muted", {}, "Select a file to change its path, open, export or remove it. Ctrl and Shift select several.");
  }

  /** The built <tr> per row key with what it was built from: a redraw reuses the ones whose row is unchanged (typing in
   *  the filter or clicking a row must not rebuild 1,600 rows). */
  private rowCache = new RowCache<HTMLElement>();
  private rowEl(r: ImportRow, files: Map<string, FileInfo>): HTMLElement {
    const found = rowEntries(r).map((e) => this.fileOf(e, files));
    const shown = shownEntry(r, this.mode());
    const f = this.fileOf(shown, files);
    const sig = JSON.stringify([rowEntries(r).map((e) => [e.path, e.flags]), found.map((x) => x ? [x.path, x.size] : null), shown.path, this.mode(), this.folder]);
    const tr = this.rowCache.get(r.key, sig, () => {
      const size = found.reduce((n, x) => n + (x?.size ?? 0), 0);
      const tr = h(`tr.imp-row${found.some((x) => !x) ? ".missing" : ""}`, {
        onclick: (ev: MouseEvent) => {
          const next = clickSelection(this.shown.map((x) => x.key), this.selected, this.anchor, r.key, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey });
          this.selected = next.selected;
          this.anchor = next.anchor;
          this.renderSelection();
        },
        ondblclick: () => { if (f && f.size <= MAX_OPEN) this.openFile(shown.path, f.path); },
        title: found.some((x) => !x) ? "Not in the project's map folder" : "",
      }, h("td.imp-path", {}, r.classic ? this.shownPath(r.classic, found[0]) : r.path, ...this.badges(r)), h("td", {}, kindOf(r.path)),
      h("td.imp-size", {}, found.every((x) => !x) ? "missing" : formatBytes(size)), h("td.muted", {}, rowEntries(r).map((e) => String(e.flags)).join(" / ")));
      return tr;
    });
    tr.classList.toggle("active", this.selected.has(r.key));
    return tr;
  }

  /** A click changed only the selection: the rows' highlight and the detail pane, not the list. */
  private renderSelection() {
    for (const [k, tr] of this.rowCache.entries()) if (tr.classList.contains("active") !== this.selected.has(k)) tr.classList.toggle("active");
    const pane = this.el.querySelector(".imp-detail");
    if (!pane) return this.render();
    pane.replaceChildren(this.detailPane(this.getBase().files));
  }

  /** The list's scroll position (the tab's viewState). */
  scrollTop(): number { return Math.round(this.el.querySelector<HTMLElement>(".imp-main")?.scrollTop ?? this.pendingScroll ?? 0); }
  /** Where the list scrolls to when it is next drawn. */
  pendingScroll: number | undefined;
  stopScroll: () => void = () => {};

  /** A column header that sorts by its column; clicking it again reverses. */
  private sortHeader(key: SortKey, label: string): HTMLElement {
    const on = this.sort?.key === key;
    return h("th.imp-sort", { title: "Sort by this column; click again to reverse", "aria-sort": on ? (this.sort!.dir === 1 ? "ascending" : "descending") : "none",
      onclick: () => { this.sort = nextSort(this.sort, key); this.draw(); } }, label, on ? (this.sort!.dir === 1 ? " ▲" : " ▼") : "");
  }
  /** One choice list per filter (view.ts FILTERS); the types are those the list holds. */
  private filterBoxes(rows: ImportRow[]): HTMLElement[] {
    return FILTERS.map((f) => {
      const options = f.id === "type" ? [f.options[0], ...typeOptions(rows).map((t) => ({ value: t, label: t }))] : f.options;
      const cur = this.filters[f.id] ?? "";
      const box = h(`select.imp-filter.imp-filter-${f.id}`, { title: `Filter by ${f.label.toLowerCase()}`,
        onchange: () => { this.filters = { ...this.filters, [f.id]: box.value }; this.draw(); } },
      ...options.map((o) => h("option", { value: o.value, title: (o as { title?: string }).title ?? "", selected: o.value === cur }, o.label))) as HTMLSelectElement;
      return box;
    });
  }

  private detail(row: ImportRow, files: Map<string, FileInfo>): HTMLElement {
    const several = rowEntries(row).length > 1;
    // The version the graphics mode set reads (opened, previewed); a row of one version has just that.
    const e = shownEntry(row, this.mode());
    const file = this.fileOf(e, files);
    const exists = !!file;
    const versions = rowEntries(row).map((x) => ({ e: x, f: this.fileOf(x, files), mode: SIDE_NAME[SIDES.find((s) => row[s] === x)!] }));
    const path = h("input.imp-path-edit", { type: "text", value: row.classic ? this.shownPath(row.classic, versions[0].f) : row.path, readOnly: !this.editable });
    const adds = this.editable ? versionsToAdd(row) : [];
    const modes = several ? versions.map((v) => `${v.mode}: ${v.e.path}`).join(" · ")
      : row.reforged ? `Reforged only (${row.reforged.path}): Classic reads nothing at this path from the map.`
      : row.de ? `3.0 only (${row.de.path}): Classic and Reforged read nothing at this path from the map.`
      : "All graphics modes (one file at the plain path).";
    return h("div", {},
      h("h3", {}, row.path.split(/[\\/]/).pop() ?? row.path, ...this.badges(row)),
      h("div.imp-field", {}, h("label", {}, "Path in the map"), path,
        ...(this.editable ? [h("button", { title: row.reforged || row.de ? "The other versions move along, below _HD.w3mod\\ and _DE.w3mod\\" : "", onclick: () => this.changePath(row, path.value) }, "Change path")] : [])),
      h("p.muted", {}, "Models, textures and sounds are referred to by this path (object data, triggers, other models)."),
      h("div.imp-field", {}, h("label", {}, "Graphics modes"), h("span.imp-modes", {}, modes)),
      ...(this.editable ? versions.map((v) => this.modeSelect(row, SIDES.find((s) => row[s] === v.e)!, several)) : []),
      h("div.imp-field", {}, h("label", {}, "Type"), h("span", {}, `${kindOf(row.path)} · flags ${versions.map((v) => v.e.flags).join(" / ")}`)),
      versions.every((v) => v.f) ? null : h("p.imp-warn", {}, `${versions.length > 1 ? `The ${versions.filter((v) => !v.f).map((v) => v.mode).join(" and ")} version isn't` : "This file isn't"} in the project's map folder, so it isn't packed. (Blizzard's own maps list files the game provides itself.)`),
      h("div.imp-actions", {},
        // Viewers load the whole file: very large ones (maps, campaigns, movies) can only be exported.
        h("button", { disabled: !exists || (file?.size ?? 0) > MAX_OPEN, title: (file?.size ?? 0) > MAX_OPEN ? "Too large to open here" : several ? `The ${SIDE_NAME[SIDES.find((s) => row[s] === e)!]} version (the graphics mode set)` : "",
          onclick: () => file && this.openFile(e.path, file.path) }, kindOf(e.path) === "Sound" ? "▶ Play" : "Open"),
        // A row's versions are exported together, each at its place in the map.
        h("button", { disabled: !versions.some((v) => v.f), title: several ? "Every version, each at its place in the map below the chosen folder" : "",
          onclick: () => (several ? this.exportMany(versions.flatMap((v) => v.f?.path ?? [])) : file && this.exportFile(e.path, file.path)) }, "Export…"),
        ...(this.editable ? [
          ...versions.map((v) => h("button.imp-replace", { disabled: !v.f, title: "Another file's content under this path (Ctrl+Z takes it back)",
            onclick: () => v.f && this.replace(v.e, v.f.path) }, several ? `Replace ${v.mode}…` : "Replace…")),
          ...(several ? [h("button.imp-remove", { onclick: () => this.remove([row]) }, "Remove…"),
            ...versions.map((v) => h(`button.imp-remove-${SIDES.find((s) => row[s] === v.e)}`, { title: "Leaves the other versions as they are", onclick: () => this.remove([row], [SIDES.find((s) => row[s] === v.e)!]) }, `Remove ${v.mode}`))]
            : [h("button.imp-remove", { onclick: () => this.remove([row]) }, "Remove")])] : [])),
      adds.length ? h("div.imp-actions", {}, ...adds.map((add) => h("button.imp-add-version", {
        title: add.side === "reforged" ? `A file for Reforged, stored as ${add.path}: Reforged reads it instead of the plain one`
          : add.side === "de" ? `A file for 3.0, stored as ${add.path}: 3.0 reads it before the plain one`
          : `A file for Classic, stored as ${add.path}: Classic reads it, the other graphics modes keep their own version`,
        onclick: () => void this.addVersion(row, add.side) }, `Add ${SIDE_NAME[add.side]} Version…`))) : null,
      file ? this.preview(e.path, file, SIDES.find((s) => row[s] === e)!) : null);
  }

  /** A version's graphics mode, to change it (the World Editor's Mode column); the modes the row has already are off. */
  private modeSelect(row: ImportRow, side: Side, several: boolean): HTMLElement {
    const label = several ? `Move the ${SIDE_NAME[side]} version to` : "Move to";
    const select = h("select.imp-mode", { "data-side": side, title: "The file moves to that mode's folder: the plain path for Classic, _HD.w3mod\\ for Reforged, _DE.w3mod\\ for 3.0 (Ctrl+Z takes it back)",
      onchange: () => this.changeMode(row, side, select.value as Side) },
    ...SIDES.map((s) => h("option", { value: s, selected: s === side, disabled: s !== side && !!row[s] }, SIDE_NAME[s]))) as HTMLSelectElement;
    return h("div.imp-field", {}, h("label", {}, label), select);
  }

  /** The graphics modes of a row with a Reforged or 3.0 version ("Classic", "Reforged", "3.0"); none for a plain file
   *  alone (every mode reads it). */
  private badges(row: ImportRow): HTMLElement[] {
    if (!row.reforged && !row.de) return [];
    return [...(row.classic ? [h("span.imp-badge", { title: "Classic reads this version" }, "Classic")] : []),
      ...(row.reforged ? [h("span.imp-badge.reforged", { title: `Reforged reads ${row.reforged.path}` }, "Reforged")] : []),
      ...(row.de ? [h("span.imp-badge.de", { title: `3.0 reads ${row.de.path}` }, "3.0")] : [])];
  }

  private detailMany(rows: ImportRow[], files: Map<string, FileInfo>): HTMLElement {
    const entries = rows.flatMap(rowEntries);
    const found = entries.flatMap((e) => this.fileOf(e, files) ?? []);
    const size = found.reduce((n, f) => n + f.size, 0);
    const paths = [...new Set(found.map((f) => f.path))];
    const missing = entries.length - found.length;
    return h("div", {},
      h("h3", {}, plural(entries.length, "file") + (entries.length !== rows.length ? ` in ${rows.length.toLocaleString()} rows (Classic, Reforged and 3.0 versions)` : "")),
      h("p.muted", {}, `${formatBytes(size)}${missing ? ` · ${missing} not in the project's map folder` : ""}`),
      h("div.imp-actions", {},
        h("button", { disabled: !paths.length, title: "Keeps each file's path in the map below the chosen folder", onclick: () => this.exportMany(paths) }, "Export…"),
        ...(this.editable ? [h("button", { onclick: () => this.remove(rows) }, "Remove")] : [])));
  }

  /** The image itself, for files that are images and can be decoded here. */
  dropModelPreview() {
    this.modelPreview?.view.dispose();
    this.modelPreview = null;
  }
  /** The sound played last (a double-click on a sound file). */
  readonly sound = new PreviewPlayer<{ audio: HTMLAudioElement; url: string }>();
  /** `side`: the version the file is, whose model reads the map's and the game's files of that graphics mode first
   *  whatever the graphics mode set (Classic: the one set). */
  private preview(path: string, file: FileInfo, side: Side = "classic"): HTMLElement | null {
    const modelKey = kindOf(path) === "Model" ? previewKey(path, file, "model") : null;
    if (modelKey === null) this.dropModelPreview();
    if (modelKey !== null) {
      if (this.modelPreview?.key !== modelKey) {
        this.dropModelPreview();
        try {
          const entry = { key: modelKey, view: null as unknown as ModelPreview, failed: false };
          // A model that can't be shown says so like an image does (the preview's own message names the file).
          entry.view = new ModelPreview(this.w3, { prefer: SIDE_PREFER[side], exact: true,
            onFail: () => { entry.failed = true; entry.view.el.replaceChildren(h("small.muted", {}, "No preview for this file.")); } });
          this.modelPreview = entry;
          entry.view.show(path);
        } catch {
          this.dropModelPreview();
          return h("div.imp-preview", {}, h("small.muted", {}, "No preview for this file."));
        }
      }
      return h("div.imp-preview", {}, this.modelPreview!.view.el);
    }
    if (kindOf(path) !== "Image" || previewKey(path, file, "image") === null) return null;
    const box = h("div.imp-preview");
    const key = `${file.path}|${file.modified}`;
    if (this.preview_?.key === key) { box.append(this.preview_.canvas); return box; }
    void this.w3.workspace.readBytes(file.path).then((bytes) => {
      const image = decodeImage(bytes, file.path);
      // Each level halves the sides (and levels are decoded on demand, so only this one is).
      let level = 0;
      while (level + 1 < image.mipCount && Math.max(image.width, image.height) >> (level + 1) >= PREVIEW_SIDE) level++;
      const mip = image.mip(level);
      const canvas = h("canvas", { width: mip.width, height: mip.height, title: `${image.format}, ${image.width} × ${image.height}` }) as HTMLCanvasElement;
      canvas.getContext("2d")!.putImageData(new ImageData(mip.rgba as Uint8ClampedArray<ArrayBuffer>, mip.width, mip.height), 0, 0);
      this.preview_ = { key, canvas };
      box.replaceChildren(canvas);
    }).catch(() => box.replaceChildren(h("small.muted", {}, "No preview for this file.")));
    return box;
  }
}
