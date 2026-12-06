// What a terrain editor opens on, read before anything of it is made: the terrain (or a note that it is another
// project's), whether it opens locked, which subterrains are open, and the unsaved changes hot exit kept. Every read
// waits; the project or the tab may go meanwhile, and then nothing is opened (an old project's editor made after a
// switch would list itself as the new project's own and write into it).

import { terrainInfoLock } from "./derive";
import type { EditorDocument, W3Api } from "../../extensions/api";
import { errorText } from "../../lib/oserror";
import { fromBase64, parseTerrainBackup, type TerrainBackup } from "../../lib/hotexit";
import { errorView, h } from "../../workbench/dom";
import { applyTilesetWater } from "./wateroffset";
import { requireMap } from "../../lib/formats/mapdoc";
import { parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { readTerrainBytes } from "../../lib/terrain/w3etext";
import { loadOpenState, partialMask, type OpenState, type PartialMask } from "../../lib/terrain/openset";
import { projectTerrain } from "./editorshare";
import { nestedTerrainProject, nestedTerrainText } from "./chapterterrain";
import { joinPath } from "../../lib/paths";

/** What the editor is made from (editor.ts createTerrainEditor). */
export interface OpenedTerrain {
  terrain: Terrain;
  /** The terrain as last saved: the baseline for updating shadows. */
  savedW3e: Uint8Array;
  /** Why the project's own terrain opens read-only; null: editable. */
  lockedText: string | null;
  openState: OpenState | null;
  partial: PartialMask | null;
  /** Hot exit's unsaved changes this opening starts from; null: the files. */
  kept: TerrainBackup | null;
  /** Why the kept changes were refused (the files are shown). */
  restoreFailed: string | undefined;
}

/** Reads what the terrain editor of `doc` opens on. Null: no editor is made; the tab shows why in `el`, or nothing when
 *  the project changed or `closed` (the tab closed) during a read. */
export async function openTerrainFiles(w3: W3Api, el: HTMLElement, doc: EditorDocument, closed: () => boolean = () => false): Promise<OpenedTerrain | null> {
  // Another project's terrain (a chapter's inside its campaign project) opens in that project (chapterterrain.ts).
  const nested = nestedTerrainProject(doc.path);
  const root0 = w3.workspace.project()?.root;
  /** After each read: the tab closed, or another project opened meanwhile (this tab closes with the old one). A game
   *  map's terrain belongs to no project. */
  const gone = () => closed() || (!doc.path.startsWith("game:") && w3.workspace.project()?.root !== root0);
  if (nested && root0) {
    let isProject: boolean;
    try {
      isProject = await w3.workspace.exists(`${nested}/w3proj.toml`);
    } catch (e) {
      el.append(errorView(`Can't tell whether ${nested} is a project of its own: ${errorText(e)}`));
      return null;
    }
    if (gone()) return null;
    if (isProject) {
      const dir = joinPath(root0, nested);
      const name = nested.slice(nested.lastIndexOf("/") + 1);
      const open = async () => {
        // Opening the project asks about unsaved changes; its terrain only once it is the open one.
        await w3.commands.execute("w3.project.open", dir);
        if (w3.workspace.project()?.root === dir) await w3.commands.execute("w3.terrain.open");
      };
      el.append(h("div.view-empty.terrain-nested", {}, nestedTerrainText(nested), " ",
        h("button.terrain-nested-open", { onclick: () => { open().catch((e) => w3.window.showError(errorText(e))); } }, `Open ${name}`)));
      return null;
    }
  }
  let terrain: Terrain;
  /** The terrain as last saved: the baseline for updating shadows. */
  let savedW3e: Uint8Array;
  try {
    savedW3e = await readTerrainBytes(doc.path, doc);
    terrain = await applyTilesetWater(w3, parseW3e(savedW3e));
  } catch (e) {
    el.append(errorView(`Can't read ${doc.path}: ${errorText(e)}`, h("button.link-inline", { onclick: () => w3.editors.open(doc.path, "w3.hexViewer") }, "Open in Binary Viewer")));
    return null;
  }
  // Which terrain is the project's own, its map info and its open subterrains are the project's of now.
  if (gone()) return null;
  /** Why the project's own terrain opens read-only: its map info (war3map.w3i) is there but can't be read, as the
   *  cut-off version-25 files of three Chosen Ones chapters opened as projects of their own. Saving objects, start
   *  locations or the tileset writes that file, so nothing is edited, rather than an edit refused at its save. A
   *  chapter's terrain inside its campaign project opens in its own project (above). Null: editable. */
  const lockedText = doc.readOnly ? null : await terrainInfoLock(w3, doc.path, projectTerrain(w3));
  if (gone()) return null;
  /** A partial load of a split project (Open Subterrains…, lib/terrain/openset.ts): the backend gave the closed
   *  subterrains' corners as the default corner and left their objects out; they aren't drawn, the halo around the
   *  open ones is drawn dimmed, and no edit changes either (the backend refuses a save that would). */
  let openState: OpenState | null = null, partial: PartialMask | null = null;
  if (doc.path === projectTerrain(w3) && w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json")) {
    try {
      openState = await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), requireMap(w3).root);
      if (openState?.error) throw new Error(openState.error);
      partial = partialMask(openState, terrain.width, terrain.height);
    } catch (e) {
      el.append(errorView(`Can't tell which subterrains are open: ${errorText(e)}`, h("button.link-inline", { onclick: () => void w3.commands.execute("w3.terrainLayout.openSubterrains") }, "Open Subterrains…")));
      return null;
    }
    if (gone()) return null;
  }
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
    if (gone()) return null;
  }
  return { terrain, savedW3e, lockedText, openState, partial, kept, restoreFailed };
}
