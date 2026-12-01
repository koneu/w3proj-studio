import { fogOf } from "../../lib/model/fog";
import { namedTerrainFog } from "../../lib/formats/terrainfog";
import { ambientSound, WeatherSound, type AmbientSound } from "./weathersound";
import { MAP_EXTRA_PATH, readProjectMapExtra, type MapExtra } from "../../lib/formats/mapextra";
import { mapFixedHour, mapSkyPath } from "./mapprefs";
import type { SkyChoice } from "../../lib/terrain/skies";
import { GAME_LIGHT_FILL, toneOf } from "../../lib/model/tone";
import { worldSphere } from "../../lib/model/frustum";
import { watchContextLoss } from "../../lib/model/contextloss";
import { newestOnly, runLayerJobs } from "./layerjobs";
import { deriveFromProject, editMapDoc, fullShadows, infoLockText, mapDocProblem, shadowFileProblem, terrainInfoLock, updateMinimapIcons as writeMinimapIcons, writeDerived } from "./derive";
import { Facts, INPUTS_FILE, isSplit, saveInputs } from "./derivedinputs";
import { importOr, mapObjectData, readFile, readImport, savedObjects, typeName } from "./projectfiles";
import { checkpointIfOn, checkpointOrStop } from "../../lib/checkpoint";
import { weatherEffect, type WeatherBox } from "../../lib/model/weather";
import { skyList } from "./skies";
import { matchPlaced, type PlacedLike, type PlacedRef } from "../../lib/terrain/pickmatch";
import { loadIdLayout } from "../../lib/terrain/creationids";
import { openAreaTest } from "../../lib/terrain/openarea";
import type { EditorDocument, ExtensionContext, W3Api } from "../../extensions/api";
import { customTilesFlag, TILESETS } from "../../lib/terrain/tilesets";
import { errorText, isNotFoundError } from "../../lib/oserror";
import { fromBase64, parseTerrainBackup, toBase64, type TerrainBackup } from "../../lib/hotexit";
import { OBJECTS_SERVICE, PROBLEMS_SERVICE, type ProblemsService, TERRAIN_SERVICE, type ObjectsService, type TerrainEditorHandle, type TerrainToolGroupInstance, type DefaultCornerState } from "../../extensions/services";
import { TerrainToolRegistry, type HeightCommands, type ViewCommands, type WholeMapGround } from "./toolhost";
import { SWITCH_DEFAULTS, switchedOn } from "./switches";
import { heldPan, wheelPivot, zoomBy as zoomByFactor, zoomPivotRow, zoomStep } from "./wheelzoom";
import { toolWaterRefusal } from "./toollimits";
import { givenNumber, placedValueProblem } from "./values";
import { doodadGround, dropToGround, movedHeight, parseHeight, pastedFlags, pastedHeight, placedDrawZ, resetFixedHeight, samplesGround, savedUnitZ, goesOnWater, heightByMoveType, uniformDefaultHeight, uniformHeight, unitDrawHeight, unitLooks, unitSwims } from "./objheights";
import { fitsSnapped, insetBy, strictlyInside, pasteSkipText, scaledNudge, waterLimitHits, waterLimitText, type Bounds, type PasteSkips } from "./limits";
import { errorView, h } from "../../workbench/dom";
import { flyStep, lookAround, panReach } from "./freelook";
import { initialViewState, composeLayers, splitEdge, cycleIndex, viewOrder, GRID_STEP, groundPathingColors, layerCameras, layerRegions, MAX_PITCH, navalColors, regionColors, nextGrid, toggleGrid, viewOfBox, viewOfMap, type Box, type GridSize, type RegionBox } from "./viewcmds";
import { acquireRings, anyGroundLayer, CAMERA_BOUNDS_RGB, cameraBoundsCorners, cameraMoveOf, campTintShown, dropRings, EDGE_SCROLL, edgeScroll, groundLayersDrawn, lightDisc, lightRings, pathingSwitch, TAB_DRAWN, lineAlong, nextTerrainLook, shownView, SUBTERRAIN_RGB, subterrainOutline, TERRAIN_LOOKS, type RangeRing, type TerrainLook, type ToggleLayer, type ViewSet, dragClipDelta, dragPanScale, dragTurn, dragZoomFactor } from "./viewmodes";
import { cameraOf } from "../../lib/viewstate";
import { cameraMarkers, type CameraObject, ViewClipping } from "../../lib/terrain/cameras";
import { decodeImage, type DecodedImage } from "../../lib/image/index.ts";
import { textureCandidates } from "../../lib/model/texpath";
import { levelFor } from "../../lib/model/gltexture";
import { TEAM_COLORS, type Vec3 } from "../../lib/model/renderer";
import { parseIni, parseSlk } from "../../lib/formats/text";
import { loadKind } from "../../lib/objects/metadata";
import { entryIds, renamedEntry } from "../../lib/terrain/entryids";
import { cliffList, defaultCliffToAdd, planCliffs, weDefaultCliffType, type CliffType } from "./cliffs";
import { inPlaceProvider, type InPlaceHost } from "./inplace";
import { cleanUpTiles, type TileCleanup } from "./cleantiles";
import { applyTileList, cliffGroundInUse, cliffTypeUse, planRemoval, tileUse, unusedTiles } from "./tilecleanup";
import { applyCliffRemoval, cliffEntryUse, cliffListWith, planCliffRemoval } from "./clifflist";
import { loadSkins, ObjectLoader, objectsInRect, placement, readTypeModel, selectableObjects, savedScaleRange, scaleRange, unitsEntryKind, withObjectArt, type Placed, type Skin, type Stray } from "./objects";
import { isRandomLine, pickFromPool, randomPool, type RandomPools } from "../../lib/terrain/randompool";
import { loadGamePools, loadRandomPools } from "./randompools";
import { autoCycleLine, cycledId, cycledRandomLabel, startAutoCycle, type RandomGroup } from "../../lib/terrain/randomplace";
import { gameMinimapSource, panelExport, exportMinimap, exportPicture, type ExportOptions, type ExportSource } from "./minimapexport";
import { MINIMAP_SIZE, minimapFrame } from "./minimap";
import { MinimapPanel, viewOutline } from "./minimappanel";
import { buildMinimap, clearTileColors, iconKinds, minimapBase, minimapIconImage, minimapSettings, partialPicture } from "./minimapgen";
import { openGroups } from "./opengroups";
import { askNewMap, createMap, loadTilesets, mapChoices, playableOf, type NewMapPreset } from "./newmap";
import { compileExpr, compileFilter, evalFor, type ObjVars } from "./massedit";
import { Occupancy, roomShape, type RoomShape } from "./occupancy";
import { applyTilesetWater } from "./wateroffset";
import { buildPathingMap, loadPathingData, specialsOf, type PathImage, type PathingData } from "./pathmap";
import { specialBase, specialCliffTiles, specialCliffType, specialFootprints, specialPlacements, specialTextures, specialTileCliffType, specialTiles, type TileRect } from "./specials";
import { skinTextures } from "../../lib/model/replaceable";
import type { FollowFlags } from "../../lib/script/destructables";
import { copyCentre, DEFAULT_START_GOLD, loadPlacedFile, newEntry, onBuildingGrid, pastedEntry, pasteCentreAt, resolveV8SkinIds, savePlacedFile, START_CELLS, unitGridCells, type PlacedFile } from "./placement";
import { hasPathSize, presetFixedRot, snapSize, type PathSize } from "./doodadgrid";
import { savedFlags } from "./doodadrules";
import { doodadNudgeSteps, placedNudgeSteps, doodadPose, doodadTurn, fixAsOpened, settleDoodad, snapAsOpened, unitAnglesAsOpened, type DoodadRuleSource, type OpenRuleSource } from "./doodadedit";
import { applyOpenRulesToProject, openRuleSourceOf } from "./openrules";
import { readHaloSnaps } from "./halosnap";
import { SaveMark, Stale, saveSnapshot, serial } from "./savemark";
import { deriveAfterSave } from "./savederived";
import { RebuildJobs } from "./rebuildjob";
import { isUprooted, MELEE_MAP, meleeFlagsAfter, placedText, splitOwners, type MeleeInfo } from "../../lib/terrain/owner";
import { savedUnitsLayout } from "../../lib/terrain/tftflag";
import { addStartLocations, doodadLightsOf, groundUnits, lightless, settlePlacedEdit, startsAddedText, startsNotOpenText, startsWanted, storedFlags, type ModelOf, type SaveRulesIo } from "./placedsave";
import { editorUnitsVersion, UPGRADED_UNITS_VERSIONS } from "../../lib/terrain/unitsversion";
import { editorDooVersion, UPGRADED_DOO_VERSIONS, type DoodadLights } from "../../lib/terrain/dooversion";
import { meleeAfterSave, meleeFiles, MINES, readMeleeFacts, savedMelee, startsPastPlayable, startSurroundings, surroundingsFrom, validStartPlace, type StartSurroundings } from "../../lib/terrain/meleesave";
import { newAudio } from "../../lib/audio/mute";
import { jsonPathOf, mapStrings, readMapDoc, readMapDocStrict, requireProject, stringNumbersTaken, terrainFacts } from "../../lib/formats/mapdoc";
import { addLocaleStrings, isLocaleWts } from "../../lib/formats/localewts";
import { readWts, StringTable, writeWts } from "../../lib/formats/wts";
import { beyondPlayable, inArea, isBackdrop, isKeptClear, playableArea, readArea, type Area, type KeepClear } from "../../lib/terrain/area";
import { DEFAULT_UNIT_SIZE, checkRoute, findPockets, nearestObject, type Grid } from "./pathcheck";
import { CAMP_SIGHT, campsOf } from "./meleecheck";
import { forestPlan } from "./forestfill";
import { LAYOUT_LEGEND, layoutPicture } from "./layoutpicture";
import { MOTIF_KINDS, MOTIF_NOTES, type MotifKind, type Motifs } from "./meleemotifs";
import motifs from "./meleemotifs.json";
import { encodePng } from "../../lib/image/png";
import { meleeView } from "./meleeview";
import { blockBreakdown, CAUSE_TEXT } from "./blockbreakdown";
import type { MeleeFinding } from "./meleecheck";
import { meleeFacts as meleeFactsOf, meleeReport, pathReport, walkGrid as gridOf, withNeighbour as neighbourOf, type WalkSource } from "./meleefacts";
import { hasTabKey, lateCancel, SELECT_TOGGLE_COMMAND, TAB_COMMANDS, tabKeyClearsSelection, tabTarget } from "./tabkeys";
import { AREA_COMMAND, borderFlags, CANCEL_COMMAND, CLIPBOARD_COMMANDS, DELETE_COMMAND, FACE_COMMAND, FIXED_HEIGHT, HELD_COMMANDS, joinSteps, KEY_COMMANDS, MOUSE_CONTROLS, mouseControlOf, OBJECT_EDITOR_COMMAND, OUTSIDE_PLAYABLE, RECALL_COMMAND, runsAsCommand, scaled, selectionEditOf, turnOf, type SelectionKey } from "./selectionkeys";
import { listCommandOf } from "../../lib/terrain/objectlist";
import { paletteCommandOf } from "../../lib/terrain/palettecmds";
import { resetVariations } from "../../lib/terrain/variation";
import { adjustCliffLevels, cliffShiftRange, randomizeHeightField, resetHeightField, TOP_LEVEL } from "../../lib/terrain/wholemap";
import { askResetHeight, randomSettings, type ResetHeightRequest } from "./resetheight";
import { CornerUndo, MAX_CLIFF_TYPES, cliffSlot } from "../../lib/terrain/cliffs";
import { areaBetween, changeArea, centreOf, fragmentOf, groundOf, tileOf, groundOrigin, cliffNumbers, restoreTiles, stampGround, tileSnapshot, turnAngle, turnFragment, turnOffset, type CornerArea, type Fragment, type FragmentObject, type Turn } from "../../lib/terrain/fragment";
import { findSpots } from "./meleespots";
import { resizedSize } from "../../lib/terrain/resize";
import { removeFilterOf, removeIds, reservedWarning, reservedWarnings, selectRemovals, splitWater, thinSpots, thinningOf, twinKeep } from "./aiedits";
import { checkWaterArgs, entryLook, restoreEntry, replaceableBy, replaceableKinds, dress, followGround, dropFallenSpecials, groundSlot, heightColors, heightGrid, hiddenInPicture, lineSpots, paintCorners, paintPath, pathingColors, roughenCorners, replacePlaced, replaceByType, rowSpots, scatterSpots, seededRandom, swapTiles, sculptCorners, spotsAround, terrainSummary, viewOfArea, type Dressing, type ViewAngle, setCliffs, setCliffType, setRamp, setUnitChoices, setWater, twinOf, whyNoRoom, boundaryRefuses, withCliffTypes, type CliffKind, type UnitChoices, GROUND_KINDS, groundKind, groupSkipped, pocketSpots, type GroundKind, withTwin, boundsOf, freeShapeOf, inFreeShape } from "./aitools";
import { changedTypes, changesImports, changesObjectData, changesPathing, changesViewData, DebouncedReload, importScope, terrainViewDependsOn } from "./filewatch";
import { askReplace, replaceCorners, replaceTitle, roomCells, roomForReplaced, swapsOf, variationAfter, type ReplaceRequest, type ReplaceTypes } from "./replace";
import { bounds } from "../../lib/model/renderer";
import type { McpToolHandler } from "../../extensions/api";
import { isTerrainText, w3eFromText, w3eToText } from "../../lib/terrain/w3etext";
import { NO_WALK, NO_BUILD } from "../../lib/terrain/pathing";
import { LIGHT_PREVIEW_SERVICE, type LightPreviewService, MAP_INFO_SERVICE, MCP_EDITS_SERVICE, type MapInfoService, type McpEditsService, type TerrainOccupancy, type TerrainView } from "../../extensions/services";
import { CLIFF_SHORE_WAVES, loadMapLighting, ROLLING_SHORE_WAVES, WATER_TINTING, type MapLighting } from "./lighting";
import { HD_WATER_DEFAULTS } from "./hdwater";
import { planShoreline, type ShoreModels } from "./shoreline";
import { FOLIAGE_ALPHA_MIP, FOLIAGE_DELAY_MS, foliageInstances, foliageLevel, foliageTileAt, parseFoliage, planFoliage, type FoliageLevel, type FoliageTable } from "./foliage";
import { loadSplatTable, planSplats, splatTextureFiles, type SplatDef } from "./splats";
import { shadowLookFor, ViewShadows, type Baked } from "./viewshadows";
import { clearShadowMeshes, predictShadows, readSpecialShadows } from "./shadowmap";
import { judgedHidden, playerRaces, StartJudge, startPreviewHidden, startPreviews, startPreviewKey, startsKey, START_PREVIEW_ALPHA } from "./startpreview";
import { DAY_SECONDS, stepHour } from "./daycycle";
import { lightAt, type SceneLight } from "../../lib/model/dnclight";
import { BLIGHT_TEXTURE, TerrainRenderer, type Marker, type ObjectBatch, type ObjectInstance } from "./renderer";
import { onBoundary, maxGroundTiles, drawnGroundTiles, paintSlot, replaceSlots, replaceTileNames, savedTerrain, settleDrawnList, groundHeight, markMapEdge, validComplements, heightAt, parseW3e, setGroundHeight, waterSurfaceAt, w3eVersionProblem, writeW3e, type Corner, type Terrain } from "../../lib/terrain/w3e";
import { cornerFields, cornerFieldsProblem, cornerFromFields, edgeMarkProblem, parseLayoutFacts, sameFields, uncoveredCorners, type LayoutFacts } from "../../lib/terrain/defaultcorner";
import { keyOf as eventKey } from "../../lib/keys";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { readTerrainBytes, TERRAIN_PATHS, terrainPath, writeTerrainBytes } from "../../lib/terrain/w3etext";
import { cornersOpen, DERIVED_CLOSED_KEY, editableAt, loadOpenState, notOpenText, OPEN as OPEN_CORNER, openSummary, partialMask, type OpenState, type PartialMask } from "../../lib/terrain/openset";
import { specialsAfterCliffs } from "../../lib/terrain/specialfit";
import { pictureTarget } from "./picturetarget";
import { applyAllyPriorities, startLocations, syncPlayers, type PlayerInfo, type StartPlayer } from "../../lib/terrain/startlocations";
import { pushMoveEdit, refuseShift } from "./moveedit";
import { CAMP_RANGE, changeAllOf, changeEach, commonFields, fieldsFor, notOffered, propChangesOf, propSnapshot, restoreProps, skinOfEntry, type Drops, type PropChange, type PropContext, type TypeFacts } from "./unitprops";
import { loadFactsData, loadStartGold, typeFacts, type FactsData } from "./typefacts";
import { propsPanel } from "./propspanel";
import { dropsBlock, randomItemEntries, type DropsUiHost, type ItemTableInfo } from "./dropsedit";
import { ITEM_DROPS_DOC, itemDropsEditor, type DropsSource } from "./dropstab";
import { bulkDrops, creepLevel, itemTablesDiffer, NEUTRAL_HOSTILE } from "./dropsview";
import { campMarks, campStyle } from "./campicons";
import { beginResize, resizeHistory, settleWithin } from "../../lib/terrain/resizeundo";
import { withAllSubterrainsOpen } from "../../lib/terrain/openall";
import { PendingWork } from "../../lib/settle";
import { cameraBounds, camerasAfterResize, applyResizePathing, doodadStays, infoAfterResize, planPathingOverrides, playableSize, resizeGrid, resizedCameraZoom, resizeProblem, resizeSpecials, resizeTerrain, startAfterResize, unitHalf, unitStays, worldRect, type Sides } from "../../lib/terrain/resize";
import { layOutOffscreen } from "./picturetarget";

/** Failures already shown, by message: one cause that fails many small reads is said once. */
const reported = new Set<string>();
const reportOnce = (w3: W3Api, what: string, e: unknown) => {
  const text = `${what}: ${e instanceof Error ? e.message : String(e)}`;
  if (reported.has(text)) return;
  reported.add(text);
  void w3.window.showError(text);
};

/** How long a resize or its undo waits for the rebuild due from the last edit. */
const SETTLE_LIMIT = 5 * 60_000;
/** The string table a resize adds the w3i's texts to (infoAfterResize). */
const RESIZE_WTS = "map/war3map.wts";

/** The project's terrain file (binary war3map.w3e or text war3map.w3e.txt), or null. */
const projectTerrain = (w3: W3Api) => terrainPath(w3.workspace.files().map((f) => f.path));
/** TEAM_COLORS index used for neutral players. */
const NEUTRAL = 20;
/** Map Properties' file (its editor's document). */
const MAP_INFO_DOC = "map/war3map.w3i.json";
/** While objects load: the shortest time between two frames the load or animation asks for. */
const LOADING_FRAME_MS = 250;
/** How long a picture waits for models and textures at most: a backend call that never answers
 *  mustn't hang the screenshot tool. What isn't in by then is left out. */
const PICTURE_WAIT_MS = 120_000;
/** How long the destructables' flags (followFlags) wait for a terrain editor's objects before the file is written
 *  without it. */
const FOLLOW_READY_MS = 5_000;
/** How long the shadow map waits for edits to pause before predicting the cells they change (ms). */
const SHADOW_EDIT_DELAY = 700;
/** Which key on the keyboard an event is of, whatever Shift made of it (A and a), so that a held key's release is found. */
const keyCodeOf = (e: KeyboardEvent) => e.code || eventKey(e).toLowerCase();


const KIND_LABELS: Record<string, string> = { w3u: "Unit", w3t: "Item", w3b: "Destructable", w3d: "Doodad" };

/** Ground tile id → texture path, from TerrainArt\Terrain.slk. */
async function tilePaths(w3: W3Api): Promise<Map<string, string>> {
  return new Map([...(await tileCatalog(w3))].map(([id, t]) => [id, t.path]));
}

/** Every ground tile type the game knows: texture path and a readable name. */
async function tileCatalog(w3: W3Api): Promise<Map<string, { path: string; name: string }>> {
  const rows = parseSlk(await w3.game.readText("TerrainArt\\Terrain.slk"));
  return new Map(rows.filter((r) => r.tileID).map((r) => [r.tileID, { path: `${r.dir}\\${r.file}.blp`, name: r.comment || r.file }]));
}

/** Maps hold at most this many ground tile types (World Editor limit). */

/** A ground tile texture. The map's own import wins; otherwise HD/DE modes use
 *  the Reforged "_Diffuse" texture (the plain name is the classic one). */
async function readGroundTexture(w3: W3Api, doc: EditorDocument, path: string): Promise<{ buf: Uint8Array; name: string }> {
  const game = async () => {
    if ((w3.settings.get<string>("game.graphicsMode") ?? "hd") !== "sd") {
      const hd = path.replace(/\.\w+$/, "_Diffuse.blp");
      try { return { buf: await w3.game.read(hd, { shared: true }), name: hd }; } catch { /* classic texture */ }
    }
    return { buf: await w3.game.read(path, { shared: true }), name: path };
  };
  if (doc.path.startsWith("game:") || !w3.workspace.project()) return game();
  return importOr(readImport(w3, path).then((buf) => ({ buf, name: path })), game);
}

/** Flips a switch where its value is kept: a project's own setting (.w3proj/settings.json) wins over the user's, so writing the user's would do nothing. */
const setSwitch = (w3: W3Api, key: string, value: boolean) => w3.settings.set(key, value, w3.settings.inspect(key).project !== undefined ? "project" : "user");

/** What Ctrl+C took: stays over tabs, so it can go into another open map. */
let clipboard: Fragment | null = null;

const GRIDS = ["none", "small", "medium", "large"];
/** What a View item's toggle answered, as what to tell the person: nothing when it was done (a state, or one of
 *  `states`), the reason when it wasn't (game view). */
const why = (answer: boolean | string, states: readonly string[] = []): string | null =>
  typeof answer === "string" && !states.includes(answer) ? answer : null;

/** The View commands: id and what each does to an editor; text back is what to tell the person. */
const viewCommandList: [string, (v: ViewCommands) => string | null | Promise<string | null>][] = [
  ["w3.terrain.viewSelection", (v) => v.viewSelection()],
  ["w3.terrain.viewSelectionPrevious", (v) => v.viewSelection(-1)],
  ["w3.terrain.viewEntireMap", (v) => { v.viewEntireMap(); return null; }],
  ["w3.terrain.selectInPalette", (v) => v.selectInPalette()],
  ["w3.terrain.selection.viewInObjectManager", (v) => v.viewInObjectManager()],
  ["w3.terrain.toggleNavalPathing", (v) => why(v.toggleLayer("naval"))],
  ["w3.terrain.toggleHeightMap", (v) => why(v.toggleLayer("heights"))],
  ["w3.terrain.toggleCameraObjects", (v) => why(v.toggleLayer("cameras"))],
  ["w3.terrain.toggleGroundPathing", (v) => why(v.toggleLayer("pathing"))],
  ["w3.terrain.toggleRegions", (v) => why(v.toggleLayer("regions"))],
  ["w3.terrain.toggleLightRanges", (v) => why(v.toggleLayer("lightRanges"))],
  ["w3.terrain.toggleInfoDisplay", (v) => why(v.toggleLayer("info"))],
  ["w3.terrain.toggleDoodads", (v) => why(v.toggleLayer("doodads"))],
  ["w3.terrain.toggleUnits", (v) => why(v.toggleLayer("units"))],
  ["w3.terrain.toggleWater", (v) => why(v.toggleLayer("water"))],
  ["w3.terrain.toggleBlight", (v) => why(v.toggleLayer("blight"))],
  ["w3.terrain.toggleLighting", async (v) => why(await v.toggleSetting("lighting"))],
  ["w3.terrain.toggleWeather", async (v) => why(await v.toggleSetting("weather"))],
  ["w3.terrain.toggleFogEffects", async (v) => why(await v.toggleSetting("fog"))],
  ["w3.terrain.toggleCameraBounds", (v) => why(v.toggleLayer("cameraBounds"))],
  ["w3.terrain.toggleSubterrains", (v) => why(v.toggleLayer("subterrains"))],
  ["w3.terrain.toggleAcquireRanges", (v) => why(v.toggleLayer("acquireRanges"))],
  ["w3.terrain.toggleCliffs", (v) => why(v.toggleLayer("cliffs"))],
  ["w3.terrain.toggleFoliage", (v) => why(v.toggleLayer("foliage"))],
  ["w3.terrain.toggleEffects", (v) => why(v.toggleLayer("effects"))],
  ["w3.terrain.cycleSky", (v) => v.cycleSky()],
  ["w3.terrain.cycleGrid", (v) => why(v.cycleGrid(), GRIDS)],
  ["w3.terrain.cycleTerrainDisplay", (v) => why(v.cycleTerrain(), ["textured", "wireframe", "hidden"])],
  ["w3.terrain.toggleGameView", async (v) => { await v.toggleGameView(); return null; }],
  ["w3.terrain.toggleSmallGrid", (v) => why(v.toggleGrid("small"), GRIDS)],
  ["w3.terrain.toggleMediumGrid", (v) => why(v.toggleGrid("medium"), GRIDS)],
  ["w3.terrain.toggleLargeGrid", (v) => why(v.toggleGrid("large"), GRIDS)],
  ["w3.terrain.cycleRandomGroupsNext", (v) => v.cycleRandomGroups(1)],
  ["w3.terrain.cycleRandomGroupsPrevious", (v) => v.cycleRandomGroups(-1)],
  ["w3.terrain.selectNextInList", (v) => v.listCommand("next")],
  ["w3.terrain.selectPreviousInList", (v) => v.listCommand("previous")],
  ["w3.terrain.moveUpInList", (v) => v.listCommand("up")],
  ["w3.terrain.moveDownInList", (v) => v.listCommand("down")],
];

export function activate(w3: W3Api, ctx: ExtensionContext) {
  /** The findings of the last check_melee run, and the project they were of: what summary "changes" compares with. */
  let lastMelee: { root: string; findings: MeleeFinding[] } | null = null;
  /** The key that turns the selection toward the pointer now (Shift+T by default), for hints. */
  const faceKey = () => w3.keybindings.labelFor(FACE_COMMAND) ?? "no key";
  /** The key held for an area of ground, for hints: none by default, since a drag with A held is the World Editor's
   *  plain box select of objects (we-drive, verify round 3, 2026-11-13); the Select tab's Area button selects ground. */
  const areaKeyName = () => w3.keybindings.labelFor(AREA_COMMAND);
  /** `text` with the area key put in (as {key}) when one is bound, else "". */
  const withAreaKey = (text: string) => { const key = areaKeyName(); return key ? text.replace("{key}", key) : ""; };
  /** The camera's mouse buttons now, for the hint under the view (the keys are the World Editor's by default). */
  const cameraHelp = () => {
    const drag = (id: string) => { const k = w3.keybindings.labelFor(id); return k ? `${k} drag or ` : ""; };
    return ` · ${drag(MOUSE_CONTROLS.translate)}arrow keys (Shift: faster): pan · ${drag(MOUSE_CONTROLS.rotate)}Ctrl+Left/Right: rotate · ${drag(MOUSE_CONTROLS.zoom)}Wheel or Ctrl+Up/Down: zoom · ${drag(MOUSE_CONTROLS.clip)}Ctrl+Wheel: far clipping`;
  };
  const toolGroups = new TerrainToolRegistry(() => w3.commands.execute("w3.terrain.open").then(() => undefined));
  /** The open terrain editor, for tools. */
  /** Nearly always a burst of edits: the derived files wait for the last of them. */
  const REBUILD_DELAY = 3000;
  /** `terrain` is left out when the edit didn't touch the ground. */
  type RebuildFrom = { terrain?: Terrain; doodads: Placed[] };
  /** After the edits stop: pathing, shadows and the minimap, in the background. `from` is the
   *  state before the first edit: shadows are updated from there. */
  const rebuildSoon = (from: () => RebuildFrom) => rebuilds.soon(from);
  /** The rebuilds in a row: one at a time, as they all write the same files (the shadow map is read and written back).
   *  A terrain editor's save updates them in this turn too. */
  const rebuilding = { run: <R,>(job: () => Promise<R>) => rebuilds.queue.run(job), runWithin: <R,>(job: () => Promise<R>, ms: number) => rebuilds.queue.runWithin(job, ms) };
  const rebuildFailed = (why: unknown) => {
    const text = `Pathing, shadows and the minimap weren't rebuilt: ${why instanceof Error ? why.message : String(why)}`;
    w3.window.showError(text);
    return new Error(text);
  };
  /** The derived files of project `key` made from its saved files (no editor is opened), in the rebuilds' turn. */
  const deriveSaved = async (key: string, path: string, from: RebuildFrom) => {
    const doc = { path } as EditorDocument;
    await deriveFromProject(w3, {
      terrainPath: path,
      from,
      objects: () => savedObjects(w3),
      read: (p) => readFile(w3, doc, p),
      groups: toolGroups.all(),
      // Another project opened meanwhile: nothing of this one's is written into it.
      stillOpen: () => w3.workspace.project()?.root === key,
    }).catch((e) => { throw rebuildFailed(e); });
  };
  const rebuilds = new RebuildJobs<RebuildFrom>({
    project: () => w3.workspace.project()?.root,
    editorRoot: () => ownEditor()?.root ?? null,
    terrainPath: () => projectTerrain(w3),
    deriveOpen: (from) => ownEditor()!.derive(from).catch((e) => { throw rebuildFailed(e); }),
    deriveSaved,
    delayMs: REBUILD_DELAY,
  });
  ctx.subscriptions.push(
    { dispose: () => rebuilds.stopTimer() },
    // What saves or packs the project first waits here: pathing, shadows and the minimap still due from the last edit
    // belong in it (an AI tool's edit is not an unsaved editor, so saving doesn't write them).
    w3.commands.register("w3.terrain.settle", async () => {
      await rebuilds.settle();
    }),
    // Not in the manifest: the Map Script extension, after making the script, has the project's open terrain editor set
    // its destructables' flags (map-script followFlags). True when that editor holds war3map.doo (the file is its).
    w3.commands.register("w3.terrain.followDestructableFlags", async (follow?: unknown, root?: unknown) => {
      if (typeof follow !== "function" || typeof root !== "string") return false;
      // The flags are worked out for the project at `root`: an editor of another one (opened meanwhile) isn't touched.
      const editor = ownEditor();
      return editor && editor.root === root ? editor.followFlags(follow as FollowFlags) : false;
    }),
    // Not in the manifest (no palette entry): the app smoke calls it so a step reads the models again.
    w3.commands.register("w3.terrain.clearShadowCache", () => clearShadowMeshes()),
    // Part of the workbench's settled(): every open terrain editor's view at rest (objects, models, a frame drawn).
    w3.commands.register("w3.terrain.settleViews", async () => {
      // The custom types a Ctrl+C gathers for a paste in another map, read from the object data as it goes on.
      await clipboard?.typesReady;
      await Promise.all([...toolGroups.settleView.values()].map((settle) => settle()));
    }),
    // Calculate Shadows (the World Editor's Calculate Shadows and Save Map): everything unsaved is saved, then
    // war3map.shd is made again in whole from the saved terrain and doodads (edits only update the cells they change).
    // Like the editor's it's saved, not an undo step: a checkpoint of the map before keeps the old file. In turn with
    // the rebuilds, which write the same file. How many cells changed.
    w3.commands.register("w3.terrain.calculateShadows", async () => {
      const { root } = requireProject(w3);
      const path = projectTerrain(w3);
      if (!path) throw new Error("This project has no terrain (war3map.w3e).");
      await w3.editors.saveAll();
      // A rebuild still due from the last edit first: the file is made from what's saved.
      await rebuilds.settle();
      if (w3.workspace.project()?.root !== root) return null;
      const doc = { path } as EditorDocument;
      // A split project's game facts, recorded with the file for a clone without the game (derivedinputs.ts).
      const facts = isSplit(w3) ? Facts.recording() : undefined;
      const { shd, stored, write, leftOut, problem } = await w3.window.withProgress("Calculating shadows", () => fullShadows(w3, {
        terrainPath: path,
        objects: () => savedObjects(w3),
        read: (p) => readFile(w3, doc, p),
        facts,
      }));
      if (!write) throw new Error(`Shadows not calculated: ${problem}. The stored war3map.shd is kept.`);
      if (leftOut) w3.window.showWarning(`${leftOut} doodad${leftOut === 1 ? "" : "s"} left out of the shadows: their models couldn't be read.`);
      const changed = stored && stored.length === shd.length ? shd.reduce((n, v, i) => n + (v !== stored[i] ? 1 : 0), 0) : shd.length;
      if (changed) {
        // Outside the rebuilds' turn: making a checkpoint waits for them (w3.terrain.settle).
        if (stored) await checkpointIfOn(w3, "Calculate Shadows");
        // Written in the rebuilds' turn, which write the same file; only over the file the work started from: another
        // project, or an edit's rebuild meanwhile, and nothing is written.
        const done = await rebuilding.run(async () => {
          if (w3.workspace.project()?.root !== root) return "gone";
          const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.shd");
          const now = listed ? await w3.workspace.readBytes("map/war3map.shd") : null;
          if ((now === null) !== (stored === null) || (now && stored && (now.length !== stored.length || now.some((v, i) => v !== stored[i])))) return "moved";
          await w3.workspace.writeBytes("map/war3map.shd", shd);
          if (!stored) await w3.workspace.refresh();
          return "written";
        });
        if (done === "gone") return null;
        if (done === "moved") throw new Error("The shadow map changed while the shadows were being calculated (an edit's rebuild): nothing was written. Calculate them again.");
      }
      if (facts) await saveInputs(w3, root, { shadows: facts }, false).catch((e) => w3.window.showWarning(`Couldn't record the game's facts the shadows were made from in ${INPUTS_FILE} (${errorText(e)}).`));
      void w3.window.showInfo(changed ? `Shadows calculated: ${changed} of the shadow map's cells changed (war3map.shd saved).` : "Shadows calculated: the shadow map was already up to date.");
      return changed;
    }),
    // The view's own settings that no key takes: Animate and Boundary flip, the time of day goes on an hour.
    ...([["w3.terrain.toggleAnimate", "terrain.animate"], ["w3.terrain.toggleBoundary", "terrain.boundary"]] as const)
      .map(([id, key]) => w3.commands.register(id, () => w3.settings.set(key, w3.settings.get<boolean>(key, true) === false))),
    w3.commands.register("w3.terrain.nextTimeOfDay", () => w3.settings.set("terrain.lighting.hour", (Math.round(Number(w3.settings.get<number>("terrain.lighting.hour", 12)) || 0) + 1) % 24)),
    // Window > Minimap: the minimap panel in every terrain view, on or off (a setting, kept for the next session).
    w3.commands.register("w3.terrain.toggleMinimap", async () => {
      const on = w3.settings.get<boolean>("terrain.minimap.panel", true) !== true;
      await w3.settings.set("terrain.minimap.panel", on);
      return on;
    }),
    ...([["w3.terrain.minimap.toggleNeutralBuildings", "terrain.minimap.showNeutralBuildings", true], ["w3.terrain.minimap.toggleCreepCamps", "terrain.minimap.showCreepCamps", false], ["w3.terrain.minimap.toggleGameMinimap", "terrain.minimap.gameMinimap", false], ["w3.terrain.toggleCampTint", "terrain.infoDisplay.campTint", false]] as const)
      .map(([id, key, dflt]) => w3.commands.register(id, async () => {
        const on = w3.settings.get<boolean>(key, dflt) !== true;
        await w3.settings.set(key, on);
        return on;
      })),
    // Placement files written straight to disk, not through a tool's edit (the Problems view's Delete Invalid Objects
    // and Remove placed): pathing, shadows and the minimap are made from the saved files at once, in the rebuilds' turn,
    // and recorded as following them (w3proj::derived), so `w3proj pack` takes them. Also with a terrain editor open:
    // those commands refuse while anything is unsaved, and the record is of the files, not of what an editor holds.
    // `doodadsBefore`: the doodad list before the change (shadows are updated from there), left out when the doodads
    // didn't change. A rebuild still due from a tool's edit is taken in: its state before is the older one. `forRoot`:
    // the project the files were written in; another one open by now is left alone.
    w3.commands.register("w3.terrain.rebuildFromFiles", async (doodadsBefore?: unknown, forRoot?: unknown) => {
      const root = w3.workspace.project()?.root;
      const path = projectTerrain(w3);
      if (!root || !path || (typeof forRoot === "string" && forRoot !== root)) return;
      const due = rebuilds.take(root);
      return rebuilding.run(async () => {
        if (w3.workspace.project()?.root !== root) return;
        const before = due?.doodads ?? (Array.isArray(doodadsBefore) ? doodadsBefore as Placed[] : null);
        // Unchanged doodads: the file's are those before too. One that is there but unreadable fails the rebuild.
        const doodads = before ?? (await loadPlacedFile(w3, "war3map.doo", "doodads").catch((e) => { throw rebuildFailed(e); }))?.list ?? [];
        await deriveSaved(root, path, { terrain: due?.terrain, doodads });
      });
    }),
    // Not in the manifest: packing (map-project prepare), once everything is saved. Snap and Fix Doodads on Load, which
    // the World Editor applies whenever it opens a map and its save writes, applied to the placement files as stored
    // (openrules.ts): a project the terrain view never opened gets them too. Not an edit. A terrain editor with unsaved
    // edits (made while packing) is left to save its own. Pathing, shadows and the minimap follow the moved doodads.
    w3.commands.register("w3.terrain.openRulesForPack", async () => {
      const root = w3.workspace.project()?.root;
      if (!root) return null;
      const rules = {
        snap: switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]),
        fix: switchedOn(w3, "terrain.doodads.fixOnLoad", SWITCH_DEFAULTS["terrain.doodads.fixOnLoad"]),
      };
      if (w3.editors.unsavedPaths().some((p) => TERRAIN_PATHS.includes(p.toLowerCase()))) {
        return { snapped: 0, fixed: 0, units: 0, doodadsBefore: null, unitsWritten: false, notes: ["the terrain editor has unsaved edits: its save writes its doodads"] };
      }
      const done = await applyOpenRulesToProject(w3, root, rules);
      if (done.doodadsBefore && w3.workspace.project()?.root === root) await w3.commands.execute("w3.terrain.rebuildFromFiles", done.doodadsBefore, root);
      return { ...done, doodadsBefore: null };
    }),
    // Not in the manifest: the Problems check of doodads in a seam's halo that Snap Doodads on Load moves (halosnap.ts). Reads only.
    w3.commands.register("w3.terrain.haloSnaps", () => readHaloSnaps(w3, switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]))),
    // After a resize or its undo: a rebuild still due was planned for the terrain that was just replaced.
    w3.commands.register("w3.terrain.dropRebuild", () => {
      rebuilds.drop();
    }),
    // Not in the manifest: Map Size's undo and redo. `write` rewrites the map's files and resolves with what it did, or
    // null when it wrote nothing (no step, or the answer was no). The terrain editor of `path` holds still meanwhile
    // (supersede) and is made again in its tab afterwards, or opened when none is. After a failure it is made again too:
    // what was written is unknown, and nothing of it was unsaved (the callers refuse unsaved documents).
    w3.commands.register("w3.terrain.rewriteInPlace", async (path: string, write: () => Promise<unknown>) => {
      const editor = editorOf(path);
      const release = editor ? await editor.supersede() : null;
      let r: unknown;
      try {
        r = await write();
      } catch (e) {
        if (editor) await rebuildEditor(path).catch(() => {});
        throw e;
      }
      if (r === null || r === undefined) { release?.(); return null; }
      await rebuildEditor(path);
      return r;
    }),
  );

  interface OpenedEditor {
    /** The project it belongs to. */
    root: string;
    handle: TerrainEditorHandle; ready: () => Promise<void>;
    screenshot: (size: number, area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>) => Promise<string>;
    /** Rebuilds the derived files; without `before` shadows stay, as nothing is known to have changed. */
    derive: (before?: RebuildFrom) => Promise<void>;
    /** What Export Minimap draws, as the editor has it now (unsaved edits included). */
    minimapSource: () => Promise<ExportSource>;
    /** Sets the flags `follow` names on its objects of war3map.doo (the map script's GAME_PLACED, map-script
     *  followFlags); false when it holds no war3map.doo. */
    followFlags: (follow: FollowFlags) => Promise<boolean>;
    /** Why it is read-only although it is the project's own terrain (its war3map.w3i can't be read); null: editable. */
    locked: string | null;
    /** A partial load (Open Subterrains…): the corners no edit changes; null when every subterrain is open. */
    partial: PartialMask | null;
    /** Map Size inside the resize lock already held (handle.resizeMap takes it): for the editor a partial one reopened
     *  on the whole map to resize it (resizeAllOpen). */
    resizeHeld: (change: Sides, complements: Sides) => Promise<{ removed: number }>;
    /** Holds the editor still while something else rewrites the map's files (Map Size's undo and redo): it saves,
     *  derives and takes file changes no more, as during its own resize. A save of it still running ends first. The
     *  result gives it back (when nothing was written after all). */
    supersede: () => Promise<() => void>;
  }
  /** The open terrain editors by document path: a game map's read-only one is another entry. */
  const openedBy = new Map<string, OpenedEditor>();
  /** The terrain editors' tabs by document path, whose editor a resize makes again in place (inplace.ts). */
  const inPlace = new Map<string, InPlaceHost>();
  /** The map's files were rewritten at another size: the editor of `path` is made again in its tab, or opened when none
   *  is (as before a resize, which opened it). */
  const rebuildEditor = async (path: string) => {
    const host = inPlace.get(path);
    if (host && !host.disposed) await host.rebuild();
    else await w3.editors.open(path, "w3.terrainViewer");
  };
  /** The graphics mode set (game.graphicsMode): the art a terrain editor reads when it opens. */
  const artMode = () => w3.settings.get<string>("game.graphicsMode") ?? "hd";
  /** Another graphics mode was chosen: a terrain editor shows the art of the one it opened with (models, ground,
   *  cliffs, water, the picture's tone), so it opens again in its tab; its camera and selection stay (lastView).
   *  One with unsaved edits stays as it is, since opening reads the terrain from disk: saving it first is offered. */
  const reopenForArt = async (path: string) => {
    if (!(await w3.editors.reopen(path, "w3.terrainViewer"))) return;
    const name = path.split(/[/:]/).pop();
    const SAVE = "Save and Reopen";
    const pick = await w3.window.showInfo(`${name} has unsaved edits, so it still shows the graphics mode it was opened in. Save it to see the new one.`, SAVE);
    if (pick !== SAVE) return;
    await w3.editors.save(path);
    await w3.editors.reopen(path, "w3.terrainViewer");
  };
  /** Terrain editors (by document path) whose 3D view was lost (a GPU reset): nothing is edited there
   *  until it is opened again, so no edit lands on a view that isn't drawn. Saving still works. */
  const lostViews = new Set<string>();
  const VIEW_LOST = "The terrain editor's 3D view stopped (the graphics device was reset): save, then reopen the editor. Nothing is edited there until then.";
  /** A palette change a partial open refuses (spec "Working on Part of the Map": the palettes are global). */
  /** A split terrain's layout file (docs/terrain-subterrains-spec.md). */
  const LAYOUT_JSON = "map/terrain/terrain.json";
  const PARTIAL_PALETTE = "Only some subterrains are open: the tileset and the ground tile and cliff lists are the whole map's, so they can only be added to here. Open all subterrains (Open Subterrains…) to reorder, remove or change the tileset.";
  const refuseLostView = (path: string | null | undefined) => { if (path && lostViews.has(path)) throw new Error(VIEW_LOST); };
  /** The editor of the project's own terrain, which is the only one that writes into the project. */
  const ownEditor = () => editorOf(projectTerrain(w3));
  /** The open editor of one of the project's terrain files. */
  const editorOf = (path: string | null) => {
    const found = path ? openedBy.get(path) : undefined;
    return found && found.root === w3.workspace.project()?.root ? found : null;
  };
  /** The view when a terrain editor last closed: an edit from elsewhere (a new map size, an undone resize) reopens it.
   *  Its camera and the selected objects (found again by id and creation number, else spot) come back. */
  let lastView: { key: string; view: TerrainView; selection: PlacedRef[] } | null = null;
  // Closing the project ends what this session carries: its reopen takes the camera stored with its tabs (viewState).
  ctx.subscriptions.push(w3.workspace.onDidChange(() => { if (!w3.workspace.project()) lastView = null; }));

  /** Refuses an AI tool that looks at the whole map (check_melee, check_path, …) while subterrains are closed (Open
   *  Subterrains…): its answer would leave them out. `w3proj check` checks the whole map whatever is open. */
  const refusePartial = async (tool: string) => {
    const root = w3.workspace.project()?.root;
    if (!root || !w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json")) return;
    const s = await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), root);
    if (s?.error) throw new Error(`${tool}: ${s.error}`);
    if (s?.partial) {
      const closed = s.subterrains.filter((x) => !x.open).length;
      throw new Error(`${tool} looks at the whole map, and ${closed} of the ${s.subterrains.length} subterrains are closed: open them all (Open Subterrains…) first, or run \`w3proj check\`, which checks the whole map.`);
    }
  };
  /** The terrain editor, opened if needed, with its objects in place. An edit reopens it, so it can take a moment. */
  /** The editor of the project's terrain, opened if need be. For an edit (the default) it is refused while its 3D view is lost. */
  /** With `path`, that terrain file's editor (one of the project's, see pictureTarget) instead. */
  const liveEditor = async (use: "edit" | "read" = "edit", path?: string) => {
    if (path) await w3.editors.open(path, "w3.terrainViewer");
    else await w3.commands.execute("w3.terrain.open");
    const find = () => (path ? editorOf(path) : ownEditor());
    for (let n = 0; n < 200; n++) {
      const editor = find();
      if (editor) {
        await editor.ready();
        // Taking a change in place can end in reopening: then it's the next one's turn.
        if (find() === editor) {
          if (use === "edit") {
            refuseLostView(path ?? projectTerrain(w3));
            if (editor.locked) throw new Error(editor.locked);
          }
          return editor;
        }
      } else await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error("The terrain editor couldn't start (see its tab).");
  };
  const fileKey = (kind: unknown) => (kind === "doodads" ? "doodads" as const : "units" as const);
  /** Which placement file a type belongs in. The type decides: put in the wrong file, an object
   *  silently isn't what was asked for. */
  const fileOfType = (handle: TerrainEditorHandle, id: string, kind: unknown) => {
    const type = handle.objects.type(id)?.kind;
    if (!type) return kind === undefined ? null : fileKey(kind);
    const key = type === "w3d" || type === "w3b" ? "doodads" as const : "units" as const;
    if (kind !== undefined && kind !== key) throw new Error(`${id} is one of the map's ${key}, not ${String(kind)}.`);
    return key;
  };

  /** What an AI tool's edit of a placement file is settled by (placedsave.ts settlePlacedEdit): the saved project's
   *  ground, types and models, the same whether the terrain editor is open; the models' lights through its loader where
   *  it is (the same files, read and parsed once there). `read`: the edit's. */
  const placedSaveIo = (open: ((x: number, y: number) => boolean) | null, read: (path: string) => Promise<string | null>): SaveRulesIo => {
    const terrainFile = projectTerrain(w3);
    let terrain: Promise<Terrain | null> | null = null;
    let objects: ReturnType<SaveRulesIo["objects"]> | null = null;
    const loadTerrain = () => terrain ??= (async () => {
      if (!terrainFile) return null;
      const bytes = await readTerrainBytes(terrainFile, {
        readText: async () => { const text = await read(terrainFile); if (text === null) throw new Error("no terrain"); return text; },
        readBytes: () => w3.workspace.readBytes(terrainFile),
      });
      return applyTilesetWater(w3, parseW3e(bytes));
    })().catch(() => null);
    const loadObjects = () => objects ??= (async () => {
      const [skins, { bases, art, unread }] = await Promise.all([loadSkins(w3), mapObjectData(w3)]);
      const all = withObjectArt(skins, art);
      return {
        skinOf: (p: Placed) => all.get(p.id) ?? all.get(bases.get(p.id) ?? ""),
        // The map's own unit data that can't be read may change a type's movement type: heights stay then (as the view's).
        unitMovesKnown: !unread.some((p) => /\.w3u\.json$/i.test(p)),
      };
    })();
    // A project file (an import) before the game's, in the terrain's tileset, as the view's loader reads them.
    const modelOf: ModelOf = async (skin, variation) => {
      const tileset = (await loadTerrain())?.tileset;
      return readTypeModel(skin, variation, (p) => readFile(w3, { path: terrainFile ?? "map/war3map.w3e" }, p, tileset));
    };
    return {
      open,
      groundOnSave: switchedOn(w3, "terrain.units.groundOnSave", SWITCH_DEFAULTS["terrain.units.groundOnSave"]),
      terrain: loadTerrain,
      objects: loadObjects,
      lights: async (list) => {
        const editor = ownEditor();
        if (editor) return editor.handle.objects.doodadLights([...list]);
        return doodadLightsOf(list, (await loadObjects()).skinOf, modelOf);
      },
      surroundings: async (t) => startSurroundings(meleeFiles(w3), t, await read(jsonPathOf(w3, "war3map.doo")).catch(() => null)),
    };
  };

  /** One edit of a placement file. Units: the map stops being a melee map in the same edit (one undo step) when the
   *  World Editor's save would take it off (lib/terrain/meleesave: a player's unit or item, custom gameplay constants,
   *  a start location under water, …), whatever the tool (placing, moving, a new owner, replacing types), and becomes
   *  one again when Studio can tell the editor's save would make it one. The map
   *  script's run after the save would do it too, but a moment later and lost when the project closes first. */
  const editPlaced = async (title: string, key: "doodads" | "units", change: (f: PlacedFile) => void | Promise<void>) => {
    const { root } = requireProject(w3);
    // Every object tool comes through here (remove_objects without liveEditor too).
    refuseLostView(projectTerrain(w3));
    // A project whose map info can't be read is read-only, as its terrain editor (infoLockText).
    const infoProblem = await mapDocProblem(w3, "war3map.w3i");
    if (infoProblem) throw new Error(infoLockText(infoProblem));
    const open = await openAreaTest(w3);
    let before: Placed[] = [];
    let starts: Awaited<ReturnType<typeof settlePlacedEdit>> | null = null;
    const name = key === "units" ? "war3mapUnits.doo" : "war3map.doo", path = jsonPathOf(w3, name);
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    return edits.edit(title, async (read) => {
      const text = await read(path);
      if (text === null) throw new Error(`This project has no ${name}.`);
      const doc = JSON.parse(text) as Record<string, unknown>;
      const list = (doc[key] ??= []) as Placed[];
      await resolveV8SkinIds(w3, doc, list, read);
      splitOwners(list);
      before = key === "doodads" ? structuredClone(list) : [];
      // The open editor holds the doodads as opening the map put them (Snap and Fix Doodads on Load), which the file
      // gets at the next save: the edit starts from there, so it goes by the places shown and writes them along.
      const editor = key === "doodads" ? ownEditor() : null;
      if (editor) await editor.handle.objects.openRules(list);
      const startsBefore = key === "units" ? structuredClone(startLocations(list)) : null;
      // New objects' creation numbers: a split terrain's ranges (a terrain.json that can't be read refuses the edit).
      const idLayout = await loadIdLayout(w3);
      // A partial load (Open Subterrains…): an object placed, moved or removed outside the open subterrains refuses the
      // whole edit here, saying where, rather than the backend's write refusing it after the tool's work.
      const was = open ? new Map(list.map((e) => [e, [e.position[0], e.position[1]] as const])) : null;
      const file: PlacedFile = { name, key, doc, list, json: true, dirty: false, idLayout };
      await change(file);
      if (open && was) {
        const now = new Set(list);
        const moved = list.find((e) => { const p = was.get(e); return (!p || p[0] !== e.position[0] || p[1] !== e.position[1]) && !open(e.position[0], e.position[1]); });
        if (moved) throw new Error(notOpenText(`Nothing was changed: ${String(moved.id)} at`, moved.position[0], moved.position[1]));
        const gone = [...was].find(([e, p]) => !now.has(e) && !open(p[0], p[1]));
        if (gone) throw new Error(notOpenText(`Nothing was changed: ${String(gone[0].id)} at`, gone[1][0], gone[1][1]));
      }
      // And what it writes is what the editor holds after reading it again (a replaced barrel's life as a doodad's): a
      // save then writes the same, which leaves the edit's undo possible.
      if (editor) await editor.handle.objects.openRules(list);
      // The rest as the terrain view's save writes it, open or not (placedsave.ts settlePlacedEdit): starts for the
      // players without one, Units on the Ground on Save, the players and the w3i's flags, version 13 with the doodads'
      // model lights. All from the saved project; the models' lights through the open view's loader where there is one.
      const infoPath = "map/war3map.w3i.json", infoText = key === "units" ? await read(infoPath).catch(() => null) : null;
      const settled = await settlePlacedEdit({ key, doc, list, file, infoText, startsBefore,
        flagsAfter: async (info, placed) => (await savedMelee(meleeFiles(w3), info, placed)).flags }, placedSaveIo(open, read));
      const infoAfter = settled.infoText;
      starts = settled;
      const files = [{ path, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path, text: placedText(doc) }) }];
      if (infoAfter !== null) files.push({ path: infoPath, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path: infoPath, text: infoAfter }) });
      return files;
    }, async (undoing) => {
      // Told as the terrain view's save tells them (it would add the same starts); not again by the edit's undo.
      if (!undoing && starts?.startsNotOpen.length) void w3.window.showWarning(startsNotOpenText(starts.startsNotOpen));
      if (!undoing && starts?.startsAdded.length) void w3.window.showInfo(startsAddedText(starts.startsAdded, starts.surroundingsRead));
      // Doodads block pathing and cast shadows. With no editor open the ground is the project's, as the rebuild finds it.
      if (key === "doodads") return rebuildSoon(() => ({ doodads: before }));
      // Units are on the minimap (start locations, gold mines) and their file is one the record of the derived files
      // names, so `w3proj pack` takes the files for outdated until they are made again. The doodads stay as they are.
      // Doodads that can't be read: no rebuild, as it couldn't tell the shadows' change.
      const doodads = await loadPlacedFile(w3, "war3map.doo", "doodads").then((f) => f?.list ?? [], () => null);
      if (doodads) rebuildSoon(() => ({ doodads }));
    });
  };

  /** One edit of the ground, as the terrain editor would make it: objects follow, derived files
   *  are rebuilt. `change` works on the terrain as it's saved, and gives the corners it changed. */
  const editGround = async (title: string, change: (t: Terrain) => number[], cliffs = false) => {
    const { root } = requireProject(w3);
    const path = projectTerrain(w3);
    if (!path) throw new Error("This project has no war3map.w3e.");
    if (!isTerrainText(path)) throw new Error("This project keeps its terrain raw, so it can't be edited here.");
    const { handle } = await liveEditor();
    // Floating doodads (lily pads, …) follow onto the water where there is water, as the terrain editor puts them.
    const floats = (id: string) => !!handle.objects.type(id)?.floats;
    // Stone walls, gates, icy rocks: the mean of the ground round them (objheights.ts doodadGround).
    const radius = (id: string) => handle.objects.type(id)?.elevRadius ?? 0;
    const own = await ownGroundLists();
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    const states = { before: null as { terrain: Terrain; doodads: Placed[] } | null, after: null as { terrain: Terrain; doodads: Placed[] } | null };
    let corners = 0, moved = 0, specialsRemoved = 0;
    const changed = await edits.edit(title, async (read) => {
      const text = await read(path);
      if (text === null) throw new Error("This project has no war3map.w3e.");
      const bytes = w3eFromText(text), terrain = await applyTilesetWater(w3, parseW3e(bytes));
      // The terrain as it was, read once more (the first reading is the one changed): for the limits and the derived files.
      const was = await applyTilesetWater(w3, parseW3e(bytes));
      let touched = change(terrain);
      // Subterrains closed (Open Subterrains…): the edit changes nothing outside the open ones, as a brush there doesn't.
      const partialNow = ownEditor()?.partial;
      if (partialNow && partialNow.width === terrain.width && partialNow.height === terrain.height) {
        for (const i of partialNow.locked) Object.assign(terrain.corners[i], was.corners[i]);
        touched = touched.filter((i) => partialNow.corners[i] === OPEN_CORNER);
      }
      corners = touched.length;
      if (!touched.length) return [];
      // Enforce Water Height Limits refuses the whole edit, as in the terrain editor: nothing is written.
      const refused = toolWaterRefusal(w3, was, terrain, touched);
      if (refused) throw new Error(refused);
      // With the flag 0 the tileset's own list, and the cliffs' ground tiles, as the World Editor's save writes it (savedTerrain).
      const cliffGround = cliffGroundInUse(terrain, new Map(handle.gameCliffTypes().map((c) => [c.id, c] as const)));
      const files = [{ path, text: w3eToText(writeW3e(savedTerrain(terrain, own.get(terrain.tileset), cliffGround))) }];
      states.before = { terrain: was, doodads: [] };
      states.after = { terrain, doodads: [] };
      for (const [name, key] of [["war3map.doo", "doodads"], ["war3mapUnits.doo", "units"]] as const) {
        const json = `map/${name}.json`, doc = await read(json);
        if (doc === null) continue;
        const parsed = JSON.parse(doc) as Record<string, Placed[]>;
        const list = parsed[key] ?? [];
        if (key === "doodads") states.before.doodads = structuredClone(list);
        const count = followGround(list, terrain, touched, key === "doodads", floats, radius);
        if (key === "doodads") states.after.doodads = list;
        moved += count;
        // A cliff change takes the specials that no longer fit their cliff out, in the same step (as a brush stroke).
        let dropped = 0;
        if (cliffs && key === "doodads") {
          const specials = specialsOf(parsed);
          const sizes = specials.length ? await specialFootprints(w3, specials, (p) => readFile(w3, { path } as EditorDocument, p, terrain.tileset)).catch(() => new Map<string, PathImage>()) : new Map<string, PathImage>();
          dropped = dropFallenSpecials(parsed, terrain, (id) => sizes.get(id), partialNow ? (i) => partialNow.corners[i] === OPEN_CORNER : undefined).length;
          specialsRemoved += dropped;
        }
        // Units that followed the ground are written in the layout of flag 0x4000, as the terrain view's save writes them.
        if (key === "units" && count) savedUnitsLayout(parsed, await storedFlags(read));
        if (count || dropped) files.push({ path: json, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path: json, text: JSON.stringify(parsed) }) });
      }
      return files;
    }, async (undoing) => {
      const from = undoing ? states.after : states.before;
      if (from) rebuildSoon(() => from);
    });
    // Pathing, shadows and the minimap follow a moment after the last edit.
    return { changed, corners, objectsMoved: moved, ...(specialsRemoved ? { specialsRemoved } : {}) };
  };

  /** A place a tool names: [x, y], or a region's middle. */
  const readPlace = async (place: unknown, name: string): Promise<[number, number]> => {
    if (Array.isArray(place) && place.length === 2 && place.every((n) => typeof n === "number" && Number.isFinite(n))) return [place[0], place[1]];
    if (typeof place === "string") {
      const a = (await readArea(w3, { region: place }))!;
      return [(a.left + a.right) / 2, (a.bottom + a.top) / 2];
    }
    throw new Error(`${name} must be [x, y], or a region's name.`);
  };

  /** The places scatter_objects should leave free. */
  const readKeepClear = async (avoid: unknown): Promise<KeepClear[]> => {
    if (avoid === undefined) return [];
    if (!Array.isArray(avoid)) throw new Error("avoid must be a list of places.");
    return Promise.all(avoid.map(async (item: Record<string, unknown>) => {
      if (Array.isArray(item?.points)) {
        const points = item.points as [number, number][];
        if (!points.length || typeof item.width !== "number") throw new Error("A path in avoid needs points and a width.");
        return { points, width: item.width };
      }
      const a = await readArea(w3, item ?? {});
      if (!a) throw new Error("Each place in avoid is a region, a rectangle, or points with a width.");
      return a;
    }));
  };

  /** The open editor's ground and objects, as check_melee and check_path read them (meleefacts.ts). */
  const walkSource = (handle: TerrainEditorHandle): WalkSource => ({
    terrain: handle.terrain,
    pathing: () => handle.pathing(),
    blockers: (objectsOnly) => handle.objects.blockers(objectsOnly),
    list: () => handle.objects.list() as unknown as Placed[],
    baseOf: (id) => handle.objects.baseOf(id),
  });

  /** What stands by the tight or stuck place of a report: usually the reason. */
  const withNeighbour = <T extends { narrowest?: { at: [number, number] }; stuckAt?: [number, number] }>(handle: TerrainEditorHandle, report: T) =>
    neighbourOf(walkSource(handle), report);

  /** All of the map, the border included. */
  const wholeMap = ({ terrain: t }: TerrainEditorHandle) => ({ left: t.offsetX, bottom: t.offsetY, right: t.offsetX + (t.width - 1) * 128, top: t.offsetY + (t.height - 1) * 128 });

  /** The map's playable part, null if it can't be read. */
  const playable = async () => {
    const [info, facts] = await Promise.all([readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json"), terrainFacts(w3)]);
    return info && facts ? playableArea(info, facts) : null;
  };

  /** What a unit can't walk on: the pathing map, and what stands there, which it leaves out. */
  const walkGrid = (handle: TerrainEditorHandle): Promise<Grid> => gridOf(walkSource(handle));

  /** How long Studio waits for a yes. Less than a tool call may take, or the answer goes nowhere. */
  const CONFIRM_TIME = 90_000;

  /** What big changes share, which undo_last_edit doesn't cover: nothing unsaved of the user's,
   *  their yes in Studio, and a checkpoint to go back to. */
  const requireSaved = () => {
    const unsaved = w3.editors.unsavedPaths();
    if (unsaved.length) throw new Error(`Not changed: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes. Ask the user to save or discard them first.`);
  };
  const askUser = async (question: string, yes: string) => {
    requireSaved();
    const asked = Date.now();
    const agreed = await w3.window.confirm(`AI request: ${question}`, yes, CONFIRM_TIME);
    if (agreed) return;
    if (Date.now() - asked >= CONFIRM_TIME - 500) throw new Error("Nobody answered in Studio within 90 seconds, so nothing changed. Tell the user to look there, and try again.");
    throw new Error("The user said no in Studio, so nothing changed. Ask them what they'd like instead.");
  };
  const withConsent = async (question: string, yes: string, setting: string) => {
    // The user can drop the question. What stays is what protects their work.
    if (w3.settings.get<boolean>(setting, true) === false) requireSaved();
    else await askUser(`${question} This can't be undone with AI undo; a checkpoint is made first (where checkpoints are on).`, yes);
    // Without the Checkpoints extension it goes on, warned once a session, like the other checkpoint users.
    return checkpointOrStop(w3, "An AI tool's change");
  };

  let cliffKindsRead: Promise<CliffKind[]> | null = null;
  const cliffKinds = () => (cliffKindsRead ??= w3.game.readText("TerrainArt\\CliffTypes.slk").then((slk) => parseSlk(slk).filter((r) => r.cliffID).map((r) => ({ cliffID: r.cliffID, groundTile: r.groundTile, cliffModelDir: r.cliffModelDir ?? "", texFile: r.texFile ?? "" }))));
  /** Each tileset's own ground list (what a slot is drawn with under the w3e flag "custom tilesets" 0, see groundSlot);
   *  empty when the game's tilesets can't be read (then the file's list counts, as the view draws it). */
  const ownGroundLists = async () => new Map((await (await liveEditor()).handle.tilesets().catch(() => [])).map((s) => [s.id, s.tiles] as const));

  /** What the melee tools go by: units, trees, routes, and how wide things are. */
  const meleeFacts = async (size: number) => {
    const { handle } = await liveEditor("read");
    return { handle, ...(await meleeFactsOf(w3, walkSource(handle), size)) };
  };

  let placeObjects: McpToolHandler = () => undefined;
  /** A placing tool's answer with what it skipped grouped by reason (aitools.ts groupSkipped): the tools that place
   *  hundreds at once would otherwise answer with a line per skipped spot. */
  const briefSkips = (report: unknown) => {
    const r = report as { skipped?: { x: number; y: number; reason: string }[] } & Record<string, unknown>;
    if (!Array.isArray(r?.skipped)) return r as Record<string, unknown>;
    return { ...r, skipped: r.skipped.length, skippedByReason: groupSkipped(r.skipped) };
  };
  const RESERVED = ".w3proj/reserved-areas.json";
  type Reserved = KeepClear & { name: string };
  const readReserved = async () => JSON.parse(await w3.workspace.readText(RESERVED).catch(() => "[]")) as Reserved[];
  /** One change of the reserved areas, as an edit of the AI edit list: undo_last_edit takes it back. Whether it changed. */
  const editReserved = async (title: string, change: (all: Reserved[]) => Reserved[]) => {
    requireProject(w3);
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    return edits.edit(title, async (read) => {
      const text = await read(RESERVED);
      return [{ path: RESERVED, text: JSON.stringify(change(text === null ? [] : JSON.parse(text) as Reserved[]), null, 2) }];
    });
  };
  /** The seed a tool was given, or a new one: the answer says it, so any result can be repeated. */
  const seedOf = (seed: unknown) => (typeof seed === "number" ? seed : Math.floor(Math.random() * 1e9));

  const add = (f: PlacedFile, handle: TerrainEditorHandle, id: string, x: number, y: number, player: number | undefined, asked: Dressing, vary: boolean, random: () => number = Math.random, startGold = DEFAULT_START_GOLD) => {
    // At the height the World Editor saves it with: a ship in water on the surface, anything else (doodads have no
    // movement type) on the ground, a floating doodad on the water where there is water.
    const type = handle.objects.type(id);
    const z = savedUnitZ(type?.moveType, doodadGround(handle.terrain, x, y, !!type?.floats), waterSurfaceAt(handle.terrain, x, y));
    const entry = newEntry(f, id, [x, y, z], player, type?.kind, startGold);
    dress(entry, handle.objects.type(id), asked, vary, random);
    f.list.push(entry);
    return entry;
  };

  /** What the AI tools check placed objects' properties against, as the panel: regions (by name for a waygate) and random
   *  groups (by name too) with their names; a war3map.w3i that can't be read leaves the item tables and groups unchecked. */
  const propLists = async () => {
    const text = await mapStrings(w3).catch(() => (v: string) => v);
    const regionDoc = await readMapDoc<{ regions?: { index: number; name: string }[] }>(w3, "map/war3map.w3r.json").catch(() => null);
    const regions = (regionDoc?.regions ?? []).map((r) => ({ index: r.index, name: text(r.name) }));
    const info = await readMapDocStrict<{ itemTables?: { number: number }[]; unitTables?: RandomGroup[] }>(w3, "map/war3map.w3i.json").then((i) => i ?? {}, () => null);
    const groups = info ? (info.unitTables ?? []).map((g) => ({ ...g, name: text(g.name), positions: Array.isArray(g.positions) ? g.positions : [] })) : null;
    const ctx: PropContext = { tables: info ? (info.itemTables ?? []).map((t) => t.number) : undefined, regions: regions.map((x) => x.index), groups: groups ?? undefined };
    return { lists: { regions, groups: groups ?? [] }, ctx };
  };
  /** The object kind of a placed type in a placement file (units: w3u or w3t; doodads: w3b or w3d), as the panel has it. */
  /** An entry of a type neither the game nor the map knows is typed by its record (unitsEntryKind). */
  const placedKindOf = (handle: TerrainEditorHandle, key: "units" | "doodads") => (entry: Placed) => {
    const t = handle.objects.type(entry.id)?.kind;
    return key === "units" ? unitsEntryKind(entry, t) : (t === "w3b" ? "w3b" : "w3d");
  };

  /** Doodads past the playable map carry a flag: every one on ladder maps does, and no others. */
  const markBackdrop = (entry: Placed, x: number, y: number, edge: Area | null) => {
    if (edge && !inArea(x, y, edge)) (entry as Placed & { flags?: number }).flags = ((entry as Placed & { flags?: number }).flags ?? 2) | OUTSIDE_PLAYABLE;
  };

  /** terrain_screenshot's picture of an editor that is there. */
  const terrainPicture = async (editor: OpenedEditor, args: Record<string, unknown>, hide: ReturnType<typeof hiddenInPicture>) => {
    const area = await readArea(w3, args);
    const size = typeof args.maxSize === "number" && args.maxSize > 0 ? args.maxSize : 1280;
    const angle = args.view === "angled" || args.view === "low" ? args.view : "top";
    let colors = null;
    if (args.overlay === "heights") colors = heightColors(editor.handle.terrain);
    if (args.overlay === "pathing") {
      const [pathing, standing, destructables] = await Promise.all([editor.handle.pathing(), editor.handle.objects.standing(), editor.handle.objects.destructables()]);
      colors = { rgba: pathingColors(pathing.cells, standing, destructables), width: pathing.width, height: pathing.height };
    }
    const data = await editor.screenshot(size, area, angle, colors, hide);
    const image = { type: "image", data, mimeType: "image/png" };
    return area ? [image, { type: "text", text: `Shows ${area.name ?? "the area"} (x ${area.left} to ${area.right}, y ${area.bottom} to ${area.top}), outlined, with north up.` }] : image;
  };

  ctx.subscriptions.push(
    w3.mcp.registerTool("terrain_screenshot", async (args) => {
      const hide = hiddenInPicture(args.hide);
      // A project can have two terrain files: the picture is of the one asked for, else the one in front, else an open one.
      const project = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
      const path = pictureTarget(args.file, w3.editors.activePath(), TERRAIN_PATHS.filter((p) => project.has(p)), (p) => !!editorOf(p));
      // An open terrain tab is pictured where it is, behind the user's tab if need be; one that has to be opened
      // first comes to the front for that, and the tab the user had in front is shown again after.
      const front = w3.editors.activePath();
      const open = path ? editorOf(path) : null;
      if (open) await open.ready();
      const editor = open ?? await liveEditor("edit", path ?? undefined);
      try {
        return await terrainPicture(editor, args, hide);
      } finally {
        if (front && w3.editors.activePath() !== front && w3.editors.openPaths().includes(front)) await w3.editors.open(front);
      }
    }),
    w3.mcp.registerTool("replace_objects", async (args) => {
      const swaps = args.swaps as Record<string, string> | undefined;
      if (!swaps || typeof swaps !== "object" || !Object.keys(swaps).length) throw new Error("swaps must say what becomes what, like {\"LTlt\": \"FTtw\"}.");
      const area = await readArea(w3, args);
      const { handle } = await liveEditor();
      const look = (id: string) => handle.objects.type(id);
      for (const to of Object.values(swaps)) if (!look(to)) throw new Error(`"${to}" isn't an object type here. list_objects gives them.`);
      let changed = 0;
      await editPlaced(`Replace ${Object.keys(swaps).join(", ")}`, fileKey(args.kind ?? "doodads"), async (f) => {
        const was = new Map(f.list.map((p) => [p, p.id]));
        const copies = new Map(f.list.map((p) => [p, structuredClone(p)]));
        changed = replaceByType(f.list as Parameters<typeof replaceByType>[0], swaps, area, look);
        if (!changed) throw new Error("Nothing placed matches that.");
        // Swapped doodads go on their new grid, facing and scale range, as in the editor's Replace, and one whose new
        // footprint would cover another object's stays as it was, as there.
        if (fileKey(args.kind ?? "doodads") === "doodads") await handle.objects.settleDoodads(f.list.filter((p) => was.get(p) !== p.id), { place: true, scale: true });
        // A swapped unit goes on its new type's building grid (a gold mine, a building), as the editor's Replace does.
        if (fileKey(args.kind ?? "doodads") === "units") {
          for (const p of f.list.filter((q) => was.get(q) !== q.id)) {
            const [gx, gy] = await handle.objects.buildingSpot(p.id, p.position[0], p.position[1]);
            if (gx !== p.position[0] || gy !== p.position[1]) p.position = [gx, gy, heightAt(handle.terrain, gx, gy)];
          }
        }
        // One whose new footprint would cover another object's stays as it was, as in the editor's Replace Doodads and
        // Replace Units.
        changed -= await handle.objects.sendBackCrowded(f.list, copies, fileKey(args.kind ?? "doodads"));
        if (!changed) throw new Error("Nothing was replaced: each new footprint would cover another object's, which the World Editor's Replace refuses too.");
      });
      return { changed };
    }),
    w3.mcp.registerTool("new_map", async (args) => {
      const open = w3.workspace.project()?.root.replace(/[\\/]+$/, "") ?? null;
      const here = open?.includes("\\") || open?.includes("/") ? open.replace(/[\\/][^\\/]*$/, "") : null;
      const data = await loadTilesets(w3);
      const o = mapChoices(args, data, here);
      if (await w3.backend.invoke<boolean>("fs_exists", { path: o.dir })) throw new Error(`${o.dir} already exists. Give another name or folder.`);
      const [playableWidth, playableHeight] = playableOf(o.width, o.height);
      const plan = {
        name: o.name, folder: o.dir, width: o.width, height: o.height, playableWidth, playableHeight, tileset: o.tileset, baseTile: o.baseTile,
        cliffLevel: o.layer, water: o.water, hills: o.noise, script: o.lua ? "lua" : "jass",
      };
      if (args.dryRun === true) return plan;
      await askUser(`create the map "${o.name}" (${o.width} × ${o.height}) in ${o.dir} and switch to it?${open ? " The open project closes, and stays as it was saved." : ""}`, "Create map");
      await w3.window.withProgress(`Creating ${o.name}…`, () => createMap(w3, o));
      return { ...plan, opened: w3.workspace.project()?.root ?? null };
    }),
    w3.mcp.registerTool("set_tileset", async ({ tileset, replaceTiles, dryRun }) => {
      if (typeof tileset !== "string") throw new Error("tileset must be a letter; terrain_info lists them.");
      requireProject(w3);
      // A dry run only reads; the change itself is refused on a lost view (before and after the question).
      const { handle, locked } = await liveEditor("read");
      const sets = await handle.tilesets();
      const set = sets.find((s) => s.id === tileset);
      if (!set) throw new Error(`"${tileset}" isn't a tileset. They are: ${sets.map((s) => `${s.id} (${s.name})`).join(", ")}.`);
      const t = handle.terrain, old = sets.find((s) => s.id === t.tileset);
      const swap = replaceTiles !== false, before = [...t.groundTiles];
      const { tiles, kept } = swap ? swapTiles(before, old?.tiles ?? [], set.tiles) : { tiles: before, kept: [] };
      const plan = { tileset: set.id, name: set.name, tiles: before.map((from, i) => ({ from, to: tiles[i] })), keptFromOtherTilesets: kept };
      if (dryRun === true) return plan;
      refuseLostView(projectTerrain(w3));
      if (locked) throw new Error(locked);
      const stays = kept.length ? `, keeping ${kept.join(", ")}` : "";
      await withConsent(`change the tileset from ${old?.name ?? t.tileset} to ${set.name}${swap ? `, replacing its ground tiles${stays}` : ""}?`, "Change tileset", "mcp.confirmTileset");
      refuseLostView(projectTerrain(w3));
      // An unreadable map info (war3map.w3i) refuses the change before the editor or any file is touched.
      const infoProblem = await mapDocProblem(w3, "war3map.w3i");
      if (infoProblem) throw new Error(`${infoProblem}. Nothing was changed.`);
      handle.setTileset(set.id);
      // The custom tiles flag follows the new list and tileset in both (see customTilesFlag), in the same undo step.
      if (swap) handle.replaceGroundTiles(tiles);
      await handle.setMapTileset(set.id);
      await w3.editors.saveAll();
      return { ...plan, groundTiles: t.groundTiles };
    }),
    w3.mcp.registerTool("clean_up_tiles", async ({ tiles, cliffs, replace, dryRun }) => {
      for (const [name, v] of [["tiles", tiles], ["cliffs", cliffs], ["dryRun", dryRun]] as const) {
        if (v !== undefined && typeof v !== "boolean") throw new Error(`${name} must be true or false.`);
      }
      if (replace !== undefined && (typeof replace !== "object" || replace === null || Array.isArray(replace) || !Object.values(replace).every((v) => typeof v === "string"))) {
        throw new Error("replace must name ground tiles, like {\"Lgrs\": \"Ldrt\"}: Lgrs goes, its corners and cliffs get Ldrt.");
      }
      requireProject(w3);
      const path = projectTerrain(w3);
      if (!path) throw new Error("This project has no war3map.w3e.");
      if (!isTerrainText(path)) throw new Error("This project keeps its terrain raw, so it can't be edited here.");
      // A dry run only reads; the change itself is refused on a lost view, read-only and with subterrains closed.
      const { handle, locked } = await liveEditor("read");
      // The game's cliff types: which ground tile each belongs to (the art fields aren't needed here).
      const types = new Map<string, CliffType>((await cliffKinds()).map((k) => [k.cliffID, { cliffID: k.cliffID, groundTile: k.groundTile, cliffModelDir: "", rampModelDir: "", texDir: "", texFile: "" }]));
      const own = new Map((await handle.tilesets().catch(() => [])).map((s) => [s.id, s.tiles] as const));
      const opts = { tiles: tiles !== false, cliffs: cliffs !== false, replace: new Map(Object.entries((replace ?? {}) as Record<string, string>)) };
      const plan = (t: Terrain) => cleanUpTiles(t, types, opts, own.get(t.tileset));
      // As saved: the change is made on the file (and refused while the editor has unsaved edits).
      if (dryRun === true) return { ...plan(parseW3e(w3eFromText(await w3.workspace.readText(path)))), dryRun: true };
      refuseLostView(path);
      if (locked) throw new Error(locked);
      if (handle.partial) throw new Error(PARTIAL_PALETTE);
      const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
      let done: TileCleanup | null = null, before: RebuildFrom | null = null;
      const changed = await edits.edit("Clean up ground tiles and cliff types", async (read) => {
        const text = await read(path);
        if (text === null) throw new Error("This project has no war3map.w3e.");
        const bytes = w3eFromText(text), terrain = parseW3e(bytes);
        done = plan(terrain);
        if (!done.removedTiles.length && !done.removedCliffTypes.length) return [];
        const doo = await read("map/war3map.doo.json");
        before = { terrain: parseW3e(bytes), doodads: doo === null ? [] : ((JSON.parse(doo) as { doodads?: Placed[] }).doodads ?? []) };
        // With the flag 0 the tileset's own list, and the cliffs' ground tiles, as the World Editor's save writes it.
        return [{ path, text: w3eToText(writeW3e(savedTerrain(terrain, own.get(terrain.tileset), cliffGroundInUse(terrain, types)))) }];
      }, async () => {
        // A replaced tile can change pathing (a tile's own flags) and the minimap's colours.
        const from = before;
        if (from) rebuildSoon(() => from);
      });
      return { ...done!, changed, undo: "undo_last_edit takes it back." };
    }),
    w3.mcp.registerTool("resize_map", async ({ left, right, bottom, top, border, dryRun }) => {
      const side = (n: unknown) => (n === undefined ? 0 : n);
      const asked = [left, right, bottom, top].map(side) as Sides;
      if (!asked.every((n) => Number.isInteger(n))) throw new Error("left, right, bottom and top must be whole numbers of tiles.");
      if (border !== undefined && !(Array.isArray(border) && border.length === 4 && border.every((n) => Number.isInteger(n) && n >= 0))) throw new Error("border must be [left, right, bottom, top].");
      requireProject(w3);
      // A dry run only reads; the resize itself is refused on a lost view (before and after the question).
      const { handle, locked } = await liveEditor("read");
      const t = handle.terrain;
      const info = await readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json");
      // Growth past the coordinate limit is refused (resizeProblem), not cut to it.
      const change = asked, complements = (border ?? info?.cameraComplements ?? [0, 0, 0, 0]) as Sides;
      const same = change.every((n) => n === 0) && complements.every((n, k) => n === info?.cameraComplements?.[k]);
      if (same) throw new Error("That changes nothing.");
      const problem = resizeProblem(t, change, complements);
      if (problem) throw new Error(problem);
      const [width, height] = resizedSize(t, change);
      const removed = await handle.resizeRemovals(change, complements);
      const grows = change.some((n) => n > 0);
      const result = {
        width, height, border: complements, playable: playableSize({ ...t, width: width + 1, height: height + 1 }, complements), objectsRemoved: removed,
        ...(grows ? { note: "New ground copies the map's edge beside it (height, cliff level, water and tiles), as the World Editor adds it. Paint and shape it afterwards." } : {}),
        ...(handle.partial ? { closedSubterrains: "Some subterrains are closed: objectsRemoved counts the open ones' objects only. The resize opens every subterrain for itself (asking again if the closed ones hold more objects it removes) and closes them again afterwards." } : {}),
      };
      if (dryRun === true) return result;
      refuseLostView(projectTerrain(w3));
      if (locked) throw new Error(locked);
      const checkpointed = await withConsent(`resize the map from ${t.width - 1} × ${t.height - 1} to ${width} × ${height}${removed ? `, removing ${removed} object${removed === 1 ? "" : "s"} outside it` : ""}? Undo Resize in Studio takes it back until Studio closes.`, "Resize map", "mcp.confirmResize");
      refuseLostView(projectTerrain(w3));
      const done = await w3.window.withProgress("Changing the map size", () => handle.resizeMap(change, complements));
      return { ...result, objectsRemoved: done.removed, undo: `undo_last_edit doesn't cover this. The user can take the resize back with Undo Resize (or Ctrl+Z in the terrain editor) until Studio closes; ${checkpointed ? "the checkpoint just made stays." : "no checkpoint was made: the Checkpoints extension is off."}` };
    }),
    w3.mcp.registerTool("check_path", async ({ from, to, unitSize, movement }) => {
      await refusePartial("check_path");
      if (movement !== undefined && movement !== "walk" && movement !== "float") throw new Error('movement must be "walk" or "float".');
      const [start, goal] = [await readPlace(from, "from"), await readPlace(to, "to")];
      const size = typeof unitSize === "number" && unitSize >= 0 ? unitSize : DEFAULT_UNIT_SIZE;
      const { handle } = await liveEditor("read");
      return pathReport(walkSource(handle), start, goal, size, movement ?? "walk");
    }),
    w3.mcp.registerTool("check_route", async ({ points, unitSize, corridorWidth }) => {
      if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number"))) throw new Error("points must be at least two [x, y].");
      await refusePartial("check_route");
      const { handle } = await liveEditor("read");
      const size = typeof unitSize === "number" && unitSize >= 0 ? unitSize : DEFAULT_UNIT_SIZE, wide = typeof corridorWidth === "number" && corridorWidth > 0 ? corridorWidth : 400;
      return withNeighbour(handle, checkRoute(await walkGrid(handle), points as [number, number][], size, wide));
    }),
    w3.mcp.registerTool("find_pockets", async (args) => {
      await refusePartial("find_pockets");
      const { handle } = await liveEditor("read");
      const grid = await walkGrid(handle), bounds = await playable().catch(() => null);
      // What's past the playable part isn't ground anyone walks on.
      if (bounds) for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
        if (!inArea(grid.offsetX + (x + 0.5) * 32, grid.offsetY + (y + 0.5) * 32, bounds)) grid.blocked[y * grid.width + x] = 1;
      }
      const size = typeof args.unitSize === "number" && args.unitSize >= 0 ? args.unitSize : DEFAULT_UNIT_SIZE;
      const found = findPockets(grid, size, await readArea(w3, args), typeof args.smallest === "number" ? args.smallest : 16);
      const t = handle.terrain;
      const levelAt = ([x, y]: readonly number[]) => t.corners[Math.round((y - t.offsetY) / 128) * t.width + Math.round((x - t.offsetX) / 128)]?.layer;
      const main = found.mainAt ? levelAt(found.mainAt) : undefined;
      return {
        ...found,
        pockets: found.pockets.map((p) => {
          const level = levelAt(p.somewhereInside);
          return { ...p, cliffLevel: level, ...(main !== undefined && level > main ? { highGround: true, note: "Above the main ground with no way up: fine for a mesa, or give it a ramp." } : {}) };
        }),
      };
    }),
    w3.mcp.registerTool("reserve_area", async (args) => {
      const { name } = args;
      if (typeof name !== "string" || !name.trim()) throw new Error("reserve_area needs a name.");
      if (args.mirror !== undefined && typeof args.mirror !== "boolean") throw new Error("mirror must be true or false.");
      const [place] = await readKeepClear([args]);
      const own = name.trim(), twinName = `${own} (twin)`;
      // The twin: the place turned 180° around the map's middle, kept as its own area, by the name and " (twin)".
      const twin = args.mirror === true ? twinKeep(place, wholeMap((await liveEditor("read")).handle)) : null;
      // A place that is its own twin (centred on the map) is kept once.
      const same = twin !== null && JSON.stringify(twin) === JSON.stringify(place);
      const changed = await editReserved(`Reserve "${own}"`, (all) => [
        ...all.filter((r) => r.name !== own && (!twin || r.name !== twinName)),
        { ...place, name: own },
        ...(twin && !same ? [{ ...twin, name: twinName }] : []),
      ]);
      const said = twin && !same ? `"${own}" and its twin "${twinName}"` : `"${own}"`;
      return changed ? `${said} stay${twin && !same ? "" : "s"} free from now on.` : `${said} ${twin && !same ? "were" : "was"} reserved like this already.`;
    }),
    w3.mcp.registerTool("release_area", async ({ name }) => {
      await editReserved(`Release "${String(name)}"`, (all) => {
        const rest = all.filter((r) => r.name !== name);
        if (rest.length === all.length) throw new Error(`No area is reserved as "${String(name)}".`);
        return rest;
      });
      return `Released "${String(name)}".`;
    }),
    w3.mcp.registerTool("list_reserved_areas", readReserved),
    w3.mcp.registerTool("fill_rows", async (args, call) => {
      const { id, spacingX, spacingY, jitter, facing } = args;
      if (typeof spacingX !== "number" || typeof spacingY !== "number" || spacingX <= 0 || spacingY <= 0) throw new Error("spacingX and spacingY must be above 0.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("fill_rows needs a region, or left, bottom, right and top.");
      const seed = seedOf(args.seed), keep = await readReserved();
      if (args.inWater !== undefined && typeof args.inWater !== "boolean") throw new Error("inWater must be true or false.");
      const free = rowSpots(area, spacingX, spacingY, givenNumber("jitter", jitter, { min: 0, max: Infinity, fallback: 0 }), seededRandom(seed)).filter((s) => !isKeptClear(s.x, s.y, keep));
      // Spots on water (all four corners of the tile under them) are left out and counted, unless inWater asks for them.
      const ground = (await liveEditor("read")).handle.terrain;
      const { dry: spots, wet } = args.inWater === true ? { dry: free, wet: 0 } : splitWater(free, (x, y) => groundKind(ground, x, y) === "water");
      if (!spots.length && wet) throw new Error(`Nothing was placed: all ${wet} spots are in water (inWater: true places them there).`);
      const objects = spots.map((s) => ({ id, x: s.x, y: s.y, ...(facing !== undefined ? { facing } : {}) }));
      return { seed, ...briefSkips(await placeObjects({ kind: args.kind, objects, ignoreRoom: args.ignoreRoom, seed, mirror: args.mirror }, call)), skippedInWater: wet };
    }),
    w3.mcp.registerTool("fill_forest", async (args) => {
      const ids = args.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === "string" && i.length === 4)) throw new Error("ids must list tree types of four characters, like LTlt. list_objects with trees gives the tileset's.");
      await refusePartial("fill_forest");
      const thinning = thinningOf(args.targetCount, args.thin);
      const waysWide = args.ways === 0 ? 0 : givenNumber("ways", args.ways, { min: 192, max: 2000, fallback: 448 });
      const limit = givenNumber("limit", args.limit, { min: 1, max: 20000, whole: true, fallback: 8000 });
      const reserved = await readReserved();
      const keep = [...await readKeepClear(args.avoid), ...reserved];
      if (!keep.length) throw new Error("Nothing is reserved, so the whole map would become forest. Reserve the bases, mines, ways, clearings and shops first (reserve_area), then fill what is left.");
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const { handle } = await liveEditor();
      const whole = wholeMap(handle), edge = await playable().catch(() => null), t = handle.terrain;
      const inside = (x: number, y: number) => (args.border === true || !edge || inArea(x, y, edge)) && !onBoundary(t, x, y);
      // The kept places by name, each by its middle: the ways run between these.
      const anchors = reserved.map((r) => ({ name: r.name, at: ("points" in r ? r.points[Math.floor(r.points.length / 2)] : [(r.left + r.right) / 2, (r.bottom + r.top) / 2]) as [number, number] }));
      const grid = await walkGrid(handle);
      let placed = 0, noRoom = 0, thinnedFrom: number | null = null, plan: ReturnType<typeof forestPlan> | null = null;
      const counts = new Map<string, number>();
      const report = () => ({
        ways: plan!.ways.map((w) => ({ from: w.from, to: w.to, length: w.length })),
        ...(plan!.unreached.length ? { unreached: plan!.unreached, unreachedNote: "No way on foot joins these reserved places to the others as the ground is (water or cliffs between): nothing was left free toward them. Build the crossing (set_ramp, set_water with mode shallow), reserve it, and fill again." } : {}),
        waysWide,
      });
      const fill = async (f: PlacedFile | null) => {
        const room = await handle.objects.occupancy();
        await Promise.all((ids as string[]).map((id) => handle.objects.ready(id)));
        const types = (ids as string[]).map((id) => {
          const type = handle.objects.type(id);
          if (!type) throw new Error(`"${id}" isn't an object type here. list_objects gives them.`);
          return { id, type };
        });
        const sizes = await Promise.all(types.map(({ id, type }) => room.footprint(type.kind, id)));
        const open = types.filter((_, i) => !sizes[i]).map((x) => x.id);
        if (open.length) throw new Error(`${open.join(", ")} ha${open.length === 1 ? "s" : "ve"} no pathing footprint, so a forest of ${open.length === 1 ? "it" : "them"} walls nothing in: take trees (list_objects with trees).`);
        const spacing = Math.max(64, ...sizes.map((fp) => Math.max(fp!.width, fp!.height) * 32));
        plan = forestPlan(grid, {
          anchors, kept: (x, y) => isKeptClear(x, y, keep), inside, ways: waysWide, spacing,
          ...(args.mirror === true ? { twin: (x: number, y: number) => twinOf(x, y, whole) } : {}),
        });
        // Fewer trees than the land takes: a random part of the spots (a spot and its twin together with mirror).
        if (thinning.target !== undefined || thinning.keep !== undefined) {
          thinnedFrom = plan.spots.length;
          plan = { ...plan, spots: thinSpots(plan.spots, thinning, random, args.mirror === true ? (x, y) => twinOf(x, y, whole) : undefined) };
        }
        if (plan.spots.length > limit) throw new Error(`Nothing was planted: the forest would take ${plan.spots.length.toLocaleString("en-US")} trees, more than the limit of ${limit.toLocaleString("en-US")}. Reserve more, or raise limit (at most 20,000).`);
        for (const asked of plan.spots) {
          const { id, type } = types[Math.floor(random() * types.length)];
          const facing = type.fixedRot ?? random() * 360, angle = (facing * Math.PI) / 180;
          const spot = await handle.objects.placedSpot(type.kind, id, asked.x, asked.y, angle);
          if (!isBackdrop(type.kind, spot.x, spot.y, edge, whole) && !(await room.fits(type.kind, id, spot.x, spot.y, angle))) { noRoom++; continue; }
          placed++;
          counts.set(id, (counts.get(id) ?? 0) + 1);
          if (!f) continue;
          await room.mark(type.kind, id, spot.x, spot.y, angle);
          const entry = add(f, handle, id, spot.x, spot.y, undefined, { facing }, true, random);
          await handle.objects.settleDoodads([entry], { place: true, scale: true });
          markBackdrop(entry, entry.position[0], entry.position[1], edge);
        }
        if (!placed) throw new Error("There's no free ground left for forest: everything is reserved, kept as a way, or taken.");
      };
      if (args.dryRun === true) { await fill(null); return { wouldPlant: placed, ...(thinnedFrom !== null ? { spotsBeforeThinning: thinnedFrom } : {}), byType: Object.fromEntries(counts), spotsWithoutRoom: noRoom, ...report(), seed }; }
      await editPlaced(`Fill the land with forest (${(ids as string[]).join(", ")})`, "doodads", fill);
      return { planted: placed, ...(thinnedFrom !== null ? { spotsBeforeThinning: thinnedFrom } : {}), byType: Object.fromEntries(counts), spotsWithoutRoom: noRoom, ...report(), seed, next: "check_melee measures the open ground and each camp's shelter now; map_layout shows the result as a plan." };
    }),
    w3.mcp.registerTool("melee_motif", async ({ kind }) => {
      if (kind !== undefined && !MOTIF_KINDS.includes(kind as MotifKind)) throw new Error(`kind must be one of: ${MOTIF_KINDS.join(", ")}.`);
      const all = motifs as Motifs;
      return {
        ...(kind === undefined ? all : { [kind as MotifKind]: all[kind as MotifKind] }),
        measures: MOTIF_NOTES,
        note: "Each number is given as low, usual and high: the median, and the span the middle eight in ten of the game's two-player melee maps' places lie in. Build a place inside its spans (make_pocket takes a clearing's radius and a mouth's width; set_cliff_level and fill_forest make the walls), then check_melee measures the result.",
      };
    }),
    w3.mcp.registerTool("map_layout", async (args) => {
      await refusePartial("map_layout");
      const f = await meleeFacts(32);
      const { handle } = f, t = handle.terrain;
      const [pathing, standing, destructables] = await Promise.all([handle.pathing(), handle.objects.standing(), handle.objects.destructables()]);
      const edge = await playable().catch(() => null);
      const size = givenNumber("maxSize", args.maxSize, { min: 256, max: 4096, whole: true, fallback: 1536 });
      const scale = Math.max(1, Math.min(8, Math.floor(size / Math.max(pathing.width, pathing.height))));
      const starts = f.units.filter((u) => u.id === "sloc"), mines = f.units.filter((u) => u.id === "ngol");
      const at = (u: { x: number; y: number }): [number, number] => [u.x, u.y];
      const camps = campsOf(f.units, { level: f.levels });
      const cellAt = (i: number): [number, number] => [t.offsetX + ((i % pathing.width) + 0.5) * 32, t.offsetY + (Math.floor(i / pathing.width) + 0.5) * 32];
      const picture = layoutPicture({
        width: pathing.width, height: pathing.height, offsetX: t.offsetX, offsetY: t.offsetY,
        noWalk: (i) => (pathing.cells[i] & NO_WALK) !== 0, water: (i) => groundKind(t, ...cellAt(i)) !== "land",
        trees: destructables, standing,
        border: (i) => { const [x, y] = cellAt(i); return (!!edge && !inArea(x, y, edge)) || onBoundary(t, x, y); },
        starts: starts.map(at), mines: mines.map(at),
        shops: f.units.filter((u) => u.player === 27 && u.id !== "ngol" && u.id !== "sloc").map(at),
        camps: camps.map((c) => ({
          centre: c.centre, level: c.level, guard: mines.some((m) => Math.hypot(m.x - c.centre[0], m.y - c.centre[1]) < 750),
          // As far as its creeps see: Camp mode's range, a creep's own, or the game's for its type.
          sight: Math.max(...c.creeps.map((u) => (u.acquisition > 0 ? u.acquisition : u.acquisition === -2 ? CAMP_SIGHT : f.sights(u.id) ?? 600))),
        })),
        routes: f.routes.flatMap((r) => (r.points ? [r.points] : [])),
      }, scale);
      const png = await encodePng(picture.width, picture.height, picture.rgba);
      let binary = "";
      for (let i = 0; i < png.length; i += 0x8000) binary += String.fromCharCode(...png.subarray(i, i + 0x8000));
      return [{ type: "image", data: btoa(binary), mimeType: "image/png" }, {
        type: "text",
        text: `The whole map as a plan, north up, ${picture.width} x ${picture.height} pixels: ${scale} pixel${scale === 1 ? "" : "s"} for 32 world units, x ${t.offsetX} at the left edge, y ${t.offsetY} at the bottom. ${LAYOUT_LEGEND}. `
          + `${starts.length} start${starts.length === 1 ? "" : "s"}, ${mines.length} mine${mines.length === 1 ? "" : "s"}, ${camps.length} camp${camps.length === 1 ? "" : "s"}, ${f.routes.filter((r) => r.points).length} route${f.routes.filter((r) => r.points).length === 1 ? "" : "s"}.`,
      }];
    }),
    w3.mcp.registerTool("make_pocket", async (args, call) => {
      const { id, x, y } = args;
      if (typeof id !== "string" || id.length !== 4) throw new Error("id must be a tree type of four characters, like LTlt. list_objects gives the tileset's.");
      if (typeof x !== "number" || typeof y !== "number") throw new Error("make_pocket needs x and y: the middle of the clearing.");
      const radius = givenNumber("radius", args.radius, { min: 256, max: 1500, fallback: 448 });
      const opening = givenNumber("opening", args.opening, { min: 192, max: 1500, fallback: 384 });
      const rings = givenNumber("thickness", args.thickness, { min: 1, max: 6, whole: true, fallback: 2 });
      const { handle } = await liveEditor("read");
      const type = handle.objects.type(id);
      if (!type) throw new Error(`"${id}" isn't an object type here. list_objects gives them.`);
      const fp = await (await handle.objects.occupancy()).footprint(type.kind, id);
      if (!fp) throw new Error(`${id} has no pathing footprint, so it walls nothing in: take a tree (list_objects, a destructable of the tileset).`);
      const spacing = Math.max(64, Math.max(fp.width, fp.height) * 32);
      // The mouth: toward what was asked, else toward the middle of the map, where the players come from.
      const whole = wholeMap(handle);
      const direction = typeof args.direction === "number" ? args.direction
        : (Math.atan2((whole.bottom + whole.top) / 2 - y, (whole.left + whole.right) / 2 - x) * 180) / Math.PI;
      const seed = seedOf(args.seed);
      const objects = pocketSpots(x, y, radius, opening, direction, rings, spacing).map((s) => ({ id, x: s.x, y: s.y }));
      const report = briefSkips(await placeObjects({ kind: "doodads", objects, ignoreRoom: false, ignoreReserved: args.ignoreReserved, seed, mirror: args.mirror }, call));
      return { clearing: { x, y, radius }, mouth: { direction: Math.round(((direction % 360) + 360) % 360), opening }, rings, spacing, seed, ...report };
    }),
    w3.mcp.registerTool("list_ground_tiles", async ({ filter }) => {
      const { handle } = await liveEditor("read");
      const wanted = typeof filter === "string" ? filter.toLowerCase() : "";
      const seen = new Map<string, string[]>();
      for (const s of await handle.tilesets()) for (const id of s.tiles) seen.set(id, [...(seen.get(id) ?? []), s.name]);
      const inMap = handle.terrain.groundTiles;
      const cliffs = new Set((await cliffKinds()).map((k) => k.groundTile));
      return {
        inMap, free: 16 - inMap.length,
        tiles: [...seen].filter(([id, sets]) => !wanted || id.toLowerCase().includes(wanted) || sets.some((n) => n.toLowerCase().includes(wanted))).map(([id, tilesets]) => ({ id, ...(cliffs.has(id) ? { cliff: true } : {}), tilesets, ...(inMap.includes(id) ? { inMap: true } : {}) })),
      };
    }),
    w3.mcp.registerTool("paint_path", async (args) => {
      const { tile, points, width, edge, flatten } = args;
      if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Ldrt. terrain_info lists them.");
      if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number"))) throw new Error("points must be at least two [x, y].");
      const known = (await (await liveEditor()).handle.tilesets()).flatMap((s) => s.tiles);
      if (!known.includes(tile)) throw new Error(`"${tile}" isn't one of the game's ground tiles. terrain_info lists them.`);
      const across = givenNumber("width", width, { min: 0, max: Infinity, above: true, fallback: 256 });
      const fray = givenNumber("edge", edge, { min: 0, max: 1, fallback: 0.4 });
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      return { seed, ...await editGround(`Paint a path of ${tile}`, withTwin(args.mirror, { points: points as [number, number][], width: across }, (t, line) => withCliffTypes(t, paintPath(t, line.points as [number, number][], across, groundSlot(t, tile, kinds, own.get(t.tileset)), fray, flatten === true, random), kinds))) };
    }),
    w3.mcp.registerTool("paint_terrain", async (args) => {
      const { tile } = args;
      if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Lgrs. terrain_info lists them.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("paint_terrain needs a region, or left, bottom, right and top.");
      const known = (await (await liveEditor()).handle.tilesets()).flatMap((s) => s.tiles);
      if (!known.includes(tile)) throw new Error(`"${tile}" isn't one of the game's ground tiles. terrain_info lists them.`);
      const edge = givenNumber("edge", args.edge, { min: 0, max: 1, fallback: 0.3 });
      const shape = args.shape === "box" ? "box" : "ellipse";
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      return { seed, ...await editGround(`Paint ${tile} in ${area.name ?? "an area"}`, withTwin(args.mirror, area, (t, a) => withCliffTypes(t, paintCorners(t, a, shape, groundSlot(t, tile, kinds, own.get(t.tileset)), edge, random), kinds))) };
    }),
    w3.mcp.registerTool("sculpt_terrain", async (args) => {
      const { mode, amount } = args;
      if (mode !== "raise" && mode !== "lower" && mode !== "flatten" && mode !== "smooth" && mode !== "roughen") throw new Error("mode must be raise, lower, flatten, smooth or roughen.");
      if (amount !== undefined && (typeof amount !== "number" || !Number.isFinite(amount))) throw new Error("amount must be a number.");
      if (typeof amount === "number" && mode !== "flatten" && (amount <= 0 || amount > 1000)) throw new Error("amount must be above 0, at most 1000.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("sculpt_terrain needs a region, or left, bottom, right and top.");
      const shape = args.shape === "box" ? "box" : "ellipse";
      if (mode === "roughen") {
        const seed = seedOf(args.seed), random = seededRandom(seed);
        // symmetric: both halves get the same bump at mirrored corners (the noise is of a place and the seed, so the twin's
        // call draws it alike); it also changes the twin place, as mirror does.
        const symmetric = args.symmetric === true;
        return { seed, ...await editGround(`Roughen ground in ${area.name ?? "an area"}`, withTwin(symmetric ? true : args.mirror, area, (t, a) => roughenCorners(t, a, shape, typeof amount === "number" ? amount : 24, random, symmetric ? seed : undefined))) };
      }
      if (args.symmetric !== undefined) throw new Error("symmetric is for roughen. The other modes take mirror, which gives both halves the same shape.");
      if (args.hardEdge !== undefined && typeof args.hardEdge !== "boolean") throw new Error("hardEdge must be true or false.");
      return editGround(`${mode[0].toUpperCase()}${mode.slice(1)} ground in ${area.name ?? "an area"}`, withTwin(args.mirror, area, (t, a) => sculptCorners(t, a, shape, mode, typeof amount === "number" ? amount : undefined, args.hardEdge === true)));
    }),
    w3.mcp.registerTool("set_cliff_level", async (args) => {
      const { level, by, cliffTile } = args;
      if ((level === undefined) === (by === undefined)) throw new Error("Give level, or by: one of them.");
      for (const n of [level, by]) if (n !== undefined && !Number.isInteger(n)) throw new Error("level and by must be whole numbers.");
      if (cliffTile !== undefined && typeof cliffTile !== "string") throw new Error("cliffTile must be a ground tile, like Lrok.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("set_cliff_level needs a region, or left, bottom, right and top.");
      const kinds = await cliffKinds(), own = await ownGroundLists();
      const target = { level: level as number | undefined, by: by as number | undefined };
      return editGround(`Cliffs in ${area.name ?? "an area"}`, withTwin(args.mirror, area, (t, a) => setCliffs(t, a, args.shape === "box" ? "box" : "ellipse", target, kinds, cliffTile, own.get(t.tileset))), true);
    }),
    w3.mcp.registerTool("set_cliff_type", async (args) => {
      const { tile } = args;
      if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Ldrt. list_ground_tiles marks those with a cliff.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("set_cliff_type needs a region, or left, bottom, right and top.");
      const kinds = await cliffKinds(), own = await ownGroundLists();
      return editGround(`Cliffs of ${tile} in ${area.name ?? "an area"}`, withTwin(args.mirror, area, (t, a) => setCliffType(t, a, args.shape === "box" ? "box" : "ellipse", tile, kinds, own.get(t.tileset))));
    }),
    w3.mcp.registerTool("set_water", async (args) => {
      const { mode, points, width } = checkWaterArgs(args);
      const area = points ? null : await readArea(w3, args);
      if (!points && !area) throw new Error("set_water needs points, a region, or left, bottom, right and top.");
      const place = area ?? { points: points!, width };
      const kinds = await cliffKinds();
      const where = area ? area.name ?? "an area" : "a line";
      return editGround(`${mode === "dry" ? "Dry out" : `${mode[0].toUpperCase()}${mode.slice(1)} water in`} ${where}`, withTwin(args.mirror, place, (t, where_) => setWater(t, where_, args.shape === "box" ? "box" : "ellipse", mode, kinds)), true);
    }),
    w3.mcp.registerTool("rebuild_map", async (args) => {
      // The parts `w3proj rebuild` has, made by the same code: pathing and the minimap as an edit's rebuild writes them,
      // shadows as Calculate Shadows (whole), the script as Generate Map Script (headless/rebuild.ts).
      const names = ["wpm", "shd", "minimap", "script"];
      const asked = args.parts;
      if (asked !== undefined && (!Array.isArray(asked) || asked.some((p) => typeof p !== "string" || !names.includes(p)))) {
        throw new Error(`parts must be a list of: ${names.join(", ")}.`);
      }
      const parts = asked === undefined ? ["wpm", "minimap"] : (asked as string[]);
      if (parts.includes("wpm") || parts.includes("minimap")) {
        // Only the derived files are written, without the GPU: it works on a lost view too.
        const editor = await liveEditor("read");
        if (editor.locked) throw new Error(editor.locked);
        // In the rebuilds' turn, which write the same files.
        await rebuilding.run(() => editor.derive());
      }
      if (parts.includes("shd")) await w3.commands.execute("w3.terrain.calculateShadows");
      if (parts.includes("script")) await w3.commands.execute("w3.script.generate", { quiet: true, force: args.force === true });
      const said = parts.map((p) => ({ wpm: "pathing", shd: "shadows", minimap: "the minimap", script: "the map script" })[p]);
      return `${said.join(", ")} rebuilt from the map as it is.${asked === undefined ? " Shadows only follow the edits that make them (parts: [\"shd\"] calculates them in whole)." : ""}`;
    }),
    w3.mcp.registerTool("set_ramp", async ({ at, width, remove, mirror }) => {
      const [x, y] = await readPlace(at, "at");
      const wide = width === undefined ? 2 : width;
      if (!Number.isInteger(wide) || (wide as number) < 2 || (wide as number) > 16 || (wide as number) % 2) throw new Error("width must be an even number of tiles, from 2 to 16.");
      return editGround(remove === true ? "Remove a ramp" : "Build a ramp", withTwin(mirror, [x, y] as const, (t, [px, py]) => setRamp(t, px, py, wide as number, remove === true)));
    }),
    w3.mcp.registerTool("check_melee", async ({ unitSize, summary }) => {
      const problems = await w3.services.get<ProblemsService>(PROBLEMS_SERVICE).catch(() => null);
      const refused = await problems?.meleeRefusal();
      if (refused) throw new Error(`check_melee: ${refused}`);
      await refusePartial("check_melee");
      const { handle } = await liveEditor("read");
      if (summary !== undefined && summary !== "full" && summary !== "findings" && summary !== "changes") throw new Error(`summary must be "full", "findings" or "changes".`);
      const root = w3.workspace.project()?.root ?? "";
      const report = await meleeReport(w3, walkSource(handle), typeof unitSize === "number" && unitSize > 0 ? unitSize : DEFAULT_UNIT_SIZE);
      // Every run is what the next "changes" compares with, whatever its own summary; only for the project it was of.
      const before = lastMelee?.root === root ? lastMelee.findings : null;
      if (w3.workspace.project()?.root === root) lastMelee = { root, findings: report.findings };
      return meleeView(report, summary, before);
    }),
    w3.mcp.registerTool("find_spots", async ({ kind, count, mirror }) => {
      if (kind !== "camp" && kind !== "expansion") throw new Error("kind must be camp or expansion.");
      await refusePartial("find_spots");
      const f = await meleeFacts(32);
      const starts = f.units.filter((u) => u.id === "sloc").map((u) => [u.x, u.y] as [number, number]);
      if (!starts.length) throw new Error("Place the start locations (sloc) first: spots go by them.");
      const pathing = await f.handle.pathing(), t = f.handle.terrain;
      const combined = new Uint16Array(f.grid.width * f.grid.height);
      for (const field of f.widest) for (let i = 0; i < combined.length; i++) combined[i] = Math.max(combined[i], field[i]);
      return findSpots(kind, {
        grid: f.grid, widest: combined, starts, whole: wholeMap(f.handle), levelAt: f.levelAt,
        mines: f.units.filter((u) => u.id === "ngol").map((u) => [u.x, u.y] as [number, number]),
        camps: campsOf(f.units, { level: f.levels }).map((c) => c.centre),
        routes: f.routes.flatMap((r) => (r.points ? [r.points] : [])),
        noBuild: (x, y) => ((pathing.cells[Math.floor((y - t.offsetY) / 32) * pathing.width + Math.floor((x - t.offsetX) / 32)] ?? NO_BUILD) & NO_BUILD) !== 0,
      }, givenNumber("count", count, { min: 1, max: 30, whole: true, fallback: 12 }), mirror === true);
    }),
    w3.mcp.registerTool("explain_open_ground", async (args) => {
      await refusePartial("explain_open_ground");
      const { handle } = await liveEditor("read");
      const t = handle.terrain;
      const [pathing, standing, destructables, edge] = await Promise.all([handle.pathing(), handle.objects.standing(), handle.objects.destructables(), playable().catch(() => null)]);
      const given = await readArea(w3, args);
      const area = given ?? wholeMap(handle);
      const rows = givenNumber("rows", args.rows, { min: 1, max: 8, whole: true, fallback: given ? 1 : 4 });
      const cols = givenNumber("columns", args.columns, { min: 1, max: 8, whole: true, fallback: given ? 1 : 4 });
      return {
        ...blockBreakdown({ terrain: t, pathing, standing, destructables, outside: (x, y) => (!!edge && !inArea(x, y, edge)) || onBoundary(t, x, y) }, area, rows, cols),
        causes: CAUSE_TEXT,
        note: "Cells are 32 x 32 of the saved pathing map plus standing objects, as check_path reads them. destructables takes trees and other destructables alike. Each part's area is in world units.",
      };
    }),
    w3.mcp.registerTool("terrain_info", async (args) => {
      const editor = await liveEditor("read");
      const t = editor.handle.terrain;
      const whole = { left: t.offsetX, bottom: t.offsetY, right: t.offsetX + (t.width - 1) * 128, top: t.offsetY + (t.height - 1) * 128 };
      // The game's pathing file leaves out trees and other destructables: what stands there counts.
      const [pathing, room] = await Promise.all([editor.handle.pathing(), editor.handle.objects.occupancy()]);
      const cells = pathing.cells.map((c, i) => (room.blocked[i] ? c | NO_WALK : c));
      const area = (await readArea(w3, args)) ?? whole;
      const tiles = (await editor.handle.tilesets()).find((s) => s.id === t.tileset)?.tiles ?? [];
      const bounds = await playable().catch(() => null);
      const past = bounds && beyondPlayable(area, bounds);
      // The tiles as drawn: with the flag 0 by the tileset's own list, not the file's (drawnGroundTiles).
      const inMap = [...new Set(drawnGroundTiles(t, tiles))];
      return {
        ...terrainSummary(t, { ...pathing, cells }, area, tiles),
        ...(bounds ? { playable: bounds } : {}), ...(past ? { warning: past } : {}),
        tilesInMap: inMap, otherTilesOfTheTileset: tiles.filter((id) => !inMap.includes(id)),
        tilesets: (await editor.handle.tilesets()).map((s) => ({ id: s.id, name: s.name })),
        ...(args.heights === true ? { heights: heightGrid(t, area) } : {}),
      };
    }),
    w3.mcp.registerTool("place_line", async ({ kind, id, from, to, spacing, facingOffset, ignoreRoom, ignoreReserved, dryRun, mirror }, call) => {
      if (typeof id !== "string" || id.length !== 4) throw new Error("id must be four characters, like LTlt.");
      const [start, end] = [await readPlace(from, "from"), await readPlace(to, "to")];
      const { handle } = await liveEditor();
      const type = handle.objects.type(id);
      if (!type) throw new Error(`"${id}" isn't an object type here. list_objects gives them.`);
      const room = await handle.objects.occupancy();
      const fp = await room.footprint(type.kind, id);
      const shape = await handle.objects.modelShape(id);
      const step = typeof spacing === "number" && spacing > 0 ? spacing : shape?.length ?? (fp ? Math.max(fp.width, fp.height) * 32 : 0);
      if (!step) throw new Error(`${id} has no length to go by: give spacing.`);
      // Turned by the model's own long side.
      const turn = typeof facingOffset === "number" ? facingOffset : shape && !shape.alongX ? 90 : 0;
      const objects = lineSpots(start, end, step, turn).map((s) => ({ id, x: s.x, y: s.y, facing: s.facing }));
      const report = await placeObjects({ kind, objects, ignoreRoom, ignoreReserved, dryRun, ownPieces: step, mirror }, call);
      return { spacing: step, facingOffset: turn, ...(report as object) };
    }),
    w3.mcp.registerTool("place_objects", placeObjects = async ({ kind, objects, ignoreRoom, ignoreReserved, nearest, dryRun, seed, ownPieces, mirror }, call) => {
      if (!Array.isArray(objects) || !objects.length || objects.length > 3000) throw new Error("objects must list 1 to 3000 things to place.");
      const wanted = objects as ({ id: unknown; x: unknown; y: unknown; player?: unknown; facing?: number; scale?: number; variation?: number; properties?: unknown } & UnitChoices)[];
      const { root } = requireProject(w3);
      const { handle } = await liveEditor();
      const files = new Set(wanted.map((o) => (typeof o.id === "string" ? fileOfType(handle, o.id, kind) : null)).filter(Boolean));
      if (files.size > 1) throw new Error("objects mixes units and doodads: place each in its own call.");
      const key = [...files][0] ?? fileKey(kind ?? "doodads");
      const owners = wanted.map((o) => (typeof o.player === "number" ? o.player - 1 : 0));
      for (const [i, o] of wanted.entries()) {
        if (typeof o.id !== "string" || o.id.length !== 4 || typeof o.x !== "number" || typeof o.y !== "number") throw new Error(`objects[${i}] needs an id of four characters, and x and y.`);
        if (key === "units" && (!Number.isInteger(owners[i]) || owners[i] < 0 || owners[i] > 27)) throw new Error(`objects[${i}]: player counts from 1, to 28.`);
        if (key === "doodads" && (o.camp !== undefined || o.gold !== undefined || o.drops !== undefined)) throw new Error(`objects[${i}]: camp, gold and drops are for units.`);
        try { setUnitChoices(o); } catch (e) { throw new Error(`objects[${i}]: ${(e as Error).message}`); }
      }
      // A place, facing or scale that isn't a number, a variation the type hasn't got: refused, with nothing placed
      // (values.ts). A place off the map is skipped with its reason, as one without room (plan).
      for (const [i, o] of wanted.entries()) {
        if (o.variation !== undefined) await handle.objects.ready(o.id as string);
        const why = placedValueProblem({ x: o.x as number, y: o.y as number, facing: o.facing, scale: o.scale === undefined ? undefined : [o.scale],
          variation: o.variation, numVar: handle.objects.type(o.id as string)?.numVar ?? 1 }, null);
        if (why) throw new Error(`objects[${i}]: ${why}`);
      }
      // A partial load (Open Subterrains…): a spot outside the open subterrains refuses the call, nothing placed.
      const open = await openAreaTest(w3);
      for (const [i, o] of wanted.entries()) if (open && !open(o.x as number, o.y as number)) throw new Error(notOpenText(`Nothing was placed: objects[${i}] at`, o.x as number, o.y as number));
      // Properties as set_object_properties takes them (the Properties panel's), made on each new object in the same edit:
      // one an object doesn't have, or out of range, refuses the whole call.
      const asked = wanted.some((o) => o.properties !== undefined) ? await propLists() : null;
      const propChanges = wanted.map((o, i) => {
        if (o.properties === undefined || !asked) return null;
        if (!o.properties || typeof o.properties !== "object" || Array.isArray(o.properties)) throw new Error(`objects[${i}]: properties must be an object, like { hp: 50 }.`);
        try { return propChangesOf(o.properties as Record<string, unknown>, asked.lists.regions, asked.lists.groups); } catch (e) { throw new Error(`objects[${i}]: ${(e as Error).message}`); }
      });
      const factsData = asked ? await loadFactsData(w3) : null;
      if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was placed.");
      const kindOfPlaced = placedKindOf(handle, key);
      const giveProps = (entry: Placed, i: number) => {
        const changes = propChanges[i];
        if (!changes?.length || !factsData || !asked) return;
        const one = [{ entry, facts: typeFacts(entry.id, kindOfPlaced(entry), factsData) }];
        const why = notOffered(one, changes);
        if (why) throw new Error(`Nothing was placed: objects[${i}]: ${why}`);
        const r = changeAllOf(one, changes, asked.ctx);
        if ("error" in r) throw new Error(`Nothing was placed: objects[${i}]: ${r.error}`);
      };
      const edge = await playable().catch(() => null);
      const whole = wholeMap(handle);
      const pathing = await handle.pathing();
      const why = (x: number, y: number, what: { kind: string; id: string }) => whyNoRoom(handle.terrain, pathing, nearestObject(handle.objects.list(), [x, y]), x, y, what);
      const random = typeof seed === "number" ? seededRandom(seed) : Math.random;
      const skipped: { index: number; id: string; x: number; y: number; reason: string }[] = [];
      const shifted: { index: number; id: string; from: [number, number]; to: [number, number] }[] = [];
      // Reserved areas (reserve_area): doodads and destructables keep off them, as scatter_objects and fill_rows do;
      // units, buildings and items are what a base, a mine or a shop is reserved for, so they are placed, and the
      // answer names the areas they stand on.
      const everyReserved = await readReserved();
      const reserved = ignoreReserved === true ? [] : everyReserved;
      const reservedAt = (px: number, py: number) => reserved.find((r) => isKeptClear(px, py, [r]));
      const keptOff = (px: number, py: number) => (key === "doodads" ? reservedAt(px, py) : undefined);
      const builtOn = new Map<string, number>();
      const noteReserved = (px: number, py: number) => {
        const on = key === "units" ? reservedAt(px, py) : undefined;
        if (on) builtOn.set(on.name, (builtOn.get(on.name) ?? 0) + 1);
      };
      // With ignoreReserved a doodad or destructable is placed on a reserved road, camp mouth or yard all the same, and the
      // answer says which object stands on which reservation.
      const warned: string[] = [];
      let warnedCount = 0;
      const warnReserved = (id: string, px: number, py: number) => {
        const on = ignoreReserved === true && key === "doodads" ? everyReserved.find((r) => isKeptClear(px, py, [r])) : undefined;
        if (!on) return;
        warnedCount++;
        if (warned.length < 20) warned.push(reservedWarning(id, px, py, on.name));
      };
      const onReserved = () => ({
        ...(builtOn.size ? { onReserved: [...builtOn].map(([area, count]) => ({ area, objects: count })) } : {}),
        ...(warnedCount ? { warnings: warned, warningCount: warnedCount } : {}),
      });
      /** Works out what fits; `place` then puts it there. A dry run marks what it finds on a copy of the
       *  editor's map of what's taken, so it refuses the same overlaps among its own objects a real run does. */
      const plan = async (place: ((o: typeof wanted[number], i: number, x: number, y: number, facing: number) => Promise<void>) | null) => {
        skipped.length = shifted.length = 0;
        builtOn.clear();
        warned.length = warnedCount = 0;
        const shared = ignoreRoom === true ? null : await handle.objects.occupancy();
        const room = place ? shared : shared?.scratch() ?? null;
        let placed = 0;
        for (const [i, o] of wanted.entries()) {
          call.progress(place ? "Placing objects" : "Looking for room", i, wanted.length);
          await handle.objects.ready(o.id as string);
          const id = o.id as string, x = o.x as number, y = o.y as number, type = handle.objects.type(id), kindOf = type?.kind ?? "w3u";
          if (!type) { skipped.push({ index: i, id, x, y, reason: "no such object type here" }); continue; }
          // Even with ignoreRoom: nothing stands off the map.
          if (!inArea(x, y, whole)) { skipped.push({ index: i, id, x, y, reason: `it's off the map (x ${whole.left} to ${whole.right}, y ${whole.bottom} to ${whole.top})` }); continue; }
          // Decided here: a footprint is checked at the facing the object ends up with.
          const facing = type.fixedRot ?? o.facing ?? (key === "doodads" ? random() * 360 : 270);
          const angle = (facing * Math.PI) / 180;
          let spot: [number, number] | null = [x, y];
          // At a corner a line runs into the end of the last one, of the same fence: that's meant.
          const joins = typeof ownPieces === "number" && handle.objects.list().some((p) => p.id === id && Math.hypot(p.position[0] - x, p.position[1] - y) <= ownPieces * 0.75);
          // A unit is snapped when placed (a building to its grid), a doodad to its own (doodadedit.ts): room is checked where it lands.
          const snap = (px: number, py: number) => key === "units" ? handle.objects.buildingSpot(id, px, py)
            : handle.objects.placedSpot(kindOf, id, px, py, angle).then((at) => [at.x, at.y] as const);
          const fitsAt = (px: number, py: number, ang: number) => fitsSnapped(snap, (sx, sy) => room!.fits(kindOf, id, sx, sy, ang), px, py);
          const area = keptOff(x, y);
          if (area || (room && !joins && !isBackdrop(kindOf, x, y, edge, whole) && !(await fitsAt(x, y, angle)))) {
            spot = null;
            if (nearest === true) {
              for (const s of spotsAround(x, y)) if (!keptOff(s[0], s[1]) && (!room || await fitsAt(s[0], s[1], angle))) { spot = s; break; }
            }
            if (!spot) {
              skipped.push({ index: i, id, x, y, reason: area ? `it's on the reserved area "${area.name}" (ignoreReserved: true places it there anyway)`
                : edge && !inArea(x, y, edge) ? "units and items can't stand outside the playable map" : why(x, y, { kind: kindOf, id }) });
              continue;
            }
            shifted.push({ index: i, id, from: [x, y], to: spot });
          }
          const twin = mirror === true ? twinOf(spot[0], spot[1], whole) : null;
          const paired = twin && Math.hypot(twin[0] - spot[0], twin[1] - spot[1]) > 16;
          const twinFacing = type.fixedRot ?? (facing + 180) % 360, twinAngle = (twinFacing * Math.PI) / 180;
          const twinArea = twin && paired ? keptOff(twin[0], twin[1]) : undefined;
          if (twin && twinArea) {
            skipped.push({ index: i, id, x, y, reason: `its twin at ${Math.round(twin[0])}, ${Math.round(twin[1])} is on the reserved area "${twinArea.name}" (ignoreReserved: true places both anyway)` });
            continue;
          }
          if (paired && room && !isBackdrop(kindOf, twin[0], twin[1], edge, whole) && !(await fitsAt(twin[0], twin[1], twinAngle))) {
            skipped.push({ index: i, id, x, y, reason: `its twin at ${Math.round(twin[0])}, ${Math.round(twin[1])} has no room: ${why(twin[0], twin[1], { kind: kindOf, id })}` });
            continue;
          }
          await place?.(o, i, spot[0], spot[1], facing);
          noteReserved(spot[0], spot[1]);
          warnReserved(id, spot[0], spot[1]);
          if (paired) { noteReserved(twin[0], twin[1]); warnReserved(id, twin[0], twin[1]); }
          // A line's pieces touch each other on purpose.
          if (ownPieces === undefined) await room?.mark(kindOf, id, ...await snap(spot[0], spot[1]), angle);
          if (paired) {
            await place?.(o, i, twin[0], twin[1], twinFacing);
            if (ownPieces === undefined) await room?.mark(kindOf, id, ...await snap(twin[0], twin[1]), twinAngle);
          }
          placed += paired ? 2 : 1;
        }
        return placed;
      };
      if (dryRun === true) return { wouldPlace: await plan(null), shifted, skipped, ...onReserved() };
      let placed = 0;
      // The gold new units get, as the palette's (a map whose ability data can't be read: the game's).
      const startGold = key === "units" ? await loadStartGold(w3).catch(() => DEFAULT_START_GOLD) : DEFAULT_START_GOLD;
      await editPlaced(`Place ${wanted.length} object${wanted.length === 1 ? "" : "s"}`, key, async (f) => {
        placed = await plan(async (o, i, x, y, facing) => {
          const [atX, atY] = key === "units" ? await handle.objects.buildingSpot(o.id as string, x, y) : [x, y];
          const entry = add(f, handle, o.id as string, atX, atY, key === "units" ? owners[i] : undefined, { ...o, facing }, key === "doodads", random, startGold);
          if (key === "units") setUnitChoices(o, entry as unknown as Parameters<typeof setUnitChoices>[1]);
          else {
            // On its grid, turned and scaled as the World Editor places it (doodadedit.ts), in this edit.
            await handle.objects.settleDoodads([entry], { place: true, scale: true });
            markBackdrop(entry, entry.position[0], entry.position[1], edge);
          }
          giveProps(entry, i);
        });
        if (!placed) throw new Error(`Nothing was placed: ${JSON.stringify(skipped.slice(0, 10))}`);
      });
      return { placed, shifted, skipped, ...onReserved() };
    }),
    w3.mcp.registerTool("scatter_objects", async (args) => {
      const ids = args.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === "string" && i.length === 4)) throw new Error("ids must list object types of four characters.");
      // A polygon or a band along a line (points, with a width for the band), else a region or rectangle.
      const free = freeShapeOf(args.points, args.width);
      const area = free ? boundsOf(free) : await readArea(w3, args);
      if (!area) throw new Error("scatter_objects needs a region, left, bottom, right and top, or points.");
      // A partial load (Open Subterrains…): an area reaching outside the open subterrains is refused, nothing placed.
      const open = await openAreaTest(w3);
      for (const [x, y] of [[area.left, area.bottom], [area.right - 1, area.bottom], [area.left, area.top - 1], [area.right - 1, area.top - 1]]) {
        if (open && !open(x, y)) throw new Error(notOpenText("Nothing was scattered: the area reaches outside the open subterrains, at", x, y));
      }
      const density = givenNumber("density", args.density, { min: 0.05, max: 1, fallback: 0.7 });
      const limit = givenNumber("limit", args.limit, { min: 1, max: Infinity, whole: true, fallback: 3000 });
      if (args.nonBlocking !== undefined && typeof args.nonBlocking !== "boolean") throw new Error("nonBlocking must be true or false.");
      if (args.dryRun !== undefined && typeof args.dryRun !== "boolean") throw new Error("dryRun must be true or false.");
      const grounds = args.ground === undefined ? null : (Array.isArray(args.ground) ? args.ground : [args.ground]) as unknown[];
      if (grounds && (!grounds.length || !grounds.every((k) => GROUND_KINDS.includes(k as GroundKind)))) throw new Error("ground must be land, shore or water, or a list of them.");
      let wrongGround = 0;
      const range = args.scaleRange;
      if (range !== undefined && !(Array.isArray(range) && range.length === 2 && range.every((n) => typeof n === "number" && n > 0) && range[0] <= range[1])) throw new Error("scaleRange must be [smallest, biggest].");
      const scaleRange = range as [number, number] | undefined;
      const everyReserved = await readReserved();
      const keep = [...await readKeepClear(args.avoid), ...(args.ignoreReserved === true ? [] : everyReserved)];
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const { handle } = await liveEditor();
      const files = new Set((ids as string[]).map((i) => fileOfType(handle, i, args.kind)).filter(Boolean));
      if (files.size > 1) throw new Error("ids mixes units and doodads: scatter each in its own call.");
      const edge = await playable().catch(() => null), whole = wholeMap(handle);
      const key = [...files][0] ?? fileKey(args.kind ?? "doodads");
      const counts = new Map<string, number>();
      let noRoom = 0, keptClear = 0, capped = false;
      // Where each went, for the warnings about reserved places (ignoreReserved).
      const put: { id: string; x: number; y: number }[] = [];
      // With a null file nothing is placed: the same spots are found and counted (dryRun).
      const run = async (f: PlacedFile | null) => {
        const room = f ? await handle.objects.occupancy() : (await handle.objects.occupancy()).scratch();
        await Promise.all((ids as string[]).map((id) => handle.objects.ready(id)));
        const types = (ids as string[]).map((id) => {
          const type = handle.objects.type(id);
          if (!type) throw new Error(`"${id}" isn't an object type here. list_objects gives them.`);
          return { id, type };
        });
        const sizes = await Promise.all(types.map(({ id, type }) => room.footprint(type.kind, id)));
        // Decoration that must not close a way: a type that blocks pathing is refused, named, before anything is placed.
        const blocking = [...new Set(types.filter((_, i) => sizes[i]).map((t) => t.id))];
        if (args.nonBlocking === true && blocking.length) throw new Error(`Nothing was scattered: ${blocking.join(", ")} block${blocking.length === 1 ? "s" : ""} pathing (a footprint units can't walk through), and nonBlocking asks for none that do. Take them out of ids, or leave nonBlocking off where a wall is meant.`);
        // The smallest sets the spacing: a rock among trees shouldn't thin out the trees. Whatever
        // doesn't fit at a spot is left out there.
        const smallest = Math.min(...sizes.map((fp) => (fp ? Math.max(fp.width, fp.height) * 32 : 128)));
        const spacing = Math.max(64, smallest) / Math.sqrt(density);
        for (const asked of scatterSpots(area, spacing, free || args.shape === "box" ? "box" : "ellipse", random)) {
          if (free && !inFreeShape(free, asked.x, asked.y)) continue;
          if ([...counts.values()].reduce((a, b) => a + b, 0) >= limit) { capped = true; break; }
          if (isKeptClear(asked.x, asked.y, keep)) { keptClear++; continue; }
          if (grounds && !grounds.includes(groundKind(handle.terrain, asked.x, asked.y))) { wrongGround++; continue; }
          // One of ids by chance: an id given twice is taken twice as often.
          const { id, type } = types[Math.floor(random() * types.length)];
          const facing = type.fixedRot ?? random() * 360, angle = (facing * Math.PI) / 180;
          // A doodad on its grid (doodadedit.ts): what's checked is where it lands. Its facing follows in settleDoodads.
          const spot = await handle.objects.placedSpot(type.kind, id, asked.x, asked.y, angle);
          if (isKeptClear(spot.x, spot.y, keep)) { keptClear++; continue; }
          if (!isBackdrop(type.kind, spot.x, spot.y, edge, whole) && !(await room.fits(type.kind, id, spot.x, spot.y, angle))) { noRoom++; continue; }
          const twin = args.mirror === true ? twinOf(spot.x, spot.y, whole) : null;
          const twinFacing = type.fixedRot ?? (facing + 180) % 360, twinAngle = (twinFacing * Math.PI) / 180;
          if (twin) {
            if (grounds && !grounds.includes(groundKind(handle.terrain, twin[0], twin[1]))) { wrongGround++; continue; }
            if (isKeptClear(twin[0], twin[1], keep)) { keptClear++; continue; }
            if (!isBackdrop(type.kind, twin[0], twin[1], edge, whole) && !(await room.fits(type.kind, id, twin[0], twin[1], twinAngle))) { noRoom++; continue; }
          }
          await room.mark(type.kind, id, spot.x, spot.y, angle);
          put.push({ id, x: spot.x, y: spot.y });
          if (twin) put.push({ id, x: twin[0], y: twin[1] });
          if (!f) {
            if (twin) await room.mark(type.kind, id, twin[0], twin[1], twinAngle);
            counts.set(id, (counts.get(id) ?? 0) + (twin ? 2 : 1));
            continue;
          }
          // Turned and scaled as the World Editor places it (doodadedit.ts): a scaleRange past the type's is held to it.
          const placed = add(f, handle, id, spot.x, spot.y, undefined, { facing, scaleRange }, true, random);
          await handle.objects.settleDoodads([placed], { place: true, scale: true });
          markBackdrop(placed, placed.position[0], placed.position[1], edge);
          if (twin) {
            await room.mark(type.kind, id, twin[0], twin[1], twinAngle);
            const pair = add(f, handle, id, twin[0], twin[1], undefined, { facing: twinFacing, scaleRange }, true, random);
            await handle.objects.settleDoodads([pair], { place: true, scale: true });
            markBackdrop(pair, pair.position[0], pair.position[1], edge);
          }
          counts.set(id, (counts.get(id) ?? 0) + (twin ? 2 : 1));
        }
        if (!counts.size) throw new Error(grounds && wrongGround ? `There's no free ${grounds.join(" or ")} there for these (${wrongGround} spots were other ground).` : "There's no free ground there for these.");
      };
      if (args.dryRun === true) await run(null);
      else await editPlaced(`Scatter ${(ids as string[]).join(", ")} in ${area.name ?? "an area"}`, key, run);
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      const onReserved = args.ignoreReserved === true && key === "doodads" ? reservedWarnings(put, everyReserved) : { count: 0, warnings: [] };
      return {
        ...(args.dryRun === true ? { wouldPlace: total, note: "dryRun: nothing was placed." } : { placed: total }), ...(capped ? { reachedLimit: limit } : {}),
        ...(onReserved.count ? { warnings: onReserved.warnings, warningCount: onReserved.count } : {}), byType: Object.fromEntries(counts), spotsWithoutRoom: noRoom, spotsKeptClear: keptClear,
        ...(grounds ? { spotsOnOtherGround: wrongGround } : {}),
        seed, area,
      };
    }),
    w3.mcp.registerTool("move_object", async ({ kind, index, id, x, y, facing, scale }) => {
      if (typeof x !== "number" || typeof y !== "number") throw new Error("x and y must be numbers.");
      if (!Number.isInteger(index)) throw new Error("index must be the object's number from list_placed.");
      const { handle } = await liveEditor();
      // A place off the map, a facing or scale that isn't a number: refused, nothing moved (values.ts).
      const why = placedValueProblem({ x, y, facing: facing as number | undefined, scale: scale === undefined ? undefined : [scale as number] }, wholeMap(handle));
      if (why) throw new Error(`Not moved: ${why}`);
      // A building, a gold mine and a start location go on their grid, as the World Editor moves them (placement.ts
      // unitGridCells).
      const key = fileKey(kind);
      const [gx, gy] = key === "units" ? await handle.objects.buildingSpot(String(id), x, y) : [x, y];
      let at: number[] = [x, y];
      await editPlaced(`Move ${String(id)}`, key, async (f) => {
        const e = f.list[Number(index)];
        if (!e || e.id !== id) throw new Error(`Number ${String(index)} isn't a ${String(id)} any more. list_placed gives the numbers.`);
        const type = key === "doodads" ? handle.objects.type(e.id) : null;
        e.position = [gx, gy, doodadGround(handle.terrain, gx, gy, !!type?.floats, type?.elevRadius ?? 0)];
        if (typeof facing === "number") e.angle = (facing * Math.PI) / 180;
        if (typeof scale === "number") e.scale = [scale, scale, scale];
        // A doodad goes on its grid and keeps to its scale range, as the World Editor puts it (doodadedit.ts).
        await handle.objects.settleDoodads([e], { place: true, scale: typeof scale === "number" });
        at = e.position;
      });
      return at[0] === x && at[1] === y ? `Moved ${String(id)} to ${x}, ${y}.` : `Moved ${String(id)} to ${at[0]}, ${at[1]} (its grid's point next to ${x}, ${y}).`;
    }),
    w3.mcp.registerTool("remove_objects", async (args) => {
      const { items, player } = args;
      const ids = removeIds(args.id, args.ids), filter = removeFilterOf(args.filter);
      if (args.mirror !== undefined && typeof args.mirror !== "boolean") throw new Error("mirror must be true or false.");
      if (player !== undefined && typeof player !== "number") throw new Error("player must be a number, from 1.");
      const area = await readArea(w3, args);
      const listed = Array.isArray(items) ? items as { index: number; id: string }[] : null;
      if (!listed && !area && !ids && typeof player !== "number" && !filter) throw new Error("Say what to remove: items, or an area, id, ids, filter or player.");
      if (listed && (args.ids !== undefined || filter || args.mirror === true)) throw new Error("items lists exactly what to remove: don't add ids, filter or mirror to it.");
      if (args.mirror === true && !area) throw new Error("mirror needs an area (a region, or left, bottom, right and top): the twin of that area is cleared too.");
      // A filter is about destructables and doodads: that file unless the call says units.
      const key = filter && args.kind === undefined ? "doodads" as const : fileKey(args.kind);
      if (filter && key !== "doodads") throw new Error(`filter ${filter} is for destructables and doodads: kind must be doodads.`);
      const needsEditor = !!filter || args.mirror === true;
      const handle = needsEditor ? (await liveEditor("read")).handle : null;
      const whole = args.mirror === true && handle ? wholeMap(handle) : null;
      // Which ids are trees: the game's table says (targType), as the melee tools read it.
      const treeIds = filter === "trees" ? new Set(parseSlk(await w3.game.readText("Units\\DestructableData.slk")).filter((r) => r.targType === "tree").map((r) => r.DestructableID)) : null;
      let removed = 0, here = 0, there = 0;
      await editPlaced(`Remove objects${area?.name ? ` in ${area.name}` : ""}`, key, async (f) => {
        const gone = new Set<Placed>();
        for (const it of listed ?? []) {
          const e = f.list[it.index];
          if (!e || e.id !== it.id) throw new Error(`Number ${it.index} isn't a ${it.id} any more. list_placed gives the numbers.`);
          gone.add(e);
        }
        if (!listed) {
          let matches: ((e: Placed) => boolean) | undefined;
          if (treeIds) matches = (e) => treeIds.has(e.id) || treeIds.has(handle!.objects.baseOf(e.id) ?? "");
          if (filter === "blocking") {
            // Blocking: the type has a pathing footprint (a tree, a rock, a gate), as fill_forest and scatter_objects tell it.
            const room = await handle!.objects.occupancy(), blocks = new Set<string>();
            for (const id of new Set(f.list.map((e) => e.id))) {
              await handle!.objects.ready(id);
              const type = handle!.objects.type(id);
              if (type && await room.footprint(type.kind, id)) blocks.add(id);
            }
            matches = (e) => blocks.has(e.id);
          }
          const picked = selectRemovals(f.list as (Placed & { player?: number })[], { ids, player: typeof player === "number" ? player : undefined, area, whole, matches });
          for (const e of picked.gone) gone.add(e);
          here = picked.here;
          there = picked.there;
        }
        if (!gone.size) throw new Error("Nothing matches that.");
        removed = gone.size;
        f.list.splice(0, f.list.length, ...f.list.filter((e) => !gone.has(e)));
      });
      return { removed, ...(args.mirror === true ? { inArea: here, inTwin: there } : {}) };
    }),
    // The terrain editor's Properties panel for AI tools: the same fields per type, the same checks, all or nothing.
    w3.mcp.registerTool("set_object_properties", async ({ kind, items, properties }) => {
      if (!Array.isArray(items) || !items.length || items.length > 3000) throw new Error("items must list 1 to 3000 objects by index and id (list_placed gives them).");
      if (!properties || typeof properties !== "object" || Array.isArray(properties)) throw new Error("properties must be an object, like { hp: 50 }.");
      const listed = items as { index: unknown; id: unknown }[];
      for (const [i, it] of listed.entries()) if (!Number.isInteger(it?.index) || typeof it?.id !== "string") throw new Error(`items[${i}] needs an index and an id.`);
      const key = fileKey(kind);
      const { root } = requireProject(w3);
      const { handle } = await liveEditor();
      const { lists, ctx } = await propLists();
      const changes = propChangesOf(properties as Record<string, unknown>, lists.regions, lists.groups);
      if (!changes.length) throw new Error("properties names nothing to change.");
      const data = await loadFactsData(w3);
      // The types, regions and tables were read from this project: another one opened meanwhile isn't changed by them.
      if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
      const kindOf = placedKindOf(handle, key);
      let changed = 0;
      await editPlaced(`Set properties of ${listed.length} object${listed.length === 1 ? "" : "s"}`, key, (f) => {
        const entries = [...new Set(listed.map((it) => {
          const e = f.list[it.index as number];
          if (!e || e.id !== it.id) throw new Error(`Number ${String(it.index)} isn't a ${String(it.id)} any more. list_placed gives the numbers.`);
          return e;
        }))];
        const objects = entries.map((entry) => ({ entry, facts: typeFacts(entry.id, kindOf(entry), data) }));
        const why = notOffered(objects, changes);
        if (why) throw new Error(`Nothing was changed: ${why}`);
        const r = changeAllOf(objects, changes, ctx);
        if ("error" in r) throw new Error(`Nothing was changed: ${r.error}`);
        changed = r.changed.length;
      });
      return changed ? { changed } : "They already have these properties.";
    }),
    w3.services.provide(TERRAIN_SERVICE, toolGroups),
    // The dialog, or `given` options as they are (scripts and tests); the picture is of the terrain editor as it is.
    w3.commands.register("w3.terrain.exportMinimap", (given?: Partial<ExportOptions>) =>
      exportMinimap(w3, async () => (await liveEditor("read")).minimapSource(), given)),
    w3.commands.register("w3.terrain.open", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const path = projectTerrain(w3);
      if (!path) throw new Error("This project has no war3map.w3e.");
      await w3.editors.open(path, "w3.terrainViewer");
    }),
    // Shows a world point in the terrain editor (opening it first); used by the Object Manager.
    w3.commands.register("w3.terrain.showPoint", async (x?: number, y?: number, ref?: { id?: string; editorId?: number }) => {
      if (typeof x !== "number" || typeof y !== "number") return w3.commands.execute("w3.terrain.open");
      // `ref` (optional) also selects that placed object after centring.
      const pick: PlacedRef | undefined = ref ? { id: typeof ref.id === "string" ? ref.id : undefined, editorId: typeof ref.editorId === "number" ? ref.editorId : undefined, x, y } : undefined;
      toolGroups.pendingLook = [x, y, pick];
      await w3.commands.execute("w3.terrain.open");
      // The editor of the project's terrain, not whichever tab opened last.
      const look = toolGroups.look.get(projectTerrain(w3) ?? "");
      if (look && toolGroups.pendingLook) { look(x, y, pick); toolGroups.pendingLook = null; }
    }),
    // A region or camera by name, for the Object Manager: shown, renamed or deleted in its tab of the project's terrain
    // editor (opened first), as there by hand. "select" without a name only brings the tab to the front.
    w3.commands.register("w3.terrain.groupItemAction", async (group?: unknown, name?: unknown, action?: unknown, to?: unknown) => {
      const named = typeof name === "string" && name !== "";
      if ((group !== "regions" && group !== "cameras") || (action !== "select" && action !== "rename" && action !== "delete") || (!named && (name != null || action !== "select"))) {
        throw new Error("w3.terrain.groupItemAction takes \"regions\" or \"cameras\", a name (none: only the tab), and \"select\", \"rename\" or \"delete\".");
      }
      if (action === "rename" && (typeof to !== "string" || !to.trim())) throw new Error("Renaming needs the new name.");
      const root = w3.workspace.project()?.root;
      await w3.commands.execute("w3.terrain.open");
      // Another project opened meanwhile: the name was this one's.
      if (w3.workspace.project()?.root !== root) return;
      const view = toolGroups.viewCommands.get(projectTerrain(w3) ?? "");
      if (!view) throw new Error("The terrain editor didn't open.");
      const why = await view.groupItemAction(group, named ? name : null, action, typeof to === "string" ? to.trim() : undefined);
      if (why) throw new Error(why);
    }),
    // A placed unit, item, doodad or destructable, for the Object Manager: deleted in the project's terrain editor
    // (opened first) as its Delete key does, one undo step there.
    w3.commands.register("w3.terrain.deletePlaced", async (x?: number, y?: number, ref?: { id?: string; editorId?: number }) => {
      if (typeof x !== "number" || typeof y !== "number") throw new Error("w3.terrain.deletePlaced takes the object's x and y and optionally { id, editorId }.");
      const root = w3.workspace.project()?.root;
      await w3.commands.execute("w3.terrain.open");
      if (w3.workspace.project()?.root !== root) return;
      const view = toolGroups.viewCommands.get(projectTerrain(w3) ?? "");
      if (!view) throw new Error("The terrain editor didn't open.");
      // Opened just now, the editor may still be loading its placed objects.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const loaded = await Promise.race([view.ready().then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 30000); })]);
      clearTimeout(timer);
      if (!loaded) throw new Error("The terrain editor is still loading the placed objects. Try again in a moment.");
      if (w3.workspace.project()?.root !== root || toolGroups.viewCommands.get(projectTerrain(w3) ?? "") !== view) return;
      const why = view.deletePlaced({ id: typeof ref?.id === "string" ? ref.id : undefined, editorId: typeof ref?.editorId === "number" ? ref.editorId : undefined, x, y });
      if (why) throw new Error(why);
    }),
    // The View commands act on the terrain editor in front: another tab's would change what no one sees.
    ...viewCommandList.map(([id, run]) => w3.commands.register(id, async () => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.viewCommands.get(path) : undefined;
      if (!view) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      const why = await run(view);
      if (why) void w3.window.showInfo(why);
    })),
    // So do the view's key commands, run otherwise than by their keys in the view.
    ...[...KEY_COMMANDS].map((id) => w3.commands.register(id, () => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.viewCommands.get(path) : undefined;
      if (!view) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      // From the palette there is no pointer over an object to tell what is meant: said, not silent.
      if (id === FACE_COMMAND && !view.state().selection.length) { void w3.window.showInfo("Face the Pointer turns the selected units and doodads toward the pointer: select some on the Select tab first."); return; }
      view.keyCommand(id);
    })),
    // The held controls only work held over the map: as commands they say how.
    ...[...HELD_COMMANDS].map((id) => w3.commands.register(id, () => {
      const key = w3.keybindings.labelFor(id);
      void w3.window.showInfo(key
        ? `This is held over the terrain view, not run: ${key}${id === AREA_COMMAND ? " held while dragging with the left button" : ""}.`
        : "This is held over the terrain view, not run, and has no key or mouse button now: give it one in Keyboard Shortcuts.");
    })),
    // Object heights, on the terrain editor that has the focus.
    w3.commands.register("w3.terrain.setUniformDoodadHeights", async (given?: number) => {
      const view = (w3.editors.activePath() ? toolGroups.heightCommands.get(w3.editors.activePath()!) : undefined) ?? toolGroups.heightCommands.get(projectTerrain(w3) ?? "");
      if (!view) throw new Error("Switch to a terrain editor first.");
      let height = typeof given === "number" ? given : undefined;
      if (height === undefined) {
        const mean = view.uniformDefaultHeight();
        if (mean === null) { void w3.window.showInfo("No doodads are selected: select doodads or destructables first."); return; }
        const shown = String(Math.round(mean * 100) / 100);
        const typed = await w3.window.inputBox({ prompt: "Height for every selected doodad (world units, over the map's zero; the selection's mean height to start with)", value: shown });
        if (typed === undefined) return;
        const n = parseHeight(typed);
        if (n === null) { void w3.window.showWarning(`"${typed}" isn't a height: type a number.`); return; }
        // The start value left as it was is the exact mean, not its rounded text.
        height = typed.trim() === shown ? mean : n;
      }
      const why = await view.setUniformHeights(height);
      if (why) void w3.window.showInfo(why);
    }),
    // The World Editor's key Y: the same, at the selection's mean height, with no dialog (verification round 3,
    // 2026-11-13: two doodads at 150 and 400 went to 275 with flags 6, nothing asked).
    w3.commands.register("w3.terrain.setUniformDoodadHeightsToMean", async () => {
      const view = (w3.editors.activePath() ? toolGroups.heightCommands.get(w3.editors.activePath()!) : undefined) ?? toolGroups.heightCommands.get(projectTerrain(w3) ?? "");
      if (!view) throw new Error("Switch to a terrain editor first.");
      const mean = view.uniformDefaultHeight();
      if (mean === null) { void w3.window.showInfo("No doodads are selected: select doodads or destructables first."); return; }
      const why = await view.setUniformHeights(mean);
      if (why) void w3.window.showInfo(why);
    }),
    w3.commands.register("w3.terrain.resetFixedObjectHeights", () => {
      const view = (w3.editors.activePath() ? toolGroups.heightCommands.get(w3.editors.activePath()!) : undefined) ?? toolGroups.heightCommands.get(projectTerrain(w3) ?? "");
      if (!view) throw new Error("Switch to a terrain editor first.");
      const why = view.resetFixedHeights();
      if (why) void w3.window.showInfo(why);
    }),
    // The Advanced switches are settings, so they hold for every terrain editor and stay for the next session.
    ...([["w3.terrain.togglePreserveCopiedHeight", "terrain.preserveCopiedHeight", SWITCH_DEFAULTS["terrain.preserveCopiedHeight"]],
      ["w3.terrain.toggleResetFixedHeights", "terrain.resetFixedHeights", SWITCH_DEFAULTS["terrain.resetFixedHeights"]],
      ["w3.terrain.toggleEnforceWaterLimits", "terrain.enforceWaterLimits", SWITCH_DEFAULTS["terrain.enforceWaterLimits"]],
      ["w3.terrain.toggleEnforceCameraBounds", "terrain.enforceCameraBounds", SWITCH_DEFAULTS["terrain.enforceCameraBounds"]],
      // View > Shadows: a view setting, also for every terrain editor.
      ["w3.terrain.toggleShadows", "terrain.shadows.visible", true]] as const)
      .map(([id, key, standard]) => w3.commands.register(id, () => setSwitch(w3, key, !switchedOn(w3, key, standard)))),
    w3.commands.register("w3.terrain.resetVariations", async () => {
      const path = w3.editors.activePath();
      const reset = path ? toolGroups.resetVariations.get(path) : undefined;
      if (!reset) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      if (!reset()) void w3.window.showInfo("The map has no ground tiles to reset.");
    }),
    // Reset Height Field and Adjust Cliff Levels (the World Editor's Advanced menu): the terrain editor in front. Unlike
    // the World Editor's, each is one undo step, so neither asks "cannot be undone" first. Reset Height Field shows its
    // dialog (flat or Random), or does `given` as it is (scripts and tests).
    w3.commands.register("w3.terrain.resetHeightField", async (given?: ResetHeightRequest) => {
      const path = w3.editors.activePath();
      const ground = path ? toolGroups.wholeMapGround.get(path) : undefined;
      if (!ground) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      let req = given && typeof given === "object" ? given : undefined;
      if (!req) {
        req = await askResetHeight() ?? undefined;
        if (!req) return;
        // The editor may have closed, or its view been lost, while the dialog was open.
        if (toolGroups.wholeMapGround.get(path!) !== ground) return;
        refuseLostView(path);
      }
      const random = randomSettings(req);
      const r = ground.resetHeightField(random);
      if (typeof r === "string") void w3.window.showWarning(r);
      else if (r === 0) void w3.window.showInfo(random ? "Nothing changed: the variation is 0 and the smoothing had nothing to smooth." : "The ground is flat over its cliff levels already.");
    }),
    w3.commands.register("w3.terrain.adjustCliffLevels", async (given?: number) => {
      const path = w3.editors.activePath();
      const ground = path ? toolGroups.wholeMapGround.get(path) : undefined;
      if (!ground) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      let by = typeof given === "number" ? given : undefined;
      if (by === undefined) {
        const { min, max } = ground.range();
        const typed = await w3.window.inputBox({ prompt: `Cliff levels to move the whole map by (up to +${max}; negative is down: below ${min} the lowest corners stop at level 0)`, value: "0" });
        if (typed === undefined) return;
        const t = typed.trim();
        by = /^[+-]?\d+$/.test(t) ? Number(t) : Number.NaN;
        if (!Number.isInteger(by)) { void w3.window.showWarning(`"${typed}" isn't a whole number of cliff levels.`); return; }
        // The editor may have closed while the box was open.
        if (toolGroups.wholeMapGround.get(path!) !== ground) return;
      }
      const r = ground.adjustCliffLevels(by);
      if (typeof r === "string") void w3.window.showWarning(r);
      else if (r === 0 && by !== 0) void w3.window.showInfo(by > 0 ? "The cliff levels are as high as they go already." : "The cliff levels are at level 0 already.");
    }),
    // Replace Cliff Type, Tiles, Doodads, Units: the dialog, or `req` as given (scripts and tests). How many changed.
    ...([["w3.terrain.replaceCliffType", "cliffs"], ["w3.terrain.replaceTiles", "tiles"], ["w3.terrain.replaceDoodads", "doodads"], ["w3.terrain.replaceUnits", "units"]] as const)
      .map(([id, kind]) => w3.commands.register(id, async (given?: ReplaceRequest) => {
        const path = w3.editors.activePath();
        const at = path && toolGroups.replaceTypes.has(path) ? path : projectTerrain(w3);
        const replacer = at ? toolGroups.replaceTypes.get(at) : undefined;
        if (!replacer || !at) throw new Error("Open the terrain editor first.");
        refuseLostView(at);
        let req: ReplaceRequest | null = given ?? null;
        if (!req) {
          const choices = await replacer.choices(kind);
          if (!choices.from.length) {
            void w3.window.showInfo(kind === "doodads" ? "This map has no doodads to replace." : kind === "units" ? "This map has no units to replace." : "There is nothing to replace.");
            return 0;
          }
          req = await askReplace(kind, choices, kind === "doodads" || kind === "units" ? (from) => replacer.pickType!(kind, from) : undefined);
          if (!req) return 0;
        }
        // The editor may have closed while the dialog was open.
        if (toolGroups.replaceTypes.get(at) !== replacer) throw new Error("The terrain editor closed meanwhile; nothing was replaced.");
        const n = await replacer.run(kind, req);
        if (!given) void w3.window.showInfo(n ? `${replaceTitle(kind)}: ${n.toLocaleString()} ${kind === "tiles" || kind === "cliffs" ? "corners" : kind} changed. Undo takes it back.` : "Nothing to replace.");
        return n;
      })),
    w3.commands.register("w3.terrain.removeUnusedTiles", () => {
      const path = w3.editors.activePath();
      const editor = editorOf(path) ?? ownEditor();
      if (!editor) throw new Error("Open the terrain editor first.");
      refuseLostView(path && editorOf(path) ? path : projectTerrain(w3));
      const removed = editor.handle.removeUnusedGroundTiles();
      if (removed === null) throw new Error("The game's cliff types aren't read yet, so it isn't known which tiles cliffs use. Try again in a moment.");
      void w3.window.showInfo(removed.length ? `Removed ${removed.length} unused ground tile${removed.length === 1 ? "" : "s"}: ${removed.join(", ")}. Undo takes it back.` : "Every ground tile of the map is in use.");
      return removed;
    }),
    // `opts` (other extensions): dialog preset, and a step before the map is created (and opened).
    w3.commands.register("w3.map.new", async (opts?: NewMapPreset & { beforeCreate?(o: { dir: string; name: string }): Promise<void> }) => {
      const o = await askNewMap(w3, opts ?? {});
      if (!o) return null;
      // The new map opens as the project: unsaved changes are settled first.
      if (!(await w3.editors.closeAllAsking())) return null;
      await opts?.beforeCreate?.(o);
      await w3.window.withProgress(`Creating ${o.name}…`, () => createMap(w3, o));
      return o.dir;
    }),

    // Activity bar entry (like the World Editor's terrain palette): map facts and
    // a way into the 3D view.
    w3.views.register("w3.terrain.overview", {
      render(el) {
        if (!w3.workspace.project()) {
          el.append(h("div.view-empty", {}, "Open or import a project to view its terrain."));
          return;
        }
        const path = projectTerrain(w3);
        if (!path) {
          el.append(h("div.view-empty", {}, "This project has no war3map.w3e."));
          return;
        }
        const open = () => w3.commands.execute("w3.terrain.open").catch((e) => w3.window.showError(String(e)));
        // The Subterrains extension's editor of the terrain's layout (a command: it may be off).
        const layout = () => w3.commands.execute("w3.terrainLayout.edit").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const settings = () => w3.commands.execute("w3.terrain.settings").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const mapSize = () => w3.commands.execute("w3.terrainMapSize.edit").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const facts = h("div.terrain-facts.muted", {}, "Reading terrain…");
        el.append(
          h("div.tree", {},
            h("div.tree-row.obj-kind", { onclick: open, title: "F3" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Open 3D view")),
            h("div.tree-row.obj-kind", { onclick: layout, title: "The subterrains as rectangles over the map: draw, resize, rename, join, delete, or split a flat terrain" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Edit Terrain Layout")),
            h("div.tree-row.obj-kind", { onclick: settings, title: "The tileset, the map's ground tiles and cliff types, the canvas and the terrain's other settings" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Edit Tileset / Terrain Settings")),
            h("div.tree-row.obj-kind", { onclick: mapSize, title: "Grow or shrink the map per side and set the unplayable border (camera bounds)" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Map Size and Camera Bounds"))),
          facts,
        );
        readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }).then((buf) => {
          const t = parseW3e(buf);
          facts.replaceChildren(
            h("div", {}, TILESETS[t.tileset] ?? `Tileset ${t.tileset}`),
            h("div", {}, `${t.width - 1} × ${t.height - 1} tiles · w3e v${t.version}`),
            h("div", {}, `Ground: ${t.groundTiles.join(", ")}`),
          );
        }).catch((e) => { facts.textContent = String((e as Error).message ?? e); });
      },
    }),
    w3.workspace.onDidChange(() => w3.views.refresh("w3.terrain.overview")),
    // What was made from the game's files (shadow meshes, minimap colours) is valid while the same imports could
    // replace them: another project, or an import added, removed or renamed, makes it again.
    (() => {
      let scope = importScope(w3.workspace.project()?.root, w3.workspace.files());
      return w3.workspace.onDidChange(() => {
        const now = importScope(w3.workspace.project()?.root, w3.workspace.files());
        if (now === scope) return;
        scope = now;
        clearShadowMeshes();
        clearTileColors();
      });
    })(),

    // The Item Drops tab: the drops of the objects the project's terrain editor holds (dropstab.ts).
    w3.editors.registerProvider("w3.itemDrops", {
      resolve: (el) => itemDropsEditor(w3, el, {
        registry: toolGroups,
        terrainPath: () => projectTerrain(w3),
        openTerrain: () => w3.commands.execute("w3.terrain.open").then(() => undefined),
      }),
    }),
    // Opens the Item Drops tab, with the terrain editor its drops are in; "selection": on what that editor has selected.
    w3.commands.register("w3.terrain.itemDrops", async (what?: unknown) => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const root = w3.workspace.project()?.root;
      if (!toolGroups.dropSources.get(projectTerrain(w3) ?? "")) await w3.commands.execute("w3.terrain.open");
      // Another project meanwhile: its tab shows its own map.
      if (w3.workspace.project()?.root !== root) return;
      if (what === "selection") {
        const path = projectTerrain(w3) ?? "";
        const src = toolGroups.dropSources.get(path);
        if (src) {
          toolGroups.pendingDrops = { path, entries: src.selection() };
          toolGroups.dropsRequests.fire(toolGroups.pendingDrops);
        }
      }
      await w3.editors.open(ITEM_DROPS_DOC, "w3.itemDrops");
    }),

    // A map resize makes the editor again inside its tab (inplace.ts): the tab and its instance stay.
    w3.editors.registerProvider("w3.terrainViewer", inPlaceProvider(inPlace, {
      async resolve(el, doc) {
        let terrain: Terrain;
        /** The terrain as last saved: the baseline for updating shadows. */
        let savedW3e: Uint8Array;
        try {
          savedW3e = await readTerrainBytes(doc.path, doc);
          terrain = await applyTilesetWater(w3, parseW3e(savedW3e));
        } catch (e) {
          el.append(errorView(`Can't read ${doc.path}: ${errorText(e)}`, h("button.link-inline", { onclick: () => w3.editors.open(doc.path, "w3.hexViewer") }, "Open in Binary Viewer")));
          return {};
        }
        /** Why the project's own terrain opens read-only: its map info (war3map.w3i) is there but can't be read, as the
         *  cut-off version-25 files of three Chosen Ones chapters opened as projects of their own. Saving objects, start
         *  locations or the tileset writes that file, so nothing is edited, rather than an edit refused at its save. A
         *  chapter inside its campaign project isn't the project's own terrain and edits as before. Null: editable. */
        const lockedText = doc.readOnly ? null : await terrainInfoLock(w3, doc.path, projectTerrain(w3));
        /** A partial load of a split project (Open Subterrains…, lib/terrain/openset.ts): the backend gave the closed
         *  subterrains' corners as the default corner and left their objects out; they aren't drawn, the halo around the
         *  open ones is drawn dimmed, and no edit changes either (the backend refuses a save that would). */
        let openState: OpenState | null = null, partial: PartialMask | null = null;
        if (doc.path === projectTerrain(w3) && w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json")) {
          try {
            openState = await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), w3.workspace.project()!.root);
            if (openState?.error) throw new Error(openState.error);
            partial = partialMask(openState, terrain.width, terrain.height);
          } catch (e) {
            el.append(errorView(`Can't tell which subterrains are open: ${errorText(e)}`, h("button.link-inline", { onclick: () => void w3.commands.execute("w3.terrainLayout.openSubterrains") }, "Open Subterrains…")));
            return {};
          }
        }
        /** Whether a placed object lies in an open subterrain (always, when every one is open): the open rules (Snap and
         *  Fix Doodads on Load, Units on the Ground on Save) change only those; the others are read-only. */
        const inOpenArea = (p: { position: readonly number[] }) => editableAt(partial, terrain.offsetX, terrain.offsetY, p.position[0], p.position[1]);
        // Hot exit: this opening starts from unsaved changes kept before (lib/hotexit.ts), over the files read above,
        // which stay what is saved. One that doesn't fit the map as it is now is refused, and the files shown.
        let kept: TerrainBackup | null = null, restoreFailed: string | undefined;
        if (doc.restore !== undefined) {
          try {
            const read = parseTerrainBackup(doc.restore);
            const was = await applyTilesetWater(w3, parseW3e(fromBase64(read.w3e)));
            if (was.width !== terrain.width || was.height !== terrain.height || was.offsetX !== terrain.offsetX || was.offsetY !== terrain.offsetY) throw new Error("the map's size changed since they were kept");
            if (read.open !== (partial ? openState?.mask ?? "" : null)) throw new Error("other subterrains are open than when they were kept (Open Subterrains…)");
            [terrain, kept] = [was, read];
          } catch (e) {
            restoreFailed = errorText(e);
          }
        }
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
        // A lost context (a GPU reset, a driver hiccup) takes every texture, mesh and model on the GPU
        // with it, and they come from a long load (ground, cliffs, doodads, units, splats, shadows,
        // weather) that this view can't run again in place. Opening the editor again would, but it reads
        // the terrain from disk: unsaved edits would be gone. So drawing stops for good and a message says
        // so, over the view. No edit lands on a view that isn't drawn: the message takes the mouse, the
        // toolbar and panels go inert, keys, undo and redo do nothing, and the commands and MCP tools that
        // edit refuse (lostViews). The edits stay in memory and saving works as before; Reopen is refused
        // while some are unsaved.
        /** Set at a loss, and never cleared: the renderer's GPU objects are gone even once the context is back. */
        let glDead = false;
        const glMessage = h("div.gl-lost-text");
        const glLost = h("div.gl-lost", { hidden: true }, glMessage);
        const reopenAfterLoss = async () => {
          if (w3.editors.isDirty(doc.path)) {
            void w3.window.showWarning("Save first (Ctrl+S): opening the editor again reads the terrain from disk, and the unsaved edits would be lost.");
            return;
          }
          await w3.editors.close(doc.path);
          await w3.editors.open(doc.path, "w3.terrainViewer");
        };
        const glWatch = watchContextLoss(canvas, {
          lost: () => {
            glDead = true;
            lostViews.add(doc.path);
            // The toolbar, the tool tabs and the side panels can't be used either: only the message and saving.
            for (const x of el.querySelectorAll<HTMLElement>(".model-main > :not(.model-stage), .model-side")) x.inert = true;
            glMessage.replaceChildren(
              h("div", {}, "The graphics device was reset (WebGL context lost), and the 3D view stopped."),
              h("div", {}, "Your edits are kept, and saving works. Save (Ctrl+S), then open the editor again to see the map."),
              h("button", { onclick: () => void reopenAfterLoss() }, "Reopen editor"));
            glLost.hidden = false;
          },
          restored: () => {},
        });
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
        let labels: { x: number; y: number; el: HTMLElement }[] = [];
        /** A partial load: each closed subterrain's name over the middle of its (empty) rectangle. */
        const closedLabels = (openState?.partial ? openState.subterrains.filter((s) => !s.open) : []).map((s) => ({
          x: terrain.offsetX + 128 * (s.x + s.w / 2), y: terrain.offsetY + 128 * (s.y + s.h / 2),
          el: h("span.terrain-label.subterrain-closed", { title: `Subterrain ${s.name} is closed: Open Subterrains… opens it` }, `${s.name} (closed)`),
        }));
        labelLayer.append(...closedLabels.map((l) => l.el));
        /** The subterrain overlay's names (showSubterrains), when it is on. */
        let subterrainLabels: { x: number; y: number; el: HTMLElement }[] = [];

        // ---- day/night lighting ---------------------------------------------------------
        // Settings: on/off (off: an even light) and the hour; both remembered across maps.
        let lighting: MapLighting | null = null;
        const lightOn = () => w3.settings.get<boolean>("terrain.lighting.enabled", true) !== false;
        let lightPreview: LightPreviewService | null = null;
        let lightPreviewWatch: { dispose(): void } | null = null;
        void w3.services.get<LightPreviewService>(LIGHT_PREVIEW_SERVICE).then((service) => {
          if (disposed) return;
          lightPreview = service;
          lightPreviewWatch = service.onDidChange(() => applyLight());
          if (service.current()) applyLight();
        }, () => {});
        const lightHour = () => Math.max(0, Math.min(23, Math.round(Number(w3.settings.get<number>("terrain.lighting.hour", 12)) || 0)));
        /** The running cycle's hour (setting terrain.lighting.dayNightCycle); the stored hour stays as the user set it. */
        let cycleHour = lightHour();
        const cycleOn = () => w3.settings.get<boolean>("terrain.lighting.dayNightCycle", false) === true;
        /** The map's own preferences (war3mapExtra.txt: sky model, time of day), as last read; none until then. They go
         *  before the view's own sky and hour: a map that names them is shown so (Use Editor Preference leaves them). */
        let mapExtra: MapExtra = {};
        /** The hour the map fixes (Prefs > Time of Day), else the cycle's or the chosen one. */
        const lightHourNow = () => mapFixedHour(mapExtra) ?? (cycleOn() ? cycleHour : lightHour());
        const lightBox = h("input", { type: "checkbox", checked: lightOn(), onchange: () => { void w3.settings.set("terrain.lighting.enabled", lightBox.checked); keysToMap(); } });
        const lightSelect = h("select", { onchange: () => { void w3.settings.set("terrain.lighting.hour", Number(lightSelect.value)); keysToMap(); } },
          ...Array.from({ length: 24 }, (_, hr) => h("option", { value: String(hr), selected: lightHour() === hr }, `${hr}:00`)));
        /** Game view (V, View > Lock to Game View Settings): the map as the game shows it (viewmodes.ts shownView).
         *  A setting, so it holds for every terrain editor and stays for the next session. */
        const gameViewOn = () => w3.settings.get<boolean>("terrain.gameView", false) === true;
        /** In the view's upper right while game view is on, as the World Editor's "Game View Settings". */
        const gameBadge = h("div.terrain-gameview-badge", { hidden: !gameViewOn(), title: "Game view (V): lit and fogged as in the game, without the editor's marks" }, "Game View");
        /** A partial load says so: closed subterrains aren't drawn, the dimmed strip beside the open ones is read-only. */
        const partialBadge = h("div.terrain-partial-badge", { hidden: !openState?.partial }, openState?.partial ? `${openSummary(openState)} · the dimmed strip is read-only` : "");
        /** Set with the View commands (below): draws the view again after a setting it depends on changed. */
        let viewChanged = () => {};
        /** Set with Light Ranges (below): the rings again at the lights' moment; the timer calls it. */
        let lightsPulseTick = () => {};
        const lightsPulseTimer = setInterval(() => lightsPulseTick(), 100);
        /** Set with the View commands (below): the Camera Bounds line again, after the bounds or the choice changed. */
        let showCameraBounds = (_again?: boolean) => {};
        /** Set with the View commands (below): the subterrain overlay again, after the choice changed or edits. */
        let showSubterrains = (_again?: boolean) => {};
        /** Set with the View commands (below): the acquire range rings again, after the types' ranges were saved. */
        let acquireRangesAgain = () => {};
        /** Set with the minimap panel (below): its picture again after edits, its outline after the camera moved, and
         *  the panel shown or not after its setting changed. */
        let minimapPanelSoon = (_ms?: number) => {}, minimapOutline = () => {}, minimapSetting = () => {};
        /** Set with the layers (below): after another tab opened, the layers that tab draws itself. */
        let layersAfterTab = () => {};
        /** Set with the layers (below): after the playable map moved, every ground layer drawn (they go by its edge). */
        let layersAfterBorder = () => {};
        /** The toolbar's boxes after the tab changed (the Regions tab holds the Regions box on). */
        let viewSyncsAfterTab = () => {};
        const applyLight = () => {
          // Game view lights the map whatever the Lighting box says (the box keeps its choice for afterwards).
          // A light being edited in the Lighting side bar: shown at its preview's time, whatever the box says.
          const edited = lightPreview?.current();
          const preview = edited && edited.root === w3.workspace.project()?.root ? edited : null;
          const on = lightOn() || gameViewOn() || !!preview, hour = preview?.hour ?? lightHourNow();
          // Greyed in game view, the box shows the lighting drawn then.
          lightBox.checked = on;
          lightBox.disabled = gameViewOn() || !!preview;
          lightSelect.value = String(Math.floor(hour));
          const fixed = mapFixedHour(mapExtra) !== null;
          lightSelect.disabled = !on || cycleOn() || !!preview || fixed;
          lightSelect.title = fixed ? "Time of day: fixed by the map (Map Properties > Prefs)" : "Time of day";
          renderer.gameView = on;
          // The game's own lighting models light HD's real shadows more than a map's own do (tone.ts GAME_LIGHT_FILL).
          const filled = (l: SceneLight | null, own: boolean | undefined): SceneLight | null => (l && !own ? { ...l, fill: GAME_LIGHT_FILL } : l);
          const model = (kind: "terrain" | "unit") => preview?.[kind] ?? lighting?.[kind] ?? null;
          const own = (kind: "terrain" | "unit") => !!preview?.[kind] || lighting?.own[kind];
          renderer.terrainLight = on && model("terrain") ? filled(lightAt(model("terrain")!, hour), own("terrain")) : null;
          renderer.waterTint = lighting && lighting.flags & WATER_TINTING ? lighting.waterTint : null;
          renderer.hdWater = lighting?.water ?? HD_WATER_DEFAULTS;
          renderer.unitLight = on && model("unit") ? filled(lightAt(model("unit")!, hour), own("unit")) : null;
          redraw();
        };
        // The running cycle: a step twice a second, none while the page or the view is hidden.
        let cycleAt = 0;
        const cycleTimer = setInterval(() => {
          if (disposed || !cycleOn() || document.hidden || canvas.clientWidth <= 0) { cycleAt = 0; return; }
          const now = performance.now();
          if (cycleAt) cycleHour = stepHour(cycleHour, (now - cycleAt) / 1000, DAY_SECONDS);
          cycleAt = now;
          applyLight();
        }, 500);
        const showBoundary = () => w3.settings.get<boolean>("terrain.boundary", true) !== false;
        /** The playable part as last read from the map; null until then. */
        let playableEdge: Area | null = null;
        const loadBorder = async () => {
          const info = await readMapDoc<{ cameraComplements?: number[]; cameraBounds?: number[] } & Parameters<typeof fogOf>[0]>(w3, "map/war3map.w3i.json").catch(() => null);
          // Closed while it was read: the renderer is gone. A w3i missing or unreadable leaves the border as it is.
          if (!info || disposed) return;
          cameraCorners = cameraBoundsCorners(info);
          showCameraBounds();
          renderer.fog = fogOf({ ...info, terrainFog: info.terrainFog ? namedTerrainFog(info.terrainFog) : undefined });
          playableEdge = playableArea(info, terrain);
          // The border's shade and black water go by the w3i's complements, as the editor's (not the terrain's marks).
          // The layers over the ground go by the edge too (renderer.edgeTiles): made again when it moved.
          const moved = renderer.setPlayable(validComplements(info.cameraComplements));
          redraw();
          if (moved) layersAfterBorder();
        };
        renderer.showBorder = showBoundary();
        renderer.showFog = w3.settings.get<boolean>("terrain.fog", false) === true;
        /** The game's skies, for the view: a map doesn't keep one, the World Editor has it as a preference. */
        const skySelect = h("select", { title: "The sky in this view. It isn't part of the map", onchange: () => { void w3.settings.set("terrain.sky", skySelect.value); keysToMap(); } }, h("option", { value: "" }, "No sky"));
        /** The game's sky list (war3mapExtra.txt's SkyModel is a number of it); empty until read. */
        let skies: SkyChoice[] = [];
        let skySeq = 0;
        const showSkyChoice = async () => {
          // The map's sky (Prefs > Sky Display) wins over the view's own choice, which the box then can't change.
          const fromMap = mapSkyPath(mapExtra, skies);
          const path = fromMap ?? w3.settings.get<string>("terrain.sky", "") ?? "";
          skySelect.value = path;
          skySelect.disabled = fromMap !== null;
          skySelect.title = fromMap !== null ? "The sky in this view: the map's (Map Properties > Prefs > Sky Display)" : "The sky in this view. It isn't part of the map";
          const mine = ++skySeq;
          if (!path) { renderer.sky = null; redraw(); return; }
          const { batches, failed } = await loader.loadModels("sky", [{ path: path.replace(/\.mdl$/i, ".mdx"), replaceable: {}, instances: [{ world: new Float32Array(16), team: 0 } as unknown as ObjectInstance] }]);
          // Another sky was asked for while this one loaded, or the view closed.
          if (mine !== skySeq || disposed) return;
          if (failed.length) { void w3.window.showWarning(`The sky didn't load: ${failed[0].error}`); return; }
          const b = bounds(batches[0].gpu.model);
          renderer.sky = { gpu: batches[0].gpu, radius: Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2 };
          redraw();
        };
        Promise.all([w3.game.readText("UI\\WorldEditData.txt"), w3.game.readText("UI\\WorldEditStrings.txt")]).then(([data, strings]) => {
          skies = skyList(data, strings);
          skySelect.append(...skies.map((s) => h("option", { value: s.path }, s.name)));
          return showSkyChoice();
        }).catch(() => { /* no list, no sky */ });
        // The map's preferences: read now and again when war3mapExtra.txt is saved (Map Properties, the AI tools). A file
        // that's there but can't be read leaves the view's own choices (it says nothing); the newest read wins.
        let extraSeq = 0;
        const loadMapExtra = async () => {
          const mine = ++extraSeq;
          const now = await readProjectMapExtra((p) => w3.workspace.readText(p)).catch(() => ({} as MapExtra));
          if (mine !== extraSeq || disposed) return;
          const before = JSON.stringify([mapExtra.skyModel, mapExtra.timeOfDay]);
          mapExtra = now;
          if (JSON.stringify([mapExtra.skyModel, mapExtra.timeOfDay]) === before) return;
          void showSkyChoice();
          applyLight();
        };
        void loadMapExtra();
        const stopExtraSaves = w3.workspace.onDidSave((path) => { if (path.toLowerCase() === MAP_EXTRA_PATH.toLowerCase()) void viewWork.track(loadMapExtra()); });
        void loadBorder();
        /** The map's weather as last shown, so that only a change starts it over. */
        let weatherShown = "";
        /** The ambient sounds of the weather types shown, and what plays them: while the weather is shown, the setting is
         *  on and this view is in front (the page and the view visible). The app has no overall sound setting. */
        let weatherSounds: AmbientSound[] = [];
        const weatherAudio = new WeatherSound(async (file) => {
          const bytes = await w3.game.read(file.replace(/\//g, "\\"), { shared: true });
          const ext = (/\.(\w+)$/.exec(file)?.[1] ?? "").toLowerCase();
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: ext === "mp3" ? "audio/mpeg" : ext === "ogg" ? "audio/ogg" : ext === "wav" ? "audio/wav" : "audio/flac" }));
          return { audio: newAudio(url), dispose: () => URL.revokeObjectURL(url) };
        });
        const syncWeatherSound = () => {
          const front = !disposed && !document.hidden && canvas.clientWidth > 0;
          weatherAudio.update(weatherSounds, front && renderer.showWeather && w3.settings.get<boolean>("terrain.weatherSound", true) !== false);
        };
        // The view going to the back or coming forward (a tab switch changes no setting).
        const weatherSoundTimer = setInterval(syncWeatherSound, 1000);
        const loadWeather = async () => {
          const [info, regions] = await Promise.all([
            readMapDoc<{ weather?: string }>(w3, "map/war3map.w3i.json").catch(() => null),
            readMapDoc<{ regions: ({ weather: string } & WeatherBox)[] }>(w3, "map/war3map.w3r.json").catch(() => null),
          ]);
          const real = (id?: string) => !!id && id !== "0x00000000";
          const wanted = [...(real(info?.weather) ? [{ id: info!.weather!, box: null as WeatherBox | null }] : []),
            ...(regions?.regions ?? []).filter((r) => real(r.weather)).map((r) => ({ id: r.weather, box: { left: r.left, right: r.right, bottom: r.bottom, top: r.top } as WeatherBox | null }))];
          const key = JSON.stringify(wanted);
          if (key === weatherShown) return;
          weatherShown = key;
          const rows = wanted.length ? new Map(parseSlk(await w3.game.readText("TerrainArt\\Weather.slk").catch(() => "")).map((r) => [r.effectID, r])) : new Map<string, Record<string, string>>();
          const list = renderer.setWeather(wanted.filter((w) => rows.has(w.id)).map((w) => ({ effect: weatherEffect(rows.get(w.id)!), box: w.box })));
          // The weather types' ambient sounds (AmbienceSounds.slk), played while the weather shows.
          const labels = [...new Set(list.map((w) => w.effect.sound).filter(Boolean))];
          const table = labels.length ? parseSlk(await w3.game.readText("UI\\SoundInfo\\AmbienceSounds.slk").catch(() => "")) : [];
          if (disposed) return;
          weatherSounds = labels.flatMap((l) => ambientSound(table, l) ?? []);
          syncWeatherSound();
          for (const w of list) {
            const read = (p: string) => readFile(w3, doc, p).then((buf) => renderer.setWeatherTexture(w, decodeImage(buf, p)));
            void textureCandidates(w.effect.texture + ".blp").reduce<Promise<void>>((p, c) => p.catch(() => read(c)), Promise.reject(new Error("no candidates"))).catch(() => { /* white streaks show it's there */ });
          }
          redraw();
        };
        renderer.showWeather = w3.settings.get<boolean>("terrain.weather", true) !== false;
        void loadWeather();
        const stopWeatherWatch = w3.workspace.onDidChange(() => void loadWeather());
        const stopWeatherSaves = w3.workspace.onDidSave((path) => { if (/war3map\.w3[ir]\.json$/i.test(path)) void viewWork.track(loadWeather()); if (/war3map\.w3i\.json$/i.test(path)) void viewWork.track(loadBorder()); });
        const stopLightSettings = w3.settings.onDidChange((key) => {
          if (key === "terrain.boundary") { renderer.showBorder = showBoundary(); void loadBorder(); }
          if (key === "terrain.minimap.panel") minimapSetting();
          else if (key.startsWith("terrain.minimap.")) minimapPanelSoon();
          if (key === "terrain.sky") void showSkyChoice();
          if (key === "terrain.preserveCopiedHeight" || key === "terrain.enforceWaterLimits" || key === "terrain.enforceCameraBounds" || key === "terrain.resetFixedHeights" || key === "terrain.animate" || key === "terrain.boundary" || /^terrain\.minimap\.(showNeutralBuildings|showCreepCamps|gameMinimap)$/.test(key)) viewSyncs.forEach((f) => f());
          if (key === "terrain.lighting.dayNightCycle") { cycleHour = lightHour(); cycleAt = 0; }
          if (key === "terrain.lighting.hour" && !cycleOn()) cycleHour = lightHour();
          if (key.startsWith("terrain.lighting.")) applyLight();
          if (key === "terrain.gameView" || key === "terrain.fog" || key === "terrain.weather") viewChanged();
          if (key === "terrain.weatherSound" || key === "terrain.weather" || key === "terrain.gameView") syncWeatherSound();
          if (key === "terrain.animate") { renderer.setAnimate(w3.settings.get<boolean>("terrain.animate", true) !== false); redraw(); }
        });
        renderer.setAnimate(w3.settings.get<boolean>("terrain.animate", true) !== false);
        // Only the newest load applies: an older one finishing late (a save during a slow read, a tileset switch)
        // would put back the old light.
        const startLighting = newestOnly(() => loadMapLighting(w3, terrain.tileset), (l) => {
          lighting = l;
          lightBox.title = `The map's day/night lighting (${l.source}); off: an even light`;
          lightSelect.title = "Time of day";
          applyLight();
          // The map's wave flags decide where shoreline foam goes.
          void replanShore();
        }, () => !disposed);
        const reloadLighting = () => void viewWork.track(startLighting());
        // Saved lighting, map properties (light environment) or lighting models change the light.
        const onLightFile = (p: string) => { if (/war3map\.w3[li](\.json)?$|\.mdl$/i.test(p)) reloadLighting(); };
        const stopLightWatch = w3.workspace.onDidSave(onLightFile);
        reloadLighting();

        // ---- editing ------------------------------------------------------------------
        const editable = !doc.readOnly && !lockedText;
        // The World Editor's Advanced switches for this kind of work; the settings are shared by every terrain editor.
        const preserveHeight = () => switchedOn(w3, "terrain.preserveCopiedHeight", SWITCH_DEFAULTS["terrain.preserveCopiedHeight"]);
        const resetFixedOn = () => switchedOn(w3, "terrain.resetFixedHeights", SWITCH_DEFAULTS["terrain.resetFixedHeights"]);
        const enforceWater = () => switchedOn(w3, "terrain.enforceWaterLimits", SWITCH_DEFAULTS["terrain.enforceWaterLimits"]);
        /** The camera bounds' four corners as last read (the Camera Bounds line, B); null until then or without them. */
        let cameraCorners: [number, number][] | null = null;
        /** Where a dragged or nudged object's centre may go: on the map, a unit or item with its collision size or
         *  footprint inside the playable part (unitHalves); a start location 64 inside the whole map, its grid's last
         *  point (we-drive 2026-11-13: nudged on a 64×64 map whose edge is 4096, it stopped at 4032, 4032, past the
         *  playable part's 3328, 3072).
         *  Not held to the camera bounds, as the World Editor's moves aren't. */
        const moveBounds = (e: Placed): Bounds => dooFile?.list.includes(e) ? strictlyInside(wholeMap(handle))
          : e.id === "sloc" ? insetBy(wholeMap(handle), START_CELLS.map((c) => c * 16) as [number, number])
            : insetBy(playableEdge ?? wholeMap(handle), unitHalves.get(e.id) ?? [0, 0]);
        /** One undoable change: a terrain stroke or an object edit. */
        interface Edit { undo(): void; redo(): void; terrain: boolean; objects: boolean }
        /** Undo history; `at` edits are applied, `mark` knows which position the files match. */
        const history: Edit[] = [];
        let at = 0;
        const mark = new SaveMark();
        /** Set by every edit; the minimap is redrawn on the next save. */
        const minimapStale = new Stale();
        /** Tool groups of other extensions, by group id. */
        const groupInsts = new Map<string, TerrainToolGroupInstance>();
        /** Counts every change of the terrain or the placed objects (each goes past notifyGroups): the judged start
         *  previews (StartJudge) are judged again after one. */
        let edits = 0;
        const notifyGroups = (e: Edit) => { edits++; for (const g of groupInsts.values()) g.changed?.({ terrain: e.terrain, objects: e.objects }); };
        /** The regions and cameras as the Regions and Cameras tabs hold them (unsaved ones included), for other modules
         *  (TerrainService.listedObjects): a list is null when its tab isn't there. */
        const liveLists = async () => {
          const r = groupInsts.get("regions"), c = groupInsts.get("cameras");
          return { regions: r?.regionObjects ? [...await r.regionObjects()] : null, cameras: c?.cameraObjects ? [...await c.cameraObjects()] : null };
        };
        const changed = (e: Edit) => {
          notifyGroups(e);
          if (toolGroups.liveLists === liveLists) toolGroups.edited({ terrain: e.terrain, objects: e.objects });
          minimapStale.set();
          occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null;
          if (e.terrain && areaPanel) void showAreaPanel();
          if (e.terrain) { replanCliffs(); renderer.terrainChanged(); if (!e.objects) refloat(); }
          if (e.objects) { objectsTouched = true; void rebuildObjects(); }
          shadowEditsSoon();
          refreshLayersSoon();
          doc.setDirty(mark.isDirty(at));
          redraw();
        };
        // Past its own steps, undo and redo go on to a map resize (Map Size), which reopens the editor.
        const resizeStep = (which: "undo" | "redo") => void w3.commands.execute(`w3.terrainMapSize.${which}`, { quiet: true }).catch(() => {});
        /** True, with a warning, when the view is lost: then nothing is edited (see lostViews). */
        const refuseLost = () => { if (glDead) void w3.window.showWarning(VIEW_LOST); return glDead; };
        const undo = () => { if (refuseLost()) return; if (at > 0) { const e = history[--at]; e.undo(); changed(e); } else resizeStep("undo"); };
        const redo = () => { if (refuseLost()) return; if (at < history.length) { const e = history[at++]; e.redo(); changed(e); } else resizeStep("redo"); };
        /** While a key edits: whether it's the first press or a repeat of a held key. */
        let keyPress: "first" | "repeat" | null = null;
        /** The undo step a held key is building; a repeat joins it. */
        let keyStep: Edit | null = null;
        const pushEdit = (e: Edit) => {
          // A read-only terrain takes no edit: one that got this far (the edits refuse before they change anything) is
          // taken back, with no undo step and nothing unsaved.
          if (!editable) {
            e.undo();
            changed(e);
            void w3.window.showWarning(lockedText ?? "This terrain is read-only.");
            return;
          }
          // A stroke commits here, not through changed(): the view layers follow every edit.
          refreshLayersSoon();
          notifyGroups(e);
          // Other modules (TerrainService.onDidEdit) hear of every edit, not only of undo and redo.
          if (toolGroups.liveLists === liveLists) toolGroups.edited({ terrain: e.terrain, objects: e.objects });
          shadowEditsSoon();
          minimapStale.set();
          occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null;
          if (keyPress === "repeat" && keyStep && history[at - 1] === keyStep && at === history.length && mark.isDirty(at) && !mark.pending(at)) {
            history[at - 1] = keyStep = joinSteps(keyStep, e);
            doc.setDirty(true);
            return;
          }
          mark.truncated(at);
          history.length = at;
          history.push(e);
          at = history.length;
          keyStep = keyPress ? e : null;
          doc.setDirty(mark.isDirty(at));
        };
        /** Runs a key's edit; however long the key is held, it's one undo step. */
        const byKey = (repeat: boolean, edit: () => void) => {
          keyPress = repeat ? "repeat" : "first";
          try { edit(); } finally { keyPress = null; }
        };
        const groundAt = (e: MouseEvent) => {
          const rect = canvas.getBoundingClientRect();
          return renderer.pickGround(renderer.ray(e.clientX - rect.left, e.clientY - rect.top));
        };
        /** A finished terrain stroke as one undo step; objects on the edited
         *  ground follow it (doodads with a fixed height, flag 4, keep theirs). */
        /** The tile lists as they were before the first tile an edit added under custom-tilesets 0 (ensureTile); the
         *  commit that follows takes it, so its undo puts the lists back (the flag, and the list drawn). */
        let pendingTiles: ReturnType<typeof tileSnapshot> | null = null;
        /** `specials`: a cliff brush stroke, after which the special doodads that no longer fit their cliff leave
         *  war3map.doo in the same undo step (lib/terrain/specialfit.ts), as in the World Editor. */
        const commitTerrain = (st: { corners: number[]; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean }, pasted = false): boolean => {
          if (enforceWater()) {
            // Enforce Water Height Limits: water pushed against the limit of the stored level is cut off
            // there and loses its shape, so the whole edit is refused instead.
            const word = () => st.corners.map((i) => ({ hasWater: terrain.corners[i].hasWater, rawWater: terrain.corners[i].rawWater, height: pasted ? undefined : terrain.corners[i].height }));
            // A paste brings its own water word (the stored level, cut off at the end) with its ground: no height of
            // the target's says where that water was meant to lie, so a level at either end counts.
            const after = word();
            st.undo();
            const hits = waterLimitHits(word(), after);
            if (hits.length) {
              // A tile or cliff type the refused edit added goes with it (claimDefaultCliffType, ensureTile).
              if (pendingTiles) { restoreTiles(terrain, pendingTiles); pendingTiles = null; void syncTileList(); minimapStale.set(); }
              if (st.cliffs) replanCliffs(); else void replanShore();
              renderer.terrainChanged();
              redraw();
              void w3.window.showWarning(waterLimitText(hits.length));
              return false;
            }
            st.redo();
          }
          const follow = groundFollowers(st.corners);
          const setZ = (z: number[]) => follow.forEach((p, i) => { p.position = [p.position[0], p.position[1], z[i]]; });
          const zBefore = follow.map((p) => p.position[2]);
          const zAfter = follow.map((p) => groundFor(p.id, p.position[0], p.position[1]));
          const moved = zAfter.some((z, i) => Math.abs(z - zBefore[i]) > 0.01);
          const tilesBefore = pendingTiles;
          pendingTiles = null;
          const tilesAfter = tilesBefore ? tileSnapshot(terrain) : null;
          const putTiles = (s: ReturnType<typeof tileSnapshot> | null) => { if (!s) return; restoreTiles(terrain, s); void syncTileList(); minimapStale.set(); };
          // The specials the stroke leaves without their cliff; under a partial load only those wholly in the open part.
          const dooDoc = dooFile?.doc;
          const specialsBefore = st.specials && dooDoc && Array.isArray(dooDoc.specials) ? dooDoc.specials as unknown[] : null;
          const specialsKept = specialsBefore
            ? specialsAfterCliffs(terrain, specialsBefore, (id) => specialSizes.get(id), partial ? (i) => partial!.corners[i] === OPEN_CORNER : undefined)
            : null;
          const specialsAfter = specialsKept?.removed.length ? specialsKept.kept : null;
          const putSpecials = (list: unknown[] | null) => { if (list && dooDoc) dooDoc.specials = list; };
          // Before pushEdit: a refused edit's undo puts them back.
          putSpecials(specialsAfter);
          pushEdit({
            undo: () => { st.undo(); putTiles(tilesBefore); if (moved) setZ(zBefore); putSpecials(specialsAfter && specialsBefore); },
            redo: () => { putTiles(tilesAfter); st.redo(); if (moved) setZ(zAfter); putSpecials(specialsAfter); },
            terrain: true, objects: moved || !!specialsAfter,
          });
          if (moved || specialsAfter) { if (moved) setZ(zAfter); objectsTouched = true; void rebuildObjects(); } else refloat();
          if (st.cliffs) replanCliffs(); else void replanShore();
          renderer.terrainChanged();
          redraw();
          return true;
        };

        // ---- side panel ---------------------------------------------------------
        const texList = h("div.model-list");
        const markerList = h("div.model-list");
        const status = (row: HTMLElement, cls: string, title?: string) => {
          row.firstElementChild!.className = `model-dot ${cls}`;
          if (title) row.title = title;
        };
        const texHeading = h("h4", {}, `Ground textures (${terrain.groundTiles.length})`);
        const groundFacts = h("div");
        /** Adds tile i's row to the side list and loads its texture. */
        const loadTile = (i: number, paths: Map<string, string>) => {
          const drawn = () => drawnGroundTiles(terrain, ownTiles?.get(terrain.tileset))[i];
          const id = drawn(), path = paths.get(id);
          const row = h("div.model-row", { title: path ?? id }, h("span.model-dot.pending", {}, "●"), h("span", {}, `${id} `), h("small.muted", {}, path?.split("\\").pop() ?? "unknown tile"));
          texList.append(row);
          texHeading.textContent = `Ground textures (${terrain.groundTiles.length})`;
          groundFacts.textContent = `${terrain.groundTiles.length} ground · ${terrain.cliffTiles.length} cliff textures`;
          if (!path) { status(row, "missing"); return; }
          let img = tileImages.get(id);
          if (!img) {
            img = readGroundTexture(w3, doc, path).then(({ buf, name }) => ({ img: decodeImage(buf, name), name }));
            tileImages.set(id, img);
          }
          void artLoad(img.then(({ img: mip, name }) => {
            // The list may have changed meanwhile; only the current index gets it.
            if (drawn() !== id) return;
            renderer.setGroundTexture(i, mip);
            row.title = name;
            status(row, "ok");
            loadRedraw();
          }).catch((e) => status(row, "missing", `${path}: ${(e as Error).message ?? e}`)));
        };
        /** Decoded ground textures by tile id. */
        const tileImages = new Map<string, Promise<{ img: DecodedImage; name: string }>>();
        /** Rebuilds the side list and the renderer's textures after the tile list changed. */
        const syncTileList = async () => {
          const paths = await tilePaths(w3);
          await ownReady;
          // Emptied only now: rows added meanwhile (another sync, a tile being added) would stay otherwise.
          texList.replaceChildren();
          texHeading.textContent = `Ground textures (${terrain.groundTiles.length})`;
          groundFacts.textContent = `${terrain.groundTiles.length} ground · ${terrain.cliffTiles.length} cliff textures`;
          terrain.groundTiles.forEach((_, i) => loadTile(i, paths));
        };

        /** Each tileset's own ground tiles, once read: a tile list equal to its tileset's isn't custom. */
        let ownTiles: Map<string, string[]> | null = null;
        const tilesetList = () => loadTilesets(w3).then((d) => {
          const sets = d.sets.map((s) => ({ id: s.id, name: s.name, tiles: s.tiles.map((t) => t.id) }));
          ownTiles = new Map(sets.map((s) => [s.id, s.tiles]));
          return sets;
        });
        /** Settles once the own lists are read (or failed: then the file's list is drawn). */
        const ownReady = tilesetList().then(() => undefined, () => undefined /* the flag stays set; the palettes say what's missing */);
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
          applyTileList(terrain, tiles, map, cliffData?.types ?? new Map<string, CliffType>(), ownTiles?.get(terrain.tileset));
          const after = snap();
          pushEdit({ undo: () => restore(before), redo: () => restore(after), terrain: true, objects: false });
          void syncTileList();
          replanCliffs();
          renderer.terrainChanged();
          minimapStale.set();
          redraw();
        };
        /** Takes ground tiles out of the list in one undo step (see planRemoval): the removed ids. Refused until the
         *  game's cliff types are read, since what a cliff is made of isn't known before. */
        const removeTiles = (remove: readonly number[], replace: ReadonlyMap<number, number>): string[] => {
          if (!editable) throw new Error("This terrain is read-only.");
          if (!cliffData) throw new Error("The game's cliff types aren't read yet, so it isn't known which tiles cliffs use. Try again in a moment.");
          const plan = planRemoval(terrain.groundTiles, remove, replace, tileUse(terrain, cliffData.types));
          changeTileList(plan.tiles, plan.map);
          return plan.removed;
        };
        /** Removes the tiles nothing uses (one undo step; none, no step): their ids, or null while the cliff types
         *  aren't read. */
        const removeUnusedTiles = (): string[] | null => {
          if (!cliffData) return null;
          const unused = unusedTiles(tileUse(terrain, cliffData.types));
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
          replanCliffs();
          renderer.terrainChanged();
          redraw();
        };
        /** The game's cliff types, refused until they are read; and an edit of the read-only terrain. */
        const cliffTypesForEdit = () => {
          if (!editable) throw new Error("This terrain is read-only.");
          if (glDead) throw new Error(VIEW_LOST);
          if (!cliffData) throw new Error("The game's cliff types aren't read yet. Try again in a moment.");
          return cliffData.types;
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
          const types = cliffData?.types;
          const type = () => weDefaultCliffType(cliffList(terrain, types ?? new Map()), terrain.tileset, types);
          const id = editable && types ? defaultCliffToAdd(terrain.cliffTiles, terrain.tileset, types, MAX_CLIFF_TYPES) : null;
          if (id === null) return { type: type(), takeBack: () => {} };
          const before = tileSnapshot(terrain), hadPending = pendingTiles;
          terrain.cliffTiles.push(id);
          pendingTiles ??= before;
          const added = terrain.cliffTiles.join();
          void syncTileList();
          return {
            type: type(),
            takeBack: () => {
              // Only the list this claim made: a later change of it (an undo, Cliffs…) is left alone.
              if (terrain.cliffTiles.join() !== added) return;
              restoreTiles(terrain, before);
              pendingTiles = hadPending;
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
        /** What the tileset decides besides the tiles: blight, water, shoreline, default lighting. */
        const loadTilesetArt = () => {
        loadBlightAndWater();
        Promise.all([tilePaths(w3), ownReady]).then(([paths]) => terrain.groundTiles.forEach((_, i) => loadTile(i, paths)))
          .catch((e) => texList.replaceChildren(h("div.model-warn", {}, `Terrain.slk: ${(e as Error).message ?? e}`)));
        };
        /** The tileset's blight texture and water frames (also read again when the map's imports changed). */
        const loadBlightAndWater = () => {
        // The tileset's blight texture (UI\WorldEditData.txt, [TileSets]: name,texture).
        void artLoad(w3.game.readText("UI\\WorldEditData.txt").then(async (text) => {
          const entry = parseIni(text).get("TileSets")?.get(terrain.tileset.toLowerCase());
          const path = entry?.split(",")[1]?.trim();
          if (!path) return;
          const { buf, name } = await readGroundTexture(w3, doc, `${path}.blp`);
          renderer.setGroundTexture(BLIGHT_TEXTURE, decodeImage(buf, name));
          loadRedraw();
        }).catch(() => { /* blight shows as the placeholder colour */ }));
        // The tileset's water (TerrainArt\Water.slk, row "<tileset>Sha"): animation frames
        // <texFile>00…, frames per second, and the shallow/deep colour ramp (alpha, r, g, b).
        void artLoad(w3.game.readText("TerrainArt\\Water.slk").then((text) => {
          const rows = parseSlk(text);
          const row = rows.find((r) => r.waterID === `${terrain.tileset}Sha`) ?? rows.find((r) => r.waterID?.toLowerCase() === `${terrain.tileset}sha`.toLowerCase());
          if (!row) return;
          // Shoreline models: <shoreDir>\<file>\<file>0.mdx.
          const shore = (file: string) => `${row.shoreDir}\\${file}\\${file}0.mdx`;
          if (row.shoreDir && row.shoreSFile) {
            shoreModels = { straight: shore(row.shoreSFile), outside: shore(row.shoreOCFile || row.shoreSFile), inside: shore(row.shoreICFile || row.shoreSFile) };
            void replanShore();
          }
          const argb = (k: string) => [`${k}_R`, `${k}_G`, `${k}_B`, `${k}_A`].map((c) => Number(row[c] ?? 255) / 255);
          const frames = Math.max(1, Number(row.numTex) || 1);
          // `lighting` 0 (Dungeon, Underground, Felwood): the map's lighting leaves the water as it is.
          renderer.setWaterLook({ rate: Number(row.texRate) || 1, shallowMin: argb("Smin"), shallowMax: argb("Smax"), deepMin: argb("Dmin"), deepMax: argb("Dmax"), lit: Number(row.lighting ?? 1) !== 0 }, frames);
          for (let i = 0; i < frames; i++) {
            const path = frames > 1 ? `${row.texFile}${String(i).padStart(2, "0")}.blp` : `${row.texFile}.blp`;
            // The tileset's own water frames (`_Tilesets/<letter>.w3mod`) where it has them.
            void artLoad(readFile(w3, doc, path, terrain.tileset).then((buf) => { renderer.setWaterFrame(i, decodeImage(buf, path)); loadRedraw(); }, () => {}));
          }
        }).catch(() => { /* the default water colour */ }));
        };
        loadTilesetArt();
        // HD water's waves: the game's water normal map (the HD art has one; without it the water is flat). The same
        // for every tileset, so read once; a graphics mode change opens the editor again.
        if (artMode() !== "sd") {
          const path = "ReplaceableTextures\\Water\\Water_Normal.blp";
          void artLoad(readFile(w3, doc, path).then((buf) => { renderer.setWaterWave(decodeImage(buf, path)); loadRedraw(); }, () => {}));
        }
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
          if (snap.raw === 0 && !pendingTiles && (snap.raw !== terrain.customTilesetsRaw || snap.ground.join() !== terrain.groundTiles.join())) pendingTiles = snap;
          return slot;
        };
        const addTile = (id: string): number | null => {
          // The slot drawn as the tile: with the flag 0 by the tileset's own list, not the file's (paintSlot).
          const own = ownTiles?.get(terrain.tileset);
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
          terrain.customTilesetsRaw = customTilesFlag(terrain.groundTiles, ownTiles?.get(terrain.tileset));
          terrain.customTilesets = terrain.customTilesetsRaw !== 0;
          // A tile with its own cliff type adds that type (cliff indices follow the tile order), while the cliff list
          // has room: a full one keeps its cliffs (Cliffs… adds and removes cliff types).
          if (cliffData) {
            const ct = [...cliffData.types.values()].find((c) => c.groundTile === id);
            if (ct && !terrain.cliffTiles.includes(ct.cliffID) && terrain.cliffTiles.length < MAX_CLIFF_TYPES) terrain.cliffTiles.push(ct.cliffID);
          }
          const added = terrain.groundTiles.length - 1;
          // Load in the background so the stroke starts right away. A paste that was refused took it out again meanwhile.
          // The flag going from 0 to 1 changes what the other slots are drawn with (drawnGroundTiles): all of them reload.
          if (drawnAsOwn && terrain.customTilesetsRaw !== 0) void syncTileList();
          else void tilePaths(w3).then((paths) => { if (terrain.groundTiles[added] === id) loadTile(added, paths); });
          minimapStale.set();
          return terrain.groundTiles.length - 1;
        };
        /** ensureTile for an edit that may change nothing (Replace Tiles: the command and the area panel): `takeBack`
         *  puts the tile lists back as they were before, so a run that replaced nothing leaves no tile added (nor the
         *  list settled or the flag changed). Call it with no wait in between, as placePaste does. */
        const tryEnsureTile = (id: string): { slot: number | null; takeBack(): void } => {
          const before = tileSnapshot(terrain), hadPending = pendingTiles;
          const slot = ensureTile(id);
          return {
            slot,
            takeBack: () => {
              const now = tileSnapshot(terrain);
              if (now.raw === before.raw && now.ground.join() === before.ground.join() && now.cliffs.join() === before.cliffs.join()) return;
              restoreTiles(terrain, before);
              pendingTiles = hadPending;
              void syncTileList();
              minimapStale.set();
            },
          };
        };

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
        const loader = new ObjectLoader(renderer.gl, (p) => readFile(w3, doc, p, terrain.tileset), () => {
          loadRedraw();
          // Called for every texture that lands, hundreds of times as a map opens: the list is only made again when
          // what is missing changed.
          if (loader.missingVersion === missingListed) return;
          missingListed = loader.missingVersion;
          const list = [...loader.missing];
          // Click: the placed objects whose model uses the texture.
          const users = (tex: string) => {
            const models = loader.modelsUsing(tex);
            return renderer.batches.flatMap((b) => b.instances).filter((i) => i.pick?.placed && models.has(i.pick.model.toLowerCase())).map((i) => i.pick!.placed);
          };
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
        const cliffInfo = h("div.muted", {}, "Loading cliffs…");
        /** Cliff types and the game's file list, once loaded. */
        let cliffData: { types: Map<string, CliffType>; exists: (p: string) => boolean } | null = null;
        /** The ground tiles of the cliff types a terrain's cliffs are drawn with (savedTerrain adds the missing ones);
         *  none while the cliff types aren't read. */
        const cliffGroundOf = (t: Terrain) => (cliffData ? cliffGroundInUse(t, cliffData.types) : []);
        /** Bumped per re-plan so a slow older one can't overwrite a newer one. */
        let cliffGen = 0;
        /** The special doodads as last drawn, the tiles they cover (same order), and their cliff textures and heights
         *  then (specialLooks): a cliff re-plan that changes those (the cliff types once known, a cliff type painted,
         *  a layer raised) draws the objects again. The cliff models leave the covered tiles to them. */
        let specialsPlaced: Placed[] = [], specialRects: TileRect[] = [], specialsLook = "";
        /** Each drawn special's own tile, for the cliff type it takes (specialTileCliffType). */
        const specialTileOf = new WeakMap<Placed, TileRect>();
        /** A special's textures: its cliff type's (specialTextures), unless its type names a texture of its own. */
        const specialLook = (p: Placed, skin: Skin | undefined) => {
          if (!cliffData || (skin && Object.keys(skinTextures(skin)).length)) return undefined;
          const tile = specialTileOf.get(p);
          const list = cliffList(terrain, cliffData.types);
          const type = tile ? specialTileCliffType(terrain, list, tile) : specialCliffType(terrain, list, p.position[0], p.position[1]);
          return type ? specialTextures(type) : undefined;
        };
        const specialLooks = (placed: readonly Placed[], rects: readonly TileRect[]) =>
          placed.map((p, i) => `${specialLook(p, undefined)?.key ?? ""}@${specialBase(terrain, rects[i])}`).join("|");
        /** The tiles the cliffs were last planned without (specialCliffTiles), as a key. */
        let cliffsHidden = "";
        /** The tileset's shoreline models (from Water.slk), once known. */
        let shoreModels: ShoreModels | null = null;
        let shoreGen = 0;
        /** Places shoreline foam where water meets the ground (initially and after edits). */
        async function replanShore() {
          if (!shoreModels) return;
          const gen = ++shoreGen;
          const flags = lighting?.flags ?? CLIFF_SHORE_WAVES | ROLLING_SHORE_WAVES;
          const waves = { cliffShores: (flags & CLIFF_SHORE_WAVES) !== 0, rollingShores: (flags & ROLLING_SHORE_WAVES) !== 0 };
          // A partial load draws no shore in the closed subterrains.
          const plan = planShoreline(terrain, shoreModels, waves).map((r) => (partial ? { ...r, instances: r.instances.filter((i) => !partialHiddenAt(i.world[12], i.world[13])) } : r));
          const { batches } = await loader.loadModels("shoreline", plan.filter((r) => r.instances.length));
          if (gen !== shoreGen) return;
          renderer.setGroup("shoreline", batches);
          redraw();
        }
        /** The game's foliage table (Environment\Foliage\Foliage.txt), read on first use; null when it can't be read. */
        let foliageTable: Promise<FoliageTable | null> | null = null;
        /** The cliffs' ground tiles by corner (planCliffs' groundOverrides), as last planned: no foliage there. */
        let foliageOverrides: ReadonlyMap<number, number> = new Map();
        let foliageGen = 0;
        let foliageTimer: ReturnType<typeof setTimeout> | undefined;
        const foliageInfo = h("div.muted", {}, "");
        /** Counts the changes of what the foliage stands on (the ground, the cliffs' ground tiles, the loaded models);
         *  `foliagePlanned` is the count and level the drawn foliage was planned for. */
        let foliageVersion = 0;
        let foliagePlanned: { version: number; level: FoliageLevel } | null = null;
        /** Plans and loads the ground foliage (View > Foliage, HD and the 3.0 art). Hidden, it isn't planned (applyView
         *  hides the group); what was planned stays for when it's shown again, unless the ground changed meanwhile. */
        async function replanFoliage() {
          clearTimeout(foliageTimer);
          foliageTimer = undefined;
          foliageRunning++;
          try { await replanFoliageNow(); } finally { foliageRunning--; }
        }
        /** Plans running (replanFoliage), for settleView. */
        let foliageRunning = 0;
        /** Until no foliage plan waits or runs (at most 30 s: a plan per frame would never end by itself). */
        const settleFoliage = async () => {
          for (let i = 0; i < 600 && (foliageTimer !== undefined || foliageRunning > 0) && !disposed; i++) await new Promise((done) => setTimeout(done, 50));
        };
        async function replanFoliageNow() {
          const gen = ++foliageGen, version = foliageVersion;
          const level = foliageLevel(w3.settings.get("terrain.foliage.density"));
          if (artMode() === "sd" || !shown.foliage || (foliagePlanned?.version === version && foliagePlanned.level === level)) return;
          foliageTable ??= w3.game.readText("Environment\\Foliage\\Foliage.txt").then(parseFoliage, () => null);
          const table = await foliageTable;
          if (gen !== foliageGen || disposed) return;
          if (!table) { foliageInfo.textContent = "Foliage: the game's Environment\\Foliage\\Foliage.txt can't be read"; return; }
          const drawn = drawnGroundTiles(terrain, ownTiles?.get(terrain.tileset));
          const plan = planFoliage(terrain, table, { level, tileAt: foliageTileAt(terrain, drawn, foliageOverrides), keep: partial ? (x, y) => !partialHiddenAt(x, y) : undefined });
          const { batches, failed } = await loader.loadModels("foliage", plan.models.map((m) => ({ path: m.path, replaceable: {}, instances: [] })));
          if (gen !== foliageGen || disposed) return;
          // The batches come in the plan's order, without the models that failed.
          const broken = new Set(failed.map((f) => f.index));
          const loaded = plan.models.filter((_, i) => !broken.has(i));
          renderer.setGroup("foliage", batches.map((b, i) => ({ ...b, fixed: foliageInstances(loaded[i], bounds(b.gpu.model)), alphaMip: FOLIAGE_ALPHA_MIP })));
          foliagePlanned = { version, level };
          foliageInfo.textContent = plan.count ? `Foliage: ${plan.count.toLocaleString()} clumps of ${loaded.length} models${plan.kept < 1 ? ` (${Math.round(plan.kept * 100)} % of the level's: the most a map gets)` : ""}${failed.length ? ` · ${failed.length} failed` : ""}` : "";
          foliageInfo.title = failed.map((f) => f.error).join("\n");
          redraw();
        }
        /** The foliage as planned and as the last frame drew it (the view's state(), for the smoke test). */
        const foliageState = () => {
          const batches = renderer.batches.filter((b) => b.group === "foliage");
          return {
            level: foliagePlanned?.level ?? null, models: batches.length,
            clumps: batches.reduce((n, b) => n + (b.fixed ? b.fixed.data.length / 16 : 0), 0),
            drawn: { ...renderer.fixedDrawn }, shown: renderer.groupShown("foliage"),
          };
        };
        /** replanFoliage after a pause (terrain strokes plan it once at their end). */
        const foliageSoon = () => {
          clearTimeout(foliageTimer);
          foliageTimer = setTimeout(() => void replanFoliage(), FOLIAGE_DELAY_MS);
        };
        /** Places cliff models for the current layers (initially and after edits). */
        async function replanCliffs(shore = true) {
          if (shore) void replanShore();
          if (!cliffData) return;
          const gen = ++cliffGen;
          const hidden = specialCliffTiles(terrain, specialRects);
          cliffsHidden = [...hidden].join();
          // A partial load places no cliffs in the closed subterrains (their tiles aren't drawn either).
          const noCliffs = partial ? new Set([...hidden, ...partialHiddenTiles()]) : hidden;
          const { requests, groundOverrides, hiddenTiles } = planCliffs(terrain, cliffData.types, cliffData.exists, noCliffs);
          // The specials take the cliff texture and the layer of their ground.
          if (specialsPlaced.length && specialLooks(specialsPlaced, specialRects) !== specialsLook) void rebuildObjects();
          const { batches, failed } = await loader.loadModels("cliffs", requests);
          if (gen !== cliffGen) return;
          const broken = new Set(failed.map((f) => f.index));
          renderer.setGroup("cliffs", batches.map((b) => ({ ...b, followGround: true })));
          renderer.setCliffTiles(new Set([...requests.flatMap((r, i) => (broken.has(i) ? [] : r.tiles)), ...hiddenTiles]), groundOverrides);
          foliageOverrides = groundOverrides;
          foliageVersion++;
          foliageSoon();
          const tiles = requests.reduce((n, r) => n + r.tiles.length, 0);
          cliffInfo.textContent = `${tiles.toLocaleString()} cliff tiles · ${requests.length} cliff models${failed.length ? ` · ${failed.length} failed` : ""}`;
          cliffInfo.title = failed.map((f) => f.error).join("\n");
          redraw();
        }
        /** Cliffs during a stroke: one replan at a time and the newest state after it, or a drag faster than
         *  the models load would never see any. The shore, which takes longer, waits for the end of the stroke. */
        let cliffsBusy = false, cliffsAgain = false;
        const liveCliffs = async () => {
          if (cliffsBusy) { cliffsAgain = true; return; }
          cliffsBusy = true;
          try {
            do { cliffsAgain = false; await replanCliffs(false); } while (cliffsAgain);
          } finally { cliffsBusy = false; }
        };
        Promise.all([w3.game.readText("TerrainArt\\CliffTypes.slk"), w3.game.list()]).then(async ([slk, list]) => {
          const types = new Map(parseSlk(slk).filter((r) => r.cliffID).map((r) => [r.cliffID, r as unknown as CliffType]));
          // Stored paths look like "War3.w3mod:_HD.w3mod:Doodads/…". Only the art
          // layers of the current graphics mode count: HD has cliff variations
          // the classic art lacks.
          const mode = w3.settings.get<string>("game.graphicsMode") ?? "hd";
          const skip = mode === "sd" ? /_(hd|de)\.w3mod:/i : mode === "hd" ? /_de\.w3mod:/i : null;
          const files = new Set(list.filter((p) => !skip?.test(p)).map((p) => p.slice(p.lastIndexOf(":") + 1).toLowerCase()));
          cliffData = { types, exists: (p) => files.has(p.replace(/\\/g, "/").toLowerCase()) };
          await replanCliffs();
        }).catch((e) => { cliffInfo.textContent = `Cliffs: ${(e as Error).message ?? e}`; });

        // ---- placed objects -----------------------------------------------------------
        let dooFile: PlacedFile | null = null, unitsFile: PlacedFile | null = null;
        /** Start locations as last saved: the map's players follow their changes (see syncPlayers). */
        let savedStarts = new Map<number, number[]>();
        /** Doodads as last saved (shadow baseline, like savedW3e). */
        let savedDoodads: Placed[] | null = null;
        let objCtx: { skins: Awaited<ReturnType<typeof loadSkins>>; bases: Map<string, string> } | null = null;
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
        /** An object to select once the placed objects have models (Object Manager double-click). */
        let pendingSel: PlacedRef | null = null;
        /** Cycle Random Groups: 0 shows objects placed from a random group as the question mark, n as what the group's
         *  nth line puts there (a shorter group wraps). `randomGroups` is Map Properties' list, read when cycling starts
         *  and again after war3map.w3i is saved. A view setting: nothing in the map changes. */
        let groupCycle = 0;
        let randomGroups: RandomGroup[] = [];
        /** The line is also on the canvas (data-random-line), for the smoke tests. */
        /** The selection panel's line for a selected random-group object: what the cycle puts there now. */
        let cycleLine: { el: HTMLElement; pl: Placed } | null = null;
        const cycleText = (pl: Placed): string => {
          const id = groupCycle > 0 ? cycledId(pl as Placed & { randomType?: number }, randomGroups, groupCycle - 1) : undefined;
          return id === undefined ? "the question mark" : cycledRandomLabel(id) ?? id;
        };
        /** The game's creeps, neutral buildings and items, from which a random object of a group's line is drawn as a
         *  concrete one (loaded when cycling needs them; none readable: the random object's own model stays). */
        let randomPools: RandomPools | null = null;
        const poolOf = new Map<string, string[]>();
        let gamePools: RandomPools | null = null, poolsKey = "";
        /** The pools with the map's object data as saved: made again when that changed (its key). */
        const ensureRandomPools = async () => {
          const game = gamePools ?? await loadGamePools(w3).catch(() => null);
          if (!game) return;
          gamePools = game;
          const got = await loadRandomPools(w3, game).catch(() => null);
          if (got && (!randomPools || got.key !== poolsKey)) { randomPools = got.pools; poolsKey = got.key; poolOf.clear(); }
        };
        /** Counts the turns of the cycle: a random object is drawn as another member of its pool after each. */
        let cycleStamp = 0;
        /** What a placed object from a random group is drawn as: its line's type, a line that is a random object as one
         *  of that object's pool (stable until the next turn of the cycle). The question mark goes above every one of
         *  them, a plain footman line too (the editor's). */
        const cycledDrawn = (p: Placed): { id: string } | undefined => {
          const line = groupCycle > 0 ? cycledId(p as Placed & { randomType?: number }, randomGroups, groupCycle - 1) : undefined;
          if (line === undefined) return undefined;
          if (!isRandomLine(line) || !randomPools) return { id: line };
          let pool = poolOf.get(line);
          if (!pool) poolOf.set(line, pool = randomPool(line, randomPools));
          const pick = pickFromPool(pool, `${cycleStamp}|${p.position[0]}|${p.position[1]}|${line}`);
          return { id: pick ?? line };
        };
        const setGroupCycle = (n: number) => { groupCycle = n; cycleStamp++; canvas.dataset.randomLine = String(n); if (cycleLine) cycleLine.el.textContent = cycleText(cycleLine.pl); };
        /** What a placed unit or item is drawn as: a random group's line while cycling, else its skin (the World Editor
         *  draws a footman with a knight's skin as the knight: we-drive, 2026-11-10), else its own type. */
        const shownAs = (p: Placed) => cycledDrawn(p)?.id ?? (skinOfEntry(p) !== p.id ? skinOfEntry(p) : undefined);
        /** A placed doodad or destructable is drawn as its skin's type (when it names another). */
        const skinShown = (p: Placed) => (skinOfEntry(p) !== p.id ? skinOfEntry(p) : undefined);
        const marker =(p: Placed, rgb: Vec3): Marker => ({ x: p.position[0], y: p.position[1], z: drawnZ(p), rgb });
        // Units take their player's colour; neutral players (24+) show as Coal.
        const team = (p: Placed) => (p.player !== undefined && p.player < TEAM_COLORS.length ? p.player : NEUTRAL);
        const NEUTRALS: Record<number, string> = { 24: "Neutral Hostile", 25: "Neutral Extra", 26: "Neutral Victim", 27: "Neutral Passive" };
        const ownerName = (n: number) => (n < 24 ? `Player ${n + 1} (${TEAM_COLORS[n]?.[0] ?? "?"})` : NEUTRALS[n] ?? `Player ${n + 1}`);
        /** Stand-ins for the objects that only show as markers (unknown ids, models that didn't load), so
         *  they can be selected like the others. */
        let strays: Stray[] = [];
        let unresolvedDoodads: Placed[] = [], unresolvedUnits: Placed[] = [];
        const drawMarkers = () => {
          renderer.setMarkers("doodads", unresolvedDoodads.map((p) => marker(p, [90, 200, 90])));
          renderer.setMarkers("units", unresolvedUnits.filter((p) => p.id !== "sloc").map((p) => marker(p, TEAM_COLORS[team(p)][1])));
          // Start locations without their model: hidden with the units, and in game view.
          renderer.setMarkers("starts", unresolvedUnits.filter((p) => p.id === "sloc").map((p) => marker(p, [255, 255, 255])));
        };
        /** Every selectable placed object: those with a model and the strays. */
        const allInstances = (): Stray[] => [...renderer.batches.flatMap((b) => b.instances.map((inst) => ({ group: b.group, inst }))), ...strays];
        /** Those a box or Select All can take: not the start locations while game view leaves them out. */
        const shownInstances = (): Stray[] => (renderer.showEditorOnly ? allInstances()
          : [...renderer.batches.filter((b) => !b.editorOnly).flatMap((b) => b.instances.map((inst) => ({ group: b.group, inst }))), ...strays.filter((s) => s.inst.pick?.id !== "sloc")]);
        const findInstance = (entry: Placed): ObjectInstance | null => {
          for (const b of renderer.batches) for (const inst of b.instances) if (inst.pick?.placed === entry) return inst;
          return strays.find((s) => s.inst.pick?.placed === entry)?.inst ?? null;
        };
        /** Models for the current entries (initially and after object edits). */
        /** Splats\UberSplatData.slk, once read; splat textures asked for. */
        let splatTable: Promise<Map<string, SplatDef>> | null = null;
        const splatImages = new Set<string>();
        /** The ground marks, from where the buildings are now. */
        const showSplats = async () => {
          if (!objCtx) return;
          const { skins, bases } = objCtx;
          const table = await (splatTable ??= loadSplatTable(w3).catch(() => new Map<string, SplatDef>()));
          const splats = planSplats(unitsFile?.list ?? [], skins, table, (id) => bases.get(id));
          renderer.setSplats(splats.map((s) => ({ x: s.x, y: s.y, scale: s.def.scale, texture: s.def.texture, blend: s.def.blend, color: s.def.color })));
          for (const tex of new Set(splats.map((s) => s.def.texture))) {
            if (splatImages.has(tex.toLowerCase())) continue;
            splatImages.add(tex.toLowerCase());
            const files = splatTextureFiles(tex, w3.settings.get<string>("game.graphicsMode") ?? "hd");
            const first = async (): Promise<{ buf: Uint8Array; name: string }> => {
              let last: unknown;
              for (const name of files) {
                try { return { buf: await readFile(w3, doc, name, terrain.tileset), name }; } catch (e) { last = e; }
              }
              throw last;
            };
            void artLoad(first().then(({ buf, name }) => { renderer.setSplatTexture(tex, decodeImage(buf, name)); loadRedraw(); }, () => {}));
          }
          redraw();
        };
        /** Set while a redraw of the marks is on its way: a drag moves a building many times a frame. */
        let splatsDue = false;
        const moveSplats = () => {
          if (splatsDue) return;
          splatsDue = true;
          requestAnimationFrame(() => { splatsDue = false; void showSplats(); showShadowObjects(); });
        };
        // ---- shadows (View > Shadows) ---------------------------------------------------
        // The project's terrain shows its war3map.shd (classic graphics), with the cells unsaved edits change
        // predicted; a game map's view only the objects' own shadows (see viewshadows.ts).
        renderer.shadowLook = shadowLookFor(renderer.tone);
        // Game view draws them whatever View > Shadows says, as the World Editor's Lock to Game View Settings does
        // (we-drive SD, (2)LastRefuge's opening view, 2026-11-18: Shadows off and on the same picture with game view
        // on, the same as Shadows on without it; Shadows off without it 2.8, 7.9, 1.5 lighter on the mean).
        const shadowsShown = () => gameViewOn() || switchedOn(w3, "terrain.shadows.visible", true);
        renderer.showShadows = shadowsShown();
        const viewShadows = new ViewShadows({
          terrain, target: renderer, redraw: loadRedraw,
          readBaked: async (): Promise<Baked> => {
            if (doc.path.startsWith("game:") || !w3.workspace.project()) return "absent";
            // A file that isn't there is no shadows; one that's there but can't be read isn't predicted over.
            return w3.workspace.readBytes("map/war3map.shd").then((bytes) => ({ bytes }), (e): Baked => (isNotFoundError(e) ? "absent" : "unreadable"));
          },
          readImage: async (path) => {
            const read = (p: string) => readFile(w3, doc, p, terrain.tileset).then((buf) => decodeImage(buf, p));
            return textureCandidates(path).reduce<Promise<DecodedImage>>((p, c) => p.catch(() => read(c)), Promise.reject(new Error("no candidates")));
          },
          predict: editable ? async (t, doodads, pause, memo) => {
            const sun = { azimuth: w3.settings.get<number>("terrain.shadows.sunAzimuth") ?? 225, elevation: w3.settings.get<number>("terrain.shadows.sunElevation") ?? 30 };
            const skins = objCtx?.skins ?? new Map();
            // The special doodads aren't edited here: the saved state's prediction and the edits' read the same ones.
            const specials = await readSpecialShadows(w3, specialsOf(dooFile?.doc), skins, (p) => readFile(w3, doc, p, terrain.tileset));
            return predictShadows(t, doodads, skins, (id) => objCtx?.bases.get(id), (p) => readFile(w3, doc, p), sun, pause, artMode, undefined, specials, undefined, memo);
          } : null,
        });
        void artLoad(viewShadows.reloadBaked());
        /** Whether units and doodads are shown (View, Ctrl+U, Ctrl+D): hidden ones leave no shadow on the ground either. */
        const shadowsOf = { units: true, doodads: true };
        const showShadowObjects = () => {
          if (objCtx) void viewShadows.objectsChanged(shadowsOf.units ? unitsFile?.list ?? [] : [], shadowsOf.doodads ? dooFile?.list ?? [] : [], skinOf);
        };
        /** Set while a new prediction of the shadow map is due: it waits for the edits to pause. */
        let shadowTimer: ReturnType<typeof setTimeout> | undefined;
        const NO_DOODADS: Placed[] = [];
        const shadowEditsSoon = () => {
          viewShadows.editing();
          clearTimeout(shadowTimer);
          shadowTimer = setTimeout(() => {
            if (disposed || !objCtx) return;
            const key = savedW3e, saved = savedDoodads ?? NO_DOODADS;
            void viewShadows.editsChanged({ key, terrain: () => parseW3e(key), doodads: saved }, structuredClone(dooFile?.list ?? []));
          }, SHADOW_EDIT_DELAY);
        };
        // Saving (or a rebuild after a tool's edit) wrote the shadow map: it's what's stored now.
        const onShadowFile = (path: string) => { if (path.toLowerCase() === "map/war3map.shd") void viewWork.track(viewShadows.reloadBaked()); };
        const stopShadowSaves = w3.workspace.onDidSave(onShadowFile);
        const stopShadowSetting = w3.settings.onDidChange((key) => {
          if (key !== "terrain.shadows.visible" && key !== "terrain.gameView") return;
          renderer.showShadows = shadowsShown();
          viewSyncs.forEach((f) => f());
          redraw();
        });
        const stopShadows = () => { clearTimeout(shadowTimer); viewShadows.dispose(); stopShadowSaves.dispose(); stopShadowSetting.dispose(); };
        /** Pathing texture size of each unit type met so far, null for those without: buildings have one. */
        const buildingCells = new Map<string, [number, number] | null>();
        /** What each unit type met so far takes up, half across and up (resize.ts unitHalf): a drag or nudge keeps it
         *  inside the playable part, as the World Editor's do (moveBounds). Missing: its centre alone. */
        const unitHalves = new Map<string, [number, number]>();
        const loadCells = async (id: string) => {
          if (buildingCells.has(id) || id === "sloc") return;
          pathingData = pathing();
          const data = await pathingData, shape = data.unitShape(id);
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
        /** Object data being taken in by a reload, until it's drawn. */
        let nextCtx: { skins: Awaited<ReturnType<typeof loadSkins>>; bases: Map<string, string> } | null = null;
        /** Each rebuild takes a number: one that is overtaken by a later one drops its result, or an older
         *  load finishing last would draw old skins over new. */
        let rebuildGen = 0;
        /** A placed object's type's skin, and its movement type (units; see Skin.moveType). */
        function skinOf(p: Placed): Skin | undefined {
          return objCtx?.skins.get(p.id) ?? objCtx?.skins.get(objCtx.bases.get(p.id) ?? "");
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
          if (selected?.pick) selectObject(selected);
          if (group.length) { groupRingsStale = true; refreshGroupRings(); }
        }
        /** The specials' footprints by type id (null: unreadable), and what is drawn of them now (for tests). */
        const specialSizes = new Map<string, PathImage | null>();
        let drawnSpecials: { id: string; x: number; y: number; z: number; model: string }[] = [];
        async function rebuildObjects() {
          const ctx = nextCtx ?? objCtx;
          if (!ctx) return;
          const gen = ++rebuildGen;
          if (groupCycle > 0) { await ensureRandomPools(); if (gen !== rebuildGen) return; }
          const { skins, bases } = ctx;
          const doodads = dooFile?.list ?? [], units = unitsFile?.list ?? [];
          markerList.replaceChildren(markerToggle("doodads", "Doodads", doodads.length), markerToggle("units", "Units & items", units.length));
          const baseOf = (id: string) => bases.get(id);
          // The special doodads (cliff and cave models, placed by tile) are drawn with the doodads, but only drawn:
          // no pick, so nothing selects, moves or saves them.
          const specialList = specialsOf(dooFile?.doc);
          const unsized = specialList.filter((sp) => !specialSizes.has(sp.id));
          if (unsized.length) {
            const found = await specialFootprints(w3, unsized, (p) => readFile(w3, doc, p, terrain.tileset)).catch(() => new Map<string, PathImage>());
            for (const sp of unsized) specialSizes.set(sp.id, found.get(sp.id) ?? null);
          }
          if (gen !== rebuildGen) return;
          const specialPlaced = specialPlacements(specialList, skins, (id) => specialSizes.get(id) ?? undefined,
            { x: terrain.offsetX, y: terrain.offsetY }, (_x, _y, tiles) => specialBase(terrain, tiles));
          const rects = specialList.filter((sp) => skins.has(sp.id)).map((sp) => specialTiles(sp, specialSizes.get(sp.id) ?? undefined));
          specialPlaced.forEach((p, i) => specialTileOf.set(p, rects[i]));
          const look = specialLooks(specialPlaced, rects);
          const [d, u, s, sp] = await Promise.all([loader.load("doodads", doodads, skins, () => 0, { baseOf, shownAs: skinShown }),
            loader.load("units", units, skins, team, { baseOf, heightOf: (p, skin) => drawnZ(p, skin.moveType, skin), shownAs, questionAbove: (p) => cycledDrawn(p) !== undefined,
              looksOf: (p, skin) => unitLooks(isUprooted(p), swims(p, skin.moveType)) }),
            loader.load("units", startPreviews(units, startRaces, startHidden), skins, team, { placeholders: false }),
            loader.load("specials", specialPlaced, skins, () => 0, { baseOf, placeholders: false, texturesOf: specialLook })]);
          // The later rebuild does the selection and the rest.
          if (gen !== rebuildGen) return;
          specialsPlaced = specialPlaced;
          specialRects = rects;
          specialsLook = look;
          // The cliff models leave the specials' tiles to them.
          if ([...specialCliffTiles(terrain, rects)].join() !== cliffsHidden) void replanCliffs(false);
          drawnSpecials = sp.batches.flatMap((b) => b.instances.flatMap((i) => (i.pick ? [{ id: i.pick.id, x: i.world[12], y: i.world[13], z: i.world[14], model: i.pick.model }] : [])));
          for (const b of sp.batches) for (const inst of b.instances) delete inst.pick;
          // Like the cliff models, they stand on a layer and follow the ground's height per vertex (specialBase), and
          // a group of their own: the World Editor's View > Doodads off keeps them, so no hole opens (we-drive,
          // AutumnLeaves_S2, branch we-compare-8); they go with the cliffs.
          renderer.setGroup("doodads", d.batches);
          renderer.setGroup("specials", sp.batches.map((b) => ({ ...b, followGround: true })));
          // The start buildings inside the start locations' rings: drawn see-through without their particles
          // (the editor shows no fire on an orc hall's preview), never picked (no pick), shown and hidden with
          // the units; a town hall that doesn't load is just left out.
          for (const b of s.batches) for (const inst of b.instances) delete inst.pick;
          // The start locations' model and the start buildings are the editor's: game view leaves them out.
          const startsOnly = (b: { instances: ObjectInstance[] }) => b.instances.length > 0 && b.instances.every((i) => i.pick?.id === "sloc");
          previewBatches = s.batches.map(lookOfPreview);
          previewKey = startPreviewKey(units, startRaces, startHidden);
          renderer.setGroup("units", [...u.batches.map((b) => (startsOnly(b) ? { ...b, editorOnly: true } : b)), ...previewBatches]);
          void artLoad(showSplats());
          showShadowObjects();
          for (const id of new Set(units.map((p) => p.id))) void loadCells(id).catch(() => { /* stays free */ });
          // The doodads' grids, for moving them (doodadedit.ts).
          for (const id of new Set(doodads.map((p) => p.id))) void loadDoodadCells(id).catch(() => { /* stays where it is put */ });
          // Objects without a model (start locations, unknown ids) stay markers.
          unresolvedDoodads = d.unresolved;
          unresolvedUnits = u.unresolved;
          strays = [...d.strays, ...u.strays];
          drawMarkers();
          // Each problem shows its objects when clicked; those without a model can be removed at once.
          const found = [...d.problems, ...u.problems];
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
          // Keep the selection on the same entries.
          if (group.length) selectEntries(group.filter((p) => fileOf(p)));
          else {
            const entry = selected?.pick?.placed;
            const again = entry ? findInstance(entry) : null;
            if (again) selectObject(again); else if (selected) clearSelection();
          }
          if (pendingSel) trySelect(pendingSel);
          pendingSel = null;
          // The light ranges of the objects as they are now, and Info Display's rings of the units.
          showLightRanges();
          showDropRings();
          minimapPanelSoon();
          redraw();
        }
        // Object data (models, scales, …), the import list or imported files saved elsewhere (the
        // Object Editor, a Problems fix, the Import Manager): the placed objects are loaded
        // again, imports read anew, and the problem list follows.
        let importsChanged = false;
        // Waited for by ready(): a tool that follows the save (create_object, then place_objects)
        // sees the new types. Selection, camera, undo steps and the dirty flag aren't touched.
        let pathingChanged = false;
        /** A project's terrain has placed objects from the project's object data; a game map's view has none. */
        const projectObjects = !doc.path.startsWith("game:") && !!w3.workspace.project();
        const objectReload = new DebouncedReload(async () => {
          // A save while the first load still reads: that load may have read the old files, so this reload follows it.
          await firstLoad.catch(() => {});
          const imports = importsChanged, pathing = pathingChanged;
          importsChanged = pathingChanged = false;
          try {
            if (imports) {
              loader.reset();
              // Ground textures the map imports: read again for the tiles, without touching the tile list itself.
              tileImages.clear();
              await syncTileList();
              loadBlightAndWater();
              // The foliage's models are read again too (an import may replace one).
              foliageVersion++;
              void replanFoliage();
            }
            // Footprints come from the object data, which the skins don't show: read them again.
            if (pathing) {
              pathingData = null;
              buildingCells.clear();
              doodadCells.clear();
              roomShapes.clear();
              unitHalves.clear();
              occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null;
            }
            const before = objCtx;
            const [skins, { bases, art: data }] = await Promise.all([loadSkins(w3), mapObjectData(w3)]);
            const next = { skins: withObjectArt(skins, data), bases };
            // Only what is placed with a type that looks different is drawn again; models stay loaded.
            const placedTypes = new Set([...(dooFile?.list ?? []), ...(unitsFile?.list ?? [])].map((p) => p.id));
            const changed = before ? changedTypes(before, next, placedTypes) : placedTypes;
            for (const id of changed) { buildingCells.delete(id); doodadCells.delete(id); }
            if (changed.size) roomShapes.clear();
            if (changed.size) occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null;
            // A rebuild that starts meanwhile (a file taken in place) draws with the new data too.
            nextCtx = next;
            try {
              if (imports || changed.size) await rebuildObjects();
              objCtx = next;
            } finally { nextCtx = null; }
          } catch (e) {
            // What changed is still to be taken in: the next reload compares against what is drawn.
            importsChanged ||= imports;
            pathingChanged ||= pathing;
            throw e;
          }
        },(e) => void w3.window.showError(`The placed objects couldn't be loaded again after the save: ${(e as Error).message ?? e}`));
        const onObjectFile = (p: string) => {
          if (projectObjects && /(^|\/)war3map\.w3i(\.json)?$/i.test(p)) void viewWork.track(reloadRaces());
          if (projectObjects && groupCycle > 0 && /(^|\/)war3map\.w3i(\.json)?$/i.test(p)) void viewWork.track(readRandomGroups().then((g) => { if (g && !disposed) { randomGroups = g; return rebuildObjects(); } }));
          // The properties panel reads its lists and the types' facts anew.
          if (/(^|\/)war3map(\.w3[ir]|\.wts)(\.json)?$/i.test(p)) mapLists = null;
          if (/(^|\/)war3map(Skin)?\.w3[ua](\.json)?$|(^|\/)war3mapMisc\.txt$/i.test(p)) { factsData = null; acquireRangesAgain(); }
          if (/(^|\/)war3(map|campaign)(Skin)?\.w3a(\.json)?$/i.test(p)) readStartGold();
          const art = changesObjectData(p);
          const imported = changesImports(p);
          // Also before the first load is done (see objectReload): it may have read the file before this save.
          if (!projectObjects || (!art && !imported)) return;
          importsChanged ||= imported;
          pathingChanged ||= changesPathing(p);
          objectReload.schedule();
        };
        const stopObjectWatch = w3.workspace.onDidSave(onObjectFile);
        /** Player id → race (war3map.w3i), for the start buildings the start locations show. A file that can't
         *  be read keeps the races last read: they only change what is drawn. */
        let startRaces = new Map<number, number>();
        /** What the previews drawn now were made from (startPreviewKey), and their batches in the units group. */
        let previewKey = "";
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
          const dooText = dooFile ? JSON.stringify(dooFile.doc) : null;
          pathingData = pathing();
          const data = await pathingData;
          const around = await surroundingsFrom({
            tileRules: data.tileRules, ownTiles: (ts) => data.ownTiles(ts), waterOffset: (ts) => data.waterOffset(ts), texture: (p) => data.texture(p),
            pathTex: (id) => { const info = data.placedTex(id); return info ? (info.path ?? "") : undefined; },
          }, ground, dooText, near);
          return around && !disposed ? judgedHidden(ground, placed, around) : null;
        }, redraw);
        const startHidden = (x: number, y: number) => startPreviewHidden(terrain, specialRects, x, y) || startJudge.hiddenAt(x, y);
        let previewBatches: ObjectBatch[] = [];
        let previewGen = 0;
        function lookOfPreview<B extends { instances: ObjectInstance[] }>(b: B) {
          for (const inst of b.instances) delete inst.pick;
          return { ...b, effects: undefined, tint: [1, 1, 1, START_PREVIEW_ALPHA] as [number, number, number, number], editorOnly: true };
        }
        /** Makes only the start buildings again when the start locations or the races changed (checked on each drawn
         *  frame: every edit, undo, paste and MCP call asks for one). Whatever the Melee flag, as in the World Editor
         *  (startPreviews). */
        function refreshStartPreviews() {
          const ctx = nextCtx ?? objCtx;
          if (!ctx || !unitsFile) return;
          const units = unitsFile.list;
          startJudge.changed(`${edits}|${startsKey(units)}`);
          const key = startPreviewKey(units, startRaces, startHidden);
          if (key === previewKey) return;
          previewKey = key;
          const gen = ++previewGen, rebuilt = rebuildGen;
          void viewWork.track(loader.load("units", startPreviews(units, startRaces, startHidden), ctx.skins, team, { placeholders: false }).then((s) => {
            // A full rebuild in between made them itself; a newer change makes them again.
            if (disposed || gen !== previewGen || rebuilt !== rebuildGen) return;
            const fresh = s.batches.map(lookOfPreview);
            renderer.setGroup("units", [...renderer.batches.filter((b) => b.group === "units" && !previewBatches.includes(b)), ...fresh]);
            previewBatches = fresh;
            redraw();
          }));
        }
        /** Map Properties' random groups; null when war3map.w3i can't be read (what is shown stays). */
        const readRandomGroups = async (): Promise<RandomGroup[] | null> => {
          // A file that isn't there has no groups; one that can't be read keeps what is shown.
          return readMapDocStrict<{ unitTables?: RandomGroup[] }>(w3, "map/war3map.w3i.json").then((i) => i?.unitTables ?? [], () => null);
        };
        /** Cycle Random Groups - Next (1) or Previous (-1): what is shown now, for the status line. */
        const cycleRandomGroups = async (step: 1 | -1): Promise<string> => {
          const groups = (await readRandomGroups()) ?? randomGroups;
          if (disposed) return "";
          randomGroups = groups;
          const most = Math.max(0, ...groups.map((g) => g.lines?.length ?? 0));
          if (!most) { setGroupCycle(0); void rebuildObjects(); return "This map has no random groups with lines (Map Properties › Random Groups)."; }
          setGroupCycle((((groupCycle + step) % (most + 1)) + most + 1) % (most + 1));
          await rebuildObjects();
          return groupCycle === 0 ? "Random groups: objects from a group show as the question mark." : `Random groups: showing line ${groupCycle} of each group.`;
        };
        const autoCycleOn = () => w3.settings.get<boolean>("terrain.placement.autoCycleRandomGroups", true) !== false;
        const mostLines = (groups: readonly RandomGroup[]) => Math.max(0, ...groups.map((g) => g.lines?.length ?? 0));
        /** The ghost last asked for, drawn again when the line it is shown as changes. */
        let lastGhost: Parameters<typeof handle.objects.setGhost>[0] = null;
        /** One tick of Auto Cycle Random Groups (the World Editor's timer): a random line of the groups. */
        const autoCycleTick = async () => {
          if (disposed || !autoCycleOn() || !objCtx) return;
          const groups = (await readRandomGroups()) ?? randomGroups;
          if (disposed || !autoCycleOn()) return;
          randomGroups = groups;
          const line = autoCycleLine(mostLines(groups));
          if (line === groupCycle) return;
          setGroupCycle(line);
          // Only what is drawn from a group changes: no rebuild for a map without group objects.
          const placedGroup = (unitsFile?.list ?? []).some((u) => (u as { randomType?: number }).randomType === 1);
          if (placedGroup) await rebuildObjects();
          if (lastGhost?.group) handle.objects.setGhost(lastGhost);
        };
        let stopAutoCycleTimer = startAutoCycle(() => autoCycleTick());
        // Switched on: the first change comes 3 s later, not at whatever was left of the wait while it was off.
        const stopAutoCycleSetting = w3.settings.onDidChange((key) => {
          if (key !== "terrain.placement.autoCycleRandomGroups" || disposed || !autoCycleOn()) return;
          stopAutoCycleTimer();
          stopAutoCycleTimer = startAutoCycle(() => autoCycleTick());
        });
        const stopAutoCycle = () => { stopAutoCycleTimer(); stopAutoCycleSetting.dispose(); };
        const readRaces = async (): Promise<{ races: Map<number, number> } | null> => {
          const info = await readMapDoc<Parameters<typeof playerRaces>[0]>(w3, "map/war3map.w3i.json").catch(() => null);
          return info ? { races: playerRaces(info) } : null;
        };
        /** After the map's players were saved (Map Properties): the start buildings follow their races. */
        const reloadRaces = async () => {
          await firstLoad.catch(() => {});
          const info = await readRaces();
          if (!info || disposed) return;
          startRaces = info.races;
          refreshStartPreviews();
        };
        let objectsPlaced: Promise<void> = Promise.resolve();
        /** The first load of the placed objects and their types. */
        let firstLoad: Promise<void> = Promise.resolve();
        if (projectObjects) {
          objectsPlaced = firstLoad = Promise.all([
            loadPlacedFile(w3, "war3map.doo", "doodads").catch(() => null),
            loadPlacedFile(w3, "war3mapUnits.doo", "units").catch(() => null),
            loadSkins(w3),
            mapObjectData(w3),
            readRaces(),
          ]).then(async ([df, uf, skins, { bases, art, unread }, races]) => {
            if (races) startRaces = races.races;
            dooFile = df;
            savedDoodads = structuredClone(df?.list ?? []);
            unitsFile = uf;
            savedStarts = startLocations(uf?.list ?? []);
            if (kept) {
              const restored = [restorePlaced(df, kept.doodads), restorePlaced(uf, kept.units)];
              if (restored.some(Boolean)) objectsTouched = true;
            }
            objCtx = { skins: withObjectArt(skins, art), bases };
            // A map's own doodad or destructable data that can't be read may change a type's range: scales stay then.
            scalesKnown = !unread.some((p) => /\.w3[bd]\.json$/i.test(p));
            // The map's own unit data that can't be read may change a type's movement type: heights stay then.
            unitMovesKnown = !unread.some((p) => /\.w3u\.json$/i.test(p));
            // The w3i is read while the snap runs, so the flags are fixed right after it (a slow read left the snapped doodads unfixed for a moment).
            const w3iRead = df && fixesDoodads() ? readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null) : undefined;
            if (df && snapsDoodads()) await snapOnOpen(df);
            if (df && !disposed && fixesDoodads()) await fixOnOpen(df, scalesKnown, false, w3iRead);
            if (disposed) return;
            // The facings the World Editor reads war3mapUnits.doo with (doodadedit.ts unitAnglesAsOpened), with the
            // doodads' (setting Snap Doodads on Load): not an edit either; the next save writes them.
            // A file of version 7 or 8 too: the World Editor's save writes it as version 13 (unitsversion.ts), so the next save does.
            const anglesFixed = !!uf && unitsFile === uf && snapsDoodads() && unitAnglesAsOpened(partial ? uf.list.filter(inOpenArea) : uf.list) > 0;
            if (uf && unitsFile === uf && (anglesFixed || unitsUpgradeDue(uf))) objectsTouched = unitAnglesUnsaved = true;
            // A doodads file of version 7, 8 or 12 the same (dooversion.ts): not an edit, the next save writes it as 13.
            if (df && dooFile === df && dooUpgradeDue(df)) objectsTouched = true;
            // Auto Cycle Random Groups: a group's objects are drawn as one of its lines from the start, a random one.
            if (autoCycleOn()) {
              const g = await readRandomGroups();
              if (disposed) return;
              if (g) { randomGroups = g; setGroupCycle(autoCycleLine(mostLines(g))); }
            }
            await rebuildObjects();
            // A doodad without lights of its own whose model has some: the World Editor's save gives them, so the
            // next save writes the doodads file (dooversion.ts); not an edit, as the version's upgrade above.
            if (df && dooFile === df && !partial && !objectsTouched && df.list.some(lightless)) {
              const lights = await doodadLights(df);
              if (!disposed && dooFile === df && df.list.some((d) => lightless(d) && !!lights(d as unknown as Record<string, unknown>)?.length)) objectsTouched = true;
            }
          });
        }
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
          if (!unitsFile || !objCtx || !unitMovesKnown) return false;
          if (!switchedOn(w3, "terrain.units.groundOnSave", SWITCH_DEFAULTS["terrain.units.groundOnSave"])) return false;
          // A partial load: what lies outside the open subterrains is read-only (the backend refuses its change).
          return groundUnits(unitsFile.list, terrain, skinOf, inOpenArea);
        };
        const snapsDoodads = () => switchedOn(w3, "terrain.doodads.snapOnLoad", SWITCH_DEFAULTS["terrain.doodads.snapOnLoad"]);
        const fixesDoodads = () => switchedOn(w3, "terrain.doodads.fixOnLoad", SWITCH_DEFAULTS["terrain.doodads.fixOnLoad"]);
        /** Pathing texture size of each doodad and destructable type met so far, null for those without (doodadgrid.ts). */
        const doodadCells = new Map<string, PathSize | null>();
        const loadDoodadCells = async (id: string) => {
          if (doodadCells.has(id)) return;
          pathingData = pathing();
          const data = await pathingData;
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
          for (const p of unitsFile?.list ?? []) keys.add(`${unitRoomKind(p)}:${p.id}`);
          const missing = [...keys].filter((k) => !roomShapes.has(k));
          if (!missing.length) return;
          pathingData = pathing();
          const data = await pathingData;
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
          const others = [...(units ? (dooFile?.list ?? []) : list).filter((p) => !was.has(p)).map((p) => cellsOf("w3d", p)),
            ...(units ? list : (unitsFile?.list ?? [])).filter((p) => !was.has(p)).map((p) => cellsOf(unitRoomKind(p), p))];
          const beforeKind = (p: Placed) => (units ? unitsEntryKind(was.get(p) as Placed, skinById(was.get(p)!.id)?.kind) : "w3d");
          const ok = roomForReplaced(others, changed.map((p) => ({ before: cellsOf(beforeKind(p), was.get(p)!), after: cellsOf(units ? unitRoomKind(p) : "w3d", p) })));
          return new Set(changed.filter((_, i) => !ok[i]));
        };
        const skinById = (id: string) => objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? "");
        const isDoodadType = (id: string) => { const k = skinById(id)?.kind; return k === "w3d" || k === "w3b"; };
        /** Whether type `id` is a doodad that stands on the water where there is water (Skin.floats: lily pads, …). */
        const floatsType = (id: string) => { const s = skinById(id); return s?.kind === "w3d" && !!s.floats; };
        /** A destructable type's Elevation Sample Radius (Skin.elevRadius; none for a custom type, whose own entry
         *  hasn't one), 0 for anything else. */
        const elevRadiusOf = (id: string) => { const s = objCtx?.skins.get(id); return s?.kind === "w3b" ? s.elevRadius ?? 0 : 0; };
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
          fix: fixesDoodads() && scalesKnown,
          size: (id) => (isDoodadType(id) ? doodadCells.get(id) : null),
          scaleRule: (id) => {
            const skin = skinById(id), range = skin ? savedScaleRange(skin) : undefined;
            return skin && range ? { kind: skin.kind, min: range[0], max: range[1] } : null;
          },
          fixedRot: (id) => (scalesKnown ? destructableFixedRot(id) : null),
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
          const n = await snapList(f.list, () => !disposed && dooFile === f, (entry) => repositioned.add(entry));
          if (!n) return;
          objectsTouched = true;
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
        const openRuleSource = (edge: Area | null, scales = scalesKnown): OpenRuleSource => openRuleSourceOf({
          terrain, skins: objCtx?.skins, bases: objCtx?.bases, sizeOf: (id) => doodadCells.get(id) ?? null, fixedRotKnown: scalesKnown, scales, edge,
        });
        /** Gives the doodads of the map just opened the scale and flags the World Editor saves them with
         *  (doodadrules.ts; setting terrain.doodads.fixOnLoad): the scale in its type's range, the outside flag from
         *  the playable area, the solid flag set. Not an edit, as the snap: no undo step, the map isn't marked as
         *  changed, the next save writes them. A map whose w3i can't be read keeps its flags (the playable area isn't
         *  known); a type without a range keeps its scale, and so do all with `scales` false (the map's own ranges
         *  couldn't be read). */
        async function fixOnOpen(f: PlacedFile, scales: boolean, quiet = false, w3iRead?: Promise<{ cameraComplements?: number[] } | null>) {
          // Taken after the wait: a file reloaded meanwhile is another's, and is taken as it is.
          const n = await fixList(f.list, scales, () => !disposed && dooFile === f, w3iRead);
          if (!n) return;
          objectsTouched = true;
          if (quiet) return;
          void w3.window.showInfo(`Set the scale, flags, life or height of ${n} doodad${n === 1 ? "" : "s"} as the World Editor saves them (scale within the type's range, outside flag from the playable area, on the ground or the water unless fixed); the next save writes ${n === 1 ? "it" : "them"} so (setting Fix Doodads on Load).`);
        }
        /** Fix Doodads on Load's scales, flags and life for the doodads of `list`, in place. The number changed; 0 when
         *  `still` is false after the wait or the types aren't loaded. */
        async function fixList(list: Placed[], scales: boolean, still: () => boolean, w3iRead?: Promise<{ cameraComplements?: number[] } | null>): Promise<number> {
          const info = await (w3iRead ?? readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null));
          if (!still() || !objCtx) return 0;
          if (!info) console.warn("doodad flags kept: the map's w3i couldn't be read");
          if (!scales) console.warn("doodad scales kept: the map's doodad or destructable data couldn't be read");
          return fixAsOpened(partial ? list.filter(inOpenArea) : list, openRuleSource(info ? playableArea(info, terrain) : null, scales));
        }
        /** What opening the map does to the doodads of a list (Snap and Fix Doodads on Load, as the settings have them
         *  now), in place: an AI tool's edit of war3map.doo starts from the doodads as the open editor holds them. */
        const openRules = async (list: Placed[]) => {
          await firstLoad.catch(() => {});
          if (snapsDoodads()) await snapList(list, () => !disposed);
          if (!disposed && fixesDoodads()) await fixList(list, scalesKnown, () => !disposed);
        };
        const fileOf = (entry: Placed) => (dooFile?.list.includes(entry) ? dooFile : unitsFile?.list.includes(entry) ? unitsFile : null);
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
          const doodads = (dooFile?.list ?? []).filter((p) => !(((p as Placed & { flags?: number }).flags ?? 0) & 4));
          return [...doodads, ...(unitsFile?.list ?? [])].filter(inside);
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
          objectsTouched = true;
          if (inst?.pick) {
            // The drawn height moves, which for a ship on the water isn't the stored one's move.
            const wasZ = inst.world[14];
            inst.world = placement(entry, inst.pick.extraScale, drawnZ(entry), inst.pick.scaleRange);
            const dz = inst.world[14] - wasZ;
            // Turning an off-centre model (a wall, a bridge) swings its bounds round too: placed again from the model's own.
            if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
            else if (inst.sphere) inst.sphere = [inst.sphere[0] + dx, inst.sphere[1] + dy, inst.sphere[2] + dz, inst.sphere[3]];
            if (inst === selected) selectObject(inst);
            if (strays.some((s) => s.inst === inst)) drawMarkers();
          }
          if (group.includes(entry)) groupRingsStale = true;
          redraw();
        };
        /** Group rings are rebuilt once per frame batch of moves, not per object. */
        let groupRingsStale = false;
        const refreshGroupRings = () => {
          if (!groupRingsStale) return;
          groupRingsStale = false;
          renderer.setSelection(group.map(findInstance).filter((i): i is ObjectInstance => !!i?.pick).map(ringOf));
        };
        type Pose = { position: [number, number, number]; angle: number; flags?: number };
        const poseOf = (p: Placed): Pose => ({ position: [...p.position] as [number, number, number], angle: p.angle, flags: flagsOf(p) });
        /** One undo step for moving/turning several entries. */
        const moveEdits = (entries: Placed[], before: Pose[]) =>
          pushMoveEdit(entries, before, entries.map(poseOf), { setPlacement, refreshRings: refreshGroupRings, pushEdit });
        /** Sets the border flag of what was placed or moved, from where it ended up, and puts any building
         *  that got past the keys and the mouse on its grid: typed coordinates and the "Edit all" fields. */
        const settleMoved = async () => {
          for (const p of unitsFile?.list ?? []) {
            if (!repositioned.has(p)) continue;
            const [x, y] = onGrid(p.id, p.position[0], p.position[1]);
            if (x !== p.position[0] || y !== p.position[1]) p.position = [x, y, heightAt(terrain, x, y)];
          }
          if (!dooFile || !repositioned.size) return;
          // Taken out before the await: what is moved meanwhile stays in the set for the next save.
          const moved = new Set(repositioned);
          repositioned.clear();
          const info = await readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json").catch(() => null);
          if (!info) { for (const p of moved) repositioned.add(p); return; }
          const edge = playableArea(info, terrain);
          // Fix Doodads on Load: the solid flag as well, as the World Editor saves it (doodadrules.ts savedFlags).
          const flagsFor = fixesDoodads() ? savedFlags : borderFlags;
          for (const p of dooFile.list) {
            const flags = flagsOf(p);
            if (moved.has(p) && flags !== undefined) (p as Placed & { flags?: number }).flags = flagsFor(flags, !inArea(p.position[0], p.position[1], edge));
          }
        };
        const deleteSelected = () => deleteEntries(selectedEntries());
        /** Deletes placements as one undo step. */
        const deleteEntries = (entries: Placed[]) => {
          // Each entry with its file and index, so undo restores the order.
          const items = entries.map((entry) => ({ entry, f: fileOf(entry)! })).filter((x) => x.f)
            .map((x) => ({ ...x, i: x.f.list.indexOf(x.entry) })).sort((a, b) => a.i - b.i);
          if (!items.length) return;
          const doIt = () => { for (const { entry, f } of items) f.list.splice(f.list.indexOf(entry), 1); };
          doIt();
          clearSelection();
          pushEdit({ undo: () => { for (const { entry, f, i } of items) f.list.splice(i, 0, entry); }, redo: doIt, terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
        };
        /** Fields the selection panel edits. */
        type Props = Pick<Placed, "player" | "variation" | "scale" | "position" | "angle"> & { flags?: number };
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
            facing: change.angle === undefined ? undefined : (change.angle * 180) / Math.PI, scale: change.scale }, wholeMap(handle));
          if (why) {
            void w3.window.showWarning(`Not changed: ${why}`);
            if (selected) selectObject(selected);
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
            if (selected) selectObject(selected);
            return;
          }
          pushEdit({ undo: () => Object.assign(entry, structuredClone(before)), redo: () => Object.assign(entry, structuredClone(after)), terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
        };
        // ---- properties: hit points, hero, inventory, drops, … (unitprops.ts) ---------------------
        /** The types' facts, read once and again after the object data or gameplay constants are saved. */
        let factsData: Promise<FactsData> | null = null;
        /** The map's item tables and regions, for the drops and the waygate destination; read again after they're saved.
         *  `tablesLive`: the tables are those of the open Map Properties editor, unsaved changes included. */
        type MapLists = { tables: ItemTableInfo[] | null; regions: { index: number; name: string }[]; tablesLive?: boolean;
          /** Map Properties' random groups as saved (names resolved); null when war3map.w3i can't be read. */
          groups: RandomGroup[] | null };
        /** The lists as saved, read once and again after a save. */
        let mapLists: Promise<MapLists> | null = null;
        /** The lists as last read, for a change that can't wait for them (the Item Drops tab reads them before it shows). */
        let knownLists: MapLists | null = null, listsRead = 0;
        /** Map Properties' service, for the item tables as its open editor holds them; null without it (disabled). */
        let mapInfoService: Promise<MapInfoService | null> | null = null;
        /** The lists now: the item tables of an open Map Properties editor of this project (unsaved changes included),
         *  else as saved. */
        /** This editor's project: Map Properties of another one (opened meanwhile) isn't its. */
        const listsRoot = w3.workspace.project()?.root ?? "";
        const loadMapLists = async (): Promise<MapLists> => {
          const read = ++listsRead;
          const [saved, svc] = await Promise.all([loadSavedLists(), mapInfoService ??= w3.services.get<MapInfoService>(MAP_INFO_SERVICE).catch(() => null)]);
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
          return fileOf(p) === dooFile ? (k === "w3d" ? "w3d" : k ?? "w3d") : unitsEntryKind(p, k);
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
          if (!editable) return "this terrain is read-only.";
          // A change that waited (an item picked) while this editor was closed: it would go nowhere.
          if (disposed) return "the terrain editor was closed meanwhile.";
          // Objects deleted or reloaded since the panel was made aren't changed.
          if (items.some((it) => !fileOf(it.entry)?.list.includes(it.entry))) return "the selection changed meanwhile; select the objects again.";
          const before = items.map((it) => propSnapshot(it.entry));
          const r = changeEach(items, ctx);
          if ("error" in r) return r.error;
          if (!r.changed.length) return null;
          const after = items.map((it) => propSnapshot(it.entry));
          const set = (v: Record<string, unknown>[]) => items.forEach((it, i) => restoreProps(it.entry, v[i]));
          pushEdit({ undo: () => set(before), redo: () => set(after), terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
          return null;
        };
        /** The Properties part of the selection panel for `entries`, filled in once the types' facts are read. Nothing
         *  is shown if the selection has moved on by then. */
        const propsSlot = (selected: Placed[]) => {
          // A start location has no properties: what the other objects share is shown (Ctrl+A selects it too).
          const entries = selected.filter((p) => p.id !== "sloc");
          const slot = h("div.terrain-props-slot");
          const stillShown = () => slot.isConnected && JSON.stringify(selectedEntries().map((p) => fileOf(p)?.list.indexOf(p))) === JSON.stringify(selected.map((p) => fileOf(p)?.list.indexOf(p)));
          void Promise.all([factsOf(entries), loadMapLists()]).then(([items, lists]) => {
            if (!stillShown()) return;
            const ctx: PropContext = { tables: lists.tables?.map((t) => t.number), regions: lists.regions.map((r) => r.index), groups: lists.groups ?? undefined };
            const show = () => { const panel = propsPanel(host); slot.replaceChildren(...(panel ? [panel] : [])); };
            const host: Parameters<typeof propsPanel>[0] = {
              items, regions: lists.regions, groups: lists.groups, readOnly: !editable,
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
          if (disposed || w3.workspace.project()?.root !== root) return;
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
            readOnly: !editable, tables: lists.tables, tablesUnsaved: !lists.tablesLive && w3.editors.isDirty("map/war3map.w3i.json"),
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
          const stillShown = () => slot.isConnected && JSON.stringify(selectedEntries().map((p) => fileOf(p)?.list.indexOf(p))) === JSON.stringify(selected.map((p) => fileOf(p)?.list.indexOf(p)));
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
        type MassField = "x" | "y" | "z" | "facing" | "scale" | "variation" | "owner";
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
          const set = (v: Props[]) => entries.forEach((p, i) => Object.assign(p, structuredClone(v[i])));
          pushEdit({ undo: () => set(before), redo: () => set(after), terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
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
            const why = placedValueProblem(asked, wholeMap(handle));
            if (why) return `${p.id}: ${why}`;
          }
          applyMass(entries, (p, i) => {
            const v = vals[i];
            switch (field) {
              case "x": case "y": {
                const x = field === "x" ? v : p.position[0], y = field === "y" ? v : p.position[1];
                return { position: [x, y, heightAt(terrain, x, y)] };
              }
              case "z": return { position: [p.position[0], p.position[1], v] };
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
          const ids = new Set(selectedEntries().map((p) => p.id));
          selectEntries(allPlaced().filter((o) => ids.has(o.id)).map((o) => o.p));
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
          const nameOf = (id: string) => typeName(names, objCtx?.bases, id) ?? id;
          const found = allPlaced().filter((o) => boxKinds.has(o.kind) && test({ ...varsOf(o.p), id: o.id, kind: o.kind, name: nameOf(o.id) })).map((o) => o.p);
          selectEntries(found);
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
          const entries = selectedEntries(), doodads = entries.filter((p) => dooFile?.list.includes(p));
          if ("rotate" in key) rotateSelected(key.rotate);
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
          const entries = selectedEntries(), before = entries.map(poseOf), [cx, cy] = centreOf(entries.map((p) => p.position));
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
          if (room) await loadRoomShapes(dooFile?.list ?? [], Object.values(swaps).map((id) => `${isDoodadType(id) ? "w3d" : skinById(id)?.kind === "w3t" ? "w3t" : "w3u"}:${id}`));
          if (refuseLost()) return 0;
          // Taken after the waits: an edit meanwhile may have removed some or changed their type.
          swapped = swapped.filter((p) => swaps[p.id] !== undefined && swaps[p.id] !== p.id && !!fileOf(p));
          if (!swapped.length) return 0;
          // The whole entry, so an undo is exact whatever a replace changed (id, skin, variation, life, scale, flags).
          type Look = Placed;
          const look = (p: Placed): Look => entryLook(p);
          let before = swapped.map(look);
          const numVar = (id: string) => handle.objects.type(id)?.numVar ?? 1;
          replacePlaced(swapped as Parameters<typeof replacePlaced>[0], swaps, null, numVar, (id) => objCtx?.skins?.get(id)?.kind);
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
            const units = !!unitsFile?.list.includes(swapped[0]);
            const crowded = crowdedReplacements(units ? unitsFile!.list : dooFile?.list ?? [], was, units);
            for (const p of crowded) restoreEntry(p, was.get(p)!);
            before = before.filter((_, i) => !crowded.has(swapped[i]));
            swapped = swapped.filter((p) => !crowded.has(p));
            if (!swapped.length) return 0;
          }
          const after = swapped.map(look);
          const put = (v: Look[]) => { swapped.forEach((p, i) => restoreEntry(p, v[i])); };
          pushEdit({ undo: () => put(before), redo: () => put(after), terrain: false, objects: true });
          objectsTouched = true;
          await rebuildObjects();
          return swapped.length;
        };
        /** The selection becomes another type where it stands, as one undo step. */
        const replaceSelected = async () => {
          const entries = selectedEntries().filter((p) => p.id !== "sloc");
          const kinds = new Map(entries.map((p) => [p, findInstance(p)?.pick?.kind ?? (dooFile?.list.includes(p) ? "w3d" : "w3u")]));
          if (!kinds.size) return;
          const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
          const chosen = await objects.pick(el, { title: `Replace ${entries.length === 1 ? "this" : `these ${entries.length}`} with…`, kinds: replaceableKinds(kinds.values()) });
          keysToMap();
          if (!chosen || refuseLost()) return;
          const swapped = entries.filter((p) => replaceableBy(kinds.get(p) as string, chosen.kind) && p.id !== chosen.id);
          if (!swapped.length) return;
          const n = await replaceEntries(swapped, Object.fromEntries(swapped.map((p) => [p.id, chosen.id])), false, true);
          if (!n) {
            if (!glDead) void w3.window.showInfo(`Nothing was replaced: each ${chosen.name} would cover another object, which the World Editor's Replace refuses too.`);
            return;
          }
          selectEntries(entries);
          const left = entries.length - n;
          if (left) void w3.window.showInfo(`Replaced ${n}. The other ${left} can't become ${chosen.name}, already are, or would cover another object.`);
        };
        const turnButtons = () => [
          ...([["mirrorX", "Mirror ↔", "Mirror east to west (H)"], ["mirrorY", "Mirror ↕", "Mirror north to south (V)"], ["cw", "Turn 90°", "Turn a quarter clockwise (R, back with Shift+R)"]] as const)
            .map(([turn, label, title]) => h("button", { title, onclick: () => turnSelection(turn) }, label)),
          h("button", { title: "Swap what's selected for another type, where it stands", onclick: () => void replaceSelected().catch((e) => w3.window.showError(String(e))) }, "Replace…"),
        ];

        // ---- heights: Set Uniform Doodad Heights, Reset Selected Doodad Heights ---------------------
        const selectedDoodads = () => selectedEntries().filter((p) => dooFile?.list.includes(p));
        const heightCommands: HeightCommands = {
          uniformDefaultHeight: () => uniformDefaultHeight(selectedDoodads()),
          setUniformHeights: async (height) => {
            if (!editable) return "This terrain is read-only.";
            if (glDead) return VIEW_LOST;
            const doodads = selectedDoodads();
            if (!doodads.length) return "No doodads are selected: select doodads or destructables first.";
            const z = height ?? uniformDefaultHeight(doodads)!;
            if (!Number.isFinite(z)) return "That isn't a height.";
            const steps = history.length, atBefore = at;
            applyMass(doodads, (p) => uniformHeight({ position: p.position, flags: flagsOf(p) }, z));
            return history.length === steps && at === atBefore ? "The selected doodads stand at that height already." : null;
          },
          resetFixedHeights: () => {
            if (!editable) return "This terrain is read-only.";
            if (glDead) return VIEW_LOST;
            const doodads = selectedDoodads();
            if (!doodads.length) return "No doodads are selected: select doodads or destructables first.";
            const steps = history.length, atBefore = at;
            applyMass(doodads, (p) => resetFixedHeight({ position: p.position, flags: flagsOf(p) }, groundFor(p.id, p.position[0], p.position[1])));
            return history.length === steps && at === atBefore ? "None of the selected doodads has a fixed height." : null;
          },
        };
        toolGroups.heightCommands.set(doc.path, heightCommands);
        const heightButtons = (includeReset = true) => !selectedDoodads().length ? [] : [
          h("button", { title: "Put the selected doodads at one height (command: Set Uniform Doodad Heights)", onclick: () => void w3.commands.execute("w3.terrain.setUniformDoodadHeights").then(() => keysToMap()) }, "Set height…"),
          ...(includeReset ? [h("button", { title: "Put the selected doodads that have a height of their own back onto the ground and let them follow it again (command: Reset Selected Doodad Heights)", onclick: () => void w3.commands.execute("w3.terrain.resetFixedObjectHeights").then(() => keysToMap()) }, "Reset height")] : []),
        ];

        // ---- copy and paste ----------------------------------------------------------------
        /** While pasting: what's being pasted. Each click places a copy, until Esc. */
        let pasting: Fragment | null = null;
        /** Where the pointer last was over the ground. */
        let pasteAt: Vec3 | null = null;
        type Ghost = NonNullable<typeof renderer.ghost>;
        let pasteModels: ({ gpu: Ghost["gpu"]; modelScale: number; scaleRange?: readonly [number, number] } | null)[] = [];
        // What the loader must keep when it deletes the models an import change made it forget (loader.reset): all that is
        // drawn, and the models held for pasting.
        loader.live = () => {
          const used = renderer.inUse();
          return { gpus: [...used.gpus, ...pasteModels.flatMap((m) => (m ? [m.gpu] : []))], effects: used.effects };
        };
        /** More would slow the view down, and the shape shows long before that. */
        const MAX_GHOSTS = 300;
        /** What's copied: start locations belong to their players. */
        const copyable = () => selectedEntries().filter((p) => p.id !== "sloc");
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
        const copySelection = () => {
          const entries = copyable();
          if (!entries.length) return false;
          // In the order of the map's files, as the World Editor pastes them (not the order a box picked them in).
          const doodadAt = new Map(dooFile?.list.map((p, i) => [p, i]) ?? []), unitAt = new Map(unitsFile?.list.map((p, i) => [p, i]) ?? []);
          const fileOrder = (p: Placed) => doodadAt.get(p) ?? doodadAt.size + (unitAt.get(p) ?? 0);
          const items = [...entries].sort((a, b) => fileOrder(a) - fileOrder(b)).map((entry) => ({ list: doodadAt.has(entry) ? "doodads" as const : "units" as const, entry }));
          // The centre as the World Editor's (copyCentre): from where each would stand on its own grid, and only on the
          // 64 grid when something of the group has a grid.
          const build = (): Fragment => {
            const own = items.map(({ list, entry: p }): [number, number] => {
              if (list === "units") return onGrid(p.id, p.position[0], p.position[1]);
              const at = ruledPose(p.id, p.position[0], p.position[1], p.angle);
              return [at.x, at.y];
            });
            const rules = doodadRules();
            const free = !items.some(({ list, entry: p }) => (list === "doodads" ? rules.snap && hasPathSize(rules.size(p.id)) : unitGridCells(p.id, buildingCells.get(p.id)) !== null));
            return { ...fragmentOf(items, (x, y) => heightAt(terrain, x, y), copyCentre(own, free)), ...(free ? { free } : {}) };
          };
          const root = w3.workspace.project()?.root;
          const unread = [...new Set(items.filter(({ list, entry: p }) => (list === "doodads" ? isDoodadType(p.id) && !doodadCells.has(p.id) : p.id !== "sloc" && !buildingCells.has(p.id))).map(({ entry: p }) => p.id))];
          const made = clipboard = build();
          takeTypes(made);
          if (unread.length) {
            // Sizes still unread (an object data change empties them): the grid of each is its size's, so the centre and
            // `free` are worked out again once they are, and a paste waits for that.
            made.sizesReady = Promise.all(unread.map((id) => (isDoodadType(id) ? loadDoodadCells(id) : loadCells(id)).catch(() => { /* stays free */ }))).then(() => {
              if (clipboard !== made || disposed || w3.workspace.project()?.root !== root) return;
              const again = build();
              again.typesReady = made.typesReady;
              if (made.types) again.types = made.types;
              clipboard = again;
            });
          }
          return true;
        };
        /** The block of ground Ctrl+C takes. */
        let terrainArea: (CornerArea & { objects: boolean }) | null = null;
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
          if (!a && areaPanel) { areaPanel = false; clearSelection(); }
        };
        /** Whether the side panel shows the area. */
        let areaPanel = false;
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
          const names = await readTileNames(), sets = await handle.tilesets().catch(() => []);
          if (terrainArea !== a) return;
          const cliffGrounds = handle.cliffGroundTiles();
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
          selInfo.className = "terrain-selection";
          selInfo.replaceChildren(
            h("div.terrain-sel-title", {}, h("div.terrain-sel-name", {}, `${a.x1 - a.x0} × ${a.y1 - a.y0} tiles`)),
            h("div.muted", {}, "Ctrl+C copies it · Esc clears it"),
            replaceRow("Ground tile", usedTiles.map(label), [...new Set([...replaceTileNames(terrain, own).map((n) => n.id), ...own])].map(label), async (from, to) => {
              await ownReady;
              if (glDead) return;
              // From here to the commit there is no wait: when nothing is replaced the added tile goes again.
              const added = tryEnsureTile(to), number = added.slot;
              if (number === null) { void w3.window.showWarning("This map can't take another ground tile."); return; }
              // After adding: that may have settled the list (each slot drawn as before).
              const was = replaceSlots(terrain, from, ownTiles?.get(terrain.tileset));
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
        /** The Select tab's mode: dragging selects objects or a block of ground. Holding the area key (AREA_COMMAND, no key by default)
         *  does an area in either; `areaKeyCode` is the key held, so that its release ends it. */
        let areaMode = false, withObjects = true, areaKey = false, areaKeyCode = "";
        /** A press on the way to being an area: where it began. */
        let areaPress: { from: [number, number]; x: number; y: number; moved: boolean } | null = null;
        /** A block of ground, with what stands on it if so chosen. */
        const copyArea = (a: NonNullable<typeof terrainArea>) => {
          const worldX = (x: number) => terrain.offsetX + x * 128, worldY = (y: number) => terrain.offsetY + y * 128;
          const centre = centreOf([[worldX(a.x0), worldY(a.y0)], [worldX(a.x1), worldY(a.y1)]]);
          const inside = { left: worldX(a.x0), right: worldX(a.x1), bottom: worldY(a.y0), top: worldY(a.y1) };
          const items = !a.objects ? [] : ([["doodads", dooFile], ["units", unitsFile]] as const).flatMap(([list, f]) => (f?.list ?? [])
            .filter((p) => p.id !== "sloc" && inArea(p.position[0], p.position[1], inside)).map((entry) => ({ list, entry })));
          clipboard = { ...fragmentOf(items, (x, y) => heightAt(terrain, x, y), centre), ground: groundOf(terrain, a, centre, ownTiles?.get(terrain.tileset)) };
          takeTypes(clipboard);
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
          if (!inArea(x, y, wholeMap(handle))) return null;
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
        const startPaste = (): boolean => {
          if (!clipboard) return false;
          // Its centre is still being worked out from the objects' pathing sizes (copySelection): the paste begins after.
          const waiting = clipboard.sizesReady;
          if (waiting) { void waiting.then(() => { if (!disposed && clipboard && !clipboard.sizesReady) startPaste(); }); return true; }
          setArea(null);
          showTab(null);
          clearSelection();
          const f = pasting = clipboard;
          pasteModels = [];
          const what = [...(f.ground ? [`${f.ground.width - 1} × ${f.ground.height - 1} tiles`] : []), ...(f.objects.length || !f.ground ? [`${f.objects.length} object${f.objects.length === 1 ? "" : "s"}`] : [])];
          selInfo.textContent = `Pasting ${what.join(" and ")}. Click to place, as often as you like · H and V mirror · Shift+R turns · Esc ends.`;
          // The clipboard may come from another map, with buildings this one hasn't met.
          for (const id of new Set(f.objects.filter((o) => o.list === "units").map((o) => String(o.entry.id)))) void loadCells(id).catch(() => { /* stays free */ });
          for (const id of new Set(f.objects.filter((o) => o.list === "doodads").map((o) => String(o.entry.id)))) void loadDoodadCells(id).catch(() => { /* stays where it is put */ });
          void Promise.all(f.objects.slice(0, MAX_GHOSTS).map(async (o) => {
            const skin = skinOf(o.entry as unknown as Placed);
            if (!skin) return null;
            const gpu = await loader.modelFor(skin, Number(o.entry.variation) || 0).catch(() => null);
            return gpu ? { gpu, modelScale: skin.modelScale, scaleRange: scaleRange(skin) } : null;
          })).then((models) => {
            if (!pasting) return;
            pasteModels = models;
            if (pasteAt) showPaste(pasteAt);
          });
          return true;
        };
        const endPaste = () => {
          pasting = null;
          pasteModels = [];
          renderer.ghosts = [];
          drawArea(null);
          clearSelection();
        };
        /** This map's number for each of the ground's tiles, adding those it lacks. -1 where it's full. */
        const tileNumbers = (ids: readonly string[], used: ReadonlySet<number>) => ids.map((id, i) => (used.has(i) ? ensureTile(id) ?? -1 : 0));
        /** Stamps the ground of a paste, adding the tiles it needs. At once, with no wait in between: placePaste
         *  takes the tile lists before and puts them back if the edit is refused. */
        const placeGround = (f: Fragment, g: Vec3) => {
          const ground = f.ground;
          if (!ground) return null;
          const tiles = tileNumbers(ground.tiles, new Set(ground.corners.map((c) => c.texture)));
          const full = tiles.filter((n) => n < 0).length;
          if (full) void w3.window.showWarning(`This map can't take ${full} more ground tile${full === 1 ? "" : "s"}; its first tile stands in.`);
          const { numbers: cliffs, lost } = cliffNumbers(ground, terrain.cliffTiles, MAX_CLIFF_TYPES);
          if (lost) void w3.window.showWarning(`${lost} pasted corner${lost === 1 ? "" : "s"} use${lost === 1 ? "s" : ""} a cliff type this map lacks (or can't number past ${MAX_CLIFF_TYPES - 1}); the map's first cliff type stands in.`);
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
          const tiles = tileSnapshot(terrain), hadPending = pendingTiles;
          const stamped = placeGround(f, g);
          // Ground and objects are one undo step, and objects stand on the new ground. Each click is its
          // own step: without clearing keyStep this click would join the one before.
          keyStep = null;
          keyPress = "first";
          const applied = stamped?.corners.length ? commitTerrain({ ...stamped, cliffs: true }, true) : true;
          if (!applied) {
            // Neither the ground nor the objects that stand on it.
            keyPress = null;
            const added = terrain.groundTiles.length !== tiles.ground.length;
            restoreTiles(terrain, tiles);
            pendingTiles = hadPending;
            // The side list's rows and counts for the tiles that went again.
            if (added) void syncTileList();
            return;
          }
          keyPress = "repeat";
          try { placeObjects(f, g, renames); } finally { keyPress = null; keyStep = null; }
        };
        const placeObjects = (f: Fragment, g: Vec3, renames: ReadonlyMap<string, string> = new Map()) => {
          const added: { entry: Placed; f: PlacedFile }[] = [];
          const skips: PasteSkips = { noFile: 0, offMap: 0, pastPlayable: 0 };
          for (const o of f.objects) {
            const file = o.list === "doodads" ? dooFile : unitsFile, spot = pasteSpot(o, g);
            if (!file) { skips.noFile++; continue; }
            if (!spot) { skips.offMap++; continue; }
            // Units and items can't stand past the playable map, trees and doodads can.
            if (o.list !== "doodads" && playableEdge && !inArea(spot[0], spot[1], playableEdge)) { skips.pastPlayable++; continue; }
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
          const remove = () => { for (const a of added) a.f.list.splice(a.f.list.indexOf(a.entry), 1); };
          const put = () => { for (const a of added) a.f.list.push(a.entry); };
          pushEdit({ undo: remove, redo: put, terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
        };
        /** The key commands that come before a tab's own keys (`ids`: what the key is bound to, the winner first):
         *  turning what's being pasted or what's selected, and the clipboard (Ctrl+C, X, V and A by default). True when
         *  one did something. */
        const earlyKeys = (ids: readonly string[], repeat: boolean) => {
          // Escape (Cancel) ends picking a point for a tool, then the paste, then the area drawn.
          if (ids.includes(CANCEL_COMMAND)) {
            if (toolGroups.picking) { showPickTarget(null); toolGroups.picking.finish(undefined); return true; }
            if (pasting) { endPaste(); return true; }
            if (terrainArea) { setArea(null); return true; }
          }
          const turn = turnOf(ids);
          if (turn && pasting) {
            if (!repeat) { pasting = turnFragment(pasting, turn); if (pasteAt) showPaste(pasteAt); }
            return true;
          }
          if (turn && editable && !activeGroup && selectedEntries().length) { if (!repeat) turnSelection(turn); return true; }
          if (ids.includes(CLIPBOARD_COMMANDS.copy)) {
            if (terrainArea) { copyArea(terrainArea); return true; }
            if (copySelection()) return true;
          }
          if (ids.includes(CLIPBOARD_COMMANDS.cut) && !terrainArea && editable && copySelection()) { deleteEntries(copyable()); return true; }
          if (ids.includes(CLIPBOARD_COMMANDS.paste) && editable && startPaste()) return true;
          if (ids.includes(CLIPBOARD_COMMANDS.selectAll) && !activeGroup) { selectEntries(allPlaced().map((o) => o.p)); return true; }
          return false;
        };
        /** The key commands the open tab takes (`ids` as earlyKeys'): Cancel and Delete when it has something of its own
         *  (placing an object, a region or camera selected), and the list items of the Regions and Cameras tabs. With no
         *  tab taking a list key it does what else it is bound to (Ctrl+Page Up raises the selection). */
        const tabKeys = (ids: readonly string[]) => {
          const g = activeInst();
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

        /** Alt: the selection goes to the pointer, keeping its shape, and follows it while held. */
        const startMoveTo = (g: Vec3) => {
          const entries = selectedEntries();
          objDrag = { entries, before: entries.map(poseOf), anchor: [...entries[0].position] as Vec3, moved: true };
          dragObjects(g);
        };
        /** "Face point": the selection turns toward the pointer until a click (apply) or Esc. */
        let facing: { entries: Placed[]; before: Pose[] } | null = null;
        /** Facing with Ctrl and the button held: it ends when the button is let go. */
        let faceHeld = false;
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
          else { f.entries.forEach((p, i) => setPlacement(p, [...f.before[i].position], f.before[i].angle)); refreshGroupRings(); }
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
        /** Blocked ground and object footprints, built when placing needs it
         *  and dropped after any edit. */
        let occupancyPromise: Promise<Occupancy> | null = null;
        /** What stops a walking unit; dropped with the above. */
        let walkPromise: Promise<Uint8Array> | null = null;
        let maskPromise: Promise<Uint8Array> | null = null;
        let destructablePromise: Promise<Uint8Array> | null = null;
        let standingPromise: Promise<Uint8Array> | null = null;
        let pathingData: Promise<PathingData> | null = null;
        /** The footprints of the game's and the map's types, read once (until the object data changes). */
        function pathing(): Promise<PathingData> { return (pathingData ??= loadPathingData(w3, (p) => readFile(w3, doc, p), (id) => objCtx?.bases.get(id))); }
        const occupancy = () => {
          occupancyPromise ??= (async () => {
            pathingData = pathing();
            const kindOf = (id: string) => (objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? ""))?.kind;
            const placed = [
              ...(dooFile?.list ?? []).map((entry) => ({ entry, kind: "w3d" })),
              ...(unitsFile?.list ?? []).map((entry) => ({ entry, kind: unitsEntryKind(entry, kindOf(entry.id)) })),
            ];
            return Occupancy.build(terrain, await pathingData, placed);
          })();
          return occupancyPromise;
        };

        // ---- selection --------------------------------------------------------------
        const selInfo = h("div.terrain-selection.muted", {}, "Click a unit, item, doodad or destructable.");
        const row = (label: string, value: string) => h("div.terrain-sel-row", {}, h("span.muted", {}, label), h("span", {}, value));
        const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
        let selected: ObjectInstance | null = null;
        /** What the selection says when a click or box took only read-only objects of a partial load. */
        const READ_ONLY_PICK = "That is outside the open subterrains (the dimmed strip or a closed one): read-only here, so it can't be selected. Open Subterrains… opens it.";
        const selectObject = (inst: ObjectInstance) => {
          // A partial load: objects outside the open subterrains are read-only, so they aren't selected (nor moved,
          // turned or deleted with a selection).
          if (inst.pick && !inOpenArea(inst.pick.placed)) {
            clearSelection();
            selInfo.replaceChildren(READ_ONLY_PICK);
            return;
          }
          pendingSel = null;
          selected = inst;
          const p = inst.pick!, pl = p.placed;
          cycleLine = (pl as Placed & { randomType?: number }).randomType === 1 && /^[uib]DNR$/.test(p.id) ? { el: h("span", {}, ""), pl } : null;
          if (cycleLine) cycleLine.el.textContent = cycleText(pl);
          const iconEl = h("img.terrain-sel-icon", { alt: "", hidden: true });
          void w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.icon(p.kind, p.id))
            .then((src) => { if (src) { iconEl.src = src; iconEl.hidden = false; } }).catch(() => { /* no icon */ });
          const nameEl = h("div.terrain-sel-name", {}, p.id === "sloc" ? "Start location" : p.id);
          loadKind(w3, p.kind).then((k) => {
            const base = k.names.get(p.base ?? p.id);
            if (base) nameEl.textContent = p.base ? `${p.id} (custom, based on ${base})` : base;
          }).catch(() => { /* raw id stays */ });
          const skin = objCtx?.skins.get(p.id) ?? objCtx?.skins.get(p.base ?? "");
          const numVar = skin?.numVar ?? 1;
          // Editable fields commit on Enter/blur; each change is one undo step.
          const num = (value: number, step: string, commit: (v: number) => void) =>
            h("input.terrain-sel-num", { type: "number", step, value: fmt(value), onchange: (e: Event) => {
              const typed = (e.target as HTMLInputElement).value, v = Number(typed);
              // An empty box or one that isn't a number changes nothing, and says so (Number("") would be 0).
              if (typed.trim() !== "" && Number.isFinite(v)) return commit(v);
              void w3.window.showWarning("Not changed: type a number.");
              if (selected) selectObject(selected);
            } });
          const triple = (values: number[], step: string, commit: (v: [number, number, number]) => void) =>
            h("span.terrain-sel-triple", {}, ...values.map((v, i) => num(v, step, (nv) => {
              const next = [...values] as [number, number, number];
              next[i] = nv;
              commit(next);
            })));
          const choice = (value: number, options: [number, string][], commit: (v: number) => void) => {
            if (!options.some(([v]) => v === value)) options.push([value, `#${value}`]);
            const sel = h("select", { onchange: () => commit(Number(sel.value)) },
              ...options.map(([v, label]) => h("option", { value: String(v), selected: v === value }, label)));
            return sel;
          };
          const field = (label: string, el: HTMLElement) => h("div.terrain-sel-row", {}, h("span.muted", {}, label), el);
          const ownerOptions = (): [number, string][] => Array.from({ length: 28 }, (_, i) => [i, ownerName(i)]);
          selInfo.className = "terrain-selection";
          selInfo.replaceChildren(
            h("div.terrain-sel-title", {}, iconEl, nameEl),
            row("Type", `${KIND_LABELS[p.kind] ?? p.kind} · ${p.id}${p.base ? ` ← ${p.base}` : ""}`),
            ...(cycleLine?.pl === pl ? [h("div.terrain-sel-row.terrain-sel-cycle", {}, h("span.muted", {}, "Cycle shows"), cycleLine.el)] : []),
            // Near the top, where it's found: what it drops (a creep's loot is what one looks for most).
            dropsSlot([pl]),
            ...(editable ? [
              ...(pl.player !== undefined ? [field("Owner", choice(pl.player, ownerOptions(), (v) => editProps(pl, { player: v })))] : []),
              field("Position", triple(pl.position, "16", (v) => editProps(pl, { position: v }))),
              field("Facing", num((pl.angle * 180) / Math.PI, "15", (v) => editProps(pl, { angle: (v * Math.PI) / 180 }))),
              field("Scale", triple(pl.scale, "0.1", (v) => editProps(pl, { scale: v }))),
              numVar > 1
                ? field("Variation", choice(pl.variation, Array.from({ length: numVar }, (_, i) => [i, String(i)]), (v) => editProps(pl, { variation: v })))
                : row("Variation", String(pl.variation)),
            ] : [
              ...(pl.player !== undefined ? [row("Owner", ownerName(pl.player))] : []),
              row("Position", pl.position.map(fmt).join(", ")),
              row("Facing", `${fmt((pl.angle * 180) / Math.PI)}°`),
              row("Scale", pl.scale.map(fmt).join(", ")),
              row("Variation", String(pl.variation)),
            ]),
            row("Model", p.model),
            propsSlot([pl]),
            h("div.terrain-sel-actions", {},
              h("button", { title: "Ctrl+F1", onclick: () => openObject(p.kind, p.id) }, "Open in Object Editor")),
            // The same order as for several objects below, with Delete last.
            h("div.terrain-sel-actions.wrap", {},
              h("button", { title: "Select every object of this type", onclick: selectSameTypes }, "Select all of this type"),
              h("button", { title: "Move the camera to the object (command: View Selection)", onclick: () => { void viewSelection(); keysToMap(); } }, "View"),
              ...(editable ? [
                h("button", { title: "Make this type the one the Objects tab places (command: Select In Tool Palette)", onclick: () => void selectInPalette().then((why) => { if (why) void w3.window.showInfo(why); keysToMap(); }) }, "Select in palette"),
                h("button", { title: `Turn toward the pointer (${faceKey()}); click to apply`, onclick: startFacing }, "Face point"), ...turnButtons(), ...heightButtons(),
                h("button", { title: "Delete (Del)", onclick: deleteSelected }, "Delete"),
              ] : [])),
            ...(editable ? [h("div.muted", {}, `Drag it to move · [ ] to turn · ${faceKey()} face point · Del to delete · Ctrl+C, then Ctrl+V to copy`)] : []),
          );
          renderer.setSelection(ringOf(inst));
          redraw();
        };
        const openObject = (kind: string, id: string) => {
          w3.commands.execute("w3.objectEditor.open", kind, id).catch((e) => w3.window.showError(String(e)));
        };
        /** What was selected before the selection was cleared, for Select the Last Selection (RECALL_COMMAND). */
        let lastSelected: Placed[] = [];
        const clearSelection = () => {
          pendingSel = null;
          const was = selectedEntries();
          if (was.length) lastSelected = was;
          selected = null;
          cycleLine = null;
          group = [];
          selInfo.className = "terrain-selection muted";
          selInfo.replaceChildren(areaMode ? "Drag over the ground to select an area." : `Click a unit, item, doodad or destructable, or drag a box around several.${withAreaKey(" Hold {key} and drag for an area.") || " The Area button selects ground."}`);
          renderer.setSelection(null);
          redraw();
        };

        /** Several selected objects (box or Ctrl+click); `selected` is then null. */
        let group: Placed[] = [];
        /** Object kinds a selection box picks up. */
        const boxKinds = new Set(["w3u", "w3t", "w3b", "w3d"]);
        /** Selection ring radius per type: the collision size (units) or the
         *  pathing footprint (buildings, doodads, destructables), like the game. */
        const ringRadius = new Map<string, number>();
        const ringLoading = new Set<string>();
        const radiusOf = (kind: string, id: string): number | undefined => {
          const key = `${kind}:${id}`;
          if (ringRadius.has(key)) return ringRadius.get(key);
          if (!ringLoading.has(key)) {
            ringLoading.add(key);
            void (async () => {
              pathingData = pathing();
              const data = await pathingData;
              const texRadius = async (path?: string) => { const t = path ? await data.texture(path) : null; return t ? Math.max(t.width, t.height) * 16 : undefined; };
              let r: number | undefined;
              if (kind === "w3t") r = 24;
              else if (kind === "w3u") { const sh = data.unitShape(id); r = (await texRadius(sh?.path)) ?? sh?.collision ?? 32; }
              else {
                const info = data.placedTex(id), img = info ? (await data.placedImage(info)).image : null;
                r = img ? Math.max(img.width, img.height) * 16 : 32;
              }
              ringRadius.set(key, Math.max(16, r));
              refreshRings();
            })().catch(() => { ringRadius.set(key, 32); });
          }
          return undefined;
        };
        const ringOf = (inst: ObjectInstance) => {
          const [, , , sr] = inst.sphere!, pl = inst.pick!.placed;
          // Until the size is known: a modest share of the model bounds.
          const r = radiusOf(inst.pick!.kind, inst.pick!.id) ?? Math.min(96, Math.max(24, sr * 0.4));
          // Centred on the object position (model bounds can be off-centre).
          // A ship's ring goes round it on the water, not on the sea bed. A flyer's lies on the ground under it, as
          // the World Editor draws it (we-drive, 2026-11-09: a gryphon's green circle on the grass, 240 below it).
          const moveType = moveTypeOf(pl);
          const onWater = goesOnWater(moveType) ? unitDrawHeight(moveType, pl.position[2], waterSurfaceAt(terrain, pl.position[0], pl.position[1]),
            { ground: heightAt(terrain, pl.position[0], pl.position[1]), height: 0 }) : undefined;
          const z = onWater !== undefined ? (Math.abs(onWater - heightAt(terrain, pl.position[0], pl.position[1])) > 0.01 ? onWater : undefined)
            : !heightByMoveType(moveType) && ((flagsOf(pl) ?? 0) & FIXED_HEIGHT) !== 0 ? pl.position[2] : undefined;
          return { x: pl.position[0], y: pl.position[1], z, r, rgb: (pl.player !== undefined && pl.player < 24 ? TEAM_COLORS[pl.player][1] : [120, 255, 120]) as Vec3 };
        };
        /** Click target per object: the same radius as its selection ring. */
        const pickRadius = (inst: ObjectInstance) =>
          radiusOf(inst.pick!.kind, inst.pick!.id) ?? Math.min(96, Math.max(24, (inst.sphere?.[3] ?? 64) * 0.4));
        /** Redraws the selection rings (after a size became known). */
        const refreshRings = () => {
          const insts = (group.length ? group : selected?.pick ? [selected.pick.placed] : []).map(findInstance).filter((i): i is ObjectInstance => !!i?.pick);
          renderer.setSelection(insts.map(ringOf));
          redraw();
        };
        /** Moves the view to entries (the first one) and selects those that have a model. */
        const showEntries = (entries: Placed[]) => {
          if (!entries.length) return;
          // Close enough to see one object (objects without a model are only markers).
          renderer.distance = Math.min(renderer.distance, 1600);
          look(entries[0].position[0], entries[0].position[1]);
          selectEntries(entries);
        };
        /** Selects these entries: none clears, one shows its details, more a summary. */
        const selectEntries = (entries: Placed[]) => {
          pendingSel = null;
          const open = partial ? entries.filter(inOpenArea) : entries;
          const insts = open.map(findInstance).filter((i): i is ObjectInstance => !!i?.pick);
          if (!insts.length) { clearSelection(); if (open.length < entries.length) selInfo.replaceChildren(READ_ONLY_PICK); return; }
          if (insts.length === 1) { group = []; selectObject(insts[0]); return; }
          selected = null;
          group = insts.map((i) => i.pick!.placed);
          renderer.setSelection(insts.map(ringOf));
          // Summary: counts per type, most common first.
          const counts = new Map<string, { kind: string; id: string; n: number }>();
          for (const i of insts) {
            const key = `${i.pick!.kind}:${i.pick!.id}`;
            const c = counts.get(key) ?? { kind: i.pick!.kind, id: i.pick!.id, n: 0 };
            c.n++;
            counts.set(key, c);
          }
          const rows = [...counts.values()].sort((a, b) => b.n - a.n);
          const list = h("div.terrain-sel-list");
          const shown = rows.slice(0, 12);
          list.append(...shown.map((c) => {
            const name = h("span", {}, c.id);
            loadKind(w3, c.kind).then((k) => { const n = typeName(k.names, objCtx?.bases, c.id); if (n) name.textContent = n; }).catch(() => { /* id */ });
            return h("div.terrain-sel-row", {}, h("span.muted", {}, `${c.n} ×`), name,
              h("button.icon-button.terrain-sel-open", {
                title: `Open ${c.id} in the Object Editor`,
                onclick: () => openObject(c.kind, c.id),
              }, "↗"));
          }), ...(rows.length > shown.length ? [h("div.muted", {}, `… ${rows.length - shown.length} more types`)] : []));
          // Owner for all selected units at once.
          const units = group.filter((p) => p.player !== undefined && objCtx?.skins.get(p.id)?.kind !== "w3t");
          const ownerSel = units.length ? (() => {
            const first = units[0].player!, same = units.every((u) => u.player === first);
            const sel = h("select", { onchange: () => setGroupOwner(units, Number(sel.value)) },
              ...(same ? [] : [h("option", { value: "", selected: true }, "(mixed)")]),
              ...Array.from({ length: 28 }, (_, i) => h("option", { value: String(i), selected: same && i === first }, ownerName(i))));
            return sel;
          })() : null;
          // "Edit all": an expression per field, applied to every selected object.
          const vars = group.map(varsOf);
          const common = (k: MassField) => {
            const vs = vars.map((v) => v[k]);
            return vs.every((v) => Math.abs(v - vs[0]) < 1e-3) ? fmt(vs[0]) : "mixed";
          };
          const massField = (label: string, k: MassField, title: string) => {
            const input = h("input.terrain-sel-expr", {
              type: "text", placeholder: common(k), title,
              onkeydown: (e: KeyboardEvent) => {
                if (eventKey(e) !== "Enter" || !input.value.trim()) return;
                const err = massEdit(group, k, input.value.trim());
                input.classList.toggle("invalid", !!err);
                input.title = err ? `${err}\n\n${title}` : title;
                if (err) w3.window.showWarning(err);
                if (!err) input.value = "";
              },
            });
            return h("div.terrain-sel-row", {}, h("span.muted", {}, label), input);
          };
          const help = "Enter a number or an expression, applied to each object: v = current value, i = index, n = count, x y z facing scale of the object; random(1..1.2), randint(0,9), round(v, 32), min, max, abs, sin/cos (degrees). Examples: x+64 · random(0..360) · i*90 · v*1.1";
          const quick = (label: string, title: string, fn: () => void) => h("button", { title, onclick: fn }, label);
          selInfo.className = "terrain-selection";
          selInfo.replaceChildren(
            h("div.terrain-sel-name", {}, `${group.length} objects selected`),
            list,
            dropsSlot(group),
            ...(editable ? [] : [h("div.terrain-sel-actions", {}, quick("Select all of these types", "Select every object of the selected types", selectSameTypes))]),
            ...(editable ? [
              ...(ownerSel ? [h("div.terrain-sel-row", {}, h("span.muted", {}, `Owner (${units.length})`), ownerSel)] : []),
              propsSlot(group),
              h("div.terrain-sel-sub.muted", { title: help }, "Edit all (Enter applies; hover for help)"),
              massField("X", "x", help), massField("Y", "y", help), massField("Z", "z", help),
              massField("Facing", "facing", help), massField("Scale", "scale", help), massField("Variation", "variation", help),
              h("div.terrain-sel-actions.wrap", {},
                quick("Select all of these types", "Select every object of the selected types", selectSameTypes),
                quick("Face point", `Turn every selected object toward the pointer (${faceKey()}); click to apply`, startFacing),
                ...turnButtons(), ...heightButtons(false),
                quick("Random facing", "A random facing for each object", () => void massEdit(group, "facing", "random(0..360)")),
                quick("Random variation", "A random model variation for each object", () => applyMass(group, (p) => {
                  const n = skinOf(p)?.numVar ?? 1;
                  return n > 1 ? { variation: Math.floor(Math.random() * n) } : null;
                })),
                quick("Random scale", "A random scale within each type's own range (game data)", () => applyMass(group, (p) => {
                  const sk = skinOf(p);
                  if (!sk || sk.maxScale <= sk.minScale) return null;
                  const k = sk.minScale + Math.random() * (sk.maxScale - sk.minScale);
                  return { scale: [k, k, k] };
                })),
                quick("Drop to ground", "Put every selected object onto the ground under it and clear fixed doodad heights", () => applyMass(group, (p) => dropToGround({ position: p.position, flags: flagsOf(p) }, groundFor(p.id, p.position[0], p.position[1]), !!dooFile?.list.includes(p)))),
                h("button", { title: "Delete all selected (Del)", onclick: deleteSelected }, `Delete ${group.length}`)),
              h("div.muted", {}, `Drag one to move all · [ ] turn each · ${faceKey()} face point · Del delete · Ctrl+click adds/removes · Shift+box adds`),
            ] : []),
          );
          redraw();
        };
        const setGroupOwner = (units: Placed[], player: number) => {
          const before = units.map((u) => u.player);
          const apply = (v: (number | undefined)[]) => units.forEach((u, i) => { u.player = v[i]; });
          apply(units.map(() => player));
          pushEdit({ undo: () => apply(before), redo: () => apply(units.map(() => player)), terrain: false, objects: true });
          objectsTouched = true;
          void rebuildObjects();
        };
        /** Entries currently selected (one or many). */
        const selectedEntries = (): Placed[] => (group.length ? group : selected?.pick ? [selected.pick.placed] : []);
        /** What is selected, said so that it can be found again among entries loaded anew (see matchPlaced). */
        const selectionRefs = (): PlacedRef[] => selectedEntries().map((p) => ({ id: p.id, editorId: (p as Placed & { editorId?: number }).editorId, x: p.position[0], y: p.position[1] }));
        /** Selects what `refs` name among the placed objects as they are now; true when any was found. */
        const reselect = (refs: readonly PlacedRef[]): boolean => {
          if (!refs.length) return false;
          const placed = allPlaced().map((o) => o.p);
          const like = placed as unknown as PlacedLike[];
          const found = [...new Set(refs.map((ref) => matchPlaced(like, ref)).filter((i) => i >= 0))].map((i) => placed[i]);
          if (found.length) selectEntries(found);
          return found.length > 0;
        };

        /** Objects whose position projects into the canvas rectangle (CSS pixels). */
        const objectsInBox = (x0: number, y0: number, x1: number, y1: number): Placed[] =>
          objectsInRect(shownInstances(), (pos) => renderer.project(pos), renderer.hiddenGroups, boxKinds, x0, y0, x1, y1);

        const pickAt = (e: MouseEvent) => {
          const rect = canvas.getBoundingClientRect();
          const ray = renderer.ray(e.clientX - rect.left, e.clientY - rect.top);
          // Objects shown only as markers are clicked through their stand-ins, as a box selects them.
          const inst = renderer.pickObject(ray, pickRadius, strays);
          // Shift+click adds or removes an object, as in the World Editor; so does Ctrl+click with nothing
          // selected yet, when it has no point to face.
          if (e.shiftKey || e.ctrlKey || e.metaKey) {
            if (!inst?.pick) return;
            const cur = selectedEntries(), entry = inst.pick.placed;
            selectEntries(cur.includes(entry) ? cur.filter((p) => p !== entry) : [...cur, entry]);
            return;
          }
          // The ground isn't selectable; it's edited with brushes.
          if (inst) { group = []; selectObject(inst); } else clearSelection();
        };

        const tiles = `${terrain.width - 1} × ${terrain.height - 1}`;
        const side = h("div.model-side", {},
          h("h3", {}, TILESETS[terrain.tileset] ?? `Tileset ${terrain.tileset}`),
          h("div.model-facts", {},
            h("div", {}, `w3e v${terrain.version} · ${tiles} tiles`),
            groundFacts,
            cliffInfo, foliageInfo, texInfo,
          ),
          texHeading, texList,
          h("h4", {}, "Selection"), selInfo,
          h("h4", {}, "Placed objects"), markerList, problems,
        );

        function selectBar() {
          const objectsOnly = h("button.chip", { title: `A drag selects objects (a box)${withAreaKey(". Hold {key} and drag to select a block of ground")}`, onclick: () => setMode(false) }, "Objects");
          const ground = h("button.chip", { title: `A drag selects a block of ground, then Ctrl+C copies it. Esc clears it${withAreaKey(". Holding {key} and dragging does this in Objects too")}`, onclick: () => setMode(true) }, "Area");
          const standing = h("input", { type: "checkbox", checked: withObjects, onchange: () => {
            withObjects = standing.checked;
            if (terrainArea) terrainArea = { ...terrainArea, objects: withObjects };
            keysToMap();
          } });
          const standingWrap = h("label.terrain-tool-opt", { title: "Copy the units, items and doodads standing on the area along with its ground" }, standing, " With objects");
          const kindsWrap = h("span.terrain-tool-opt", { title: "Kinds of objects a selection box picks up" }, "Box selects:",
              ...([["w3u", "Units"], ["w3t", "Items"], ["w3b", "Destructables"], ["w3d", "Doodads"]] as const).map(([k, label]) => {
                const cb = h("input", { type: "checkbox", checked: boxKinds.has(k), onchange: () => { if (cb.checked) boxKinds.add(k); else boxKinds.delete(k); keysToMap(); } });
                return h("label.terrain-place-opt", {}, cb, ` ${label}`);
              }));
          const filterRun = h("button", { title: "Select every object matching the filter", onclick: () => void runFilter() }, "Select matching");
          const setMode = (area: boolean) => {
            areaMode = area;
            objectsOnly.classList.toggle("on", !area);
            ground.classList.toggle("on", area);
            standingWrap.hidden = !area;
            kindsWrap.hidden = filterInput.hidden = filterRun.hidden = area;
            dragHint.textContent = dragHintText();
            setArea(null);
            clearSelection();
            keysToMap();
          };
          objectsOnly.classList.add("on");
          standingWrap.hidden = true;
          return h("div.terrain-group-tools", {}, h("span.terrain-tool-opt", {}, objectsOnly, ground), standingWrap, kindsWrap, filterInput, filterRun, modeHint);
        }
        const filterHelp = "Select all objects matching every condition (and the Box selects kinds): field op value, op = != < > <= >= or : (contains). Fields: id, kind (unit, item, destructable, doodad), owner (Player 1 = 1), name, x, y, z, facing, scale, variation. Examples: kind=unit owner=1 · name:tree scale>1.1 · id=LTlt";
        const filterInput = h("input.terrain-filter", {
          type: "text", placeholder: "Filter, e.g. kind=unit owner=1 · name:tree", title: filterHelp,
          onkeydown: (e: KeyboardEvent) => { if (eventKey(e) === "Enter") void runFilter(); },
        });
        const runFilter = async () => {
          if (!filterInput.value.trim()) return;
          const err = await selectMatching(filterInput.value.trim());
          filterInput.classList.toggle("invalid", !!err);
          filterInput.title = err ? `${err}\n\n${filterHelp}` : filterHelp;
        };

        // ---- tool groups of other extensions ("w3.terrain") --------------------------
        /** wpm bytes (header + cells): applies every group's pathing filter. */
        const filterWith = (wpm: Uint8Array, filters: Iterable<(cells: Uint8Array, width: number, height: number) => void>) => {
          const v = new DataView(wpm.buffer, wpm.byteOffset);
          const w = v.getUint32(8, true), hgt = v.getUint32(12, true);
          for (const f of filters) f(wpm.subarray(16), w, hgt);
        };
        const filterPathing = (wpm: Uint8Array) =>
          filterWith(wpm, [...groupInsts.values()].flatMap((g) => g.filterPathing ? [(c: Uint8Array, w: number, h: number) => g.filterPathing!(c, w, h)] : []));
        /** Latest ghost request (older model loads are dropped). */
        let ghostReq = 0;
        /** File each created entry goes to (set by objects.create). */
        const entryFile = new WeakMap<Placed, PlacedFile>();
        /** Rewrites a project JSON document of the format engine (or its raw file when the project keeps it raw). */
        /** Edits a JSON-backed map file in either project form; `change` returning false skips the write. */
        const editDoc = (name: string, change: (d: Record<string, unknown>) => void | boolean) => editMapDoc(w3, name, change);
        /** The minimap icons (war3map.mmp) of the placed units on a terrain; none when the map has no units file. */
        const updateMinimapIcons = async (t: Terrain, units: Placed[] | undefined = unitsFile?.list) => {
          if (unitsFile && units) await writeMinimapIcons(w3, t, units);
        };
        /** Map Size and Camera Bounds (see TerrainEditorHandle.resizeMap). */
        /** One resize, undo or redo at a time (see ResizeHistory.exclusive). */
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
          if (mark.isDirty(at)) await editorApi.save?.();
          const root = w3.workspace.project()?.root;
          return withAllSubterrainsOpen(w3, "Map Size", async () => {
            // The editor opened again on the whole map (Open Subterrains reopens it).
            let whole: OpenedEditor | null = null;
            for (let n = 0; n < 600 && !whole; n++) {
              if (w3.workspace.project()?.root !== root) throw new Error("Map Size: another project was opened. Nothing was changed.");
              const e = editorOf(doc.path);
              if (e && e !== record) { await e.ready(); if (editorOf(doc.path) === e) whole = e; }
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
        /** Set when a resize starts writing the map's files: from then on this editor holds the old map, and is made
         *  again on the new one in its tab (resizeLocked, inplace.ts; record.supersede for Map Size's undo and redo). It
         *  saves nothing, takes no destructable flags or file changes and derives nothing meanwhile: a save of its old terrain landing among the resize's writes put the old size back
         *  over the new one (on a split terrain the resize then failed on the pathing overrides' size and was rolled back;
         *  on a flat one the terrain stayed old under a resized w3i). */
        let superseded = false;
        const SUPERSEDED = "The map is being resized: this terrain editor is made again on the new size, then saves.";
        /** The files a resize rewrites that are in the project but can't be read (absent ones are fine). */
        const resizeReadProblems = async (): Promise<string[]> => {
          const out: string[] = [];
          // The placed objects are what the resize writes the doodad and unit files from: none loaded while the file is
          // there means it couldn't be read when the editor opened.
          if (projectObjects) {
            await firstLoad.catch(() => {});
            const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
            for (const [f, name] of [[dooFile, "war3map.doo"], [unitsFile, "war3mapUnits.doo"]] as const) {
              const lower = `map/${name}`.toLowerCase();
              if (!f && (files.has(lower) || files.has(`${lower}.json`))) out.push(`${name} couldn't be read when the terrain editor opened`);
            }
          }
          for (const name of ["war3map.w3i", "war3map.w3r", "war3map.w3c"]) {
            const p = await mapDocProblem(w3, name);
            if (p) out.push(p);
          }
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
          if (mark.isDirty(at)) await editorApi.save?.();
          // From here on this editor's in-memory map is the old one (see superseded); a save of it still running ends
          // first (the save queue: this one is refused when its turn comes), before anything is kept or written.
          superseded = true;
          await editorApi.save?.().catch(() => {});
          // Every file the resize rewrites is kept, for Undo Resize (Map Size); if it fails halfway they go back.
          // Nothing written yet when keeping them fails: the editor stays as it was.
          const session = await beginResize(w3.workspace, doc.path, "Resize map", shownBefore).catch((e: unknown) => { superseded = false; throw e; });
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
          for (const id of new Set(unitsFile?.list.map((p) => p.id) ?? [])) {
            if (id === "sloc") continue;
            await loadCells(id).catch(() => { /* its centre alone */ });
            const shape = await (pathingData ?? Promise.resolve(null)).then((data) => data?.unitShape(id) ?? null).catch(() => null);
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
          const specials = Array.isArray(dooFile?.doc.specials) ? resizeSpecials(dooFile.doc.specials as unknown[], terrain, change).removed : 0;
          // An unreadable file counts nothing here: the resize itself refuses it, saying which (resizeReadProblems).
          const cams = (await resizeCameras().catch(() => null))?.cameras ?? [];
          const camsGone = cams.length - camerasAfterResize(cams, cameraBounds({ ...terrain, ...next }, complements)).length;
          return (dooFile?.list.filter((p) => !stays(p, true)).length ?? 0) + (unitsFile?.list.filter((p) => !stays(p, false)).length ?? 0) + specials + camsGone;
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
          // Read and moved before anything is written; a bad file is left alone (see planPathingOverrides).
          const stored = await w3.workspace.readText(".w3proj/pathing.json").then((x) => JSON.parse(x) as unknown).catch(() => null);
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
          for (const f of [dooFile, unitsFile]) {
            if (!f) continue;
            for (const p of f.list) {
              if (p.id !== "sloc") continue;
              const s = startAfterResize(p.position[0], p.position[1], rect, edge, pb);
              let outside = s.outside;
              if (!s.kept) {
                if (!aroundRead) { aroundRead = true; around = await startSurroundings(meleeFiles(w3), next, dooFile ? JSON.stringify(dooFile.doc) : null); }
                const from: [number, number] = [p.position[0], p.position[1]];
                const others = f.list.filter((o) => o !== p && stays(o, f === dooFile));
                const valid = around ? validStartPlace(next, from, others, around) : null;
                const at = valid ?? s.at;
                if (valid) outside = !inArea(valid[0], valid[1], edge);
                [p.position[0], p.position[1]] = at;
                movedStarts.push({ player: (p as Placed & { player?: number }).player, from, at });
              }
              const flags = flagsOf(p);
              if (flags !== undefined) (p as Placed & { flags?: number }).flags = borderFlags(flags, outside);
            }
            const keep = f.list.filter((p) => stays(p, f === dooFile));
            removed += f.list.length - keep.length;
            f.list.splice(0, f.list.length, ...keep);
            // The border itself moved, so anything can be on the other side of it now.
            if (f === dooFile) {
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
            if (f === unitsFile) upgradeUnits(f);
            if (f === dooFile) upgradeDoodads(f);
            await savePlacedFile(w3, f);
          }
          await writeTerrainBytes(doc.path, writeW3e(savedTerrain(next, ownTiles?.get(next.tileset), cliffGroundOf(next))), doc);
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
            if (typeof info.flags === "number") info.flags = meleeFlagsAfter(info as unknown as MeleeInfo, unitsFile?.list ?? [], startsPastPlayable(next, unitsFile?.list ?? []));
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
          const doodads = dooFile?.list ?? [];
          // The terrain and doodads as written above, which what follows is made from (w3proj::derived).
          const root = w3.workspace.project()?.root;
          const sources = root ? await w3.backend.invoke<Record<string, string>>("derived_sources", { root }).catch(() => null) : null;
          const { wpm } = await buildPathingMap(w3, next, doodads, rf, w3.settings.get<number>("terrain.pathing.deepWater"), specialsOf(dooFile?.doc));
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
        /** The view's far and near clipping (the World Editor's own when the map opens): the renderer's far plane. */
        const viewClipping = new ViewClipping();
        const clipChanged = () => { renderer.farZ = viewClipping.current().farZ; redraw(); };
        /** A split terrain's terrain.json as the default corner needs it (lib/terrain/defaultcorner.ts); null for a flat
         *  one. One that is there but can't be read is an error, never a flat terrain. */
        const readLayoutFacts = async (): Promise<LayoutFacts | null> => {
          if (!w3.workspace.files().some((f) => f.path.toLowerCase() === LAYOUT_JSON)) return null;
          return parseLayoutFacts(await w3.workspace.readText(LAYOUT_JSON));
        };
        /** Why the default corner can't be changed here now, or null. */
        const defaultCornerRefusal = (facts: LayoutFacts): string | null => {
          if (!editable) return lockedText ?? "This terrain is read-only";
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
          terrain, editable, redraw, host: el, resizeMap, resizeRemovals,
          restored: (group) => kept?.groups[group] ?? null,
          viewClip: () => viewClipping.current(),
          lookThroughClip: (c) => { viewClipping.lookThrough(c); clipChanged(); },
          path: doc.path, partial: !!partial, undo, redo,
          terrainChanged: (cliffs) => { renderer.terrainChanged(); if (cliffs) void liveCliffs(); doc.setDirty(true); redraw(); },
          commitTerrain,
          tilesets: tilesetList,
          setTileset: (id) => {
            if (id === terrain.tileset) return;
            if (partial) throw new Error(PARTIAL_PALETTE);
            const set = (v: string, custom: number) => {
              terrain.tileset = v;
              terrain.customTilesetsRaw = custom;
              terrain.customTilesets = custom !== 0;
              loadTilesetArt();
              reloadLighting();
            };
            const before = terrain.tileset, customBefore = terrain.customTilesetsRaw;
            // The tile list is custom or not by the tileset's own list.
            const custom = customTilesFlag(terrain.groundTiles, ownTiles?.get(id));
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
            if (!editable) throw new Error(lockedText ?? "This terrain is read-only.");
            if (partial) throw new Error("Only some subterrains are open: the closed ones' corners aren't loaded, so it can't be told whether the other version holds them. Open all subterrains (Open Subterrains…) first.");
            // A split terrain's default corner has to fit too (terrain.json's check): the value its uncovered corners have now.
            const dc = await defaultCornerState();
            if (disposed) return;
            if (version === terrain.version) return;
            // The terrain as the save writes it (with the flag 0 the tileset's own list, and the cliffs' ground tiles).
            const problem = w3eVersionProblem(savedTerrain(terrain, ownTiles?.get(terrain.tileset), cliffGroundOf(terrain)), version)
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
            if (disposed) return;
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
            const own = ownTiles?.get(terrain.tileset);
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
          groundTileUse: () => (cliffData ? tileUse(terrain, cliffData.types) : null),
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
              const skin = objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? "");
              // A destructable whose type has no pathing texture isn't turned to its fixed rotation by the World Editor
              // (placed: any angle, as a doodad; moved: it stays; doodad-turn-we spec): none, and none while the texture is unread (a path that skipped ready).
              const fixedRot = skin ? presetFixedRot(skin.kind, skin.fixedRot, doodadCells.get(id)) : null;
              return skin ? { kind: skin.kind, numVar: skin.numVar, randScale: skin.randScale, minScale: skin.minScale, maxScale: skin.maxScale, fixedRot, ...(skin.moveType !== undefined ? { moveType: skin.moveType } : {}), ...(skin.kind === "w3d" && skin.floats ? { floats: true } : {}), ...(elevRadiusOf(id) > 0 ? { elevRadius: elevRadiusOf(id) } : {}) } : null;
            },
            ready: async (id) => { if (isDoodadType(id)) await loadDoodadCells(id).catch(() => { /* its type stays as it is */ }); },
            create: (kind, id, at) => {
              const f = kind === "w3u" || kind === "w3t" ? unitsFile : dooFile;
              if (!f) return `This project has no ${kind === "w3u" || kind === "w3t" ? "war3mapUnits.doo" : "war3map.doo"}.`;
              // A partial load: only into the open subterrains (the save would refuse it), said at once.
              if (!inOpenArea({ position: [at.x, at.y] })) return notOpenText("Not placed: the spot", at.x, at.y);
              // A ship in water on the surface, as the World Editor saves it; anything else on the ground.
              const moveType = kind === "w3u" ? (objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? ""))?.moveType : undefined;
              const entry = newEntry(f, id, [at.x, at.y, savedUnitZ(moveType, kind === "w3d" ? groundFor(id, at.x, at.y) : heightAt(terrain, at.x, at.y), waterSurfaceAt(terrain, at.x, at.y))], at.player, kind, startGold);
              entry.angle = at.angle;
              repositioned.add(entry);
              entryFile.set(entry, f);
              return entry;
            },
            list: () => [...(unitsFile?.list ?? []), ...(dooFile?.list ?? [])],
            buildingSpot: async (id, x, y) => { await loadCells(id).catch(() => { /* stays free */ }); return onGrid(id, x, y); },
            sendBackCrowded: async (list, was, kind) => {
              const entries = list as Placed[], units = kind === "units";
              const both = [...entries, ...([...was.values()] as Placed[])];
              // Units' shapes are read by "kind:id" for the old types too, which a list already changed no longer holds.
              if (units) await loadRoomShapes(dooFile?.list ?? [], both.map((p) => `${unitRoomKind(p)}:${p.id}`));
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
            doodadLights: async (entries) => { await objectsPlaced.catch(() => {}); return doodadLightsIn(entries as Placed[]); },
            backdrop: (kind, x, y) => isBackdrop(kind, x, y, playableEdge, wholeMap(handle)),
            update: () => {
              objectsTouched = true;
              void rebuildObjects();
            },
            insert: (entries) => {
              // A new doodad on its grid and within its scale range, as the World Editor places it (doodadedit.ts). One put
              // back by a redo already is: the rules change nothing then.
              settleDoodads((entries as Placed[]).filter((e) => entryFile.get(e) === dooFile && !dooFile?.list.includes(e)), { place: true, scale: true });
              for (const e of entries) { const f = entryFile.get(e as Placed); if (f && !f.list.includes(e as Placed)) f.list.push(e as Placed); }
              objectsTouched = true;
              void rebuildObjects();
            },
            remove: (entries) => {
              for (const e of entries) { const f = entryFile.get(e as Placed) ?? fileOf(e as Placed); const i = f?.list.indexOf(e as Placed) ?? -1; if (i >= 0) f!.list.splice(i, 1); }
              objectsTouched = true;
              void rebuildObjects();
            },
            setGhost: (g) => {
              ghostReq++;
              lastGhost = g;
              if (!g) { renderer.ghost = null; redraw(); return; }
              const shown = (g.group && groupCycle > 0 ? cycledId({ id: g.id, randomType: 1, randomGroup: g.group.group, randomPosition: g.group.position }, randomGroups, groupCycle - 1) : undefined) ?? g.id;
              const skin = objCtx?.skins.get(shown) ?? objCtx?.skins.get(objCtx.bases.get(shown) ?? "");
              if (!skin) { renderer.ghost = null; redraw(); return; }
              const req = ghostReq;
              const entry = { id: shown, variation: g.variation ?? 0, position: [g.x, g.y, groundFor(shown, g.x, g.y)] as [number, number, number], angle: g.angle, scale: [1, 1, 1] as [number, number, number], player: g.player };
              void loader.modelFor(skin, entry.variation).then((gpu) => {
                if (req !== ghostReq) return;
                renderer.ghost = { gpu, world: placement(entry, skin.modelScale, drawnZ(entry, skin.moveType, skin), scaleRange(skin)), team: g.player !== undefined && g.player < TEAM_COLORS.length ? g.player : NEUTRAL, ok: g.ok };
                redraw();
              }).catch(() => { renderer.ghost = null; redraw(); });
            },
            blockers: (objectsOnly) => {
              const blocked = async () => {
                pathingData = pathing();
                const data = await pathingData;
                // Units walk off and items are walked over: of those, only buildings stay in the way.
                const buildings = (unitsFile?.list ?? []).filter((e) => data.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" }));
                const placed = [...(dooFile?.list ?? []).map((entry) => ({ entry, kind: "w3d" })), ...buildings];
                return objectsOnly ? Occupancy.mask(terrain, data, placed) : (await Occupancy.build(terrain, data, placed)).blocked;
              };
              return objectsOnly ? (maskPromise ??= blocked()) : (walkPromise ??= blocked());
            },
            standing: () => (standingPromise ??= (async () => {
              pathingData = pathing();
              const data = await pathingData;
              const isDestructable = (id: string) => (objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? ""))?.kind === "w3b";
              const placed = [
                ...(dooFile?.list ?? []).filter((e) => !isDestructable(e.id)).map((entry) => ({ entry, kind: "w3d" })),
                ...(unitsFile?.list ?? []).filter((e) => data.unitShape(e.id)?.path).map((entry) => ({ entry, kind: "w3u" })),
              ];
              return Occupancy.mask(terrain, data, placed);
            })()),
            baseOf: (id) => objCtx?.bases.get(id),
            modelShape: async (id) => {
              const skin = objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? "");
              if (!skin) return null;
              const gpu = await loader.modelFor(skin, 0).catch(() => null);
              if (!gpu) return null;
              const { min, max } = bounds(gpu.model);
              const x = max[0] - min[0], y = max[1] - min[1];
              return { length: Math.max(x, y) * skin.modelScale, alongX: x >= y };
            },
            destructables: () => (destructablePromise ??= (async () => {
              pathingData = pathing();
              const isDestructable = (id: string) => (objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? ""))?.kind === "w3b";
              const placed = (dooFile?.list ?? []).filter((e) => isDestructable(e.id)).map((entry) => ({ entry, kind: "w3b" }));
              return Occupancy.mask(terrain, await pathingData, placed);
            })()),
            occupancy: async () => {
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
                mark: async (kind, id, x, y, angle) => { const fp = await occ.footprint(id, kind); if (fp) occ.mark(fp, x, y, angle); },
              });
              return wrap(await occupancy());
            },
          },
          pushEdit: (e) => pushEdit(e),
          cliffGroundTiles: () => (cliffData ? cliffList(terrain, cliffData.types).map((c) => c?.groundTile ?? "") : []),
          defaultCliffType: () => weDefaultCliffType(cliffList(terrain, cliffData?.types ?? new Map()), terrain.tileset, cliffData?.types),
          claimDefaultCliffType: () => claimDefaultCliffType(),
          gameCliffTypes: () => (cliffData ? [...cliffData.types.values()].map((c) => ({ id: c.cliffID, groundTile: c.groundTile })) : []),
          cliffTypeUse: () => (cliffData ? cliffEntryUse(terrain, cliffData.types) : null),
          addCliffType: (id) => addCliffType(id),
          removeCliffType: (index, replacement) => removeCliffType(index, replacement),
          setBrush: (r) => { renderer.setBrush(r); redraw(); },
          setGroundOverlay: (rgba, w, hgt) => { renderer.setGroundOverlay(rgba, w, hgt); redraw(); },
          // The Cameras tab's camera models show only while View > Camera Objects is on (the editor's camera mode does so).
          setShapes: (triangles) => { tabShapes = triangles; drawTabShapes(); },
          setRings: (rings) => { renderer.setRings("tab", rings ?? []); redraw(); },
          project: (p) => {
            const at = renderer.project(p), rect = canvas.getBoundingClientRect();
            return at && [rect.left + at[0], rect.top + at[1]];
          },
          setLabels: (list) => {
            labels = (list ?? []).map(({ x, y, text, rgb }) => ({ x, y, el: h("span.terrain-label", { style: rgb ? { color: `rgb(${rgb.join(",")})` } : {} }, text) }));
            labelLayer.replaceChildren(...[...labels, ...closedLabels, ...subterrainLabels].map((l) => l.el));
            redraw();
          },
          pathing: async (opts) => {
            const doodads = dooFile?.list ?? [];
            const { wpm } = await buildPathingMap(w3, terrain, doodads, (p) => readFile(w3, doc, p), w3.settings.get<number>("terrain.pathing.deepWater"), specialsOf(dooFile?.doc));
            if (opts?.filtered !== false) filterPathing(wpm);
            const v = new DataView(wpm.buffer, wpm.byteOffset);
            return { cells: wpm.slice(16), width: v.getUint32(8, true), height: v.getUint32(12, true) };
          },
          focus: () => keysToMap(),
          cycleRandomGroups,
          lookAt: (x, y) => { renderer.target = [x, y, heightAt(terrain, x, y)]; redraw(); },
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
            Object.assign(renderer, Object.fromEntries((["yaw", "pitch", "distance", "fov"] as const).filter((k) => v[k] !== undefined).map((k) => [k, v[k]])));
            redraw();
          },
          frameCost: () => {
            const c = renderer.frameCost, out = { ...c };
            c.frames = c.frameMs = c.poseMs = c.particleMs = c.waterMs = c.uploadMs = c.listMs = c.uploads = c.drawMs = 0;
            return out;
          },
          holdAnimation: (ms) => { renderer.heldAnimTime = ms; redraw(); },
          sunShadows: () => ({ ...renderer.sunShadowState }),
          waterDepth: () => ({ ...renderer.waterDepthState }),
          renderStats: () => renderer.renderStats(),
          drawnSpecials: () => drawnSpecials.map((d) => ({ ...d })),
          drawnStartBuildings: () => renderer.batches.filter((b) => previewBatches.includes(b)).flatMap((b) => b.instances.map((i) => ({ x: i.world[12], y: i.world[13] }))),
          drawnUnits: (group = "units") => renderer.batches.filter((b) => b.group === group).flatMap((b) => b.instances.flatMap((i) => {
            const p = i.pick?.placed;
            return p ? [{ id: p.id, x: p.position[0], y: p.position[1], z: i.world[14], team: i.team, model: i.pick!.model, radius: i.bounds?.[3], world: [...i.world] }] : [];
          })),
        };
        const viewKey = `${w3.workspace.project()?.root}|${doc.path}`;
        const carried = lastView?.key === viewKey ? lastView : null;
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
          void firstLoad.then(() => {
            if (disposed || selected || group.length) return;
            if (reselect(carried.selection)) redraw();
          }, () => {});
        }
        const tabsEl = h("div.terrain-tabs");
        /** The hint for the left button's drag in the Select tab's mode, naming the area key in effect. */
        const dragHintText = () => (areaMode ? "Drag: select an area" : `Drag: select box${withAreaKey(" · Hold {key} and drag: select an area")}`);
        const dragHint = h("span", {}, dragHintText());
        /** The camera's mouse buttons, named as they are bound now. */
        const cameraHint = h("span", {}, cameraHelp());
        const builtinBar = selectBar();
        const groupBar = h("div.model-toolbar.terrain-tools", {}, builtinBar);
        /** The active tab: null = the built-in tools. */
        let activeGroup: string | null = null;
        /** What the open tab asked to be drawn as solid marks, and whether the view lets it show. */
        let tabShapes: readonly number[] | null = null;
        let drawTabShapes = () => { renderer.setShapes("tab", tabShapes); redraw(); };
        /** The tab open before the last switch away from a tab: where Space goes back to from the Select tab. */
        let lastTab: string | null = null;
        /** A drag taken by the active group's pointerDown. */
        let groupDrag = false;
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
          viewSyncsAfterTab();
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
          renderer.setBrush(t ? { x: t.position[0], y: t.position[1], r: 64, rgb: [1, 0.85, 0.2] } : null);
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
            await objectsPlaced;
            const entries = [...(unitsFile?.list ?? []), ...(dooFile?.list ?? [])].filter((e) => "itemSets" in e && e.id !== "sloc");
            const [items] = await Promise.all([factsOf(entries), loadMapLists()]);
            return items.filter((it) => fieldsFor(it.entry, it.facts).includes("drops")).map((it) => ({ ...it, kind: it.facts.kind }));
          },
          tables: () => loadMapLists().then((l) => ({ list: l.tables, live: !!l.tablesLive })),
          save: async () => {
            if (disposed) return;
            // The tab shows Map Properties' item tables with their unsaved changes: one Ctrl+S saves those too. Decided
            // before the terrain's save (which reads the saved lists anew), Map Properties saved after it.
            const [svc, saved] = await Promise.all([mapInfoService ??= w3.services.get<MapInfoService>(MAP_INFO_SERVICE).catch(() => null), loadSavedLists().catch(() => null)]);
            if (disposed) return;
            const live = svc?.liveItemTables(listsRoot) ?? null;
            const tablesToo = !!live && w3.editors.isDirty(MAP_INFO_DOC) && itemTablesDiffer(live, saved?.tables ?? null);
            await w3.editors.save(doc.path);
            // Another project opened meanwhile: its Map Properties isn't this tab's.
            if (tablesToo && w3.workspace.project()?.root === listsRoot) await w3.editors.save(MAP_INFO_DOC);
          },
          setDrops: (changes) => changePropsEach(changes.map((c) => ({ entry: c.entry, facts: c.facts, change: { field: "drops", value: c.drops as Drops } })),
            { tables: knownLists?.tables?.map((t) => t.number), regions: knownLists?.regions.map((r) => r.index) }),
          show: async (entries) => {
            await w3.editors.open(doc.path, "w3.terrainViewer");
            if (disposed || !entries.length) return;
            const [cx, cy] = centreOf(entries.map((p) => p.position));
            // Close enough to see a camp, and all of what's shown when it's spread out.
            const span = Math.max(0, ...entries.map((p) => Math.hypot(p.position[0] - cx, p.position[1] - cy)));
            renderer.distance = Math.max(900, Math.min(renderer.distance, 1600, 900 + span * 2));
            renderer.target = [cx, cy, heightAt(terrain, cx, cy)];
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
        if (editable && projectObjects) {
          toolGroups.dropSources.set(doc.path, dropSource);
          toolGroups.dropSourcesChanged.fire();
        }
        const look = (x: number, y: number, ref?: PlacedRef) => {
          renderer.target = [x, y, heightAt(terrain, x, y)];
          // Normal selection (side panel, keys); no undo step, nothing dirty. Models may still be
          // loading: then it waits for the end of rebuildObjects.
          if (ref) { pendingSel = null; if (!trySelect(ref)) pendingSel = ref; }
          redraw();
        };
        function trySelect(ref: PlacedRef): boolean {
          const insts = allInstances().map((s) => s.inst).filter((i) => i.pick?.placed);
          const at = matchPlaced(insts.map((i) => i.pick!.placed as unknown as PlacedLike), ref);
          if (at < 0) return false;
          endFacing(false);
          group = [];
          selectObject(insts[at]);
          return true;
        }
        toolGroups.look.set(doc.path, look);
        const resetGround = () => {
          if (!editable) throw new Error("This terrain is read-only.");
          if (glDead) throw new Error(VIEW_LOST);
          const log = new CornerUndo();
          if (!resetVariations(terrain, log)) return false;
          commitTerrain(log.step(terrain));
          return true;
        };
        toolGroups.resetVariations.set(doc.path, resetGround);
        // Reset Height Field and Adjust Cliff Levels: the whole map's ground, one undo step each. What stands on the
        // ground follows it (commitTerrain), doodads with a height of their own stay, as in the World Editor.
        const wholeGround = (change: (log: CornerUndo) => number | string): number | string => {
          if (!editable) throw new Error("This terrain is read-only.");
          if (glDead) throw new Error(VIEW_LOST);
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
        toolGroups.wholeMapGround.set(doc.path, wholeGroundCmds);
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
            if (!editable) throw new Error("This terrain is read-only.");
            if (glDead) throw new Error(VIEW_LOST);
            if (kind === "tiles" || kind === "cliffs") {
              let from: number | number[], to: number, takeBack = () => {};
              if (kind === "tiles") {
                // The tiles by the list drawn (with the flag 0 the tileset's own: replaceTileNames), once the own lists are read.
                await ownReady;
                if (glDead) throw new Error(VIEW_LOST);
                const names = replaceTileNames(terrain, ownTiles?.get(terrain.tileset)).map((n) => n.id);
                if (!names.includes(req.from)) throw new Error(`${req.from} isn't one of this map's ground tiles: ${names.join(", ")}.`);
                // From here to the commit there is no wait: a run that replaces nothing takes the added tile back.
                const added = tryEnsureTile(req.to);
                if (added.slot === null) throw new Error(`This map has ${terrain.groundTiles.length} ground tiles, the most its file can hold: remove one first.`);
                to = added.slot;
                takeBack = added.takeBack;
                // Taken after adding: that may have settled the list (settleDrawnList), each slot drawn as before.
                from = replaceSlots(terrain, req.from, ownTiles?.get(terrain.tileset));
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
          ? { list: dooFile?.list ?? [], fits: (_p: Placed) => true }
          : { list: unitsFile?.list ?? [], fits: (p: Placed) => p.id !== "sloc" && (handle.objects.type(p.id)?.kind ?? "w3u") === "w3u" };
        toolGroups.replaceTypes.set(doc.path, replaceTypes);
        if (toolGroups.pendingLook) { const [px, py, pref] = toolGroups.pendingLook; toolGroups.pendingLook = null; requestAnimationFrame(() => look(px, py, pref)); }
        if (editable) queueMicrotask(syncGroups);

        // ---- View commands: View Selection, View Entire Map, Select In Tool Palette, grids and layers -----------
        /** The View items as chosen (the toolbar, the side panel's Doodads and Units, the commands and keys). Lighting,
         *  fog and weather are settings. Game view sets the choice aside without changing it: `shown` is what's drawn. */
        const viewState = initialViewState(w3.settings.get("terrain.grid.default", "large"));
        const viewSet = (): ViewSet => ({ ...viewState, lighting: lightOn(),
          fog: w3.settings.get<boolean>("terrain.fog", false) === true, weather: w3.settings.get<boolean>("terrain.weather", true) !== false });
        let shown = shownView(viewSet(), gameViewOn());
        /** Redraws the toolbar's boxes after a command changed what they show. */
        const viewSyncs: (() => void)[] = [];
        viewSyncsAfterTab = () => viewSyncs.forEach((f) => f());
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
        /** One step of the World Editor's zoom (a wheel notch, Ctrl+Up or Ctrl+Down): about its camera target, the point
         *  at wheelzoom.ts zoomPivotRow, wherever the pointer is. */
        /** The Cameras tab's Free view (freelook.ts), while it is on: the view as it was before, which comes back with it off. */
        let freeView: { before: { target: [number, number, number]; yaw: number; pitch: number; distance: number; fov: number } } | null = null;
        const groundUnder = (x: number, y: number) => heightAt(terrain, x, y);
        const zoomView = (out: boolean) => {
          if (freeView) { renderer.target = flyStep(renderer, !out, groundUnder); redraw(); return; }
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
          const p = playableEdge && playableEdge.right > playableEdge.left && playableEdge.top > playableEdge.bottom ? playableEdge : null;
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
            renderer.target = [x, y, heightAt(terrain, x, y)];
            redraw();
            return null;
          }
          if (terrainArea) {
            const a = terrainArea, [lo, hi] = cornerHeights(a.x0, a.y0, a.x1, a.y1);
            frameBox({ minX: terrain.offsetX + a.x0 * 128, maxX: terrain.offsetX + a.x1 * 128, minY: terrain.offsetY + a.y0 * 128, maxY: terrain.offsetY + a.y1 * 128, minZ: lo, maxZ: hi }, { margin: 1.15, minDistance: 500 });
            return null;
          }
          return "Nothing is selected: click an object, or select an area, first.";
        };
        /** The object's kind by the file it's placed in: units and items, or doodads and destructables. Models don't come into it. */
        const kindOfPlaced = (p: Placed) => {
          const skin = (id: string) => objCtx?.skins.get(id) ?? objCtx?.skins.get(objCtx.bases.get(id) ?? "");
          if (unitsFile?.list.includes(p)) return unitsEntryKind(p, skin(p.id)?.kind);
          if (dooFile?.list.includes(p)) return skin(p.id)?.kind === "w3b" ? "w3b" : "w3d";
          return undefined;
        };
        /** The selected object's type becomes what the Objects tab places, and that tab opens. */
        const selectInPalette = async (): Promise<string | null> => {
          const first = selectedEntries()[0];
          if (!first) return "Nothing is selected: click an object first.";
          if (!editable) return "This terrain is read-only: it has no tool palette.";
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
            if (!anyGroundLayer(on)) { renderer.setViewLayer(null); redraw(); return []; }
            const W = (terrain.width - 1) * 4, H = (terrain.height - 1) * 4;
            // Heights are quick; the pathing of a big map and the files take a while, and are added when they arrive.
            // Bottom to top: regions, ground pathing, heights, naval pathing.
            const parts: (Uint8Array | null)[] = [null, null, on.heights ? heightColors(terrain).rgba : null, null];
            // The editor blends the layers in linear light in HD and in plain sRGB in SD (viewcmds.ts SD_LAYER_ALPHA). HD:
            // Regions, Pathing - Ground and the naval view over the picture, water too, the naval view over the regions
            // (we-drive 2026-11-19, branch we-compare-18, ws-L.w3x: its brown over the border's water and over a yellow
            // region there, water on and off; viewcmds.test.ts). SD: Pathing - Ground and the naval view under the water
            // (the pathing's part over the border over it), the regions over everything. With the heights on, the SD
            // order (not measured together).
            const linear = renderer.tone === 2 && !on.heights;
            const show = () => {
              if (!latest()) return;
              const edge = { tiles: renderer.edgeTiles(), tilesX: terrain.width - 1 };
              if (linear) {
                const rgba = composeLayers([parts[0], parts[1], parts[3]], true);
                if (rgba) renderer.setViewLayer(rgba, W, H, null, true); else renderer.setViewLayer(null);
              } else {
                const path = parts[1] ? splitEdge(parts[1], edge) : null;
                const rgba = composeLayers([path?.inside ?? null, parts[2], parts[3]]);
                const over = composeLayers([path?.over ?? null, parts[0]]);
                if (rgba || over) renderer.setViewLayer(rgba ?? new Uint8Array(W * H * 4), W, H, over); else renderer.setViewLayer(null);
              }
              redraw();
            };
            show();
            const late: Promise<void>[] = [];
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
              late.push(camerasNow().then((cams) => {
                if (!latest()) return;
                renderer.setShapes("cameras", cameraMarkers(cams, (x, y) => heightAt(terrain, x, y)));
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
        /** The ground layers drawn (groundLayersDrawn): those shown, except the one the active tab draws itself. */
        const groundLayersOn = () => groundLayersDrawn(shown, activeGroup);
        layersAfterBorder = () => { if (anyGroundLayer(shown)) void refreshLayers(); };
        layersAfterTab = () => { if (shown.pathing || shown.regions || shown.cameras) void refreshLayers(); };
        const refreshLayersSoon = () => {
          if (shown.lightRanges) showLightRanges();
          showDropRings();
          showAcquireRings();
          showCameraBounds(true);
          showSubterrains(true);
          minimapPanelSoon();
          if (!anyGroundLayer(shown)) return;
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
        lightsPulseTick = () => { if (lightsPulse && shown.lightRanges && !document.hidden && canvas.clientWidth > 0 && w3.settings.get<boolean>("terrain.animate", true) !== false) showLightRanges(); };
        /** Info Display: a ring round every placed unit that drops items, while units and Info Display are shown. Made
         *  again when the units or their places change (dropsKey). */
        let dropsKey = "";
        const stopCampSetting = w3.settings.onDidChange((key) => { if (key === "terrain.infoDisplay.campTint" && !disposed) showDropRings(); });
        const showDropRings = () => {
          const rings = shown.info && shown.units ? dropRings(unitsFile?.list ?? []) : [];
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
          const creeps = (unitsFile?.list ?? []).filter((p) => (p as { player?: number }).player === NEUTRAL_HOSTILE && p.id !== "sloc");
          void factsOf(creeps).then((items) => {
            if (run !== acquireRun || disposed) return;
            const ranges = new Map(items.map((it) => [it.entry.id, it.facts.attacks ? it.facts.acquireRange : 0]));
            set(acquireRings(creeps as Parameters<typeof acquireRings>[0], (u) => ranges.get(u.id) ?? 0, CAMP_RANGE));
          }, (e) => { if (run === acquireRun && !disposed) w3.window.showError(`The acquire ranges couldn't be read: ${(e as Error)?.message ?? e}`); });
        };
        acquireRangesAgain = showAcquireRings;
        /** Camera Bounds (B): a line round the map's camera bounds, following the ground. Made again when the bounds
         *  were read again (a save of war3map.w3i, a map size change) or the choice changed (boundsKey), and after
         *  edits (`again`: the ground under it may have moved). */
        let boundsKey = "";
        showCameraBounds = (again = false) => {
          const corners = shown.cameraBounds ? cameraCorners : null;
          const key = corners ? corners.join(";") : "";
          if (key === boundsKey && !(again && corners)) return;
          boundsKey = key;
          renderer.setRings("cameraBounds", corners ? [{ x: 0, y: 0, r: 0, rgb: CAMERA_BOUNDS_RGB, outline: lineAlong(corners), crisp: true }] : []);
          redraw();
        };
        /** The subterrain overlay (Toggle Subterrain Overlay): a split terrain's rectangles, following the ground, and
         *  their names; closed ones too (a partial load names them "(closed)" anyway, so they keep that label). Made
         *  again when the choice changed, and after edits (`again`: the ground under the lines may have moved). */
        let subterrainsOn = false;
        showSubterrains = (again = false) => {
          const subs = shown.subterrains ? openState?.subterrains ?? [] : [];
          if (subterrainsOn === subs.length > 0 && !(again && subs.length)) return;
          subterrainsOn = subs.length > 0;
          renderer.setRings("subterrains", subs.map((s) => ({ x: 0, y: 0, r: 0, rgb: SUBTERRAIN_RGB, outline: lineAlong(subterrainOutline(s, terrain.offsetX, terrain.offsetY)), crisp: true })));
          subterrainLabels = subs.filter((s) => !(openState?.partial && !s.open)).map((s) => ({
            x: terrain.offsetX + 128 * (s.x + s.w / 2), y: terrain.offsetY + 128 * (s.y + s.h / 2),
            el: h("span.terrain-label.subterrain-name", { title: `Subterrain ${s.name}: corners ${s.x}–${s.x + s.w - 1}, ${s.y}–${s.y + s.h - 1}${s.halo ? " (read-only strip)" : ""}` }, s.name),
          }));
          labelLayer.replaceChildren(...[...labels, ...closedLabels, ...subterrainLabels].map((l) => l.el));
          redraw();
        };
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
        viewChanged = applyView;
        drawTabShapes = () => { renderer.setShapes("tab", activeGroup === TAB_DRAWN.cameras && !shown.cameras ? null : tabShapes); redraw(); };
        const refusedInGameView = () => (gameViewOn() ? GAME_VIEW_NOTE : null);
        /** The Regions tab draws the regions itself while it's open, the Pathing tab the ground pathing and the Cameras
         *  tab the cameras (TAB_DRAWN): that layer is on then, and stays so. */
        const TAB_LAYERS: Partial<Record<ToggleLayer | "water", { tab: string; note: string }>> = {
          regions: { tab: TAB_DRAWN.regions!, note: "The Regions tab shows the regions while it's open." },
          pathing: { tab: TAB_DRAWN.pathing!, note: "The Pathing tab shows the ground pathing while it's open." },
        };
        const shownByTab = (layer: ToggleLayer | "water") => TAB_LAYERS[layer]?.tab === activeGroup;
        /** The layers the open tab shows, as the view's state reports them. */
        const byTabNow = () => Object.fromEntries((["regions", "pathing"] as const).filter(shownByTab).map((l) => [l, true]));
        const setGrid = (g: GridSize) => { viewState.grid = g; applyView(); };
        const toggleLayer = (layer: ToggleLayer | "water"): boolean | string => {
          if (layer === "subterrains" && !openState) return "The terrain is still in the old single-file layout: Split Terrain in Edit Terrain Layout… makes subterrains.";
          const no = refusedInGameView() ?? (shownByTab(layer) ? TAB_LAYERS[layer]!.note : null);
          if (no) return no;
          viewState[layer] = !viewState[layer];
          // Pathing - Ground and Naval are one switch in the editor: one on turns the other off.
          if (viewState[layer]) Object.assign(viewState, pathingSwitch(layer));
          applyView();
          return viewState[layer];
        };
        const toggleGameView = async () => {
          const on = !gameViewOn();
          await w3.settings.set("terrain.gameView", on);
          // The settings' listener draws it; once more in case the value was already there (another editor set it).
          // Closed meanwhile, there's nothing to draw.
          if (!disposed) applyView();
          return on;
        };
        const viewCommands: ViewCommands = {
          ready: () => ready(),
          viewSelection, viewEntireMap, selectInPalette, viewInObjectManager, toggleLayer, cycleRandomGroups, toggleGameView,
          keyCommand: (id) => !glDead && KEY_COMMANDS.has(id) && (earlyKeys([id], false) || tabKeys([id]) || lateKeys([id], false)),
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
            if (!editable) return "This terrain editor is read-only.";
            if (refuseLost()) return "The terrain view was lost.";
            const files = [dooFile, unitsFile].filter((f): f is PlacedFile => !!f);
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
          cycleTerrain: () => refusedInGameView() ?? (setTerrain(nextTerrainLook(viewState.terrain)), viewState.terrain),
          toggleGrid: (size) => refusedInGameView() ?? (setGrid(toggleGrid(viewState.grid, size)), viewState.grid),
          cycleGrid: () => refusedInGameView() ?? (setGrid(nextGrid(viewState.grid)), viewState.grid),
          state: () => ({ ...viewState, ...byTabNow(), gameView: gameViewOn(), light: { terrain: renderer.terrainLight, unit: renderer.unitLight }, shown: { ...shown, ...byTabNow() }, camera: { target: [...renderer.target] as [number, number, number], distance: renderer.distance, yaw: renderer.yaw, pitch: renderer.pitch, fov: renderer.fov, aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight), farZ: renderer.farZ, roll: renderer.roll, nearZ: renderer.nearZ }, sunShadows: { ...renderer.sunShadowState }, shadowImages: viewShadows.stampCount, shadowsDrawn: renderer.showShadows, minimap: minimapPanel.state(), unitModels: renderer.batches.filter((b) => b.group === "units").flatMap((b) => b.instances.map((i) => ({ model: i.pick?.model ?? b.gpu.model.name, picked: !!i.pick, x: i.world[12], y: i.world[13], z: i.world[14] }))), shapes: renderer.shapeCounts(), rings: renderer.ringCounts(), selection: selectedEntries().map((p) => ({ id: p.id, position: [...p.position] })),
            foliageDrawn: foliageState(), popcornDrawn: { ...renderer.popcornDrawn } }),
        };
        const setTerrain = (t: TerrainLook) => { viewState.terrain = t; applyView(); };
        toolGroups.viewCommands.set(doc.path, viewCommands);
        /** "Label (key)" for a toolbar box's tooltip: the key the command has now. */
        const withKey = (title: string, command: string) => { const k = w3.keybindings.labelFor(command); return k ? `${title} (${k})` : title; };
        /** A tooltip naming the command's key, which follows when the key is changed (stopKeyTitles, below). */
        const keyTitle = (title: string, command: string) => ({ title: withKey(title, command), "data-key-title": title, "data-key-command": command });
        /** A toolbar box for a View item: game view greys it out (the World Editor's View menu does so too). */
        const layerToggle = (label: string, title: string, layer: ToggleLayer | "water", command?: string) => {
          const box = h("input", { type: "checkbox", checked: viewState[layer as ToggleLayer], onchange: () => { if (viewState[layer as ToggleLayer] !== box.checked) toggleLayer(layer); keysToMap(); } });
          // The Regions, Pathing and Cameras tabs' own pictures are those layers: on, and not to be turned off, while the tab is open.
          const byTab = () => shownByTab(layer);
          // Greyed in game view, a box shows what the view draws then (the choice itself is kept for afterwards).
          viewSyncs.push(() => { box.checked = gameViewOn() ? shown[layer as ToggleLayer] : viewState[layer as ToggleLayer] || byTab(); box.disabled = gameViewOn() || byTab(); });
          const el = h("label.model-toggle", command ? keyTitle(title, command) : { title }, box, ` ${label}`);
          greyTip(el, () => (gameViewOn() ? FORCED_NOTE : byTab() ? TAB_LAYERS[layer]!.note : null));
          return el;
        };
        /** A box for one of the Advanced switches; the command and the box are the same setting. Game view greys it
         *  out when `forced` (View > Shadows in the World Editor). */
        const switchBox = (label: string, title: string, key: string, standard: boolean, forced = false) => {
          const box = h("input", { type: "checkbox", checked: switchedOn(w3, key, standard), onchange: () => { void setSwitch(w3, key, box.checked); keysToMap(); } });
          // A forced switch shows what game view draws: on (Shadows, the only one).
          viewSyncs.push(() => { box.checked = (forced && gameViewOn()) || switchedOn(w3, key, standard); if (forced) box.disabled = gameViewOn(); });
          const el = h("label.model-toggle", { title }, box, ` ${label}`);
          if (forced) greyTip(el, () => (gameViewOn() ? FORCED_NOTE : null));
          return el;
        };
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

        /** A box for a setting of the view's; game view greys it out when `forced`. */
        const toggle = (label: string, get: () => boolean, set: (v: boolean) => void, forced: false | (() => boolean) = false, title?: string | ReturnType<typeof keyTitle>) => {
          const box = h("input", { type: "checkbox", checked: get(), onchange: () => { set(box.checked); redraw(); keysToMap(); } });
          // `forced`: what game view draws for it, which the greyed box shows instead of its own choice.
          viewSyncs.push(() => { box.checked = forced && gameViewOn() ? forced() : get(); if (forced) box.disabled = gameViewOn(); });
          const el = h("label.model-toggle", title === undefined ? {} : typeof title === "string" ? { title } : title, box, ` ${label}`);
          if (forced) greyTip(el, () => (gameViewOn() ? FORCED_NOTE : null));
          return el;
        };

        // ---- Minimap panel (minimappanel.ts) ----------------------------------------------------------------
        /** The camera margins the picture leaves out (war3map.w3i), as the picture was last made with. */
        let minimapMargins: [number, number, number, number] = [0, 0, 0, 0];
        const minimapPanel = new MinimapPanel(176, (px, py) => {
          const [wx, wy] = minimapFrame(terrain, minimapMargins, MINIMAP_SIZE).toWorld(px, py);
          const x = Math.max(terrain.offsetX, Math.min(terrain.offsetX + (terrain.width - 1) * 128, wx));
          const y = Math.max(terrain.offsetY, Math.min(terrain.offsetY + (terrain.height - 1) * 128, wy));
          renderer.target = [x, y, heightAt(terrain, x, y)];
          redraw();
        });
        /** The panel's three toggles (settings terrain.minimap.*): neutral buildings and creep camp icons default on. */
        const minimapShows = () => ({
          neutralBuildings: w3.settings.get<boolean>("terrain.minimap.showNeutralBuildings", true) !== false,
          creepCamps: w3.settings.get<boolean>("terrain.minimap.showCreepCamps", false) === true,
          game: w3.settings.get<boolean>("terrain.minimap.gameMinimap", false) === true,
        });
        let minimapSeq = 0, minimapTimer: ReturnType<typeof setTimeout> | undefined;
        /** The panel's picture, made again from the editor's state (unsaved edits included) as Export Minimap draws it. */
        const refreshMinimapPanel = async () => {
          if (!minimapPanel.shown) return;
          const seq = ++minimapSeq;
          const shows = minimapShows();
          let src = await exportSource();
          // View Game Minimap: the stored picture and icons, as the game draws them (the editor's when there is none).
          if (shows.game) src = gameMinimapSource(src, await partialPicture(w3, terrain, src.base.margins, () => false));
          const rgba = await exportPicture(src, { ...panelExport(shows), size: MINIMAP_SIZE });
          // A later refresh, or the panel turned off, wins.
          if (seq !== minimapSeq || !minimapPanel.shown) return;
          minimapMargins = src.base.margins;
          minimapPanel.setPicture(rgba, MINIMAP_SIZE);
          showMinimapOutline();
        };
        /** The panel's refresh that is due (a timer waiting) or running; settleView waits for it, so the view isn't at rest with a black panel. */
        let minimapDue = false, minimapRunning: Promise<void> = Promise.resolve();
        const runMinimapRefresh = () => {
          minimapDue = false;
          clearTimeout(minimapTimer);
          const run = refreshMinimapPanel().catch((e) => void w3.window.showError(`The minimap panel couldn't be drawn: ${(e as Error).message ?? e}`));
          minimapRunning = run;
          return run;
        };
        const refreshMinimapPanelSoon = (ms = 1200) => {
          if (!minimapPanel.shown) return;
          clearTimeout(minimapTimer);
          minimapDue = true;
          minimapTimer = setTimeout(() => void runMinimapRefresh(), ms);
        };
        const settleMinimapPanel = async () => {
          if (minimapDue && minimapPanel.shown && !disposed) await runMinimapRefresh();
          await minimapRunning;
        };
        minimapPanelSoon = refreshMinimapPanelSoon;
        /** The view's outline on the panel, after the camera moved (each frame drawn). */
        const showMinimapOutline = () => {
          if (!minimapPanel.shown || !canvas.clientWidth) return;
          const frame = minimapFrame(terrain, minimapMargins, MINIMAP_SIZE);
          const ground = viewOutline((x, y) => renderer.ray(x, y), canvas.clientWidth, canvas.clientHeight, renderer.target[2], renderer.distance * 20);
          minimapPanel.setOutline(ground.map(([x, y]) => frame.toPixel(x, y)));
        };
        minimapOutline = showMinimapOutline;
        const minimapShown = () => w3.settings.get<boolean>("terrain.minimap.panel", true) === true;
        const applyMinimapSetting = () => {
          const on = minimapShown();
          if (on === minimapPanel.shown) return;
          minimapPanel.shown = on;
          viewSyncs.forEach((f) => f());
          if (on) refreshMinimapPanelSoon(0);
        };
        minimapSetting = applyMinimapSetting;
        applyMinimapSetting();
        /** The toolbar's toggles in labelled groups (the World Editor's Layer menu is not copied as a menu). A group is
         *  folded to its name until that is clicked; the open ones are kept per user and follow the folded ones. */
        const toggleGroup = (name: string, hint: string, ...items: (HTMLElement | null)[]) => {
          const header = h("button.model-toggle-group-title", { type: "button", onclick: () => {
            const open = openGroups.read();
            openGroups.write(open.includes(name) ? open.filter((n) => n !== name) : [...open, name]);
            show();
            keysToMap();
          } }, name);
          const group = h("div.model-toggle-group", { role: "group", "aria-label": name, "data-group": name, title: hint }, header, ...items.filter((x) => x));
          const show = () => {
            const open = openGroups.read().includes(name);
            group.classList.toggle("closed", !open);
            header.setAttribute("aria-expanded", String(open));
          };
          show();
          return group;
        };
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
                toggle("Fog", () => w3.settings.get<boolean>("terrain.fog", false) === true, (v) => { void w3.settings.set("terrain.fog", v); }, () => shown.fog, keyTitle("Fog Effects: the map's fog", "w3.terrain.toggleFogEffects")),
                toggle("Weather", () => w3.settings.get<boolean>("terrain.weather", true) !== false, (v) => { void w3.settings.set("terrain.weather", v); }, () => shown.weather, keyTitle("The map's weather", "w3.terrain.toggleWeather")),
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
            h("div.model-stage", {}, canvas, labelLayer, gameBadge, partialBadge, minimapPanel.el, glLost)),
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
        const initial = { yaw: renderer.yaw, pitch: renderer.pitch, distance: renderer.distance, fov: renderer.fov };
        const resetCamera = () => { Object.assign(renderer, initial, { target: [...renderer.center] }); redraw(); };
        /** Moves the target over the ground by screen pixels, in the camera's facing. The view stops at the map's
         *  edges as the World Editor's does (wheelzoom.ts heldPan), whatever Enforce Camera Bounds says: keys, the
         *  mouse and the screen's edge all pan through here. */
        const panBy = (dx: number, dy: number, sx: number, sy: number) => {
          const cy = Math.cos(renderer.yaw), sn = Math.sin(renderer.yaw);
          // The ground follows the pointer: right = (-sin, cos), forward = (-cos, -sin).
          renderer.target[0] += (sn * dx * sx - cy * dy * sy);
          renderer.target[1] += (-cy * dx * sx - sn * dy * sy);
          // Free view looks anywhere, also at the sky: nothing to hold to the map.
          if (!freeView) {
            const pivot = wheelPivot(renderer.ray(canvas.clientWidth / 2, zoomPivotRow(canvas.clientHeight)), renderer.target, renderer.distance * 20);
            renderer.target = heldPan(renderer.target, pivot, wholeMap(handle));
          }
          redraw();
        };
        const pan = (dx: number, dy: number) => {
          const s = (freeView ? panReach(renderer, groundUnder) : renderer.distance) / Math.max(1, canvas.clientHeight) * 0.9;
          panBy(dx, dy, s, s);
        };
        /** A zoom by `factor` of the distance (above 1 out), about the same point as the wheel's (zoomStep), within its limits. */
        const zoomBy = (factor: number) => {
          if (freeView || !(factor > 0)) return;
          const next = zoomByFactor({ width: canvas.clientWidth, height: canvas.clientHeight, target: renderer.target, distance: renderer.distance, ray: (x, y) => renderer.ray(x, y) }, factor, 200, maxDistance());
          renderer.target = next.target;
          renderer.distance = next.distance;
          redraw();
        };
        /** The camera being dragged with a mouse button (MOUSE_CONTROLS' translate, rotate, zoom or clip). */
        type CameraDrag = "translate" | "rotate" | "zoom" | "clip";
        const CAMERA_DRAGS: readonly string[] = ["translate", "rotate", "zoom", "clip"];
        let drag: { x: number; y: number; mode: CameraDrag } | null = null;
        /** Selected objects being dragged: offsets follow the pointer from `anchor`. */
        let objDrag: { entries: Placed[]; before: Pose[]; anchor: Vec3; moved: boolean; shift?: [number, number] } | null = null;
        const dragObjects = (p: Vec3) => {
          if (!objDrag) return;
          // The group keeps its shape and stops together at the map's edge (units and items with what they take up
          // inside the playable part); not at the camera bounds, as in the World Editor. A motion that would pass the
          // limit is refused: the group stays where the last one that fitted put it (we-compare edge-last-step).
          const [dx, dy] = refuseShift(objDrag.before.map((b) => [b.position[0], b.position[1]] as const),
            objDrag.entries.map(moveBounds), p[0] - objDrag.anchor[0], p[1] - objDrag.anchor[1], objDrag.shift ?? [0, 0],
            (i, x, y) => { const at = ruledPose(objDrag!.entries[i].id, x, y, objDrag!.before[i].angle); return [at.x, at.y]; });
          objDrag.shift = [dx, dy];
          objDrag.entries.forEach((entry, i) => {
            const [x, y] = objDrag!.before[i].position;
            // A doodad jumps from grid point to grid point while it's dragged, as in the World Editor.
            const at = ruledPose(entry.id, x + dx, y + dy, objDrag!.before[i].angle);
            const to = landed(objDrag!.before[i], at.x, at.y, entry.id);
            setPlacement(entry, to.position, at.angle, to.flags);
          });
          refreshGroupRings();
        };
        /** A selection box being dragged (canvas CSS pixels). */
        let box: { x0: number; y0: number; x1: number; y1: number; add: boolean; shown: boolean } | null = null;
        const boxEl = h("div.terrain-select-box", { hidden: true });
        el.append(boxEl);
        const showBox = () => {
          if (!box) { boxEl.hidden = true; return; }
          const rect = canvas.getBoundingClientRect();
          Object.assign(boxEl.style, {
            left: `${rect.left + Math.min(box.x0, box.x1)}px`, top: `${rect.top + Math.min(box.y0, box.y1)}px`,
            width: `${Math.abs(box.x1 - box.x0)}px`, height: `${Math.abs(box.y1 - box.y0)}px`,
          });
          boxEl.hidden = !box.shown;
        };
        canvas.tabIndex = 0;
        canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        /** Where the left button went down; a release close by is a click (select). */
        let press: { x: number; y: number } | null = null;
        canvas.addEventListener("mousedown", (e) => {
          keysToMap();
          if (toolGroups.picking && e.button === 0) {
            e.preventDefault();
            const g = groundAt(e);
            const target = pickTarget(g);
            showPickTarget(null);
            if (g) toolGroups.picking.finish({ x: g[0], y: g[1], ...(target ? { object: target } : {}) });
            return;
          }
          if (pasting && e.button === 0) {
            e.preventDefault();
            const g = groundAt(e);
            if (g) void placePaste(g);
            return;
          }
          const gi = activeInst();
          if (gi && e.button === 0 && gi.pointerDown?.({ ground: groundAt(e), event: e, down: false })) {
            e.preventDefault();
            groupDrag = true;
            return;
          }
          if (facing) {
            e.preventDefault();
            endFacing(e.button === 0);
            return;
          }
          const ctrl = e.ctrlKey || e.metaKey;
          if (e.button === 0 && !activeGroup && !e.altKey && !ctrl && !e.shiftKey && (areaKey || areaMode)) {
            const g = groundAt(e);
            if (g) {
              e.preventDefault();
              areaPress = { from: tileOf(terrain, g[0], g[1]), x: e.clientX, y: e.clientY, moved: false };
              return;
            }
          }
          if (e.button === 0) setArea(null);
          // What the button is bound to (the World Editor's mouse controls: the middle button pans, the right one turns,
          // Alt and the left button move the selection to the pointer, Ctrl and the left button turn it toward it).
          const ids = w3.keybindings.mouseCommandsFor(e);
          const control = mouseControlOf(ids, (c) => CAMERA_DRAGS.includes(c) || (editable && !activeGroup && selectedEntries().length > 0));
          if (control === "moveToPointer" || control === "rotateToPointer") {
            const g = groundAt(e);
            if (g) {
              e.preventDefault();
              if (control === "moveToPointer") startMoveTo(g);
              else {
                startFacing();
                // Nothing to turn when every selected object is a building (startFacing leaves them).
                if (facing) { faceHeld = true; faceToward(g); }
              }
              refreshGroupRings();
              return;
            }
          }
          if (e.button === 1) e.preventDefault();
          if (control === "translate" || control === "rotate" || control === "zoom" || control === "clip") {
            drag = { x: e.clientX, y: e.clientY, mode: control };
            press = null;
            return;
          }
          // Any other command bound to the button (the user's) runs once per press.
          const others = ids.filter((id) => !HELD_COMMANDS.has(id));
          if (others.length && lateKeys(others, false)) { e.preventDefault(); return; }
          if (e.button === 0) {
            const rect = canvas.getBoundingClientRect();
            const inst = editable && !e.ctrlKey && !e.shiftKey ? renderer.pickObject(renderer.ray(e.clientX - rect.left, e.clientY - rect.top), pickRadius, strays) : null;
            // Dragging a selected object moves the whole selection.
            const entries = selectedEntries();
            const anchor = inst?.pick && entries.includes(inst.pick.placed) ? groundAt(e) : null;
            if (anchor) {
              objDrag = { entries, before: entries.map(poseOf), anchor, moved: false };
              return;
            }
            // Otherwise a click selects, a drag draws a selection box (pan: middle button or arrow keys).
            const x = e.clientX - rect.left, y = e.clientY - rect.top;
            box = { x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, shown: false };
            press = { x: e.clientX, y: e.clientY };
            return;
          }
          press = null;
        });
        canvas.addEventListener("mousemove", (e) => {
          if (toolGroups.picking?.objects) { showPickTarget(pickTarget(groundAt(e))); return; }
          if (pasting) { const g = groundAt(e); if (g) showPaste(g); }
          if (areaPress) {
            if (Math.hypot(e.clientX - areaPress.x, e.clientY - areaPress.y) >= 4) areaPress.moved = true;
            const g = areaPress.moved ? groundAt(e) : null;
            if (g) setArea({ ...areaBetween(areaPress.from, tileOf(terrain, g[0], g[1])), objects: withObjects });
            return;
          }
          activeInst()?.pointerMove?.({ ground: groundAt(e), event: e, down: groupDrag });
          if (groupDrag) return;
          if (facing) { const g = groundAt(e); if (g) faceToward(g); return; }
          if (objDrag) {
            const p = groundAt(e);
            if (p) {
              objDrag.moved = true;
              dragObjects(p);
            }
            return;
          }
          if (drag) return;
        });
        canvas.addEventListener("mouseleave", () => { if (!groupDrag) activeInst()?.pointerLeave?.(); });
        canvas.addEventListener("mouseup", (e) => {
          if (e.button === 0 && press && !box?.shown) pickAt(e);
          press = null;
        });
        // Undo/redo anywhere in the editor (toolbars, panels), except while typing: Undo and Redo's keys (Ctrl+Z, Ctrl+Y,
        // Ctrl+Shift+Z by default), which the workbench leaves to the editor (undoKeys).
        addKeyContext(el, UNDO_CONTEXT);
        // Removed on dispose: the tab's element outlives this editor when a resize makes it again in place (inplace.ts).
        const undoKeys = (e: KeyboardEvent) => {
          if (glDead) return;
          const t = e.target as HTMLElement;
          if (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !["checkbox", "range", "button"].includes((t as HTMLInputElement).type))) return;
          const step = undoStepOf(w3.keybindings.commandsFor(e));
          if (step) { e.preventDefault(); if (step === "redo") redo(); else undo(); }
        };
        el.addEventListener("keydown", undoKeys);
        /** The key commands after a tab's own keys (`ids` as earlyKeys'): Escape's last steps, the tab keys (T, D, U, R, M,
         *  O, Space), Select the Last Selection, Ctrl+F1, the View keys and any other
         *  command bound here, facing the pointer, deleting, the selection's keys, and last the camera's (as the World
         *  Editor's: arrows scroll, Shift faster, Ctrl+Up and Down zoom, Ctrl+Left and Right turn; with a selection the
         *  number pad's 8 2 4 6 nudge it instead). True when one did something. */
        const lateKeys = (ids: readonly string[], repeat: boolean) => {
          // Escape with nothing else to end: facing the pointer, else the selection, else from a tab to the Select tab.
          if (ids.includes(CANCEL_COMMAND)) {
            const step = lateCancel({ facing: !!facing, selected: selectedEntries().length, tab: activeGroup });
            if (step === "facing") endFacing(false);
            else if (step === "selectTab") showTab(null);
            else clearSelection();
            return true;
          }
          // The World Editor's palette keys (T, D, U, R, M; O and Space as tabkeys.ts says): a tab to the front.
          if (hasTabKey(ids)) {
            const tab = tabTarget(ids, activeGroup, lastTab, (id) => groupInsts.has(id));
            if (!repeat && tab !== undefined) {
              if (facing) endFacing(false);
              // The World Editor's T, D, U, R and M clear the selection when they switch palette (tabkeys.ts).
              if (tabKeyClearsSelection(ids, activeGroup, tab)) clearSelection();
              showTab(tab);
            }
            return true;
          }
          if (ids.includes(RECALL_COMMAND) && !activeGroup) {
            if (repeat || facing) return true;
            if (selectedEntries().length) clearSelection(); else selectEntries(lastSelected);
            return true;
          }
          if (ids.includes(OBJECT_EDITOR_COMMAND)) {
            const pick = selectedEntries().map(findInstance)[0]?.pick;
            if (pick) openObject(pick.kind, pick.id);
            return true;
          }
          // The World Editor's View keys (V game view, Ctrl+T terrain, Ctrl+D doodads, …), and whatever else the user
          // bound under terrainFocus: run as commands, once per press. H and V mirror what's selected or being pasted
          // first (earlyKeys).
          const command = ids.find(runsAsCommand);
          if (command) {
            if (!repeat) void w3.commands.execute(command).catch((err) => w3.window.showError(String((err as Error)?.message ?? err)));
            return true;
          }
          if (ids.includes(FACE_COMMAND) && !activeGroup) { startFacing(); return true; }
          if (ids.includes(DELETE_COMMAND) && editable && selectedEntries().length) { deleteSelected(); return true; }
          // Turning by key works with a tab open too ([ and ] did before they were bindings); the rest wants none.
          const edit = editable && selectedEntries().length ? selectionEditOf(ids) : null;
          if (edit && (!activeGroup || "rotate" in edit)) { byKey(repeat, () => keyEdit(edit)); return true; }
          const move = cameraMoveOf(ids);
          if (!move) return false;
          if ("pan" in move) pan(-move.pan[0] * canvas.clientHeight, move.pan[1] * canvas.clientHeight);
          else if ("zoom" in move) zoomView(move.zoom > 1);
          else if ("clip" in move) { viewClipping.stepFar(move.clip.farther); clipChanged(); }
          else if (freeView) { Object.assign(renderer, lookAround(renderer, move.turn, 0)); redraw(); }
          else { renderer.yaw += move.turn; renderer.roll = 0; renderer.nearZ = null; redraw(); }
          return true;
        };
        // The keys, as the World Editor's by default.
        canvas.addEventListener("keydown", (e) => {
          // No edits by key on a view that isn't drawn (the message over it takes the mouse). Ctrl+S still saves: it's a command.
          if (glDead) return;
          // What the key is bound to here (the World Editor's keys by default; the user's keybindings.json), the binding
          // that wins first. The view keeps its own order: picking, the paste and the selection first, then the open
          // tab's, then the rest.
          const ids = w3.keybindings.commandsFor(e);
          // The area key counts while held (up again: areaKeyUp), whatever else it does.
          if (ids.includes(AREA_COMMAND)) { areaKey = true; areaKeyCode = keyCodeOf(e); }
          if (earlyKeys(ids, e.repeat)) { e.preventDefault(); return; }
          if (tabKeys(ids)) { e.preventDefault(); return; }
          if (activeInst()?.keyDown?.(e)) { e.preventDefault(); return; }
          if (lateKeys(ids, e.repeat)) e.preventDefault();
        });
        const onMove = (e: MouseEvent) => {
          if (box) {
            const rect = canvas.getBoundingClientRect();
            box.x1 = e.clientX - rect.left;
            box.y1 = e.clientY - rect.top;
            if (Math.hypot(box.x1 - box.x0, box.y1 - box.y0) >= 4) box.shown = true;
            showBox();
            return;
          }
          if (!drag) return;
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          drag.x = e.clientX; drag.y = e.clientY;
          if (drag.mode === "translate") {
            if (freeView) pan(dx, dy);
            else { const s = dragPanScale(renderer.distance); panBy(dx, dy, s.across, s.along); }
          } else if (drag.mode === "zoom") {
            zoomBy(dragZoomFactor(dy));
          } else if (drag.mode === "clip") {
            viewClipping.moveFar(dragClipDelta(dy, renderer.distance));
            clipChanged();
          } else if (freeView) {
            Object.assign(renderer, lookAround(renderer, -dx * 0.005, dy * 0.005));
          } else {
            const t = dragTurn(dx, dy);
            renderer.yaw -= t.yaw;
            renderer.roll = 0;
            renderer.nearZ = null;
            renderer.pitch = Math.max(0.15, Math.min(MAX_PITCH, renderer.pitch + t.pitch));
          }
          redraw();
        };
        const onUp = (e: MouseEvent) => {
          if (faceHeld) { faceHeld = false; endFacing(true); return; }
          if (areaPress) {
            const { moved } = areaPress;
            areaPress = null;
            if (!moved) setArea(null);
            else if (terrainArea) { clearSelection(); void showAreaPanel(); }
            return;
          }
          if (groupDrag) {
            groupDrag = false;
            activeInst()?.pointerUp?.({ ground: groundAt(e), event: e, down: false });
            return;
          }
          drag = null;
          if (objDrag?.moved) moveEdits(objDrag.entries, objDrag.before);
          objDrag = null;
          if (box?.shown) {
            const found = objectsInBox(box.x0, box.y0, box.x1, box.y1);
            const base = box.add ? selectedEntries() : [];
            selectEntries([...base, ...found.filter((p) => !base.includes(p))]);
          }
          box = null;
          showBox();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        // Wherever the key comes up, and if it never does here: Alt+Tab takes it along.
        const areaKeyUp = (e: KeyboardEvent) => { if (areaKey && keyCodeOf(e) === areaKeyCode) areaKey = false; };
        const areaKeyLost = () => { areaKey = false; };
        window.addEventListener("keyup", areaKeyUp);
        window.addEventListener("blur", areaKeyLost);
        canvas.addEventListener("wheel", (e) => {
          e.preventDefault();
          // The wheel's bindings: Camera - Zoom In and Out by default (a wheel step zooms by its own amount), or what else
          // the user bound to it.
          const ids = w3.keybindings.mouseCommandsFor(e);
          const move = cameraMoveOf(ids);
          if (move && "zoom" in move) {
            // About the World Editor's camera target, wherever the pointer is (zoomView).
            zoomView(move.zoom > 1);
            return;
          }
          // Ctrl and the wheel: the World Editor's Adjust Clipping, the far clipping a step nearer or farther.
          if (move && "clip" in move) {
            viewClipping.stepFar(move.clip.farther);
            clipChanged();
            return;
          }
          const others = ids.filter((id) => !HELD_COMMANDS.has(id));
          if (others.length) lateKeys(others, false);
        }, { passive: false });
        // Screen-edge scrolling, as the World Editor's (viewmodes.ts edgeScroll): the pointer resting at a side of the
        // view scrolls it, while the view has the keyboard, the window has the focus and no button is held (a drag pans
        // or draws a box itself). Only a pointer that moved over the canvas counts: one that left it, or never came,
        // scrolls nothing.
        /** The pointer over the canvas (CSS pixels), or null when it's off it or a button is down. */
        let edgeAt: { x: number; y: number } | null = null;
        let edgeRaf = 0, edgeLast = 0;
        const edgeStep = (now: number) => {
          edgeRaf = 0;
          const free = edgeAt && !drag && !box && !objDrag && !areaPress && !groupDrag && !glDead && !disposed
            && document.activeElement === canvas && document.hasFocus();
          const dir = free ? edgeScroll(edgeAt!.x, edgeAt!.y, canvas.clientWidth, canvas.clientHeight) : null;
          if (!dir) { edgeLast = 0; return; }
          // A long gap between frames (the window was hidden) doesn't jump.
          const dt = edgeLast ? Math.min(0.1, (now - edgeLast) / 1000) : 0;
          edgeLast = now;
          if (dt) { const s = EDGE_SCROLL.speed * dt * canvas.clientHeight; pan(-dir[0] * s, dir[1] * s); redraw(); }
          edgeRaf = requestAnimationFrame(edgeStep);
        };
        canvas.addEventListener("mousemove", (e) => {
          if (e.buttons) { edgeAt = null; return; }
          const rect = canvas.getBoundingClientRect();
          edgeAt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
          if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeStep);
        });
        canvas.addEventListener("mouseleave", () => { edgeAt = null; });

        /** Names over the map: HTML over the canvas, placed again whenever the view is drawn. */
        const placeLabels = () => {
          for (const { el, x, y } of [...labels, ...closedLabels, ...subterrainLabels]) {
            const at = renderer.project([x, y, renderer.groundHeight(x, y)]);
            el.hidden = !at;
            if (at) el.style.transform = `translate(-50%, -50%) translate(${Math.round(at[0])}px, ${Math.round(at[1])}px)`;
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
          if (canvas.clientWidth > 0 && due && !glDead) {
            refreshStartPreviews();
            renderer.render();
            placeLabels();
            minimapOutline();
            dirty = loadDirty = false;
            lastSize = size;
            lastFrame = now;
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);

        /** The live state the derived files read besides terrain and doodads, as a save took it. `units` null: no units file. */
        type DerivedTaken = {
          units: Placed[] | null;
          specials: ReturnType<typeof specialsOf>;
          staleSet: boolean;
          ctx: { skins: Awaited<ReturnType<typeof loadSkins>>; bases: Map<string, string> } | null;
          filterPathing: (wpm: Uint8Array) => void;
        };
        /** Files derived from the terrain and doodads: pathing, shadows, minimap. `baseTerrain` and
         *  `baseDoodads` are the state the shadows were last updated for. What `taken` leaves out is read live (a
         *  rebuild); a save passes what it took when it started, so an edit or reload made while it waits behind a
         *  running rebuild doesn't reach the files it derives (it reaches the next save's). */
        const updateDerived = async (doodads: Placed[], baseTerrain: Terrain, baseDoodads: Placed[], now: Terrain = terrain, staleAt: number = minimapStale.take(), unsaved = false, taken: Partial<DerivedTaken> = {}) => {
          const units = taken.units !== undefined ? taken.units : unitsFile ? unitsFile.list : null;
          const ctx = taken.ctx !== undefined ? taken.ctx : objCtx;
          await writeDerived(w3, {
            unsaved, partial,
            now, doodads, specials: taken.specials ?? specialsOf(dooFile?.doc), baseTerrain, baseDoodads,
            units,
            skins: ctx?.skins ?? new Map(), baseOf: (id) => ctx?.bases.get(id),
            read: (p) => readFile(w3, doc, p),
            filterPathing: taken.filterPathing ?? filterPathing,
            minimapStale: taken.staleSet ?? minimapStale.isSet(),
            // Clean only for what the snapshot had: an edit made since keeps it set, and the next save redraws.
            minimapWritten: () => minimapStale.clear(staleAt),
          });
        };

        const ready = () => Promise.all([objectsPlaced.catch(() => {}), objectReload.settled()]).then(() => {});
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
          const drawing = () => !disposed && !glDead && !document.hidden && canvas.clientWidth > 0;
          // Five seconds of frames at most: a redraw asked for every frame (edge scrolling) never ends by itself.
          for (let i = 0; i < 300 && dirty && drawing(); i++) await frame();
          // The drawn frame on screen: one frame later it has been shown.
          if (drawing()) await frame();
        };
        toolGroups.settleView.set(doc.path, settleView);
        /** What Export Minimap and the minimap panel draw, as the editor has it now (unsaved edits included). */
        const exportSource = async (): Promise<ExportSource> => {
          await ready();
          const rf = (p: string) => readFile(w3, doc, p);
          // Copies: the picture is of the moment it was asked for, whatever is edited while it is drawn.
          const doodads = [...(dooFile?.list ?? [])], units = [...(unitsFile?.list ?? [])];
          const base = await minimapBase(w3, terrain, doodads, rf);
          // A partial load: outside the open subterrains the stored minimap and its icons (the editor has the
          // closed ones default-filled); the open part from the editor's state, so its edits show.
          const mask = partial;
          const open = (x: number, y: number) => editableAt(mask, terrain.offsetX, terrain.offsetY, x, y);
          return {
            base,
            ...(mask ? { partial: await partialPicture(w3, terrain, base.margins, open) } : {}),
            terrain, units,
            pathing: () => handle.pathing({ filtered: true }),
            // The Region Editor's, unsaved edits included, as the Regions layer draws them.
            regions: async () => [...await regionsNow()],
            iconKind: () => iconKinds(w3),
            // The creeps (Neutral Hostile units) as they stand now: a hero by its own level, the rest by their type's.
            camps: async () => {
              const creeps = units.filter((u) => (u as Placed & { player?: number }).player === NEUTRAL_HOSTILE);
              const [items, misc] = await Promise.all([factsOf(creeps), w3.game.readText("UI\\MiscData.txt").catch(() => "")]);
              return campMarks(items.filter((it) => it.facts.kind === "w3u").map(({ entry, facts }) => ({ x: entry.position[0], y: entry.position[1], level: creepLevel(entry, facts) })), campStyle(misc));
            },
            iconImage: (type) => minimapIconImage(w3, type, rf),
            params: minimapSettings(w3),
          };
        };
        const takeScreenshot = async (size: number, area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>) => {
          let timer = 0;
          const inTime = await Promise.race([
            (async () => { await ready(); await loader.settled(); await artSettled(); return true; })(),
            new Promise<false>((done) => { timer = window.setTimeout(() => done(false), PICTURE_WAIT_MS); }),
          ]);
          clearTimeout(timer);
          if (!inTime) void w3.window.showWarning(`Some models or textures were still loading after ${PICTURE_WAIT_MS / 1000} seconds: the terrain picture leaves them out.`);
          // A tab behind another one is laid out off screen for the picture, at the editor area's size: the user's tab
          // stays in front.
          const unhide = layOutOffscreen(canvas);
          try {
            if (!canvas.clientWidth) throw new Error("The terrain editor isn't visible.");
            return pictureNow(area, angle, colors, hide, size);
          } finally {
            unhide();
          }
        };
        const pictureNow = (area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>, size: number) => {
          if (glDead) throw new Error("The terrain editor's 3D view stopped (the graphics device was reset): save, then open the editor again.");
          const before = handle.view();
          if (area) {
            const middle = heightAt(terrain, (area.left + area.right) / 2, (area.bottom + area.top) / 2);
            handle.setView(viewOfArea(area, middle, canvas.clientWidth / canvas.clientHeight, renderer.fov, angle));
          }
          const restore = renderer.showEverything(hide);
          if (colors) handle.setGroundOverlay(colors.rgba, colors.width, colors.height);
          try {
            // WebGL keeps a picture only until control returns to the browser: drawn and copied in one go.
            renderer.render();
            const scale = Math.min(1, size / Math.max(canvas.width, canvas.height));
            const copy = h("canvas", { width: Math.round(canvas.width * scale), height: Math.round(canvas.height * scale) });
            const g = copy.getContext("2d")!;
            g.drawImage(canvas, 0, 0, copy.width, copy.height);
            if (area) {
              const per = copy.width / canvas.clientWidth;
              const at = (x: number, y: number) => renderer.project([x, y, heightAt(terrain, x, y)])?.map((n) => n * per) ?? null;
              const corners = [[area.left, area.top], [area.right, area.top], [area.right, area.bottom], [area.left, area.bottom]];
              const points = corners.map(([x, y]) => at(x, y));
              g.strokeStyle = "#ffe14d";
              g.lineWidth = 2;
              g.beginPath();
              points.forEach((p) => { if (p) g.lineTo(p[0], p[1]); });
              g.closePath();
              g.stroke();
              g.font = "bold 13px sans-serif";
              g.fillStyle = "#ffe14d";
              g.shadowColor = "#000";
              g.shadowBlur = 3;
              points.forEach((p, i) => { if (p) g.fillText(`${corners[i][0]}, ${corners[i][1]}`, p[0] + 4, p[1] + (i < 2 ? -6 : 16)); });
            }
            // The names over the map (regions, cameras, subterrains): HTML over the canvas, so drawn onto the copy here.
            const per = copy.width / canvas.clientWidth;
            g.font = `${Math.max(10, Math.round(12 * per))}px sans-serif`;
            g.textAlign = "center";
            g.textBaseline = "middle";
            g.shadowColor = "#000";
            g.shadowBlur = 3;
            for (const { el, x, y } of [...labels, ...closedLabels, ...subterrainLabels]) {
              const at = renderer.project([x, y, renderer.groundHeight(x, y)]);
              if (!at || !el.textContent) continue;
              g.fillStyle = el.style.color || getComputedStyle(el).color || "#fff";
              g.fillText(el.textContent, at[0] * per, at[1] * per);
            }
            return copy.toDataURL("image/png").split(",")[1];
          } finally {
            restore();
            handle.setView(before);
            redraw();
          }
        };
        /** Set once this editor is handed to the workbench (resolve returned): before that its tab has no editor to save,
         *  so a save asked for while it opens would be lost (followFlags). */
        let handed = false;
        const record: OpenedEditor = {
          root: w3.workspace.project()?.root ?? "",
          handle, ready, screenshot: takeScreenshot, locked: lockedText, partial, resizeHeld: resizeLocked,
          supersede: async () => {
            const was = superseded;
            superseded = true;
            // A save of it still running ends first (the save queue: this one is refused when its turn comes).
            await editorApi.save?.().catch(() => {});
            return () => { if (!disposed) superseded = was; };
          },
          // Tools change the files: what's open is the result already.
          derive: async (from) => {
            await ready();
            // Being resized: the derived files are the resize's, made from the new terrain.
            if (superseded) return;
            minimapStale.set();
            // With unsaved edits in the editor, what's made has them: not what the files hold.
            const unsaved = mark.isDirty(at);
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
            const clean = !mark.isDirty(at) && !w3.editors.isDirty(doc.path);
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
        if (editable || lockedText) openedBy.set(doc.path, record);
        // A split project opened whole after a save with subterrains closed: its pathing, shadows and minimap follow part
        // of the map only (derived-from.json counts the closed ones, and `w3proj pack` refuses them): made again now.
        if (editable && openState && !openState.partial) {
          void w3.workspace.readText("build/derived-from.json").then((t) => {
            if (!disposed && t.includes(`"${DERIVED_CLOSED_KEY}"`)) rebuildSoon(() => ({ doodads: dooFile?.list ?? [] }));
          }, () => {});
        }
        /** A change from outside, in place: nothing is torn down, so what's loaded stays. Only a
         *  new ground tile or another map size needs a real reopen. */
        const takeChange = async (path: string): Promise<boolean> => {
          const reopenInstead = () => { if (openedBy.get(doc.path) === record) openedBy.delete(doc.path); return false; };
          occupancyPromise = walkPromise = maskPromise = destructablePromise = standingPromise = null;
          minimapStale.set();
          // The editor's undo steps were for the map as it was.
          history.length = 0;
          at = 0;
          mark.reset();
          if (path === doc.path.toLowerCase()) {
            const bytes = await readTerrainBytes(doc.path, doc), fresh = parseW3e(bytes);
            // Another size or place needs everything built anew: the editor opens again (camera and selection stay).
            const sameGrid = fresh.width === terrain.width && fresh.height === terrain.height && fresh.offsetX === terrain.offsetX && fresh.offsetY === terrain.offsetY;
            if (!sameGrid) return reopenInstead();
            fresh.corners.forEach((c, i) => Object.assign(terrain.corners[i], c));
            // A new ground tile (an AI tool painting one the map didn't have), another list or tileset: taken in place too.
            const tilesChanged = fresh.groundTiles.join() !== terrain.groundTiles.join() || fresh.cliffTiles.join() !== terrain.cliffTiles.join()
              || fresh.customTilesetsRaw !== terrain.customTilesetsRaw;
            const tilesetChanged = fresh.tileset !== terrain.tileset;
            Object.assign(terrain, {
              version: fresh.version, trailer: fresh.trailer, groundTiles: fresh.groundTiles, cliffTiles: fresh.cliffTiles,
              customTilesets: fresh.customTilesets, customTilesetsRaw: fresh.customTilesetsRaw, tileset: fresh.tileset,
            });
            if (tilesetChanged) { loadTilesetArt(); reloadLighting(); }
            if (tilesChanged || tilesetChanged) void syncTileList();
            savedW3e = bytes;
            // The edits the shadows were predicted for are gone with the undo steps.
            void viewShadows.reloadBaked();
            notifyGroups({ terrain: true, objects: false } as Edit);
            void replanCliffs();
            renderer.terrainChanged();
            // The minimap panel drew the ground as it was (an AI tool's paint showed only after a reopen).
            minimapPanelSoon();
            redraw();
            return true;
          }
          for (const [name, key] of [["war3map.doo", "doodads"], ["war3mapUnits.doo", "units"]] as const) {
            if (path !== `map/${name}.json`.toLowerCase()) continue;
            const f = await loadPlacedFile(w3, name, key);
            if (!f) return reopenInstead();
            // The selection is of the entries as they were: it goes to the same objects in the file's (a resize writes them too).
            const kept = selectionRefs();
            if (key === "doodads") {
              dooFile = f;
              savedDoodads = structuredClone(f.list);
              void viewShadows.reloadBaked();
              // The file as it is now, under the rules opening it would apply (an AI tool's undo writes back the stored
              // places): not an edit, and the next save writes them, as after the open. Only the doodads' changes from
              // the open are what a clean editor holds besides the files, so units read again leave them to be saved.
              objectsTouched = unitAnglesUnsaved || dooUpgradeDue(f);
              if (snapsDoodads()) await snapOnOpen(f, true);
              if (!disposed && fixesDoodads()) await fixOnOpen(f, scalesKnown, true);
              if (disposed) return true;
            } else {
              unitsFile = f;
              savedStarts = startLocations(f.list);
              // As after the open (unitAnglesAsOpened): the facings the World Editor would read the file with.
              unitAnglesUnsaved = snapsDoodads() && unitAnglesAsOpened(partial ? f.list.filter(inOpenArea) : f.list) > 0;
              if (unitsUpgradeDue(f)) unitAnglesUnsaved = true;
              if (unitAnglesUnsaved) objectsTouched = true;
            }
            if (selected || group.length) clearSelection();
            await rebuildObjects();
            reselect(kept);
            notifyGroups({ terrain: false, objects: true } as Edit);
            redraw();
            return true;
          }
          // A group that isn't open yet reads the file when it is.
          for (const g of groupInsts.values()) await g.reloadFile?.(path);
          // The Camera Objects layer draws what the Camera Editor now holds.
          refreshLayersSoon();
          return true;
        };
        let changes: Promise<boolean> = Promise.resolve(true);
        const reloadFile = (path: string) => {
          // Being resized: the resize changes the files and opens the editor again on them; its lists aren't swapped
          // under it meanwhile.
          if (superseded) return Promise.resolve(true);
          // Imported art changed on disk: the loaded models and textures go and the objects are drawn anew (no undo or selection change).
          if (projectObjects && path !== doc.path.toLowerCase() && changesViewData(path)) {
            // Map properties, lighting, strings, object data, baked shadows saved by something else: as after our own save.
            onObjectFile(path); onLightFile(path); onShadowFile(path);
            return objectReload.settled().then(() => true);
          }
          if (projectObjects && path !== doc.path.toLowerCase() && changesImports(path)) {
            onLightFile(path);
            importsChanged = true;
            objectReload.schedule();
            return objectReload.settled().then(() => true);
          }
          // One at a time, in order; tools wait for them through ready().
          changes = changes.catch(() => true).then(() => takeChange(path));
          objectsPlaced = Promise.all([objectsPlaced, changes]).then(() => {});
          return changes;
        };

        const stopArtMode = w3.settings.onDidChange((key) => {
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
            return JSON.stringify(snapshot);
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
          save: editable ? serial(async () => {
            // Its map is the old one while a resize writes the new files (superseded): saved, it would put that back.
            if (superseded) throw new Error(SUPERSEDED);
            // The map-edge marks are written from the w3i, as the World Editor's save does (we-drive, 2026-11-13: a copy
            // of AutumnLeaves_S2 with other marks came back marked by its complements). The view goes by the w3i anyway.
            const edgeInfo = await readMapDoc<{ cameraComplements?: number[]; players?: StartPlayer[] }>(w3, "map/war3map.w3i.json").catch(() => null);
            if (edgeInfo?.cameraComplements) {
              markMapEdge(terrain, edgeInfo.cameraComplements);
              // A partial load: the closed subterrains' corners (the default corner) aren't marked, they aren't saved.
              renderer.restoreLocked();
              renderer.refreshBorder();
            }
            // Every player of the w3i without a start location gets one, as the World Editor's save gives them (there at
            // a random valid place; here the valid place nearest to the w3i's start: meleesave.ts newStartPlaces). A
            // start deleted since the open or the last save removes its player instead (syncPlayers); a w3i without
            // players gets none, as in the editor.
            let startsAdded: number[] = [];
            const wantStarts = (): StartPlayer[] => edgeInfo && unitsFile ? startsWanted(edgeInfo.players, unitsFile.list, savedStarts) : [];
            if (edgeInfo && unitsFile && wantStarts().length) {
              const uf = unitsFile;
              const around = await startSurroundings(meleeFiles(w3), terrain, dooFile ? JSON.stringify(dooFile.doc) : null).catch(() => null);
              // The units may have been read again meanwhile (an AI tool's write) or a start placed: what is there now
              // counts, and a file read again waits for the next save.
              const want = unitsFile === uf && !disposed ? wantStarts() : [];
              if (want.length) {
                // As the editor's save writes the starts it adds (all-starts.json; placedsave.ts addStartLocations). A
                // partial load: a start that would land outside the open subterrains isn't added (the save would be
                // refused); the save of the whole map adds it.
                const { added, notOpen } = addStartLocations(uf, terrain, want, around, edgeInfo, inOpenArea);
                if (notOpen.length) void w3.window.showWarning(startsNotOpenText(notOpen));
                startsAdded = added;
                if (added.length) {
                  objectsTouched = true;
                  void w3.window.showInfo(startsAddedText(added, !!around));
                }
              }
            }
            if (objectsTouched) await settleMoved();
            // Saved with flag 0x4000 (Requires The Frozen Throne data), the units file gets the layout with item tables
            // and hero attributes, as the World Editor's save writes it (tftflag.ts savedUnitsLayout): only written with
            // the objects, and never back (a file of 11 keeps its tables). A w3i that can't be read leaves it as it is.
            if (objectsTouched && unitsFile && Number(unitsFile.doc.subversion) === 9 && typeof (edgeInfo as { flags?: unknown } | null)?.flags === "number") {
              const after = await savedMelee(meleeFiles(w3), edgeInfo as unknown as MeleeInfo, unitsFile.list).catch(() => null);
              savedUnitsLayout(unitsFile.doc, after?.flags);
            }
            // The tilesets' own lists, which the w3e is written with under the flag 0 (savedTerrain).
            await ownReady;
            // Every unit at the height the World Editor's save gives it (setting Units on the Ground on Save). An item
            // or a start location is drawn at its stored height: drawn again.
            if (groundUnitsForSave()) { objectsTouched = true; void rebuildObjects(); }
            // Remove Unused Tiles on save (off unless chosen): an undo step of its own, so the save writes it and Undo
            // still takes it back. Not on a lost view, where nothing is edited.
            if (w3.settings.get<boolean>("terrain.removeUnusedTilesOnSave", false) === true && !lostViews.has(doc.path)) {
              const removed = removeUnusedTiles();
              if (removed?.length) void w3.window.showInfo(`Saving removed the ground tiles nothing uses: ${removed.join(", ")} (setting Remove Unused Tiles on Save). Undo takes it back.`);
            }
            // The lights of the doodads' models, which the doodads file gets as the World Editor's save gives them
            // (upgradeDoodads): looked up here, before the files are taken without an await. The live list is read again
            // when the lookups end, so a doodad placed meanwhile is looked up too (doodadLightsOf).
            const dooLights = objectsTouched && dooFile && !partial ? await doodadLights(dooFile) : undefined;
            // Below, everything the save writes is taken in one go with no await, so the files agree with
            // each other and with the undo position. An edit made while they are written is not in them,
            // and stays unsaved.
            const snap = await saveSnapshot(mark, {
              at: () => at,
              take: () => ({
                // With the flag 0 the tileset's own list, and the cliffs' ground tiles the list lacks, as the World
                // Editor's save writes it (the terrain kept).
                w3e: writeW3e(savedTerrain(terrain, ownTiles?.get(terrain.tileset), cliffGroundOf(terrain))),
                // The placement files in the World Editor's version 13 (upgradeUnits, upgradeDoodads), here where they are taken.
                placed: objectsTouched ? [dooFile, unitsFile].filter((f): f is PlacedFile => !!f).map((f) => {
                  if (f === unitsFile) upgradeUnits(f);
                  if (f === dooFile) upgradeDoodads(f, dooLights);
                  return { f, text: placedText(f.doc) };
                }) : [],
                starts: objectsTouched && unitsFile ? startLocations(unitsFile.list) : null,
                doodads: dooFile ? structuredClone(dooFile.list) : null,
                units: unitsFile ? structuredClone(unitsFile.list) : undefined,
                stale: minimapStale.take(),
                // What else the derived files are made from, as it is now (updateDerived).
                staleSet: minimapStale.isSet(),
                specials: structuredClone(specialsOf(dooFile?.doc)),
                ctx: objCtx,
              }),
              write: async (t) => {
                // Placed or removed starts sync the players into war3map.w3i: an unreadable one refuses the whole save
                // before any file is written (the edits stay unsaved), rather than skip the sync or save half.
                if (t.starts) {
                  const problem = await mapDocProblem(w3, "war3map.w3i");
                  if (problem) throw new Error(`Not saved: the players can't be synced, ${problem}. Fix or restore the file; no file was changed.`);
                }
                await writeTerrainBytes(doc.path, t.w3e, doc);
                for (const { f, text } of t.placed) {
                  await savePlacedFile(w3, f, text);
                  if (f === unitsFile) unitAnglesUnsaved = false;
                }
                // Placed, moved or deleted start locations add, move or remove the map's players.
                if (t.starts) {
                  const starts = t.starts;
                  let changes: string[] = [];
                  // What the Melee rules need besides the info: the gameplay constants, and the ground as saved here.
                  const facts = await readMeleeFacts(meleeFiles(w3), parseW3e(t.w3e), true);
                  let unmelee: string[] = [], remelee = false;
                  await editDoc("war3map.w3i", (info) => {
                    changes = syncPlayers(info as unknown as PlayerInfo, starts, savedStarts);
                    // The players' ally priorities follow their starts, as the World Editor's save works them out.
                    const priorities = applyAllyPriorities(info as unknown as PlayerInfo & { flags: number });
                    // Placed units, new owners, pasted ones, moved starts: Melee goes off as the World Editor's save
                    // takes it off, here in the save itself (not only when the map script is made afterwards).
                    let melee = false;
                    if (typeof info.flags === "number") {
                      const after = meleeAfterSave(info as unknown as MeleeInfo, t.units ?? [], facts);
                      if (after.flags !== info.flags) {
                        // Flag 0x4000 (Requires The Frozen Throne data) can change alone: only a changed Melee bit is told.
                        if ((after.flags ^ info.flags) & MELEE_MAP) { unmelee = after.reasons; remelee = !after.reasons.length; }
                        info.flags = after.flags; melee = true;
                      }
                    }
                    return changes.length > 0 || priorities || melee;
                  });
                  savedStarts = starts;
                  if (changes.length) void w3.window.showInfo(`Map players: ${changes.join(", ")}.`);
                  if (unmelee.length) void w3.window.showInfo(`This map is no longer a melee map (as the World Editor's save makes it): ${unmelee.join("; ")}.`);
                  if (remelee) void w3.window.showInfo("This map is a melee map again: it meets the World Editor's melee rules, whose save makes it one.");
                }
              },
              saved: () => doc.setDirty(mark.isDirty(at)),
            });
            if (startsAdded.length) void rebuildObjects();
            // The tool groups' files first (the Pathing tool's overrides): in a split project they are map/terrain/*/pathing.txt,
            // sources of the derived files, so the record the derived files' update makes below has to see them written.
            // Each group's pathing filter is taken as its save takes its files (pathingFilterNow): an override painted
            // while this save waits behind a rebuild is the next save's, as in its files.
            const savedFilters: ((cells: Uint8Array, width: number, height: number) => void)[] = [];
            for (const g of groupInsts.values()) {
              const now = g.pathingFilterNow?.();
              if (now) savedFilters.push(now);
              else if (g.filterPathing) savedFilters.push((c, w, h) => g.filterPathing!(c, w, h));
              await g.save?.().catch((e) => w3.window.showError(`Saving failed: ${(e as Error).message ?? e}`));
            }
            // The derived files follow what was written, not what an edit made meanwhile changed.
            const doodads = snap.doodads ?? (await loadPlacedFile(w3, "war3map.doo", "doodads").catch(() => null))?.list ?? [];
            // In the rebuilds' turn, which write the same files: a rebuild running now ends first (else its files, made
            // from what was saved before, could land over these, or the shadow map be read by both and one update lost).
            // One that doesn't end in time doesn't hold the save: the update stays queued and runs when that rebuild
            // ends (deriveAfterSave). The state the shadows were made for is read in the update's turn, so a save queued
            // behind this one starts from what this one made.
            const root = w3.workspace.project()?.root;
            const derived = await deriveAfterSave(rebuilding, SETTLE_LIMIT, {
              place: () => w3.workspace.project()?.root !== root ? "elsewhere" : disposed ? "closed" : "open",
              update: async () => {
                await updateDerived(doodads, parseW3e(savedW3e), savedDoodads ?? doodads, parseW3e(snap.w3e), snap.stale, false, {
                  units: snap.units ?? null, specials: snap.specials, staleSet: snap.staleSet, ctx: snap.ctx,
                  filterPathing: (wpm) => filterWith(wpm, savedFilters),
                });
                savedW3e = snap.w3e;
                savedDoodads = snap.doodads ?? structuredClone(doodads);
              },
              // Closed meanwhile: made from the saved files, which have this save, starting from what they were made for.
              handOver: () => rebuildSoon(() => ({ terrain: parseW3e(savedW3e), doodads: savedDoodads ?? doodads })),
            });
            if (!derived.inTime) {
              void w3.window.showWarning(`Saved. Pathing, shadows and the minimap are updated once the rebuild of them still running after ${Math.round(SETTLE_LIMIT / 1000)} s ends.`);
              derived.done.catch((e) => w3.window.showError(`Saved, but pathing, shadows and the minimap weren't updated: ${errorText(e)}`));
            }
          }) : undefined,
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
            if (toolGroups.look.get(doc.path) === look) toolGroups.look.delete(doc.path);
            if (toolGroups.dropSources.get(doc.path) === dropSource) { toolGroups.dropSources.delete(doc.path); toolGroups.dropSourcesChanged.fire(); }
            if (toolGroups.resetVariations.get(doc.path) === resetGround) toolGroups.resetVariations.delete(doc.path);
            if (toolGroups.wholeMapGround.get(doc.path) === wholeGroundCmds) toolGroups.wholeMapGround.delete(doc.path);
            if (toolGroups.viewCommands.get(doc.path) === viewCommands) toolGroups.viewCommands.delete(doc.path);
            if (toolGroups.settleView.get(doc.path) === settleView) toolGroups.settleView.delete(doc.path);
            if (toolGroups.heightCommands.get(doc.path) === heightCommands) toolGroups.heightCommands.delete(doc.path);
            if (toolGroups.replaceTypes.get(doc.path) === replaceTypes) toolGroups.replaceTypes.delete(doc.path);
            clearTimeout(layerTimer);
            clearTimeout(foliageTimer);
            foliageGen++;
            layerSeq++;
            for (const g of groupInsts.values()) g.dispose?.();
            cancelAnimationFrame(raf);
            cancelAnimationFrame(edgeRaf);
            edgeAt = null;
            if (openedBy.get(doc.path) === record) openedBy.delete(doc.path);
            disposed = true;
            stopAutoCycle();
            startJudge.dispose();
            lastView = { key: viewKey, view: handle.view(), selection: selectionRefs() };
            stopLightWatch.dispose();
            lightPreviewWatch?.dispose();
            stopObjectWatch.dispose();
            objectReload.cancel();
            stopLightSettings.dispose();
            clearInterval(cycleTimer);
            clearInterval(lightsPulseTimer);
            clearInterval(weatherSoundTimer);
            weatherAudio.dispose();
            // The minimap panel's picture still due, or being made, isn't drawn any more.
            clearTimeout(minimapTimer);
            minimapSeq++;
            stopWeatherWatch.dispose();
            stopWeatherSaves.dispose();
            stopExtraSaves.dispose();
            stopShadows();
            stopCampSetting.dispose();
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            window.removeEventListener("keyup", areaKeyUp);
            window.removeEventListener("blur", areaKeyLost);
            el.removeEventListener("keydown", undoKeys);
            stopKeyTitles.dispose();
            glWatch.dispose();
            if (glDead) lostViews.delete(doc.path);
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
      },
    }, (el, e) => el.append(errorView(`The terrain editor couldn't be made again: ${errorText(e)}`)))),
  );
}
