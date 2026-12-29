// The terrain editor's save (Ctrl+S): the map-edge marks, the start locations the w3i's players lack, the open rules,
// then every file it writes taken in one go with the undo position (savemark.ts), the players synced into the w3i,
// and pathing, shadows and the minimap derived from what was written, in the rebuilds' turn. Also a file changed from
// outside (an AI tool, a resize's undo) taken in place, one at a time. Taken out of the terrain editor (index.ts): its
// state and the rules it applies come through the session and the host.

import { type Placed, loadSkins } from "./objectskins";
import { specialsOf } from "./pathmap";
import { type Terrain, parseW3e, markMapEdge, writeW3e, savedTerrain } from "../../lib/terrain/w3e";
import { writeDerived, mapDocProblem } from "./derive";
import { readFile } from "./projectfiles";
import { readTerrainBytes, writeTerrainBytes } from "../../lib/terrain/w3etext";
import { terrainChangeOf, outsideChangeRoute } from "./reload";
import { type Edit } from "./session";
import { loadPlacedFile, type PlacedFile, savePlacedFile } from "./placement";
import { startLocations, type StartPlayer, syncPlayers, type PlayerInfo, applyAllyPriorities } from "../../lib/terrain/startlocations";
import { unitAnglesAsOpened } from "./doodadedit";
import { errorText } from "../../lib/oserror";
import { readMapDocStrict } from "../../lib/formats/mapdoc";
import { startsWanted, addStartLocations, startsNotOpenText, startsAddedText } from "./placedsave";
import { startSurroundings, meleeFiles, savedMelee, readMeleeFacts, meleeAfterSave } from "../../lib/terrain/meleesave";
import { type MeleeInfo, placedText, MELEE_MAP } from "../../lib/terrain/owner";
import { savedUnitsLayout } from "../../lib/terrain/tftflag";
import { saveGroups, saveSnapshot, type Stale, type SaveMark } from "./savemark";
import { deriveAfterSave } from "./savederived";
import { SETTLE_LIMIT } from "./resizeflow";
import { type OpenedEditor, type RebuildFrom } from "./editorshare";
import { type ViewShadows } from "./viewshadows";
import { type TerrainModels } from "./terrainmodels";
import { type PlacedRef } from "../../lib/terrain/pickmatch";
import { type ViewObjects } from "./viewobjects";
import { type TerrainToolGroupInstance } from "../../extensions/services";
import { type DoodadLights } from "../../lib/terrain/dooversion";
import type { TerrainSession } from "./session";

/** What createSaveFlow needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface SaveFlowHost {
  readonly rebuildSoon: (from: () => RebuildFrom) => void;
  readonly rebuilding: { run: <R>(job: () => Promise<R>) => Promise<R>; runWithin: <R>(job: () => Promise<R>, ms: number) => Promise<{ ran: true; value: R; } | { ran: false; later: Promise<R>; }>; };
  readonly openedBy: Map<string, OpenedEditor>;
  readonly lostViews: Set<string>;
  savedW3e: Uint8Array<ArrayBufferLike>;
  readonly inOpenArea: (p: { position: readonly number[]; }) => boolean;
  readonly reloadLighting: () => undefined;
  readonly onLightFile: (p: string) => void;
  readonly minimapPanelSoon: (_ms?: number) => void;
  readonly at: () => number;
  readonly isDirty: () => boolean;
  readonly clearHistory: () => void;
  readonly mark: SaveMark;
  readonly minimapStale: Stale;
  readonly groupInsts: Map<string, TerrainToolGroupInstance>;
  readonly notifyGroups: (e: Edit) => void;
  readonly syncTileList: () => Promise<void>;
  readonly ownReady: Promise<void>;
  readonly removeUnusedTiles: () => string[] | null;
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly objectReload: ViewObjects["objectReload"];
  readonly replanCliffs: TerrainModels["replanCliffs"];
  readonly cliffGroundOf: (t: Terrain) => string[];
  savedStarts: Map<number, number[]>;
  savedDoodads: Placed[] | null;
  objectsTouched: boolean;
  unitAnglesUnsaved: boolean;
  readonly viewShadows: ViewShadows;
  readonly onShadowFile: (path: string) => void;
  readonly onObjectFile: (p: string) => void;
  readonly scalesKnown: boolean;
  readonly unitsUpgradeDue: (f: PlacedFile) => boolean;
  readonly upgradeUnits: (f: PlacedFile) => void;
  readonly dooUpgradeDue: (f: PlacedFile) => boolean;
  readonly upgradeDoodads: (f: PlacedFile, lights?: DoodadLights) => void;
  readonly doodadLights: (f: PlacedFile) => Promise<DoodadLights>;
  readonly groundUnitsForSave: () => boolean;
  readonly snapsDoodads: () => boolean;
  readonly fixesDoodads: () => boolean;
  readonly snapOnOpen: (f: PlacedFile, quiet?: boolean) => Promise<void>;
  readonly fixOnOpen: (f: PlacedFile, scales: boolean, quiet?: boolean, w3iRead?: Promise<{ cameraComplements?: number[]; } | null>) => Promise<void>;
  readonly settleMoved: () => Promise<void>;
  readonly invalidateOccupancy: () => void;
  readonly hasSelection: () => boolean;
  readonly selectionRefs: () => PlacedRef[];
  readonly clearSelection: () => void;
  readonly reselect: (refs: readonly PlacedRef[]) => boolean;
  readonly editDoc: (name: string, change: (d: Record<string, unknown>) => void | boolean) => Promise<void>;
  readonly superseded: boolean;
  readonly SUPERSEDED: "The map is being resized: this terrain editor is made again on the new size, then saves.";
  readonly refreshLayersSoon: () => void;
  readonly record: OpenedEditor;
}

export function createSaveFlow(sess: TerrainSession, d: SaveFlowHost) {
  const { terrain, w3, partial, doc, renderer, redraw } = sess;
  const { minimapStale, openedBy, mark, reloadLighting, syncTileList, viewShadows, notifyGroups, replanCliffs, selectionRefs, dooUpgradeDue, snapsDoodads, snapOnOpen, fixesDoodads, fixOnOpen, inOpenArea, unitsUpgradeDue, clearSelection, rebuildObjects, reselect, groupInsts, refreshLayersSoon, onObjectFile, onLightFile, onShadowFile, objectReload, SUPERSEDED, settleMoved, ownReady, groundUnitsForSave, lostViews, removeUnusedTiles, doodadLights, cliffGroundOf, upgradeUnits, upgradeDoodads, editDoc, rebuilding, rebuildSoon } = d;
  type PathingFilter = (cells: Uint8Array, width: number, height: number) => void | Promise<void>;
  /** A group's pathing filter as it is now, for a pathing map that is written. */
  const groupFilter = (g: TerrainToolGroupInstance): PathingFilter[] => {
    const now = g.pathingFilterNow?.();
    return now ? [now] : g.filterPathing ? [(c, w, h) => g.filterPathing!(c, w, h)] : [];
  };
  const filterWith = (filters: readonly PathingFilter[]) => async (wpm: Uint8Array) => {
    const v = new DataView(wpm.buffer, wpm.byteOffset);
    for (const f of filters) await f(wpm.subarray(16), v.getUint32(8, true), v.getUint32(12, true));
  };
  /** The live state the derived files read besides terrain and doodads, as a save took it. `units` null: no units file. */
  type DerivedTaken = {
    units: Placed[] | null;
    specials: ReturnType<typeof specialsOf>;
    staleSet: boolean;
    ctx: { skins: Awaited<ReturnType<typeof loadSkins>>; bases: Map<string, string> } | null;
    filterPathing: (wpm: Uint8Array) => Promise<void>;
  };
  /** Files derived from the terrain and doodads: pathing, shadows, minimap. `baseTerrain` and
   *  `baseDoodads` are the state the shadows were last updated for. What `taken` leaves out is read live (a
   *  rebuild); a save passes what it took when it started, so an edit or reload made while it waits behind a
   *  running rebuild doesn't reach the files it derives (it reaches the next save's). */
  const updateDerived = async (doodads: Placed[], baseTerrain: Terrain, baseDoodads: Placed[], now: Terrain = terrain, staleAt: number = minimapStale.take(), unsaved = false, taken: Partial<DerivedTaken> = {}) => {
    const units = taken.units !== undefined ? taken.units : sess.unitsFile ? sess.unitsFile.list : null;
    const ctx = taken.ctx !== undefined ? taken.ctx : sess.objects.ctx;
    await writeDerived(w3, {
      unsaved, partial,
      now, doodads, specials: taken.specials ?? specialsOf(sess.dooFile?.doc), baseTerrain, baseDoodads,
      units,
      skins: ctx?.skins ?? new Map(), baseOf: (id) => ctx?.bases.get(id),
      read: (p) => readFile(w3, doc, p),
      filterPathing: taken.filterPathing ?? ((wpm) => filterWith([...groupInsts.values()].flatMap(groupFilter))(wpm)),
      minimapStale: taken.staleSet ?? minimapStale.isSet(),
      // Clean only for what the snapshot had: an edit made since keeps it set, and the next save redraws.
      minimapWritten: () => minimapStale.clear(staleAt),
    });
  };
  /** A change from outside, in place: nothing is torn down, so what's loaded stays. Only a
   *  new ground tile or another map size needs a real reopen. */
  const takeChange = async (path: string): Promise<boolean> => {
    const reopenInstead = () => { if (openedBy.get(doc.path) === d.record) openedBy.delete(doc.path); return false; };
    d.invalidateOccupancy();
    minimapStale.set();
    // The editor's undo steps were for the map as it was.
    d.clearHistory();
    if (path === doc.path.toLowerCase()) {
      const bytes = await readTerrainBytes(doc.path, doc), fresh = parseW3e(bytes);
      // Another size or place needs everything built anew: the editor opens again (camera and selection stay).
      const change = terrainChangeOf(terrain, fresh);
      if (change.reopen) return reopenInstead();
      const { tilesChanged, tilesetChanged } = change;
      fresh.corners.forEach((c, i) => Object.assign(terrain.corners[i], c));
      Object.assign(terrain, {
        version: fresh.version, trailer: fresh.trailer, groundTiles: fresh.groundTiles, cliffTiles: fresh.cliffTiles,
        customTilesets: fresh.customTilesets, customTilesetsRaw: fresh.customTilesetsRaw, tileset: fresh.tileset,
      });
      if (tilesetChanged) { sess.groundArt.loadTilesetArt(); reloadLighting(); }
      if (tilesChanged || tilesetChanged) void syncTileList();
      d.savedW3e = bytes;
      // The edits the shadows were predicted for are gone with the undo steps.
      void viewShadows.reloadBaked();
      notifyGroups({ terrain: true, objects: false } as Edit);
      void replanCliffs();
      renderer.terrainChanged();
      // The minimap panel drew the ground as it was (an AI tool's paint showed only after a reopen).
      d.minimapPanelSoon();
      refreshLayersSoon();
      redraw();
      return true;
    }
    for (const [name, key] of [["war3map.doo", "doodads"], ["war3mapUnits.doo", "units"]] as const) {
      if (path !== `map/${name}.json`.toLowerCase()) continue;
      const f = await loadPlacedFile(w3, name, key);
      if (!f) return reopenInstead();
      // The selection is of the entries as they were: it goes to the same objects in the file's (a resize writes them too).
      const kept = selectionRefs();
      if (key === "doodads") {
        sess.dooFile = f;
        d.savedDoodads = structuredClone(f.list);
        void viewShadows.reloadBaked();
        // The file as it is now, under the rules opening it would apply (an AI tool's undo writes back the stored
        // places): not an edit, and the next save writes them, as after the open. Only the doodads' changes from
        // the open are what a clean editor holds besides the files, so units read again leave them to be saved.
        d.objectsTouched = d.unitAnglesUnsaved || dooUpgradeDue(f);
        if (snapsDoodads()) await snapOnOpen(f, true);
        if (!sess.disposed && fixesDoodads()) await fixOnOpen(f, d.scalesKnown, true);
        if (sess.disposed) return true;
      } else {
        sess.unitsFile = f;
        d.savedStarts = startLocations(f.list);
        // As after the open (unitAnglesAsOpened): the facings the World Editor would read the file with.
        d.unitAnglesUnsaved = snapsDoodads() && unitAnglesAsOpened(partial ? f.list.filter(inOpenArea) : f.list) > 0;
        if (unitsUpgradeDue(f)) d.unitAnglesUnsaved = true;
        if (d.unitAnglesUnsaved) d.objectsTouched = true;
      }
      if (d.hasSelection()) clearSelection();
      // Entries the file has as drawn keep their models; only what an AI tool placed, removed or changed is loaded or
      // taken out (viewobjects.ts relist).
      await sess.objects.relist(key);
      reselect(kept);
      notifyGroups({ terrain: false, objects: true } as Edit);
      // The layers over the ground (the Analysis ones count the placed objects) follow what a tool placed or removed.
      refreshLayersSoon();
      redraw();
      return true;
    }
    // A group that isn't open yet reads the file when it is.
    for (const g of groupInsts.values()) await g.reloadFile?.(path);
    // The Camera Objects layer draws what the Camera Editor now holds.
    refreshLayersSoon();
    return true;
  };
  let changes: Promise<boolean> = Promise.resolve(true);
  const reloadFile = (path: string) => {
    // Being resized: the resize changes the files and opens the editor again on them; its lists aren't swapped
    // under it meanwhile.
    if (d.superseded) return Promise.resolve(true);
    const route = outsideChangeRoute(path, doc.path, sess.projectObjects);
    // Imported art changed on disk: the loaded models and textures go and the objects are drawn anew (no undo or selection change).
    if (route === "viewData") {
      // Map properties, lighting, strings, object data, baked shadows saved by something else: as after our own save.
      onObjectFile(path); onLightFile(path); onShadowFile(path);
      return objectReload.settled().then(() => true);
    }
    if (route === "imports") {
      onLightFile(path);
      sess.objects.objectsSaved(true, false);
      return objectReload.settled().then(() => true);
    }
    // One at a time, in order; tools wait for them through ready().
    changes = changes.catch(() => true).then(() => takeChange(path));
    // A file that is there but can't be read (a subterrain's doodads.json the backend refuses) is said; the caller
    // (editors.ts) opens the editor again on the files as they are. Not for a project switched or a view closed meanwhile.
    const root = w3.workspace.project()?.root;
    sess.objects.takeChange(changes, (e) => {
      if (sess.disposed || w3.workspace.project()?.root !== root) return;
      void w3.window.showWarning(`${path} changed on disk but the terrain editor couldn't read it again: ${errorText(e)}`);
    });
    return changes;
  };
  /** The editor's save; one at a time, each taking its own snapshot (index.ts runs it through serial). */
  const saveNow = async () => {
    // Its map is the old one while a resize writes the new files (superseded): saved, it would put that back.
    if (d.superseded) throw new Error(SUPERSEDED);
    // The map-edge marks are written from the w3i, as the World Editor's save does (we-drive, 2026-11-13: a copy
    // of AutumnLeaves_S2 with other marks came back marked by its complements). The view goes by the w3i anyway.
    // One that is there but can't be read (broken since the editor opened) stops the save here: the marks, the starts and
    // the units' layout follow it. Nothing is written and the edits stay unsaved.
    const infoProblem = await mapDocProblem(w3, "war3map.w3i");
    if (infoProblem) throw new Error(`Not saved: ${infoProblem}. Fix or restore the file; no file was changed.`);
    const edgeInfo = await readMapDocStrict<{ cameraComplements?: number[]; players?: StartPlayer[] }>(w3, "map/war3map.w3i.json")
      .catch((e) => { throw new Error(`Not saved: ${errorText(e)} Fix or restore the file; no file was changed.`); });
    if (edgeInfo?.cameraComplements) {
      markMapEdge(terrain, edgeInfo.cameraComplements);
      // A partial load: the closed subterrains' corners (the default corner) aren't marked, they aren't saved.
      renderer.restoreLocked();
      renderer.refreshBorder();
    }
    // Every player of the w3i without a start location gets one, as the World Editor's save gives them (there at
    // a random valid place; here the valid place nearest to the w3i's start: meleesave.ts newStartPlaces). A
    // start deleted since the open or the last save removes its player instead (syncPlayers); a w3i without
    // players gets none, as in the editor.
    let startsAdded: number[] = [];
    const wantStarts = (): StartPlayer[] => edgeInfo && sess.unitsFile ? startsWanted(edgeInfo.players, sess.unitsFile.list, d.savedStarts) : [];
    if (edgeInfo && sess.unitsFile && wantStarts().length) {
      const uf = sess.unitsFile;
      const around = await startSurroundings(meleeFiles(w3), terrain, sess.dooFile ? JSON.stringify(sess.dooFile.doc) : null).catch(() => null);
      // The units may have been read again meanwhile (an AI tool's write) or a start placed: what is there now
      // counts, and a file read again waits for the next save.
      const want = sess.unitsFile === uf && !sess.disposed ? wantStarts() : [];
      if (want.length) {
        // As the editor's save writes the starts it adds (all-starts.json; placedsave.ts addStartLocations). A
        // partial load: a start that would land outside the open subterrains isn't added (the save would be
        // refused); the save of the whole map adds it.
        const { added, notOpen } = addStartLocations(uf, terrain, want, around, edgeInfo, inOpenArea);
        if (notOpen.length) void w3.window.showWarning(startsNotOpenText(notOpen));
        startsAdded = added;
        if (added.length) {
          d.objectsTouched = true;
          void w3.window.showInfo(startsAddedText(added, !!around));
        }
      }
    }
    if (d.objectsTouched) await settleMoved();
    // Saved with flag 0x4000 (Requires The Frozen Throne data), the units file gets the layout with item tables
    // and hero attributes, as the World Editor's save writes it (tftflag.ts savedUnitsLayout): only written with
    // the objects, and never back (a file of 11 keeps its tables). A w3i that can't be read leaves it as it is.
    if (d.objectsTouched && sess.unitsFile && Number(sess.unitsFile.doc.subversion) === 9 && typeof (edgeInfo as { flags?: unknown } | null)?.flags === "number") {
      const after = await savedMelee(meleeFiles(w3), edgeInfo as unknown as MeleeInfo, sess.unitsFile.list).catch(() => null);
      savedUnitsLayout(sess.unitsFile.doc, after?.flags);
    }
    // The tilesets' own lists, which the w3e is written with under the flag 0 (savedTerrain).
    await ownReady;
    // Every unit at the height the World Editor's save gives it (setting Units on the Ground on Save). An item
    // or a start location is drawn at its stored height: drawn again.
    if (groundUnitsForSave()) { d.objectsTouched = true; void rebuildObjects(); }
    // Remove Unused Tiles on save (off unless chosen): an undo step of its own, so the save writes it and Undo
    // still takes it back. Not on a lost view, where nothing is edited.
    if (w3.settings.get<boolean>("terrain.removeUnusedTilesOnSave", false) === true && !lostViews.has(doc.path)) {
      const removed = removeUnusedTiles();
      if (removed?.length) void w3.window.showInfo(`Saving removed the ground tiles nothing uses: ${removed.join(", ")} (setting Remove Unused Tiles on Save). Undo takes it back.`);
    }
    // The lights of the doodads' models, which the doodads file gets as the World Editor's save gives them
    // (upgradeDoodads): looked up here, before the files are taken without an await. The live list is read again
    // when the lookups end, so a doodad placed meanwhile is looked up too (doodadLightsOf).
    const dooLights = d.objectsTouched && sess.dooFile && !partial ? await doodadLights(sess.dooFile) : undefined;
    // Below, everything the save writes is taken in one go with no await, so the files agree with
    // each other and with the undo position. An edit made while they are written is not in them,
    // and stays unsaved.
    const snap = await saveSnapshot(mark, {
      at: d.at,
      take: () => ({
        // With the flag 0 the tileset's own list, and the cliffs' ground tiles the list lacks, as the World
        // Editor's save writes it (the terrain kept).
        w3e: writeW3e(savedTerrain(terrain, sess.groundArt.ownTiles?.get(terrain.tileset), cliffGroundOf(terrain))),
        // The placement files in the World Editor's version 13 (upgradeUnits, upgradeDoodads), here where they are taken.
        placed: d.objectsTouched ? [sess.dooFile, sess.unitsFile].filter((f): f is PlacedFile => !!f).map((f) => {
          if (f === sess.unitsFile) upgradeUnits(f);
          if (f === sess.dooFile) upgradeDoodads(f, dooLights);
          return { f, text: placedText(f.doc) };
        }) : [],
        starts: d.objectsTouched && sess.unitsFile ? startLocations(sess.unitsFile.list) : null,
        doodads: sess.dooFile ? structuredClone(sess.dooFile.list) : null,
        units: sess.unitsFile ? structuredClone(sess.unitsFile.list) : undefined,
        stale: minimapStale.take(),
        // What else the derived files are made from, as it is now (updateDerived).
        staleSet: minimapStale.isSet(),
        specials: structuredClone(specialsOf(sess.dooFile?.doc)),
        ctx: sess.objects.ctx,
      }),
      write: async (t) => {
        // Placed or removed starts sync the players into war3map.w3i: an unreadable one refuses the whole save
        // before any file is written (the edits stay unsaved), rather than skip the sync or save half.
        if (t.starts) {
          const problem = await mapDocProblem(w3, "war3map.w3i");
          if (problem) throw new Error(`Not saved: the players can't be synced, ${problem}. Fix or restore the file; no file was changed.`);
        }
        await writeTerrainBytes(doc.path, t.w3e, doc);
        for (const { f, text } of t.placed) {
          await savePlacedFile(w3, f, text);
          if (f === sess.unitsFile) d.unitAnglesUnsaved = false;
        }
        // Placed, moved or deleted start locations add, move or remove the map's players.
        if (t.starts) {
          const starts = t.starts;
          let changes: string[] = [];
          // What the Melee rules need besides the info: the gameplay constants, and the ground as saved here.
          const facts = await readMeleeFacts(meleeFiles(w3), parseW3e(t.w3e), true);
          let unmelee: string[] = [], remelee = false;
          await editDoc("war3map.w3i", (info) => {
            changes = syncPlayers(info as unknown as PlayerInfo, starts, d.savedStarts);
            // The players' ally priorities follow their starts, as the World Editor's save works them out.
            const priorities = applyAllyPriorities(info as unknown as PlayerInfo & { flags: number });
            // Placed units, new owners, pasted ones, moved starts: Melee goes off as the World Editor's save
            // takes it off, here in the save itself (not only when the map script is made afterwards).
            let melee = false;
            if (typeof info.flags === "number") {
              const after = meleeAfterSave(info as unknown as MeleeInfo, t.units ?? [], facts);
              if (after.flags !== info.flags) {
                // Flag 0x4000 (Requires The Frozen Throne data) can change alone: only a changed Melee bit is told.
                if ((after.flags ^ info.flags) & MELEE_MAP) { unmelee = after.reasons; remelee = !after.reasons.length; }
                info.flags = after.flags; melee = true;
              }
            }
            return changes.length > 0 || priorities || melee;
          });
          d.savedStarts = starts;
          if (changes.length) void w3.window.showInfo(`Map players: ${changes.join(", ")}.`);
          if (unmelee.length) void w3.window.showInfo(`This map is no longer a melee map (as the World Editor's save makes it): ${unmelee.join("; ")}.`);
          if (remelee) void w3.window.showInfo("This map is a melee map again: it meets the World Editor's melee rules, whose save makes it one.");
        }
      },
      saved: () => doc.setDirty(d.isDirty()),
    });
    if (startsAdded.length) void rebuildObjects();
    // The tool groups' files first (the Pathing tool's overrides): in a split project they are map/terrain/*/pathing.txt,
    // sources of the derived files, so the record the derived files' update makes below has to see them written.
    // Each group's pathing filter is taken as its save takes its files (pathingFilterNow): an override painted
    // while this save waits behind a rebuild is the next save's, as in its files.
    const savedFilters: PathingFilter[] = [];
    const failed = await saveGroups(mark, groupInsts.values(), (g) => savedFilters.push(...groupFilter(g)));
    if (failed.length) doc.setDirty(true);
    /** The save fails when a tool's file wasn't written: closing the tab after it would lose those edits. The rest is
     *  saved, and what is derived from it is made first. */
    const allSaved = () => {
      if (failed.length) throw new Error(`Not everything was saved: ${failed.map(errorText).join("; ")}. The tab stays unsaved; save again to retry.`);
    };
    // The derived files follow what was written, not what an edit made meanwhile changed.
    // An editor that holds none takes the file's, if there is one (it couldn't be read when the editor opened). Still
    // unreadable: the derived files stay as they are, or they'd be made without its doodads.
    let doodads = snap.doodads, specials = snap.specials;
    if (!doodads) {
      try {
        const f = await loadPlacedFile(w3, "war3map.doo", "doodads");
        doodads = f?.list ?? [];
        specials = specialsOf(f?.doc);
      } catch (e) {
        void w3.window.showError(`Saved, but pathing, shadows and the minimap weren't updated: ${errorText(e)}`);
        allSaved();
        return;
      }
    }
    const saved = doodads;
    // In the rebuilds' turn, which write the same files: a rebuild running now ends first (else its files, made
    // from what was saved before, could land over these, or the shadow map be read by both and one update lost).
    // One that doesn't end in time doesn't hold the save: the update stays queued and runs when that rebuild
    // ends (deriveAfterSave). The state the shadows were made for is read in the update's turn, so a save queued
    // behind this one starts from what this one made.
    const root = w3.workspace.project()?.root;
    const derived = await deriveAfterSave(rebuilding, SETTLE_LIMIT, {
      place: () => w3.workspace.project()?.root !== root ? "elsewhere" : sess.disposed ? "closed" : "open",
      update: async () => {
        await updateDerived(saved, parseW3e(d.savedW3e), d.savedDoodads ?? saved, parseW3e(snap.w3e), snap.stale, false, {
          units: snap.units ?? null, specials, staleSet: snap.staleSet, ctx: snap.ctx,
          filterPathing: filterWith(savedFilters),
        });
        d.savedW3e = snap.w3e;
        d.savedDoodads = snap.doodads ?? structuredClone(saved);
      },
      // Closed meanwhile: made from the saved files, which have this save, starting from what they were made for.
      handOver: () => rebuildSoon(() => ({ terrain: parseW3e(d.savedW3e), doodads: d.savedDoodads ?? saved })),
    });
    if (!derived.inTime) {
      void w3.window.showWarning(`Saved. Pathing, shadows and the minimap are updated once the rebuild of them still running after ${Math.round(SETTLE_LIMIT / 1000)} s ends.`);
      derived.done.catch((e) => w3.window.showError(`Saved, but pathing, shadows and the minimap weren't updated: ${errorText(e)}`));
    }
    allSaved();
  };
  return { updateDerived, reloadFile, saveNow };
}
