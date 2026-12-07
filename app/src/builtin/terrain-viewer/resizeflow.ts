// Map Size and Camera Bounds in the terrain editor (TerrainEditorHandle.resizeMap): what a resize would remove, the
// checks before it writes anything, and the writing of every file at the new size, kept for Undo Resize (resizeundo.ts).
// The editor is made again on the new files in its tab afterwards. Taken out of the terrain editor (index.ts): the
// placed files, the save and the editor's place among the open ones come through the session and the host.

import { mapDocProblem, shadowFileProblem, updateMinimapIcons as writeMinimapIcons } from "./derive";
import { readFile } from "./projectfiles";
import { errorText, isNotFoundError } from "../../lib/oserror";
import type { Placed } from "./objectskins";
import { buildMinimap, minimapSettings } from "./minimapgen";
import { buildPathingMap, specialsOf, type PathingData } from "./pathmap";
import { savePlacedFile, unreadPlaced, type PlacedFile } from "./placement";
import { readPathingOverrides } from "../../lib/terrain/pathingfile";
import { meleeFlagsAfter, type MeleeInfo } from "../../lib/terrain/owner";
import { meleeFiles, startsPastPlayable, startSurroundings, validStartPlace, type StartSurroundings } from "../../lib/terrain/meleesave";
import { readMapDocStrict, stringNumbersTaken } from "../../lib/formats/mapdoc";
import { addLocaleStrings, isLocaleWts } from "../../lib/formats/localewts";
import { readWts, StringTable, writeWts } from "../../lib/formats/wts";
import { inArea, playableArea } from "../../lib/terrain/area";
import { borderFlags } from "./selectionkeys";
import { resizedSize, cameraBounds, camerasAfterResize, applyResizePathing, doodadStays, infoAfterResize, planPathingOverrides, playableSize, resizedCameraZoom, resizeGrid, resizeProblem, resizeSpecials, resizeTerrain, startAfterResize, unitHalf, unitStays, worldRect, type Sides } from "../../lib/terrain/resize";
import { savedTerrain, markMapEdge, writeW3e, type Terrain } from "../../lib/terrain/w3e";
import { writeTerrainBytes } from "../../lib/terrain/w3etext";
import { beginResize, resizeHistory, settleWithin } from "../../lib/terrain/resizeundo";
import { withAllSubterrainsOpen } from "../../lib/terrain/openall";
import type { OpenedEditor } from "./editorshare";
import type { TerrainSession } from "./session";

/** How long a resize or its undo waits for the rebuild due from the last edit. */
export const SETTLE_LIMIT = 5 * 60_000;
/** The string table a resize adds the w3i's texts to (infoAfterResize). */
const RESIZE_WTS = "map/war3map.wts";

/** What a resize needs of the editor besides the session. */
export interface ResizeFlowHost {
  /** The editor has unsaved edits. */
  dirty(): boolean;
  /** The editor's save (none for a read-only one). */
  save(): Promise<void> | undefined;
  /** This editor as the extension lists it among the open ones. */
  record(): OpenedEditor;
  /** The open editor of one of the project's terrain files. */
  editorOf(path: string): OpenedEditor | null;
  /** The editor of `path` made again in its tab (or opened). */
  rebuildEditor(path: string): Promise<void>;
  /** From now on the editor holds the old map and saves nothing (see index.ts `superseded`); false: it doesn't. */
  setSuperseded(on: boolean): void;
  /** The view's border (the map's camera bounds) read again. */
  loadBorder(): Promise<void>;
  /** A unit type's building footprint read (into buildingCells). */
  loadCells(id: string): Promise<void>;
  buildingCells: ReadonlyMap<string, [number, number] | null>;
  /** The game's pathing tables, once something read them. */
  pathingData(): Promise<PathingData> | null;
  flagsOf(e: Placed): number | undefined;
  /** The placement files in the World Editor's version 13, as every save writes them. */
  upgradeUnits(f: PlacedFile): void;
  upgradeDoodads(f: PlacedFile): void;
  /** The ground tiles of the cliff types a terrain's cliffs are drawn with. */
  cliffGroundOf(t: Terrain): string[];
  /** Every tool group's pathing filter applied to wpm bytes. */
  filterPathing(wpm: Uint8Array): void;
  /** Edits a JSON-backed map file (derive.ts editMapDoc); `change` returning false skips the write. */
  editDoc(name: string, change: (d: Record<string, unknown>) => void | boolean): Promise<void>;
}

export function createResizeFlow(sess: TerrainSession, d: ResizeFlowHost) {
  const { w3, doc, terrain, partial, editable, lockedText, objects, groundArt, projectObjects } = sess;
  const { record, editorOf, rebuildEditor, loadBorder, loadCells, buildingCells, flagsOf, upgradeUnits, upgradeDoodads, cliffGroundOf, filterPathing, editDoc } = d;
  /** The minimap icons (war3map.mmp) of the placed units on a terrain; none when the map has no units file. */
  const updateMinimapIcons = async (t: Terrain, units: Placed[] | undefined = sess.unitsFile?.list) => {
    if (sess.unitsFile && units) await writeMinimapIcons(w3, t, units);
  };
  /** Map Size and Camera Bounds (TerrainEditorHandle.resizeMap): one resize, undo or redo at a time (see
   *  ResizeHistory.exclusive). */
  const resizeMap = (change: Sides, complements: Sides): Promise<{ removed: number }> =>
    resizeHistory.exclusive(() => (partial ? resizeAllOpen(change, complements) : resizeLocked(change, complements)));
  /** Map Size with subterrains closed: it changes every subterrain on the map's edges and writes the map at another
   *  size, which this partial load can't. Every subterrain is opened for it (the editor reopens on the whole map,
   *  which resizes), then the ones open now are opened again (withAllSubterrainsOpen). What the resize removes in
   *  the closed subterrains wasn't counted when it was asked about (resizeRemovals sees the open ones): more is
   *  asked about again. */
  const resizeAllOpen = async (change: Sides, complements: Sides): Promise<{ removed: number }> => {
    if (!editable) throw new Error(lockedText ?? "This map is read-only.");
    const problem = resizeProblem(terrain, change, complements);
    if (problem) throw new Error(problem);
    const told = await resizeRemovals(change, complements);
    // This editor's unsaved changes are saved first: it reopens on the whole map.
    if (d.dirty()) await d.save();
    const root = w3.workspace.project()?.root;
    return withAllSubterrainsOpen(w3, "Map Size", async () => {
      // The editor opened again on the whole map (Open Subterrains reopens it).
      let whole: OpenedEditor | null = null;
      for (let n = 0; n < 600 && !whole; n++) {
        if (w3.workspace.project()?.root !== root) throw new Error("Map Size: another project was opened. Nothing was changed.");
        const e = editorOf(doc.path);
        if (e && e !== record()) { await e.ready(); if (editorOf(doc.path) === e) whole = e; }
        else await new Promise((done) => setTimeout(done, 100));
      }
      if (!whole) throw new Error("Map Size: the terrain editor didn't open again on the whole map. Nothing was changed.");
      if (whole.partial) throw new Error("Map Size: the terrain editor opened again with subterrains still closed. Nothing was changed.");
      const removed = await whole.handle.resizeRemovals(change, complements);
      if (removed > told) {
        const more = removed - told;
        const pick = await w3.window.showWarning(`The closed subterrains hold ${more} more object${more === 1 ? "" : "s"} the new map size removes (${removed} in all: doodads on or past the new edge, units and items outside the playable area, cameras outside the camera bounds). Resize anyway?`, "Resize", "Cancel");
        if (pick !== "Resize") throw new Error("Map Size: cancelled. Nothing was changed.");
      }
      return whole.resizeHeld(change, complements);
    });
  };
  /** The files a resize rewrites that are in the project but can't be read (absent ones are fine). */
  const resizeReadProblems = async (): Promise<string[]> => {
    const out: string[] = [];
    // The placed objects are what the resize writes the doodad and unit files from: none loaded while the file is
    // there means it couldn't be read when the editor opened.
    if (projectObjects) {
      await objects.firstLoad.catch(() => {});
      out.push(...unreadPlaced(w3, sess.dooFile, sess.unitsFile));
    }
    // The object data too: the new pathing, the minimap and its icons are made from it.
    for (const name of ["war3map.w3i", "war3map.w3r", "war3map.w3c", "war3map.w3d", "war3map.w3b", "war3map.w3u", "war3mapSkin.w3u"]) {
      const p = await mapDocProblem(w3, name);
      if (p) out.push(p);
    }
    await readPathingOverrides((p) => w3.workspace.readText(p)).catch((e) => out.push(errorText(e)));
    const shd = await shadowFileProblem(w3);
    if (shd) out.push(shd);
    return out;
  };
  const resizeLocked = async (change: Sides, complements: Sides): Promise<{ removed: number }> => {
    if (!editable) throw new Error(lockedText ?? "This map is read-only.");
    // A split terrain resizes every subterrain (the canvas, those on its edges, the cut ones): only with all open
    // (resizeMap opens them for it: resizeAllOpen).
    if (partial) throw new Error("The map size changes every subterrain on its edges, and some are closed: open them all (Open Subterrains…) first. Nothing was changed.");
    const problem = resizeProblem(terrain, change, complements);
    if (problem) throw new Error(problem);
    // A file the resize must rewrite that is there but can't be read would be left at the old size (a half-resized
    // map): refused before anything is written. An absent one is skipped, as always.
    const unread = await resizeReadProblems();
    if (unread.length) throw new Error(`The map wasn't resized: ${unread.join("; ")}. Nothing was changed.`);
    // The messages already on screen: an undo withdraws only those the resize brought.
    const shownBefore = new Set<unknown>(document.querySelectorAll(".toast"));
    // Work still due from the last edit (pathing, shadows, minimap, script) is done first: it would land on the new files otherwise.
    await settleWithin(() => w3.commands.execute("w3.terrain.settle"), SETTLE_LIMIT);
    await w3.commands.execute("w3.script.settle").catch(() => {});
    // This editor's own unsaved changes are saved first: the files are rewritten below. A saved editor isn't saved
    // again: a save redoes pathing, shadows and the minimap, which takes minutes on a big map, and the resize
    // makes them anew below.
    if (d.dirty()) await d.save();
    // From here on this editor's in-memory map is the old one (see superseded); a save of it still running ends
    // first (the save queue: this one is refused when its turn comes), before anything is kept or written.
    d.setSuperseded(true);
    await d.save()?.catch(() => {});
    // Every file the resize rewrites is kept, for Undo Resize (Map Size); if it fails halfway they go back.
    // Nothing written yet when keeping them fails: the editor stays as it was.
    const session = await beginResize(w3.workspace, doc.path, "Resize map", shownBefore).catch((e: unknown) => { d.setSuperseded(false); throw e; });
    // The editor opens again on the new terrain (or, after a failure, on the old), still inside the lock: an undo
    // waiting for it finds the editor of the new files, not this one closing.
    const reopen = async () => {
      try {
        // A rebuild still planned is for the terrain this editor had.
        await w3.commands.execute("w3.terrain.dropRebuild").catch(() => {});
        // Made again in its tab (inplace.ts), which stays where it is and in front or not as it was.
        await rebuildEditor(doc.path);
      } catch (e) {
        void w3.window.showError(`The terrain editor couldn't be opened again: ${(e as Error).message ?? e}`);
      }
    };
    try {
      const r = await applyResize(change, complements);
      // The script the new files make, and the destructables' flags that follow it into war3map.doo, are the
      // resize's too: done before its files are kept, or Undo Resize would take them for a change made since.
      await w3.commands.execute("w3.script.settle").catch(() => {});
      await session.finish();
      await reopen();
      return r;
    } catch (e) {
      await session.abort().catch((x) => w3.window.showError(`The map's files couldn't be put back after the failed resize: ${(x as Error).message ?? x}. Restore the checkpoint.`));
      await reopen();
      throw e;
    }
  };
  /** Which placed objects a resize to `next` (only its size and offset are read) keeps, as the World Editor:
   *  doodads strictly inside the new map (doodadStays), units and items with their footprint or collision size
   *  in the playable area (unitStays, unitHalf). Start locations always stay: they are moved inside. */
  const resizeRules = async (next: Pick<Terrain, "offsetX" | "offsetY" | "width" | "height">, complements: Sides) => {
    const rect = worldRect(next), edge = playableArea({ cameraComplements: complements }, next);
    // What each unit type takes up: half a building's footprint, another unit's collision size (none known: its centre alone).
    const half = new Map<string, [number, number]>();
    for (const id of new Set(sess.unitsFile?.list.map((p) => p.id) ?? [])) {
      if (id === "sloc") continue;
      await loadCells(id).catch(() => { /* its centre alone */ });
      const shape = await (d.pathingData() ?? Promise.resolve(null)).then((data) => data?.unitShape(id) ?? null).catch(() => null);
      half.set(id, unitHalf(buildingCells.get(id), shape?.collision));
    }
    const stays = (p: Placed, doodad: boolean) => p.id === "sloc"
      || (doodad ? doodadStays(p.position[0], p.position[1], rect) : unitStays(p.position[0], p.position[1], half.get(p.id) ?? [0, 0], edge));
    return { rect, edge, stays };
  };
  /** The map's camera objects (war3map.w3c), for a resize: null when the file is absent; unreadable throws. */
  const resizeCameras = () => readMapDocStrict<{ cameras?: { targetX: number; targetY: number }[] }>(w3, "map/war3map.w3c.json");
  /** How many placed objects (special doodads included) and camera objects a resize would remove; changes nothing. */
  const resizeRemovals = async (change: Sides, complements: Sides): Promise<number> => {
    const [w, h] = resizedSize(terrain, change);
    const next = { offsetX: terrain.offsetX - change[0] * 128, offsetY: terrain.offsetY - change[2] * 128, width: w + 1, height: h + 1 };
    const { stays } = await resizeRules(next, complements);
    const specials = Array.isArray(sess.dooFile?.doc.specials) ? resizeSpecials(sess.dooFile.doc.specials as unknown[], terrain, change).removed : 0;
    // An unreadable file counts nothing here: the resize itself refuses it, saying which (resizeReadProblems).
    const cams = (await resizeCameras().catch(() => null))?.cameras ?? [];
    const camsGone = cams.length - camerasAfterResize(cams, cameraBounds({ ...terrain, ...next }, complements)).length;
    return (sess.dooFile?.list.filter((p) => !stays(p, true)).length ?? 0) + (sess.unitsFile?.list.filter((p) => !stays(p, false)).length ?? 0) + specials + camsGone;
  };
  /** The first string number a resize gives the w3i's plain texts (infoAfterResize): after every number the map's
   *  files refer to, the languages' tables have (stringNumbersTaken) and war3map.wts holds. Throws when one of those
   *  is there but can't be read: before anything is written. */
  const resizeFirstString = async (): Promise<number> => {
    await w3.workspace.filesReady();
    const wts = await readWts(w3.workspace, RESIZE_WTS).catch((e) => {
      if (isNotFoundError(e)) return null;
      throw new Error(`${RESIZE_WTS} is there but can't be read (${errorText(e)}), so the map's texts can't be given string numbers.`);
    });
    const taken = await stringNumbersTaken(w3, w3.workspace.files().map((f) => f.path));
    for (const [n] of wts === null ? [] : new StringTable(wts).entries()) taken.add(n);
    let max = 0;
    for (const n of taken) max = Math.max(max, n);
    return max + 1;
  };
  /** Adds the strings infoAfterResize made to war3map.wts (made when absent) and to every language's table, each
   *  read as it is now: a number something else took meanwhile for another text throws (addLocaleStrings), and the
   *  resize's files go back. The languages' tables first: a resize that stops after them leaves unused strings there. */
  const addResizeStrings = async (added: { num: number; text: string }[]) => {
    if (!added.length) return;
    for (const path of w3.workspace.files().map((f) => f.path).filter(isLocaleWts)) {
      const text = await readWts(w3.workspace, path);
      const out = addLocaleStrings(path, text, added);
      if (out !== text) await writeWts(w3.workspace, path, out);
    }
    const wts = await readWts(w3.workspace, RESIZE_WTS).catch((e) => { if (isNotFoundError(e)) return null; throw e; });
    await writeWts(w3.workspace, RESIZE_WTS, addLocaleStrings(RESIZE_WTS, wts ?? "﻿", added));
    if (wts === null) await w3.workspace.refresh();
  };
  const applyResize = async (change: Sides, complements: Sides): Promise<{ removed: number }> => {
    // Read before anything is written: a string table that can't be read stops the resize here.
    const firstString = await resizeFirstString();
    const next = resizeTerrain(terrain, change);
    // Read and moved before anything is written: one that can't be read stops the resize, one for another size is left
    // alone (see planPathingOverrides).
    const stored = await readPathingOverrides((p) => w3.workspace.readText(p));
    const plan = planPathingOverrides(stored, terrain, change);
    const { rect, edge, stays } = await resizeRules(next, complements);
    // Start locations (startAfterResize): one still inside the map stays where it is, past the playable edge or
    // not; one off the map is removed by the World Editor, whose save makes a new one at a random valid place
    // (a player needs one). Studio moves it to the valid place nearest to where it was (validStartPlace, with the
    // doodads that stay), else, when there is none or the game's tables can't tell, into the camera bounds.
    const pb = cameraBounds(next, complements);
    // The new map's edge marks first: the starts' pathing blocks the tiles past the playable map by them.
    markMapEdge(next, complements, true);
    let removed = 0, around: StartSurroundings | null = null, aroundRead = false;
    const movedStarts: { player: unknown; from: [number, number]; at: [number, number] }[] = [];
    for (const f of [sess.dooFile, sess.unitsFile]) {
      if (!f) continue;
      for (const p of f.list) {
        if (p.id !== "sloc") continue;
        const s = startAfterResize(p.position[0], p.position[1], rect, edge, pb);
        let outside = s.outside;
        if (!s.kept) {
          if (!aroundRead) { aroundRead = true; around = await startSurroundings(meleeFiles(w3), next, sess.dooFile ? JSON.stringify(sess.dooFile.doc) : null); }
          const from: [number, number] = [p.position[0], p.position[1]];
          const others = f.list.filter((o) => o !== p && stays(o, f === sess.dooFile));
          const valid = around ? validStartPlace(next, from, others, around) : null;
          const at = valid ?? s.at;
          if (valid) outside = !inArea(valid[0], valid[1], edge);
          [p.position[0], p.position[1]] = at;
          movedStarts.push({ player: (p as Placed & { player?: number }).player, from, at });
        }
        const flags = flagsOf(p);
        if (flags !== undefined) (p as Placed & { flags?: number }).flags = borderFlags(flags, outside);
      }
      const keep = f.list.filter((p) => stays(p, f === sess.dooFile));
      removed += f.list.length - keep.length;
      f.list.splice(0, f.list.length, ...keep);
      // The border itself moved, so anything can be on the other side of it now.
      if (f === sess.dooFile) {
        for (const p of keep) {
          const flags = flagsOf(p);
          if (flags !== undefined) (p as Placed & { flags?: number }).flags = borderFlags(flags, !inArea(p.position[0], p.position[1], edge));
        }
        // Special doodads are placed by tile: they move with their ground.
        if (Array.isArray(f.doc.specials)) {
          const moved = resizeSpecials(f.doc.specials as unknown[], terrain, change);
          f.doc.specials = moved.kept;
          removed += moved.removed;
        }
      }
      // In the World Editor's version 13 as every save writes them (upgradeUnits, upgradeDoodads): the old bytes
      // were kept above (beginResize), so Undo Resize puts the old version back.
      if (f === sess.unitsFile) upgradeUnits(f);
      if (f === sess.dooFile) upgradeDoodads(f);
      await savePlacedFile(w3, f);
    }
    await writeTerrainBytes(doc.path, writeW3e(savedTerrain(next, groundArt.ownTiles?.get(next.tileset), cliffGroundOf(next))), doc);
    let infoStrings: { num: number; text: string }[] = [];
    await editDoc("war3map.w3i", (info) => {
      // Its plain texts become strings of the table, the crest race and game data set as the editor's Map Size leaves them.
      infoStrings = infoAfterResize(info, firstString);
      info.cameraComplements = [...complements];
      info.cameraBounds = cameraBounds(next, complements);
      [info.playableWidth, info.playableHeight] = playableSize(next, complements);
      const zoom = resizedCameraZoom(info.cameraZoom as Parameters<typeof resizedCameraZoom>[0]);
      if (zoom) info.cameraZoom = zoom;
      for (const pl of (info.players as { id?: unknown; start: number[] }[] | undefined) ?? []) {
        const s = startAfterResize(pl.start[0], pl.start[1], rect, edge, pb);
        // Where its start location went: the player's, else the one that stood at the same point.
        const moved = movedStarts.find((m) => m.player !== undefined && m.player === pl.id) ?? movedStarts.find((m) => m.from[0] === pl.start[0] && m.from[1] === pl.start[1]);
        if (!s.kept) [pl.start[0], pl.start[1]] = moved?.at ?? s.at;
      }
      // A start left past the playable edge is "in an invalid position": the World Editor's save takes Melee off, as
      // for its other reasons the w3i and the units tell (meleeFlagsAfter: a game data set of 1 did in
      // resize-strings-border), here and not only when a later save of an editor happens to run.
      if (typeof info.flags === "number") info.flags = meleeFlagsAfter(info as unknown as MeleeInfo, sess.unitsFile?.list ?? [], startsPastPlayable(next, sess.unitsFile?.list ?? []));
    });
    await addResizeStrings(infoStrings);
    void loadBorder();
    // Regions are clipped to the map (those left outside go).
    await editDoc("war3map.w3r", (d) => {
      type R = { left: number; right: number; bottom: number; top: number };
      const list = (d.regions as R[] | undefined) ?? [];
      for (const r of list) {
        r.left = Math.max(r.left, rect.left); r.right = Math.min(r.right, rect.right);
        r.bottom = Math.max(r.bottom, rect.bottom); r.top = Math.min(r.top, rect.top);
      }
      d.regions = list.filter((r) => r.right > r.left && r.top > r.bottom);
    });
    // Camera objects outside the new camera bounds go, as the World Editor's Map Size removes them (resize.ts
    // camerasAfterResize). Absent: nothing to do; unreadable was refused before the resize.
    await editDoc("war3map.w3c", (d) => {
      const list = (d.cameras as { targetX: number; targetY: number }[] | undefined) ?? [];
      const kept = camerasAfterResize(list, pb);
      if (kept.length === list.length) return false;
      removed += list.length - kept.length;
      d.cameras = kept;
    });
    // Absent: none is made here. Unreadable since the check before the resize: it fails, and the files go back.
    const shd = await w3.workspace.readBytes("map/war3map.shd").catch((e) => { if (isNotFoundError(e)) return null; throw e; });
    if (shd) await w3.workspace.writeBytes("map/war3map.shd", resizeGrid(shd, terrain, change, 4));
    // Pathing and minimap from the new terrain. Pathing Editor overrides are by cell: they move
    // with the ground (cells that no longer exist go) and are applied to the new pathing here,
    // since the editor reopens on the new size only afterwards.
    const rf = (p: string) => readFile(w3, doc, p);
    const doodads = sess.dooFile?.list ?? [];
    // The terrain and doodads as written above, which what follows is made from (w3proj::derived).
    const root = w3.workspace.project()?.root;
    const sources = root ? await w3.backend.invoke<Record<string, string>>("derived_sources", { root }).catch(() => null) : null;
    const { wpm } = await buildPathingMap(w3, next, doodads, rf, w3.settings.get<number>("terrain.pathing.deepWater"), specialsOf(sess.dooFile?.doc));
    // Same size: the tool groups' own filters, as everywhere else.
    if (change.every((c) => c === 0)) filterPathing(wpm);
    const pathingText = applyResizePathing(wpm, plan, next, change);
    await w3.workspace.writeBytes("map/war3map.wpm", wpm);
    if (pathingText !== null) await w3.workspace.writeText(".w3proj/pathing.json", pathingText);
    await w3.workspace.writeBytes("map/war3mapMap.blp", await buildMinimap(w3, next, doodads, rf, minimapSettings(w3), w3.settings.get<number>("terrain.minimap.jpegQuality")));
    await updateMinimapIcons(next);
    if (root && sources && w3.workspace.project()?.root === root) await w3.backend.invoke("derived_record", { root, sources }).catch(() => {});
    return { removed };
  };
  return { resizeMap, resizeLocked, resizeRemovals };
}
