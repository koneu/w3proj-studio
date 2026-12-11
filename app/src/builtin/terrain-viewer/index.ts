// The terrain viewer: registers what the extension contributes and makes a terrain editor per tab. What all its editors
// share is the host's (host.ts); one editor is editor.ts, made from what editoropen.ts read; the commands are
// projectcommands.ts and editorcommands.ts, the side view overview.ts, the AI tools mcptools.ts.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TERRAIN_SERVICE } from "../../extensions/services";
import { errorView } from "../../workbench/dom";
import { errorText } from "../../lib/oserror";
import { projectTerrain } from "./editorshare";
import { inPlaceProvider } from "./inplace";
import { clearTileColors } from "./minimapgen";
import { clearShadowMeshes } from "./shadowmap";
import { importScope } from "./filewatch";
import { itemDropsEditor } from "./dropstab";
import { dropOverviewEditor } from "./dropoverviewtab";
import { fairnessEditor, FAIRNESS_DOC } from "./fairnesstab";
import { registerMcpTools } from "./mcptools";
import { createTerrainHost } from "./host";
import { registerProjectCommands } from "./projectcommands";
import { registerEditorCommands } from "./editorcommands";
import { registerPrefabCommands } from "./prefabcommands";
import { registerOverview } from "./overview";
import { openTerrainFiles } from "./editoropen";
import { createTerrainEditor } from "./editor";

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const host = createTerrainHost(w3, ctx);
  const { toolGroups, liveEditor, terrainDoc, ownEditor, editorOf, refuseLostView, rebuildSoon, rebuilding } = host;
  ctx.subscriptions.push(...registerProjectCommands(w3, host));
  ctx.subscriptions.push(...registerMcpTools(w3, { dropSource: () => toolGroups.editors.get(projectTerrain(w3) ?? "")?.dropSource ?? null, liveEditor, terrainDoc, ownEditor, editorOf, refuseLostView, rebuildSoon, rebuilding }));
  ctx.subscriptions.push(
    w3.services.provide(TERRAIN_SERVICE, toolGroups),
    ...registerEditorCommands(w3, host),
    ...registerPrefabCommands(w3, host),
    ...registerOverview(w3),
    // What was made from the game's files (shadow meshes, minimap colours) is valid while the same imports could
    // replace them: another project, or an import added, removed or renamed, makes it again.
    (() => {
      let scope = importScope(w3.workspace.project()?.root, w3.workspace.files());
      return w3.workspace.onDidChange(() => {
        const now = importScope(w3.workspace.project()?.root, w3.workspace.files());
        if (now === scope) return;
        scope = now;
        clearShadowMeshes();
        clearTileColors();
      });
    })(),

    // The Item Drops tab: the drops of the objects the project's terrain editor holds (dropstab.ts).
    w3.editors.registerProvider("w3.itemDrops", {
      resolve: (el) => itemDropsEditor(w3, el, {
        registry: toolGroups,
        terrainPath: () => projectTerrain(w3),
        openTerrain: () => w3.commands.execute("w3.terrain.open").then(() => undefined),
      }),
    }),

    // The Drop Tables overview tab: every drop of creeps, objects and item tables in one table (dropoverviewtab.ts).
    w3.editors.registerProvider("w3.dropOverview", {
      resolve: (el) => dropOverviewEditor(w3, el, {
        registry: toolGroups,
        terrainPath: () => projectTerrain(w3),
        openTerrain: () => w3.commands.execute("w3.terrain.open").then(() => undefined),
      }),
    }),

    // The Fairness Report tab: the starts side by side (fairnesstab.ts).
    w3.commands.register("w3.terrain.fairness", () => w3.editors.open(FAIRNESS_DOC)),
    w3.editors.registerProvider("w3.fairness", { resolve: (el) => fairnessEditor(w3, el, terrainDoc) }),

    // A map resize makes the editor again inside its tab (inplace.ts): the tab and its instance stay.
    w3.editors.registerProvider("w3.terrainViewer", inPlaceProvider(host.inPlace, {
      async resolve(el, doc) {
        // The tab this editor is made in (inplace.ts lists it before it asks for the editor): closed while the files
        // are read, and no editor is made.
        const tab = host.inPlace.get(doc.path);
        const opened = await openTerrainFiles(w3, el, doc, () => !!tab?.disposed);
        return opened ? createTerrainEditor(host, el, doc, opened) : {};
      },
    }, (el, e) => el.append(errorView(`The terrain editor couldn't be made again: ${errorText(e)}`)))),
  );
}
