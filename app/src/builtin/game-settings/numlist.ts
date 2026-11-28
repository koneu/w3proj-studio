// Comma-separated number lists of Gameplay Constants (upkeep levels, XP tables, XP factors). The World Editor
// stores them as plain numbers joined by "," with no spaces (UpkeepUsage=150,250,10000; XPFactor=0.15,0).

export type ListType = "intList" | "unrealList";

/** The numbers of a stored list, as the text of each (empty text: no entries). */
export function parseNumList(text: string): string[] {
  return text.trim() === "" ? [] : text.split(",").map((s) => s.trim());
}

/** The stored text of a list. */
export function formatNumList(items: readonly string[]): string {
  return items.map((s) => s.trim()).join(",");
}

/** Why one entry isn't allowed (null when it is): a number, a whole one for an int list, within the field's
 *  range (min/max are the metadata's texts; ones that aren't numbers set no limit). */
export function checkNumber(text: string, type: ListType, min?: string, max?: string): string | null {
  const t = text.trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return "Not a number";
  const n = Number(t);
  if (!Number.isFinite(n)) return "Not a number";
  if (type === "intList" && !Number.isInteger(n)) return "Must be a whole number";
  const lo = min !== undefined && /^-?\d/.test(min) ? Number(min) : null;
  const hi = max !== undefined && /^-?\d/.test(max) ? Number(max) : null;
  if (lo !== null && n < lo) return `At least ${lo}`;
  if (hi !== null && n > hi) return `At most ${hi}`;
  return null;
}

/** The text to store for these entries, or why not (an empty list or a bad entry). */
export function listValue(items: readonly string[], type: ListType, min?: string, max?: string): { value: string } | { error: string } {
  if (!items.length) return { error: "A list needs at least one number" };
  for (const s of items) {
    const e = checkNumber(s, type, min, max);
    if (e) return { error: `${s.trim() || "(empty)"}: ${e}` };
  }
  return { value: formatNumList(items) };
}

/** `items` with the one at `i` moved by `d` places (unchanged when that leaves the list). */
export function moveItem<T>(items: readonly T[], i: number, d: number): T[] {
  const j = i + d;
  const out = [...items];
  if (i < 0 || i >= out.length || j < 0 || j >= out.length) return out;
  const [x] = out.splice(i, 1);
  out.splice(j, 0, x);
  return out;
}
