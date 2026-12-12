// The terrain viewer's commands that act on a terrain editor: opening it, showing a point or an object for the Object
// Manager, the View commands and the view's key commands run from the palette, object heights, the Advanced switches,
// Reset Height Field, Adjust Cliff Levels, the Replace commands, Remove Unused Tiles, Export Minimap and Item Drops.

import { type PlacedRef } from "../../lib/terrain/pickmatch";
import type { Disposable, W3Api } from "../../extensions/api";
import { type ViewCommands } from "./toolhost";
import { setSwitch, SWITCH_DEFAULTS, switchedOn } from "./switches";
import { parseHeight } from "./objheights";
import { exportMinimap, type ExportOptions } from "./minimapexport";
import { AREA_COMMAND, FACE_COMMAND, HELD_COMMANDS, KEY_COMMANDS } from "./selectionkeys";
import { askResetHeight, randomSettings, type ResetHeightRequest } from "./resetheight";
import { askReplace, replaceTitle, type ReplaceRequest } from "./replace";
import { ITEM_DROPS_DOC } from "./dropstab";
import { DROP_OVERVIEW_DOC } from "./dropoverviewtab";
import { projectTerrain } from "./editorshare";
import type { BackendCommand } from "../../extensions/backendcommands";
import { mapMatch, mapNameMd5, REPLAY_EXTENSIONS, type RecordedMap, type ReplayData } from "./replaydata";
import { folderReport, mapIdentity, mergedOrders, recordedLabel, recordedMaps, rememberedEntry } from "./replayfolder";
import { loadRecordedTest, recordingsFolder } from "./recordedtest";
import { recordingKey } from "../../lib/recording";
import type { TerrainHost } from "./host";
import { recentCommits } from "./mapdiffsource";
import { registerHeightMapCommands } from "./heightmapcmds";

const GRIDS = ["none", "small", "medium", "large"];
/** The file dialogs' filter for replays: the game's and the NetEase platform's. */
const REPLAY_FILTER = { name: "Replays (.w3g, .nwg)", extensions: REPLAY_EXTENSIONS };
/** The file dialog's filter for a map file Replay: This Project Is Also Map… records. */
const MAP_FILTER = { name: "Maps (.w3x, .w3m)", extensions: ["w3x", "w3m"] };
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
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
  ["w3.terrain.toggleDoodadDensity", (v) => why(v.toggleLayer("analysisDensity"))],
  ["w3.terrain.toggleBlockedPathing", (v) => why(v.toggleLayer("analysisBlocked"))],
  ["w3.terrain.toggleStartDistance", (v) => why(v.toggleLayer("analysisDistance"))],
  ["w3.terrain.toggleReplayOrders", (v) => why(v.toggleLayer("replayOrders"))],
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

export function registerEditorCommands(w3: W3Api, host: TerrainHost): Disposable[] {
  const { toolGroups, liveEditor, refuseLostView, editorOf, ownEditor } = host;
  /** The terrain editor in front, the project's terrain opened first when none is; null when another project opened
   *  meanwhile (`same` false). */
  const frontView = async (same: () => boolean): Promise<ViewCommands | null> => {
    const terrainPath = projectTerrain(w3);
    if (!terrainPath) throw new Error("This project has no war3map.w3e.");
    let active = w3.editors.activePath();
    if (!active || !toolGroups.editors.get(active)) {
      await w3.editors.open(terrainPath, "w3.terrainViewer");
      await liveEditor("read");
      if (!same()) return null;
      active = w3.editors.activePath();
    }
    const view = active ? toolGroups.editors.get(active)?.viewCommands : undefined;
    if (!view) throw new Error("Switch to a terrain editor first.");
    await view.ready();
    return same() ? view : null;
  };
  return [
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
      const look = toolGroups.editors.get(projectTerrain(w3) ?? "")?.look;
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
      const view = toolGroups.editors.get(projectTerrain(w3) ?? "")?.viewCommands;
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
      const view = toolGroups.editors.get(projectTerrain(w3) ?? "")?.viewCommands;
      if (!view) throw new Error("The terrain editor didn't open.");
      // Opened just now, the editor may still be loading its placed objects.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const loaded = await Promise.race([view.ready().then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 30000); })]);
      clearTimeout(timer);
      if (!loaded) throw new Error("The terrain editor is still loading the placed objects. Try again in a moment.");
      if (w3.workspace.project()?.root !== root || toolGroups.editors.get(projectTerrain(w3) ?? "")?.viewCommands !== view) return;
      const why = view.deletePlaced({ id: typeof ref?.id === "string" ? ref.id : undefined, editorId: typeof ref?.editorId === "number" ? ref.editorId : undefined, x, y });
      if (why) throw new Error(why);
    }),
    // Terrain: Compare with Commit…: the commit is picked from the recent ones that changed the map (given: a revision, for
    // scripts and tests). The view tints what differs from it and marks the objects; nothing is written.
    w3.commands.register("w3.terrain.compareWithCommit", async (given?: unknown) => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.editors.get(path)?.viewCommands : undefined;
      if (!path || !view) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      let rev = typeof given === "string" && given.trim() ? given.trim() : undefined;
      if (!rev) {
        const listed = await recentCommits(w3);
        if ("message" in listed) { void w3.window.showInfo(listed.message); return; }
        if (!listed.commits.length) { void w3.window.showInfo("This repository has no commits that changed the map yet."); return; }
        const picked = await w3.window.quickPick<string>([
          { label: "Last commit (HEAD)", description: listed.commits[0].short, detail: listed.commits[0].subject, value: "HEAD" },
          ...listed.commits.map((c) => ({ label: `${c.short} ${c.subject}`, description: `${c.date} ${c.author}`, value: c.hash })),
        ], { placeholder: "Compare the map with the state of a commit" });
        if (!picked?.value) return;
        rev = picked.value;
      }
      // Another tab may have come to the front, or this one closed, while the commit was picked.
      if (toolGroups.editors.get(path)?.viewCommands !== view) return;
      const why = await view.compareWithCommit(rev);
      if (why) void w3.window.showInfo(why);
    }),
    w3.commands.register("w3.terrain.stopComparing", () => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.editors.get(path)?.viewCommands : undefined;
      if (!view) throw new Error("Switch to a terrain editor first.");
      view.stopComparing();
    }),
    // The View commands act on the terrain editor in front: another tab's would change what no one sees.
    ...viewCommandList.map(([id, run]) => w3.commands.register(id, async () => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.editors.get(path)?.viewCommands : undefined;
      if (!view) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      const why = await run(view);
      if (why) void w3.window.showInfo(why);
    })),
    // Replay: Open… (palette): a replay's orders on the Replay layer of the terrain editor in front, the project's terrain
    // opened first when none is. `given`: the replay's path (scripts and tests), else the file dialog. A replay recorded
    // on a map of another name is said first and shown only if the person goes on. True when shown.
    w3.commands.register("w3.terrain.replayOpen", async (given?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const path = typeof given === "string" && given ? given : await w3.window.pickFile({ title: "Open a replay", filters: [REPLAY_FILTER] });
      if (!path) return false;
      const data = await w3.backend.invoke<ReplayData>("replay_read", { path });
      // Another project opened during the read or the question: the replay isn't shown in it.
      const same = () => w3.workspace.project()?.root === project.root;
      if (!same()) return false;
      // This map's by its file name or a hash of a packed map file (a NetEase replay names the file by its MD5).
      const { identity } = await mapIdentity((c, a) => w3.backend.invoke(c as BackendCommand, a), project.root, project.default_output);
      if (!same()) return false;
      if (!mapMatch(data, identity)) {
        const md5 = mapNameMd5(data.mapPath);
        const theirs = md5 ? `a map file whose MD5 is ${md5}, which no packed or recorded map of this project has` : data.mapPath.split(/[\\/]/).pop();
        const go = await w3.window.confirm(`This replay was recorded on ${theirs}, and the open map is ${project.default_output.split(/[\\/]/).pop()}: its orders may not fit this map. Show them anyway?`, "Show", 60_000);
        if (!go || !same()) return false;
      }
      const view = await frontView(same);
      if (!view) return false;
      const no = view.openReplay(data, path);
      if (no) throw new Error(no);
      for (const w of data.warnings) void w3.window.showInfo(w);
      return true;
    }),
    // Replay: Open Folder… (palette): every replay in a folder that was played on the open map, as one heat map of all their
    // orders and, in the legend, the expansions taken and the starts' first buildings (replayfolder.ts; `w3proj replay
    // <folder>` prints the same). The others are skipped and counted. The legend says how far the reading is and has a
    // Cancel; what was read until then is shown. `given`: the folder (scripts and tests), or `{ folder, countMaps,
    // anyMap }` (the legend's button that counts another map name's replays as this map's), else the folder dialog.
    // True when shown.
    w3.commands.register("w3.terrain.replayOpenFolder", async (given?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const same = () => w3.workspace.project()?.root === project.root;
      const asked = given && typeof given === "object" ? given as { folder?: unknown; countMaps?: unknown; anyMap?: unknown; remember?: unknown } : {};
      const count = { countMaps: Array.isArray(asked.countMaps) ? asked.countMaps.filter((n): n is string => typeof n === "string") : [], anyMap: asked.anyMap === true };
      const named = typeof given === "string" ? given : typeof asked.folder === "string" ? asked.folder : "";
      const folder = named || await w3.window.pickFolder({ title: "Open a folder of replays" });
      if (!folder || !same()) return false;
      // "…and remember": the group's map name (or the MD5 it is) recorded in w3proj.toml, so the next read counts it.
      if (typeof asked.remember === "string" && asked.remember) {
        await w3.backend.invoke("replay_map_source_add", { root: project.root, entry: { from: "remembered", ...rememberedEntry(asked.remember) } });
        if (!same()) return false;
      }
      const view = await frontView(same);
      if (!view) return false;
      let stop = false;
      const no = view.beginReplayFolder(folder, () => { stop = true; });
      if (no) throw new Error(no);
      let done;
      try {
        done = await folderReport(w3, folder, { progress: (d, t) => view.progressReplayFolder(d, t), cancelled: () => stop, ...count });
      } finally {
        view.endReplayFolder();
      }
      if (!same()) return false;
      const shown = view.openReplayFolder(mergedOrders(done.read), done.report, folder);
      if (shown) throw new Error(shown);
      void w3.window.showInfo(done.report.summary);
      return true;
    }),
    // Replay: This Project Is Also Map… (palette): a map file whose replays count as this project's (by its SHA-1 and
    // MD5), recorded in w3proj.toml [[replay.maps]] beside the import source: for a project imported before Studio
    // recorded it, or another version of the map. `given`: the map file (scripts and tests), else the file dialog.
    // The entry recorded (`added` false when the project knew the map), or null when cancelled.
    w3.commands.register("w3.terrain.replayAlsoMap", async (given?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const file = typeof given === "string" && given ? given : await w3.window.pickFile({ title: "A map file this project also is (its replays count as this map's)", filters: [MAP_FILTER] });
      if (!file || w3.workspace.project()?.root !== project.root) return null;
      const done = await w3.backend.invoke<{ added: boolean; entry: RecordedMap }>("replay_map_source_add", { root: project.root, file });
      const name = baseName(file);
      void w3.window.showInfo(done.added ? `Replays of ${name} now count as this map (recorded in w3proj.toml).` : `This project knows ${name} already: its replays count as this map.`);
      return done;
    }),
    // Replay: Recorded Maps… (palette): the map identities replays are matched by besides the project's own packed
    // files, as a list; one picked is removed after a yes. `given`: `{ remove: <an entry as listed> }` (scripts and
    // tests). The list as it is after, or null when cancelled.
    w3.commands.register("w3.terrain.replayMaps", async (given?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const invoke = (c: string, a: Record<string, unknown>) => w3.backend.invoke(c as BackendCommand, a);
      const got = await recordedMaps(invoke, project.root);
      if (got.error) throw new Error(`w3proj.toml can't be read: ${got.error}`);
      let entry = given && typeof given === "object" ? (given as { remove?: RecordedMap }).remove : undefined;
      if (!entry) {
        if (!got.maps.length) { void w3.window.showInfo(`This project records no map file for replays${got.problems.length ? ` (${got.problems.length} entr${got.problems.length === 1 ? "y" : "ies"} of w3proj.toml passed over)` : ""}. Replay: This Project Is Also Map… adds one.`); return got.maps; }
        const from: Record<string, string> = { import: "imported from", added: "added", remembered: "remembered from a replay folder" };
        const picked = await w3.window.quickPick(got.maps.map((m) => ({
          label: m.file ?? m.name ?? m.md5 ?? m.sha1 ?? "?",
          description: `${from[m.from] ?? m.from}${m.date ? `, ${m.date.slice(0, 10)}` : ""}`,
          detail: [m.sha1 ? `SHA-1 ${m.sha1}` : "", m.md5 ? `MD5 ${m.md5}` : ""].filter(Boolean).join("  ") || "matched by name",
          value: m,
        })), { placeholder: "The maps whose replays count as this project's: pick one to remove it" });
        if (!picked?.value) return null;
        if (!await w3.window.confirm(`Stop counting the replays of ${recordedLabel(picked.value)} as this map?`, "Remove", 60_000)) return null;
        entry = picked.value;
      }
      if (w3.workspace.project()?.root !== project.root) return null;
      await w3.backend.invoke("replay_map_source_remove", { root: project.root, entry });
      return (await recordedMaps(invoke, project.root)).maps;
    }),
    // Replay: Convert… (palette): a copy of a replay with another map path in its settings (w3proj::replay::convert_file,
    // as `w3proj replay convert`), e.g. a NetEase replay (.nwg, its map named by the file's MD5) for the game's own map
    // folder. The path offered is `maps\<file name>` of the project's packed map when the replay names it by its hash,
    // else the replay's own. The input is never written; an output that is there is replaced only after a yes.
    // `given`: `{ input, mapPath, output, force }` (scripts and tests), else the dialogs. The result, or null when
    // cancelled. Whether the game plays the file is not tested: the message says so.
    w3.commands.register("w3.terrain.replayConvert", async (given?: unknown) => {
      const g = given && typeof given === "object" ? given as { input?: unknown; mapPath?: unknown; output?: unknown; force?: unknown } : {};
      const str = (v: unknown) => (typeof v === "string" && v ? v : "");
      const input = str(g.input) || await w3.window.pickFile({ title: "Convert a replay", filters: [REPLAY_FILTER] });
      if (!input) return null;
      const data = await w3.backend.invoke<ReplayData>("replay_read", { path: input });
      let offer = data.mapPath;
      const project = w3.workspace.project();
      if (project) {
        const { hashed } = await mapIdentity((c, a) => w3.backend.invoke(c as BackendCommand, a), project.root, project.default_output);
        const md5 = mapNameMd5(data.mapPath);
        const hit = hashed.find((h) => (md5 && h.md5 === md5) || (data.mapSha1 && h.sha1 === data.mapSha1));
        if (hit) offer = `maps\\${hit.path.split(/[\\/]/).pop()}`;
      }
      const mapPath = str(g.mapPath) || (await w3.window.inputBox({ prompt: `The map path to write (now ${data.mapPath}), as the game stores it`, value: offer }))?.trim();
      if (!mapPath) return null;
      let output = str(g.output);
      let force = g.force === true;
      if (!output) {
        const stem = input.replace(/\.[^.\\/]*$/, "");
        output = await w3.window.pickSaveFile({ title: "Write the converted replay", defaultPath: `${stem}-converted.w3g`, filters: [{ name: "Replays (.w3g)", extensions: ["w3g"] }] }) ?? "";
        if (!output) return null;
        if (!force && await w3.backend.invoke<boolean>("fs_exists", { path: output })) {
          if (!await w3.window.confirm(`${output.split(/[\\/]/).pop()} is there already. Replace it?`, "Replace", 60_000)) return null;
          force = true;
        }
      }
      const done = await w3.backend.invoke<{ fromPath: string; mapPath: string; bytes: number }>("replay_convert", { input, output, mapPath, force });
      void w3.window.showInfo(`Wrote ${output.split(/[\\/]/).pop()}: map path ${done.fromPath} → ${done.mapPath}. Our reader reads it whole; whether the game plays it is not tested.`);
      return done;
    }),
    // Replay: Open Recorded Test… (palette): the newest recording Test Map's recorder (setting testMap.recordUnits)
    // wrote for this map in the game's CustomMapData, as unit paths and deaths on the Replay layer, with a replay opened
    // before. `given`: the recordings folder (scripts and tests), else the game's. True when shown; none found is said.
    w3.commands.register("w3.terrain.replayOpenRecorded", async (given?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const same = () => w3.workspace.project()?.root === project.root;
      let folder = typeof given === "string" && given ? given : "";
      if (!folder) {
        const install = w3.settings.get<string>("game.installDir") ?? "C:\\Program Files (x86)\\Warcraft III";
        folder = recordingsFolder(await w3.backend.invoke<string>("game_maps_folder", { install }));
      }
      const found = await loadRecordedTest((cmd, args) => w3.backend.invoke(cmd, args), folder, recordingKey(project.default_output));
      if (!same()) return false;
      if ("none" in found) { void w3.window.showInfo(found.none); return false; }
      const view = await frontView(same);
      if (!view) return false;
      const no = view.openRecording(found.rec, folder);
      if (no) throw new Error(no);
      if (found.rec.stopped) void w3.window.showInfo(`Recording read in part: ${found.rec.stopped}.`);
      return true;
    }),
    // Cinematic: Show Timeline (the Trigger Editor's command and context menu run this with the selected trigger): the trigger
    // `{ id, name }` on a time line in the terrain view (opened first), with a scrubber and Play. Null when shown, else the
    // plain reason it isn't (custom script, no cinematic action), which is also said.
    w3.commands.register("w3.terrain.cinematicShow", async (given?: unknown) => {
      const ref = given as { id?: unknown; name?: unknown } | undefined;
      if (typeof ref?.id !== "number" || typeof ref.name !== "string") throw new Error("w3.terrain.cinematicShow takes a trigger as { id, name }.");
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const same = () => w3.workspace.project()?.root === project.root;
      const view = await frontView(same);
      if (!view) return null;
      const why = await view.showCinematic({ id: ref.id, name: ref.name });
      if (why && same()) void w3.window.showInfo(why);
      return why;
    }),
    // So do the view's key commands, run otherwise than by their keys in the view.
    ...[...KEY_COMMANDS].map((id) => w3.commands.register(id, () => {
      const path = w3.editors.activePath();
      const view = path ? toolGroups.editors.get(path)?.viewCommands : undefined;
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
      const view = (w3.editors.activePath() ? toolGroups.editors.get(w3.editors.activePath()!)?.heightCommands : undefined) ?? toolGroups.editors.get(projectTerrain(w3) ?? "")?.heightCommands;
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
      const view = (w3.editors.activePath() ? toolGroups.editors.get(w3.editors.activePath()!)?.heightCommands : undefined) ?? toolGroups.editors.get(projectTerrain(w3) ?? "")?.heightCommands;
      if (!view) throw new Error("Switch to a terrain editor first.");
      const mean = view.uniformDefaultHeight();
      if (mean === null) { void w3.window.showInfo("No doodads are selected: select doodads or destructables first."); return; }
      const why = await view.setUniformHeights(mean);
      if (why) void w3.window.showInfo(why);
    }),
    w3.commands.register("w3.terrain.resetFixedObjectHeights", () => {
      const view = (w3.editors.activePath() ? toolGroups.editors.get(w3.editors.activePath()!)?.heightCommands : undefined) ?? toolGroups.editors.get(projectTerrain(w3) ?? "")?.heightCommands;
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
      const reset = path ? toolGroups.editors.get(path)?.resetVariations : undefined;
      if (!reset) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      if (!reset()) void w3.window.showInfo("The map has no ground tiles to reset.");
    }),
    // Reset Height Field and Adjust Cliff Levels (the World Editor's Advanced menu): the terrain editor in front. Unlike
    // the World Editor's, each is one undo step, so neither asks "cannot be undone" first. Reset Height Field shows its
    // dialog (flat or Random), or does `given` as it is (scripts and tests).
    w3.commands.register("w3.terrain.resetHeightField", async (given?: ResetHeightRequest) => {
      const path = w3.editors.activePath();
      const ground = path ? toolGroups.editors.get(path)?.wholeMapGround : undefined;
      if (!ground) throw new Error("Switch to a terrain editor first.");
      refuseLostView(path);
      let req = given && typeof given === "object" ? given : undefined;
      if (!req) {
        req = await askResetHeight() ?? undefined;
        if (!req) return;
        // The editor may have closed, or its view been lost, while the dialog was open.
        if (toolGroups.editors.get(path!)?.wholeMapGround !== ground) return;
        refuseLostView(path);
      }
      const random = randomSettings(req);
      const r = ground.resetHeightField(random);
      if (typeof r === "string") void w3.window.showWarning(r);
      else if (r === 0) void w3.window.showInfo(random ? "Nothing changed: the variation is 0 and the smoothing had nothing to smooth." : "The ground is flat over its cliff levels already.");
    }),
    ...registerHeightMapCommands(w3, host),
    w3.commands.register("w3.terrain.adjustCliffLevels", async (given?: number) => {
      const path = w3.editors.activePath();
      const ground = path ? toolGroups.editors.get(path)?.wholeMapGround : undefined;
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
        if (toolGroups.editors.get(path!)?.wholeMapGround !== ground) return;
      }
      const r = ground.adjustCliffLevels(by);
      if (typeof r === "string") void w3.window.showWarning(r);
      else if (r === 0 && by !== 0) void w3.window.showInfo(by > 0 ? "The cliff levels are as high as they go already." : "The cliff levels are at level 0 already.");
    }),
    // Replace Cliff Type, Tiles, Doodads, Units: the dialog, or `req` as given (scripts and tests). How many changed.
    ...([["w3.terrain.replaceCliffType", "cliffs"], ["w3.terrain.replaceTiles", "tiles"], ["w3.terrain.replaceDoodads", "doodads"], ["w3.terrain.replaceUnits", "units"]] as const)
      .map(([id, kind]) => w3.commands.register(id, async (given?: ReplaceRequest) => {
        const path = w3.editors.activePath();
        const at = path && toolGroups.editors.has(path) ? path : projectTerrain(w3);
        const replacer = at ? toolGroups.editors.get(at)?.replaceTypes : undefined;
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
        if (toolGroups.editors.get(at)?.replaceTypes !== replacer) throw new Error("The terrain editor closed meanwhile; nothing was replaced.");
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
    // Opens the Item Drops tab, with the terrain editor its drops are in; "selection": on what that editor has selected.
    w3.commands.register("w3.terrain.itemDrops", async (what?: unknown) => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const root = w3.workspace.project()?.root;
      if (!toolGroups.editors.get(projectTerrain(w3) ?? "")?.dropSource) await w3.commands.execute("w3.terrain.open");
      // Another project meanwhile: its tab shows its own map.
      if (w3.workspace.project()?.root !== root) return;
      if (what === "selection") {
        const path = projectTerrain(w3) ?? "";
        const src = toolGroups.editors.get(path)?.dropSource;
        if (src) {
          toolGroups.pendingDrops = { path, entries: src.selection() };
          toolGroups.dropsRequests.fire(toolGroups.pendingDrops);
        }
      }
      await w3.editors.open(ITEM_DROPS_DOC, "w3.itemDrops");
    }),
    // Opens the Drop Tables overview, with the terrain editor its drops are in.
    w3.commands.register("w3.terrain.dropOverview", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const root = w3.workspace.project()?.root;
      if (!toolGroups.editors.get(projectTerrain(w3) ?? "")?.dropSource) await w3.commands.execute("w3.terrain.open");
      if (w3.workspace.project()?.root !== root) return;
      await w3.editors.open(DROP_OVERVIEW_DOC, "w3.dropOverview");
    }),
  ];
}
