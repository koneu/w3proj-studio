import type { ExtensionContext, W3Api, MenuItem } from "../../extensions/api";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { ObjectLedger, type Touched } from "./objectledger";
import { startOpenReads } from "./openreads";
import { GAME_CONSTANT_FILES, MAP_CONSTANTS, readGameplayLimits, type GameplayLimits } from "../../lib/objects/constlimits";
import { OBJECTS_SERVICE, type LiveObjectData } from "../../extensions/services";
import { Listeners } from "../../lib/listeners";
import { h } from "../../workbench/dom";
import { restoreScroll } from "../../lib/scrollrestore";
import { loadKind, nextFreeId, type FieldMeta, type KindData } from "../../lib/objects/metadata";
import { pickBaseObject } from "./picker";
import { campaignObjects, iconLoader, imageLoader, objectsService, stripColors } from "./service";
import { findCampaign, readCampaignMisc } from "../../lib/objects/campaign";
import { joinPath } from "../../lib/paths";
import { soundPlayer } from "./filepicker";
import { textCodec } from "../../lib/formats/codepage";
import { prunedRecordOf, prunedTextsOf } from "../../lib/formats/prunedstrings";
import { readWts, StringTable, writeWts, WtsCutError } from "../../lib/formats/wts";
import { mergeChanged, sameObjects, type ObjectConflict } from "./merge";
import { WtsSession, fileIsMissing, findPackedMap, mapFolderStop, isNotFoundError, recreatedMessage, attempt, runSave, type WtsSnapshot } from "./wtssession";
import { loadEditorTypes, type EditorType } from "./fields";
import { KINDS, trigstrText } from "./shared";
import { projectWithFiles, readMapDocStrict } from "../../lib/formats/mapdoc";
import { exportAllObjectData, exportObjects, importObjectData } from "./w3ofiles";
import { convertVersion, describeConversion, mergeSkin } from "./w3o";
import { answerHolds, signature, summary, summaryTypes, writeInto, mergeObjects, copyOf, pastedObject, rawOnlySkin, type EditFile, type EditObject } from "./objectedit";
import { referencedBy, type Copied } from "../../lib/objects/copydeps";
import { applyPlan, prepareCopy, settle, settleEditors, viewMap } from "./copyalong";
import { editorSuffix, labelWithSuffix, type MapObject } from "./objectinfo";
import { hasMods, keptStandard, modLists, objectKey, type Obj } from "./objectlist";
import { findMod, OPT_INTS } from "./fieldtable";
import { isCampaignFiles, registerObjectTools } from "./tools";
import { campaignCounterpart, inheritedValue, removeEmptyOverrides, virtualOverride } from "./campaignoverride";
import { isSkinField, listedPath, skinChanged, skinPathOf, skinWatches, skinWritable, splitSkin, withLists } from "./skin";
import { FORMAT, type EditorState, type ObjectFile } from "./editorstate";
import { createObjectList } from "./listrender";
import { createDetail } from "./detail";
import { setValue } from "./fieldrows";

/** Copied objects by kind, for the session: they paste into any open map. `along` is what they refer to
 *  in the map they were copied from (its custom abilities and the like), found while the user goes on. */
const clipboard: Record<string, { count: number; ready: Promise<{ objects: Obj[]; along: Copied[] }> }> = {};
/** What the terrain view was told about types, per project and set of types: the answer to the question
 *  and the ids it left in the map. A later paste of the same asks nothing while those are still there. */
const answered = new Map<string, { renames: Map<string, string>; targets: Map<string, string> }>();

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

/** An object data file without objects, in the version of the map's other object data (else
 *  Reforged's). */
async function emptyFile(w3: W3Api): Promise<ObjectFile> {
  const sibling = w3.workspace.files().find((f) => /^map\/war3(map|campaign)\.w3[utabdhq]\.json$/i.test(f.path));
  const version = sibling ? JSON.parse(await w3.workspace.readText(sibling.path)).version ?? 3 : 3;
  return { format: FORMAT, version, original: [], custom: [] };
}
/** Whether the open project is a campaign (it has war3campaign.w3f, as the Campaign Editor decides). */
const isCampaignProject = (w3: W3Api) => isCampaignFiles(w3.workspace.files());
/** The object data file of a kind the Object Editor edits in the open project: a campaign's own (war3campaign.<kind>,
 *  which every chapter map uses, as the World Editor's Campaign Editor edits it), else the map's (war3map.<kind>). */
const objectDocPath = (w3: W3Api, ext: string) => `map/${isCampaignProject(w3) ? "war3campaign" : "war3map"}.${ext}.json`;
/** The string table of an object data file: a campaign's own texts are in war3campaign.wts. */
const wtsOf = (docPath: string) => (/(^|\/)war3campaign\.w3[utabdhq]\.json$/i.test(docPath.replace(/\\/g, "/")) ? "map/war3campaign.wts" : "map/war3map.wts");
const KIND_ICONS: Record<string, string> = { w3u: "♞", w3t: "✦", w3a: "✧", w3h: "◌", w3b: "▲", w3d: "♣", w3q: "⇧" };

/** The object lists' keys (Delete, Ctrl+A, Ctrl+C, Ctrl+V): commands bound under this context (extension.json). */
export const LIST_CONTEXT = "objectList";
export const LIST_COMMANDS = { remove: "w3.objects.list.remove", selectAll: "w3.objects.list.selectAll", copy: "w3.objects.list.copy", paste: "w3.objects.list.paste" } as const;
/** The list a key last went to: what the commands above act on. */
let listKeyTarget: Record<string, () => unknown> | null = null;

/** Whether Shift is down (updated on every key and mouse press). */
let shiftHeld = false;

export function activate(w3: W3Api, ctx: ExtensionContext) {
  // The MCP tools over object data (tools.ts): the campaign's own in a campaign project, the map's in a chapter.
  registerObjectTools(w3, ctx, { loadKind: (kind) => loadKind(w3, kind), emptyFile: async () => (await emptyFile(w3)) as EditFile });
  const icons = iconLoader(w3);
  // Shift held while a new object's base is confirmed: ask for its id.
  const trackShift = (e: KeyboardEvent | MouseEvent) => { shiftHeld = e.shiftKey; };
  for (const t of ["keydown", "keyup", "mousedown"] as const) window.addEventListener(t, trackShift, true);
  ctx.subscriptions.push({ dispose: () => { for (const t of ["keydown", "keyup", "mousedown"] as const) window.removeEventListener(t, trackShift, true); } });
  const images = imageLoader(w3);
  /** Open editors by document path: their kind and object data as they hold it now (ObjectsService.liveObjects). */
  const liveData = new Map<string, { kind: string; data(): LiveObjectData }>();
  /** ObjectsService.onDidEdit's listeners. */
  const edits = new Listeners<string>();
  const objects = objectsService(w3, {
    liveObjects: () => new Map([...liveData.values()].map((l) => [l.kind, l.data()])),
    onDidEdit: (listener) => edits.add(listener),
    async typesFor(ids: readonly string[], root?: string) {
      const view = await viewMap(w3, undefined, root);
      const seeds = [...new Set(ids)].flatMap((id) => view.customs.get(id) ?? []);
      return [...seeds, ...referencedBy(seeds, view.customs, view.holdsIds)];
    },
    async bringTypes(types: readonly Copied[], label: string) {
      if (!types.length) return new Map<string, string>();
      const root = w3.workspace.project()?.root ?? "";
      const key = `${root}\n${JSON.stringify(types)}`;
      const before = answered.get(key);
      // Unsaved object data isn't what the check would read: no shortcut then, the paste settles it.
      const unsavedData = w3.editors.unsavedPaths().some((p) => /^map\/war3map(Skin)?\.w3[utbdahq]\.json$/i.test(p));
      if (before && !unsavedData) {
        // Asked about this already: the answer holds while what it left in the map is there as it was (an undo takes it away, an edit changes it).
        const view = await viewMap(w3);
        if (answerHolds(before.targets, (id) => view.customs.get(id)?.object)) return new Map(before.renames);
        answered.delete(key);
      } else if (before) answered.delete(key);
      if (!(await settleEditors(w3))) return null;
      const settled = await settle(w3, { chosen: [], along: [...types] }, label, undefined, false);
      if (!settled) return null;
      const plan = settled.plan;
      const remember = async () => {
        const view = await viewMap(w3);
        if (answered.size >= 20) answered.delete(answered.keys().next().value as string);
        const targets = new Map<string, string>();
        for (const i of plan.items) if (i.to && i.fate !== "chosen") targets.set(i.to, signature(view.customs.get(i.to)?.object));
        answered.set(key, { renames: new Map(plan.renames), targets });
      };
      if (plan.writes.length) {
        const title = `Add ${plan.writes.length} object${plan.writes.length === 1 ? "" : "s"} for ${label}`;
        if (!(await applyPlan(w3, plan, title, async () => emptyFile(w3) as Promise<EditFile>))) return null;
        await remember();
        void w3.window.showInfo(summaryTypes(plan), "Undo").then((a) => { if (a === "Undo") void w3.commands.execute("w3.mcp.undo").catch((e) => w3.window.showError(String(e))); });
      }
      if (!plan.writes.length) await remember();
      return plan.renames;
    },
  });
  /** Open editors by document path: show an object (filter the list to it and select it). */
  const focusers = new Map<string, (id: string) => void>();
  // The list keys' commands act on the list a key last went to.
  for (const id of Object.values(LIST_COMMANDS)) {
    ctx.subscriptions.push(w3.commands.register(id, () => {
      if (!listKeyTarget) throw new Error("Select objects in an Object Editor list first.");
      return listKeyTarget[id]();
    }));
  }
  /** Object to show once an editor that is being opened has loaded. */
  let pendingFocus: { path: string; id: string } | null = null;
  /** Open editors by document path: rename and remove an object as the editor does (its undo step, its question). */
  const actors = new Map<string, { rename(id: string, name: string): void; remove(id: string): Promise<boolean>; resetAll(): Promise<boolean> }>();

  ctx.subscriptions.push(
    w3.services.provide(OBJECTS_SERVICE, objects),
    w3.views.register("w3.objects.kinds", {
      render(el) {
        if (!w3.workspace.project()) {
          el.append(h("div.view-empty", {}, "Open or import a project to edit its objects."));
          return;
        }
        const list = h("div.tree");
        el.append(list);
        const files = new Map(w3.workspace.files().map((f) => [f.path.toLowerCase(), f.path]));
        if (isCampaignProject(w3)) list.append(h("div.muted.obj-kinds-note", {}, "The campaign's object data: every chapter map has these objects."));
        for (const k of KINDS) {
          const wanted = objectDocPath(w3, k.ext);
          const path = files.get(wanted.toLowerCase());
          const counts = h("small.muted", {}, path ? "…" : "none yet");
          list.append(h("div.tree-row.obj-kind", { title: path ?? `Creates ${wanted}`, onclick: () => w3.commands.execute("w3.objectEditor.open", k.ext).catch((e) => w3.window.showError(String(e))) },
            h("span.tree-icon", {}, KIND_ICONS[k.ext]),
            h("span.tree-label", {}, k.label),
            counts));
          if (path) {
            // A file that is not valid JSON is "unreadable" too: the parse is inside the handler that says so.
            w3.workspace.readText(path).then((t) => {
              const j: ObjectFile = JSON.parse(t);
              counts.textContent = `${j.custom.length} custom · ${j.original.length} modified`;
            }).catch((e) => { counts.textContent = "unreadable"; counts.title = String(e instanceof Error ? e.message : e); });
          }
        }
      },
    }),
    w3.workspace.onDidChange(() => w3.views.refresh("w3.objects.kinds")),

    w3.commands.register("w3.objects.exportAll", () => exportAllObjectData(w3)),
    w3.commands.register("w3.objects.importAll", () => importObjectData(w3)),
    // `focusId` (optional) shows that object, e.g. when coming from the terrain view.
    w3.commands.register("w3.objectEditor.open", async (ext?: string, focusId?: string) => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      ext ??= (await w3.window.quickPick(KINDS.map((k) => ({ label: k.label, description: objectDocPath(w3, k.ext).slice(4, -5), value: k.ext })), { placeholder: "Which object data?" }))?.value;
      if (!ext) return;
      // A kind the map (or campaign) has no file for opens empty; the file is created on the first save. Which file
      // (the map's or the campaign's) is told from the whole list, not one still being read after an open.
      await projectWithFiles(w3);
      const path = objectDocPath(w3, ext);
      const open = w3.workspace.files().find((f) => f.path.toLowerCase() === path.toLowerCase())?.path ?? path;
      if (focusId) pendingFocus = { path: open, id: focusId };
      await w3.editors.open(open, "w3.objectEditor");
      // Already open: the editor didn't load again, so show the object now.
      if (focusId && focusers.has(open)) {
        pendingFocus = null;
        focusers.get(open)!(focusId);
      }
    }),

    // Rename or delete an object from elsewhere (the Object Manager): the editor opens at it and does it as it does by
    // hand, as an unsaved change with its undo step (delete asks first). True when it was done.
    w3.commands.register("w3.objectEditor.objectAction", async (ext: unknown, id: unknown, action: unknown, name?: unknown) => {
      if (typeof ext !== "string" || typeof id !== "string" || (action !== "rename" && action !== "delete")) throw new Error("w3.objectEditor.objectAction takes a kind, an id and \"rename\" or \"delete\".");
      if (action === "rename" && (typeof name !== "string" || !name.trim())) throw new Error("Renaming needs a name.");
      await w3.commands.execute("w3.objectEditor.open", ext, id);
      const path = [...actors.keys()].find((p) => p.toLowerCase() === objectDocPath(w3, ext).toLowerCase());
      const actor = path ? actors.get(path) : undefined;
      if (!actor) throw new Error(`The Object Editor for ${ext} didn't open.`);
      if (action === "delete") return actor.remove(id);
      actor.rename(id, (name as string).trim());
      return true;
    }),
    // A chapter map's campaign object, edited where the World Editor edits it: in the campaign. Opens the campaign project
    // (which asks about this map's unsaved changes) and its Object Editor at the object. True when it got there.
    w3.commands.register("w3.objectEditor.openInCampaign", async (ext: unknown, id: unknown) => {
      if (typeof ext !== "string" || !KINDS.some((k) => k.ext === ext) || typeof id !== "string") throw new Error("w3.objectEditor.openInCampaign takes a kind (w3u, …) and an object id.");
      const campaign = await findCampaign(w3);
      if (!campaign) throw new Error("This map isn't a chapter of a campaign project.");
      const same = (a: string | undefined) => (a ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === campaign.replace(/\/+$/, "").toLowerCase();
      await w3.commands.execute("w3.project.open", campaign);
      // Not opened (unsaved changes kept, or it failed): nothing more.
      if (!same(w3.workspace.project()?.root)) return false;
      await w3.commands.execute("w3.objectEditor.open", ext, id);
      return true;
    }),
    // Reset Standard Objects To Defaults (the World Editor's File menu): of the open Object Editor's kind, `ext` for another
    // (else asked when none is open). Asks first; one undo step in that editor, saved with it. True when done.
    w3.commands.register("w3.objectEditor.resetAllStandard", async (ext?: unknown) => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const active = w3.editors.activePath();
      let kindExt = typeof ext === "string" ? ext.toLowerCase() : active && actors.has(active) ? active.replace(/\.json$/i, "").split(".").pop()!.toLowerCase() : undefined;
      kindExt ??= (await w3.window.quickPick(KINDS.map((k) => ({ label: `Reset Standard ${k.label} to Defaults`, description: objectDocPath(w3, k.ext).slice(4, -5), value: k.ext })), { placeholder: "Which object data?" }))?.value;
      if (!kindExt) return false;
      if (!KINDS.some((k) => k.ext === kindExt)) throw new Error(`No object data kind ${kindExt}.`);
      await w3.commands.execute("w3.objectEditor.open", kindExt);
      const path = [...actors.keys()].find((p) => p.toLowerCase() === objectDocPath(w3, kindExt!).toLowerCase());
      if (!path) throw new Error(`The Object Editor for ${kindExt} didn't open.`);
      return actors.get(path)!.resetAll();
    }),
    w3.editors.registerProvider("w3.objectEditor", {
      async resolve(el, doc) {
        const exists = () => w3.workspace.files().some((f) => f.path.toLowerCase() === doc.path.toLowerCase());
        const isNew = !exists();
        const kind = doc.path.replace(/\.json$/, "").split(".").pop()!.toLowerCase();
        // The Skin file's fields (names, art, models) are shown and edited with the rest, its values winning, and a
        // save puts each field back where the World Editor keeps it (skin.ts). One that is there but can't be read
        // stops the editor: taken for empty, its fields would be missing here and its values could be overwritten.
        const paths = w3.workspace.files().map((f) => f.path);
        const skinPath = listedPath(paths, skinPathOf(doc.path));
        const rawSkin = rawOnlySkin(paths, kind, /war3campaign\./i.test(doc.path) ? "war3campaign" : "war3map");
        // The map's string table: TRIGSTR_n values show (and edit) their text in war3map.wts (a campaign's own object
        // data: war3campaign.wts).
        const WTS = wtsOf(doc.path), wtsName = WTS.slice(4);
        // A chapter map's campaign's objects of this kind: the chapter has them too, but they're edited in the campaign
        // (as the World Editor's Campaign Editor does), so they're listed here to look at only. One that can't be read
        // says so; its ids then aren't known to be free, and no new ids are given out.
        const openedRoot = w3.workspace.project()?.root;
        // The files this opens are all asked at once (openreads.ts).
        const reads = startOpenReads<ObjectFile, EditFile, NonNullable<Awaited<ReturnType<typeof campaignObjects>>>>({
          main: async () => (isNew ? await emptyFile(w3) : JSON.parse(await doc.readText())),
          skin: skinPath === doc.path ? null : () => readMapDocStrict<EditFile>(w3, skinPath),
          wts: () => readWts(w3.workspace, WTS),
          campaign: !/war3campaign\./i.test(doc.path) && doc.path.toLowerCase().startsWith("map/") ? () => campaignObjects(w3, kind, openedRoot) : null,
        });
        // Never rejects (an unreadable record shows the bare references).
        const prunedRead = prunedTextsOf(w3, WTS);
        const mainRead = await reads.main;
        if (mainRead.format !== FORMAT) throw new Error(`unsupported format ${mainRead.format}`);
        const skinRead = await reads.skin;
        /** The two files as they are on disk (after the last save here): a save splits against them. */
        let savedMain: EditFile | null = isNew ? null : withLists(structuredClone(mainRead) as unknown as EditFile);
        let savedSkin: EditFile | null = skinRead && withLists(skinRead);
        const file = mergeSkin(withLists(mainRead as unknown as EditFile), savedSkin, { addSkinOnly: true }) as unknown as ObjectFile;
        const kindInfo = KINDS.find((k) => k.ext === kind);
        const optInts = OPT_INTS.has(kind);

        const wtsText = await reads.wts;
        const wts = new WtsSession(wtsText ?? "");
        const hasWts = wtsText !== null;
        const trigRef = (v: unknown) => {
          const n = typeof v === "string" ? StringTable.ref(v) : null;
          return n !== null && wts.table.has(n) ? n : null;
        };
        // A string an earlier pack dropped (lib/formats/prunedstrings) that an undo refers to again: its recorded text
        // shows until the next pack puts it back in the table (read again whenever a pack records a drop).
        let pruned = await prunedRead;
        const resolveStr = (v: unknown) => {
          const own = trigstrText(wts.table, v);
          if (own !== null || typeof v !== "string") return own;
          const n = StringTable.ref(v);
          return n !== null && pruned.has(n) ? pruned.get(n)! : null;
        };
        // The map's text encoding as it is now (lib/formats/codepage.ts): texts in an old code page show readable, typed
        // ones are written in it.
        const codec = textCodec((k) => w3.settings.get(k));

        // Game knowledge; until it loads (or without a game install) the
        // editor shows only the modifications, with raw ids.
        let kd: KindData | null = null;
        /** UnitEditorData's value types (choices, lists, flags); plain text until loaded. */
        let editorTypes: Map<string, EditorType> | null = null;
        const baseName = (o: Obj) => kd?.names.get(o.base) ?? "";
        const nameOf = (o: Obj) => {
          for (const { mods } of modLists(o)) {
            const m = mods.find((m) => /nam$/.test(m.field) && m.type === "string");
            if (m) return codec.show(stripColors(resolveStr(m.value) ?? (kd ? kd.westring(String(m.value)) : String(m.value))));
          }
          // An override without a name of its own has the campaign's.
          const theirs = campaignOf(o);
          if (theirs) {
            const m = modLists(theirs).flatMap((l) => l.mods).find((m) => /nam$/.test(m.field) && m.type === "string");
            if (m) return codec.show(stripColors(campaignStr(m.value) ?? String(m.value)));
          }
          return stripColors(baseName(o));
        };
        /** The list's label: the name with the Editor Suffix (own value, else the game's). */
        const labelOf = (o: Obj, name: string, resolve: (v: string) => string | null) =>
          kd ? labelWithSuffix(name, editorSuffix(o as unknown as MapObject, kd, (v) => resolve(v) ?? kd!.westring(v))) : name;
        const { campaign, error: campaignError } = await reads.campaign;
        const campaignStrings = new StringTable(campaign?.wts ?? "");
        const campaignStr = (v: unknown) => { const n = typeof v === "string" ? StringTable.ref(v) : null; return n !== null && campaignStrings.has(n) ? campaignStrings.get(n)! : null; };
        /** The campaign's objects the list shows: its custom ones the map doesn't have itself (the map's own wins), and
         *  the game objects it changes. */
        const campaignListed = (): Obj[] => {
          if (!campaign) return [];
          const own = new Set(file.custom.map((o) => o.id));
          const ownBases = new Set(file.original.map((o) => o.base));
          return [...(campaign.custom as Obj[]).filter((o) => o.id && !own.has(o.id)), ...(campaign.original as Obj[]).filter((o) => !ownBases.has(o.base))];
        };
        const campaignName = (o: Obj) => {
          for (const { mods } of modLists(o)) {
            const m = mods.find((m) => /nam$/.test(m.field) && m.type === "string");
            if (m) return codec.show(stripColors(campaignStr(m.value) ?? String(m.value)));
          }
          return stripColors(baseName(o));
        };
        /** The campaign's object a chapter object overrides (the same id; for a game object, the same base). */
        const campaignOf = (o: Obj): Obj | undefined => (campaign ? campaignCounterpart(campaign as never, o as never) as Obj | undefined : undefined);
        /** As the World Editor: a campaign object edited in a chapter is saved in the chapter's own object data as an
         *  override (same id and base) holding only the fields changed; the campaign's file stays as it is. Until its
         *  first change the override is only shown (virtualCustom, or `untouched` for a game object): looking at a
         *  campaign object changes nothing. */
        const virtualCustom = new Map<string, Obj>();
        const overrideOf = (co: Obj): Obj => {
          if (!co.id) return file.original.find((x) => x.base === co.base) ?? standardOf(co.base);
          const mine = file.custom.find((c) => c.id === co.id);
          if (mine) return mine;
          let o = virtualCustom.get(co.id);
          if (!o) virtualCustom.set(co.id, (o = virtualOverride(file.version, co) as Obj));
          return o;
        };
        /** What the campaign's own object says of a field, as text: its strings read out of the campaign's table. */
        const campaignResolve = (v: string) => campaignStr(v);
        /** A field's value in an object without a modification of its own: the campaign's, else the game's. */
        const inheritedOf = (o: Obj, f: FieldMeta, level: number): number | string | undefined =>
          inheritedValue(campaignOf(o) as never, f.id, level, campaignResolve, kd!.defaultValue(o.base, f, level));
        /** The object data as it is here now, for other modules (ObjectsService.liveObjects). */
        const liveNow = (): LiveObjectData => ({
          custom: file.custom, original: file.original,
          names: new Map(file.custom.flatMap((o): [string, string][] => { const n = o.id ? nameOf(o) : ""; return n ? [[o.id!, n]] : []; })),
        });

        /** Standard objects the map doesn't change, as the list shows them, by id. They aren't part of the file: the
         *  first change to one puts it there (adoptStandard), so looking at one changes nothing. */
        const untouched = new Map<string, Obj>();
        const standardOf = (base: string): Obj => {
          let o = untouched.get(base);
          if (!o) untouched.set(base, (o = file.version >= 3 ? { base, mods: [] } : { base, end: base, mods: [] }));
          return o;
        };
        const isUntouched = (o: Obj) => untouched.get(o.base) === o || (!!o.id && virtualCustom.get(o.id) === o);

        /** The object the tab had selected when it was last open (its viewState), if the file still has it. */
        const remembered = ((): Obj | undefined => {
          const v = doc.viewState as { custom?: unknown; original?: unknown } | null | undefined;
          if (typeof v?.custom === "string") return file.custom.find((c) => c.id === v.custom);
          if (typeof v?.original === "string") return file.original.find((c) => c.base === v.original) ?? standardOf(v.original);
          return undefined;
        })();
        /** The anchor (single selection, Shift+click range start). */
        let selected: Obj | null = remembered ?? file.custom[0] ?? file.original[0] ?? null;
        /** All selected objects; Ctrl+click toggles, Shift+click selects a range. */
        let selection = new Set<Obj>(selected ? [selected] : []);
        const select = (o: Obj | null) => {
          selected = o;
          selection = new Set(o ? [o] : []);
        };
        /** Objects in list order (for Shift ranges and ordered multi views). */
        let visible: Obj[] = [];
        let filter = "";
        let fieldFilter = "";
        let modifiedOnly = false;
        let outsideOnly = false;
        /** The list's order: as in the file, or by name. */
        let sortByName = false;
        /** Folded multi-selection blocks ("same" / "different"); kept across re-renders. */
        const foldedBlocks = new Set<string>();
        // What would be written: standard objects without modifications are
        // left out, so adding one and removing it again is not a change.
        const serialize = () => JSON.stringify({ ...file, original: file.original.filter(hasMods) });
        // Undo/redo: every change ends in markDirty, which records the objects it touched as one step (the ledger holds
        // those objects' text before and after, never the whole file). Undo keeps the objects themselves and puts their
        // content back; the selection is mapped back by id. 199 undo steps are kept. Unsaved is judged by isDirty (the
        // objects' texts against the saved ones), not by the history.
        const fileHead = () => JSON.stringify({ ...file, custom: undefined, original: undefined });
        const ledger = new ObjectLedger<Obj>(file, {
          hasMods: (o) => hasMods(o), head: fileHead, limit: 199,
          extra: { take: () => (hasWts ? JSON.stringify(wts.snapshot()) : ""), put: (s) => { if (hasWts) wts.restore(JSON.parse(s) as WtsSnapshot); } },
        });
        /** Other modules hear of each edit, undo and redo here (ObjectsService.onDidEdit). */
        const told = () => { if (liveData.get(doc.path)?.data === liveNow) edits.fire(kind); };
        const record = (touched?: Touched<Obj>) => { if (ledger.commit(touched)) told(); };
        /** Whether anything differs from the last save: the objects' texts, or strings waiting for the wts file. */
        const isDirty = () => ledger.differs() || (hasWts && wts.dirty);
        /** Moves standard objects that were just changed into the file. */
        const adoptStandard = () => {
          for (const [base, o] of untouched) {
            if (!hasMods(o)) continue;
            untouched.delete(base);
            if (!file.original.some((x) => x.base === base)) file.original.push(o);
          }
          for (const [id, o] of virtualCustom) {
            if (!hasMods(o)) continue;
            virtualCustom.delete(id);
            if (!file.custom.some((x) => x.id === id)) file.custom.push(o);
          }
        };
        /** An override of a campaign object that has no field left goes (it stays selected, as it was before the first edit). */
        const dropEmptyOverrides = () => {
          for (const o of removeEmptyOverrides(file as never, campaign as never) as Obj[]) {
            if (o.id) virtualCustom.set(o.id, o);
            else untouched.set(o.base, o);
          }
        };
        /** `touched`: the objects changed in place (their text is compared with the one before); adding, removing and
         *  replacing objects need no mention. Without it every object is looked at, which costs the whole file. */
        const markDirty = (touched?: Touched<Obj>) => { dropEmptyOverrides(); adoptStandard(); record(touched); doc.setDirty(isDirty()); };
        /** The file's own entry of a standard object replaces the one only shown (a paste or an import brought it). */
        const dropStale = () => {
          for (const o of [...selection]) {
            if (!isUntouched(o)) continue;
            const mine = o.id ? file.custom.find((x) => x.id === o.id) : file.original.find((x) => x.base === o.base);
            if (!mine) continue;
            if (o.id) virtualCustom.delete(o.id);
            else untouched.delete(o.base);
            selection.delete(o);
            selection.add(mine);
            if (selected === o) selected = mine;
          }
        };
        /** Takes one undo or redo step (the ledger puts the objects and strings back), then shows it. */
        const restoring = (go: () => boolean) => {
          const keys = new Set([...selection].map(objectKey)), anchor = selected ? objectKey(selected) : null;
          if (!go()) return;
          reselect(keys, anchor);
          doc.setDirty(isDirty());
          renderDetail();
          told();
        };
        /** Selects the objects of `keys` again after the file's objects were replaced. */
        const reselect = (keys: ReadonlySet<string>, anchor: string | null) => {
          const all = [...file.custom, ...file.original];
          // A standard object whose change is undone is a standard one again.
          for (const key of keys) {
            const base = key.startsWith("o:") ? key.slice(2) : null;
            if (base && !file.original.some((o) => o.base === base)) all.push(standardOf(base));
            // An override whose first change is undone is only shown again.
            const id = key.startsWith("c:") ? key.slice(2) : null;
            const co = id ? (campaign?.custom as Obj[] | undefined)?.find((c) => c.id === id) : undefined;
            if (co && !file.custom.some((o) => o.id === id)) all.push(overrideOf(co));
          }
          selection = new Set(all.filter((o) => keys.has(objectKey(o))));
          selected = all.find((o) => objectKey(o) === anchor) ?? [...selection][0] ?? all[0] ?? null;
          if (selected) selection.add(selected);
        };
        const step = (dir: -1 | 1) => restoring(() => (dir < 0 ? ledger.undo() : ledger.redo()));

        /** Set when this editor is closed: a paste that was asking something doesn't go on into it. */
        let closed = false;

        /** Objects changed both here and outside, by objectKey: flagged until the user takes theirs or keeps theirs
         *  own (merge.ts). */
        const conflicts = new Map<string, ObjectConflict>();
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
          if (closed) return false;
          const shown = (m: EditFile, sk: EditFile | null) => mergeSkin(m, sk, { addSkinOnly: true });
          const base = shown(savedMain, savedSkin), theirs = shown(main, skin);
          const changed = theirs.version !== file.version || !sameObjects(base, theirs);
          if (changed && hasWts) {
            const text = await readWts(w3.workspace, WTS).catch(() => null);
            if (closed || text === null || !wts.rebase(text)) return false;
          }
          // What a save splits against is what is on disk now, also when only its writing changed.
          [savedMain, savedSkin] = [main, skin];
          if (!changed) return true;
          const merged = mergeChanged(base, file as unknown as EditFile, theirs);
          const keys = new Set([...selection].map(objectKey)), anchor = selected ? objectKey(selected) : null;
          Object.assign(file, merged.file);
          for (const key of [...untouched.keys()]) if (file.original.some((o) => o.base === key)) untouched.delete(key);
          ledger.markSaved(ledger.pointOf(fileHead(), theirs.custom as Obj[], theirs.original as Obj[]));
          // Flags from an earlier change stay while their object does.
          for (const key of [...conflicts.keys()]) if (![...file.custom, ...file.original].some((o) => objectKey(o) === key)) conflicts.delete(key);
          for (const c of merged.conflicts) conflicts.set(c.key, c);
          reselect(keys, anchor);
          // The steps before would take the outside change back with them.
          ledger.reset();
          doc.setDirty(isDirty());
          renderDetail();
          told();
          const ids = (list: ObjectConflict[]) => list.map((c) => c.key.slice(2)).join(", ");
          const both = merged.conflicts.filter((c) => !c.removedHere), gone = merged.conflicts.filter((c) => c.removedHere);
          void w3.window.showInfo(`${doc.path.slice(4).replace(/\.json$/, "")} changed outside: read in${isDirty() ? ", your unsaved edits kept" : ""}. Undo starts again from here.${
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
          const keys = new Set([...selection].map(objectKey)), anchor = selected ? objectKey(selected) : null;
          // A file the editor made itself had nothing on disk to compare with.
          if (kept.main) {
            [savedMain, savedSkin] = [kept.main, kept.skin];
            const base = mergeSkin(kept.main, kept.skin, { addSkinOnly: true }) as unknown as ObjectFile;
            ledger.markSaved(ledger.pointOf(JSON.stringify({ ...base, custom: undefined, original: undefined }), base.custom, base.original));
          }
          Object.assign(file, kept.file);
          for (const key of [...untouched.keys()]) if (file.original.some((o) => o.base === key)) untouched.delete(key);
          // A string that also changed on disk since: the kept text is put back, and said.
          const clash: number[] = [];
          for (const [n, was, mine] of kept.strings) {
            const now = wts.table.get(n);
            if (now === undefined) continue;
            if (now !== was && now !== mine) clash.push(n);
            wts.set(n, mine);
          }
          reselect(keys, anchor);
          markDirty();
          renderDetail();
          if (clash.length) void w3.window.showWarning(`${clash.length === 1 ? `String ${clash[0]}` : `Strings ${clash.join(", ")}`} of ${wtsName} changed on disk since the unsaved changes were kept: the kept text is back; saving writes it over theirs.`);
          // Now what changed on disk since the snapshot comes in.
          if (kept.main && !(await mergeOutside())) throw new Error("what changed on disk since can't be merged with the kept changes");
        };

        /** The Gameplay Constants that limit fields (map first, else the game's); empty until read, and while the
         *  map's file can't be read (it may set any of them). */
        let gameplayLimits: GameplayLimits = {};
        let limitsRead = 0;
        const loadLimits = async () => {
          const seq = ++limitsRead;
          const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === MAP_CONSTANTS.toLowerCase());
          // A file that is there but can't be read isn't "no overrides": the game's defaults could be wrong for it.
          const map = listed ? await w3.workspace.readText(MAP_CONSTANTS).then((t) => ({ text: t }), () => null) : { text: null };
          const game = await Promise.all(GAME_CONSTANT_FILES.map((p) => w3.game.readText(p).catch(() => "")));
          // A chapter map's campaign's constants sit under the map's; one that can't be found out or read is "unknown", like the map's.
          const campaignText = await findCampaign(w3).then((c) => (c ? readCampaignMisc(w3, c) : null)).then((t) => ({ text: t }), () => null);
          if (closed || seq !== limitsRead) return;
          const next = map && campaignText ? readGameplayLimits(map.text, game, campaignText.text) : {};
          if (JSON.stringify(next) === JSON.stringify(gameplayLimits)) return;
          gameplayLimits = next;
          renderDetail();
        };
        const listEl = h("div.obj-list");
        // Created once and re-attached on every render, so typing keeps focus
        // and caret (a fresh input per render lost both after each key).
        const fieldSearch = h("input.obj-field-search", { placeholder: "Filter fields…" });
        fieldSearch.addEventListener("input", () => { fieldFilter = fieldSearch.value; renderDetail(); });
        const detailEl = h("div.obj-detail", { tabindex: -1 });
        const status = h("div.obj-status");
        const search = h("input.obj-search", { placeholder: "Filter by id or name…", oninput: () => { filter = search.value.toLowerCase(); renderList(); } });
        /** ▶ beside a sound field, to hear what it's set to without opening anything. */
        const sounds = soundPlayer(w3);
        /** What the parts of the editor share (editorstate.ts): the variables that change are the ones above. */
        const st: EditorState = {
          w3, el, doc, objects, icons, images, sounds, kind, kindInfo, optInts, file, ledger, wts, hasWts, wtsPath: WTS, wtsName, codec, campaign, campaignError, conflicts, foldedBlocks,
          get kd() { return kd; }, set kd(v) { kd = v; },
          get editorTypes() { return editorTypes; }, set editorTypes(v) { editorTypes = v; },
          get selected() { return selected; }, set selected(v) { selected = v; },
          get selection() { return selection; }, set selection(v) { selection = v; },
          get visible() { return visible; }, set visible(v) { visible = v; },
          get filter() { return filter; }, set filter(v) { filter = v; },
          get fieldFilter() { return fieldFilter; }, set fieldFilter(v) { fieldFilter = v; },
          get modifiedOnly() { return modifiedOnly; }, set modifiedOnly(v) { modifiedOnly = v; },
          get outsideOnly() { return outsideOnly; }, set outsideOnly(v) { outsideOnly = v; },
          get sortByName() { return sortByName; }, set sortByName(v) { sortByName = v; },
          get gameplayLimits() { return gameplayLimits; }, set gameplayLimits(v) { gameplayLimits = v; },
          get closed() { return closed; },
          listEl, detailEl, fieldSearch, search, status,
          trigRef, resolveStr, baseName, nameOf, labelOf, campaignOf, campaignName, campaignStr, campaignListed, inheritedOf, standardOf, overrideOf, isUntouched, select, markDirty,
          renderDetail: () => renderDetail(), renderList: () => renderList(), removeSelection: () => removeSelection(), failed: (e) => failed(e),
        };

        /** The list (listrender.ts). */
        const list = createObjectList(st, { itemMenu: (o, e) => itemMenu(o, e), cleanUpStandard: (which) => cleanUpStandard(which) });
        const renderList = () => list.renderList();

        /** Right click: on an object outside the selection, that object alone. */
        const itemMenu = (o: Obj, e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (!selection.has(o)) { select(o); renderDetail(); }
          const many = selection.size > 1;
          w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, [
            ...listMenu(),
            { label: many ? `Copy ${selection.size} objects` : "Copy", shortcut: "Ctrl+C", run: copySelection },
            { label: many ? `Export ${selection.size} objects…` : "Export Object…", run: () => void exportSelection().catch(failed) },
            "-",
            { label: many ? `Remove ${selection.size} objects` : o.id ? "Delete" : "Remove changes", shortcut: "Del", disabled: [...selection].every(isUntouched), run: () => void removeSelection() },
          ]);
        };
        /** What the list offers anywhere: new objects. */
        const listMenu = (): MenuItem[] => {
          const held = clipboard[kind]?.count ?? 0;
          return [
            { label: "New…", run: () => void newObject() },
            { label: held > 1 ? `Paste ${held} objects` : "Paste", shortcut: "Ctrl+V", disabled: !held, run: () => void paste() },
            "-",
            { label: `Reset Standard ${kindInfo?.label ?? "Objects"} to Defaults…`, disabled: !file.original.length || doc.readOnly, run: () => void resetAllStandard().catch(failed) },
          ];
        };
        listEl.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, listMenu());
        });
        const copySelection = () => {
          const objects = [...selection].map((o) => copyOf(o as EditObject, resolveStr) as Obj);
          // The copy is made from the editor as it is now, and finished while the user goes on.
          const live = { ext: kind, file: { version: file.version, custom: structuredClone(file.custom), original: structuredClone(file.original) }, text: resolveStr, skinMerged: true };
          const ready = prepareCopy(w3, kind, objects, live, w3.workspace.project()?.root) as Promise<{ objects: Obj[]; along: Copied[] }>;
          ready.catch((e) => void w3.window.showError(`Copying: ${(e as Error).message ?? e} Pasting this copy will not work.`));
          clipboard[kind] = { count: objects.length, ready };
        };
        /** New custom objects from what was copied, each with the next free id. What they refer to in
         *  the map they come from (custom abilities, buffs, units they train, …) comes along: see copyalong.ts. */
        const paste = async () => {
          const held = clipboard[kind];
          if (!held?.count) return;
          const root = w3.workspace.project()?.root;
          const here = () => !closed && w3.workspace.project()?.root === root;
          let ready: Awaited<typeof held.ready>;
          try { ready = await held.ready; } catch { return; }
          const { along, objects: copies } = ready;
          const taken = takenIds();
          let made: Obj[] = [];
          if (along.length) {
            const chosen = copies.map((object) => ({ ext: kind, object }));
            const label = chosen.length === 1 ? nameOf(copies[0]) || copies[0].base : `${chosen.length} objects`;
            try {
              // The plan reads every kind's saved data: other editors' unsaved changes are saved first.
              if (!(await settleEditors(w3, doc.path)) || !here()) return;
              const settled = await settle(w3, { chosen, along }, label, { ext: kind, file, text: resolveStr, skinMerged: true }, true, here);
              if (!settled) return;
              const plan = settled.plan;
              if (plan.writes.some((x) => x.ext !== kind || x.overwrites)) {
                // Other kinds too, or an overwrite (which changes the Skin file): the files change together, as one edit with one undo.
                const done = await applyPlan(w3, plan, `Paste ${label} with what it refers to`, async () => emptyFile(w3) as Promise<EditFile>, here);
                if (done) void w3.window.showInfo(summary(plan), "Undo").then((a) => { if (a === "Undo") void w3.commands.execute("w3.mcp.undo").catch((e) => w3.window.showError(String(e))); });
                return;
              }
              if (!here()) return;
              made = writeInto(file as EditFile, kind, plan).slice(0, chosen.length) as Obj[];
              if (plan.items.some((i) => i.fate !== "chosen")) void w3.window.showInfo(summary(plan));
            } catch (e) { void w3.window.showError(String((e as Error).message ?? e)); return; }
          } else {
            try {
              for (const c of copies) {
                const id = await freeIdFor(c.base, taken);
                taken.add(id);
                made.push(pastedObject(c as EditObject, id, file.version) as Obj);
              }
            } catch (e) { void w3.window.showError(String((e as Error).message ?? e)); return; }
            if (!here()) return;
            file.custom.push(...made);
          }
          selected = made[made.length - 1];
          selection = new Set(made);
          filter = "";
          search.value = "";
          markDirty(); renderDetail();
        };

        /** Removes every selected object after one confirmation. */
        const removeSelection = async () => {
          const objs = [...selection].filter((o) => !isUntouched(o));
          if (!objs.length) return;
          const what = objs.length === 1 ? (objs[0].id || objs[0].base) : `${objs.length} objects`;
          if (!(await w3.window.askDelete(`Remove ${what} and all their modifications?`, "Remove"))) return;
          // What the question named, whatever is selected by now.
          const going = new Set(objs);
          file.custom = file.custom.filter((o) => !going.has(o));
          file.original = file.original.filter((o) => !going.has(o));
          selection = new Set([...selection].filter((o) => !going.has(o)));
          select((selected && !going.has(selected) ? selected : null) ?? file.custom[0] ?? file.original[0] ?? null);
          markDirty([]); renderDetail();
        };
        listEl.tabIndex = 0;
        // The list's keys are commands bound under this context (extension.json), so they can be rebound: Select All,
        // Copy, Paste and Remove act on the list that has the focus (the last one a key went to).
        const selectAllObjects = () => {
          // The map's own objects, not the game's hundreds; among standard ones only, those shown.
          const own = visible.filter((o) => !isUntouched(o));
          selection = new Set(selected && isUntouched(selected) ? visible.filter(isUntouched) : own);
          if (!selected || !selection.has(selected)) selected = [...selection][0] ?? null;
          renderDetail();
        };
        const listKeys: Record<string, () => unknown> = {
          [LIST_COMMANDS.remove]: () => removeSelection(),
          [LIST_COMMANDS.selectAll]: selectAllObjects,
          [LIST_COMMANDS.copy]: copySelection,
          [LIST_COMMANDS.paste]: () => paste(),
        };
        addKeyContext(listEl, LIST_CONTEXT);
        listEl.addEventListener("keydown", (e) => {
          const command = w3.keybindings.commandsFor(e).find((c) => c in listKeys);
          if (!command) return;
          e.preventDefault();
          listKeyTarget = listKeys;
          w3.commands.execute(command).catch((err) => void w3.window.showError(String((err as Error).message ?? err)));
        });

        /** Removes standard entries without modifications (those `which` accepts). */
        const cleanUpStandard = (which: (o: Obj) => boolean = () => true) => {
          const keep = keptStandard(file.original, which);
          if (keep.length === file.original.length) return;
          file.original = keep;
          for (const o of [...selection]) if (!file.custom.includes(o) && !keep.includes(o) && !isUntouched(o)) selection.delete(o);
          if (!selected || !selection.has(selected)) select([...selection][0] ?? file.custom[0] ?? keep[0] ?? null);
          markDirty([]); renderDetail();
        };
        /** The World Editor's Reset Standard Objects To Defaults: every change to the game's objects of this kind goes, after
         *  its question, as one undo step. Custom objects stay (they keep pointing at their bases). True when done. */
        const resetAllStandard = async () => {
          if (doc.readOnly) throw new Error("This object data can't be changed here.");
          const changed = file.original.filter(hasMods).length;
          const plural = kindInfo?.label.toLowerCase() ?? "objects";
          if (!file.original.length) { void w3.window.showInfo(`No standard ${plural} are changed in this map.`); return false; }
          const ask = `Are you sure you want to reset all standard ${plural} to the default settings? ${changed} changed in this map lose their changes; Ctrl+Z takes it back.`;
          if (!(await w3.window.confirm(ask, "Reset", 60_000)) || closed) return false;
          const going = new Set(file.original);
          file.original = [];
          selection = new Set([...selection].filter((o) => !going.has(o)));
          select((selected && !going.has(selected) ? selected : null) ?? file.custom[0] ?? null);
          markDirty([]); renderDetail();
          return true;
        };

        /** The detail view (detail.ts). */
        const detail = createDetail(st, { dropStale });
        const renderDetail = () => detail.renderDetail();
        /** Asks for a game object; the selected object's base is offered first. */
        let waitingForData = false;
        const pickBase = async (placeholder: string): Promise<string | undefined> => {
          // Asked for right after opening, before the game data is there: the browser opens once it is (the load is
          // the one already running). Only game data that can't be read leaves a bare id to type.
          // A second click meanwhile opens no second browser.
          if (!kd && waitingForData) return undefined;
          let k = kd;
          if (!k) {
            waitingForData = true;
            try { k = await loadKind(w3, kind).catch(() => null); } finally { waitingForData = false; }
          }
          if (closed) return undefined;
          if (!k) return w3.window.inputBox({ prompt: "Base object id (e.g. hfoo)" });
          const pinned = selected && k.baseIds.includes(selected.base) ? selected.base : undefined;
          // Types still loading: the browser opens now and uses them once they're there.
          const types = editorTypes ?? loadEditorTypes(w3).catch(() => null);
          return pickBaseObject(el, k, { title: placeholder, pinned, iconOf: (id) => icons(k, kind, id), editorTypes: types });
        };

        /** Where an id is in use in the other object types ("a custom item of this map"), or null. */
        const usedElsewhere = async (id: string): Promise<string | null> => {
          const ofCampaign = (await campaignIds()).get(id);
          if (ofCampaign) return `a custom ${ofCampaign} of the campaign`;
          for (const k of KINDS) {
            if (k.ext === kind) continue;
            const text = await w3.workspace.readText(`map/war3map.${k.ext}.json`).catch(() => null);
            const other = text ? (JSON.parse(text) as ObjectFile) : null;
            if (other?.custom.some((o) => o.id === id)) return `a custom ${k.singular} of this map`;
            const okd = await loadKind(w3, k.ext).catch(() => null);
            if (okd?.baseIds.includes(id)) return `a game ${k.singular} (${stripColors(okd.names.get(id) ?? id)})`;
          }
          return null;
        };
        /** A chapter map's campaign's custom objects of every kind (id → its kind, singular), read once: a new object's
         *  id shouldn't be one of them, or it would replace the campaign's in this map. Rejects when they can't be read. */
        let campaignIdList: Promise<Map<string, string>> | null = null;
        const campaignIds = () => {
          campaignIdList ??= (async () => {
            const ids = new Map<string, string>();
            if (campaignError) throw new Error(`The campaign's object data can't be read (${campaignError}), so it isn't known which ids it uses.`);
            for (const k of KINDS) {
              const c = k.ext === kind ? campaign : await campaignObjects(w3, k.ext, openedRoot);
              for (const o of c?.custom ?? []) if (o.id && !ids.has(o.id)) ids.set(o.id, k.singular);
            }
            return ids;
          })();
          campaignIdList.catch(() => { campaignIdList = null; });
          return campaignIdList;
        };
        const takenIds = () => new Set<string>([...file.custom.map((o) => o.id ?? ""), ...file.original.map((o) => o.base), ...(kd?.baseIds ?? []),
          ...((campaign?.custom ?? []).map((o) => o.id ?? ""))]);
        /** The next free id, like the World Editor (also free among the other object types). */
        const freeIdFor = async (base: string, taken: Set<string>) => {
          let free = nextFreeId(kind, base, taken);
          for (let n = 0; n < 50 && (await usedElsewhere(free)); n++) { taken.add(free); free = nextFreeId(kind, base, taken); }
          return free;
        };
        // Fails, saying why, when the ids in use can't be told (a campaign whose object data can't be read).
        const newObject = () => newObjectAsked().catch((e) => failed(e));
        const newObjectAsked = async () => {
          const base = await pickBase(`New ${kindInfo?.singular ?? "object"} based on… (hold Shift to choose the id)`);
          if (!base || base.length !== 4) return;
          const askId = shiftHeld;
          const taken = takenIds();
          const free = await freeIdFor(base, taken);
          let id = free;
          if (askId) {
            const typed = await w3.window.inputBox({ prompt: `New ${kindInfo?.singular ?? "object"} id`, value: free });
            if (!typed) return;
            if (typed.length !== 4) return w3.window.showWarning("Object ids are exactly four characters.");
            if (taken.has(typed) && typed !== free) return w3.window.showWarning(`${typed} is already used.`);
            // Other object types: the map's custom objects and the game's (ids should be unique overall).
            const clash = await usedElsewhere(typed);
            if (clash && (await w3.window.showWarning(`${typed} is already ${clash}. Use it anyway?`, "Use it", "Cancel")) !== "Use it") return;
            id = typed;
          }
          const o: Obj = file.version >= 3 ? { base, id, mods: [] } : { base, id, end: id, mods: [] };
          file.custom.push(o);
          select(o);
          filter = "";
          search.value = "";
          markDirty([]); renderDetail();
        };

        /** Modifies a game object in place ("Modified standard"). */
        const editStandard = async () => {
          const base = await pickBase(`Standard ${kindInfo?.singular ?? "object"} to modify…`);
          if (!base || base.length !== 4) return;
          let o = file.original.find((x) => x.base === base);
          if (!o) {
            o = file.version >= 3 ? { base, mods: [] } : { base, end: base, mods: [] };
            file.original.push(o);
            markDirty([]);
          }
          select(o);
          filter = "";
          search.value = "";
          renderDetail();
        };

        el.append(
          h("div.object-editor", {},
            h("div.obj-sidebar", {},
              h("div.obj-toolbar", {},
                h("strong", {}, kindInfo?.label ?? kind),
                h("div.obj-toolbar-buttons", {},
                  h("button", { title: "Create a new custom object based on a game object", onclick: newObject }, "+ New"),
                  h("button", { title: "Change a game object itself — affects every instance in the map", onclick: editStandard }, "Edit standard…"))),
              h("div.obj-toolbar-buttons", {},
                h("button", { title: `Save this map's ${kindInfo?.label ?? kind} as a .${kind} file, which the World Editor can import too`, onclick: () => void exportFile().catch(failed) }, "Export…"),
                h("button", { title: `Take in a .${kind} file, from the World Editor or another map. Same ids are replaced`, onclick: () => void importFile().catch(failed) }, "Import…"),
                h("label", { title: "Sort the list by name" }, h("input", { type: "checkbox", onchange: (e: Event) => { sortByName = (e.target as HTMLInputElement).checked; renderList(); } }), " By name")),
              status,
              search,
              listEl,
            ),
            detailEl,
          ),
        );
        ledger.markSaved(ledger.point());
        // Undo and Redo's keys (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z) anywhere in the editor. In a text field only when nothing
        // was typed since its value was set (else the field undoes its own typing).
        addKeyContext(el, UNDO_CONTEXT);
        el.addEventListener("keydown", (e) => {
          const which = undoStepOf(w3.keybindings.commandsFor(e));
          if (!which) return;
          const t = e.target as HTMLElement;
          const typing = (t instanceof HTMLInputElement && t.type !== "checkbox" && t.value !== t.defaultValue)
            || (t instanceof HTMLTextAreaElement && t.value !== t.defaultValue);
          if (typing) return;
          e.preventDefault();
          step(which === "undo" ? -1 : 1);
        });
        const exportFile = async () => {
          const path = await w3.window.pickSaveFile({ title: `Export ${kindInfo?.label ?? kind}`, defaultPath: `${kindInfo?.label ?? kind}.${kind}`, filters: [{ name: `${kindInfo?.label ?? kind} (.${kind})`, extensions: [kind] }] });
          if (!path) return;
          // Its own texts: references to this map's string table mean nothing in another.
          // The fields the map keeps in its Skin file (names, models, art) belong in the exported file: the editor
          // holds them with the rest, the Skin file's own objects too.
          const own = { ...file, custom: file.custom.map((o) => copyOf(o as EditObject, resolveStr)), original: file.original.filter(hasMods).map((o) => copyOf(o as EditObject, resolveStr)) };
          await w3.backend.invoke("objects_export", { name: `war3map.${kind}`, text: JSON.stringify(own), path });
          void w3.window.showInfo(`Exported ${own.custom.length} custom and ${own.original.length} changed objects.`);
        };
        /** The selected objects as a .w3o of their own. */
        const exportSelection = async () => {
          await exportObjects(w3, kind, file as unknown as EditFile, [...selection] as unknown as EditObject[], resolveStr, { skinMerged: true });
        };
        const importFile = async () => {
          const path = await w3.window.pickFile({ title: `Import ${kindInfo?.label ?? kind}`, filters: [{ name: `${kindInfo?.label ?? kind} (.${kind})`, extensions: [kind] }] });
          if (!path) return;
          const read = JSON.parse(await w3.backend.invoke<string>("objects_import", { name: `war3map.${kind}`, path })) as EditFile;
          // Another object data version is converted to this file's: merged as it is, it couldn't be saved.
          const { file: incoming, conversion } = convertVersion(read, file.version);
          const { added, replaced } = mergeObjects(file as unknown as EditFile, incoming);
          markDirty();
          renderDetail();
          void w3.window.showInfo(`Imported: ${added} new, ${replaced} replaced.${conversion ? describeConversion(kind, conversion) : ""} Ctrl+Z takes it back.`);
        };
        const failed = (e: unknown) => void w3.window.showError(String((e as Error).message ?? e));
        const focusObject = (id: string) => {
          search.value = id;
          filter = id.toLowerCase();
          const o = file.custom.find((c) => c.id === id) ?? file.original.find((c) => c.base === id);
          select(o ?? null);
          renderList();
          renderDetail();
          if (o) return;
          // A custom object of a chapter map's campaign: shown with the campaign's values; a change makes the override.
          const fromCampaign = (campaign?.custom as Obj[] | undefined)?.find((c) => c.id === id);
          if (fromCampaign) {
            select(overrideOf(fromCampaign));
            status.textContent = `${id}: a custom object of the campaign — a change gives this map its own override; "Edit in the Campaign…" changes it for every chapter.`;
            renderList();
            renderDetail();
            return;
          }
          // An unchanged game object: shown as a standard entry without modifications, like the World
          // Editor (such entries aren't written, so this changes nothing until a field is edited).
          void loadKind(w3, kind).then((k) => {
            if (!k.names.has(id)) {
              status.textContent = campaignError ? `${id} isn't in this map's object data or the game's, and the campaign's can't be read: ${campaignError}`
                : `${id} isn't in this map's object data, its campaign's or the game's.`;
              return;
            }
            // The file may have got it while the game data loaded.
            kd ??= k;
            list.reveal(id);
            select(file.original.find((c) => c.base === id) ?? standardOf(id));
            status.textContent = `${k.names.get(id)} (${id}): game object, unchanged in this map — edits change it for this map.`;
            renderList();
            renderDetail();
          }, () => { status.textContent = `${id}: game data unavailable.`; });
        };
        focusers.set(doc.path, focusObject);
        const shownObject = (id: string) => {
          const o = file.custom.find((c) => c.id === id) ?? file.original.find((c) => c.base === id);
          if (!o) throw new Error(`${id} isn't in this map's object data.`);
          return o;
        };
        actors.set(doc.path, {
          // As typing the name in its field: the map's string table keeps the text where the name is a TRIGSTR.
          rename: (id, name) => {
            if (doc.readOnly) throw new Error("This object data can't be changed here.");
            const o = shownObject(id);
            if (!kd) throw new Error("The game's object data isn't loaded yet; try again in a moment.");
            const f = kd.fieldsFor(o.base).find((x) => /nam$/.test(x.id) && x.valueType === "string");
            if (!f) throw new Error(`${id} has no name field.`);
            const level = f.repeat > 0 ? 1 : 0;
            const ref = trigRef(findMod(o, f.id, level)?.m.value);
            if (ref !== null) wts.set(ref, name); else setValue(st, o, f, level, name);
            select(o);
            markDirty([o]);
            renderList();
            renderDetail();
          },
          // As the Delete key on the selected object: its question, then one undo step.
          remove: async (id) => {
            if (doc.readOnly) throw new Error("This object data can't be changed here.");
            select(shownObject(id));
            const before = file.custom.length + file.original.length;
            await removeSelection();
            return file.custom.length + file.original.length < before;
          },
          resetAll: resetAllStandard,
        });
        renderList();
        renderDetail();
        // The list scrolled back to where the tab last had it (its viewState), unless an object is asked for below.
        const stopScroll = pendingFocus?.path === doc.path ? () => {} : restoreScroll(listEl, (doc.viewState as { scroll?: unknown } | null | undefined)?.scroll);
        if (pendingFocus?.path === doc.path) {
          focusObject(pendingFocus.id);
          pendingFocus = null;
        }
        status.textContent ||= "Loading game data…";
        const loadTypes = () => loadEditorTypes(w3).then((t) => { if (!closed) { editorTypes = t; renderDetail(); } }, () => {});
        void loadTypes();
        // Gameplay Constants limit some fields (units only: see constlimits). Read again when the map's change.
        const limitSubs: { dispose(): void }[] = kind === "w3u" ? [
          w3.workspace.onDidSave((p) => { if (p.toLowerCase() === MAP_CONSTANTS.toLowerCase()) void loadLimits(); }),
          w3.workspace.onDidChange(() => void loadLimits()),
        ] : [];
        if (kind === "w3u") void loadLimits();
        // The map's own object data: other modules see it as it is here (the newest editor of a file counts).
        const isLive = !doc.readOnly && doc.path.toLowerCase().startsWith("map/");
        if (isLive) liveData.set(doc.path, { kind, data: liveNow });
        const loadGame = () => {
          loadKind(w3, kind).then(
            (k) => { if (closed) return; kd = k; if (status.textContent === "Loading game data…" || status.textContent?.startsWith("Game data unavailable")) status.textContent = ""; renderList(); renderDetail(); },
            (e) => { if (!closed) status.textContent = `Game data unavailable — showing raw ids (${e})`; },
          );
        };
        loadGame();
        // A new game folder (game.installDir): what was unavailable is read again.
        limitSubs.push(w3.settings.onDidChange((key) => { if (key === "game.installDir" && !kd) { status.textContent = "Loading game data…"; loadGame(); if (!editorTypes) void loadTypes(); } }));
        // A pack recorded what it dropped: the recorded texts read again (resolveStr), the newest read winning.
        const prunedPath = prunedRecordOf(WTS);
        let prunedReads = 0;
        limitSubs.push(w3.workspace.onDidSave((p) => {
          if (!prunedPath || p.toLowerCase() !== prunedPath.toLowerCase()) return;
          const n = ++prunedReads;
          void prunedTextsOf(w3, WTS).then((m) => { if (!closed && n === prunedReads) pruned = m; });
        }));

        return {
          undo: () => step(-1),
          redo: () => step(1),
          mergeOutside,
          // The unsaved objects and strings, with the files' state they came from: restored, what changed on disk since
          // is merged as any outside change is.
          backup: () => (doc.readOnly ? null : JSON.stringify({ file: JSON.parse(serialize()), main: savedMain, skin: savedSkin, strings: hasWts ? wts.changes() : [] })),
          restoreMergesDisk: true,
          restoreBackup,
          async save() {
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
            const fieldsKnown = kd ?? await loadKind(w3, kind).catch(() => null);
            // What this save writes, taken with its text: an edit made while it runs stays unsaved.
            let written = ledger.point();
            await runSave({
              serialize: () => { written = ledger.point(); return serialize(); },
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
                if (isNew && !exists()) await w3.workspace.refresh();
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
              setSaved: () => { ledger.markSaved(written); doc.setDirty(isDirty()); },
              followUps: async () => {
                if (result?.recreated) {
                  await w3.workspace.refresh().catch(() => {});
                  void packedMapPath(w3).then((packed) => w3.window.showWarning(recreatedMessage(packed)));
                }
                // A text changed by the save (another editor's was kept) shows at once.
                const renderNeeded = !!result?.shown || tookTheirs;
                if (renderNeeded) {
                  try { renderDetail(); } catch (e) { w3.window.showError(`Saved, but the detail view failed to redraw (${e})`); }
                }
                w3.views.refresh("w3.objects.kinds");
              },
            });
          },
          focus: () => search.focus(),
          // The selected object, kept with the project's open tabs.
          viewState: () => ({ scroll: Math.round(listEl.scrollTop), ...(selected ? (file.custom.includes(selected) ? { custom: selected.id } : { original: selected.base }) : {}) }),
          dispose: () => {
            closed = true; stopScroll(); list.disconnect(); focusers.delete(doc.path); actors.delete(doc.path); if (listKeyTarget === listKeys) listKeyTarget = null; detail.dispose(); sounds.stop(); for (const s of limitSubs) s.dispose();
            // Closed: the saved file is what there is again.
            if (liveData.get(doc.path)?.data === liveNow) { liveData.delete(doc.path); edits.fire(kind); }
          },
          watches: [WTS, ...skinWatches(paths, skinPath)],
        };
      },
    }),
  );
}
