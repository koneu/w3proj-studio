// The real app, with its real Rust backend, on a scratch copy of the mini map: opens the project,
// opens each file in its editor, saves, and packs; then makes new maps, places objects, builds them
// and holds the result against the CLI and the game's script API; then uses the New Map dialog, paints
// terrain, changes a unit and renames a trigger by mouse and keyboard, sent into the hidden window. ui-smoke runs the front end on a
// fake; this is what that can't reach. New maps need the game installed (W3PROJ_GAME).
//
// It runs a build of its own, made with these changes to tauri.conf.json:
//   - another identifier, so its settings folder isn't the one of the app you use
//   - a hidden window, so it never shows up or takes the focus while someone works
// Nothing else differs from the app, and no setting of yours is read or written.
//
//   node scripts/app-smoke.mjs            builds if needed, then runs
//   node scripts/app-smoke.mjs --no-build runs what was built last
//   node scripts/app-smoke.mjs --only=<check>[,<check>…]  those checks only, in one app (scripts/smoke-pick.mjs picks them from a change)
//   W3_SMOKE_RESULT=<file>                writes which checks found problems there (JSON; the gate's --failed reads it)
//   a run of its own waits its turn in the gates' queue (a batch gate runs alone); --no-queue or W3_GATE_QUEUE=0: not
//   W3_APP_BIN=<app> W3_SMOKE_DIR=<own folder> node scripts/app-smoke.mjs --only=<check>   runs a prebuilt app (verify-build.mjs)
//   node scripts/app-smoke.mjs --break    breaks a file on purpose: this run has to fail
//   node scripts/app-smoke.mjs --only=placerAndCampaign --break-autocycle   Auto Cycle Random Groups stays off: that check alone fails
//   node scripts/app-smoke.mjs --build-only   builds the app and stops (the gate's step before the parts)
//   node scripts/app-smoke.mjs --part=1/3 the project checks and the first third of the full run's checks
//   node scripts/app-smoke.mjs --part=2/3 the second third, --part=3/3 the last (with --no-build on one build: side by
//                                         side); any <k>/<n> up to 16 parts
//   --verbose shows what each editor put on screen
//
// The parts are apps of one build at once: each has its own folder (target/app-smoke-part<k>, or W3_SMOKE_DIR with
// -part<k>), its settings in it (W3PROJ_CONFIG_DIR: the build's identifier is the same), its own Xvfb display and
// WebDriver ports on Linux (webdriver.mjs) or DevTools port and WebView2 folder on Windows. The full run is the project
// checks and then the list CHECKS; a part is a run of that list (part 1 after the project checks), cut so the parts
// take about as long (smoke-parts.mjs). The gate says how many (tests/gate.mjs, SMOKE_PARTS, and why three).

import { spawn, spawnSync as spawnSyncRaw } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync as readDiskFile, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, Socket } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { inflateSync } from "node:zlib";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, Hands, problems, sleep, traceSlow, until } from "./cdp.mjs";

/** spawnSync, told on stderr when slow under W3_SMOKE_TRACE=<ms> (cdp.mjs). `args` may be left out: spawnSync(file, options). */
function spawnSync(file, args, options) {
  const start = Date.now();
  try {
    return spawnSyncRaw(file, args, options);
  } finally {
    traceSlow(Date.now() - start, `spawn ${[basename(String(file)), ...(Array.isArray(args) ? args : []).map((a) => basename(String(a)))].join(" ")}`);
  }
}
import { launch } from "./webdriver.mjs";
import { ensureCli, smokeId, startApp, testBuildApp } from "./appctl.mjs";
import { checkFresh, sourceFingerprint, staleAllowed, writeStamp } from "../../tests/binfresh.mjs";
import { chosenGamePath, gamePath, mainCheckout } from "../../tests/gamepath.mjs";
import { holdFolder, releaseFolder, withGateQueue } from "../../tests/gate-lib.mjs";
import { lit } from "./jslit.mjs";
import { MAX_PARTS, parsePart, splitParts } from "./smoke-parts.mjs";
import { runWithCrashRecovery } from "./smoke-crash.mjs";
import { corpusListing, corpusProblem } from "./corpus-guard.mjs";
import { wineserverReport } from "../../tests/wineservers.mjs";
import { campaignFieldFocus, campaignNumbersRefused, campaignPresets, campaignStrings, chapterObjects,
  chapterTerrainInCampaign, placerAndCampaign, truncatedChapter, unreadableChapter } from "./smoke/campaign.mjs";
import { addPathReady, aiAllBut, aiDocTools, aiNumbersRefused, aiTestRun, lightNumbersRefused, lightSideBar,
  lightTangents, soundEditorColorTools, soundEditorKeys, soundNumbersRefused } from "./smoke/editors.mjs";
import { filesProject, soundFilePlayer } from "./smoke/files-project.mjs";
import { aiClientSetup, fastGameTransfer, gameReadsOnce, testMapWithoutGame, worldEditorReal, worldEditorSync } from "./smoke/game.mjs";
import { artModeReload, groundTextureReload, importArtReload, importedBlightWaterReload, importListCleanup,
  importListWriteFail, importPathTab, importSortImages, importTextureMove, importWarnings, importWriteOrder, releaseCommand, sizeReport } from "./smoke/imports.mjs";
import { cliCheck, codePageChoice, codePageOtherEditors, codePageStrings, codePageTextEditor, dataSafety,
  derivedAfterDeletes, derivedSaveQueue, derivedSaveTaken, editDuringSave, fileCommandsOffMain, inOrderOffMain,
  mapInfoColorTools, mapInfoUndoKept, mapNumberTyping, mapPropertiesPriorities, mapSizeUi, moduleFunctions, moveTextsToTable, newMaps,
  oldLocalFiles, packAttributes, packLocaleTables, packNoGameTables, playerSyncRefused, realMapSave, rebuildCli,
  startGoldPalette, stringsBeforeListing, stringsUnreadable, tabsBeforeListing, translationTable, typedFieldSave } from "./smoke/map.mjs";
import { mcpEditSwitch, mcpForestChain, mcpGuides, mcpLimits, mcpPlayerAndOpenGround, mcpReplaceSnap, mcpReplaceUnitsRoom, mcpStartMove, replaceUndoLife } from "./smoke/mcp.mjs";
import { classicRefusal, contextLoss, drawCalls, glContextRestore, graphicsModes, modelViewerTextures,
  modelViewerTileset, shadowTextureOrder, terrainModelTexture, textureSizes } from "./smoke/models.mjs";
import { dropOverview, commandCard, destructableFlags, dropChancesRefused, findUsages, itemDrops, itemTablesAccess, objectChoiceLists, objectCopy,
  objectEditorColorTools, objectEditorMerge, objectEditorMultiLists, objectEditorRawSkin, objectEditorWtsTwoTabs,
  objectEditorWtsWriteFail, objectFilePicker, objectLayout, objectListKept, objectListSuffix, objectManagerLive,
  renameAcrossMap, balanceFight, balanceTable, objectFieldFocus, objectManagerSkin, objectNewFromCustom, objectOneFile, objectPickerSuffix, objectPreview, objectStandardList, objectTooltipPreview, objectValueRange,
  techTree, techtreeRandomLevels, unitEditRederives, unitProperties } from "./smoke/objects.mjs";
import { campTint, cliffLevelSpecials, unitAnimVariety, doodadRulesEdit, doodadSnapOnLoad, doodadTilt, doodadUndoShadows, floatingDoodads, flyingHeights,
  foliage, meleeByHand, mineStartGrid, objectsWhileOpening, placeObjects, playerStarts, popcornFx, specialDoodads,
  startDeleteUndo, startPreviewFollow } from "./smoke/placement.mjs";
import { checkpointsView, mergeConflictList, mergeHookPalette, sourceControlCancel, sourceControlHistory, sourceControlMerge, sourceControlMergeProject } from "./smoke/source-control.mjs";
import { areaLevels, areaReplaceCt0, ashenvaleCliffs, cliffTypeList, heightsPreserve, heightsUniform, liveWatch, mapShapeTools, mcpDescribeStyle,
  pasteWaitsForSizes, pathingImport, pathingSquare, prefabs, resizeDooV13, resizeLimits, resizeRefusedShadows, resizeUndo,
  resizeUndoQuiet, resizeUnreadable, shadowLeftOut, subterrains, terrainLayoutEditor, terrainSettingsEdit,
  terrainWiring, tileCleanup, tilesetUnreadable, tilesInPlace, tileTemplate, turtleCliffSave, verify3Steps,
  waterPathing, waterTools, wholeMapGround } from "./smoke/terrain.mjs";
import { heightMapTools, terraceTools } from "./smoke/terrain-shapes.mjs";
import { analysisLayers, cinematicTimeline, fairnessReport, mapDiff, atmosphereTools, byHand, cameraEditing, cameraMouseDrags, fogOverSkyAndParticles, fpsOverlay, gridDefault, groundLights, hdWeather, heightsLimits,
  replayFolder, replayLayer, terrainSelectCameras, terrainTabKeys, testRecorder, testTrace, toggleGroups, toolbarNarrow, viewCommands, viewModes } from "./smoke/terrain-view.mjs";
import { jassLiveNames, keptScriptStarts, luaGuiTriggers, luaNames, scriptGenerated, scriptGuard, scriptQuestionsOnSwitch,
  leakLint, triggerCodeWarning, triggerFolders, triggerMultiSelect, triggerParamColorTools, triggersAndAi, triggerTemplates, triggerTree,
  triggerValueLimits, triggerViewsFreed, vjassCheck } from "./smoke/triggers.mjs";
import { configSafety, earlyPageErrors, editorExtras, editorTabRaces, editorUndoStacks, explorerDrag, explorerNativeDrag,
  explorerRealFiles, extensionsLive, fileScope, flatProjectOpens, hotExit, keybindings, keyChords,
  minimapPanelToggles, niceToHaves, pageCrash, paletteMouse, problemsIgnore, problemsLive, problemsMeleeSetting, shouldHaves, viewStateReopen, staleEditors,
  syncSafety, syncUnsaved, textEditorCrlfReload, textEditorOwnCommon, textEditorTabs, windowResizeEdges, workbenchState, workspaceTrust } from "./smoke/workbench.mjs";

const LINUX = process.platform === "linux";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(app, "..");
// --part=<k>/<n>: part k of the full run cut into n (null: all of it).
const partArg = process.argv.find((x) => x.startsWith("--part="))?.slice(7);
const [part, PARTS] = partArg === undefined ? [null, 1] : parsePart(partArg) ?? [undefined, 1];
if (part === undefined || (part && process.argv.some((x) => x.startsWith("--only=")))) {
  console.error(`FAIL --part takes <k>/<n> with k from 1 to n (n up to ${MAX_PARTS}), and not with --only: ${process.argv.slice(2).join(" ")}`);
  process.exit(2);
}
// About how long each check takes, for cutting the list into parts of the same length.
const SECONDS = JSON.parse(readDiskFile(join(app, "scripts", "app-smoke-times.json"), "utf8"));
// The project checks come before part 1's share of the list.
const PROJECT_CHECKS_SECONDS = 30;
// --build-only: the build and nothing else, for parts started with --no-build afterwards.
const buildOnly = process.argv.includes("--build-only");
if (buildOnly && (part || process.argv.includes("--no-build") || process.env.W3_APP_BIN)) {
  console.error(`FAIL --build-only builds for the runs after it: not with --part, --no-build or W3_APP_BIN`);
  process.exit(2);
}
// W3_SMOKE_DIR: another folder, when this one has a project someone opened to try out.
const work = (process.env.W3_SMOKE_DIR ?? join(repo, "target", "app-smoke")) + (part ? `-part${part}` : "");
// The run deletes its folders: never one outside this repository.
{
  const rel = relative(repo, resolve(work));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    console.error(`FAIL W3_SMOKE_DIR must be inside the repository (${repo}): ${work}`);
    process.exit(2);
  }
}
const exeName = process.platform === "win32" ? ".exe" : "";
// W3_APP_BIN: a built app to run (verify-build.mjs makes one): nothing is built, and the run keeps its settings and the
// webview's storage under its own folder (W3_SMOKE_DIR), as the parts do, so testers can share one binary.
const prebuilt = Boolean(process.env.W3_APP_BIN);
const exe = prebuilt ? resolve(process.env.W3_APP_BIN) : join(repo, "target", "debug", `w3proj-studio${exeName}`);
// Always the run's own folders: the user's real settings and data folders are never touched.
const ownFolders = true;
let cli = process.env.W3PROJ_BIN ?? join(repo, "target", "release", `w3proj${exeName}`);
// W3_SMOKE_ID: another identifier; without it one per checkout, the one the gate uses (so a run by hand doesn't
// rebuild the gate's app for another identifier, and two worktrees don't share a settings folder).
const IDENTIFIER = smokeId(repo);
const FIXTURE = join(repo, "tests", "fixtures", "mini-map");

/** Whether `path` is a file directly under a project's map/ folder: (the project, the file's name), else null. */
function projectMapFile(path) {
  const dir = dirname(path);
  if (basename(dir).toLowerCase() !== "map" || !existsSync(join(dirname(dir), "w3proj.toml"))) return null;
  return { project: dirname(dir), name: basename(path) };
}

/** A file under a project's map/ as the app reads it (`w3proj cat <project> <file>`, the app's backend): every project
 *  has the split terrain layout, so war3map.w3e.txt, the placed objects and the regions are assembled from map/terrain/,
 *  and pathing, shadows and the minimap come from build/derived/. A file on disk by that name (any other file, a
 *  project that stayed flat) is read as it is; one that is neither throws, as readFileSync does. */
function readMapFile(path, encoding) {
  const at = existsSync(path) ? null : projectMapFile(path);
  if (!at) return readDiskFile(path, encoding);
  const r = spawnSync(cli, ["cat", at.project, at.name], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${path}: ${String(r.stderr).trim() || "can't be read"}`);
  const enc = typeof encoding === "string" ? encoding : encoding?.encoding;
  return enc ? r.stdout.toString(enc) : r.stdout;
}
/** Every read of the checks is readMapFile: a project's flat terrain, object and derived files are read as the app reads
 *  them in the split layout (the only one), every other file as it is on disk. */
const readFileSync = readMapFile;

/** Writes a file under a project's map/ as another program editing the project would, in either layout: in a split
 *  project a flat file (war3map.w3e.txt, the placed objects, the regions) goes into its subterrains through the app's
 *  backend (fs_write_text: flatview's write, not the workspace's, so the app sees an outside change); any other file,
 *  or any file of a flat project, is written as it is. */
async function writeMapFile(page, path, text) {
  const at = existsSync(path) ? null : projectMapFile(path);
  if (at && existsSync(join(at.project, "map", "terrain", "terrain.json"))) {
    await page.evaluate(`w3.backend.invoke("fs_write_text", { path: ${lit(path)}, text: ${lit(text)} })`);
  } else {
    writeFileSync(path, text);
  }
}

/** Whether a file under a project's map/ is there as the app sees it (readMapFile). */
function mapFileExists(path) {
  if (existsSync(path)) return true;
  const at = projectMapFile(path);
  return !!at && spawnSync(cli, ["cat", at.project, at.name], { maxBuffer: 1 << 28 }).status === 0;
}

// The time limit of a page call (page.evaluate, an MCP tool) that gives none of its own: one that hangs fails naming
// itself. A known-long one passes `{ timeout }`; W3_SMOKE_CALL_TIMEOUT (ms) changes it for a slow machine.
const PAGE_CALL_TIMEOUT = Number(process.env.W3_SMOKE_CALL_TIMEOUT) || 60000;

function build() {
  const conf = JSON.parse(readFileSync(join(app, "src-tauri", "tauri.conf.json"), "utf8"));
  const patch = join(work, "tauri.smoke.json");
  // Shown windows on Linux, and eval for the checks' expressions (appctl.mjs testBuildApp).
  writeFileSync(patch, JSON.stringify({ identifier: IDENTIFIER, app: testBuildApp(conf), build: { beforeBuildCommand: "npm run build" } }));
  const r = spawnSync(`npx tauri build --debug --no-bundle --config "${patch}"`, { cwd: app, shell: true, stdio: "inherit" });
  if (r.status !== 0) throw new Error("the build failed");
  // Which sources it was built from: a run with --no-build after it accepts the app also when cargo had nothing to
  // link again and a source file's time is newer (tests/binfresh.mjs).
  writeStamp(exe, "app", sourceFingerprint(repo, "app"));
}

/** The AI client setup of the app writes the path of the `w3proj` next to the app into the client's settings (and asks it
 *  to answer `mcp --help` first): the debug app has none there, so the release CLI is copied next to it. Only inside this
 *  repository (a prebuilt W3_APP_BIN elsewhere is left alone; the step then says it can't run). */
const CLIENT_HOME = join(work, "client-home");
const bridgeDir = () => dirname(exe);
function placeBridge() {
  const dest = join(bridgeDir(), `w3proj${exeName}`);
  const rel = relative(repo, resolve(dest));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return;
  if (process.argv.includes("--break-bridge")) { rmSync(dest, { force: true }); return; }
  if (resolve(dest) === resolve(cli)) return;
  // The parts run side by side and each comes here: a copy that is there already stays (another part may be running
  // it), and a new one arrives whole, under its name in one step.
  const wanted = readDiskFile(cli);
  if (existsSync(dest) && statSync(dest).size === wanted.length && readDiskFile(dest).equals(wanted)) return;
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, wanted, { mode: 0o755 });
  try {
    renameSync(tmp, dest);
  } catch (e) {
    // Windows refuses the rename while another part runs the copy: theirs is this one if it has these bytes.
    const same = existsSync(dest) && readDiskFile(dest).equals(wanted);
    rmSync(tmp, { force: true });
    if (!same) throw e;
  }
}

function freePort() {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const game = chosenGamePath();
// The CLI and the app read the game from W3PROJ_GAME (else the Windows default install), not from .game-path: a run by
// hand with only .game-path gives every `w3proj pack` the game the gate's W3PROJ_GAME gives it, so a pack makes a
// generated map script again as in the gate (without, derivedAfterDeletes' pack refused the script as stale).
if (game && !process.env.W3PROJ_GAME) process.env.W3PROJ_GAME = game;
const installArgs = game ? ["--install", game] : [];

/** worldEditorReal starts the real World Editor (we-launch.mjs, slot 0): only when asked for by name. The app is then
 *  started with W3PROJ_WE_LAUNCH naming a wrapper of it (`ctl`: the folder it's driven through). */
const REAL_WE = process.argv.includes("--only=worldEditorReal");
const WE_REAL = { dir: join(work, "we-real"), ctl: join(work, "we-real", "ctl"), wrapper: join(work, "we-real", "we-launch.sh"), launcher: join(app, "scripts", "we-launch.mjs") };

/** Writes a trigger tree (a TriggerFile; `texts`: custom texts by trigger name, `header`) into the open project's trigger
 *  folders (map/triggers/) through the app, as the Trigger Editor saves: the folders are made when the project has none,
 *  and a raw war3map.wtg / war3map.wct goes first. A Reforged tree without the map item gets one (id 0). */
const writeTriggerTree = (page, file, texts = {}) => page.evaluate(`(async () => {
  const f = ${lit(file)}, given = ${lit(texts)};
  if (f.reforged && f.items[0]?.type !== 1) f.items.unshift({ type: 1, id: 0, name: "Map", isComment: 0, expanded: 1, parent: -1 });
  const slots = f.items.filter((i) => i.type === 8 || i.type === 32);
  const custom = { reforged: f.reforged, version: 1, comment: "", header: given.header ?? null, texts: slots.map((t) => given[t.name] ?? (t.type === 32 || t.isCustom ? "" : null)) };
  for (const raw of ["map/war3map.wtg", "map/war3map.wct"]) if (w3.workspace.files().some((x) => x.path.toLowerCase() === raw)) await w3.workspace.delete(raw);
  await w3.workspace.writeTriggers({ file: f, custom }, { create: true });
  await w3.workspace.refresh();
})()`);
/** The open project's trigger tree as the app reads it (w3.workspace.readTriggers): { file, custom, files, … } or null. */
const readTriggerTree = (page) => page.evaluate(`w3.workspace.readTriggers()`);
/** Changes the open project's trigger tree through the app and saves it as the Trigger Editor does: `js` runs in the
 *  page with `file` (the TriggerFile) and `custom` (its texts) to change. */
const editTriggerTree = (page, js) => page.evaluate(`(async () => {
  const read__ = await w3.workspace.readTriggers();
  if (!read__) throw new Error("the project has no map/triggers/");
  const file = read__.file, custom = read__.custom;
  {
    ${js};
  }
  // The backend's refusal is a string: as an Error, WebDriver passes its message on.
  await w3.workspace.writeTriggers({ file, custom, stored: read__.stored }).catch((e) => { throw new Error(String(e?.message ?? e)); });
})()`);
/** `w3proj pack` arguments for a project (or campaign) whose trigger folders are the mini map's: their GUI functions
 *  are made up (tests/fixtures/TriggerData.txt), and a pack with the game's TriggerData.txt (W3PROJ_GAME) refuses
 *  functions it doesn't know. Nothing for any other project. */
function fixtureTriggerData(root) {
  const mini = (p) => existsSync(join(p, "map", "triggers", "Foo_Setup", "Foo_Init.gui.json"));
  const chapters = existsSync(join(root, "maps")) ? readdirSync(join(root, "maps")).map((n) => join(root, "maps", n)) : [];
  return mini(root) || chapters.some(mini) ? ["--trigger-data", join(repo, "tests", "fixtures", "TriggerData.txt")] : [];
}
/** Where the map script of the project at `root` is on disk: map/war3map.j (`name`), or for a generated script
 *  (map/triggers/triggers.json "script": "generated", as a new map has it) its file in build/derived/. A triggers.json
 *  that is there but can't be read throws. */
function scriptOnDisk(root, name = "war3map.j") {
  const layout = join(root, "map", "triggers", "triggers.json");
  const generated = existsSync(layout) && JSON.parse(readFileSync(layout, "utf8")).script === "generated";
  return generated ? join(root, "build", "derived", name) : join(root, "map", name);
}
/** The project at `root` (the open one) with its map script as a tracked file (`kept`) or generated in build/derived/
 *  (the backend's script_set_mode: the script moves as it is), for checks of what each mode does. */
const setScriptMode = (page, root, mode) => page.evaluate(`w3.backend.invoke("script_set_mode", { root: ${lit(root)}, mode: ${lit(mode)} }).then(() => w3.workspace.refresh())`);
/** The map/ files of the project at `root` by hash (snapshot), with its triggers as the map holds them: map/triggers/ or
 *  a raw war3map.wtg and war3map.wct give way to the war3map.wtg and war3map.wct the CLI packs from the project. So a
 *  project that keeps them in either form (an import is an import: its trigger files store ids, the fixture's don't)
 *  compares with another by what goes into the map. The object data likewise: map/objects/ or the flat files give way to
 *  the packed object files. */
function triggersAsPacked(root) {
  const files = snapshot(join(root, "map"));
  // The object data too: an unpack keeps it in map/objects/ (one file per object), the fixture in the flat files.
  const objectFile = /^(war3map(Skin)?\.w3[utbdahq](\.json)?|objects\/(objects\.json|(units|items|destructables|doodads|abilities|buffs|upgrades)\/.+))$/;
  for (const f of [...files.keys()]) if (f.startsWith("triggers/") || f === "war3map.wtg" || f === "war3map.wct" || objectFile.test(f)) files.delete(f);
  const out = join(work, `triggers-as-packed-${createHash("sha256").update(root).digest("hex").slice(0, 8)}.w3x`);
  const packed = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",out, "--game", "none"], { encoding: "utf8" });
  if (packed.status !== 0) throw new Error(`the CLI can't pack ${root}: ${packed.stderr}`);
  const objectNames = ["", "Skin"].flatMap((s) => ["w3u", "w3t", "w3b", "w3d", "w3a", "w3h", "w3q"].map((e) => `war3map${s}.${e}`));
  for (const f of ["war3map.wtg", "war3map.wct", ...objectNames]) {
    const r = spawnSync(cli, ["cat", out, f]);
    if (r.status === 0) files.set(f, createHash("sha256").update(r.stdout).digest("hex"));
  }
  rmSync(out, { force: true });
  return files;
}
/** The object data's flat files (war3map.w3u.json, … in map/): in a project that keeps its objects in map/objects/ (one
 *  file per object, as an unpack and a new map write them) the app's file layer makes them from those files. */
const OBJECT_FLAT = /^war3(map|campaign)(Skin)?\.w3[utbdahq]\.json$/;
/** The flat object files of the project at `root` as the app reads them, read by the CLI from the disk (`w3proj objects`):
 *  { "war3map.w3u.json": …, … }; null for a project without map/objects/. Throws when they can't be read. */
function cliObjects(root) {
  if (!existsSync(join(root, "map", "objects", "objects.json"))) return null;
  const r = spawnSync(cli, ["objects", root], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj objects ${root}: ${r.stderr || r.error}`);
  return JSON.parse(r.stdout);
}
/** A JSON file of the map/ folder of the project at `root` as the app reads it: an object data file from map/objects/
 *  where the project keeps its objects there (`cliObjects`), any other from the disk. Throws as a read of a missing file
 *  does (ENOENT) when it isn't there. */
function readMapJson(root, file) {
  const objects = OBJECT_FLAT.test(file) ? cliObjects(root) : null;
  if (!objects) return JSON.parse(readFileSync(join(root, "map", file), "utf8"));
  if (!(file in objects)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${join(root, "map", file)}'`), { code: "ENOENT" });
  return objects[file];
}
/** Whether the project at `root` has the map/ file as the app sees it (an object data file: `readMapJson`). */
function mapFileThere(root, file) {
  const objects = OBJECT_FLAT.test(file) ? cliObjects(root) : null;
  return objects ? file in objects : mapFileExists(join(root, "map", file));
}
/** The trigger folders of the project at `root` as the app reads them, read by the CLI from the disk (`w3proj triggers`,
 *  the backend's own read): { file, custom, files, … }; null without them. Throws when they can't be read. */
function cliTriggers(root) {
  const r = spawnSync(cli, ["triggers", root], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj triggers ${root}: ${r.stderr || r.error}`);
  return JSON.parse(r.stdout);
}
/** Saves a tree read before (readTriggerTree) back into the trigger folders, as the Trigger Editor saves: puts them back. */
const restoreTriggerTree = (page, kept) => page.evaluate(`(async () => {
  const t = ${lit(kept)};
  if (t) await w3.workspace.writeTriggers({ file: t.file, custom: t.custom, stored: t.stored });
})()`);
/** The trigger folders of the project at `root` as they are on disk, read here without the app, for checks that only
 *  look: every item file's JSON (a script file's frontmatter: its text isn't in it), the variables, and every text
 *  joined, the header first (`text`). Null without map/triggers/. */
function triggersOnDisk(root) {
  const dir = join(root, "map", "triggers");
  if (!existsSync(dir)) return null;
  const items = [], variables = [], texts = [];
  for (const p of walk(dir).sort()) {
    const rel = relative(dir, p).replaceAll("\\", "/"), body = readFileSync(p, "utf8");
    if (/(\.gui\.json|\.comment\.json|_category\.json)$/.test(rel)) items.push(JSON.parse(body));
    else if (rel.endsWith("variables.json")) variables.push(...body.split("\n").filter(Boolean).map((l) => JSON.parse(l)));
    else if (/^header\.(j|lua)$/.test(rel)) texts.unshift(body);
    else if (/\.(j|vjass|lua)$/.test(rel)) {
      const m = /^(?:\/\/|--) @w3proj (.*)\r?\n/.exec(body), text = m ? body.slice(m[0].length) : body;
      items.push(m ? JSON.parse(m[1]) : { name: rel });
      texts.push(text);
    }
  }
  return { items, variables, text: texts.join("\n") };
}

/** What World Editor 3.0.1 writes for a new map, by project file. */
// A new map's files under map/: its terrain, placed objects and regions in the split layout (one subterrain main), no
// flat file of them; its derived files in build/derived/ (NEW_MAP_DERIVED), none in map/.
const NEW_MAP_FILES = ["war3map.w3i.json", "war3map.w3c.json", "triggers/triggers.json", "war3map.wts", "war3map.w3l.json", "war3map.w3grp", "conversation.json",
  "terrain/terrain.json", "terrain/main/terrain.txt", "terrain/main/doodads.json", "terrain/main/units.json", "terrain/main/regions.json"];
const NEW_MAP_FLAT = ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json"];
const NEW_MAP_DERIVED = ["war3map.shd", "war3map.wpm", "war3mapMap.blp", "war3map.mmp.json"];

const NEW_MAPS = [
  { args: { name: "Smoke Default" }, size: [96, 96] },
  { args: { name: "Smoke Dungeon", tileset: "D", width: 64, height: 64, hills: true, cliffLevel: 4 }, size: [64, 64] },
  // On Grass, not the default Dirt: viewCommands' naval colours are judged against grass.
  { args: { name: "Smoke Lua", script: "lua", width: 128, height: 96, water: "deep", baseTile: "Lgrs" }, size: [128, 96] },
  { args: { name: "Größe 金矿", width: 64, height: 128, water: "shallow" }, size: [64, 128] },
];

/** Calls an MCP tool of the app, as an AI client would; a tool error throws. Returns the reply's text. */
function mcpTool(page) {
  // `timeout`: as page.evaluate's (PAGE_CALL_TIMEOUT unless given), for a known-long tool.
  return async (name, args = {}, { timeout } = {}) => {
    const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const reply = JSON.parse(await page.evaluate(`w3.mcp.handle(${lit(message)})`, timeout === undefined ? {} : { timeout }));
    const text = reply.result?.content?.[0]?.text ?? reply.error?.message ?? "";
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${text}`);
    return text;
  };
}

/** The app at rest (w3Workbench.settled, workbench.ts: saves and writes ended, the editors' reloads after them done,
 *  the script, pathing, shadows and minimap due after an edit written, every terrain view's objects placed and a frame
 *  drawn with nothing left to draw): what a check waits for after an action instead of a fixed pause. */
async function settled(page, timeout = 60000) {
  let timer;
  try {
    await Promise.race([
      // The page call's own limit is past this one, which says what was waited for.
      page.evaluate(`w3Workbench.settled()`, { timeout: timeout + 10000 }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the app wasn't settled after ${timeout / 1000} s`)), timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Edit Tileset / Terrain Settings (terrain-painter/settings.ts): its tab opened by the command, its lists drawn. */
async function openTerrainSettings(page) {
  const err = await page.evaluate(`w3.commands.execute("w3.terrain.settings").then(() => null, (e) => String(e?.message ?? e))`);
  if (err) throw new Error(`Edit Tileset / Terrain Settings: ${err}`);
  await until("the Terrain Settings tab", () => page.evaluate(`w3.editors.activePath() === "w3:terrain-settings" && !!document.querySelector(".terrain-settings .terrain-tilemgr-row")`), 20000);
}

/** Closes the Terrain Settings tab and brings the terrain editor to the front again. */
async function closeTerrainSettings(page) {
  await page.evaluate(`(async () => { await w3.editors.close("w3:terrain-settings"); await w3.editors.open("map/war3map.w3e.txt"); })()`);
  await until("the terrain editor in front", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 10000);
}

/** terrain_info's heights grid as numbers: the tool gives each row as one line of text, the heights apart by a space. */
const heightRowsOf = (heights) => heights.rows.map((row) => row.split(" ").map(Number));

/** What the checks of the terrain viewer's height tools share: a new map opened in the editor, and the ways a person
 *  works on it (commands, keys and mouse sent into the hidden window) with the saved files to judge by. */
async function heightKit(page, name) {
  const tool = mcpTool(page), hands = new Hands(page);
  const folder = join(work, "heights", name);
  rmSync(folder, { recursive: true, force: true }); // a killed run left it, and new_map refuses an existing folder
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name, width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const kit = {
    tool, hands, root, FIXED: 4,
    run: (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then(() => null, (e) => String(e))`),
    /** The app at rest first (an edit by a click or key may still be landing), then saved, then at rest again. */
    save: async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); },
    /** A map/ JSON file as the app reads it (`readMapJson`: the object data from map/objects/), from the disk. */
    read: (file) => readMapJson(root, file),
    /** The trigger folders as the app reads them (`w3proj triggers`: { file, custom, files, … }), from the disk. */
    triggers: () => cliTriggers(root),
    doodads: () => kit.read("war3map.doo.json").doodads,
    units: () => kit.read("war3mapUnits.doo.json").units,
    look: async (x, y, ref) => {
      await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.look(${x}, ${y}${ref ? `, ${lit(ref)}` : ""}))()`);
      // The object is selected once the view has drawn it, which can be later: the keys and commands that follow act on
      // the selection. Its position boxes show where it stands.
      if (ref) {
        const at = `(() => { const i = document.querySelectorAll(".terrain-sel-triple input"); return i.length >= 2 ? [Number(i[0].value), Number(i[1].value)] : null; })()`;
        await until(`${ref.id} at ${ref.x}, ${ref.y} selected`, async () => { const p = await page.evaluate(at); return p && Math.abs(p[0] - ref.x) <= 32 && Math.abs(p[1] - ref.y) <= 32; }, 20000)
          .catch(async (e) => { throw new Error(`${e.message} (the position boxes say ${lit(await page.evaluate(at))})`); });
      }
      // The view drawn where it looks now: a click or key that follows lands on what is shown there.
      await settled(page);
    },
    tab: async (label) => {
      // Clicked again until it is the open tab: right after the editor (re)opens, its tab bar can still be rebuilt and a
      // click on the old one is lost or throws (seen under load in areaReplaceCt0).
      await until(`the ${label} tab`, () => page.evaluate(`(() => {
        const on = () => document.querySelector(".terrain-tab.on")?.textContent === ${lit(label)};
        if (on()) return true;
        try { [...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === ${lit(label)})?.click(); } catch { return false; }
        return on();
      })()`), 10000);
      await settled(page);
    },
    focusMap: () => page.evaluate(`document.querySelector(".model-stage canvas").focus()`),
    setting: (key) => page.evaluate(`w3.settings.get(${lit(key)})`),
    box: (label) => page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)})?.querySelector("input")?.checked`),
    toasts: () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`),
    clearToasts: () => page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`),
    docHash: () => hash(join(root, "map", "war3map.doo.json")),
    /** Moves the pointer to the middle of the map view and clicks there: the point the view looks at. */
    clickMiddle: async () => {
      const c = await hands.where(".model-stage canvas");
      await hands.mouse("mouseMoved", c.x, c.y);
      await hands.click(".model-stage canvas");
    },
    /** Packs the saved project and has the CLI verify the map. */
    verify: async (fail) => {
      const map = join(folder, `${name}.w3x`);
      await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(map)} })`);
      await until("the pack", () => existsSync(map), 20000);
      const verify = spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
      if (verify.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(verify.stdout)) fail(`verify: ${(verify.stdout + verify.stderr).trim().slice(-300)}`);
    },
    /** The Advanced switches go back to what they were, for the next check. */
    reset: () => Promise.all(["terrain.preserveCopiedHeight", "terrain.enforceWaterLimits", "terrain.enforceCameraBounds", "terrain.resetFixedHeights", "terrain.units.groundOnSave", "terrain.doodads.snapOnLoad"].flatMap((key) => ["user", "project"].map((layer) => page.evaluate(`w3.settings.set(${lit(key)}, undefined, ${lit(layer)})`)))),
  };
  return kit;
}

/** The World Editor's View items in the terrain view (viewmodes.ts), by their keys in the map: game view (V) hides the
 *  start location, the regions and the other editor marks and shows its badge, refuses the layer toggles while on,
 *  stays for the next editor (a setting) and brings the choice back when off; Ctrl+R shows the regions instead of
 *  reloading the window; Ctrl+T goes round the terrain's looks; Ctrl+D, Ctrl+U, P and Ctrl+Shift+L show and hide
 *  doodads, units, ground pathing and light ranges, the toolbar's and the side panel's boxes follow; G goes round the
 *  grids, B draws the camera bounds, F toggles Fog Effects, T turns the selection toward the pointer, the pointer at
 *  the view's side scrolls it; and none of it is an edit. Judged on pictures of the view against the plain one (the same view twice is the noise). */
/** The terrain view as these checks were written for: no grid, no camera-bounds outline and no minimap panel (a new view
 *  has the large grid, the bounds and the panel, as a fresh World Editor's), by the commands and the setting. The
 *  pictures are compared pixel for pixel, and the panel's own redraws after an edit would count as the map's. */
async function plainGridView(page) {
  const view = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)})`);
  for (let i = 0; i < 4 && (await view())?.grid !== "none"; i++) await run("w3.terrain.cycleGrid");
  if ((await view())?.cameraBounds) await run("w3.terrain.toggleCameraBounds");
  await page.evaluate(`w3.settings.set("terrain.minimap.panel", false, "user")`);
  await settled(page);
}

/** The "Color…" button, clicked with the mouse after a click into the field (`fieldSel`, the first match): the picker
 *  opens and the toolbar holding it stays shown when the field loses the focus, as it does to the native colour dialog
 *  (the window's focus goes to the dialog; a bar gone to display: none closed the picker at once); the colour the picker
 *  gives then wraps the selection. Returns the field's value after the colour, or null after a failure. */
async function colorButtonStaysOpen(page, hands, fieldSel, fail) {
  const field = `document.querySelector(${lit(fieldSel)})`;
  const root = `${field}.closest(".color-tools")`;
  await hands.click(fieldSel);
  await page.evaluate(`(() => { const e = ${field}; e.setSelectionRange(0, 5); e.dispatchEvent(new Event("select")); })()`);
  await page.evaluate(`(() => { window.__pickerClicks = 0; ${root}.querySelector(".color-tools-picker").addEventListener("click", () => window.__pickerClicks++, { once: true }); })()`);
  await hands.click(`.color-tools:focus-within .color-tools-button`, "Color…");
  const state = () => page.evaluate(`(() => { const r = ${root}, bar = r.querySelector(".color-tools-bar"), p = r.querySelector(".color-tools-picker");
    return { clicks: window.__pickerClicks, barShown: getComputedStyle(bar).display !== "none", pickerLaidOut: p.getClientRects().length > 0, fieldFocused: document.activeElement === ${field} }; })()`);
  const now = await state();
  if (now.clicks !== 1 || !now.barShown || !now.fieldFocused) { fail(`after clicking Color… ${lit(now)}`); return null; }
  // The dialog takes the focus: the field (and so :focus-within) loses it.
  await page.evaluate(`${field}.blur()`);
  await sleep(300);
  const away = await state();
  if (!away.barShown || !away.pickerLaidOut) { fail(`the colour toolbar closed while the picker is open: ${lit(away)}`); return null; }
  await page.evaluate(`(() => { const p = ${root}.querySelector(".color-tools-picker"); p.value = "#12ab34"; p.dispatchEvent(new Event("input", { bubbles: true })); p.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await sleep(200);
  return page.evaluate(`document.querySelector(${lit(fieldSel)})?.value ?? null`);
}

/** A question a check left on screen (a toast asking something, which stays until answered) would cover the next
 *  checks' clicks. Each check of the full run is followed by this: it closes such questions, as dismissing them by ×
 *  would, and fails the run naming the check, so the one that left it answers it itself. */
/** The name the app gives a game object type, in the install's language (a German install says Fußsoldat, not Footman):
 *  what a check compares a game object's name with, so it holds for every language. */
async function gameName(page, id) {
  return page.evaluate(`w3.services.get("w3.objects").then((o) => o.name(${lit(id)}))`);
}

/** Puts every w3.window function back as it was at the start of the run (the checks that replace some answer
 *  dialogs, and call this in a `finally`). */
async function restoreWindow(page) {
  await page.evaluate(`(() => { for (const [name, fn] of Object.entries(window.__w3WindowOrig ?? {})) w3.window[name] = fn; })()`).catch(() => {});
  // gateWrites' replacements of workspace.writeText and writeBytes go too, so a later check writes through the real ones.
  await page.evaluate(`(() => { const space = w3Workbench.workspace; if (space.__write) { space.writeText = space.__write; delete space.__write; } if (space.__writeBytes) { space.writeBytes = space.__writeBytes; delete space.__writeBytes; } window.__gates = {}; window.__pickRestore?.(); delete window.__pickRestore; })()`).catch(() => {});
}

/** When the last check of the full run ended (for the per-check times `leftOpen` prints). */
let checkEnded = Date.now();
const SCRIPT_QUESTION_CHECKS = new Set(["moduleFunctions", "graphicsModes", "drawCalls", "contextLoss"]);
async function leftOpen(page, check, found) {
  // How long each check took, so the gate's log shows where the run's minutes go.
  const now = Date.now();
  console.log(`  took ${((now - checkEnded) / 1000).toFixed(1)} s: ${check}`);
  checkEnded = now;
  // A caller that wrote into game bytes it read with shared: true (the guard is turned on at the start, GameService.guardShared).
  const changed = await page.evaluate(`w3Workbench.game.sharedChanged()`).catch(() => []);
  for (const path of changed) found.push(`${check} changed the game file ${path} it read with shared: true`);
  const left = await page.evaluate(`[...document.querySelectorAll(".toast[data-asks]")].map((t) => { const text = t.querySelector(".toast-body")?.textContent ?? ""; t.querySelector(".toast-close")?.click(); return text.slice(0, 120); })`).catch(() => []);
  for (const text of left) {
    console.log(`  left open after ${check}: ${text}`);
    // Known: these checks write their own war3map.j, so the script question ("isn't the script Studio wrote last") stays open.
    if (SCRIPT_QUESTION_CHECKS.has(check) && /script/i.test(text)) continue;
    found.push(`${check} left a question open: ${text}`);
  }
  // A check that replaced a w3.window function (confirm, inputBox...) and didn't put it back would answer the next
  // checks' dialogs: put them back, and fail the run naming the check.
  const replaced = await page.evaluate(`(() => {
    const orig = window.__w3WindowOrig, out = [];
    if (!orig) return out;
    for (const [name, fn] of Object.entries(orig)) if (w3.window[name] !== fn) { out.push(name); w3.window[name] = fn; }
    return out;
  })()`).catch(() => []);
  if (replaced.length) {
    console.log(`  w3.window left replaced after ${check}: ${replaced.join(", ")}`);
    found.push(`${check} left w3.window.${replaced.join(", w3.window.")} replaced`);
  }
  // The Output panel shown takes the editors' height (the terrain view's two thirds of it): each check starts with it
  // closed, as it does alone with --only (an open one made verify3Steps' drag miss its tree, 2026-11-15).
  if (await page.evaluate(`(() => { const o = window.w3Workbench?.output; if (!o || o.root.hidden) return false; o.toggle(false); return true; })()`).catch(() => false)) {
    console.log(`  Output panel left open after ${check}: closed`);
  }
}

/** The canvas of the active tab's view (an expression in the page). */
const SHOWN_CANVAS = `[...document.querySelectorAll(".model-stage canvas")].find((c) => c.offsetParent !== null)`;

/** Counts frames per canvas from now on (`window.__glFrames`): a frame starts with its clear. */
async function countFrames(page) {
  await page.evaluate(`(() => {
    if (window.__glFrames) return;
    const P = WebGL2RenderingContext.prototype, clear = P.clear;
    window.__glFrames = new WeakMap();
    P.clear = function (m) { window.__glFrames.set(this.canvas, (window.__glFrames.get(this.canvas) ?? 0) + 1); return clear.call(this, m); };
  })()`);
}

/** Frames the shown view has drawn since countFrames (-1 without a view). */
function framesDrawn(page) {
  return page.evaluate(`(() => { const c = ${SHOWN_CANVAS}; return c ? window.__glFrames?.get(c) ?? 0 : -1; })()`);
}

/** Whether `check` comes true within `timeout` (polled): for what an action brings about a moment later, instead of a
 *  fixed pause before looking once. Only for a state the action has to reach; one it must not reach is looked at once. */
function soon(check, timeout = 10000) {
  return until("a condition", check, timeout).then(() => true, () => false);
}

/** Waits until no file of the game is being read or queued and no view says "Working…" (as app-drive's --settle). */
function viewIdle(page, timeout = 60000) {
  return until("the game's files read and the view's layers done", () => page.evaluate(`w3Workbench.game.readsPending === 0 && ![...document.querySelectorAll("span.muted")].some((e) => !e.hidden && e.textContent === "Working…")`), timeout);
}

/** The map's picture once it stands still: the game's files read (a model or texture still loading is drawn later,
 *  however long a busy machine takes), then pictures until two in a row are no more than `still` pixels apart (a
 *  camera move or a redraw that a busy machine delays is over then), at most `tries` of them. */
async function settledMapPicture(page, still = 100, tries = 8) {
  await viewIdle(page);
  let prev = await mapPicture(page);
  for (let i = 1; i < tries; i++) {
    const next = await mapPicture(page);
    if ((await pixelsApart(page, prev, next)) <= still) return next;
    prev = next;
  }
  return prev;
}

/** The map's part of the window, as PNG data (base64), once the app is at rest (the view drawn with nothing left to draw). */
async function mapPicture(page) {
  await settled(page);
  const r = await page.evaluate(`(() => { const b = document.querySelector(".model-stage canvas").getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height, scale: 1 }; })()`);
  const shot = await page.send("Page.captureScreenshot", { format: "png", clip: r });
  return shot.data;
}

/** How many pixels two pictures differ in, by more than rounding: counted in the page, which can decode PNGs. */
function pixelsApart(page, a, b) {
  return page.evaluate(`(async () => {
    const load = (data) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + data; });
    const pixels = async (data) => { const i = await load(data), c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const [p, q] = await Promise.all([pixels(${lit(a)}), pixels(${lit(b)})]);
    const pixelsWidth = (await load(${lit(a)})).width;
    let n = 0;
    // Not the outer two rows and columns: the canvas sits at a fraction of a pixel, and its edge pixels come out as
    // part page, part picture, which now and then differs between two captures of the same scene. Everything inside is compared.
    const w = pixelsWidth, margin = 2;
    for (let i = 0; i < p.length; i += 4) {
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      if (x < margin || y < margin || x >= w - margin || y >= p.length / 4 / w - margin) continue;
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 24) n++;
    }
    return n;
  })()`);
}

/** The mean colour [r, g, b] of a picture in a box given as fractions of its size [x0, y0, x1, y1]. */
function meanColour(page, data, box) {
  return page.evaluate(`(async () => {
    const i = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + ${lit(data)}; });
    const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
    const g = c.getContext("2d"); g.drawImage(i, 0, 0);
    const [x0, y0, x1, y1] = ${lit(box)}.map((f, k) => Math.round(f * (k % 2 ? i.height : i.width)));
    const p = g.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data, sum = [0, 0, 0];
    for (let k = 0; k < p.length; k += 4) for (let ch = 0; ch < 3; ch++) sum[ch] += p[k + ch];
    return sum.map((s) => s / (p.length / 4));
  })()`);
}

/** Unfolds one of the terrain toolbar's groups (folded ones hide their boxes from the pointer). */
const unfold = (page, name) => page.evaluate(`document.querySelector(${lit(`.model-toggle-group.closed[data-group="${name}"] > .model-toggle-group-title`)})?.click()`);

/** viewCommandsOn on a new map as newMaps makes the deep-water one (NEW_MAPS: Grass, 128 × 96, with the doodads, the
 *  footman and the item placed and saved), the check of its own. */
/** The terrain view's settings (they outlive a map and an editor): back to their defaults, for a check that relies on them
 *  (viewCommands leaves toolbar groups unfolded, which move the view's middle for the checks after it). */
const resetViewSettings = (page) => page.evaluate(`localStorage.setItem("w3.terrain.openGroups", "[]"); Promise.all(${lit(["terrain.animate", "terrain.weather", "terrain.fog", "terrain.sky", "terrain.boundary", "terrain.gameView", "terrain.lighting.hour", "terrain.lighting.enabled", "terrain.lighting.dayNightCycle", "terrain.shadows.sunElevation", "terrain.shadows.sunAzimuth"])}.map((key) => w3.settings.set(key, undefined)))`);

/** Replaces all of a text field's text, as selecting it and typing does; Tab commits. Returns once the focus has left
 *  the field (its change event, which commits, comes first). Not settled(): a check may hold a write meanwhile. */
async function retype(hands, selector, text) {
  await hands.click(selector);
  await hands.key("a", "KeyA", 65, 2);
  await hands.type(text);
  await hands.page.evaluate(`void (window.__retyped = document.activeElement)`);
  await hands.key("Tab", "Tab", 9);
  await until("Tab out of the field", () => hands.page.evaluate(`document.activeElement !== window.__retyped`), 5000);
  // A filter box acts 150 ms after its last key.
  if (/obj-field-search|obj-search/.test(selector)) await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`);
}

/** Hit points stop at 500000 in the World Editor: past that the field warns and still saves. */
async function limits(page, hands, root, fail) {
  const flagged = () => page.evaluate(`document.querySelectorAll("tr.obj-over").length`);
  const tooltip = () => page.evaluate(`document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)").title`);
  if (await flagged()) fail("777 hit points were marked as outside the limits");
  if (!/range: 1 to 500000/.test(await tooltip())) fail(`the field's tooltip is "${await tooltip()}"`);
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "999999");
  if ((await flagged()) !== 1) fail("999999 hit points weren't marked as outside the limits");
  if (!/Outside/.test(await tooltip())) fail(`the warning's tooltip is "${await tooltip()}"`);
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const saved = readMapJson(root, "war3map.w3u.json").original.find((o) => o.base === "hfoo")?.mods.find((m) => m.field === "uhpm");
  if (saved?.value !== 999999) fail(`a value past the limit was saved as ${lit(saved)}`);
  // The filter, with no field search in the way.
  await page.evaluate(`(() => { const e = document.querySelector("input.obj-field-search"); e.value = ""; e.dispatchEvent(new Event("input", { bubbles: true })); return new Promise((r) => setTimeout(r, 300)); })()`);
  await until("all the fields", () => page.evaluate(`document.querySelectorAll(".obj-table tr").length > 20`), 5000);
  await hands.click(".obj-detail-toolbar label", "Outside limits (1)");
  await until("the filter", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
  await hands.click(".obj-detail-toolbar label", "Outside limits (1)");
  await hands.click("input.obj-field-search");
  await hands.type("uhpm");
  await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`); // the filter acts 150 ms after the last key
  await until("the field", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "777");
  if (await flagged()) fail("the mark stayed after going back inside the limits");
  await speedLimits(page, hands, fail);
}

/** Movement Speed may be typed up to 522, but the game moves a unit at MaxUnitSpeed at most (400, the game's
 *  Gameplay Constants): 450 warns. The map's own Gameplay Constants (war3mapMisc.txt) count first: at 500 there,
 *  450 is fine. */
async function speedLimits(page, hands, fail) {
  const flagged = () => page.evaluate(`document.querySelectorAll("tr.obj-over").length`);
  const tooltip = () => page.evaluate(`document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)").title`);
  const search = async (text) => {
    await page.evaluate(`(() => { const e = document.querySelector("input.obj-field-search"); e.value = ""; e.dispatchEvent(new Event("input", { bubbles: true })); return new Promise((r) => setTimeout(r, 300)); })()`);
    await hands.click("input.obj-field-search");
    await hands.type(text);
    await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`); // the filter acts 150 ms after the last key
    await until(`the field ${text}`, () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
  };
  await search("umvs");
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "350");
  if (await flagged()) fail(`a Movement Speed of 350 was marked: "${await tooltip()}"`);
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "450");
  if ((await flagged()) !== 1) fail("a Movement Speed of 450 wasn't marked, though the game moves units at 400 at most");
  if (!/400 at most.*Unit Speed - Maximum, the game's default/.test(await tooltip())) fail(`the speed warning's tooltip is "${await tooltip()}"`);
  // The map raises the limit: the mark goes once the file is saved, with the editor left open. The map's own file
  // (if it has one) is put back afterwards.
  const had = await page.evaluate(`w3.workspace.readText("map/war3mapMisc.txt").catch(() => null)`);
  await page.evaluate(`w3.workspace.writeText("map/war3mapMisc.txt", "[Misc]\\r\\nMaxUnitSpeed=500\\r\\n")`);
  await until("the map's Gameplay Constants", async () => (await flagged()) === 0, 5000)
    .catch(async () => fail(`with MaxUnitSpeed 500 in the map, 450 is still marked: "${await tooltip()}"`));
  await page.evaluate(`w3.workspace.writeText("map/war3mapMisc.txt", "[Misc]\\r\\nMaxUnitSpeed=420\\r\\n")`);
  await until("the lower constant", async () => (await flagged()) === 1, 5000).catch(() => fail("with MaxUnitSpeed 420 in the map, 450 isn't marked"));
  if (!/420 at most.*set by this map/.test(await tooltip())) fail(`the map constant's tooltip is "${await tooltip()}"`);
  await page.evaluate(had === null ? `w3.workspace.delete("map/war3mapMisc.txt")` : `w3.workspace.writeText("map/war3mapMisc.txt", ${lit(had)})`);
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "270");
  await search("uhpm");
}

const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const hash = (p) => createHash("sha256").update(readMapFile(p)).digest("hex");
const snapshot = (dir) => new Map(walk(dir).map((p) => [relative(dir, p).replaceAll("\\", "/"), hash(p)]));
/** hash of a file as the app reads it (readMapFile); undefined when it is nowhere. */
const mapHash = (p) => { try { return hash(p); } catch { return undefined; } };

/** Types `text` into the field `expr` finds and fires its change, as a user leaving the box does. */
const typeInto = (page, expr, text) => page.evaluate(`(() => { const i = ${expr}; if (!i) return null; i.value = ${lit(text)}; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);

/** Parity extras through the app, on a new map and a new campaign: the Trigger Editor's Copy As Text and Copy As Script
 *  (a trigger from the tree's menu and a line from its own menu, onto the clipboard, the text as the editor shows its
 *  lines); Allow negative real values (an unreal field refuses -5 from a tool and makes a typed one 0 until the setting is on); the
 *  Import Manager's Replace File (same path and entry, an open editor of the file shows the new content, one undo step,
 *  Ctrl+Z and Ctrl+Y there, undo and redo pressed during a step's file write waiting for it); the Object Manager's Map Summary, Rename and Delete Object (a custom object, a trigger, a
 *  region), Rename (a sound) and Play Sound, done by the owning editors, and a group's menu; the Campaign Editor's Export, Replace and Remove of a chapter's map (the export is
 *  the CLI's pack, replace and remove are one undo step each; undo twice and redo twice at once during the moves run in order) and Remove Button asking whether the map goes too. */
/** Right-clicks the first element of `selector` whose text has `text`, then the menu item starting with `item`. Null when
 *  done, else what went wrong. */
async function contextMenuItem(page, selector, text, item) {
  const ok = await page.evaluate(`(() => { const r = [...document.querySelectorAll(${lit(selector)})].find((e) => e.textContent.includes(${lit(text)}));
    if (!r) return false; r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 })); return true; })()`);
  if (!ok) return `nothing with "${text}" in ${selector}`;
  const shown = await until(`the menu item ${item}`, () => page.evaluate(`[...document.querySelectorAll(".context-menu-item")].some((e) => e.textContent.startsWith(${lit(item)}))`), 5000).then(() => true, () => false);
  if (!shown) {
    const items = await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].map((e) => e.textContent)`);
    await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    return `the menu of "${text}" has no ${item} (${items.join(" | ")})`;
  }
  await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].find((e) => e.textContent.startsWith(${lit(item)})).click()`);
  // What the item does ended (the Object Manager's menu commands are part of settled()), and its writes.
  await settled(page);
  return null;
}

async function run() {
  // WebView2's helpers outlive the app by a moment.
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  mkdirSync(work, { recursive: true });
  if (!process.argv.includes("--no-build") && !prebuilt) build();
  if (!existsSync(exe)) throw new Error(`no app at ${exe}: run without --no-build`);
  if (buildOnly) return null;
  if (process.argv.includes("--no-build") || prebuilt) checkFresh(exe, { kind: "app", allowStale: staleAllowed() });
  // The release CLI is built when it isn't there (unless W3PROJ_BIN names another).
  cli = ensureCli();
  placeBridge();

  const project = join(work, "project");
  cpSync(FIXTURE, project, { recursive: true });
  const wanted = join(work, "by-cli.w3x"), packed = join(work, "by-app.w3x");
  // --keep-objects: the map is compared with the fixture as it is (its hand-made doodads aren't on the editor's grids).
  const pack = spawnSync(cli, ["pack", project, "--keep-objects", ...fixtureTriggerData(project), "-o", wanted], { encoding: "utf8" });
  if (pack.status !== 0) throw new Error(`the CLI can't pack the fixture: ${pack.stderr}`);
  if (process.argv.includes("--break")) writeFileSync(join(project, "map", "war3map.w3r.json"), "{ not json");
  const before = snapshot(project);

  // A part's settings are in its own folder (both parts' apps have the build's identifier); the app is told where
  // its settings are in either case, and asked below whether it listened.
  const configDir = join(work, "config");
  // On Linux the webview keeps its storage (localStorage: the open tabs per project) by the build's identifier too: a
  // part has a folder of its own, else the other part's apps clear and rewrite it under this one's feet.
  // AI client setup (mcp_client_setup) writes into other programs' settings: the debug app is pointed at a stand-in home.
  // W3PROJ_SCOPE_EXTRA (test builds only): the checks hand the app files of the run's folder without a dialog, which
  // the file commands take only from folders the backend let in (src-tauri/src/scope.rs).
  // W3PROJ_CONFIRM (test builds only): the backend's own questions (scoped.rs: a new program in the settings, trusting a
  // folder) are answered yes, as no one is there to click them.
  // The map corpus (W3PROJ_CORPUS, else smoketest_maps of the main checkout) too: realMapSave, importListCleanup and
  // others open its maps by their full path. The checks only read it.
  const corpus = process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps");
  const configEnv = { W3PROJ_CONFIG_DIR: configDir, W3PROJ_TEST_CLIENT_HOME: CLIENT_HOME, W3PROJ_SCOPE_EXTRA: [work, corpus].join(delimiter), W3PROJ_CONFIRM: "yes", ...(ownFolders && process.platform !== "win32" ? { XDG_DATA_HOME: join(work, "xdg-data"), XDG_CACHE_HOME: join(work, "xdg-cache") } : {}) };
  // AI clients on this machine would connect to a server of this build. Automatic checkpoints come by the clock
  // (the first one at the first 20-second poll that finds a project without one): which project got one, and
  // whether a command's own checkpoint was skipped because one was being made, would depend on how fast the
  // machine is. The checks count the checkpoints that commands make.
  // The game's folder goes to the app as well as to the CLI: without it the app looks in its default
  // (C:\Program Files (x86)\Warcraft III), which on Linux, or on another drive, isn't there.
  // Without W3PROJ_GAME or .game-path, the folder the gate uses too (above the checkout, the Windows layout).
  // The game's programs follow game.installDir unless set: here they're set to files that aren't there, so no step
  // can start the game or the World Editor. No game-folder question at start: it would sit on top of the checks.
  const writeSmokeSettings = () => {
    rmSync(configDir, { recursive: true, force: true });
    for (const dir of [configEnv.XDG_DATA_HOME, configEnv.XDG_CACHE_HOME]) if (dir) rmSync(dir, { recursive: true, force: true });
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({
      "mcp.enabled": false, "mcp.writeTools": true, "mcp.saveTool": true, "checkpoints.enabled": false,
      "game.path": join(work, "no-game", "Warcraft III.exe"), "worldEditor.path": join(work, "no-game", "World Editor.exe"),
      "game.installDir": game ?? gamePath(repo), "game.askForFolder": false,
    }));
  };
  writeSmokeSettings();
  const triggerData = join(repo, "tests", "fixtures", "TriggerData.txt");
  // --only=worldEditorReal: "Open in World Editor" starts we-launch.mjs (the real editor in we-drive's sandbox) through a
  // wrapper; the game's own TriggerData then, as for a user (the map goes to the real editor and comes back).
  let appEnv = { W3PROJ_MUTE: process.env.W3PROJ_MUTE ?? "1", W3PROJ_TRIGGERDATA: triggerData, ...configEnv };
  if (REAL_WE && LINUX) {
    mkdirSync(WE_REAL.dir, { recursive: true });
    const sq = (s) => `'${s.replace(/'/g, "'\\''")}'`;
    writeFileSync(WE_REAL.wrapper, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(WE_REAL.launcher)} --slot 0 --mode sd --ctl ${sq(WE_REAL.ctl)} --work ${sq(join(WE_REAL.dir, "we"))} -- "$@"\n`);
    chmodSync(WE_REAL.wrapper, 0o755);
    appEnv = { W3PROJ_MUTE: process.env.W3PROJ_MUTE ?? "1", W3PROJ_WE_LAUNCH: WE_REAL.wrapper, ...configEnv };
  }
  // Windows: the app's WebView2 over the DevTools Protocol. Linux: WebKitGTK over WebDriver (webdriver.mjs),
  // which gives a page that takes the same calls.
  let page = null, stop = async () => {}, exited = () => null, appStarted = false, safeEventsLen = 0;

  const startFreshApp = async () => {
    safeEventsLen = 0;
    if (LINUX) {
      const launched = await launch(exe, appEnv);
      ({ page, stop, exited } = launched);
      appStarted = true;
    } else {
      // The port is free when picked and can be taken before the app binds it: an app that exits before it answers starts again on another.
      for (let attempt = 1; ; attempt++) {
        const port = await freePort();
        const child = spawn(exe, [], {
          stdio: "ignore",
          env: { ...process.env, W3PROJ_MUTE: process.env.W3PROJ_MUTE ?? "1", W3PROJ_TRIGGERDATA: triggerData, ...configEnv, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: join(work, "webview") },
        });
        let code = null;
        child.on("exit", (c) => { code = c ?? -1; });
        exited = () => code;
        stop = async () => { child.kill(); };
        appStarted = true;
        try {
          page = await connect(port);
          break;
        } catch (e) {
          if (code === null || attempt >= 3) throw e;
          process.stderr.write(`the app exited at its start (${String(e.message).slice(0, 200)}); starting again\n`);
        }
      }
    }
    // A page call that hangs fails after this, naming itself, instead of holding the run for minutes.
    page.callTimeout = PAGE_CALL_TIMEOUT;
    await until("the app to start", () => page.evaluate(`!!window.w3 && document.querySelectorAll("button.activity").length > 0`));
    // The start over (main.ts: extensions active, the explorer shown), then at rest.
    await page.evaluate(`window.w3Started`, { timeout: 5 * 60 * 1000 });
    await settled(page);
    // An app built before W3PROJ_CONFIG_DIR would share its settings with the other part's.
    const settingsAt = (await page.evaluate(`w3.backend.invoke("app_paths")`)).config_dir;
    if (resolve(settingsAt) !== resolve(configDir)) throw new Error(`the app keeps its settings in ${settingsAt}, not in ${configDir}: build it again (run without --no-build)`);
    // The window's functions as they are now, for `leftOpen` to compare each check's end against.
    await page.evaluate(`w3Workbench.game.guardShared = true`);
    await page.evaluate(`window.__w3WindowOrig = Object.fromEntries(Object.entries(w3.window).filter(([, v]) => typeof v === "function"))`);
  };

  try {
    await startFreshApp();
    const found = [];
    const restartApp = async () => {
      if (page) {
        // Only events recorded before the crashed check started (never the crashed check's own console/exception events).
        found.push(...problems(page.events.slice(0, safeEventsLen)));
        page.ws.close();
      }
      await stop().catch(() => {});
      if (appStarted && !LINUX) await until("the app to end", () => exited() !== null, 10000).catch(() => {});
      appStarted = false;
      page = null;
      writeSmokeSettings();
      await startFreshApp();
      checkEnded = Date.now();
    };
    // --only=<check> runs one of the checks below on its own, for working on it. Every check of the full run below is
    // named here too (`npm run check` holds the two lists against each other: scripts/check-scripts.mjs).
    // --only=graphics is graphicsModes after the project checks.
    const only = process.argv.find((x) => x.startsWith("--only="))?.slice(7);
    if (only && only !== "graphics") {
      // One check per line, in alphabetical order (check-scripts.mjs keeps it so): branches that add checks then touch
      // different lines and merge without conflicts.
      const onlyChecks = {
        addPathReady,
        aiAllBut,
        aiClientSetup,
        aiDocTools,
        aiNumbersRefused,
        aiTestRun,
        analysisLayers,
        areaLevels,
        areaReplaceCt0,
        artModeReload,
        ashenvaleCliffs,
        atmosphereTools,
        balanceFight,
        balanceTable,
        byHand,
        cameraEditing,
        cameraMouseDrags,
        campaignFieldFocus,
        campaignNumbersRefused,
        campaignPresets,
        campaignStrings,
        campTint,
        chapterObjects,
        chapterTerrainInCampaign,
        checkpointsView,
        cinematicTimeline,
        classicRefusal,
        cliCheck,
        cliffLevelSpecials,
        cliffTypeList,
        codePageChoice,
        codePageOtherEditors,
        codePageStrings,
        codePageTextEditor,
        commandCard,
        configSafety,
        contextLoss,
        dataSafety,
        derivedAfterDeletes,
        derivedSaveQueue,
        derivedSaveTaken,
        destructableFlags,
        doodadRulesEdit,
        doodadSnapOnLoad,
        doodadTilt,
        doodadUndoShadows,
        drawCalls,
        dropChancesRefused,
        dropOverview,
        earlyPageErrors,
        editDuringSave,
        editorExtras,
        editorTabRaces: (p, f) => editorTabRaces(p, f, project),
        editorUndoStacks,
        explorerDrag,
        explorerNativeDrag,
        explorerRealFiles,
        extensionsLive,
        fairnessReport,
        fastGameTransfer,
        fileCommandsOffMain,
        fileScope,
        filesProject,
        findUsages,
        flatProjectOpens,
        floatingDoodads,
        flyingHeights,
        fogOverSkyAndParticles,
        foliage,
        fpsOverlay,
        gameReadsOnce,
        glContextRestore,
        graphicsModes,
        gridDefault,
        groundLights,
        groundTextureReload,
        hdWeather,
        heightMapTools,
        heightsLimits,
        heightsPreserve,
        heightsUniform,
        hotExit,
        importArtReload,
        importedBlightWaterReload,
        importListCleanup,
        importListWriteFail,
        importPathTab,
        importSortImages,
        importTextureMove,
        importWarnings,
        importWriteOrder,
        inOrderOffMain,
        itemDrops,
        itemTablesAccess,
        jassLiveNames,
        keptScriptStarts,
        keybindings,
        keyChords,
        leakLint,
        lightNumbersRefused,
        lightSideBar,
        lightTangents,
        liveWatch,
        luaGuiTriggers,
        luaNames,
        mapDiff,
        mapInfoColorTools,
        mapInfoUndoKept,
        mapNumberTyping,
        mapPropertiesPriorities,
        mapShapeTools,
        mapSizeUi,
        mcpDescribeStyle,
        mcpEditSwitch,
        mcpForestChain,
        mcpGuides,
        mcpLimits,
        mcpPlayerAndOpenGround,
        mcpReplaceSnap,
        mcpReplaceUnitsRoom,
        mcpStartMove,
        meleeByHand,
        mergeConflictList,
        mergeHookPalette,
        mineStartGrid,
        minimapPanelToggles,
        modelViewerTextures,
        modelViewerTileset,
        moduleFunctions,
        moveTextsToTable,
        newMaps,
        niceToHaves,
        objectChoiceLists: (p, f) => objectChoiceLists(p, f, project),
        objectCopy,
        objectEditorColorTools,
        objectEditorMerge,
        objectEditorMultiLists,
        objectEditorRawSkin,
        objectEditorWtsTwoTabs,
        objectEditorWtsWriteFail,
        objectFieldFocus,
        objectFilePicker: (p, f) => objectFilePicker(p, f, project),
        objectLayout: (p, f) => objectLayout(p, f, project),
        objectListKept: (p, f) => objectListKept(p, f, project),
        objectListSuffix,
        objectManagerLive,
        objectManagerSkin,
        objectNewFromCustom,
        objectOneFile,
        objectPickerSuffix,
        objectPreview: (p, f) => objectPreview(p, f, project),
        objectStandardList: (p, f) => objectStandardList(p, f, project),
        objectsWhileOpening,
        objectTooltipPreview,
        objectValueRange,
        oldLocalFiles,
        packAttributes,
        packLocaleTables,
        packNoGameTables,
        pageCrash,
        paletteMouse,
        pasteWaitsForSizes,
        pathingImport,
        pathingSquare,
        placeObjects,
        placerAndCampaign,
        playerStarts: (p, f) => playerStarts(p, f, project),
        playerSyncRefused,
        popcornFx,
        prefabs,
        problemsIgnore,
        problemsLive,
        problemsMeleeSetting,
        realMapSave,
        rebuildCli,
        releaseCommand,
        renameAcrossMap,
        replaceUndoLife,
        replayFolder,
        replayLayer,
        resizeDooV13,
        resizeLimits,
        resizeRefusedShadows,
        resizeUndo,
        resizeUndoQuiet,
        resizeUnreadable,
        scriptGenerated,
        scriptGuard,
        scriptQuestionsOnSwitch,
        shadowLeftOut,
        shadowTextureOrder,
        shouldHaves,
        sizeReport,
        soundEditorColorTools,
        soundEditorKeys,
        soundFilePlayer,
        soundNumbersRefused,
        sourceControlCancel,
        sourceControlHistory,
        sourceControlMerge,
        sourceControlMergeProject,
        specialDoodads,
        staleEditors,
        startDeleteUndo,
        startGoldPalette,
        startPreviewFollow,
        stringsBeforeListing,
        stringsUnreadable,
        subterrains,
        syncSafety,
        syncUnsaved,
        tabsBeforeListing,
        techTree,
        techtreeRandomLevels,
        terraceTools,
        terrainLayoutEditor,
        terrainModelTexture,
        terrainSelectCameras,
        terrainSettingsEdit,
        terrainTabKeys,
        terrainWiring,
        testMapWithoutGame,
        testRecorder,
        testTrace,
        textEditorCrlfReload,
        textEditorOwnCommon,
        textEditorTabs,
        textureSizes,
        tileCleanup,
        tilesetUnreadable,
        tilesInPlace,
        tileTemplate,
        toggleGroups,
        toolbarNarrow,
        translationTable,
        triggerCodeWarning,
        triggerFolders,
        triggerMultiSelect,
        triggerParamColorTools,
        triggersAndAi,
        triggerTemplates,
        triggerTree,
        triggerValueLimits,
        triggerViewsFreed,
        truncatedChapter,
        turtleCliffSave,
        typedFieldSave,
        unitAnimVariety,
        unitEditRederives,
        unitProperties,
        unreadableChapter,
        verify3Steps,
        viewCommands,
        viewModes,
        viewStateReopen,
        vjassCheck,
        waterPathing,
        waterTools,
        wholeMapGround,
        windowResizeEdges,
        workbenchState,
        workspaceTrust,
        worldEditorReal,
        worldEditorSync,
      };
      // Several, comma separated, run one after the other in this app (the gate's --failed reruns a part's failed checks so).
      const names = only.split(",").filter(Boolean);
      const unknownOnly = names.filter((n) => !Object.hasOwn(onlyChecks, n));
      if (unknownOnly.length || !names.length) throw new Error(`no check "${unknownOnly.join(", ") || only}" for --only: ${Object.keys(onlyChecks).join(", ")}, graphics`);
      const res = await runWithCrashRecovery({
        checks: names.map((name) => ({ name, label: name, fn: onlyChecks[name] })),
        runOne: (item, curPage) => {
          safeEventsLen = curPage.events.length;
          return item.fn(curPage, found);
        },
        afterOne: async (item, curPage, before) => {
          await leftOpen(curPage, item.name, found);
          failedChecks.note(item.name, found.length - before);
        },
        noteFailure: (item, n) => failedChecks.note(item.name, n),
        getState: () => ({ page, exited }),
        restart: restartApp,
        found,
      });
      if (res.crashed) failedChecks.crashed = true;
      if (page) found.push(...problems(res.crashed ? page.events.slice(0, safeEventsLen) : page.events));
      if (!res.crashed && exited() !== null) found.push(`the app exited with ${exited()}`);
      page?.ws.close();
      return found;
    }

    // The later parts have no project checks: those are part 1's.
    let summary = null, opened = null;
    if (part === null || part === 1) {
      const { info, onDisk, opened: editors } = await projectChecks(page, found, { project, before, wanted, packed });
      opened = editors;
      if (process.argv.includes("--only=graphics")) {
        await graphicsModes(page, found).catch((e) => found.push(`graphics modes: ${e.message}`));
        found.push(...problems(page.events));
        page.ws.close();
        return found;
      }
      console.log(`  took ${((Date.now() - checkEnded) / 1000).toFixed(1)} s: start, build and the project checks`);
      checkEnded = Date.now();
      summary = `${info.files.length} files in "${info.name}", ${onDisk.length} opened`;
    } else {
      console.log(`  took ${((Date.now() - checkEnded) / 1000).toFixed(1)} s: start (part ${part} of ${PARTS})`);
      checkEnded = Date.now();
    }
    const { made, crashed } = await runChecks(() => ({ page, exited }), found, project, part, PARTS, restartApp, (curPage) => { safeEventsLen = curPage.events.length; });
    if (crashed) failedChecks.crashed = true;
    if (summary && made !== null) summary += `, ${made} new maps`;
    if (opened && process.argv.includes("--verbose")) for (const [file, r] of Object.entries(opened)) console.log(`  ${file}: ${lit(r)}`);
    if (page) found.push(...problems(crashed ? page.events.slice(0, safeEventsLen) : page.events));
    if (!crashed && exited() !== null) found.push(`the app exited with ${exited()}`);

    const shot = page ? await page.send("Page.captureScreenshot", { format: "png" }).catch(() => null) : null;
    if (shot) writeFileSync(join(work, "screen.png"), Buffer.from(shot.data, "base64"));
    page?.ws.close();
    console.log(summary ?? `part ${part} of ${PARTS}: the project checks are part 1's`);
    return found;
  } finally {
    await stop();
    // The app gone before its settings folder goes (it may still write there while it ends). On Linux stop() has
    // killed its process group already (SIGKILL; exited() stays null for a process ended by a signal); on Windows
    // child.kill() ends it and the exit is heard a moment later. The retries cover a write still landing.
    if (appStarted && !LINUX) await until("the app to end", () => exited() !== null, 10000).catch(() => {});
    rmSync(configDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

/** The project checks: the mini map's project opened, every file in its editor, saved unchanged, packed as the CLI
 *  packs it, an edit packed, the map unpacked as it came. */
async function projectChecks(page, found, { project, before, wanted, packed }) {
  const path = JSON.stringify(project);
  // The real backend reads the project.
  await page.evaluate(`w3.workspace.open(${path})`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root != null`));
  const info = await page.evaluate(`(() => { const p = w3.workspace.project(); return { name: p.name, root: p.root, files: w3.workspace.files().map((f) => f.path) }; })()`);
  const onDisk = [...before.keys()].filter((f) => f.startsWith("map/"));
  const listed = new Set(info.files);
  for (const f of onDisk) if (!listed.has(f)) found.push(`the app doesn't list ${f}`);

  // Every file in the editor the app picks for it.
  const opened = {};
  for (const file of onDisk) {
    const r = await page.evaluate(`(async () => {
      const path = ${lit(file)};
      try {
        await w3.editors.open(path);
        // [Refactored] Flush two animation frames for layout/paint instead of a blind 200 ms sleep per file (~3 s saved).
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const area = document.querySelector(".editor-area, .editors, main") ?? document.body;
        const text = area.innerText;
        return { active: w3.editors.activePath(), error: /Could not|couldn't open|Failed to|Error:/.test(text) ? text.slice(0, 200) : null, size: text.length, canvas: area.querySelectorAll("canvas").length, inputs: area.querySelectorAll("input, select, textarea, .cm-content").length, tab: document.querySelector(".tab.active")?.textContent ?? null };
      } catch (e) { return { failed: String(e) }; }
    })()`);
    opened[file] = r;
    if (r.failed) found.push(`${file}: ${r.failed}`);
    else if (r.error) found.push(`${file} shows an error: ${r.error}`);
    else if (r.active !== file) found.push(`${file} didn't open (active: ${r.active})`);
  }

  // Nothing was changed, so saving changes nothing.
  await page.evaluate(`w3.editors.saveAll()`);
  await page.evaluate(`w3.editors.closeAll()`);
  await settled(page);
  // The open converted the flat project into the split layout (layoutconvert.ts): its files compare as the app reads them.
  for (const [f, h] of before) {
    const now = mapHash(join(project, f));
    if (now === undefined) found.push(`${f} is gone`);
    else if (now !== h) found.push(`${f} changed without an edit`);
  }
  if (!existsSync(join(project, "map", "terrain", "terrain.json"))) found.push("opening the flat project didn't convert it into map/terrain/");

  // What the app packs is what the command line packs.
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${path}, output: ${lit(packed)} })`);
  await until("the pack", () => existsSync(packed));
  if (hash(packed) !== hash(wanted)) found.push("the app's map differs from the CLI's");

  // A change goes through the app into the map.
  const regions = "map/war3map.w3r.json";
  await page.evaluate(`(async () => {
    const text = await w3.workspace.readText(${lit(regions)});
    await w3.workspace.writeText(${lit(regions)}, text.replace("Middle", "Edited"));
  })()`);
  const edited = join(work, "edited.w3x");
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${path}, output: ${lit(edited)} })`);
  const inMap = spawnSync(cli, ["cat", edited, "war3map.w3r"]);
  if (inMap.status !== 0 || !inMap.stdout.includes("Edited")) found.push("the edit didn't reach the map");

  // The app unpacks a map into what it came from.
  const unpacked = join(work, "unpacked");
  await page.evaluate(`w3.backend.invoke("project_unpack", { map: ${lit(wanted)}, dir: ${lit(unpacked)}, allowIncomplete: false, install: "none" })`);
  // The triggers compare by what they pack to: unpacked without the game's TriggerData they stay raw, the fixture has
  // the trigger folders.
  const again = triggersAsPacked(unpacked);
  const expected = triggersAsPacked(FIXTURE);
  // The unpack writes the split terrain layout: its flat and derived files compare as the app reads them.
  for (const [f, h] of expected) if ((again.get(f) ?? mapHash(join(unpacked, "map", f))) !== h) found.push(`unpacking changed ${f}`);

  const unsaved = await page.evaluate(`w3.editors.unsavedPaths()`);
  if (unsaved.length) found.push(`unsaved after saving: ${unsaved.join(", ")}`);
  return { info, onDisk, opened };
}

/** The full run's checks after the project checks, in its order: [check, the name its failure is reported under, and
 *  "project" for a check that takes the scratch project's folder]. Each makes what it needs (a map of its own, mostly)
 *  and runs alone with --only too, so a split run (--part=k/n) deals them to its apps as smoke-parts.mjs cuts this list:
 *  n runs of about the same length, by the seconds in app-smoke-times.json. A new check goes anywhere in here (and
 *  into the --only map); one that needs what another left behind belongs inside that check instead. The checks
 *  themselves are in the module of their area, smoke/<area>.mjs (imported at the top of this file). */
const CHECKS = [
  [newMaps, "new maps"],
  [terrainWiring, "terrain wiring"],
  [placeObjects, "place objects"],
  [mcpStartMove, "start location moved by a tool"],
  [mcpPlayerAndOpenGround, "MCP set_player and explain_open_ground"],
  [atmosphereTools, "sky and weather tools"],
  [meleeByHand, "melee by hand"],
  [mcpGuides, "MCP guides"],
  [mcpForestChain, "MCP forest clumps and doodad chains"],
  [waterPathing, "water pathing"],
  [waterTools, "water tools"],
  [terraceTools, "terrace tools"],
  [heightMapTools, "height map tools"],
  [tileTemplate, "tile template"],
  [terrainSettingsEdit, "terrain settings edit"],
  [tilesetUnreadable, "tileset unreadable"],
  [tilesInPlace, "terrain in place"],
  [liveWatch, "live watch"],
  [tileCleanup, "tile cleanup"],
  [sourceControlCancel, "source control cancel"],
  [sourceControlHistory, "source control history"],
  [sourceControlMerge, "source control merge"],
  [sourceControlMergeProject, "source control merge of a map"],
  [mergeConflictList, "merge conflict list"],
  [mergeHookPalette, "merge hook palette"],
  [objectsWhileOpening, "objects while opening"],
  [testMapWithoutGame, "test map"],
  [heightsPreserve, "height tools (heightsPreserve)"],
  [heightsUniform, "height tools (heightsUniform)"],
  [heightsLimits, "height tools (heightsLimits)"],
  [pasteWaitsForSizes, "height tools (pasteWaitsForSizes)"],
  [prefabs, "prefabs"],
  [mcpLimits, "mcp limits"],
  [mcpEditSwitch, "mcp edit switch"],
  [flyingHeights, "flying heights"],
  [gridDefault, "grid default"],
  [fpsOverlay, "fps overlay"],
  [specialDoodads, "special doodads"],
  [startPreviewFollow, "start preview"],
  [artModeReload, "art mode reload"],
  [wholeMapGround, "whole-map ground"],
  [packAttributes, "pack attributes"],
  [packLocaleTables, "pack locale tables"],
  [translationTable, "translation table"],
  [destructableFlags, "destructable flags"],
  [areaLevels, "area levels"],
  [areaReplaceCt0, "area replace (custom tilesets 0)"],
  [cameraEditing, "camera editing"],
  [cameraMouseDrags, "camera mouse drags"],
  [terrainSelectCameras, "terrain select and cameras"],
  [viewModes, "view modes"],
  [terrainTabKeys, "terrain tab keys"],
  [toggleGroups, "toggle groups"],
  [toolbarNarrow, "toolbar narrow"],
  [unitProperties, "unit properties"],
  [doodadTilt, "doodad tilt"],
  [viewCommands, "view commands"],
  [itemTablesAccess, "item tables"],
  [mapInfoColorTools, "Map Properties colour tools"],
  [objectEditorColorTools, "Object Editor colour tools"],
  [codePageStrings, "code page string table"],
  [codePageTextEditor, "code page text editor"],
  [codePageChoice, "map text encoding"],
  [codePageOtherEditors, "map text encoding, other editors"],
  [mapShapeTools, "map shape tools"],
  [mcpDescribeStyle, "describe_style and the reading tools"],
  [objectListSuffix, "object list suffix"],
  [objectPickerSuffix, "object picker suffix"],
  [objectNewFromCustom, "new object from a custom one"],
  [objectTooltipPreview, "tooltip preview"],
  [commandCard, "command card"],
  [balanceTable, "balance table"],
  [techTree, "tech tree"],
  [balanceFight, "balance fight calculator"],
  [triggerParamColorTools, "trigger parameter colour tools"],
  [explorerDrag, "explorer drag"],
  [explorerNativeDrag, "explorer native drag"],
  [explorerRealFiles, "explorer real files"],
  [objectEditorMerge, "object editor merge"],
  [objectEditorMultiLists, "object editor multi lists"],
  [hotExit, "hot exit"],
  [unitEditRederives, "unit edit rederives"],
  [doodadUndoShadows, "doodad undo shadows"],
  [minimapPanelToggles, "minimap panel toggles"],
  [leakLint, "leak lint"],
  [analysisLayers, "analysis layers"],
  [fairnessReport, "fairness report per start"],
  [cinematicTimeline, "cinematic timeline"],
  [mapDiff, "map diff"],
  [replayFolder, "replay folder"],
  [replayLayer, "replay layer"],
  [testRecorder, "test recorder"],
  [testTrace, "test trace"],
  [triggerTemplates, "trigger templates"],
  [triggerCodeWarning, "trigger code warning"],
  [triggerValueLimits, "trigger value limits"],
  [triggerViewsFreed, "trigger views freed"],
  [mapInfoUndoKept, "Map Properties undo"],
  [itemDrops, "item drops"],
  [dropOverview, "drop overview"],
  [campTint, "camp tint"],
  [cliffLevelSpecials, "cliff level specials"],
  [ashenvaleCliffs, "Ashenvale cliffs"],
  [unitAnimVariety, "unit animation variety"],
  [techtreeRandomLevels, "techtree random levels"],
  [triggersAndAi, "triggers and AI"],
  [problemsIgnore, "problems ignore"],
  [problemsLive, "problems live"],
  [problemsMeleeSetting, "problems melee setting"],
  [viewStateReopen, "view state reopen"],
  [staleEditors, "stale editors"],
  [scriptGuard, "script guard"],
  [vjassCheck, "vJASS check"],
  [worldEditorSync, "World Editor sync"],
  [worldEditorReal, "World Editor (real)"],
  [scriptQuestionsOnSwitch, "script questions on switch"],
  [scriptGenerated, "script generated"],
  [resizeUndo, "resize undo"],
  [resizeDooV13, "resize doo v13"],
  [resizeUndoQuiet, "resize undo quiet"],
  [resizeLimits, "resize limits"],
  [resizeRefusedShadows, "resize refused shadows"],
  [resizeUnreadable, "resize unreadable"],
  [flatProjectOpens, "flatProjectOpens"],
  [subterrains, "subterrains"],
  [terrainLayoutEditor, "terrainLayoutEditor"],
  [shadowLeftOut, "shadow left out"],
  [dataSafety, "data safety"],
  [checkpointsView, "checkpoints view"],
  [extensionsLive, "extensions live"],
  [workspaceTrust, "workspace trust"],
  [fileScope, "file scope"],
  [unreadableChapter, "unreadable chapter"],
  [truncatedChapter, "truncated chapter"],
  [chapterTerrainInCampaign, "chapter terrain in campaign"],
  [pathingImport, "pathing import"],
  [pathingSquare, "pathing square"],
  [configSafety, "config safety"],
  [syncSafety, "sync safety"],
  [syncUnsaved, "sync unsaved"],
  [workbenchState, "workbench state"],
  [shouldHaves, "should-haves"],
  [placerAndCampaign, "placer and campaign"],
  [campaignPresets, "campaign presets"],
  [campaignStrings, "campaign strings"],
  [chapterObjects, "chapter objects"],
  [editorExtras, "editor extras"],
  [objectValueRange, "object value range"],
  [triggerMultiSelect, "trigger multi-select"],
  [triggerFolders, "trigger folders"],
  [triggerTree, "check trigger tree"],
  [luaNames, "Lua names"],
  [luaGuiTriggers, "Lua GUI triggers"],
  [importArtReload, "import art reload"],
  [importPathTab, "import path tab"],
  [importTextureMove, "import texture move"],
  [importSortImages, "import sort and images"],
  [importWriteOrder, "import write order"],
  [importListCleanup, "import list cleanup"],
  [groundTextureReload, "ground texture reload"],
  [importedBlightWaterReload, "imported blight and water reload"],
  [earlyPageErrors, "early page errors"],
  [pageCrash, "page crash"],
  [importWarnings, "import warnings"],
  [objectManagerLive, "object manager live"],
  [findUsages, "find usages"],
  [renameAcrossMap, "rename across the map"],
  [objectEditorRawSkin, "object editor raw skin"],
  [objectManagerSkin, "object manager skin"],
  [objectFieldFocus, "object field focus"],
  [objectOneFile, "object one file"],
  [oldLocalFiles, "old local files"],
  [niceToHaves, "nice-to-haves"],
  [byHand, "by hand"],
  [soundEditorKeys, "sound editor keys"],
  [soundEditorColorTools, "sound editor colour tools"],
  [typedFieldSave, "typed field save"],
  [aiNumbersRefused, "aiNumbersRefused"],
  [aiAllBut, "aiAllBut"],
  [aiClientSetup, "aiClientSetup"],
  [lightNumbersRefused, "lightNumbersRefused"],
  [lightTangents, "lightTangents"],
  [lightSideBar, "Lighting side bar"],
  [aiTestRun, "Test AI"],
  [soundNumbersRefused, "soundNumbersRefused"],
  [campaignNumbersRefused, "campaignNumbersRefused"],
  [aiDocTools, "aiDocTools"],
  [dropChancesRefused, "dropChancesRefused"],
  [turtleCliffSave, "TurtleRock cliff save"],
  [cliffTypeList, "cliff type list"],
  [editDuringSave, "edit during save"],
  [moduleFunctions, "module functions"],
  [derivedAfterDeletes, "derived after deletes"],
  [derivedSaveQueue, "derived save queue"],
  [derivedSaveTaken, "derived save taken"],
  [rebuildCli, "rebuild cli"],
  [cliCheck, "cli check"],
  [addPathReady, "add path ready"],
  [doodadSnapOnLoad, "doodad snap on load"],
  [mcpReplaceSnap, "mcp replace after snap"],
  [mcpReplaceUnitsRoom, "mcp replace units room"],
  [replaceUndoLife, "replace undo life"],
  [doodadRulesEdit, "doodad rules on edit"],
  [mineStartGrid, "mine and start grid"],
  [modelViewerTextures, "model viewer textures"],
  [shadowTextureOrder, "shadow texture order"],
  [terrainModelTexture, "terrain model texture"],
  [modelViewerTileset, "model viewer tileset"],
  [classicRefusal, "classic refusal"],
  [objectCopy, "object copy"],
  [verify3Steps, "verify 3 steps"],
  [graphicsModes, "graphics modes"],
  [keyChords, "key chords"],
  [keybindings, "keybindings"],
  [paletteMouse, "palette mouse"],
  [gameReadsOnce, "game reads"],
  [fastGameTransfer, "fast game transfer"],
  [filesProject, "files project"],
  [soundFilePlayer, "sound file player"],
  [editorTabRaces, "editor tabs", "project"],
  [playerStarts, "player starts", "project"],
  [objectFilePicker, "object file picker", "project"],
  [objectChoiceLists, "object choice lists", "project"],
  [objectLayout, "object editor layout", "project"],
  [objectListKept, "object list kept", "project"],
  [objectStandardList, "object standard list", "project"],
  [objectPreview, "object preview", "project"],
  [realMapSave, "real map save"],
  [mapPropertiesPriorities, "map properties priorities"],
  [moveTextsToTable, "move texts to string table"],
  [stringsBeforeListing, "strings before the file list"],
  [stringsUnreadable, "strings unreadable"],
  [tabsBeforeListing, "tabs before the file list"],
  [drawCalls, "draw calls"],
  [objectEditorWtsWriteFail, "Object Editor wts write failure"],
  [windowResizeEdges, "window resize edges"],
  [importListWriteFail, "import list write failure"],
  [sizeReport, "size report"],
  [releaseCommand, "release command"],
  [startGoldPalette, "start gold by the palette"],
  [floatingDoodads, "floating doodads"],
  [foliage, "foliage"],
  [popcornFx, "PopcornFX effects"],
  [hdWeather, "HD weather"],
  [fogOverSkyAndParticles, "fog over sky and particles"],
  [groundLights, "ground lights"],
  [mapSizeUi, "map size by the UI"],
  [mapNumberTyping, "map number typing"],
  [keptScriptStarts, "kept script starts"],
  [packNoGameTables, "pack without the game's tables"],
  [objectEditorWtsTwoTabs, "Object Editor wts in two tabs"],
  [campaignFieldFocus, "campaign number field focus"],
  [startDeleteUndo, "start delete and undo"],
  [editorUndoStacks, "editor undo stacks"],
  [contextLoss, "context loss"],
  [glContextRestore, "WebGL context restored"],
  [textureSizes, "texture sizes"],
  [jassLiveNames, "jass live names"],
  [textEditorOwnCommon, "text editor own common.j"],
  [textEditorTabs, "text editor Tab keys"],
  [textEditorCrlfReload, "text editor CRLF reload"],
  [playerSyncRefused, "player sync refused"],
  [inOrderOffMain, "in order off main"],
  [fileCommandsOffMain, "file commands off main"],
];

/** Which checks found problems, for W3_SMOKE_RESULT: the gate's --failed runs those again instead of the whole part.
 *  A problem found outside a check (the project checks, the page's errors) is "unattributed": then the part reruns. */
const failedChecks = {
  names: [], attributed: 0, crashed: false,
  note(name, problems) { if (problems > 0) { this.names.push(name); this.attributed += problems; } },
  /** Written where W3_SMOKE_RESULT says, once the run ended normally (a run that crashed writes none: all of it reruns). */
  write(found) {
    if (!process.env.W3_SMOKE_RESULT || this.crashed) return;
    writeFileSync(process.env.W3_SMOKE_RESULT, JSON.stringify({ failedChecks: this.names, unattributed: found.length - this.attributed }) + "\n");
  },
};

/** The checks of `part` of `parts` (all of them without a part), one after the other. Returns { made, crashed } where
 *  `made` is how many maps newMaps made (null when it isn't among them). */
async function runChecks(getState, found, project, part, parts, restartApp, beforeEach) {
  const names = CHECKS.map(([check]) => check.name);
  const mine = part === null ? CHECKS : splitParts(names, parts, SECONDS, { first: PROJECT_CHECKS_SECONDS })[part - 1].map((i) => CHECKS[i]);
  let made = null;
  // --skip=<check functions' names>: left out (the gate does that while the user's game runs in the prefix JassHelper uses).
  // The cut above was made on all checks, so the others stay in their parts.
  const skip = (process.argv.find((x) => x.startsWith("--skip="))?.slice(7) ?? "").split(",").filter(Boolean);
  const unknown = skip.filter((n) => !names.includes(n));
  if (unknown.length) throw new Error(`--skip: no check ${unknown.join(", ")}`);
  const toRun = [];
  for (const [check, label, wants] of mine) {
    if (skip.includes(check.name)) { console.log(`${label}: skipped (--skip)`); continue; }
    toRun.push({ name: check.name, label, check, wants });
  }
  const res = await runWithCrashRecovery({
    checks: toRun,
    runOne: async (item, curPage) => {
      beforeEach(curPage);
      const got = await (item.wants === "project" ? item.check(curPage, found, project) : item.check(curPage, found));
      if (item.check === newMaps) made = got;
      return got;
    },
    afterOne: async (item, curPage, before) => {
      await leftOpen(curPage, item.name, found);
      failedChecks.note(item.name, found.length - before);
    },
    noteFailure: (item, n) => failedChecks.note(item.name, n),
    getState,
    restart: restartApp,
    found,
  });
  return { made, crashed: res.crashed };
}

// A run of its own (not one of a gate's steps, W3_GATE_STEP) takes a place in the gates' queue (the main checkout's
// target/gate-queue, tests/gate-lib.mjs withGateQueue) as a gate that isn't exclusive: a batch gate, which runs alone,
// waits for it and it for the gate; runs of other checkouts go on beside it, one of this checkout waits (they share
// its folders). W3_GATE_QUEUE=0 or --no-queue: not queued. Shell wait loops on `pgrep -x node` don't work under Node 26
// (its process is named node-MainThread), which is why this is here.
const ownQueue = !process.env.W3_GATE_STEP && process.env.W3_GATE_QUEUE !== "0" && !process.argv.includes("--no-queue") && !buildOnly;
// The map corpus is read-only (scripts/corpus-guard.mjs): a run that changed it fails.
const corpusRoot = process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps");
async function guardedRun() {
  // The run's folder is its alone: another run in it (a gate's parts without folders of their own) would delete this
  // one's project, settings and webview storage under its feet, and the checks would fail by turns.
  const holder = holdFolder(work, repo);
  if (holder) throw new Error(`another app smoke run (process ${holder.pid}, ${holder.repo}, since ${holder.since}) uses ${work}: give this one its own W3_SMOKE_DIR`);
  process.on("exit", () => releaseFolder(work));
  const before = buildOnly ? null : corpusListing(corpusRoot);
  const found = await run(); // top-level run
  const changed = found && corpusProblem(corpusRoot, before);
  if (changed) found.push(changed);
  return found;
}
try {
  const found = ownQueue
    ? await withGateQueue(join(mainCheckout(repo), "target", "gate-queue"), { repo, exclusive: false }, (m) => console.log(`app smoke: ${m}`), () => guardedRun())
    : await guardedRun();
  if (found === null) {
    console.log("app build ok");
    process.exit(0);
  }
  for (const p of found) console.error(`FAIL ${p}`);
  failedChecks.write(found);
  if (failedChecks.names.length) console.log(`failed checks: ${failedChecks.names.join(",")}`);
  console.log(found.length ? `${found.length} problems` : "app smoke ok");
  // Wine servers left running from this repository (reported, never killed: the prefix may be the user's).
  for (const line of wineserverReport([repo, mainCheckout(repo)])) console.log(line);
  process.exit(found.length ? 1 : 0);
} catch (e) {
  console.error(`FAIL ${e.message}`);
  process.exit(1);
}

// The checks' modules (smoke/) use the helpers above and below: these are the ones they import.
export { app, basename, bridgeDir, build, chmodSync, cli, CLIENT_HOME, closeTerrainSettings, colorButtonStaysOpen,
  contextMenuItem, copyFileSync, countFrames, cpSync, dirname, editTriggerTree, exe, exeName, existsSync, FIXTURE,
  fixtureTriggerData, framesDrawn, game, gameName, gamePath, Hands, hash, heightKit, heightRowsOf, inflateSync,
  installArgs, isAbsolute, join, limits, LINUX, lit, mainCheckout, mapFileExists, mapFileThere, mapHash, mapPicture, mcpTool,
  meanColour, mkdirSync, networkInterfaces, NEW_MAP_DERIVED, NEW_MAP_FILES, NEW_MAP_FLAT, NEW_MAPS,
  openTerrainSettings, part, pixelsApart, plainGridView, problems, readdirSync, readDiskFile, readFileSync,
  readMapFile, readMapJson, readTriggerTree, REAL_WE, relative, renameSync, repo, resetViewSettings, resolve,
  restoreTriggerTree, restoreWindow, retype, rmSync, run, scriptOnDisk, setScriptMode, settled, settledMapPicture,
  SHOWN_CANVAS, sleep, smokeId, snapshot, Socket, soon, spawnSync, startApp, statSync, symlinkSync, tmpdir,
  triggersAsPacked, triggersOnDisk, truncateSync, typeInto, unfold, until, walk, WE_REAL, work, writeFileSync,
  writeMapFile, writeTriggerTree };
