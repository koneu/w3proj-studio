// The Object Editor's list element: group headings that are kept between redraws, and rows made when they come into
// view (a long list shows a window of them between two spacers). index.ts decides what the entries are.

import { h } from "../../workbench/dom";
import { listWindow, WINDOW_ABOVE } from "./listwindow";

/** An entry of the list: a heading, or a row that is made when it comes into view. */
export type Entry = HTMLElement | (() => HTMLElement);

/** Puts the rows in the list, touching only what differs from what is there. */
export function putRows(listEl: HTMLElement, next: HTMLElement[]): void {
  const now = listEl.children;
  if (now.length !== next.length) { listEl.replaceChildren(...next); return; }
  const differs = next.flatMap((el, i) => (now[i] === el ? [] : [i]));
  // A few rows made anew (a name typed): each in its place. More, or rows that moved: all of it.
  if (differs.length > 32 || differs.some((i) => next[i].parentNode === listEl)) { listEl.replaceChildren(...next); return; }
  for (const i of differs) now[i].replaceWith(next[i]);
}

export type HeadOptions = { title?: string; action?: HTMLElement; cls?: string; open?: boolean; toggle?: () => void };

/** Makes the list element show entries; `closed` says whether the editor is gone (no redraw then). */
export function createListView(listEl: HTMLElement, closed: () => boolean) {
  /** The list's group headings, kept: their text and what stands beside it are set on each redraw. */
  const heads = new Map<string, HTMLElement>();
  const head = (key: string, text: string, opts: HeadOptions = {}) => {
    let el = heads.get(key);
    if (!el) heads.set(key, (el = h(`div.obj-group${opts.cls ?? ""}`)));
    el.title = opts.title ?? "";
    el.classList.toggle("obj-fold", !!opts.toggle);
    el.classList.toggle("open", !!opts.open);
    el.onclick = opts.toggle ?? null;
    el.replaceChildren(h("span", {}, text), ...(opts.action ? [opts.action] : []));
    return el;
  };
  let entries: Entry[] = [];
  /** What a row and a heading measure, taken from the first ones laid out. */
  let rowHeight = 26, headHeight = 28;
  const spacers = [h("div.obj-space"), h("div.obj-space")];
  /** Puts the entries in the list: all of a short one, else those in and near the view. */
  const showEntries = () => {
    const make = (e: Entry) => (typeof e === "function" ? e() : e);
    if (entries.length <= WINDOW_ABOVE) { putRows(listEl, entries.map(make)); return; }
    // Not laid out yet (the editor isn't shown): a screen's worth.
    const w = listWindow(entries.map((e) => (typeof e === "function" ? rowHeight : headHeight)), listEl.scrollTop, listEl.clientHeight || 1000, 400);
    const shown = entries.slice(w.from, w.to).map(make);
    spacers[0].style.height = `${w.before}px`;
    spacers[1].style.height = `${w.after}px`;
    putRows(listEl, [spacers[0], ...shown, spacers[1]]);
    const row = shown.find((el) => el.classList.contains("obj-item"))?.offsetHeight, heading = shown.find((el) => el.classList.contains("obj-group"))?.offsetHeight;
    if ((row && row !== rowHeight) || (heading && heading !== headHeight)) {
      rowHeight = row || rowHeight;
      headHeight = heading || headHeight;
      showEntries();
    }
  };
  let scrollFrame = 0;
  const showSoon = () => { if (entries.length > WINDOW_ABOVE && !scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; if (!closed()) showEntries(); }); };
  listEl.addEventListener("scroll", showSoon, { passive: true });
  // A taller list (the window, or the editor coming into view) holds more rows.
  const listSize = new ResizeObserver(showSoon);
  listSize.observe(listEl);
  return {
    head,
    /** Replaces the entries and shows them. */
    setEntries: (next: Entry[]) => { entries = next; showEntries(); },
    disconnect: () => listSize.disconnect(),
  };
}
