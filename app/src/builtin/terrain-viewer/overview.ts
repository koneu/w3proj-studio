// The terrain viewer's side view in the activity bar (like the World Editor's terrain palette): the map's facts and the
// ways into the 3D view, the layout, the terrain settings and the map size.

import type { Disposable, W3Api } from "../../extensions/api";
import { TILESETS } from "../../lib/terrain/tilesets";
import { h } from "../../workbench/dom";
import { parseW3e } from "../../lib/terrain/w3e";
import { readTerrainBytes } from "../../lib/terrain/w3etext";
import { projectTerrain } from "./editorshare";

export function registerOverview(w3: W3Api): Disposable[] {
  return [
    // Activity bar entry (like the World Editor's terrain palette): map facts and
    // a way into the 3D view.
    w3.views.register("w3.terrain.overview", {
      render(el) {
        if (!w3.workspace.project()) {
          el.append(h("div.view-empty", {}, "Open or import a project to view its terrain."));
          return;
        }
        const path = projectTerrain(w3);
        if (!path) {
          el.append(h("div.view-empty", {}, "This project has no war3map.w3e."));
          return;
        }
        const open = () => w3.commands.execute("w3.terrain.open").catch((e) => w3.window.showError(String(e)));
        // The Subterrains extension's editor of the terrain's layout (a command: it may be off).
        const layout = () => w3.commands.execute("w3.terrainLayout.edit").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const settings = () => w3.commands.execute("w3.terrain.settings").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const mapSize = () => w3.commands.execute("w3.terrainMapSize.edit").catch((e) => w3.window.showError(String((e as Error).message ?? e)));
        const facts = h("div.terrain-facts.muted", {}, "Reading terrain…");
        el.append(
          h("div.tree", {},
            h("div.tree-row.obj-kind", { onclick: open, title: "F3" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Open 3D view")),
            h("div.tree-row.obj-kind", { onclick: layout, title: "The subterrains as rectangles over the map: draw, resize, rename, join, delete, or split a flat terrain" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Edit Terrain Layout")),
            h("div.tree-row.obj-kind", { onclick: settings, title: "The tileset, the map's ground tiles and cliff types, the canvas and the terrain's other settings" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Edit Tileset / Terrain Settings")),
            h("div.tree-row.obj-kind", { onclick: mapSize, title: "Grow or shrink the map per side and set the unplayable border (camera bounds)" },
              h("span.tree-icon", {}, "›"), h("span.tree-label", {}, "Map Size and Camera Bounds"))),
          facts,
        );
        readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }).then((buf) => {
          const t = parseW3e(buf);
          facts.replaceChildren(
            h("div", {}, TILESETS[t.tileset] ?? `Tileset ${t.tileset}`),
            h("div", {}, `${t.width - 1} × ${t.height - 1} tiles · w3e v${t.version}`),
            h("div", {}, `Ground: ${t.groundTiles.join(", ")}`),
          );
        }).catch((e) => { facts.textContent = String((e as Error).message ?? e); });
      },
    }),
    w3.workspace.onDidChange(() => w3.views.refresh("w3.terrain.overview")),
  ];
}
