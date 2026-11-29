// What save_project tells its caller: what it wrote, and whether a save was needed at all.

export interface SaveReport {
  /** How many open documents were written. 0 with `needed` false: nothing was unsaved. */
  saved: number;
  /** Whether anything was unsaved when the call came. A tool's own edits are written at once and never are. */
  needed: boolean;
  /** The files that were unsaved before, in the project's paths. */
  wrote: string[];
  stillUnsaved: string[];
  note: string;
}

/** `before`/`after`: the unsaved paths before and after saving; `saved`: what the save said it wrote. */
export function saveReport(before: readonly string[], saved: number, after: readonly string[]): SaveReport {
  const needed = before.length > 0;
  const note = !needed
    ? "Nothing was unsaved: the tools' own edits are written to the project files at once."
    : after.length ? `${after.length} document${after.length === 1 ? "" : "s"} could not be saved.` : `Saved ${saved} document${saved === 1 ? "" : "s"}.`;
  return { saved, needed, wrote: before.filter((p) => !after.includes(p)), stillUnsaved: [...after], note };
}
