// The frameless window's resize zones, as in VS Code: a thin strip along every edge and a larger square at every
// corner. A press on one hands the drag to the window system (Tauri's start-resize-dragging), which resizes the way
// it does for any window on Windows and on Linux. The strips are a few pixels wide so they take little from what lies
// under them (the activity bar, scrollbars).

import { getCurrentWindow } from "@tauri-apps/api/window";
import { h } from "./dom";

type Direction = "North" | "South" | "East" | "West" | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest";

/** Thickness of the edge strips and size of the corner squares, in px. */
export const EDGE_PX = 4;
export const CORNER_PX = 8;

const CURSORS: Record<Direction, string> = {
  North: "ns-resize", South: "ns-resize", East: "ew-resize", West: "ew-resize",
  NorthEast: "nesw-resize", SouthWest: "nesw-resize", NorthWest: "nwse-resize", SouthEast: "nwse-resize",
};

/** The smoke test sets `window.__w3ResizeProbe` to see which direction a press asks for (the window system's drag itself
 *  can't be watched); then no real drag is started. */
function startResize(direction: Direction) {
  const probe = (globalThis as { __w3ResizeProbe?: (d: Direction) => void }).__w3ResizeProbe;
  if (probe) probe(direction);
  else void getCurrentWindow().startResizeDragging(direction).catch(() => {});
}

export function createWindowEdges(start: (direction: Direction) => void = startResize): HTMLElement {
  const e = `${EDGE_PX}px`, c = `${CORNER_PX}px`;
  const zone = (direction: Direction, style: Partial<CSSStyleDeclaration>) => {
    const el = h("div.window-edge", { "data-resize": direction });
    Object.assign(el.style, { cursor: CURSORS[direction] }, style);
    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      try { start(direction); } catch { /* No window here (the browser demo). */ }
    });
    return el;
  };
  return h("div.window-edges", {},
    zone("North", { top: "0", left: c, right: c, height: e }),
    zone("South", { bottom: "0", left: c, right: c, height: e }),
    zone("West", { left: "0", top: c, bottom: c, width: e }),
    zone("East", { right: "0", top: c, bottom: c, width: e }),
    zone("NorthWest", { top: "0", left: "0", width: c, height: c }),
    zone("NorthEast", { top: "0", right: "0", width: c, height: c }),
    zone("SouthWest", { bottom: "0", left: "0", width: c, height: c }),
    zone("SouthEast", { bottom: "0", right: "0", width: c, height: c }));
}
