// The open terrain editor as other extensions and the AI tools see it (TerrainEditorHandle, extensions/services.ts):
// the terrain and its palettes (tilesets, ground tiles, cliff types, the default corner), the view (camera, overlays,
// labels, rings), the placed objects (objects), pathing and occupancy, Map Size, and what tests measure. Taken out of
// the terrain editor (index.ts) as it was: every member answers from the editor's state through the session and the
// host, so a handle is only as live as its editor.

import { type LayoutFacts, parseLayoutFacts, uncoveredCorners, cornerFields, sameFields, cornerFieldsProblem, edgeMarkProblem, cornerFromFields } from "../../lib/terrain/defaultcorner";
import { type DefaultCornerState, type TerrainEditorHandle, type TerrainGhost, type TerrainOccupancy } from "../../extensions/services";
import { keepLabels, type MapLabel } from "./maplabels";
import { PARTIAL_PALETTE, NEUTRAL, reportOnce } from "./editorshare";
import type { Sides } from "../../lib/terrain/resize";
import { customTilesFlag } from "../../lib/terrain/tilesets";
import { maxGroundTiles, w3eVersionProblem, savedTerrain, type Corner, drawnGroundTiles, heightAt, waterSurfaceAt, type Terrain } from "../../lib/terrain/w3e";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { tileUse } from "./tilecleanup";
import { tilePaths } from "./groundart";
import { presetFixedRot, type PathSize } from "./doodadgrid";
import { notOpenText } from "../../lib/terrain/openset";
import { newEntry, type PlacedFile } from "./placement";
import { savedUnitZ } from "./objheights";
import { type Placed, placement, scaleRange, type Skin, unitsEntryKind } from "./objects";
import { type ObjectInstance } from "./renderer";
import { restoreEntry, boundaryRefuses } from "./aitools";
import { settleDoodad, type DoodadRuleSource } from "./doodadedit";
import { isBackdrop } from "../../lib/terrain/area";
import { wholeMap } from "./mcptools";
import { cycledId, type RandomGroup } from "../../lib/terrain/randomplace";
import { TEAM_COLORS, bounds } from "../../lib/model/renderer";
import { Occupancy } from "./occupancy";
import { cliffList, weDefaultCliffType } from "./cliffs";
import { cliffEntryUse } from "./clifflist";
import { h } from "../../workbench/dom";
import { buildPathingMap, specialsOf, type PathingData } from "./pathmap";
import { readFile } from "./projectfiles";
import { cameraGroundAt } from "../../lib/terrain/cameraground";
import { validLens, type ViewClipping } from "../../lib/terrain/cameras";
import { type TerrainBackup } from "../../lib/hotexit";
import { type TerrainModels } from "./terrainmodels";
import { type DoodadLights } from "../../lib/terrain/dooversion";
import { type ViewObjects } from "./viewobjects";
import type { Edit, TerrainSession } from "./session";

/** What createEditorHandle needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface EditorHandleHost {
  readonly LAYOUT_JSON: "map/terrain/terrain.json";
  readonly inOpenArea: (p: { position: readonly number[]; }) => boolean;
  readonly kept: TerrainBackup | null;
  readonly keysToMap: () => void;
  readonly labelLayer: HTMLDivElement;
  readonly closedLabels: { x: number; y: number; el: HTMLSpanElement; }[];
  readonly subterrainLabels: () => readonly { x: number; y: number; el: HTMLElement; }[];
  readonly reloadLighting: () => undefined;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly pushEdit: (e: Edit) => void;
  readonly commitTerrain: (st: { corners: number[]; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean; }, pasted?: boolean) => boolean;
  readonly tilesetList: () => Promise<{ id: string; name: string; tiles: string[]; }[]>;
  readonly ownReady: Promise<void>;
  readonly changeTileList: (tiles: string[], map: (oldIndex: number) => number) => void;
  readonly removeTiles: (remove: readonly number[], replace: ReadonlyMap<number, number>) => string[];
  readonly removeUnusedTiles: () => string[] | null;
  readonly addCliffType: (id: string) => number;
  readonly claimDefaultCliffType: () => { type: number; takeBack(): void; };
  readonly removeCliffType: (index: number, replacement?: number) => string;
  readonly tileThumbById: Map<string, Promise<string | null>>;
  readonly tileThumb: (path: string) => Promise<string | null>;
  readonly ensureTile: (id: string) => number | null;
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly liveCliffs: TerrainModels["liveCliffs"];
  readonly replanCliffs: TerrainModels["replanCliffs"];
  readonly cliffGroundOf: (t: Terrain) => string[];
  readonly startGold: number;
  objectsTouched: boolean;
  readonly groupCycle: number;
  readonly pickRadius: (inst: ObjectInstance) => number;
  readonly randomGroups: RandomGroup[];
  readonly loadCells: (id: string) => Promise<void>;
  readonly onGrid: (id: string, x: number, y: number) => [number, number];
  readonly drawnZ: (p: Placed, moveType?: string | undefined, skin?: Skin | undefined) => number;
  readonly refloat: () => void;
  readonly cycleRandomGroups: (step: 1 | -1) => Promise<string>;
  readonly doodadLightsIn: (list: readonly Placed[]) => Promise<DoodadLights>;
  readonly doodadCells: Map<string, PathSize | null>;
  readonly loadDoodadCells: (id: string) => Promise<void>;
  readonly unitRoomKind: (p: Placed) => "w3u" | "w3t";
  readonly loadRoomShapes: (doodads: readonly Placed[], extra?: Iterable<string>) => Promise<void>;
  readonly crowdedReplacements: (list: readonly Placed[], was: ReadonlyMap<Placed, { id: string; position: readonly number[]; angle: number; }>, units: boolean) => Set<Placed>;
  readonly isDoodadType: (id: string) => boolean;
  readonly elevRadiusOf: (id: string) => any;
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly doodadRules: () => DoodadRuleSource;
  readonly ruledPose: (id: string, x: number, y: number, angle: number) => { x: number; y: number; angle: number; };
  readonly settleDoodads: (entries: readonly Placed[], what: { place?: boolean; scale?: boolean; }) => boolean;
  readonly openRules: (list: Placed[]) => Promise<void>;
  readonly fileOf: (entry: Placed) => PlacedFile | null;
  readonly repositioned: Set<Placed>;
  readonly pathing: () => Promise<PathingData>;
  readonly filterPathing: (wpm: Uint8Array) => void;
  readonly entryFile: WeakMap<Placed, PlacedFile>;
  readonly editDoc: (name: string, change: (d: Record<string, unknown>) => void | boolean) => Promise<void>;
  readonly resizeMap: (change: Sides, complements: Sides) => Promise<{ removed: number; }>;
  readonly resizeRemovals: (change: Sides, complements: Sides) => Promise<number>;
  readonly viewClipping: ViewClipping;
  readonly clipChanged: () => void;
  readonly drawTabShapes: () => void;
}

export function createEditorHandle(sess: TerrainSession, dd: EditorHandleHost) {
  const { w3, lockedText, partial, terrain, redraw, el, doc, renderer, canvas } = sess;
  const { LAYOUT_JSON, resizeMap, resizeRemovals, viewClipping, clipChanged, undo, redo, liveCliffs, commitTerrain, tilesetList, reloadLighting, pushEdit, changeTileList, editDoc, cliffGroundOf, replanCliffs, refloat, ownReady, ensureTile, removeTiles, removeUnusedTiles, tileThumbById, tileThumb, doodadCells, elevRadiusOf, isDoodadType, loadDoodadCells, inOpenArea, groundFor, repositioned, entryFile, loadCells, onGrid, loadRoomShapes, unitRoomKind, crowdedReplacements, ruledPose, doodadRules, openRules, doodadLightsIn, settleDoodads, fileOf, drawnZ, pathing, claimDefaultCliffType, addCliffType, removeCliffType, labelLayer, closedLabels, filterPathing, keysToMap, cycleRandomGroups } = dd;
  /** Blocked ground and object footprints, built when placing needs it and dropped after any edit. */
  let occupancyPromise: Promise<Occupancy> | null = null;
  /** What stops a walking unit; dropped with the above. */
  let walkPromise: Promise<Uint8Array> | null = null;
  let maskPromise: Promise<Uint8Array> | null = null;
  let destructablePromise: Promise<Uint8Array> | null = null;
  let standingPromise: Promise<Uint8Array> | null = null;
  /** Latest ghost request (older model loads are dropped). */
  let ghostReq = 0;
  /** The ghost last asked for, drawn again when the view restores or the random-group line changes. */
  let lastGhost: TerrainGhost | null = null;
  /** The same for a brush's previews (setGhosts). */
  let ghostsReq = 0, lastGhosts: readonly TerrainGhost[] = [];
  const MOST_GHOSTS = 300;
  /** What the renderer draws for a preview, once its model is loaded; null for a type without a model. */
  const ghostOf = async (g: TerrainGhost): Promise<NonNullable<typeof renderer.ghost> | null> => {
    const shown = (g.group && dd.groupCycle > 0 ? cycledId({ id: g.id, randomType: 1, randomGroup: g.group.group, randomPosition: g.group.position }, dd.randomGroups, dd.groupCycle - 1) : undefined) ?? g.id;
    const skin = sess.objects.ctx?.skins.get(shown) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(shown) ?? "");
    if (!skin) return null;
    const entry = { id: shown, variation: g.variation ?? 0, position: [g.x, g.y, groundFor(shown, g.x, g.y)] as [number, number, number], angle: g.angle, scale: [...(g.scale ?? [1, 1, 1])] as [number, number, number], player: g.player };
    const gpu = await sess.loader.modelFor(skin, entry.variation);
    return { gpu, world: placement(entry, skin.modelScale, drawnZ(entry, skin.moveType, skin), scaleRange(skin)), team: g.player !== undefined && g.player < TEAM_COLORS.length ? g.player : NEUTRAL, ok: g.ok };
  };
  /** What the open tab asked to be drawn as solid marks. */
  let tabShapes: readonly number[] | null = null;
  /** The Cameras tab's Free view (freelook.ts), while it is on: the view as it was before. */
  let freeView: { before: { target: [number, number, number]; yaw: number; pitch: number; distance: number; fov: number } } | null = null;
  /** Names over the map from tool groups. */
  let labels: MapLabel[] = [];
  /** The placed objects that take room, as Occupancy takes them. */
  const roomPlaced = (withoutDoodads: boolean) => {
    const kindOf = (id: string) => (sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? ""))?.kind;
    return [
      ...(sess.dooFile?.list ?? []).filter((entry) => !withoutDoodads || kindOf(entry.id) === "w3b").map((entry) => ({ entry, kind: "w3d" })),
      ...(sess.unitsFile?.list ?? []).map((entry) => ({ entry, kind: unitsEntryKind(entry, kindOf(entry.id)) })),
    ];
  };
  const buildOccupancy = async (withoutDoodads: boolean) => Occupancy.build(terrain, await pathing(), roomPlaced(withoutDoodads));
  const occupancy = (withoutDoodads = false) => {
    if (withoutDoodads) return buildOccupancy(true);
    occupancyPromise ??= buildOccupancy(false);
    return occupancyPromise;
  };
  /** A split terrain's terrain.json as the default corner needs it (lib/terrain/defaultcorner.ts); null for a flat
   *  one. One that is there but can't be read is an error, never a flat terrain. */
  const readLayoutFacts = async (): Promise<LayoutFacts | null> => {
    if (!w3.workspace.files().some((f) => f.path.toLowerCase() === LAYOUT_JSON)) return null;
    return parseLayoutFacts(await w3.workspace.readText(LAYOUT_JSON));
  };
  /** Why the default corner can't be changed here now, or null. */
  const defaultCornerRefusal = (facts: LayoutFacts): string | null => {
    if (!sess.editable) return lockedText ?? "This terrain is read-only";
    if (partial) return "Only some subterrains are open: the closed ones are filled from the default corner while they are closed. Open all subterrains (Open Subterrains…) to change it";
    if (facts.corners[0] !== terrain.width || facts.corners[1] !== terrain.height) return "map/terrain/terrain.json is for another canvas size than the open terrain: save it first";
    if (!uncoveredCorners(terrain.width, terrain.height, facts.subterrains).length) return "Every corner lies in a subterrain, so the default corner fills none and changing it would change nothing in the map";
    return null;
  };
  const defaultCornerState = async (): Promise<DefaultCornerState | null> => {
    const facts = await readLayoutFacts();
    if (!facts) return null;
    const same = facts.corners[0] === terrain.width && facts.corners[1] === terrain.height;
    const idx = same ? uncoveredCorners(terrain.width, terrain.height, facts.subterrains) : [];
    const first = idx.length ? cornerFields(terrain.corners[idx[0]]) : facts.defaultCorner;
    const current = idx.every((i) => sameFields(cornerFields(terrain.corners[i]), first)) ? first : null;
    return { saved: facts.defaultCorner, current, uncovered: idx.length, refused: defaultCornerRefusal(facts) };
  };
  const handle: TerrainEditorHandle = {
    terrain, editable: sess.editable, redraw, host: el, resizeMap, resizeRemovals,
    restored: (group) => dd.kept?.groups[group] ?? null,
    viewClip: () => viewClipping.current(),
    lookThroughClip: (c) => { viewClipping.lookThrough(c); clipChanged(); },
    path: doc.path, partial: !!partial, undo, redo,
    terrainChanged: (cliffs, corners) => { renderer.terrainChanged(corners); if (cliffs) void liveCliffs(); doc.setDirty(true); redraw(); },
    commitTerrain,
    tilesets: tilesetList,
    setTileset: (id) => {
      if (id === terrain.tileset) return;
      if (partial) throw new Error(PARTIAL_PALETTE);
      const set = (v: string, custom: number) => {
        terrain.tileset = v;
        terrain.customTilesetsRaw = custom;
        terrain.customTilesets = custom !== 0;
        sess.groundArt.loadTilesetArt();
        reloadLighting();
      };
      const before = terrain.tileset, customBefore = terrain.customTilesetsRaw;
      // The tile list is custom or not by the tileset's own list.
      const custom = customTilesFlag(terrain.groundTiles, sess.groundArt.ownTiles?.get(id));
      pushEdit({ undo: () => set(before, customBefore), redo: () => set(id, custom), terrain: true, objects: false });
      set(id, custom);
      redraw();
    },
    replaceGroundTiles: (tiles) => {
      if (!tiles.length) return;
      const most = maxGroundTiles(terrain);
      changeTileList(tiles.slice(0, most), (old) => Math.min(old, Math.min(tiles.length, most) - 1));
    },
    mapTileset: async () => {
      let id: string | null = null;
      await editDoc("war3map.w3i", (d) => { id = typeof d.tileset === "string" ? d.tileset : null; return false; }).catch(() => {});
      return id;
    },
    setMapTileset: (id) => editDoc("war3map.w3i", (d) => { if (d.tileset === id) return false; d.tileset = id; }),
    setW3eVersion: async (version) => {
      if (version === terrain.version) return;
      if (!sess.editable) throw new Error(lockedText ?? "This terrain is read-only.");
      if (partial) throw new Error("Only some subterrains are open: the closed ones' corners aren't loaded, so it can't be told whether the other version holds them. Open all subterrains (Open Subterrains…) first.");
      // A split terrain's default corner has to fit too (terrain.json's check): the value its uncovered corners have now.
      const dc = await defaultCornerState();
      if (sess.disposed) return;
      if (version === terrain.version) return;
      // The terrain as the save writes it (with the flag 0 the tileset's own list, and the cliffs' ground tiles).
      const problem = w3eVersionProblem(savedTerrain(terrain, sess.groundArt.ownTiles?.get(terrain.tileset), cliffGroundOf(terrain)), version)
        ?? (version === 11 && dc?.current && (dc.current.texture > 15 || dc.current.textureBits !== 0) ? `the default corner (map/terrain/terrain.json) has ground tile ${dc.current.texture} and texture bits ${dc.current.textureBits}, version 11 holds tiles 0 to 15 and no texture bits` : null);
      if (problem) throw new Error(`The terrain can't be w3e version ${version}: ${problem}.`);
      const before = terrain.version;
      pushEdit({ undo: () => { terrain.version = before; }, redo: () => { terrain.version = version; }, terrain: true, objects: false });
      terrain.version = version;
      redraw();
    },
    defaultCorner: defaultCornerState,
    setDefaultCorner: async (fields) => {
      const facts = await readLayoutFacts();
      // The map-edge marks the save writes (from the w3i, as the save reads it).
      const edgeInfo = await readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null);
      // Everything below is worked out after the reads, with no await: the editor as it is now.
      if (sess.disposed) return;
      if (!facts) throw new Error("The terrain isn't split into subterrains (there is no map/terrain/terrain.json), so it has no default corner.");
      const refused = defaultCornerRefusal(facts);
      if (refused) throw new Error(`${refused}.`);
      const idx = uncoveredCorners(terrain.width, terrain.height, facts.subterrains);
      const problem = cornerFieldsProblem(fields, terrain) ?? edgeMarkProblem(terrain, edgeInfo?.cameraComplements, idx, fields);
      if (problem) throw new Error(`Not a default corner: ${problem}.`);
      const after = cornerFromFields(fields, terrain);
      if (idx.every((i) => sameFields(cornerFields(terrain.corners[i]), fields))) return;
      const before = idx.map((i) => ({ ...terrain.corners[i] }));
      const put = (value: (k: number) => Corner) => idx.forEach((i, k) => Object.assign(terrain.corners[i], value(k)));
      put(() => after);
      pushEdit({ undo: () => put((k) => before[k]), redo: () => put(() => after), terrain: true, objects: false });
      void replanCliffs();
      renderer.terrainChanged();
      refloat();
      redraw();
    },
    // The own lists first: until they are read a slot would be looked up by the file's list.
    ensureGroundTile: async (id) => { await ownReady; return ensureTile(id); },
    paletteGroundTiles: async () => {
      await ownReady;
      const own = sess.groundArt.ownTiles?.get(terrain.tileset);
      return [...new Set([...drawnGroundTiles(terrain, own), ...(terrain.customTilesetsRaw === 0 ? own ?? [] : [])])];
    },
    groundTileUsage: () => {
      const n = terrain.groundTiles.map(() => 0);
      for (const c of terrain.corners) if (c.texture < n.length) n[c.texture]++;
      return n;
    },
    moveGroundTile: (from, to) => {
      const t = terrain.groundTiles;
      if (from === to || from < 0 || to < 0 || from >= t.length || to >= t.length) return;
      const order = t.map((_, i) => i);
      order.splice(to, 0, order.splice(from, 1)[0]);
      const inverse = new Map(order.map((old, nw) => [old, nw]));
      changeTileList(order.map((i) => t[i]), (old) => inverse.get(old) ?? old);
    },
    removeGroundTile: (index, replacement) => {
      const t = terrain.groundTiles;
      if (index === replacement || index < 0 || index >= t.length || replacement < 0 || replacement >= t.length) return;
      const tiles = t.filter((_, i) => i !== index);
      const shift = (i: number) => (i > index ? i - 1 : i);
      changeTileList(tiles, (old) => shift(old === index ? replacement : old));
    },
    groundTileUse: () => (sess.terrainModels.cliffData ? tileUse(terrain, sess.terrainModels.cliffData.types) : null),
    removeGroundTiles: (remove, replace) => removeTiles(remove, replace),
    removeUnusedGroundTiles: removeUnusedTiles,
    // Per tile id, kept: the palette asks again at every click (and the Slk parse behind the path is not cheap).
    groundTileThumb: (id) => {
      let p = tileThumbById.get(id);
      if (!p) {
        p = (async () => {
          try {
            const path = (await tilePaths(w3)).get(id);
            return path ? await tileThumb(path) : null;
          } catch (e) {
            // Every tile of every palette asks: without the game's data they'd all fail, unseen. Said once, as an error.
            reportOnce(w3, "The ground tile pictures couldn't be read", e);
            return null;
          }
        })();
        tileThumbById.set(id, p);
      }
      return p;
    },
    objects: {
      type: (id) => {
        const skin = sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? "");
        // A destructable whose type has no pathing texture isn't turned to its fixed rotation by the World Editor
        // (placed: any angle, as a doodad; moved: it stays; doodad-turn-we spec): none, and none while the texture is unread (a path that skipped ready).
        const fixedRot = skin ? presetFixedRot(skin.kind, skin.fixedRot, doodadCells.get(id)) : null;
        return skin ? { kind: skin.kind, numVar: skin.numVar, randScale: skin.randScale, minScale: skin.minScale, maxScale: skin.maxScale, fixedRot, ...(skin.moveType !== undefined ? { moveType: skin.moveType } : {}), ...(skin.kind === "w3d" && skin.floats ? { floats: true } : {}), ...(elevRadiusOf(id) > 0 ? { elevRadius: elevRadiusOf(id) } : {}) } : null;
      },
      ready: async (id) => { if (isDoodadType(id)) await loadDoodadCells(id).catch(() => { /* its type stays as it is */ }); },
      create: (kind, id, at) => {
        const f = kind === "w3u" || kind === "w3t" ? sess.unitsFile : sess.dooFile;
        if (!f) return `This project has no ${kind === "w3u" || kind === "w3t" ? "war3mapUnits.doo" : "war3map.doo"}.`;
        // A partial load: only into the open subterrains (the save would refuse it), said at once.
        if (!inOpenArea({ position: [at.x, at.y] })) return notOpenText("Not placed: the spot", at.x, at.y);
        // A ship in water on the surface, as the World Editor saves it; anything else on the ground.
        const moveType = kind === "w3u" ? (sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? ""))?.moveType : undefined;
        const entry = newEntry(f, id, [at.x, at.y, savedUnitZ(moveType, kind === "w3d" ? groundFor(id, at.x, at.y) : heightAt(terrain, at.x, at.y), waterSurfaceAt(terrain, at.x, at.y))], at.player, kind, dd.startGold);
        entry.angle = at.angle;
        repositioned.add(entry);
        entryFile.set(entry, f);
        return entry;
      },
      list: () => [...(sess.unitsFile?.list ?? []), ...(sess.dooFile?.list ?? [])],
      buildingSpot: async (id, x, y) => { await loadCells(id).catch(() => { /* stays free */ }); return onGrid(id, x, y); },
      sendBackCrowded: async (list, was, kind) => {
        const entries = list as Placed[], units = kind === "units";
        const both = [...entries, ...([...was.values()] as Placed[])];
        // Units' shapes are read by "kind:id" for the old types too, which a list already changed no longer holds.
        if (units) await loadRoomShapes(sess.dooFile?.list ?? [], both.map((p) => `${unitRoomKind(p)}:${p.id}`));
        else await loadRoomShapes(both);
        // Taken after the wait: only those still in the list and of another type than they were.
        const changed = new Map(entries.filter((p) => was.has(p) && was.get(p)!.id !== p.id).map((p) => [p, was.get(p) as Placed]));
        const crowded = crowdedReplacements(entries, changed, units);
        for (const p of crowded) restoreEntry(p, changed.get(p)!);
        return crowded.size;
      },
      placedSpot: async (kind, id, x, y, angle) => {
        if (kind === "w3u") { await loadCells(id).catch(() => { /* stays free */ }); const [gx, gy] = onGrid(id, x, y); return { x: gx, y: gy, angle }; }
        if (kind !== "w3d" && kind !== "w3b") return { x, y, angle };
        await loadDoodadCells(id).catch(() => { /* stays where it is put */ });
        return ruledPose(id, x, y, angle);
      },
      settleDoodads: async (entries, what) => {
        await Promise.all([...new Set(entries.map((e) => e.id))].filter(isDoodadType).map((id) => loadDoodadCells(id).catch(() => { /* stays where it is put */ })));
        const rules = doodadRules();
        for (const e of entries) if (isDoodadType(e.id)) settleDoodad(e as typeof e & { flags?: number }, rules, (x, y) => groundFor(e.id, x, y), what);
      },
      openRules: (entries) => openRules(entries as Placed[]),
      doodadLights: async (entries) => { await sess.objects.objectsPlaced.catch(() => {}); return doodadLightsIn(entries as Placed[]); },
      backdrop: (kind, x, y) => isBackdrop(kind, x, y, sess.light.playableEdge, wholeMap(handle)),
      update: (entries, before) => {
        dd.objectsTouched = true;
        // Only what changed is drawn again when the caller says what the entries were (viewobjects.ts changed).
        void sess.objects.changed(entries as Placed[], before);
      },
      insert: (entries) => {
        // A new doodad on its grid and within its scale range, as the World Editor places it (doodadedit.ts). One put
        // back by a redo already is: the rules change nothing then.
        settleDoodads((entries as Placed[]).filter((e) => entryFile.get(e) === sess.dooFile && !sess.dooFile?.list.includes(e)), { place: true, scale: true });
        const put: { doodads: Placed[]; units: Placed[] } = { doodads: [], units: [] };
        for (const e of entries) {
          const f = entryFile.get(e as Placed);
          if (f && !f.list.includes(e as Placed)) { f.list.push(e as Placed); (f === sess.dooFile ? put.doodads : put.units).push(e as Placed); }
        }
        dd.objectsTouched = true;
        // Only the new entries are drawn (viewobjects.ts patch); what that can't do is the full rebuild.
        void sess.objects.patch({ doodads: { add: put.doodads }, units: { add: put.units } });
      },
      remove: (entries) => {
        const took: { doodads: Placed[]; units: Placed[] } = { doodads: [], units: [] };
        for (const e of entries) {
          const f = entryFile.get(e as Placed) ?? fileOf(e as Placed);
          const i = f?.list.indexOf(e as Placed) ?? -1;
          if (i >= 0) { f!.list.splice(i, 1); (f === sess.dooFile ? took.doodads : took.units).push(e as Placed); }
        }
        dd.objectsTouched = true;
        void sess.objects.patch({ doodads: { remove: took.doodads }, units: { remove: took.units } });
      },
      setGhost: (g) => {
        const req = ++ghostReq;
        lastGhost = g;
        if (!g) { renderer.ghost = null; redraw(); return; }
        void ghostOf(g).catch(() => null).then((ghost) => {
          if (req !== ghostReq) return;
          renderer.ghost = ghost;
          redraw();
        });
      },
      setGhosts: (list) => {
        const req = ++ghostsReq;
        lastGhosts = list.slice(0, MOST_GHOSTS);
        if (!lastGhosts.length) { if (renderer.toolGhosts.length) { renderer.toolGhosts = []; redraw(); } return; }
        void Promise.all(lastGhosts.map((g) => ghostOf(g).catch(() => null))).then((ghosts) => {
          if (req !== ghostsReq) return;
          renderer.toolGhosts = ghosts.filter((g) => g !== null);
          redraw();
        });
      },
      at: (e) => {
        const rect = canvas.getBoundingClientRect();
        const p = renderer.pickObject(renderer.ray(e.clientX - rect.left, e.clientY - rect.top), dd.pickRadius, sess.objects.strays)?.pick?.placed;
        if (!p) return null;
        const kind = (sess.objects.ctx?.skins.get(p.id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(p.id) ?? ""))?.kind;
        const [x, y] = p.position;
        if (sess.unitsFile?.list.includes(p)) return { kind: unitsEntryKind(p, kind), id: p.id, player: p.player, x, y };
        return { kind: kind === "w3b" ? "w3b" : "w3d", id: p.id, x, y };
      },
      blockers: (objectsOnly) => {
        const blocked = async () => {
          const data = await pathing();
          // Units walk off and items are walked over: of those, only buildings stay in the way.
          const buildings = (sess.unitsFile?.list ?? []).filter((e) => data.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" }));
          const placed = [...(sess.dooFile?.list ?? []).map((entry) => ({ entry, kind: "w3d" })), ...buildings];
          return objectsOnly ? Occupancy.mask(terrain, data, placed) : (await Occupancy.build(terrain, data, placed)).blocked;
        };
        return objectsOnly ? (maskPromise ??= blocked()) : (walkPromise ??= blocked());
      },
      standing: () => (standingPromise ??= (async () => {
        const data = await pathing();
        const isDestructable = (id: string) => (sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? ""))?.kind === "w3b";
        const placed = [
          ...(sess.dooFile?.list ?? []).filter((e) => !isDestructable(e.id)).map((entry) => ({ entry, kind: "w3d" })),
          ...(sess.unitsFile?.list ?? []).filter((e) => data.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" })),
        ];
        return Occupancy.mask(terrain, data, placed);
      })()),
      baseOf: (id) => sess.objects.ctx?.bases.get(id),
      modelShape: async (id) => {
        const skin = sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? "");
        if (!skin) return null;
        const gpu = await sess.loader.modelFor(skin, 0).catch(() => null);
        if (!gpu) return null;
        const { min, max } = bounds(gpu.model);
        const x = max[0] - min[0], y = max[1] - min[1];
        return { length: Math.max(x, y) * skin.modelScale, alongX: x >= y };
      },
      destructables: () => (destructablePromise ??= (async () => {
        const data = await pathing();
        const isDestructable = (id: string) => (sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? ""))?.kind === "w3b";
        const placed = (sess.dooFile?.list ?? []).filter((e) => isDestructable(e.id)).map((entry) => ({ entry, kind: "w3b" }));
        return Occupancy.mask(terrain, data, placed);
      })()),
      occupancy: async (opts) => {
        const wrap = (occ: Occupancy): TerrainOccupancy => ({
          blocked: occ.blocked,
          scratch: () => wrap(occ.copy()),
          footprint: async (kind, id) => { const fp = await occ.footprint(id, kind); return fp && { width: fp.width, height: fp.height }; },
          fits: async (kind, id, x, y, angle) => {
            // Units and items can't stand on painted Boundary. Doodads can, as past the map's edge.
            if (boundaryRefuses(terrain, kind, id, x, y)) return false;
            const fp = await occ.footprint(id, kind);
            return !fp || occ.fits(fp, x, y, angle);
          },
          blockedBy: async (kind, id, x, y, angle) => { const fp = await occ.footprint(id, kind); return fp && occ.blockedBy(fp, x, y, angle, roomPlaced(opts?.withoutDoodads === true)); },
          mark: async (kind, id, x, y, angle) => { const fp = await occ.footprint(id, kind); if (fp) occ.mark(fp, x, y, angle); },
        });
        return wrap(await occupancy(opts?.withoutDoodads === true));
      },
    },
    pushEdit: (e) => pushEdit(e),
    cliffGroundTiles: () => (sess.terrainModels.cliffData ? cliffList(terrain, sess.terrainModels.cliffData.types).map((c) => c?.groundTile ?? "") : []),
    defaultCliffType: () => weDefaultCliffType(cliffList(terrain, sess.terrainModels.cliffData?.types ?? new Map()), terrain.tileset, sess.terrainModels.cliffData?.types),
    claimDefaultCliffType: () => claimDefaultCliffType(),
    gameCliffTypes: () => (sess.terrainModels.cliffData ? [...sess.terrainModels.cliffData.types.values()].map((c) => ({ id: c.cliffID, groundTile: c.groundTile, upperTile: c.upperTile })) : []),
    cliffTypeUse: () => (sess.terrainModels.cliffData ? cliffEntryUse(terrain, sess.terrainModels.cliffData.types) : null),
    addCliffType: (id) => addCliffType(id),
    removeCliffType: (index, replacement) => removeCliffType(index, replacement),
    setBrush: (r) => { renderer.setBrush(r); redraw(); },
    setGroundOverlay: (rgba, w, hgt, changed) => { renderer.setGroundOverlay(rgba, w, hgt, changed); redraw(); },
    // The Cameras tab's camera models show only while View > Camera Objects is on (the editor's camera mode does so).
    setShapes: (triangles) => { tabShapes = triangles; dd.drawTabShapes(); },
    setRings: (rings) => { renderer.setRings("tab", rings ?? []); redraw(); },
    project: (p) => {
      const at = renderer.project(p), rect = canvas.getBoundingClientRect();
      return at && [rect.left + at[0], rect.top + at[1]];
    },
    setLabels: (list) => {
      const next = keepLabels(labels, list ?? [], ({ text, rgb }) => h("span.terrain-label", { style: rgb ? { color: `rgb(${rgb.join(",")})` } : {} }, text));
      labels = next.labels;
      if (!next.same) labelLayer.replaceChildren(...[...labels, ...closedLabels, ...dd.subterrainLabels()].map((l) => l.el));
      redraw();
    },
    pathing: async (opts) => {
      const doodads = sess.dooFile?.list ?? [];
      // For showing (View > Pathing, the Pathing tab): what can't be read is left out. Tools that go by it ask first
      // (OpenedEditor.roomProblems); what is written is made by derive.ts and resizeflow.ts.
      const { wpm } = await buildPathingMap(w3, terrain, doodads, (p) => readFile(w3, doc, p), w3.settings.get<number>("terrain.pathing.deepWater"), specialsOf(sess.dooFile?.doc),
        undefined, ["war3map.w3i", "war3map.w3d", "war3map.w3b"]);
      if (opts?.filtered !== false) filterPathing(wpm);
      const v = new DataView(wpm.buffer, wpm.byteOffset);
      return { cells: wpm.slice(16), width: v.getUint32(8, true), height: v.getUint32(12, true) };
    },
    focus: () => keysToMap(),
    cycleRandomGroups,
    lookAt: (x, y) => { renderer.target = [x, y, cameraGroundAt(terrain, x, y)]; redraw(); },
    view: () => ({ target: [...renderer.target], yaw: renderer.yaw, pitch: renderer.pitch, distance: renderer.distance, fov: renderer.fov }),
    setFreeView: (on) => {
      if (on === !!freeView) return;
      if (on) { freeView = { before: { target: [...renderer.target] as [number, number, number], yaw: renderer.yaw, pitch: renderer.pitch, distance: renderer.distance, fov: renderer.fov } }; return; }
      Object.assign(renderer, freeView!.before);
      freeView = null;
      redraw();
    },
    aspect: () => (canvas.clientWidth > 0 && canvas.clientHeight > 0 ? canvas.clientWidth / canvas.clientHeight : 4 / 3),
    setView: (v) => {
      if (v.target) renderer.target = [...v.target];
      renderer.roll = v.roll ?? 0;
      renderer.nearZ = v.nearZ ?? null;
      renderer.lens = validLens(v.lens) ? { sx: v.lens.sx, sy: v.lens.sy, cx: v.lens.cx, cy: v.lens.cy } : null;
      Object.assign(renderer, Object.fromEntries((["yaw", "pitch", "distance", "fov"] as const).filter((k) => v[k] !== undefined).map((k) => [k, v[k]])));
      redraw();
    },
    frameCost: () => {
      const c = renderer.frameCost, out = { ...c };
      for (const k of Object.keys(c) as (keyof typeof c)[]) c[k] = 0;
      return out;
    },
    textureMemory: () => ({ ...sess.loader.view.stream.use, ...sess.loader.view.stream.counts, limit: sess.loader.view.stream.limit }),
    holdAnimation: (ms) => { renderer.heldAnimTime = ms; redraw(); },
    foliageWind: (scale) => { renderer.windScale = scale; redraw(); },
    sunShadows: () => ({ ...renderer.sunShadowState }),
    waterDepth: () => ({ ...renderer.waterDepthState }),
    renderStats: () => renderer.renderStats(),
    drawnSpecials: () => sess.objects.drawnSpecials.map((d) => ({ ...d })),
    drawnPreviews: () => [...(renderer.ghost ? [renderer.ghost] : []), ...renderer.ghosts, ...renderer.toolGhosts].map((g) => ({ x: g.world[12], y: g.world[13] })),
    drawnStartBuildings: () => renderer.batches.filter((b) => sess.objects.previewBatches.includes(b)).flatMap((b) => b.instances.map((i) => ({ x: i.world[12], y: i.world[13] }))),
    drawnUnits: (group = "units") => renderer.batches.filter((b) => b.group === group).flatMap((b) => b.instances.flatMap((i) => {
      const p = i.pick?.placed;
      return p ? [{ id: p.id, x: p.position[0], y: p.position[1], z: i.world[14], team: i.team, model: i.pick!.model, radius: i.bounds?.[3], world: [...i.world] }] : [];
    })),
  };
  return {
    handle,
    invalidateOccupancy: () => { occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null; },
    redrawGhost: (onlyGroup = false) => {
      if (lastGhost && (!onlyGroup || lastGhost.group)) handle.objects.setGhost(lastGhost);
      if (lastGhosts.length && (!onlyGroup || lastGhosts.some((g) => g.group))) handle.objects.setGhosts(lastGhosts);
    },
    isFreeView: () => !!freeView,
    tabShapes: () => tabShapes,
    labels: () => labels,
  };
}
