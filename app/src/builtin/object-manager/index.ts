// Object Manager: everything the map contains and uses, by type, as a tree in
// the side bar (like the World Editor's Object Manager). Each entry shows the
// triggers that use it; double-click goes to it (object editor, terrain,
// trigger editor, sound editor, import manager).

import type { Disposable, ExtensionContext, W3Api } from "../../extensions/api";
import {
  IMPORTS_SERVICE, JASS_ENV_SERVICE, MAP_INFO_SERVICE, OBJECTS_SERVICE, SOUNDS_SERVICE, TERRAIN_SERVICE, TRIGGERS_SERVICE,
  type ImportsService, type JassEnvService, type MapInfoService, type ObjectsService, type SoundsService, type TerrainService, type TriggersService,
} from "../../extensions/services";
import { loadKind } from "../../lib/objects/metadata";
import { DueTimer, PendingWork, whileRunning } from "../../lib/settle";
import { RowCache, placeRows } from "../../lib/rowcache";
import { triggerRefs } from "../../lib/triggers/refs";
import { parseTriggerData } from "../../lib/triggers/triggerdata";
import type { TriggerFile } from "../../lib/triggers/wtg";
import { readTriggerFiles, wtgPath } from "../../lib/triggers/project";
import { readWts, StringTable } from "../../lib/formats/wts";
import { readScriptFile } from "../../lib/script/guard";
import type { MenuItem } from "../../extensions/api";
import { h } from "../../workbench/dom";
import {
  ProjectGuard, buildTree, matchSet, editCommand, editLabel, groupActions, guiWords, idsInText, mapSummary, markUnused, nodeActions, objectKinds, objectRefs, placedPath, scriptUses, triggersUsing, unusedWhy, usedIds, usedKey, wordsOf,
  type KindData, type MapContents, type Node as TreeNode, type Target,
} from "./data";
import { mentionedPathsInTurns } from "../../lib/formats/pathrefs";
import { usedImports } from "../../lib/importrefs";
import { readTogether } from "../../lib/together";
import { requireMap } from "../../lib/formats/mapdoc";
import { isFilesProject } from "../../lib/projectkind";
import { registerUsages } from "./usages";
import { registerRename } from "./rename";

const VIEW = "w3.objectManager.tree";
/** The editors whose unsaved state the rows follow (by editor id). */
const TERRAIN_EDITOR = "w3.terrainViewer", TRIGGER_EDITOR = "w3.triggerEditor", SOUND_EDITOR = "w3.soundEditor", OBJECT_EDITOR = "w3.objectEditor", IMPORT_EDITOR = "w3.importManager", INFO_EDITOR = "w3.mapInfo";
/** How long the rows wait after a change before they're built again (changes meanwhile wait with them). */
const REBUILD_DELAY = 1000;
/** The filter box redraws this long after the last key. */
const FILTER_DELAY = 150;

/** The open editors the rows take their entries from (unsaved changes included); null: the saved files. */
export interface LiveSources { terrain: TerrainService | null; triggers: TriggersService | null; sounds: SoundsService | null; objects: ObjectsService | null; imports: ImportsService | null; info: MapInfoService | null }
/** What "Unused only" lists (the filter's tooltip); each row says it again in its own "unused" mark. */
const UNUSED_FILTER = [
  "Custom objects no placed object, trigger or script uses, and no object that is used itself.",
  "Variables, regions and cameras no GUI trigger, custom script, header or map script names (udg_ / gg_rct_ / gg_cam_), and no other variable's initial value; a region with a weather effect or ambient sound is in use.",
  "Imports no object field, sound, trigger, script, map info, model texture or other file names by path.",
  "Unsaved changes count: open editors' triggers, scripts, imports and Map Properties. A word that merely looks like a name counts as use.",
].join("\n");
const KINDS: [string, string][] = [["w3u", "Units"], ["w3t", "Items"], ["w3b", "Destructables"], ["w3d", "Doodads"], ["w3a", "Abilities"], ["w3h", "Buffs"], ["w3q", "Upgrades"]];

export function activate(w3: W3Api, ctx: ExtensionContext) {
  let tree: TreeNode[] | null = null, refs = new Map<string, Set<string>>(), loading: Promise<void> | null = null, error = "";
  /** Objects using an id, and how many custom objects nothing uses. */
  let users = new Map<string, Map<string, Target>>(), unusedCount = 0;
  /** The Map Summary's rows (counts per kind), from the last build. */
  let summary: [string, string][] = [];
  /** Show only what nothing uses. */
  let unusedOnly = false;
  /** Expanded nodes by their path of labels (kept across refreshes). */
  const open = new Set<string>();
  let query = "", selected = "";
  /** The next draw scrolls the selected row into sight (set by w3.objectManager.reveal). */
  let scrollToSelected = false;

  const rootNow = () => w3.workspace.project()?.root ?? null;
  const guard = new ProjectGuard(rootNow());
  let loadingToken = 0;
  /** The saved files read for the last builds (parsed), by path: read again only after something was saved or changed
   *  on disk, so a rebuild after an edit in an editor doesn't read the whole map again. */
  let saved = new Map<string, Promise<unknown>>();
  const forgetSaved = () => { saved = new Map(); };
  /** Drops the old project's rows and state. */
  const reset = () => {
    tree = null; refs = new Map(); users = new Map(); unusedCount = 0; summary = []; error = ""; selected = ""; query = ""; loading = null; again = false; open.clear();
    forgetSaved();
    w3.views.refresh(VIEW);
  };
  /** A change came in while a build was running: build again once it's done. */
  let again = false;
  /** `force`: the user asked (Refresh); then a project the guard hasn't heard of is taken as the new one. */
  const load = (force = false) => {
    // A files project has no map: nothing is read (the container isn't shown either).
    if (!w3.workspace.project() || isFilesProject(w3.workspace.project())) return Promise.resolve();
    if (guard.stale(rootNow())) {
      // open() sets the project before its change event: that event starts the build. Without
      // it (open failed half way) only a Refresh gets here again, and starts over.
      if (!force) return Promise.resolve();
      guard.switched(rootNow());
      reset();
    }
    // Asked for while a build runs (Refresh, Map Summary): that build may predate the last edit, so the answer is the
    // next one's, which starts as the running one ends.
    if (force && loading) {
      again = true;
      return loading.then(() => loading ?? undefined);
    }
    loading ??= (async () => {
      const token = guard.begin(), root = rootNow();
      loadingToken = token;
      error = "";
      let failed = "", result: { tree: TreeNode[]; refs: Map<string, Set<string>>; users: typeof users; unusedCount: number; summary: [string, string][] } | null = null;
      try {
        const c = await contents(w3, live, saved);
        const tree = buildTree(c);
        const refs = c.triggers ? triggerRefs(c.triggers) : new Map();
        const customIds = new Set(c.custom.flatMap((k) => k.ids.map((o) => o.id)));
        const users = objectRefs(c.objects, customIds, c.nameOf);
        const mentioned = new Set(c.texts.flatMap((t) => idsInText(t, customIds)));
        const used = usedIds(customIds, (id) => mentioned.has(id) || refs.has(id), users);
        // Custom objects by their id; variables, regions, cameras and imports by their "kind:" key (data.ts usedKey).
        const unusedCount = markUnused(tree, (key) => (key.includes(":") ? !c.uses || usedKey(key, c.uses) : used.has(key)));
        result = { tree, refs, users, unusedCount, summary: mapSummary(c) };
      } catch (e) {
        failed = String((e as Error).message ?? e);
      }
      // The project changed meanwhile: its reset already started the next build.
      if (!guard.valid(token, root)) { if (loadingToken === token) loading = null; return; }
      error = failed;
      if (result) ({ tree, refs, users, unusedCount, summary } = result);
      loading = null;
      w3.views.refresh(VIEW);
      // An edit made while this build ran may not be in it.
      if (again && !disposed) { again = false; void load(); }
    })();
    return loading;
  };
  const rebuild = () => { if (loading) again = true; else void load(); };
  const rebuildTimer = new DueTimer(rebuild, REBUILD_DELAY);
  const reload = () => {
    rebuildTimer.cancel();
    if (guard.switched(rootNow())) {
      // Another project: drop the old rows at once, build the new tree without the delay.
      reset();
      void load();
      return;
    }
    // Edits come in bursts (typing, dragging, undo held down): one build after the last.
    rebuildTimer.schedule();
  };

  /** The editors' services, each once one of its editors was in front (asked for only then: getting one can start its
   *  extension). What they hold, unsaved changes included, is the rows'; their edits, undo, redo and closing rebuild them. */
  const live: LiveSources = { terrain: null, triggers: null, sounds: null, objects: null, imports: null, info: null };
  const hooked = new Map<string, Promise<void>>(), stops: Disposable[] = [];
  /** The menu's commands still running (a rename waiting for its editor): what w3.objectManager.settle waits for. */
  const actions = new PendingWork();
  let disposed = false;
  /** Resolves once the service is attached (or couldn't be had). */
  const hook = <T>(service: string, attach: (s: T) => Disposable): Promise<void> => {
    const was = hooked.get(service);
    if (was) return was;
    const p = w3.services.get<T>(service).then((s) => {
      if (disposed) return;
      stops.push(attach(s));
      reload();
    }, () => { hooked.delete(service); });
    hooked.set(service, p);
    return p;
  };
  const hookTerrain = () => hook<TerrainService>(TERRAIN_SERVICE, (t) => {
    live.terrain = t;
    // Placed objects, regions, cameras, …, and closing: everything but a change of the ground alone.
    return t.onDidEdit((what) => { if (what.objects || !what.terrain) reload(); });
  });
  const hooks: Record<string, () => void> = {
    [TERRAIN_EDITOR]: hookTerrain,
    [TRIGGER_EDITOR]: () => hook<TriggersService>(TRIGGERS_SERVICE, (s) => { live.triggers = s; return s.onDidEdit(reload); }),
    [SOUND_EDITOR]: () => hook<SoundsService>(SOUNDS_SERVICE, (s) => { live.sounds = s; return s.onDidEdit(reload); }),
    [OBJECT_EDITOR]: () => hook<ObjectsService>(OBJECTS_SERVICE, (s) => { live.objects = s; return s.onDidEdit(reload); }),
    [IMPORT_EDITOR]: () => hook<ImportsService>(IMPORTS_SERVICE, (s) => { live.imports = s; return s.onDidEdit(reload); }),
    [INFO_EDITOR]: () => hook<MapInfoService>(MAP_INFO_SERVICE, (s) => { live.info = s; return s.onDidEdit(reload); }),
  };

  const go = async (t: Target) => {
    switch (t.kind) {
      case "object": return w3.commands.execute("w3.objectEditor.open", t.ext, t.id);
      case "point": return w3.commands.execute("w3.terrain.showPoint", t.x, t.y, t.id !== undefined ? { id: t.id, editorId: t.editorId } : undefined);
      case "trigger": return w3.commands.execute("w3.triggers.reveal", t.name);
      case "variables": return w3.commands.execute("w3.triggers.variables");
      case "sounds": return w3.commands.execute("w3.sounds.open");
      case "imports": return w3.commands.execute("w3.imports.open");
    }
  };

  /** Rename Object, Delete Object and Play Sound: done by the editor that owns the entry, as it does them by hand (its
   *  questions, its undo step; the change is unsaved there). `rowsRoot`: the project the row was made for. */
  const act = async (n: TreeNode, action: "rename" | "delete" | "play", rowsRoot: string | null) => {
    const t = n.target;
    if (!guard.owns(rowsRoot, rootNow())) return;
    // A region or camera: renamed or deleted in its tab of the terrain editor.
    if (n.item && action !== "play") {
      let to: string | undefined;
      if (action === "rename") {
        to = (await w3.window.inputBox({ prompt: `Rename ${n.label}`, value: n.label }))?.trim();
        if (!to || to === n.label || !guard.owns(rowsRoot, rootNow())) return;
      }
      await w3.commands.execute("w3.terrain.groupItemAction", n.item.group, n.item.name, action, to);
      // The rows follow the terrain editor's lists, which hold the change (unsaved).
      hookTerrain();
      reload();
      return;
    }
    if (!t) return;
    // A placed object: deleted in the terrain editor's own edit path (undo there; unsaved).
    if (n.placed && action === "delete" && t.kind === "point") {
      await w3.commands.execute("w3.terrain.deletePlaced", t.x, t.y, { id: t.id, editorId: t.editorId });
      hookTerrain();
      reload();
      return;
    }
    // An import: Change path (and its Update references question) or Remove (undoable) in the Import Manager.
    if (t.kind === "imports") {
      if (!t.path) return;
      if (action === "rename") {
        const to = (await w3.window.inputBox({ prompt: `New path for ${t.path}`, value: t.path }))?.trim();
        if (!to || to === t.path || !guard.owns(rowsRoot, rootNow())) return;
        await w3.commands.execute("w3.imports.renamePath", t.path, to);
      } else if (action === "delete") await w3.commands.execute("w3.imports.removePath", t.path);
      forgetSaved();
      reload();
      return;
    }
    if (action === "play") { if (t.kind === "sounds" && t.file) await w3.commands.execute("w3.sounds.play", t.file); return; }
    let to: string | undefined;
    if (action === "rename") {
      to = (await w3.window.inputBox({ prompt: `Rename ${n.label}`, value: n.label }))?.trim();
      // Another project opened during the question: its rows aren't these.
      if (!to || to === n.label || !guard.owns(rowsRoot, rootNow())) return;
    }
    let editor: string | null = null;
    switch (t.kind) {
      case "object": await w3.commands.execute("w3.objectEditor.objectAction", t.ext, t.id, action, to); editor = OBJECT_EDITOR; break;
      case "trigger": await w3.commands.execute("w3.triggers.itemAction", "trigger", t.name, action, to); editor = TRIGGER_EDITOR; break;
      case "variables": if (t.name) { await w3.commands.execute("w3.triggers.itemAction", "variable", t.name, action, to); editor = TRIGGER_EDITOR; } break;
      case "sounds": if (t.name) { await w3.commands.execute("w3.sounds.soundAction", t.name, action, to); editor = SOUND_EDITOR; } break;
    }
    // The rows follow that editor, which holds the change (unsaved); its edits rebuild them from now on.
    if (editor) { hooks[editor](); reload(); }
  };
  /** The entry's menu: the World Editor's Object Manager commands that fit it; a group's Expand or Collapse and the
   *  editor of its entries. `toggle` opens or closes the row; `filtering`: a filter opened the groups (no toggle then). */
  const menuFor = (n: TreeNode, rowsRoot: string | null, isOpen: boolean, filtering: boolean, toggle: () => void): MenuItem[] => {
    const a = nodeActions(n);
    const run = (f: () => Promise<unknown>) => () => { actions.track(f()).catch((e) => w3.window.showError(String((e as Error).message ?? e))); };
    const items: MenuItem[] = [];
    for (const g of groupActions(n, isOpen, filtering)) {
      if ("toggle" in g) items.push({ label: g.label, run: toggle });
      else items.push({ label: g.label, run: run(async () => { if (guard.owns(rowsRoot, rootNow())) await w3.commands.execute(g.opens.command, ...g.opens.args); }) });
    }
    if (items.length && (a.edit || a.rename || a.remove)) items.push("-");
    if (a.edit) items.push({ label: editLabel(n), run: run(async () => { if (!guard.owns(rowsRoot, rootNow())) return; const sel = editCommand(n); if (sel) await w3.commands.execute(sel.command, ...sel.args); else if (n.target) await go(n.target); }) });
    const imp = n.target?.kind === "imports";
    if (a.rename) items.push({ label: imp ? "Change Import Path…" : "Rename Object…", run: run(() => act(n, "rename", rowsRoot)) });
    if (a.remove) items.push({ label: imp ? "Remove Import" : "Delete Object", run: run(() => act(n, "delete", rowsRoot)) });
    const t = n.target;
    const subject = t?.kind === "object" ? { kind: "object", id: t.id } : t?.kind === "variables" && t.name ? { kind: "variable", name: t.name } : t?.kind === "imports" && t.path ? { kind: "import", path: t.path } : null;
    if (subject) items.push({ label: "Find Usages", run: run(() => w3.commands.execute("w3.usages.findFor", subject)) });
    if (t?.kind === "object" && (t.ext === "w3u" || t.ext === "w3q")) items.push({ label: "Show in Tech Tree", run: run(() => w3.commands.execute("w3.techTree.show", { kind: "object", id: t.id })) });
    // Across the map, in the files (rename.ts): every reference follows.
    if (t?.kind === "object" && n.custom === true) items.push({ label: "Change Object Id…", run: run(() => w3.commands.execute("w3.usages.changeObjectId", t.id)) });
    if (t?.kind === "variables" && t.name) items.push({ label: "Rename Variable…", run: run(() => w3.commands.execute("w3.usages.renameVariable", t.name)) });
    if (a.play) items.push("-", { label: "Play Sound", run: run(() => act(n, "play", rowsRoot)) });
    return items;
  };

  const usagesView = registerUsages(w3, () => contents(w3, live, saved));
  ctx.subscriptions.push(
    w3.commands.register("w3.objectManager.refresh", () => load(true)),
    usagesView,
    registerRename(w3, usagesView.preview),
    // Part of the workbench's settled(): the menu's commands ended, a rebuild still due after an edit done now, and the
    // builds running (with the one a change during a build starts) ended.
    w3.commands.register("w3.objectManager.settle", async () => {
      await actions.idle();
      rebuildTimer.runNow();
      await whileRunning(() => loading);
    }),
    // The Map Summary's rows (also shown by the view's button), after a build of the open project.
    w3.commands.register("w3.objectManager.summary", async () => {
      await load(true);
      return summary;
    }),
    // View In Object Manager (the terrain editor's F1, as the World Editor's): the placed object's row, its groups opened,
    // selected and scrolled to, the view shown. `ref` is { id, editorId, x, y }; false when no row is it.
    w3.commands.register("w3.objectManager.reveal", async (ref?: { id?: unknown; editorId?: unknown; x?: unknown; y?: unknown }) => {
      if (typeof ref?.x !== "number" || typeof ref.y !== "number") throw new Error("w3.objectManager.reveal takes { id, editorId, x, y } of a placed object.");
      const want = { id: typeof ref.id === "string" ? ref.id : undefined, editorId: typeof ref.editorId === "number" ? ref.editorId : undefined, x: ref.x, y: ref.y };
      const root = rootNow();
      // The rows follow the open terrain editor (where the object may be unsaved) from now on.
      if (root) await hookTerrain();
      await load(true);
      // Another project opened meanwhile: the object was the old one's.
      if (rootNow() !== root || !tree) return false;
      const path = placedPath(tree, want);
      if (!path) return false;
      query = ""; unusedOnly = false;
      for (const key of path.slice(0, -1)) open.add(key);
      selected = path[path.length - 1];
      scrollToSelected = true;
      await w3.views.show("objectManager");
      w3.views.refresh(VIEW);
      return true;
    }),
    // A saved or changed file is read again (listeners run in order: forgotten before the rebuild is due).
    w3.workspace.onDidChange(() => { forgetSaved(); reload(); }),
    w3.workspace.onDidSave(() => { forgetSaved(); reload(); }),
    // Placed objects, regions, cameras, triggers, variables, sounds and custom objects come from the open editors
    // (unsaved changes included): a Delete Object, Rename Object or undo there changes the rows, and so does closing one
    // (the saved files are what there is then: each editor's service tells of that too).
    w3.editors.onDidChangeActive((active) => { if (active) hooks[active.editor]?.(); }),
    w3.views.register(VIEW, {
      render(el) {
        if (!w3.workspace.project()) { el.append(h("div.view-empty", {}, "Open or import a project to see its objects.")); return; }
        if (!tree && !error) { el.append(h("div.view-empty", {}, "Reading the map…"), h("button", { onclick: () => void load(true) }, "Refresh")); void load(); return; }
        let drawTimer: DueTimer | undefined;
        const search = h("input.om-search", { type: "search", placeholder: "Filter", value: query,
          oninput: () => { query = search.value; drawTimer?.schedule(); } });
        const rows = h("div.tree.om-tree");
        const rowsRoot = rootNow();
        const info = h("div.om-info");
        const q = () => query.trim().toLowerCase();
        const filtering = () => !!q() || unusedOnly;
        // One match set per query (and per tree), kept across clicks.
        let kept: { tree: TreeNode[] | null; q: string; unusedOnly: boolean; set: Set<TreeNode> } | undefined;
        const matching = (): Set<TreeNode> => {
          if (!kept || kept.tree !== tree || kept.q !== q() || kept.unusedOnly !== unusedOnly) kept = { tree, q: q(), unusedOnly, set: matchSet(tree ?? [], query, unusedOnly) };
          return kept.set;
        };
        // Built rows, kept by entry: a click or a filter key builds only the rows whose look changed.
        const cache = new RowCache<HTMLElement, TreeNode>();
        let rowOf = new Map<string, HTMLElement>();
        const setActive = () => { for (const [k, r] of rowOf) r.classList.toggle("active", k === selected); };
        const draw = () => {
          const out: HTMLElement[] = [];
          const keys = new Map<string, HTMLElement>();
          const matched = filtering() ? matching() : null;
          const walk = (nodes: TreeNode[], depth: number, path: string) => {
            for (const n of nodes) {
              if (matched && !matched.has(n)) continue;
              const key = `${path}/${n.label}`;
              const kids = n.children ?? [];
              // While filtering, groups open by themselves.
              const isOpen = open.has(key) || (filtering() && kids.length > 0 && depth < 2);
              const used = n.ref ? refs.get(n.ref)?.size ?? 0 : 0;
              const isFiltering = filtering();
              const why = n.unused ? unusedWhy(n, users.has(n.ref ?? "")) : "";
              const row = cache.get(n, JSON.stringify([key, depth, isOpen, isFiltering, used, !!n.unused, why]), () => h("div.tree-row.om-row", {
                style: { paddingLeft: `${6 + depth * 14}px` }, title: n.detail ?? "",
                onclick: () => {
                  selected = key;
                  // While filtering the groups are open by themselves: a click there would flip a state nobody sees.
                  if (kids.length && !isFiltering) { if (open.has(key)) open.delete(key); else open.add(key); draw(); } else setActive();
                  showInfo(n);
                },
                ondblclick: () => { if (n.target && guard.owns(rowsRoot, rootNow())) void go(n.target).catch((e) => w3.window.showError(String(e))); },
                oncontextmenu: (e: MouseEvent) => {
                  e.preventDefault();
                  selected = key;
                  showInfo(n);
                  setActive();
                  const items = menuFor(n, rowsRoot, isOpen, isFiltering, () => { if (open.has(key)) open.delete(key); else open.add(key); draw(); });
                  if (items.length) w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, items);
                },
              },
              h("span.tree-icon", {}, kids.length ? (isOpen ? "▾" : "▸") : ""),
              h("span.tree-label", {}, n.label),
              n.detail ? h("span.om-detail", {}, n.detail) : null,
              n.unused ? h("span.om-unused", { title: why }, "unused") : null,
              used ? h("span.om-used", { title: "Triggers using it" }, `ϟ${used}`) : null));
              out.push(row);
              keys.set(key, row);
              if (kids.length && isOpen) walk(kids, depth + 1, key);
            }
          };
          walk(tree ?? [], 0, "");
          rowOf = keys;
          placeRows(rows, out);
          setActive();
          if (scrollToSelected) {
            scrollToSelected = false;
            const row = rows.querySelector<HTMLElement>(".om-row.active");
            // After the view is in the page, so there is something to scroll.
            if (row) requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
          }
        };
        /** The selected entry: what it is and the triggers that use it (click to open). */
        const showInfo = (n: TreeNode) => {
          const inTriggers = triggersUsing(refs, n);
          const inObjects = n.ref ? [...(users.get(n.ref) ?? [])].sort((a, b) => a[0].localeCompare(b[0])) : [];
          const parts = [h("div.om-info-title", {}, n.label),
            n.detail ? h("div.muted", {}, n.detail) : null,
            ...(n.ref ? [h("div.om-info-sub", {}, inTriggers.length ? `Used in ${inTriggers.length} trigger${inTriggers.length === 1 ? "" : "s"}:` : "Not used in triggers."),
              ...inTriggers.map((t) => h("div.om-trigger", { onclick: () => void w3.commands.execute("w3.triggers.reveal", t) }, `ϟ ${t}`))] : []),
            ...(inObjects.length ? [h("div.om-info-sub", {}, `Used by ${inObjects.length} object${inObjects.length === 1 ? "" : "s"}:`),
              ...inObjects.map(([label, target]) => h("div.om-trigger", { onclick: () => void go(target).catch((e) => w3.window.showError(String(e))) }, label))] : []),
            n.target ? h("div.muted.om-hint", {}, "Double-click the entry to go to it.") : null];
          info.replaceChildren(...parts.filter((x): x is HTMLDivElement => x !== null));
        };
        /** The Map Summary in the info pane: counts per kind, as the World Editor's. */
        const showSummary = () => {
          selected = "";
          draw();
          info.replaceChildren(h("div.om-info-title", {}, "Map Summary"),
            h("table.om-summary", {}, h("tbody", {}, ...summary.map(([label, value]) => h("tr", {}, h("td", {}, label), h("td.om-summary-value", {}, value))))));
        };
        draw();
        drawTimer = new DueTimer(draw, FILTER_DELAY);
        const unusedBox = h("input", { type: "checkbox", checked: unusedOnly, onchange: () => { unusedOnly = unusedBox.checked; draw(); } });
        el.append(h("div.om-view", {}, h("div.om-toolbar", {}, search,
          h("button.icon-button.om-summary-button", { title: "Map Summary: what the map holds, counted per kind", onclick: showSummary }, "Σ"),
          h("button.icon-button", { title: "Refresh", onclick: () => void load(true) }, "⟳")),
          h("label.om-filter", { title: UNUSED_FILTER }, unusedBox, ` Unused only (${unusedCount})`),
          error ? h("div.view-empty", {}, `Couldn't read the map: ${error}`) : null, rows, info));
      },
    }),
    { dispose: () => { disposed = true; rebuildTimer.cancel(); for (const s of stops.splice(0)) s.dispose(); } },
  );
}

/** Reads the map's contents and the game's object data for names and kinds: what an open editor holds (`live`, unsaved
 *  changes included) where one is open, else the saved files (JSON forms; parsed ones kept in `saved` until it's
 *  replaced, which happens when something is saved or changes on disk). */
export async function contents(w3: W3Api, live: LiveSources, saved: Map<string, Promise<unknown>>): Promise<MapContents> {
  const root = requireMap(w3).root;
  const cached = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    let p = saved.get(key) as Promise<T> | undefined;
    if (!p) saved.set(key, (p = read()));
    return p;
  };
  const json = <T>(name: string): Promise<T | null> => cached(name, async () => {
    const text = await w3.workspace.readText(`map/${name}.json`).catch(() => null)
      ?? await w3.backend.invoke<string>("codec_decode", { root, path: `map/${name}` }).catch(() => null);
    return text ? JSON.parse(text) as T : null;
  });
  const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
  // Every kind's game tables asked at once, as background reads: a map opening while this view is
  // built goes first.
  const kindData = new Map(KINDS.map(([ext]) => [ext, loadKind(w3, ext, { background: true }).catch(() => null)]));
  // With the Skin file's fields and objects (names, art live there in Reforged maps), as the Object Editor shows them.
  // The kinds' files are read together.
  const savedKinds = await readTogether(KINDS.map(([ext]) => ext), (ext) => cached(`kind:${ext}`, () => (objects ? objects.savedObjects(ext).catch(() => null) : json<KindData>(`war3map.${ext}`))) as Promise<KindData | null>);
  const wtg = wtgPath(w3.workspace.files());
  const savedRead = wtg
    ? await cached(`wtg:${wtg}`, () => readTriggerFiles(w3.workspace, wtg, async () => parseTriggerData(await w3.game.readText("UI\\TriggerData.txt", { background: true }))).then((r) => ({ file: r.file, custom: r.custom }), () => null))
    : null;
  const savedTriggers = savedRead?.file ?? null;
  const imp = await json<{ files: { path: string }[] }>("war3map.imp");
  // The open editors' (unsaved) import list and map info, taken together with the other live parts below.
  const jass = live.triggers?.liveTriggers() ? await w3.services.get<JassEnvService>(JASS_ENV_SERVICE).catch(() => null) : null;
  const liveScript = jass ? await jass.liveScript().catch(() => null) : null;
  // A script that is there but can't be read is not "no script": nothing is called unused then (script null).
  const hasScript = w3.workspace.files().some((f) => /^map\/war3map\.(j|lua)$/i.test(f.path));
  const scriptRead = await cached("script", () => readScriptFile(w3.workspace, "map/war3map.j").catch(() => readScriptFile(w3.workspace, "map/war3map.lua")).catch(() => (hasScript ? null : "")));
  const script = scriptRead ?? "";
  const savedW3i = await json<{ name?: string; playableWidth?: number; playableHeight?: number; tileset?: string }>("war3map.w3i");
  const strings = await cached("wts", async () => new StringTable(await readWts(w3.workspace, "map/war3map.wts").catch(() => "")));
  const savedUnits = await json<{ units: MapContents["units"] }>("war3mapUnits.doo");
  const savedDoodads = await json<{ doodads: MapContents["doodads"]; specials?: unknown }>("war3map.doo");
  const savedRegions = await json<{ regions: MapContents["regions"] }>("war3map.w3r");
  const savedCameras = await json<{ cameras: MapContents["cameras"] }>("war3map.w3c");
  const savedSounds = await json<{ sounds: MapContents["sounds"] }>("war3map.w3s");
  const kds = new Map<string, Awaited<ReturnType<typeof loadKind>> | null>();
  for (const [ext] of KINDS) kds.set(ext, await kindData.get(ext)!);
  // Regions and cameras as the open terrain editor's tabs hold them (a Delete Object there is unsaved).
  const lists = await live.terrain?.listedObjects().catch(() => null);

  // From here on what the open editors hold, taken together (nothing else runs in between), else the saved files.
  const w3i = (live.info?.liveInfo(root) as typeof savedW3i | null | undefined) ?? savedW3i;
  const liveImports = live.imports?.liveImports(root) ?? null;
  const liveCustom = live.triggers?.liveCustom() ?? null;
  const placed = live.terrain?.placedObjects() ?? null;
  const units = [...((placed?.units as MapContents["units"] | null | undefined) ?? savedUnits?.units ?? [])];
  const doodads = [...((placed?.doodads as MapContents["doodads"] | null | undefined) ?? savedDoodads?.doodads ?? [])];
  const triggers: TriggerFile | null = live.triggers?.liveTriggers() ?? savedTriggers;
  const sounds = [...((live.sounds?.liveSounds() as MapContents["sounds"] | null | undefined) ?? savedSounds?.sounds ?? [])];
  const { custom, objects: objectData, names: editorNames } = objectKinds(KINDS, savedKinds, live.objects?.liveObjects() ?? new Map());
  // Kinds: game ids plus the map's custom ids per object type.
  const kindIds = new Map(custom.map((k) => [k.ext, new Set([...(kds.get(k.ext)?.baseIds ?? []), ...k.ids.map((o) => o.id)])]));
  const kindOf = (id: string) => (kindIds.get("w3t")?.has(id) ? "w3t" : kindIds.get("w3b")?.has(id) ? "w3b" : kindIds.get("w3u")?.has(id) ? "w3u" : "w3d");
  const texts = [script, JSON.stringify(units), JSON.stringify(doodads), JSON.stringify(w3i)];
  // What variables, regions and cameras are named by: the saved script and custom texts (their words kept with the
  // files read), the open Trigger Editor's GUI triggers. Unreadable triggers or script: unknown, nothing is unused.
  const unreadableTriggers = !!wtg && !savedRead;
  const customWords = (c: { header?: string | null; texts: (string | null | undefined)[] } | null | undefined) => (c ? wordsOf([c.header ?? "", ...c.texts.map((t) => t ?? "")].join("\n")) : undefined);
  // The saved script's and custom texts' words are kept with the files read; the open Trigger Editor's texts, and the
  // script generated from its state (unless vJASS: the saved, compiled script holds more), are looked at afresh.
  const savedScriptWords = await cached("words:script", async () => wordsOf(scriptUses(script)));
  const savedCustomWords = await cached(`words:custom:${wtg}`, async () => customWords(savedRead?.custom) ?? new Set<string>());
  const textWords = new Set(liveScript && !liveScript.vjass ? wordsOf(scriptUses(liveScript.text)) : savedScriptWords);
  for (const w of (liveCustom ? customWords(liveCustom) : savedCustomWords) ?? []) textWords.add(w);
  const words = scriptRead === null || unreadableTriggers ? null : guiWords(triggers, textWords);
  const importPaths = liveImports ?? (imp?.files ?? []).map((f) => f.path);
  let importsUsed: Set<string> | null = null;
  if (importPaths.length) {
    try {
      const files = await cached(`imports-used:${importPaths.join("|")}`, () => usedImports(w3, importPaths));
      const mentions = [JSON.stringify(objectData), JSON.stringify(sounds), JSON.stringify(triggers), ...texts, ...(liveScript ? [liveScript.text] : []), ...(liveCustom ? [JSON.stringify(liveCustom)] : [])];
      importsUsed = new Set(files);
      for (const t of mentions) for (const p of await mentionedPathsInTurns(t, importPaths.filter((x) => !importsUsed!.has(x)))) importsUsed.add(p);
      importsUsed = new Set([...importsUsed].map((p) => p.toLowerCase()));
    } catch { importsUsed = null; }
  }

  // Names of every id shown (looked up once); a custom object's name as its open Object Editor shows it.
  const ids = new Set<string>([...units.map((u) => u.id), ...doodads.map((d) => d.id), ...custom.flatMap((k) => k.ids.map((o) => o.id))]);
  const names = new Map<string, string>();
  await Promise.all([...ids].filter((id) => !editorNames.has(id)).map(async (id) => { const n = await objects?.name(id).catch(() => undefined); if (n) names.set(id, n); }));
  for (const [id, n] of editorNames) names.set(id, n);
  return {
    info: w3i ? { name: strings.resolve(String(w3i.name ?? "")), playableWidth: Number(w3i.playableWidth ?? 0), playableHeight: Number(w3i.playableHeight ?? 0), tileset: String(w3i.tileset ?? "") } : null,
    units, doodads, kindOf, nameOf: (id) => names.get(id) ?? id, custom,
    // As saved (the terrain editor hands out its placed units and doodads, not the special doodads its cliffs keep).
    specials: Array.isArray(savedDoodads?.specials) ? savedDoodads.specials as MapContents["specials"] : undefined,
    regions: (lists?.regions as MapContents["regions"] | null | undefined) ?? savedRegions?.regions ?? [],
    cameras: (lists?.cameras as MapContents["cameras"] | null | undefined) ?? savedCameras?.cameras ?? [],
    sounds, triggers, imports: importPaths, objects: objectData,
    itemTables: (w3i as { itemTables?: unknown } | null | undefined)?.itemTables,
    mapInfo: w3i,
    customText: liveCustom ?? savedRead?.custom ?? null,
    // Item drops of placed objects and the map's item tables and techtree name ids too.
    texts,
    uses: { words, imports: importPaths.length ? importsUsed : new Set() },
  };
}
