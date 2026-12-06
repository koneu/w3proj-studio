// check-scripts.mjs: the repository's scripts as they are pass (the control), and broken copies of app-smoke.mjs fail it
// the ways merges broke it: a syntax error, a check the full run calls that --only doesn't name, and the other way round.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchDir } from "../../tests/scratch.mjs";
import { repoPath } from "../src/lib/testhelpers/testutil";
import { checkScripts, generatorProblems, readmeProblems, scriptFiles, smokeChecks, smokeListProblems, smokeModules, smokeRunProblems, swallowedReadProblems, syntaxProblems } from "./check-scripts.mjs";

// The repository's root, found from the working directory up.
const repo = dirname(dirname(repoPath("tests", "gate.mjs")));
const smokePath = join(repo, "app", "scripts", "app-smoke.mjs");
const smoke = readFileSync(smokePath, "utf8");
// Its check modules (app/scripts/smoke/*.mjs), and the one that declares viewModes, the check the copies below break.
const modules = smokeModules(repo);
const viewModesFile = Object.keys(modules).find((f) => modules[f].includes("async function viewModes("));

test("the scripts as they are load, and app-smoke's two lists agree", async () => {
  const files = scriptFiles(repo);
  for (const f of ["app/scripts/app-smoke.mjs", "app/scripts/script-check/run.mjs", "tests/gate.mjs"]) assert.ok(files.includes(join(repo, ...f.split("/"))), f);
  assert.ok(!files.some((f) => f.includes("fixtures")), "tests/fixtures are left out");
  const { problems } = await checkScripts(repo);
  assert.deepEqual(problems, []);
  const checks = smokeChecks(smoke, modules);
  assert.ok(checks.only.length >= 30 && checks.run.length >= 30, `${checks.only.length} in --only, ${checks.run.length} in the run`);
  assert.ok(checks.run.includes("heightsPreserve") && checks.run.includes("newMaps"));
  assert.ok(Object.keys(modules).length >= 5 && viewModesFile, `the check modules weren't found: ${Object.keys(modules)}`);
  for (const f of Object.keys(modules)) assert.ok(files.includes(join(repo, ...f.split("/"))), f);
});

test("a broken copy of a check module doesn't load", async (t) => {
  const dir = scratchDir("w3proj-check-scripts-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const good = join(dir, "good.mjs"), broken = join(dir, "broken.mjs");
  const text = modules[viewModesFile];
  writeFileSync(good, text);
  // What the bad merge left: a function's closing brace gone.
  const at = text.indexOf("\n}\n", text.indexOf("async function viewModes"));
  writeFileSync(broken, text.slice(0, at) + text.slice(at + 2));
  const problems = await syntaxProblems([good, broken]);
  assert.deepEqual(problems.map((p) => p.file), [broken]);
  assert.match(problems[0].message, /SyntaxError/);
});

test("the --only map and the full run must name the same checks", () => {
  assert.deepEqual(smokeListProblems(smoke, modules), []);
  // A check added to the full run only.
  const runOnly = smoke.replace("  [viewModes, ", "  [brandNew, \"brand new\"],\n  [viewModes, ") + "\nasync function brandNew() {}\n";
  assert.notEqual(runOnly, smoke);
  assert.match(smokeListProblems(runOnly, modules).join("\n"), /--only can't run.*brandNew/);
  // One taken out of the --only map.
  const map = /const onlyChecks = \{[\s\S]*?\};/.exec(smoke)[0];
  const lessOnly = smoke.replace(map, map.replace(" viewModes,", ""));
  assert.notEqual(lessOnly, smoke);
  assert.match(smokeListProblems(lessOnly, modules).join("\n"), /--only can't run.*viewModes/);
  // One taken out of the full run.
  const lessRun = smoke.replace(/\n  \[viewModes, [^\n]*/, "");
  assert.notEqual(lessRun, smoke);
  assert.match(smokeListProblems(lessRun, modules).join("\n"), /the full run doesn't call: viewModes/);
  // One named in both but declared nowhere: renamed in its module, and without the modules.
  const undeclared = { ...modules, [viewModesFile]: modules[viewModesFile].replace("async function viewModes(", "async function viewModesRenamed(") };
  assert.match(smokeListProblems(smoke, undeclared).join("\n"), /not declared as functions: viewModes/);
  assert.match(smokeListProblems(smoke).join("\n"), /not declared as functions: .*viewModes/);
  // Declared in its module but no longer imported by app-smoke.mjs: the run would stop at the name.
  const notImported = smoke.replace(/(import \{[^}]*)\bviewModes, |(import \{[^}]*), viewModes\b/, (m, a, b) => a ?? b);
  assert.notEqual(notImported, smoke);
  assert.match(smokeListProblems(notImported, modules).join("\n"), /checks of smoke\/\*\.mjs it doesn't import: viewModes/);
  // Two checks on one line, and one out of alphabetical order: both said (parallel branches then conflict on the line).
  const crowded = smoke.replace(map, map.replace("        cameraEditing,\n", "").replace("        byHand,", "        byHand, cameraEditing,"));
  assert.notEqual(crowded, smoke);
  assert.match(smokeListProblems(crowded, modules).join("\n"), /one check per line; split: byHand, cameraEditing,/);
  const unsorted = smoke.replace(map, map.replace("        viewModes,\n", "").replace("        byHand,", "        viewModes,\n        byHand,"));
  assert.notEqual(unsorted, smoke);
  assert.match(smokeListProblems(unsorted, modules).join("\n"), /alphabetical order; byHand comes before viewModes/);
  // One in the full run's list twice: it would run twice.
  const twice = smoke.replace("  [viewModes, ", "  [byHand, \"again\"],\n  [viewModes, ");
  assert.match(smokeListProblems(twice, modules).join("\n"), /named twice in the full run's list: byHand/);
  // The list gone (renamed), or the map: said so, not passed.
  assert.match(smokeListProblems(smoke.replace("const CHECKS = [", "const LIST = ["), modules).join("\n"), /full run's list .* wasn't found/);
  // The same files as a Windows checkout has them (CRLF line ends): the list, the map and the imports are found alike.
  const crlf = (t) => t.replace(/\r?\n/g, "\r\n");
  assert.deepEqual(smokeListProblems(crlf(smoke), Object.fromEntries(Object.entries(modules).map(([f, t]) => [f, crlf(t)]))), []);
  assert.match(smokeListProblems(smoke.replace("const onlyChecks = {", "const checks = {"), modules).join("\n"), /wasn't found/);
});

test("a generator that names war3map.wtg.json or war3map.wct.txt is a problem", () => {
  assert.deepEqual(generatorProblems({ "make-ok.mjs": 'join(map, "triggers")' }), []);
  const p = generatorProblems({ "make-a.mjs": 'join(map, "war3map.wtg.json")', "make-b.mjs": "// war3map.wct.txt and war3map.wtg.json" });
  assert.equal(p.length, 3);
  assert.ok(p[0].startsWith("make-a.mjs: names war3map.wtg.json"));
});

test("a function of app-smoke.mjs that calls run( without a local run is a problem", () => {
  // The real file passes (the control), and takes the real local runs away: each function that declares one then fails.
  assert.deepEqual(smokeRunProblems(smoke), []);
  const stripped = smoke.replace("  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)})`);", "");
  assert.notEqual(stripped, smoke);
  assert.match(smokeRunProblems(stripped).join("\n"), /calls run\( but declares no run/);
  const bad = "async function check(page) {\n  await run(\"x\");\n}\nasync function run() {}\nawait run();\n";
  assert.equal(smokeRunProblems(bad).length, 1);
  assert.match(smokeRunProblems(bad)[0], /^app-smoke\.mjs:2: check\(\)/);
  // The check modules import that run: theirs pass as they are, and a bad one is named by its file.
  for (const [f, text] of Object.entries(modules)) assert.deepEqual(smokeRunProblems(text, f), [], f);
  assert.match(smokeRunProblems(bad, "smoke/x.mjs")[0], /^smoke\/x\.mjs:2: check\(\)/);
  // Declared locally in any way, named only in a string or comment, a method, or marked: all fine.
  for (const ok of [
    "async function c(page) {\n  const run = (id) => id;\n  await run(1);\n}",
    "async function c(page, run) {\n  await run(1);\n}",
    "async function c(page) {\n  const { run } = k;\n  await run(1);\n}",
    "async function c(page) {\n  await k.run(1); // run(2)\n  const s = \"run(3)\", t = `run(4) ${k.run(5)}`;\n}",
    "async function c(page) {\n  await run(1); // top-level run\n}",
  ]) assert.deepEqual(smokeRunProblems(ok), [], ok);
  assert.equal(smokeRunProblems("async function c(page) {\n  const t = `${run(1)}`;\n}").length, 1);
});

test("a built-in extension folder without a README.md is a problem", () => {
  // The repository passes (the control); a copy of its builtin folder names with one README missing fails.
  assert.deepEqual(readmeProblems(repo), []);
  const fake = scratchDir("readme-problems");
  const dir = join(fake, "app", "src", "builtin");
  mkdirSync(join(dir, "has"), { recursive: true });
  mkdirSync(join(dir, "lacks"), { recursive: true });
  writeFileSync(join(dir, "has", "README.md"), "x");
  assert.deepEqual(readmeProblems(fake).map((p) => p.split(":")[0]), ["app/src/builtin/lacks"]);
  rmSync(fake, { recursive: true, force: true });
});

test("a read that turns an unreadable file into 'none' is flagged, a missing-only one and a listed one are not", () => {
  const bad = { "builtin/x/index.ts": 'const t = await w3.workspace.readText(`map/${f}`).catch(() => null);' };
  assert.equal(swallowedReadProblems(bad).length, 1);
  assert.equal(swallowedReadProblems({ "builtin/x/index.ts": 'const t = await ws.readBytes(p).catch(() => "");' }).length, 1);
  assert.deepEqual(swallowedReadProblems({ "builtin/x/index.ts": "const t = await orNullIfMissing(w3.workspace.readText(p));" }), []);
  assert.deepEqual(swallowedReadProblems({ "builtin/x/index.ts": "const t = await w3.game.readText(p).catch(() => null);" }), [], "game files are display data");
  assert.deepEqual(swallowedReadProblems({ "builtin/x/index.test.ts": bad["builtin/x/index.ts"] }), [], "tests are not looked at");
  assert.deepEqual(swallowedReadProblems({ "builtin/vjass/run.ts": 'await io.readText(joinPath(dir, "logs/currentmapscript.j")).catch(() => null)' }), [], "a listed site");
});
