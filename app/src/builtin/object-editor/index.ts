import type { ExtensionContext, W3Api, MenuItem } from "../../extensions/api";
import { outside, rangeNote } from "../../lib/objects/limits";
import { keyOf } from "../../lib/keys";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { ObjectLedger, type Touched } from "./objectledger";
import { startOpenReads } from "./openreads";
import { constantWarning, GAME_CONSTANT_FILES, MAP_CONSTANTS, readGameplayLimits, type GameplayLimits } from "../../lib/objects/constlimits";
import { OBJECTS_SERVICE, type LiveObjectData } from "../../extensions/services";
import { Listeners } from "../../lib/listeners";
import { h } from "../../workbench/dom";
import { restoreScroll } from "../../lib/scrollrestore";
import { withColorTools } from "../../extensions/colortools";
import { objectFieldContext } from "../../lib/text/colorcontext";
import { loadKind, nextFreeId, type FieldMeta, type KindData, type ValueType } from "../../lib/objects/metadata";
import { pickBaseObject } from "./picker";
import { campaignObjects, iconLoader, imageLoader, objectsService, soundLabels, stripColors } from "./service";
import { findCampaign, readCampaignMisc } from "../../lib/objects/campaign";
import { importedPathFor } from "../../lib/imports";
import { joinPath } from "../../lib/paths";
import { fieldSound, soundSets } from "./browse";
import { parseSlk } from "../../lib/formats/text";
import { CHOICE_TYPES, orderChoices, splatChoices } from "./choices";
import { PATH_KIND, pickChoice, pickFile, pickLabel, soundPlayer, type FileKind } from "./filepicker";
import { textCodec, UnencodableError } from "../../lib/formats/codepage";
import { prunedRecordOf, prunedTextsOf } from "../../lib/formats/prunedstrings";
import { readWts, StringTable, writeWts, WtsCutError } from "../../lib/formats/wts";
import { mergeChanged, sameObjects, type ObjectConflict } from "./merge";
import { WtsSession, fileIsMissing, findPackedMap, mapFolderStop, isNotFoundError, recreatedMessage, attempt, runSave, type WtsSnapshot } from "./wtssession";
import { addListEntries, loadEditorTypes, OBJECT_CODE, OBJECT_LIST, objectEditor, typeEditor, type EditorType, type MixedValues } from "./fields";
import { ModelPreview } from "../../lib/model/preview";
import { mdxPathOf } from "../../lib/model/mdxpath";
import { MODEL_FIELD, ICON_FIELD, KINDS, trigstrText } from "./shared";
import { REPLACEABLE, TEAM_COLORS } from "../../lib/model/renderer";
import { ABILITY_ART, abilityArt, freshPicks, modelAt, modelList, previewTeam, previewTextures, syncPicks } from "./previewart";
import { projectWithFiles, readMapDocStrict } from "../../lib/formats/mapdoc";
import { exportAllObjectData, exportObjects, importObjectData } from "./w3ofiles";
import { convertVersion, describeConversion, mergeSkin } from "./w3o";
import { answerHolds, signature, summary, summaryTypes, writeInto, mergeObjects, autoFillText, autoFill, copyOf, negativeRefused, clampsToZero, valueRefused, NEGATIVE_REALS_SETTING, pastedObject, rawOnlySkin, type EditFile, type EditObject } from "./objectedit";
import { referencedBy, type Copied } from "../../lib/objects/copydeps";
import { applyPlan, prepareCopy, settle, settleEditors, viewMap } from "./copyalong";
import { editorSuffix, labelWithSuffix, type MapObject } from "./objectinfo";
import { standardGroups } from "./standard";
import { listWindow, WINDOW_ABOVE } from "./listwindow";
import { isCampaignFiles, registerObjectTools } from "./tools";
import { campaignCounterpart, inheritedMod, inheritedValue, removeEmptyOverrides, setOverrideField, virtualOverride } from "./campaignoverride";
import { isSkinField, listedPath, skinChanged, skinPathOf, skinWatches, skinWritable, splitSkin, withLists } from "./skin";

// Mirrors w3proj::objdata's JSON (format "w3proj.objects/1").
interface Mod { field: string; type: ValueType; level?: number; data?: number; value: number | string; end?: string }
interface ObjSet { flag: number; mods: Mod[] }
interface Obj { base: string; id?: string; end?: string; sets?: ObjSet[]; mods?: Mod[] }
interface ObjectFile { format: string; version: number; original: Obj[]; custom: Obj[] }

/** Copied objects by kind, for the session: they paste into any open map. `along` is what they refer to
 *  in the map they were copied from (its custom abilities and the like), found while the user goes on. */
const clipboard: Record<string, { count: number; ready: Promise<{ objects: Obj[]; along: Copied[] }> }> = {};
/** What the terrain view was told about types, per project and set of types: the answer to the question
 *  and the ids it left in the map. A later paste of the same asks nothing while those are still there. */
const answered = new Map<string, { renames: Map<string, string>; targets: Map<string, string> }>();
/** A field value copied by the field menu: goes into any field of the same type. */
let fieldClip: { type: string; value: number | string } | null = null;

const FORMAT = "w3proj.objects/1";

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
/** Kinds whose mods carry level and data-pointer fields. */
const OPT_INTS = new Set(["w3a", "w3d", "w3q"]);
/** Fields that override the number of levels. */
const LEVEL_FIELD: Record<string, string> = { w3a: "alev", w3q: "glvl" };

function modLists(o: Obj): { label: string; mods: Mod[] }[] {
  if (o.sets) return o.sets.map((s) => ({ label: `Set (flag ${s.flag})`, mods: s.mods }));
  o.mods ??= [];
  return [{ label: "", mods: o.mods }];
}

function parseValue(type: ValueType, text: string, allowNegative: boolean): number | string | null {
  if (type === "string") return text;
  const n = Number(text);
  if (text.trim() === "" || Number.isNaN(n) || (type === "int" && !Number.isInteger(n))) return null;
  if (valueRefused(type, n, allowNegative)) return null;
  return n;
}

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
        const objectKey = (o: Obj) => (o.id ? `c:${o.id}` : `o:${o.base}`);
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

        /** Their object in place of the editor's (or the removal of it), as one edit. */
        const takeTheirObject = (o: Obj, c: ObjectConflict) => {
          if (doc.readOnly) return;
          const list = o.id ? file.custom : file.original;
          const at = list.indexOf(o);
          if (at < 0) return;
          const theirs = c.theirs && (structuredClone(c.theirs) as Obj);
          if (theirs) list[at] = theirs;
          else list.splice(at, 1);
          conflicts.delete(c.key);
          select(theirs ?? (o.id ? list[Math.min(at, list.length - 1)] ?? null : standardOf(o.base)));
          markDirty([]);
          renderDetail();
        };
        /** The bar over an object that was changed on both sides. */
        const conflictNote = (o: Obj): HTMLElement | null => {
          const c = conflicts.get(objectKey(o));
          if (!c) return null;
          const names = c.fields.map((id) => kd?.fieldById.get(id)?.label ?? id);
          return h("div.obj-conflict-note", {},
            h("span", {}, c.theirs === null ? "Removed outside while you had unsaved edits here: yours is kept."
              : `Changed outside too. Your unsaved edits are kept${c.fields.length ? `; both changed ${names.join(", ")}, where yours stands` : " beside the other changes"}.`),
            h("button", { disabled: doc.readOnly, title: c.theirs === null ? "Removes it, as outside" : "Drops your changes to this object", onclick: () => takeTheirObject(o, c) }, "Take Theirs"),
            h("button", { title: "Removes the mark; the object stays as shown", onclick: () => { conflicts.delete(c.key); renderDetail(); } }, "Keep Mine"));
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

        /** Icon of an object: its own art field if modified, else the base object's. */
        const itemIcon = (o: Obj) => {
          const img = h("img.obj-icon", { alt: "" });
          if (kd) {
            const own = modLists(o).flatMap((l) => l.mods).find((m) => m.field === ICON_FIELD[kind] && typeof m.value === "string")?.value as string | undefined;
            void icons(kd, kind, o.id ?? o.base, o.base, own).then((src) => { if (src) img.src = src; else img.classList.add("none"); });
          } else img.classList.add("none");
          return img;
        };

        /** The list's order: as in the file, or by name. */
        let sortByName = false;
        /** The list's rows by object, with what each shows (`shows`). A click redraws the list with the detail, and a
         *  row is made again only when what it shows changed: making all of them anew took a 1000-object list seconds
         *  to lay out and paint on every click. */
        const rows = new WeakMap<Obj, { shows: string; el: HTMLElement }>();
        const rowOf = (o: Obj, name: string, ofCampaign: boolean, selected: boolean) => {
          const base = stripColors(baseName(o));
          const ownIcon = ICON_FIELD[kind] ? modLists(o).flatMap((l) => l.mods).find((m) => m.field === ICON_FIELD[kind] && typeof m.value === "string")?.value : undefined;
          // The icon is the base's while the object has none of its own: the game data and the graphics mode decide it.
          const clash = !ofCampaign && conflicts.has(objectKey(o));
          // The chapter's own object that replaces one of its campaign's (the World Editor shows these in magenta).
          const overrides = !ofCampaign && !!campaignOf(o);
          const shows = JSON.stringify([ofCampaign, overrides, o.id ?? null, o.base, name, base, ownIcon ?? null, !!kd, w3.settings.get<string>("game.graphicsMode") ?? "", clash]);
          let row = rows.get(o);
          if (row?.shows !== shows) {
            const el = h(`div.obj-item${ofCampaign ? ".obj-campaign" : ""}${overrides ? ".obj-overrides" : ""}`, ofCampaign
              ? { title: `${o.id ? "A custom object" : "A game object the campaign changes"}${o.id ? " of the campaign" : ""}: changing a field gives this map its own override`, onclick: () => { select(overrideOf(o)); renderDetail(); } }
              : { onclick: (e: MouseEvent) => clickItem(o, e), oncontextmenu: (e: MouseEvent) => itemMenu(o, e), ...(overrides ? { title: "Overrides the campaign's object in this map (only the fields changed)" } : {}) },
            ICON_FIELD[kind] ? itemIcon(o) : null,
            h("code", {}, o.id ?? o.base),
            o.id ? h("small", { title: base }, `← ${o.base}`) : null,
            h("span", {}, name),
            ofCampaign ? h("span.badge", {}, "campaign") : null,
            overrides ? h("span.badge.obj-override-badge", {}, "overrides campaign") : null,
            clash ? h("span.badge.obj-conflict", { title: "Changed outside while you had unsaved edits to it" }, "changed outside") : null);
            rows.set(o, (row = { shows, el }));
          }
          row.el.classList.toggle("selected", selected);
          return row.el;
        };
        /** The list's group headings, kept: their text and what stands beside it are set on each redraw. */
        const heads = new Map<string, HTMLElement>();
        const head = (key: string, text: string, opts: { title?: string; action?: HTMLElement; cls?: string; open?: boolean; toggle?: () => void } = {}) => {
          let el = heads.get(key);
          if (!el) heads.set(key, (el = h(`div.obj-group${opts.cls ?? ""}`)));
          el.title = opts.title ?? "";
          el.classList.toggle("obj-fold", !!opts.toggle);
          el.classList.toggle("open", !!opts.open);
          el.onclick = opts.toggle ?? null;
          el.replaceChildren(h("span", {}, text), ...(opts.action ? [opts.action] : []));
          return el;
        };
        /** An entry of the list: a heading, or a row that is made when it comes into view. */
        type Entry = HTMLElement | (() => HTMLElement);
        let entries: Entry[] = [];
        /** What a row and a heading measure, taken from the first ones laid out. */
        let rowHeight = 26, headHeight = 28;
        const spacers = [h("div.obj-space"), h("div.obj-space")];
        /** Puts the entries in the list: all of a short one, else those in and near the view. */
        const showEntries = () => {
          const make = (e: Entry) => (typeof e === "function" ? e() : e);
          if (entries.length <= WINDOW_ABOVE) { putRows(entries.map(make)); return; }
          // Not laid out yet (the editor isn't shown): a screen's worth.
          const w = listWindow(entries.map((e) => (typeof e === "function" ? rowHeight : headHeight)), listEl.scrollTop, listEl.clientHeight || 1000, 400);
          const shown = entries.slice(w.from, w.to).map(make);
          spacers[0].style.height = `${w.before}px`;
          spacers[1].style.height = `${w.after}px`;
          putRows([spacers[0], ...shown, spacers[1]]);
          const row = shown.find((el) => el.classList.contains("obj-item"))?.offsetHeight, heading = shown.find((el) => el.classList.contains("obj-group"))?.offsetHeight;
          if ((row && row !== rowHeight) || (heading && heading !== headHeight)) {
            rowHeight = row || rowHeight;
            headHeight = heading || headHeight;
            showEntries();
          }
        };
        let scrollFrame = 0;
        const showSoon = () => { if (entries.length > WINDOW_ABOVE && !scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; if (!closed) showEntries(); }); };
        listEl.addEventListener("scroll", showSoon, { passive: true });
        // A taller list (the window, or the editor coming into view) holds more rows.
        const listSize = new ResizeObserver(showSoon);
        listSize.observe(listEl);
        /** Puts the rows in the list, touching only what differs from what is there. */
        const putRows = (next: HTMLElement[]) => {
          const now = listEl.children;
          if (now.length !== next.length) { listEl.replaceChildren(...next); return; }
          const differs = next.flatMap((el, i) => (now[i] === el ? [] : [i]));
          // A few rows made anew (a name typed): each in its place. More, or rows that moved: all of it.
          if (differs.length > 32 || differs.some((i) => next[i].parentNode === listEl)) { listEl.replaceChildren(...next); return; }
          for (const i of differs) now[i].replaceWith(next[i]);
        };
        const renderList = () => {
          // Each object's name is asked for several times (the order, the filter, the row).
          const names = new Map<Obj, string>();
          const named = (of: (o: Obj) => string) => (o: Obj) => { let n = names.get(o); if (n === undefined) names.set(o, (n = of(o))); return n; };
          const listed = (objs: Obj[], name: (o: Obj) => string, sortKey: (o: Obj) => string) => {
            const sorted = sortByName ? [...objs].sort((a, b) => sortKey(a).localeCompare(sortKey(b))) : objs;
            return sorted.filter((o) => !filter || `${o.base} ${o.id ?? ""} ${name(o)} ${kd?.searchText(o.base) ?? ""}`.toLowerCase().includes(filter));
          };
          const plainName = named(nameOf);
          const own = named((o) => labelOf(o, nameOf(o), resolveStr));
          const custom = listed(file.custom, own, plainName), standard = listed(file.original, own, plainName);
          // With a filter, only the listed entries are cleaned up.
          const unchanged = standard.filter((o) => !hasMods(o));
          const cleanUp = unchanged.length
            ? h("button.link-inline", {
              title: filter ? "Remove the listed standard objects that have no modified fields" : "Remove standard objects that have no modified fields",
              onclick: () => { const going = new Set(unchanged); cleanUpStandard((o) => going.has(o)); },
            }, `Clean up (${unchanged.length})`)
            : undefined;
          visible = [...standard, ...custom];
          const out: Entry[] = [head("standard", `Modified standard (${standard.length})`, { action: cleanUp }), ...standard.map((o) => () => rowOf(o, own(o), false, selection.has(o)))];
          // A chapter map's campaign's objects: a change to a field makes this map's own override (the World Editor does the same).
          // After the standard ones and before the map's own custom ones, as the World Editor's chapter Object Editor
          // puts its "Campaign Units" after the standard races and before "Custom Units".
          if (campaignError) out.push(head("campaign-error", "Campaign: its object data can't be read", { title: campaignError, cls: ".obj-campaign-error" }));
          else if (campaign) {
            const theirs = named((o) => labelOf(o, campaignName(o), campaignStr)), items = listed(campaignListed(), theirs, named(campaignName));
            out.push(head("campaign", `Campaign (${items.length})`, { title: `The campaign's ${kindInfo?.label.toLowerCase() ?? "objects"} (war3campaign.${kind}): this map has them too. Changing a field of one gives this map its own override of it (the campaign's stays).` }),
              ...items.map((o) => () => rowOf(o, theirs(o), true, !!selected && selection.size === 1 && isUntouched(selected) && objectKey(selected) === objectKey(o))));
          }
          out.push(head("custom", `Custom (${custom.length})`), ...custom.map((o) => () => rowOf(o, own(o), false, selection.has(o))));
          out.push(...standardRows(visible));
          entries = out;
          showEntries();
        };
        /** Which of the standard objects' headings are open: "" for the whole list, else a group's label. */
        const openStandard = new Set<string>();
        /** The standard objects the map doesn't change (nor its campaign, which lists its own). With a filter, the
         *  headings holding a match are open. Rows shown are added to `shown`. */
        const standardRows = (shown: Obj[]): Entry[] => {
          if (!kd) return [];
          const elsewhere = new Set([...file.original, ...((campaign?.original ?? []) as Obj[])].map((o) => o.base));
          const groups = standardGroups(kd, elsewhere).map((g) => {
            // Names are only looked up where they're needed: with a filter, or in an open group.
            const entry = (base: string) => {
              const o = standardOf(base);
              const name = nameOf(o);
              return { o, name, label: labelOf(o, name, resolveStr) };
            };
            const matching = filter
              ? g.ids.map(entry).filter((e) => `${e.o.base} ${e.label} ${kd!.searchText(e.o.base)}`.toLowerCase().includes(filter))
              : null;
            return { label: g.label, count: matching?.length ?? g.ids.length, entries: () => matching ?? g.ids.map(entry) };
          }).filter((g) => g.count);
          const total = groups.reduce((n, g) => n + g.count, 0);
          const fold = (key: string) => (filter ? undefined : () => { if (!openStandard.delete(key)) openStandard.add(key); renderList(); });
          const all = !!filter || openStandard.has("");
          const out: Entry[] = [head("game", `Standard (${total})`, { title: "The game's objects this map doesn't change. Changing a field adds the object to the map.", open: all, toggle: fold("") })];
          if (!all) return out;
          for (const g of groups) {
            const open = !!filter || openStandard.has(g.label);
            out.push(head(`game:${g.label}`, `${g.label} (${g.count})`, { cls: ".obj-subgroup", open, toggle: fold(g.label) }));
            if (!open) continue;
            for (const e of g.entries().sort((a, b) => a.label.localeCompare(b.label) || a.o.base.localeCompare(b.o.base))) {
              shown.push(e.o);
              out.push(() => rowOf(e.o, e.label, false, selection.has(e.o)));
            }
          }
          return out;
        };
        /** Opens the headings a standard object is under. */
        const reveal = (base: string) => {
          if (!kd) return;
          const group = standardGroups(kd, new Set()).find((g) => g.ids.includes(base));
          if (group) { openStandard.add(""); openStandard.add(group.label); }
        };

        const clickItem = (o: Obj, e: MouseEvent) => {
          if (e.shiftKey && selected && visible.includes(selected)) {
            const [a, b] = [visible.indexOf(selected), visible.indexOf(o)].sort((x, y) => x - y);
            selection = new Set(visible.slice(a, b + 1));
          } else if (e.ctrlKey || e.metaKey) {
            if (selection.has(o) && selection.size > 1) {
              selection.delete(o);
              if (selected === o) selected = [...selection][0];
            } else {
              selection.add(o);
              selected = o;
            }
          } else {
            select(o);
          }
          renderDetail();
        };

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

        const hasMods = (o: Obj) => modLists(o).some((l) => l.mods.length > 0);
        /** Removes standard entries without modifications (those `which` accepts). */
        const cleanUpStandard = (which: (o: Obj) => boolean = () => true) => {
          const keep = file.original.filter((o) => hasMods(o) || !which(o));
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

        /** The mod list new modifications go to (the first set). */
        const primaryMods = (o: Obj) => modLists(o)[0].mods;
        const findMod = (o: Obj, field: string, level: number) => {
          for (const { mods } of modLists(o)) {
            const m = mods.find((m) => m.field === field && (m.level ?? 0) === level);
            if (m) return { mods, m };
          }
          return null;
        };
        const levelCount = (o: Obj) => {
          if (!kd) return 1;
          const lf = LEVEL_FIELD[kind];
          const override = lf ? findMod(o, lf, 0)?.m.value : undefined;
          const theirs = lf && override === undefined ? inheritedMod(campaignOf(o) as never, lf, 0)?.value : undefined;
          return Math.max(1, Number(override ?? theirs ?? kd.levels(o.base)) || 1);
        };

        /** Current value of a field: the modification, else the inherited one. */
        const effective = (o: Obj, f: FieldMeta, level: number): string => {
          const found = findMod(o, f.id, level);
          return String(found ? found.m.value : (inheritedOf(o, f, level) ?? ""));
        };
        /** Sets a field; creates a modification only if it differs from the inherited value. */
        const setValue = (o: Obj, f: FieldMeta, level: number, v: number | string) => {
          // An override of a campaign object keeps only what differs from the campaign's (campaignoverride.ts).
          setOverrideField(o as never, campaignOf(o) as never, f.id, level, v, inheritedOf(o, f, level), () => {
            const mod: Mod = { field: f.id, type: f.valueType, value: v };
            if (optInts) { mod.level = level; mod.data = f.data; }
            else if (level) mod.level = level;
            return mod as never;
          });
        };
        const resetValue = (o: Obj, f: FieldMeta, level: number) => {
          const found = findMod(o, f.id, level);
          if (found) found.mods.splice(found.mods.indexOf(found.m), 1);
        };

        /** Icons and textures as a thumbnail; models with a button opening the model viewer. */
        const artPreview = (metaType: string, value: string): HTMLElement | null => {
          const path = value.split(",")[0]?.trim();
          if (!path || path === "_") return null;
          if (metaType === "icon" || metaType === "texture") {
            const img = h("img.obj-art-thumb", { alt: "", title: path });
            void images(/\.\w+$/.test(path) ? path : `${path}.blp`).then((src) => { if (src) img.src = src; else img.remove(); });
            return img;
          }
          if (metaType === "model" || metaType === "modelList") {
            // Data names .mdl; the game stores .mdx. The map's imports come first.
            const mdx = mdxPathOf(path);
            return h("button.obj-art-view", { title: `Open ${mdx} in the model viewer`, onclick: async () => {
              // The import under its name on disk, whatever the case the field names (as the game finds it).
              const imported = importedPathFor(w3, mdx, w3.settings.get<string>("game.graphicsMode") ?? "hd");
              await w3.editors.open(imported ?? `game:${mdx}`).catch((e) => w3.window.showError(String(e)));
            } }, "View");
          }
          return null;
        };
        /** "Browse…" for path fields: a file from the map's imports or the game. List fields
         *  (modelList) get the file added to the list. */
        const browseButton = (metaType: string, value: string, onCommit: (v: number | string) => void, each?: MixedValues["each"]): HTMLElement | null => {
          const kind: FileKind | undefined = PATH_KIND[metaType];
          if (!kind) return null;
          const list = metaType.endsWith("List");
          return h("button.obj-art-view", {
            title: list ? "Add a file to the list" : "Choose a file from the map's imports or the game",
            onclick: async () => {
              const path = await pickFile(w3, el, { title: list ? "Add a model" : kind === "model" ? "Choose a model" : "Choose an image", kind, current: value, thumb: images });
              if (path === null) return;
              // Several objects: the file goes to each one's own list, or is the value of all.
              if (each) { each((old) => (list ? addListEntries(old, [path]) : path)); return; }
              const rest = value.split(",").map((x) => x.trim()).filter((x) => x && x !== "_");
              onCommit(list && rest.length ? [...rest, path].join(",") : path);
            },
          }, "Browse…");
        };
        /** A sound label from the game's tables. */
        const labelButton = (metaType: string, value: string, onCommit: (v: number | string) => void): HTMLElement | null => (metaType !== "soundLabel" && metaType !== "unitSound" ? null
          : h("button.obj-art-view", { title: metaType === "unitSound" ? "Choose one of the game's unit sound sets" : "Choose one of the game's sound labels", onclick: async () => {
            const sets = metaType === "unitSound";
            const label = await pickLabel(w3, el, {
              title: sets ? "Choose a unit sound set" : "Choose a sound label", current: value,
              labels: async () => (sets ? soundSets(await soundLabels(w3)) : soundLabels(w3)),
              playAs: async (entry) => fieldSound(metaType, entry, await soundLabels(w3)),
            });
            if (label !== null) onCommit(label);
          } }, "Choose…"));
        /** One of the known values of an order string or ground texture field, from a searchable list. */
        const choiceButton = (metaType: string, value: string, onCommit: (v: number | string) => void): HTMLElement | null => (!CHOICE_TYPES[metaType] ? null
          : h("button.obj-art-view", { title: metaType === "orderString" ? "Choose one of the orders the game's abilities use" : "Choose one of the game's ground textures", onclick: async () => {
            const picked = await pickChoice(el, {
              ...CHOICE_TYPES[metaType], current: value,
              choices: async () => (metaType === "orderString" ? orderChoices(kd!) : splatChoices(parseSlk(await w3.game.readText("Splats\\UberSplatData.slk")))),
            });
            if (picked !== null) onCommit(picked);
          } }, "Choose…"));
        /** ▶ beside a sound field, to hear what it's set to without opening anything. */
        const sounds = soundPlayer(w3);
        const playButton = (metaType: string, value: string): HTMLElement | null => (!["soundLabel", "unitSound", "combatSound"].includes(metaType) ? null
          : h("button.obj-art-view", { title: "Play this sound", onclick: async () => {
            const label = fieldSound(metaType, value, await soundLabels(w3));
            if (!label) { void w3.window.showInfo("This field has no sound to play."); return; }
            await sounds.play(label).catch((e) => w3.window.showWarning(String((e as Error).message ?? e)));
          } }, "▶"));
        /** What was typed into a text box that showed `stored`, as stored (the map's text encoding); null, with the box
         *  marked and a word why, when the encoding can't write it. */
        const encoded = (input: HTMLInputElement, stored: string): string | null => {
          try {
            return codec.store(input.value, stored);
          } catch (e) {
            if (!(e instanceof UnencodableError)) throw e;
            input.classList.add("invalid");
            void w3.window.showWarning(e.message);
            return null;
          }
        };
        /** Editor for one field value. `mixed`: the differing values of a multi-selection, and
         *  how to change each object's own one (flags and lists tick per object). */
        const valueEditor = (type: ValueType, metaType: string, current: number | string, inherited: boolean, onCommit: (v: number | string) => void, mixed?: string[], each?: MixedValues["each"], fieldId?: string) => {
          const context = fieldId ? objectFieldContext(fieldId) : undefined;
          if (metaType === "bool") {
            const box = h("input", { type: "checkbox", checked: !mixed && Number(current) === 1, onchange: () => onCommit(box.checked ? 1 : 0) });
            if (mixed) box.indeterminate = true;
            return h("label.obj-bool", {}, box, h("span.muted", {}, mixed ? "mixed" : inherited ? "inherited" : ""));
          }
          // A string kept in war3map.wts: the text itself is edited (shared by everything using it).
          const ref = mixed || type !== "string" ? null : trigRef(current);
          if (ref !== null) {
            const text = wts.table.get(ref) ?? "";
            const input = h(`input.obj-value${inherited ? ".inherited" : ""}`, {
              value: codec.show(text), title: `Text of TRIGSTR_${ref} in ${wtsName} (every use of this string changes)`,
              onchange: () => {
                const typed = encoded(input, text);
                if (typed === null) return;
                wts.set(ref, typed); markDirty([]); renderDetail();
              },
            });
            return h("div.obj-value-cell", {}, withColorTools(input, { commit: true, context }), h("div.obj-resolved", {}, h("code", {}, `TRIGSTR_${ref}`), " · map string"));
          }
          // Object codes and lists of them: the object browser; the value types of UnitEditorData:
          // a choice, a list or flags.
          if (OBJECT_CODE[metaType] || OBJECT_LIST[metaType]) {
            return objectEditor(objects, el, OBJECT_CODE[metaType] ?? OBJECT_LIST[metaType], !!OBJECT_LIST[metaType], mixed ? "" : current, onCommit, mixed ? (each ? { values: mixed, each } : true) : false);
          }
          const et = editorTypes?.get(metaType);
          if (et) {
            const editor = typeEditor(et, mixed ? "" : current, type !== "string", onCommit, mixed && each ? { values: mixed, each } : undefined);
            const play = mixed ? null : playButton(metaType, String(current));
            return play ? h("div.obj-sound-cell", {}, editor, play) : editor;
          }
          const resolved = mixed ? null : resolveStr(current) ?? (typeof current === "string" && kd && /^WESTRING_/i.test(current) && kd.westring(current) !== current ? kd.westring(current) : null);
          const shown = mixed && [...new Set(mixed)].map((v) => codec.show(stripColors(resolveStr(v) ?? v)) || "(empty)");
          const input = h(`input.obj-value${inherited ? ".inherited" : ""}${mixed ? ".mixed" : ""}`, {
            value: mixed ? "" : type === "string" ? codec.show(String(current)) : String(current),
            placeholder: shown ? `mixed: ${shown.slice(0, 4).join(" / ")}${shown.length > 4 ? " / …" : ""}` : "",
            title: shown ? shown.join("\n") : (resolved ?? ""),
            onchange: () => {
              const allowNegative = w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true;
              // The World Editor's Modify Selected Field takes a typed negative for a real of the game's unsigned kind as 0
              // (Cast Range 350, -7 typed: 0.000), where it asks for none (docs/testing/branch-rounds.md "Negative reals").
              if (clampsToZero(type, input.value, allowNegative)) input.value = "0";
              // A text as stored: a field that showed a text in an old code page keeps its bytes where it wasn't changed.
              const text = type === "string" ? encoded(input, mixed ? "" : String(current)) : input.value;
              if (text === null) return;
              const v = parseValue(type, text, allowNegative);
              if (v === null) {
                input.classList.add("invalid");
                const n = Number(input.value);
                const why = valueRefused(type, n, allowNegative);
                if (why) void w3.window.showWarning(`${input.value} ${why}.`);
                return;
              }
              input.classList.remove("invalid");
              onCommit(v);
            },
          });
          return h("div.obj-value-cell", {}, type === "string" && metaType === "string" && !mixed ? withColorTools(input, { commit: true, context }) : input, resolved ? h("div.obj-resolved", {}, codec.show(stripColors(resolved))) : null,
            browseButton(metaType, mixed ? "" : String(current), onCommit, mixed ? each : undefined), labelButton(metaType, mixed ? "" : String(current), onCommit), choiceButton(metaType, mixed ? "" : String(current), onCommit),
            mixed ? null : playButton(metaType, String(current)),
            mixed ? null : artPreview(metaType, String(current)));
        };

        /** Whether an object sets a field past the World Editor's range. Only what the map sets
         *  counts: inherited values are the game's own. */
        const overRange = (o: Obj, f: FieldMeta, level: number) => {
          const found = findMod(o, f.id, level);
          return !!found && outside(f.range, found.m.value);
        };
        /** A value past what a Gameplay Constant (or the unit's own clamp) lets the game use, when the map
         *  made it so (see constantWarning); null otherwise. */
        const overConstant = (o: Obj, f: FieldMeta, level: number) => {
          if (!kd || kind !== "w3u") return null;
          const found = findMod(o, f.id, level);
          const value = found ? found.m.value : (inheritedOf(o, f, level) ?? "");
          const warning = constantWarning(f.id, value, !!found, gameplayLimits, (id) => {
            const other = kd!.fieldById.get(id);
            if (!other) return undefined;
            const m = findMod(o, id, 0);
            return { value: m ? m.m.value : (kd!.defaultValue(o.base, other, 0) ?? ""), set: !!m };
          });
          return warning?.setByMap ? warning : null;
        };
        const overLimit = (o: Obj, f: FieldMeta, level: number) => overRange(o, f, level) || !!overConstant(o, f, level);
        /** Puts a number field's range, and a Gameplay Constant it runs into, in its tooltip, under what the tooltip
         *  already says. */
        const withRange = (cell: HTMLElement, f: FieldMeta, objs: Obj[], level: number) => {
          const constant = objs.map((o) => overConstant(o, f, level)).find((w) => w);
          const note = [rangeNote(f.range, objs.some((o) => overRange(o, f, level))), constant?.text ?? ""].filter(Boolean).join("\n");
          const target = cell.matches("input") ? cell : cell.querySelector("input");
          if (note && target) target.title = [target.title, note].filter(Boolean).join("\n");
          if (constant) cell.dataset.constantLimit = constant.text;
          return cell;
        };
        const outsideToggle = (label: string) => h("label", { title: "Show only values past the World Editor's range, or past what Gameplay Constants let the game use" },
          h("input", { type: "checkbox", checked: outsideOnly, onchange: (e: Event) => { outsideOnly = (e.target as HTMLInputElement).checked; renderDetail(); } }), ` ${label}`);
        /** The World Editor's Auto Fill Levels, with its preview. */
        const openAutoFill = (o: Obj, f: FieldMeta, levels: number) => {
          const text = f.valueType === "string";
          const number = (label: string, value: string, step = "any") => {
            const input = h("input", { type: "number", step, value, oninput: preview });
            return { input, row: h("div.terrain-sel-row", {}, h("span.muted", {}, label), input) };
          };
          const fromEl = h("select", { onchange: () => { base.input.value = effective(o, f, Number(fromEl.value)); baseText.value = effective(o, f, Number(fromEl.value)); preview(); } },
            ...Array.from({ length: levels }, (_, i) => h("option", { value: String(i + 1) }, String(i + 1))));
          const base = number("Base value", effective(o, f, 1)), previous = number("Previous value factor", "1"), level = number("Level factor", "0"), constant = number("Constant factor", "0");
          const baseText = h("input", { value: effective(o, f, 1), oninput: preview }), mark = h("input", { value: "#", size: 3, maxLength: 8, oninput: preview });
          const rows = h("div.obj-autofill-rows");
          const values = () => {
            const from = Number(fromEl.value);
            if (text) return autoFillText(baseText.value, mark.value, from, levels);
            // A real the game reads as unsigned takes no level below 0 while Allow negative real values is off, as in the
            // World Editor's Auto Fill Levels (its preview shows 0.00 where the sum is negative).
            const floor = negativeRefused(f.valueType, -1, w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true) ? 0 : undefined;
            const raw = autoFill({ from, to: levels, base: Number(base.input.value), previous: Number(previous.input.value), level: Number(level.input.value), constant: Number(constant.input.value) }, floor);
            return raw.map((r) => ({ level: r.level, value: f.valueType === "int" ? Math.round(r.value) : Math.round(r.value * 1000) / 1000 }));
          };
          function preview() { rows.replaceChildren(...values().map((r) => h("div.terrain-sel-row", {}, h("span.muted", {}, `Level ${r.level}`), h("span", {}, String(r.value))))); }
          const close = () => { overlay.remove(); };
          const apply = () => {
            for (const r of values()) setValue(o, f, r.level, r.value);
            close();
            markDirty([o]);
            renderDetail();
          };
          const overlay = h("div.picker-overlay", { onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(); }, onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(); } },
            h("div.picker.obj-autofill", {},
              h("h3", {}, `Auto Fill Levels: ${f.label}`),
              h("div.terrain-sel-row", {}, h("span.muted", {}, "Start from level"), fromEl),
              ...(text
                ? [h("div.terrain-sel-row", {}, h("span.muted", {}, "Base text"), baseText), h("div.terrain-sel-row", {}, h("span.muted", {}, "Replace with level"), mark)]
                : [base.row, previous.row, level.row, constant.row]),
              h("div.terrain-sel-sub.muted", {}, "Preview"), rows,
              h("div.obj-toolbar-buttons", {}, h("button.primary-inline", { onclick: apply }, "OK"), h("button", { onclick: close }, "Cancel"))));
          el.append(overlay);
          preview();
          (text ? baseText : base.input).focus();
        };
        /** Right-click on a field, as in the World Editor. */
        const fieldMenu = (o: Obj, f: FieldMeta, level: number, levels: number, current: number | string, e: MouseEvent) => {
          e.preventDefault();
          const held = fieldClip, fits = !!held && held.type === f.valueType;
          w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, [
            { label: "Copy value", run: () => { fieldClip = { type: f.valueType, value: current }; } },
            { label: "Paste value", disabled: !fits, hint: held && !fits ? "The copied value is of another type." : undefined, run: () => {
              const value = (held as { value: number | string }).value;
              // A negative real is refused here as when typed (the editor has no field paste; its Paste Ability copies whole objects).
              const why = typeof value === "number" ? negativeRefused(f.valueType, value, w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true) : null;
              if (why) { void w3.window.showWarning(`${value} ${why}.`); return; }
              setValue(o, f, level, value); markDirty([o]); renderDetail();
            } },
            { label: "Reset to default", disabled: !findMod(o, f.id, level), run: () => { resetValue(o, f, level); markDirty([o]); renderDetail(); } },
            ...(levels > 1 ? ["-" as const, { label: "Auto Fill Levels…", run: () => openAutoFill(o, f, levels) }] : []),
          ]);
        };
        const fieldRow = (o: Obj, f: FieldMeta, level: number, levels: number) => {
          const found = findMod(o, f.id, level);
          const def = inheritedOf(o, f, level);
          const inherited = !found;
          const current = found ? found.m.value : (def ?? (f.valueType === "string" ? "" : 0));
          const commit = (v: number | string) => {
            setValue(o, f, level, v);
            markDirty([o]);
            renderDetail();
          };
          const over = overLimit(o, f, level);
          return h(`tr${inherited ? "" : ".modified"}${over ? ".obj-over" : ""}`, { oncontextmenu: (e: MouseEvent) => fieldMenu(o, f, level, levels, current, e) },
            h("td", { title: `${f.category} · ${f.type}${f.slk ? ` · ${f.slk}.${f.field}` : ""}` },
              h("span.obj-field-label", {}, f.label),
              h("code", {}, f.id)),
            h("td.muted", {}, levels > 1 ? String(level) : ""),
            h("td", {}, withRange(valueEditor(f.valueType, f.type, current, inherited, commit, undefined, undefined, f.id), f, [o], level)),
            h("td", {}, found
              ? h("button.icon-button", {
                  title: def !== undefined ? `Reset to ${campaignOf(o) ? "the campaign's" : "inherited"} value: ${def}` : "Remove modification",
                  onclick: () => { found.mods.splice(found.mods.indexOf(found.m), 1); markDirty([o]); renderDetail(); },
                }, "↺")
              : null),
          );
        };

        /** Raw table for mods without metadata (or when game data is unavailable). */
        const rawTable = (o: Obj, mods: Mod[], title: string) => {
          if (!mods.length && kd) return null;
          const hasLevels = mods.some((m) => m.level !== undefined) || optInts;
          const newField = h("input", { placeholder: "field", maxLength: 4, size: 6 });
          const newType = h("select", {}, ...["string", "int", "real", "unreal"].map((t) => h("option", { value: t }, t)));
          const newLevel = h("input", { placeholder: "lvl", size: 3, value: "0" });
          const newValue = h("input", { placeholder: "value" });
          const add = () => {
            if (newField.value.length !== 4) return w3.window.showWarning("Field ids are exactly four characters, e.g. unam.");
            const type = newType.value as ValueType;
            const allowNegative = w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true;
            const value = parseValue(type, newValue.value, allowNegative);
            if (value === null) {
              const why = valueRefused(type, Number(newValue.value), allowNegative);
              return w3.window.showWarning(why ? `${newValue.value} ${why}.` : `"${newValue.value}" is not a valid ${type}.`);
            }
            const mod: Mod = { field: newField.value, type, value };
            if (hasLevels) { mod.level = Number(newLevel.value || 0); mod.data = 0; }
            primaryMods(o).push(mod);
            markDirty([o]);
            renderDetail();
          };
          return h("section.obj-section", {},
            h("h3", {}, title),
            h("table.obj-table.obj-raw-table", {},
              h("tbody", {},
                ...mods.map((m) =>
                  h("tr.modified", {},
                    h("td", {}, h("code", {}, m.field)),
                    h("td.muted", {}, `${m.type}${m.level !== undefined ? ` · lvl ${m.level}` : ""}`),
                    h("td", {}, valueEditor(m.type, m.type, m.value, false, (v) => { m.value = v; markDirty([o]); }, undefined, undefined, m.field)),
                    h("td", {}, h("button.icon-button", { title: "Remove modification", onclick: () => {
                      for (const l of modLists(o)) { const i = l.mods.indexOf(m); if (i >= 0) l.mods.splice(i, 1); }
                      markDirty([o]); renderDetail();
                    } }, "×")),
                  ),
                ),
                h("tr.obj-add", {},
                  h("td", {}, newField), h("td", {}, newType, hasLevels ? newLevel : null),
                  h("td", {}, newValue), h("td", {}, h("button", { onclick: add }, "Add")),
                ),
              ),
            ),
          );
        };

        const renderDetail = () => {
          const focused = document.activeElement === fieldSearch;
          const caret = [fieldSearch.selectionStart, fieldSearch.selectionEnd] as const;
          const inside = el.contains(document.activeElement);
          renderDetailInner();
          if (focused) {
            fieldSearch.focus();
            fieldSearch.setSelectionRange(caret[0], caret[1]);
          } else if (inside && !el.contains(document.activeElement)) {
            // The focused field was redrawn: keep the keys (Ctrl+Z) in the editor.
            detailEl.focus({ preventScroll: true });
          }
        };
        // A live view of the selected object's model (units, items, doodads, destructables).
        const preview = MODEL_FIELD[kind] || kind === "w3a" ? new ModelPreview(w3) : null;
        // What the user chose to look at: a player colour, a replaceable texture (destructables), an ability's art field.
        const picks = freshPicks();
        const fieldValue = (o: Obj, id: string): string => { const f = kd?.fieldById.get(id); return f ? effective(o, f, 0) : ""; };
        const abilityModel = (o: Obj) => abilityArt((id) => fieldValue(o, id), picks.art, picks.model);
        /** The model the object shows (its first variation). */
        const modelOf = (o: Obj): string | null => {
          if (kind === "w3a") return abilityModel(o)?.path ?? null;
          const mf = MODEL_FIELD[kind], f = kd?.fieldById.get(mf.model);
          if (!f) return null;
          const path = modelAt(effective(o, f, 0), picks.model);
          if (!path) return null;
          const vf = mf.variations ? kd!.fieldById.get(mf.variations) : undefined;
          const variations = vf ? Number(effective(o, vf, 0)) || 1 : 1;
          return variations > 1 ? `${path.replace(/\.(mdl|mdx)$/i, "")}0` : path;
        };
        /** The look it shows, for a model that holds several (Animprops). */
        const looksOf = (o: Obj): string => {
          const f = kind === "w3u" ? kd?.fieldById.get("uani") : undefined;
          return f ? effective(o, f, 0) : "";
        };
        /** Shows the object's model with the colour and textures chosen. */
        const showPreview = (o: Obj) => {
          if (!preview) return;
          syncPicks(picks, objectKey(o));
          const num = (id: string) => { const v = fieldValue(o, id).trim(); return v === "" ? NaN : Number(v); };
          preview.setTeamColor(previewTeam(picks.team, kind === "w3u" ? num("utco") : null));
          const pick = picks.texture !== null ? { id: num("btxi") > 0 ? num("btxi") : picks.texture, path: REPLACEABLE[picks.texture] } : undefined;
          preview.setReplaceable(kind === "w3b" ? previewTextures({ texId: num("btxi"), texFile: fieldValue(o, "btxf") }, pick) : {});
          preview.show(modelOf(o), looksOf(o));
        };
        /** The preview's choices: player colour, a tree texture (destructables), an ability's art field. */
        const previewControls = (o: Obj): HTMLElement => {
          const team = h("select", { title: "Player colour of the team colour and glow textures", onchange: () => { picks.team = Number(team.value); showPreview(o); } },
            ...TEAM_COLORS.map(([name], i) => h("option", { value: String(i) }, name))) as HTMLSelectElement;
          team.value = String(previewTeam(picks.team, kind === "w3u" ? Number(fieldValue(o, "utco")) || 0 : null));
          const out: HTMLElement[] = [team];
          if (kind === "w3b") {
            const tex = h("select", { title: "Replaceable texture of the model", onchange: () => { picks.texture = tex.value === "" ? null : Number(tex.value); showPreview(o); } },
              h("option", { value: "" }, "Texture: the type's own"),
              ...Object.entries(REPLACEABLE).map(([id, path]) => h("option", { value: id }, path.split("\\").pop()!.replace(/\.blp$/i, "")))) as HTMLSelectElement;
            tex.value = picks.texture === null ? "" : String(picks.texture);
            out.push(tex);
          }
          if (kind === "w3a") {
            const shown = abilityModel(o);
            const art = h("select", { title: "Which of the ability's models to show", onchange: () => { picks.art = art.value; picks.model = 0; showPreview(o); renderDetail(); } },
              ...ABILITY_ART.map((a) => h("option", { value: a.id }, `${a.label}${abilityArt((id) => fieldValue(o, id), a.id)?.id === a.id ? "" : " (none)"}`))) as HTMLSelectElement;
            art.value = shown?.id ?? picks.art ?? ABILITY_ART[0].id;
            out.push(art);
          }
          // A model field holding a comma list: choose among its models (the first is the default).
          const listed = modelList(kind === "w3a" ? fieldValue(o, abilityModel(o)?.id ?? "") : fieldValue(o, MODEL_FIELD[kind]?.model ?? ""));
          if (listed.length > 1) {
            const model = h("select", { title: "Which model of the list to show", onchange: () => { picks.model = Number(model.value); showPreview(o); } },
              ...listed.map((p, i) => h("option", { value: String(i) }, `${i + 1}. ${p.split("\\").pop()}`))) as HTMLSelectElement;
            model.value = String(Math.min(picks.model, listed.length - 1));
            out.push(model);
          }
          return h("div.obj-preview-controls", {}, ...out);
        };
        /** Values of the shown object past the World Editor's range. */
        let overCount = 0;
        const renderDetailInner = () => {
          // Edits can change names and the clean-up count in the list too.
          dropStale();
          renderList();
          const scroll = detailEl.scrollTop;
          if (!selected) {
            detailEl.replaceChildren(h("div.muted", {}, kd ? `No ${kindInfo?.label.toLowerCase() ?? "objects"} yet — use "+ New".` : "No objects in this file."));
            return;
          }
          if (selection.size > 1) {
            renderMulti();
            detailEl.scrollTop = scroll;
            return;
          }
          const o = selected;
          const sections: (HTMLElement | null)[] = [];
          const known = new Set<Mod>();
          if (kd) {
            const levels = levelCount(o);
            const q = fieldFilter.toLowerCase();
            const byCategory = new Map<string, HTMLElement[]>();
            overCount = 0;
            for (const f of kd.fieldsFor(o.base)) {
              const lvls = f.repeat > 0 ? Array.from({ length: levels }, (_, i) => i + 1) : [0];
              for (const lv of lvls) {
                const found = findMod(o, f.id, lv);
                if (found) known.add(found.m);
                const over = overLimit(o, f, lv);
                if (over) overCount++;
                if (modifiedOnly && !found) continue;
                if (outsideOnly && !over) continue;
                if (q && !`${f.label} ${f.id}`.toLowerCase().includes(q)) continue;
                const rows = byCategory.get(f.category) ?? [];
                rows.push(fieldRow(o, f, lv, f.repeat > 0 ? levels : 1));
                byCategory.set(f.category, rows);
              }
            }
            for (const [cat, rows] of byCategory) {
              sections.push(h("section.obj-section", {},
                h("h3", {}, cat),
                h("table.obj-table", {},
                  h("thead", {}, h("tr", {}, h("th", {}, "Field"), h("th", {}, "Lvl"), h("th", {}, "Value"), h("th", {}))),
                  h("tbody", {}, ...rows)),
              ));
            }
            if (!byCategory.size) sections.push(h("div.muted", {}, outsideOnly ? "No values outside the World Editor's range or the Gameplay Constants." : modifiedOnly ? "No modified fields." : "No fields match."));
          }
          // Mods the field table didn't show: unknown fields, or levels beyond the level count.
          const other = modLists(o).flatMap((l) => l.mods).filter((m) => !known.has(m));
          sections.push(rawTable(o, other, kd ? "Other modifications" : "Modifications"));

          // The model preview stands beside the fields, not floated into them: a float pushed the first table under
          // it (a gap under its heading) and gave the tables beside it a narrower value column than those below.
          const fields = h("div.obj-fields", {}, ...sections);
          const parts: (HTMLElement | null)[] = [
            h("div.obj-detail-header", {},
              h("h2", {}, nameOf(o) || "(unnamed)"),
              h("code", {}, o.id ? `${o.id} (based on ${o.base}${baseName(o) ? ` · ${stripColors(baseName(o))}` : ""})` : o.base),
              campaignOf(o)
                ? h("span.muted.obj-campaign-note", {}, isUntouched(o)
                  ? `${o.id ? "A custom object" : "A change to a game object"} of the campaign (war3campaign.${kind}): changing a field gives this map its own override (only the changed fields); the campaign's stays.`
                  : "Overrides the campaign's object in this map: the fields set here win, the others are the campaign's. The campaign's own stays.")
                : isUntouched(o)
                  ? h("span.muted.obj-standard-note", {}, "Standard object: changing a field adds it to this map.")
                  : undefined,
              campaignOf(o) && !isUntouched(o) ? h("button", { title: "Delete key also removes the selection", onclick: removeSelection }, "Remove override") : null,
              !campaignOf(o) && !isUntouched(o) ? h("button", { title: "Delete key also removes the selection", onclick: removeSelection }, "Remove object") : null,
              campaignOf(o) ? h("button.obj-edit-in-campaign", {
                title: "Opens the campaign project (this map closes) and its Object Editor at this object: a change there reaches every chapter",
                onclick: () => void w3.commands.execute("w3.objectEditor.openInCampaign", kind, o.id ?? o.base).catch(failed),
              }, "Edit in the Campaign…") : null,
            ),
            conflictNote(o),
            kd ? h("div.obj-detail-toolbar", {},
              fieldSearch,
              h("label", {}, h("input", { type: "checkbox", checked: modifiedOnly, onchange: (e: Event) => { modifiedOnly = (e.target as HTMLInputElement).checked; renderDetail(); } }), " Modified only"),
              outsideToggle(`Outside limits${overCount ? ` (${overCount})` : ""}`),
              LEVEL_FIELD[kind] ? h("span.muted", {}, `${levelCount(o)} level${levelCount(o) === 1 ? "" : "s"}`) : null,
            ) : null,
            preview && kd ? h("div.obj-detail-body", {}, h("div.obj-preview-box", {}, (showPreview(o), preview.el), previewControls(o)), fields) : fields,
          ];
          detailEl.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
          detailEl.scrollTop = scroll;
        };

        /** Fields every selected object has, with the level count they share. */
        const commonFields = (objs: Obj[]) => {
          const sets = objs.map((o) => new Set(kd!.fieldsFor(o.base)));
          const fields = kd!.fieldsFor(objs[0].base).filter((f) => sets.every((s) => s.has(f)));
          const levels = Math.min(...objs.map(levelCount));
          return fields.flatMap((f) => (f.repeat > 0 ? Array.from({ length: levels }, (_, i) => ({ f, level: i + 1 })) : [{ f, level: 0 }]));
        };
        const ordered = () => visible.filter((o) => selection.has(o)).concat([...selection].filter((o) => !visible.includes(o)));

        /** Several objects: shared values on top, differing values below; edits apply to all. */
        const renderMulti = () => {
          const objs = ordered();
          const header = h("div.obj-detail-header", {},
            h("h2", {}, `${objs.length} objects selected`),
            h("code.obj-multi-ids", { title: objs.map((o) => `${o.id || o.base} ${nameOf(o)}`).join("\n") }, objs.map((o) => o.id || o.base).join(", ")),
            h("div.obj-toolbar-buttons", {},
              kd ? h("button", { title: "Compare the selected objects side by side", onclick: () => showDiff(objs) }, "Diff") : null,
              h("button", { title: "Delete key also removes the selection", onclick: removeSelection }, `Remove ${objs.length} objects`)));
          if (!kd) {
            detailEl.replaceChildren(header, h("div.muted", {}, "Editing several objects at once needs the game data. Select one object to edit its modifications."));
            return;
          }
          const q = fieldFilter.toLowerCase();
          const same = new Map<string, HTMLElement[]>(), diff = new Map<string, HTMLElement[]>();
          let sameCount = 0, diffCount = 0;
          for (const { f, level } of commonFields(objs)) {
            if (q && !`${f.label} ${f.id}`.toLowerCase().includes(q)) continue;
            const values = objs.map((o) => effective(o, f, level));
            const anyModified = objs.some((o) => findMod(o, f.id, level));
            if (modifiedOnly && !anyModified) continue;
            const over = objs.some((o) => overLimit(o, f, level));
            if (outsideOnly && !over) continue;
            const distinct = [...new Set(values)];
            const isSame = distinct.length === 1;
            const commit = (v: number | string) => { for (const o of objs) setValue(o, f, level, v); markDirty(objs); renderDetail(); };
            const each = (change: (old: string) => number | string) => { for (const o of objs) setValue(o, f, level, change(effective(o, f, level))); markDirty(objs); renderDetail(); };
            const row = h(`tr${anyModified ? ".modified" : ""}${over ? ".obj-over" : ""}`, {},
              h("td", { title: `${f.category} · ${f.type}` }, h("span.obj-field-label", {}, f.label), h("code", {}, f.id)),
              h("td.muted", {}, level ? String(level) : ""),
              h("td", {}, withRange(valueEditor(f.valueType, f.type, isSame ? values[0] : "", !anyModified, commit, isSame ? undefined : values, each, f.id), f, objs, level)),
              h("td", {}, anyModified
                ? h("button.icon-button", { title: "Reset all selected to their inherited values", onclick: () => { for (const o of objs) resetValue(o, f, level); markDirty(objs); renderDetail(); } }, "↺")
                : null));
            const target = isSame ? same : diff;
            if (isSame) sameCount++; else diffCount++;
            target.set(f.category, [...(target.get(f.category) ?? []), row]);
          }
          const block = (key: string, title: string, hint: string, groups: Map<string, HTMLElement[]>) => {
            const folded = foldedBlocks.has(key);
            const toggle = () => {
              if (folded) foldedBlocks.delete(key);
              else foldedBlocks.add(key);
              renderDetail();
            };
            return h("section.obj-multi-block", {},
              h("h2.obj-multi-title", { title: folded ? "Click to expand" : "Click to collapse", onclick: toggle },
                h("span.twistie", {}, folded ? "▸" : "▾"), title, h("small.muted", {}, hint)),
              ...(folded ? [] : groups.size ? [...groups].map(([cat, rows]) => h("section.obj-section", {},
                h("h3", {}, cat),
                h("table.obj-table", {}, h("tbody", {}, ...rows)))) : [h("div.muted", {}, "None.")]));
          };
          detailEl.replaceChildren(
            header,
            h("div.obj-detail-toolbar", {},
              fieldSearch,
              h("label", {}, h("input", { type: "checkbox", checked: modifiedOnly, onchange: (e: Event) => { modifiedOnly = (e.target as HTMLInputElement).checked; renderDetail(); } }), " Modified in any"),
              outsideToggle("Outside limits in any")),
            block("same", `Same in all (${sameCount})`, " — editing changes every selected object", same),
            block("different", `Different (${diffCount})`, " — a value entered here overrides all selected", diff),
          );
        };

        /** Side-by-side table of the fields whose values differ. */
        const showDiff = (objs: Obj[]) => {
          const rows: HTMLElement[] = [];
          for (const { f, level } of commonFields(objs)) {
            const values = objs.map((o) => effective(o, f, level));
            if (new Set(values).size === 1) continue;
            rows.push(h("tr", {},
              h("td.diff-field", { title: f.id }, f.label, level ? h("small.muted", {}, ` lvl ${level}`) : null),
              ...objs.map((o, i) => {
                const modified = !!findMod(o, f.id, level);
                const text = stripColors(resolveStr(values[i]) ?? values[i]);
                return h(`td${modified ? ".diff-modified" : ".diff-inherited"}`, { title: modified ? "modified" : "inherited" }, text || "—");
              })));
          }
          const close = () => overlay.remove();
          const overlay = h("div.picker-overlay", { tabindex: -1, onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(); }, onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(); } },
            h("div.picker.diff-dialog", {},
              h("div.picker-header", {},
                h("strong", {}, `Diff — ${objs.length} objects`),
                h("span.muted", {}, `${rows.length} differing fields · gold = modified, grey = inherited`),
                h("button.icon-button", { title: "Close (Esc)", onclick: close }, "×")),
              h("div.diff-scroll", {},
                rows.length
                  ? h("table.diff-table", {},
                      h("thead", {}, h("tr", {}, h("th", {}, "Field"), ...objs.map((o) => h("th", {}, h("code", {}, o.id || o.base), h("div", {}, nameOf(o)))))),
                      h("tbody", {}, ...rows))
                  : h("div.muted", {}, "All shared fields have the same values."))));
          el.append(overlay);
          overlay.focus();
        };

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
            reveal(id);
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
            if (ref !== null) wts.set(ref, name); else setValue(o, f, level, name);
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
            closed = true; stopScroll(); listSize.disconnect(); focusers.delete(doc.path); actors.delete(doc.path); if (listKeyTarget === listKeys) listKeyTarget = null; preview?.dispose(); sounds.stop(); for (const s of limitSubs) s.dispose();
            // Closed: the saved file is what there is again.
            if (liveData.get(doc.path)?.data === liveNow) { liveData.delete(doc.path); edits.fire(kind); }
          },
          watches: [WTS, ...skinWatches(paths, skinPath)],
        };
      },
    }),
  );
}
