// Cleans up after a batch: removes git worktrees under <repo>/.worktrees/ whose branch is fully merged into `dev`
// and whose working tree is clean, and the target/verify builds (and their target/verify-runs) older than N days.
//
//   node scripts/clean-worktrees.mjs [--apply] [--days N] [--keep-hours H] [--base BRANCH]
//
// Without --apply nothing is changed: it prints what it would do and the space that would come free.
// Never touched: the main checkout, the worktree this runs in, a locked one, one with uncommitted changes or commits
// that aren't in the base (default `dev`), a detached one, one outside <repo>/.worktrees/, and anything outside
// <repo>/target/verify and <repo>/target/verify-runs. A merged worktree whose branch still sits on the base's tip and
// is younger than --keep-hours (default 24) stays: it is probably a session that just started.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const DAY = 24 * 3600 * 1000;

/** Whether `p` is inside `dir` (not `dir` itself). */
export function isInside(dir, p) {
  const r = relative(resolve(dir), resolve(p));
  return r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
}

/** Parses `git worktree list --porcelain`: [{ path, head, branch, detached, locked, prunable }]. */
export function parseWorktrees(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    if (!lines.length) continue;
    const w = { path: "", head: "", branch: null, detached: false, locked: false, prunable: false };
    for (const l of lines) {
      if (l.startsWith("worktree ")) w.path = l.slice(9);
      else if (l.startsWith("HEAD ")) w.head = l.slice(5);
      else if (l.startsWith("branch ")) w.branch = l.slice(7).replace(/^refs\/heads\//, "");
      else if (l === "detached") w.detached = true;
      else if (l === "locked" || l.startsWith("locked ")) w.locked = true;
      else if (l === "prunable" || l.startsWith("prunable ")) w.prunable = true;
    }
    if (w.path) out.push(w);
  }
  return out;
}

/**
 * What to do with each worktree. `worktrees` entries: { path, branch, detached, locked, prunable, dirty, merged,
 * atBase, ageHours } (merged: its HEAD is in the base; atBase: its HEAD is the base's tip). `main` is the main
 * checkout's path, `current` the worktree this runs in, `parent` the folder removable worktrees must be in.
 * Returns [{ path, branch, action: "remove" | "keep", reason }], in the order given.
 */
export function planWorktrees(worktrees, { main, current, parent, keepHours = 24 }) {
  const same = (a, b) => resolve(a) === resolve(b);
  return worktrees.map((w) => {
    const keep = (reason) => ({ path: w.path, branch: w.branch, action: "keep", reason });
    if (same(w.path, main)) return keep("the main checkout");
    if (same(w.path, current)) return keep("the current worktree");
    if (w.locked) return keep("locked");
    if (!isInside(parent, w.path)) return keep("outside .worktrees/ (not this script's to remove)");
    if (w.prunable) return keep("its folder is gone (git worktree prune)");
    if (w.detached || !w.branch) return keep("detached HEAD");
    if (w.dirty) return keep("uncommitted changes");
    if (!w.merged) return keep("commits not merged into the base");
    if (w.atBase && w.ageHours < keepHours) return keep(`no commits of its own yet, created ${Math.floor(w.ageHours)} h ago`);
    return { path: w.path, branch: w.branch, action: "remove", reason: "merged and clean" };
  });
}

/**
 * What to do with verify builds: `builds` is [{ name, mtimeMs }]. Older than `days` goes, except a lock and a build named
 * "current". Returns [{ name, action, reason }].
 */
export function planVerify(builds, { now, days = 3 }) {
  return builds.map((b) => {
    if (b.name.endsWith(".lock")) return { name: b.name, action: "keep", reason: "a lock of a running build" };
    if (b.name === "current") return { name: b.name, action: "keep", reason: "named current" };
    const age = (now - b.mtimeMs) / DAY;
    return age > days
      ? { name: b.name, action: "remove", reason: `${age.toFixed(1)} days old` }
      : { name: b.name, action: "keep", reason: `${age.toFixed(1)} days old, newer than ${days}` };
  });
}

/** Bytes under a path, links not followed. */
export function sizeOf(p) {
  let st;
  try { st = lstatSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  try { for (const e of readdirSync(p)) n += sizeOf(join(p, e)); } catch { /* unreadable: counted as far as it went */ }
  return n;
}

const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
const git = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8" });

/** The newest modification time of a build folder or its verify.json. */
function buildTime(dir) {
  let t = statSync(dir).mtimeMs;
  try { t = Math.max(t, statSync(join(dir, "verify.json")).mtimeMs); } catch { /* none */ }
  return t;
}

export function run({ apply = false, days = 3, keepHours = 24, base = "dev", cwd = process.cwd(), log = console.log } = {}) {
  const listed = git(["worktree", "list", "--porcelain"], cwd);
  if (listed.status !== 0) throw new Error(`git worktree list failed: ${listed.stderr}`);
  const all = parseWorktrees(listed.stdout);
  const main = all[0].path;
  const top = git(["rev-parse", "--show-toplevel"], cwd);
  const current = top.status === 0 ? top.stdout.trim() : cwd;
  const tip = git(["rev-parse", "--verify", `${base}^{commit}`], main);
  if (tip.status !== 0) throw new Error(`the base branch ${base} doesn't exist`);
  const baseTip = tip.stdout.trim();
  const parent = join(main, ".worktrees");

  const facts = all.map((w) => {
    const present = existsSync(w.path);
    const dirty = present && git(["status", "--porcelain", "--untracked-files=normal"], w.path).stdout.trim() !== "";
    // Status failing (not a repository any more) counts as dirty: such a folder isn't removed.
    const broken = present && git(["status", "--porcelain"], w.path).status !== 0;
    const merged = !!w.head && git(["merge-base", "--is-ancestor", w.head, baseTip], main).status === 0;
    let ageHours = Infinity;
    try {
      const admin = git(["rev-parse", "--git-dir"], w.path).stdout.trim();
      if (admin) ageHours = (Date.now() - statSync(resolve(w.path, admin)).mtimeMs) / 3600000;
    } catch { /* unknown age: not young */ }
    return { ...w, prunable: w.prunable || !present, dirty: dirty || broken, merged, atBase: w.head === baseTip, ageHours };
  });
  const plan = planWorktrees(facts, { main, current, parent, keepHours });

  let freed = 0;
  log(`Worktrees (base ${base}, ${apply ? "applying" : "dry run"}):`);
  for (const p of plan) {
    const name = p.branch ?? basename(p.path);
    if (p.action === "keep") { log(`  keep    ${p.path} [${name}]: ${p.reason}`); continue; }
    const bytes = sizeOf(p.path);
    freed += bytes;
    log(`  remove  ${p.path} [${name}]: ${p.reason}, ${mb(bytes)}`);
    if (apply) {
      const r = git(["worktree", "remove", p.path], main); // no --force: git itself refuses a dirty or locked one
      if (r.status !== 0) log(`          FAILED: ${r.stderr.trim()}`);
    }
  }

  const verify = resolve(main, "target", "verify"), runs = resolve(main, "target", "verify-runs");
  log(`Verify builds (older than ${days} days):`);
  if (!existsSync(verify)) log("  none");
  else {
    const builds = readdirSync(verify, { withFileTypes: true }).filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, mtimeMs: buildTime(join(verify, d.name)) }));
    for (const p of planVerify(builds, { now: Date.now(), days })) {
      if (p.action === "keep") { log(`  keep    target/verify/${p.name}: ${p.reason}`); continue; }
      const dirs = [join(verify, p.name), join(runs, p.name)].filter((d) => isInside(verify, d) || isInside(runs, d)).filter(existsSync);
      const bytes = dirs.reduce((n, d) => n + sizeOf(d), 0);
      freed += bytes;
      log(`  remove  target/verify/${p.name}: ${p.reason}, ${mb(bytes)}`);
      if (apply) for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  }
  log(`${apply ? "Freed" : "Would free"} ${mb(freed)}${apply ? "" : " (dry run: pass --apply to do it)"}`);
  return { plan, freed };
}

function main() {
  const a = process.argv.slice(2), o = {};
  const num = (i, name) => { const n = Number(a[i + 1]); if (!(n >= 0)) throw new Error(`${name} takes a number`); return n; };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--apply") o.apply = true;
    else if (a[i] === "--days") o.days = num(i++, "--days");
    else if (a[i] === "--keep-hours") o.keepHours = num(i++, "--keep-hours");
    else if (a[i] === "--base") o.base = a[++i];
    else if (a[i] === "--help") { console.log("usage: node scripts/clean-worktrees.mjs [--apply] [--days N] [--keep-hours H] [--base BRANCH]"); return 0; }
    else throw new Error(`unknown argument ${a[i]}`);
  }
  run(o);
  return 0;
}

if (process.argv[1] && basename(process.argv[1]) === "clean-worktrees.mjs") {
  try { process.exit(main()); } catch (e) { console.error(`clean-worktrees: ${e.message}`); process.exit(1); }
}
