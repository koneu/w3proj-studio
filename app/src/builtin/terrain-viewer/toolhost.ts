import type { PlacedRef } from "../../lib/terrain/pickmatch";
import type { ReplaceTypes } from "./replace";
import type { RandomHeights } from "../../lib/terrain/wholemap";
import type { HeightExport, HeightImage, HeightPlace, ImportOptions, ImportResult } from "../../lib/terrain/heightmap";
import type { ToolShape } from "../../lib/terrain/shapes";
import type { Shown, TerrainLook, ToggleLayer, ViewSet } from "./viewmodes";
import type { MinimapPanel } from "./minimappanel";
import type { Recording } from "../../lib/recording";
import type { ReplayData } from "./replaylayer";
import type { FolderReport } from "./replayfolder";
// The "w3.terrain" service: tool groups other extensions add to the terrain
// editor (see extensions/services.ts). Open editors follow registrations.
// Also picks a point on the map for other modules (trigger parameters).

import type { TerrainService, TerrainToolGroup } from "../../extensions/services";
import { Listeners } from "../../lib/listeners";
import type { DropsSource } from "./dropstab";
import type { Fragment } from "../../lib/terrain/fragment";
import type { DiffState } from "./mapdifflayer";

/** The View commands of one open terrain editor. Each returns what to tell the person when it can't run, else null. */
export interface ViewCommands {
  /** Pans to the next (`step` 1, the default) or previous (-1) of the selected objects, keeping the distance; frames a
   *  selected area of ground. */
  viewSelection(step?: 1 | -1): string | null;
  viewEntireMap(): void;
  selectInPalette(): Promise<string | null>;
  /** View In Object Manager (the World Editor's F1): the first selected object's row in the Object Manager, shown and
   *  selected; the answer is why not. */
  viewInObjectManager(): Promise<string | null>;
  /** A View item (Pathing - Naval and Ground, Height Map, Camera Objects, Camera Bounds, Regions, Light Ranges,
   *  Doodads, Units, Water, Blight): flips it and returns whether it's on now. In game view nothing changes, and the answer is why. */
  toggleLayer(layer: ToggleLayer | "water"): boolean | string;
  /** Replay: Open…'s replay (as the backend's replay_read reads it, from `from`) shown on the Replay layer, which turns
   *  on. Null when done, else why not (game view). */
  openReplay(data: ReplayData, from: string): string | null;
  /** Replay: Open Folder…: the Replay layer turns on and its legend says a folder is being read (`progress` says how far,
   *  its Cancel calls `onCancel`). Null when done, else why not (game view). `endReplayFolder` ends the reading's line. */
  beginReplayFolder(from: string, onCancel: () => void): string | null;
  progressReplayFolder(done: number, total: number): void;
  endReplayFolder(): void;
  /** The folder's replays read: all their orders as a heat map and the report in the legend. As openReplay. */
  openReplayFolder(merged: ReplayData, report: FolderReport, from: string): string | null;
  /** Replay: Open Recorded Test…'s recording (lib/recording.ts, from the folder `from`) shown on the Replay layer, with a
   *  replay opened before: unit paths and deaths. As openReplay. */
  openRecording(rec: Recording, from: string): string | null;
  /** Cinematic: Show Timeline: the GUI trigger `ref` laid out on a time line in a strip along the bottom of the view, with a
   *  scrubber and Play / Pause that move the view's camera (cinematiclayer.ts). Null when shown, else the plain reason it
   *  isn't (custom script, no cinematic action, no such trigger). */
  showCinematic(ref: { id: number; name: string }): Promise<string | null>;
  /** The Replay layer's scrubber (orders up to `upToMs`) and heat map box, as a person sets them. */
  setReplay(opts: { upToMs?: number; heat?: boolean }): void;
  /** Lighting, Weather and Fog Effects, which are settings: as toggleLayer. */
  toggleSetting(which: "lighting" | "weather" | "fog"): Promise<boolean | string>;
  /** View > Terrain: textured, wireframe, hidden, and round again. Returns what it is now, or why not (game view). */
  cycleTerrain(): TerrainLook | string;
  /** Sky: the next of the game's skies, none after the last. Null when done, else why not. */
  cycleSky(): string | null;
  /** Lock to Game View Settings (V): returns whether game view is on now. */
  toggleGameView(): Promise<boolean>;
  /** Small, Medium or Large Grid Display: the same size again switches the grid off. Returns the grid shown now, or why not (game view). */
  toggleGrid(size: "small" | "medium" | "large"): "none" | "small" | "medium" | "large" | string;
  /** View > Grid's key (G): none, large, medium, small and round again (viewcmds.ts nextGrid). Answers as toggleGrid. */
  cycleGrid(): "none" | "small" | "medium" | "large" | string;
  /** Cycle Random Groups - Next (1) or Previous (-1): objects placed from a random group show the unit, building or item
   *  the group's next line puts there, then the question mark again. Says what is shown now. */
  cycleRandomGroups(step: 1 | -1): Promise<string>;
  /** Edit > Select Next / Previous in List, Move Up / Down in List: on the open tab's object list (Regions, Cameras).
   *  Null when done, else why not. */
  listCommand(cmd: "next" | "previous" | "up" | "down"): string | null;
  /** A named object of a tab's list (the Regions or Cameras tab, by its group id): the tab comes to the front and does
   *  the action (TerrainToolGroupInstance.itemAction); no name: only the tab. Null when done, else why not. */
  groupItemAction(group: string, name: string | null, action: "select" | "rename" | "delete", to?: string): Promise<string | null>;
  /** Resolves once the placed objects are loaded (the first load and any reload after a save). */
  ready(): Promise<void>;
  /** Terrain: Compare with Commit: tints what differs from the map as the git commit `rev` (HEAD: the last one) holds
   *  it, and marks added, removed and moved objects; view state only. Null when done, else why not. */
  compareWithCommit(rev: string): Promise<string | null>;
  /** Terrain: Stop Comparing. */
  stopComparing(): void;
  /** Deletes one placed object (as the Delete key does: one undo step) found by id, creation number and position. Null when done, else why not. */
  deletePlaced(ref: { id?: string; editorId?: number; x: number; y: number }): string | null;
  /** One of the view's key commands (camera, selection, clipboard: index.ts KEY_COMMANDS) as its key would do it,
   *  once; true when it did something. */
  keyCommand(id: string): boolean;
  /** What is chosen and what is shown (game view sets the choice aside), for the status line and tests; `sunShadows`
   *  the last frame's real shadows (HD: cast or not, the shadow map's texel on the ground, how many objects cast). */
  state(): Omit<ViewSet, "lighting" | "fog" | "weather"> & { gameView: boolean; shown: Shown; camera: { target: [number, number, number]; distance: number; yaw: number; pitch: number; fov: number; aspect: number; farZ: number; roll: number; nearZ: number | null }; sunShadows: { drawn: boolean; texel: number; casters: number }; shadowImages: number;
    /** The Cinematic timeline strip (cinematiclayer.ts). */
    cinematic: import("./cinematiclayer").CinematicState;
    /** Whether shadows are drawn: View > Shadows, or game view (which draws them whatever that says). */
    shadowsDrawn: boolean;
    /** The minimap panel: shown, its picture in, the view's outline on it (picture pixels). */
    minimap: ReturnType<MinimapPanel["state"]>;
    /** Corners of the solid marks drawn per set (the Camera Objects layer's "cameras", the open tab's "tab"). */
    /** `variant`: which Stand its model plays (animvariety), `phase`: its start moment. */
    unitModels: { model: string; picked: boolean; x: number; y: number; z: number; variant: number; phase: number }[];
    shapes: Record<string, number>;
    /** Rings drawn per named set (the light ranges' "lights", the open tab's "tab": the selected cameras' circles). */
    rings: Record<string, number>;
    /** The selected placed objects: type and position. */
    selection: { id: string; position: number[] }[];
    /** The map comparison (mapdifflayer.ts): what it found, for the status line and tests. */
    mapDiff: DiffState };
}

/** The object height commands of one open terrain editor, on what is selected there. Each returns what to tell the person, or null when it was done. */
export interface HeightCommands {
  /** Set Uniform Doodad Heights: the selected doodads to one height (world units; their mean height when none is given, as the World Editor does). */
  setUniformHeights(height?: number): Promise<string | null>;
  /** Reset Selected Doodad Heights: the selected objects with a height of their own back onto the ground. */
  resetFixedHeights(): string | null;
  /** The selected doodads' mean height (uniformDefaultHeight), for a prompt's start value; null with none selected. */
  uniformDefaultHeight(): number | null;
}

/** Reset Height Field and Adjust Cliff Levels on one open terrain editor's whole map, each one undo step: how many
 *  corners changed (0: nothing to do), or why it was refused (nothing changed then). */
export interface WholeMapGround {
  /** Flat over the cliff levels, or with `random` the World Editor's Random (lib/terrain/wholemap.ts randomizeHeightField). */
  resetHeightField(random?: RandomHeights | null): number | string;
  adjustCliffLevels(by: number): number | string;
  /** How far the cliff levels can move (lib/terrain/wholemap.ts cliffShiftRange). */
  range(): { min: number; max: number };
}

/** Height maps on one open terrain editor (lib/terrain/heightmap.ts): the corners of an area, the picture of their
 *  heights, and an import as one undo step. */
export interface HeightMapGround {
  /** The corners of a shape (null: the whole map) as a place; null when the shape holds no corner of the map. */
  place(shape: ToolShape | null): HeightPlace | null;
  /** The 16-bit picture of the place's ground heights (`cliffs`: the cliff levels' part in them). */
  export(place: HeightPlace, cliffs: boolean): Promise<{ png: Uint8Array; info: HeightExport }>;
  /** Sets the place's heights from a picture: how many corners changed and were cut off at the stored word's ends, or
   *  why it was refused (nothing changed then). One undo step. */
  import(place: HeightPlace, img: Pick<HeightImage, "width" | "height" | "grey">, options: ImportOptions): ImportResult | string;
}

type Point = { x: number; y: number; object?: unknown };
type PickObjects = { file: "units" | "doodads"; accept(entry: unknown): boolean; radius?: number };

/** Per-editor commands, queries and drop source exposed by one open terrain editor on `doc.path`. */
export interface RegisteredTerrainEditor {
  look: (x: number, y: number, ref?: PlacedRef) => void;
  resetVariations: () => boolean;
  wholeMapGround: WholeMapGround;
  heightMap: HeightMapGround;
  settleView: () => Promise<void>;
  viewCommands: ViewCommands;
  heightCommands: HeightCommands;
  replaceTypes: ReplaceTypes;
  /** Save Selection as Prefab and Place Prefab (prefabcommands.ts). */
  prefabs: PrefabSource;
  dropSource?: DropsSource;
}

/** What the prefab commands need of one open terrain editor. */
export interface PrefabSource {
  /** The area of ground drawn (with its objects if so chosen), else the selected objects; null with nothing selected. */
  selection(): Promise<Fragment | null>;
  /** Starts placing a prefab as a paste is placed (its keys turn and mirror it, each click one undo step); why it
   *  can't, or null. */
  place(fragment: Fragment, name: string): string | null;
  /** The game's ground tiles by id (an empty map when Terrain.slk can't be read). */
  tileNames(): Promise<Map<string, string>>;
}

export class TerrainToolRegistry implements TerrainService {
  private groups: TerrainToolGroup[] = [];
  private listeners = new Set<() => void>();
  /** The pick in progress: its prompt and how it ends. */
  picking: { prompt: string; objects?: PickObjects; finish(p: Point | undefined): void } | null = null;

  /** Set by the open terrain editor: its live placements. */
  livePlacements: (() => { units: unknown[] | null; doodads: unknown[] | null }) | null = null;

  placedObjects() { return this.livePlacements?.() ?? null; }

  /** Set by the open terrain editor: its regions and cameras as its tabs hold them. */
  liveLists: (() => Promise<{ regions: readonly unknown[] | null; cameras: readonly unknown[] | null }>) | null = null;

  listedObjects() { return this.liveLists?.() ?? Promise.resolve(null); }

  private editListeners = new Set<(what: { terrain: boolean; objects: boolean }) => void>();

  onDidEdit(listener: (what: { terrain: boolean; objects: boolean }) => void) {
    this.editListeners.add(listener);
    return { dispose: () => { this.editListeners.delete(listener); } };
  }

  /** Called by the open terrain editor after each edit, undo and redo: tells the onDidEdit listeners (one that throws
   *  doesn't stop the others or the edit). */
  edited(what: { terrain: boolean; objects: boolean }) {
    for (const l of [...this.editListeners]) {
      try { l(what); } catch (e) { console.error(e); }
    }
  }

  /** Open terrain editors registered by their document path. */
  readonly editors = new Map<string, RegisteredTerrainEditor>();

  registerEditor(path: string, entry: RegisteredTerrainEditor): { dispose(): void } {
    const prev = this.editors.get(path);
    this.editors.set(path, entry);
    if (entry.dropSource || prev?.dropSource) this.dropSourcesChanged.fire();
    return {
      dispose: () => {
        if (this.editors.get(path) !== entry) return;
        this.editors.delete(path);
        if (entry.dropSource) this.dropSourcesChanged.fire();
      },
    };
  }
  /** A point to show once the terrain editor has opened. */
  pendingLook: [number, number, PlacedRef?] | null = null;
  /** A drops source came or went (an editor opened, closed or reopened). */
  readonly dropSourcesChanged = new Listeners<void>();
  /** What the Item Drops tab is asked to edit (the Selection panel's Edit drops…): the objects, in the editor of `path`. */
  readonly dropsRequests = new Listeners<{ path: string; entries: readonly unknown[] }>();
  /** The last request, for a tab that opens because of it (taken by it). */
  pendingDrops: { path: string; entries: readonly unknown[] } | null = null;

  /** `open` brings up the terrain editor (for pickPoint). */
  constructor(private open: () => Promise<void>) {}

  registerToolGroup(group: TerrainToolGroup) {
    this.groups.push(group);
    this.listeners.forEach((l) => l());
    return {
      dispose: () => {
        this.groups = this.groups.filter((g) => g !== group);
        this.listeners.forEach((l) => l());
      },
    };
  }

  async pickPoint(opts: { prompt: string; objects?: PickObjects }): Promise<Point | undefined> {
    this.picking?.finish(undefined);
    const result = new Promise<Point | undefined>((resolve) => {
      this.picking = {
        prompt: opts.prompt, objects: opts.objects,
        finish: (p) => { this.picking = null; this.listeners.forEach((l) => l()); resolve(p); },
      };
    });
    this.listeners.forEach((l) => l());
    try {
      await this.open();
    } catch (e) {
      this.picking?.finish(undefined);
      throw e;
    }
    return result;
  }

  /** Registered groups in tab order. */
  all(): TerrainToolGroup[] {
    return [...this.groups].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  /** Calls `l` whenever groups are added or removed, or a pick starts or ends; returns the unsubscribe. */
  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
