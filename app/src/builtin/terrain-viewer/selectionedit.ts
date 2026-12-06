// What the terrain view's selection panel and keys change on the selected objects: their properties (hit points, hero,
// inventory, owner, ...: unitprops.ts), their drops (dropsedit.ts), Mass Edit, Select Same Type and by filter, the
// nudge and turn keys, Replace of doodads and units, and the doodads' heights (Set Uniform Doodad Heights, Reset
// Selected Doodad Heights). Each change is one undo step. Taken out of the terrain editor (index.ts): the selection
// and the history come through the host; the caches of the map's lists and the types' facts stay there.

import { type MapLists, type Props, type MassField, type Edit } from "./session";
import { type MapInfoService, MAP_INFO_SERVICE, type ObjectsService, OBJECTS_SERVICE, type TerrainEditorHandle } from "../../extensions/services";
import { mapStrings, readMapDocStrict, readMapDoc } from "../../lib/formats/mapdoc";
import { type ItemTableInfo, type DropsUiHost, randomItemEntries, dropsBlock } from "./dropsedit";
import { type RandomGroup } from "../../lib/terrain/randomplace";
import { type Placed, unitsEntryKind, selectableObjects, type Skin } from "./objectskins";
import { type TypeFacts, type PropChange, type PropContext, propSnapshot, changeEach, restoreProps, commonFields } from "./unitprops";
import { loadFactsData, typeFacts, type FactsData } from "./typefacts";
import { h } from "../../workbench/dom";
import { propsPanel } from "./propspanel";
import { TEAM_COLORS } from "../../lib/model/renderer";
import { bulkDrops } from "./dropsview";
import { type ObjVars, compileExpr, evalFor, compileFilter } from "./massedit";
import { placedValueProblem } from "./values";
import { wholeMap } from "./mcptools";
import { heightAt } from "../../lib/terrain/w3e";
import { loadKind } from "../../lib/objects/metadata";
import { typeName } from "./projectfiles";
import { type Pose } from "./moveedit";
import { movedHeight, uniformDefaultHeight, uniformHeight, resetFixedHeight } from "./objheights";
import { type SelectionKey, FIXED_HEIGHT, scaled } from "./selectionkeys";
import { placedNudgeSteps, doodadNudgeSteps, type DoodadRuleSource } from "./doodadedit";
import { scaledNudge, type Bounds } from "./limits";
import { type Turn, centreOf, turnOffset, turnAngle } from "../../lib/terrain/fragment";
import { entryLook, replacePlaced, restoreEntry, replaceableKinds, replaceableBy } from "./aitools";
import { variationAfter } from "./replace";
import { type HeightCommands } from "./toolhost";
import { type PlacedFile } from "./placement";
import { onlyPoseChanged, type ViewObjects } from "./viewobjects";
import type { TerrainSession } from "./session";

/** What createSelectionEdit needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface SelectionEditHost {
  readonly VIEW_LOST: "The terrain editor's 3D view stopped (the graphics device was reset): nothing is edited there until it comes back. Saving works; if it doesn't come back, save, then reopen the editor.";
  readonly keysToMap: () => void;
  readonly resetFixedOn: () => boolean;
  readonly moveBounds: (e: Placed) => Bounds;
  readonly stepPosition: () => { length: number; at: number };
  readonly refuseLost: () => boolean;
  readonly pushEdit: (e: Edit) => void;
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly shownInstances: ViewObjects["shownInstances"];
  readonly findInstances: ViewObjects["findInstances"];
  objectsTouched: boolean;
  readonly buildingCells: Map<string, [number, number] | null>;
  readonly loadCells: (id: string) => Promise<void>;
  readonly onGrid: (id: string, x: number, y: number) => [number, number];
  readonly skinOf: (p: Placed) => Skin | undefined;
  readonly loadDoodadCells: (id: string) => Promise<void>;
  readonly loadRoomShapes: (doodads: readonly Placed[], extra?: Iterable<string>) => Promise<void>;
  readonly crowdedReplacements: (list: readonly Placed[], was: ReadonlyMap<Placed, { id: string; position: readonly number[]; angle: number; }>, units: boolean) => Set<Placed>;
  readonly skinById: (id: string) => any;
  readonly isDoodadType: (id: string) => boolean;
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly doodadRules: () => DoodadRuleSource;
  readonly ruledPose: (id: string, x: number, y: number, angle: number) => { x: number; y: number; angle: number; };
  readonly settleDoodads: (entries: readonly Placed[], what: { place?: boolean; scale?: boolean; }) => boolean;
  readonly fileOf: (entry: Placed) => PlacedFile | null;
  readonly repositioned: Set<Placed>;
  readonly setPlacement: (entry: Placed, wanted: [number, number, number], angle: number, flags?: number) => void;
  readonly refreshGroupRings: () => void;
  readonly poseOf: (p: Placed) => Pose;
  readonly moveEdits: (entries: Placed[], before: Pose[]) => void;
  readonly flagsOf: (e: Placed) => number | undefined;
  readonly snapshot: (e: Placed) => Props;
  readonly movesOrTurns: (p: Placed, c: Partial<Props>) => boolean;
  readonly listsRoot: string;
  readonly rotateSelected: (deg: number) => void;
  readonly selectedEntries: () => Placed[];
  readonly selectEntries: (entries: Placed[]) => void;
  readonly boxKinds: Set<string>;
  readonly handle: TerrainEditorHandle;
}

export function createSelectionEdit(sess: TerrainSession, dd: SelectionEditHost) {
  const { w3, el, terrain, renderer } = sess;
  const { listsRoot, skinOf, fileOf, refuseLost, pushEdit, rebuildObjects, snapshot, movesOrTurns, repositioned, settleDoodads, shownInstances, groundFor, resetFixedOn, poseOf, doodadRules, buildingCells, isDoodadType, moveBounds, ruledPose, setPlacement, moveEdits, flagsOf, refreshGroupRings, loadCells, loadDoodadCells, loadRoomShapes, skinById, onGrid, crowdedReplacements, findInstances, keysToMap, VIEW_LOST } = dd;
  /** The types' facts, read once and again after the object data or gameplay constants are saved. */
  let factsData: Promise<FactsData> | null = null;
  /** The lists as saved, read once and again after a save. */
  let mapLists: Promise<MapLists> | null = null;
  /** The lists as last read, for a change that can't wait for them (the Item Drops tab reads them before it shows). */
  let knownLists: MapLists | null = null, listsRead = 0;
  /** Map Properties' service, for the item tables as its open editor holds them; null without it (disabled). */
  let mapInfoService: Promise<MapInfoService | null> | null = null;
  const getMapInfoService = () => (mapInfoService ??= w3.services.get<MapInfoService>(MAP_INFO_SERVICE).catch(() => null));
  /** The lists now: the item tables of an open Map Properties editor of this project (unsaved changes included),
   *  else as saved. */
  const loadMapLists = async (): Promise<MapLists> => {
    const read = ++listsRead;
    const [saved, svc] = await Promise.all([loadSavedLists(), getMapInfoService()]);
    const live = svc?.liveItemTables(listsRoot) ?? null;
    const lists: MapLists = live ? { ...saved, tables: live, tablesLive: true } : saved;
    // A read overtaken by a newer one (after a save, or an edit in Map Properties) doesn't overwrite its lists.
    if (read === listsRead) knownLists = lists;
    return lists;
  };
  const loadSavedLists = (): Promise<MapLists> => {
    if (mapLists) return mapLists;
    return mapLists = (async (): Promise<MapLists> => {
      const text = await mapStrings(w3).catch(() => (v: string) => v);
      // A file that isn't there has no tables or regions; one that can't be read leaves the tables unknown (null):
      // then nothing is refused for naming a table, and nothing is offered either.
      const doc = await readMapDocStrict<{ itemTables?: ItemTableInfo[]; unitTables?: RandomGroup[] }>(w3, "map/war3map.w3i.json").then((i) => i ?? {}, () => null);
      const info = doc && (doc.itemTables ?? []).map((t) => ({ number: t.number, name: text(t.name), sets: Array.isArray(t.sets) ? t.sets : [] }));
      const groups = doc && (doc.unitTables ?? []).map((g) => ({ ...g, name: text(g.name), positions: Array.isArray(g.positions) ? g.positions : [] }));
      const regions = await readMapDoc<{ regions?: { index: number; name: string }[] }>(w3, "map/war3map.w3r.json").catch(() => null);
      return { tables: info, groups, regions: (regions?.regions ?? []).map((r) => ({ index: r.index, name: text(r.name) })) };
    })();
  };
  const kindOfEntry = (p: Placed) => {
    const k = skinOf(p)?.kind;
    return fileOf(p) === sess.dooFile ? (k === "w3d" ? "w3d" : k ?? "w3d") : unitsEntryKind(p, k);
  };
  const factsOf = async (entries: Placed[]): Promise<{ entry: Placed; facts: TypeFacts }[]> => {
    const load = factsData ??= loadFactsData(w3);
    // A failed read is tried again next time.
    const d = await load.catch((e) => { if (factsData === load) factsData = null; throw e; });
    return entries.map((entry) => ({ entry, facts: typeFacts(entry.id, kindOfEntry(entry), d) }));
  };
  /** A properties change to the objects as one undo step; the reason when it's refused, and then nothing changed. */
  const changeProps = (items: { entry: Placed; facts: TypeFacts }[], c: PropChange, ctx: PropContext): string | null =>
    changePropsEach(items.map((it) => ({ ...it, change: c })), ctx);
  /** A change of its own to each object (drops copied, a set added to each) as one undo step; the reason when it's
   *  refused, and then nothing changed. */
  const changePropsEach = (items: { entry: Placed; facts: TypeFacts; change: PropChange }[], ctx: PropContext): string | null => {
    if (refuseLost()) return null;
    if (!sess.editable) return "this terrain is read-only.";
    // A change that waited (an item picked) while this editor was closed: it would go nowhere.
    if (sess.disposed) return "the terrain editor was closed meanwhile.";
    // Objects deleted or reloaded since the panel was made aren't changed.
    if (items.some((it) => !fileOf(it.entry)?.list.includes(it.entry))) return "the selection changed meanwhile; select the objects again.";
    const before = items.map((it) => propSnapshot(it.entry));
    const r = changeEach(items, ctx);
    if ("error" in r) return r.error;
    if (!r.changed.length) return null;
    const after = items.map((it) => propSnapshot(it.entry));
    const set = (v: Record<string, unknown>[]) => items.forEach((it, i) => restoreProps(it.entry, v[i]));
    pushEdit({ undo: () => set(before), redo: () => set(after), terrain: false, objects: true });
    dd.objectsTouched = true;
    void rebuildObjects();
    return null;
  };
  /** The Properties part of the selection panel for `entries`, filled in once the types' facts are read. Nothing
   *  is shown if the selection has moved on by then. */
  const propsSlot = (selected: Placed[]) => {
    // A start location has no properties: what the other objects share is shown (Ctrl+A selects it too).
    const entries = selected.filter((p) => p.id !== "sloc");
    const slot = h("div.terrain-props-slot");
    const stillShown = () => slot.isConnected && JSON.stringify(dd.selectedEntries().map((p) => fileOf(p)?.list.indexOf(p))) === JSON.stringify(selected.map((p) => fileOf(p)?.list.indexOf(p)));
    void Promise.all([factsOf(entries), loadMapLists()]).then(([items, lists]) => {
      if (!stillShown()) return;
      const ctx: PropContext = { tables: lists.tables?.map((t) => t.number), regions: lists.regions.map((r) => r.index), groups: lists.groups ?? undefined };
      const show = () => { const panel = propsPanel(host); slot.replaceChildren(...(panel ? [panel] : [])); };
      const host: Parameters<typeof propsPanel>[0] = {
        items, regions: lists.regions, groups: lists.groups, readOnly: !sess.editable,
        change: (c) => changeProps(items, c, ctx),
        editGroups: () => void w3.commands.execute("w3.mapInfo.open", "techtree").catch((e) => w3.window.showError(String((e as Error).message ?? e))),
        name: (id, kinds) => w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.name(id, kinds)),
        pick: (title, kinds) => w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.pick(el, { title, kinds })).then((o) => o?.id),
        colorName: (n) => TEAM_COLORS[n]?.[0] ?? `#${n}`,
        warn: (m) => {
          void w3.window.showWarning(m);
          // The boxes show the values again, not what was typed.
          if (stillShown()) show();
        },
      };
      show();
    }).catch((e) => {
      if (stillShown()) slot.replaceChildren(h("div.muted", {}, `Properties couldn't be read: ${(e as Error).message ?? e}`));
    });
    return slot;
  };
  // ---- drops: the Selection panel's Drops block and the Item Drops tab (dropsedit.ts, dropstab.ts) ----------
  /** A new map item table, made in Map Properties (one undo step there, opened on it for its items), and the objects
   *  drop from it (one undo step here). `still` says whether the objects are still the ones asked about. */
  const createTableFor = async (items: { entry: Placed; facts: TypeFacts }[], lists: MapLists, ctx: PropContext, still: () => boolean, warn: (m: string) => void) => {
    const root = w3.workspace.project()?.root;
    let made: { number: number; name: string };
    try {
      made = await w3.commands.execute<{ number: number; name: string }>("w3.mapInfo.createItemTable");
    } catch (e) {
      void w3.window.showError(`No item table was made: ${(e as Error).message ?? e}`);
      return;
    }
    // Another project, or this editor closed meanwhile: the table isn't this one's to use.
    if (sess.disposed || w3.workspace.project()?.root !== root) return;
    // Not saved yet, so not in the file the lists come from: known here until war3map.w3i is saved and the lists
    // are read again (a table discarded unsaved then shows as not in the map). Made with one empty set (addItemTable).
    if (lists.tables && !lists.tables.some((t) => t.number === made.number)) lists.tables.push({ ...made, sets: [[]] });
    ctx.tables = lists.tables?.map((t) => t.number);
    if (!still()) {
      void w3.window.showInfo(`Made ${made.name} (#${made.number}). The objects changed meanwhile: choose it under Drops › Map item table.`);
      return;
    }
    const why = changeProps(items, { field: "drops", value: { mode: "table", table: made.number } }, ctx);
    if (why) warn(`Not changed: ${why}`);
  };
  /** What the drops views are given for `items`: the tables, names and icons, the picker, and bulk edits made one
   *  undo step here. */
  const dropsUi = (items: { entry: Placed; facts: TypeFacts }[], lists: MapLists, ctx: PropContext, still: () => boolean, warn: (m: string) => void): DropsUiHost => {
    const objects = () => w3.services.get<ObjectsService>(OBJECTS_SERVICE);
    return {
      readOnly: !sess.editable, tables: lists.tables, tablesUnsaved: !lists.tablesLive && w3.editors.isDirty("map/war3map.w3i.json"),
      itemName: (id) => objects().then((s) => s.name(id, ["w3t"])),
      itemIcon: (id) => objects().then((s) => s.icon("w3t", id)),
      pickItem: (title) => objects().then((s) => s.pick(el, { title, kinds: ["w3t"], extra: randomItemEntries() })).then((o) => o?.id),
      bulk: (edit) => {
        const r = bulkDrops(items.map((it) => it.entry), edit);
        if ("error" in r) return r.error;
        return changePropsEach(items.map((it, i) => ({ ...it, change: { field: "drops", value: r.drops[i] } })), ctx);
      },
      warn,
      openItemTables: (n) => void w3.commands.execute("w3.mapInfo.open", "techtree", n === undefined ? "item-tables" : `item-table-${n}`)
        .catch((e) => w3.window.showError(String((e as Error).message ?? e))),
      createItemTable: () => createTableFor(items, lists, ctx, still, warn),
    };
  };
  /** The Selection panel's Drops block for `entries` (when they all can drop items), filled in once the types' facts
   *  are read; nothing if the selection has moved on by then. */
  const dropsSlot = (selected: Placed[]) => {
    // A start location has no properties: what the other objects share is shown (Ctrl+A selects it too).
    const entries = selected.filter((p) => p.id !== "sloc");
    const slot = h("div.terrain-drops-slot");
    const stillShown = () => slot.isConnected && JSON.stringify(dd.selectedEntries().map((p) => fileOf(p)?.list.indexOf(p))) === JSON.stringify(selected.map((p) => fileOf(p)?.list.indexOf(p)));
    void Promise.all([factsOf(entries), loadMapLists()]).then(([items, lists]) => {
      if (!stillShown() || !commonFields(items).includes("drops")) return;
      const ctx: PropContext = { tables: lists.tables?.map((t) => t.number), regions: lists.regions.map((r) => r.index), groups: lists.groups ?? undefined };
      const show = () => slot.replaceChildren(dropsBlock(ui, entries, () => void w3.commands.execute("w3.terrain.itemDrops", "selection").catch((e) => w3.window.showError(String((e as Error).message ?? e)))));
      const ui = dropsUi(items, lists, ctx, () => stillShown(), (m) => {
        void w3.window.showWarning(m);
        // The boxes show the values again, not what was typed.
        if (stillShown()) show();
      });
      show();
    }).catch((e) => {
      if (stillShown()) slot.replaceChildren(h("div.muted", {}, `Drops couldn't be read: ${(e as Error).message ?? e}`));
    });
    return slot;
  };
  // ---- mass edit, select by type/filter, face point ---------------------------------
  const DEG = 180 / Math.PI;
  const varsOf = (p: Placed): ObjVars => ({
    x: p.position[0], y: p.position[1], z: p.position[2],
    facing: (((p.angle * DEG) % 360) + 360) % 360, scale: p.scale[0], variation: p.variation,
    owner: p.player !== undefined ? p.player + 1 : 0,
  });
  /** Applies new values to entries as one undo step (x/y moves keep objects on the ground). */
  const applyMass = (entries: Placed[], change: (p: Placed, i: number) => Partial<Props> | null) => {
    const before = entries.map(snapshot);
    let n = 0, ruled = false;
    entries.forEach((p, i) => {
      const c = change(p, i);
      if (!c) return;
      const moved = movesOrTurns(p, c);
      Object.assign(p, c);
      n++;
      if (c.position) repositioned.add(p);
      // Doodads go where the World Editor puts them, and keep to their scale range, in this step.
      if (settleDoodads([p], { place: moved, scale: !!c.scale })) ruled = true;
    });
    if (!n) return;
    const after = entries.map(snapshot);
    // Ruled back to what they were (a size key at the end of the range): no step.
    if (ruled && JSON.stringify(after) === JSON.stringify(before)) return;
    // Moved, turned, raised or sized only (the height and size keys, Drop to ground): drawn in place (viewobjects.ts
    // moved). Another owner or variation is loaded again.
    const pose = entries.every((_, i) => onlyPoseChanged(before[i], after[i]));
    const drawn = () => { dd.objectsTouched = true; void (pose ? sess.objects.moved(entries) : rebuildObjects()); };
    const set = (v: Props[]) => { entries.forEach((p, i) => Object.assign(p, structuredClone(v[i]))); if (pose) drawn(); };
    drawn();
    pushEdit({ undo: () => set(before), redo: () => set(after), terrain: false, objects: true, listOps: pose });
  };
  /** Sets `field` of every entry to the expression's value; returns an error message or null. */
  const massEdit = (entries: Placed[], field: MassField, src: string): string | null => {
    let node;
    try { node = compileExpr(src); } catch (e) { return (e as Error).message; }
    const vals = entries.map((p, i) => { const v = varsOf(p); return evalFor(node, v, v[field], i, entries.length); });
    if (vals.some((v) => !Number.isFinite(v))) return "the expression gives no number for some objects";
    // A value an object can't take refuses the whole edit, with its first such object named (values.ts): it isn't
    // held to the nearest one that fits.
    for (const [i, p] of entries.entries()) {
      const v = vals[i];
      const asked = field === "owner" ? (p.player !== undefined ? { player: v - 1 } : {})
        : field === "variation" ? { variation: v, numVar: skinOf(p)?.numVar ?? 1 }
          : field === "scale" ? { scale: [v] } : { [field]: v };
      const why = placedValueProblem(asked, wholeMap(dd.handle));
      if (why) return `${p.id}: ${why}`;
    }
    applyMass(entries, (p, i) => {
      const v = vals[i];
      switch (field) {
        case "x": case "y": {
          const x = field === "x" ? v : p.position[0], y = field === "y" ? v : p.position[1];
          return { position: [x, y, heightAt(terrain, x, y)] };
        }
        case "z": return isDoodadType(p.id)
          ? { position: [p.position[0], p.position[1], v], flags: (flagsOf(p) ?? 2) | FIXED_HEIGHT }
          : { position: [p.position[0], p.position[1], v] };
        case "facing": return { angle: v / DEG };
        case "scale": return { scale: [v, v, v] };
        case "variation": return { variation: v };
        case "owner": return p.player !== undefined ? { player: v - 1 } : null;
      }
    });
    return null;
  };
  /** Every placed object with a model (the groups not hidden). */
  const allPlaced = (): { p: Placed; kind: string; id: string }[] => selectableObjects(shownInstances(), renderer.hiddenGroups);
  const selectSameTypes = () => {
    const ids = new Set(dd.selectedEntries().map((p) => p.id));
    dd.selectEntries(allPlaced().filter((o) => ids.has(o.id)).map((o) => o.p));
  };
  /** Selects every object matching a filter; returns an error message or null. */
  const selectMatching = async (src: string): Promise<string | null> => {
    let test;
    try { test = compileFilter(src); } catch (e) { return (e as Error).message; }
    const names = new Map<string, string>();
    for (const k of ["w3u", "w3t", "w3b", "w3d"]) {
      const kd = await loadKind(w3, k).catch(() => null);
      if (kd) for (const [id, n] of kd.names) names.set(id, n);
    }
    const nameOf = (id: string) => typeName(names, sess.objects.ctx?.bases, id) ?? id;
    const found = allPlaced().filter((o) => dd.boxKinds.has(o.kind) && test({ ...varsOf(o.p), id: o.id, kind: o.kind, name: nameOf(o.id) })).map((o) => o.p);
    dd.selectEntries(found);
    if (!found.length) w3.window.showInfo("No objects match.");
    return null;
  };
  /** Where `from` (a pose before a move) lands at x, y, and its flags then: on the ground, except that a doodad
   *  with a height of its own keeps it, unless the Reset Fixed Object Heights switch is on and it moved
   *  (objheights.ts movedHeight). A floating doodad's ground is the water where there is water (`id`: its type;
   *  objheights.ts doodadGround). */
  const landed = (from: Pose, x: number, y: number, id: string): { position: [number, number, number]; flags: number | undefined } => {
    const moved = x !== from.position[0] || y !== from.position[1];
    const r = movedHeight({ position: from.position, flags: from.flags }, groundFor(id, x, y), moved, resetFixedOn());
    return { position: [x, y, r.z], flags: r.flags };
  };
  /** The World Editor's keys for the selection. Height and size are for doodads and destructables. */
  const keyEdit = (key: SelectionKey) => {
    const entries = dd.selectedEntries(), doodads = entries.filter((p) => sess.dooFile?.list.includes(p));
    if ("rotate" in key) dd.rotateSelected(key.rotate);
    else if ("nudge" in key) {
      const before = entries.map(poseOf);
      // A building and a doodad on a grid nudge a whole 64 (eight nudges): less would round back. The bounds
      // are applied to the nudge as it will be moved, steps and all.
      const rules = doodadRules();
      const steps = entries.map((p) => placedNudgeSteps(p.id, !!buildingCells.get(p.id), isDoodadType(p.id) ? doodadNudgeSteps(rules, p.id) : null));
      const moves = scaledNudge(entries.map((p) => [p.position[0], p.position[1]] as const), entries.map(moveBounds), steps, key.nudge);
      for (const [i, p] of entries.entries()) {
        const at = ruledPose(p.id, p.position[0] + moves[i][0], p.position[1] + moves[i][1], p.angle);
        const to = landed(poseOf(p), at.x, at.y, p.id);
        setPlacement(p, to.position, at.angle, to.flags);
      }
      moveEdits(entries, before);
    } else if ("raise" in key) {
      applyMass(doodads, (p) => ({ position: [p.position[0], p.position[1], p.position[2] + key.raise], flags: (flagsOf(p) ?? 2) | FIXED_HEIGHT }));
    } else applyMass(doodads, (p) => ({ scale: scaled(p.scale, key.scale) }));
  };
  /** The selection mirrored or turned a quarter around its middle, as one undo step. */
  const turnSelection = (turn: Turn) => {
    const entries = dd.selectedEntries(), before = entries.map(poseOf), [cx, cy] = centreOf(entries.map((p) => p.position));
    for (const p of entries) {
      const [dx, dy] = turnOffset(turn, p.position[0] - cx, p.position[1] - cy);
      const at = ruledPose(p.id, cx + dx, cy + dy, turnAngle(turn, p.angle));
      const to = landed(poseOf(p), at.x, at.y, p.id);
      setPlacement(p, to.position, at.angle, to.flags);
    }
    moveEdits(entries, before);
    refreshGroupRings();
  };
  /** Placed objects become other types where they stand (`swaps`: old id → new id), as one undo step; with
   *  `newVariations` each takes a random variation of its new type; with `room` (Replace Doodads) a doodad whose new
   *  footprint would cover another object's stays as it was (crowdedReplacements). How many changed (0 when the
   *  view was lost). */
  const replaceEntries = async (entries: Placed[], swaps: Record<string, string>, newVariations = false, room = false): Promise<number> => {
    let swapped = entries.filter((p) => swaps[p.id] !== undefined && swaps[p.id] !== p.id);
    if (!swapped.length) return 0;
    for (const id of new Set(swapped.map((p) => swaps[p.id]))) await loadCells(id).catch(() => { /* stays free */ });
    for (const id of new Set(swapped.map((p) => swaps[p.id]))) if (isDoodadType(id)) await loadDoodadCells(id).catch(() => { /* stays where it is */ });
    if (room) await loadRoomShapes(sess.dooFile?.list ?? [], Object.values(swaps).map((id) => `${isDoodadType(id) ? "w3d" : skinById(id)?.kind === "w3t" ? "w3t" : "w3u"}:${id}`));
    if (refuseLost()) return 0;
    // Taken after the waits: an edit meanwhile may have removed some or changed their type.
    swapped = swapped.filter((p) => swaps[p.id] !== undefined && swaps[p.id] !== p.id && !!fileOf(p));
    if (!swapped.length) return 0;
    // The whole entry, so an undo is exact whatever a replace changed (id, skin, variation, life, scale, flags).
    type Look = Placed;
    const look = (p: Placed): Look => entryLook(p);
    let before = swapped.map(look);
    const numVar = (id: string) => dd.handle.objects.type(id)?.numVar ?? 1;
    replacePlaced(swapped as Parameters<typeof replacePlaced>[0], swaps, null, numVar, (id) => sess.objects.ctx?.skins?.get(id)?.kind);
    swapped.forEach((p, i) => {
      if (newVariations && p.variation !== undefined) p.variation = Math.floor(Math.random() * numVar(p.id));
      else if (p.variation !== undefined && before[i].variation !== undefined) p.variation = variationAfter(before[i].variation as number, numVar(p.id));
      // A building of another size has another spot on the grid.
      const [x, y] = onGrid(p.id, p.position[0], p.position[1]);
      if (x !== p.position[0] || y !== p.position[1]) { p.position = [x, y, groundFor(p.id, x, y)]; repositioned.add(p); }
    });
    // A doodad of another texture size has another grid, facing and scale range (as place and move do).
    settleDoodads(swapped, { place: true, scale: true });
    if (room) {
      const was = new Map(swapped.map((p, i) => [p, before[i]]));
      const units = !!sess.unitsFile?.list.includes(swapped[0]);
      const crowded = crowdedReplacements(units ? sess.unitsFile!.list : sess.dooFile?.list ?? [], was, units);
      for (const p of crowded) restoreEntry(p, was.get(p)!);
      before = before.filter((_, i) => !crowded.has(swapped[i]));
      swapped = swapped.filter((p) => !crowded.has(p));
      if (!swapped.length) return 0;
    }
    const after = swapped.map(look);
    const put = (v: Look[]) => { swapped.forEach((p, i) => restoreEntry(p, v[i])); };
    pushEdit({ undo: () => put(before), redo: () => put(after), terrain: false, objects: true });
    dd.objectsTouched = true;
    await rebuildObjects();
    return swapped.length;
  };
  /** The selection becomes another type where it stands, as one undo step. */
  const replaceSelected = async () => {
    const entries = dd.selectedEntries().filter((p) => p.id !== "sloc");
    const found = findInstances(entries);
    const kinds = new Map(entries.map((p, i) => [p, found[i]?.pick?.kind ?? (sess.dooFile?.list.includes(p) ? "w3d" : "w3u")]));
    if (!kinds.size) return;
    const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
    const chosen = await objects.pick(el, { title: `Replace ${entries.length === 1 ? "this" : `these ${entries.length}`} with…`, kinds: replaceableKinds(kinds.values()) });
    keysToMap();
    if (!chosen || refuseLost()) return;
    const swapped = entries.filter((p) => replaceableBy(kinds.get(p) as string, chosen.kind) && p.id !== chosen.id);
    if (!swapped.length) return;
    const n = await replaceEntries(swapped, Object.fromEntries(swapped.map((p) => [p.id, chosen.id])), false, true);
    if (!n) {
      if (!sess.glDead) void w3.window.showInfo(`Nothing was replaced: each ${chosen.name} would cover another object, which the World Editor's Replace refuses too.`);
      return;
    }
    dd.selectEntries(entries);
    const left = entries.length - n;
    if (left) void w3.window.showInfo(`Replaced ${n}. The other ${left} can't become ${chosen.name}, already are, or would cover another object.`);
  };
  const turnButtons = () => [
    ...([["mirrorX", "Mirror ↔", "Mirror east to west (H)"], ["mirrorY", "Mirror ↕", "Mirror north to south (V)"], ["cw", "Turn 90°", "Turn a quarter clockwise (R, back with Shift+R)"]] as const)
      .map(([turn, label, title]) => h("button", { title, onclick: () => turnSelection(turn) }, label)),
    h("button", { title: "Swap what's selected for another type, where it stands", onclick: () => void replaceSelected().catch((e) => w3.window.showError(String(e))) }, "Replace…"),
  ];

  // ---- heights: Set Uniform Doodad Heights, Reset Selected Doodad Heights ---------------------
  const selectedDoodads = () => dd.selectedEntries().filter((p) => sess.dooFile?.list.includes(p));
  const heightCommands: HeightCommands = {
    uniformDefaultHeight: () => uniformDefaultHeight(selectedDoodads()),
    setUniformHeights: async (height) => {
      if (!sess.editable) return "This terrain is read-only.";
      if (sess.glDead) return VIEW_LOST;
      const doodads = selectedDoodads();
      if (!doodads.length) return "No doodads are selected: select doodads or destructables first.";
      const z = height ?? uniformDefaultHeight(doodads)!;
      if (!Number.isFinite(z)) return "That isn't a height.";
      const beforePos = dd.stepPosition();
      applyMass(doodads, (p) => uniformHeight({ position: p.position, flags: flagsOf(p) }, z));
      const afterPos = dd.stepPosition();
      return afterPos.length === beforePos.length && afterPos.at === beforePos.at ? "The selected doodads stand at that height already." : null;
    },
    resetFixedHeights: () => {
      if (!sess.editable) return "This terrain is read-only.";
      if (sess.glDead) return VIEW_LOST;
      const doodads = selectedDoodads();
      if (!doodads.length) return "No doodads are selected: select doodads or destructables first.";
      const beforePos = dd.stepPosition();
      applyMass(doodads, (p) => resetFixedHeight({ position: p.position, flags: flagsOf(p) }, groundFor(p.id, p.position[0], p.position[1])));
      const afterPos = dd.stepPosition();
      return afterPos.length === beforePos.length && afterPos.at === beforePos.at ? "None of the selected doodads has a fixed height." : null;
    },
  };
  const heightButtons = (includeReset = true) => !selectedDoodads().length ? [] : [
    h("button", { title: "Put the selected doodads at one height (command: Set Uniform Doodad Heights)", onclick: () => void w3.commands.execute("w3.terrain.setUniformDoodadHeights").then(() => keysToMap()) }, "Set height…"),
    ...(includeReset ? [h("button", { title: "Put the selected doodads that have a height of their own back onto the ground and let them follow it again (command: Reset Selected Doodad Heights)", onclick: () => void w3.commands.execute("w3.terrain.resetFixedObjectHeights").then(() => keysToMap()) }, "Reset height")] : []),
  ];
  return {
    turnSelection, allPlaced, landed, dropsSlot, propsSlot, selectSameTypes, turnButtons, heightButtons, varsOf,
    massEdit, applyMass, selectMatching, factsOf, loadMapLists, loadSavedLists, changePropsEach, createTableFor,
    replaceEntries, keyEdit, heightCommands,
    invalidateFacts: () => { factsData = null; },
    invalidateMapLists: () => { mapLists = null; },
    knownLists: () => knownLists,
    mapInfoService: getMapInfoService,
  };
}
