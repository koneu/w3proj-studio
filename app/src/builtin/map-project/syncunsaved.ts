// Before a sync from a map replaces the project's files under editors with unsaved changes, the user is asked. Saving
// first is no way out, so it isn't offered: the sync would write over what was saved.

import type { ReplaceWork } from "../../extensions/api";
import { baseName, fileKey, isAbsolutePath } from "../../lib/paths";

/** Whether a sync into the project at `root` can replace the file of a tab: the map's files, a campaign's chapters and
 *  the manifest. A virtual tab (the terrain layout) shows those; a note beside them or a file elsewhere stays. */
export function syncReplaces(path: string, root: string): boolean {
  if (path.startsWith("w3:")) return true;
  let key = fileKey(path, root);
  if (isAbsolutePath(path, root)) {
    const at = `${fileKey(root, root).replace(/\/+$/, "")}/`;
    if (!key.startsWith(at)) return false;
    key = key.slice(at.length);
  }
  return /^((map|maps|unnamed)(\/|$)|w3proj\.toml$)/i.test(key);
}

/** The question; its first action syncs and loses the changes. `later`: how to sync after a no. `fromWorldEditor`: the map
 *  is the project's edit build, which the next Open in World Editor packs anew. */
export function unsavedQuestion(work: ReplaceWork, map: string, fromWorldEditor: boolean): { message: string; actions: string[]; later: string } {
  const n = work.unsaved.length;
  const later = `To sync later, use Sync Project from .w3x… with ${map}${fromWorldEditor ? ", before you open the project in the World Editor again" : ""}.`;
  const said = [
    n ? `Unsaved changes in ${n === 1 ? work.unsaved[0] : `${n} files (${work.unsaved.join(", ")})`}.` : "",
    work.saved.length ? `Saved meanwhile: ${work.saved.join(", ")}.` : "",
    `Syncing from ${baseName(map)} replaces the project's map files, and these changes are lost. Cancel leaves everything as it is.`,
    later,
  ];
  return { message: said.filter(Boolean).join(" "), actions: ["Sync and Discard Changes", "Cancel"], later };
}
