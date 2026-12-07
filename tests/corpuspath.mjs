// Where the gate's map corpus is.
//
//   1. W3PROJ_CORPUS, if set (the CI runner's .env sets it; empty: none).
//   2. The runner's copy, on a Linux machine that has one (scripts/setup-runner-user.sh --corpus-copy).
//   3. `smoketest_maps` at the root of the main checkout.
//
// The copy comes before smoketest_maps because the app smoke test fails when the corpus changes during a run, and
// smoketest_maps is where its projects are opened in Studio. A map added there is in the copy after the next refresh.

import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where setup-runner-user.sh --corpus-copy puts the copy (its COPY_TO). */
export const CORPUS_COPY = "/srv/w3proj-gate-corpus";

/** The corpus folder; it need not exist (the steps that need it say so). `main`: the main checkout. */
export function corpusPath(main, { env = process.env, exists = existsSync, platform = process.platform } = {}) {
  if (env.W3PROJ_CORPUS !== undefined) return env.W3PROJ_CORPUS;
  return platform === "linux" && exists(CORPUS_COPY) ? CORPUS_COPY : join(main, "smoketest_maps");
}
