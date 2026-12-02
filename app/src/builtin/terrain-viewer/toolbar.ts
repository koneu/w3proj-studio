// The terrain view's toolbar boxes: the View, Overlays and Behaviour toggles and their groups. Taken out of the
// terrain editor (index.ts), which passes in what they read of the editor in a ToolbarHost; the boxes themselves
// are as they were there (a pure move). Each box adds a function to `viewSyncs`, which the editor runs when the view
// changes (game view, a tab, a setting) so the boxes show what the view draws.

import type { W3Api } from "../../extensions/api";
import { h } from "../../workbench/dom";
import { openGroups } from "./opengroups";
import { switchedOn } from "./switches";
import type { Shown, ToggleLayer } from "./viewmodes";

/** What the toolbar reads of one terrain editor (its closure's state, by getters where the editor replaces it). */
export interface ToolbarHost {
  w3: W3Api;
  /** The view's own choices (not what game view forces). */
  viewState: Record<ToggleLayer, boolean>;
  /** What the view draws now (the editor makes it again on each change). */
  shown(): Shown;
  viewSyncs: (() => void)[];
  gameViewOn(): boolean;
  toggleLayer(layer: ToggleLayer | "water"): boolean | string;
  /** Whether the open tab's own picture is the layer (it is on, and not to be turned off). */
  shownByTab(layer: ToggleLayer | "water"): boolean;
  /** The note of a layer a tab holds on. */
  tabNote(layer: ToggleLayer | "water"): string;
  greyTip(el: HTMLElement, reason: () => string | null): void;
  forcedNote: string;
  keysToMap(): void;
  redraw(): void;
  setSwitch(key: string, value: boolean): unknown;
}

export function toolbarBoxes(host: ToolbarHost) {
  const { w3, viewState, viewSyncs, gameViewOn, greyTip, keysToMap, redraw } = host;
  const FORCED_NOTE = host.forcedNote;
  /** "Label (key)" for a toolbar box's tooltip: the key the command has now. */
  const withKey = (title: string, command: string) => { const k = w3.keybindings.labelFor(command); return k ? `${title} (${k})` : title; };
  /** A tooltip naming the command's key, which follows when the key is changed (stopKeyTitles, in the editor). */
  const keyTitle = (title: string, command: string) => ({ title: withKey(title, command), "data-key-title": title, "data-key-command": command });
  /** A toolbar box for a View item: game view greys it out (the World Editor's View menu does so too). */
  const layerToggle = (label: string, title: string, layer: ToggleLayer | "water", command?: string) => {
    const box = h("input", { type: "checkbox", checked: viewState[layer as ToggleLayer], onchange: () => { if (viewState[layer as ToggleLayer] !== box.checked) host.toggleLayer(layer); keysToMap(); } });
    // The Regions, Pathing and Cameras tabs' own pictures are those layers: on, and not to be turned off, while the tab is open.
    const byTab = () => host.shownByTab(layer);
    // Greyed in game view, a box shows what the view draws then (the choice itself is kept for afterwards).
    viewSyncs.push(() => { box.checked = gameViewOn() ? host.shown()[layer as ToggleLayer] : viewState[layer as ToggleLayer] || byTab(); box.disabled = gameViewOn() || byTab(); });
    const el = h("label.model-toggle", command ? keyTitle(title, command) : { title }, box, ` ${label}`);
    greyTip(el, () => (gameViewOn() ? FORCED_NOTE : byTab() ? host.tabNote(layer) : null));
    return el;
  };
  /** A box for one of the Advanced switches; the command and the box are the same setting. Game view greys it
   *  out when `forced` (View > Shadows in the World Editor). */
  const switchBox = (label: string, title: string, key: string, standard: boolean, forced = false) => {
    const box = h("input", { type: "checkbox", checked: switchedOn(w3, key, standard), onchange: () => { void host.setSwitch(key, box.checked); keysToMap(); } });
    // A forced switch shows what game view draws: on (Shadows, the only one).
    viewSyncs.push(() => { box.checked = (forced && gameViewOn()) || switchedOn(w3, key, standard); if (forced) box.disabled = gameViewOn(); });
    const el = h("label.model-toggle", { title }, box, ` ${label}`);
    if (forced) greyTip(el, () => (gameViewOn() ? FORCED_NOTE : null));
    return el;
  };
  /** A box for a setting of the view's; game view greys it out when `forced`. */
  const toggle = (label: string, get: () => boolean, set: (v: boolean) => void, forced: false | (() => boolean) = false, title?: string | ReturnType<typeof keyTitle>) => {
    const box = h("input", { type: "checkbox", checked: get(), onchange: () => { set(box.checked); redraw(); keysToMap(); } });
    // `forced`: what game view draws for it, which the greyed box shows instead of its own choice.
    viewSyncs.push(() => { box.checked = forced && gameViewOn() ? forced() : get(); if (forced) box.disabled = gameViewOn(); });
    const el = h("label.model-toggle", title === undefined ? {} : typeof title === "string" ? { title } : title, box, ` ${label}`);
    if (forced) greyTip(el, () => (gameViewOn() ? FORCED_NOTE : null));
    return el;
  };
  /** The toolbar's toggles in labelled groups (the World Editor's Layer menu is not copied as a menu). A group is
   *  folded to its name until that is clicked; the open ones are kept per user and follow the folded ones. */
  const toggleGroup = (name: string, hint: string, ...items: (HTMLElement | null)[]) => {
    const header = h("button.model-toggle-group-title", { type: "button", onclick: () => {
      const open = openGroups.read();
      openGroups.write(open.includes(name) ? open.filter((n) => n !== name) : [...open, name]);
      show();
      keysToMap();
    } }, name);
    const group = h("div.model-toggle-group", { role: "group", "aria-label": name, "data-group": name, title: hint }, header, ...items.filter((x) => x));
    const show = () => {
      const open = openGroups.read().includes(name);
      group.classList.toggle("closed", !open);
      header.setAttribute("aria-expanded", String(open));
    };
    show();
    return group;
  };
  return { withKey, keyTitle, layerToggle, switchBox, toggle, toggleGroup };
}
