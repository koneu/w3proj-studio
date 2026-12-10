import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseRefusal, type CheckedLike } from "./release";

const group = (id: string, problems: CheckedLike["problems"], error?: string): CheckedLike => ({ id, title: `T ${id}`, problems, ...(error ? { error } : {}) });

test("an error-level problem stops the release and is named, warnings and infos only count", () => {
  const r = releaseRefusal({ ignored: 0, checks: [
    group("placements", [{ severity: "warning", message: "unknown type", location: "war3map.doo.json" }, { severity: "info", message: "fyi" }]),
    group("jass", [{ severity: "error", message: "undeclared x", location: "war3map.j:12" }]),
  ] });
  assert.equal(r.errors, 1);
  assert.equal(r.warnings, 1);
  assert.equal(r.infos, 1);
  assert.equal(r.first, "jass war3map.j:12: undeclared x");
  assert.equal(r.summary, "1 error, 1 warning, 1 info");
  assert.ok(r.lines.includes("error    jass  war3map.j:12: undeclared x"));
  // Control: warnings and infos alone don't stop it.
  const calm = releaseRefusal({ ignored: 2, checks: [group("placements", [{ severity: "warning", message: "w" }])] });
  assert.equal(calm.errors, 0);
  assert.equal(calm.first, "");
  assert.match(calm.summary, /0 errors, 1 warning; 2 reports ignored/);
});

test("a check that failed to run is an error, not 'no problems'", () => {
  const r = releaseRefusal({ ignored: 0, checks: [group("leaks", [], "the game's data couldn't be opened")] });
  assert.equal(r.errors, 1);
  assert.match(r.first, /^leaks T leaks: the check failed: the game's data/);
});
