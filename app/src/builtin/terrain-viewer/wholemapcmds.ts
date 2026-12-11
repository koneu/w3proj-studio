// A terrain editor's commands over the whole map: Reset Texture Variations, Reset Height Field and Adjust Cliff Levels,
// and Replace Cliff Type, Tiles, Doodads, Units (the commands are editorcommands.ts'; the dialog is replace.ts').

import { OBJECTS_SERVICE, type ObjectsService, type TerrainEditorHandle } from "../../extensions/services";
import { CornerUndo, MAX_CLIFF_TYPES } from "../../lib/terrain/cliffs";
import { resetVariations } from "../../lib/terrain/variation";
import { replaceSlots, replaceTileNames } from "../../lib/terrain/w3e";
import { adjustCliffLevels, cliffShiftRange, randomizeHeightField, resetHeightField } from "../../lib/terrain/wholemap";
import { replaceableBy, replaceableKinds } from "./aitools";
import { VIEW_LOST } from "./host";
import type { Placed } from "./objectskins";
import { replaceCorners, swapsOf, type ReplaceTypes } from "./replace";
import type { TerrainSession } from "./session";
import { cliffTypeUse } from "./tilecleanup";
import type { HeightMapGround, WholeMapGround } from "./toolhost";
import { exportHeightMap, importHeights, placeOf, wholePlace } from "../../lib/terrain/heightmap";
import { OPEN as OPEN_CORNER } from "../../lib/terrain/openset";
import { shapeCorners } from "../../lib/terrain/shapes";

export interface WholeMapDeps {
  /** One terrain undo step (history.ts); false when the water would go past the game's limits. */
  commitTerrain(st: { corners: number[]; bytes?: number; undo(): void; redo(): void; cliffs?: boolean }): boolean;
  readTileNames(): Promise<Map<string, string>>;
  handle: Pick<TerrainEditorHandle, "tilesets" | "cliffGroundTiles" | "objects">;
  /** The tilesets' own tile lists are read (groundart.ts). */
  ownReady: Promise<unknown>;
  tryEnsureTile(id: string): { slot: number | null; takeBack(): void };
  selectedEntries(): Placed[];
  replaceEntries(entries: Placed[], swaps: Record<string, string>, newVariations?: boolean, room?: boolean): Promise<number>;
  keysToMap(): void;
}

export function createWholeMapCommands(session: TerrainSession, deps: WholeMapDeps) {
  const { w3, terrain, el } = session;
  const { commitTerrain, readTileNames, handle, ownReady, tryEnsureTile, selectedEntries, replaceEntries, keysToMap } = deps;
  const resetGround = () => {
    if (!session.editable) throw new Error("This terrain is read-only.");
    if (session.glDead) throw new Error(VIEW_LOST);
    const log = new CornerUndo();
    if (!resetVariations(terrain, log)) return false;
    commitTerrain(log.step(terrain));
    return true;
  };
  // Reset Height Field and Adjust Cliff Levels: the whole map's ground, one undo step each. What stands on the
  // ground follows it (commitTerrain), doodads with a height of their own stay, as in the World Editor.
  const wholeGround = (change: (log: CornerUndo) => number | string): number | string => {
    if (!session.editable) throw new Error("This terrain is read-only.");
    if (session.glDead) throw new Error(VIEW_LOST);
    const log = new CornerUndo();
    const r = change(log);
    if (typeof r === "string" || r === 0) return r;
    return commitTerrain({ ...log.step(terrain), cliffs: true }) ? r : "Not done: the water would go past the game's limits.";
  };
  const wholeGroundCmds: WholeMapGround = {
    resetHeightField: (random) => wholeGround((log) => random ? randomizeHeightField(terrain, random, log) : resetHeightField(terrain, log)),
    adjustCliffLevels: (by) => wholeGround((log) => adjustCliffLevels(terrain, by, log)),
    range: () => cliffShiftRange(terrain),
  };
  // Export and Import Height Map (lib/terrain/heightmap.ts). An import is one undo step through the same commit as a
  // brush stroke's; only ground words change, and the closed subterrains of a partial load stay as they are.
  const heightMapCmds: HeightMapGround = {
    place: (shape) => shape ? placeOf(terrain, shapeCorners(terrain, shape).map((c) => c.i)) : wholePlace(terrain),
    export: (place, cliffs) => exportHeightMap(terrain, place, cliffs),
    import: (place, img, options) => {
      if (!session.editable) throw new Error("This terrain is read-only.");
      if (session.glDead) throw new Error(VIEW_LOST);
      const open = session.partial ? { rect: place.rect, mask: new Set([...(place.mask ?? allIn(place.rect))].filter((i) => session.partial!.corners[i] === OPEN_CORNER)) } : place;
      if (open.mask && !open.mask.size) return "Not done: that area is in subterrains that are closed.";
      const log = new CornerUndo();
      const r = importHeights(terrain, open, img, options, (i) => log.touch(terrain, i));
      if (!r.changed.length) return r;
      return commitTerrain({ ...log.step(terrain), cliffs: true }) ? r : "Not done: the water would go past the game's limits.";
    },
  };
  /** Every corner index of a rectangle. */
  const allIn = (r: { x0: number; y0: number; x1: number; y1: number }) => {
    const out: number[] = [];
    for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) out.push(y * terrain.width + x);
    return out;
  };
  // ---- Replace Cliff Type, Tiles, Doodads, Units (commands; the dialog is in replace.ts) -------------------
  const replaceTypes: ReplaceTypes = {
    choices: async (kind) => {
      const names = await readTileNames();
      const tileLabel = (id: string) => `${names.get(id) ?? id} (${id})`;
      if (kind === "tiles") {
        const own = (await handle.tilesets().catch(() => [])).find((s) => s.id === terrain.tileset)?.tiles ?? [];
        // With the flag 0 by the list drawn and the own list whole, as the World Editor's boxes (replaceTileNames).
        const from = replaceTileNames(terrain, own).map(({ id, count }) => ({ id, label: tileLabel(id), count }));
        return { from, to: [...from, ...own.filter((id) => !from.some((f) => f.id === id)).map((id) => ({ id, label: tileLabel(id), count: 0 }))], selected: 0 };
      }
      if (kind === "cliffs") {
        // Counted by cliff type number, the w3e's cliff list, not through the ground tile list (which with the
        // flag 0 isn't the one drawn): cliffTypeUse.
        const cliffData = session.terrainModels.cliffData;
        const use = cliffData ? cliffTypeUse(terrain, cliffData.types) : [];
        const from = handle.cliffGroundTiles().flatMap((g, n) => (g ? [{ id: g, label: `${tileLabel(g)} cliff`, count: use[n] ?? 0 }] : []));
        return { from, to: from, selected: 0 };
      }
      const { list, fits } = replacePool(kind);
      const counts = new Map<string, number>();
      for (const p of list) if (fits(p)) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
      const from = await Promise.all([...counts].map(async ([id, count]) => ({ id, label: `${(await objects?.name(id).catch(() => undefined)) ?? id} (${id})`, count })));
      from.sort((a, b) => a.label.localeCompare(b.label));
      return { from, to: from, selected: selectedEntries().filter((p) => list.includes(p) && fits(p)).length };
    },
    pickType: async (kind, from) => {
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
      const fromKind = handle.objects.type(from)?.kind ?? (kind === "doodads" ? "w3d" : "w3u");
      const chosen = await objects.pick(el, { title: `Replace ${from} with…`, kinds: kind === "units" ? ["w3u"] : replaceableKinds([fromKind]) });
      keysToMap();
      return chosen ? { id: chosen.id, label: `${chosen.name} (${chosen.id})` } : null;
    },
    run: async (kind, req) => {
      if (!session.editable) throw new Error("This terrain is read-only.");
      if (session.glDead) throw new Error(VIEW_LOST);
      if (kind === "tiles" || kind === "cliffs") {
        let from: number | number[], to: number, takeBack = () => {};
        if (kind === "tiles") {
          // The tiles by the list drawn (with the flag 0 the tileset's own: replaceTileNames), once the own lists are read.
          await ownReady;
          if (session.glDead) throw new Error(VIEW_LOST);
          const names = replaceTileNames(terrain, session.groundArt.ownTiles?.get(terrain.tileset)).map((n) => n.id);
          if (!names.includes(req.from)) throw new Error(`${req.from} isn't one of this map's ground tiles: ${names.join(", ")}.`);
          // From here to the commit there is no wait: a run that replaces nothing takes the added tile back.
          const added = tryEnsureTile(req.to);
          if (added.slot === null) throw new Error(`This map has ${terrain.groundTiles.length} ground tiles, the most its file can hold: remove one first.`);
          to = added.slot;
          takeBack = added.takeBack;
          // Taken after adding: that may have settled the list (settleDrawnList), each slot drawn as before.
          from = replaceSlots(terrain, req.from, session.groundArt.ownTiles?.get(terrain.tileset));
          if (!from.length) { takeBack(); return 0; }
        } else {
          const grounds = handle.cliffGroundTiles();
          if (!grounds.length) throw new Error("The game's cliff types aren't read yet. Try again in a moment.");
          from = grounds.indexOf(req.from);
          to = grounds.indexOf(req.to);
          if (from < 0 || to < 0) throw new Error(`The map's cliff types are those of ${grounds.join(", ")}.`);
          if (to >= MAX_CLIFF_TYPES) throw new Error(`${req.to}'s cliff is entry ${to} of the map's cliff list, but a corner can name only the first ${MAX_CLIFF_TYPES} (0 to ${MAX_CLIFF_TYPES - 1}).`);
        }
        const log = new CornerUndo();
        const changed = replaceCorners(terrain, kind === "tiles" ? "texture" : "cliffTexture", from, to, !!req.swap, log);
        if (!changed.length) { takeBack(); return 0; }
        commitTerrain({ ...log.step(terrain), cliffs: true });
        return changed.length;
      }
      const { list, fits } = replacePool(kind);
      const type = handle.objects.type(req.to), was = handle.objects.type(req.from);
      if (!type) throw new Error(`"${req.to}" isn't an object type here.`);
      if (!fits({ id: req.to } as Placed) || (was && !replaceableBy(was.kind, type.kind))) throw new Error(`${req.from} can't become ${req.to}: ${kind === "units" ? "units stay units" : "doodads and destructables stay among them"}.`);
      const pool = req.selectedOnly ? selectedEntries().filter((p) => list.includes(p)) : list;
      return replaceEntries(pool.filter(fits), swapsOf(req), kind === "doodads" && !!req.resetVariations, true);
    },
  };
  /** The placed objects a Replace command works on, and which of them it may change (units: not start locations or items). */
  const replacePool = (kind: "doodads" | "units") => kind === "doodads"
    ? { list: session.dooFile?.list ?? [], fits: (_p: Placed) => true }
    : { list: session.unitsFile?.list ?? [], fits: (p: Placed) => p.id !== "sloc" && (handle.objects.type(p.id)?.kind ?? "w3u") === "w3u" };
  return { resetGround, wholeGroundCmds, heightMapCmds, replaceTypes };
}
