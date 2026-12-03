// Which app smoke checks a change touches: for working on a branch, between gates. The gate still runs them all.
//
//   node scripts/smoke-pick.mjs [<base>]         the checks for what changed since <base> (default: dev), committed or not
//   node scripts/smoke-pick.mjs [<base>] --run   and runs them in one app (app-smoke.mjs --only=a,b,… ; add --no-build)
//   node scripts/smoke-pick.mjs --files a b …    the checks for these files (paths from the repository's root)
//
// How a file leads to checks (no table to keep up to date):
// - app/src: the extensions (app/src/builtin/<x>) that are the file or import it, directly or through other files; each
//   extension's names from its extension.json (its id, commands, MCP tools, views, services, editors, settings) are
//   looked for in the checks' code. A file nearly every extension imports (the workbench, a common lib) is "broad".
// - app/scripts/app-smoke.mjs and its check modules (app/scripts/smoke/*.mjs): the checks whose code changed, and those
//   that call a helper whose code changed.
// - crates/: the checks that run the CLI or name the crate's feature are not known: "broad".
// Broad means: run the whole smoke (or the gate). The list is a guess that leans to more checks, never a proof.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(app, "..");
const SMOKE = "app/scripts/app-smoke.mjs";
/** app-smoke.mjs's check modules: the runner, shared helpers, --only map and CHECKS stay in it, the checks are here. */
const SMOKE_DIR = "app/scripts/smoke";
/** Whether a repository path is app-smoke.mjs or one of its check modules. */
export const isSmokeFile = (p) => p === SMOKE || /^app\/scripts\/smoke\/[^/]+\.mjs$/.test(p);
/** More extensions than this behind one file: broad. */
export const BROAD_SHARE = 0.5;

/** The smoke's files as pickChecks takes them: path -> text; a lone text is app-smoke.mjs. */
const smokeFiles = (smoke) => (typeof smoke === "string" ? { [SMOKE]: smoke } : smoke);

/** A file of the smoke cut into its top-level functions: name -> { start, end (lines, 1-based, end inclusive), text }. */
export function topFunctions(text) {
  const lines = text.split("\n");
  const out = new Map();
  let cur = null;
  lines.forEach((line, i) => {
    const m = /^(?:async )?function\*? (\w+)\(/.exec(line);
    const ends = m || /^(?:const|let|class|try|for|if|await|export) /.test(line);
    if (ends && cur) { cur.end = i; out.set(cur.name, cur); cur = null; }
    if (m) cur = { name: m[1], start: i + 1, end: lines.length, text: "" };
  });
  if (cur) out.set(cur.name, cur);
  for (const f of out.values()) f.text = lines.slice(f.start - 1, f.end).join("\n");
  return out;
}

/** The top-level functions of all the smoke's files (`smoke`: path -> text, or app-smoke.mjs's text): name -> topFunctions' entry and its `file`. */
export function smokeFunctions(smoke) {
  const out = new Map();
  for (const [file, text] of Object.entries(smokeFiles(smoke))) for (const [name, f] of topFunctions(text)) out.set(name, { ...f, file });
  return out;
}

/** The check names of app-smoke.mjs's --only map (its one-per-line list); `text`: its text, or the smoke's files. */
export function checkNames(text) {
  const m = /const onlyChecks = \{\n([\s\S]*?)\n\s*\};/.exec(smokeFiles(text)[SMOKE] ?? "");
  return m ? m[1].split("\n").map((l) => l.trim().replace(/,$/, "")).filter((l) => /^\w+$/.test(l)) : [];
}

/** Each check's code with the code of the top-level helpers it calls (one level), over app-smoke.mjs and its check modules. */
export function checkTexts(text) {
  const fns = smokeFunctions(text);
  const checks = checkNames(text), isCheck = new Set(checks);
  const out = new Map();
  for (const name of checks) {
    const f = fns.get(name);
    if (!f) continue;
    // The names it calls, then those of them that are top-level helpers.
    const called = new Set([...f.text.matchAll(/\b(\w+)\(/g)].map((m) => m[1]));
    const helpers = [...called].filter((n) => n !== name && !isCheck.has(n) && fns.has(n)).map((n) => fns.get(n));
    out.set(name, { own: f.text, helpers: helpers.map((h) => h.name), all: [f.text, ...helpers.map((h) => h.text)].join("\n") });
  }
  return out;
}

/** The names an extension.json gives that a check would say: id, commands, MCP tools, views, containers, services, editors, settings. */
export function extensionNames(manifest) {
  const c = manifest.contributes ?? {};
  const names = [manifest.id];
  const take = (list, ...keys) => { for (const x of list ?? []) for (const k of keys) if (typeof x?.[k] === "string") names.push(x[k]); };
  take(c.commands, "id", "command");
  take(c.mcpTools, "name");
  take(c.views, "id");
  take(c.viewContainers, "id");
  take(c.services, "id");
  take(c.editors, "id", "viewType");
  take(c.customEditors, "id", "viewType");
  if (c.configuration?.properties) names.push(...Object.keys(c.configuration.properties));
  take(c.settings, "id", "key");
  // Short words ("problems") would match everywhere: only names with a dot or an underscore, or of 8 letters and more.
  return [...new Set(names.filter((n) => typeof n === "string" && (/[._]/.test(n) || n.length >= 8)))];
}

/** Relative imports of a source file, resolved to repository paths (extensionless TypeScript as the app writes them). */
export function importsOf(file, text, exists) {
  const out = [];
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    const base = posix.join(posix.dirname(file), m[1]);
    const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${base}.json`, `${base}/index.ts`].find(exists);
    if (hit) out.push(hit);
  }
  return out;
}

/** Who imports each file, from `files` (path -> text). */
export function importers(files) {
  const has = new Set(Object.keys(files));
  const by = new Map();
  for (const [f, text] of Object.entries(files)) for (const i of importsOf(f, text, (p) => has.has(p))) {
    if (!by.has(i)) by.set(i, new Set());
    by.get(i).add(f);
  }
  return by;
}

/** A name said by more checks than this share says little about which ones a change touches. */
export const GENERIC_SHARE = 0.2;
/** Lines round a use of the changed file's code in which the names it serves are looked for. */
const NEAR = 30;

/**
 * Of `names` (an extension's), those in `file` itself or, in the files that import it (up the chain, the extension's
 * own and lib files), within NEAR lines of a use of what the file exports.
 */
export function namesNear(file, sources, by, names) {
  const found = new Set();
  const say = (text) => { for (const n of names) if (text.includes(n)) found.add(n); };
  say(sources[file] ?? "");
  const seen = new Set([file]), stack = [file];
  while (stack.length) {
    const f = stack.pop();
    const exported = [...(sources[f] ?? "").matchAll(/export (?:async )?(?:function\*?|const|let|class) (\w+)/g)].map((m) => m[1]);
    if (!exported.length) continue;
    const use = new RegExp(`\\b(?:${exported.join("|")})\\b`);
    for (const g of by.get(f) ?? []) {
      const lines = sources[g].split("\n");
      let hit = false;
      lines.forEach((line, i) => {
        if (/^\s*import\b/.test(line) || !use.test(line)) return;
        hit = true;
        say(lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).join("\n"));
      });
      if (hit && !seen.has(g)) { seen.add(g); stack.push(g); }
    }
  }
  return [...found];
}

/** The extension folder of a path (app/src/builtin/<x>/…), or null. */
const extensionOf = (p) => /^app\/src\/builtin\/([^/]+)\//.exec(p)?.[1] ?? null;

/**
 * The checks for `changed` (repository paths). `sources`: app/src's files (path -> text); `manifests`: extension
 * folder -> its extension.json; `smoke`: the smoke's files now (path -> text: app-smoke.mjs and smoke/*.mjs; a lone
 * text is app-smoke.mjs); `smokeLines`: the lines of them that changed (path -> lines, now's numbering; a lone list is
 * app-smoke.mjs's). Returns { checks, broad: [why…], why: {check: [reason…]} }.
 */
export function pickChecks({ changed, sources, manifests, smoke, smokeLines = [] }) {
  const texts = checkTexts(smoke);
  const why = {}, broad = [];
  const add = (check, reason) => { (why[check] ??= []).includes(reason) || why[check].push(reason); };
  const by = importers(sources);
  const extensions = Object.keys(manifests);
  const changedLines = Array.isArray(smokeLines) ? { [SMOKE]: smokeLines } : smokeLines;
  const fnsAll = smokeFunctions(smoke);
  for (const file of changed) {
    if (isSmokeFile(file)) {
      const fns = [...fnsAll.values()].filter((x) => x.file === file);
      for (const line of changedLines[file] ?? []) {
        const f = fns.find((x) => line >= x.start && line <= x.end);
        if (!f) continue;
        if (texts.has(f.name)) add(f.name, "its code changed");
        else for (const [c, t] of texts) if (t.helpers.includes(f.name)) add(c, `its helper ${f.name} changed`);
      }
      continue;
    }
    if (file.startsWith("crates/")) { broad.push(`${file}: Rust (the checks that reach it aren't known)`); continue; }
    if (!file.startsWith("app/src/") || /\.test\.ts$/.test(file)) continue;
    // The extensions behind the file: its own, and those of every file that imports it, all the way up.
    const seen = new Set([file]), stack = [file], exts = new Set();
    while (stack.length) {
      const f = stack.pop();
      const e = extensionOf(f);
      if (e) exts.add(e);
      for (const i of by.get(f) ?? []) if (!seen.has(i)) { seen.add(i); stack.push(i); }
    }
    if (!extensionOf(file) && exts.size > BROAD_SHARE * extensions.length) { broad.push(`${file}: ${exts.size} of ${extensions.length} extensions import it`); continue; }
    for (const e of exts) {
      const all = manifests[e] ? extensionNames(manifests[e]) : [];
      // Narrowest first: the extension's names in the file itself, else near where its code is used in the files of
      // the extension that import it, else all of the extension's names but those nearly every check says.
      const said = (n) => [...texts.values()].filter((t) => t.all.includes(n)).length;
      const specific = (list) => list.filter((n) => said(n) <= GENERIC_SHARE * texts.size);
      const near = namesNear(file, sources, by, all);
      let names = near.length ? specific(near) : specific(all);
      if (!names.length && near.length) { names = near; broad.push(`${file}: only names many checks say (${near.slice(0, 3).join(", ")})`); }
      for (const [c, t] of texts) {
        const hit = names.find((n) => t.all.includes(n));
        if (hit) add(c, `${file} (${e}: "${hit}")`);
      }
    }
  }
  return { checks: Object.keys(why).sort(), broad, why };
}

// ---- the command --------------------------------------------------------------------------------------------------

function listFiles(dir, out = {}) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) listFiles(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(n)) out[relative(repo, p).split("\\").join("/")] = readFileSync(p, "utf8");
  }
  return out;
}

/** The lines of app-smoke.mjs (now's numbering) that differ from the commit `mb`. */
export function smokeLinesSince(mb) {
  const out = execFileSync("git", ["diff", "-U0", "--no-renames", mb, "--", SMOKE, SMOKE_DIR], { cwd: repo, encoding: "utf8" });
  const lines = {};
  let file = null;
  for (const l of out.split("\n")) {
    if (l.startsWith("+++ ")) { file = l.startsWith("+++ b/") ? l.slice(6) : null; continue; }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!m || !file || !isSmokeFile(file)) continue;
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < Math.max(n, 1); i++) (lines[file] ??= []).push(start + i);
  }
  // A check module that isn't committed yet: all of its lines.
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", SMOKE_DIR], { cwd: repo, encoding: "utf8" });
  for (const f of untracked.split("\n").filter(isSmokeFile)) lines[f] = allLines(readFileSync(join(repo, f), "utf8"));
  return lines;
}

/** 1 … the number of lines of `text`. */
const allLines = (text) => Array.from({ length: text.split("\n").length }, (_, i) => i + 1);

/** The lines of a check module (smoke/*.mjs) that are its frame, not code: what comes before its first declaration
 *  (comments, imports) and its export list at the end. A wrong import fails every check that runs, picked or not. */
function frameLines(text) {
  const lines = text.split("\n");
  const first = lines.findIndex((l) => /^(?:async )?function\*? \w+\(|^(?:const|let|class) /.test(l));
  const exp = lines.findLastIndex((l) => /^export \{/.test(l));
  const out = new Set();
  lines.forEach((_, i) => { if ((first >= 0 && i < first) || (exp >= 0 && i >= exp)) out.add(i + 1); });
  return out;
}

/** The changed lines of the smoke's files (`lines`: path -> lines, or app-smoke.mjs's) that no check and no helper of a
 *  check holds (constants, the runner): they touch every check. Returns [{ file, line }]. */
export function uncoveredSmokeLines(smoke, lines) {
  const files = smokeFiles(smoke), fns = smokeFunctions(smoke), texts = checkTexts(smoke);
  const covered = new Set([...texts.keys(), ...[...texts.values()].flatMap((t) => t.helpers)]);
  const out = [];
  for (const [file, list] of Object.entries(Array.isArray(lines) ? { [SMOKE]: lines } : lines)) {
    const frame = file === SMOKE || files[file] === undefined ? new Set() : frameLines(files[file]);
    const mine = [...fns.values()].filter((x) => x.file === file);
    for (const line of list) {
      if (frame.has(line)) continue;
      const f = mine.find((x) => line >= x.start && line <= x.end);
      if (!f || !covered.has(f.name)) out.push({ file, line });
    }
  }
  return out;
}

/** The smoke's files in this checkout: app-smoke.mjs and its check modules, path -> text. */
export function smokeSources() {
  const out = { [SMOKE]: readFileSync(join(repo, SMOKE), "utf8") };
  const dir = join(repo, SMOKE_DIR);
  if (existsSync(dir)) for (const n of readdirSync(dir).sort()) if (n.endsWith(".mjs")) out[`${SMOKE_DIR}/${n}`] = readFileSync(join(dir, n), "utf8");
  return out;
}

/** pickChecks over this checkout's app/src and the smoke's files; `smoke` in what it returns: those files. */
export function pickInCheckout(changed, smokeLines) {
  const builtin = join(app, "src", "builtin");
  const manifests = {};
  for (const e of readdirSync(builtin)) {
    const m = join(builtin, e, "extension.json");
    if (existsSync(m)) manifests[e] = JSON.parse(readFileSync(m, "utf8"));
  }
  const smoke = smokeSources();
  return { ...pickChecks({ changed, sources: listFiles(join(app, "src")), manifests, smoke, smokeLines }), smoke, all: checkNames(smoke) };
}

/** What changed since `base`'s merge base, committed or not (untracked files too), and the smoke files' changed lines. */
function changedSince(base) {
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  const mb = git("merge-base", base, "HEAD").trim();
  const files = new Set([...git("diff", "--name-only", mb).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean));
  return { files: [...files], lines: smokeLinesSince(mb) };
}

// Run as the command (not when bundled into a test, where import.meta.url is the test file's).
if (/(^|[\\/])smoke-pick\.mjs$/.test(process.argv[1] ?? "") && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const run = args.includes("--run"), noBuild = args.includes("--no-build");
  const fi = args.indexOf("--files");
  let changed, smokeLines;
  if (fi >= 0) {
    changed = args.slice(fi + 1).filter((a) => !a.startsWith("--"));
    smokeLines = Object.fromEntries(changed.filter((f) => isSmokeFile(f) && existsSync(join(repo, f))).map((f) => [f, allLines(readFileSync(join(repo, f), "utf8"))]));
  } else {
    const base = args.find((a) => !a.startsWith("--")) ?? "dev";
    ({ files: changed, lines: smokeLines } = changedSince(base));
  }
  const r = pickInCheckout(changed, smokeLines);
  for (const b of r.broad) console.log(`broad: ${b}`);
  for (const c of r.checks) console.log(`${c}: ${r.why[c].slice(0, 3).join("; ")}${r.why[c].length > 3 ? ` (+${r.why[c].length - 3})` : ""}`);
  if (!r.checks.length) console.log("no check touches this change");
  const cmd = `node scripts/app-smoke.mjs --only=${r.checks.join(",")}${noBuild ? " --no-build" : ""}`;
  console.log(r.broad.length ? `\n${r.checks.length} checks; the change is broad: run the whole smoke or the gate to be sure` : `\n${r.checks.length} checks`);
  if (r.checks.length) console.log(cmd);
  if (run && r.checks.length) process.exit(spawnSync(process.execPath, ["scripts/app-smoke.mjs", `--only=${r.checks.join(",")}`, ...(noBuild ? ["--no-build"] : [])], { cwd: app, stdio: "inherit" }).status ?? 1);
}
