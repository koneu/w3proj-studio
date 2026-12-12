// The Object Editor's command card: a collapsible section of the unit detail that shows the selected unit's card as the
// game lays it out (lib/objects/commandcard.ts), the tooltip of the button under the mouse or the chosen one, and what
// is wrong with the card. Made again on every redraw of the detail, so an edit shows in it at once.

import { h } from "../../workbench/dom";
import { contextColor } from "../../lib/text/colorcontext";
import { parseTooltip, renderTooltip } from "../../lib/text/tooltip";
import { costLines, GRID_H, GRID_W, layoutCommandCards, maxLevels, type Button, type Card, type CardId } from "../../lib/objects/commandcard";
import type { EditorState } from "./editorstate";
import { cardInput } from "./cardsource";
import type { Obj } from "./objectlist";
import { objectKey } from "./objectlist";
import type { tooltipRefs } from "./tooltiprefs";

/** What the user chose to look at; it belongs to one object, another starts afresh (`syncCardUi`). The section starts
 *  closed (its header carries the problem count): open, it pushed the fields a grid's height down. */
export interface CardUi { key: string | null; card: CardId; selected: string | null; hover: string | null; level: number; open: boolean }
export const freshCardUi = (): CardUi => ({ key: null, card: "main", selected: null, hover: null, level: 1, open: false });
export function syncCardUi(ui: CardUi, key: string): void {
  if (ui.key !== key) Object.assign(ui, freshCardUi(), { key, open: ui.open });
}

/** A button's identity in a card: what it is and what it stands for. */
export const buttonKey = (b: Button): string => `${b.role}:${b.standard ?? b.ref?.id ?? ""}`;

const FINDING_LABEL = { clash: "Same position", hotkey: "Same hotkey", outside: "Outside the grid", noicon: "No icon" } as const;

type Refs = ReturnType<typeof tooltipRefs>;

/** The card section for the selected unit; null for another kind or while the game data of units isn't read. */
export function commandCardSection(st: EditorState, refs: Refs, ui: CardUi, o: Obj, icon: (path: string) => Promise<string | null>): HTMLElement | null {
  if (st.kind !== "w3u" || !st.kd) return null;
  syncCardUi(ui, objectKey(o));
  const body = h("div.obj-card-body", {});
  const summary = h("summary", {}, "Command card");
  const section = h("details.obj-card", { open: ui.open, ontoggle: () => { ui.open = section.open; } }, summary, body) as HTMLDetailsElement;

  const paint = () => {
    const input = cardInput(st, refs, o);
    if (!input) return;
    const cards = layoutCommandCards(input, ui.level);
    if (!cards.some((c) => c.id === ui.card)) ui.card = "main";
    const card = cards.find((c) => c.id === ui.card)!;
    const problems = cards.reduce((n, c) => n + c.findings.length, 0);
    summary.replaceChildren("Command card", problems ? h("span.obj-card-count", { title: "Findings in the cards" }, ` ${problems} ${problems === 1 ? "problem" : "problems"}`) : "");

    const tipBox = h("div.obj-card-tip", {});
    // The button under the mouse (or with the focus), else the chosen one; remembered, as the card is drawn again
    // whenever data arrives or is edited.
    const current = () => {
      const by = (k: string | null) => (k === null ? undefined : card.buttons.find((b) => buttonKey(b) === k && b.shown));
      return by(ui.hover) ?? by(ui.selected);
    };
    const showTip = () => tooltip(tipBox, current(), refs, ui.level);
    showTip();

    const cells: HTMLElement[] = [];
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const b = card.buttons.find((c) => c.shown && c.x === x && c.y === y);
        cells.push(b ? buttonEl(b, buttonKey(b) === ui.selected, icon, () => { ui.hover = buttonKey(b); showTip(); }, () => { ui.hover = null; showTip(); }, () => {
          ui.selected = buttonKey(b);
          paint();
          if (b.ref) void st.w3.commands.execute("w3.objectEditor.open", b.ref.kind, b.ref.id).catch(st.failed);
        }) : h("div.obj-card-cell.empty", { "data-pos": `${x},${y}` }));
      }
    }
    const tabs = cards.length > 1 ? h("div.obj-card-tabs", {}, ...cards.map((c) => h("button", {
      class: c.id === ui.card ? "active" : "", "data-card": c.id,
      title: c.findings.length ? `${c.findings.length} to look at` : "",
      onclick: () => { ui.card = c.id; ui.selected = null; ui.hover = null; paint(); },
    }, c.title, c.findings.length ? ` (${c.findings.length})` : ""))) : null;
    const levels = maxLevels(cards);
    const level = levels > 1 ? h("label", { title: "The level the abilities' tooltips and costs are shown at" }, "Ability level ",
      h("select", { "data-card-level": "", onchange: (e: Event) => { ui.level = Number((e.target as HTMLSelectElement).value); paint(); } },
        ...Array.from({ length: levels }, (_, i) => h("option", { value: String(i + 1), selected: ui.level === i + 1 }, String(i + 1))))) : null;

    body.replaceChildren(
      h("div.obj-card-toolbar", {}, tabs, level),
      h("div.obj-card-row", {}, h("div.obj-card-grid", { "data-card": card.id }, ...cells), tipBox),
      findingsList(card, cards));
  };
  paint();
  // The data of other kinds (abilities, upgrades, …) arrives later: draw again then. The watcher holds it weakly, so
  // the section keeps it.
  const repaint = () => { if (section.isConnected) paint(); };
  (section as unknown as { __repaint: () => void }).__repaint = repaint;
  refs.watch(repaint);
  return section;
}

function buttonEl(b: Button, selected: boolean, icon: (path: string) => Promise<string | null>, hover: () => void, leave: () => void, click: () => void): HTMLElement {
  const img = h("img", { alt: "", draggable: false });
  const path = b.icon.trim();
  if (path) void icon(/\.\w+$/.test(path) ? path : `${path}.blp`).then((src) => { if (src) img.src = src; else img.classList.add("none"); });
  else img.classList.add("none");
  const marks = b.problems.map((p) => `problem-${p}`);
  return h("button.obj-card-cell.obj-card-btn", {
    class: [selected ? "selected" : "", ...marks].filter(Boolean).join(" "),
    "data-pos": `${b.x},${b.y}`, "data-button": buttonKey(b), "data-ref": b.ref ? `${b.ref.kind}:${b.ref.id}` : "",
    title: b.problems.length ? b.problems.map((p) => FINDING_LABEL[p]).join(", ") : b.name,
    onmouseenter: hover, onmouseleave: leave, onfocus: hover, onblur: leave, onclick: click,
  }, img, b.problems.length ? h("span.obj-card-mark", {}, "!") : null, b.hotkey && b.role !== "standard" ? h("span.obj-card-key", {}, b.hotkey.toUpperCase()) : null);
}

/** The tooltip as the game draws it: the name line, the hotkey and costs, then the extended text; colour codes and
 *  breaks rendered, the text kept as text. */
function tooltip(into: HTMLElement, b: Button | undefined, refs: Refs, level: number): void {
  if (!b) { into.replaceChildren(h("div.muted", {}, "Hover or select a button.")); return; }
  const white = contextColor("tooltip");
  const name = h("div.obj-card-tip-name", {});
  renderTooltip(parseTooltip(b.tip || b.name, refs.resolve), name, white);
  const ext = h("div.obj-card-tip-text", {});
  renderTooltip(parseTooltip(b.ubertip, refs.resolve), ext, white);
  const meta = [b.hotkey ? `Hotkey: ${b.hotkey.toUpperCase()}` : "", ...costLines(b.costs), b.ref?.kind === "w3a" && b.levels > 1 ? `Level ${Math.min(level, b.levels)} of ${b.levels}` : ""].filter(Boolean);
  into.replaceChildren(...([name, meta.length ? h("div.obj-card-tip-meta", {}, meta.join("  ·  ")) : null, ext, b.ref ? h("div.muted", {}, `${b.ref.id} · click to open`) : null] as (HTMLElement | null)[]).filter((e): e is HTMLElement => !!e));
}

function findingsList(card: Card, cards: readonly Card[]): HTMLElement {
  const all = [card, ...cards.filter((c) => c !== card)].flatMap((c) => c.findings.map((f) => ({ f, here: c === card, title: c.title })));
  if (!all.length) return h("div.muted.obj-card-ok", {}, "No problems found.");
  return h("ul.obj-card-findings", {}, ...all.map(({ f, here, title }) => h(`li.${here ? "here" : "other"}`, { "data-finding": f.kind }, h("strong", {}, FINDING_LABEL[f.kind]), `: ${f.message}`, here ? null : h("span.muted", {}, ` (${title})`))));
}
