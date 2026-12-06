// Where the terrain editor's placed objects stand and how they move, as the World Editor's rules have it: the doodads'
// and buildings' grids and footprints, room for replaced objects, a doodad's ground (water for a floating one), Snap
// and Fix Doodads on Load, the objects that follow an edited ground, moving and turning (one undo step), deleting, and
// the properties panel's edits of one object. Taken out of the terrain editor (index.ts): the placed files, the
// history and the selection come through the session and the host.

import { type PathSize, snapSize } from "./doodadgrid";
import { type RoomShape, roomShape } from "./occupancy";
import { type Placed, unitsEntryKind, savedScaleRange, placement, type Skin } from "./objectskins";
import { roomCells, roomForReplaced } from "./replace";
import { doodadGround } from "./objheights";
import { type DoodadRuleSource, doodadPose, settleDoodad, snapAsOpened, type OpenRuleSource, fixAsOpened } from "./doodadedit";
import { type PlacedFile } from "./placement";
import { type Area, playableArea, inArea } from "../../lib/terrain/area";
import { openRuleSourceOf } from "./openrules";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { worldSphere } from "../../lib/model/frustum";
import { type ObjectInstance } from "./renderer";
import { type Pose, pushMoveEdit } from "./moveedit";
import { heightAt } from "../../lib/terrain/w3e";
import { savedFlags } from "./doodadrules";
import { borderFlags } from "./selectionkeys";
import type { TerrainEditorHandle } from "../../extensions/services";
import { placedValueProblem } from "./values";
import { wholeMap } from "./mcptools";
import { type PathingData } from "./pathmap";
import { onlyPoseChanged, type ViewObjects } from "./viewobjects";
import { type Vec3 } from "../../lib/model/renderer";
import type { Edit, Props, TerrainSession } from "./session";

/** What createPlacedRules needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface PlacedRulesHost {
  readonly inOpenArea: (p: { position: readonly number[]; }) => boolean;
  readonly pushEdit: (e: Edit) => void;
  readonly findInstance: ViewObjects["findInstance"];
  readonly drawMarkers: ViewObjects["drawMarkers"];
  readonly findInstances: ViewObjects["findInstances"];
  readonly rebuildObjects: ViewObjects["rebuild"];
  objectsTouched: boolean;
  readonly moveSplats: () => void;
  readonly onGrid: (id: string, x: number, y: number) => [number, number];
  readonly skinOf: (p: Placed) => Skin | undefined;
  readonly drawnZ: (p: Placed, moveType?: string | undefined, skin?: Skin | undefined) => number;
  readonly scalesKnown: boolean;
  readonly snapsDoodads: () => boolean;
  readonly fixesDoodads: () => boolean;
  readonly pathing: () => Promise<PathingData>;
  readonly selected: () => ObjectInstance | null;
  readonly group: () => Placed[];
  readonly selectObject: (inst: ObjectInstance) => void;
  readonly ringOf: (inst: ObjectInstance) => { x: number; y: number; z: number | undefined; r: number; rgb: Vec3; };
  readonly selectedEntries: () => Placed[];
  readonly clearSelection: () => void;
  readonly handle: TerrainEditorHandle;
}

export function createPlacedRules(sess: TerrainSession, d: PlacedRulesHost) {
  const { terrain, w3, partial, redraw, renderer } = sess;
  const { pathing, snapsDoodads, fixesDoodads, inOpenArea, findInstance, onGrid, skinOf, moveSplats, drawnZ, drawMarkers, findInstances, pushEdit, rebuildObjects } = d;
  /** Group rings are rebuilt once per frame batch of moves, not per object. */
  let groupRingsStale = false;
  /** Pathing texture size of each doodad and destructable type met so far, null for those without (doodadgrid.ts). */
  const doodadCells = new Map<string, PathSize | null>();
  const loadDoodadCells = async (id: string) => {
    if (doodadCells.has(id)) return;
    const data = await pathing();
    const info = data.placedTex(id);
    doodadCells.set(id, info?.path ? snapSize(await data.placedImage(info)) : null);
  };
  /** What each object type met so far takes up for Replace Doodads, by "kind:id" (occupancy.ts roomShape). */
  const roomShapes = new Map<string, RoomShape>();
  /** The kind a unit file's entry's room goes by: a unit or an item. */
  const unitRoomKind = (p: Placed) => unitsEntryKind(p, skinById(p.id)?.kind);
  /** Reads the RoomShapes of everything placed now and of the types `extra` ("kind:id", as roomShapes' keys; a
   *  new type's room is wanted before it is placed); one that can't be read takes no room. */
  const loadRoomShapes = async (doodads: readonly Placed[], extra: Iterable<string> = []) => {
    const keys = new Set([...doodads.map((p) => `w3d:${p.id}`), ...extra]);
    for (const p of sess.unitsFile?.list ?? []) keys.add(`${unitRoomKind(p)}:${p.id}`);
    const missing = [...keys].filter((k) => !roomShapes.has(k));
    if (!missing.length) return;
    const data = await pathing();
    await Promise.all(missing.map(async (k) => {
      const at = k.indexOf(":");
      roomShapes.set(k, await roomShape(data, k.slice(at + 1), k.slice(0, at)).catch(() => null));
    }));
  };
  /** Replace Doodads' and Replace Units' rule for room (replace.ts roomForReplaced): of the entries of `list` (doodads
   *  or units) that took a new type (`was` has them as they were: type, place, facing), the ones whose new footprint
   *  would cover another placed object's, taken in the list's order. The others are every placed doodad, unit and
   *  item not in `was`. Shapes not read yet (loadRoomShapes) take no room. */
  const crowdedReplacements = (list: readonly Placed[], was: ReadonlyMap<Placed, { id: string; position: readonly number[]; angle: number }>, units: boolean): Set<Placed> => {
    const cellsOf = (kind: string, p: { id: string; position: readonly number[]; angle: number }) =>
      roomCells(terrain, roomShapes.get(`${kind}:${p.id}`) ?? null, p.position[0], p.position[1], p.angle);
    const changed = list.filter((p) => was.has(p));
    // `list` is the file the entries are in as the caller holds it (the editor's own, or an MCP edit's copy); the other file is the editor's.
    const others = [...(units ? (sess.dooFile?.list ?? []) : list).filter((p) => !was.has(p)).map((p) => cellsOf("w3d", p)),
      ...(units ? list : (sess.unitsFile?.list ?? [])).filter((p) => !was.has(p)).map((p) => cellsOf(unitRoomKind(p), p))];
    const beforeKind = (p: Placed) => (units ? unitsEntryKind(was.get(p) as Placed, skinById(was.get(p)!.id)?.kind) : "w3d");
    const ok = roomForReplaced(others, changed.map((p) => ({ before: cellsOf(beforeKind(p), was.get(p)!), after: cellsOf(units ? unitRoomKind(p) : "w3d", p) })));
    return new Set(changed.filter((_, i) => !ok[i]));
  };
  const skinById = (id: string) => sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? "");
  const isDoodadType = (id: string) => { const k = skinById(id)?.kind; return k === "w3d" || k === "w3b"; };
  /** Whether type `id` is a doodad that stands on the water where there is water (Skin.floats: lily pads, …). */
  const floatsType = (id: string) => { const s = skinById(id); return s?.kind === "w3d" && !!s.floats; };
  /** A destructable type's Elevation Sample Radius (Skin.elevRadius; none for a custom type, whose own entry
   *  hasn't one), 0 for anything else. */
  const elevRadiusOf = (id: string) => { const s = sess.objects.ctx?.skins.get(id); return s?.kind === "w3b" ? s.elevRadius ?? 0 : 0; };
  /** The height an object of type `id` without a height of its own stands at, x, y: the water's level for a
   *  floating doodad over water, the mean round a destructable with an Elevation Sample Radius (objheights.ts
   *  doodadGround), otherwise the ground. */
  const groundFor = (id: string, x: number, y: number) => doodadGround(terrain, x, y, floatsType(id), elevRadiusOf(id));
  /** A destructable type's fixed rotation (degrees; the map's bfxr on top), which the World Editor turns its
   *  destructables to; null for none and for doodads, whose own it doesn't enforce (doodadgrid.ts). */
  const destructableFixedRot = (id: string): number | null => { const s = skinById(id); return s?.kind === "w3b" ? s.fixedRot : null; };
  /** The World Editor's rules for a doodad being placed, moved, turned or scaled (doodadedit.ts), as the settings
   *  have them now. A type whose pathing size isn't read yet stays where it is asked to be. */
  const doodadRules = (): DoodadRuleSource => ({
    snap: snapsDoodads(),
    fix: fixesDoodads() && d.scalesKnown,
    size: (id) => (isDoodadType(id) ? doodadCells.get(id) : null),
    scaleRule: (id) => {
      const skin = skinById(id), range = skin ? savedScaleRange(skin) : undefined;
      return skin && range ? { kind: skin.kind, min: range[0], max: range[1] } : null;
    },
    fixedRot: (id) => (d.scalesKnown ? destructableFixedRot(id) : null),
  });
  /** Where a doodad moved or turned to (x, y, angle) goes by the rules; units and items as asked. */
  const ruledPose = (id: string, x: number, y: number, angle: number) => (isDoodadType(id) ? doodadPose(doodadRules(), id, x, y, angle) : { x, y, angle });
  /** Applies the rules to doodads among `entries` in place (`what`: the place and facing, the scale), as part of
   *  the edit that changed them; units and items are left alone. */
  const settleDoodads = (entries: readonly Placed[], what: { place?: boolean; scale?: boolean }): boolean => {
    if (!what.place && !what.scale) return false;
    const rules = doodadRules();
    let changed = false;
    for (const p of entries) {
      if (!isDoodadType(p.id) || !settleDoodad(p as Placed & { flags?: number }, rules, (x, y) => groundFor(p.id, x, y), what)) continue;
      changed = true;
      if (what.place) repositioned.add(p);
    }
    return changed;
  };
  /** Puts the doodads of the map just opened on their grids and facings (a destructable's fixed rotation, angles
   *  into 0..360), as the World Editor does when it opens a map (doodadgrid.ts; setting terrain.doodads.snapOnLoad). Not an edit, as in the World Editor: the map isn't
   *  marked as changed and there's no undo step, but the next save writes the new places. A doodad that
   *  follows the ground (no flag 4) lands on it. Pathing textures that can't be read leave their doodads be. */
  async function snapOnOpen(f: PlacedFile, quiet = false) {
    // Taken after the waits: a file reloaded meanwhile is another's, and is taken as it is.
    const n = await snapList(f.list, () => !sess.disposed && sess.dooFile === f, (entry) => repositioned.add(entry));
    if (!n) return;
    d.objectsTouched = true;
    if (quiet) return;
    void w3.window.showInfo(`Put ${n} doodad${n === 1 ? "" : "s"} on ${n === 1 ? "its" : "their"} grid and facing, as the World Editor does when it opens a map; the next save writes ${n === 1 ? "it" : "them"} so (setting Snap Doodads on Load).`);
  }
  /** Snap Doodads on Load's places and facings for the doodads of `list`, in place; `moved` hears of each one that
   *  moved. The number changed; 0 when the pathing data can't be read or `still` is false after the wait. */
  async function snapList(list: Placed[], still: () => boolean, moved?: (entry: Placed) => void): Promise<number> {
    try {
      await Promise.all([...new Set(list.map((p) => p.id))].map(loadDoodadCells));
    } catch (e) {
      console.warn("doodads not put on their grids: the pathing data couldn't be read", e);
      return 0;
    }
    if (!still()) return 0;
    return snapAsOpened(partial ? list.filter(inOpenArea) : list, openRuleSource(null), moved);
  }
  /** What Snap and Fix Doodads on Load go by now (doodadedit.ts). A fixed rotation the map's own data may change
   *  isn't known while that data can't be read: angles only come into 0..360 then. */
  const openRuleSource = (edge: Area | null, scales = d.scalesKnown): OpenRuleSource => openRuleSourceOf({
    terrain, skins: sess.objects.ctx?.skins, bases: sess.objects.ctx?.bases, sizeOf: (id) => doodadCells.get(id) ?? null, fixedRotKnown: d.scalesKnown, scales, edge,
  });
  /** Gives the doodads of the map just opened the scale and flags the World Editor saves them with
   *  (doodadrules.ts; setting terrain.doodads.fixOnLoad): the scale in its type's range, the outside flag from
   *  the playable area, the solid flag set. Not an edit, as the snap: no undo step, the map isn't marked as
   *  changed, the next save writes them. A map whose w3i can't be read keeps its flags (the playable area isn't
   *  known); a type without a range keeps its scale, and so do all with `scales` false (the map's own ranges
   *  couldn't be read). */
  async function fixOnOpen(f: PlacedFile, scales: boolean, quiet = false, w3iRead?: Promise<{ cameraComplements?: number[] } | null>) {
    // Taken after the wait: a file reloaded meanwhile is another's, and is taken as it is.
    const n = await fixList(f.list, scales, () => !sess.disposed && sess.dooFile === f, w3iRead);
    if (!n) return;
    d.objectsTouched = true;
    if (quiet) return;
    void w3.window.showInfo(`Set the scale, flags, life or height of ${n} doodad${n === 1 ? "" : "s"} as the World Editor saves them (scale within the type's range, outside flag from the playable area, on the ground or the water unless fixed); the next save writes ${n === 1 ? "it" : "them"} so (setting Fix Doodads on Load).`);
  }
  /** Fix Doodads on Load's scales, flags and life for the doodads of `list`, in place. The number changed; 0 when
   *  `still` is false after the wait or the types aren't loaded. */
  async function fixList(list: Placed[], scales: boolean, still: () => boolean, w3iRead?: Promise<{ cameraComplements?: number[] } | null>): Promise<number> {
    const info = await (w3iRead ?? readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null));
    if (!still() || !sess.objects.ctx) return 0;
    if (!info) console.warn("doodad flags kept: the map's w3i couldn't be read");
    if (!scales) console.warn("doodad scales kept: the map's doodad or destructable data couldn't be read");
    return fixAsOpened(partial ? list.filter(inOpenArea) : list, openRuleSource(info ? playableArea(info, terrain) : null, scales));
  }
  /** What opening the map does to the doodads of a list (Snap and Fix Doodads on Load, as the settings have them
   *  now), in place: an AI tool's edit of war3map.doo starts from the doodads as the open editor holds them. */
  const openRules = async (list: Placed[]) => {
    await sess.objects.firstLoad.catch(() => {});
    if (snapsDoodads()) await snapList(list, () => !sess.disposed);
    if (!sess.disposed && fixesDoodads()) await fixList(list, d.scalesKnown, () => !sess.disposed);
  };
  const fileOf = (entry: Placed) => (sess.dooFile?.list.includes(entry) ? sess.dooFile : sess.unitsFile?.list.includes(entry) ? sess.unitsFile : null);
  /** Placed objects standing on the given corners' tiles that follow the
   *  ground: units, items and doodads without a fixed height (flag 4). */
  const groundFollowers = (corners: number[]): Placed[] => {
    if (!corners.length) return [];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const i of corners) {
      const cx = i % terrain.width, cy = Math.floor(i / terrain.width);
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
    }
    // Tiles next to a changed corner change too.
    const minX = terrain.offsetX + (x0 - 1) * 128, maxX = terrain.offsetX + (x1 + 1) * 128;
    const minY = terrain.offsetY + (y0 - 1) * 128, maxY = terrain.offsetY + (y1 + 1) * 128;
    const inside = (p: Placed) => p.position[0] >= minX && p.position[0] <= maxX && p.position[1] >= minY && p.position[1] <= maxY;
    const doodads = (sess.dooFile?.list ?? []).filter((p) => !(((p as Placed & { flags?: number }).flags ?? 0) & 4));
    return [...doodads, ...(sess.unitsFile?.list ?? [])].filter(inside);
  };
  /** Objects placed or moved since the last save: saving sets their border flag. Others keep what they have. */
  const repositioned = new Set<Placed>();
  /** Moves/turns an entry and its model in place (no rebuild). */
  const setPlacement = (entry: Placed, wanted: [number, number, number], angle: number, flags?: number) => {
    const inst = findInstance(entry);
    const [gx, gy] = onGrid(entry.id, wanted[0], wanted[1]);
    const position: [number, number, number] = gx === wanted[0] && gy === wanted[1] ? wanted : [gx, gy, groundFor(entry.id, gx, gy)];
    const dx = position[0] - entry.position[0], dy = position[1] - entry.position[1];
    if (dx || dy) {
      repositioned.add(entry);
      const skin = skinOf(entry);
      // Ground marks and shadows go with the object.
      if (skin?.uberSplat || skin?.unitShadow || skin?.buildingShadow) moveSplats();
    }
    entry.position = position;
    entry.angle = angle;
    // A doodad's fixed-height flag, when a move or its undo changes it (before the model is placed again).
    if (flags !== undefined && flags !== flagsOf(entry)) (entry as Placed & { flags?: number }).flags = flags;
    d.objectsTouched = true;
    if (inst?.pick) {
      // The drawn height moves, which for a ship on the water isn't the stored one's move.
      const wasZ = inst.world[14];
      inst.world = placement(entry, inst.pick.extraScale, drawnZ(entry), inst.pick.scaleRange);
      const dz = inst.world[14] - wasZ;
      // Turning an off-centre model (a wall, a bridge) swings its bounds round too: placed again from the model's own.
      if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
      else if (inst.sphere) inst.sphere = [inst.sphere[0] + dx, inst.sphere[1] + dy, inst.sphere[2] + dz, inst.sphere[3]];
      if (inst === d.selected()) d.selectObject(inst);
      if (sess.objects.strays.some((s) => s.inst === inst)) drawMarkers();
    }
    if (d.group().includes(entry)) groupRingsStale = true;
    redraw();
  };
  const refreshGroupRings = (force = false) => {
    if (!force && !groupRingsStale) return;
    groupRingsStale = false;
    renderer.setSelection(findInstances(d.group()).filter((i): i is ObjectInstance => !!i?.pick).map(d.ringOf));
  };
  const poseOf = (p: Placed): Pose => ({ position: [...p.position] as [number, number, number], angle: p.angle, flags: flagsOf(p) });
  /** One undo step for moving/turning several entries. */
  const moveEdits = (entries: Placed[], before: Pose[]) =>
    pushMoveEdit(entries, before, entries.map(poseOf), { setPlacement, refreshRings: refreshGroupRings, pushEdit });
  /** Sets the border flag of what was placed or moved, from where it ended up, and puts any building
   *  that got past the keys and the mouse on its grid: typed coordinates and the "Edit all" fields. */
  const settleMoved = async () => {
    for (const p of sess.unitsFile?.list ?? []) {
      if (!repositioned.has(p)) continue;
      const [x, y] = onGrid(p.id, p.position[0], p.position[1]);
      if (x !== p.position[0] || y !== p.position[1]) p.position = [x, y, heightAt(terrain, x, y)];
    }
    if (!sess.dooFile || !repositioned.size) return;
    // Taken out before the await: what is moved meanwhile stays in the set for the next save.
    const moved = new Set(repositioned);
    repositioned.clear();
    const info = await readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null);
    if (!info) { for (const p of moved) repositioned.add(p); return; }
    const edge = playableArea(info, terrain);
    // Fix Doodads on Load: the solid flag as well, as the World Editor saves it (doodadrules.ts savedFlags).
    const flagsFor = fixesDoodads() ? savedFlags : borderFlags;
    for (const p of sess.dooFile.list) {
      const flags = flagsOf(p);
      if (moved.has(p) && flags !== undefined) (p as Placed & { flags?: number }).flags = flagsFor(flags, !inArea(p.position[0], p.position[1], edge));
    }
  };
  const deleteSelected = () => deleteEntries(d.selectedEntries());
  /** Deletes placements as one undo step. */
  const deleteEntries = (entries: Placed[]) => {
    // Each entry with its file and index, so undo restores the order.
    const items = [...new Set(entries)].map((entry) => ({ entry, f: fileOf(entry)! })).filter((x) => x.f)
      .map((x) => ({ ...x, i: x.f.list.indexOf(x.entry) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i);
    if (!items.length) return;
    const doIt = () => {
      for (const { entry, f } of items) {
        const idx = f.list.indexOf(entry);
        if (idx >= 0) f.list.splice(idx, 1);
      }
    };
    // Only these are drawn or taken out (viewobjects.ts patch), not every object loaded again.
    const doodads = items.filter((x) => x.f === sess.dooFile).map((x) => x.entry), units = items.filter((x) => x.f !== sess.dooFile).map((x) => x.entry);
    const drawn = (how: "add" | "remove") => { d.objectsTouched = true; void sess.objects.patch({ doodads: { [how]: doodads }, units: { [how]: units } }); };
    doIt();
    d.clearSelection();
    // Drawn before the step: a read-only terrain's pushEdit undoes it at once, which draws them again.
    drawn("remove");
    pushEdit({ undo: () => { for (const { entry, f, i } of items) f.list.splice(i, 0, entry); drawn("add"); }, redo: () => { doIt(); drawn("remove"); }, terrain: false, objects: true, listOps: true });
  };
  const flagsOf = (e: Placed) => (e as Placed & { flags?: number }).flags;
  const snapshot = (e: Placed): Props => structuredClone({
    ...(e.player !== undefined ? { player: e.player } : {}), ...(flagsOf(e) !== undefined ? { flags: flagsOf(e) } : {}),
    variation: e.variation, scale: e.scale, position: e.position, angle: e.angle,
  });
  /** Whether a change moves an entry over the ground or turns it: what the doodad grid is applied for (a new height alone isn't). */
  const movesOrTurns = (p: Placed, c: Partial<Props>) =>
    (!!c.position && (c.position[0] !== p.position[0] || c.position[1] !== p.position[1])) || (c.angle !== undefined && c.angle !== p.angle);
  const editProps = (entry: Placed, change: Partial<Props>) => {
    // A place off the map, a scale below 0, a number a placement file can't store: refused, the boxes show the
    // values again (values.ts).
    const why = placedValueProblem({ x: change.position?.[0], y: change.position?.[1], z: change.position?.[2],
      facing: change.angle === undefined ? undefined : (change.angle * 180) / Math.PI, scale: change.scale }, wholeMap(d.handle));
    if (why) {
      void w3.window.showWarning(`Not changed: ${why}`);
      const sel = d.selected();
      if (sel) d.selectObject(sel);
      return;
    }
    const before = snapshot(entry);
    const moved = movesOrTurns(entry, change);
    Object.assign(entry, change);
    if (change.position) repositioned.add(entry);
    // A doodad typed to another place, facing or scale goes where the World Editor puts it, in this step.
    const ruled = settleDoodads([entry], { place: moved, scale: !!change.scale });
    const after = snapshot(entry);
    // Ruled back to what it was (a scale past its type's range that already is at the end): no step.
    if (ruled && JSON.stringify(after) === JSON.stringify(before)) {
      const sel = d.selected();
      if (sel) d.selectObject(sel);
      return;
    }
    // A new place, facing or scale is drawn in place (viewobjects.ts moved); another owner or variation is loaded again.
    const pose = onlyPoseChanged(before, after);
    const drawn = () => { d.objectsTouched = true; void (pose ? sess.objects.moved([entry]) : rebuildObjects()); };
    drawn();
    pushEdit({ undo: () => { Object.assign(entry, structuredClone(before)); if (pose) drawn(); }, redo: () => { Object.assign(entry, structuredClone(after)); if (pose) drawn(); },
      terrain: false, objects: true, listOps: pose });
  };
  return {
    groundFollowers, groundFor, loadDoodadCells, refreshGroupRings, deleteEntries, fileOf, doodadCells, roomShapes,
    snapOnOpen, fixOnOpen, snapshot, movesOrTurns, repositioned, settleDoodads, poseOf, doodadRules, isDoodadType,
    ruledPose, setPlacement, moveEdits, flagsOf, loadRoomShapes, skinById, crowdedReplacements, editProps,
    deleteSelected, elevRadiusOf, unitRoomKind, openRules, settleMoved,
  };
}
