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
import { type Stale, SaveMark } from "./savemark";
import { type TerrainModels } from "./terrainmodels";
import { type ViewObjects } from "./viewobjects";
import { type Placed } from "./objects";
import type { TerrainSession } from "./session";

/** What createEditHistory needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface EditHistoryHost {
  readonly toolGroups: TerrainToolRegistry;
  readonly VIEW_LOST: "The terrain editor's 3D view stopped (the graphics device was reset): nothing is edited there until it comes back. Saving works; if it doesn't come back, save, then reopen the editor.";
  readonly enforceWater: () => boolean;
  readonly minimapStale: Stale;
  readonly groupInsts: Map<string, TerrainToolGroupInstance>;
  readonly syncTileList: () => Promise<void>;
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly replanCliffs: TerrainModels["replanCliffs"];
  readonly replanShore: TerrainModels["replanShore"];
  objectsTouched: boolean;
  readonly shadowEditsSoon: () => void;
  readonly refloat: () => void;
  readonly groundFollowers: (corners: number[]) => Placed[];
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly areaPanel: () => boolean;
  readonly showAreaPanel: () => Promise<void>;
  readonly invalidateOccupancy: () => void;
  readonly refreshLayersSoon: () => void;
}

/** How many undo steps are kept, and how many bytes of saved corners they may hold together. */
export const HISTORY_STEPS = 200;
export const HISTORY_BYTES = 256 * 1024 * 1024;

/** The oldest steps go once the history is past its caps (steps, or the corners the steps hold): they can't be undone
 *  any more. The newest step stays whatever its size. Returns how many went. */
export function capHistory(history: { bytes?: number }[], mark: SaveMark, steps = HISTORY_STEPS, limit = HISTORY_BYTES): number {
  let bytes = 0, keep = history.length;
  for (let i = history.length - 1; i > 0; i--) {
    bytes += history[i].bytes ?? 0;
    if (i < history.length - 1 && (history.length - i > steps || bytes > limit)) { keep = history.length - 1 - i; break; }
  }
  const n = history.length - keep;
  if (n > 0) { history.splice(0, n); mark.dropped(n); }
  return n;
}

export function createEditHistory(sess: TerrainSession, d: EditHistoryHost) {
  const { renderer, doc, redraw, w3, lockedText, terrain, partial } = sess;
  const { groupInsts, toolGroups, minimapStale, refloat, VIEW_LOST, enforceWater } = d;
  /** Undo history; `at` edits are applied, `mark` knows which position the files match. */
  const history: Edit[] = [];
  let at = 0;
  const mark = new SaveMark();
  /** Counts every change of the terrain or the placed objects (each goes past notifyGroups): the judged start
   *  previews (StartJudge) are judged again after one. */
  let edits = 0;
  /** While a key edits: whether it's the first press or a repeat of a held key. */
  let keyPress: "first" | "repeat" | null = null;
  /** The undo step a held key is building; a repeat joins it. */
  let keyStep: Edit | null = null;
  /** The tile lists as they were before the first tile an edit added under custom-tilesets 0 (ensureTile); the
   *  commit that follows takes it, so its undo puts the lists back (the flag, and the list drawn). */
  let pendingTiles: ReturnType<typeof tileSnapshot> | null = null;
  const notifyGroups = (e: Edit) => { edits++; for (const g of groupInsts.values()) g.changed?.({ terrain: e.terrain, objects: e.objects }); };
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
    d.invalidateOccupancy();
    if (e.terrain && d.areaPanel()) void d.showAreaPanel();
    if (e.terrain) { d.replanCliffs(); renderer.terrainChanged(); if (!e.objects) refloat(); }
    if (e.objects) { d.objectsTouched = true; if (!e.listOps) void d.rebuildObjects(); }
    d.shadowEditsSoon();
    d.refreshLayersSoon();
    doc.setDirty(mark.isDirty(at));
    redraw();
  };
  // Past its own steps, undo and redo go on to a map resize (Map Size), which reopens the editor.
  const resizeStep = (which: "undo" | "redo") => void w3.commands.execute(`w3.terrainMapSize.${which}`, { quiet: true }).catch(() => {});
  /** True, with a warning, when the view is lost: then nothing is edited (see lostViews). */
  const refuseLost = () => { if (sess.glDead) void w3.window.showWarning(VIEW_LOST); return sess.glDead; };
  const undo = () => { if (refuseLost()) return; if (at > 0) { const e = history[--at]; e.undo(); changed(e); } else resizeStep("undo"); };
  const redo = () => { if (refuseLost()) return; if (at < history.length) { const e = history[at++]; e.redo(); changed(e); } else resizeStep("redo"); };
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
    d.invalidateOccupancy();
    if (keyPress === "repeat" && keyStep && history[at - 1] === keyStep && at === history.length && mark.isDirty(at) && !mark.pending(at)) {
      history[at - 1] = keyStep = joinSteps(keyStep, e);
      doc.setDirty(true);
      return;
    }
    mark.truncated(at);
    history.length = at;
    history.push(e);
    capHistory(history, mark);
    at = history.length;
    keyStep = keyPress ? e : null;
    doc.setDirty(mark.isDirty(at));
  };
  /** Runs a key's edit; however long the key is held, it's one undo step. */
  const byKey = (repeat: boolean, edit: () => void) => {
    keyPress = repeat ? "repeat" : "first";
    try { edit(); } finally { keyPress = null; }
  };
  /** Combines two sequential edits into one undo step; if `first` returns false, `second` is skipped. */
  const joinPair = (first: () => boolean, second: () => void) => {
    keyStep = null;
    keyPress = "first";
    let ok = false;
    try { ok = first(); } catch (e) { keyPress = null; keyStep = null; throw e; }
    if (!ok) { keyPress = null; keyStep = null; return; }
    keyPress = "repeat";
    try { second(); } finally { keyPress = null; keyStep = null; }
  };
  /** A finished terrain stroke as one undo step; objects on the edited ground follow it (doodads with a fixed
   *  height, flag 4, keep theirs). `specials`: a cliff brush stroke, after which the special doodads that no longer
   *  fit their cliff leave war3map.doo in the same undo step (lib/terrain/specialfit.ts), as in the World Editor. */
  const commitTerrain = (st: { corners: number[]; bytes?: number; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean }, pasted = false): boolean => {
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
        if (pendingTiles) { restoreTiles(terrain, pendingTiles); pendingTiles = null; void d.syncTileList(); minimapStale.set(); }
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
    const tilesBefore = pendingTiles;
    pendingTiles = null;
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
    // Objects that only followed the ground are placed again where they stand (viewobjects.ts moved); specials that
    // left with their cliff need the rebuild.
    const inPlace = moved && !specialsAfter;
    const followed = () => { if (inPlace) { d.objectsTouched = true; void sess.objects.moved(follow); } };
    // Before pushEdit: a refused edit's undo puts them back.
    putSpecials(specialsAfter);
    pushEdit({
      undo: () => { st.undo(); putTiles(tilesBefore); if (moved) setZ(zBefore); putSpecials(specialsAfter && specialsBefore); followed(); },
      redo: () => { putTiles(tilesAfter); st.redo(); if (moved) setZ(zAfter); putSpecials(specialsAfter); followed(); },
      terrain: true, objects: moved || !!specialsAfter, bytes: st.bytes, listOps: inPlace,
    });
    if (inPlace) { setZ(zAfter); followed(); } else if (moved || specialsAfter) { if (moved) setZ(zAfter); d.objectsTouched = true; void d.rebuildObjects(); } else refloat();
    if (st.cliffs) d.replanCliffs(); else void d.replanShore();
    renderer.terrainChanged();
    redraw();
    return true;
  };
  return {
    mark, at: () => at, isDirty: () => mark.isDirty(at), edits: () => edits,
    stepPosition: () => ({ length: history.length, at }),
    clearHistory: () => { history.length = 0; at = 0; mark.reset(); },
    getPendingTiles: () => pendingTiles, setPendingTiles: (v: ReturnType<typeof tileSnapshot> | null) => { pendingTiles = v; },
    pushEdit, refuseLost, commitTerrain, undo, redo, liveLists, byKey, joinPair, notifyGroups,
  };
}
