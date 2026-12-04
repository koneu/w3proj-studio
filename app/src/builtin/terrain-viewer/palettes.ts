// The map's palettes in the terrain editor: its ground tile list (reorder, remove, add the tiles an edit needs, remove
// the unused ones) and its cliff type list (add, remove, the World Editor's default), each change one undo step with
// the corners remapped, and the tiles' thumbnails. A partial load (Open Subterrains...) only appends: the lists are
// the whole map's. Taken out of the terrain editor (index.ts): the history and the redraws come through the host.

import { PARTIAL_PALETTE } from "./editorshare";
import { applyTileList, planRemoval, tileUse, unusedTiles } from "./tilecleanup";
import { type CliffType, weDefaultCliffType, cliffList, defaultCliffToAdd } from "./cliffs";
import { cliffListWith, planCliffRemoval, cliffEntryUse, applyCliffRemoval } from "./clifflist";
import { MAX_CLIFF_TYPES } from "../../lib/terrain/cliffs";
import { tileSnapshot, restoreTiles } from "../../lib/terrain/fragment";
import { readGroundTexture, tilePaths } from "./groundart";
import { decodeImage } from "../../lib/image/index.ts";
import { levelFor } from "../../lib/model/gltexture";
import { paintSlot, maxGroundTiles, settleDrawnList } from "../../lib/terrain/w3e";
import { customTilesFlag } from "../../lib/terrain/tilesets";
import { type Edit } from "./session";
import { type TerrainModels } from "./terrainmodels";
import { type Stale } from "./savemark";
import type { TerrainSession } from "./session";

/** What createPalettes needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface PalettesHost {
  readonly artMode: () => string;
  readonly VIEW_LOST: "The terrain editor's 3D view stopped (the graphics device was reset): nothing is edited there until it comes back. Saving works; if it doesn't come back, save, then reopen the editor.";
  readonly minimapStale: Stale;
  readonly pushEdit: (e: Edit) => void;
  readonly getPendingTiles: () => { ground: string[]; cliffs: string[]; custom: boolean; raw: number; } | null;
  readonly setPendingTiles: (v: { ground: string[]; cliffs: string[]; custom: boolean; raw: number; } | null) => void;
  readonly syncTileList: () => Promise<void>;
  readonly replanCliffs: TerrainModels["replanCliffs"];
}

export function createPalettes(sess: TerrainSession, d: PalettesHost) {
  const { partial, terrain, renderer, redraw, w3, doc } = sess;
  const { syncTileList, pushEdit, minimapStale, VIEW_LOST, artMode } = d;
  /** Changes the map's ground tile list: `tiles` is the new list, `map`
   *  gives each old index's new index. Corners and cliff types are
   *  remapped; one undo step. */
  const changeTileList = (tiles: string[], map: (oldIndex: number) => number) => {
    // The lists are the whole map's (terrain.json): with subterrains closed, only appending can't clash with them.
    if (partial && !terrain.groundTiles.every((t, i) => tiles[i] === t && map(i) === i)) throw new Error(PARTIAL_PALETTE);
    const snap = () => ({
      ground: [...terrain.groundTiles], cliffs: [...terrain.cliffTiles], custom: terrain.customTilesetsRaw,
      tex: terrain.corners.map((c) => c.texture), ctex: terrain.corners.map((c) => c.cliffTexture),
    });
    const restore = (v: ReturnType<typeof snap>) => {
      terrain.groundTiles = [...v.ground];
      terrain.cliffTiles = [...v.cliffs];
      terrain.customTilesetsRaw = v.custom;
      terrain.customTilesets = v.custom !== 0;
      terrain.corners.forEach((c, i) => { c.texture = v.tex[i]; c.cliffTexture = v.ctex[i]; });
      void syncTileList();
    };
    const before = snap();
    // Cliff types follow the ground tile order (see cliffs.ts); the custom tiles flag follows the list: exactly
    // the tileset's own (a template) isn't custom, as the World Editor writes it.
    applyTileList(terrain, tiles, map, sess.terrainModels.cliffData?.types ?? new Map<string, CliffType>(), sess.groundArt.ownTiles?.get(terrain.tileset));
    const after = snap();
    pushEdit({ undo: () => restore(before), redo: () => restore(after), terrain: true, objects: false });
    void syncTileList();
    d.replanCliffs();
    renderer.terrainChanged();
    minimapStale.set();
    redraw();
  };
  /** Takes ground tiles out of the list in one undo step (see planRemoval): the removed ids. Refused until the
   *  game's cliff types are read, since what a cliff is made of isn't known before. */
  const removeTiles = (remove: readonly number[], replace: ReadonlyMap<number, number>): string[] => {
    if (!sess.editable) throw new Error("This terrain is read-only.");
    if (!sess.terrainModels.cliffData) throw new Error("The game's cliff types aren't read yet, so it isn't known which tiles cliffs use. Try again in a moment.");
    const plan = planRemoval(terrain.groundTiles, remove, replace, tileUse(terrain, sess.terrainModels.cliffData.types));
    changeTileList(plan.tiles, plan.map);
    return plan.removed;
  };
  /** Removes the tiles nothing uses (one undo step; none, no step): their ids, or null while the cliff types
   *  aren't read. */
  const removeUnusedTiles = (): string[] | null => {
    if (!sess.terrainModels.cliffData) return null;
    const unused = unusedTiles(tileUse(terrain, sess.terrainModels.cliffData.types));
    // A list nothing uses at all (no corners): the first tile stays.
    const remove = unused.length === terrain.groundTiles.length ? unused.slice(1) : unused;
    return remove.length ? removeTiles(remove, new Map()) : [];
  };
  /** Changes the map's cliff list (`change` edits the terrain's list and corners) as one undo step. */
  const changeCliffList = (change: () => void) => {
    const snap = () => ({ cliffs: [...terrain.cliffTiles], ctex: terrain.corners.map((c) => c.cliffTexture) });
    const restore = (v: ReturnType<typeof snap>) => {
      terrain.cliffTiles = [...v.cliffs];
      terrain.corners.forEach((c, i) => { c.cliffTexture = v.ctex[i]; });
      void syncTileList();
    };
    const before = snap();
    change();
    const after = snap();
    if (partial && !before.cliffs.every((c, i) => after.cliffs[i] === c)) {
      restore(before);
      throw new Error(PARTIAL_PALETTE);
    }
    pushEdit({ undo: () => restore(before), redo: () => restore(after), terrain: true, objects: false });
    void syncTileList();
    d.replanCliffs();
    renderer.terrainChanged();
    redraw();
  };
  /** The game's cliff types, refused until they are read; and an edit of the read-only terrain. */
  const cliffTypesForEdit = () => {
    if (!sess.editable) throw new Error("This terrain is read-only.");
    if (sess.glDead) throw new Error(VIEW_LOST);
    if (!sess.terrainModels.cliffData) throw new Error("The game's cliff types aren't read yet. Try again in a moment.");
    return sess.terrainModels.cliffData.types;
  };
  /** Adds a game cliff type to the end of the map's cliff list (one undo step): its number. Throws when refused. */
  const addCliffType = (id: string): number => {
    const list = cliffListWith(terrain.cliffTiles, id, cliffTypesForEdit());
    changeCliffList(() => { terrain.cliffTiles = list; });
    return list.length - 1;
  };
  /** The palette's default cliff type for a stroke, the tileset's default cliff appended to a list without it
   *  first (defaultCliffToAdd). The addition is the stroke's: commitTerrain takes it into its undo step through
   *  pendingTiles and gives it back when it refuses the stroke; `takeBack` removes it when no stroke follows. */
  const claimDefaultCliffType = (): { type: number; takeBack(): void } => {
    const types = sess.terrainModels.cliffData?.types;
    const type = () => weDefaultCliffType(cliffList(terrain, types ?? new Map()), terrain.tileset, types);
    const id = sess.editable && types ? defaultCliffToAdd(terrain.cliffTiles, terrain.tileset, types, MAX_CLIFF_TYPES) : null;
    if (id === null) return { type: type(), takeBack: () => {} };
    const before = tileSnapshot(terrain), hadPending = d.getPendingTiles();
    terrain.cliffTiles.push(id);
    if (!hadPending) d.setPendingTiles(before);
    const added = terrain.cliffTiles.join();
    void syncTileList();
    return {
      type: type(),
      takeBack: () => {
        // Only the list this claim made: a later change of it (an undo, Cliffs…) is left alone.
        if (terrain.cliffTiles.join() !== added) return;
        restoreTiles(terrain, before);
        d.setPendingTiles(hadPending);
        void syncTileList();
      },
    };
  };
  /** Takes entry `index` out of the map's cliff list (one undo step); corners on it get `replacement` (required
   *  when it's in use), the later entries' corners follow their entry. The removed id; throws when refused. */
  const removeCliffType = (index: number, replacement?: number): string => {
    const plan = planCliffRemoval(terrain.cliffTiles, index, replacement, cliffEntryUse(terrain, cliffTypesForEdit()));
    changeCliffList(() => applyCliffRemoval(terrain, plan));
    return plan.removed;
  };
  sess.groundArt.loadTilesetArt();
  sess.groundArt.loadWaterWave(artMode());
  const thumbCache = new Map<string, Promise<string | null>>();
  const tileThumbById = new Map<string, Promise<string | null>>();
  /** Data URL of a ground texture's first cell (the plain tile). */
  const tileThumb = (path: string) => {
    let p = thumbCache.get(path);
    if (!p) {
      p = readGroundTexture(w3, doc, path).then(({ buf, name }) => {
        // Four rows of cells, a thumbnail each: no need to decode a Reforged tile's full size for that.
        const image = decodeImage(buf, name), mip = image.mip(levelFor(image, 4 * 32)), cell = mip.height / 4;
        const full = document.createElement("canvas");
        full.width = mip.width; full.height = mip.height;
        full.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(mip.rgba), mip.width, mip.height), 0, 0);
        const out = document.createElement("canvas");
        out.width = out.height = 32;
        out.getContext("2d")!.drawImage(full, 0, 0, cell, cell, 0, 0, 32, 32);
        return out.toDataURL();
      }).catch(() => null);
      thumbCache.set(path, p);
    }
    return p;
  };
  /** Index of a ground tile type, adding it to the map's list if needed
   *  (null when the list is full). At once, with no wait: see placePaste. */
  const ensureTile = (id: string): number | null => {
    const snap = tileSnapshot(terrain);
    const slot = addTile(id);
    // Under flag 0 the list is the tileset's own: the edit's undo gives the lists back (see pendingTiles).
    if (snap.raw === 0 && !d.getPendingTiles() && (snap.raw !== terrain.customTilesetsRaw || snap.ground.join() !== terrain.groundTiles.join())) d.setPendingTiles(snap);
    return slot;
  };
  const addTile = (id: string): number | null => {
    // The slot drawn as the tile: with the flag 0 by the tileset's own list, not the file's (paintSlot).
    const own = sess.groundArt.ownTiles?.get(terrain.tileset);
    const listed = terrain.groundTiles.length;
    const have = paintSlot(terrain, id, own);
    if (have >= 0) {
      // The list grown with own tiles up to it (the flag 0): the new slots' rows and textures.
      if (terrain.groundTiles.length !== listed) { void syncTileList(); minimapStale.set(); }
      return have;
    }
    if (terrain.groundTiles.length >= maxGroundTiles(terrain)) {
      w3.window.showWarning(`This map already uses ${maxGroundTiles(terrain)} ground tile types, the most its file can hold.`);
      return null;
    }
    const drawnAsOwn = terrain.customTilesetsRaw === 0;
    // The file's list becomes the one drawn first, so the flag going to 1 leaves the other slots' look.
    settleDrawnList(terrain, own);
    terrain.groundTiles.push(id);
    // The tile list no longer matches the tileset's default (as a rule).
    terrain.customTilesetsRaw = customTilesFlag(terrain.groundTiles, sess.groundArt.ownTiles?.get(terrain.tileset));
    terrain.customTilesets = terrain.customTilesetsRaw !== 0;
    // A tile with its own cliff type adds that type (cliff indices follow the tile order), while the cliff list
    // has room: a full one keeps its cliffs (Cliffs… adds and removes cliff types).
    if (sess.terrainModels.cliffData) {
      const ct = [...sess.terrainModels.cliffData.types.values()].find((c) => c.groundTile === id);
      if (ct && !terrain.cliffTiles.includes(ct.cliffID) && terrain.cliffTiles.length < MAX_CLIFF_TYPES) terrain.cliffTiles.push(ct.cliffID);
    }
    const added = terrain.groundTiles.length - 1;
    // Load in the background so the stroke starts right away. A paste that was refused took it out again meanwhile.
    // The flag going from 0 to 1 changes what the other slots are drawn with (drawnGroundTiles): all of them reload.
    if (drawnAsOwn && terrain.customTilesetsRaw !== 0) void syncTileList();
    else void tilePaths(w3).then((paths) => { if (terrain.groundTiles[added] === id) sess.groundArt.loadTile(added, paths); });
    minimapStale.set();
    return terrain.groundTiles.length - 1;
  };
  /** ensureTile for an edit that may change nothing (Replace Tiles: the command and the area panel): `takeBack`
   *  puts the tile lists back as they were before, so a run that replaced nothing leaves no tile added (nor the
   *  list settled or the flag changed). Call it with no wait in between, as placePaste does. */
  const tryEnsureTile = (id: string): { slot: number | null; takeBack(): void } => {
    const before = tileSnapshot(terrain), hadPending = d.getPendingTiles();
    const slot = ensureTile(id);
    return {
      slot,
      takeBack: () => {
        const now = tileSnapshot(terrain);
        if (now.raw === before.raw && now.ground.join() === before.ground.join() && now.cliffs.join() === before.cliffs.join()) return;
        restoreTiles(terrain, before);
        d.setPendingTiles(hadPending);
        void syncTileList();
        minimapStale.set();
      },
    };
  };
  return {
    tryEnsureTile, ensureTile, changeTileList, removeTiles, removeUnusedTiles, tileThumbById, tileThumb,
    claimDefaultCliffType, addCliffType, removeCliffType,
  };
}
