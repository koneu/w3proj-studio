// Copy and paste in the terrain view: Ctrl+C of the selected objects or of an area of ground (with what stands on it),
// the paste that follows the pointer as ghosts until Esc (H and V mirror it, Shift+R turns it), each click one undo
// step, the custom types a paste brings from another map, and the area panel (Replace tile or cliff type, cliff
// levels, Reset height field). Also the key commands that come before a tab's own (earlyKeys) and the tab's (tabKeys).
// Taken out of the terrain editor (index.ts): the selection, the history and the tile lists come through the host.

import { type Vec3, TEAM_COLORS } from "../../lib/model/renderer";
import { type Fragment, fragmentOf, type CornerArea, changeArea, centreOf, groundOf, groundOrigin, type FragmentObject, cliffNumbers, stampGround, tileSnapshot, restoreTiles, turnFragment, type Turn } from "../../lib/terrain/fragment";
import { entryIds, renamedEntry } from "../../lib/terrain/entryids";
import { type ObjectsService, OBJECTS_SERVICE, type TerrainEditorHandle, type TerrainToolGroupInstance } from "../../extensions/services";
import { type Placed, placement, scaleRange, type Skin } from "./objectskins";
import { hasPathSize, type PathSize } from "./doodadgrid";
import { unitGridCells, copyCentre, pasteCentreAt, type PlacedFile, pastedEntry } from "./placement";
import { heightAt, type Corner, drawnGroundTiles, replaceTileNames, replaceSlots, groundHeight, setGroundHeight } from "../../lib/terrain/w3e";
import { parseSlk } from "../../lib/formats/text";
import { h } from "../../workbench/dom";
import { cliffSlot, CornerUndo, MAX_CLIFF_TYPES } from "../../lib/terrain/cliffs";
import { adjustCliffLevels, TOP_LEVEL } from "../../lib/terrain/wholemap";
import { inArea } from "../../lib/terrain/area";
import { wholeMap } from "./mcptools";
import { pastedHeight, pastedFlags } from "./objheights";
import { FIXED_HEIGHT, CANCEL_COMMAND, turnOf, CLIPBOARD_COMMANDS, DELETE_COMMAND } from "./selectionkeys";
import { cornersOpen, notOpenText } from "../../lib/terrain/openset";
import { type PasteSkips, pasteSkipText } from "./limits";
import { listCommandOf } from "../../lib/terrain/objectlist";
import { paletteCommandOf } from "../../lib/terrain/palettecmds";
import { type DoodadRuleSource } from "./doodadedit";
import { type TerrainToolRegistry } from "./toolhost";
import { NEUTRAL } from "./editorshare";
import type { Edit, TerrainSession } from "./session";

/** What Ctrl+C took: stays over tabs, so it can go into another open map. */
let clipboard: Fragment | null = null;

/** The custom types a Ctrl+C gathers for a paste in another map, read from the object data as it goes on. */
export const clipboardTypesReady = () => clipboard?.typesReady;

/** What createClipboard needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface ClipboardHost {
  readonly toolGroups: TerrainToolRegistry;
  readonly inOpenArea: (p: { position: readonly number[]; }) => boolean;
  readonly preserveHeight: () => boolean;
  readonly refuseLost: () => boolean;
  readonly joinPair: (first: () => boolean, second: () => void) => void;
  readonly pushEdit: (e: Edit) => void;
  readonly getPendingTiles: () => { ground: string[]; cliffs: string[]; custom: boolean; raw: number; } | null;
  readonly setPendingTiles: (v: { ground: string[]; cliffs: string[]; custom: boolean; raw: number; } | null) => void;
  readonly commitTerrain: (st: { corners: number[]; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean; }, pasted?: boolean) => boolean;
  readonly ownReady: Promise<void>;
  readonly syncTileList: () => Promise<void>;
  readonly ensureTile: (id: string) => number | null;
  readonly tryEnsureTile: (id: string) => { slot: number | null; takeBack(): void; };
  objectsTouched: boolean;
  readonly buildingCells: Map<string, [number, number] | null>;
  readonly loadCells: (id: string) => Promise<void>;
  readonly onGrid: (id: string, x: number, y: number) => [number, number];
  readonly skinOf: (p: Placed) => Skin | undefined;
  readonly drawnZ: (p: Placed, moveType?: string | undefined, skin?: Skin | undefined) => number;
  readonly doodadCells: Map<string, PathSize | null>;
  readonly loadDoodadCells: (id: string) => Promise<void>;
  readonly isDoodadType: (id: string) => boolean;
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly doodadRules: () => DoodadRuleSource;
  readonly ruledPose: (id: string, x: number, y: number, angle: number) => { x: number; y: number; angle: number; };
  readonly settleDoodads: (entries: readonly Placed[], what: { place?: boolean; scale?: boolean; }) => boolean;
  readonly repositioned: Set<Placed>;
  readonly deleteEntries: (entries: Placed[]) => void;
  readonly allPlaced: () => { p: Placed; kind: string; id: string; }[];
  readonly turnSelection: (turn: Turn) => void;
  readonly selInfo: HTMLDivElement;
  readonly clearSelection: () => void;
  readonly selectEntries: (entries: Placed[]) => void;
  readonly selectedEntries: () => Placed[];
  readonly handle: TerrainEditorHandle;
  readonly activeGroup: string | null;
  readonly activeInst: () => TerrainToolGroupInstance | null;
  readonly showTab: (id: string | null) => void;
  readonly showPickTarget: (t: Placed | null) => void;
}

export function createClipboard(sess: TerrainSession, d: ClipboardHost) {
  const { renderer, w3, terrain, redraw, partial } = sess;
  const { onGrid, ruledPose, doodadRules, buildingCells, isDoodadType, doodadCells, loadDoodadCells, loadCells, commitTerrain, ownReady, tryEnsureTile, groundFor, preserveHeight, drawnZ, skinOf, ensureTile, inOpenArea, refuseLost, syncTileList, settleDoodads, repositioned, pushEdit, toolGroups, turnSelection, deleteEntries, allPlaced } = d;
  /** While pasting: what's being pasted. Each click places a copy, until Esc. */
  let pasting: Fragment | null = null;
  /** While a prefab is being placed (Place Prefab…): its name. */
  let pastingPrefab: string | null = null;
  /** The block of ground Ctrl+C takes. */
  let terrainArea: (CornerArea & { objects: boolean }) | null = null;
  /** Whether the side panel shows the area. */
  let areaPanel = false;
  /** Where the pointer last was over the ground. */
  let pasteAt: Vec3 | null = null;
  type Ghost = NonNullable<typeof renderer.ghost>;
  let pasteModels: ({ gpu: Ghost["gpu"]; modelScale: number; scaleRange?: readonly [number, number] } | null)[] = [];
  // What the loader must keep when it deletes the models an import change made it forget (loader.reset): all that is
  // drawn, and the models held for pasting.
  const loaderLive = () => {
    const used = renderer.inUse();
    return { gpus: [...used.gpus, ...pasteModels.flatMap((m) => (m ? [m.gpu] : []))], effects: used.effects };
  };
  sess.loader.live = loaderLive;
  /** More would slow the view down, and the shape shows long before that. */
  const MAX_GHOSTS = 300;
  /** What's copied: start locations belong to their players. */
  const copyable = () => d.selectedEntries().filter((p) => p.id !== "sloc");
  /** Custom types among the copied objects need their abilities and the like in another map: the clipboard takes
   *  them from this map's object data as it goes on. */
  const takeTypes = (f: Fragment) => {
    // The type of each, and what it carries, can do, drops or picks from.
    const ids = [...new Set(f.objects.flatMap((o) => entryIds(o.entry)))];
    // Read from the project the objects are copied in, even if another one is open when this finishes. The fragment
    // holds the promise from the start, so a paste or a turn before it is done waits for it.
    const root = w3.workspace.project()?.root;
    f.typesReady = w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.typesFor(ids, root)).then((types) => { if (types.length) f.types = types; return types; },
      (e) => { void w3.window.showWarning(`The custom objects these refer to couldn't be gathered (${(e as Error).message ?? e}). Pasting them elsewhere won't bring their abilities and the like.`); return []; });
  };
  /** The selected objects (start locations left out), in the order of the map's files, with the list each is in. */
  const selectedItems = () => {
    const entries = copyable();
    // In the order of the map's files, as the World Editor pastes them (not the order a box picked them in).
    const doodadAt = new Map(sess.dooFile?.list.map((p, i) => [p, i]) ?? []), unitAt = new Map(sess.unitsFile?.list.map((p, i) => [p, i]) ?? []);
    const fileOrder = (p: Placed) => doodadAt.get(p) ?? doodadAt.size + (unitAt.get(p) ?? 0);
    return [...entries].sort((a, b) => fileOrder(a) - fileOrder(b)).map((entry) => ({ list: doodadAt.has(entry) ? "doodads" as const : "units" as const, entry }));
  };
  type Item = ReturnType<typeof selectedItems>[number];
  /** The fragment of selected objects. The centre as the World Editor's (copyCentre): from where each would stand on
   *  its own grid, and only on the 64 grid when something of the group has a grid. */
  const objectsFragment = (items: readonly Item[]): Fragment => {
    const own = items.map(({ list, entry: p }): [number, number] => {
      if (list === "units") return onGrid(p.id, p.position[0], p.position[1]);
      const at = ruledPose(p.id, p.position[0], p.position[1], p.angle);
      return [at.x, at.y];
    });
    const rules = doodadRules();
    const free = !items.some(({ list, entry: p }) => (list === "doodads" ? rules.snap && hasPathSize(rules.size(p.id)) : unitGridCells(p.id, buildingCells.get(p.id)) !== null));
    return { ...fragmentOf(items, (x, y) => heightAt(terrain, x, y), copyCentre(own, free)), ...(free ? { free } : {}) };
  };
  /** The types among the items whose pathing size isn't read yet (the centre and `free` follow their grids). */
  const unreadSizes = (items: readonly Item[]) => [...new Set(items.filter(({ list, entry: p }) => (list === "doodads" ? isDoodadType(p.id) && !doodadCells.has(p.id) : p.id !== "sloc" && !buildingCells.has(p.id))).map(({ entry: p }) => p.id))];
  const readSizes = (ids: readonly string[]) => Promise.all(ids.map((id) => (isDoodadType(id) ? loadDoodadCells(id) : loadCells(id)).catch(() => { /* stays free */ })));
  const copySelection = () => {
    const items = selectedItems();
    if (!items.length) return false;
    const build = () => objectsFragment(items);
    const root = w3.workspace.project()?.root;
    const unread = unreadSizes(items);
    const made = clipboard = build();
    takeTypes(made);
    if (unread.length) {
      // Sizes still unread (an object data change empties them): the grid of each is its size's, so the centre and
      // `free` are worked out again once they are, and a paste waits for that.
      made.sizesReady = readSizes(unread).then(() => {
        if (clipboard !== made || sess.disposed || w3.workspace.project()?.root !== root) return;
        const again = build();
        again.typesReady = made.typesReady;
        if (made.types) again.types = made.types;
        clipboard = again;
      });
    }
    return true;
  };
  /** The area drawn on the ground, as one overlay: the Terrain tab's selection, or what's being pasted. */
  let areaShown = "";
  const drawArea = (a: CornerArea | null) => {
    const key = a ? `${a.x0},${a.y0},${a.x1},${a.y1}` : "";
    if (key === areaShown) return;
    areaShown = key;
    if (!a) { renderer.setGroundOverlay(null); redraw(); return; }
    const W = terrain.width - 1, H = terrain.height - 1, rgba = new Uint8Array(W * H * 4);
    for (let y = Math.max(0, a.y0); y < Math.min(H, a.y1); y++) for (let x = Math.max(0, a.x0); x < Math.min(W, a.x1); x++) {
      const edge = x === a.x0 || y === a.y0 || x === a.x1 - 1 || y === a.y1 - 1;
      rgba.set([255, 255, 255, edge ? 110 : 45], (y * W + x) * 4);
    }
    renderer.setGroundOverlay(rgba, W, H);
    redraw();
  };
  const setArea = (a: typeof terrainArea) => {
    terrainArea = a;
    drawArea(a);
    if (!a && areaPanel) { areaPanel = false; d.clearSelection(); }
  };
  /** Tile names by id, once read. */
  let tileNames: Promise<Map<string, string>> | null = null;
  const readTileNames = () => (tileNames ??= w3.game.readText("TerrainArt\\Terrain.slk").then((text) => new Map(parseSlk(text).filter((r) => r.tileID).map((r) => [r.tileID, r.comment || r.tileID]))).catch(() => new Map<string, string>()));
  const replaceRow = (label: string, from: [string, string][], to: [string, string][], run: (from: string, to: string) => void | Promise<void>) => {
    const pick = (options: [string, string][]) => h("select", {}, ...options.map(([value, text]) => h("option", { value }, text)));
    const fromEl = pick(from), toEl = pick(to);
    return h("div.terrain-sel-area", {},
      h("div.terrain-sel-sub.muted", {}, label),
      h("div.terrain-sel-row", {}, h("span.muted", {}, "Replace"), fromEl),
      h("div.terrain-sel-row", {}, h("span.muted", {}, "with"), toEl),
      h("div.terrain-sel-actions", {}, h("button", { onclick: () => void Promise.resolve(run(fromEl.value, toEl.value)).catch((e) => w3.window.showError(String(e))) }, "Replace")));
  };
  const showAreaPanel = async () => {
    const a = terrainArea;
    if (!a) return;
    areaPanel = true;
    const names = await readTileNames(), sets = await d.handle.tilesets().catch(() => []);
    if (terrainArea !== a) return;
    const cliffGrounds = d.handle.cliffGroundTiles();
    const inArea: Corner[] = [];
    for (let y = a.y0; y <= a.y1; y++) for (let x = a.x0; x <= a.x1; x++) inArea.push(terrain.corners[y * terrain.width + x]);
    const label = (id: string) => [id, `${names.get(id) ?? id} (${id})`] as [string, string];
    // Tiles by the list drawn: with the flag 0 the tileset's own, not the file's (as Replace Tiles: replaceTileNames).
    const own = sets.find((s) => s.id === terrain.tileset)?.tiles ?? [];
    const drawn = drawnGroundTiles(terrain, own);
    const usedTiles = [...new Set(inArea.map((c) => drawn[c.texture]))];
    // A cliff's number past the list stands for the first type, as when it's drawn.
    const cliffOf = (c: Corner) => (cliffSlot(c.cliffTexture) < cliffGrounds.length ? cliffSlot(c.cliffTexture) : 0);
    const layers = new Set(inArea.map((c) => c.layer));
    const usedCliffs = layers.size > 1 ? [...new Set(inArea.map(cliffOf))] : [];
    const commit = (st: ReturnType<typeof changeArea>, nothing = "Nothing to replace there.") => {
      if (!st.corners.length) { void w3.window.showInfo(nothing); return; }
      commitTerrain({ ...st, cliffs: true });
      void showAreaPanel();
    };
    const adjust = (by: number) => {
      const log = new CornerUndo();
      const r = adjustCliffLevels(terrain, by, log, a);
      if (typeof r === "string") { void w3.window.showWarning(r); return; }
      commit(log.step(terrain), "These cliff levels can't move further.");
    };
    const lowest = Math.min(...layers), highest = Math.max(...layers);
    const levelButton = (by: number, text: string) => h("button", { title: `Move all of this ${by > 0 ? "up" : "down"} a cliff level, with what's on it`, disabled: lowest + by < 0 || highest + by > TOP_LEVEL, onclick: () => adjust(by) }, text);
    d.selInfo.className = "terrain-selection";
    d.selInfo.replaceChildren(
      h("div.terrain-sel-title", {}, h("div.terrain-sel-name", {}, `${a.x1 - a.x0} × ${a.y1 - a.y0} tiles`)),
      h("div.muted", {}, "Ctrl+C copies it · Esc clears it"),
      replaceRow("Ground tile", usedTiles.map(label), [...new Set([...replaceTileNames(terrain, own).map((n) => n.id), ...own])].map(label), async (from, to) => {
        await ownReady;
        if (sess.glDead) return;
        // From here to the commit there is no wait: when nothing is replaced the added tile goes again.
        const added = tryEnsureTile(to), number = added.slot;
        if (number === null) { void w3.window.showWarning("This map can't take another ground tile."); return; }
        // After adding: that may have settled the list (each slot drawn as before).
        const was = replaceSlots(terrain, from, sess.groundArt.ownTiles?.get(terrain.tileset));
        const st = changeArea(terrain, a, (c) => { if (!was.includes(c.texture) || was.includes(number)) return false; c.texture = number; return true; });
        if (!st.corners.length) added.takeBack();
        commit(st);
      }),
      ...(usedCliffs.length && cliffGrounds.length ? [replaceRow("Cliff type", usedCliffs.map((n) => [String(n), label(cliffGrounds[n])[1]] as [string, string]),
        // Into the first 15 only: a corner can't name an entry past 14.
        cliffGrounds.slice(0, MAX_CLIFF_TYPES).flatMap((g, n) => (g ? [[String(n), label(g)[1]] as [string, string]] : [])), (from, to) => {
          const was = Number(from), number = Number(to);
          commit(changeArea(terrain, a, (c) => { if (cliffOf(c) !== was || was === number) return false; c.cliffTexture = number; return true; }));
        })] : []),
      h("div.terrain-sel-area", {},
        h("div.terrain-sel-sub.muted", {}, highest === lowest ? `Cliff level ${lowest}` : `Cliff levels ${lowest}–${highest}`),
        h("div.terrain-sel-actions.wrap", {},
          levelButton(-1, "Level −1"), levelButton(1, "Level +1"),
          h("button", { title: "Flatten hills and dips, keeping the cliff levels", onclick: () => commit(changeArea(terrain, a, (c) => { if (groundHeight(c) === 0) return false; setGroundHeight(c, 0); return true; }), "This ground is flat already.") }, "Reset height field"))),
    );
  };
  /** A block of ground, with what stands on it if so chosen. */
  const areaFragment = (a: NonNullable<typeof terrainArea>): Fragment => {
    const worldX = (x: number) => terrain.offsetX + x * 128, worldY = (y: number) => terrain.offsetY + y * 128;
    const centre = centreOf([[worldX(a.x0), worldY(a.y0)], [worldX(a.x1), worldY(a.y1)]]);
    const inside = { left: worldX(a.x0), right: worldX(a.x1), bottom: worldY(a.y0), top: worldY(a.y1) };
    const items = !a.objects ? [] : ([["doodads", sess.dooFile], ["units", sess.unitsFile]] as const).flatMap(([list, f]) => (f?.list ?? [])
      .filter((p) => p.id !== "sloc" && inArea(p.position[0], p.position[1], inside)).map((entry) => ({ list, entry })));
    return { ...fragmentOf(items, (x, y) => heightAt(terrain, x, y), centre), ground: groundOf(terrain, a, centre, sess.groundArt.ownTiles?.get(terrain.tileset)) };
  };
  const copyArea = (a: NonNullable<typeof terrainArea>) => {
    clipboard = areaFragment(a);
    takeTypes(clipboard);
  };
  /** What Save Selection as Prefab saves: the area of ground drawn (with what stands on it if so chosen), else the
   *  selected objects once their pathing sizes are read (their grids decide the centre); null with nothing selected. */
  const selectionToSave = async (): Promise<Fragment | null> => {
    if (terrainArea) return areaFragment(terrainArea);
    const first = selectedItems();
    if (!first.length) return null;
    await readSizes(unreadSizes(first));
    // The selection as it is after the wait (an object may have been deleted or the selection changed meanwhile).
    const items = sess.disposed || terrainArea ? [] : selectedItems();
    return items.length ? objectsFragment(items) : null;
  };
  /** Where the fragment's centre lands for a pointer on the ground: objects alone on the World Editor's 64 grid
   *  (at the pointer when none of them has a grid), ground on whole tiles. */
  const pasteCentre = (f: Fragment, g: Vec3): [number, number] => {
    if (!f.ground) return pasteCentreAt(g[0], g[1], f.free === true);
    const [x, y] = groundOrigin(terrain, f.ground, g[0], g[1]);
    return [terrain.offsetX + x * 128 - f.ground.at[0], terrain.offsetY + y * 128 - f.ground.at[1]];
  };
  /** Where an object of the fragment lands, null if that's off the map. */
  const pasteSpot = (o: FragmentObject, g: Vec3): [number, number, number] | null => {
    const [cx, cy] = pasteCentre(pasting as Fragment, g);
    // A doodad on its grid (doodadedit.ts), as placed; placeObjects turns it as the grid has it.
    const at = ruledPose(String(o.entry.id), cx + o.at[0], cy + o.at[1], o.angle);
    const [x, y] = o.list === "units" ? onGrid(String(o.entry.id), cx + o.at[0], cy + o.at[1]) : [at.x, at.y];
    if (!inArea(x, y, wholeMap(d.handle))) return null;
    const ground = heightAt(terrain, x, y);
    if (o.list === "doodads") {
      // A floating doodad's ground is the water where there is water (objheights.ts doodadGround).
      const own = groundFor(String(o.entry.id), x, y);
      return [x, y, pastedHeight(own, o.z ?? ground + o.at[2], preserveHeight())];
    }
    // A unit stands on the ground (the World Editor writes its height from the ground on save).
    const fixed = ((Number(o.entry.flags) || 0) & FIXED_HEIGHT) !== 0;
    return [x, y, fixed && preserveHeight() ? ground + o.at[2] : ground];
  };
  const showPaste = (g: Vec3) => {
    pasteAt = g;
    const f = pasting;
    if (!f) return;
    if (f.ground) {
      const [x, y] = groundOrigin(terrain, f.ground, g[0], g[1]);
      drawArea({ x0: x, y0: y, x1: x + f.ground.width - 1, y1: y + f.ground.height - 1 });
    }
    renderer.ghosts = pasteModels.flatMap((m, i) => {
      const o = f.objects[i], position = pasteSpot(o, g);
      if (!m || !position) return [];
      const entry = { ...(o.entry as unknown as Placed), position, angle: ruledPose(String(o.entry.id), position[0], position[1], o.angle).angle };
      const team = entry.player !== undefined && entry.player < TEAM_COLORS.length ? entry.player : NEUTRAL;
      return [{ gpu: m.gpu, world: placement(entry, m.modelScale, drawnZ(entry), m.scaleRange), team, ok: true }];
    });
    redraw();
  };
  /** The types of what's being pasted, in this map: asked at every click. The service answers at once while
   *  what it did before is still there (an undo may have taken it away, then it asks again); only a question
   *  still open is shared, so a double click doesn't ask twice. */
  let bringing: { types: Fragment["typesReady"]; renames: Promise<Map<string, string> | null> } | null = null;
  const bringTypes = (f: Fragment): Promise<Map<string, string> | null> => {
    if (!f.typesReady) return Promise.resolve(new Map<string, string>());
    if (bringing?.types !== f.typesReady) {
      const label = `${f.objects.length} copied object${f.objects.length === 1 ? "" : "s"}`;
      const renames = f.typesReady.then((types) => (types.length ? w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.bringTypes(types, label)) : new Map<string, string>()));
      const mine = { types: f.typesReady, renames };
      bringing = mine;
      const done = () => { if (bringing === mine) bringing = null; };
      void renames.then(done, done);
    }
    return bringing.renames;
  };
  /** Waits for the pathing sizes of the types (objects.ready: a size that can't be read stays unknown). */
  const objectsReady = (of: readonly { list: string; id: string }[]) => Promise.all([...new Set(of.map((o) => `${o.list}:${o.id}`))].map((k) => {
    const [list, id] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
    return (list === "units" ? loadCells(id) : isDoodadType(id) ? loadDoodadCells(id) : Promise.resolve()).catch(() => { /* stays as it is */ });
  }));
  /** Pastes the clipboard, or with `prefab` a prefab read from the project (Place Prefab…): the same placing, keys and
   *  clicks, but a prefab's ground is refused rather than given a stand-in tile or cliff type (placeGround). */
  const startPaste = (prefab?: { fragment: Fragment; name: string }): boolean => {
    if (!prefab) {
      if (!clipboard) return false;
      // Its centre is still being worked out from the objects' pathing sizes (copySelection): the paste begins after.
      const waiting = clipboard.sizesReady;
      if (waiting) { void waiting.then(() => { if (!sess.disposed && clipboard && !clipboard.sizesReady) startPaste(); }); return true; }
    }
    setArea(null);
    d.showTab(null);
    d.clearSelection();
    const f = pasting = prefab?.fragment ?? clipboard!;
    pastingPrefab = prefab?.name ?? null;
    pasteModels = [];
    const what = [...(f.ground ? [`${f.ground.width - 1} × ${f.ground.height - 1} tiles`] : []), ...(f.objects.length || !f.ground ? [`${f.objects.length} object${f.objects.length === 1 ? "" : "s"}`] : [])];
    d.selInfo.textContent = `${prefab ? `Placing the prefab ${prefab.name}:` : "Pasting"} ${what.join(" and ")}. Click to place, as often as you like · H and V mirror · Shift+R turns · Esc ends.`;
    // The clipboard may come from another map, with buildings this one hasn't met.
    for (const id of new Set(f.objects.filter((o) => o.list === "units").map((o) => String(o.entry.id)))) void loadCells(id).catch(() => { /* stays free */ });
    for (const id of new Set(f.objects.filter((o) => o.list === "doodads").map((o) => String(o.entry.id)))) void loadDoodadCells(id).catch(() => { /* stays where it is put */ });
    loadPasteModels(f);
    return true;
  };
  /** The models of what's being pasted (the first MAX_GHOSTS), shown where the pointer is once loaded. Dropped
   *  when another paste began meanwhile, or the loader was replaced (a lost context came back: afterRestore). */
  const loadPasteModels = (f: Fragment) => {
    const by = sess.loader;
    void Promise.all(f.objects.slice(0, MAX_GHOSTS).map(async (o) => {
      const skin = skinOf(o.entry as unknown as Placed);
      if (!skin) return null;
      const gpu = await by.modelFor(skin, Number(o.entry.variation) || 0).catch(() => null);
      return gpu ? { gpu, modelScale: skin.modelScale, scaleRange: scaleRange(skin) } : null;
    })).then((models) => {
      if (pasting !== f || by !== sess.loader) return;
      pasteModels = models;
      if (pasteAt) showPaste(pasteAt);
    });
  };
  /** A lost context came back (afterRestore): the paste's models again, through the new loader. */
  const reloadPasteModels = () => { if (pasting) { pasteModels = []; loadPasteModels(pasting); } };
  const endPaste = () => {
    pasting = null;
    pastingPrefab = null;
    pasteModels = [];
    renderer.ghosts = [];
    drawArea(null);
    d.clearSelection();
  };
  /** This map's number for each of the ground's tiles, adding those it lacks. -1 where it's full. */
  const tileNumbers = (ids: readonly string[], used: ReadonlySet<number>) => ids.map((id, i) => (used.has(i) ? ensureTile(id) ?? -1 : 0));
  /** Stamps the ground of a paste, adding the tiles it needs. At once, with no wait in between: placePaste
   *  takes the tile lists before and puts them back if the edit is refused. */
  const placeGround = (f: Fragment, g: Vec3): ReturnType<typeof stampGround> | { refused: string } | null => {
    const ground = f.ground;
    if (!ground) return null;
    const tiles = tileNumbers(ground.tiles, new Set(ground.corners.map((c) => c.texture)));
    const fullIds = ground.tiles.filter((_, i) => tiles[i] < 0), full = fullIds.length;
    const { numbers: cliffs, lost } = cliffNumbers(ground, terrain.cliffTiles, MAX_CLIFF_TYPES);
    // A prefab isn't painted with a stand-in: refused, naming what this map can't take. A cliff type only counts where
    // the prefab has cliffs (more than one level); on flat ground it shows nowhere, and the map's first stands in.
    if (pastingPrefab !== null) {
      const cliffed = new Set(ground.corners.map((c) => c.layer)).size > 1;
      const lostIds = new Set<string>();
      for (const [n, id] of ground.cliffs.entries()) {
        const at = terrain.cliffTiles.indexOf(id);
        if (cliffed && (at < 0 || at >= MAX_CLIFF_TYPES) && ground.corners.some((c) => c.cliffTexture === n)) lostIds.add(id);
      }
      if (full || lostIds.size) {
        return { refused: `Not placed: ${[
          ...(full ? [`this map can't take the ground tile${full === 1 ? "" : "s"} ${fullIds.join(", ")} (its list is full)`] : []),
          ...(lostIds.size ? [`it lacks the cliff type${lostIds.size === 1 ? "" : "s"} ${[...lostIds].join(", ")}`] : []),
        ].join(", and ")}. Make room in Terrain Settings, or add the cliff types, and place it again.` };
      }
    } else {
      if (full) void w3.window.showWarning(`This map can't take ${full} more ground tile${full === 1 ? "" : "s"}; its first tile stands in.`);
      if (lost) void w3.window.showWarning(`${lost} pasted corner${lost === 1 ? "" : "s"} use${lost === 1 ? "s" : ""} a cliff type this map lacks (or can't number past ${MAX_CLIFF_TYPES - 1}); the map's first cliff type stands in.`);
    }
    return stampGround(terrain, ground, groundOrigin(terrain, ground, g[0], g[1]), tiles.map((n) => Math.max(0, n)), cliffs);
  };
  /** A partial load (Open Subterrains…): why a paste at `g` can't go there (its ground or an object outside the
   *  open subterrains), else null. Nothing of it is placed then, rather than the ground clamped to the open part
   *  and the objects refused at the save. */
  const pasteNotOpen = (f: Fragment, g: Vec3): string | null => {
    if (!partial) return null;
    if (f.ground) {
      const [x0, y0] = groundOrigin(terrain, f.ground, g[0], g[1]);
      if (!cornersOpen(partial, x0, y0, x0 + f.ground.width - 1, y0 + f.ground.height - 1)) {
        return notOpenText("Not pasted: its ground reaches outside the open subterrains, at", terrain.offsetX + Math.max(0, x0) * 128, terrain.offsetY + Math.max(0, y0) * 128);
      }
    }
    for (const o of f.objects) {
      const s = pasteSpot(o, g);
      if (s && !inOpenArea({ position: s })) return notOpenText(`Not pasted: ${String(o.entry.id)} would stand at`, s[0], s[1]);
    }
    return null;
  };
  const placePaste = async (g: Vec3) => {
    const f = pasting;
    if (!f) return;
    const outside = pasteNotOpen(f, g);
    if (outside) { void w3.window.showWarning(outside); return; }
    // What the pasted objects are made of, before anything is placed: the user may refuse.
    const root = w3.workspace.project()?.root;
    const renames = await bringTypes(f).catch((e) => { void w3.window.showError(String(e)); return null; });
    // The pathing sizes of what's pasted: the grid it lands on, and a destructable's fixed rotation, hold only once read.
    await objectsReady(f.objects.map((o) => ({ list: o.list, id: String(o.entry.id) })));
    // Another project, or the paste ended, while the question was open: nothing is placed.
    if (!renames || pasting !== f || w3.workspace.project()?.root !== root || refuseLost()) return;
    // The spots once the sizes are read (an object's grid can move it over the edge).
    const outsideNow = pasteNotOpen(f, g);
    if (outsideNow) { void w3.window.showWarning(outsideNow); return; }
    // Tiles the ground needs are added to the map's lists as it is stamped; if the ground is refused they go again.
    // From here to the end there is no wait: the lists are taken right before the tiles are added, so putting them
    // back can't drop a tile another edit added in between.
    const tiles = tileSnapshot(terrain), hadPending = d.getPendingTiles();
    const putTilesBack = () => {
      const added = terrain.groundTiles.length !== tiles.ground.length;
      restoreTiles(terrain, tiles);
      d.setPendingTiles(hadPending);
      // The side list's rows and counts for the tiles that went again.
      if (added) void syncTileList();
    };
    const stamped = placeGround(f, g);
    // A prefab whose ground this map can't take: nothing of it, no undo step.
    if (stamped && "refused" in stamped) { putTilesBack(); void w3.window.showWarning(stamped.refused); return; }
    // Ground and objects are one undo step, and objects stand on the new ground. Each click is its
    // own step: without joinPair this click would join the one before.
    d.joinPair(() => {
      const applied = stamped?.corners.length ? commitTerrain({ ...stamped, cliffs: true }, true) : true;
      if (applied) return true;
      // Neither the ground nor the objects that stand on it.
      putTilesBack();
      return false;
    }, () => placeObjects(f, g, renames));
  };
  const placeObjects = (f: Fragment, g: Vec3, renames: ReadonlyMap<string, string> = new Map()) => {
    const added: { entry: Placed; f: PlacedFile }[] = [];
    const skips: PasteSkips = { noFile: 0, offMap: 0, pastPlayable: 0 };
    for (const o of f.objects) {
      const file = o.list === "doodads" ? sess.dooFile : sess.unitsFile, spot = pasteSpot(o, g);
      if (!file) { skips.noFile++; continue; }
      if (!spot) { skips.offMap++; continue; }
      // Units and items can't stand past the playable map, trees and doodads can.
      if (o.list !== "doodads" && sess.light.playableEdge && !inArea(spot[0], spot[1], sess.light.playableEdge)) { skips.pastPlayable++; continue; }
      // A type given another id here: its skin, and the items and abilities the object has, follow.
      const made = pastedEntry(file, renames.size ? { ...o, entry: renamedEntry(o.entry, renames) } : o, spot);
      const madeFlags = (made as Placed & { flags?: number }).flags;
      if (typeof madeFlags === "number") {
        (made as Placed & { flags: number }).flags = o.list === "doodads" ? pastedFlags(madeFlags, preserveHeight())
          : preserveHeight() ? madeFlags : madeFlags & ~FIXED_HEIGHT;
      }
      // Turned as its grid has it, and within this map's scale range for its type (doodadedit.ts).
      if (o.list === "doodads") settleDoodads([made], { place: true, scale: true });
      file.list.push(made);
      repositioned.add(made);
      added.push({ entry: made, f: file });
    }
    const skipped = pasteSkipText(f.objects.length, skips);
    if (skipped) void w3.window.showWarning(skipped);
    if (!added.length) return;
    // Only the pasted ones are loaded or taken out (viewobjects.ts patch), not every object again.
    const doodads = added.filter((a) => a.f === sess.dooFile).map((a) => a.entry), units = added.filter((a) => a.f !== sess.dooFile).map((a) => a.entry);
    const drawn = (how: "add" | "remove") => { d.objectsTouched = true; void sess.objects.patch({ doodads: { [how]: doodads }, units: { [how]: units } }); };
    const remove = () => { for (const a of added) a.f.list.splice(a.f.list.indexOf(a.entry), 1); drawn("remove"); };
    const put = () => { for (const a of added) a.f.list.push(a.entry); drawn("add"); };
    // Drawn before the step: a read-only terrain's pushEdit undoes it at once, which takes them out again.
    drawn("add");
    pushEdit({ undo: remove, redo: put, terrain: false, objects: true, listOps: true });
  };
  /** The key commands that come before a tab's own keys (`ids`: what the key is bound to, the winner first):
   *  turning what's being pasted or what's selected, and the clipboard (Ctrl+C, X, V and A by default). True when
   *  one did something. */
  const earlyKeys = (ids: readonly string[], repeat: boolean) => {
    // Escape (Cancel) ends picking a point for a tool, then the paste, then the area drawn.
    if (ids.includes(CANCEL_COMMAND)) {
      if (toolGroups.picking) { d.showPickTarget(null); toolGroups.picking.finish(undefined); return true; }
      if (pasting) { endPaste(); return true; }
      if (terrainArea) { setArea(null); return true; }
    }
    const turn = turnOf(ids);
    if (turn && pasting) {
      if (!repeat) { pasting = turnFragment(pasting, turn); if (pasteAt) showPaste(pasteAt); }
      return true;
    }
    if (turn && sess.editable && !d.activeGroup && d.selectedEntries().length) { if (!repeat) turnSelection(turn); return true; }
    if (ids.includes(CLIPBOARD_COMMANDS.copy)) {
      if (terrainArea) { copyArea(terrainArea); return true; }
      if (copySelection()) return true;
    }
    if (ids.includes(CLIPBOARD_COMMANDS.cut) && !terrainArea && sess.editable && copySelection()) { deleteEntries(copyable()); return true; }
    if (ids.includes(CLIPBOARD_COMMANDS.paste) && sess.editable && startPaste()) return true;
    if (ids.includes(CLIPBOARD_COMMANDS.selectAll) && !d.activeGroup) { d.selectEntries(allPlaced().map((o) => o.p)); return true; }
    return false;
  };
  /** The key commands the open tab takes (`ids` as earlyKeys'): Cancel and Delete when it has something of its own
   *  (placing an object, a region or camera selected), and the list items of the Regions and Cameras tabs. With no
   *  tab taking a list key it does what else it is bound to (Ctrl+Page Up raises the selection). */
  const tabKeys = (ids: readonly string[]) => {
    const g = d.activeInst();
    if (!g) return false;
    if (ids.includes(CANCEL_COMMAND) && g.cancel?.()) return true;
    if (ids.includes(DELETE_COMMAND) && g.deleteSelection?.()) return true;
    const list = listCommandOf(ids);
    if (list && g.listCommand) {
      const why = g.listCommand(list);
      if (why) void w3.window.showInfo(why);
      return true;
    }
    // A brush size or shape, the current player: the tab that has it takes the key, else it is the key of whatever else it is bound to.
    const palette = paletteCommandOf(ids);
    if (palette && g.paletteCommand?.(palette)) return true;
    return false;
  };
  return {
    showAreaPanel, loaderLive, reloadPasteModels, setArea, readTileNames, earlyKeys, tabKeys, placePaste, showPaste,
    selectionToSave,
    /** Place Prefab…: the prefab follows the pointer as a paste does. Why it can't, or null. */
    placePrefab: (fragment: Fragment, name: string): string | null => {
      if (!sess.editable) return "This terrain editor is read-only.";
      startPaste({ fragment, name });
      return null;
    },
    pasting: () => pasting, terrainArea: () => terrainArea, areaPanel: () => areaPanel,
    setAreaObjects: (withObjects: boolean) => { if (terrainArea) terrainArea = { ...terrainArea, objects: withObjects }; },
  };
}
