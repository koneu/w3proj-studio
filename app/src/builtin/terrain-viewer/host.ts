// What the terrain viewer's parts share across its open editors (one per extension activation): the tool groups'
// registry, the rebuilds of the derived files, the open terrain editors by document path and the ways to reach them
// (liveEditor, terrainDoc), the views lost to a GPU reset, and the view the last editor closed with. index.ts makes it
// once; the commands (projectcommands.ts, editorcommands.ts), the AI tools (mcptools.ts) and each terrain editor
// (editor.ts) take it.

import { deriveFromProject } from "./derive";
import { readFile, savedObjects } from "./projectfiles";
import { type PlacedRef } from "../../lib/terrain/pickmatch";
import type { EditorDocument, ExtensionContext, W3Api } from "../../extensions/api";
import { TerrainToolRegistry } from "./toolhost";
import { Emitter } from "../../workbench/dom";
import { type InPlaceHost } from "./inplace";
import { RebuildJobs } from "./rebuildjob";
import { AREA_COMMAND, FACE_COMMAND, MOUSE_CONTROLS } from "./selectionkeys";
import { type TerrainView } from "../../extensions/services";
import { openHeadlessTerrainDoc, type McpTerrainDoc } from "./headlessdoc";
import { projectTerrain, type OpenedEditor, type RebuildFrom } from "./editorshare";

/** How long a tool waits for the terrain editor it opened to start (liveEditor). */
const LIVE_EDITOR_MS = 20_000;
/** What an edit is refused with while its terrain editor's 3D view is lost (a GPU reset). */
export const VIEW_LOST = "The terrain editor's 3D view stopped (the graphics device was reset): nothing is edited there until it comes back. Saving works; if it doesn't come back, save, then reopen the editor.";

export interface TerrainHost {
  readonly w3: W3Api;
  readonly toolGroups: TerrainToolRegistry;
  /** The rebuilds of pathing, shadows and the minimap (rebuildjob.ts). */
  readonly rebuilds: RebuildJobs<RebuildFrom>;
  /** The rebuilds in a row: one at a time, as they all write the same files. */
  readonly rebuilding: Pick<RebuildJobs<RebuildFrom>["queue"], "run" | "runWithin">;
  /** After the edits stop: pathing, shadows and the minimap, in the background, from the state `from` gives. */
  rebuildSoon(from: () => RebuildFrom): void;
  /** The derived files of project `key` made from its saved files (no editor is opened), in the rebuilds' turn. */
  deriveSaved(key: string, path: string, from: RebuildFrom): Promise<void>;
  /** Shows that a rebuild failed; the error to throw. */
  rebuildFailed(why: unknown): Error;
  /** The open terrain editors by document path: a game map's read-only one is another entry. */
  readonly openedBy: Map<string, OpenedEditor>;
  /** The terrain editors' tabs by document path, whose editor a resize makes again in place (inplace.ts). */
  readonly inPlace: Map<string, InPlaceHost>;
  /** An editor was listed in openedBy (by its document path): what liveEditor waits for. */
  readonly listed: Emitter<string>;
  /** The map's files were rewritten at another size: the editor of `path` is made again in its tab, or opened. */
  rebuildEditor(path: string): Promise<void>;
  /** The graphics mode set (game.graphicsMode): the art a terrain editor reads when it opens. */
  artMode(): string;
  /** Another graphics mode was chosen: the terrain editor of `path` opens again in its tab. */
  reopenForArt(path: string): Promise<void>;
  /** Terrain editors (by document path) whose 3D view is lost (a GPU reset): nothing is edited there until it comes back. */
  readonly lostViews: Set<string>;
  /** Throws VIEW_LOST when the editor of `path` has lost its 3D view. */
  refuseLostView(path: string | null | undefined): void;
  /** The editor of the project's own terrain, which is the only one that writes into the project. */
  ownEditor(): OpenedEditor | null;
  /** The open editor of one of the project's terrain files. */
  editorOf(path: string | null): OpenedEditor | null;
  /** The editor of the project's terrain (or of `path`), opened if need be, with its objects in place. */
  liveEditor(use?: "edit" | "read", path?: string): Promise<OpenedEditor>;
  /** The project's terrain for an AI tool: its open editor's, else read from the files (headlessdoc.ts). */
  terrainDoc(use?: "edit" | "read"): Promise<McpTerrainDoc>;
  /** The view when a terrain editor last closed: an edit from elsewhere (a new map size, an undone resize) reopens it.
   *  Its camera and the selected objects (found again by id and creation number, else spot) come back. Closing the
   *  project ends what this session carries: its reopen takes the camera stored with its tabs (viewState). */
  lastView: { key: string; view: TerrainView; selection: PlacedRef[] } | null;
  /** The key that turns the selection toward the pointer now (Shift+T by default), for hints. */
  faceKey(): string;
  /** `text` with the area key put in (as {key}) when one is bound, else "". */
  withAreaKey(text: string): string;
  /** The camera's mouse buttons now, for the hint under the view. */
  cameraHelp(): string;
}

export function createTerrainHost(w3: W3Api, ctx: ExtensionContext): TerrainHost {
  /** The key that turns the selection toward the pointer now (Shift+T by default), for hints. */
  const faceKey = () => w3.keybindings.labelFor(FACE_COMMAND) ?? "no key";
  /** The key held for an area of ground, for hints: none by default, since a drag with A held is the World Editor's
   *  plain box select of objects (we-drive, verify round 3, 2026-11-13); the Select tab's Area button selects ground. */
  const areaKeyName = () => w3.keybindings.labelFor(AREA_COMMAND);
  /** `text` with the area key put in (as {key}) when one is bound, else "". */
  const withAreaKey = (text: string) => { const key = areaKeyName(); return key ? text.replace("{key}", key) : ""; };
  /** The camera's mouse buttons now, for the hint under the view (the keys are the World Editor's by default). */
  const cameraHelp = () => {
    const drag = (id: string) => { const k = w3.keybindings.labelFor(id); return k ? `${k} drag or ` : ""; };
    return ` · ${drag(MOUSE_CONTROLS.translate)}arrow keys (Shift: faster): pan · ${drag(MOUSE_CONTROLS.rotate)}Ctrl+Left/Right: rotate · ${drag(MOUSE_CONTROLS.zoom)}Wheel or Ctrl+Up/Down: zoom · ${drag(MOUSE_CONTROLS.clip)}Ctrl+Wheel: far clipping`;
  };
  const toolGroups = new TerrainToolRegistry(() => w3.commands.execute("w3.terrain.open").then(() => undefined));
  /** Nearly always a burst of edits: the derived files wait for the last of them. */
  const REBUILD_DELAY = 3000;
  /** After the edits stop: pathing, shadows and the minimap, in the background. `from` is the
   *  state before the first edit: shadows are updated from there. */
  const rebuildSoon = (from: () => RebuildFrom) => rebuilds.soon(from);
  /** The rebuilds in a row: one at a time, as they all write the same files (the shadow map is read and written back).
   *  A terrain editor's save updates them in this turn too. */
  const rebuilding = { run: <R,>(job: () => Promise<R>) => rebuilds.queue.run(job), runWithin: <R,>(job: () => Promise<R>, ms: number) => rebuilds.queue.runWithin(job, ms) };
  const rebuildFailed = (why: unknown) => {
    const text = `Pathing, shadows and the minimap weren't rebuilt: ${why instanceof Error ? why.message : String(why)}`;
    w3.window.showError(text);
    return new Error(text);
  };
  /** The derived files of project `key` made from its saved files (no editor is opened), in the rebuilds' turn. */
  const deriveSaved = async (key: string, path: string, from: RebuildFrom) => {
    const doc = { path } as EditorDocument;
    await deriveFromProject(w3, {
      terrainPath: path,
      from,
      objects: () => savedObjects(w3),
      read: (p) => readFile(w3, doc, p),
      groups: toolGroups.all(),
      // Another project opened meanwhile: nothing of this one's is written into it.
      stillOpen: () => w3.workspace.project()?.root === key,
    }).catch((e) => { throw rebuildFailed(e); });
  };
  const rebuilds = new RebuildJobs<RebuildFrom>({
    project: () => w3.workspace.project()?.root,
    editorRoot: () => ownEditor()?.root ?? null,
    terrainPath: () => projectTerrain(w3),
    deriveOpen: (from) => ownEditor()!.derive(from).catch((e) => { throw rebuildFailed(e); }),
    deriveSaved,
    delayMs: REBUILD_DELAY,
  });
  ctx.subscriptions.push({ dispose: () => rebuilds.stopTimer() });

  /** The open terrain editors by document path: a game map's read-only one is another entry. */
  const openedBy = new Map<string, OpenedEditor>();
  /** The terrain editors' tabs by document path, whose editor a resize makes again in place (inplace.ts). */
  const inPlace = new Map<string, InPlaceHost>();
  /** The map's files were rewritten at another size: the editor of `path` is made again in its tab, or opened when none
   *  is (as before a resize, which opened it). */
  const rebuildEditor = async (path: string) => {
    const host = inPlace.get(path);
    if (host && !host.disposed) await host.rebuild();
    else await w3.editors.open(path, "w3.terrainViewer");
  };
  /** The graphics mode set (game.graphicsMode): the art a terrain editor reads when it opens. */
  const artMode = () => w3.settings.get<string>("game.graphicsMode") ?? "hd";
  /** Another graphics mode was chosen: a terrain editor shows the art of the one it opened with (models, ground,
   *  cliffs, water, the picture's tone), so it opens again in its tab; its camera and selection stay (lastView).
   *  One with unsaved edits stays as it is, since opening reads the terrain from disk: saving it first is offered. */
  const reopenForArt = async (path: string) => {
    if (!(await w3.editors.reopen(path, "w3.terrainViewer"))) return;
    const name = path.split(/[/:]/).pop();
    const SAVE = "Save and Reopen";
    const pick = await w3.window.showInfo(`${name} has unsaved edits, so it still shows the graphics mode it was opened in. Save it to see the new one.`, SAVE);
    if (pick !== SAVE) return;
    await w3.editors.save(path);
    await w3.editors.reopen(path, "w3.terrainViewer");
  };
  /** Terrain editors (by document path) whose 3D view is lost (a GPU reset): nothing is edited there until the view
   *  comes back (or it is opened again), so no edit lands on a view that isn't drawn. Saving still works. */
  const lostViews = new Set<string>();
  const refuseLostView = (path: string | null | undefined) => { if (path && lostViews.has(path)) throw new Error(VIEW_LOST); };
  /** The editor of the project's own terrain, which is the only one that writes into the project. */
  const ownEditor = () => editorOf(projectTerrain(w3));
  /** The open editor of one of the project's terrain files. */
  const editorOf = (path: string | null) => {
    const found = path ? openedBy.get(path) : undefined;
    return found && found.root === w3.workspace.project()?.root ? found : null;
  };
  /** An editor was listed in openedBy (by its document path): what liveEditor waits for. */
  const listed = new Emitter<string>();
  /** Resolves once another editor is listed, or after `ms`. */
  const whenListed = (ms: number) => new Promise<void>((done) => {
    const finish = () => { clearTimeout(timer); sub.dispose(); done(); };
    const timer = setTimeout(finish, Math.max(0, ms));
    const sub = listed.on(finish);
  });
  /** The editor of the project's terrain, opened if need be, with its objects in place (an edit reopens it, so it can
   *  take a moment). With `path`, that terrain file's editor (one of the project's, see pictureTarget) instead. For an
   *  edit (the default) it is refused while its 3D view is lost. */
  const liveEditor = async (use: "edit" | "read" = "edit", path?: string) => {
    if (path) await w3.editors.open(path, "w3.terrainViewer");
    else await w3.commands.execute("w3.terrain.open");
    const find = () => (path ? editorOf(path) : ownEditor());
    const until = Date.now() + LIVE_EDITOR_MS;
    while (Date.now() < until) {
      const editor = find();
      if (editor) {
        await editor.ready();
        // Taking a change in place can end in reopening: then it's the next one's turn.
        if (find() === editor) {
          if (use === "edit") {
            refuseLostView(path ?? projectTerrain(w3));
            if (editor.locked) throw new Error(editor.locked);
          }
          return editor;
        }
      } else {
        // Woken when an editor is listed; looked for again after a second all the same, as the project's terrain
        // file may only be known once its files are listed.
        await whenListed(Math.min(1000, until - Date.now()));
      }
    }
    throw new Error("The terrain editor couldn't start (see its tab).");
  };
  const terrainDoc = async (use: "edit" | "read" = "edit"): Promise<McpTerrainDoc> => {
    for (;;) {
      const editor = ownEditor();
      if (!editor) break;
      await editor.ready();
      if (ownEditor() !== editor) continue;
      if (use === "edit") {
        refuseLostView(projectTerrain(w3));
        if (editor.locked) throw new Error(editor.locked);
      }
      // Where there is room isn't told, and nothing placed by it, while a file it depends on can't be read.
      const { objects } = editor.handle;
      const roomRead = async () => {
        const problems = await editor.roomProblems();
        if (problems.length) throw new Error(problems.join("; "));
      };
      return {
        terrain: editor.handle.terrain,
        locked: editor.locked,
        partial: editor.partial,
        tilesets: () => editor.handle.tilesets(),
        gameCliffTypes: async () => editor.handle.gameCliffTypes(),
        derive: (before) => editor.derive(before),
        pathing: () => roomRead().then(() => editor.handle.pathing()),
        objects: {
          ...objects,
          occupancy: (opts) => roomRead().then(() => objects.occupancy(opts)),
          blockers: (objectsOnly) => roomRead().then(() => objects.blockers(objectsOnly)),
          sendBackCrowded: (list, copies, file) => roomRead().then(() => objects.sendBackCrowded(list, copies, file)),
        },
      };
    }
    if (use === "edit") refuseLostView(projectTerrain(w3));
    const doc = await openHeadlessTerrainDoc(w3, { deriveSaved });
    if (use === "edit" && doc.locked) throw new Error(doc.locked);
    return doc;
  };
  const host: TerrainHost = {
    w3, toolGroups, rebuilds, rebuilding, rebuildSoon, deriveSaved, rebuildFailed, openedBy, inPlace, listed, rebuildEditor,
    artMode, reopenForArt, lostViews, refuseLostView, ownEditor, editorOf, liveEditor, terrainDoc, lastView: null,
    faceKey, withAreaKey, cameraHelp,
  };
  ctx.subscriptions.push(w3.workspace.onDidChange(() => { if (!w3.workspace.project()) host.lastView = null; }));
  return host;
}
