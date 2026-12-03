// What one open terrain editor's parts share: the document and its terrain, the renderer, the placed files, the art
// and the view's state. The editor (index.ts) makes it once, when the view opens; its controllers (resizeflow.ts and
// the others) take it instead of a host bag each, and their own dependencies on each other besides. Fields that change
// while the editor is open (the placed files, a loader made again after a lost context, disposed) are read through it
// at the moment they are needed, never kept.

import type { EditorDocument, W3Api } from "../../extensions/api";
import type { PendingWork } from "../../lib/settle";
import type { OpenState, PartialMask } from "../../lib/terrain/openset";
import type { Terrain } from "../../lib/terrain/w3e";
import type { GroundArt } from "./groundart";
import type { ObjectLoader } from "./objects";
import type { PlacedFile } from "./placement";
import type { TerrainRenderer } from "./renderer";
import type { TerrainModels } from "./terrainmodels";
import type { ViewLight } from "./viewlight";
import type { ViewObjects } from "./viewobjects";

export interface TerrainSession {
  readonly w3: W3Api;
  readonly doc: EditorDocument;
  /** The editor's element (its tab's content). */
  readonly el: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  /** The terrain the editor holds and edits (unsaved edits included); the same object while it is open. */
  readonly terrain: Terrain;
  readonly renderer: TerrainRenderer;
  /** A partial load of a split project (Open Subterrains…): the closed subterrains' mask; null when all are open. */
  readonly partial: PartialMask | null;
  readonly openState: OpenState | null;
  /** Neither read-only nor locked by its map info. */
  readonly editable: boolean;
  /** Why the project's own terrain opened read-only (its map info can't be read); null: it didn't. */
  readonly lockedText: string | null;
  /** A project's terrain has placed objects from the project's object data; a game map's view has none. */
  readonly projectObjects: boolean;
  /** The placed files (war3map.doo, war3mapUnits.doo), null while not read or when the map has none. */
  dooFile: PlacedFile | null;
  unitsFile: PlacedFile | null;
  /** The models' loader; made again after a lost context comes back. */
  readonly loader: ObjectLoader;
  readonly objects: ViewObjects;
  readonly groundArt: GroundArt;
  readonly terrainModels: TerrainModels;
  readonly light: ViewLight;
  /** Set once the editor is closed. */
  readonly disposed: boolean;
  /** Set from a lost WebGL context until the view is made again on the restored one. */
  readonly glDead: boolean;
  /** What the view does after a file was saved: settleView waits for it. */
  readonly viewWork: PendingWork;
  redraw(): void;
  /** A texture or other art came in: drawn with the next frame the load lets through. */
  loadRedraw(): void;
  /** Art that loads besides the loader's models and textures: a picture waits for it. */
  artLoad<T>(load: Promise<T>): Promise<T>;
}
