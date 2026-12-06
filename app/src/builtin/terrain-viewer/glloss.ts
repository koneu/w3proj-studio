// A terrain editor's lost WebGL context. A loss (a GPU reset, a driver hiccup) takes every texture, mesh and model on
// the GPU with it. Drawing stops and a message says so, over the view. No edit lands on a view that isn't drawn: the
// message takes the mouse, the toolbar and panels go inert, keys, undo and redo do nothing, and the commands and MCP
// tools that edit refuse (the host's lostViews). The edits stay in memory and saving works as before. When the context
// comes back, the view is made again in place from what it holds (the renderer's contextRestored, then the models
// through a new loader: the editor's `restored`), with the terrain, the placed objects, the undo steps, the selection,
// the camera and the toggles as they were; nothing is read from the map again. If that fails, the message stays and
// offers Reopen (refused while edits are unsaved: it reads the terrain from disk).

import type { EditorDocument, W3Api } from "../../extensions/api";
import { watchContextLoss } from "../../lib/model/contextloss";
import { errorText } from "../../lib/oserror";
import { h } from "../../workbench/dom";
import type { TerrainRenderer } from "./renderer";

export interface GlLoss {
  /** Set from a loss until the view is made again on the restored context. */
  readonly dead: boolean;
  /** The message over the view (hidden while the view is drawn). */
  readonly element: HTMLElement;
  dispose(): void;
}

/** Watches the canvas of the editor of `doc` (in `el`) for a lost context. `restored`: the renderer is made again on the
 *  restored context; the editor makes the rest. */
export function watchGlLoss(o: { w3: W3Api; doc: EditorDocument; el: HTMLElement; canvas: HTMLCanvasElement; renderer: TerrainRenderer;
  lostViews: Set<string>; restored(): void }): GlLoss {
  const { w3, doc, el, canvas, renderer, lostViews } = o;
  let dead = false;
  /** What the toolbar and panels lost to the message (inert), given back once the view is made again. */
  let inert: HTMLElement[] = [];
  const message = h("div.gl-lost-text");
  const element = h("div.gl-lost", { hidden: true }, message);
  const reopenAfterLoss = async () => {
    if (w3.editors.isDirty(doc.path)) {
      void w3.window.showWarning("Save first (Ctrl+S): opening the editor again reads the terrain from disk, and the unsaved edits would be lost.");
      return;
    }
    await w3.editors.close(doc.path);
    await w3.editors.open(doc.path, "w3.terrainViewer");
  };
  const watch = watchContextLoss(canvas, {
    lost: () => {
      dead = true;
      lostViews.add(doc.path);
      // The toolbar, the tool tabs and the side panels can't be used either: only the message and saving.
      inert = [...el.querySelectorAll<HTMLElement>(".model-main > :not(.model-stage), .model-side")].filter((x) => !x.inert);
      for (const x of inert) x.inert = true;
      message.replaceChildren(
        h("div", {}, "The graphics device was reset (WebGL context lost), and the 3D view stopped."),
        h("div", {}, "Your edits are kept, and saving works. The view comes back when the graphics device does; if it doesn't, save (Ctrl+S), then open the editor again."),
        h("button", { onclick: () => void reopenAfterLoss() }, "Reopen editor"));
      element.hidden = false;
    },
    restored: () => {
      try {
        renderer.contextRestored();
      } catch (e) {
        message.replaceChildren(
          h("div", {}, `The graphics device came back, but the 3D view couldn't be made again: ${errorText(e)}`),
          h("div", {}, "Your edits are kept, and saving works. Save (Ctrl+S), then open the editor again to see the map."),
          h("button", { onclick: () => void reopenAfterLoss() }, "Reopen editor"));
        return;
      }
      dead = false;
      lostViews.delete(doc.path);
      for (const x of inert) x.inert = false;
      inert = [];
      element.hidden = true;
      o.restored();
    },
  });
  return {
    get dead() { return dead; },
    element,
    dispose: () => {
      watch.dispose();
      if (dead) lostViews.delete(doc.path);
    },
  };
}
