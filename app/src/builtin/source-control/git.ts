// What git's text output means, and what to run for a change: kept apart from the view so it can
// be tested.

export interface Change { path: string; status: "M" | "A" | "D" | "R" | "U" | "C"; from?: string | null }

/** The real size of a file that's a Git LFS pointer in the commit, null for other text. */
export function lfsSize(text: string | null): number | null {
  if (!text?.startsWith("version https://git-lfs.github.com/spec/")) return null;
  const m = /^size (\d+)$/m.exec(text);
  return m ? Number(m[1]) : null;
}

/** Fields of a record of \`git log\` and \`git for-each-ref\` (unit separator). */
const FIELD = "\u001f";

export interface Commit { hash: string; short: string; author: string; date: string; subject: string }
/** \`git log\` format that parseLog reads. */
export const LOG_FORMAT = ["%H", "%h", "%an", "%ad", "%s"].join("%x1f");

export function parseLog(out: string): Commit[] {
  return out.split("\n").filter(Boolean).map((line) => {
    const [hash, short, author, date, ...subject] = line.split(FIELD);
    return { hash, short, author, date, subject: subject.join(FIELD) };
  });
}

export interface CommitFile { status: string; path: string; from?: string }

/** \`git show --name-status -z --format=\`: status, path(s), separated by zeros. */
export function parseNameStatus(out: string): CommitFile[] {
  const parts = out.replace(/^\n+/, "").split("\0").filter(Boolean);
  const files: CommitFile[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    if (/^[RC]/.test(status)) { files.push({ status: status[0], from: parts[i], path: parts[i + 1] }); i += 2; }
    else { files.push({ status: status[0], path: parts[i] }); i++; }
  }
  return files;
}

export interface Branch { name: string; current: boolean; upstream: string }
/** \`git for-each-ref refs/heads\` format that parseBranches reads. */
export const BRANCH_FORMAT = ["%(refname:short)", "%(HEAD)", "%(upstream:short)"].join("%1f");

export function parseBranches(out: string): Branch[] {
  return out.split("\n").filter(Boolean).map((line) => {
    const [name, head, upstream] = line.split(FIELD);
    return { name, current: head === "*", upstream: upstream ?? "" };
  });
}

/** \`git rev-list --left-right --count @{u}...HEAD\`: commits only upstream has, only HEAD has. */
export function parseCounts(out: string): { behind: number; ahead: number } | null {
  const m = /^(\d+)\s+(\d+)/.exec(out.trim());
  return m ? { behind: Number(m[1]), ahead: Number(m[2]) } : null;
}

/** Why a name can't be a branch, or null (the rules of git check-ref-format). */
export function branchProblem(name: string): string | null {
  if (!name) return "A branch needs a name.";
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return `"${name}" can't start with - or /, or end with /, . or .lock.`;
  // eslint-disable-next-line no-control-regex
  if (name === "@" || name.split("/").some((c) => c.startsWith(".") || c.endsWith(".lock"))) return `"${name}" has a part that starts with . or ends with .lock, or is just @.`;
  if (/[\s~^:?*[\\\u0000-\u001f\u007f]|\.\.|\/\/|@\{/.test(name)) return `"${name}" has characters a branch can't have (spaces, ~ ^ : ? * [ \\, ..).`;
  return null;
}

/** Paths of a selection of changes as git has to see them (a rename is two paths). */
export function commitPaths(changes: Change[]): string[] {
  return [...new Set(changes.flatMap((c) => (c.from ? [c.from, c.path] : [c.path])))];
}

/** How to throw a change away: files to restore from HEAD, to take out of the index, to delete. */
export interface DiscardPlan { restore: string[]; unstage: string[]; remove: string[] }

export function discardPlan(changes: Change[]): DiscardPlan {
  const plan: DiscardPlan = { restore: [], unstage: [], remove: [] };
  for (const c of changes) {
    if (c.status === "U") plan.remove.push(c.path);
    else if (c.status === "A") { plan.unstage.push(c.path); plan.remove.push(c.path); }
    else if (c.status === "R") { plan.unstage.push(c.path); plan.remove.push(c.path); if (c.from) plan.restore.push(c.from); }
    else if (c.status === "M" || c.status === "D") plan.restore.push(c.path);
    // A conflict isn't thrown away file by file: that's aborting the merge.
  }
  return plan;
}

/** Splits arguments for commands that take many paths (Windows limits a command line). */
export function chunks(paths: string[], maxChars = 20000): string[][] {
  const out: string[][] = [];
  let now: string[] = [], size = 0;
  for (const p of paths) {
    if (size + p.length + 3 > maxChars && now.length) { out.push(now); now = []; size = 0; }
    now.push(p);
    size += p.length + 3;
  }
  if (now.length) out.push(now);
  return out;
}

/** "w3:diff:@<hash>:<path>" (after the prefix): a file in a commit; "@dir=<folder>|<other>|<path>": the file as it is in
 *  a folder of the project against the same file in `other` (both unpacked checkpoint files), or the working copy when
 *  `other` is empty; else a working copy path against the last commit. */
export function diffTarget(rest: string): { rev: string | null; dir: string | null; other: string | null; path: string } {
  const d = /^@dir=([^|]+)\|([^|]*)\|(.*)$/.exec(rest);
  if (d) return { rev: null, dir: d[1], other: d[2] || null, path: d[3] };
  const m = /^@([0-9a-f]{4,64}):(.*)$/.exec(rest);
  return m ? { rev: m[1], dir: null, other: null, path: m[2] } : { rev: null, dir: null, other: null, path: rest };
}

/** Which side of a merge conflict to keep: ours is the current branch, theirs the merged one. */
export type Side = "ours" | "theirs";

/** Resolves one conflicted file by taking a side whole. The side that deleted the file deletes
 *  it (git rm); otherwise its version is checked out and staged. `git` runs one git command
 *  and returns its output (or throws). */
export async function takeSide(git: (...args: string[]) => Promise<string>, side: Side, path: string): Promise<void> {
  // Unmerged entries: "<mode> <sha> <stage>\t<path>"; stage 2 is ours, 3 is theirs.
  const stages = new Set((await git("ls-files", "-u", "--", path)).split("\n").map((l) => /^\d+ [0-9a-f]+ (\d)\t/.exec(l)?.[1]).filter(Boolean));
  if (!stages.size) throw new Error(`${path} has no conflict to resolve.`);
  if (!stages.has(side === "ours" ? "2" : "3")) { await git("rm", "--quiet", "-f", "--", path); return; }
  await git("checkout", `--${side}`, "--", path);
  await git("add", "--", path);
}

/** Commits in one page of the history. */
export const PAGE = 200;

/** What the history's search box asks for: plain text searches the messages; "author:" and "path:" in front search
 *  the author's name or the commits that touched a file or folder (of the project). */
export interface HistoryFilter { message: string; author: string; path: string }

export function parseFilter(text: string): HistoryFilter {
  const t = text.trim();
  const f: HistoryFilter = { message: "", author: "", path: "" };
  const m = /^(author|path):\s*(.*)$/i.exec(t);
  if (m) f[m[1].toLowerCase() as "author" | "path"] = m[2].trim();
  else f.message = t;
  return f;
}

export const noFilter = (f: HistoryFilter) => !f.message && !f.author && !f.path;

/** `git log` arguments for the page of `size` commits after `skip` of them. One more is asked for, so that the page
 *  knows whether there is a next one (addPage). Text goes in as the value of an option, or after `--`, never alone. */
export function logArgs(filter: HistoryFilter, skip: number, size: number): string[] {
  return [
    "log", `--skip=${Math.max(0, Math.floor(skip))}`, `--max-count=${Math.max(1, Math.floor(size)) + 1}`, `--format=${LOG_FORMAT}`, "--date=short",
    ...(filter.message || filter.author ? ["--regexp-ignore-case", "--fixed-strings"] : []),
    ...(filter.message ? [`--grep=${filter.message}`] : []),
    ...(filter.author ? [`--author=${filter.author}`] : []),
    "--", filter.path || ".",
  ];
}

/** How many commits a full re-read of the log asks for: a page, or what's listed, or what a Load more in flight
 *  (`paging`: the length it will reach, 0 for none) is about to list, so a refresh overtaking it doesn't drop the click. */
export function readSize(listed: number, paging: number): number {
  return Math.max(PAGE, listed, paging);
}

export interface HistoryPage { commits: Commit[]; more: boolean }

/** The list after a page came in: `fetched` is what logArgs's command printed (up to size + 1). Commits already
 *  listed (the history moved on between two pages) are not listed twice. */
export function addPage(have: Commit[], fetched: Commit[], size: number): HistoryPage {
  const seen = new Set(have.map((c) => c.hash));
  const fresh = fetched.slice(0, size).filter((c) => !seen.has(c.hash));
  return { commits: [...have, ...fresh], more: fetched.length > size };
}

/** `git branch` arguments to delete a branch (force: also one with commits that no other branch has). The name comes
 *  after `--`, so it's a name and not an option; one that git can't take as a branch name is refused first. */
export function deleteBranchArgs(name: string, force: boolean): string[] {
  const problem = branchProblem(name);
  if (problem) throw new Error(problem);
  return ["branch", force ? "-D" : "-d", "--", name];
}

/** `git branch -m` arguments: both names after `--`. */
export function renameBranchArgs(from: string, to: string): string[] {
  for (const n of [from, to]) { const problem = branchProblem(n); if (problem) throw new Error(problem); }
  return ["branch", "-m", "--", from, to];
}

// The commands below take names git reads from the repository (a branch, a remote) or the user typed (a remote's
// address). They come after `--end-of-options`, so a name starting with `-` stays a name: a repository copied from
// elsewhere can hold a branch named like `--abort` (git lists it), which git would otherwise take for an option.

/** `git switch` arguments: to the existing branch `name`. */
export function switchArgs(name: string): string[] {
  return ["switch", "--end-of-options", name];
}

/** `git merge` arguments: `ref` into the current branch, with git's own message. */
export function mergeArgs(ref: string): string[] {
  return ["merge", "--no-edit", "--end-of-options", ref];
}

/** `git remote add` arguments: `url` as the remote origin. */
export function addRemoteArgs(url: string): string[] {
  return ["remote", "add", "--end-of-options", "origin", url];
}

/** `git push -u` arguments: `branch` to `remote`, which becomes its upstream. */
export function pushArgs(remote: string, branch: string): string[] {
  return ["push", "-u", "--end-of-options", remote, branch];
}

/** A commit's full or short hash, as the history lists it: nothing git could take for an option or another revision. */
const isHash = (hash: string) => /^[0-9a-f]{7,64}$/.test(hash);

/** `git revert` arguments: a new commit that undoes `hash`, with git's own message. */
export function revertArgs(hash: string): string[] {
  if (!isHash(hash)) throw new Error(`${hash || "(nothing)"} isn't a commit of the history.`);
  return ["revert", "--no-edit", hash];
}

/** Whether a line of `git rev-list --parents -n 1` is a merge commit's (more than one parent): `git revert` needs to
 *  be told which side to keep, so the history doesn't revert those. */
export const isMergeLine = (line: string) => line.trim().split(/\s+/).length > 2;

/** `git restore` arguments that put a file of the working copy back to what commit `hash` had: the working copy only,
 *  so it shows as a change to commit or discard. The path goes after `--`. */
export function takeVersionArgs(hash: string, path: string): string[] {
  if (!isHash(hash)) throw new Error(`${hash || "(nothing)"} isn't a commit of the history.`);
  if (!path) throw new Error("No file to take.");
  return ["restore", `--source=${hash}`, "--worktree", "--", path];
}

/** Whether git refused `branch -d` because the branch has commits no other branch has. */
export const notFullyMerged = (error: unknown) => /not fully merged/i.test(String(error instanceof Error ? error.message : error));

