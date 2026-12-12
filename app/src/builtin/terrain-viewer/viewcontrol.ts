// The terrain view's View items: what is shown (the toolbar's boxes, the View commands and their keys, game view), the
// camera commands that frame something (View Selection, View Entire Map, zoom), and the layers drawn over the ground
// (pathing, regions, cameras, camera bounds, subterrains, light, drop and acquire range rings), made again after edits
// once they stop. Taken out of the terrain editor (index.ts): the selection, the tabs and the panels it reads come
// through the host.

import { initialViewState, type Box, viewOfBox, viewOfMap, viewOrder, cycleIndex, composeLayers, splitEdge, regionColors, groundPathingColors, navalColors, layerCameras, layerRegions, type RegionBox, GRID_STEP, type GridSize, toggleGrid, nextGrid } from "./viewcmds";
import { type ViewSet, shownView, anyGroundLayer, groundLayersDrawn, type RangeRing, lightRings, lightDisc, dropRings, campTintShown, acquireRings, CAMERA_BOUNDS_RGB, lineAlong, SUBTERRAIN_RGB, subterrainOutline, TAB_DRAWN, type ToggleLayer, pathingSwitch, scaleSwitch, nextTerrainLook, type TerrainLook, TERRAIN_LOOKS } from "./viewmodes";
import { heightAt } from "../../lib/terrain/w3e";
import { flyStep } from "./freelook";
import { zoomStep } from "./wheelzoom";
import { type Placed, unitsEntryKind } from "./objectskins";
import { cameraGroundAt, markerGroundAt } from "../../lib/terrain/cameraground";
import { h } from "../../workbench/dom";
import { runLayerJobs } from "./layerjobs";
import { heightColors } from "./aitools";
import { cameraMarkerMesh } from "../../lib/terrain/cameramodel";
import { cameraMarkers, lookCamera, type CameraObject, type ViewClipping } from "../../lib/terrain/cameras";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { NEUTRAL_HOSTILE } from "./dropsview";
import { CAMP_RANGE, type TypeFacts } from "./unitprops";
import { type ViewCommands } from "./toolhost";
import { KEY_COMMANDS } from "./selectionkeys";
import { type PlacedFile } from "./placement";
import { matchPlaced, type PlacedLike } from "../../lib/terrain/pickmatch";
import { toolbarBoxes } from "./toolbar";
import { setSwitch } from "./switches";
import { type CornerArea } from "../../lib/terrain/fragment";
import { TRIGGERS_SERVICE, type TerrainToolGroupInstance, type TerrainEditorHandle, type TriggersService } from "../../extensions/services";
import { ANALYSIS_LAYERS, createAnalysis } from "./analysislayer";
import { createMapDiff } from "./mapdifflayer";
import { commitOf, readBase } from "./mapdiffsource";
import { createReplayLayer } from "./replaylayer";
import { createCinematicStrip } from "./cinematiclayer";
import { readCinematicSource } from "./cinematicsource";
import { stateOfView, viewOfState } from "./cinematicview";
import { type WalkSource } from "./meleefacts";
import { type ViewShadows } from "./viewshadows";
import { type MinimapPanel } from "./minimappanel";
import type { TerrainModels } from "./terrainmodels";
import type { TerrainSession } from "./session";

/** What createViewControl needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface ViewControlHost {
  readonly artMode: () => string;
  readonly keysToMap: () => void;
  readonly labelLayer: HTMLDivElement;
  readonly labels: () => readonly { x: number; y: number; el: HTMLElement; }[];
  readonly closedLabels: { x: number; y: number; el: HTMLSpanElement; }[];
  readonly lightOn: () => boolean;
  readonly applyLight: () => void;
  readonly skySelect: HTMLSelectElement;
  readonly gameViewOn: () => boolean;
  readonly gameBadge: HTMLDivElement;
  readonly minimapPanelSoon: (_ms?: number) => void;
  readonly groupInsts: Map<string, TerrainToolGroupInstance>;
  readonly refuseLost: () => boolean;
  readonly markerBoxes: Map<"doodads" | "units", HTMLInputElement>;
  readonly replanFoliage: TerrainModels["replanFoliage"];
  readonly foliageState: TerrainModels["foliageState"];
  readonly viewShadows: ViewShadows;
  readonly shadowsOf: { units: boolean; doodads: boolean; };
  readonly showShadowObjects: () => void;
  readonly cycleRandomGroups: (step: 1 | -1) => Promise<string>;
  readonly fileOf: (entry: Placed) => PlacedFile | null;
  readonly deleteEntries: (entries: Placed[]) => void;
  readonly factsOf: (entries: Placed[]) => Promise<{ entry: Placed; facts: TypeFacts; }[]>;
  readonly terrainArea: () => (CornerArea & { objects: boolean; }) | null;
  readonly earlyKeys: (ids: readonly string[], repeat: boolean) => boolean;
  readonly tabKeys: (ids: readonly string[]) => boolean;
  readonly clearSelection: () => void;
  readonly selectedEntries: () => Placed[];
  readonly viewClipping: ViewClipping;
  readonly clipChanged: () => void;
  readonly handle: TerrainEditorHandle;
  readonly activeGroup: string | null;
  readonly tabShapes: () => readonly number[] | null;
  readonly activeInst: () => TerrainToolGroupInstance | null;
  readonly showTab: (id: string | null) => void;
  readonly isFreeView: () => boolean;
  readonly minimapPanel: MinimapPanel;
  readonly lateKeys: (ids: readonly string[], repeat: boolean) => boolean;
  readonly ready: () => Promise<void>;
}

export function createViewControl(sess: TerrainSession, d: ViewControlHost) {
  const { w3, terrain, renderer, redraw, canvas, openState } = sess;
  const { lightOn, gameViewOn, markerBoxes, viewClipping, clipChanged, selectedEntries, fileOf, groupInsts, showTab, handle, artMode, factsOf, labelLayer, closedLabels, replanFoliage, shadowsOf, showShadowObjects, gameBadge, applyLight, clearSelection, cycleRandomGroups, earlyKeys, tabKeys, activeInst, refuseLost, deleteEntries, skySelect, viewShadows, foliageState, keysToMap } = d;
  /** The View items as chosen (the toolbar, the side panel's Doodads and Units, the commands and keys). Lighting,
   *  fog and weather are settings. Game view sets the choice aside without changing it: `shown` is what's drawn. */
  const viewState = initialViewState(w3.settings.get("terrain.grid.default", "large"));
  const viewSet = (): ViewSet => ({ ...viewState, lighting: lightOn(),
    fog: w3.settings.get<boolean>("terrain.fog", false) === true, weather: w3.settings.get<boolean>("terrain.weather", true) !== false });
  let shown = shownView(viewSet(), gameViewOn());
  /** Redraws the toolbar's boxes after a command changed what they show. */
  const viewSyncs: (() => void)[] = [];
  const syncViewControls = () => viewSyncs.forEach((f) => f());
  const FORCED_NOTE = "Forced by game view (V)";
  const GAME_VIEW_NOTE = "Game view is on (V): the view shows the map as the game does. Turn it off to change what the view shows.";
  /** The tooltip of a greyed item (game view forces it, or the open tab does): `reason` is its text, null when it can be
   *  used; the item's own tooltip comes back then (kept in data-was while the note shows). */
  const greyTip = (el: HTMLElement, reason: () => string | null) => viewSyncs.push(() => {
    const why = reason();
    if (why !== null) { if (el.title !== why) { el.dataset.was = el.title; el.title = why; } }
    else if (el.dataset.was !== undefined) { el.title = el.dataset.was; delete el.dataset.was; }
  });
  viewSyncs.push(() => markerBoxes.forEach((box, name) => { box.checked = gameViewOn() ? shown[name] : viewState[name]; box.disabled = gameViewOn(); }));
  const maxDistance = () => terrain.width * 300;
  const groundUnder = (x: number, y: number) => heightAt(terrain, x, y);
  /** One step of the World Editor's zoom (a wheel notch, Ctrl+Up or Ctrl+Down): about its camera target, the point
   *  at wheelzoom.ts zoomPivotRow, wherever the pointer is. */
  const zoomView = (out: boolean) => {
    if (d.isFreeView()) { renderer.target = flyStep(renderer, !out, groundUnder); redraw(); return; }
    const next = zoomStep({ width: canvas.clientWidth, height: canvas.clientHeight, target: renderer.target, distance: renderer.distance, ray: (x, y) => renderer.ray(x, y) }, out, 200, maxDistance());
    renderer.target = next.target;
    renderer.distance = next.distance;
    redraw();
  };
  const cornerHeights = (x0: number, y0: number, x1: number, y1: number) => {
    const zs: number[] = [];
    for (let y = Math.max(0, y0); y <= Math.min(terrain.height - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(terrain.width - 1, x1); x++) zs.push(terrain.corners[y * terrain.width + x].height);
    return zs.length ? [Math.min(...zs), Math.max(...zs)] : [0, 0];
  };
  const frameBox = (box: Box, opts: { margin?: number; minDistance?: number }) => {
    const v = viewOfBox(box, renderer, canvas.clientWidth / Math.max(1, canvas.clientHeight), { ...opts, maxDistance: maxDistance() });
    renderer.target = v.target;
    renderer.distance = v.distance;
    redraw();
  };
  const viewEntireMap = () => {
    const edge = sess.light.playableEdge;
    const p = edge && edge.right > edge.left && edge.top > edge.bottom ? edge : null;
    // Framed over the ground in the playable part's middle, as the World Editor frames map 03 (its lake lower
    // down doesn't bring the camera closer).
    const mx = p ? Math.round(((p.left + p.right) / 2 - terrain.offsetX) / 128) : (terrain.width - 1) >> 1;
    const my = p ? Math.round(((p.bottom + p.top) / 2 - terrain.offsetY) / 128) : (terrain.height - 1) >> 1;
    const [z] = cornerHeights(mx, my, mx, my);
    const v = viewOfMap({ minX: terrain.offsetX, maxX: terrain.offsetX + (terrain.width - 1) * 128, minY: terrain.offsetY, maxY: terrain.offsetY + (terrain.height - 1) * 128, minZ: z, maxZ: z },
      p ? { minX: p.left, maxX: p.right, minY: p.bottom, maxY: p.top, minZ: z, maxZ: z } : null,
      renderer.fov, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    Object.assign(renderer, { target: v.target, yaw: v.yaw, pitch: v.pitch, distance: Math.max(200, Math.min(maxDistance(), v.distance)) });
    // The editor's far clipping becomes twice the distance (HillsbradCreek: 20480 down, far 40960; we-drive
    // 2026-11-23), so the whole map shows from above however large it is.
    viewClipping.lookThrough({ farZ: 2 * renderer.distance });
    clipChanged();
  };
  /** The selected object View Selection looked at last: the next press goes on from it (cycleIndex). */
  let viewedEntry: Placed | null = null;
  /** The camera moves to what's selected: one of the selected objects, as the World Editor's Cycle Main View
   *  (`step` 1 Next, -1 Previous), panning over the ground under it and keeping its distance and angles (we-drive
   *  2026-11-12: the view came back to the very picture it had there); else it frames the area drawn on the ground. */
  const viewSelection = (step: 1 | -1 = 1): string | null => {
    const selection = selectedEntries();
    const entries = viewOrder(selection.map((p) => p.position), selection.map((p) => fileOf(p)?.list.indexOf(p) ?? -1)).map((k) => selection[k]);
    const i = cycleIndex(entries.length, viewedEntry ? entries.indexOf(viewedEntry) : -1, step);
    const [x, y] = entries[i]?.position ?? [];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      viewedEntry = entries[i];
      renderer.target = [x, y, cameraGroundAt(terrain, x, y)];
      redraw();
      return null;
    }
    const area = d.terrainArea();
    if (area) {
      const [lo, hi] = cornerHeights(area.x0, area.y0, area.x1, area.y1);
      frameBox({ minX: terrain.offsetX + area.x0 * 128, maxX: terrain.offsetX + area.x1 * 128, minY: terrain.offsetY + area.y0 * 128, maxY: terrain.offsetY + area.y1 * 128, minZ: lo, maxZ: hi }, { margin: 1.15, minDistance: 500 });
      return null;
    }
    return "Nothing is selected: click an object, or select an area, first.";
  };
  /** The object's kind by the file it's placed in: units and items, or doodads and destructables. Models don't come into it. */
  const kindOfPlaced = (p: Placed) => {
    const skin = (id: string) => sess.objects.ctx?.skins.get(id) ?? sess.objects.ctx?.skins.get(sess.objects.ctx.bases.get(id) ?? "");
    if (sess.unitsFile?.list.includes(p)) return unitsEntryKind(p, skin(p.id)?.kind);
    if (sess.dooFile?.list.includes(p)) return skin(p.id)?.kind === "w3b" ? "w3b" : "w3d";
    return undefined;
  };
  /** The selected object's type becomes what the Objects tab places, and that tab opens. */
  const selectInPalette = async (): Promise<string | null> => {
    const first = selectedEntries()[0];
    if (!first) return "Nothing is selected: click an object first.";
    if (!sess.editable) return "This terrain is read-only: it has no tool palette.";
    const kind = kindOfPlaced(first);
    const palette = groupInsts.get("objects");
    if (!kind || !palette?.select) return "The Objects palette isn't available.";
    const ok = await palette.select({ kind, id: first.id, player: (first as { player?: number }).player });
    if (!ok) return "The Objects palette can't take this object.";
    showTab("objects");
    return null;
  };
  /** The first selected object's row in the Object Manager (the World Editor's F1 opens its Object Manager on it). */
  const viewInObjectManager = async (): Promise<string | null> => {
    const first = selectedEntries()[0];
    if (!first) return "Nothing is selected: click an object first.";
    const editorId = (first as { editorId?: unknown }).editorId;
    const ref = { id: first.id, editorId: typeof editorId === "number" ? editorId : undefined, x: first.position[0], y: first.position[1] };
    const shown = await w3.commands.execute<boolean>("w3.objectManager.reveal", ref);
    return shown ? null : "The Object Manager doesn't list this object.";
  };
  /** The Analysis layers' legend, marks and pictures (analysislayer.ts); view state only. */
  const analysis = createAnalysis({
    w3, terrain,
    doodads: () => sess.dooFile?.list ?? [],
    walk: (): WalkSource => ({ terrain: handle.terrain, pathing: () => handle.pathing(), blockers: (o) => handle.objects.blockers(o), list: () => handle.objects.list() as unknown as Placed[], baseOf: (id) => handle.objects.baseOf(id) }),
    pathing: () => handle.pathing(),
  });
  /** The map comparison (mapdifflayer.ts): the legend, the tinted tiles and the marks of added, removed and moved objects. */
  const mapDiff = createMapDiff({ terrain, doodads: () => sess.dooFile?.list ?? [], units: () => sess.unitsFile?.list ?? [] });
  /** The Replay layer (replaylayer.ts): a replay's orders; its scrubber and heat map box draw the layers again. */
  const replay = createReplayLayer({
    refresh: () => { if (groundLayersOn().replayOrders) void refreshLayers(); },
    showPoint: (x, y) => { void w3.commands.execute("w3.terrain.showPoint", x, y).catch((e) => void w3.window.showInfo(`Couldn't show ${x}, ${y}: ${String(e)}`)); },
    openTrigger: (name) => { void w3.commands.execute("w3.triggers.revealScriptName", name).catch((e) => void w3.window.showInfo(`Couldn't open the trigger ${name}: ${String(e)}`)); },
    countMaps: (folder, names, remember) => { void w3.commands.execute("w3.terrain.replayOpenFolder", { folder, countMaps: names, ...(remember ? { remember } : {}) }).catch((e) => void w3.window.showInfo(`Couldn't read ${folder} again: ${String(e)}`)); },
  });
  let analysisLabels: { x: number; y: number; el: HTMLElement }[] = [];
  /** The marks of the Analysis layer (mines, camps) and of the comparison are made again, in the label layer with the others. */
  const setAnalysisLabels = () => {
    analysisLabels = [...analysis.labels(), ...mapDiff.labels()];
    labelLayer.replaceChildren(...[...d.labels(), ...closedLabels, ...subterrainLabels, ...analysisLabels].map((l) => l.el));
  };
  // The layers share one picture over the ground; it is made again after edits and saves, once they stop.
  let layerSeq = 0, layerTimer: ReturnType<typeof setTimeout> | undefined;
  /** Shown while a layer is being worked out (the pathing of a big map takes seconds). */
  const layerBusy = h("span.muted", { hidden: true }, "Working…");
  /** The last refresh of the layers, for settleView (a newer one makes the older one's result moot). */
  let layersRunning: Promise<void> = Promise.resolve();
  const refreshLayers = () => (layersRunning = refreshLayersNow());
  const refreshLayersNow = async () => {
    const seq = ++layerSeq;
    const latest = () => seq === layerSeq;
    // A layer that throws at once (not by rejecting) still ends with the label hidden and its error shown.
    const failed = await runLayerJobs(() => {
      const on = groundLayersOn();
      // The cameras aren't on the ground: one marker each, as the World Editor's (cameraMarkers).
      if (!on.cameras) renderer.setShapes("cameras", null);
      if (!on.regions) renderer.setRegionOutlines(null);
      const analysisKind = ANALYSIS_LAYERS.find((k) => on[k]);
      if (!analysisKind && !analysis.legend.hidden) { analysis.off(); setAnalysisLabels(); }
      if (!on.replayOrders && !replay.legend.hidden) replay.off();
      const comparing = mapDiff.active();
      if (!anyGroundLayer(on) && !comparing) { renderer.setViewLayer(null); redraw(); return []; }
      const W = (terrain.width - 1) * 4, H = (terrain.height - 1) * 4;
      // Heights are quick; the pathing of a big map and the files take a while, and are added when they arrive.
      // Bottom to top: regions, ground pathing, heights (or the replay's orders: one scale layer at a time), naval pathing.
      const parts: (Uint8Array | null)[] = [null, null, on.heights ? heightColors(terrain).rgba : on.replayOrders ? replay.picture(terrain.offsetX, terrain.offsetY, W, H) : null, null, null];
      // The comparison is worked out at once (the old state is read when it starts) and goes over the other layers.
      if (comparing) { parts[4] = mapDiff.picture(); setAnalysisLabels(); }
      // The editor blends the layers in linear light in HD and in plain sRGB in SD (viewcmds.ts SD_LAYER_ALPHA). HD:
      // Regions, Pathing - Ground and the naval view over the picture, water too, the naval view over the regions
      // (we-drive 2026-11-19, branch we-compare-18, ws-L.w3x: its brown over the border's water and over a yellow
      // region there, water on and off; viewcmds.test.ts). SD: Pathing - Ground and the naval view under the water
      // (the pathing's part over the border over it), the regions over everything. With the heights on, the SD
      // order (not measured together).
      const linear = renderer.tone === 2 && !on.heights && !analysisKind && !on.replayOrders;
      const show = () => {
        if (!latest()) return;
        const edge = { tiles: renderer.edgeTiles(), tilesX: terrain.width - 1 };
        if (linear) {
          const rgba = composeLayers([parts[0], parts[1], parts[3], parts[4]], true);
          if (rgba) renderer.setViewLayer(rgba, W, H, null, true); else renderer.setViewLayer(null);
        } else {
          const path = parts[1] ? splitEdge(parts[1], edge) : null;
          const rgba = composeLayers([path?.inside ?? null, parts[2], parts[3], parts[4]]);
          const over = composeLayers([path?.over ?? null, parts[0]]);
          if (rgba || over) renderer.setViewLayer(rgba ?? new Uint8Array(W * H * 4), W, H, over); else renderer.setViewLayer(null);
        }
        redraw();
      };
      show();
      const late: Promise<void>[] = [];
      // Worked out apart (the distance floods the pathing grid in slices); the legend and marks follow its picture.
      if (analysisKind) late.push(analysis.picture(analysisKind, W, H, latest).then((rgba) => { if (rgba === undefined || !latest()) return; parts[2] = rgba; setAnalysisLabels(); show(); }));
      if (on.regions) late.push(regionsNow().then((list) => { if (latest()) renderer.setRegionOutlines(list); parts[0] = regionColors(list, W, H, terrain.offsetX, terrain.offsetY, { tiles: renderer.edgeTiles(), tilesX: terrain.width - 1 }, linear); show(); }));
      if (on.naval || on.pathing) {
        late.push(handle.pathing().then((p) => {
          const fits = p.width === W && p.height === H;
          parts[1] = fits && on.pathing ? groundPathingColors(p.cells, { tiles: renderer.edgeTiles(), tilesX: terrain.width - 1 }, linear) : null;
          // The edge brown over the tiles past the playable map (as the border's shade: by the w3i), as the editor's naval view.
          parts[3] = fits && on.naval ? navalColors(p.cells, { tiles: renderer.edgeTiles(), tilesX: terrain.width - 1 }) : null;
          show();
        }));
      }
      if (on.cameras) {
        // The editor's own camera model, from the game (cameramodel.ts); without it cameras.ts' shape.
        late.push(Promise.all([camerasNow(), cameraMarkerMesh((p) => w3.game.read(p, { shared: true }))]).then(([cams, mesh]) => {
          if (!latest()) return;
          renderer.setShapes("cameras", cameraMarkers(cams, (x, y) => markerGroundAt(terrain, x, y), undefined, mesh));
          redraw();
        }));
      }
      return late;
    }, latest, (busy) => { layerBusy.hidden = !busy; });
    if (failed && latest()) w3.window.showError(`The view layers couldn't be drawn: ${(failed.error as Error)?.message ?? failed.error}`);
  };
  /** The cameras of the Camera Objects layer: the Camera Editor's, unsaved edits included, else the saved file. */
  const camerasNow = () => layerCameras(groupInsts.values(),
    async () => (await readMapDoc<{ cameras?: CameraObject[] }>(w3, "map/war3map.w3c.json"))?.cameras ?? []);
  /** The regions of the Regions layer: the Region Editor's, unsaved edits included, else the saved file. */
  const regionsNow = () => layerRegions(groupInsts.values(),
    async () => (await readMapDoc<{ regions?: RegionBox[] }>(w3, "map/war3map.w3r.json"))?.regions ?? []);
  /** The Cinematic timeline (cinematiclayer.ts): a GUI trigger's actions on a time line along the bottom of the view; its
   *  Play and scrubber move the view's camera, Stop and closing put it back. */
  let cinematicSaved: { view: ReturnType<typeof handle.view>; roll: number; nearZ: number | null; lens: typeof renderer.lens } | null = null;
  const cinematic = createCinematicStrip({
    readSource: (ref) => readCinematicSource(w3, ref, async () => (await camerasNow()).map((c) => {
      // A free camera is looked through from its eye (lookCamera), as the Camera Editor does; roll and far clip are the file's.
      const o = lookCamera(c, groundUnder) as CameraObject & { roll?: number; farZ?: number };
      return { name: o.name ?? "", targetX: o.targetX, targetY: o.targetY, zOffset: o.zOffset, rotation: o.rotation, angleOfAttack: o.angleOfAttack,
        distance: o.distance, roll: o.roll, fieldOfView: o.fieldOfView, farZ: o.farZ };
    }), () => !sess.disposed),
    camera: () => {
      cinematicSaved = { view: handle.view(), roll: renderer.roll, nearZ: renderer.nearZ, lens: renderer.lens };
      return stateOfView({ ...cinematicSaved.view, roll: renderer.roll }, handle.aspect(), groundUnder, renderer.farZ);
    },
    look: (s) => { if (!sess.disposed) handle.setView(viewOfState(s, handle.aspect(), groundUnder)); },
    restore: () => {
      const saved = cinematicSaved;
      cinematicSaved = null;
      if (saved && !sess.disposed) handle.setView({ ...saved.view, roll: saved.roll, nearZ: saved.nearZ ?? undefined, ...(saved.lens ? { lens: saved.lens } : {}) });
    },
    openAction: (ref, path) => { void w3.commands.execute("w3.triggers.reveal", ref.name, { id: ref.id, path }).catch((e) => void w3.window.showInfo(`Couldn't open the trigger ${ref.name}: ${String(e)}`)); },
    onEdit: (listener) => {
      let off: (() => void) | null = null, gone = false;
      void w3.services.get<TriggersService>(TRIGGERS_SERVICE).then((s) => { if (gone) return; const sub = s.onDidEdit(listener); off = () => sub.dispose(); }).catch(() => {});
      return () => { gone = true; off?.(); };
    },
  });
  /** The ground layers drawn (groundLayersDrawn): those shown, except the one the active tab draws itself. */
  const groundLayersOn = () => groundLayersDrawn(shown, d.activeGroup);
  const layersAfterBorder = () => { if (anyGroundLayer(shown)) void refreshLayers(); };
  const layersAfterTab = () => { if (shown.pathing || shown.regions || shown.cameras) void refreshLayers(); };
  const refreshLayersSoon = () => {
    if (shown.lightRanges) showLightRanges();
    showDropRings();
    showAcquireRings();
    showCameraBounds(true);
    showSubterrains(true);
    d.minimapPanelSoon();
    if (!anyGroundLayer(shown) && !mapDiff.active()) return;
    clearTimeout(layerTimer);
    layersDue = true;
    layerTimer = setTimeout(() => { layersDue = false; void refreshLayers(); }, 400);
  };
  /** settleView: layers due are worked out now, and the last refresh is waited for. */
  let layersDue = false;
  const settleLayers = async () => {
    if (layersDue) { clearTimeout(layerTimer); layersDue = false; void refreshLayers(); }
    await layersRunning;
  };
  const applyGrid = () => {
    // Lines per pixel over the ground's mesh, so they follow cliffs and ramps; a finer grid keeps the coarser lines.
    renderer.gridStep = GRID_STEP[shown.grid] ?? 0;
    redraw();
  };
  /** Light Ranges: a ring round every light of the placed objects shown, as far as it reaches. Made again when
   *  the objects or their places change (lightsKey). */
  let lightsKey = "";
  /** Whether a light shown has an intensity that animates: its ring pulses (the timer below redraws them). */
  let lightsPulse = false;
  const showLightRanges = () => {
    const rings: RangeRing[] = [];
    const mode = artMode();
    lightsPulse = false;
    if (shown.lightRanges) {
      for (const b of renderer.batches) {
        const lights = b.gpu.model.lights;
        if (!lights?.length || (b.group !== "doodads" && b.group !== "units") || !renderer.batchShown(b)) continue;
        const pivots = b.gpu.model.pivots;
        // One moment for the model's instances: the ring follows the light's own intensity track.
        const moment = renderer.standMoment(b.gpu);
        for (const inst of b.instances) {
          for (const l of lights) {
            const id = l.node.objectId, at = [pivots[id * 3] ?? 0, pivots[id * 3 + 1] ?? 0, pivots[id * 3 + 2] ?? 0];
            if ((l.intensityTrack?.times.length ?? 0) > 1) lightsPulse = true;
            rings.push(...lightRings(inst.world, at, l, mode, moment), ...lightDisc(inst.world, at, mode));
          }
        }
      }
    }
    const key = rings.map((r) => `${r.x.toFixed(1)},${r.y.toFixed(1)},${r.z?.toFixed(1) ?? ""},${r.r.toFixed(1)},${r.rgb.join(",")}`).join(";");
    if (key === lightsKey) return;
    lightsKey = key;
    renderer.setRings("lights", rings);
    redraw();
  };
  // Pulsing rings: while a light with an animated intensity is shown, ten times a second (not while the page or
  // the view is hidden, or objects stand still) the rings are made again; one that didn't change isn't redrawn.
  const lightsPulseTimer = setInterval(() => {
    if (lightsPulse && shown.lightRanges && !document.hidden && canvas.clientWidth > 0 && w3.settings.get<boolean>("terrain.animate", true) !== false) showLightRanges();
  }, 100);
  /** Info Display: a ring round every placed unit that drops items, while units and Info Display are shown. Made
   *  again when the units or their places change (dropsKey). */
  let dropsKey = "";
  const stopCampSetting = w3.settings.onDidChange((key) => { if (key === "terrain.infoDisplay.campTint" && !sess.disposed) showDropRings(); });
  const showDropRings = () => {
    const rings = shown.info && shown.units ? dropRings(sess.unitsFile?.list ?? []) : [];
    const camp = campTintShown(shown.info, shown.units, w3.settings.get<boolean>("terrain.infoDisplay.campTint", false) === true);
    if (renderer.campTint !== camp) { renderer.campTint = camp; redraw(); }
    const key = rings.map((r) => `${r.x.toFixed(1)},${r.y.toFixed(1)}`).join(";");
    if (key === dropsKey) return;
    dropsKey = key;
    renderer.setRings("drops", rings);
    redraw();
  };
  /** Acquire ranges: a ring round every placed creep as far as it acquires targets (viewmodes.ts acquireRings),
   *  while units are shown. Made again when the creeps, their places or their ranges change (acquireKey); the
   *  types' ranges are read with the properties panel's facts (the map's object data over the game's). */
  let acquireKey = "", acquireRun = 0;
  const showAcquireRings = () => {
    const run = ++acquireRun;
    const set = (rings: RangeRing[]) => {
      const key = rings.map((r) => `${r.x.toFixed(1)},${r.y.toFixed(1)},${r.r}`).join(";");
      if (key === acquireKey) return;
      acquireKey = key;
      renderer.setRings("acquire", rings);
      redraw();
    };
    if (!(shown.acquireRanges && shown.units)) { set([]); return; }
    const creeps = (sess.unitsFile?.list ?? []).filter((p) => (p as { player?: number }).player === NEUTRAL_HOSTILE && p.id !== "sloc");
    void factsOf(creeps).then((items) => {
      if (run !== acquireRun || sess.disposed) return;
      const ranges = new Map(items.map((it) => [it.entry.id, it.facts.attacks ? it.facts.acquireRange : 0]));
      set(acquireRings(creeps as Parameters<typeof acquireRings>[0], (u) => ranges.get(u.id) ?? 0, CAMP_RANGE));
    }, (e) => { if (run === acquireRun && !sess.disposed) w3.window.showError(`The acquire ranges couldn't be read: ${(e as Error)?.message ?? e}`); });
  };
  /** The camera bounds' four corners as last read (the Camera Bounds line, B); null until then or without them. */
  let cameraCorners: [number, number][] | null = null;
  /** The subterrain overlay's names (showSubterrains), when it is on. */
  let subterrainLabels: { x: number; y: number; el: HTMLElement }[] = [];
  /** Camera Bounds (B): a line round the map's camera bounds, following the ground. Made again when the bounds
   *  were read again (a save of war3map.w3i, a map size change) or the choice changed (boundsKey), and after
   *  edits (`again`: the ground under it may have moved). */
  let boundsKey = "";
  const showCameraBounds = (again = false) => {
    const corners = shown.cameraBounds ? cameraCorners : null;
    const key = corners ? corners.join(";") : "";
    if (key === boundsKey && !(again && corners)) return;
    boundsKey = key;
    renderer.setRings("cameraBounds", corners ? [{ x: 0, y: 0, r: 0, rgb: CAMERA_BOUNDS_RGB, outline: lineAlong(corners), crisp: true }] : []);
    redraw();
  };
  const setCameraCorners = (corners: [number, number][] | null) => { cameraCorners = corners; showCameraBounds(); };
  /** The subterrain overlay (Toggle Subterrain Overlay): a split terrain's rectangles, following the ground, and
   *  their names; closed ones too (a partial load names them "(closed)" anyway, so they keep that label). Made
   *  again when the choice changed, and after edits (`again`: the ground under the lines may have moved). */
  let subterrainsOn = false;
  const showSubterrains = (again = false) => {
    const subs = shown.subterrains ? openState?.subterrains ?? [] : [];
    if (subterrainsOn === subs.length > 0 && !(again && subs.length)) return;
    subterrainsOn = subs.length > 0;
    renderer.setRings("subterrains", subs.map((s) => ({ x: 0, y: 0, r: 0, rgb: SUBTERRAIN_RGB, outline: lineAlong(subterrainOutline(s, terrain.offsetX, terrain.offsetY)), crisp: true })));
    subterrainLabels = subs.filter((s) => !(openState?.partial && !s.open)).map((s) => ({
      x: terrain.offsetX + 128 * (s.x + s.w / 2), y: terrain.offsetY + 128 * (s.y + s.h / 2),
      el: h("span.terrain-label.subterrain-name", { title: `Subterrain ${s.name}: corners ${s.x}–${s.x + s.w - 1}, ${s.y}–${s.y + s.h - 1}${s.halo ? " (read-only strip)" : ""}` }, s.name),
    }));
    labelLayer.replaceChildren(...[...d.labels(), ...closedLabels, ...subterrainLabels, ...analysisLabels].map((l) => l.el));
    redraw();
  };
  const drawTabShapes = () => { renderer.setShapes("tab", d.activeGroup === TAB_DRAWN.cameras && !shown.cameras ? null : d.tabShapes()); redraw(); };
  /** Draws what `shown` says, after the choice or game view changed. */
  const applyView = () => {
    const was = shown;
    shown = shownView(viewSet(), gameViewOn());
    const hide = (g: string, hidden: boolean) => { if (hidden) renderer.hiddenGroups.add(g); else renderer.hiddenGroups.delete(g); };
    hide("foliage", !shown.foliage);
    if (shown.foliage) void replanFoliage();
    hide("doodads", !shown.doodads);
    hide("units", !shown.units);
    if (shadowsOf.units !== shown.units || shadowsOf.doodads !== shown.doodads) {
      shadowsOf.units = shown.units;
      shadowsOf.doodads = shown.doodads;
      showShadowObjects();
    }
    hide("cliffs", !shown.cliffs);
    hide("specials", !shown.cliffs);
    // The shoreline foam goes with the water.
    hide("shoreline", !shown.water);
    renderer.showWater = shown.water;
    renderer.showEffects = shown.effects;
    renderer.showFog = shown.fog;
    renderer.showWeather = shown.weather;
    renderer.groundLook = shown.terrain;
    renderer.showEditorOnly = shown.starts;
    if (renderer.showBlight !== shown.blight) { renderer.showBlight = shown.blight; renderer.terrainChanged(); }
    gameBadge.hidden = !gameViewOn();
    applyLight();
    applyGrid();
    if (anyGroundLayer(was) || anyGroundLayer(shown)) void refreshLayers();
    showLightRanges();
    showDropRings();
    showAcquireRings();
    showCameraBounds();
    showSubterrains();
    // A selected start location can't stay selected where it isn't shown.
    if (!shown.starts && selectedEntries().some((p) => p.id === "sloc")) clearSelection();
    viewSyncs.forEach((f) => f());
    drawTabShapes();
    redraw();
  };
  const refusedInGameView = () => (gameViewOn() ? GAME_VIEW_NOTE : null);
  /** The Regions tab draws the regions itself while it's open, the Pathing tab the ground pathing and the Cameras
   *  tab the cameras (TAB_DRAWN): that layer is on then, and stays so. */
  const TAB_LAYERS: Partial<Record<ToggleLayer | "water", { tab: string; note: string }>> = {
    regions: { tab: TAB_DRAWN.regions!, note: "The Regions tab shows the regions while it's open." },
    pathing: { tab: TAB_DRAWN.pathing!, note: "The Pathing tab shows the ground pathing while it's open." },
  };
  const shownByTab = (layer: ToggleLayer | "water") => TAB_LAYERS[layer]?.tab === d.activeGroup;
  /** The layers the open tab shows, as the view's state reports them. */
  const byTabNow = () => Object.fromEntries((["regions", "pathing"] as const).filter(shownByTab).map((l) => [l, true]));
  const setGrid = (g: GridSize) => { viewState.grid = g; applyView(); };
  const toggleLayer = (layer: ToggleLayer | "water"): boolean | string => {
    if (layer === "subterrains" && !openState) return "The terrain is still in the old single-file layout: Split Terrain in Edit Terrain Layout… makes subterrains.";
    const no = refusedInGameView() ?? (shownByTab(layer) ? TAB_LAYERS[layer]!.note : null);
    if (no) return no;
    viewState[layer] = !viewState[layer];
    // Pathing - Ground and Naval are one switch in the editor: one on turns the other off.
    if (viewState[layer]) Object.assign(viewState, pathingSwitch(layer), scaleSwitch(layer));
    applyView();
    return viewState[layer];
  };
  const toggleGameView = async () => {
    const on = !gameViewOn();
    await w3.settings.set("terrain.gameView", on);
    // The settings' listener draws it; once more in case the value was already there (another editor set it).
    // Closed meanwhile, there's nothing to draw.
    if (!sess.disposed) applyView();
    return on;
  };
  /** Which comparison is the latest asked for; a read that comes back after another started, or after Stop, is dropped. */
  let compareSeq = 0;
  /** Compare with Commit: reads the map as `rev` holds it and draws what differs (null: done, else why not). */
  const compareWithCommit = async (rev: string): Promise<string | null> => {
    if (!sess.projectObjects) return "Only a project's own terrain can be compared with a commit of its repository.";
    if (sess.partial) return "Some subterrains are closed (Open Subterrains…): open them all to compare the whole map.";
    const seq = ++compareSeq;
    const current = () => seq === compareSeq && !sess.disposed;
    const commit = await commitOf(w3, rev);
    if (!current()) return null;
    if ("message" in commit) return commit.message;
    // The placed objects load after the terrain: their lists are what the comparison counts.
    await d.ready();
    if (!current()) return null;
    const base = await readBase(w3, commit, current);
    if (!current()) return null;
    if ("message" in base) return base.message || null;
    mapDiff.start(base);
    await (layersRunning = refreshLayersNow());
    return null;
  };
  /** Stop Comparing: the tint, marks and legend go. */
  const stopComparing = () => {
    compareSeq++;
    if (!mapDiff.active()) return;
    mapDiff.stop();
    setAnalysisLabels();
    void refreshLayers();
  };
  const viewCommands: ViewCommands = {
    ready: () => d.ready(),
    compareWithCommit, stopComparing,
    viewSelection, viewEntireMap, selectInPalette, viewInObjectManager, toggleLayer, cycleRandomGroups, toggleGameView,
    keyCommand: (id) => !sess.glDead && KEY_COMMANDS.has(id) && (earlyKeys([id], false) || tabKeys([id]) || d.lateKeys([id], false)),
    listCommand: (cmd) => {
      const g = activeInst();
      return g?.listCommand ? g.listCommand(cmd) : "The open tab has no list: the Regions and Cameras tabs have one.";
    },
    groupItemAction: async (group, name, action, to) => {
      const g = groupInsts.get(group);
      if (!g?.itemAction) return `The terrain editor has no ${group} tab.`;
      showTab(group);
      return name === null ? null : g.itemAction(name, action, to);
    },
    deletePlaced: (ref) => {
      if (!sess.editable) return "This terrain editor is read-only.";
      if (refuseLost()) return "The terrain view was lost.";
      const files = [sess.dooFile, sess.unitsFile].filter((f): f is PlacedFile => !!f);
      for (const f of files) {
        const at = matchPlaced(f.list as unknown as PlacedLike[], ref);
        if (at >= 0) { deleteEntries([f.list[at]]); return null; }
      }
      return "That placed object isn't in the open terrain editor any more.";
    },
    toggleSetting: async (which) => {
      const no = refusedInGameView();
      if (no) return no;
      const key = which === "lighting" ? "terrain.lighting.enabled" : which === "fog" ? "terrain.fog" : "terrain.weather";
      const on = w3.settings.get<boolean>(key, true) === false;
      await w3.settings.set(key, on);
      return on;
    },
    cycleSky: () => {
      // The skies as the box lists them: "No sky", then the game's, and round again.
      const options = [...skySelect.options].map((o) => o.value);
      if (options.length < 2) return "The game's skies aren't loaded (no game folder?).";
      void w3.settings.set("terrain.sky", options[(Math.max(0, options.indexOf(skySelect.value)) + 1) % options.length]);
      return null;
    },
    openReplay: (data, from) => {
      if (sess.disposed) return "The terrain editor was closed.";
      const no = refusedInGameView();
      if (no) return no;
      replay.load(data, from);
      viewState.replayOrders = true;
      Object.assign(viewState, scaleSwitch("replayOrders"));
      applyView();
      return null;
    },
    beginReplayFolder: (from, onCancel) => {
      if (sess.disposed) return "The terrain editor was closed.";
      const no = refusedInGameView();
      if (no) return no;
      replay.beginReading(from, onCancel);
      viewState.replayOrders = true;
      Object.assign(viewState, scaleSwitch("replayOrders"));
      applyView();
      return null;
    },
    progressReplayFolder: (done, total) => replay.progress(done, total),
    endReplayFolder: () => replay.endReading(),
    openReplayFolder: (merged, report, from) => {
      if (sess.disposed) return "The terrain editor was closed.";
      const no = refusedInGameView();
      if (no) return no;
      replay.loadFolder(merged, report, from);
      viewState.replayOrders = true;
      Object.assign(viewState, scaleSwitch("replayOrders"));
      applyView();
      return null;
    },
    openRecording: (rec, from) => {
      if (sess.disposed) return "The terrain editor was closed.";
      const no = refusedInGameView();
      if (no) return no;
      replay.loadRecording(rec, from);
      viewState.replayOrders = true;
      Object.assign(viewState, scaleSwitch("replayOrders"));
      applyView();
      return null;
    },
    setReplay: (opts) => replay.set(opts),
    showCinematic: async (ref) => {
      if (sess.disposed) return "The terrain editor was closed.";
      // Game view shows it too: the camera and the overlay are the view's own.
      return cinematic.show(ref);
    },
    cycleTerrain: () => refusedInGameView() ?? (setTerrain(nextTerrainLook(viewState.terrain)), viewState.terrain),
    toggleGrid: (size) => refusedInGameView() ?? (setGrid(toggleGrid(viewState.grid, size)), viewState.grid),
    cycleGrid: () => refusedInGameView() ?? (setGrid(nextGrid(viewState.grid)), viewState.grid),
    state: () => ({ ...viewState, ...byTabNow(), gameView: gameViewOn(), light: { terrain: renderer.terrainLight, unit: renderer.unitLight }, shown: { ...shown, ...byTabNow() }, analysis: analysis.state(), mapDiff: mapDiff.state(), replay: replay.state(), camera: { target: [...renderer.target] as [number, number, number], distance: renderer.distance, yaw: renderer.yaw, pitch: renderer.pitch, fov: renderer.fov, aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight), farZ: renderer.farZ, roll: renderer.roll, nearZ: renderer.nearZ }, sunShadows: { ...renderer.sunShadowState }, shadowImages: viewShadows.stampCount, cinematic: cinematic.state(), shadowsDrawn: renderer.showShadows, minimap: d.minimapPanel.state(), unitModels: renderer.batches.filter((b) => b.group === "units").flatMap((b) => b.instances.map((i) => ({ model: i.pick?.model ?? b.gpu.model.name, picked: !!i.pick, x: i.world[12], y: i.world[13], z: i.world[14], variant: b.gpu.variant ?? 0, phase: i.phase ?? 0 }))), shapes: renderer.shapeCounts(), rings: renderer.ringCounts(), selection: selectedEntries().map((p) => ({ id: p.id, position: [...p.position] })),
      foliageDrawn: foliageState(), popcornDrawn: { ...renderer.popcornDrawn }, weatherDrawn: { ...renderer.weatherDrawn }, groundLights: { ...renderer.groundLights } }),
  };
  const setTerrain = (t: TerrainLook) => { viewState.terrain = t; applyView(); };
  const { withKey, keyTitle, layerToggle, switchBox, toggle, toggleGroup } = toolbarBoxes({
    w3, viewState, shown: () => shown, viewSyncs, gameViewOn, toggleLayer, shownByTab, tabNote: (layer) => TAB_LAYERS[layer]!.note,
    greyTip, forcedNote: FORCED_NOTE, keysToMap, redraw, setSwitch: (key, value) => setSwitch(w3, key, value),
  });
  const gridSelect = h("select", { ...keyTitle("Grid: lines every 32 (small, the pathing cells), 128 (medium, the tiles) or 512 (large) units", "w3.terrain.cycleGrid"), onchange: () => { setGrid(gridSelect.value as GridSize); keysToMap(); } },
    ...(["none", "small", "medium", "large"] as const).map((g) => h("option", { value: g }, g === "none" ? "No grid" : `${g[0].toUpperCase()}${g.slice(1)} grid`)));
  viewSyncs.push(() => { gridSelect.value = shown.grid; gridSelect.disabled = gameViewOn(); });
  greyTip(gridSelect, () => (gameViewOn() ? FORCED_NOTE : null));
  const terrainSelect = h("select", { ...keyTitle("Terrain: textured, as a wireframe, or hidden", "w3.terrain.cycleTerrainDisplay"), onchange: () => { if (!gameViewOn()) setTerrain(terrainSelect.value as TerrainLook); keysToMap(); } },
    ...TERRAIN_LOOKS.map((t) => h("option", { value: t }, t === "textured" ? "Terrain" : t === "wireframe" ? "Wireframe" : "No terrain")));
  viewSyncs.push(() => { terrainSelect.value = shown.terrain; terrainSelect.disabled = gameViewOn(); });
  greyTip(terrainSelect, () => (gameViewOn() ? FORCED_NOTE : null));
  const gameViewBox = h("input", { type: "checkbox", checked: gameViewOn(), onchange: () => { if (gameViewBox.checked !== gameViewOn()) void toggleGameView(); keysToMap(); } });
  viewSyncs.push(() => { gameViewBox.checked = gameViewOn(); });
  return {
    viewSyncs, syncViewControls, layersAfterTab, layersAfterBorder, refreshLayersSoon, viewState, toggleLayer, greyTip,
    FORCED_NOTE, showLightRanges, showDropRings, showAcquireRings, setCameraCorners, drawTabShapes, viewSelection,
    selectInPalette, keyTitle, gameViewBox, toggleGroup, terrainSelect, layerToggle, toggle, switchBox, gridSelect,
    layerBusy, viewEntireMap, withKey, applyView, groundUnder, maxDistance, zoomView, settleLayers, regionsNow,
    viewCommands, stopCampSetting,
    subterrainLabels: () => [...subterrainLabels, ...analysisLabels],
    /** The Analysis legend, for the view's stage. */
    analysisLegend: analysis.legend,
    /** The map comparison's legend, for the view's stage. */
    diffLegend: mapDiff.legend,
    /** The Replay layer's legend (its scrubber and heat map box), for the view's stage. */
    replayLegend: replay.legend,
    /** The Cinematic timeline's strip and the overlay it draws over the view (fade, letterbox, subtitle), for the view's stage. */
    cinematicStrip: cinematic.el,
    cinematicOverlay: cinematic.overlay,
    /** What is drawn now (the choice, or game view's). */
    shownNow: () => shown,
    /** The editor closed: a layer picture still due, or being made, isn't drawn any more. */
    disposeLayers: () => { compareSeq++; clearTimeout(layerTimer); clearInterval(lightsPulseTimer); layerSeq++; replay.dispose(); cinematic.dispose(); },
  };
}
