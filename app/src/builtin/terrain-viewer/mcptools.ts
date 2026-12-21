// The AI (MCP) tools of the terrain editor: screenshots, painting, sculpting, placing and editing objects, checks of the
// map. Taken out of the extension (index.ts), which passes in what they share with the editor commands: the open editors,
// the edit helpers and the confirmations. No behaviour of its own.

import { infoLockText, mapDocProblem } from "./derive";
import { mapObjectData, readFile } from "./projectfiles";
import { checkpointOrStop } from "../../lib/checkpoint";
import { errorText, orNullIfMissing } from "../../lib/oserror";
import { forgetWithGameFiles } from "../../lib/modecache";
import { loadIdLayout } from "../../lib/terrain/creationids";
import { openAreaTest } from "../../lib/terrain/openarea";
import type { EditorDocument, W3Api } from "../../extensions/api";
import { PROBLEMS_SERVICE, type ProblemsService, type TerrainDocumentHandle } from "../../extensions/services";
import { SWITCH_DEFAULTS, switchedOn } from "./switches";
import { toolWaterRefusal } from "./toollimits";
import { givenNumber, placedValueProblem } from "./values";
import { doodadGround, savedUnitZ } from "./objheights";
import { fitsSnapped } from "./limits";
import { parseSlk } from "../../lib/formats/text";
import { type CliffType } from "./cliffs";
import { cleanUpTiles, type TileCleanup } from "./cleantiles";
import { cliffGroundInUse } from "./tilecleanup";
import { parseModelAsync } from "../../lib/work/decodepool";
import { loadSkins, readTypeModel, unitsEntryKind, withObjectArt, type Placed } from "./objectskins";
import { type RandomGroup } from "../../lib/terrain/randomplace";
import { createMap, loadTilesets, mapChoices, marginsOf, playableOf } from "./newmap";
import { applyTilesetWater } from "./wateroffset";
import { specialsOf, type PathImage } from "./pathmap";
import { specialFootprints } from "./specials";
import { DEFAULT_START_GOLD, loadPlacedFile, newEntry, resolveV8SkinIds, type PlacedFile } from "./placement";
import { placedText, splitOwners } from "../../lib/terrain/owner";
import { savedUnitsLayout } from "../../lib/terrain/tftflag";
import { doodadLightsOf, settlePlacedEdit, startsAddedText, startsNotOpenText, storedFlags, type ModelOf, type SaveRulesIo } from "./placedsave";
import { meleeFiles, savedMelee, startSurroundings } from "../../lib/terrain/meleesave";
import { jsonPathOf, mapStrings, projectOpening, readMapDoc, readMapDocStrict, requireMap, terrainFacts } from "../../lib/formats/mapdoc";
import { checkMirror, mirrorArea, MirrorAbout, mirrorOn, mirroredChange, twinMayLand } from "../../lib/terrain/mirrorcentre";
import { beyondPlayable, inArea, isBackdrop, isKeptClear, playableArea, readArea, type Area, type KeepClear } from "../../lib/terrain/area";
import { DEFAULT_UNIT_SIZE, checkRoute, findPockets, narrowStrips, nearestObject, type Grid } from "./pathcheck";
import { CAMP_SIGHT, campsOf } from "./meleecheck";
import { clumpTypes, forestPlan, sameTypeShare } from "./forestfill";
import { describeStyleTool } from "./styletool";
import { fairnessSettings, fairnessTool } from "./fairnesstool";
import { loadOverview } from "./dropoverviewdata";
import type { DropsSource } from "./dropstab";
import { LAYOUT_LEGEND, layoutPicture } from "./layoutpicture";
import { MOTIF_KINDS, MOTIF_NOTES, type MotifKind, type Motifs } from "./meleemotifs";
import motifs from "./meleemotifs.json";
import { encodePng } from "../../lib/image/png";
import { meleeView } from "./meleeview";
import { blockBreakdown, CAUSE_TEXT } from "./blockbreakdown";
import type { MeleeFinding } from "./meleecheck";
import { meleeFacts as meleeFactsOf, meleeReport, pathReport, walkGrid as gridOf, withNeighbour as neighbourOf, type WalkSource } from "./meleefacts";
import { OUTSIDE_PLAYABLE } from "./selectionkeys";
import { findSpots } from "./meleespots";
import { resizedSize } from "../../lib/terrain/resize";
import { removeFilterOf, removeIds, reservedWarning, reservedWarnings, selectRemovals, splitWater, thinSpots, thinningOf, twinKeep } from "./aiedits";
import { checkWaterArgs, fillBasinAt, shiftWaterAt, dress, followGround, dropFallenSpecials, groundSlot, heightColors, heightGrid, hiddenInPicture, lineSpots, paintCorners, paintPath, pathingColors, roughenCorners, replaceByType, rowSpots, scatterSpots, seededRandom, swapTiles, sculptCorners, spotsAround, terrainSummary, type Dressing, setCliffs, setCliffType, setRamp, setUnitChoices, setWater, twinOf, whyNoRoom, withCliffTypes, type CliffKind, type UnitChoices, GROUND_KINDS, groundKind, groupSkipped, pocketSpots, type GroundKind, withTwin, twinPlace, boundsOf, freeShapeOf, inFreeShape, pointsOf, gridPlaces, setGroundGrid, shoreReport, heightSummary, missingTextureNote } from "./aitools";
import type { McpCall } from "../../extensions/api";
import { isTerrainText, w3eFromText, w3eToText } from "../../lib/terrain/w3etext";
import { NO_WALK, NO_BUILD } from "../../lib/terrain/pathing";
import { MCP_EDITS_SERVICE, type McpEditsService, type TerrainOccupancy } from "../../extensions/services";
import { onBoundary, drawnGroundTiles, savedTerrain, heightAt, parseW3e, waterSurfaceAt, writeW3e, type Terrain } from "../../lib/terrain/w3e";
import { FILL_LIMIT } from "../../lib/terrain/watertools";
import { readTerrainBytes, TERRAIN_PATHS } from "../../lib/terrain/w3etext";
import { loadOpenState, notOpenText, OPEN as OPEN_CORNER } from "../../lib/terrain/openset";
import { pictureTarget } from "./picturetarget";
import { startLocations } from "../../lib/terrain/startlocations";
import { changeAllOf, notOffered, propChangesOf, type PropContext } from "./unitprops";
import { loadFactsData, loadStartGold, typeFacts } from "./typefacts";
import { playableSize, resizeProblem, type Sides } from "../../lib/terrain/resize";
import { PARTIAL_PALETTE, projectTerrain, type OpenedEditor, type RebuildFrom } from "./editorshare";
import type { McpTerrainDoc } from "./headlessdoc";
import { inShape, pointList, shapeBounds, shapeCorners, shapeName, shapeOf, withTwinShape, type ToolShape } from "../../lib/terrain/shapes";
import { SLOPE_UNIT } from "../../lib/terrain/slope";
import { erodeCorners, MAX_ERODE_PASSES, MAX_SMOOTH_PASSES, noiseCorners } from "./aitools";
import { defaultRange, exportHeightMap, importHeights, placeOf, readHeightMap, wholePlace, type HeightPlace } from "../../lib/terrain/heightmap";
import { projectPath } from "../../extensions/mcp";
import { groundHeight } from "../../lib/terrain/w3e";
import { bandsOf, groundHeights, heightReport, lineSpots as rimLineSpots, makeTerrace, paintSlopes, rimSpots, twinTerrace, type RimPlan, type TerraceCounts } from "./shapetools";

/** All of the map, the border included. */
export const wholeMap = ({ terrain: t }: Pick<TerrainDocumentHandle, "terrain">) => ({ left: t.offsetX, bottom: t.offsetY, right: t.offsetX + (t.width - 1) * 128, top: t.offsetY + (t.height - 1) * 128 });

/** A placement file by its list: war3map.doo or war3mapUnits.doo. */
type PlacedKey = "doodads" | "units";

/** A placement file's text parsed; damaged throws, naming it. */
function placedDoc<T>(name: string, text: string): T {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch (e) { throw new Error(`${name} can't be read (${errorText(e)}). Nothing was changed.`); }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error(`${name} can't be read (not a map file's JSON). Nothing was changed.`);
  return doc as T;
}

/** How long an edit waits for the project's terrain editor while its tab is open but its editor isn't there (being
 *  opened again); a tab whose editor failed to open is given up on after it. */
const REOPEN_WAIT_MS = 5000;

/** The most areas one ground tool call takes. */
const MAX_AREAS = 1000;
/** How many of its skipped objects' numbers place_objects gives per reason. */
const SKIPPED_INDEXES = 200;

/** What the tools share with the editors the extension keeps. */
export interface McpToolsHost {
  /** The drop source of the project's open terrain editor (the Drop Tables overview's), if it has one. */
  dropSource?(): DropsSource | null;
  /** The editor of the project's terrain, opened if need be. For an edit (the default) it is refused while its 3D view is lost. */
  liveEditor(use?: "edit" | "read", path?: string): Promise<OpenedEditor>;
  /** The open terrain editor when present, else a headless document read from the project's files. */
  terrainDoc(use?: "edit" | "read"): Promise<McpTerrainDoc>;
  /** The editor of the project's own terrain, which is the only one that writes into the project. */
  ownEditor(): OpenedEditor | null;
  /** The open editor of one of the project's terrain files. */
  editorOf(path: string | null): OpenedEditor | null;
  refuseLostView(path: string | null | undefined): void;
  /** The derived files (pathing, shadows, minimap) are rebuilt after the edits stop. */
  rebuildSoon(from: () => RebuildFrom): void;
  rebuilding: { run<R>(job: () => Promise<R>): Promise<R>; runWithin<R>(job: () => Promise<R>, ms: number): Promise<{ ran: true; value: R } | { ran: false; later: Promise<R> }> };
}

/** A terrain document's ground and objects, as check_melee, check_path and the fairness report read them (meleefacts.ts). */
export const docWalkSource = (doc: Pick<McpTerrainDoc, "terrain" | "pathing" | "objects">): WalkSource => ({
  terrain: doc.terrain,
  pathing: () => doc.pathing(),
  blockers: (objectsOnly) => doc.objects.blockers(objectsOnly),
  list: () => doc.objects.list() as unknown as Placed[],
  baseOf: (id) => doc.objects.baseOf(id),
});

export function registerMcpTools(w3: W3Api, host: McpToolsHost) {
  const { liveEditor, terrainDoc, ownEditor, editorOf, refuseLostView, rebuildSoon, rebuilding } = host;
  let lastMelee: { root: string; findings: MeleeFinding[] } | null = null;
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
  /** A tool that changes the project: its handler gets the project opening it was called in (projectOpening), taken before
   *  anything is awaited. What it reads is that project's, and so is what it writes (EditIO.opening, requireStill). */
  const tool = (name: string, run: (args: Record<string, unknown>, call: McpCall, startedIn: string | null) => unknown) =>
    w3.mcp.registerTool(name, async (args, call) => {
      const opening = projectOpening(w3.workspace.project());
      const given = await withMirrorCentre(args);
      return mirrorAnswer(given, await run(given, call, opening));
    });
  /** mirrorCentre "playable" (mirrorcentre.ts): the call's `mirror` becomes a MirrorAbout the playable area, which every
   *  twin helper follows, so no tool decides it alone. The default "map" leaves `mirror` as it was. */
  const withMirrorCentre = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const centre = args.mirrorCentre;
    if (centre === undefined) return args;
    if (centre !== "map" && centre !== "playable") throw new Error("mirrorCentre must be map (the whole map's middle, the default) or playable (the playable area's middle).");
    if (args.mirror !== true) throw new Error("mirrorCentre goes with mirror: true.");
    if (centre === "map") return args;
    const area = await playable().catch(() => null);
    if (!area) throw new Error("mirrorCentre playable needs the map's info (war3map.w3i) and terrain to be readable.");
    return { ...args, mirror: new MirrorAbout(area) };
  };
  /** What a mirrored ground change left out, in the answer: the corners whose twin lay outside the playable area. */
  const mirrorAnswer = (args: Record<string, unknown>, answer: unknown) => {
    const m = args.mirror;
    if (!(m instanceof MirrorAbout) || typeof answer !== "object" || answer === null || Array.isArray(answer)) return answer;
    return { ...answer, mirrorCentre: "playable", ...(m.skippedCorners ? { twinCornersSkipped: m.skippedCorners, twinNote: "Those corners have no twin inside the playable area, so none was changed for them." } : {}) };
  };
  const fileKey = (kind: unknown) => (kind === "doodads" ? "doodads" as const : "units" as const);
  /** Which placement file a type belongs in. The type decides: put in the wrong file, an object
   *  silently isn't what was asked for. */
  const fileOfType = (doc: Pick<McpTerrainDoc, "objects">, id: string, kind: unknown) => {
    const type = doc.objects.type(id)?.kind;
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
      return readTypeModel(skin, variation, (p) => readFile(w3, { path: terrainFile ?? "map/war3map.w3e" }, p, tileset), (b) => parseModelAsync(b));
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

  /** The project's terrain editor once it is ready. One being opened again (an outside change taken by reopening) is
   *  waited for while its tab is open, up to REOPEN_WAIT_MS; null when none is open. */
  const readyOwnEditor = async (): Promise<OpenedEditor | null> => {
    const until = Date.now() + REOPEN_WAIT_MS;
    for (;;) {
      const editor = ownEditor();
      if (editor) {
        await editor.ready();
        if (ownEditor() === editor) return editor;
        continue;
      }
      const path = projectTerrain(w3)?.toLowerCase();
      if (!path || !w3.editors.openPaths().some((p) => p.toLowerCase() === path) || Date.now() >= until) return null;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** Snap and Fix Doodads on Load on `list`, as the open editor applies them. An editor that closes for a reopen while
   *  it works gives up halfway (its session ended: the doodads were written unsnapped, app-smoke mcpReplaceSnap on CI);
   *  the next one does them (twice changes nothing). No editor open: the list as stored. */
  const openRulesLive = async (list: Placed[]) => {
    for (let tries = 0; tries < 5; tries++) {
      const editor = await readyOwnEditor();
      if (!editor) return;
      await editor.handle.objects.openRules(list);
      if (ownEditor() === editor) return;
    }
  };

  /** One edit of a placement file. Units: the map stops being a melee map in the same edit (one undo step) when the
   *  World Editor's save would take it off (lib/terrain/meleesave: a player's unit or item, custom gameplay constants,
   *  a start location under water, …), whatever the tool (placing, moving, a new owner, replacing types), and becomes
   *  one again when Studio can tell the editor's save would make it one. The map
   *  script's run after the save would do it too, but a moment later and lost when the project closes first.
   *  `startedIn`: the project opening the tool was called in; the edit writes nothing once another is open.
   *  `keyOf` (the file, or what finds it) and `change` run in the edit's turn: the ground, the pathing and what stands
   *  there are read in them (terrainDoc), never before, or tools started together place by the map as it was before the
   *  first of them. Neither may ask the edit list for an edit of its own: it would wait for the turn it is in. */
  const editPlaced = async (startedIn: string | null, title: string, keyOf: PlacedKey | (() => Promise<PlacedKey>), change: (f: PlacedFile) => void | Promise<void>) => {
    const { root } = requireMap(w3);
    // Every object tool comes through here (remove_objects without liveEditor too).
    refuseLostView(projectTerrain(w3));
    let key: PlacedKey = "doodads";
    // The doodads before and after the edit: the shadows were last made for one of them when it is undone or redone.
    let before: Placed[] = [], after: Placed[] = [];
    let starts: Awaited<ReturnType<typeof settlePlacedEdit>> | null = null;
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    return edits.edit(title, async (read) => {
      refuseLostView(projectTerrain(w3));
      // A project whose map info can't be read is read-only, as its terrain editor (infoLockText).
      const infoProblem = await mapDocProblem(w3, "war3map.w3i");
      if (infoProblem) throw new Error(infoLockText(infoProblem));
      const open = await openAreaTest(w3);
      key = typeof keyOf === "string" ? keyOf : await keyOf();
      const name = key === "units" ? "war3mapUnits.doo" : "war3map.doo", path = jsonPathOf(w3, name);
      const text = await read(path);
      if (text === null) throw new Error(`This project has no ${name}.`);
      const doc = placedDoc<Record<string, unknown>>(name, text);
      const list = (doc[key] ??= []) as Placed[];
      await resolveV8SkinIds(w3, doc, list, read);
      splitOwners(list);
      before = key === "doodads" ? structuredClone(list) : [];
      // The open editor holds the doodads as opening the map put them (Snap and Fix Doodads on Load), which the file
      // gets at the next save: the edit starts from there, so it goes by the places shown and writes them along.
      if (key === "doodads") await openRulesLive(list);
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
      if (key === "doodads") await openRulesLive(list);
      // The rest as the terrain view's save writes it, open or not (placedsave.ts settlePlacedEdit): starts for the
      // players without one, Units on the Ground on Save, the players and the w3i's flags, version 13 with the doodads'
      // model lights. All from the saved project; the models' lights through the open view's loader where there is one.
      const infoPath = "map/war3map.w3i.json", infoText = key === "units" ? await read(infoPath) : null;
      const settled = await settlePlacedEdit({ key, doc, list, file, infoText, startsBefore,
        flagsAfter: async (info, placed) => (await savedMelee(meleeFiles(w3), info, placed)).flags }, placedSaveIo(open, read));
      const infoAfter = settled.infoText;
      starts = settled;
      after = key === "doodads" ? structuredClone(list) : [];
      const files = [{ path, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path, text: placedText(doc) }) }];
      if (infoAfter !== null) files.push({ path: infoPath, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path: infoPath, text: infoAfter }) });
      return files;
    }, async (undoing) => {
      // Told as the terrain view's save tells them (it would add the same starts); not again by the edit's undo.
      if (!undoing && starts?.startsNotOpen.length) void w3.window.showWarning(startsNotOpenText(starts.startsNotOpen));
      if (!undoing && starts?.startsAdded.length) void w3.window.showInfo(startsAddedText(starts.startsAdded, starts.surroundingsRead));
      // Doodads block pathing and cast shadows. With no editor open the ground is the project's, as the rebuild finds it.
      // The rebuild starts from the doodads the shadows were made for: before the edit, or after it when it is undone.
      if (key === "doodads") return rebuildSoon(() => ({ doodads: undoing ? after : before }));
      // Units are on the minimap (start locations, gold mines) and their file is one the record of the derived files
      // names, so `w3proj pack` takes the files for outdated until they are made again. The doodads stay as they are.
      // Doodads that can't be read: no rebuild, as it couldn't tell the shadows' change.
      const doodads = await loadPlacedFile(w3, "war3map.doo", "doodads").then((f) => f?.list ?? [], () => null);
      if (doodads) rebuildSoon(() => ({ doodads }));
    }, startedIn);
  };

  /** One edit of the ground, as the terrain editor would make it: objects follow, derived files
   *  are rebuilt. `change` works on the terrain as it's saved, and gives the corners it changed. `startedIn`: the project
   *  opening the tool was called in, whose areas `change` goes by; the edit writes nothing once another is open. */
  const editGround = async (startedIn: string | null, title: string, change: (t: Terrain) => number[], cliffs = false) => {
    const { root } = requireMap(w3);
    const path = projectTerrain(w3);
    if (!path) throw new Error("This project has no war3map.w3e.");
    if (!isTerrainText(path)) throw new Error("This project keeps its terrain raw, so it can't be edited here.");
    refuseLostView(path);
    const own = await ownGroundLists();
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    const states = { before: null as { terrain: Terrain; doodads: Placed[] } | null, after: null as { terrain: Terrain; doodads: Placed[] } | null };
    let corners = 0, moved = 0, specialsRemoved = 0;
    const changed = await edits.edit(title, async (read) => {
      // In the turn, as editPlaced: which subterrains are open, and the types.
      const doc = await terrainDoc();
      // Floating doodads (lily pads, …) follow onto the water where there is water, as the terrain editor puts them.
      const floats = (id: string) => !!doc.objects.type(id)?.floats;
      // Stone walls, gates, icy rocks: the mean of the ground round them (objheights.ts doodadGround).
      const radius = (id: string) => doc.objects.type(id)?.elevRadius ?? 0;
      const text = await read(path);
      if (text === null) throw new Error("This project has no war3map.w3e.");
      const bytes = w3eFromText(text), terrain = await applyTilesetWater(w3, parseW3e(bytes));
      // The terrain as it was, read once more (the first reading is the one changed): for the limits and the derived files.
      const was = await applyTilesetWater(w3, parseW3e(bytes));
      let touched = change(terrain);
      // Subterrains closed (Open Subterrains…): the edit changes nothing outside the open ones, as a brush there doesn't.
      const partialNow = ownEditor()?.partial ?? doc.partial;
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
      const cliffGround = cliffGroundInUse(terrain, new Map((await doc.gameCliffTypes()).map((c) => [c.id, c] as const)));
      const files = [{ path, text: w3eToText(writeW3e(savedTerrain(terrain, own.get(terrain.tileset), cliffGround))) }];
      states.before = { terrain: was, doodads: [] };
      states.after = { terrain, doodads: [] };
      for (const [name, key] of [["war3map.doo", "doodads"], ["war3mapUnits.doo", "units"]] as const) {
        const json = `map/${name}.json`, doc = await read(json);
        if (doc === null) continue;
        const parsed = placedDoc<Record<string, Placed[]>>(name, doc);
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
    }, startedIn);
    // Pathing, shadows and the minimap follow a moment after the last edit.
    return { changed, corners, objectsMoved: moved, ...(specialsRemoved ? { specialsRemoved } : {}) };
  };

  /** The places one call changes: the call itself, or each entry of its `areas`, with the call's other arguments for what
   *  an entry leaves out. `own`: the arguments an entry may give besides its area. */
  const eachArea = (args: Record<string, unknown>, own: readonly string[]): Record<string, unknown>[] => {
    const { areas, ...shared } = args;
    if (areas === undefined) return [args];
    if (!Array.isArray(areas) || !areas.length || areas.length > MAX_AREAS) throw new Error(`areas must list 1 to ${MAX_AREAS} areas.`);
    const place = ["region", "left", "bottom", "right", "top", "points"], takes = [...place, ...own];
    const both = place.filter((k) => shared[k] !== undefined);
    if (both.length) throw new Error(`Give areas, or one area (${both.join(", ")}), not both.`);
    return areas.map((a: unknown, i) => {
      if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error(`areas[${i}] must be an object, like { "left": 0, "bottom": 0, "right": 512, "top": 512 }.`);
      const other = Object.keys(a).filter((k) => !takes.includes(k));
      if (other.length) throw new Error(`areas[${i}] doesn't take ${other.join(", ")}. It takes: ${takes.join(", ")}.`);
      return { ...shared, ...a };
    });
  };
  /** `read` for each of a call's places; what it throws names the entry of `areas` it is about. */
  const forEachArea = async <T>(args: Record<string, unknown>, places: Record<string, unknown>[], read: (place: Record<string, unknown>) => Promise<T>): Promise<T[]> => {
    const out: T[] = [];
    for (const [i, p] of places.entries()) {
      try { out.push(await read(p)); } catch (e) { throw args.areas === undefined ? e : new Error(`areas[${i}]: ${errorText(e)}`); }
    }
    return out;
  };
  /** The changes of a call's places as one, in their order: all of them or, when one throws, none (editGround writes nothing then). */
  const inTurn = (args: Record<string, unknown>, changes: readonly ((t: Terrain) => number[])[]) => (t: Terrain): number[] => {
    if (args.areas === undefined) return changes[0](t);
    const all = new Set<number>(), mirror = args.mirror;
    let skipped = 0;
    for (const [i, change] of changes.entries()) {
      try { for (const c of change(t)) all.add(c); } catch (e) { throw new Error(`areas[${i}]: ${errorText(e)} Nothing was changed.`); }
      if (mirror instanceof MirrorAbout) { skipped += mirror.skippedCorners; mirror.skippedCorners = 0; }
    }
    if (mirror instanceof MirrorAbout) mirror.skippedCorners = skipped;
    return [...all];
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

  /** The terrain document's ground and objects, as check_melee and check_path read them (meleefacts.ts). */
  const walkSource = docWalkSource;

  /** What stands by the tight or stuck place of a report: usually the reason. */
  const withNeighbour = <T extends { narrowest?: { at: [number, number] }; stuckAt?: [number, number] }>(doc: Pick<McpTerrainDoc, "terrain" | "pathing" | "objects">, report: T) =>
    neighbourOf(walkSource(doc), report);

  /** The map's playable part, null if it can't be read. */
  const playable = async () => {
    const [info, facts] = await Promise.all([readMapDoc<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json"), terrainFacts(w3)]);
    return info && facts ? playableArea(info, facts) : null;
  };

  /** The shape of a height map's area: a region or rectangle is the rectangle of corners, not the ellipse the other ground
   *  tools default to (a picture is a rectangle). */
  const heightMapShape = (args: Record<string, unknown>, area: Area | null) => {
    const s = shapeOf(args, area);
    return s && s.kind === "ellipse" && args.shape !== "ellipse" ? { kind: "box" as const, area: s.area } : s;
  };
  /** A height map's file in the project: a .png outside map/ and .w3proj/ (the map's own files are only changed by the
   *  edit tools, and a height map is the person's to keep). */
  const heightMapFile = (path: unknown, tool: string): string => {
    if (typeof path !== "string") throw new Error(`${tool} needs path: a .png file in the project, like heightmap.png.`);
    const p = projectPath(path), lower = p.toLowerCase();
    if (!lower.endsWith(".png")) throw new Error("path must end in .png.");
    if (lower.startsWith("map/") || lower.startsWith(".w3proj/") || /^maps\/[^/]+\/(map|\.w3proj)\//.test(lower)) throw new Error("path can't be inside map/ or .w3proj/: use a place of your own in the project, like heightmaps/hills.png.");
    return p;
  };

  /** The area a ground tool takes when none is given: the playable map (the whole map when the map info can't be
   *  read), as a box. */
  const wholePlayable = async (): Promise<ToolShape> => {
    const area = await playable().catch(() => null) ?? wholeMap(await terrainDoc("read"));
    return { kind: "box", area: { ...area, name: "the whole playable map" } };
  };

  /** A ground change that also tells how far it moved the ground and how steep it left it (shapetools.ts heightReport),
   *  measured on the terrain it changes. */
  const measuring = () => {
    let report: ReturnType<typeof heightReport> | null = null;
    return {
      change: (run: (t: Terrain) => number[]) => (t: Terrain) => {
        const before = groundHeights(t), touched = run(t);
        report = heightReport(before, t, touched);
        return touched;
      },
      report: () => report ?? {},
    };
  };

  /** What a unit can't walk on: the pathing map, and what stands there, which it leaves out. */
  const walkGrid = (doc: Pick<McpTerrainDoc, "terrain" | "pathing" | "objects">): Promise<Grid> => gridOf(walkSource(doc));

  /** How long Studio waits for a yes. Less than a tool call may take, or the answer goes nowhere. */
  const CONFIRM_TIME = 90_000;

  /** What big changes share, which undo_last_edit doesn't cover: nothing unsaved of the user's,
   *  their yes in Studio, and a checkpoint to go back to. */
  const requireSaved = () => {
    const unsaved = w3.editors.unsavedPaths();
    if (unsaved.length) throw new Error(`Not changed: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes. Ask the user to save or discard them first.`);
  };
  /** Refuses once another project is open than the one the tool was called in. */
  const requireStill = (startedIn: string | null) => {
    if (projectOpening(w3.workspace.project()) !== startedIn) throw new Error("Not changed: another project was opened meanwhile. Nothing was changed in either.");
  };
  const askUser = async (question: string, yes: string) => {
    requireSaved();
    const asked = Date.now();
    const agreed = await w3.window.confirm(`AI request: ${question}`, yes, CONFIRM_TIME);
    // Again: the user can go on editing while the question waits, and a new map closes every tab.
    if (agreed) { requireSaved(); return; }
    if (Date.now() - asked >= CONFIRM_TIME - 500) throw new Error("Nobody answered in Studio within 90 seconds, so nothing changed. Tell the user to look there, and try again.");
    throw new Error("The user said no in Studio, so nothing changed. Ask them what they'd like instead.");
  };
  /** Whether a checkpoint was made. The caller looks again (requireStill, requireSaved) after whatever it still awaits. */
  const withConsent = async (startedIn: string | null, question: string, yes: string, setting: string) => {
    // The user can drop the question. What stays is what protects their work.
    if (w3.settings.get<boolean>(setting, true) === false) requireSaved();
    else await askUser(`${question} This can't be undone with AI undo; a checkpoint is made first (where checkpoints are on).`, yes);
    // The checkpoint would be one of the project opened meanwhile.
    requireStill(startedIn);
    // Without the Checkpoints extension it goes on, warned once a session, like the other checkpoint users.
    const made = await checkpointOrStop(w3, "An AI tool's change");
    requireStill(startedIn);
    requireSaved();
    return made;
  };

  // A read that failed isn't kept, and one made before the game folder was set is read again once it is.
  let cliffKindsRead: Promise<CliffKind[]> | null = null;
  const stopForgetting = forgetWithGameFiles(() => { cliffKindsRead = null; });
  const cliffKinds = () => {
    if (cliffKindsRead) return cliffKindsRead;
    const read = w3.game.readText("TerrainArt\\CliffTypes.slk").then((slk) => parseSlk(slk).filter((r) => r.cliffID).map((r) => ({ cliffID: r.cliffID, groundTile: r.groundTile, upperTile: r.upperTile, cliffModelDir: r.cliffModelDir ?? "", texFile: r.texFile ?? "" })));
    cliffKindsRead = read;
    read.catch(() => { if (cliffKindsRead === read) cliffKindsRead = null; });
    return read;
  };
  /** Each tileset's own ground list (what a slot is drawn with under the w3e flag "custom tilesets" 0, see groundSlot);
   *  empty when the game's tilesets can't be read (then the file's list counts, as the view draws it). */
  const ownGroundLists = async () => new Map((await loadTilesets(w3).catch(() => ({ sets: [] }))).sets.map((s) => [s.id, s.tiles.map((t) => t.id)] as const));

  /** Ground tiles a tool names (by argument name), each four characters and one of the game's; undefined ones are left
   *  out. Throws naming the argument. */
  const knownTiles = async <K extends string>(asked: [K, unknown][]): Promise<Partial<Record<K, string>>> => {
    const out: Partial<Record<K, string>> = {};
    if (asked.every(([, v]) => v === undefined)) return out;
    const known = (await loadTilesets(w3)).sets.flatMap((s) => s.tiles.map((t) => t.id));
    for (const [name, v] of asked) {
      if (v === undefined) continue;
      if (typeof v !== "string" || v.length !== 4) throw new Error(`${name} must be four characters, like Lrok. terrain_info lists them.`);
      if (!known.includes(v)) throw new Error(`${name} "${v}" isn't one of the game's ground tiles. terrain_info lists them.`);
      out[name] = v;
    }
    return out;
  };

  /** The game's large ground pathing blocker, from its destructable table (Units/DestructableData.slk): category P
   *  (pathing blockers), a square "Default" pathing texture (ground only: Unflyable and Cyan ones block fliers), no
   *  sight blocking (occH 0), the biggest such square. line_rim_blockers puts one on each corner, 128 apart: it must
   *  cover at least 4 x 4 cells, or units would slip between them. */
  const groundBlocker = async () => {
    const rows = parseSlk(await w3.game.readText("Units\\DestructableData.slk"));
    const blockers = rows.flatMap((r) => {
      const size = /(\d+)x(\d+)Default\.tga$/i.exec(r.pathTex ?? "");
      if (r.category !== "P" || !size || size[1] !== size[2] || Number(r.occH ?? 0) !== 0) return [];
      return [{ id: r.DestructableID, cells: Number(size[1]), name: r.comment ?? r.DestructableID }];
    }).sort((a, b) => b.cells - a.cells);
    const big = blockers[0];
    if (!big || big.cells < 4) throw new Error(`The game's destructables have no ground pathing blocker of 4 x 4 cells or more (found: ${blockers.map((b) => `${b.id} ${b.cells} x ${b.cells}`).join(", ") || "none"}).`);
    return big;
  };

  /** What the melee tools go by: units, trees, routes, and how wide things are. */
  const meleeFacts = async (size: number) => {
    const handle = await terrainDoc("read");
    return { handle, ...(await meleeFactsOf(w3, walkSource(handle), size)) };
  };

  /** What place_objects makes of the map as it is when its turn comes: the file its objects go in, what a dry run answers,
   *  the placing itself, and the answer after it. */
  interface Placing { key: PlacedKey; dry(): Promise<object>; put(f: PlacedFile): Promise<void>; answer(): Promise<object> }
  /** place_objects, also for the tools that place by it. `spots` (with the edit's title): the objects, worked out from the
   *  map in the same turn. */
  type PlaceTool = (args: Record<string, unknown>, call: McpCall, startedIn: string | null, spots?: { title: string; objects(): Promise<unknown[]> }) => Promise<object>;
  let placeObjects: PlaceTool = () => Promise.reject(new Error("place_objects isn't registered."));
  const placeWith = (prepare: (args: Record<string, unknown>, call: McpCall) => Promise<Placing>): PlaceTool => placeObjects = async (args, call, startedIn, spots) => {
    const read = async () => prepare(spots ? { ...args, objects: await spots.objects() } : args, call);
    if (args.dryRun === true) return (await read()).dry();
    const count = Array.isArray(args.objects) ? args.objects.length : 0;
    let placing: Placing | null = null;
    await editPlaced(startedIn, spots?.title ?? `Place ${count} object${count === 1 ? "" : "s"}`, async () => {
      placing = await read();
      return placing.key;
    }, (f) => placing!.put(f));
    return placing!.answer();
  };
  /** A placing tool's answer with what it skipped grouped by reason (aitools.ts groupSkipped): the tools that place
   *  hundreds at once would otherwise answer with a line per skipped spot. */
  const briefSkips = (report: unknown) => {
    const r = report as { skipped?: { x: number; y: number; reason: string }[] } & Record<string, unknown>;
    if (!Array.isArray(r?.skipped)) return r as Record<string, unknown>;
    return { ...r, skipped: r.skipped.length, skippedByReason: groupSkipped(r.skipped) };
  };
  const RESERVED = ".w3proj/reserved-areas.json";
  type Reserved = KeepClear & { name: string };
  /** The reserved areas a file's text holds (null: no file, none reserved). One that is there but can't be read or isn't a
   *  list of areas throws: tools would build on what is reserved, and the next reserve_area write over it. */
  const reservedIn = async (read: Promise<string | null>): Promise<Reserved[]> => {
    let all: unknown;
    try {
      const text = await read;
      if (text === null) return [];
      all = JSON.parse(text);
    } catch (e) {
      throw new Error(`${RESERVED} can't be read (${errorText(e)}), so what is reserved can't be told. Nothing was changed.`);
    }
    const number = (n: unknown) => typeof n === "number" && Number.isFinite(n);
    const isArea = (r: unknown) => {
      const a = r as Partial<Record<string, unknown>> | null;
      if (!a || typeof a !== "object" || typeof a.name !== "string") return false;
      return Array.isArray(a.points) ? a.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(number)) && number(a.width) : [a.left, a.bottom, a.right, a.top].every(number);
    };
    if (!Array.isArray(all) || !all.every(isArea)) throw new Error(`${RESERVED} can't be read (it isn't a list of areas), so what is reserved can't be told. Nothing was changed.`);
    return all as Reserved[];
  };
  const readReserved = () => reservedIn(orNullIfMissing(w3.workspace.readText(RESERVED)));
  /** One change of the reserved areas, as an edit of the AI edit list: undo_last_edit takes it back. Whether it changed. */
  const editReserved = async (startedIn: string | null, title: string, change: (all: Reserved[]) => Reserved[]) => {
    requireMap(w3);
    const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
    return edits.edit(title, async (read) => {
      return [{ path: RESERVED, text: JSON.stringify(change(await reservedIn(read(RESERVED))), null, 2) }];
    }, undefined, startedIn);
  };
  /** The seed a tool was given, or a new one: the answer says it, so any result can be repeated. */
  const seedOf = (seed: unknown) => (typeof seed === "number" ? seed : Math.floor(Math.random() * 1e9));

  const add = (f: PlacedFile, handle: Pick<McpTerrainDoc, "terrain" | "objects">, id: string, x: number, y: number, player: number | undefined, asked: Dressing, vary: boolean, random: () => number = Math.random, startGold = DEFAULT_START_GOLD) => {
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
  const placedKindOf = (handle: Pick<McpTerrainDoc, "objects">, key: "units" | "doodads") => (entry: Placed) => {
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
    const texts = [area ? `Shows ${area.name ?? "the area"} (x ${area.left} to ${area.right}, y ${area.bottom} to ${area.top}), outlined, with north up.` : "", missingTextureNote(editor.missingTextures())].filter(Boolean);
    return texts.length ? [image, ...texts.map((text) => ({ type: "text", text }))] : image;
  };

  return [
    { dispose: stopForgetting },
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
    tool("replace_objects", async (args, _call, startedIn) => {
      const swaps = args.swaps as Record<string, string> | undefined;
      if (!swaps || typeof swaps !== "object" || !Object.keys(swaps).length) throw new Error("swaps must say what becomes what, like {\"LTlt\": \"FTtw\"}.");
      const area = await readArea(w3, args);
      let changed = 0;
      await editPlaced(startedIn, `Replace ${Object.keys(swaps).join(", ")}`, fileKey(args.kind ?? "doodads"), async (f) => {
        const handle = await terrainDoc();
        const look = (id: string) => handle.objects.type(id);
        for (const to of Object.values(swaps)) if (!look(to)) throw new Error(`"${to}" isn't an object type here. list_objects gives them.`);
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
    tool("new_map", async (args, _call, startedIn) => {
      const open = w3.workspace.project()?.root.replace(/[\\/]+$/, "") ?? null;
      const here = open?.includes("\\") || open?.includes("/") ? open.replace(/[\\/][^\\/]*$/, "") : null;
      const data = await loadTilesets(w3);
      const o = mapChoices(args, data, here);
      if (await w3.backend.invoke<boolean>("fs_exists", { path: o.dir })) throw new Error(`${o.dir} already exists. Give another name or folder.`);
      const [playableWidth, playableHeight] = playableOf(o.width, o.height, marginsOf(o));
      const plan = {
        name: o.name, folder: o.dir, width: o.width, height: o.height, playableWidth, playableHeight, tileset: o.tileset, baseTile: o.baseTile,
        cliffLevel: o.layer, water: o.water, hills: o.noise, script: o.lua ? "lua" : "jass", centred: o.centred === true,
      };
      if (args.dryRun === true) return plan;
      await askUser(`create the map "${o.name}" (${o.width} × ${o.height}) in ${o.dir} and switch to it?${open ? " The open project closes, and stays as it was saved." : ""}`, "Create map");
      // Looked at again where it makes the folder and where it closes the tabs: reading the game's files and making the
      // project take a while, and the user can go on editing.
      const still = () => { requireStill(startedIn); requireSaved(); };
      await w3.window.withProgress(`Creating ${o.name}…`, () => createMap(w3, o, {
        create: still,
        close: () => {
          try { still(); } catch (e) { throw new Error(`${(e as Error).message} The new map wasn't opened; its folder ${o.dir} was made already and holds an unfinished project: delete it, or take another name.`); }
        },
      }));
      return { ...plan, opened: w3.workspace.project()?.root ?? null };
    }),
    tool("set_tileset", async ({ tileset, replaceTiles, dryRun }, _call, startedIn) => {
      if (typeof tileset !== "string") throw new Error("tileset must be a letter; terrain_info lists them.");
      requireMap(w3);
      // A dry run only reads; the change itself is refused on a lost view (before and after the question).
      const doc = await terrainDoc("read");
      const sets = await doc.tilesets();
      const set = sets.find((s) => s.id === tileset);
      if (!set) throw new Error(`"${tileset}" isn't a tileset. They are: ${sets.map((s) => `${s.id} (${s.name})`).join(", ")}.`);
      const t = doc.terrain, oldId = t.tileset, old = sets.find((s) => s.id === oldId);
      const swap = replaceTiles !== false, before = [...t.groundTiles];
      const { tiles, kept } = swap ? swapTiles(before, old?.tiles ?? [], set.tiles) : { tiles: before, kept: [] };
      const plan = { tileset: set.id, name: set.name, tiles: before.map((from, i) => ({ from, to: tiles[i] })), keptFromOtherTilesets: kept };
      if (dryRun === true) return plan;
      refuseLostView(projectTerrain(w3));
      if (doc.locked) throw new Error(doc.locked);
      const stays = kept.length ? `, keeping ${kept.join(", ")}` : "";
      await withConsent(startedIn, `change the tileset from ${old?.name ?? oldId} to ${set.name}${swap ? `, replacing its ground tiles${stays}` : ""}?`, "Change tileset", "mcp.confirmTileset");
      const { handle } = await liveEditor();
      // An unreadable map info (war3map.w3i) refuses the change before the editor or any file is touched.
      const infoProblem = await mapDocProblem(w3, "war3map.w3i");
      if (infoProblem) throw new Error(`${infoProblem}. Nothing was changed.`);
      // Opening the editor and reading the info took a while again. Nothing is awaited from here to the change.
      requireStill(startedIn);
      requireSaved();
      const now = handle.terrain;
      if (now.tileset !== oldId || now.groundTiles.join() !== before.join()) throw new Error("Not changed: the map's tileset or ground tiles were changed meanwhile, so what was asked about no longer fits. Try again.");
      handle.setTileset(set.id);
      // The custom tiles flag follows the new list and tileset in both (see customTilesFlag), in the same undo step.
      if (swap) handle.replaceGroundTiles(tiles);
      await handle.setMapTileset(set.id);
      await w3.editors.saveAll();
      return { ...plan, groundTiles: handle.terrain.groundTiles };
    }),
    tool("clean_up_tiles", async ({ tiles, cliffs, replace, dryRun }, _call, startedIn) => {
      for (const [name, v] of [["tiles", tiles], ["cliffs", cliffs], ["dryRun", dryRun]] as const) {
        if (v !== undefined && typeof v !== "boolean") throw new Error(`${name} must be true or false.`);
      }
      if (replace !== undefined && (typeof replace !== "object" || replace === null || Array.isArray(replace) || !Object.values(replace).every((v) => typeof v === "string"))) {
        throw new Error("replace must name ground tiles, like {\"Lgrs\": \"Ldrt\"}: Lgrs goes, its corners and cliffs get Ldrt.");
      }
      requireMap(w3);
      const path = projectTerrain(w3);
      if (!path) throw new Error("This project has no war3map.w3e.");
      if (!isTerrainText(path)) throw new Error("This project keeps its terrain raw, so it can't be edited here.");
      // A dry run only reads; the change itself is refused on a lost view, read-only and with subterrains closed.
      const doc = await terrainDoc("read");
      // The game's cliff types: which ground tile each belongs to (the art fields aren't needed here).
      const types = new Map<string, CliffType>((await cliffKinds()).map((k) => [k.cliffID, { cliffID: k.cliffID, groundTile: k.groundTile, upperTile: k.upperTile, cliffModelDir: "", rampModelDir: "", texDir: "", texFile: "" }]));
      const own = new Map((await doc.tilesets().catch(() => [])).map((s) => [s.id, s.tiles] as const));
      const opts = { tiles: tiles !== false, cliffs: cliffs !== false, replace: new Map(Object.entries((replace ?? {}) as Record<string, string>)) };
      const plan = (t: Terrain) => cleanUpTiles(t, types, opts, own.get(t.tileset));
      // As saved: the change is made on the file (and refused while the editor has unsaved edits).
      if (dryRun === true) return { ...plan(parseW3e(w3eFromText(await w3.workspace.readText(path)))), dryRun: true };
      refuseLostView(path);
      if (doc.locked) throw new Error(doc.locked);
      if (doc.partial) throw new Error(PARTIAL_PALETTE);
      const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
      let done: TileCleanup | null = null, before: RebuildFrom | null = null;
      const changed = await edits.edit("Clean up ground tiles and cliff types", async (read) => {
        const text = await read(path);
        if (text === null) throw new Error("This project has no war3map.w3e.");
        const bytes = w3eFromText(text), terrain = parseW3e(bytes);
        done = plan(terrain);
        if (!done.removedTiles.length && !done.removedCliffTypes.length) return [];
        const doo = await read("map/war3map.doo.json");
        before = { terrain: parseW3e(bytes), doodads: doo === null ? [] : (placedDoc<{ doodads?: Placed[] }>("war3map.doo", doo).doodads ?? []) };
        // With the flag 0 the tileset's own list, and the cliffs' ground tiles, as the World Editor's save writes it.
        return [{ path, text: w3eToText(writeW3e(savedTerrain(terrain, own.get(terrain.tileset), cliffGroundInUse(terrain, types)))) }];
      }, async () => {
        // A replaced tile can change pathing (a tile's own flags) and the minimap's colours.
        const from = before;
        if (from) rebuildSoon(() => from);
      }, startedIn);
      return { ...done!, changed, undo: "undo_last_edit takes it back." };
    }),
    tool("resize_map", async ({ left, right, bottom, top, border, dryRun }, _call, startedIn) => {
      const side = (n: unknown) => (n === undefined ? 0 : n);
      const asked = [left, right, bottom, top].map(side) as Sides;
      if (!asked.every((n) => Number.isInteger(n))) throw new Error("left, right, bottom and top must be whole numbers of tiles.");
      if (border !== undefined && !(Array.isArray(border) && border.length === 4 && border.every((n) => Number.isInteger(n) && n >= 0))) throw new Error("border must be [left, right, bottom, top].");
      requireMap(w3);
      // A dry run only reads; the resize itself is refused on a lost view (before and after the question).
      const { handle, locked } = await liveEditor("read");
      const t = handle.terrain;
      const readInfo = () => readMapDocStrict<{ cameraComplements?: number[] }>(w3, "map/war3map.w3i.json");
      const info = await readInfo();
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
      const frame = (x: Terrain) => [x.width, x.height, x.offsetX, x.offsetY].join();
      const asOf = frame(t);
      const checkpointed = await withConsent(startedIn, `resize the map from ${t.width - 1} × ${t.height - 1} to ${width} × ${height}${removed ? `, removing ${removed} object${removed === 1 ? "" : "s"} outside it` : ""}? Undo Resize in Studio takes it back until Studio closes.`, "Resize map", "mcp.confirmResize");
      // The editor may have been closed or opened again meanwhile (the handle above is of the old one), the map resized or
      // more placed where it is cut.
      const { handle: current } = await liveEditor();
      const borderNow = (await readInfo())?.cameraComplements;
      const removedNow = await current.resizeRemovals(change, complements);
      requireStill(startedIn);
      requireSaved();
      refuseLostView(projectTerrain(w3));
      if (frame(current.terrain) !== asOf || borderNow?.join() !== info?.cameraComplements?.join() || removedNow > removed) {
        throw new Error("Not changed: the map was changed meanwhile, so what was asked about no longer fits. Try again.");
      }
      const done = await w3.window.withProgress("Changing the map size", () => current.resizeMap(change, complements));
      return { ...result, objectsRemoved: done.removed, undo: `undo_last_edit doesn't cover this. The user can take the resize back with Undo Resize (or Ctrl+Z in the terrain editor) until Studio closes; ${checkpointed ? "the checkpoint just made stays." : "no checkpoint was made: the Checkpoints extension is off."}` };
    }),
    w3.mcp.registerTool("check_path", async ({ from, to, unitSize, movement }) => {
      await refusePartial("check_path");
      if (movement !== undefined && movement !== "walk" && movement !== "float") throw new Error('movement must be "walk" or "float".');
      const [start, goal] = [await readPlace(from, "from"), await readPlace(to, "to")];
      const size = typeof unitSize === "number" && unitSize >= 0 ? unitSize : DEFAULT_UNIT_SIZE;
      const handle = await terrainDoc("read");
      return pathReport(walkSource(handle), start, goal, size, movement ?? "walk");
    }),
    w3.mcp.registerTool("check_route", async ({ points, unitSize, corridorWidth }) => {
      pointsOf(points);
      await refusePartial("check_route");
      const handle = await terrainDoc("read");
      const size = typeof unitSize === "number" && unitSize >= 0 ? unitSize : DEFAULT_UNIT_SIZE, wide = typeof corridorWidth === "number" && corridorWidth > 0 ? corridorWidth : 400;
      return withNeighbour(handle, checkRoute(await walkGrid(handle), points as [number, number][], size, wide));
    }),
    w3.mcp.registerTool("find_pockets", async (args) => {
      await refusePartial("find_pockets");
      const handle = await terrainDoc("read");
      const grid = await walkGrid(handle), bounds = await playable().catch(() => null);
      // What's past the playable part isn't ground anyone walks on.
      if (bounds) for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
        if (!inArea(grid.offsetX + (x + 0.5) * 32, grid.offsetY + (y + 0.5) * 32, bounds)) grid.blocked[y * grid.width + x] = 1;
      }
      const size = typeof args.unitSize === "number" && args.unitSize >= 0 ? args.unitSize : DEFAULT_UNIT_SIZE;
      // Gaps between canopy trees are walkable cells no unit can use: a pocket holds a free square of minWidth (default 128).
      const found = findPockets(grid, size, await readArea(w3, args), typeof args.smallest === "number" ? args.smallest : 16, typeof args.minWidth === "number" && args.minWidth >= 0 ? args.minWidth : 128);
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
    tool("reserve_area", async (args, _call, startedIn) => {
      const { name } = args;
      if (typeof name !== "string" || !name.trim()) throw new Error("reserve_area needs a name.");
      checkMirror(args.mirror);
      const [place] = await readKeepClear([args]);
      const own = name.trim(), twinName = `${own} (twin)`;
      // The twin: the place turned 180° around the map's middle, kept as its own area, by the name and " (twin)".
      const twin = mirrorOn(args.mirror) ? twinKeep(place, mirrorArea(args.mirror, wholeMap(await terrainDoc("read")))) : null;
      // A place that is its own twin (centred on the map) is kept once.
      const same = twin !== null && JSON.stringify(twin) === JSON.stringify(place);
      const changed = await editReserved(startedIn, `Reserve "${own}"`, (all) => [
        ...all.filter((r) => r.name !== own && (!twin || r.name !== twinName)),
        { ...place, name: own },
        ...(twin && !same ? [{ ...twin, name: twinName }] : []),
      ]);
      const said = twin && !same ? `"${own}" and its twin "${twinName}"` : `"${own}"`;
      return changed ? `${said} stay${twin && !same ? "" : "s"} free from now on.` : `${said} ${twin && !same ? "were" : "was"} reserved like this already.`;
    }),
    tool("release_area", async ({ name }, _call, startedIn) => {
      await editReserved(startedIn, `Release "${String(name)}"`, (all) => {
        const rest = all.filter((r) => r.name !== name);
        if (rest.length === all.length) throw new Error(`No area is reserved as "${String(name)}".`);
        return rest;
      });
      return `Released "${String(name)}".`;
    }),
    w3.mcp.registerTool("list_reserved_areas", readReserved),
    tool("fill_rows", async (args, call, startedIn) => {
      const { id, spacingX, spacingY, jitter, facing } = args;
      if (typeof spacingX !== "number" || typeof spacingY !== "number" || spacingX <= 0 || spacingY <= 0) throw new Error("spacingX and spacingY must be above 0.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("fill_rows needs a region, or left, bottom, right and top.");
      const seed = seedOf(args.seed);
      if (args.inWater !== undefined && typeof args.inWater !== "boolean") throw new Error("inWater must be true or false.");
      const rows = rowSpots(area, spacingX, spacingY, givenNumber("jitter", jitter, { min: 0, max: Infinity, fallback: 0 }), seededRandom(seed));
      let wet = 0;
      const objects = async () => {
        const keep = await readReserved();
        const free = rows.filter((s) => !isKeptClear(s.x, s.y, keep));
        // Spots on water (all four corners of the tile under them) are left out and counted, unless inWater asks for them.
        const ground = (await terrainDoc("read")).terrain;
        const split = args.inWater === true ? { dry: free, wet: 0 } : splitWater(free, (x, y) => groundKind(ground, x, y) === "water");
        wet = split.wet;
        if (!split.dry.length && wet) throw new Error(`Nothing was placed: all ${wet} spots are in water (inWater: true places them there).`);
        return split.dry.map((s) => ({ id, x: s.x, y: s.y, ...(facing !== undefined ? { facing } : {}) }));
      };
      const report = briefSkips(await placeObjects({ kind: args.kind, ignoreRoom: args.ignoreRoom, seed, mirror: args.mirror }, call, startedIn, { title: `Place rows of ${String(id)}`, objects }));
      return { seed, ...report, skippedInWater: wet };
    }),
    tool("fill_forest", async (args, _call, startedIn) => {
      const ids = args.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === "string" && i.length === 4)) throw new Error("ids must list tree types of four characters, like LTlt. list_objects with trees gives the tileset's.");
      await refusePartial("fill_forest");
      const thinning = thinningOf(args.targetCount, args.thin);
      if (args.mix !== undefined && args.mix !== "per-tree" && args.mix !== "clumps") throw new Error('mix must be "per-tree" or "clumps".');
      const clumped = args.mix === "clumps";
      if (args.clumpSize !== undefined && !clumped) throw new Error('clumpSize is for mix "clumps".');
      const clumpSize = givenNumber("clumpSize", args.clumpSize, { min: 256, max: 4096, fallback: 768 });
      const waysWide = args.ways === 0 ? 0 : givenNumber("ways", args.ways, { min: 192, max: 2000, fallback: 448 });
      const limit = givenNumber("limit", args.limit, { min: 1, max: 20000, whole: true, fallback: 8000 });
      const avoid = await readKeepClear(args.avoid);
      const seed = seedOf(args.seed), random = seededRandom(seed);
      let placed = 0, noRoom = 0, thinnedFrom: number | null = null, plan: ReturnType<typeof forestPlan> | null = null;
      const counts = new Map<string, number>();
      const planted: { x: number; y: number; type: string }[] = [], clumpsUsed = new Set<number>();
      const report = () => ({
        ...(clumped ? { mix: "clumps", clumps: clumpsUsed.size, clumpSize } : {}),
        clustering: sameTypeShare(planted),
        ways: plan!.ways.map((w) => ({ from: w.from, to: w.to, length: w.length })),
        ...(plan!.unreached.length ? { unreached: plan!.unreached, unreachedNote: "No way on foot joins these reserved places to the others as the ground is (water or cliffs between): nothing was left free toward them. Build the crossing (set_ramp, set_water with mode shallow), reserve it, and fill again." } : {}),
        waysWide,
      });
      const fill = async (f: PlacedFile | null) => {
        const reserved = await readReserved();
        const keep = [...avoid, ...reserved];
        if (!keep.length) throw new Error("Nothing is reserved, so the whole map would become forest. Reserve the bases, mines, ways, clearings and shops first (reserve_area), then fill what is left.");
        const handle = await terrainDoc();
        const whole = wholeMap(handle), edge = await playable().catch(() => null), t = handle.terrain;
        const inside = (x: number, y: number) => (args.border === true || !edge || inArea(x, y, edge)) && !onBoundary(t, x, y);
        // The kept places by name, each by its middle: the ways run between these.
        const anchors = reserved.map((r) => ({ name: r.name, at: ("points" in r ? r.points[Math.floor(r.points.length / 2)] : [(r.left + r.right) / 2, (r.bottom + r.top) / 2]) as [number, number] }));
        const grid = await walkGrid(handle);
        // On a copy (see place_objects): a run that fails leaves the editor's map of what's taken as it was.
        const room = (await handle.objects.occupancy()).scratch();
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
          ...(mirrorOn(args.mirror) ? { twin: (x: number, y: number) => twinOf(x, y, mirrorArea(args.mirror, whole)) } : {}),
        });
        // Fewer trees than the land takes: a random part of the spots (a spot and its twin together with mirror).
        if (thinning.target !== undefined || thinning.keep !== undefined) {
          thinnedFrom = plan.spots.length;
          plan = { ...plan, spots: thinSpots(plan.spots, thinning, random, mirrorOn(args.mirror) ? (x, y) => twinOf(x, y, mirrorArea(args.mirror, whole)) : undefined) };
        }
        if (plan.spots.length > limit) throw new Error(`Nothing was planted: the forest would take ${plan.spots.length.toLocaleString("en-US")} trees, more than the limit of ${limit.toLocaleString("en-US")}. Reserve more, or raise limit (at most 20,000).`);
        // Clumps: each spot's type from the cell it lies in (forestfill.ts clumpTypes), the same for a seed.
        const byClump = clumped ? clumpTypes(plan.spots, types.length, clumpSize, seed) : null;
        for (const [n, asked] of plan.spots.entries()) {
          const { id, type } = types[byClump ? byClump.type[n] : Math.floor(random() * types.length)];
          const facing = type.fixedRot ?? random() * 360, angle = (facing * Math.PI) / 180;
          const spot = await handle.objects.placedSpot(type.kind, id, asked.x, asked.y, angle);
          if (!isBackdrop(type.kind, spot.x, spot.y, edge, whole) && !(await room.fits(type.kind, id, spot.x, spot.y, angle))) { noRoom++; continue; }
          placed++;
          counts.set(id, (counts.get(id) ?? 0) + 1);
          planted.push({ x: spot.x, y: spot.y, type: id });
          if (byClump) clumpsUsed.add(byClump.clump[n]);
          if (!f) continue;
          await room.mark(type.kind, id, spot.x, spot.y, angle);
          const entry = add(f, handle, id, spot.x, spot.y, undefined, { facing }, true, random);
          await handle.objects.settleDoodads([entry], { place: true, scale: true });
          markBackdrop(entry, entry.position[0], entry.position[1], edge);
        }
        if (!placed) throw new Error("There's no free ground left for forest: everything is reserved, kept as a way, or taken.");
      };
      if (args.dryRun === true) { await fill(null); return { wouldPlant: placed, ...(thinnedFrom !== null ? { spotsBeforeThinning: thinnedFrom } : {}), byType: Object.fromEntries(counts), spotsWithoutRoom: noRoom, ...report(), seed }; }
      await editPlaced(startedIn, `Fill the land with forest (${(ids as string[]).join(", ")})`, "doodads", fill);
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
    tool("make_pocket", async (args, call, startedIn) => {
      const { id, x, y } = args;
      if (typeof id !== "string" || id.length !== 4) throw new Error("id must be a tree type of four characters, like LTlt. list_objects gives the tileset's.");
      if (typeof x !== "number" || typeof y !== "number") throw new Error("make_pocket needs x and y: the middle of the clearing.");
      const radius = givenNumber("radius", args.radius, { min: 256, max: 1500, fallback: 448 });
      const opening = givenNumber("opening", args.opening, { min: 192, max: 1500, fallback: 384 });
      const rings = givenNumber("thickness", args.thickness, { min: 1, max: 6, whole: true, fallback: 2 });
      const handle = await terrainDoc("read");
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
      const report = briefSkips(await placeObjects({ kind: "doodads", objects, ignoreRoom: false, ignoreReserved: args.ignoreReserved, seed, mirror: args.mirror }, call, startedIn));
      return { clearing: { x, y, radius }, mouth: { direction: Math.round(((direction % 360) + 360) % 360), opening }, rings, spacing, seed, ...report };
    }),
    w3.mcp.registerTool("list_ground_tiles", async ({ filter }) => {
      const handle = await terrainDoc("read");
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
    tool("paint_path", async (args, _call, startedIn) => {
      const { tile, points, width, edge, flatten } = args;
      if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Ldrt. terrain_info lists them.");
      pointsOf(points);
      const known = (await loadTilesets(w3)).sets.flatMap((s) => s.tiles.map((t) => t.id));
      if (!known.includes(tile)) throw new Error(`"${tile}" isn't one of the game's ground tiles. terrain_info lists them.`);
      const across = givenNumber("width", width, { min: 0, max: Infinity, above: true, fallback: 256 });
      const fray = givenNumber("edge", edge, { min: 0, max: 1, fallback: 0.4 });
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      return { seed, ...await editGround(startedIn, `Paint a path of ${tile}`, withTwin(args.mirror, { points: points as [number, number][], width: across }, (t, line) => withCliffTypes(t, paintPath(t, line.points as [number, number][], across, groundSlot(t, tile, kinds, own.get(t.tileset)), fray, flatten === true, random), kinds))) };
    }),
    tool("paint_terrain", async (args, _call, startedIn) => {
      const known = new Set((await loadTilesets(w3)).sets.flatMap((s) => s.tiles.map((t) => t.id)));
      const patches = await forEachArea(args, eachArea(args, ["tile", "shape", "edge"]), async (a) => {
        const { tile } = a;
        if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Lgrs. terrain_info lists them.");
        const area = a.points === undefined ? await readArea(w3, a) : null;
        if (!area) throw new Error("paint_terrain needs a region, or left, bottom, right and top.");
        if (!known.has(tile)) throw new Error(`"${tile}" isn't one of the game's ground tiles. terrain_info lists them.`);
        return { tile, area, edge: givenNumber("edge", a.edge, { min: 0, max: 1, fallback: 0.3 }), shape: a.shape === "box" ? "box" as const : "ellipse" as const };
      });
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      const title = args.areas === undefined ? `Paint ${patches[0].tile} in ${patches[0].area.name ?? "an area"}` : `Paint ${patches.length} areas`;
      return { seed, ...await editGround(startedIn, title, inTurn(args, patches.map(({ tile, area, edge, shape }) =>
        withTwin(args.mirror, area, (t, a) => withCliffTypes(t, paintCorners(t, a, shape, groundSlot(t, tile, kinds, own.get(t.tileset)), edge, random), kinds))))) };
    }),
    tool("set_ground_grid", async (args, _call, startedIn) => {
      const { points, values } = gridPlaces(args);
      const tiles = [...new Set(values.filter((v) => typeof v === "string"))], levels = values.some((v) => typeof v === "number");
      await knownTiles(tiles.map((v) => [`legend's tile`, v]));
      if (args.cliffTile !== undefined && (typeof args.cliffTile !== "string" || !levels)) throw new Error("cliffTile must be a ground tile, like Lrok, and goes with cliff levels in the legend.");
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      // The twin's places in the same order (twinPlace turns a line point by point), so each keeps its value.
      return { seed, places: points.length, ...await editGround(startedIn, `Ground grid of ${(args.rows as string[]).length} rows`,
        withTwin(args.mirror, { points, width: 0 }, (t, at) => setGroundGrid(t, at.points, values, kinds, random, args.cliffTile as string | undefined, own.get(t.tileset))), levels) };
    }),
    tool("sculpt_terrain", async (args, _call, startedIn) => {
      const { mode, amount } = args;
      if (mode !== "raise" && mode !== "lower" && mode !== "flatten" && mode !== "smooth" && mode !== "roughen" && mode !== "noise" && mode !== "erode") throw new Error("mode must be raise, lower, flatten, smooth, roughen, noise or erode.");
      if (amount !== undefined && (typeof amount !== "number" || !Number.isFinite(amount))) throw new Error("amount must be a number.");
      if (typeof amount === "number" && mode !== "flatten" && (amount <= 0 || amount > 1000)) throw new Error("amount must be above 0, at most 1000.");
      // A polygon or path (points), a region or rectangle as a box or ellipse, else the whole playable map as a box.
      const given = shapeOf(args, await readArea(w3, args)), place = given ?? await wholePlayable();
      const whole = given ? {} : { area: place.kind === "box" ? place.area : null };
      const smooth = {
        strength: args.strength === undefined ? undefined : givenNumber("strength", args.strength, { min: 0, max: 1, fallback: 1 }),
        passes: args.passes === undefined ? undefined : givenNumber("passes", args.passes, { min: 1, max: mode === "erode" ? MAX_ERODE_PASSES : MAX_SMOOTH_PASSES, whole: true, fallback: 1 }),
      };
      if (mode !== "smooth" && (smooth.strength !== undefined || (smooth.passes !== undefined && mode !== "erode"))) throw new Error("strength and passes are for smooth (passes also for erode).");
      if (args.symmetric !== undefined && mode !== "roughen" && mode !== "noise") throw new Error("symmetric is for roughen and noise. The other modes take mirror, which gives both halves the same shape.");
      if (args.scale !== undefined && mode !== "noise") throw new Error("scale is for noise.");
      if (args.talus !== undefined && mode !== "erode") throw new Error("talus is for erode.");
      const measured = measuring();
      if (mode === "noise") {
        // Smooth noise: hills about `scale` corners wide, up to `amount` world units (default 24) up or down.
        const scale = givenNumber("scale", args.scale, { min: 1, max: 64, fallback: 6 }), seed = seedOf(args.seed);
        // symmetric: a corner and its twin get the same noise; as for roughen, it changes the twin place too.
        const symmetric = args.symmetric === true, about = symmetric && !mirrorOn(args.mirror) ? true : args.mirror;
        const noise = (t: Terrain, s: ToolShape) => noiseCorners(t, s, "ellipse", typeof amount === "number" ? amount : 24, seed, scale, symmetric ? about : undefined);
        const done = await editGround(startedIn, `Noise on ground in ${shapeName(place)}`, measured.change((t) => {
          // A shape that is its own twin (the whole map) has both halves in it: once is enough, twice would double the noise.
          const a = shapeBounds(place), b = twinPlace(a, t, about), itself = symmetric && place.kind !== "polygon" && place.kind !== "path" && a.left === b.left && a.bottom === b.bottom;
          return itself ? noise(t, place) : withTwinShape(about, place, noise)(t);
        }));
        return { seed, scale, ...done, ...measured.report(), ...whole };
      }
      if (mode === "erode") {
        // Thermal erosion: steps over `talus` world units (default 8) per corner are worn down, `passes` times (default 10).
        const passes = givenNumber("passes", args.passes, { min: 1, max: MAX_ERODE_PASSES, whole: true, fallback: 10 }), talus = givenNumber("talus", args.talus, { min: 0, max: 1000, fallback: 8 });
        if (amount !== undefined) throw new Error("amount isn't for erode: it wears down steps over talus.");
        const done = await editGround(startedIn, `Erode ground in ${shapeName(place)}`, measured.change(withTwinShape(args.mirror, place, (t, s) => erodeCorners(t, s, "ellipse", passes, talus))));
        return { passes, talus, ...done, ...measured.report(), ...whole };
      }
      if (mode === "roughen") {
        const seed = seedOf(args.seed), random = seededRandom(seed);
        // symmetric: both halves get the same bump at mirrored corners (the noise is of a place and the seed, so the twin's
        // call draws it alike); it also changes the twin place, as mirror does.
        const symmetric = args.symmetric === true;
        const done = await editGround(startedIn, `Roughen ground in ${shapeName(place)}`, measured.change(withTwinShape(symmetric && !mirrorOn(args.mirror) ? true : args.mirror, place, (t, s) => roughenCorners(t, s, "ellipse", typeof amount === "number" ? amount : 24, random, symmetric ? seed : undefined))));
        return { seed, ...done, ...measured.report(), ...whole };
      }
      if (args.hardEdge !== undefined && typeof args.hardEdge !== "boolean") throw new Error("hardEdge must be true or false.");
      const done = await editGround(startedIn, `${mode[0].toUpperCase()}${mode.slice(1)} ground in ${shapeName(place)}`, measured.change(withTwinShape(args.mirror, place, (t, s) => sculptCorners(t, s, "ellipse", mode, typeof amount === "number" ? amount : undefined, args.hardEdge === true, smooth))));
      return { ...done, ...measured.report(), ...whole };
    }),
    tool("export_height_map", async (args) => {
      const file = heightMapFile(args.path, "export_height_map");
      if (w3.workspace.files().some((f) => f.path.toLowerCase() === file.toLowerCase()) && args.overwrite !== true) throw new Error(`${file} exists: give overwrite true, or another path.`);
      if (args.cliffs !== undefined && typeof args.cliffs !== "boolean") throw new Error("cliffs must be true or false.");
      const shape = heightMapShape(args, await readArea(w3, args));
      const t = (await terrainDoc("read")).terrain;
      const place = shape ? placeOf(t, shapeCorners(t, shape).map((c) => c.i)) : wholePlace(t);
      if (!place) throw new Error("That shape has no corner in the map.");
      const { png, info } = await exportHeightMap(t, place, args.cliffs === true);
      await w3.workspace.writeBytes(file, png);
      return { path: file, width: info.width, height: info.height, lowest: info.min / 4, highest: info.max / 4, cliffs: info.cliffs, note: "Row 0 of the picture is the north. Black is the lowest height and white the highest; both are in the file, so import_height_map gives the same heights back." };
    }),
    tool("import_height_map", async (args, _call, startedIn) => {
      const file = heightMapFile(args.path, "import_height_map");
      if (args.mode !== undefined && args.mode !== "replace" && args.mode !== "add") throw new Error('mode must be "replace" or "add".');
      if (args.cliffs !== undefined && typeof args.cliffs !== "boolean") throw new Error("cliffs must be true or false.");
      const img = await readHeightMap(await w3.workspace.readBytes(file));
      const start = defaultRange(img);
      const min = givenNumber("min", args.min, { min: -100_000, max: 100_000, fallback: start.min }), max = givenNumber("max", args.max, { min: -100_000, max: 100_000, fallback: start.max });
      if (min > max) throw new Error("min is the height of black: it can't be above max.");
      const shape = heightMapShape(args, await readArea(w3, args));
      const options = { min, max, mode: args.mode === "add" ? "add" as const : "replace" as const, cliffs: args.cliffs ?? start.cliffs };
      let clamped = 0, place: HeightPlace | null = null;
      const measured = measuring();
      const done = await editGround(startedIn, `Import height map ${file}`, measured.change((t) => {
        place = shape ? placeOf(t, shapeCorners(t, shape).map((c) => c.i)) : wholePlace(t);
        if (!place) throw new Error("That shape has no corner in the map.");
        const r = importHeights(t, place, img, options);
        clamped = r.clamped;
        return r.changed;
      }));
      return { path: file, picture: `${img.width}x${img.height}, ${img.bits} bit${img.range ? ", with its own range" : ""}`, ...options, clamped, ...done, ...measured.report() };
    }),
    tool("make_terrace", async (args, _call, startedIn) => {
      const s = shapeOf(args, await readArea(w3, args));
      if (!s) throw new Error("make_terrace needs points (a polygon, or a path with a width), a region, or left, bottom, right and top.");
      if ((args.height === undefined) === (args.by === undefined)) throw new Error("Give height (the top's ground height) or by (up from the shape's mean ground, down below 0): one of them.");
      for (const k of ["height", "by"] as const) if (args[k] !== undefined && !(typeof args[k] === "number" && Number.isFinite(args[k]))) throw new Error(`${k} must be a number of world units.`);
      const slopeWidth = givenNumber("slopeWidth", args.slopeWidth, { min: 0, max: 4096, above: true, fallback: 256 });
      if (args.profile !== undefined && args.profile !== "linear" && args.profile !== "smooth") throw new Error("profile must be linear or smooth.");
      const profile = args.profile === "smooth" ? "smooth" as const : "linear" as const;
      checkMirror(args.mirror);
      const rampWidth = givenNumber("rampWidth", args.rampWidth, { min: 0, max: 4096, above: true, fallback: 256 });
      const ramps = bandsOf(args.ramps, "ramps", rampWidth);
      const rampLength = givenNumber("rampLength", args.rampLength, { min: slopeWidth, max: 8192, fallback: Math.max(3 * slopeWidth, 512) });
      const tiles = await knownTiles([["tile", args.tile], ["topTile", args.topTile]]);
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      const measured = measuring();
      const zero = (): TerraceCounts => ({ cornersRaised: 0, cornersLowered: 0, topCorners: 0, slopeCorners: 0, slopeCornersPainted: 0, topCornersPainted: 0, rampCorners: 0, rampsCut: 0, rampsAsked: 0 });
      let counts = zero(), top = 0;
      const done = await editGround(startedIn, `Terrace ${shapeName(s)}`, measured.change((t) => {
        counts = zero();
        const inside = shapeCorners(t, s).filter(({ i }) => !t.corners[i].boundary);
        if (!inside.length) throw new Error("That shape has no ground in the map.");
        top = typeof args.height === "number" ? args.height : inside.reduce((n, { i }) => n + groundHeight(t.corners[i]), 0) / inside.length + (args.by as number);
        const o = { height: top, slopeWidth, profile, ramps, rampLength };
        // The tiles join the map's list once, and only when painted.
        const slot = (tile: string | undefined) => { let at: number | undefined; return tile ? () => (at ??= groundSlot(t, tile, kinds, own.get(t.tileset))) : undefined; };
        const slots = { slope: slot(tiles.tile), top: slot(tiles.topTile) };
        const both = mirroredChange(args.mirror, t, () => makeTerrace(t, s, o, slots, random, counts), () => { const [ts, to] = twinTerrace(s, o, t, args.mirror); return makeTerrace(t, ts, to, slots, random, counts); });
        return tiles.tile || tiles.topTile ? withCliffTypes(t, both, kinds) : both;
      }));
      const missed = counts.rampsAsked - counts.rampsCut;
      return {
        seed, ...done, height: Math.round(top * 100) / 100, slopeWidth, rampLength, profile, ...counts, ...measured.report(),
        ...(missed > 0 ? { note: `${missed} of the ramps don't cross the slope, so none was cut there: a ramp's line must run from the top out past the slope's foot.` } : {}),
      };
    }),
    tool("paint_slopes", async (args, _call, startedIn) => {
      const tiles = await knownTiles([["tile", args.tile]]);
      if (!tiles.tile) throw new Error("tile must be four characters, like Lrok. terrain_info lists them.");
      if (typeof args.above !== "number") throw new Error(`above must be a slope: paint where the ground is steeper than this, in ${SLOPE_UNIT}.`);
      const above = givenNumber("above", args.above, { min: 0, max: 100_000, fallback: 0 });
      const below = args.below === undefined ? undefined : givenNumber("below", args.below, { min: above, max: Infinity, above: true, fallback: 0 });
      const s = shapeOf(args, await readArea(w3, args));
      const seed = seedOf(args.seed), random = seededRandom(seed);
      const kinds = await cliffKinds(), own = await ownGroundLists();
      let steep = 0;
      const paintIn = (t: Terrain, where: ToolShape | null) => {
        const r = paintSlopes(t, above, below, where, groundSlot(t, tiles.tile!, kinds, own.get(t.tileset)), random);
        steep += r.selected.length;
        return r.changed;
      };
      const done = await editGround(startedIn, `Paint ${tiles.tile} on slopes in ${s ? shapeName(s) : "the whole map"}`, (t) => {
        steep = 0;
        const changed = s ? withTwinShape(args.mirror, s, paintIn)(t) : paintIn(t, null);
        return withCliffTypes(t, changed, kinds);
      });
      return { seed, steepCorners: steep, ...done, above, ...(below !== undefined ? { below } : {}), slopeUnit: SLOPE_UNIT, ...(steep ? {} : { note: "No corner there is that steep: nothing was painted." }) };
    }),
    tool("line_rim_blockers", async (args, call, startedIn) => {
      if ((args.above === undefined) === (args.line === undefined)) throw new Error("Give above (line the top of the ground steeper than this) or line (points to line): one of them.");
      const above = args.above === undefined ? undefined : givenNumber("above", args.above, { min: 0, max: 100_000, fallback: 0 });
      const line = args.line === undefined ? null : pointList(args.line, 2, "line");
      if (args.closed !== undefined && (typeof args.closed !== "boolean" || !line)) throw new Error("closed is true or false, for line.");
      const s = shapeOf(args, await readArea(w3, args));
      if (s && line) throw new Error("A line goes where its points say: give no area with it.");
      const keepOpen = bandsOf(args.keepOpen, "keepOpen");
      const blocker = await groundBlocker();
      let plan: RimPlan = { spots: [], keptOpen: 0 };
      const objects = async () => {
        const t = (await terrainDoc("read")).terrain;
        plan = above !== undefined ? rimSpots(t, above, s, keepOpen) : rimLineSpots(t, line!, args.closed === true, keepOpen);
        if (!plan.spots.length) throw new Error(above !== undefined ? `Nothing was placed: no ground there is steeper than ${above} (${SLOPE_UNIT}).` : "Nothing was placed: the line has no corner on the map that isn't kept open.");
        if (plan.spots.length > 3000) throw new Error(`Nothing was placed: that is ${plan.spots.length} blockers, and 3000 is the most at once. Give a smaller area or a higher above.`);
        return plan.spots.map(([x, y]) => ({ id: blocker.id, x, y, facing: 0 }));
      };
      const report = briefSkips(await placeObjects({ kind: "doodads", ignoreRoom: args.ignoreRoom, ignoreReserved: args.ignoreReserved, dryRun: args.dryRun }, call, startedIn, { title: `Line a rim with ${blocker.id}`, objects }));
      return { blocker: { id: blocker.id, cells: `${blocker.cells} x ${blocker.cells}`, name: blocker.name }, spots: plan.spots.length, keptOpen: plan.keptOpen, ...report };
    }),
    tool("set_cliff_level", async (args, _call, startedIn) => {
      const steps = await forEachArea(args, eachArea(args, ["level", "by", "cliffTile", "shape"]), async (a) => {
        const { level, by, cliffTile } = a;
        if ((level === undefined) === (by === undefined)) throw new Error("Give level, or by: one of them.");
        for (const n of [level, by]) if (n !== undefined && !Number.isInteger(n)) throw new Error("level and by must be whole numbers.");
        if (cliffTile !== undefined && typeof cliffTile !== "string") throw new Error("cliffTile must be a ground tile, like Lrok.");
        const area = a.points === undefined ? await readArea(w3, a) : null;
        if (!area) throw new Error("set_cliff_level needs a region, or left, bottom, right and top.");
        return { area, cliffTile, shape: a.shape === "box" ? "box" as const : "ellipse" as const, target: { level: level as number | undefined, by: by as number | undefined } };
      });
      const kinds = await cliffKinds(), own = await ownGroundLists();
      const title = args.areas === undefined ? `Cliffs in ${steps[0].area.name ?? "an area"}` : `Cliffs in ${steps.length} areas`;
      return editGround(startedIn, title, inTurn(args, steps.map(({ area, cliffTile, shape, target }) =>
        withTwin(args.mirror, area, (t, a) => setCliffs(t, a, shape, target, kinds, cliffTile, own.get(t.tileset))))), true);
    }),
    tool("set_cliff_type", async (args, _call, startedIn) => {
      const { tile } = args;
      if (typeof tile !== "string" || tile.length !== 4) throw new Error("tile must be four characters, like Ldrt. list_ground_tiles marks those with a cliff.");
      const area = await readArea(w3, args);
      if (!area) throw new Error("set_cliff_type needs a region, or left, bottom, right and top.");
      const kinds = await cliffKinds(), own = await ownGroundLists();
      return editGround(startedIn, `Cliffs of ${tile} in ${area.name ?? "an area"}`, withTwin(args.mirror, area, (t, a) => setCliffType(t, a, args.shape === "box" ? "box" : "ellipse", tile, kinds, own.get(t.tileset))));
    }),
    tool("set_water", async (args, _call, startedIn) => {
      const waters = await forEachArea(args, eachArea(args, ["mode", "width", "surface", "shape"]), async (a) => {
        const { mode, points, width } = checkWaterArgs(a);
        const area = points ? null : await readArea(w3, a);
        if (!points && !area) throw new Error("set_water needs points, a region, or left, bottom, right and top.");
        return { mode, place: area ?? { points: points!, width }, where: area ? area.name ?? "an area" : "a line", shape: a.shape === "box" ? "box" as const : "ellipse" as const, surface: typeof a.surface === "number" ? a.surface : undefined };
      });
      const kinds = await cliffKinds(), { mode, where } = waters[0];
      const title = args.areas === undefined ? `${mode === "dry" ? "Dry out" : `${mode[0].toUpperCase()}${mode.slice(1)} water in`} ${where}` : `Water in ${waters.length} areas`;
      const change = inTurn(args, waters.map((w) => withTwin(args.mirror, w.place, (t, at) => setWater(t, at, w.shape, w.mode, kinds, w.surface))));
      let shore: ReturnType<typeof shoreReport> = {};
      // Spread changes no cliff level: no cliff models to plan again.
      const done = await editGround(startedIn, title, (t) => { const touched = change(t); shore = shoreReport(t, touched); return touched; }, waters.some((w) => w.mode !== "spread"));
      return { ...done, ...shore };
    }),
    tool("fill_basin", async (args, _call, startedIn) => {
      const [x, y] = await readPlace(args.at, "at");
      if (args.surface !== undefined && !(typeof args.surface === "number" && Number.isFinite(args.surface))) throw new Error("surface must be a number: the water's world height.");
      const depth = givenNumber("depth", args.depth, { min: 0, max: 2000, above: true, fallback: 64 });
      const limit = givenNumber("limit", args.limit, { min: 1, max: 1_000_000, whole: true, fallback: FILL_LIMIT });
      const opts = { surface: args.surface as number | undefined, depth, limit };
      return editGround(startedIn, "Fill a basin with water", withTwin(args.mirror, [x, y] as const, (t, [px, py]) => fillBasinAt(t, px, py, opts)));
    }),
    tool("water_level", async (args, _call, startedIn) => {
      const [x, y] = await readPlace(args.at, "at");
      if (typeof args.by !== "number" || !Number.isFinite(args.by) || args.by === 0) throw new Error("by must be a number of world units other than 0: up (positive) or down.");
      const by = args.by;
      const limit = givenNumber("limit", args.limit, { min: 1, max: 1_000_000, whole: true, fallback: FILL_LIMIT });
      return editGround(startedIn, `${by > 0 ? "Raise" : "Lower"} the water level`, withTwin(args.mirror, [x, y] as const, (t, [px, py]) => shiftWaterAt(t, px, py, by, limit)));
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
        const doc = await terrainDoc("read");
        if (doc.locked) throw new Error(doc.locked);
        // In the rebuilds' turn, which write the same files.
        await rebuilding.run(() => doc.derive());
      }
      if (parts.includes("shd")) await w3.commands.execute("w3.terrain.calculateShadows");
      if (parts.includes("script")) await w3.commands.execute("w3.script.generate", { quiet: true, force: args.force === true });
      const said = parts.map((p) => ({ wpm: "pathing", shd: "shadows", minimap: "the minimap", script: "the map script" })[p]);
      return `${said.join(", ")} rebuilt from the map as it is.${asked === undefined ? " Shadows only follow the edits that make them (parts: [\"shd\"] calculates them in whole)." : ""}`;
    }),
    tool("set_ramp", async ({ at, width, remove, mirror }, _call, startedIn) => {
      const [x, y] = await readPlace(at, "at");
      const wide = width === undefined ? 2 : width;
      if (!Number.isInteger(wide) || (wide as number) < 2 || (wide as number) > 16 || (wide as number) % 2) throw new Error("width must be an even number of tiles, from 2 to 16.");
      return editGround(startedIn, remove === true ? "Remove a ramp" : "Build a ramp", withTwin(mirror, [x, y] as const, (t, [px, py]) => setRamp(t, px, py, wide as number, remove === true)));
    }),
    w3.mcp.registerTool("check_melee", async ({ unitSize, summary, narrowPaths }) => {
      if (narrowPaths !== undefined && typeof narrowPaths !== "boolean") throw new Error("narrowPaths must be true or false.");
      const problems = await w3.services.get<ProblemsService>(PROBLEMS_SERVICE).catch(() => null);
      const refused = await problems?.meleeRefusal();
      if (refused) throw new Error(`check_melee: ${refused}`);
      await refusePartial("check_melee");
      const handle = await terrainDoc("read");
      if (summary !== undefined && summary !== "full" && summary !== "findings" && summary !== "changes") throw new Error(`summary must be "full", "findings" or "changes".`);
      const root = w3.workspace.project()?.root ?? "";
      const report = await meleeReport(w3, walkSource(handle), typeof unitSize === "number" && unitSize > 0 ? unitSize : DEFAULT_UNIT_SIZE);
      // Every run is what the next "changes" compares with, whatever its own summary; only for the project it was of.
      const before = lastMelee?.root === root ? lastMelee.findings : null;
      if (w3.workspace.project()?.root === root) lastMelee = { root, findings: report.findings };
      const view = meleeView(report, summary, before);
      if (!narrowPaths) return view;
      const { strips } = narrowStrips(await walkGrid(handle));
      // A line each: position and size as text.
      return { ...view, narrowPaths: strips.slice(0, 500).map((s) => `${s.at[0]}, ${s.at[1]} (${s.cells} cells)`), ...(strips.length > 500 ? { moreNarrowPaths: strips.length - 500 } : {}) };
    }),
    w3.mcp.registerTool("find_spots", async (given) => {
      const { kind, count, mirror } = await withMirrorCentre(given);
      if (kind !== "camp" && kind !== "expansion") throw new Error("kind must be camp or expansion.");
      await refusePartial("find_spots");
      const f = await meleeFacts(32);
      const starts = f.units.filter((u) => u.id === "sloc").map((u) => [u.x, u.y] as [number, number]);
      if (!starts.length) throw new Error("Place the start locations (sloc) first: spots go by them.");
      const pathing = await f.handle.pathing(), t = f.handle.terrain;
      const combined = new Uint16Array(f.grid.width * f.grid.height);
      for (const field of f.widest) for (let i = 0; i < combined.length; i++) combined[i] = Math.max(combined[i], field[i]);
      return findSpots(kind, {
        grid: f.grid, widest: combined, starts, whole: mirrorArea(mirror, wholeMap(f.handle)), ...(mirror instanceof MirrorAbout ? { within: mirror.area } : {}), levelAt: f.levelAt,
        mines: f.units.filter((u) => u.id === "ngol").map((u) => [u.x, u.y] as [number, number]),
        camps: campsOf(f.units, { level: f.levels }).map((c) => c.centre),
        routes: f.routes.flatMap((r) => (r.points ? [r.points] : [])),
        noBuild: (x, y) => ((pathing.cells[Math.floor((y - t.offsetY) / 32) * pathing.width + Math.floor((x - t.offsetX) / 32)] ?? NO_BUILD) & NO_BUILD) !== 0,
      }, givenNumber("count", count, { min: 1, max: 30, whole: true, fallback: 12 }), mirrorOn(mirror));
    }),
    w3.mcp.registerTool("explain_open_ground", async (args) => {
      await refusePartial("explain_open_ground");
      const handle = await terrainDoc("read");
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
      if (args.heights !== undefined && typeof args.heights !== "boolean" && args.heights !== "summary") throw new Error('heights must be true (rows of heights) or "summary".');
      const doc = await terrainDoc("read");
      const t = doc.terrain;
      const whole = { left: t.offsetX, bottom: t.offsetY, right: t.offsetX + (t.width - 1) * 128, top: t.offsetY + (t.height - 1) * 128 };
      // The game's pathing file leaves out trees and other destructables: what stands there counts.
      const [pathing, room, sets] = await Promise.all([doc.pathing(), doc.objects.occupancy(), doc.tilesets()]);
      const cells = pathing.cells.map((c, i) => (room.blocked[i] ? c | NO_WALK : c));
      const area = (await readArea(w3, args)) ?? whole;
      const tiles = sets.find((s) => s.id === t.tileset)?.tiles ?? [];
      const bounds = await playable().catch(() => null);
      const past = bounds && beyondPlayable(area, bounds);
      // The tiles as drawn: with the flag 0 by the tileset's own list, not the file's (drawnGroundTiles).
      const inMap = [...new Set(drawnGroundTiles(t, tiles))];
      return {
        ...terrainSummary(t, { ...pathing, cells }, area, tiles),
        ...(bounds ? { playable: bounds } : {}), ...(past ? { warning: past } : {}),
        tilesInMap: inMap, otherTilesOfTheTileset: tiles.filter((id) => !inMap.includes(id)),
        tilesets: sets.map((s) => ({ id: s.id, name: s.name })),
        // A row is one line of text: a list of numbers would take a line each.
        ...(args.heights === true ? { heights: (({ rows, ...grid }) => ({ ...grid, rows: rows.map((r) => r.join(" ")) }))(heightGrid(t, area)) } : args.heights === "summary" ? { heights: heightSummary(t, area) } : {}),
      };
    }),
    w3.mcp.registerTool("describe_style", describeStyleTool(w3, terrainDoc, walkSource)),
    w3.mcp.registerTool("list_drops", async ({ onlyMarked }) => {
      if (onlyMarked !== undefined && typeof onlyMarked !== "boolean") throw new Error("onlyMarked must be true or false.");
      const root = w3.workspace.project()?.root;
      await liveEditor("read");
      const src = host.dropSource?.() ?? null;
      if (!src || w3.workspace.project()?.root !== root) throw new Error("list_drops: the project's terrain editor holds no placed objects whose drops can be read (is the map's unit file readable?).");
      const { overview: ov } = await loadOverview(w3, src);
      const rows = onlyMarked ? ov.rows.filter((r) => r.marks.length) : ov.rows;
      return {
        melee: ov.melee, rulesApplied: ov.marked ? ov.rules : [], total: ov.total, notes: ov.notes,
        groups: onlyMarked ? ov.groups.filter((g) => g.marks.length) : ov.groups,
        rows: rows.map(({ key, ...r }) => r),
        note: "Rows of one creep camp share its group; chances are percent; random items read \"any <class> level <n>\". Expected gold counts items whose cost is known (a random item at the mean cost of the items it can be).",
      };
    }),
    w3.mcp.registerTool("fairness_report", async (args) => {
      await refusePartial("fairness_report");
      return fairnessTool(w3, terrainDoc, walkSource, () => fairnessSettings(w3))(args);
    }),
    tool("place_line", async ({ kind, id, from, to, spacing, facingOffset, ignoreRoom, ignoreReserved, dryRun, mirror }, call, startedIn) => {
      if (typeof id !== "string" || id.length !== 4) throw new Error("id must be four characters, like LTlt.");
      const [start, end] = [await readPlace(from, "from"), await readPlace(to, "to")];
      const handle = await terrainDoc();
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
      const report = await placeObjects({ kind, objects, ignoreRoom, ignoreReserved, dryRun, ownPieces: step, mirror }, call, startedIn);
      return { spacing: step, facingOffset: turn, ...report };
    }),
    tool("place_objects", placeWith(async ({ kind, objects, ignoreRoom, ignoreReserved, nearest, seed, ownPieces, mirror, overlap }, call) => {
      if (overlap !== undefined && overlap !== "skip" && overlap !== "allow") throw new Error('overlap must be "skip" or "allow".');
      if (!Array.isArray(objects) || !objects.length || objects.length > 3000) throw new Error("objects must list 1 to 3000 things to place.");
      const wanted = objects as ({ id: unknown; x: unknown; y: unknown; player?: unknown; facing?: number; scale?: number; variation?: number; properties?: unknown } & UnitChoices)[];
      const { root } = requireMap(w3);
      const handle = await terrainDoc();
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
      const why = async (x: number, y: number, what: { kind: string; id: string }, reaches: () => ReturnType<TerrainOccupancy["blockedBy"]>) =>
        whyNoRoom(handle.terrain, pathing, nearestObject(handle.objects.list(), [x, y]), x, y, what, await reaches());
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
      /** What was placed (a dry run: would be), for the note on types without a model. */
      const went: { id: string; variation?: number; position: number[] }[] = [];
      /** The types among them a graphics mode of the map has no model of, as the Problems view says it: they stand there
       *  unseen. Only a note: without the Problems service, or when it can't tell, there is none. */
      const invisible = async () => {
        const problems = went.length ? await w3.services.get<ProblemsService>(PROBLEMS_SERVICE).catch(() => null) : null;
        const messages = await problems?.invisibleModels(key, went).catch(() => []) ?? [];
        return messages.length ? { invisibleModels: messages } : {};
      };
      /** Works out what fits; `place` then puts it there. A dry run marks what it finds on a copy of the
       *  editor's map of what's taken, so it refuses the same overlaps among its own objects a real run does. */
      const plan = async (place: ((o: typeof wanted[number], i: number, x: number, y: number, facing: number) => Promise<void>) | null) => {
        skipped.length = shifted.length = went.length = 0;
        builtOn.clear();
        warned.length = warnedCount = 0;
        // A real run marks a copy too: the editor's map is dropped once the edit lands, and one refused after some
        // objects were marked (a property they can't have) must leave no footprints behind for the next call.
        const room = ignoreRoom === true ? null : (await handle.objects.occupancy()).scratch();
        // overlap "allow": a doodad is checked against the ground, units, buildings and destructables, not against other
        // doodads (the World Editor's Shift-place and paste do the same), and leaves no footprint for the next one.
        const roomLoose = overlap === "allow" && key === "doodads" && room ? (await handle.objects.occupancy({ withoutDoodads: true })).scratch() : null;
        const roomOf = (k: string) => (roomLoose && k === "w3d" ? roomLoose : room);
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
          const fitsAt = (px: number, py: number, ang: number) => fitsSnapped(snap, (sx, sy) => roomOf(kindOf)!.fits(kindOf, id, sx, sy, ang), px, py);
          const inTheWay = async (px: number, py: number, ang: number) => roomOf(kindOf)?.blockedBy(kindOf, id, ...await snap(px, py), ang) ?? null;
          const area = keptOff(x, y);
          if (area || (room && !joins && !isBackdrop(kindOf, x, y, edge, whole) && !(await fitsAt(x, y, angle)))) {
            spot = null;
            if (nearest === true) {
              for (const s of spotsAround(x, y)) if (!keptOff(s[0], s[1]) && (!room || await fitsAt(s[0], s[1], angle))) { spot = s; break; }
            }
            if (!spot) {
              skipped.push({ index: i, id, x, y, reason: area ? `it's on the reserved area "${area.name}" (ignoreReserved: true places it there anyway)`
                : edge && !inArea(x, y, edge) ? "units and items can't stand outside the playable map" : await why(x, y, { kind: kindOf, id }, () => inTheWay(x, y, angle)) });
              continue;
            }
            shifted.push({ index: i, id, from: [x, y], to: spot });
          }
          // The twin of where it lands, not of the place asked for: half way between two places of its grid both would be
          // rounded the same way, and the twin came to stand (or found no room) a step beside the mirrored place.
          const lands = mirrorOn(mirror) ? await snap(spot[0], spot[1]) : null, twin = lands ? twinOf(lands[0], lands[1], mirrorArea(mirror, whole)) : null;
          // With mirrorCentre playable a twin outside the playable area is skipped (never written off the area).
          if (twin && !twinMayLand(mirror, whole, twin[0], twin[1])) {
            skipped.push({ index: i, id, x, y, reason: `its twin at ${Math.round(twin[0])}, ${Math.round(twin[1])} is outside the playable area` });
            continue;
          }
          const paired = twin && Math.hypot(twin[0] - spot[0], twin[1] - spot[1]) > 16;
          const twinFacing = type.fixedRot ?? (facing + 180) % 360, twinAngle = (twinFacing * Math.PI) / 180;
          const twinArea = twin && paired ? keptOff(twin[0], twin[1]) : undefined;
          if (twin && twinArea) {
            skipped.push({ index: i, id, x, y, reason: `its twin at ${Math.round(twin[0])}, ${Math.round(twin[1])} is on the reserved area "${twinArea.name}" (ignoreReserved: true places both anyway)` });
            continue;
          }
          if (paired && room && !isBackdrop(kindOf, twin[0], twin[1], edge, whole) && !(await fitsAt(twin[0], twin[1], twinAngle))) {
            skipped.push({ index: i, id, x, y, reason: `its twin at ${Math.round(twin[0])}, ${Math.round(twin[1])} has no room: ${await why(twin[0], twin[1], { kind: kindOf, id }, () => inTheWay(twin[0], twin[1], twinAngle))}` });
            continue;
          }
          await place?.(o, i, spot[0], spot[1], facing);
          noteReserved(spot[0], spot[1]);
          warnReserved(id, spot[0], spot[1]);
          if (paired) { noteReserved(twin[0], twin[1]); warnReserved(id, twin[0], twin[1]); }
          // A line's pieces touch each other on purpose.
          const marks = ownPieces === undefined && !(roomLoose && kindOf === "w3d");
          if (marks) await room?.mark(kindOf, id, ...await snap(spot[0], spot[1]), angle);
          if (paired) {
            await place?.(o, i, twin[0], twin[1], twinFacing);
            if (marks) await room?.mark(kindOf, id, ...await snap(twin[0], twin[1]), twinAngle);
          }
          placed += paired ? 2 : 1;
          if (!place) for (const at of paired ? [spot, twin] : [spot]) went.push({ id, variation: o.variation, position: [...at] });
        }
        return placed;
      };
      let placed = 0;
      const dry = async () => ({ wouldPlace: await plan(null), shifted, skipped: skipped.length, skippedByReason: groupSkipped(skipped, 3, SKIPPED_INDEXES), ...onReserved(), ...await invisible() });
      const put = async (f: PlacedFile) => {
        // The gold new units get, as the palette's (a map whose ability data can't be read: the game's).
        const startGold = key === "units" ? await loadStartGold(w3).catch(() => DEFAULT_START_GOLD) : DEFAULT_START_GOLD;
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
          went.push(entry);
        });
        if (!placed) throw new Error(`Nothing was placed: ${JSON.stringify(groupSkipped(skipped))}`);
      };
      return { key, dry, put, answer: async () => ({ placed, shifted, skipped: skipped.length, skippedByReason: groupSkipped(skipped, 3, SKIPPED_INDEXES), ...onReserved(), ...await invisible() }) };
    })),
    tool("scatter_objects", async (args, _call, startedIn) => {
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
      const avoid = await readKeepClear(args.avoid);
      const seed = seedOf(args.seed), random = seededRandom(seed);
      /** The map as it is in the tool's turn (editPlaced). */
      const readMap = async () => {
        const reserved = await readReserved();
        const handle = await terrainDoc();
        const files = new Set((ids as string[]).map((i) => fileOfType(handle, i, args.kind)).filter(Boolean));
        if (files.size > 1) throw new Error("ids mixes units and doodads: scatter each in its own call.");
        return { handle, reserved, edge: await playable().catch(() => null), whole: wholeMap(handle), key: [...files][0] ?? fileKey(args.kind ?? "doodads") };
      };
      let map: Awaited<ReturnType<typeof readMap>>;
      const counts = new Map<string, number>();
      let noRoom = 0, keptClear = 0, twinOutside = 0, capped = false;
      // Where each went, for the warnings about reserved places (ignoreReserved).
      const put: { id: string; x: number; y: number }[] = [];
      // With a null file nothing is placed: the same spots are found and counted (dryRun).
      const run = async (f: PlacedFile | null) => {
        const { handle, edge, whole } = map, keep = [...avoid, ...(args.ignoreReserved === true ? [] : map.reserved)];
        // On a copy (see place_objects): a run that fails leaves the editor's map of what's taken as it was.
        const room = (await handle.objects.occupancy()).scratch();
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
        for (const asked of scatterSpots(area, spacing, free || args.shape === "box" ? "box" : "ellipse", random, wholeMap(handle))) {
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
          const twin = mirrorOn(args.mirror) ? twinOf(spot.x, spot.y, mirrorArea(args.mirror, whole)) : null;
          const twinFacing = type.fixedRot ?? (facing + 180) % 360, twinAngle = (twinFacing * Math.PI) / 180;
          if (twin) {
            if (!twinMayLand(args.mirror, whole, twin[0], twin[1])) { twinOutside++; continue; }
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
      const read = async () => { map = await readMap(); return map.key; };
      if (args.dryRun === true) { await read(); await run(null); }
      else await editPlaced(startedIn, `Scatter ${(ids as string[]).join(", ")} in ${area.name ?? "an area"}`, read, run);
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      const onReserved = args.ignoreReserved === true && map!.key === "doodads" ? reservedWarnings(put, map!.reserved) : { count: 0, warnings: [] };
      return {
        ...(args.dryRun === true ? { wouldPlace: total, note: "dryRun: nothing was placed." } : { placed: total }), ...(capped ? { reachedLimit: limit } : {}),
        ...(onReserved.count ? { warnings: onReserved.warnings, warningCount: onReserved.count } : {}), byType: Object.fromEntries(counts), spotsWithoutRoom: noRoom, spotsKeptClear: keptClear, ...(twinOutside ? { spotsTwinOutsidePlayable: twinOutside } : {}),
        ...(grounds ? { spotsOnOtherGround: wrongGround } : {}),
        seed, area,
      };
    }),
    tool("move_object", async ({ kind, index, id, x, y, facing, scale }, _call, startedIn) => {
      if (typeof x !== "number" || typeof y !== "number") throw new Error("x and y must be numbers.");
      if (!Number.isInteger(index)) throw new Error("index must be the object's number from list_placed.");
      const key = fileKey(kind);
      let at: number[] = [x, y];
      await editPlaced(startedIn, `Move ${String(id)}`, key, async (f) => {
        const handle = await terrainDoc();
        // A place off the map, a facing or scale that isn't a number: refused, nothing moved (values.ts).
        const why = placedValueProblem({ x, y, facing: facing as number | undefined, scale: scale === undefined ? undefined : [scale as number] }, wholeMap(handle));
        if (why) throw new Error(`Not moved: ${why}`);
        // A building, a gold mine and a start location go on their grid, as the World Editor moves them (placement.ts
        // unitGridCells).
        const [gx, gy] = key === "units" ? await handle.objects.buildingSpot(String(id), x, y) : [x, y];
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
    tool("remove_objects", async (args, _call, startedIn) => {
      const { items, player } = args;
      const ids = removeIds(args.id, args.ids), filter = removeFilterOf(args.filter);
      checkMirror(args.mirror);
      if (player !== undefined && typeof player !== "number") throw new Error("player must be a number, from 1.");
      // A rectangle is a box here unless shape says otherwise; points make a polygon or a path (shapes.ts).
      const shape = shapeOf({ shape: args.shape ?? (args.points === undefined ? "box" : undefined), points: args.points, width: args.width }, await readArea(w3, args));
      const area = shape ? { ...shapeBounds(shape), ...(shape.kind === "box" || shape.kind === "ellipse" ? { name: shape.area.name } : {}) } : null;
      const contains = shape && shape.kind !== "box" ? (x: number, y: number) => inShape(shape, x, y) : undefined;
      const listed = Array.isArray(items) ? items as { index: number; id: string }[] : null;
      if (!listed && !area && !ids && typeof player !== "number" && !filter) throw new Error("Say what to remove: items, or an area (a region, a rectangle or points), id, ids, filter or player.");
      if (listed && (args.ids !== undefined || filter || mirrorOn(args.mirror))) throw new Error("items lists exactly what to remove: don't add ids, filter or mirror to it.");
      if (mirrorOn(args.mirror) && !area) throw new Error("mirror needs an area (a region, left, bottom, right and top, or points): the twin of that area is cleared too.");
      // A filter is about destructables and doodads: that file unless the call says units.
      const key = filter && args.kind === undefined ? "doodads" as const : fileKey(args.kind);
      if (filter && key !== "doodads") throw new Error(`filter ${filter} is for destructables and doodads: kind must be doodads.`);
      const needsEditor = !!filter || mirrorOn(args.mirror);
      const handle = needsEditor ? await terrainDoc("read") : null;
      const whole = mirrorOn(args.mirror) && handle ? mirrorArea(args.mirror, wholeMap(handle)) : null;
      // Which ids are trees: the game's table says (targType), as the melee tools read it.
      const treeIds = filter === "trees" ? new Set(parseSlk(await w3.game.readText("Units\\DestructableData.slk")).filter((r) => r.targType === "tree").map((r) => r.DestructableID)) : null;
      let removed = 0, here = 0, there = 0;
      await editPlaced(startedIn, `Remove objects${area?.name ? ` in ${area.name}` : ""}`, key, async (f) => {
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
          const picked = selectRemovals(f.list as (Placed & { player?: number })[], { ids, player: typeof player === "number" ? player : undefined, area, whole, matches, contains });
          for (const e of picked.gone) gone.add(e);
          here = picked.here;
          there = picked.there;
        }
        if (!gone.size) throw new Error("Nothing matches that.");
        removed = gone.size;
        f.list.splice(0, f.list.length, ...f.list.filter((e) => !gone.has(e)));
      });
      return { removed, ...(mirrorOn(args.mirror) ? { inArea: here, inTwin: there } : {}) };
    }),
    // The terrain editor's Properties panel for AI tools: the same fields per type, the same checks, all or nothing.
    tool("set_object_properties", async ({ kind, items, properties }, _call, startedIn) => {
      if (!Array.isArray(items) || !items.length || items.length > 3000) throw new Error("items must list 1 to 3000 objects by index and id (list_placed gives them).");
      if (!properties || typeof properties !== "object" || Array.isArray(properties)) throw new Error("properties must be an object, like { hp: 50 }.");
      const listed = items as { index: unknown; id: unknown }[];
      for (const [i, it] of listed.entries()) if (!Number.isInteger(it?.index) || typeof it?.id !== "string") throw new Error(`items[${i}] needs an index and an id.`);
      const key = fileKey(kind);
      const { root } = requireMap(w3);
      const handle = await terrainDoc();
      const { lists, ctx } = await propLists();
      const changes = propChangesOf(properties as Record<string, unknown>, lists.regions, lists.groups);
      if (!changes.length) throw new Error("properties names nothing to change.");
      const data = await loadFactsData(w3);
      // The types, regions and tables were read from this project: another one opened meanwhile isn't changed by them.
      if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was changed.");
      const kindOf = placedKindOf(handle, key);
      let changed = 0;
      await editPlaced(startedIn, `Set properties of ${listed.length} object${listed.length === 1 ? "" : "s"}`, key, (f) => {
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
  ];
}
