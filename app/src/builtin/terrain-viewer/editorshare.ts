// What the terrain editors and the AI tools (mcptools.ts) both name: an open editor as the extension keeps it, what a
// rebuild starts from, the project's terrain file and the refusal for palette changes in a partial open.

import type { W3Api } from "../../extensions/api";
import { type TerrainEditorHandle } from "../../extensions/services";
import { type Placed } from "./objectskins";
import { type ExportSource } from "./minimapexport";
import type { FollowFlags } from "../../lib/script/destructables";
import { type Area } from "../../lib/terrain/area";
import { hiddenInPicture, type ViewAngle } from "./aitools";
import { type Terrain } from "../../lib/terrain/w3e";
import { terrainPath } from "../../lib/terrain/w3etext";
import { type PartialMask } from "../../lib/terrain/openset";
import { type Sides } from "../../lib/terrain/resize";

/** The project's terrain file (binary war3map.w3e or text war3map.w3e.txt), or null. */
export const projectTerrain = (w3: W3Api) => terrainPath(w3.workspace.files().map((f) => f.path));

/** `terrain` is left out when the edit didn't touch the ground. */
export type RebuildFrom = { terrain?: Terrain; doodads: Placed[] };

/** Failures already shown, by message: one cause that fails many small reads is said once. */
const reported = new Set<string>();
export const reportOnce = (w3: W3Api, what: string, e: unknown) => {
  const text = `${what}: ${e instanceof Error ? e.message : String(e)}`;
  if (reported.has(text)) return;
  reported.add(text);
  void w3.window.showError(text);
};

/** TEAM_COLORS index used for neutral players. */
export const NEUTRAL = 20;

export const PARTIAL_PALETTE = "Only some subterrains are open: the tileset and the ground tile and cliff lists are the whole map's, so they can only be added to here. Open all subterrains (Open Subterrains…) to reorder, remove or change the tileset.";

export interface MissingTexture { texture: string; error: string; ids: string[] }

export interface OpenedEditor {
  /** The project it belongs to. */
  root: string;
  handle: TerrainEditorHandle; ready: () => Promise<void>;
  screenshot: (size: number, area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>) => Promise<string>;
  /** Rebuilds the derived files; without `before` shadows stay, as nothing is known to have changed. */
  derive: (before?: RebuildFrom) => Promise<void>;
  /** The textures the view couldn't read or decode, each with why and the types of the placed objects using it: those
   *  show wrong in it, so in a screenshot too. */
  missingTextures: () => MissingTexture[];
  /** What Export Minimap draws, as the editor has it now (unsaved edits included). */
  minimapSource: () => Promise<ExportSource>;
  /** Sets the flags `follow` names on its objects of war3map.doo (the map script's GAME_PLACED, map-script
   *  followFlags); false when it holds no war3map.doo. */
  followFlags: (follow: FollowFlags) => Promise<boolean>;
  /** Why it is read-only although it is the project's own terrain (its war3map.w3i can't be read); null: editable. */
  locked: string | null;
  /** The map's files that say where there is room (placed objects, their types' footprints) that are there but couldn't be
   *  read: what the handle says about room and pathing lacks them. */
  roomProblems: () => Promise<string[]>;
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
