// The terrain editor's undo history: an edit pushed as one step (a held key's repeats join it; a read-only terrain
// takes none back), undo and redo (past the editor's own steps on to Map Size's), what every change tells the tool
// groups, the other modules and the views, and a finished terrain stroke as one step with the objects that follow the
// ground and Enforce Water Height Limits' refusal. The steps and the position (history, at, the save mark) are the
// editor's (index.ts), which the save and a reload read too; they come through the host.

import { type Edit } from "./session";
import { joinSteps } from "./selectionkeys";
import { waterLimitHits, waterLimitText } from "./limits";
import { restoreTiles, tileSnapshot } from "../../lib/terrain/fragment";
import { specialsAfterCliffs } from "../../lib/terrain/specialfit";
import { OPEN as OPEN_CORNER } from "../../lib/terrain/openset";
import { type TerrainToolGroupInstance } from "../../extensions/services";
import { type TerrainToolRegistry } from "./toolhost";
import { type Stale, type SaveMark } from "./savemark";
import { type Occupancy } from "./occupancy";
import { type TerrainModels } from "./terrainmodels";
import { type ViewObjects } from "./viewobjects";
import { type Placed } from "./objects";
import type { TerrainSession } from "./session";

/** What createEditHistory needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface EditHistoryHost {
  readonly toolGroups: TerrainToolRegistry;
  readonly VIEW_LOST: "The terrain editor's 3D view stopped (the graphics device was reset): nothing is edited there until it comes back. Saving works; if it doesn't come back, save, then reopen the editor.";
  readonly enforceWater: () => boolean;
  readonly history: Edit[];
  at: number;
  readonly mark: SaveMark;
  readonly minimapStale: Stale;
  readonly groupInsts: Map<string, TerrainToolGroupInstance>;
  edits: number;
  keyPress: "first" | "repeat" | null;
  keyStep: Edit | null;
  pendingTiles: { ground: string[]; cliffs: string[]; custom: boolean; raw: number; } | null;
  readonly syncTileList: () => Promise<void>;
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly replanCliffs: TerrainModels["replanCliffs"];
  readonly replanShore: TerrainModels["replanShore"];
  objectsTouched: boolean;
  readonly shadowEditsSoon: () => void;
  readonly refloat: () => void;
  readonly groundFollowers: (corners: number[]) => Placed[];
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly areaPanel: boolean;
  readonly showAreaPanel: () => Promise<void>;
  occupancyPromise: Promise<Occupancy> | null;
  walkPromise: Promise<Uint8Array<ArrayBufferLike>> | null;
  maskPromise: Promise<Uint8Array<ArrayBufferLike>> | null;
  destructablePromise: Promise<Uint8Array<ArrayBufferLike>> | null;
  standingPromise: Promise<Uint8Array<ArrayBufferLike>> | null;
  readonly refreshLayersSoon: () => void;
}

export function createEditHistory(sess: TerrainSession, d: EditHistoryHost) {
  const { renderer, doc, redraw, w3, lockedText, terrain, partial } = sess;
  const { groupInsts, toolGroups, minimapStale, refloat, mark, VIEW_LOST, history, enforceWater } = d;
  const notifyGroups = (e: Edit) => { d.edits++; for (const g of groupInsts.values()) g.changed?.({ terrain: e.terrain, objects: e.objects }); };
  /** The regions and cameras as the Regions and Cameras tabs hold them (unsaved ones included), for other modules
   *  (TerrainService.listedObjects): a list is null when its tab isn't there. */
  const liveLists = async () => {
    const r = groupInsts.get("regions"), c = groupInsts.get("cameras");
    return { regions: r?.regionObjects ? [...await r.regionObjects()] : null, cameras: c?.cameraObjects ? [...await c.cameraObjects()] : null };
  };
  const changed = (e: Edit) => {
    notifyGroups(e);
    if (toolGroups.liveLists === liveLists) toolGroups.edited({ terrain: e.terrain, objects: e.objects });
    minimapStale.set();
    d.occupancyPromise = d.walkPromise = d.maskPromise = d.destructablePromise = d.standingPromise = null;
    if (e.terrain && d.areaPanel) void d.showAreaPanel();
    if (e.terrain) { d.replanCliffs(); renderer.terrainChanged(); if (!e.objects) refloat(); }
    if (e.objects) { d.objectsTouched = true; void d.rebuildObjects(); }
    d.shadowEditsSoon();
    d.refreshLayersSoon();
    doc.setDirty(mark.isDirty(d.at));
    redraw();
  };
  // Past its own steps, undo and redo go on to a map resize (Map Size), which reopens the editor.
  const resizeStep = (which: "undo" | "redo") => void w3.commands.execute(`w3.terrainMapSize.${which}`, { quiet: true }).catch(() => {});
  /** True, with a warning, when the view is lost: then nothing is edited (see lostViews). */
  const refuseLost = () => { if (sess.glDead) void w3.window.showWarning(VIEW_LOST); return sess.glDead; };
  const undo = () => { if (refuseLost()) return; if (d.at > 0) { const e = history[--d.at]; e.undo(); changed(e); } else resizeStep("undo"); };
  const redo = () => { if (refuseLost()) return; if (d.at < history.length) { const e = history[d.at++]; e.redo(); changed(e); } else resizeStep("redo"); };
  const pushEdit = (e: Edit) => {
    // A read-only terrain takes no edit: one that got this far (the edits refuse before they change anything) is
    // taken back, with no undo step and nothing unsaved.
    if (!sess.editable) {
      e.undo();
      changed(e);
      void w3.window.showWarning(lockedText ?? "This terrain is read-only.");
      return;
    }
    // A stroke commits here, not through changed(): the view layers follow every edit.
    d.refreshLayersSoon();
    notifyGroups(e);
    // Other modules (TerrainService.onDidEdit) hear of every edit, not only of undo and redo.
    if (toolGroups.liveLists === liveLists) toolGroups.edited({ terrain: e.terrain, objects: e.objects });
    d.shadowEditsSoon();
    minimapStale.set();
    d.occupancyPromise = d.walkPromise = d.maskPromise = d.destructablePromise = d.standingPromise = null;
    if (d.keyPress === "repeat" && d.keyStep && history[d.at - 1] === d.keyStep && d.at === history.length && mark.isDirty(d.at) && !mark.pending(d.at)) {
      history[d.at - 1] = d.keyStep = joinSteps(d.keyStep, e);
      doc.setDirty(true);
      return;
    }
    mark.truncated(d.at);
    history.length = d.at;
    history.push(e);
    d.at = history.length;
    d.keyStep = d.keyPress ? e : null;
    doc.setDirty(mark.isDirty(d.at));
  };
  /** Runs a key's edit; however long the key is held, it's one undo step. */
  const byKey = (repeat: boolean, edit: () => void) => {
    d.keyPress = repeat ? "repeat" : "first";
    try { edit(); } finally { d.keyPress = null; }
  };
  /** A finished terrain stroke as one undo step; objects on the edited ground follow it (doodads with a fixed
   *  height, flag 4, keep theirs). `specials`: a cliff brush stroke, after which the special doodads that no longer
   *  fit their cliff leave war3map.doo in the same undo step (lib/terrain/specialfit.ts), as in the World Editor. */
  const commitTerrain = (st: { corners: number[]; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean }, pasted = false): boolean => {
    if (enforceWater()) {
      // Enforce Water Height Limits: water pushed against the limit of the stored level is cut off
      // there and loses its shape, so the whole edit is refused instead.
      const word = () => st.corners.map((i) => ({ hasWater: terrain.corners[i].hasWater, rawWater: terrain.corners[i].rawWater, height: pasted ? undefined : terrain.corners[i].height }));
      // A paste brings its own water word (the stored level, cut off at the end) with its ground: no height of
      // the target's says where that water was meant to lie, so a level at either end counts.
      const after = word();
      st.undo();
      const hits = waterLimitHits(word(), after);
      if (hits.length) {
        // A tile or cliff type the refused edit added goes with it (claimDefaultCliffType, ensureTile).
        if (d.pendingTiles) { restoreTiles(terrain, d.pendingTiles); d.pendingTiles = null; void d.syncTileList(); minimapStale.set(); }
        if (st.cliffs) d.replanCliffs(); else void d.replanShore();
        renderer.terrainChanged();
        redraw();
        void w3.window.showWarning(waterLimitText(hits.length));
        return false;
      }
      st.redo();
    }
    const follow = d.groundFollowers(st.corners);
    const setZ = (z: number[]) => follow.forEach((p, i) => { p.position = [p.position[0], p.position[1], z[i]]; });
    const zBefore = follow.map((p) => p.position[2]);
    const zAfter = follow.map((p) => d.groundFor(p.id, p.position[0], p.position[1]));
    const moved = zAfter.some((z, i) => Math.abs(z - zBefore[i]) > 0.01);
    const tilesBefore = d.pendingTiles;
    d.pendingTiles = null;
    const tilesAfter = tilesBefore ? tileSnapshot(terrain) : null;
    const putTiles = (s: ReturnType<typeof tileSnapshot> | null) => { if (!s) return; restoreTiles(terrain, s); void d.syncTileList(); minimapStale.set(); };
    // The specials the stroke leaves without their cliff; under a partial load only those wholly in the open part.
    const dooDoc = sess.dooFile?.doc;
    const specialsBefore = st.specials && dooDoc && Array.isArray(dooDoc.specials) ? dooDoc.specials as unknown[] : null;
    const specialsKept = specialsBefore
      ? specialsAfterCliffs(terrain, specialsBefore, (id) => sess.objects.specialSizes.get(id), partial ? (i) => partial!.corners[i] === OPEN_CORNER : undefined)
      : null;
    const specialsAfter = specialsKept?.removed.length ? specialsKept.kept : null;
    const putSpecials = (list: unknown[] | null) => { if (list && dooDoc) dooDoc.specials = list; };
    // Before pushEdit: a refused edit's undo puts them back.
    putSpecials(specialsAfter);
    pushEdit({
      undo: () => { st.undo(); putTiles(tilesBefore); if (moved) setZ(zBefore); putSpecials(specialsAfter && specialsBefore); },
      redo: () => { putTiles(tilesAfter); st.redo(); if (moved) setZ(zAfter); putSpecials(specialsAfter); },
      terrain: true, objects: moved || !!specialsAfter,
    });
    if (moved || specialsAfter) { if (moved) setZ(zAfter); d.objectsTouched = true; void d.rebuildObjects(); } else refloat();
    if (st.cliffs) d.replanCliffs(); else void d.replanShore();
    renderer.terrainChanged();
    redraw();
    return true;
  };
  return {
    pushEdit, refuseLost, commitTerrain, undo, redo, liveLists, byKey, notifyGroups,
  };
}
