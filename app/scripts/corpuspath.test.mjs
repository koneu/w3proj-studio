// tests/corpuspath.mjs: which maps the gate reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoPath } from "../src/lib/testhelpers/testutil";
import { CORPUS_COPY, corpusPath } from "../../tests/corpuspath.mjs";

const own = join("main", "smoketest_maps");
const at = (env, there, platform = "linux") => corpusPath("main", { env, exists: (p) => there && p === CORPUS_COPY, platform });

test("the corpus: W3PROJ_CORPUS first, then the runner's copy where there is one, then smoketest_maps", () => {
  assert.equal(at({ W3PROJ_CORPUS: "maps" }, true), "maps");
  assert.equal(at({ W3PROJ_CORPUS: "" }, true), "", "set to nothing is no corpus, not the default");
  assert.equal(at({}, true), CORPUS_COPY);
  assert.equal(at({}, false), own);
  assert.equal(at({}, true, "win32"), own);
});

test("the copy is looked for where setup-runner-user.sh puts it", () => {
  const script = readFileSync(repoPath("scripts", "setup-runner-user.sh"), "utf8");
  assert.ok(script.includes(`COPY_TO="${CORPUS_COPY}"`));
});
