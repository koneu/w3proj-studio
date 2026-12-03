import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { classify, completedState, diffSince, fullDue, nextState, plan, readState, smokeChoice, writeState, FULL_EVERY_RUNS, SMOKE_MODULE } from "../../tests/gate-diff.mjs";

const found = (...files) => ({ found: true, base: "dev", mergeBase: "abc", files });
const fresh = { at: new Date().toISOString(), sinceFull: 0 };

test("a Rust change selects the corpus steps and the whole smoke; a UI-only change selects neither (control)", () => {
  for (const f of ["crates/cli/src/main.rs", "app/src-tauri/src/lib.rs", "Cargo.lock", "app/src/lib/formats/wts.ts", "app/src/headless/rebuild.ts", "tests/corpus-baseline.tsv", "tests/gate.mjs"]) {
    assert.equal(plan({ diff: found(f) }).corpus, true, f);
  }
  const ui = plan({ diff: found("app/src/builtin/minimap/panel.ts", "docs/x.md", "app/scripts/foo.test.mjs") });
  assert.equal(ui.corpus, false);
  assert.equal(ui.smoke, "pick");
  assert.deepEqual(ui.smokePick, ["app/src/builtin/minimap/panel.ts"]);
  assert.equal(plan({ diff: found("crates/cli/src/main.rs") }).smoke, "full");
});

test("docs, tests and other scripts select nothing; unknown paths run the whole smoke", () => {
  const p = plan({ diff: found("TESTING.md", "docs/a/b.png", "app/scripts/we-drive.mjs", "app/scripts/x.test.mjs", "app/src/builtin/a/a.test.ts", "tests/we-compare/s.json") });
  assert.deepEqual([p.corpus, p.smoke], [false, "none"]);
  const u = plan({ diff: found("some/new/thing.bin") });
  assert.equal(u.smoke, "full");
  assert.equal(u.corpus, false);
  assert.equal(plan({ diff: found("app/package.json") }).smoke, "full");
  assert.equal(plan({ diff: found("app/scripts/webdriver.mjs") }).smoke, "full");
  assert.equal(plan({ diff: found("app/src/styles.css") }).smoke, "full");
  assert.equal(classify(["app/scripts/app-smoke.mjs"]).smokePick.length, 1);
  // Its check modules are picked by their changed lines too; a file deeper down is no check module.
  assert.deepEqual(classify(["app/scripts/smoke/terrain.mjs"]), { corpus: [], smokeFull: [], smokePick: ["app/scripts/smoke/terrain.mjs"] });
  assert.equal(classify(["app/scripts/smoke/x/y.mjs"]).smokeFull.length, 1);
});

test("every module app-smoke.mjs loads, itself or through another, makes the smoke run whole (its check modules: picked)", () => {
  // The tests run bundled elsewhere: the checkout is found from where the run started, walking up.
  let repo = process.cwd();
  while (!existsSync(join(repo, "app", "scripts", "app-smoke.mjs")) && dirname(repo) !== repo) repo = dirname(repo);
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of readFileSync(file, "utf8").matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?from\s+"(\.{1,2}\/[^"]+)"|\bimport\("(\.{1,2}\/[^"]+)"\)/g)) {
      visit(resolve(dirname(file), m[1] ?? m[2]));
    }
  };
  visit(join(repo, "app", "scripts", "app-smoke.mjs"));
  const modules = [...seen].map((f) => relative(repo, f).replaceAll("\\", "/")).filter((f) => f !== "app/scripts/app-smoke.mjs");
  assert.ok(modules.includes("app/scripts/cdp.mjs") && modules.includes("tests/gate-lib.mjs"), `the imports weren't found: ${modules}`);
  // The check modules (smoke/*.mjs) are smoke-pick's to judge, line by line, like app-smoke.mjs; all the rest runs it whole.
  const checkModules = modules.filter((f) => SMOKE_MODULE.test(f));
  assert.ok(checkModules.length >= 5, `the check modules weren't followed: ${modules}`);
  assert.deepEqual(checkModules.filter((f) => classify([f]).smokePick.length !== 1), []);
  assert.deepEqual(modules.filter((f) => !SMOKE_MODULE.test(f) && classify([f]).smokeFull.length === 0), []);
});

test("a full run is forced by --full, an empty diff, no base, and by a due full run", () => {
  assert.equal(plan({ diff: found("docs/x.md"), full: true }).full, "--full");
  assert.equal(plan({ diff: found() }).full, "the diff is empty");
  assert.equal(plan({ diff: { found: false, files: [] } }).full, "no base found");
  const due = plan({ diff: found("docs/x.md"), due: "old" });
  assert.deepEqual([due.full, due.corpus, due.smoke], ["old", true, "full"]);
  assert.equal(plan({ diff: found("docs/x.md"), due: null }).full, null);
});

test("fullDue: no record, more than 5 runs, or more than 24 h", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const at = (h) => new Date(now - h * 3600000).toISOString();
  assert.match(fullDue(null, now), /no full/);
  assert.match(fullDue({ at: "junk", sinceFull: 0 }, now), /no full/);
  assert.equal(fullDue({ at: at(1), sinceFull: 0 }, now), null);
  assert.equal(fullDue({ at: at(1), sinceFull: FULL_EVERY_RUNS }, now), null);
  assert.match(fullDue({ at: at(1), sinceFull: FULL_EVERY_RUNS + 1 }, now), /6 batch runs/);
  assert.match(fullDue({ at: at(25), sinceFull: 0 }, now), /25 h old/);
  assert.match(fullDue({ at: at(1) }, now), /batch runs/); // a count that isn't one counts as too many
});

test("nextState: a passed full run restarts the clock, a selected one or a failed full one counts", () => {
  const t = "2026-11-29T12:00:00.000Z";
  let s = nextState(null, { kind: "selected", passed: true, sha: "a", at: t });
  assert.equal(s.sinceFull, 1);
  assert.match(fullDue(s, Date.parse(t)), /no full/); // there was never a full one
  s = nextState(s, { kind: "full", passed: false, sha: "a", at: t });
  assert.equal(s.at, undefined);
  s = nextState(s, { kind: "full", passed: true, sha: "b", at: t });
  assert.deepEqual([s.sinceFull, s.sha, s.at], [0, "b", t]);
  s = nextState(s, { kind: "selected", passed: true, sha: "c", at: "2026-11-29T13:00:00.000Z" });
  assert.deepEqual([s.sinceFull, s.sha, s.at], [1, "b", t]);
  assert.deepEqual(s.runs.map((r) => r.kind), ["selected", "full", "full", "selected"]);
  assert.equal(s.runs.length, 4);
  for (let i = 0; i < 40; i++) s = nextState(s, { kind: "selected", passed: true, at: t });
  assert.equal(s.runs.length, 30);
});

test("smokeChoice: broad or uncovered picks run the whole smoke", () => {
  const p = plan({ diff: found("app/src/builtin/a/a.ts"), due: null });
  assert.deepEqual(smokeChoice(p, { checks: ["x"], broad: [] }), { mode: "pick", checks: ["x"], why: [] });
  assert.equal(smokeChoice(p, { checks: ["x"], broad: ["w: 9 of 10"] }).mode, "full");
  assert.equal(smokeChoice(p, { checks: ["x"], broad: [] }, ["line 5 is in no check"]).mode, "full");
  assert.equal(smokeChoice(p, { checks: [], broad: [] }).mode, "none");
});

test("diffSince on a real repository: committed and uncommitted changes, an unknown base", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-diff-"));
  try {
    const git = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    git("init", "-q", "-b", "dev");
    writeFileSync(join(dir, "a.txt"), "1");
    git("add", "."); git("commit", "-qm", "one");
    git("checkout", "-qb", "work");
    mkdirSync(join(dir, "crates"));
    writeFileSync(join(dir, "crates", "x.rs"), "x");
    git("add", "."); git("commit", "-qm", "two");
    writeFileSync(join(dir, "a.txt"), "2"); // uncommitted
    writeFileSync(join(dir, "new.txt"), "n"); // untracked
    const d = diffSince(dir, "dev");
    assert.deepEqual([d.found, d.files], [true, ["a.txt", "crates/x.rs", "new.txt"]]);
    assert.equal(plan({ diff: d }).corpus, true);
    assert.equal(diffSince(dir, "no-such-ref").found, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the state file: missing or damaged reads as none, a write replaces it whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-diff-state-"));
  try {
    const file = join(dir, "sub", "state.json");
    assert.equal(readState(file), null);
    writeState(file, fresh);
    assert.deepEqual(readState(file), fresh);
    writeFileSync(file, "{ not json");
    assert.equal(readState(file), null);
    assert.equal(readFileSync(file, "utf8"), "{ not json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("completedState: a full run made whole by --failed restarts the clock; a selected one changes nothing", () => {
  const t = "2026-11-29T12:00:00.000Z", later = "2026-11-29T13:00:00.000Z";
  let s = nextState(null, { kind: "full", passed: false, sha: "a", at: t });
  assert.match(fullDue(s, Date.parse(t)), /no full/);
  const same = completedState(s, { kind: "selected", sha: "b", at: later });
  assert.equal(same, s); // control: a selected run's rerun doesn't count as full
  s = completedState(s, { kind: "full", sha: "b", at: later });
  assert.deepEqual([s.sinceFull, s.sha, s.at, s.runs.at(-1).passed], [0, "b", later, true]);
  assert.equal(fullDue(s, Date.parse(later)), null);
});

test("classify: view-only lib files and the World Editor spec generators don't ask for the corpus steps", () => {
  const c = classify(["app/src/lib/model/renderer.ts", "app/src/lib/terrain/cameras.test.ts", "tests/fixtures/we-specs/make-pools.mjs", "tests/fixtures/we-compare/make-random-group-input.mjs"]);
  assert.deepEqual(c.corpus, []);
  assert.deepEqual(c.smokeFull, []);
  // control: a parser next to them still does
  assert.equal(classify(["app/src/lib/model/mdx.ts"]).corpus.length, 1);
  assert.equal(classify(["app/src/lib/terrain/w3e.ts"]).corpus.length, 1);
});
