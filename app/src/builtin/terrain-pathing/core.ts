// The pathing extension without its tool group's panel: what the CLI's host activates (check, rebuild, pack prepare).
// The terrain editor's group (index.ts) is given to activate; headless has no editor to make one for.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TERRAIN_SERVICE, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance } from "../../extensions/services";
import { overridesForSize } from "../../lib/terrain/resize";

export const FILE = ".w3proj/pathing.json";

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
        const text = await w3.workspace.readText(FILE).catch(() => null);
        if (text === null) return;
        // An unreadable file or one of another size: its overrides are ignored, as the editor does.
        let parsed: unknown = null;
        try { parsed = JSON.parse(text); } catch { /* said below */ }
        const j = overridesForSize(parsed, width, height);
        if (!j) {
          w3.window.showWarning(`${FILE} isn't a pathing overrides file for this ${width}×${height} pathing map; its overrides are ignored.`);
          return;
        }
        for (const [x, y, set, clear] of j.cells) if (x >= 0 && x < width && y >= 0 && y < height) cells[y * width + x] = (cells[y * width + x] | set) & ~clear;
      },
    }));
  });
}
