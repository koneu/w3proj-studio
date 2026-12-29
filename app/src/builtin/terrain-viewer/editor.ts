// One open terrain editor: the session its parts share (session.ts), made from what editoropen.ts read, and wired to
// its controllers (history, palettes, placed rules, selection, clipboard, view control, input, pictures, save flow and
// the others), with the tab's editor instance it hands to the workbench. index.ts makes one per tab through the
// terrain viewer's provider; what all editors share is the host's (host.ts).

import { placeLabel } from "./maplabels";
import { RENDER_DISTANCE, ViewLimit } from "./renderdistance";
import { toneOf } from "../../lib/model/tone";
import { worldSphere } from "../../lib/model/frustum";
import { editMapDoc } from "./derive";
import { readFile } from "./projectfiles";
import { matchPlaced, type PlacedLike, type PlacedRef } from "../../lib/terrain/pickmatch";
import type { EditorDocument, EditorInstance } from "../../extensions/api";
import { errorText } from "../../lib/oserror";
import { toBase64, type TerrainBackup } from "../../lib/hotexit";
import { type TerrainToolGroupInstance } from "../../extensions/services";
import { SWITCH_DEFAULTS, switchedOn } from "./switches";
import { placedDrawZ, samplesGround, heightByMoveType, unitSwims } from "./objheights";
import { insetBy, strictlyInside, type Bounds } from "./limits";
import { errorView, h } from "../../workbench/dom";
import { cameraOf } from "../../lib/viewstate";
import { ViewClipping } from "../../lib/terrain/cameras";
import { cameraGroundAt } from "../../lib/terrain/cameraground";
import { TEAM_COLORS, type Vec3 } from "../../lib/model/renderer";
import { cliffGroundInUse } from "./tilecleanup";
import { ObjectLoader, placement, type LoadProblem, type Placed, type Skin } from "./objects";
import { loadPathingData, ROOM_SOURCES, type PathingData } from "./pathmap";
import type { FollowFlags } from "../../lib/script/destructables";
import { DEFAULT_START_GOLD, onBuildingGrid, START_CELLS, unitGridCells, unreadPlaced, type PlacedFile } from "./placement";
import { doodadTurn, unitAnglesAsOpened } from "./doodadedit";
import { Stale, serial } from "./savemark";
import { placedText, splitOwners } from "../../lib/terrain/owner";
import { doodadLightsOf, groundUnits, lightless } from "./placedsave";
import { editorUnitsVersion, UPGRADED_UNITS_VERSIONS } from "../../lib/terrain/unitsversion";
import { editorDooVersion, UPGRADED_DOO_VERSIONS, type DoodadLights } from "../../lib/terrain/dooversion";
import { MINES, surroundingsFrom } from "../../lib/terrain/meleesave";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { trackGpuMemory } from "../../lib/model/gpumemory";
import { RamPoll, memoryText } from "./memoryline";
import { SELECT_TOGGLE_COMMAND, TAB_COMMANDS } from "./tabkeys";
import { centreOf } from "../../lib/terrain/fragment";
import { terrainViewDependsOn } from "./filewatch";
import { judgedHidden, StartJudge, startPreviewHidden, judgeKey } from "./startpreview";
import { TerrainRenderer } from "./renderer";
import { heightAt, waterSurfaceAt, writeW3e, type Terrain } from "../../lib/terrain/w3e";
import { DERIVED_CLOSED_KEY, editableAt, openSummary } from "../../lib/terrain/openset";
import { startLocations } from "../../lib/terrain/startlocations";
import { putBack } from "./moveedit";
import { fieldsFor, skinOfEntry, type Drops, type PropContext } from "./unitprops";
import { loadStartGold } from "./typefacts";
import { type DropsSource } from "./dropstab";
import { itemTablesDiffer } from "./dropsview";
import { PendingWork } from "../../lib/settle";
import { unitHalf } from "../../lib/terrain/resize";
import { GroundArt } from "./groundart";
import { TerrainModels } from "./terrainmodels";
import { ViewObjects } from "./viewobjects";
import { TEXTURE_LIMIT_SETTING, textureLimit } from "./viewtextures";
import { ViewLight } from "./viewlight";
import { ViewWeather } from "./viewweather";
import { FrameMeter, fpsText } from "./fps";
import { wholeMap } from "./mcptools";
import { NEUTRAL, reportOnce, type OpenedEditor } from "./editorshare";
import { objectFileEffects, viewFileEffects } from "./reload";
import type { TerrainSession } from "./session";
import { createEditorShadows } from "./editorshadows";
import { createPictures } from "./pictures";
import { clearTileColors } from "./minimapgen";
import { createEditHistory } from "./history";
import { createPlacedRules } from "./placedrules";
import { createPalettes } from "./palettes";
import { createSaveFlow } from "./saveflow";
import { createEditorHandle } from "./editorhandle";
import { createSelectionEdit } from "./selectionedit";
import { createSelection } from "./selection";
import { createClipboard } from "./clipboard";
import { createViewInput } from "./viewinput";
import type { Pose } from "./moveedit";
import { createViewControl } from "./viewcontrol";
import { createResizeFlow } from "./resizeflow";
import { VIEW_LOST, type TerrainHost } from "./host";
import type { OpenedTerrain } from "./editoropen";
import { watchGlLoss } from "./glloss";
import { createRandomCycle } from "./randomcycle";
import { createWholeMapCommands } from "./wholemapcmds";

/** Map Properties' file (its editor's document). */
const MAP_INFO_DOC = "map/war3map.w3i.json";
/** While objects load: the shortest time between two frames the load or animation asks for. */
const LOADING_FRAME_MS = 250;
/** How long the destructables' flags (followFlags) wait for a terrain editor's objects before the file is written
 *  without it. */
const FOLLOW_READY_MS = 5_000;
/** A split terrain's layout file (docs/terrain-subterrains-spec.md). */
const LAYOUT_JSON = "map/terrain/terrain.json";

/** Makes the terrain editor of `doc` in `el` from what was read (`opened`): what the tab's workbench editor is. */
export function createTerrainEditor(host: TerrainHost, el: HTMLElement, doc: EditorDocument, opened: OpenedTerrain): EditorInstance {
  const { w3, toolGroups, lostViews, artMode, reopenForArt, rebuildEditor, editorOf, openedBy, listed, rebuilding, rebuildSoon, faceKey, withAreaKey, cameraHelp } = host;
  const { terrain, lockedText, openState, partial, kept, restoreFailed } = opened;
  /** The terrain as last saved: the baseline for updating shadows. */
  let savedW3e = opened.savedW3e;
  /** Whether a placed object lies in an open subterrain (always, when every one is open): the open rules (Snap and
   *  Fix Doodads on Load, Units on the Ground on Save) change only those; the others are read-only. */
  const inOpenArea = (p: { position: readonly number[] }) => editableAt(partial, terrain.offsetX, terrain.offsetY, p.position[0], p.position[1]);
  /** The kept placed objects in place of the file's (whose records stay the saved ones). */
  const restorePlaced = (f: PlacedFile | null, text: string | null) => {
    if (!f || text === null) return false;
    const placed = JSON.parse(text) as Record<string, unknown>;
    const list = (placed[f.key] ?? []) as Placed[];
    placed[f.key] = list;
    splitOwners(list);
    [f.doc, f.list] = [placed, list];
    return true;
  };
  const partialHiddenTiles = () => (partial ? partial.hiddenTiles.reduce<number[]>((out, v, i) => (v ? (out.push(i), out) : out), []) : []);
  const partialHiddenAt = (x: number, y: number) => {
    if (!partial) return false;
    const tx = Math.floor((x - terrain.offsetX) / 128), ty = Math.floor((y - terrain.offsetY) / 128);
    return tx < 0 || ty < 0 || tx >= terrain.width - 1 || ty >= terrain.height - 1 || partial.hiddenTiles[ty * (terrain.width - 1) + tx] === 1;
  };
  const canvas = h("canvas.model-canvas");
  // What the view allocates on the graphics card, counted on its own context (shown by Show FPS).
  const gpuMemory = trackGpuMemory(canvas);
  /** The keys go back to the map (after a toolbar control was used). Once now and once after the event: WebKitGTK
   *  (Linux) focuses a checkbox or button after its click handlers ran, which would take the keys back. */
  const keysToMap = () => {
    const focus = () => { if (canvas.isConnected) canvas.focus({ preventScroll: true }); };
    focus();
    setTimeout(focus);
  };
  let renderer: TerrainRenderer;
  // The art and the lighting come in the graphics mode the view opened with; so does the picture's tone. Another
  // mode opens the editor again (reopenForArt).
  const openedMode = artMode();
  try {
    renderer = new TerrainRenderer(canvas, terrain, partial);
    renderer.tone = toneOf(openedMode);        } catch (e) {
    el.append(errorView(`WebGL: ${errorText(e)}`));
    return {};
  }
  // A lost WebGL context stops the view, and edits, until it comes back (glloss.ts); then the models and the rest are
  // made again on it (onContextRestored).
  const glLoss = watchGlLoss({ w3, doc, el, canvas, renderer, lostViews, restored: () => { onContextRestored(); redraw(); } });
  let dirty = true, loadDirty = false;
  /** What the view does after a file was saved (lighting, weather, bounds, races read again): settleView waits for it. */
  const viewWork = new PendingWork();
  const redraw = () => { dirty = true; };
  /** A texture or other art came in: drawn with the next frame the load lets through (see tick). */
  const loadRedraw = () => { loadDirty = true; };
  /** Art that loads besides the loader's models and textures (ground, water, ground marks): a
   *  picture waits for it as for the models, or a goldmine's mark could be missing from it. */
  const artLoads = new Set<Promise<unknown>>();
  const artLoad = <T,>(load: Promise<T>): Promise<T> => {
    artLoads.add(load);
    const done = () => { artLoads.delete(load); };
    load.then(done, done);
    return load;
  };
  const artSettled = async () => { while (artLoads.size) await Promise.allSettled([...artLoads]); };
  const labelLayer = h("div.terrain-labels");
  /** A partial load: each closed subterrain's name over the middle of its (empty) rectangle. */
  const closedLabels = (openState?.partial ? openState.subterrains.filter((s) => !s.open) : []).map((s) => ({
    x: terrain.offsetX + 128 * (s.x + s.w / 2), y: terrain.offsetY + 128 * (s.y + s.h / 2),
    el: h("span.terrain-label.subterrain-closed", { title: `Subterrain ${s.name} is closed: Open Subterrains… opens it` }, `${s.name} (closed)`),
  }));
  labelLayer.append(...closedLabels.map((l) => l.el));
  /** What this editor's parts share (session.ts); what is made further down is read when it is needed. */
  const session: TerrainSession = {
    w3, doc, el, canvas, terrain, renderer, partial, openState, lockedText, redraw, loadRedraw, artLoad, viewWork,
    get editable() { return editable; },
    get projectObjects() { return projectObjects; },
    get dooFile() { return dooFile; }, set dooFile(f) { dooFile = f; },
    get unitsFile() { return unitsFile; }, set unitsFile(f) { unitsFile = f; },
    get loader() { return loader; },
    get objects() { return objects; },
    get groundArt() { return groundArt; },
    get terrainModels() { return terrainModels; },
    get light() { return light; },
    get disposed() { return disposed; },
    get glDead() { return glLoss.dead; },
  };

  // ---- day/night lighting, sky, the map's preferences, the border (viewlight.ts) ----------
  // Settings: on/off (off: an even light) and the hour; both remembered across maps.
  const light = new ViewLight({
    w3, terrain, renderer, canvas, redraw, keysToMap,
    get loader() { return loader; },
    disposed: () => disposed, track: (job) => viewWork.track(job), gameViewOn: () => gameViewOn(),
    lightingRead: () => void replanShore(),
    cameraBoundsRead: (corners) => setCameraCorners(corners),
    playableMoved: () => layersAfterBorder(),
  });
  const { lightOn, applyLight, loadBorder, showSkyChoice, loadMapExtra, reloadLighting, onLightFile, showBoundary, lightBox, lightSelect, skySelect } = light;
  /** Game view (V, View > Lock to Game View Settings): the map as the game shows it (viewmodes.ts shownView).
   *  A setting, so it holds for every terrain editor and stays for the next session. */
  const gameViewOn = () => w3.settings.get<boolean>("terrain.gameView", false) === true;
  /** In the view's upper right while game view is on, as the World Editor's "Game View Settings". */
  // Frames per second over the view (setting terrain.showFps): counted in tick, shown twice a second.
  const frameMeter = new FrameMeter();
  const fpsBadge = h("div.terrain-fps-badge", { hidden: true, title: "Frames drawn per second and the time per frame, over the last second (Toggle Show FPS)" });
  // Memory below the frames: the app's RAM (backend, every 2 s while this view is seen) and this view's graphics memory.
  const ramPoll = new RamPoll(() => w3.backend.invoke<number>("process_memory"));
  const updateFps = () => {
    const on = w3.settings.get<boolean>("terrain.showFps", false) === true;
    fpsBadge.hidden = !on;
    if (!on) return;
    const now = performance.now();
    ramPoll.poll(now, !document.hidden && canvas.clientWidth > 0);
    const memory = memoryText(ramPoll.bytes, gpuMemory.bytes > 0 ? gpuMemory.bytes : null);
    fpsBadge.textContent = fpsText(frameMeter.sample(now)) + (memory ? `\n${memory}` : "");
  };
  updateFps();
  const fpsTimer = setInterval(updateFps, 500);
  const gameBadge = h("div.terrain-gameview-badge", { hidden: !gameViewOn(), title: "Game view (V): lit and fogged as in the game, without the editor's marks" }, "Game View");
  /** A partial load says so: closed subterrains aren't drawn, the dimmed strip beside the open ones is read-only. */
  const partialBadge = h("div.terrain-partial-badge", { hidden: !openState?.partial }, openState?.partial ? `${openSummary(openState)} · the dimmed strip is read-only` : "");
  renderer.showBorder = showBoundary();
  renderer.showFog = w3.settings.get<boolean>("terrain.fog", false) === true;
  renderer.particleDetail = w3.settings.get("terrain.particles.detail");
  light.loadSkies();
  // The map's preferences: read now and again when war3mapExtra.txt is saved (Map Properties, the AI tools).
  void loadMapExtra();
  const stopExtraSaves = w3.workspace.onDidSave((path) => { if (viewFileEffects(path).mapExtra) void viewWork.track(loadMapExtra()); });
  void loadBorder();
  // The map's weather and its sounds (viewweather.ts).
  const weather = new ViewWeather({ w3, doc, renderer, canvas, disposed: () => disposed, redraw });
  const { load: loadWeather, syncSound: syncWeatherSound } = weather;
  renderer.showWeather = w3.settings.get<boolean>("terrain.weather", true) !== false;
  void loadWeather();
  const stopWeatherWatch = w3.workspace.onDidChange(() => void loadWeather());
  const stopWeatherSaves = w3.workspace.onDidSave((path) => {
    const e = viewFileEffects(path);
    if (e.weather) void viewWork.track(loadWeather());
    if (e.border) void viewWork.track(loadBorder());
  });
  const stopLightSettings = w3.settings.onDidChange((key) => {
    if (key === "terrain.boundary") light.boundaryChanged();
    if (key === "terrain.minimap.panel") minimapSetting();
    else if (key.startsWith("terrain.minimap.")) minimapPanelSoon();
    if (key === "terrain.sky" || key === "terrain.gameView") void showSkyChoice();
    if (key === "terrain.preserveCopiedHeight" || key === "terrain.enforceWaterLimits" || key === "terrain.enforceCameraBounds" || key === "terrain.resetFixedHeights" || key === "terrain.animate" || key === "terrain.boundary" || /^terrain\.minimap\.(showNeutralBuildings|showCreepCamps|gameMinimap)$/.test(key)) viewSyncs.forEach((f) => f());
    if (key.startsWith("terrain.lighting.")) light.lightSettingChanged(key);
    if (key === "terrain.gameView" || key === "terrain.fog" || key === "terrain.weather") applyView();
    if (key === "terrain.weatherSound" || key === "terrain.weather" || key === "terrain.gameView") syncWeatherSound();
    if (key === "terrain.showFps") { frameMeter.reset(); updateFps(); }
    if (key === "terrain.animate") { renderer.setAnimate(w3.settings.get<boolean>("terrain.animate", true) !== false); redraw(); }
    if (key === "terrain.particles.detail") renderer.particleDetail = w3.settings.get("terrain.particles.detail");
    if (key === RENDER_DISTANCE) viewLimit.settingChanged();
  });
  renderer.setAnimate(w3.settings.get<boolean>("terrain.animate", true) !== false);
  // Saved lighting, map properties (light environment) or lighting models change the light.
  const stopLightWatch = w3.workspace.onDidSave(onLightFile);
  reloadLighting();

  // ---- editing ------------------------------------------------------------------
  const editable = !doc.readOnly && !lockedText;
  // The World Editor's Advanced switches for this kind of work; the settings are shared by every terrain editor.
  const preserveHeight = () => switchedOn(w3, "terrain.preserveCopiedHeight", SWITCH_DEFAULTS["terrain.preserveCopiedHeight"]);
  const resetFixedOn = () => switchedOn(w3, "terrain.resetFixedHeights", SWITCH_DEFAULTS["terrain.resetFixedHeights"]);
  const enforceWater = () => switchedOn(w3, "terrain.enforceWaterLimits", SWITCH_DEFAULTS["terrain.enforceWaterLimits"]);
  /** Where a dragged or nudged object's centre may go: on the map, a unit or item with its collision size or
   *  footprint inside the playable part (unitHalves); a start location 64 inside the whole map, its grid's last
   *  point (we-drive 2026-11-13: nudged on a 64×64 map whose edge is 4096, it stopped at 4032, 4032, past the
   *  playable part's 3328, 3072).
   *  Not held to the camera bounds, as the World Editor's moves aren't. */
  const moveBounds = (e: Placed): Bounds => dooFile?.list.includes(e) ? strictlyInside(wholeMap(handle))
    : e.id === "sloc" ? insetBy(wholeMap(handle), START_CELLS.map((c) => c * 16) as [number, number])
      : insetBy(light.playableEdge ?? wholeMap(handle), unitHalves.get(e.id) ?? [0, 0]);
  /** Set by every edit; the minimap is redrawn on the next save. */
  const minimapStale = new Stale();
  /** Tool groups of other extensions, by group id. */
  const groupInsts = new Map<string, TerrainToolGroupInstance>();
  const groundAt = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return renderer.pickGround(renderer.ray(e.clientX - rect.left, e.clientY - rect.top));
  };
  // Undo, redo and the edits' steps (history.ts).
  const {
    mark, at, isDirty, edits, stepPosition, clearHistory, getPendingTiles, setPendingTiles,
    pushEdit, refuseLost, commitTerrain, undo, redo, liveLists, byKey, joinPair, notifyGroups,
  } = createEditHistory(session, {
    groupInsts, toolGroups, minimapStale, invalidateOccupancy: () => invalidateOccupancy(),
    areaPanel: () => areaPanel(), get showAreaPanel() { return showAreaPanel; },
    get replanCliffs() { return replanCliffs; }, refloat,
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; },
    get rebuildObjects() { return rebuildObjects; }, get shadowEditsSoon() { return shadowEditsSoon; },
    get refreshLayersSoon() { return refreshLayersSoon; }, VIEW_LOST, enforceWater,
    get syncTileList() { return syncTileList; }, groundEdited: () => terrainModels.groundEdited(),
    get groundFollowers() { return groundFollowers; }, get groundFor() { return groundFor; },
  });

  // ---- side panel ---------------------------------------------------------
  // The ground tiles' textures and the tileset's art (groundart.ts); the side panel shows its list.
  const groundArt = new GroundArt({ w3, doc, terrain, renderer, artLoad, loadRedraw, shoreFound: (models) => terrainModels.shoreFound(models) });
  const { texList, texHeading, groundFacts, tileImages, ownReady, tilesetList, syncTileList } = groundArt;
  const markerList = h("div.model-list");
  // The map's ground tile and cliff type lists (palettes.ts).
  const {
    tryEnsureTile, ensureTile, changeTileList, removeTiles, removeUnusedTiles, tileThumbById, tileThumb,
    claimDefaultCliffType, addCliffType, removeCliffType,
  } = createPalettes(session, {
    syncTileList, pushEdit, get replanCliffs() { return replanCliffs; }, minimapStale, VIEW_LOST,
    getPendingTiles, setPendingTiles, artMode,
  });

  /** The side panel's Doodads and Units boxes: the same View items as the toolbar's (kept in step by applyView). */
  const markerBoxes = new Map<"doodads" | "units", HTMLInputElement>();
  const markerToggle = (name: "doodads" | "units", label: string, count: number) => {
    const box = h("input", { type: "checkbox", checked: viewState[name], disabled: gameViewOn(), onchange: () => {
      if (box.checked !== viewState[name]) toggleLayer(name);
    } });
    markerBoxes.set(name, box);
    const row = h("label.model-row", {}, box, h("span", {}, ` ${label}`), h("small.muted", {}, ` ${count.toLocaleString()}`));
    greyTip(row, () => (gameViewOn() ? FORCED_NOTE : null));
    return row;
  };
  const problems = h("div.model-list");
  const texInfo = h("div.muted");
  /** The loader's missing textures as last listed (ObjectLoader.missingVersion). */
  let missingListed = 0;
  /** The placed objects whose model uses a texture. */
  const textureUsers = (tex: string) => {
    const models = loader.modelsUsing(tex);
    return renderer.batches.flatMap((b) => b.instances).filter((i) => i.pick?.placed && models.has(i.pick.model.toLowerCase())).map((i) => i.pick!.placed);
  };
  /** The view's models and their textures, on the renderer's context: a new one after a lost context came back
   *  (afterRestore), so the modules take it through a getter. */
  const makeLoader = () => new ObjectLoader(renderer.gl, (p) => readFile(w3, doc, p, terrain.tileset), () => {
    loadRedraw();
    // Called for every texture that lands, hundreds of times as a map opens: the list is only made again when
    // what is missing changed.
    if (loader.missingVersion === missingListed) return;
    missingListed = loader.missingVersion;
    const list = [...loader.missing];
    // Click: the placed objects whose model uses the texture.
    const users = textureUsers;
    // Textures missing in models the map imports are the map's to fix; the game's own models
    // have a few broken references too (the DE Sheep names textures in the wrong folder).
    const mapFiles = new Set(w3.workspace.project() ? w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()) : []);
    const fromMap = (tex: string) => [...loader.modelsUsing(tex)].some((m) => mapFiles.has(`map/${m.replace(/\\/g, "/")}`));
    const ours = list.filter(([p]) => fromMap(p)), game = list.filter(([p]) => !fromMap(p));
    const line = ([p, e]: [string, string], cls: string) => h(`div.${cls}.clickable`, { title: `${p}: ${e}\nClick: show the objects using it`,
      onclick: () => showEntries(users(p)) }, `${p}: ${e}`);
    texInfo.replaceChildren(
      ours.length ? `${ours.length} texture${ours.length === 1 ? "" : "s"} of the map's models not found` : "",
      ...ours.slice(0, 3).map((x) => line(x, "model-warn")),
      ...(game.length ? [h("details.terrain-game-tex", {},
        h("summary", { title: "The game's own models reference these, but the game data doesn't have them there. Nothing the map can fix." },
          `${game.length} texture${game.length === 1 ? "" : "s"} missing in the game's own models`),
        ...game.slice(0, 20).map((x) => line(x, "muted")))] : []));
    texInfo.title = list.map(([p, e]) => `${p}: ${e}`).join("\n");
  });
  let loader = makeLoader();
  const applyTextureLimit = () => { loader.view.stream.limit = textureLimit(w3.settings.get(TEXTURE_LIMIT_SETTING)); };
  applyTextureLimit();
  /** A project's terrain has placed objects from the project's object data; a game map's view has none. */
  const projectObjects = !doc.path.startsWith("game:") && !!w3.workspace.project();
  // The placed objects as they load and are drawn (viewobjects.ts); the files, the selection and the panels are
  // the editor's (below).
  const objects = new ViewObjects({
    w3, doc, terrain, get loader() { return loader; }, renderer, projectObjects, redraw, loadRedraw, artLoad,
    disposed: () => disposed, track: (job) => viewWork.track(job),
    doodads: () => dooFile, units: () => unitsFile,
    opened: (df, uf, unread) => openPlaced(df, uf, unread), firstCycle: () => firstCycle(), firstBuilt: (df) => firstBuilt(df),
    team: (p) => team(p), drawnZ: (p, moveType, skin) => drawnZ(p, moveType, skin), swims: (p, moveType) => swims(p, moveType),
    shownAs: (p) => shownAs(p), skinShown: (p) => skinShown(p), questionAbove: (p) => cycledDrawn(p) !== undefined,
    cycling: () => randomCycle.groupCycle > 0, ensureRandomPools: () => ensureRandomPools(),
    cliffData: () => terrainModels.cliffData, cliffsHidden: () => terrainModels.cliffsHidden, replanCliffs: () => void replanCliffs(false),
    listed: (doodads, units) => markerList.replaceChildren(markerToggle("doodads", "Doodads", doodads), markerToggle("units", "Units & items", units)),
    problemsFound: (found) => showProblems(found),
    typesPlaced: (doodads, units) => {
      for (const id of new Set(units.map((p) => p.id))) void loadCells(id).catch(() => { /* stays free */ });
      // The doodads' grids, for moving them (doodadedit.ts).
      for (const id of new Set(doodads.map((p) => p.id))) void loadDoodadCells(id).catch(() => { /* stays where it is put */ });
    },
    shadowObjects: () => showShadowObjects(),
    rebuilt: () => afterRebuild(),
    importsChanged: () => importsChanged(), pathingChanged: () => pathingChanged(), typesChanged: (changed) => typesChanged(changed),
    reloadFailed: (e) => void w3.window.showError(`The placed objects couldn't be loaded again after the save: ${(e as Error).message ?? e}`),
    startHidden: (x, y) => startHidden(x, y), startsEdited: (units) => startJudge.changed(judgeKey(units, edits())),
    startStamp: () => `${edits()}|${startJudge.version}`,
  });
  const { rebuild: rebuildObjects, refreshStartPreviews, drawMarkers, allInstances, shownInstances, findInstance, findInstances, showSplats, objectReload } = objects;
  // The cliffs, the shoreline and the foliage, planned from the ground (terrainmodels.ts).
  const terrainModels = new TerrainModels({
    w3, terrain, partial, partialHiddenAt, partialHiddenTiles, get loader() { return loader; }, renderer, redraw,
    disposed: () => disposed, artMode, foliageShown: () => shownNow().foliage,
    ownTiles: () => groundArt.ownTiles?.get(terrain.tileset), lightingFlags: () => light.lighting?.flags,
    specialRects: () => objects.specialRects,
    specialsAfterPlan: () => objects.specialsAfterPlan(),
    extraGroundTiles: (tiles) => groundArt.loadExtraTiles(tiles),
  });
  const { cliffInfo, foliageInfo, replanShore, replanFoliage, settleFoliage, foliageState, replanCliffs, liveCliffs } = terrainModels;
  /** The ground tiles of the cliff types a terrain's cliffs are drawn with (savedTerrain adds the missing ones);
   *  none while the cliff types aren't read. */
  const cliffGroundOf = (t: Terrain) => (terrainModels.cliffData ? cliffGroundInUse(t, terrainModels.cliffData.types) : []);
  terrainModels.loadCliffTypes();

  // ---- placed objects -----------------------------------------------------------
  let dooFile: PlacedFile | null = null, unitsFile: PlacedFile | null = null;
  /** Start locations as last saved: the map's players follow their changes (see syncPlayers). */
  let savedStarts = new Map<number, number[]>();
  /** Doodads as last saved (shadow baseline, like savedW3e). */
  let savedDoodads: Placed[] | null = null;
  /** The gold a new placed unit gets (typefacts.ts loadStartGold), read now and after the ability data is saved;
   *  the last read started wins. One that fails leaves the game's 12500, said once. */
  let startGold = DEFAULT_START_GOLD, startGoldRead = 0;
  const readStartGold = () => {
    const n = ++startGoldRead;
    void loadStartGold(w3).then((g) => { if (n === startGoldRead) startGold = g; }, (e) => {
      if (n !== startGoldRead) return;
      startGold = DEFAULT_START_GOLD;
      reportOnce(w3, `The map's ability data couldn't be read, so new units get ${DEFAULT_START_GOLD} gold`, e);
    });
  };
  readStartGold();
  /** Set once an object was edited: the placement files are saved too. */
  let objectsTouched = false;
  /** The units' file holds facings the open gave (unitAnglesAsOpened) that no save has written yet: a doodad file
   *  read again keeps the placement files to be saved then. */
  let unitAnglesUnsaved = false;
  // Cycle Random Groups and its automatic turns (randomcycle.ts).
  const randomCycle = createRandomCycle(session, {
    refreshCycleLine: () => refreshCycleLine(), rebuildObjects: () => rebuildObjects(), redrawGhost: (force) => redrawGhost(force),
  });
  const { cycleText, cycledDrawn, ensureRandomPools, cycleRandomGroups, firstCycle } = randomCycle;
  /** What a placed unit or item is drawn as: a random group's line while cycling, else its skin (the World Editor
   *  draws a footman with a knight's skin as the knight: we-drive, 2026-11-10), else its own type. */
  const shownAs = (p: Placed) => cycledDrawn(p)?.id ?? (skinOfEntry(p) !== p.id ? skinOfEntry(p) : undefined);
  /** A placed doodad or destructable is drawn as its skin's type (when it names another). */
  const skinShown = (p: Placed) => (skinOfEntry(p) !== p.id ? skinOfEntry(p) : undefined);
  // Units take their player's colour; neutral players (24+) show as Coal.
  const team = (p: Placed) => (p.player !== undefined && p.player < TEAM_COLORS.length ? p.player : NEUTRAL);
  const NEUTRALS: Record<number, string> = { 24: "Neutral Hostile", 25: "Neutral Extra", 26: "Neutral Victim", 27: "Neutral Passive" };
  const ownerName = (n: number) => (n < 24 ? `Player ${n + 1} (${TEAM_COLORS[n]?.[0] ?? "?"})` : NEUTRALS[n] ?? `Player ${n + 1}`);
  /** Set while a redraw of the marks is on its way: a drag moves a building many times a frame. */
  let splatsDue = false;
  const moveSplats = () => {
    if (splatsDue) return;
    splatsDue = true;
    requestAnimationFrame(() => { splatsDue = false; void showSplats(); showShadowObjects(); });
  };
  // ---- shadows (View > Shadows) ---------------------------------------------------
  const {
    shadowEditsSoon, showShadowObjects, shadowsOf, viewShadows, onShadowFile, stopShadows,
  } = createEditorShadows(session, {
    gameViewOn, artMode, skinOf, get savedW3e() { return savedW3e; }, get savedDoodads() { return savedDoodads; },
    get viewSyncs() { return viewSyncs; },
  });
  /** Pathing texture size of each unit type met so far, null for those without: buildings have one. */
  const buildingCells = new Map<string, [number, number] | null>();
  /** What each unit type met so far takes up, half across and up (resize.ts unitHalf): a drag or nudge keeps it
   *  inside the playable part, as the World Editor's do (moveBounds). Missing: its centre alone. */
  const unitHalves = new Map<string, [number, number]>();
  const loadCells = async (id: string) => {
    if (buildingCells.has(id) || id === "sloc") return;
    const data = await pathing(), shape = data.unitShape(id);
    const image = shape?.path ? await data.texture(shape.path).catch(() => null) : null;
    const cells: [number, number] | null = image ? [image.width, image.height] : null;
    buildingCells.set(id, cells);
    unitHalves.set(id, unitHalf(cells, shape?.collision));
  };
  /** Where a unit of type `id` goes for (x, y): a building and a start location on their grid, anything else there. */
  const onGrid = (id: string, x: number, y: number): [number, number] => {
    const cells = unitGridCells(id, buildingCells.get(id));
    return cells ? [onBuildingGrid(x, cells[0]), onBuildingGrid(y, cells[1])] : [x, y];
  };
  /** A placed object's type's skin, and its movement type (units; see Skin.moveType). */
  function skinOf(p: Placed): Skin | undefined {
    const ctx = objects.ctx;
    return ctx?.skins.get(p.id) ?? ctx?.skins.get(ctx.bases.get(p.id) ?? "");
  }
  function moveTypeOf(p: Placed): string | undefined {
    return skinOf(p)?.moveType;
  }
  /** The height an object is drawn at: a unit at its flying height over the ground (0 for most), ships and
   *  amphibious units in water on the water's surface (as the World Editor puts them), over the ground the save
   *  puts them on (Sample Points: objheights.ts placedDrawZ); anything else at its stored height. The stored
   *  height doesn't change. */
  function drawnZ(p: Placed, moveType = moveTypeOf(p), skin = skinOf(p)): number {
    return placedDrawZ(terrain, p, skin, moveType);
  }
  /** Whether an object's drawn height follows the ground (and its facing) rather than the stored height. */
  const groundDrawn = (p: Placed) => heightByMoveType(moveTypeOf(p)) || samplesGround(skinOf(p));
  /** Whether a unit is drawn in its model's swim look (an amphibious unit in deep water). */
  function swims(p: Placed, moveType = moveTypeOf(p)): boolean {
    if (moveType?.toLowerCase() !== "amph") return false;
    const [x, y] = p.position;
    return unitSwims(moveType, heightAt(terrain, x, y), waterSurfaceAt(terrain, x, y));
  }
  /** After the water or the ground changed: ships and amphibious units go to the new surface, flying and
   *  hovering units to their height over the new ground, in place. A unit that starts or stops swimming needs
   *  its other look: the objects are made again. */
  function refloat() {
    let moved = false;
    for (const b of renderer.batches) {
      if (b.group !== "units") continue;
      for (const inst of b.instances) {
        const p = inst.pick?.placed;
        if (!p || !groundDrawn(p)) continue;
        // (A checkered cube, model "", has no looks.)
        if (inst.pick!.model && swims(p) !== b.gpu.props.includes("swim")) { void rebuildObjects(); return; }
        const z = drawnZ(p);
        if (Math.abs(inst.world[14] - z) < 0.01) continue;
        inst.world = placement(p, inst.pick!.extraScale, z, inst.pick!.scaleRange);
        if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
        moved = true;
      }
    }
    if (!moved) return;
    const sel = selected();
    if (sel?.pick) selectObject(sel);
    if (group().length) refreshGroupRings(true);
  }
  /** A rebuild's problem list: each problem shows its objects when clicked; those without a model can be removed
   *  at once. */
  const showProblems = (found: LoadProblem[]) => {
    const broken = found.flatMap((p) => p.items);
    problems.replaceChildren(
      ...found.slice(0, 20).map((p) => h("div.model-warn.clickable", {
        title: `${p.message}\nClick: show ${p.items.length === 1 ? "the object" : `the ${p.items.length} objects`}`,
        onclick: () => showEntries(p.items),
      }, `${p.message} (${p.items.length})`)),
      ...(found.length > 20 ? [h("div.muted", {}, `… ${found.length - 20} more`)] : []),
      // The fixes for a missing model (another model, the Reforged file imported) are the Problems view's.
      ...(found.length ? [h("button.link-inline.terrain-problems-link", {
        title: "Runs the map's checks and shows them: a missing model's fixes are offered there",
        onclick: () => void w3.commands.execute("w3.problems.run").catch((e) => w3.window.showError(String((e as Error).message ?? e))),
      }, "Fixes in Problems…")] : []),
      ...(broken.length && editable ? [h("button.terrain-cleanup", {
        title: "Deletes every placed object whose model doesn't load or whose id is unknown (one undo step)",
        onclick: async () => {
          const c = await w3.window.showWarning(`Delete ${broken.length} placed object${broken.length === 1 ? "" : "s"} without a model? (Ctrl+Z undoes it)`, "Delete", "Cancel");
          if (c === "Delete" && !refuseLost()) deleteEntries(broken);
        },
      }, `Remove ${broken.length} without a model`)] : []));
  };
  /** A rebuild drew the objects: the selection stays on the same entries, the rest follows. */
  const afterRebuild = () => {
    // Keep the selection on the same entries.
    const grp = group(), sel = selected();
    if (grp.length) selectEntries(grp.filter((p) => fileOf(p)));
    else {
      const entry = sel?.pick?.placed;
      const again = entry ? findInstance(entry) : null;
      if (again) selectObject(again); else if (sel) clearSelection();
    }
    const pending = takePendingSel();
    if (pending) trySelect(pending);
    // The light ranges of the objects as they are now, and Info Display's rings of the units.
    showLightRanges();
    showDropRings();
    minimapPanelSoon();
    redraw();
  };
  // What the placed objects' reload after a save (viewobjects.ts) clears of the editor's.
  /** The map's imports changed: the loaded art goes, the ground's imported textures are read again. */
  const importsChanged = async () => {
    loader.reset();
    // Ground textures the map imports: read again for the tiles, without touching the tile list itself.
    tileImages.clear();
    // The minimap's colours being read from the old files aren't taken for the next picture.
    clearTileColors();
    await syncTileList();
    groundArt.loadBlightAndWater();
    // The foliage's models are read again too (an import may replace one).
    terrainModels.foliageStale();
    void replanFoliage();
  };
  /** Footprints come from the object data, which the skins don't show: read them again. */
  const pathingChanged = () => {
    pathingData = null;
    buildingCells.clear();
    doodadCells.clear();
    roomShapes.clear();
    unitHalves.clear();
    invalidateOccupancy();
  };
  const typesChanged = (changed: ReadonlySet<string>) => {
    for (const id of changed) { buildingCells.delete(id); doodadCells.delete(id); }
    if (changed.size) { roomShapes.clear(); invalidateOccupancy(); }
  };
  const onObjectFile = (p: string) => {
    const e = objectFileEffects(p, { projectObjects, cycling: randomCycle.groupCycle > 0 });
    if (e.races) void viewWork.track(objects.reloadRaces());
    if (e.randomGroups) void viewWork.track(randomCycle.groupsSaved());
    // The properties panel reads its lists and the types' facts anew.
    if (e.mapLists) invalidateMapLists();
    if (e.facts) { invalidateFacts(); showAcquireRings(); }
    if (e.startGold) readStartGold();
    // Also before the first load is done (see objectReload): it may have read the file before this save.
    if (e.objects) objects.objectsSaved(e.objects.imports, e.objects.pathing);
  };
  const stopObjectWatch = w3.workspace.onDidSave(onObjectFile);
  /** The rest of the editor's rule for leaving a preview out (trees, doodads, pathing blockers, Lrok and cliffs in
   *  the town hall's square, another start too close), judged on the view's pathing data (the tables and pathing
   *  textures its placing already read: nothing read twice) a while after an edit, off the frame; until then the
   *  immediate checks (startPreviewHidden, the mines) answer alone. Only the starts' squares are worked out
   *  (surroundingsFrom's `near`). A partial load isn't judged: the closed subterrains' ground isn't there. */
  const startJudge = new StartJudge(async () => {
    if (partial || !unitsFile) return null;
    const ground = terrain;
    // The places and doodads as they are now: an edit during the wait makes the result stale (StartJudge drops it).
    const placed = unitsFile.list.filter((u) => u.id === "sloc" || MINES.has(u.id)).map((u): Placed => ({ ...u, position: [...u.position] }));
    const near = placed.filter((u) => u.id === "sloc").map((u) => u.position);
    if (!near.length) return null;
    // The document itself, not a copy as text: an edit during the wait makes the result stale (dropped above).
    const dooText = dooFile && typeof dooFile.doc === "object" ? dooFile.doc : null;
    const data = await pathing();
    const around = await surroundingsFrom({
      tileRules: data.tileRules, ownTiles: (ts) => data.ownTiles(ts), waterOffset: (ts) => data.waterOffset(ts), texture: (p) => data.texture(p),
      pathTex: (id) => { const info = data.placedTex(id); return info ? (info.path ?? "") : undefined; },
    }, ground, dooText, near);
    return around && !disposed ? judgedHidden(ground, placed, around) : null;
  }, redraw);
  const startHidden = (x: number, y: number) => startPreviewHidden(terrain, objects.specialRects, x, y) || startJudge.hiddenAt(x, y);
  // The first load (viewobjects.ts startFirstLoad) reads the placed files and the types; the editor takes the
  // files and applies its rules on opening (openPlaced), the cycle's first line (firstCycle), and after the
  // first rebuild the doodads' lights (firstBuilt).
  /** The files as read on opening, and the types already taken. False: the view closed meanwhile. */
  const openPlaced = async (df: PlacedFile | null, uf: PlacedFile | null, unread: readonly string[]): Promise<boolean> => {
    dooFile = df;
    savedDoodads = structuredClone(df?.list ?? []);
    unitsFile = uf;
    savedStarts = startLocations(uf?.list ?? []);
    if (kept) {
      const restored = [restorePlaced(df, kept.doodads), restorePlaced(uf, kept.units)];
      if (restored.some(Boolean)) objectsTouched = true;
    }
    // A map's own doodad or destructable data that can't be read may change a type's range: scales stay then.
    scalesKnown = !unread.some((p) => /\.w3[bd]\.json$/i.test(p));
    // The map's own unit data that can't be read may change a type's movement type: heights stay then.
    unitMovesKnown = !unread.some((p) => /\.w3u\.json$/i.test(p));
    // The w3i is read while the snap runs, so the flags are fixed right after it (a slow read left the snapped doodads unfixed for a moment).
    const w3iRead = df && fixesDoodads() ? readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null) : undefined;
    if (df && snapsDoodads()) await snapOnOpen(df);
    if (df && !disposed && fixesDoodads()) await fixOnOpen(df, scalesKnown, false, w3iRead);
    if (disposed) return false;
    // The facings the World Editor reads war3mapUnits.doo with (doodadedit.ts unitAnglesAsOpened), with the
    // doodads' (setting Snap Doodads on Load): not an edit either; the next save writes them.
    // A file of version 7 or 8 too: the World Editor's save writes it as version 13 (unitsversion.ts), so the next save does.
    const anglesFixed = !!uf && unitsFile === uf && snapsDoodads() && unitAnglesAsOpened(partial ? uf.list.filter(inOpenArea) : uf.list) > 0;
    if (uf && unitsFile === uf && (anglesFixed || unitsUpgradeDue(uf))) objectsTouched = unitAnglesUnsaved = true;
    // A doodads file of version 7, 8 or 12 the same (dooversion.ts): not an edit, the next save writes it as 13.
    if (df && dooFile === df && dooUpgradeDue(df)) objectsTouched = true;
    return true;
  };
  /** A doodad without lights of its own whose model has some: the World Editor's save gives them, so the next
   *  save writes the doodads file (dooversion.ts); not an edit, as the version's upgrade on opening. */
  const firstBuilt = async (df: PlacedFile | null) => {
    if (df && dooFile === df && !partial && !objectsTouched && df.list.some(lightless)) {
      const lights = await doodadLights(df);
      if (!disposed && dooFile === df && df.list.some((d) => lightless(d) && !!lights(d as unknown as Record<string, unknown>)?.length)) objectsTouched = true;
    }
  };
  objects.startFirstLoad();
  /** Whether the scale ranges are known: false while the map's own doodad or destructable data can't be read. */
  let scalesKnown = true;
  /** Whether the units' movement types are known: false while the map's own unit data can't be read. */
  let unitMovesKnown = true;
  /** A units file the save gives the World Editor's version 13 (unitsversion.ts): version 7 or 8, and the whole
   *  map loaded (a partial load's save can't change the header the closed subterrains' files are read by). */
  const unitsUpgradeDue = (f: PlacedFile) => !partial && UPGRADED_UNITS_VERSIONS.includes(Number(f.doc.version));
  /** The units file in the World Editor's version, where a save may change it (unitsUpgradeDue); an entry an undo
   *  put back after an earlier save upgraded the file gets the fields too. */
  const upgradeUnits = (f: PlacedFile) => { if (!partial) editorUnitsVersion(f.doc); };
  /** A doodads file the save gives the World Editor's version 13 (dooversion.ts): version 7, 8 or 12, and the
   *  whole map loaded, as unitsUpgradeDue. */
  const dooUpgradeDue = (f: PlacedFile) => !partial && UPGRADED_DOO_VERSIONS.includes(Number(f.doc.version));
  /** The doodads file in the World Editor's version, where a save may change it (dooUpgradeDue); a doodad an
   *  undo put back after an earlier save upgraded the file gets the fields too. */
  const upgradeDoodads = (f: PlacedFile, lights?: DoodadLights) => { if (!partial) editorDooVersion(f.doc, lights); };
  /** The light blocks of the models of the doodads without lights of their own (placedsave.ts doodadLightsOf), in
   *  the art the view draws (as the World Editor's save in its mode): the models as the view loads them. */
  const doodadLightsIn = (list: readonly Placed[]): Promise<DoodadLights> =>
    doodadLightsOf(list, skinOf, (skin, variation) => loader.modelFor(skin, variation).then((gpu) => gpu.model));
  const doodadLights = (f: PlacedFile) => doodadLightsIn(f.list);
  /** Units on the Ground on Save (objheights.ts savedUnitZ; setting terrain.units.groundOnSave): every object of
   *  war3mapUnits.doo goes to the height the World Editor's save writes for it, a ship in water to the surface,
   *  anything else to the ground the editor works out for its type (unitGround: a building on the highest of the
   *  points round it, a unit with sample points on their mean). Not an edit, as the doodads' rules on opening: no
   *  undo step; the save that runs it writes it. One whose type isn't known (no skin; a start location has none,
   *  and goes to the ground) keeps its height, and all do while the map's unit data can't be read. A height within
   *  unitZTolerance of the one wanted is left as it is (0.01; 32 where unitGround has no rule), so a map the World
   *  Editor saved isn't rewritten for rounding. True when one changed. */
  const groundUnitsForSave = (): boolean => {
    if (!unitsFile || !objects.ctx || !unitMovesKnown) return false;
    if (!switchedOn(w3, "terrain.units.groundOnSave", SWITCH_DEFAULTS["terrain.units.groundOnSave"])) return false;
    // A partial load: what lies outside the open subterrains is read-only (the backend refuses its change).
    return groundUnits(unitsFile.list, terrain, skinOf, inOpenArea);
  };
  const snapsDoodads = () => switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]);
  const fixesDoodads = () => switchedOn(w3, "terrain.doodads.fixOnLoad", SWITCH_DEFAULTS["terrain.doodads.fixOnLoad"]);
  // Where placed objects may stand and how they move (placedrules.ts).
  const {
    groundFollowers, groundFor, loadDoodadCells, refreshGroupRings, deleteEntries, fileOf, doodadCells, roomShapes,
    snapOnOpen, fixOnOpen, snapshot, movesOrTurns, repositioned, settleDoodads, poseOf, doodadRules, isDoodadType,
    ruledPose, setPlacement, moveEdits, flagsOf, loadRoomShapes, skinById, crowdedReplacements, editProps, deleteSelected,
    elevRadiusOf, unitRoomKind, openRules, settleMoved,
  } = createPlacedRules(session, {
    pathing, snapsDoodads, fixesDoodads, get scalesKnown() { return scalesKnown; },
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; }, inOpenArea,
    findInstance, onGrid, skinOf, moveSplats, drawnZ, selected: () => selected(),
    get selectObject() { return selectObject; }, drawMarkers, group: () => group(),
    findInstances, get ringOf() { return ringOf; }, pushEdit, get selectedEntries() { return selectedEntries; },
    get clearSelection() { return clearSelection; }, rebuildObjects, get handle() { return handle; },
  });
  // ---- properties: hit points, hero, inventory, drops, … (unitprops.ts) ---------------------
  /** This editor's project: Map Properties of another one (opened meanwhile) isn't its. */
  const listsRoot = w3.workspace.project()?.root ?? "";
  const {
    turnSelection, allPlaced, landed, dropsSlot, propsSlot, selectSameTypes, turnButtons, heightButtons, varsOf, massEdit,
    applyMass, selectMatching, factsOf, loadMapLists, loadSavedLists, changePropsEach, createTableFor, replaceEntries,
    keyEdit, heightCommands, invalidateFacts, invalidateMapLists, knownLists, mapInfoService,
  } = createSelectionEdit(session, {
    listsRoot, skinOf, fileOf, refuseLost, pushEdit,
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; }, rebuildObjects,
    get selectedEntries() { return selectedEntries; }, snapshot, movesOrTurns, repositioned, settleDoodads,
    get handle() { return handle; }, shownInstances, get selectEntries() { return selectEntries; },
    get boxKinds() { return boxKinds; }, groundFor, resetFixedOn, get rotateSelected() { return rotateSelected; }, poseOf,
    doodadRules, buildingCells, isDoodadType, moveBounds, ruledPose, setPlacement, moveEdits, flagsOf, refreshGroupRings,
    loadCells, loadDoodadCells, loadRoomShapes, skinById, onGrid, crowdedReplacements, findInstances, keysToMap,
    VIEW_LOST, stepPosition,
  });

  // ---- copy and paste ----------------------------------------------------------------
  const {
    showAreaPanel, loaderLive, reloadPasteModels, setArea, readTileNames, earlyKeys, tabKeys, placePaste, showPaste,
    pasting, terrainArea, areaPanel, setAreaObjects, selectionToSave, placePrefab,
  } = createClipboard(session, {
    get selectedEntries() { return selectedEntries; }, onGrid, ruledPose, doodadRules, buildingCells, isDoodadType,
    doodadCells, loadDoodadCells, loadCells,
    get clearSelection() { return clearSelection; }, get handle() { return handle; }, commitTerrain,
    get selInfo() { return selInfo; }, ownReady, tryEnsureTile,
    groundFor, preserveHeight, drawnZ,
    get showTab() { return showTab; }, skinOf, ensureTile, inOpenArea, refuseLost,
    getPendingTiles, setPendingTiles, joinPair, syncTileList, settleDoodads, repositioned,
    pushEdit, get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; },
    toolGroups, get showPickTarget() { return showPickTarget; },
    get activeGroup() { return activeGroup; }, turnSelection, deleteEntries,
    get selectEntries() { return selectEntries; }, allPlaced, get activeInst() { return activeInst; },
  });

  const onContextRestored = () => {
    // The models came from a loader on the lost context: a new loader loads them again (the renderer emptied
    // the batches, the sky and the previews), each through the load that made it first.
    loader.dispose();
    loader = makeLoader();
    applyTextureLimit();
    loader.live = loaderLive;
    missingListed = -1;
    terrainModels.foliageStale();
    void replanCliffs();
    void replanFoliage();
    void rebuildObjects();
    void light.showSkyChoice();
    reloadPasteModels();
    redrawGhost();
  };

  /** "Face point": the selection turns toward the pointer until a click (apply) or Esc. */
  let facing: { entries: Placed[]; before: Pose[] } | null = null;
  const startFacing = () => {
    // A building keeps its facing, as under the turn keys (rotateSelected): the World Editor's Ctrl+drag turns a
    // peasant toward the pointer, never a farm (we-compare building-face-*, branch we-terrain-items).
    const entries = selectedEntries().filter((e) => isDoodadType(e.id) || !buildingCells.get(e.id));
    if (!editable || !entries.length) return;
    facing = { entries, before: entries.map(poseOf) };
    modeHint.textContent = "Facing the pointer: click to apply · Esc to cancel";
    keysToMap();
  };
  const faceToward = (g: Vec3) => {
    facing!.entries.forEach((p, i) => {
      // Turned from where it was before: a doodad whose turn puts it on another grid point doesn't wander.
      const [x, y] = facing!.before[i].position;
      const at = ruledPose(p.id, x, y, Math.atan2(g[1] - y, g[0] - x));
      const to = landed(facing!.before[i], at.x, at.y, p.id);
      setPlacement(p, to.position, at.angle, to.flags);
    });
    refreshGroupRings();
  };
  const endFacing = (apply: boolean) => {
    const f = facing;
    if (!f) return;
    facing = null;
    modeHint.textContent = "";
    if (apply) moveEdits(f.entries, f.before);
    // Given up: as before, the fixed-height flag too (a turn that put a doodad on another grid point cleared it).
    else putBack(f.entries, f.before, { setPlacement, refreshRings: refreshGroupRings });
  };
  const modeHint = h("span.terrain-place-hint");

  const rotateSelected = (deg: number) => {
    // A building (a unit type with a pathing texture) keeps its facing: the World Editor's turn keys leave a
    // farm, a town hall, a gold mine and a tavern at 270 while a peasant beside them turns (we-compare
    // building-turn-*, nudge-keys-we, branch we-compare-9).
    const entries = selectedEntries().filter((e) => isDoodadType(e.id) || !buildingCells.get(e.id));
    if (!entries.length) return;
    const before = entries.map(poseOf);
    const rules = doodadRules();
    entries.forEach((e, i) => {
      // A doodad that turns only by quarters turns a quarter (doodadedit.ts doodadTurn).
      const turned = isDoodadType(e.id) ? doodadTurn(rules, e.id, e.angle, (deg * Math.PI) / 180) : e.angle + (deg * Math.PI) / 180;
      const at = ruledPose(e.id, e.position[0], e.position[1], turned);
      const to = landed(before[i], at.x, at.y, e.id);
      setPlacement(e, to.position, at.angle, to.flags);
    });
    // A doodad that turns only by quarters stays as it was: no step.
    if (entries.every((e, i) => JSON.stringify(poseOf(e)) === JSON.stringify(before[i]))) return;
    moveEdits(entries, before);
  };
  let pathingData: Promise<PathingData> | null = null;
  /** The footprints of the game's and the map's types, read once (until the object data changes). */
  function pathing(): Promise<PathingData> { return (pathingData ??= loadPathingData(w3, (p) => readFile(w3, doc, p), (id) => objects.ctx?.bases.get(id))); }

  // ---- selection --------------------------------------------------------------
  const {
    showEntries, selectObject, selectEntries, clearSelection, ringOf, selectedEntries, boxKinds, selInfo, reselect,
    selectBar, side, pickRadius, pickAt, openObject, objectsInBox, selectionRefs,
    selected, group, lastSelected, hasSelection, areaMode, withObjects, selectSingle, refreshCycleLine,
    setPendingSel, takePendingSel,
  } = createSelection(session, {
    inOpenArea, cycleText, ownerName, dropsSlot, editProps, propsSlot, selectSameTypes,
    get viewSelection() { return viewSelection; }, keysToMap,
    get selectInPalette() { return selectInPalette; }, faceKey, startFacing, turnButtons, heightButtons, deleteSelected,
    withAreaKey, pathing, moveTypeOf, flagsOf, findInstances, get look() { return look; },
    varsOf, massEdit, applyMass, skinOf, groundFor, pushEdit,
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; }, rebuildObjects,
    allPlaced, shownInstances, groundFacts, cliffInfo, foliageInfo, texInfo, texHeading, texList, markerList, problems,
    get dragHint() { return dragHint; }, get dragHintText() { return dragHintText; }, setArea, setAreaObjects,
    modeHint, selectMatching,
  });
  // ---- tool groups of other extensions ("w3.terrain") --------------------------
  /** wpm bytes (header + cells): applies every group's pathing filter. */
  const filterPathing = (wpm: Uint8Array) => {
    const v = new DataView(wpm.buffer, wpm.byteOffset);
    for (const g of groupInsts.values()) g.filterPathing?.(wpm.subarray(16), v.getUint32(8, true), v.getUint32(12, true));
  };
  /** File each created entry goes to (set by objects.create). */
  const entryFile = new WeakMap<Placed, PlacedFile>();
  /** Edits a JSON-backed map file in either project form; `change` returning false skips the write. */
  const editDoc = (name: string, change: (d: Record<string, unknown>) => void | boolean) => editMapDoc(w3, name, change);
  // Map Size and Camera Bounds (resizeflow.ts).
  const { resizeMap, resizeLocked, resizeRemovals } = createResizeFlow(session, {
    dirty: isDirty, save: () => editorApi.save?.(), record: () => record, editorOf, rebuildEditor,
    setSuperseded: (on) => { superseded = on; }, loadBorder, loadCells, buildingCells, pathingData: () => pathingData,
    flagsOf, upgradeUnits, upgradeDoodads, cliffGroundOf, filterPathing, editDoc,
  });
  /** Set when a resize starts writing the map's files: from then on this editor holds the old map, and is made
   *  again on the new one in its tab (resizeLocked, inplace.ts; record.supersede for Map Size's undo and redo). It
   *  saves nothing, takes no destructable flags or file changes and derives nothing meanwhile: a save of its old terrain landing among the resize's writes put the old size back
   *  over the new one (on a split terrain the resize then failed on the pathing overrides' size and was rolled back;
   *  on a flat one the terrain stayed old under a resized w3i). */
  let superseded = false;
  const SUPERSEDED = "The map is being resized: this terrain editor is made again on the new size, then saves.";
  /** The view's far and near clipping (the World Editor's own when the map opens): the renderer's far plane. */
  const viewClipping = new ViewClipping();
  const clipChanged = () => { renderer.farZ = viewClipping.current().farZ; redraw(); };
  /** The distance Ctrl and the wheel move: the render distance while it is on, else the far clipping. */
  const viewLimit = new ViewLimit(w3.settings, viewClipping, renderer, clipChanged, () => redraw());
  const {
    handle, invalidateOccupancy, redrawGhost, isFreeView, tabShapes, labels,
  } = createEditorHandle(session, {
    LAYOUT_JSON, resizeMap, resizeRemovals, get kept() { return kept; }, viewClipping, clipChanged, undo, redo,
    liveCliffs, commitTerrain, tilesetList, reloadLighting, pushEdit, changeTileList, editDoc, cliffGroundOf,
    replanCliffs, refloat, ownReady, ensureTile, removeTiles, removeUnusedTiles, tileThumbById, tileThumb, doodadCells,
    elevRadiusOf, isDoodadType, loadDoodadCells, inOpenArea, groundFor, get startGold() { return startGold; },
    repositioned, entryFile, loadCells, onGrid, loadRoomShapes, unitRoomKind, crowdedReplacements, ruledPose, doodadRules,
    openRules, doodadLightsIn,
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; }, rebuildObjects,
    settleDoodads, fileOf, get groupCycle() { return randomCycle.groupCycle; }, pickRadius,
    get randomGroups() { return randomCycle.randomGroups; }, drawnZ, pathing,
    claimDefaultCliffType, addCliffType, removeCliffType,
    drawTabShapes: () => drawTabShapes(), labelLayer, closedLabels, subterrainLabels: () => subterrainLabels(),
    filterPathing, keysToMap, cycleRandomGroups,
  });
  const viewKey = `${w3.workspace.project()?.root}|${doc.path}`;
  const carried = host.lastView?.key === viewKey ? host.lastView : null;
  /** Set once the editor is closed: a load that ends afterwards selects nothing. */
  let disposed = false;
  // The camera the editor closed with while the project stayed open (a reopen after a file changed, a mode switch),
  // else the one the tab was last open with (its viewState, kept per project across sessions and project closes):
  // the stored one can be older than the closing view while the project is open.
  const remembered = cameraOf(doc.viewState);
  if (carried) handle.setView(carried.view);
  else if (remembered) handle.setView(remembered);
  // The objects selected when it last closed, once they are loaded, unless something was selected meanwhile.
  if (carried?.selection.length) {
    void objects.firstLoad.then(() => {
      if (disposed || hasSelection()) return;
      if (reselect(carried.selection)) redraw();
    }, () => {});
  }
  const tabsEl = h("div.terrain-tabs");
  /** The hint for the left button's drag in the Select tab's mode, naming the area key in effect. */
  const dragHintText = () => (areaMode() ? "Drag: select an area" : `Drag: select box${withAreaKey(" · Hold {key} and drag: select an area")}`);
  const dragHint = h("span", {}, dragHintText());
  /** The camera's mouse buttons, named as they are bound now. */
  const cameraHint = h("span", {}, cameraHelp());
  const builtinBar = selectBar();
  const groupBar = h("div.model-toolbar.terrain-tools", {}, builtinBar);
  /** The active tab: null = the built-in tools. */
  let activeGroup: string | null = null;
  /** The tab open before the last switch away from a tab: where Space goes back to from the Select tab. */
  let lastTab: string | null = null;
  const activeInst = () => (activeGroup ? groupInsts.get(activeGroup) ?? null : null);
  const showTab = (id: string | null) => {
    if (id === activeGroup) return;
    setArea(null);
    activeInst()?.deactivate?.();
    if (activeGroup !== null) lastTab = activeGroup;
    activeGroup = id;
    const inst = activeInst();
    groupBar.replaceChildren(inst ? inst.toolbar : builtinBar);
    renderer.setBrush(null);
    inst?.activate?.();
    renderTabs();
    layersAfterTab();
    syncViewControls();
    redraw();
  };
  const renderTabs = () => {
    // The tab's keys in its tooltip (tabkeys.ts: the World Editor's palette keys by default).
    const keysOf = (id: string | null) => (id === null ? [SELECT_TOGGLE_COMMAND] : Object.keys(TAB_COMMANDS).filter((c) => TAB_COMMANDS[c] === id))
      .map((c) => w3.keybindings.labelFor(c)).filter((k): k is string => !!k);
    const tab = (id: string | null, title: string) => {
      const keys = keysOf(id);
      return h(`button.terrain-tab${id === activeGroup ? ".on" : ""}`, { onclick: () => showTab(id), ...(keys.length ? { title: `${title} (${keys.join(", ")})` } : {}) }, title);
    };
    tabsEl.replaceChildren(tab(null, "Select"), ...toolGroups.all().filter((g) => groupInsts.has(g.id) && !g.hidden).map((g) => tab(g.id, g.title)),
      h("span.terrain-tabs-gap"),
      h("button", { title: "Undo (Ctrl+Z)", onclick: undo }, "↶"),
      h("button", { title: "Redo (Ctrl+Y)", onclick: redo }, "↷"));
  };
  const syncGroups = () => {
    const wanted = new Set(toolGroups.all().map((g) => g.id));
    for (const [id, inst] of groupInsts) {
      if (wanted.has(id)) continue;
      if (activeGroup === id) showTab(null);
      inst.dispose?.();
      groupInsts.delete(id);
    }
    for (const g of toolGroups.all()) {
      if (groupInsts.has(g.id)) continue;
      try { groupInsts.set(g.id, g.create(handle)); } catch (e) { w3.window.showError(`${g.title}: ${(e as Error).message ?? e}`); }
    }
    renderTabs();
  };
  const stopGroups = toolGroups.onChange(syncGroups);
  // A point pick for another module (trigger parameters): banner, click on the ground, Esc cancels.
  const pickBanner = h("div.terrain-pick-banner", { hidden: true });
  el.append(pickBanner);
  const syncPick = () => {
    const p = toolGroups.picking;
    pickBanner.hidden = !p;
    if (p) pickBanner.replaceChildren(h("span", {}, p.prompt), h("span.muted", {}, " · Esc to cancel"),
      h("button", { onclick: () => toolGroups.picking?.finish(undefined) }, "Cancel"));
  };
  syncPick();
  const stopPick = toolGroups.onChange(syncPick);
  /** TerrainService.placedObjects: a list not loaded yet (or unreadable) is null, so its user reads the saved file. */
  const live = () => ({ units: unitsFile?.list ?? null, doodads: dooFile?.list ?? null });
  /** While picking objects: the accepted placement nearest to a ground point, if close enough. */
  const pickTarget = (g: [number, number, number] | null): Placed | null => {
    const o = toolGroups.picking?.objects;
    if (!o || !g) return null;
    const list = (o.file === "units" ? unitsFile?.list : dooFile?.list) ?? [];
    let best: Placed | null = null, bestD = o.radius ?? 128;
    for (const e of list) {
      const d = Math.hypot(e.position[0] - g[0], e.position[1] - g[1]);
      if (d <= bestD && o.accept(e)) { best = e; bestD = d; }
    }
    return best;
  };
  let pickRing = false;
  const showPickTarget = (t: Placed | null) => {
    if (!t && !pickRing) return;
    pickRing = !!t;
    renderer.setBrush(t ? { x: t.position[0], y: t.position[1], r: 64, rgb: [255, 217, 51] } : null);
    redraw();
  };
  // However the pick ends (click, Esc, Cancel, another pick), the ring goes.
  const stopPickRing = toolGroups.onChange(() => { if (!toolGroups.picking) showPickTarget(null); });
  toolGroups.livePlacements = live;
  toolGroups.liveLists = liveLists;
  /** The Item Drops tab's view of this editor: its objects' drops, changed as the Selection panel changes them. */
  const dropSource: DropsSource = {
    root: w3.workspace.project()?.root ?? "",
    droppers: async () => {
      await objects.objectsPlaced;
      const entries = [...(unitsFile?.list ?? []), ...(dooFile?.list ?? [])].filter((e) => "itemSets" in e && e.id !== "sloc");
      const [items] = await Promise.all([factsOf(entries), loadMapLists()]);
      return items.filter((it) => fieldsFor(it.entry, it.facts).includes("drops")).map((it) => ({ ...it, kind: it.facts.kind }));
    },
    tables: () => loadMapLists().then((l) => ({ list: l.tables, live: !!l.tablesLive })),
    starts: () => (unitsFile?.list ?? []).filter((e) => e.id === "sloc").map((e) => [e.position[0], e.position[1]] as [number, number]),
    save: async () => {
      if (disposed) return;
      // The tab shows Map Properties' item tables with their unsaved changes: one Ctrl+S saves those too. Decided
      // before the terrain's save (which reads the saved lists anew), Map Properties saved after it.
      const [svc, saved] = await Promise.all([mapInfoService(), loadSavedLists().catch(() => null)]);
      if (disposed) return;
      const live = svc?.liveItemTables(listsRoot) ?? null;
      const tablesToo = !!live && w3.editors.isDirty(MAP_INFO_DOC) && itemTablesDiffer(live, saved?.tables ?? null);
      await w3.editors.save(doc.path);
      // Another project opened meanwhile: its Map Properties isn't this tab's.
      if (tablesToo && w3.workspace.project()?.root === listsRoot) await w3.editors.save(MAP_INFO_DOC);
    },
    setDrops: (changes) => {
      const lists = knownLists();
      return changePropsEach(changes.map((c) => ({ entry: c.entry, facts: c.facts, change: { field: "drops", value: c.drops as Drops } })),
        { tables: lists?.tables?.map((t) => t.number), regions: lists?.regions.map((r) => r.index) });
    },
    show: async (entries) => {
      await w3.editors.open(doc.path, "w3.terrainViewer");
      if (disposed || !entries.length) return;
      const [cx, cy] = centreOf(entries.map((p) => p.position));
      // Close enough to see a camp, and all of what's shown when it's spread out.
      const span = Math.max(0, ...entries.map((p) => Math.hypot(p.position[0] - cx, p.position[1] - cy)));
      renderer.distance = Math.max(900, Math.min(renderer.distance, 1600, 900 + span * 2));
      renderer.target = [cx, cy, cameraGroundAt(terrain, cx, cy)];
      selectEntries(entries.filter((p) => fileOf(p)));
      redraw();
      keysToMap();
    },
    selection: () => selectedEntries(),
    undo: () => undo(),
    redo: () => redo(),
    createItemTable: async (entries) => {
      const [items, lists] = await Promise.all([factsOf([...entries]), loadMapLists()]);
      const ctx: PropContext = { tables: lists.tables?.map((t) => t.number), regions: lists.regions.map((r) => r.index), groups: lists.groups ?? undefined };
      await createTableFor(items, lists, ctx, () => entries.every((p) => fileOf(p)), (m) => void w3.window.showWarning(m));
    },
    ownerName,
  };
  const look = (x: number, y: number, ref?: PlacedRef) => {
    renderer.target = [x, y, cameraGroundAt(terrain, x, y)];
    // Normal selection (side panel, keys); no undo step, nothing dirty. Models may still be
    // loading: then it waits for the end of rebuildObjects.
    if (ref) { setPendingSel(null); if (!trySelect(ref)) setPendingSel(ref); }
    redraw();
  };
  function trySelect(ref: PlacedRef): boolean {
    const insts = allInstances().map((s) => s.inst).filter((i) => i.pick?.placed);
    const at = matchPlaced(insts.map((i) => i.pick!.placed as unknown as PlacedLike), ref);
    if (at < 0) return false;
    endFacing(false);
    selectSingle(insts[at]);
    return true;
  }
  // Reset Texture Variations, Reset Height Field, Adjust Cliff Levels and the Replace commands (wholemapcmds.ts).
  const { resetGround, wholeGroundCmds, heightMapCmds, replaceTypes } = createWholeMapCommands(session, {
    commitTerrain, readTileNames, handle, ownReady, tryEnsureTile, selectedEntries, replaceEntries, keysToMap,
  });
  if (toolGroups.pendingLook) { const [px, py, pref] = toolGroups.pendingLook; toolGroups.pendingLook = null; requestAnimationFrame(() => look(px, py, pref)); }
  if (editable) queueMicrotask(syncGroups);

  // ---- View commands: View Selection, View Entire Map, Select In Tool Palette, grids and layers -----------
  const {
    viewSyncs, syncViewControls, layersAfterTab, layersAfterBorder, refreshLayersSoon, viewState, toggleLayer,
    greyTip, FORCED_NOTE, showLightRanges, showDropRings, showAcquireRings, setCameraCorners, drawTabShapes,
    viewSelection, selectInPalette, keyTitle, gameViewBox, toggleGroup, terrainSelect, layerToggle, toggle,
    switchBox, gridSelect, layerBusy, viewEntireMap, withKey, applyView, groundUnder, maxDistance, zoomView,
    settleLayers, regionsNow, viewCommands, stopCampSetting, shownNow, subterrainLabels, disposeLayers, analysisLegend, diffLegend, replayLegend, cinematicStrip, cinematicOverlay,
  } = createViewControl(session, {
    lightOn, gameViewOn,
    markerBoxes, isFreeView, viewClipping, clipChanged, selectedEntries, fileOf,
    terrainArea, groupInsts, showTab, handle, get activeGroup() { return activeGroup; },
    minimapPanelSoon: (ms) => minimapPanelSoon(ms), artMode, factsOf,
    labels, labelLayer, closedLabels,
    replanFoliage, shadowsOf, showShadowObjects, gameBadge, applyLight,
    clearSelection, tabShapes, get ready() { return ready; }, cycleRandomGroups, earlyKeys, tabKeys,
    get lateKeys() { return lateKeys; }, activeInst, refuseLost, deleteEntries, skySelect, viewShadows,
    get minimapPanel() { return minimapPanel; }, foliageState, keysToMap,
  });

  // ---- Minimap panel, Export Minimap's source and the screenshot (pictures.ts) ---------------------------
  const {
    minimapPanel, minimapShown, settleMinimapPanel, takeScreenshot, exportSource, disposeMinimap,
    minimapPanelSoon, minimapOutline, minimapSetting,
  } = createPictures(session, {
    viewSyncs,
    get ready() { return ready; }, handle, regionsNow, factsOf, artSettled, labels, closedLabels,
    subterrainLabels,
  });
  const lightingLabel = h("label.model-toggle", keyTitle("The map's day and night lighting; off: an even light", "w3.terrain.toggleLighting"), lightBox, " Lighting");
  greyTip(lightingLabel, () => (gameViewOn() ? FORCED_NOTE : null));
  greyTip(lightSelect, () => (gameViewOn() ? FORCED_NOTE : null));
  el.append(h("div.model-viewer", {},
    h("div.model-main", {},
      h("div.model-toolbar", {},
        h("label.model-toggle", keyTitle("Game view: the map lit and fogged as the game shows it, without regions, cameras, start locations, pathing or grids", "w3.terrain.toggleGameView"), gameViewBox, " Game view"),
        h("div.model-toggle-groups", {}, toggleGroup("View", "What is drawn",
          terrainSelect,
          layerToggle("Foliage", "The ground's grass, weeds and small stones, by tile type (HD and the 3.0 art; how much: the setting terrain.foliage.density)", "foliage", "w3.terrain.toggleFoliage"),
          layerToggle("Doodads", "Doodads and destructables", "doodads", "w3.terrain.toggleDoodads"),
          layerToggle("Units", "Units, items and start locations", "units", "w3.terrain.toggleUnits"),
          layerToggle("Water", "Water and the shoreline's waves", "water", "w3.terrain.toggleWater"),
          layerToggle("Blight", "Blighted ground (off: the ground's own tiles)", "blight", "w3.terrain.toggleBlight"),
          layerToggle("Cliffs", "Cliffs (off: the ground alone)", "cliffs", "w3.terrain.toggleCliffs"),
          layerToggle("Effects", "Effects: the particles and ribbons of placed models", "effects", "w3.terrain.toggleEffects"),
          toggle("Animate", () => w3.settings.get<boolean>("terrain.animate", true) !== false, (v) => void w3.settings.set("terrain.animate", v), false, keyTitle("Placed objects play their Stand animation (off: they stand still)", "w3.terrain.toggleAnimate")),
          lightingLabel, lightSelect,
          toggle("Fog", () => w3.settings.get<boolean>("terrain.fog", false) === true, (v) => { void w3.settings.set("terrain.fog", v); }, () => shownNow().fog, keyTitle("Fog Effects: the map's fog", "w3.terrain.toggleFogEffects")),
          toggle("Weather", () => w3.settings.get<boolean>("terrain.weather", true) !== false, (v) => { void w3.settings.set("terrain.weather", v); }, () => shownNow().weather, keyTitle("The map's weather", "w3.terrain.toggleWeather")),
          switchBox("Shadows", "View > Shadows: the map's shadow map (war3map.shd, with unsaved edits predicted), buildings' and trees' shadows, units' shadows", "terrain.shadows.visible", true, true),
          skySelect,
          toggle("Boundary", showBoundary, (v) => void w3.settings.set("terrain.boundary", v), false, keyTitle("Darken the part of the map past the playable area", "w3.terrain.toggleBoundary")),
          toggle("Minimap", minimapShown, (v) => void w3.settings.set("terrain.minimap.panel", v), false, keyTitle("The minimap in the view's corner: click or drag on it to move the view there", "w3.terrain.toggleMinimap"))),
        toggleGroup("Overlays", "The editor's marks over the map",
          gridSelect,
          layerToggle("Height map", "Colours the ground by height, with a line at every 32 units", "heights", "w3.terrain.toggleHeightMap"),
          layerToggle("Ground pathing", "Pathing - Ground: magenta where nothing walks, blue where nothing can be built", "pathing", "w3.terrain.toggleGroundPathing"),
          layerToggle("Naval pathing", "Where ships can't sail: light red over land, brown past the playable map; water clear, shallow or deep", "naval", "w3.terrain.toggleNavalPathing"),
          layerToggle("Regions", "The map's regions, in their colours", "regions", "w3.terrain.toggleRegions"),
          layerToggle("Camera objects", "The map's cameras: a camera with an arrow to its target", "cameras", "w3.terrain.toggleCameraObjects"),
          layerToggle("Light ranges", "How far the lights of placed objects reach: a ring in each light's colour, wider the brighter it is (pulsing with an animated light), and a green disc at the light, as the World Editor draws it", "lightRanges", "w3.terrain.toggleLightRanges"),
          layerToggle("Camera bounds", "Camera Bounds: a line round the map's camera bounds, where the game's camera can go", "cameraBounds", "w3.terrain.toggleCameraBounds"),
          layerToggle("Info", "Info Display: the start locations, and a white ring round each unit that drops items", "info", "w3.terrain.toggleInfoDisplay"),
          layerToggle("Acquire ranges", "How far each creep acquires targets, which is where it wakes up and attacks: a red ring round every Neutral Hostile unit (its type's range, Camp's 200 or its own)", "acquireRanges", "w3.terrain.toggleAcquireRanges"),
          ...(openState ? [layerToggle("Subterrains", "The split terrain's subterrains: their rectangles (where the files a corner or object is saved in change) and names, closed ones too", "subterrains", "w3.terrain.toggleSubterrains")] : []),
          layerBusy),
        toggleGroup("Analysis", "Coloured layers over the map, one at a time, each with a legend: where doodads stand, where nothing walks, how far a start location is",
          layerToggle("Doodad density", "Doodads and destructables per 128 x 128 units, on a colour scale", "analysisDensity", "w3.terrain.toggleDoodadDensity"),
          layerToggle("Blocked pathing", "The share of cells nothing walks on, per 128 x 128 units, on a colour scale", "analysisBlocked", "w3.terrain.toggleBlockedPathing"),
          layerToggle("Start distance", "Walking distance from the nearest start location, with each gold mine's gold and each creep camp's total level marked", "analysisDistance", "w3.terrain.toggleStartDistance"),
          layerToggle("Replay orders", "The orders of the replay opened with Replay: Open…, per player in their colour, with a time scrubber and a heat map: orders given, not where units were", "replayOrders", "w3.terrain.toggleReplayOrders")),
        ...(editable ? [toggleGroup("Behaviour", "How edits behave",
          switchBox("Water limits", "Enforce Water Height Limits: an edit that would push water past the game's lowest or highest water height is refused, not cut off", "terrain.enforceWaterLimits", SWITCH_DEFAULTS["terrain.enforceWaterLimits"]),
          switchBox("Keep pasted height", "Preserve Copied Object Height: pasted doodads with a fixed height keep their height over the ground; with it off they all sit on the ground", "terrain.preserveCopiedHeight", SWITCH_DEFAULTS["terrain.preserveCopiedHeight"]),
          switchBox("Reset fixed heights", "Reset Fixed Object Heights (Ctrl+Shift+H): a doodad with a height of its own that is moved lands on the ground and follows it again; with it off the doodad keeps its height", "terrain.resetFixedHeights", SWITCH_DEFAULTS["terrain.resetFixedHeights"]),
          switchBox("Enforce camera bounds", "Enforce Camera Bounds: the Cameras tab makes no camera from a view outside the map's camera bounds", "terrain.enforceCameraBounds", SWITCH_DEFAULTS["terrain.enforceCameraBounds"]))] : [])),
        h("button", { title: "Reset camera", onclick: () => { resetCamera(); keysToMap(); } }, "⟲"),
        h("button", { title: "View Entire Map", onclick: () => { viewEntireMap(); keysToMap(); } }, "⛶"),
        h("button", { title: "View Selection", onclick: () => { const why = viewSelection(); if (why) void w3.window.showInfo(why); keysToMap(); } }, "◎"),
        // One line, cut off where the room ends; the whole text is its tooltip.
        h("span.muted.terrain-view-hint", { onmouseenter: (e: Event) => { const el = e.currentTarget as HTMLElement; el.title = el.textContent ?? ""; } }, dragHint, cameraHint)),
      ...(editable ? [tabsEl, groupBar] : lockedText ? [h("div.terrain-locked", { role: "status" }, lockedText)] : []),
      h("div.model-stage", {}, canvas, labelLayer, analysisLegend, diffLegend, replayLegend, cinematicOverlay, cinematicStrip, gameBadge, fpsBadge, partialBadge, minimapPanel.el, glLoss.element)),
    side));
  // Keys bound under terrainFocus are the map's while it has the keyboard (Ctrl+R: Regions, not Reload Window): the
  // workbench leaves them to the keydown handler below.
  canvas.dataset.keyContext = "terrainFocus";
  // Tooltips name the keys the commands have now.
  const stopKeyTitles = w3.keybindings.onDidChange(() => {
    for (const n of el.querySelectorAll<HTMLElement>("[data-key-command]")) {
      // A greyed item shows its note; the new key goes back with its own tooltip.
      const title = withKey(n.dataset.keyTitle ?? "", n.dataset.keyCommand ?? "");
      if (n.dataset.was !== undefined) n.dataset.was = title; else n.title = title;
    }
    dragHint.textContent = dragHintText();
    cameraHint.textContent = cameraHelp();
  });
  applyView();

  // ---- camera ------------------------------------------------------------------
  const {
    lateKeys, resetCamera, disposeInput, busy: inputBusy,
  } = createViewInput(session, {
    selectedEntries, poseOf, isFreeView, handle, groundUnder, maxDistance, moveBounds, ruledPose,
    landed, setPlacement, refreshGroupRings, keysToMap, toolGroups, groundAt, pickTarget, showPickTarget,
    pasting, placePaste, activeInst,
    get facing() { return facing; }, endFacing, get activeGroup() { return activeGroup; },
    areaMode, setArea, startFacing,
    faceToward, pickRadius, showPaste, withObjects, pickAt, redo, undo, showTab, clearSelection,
    get lastTab() { return lastTab; }, groupInsts, selectEntries, lastSelected,
    findInstance, openObject, deleteSelected, byKey, keyEdit, zoomView, viewLimit,
    earlyKeys, tabKeys, terrainArea, showAreaPanel, moveEdits, objectsInBox,
  });

  /** Names over the map: HTML over the canvas, placed again whenever the view is drawn. */
  const placeLabels = () => {
    for (const { el, x, y } of [...labels(), ...closedLabels, ...subterrainLabels()]) {
      placeLabel(el, renderer.project([x, y, renderer.groundHeight(x, y)]));
    }
  };
  // Static scene: draw only when something changed (or the size did).
  let raf = 0, lastSize = "", lastFrame = 0;
  // While models and textures stream in, each one asks for a frame, and drawing thousands of
  // objects every frame took time the loading needed (GoldRush: about 2 s of 7). Frames asked
  // for by the load (loadRedraw) and by animation then come a few times a second; a change
  // someone makes (the camera, an edit, a panel, a command: redraw) is drawn at once.
  const tick = (now: number) => {
    const size = `${canvas.clientWidth}x${canvas.clientHeight}`;
    const loading = loader.busy || artLoads.size > 0;
    const byItself = loadDirty || renderer.animating;
    const due = dirty || size !== lastSize || (byItself && !(loading && now - lastFrame < LOADING_FRAME_MS));
    // Particle effects move by themselves: then every frame is drawn.
    if (canvas.clientWidth > 0 && due && !glLoss.dead) {
      refreshStartPreviews();
      // Drawn only because time moved on (no change asked for, nor loaded, nor resized): a far view may keep
      // some pictures of the last frame (farview.ts).
      renderer.render(!dirty && !loadDirty && size === lastSize);
      placeLabels();
      minimapOutline();
      dirty = loadDirty = false;
      frameMeter.record(performance.now());
      lastSize = size;
      lastFrame = now;
    }
    // Textures as large as the last frame showed them.
    if (!glLoss.dead) loader.view.look(renderer.seenSizes, now);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  // Saving, the files derived from what is saved, and changes from outside taken in place (saveflow.ts).
  const {
    updateDerived, reloadFile, saveNow,
  } = createSaveFlow(session, {
    minimapStale, openedBy, get record() { return record; },
    invalidateOccupancy, at, isDirty, clearHistory, mark, reloadLighting, syncTileList,
    get savedW3e() { return savedW3e; }, set savedW3e(v) { savedW3e = v; }, viewShadows, notifyGroups, replanCliffs,
    minimapPanelSoon, selectionRefs,
    get savedDoodads() { return savedDoodads; }, set savedDoodads(v) { savedDoodads = v; },
    get objectsTouched() { return objectsTouched; }, set objectsTouched(v) { objectsTouched = v; },
    get unitAnglesUnsaved() { return unitAnglesUnsaved; }, set unitAnglesUnsaved(v) { unitAnglesUnsaved = v; },
    dooUpgradeDue, snapsDoodads, snapOnOpen, fixesDoodads, fixOnOpen, get scalesKnown() { return scalesKnown; },
    get savedStarts() { return savedStarts; }, set savedStarts(v) { savedStarts = v; }, inOpenArea, unitsUpgradeDue,
    hasSelection, clearSelection, rebuildObjects, reselect,
    groupInsts, refreshLayersSoon, get superseded() { return superseded; }, onObjectFile, onLightFile, onShadowFile,
    objectReload, SUPERSEDED, settleMoved, ownReady, groundUnitsForSave, lostViews, removeUnusedTiles, doodadLights,
    cliffGroundOf, upgradeUnits, upgradeDoodads, editDoc, rebuilding, rebuildSoon,
  });

  const ready = () => Promise.all([objects.objectsPlaced.catch(() => {}), objectReload.settled()]).then(() => {});
  /** The view at rest: the objects placed and reloaded after saves, the models and textures asked for loaded, and a
   *  frame drawn with no change left to draw (a view that can't draw, hidden or lost, doesn't hold it up). */
  const settleView = async () => {
    await viewWork.idle();
    await ready();
    await settleLayers();
    await settleFoliage();
    await loader.settled();
    await artSettled();
    await settleMinimapPanel();
    // A frame, or a tenth of a second where the browser holds frames back.
    const frame = () => new Promise<void>((done) => {
      const timer = setTimeout(done, 100);
      requestAnimationFrame(() => { clearTimeout(timer); done(); });
    });
    const drawing = () => !disposed && !glLoss.dead &&!document.hidden && canvas.clientWidth > 0;
    // Five seconds of frames at most: a redraw asked for every frame (edge scrolling) never ends by itself.
    for (let i = 0; i < 300 && dirty && drawing(); i++) await frame();
    // What that frame shows, sharp, and drawn so.
    if (drawing()) {
      await loader.view.sharp(renderer.seenSizes);
      for (let i = 0; i < 300 && (dirty || loadDirty) && drawing(); i++) await frame();
    }
    // The drawn frame on screen: one frame later it has been shown.
    if (drawing()) await frame();
  };
  const stopEditorReg = toolGroups.registerEditor(doc.path, {
    look, resetVariations: resetGround, wholeMapGround: wholeGroundCmds, heightMap: heightMapCmds, settleView,
    viewCommands, heightCommands, replaceTypes,
    prefabs: { selection: selectionToSave, place: placePrefab, tileNames: readTileNames },
    ...(editable && projectObjects ? { dropSource } : {}),
  });
  /** Set once this editor is handed to the workbench (resolve returned): before that its tab has no editor to save,
   *  so a save asked for while it opens would be lost (followFlags). */
  let handed = false;
  const record: OpenedEditor = {
    root: w3.workspace.project()?.root ?? "",
    handle, ready, screenshot: takeScreenshot,
    missingTextures: () => [...loader.missing].map(([texture, error]) => ({ texture, error, ids: [...new Set(textureUsers(texture).map((p) => p.id))] })),
    locked: lockedText, partial, resizeHeld: resizeLocked,
    supersede: async () => {
      const was = superseded;
      superseded = true;
      // A save of it still running ends first (the save queue: this one is refused when its turn comes).
      await editorApi.save?.().catch(() => {});
      return () => { if (!disposed) superseded = was; };
    },
    roomProblems: async () => {
      const { unread } = await pathing();
      return [...(projectObjects ? unreadPlaced(w3, dooFile, unitsFile) : []), ...ROOM_SOURCES.flatMap((n) => unread.get(n) ?? [])];
    },
    // Tools change the files: what's open is the result already.
    derive: async (from) => {
      await ready();
      // Being resized: the derived files are the resize's, made from the new terrain.
      if (superseded) return;
      // Doodads that couldn't be read aren't none: pathing without them would be written over a good one.
      const unread = projectObjects && !dooFile ? unreadPlaced(w3, dooFile, unitsFile) : [];
      if (unread.length) throw new Error(`${unread.join("; ")}. Pathing, shadows and the minimap were left as they are.`);
      minimapStale.set();
      // With unsaved edits in the editor, what's made has them: not what the files hold.
      const unsaved = isDirty();
      await updateDerived(dooFile?.list ?? [], from?.terrain ?? terrain, from?.doodads ?? dooFile?.list ?? [], terrain, minimapStale.take(), unsaved);
    },
    minimapSource: exportSource,
    followFlags: async (follow) => {
      // Still opening (or its open failed): the file is the caller's to write, and an editor still opening reads it
      // again once it's there (the workbench's missed saves). The workbench sets the tab's editor right after resolve
      // returns: a macrotask later it has it, so the save below reaches it.
      if (!handed) return false;
      await new Promise((done) => setTimeout(done, 0));
      // Its objects still being read (a big map, a slow disk) don't hold the script's queue, which other work waits
      // on: past a moment the file is the caller's too, and the editor takes it when its objects are in.
      let timer = 0;
      const placed = await Promise.race([ready().then(() => true), new Promise<false>((done) => { timer = window.setTimeout(() => done(false), FOLLOW_READY_MS); })]);
      clearTimeout(timer);
      if (!placed) return false;
      // Being resized (superseded): the file is the caller's, the new one; this editor's list is the old map's.
      if (disposed || superseded || !dooFile || !editable || openedBy.get(doc.path) !== record || w3.workspace.project()?.root !== record.root) return false;
      const f = dooFile;
      const changes = follow(f.list as unknown as Parameters<FollowFlags>[0]);
      // Not an edit of the user's: no undo step. The file follows the script as the World Editor's save writes it.
      for (const c of changes) (f.list[c.index] as Placed & { flags?: number }).flags = c.flags;
      const clean = !isDirty() && !w3.editors.isDirty(doc.path);
      // Whether the file's flags differ from the ones held now: flags taken while it had unsaved edits, which were
      // undone since, or the ones just taken. Changes that only put back what the file holds (opening set the flag
      // in memory, Fix Doodads on Load, and the script takes it off again) leave the file as it is: a save then
      // would write what opening did (snapped places, lights), which is no edit (a load never writes the map).
      const saved = savedDoodads;
      // (A file read that can't be matched entry by entry is taken as behind when anything changed.)
      const behind = clean && (!saved || saved.length !== f.list.length ? changes.length > 0
        : f.list.some((p, i) => (p as Placed & { flags?: number }).flags !== (saved[i] as Placed & { flags?: number }).flags));
      if (!changes.length && !behind) return true;
      objectsTouched = true;
      // Saved now unless there are unsaved edits, which the save of them shouldn't be taken for: their save writes
      // the flags along (and runs this again). Should they be undone instead, the next run (packing follows the
      // flags again: w3.script.followFlags) finds the file behind and saves.
      if (behind) {
        doc.setDirty(true);
        await w3.editors.save(doc.path);
      }
      return true;
    },
  };
  // A read-only editor of a game map never derives: it isn't the project's. The project's own terrain locked by
  // its map info is listed all the same, for the tools that only read (edits refuse there: liveEditor).
  if (editable || lockedText) { openedBy.set(doc.path, record); listed.fire(doc.path); }
  // A split project opened whole after a save with subterrains closed: its pathing, shadows and minimap follow part
  // of the map only (derived-from.json counts the closed ones, and `w3proj pack` refuses them): made again now.
  if (editable && openState && !openState.partial) {
    void w3.workspace.readText("build/derived-from.json").then((t) => {
      if (!disposed && t.includes(`"${DERIVED_CLOSED_KEY}"`)) rebuildSoon(() => ({ doodads: dooFile?.list ?? [] }));
    }, () => {});
  }

  const stopArtMode = w3.settings.onDidChange((key) => {
    if (key === TEXTURE_LIMIT_SETTING) applyTextureLimit();
    if (key === "terrain.foliage.density") void replanFoliage();
    if (key === "game.graphicsMode") showLightRanges();
    if (key === "game.graphicsMode" && artMode() !== openedMode) void reopenForArt(doc.path);
  });
  // Changed while it opened: its tab is still loading, and opens again once it's there.
  if (artMode() !== openedMode) void reopenForArt(doc.path);

  const editorApi = {
    // The camera, kept with the project's open tabs (a camera a tool sets after the open replaces it).
    viewState: () => { const v = handle.view(); return { camera: { target: v.target, distance: v.distance, yaw: v.yaw, pitch: v.pitch } }; },
    restoresOnOpen: editable,
    restoreFailed,
    backup: () => {
      if (!editable || disposed || superseded) return null;
      // Not in the middle of a stroke or a drag (the next try is a few seconds later): the state is half an edit and
      // building the snapshot takes the main thread from the stroke.
      if (inputBusy()) return null;
      const groups: Record<string, string> = {};
      for (const [id, g] of groupInsts) {
        const text = g.backup?.();
        if (text) groups[id] = text;
      }
      const snapshot: TerrainBackup = {
        w3e: toBase64(writeW3e(terrain)),
        // Objects not read yet: what was restored (still on its way in) is kept.
        doodads: objectsTouched && dooFile ? placedText(dooFile.doc) : kept?.doodads ?? null,
        units: objectsTouched && unitsFile ? placedText(unitsFile.doc) : kept?.units ?? null,
        groups,
        open: partial ? openState?.mask ?? "" : null,
      };
      // The object itself: the snapshot's file is made in one pass (lib/hotexit.ts, format 2).
      return snapshot;
    },
    undo,
    redo,
    reloadFile,
    // Imported art only redraws (no undo or selection change): fine with unsaved edits.
    reloadsWithEdits: (path: string) => projectObjects && path !== doc.path.toLowerCase() && terrainViewDependsOn(path),
    // Saved by something else (an AI tool), they'd go stale here, and be written back so.
    watchesPath: (key: string) => projectObjects && terrainViewDependsOn(key),
    watches: ["map/war3map.doo.json", "map/war3mapUnits.doo.json", "map/war3map.w3r.json", "map/war3map.w3c.json"],
    // One save at a time, each taking its own snapshot: a later write can't be overtaken by an older one.
    save: editable ? serial(saveNow) : undefined,
    focus: () => keysToMap(),
    dispose: () => {
      stopGroups();
      stopPick();
      stopPickRing();
      stopArtMode.dispose();
      if (toolGroups.livePlacements === live) toolGroups.livePlacements = null;
      if (toolGroups.liveLists === liveLists) {
        toolGroups.liveLists = null;
        // Closed (unsaved changes gone with it): the saved files are what there is again (TerrainService.onDidEdit).
        toolGroups.edited({ terrain: false, objects: true });
      }
      stopEditorReg.dispose();
      disposeLayers();
      terrainModels.dispose();
      for (const g of groupInsts.values()) g.dispose?.();
      cancelAnimationFrame(raf);
      clearInterval(fpsTimer);
      ramPoll.stop();
      if (openedBy.get(doc.path) === record) openedBy.delete(doc.path);
      disposed = true;
      randomCycle.dispose();
      startJudge.dispose();
      host.lastView = { key: viewKey, view: handle.view(), selection: selectionRefs() };
      stopLightWatch.dispose();
      stopObjectWatch.dispose();
      objectReload.cancel();
      stopLightSettings.dispose();
      viewLimit.dispose();
      light.dispose();
      weather.dispose();
      disposeMinimap();
      stopWeatherWatch.dispose();
      stopWeatherSaves.dispose();
      stopExtraSaves.dispose();
      stopShadows();
      stopCampSetting.dispose();
      disposeInput();
      stopKeyTitles.dispose();
      glLoss.dispose();
      loader.dispose();
      renderer.dispose();
    },
  };
  if (kept) {
    // The restored changes are unsaved: no step of the history is the saved one.
    mark.truncated(-1);
    minimapStale.set();
    shadowEditsSoon();
    doc.setDirty(true);
  }
  handed = true;
  return editorApi;
}
