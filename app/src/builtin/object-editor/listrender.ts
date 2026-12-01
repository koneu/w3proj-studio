// The Object Editor's object list: its rows (made again only when what they show changed), the groups (modified
// standard, a chapter's campaign, custom, the game's standard objects by heading) and the clicks on a row.

import { h } from "../../workbench/dom";
import { createListView, type Entry } from "./listview";
import { hasMods, listedObjects, matchesStandard, objectKey, ownIconOf, rangeSelection, rowShows, sortStandard, toggleSelection, type Obj } from "./objectlist";
import { stripColors } from "./service";
import { ICON_FIELD } from "./shared";
import { standardGroups } from "./standard";
import type { EditorState } from "./editorstate";

/** What the list asks of the rest of the editor. */
export interface ListActions {
  /** Right click on a row of the map's own objects. */
  itemMenu(o: Obj, e: MouseEvent): void;
  /** Removes the standard entries without modifications that `which` accepts. */
  cleanUpStandard(which: (o: Obj) => boolean): void;
}

export function createObjectList(st: EditorState, actions: ListActions) {
  const { w3, kind, file, listEl } = st;

  /** Icon of an object: its own art field if modified, else the base object's. */
  const itemIcon = (o: Obj) => {
    const img = h("img.obj-icon", { alt: "" });
    const { kd } = st;
    if (kd) {
      const own = ownIconOf(o, ICON_FIELD[kind]) as string | undefined;
      void st.icons(kd, kind, o.id ?? o.base, o.base, own).then((src) => { if (src) img.src = src; else img.classList.add("none"); });
    } else img.classList.add("none");
    return img;
  };

  const clickItem = (o: Obj, e: MouseEvent) => {
    if (e.shiftKey && st.selected && st.visible.includes(st.selected)) {
      st.selection = rangeSelection(st.visible, st.selected, o);
    } else if (e.ctrlKey || e.metaKey) {
      st.selected = toggleSelection(st.selection, st.selected, o);
    } else {
      st.select(o);
    }
    st.renderDetail();
  };

  /** The list's rows by object, with what each shows (`shows`). A click redraws the list with the detail, and a
   *  row is made again only when what it shows changed: making all of them anew took a 1000-object list seconds
   *  to lay out and paint on every click. */
  const rows = new WeakMap<Obj, { shows: string; el: HTMLElement }>();
  const rowOf = (o: Obj, name: string, ofCampaign: boolean, selected: boolean) => {
    const base = stripColors(st.baseName(o));
    const ownIcon = ownIconOf(o, ICON_FIELD[kind]);
    // The icon is the base's while the object has none of its own: the game data and the graphics mode decide it.
    const clash = !ofCampaign && st.conflicts.has(objectKey(o));
    // The chapter's own object that replaces one of its campaign's (the World Editor shows these in magenta).
    const overrides = !ofCampaign && !!st.campaignOf(o);
    const shows = rowShows({ ofCampaign, overrides, id: o.id ?? null, base: o.base, name, baseName: base, ownIcon: ownIcon ?? null, hasData: !!st.kd, graphicsMode: w3.settings.get<string>("game.graphicsMode") ?? "", clash });
    let row = rows.get(o);
    if (row?.shows !== shows) {
      const el = h(`div.obj-item${ofCampaign ? ".obj-campaign" : ""}${overrides ? ".obj-overrides" : ""}`, ofCampaign
        ? { title: `${o.id ? "A custom object" : "A game object the campaign changes"}${o.id ? " of the campaign" : ""}: changing a field gives this map its own override`, onclick: () => { st.select(st.overrideOf(o)); st.renderDetail(); } }
        : { onclick: (e: MouseEvent) => clickItem(o, e), oncontextmenu: (e: MouseEvent) => actions.itemMenu(o, e), ...(overrides ? { title: "Overrides the campaign's object in this map (only the fields changed)" } : {}) },
      ICON_FIELD[kind] ? itemIcon(o) : null,
      h("code", {}, o.id ?? o.base),
      o.id ? h("small", { title: base }, `← ${o.base}`) : null,
      h("span", {}, name),
      ofCampaign ? h("span.badge", {}, "campaign") : null,
      overrides ? h("span.badge.obj-override-badge", {}, "overrides campaign") : null,
      clash ? h("span.badge.obj-conflict", { title: "Changed outside while you had unsaved edits to it" }, "changed outside") : null);
      rows.set(o, (row = { shows, el }));
    }
    row.el.classList.toggle("selected", selected);
    return row.el;
  };
  const listView = createListView(listEl, () => st.closed);
  const head = listView.head;
  const renderList = () => {
    const { filter } = st;
    // Each object's name is asked for several times (the order, the filter, the row).
    const names = new Map<Obj, string>();
    const named = (of: (o: Obj) => string) => (o: Obj) => { let n = names.get(o); if (n === undefined) names.set(o, (n = of(o))); return n; };
    const listed = (objs: Obj[], name: (o: Obj) => string, sortKey: (o: Obj) => string) =>
      listedObjects(objs, { filter, sortByName: st.sortByName, name, sortKey, searchText: (base) => st.kd?.searchText(base) ?? "" });
    const plainName = named(st.nameOf);
    const own = named((o) => st.labelOf(o, st.nameOf(o), st.resolveStr));
    const custom = listed(file.custom, own, plainName), standard = listed(file.original, own, plainName);
    // With a filter, only the listed entries are cleaned up.
    const unchanged = standard.filter((o) => !hasMods(o));
    const cleanUp = unchanged.length
      ? h("button.link-inline", {
        title: filter ? "Remove the listed standard objects that have no modified fields" : "Remove standard objects that have no modified fields",
        onclick: () => { const going = new Set(unchanged); actions.cleanUpStandard((o) => going.has(o)); },
      }, `Clean up (${unchanged.length})`)
      : undefined;
    const visible = (st.visible = [...standard, ...custom]);
    const out: Entry[] = [head("standard", `Modified standard (${standard.length})`, { action: cleanUp }), ...standard.map((o) => () => rowOf(o, own(o), false, st.selection.has(o)))];
    // A chapter map's campaign's objects: a change to a field makes this map's own override (the World Editor does the same).
    // After the standard ones and before the map's own custom ones, as the World Editor's chapter Object Editor
    // puts its "Campaign Units" after the standard races and before "Custom Units".
    if (st.campaignError) out.push(head("campaign-error", "Campaign: its object data can't be read", { title: st.campaignError, cls: ".obj-campaign-error" }));
    else if (st.campaign) {
      const theirs = named((o) => st.labelOf(o, st.campaignName(o), st.campaignStr)), items = listed(st.campaignListed(), theirs, named(st.campaignName));
      out.push(head("campaign", `Campaign (${items.length})`, { title: `The campaign's ${st.kindInfo?.label.toLowerCase() ?? "objects"} (war3campaign.${kind}): this map has them too. Changing a field of one gives this map its own override of it (the campaign's stays).` }),
        ...items.map((o) => () => { const { selected } = st; return rowOf(o, theirs(o), true, !!selected && st.selection.size === 1 && st.isUntouched(selected) && objectKey(selected) === objectKey(o)); }));
    }
    out.push(head("custom", `Custom (${custom.length})`), ...custom.map((o) => () => rowOf(o, own(o), false, st.selection.has(o))));
    out.push(...standardRows(visible));
    listView.setEntries(out);
  };
  /** Which of the standard objects' headings are open: "" for the whole list, else a group's label. */
  const openStandard = new Set<string>();
  /** The standard objects the map doesn't change (nor its campaign, which lists its own). With a filter, the
   *  headings holding a match are open. Rows shown are added to `shown`. */
  const standardRows = (shown: Obj[]): Entry[] => {
    const { kd, filter } = st;
    if (!kd) return [];
    const elsewhere = new Set([...file.original, ...((st.campaign?.original ?? []) as Obj[])].map((o) => o.base));
    const groups = standardGroups(kd, elsewhere).map((g) => {
      // Names are only looked up where they're needed: with a filter, or in an open group.
      const entry = (base: string) => {
        const o = st.standardOf(base);
        const name = st.nameOf(o);
        return { o, name, label: st.labelOf(o, name, st.resolveStr) };
      };
      const matching = filter
        ? g.ids.map(entry).filter((e) => matchesStandard(filter, e, kd.searchText(e.o.base)))
        : null;
      return { label: g.label, count: matching?.length ?? g.ids.length, entries: () => matching ?? g.ids.map(entry) };
    }).filter((g) => g.count);
    const total = groups.reduce((n, g) => n + g.count, 0);
    const fold = (key: string) => (filter ? undefined : () => { if (!openStandard.delete(key)) openStandard.add(key); renderList(); });
    const all = !!filter || openStandard.has("");
    const out: Entry[] = [head("game", `Standard (${total})`, { title: "The game's objects this map doesn't change. Changing a field adds the object to the map.", open: all, toggle: fold("") })];
    if (!all) return out;
    for (const g of groups) {
      const open = !!filter || openStandard.has(g.label);
      out.push(head(`game:${g.label}`, `${g.label} (${g.count})`, { cls: ".obj-subgroup", open, toggle: fold(g.label) }));
      if (!open) continue;
      for (const e of sortStandard(g.entries())) {
        shown.push(e.o);
        out.push(() => rowOf(e.o, e.label, false, st.selection.has(e.o)));
      }
    }
    return out;
  };
  /** Opens the headings a standard object is under. */
  const reveal = (base: string) => {
    if (!st.kd) return;
    const group = standardGroups(st.kd, new Set()).find((g) => g.ids.includes(base));
    if (group) { openStandard.add(""); openStandard.add(group.label); }
  };

  return { renderList, reveal, disconnect: () => listView.disconnect() };
}
