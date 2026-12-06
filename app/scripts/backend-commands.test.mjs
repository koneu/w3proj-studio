// backend-commands.mjs: the committed src/extensions/backendcommands.ts is what the backends' lists give (the control),
// and made-up lib.rs / rebuild.rs sources are read as the generator reads them: handler entries by their last path
// segment, comments left out; the headless host's arms at the match's own indent, nested matches' arms not.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoPath } from "../src/lib/testhelpers/testutil";
import { cliCommands, generated, OUT, render, tauriCommands } from "./backend-commands.mjs";

// The repository: the folder that holds app/.
const repo = dirname(dirname(repoPath("app", "package.json")));

test("the committed BackendCommand union is what lib.rs and rebuild.rs give", () => {
  assert.equal(readFileSync(join(repo, ...OUT), "utf8").replace(/\r\n/g, "\n"), generated(repo), "run `node scripts/backend-commands.mjs` in app/");
  const text = generated(repo);
  for (const name of ["project_open", "codec_write", "terrain_merge_hook", "derived_base"]) assert.ok(text.includes(`| "${name}"`), name);
});

test("the handler list's entries are read by their last path segment, comments and attributes left out", () => {
  const lib = `fn run() {\n  let h = tauri::generate_handler![\n    scoped::project_open,\n    // commands::old_one,\n    commands::fs::fs_stat, commands::x::two_here,\n    #[cfg(debug_assertions)]\n    dev::only,\n  ]);\n}`;
  assert.deepEqual(tauriCommands(lib), ["project_open", "fs_stat", "two_here", "only"]);
  assert.throws(() => tauriCommands("fn run() {}"), /no generate_handler/);
  assert.throws(() => tauriCommands("generate_handler![ scoped::Not-A-Name ]"), /isn't a command/);
});

test("the headless host's commands are the match's own string arms, alternatives included, nested arms not", () => {
  const rebuild = [
    "pub fn answer(&self, cmd: &str) -> Result<Answer, String> {",
    "    match cmd {",
    "        \"project_open\" => one(),",
    "        \"triggers_plan\" | \"triggers_write\" => {",
    "            match mode {",
    "                \"nested_arm\" => x(),",
    "                _ => y(),",
    "            }",
    "        }",
    "        \"guarded\" if ok => z(),",
    "        other => Err(format!(\"unknown {other}\")),",
    "    }",
    "}",
    "fn later() { match s { \"after_answer\" => 1, _ => 2 } }",
  ].join("\n");
  assert.deepEqual(cliCommands(rebuild), ["project_open", "triggers_plan", "triggers_write", "guarded"]);
  assert.throws(() => cliCommands("fn other() {}"), /no fn answer/);
});

test("the union lists the app's commands, then the headless host's own; a name in neither isn't in it", () => {
  const text = render(["b_cmd", "a_cmd", "a_cmd"], ["a_cmd", "headless_only"]);
  assert.match(text, /export type AppCommand =\n {2}\| "a_cmd"\n {2}\| "b_cmd";/);
  assert.match(text, /export type HeadlessCommand =\n {2}\| "headless_only";/);
  assert.ok(!text.includes("\"unknown_cmd\""));
  assert.match(render(["a"], ["a"]), /HeadlessCommand =\n {2}never;/);
});
