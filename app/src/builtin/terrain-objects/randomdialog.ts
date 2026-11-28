// The Object Placer's "Random…" dialog: a Random Unit, Random Building or Random Item to place, chosen when the
// game starts, either at random by level (an item also by class) or from a random group of Map Properties (the
// World Editor's Random / Group choices, WESTRING_RNDDLG_RANDOM and _RANDGROUP).

import { h } from "../../workbench/dom";
import { keyOf } from "../../lib/keys";
import { ITEM_CLASSES, positionsFor, type RandomGroup, type RandomSpec, type RandomUnit, type RandomWhat } from "../../lib/terrain/randomplace";

/** What the dialog takes from outside to fill an own table: a type browser (id and a name to show), or none (no table). */
export type TablePicker = (title: string, kinds: string[]) => Promise<{ id: string; label?: string } | undefined>;
/** The most lines a table takes (as Unit Properties': unitprops.ts MAX_RANDOM_UNITS). */
const MAX_LINES = 100;

const WHATS: [RandomWhat, string][] = [["unit", "Random Unit"], ["building", "Random Building"], ["item", "Random Item"]];
const MAX_LEVEL = 20;

/** Asks what to place; null when cancelled. `last` is what was chosen before. */
export function askRandom(host: HTMLElement, groups: readonly RandomGroup[], last: RandomSpec | null, pick?: TablePicker): Promise<RandomSpec | null> {
  return new Promise((resolve) => {
    const what = h("select.random-what", {}, ...WHATS.map(([v, label]) => h("option", { value: v, selected: v === (last?.what ?? "unit") }, label)));
    const byLevel = h("input.random-by-level", { type: "radio", name: "random-by", checked: last?.by !== "group" });
    const byGroup = h("input.random-by-group", { type: "radio", name: "random-by", checked: last?.by === "group" });
    const level = h("select.random-level", {}, h("option", { value: "-1" }, "Any"),
      ...Array.from({ length: MAX_LEVEL + 1 }, (_, i) => h("option", { value: String(i) }, String(i))));
    level.value = String(last?.by === "level" ? last.level : -1);
    const itemClass = h("select.random-class", {}, ...ITEM_CLASSES.map((c, i) => h("option", { value: String(i) }, c)));
    itemClass.value = String(last?.by === "level" ? last.itemClass ?? 0 : 0);
    const byTable = h("input.random-by-table", { type: "radio", name: "random-by", checked: last?.by === "table", disabled: !pick });
    // The own table ("Use Custom Table"): a type and its chance in percent per line.
    let lines: RandomUnit[] = last?.by === "table" ? last.units.map((u) => ({ ...u })) : [];
    const names = new Map<string, string>();
    const tableBox = h("div.random-table");
    const tableTotal = () => lines.reduce((a, u) => a + u.chance, 0);
    const drawTable = () => {
      const w = what.value as RandomWhat;
      tableBox.replaceChildren(...lines.map((u) => h("div.newmap-row", {},
        h("span.newmap-label.random-line-name", { title: u.id }, names.get(u.id) ?? u.id),
        h("input.random-chance", { type: "number", min: "0", max: "100", step: "1", value: String(u.chance), title: "Chance in percent",
          onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v) && v >= 0) u.chance = v; drawTable(); } }), "%",
        h("button.icon-button.random-remove", { title: "Take it out of the table", onclick: () => { lines = lines.filter((x) => x !== u); drawTable(); } }, "×"))),
      h("div.newmap-row", {}, h("span.newmap-label", {}, lines.length ? `Total ${tableTotal()}%` : "Empty"),
        h("button.random-add", { title: "Add a type to the table (the World Editor's New Unit)", onclick: async () => {
          if (!pick || lines.length >= MAX_LINES) return;
          const r = await pick(`Add to the random ${w}'s table`, w === "item" ? ["w3t"] : ["w3u"]);
          if (!r || !overlay.isConnected) return;
          names.set(r.id, r.label ?? r.id);
          lines.push({ id: r.id, chance: Math.max(0, 100 - tableTotal()) });
          drawTable();
        } }, "Add…")));
    };
    const group = h("select.random-group");
    const position = h("select.random-position");
    const error = h("div.newmap-error");
    const levelRow = h("label.newmap-row", {}, h("span.newmap-label", {}, "Level"), level);
    const classRow = h("label.newmap-row", {}, h("span.newmap-label", {}, "Class"), itemClass);
    const buildingNote = h("div.muted", {}, "Any neutral passive building (a tavern, a goblin merchant, …).");
    const groupRows = [h("label.newmap-row", {}, h("span.newmap-label", {}, "Group"), group), h("label.newmap-row", {}, h("span.newmap-label", {}, "Position"), position)];

    /** The groups with a position for this kind of object. */
    const usable = () => groups.filter((g) => positionsFor(g, what.value as RandomWhat).length);
    const fillPositions = () => {
      const g = groups.find((x) => String(x.number) === group.value);
      const keep = position.value;
      position.replaceChildren(...(g ? positionsFor(g, what.value as RandomWhat) : []).map((p) => h("option", { value: String(p) }, `Position ${p + 1}`)));
      if ([...position.options].some((o) => o.value === keep)) position.value = keep;
      else if (last?.by === "group" && String(last.group) === group.value) position.value = String(last.position);
    };
    const fillGroups = () => {
      const keep = group.value || (last?.by === "group" ? String(last.group) : "");
      const list = usable();
      group.replaceChildren(...list.map((g) => h("option", { value: String(g.number) }, `${g.number}: ${g.name}`)));
      if (list.some((g) => String(g.number) === keep)) group.value = keep;
      fillPositions();
    };
    let lineWhat = last?.what ?? "unit";
    const sync = () => {
      const w = what.value as RandomWhat, inGroup = byGroup.checked;
      fillGroups();
      const inTable = byTable.checked;
      if (w !== lineWhat) { lines = []; lineWhat = w; }
      drawTable();
      tableBox.hidden = !inTable;
      levelRow.hidden = inGroup || inTable || w === "building";
      classRow.hidden = inGroup || inTable || w !== "item";
      buildingNote.hidden = inGroup || inTable || w !== "building";
      for (const r of groupRows) r.hidden = !inGroup;
      byGroup.disabled = !usable().length;
      byGroup.parentElement!.title = byGroup.disabled ? `No random group of Map Properties has a position for ${w === "item" ? "items" : `${w}s`}.` : "";
      if (byGroup.disabled && inGroup) { byLevel.checked = true; sync(); }
    };
    what.addEventListener("change", sync);
    byLevel.addEventListener("change", sync);
    byGroup.addEventListener("change", sync);
    byTable.addEventListener("change", sync);
    group.addEventListener("change", fillPositions);

    const close = (v: RandomSpec | null) => { overlay.remove(); resolve(v); };
    const ok = () => {
      const w = what.value as RandomWhat;
      if (byTable.checked) {
        if (!lines.length) { error.textContent = "Add at least one type to the table."; return; }
        close({ what: w, by: "table", units: lines.map((u) => ({ id: u.id, chance: u.chance })) });
        return;
      }
      if (byGroup.checked) {
        if (!group.value || !position.value) { error.textContent = "Choose a group and a position."; return; }
        close({ what: w, by: "group", group: Number(group.value), position: Number(position.value) });
        return;
      }
      close({ what: w, by: "level", level: w === "building" ? -1 : Number(level.value), ...(w === "item" ? { itemClass: Number(itemClass.value) } : {}) });
    };
    const overlay = h("div.picker-overlay.newmap-overlay.random-overlay", {
      tabindex: -1,
      onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(null); },
      onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(null); if (keyOf(e) === "Enter") ok(); },
    }, h("div.picker.newmap-dialog.random-dialog", {},
      h("div.picker-header", {}, h("strong", {}, "Place a random object"), h("button.icon-button", { title: "Close (Esc)", onclick: () => close(null) }, "×")),
      h("p.muted", {}, "Chosen when the game starts. Placed as the question mark; Cycle Random Groups shows what a group's lines put there."),
      h("label.newmap-row", {}, h("span.newmap-label", {}, "Place"), what),
      h("div.newmap-row", {}, h("span.newmap-label", {}, "Choose"),
        h("label", {}, byLevel, " Random"), h("label", {}, byGroup, " From a random group"), h("label", { title: pick ? "A list of types with their chances (Use Custom Table)" : "No object browser here" }, byTable, " Own table")),
      levelRow, classRow, buildingNote, ...groupRows, tableBox,
      error,
      h("div.newmap-buttons", {}, h("button", { onclick: () => close(null) }, "Cancel"), h("button.primary", { onclick: ok }, "Place"))));
    sync();
    host.append(overlay);
    overlay.focus();
  });
}
