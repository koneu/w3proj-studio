import type { ExtensionContext, FilesReplace, ReplaceWork, W3Api } from "../../extensions/api";
import { PROBLEMS_SERVICE, type ProblemsService } from "../../extensions/services";
import { gameProgram, joinPath, onWindows } from "../../lib/paths";
import { TEST_MAP_SETTINGS, testCopyPath, testMapArgs, testMapOptions } from "./testmap";
import { recordIntervalMs, withRecorder } from "../../lib/script/recorder";
import { chunkName, RECORDING_FOLDER, recordingKey, recordingRun } from "../../lib/recording";
import { checkOpenedProject, offerStrayMoves } from "./strays";
import { dropUnusedStrings } from "./prunestrings";
import { namesToStringTable } from "./namestrings";
import { blocksPacking, countProblems } from "../../lib/problemcount";
import { releaseRefusal, type ReleaseResult } from "../../lib/release";
import { sizeReport } from "../../lib/sizereport";
import { loadOpenState } from "../../lib/terrain/openset";
import { staleScriptReason, type ScriptState } from "../../lib/script/guard";
import { deleteQuestion, wouldDelete } from "../../lib/syncdeletes";
import { syncReplaces, unsavedQuestion } from "./syncunsaved";
import { requireProject } from "../../lib/formats/mapdoc";
import { prepareFolder } from "./openfolder";
import { packMap } from "./packtool";
import { isFilesProject, noMapSentence } from "../../lib/projectkind";

interface UnpackReport {
  files: { archive_name: string; codec?: string; note?: string }[];
  unnamed: string[];
  errors: [string, string][];
  written: number;
  deleted: number;
  unchanged: number;
  /** Files with a "\" in their name that the sync left alone (from the project root). */
  strays?: string[];
  /** Classic files the sync kept as the project had them: the map held their _HD.w3mod version's bytes under the plain
   *  name, as the World Editor in HD mode saves an import a unit uses (from the project root). */
  kept_classic?: string[];
  /** `.mdl` files the sync left as the project had them: only the `// MDLFile version` / `// Exported on`
   *  header lines differed (from the project root). */
  kept_mdl?: string[];
  /** The map file recorded for replays (w3proj.toml [[replay.maps]]), or why it couldn't be. */
  source?: { file?: string; sha1?: string };
  source_error?: string;
}

interface PackReport {
  output: string;
  files: number;
  bytes: number;
  /** What the packed map has that the user should know (w3proj PackReport.warnings). */
  warnings?: string[];
  /** The languages' string tables the packed import list names and the project's doesn't (w3proj
   *  PackReport.listed_locale_tables): `<list>: <archive name>`. */
  listed_locale_tables?: string[];
}

/** A script replaced in one packed map (the backend's project_pack `script`; Test Map's recorder). */
interface PackScript { name: string; token: string; text: string }

const MAP_FILTERS = [{ name: "Warcraft III map or campaign", extensions: ["w3x", "w3m", "w3n"] }];

function baseName(p: string) {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!.replace(/\.(w3x|w3m|w3n)$/i, "");
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const out = w3.output.channel("Project");
  const projectItem = w3.statusBar.add({ id: "w3.project.name", text: "", command: "w3.project.reveal", priority: 100 });
  const weItem = w3.statusBar.add({ id: "w3.project.we", text: "", tooltip: "World Editor is open; saves sync into the project", align: "right", priority: 50 });
  // The release step on screen (not only in the command palette): pack, and pack + start the game.
  const buildItem = w3.statusBar.add({ id: "w3.project.build", text: "", command: "w3.project.pack", priority: 99 });
  const toGameItem = w3.statusBar.add({ id: "w3.project.toGame", text: "", command: "w3.project.packToGame", priority: 98.5 });
  const testItem = w3.statusBar.add({ id: "w3.project.test", text: "", command: "w3.project.testMap", priority: 98 });
  ctx.subscriptions.push(projectItem, weItem, buildItem, toGameItem, testItem);
  /** World Editors opened from here and not closed yet: the mark stays until the last one has closed. */
  let editorsOpen = 0;
  /** Editors running per edit build: while one has the file open it isn't packed again (its watcher would report that
   *  as the editor's save, and an unsynced save in it would be overwritten). */
  const openOn = new Map<string, number>();
  /** Questions about unsaved changes waiting before a sync, per map. */
  const askingFor = new Map<string, number>();

  const root = () => {
    const p = w3.workspace.project();
    if (!p) throw new Error("Open or import a project first.");
    return p.root;
  };

  /** The open project's folder for what needs its map; a files project refuses with its sentence (the commands are held
   *  by their `when: "map"` already; this is for the calls that reach these functions by another way). */
  const mapRoot = (what: string) => {
    const r = root();
    if (isFilesProject(w3.workspace.project())) throw new Error(noMapSentence(r, what));
    return r;
  };

  const updateStatus = () => {
    const p = w3.workspace.project();
    projectItem.text = p ? `◈ ${p.name.replace(/\|c[0-9a-f]{8}|\|r/gi, "")}` : "";
    projectItem.tooltip = p?.root ?? "";
    // A files project has no map to pack or test: no buttons for it.
    const map = p && !isFilesProject(p) ? p : null;
    buildItem.text = map ? "⬇ Build" : "";
    buildItem.tooltip = map ? `Pack the project into ${map.default_output} (Ctrl+Shift+B outside the terrain view)` : "";
    toGameItem.text = map ? "⇪ To Game" : "";
    toGameItem.tooltip = map ? "Pack the project into Warcraft III's Maps folder (its w3proj folder), to start it from Custom Game" : "";
    testItem.text = map ? "▶ Test" : "";
    testItem.tooltip = map ? "Pack and start Warcraft III with the map (Ctrl+F5)" : "";
  };
  ctx.subscriptions.push(w3.workspace.onDidChange(updateStatus));

  // A project just opened is looked at once: stray files of an older version, map files that differ only in case.
  let checkedRoot: string | null = null;
  const checkOpened = () => {
    const root = w3.workspace.project()?.root ?? null;
    if (root === checkedRoot) return;
    checkedRoot = root;
    // Stray files and case clashes are about a map's files: a files project has none to look at.
    if (root && !isFilesProject(w3.workspace.project())) void checkOpenedProject(w3, root, out).catch((e) => out.append(`could not look at ${root}: ${e instanceof Error ? e.message : String(e)}`));
  };
  ctx.subscriptions.push(w3.workspace.onDidChange(checkOpened));
  checkOpened();

  const logReport = (title: string, r: UnpackReport) => {
    out.append(`${title}: ${r.files.length} files (${r.files.filter((f) => f.codec).length} via codecs) — ${r.written} written, ${r.unchanged} unchanged, ${r.deleted} deleted`);
    for (const f of r.files.filter((f) => f.note)) out.append(`  stored raw: ${f.archive_name} (${f.note})`);
    for (const f of r.unnamed) out.append(`  unnamed (not packed): ${f}`);
    for (const [f, e] of r.errors) out.append(`  unreadable: ${f}: ${e}`);
    for (const f of r.strays ?? []) out.append(`  kept (a "\\" in the name, not deleted): ${f}`);
    for (const f of r.kept_classic ?? []) out.append(`  kept the project's Classic file (the map had its _HD.w3mod version's bytes in its place): ${f}`);
    for (const f of r.kept_mdl ?? []) out.append(`  kept the project's .mdl file (only its export header changed): ${f}`);
    if (r.source) out.append(`  recorded ${r.source.file ?? "the map file"} (SHA-1 ${r.source.sha1 ?? "?"}) in w3proj.toml: its replays count as this map's`);
    if (r.source_error) out.append(`  the map file was not recorded for replays: ${r.source_error}`);
  };

  /** Unpacks, asking before writing an incomplete (protected) map, and with `askDeletes` before deleting files of the
   *  project the map doesn't have (the backend then writes nothing until the answer). `stale`: true when an answer
   *  no longer counts (another project opened while the question waited); then nothing is written. `replace`: the open
   *  editors the files are replaced under; it asks about unsaved changes before each try, and a no writes nothing. */
  const unpack = async (map: string, dir: string, title: string, askDeletes = false, stale = () => false, overwriteMdlHeaders = false, replace?: FilesReplace): Promise<UnpackReport | null> => {
    let allowIncomplete = false, refuseDeletes = askDeletes;
    const write = () => w3.window.withProgress(title, () => w3.backend.invoke<UnpackReport>("project_unpack", {
      // recordSource: the map file's identity goes into w3proj.toml [[replay.maps]], so its replays count as this map's.
      map, dir, allowIncomplete, refuseDeletes, overwriteMdlHeaders, recordSource: true, install: w3.settings.get<string>("game.installDir"),
    }));
    for (;;) {
      try {
        return replace ? (await replace.run(write))?.value ?? null : await write();
      } catch (e) {
        const msg = String(e);
        const gone = wouldDelete(e);
        if (gone && refuseDeletes) {
          out.append(`syncing from ${map} would remove ${gone.length} files:`);
          for (const g of gone) out.append(`  ${g}`);
          const q = deleteQuestion(gone, baseName(map));
          const choice = await w3.window.showWarning(q.message, ...q.actions);
          if (choice === "Show list") out.show();
          if (choice !== q.actions[0]) return null;
          if (stale()) { out.append(`not synced from ${map}: ${dir} is no longer the open project`); return null; }
          refuseDeletes = false;
        } else if (msg.startsWith("INCOMPLETE") && !allowIncomplete) {
          const choice = await w3.window.showWarning(
            `${msg.replace("INCOMPLETE: ", "")}. Those files can't be packed back. Continue anyway?`,
            "Continue",
            "Cancel",
          );
          if (choice !== "Continue") return null;
          if (stale()) { out.append(`not synced from ${map}: ${dir} is no longer the open project`); return null; }
          allowIncomplete = true;
        } else throw e;
      }
    }
  };

  /** `check`: run the Problems checks first and ask before packing a map with errors. `script`: the map's script
   *  replaced in this packed map only (Test Map's recorder; the backend refuses it for the release output). */
  const pack = async (output: string | null, check = false, prepared = false, script?: PackScript): Promise<PackReport | null> => {
    if (!prepared && !(await prepare(check))) return null;
    // Setting pack.attributes: an (attributes) as `w3proj pack --attributes` writes it. Off, the call is as it always was.
    const attributes = w3.settings.get<boolean>("pack.attributes") === true;
    // Setting pack.listLocaleTables: the packed import list names the languages' string tables (`w3proj pack
    // --list-locale-tables`); w3proj.toml's [pack] list_locale_tables does it in the backend whatever the setting.
    const listLocaleTables = w3.settings.get<boolean>("pack.listLocaleTables") === true;
    const args = { root: mapRoot("pack"), output, ...(attributes ? { attributes } : {}), ...(listLocaleTables ? { listLocaleTables } : {}), ...(script ? { script } : {}) };
    const r = await w3.window.withProgress("Packing map", () => w3.backend.invoke<PackReport>("project_pack", args));
    for (const t of r.listed_locale_tables ?? []) out.append(`listed a language's string table in the packed import list: ${t}`);
    for (const w of r.warnings ?? []) out.append(`warning: ${w}`);
    out.append(`packed ${r.files} files, ${r.bytes} bytes → ${r.output}${attributes ? " (with an (attributes), setting pack.attributes)" : ""}`);
    return r;
  };
  /** The release step (w3proj release, crates/cli release.rs): what a pack does to the project first, then the map check
   *  (the Problems checks), then the size report, then the pack. An error stops it before anything is packed. Resolves
   *  with the refusal (the problems named), or the packed map. */
  const release = async (): Promise<ReleaseResult> => {
    const dir = mapRoot("release");
    // Every editor saved and the project prepared the way a pack does, so the check sees what is packed.
    await prepare(false);
    const problems = await w3.services.get<ProblemsService>(PROBLEMS_SERVICE);
    const checked = await w3.window.withProgress("Checking for problems", () => problems.runChecked());
    // Results that weren't the open project's (it changed during the run) are no check of what is packed.
    if (!checked.checks.length && !checked.disabled.length) throw new Error("The check's results weren't the open project's; nothing was packed.");
    const refusal = releaseRefusal(checked);
    for (const l of refusal.lines) out.append(l);
    out.append(refusal.summary);
    if (refusal.errors > 0) {
      out.append(`release stopped: ${refusal.errors} error${refusal.errors === 1 ? "" : "s"} in the check, nothing was packed`);
      out.show();
      void w3.window.showError(`Release stopped: ${refusal.errors} error${refusal.errors === 1 ? "" : "s"} in the check, nothing was packed. ${refusal.first}`, "Show Problems").then((c) => c === "Show Problems" ? w3.commands.execute("w3.problems.show") : undefined);
      return { refused: true, errors: refusal.errors, warnings: refusal.warnings, first: refusal.first };
    }
    if (w3.workspace.project()?.root !== dir) throw new Error("The project changed while the release was checked; nothing was packed.");
    const attributes = w3.settings.get<boolean>("pack.attributes") === true;
    const listLocaleTables = w3.settings.get<boolean>("pack.listLocaleTables") === true;
    const sized = await w3.window.withProgress("Size report", () => sizeReport(w3, { attributes, listLocaleTables }));
    if (w3.workspace.project()?.root !== dir) throw new Error("The project changed while the release was checked; nothing was packed.");
    const unused = sized.rows.filter((r) => r.unused);
    for (const r of unused) out.append(`warning: unused import ${r.name} (${r.packed} bytes packed)`);
    const r = await pack(null, false, true);
    if (!r) throw new Error("Not packed.");
    out.append(`released: ${r.output} (${r.bytes} bytes)`);
    out.show();
    const extra = refusal.warnings + unused.length;
    // Not awaited: the notification stays until it is dismissed, the command is done now.
    void w3.window.showInfo(`Released ${r.output} (${r.bytes} bytes)${extra ? `; ${extra} warning${extra === 1 ? "" : "s"} (see the Project output)` : ""}`, "Reveal")
      .then((c) => c === "Reveal" ? w3.backend.invoke("reveal_in_explorer", { path: r.output }) : undefined);
    return { refused: false, errors: 0, warnings: refusal.warnings, unusedImports: unused.length, output: r.output, bytes: r.bytes };
  };
  /** What a pack does to the project before the backend packs it: every editor saved, the script, the terrain's derived
   *  files and the destructables' flags settled, the World Editor's save's string rules applied. False: not to be
   *  packed (the user said so at the problems' question). */
  const prepare = async (check: boolean): Promise<boolean> => {
    // What's open in editors goes into the build too.
    const saved = await w3.editors.saveAll();
    if (saved) out.append(`saved ${saved} editor${saved === 1 ? "" : "s"} before packing`);
    // The script follows saves a moment later; it has to be in this build. (The extension can be off.)
    await w3.commands.execute("w3.script.settle").catch(() => {});
    // Likewise pathing, shadows and the minimap, which follow a terrain edit a few seconds later.
    await w3.commands.execute("w3.terrain.settle").catch(() => {});
    // A split project with subterrains closed (Open Subterrains…): its derived files follow part of the map only.
    if (w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json")) {
      const state = await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), mapRoot("pack"));
      if (state?.error) throw new Error(`Not packed: ${state.error}`);
      if (state?.partial) {
        const closed = state.subterrains.filter((s) => !s.open).length;
        throw new Error(`Not packed: ${closed} of the ${state.subterrains.length} subterrains are closed, so pathing, shadows and the minimap follow part of the map only. Open them all (Open Subterrains…), then build.`);
      }
    }
    // Snap and Fix Doodads on Load, which the World Editor applies whenever it opens a map and its save writes: on the
    // placement files as stored, also when the terrain view never opened them (terrain-viewer openrules.ts; the
    // extension can be off). Pathing, shadows and the minimap follow; the script reads the destructables' places.
    type Ruled = { snapped: number; fixed: number; units: number; unitsWritten: boolean; notes: string[] };
    const ruled = await w3.commands.execute<Ruled | null>("w3.terrain.openRulesForPack").catch((e) => {
      out.append(`doodads left as they are: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    for (const n of ruled?.notes ?? []) out.append(`Snap and Fix Doodads on Load: ${n}`);
    if (ruled && (ruled.snapped || ruled.fixed || ruled.unitsWritten)) {
      const parts = [ruled.snapped ? `put ${ruled.snapped} doodad${ruled.snapped === 1 ? "" : "s"} on ${ruled.snapped === 1 ? "its" : "their"} grid and facing` : "",
        ruled.fixed ? `gave ${ruled.fixed} doodad${ruled.fixed === 1 ? "" : "s"} the scale, flags, life or height the World Editor saves` : "",
        ruled.units ? `gave ${ruled.units} unit${ruled.units === 1 ? "" : "s"} the facing the World Editor reads` : ""].filter(Boolean);
      out.append(`${parts.join(", ")} (war3map.doo, war3mapUnits.doo), as the World Editor does when it opens a map (settings Snap and Fix Doodads on Load)`);
      await w3.commands.execute("w3.script.settle").catch(() => {});
    }
    // The destructables' flag "placed by the game" as the script in the build has it (the extension can be off).
    await w3.commands.execute("w3.script.followFlags", { deferStale: true }).catch(() => {});
    if (check) {
      const problems = await w3.services.get<ProblemsService>(PROBLEMS_SERVICE).catch(() => null);
      const checked = problems ? await w3.window.withProgress("Checking for problems", () => problems.runChecked()) : null;
      const found = checked?.problems ?? [];
      const counted = countProblems(found), errors = counted.errors;
      if (found.length || checked?.ignored) out.append(`problems before packing: ${counted.errors} errors, ${counted.warnings} warnings${counted.infos ? `, ${counted.infos} infos` : ""}${checked?.ignored ? `, ${checked.ignored} ignored, see .w3proj/problems-ignore.json` : ""}`);
      if (checked?.ignoreError) out.append(`${checked.ignoreError}; nothing was left out of the problems above`);
      if (blocksPacking(counted)) {
        const c = await w3.window.showWarning(`The map has ${errors} error${errors === 1 ? "" : "s"} (see Problems). Pack anyway?`, "Pack anyway", "Show Problems", "Cancel");
        if (c === "Show Problems") await w3.commands.execute("w3.problems.show");
        if (c !== "Pack anyway") return false;
      }
    }
    // Plain players' and forces' names become strings, in the project too, as the World Editor's save gives them. Not
    // doing so never stops the build: the names just stay plain.
    try {
      const named = await namesToStringTable(w3);
      if (named.kept) out.append(`players' and forces' plain names kept as they are: ${named.kept}`);
      if (named.plainKept) out.append(`kept plain in war3map.w3i: ${named.plainKept.join(", ")}: a string of war3map.wts ends at its first "}", so the game would cut such a name there`);
      for (const c of named.chapters ?? []) {
        out.append(`${c.folder}: gave ${c.added.length} plain player or force name${c.added.length === 1 ? "" : "s"} a string of its war3map.wts${c.added.length ? ` (${c.added.join(", ")})` : ""}${c.reused ? `, ${c.reused} now refer${c.reused === 1 ? "s" : ""} to one with the same text` : ""}, as the World Editor's save does; "MCP: Undo Last AI Edit" takes it back`);
      }
      if (named.reused) out.append(`${named.reused} plain player or force name${named.reused === 1 ? "" : "s"} now refer${named.reused === 1 ? "s" : ""} to a string of war3map.wts with the same text, as the World Editor's save does`);
      const blankedMsg = (n: number[]) => `wrote ${n.length} text${n.length === 1 ? "" : "s"} of war3map.w3i referring to a string the map has no war3map.wts for as "" (TRIGSTR_ ${n.join(", ")}), as the World Editor's save does; "MCP: Undo Last AI Edit" takes it back`;
      for (const c of named.chapters ?? []) if (c.blanked) out.append(`${c.folder}: ${blankedMsg(c.blanked)}`);
      if (named.blanked) out.append(blankedMsg(named.blanked));
      if (named.added.length || named.reused || named.blanked || named.chapters?.length) {
        if (named.added.length) out.append(`gave ${named.added.length} plain player or force name${named.added.length === 1 ? "" : "s"} a string of war3map.wts (${named.added.join(", ")}), as the World Editor's save does; "MCP: Undo Last AI Edit" takes it back`);
        // war3map.w3i is one of the script's inputs.
        await w3.commands.execute("w3.script.settle").catch(() => {});
      }
    } catch (e) {
      out.append(`players' and forces' plain names kept as they are: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Strings nothing refers to leave war3map.wts, in the project too, as the World Editor drops them on every save.
    // Not doing so never stops the build: the strings just stay.
    try {
      const pruned = await dropUnusedStrings(w3);
      const table = pruned.table ?? "war3map.wts";
      if (pruned.kept) out.append(`unused strings kept in ${table}: ${pruned.kept}`);
      const tell = (at: string, t: string, p: { dropped: number[]; restored: number[] }) => {
        if (p.restored.length) out.append(`${at}restored ${p.restored.length} string${p.restored.length === 1 ? "" : "s"} an earlier pack had dropped and the map refers to again (${p.restored.join(", ")})`);
        if (p.dropped.length) out.append(`${at}dropped ${p.dropped.length} unused string${p.dropped.length === 1 ? "" : "s"} from ${t} (${p.dropped.join(", ")}); "MCP: Undo Last AI Edit" puts them back`);
      };
      tell("", table, pruned);
      for (const c of pruned.chapters ?? []) tell(`${c.folder}: `, "war3map.wts", c);
      // The table is one of the script's inputs.
      if (pruned.dropped.length || pruned.restored.length) await w3.commands.execute("w3.script.settle").catch(() => {});
    } catch (e) {
      out.append(`unused strings kept: ${e instanceof Error ? e.message : String(e)}`);
    }
    // A generated map script (out of git, in build/derived/) is made now when it doesn't follow its sources (a vJASS
    // one isn't made on saves), and a build never takes one that still doesn't, as `w3proj pack` refuses it.
    await w3.commands.execute("w3.script.forPack").catch(() => {});
    const scriptState = await w3.backend.invoke<ScriptState>("script_state", { root: mapRoot("pack") }).catch(() => null);
    const stale = staleScriptReason(scriptState);
    if (stale) throw new Error(`Not packed: ${stale}. Regenerate Map Script… makes it (see the Map Script output for why it wasn't made).`);
    return true;
  };

  /** `askDeletes`: ask before removing files the map doesn't have (not when the user agreed to replace them already,
   *  as for restoring a checkpoint). `dir`: the project the map belongs to, which must still be the open one; the
   *  tabs, the file list and the script are those of the open project, so none of that is touched once another
   *  project is open (a switch while the backend unpacks, or while a question waits). Unsaved changes are asked about
   *  before anything is written (with `askDeletes`), and ones made after that stay in their tabs. */
  const sync = async (map: string, askDeletes = true, dir = mapRoot("sync into"), overwriteMdlHeaders = false) => {
    const ask = async (work: ReplaceWork) => {
      const q = unsavedQuestion(work, map, map === editBuildOf(dir));
      askingFor.set(map, (askingFor.get(map) ?? 0) + 1);
      const choice = await w3.window.showWarning(q.message, ...q.actions).finally(() => askingFor.set(map, (askingFor.get(map) ?? 1) - 1));
      if (choice !== q.actions[0]) { out.append(`not synced from ${map}: unsaved changes are kept (${[...work.unsaved, ...work.saved].join(", ")}). ${q.later}`); return false; }
      if (w3.workspace.project()?.root === dir) return true;
      out.append(`not synced from ${map}: ${dir} is no longer the open project`);
      return false;
    };
    const replace = w3.editors.replaceFiles((p) => syncReplaces(p, dir), askDeletes ? ask : null);
    try { await syncUnder(replace, map, askDeletes, dir, overwriteMdlHeaders); } finally { replace.end(); }
  };
  const syncUnder = async (replace: FilesReplace, map: string, askDeletes: boolean, dir: string, overwriteMdlHeaders: boolean) => {
    const elsewhere = () => w3.workspace.project()?.root !== dir;
    /** Checked after every wait: true (and said) once another project is open. */
    const moved = (what = `the sync from ${map} finished`) => {
      if (!elsewhere()) return false;
      out.append(`${what} for ${dir}, which is no longer the open project: its tabs, files and script are left alone`);
      return true;
    };
    if (moved(`not synced from ${map}`)) return;
    const r = await unpack(map, dir, "Syncing from map", askDeletes, elsewhere, overwriteMdlHeaders, replace);
    if (!r) return;
    logReport(`synced from ${map}`, r);
    if (moved()) return;
    const rewritten = r.written + r.deleted > 0;
    const edited = rewritten ? await replace.close() : [];
    if (edited.length) {
      const it = edited.length === 1 ? "it stays" : "they stay";
      void w3.window.showWarning(`Edited while the sync ran: ${edited.join(", ")}. With ${edited.length === 1 ? "its" : "their"} unsaved changes ${it} open; saving writes over what the sync brought, closing without saving keeps that.`);
    }
    if (moved()) return;
    await w3.workspace.refresh();
    // The tabs come back with the files as synced (those of files the map doesn't have stay away); not into another
    // project opened meanwhile, whose own tabs come back as it opens.
    if (moved()) return;
    if (rewritten) await w3.editors.restore().catch((e) => out.append(`could not open the tabs again: ${e}`));
    // A script the map brought that Studio would write the same is Studio's: saves go on regenerating it. (The
    // extension can be off.)
    if (moved()) return;
    await w3.commands.execute("w3.script.adopt").catch(() => {});
    if (moved()) return;
    const kept = r.kept_classic?.length
      ? ` Kept the project's Classic version of ${r.kept_classic.length === 1 ? r.kept_classic[0] : `${r.kept_classic.length} files (see Output)`}: the map had its HD file's bytes in its place (the World Editor in HD mode saves so).`
      : "";
    w3.window.showInfo((r.written + r.deleted ? `Project synced: ${r.written} files updated, ${r.deleted} removed.` : "Project already up to date.") + kept);
    // Files with a "\" in their name the sync left alone: offered to be moved where they belong (it checks the
    // open project itself).
    if (r.strays?.length) await offerStrayMoves(w3, dir, out);
  };

  const installDir = () => w3.settings.get<string>("game.installDir") ?? "C:\\Program Files (x86)\\Warcraft III";

  /** A program of the game: as set, else the one in game.installDir. Read through `get`, which takes these from the
   *  user's settings only: a project (shared through git or a zip) must never choose a program to run. */
  const program = (key: string, file: string) =>
    gameProgram(w3.settings.get<string>(key), installDir(), file);

  /** The game would just stay in its main menu, with nothing to say why. */
  const needStartLocation = async () => {
    const units = await w3.workspace.readText("map/war3mapUnits.doo.json").catch(() => null);
    if (units !== null && !units.includes('"sloc"')) {
      throw new Error("This map has no start location, so the game can't start it. Place one, or save in the terrain view, which adds one for each of the map's players.");
    }
  };

  /** Packs into the game's own Maps folder (in Documents; under Proton, the prefix's), in a "w3proj" folder there,
   *  so the map can be started from the game's Custom Game when Test Map can't start it directly. */
  const packToGame = async (recorded?: unknown) => {
    const p = w3.workspace.project();
    if (!p) throw new Error("Open or import a project first.");
    await needStartLocation();
    const maps = await w3.backend.invoke<string>("game_maps_folder", { install: installDir() });
    const name = p.default_output.split(/[\\/]/).pop() || `${baseName(p.root)}.w3x`;
    // From Test Map with Record Unit Paths or Trace Triggers on: the test copy, recorder and all.
    const target = joinPath(maps, "w3proj", name);
    const r = recorded === true ? await packTestCopy(target) : await pack(target, true);
    if (!r) return;
    const c = await w3.window.showInfo(`Packed into the game's maps: ${r.output}. In Warcraft III, start it from Custom Game (folder "w3proj").`, "Reveal");
    if (c === "Reveal") await w3.backend.invoke("reveal_in_explorer", { path: r.output });
  };

  /** Test Map with Record Unit Paths on (setting testMap.recordUnits): what a pack does to the project first, then the
   *  map's script as the pack takes it with the recorder added (lib/script/recorder.ts), packed into the test copy
   *  (build/test/) only. The backend refuses when the script changed since it was read, and never puts a replaced
   *  script into the release output. */
  const packTestCopy = async (output?: string): Promise<PackReport | null> => {
    const dir = mapRoot("test");
    if (!(await prepare(true))) return null;
    const p = w3.workspace.project();
    if (!p || p.root !== dir) throw new Error("The project changed while the test copy was made; nothing was packed.");
    const script = await w3.backend.invoke<{ name: string; text: string; token: string } | null>("project_script", { root: dir });
    if (!script) throw new Error("This map has no war3map.j or war3map.lua to add the test recorder to. Turn off Test Map: Record Unit Paths and Trace Triggers to test it without.");
    if (w3.workspace.project()?.root !== dir) throw new Error("The project changed while the test copy was made; nothing was packed.");
    const key = recordingKey(p.default_output), run = recordingRun(Date.now());
    const intervalMs = recordIntervalMs(w3.settings.get<number>(TEST_MAP_SETTINGS.recordInterval, 2));
    const units = w3.settings.get<boolean>(TEST_MAP_SETTINGS.recordUnits) === true;
    const trace = w3.settings.get<boolean>(TEST_MAP_SETTINGS.traceTriggers) === true;
    const text = withRecorder(script.name, script.text, { key, run, intervalMs, units: units || !trace, trace });
    const r = await pack(output ?? testCopyPath(dir, p.default_output), false, true, { name: script.name, token: script.token, text });
    if (r) out.append(`packed the test copy with the ${[units || !trace ? "unit recorder" : "", trace ? "trigger trace" : ""].filter(Boolean).join(" and ")} (every ${intervalMs / 1000} s) → ${r.output}; the game writes CustomMapData\\${RECORDING_FOLDER}\\${chunkName(key, run, 0)} and on (Replay: Open Recorded Test… shows them)`);
    return r;
  };

  /** The map Open in World Editor packs for the project at `root`. */
  const editBuildOf = (root: string) => joinPath(root, "build", `${baseName(root)}.edit.w3x`);
  const editBuild = () => editBuildOf(requireProject(w3).root);

  /** A map, campaign or map folder into a new project folder (the backend tells a folder by itself). */
  const importMap = async (map: string) => {
    const parent = await w3.window.pickFolder({ title: "Choose where to create the project folder" });
    if (!parent) return;
    const name = await w3.window.inputBox({ prompt: "Project folder name", value: baseName(map).replace(/[^\w\- .()]/g, "_") });
    if (!name) return;
    const dir = joinPath(parent, name);
    if (await w3.backend.invoke<boolean>("fs_exists", { path: joinPath(dir, "w3proj.toml") })) {
      const c = await w3.window.showWarning(`${dir} already is a project. Overwrite its map files with ${baseName(map)}?`
        + ` Files under map/ that ${baseName(map)} doesn't have are removed.`, "Overwrite", "Cancel");
      if (c !== "Overwrite") return;
    }
    // The new project replaces the open one: unsaved changes are settled first.
    if (!(await w3.editors.closeAllAsking())) return;
    const r = await unpack(map, dir, "Importing map", false, () => false, true);
    if (!r) return;
    logReport(`imported ${map} → ${dir}`, r);
    // Opening another project looks for its stray files anyway; the open one is looked at again here.
    const wasOpen = w3.workspace.project()?.root === dir;
    await w3.workspace.open(dir);
    if (wasOpen && r.strays?.length) void offerStrayMoves(w3, dir, out);
    const unnamed = r.unnamed.length ? ` ${r.unnamed.length} unnamed files were saved to unnamed/ but won't be packed.` : "";
    w3.window.showInfo(`Imported ${r.files.length} files into ${dir}.${unnamed}`);
  };

  ctx.subscriptions.push(
    w3.commands.register("w3.project.open", async (path?: string) => {
      path ??= (await w3.window.pickFolder({ title: "Open project folder" })) ?? undefined;
      if (!path) return;
      // A folder with no w3proj.toml: asked first (it becomes a files project, or is imported as the map it holds).
      const asked = await prepareFolder({
        exists: (p) => w3.backend.invoke<boolean>("fs_exists", { path: p }),
        ask: (m, ...b) => w3.window.showWarning(m, ...b),
        createFiles: async (dir) => { await w3.backend.invoke("project_create_files", { dir }); out.append(`made ${dir} a files project (w3proj.toml)`); },
        importMap: (dir) => w3.commands.execute("w3.project.importMapFolder", dir),
      }, path);
      if (asked !== "open") return;
      if (!(await w3.editors.closeAllAsking())) return;
      await w3.workspace.open(path);
      out.append(`opened ${path}`);
    }),

    // The File menu's Open Recent, as VS Code's: the projects opened lately, newest first, but the one that is open.
    w3.commands.register("w3.project.openRecent", async () => {
      const recent = () => w3.settings.get<string[]>("recentProjects", []);
      const current = w3.workspace.project()?.root;
      const others = recent().filter((p) => p !== current);
      if (!others.length) { w3.window.showInfo("No other projects were opened lately."); return; }
      const pick = await w3.window.quickPick<string>([
        ...others.map((p) => ({ label: p.split(/[\\/]/).filter(Boolean).pop() ?? p, description: p, value: p })),
        { label: "Clear Recently Opened", description: "empties this list (the folders stay)", value: "" },
      ], { placeholder: "Open a recent project" });
      if (!pick) return;
      if (!pick.value) { await w3.settings.set("recentProjects", current ? [current] : []); return; }
      try {
        await w3.commands.execute("w3.project.open", pick.value);
      } catch (e) {
        // Moved or deleted since: the entry can go.
        const choice = await w3.window.showError(`${pick.value} couldn't be opened: ${(e as Error).message ?? e}`, "Remove from Recent");
        if (choice === "Remove from Recent") await w3.settings.set("recentProjects", recent().filter((p) => p !== pick.value));
      }
    }),

    // `file`: the map or campaign to import (else asked for); a map folder works too.
    w3.commands.register("w3.project.importMap", async (file?: string) => {
      const map = typeof file === "string" && file ? file : await w3.window.pickFile({ title: "Choose a map to import", filters: MAP_FILTERS });
      if (map) await importMap(map);
    }),

    // `folder`: a map saved as a folder (the World Editor's "Warcraft III Scenario Folder"), else asked for.
    w3.commands.register("w3.project.importMapFolder", async (folder?: string) => {
      const map = typeof folder === "string" && folder ? folder : await w3.window.pickFolder({ title: "Choose a map folder (loose war3map.* files) to import" });
      if (map) await importMap(map);
    }),
  );

  ctx.subscriptions.push(
    w3.mcp.registerTool("pack_map", (args) => packMap({
      root: () => mapRoot("pack"),
      unsaved: () => w3.editors.unsavedPaths(),
      prepare: () => prepare(false),
      runChecked: async () => (await w3.services.get<ProblemsService>(PROBLEMS_SERVICE)).runChecked(),
      pack: () => pack(null, false, true),
    }, args)),
    // `file`: the map to sync from (else asked for). `opts.replace`: the user agreed already that the project's map
    // files are replaced (restoring a checkpoint), so files the map doesn't have are removed without asking.
    w3.commands.register("w3.project.syncFromMap", async (file?: string, opts?: { replace?: boolean }) => {
      const dir = mapRoot("sync into");
      const map = typeof file === "string" && file ? file : await w3.window.pickFile({ title: "Sync project from map", filters: MAP_FILTERS });
      if (map) await sync(map, opts?.replace !== true, dir, opts?.replace === true);
    }),

    // What a pack does to the project before it packs, without packing (we-compare packs through the backend after it).
    w3.commands.register("w3.project.preparePack", async () => { await prepare(false); }),

    w3.commands.register("w3.project.pack", async () => {
      const r = await pack(null, true);
      if (!r) return;
      const c = await w3.window.showInfo(`Packed ${r.files} files → ${r.output}`, "Reveal");
      if (c === "Reveal") await w3.backend.invoke("reveal_in_explorer", { path: r.output });
    }),

    w3.commands.register("w3.project.release", release),

    w3.commands.register("w3.project.packAs", async () => {
      const p = w3.workspace.project();
      if (!p) throw new Error("Open or import a project first.");
      const target = await w3.window.pickSaveFile({ title: "Pack map as", defaultPath: p.default_output, filters: MAP_FILTERS });
      if (!target) return;
      const r = await pack(target, true);
      if (!r) return;
      w3.window.showInfo(`Packed ${r.files} files → ${r.output}`);
    }),

    w3.commands.register("w3.project.openInWorldEditor", async () => {
      mapRoot("open in the World Editor");
      const exe = program("worldEditor.path", "World Editor.exe");
      const map = editBuild();
      if (!openOn.get(map)) await pack(map);
      await w3.backend.invoke("world_editor_open", { exe, map, root: mapRoot("open in the World Editor") });
      out.append(`World Editor opened ${map}; saving there syncs back into the project`);
      editorsOpen++;
      openOn.set(map, (openOn.get(map) ?? 0) + 1);
      weItem.text = "● World Editor";
      w3.window.showInfo("Opened in the World Editor. Save there (Ctrl+S) and the project is updated.");
    }),

    // Starts the game with a map file that isn't the project's build (the AI Editor's Test AI), as Test Map starts it.
    w3.commands.register("w3.project.launchMap", async (map: unknown) => {
      if (typeof map !== "string" || !map) throw new Error("w3.project.launchMap takes a map's path.");
      const args = testMapArgs(testMapOptions(w3.settings));
      await w3.backend.invoke("game_test_map", { exe: program("game.path", "Warcraft III.exe"), map, args });
      out.append(`launched game with ${map} (${args.join(" ")})`);
    }),
    w3.commands.register("w3.project.testMap", async () => {
      await needStartLocation();
      // The options are read before packing, so a wrong one stops before anything is written.
      const args = testMapArgs(testMapOptions(w3.settings));
      const record = w3.settings.get<boolean>(TEST_MAP_SETTINGS.recordUnits) === true || w3.settings.get<boolean>(TEST_MAP_SETTINGS.traceTriggers) === true;
      const r = record ? await packTestCopy() : await pack(null, true);
      if (!r) return;
      await w3.backend.invoke("game_test_map", { exe: program("game.path", "Warcraft III.exe"), map: r.output, args });
      out.append(`launched game with ${r.output} (${args.join(" ")})`);
      // Under Proton the game's own login can stay invisible, and then the game never gets past its first screen.
      if (!onWindows()) {
        const c = await w3.window.showInfo("Warcraft III is starting. If it stays on its first screen (its login can stay hidden under Proton), pack the map into the game's Maps folder and start it from Custom Game.", "Pack into Game's Maps");
        if (c === "Pack into Game's Maps") await packToGame(record);
      }
    }),

    w3.commands.register("w3.project.packToGame", packToGame),

    // Test Map: Record Unit Paths (On/Off): the setting testMap.recordUnits flipped. Answers whether it is on now.
    w3.commands.register("w3.project.toggleRecordUnits", async () => {
      const on = w3.settings.get<boolean>(TEST_MAP_SETTINGS.recordUnits) !== true;
      await w3.settings.set(TEST_MAP_SETTINGS.recordUnits, on, "user");
      void w3.window.showInfo(on
        ? `Test Map records unit paths: it packs a test copy (build/test/) with a recorder in its script; after the game, Replay: Open Recorded Test… shows them. Pack and Release stay without it.`
        : "Test Map no longer records unit paths: it packs the release output as before.");
      return on;
    }),

    // Test Map: Trace Triggers (On/Off): the setting testMap.traceTriggers flipped; can be on with Record Unit Paths.
    w3.commands.register("w3.project.toggleTraceTriggers", async () => {
      const on = w3.settings.get<boolean>(TEST_MAP_SETTINGS.traceTriggers) !== true;
      await w3.settings.set(TEST_MAP_SETTINGS.traceTriggers, on, "user");
      void w3.window.showInfo(on
        ? `Test Map traces triggers: it packs a test copy (build/test/) whose script records which trigger fired when; after the game, Replay: Open Recorded Test… lists them on a timeline. Pack and Release stay without it.`
        : "Test Map no longer traces triggers.");
      return on;
    }),

    w3.commands.register("w3.project.reveal", async () => {
      await w3.backend.invoke("reveal_in_explorer", { path: root() });
    }),

    w3.commands.register("w3.project.showManifest", async () => {
      root();
      await w3.editors.open("w3proj.toml");
    }),

    w3.commands.register("w3.project.close", async () => {
      if (!(await w3.editors.closeAllAsking())) return;
      w3.workspace.close();
      await w3.editors.open("w3:welcome");
    }),
  );

  // Saves made in the World Editor flow back into the project.
  w3.backend
    .listen<{ map: string; root: string }>("w3://map-saved", async ({ map, root: r }) => {
      const p = w3.workspace.project();
      if (!p || p.root !== r) return;
      out.append(`World Editor saved ${map}`);
      // A yes to the question still open about an earlier save syncs the map as it is then, this save in it.
      if (askingFor.get(map)) return;
      const mode = w3.settings.get<string>("project.syncOnWorldEditorSave", "ask");
      if (mode === "never") return;
      if (mode === "ask") {
        const c = await w3.window.showInfo("The World Editor saved the map. Sync changes into the project?", "Sync", "Always", "Not now");
        if (c === "Always") await w3.settings.set("project.syncOnWorldEditorSave", "always");
        if (c !== "Sync" && c !== "Always") return;
      }
      // Into the project the World Editor saved for, which the question may have outlasted.
      await sync(map, true, r).catch((e) => w3.window.showError(`Sync failed: ${e}`));
    })
    .then((d) => ctx.subscriptions.push(d));
  w3.backend
    .listen<{ map: string }>("w3://world-editor-exited", ({ map }) => {
      out.append(`World Editor closed (${map})`);
      editorsOpen = Math.max(0, editorsOpen - 1);
      const n = (openOn.get(map) ?? 0) - 1;
      if (n > 0) openOn.set(map, n); else openOn.delete(map);
      if (!editorsOpen) weItem.text = "";
    })
    .then((d) => ctx.subscriptions.push(d));

  // Reopen the last project (the workbench restores its tabs; the welcome page goes).
  const last = w3.settings.get<string[]>("recentProjects", [])[0];
  if (last) {
    w3.workspace.open(last).then(
      async () => {
        await w3.editors.close("w3:welcome");
        out.append(`reopened ${last}`);
      },
      () => out.append(`could not reopen ${last}`),
    );
  }
  updateStatus();
}
