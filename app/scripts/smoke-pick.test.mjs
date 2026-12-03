import test from "node:test";
import assert from "node:assert/strict";
import { checkNames, checkTexts, extensionNames, isSmokeFile, pickChecks, topFunctions, uncoveredSmokeLines } from "./smoke-pick.mjs";

// A made-up app-smoke.mjs: two checks, a helper one of them calls, the --only map.
const SMOKE = [
  "async function helper(page) {", "  await tool(\"set_ramp\");", "}",
  "async function rampCheck(page, found) {", "  await helper(page);", "}",
  "async function otherCheck(page, found) {", "  await tool(\"list_problems\");", "}",
  "async function run() {", "      const onlyChecks = {", "        otherCheck,", "        rampCheck,", "      };", "}",
].join("\n");

test("app-smoke.mjs's checks, their code and the helpers they call", () => {
  assert.deepEqual(checkNames(SMOKE), ["otherCheck", "rampCheck"]);
  const f = topFunctions(SMOKE);
  assert.deepEqual([f.get("helper").start, f.get("helper").end], [1, 3]);
  assert.deepEqual(checkTexts(SMOKE).get("rampCheck").helpers, ["helper"]);
});

test("an extension's names: commands, tools, views, services; short words left out", () => {
  const names = extensionNames({ id: "w3.ramp", contributes: { commands: [{ id: "w3.ramp.build" }], mcpTools: [{ name: "set_ramp" }], views: [{ id: "ramp" }] } });
  assert.deepEqual(names, ["w3.ramp", "w3.ramp.build", "set_ramp"]);
});

test("a change leads to the checks that say what the changed code serves", () => {
  const manifests = { ramp: { id: "w3.ramp", contributes: { mcpTools: [{ name: "set_ramp" }] } }, problems: { id: "w3.problems", contributes: { mcpTools: [{ name: "list_problems" }] } } };
  const sources = {
    "app/src/builtin/ramp/index.ts": "import { build } from \"./build\";\nregisterTool(\"set_ramp\", () => build());\n",
    "app/src/builtin/ramp/build.ts": "export function build() {}\n",
    "app/src/builtin/problems/index.ts": "registerTool(\"list_problems\", () => 1);\n",
  };
  const r = pickChecks({ changed: ["app/src/builtin/ramp/build.ts"], sources, manifests, smoke: SMOKE });
  assert.deepEqual(r.checks, ["rampCheck"]);
  // A helper's code changed: the checks that call it.
  assert.deepEqual(pickChecks({ changed: ["app/scripts/app-smoke.mjs"], sources, manifests, smoke: SMOKE, smokeLines: [2] }).checks, ["rampCheck"]);
  // Rust: broad, no guess.
  assert.deepEqual(pickChecks({ changed: ["crates/mpq/src/write.rs"], sources, manifests, smoke: SMOKE }).broad.length, 1);
});

// The same split as the real one: the runner, the --only map and a shared helper in app-smoke.mjs, the checks in a check module.
const SPLIT = {
  "app/scripts/app-smoke.mjs": [
    "import { otherCheck, rampCheck } from \"./smoke/ramp.mjs\";",
    "async function helper(page) {", "  await tool(\"set_ramp\");", "}",
    "async function run() {", "      const onlyChecks = {", "        otherCheck,", "        rampCheck,", "      };", "}",
  ].join("\n"),
  "app/scripts/smoke/ramp.mjs": [
    "// The ramp's checks.", "import { helper } from \"../app-smoke.mjs\";", "",
    "const RAMPS = 3;", "async function rampCheck(page, found) {", "  await helper(page);", "}",
    "async function otherCheck(page, found) {", "  await tool(\"list_problems\");", "}", "",
    "export { otherCheck, rampCheck };",
  ].join("\n"),
};

test("the checks of a check module: picked by its changed lines; its imports and exports touch no check, its constants all", () => {
  assert.deepEqual(checkNames(SPLIT), ["otherCheck", "rampCheck"]);
  assert.deepEqual(checkTexts(SPLIT).get("rampCheck").helpers, ["helper"]);
  const pick = (smokeLines) => pickChecks({ changed: Object.keys(smokeLines), sources: {}, manifests: {}, smoke: SPLIT, smokeLines }).checks;
  assert.deepEqual(pick({ "app/scripts/smoke/ramp.mjs": [9] }), ["otherCheck"]);
  // The shared helper in app-smoke.mjs changed: the module's check that calls it (control: same line numbers, other file).
  assert.deepEqual(pick({ "app/scripts/app-smoke.mjs": [3] }), ["rampCheck"]);
  assert.deepEqual(pick({ "app/scripts/smoke/ramp.mjs": [3] }), []);
  // Not in any check: the module's constant (every check then); not its comment, import or export lines.
  const module = "app/scripts/smoke/ramp.mjs";
  assert.deepEqual(uncoveredSmokeLines(SPLIT, { [module]: [1, 2, 4, 6, 12] }), [{ file: module, line: 4 }]);
  assert.deepEqual(uncoveredSmokeLines(SPLIT, { "app/scripts/app-smoke.mjs": [1, 6] }).map((x) => x.line), [1, 6]);
  assert.equal(isSmokeFile(module), true);
  assert.equal(isSmokeFile("app/scripts/smoke-pick.mjs"), false);
});
