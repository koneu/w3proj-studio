// What the Campaign Editor's form keeps between keystrokes and redraws, without the page: which typed text is one undo
// step, and which workspace changes are the campaign's maps (the only files its fields draw).

import { toArchiveName } from "../../lib/formats/archivepath";

/** The campaign's maps among the project's files: chapter projects under maps/ and packed maps in map/. */
export function campaignMapsOf(paths: Iterable<string>): { name: string; project: boolean }[] {
  const out = new Map<string, { name: string; project: boolean }>();
  for (const f of paths) {
    const p = f.replace(/\\/g, "/");
    const nested = /^maps\/([^/]+)\/w3proj\.toml$/i.exec(p);
    if (nested) out.set(nested[1].toLowerCase(), { name: toArchiveName(nested[1]), project: true });
    const packed = /^map\/([^/]+\.w3[mx])$/i.exec(p);
    if (packed && !out.has(packed[1].toLowerCase())) out.set(packed[1].toLowerCase(), { name: toArchiveName(packed[1]), project: false });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Tells whether a change of the workspace touched the campaign's maps: the form is drawn anew only then, so a change
 *  of any other file doesn't take the text typed into a field, nor the focus. */
export class MapsWatch {
  private last: string;
  constructor(paths: Iterable<string>) { this.last = MapsWatch.key(paths); }
  private static key(paths: Iterable<string>) { return JSON.stringify(campaignMapsOf(paths)); }
  /** Whether the maps differ from the last call (or the start). */
  changed(paths: Iterable<string>): boolean {
    const now = MapsWatch.key(paths);
    if (now === this.last) return false;
    this.last = now;
    return true;
  }
}

/** The visits to text fields: typing into one is one undo step (its first keystroke records it, later ones extend it)
 *  until the field loses focus or `endAll` (a save took the state: what is typed after it is a step of its own, so it
 *  stays unsaved and can be undone alone). */
export class TextVisits {
  private epoch = 0;
  endAll() { this.epoch++; }
  visit() {
    let seen = -1;
    return {
      /** True for the keystroke that starts a step. */
      first: (): boolean => { const first = seen !== this.epoch; seen = this.epoch; return first; },
      /** The field lost focus. */
      end: () => { seen = -1; },
    };
  }
}
