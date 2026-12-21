// Headless terrain document for AI/MCP tools: answers terrain, palette, placement, pathing, occupancy, and
// derived-file rebuild requests straight from the project's files without opening a live WebGL editor tab.

import type { EditorDocument, W3Api } from "../../extensions/api";
import type { TerrainObjects, TerrainOccupancy } from "../../extensions/services";
import { parseSlk } from "../../lib/formats/text";
import { requireMap } from "../../lib/formats/mapdoc";
import { bounds } from "../../lib/model/renderer";
import { loadOpenState, partialMask, type PartialMask } from "../../lib/terrain/openset";
import { parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { readTerrainBytes } from "../../lib/terrain/w3etext";
import { boundaryRefuses, restoreEntry } from "./aitools";
import { terrainInfoLock } from "./derive";
import { doodadPose, settleDoodad, type DoodadRuleSource } from "./doodadedit";
import { presetFixedRot, snapSize, type PathSize } from "./doodadgrid";
import { projectTerrain, type RebuildFrom } from "./editorshare";
import { loadTilesets } from "./newmap";
import { doodadGround } from "./objheights";
import {
  loadSkins, readTypeModel, savedScaleRange, unitsEntryKind, withObjectArt,
  type Placed, type Skin,
} from "./objectskins";
import { Occupancy, roomShape, type RoomShape } from "./occupancy";
import { buildPathingMap, loadPathingData, requireRead, ROOM_SOURCES, specialsOf, type PathingData } from "./pathmap";
import { loadPlacedFile, onBuildingGrid, unitGridCells } from "./placement";
import { mapObjectData, readFile } from "./projectfiles";
import { roomCells, roomForReplaced } from "./replace";
import { SWITCH_DEFAULTS, switchedOn } from "./switches";
import { applyTilesetWater } from "./wateroffset";

export interface McpTerrainDoc {
  terrain: Terrain;
  locked: string | null;
  partial: PartialMask | null;
  tilesets(): Promise<{ id: string; name: string; tiles: string[] }[]>;
  gameCliffTypes(): Promise<{ id: string; groundTile: string; upperTile?: string }[]>;
  derive(from?: RebuildFrom): Promise<void>;
  pathing(): Promise<{ cells: Uint8Array; width: number; height: number }>;
  objects: Pick<
    TerrainObjects,
    | "list"
    | "type"
    | "baseOf"
    | "ready"
    | "modelShape"
    | "buildingSpot"
    | "placedSpot"
    | "settleDoodads"
    | "sendBackCrowded"
    | "blockers"
    | "standing"
    | "destructables"
    | "occupancy"
  >;
}

export interface HeadlessDocOptions {
  deriveSaved(key: string, path: string, from: RebuildFrom): Promise<void>;
}

/** What was read, or its failure thrown where it is asked for: tools that don't need the file go on without it, the
 *  others are stopped by it (an unreadable placement file isn't an empty one). */
const whenUsed = <T>(read: Promise<T>): Promise<() => T> => read.then((v) => () => v, (e) => () => { throw e; });

/** Loads the project's terrain, object tables and placement files from disk so AI tools run without opening a WebGL tab. */
export async function openHeadlessTerrainDoc(w3: W3Api, opts: HeadlessDocOptions): Promise<McpTerrainDoc> {
  const { root } = requireMap(w3);
  const path = projectTerrain(w3);
  if (!path) throw new Error("No terrain file (war3map.w3e or map/terrain/terrain.json) is in this project.");

  const doc = { path } as EditorDocument;
  const readProj = (p: string) => readFile(w3, doc, p);

  const [savedW3e, locked, baseSkins, objData, dooFile, unitsFile] = await Promise.all([
    readTerrainBytes(path, {
      readText: () => w3.workspace.readText(path),
      readBytes: () => w3.workspace.readBytes(path),
    }),
    terrainInfoLock(w3, path, path),
    loadSkins(w3),
    mapObjectData(w3),
    whenUsed(loadPlacedFile(w3, "war3map.doo", "doodads")),
    whenUsed(loadPlacedFile(w3, "war3mapUnits.doo", "units")),
  ]);

  const terrain = await applyTilesetWater(w3, parseW3e(savedW3e));
  let partial: PartialMask | null = null;
  if (w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json")) {
    const openState = await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), root);
    if (openState?.error) throw new Error(openState.error);
    partial = partialMask(openState, terrain.width, terrain.height);
  }

  const allSkins = withObjectArt(baseSkins, objData.art);
  const scalesKnown = objData.unread.length === 0;
  const skinById = (id: string): Skin | undefined => allSkins.get(id) ?? allSkins.get(objData.bases.get(id) ?? "");
  const isDoodadType = (id: string) => {
    const k = skinById(id)?.kind;
    return k === "w3d" || k === "w3b";
  };
  const floatsType = (id: string) => {
    const s = skinById(id);
    return s?.kind === "w3d" && !!s.floats;
  };
  const elevRadiusOf = (id: string) => (allSkins.get(id)?.kind === "w3b" ? (allSkins.get(id)?.elevRadius ?? 0) : 0);
  const unitRoomKind = (p: Placed) => unitsEntryKind(p, skinById(p.id)?.kind);

  let pathingDataPromise: Promise<PathingData> | null = null;
  const pathingData = () => (pathingDataPromise ??= loadPathingData(w3, readProj, (id) => objData.bases.get(id)));
  /** pathingData for what says where there is room: an unreadable object data file stops it (footprints would be wrong). */
  const roomData = async () => {
    const data = await pathingData();
    requireRead(data, ROOM_SOURCES);
    return data;
  };

  let cliffTypesPromise: Promise<{ id: string; groundTile: string; upperTile?: string }[]> | null = null;
  const loadGameCliffTypes = () => (cliffTypesPromise ??= w3.game.readText("TerrainArt\\CliffTypes.slk")
    .then((text) => parseSlk(text)
      .filter((r) => r.cliffID)
      .map((r) => ({ id: r.cliffID, groundTile: r.groundTile ?? "", upperTile: r.upperTile })))
    .catch(() => []));

  const doodadCells = new Map<string, PathSize | null>();
  const loadDoodadCells = async (id: string) => {
    if (doodadCells.has(id)) return;
    const data = await pathingData();
    const info = data.placedTex(id);
    doodadCells.set(id, info?.path ? snapSize(await data.placedImage(info)) : null);
  };

  const buildingCells = new Map<string, [number, number] | null>();
  const loadBuildingCells = async (id: string) => {
    if (buildingCells.has(id)) return buildingCells.get(id) ?? null;
    const data = await pathingData();
    const shape = data.unitShape(id);
    const img = shape?.path ? await data.texture(shape.path).catch(() => null) : null;
    const size: [number, number] | null = img ? [img.width, img.height] : null;
    buildingCells.set(id, size);
    return size;
  };

  const roomShapes = new Map<string, RoomShape>();
  const loadRoomShapes = async (doodads: readonly Placed[], extra: Iterable<string> = []) => {
    const keys = new Set([...doodads.map((p) => `w3d:${p.id}`), ...extra]);
    for (const p of unitsFile()?.list ?? []) keys.add(`${unitRoomKind(p)}:${p.id}`);
    const missing = [...keys].filter((k) => !roomShapes.has(k));
    if (!missing.length) return;
    const data = await roomData();
    await Promise.all(missing.map(async (k) => {
      const at = k.indexOf(":");
      roomShapes.set(k, await roomShape(data, k.slice(at + 1), k.slice(0, at)).catch(() => null));
    }));
  };

  const doodadRules = (): DoodadRuleSource => ({
    snap: switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]),
    fix: switchedOn(w3, "terrain.doodads.fixOnLoad", SWITCH_DEFAULTS["terrain.doodads.fixOnLoad"]) && scalesKnown,
    size: (id) => (isDoodadType(id) ? doodadCells.get(id) : null),
    scaleRule: (id) => {
      const skin = skinById(id);
      const range = skin ? savedScaleRange(skin) : undefined;
      return skin && range ? { kind: skin.kind, min: range[0], max: range[1] } : null;
    },
    fixedRot: (id) => {
      if (!scalesKnown) return null;
      const skin = skinById(id);
      return skin?.kind === "w3b" ? skin.fixedRot : null;
    },
  });

  const groundFor = (id: string, x: number, y: number) =>
    doodadGround(terrain, x, y, floatsType(id), elevRadiusOf(id));

  let maskPromise: Promise<Uint8Array> | null = null;
  let walkPromise: Promise<Uint8Array> | null = null;
  let standingPromise: Promise<Uint8Array> | null = null;
  let destructablePromise: Promise<Uint8Array> | null = null;

  const isDestructable = (id: string) => skinById(id)?.kind === "w3b";

  return {
    terrain,
    locked,
    partial,
    tilesets: () => loadTilesets(w3).then((d) => d.sets.map((s) => ({ id: s.id, name: s.name, tiles: s.tiles.map((t) => t.id) }))),
    gameCliffTypes: loadGameCliffTypes,
    derive: (before) => opts.deriveSaved(root, path, before ?? { doodads: dooFile()?.list ?? [] }),
    pathing: async () => {
      const doodads = dooFile()?.list ?? [];
      const { wpm } = await buildPathingMap(
        w3,
        terrain,
        doodads,
        readProj,
        w3.settings.get<number>("terrain.pathing.deepWater"),
        specialsOf(dooFile()?.doc),
        undefined,
        // A map whose info can't be read is read-only, and looked at as a whole (no margins).
        locked ? ["war3map.w3i"] : [],
      );
      const v = new DataView(wpm.buffer, wpm.byteOffset);
      return { cells: wpm.slice(16), width: v.getUint32(8, true), height: v.getUint32(12, true) };
    },
    objects: {
      list: () => [...(unitsFile()?.list ?? []), ...(dooFile()?.list ?? [])],
      baseOf: (id) => objData.bases.get(id),
      type: (id) => {
        const skin = skinById(id);
        if (!skin) return null;
        const fixedRot = presetFixedRot(skin.kind, skin.fixedRot, doodadCells.get(id));
        const er = elevRadiusOf(id);
        return {
          kind: skin.kind,
          numVar: skin.numVar,
          randScale: skin.randScale,
          minScale: skin.minScale,
          maxScale: skin.maxScale,
          fixedRot,
          ...(skin.moveType !== undefined ? { moveType: skin.moveType } : {}),
          ...(skin.kind === "w3d" && skin.floats ? { floats: true } : {}),
          ...(er > 0 ? { elevRadius: er } : {}),
        };
      },
      ready: async (id) => {
        if (isDoodadType(id)) await loadDoodadCells(id).catch(() => {});
      },
      modelShape: async (id) => {
        const skin = skinById(id);
        if (!skin) return null;
        const model = await readTypeModel(skin, 0, readProj).catch(() => null);
        if (!model) return null;
        const { min, max } = bounds(model);
        const x = max[0] - min[0], y = max[1] - min[1];
        return { length: Math.max(x, y) * skin.modelScale, alongX: x >= y };
      },
      buildingSpot: async (id, x, y) => {
        const cells = unitGridCells(id, await loadBuildingCells(id).catch(() => null));
        return cells ? [onBuildingGrid(x, cells[0]), onBuildingGrid(y, cells[1])] : [x, y];
      },
      placedSpot: async (kind, id, x, y, angle) => {
        if (kind === "w3u") {
          const cells = unitGridCells(id, await loadBuildingCells(id).catch(() => null));
          return cells ? { x: onBuildingGrid(x, cells[0]), y: onBuildingGrid(y, cells[1]), angle } : { x, y, angle };
        }
        if (kind !== "w3d" && kind !== "w3b") return { x, y, angle };
        await loadDoodadCells(id).catch(() => {});
        return isDoodadType(id) ? doodadPose(doodadRules(), id, x, y, angle) : { x, y, angle };
      },
      settleDoodads: async (entries, what) => {
        await Promise.all([...new Set(entries.map((e) => e.id))].filter(isDoodadType).map((id) => loadDoodadCells(id).catch(() => {})));
        const rules = doodadRules();
        for (const e of entries) {
          if (isDoodadType(e.id)) settleDoodad(e as Placed & { flags?: number }, rules, (x, y) => groundFor(e.id, x, y), what);
        }
      },
      sendBackCrowded: async (list, copies, file) => {
        const keyOf = (p: Placed) => (file === "units" ? `${unitRoomKind(p)}:${p.id}` : `w3d:${p.id}`);
        const entries = list as Placed[];
        const replaced = entries.filter((p) => copies.has(p) && copies.get(p)!.id !== p.id);
        if (!replaced.length) return 0;
        const extra = [
          ...replaced.map(keyOf),
          ...[...(copies.values() as Iterable<Placed>)].map(keyOf),
          ...(file === "doodads" ? entries.map(keyOf) : (dooFile()?.list ?? []).map((p) => `w3d:${p.id}`)),
        ];
        await loadRoomShapes(file === "doodads" ? entries : (dooFile()?.list ?? []), extra);
        const cellsOf = (p: Placed, key: string) =>
          roomCells(terrain, roomShapes.get(key) ?? null, p.position[0], p.position[1], p.angle);
        const otherFile = file === "doodads"
          ? (unitsFile()?.list ?? []).map((p) => cellsOf(p, `${unitRoomKind(p)}:${p.id}`))
          : (dooFile()?.list ?? []).map((p) => cellsOf(p, `w3d:${p.id}`));
        const kept = entries.filter((p) => !copies.has(p)).map((p) => cellsOf(p, keyOf(p)));
        const swapped = replaced.map((p) => {
          const old = copies.get(p) as Placed;
          return { before: cellsOf(old, keyOf(old)), after: cellsOf(p, keyOf(p)) };
        });
        const fit = roomForReplaced([...otherFile, ...kept], swapped);
        let reverted = 0;
        for (let i = 0; i < replaced.length; i++) {
          if (fit[i]) continue;
          restoreEntry(replaced[i], copies.get(replaced[i])!);
          reverted++;
        }
        return reverted;
      },
      blockers: (objectsOnly) => {
        const blocked = async () => {
          const data = await roomData();
          const buildings = (unitsFile()?.list ?? [])
            .filter((e) => data.unitShape(e.id)?.path)
            .map((entry) => ({ entry, kind: "w3u" }));
          const placed = [...(dooFile()?.list ?? []).map((entry) => ({ entry, kind: "w3d" })), ...buildings];
          return objectsOnly ? Occupancy.mask(terrain, data, placed) : (await Occupancy.build(terrain, data, placed)).blocked;
        };
        return objectsOnly ? (maskPromise ??= blocked()) : (walkPromise ??= blocked());
      },
      standing: () => (standingPromise ??= (async () => {
        const data = await roomData();
        const placed = [
          ...(dooFile()?.list ?? []).filter((e) => !isDestructable(e.id)).map((entry) => ({ entry, kind: "w3d" })),
          ...(unitsFile()?.list ?? []).filter((e) => data.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" })),
        ];
        return Occupancy.mask(terrain, data, placed);
      })()),
      destructables: () => (destructablePromise ??= (async () => {
        const data = await roomData();
        const placed = (dooFile()?.list ?? []).filter((e) => isDestructable(e.id)).map((entry) => ({ entry, kind: "w3b" }));
        return Occupancy.mask(terrain, data, placed);
      })()),
      occupancy: async (opts) => {
        const data = await roomData();
        const placed = [
          ...(dooFile()?.list ?? []).filter((entry) => !opts?.withoutDoodads || skinById(entry.id)?.kind === "w3b").map((entry) => ({ entry, kind: isDoodadType(entry.id) ? "w3d" : (skinById(entry.id)?.kind ?? "w3d") })),
          ...(unitsFile()?.list ?? []).map((entry) => ({ entry, kind: unitRoomKind(entry) })),
        ];
        const wrap = (occ: Occupancy): TerrainOccupancy => ({
          blocked: occ.blocked,
          scratch: () => wrap(occ.copy()),
          footprint: async (kind, id) => {
            const fp = await occ.footprint(id, kind);
            return fp && { width: fp.width, height: fp.height };
          },
          blockedBy: async (kind, id, x, y, angle) => {
            const fp = await occ.footprint(id, kind);
            return fp && occ.blockedBy(fp, x, y, angle, placed);
          },
          fits: async (kind, id, x, y, angle) => {
            if (boundaryRefuses(terrain, kind, id, x, y)) return false;
            const fp = await occ.footprint(id, kind);
            return !fp || occ.fits(fp, x, y, angle);
          },
          mark: async (kind, id, x, y, angle) => {
            const fp = await occ.footprint(id, kind);
            if (fp) occ.mark(fp, x, y, angle);
          },
        });
        return wrap(await Occupancy.build(terrain, data, placed));
      },
    },
  };
}
