// A field's value is committed when it loses the focus, and the detail is drawn again at once: the control the user
// was going to (Tab, Shift+Tab or a click) is gone from the page by the time it would get the focus. This finds that
// control before the redraw, by its row (data-field, data-level) and its place among the row's controls, and gives
// the focus to the same one in the new rows.

const FOCUSABLE = "input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** What the user is moving the focus by: Tab (with Shift: backwards) or a mouse press on `target`. */
export type FocusMove = { shift: boolean; target?: undefined } | { target: Element; shift?: undefined };

/** The control in a field row the focus is going to: the row's data-field and data-level and its index among the row's controls. */
export interface FocusGoal { field: string; level: string; index: number }

function goalOf(target: Element | null | undefined): FocusGoal | null {
  const row = target?.closest<HTMLElement>("tr[data-field]");
  if (!target || !row) return null;
  const index = [...row.querySelectorAll(FOCUSABLE)].indexOf(target);
  return index < 0 ? null : { field: row.dataset.field!, level: row.dataset.level ?? "0", index };
}

/** Where the focus goes from `active` (still in the page) by `move`; null if that isn't a control of a field row. */
export function focusGoal(root: HTMLElement, active: Element | null, move: FocusMove): FocusGoal | null {
  if (move.target) return goalOf(move.target.closest(FOCUSABLE) ?? move.target);
  if (!active) return null;
  // Only controls that are shown: Tab doesn't stop at a hidden one.
  const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((c) => c === active || c.getClientRects().length > 0);
  const at = all.indexOf(active as HTMLElement);
  return at < 0 ? null : goalOf(all[at + (move.shift ? -1 : 1)]);
}

/** Gives the focus to the control `goal` names, if the rows have it. True when it took the focus. */
export function applyGoal(root: HTMLElement, goal: FocusGoal): boolean {
  for (const row of root.querySelectorAll<HTMLElement>("tr[data-field]")) {
    if (row.dataset.field !== goal.field || (row.dataset.level ?? "0") !== goal.level) continue;
    const control = row.querySelectorAll<HTMLElement>(FOCUSABLE)[goal.index];
    if (!control) return false;
    control.focus({ preventScroll: true });
    return document.activeElement === control;
  }
  return false;
}
