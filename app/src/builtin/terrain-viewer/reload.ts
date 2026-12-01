// Which of the terrain view's loads a saved or changed file starts again: the decisions the terrain editor (index.ts)
// takes for a save of its own, of another editor, or a change from outside (an AI tool's write), as plain functions.
// The editor applies them in the order the fields are listed.

import type { Terrain } from "../../lib/terrain/w3e";
import { MAP_EXTRA_PATH } from "../../lib/formats/mapextra";
import { changesImports, changesObjectData, changesPathing, changesViewData } from "./filewatch";

const W3I = /(^|\/)war3map\.w3i(\.json)?$/i;

/** What a saved file makes the placed objects' side of the view read again. */
export interface ObjectFileEffects {
  /** The players' races (the start buildings the start locations show). */
  races: boolean;
  /** Map Properties' random groups (while Cycle Random Groups shows a line). */
  randomGroups: boolean;
  /** The properties panel's lists (regions, strings, …). */
  mapLists: boolean;
  /** The types' facts (and the acquire range rings). */
  facts: boolean;
  /** The gold a new placed unit gets (the ability data). */
  startGold: boolean;
  /** The placed objects loaded again (object data or imports changed), and what to read anew with them; null: no. */
  objects: { imports: boolean; pathing: boolean } | null;
}

/** ObjectFileEffects of a saved file `path` (project-relative). `projectObjects`: the view is a project's terrain (a
 *  game map's view has no placed objects of the project); `cycling`: Cycle Random Groups shows a line now. */
export function objectFileEffects(path: string, { projectObjects, cycling }: { projectObjects: boolean; cycling: boolean }): ObjectFileEffects {
  const art = changesObjectData(path);
  const imported = changesImports(path);
  return {
    races: projectObjects && W3I.test(path),
    randomGroups: projectObjects && cycling && W3I.test(path),
    mapLists: /(^|\/)war3map(\.w3[ir]|\.wts)(\.json)?$/i.test(path),
    facts: /(^|\/)war3map(Skin)?\.w3[ua](\.json)?$|(^|\/)war3mapMisc\.txt$/i.test(path),
    startGold: /(^|\/)war3(map|campaign)(Skin)?\.w3a(\.json)?$/i.test(path),
    objects: projectObjects && (art || imported) ? { imports: imported, pathing: changesPathing(path) } : null,
  };
}

/** Whether a saved file changes the light: the lighting, map properties (light environment) or a lighting model. */
export const changesLighting = (path: string): boolean => /war3map\.w3[li](\.json)?$|\.mdl$/i.test(path);

/** Whether a saved file is the baked shadow map the view shows. */
export const isShadowFile = (path: string): boolean => path.toLowerCase() === "map/war3map.shd";

/** What a saved file makes the view's own look read again: the weather (map properties, regions), the playable
 *  border and camera bounds (map properties), the map's preferences (sky, time of day). */
export function viewFileEffects(path: string): { weather: boolean; border: boolean; mapExtra: boolean } {
  return {
    weather: /war3map\.w3[ir]\.json$/i.test(path),
    border: /war3map\.w3i\.json$/i.test(path),
    mapExtra: path.toLowerCase() === MAP_EXTRA_PATH.toLowerCase(),
  };
}

/** How the view takes a file changed from outside (`path` lower-case, project-relative): as after a save of its own
 *  (map properties, lighting, object data, shadows: "viewData"), as imported art ("imports"), or in place, one change
 *  at a time ("inPlace": the terrain, the placed objects, a tool group's file). */
export function outsideChangeRoute(path: string, docPath: string, projectObjects: boolean): "viewData" | "imports" | "inPlace" {
  if (projectObjects && path !== docPath.toLowerCase() && changesViewData(path)) return "viewData";
  if (projectObjects && path !== docPath.toLowerCase() && changesImports(path)) return "imports";
  return "inPlace";
}

/** How the terrain read again from disk (`fresh`) is taken into the open one: another size or place opens the editor
 *  again; otherwise in place, with the tile lists' textures read again when the lists or the tileset changed. */
export function terrainChangeOf(open: Terrain, fresh: Terrain): { reopen: true } | { reopen: false; tilesChanged: boolean; tilesetChanged: boolean } {
  const sameGrid = fresh.width === open.width && fresh.height === open.height && fresh.offsetX === open.offsetX && fresh.offsetY === open.offsetY;
  if (!sameGrid) return { reopen: true };
  return {
    reopen: false,
    // A new ground tile (an AI tool painting one the map didn't have), another list or tileset: taken in place too.
    tilesChanged: fresh.groundTiles.join() !== open.groundTiles.join() || fresh.cliffTiles.join() !== open.cliffTiles.join()
      || fresh.customTilesetsRaw !== open.customTilesetsRaw,
    tilesetChanged: fresh.tileset !== open.tileset,
  };
}
