// What a batch gate has to run for a change (tests/gate.mjs batch): the steps and smoke checks are picked from the diff.
// Pure decisions here (tested in app/scripts/gate-diff.test.mjs); git and the state file are the two small helpers at the end.
// The rules are the two tables below: a path that no row names is unknown, and unknown means "run the app smoke test whole".

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The steps of the corpus tier that prove data and codecs only (the app smoke steps and the release CLI they need are apart). */
export const CORPUS_STEPS = ["corpus", "hostile", "seeds", "script", "wts", "twin", "rustcorpus", "tstestcorpus"];

/**
 * Paths whose change the corpus-tier steps (CORPUS_STEPS) can tell something about: the Rust code, the codecs, parsers,
 * pack and script generation (app/src/lib, app/src/headless: the Rust twin and the corpus run the same code), the
 * corpus steps' own scripts and baselines, the gate. Each row: a regular expression on the repository path.
 */
export const CORPUS_RULES = [
  { re: /^crates\//, why: "Rust code" },
  { re: /^app\/src-tauri\//, why: "Rust code (the app's crate)" },
  { re: /^(Cargo\.(toml|lock)|rust-toolchain(\.toml)?|\.cargo\/)/, why: "Cargo files" },
  { re: /^app\/src\/(lib|headless)\//, why: "codec, parser, pack or script-generation TypeScript" },
  { re: /^app\/scripts\/(twin-check|hostile-seeds|wts-corpus|wts-verdict|find-maps|melee-corpus)\./, why: "a corpus step's script" },
  { re: /^app\/scripts\/script-check\//, why: "the generated-script check" },
  { re: /^tests\/(corpus-baseline\.tsv|script-baseline\.json)$/, why: "a corpus baseline" },
  { re: /^tests\/fixtures\//, why: "the fixtures" },
  { re: /^tests\/(gate|gate-lib|gate-scheduler|gamepath|corpuspath)\.mjs$/, why: "the gate itself" },
  { re: /^app\/package(-lock)?\.json$/, why: "app dependencies" },
];

/**
 * Paths under a CORPUS_RULES row that read no map or game bytes: drawing, the view's camera, its sky and pools, and the
 * World Editor spec generators (they make test maps for we-drive, the corpus never runs them). Their tests too.
 */
export const CORPUS_EXEMPT = [
  /^app\/src\/lib\/model\/(renderer|fog|frustum|gltexture|particles|placeholder|preview|sunshadow|tone|viewdepth|contextloss|dnclight|stand|weather|instancing)(\.test)?\.ts$/,
  /^app\/src\/lib\/terrain\/(cameras|camerafov|randompool|skies)(\.test)?\.ts$/,
  /^tests\/fixtures\/we-(specs|compare)\//,
];

/**
 * Paths that make the app smoke test run whole: what every check stands on, or what the picking can't see.
 * (app/src is picked by smoke-pick.mjs, except for the rows here; app-smoke.mjs and its check modules, smoke/*.mjs, by
 * their changed lines.)
 */
export const SMOKE_FULL_RULES = [
  { re: /^(crates\/|app\/src-tauri\/|Cargo\.(toml|lock)|rust-toolchain|\.cargo\/)/, why: "Rust code or Cargo files" },
  { re: /^app\/(package(-lock)?\.json|index\.html|vite\.config\.[a-z]+|tsconfig[^/]*\.json|public\/)/, why: "app build files" },
  { re: /^app\/src\/(main\.ts|styles\.css)$/, why: "the app's entry or styles" },
  // Every module app-smoke.mjs loads, itself or through another (gate-diff.test.mjs checks the list against its imports).
  { re: /^app\/scripts\/(webdriver|cdp|page-link|smoke-hook|smoke-parts|appctl|verify-build|jslit|smoke-crash|corpus-guard)\.m?js$/, why: "the smoke test's own machinery" },
  { re: /^tests\/(binfresh|gate-lib|wineservers)\.mjs$/, why: "the smoke test's own machinery" },
  { re: /^tests\/(fixtures\/|(gamepath|corpuspath)\.mjs$)/, why: "the fixtures or the paths of the game or the maps" },
];

/** Paths no step or check cares about: tests, docs, notes, the other scripts. */
export const IGNORE_RULES = [
  /\.md$/, /^docs\//, /^openpoints\//, /^\.github\//, /^\.gitignore$/, /^LICENSE/,
  /^scripts\//, /^tests\/we-compare\//, /^tests\/fixtures\/we-(specs|compare)\//, /^tests\/coverage-floor\.json$/, /^tests\/mutants-runner\.sh$/,
  /^tests\/(gate-diff|gate|gate-scheduler|gen-args|scratch)\.mjs$/,
  /^tests\/(corpus-baseline\.tsv|script-baseline\.json)$/,
  /^app\/src\/.*\.test\.tsx?$/, /^app\/scripts\/.*\.test\.mjs$/, /^app\/scripts\/app-smoke-times\.json$/,
  /^app\/scripts\/(?!app-smoke\.mjs$)[^/]+$/, /^app\/scripts\/script-check\//,
];

const SMOKE = "app/scripts/app-smoke.mjs";
/** app-smoke.mjs's check modules: picked by their changed lines like app-smoke.mjs itself. */
export const SMOKE_MODULE = /^app\/scripts\/smoke\/[^/]+\.mjs$/;

/** The first rule of `rules` (with `re`) that `path` matches, or null. */
const hit = (rules, path) => rules.find((r) => r.re.test(path)) ?? null;

/**
 * What the changed paths ask for. Returns
 *   corpus: [{ file, why }]        the files that make the corpus steps run
 *   smokeFull: [{ file, why }]     the files that make the app smoke test run whole
 *   smokePick: [file]              app/src files, app-smoke.mjs and smoke/*.mjs: smoke-pick.mjs decides
 */
export function classify(changed) {
  const corpus = [], smokeFull = [], smokePick = [];
  for (const file of changed) {
    const c = CORPUS_EXEMPT.some((re) => re.test(file)) ? null : hit(CORPUS_RULES, file);
    if (c) corpus.push({ file, why: c.why });
    const f = /^tests\/fixtures\/we-(specs|compare)\//.test(file) ? null : hit(SMOKE_FULL_RULES, file);
    if (f) { smokeFull.push({ file, why: f.why }); continue; }
    if (file === SMOKE || SMOKE_MODULE.test(file) || (file.startsWith("app/src/") && !/\.test\.tsx?$/.test(file))) { smokePick.push(file); continue; }
    if (IGNORE_RULES.some((re) => re.test(file)) || c) continue;
    if (/\.(ts|tsx)$/.test(file) && file.startsWith("app/")) continue; // a test or tooling file inside app/ that no row names
    smokeFull.push({ file, why: "a path no rule knows" });
  }
  return { corpus, smokeFull, smokePick };
}

/** A full run is due after more batch runs than this, or this many hours. */
export const FULL_EVERY_RUNS = 5;
export const FULL_EVERY_HOURS = 24;

/** Whether the last full run is too long ago: `state` is what recordRun wrote (or null), `now` in ms. Returns a reason or null. */
export function fullDue(state, now) {
  if (!state || typeof state !== "object" || !Number.isFinite(Date.parse(state.at))) return "no full batch run recorded";
  if (!(state.sinceFull <= FULL_EVERY_RUNS)) return `${state.sinceFull} batch runs since the last full one (more than ${FULL_EVERY_RUNS})`;
  const hours = (now - Date.parse(state.at)) / 3600000;
  if (hours > FULL_EVERY_HOURS) return `the last full batch run is ${Math.round(hours)} h old (more than ${FULL_EVERY_HOURS})`;
  return null;
}

/**
 * The plan for a batch run. `diff`: { found, files } from git (found false: no base); `full`: --full; `due`: fullDue's reason.
 * Returns { full: reason|null, corpus: bool, corpusWhy, smoke: "full"|"pick"|"none", smokeFullWhy, smokePick: [files] }.
 */
export function plan({ diff, full = false, due = null }) {
  const forced = full ? "--full" : !diff.found ? "no base found" : !diff.files.length ? "the diff is empty" : due;
  if (forced) return { full: forced, corpus: true, corpusWhy: [forced], smoke: "full", smokeFullWhy: [forced], smokePick: [] };
  const c = classify(diff.files);
  const smoke = c.smokeFull.length ? "full" : c.smokePick.length ? "pick" : "none";
  return {
    full: null,
    corpus: c.corpus.length > 0,
    corpusWhy: c.corpus.map((x) => `${x.file} (${x.why})`),
    smoke,
    smokeFullWhy: c.smokeFull.map((x) => `${x.file} (${x.why})`),
    smokePick: c.smokePick,
  };
}

/** After a pick, the answer smoke-pick gave, the smoke part of the plan: "full" when it is broad or uncovered, else the checks. */
export function smokeChoice(p, picked, uncovered = []) {
  if (p.smoke !== "pick") return { mode: p.smoke, checks: [], why: p.smokeFullWhy };
  if (picked.broad.length) return { mode: "full", checks: [], why: picked.broad.slice(0, 3) };
  if (uncovered.length) return { mode: "full", checks: [], why: uncovered };
  return { mode: picked.checks.length ? "pick" : "none", checks: picked.checks, why: [] };
}

// ---- git and the state file ----------------------------------------------------------------------------------------

/** { found, base, files, sha }: the files changed since the merge base of HEAD and `base`, committed or not. */
export function diffSince(repo, base) {
  const git = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  const mb = git("merge-base", "HEAD", base);
  if (mb.status !== 0 || !mb.stdout.trim()) return { found: false, base, files: [] };
  const sha = mb.stdout.trim();
  const d = git("diff", "--name-only", "--no-renames", sha);
  const u = git("ls-files", "--others", "--exclude-standard");
  if (d.status !== 0) return { found: false, base, files: [] };
  const files = [...new Set([...d.stdout.split("\n"), ...u.stdout.split("\n")].filter(Boolean))].sort();
  return { found: true, base, mergeBase: sha, files };
}

/** The state file's content, or null (missing or unreadable: then a full run is due). */
export function readState(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

/** The state after a batch run of `kind` ("full" | "selected"); a full run that failed doesn't count as one. */
export function nextState(state, { kind, passed, sha, at }) {
  const runs = [...(Array.isArray(state?.runs) ? state.runs : []), { at, kind, passed }].slice(-30);
  if (kind === "full" && passed) return { at, sha, sinceFull: 0, runs };
  return { at: state?.at, sha: state?.sha, sinceFull: (Number(state?.sinceFull) || 0) + 1, runs };
}

/** The state after `--failed`/`--only` made a batch run pass that first failed: a full run then counts as passed
 *  (it restarts the clock), as if it had passed at once. `kind`: the record's selection kind. */
export function completedState(state, { kind, sha, at }) {
  if (kind !== "full") return state;
  const runs = Array.isArray(state?.runs) ? [...state.runs] : [];
  const i = runs.map((r) => r.kind === "full" && !r.passed).lastIndexOf(true);
  if (i >= 0) runs[i] = { ...runs[i], passed: true, completedAt: at };
  return { at, sha, sinceFull: 0, runs };
}

/** Writes the state; a write that is cut short never leaves half a file. */
export function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, file);
}

export const stateExists = (file) => existsSync(file);
