// The Drop Tables overview tab (w3:drop-overview): every drop of the placed creeps, of placed objects that drop
// something and of the map's item tables in one sortable, filterable table, with a summary line per camp and for the map,
// and, on a melee map, the marks of the melee guide's rules. The rows are dropoverview.ts's (the MCP tool list_drops
// gives the same ones); a click on a row shows the unit in the terrain editor. Chance, item and a random item's class
// and level are edited in place, through the same path as the Item Drops tab (bulkDrops, then the terrain editor's
// setDrops: one undo step of that editor, the same refusals).

import type { EditorInstance, W3Api } from "../../extensions/api";
import { MAP_INFO_SERVICE, OBJECTS_SERVICE, type MapInfoService, type ObjectsService } from "../../extensions/services";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { ITEM_CLASSES, MAX_ITEM_LEVEL, parseRandomId, randomObjectId } from "../../lib/objects/randomids";
import { h } from "../../workbench/dom";
import { COLUMNS, cellText, filterRows, sortRows, summaryText, type ColumnKey, type DropRow, type GroupSummary, type Mark } from "./dropoverview";
import { loadOverview, type LoadedOverview } from "./dropoverviewdata";
import type { DropsSource } from "./dropstab";
import { randomItemEntries } from "./dropsedit";
import { bulkDrops, dropChance, setItemChance } from "./dropsview";
import type { TerrainToolRegistry } from "./toolhost";
import { dropsOf, type DropItem } from "./unitprops";

/** The tab's virtual document. */
export const DROP_OVERVIEW_DOC = "w3:drop-overview";

export interface DropOverviewDeps {
  registry: TerrainToolRegistry;
  terrainPath(): string | null;
  openTerrain(): Promise<void>;
}

export function dropOverviewEditor(w3: W3Api, el: HTMLElement, deps: DropOverviewDeps): EditorInstance {
  const { registry } = deps;
  const source = (): DropsSource | null => registry.editors.get(deps.terrainPath() ?? "")?.dropSource ?? null;
  const root = h("div.settings.bal.dov", { tabindex: "-1", onkeydown: (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    const step = undoStepOf(w3.keybindings.commandsFor(e));
    if (step === "undo") { e.preventDefault(); source()?.undo(); }
    else if (step === "redo") { e.preventDefault(); source()?.redo(); }
  } });
  addKeyContext(root, UNDO_CONTEXT);
  el.append(root);
  let sortKey: ColumnKey | null = null, descending = false, onlyMarked = false;
  const filters: Partial<Record<ColumnKey, string>> = {};
  let disposed = false, seq = 0, timer: ReturnType<typeof setTimeout> | undefined, stale = false;
  /** The sets each object's rows were made from, as shown: an edit is refused when they changed meanwhile. */
  let seen = new Map<string, DropItem[][]>();

  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (root.isConnected && root.offsetParent !== null) void render(); else stale = true; }, 30);
  };
  const subs = [
    registry.onDidEdit((what) => { if (what.objects) soon(); }),
    registry.dropSourcesChanged.add(soon),
    w3.workspace.onDidSave((p) => { if (/(^|\/)war3map\.(w3i|w3t)(\.json)?$/i.test(p)) soon(); }),
    w3.editors.onDidChangeActive((a) => { if (a?.path === DROP_OVERVIEW_DOC && stale) { stale = false; void render(); } }),
  ];
  void w3.services.get<MapInfoService>(MAP_INFO_SERVICE).then((s) => { if (!disposed) subs.push(s.onDidEdit(soon)); }, () => {});
  const warn = (m: string) => { void w3.window.showWarning(m); soon(); };

  async function render() {
    const my = ++seq;
    const src = source();
    if (!src) {
      root.replaceChildren(h("h1", {}, "Drop Tables"), h("p.muted", {}, "The drops are those of the placed objects in the terrain editor. Open it to see them here."),
        h("button", { "data-prop": "open-terrain", onclick: () => void deps.openTerrain().catch((e) => w3.window.showError(String((e as Error).message ?? e))) }, "Open the terrain editor"));
      return;
    }
    let loaded: LoadedOverview;
    try { loaded = await loadOverview(w3, src); } catch (e) {
      if (my === seq && !disposed) root.replaceChildren(h("h1", {}, "Drop Tables"), h("p", {}, `The drops couldn't be read: ${(e as Error).message ?? e}`));
      return;
    }
    // Something newer started, the tab closed or another editor took over meanwhile: that one shows.
    if (my !== seq || disposed || source() !== src) return;
    seen = new Map([...loaded.info].map(([ref, d]) => { const x = dropsOf(d.entry); return [ref, x.mode === "custom" ? structuredClone(x.sets) : []]; }));
    draw(src, loaded);
  }

  /** One in-place edit of an own set's item: the set after `change`, as the drops editor sends it. */
  function edit(src: DropsSource, loaded: LoadedOverview, row: DropRow, change: (set: DropItem[]) => DropItem[]) {
    const info = loaded.info.get(row.ref);
    const was = seen.get(row.ref);
    if (!info || !was) { warn("Not changed: the object isn't there any more."); return; }
    const next = structuredClone(was);
    next[row.set - 1] = change(next[row.set - 1] ?? []);
    const r = bulkDrops([info.entry], { op: "editSets", seen: was, sets: next });
    if ("error" in r) { warn(`Not changed: ${r.error}`); return; }
    const why = src.setDrops([{ entry: info.entry, facts: info.facts, drops: r.drops[0] }]);
    if (why) warn(`Not changed: ${why}`);
  }

  function draw(src: DropsSource, loaded: LoadedOverview) {
    const ov = loaded.overview;
    const focused = (document.activeElement as HTMLElement | null)?.closest?.(".dov") === root ? (document.activeElement as HTMLElement).dataset.prop : undefined;
    const scrolls = [...root.querySelectorAll<HTMLElement>("[data-scroll]")].map((x) => [x.dataset.scroll, x.scrollTop] as const);
    const showRefs = (refs: readonly string[]) => {
      const entries = refs.map((r) => loaded.info.get(r)?.entry).filter((e): e is NonNullable<typeof e> => !!e);
      if (entries.length) void src.show(entries).catch((e) => w3.window.showError(String((e as Error).message ?? e)));
    };
    const badges = (marks: readonly Mark[]) => marks.map((m) => h("span.dov-mark", { title: m.text, "data-rule": m.rule, style: "margin-right:.4em;padding:0 .4em;border-radius:3px;background:var(--warning-bg, #7a5c00);color:var(--warning-fg, #fff)" }, m.rule));

    const groupOf = new Map(ov.groups.map((g) => [g.key, g]));
    let rows: DropRow[] = filterRows(ov.rows, filters);
    if (onlyMarked) rows = rows.filter((r) => r.marks.length);
    if (sortKey) rows = sortRows(rows, sortKey, descending);

    const header = (c: (typeof COLUMNS)[number]) => h("th", { class: c.numeric ? "num" : "" },
      h("button.link-inline.bal-sort", { title: `Sort by ${c.label}`, "data-sort": c.key,
        onclick: () => { if (sortKey === c.key) descending = !descending; else { sortKey = c.key; descending = false; } draw(src, loaded); } },
      c.label + (sortKey === c.key ? (descending ? " ▼" : " ▲") : "")));
    const filterCell = (c: (typeof COLUMNS)[number]) => h("th", {}, h("input", { type: "search", "data-prop": `filter-${c.key}`, placeholder: "Filter", value: filters[c.key] ?? "", style: "width:100%;min-width:4em",
      oninput: (e: Event) => { filters[c.key] = (e.target as HTMLInputElement).value; draw(src, loaded); } }));

    const itemCell = (r: DropRow) => {
      if (!r.editable) return h("td", { "data-col": "item" }, r.item);
      return h("td", { "data-col": "item" }, h("button.link-inline", { "data-prop": `item-${r.key}`, title: `${r.itemId}: choose another item or a random item`,
        onclick: async () => {
          const svc = await w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null);
          const o = await svc?.pick(root, { title: `The item of set ${r.set}`, kinds: ["w3t"], extra: randomItemEntries() });
          if (o?.id && o.id !== r.itemId) edit(src, loaded, r, (set) => set.map((it, i) => (i === r.index ? { ...it, id: o.id } : it)));
        } }, r.item));
    };
    const randomSelects = (r: DropRow) => {
      const parsed = r.editable && r.random ? parseRandomId(r.itemId) : undefined;
      if (!parsed || parsed.kind !== "item") return [h("td", { "data-col": "class" }, r.itemClass ?? ""), h("td.num", { "data-col": "itemLevel" }, cellText(r, "itemLevel"))];
      const next = (change: { itemClass?: number; level?: number }) => {
        let id: string;
        try { id = randomObjectId({ ...parsed, ...change }); } catch (e) { warn(`Not changed: ${(e as Error).message}`); return; }
        if (id !== r.itemId) edit(src, loaded, r, (set) => set.map((it, i) => (i === r.index ? { ...it, id } : it)));
      };
      return [
        h("td", { "data-col": "class" }, h("select", { "data-prop": `class-${r.key}`, onchange: (e: Event) => next({ itemClass: Number((e.target as HTMLSelectElement).value) }) },
          ...ITEM_CLASSES.map((c, i) => h("option", { value: String(i), selected: i === parsed.itemClass }, c.label)))),
        h("td.num", { "data-col": "itemLevel" }, h("select", { "data-prop": `level-${r.key}`, onchange: (e: Event) => next({ level: Number((e.target as HTMLSelectElement).value) }) },
          h("option", { value: "-1", selected: parsed.level < 0 }, "any"),
          ...Array.from({ length: MAX_ITEM_LEVEL + 1 }, (_, i) => h("option", { value: String(i), selected: i === parsed.level }, String(i))))),
      ];
    };
    const chanceCell = (r: DropRow) => {
      if (r.chance === undefined) return h("td.num", { "data-col": "chance" }, "");
      if (!r.editable) return h("td.num", { "data-col": "chance", title: r.via === undefined ? "" : "From a map item table: edit it in Map Properties" }, String(r.chance));
      return h("td.num", { "data-col": "chance" }, h("input", { type: "number", min: 1, max: 100, step: 1, value: String(r.chance), "data-prop": `chance-${r.key}`, style: "width:5em", title: "Chance in percent",
        onclick: (e: Event) => e.stopPropagation(),
        onchange: (e: Event) => {
          const input = e.target as HTMLInputElement, t = dropChance(input.value);
          if ("refused" in t) { warn(`Not changed: ${t.refused}`); input.value = String(r.chance); return; }
          if (t.value === r.chance) { input.value = String(r.chance); return; }
          edit(src, loaded, r, (set) => setItemChance(set, r.index, t.value));
        } }));
    };
    const body = rows.map((r) => {
      const g = groupOf.get(r.groupKey);
      return h("tr.bal-row.dov-row", { "data-key": r.key, "data-ref": r.ref, title: r.source === "table" ? `Shows what uses ${r.who}` : `Show ${r.who} in the terrain editor`,
        onclick: (e: MouseEvent) => { if ((e.target as HTMLElement).closest("input, select, button")) return; showRefs(r.source === "table" ? g?.refs ?? [] : r.item === "Nothing drops" ? g?.refs ?? [r.ref] : [r.ref]); } },
      h("td", { "data-col": "group" }, r.group), h("td", { "data-col": "who" }, r.who), h("td.num", { "data-col": "level" }, cellText(r, "level")),
      h("td", { "data-col": "owner" }, r.owner ?? ""), h("td.num", { "data-col": "position" }, cellText(r, "position")),
      h("td.num", { "data-col": "set" }, cellText(r, "set")), itemCell(r), ...randomSelects(r), chanceCell(r),
      h("td", { "data-col": "marks" }, ...badges(r.marks)));
    });

    const summaryLine = (g: GroupSummary) => h("div.dov-group", { "data-group": g.key, title: g.kind === "table" ? "" : "Show it in the terrain editor", style: "cursor:pointer;padding:1px 0",
      onclick: () => showRefs(g.refs) },
    h("b", {}, g.title), g.level !== undefined ? ` · level ${g.level}` : "", g.creeps !== undefined ? ` · ${g.creeps} creep${g.creeps === 1 ? "" : "s"}` : "",
    g.kind === "table" ? ` · one roll: ${summaryText(g)}` : ` · ${summaryText(g)}`, " ", ...badges(g.marks));
    const mapLine = `The map: ${ov.total.camps} creep camp${ov.total.camps === 1 ? "" : "s"} · ${ov.total.droppers} dropper${ov.total.droppers === 1 ? "" : "s"} · ` +
      summaryText({ droppers: ov.total.droppers, expectedItems: ov.total.expectedItems, expectedGold: ov.total.expectedGold, unpriced: ov.total.unpriced });

    const rulesNote = ov.marked
      ? h("div.dov-rules", { "data-prop": "rules" }, h("b", {}, "Melee rules applied: "), ...ov.rules.flatMap((r) => [h("span", { title: r.text, "data-rule": r.rule }, r.rule), ", "]).slice(0, -1),
        ` · ${ov.total.marked} group${ov.total.marked === 1 ? "" : "s"} marked. Hover a mark for its reason.`)
      : h("div.muted.dov-rules", { "data-prop": "rules" }, ov.notes.find((n) => /melee/i.test(n)) ?? "");
    root.replaceChildren(
      h("div.bal-toolbar", {}, h("h1", {}, "Drop Tables"),
        h("label.bal-switch", { title: "Only the rows with a mark" }, h("input", { type: "checkbox", "data-prop": "only-marked", checked: onlyMarked, onchange: (e: Event) => { onlyMarked = (e.target as HTMLInputElement).checked; draw(src, loaded); } }), " Only marked"),
        h("button", { "data-prop": "clear-filters", onclick: () => { for (const k of Object.keys(filters)) delete filters[k as ColumnKey]; sortKey = null; onlyMarked = false; draw(src, loaded); } }, "Clear filters")),
      h("div.muted.bal-note", { "data-prop": "map-summary" }, mapLine),
      rulesNote,
      ...ov.notes.filter((n) => !/melee/i.test(n)).map((n) => h("div.muted.bal-note", {}, n)),
      h("div.dov-summary", { "data-scroll": "summary", style: "max-height:12em;overflow:auto;margin:.5em 0" }, ...ov.groups.map(summaryLine)),
      h("div.muted.bal-note", { "data-prop": "row-count" }, `${rows.length} of ${ov.rows.length} row${ov.rows.length === 1 ? "" : "s"}. Click a row to show it in the terrain editor; chance, item, class and level of a placed object's own sets are edited here (one undo step each; a table's in Map Properties).`),
      h("div", { "data-scroll": "table", style: "overflow:auto" }, ov.rows.length
        ? h("table.bal-table", {}, h("thead", {}, h("tr", {}, ...COLUMNS.map(header)), h("tr", {}, ...COLUMNS.map(filterCell))), h("tbody", {}, ...body))
        : h("div.muted.dov-none", {}, "Nothing on the map drops items.")));
    for (const [k, top] of scrolls) { const x = root.querySelector<HTMLElement>(`[data-scroll="${k}"]`); if (x) x.scrollTop = top; }
    if (focused) {
      const again = root.querySelector<HTMLElement>(`[data-prop="${CSS.escape(focused)}"]`);
      if (again) again.focus({ preventScroll: true });
      if (again instanceof HTMLInputElement && again.type === "search") again.setSelectionRange(again.value.length, again.value.length);
    }
  }

  void render();
  return {
    focus: () => root.focus({ preventScroll: true }),
    save: async () => { await source()?.save(); },
    undo: () => source()?.undo(),
    redo: () => source()?.redo(),
    dispose: () => { disposed = true; clearTimeout(timer); for (const s of subs) s.dispose(); },
  };
}
