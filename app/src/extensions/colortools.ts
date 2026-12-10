// Colour tools for the fields that hold a text Warcraft III shows (map name, object names and tooltips, strings):
// a toolbar under the field (colour, the player colours, remove colour, line break) and a preview of the text as the
// game shows it. The field itself stays plain text; the tags stay visible in it.

import { insertBreak, type BreakForm, PLAYER_COLORS, plainText, removeColor, renderColorTags, wrapColor, type Edit } from "../lib/text/colortags";
import { parseTooltip, renderTooltip, type TooltipResolver } from "../lib/text/tooltip";
import { contextColor, type TextContext } from "../lib/text/colorcontext";
import { h } from "../workbench/dom";

export interface ColorToolsOptions {
  /** Colour of the text without a colour tag in the preview (RRGGBB). */
  defaultColor?: string;
  /** Where the game shows this text: its colour without a tag (lib/text/colorcontext.ts). `defaultColor` wins. */
  context?: TextContext;
  /** Also fire `change` after each edit made with the toolbar (for fields that commit on it). */
  commit?: boolean;
  /** The line break this field stores: `|n` (string table, object data; the default) or a real line break (texts the
   *  info file holds directly). A real break can't go in a one-line box, so the button is off there. */
  lineBreak?: BreakForm;
  /** The values of the field references the game's tooltips hold (`<A000,DataA1>`): the preview shows them in place.
   *  `watch` gets a function to call when what the resolver knows has changed (a table read in the background). */
  refs?: { resolve: TooltipResolver; watch?: (repaint: () => void) => void };
}

/** Replaces the text of `field` with `next` as one editing step the field's own undo knows (the changed middle part
 *  is typed over), and puts the selection. */
export function applyEdit(field: HTMLInputElement | HTMLTextAreaElement, next: Edit): void {
  const old = field.value;
  let a = 0;
  while (a < old.length && a < next.text.length && old[a] === next.text[a]) a++;
  let b = 0;
  while (b < old.length - a && b < next.text.length - a && old[old.length - 1 - b] === next.text[next.text.length - 1 - b]) b++;
  if (old !== next.text) {
    // Editors group the typing of one visit of a field into one undo step and end it on blur: a toolbar edit is a step
    // of its own, so the field is told the typing ended before and after it (the focus stays).
    field.dispatchEvent(new Event("blur"));
    field.focus({ preventScroll: true });
    field.setSelectionRange(a, old.length - b);
    const insert = next.text.slice(a, next.text.length - b);
    let done = false;
    try { done = insert ? document.execCommand("insertText", false, insert) : document.execCommand("delete"); } catch { /* falls back below */ }
    if (!done || field.value !== next.text) {
      field.value = next.text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  field.setSelectionRange(next.selStart, next.selEnd);
  if (old !== next.text) field.dispatchEvent(new Event("blur"));
}

/** `field` with the colour tools under it. */
export function withColorTools(field: HTMLInputElement | HTMLTextAreaElement, opts: ColorToolsOptions = {}): HTMLElement {
  let sel: [number, number] = [field.value.length, field.value.length];
  const remember = () => { sel = [field.selectionStart ?? sel[0], field.selectionEnd ?? sel[1]]; };
  for (const ev of ["select", "keyup", "mouseup", "blur", "input", "focus"]) field.addEventListener(ev, remember);

  const run = (make: (text: string, a: number, b: number) => Edit) => {
    const next = make(field.value, sel[0], sel[1]);
    applyEdit(field, next);
    remember();
    if (opts.commit) field.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const keepField = (e: Event) => e.preventDefault();

  const picker = h("input.color-tools-picker", { type: "color", value: "#ffffff", tabIndex: -1 });
  // The bar shows while the field has the focus (styles.css). A native colour dialog takes the window's focus, so the
  // field loses :focus-within, the bar (and the picker in it) would go to display: none, and the engine closes a picker
  // whose input is no longer laid out: the dialog opened and closed at once. So the bar stays while the picker is open:
  // until it gives a colour, the window has the focus back (the dialog closed, also when cancelled), or a press lands
  // outside the tools.
  let picking: AbortController | null = null;
  const endPicking = () => { picking?.abort(); picking = null; root.classList.remove("color-tools-picking"); };
  const openPicker = () => {
    endPicking();
    picking = new AbortController();
    const { signal } = picking;
    root.classList.add("color-tools-picking");
    const mine = picking;
    window.addEventListener("focus", () => setTimeout(() => { if (picking === mine) endPicking(); }, 0), { signal });
    document.addEventListener("pointerdown", (e) => { if (!(e.target instanceof Node && root.contains(e.target))) endPicking(); }, { signal, capture: true });
    picker.click();
  };
  picker.addEventListener("change", () => { endPicking(); run((t, a, b) => wrapColor(t, a, b, picker.value)); });
  const button = (label: string, title: string, click: () => void, cls = "") => {
    const b = h(`button.color-tools-button${cls}`, { type: "button", title, tabIndex: -1 }, label);
    b.addEventListener("mousedown", keepField);
    b.addEventListener("click", click);
    return b;
  };
  const form = opts.lineBreak ?? "|n";
  const lineBreakButton = () => {
    const b = button("Line break", form === "|n" ? "Insert |n (this text is stored with |n for a line break)" : "Insert a real line break (this text is stored with real line breaks)", () => run((t, a, c) => insertBreak(t, a, c, form)));
    if (form !== "|n" && field instanceof HTMLInputElement) { b.disabled = true; b.title = "This one-line field can't hold a line break"; }
    return b;
  };
  const swatches = PLAYER_COLORS.map((c, i) => {
    const s = button("", `${i < 24 ? `Player ${i + 1}: ` : ""}${c.name} (${c.rgb})`, () => run((t, a, b) => wrapColor(t, a, b, c.rgb)), ".color-tools-swatch");
    s.style.backgroundColor = `#${c.rgb}`;
    return s;
  });
  const bar = h("div.color-tools-bar", { role: "toolbar", "aria-label": "Text colour" },
    button("Color…", "Colour the selection (a pair of tags at the caret without a selection)", openPicker),
    picker,
    h("span.color-tools-swatches", {}, ...swatches),
    button("Remove color", "Take the colour off the selection (the colour around the caret without one)", () => run((t, a, b) => removeColor(t, a, b))),
    lineBreakButton());

  const preview = h("div.color-tools-preview", { title: "Preview as the game shows it" });
  const paint = () => {
    const refs = opts.refs && /<[A-Za-z0-9]{4},/.test(field.value);
    const tagged = refs || /\|[cCrRnN]/.test(field.value) || /[\r\n]/.test(field.value);
    preview.hidden = !tagged;
    const base = opts.defaultColor ?? (opts.context ? contextColor(opts.context) : "FFFFFF");
    if (refs) renderTooltip(parseTooltip(field.value, opts.refs!.resolve), preview, base);
    else if (tagged) renderColorTags(field.value, preview, base);
    preview.setAttribute("aria-label", plainText(field.value));
  };
  field.addEventListener("input", paint);
  opts.refs?.watch?.(paint);
  paint();
  const root = h("div.color-tools", {}, field, bar, preview);
  return root;
}
