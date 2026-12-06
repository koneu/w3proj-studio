// The terrain viewer's commands about the project rather than one editor: the rebuilds of pathing, shadows and the
// minimap and what waits for them, Calculate Shadows, the open rules before a pack, Map Size's rewrite in place, the
// view settings no key takes, and New Map.

import { fullShadows } from "./derive";
import { Facts, INPUTS_FILE, isSplit, saveInputs } from "./derivedinputs";
import { readFile, savedObjects } from "./projectfiles";
import { checkpointIfOn } from "../../lib/checkpoint";
import type { Disposable, EditorDocument, W3Api } from "../../extensions/api";
import { errorText } from "../../lib/oserror";
import { SWITCH_DEFAULTS, switchedOn } from "./switches";
import { type Placed } from "./objectskins";
import { askNewMap, createMap, type NewMapPreset } from "./newmap";
import type { FollowFlags } from "../../lib/script/destructables";
import { loadPlacedFile } from "./placement";
import { applyOpenRulesToProject } from "./openrules";
import { readHaloSnaps } from "./halosnap";
import { requireMap } from "../../lib/formats/mapdoc";
import { clearShadowMeshes } from "./shadowmap";
import { TERRAIN_PATHS } from "../../lib/terrain/w3etext";
import { projectTerrain } from "./editorshare";
import { clipboardTypesReady } from "./clipboard";
import type { TerrainHost } from "./host";

export function registerProjectCommands(w3: W3Api, host: TerrainHost): Disposable[] {
  const { rebuilds, rebuilding, deriveSaved, rebuildFailed, toolGroups, ownEditor, editorOf, rebuildEditor } = host;
  return [
    // What saves or packs the project first waits here: pathing, shadows and the minimap still due from the last edit
    // belong in it (an AI tool's edit is not an unsaved editor, so saving doesn't write them).
    w3.commands.register("w3.terrain.settle", async () => {
      await rebuilds.settle();
    }),
    // Not in the manifest: the Map Script extension, after making the script, has the project's open terrain editor set
    // its destructables' flags (map-script followFlags). True when that editor holds war3map.doo (the file is its).
    w3.commands.register("w3.terrain.followDestructableFlags", async (follow?: unknown, root?: unknown) => {
      if (typeof follow !== "function" || typeof root !== "string") return false;
      // The flags are worked out for the project at `root`: an editor of another one (opened meanwhile) isn't touched.
      const editor = ownEditor();
      return editor && editor.root === root ? editor.followFlags(follow as FollowFlags) : false;
    }),
    // Not in the manifest (no palette entry): the app smoke calls it so a step reads the models again.
    w3.commands.register("w3.terrain.clearShadowCache", () => clearShadowMeshes()),
    // Part of the workbench's settled(): every open terrain editor's view at rest (objects, models, a frame drawn).
    w3.commands.register("w3.terrain.settleViews", async () => {
      // The custom types a Ctrl+C gathers for a paste in another map, read from the object data as it goes on.
      await clipboardTypesReady();
      await Promise.all([...toolGroups.editors.values()].map((e) => e.settleView()));
    }),
    // Calculate Shadows (the World Editor's Calculate Shadows and Save Map): everything unsaved is saved, then
    // war3map.shd is made again in whole from the saved terrain and doodads (edits only update the cells they change).
    // Like the editor's it's saved, not an undo step: a checkpoint of the map before keeps the old file. In turn with
    // the rebuilds, which write the same file. How many cells changed.
    w3.commands.register("w3.terrain.calculateShadows", async () => {
      const { root } = requireMap(w3);
      const path = projectTerrain(w3);
      if (!path) throw new Error("This project has no terrain (war3map.w3e).");
      await w3.editors.saveAll();
      // A rebuild still due from the last edit first: the file is made from what's saved.
      await rebuilds.settle();
      if (w3.workspace.project()?.root !== root) return null;
      const doc = { path } as EditorDocument;
      // A split project's game facts, recorded with the file for a clone without the game (derivedinputs.ts).
      const facts = isSplit(w3) ? Facts.recording() : undefined;
      const { shd, stored, write, leftOut, problem } = await w3.window.withProgress("Calculating shadows", () => fullShadows(w3, {
        terrainPath: path,
        objects: () => savedObjects(w3),
        read: (p) => readFile(w3, doc, p),
        facts,
      }));
      if (!write) throw new Error(`Shadows not calculated: ${problem}. The stored war3map.shd is kept.`);
      if (leftOut) w3.window.showWarning(`${leftOut} doodad${leftOut === 1 ? "" : "s"} left out of the shadows: their models couldn't be read.`);
      const changed = stored && stored.length === shd.length ? shd.reduce((n, v, i) => n + (v !== stored[i] ? 1 : 0), 0) : shd.length;
      if (changed) {
        // Outside the rebuilds' turn: making a checkpoint waits for them (w3.terrain.settle).
        if (stored) await checkpointIfOn(w3, "Calculate Shadows");
        // Written in the rebuilds' turn, which write the same file; only over the file the work started from: another
        // project, or an edit's rebuild meanwhile, and nothing is written.
        const done = await rebuilding.run(async () => {
          if (w3.workspace.project()?.root !== root) return "gone";
          const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.shd");
          const now = listed ? await w3.workspace.readBytes("map/war3map.shd") : null;
          if ((now === null) !== (stored === null) || (now && stored && (now.length !== stored.length || now.some((v, i) => v !== stored[i])))) return "moved";
          await w3.workspace.writeBytes("map/war3map.shd", shd);
          if (!stored) await w3.workspace.refresh();
          return "written";
        });
        if (done === "gone") return null;
        if (done === "moved") throw new Error("The shadow map changed while the shadows were being calculated (an edit's rebuild): nothing was written. Calculate them again.");
      }
      if (facts) await saveInputs(w3, root, { shadows: facts }, false).catch((e) => w3.window.showWarning(`Couldn't record the game's facts the shadows were made from in ${INPUTS_FILE} (${errorText(e)}).`));
      void w3.window.showInfo(changed ? `Shadows calculated: ${changed} of the shadow map's cells changed (war3map.shd saved).` : "Shadows calculated: the shadow map was already up to date.");
      return changed;
    }),
    // The view's own settings that no key takes: Animate and Boundary flip, the time of day goes on an hour.
    ...([["w3.terrain.toggleAnimate", "terrain.animate"], ["w3.terrain.toggleBoundary", "terrain.boundary"]] as const)
      .map(([id, key]) => w3.commands.register(id, () => w3.settings.set(key, w3.settings.get<boolean>(key, true) === false))),
    // Show FPS: the frames per second and frame time over the terrain view (off by default).
    w3.commands.register("w3.terrain.toggleFps", () => w3.settings.set("terrain.showFps", w3.settings.get<boolean>("terrain.showFps", false) !== true)),
    w3.commands.register("w3.terrain.nextTimeOfDay", () => w3.settings.set("terrain.lighting.hour", (Math.round(Number(w3.settings.get<number>("terrain.lighting.hour", 12)) || 0) + 1) % 24)),
    // Window > Minimap: the minimap panel in every terrain view, on or off (a setting, kept for the next session).
    w3.commands.register("w3.terrain.toggleMinimap", async () => {
      const on = w3.settings.get<boolean>("terrain.minimap.panel", true) !== true;
      await w3.settings.set("terrain.minimap.panel", on);
      return on;
    }),
    ...([["w3.terrain.minimap.toggleNeutralBuildings", "terrain.minimap.showNeutralBuildings", true], ["w3.terrain.minimap.toggleCreepCamps", "terrain.minimap.showCreepCamps", false], ["w3.terrain.minimap.toggleGameMinimap", "terrain.minimap.gameMinimap", false], ["w3.terrain.toggleCampTint", "terrain.infoDisplay.campTint", false]] as const)
      .map(([id, key, dflt]) => w3.commands.register(id, async () => {
        const on = w3.settings.get<boolean>(key, dflt) !== true;
        await w3.settings.set(key, on);
        return on;
      })),
    // Placement files written straight to disk, not through a tool's edit (the Problems view's Delete Invalid Objects
    // and Remove placed): pathing, shadows and the minimap are made from the saved files at once, in the rebuilds' turn,
    // and recorded as following them (w3proj::derived), so `w3proj pack` takes them. Also with a terrain editor open:
    // those commands refuse while anything is unsaved, and the record is of the files, not of what an editor holds.
    // `doodadsBefore`: the doodad list before the change (shadows are updated from there), left out when the doodads
    // didn't change. A rebuild still due from a tool's edit is taken in: its state before is the older one. `forRoot`:
    // the project the files were written in; another one open by now is left alone.
    w3.commands.register("w3.terrain.rebuildFromFiles", async (doodadsBefore?: unknown, forRoot?: unknown) => {
      const root = w3.workspace.project()?.root;
      const path = projectTerrain(w3);
      if (!root || !path || (typeof forRoot === "string" && forRoot !== root)) return;
      const due = rebuilds.take(root);
      return rebuilding.run(async () => {
        if (w3.workspace.project()?.root !== root) return;
        const before = due?.doodads ?? (Array.isArray(doodadsBefore) ? doodadsBefore as Placed[] : null);
        // Unchanged doodads: the file's are those before too. One that is there but unreadable fails the rebuild.
        const doodads = before ?? (await loadPlacedFile(w3, "war3map.doo", "doodads").catch((e) => { throw rebuildFailed(e); }))?.list ?? [];
        await deriveSaved(root, path, { terrain: due?.terrain, doodads });
      });
    }),
    // Not in the manifest: packing (map-project prepare), once everything is saved. Snap and Fix Doodads on Load, which
    // the World Editor applies whenever it opens a map and its save writes, applied to the placement files as stored
    // (openrules.ts): a project the terrain view never opened gets them too. Not an edit. A terrain editor with unsaved
    // edits (made while packing) is left to save its own. Pathing, shadows and the minimap follow the moved doodads.
    w3.commands.register("w3.terrain.openRulesForPack", async () => {
      const root = w3.workspace.project()?.root;
      if (!root) return null;
      const rules = {
        snap: switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]),
        fix: switchedOn(w3, "terrain.doodads.fixOnLoad", SWITCH_DEFAULTS["terrain.doodads.fixOnLoad"]),
      };
      if (w3.editors.unsavedPaths().some((p) => TERRAIN_PATHS.includes(p.toLowerCase()))) {
        return { snapped: 0, fixed: 0, units: 0, doodadsBefore: null, unitsWritten: false, notes: ["the terrain editor has unsaved edits: its save writes its doodads"] };
      }
      const done = await applyOpenRulesToProject(w3, root, rules);
      if (done.doodadsBefore && w3.workspace.project()?.root === root) await w3.commands.execute("w3.terrain.rebuildFromFiles", done.doodadsBefore, root);
      return { ...done, doodadsBefore: null };
    }),
    // Not in the manifest: the Problems check of doodads in a seam's halo that Snap Doodads on Load moves (halosnap.ts). Reads only.
    w3.commands.register("w3.terrain.haloSnaps", () => readHaloSnaps(w3, switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]))),
    // After a resize or its undo: a rebuild still due was planned for the terrain that was just replaced.
    w3.commands.register("w3.terrain.dropRebuild", () => {
      rebuilds.drop();
    }),
    // Not in the manifest: Map Size's undo and redo. `write` rewrites the map's files and resolves with what it did, or
    // null when it wrote nothing (no step, or the answer was no). The terrain editor of `path` holds still meanwhile
    // (supersede) and is made again in its tab afterwards, or opened when none is. After a failure it is made again too:
    // what was written is unknown, and nothing of it was unsaved (the callers refuse unsaved documents).
    w3.commands.register("w3.terrain.rewriteInPlace", async (path: string, write: () => Promise<unknown>) => {
      const editor = editorOf(path);
      const release = editor ? await editor.supersede() : null;
      let r: unknown;
      try {
        r = await write();
      } catch (e) {
        if (editor) await rebuildEditor(path).catch(() => {});
        throw e;
      }
      if (r === null || r === undefined) { release?.(); return null; }
      await rebuildEditor(path);
      return r;
    }),
    // `opts` (other extensions): dialog preset, and a step before the map is created (and opened).
    w3.commands.register("w3.map.new", async (opts?: NewMapPreset & { beforeCreate?(o: { dir: string; name: string }): Promise<void> }) => {
      const o = await askNewMap(w3, opts ?? {});
      if (!o) return null;
      // The new map opens as the project: unsaved changes are settled first.
      if (!(await w3.editors.closeAllAsking())) return null;
      await opts?.beforeCreate?.(o);
      await w3.window.withProgress(`Creating ${o.name}…`, () => createMap(w3, o));
      return o.dir;
    }),
  ];
}
