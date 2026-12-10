// What the map diff reads of a git commit: the list of recent commits to pick from, and the map as the commit holds it
// (its terrain and placed units and doodads, read with the codecs the view loads them with). Read-only: the backend's
// git_flat_at assembles a split terrain in memory, nothing is written to the project or the repository.

import type { W3Api } from "../../extensions/api";
import { errorText } from "../../lib/oserror";
import { splitOwners } from "../../lib/terrain/owner";
import { parseW3e } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import type { DiffBase } from "./mapdifflayer";
import type { PlacedFacts } from "./mapdiff";

/** A commit as the pick and the legend name it. */
export interface Commit { hash: string; short: string; author: string; date: string; subject: string }

/** `git log --format` for a commit: fields apart by the unit separator (U+001F), one commit a line. */
const LOG_FORMAT = ["%H", "%h", "%an", "%ad", "%s"].join("%x1f");
const parseLog = (out: string): Commit[] => out.split("\n").filter(Boolean).map((line) => {
  const [hash = "", short = "", author = "", date = "", ...subject] = line.split("\x1f");
  return { hash, short, author, date, subject: subject.join("\x1f") };
}).filter((c) => c.hash);

/** What git_flat_at answers (app/src-tauri/src/commands/git.rs FlatAt). */
export interface FlatAt { terrain: string | null; doodads: string | null; units: string | null; split: boolean }

export const NOT_A_REPOSITORY = "This project isn't in a git repository, so there is no earlier state to compare with.";

/** How many commits the pick lists. */
export const RECENT = 30;

/** The recent commits that changed the map (newest first), or the message why there are none to pick from. */
export async function recentCommits(w3: W3Api): Promise<{ commits: Commit[] } | { message: string }> {
  const root = w3.workspace.project()?.root;
  if (!root) return { message: "Open a project first." };
  try {
    if (!(await w3.backend.invoke("git_status", { root }))) return { message: NOT_A_REPOSITORY };
    const r = await w3.backend.invoke<{ code: number; stdout: string; stderr: string }>("tool_run", { exe: "git", args: ["log", `--max-count=${RECENT}`, `--format=${LOG_FORMAT}`, "--date=short", "--", "map"], cwd: root });
    // A repository with no commit yet has no log.
    if (r.code !== 0) return /does not have any commits|bad default revision|unknown revision/i.test(r.stderr) ? { commits: [] } : { message: `git couldn't list the commits: ${(r.stderr || r.stdout).trim()}` };
    return { commits: parseLog(r.stdout).slice(0, RECENT) };
  } catch (e) {
    return { message: `The commits couldn't be listed: ${errorText(e)}` };
  }
}

/** The commit `rev` names (HEAD: the last one), for the legend. */
export async function commitOf(w3: W3Api, rev: string): Promise<Commit | { message: string }> {
  const root = w3.workspace.project()?.root;
  if (!root) return { message: "Open a project first." };
  // git would take it for an option.
  if (!rev || rev.startsWith("-")) return { message: `"${rev}" is not a revision.` };
  try {
    if (!(await w3.backend.invoke("git_status", { root }))) return { message: NOT_A_REPOSITORY };
    const r = await w3.backend.invoke<{ code: number; stdout: string; stderr: string }>("tool_run", {
      exe: "git", args: ["log", "--max-count=1", `--format=${LOG_FORMAT}`, "--date=short", rev, "--"], cwd: root,
    });
    if (r.code !== 0) return { message: /does not have any commits|bad default revision|unknown revision|ambiguous argument/i.test(r.stderr) ? `${rev} is not a commit of this project's repository (does it have any commits?).` : `git couldn't read ${rev}: ${(r.stderr || r.stdout).trim()}` };
    return parseLog(r.stdout)[0] ?? { message: `${rev} is not a commit of this project's repository.` };
  } catch (e) {
    return { message: `The commit couldn't be read: ${errorText(e)}` };
  }
}

/** The map of `commit` as a comparison's old state; text instead when it can't be had: no map in that commit, a terrain
 *  kept only as a binary file, files that don't parse. `current` is false once what asked has moved on (the project
 *  changed, a newer comparison started), and nothing is read after that. */
export async function readBase(w3: W3Api, commit: Commit, current: () => boolean): Promise<DiffBase | { message: string }> {
  const root = w3.workspace.project()?.root;
  if (!root) return { message: "Open a project first." };
  let flat: FlatAt | null;
  try {
    flat = await w3.backend.invoke<FlatAt | null>("git_flat_at", { root, rev: commit.hash });
  } catch (e) {
    return { message: `The map of ${commit.short} couldn't be read: ${errorText(e)}` };
  }
  if (!current() || w3.workspace.project()?.root !== root) return { message: "" };
  if (!flat) return { message: `The map didn't exist in ${commit.short} (${commit.subject}): there is nothing to compare with.` };
  if (flat.terrain === null) return { message: `${commit.short} has no readable terrain (map/war3map.w3e.txt or map/terrain/): only an unpacked project's terrain can be compared.` };
  try {
    const terrain = parseW3e(w3eFromText(flat.terrain));
    return { hash: commit.hash, short: commit.short, subject: commit.subject, terrain, doodads: placed(flat.doodads, "doodads"), units: placed(flat.units, "units") };
  } catch (e) {
    return { message: `The map of ${commit.short} can't be read: ${errorText(e)}` };
  }
}

/** The entries of a placed-objects file (none: no file), read as the editor reads them. */
function placed(text: string | null, key: "doodads" | "units"): PlacedFacts[] {
  if (text === null) return [];
  const list = (JSON.parse(text) as Record<string, unknown>)[key] ?? [];
  if (!Array.isArray(list)) throw new Error(`its ${key} aren't a list`);
  splitOwners(list as { player?: number; playerFlags?: number }[]);
  return list as PlacedFacts[];
}
