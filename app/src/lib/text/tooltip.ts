// A tooltip text as the game draws it: lines of coloured runs, with the field references the game's tooltips hold
// (`<A000,DataA1>`, `<A000,DataA1,%>`, `<hfoo,Cool1>`) replaced by the value they stand for. Pure: the values come from
// a resolver the caller gives, and the result is plain data (the caller builds DOM from text nodes).
//
// Rules chosen where the game isn't observed here:
//   - `<id,Name>`: id is four letters or digits; Name ends in an optional level number (DataA1: column DataA, level 1).
//   - `,%`: the value times 100 (0.25 shows as 25). The game's texts write the sign themselves ("<A000,DataA1,%>%").
//   - a number is shown without float noise (at most four decimals, no trailing zeros); a text as it is.
//   - a reference the resolver can't answer stays as written and is marked `unresolved`.

import { parseColorTags } from "./colortags";

export interface TooltipRef {
  /** The reference as written, `<A000,DataA1,%>`. */
  raw: string;
  id: string;
  /** The name as written (DataA1) and without its level number (DataA). */
  name: string;
  field: string;
  /** The level number at the end of the name, else null. */
  level: number | null;
  percent: boolean;
}

export interface TooltipRun {
  text: string;
  /** RRGGBB, absent for the default colour. */
  color?: string;
  /** A reference nobody could resolve: `text` is what was written. */
  unresolved?: boolean;
}
export type TooltipLine = TooltipRun[];

/** What a reference stands for; null or undefined when it can't be told. */
export type TooltipResolver = (ref: TooltipRef) => string | number | null | undefined;

const REF = /<([A-Za-z0-9]{4}),([A-Za-z][A-Za-z0-9_]*)(?:,(%))?>/g;

/** A number the way a tooltip shows it. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const s = String(Number(n.toFixed(4)));
  return s === "-0" ? "0" : s;
}

function shown(ref: TooltipRef, v: string | number): string {
  const n = typeof v === "number" ? v : v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
  if (n === null) return String(v);
  return formatNumber(ref.percent ? n * 100 : n);
}

/** Splits a text into lines of runs: colours as `|cAARRGGBB…|r` (never closed: to the end of the text), `|n` and real
 *  line breaks as a new line, references through `resolve`. A colour carries over a line break, as in the game. */
export function parseTooltip(text: string, resolve: TooltipResolver): TooltipLine[] {
  const lines: TooltipLine[] = [[]];
  for (const r of parseColorTags(text)) {
    if (r.newline) { lines.push([]); continue; }
    const line = lines[lines.length - 1];
    const color = r.color?.toUpperCase();
    const add = (t: string, unresolved?: boolean) => {
      if (!t) return;
      const run: TooltipRun = { text: t };
      if (color) run.color = color;
      if (unresolved) run.unresolved = true;
      line.push(run);
    };
    let pos = 0;
    for (const m of r.text.matchAll(REF)) {
      add(r.text.slice(pos, m.index));
      pos = m.index + m[0].length;
      const tail = /^(.*?)(\d+)$/.exec(m[2]);
      const ref: TooltipRef = { raw: m[0], id: m[1], name: m[2], field: tail ? tail[1] : m[2], level: tail ? Number(tail[2]) : null, percent: m[3] === "%" };
      const v = resolve(ref);
      if (v === null || v === undefined) add(m[0], true);
      else add(shown(ref, v));
    }
    add(r.text.slice(pos));
  }
  return lines;
}

/** Draws lines into `into` as text nodes and spans (nothing of the text becomes markup). `defaultColor`: RRGGBB of
 *  runs without a colour. */
export function renderTooltip(lines: readonly TooltipLine[], into: HTMLElement, defaultColor?: string): void {
  const doc = into.ownerDocument;
  into.replaceChildren();
  lines.forEach((line, i) => {
    if (i > 0) into.append(doc.createElement("br"));
    for (const run of line) {
      const span = doc.createElement("span");
      span.textContent = run.text;
      const c = run.color ?? defaultColor;
      if (c) span.style.color = `#${c.replace(/^#/, "")}`;
      if (run.unresolved) { span.className = "tooltip-unresolved"; span.title = "This reference can't be resolved"; }
      into.append(span);
    }
  });
}
