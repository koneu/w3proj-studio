// Contracts of the services built-in extensions provide (w3.services). Only
// types live here: users depend on the contract, not on the provider's code.

import type { HostElement, HostKeyboardEvent, HostMouseEvent } from "./domtypes";
import type { TriggerTemplate } from "../lib/triggers/templates";

/** "w3.mcpEdits", provided by the MCP Server: how AI tools change a project. An edit can be undone,
 *  is refused while anything is unsaved, and only reaches files under map/. */
export interface McpEditsService {
  /** `change` reads what it needs through `read` and gives the new texts of the files (null: the file goes). Nothing
   *  else runs between the reads and the write. Resolves false if that changed nothing.
   *  `follow` runs after the edit and after its undo, for files derived from these.
   *  The edit belongs to one opening of a project: `startedIn` (lib/formats/mapdoc.ts projectOpening, taken where the
   *  tool started its work), by default the one open at the call. Once another is open it reads and writes nothing
   *  more and rejects. */
  edit(title: string, change: (read: (path: string) => Promise<string | null>) => Promise<{ path: string; text: string | null }[]>, follow?: (undoing: boolean) => Promise<void>, startedIn?: string | null): Promise<boolean>;
  /** Like `edit`, resolving with the edit's id (null: nothing changed), for `undoEdit`. `held`: files whose unsaved
   *  editors hold the change themselves (EditorInstance.live): their unsaved changes don't refuse it, and it never
   *  writes them. */
  editRecord?(title: string, change: (read: (path: string) => Promise<string | null>) => Promise<{ path: string; text: string | null }[]>, follow?: (undoing: boolean) => Promise<void>, startedIn?: string | null, opts?: { held?: readonly string[] }): Promise<number | null>;
  /** The newest edit's id (the one an undo takes back), null for none. */
  newest?(): number | null;
  /** Takes back edit `id` while it is the newest; its title, or null (nothing undone) when another edit is the newest.
   *  `held` as for editRecord. */
  undoEdit?(id: number, opts?: { held?: readonly string[] }): Promise<string | null>;
}

export const MCP_EDITS_SERVICE = "w3.mcpEdits";

/** "w3.objects", provided by the Object Editor. */
export interface ObjectsService {
  /** The object browser (search, facets, field filters) over one or more
   *  object kinds ("w3u", "w3t", "w3b", "w3d", …) with a tab per kind,
   *  including the map's custom objects. Shown over `host`. */
  pick(host: HostElement, opts: { title: string; kinds: string[]; extra?: { id: string; name: string }[]; remember?: string; /** A turning 3D view of the highlighted object beside the list. */ preview?: boolean }): Promise<PickedObject | undefined>;
  /** Icon of an object (custom ids use the map's own art, else their base's) as a data URL, or null. */
  icon(kind: string, id: string): Promise<string | null>;
  /** Display name of an object id (custom objects: the map's name), searching `kinds` (default: all). */
  name(id: string, kinds?: string[]): Promise<string | undefined>;
  /** The map's saved object data of one kind ("w3u", …) as the Object Editor shows it: war3map.<kind> with the fields and
   *  objects of its Skin file (war3mapSkin.<kind>); null when neither is there. Unsaved changes of an open editor aren't in it. */
  savedObjects(kind: string): Promise<{ custom?: readonly unknown[]; original?: readonly unknown[] } | null>;
  /** The file browser: a model or image from the map's imports or the game; null when cancelled. */
  pickFile(host: HostElement, opts: { title: string; kind: "model" | "image"; current: string }): Promise<string | null>;
  /** The game's sound labels to choose from; null when cancelled. */
  pickSoundLabel(host: HostElement, opts: { title: string; current: string }): Promise<string | null>;
  /** The game's music (the labels of UI\\SoundInfo\\Music.slk) to choose from; null when cancelled. */
  pickMusic(host: HostElement, opts: { title: string; current: string }): Promise<string | null>;
  /** An image of the map's imports or the game as a data URL, or null. */
  image(path: string): Promise<string | null>;
  /** The object editor's control for a field holding object ids (one, or a comma list). */
  objectField(host: HostElement, opts: { kinds: string[]; list: boolean; current: string; onCommit: (value: string) => void }): HostElement;
  /** The map's own objects that placed objects of these types need: the custom ones among `ids` and whatever
   *  they refer to, abilities and the like, however far. Taken from the open map at copy time, to be handed to
   *  `bringTypes` in whichever map is open when the objects are pasted. */
  typesFor(ids: readonly string[], root?: string): Promise<CopiedObject[]>;
  /** Makes sure the open map has copied types: those it has the same are used, the rest are added, and when it
   *  has other content under an id the user decides (keep, overwrite, new ids). One edit, one undo. Resolves
   *  with the ids that changed (old to new), or null if the user cancelled. */
  bringTypes(types: readonly CopiedObject[], label: string): Promise<Map<string, string> | null>;
  /** The open Object Editors' object data as they hold it now (unsaved changes included), by kind ("w3u", …), as in
   *  war3map.<kind>.json, with the shown name of each custom object; a kind without an open editor isn't there (the
   *  saved file is what there is then). */
  liveObjects(): Map<string, LiveObjectData>;
  /** After every edit, undo and redo in an Object Editor, and when one closes: its kind. */
  onDidEdit(listener: (kind: string) => void): { dispose(): void };
}

/** One kind's object data as an open Object Editor holds it (see ObjectsService.liveObjects). */
export interface LiveObjectData {
  custom: readonly LiveObject[];
  original: readonly LiveObject[];
  /** Custom objects' names as the editor shows them (by id), where it knows one. */
  names: ReadonlyMap<string, string>;
}
export interface LiveObject { id?: string; base: string; mods?: { field?: string; value: unknown }[]; sets?: { mods: { field?: string; value: unknown }[] }[] }

/** An object of the object data with its kind ("w3u", …), as copied. */
export type CopiedObject = import("../lib/objects/copydeps").Copied;

export interface PickedObject {
  /** The name as the browser listed it (a doodad's or destructable's with its tilesets). */
  label?: string;
  kind: string;
  id: string;
  /** Display name (the map's own name for custom objects). */
  name: string;
  /** Custom objects: the game object they're based on. */
  base?: string;
}

export const OBJECTS_SERVICE = "w3.objects";

/** "w3.terrain", provided by the Terrain Editor: tool groups from other
 *  extensions appear as tabs above the editor's toolbar. */
export interface TerrainService {
  /** Adds a tool group to every terrain editor (open now or later). */
  registerToolGroup(group: TerrainToolGroup): { dispose(): void };
  /** Opens the terrain editor and resolves with the next point clicked on the ground
   *  (undefined on Esc or when another pick starts). `prompt` is shown meanwhile. With
   *  `objects`, the nearest accepted placement (war3mapUnits.doo or war3map.doo entry) within
   *  `radius` of the pointer is ringed, and a click returns it as `object`. */
  pickPoint(opts: { prompt: string; objects?: { file: "units" | "doodads"; accept(entry: unknown): boolean; radius?: number } }):
    Promise<{ x: number; y: number; object?: unknown } | undefined>;
  /** The open terrain editor's placements as they are now (unsaved ones included), as in
   *  war3mapUnits.doo / war3map.doo JSON; null when no terrain editor is open, a list null while it isn't loaded
   *  (or couldn't be read: then the saved file is what there is). */
  placedObjects(): { units: unknown[] | null; doodads: unknown[] | null } | null;
  /** The open terrain editor's regions and cameras as its Regions and Cameras tabs hold them now (unsaved ones
   *  included), as in war3map.w3r / war3map.w3c JSON; null when no terrain editor is open, a list null when its tab
   *  isn't there (then the saved file is what there is). */
  listedObjects(): Promise<{ regions: readonly unknown[] | null; cameras: readonly unknown[] | null } | null>;
  /** After every edit, undo and redo in the open terrain editor (what it changed: the ground, placed objects, or
   *  neither: a region, a camera, …), and when it closes (told as placed objects changed: the saved files count again). */
  onDidEdit(listener: (what: { terrain: boolean; objects: boolean }) => void): { dispose(): void };
}

export const LIGHT_PREVIEW_SERVICE = "w3.lightPreview";
/** A light being edited in the Lighting side bar, for the terrain view to show: the project it belongs to, the time of
 *  day, and the model for the slot being edited (null: the view keeps its own for that one). */
export interface LightPreview { root: string; hour: number; terrain: import("../lib/model/dnclight").LightModel | null; unit: import("../lib/model/dnclight").LightModel | null }
export interface LightPreviewService {
  /** The light to show now, or null. */
  current(): LightPreview | null;
  onDidChange(listener: () => void): { dispose(): void };
}
export const TERRAIN_SERVICE = "w3.terrain";

export interface TerrainToolGroup {
  id: string;
  title: string;
  /** Tab order, lower first. */
  order?: number;
  /** No tab in the viewer's toolbar: the group only hooks into each editor. */
  hidden?: boolean;
  /** Called once per open terrain editor. */
  create(editor: TerrainEditorHandle): TerrainToolGroupInstance;
  /** With no terrain editor open (a rebuild after a tool's edit): what the instance's filterPathing would do,
   *  from the group's saved files. */
  filterSavedPathing?(cells: Uint8Array, width: number, height: number): Promise<void>;
}

export interface TerrainToolGroupInstance {
  /** The toolbar row shown while the group's tab is active. */
  toolbar: HostElement;
  activate?(): void;
  deactivate?(): void;
  /** Select In Tool Palette: makes this placed object's type the one the group's palette has chosen, as if picked there. False when the group can't use it. */
  select?(what: { kind: string; id: string; player?: number }): Promise<boolean>;
  /** Left button pressed on the map; return true to take the drag (no selection box). */
  pointerDown?(p: TerrainPointer): boolean;
  /** Pointer moved over the map (`p.down` while a taken drag is in progress). */
  pointerMove?(p: TerrainPointer): void;
  pointerUp?(p: TerrainPointer): void;
  pointerLeave?(): void;
  /** Keys while the map has focus; return true when handled. */
  keyDown?(e: HostKeyboardEvent): boolean;
  /** Cancel (Escape by default) while the tab is open: ends the tab's own business (placing, a selected region);
   *  false when it has none, and the view cancels its own. */
  cancel?(): boolean;
  /** Delete (Delete, Backspace by default) while the tab is open: deletes the tab's own selection; false when it has
   *  none, and the view deletes the selected objects. */
  deleteSelection?(): boolean;
  /** The group's object list (regions, cameras: the World Editor's Edit > Select Next / Previous in List, Move Up / Down
   *  in List): null when done, else why not. */
  listCommand?(cmd: "next" | "previous" | "up" | "down"): string | null;
  /** A palette command (lib/terrain/palettecmds.ts): a brush size or shape, the current player. True when the tab has
   *  that brush or player and took it, false when not (the key then does what else it is bound to). */
  paletteCommand?(cmd: import("../lib/terrain/palettecmds").PaletteCommand): boolean;
  /** One of the group's named objects (a region, a camera), for the Object Manager: selects and shows it, renames it to
   *  `to` or deletes it, as the group's own panel does (one undo step, unsaved). Null when done, else why not. */
  itemAction?(name: string, action: "select" | "rename" | "delete", to?: string): Promise<string | null>;
  /** After every edit, undo and redo, from any group. */
  changed?(what: { terrain: boolean; objects: boolean }): void;
  /** Adjusts the generated pathing map (flags per 32×32 cell, rows from the south) before it is shown or saved. */
  filterPathing?(cells: Uint8Array, width: number, height: number): void;
  /** filterPathing as it is now, unchanged by later edits: taken by a save right before it calls `save`, for the derived
   *  files it makes afterwards (which can wait behind a rebuild). Without it, the save's derived files use filterPathing
   *  as it is when they're made. One that throws (the group's file can't be read) leaves the stored pathing map as it is. */
  pathingFilterNow?(): (cells: Uint8Array, width: number, height: number) => void | Promise<void>;
  /** The group's unsaved content, for the terrain editor's snapshot (EditorInstance.backup); null when it has none.
   *  A group made with that content (TerrainEditorHandle.restored) starts from it, unsaved. */
  backup?(): string | null;
  /** A file the group keeps was saved elsewhere: takes it in place. Without this, the editor reopens. */
  reloadFile?(path: string): Promise<boolean>;
  /** The camera objects as the group holds them, unsaved edits included: the Camera Objects layer draws these, not the saved war3map.w3c. */
  cameraObjects?(): Promise<readonly import("../lib/terrain/cameras").CameraObject[]>;
  /** The regions as the group holds them, unsaved edits included: the Regions layer draws these, not the saved war3map.w3r. */
  regionObjects?(): Promise<readonly { left: number; bottom: number; right: number; top: number; color?: { red: number; green: number; blue: number } }[]>;
  /** Writes the group's own files; called on save after the map files. */
  save?(): Promise<void>;
  dispose?(): void;
}

export interface TerrainPointer {
  /** Ground point under the pointer (world units), or null off the map. */
  ground: [number, number, number] | null;
  event: HostMouseEvent;
  /** True while a drag taken by pointerDown is in progress. */
  down: boolean;
}

export interface TerrainView {
  target: [number, number, number];
  yaw: number;
  pitch: number;
  distance: number;
  fov: number;
  /** Looking through a camera object (setView only): its roll in radians and its near clipping; both are gone with
   *  the next setView without them, and the roll with the user turning the view. */
  roll?: number;
  nearZ?: number;
  /** setView only: a lens after the projection (lib/terrain/cameras.ts ViewLens; app-drive's World Editor eye), gone
   *  with the next setView without one. */
  lens?: import("../lib/terrain/cameras").ViewLens;
}

/** A split terrain's default corner as the Terrain Settings tab shows it. */
export interface DefaultCornerState {
  /** As map/terrain/terrain.json has it (saved). */
  saved: import("../lib/terrain/defaultcorner").CornerFields;
  /** As the open terrain has it: the one value of its corners outside every subterrain (the saved one when there are
   *  none); null when they differ (a save then refuses). */
  current: import("../lib/terrain/defaultcorner").CornerFields | null;
  /** How many corners lie outside every subterrain. */
  uncovered: number;
  /** Why it can't be changed now, or null. */
  refused: string | null;
}

/** The open terrain editor's document as other extensions edit it: the terrain and its palettes (tilesets, ground
 *  tiles, cliff types, the default corner), the placed objects, the editor's undo steps, pathing and Map Size. */
export interface TerrainDocumentHandle {
  /** The terrain being edited (live; see lib/terrain/w3e). */
  readonly terrain: import("../lib/terrain/w3e").Terrain;
  readonly editable: boolean;
  /** The unsaved content the group `group` kept (its `backup()`) that this editor is restored from; null: none. */
  restored?(group: string): string | null;
  /** The editor's document (the project's terrain: "map/war3map.w3e.txt"). */
  readonly path: string;
  /** Only some subterrains are open (Open Subterrains…): the ground tile and cliff lists, which are the whole map's,
   *  can only be appended to; reordering, removing and another tileset are refused. */
  readonly partial: boolean;
  /** The editor's own Undo and Redo (the Terrain Settings tab's, whose changes are this editor's edits). */
  undo(): void;
  redo(): void;
  /** Adds an undo step (and marks the document modified). */
  /** `listOps`: undo and redo only use `objects.insert` and `objects.remove`, which draw the change themselves. */
  pushEdit(e: { undo(): void; redo(): void; terrain: boolean; objects: boolean; listOps?: boolean }): void;
  /** The pathing map as generated from terrain and doodads; `filtered` applies the groups' filterPathing. */
  pathing(opts?: { filtered?: boolean }): Promise<{ cells: Uint8Array; width: number; height: number }>;
  /** Redraws the ground after corners of `terrain` were changed in place (during a stroke). */
  /** `corners`: the box of corners (x0, y0, x1, y1, inclusive) that are the only ones changed since the last call, if the caller knows. */
  terrainChanged(cliffs?: boolean, corners?: readonly [number, number, number, number] | null): void;
  /** Commits a finished terrain stroke as one undo step: `undo`/`redo` restore
   *  the corners; objects standing on the changed `corners` (indices) follow the
   *  ground; `cliffs` re-plans cliff and ramp models; `specials` (a cliff brush stroke) takes the special doodads
   *  that no longer fit their cliff out of war3map.doo in the same step, as the World Editor does. False when it was
   *  refused (Enforce Water Height Limits): the ground is as it was. */
  commitTerrain(stroke: { corners: number[]; undo(): void; redo(): void; cliffs?: boolean; specials?: boolean }): boolean;
  /** The ground tile of each cliff type number a corner can have, by the w3e's cliff list ("" for a cliff type the game
   *  doesn't define; empty until the game's cliff types are read). */
  cliffGroundTiles(): string[];
  /** The cliff type number the World Editor's cliff palette starts on, for new cliffs and water (-1: none known). */
  defaultCliffType(): number;
  /** For a stroke on the palette's default cliff type: appends the tileset's default cliff to a cliff list without it
   *  (as the World Editor's water brush does), then defaultCliffType's number. The next commitTerrain takes the addition
   *  into its undo step (and gives it back when it is refused); `takeBack` removes it when no stroke is committed. */
  claimDefaultCliffType(): { type: number; takeBack(): void };
  /** Every cliff type the game defines (CliffTypes.slk) and the ground tile it belongs to; empty until read. */
  gameCliffTypes(): { id: string; groundTile: string; upperTile?: string }[];
  /** Per entry of the w3e's cliff list: corners naming it, and cliff tiles drawn with it. Null until the game's cliff
   *  types are read. */
  cliffTypeUse(): { corners: number[]; tiles: number[] } | null;
  /** Adds one of the game's cliff types to the end of the cliff list (at most 15 entries, the numbers a corner can
   *  name); one undo step. Its number; throws with the reason when refused (nothing changes then). */
  addCliffType(id: string): number;
  /** Takes entry `index` out of the cliff list; one undo step. An entry in use needs `replacement` (another entry's
   *  number), which its corners get; the entries after it move up and their corners follow. The removed id; throws
   *  with the reason when refused (nothing changes then). */
  removeCliffType(index: number, replacement?: number): string;
  /** The game's tilesets with their own ground tiles (the tile list New Map gives them). */
  tilesets(): Promise<{ id: string; name: string; tiles: string[] }[]>;
  /** Changes the terrain's tileset (water, lighting, blight follow); one undo step. */
  setTileset(id: string): void;
  /** Replaces the ground tile list slot by slot (corners keep their slot; slots beyond the new
   *  list take its last tile); cliffs follow; one undo step. */
  replaceGroundTiles(tiles: string[]): void;
  /** The tileset Map Properties (war3map.w3i) names (null without map info), and setting it there. */
  mapTileset(): Promise<string | null>;
  setMapTileset(id: string): Promise<void>;
  /** Changes the w3e version the save writes (11 or 12); one undo step. Refused with the reason where 11 can't hold
   *  the map (lib/terrain/w3e.ts w3eVersionProblem; a split terrain's default corner too), with subterrains closed, or
   *  read-only. */
  setW3eVersion(version: number): Promise<void>;
  /** A split terrain's default corner (lib/terrain/defaultcorner.ts); null for a flat one. */
  defaultCorner(): Promise<DefaultCornerState | null>;
  /** Sets every corner outside all subterrains to `fields`, which the save then stores as the default corner; one undo
   *  step (none when they are that already). Refused with the reason (`DefaultCornerState.refused`, a field out of its
   *  range, a ground tile not in the list). */
  setDefaultCorner(fields: import("../lib/terrain/defaultcorner").CornerFields): Promise<void>;
  /** Index of the slot drawn as a ground tile type, adding it to the map's list if needed (null when the list is full).
   *  With the w3e flag "custom tilesets" 0 a slot is drawn by the tileset's own list, not the file's (drawnGroundTiles). */
  ensureGroundTile(id: string): Promise<number | null>;
  /** The map's ground tiles as the paint palette shows them, once the tilesets' own lists are read: each slot's tile as
   *  drawn (w3e.ts drawnGroundTiles), once each; with the flag 0 the rest of the tileset's own list too, as the World
   *  Editor's palette (painting one grows the list, w3e.ts paintSlot). */
  paletteGroundTiles(): Promise<string[]>;
  /** Corners using each ground tile (by index). */
  groundTileUsage(): number[];
  /** Moves a tile in the map's list (later tiles are drawn over earlier ones at transitions); one undo step. */
  moveGroundTile(from: number, to: number): void;
  /** Removes a tile; its corners get `replacement` (an index in the current list); one undo step. */
  removeGroundTile(index: number, replacement: number): void;
  /** Per ground tile (by index): corners painted with it, and cliff tiles drawn with its cliff type. Null until the
   *  game's cliff types are read. */
  groundTileUse(): { ground: number[]; cliffs: number[] } | null;
  /** Removes the tiles `remove` (indices) in one undo step; a tile in use needs a replacement in `replace` (its
   *  index → a tile that stays), which its corners and cliffs get. The removed ids; throws with the reason when refused
   *  (nothing changes then). */
  removeGroundTiles(remove: readonly number[], replace: ReadonlyMap<number, number>): string[];
  /** Removes the tiles nothing uses (corners or cliffs), one undo step: their ids (none: no step), or null while
   *  the cliff types aren't read. */
  removeUnusedGroundTiles(): string[] | null;
  /** Small thumbnail (data URL) of a ground tile type's texture. */
  groundTileThumb(id: string): Promise<string | null>;
  readonly objects: TerrainObjects;
  /** Changes the map's size and its unplayable border, both per side (left, right, bottom, top;
   *  `change` in tiles added + or removed −, `complements` the border widths in tiles). Saves the
   *  map first, rewrites terrain, placements (see resizeRemovals for what is removed), map info,
   *  regions (clipped), camera objects (those outside the new camera bounds removed), pathing, shadows and minimap,
   *  then reopens the terrain editor. Growth past the coordinate
   *  limit is refused (resize.ts coordProblem; the World Editor moves the playable edge out instead). */
  resizeMap(change: [number, number, number, number], complements: [number, number, number, number]): Promise<{ removed: number }>;
  /** How many placed objects (special doodads included) and camera objects `resizeMap` with these arguments would
   *  remove; changes nothing. */
  resizeRemovals(change: [number, number, number, number], complements: [number, number, number, number]): Promise<number>;
}

/** The open terrain editor's view as other extensions draw in it: its element, overlays, solid marks, rings and labels
 *  over the map, and the camera. */
export interface TerrainViewportHandle {
  /** The editor element (for overlays such as pickers). */
  readonly host: HostElement;
  redraw(): void;
  /** Brush outline on the ground; null hides it. */
  setBrush(ring: { x: number; y: number; r: number; rgb: [number, number, number]; square?: boolean } | null): void;
  /** RGBA texture over the whole map (rows from the south); null removes it. The array is kept, not copied. `changed`:
   *  when it is the array given last, changed in place, the texels that did (x0, y0 up to, not including, x1, y1): only
   *  they are uploaded, which keeps a drag on a large map quick. */
  setGroundOverlay(rgba: Uint8Array | null, width?: number, height?: number, changed?: { x0: number; y0: number; x1: number; y1: number }): void;
  /** Solid marks in the view (the Cameras tab's camera models): triangles, 10 floats per corner (x, y, z, the face's
   *  normal, r, g, b, a: the colour before light), lit as placed models are; null removes them. */
  setShapes(triangles: readonly number[] | null): void;
  /** Rings in the view, drawn over everything (the selected cameras' circles): `z` keeps a ring at that height, else
   *  it follows the ground; `outline` with `crisp` (and `wide`: two pixels) a pixel-exact line instead of a circle; null removes them. */
  setRings(rings: { x: number; y: number; r: number; z?: number; rgb: [number, number, number]; outline?: readonly (readonly [number, number])[]; crisp?: boolean; wide?: boolean }[] | null): void;
  /** Where a world point is on the screen (CSS pixels, as a mouse event's clientX and clientY), or null behind the
   *  camera. */
  project(p: [number, number, number]): [number, number] | null;
  /** Names drawn over the map at world points (regions, cameras); null removes them. */
  setLabels(labels: { x: number; y: number; text: string; rgb?: [number, number, number] }[] | null): void;
  focus(): void;
  /** Cycle Random Groups - Next (1) or Previous (-1) (the same as the commands): says what is shown now. */
  cycleRandomGroups(step: 1 | -1): Promise<string>;
  /** Moves the camera to look at a world point. */
  lookAt(x: number, y: number): void;
  /** The view camera: it looks at `target` from `distance` away, `yaw` (radians)
   *  points from the target to the eye, `pitch` lifts the eye, `fov` is vertical. */
  view(): TerrainView;
  /** The view's width / height as drawn now (4:3 while it has no size). */
  aspect(): number;
  /** Changes the given parts of the view camera. */
  setView(v: Partial<TerrainView>): void;
  /** Free view (the Cameras tab's): turning the view turns it round its eye, also upward, and zooming moves the eye
   *  along where it looks, never under the ground. Off again, the view is as it was when it was turned on. */
  setFreeView(on: boolean): void;
  /** The view's far and near clipping (lib/terrain/cameras.ts ViewClipping): the World Editor's own when the map
   *  opens, a looked-through camera's after lookThroughClip, the far one stepped by Ctrl and the wheel. The view
   *  draws with the far one; a camera made or set from the view takes both. */
  viewClip(): import("../lib/terrain/cameras").ViewClip;
  /** Looking through a camera (the Cameras tab's View): its clipping becomes the view's; a value that is no number
   *  keeps the view's. */
  lookThroughClip(c: Partial<import("../lib/terrain/cameras").ViewClip>): void;
}

/** What tests and measurements read of the open terrain editor's view (app-smoke, app-drive, the measuring scripts). */
export interface TerrainDebugTelemetry {
  /** CPU time of the frames drawn since the last call (ms, by performance.now): the whole frame, posing
   *  the placed models in it (of that: uploading their bones, making their layers' draw lists, and how many bone
   *  uploads), drawing them, the particles (of that: stepping them, and the soft particles' depth picture), HD water's
   *  depth picture and mirror of the models in it, finding what is in view and what casts (gatherMs) and drawing the
   *  sun's shadow map (sunMs); and counts: models up for posing and of those left at their last pose by a far view
   *  (thinned, farview.ts), objects whose classic particles were stepped and PopcornFX effects drawn, frames drawn only
   *  because time moved on (timeOnly) and pictures a far view kept from an earlier frame (kept: the sun's map, the
   *  water's). For measuring (app-drive's --frame-cost). */
  frameCost(): { frames: number; frameMs: number; poseMs: number; particleMs: number; stepMs: number; waterMs: number; uploadMs: number; listMs: number; uploads: number; drawMs: number; gatherMs: number; sunMs: number; softMs: number; posed: number; thinned: number; stepped: number; popcorn: number; timeOnly: number; kept: number };
  /** Poses the placed objects at this moment of their animation (ms from its start) instead of the running one, so
   *  pictures taken at different times match; null lets it run again. For measuring and comparing pictures. */
  holdAnimation(ms: number | null): void;
  /** Scales the foliage's wind (1: Foliage.txt's WindStrength, 0: the blades stand still), for pictures. */
  foliageWind(scale: number): void;
  /** The last frame's real shadows (HD): whether they were cast, how big a texel of the sun's shadow map was on the
   *  ground (world units), and how many objects cast into it. For tests and measuring. */
  sunShadows(): { drawn: boolean; texel: number; casters: number };
  /** The last frame's depth picture of the models under HD water (they show through it): whether it was drawn, and
   *  how many models were in it. For tests and measuring. */
  waterDepth(): { drawn: boolean; models: number };
  /** The placed models' textures (lib/model/texturestream.ts): the graphics memory they take and may take (bytes; `small`:
   *  the small versions alone), how many there are and how many have a large version, by how many levels what is in view
   *  is kept under its need, and how often so far one was loaded in another size, given up or couldn't be read again.
   *  For tests and measuring. */
  textureMemory(): { bytes: number; small: number; limit: number; textures: number; large: number; lowered: number; loading: number; loads: number; drops: number; failed: number };
  /** What the view holds to draw: the ground's quads (per tile and texture layer), the water's triangles, per object
   *  group (cliffs, doodads, units, …) the models and their instances. For measuring (scripts/measure-subterrains.mjs). */
  renderStats(): { groundQuads: number; waterTriangles: number; groups: Record<string, { batches: number; instances: number }> };
  /** The see-through placement previews drawn now (a tool's, a brush's, a paste's), where they stand. For tests. */
  drawnPreviews(): { x: number; y: number }[];
  /** The see-through start buildings drawn now (one per start location), where they stand. For tests. */
  drawnStartBuildings(): { x: number; y: number }[];
  /** The special doodads (cliff and cave models placed by tile) drawn now: type id, position and model. They can't be
   *  selected. For tests and measuring. */
  drawnSpecials(): { id: string; x: number; y: number; z: number; model: string }[];
  /** Where the placed units' models are drawn now (a flyer at its flying height, a ship on the water), by their
   *  placement's id and position, with the team colour they're drawn in and their model ("" for a checkered cube);
   *  `world`: the model's matrix (column-major 4×4: turned, tilted, scaled, placed). For tests and measuring. */
  drawnUnits(group?: "units" | "doodads"): { id: string; x: number; y: number; z: number; team: number; model: string; world: number[] }[];
}

/** The open terrain editor as other extensions and the AI tools get it: its document, its view, and the measurements. */
export interface TerrainEditorHandle extends TerrainDocumentHandle, TerrainViewportHandle, TerrainDebugTelemetry {}

/** A placed unit, item, doodad or destructable (the placement files' JSON entry). */
export interface PlacedEntry {
  id: string;
  variation: number;
  position: [number, number, number];
  /** Radians. */
  angle: number;
  scale: [number, number, number];
  player?: number;
}

export interface TerrainObjectType {
  /** w3u, w3t, w3b or w3d. */
  kind: string;
  numVar: number;
  /** Random scale range for new placements. */
  randScale: boolean;
  minScale: number;
  maxScale: number;
  /** Fixed facing in degrees, or null. */
  fixedRot: number | null;
  /** A unit type's movement type (UnitData.slk `movetp`: "foot", "fly", "float", …); absent for other kinds. */
  moveType?: string;
  /** A doodad type that stands on the water where there is water (Doodads.slk `floats`); absent otherwise. */
  floats?: boolean;
  /** A destructable type's Elevation Sample Radius (DestructableData.slk `radius`), by which it stands on the mean of the
   *  ground round it; absent for 0 and for custom types. */
  elevRadius?: number;
}

export interface TerrainObjects {
  type(id: string): TerrainObjectType | null;
  /** A new entry of `kind`/`id` (not yet on the map), or an error message. */
  create(kind: string, id: string, at: { x: number; y: number; angle: number; player?: number }): PlacedEntry | string;
  /** Units and items, then doodads and destructables, as placed now. */
  list(): PlacedEntry[];
  /** Redraws and marks for saving entries whose fields (position, …) were changed in place. With `before` (each entry's
   *  fields as they were, same order) only what changed is drawn again; without it every object is. */
  update(entries: PlacedEntry[], before?: readonly object[]): void;
  /** Puts created entries on the map / takes them off (no undo step; pair them in pushEdit). */
  insert(entries: PlacedEntry[]): void;
  remove(entries: PlacedEntry[]): void;
  /** Footprints against blocked ground and placed objects (rebuilt after edits). */
  /** With `withoutDoodads` the doodads (not destructables, units or buildings) leave no footprint: place_objects
   *  overlap "allow" checks a new doodad against everything else. */
  occupancy(opts?: { withoutDoodads?: boolean }): Promise<TerrainOccupancy>;
  /** Where a unit type lands near a point: buildings go on the building grid, others stay. */
  buildingSpot(id: string, x: number, y: number): Promise<[number, number]>;
  /** Replace Doodads' and Replace Units' rule for room, for the entries of `list` (war3map.doo, or the units file for
   *  `kind` "units") that took a new type and went on its grid: `was` has each as it was before (a copy). One whose
   *  new footprint would cover another placed object's (taken in the list's order; the ground doesn't count) gets its
   *  old fields back. How many went back. */
  sendBackCrowded(list: PlacedEntry[], was: ReadonlyMap<PlacedEntry, PlacedEntry>, kind: "doodads" | "units"): Promise<number>;
  /** Reads what `type(id)` needs of a doodad or destructable type's pathing texture (a destructable without one has no
   *  fixed rotation to place at); resolves when it's read or can't be. Others: at once. */
  ready(id: string): Promise<void>;
  /** Where an object of `kind`/`id` placed at (x, y) facing `angle` (radians) lands, and its facing then: a building
   *  on the building grid, a doodad or destructable on its own grid and, with a texture that isn't square, at a
   *  quarter turn (Snap Doodads on Load); anything else as asked. */
  placedSpot(kind: string, id: string, x: number, y: number, angle: number): Promise<{ x: number; y: number; angle: number }>;
  /** Gives doodads and destructables among `entries` (placed, moved or scaled by a tool) the place and facing
   *  (`place`) and the scale (`scale`) the World Editor gives them, in place: on their grid (Snap Doodads on Load),
   *  the scale within their type's range (Fix Doodads on Load). Part of the caller's edit; units are left alone. */
  settleDoodads(entries: PlacedEntry[], what: { place?: boolean; scale?: boolean }): Promise<void>;
  /** Gives the doodads among `entries` (war3map.doo as stored) what opening the map gives them, in place: their grid
   *  and facing (Snap Doodads on Load), scale, flags and life (Fix Doodads on Load), as the settings are now. A tool's
   *  edit of the file starts from the doodads as the open editor holds them, not from the stored places. */
  openRules(entries: PlacedEntry[]): Promise<void>;
  /** The light blocks this editor's save gives the doodads among `entries` without lights of their own, from their
   *  models as the view loaded them (lib/terrain/dooversion.ts; terrain-viewer/placedsave.ts doodadLightsOf): null for
   *  one whose type or model can't be read. A tool's edit of war3map.doo then writes what a save writes. */
  doodadLights(entries: PlacedEntry[]): Promise<(d: Readonly<Record<string, unknown>>) => number[][] | null | undefined>;
  /** Whether an object here is the map's backdrop: doodads past the playable map stand on what counts as blocked. */
  backdrop(kind: string, x: number, y: number): boolean;
  /** Per pathing cell (rows from the south), 1 where cliffs, doodads, trees or buildings stop a
   *  walking unit. Unlike occupancy(), units and items don't count. */
  blockers(objectsOnly?: boolean): Promise<Uint8Array>;
  /* objectsOnly: leave out the ground's own no-walk cells (a ship sails deep water that isn't walkable). */
  /** How long a type's model is, in world units, and whether that's along x at facing 0, so which
   *  way it has to turn to run along a line. Null without a model. */
  modelShape(id: string): Promise<{ length: number; alongX: boolean } | null>;
  /** The game's type a type of this map is based on. */
  baseOf(id: string): string | undefined;
  /** Per pathing cell (rows from the south), 1 where doodads or buildings stand: what's there
   *  apart from the ground, and from destructables, which can go. */
  standing(): Promise<Uint8Array>;
  /** Per pathing cell (rows from the south), 1 where a destructable stands. The game's pathing file
   *  leaves these out: it blocks them at runtime, and frees the ground when they're destroyed. */
  destructables(): Promise<Uint8Array>;
  /** A see-through preview of an object at a spot (red when `ok` is false); null hides it. */
  setGhost(ghost: TerrainGhost | null): void;
  /** Several previews at once, for a brush that places many (Scatter): at most 300 are drawn. Empty hides them. */
  setGhosts(ghosts: readonly TerrainGhost[]): void;
  /** The placed object under the pointer, as a click selects it (hidden groups left out); null over none. */
  at(e: HostMouseEvent): { kind: string; id: string; player?: number; x: number; y: number } | null;
}

/** A see-through preview of an object of type `id` at a spot. */
export interface TerrainGhost {
  id: string;
  x: number;
  y: number;
  /** Radians. */
  angle: number;
  variation?: number;
  /** Default 1, 1, 1. */
  scale?: readonly [number, number, number];
  player?: number;
  /** A unit or item from a random group: drawn as the line the view shows now. */
  group?: { group: number; position: number };
  /** False: drawn red (no room there). */
  ok: boolean;
}

export interface TerrainOccupancy {
  /** Per pathing cell (rows from the south), 1 where cliffs or placed objects stand. */
  readonly blocked: Uint8Array;
  /** Footprint size in pathing cells, or null when the type takes no room. */
  footprint(kind: string, id: string): Promise<{ width: number; height: number } | null>;
  fits(kind: string, id: string, x: number, y: number, angle: number): Promise<boolean>;
  /** What is in the footprint's way there (Occupancy.blockedBy): the taken place, and the placed object that covers it. Null: nothing. */
  blockedBy(kind: string, id: string, x: number, y: number, angle: number): Promise<{ at: [number, number]; object?: { id: string; position: readonly number[] } } | null>;
  /** Marks the footprint as taken (for several placements in one go). */
  mark(kind: string, id: string, x: number, y: number, angle: number): Promise<void>;
  /** A copy as it is now: marks on it stay in it (a dry run that must see its own objects). */
  scratch(): TerrainOccupancy;
}

/** "w3.triggers", provided by the Trigger Editor: kinds of triggers that
 *  other extensions show and edit (GUI events/conditions/actions, custom
 *  script, …). The host owns the tree, selection, undo and saving. */
export interface TriggersService {
  /** Adds a trigger kind to every trigger editor (open now or later). */
  registerKind(kind: TriggerKind): { dispose(): void };
  /** The open Trigger Editor's triggers and variables as it holds them now (unsaved changes included); null when
   *  none is open (the saved file is what there is then). The editor's own object: read it, don't change it. */
  liveTriggers(): import("../lib/triggers/wtg").TriggerFile | null;
  /** The open Trigger Editor's custom texts (map header, one per text trigger) as it holds them now; null when none is open. A copy. */
  liveCustom(): import("../lib/triggers/wtg").CustomTextFile | null;
  /** After every edit, undo and redo in the open Trigger Editor, and when it closes. */
  onDidEdit(listener: () => void): { dispose(): void };
  /** Objects renamed in another editor (`kind` "rct", "cam", …; `pairs` [old name, new name]) in the open Trigger
   *  Editor's GUI parameters at once, as an unsaved undo step there (`label`); script text naming them (custom text,
   *  header, Custom Script actions) follows as a second step once the question about it is answered. The handle's undo
   *  and redo go with the other editor's: they take the steps back or do them again, as new steps when the Trigger
   *  Editor was edited since. null when no changeable Trigger Editor is open or nothing in it names the old names. */
  followRenames(kind: string, pairs: [string, string][], label: string): FollowedRenames | null;
  /** Adds a trigger template (ready-made triggers, GUI and/or script) to the list "Triggers: Insert Template…" offers.
   *  The ids are unique: registering one that is taken throws. The built-in templates come in through this call too
   *  (extension Trigger Templates). */
  registerTemplate(template: TriggerTemplate): { dispose(): void };
  /** The registered templates, in registration order. */
  templates(): TriggerTemplate[];
  /** The forms `template` can be inserted in, in the open Trigger Editor's map (by its script language); none when no
   *  editor is open. */
  templateForms(template: TriggerTemplate): import("../lib/triggers/templates").TemplateForm[];
  /** Inserts a template into the open Trigger Editor as one undo step (the new triggers go into the selected category,
   *  or after the selected trigger), creating the variables it needs. Resolves with the names of the new triggers.
   *  Throws, changing nothing, when no changeable editor is open, the form doesn't exist for the map's script language,
   *  or the map has a variable of the template's name with another type. */
  insertTemplate(id: string, form: import("../lib/triggers/templates").TemplateForm): Promise<string[]>;
}

export type {
  TemplateForm, TemplateGui, TemplateGuiTrigger, TemplateScript, TemplateText, TemplateVariable, TriggerTemplate,
} from "../lib/triggers/templates";

/** See TriggersService.followRenames. Does nothing once that Trigger Editor has closed. */
export interface FollowedRenames {
  undo(): void;
  redo(): void;
}

export const TRIGGERS_SERVICE = "w3.triggers";

/** "w3.sounds", provided by the Sound Editor: the map's sounds as the open editor holds them. */
export interface SoundsService {
  /** The open Sound Editor's sounds now (unsaved changes included), as in war3map.w3s JSON; null when none is open
   *  (the saved file is what there is then). The editor's own objects: read them, don't change them. */
  liveSounds(): readonly { name: string; file: string; flags: number }[] | null;
  /** After every edit, undo and redo in the open Sound Editor, and when it closes. */
  onDidEdit(listener: () => void): { dispose(): void };
}

export const SOUNDS_SERVICE = "w3.sounds";

/** "w3.mapInfo", provided by Map Properties: the map's properties as the open editor holds them. */
export interface MapInfoService {
  /** The map item tables of the project at `root` as its open Map Properties editor holds them now (unsaved changes
   *  included), names as shown there (string table references resolved); null when no editor of that project is open
   *  (the saved war3map.w3i is what there is then). A copy: changing it changes nothing. */
  liveItemTables(root: string): LiveItemTable[] | null;
  /** The map's Enforce Terrain Limits (war3mapExtra.txt) as the open Map Properties editor of the project at `root`
   *  holds it now, unsaved changes included; null when no editor of that project is open or its war3mapExtra.txt
   *  couldn't be read (the saved file is what there is then). */
  liveEnforceTerrainLimits(root: string): boolean | null;
  /** The map info (war3map.w3i JSON: name, size, tileset, …) of the project at `root` as its open Map Properties editor
   *  holds it now, unsaved changes included (the name as text, not a string table reference); null when no editor of
   *  that project is open. A copy. */
  liveInfo(root: string): Record<string, unknown> | null;
  /** After every edit, undo and redo in an open Map Properties editor, and when one closes. */
  onDidEdit(listener: () => void): { dispose(): void };
}
export interface LiveItemTable { number: number; name: string; sets: { id: string; chance: number }[][] }

export const MAP_INFO_SERVICE = "w3.mapInfo";

/** "w3.imports", provided by the Import Manager: the map's import list as the open editor holds it. */
export interface ImportsService {
  /** The paths (archive paths, as listed) of the map's import list of the project at `root` as its open Import Manager
   *  holds it now (changes not yet written included); null when none is open (the saved war3map.imp is what there is
   *  then), and for a campaign's list. */
  liveImports(root: string): string[] | null;
  /** After every change of the list, undo and redo in the open Import Manager, and when it closes. */
  onDidEdit(listener: () => void): { dispose(): void };
}
export const IMPORTS_SERVICE = "w3.imports";

/** Code editors (CodeMirror with the app's languages and theme) for other extensions' views. */
export const CODE_EDITOR_SERVICE = "w3.codeEditor";
export interface CodeEditorService {
  create(parent: HostElement, opts: CodeEditorOptions): CodeEditorHandle;
  /** Adds completion items to code editors of the given languages (all open and future ones):
   *  e.g. file paths in strings, rawcodes, a language's keywords. */
  registerCompletion(provider: CompletionProvider): { dispose(): void };
  /** Claims files for a language in the text editor: by file extension (".vj") or by content
   *  (a .j file written in vJASS). Applies to files opened afterwards; the first claim wins. */
  registerFileLanguage(language: FileLanguage): { dispose(): void };
  /** The text an open text editor of the project file holds now (unsaved changes included); null when none is open. */
  openText(path: string): string | null;
  /** When the text of an open text editor changed (its path), and when one closes. */
  onDidChangeText(listener: (path: string) => void): { dispose(): void };
}
export interface FileLanguage {
  id: string;
  /** Shown in the status bar ("vJASS"). */
  title: string;
  /** Highlighting and completion it builds on ("jass": JASS symbols and other extensions' JASS items). */
  base: "jass" | "lua" | "text";
  /** The base for one file when it depends on more than the file (a trigger file: its extension, .j or .lua);
   *  asked as the file opens, `base` when omitted or when it fails. */
  baseOf?(path: string): Promise<"jass" | "lua" | "text">;
  /** File extensions with the dot (".vj", ".zn"); the files also need an editor contribution
   *  for "w3.textEditor" with these patterns to open in it. */
  extensions?: string[];
  /** Content check for other files (e.g. a .j file using vJASS). */
  detect?(path: string, text: string): boolean;
  /** The text's own declarations (outline, go to definition); omitted: the base language's. */
  symbols?(text: string): CodeSymbol[];
  /** Problems shown for the text; omitted: not checked (the plain JASS checker isn't used). */
  check?(text: string): Promise<import("../lib/jass/check").Diagnostic[]> | import("../lib/jass/check").Diagnostic[];
}
export interface CompletionProvider {
  /** "jass" (also used for vJASS trigger texts), "lua", … */
  languages: string[];
  provide(request: CompletionRequest): Promise<CompletionItem[]> | CompletionItem[];
}
export interface CompletionRequest {
  language: string;
  text: string;
  pos: number;
  /** Inside a string ("…") or a rawcode ('…'), with what is typed there (string escapes resolved). */
  inString: boolean;
  inRawcode: boolean;
  prefix: string;
  /** The innermost call the cursor is an argument of, and that parameter when known. */
  call?: { name: string; argIndex: number; param?: { name: string; type: string } };
}
export interface CompletionItem {
  /** Shown, and inserted unless `insert` is given (in strings: escaped by the editor). */
  label: string;
  insert?: string;
  detail?: string;
  info?: string;
  kind?: "file" | "constant" | "text" | "keyword" | "variable" | "function" | "type" | "class";
  boost?: number;
}
export interface CodeEditorOptions {
  value: string;
  language: "jass" | "lua" | "json" | "text";
  readOnly?: boolean;
  /** After the text changed and typing paused (and when the editor loses focus with changes). */
  onChange?(value: string): void;
  /** Pause in ms before onChange (default 600). */
  debounce?: number;
  /** Names for completion, hover and go to definition (F12, Ctrl+click), for the current text. */
  symbols?(text: string): Promise<CodeSymbol[]>;
  /** Go to definition of a symbol declared elsewhere that the editor can't open itself ("trigger:<name>"). */
  openLocation?(location: string, name: string): void;
  /** Problems in the text (lib/jass/check), shown as underlines and a list below the editor. */
  check?(text: string): Promise<import("../lib/jass/check").Diagnostic[]> | import("../lib/jass/check").Diagnostic[];
}
export interface CodeSymbol {
  name: string;
  /** library: also scopes; struct: also modules and interfaces; field: a struct member. */
  kind: "type" | "native" | "function" | "global" | "constant" | "local" | "param" | "keyword"
    | "library" | "struct" | "method" | "field" | "macro";
  /** How it is declared ("function F takes integer a returns nothing"). */
  detail: string;
  /** Declared in the edited text at this offset (go to definition). */
  at?: number;
  /** Declared elsewhere: "game:<path>" (opened in the text editor) or "trigger:<name>" (see openLocation). */
  location?: string;
  /** Visible only within this range (locals and parameters). */
  scope?: [number, number];
  /** The library or struct it is declared in (shown in the outline). */
  container?: string;
}
export interface CodeEditorHandle {
  value(): string;
  focus(): void;
  /** Hands a change still waiting for the pause (see `debounce`) to onChange now; nothing when there is none.
   *  Called before anything reads what the editor's owner holds for a save. */
  flush(): void;
  /** Shows findings of a check run elsewhere (JassHelper's) as underlines on whole lines and in the list below the editor,
   *  where a click goes to the line. Lines are from 1; ones outside the text are dropped; an empty list clears. The next edit
   *  clears them too (they were about the text before it). */
  setProblems(problems: { line: number; message: string; severity?: "error" | "warning" }[]): void;
  dispose(): void;
}

type TriggerItem = import("../lib/triggers/wtg").TriggerItem;

export interface TriggerKind {
  id: string;
  /** Shown in "New …" ("GUI Trigger", "Custom Script"). */
  title: string;
  /** Several kinds may match a trigger; the highest priority shows it. */
  priority?: number;
  matches(trigger: TriggerItem, editor: TriggerEditorHandle): boolean;
  /** Fills `el` with the trigger's body (below the host's name, flags and comment). */
  render(el: HostElement, trigger: TriggerItem, editor: TriggerEditorHandle):
    { dispose?(): void; /** Return true if the key was handled (before the host's shortcuts). */ keyDown?(e: HostKeyboardEvent): boolean;
      /** The editor's commands on the body's lines (Select All, Clear, Toggle Function Enabled); false when the body has no
       *  line for it. */
      run?(action: "selectAll" | "clear" | "toggleFunction"): boolean;
      /** Applies text still waiting to be committed (a code editor's pause): the host calls it before a save, an
       *  undo or any other edit, so the save has it and its undo step comes first. */
      flush?(): void } | void;
  /** Sets up a new trigger of this kind (flags, ECAs, custom text). Omitted: can't be created. */
  init?(trigger: TriggerItem, editor: TriggerEditorHandle): void;
  /** What a new one is: 8 a trigger (default), 32 a script item (Reforged files: code in the
   *  "Custom Script Code" section, no trigger object; older files get a custom text trigger). */
  itemType?: 8 | 32;
  /** Whether "New …" offers it in this editor (e.g. only for JASS maps). Default: yes. */
  available?(editor: TriggerEditorHandle): boolean;
  /** Called before the trigger is shown for a found problem (Problems): select the line at `path`
   *  (indices through children) and mark the parameter at `param` (indices through nested calls, -1 an
   *  array index). */
  reveal?(trigger: TriggerItem, at: TriggerLocation): void;
  /** The lines selected in the trigger's body (Copy As Text / Copy As Script take them instead of the
   *  whole trigger), or none. */
  selectedLines?(trigger: TriggerItem): import("../lib/triggers/wtg").Eca[];
  /** The heading selected in the trigger's body, if one is (a section: EVENT 0, CONDITION 1, ACTION 2; or a block's
   *  branch): Copy As Text then gives its heading and lines, as the World Editor does. */
  selectedHeading?(trigger: TriggerItem): import("../lib/triggers/astext").TriggerHeading | undefined;
}

/** A place in a GUI trigger: a line, and in it a parameter. */
export interface TriggerLocation { path: number[]; param?: number[] }

export interface TriggerEditorHandle {
  readonly file: import("../lib/triggers/wtg").TriggerFile;
  readonly data: import("../lib/triggers/triggerdata").TriggerData;
  readonly display: import("../lib/triggers/display").DisplayContext;
  readonly editable: boolean;
  /** The map's script language (war3map.w3i scriptType). */
  readonly language: "jass" | "lua";
  /** The map's text encoding as the editor shows texts (lib/formats/codepage.ts): a text in an old code page is shown
   *  with `show` and what is typed over it stored with `store` (throws UnencodableError). None: texts as they are. */
  readonly text?: import("../lib/formats/codepage").TextCodec;
  /** The trigger's custom script text (war3map.wct), or null. */
  customText(trigger: TriggerItem): string | null;
  setCustomText(trigger: TriggerItem, text: string | null): void;
  /** All custom texts as the editor holds them now (unsaved changes included): the map header and one text per
   *  trigger and script item, in the order of war3map.wct. A copy. */
  customFile(): import("../lib/triggers/wtg").CustomTextFile;
  /** Runs `change` on the trigger data as one undo step (snapshot before and after) and redraws;
   *  `keepView` leaves the trigger's own view as it is (an editor committing while typing). */
  edit(label: string, change: () => void, opts?: { keepView?: boolean }): void;
  /** Icon of a trigger category path (ReplaceableTextures\WorldEditUI\…) as a data URL. */
  icon(path: string): Promise<string | null>;
  /** Selects the trigger a gg_trg_<name> global stands for; false if there's none. */
  openTrigger(global: string): boolean;
}

/** "w3.triggers.gui", provided by the GUI trigger kind (a sub-extension of the
 *  Trigger Editor): editors for parameter values of given TriggerData types,
 *  offered next to Preset / Variable / Function / Value when a parameter is edited. */
export interface TriggerGuiService {
  registerParamEditor(editor: TriggerParamEditor): { dispose(): void };
  /** The parameter dialog on its own, for other function trees (AI conditions): presets,
   *  functions and values of `data`, and the registered editors; no variables. */
  editParam(opts: {
    data: import("../lib/triggers/triggerdata").TriggerData; display: import("../lib/triggers/display").DisplayContext;
    type: string; current: import("../lib/triggers/wtg").Param; limits?: [number | null, number | null];
  }): Promise<import("../lib/triggers/wtg").Param | undefined>;
}

export const TRIGGER_GUI_SERVICE = "w3.triggers.gui";

/** One check's part of a Problems run: what it reported (without the ignored), how many the ignore file left out,
 *  and why it failed if it did. */
export interface CheckedGroup { id: string; title: string; problems: Problem[]; ignored: number; error?: string }

/** "w3.problems", provided by the Problems view: checks of the open project (like compiler
 *  errors), shown in a list and run before packing. Extensions add their own checks. */
/** The graphics mode a Problems run used. */
export type GraphicsMode = "sd" | "hd" | "de";

export interface ProblemsService {
  registerCheck(check: ProblemCheck): { dispose(): void };
  /** Runs every check; the view shows the result. Resolves with all problems found. */
  run(): Promise<Problem[]>;
  /** Like `run`, and says how many reports the project's ignore file (.w3proj/problems-ignore.json) left out of
   *  the result, and why it was not applied if that file is there but can't be read (then nothing is left out).
   *  `checks`: the same by check, with the reason of a check that failed (it found nothing, which isn't "no
   *  problems"); `w3proj check` prints them. Empty when the run's results weren't the open project's. */
  runChecked(): Promise<{ problems: Problem[]; ignored: number; ignoreError: string | null; checks: CheckedGroup[];
    /** The checks the project's w3proj.toml [checks] switched off (they weren't run), and why that section can't be used. */
    disabled: string[]; configError: string | null;
    /** The graphics mode the run used (game.graphicsMode): the checks' answers depend on it. Absent when the run's results weren't the open project's. */
    graphicsMode?: GraphicsMode }>;
  /** Why the melee tools (check_melee) must not run by the project's w3proj.toml `[checks] melee`, null when they may. */
  meleeRefusal(): Promise<string | null>;
  /** What the "Graphics modes" check says of these objects alone (place_objects asks it of what it places): one message
   *  per type without a model in a graphics mode the map supports. Empty when the project switched that check off. */
  invisibleModels(key: "units" | "doodads", list: { id: string; variation?: number; position: number[] }[]): Promise<string[]>;
  /** The result of the last run. */
  problems(): Problem[];
}

export const PROBLEMS_SERVICE = "w3.problems";

/** "w3.scriptLanguages", provided by Map Script: languages written in trigger texts that compile
 *  to the JASS the game runs (vJASS, Zinc, cJass, Wurst, …), each one an extension. When the map
 *  script is generated, the first language that detects itself compiles it. */
export interface ScriptLanguagesService {
  register(language: ScriptLanguage): { dispose(): void };
  /** The registered languages (in registration order). */
  languages(): ScriptLanguage[];
  /** The open JASS map's script as it is generated before any language compiles it (what a language's `compile`
   *  gets), made from the project's saved files but with these triggers and custom texts in place of the saved
   *  ones (a trigger editor's, unsaved changes included). Nothing is written. Throws for a Lua map, without a
   *  project, or when the script can't be generated. */
  source(held: { triggers: import("../lib/triggers/wtg").TriggerFile; custom: import("../lib/triggers/wtg").CustomTextFile | null }): Promise<string>;
}

export const SCRIPT_LANGUAGES_SERVICE = "w3.scriptLanguages";

/** "w3.jassEnv", provided by Map Script: the names the editors' JASS checks and completion use, as live as the editors
 *  are (unsaved triggers, placed objects, regions and cameras of the open editors; an open Scripts\common.j's text; a
 *  chapter map's campaign's common.j). Rebuilt when something changed and one asks, after the changes paused. */
export interface JassEnvService {
  /** The game's common.j and Blizzard.j, or the map's own (imported, an open editor's text, a chapter's campaign's). */
  base(warn?: (message: string) => void): Promise<import("../lib/jass/check").JassEnv>;
  /** The base plus what the map script declares as generated from the editors' state now, and each function's trigger. */
  map(): Promise<{ env: import("../lib/jass/check").JassEnv; triggers: Map<string, string> }>;
  /** The map script as the editors' live state generates it now (JASS, before any language compiles it); null when
   *  there is none to make (no project, a Lua map, a generation error). `vjass`: its texts are vJASS, so the saved,
   *  compiled script holds more than this. */
  liveScript(): Promise<{ text: string; vjass: boolean } | null>;
  /** Something the tables are made from changed (the next question gets a new table). */
  onDidChange(listener: () => void): { dispose(): void };
}
export const JASS_ENV_SERVICE = "w3.jassEnv";

export interface ScriptLanguage {
  id: string;
  /** Shown in messages ("vJASS (JassHelper)"). */
  title: string;
  /** Whether the map uses the language: the trigger texts (map header first) and the current
   *  map script (e.g. a compiler's output markers). */
  detect(opts: { texts: string[]; script: string }): boolean;
  /** The language is JassHelper: it also compiles a plain JASS map whose map preferences turn JassHelper on
   *  (war3mapExtra.txt EnableJassHelper), as the World Editor's save does. */
  jassHelper?: boolean;
  /** The generated script (trigger texts as written) turned into plain JASS. Throws with the
   *  compiler's messages when it fails. `switches`: the map's JassHelper switches (war3mapExtra.txt), when the map
   *  turns JassHelper on. `root`: the project the script was made from (a compiler that can read files or start
   *  programs asks whether the user trusts it). */
  compile(opts: { root?: string; script: string; commonJ: string; blizzardJ: string; switches?: import("../lib/formats/mapextra").JassHelperSwitches }): Promise<string>;
  /** Told after each background compile of the generated script (not pack's or a request's): `null` when it worked,
   *  else what it threw. The language can list the errors where they are (the Problems view). */
  compiled?(error: unknown): Promise<void>;
}

export interface ProblemCheck {
  id: string;
  /** Group title in the list ("Map script", "Object data paths"). */
  title: string;
  run(): Promise<Problem[]>;
}

export interface Problem {
  severity: "error" | "warning" | "info";
  message: string;
  /** Where (file, object), shown next to the message. */
  location?: string;
  /** What the report is about, stable across edits (a trigger's name): the Problems ignore names a report by its
   *  check and this. Without it, the location and message stand in. */
  about?: string;
  /** What a click does: a command with its arguments. */
  reveal?: { command: string; args?: unknown[] };
  /** Ways to fix it, shown as buttons; the checks run again afterwards. */
  fixes?: ProblemFix[];
}

export interface ProblemFix {
  label: string;
  /** What it does, in a tooltip. */
  title?: string;
  run(): Promise<void>;
}

export interface TriggerParamEditor {
  id: string;
  /** Button label in the parameter dialog ("Pick unit…"). */
  title: string;
  /** TriggerData types this editor handles ("unitcode", "abilcode", …). */
  types: string[];
  /** Asks for a value in its own dialog; resolves with the new parameter, or undefined when cancelled. */
  edit?(opts: { type: string; current: import("../lib/triggers/wtg").Param; editor: TriggerEditorHandle }):
    Promise<import("../lib/triggers/wtg").Param | undefined>;
  /** Or: choices shown as a tab of the parameter dialog (searchable list; `group` adds filter chips). */
  list?(opts: { type: string; editor: TriggerEditorHandle }): Promise<TriggerParamChoice[]>;
  /** What is doubtful about a value typed on the Value tab, shown there; the user may keep it all the same. Undefined:
   *  nothing to say. */
  warn?(opts: { type: string; value: string }): Promise<string | undefined>;
}

export interface TriggerParamChoice {
  label: string;
  detail?: string;
  group?: string;
  param: import("../lib/triggers/wtg").Param;
}
