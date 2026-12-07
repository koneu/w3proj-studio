// The pathing extension without its tool group's panel: what the CLI's host activates (check, rebuild, pack prepare).
// The terrain editor's group (index.ts) is given to activate; headless has no editor to make one for.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TERRAIN_SERVICE, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance } from "../../extensions/services";
import { PATHING_FILE, readPathingOverrides } from "../../lib/terrain/pathingfile";
import { overridesForSize } from "../../lib/terrain/resize";

export const FILE = PATHING_FILE;

/** Makes the pathing tool group for an open terrain editor. */
export type GroupFactory = (w3: W3Api, ed: TerrainEditorHandle) => TerrainToolGroupInstance;

export function activate(w3: W3Api, ctx: ExtensionContext, group?: GroupFactory) {
  void w3.services.get<TerrainService>(TERRAIN_SERVICE).then((terrain) => {
    ctx.subscriptions.push(terrain.registerToolGroup({
      id: "pathing", title: "Pathing", order: 30, create: (ed) => {
        if (!group) throw new Error("The pathing group needs the terrain editor's panel (builtin/terrain-pathing/index.ts).");
        return group(w3, ed);
      },
      filterSavedPathing: async (cells, width, height) => {
        // Unreadable throws: no pathing map is written without its overrides.
        const file = await readPathingOverrides((p) => w3.workspace.readText(p));
        if (!file) return;
        // One of another size: its overrides are ignored, as the editor does.
        const j = overridesForSize(file, width, height);
        if (!j) {
          w3.window.showWarning(`${FILE} is for a ${file.width}×${file.height} pathing map, this map's is ${width}×${height}; its overrides are ignored.`);
          return;
        }
        for (const [x, y, set, clear] of j.cells) if (x >= 0 && x < width && y >= 0 && y < height) cells[y * width + x] = (cells[y * width + x] | set) & ~clear;
      },
    }));
  });
}
