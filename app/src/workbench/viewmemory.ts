// What the views keep per project besides the open tabs (tabmemory.ts): the side bar's container, width, collapsed
// views and scroll, in the webview's storage under the project's root. Camera and scroll states of editors are tab
// view states (EditorDocument.viewState); the functions here only read them back safely.

import { TABS_PREFIX, tabsKey } from "./tabmemory";
import { scrollOf } from "../lib/viewstate";

export const LAYOUT_PREFIX = "w3.layout:";

/** The storage key for a project root: the same folding of the root as the tabs' key. */
export const layoutKey = (root: string) => LAYOUT_PREFIX + tabsKey(root).slice(TABS_PREFIX.length);

export interface SideLayout {
  /** The view container shown (undefined: not remembered). */
  container?: string;
  /** The side bar was hidden. */
  hidden?: boolean;
  /** Its width in px. */
  width?: number;
  /** Ids of the views that were collapsed. */
  collapsed?: string[];
  /** The side bar's scrollTop per container id. */
  scroll?: Record<string, number>;
}

const MIN_WIDTH = 100, MAX_WIDTH = 4000, MAX_ITEMS = 200;

/** The stored layout as text, read defensively: nothing, bad JSON or odd fields give what is usable (never a throw). */
export function readLayout(text: string | null | undefined): SideLayout {
  let raw: unknown;
  try { raw = text ? JSON.parse(text) : null; } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: SideLayout = {};
  if (typeof r.container === "string" && r.container.length <= 200) out.container = r.container;
  if (typeof r.hidden === "boolean") out.hidden = r.hidden;
  if (typeof r.width === "number" && Number.isFinite(r.width) && r.width >= MIN_WIDTH && r.width <= MAX_WIDTH) out.width = Math.round(r.width);
  if (Array.isArray(r.collapsed)) out.collapsed = r.collapsed.filter((s): s is string => typeof s === "string" && s.length <= 200).slice(0, MAX_ITEMS);
  if (r.scroll && typeof r.scroll === "object" && !Array.isArray(r.scroll)) {
    const scroll: Record<string, number> = {};
    for (const [k, v] of Object.entries(r.scroll as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      const n = scrollOf(v);
      if (n !== undefined) scroll[k] = n;
    }
    out.scroll = scroll;
  }
  return out;
}

/** The layout as stored text. */
export const writeLayout = (layout: SideLayout) => JSON.stringify(layout);
