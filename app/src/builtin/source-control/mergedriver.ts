// The merge driver for unpacked maps (crates/backend/src/mergedriver.rs, crates/w3proj/src/merge): Project: Set Up Git
// Merge, and the conflicts the driver left in build/merge-conflicts.json as a group of the Problems view ("Merge
// Conflicts"), each settled with Take Current (ours) or Take Incoming (theirs); an entry both sides added under one
// number, which the driver renumbered, gets Update References. When nothing is open any more the user is told to
// `git add` the settled files, and Stage Files does it.

import type { W3Api } from "../../extensions/api";
import type { Problem, ProblemCheck } from "../../extensions/services";
import { errorText } from "../../lib/oserror";

/** What `backend::mergedriver::setup` did. */
export interface MergeSetup { action: "installed" | "updated" | "removed" | "none" | "noGit"; git: boolean; attributes: string; driver: string; message: string }

/** One open entry of the side file (`w3proj::merge::side::Entry`). */
export interface MergeEntry {
  /** From the project's root. */
  file: string;
  /** The campaign's chapter the file is in (its folder under maps/); absent for the project's own files. */
  chapter?: string;
  kind: "conflict" | "renumbered";
  id: string;
  label: string;
  reason: string;
  ours: string;
  theirs: string;
}

/** What settling did (`side::Settled`). */
export interface Settled { remaining: number; done: string[]; sideFile: boolean }

/** What following references did (`mergedriver::Followed`). */
interface Followed { rewritten: [string, number][]; ambiguous: string[]; settled: Settled }

export const SET_UP = "Set Up Git Merge";

/** Project: Set Up Git Merge (or its removal): the `.gitattributes` block and the repository's driver config. */
export async function setUpGitMerge(w3: W3Api, arg?: { remove?: boolean; quiet?: boolean }): Promise<MergeSetup> {
  const what = arg?.remove ? "Remove Git Merge" : SET_UP;
  const root = w3.workspace.project()?.root;
  if (!root) throw new Error(`${what}: no project is open.`);
  const r = await w3.backend.invoke<MergeSetup>("merge_setup", { root, remove: arg?.remove === true })
    .catch((e) => { throw new Error(`${what}: ${errorText(e)}`); });
  if (arg?.quiet !== true) {
    if (!r.git) void w3.window.showWarning(`${what}: git wasn't found, so there is no repository to set up.`);
    else void w3.window.showInfo(`${what}: ${r.message}.`);
  }
  return r;
}

/** The Problems view's group of the merge's open entries. */
export function mergeConflictsCheck(w3: W3Api): ProblemCheck {
  return {
    id: "mergeConflicts",
    title: "Merge Conflicts",
    async run() {
      const root = w3.workspace.project()?.root;
      if (!root) return [];
      const entries = await w3.backend.invoke<MergeEntry[]>("merge_conflicts", { root });
      // An answer that came after a switch of the project isn't this one's.
      if (w3.workspace.project()?.root !== root) return [];
      return entries.map((e) => entryProblem(w3, root, e));
    },
  };
}

function entryProblem(w3: W3Api, root: string, e: MergeEntry): Problem {
  const fixes = e.kind === "conflict"
    ? [
      { label: "Take Current", title: "Keep this branch's version of the entry (the file has it now); the conflict goes from the list", run: () => settle(w3, root, e, "ours") },
      { label: "Take Incoming", title: "Take the merged branch's version of the entry into the file; the conflict goes from the list", run: () => settle(w3, root, e, "theirs") },
    ]
    : [{ label: "Update References", title: "Point what the merged branch changed (triggers, scripts, object data) at the new number; left alone where this branch refers to the old one in the same file", run: () => followReferences(w3, root) }];
  const where = e.chapter ? `chapter ${e.chapter}, ` : "";
  return {
    severity: "error",
    message: e.kind === "conflict" ? `${where}${e.label}: ${e.reason} (current: ${e.ours}; incoming: ${e.theirs})` : `${where}${e.label}: ${e.reason}`,
    location: e.file,
    about: `${e.file}#${e.id}`,
    reveal: { command: "w3.text.revealLine", args: [e.file, 1] },
    fixes,
  };
}

/** Refuses a settling that would write under an editor's unsaved changes, or into another project than it was asked
 *  for. */
function guard(w3: W3Api, root: string, what: string, files: string[]) {
  if (w3.workspace.project()?.root !== root) throw new Error(`${what}: the project changed meanwhile; nothing was changed.`);
  const unsaved = w3.editors.unsavedPaths().filter((p) => files.includes(p));
  if (unsaved.length) throw new Error(`${what}: save or discard the changes in ${unsaved.join(", ")} first.`);
}

async function settle(w3: W3Api, root: string, e: MergeEntry, choice: "ours" | "theirs") {
  const what = choice === "ours" ? "Take Current" : "Take Incoming";
  guard(w3, root, what, [e.file]);
  const r = await w3.backend.invoke<Settled>("merge_settle", { root, file: e.file, ids: [e.id], choice })
    .catch((err) => { throw new Error(`${what}: ${errorText(err)}`); });
  await finished(w3, root, r);
}

async function followReferences(w3: W3Api, root: string) {
  const what = "Update References";
  guard(w3, root, what, w3.editors.unsavedPaths());
  const r = await w3.backend.invoke<Followed>("merge_references", { root }).catch((err) => { throw new Error(`${what}: ${errorText(err)}`); });
  if (w3.workspace.project()?.root !== root) return;
  const n = r.rewritten.reduce((s, [, c]) => s + c, 0);
  if (r.ambiguous.length) void w3.window.showWarning(`${what}: ${n} reference(s) follow; left as they are: ${r.ambiguous.join("; ")}.`);
  await finished(w3, root, r.settled);
}

/** By project root: the files settled in this merge and not staged yet (each settling reports only its own). */
const settledFiles = new Map<string, Set<string>>();

/** After a settling: the project's files read again; when nothing is open any more, the settled files to `git add`
 *  (Stage Files does it). */
async function finished(w3: W3Api, root: string, r: Settled) {
  // Kept before anything else: a settling answers with its own file only, and the last one has to stage them all.
  const settled = settledFiles.get(root) ?? new Set<string>();
  for (const f of r.done) settled.add(f);
  settledFiles.set(root, settled);
  if (w3.workspace.project()?.root !== root) return;
  await w3.workspace.refresh();
  if (!r.done.length) return;
  if (r.remaining > 0) {
    void w3.window.showInfo(`Merge conflicts: ${r.done.join(", ")} settled; ${r.remaining} still open.`);
    return;
  }
  // The fix is done when the file is written; the question stays up on its own (the Problems view runs the checks again).
  const files = [...settled].sort();
  void w3.window.showInfo(`Merge conflicts settled: git add ${files.join(", ")} to finish the merge.`, "Stage Files").then(async (pick) => {
    // Answered either way, the list starts over: a later merge doesn't add this one's files again.
    for (const f of files) settled.delete(f);
    if (pick !== "Stage Files" || w3.workspace.project()?.root !== root) return;
    try {
      await w3.backend.invoke("merge_stage", { root, files });
      void w3.window.showInfo(`Staged ${files.join(", ")}: commit to finish the merge.`);
      await w3.commands.execute("w3.scm.refresh").catch(() => {});
    } catch (err) {
      void w3.window.showError(`Stage Files: ${errorText(err)}`);
    }
  });
}
