import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { repoPath } from "../testhelpers/testutil";
import { autoCreateOn, clashingVariables, createVariables, missingVariableNames, usedVariableNames, variablesOf } from "./pastevars";
import type { Eca, TriggerFile, Variable } from "./wtg";

const v = (name: string, extra: Partial<Variable> = {}): Variable =>
  ({ name, type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0, parent: -1, ...extra });
const eca = (params: Eca["params"], children: Eca[] = []): Eca => ({ kind: 2, name: "SetVariable", enabled: true, params, children });
const file = (reforged: boolean, variables: Variable[]): TriggerFile => ({
  reforged, version: 7, counts: [{ count: 1, deleted: [] }, { count: 1, deleted: [] }, { count: 1, deleted: [] }, { count: 1, deleted: [] }, { count: 1, deleted: [] }, { count: 1, deleted: [] }, { count: 1, deleted: [] }] as never,
  unknown: 2, variables,
  items: reforged ? [{ type: 4, id: (3 << 24) | 0, name: "Variables", isComment: 0, expanded: 1, parent: -1 } as never] : [],
});

const lines: Eca[] = [
  eca([{ type: 1, value: "score" }, { type: 2, value: "", call: { kind: 3, name: "OperatorInt", hasParams: true, params: [{ type: 1, value: "bonus", index: { type: 1, value: "slot" } }] } }]),
  eca([{ type: 1, value: "gg_trg_Foo" }], [eca([{ type: 1, value: "Score" }])]),
];

test("used variables are found through calls, indices and children, without generated globals", () => {
  assert.deepEqual(usedVariableNames(lines), ["score", "bonus", "slot"]);
});

test("variablesOf copies what the source map has; missing compares without case", () => {
  const src = file(false, [v("score", { initialValue: "5", initialized: true }), v("bonus", { isArray: true, arraySize: 4 })]);
  const got = variablesOf(src, lines);
  assert.deepEqual(got.map((x) => x.name), ["score", "bonus"]);
  assert.notEqual(got[0], src.variables[0]);
  assert.deepEqual(missingVariableNames(file(false, [v("SCORE")]), lines), ["bonus", "slot"]);
});

test("createVariables carries type, array and initial value; Reforged files get a tree item too", () => {
  const carried = [v("score", { initialValue: "5", initialized: true }), v("bonus", { type: "real", isArray: true, arraySize: 4 })];
  const dst = file(true, []);
  const made = createVariables(dst, carried, ["score", "bonus", "slot"]);
  assert.deepEqual(made, ["score", "bonus"]);
  assert.equal(dst.variables[0].initialValue, "5");
  assert.equal(dst.variables[1].isArray, true);
  assert.equal(dst.variables[1].type, "real");
  const items = dst.items.filter((i) => i.type === 64);
  assert.equal(items.length, 2);
  assert.ok(dst.variables.every((x) => items.some((i) => i.id === x.id && i.name === x.name)));
  assert.notEqual(dst.variables[0].id, dst.variables[1].id);
  // Nothing twice, and a map that has the name keeps its own.
  assert.deepEqual(createVariables(dst, carried, ["SCORE"]), []);
  assert.equal(dst.variables.length, 2);
});

test("createVariables in an old file numbers by position; a Reforged file without category is refused whole", () => {
  const old = file(false, [v("a")]);
  createVariables(old, [v("b")], ["b"]);
  assert.equal(old.variables[1].id, 1);
  assert.equal(old.items.length, 0);
  const bare = file(true, []);
  bare.items = [];
  assert.throws(() => createVariables(bare, [v("b")], ["b"]), /category/);
  assert.equal(bare.variables.length, 0);
});

test("triggers.autoCreateVariables: declared default true, unset is on, only an explicit false is off", () => {
  const manifest = JSON.parse(readFileSync(repoPath("app", "src", "builtin", "trigger-gui", "extension.json"), "utf8")) as {
    contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
  };
  assert.equal(manifest.contributes.configuration.properties["triggers.autoCreateVariables"]?.default, true);
  assert.equal(autoCreateOn(undefined), true);
  assert.equal(autoCreateOn(true), true);
  assert.equal(autoCreateOn(false), false);
});

test("clashingVariables lists same-named variables of another type or array-ness, not equal ones or ones not carried", () => {
  const carried = [v("score"), v("bonus", { type: "real", isArray: true }), v("slot")];
  const dst = file(false, [v("SCORE", { type: "real" }), v("bonus", { type: "real", isArray: false }), v("slot")]);
  const got = clashingVariables(dst, carried, lines);
  assert.deepEqual(got, [{ name: "SCORE", have: "real", carried: "integer" }, { name: "bonus", have: "real", carried: "real array" }]);
  assert.deepEqual(clashingVariables(file(false, []), carried, lines), []);
  assert.deepEqual(clashingVariables(dst, [], lines), []);
  // Control: matching variables clash with nothing.
  assert.deepEqual(clashingVariables(file(false, carried), carried, lines), []);
});

test("a pasted line keeps the map's variable of the same name and another type or array-ness, as the World Editor does", () => {
  // Measured (we-drive, SD, branch we-behaviour-checks, 2026-12-05; make-paste-var.mjs): "Set count = 5" copied from a
  // map whose count is an integer, pasted into one whose count is a real and one whose count is an integer array. The
  // editor asked nothing and kept the map's variable and the line as copied; the real map saved (set udg_count = 5),
  // the array map's save stopped at "Trigger 'Melee Initialization' has been disabled due to errors".
  const setCount = [eca([{ type: 1, value: "count" }, { type: 3, value: "5" }])];
  const carried = [v("count")];
  for (const mine of [v("count", { type: "real" }), v("count", { isArray: true, arraySize: 2 })]) {
    const dst = file(false, [mine]);
    assert.deepEqual(missingVariableNames(dst, setCount), [], "nothing to create");
    assert.deepEqual(createVariables(dst, carried, ["count"]), []);
    assert.deepEqual(dst.variables, [mine], "the map's variable stays as it is");
    // Studio's addition: the lines are flagged and a warning names the variable.
    assert.equal(clashingVariables(dst, carried, setCount).length, 1);
  }
});
