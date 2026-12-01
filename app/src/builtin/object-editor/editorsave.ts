// The Object Editor's files on disk: what it saved last (a save splits against it), another program's change taken in
// as a merge, the hot-exit backup and its restore, and the save itself (main and Skin file, then the strings).

import type { W3Api } from "../../extensions/api";
import { readMapDocStrict } from "../../lib/formats/mapdoc";
import { readWts, writeWts, WtsCutError } from "../../lib/formats/wts";
import { loadKind } from "../../lib/objects/metadata";
import { joinPath } from "../../lib/paths";
import { mergeChanged, sameObjects, type ObjectConflict } from "./merge";
import type { EditFile } from "./objectedit";
import { objectKey, type Obj } from "./objectlist";
import { isSkinField, skinChanged, skinWritable, splitSkin, withLists } from "./skin";
import { mergeSkin } from "./w3o";
import { attempt, fileIsMissing, findPackedMap, isNotFoundError, mapFolderStop, recreatedMessage, runSave } from "./wtssession";
import { FORMAT, type EditorState, type ObjectFile } from "./editorstate";

/** The packed map to point at when war3map.wts had to be recreated (build output, else the newest
 *  checkpoint); null when there is none, or finding it takes more than a moment. */
async function packedMapPath(w3: W3Api): Promise<string | null> {
  const project = w3.workspace.project();
  if (!project) return null;
  const find = async () => {
    const output = project.default_output;
    // Not known whether the build output is there: no map is pointed at rather than perhaps the wrong one.
    const exists = await w3.backend.invoke<boolean>("fs_exists", { path: output }).catch(() => null);
    if (exists === null) return null;
    const newest = exists ? null : await w3.commands.execute<string | null>("w3.checkpoints.newest").catch(() => null);
    return findPackedMap(output, exists, newest);
  };
  return Promise.race([find(), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
}

/** What the saving asks of the rest of the editor. */
export interface SavingDeps {
  /** The two files as they were read (after the last save here): a save splits against them. */
  savedMain: EditFile | null;
  savedSkin: EditFile | null;
  /** The Skin file's path, and whether the project keeps it raw (not as JSON). */
  skinPath: string;
  rawSkin: boolean;
  /** Whether the file wasn't there when the editor opened, and whether it is now. */
  isNew: boolean;
  exists(): boolean;
  /** Standard objects only shown (not in the file), by base. */
  untouched: Map<string, Obj>;
  /** The file's text without its objects, as the ledger keeps it. */
  fileHead(): string;
  /** What would be written. */
  serialize(): string;
  /** Selects the objects of `keys` again after the file's objects were replaced. */
  reselect(keys: ReadonlySet<string>, anchor: string | null): void;
  isDirty(): boolean;
  /** Tells other modules of the edit. */
  told(): void;
}

export function createSaving(st: EditorState, d: SavingDeps) {
  const { w3, doc, file, ledger, wts, hasWts, wtsPath: WTS, wtsName, conflicts } = st;
  const { skinPath, rawSkin, isNew } = d;
  let { savedMain, savedSkin } = d;

  /** Takes a change of the two files by another program into the edits here. False, nothing changed, when they
   *  (or the strings) can't be taken in: the workbench then asks, as for any editor. */
  const takeOutside = async (): Promise<boolean> => {
    if (doc.readOnly || !savedMain) return false;
    let main: EditFile, skin: EditFile | null;
    try {
      main = JSON.parse(await doc.readText()) as EditFile;
      if (main.format !== FORMAT) return false;
      withLists(main);
      const read = skinPath === doc.path ? null : await readMapDocStrict<EditFile>(w3, skinPath);
      skin = read && withLists(read);
    } catch { return false; }
    if (st.closed) return false;
    const shown = (m: EditFile, sk: EditFile | null) => mergeSkin(m, sk, { addSkinOnly: true });
    const base = shown(savedMain, savedSkin), theirs = shown(main, skin);
    const changed = theirs.version !== file.version || !sameObjects(base, theirs);
    if (changed && hasWts) {
      const text = await readWts(w3.workspace, WTS).catch(() => null);
      if (st.closed || text === null || !wts.rebase(text)) return false;
    }
    // What a save splits against is what is on disk now, also when only its writing changed.
    [savedMain, savedSkin] = [main, skin];
    if (!changed) return true;
    const merged = mergeChanged(base, file as unknown as EditFile, theirs);
    const keys = new Set([...st.selection].map(objectKey)), anchor = st.selected ? objectKey(st.selected) : null;
    Object.assign(file, merged.file);
    for (const key of [...d.untouched.keys()]) if (file.original.some((o) => o.base === key)) d.untouched.delete(key);
    ledger.markSaved(ledger.pointOf(d.fileHead(), theirs.custom as Obj[], theirs.original as Obj[]));
    // Flags from an earlier change stay while their object does.
    for (const key of [...conflicts.keys()]) if (![...file.custom, ...file.original].some((o) => objectKey(o) === key)) conflicts.delete(key);
    for (const c of merged.conflicts) conflicts.set(c.key, c);
    d.reselect(keys, anchor);
    // The steps before would take the outside change back with them.
    ledger.reset();
    doc.setDirty(d.isDirty());
    st.renderDetail();
    d.told();
    const ids = (list: ObjectConflict[]) => list.map((c) => c.key.slice(2)).join(", ");
    const both = merged.conflicts.filter((c) => !c.removedHere), gone = merged.conflicts.filter((c) => c.removedHere);
    void w3.window.showInfo(`${doc.path.slice(4).replace(/\.json$/, "")} changed outside: read in${d.isDirty() ? ", your unsaved edits kept" : ""}. Undo starts again from here.${
      both.length ? ` Changed on both sides, marked in the list: ${ids(both)}.` : ""}${gone.length ? ` Changed outside but removed here, so still removed: ${ids(gone)}.` : ""}`);
    return true;
  };
  /** One at a time: the workbench's check for outside changes and a save can both ask. */
  let merging: Promise<unknown> = Promise.resolve();
  const mergeOutside = (): Promise<boolean> => {
    const next = merging.then(takeOutside, takeOutside);
    merging = next.catch(() => {});
    return next;
  };
  const restoreBackup = async (data: string) => {
    const kept = JSON.parse(data) as { file: ObjectFile; main: EditFile | null; skin: EditFile | null; strings: [number, string, string][] };
    if (kept.file?.format !== FORMAT || !Array.isArray(kept.file.custom) || !Array.isArray(kept.file.original) || !Array.isArray(kept.strings)) throw new Error("the kept changes aren't this editor's");
    const keys = new Set([...st.selection].map(objectKey)), anchor = st.selected ? objectKey(st.selected) : null;
    // A file the editor made itself had nothing on disk to compare with.
    if (kept.main) {
      [savedMain, savedSkin] = [kept.main, kept.skin];
      const base = mergeSkin(kept.main, kept.skin, { addSkinOnly: true }) as unknown as ObjectFile;
      ledger.markSaved(ledger.pointOf(JSON.stringify({ ...base, custom: undefined, original: undefined }), base.custom, base.original));
    }
    Object.assign(file, kept.file);
    for (const key of [...d.untouched.keys()]) if (file.original.some((o) => o.base === key)) d.untouched.delete(key);
    // A string that also changed on disk since: the kept text is put back, and said.
    const clash: number[] = [];
    for (const [n, was, mine] of kept.strings) {
      const now = wts.table.get(n);
      if (now === undefined) continue;
      if (now !== was && now !== mine) clash.push(n);
      wts.set(n, mine);
    }
    d.reselect(keys, anchor);
    st.markDirty();
    st.renderDetail();
    if (clash.length) void w3.window.showWarning(`${clash.length === 1 ? `String ${clash[0]}` : `Strings ${clash.join(", ")}`} of ${wtsName} changed on disk since the unsaved changes were kept: the kept text is back; saving writes it over theirs.`);
    // Now what changed on disk since the snapshot comes in.
    if (kept.main && !(await mergeOutside())) throw new Error("what changed on disk since can't be merged with the kept changes");
  };

  // The unsaved objects and strings, with the files' state they came from: restored, what changed on disk since
  // is merged as any outside change is.
  const backup = () => (doc.readOnly ? null : JSON.stringify({ file: JSON.parse(d.serialize()), main: savedMain, skin: savedSkin, strings: hasWts ? wts.changes() : [] }));

  const save = async () => {
    // What another program changed since is taken in first, so the save doesn't write over it.
    await mergeOutside();
    // Nothing is written into a vanished map folder: it would leave a lone file there.
    const root = w3.workspace.project()?.root;
    if (root) {
      const stop = await mapFolderStop(() => w3.backend.invoke<boolean>("fs_exists", { path: joinPath(root, "map") }), { isNew, hasWts });
      if (stop) {
        w3.window.showError(stop);
        return;
      }
    }
    // A text with a `}` would be cut by the game: nothing is saved, before the object file is written.
    const cuts = hasWts ? wts.table.cuts() : [];
    if (cuts.length) throw new WtsCutError(cuts);
    // A string another editor saved meanwhile that this one changed too: the user decides before anything is written.
    let tookTheirs = false;
    if (hasWts) {
      const onDisk = await readWts(w3.workspace, WTS).catch(() => null);
      const clash = onDisk === null ? [] : wts.collisions(onDisk);
      if (onDisk !== null && clash.length) {
        const which = clash.length === 1 ? `String ${clash[0]}` : `Strings ${clash.join(", ")}`;
        const answer = await w3.window.showWarning(`${which} of ${wtsName} ${clash.length === 1 ? "was" : "were"} saved by another editor since this one read ${clash.length === 1 ? "it" : "them"}. Saving writes over ${clash.length === 1 ? "that text" : "those texts"} with what this editor has.`, "Overwrite", "Keep theirs");
        if (answer === "Keep theirs") { wts.takeTheirs(onDisk, clash); tookTheirs = true; }
        else if (answer !== "Overwrite") return; // dismissed: nothing is saved, the tab stays unsaved
      }
    }
    // The backend encodes the JSON to binary (validating it) and returns
    // it in canonical formatting, so diffs stay minimal.
    let result: { shown: boolean; recreated: boolean } | undefined;
    /** What the save splits off into the Skin file: its text when that changed, and the files split. */
    let split: { main: EditFile; skin: EditFile | null; skinText: string | null } | null = null;
    const fieldsKnown = st.kd ?? await loadKind(w3, st.kind).catch(() => null);
    // What this save writes, taken with its text: an edit made while it runs stays unsaved.
    let written = ledger.point();
    await runSave({
      serialize: () => { written = ledger.point(); return d.serialize(); },
      // Both files are encoded (and so checked) before either is written.
      canonicalize: async (text) => {
        const parts = splitSkin(JSON.parse(text) as EditFile, savedMain, savedSkin, {
          toSkin: (field) => (fieldsKnown ? isSkinField(fieldsKnown.fieldById.get(field)) : undefined),
          // A file of another name has no Skin file: nothing goes to one.
          skinWritable: skinPath !== doc.path && skinWritable(file.version, rawSkin ? "raw" : savedSkin ? "json" : "none"),
        });
        let skinText: string | null = null;
        if (skinChanged(savedSkin, parts.skin)) {
          if (rawSkin) throw new Error(`${skinPath.slice(4).replace(/\.json$/, "")} is kept raw in this project and holds fields of what was changed, so it can't be saved here.`);
          skinText = await w3.backend.invoke<string>("objects_canonicalize", { name: skinPath, text: JSON.stringify(parts.skin) });
        }
        split = { ...parts, skinText };
        return w3.backend.invoke<string>("objects_canonicalize", { name: doc.path, text: JSON.stringify(parts.main) });
      },
      write: async (text) => {
        const s = split!;
        // The Skin file first: a field moving into it is never missing from both files on disk.
        if (s.skinText !== null) {
          // Written by its project path: into another project opened meanwhile it must not go.
          if (w3.workspace.project()?.root !== root) throw new Error("Another project was opened meanwhile; nothing was saved.");
          const created = !w3.workspace.files().some((f) => f.path.toLowerCase() === skinPath.toLowerCase());
          await w3.workspace.writeText(skinPath, s.skinText);
          savedSkin = s.skin;
          if (created) await w3.workspace.refresh();
        }
        await doc.writeText(text);
        savedMain = s.main;
      },
      afterWrite: async () => {
        if (isNew && !d.exists()) await w3.workspace.refresh();
        // Edited strings go to war3map.wts (war3campaign.wts), merged onto the file as it is now (other editors
        // may have saved strings meanwhile; only changed blocks are rewritten).
        if (!hasWts) return;
        const outcome = await attempt(async () => {
          // Only a file that is really gone is recreated; any other failed read stops the save.
          const isMissing = async (error: unknown) => {
            if (!isNotFoundError(error)) return false;
            const refreshed = await w3.workspace.refresh().then(() => true, () => false);
            const paths = w3.workspace.files().map((f) => f.path.toLowerCase());
            return fileIsMissing({
              error,
              refreshed,
              listed: paths.includes(WTS.toLowerCase()),
              otherMapFiles: paths.some((p) => p.startsWith("map/") && p !== WTS.toLowerCase() && p !== doc.path.toLowerCase()),
            });
          };
          return wts.save(() => readWts(w3.workspace, WTS), (t) => writeWts(w3.workspace, WTS, t), isMissing);
        });
        if (!outcome.ok) {
          // The object file is written; saving again rewrites it unchanged and retries the strings.
          await w3.workspace.refresh().catch(() => {});
          w3.window.showError(`${wtsName}: strings not saved (${outcome.error instanceof Error ? outcome.error.message : outcome.error})`);
        } else {
          result = outcome.value;
        }
      },
      setSaved: () => { ledger.markSaved(written); doc.setDirty(d.isDirty()); },
      followUps: async () => {
        if (result?.recreated) {
          await w3.workspace.refresh().catch(() => {});
          void packedMapPath(w3).then((packed) => w3.window.showWarning(recreatedMessage(packed)));
        }
        // A text changed by the save (another editor's was kept) shows at once.
        const renderNeeded = !!result?.shown || tookTheirs;
        if (renderNeeded) {
          try { st.renderDetail(); } catch (e) { w3.window.showError(`Saved, but the detail view failed to redraw (${e})`); }
        }
        w3.views.refresh("w3.objects.kinds");
      },
    });
  };

  return { mergeOutside, restoreBackup, backup, save };
}
