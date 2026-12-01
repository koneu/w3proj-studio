// The map corpus (smoketest_maps, or W3PROJ_CORPUS) is read-only: every app-smoke step works on a copy. app-smoke
// takes a listing of it before the run and one after, and fails the run when they differ.

import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Every entry under `root`, sorted: folders as `rel/`, files as `rel size mtimeMs`. null when the folder isn't there or
 *  can't be read. */
export function corpusListing(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const rel = relative(root, p).split("\\").join("/");
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else {
        const st = statSync(p);
        out.push(`${rel} ${st.size} ${st.mtimeMs}`);
      }
    }
  };
  try {
    walk(root);
  } catch {
    return null;
  }
  return out.sort();
}

/** The entries of two listings that differ (added, changed or gone); empty when they are the same. */
export function corpusChanges(before, after) {
  const a = new Set(after), b = new Set(before);
  return after.filter((l) => !b.has(l)).concat(before.filter((l) => !a.has(l)));
}

/** The problem line app-smoke reports for a run that changed the corpus, or null when it didn't (or there's no listing
 *  from before the run). An unreadable listing after the run counts as a change. */
export function corpusProblem(root, before) {
  if (!before) return null;
  const after = corpusListing(root);
  if (!after) return `the read-only map corpus ${root} can no longer be read after the run`;
  const changed = corpusChanges(before, after);
  return changed.length ? `the run changed the read-only map corpus (${changed.length} entries, e.g. ${changed.slice(0, 3).join("; ")})` : null;
}
