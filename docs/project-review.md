# Project review, 2026-12-21

Reviewed at `f348d01b` (branch `mcp-feedback`). Partial: see "What was covered" for what was not read.

The review itself changed no code. Tick a finding when it is fixed or decided against (say which, and the commit).

**Severity**: *high* = loses data or breaks a main function; *medium* = users meet it, or it hides regressions;
*low* = rare, narrow or cosmetic.
**Evidence**: *reproduced* = seen happening; *by code* = follows from the code, not run; *plausible* = depends on
something not checked.

## Findings

### High

- [x] **R11. After a merge, "Update References" before "Take Incoming" points the map at the wrong string or object.** (reproduced)
  - Where: [mergedriver.rs:268](../crates/backend/src/mergedriver.rs#L268), [side.rs](../crates/w3proj/src/merge/side.rs) (`settle`), [mergedriver.ts](../app/src/builtin/source-control/mergedriver.ts) (`entryProblem`)
  - Setup: both branches add string 2 with different texts, so the incoming one becomes string 3. Both also change the
    map name, and the incoming name is `TRIGSTR_2`.
  - What happens: Update References finds no `TRIGSTR_2` in the file, because the conflict still holds this branch's
    name, so it counts string 2 as done and forgets the renumbering. Take Incoming then writes the recorded
    `TRIGSTR_2`, which is now this branch's string. The map name shows the other text, and the tool says
    "no merge conflicts are open".
  - Control: in the other order the name correctly becomes `TRIGSTR_3`. Only strings were run; placed units, doodads
    and regions use the same code.
  - Fixed: Update References leaves a file whose open conflicts may bring the old number in, says to settle them first,
    and keeps the renumbering listed so it can be run again. The new test covers strings; it failed before the fix.

- [x] **R14. A failed save of regions, cameras or pathing overrides is treated as saved.** (by code)
  - Where: [saveflow.ts:367-378](../app/src/builtin/terrain-viewer/saveflow.ts#L367-L378), [savemark.ts](../app/src/builtin/terrain-viewer/savemark.ts) (`saveSnapshot`)
  - What happens: the terrain save writes the map files and marks the tab saved. Only then does it save the Regions,
    Cameras and Pathing tools' files. If one of those writes fails (file locked, disk full, rejected content), an error
    message appears, but the tab stays marked as saved and the save counts as successful. Closing the tab asks
    nothing; choosing Save in the close question closes it straight after the failure. The edits are lost.
  - Fixed: the save fails and the tab stays unsaved until a later save succeeds, also after undo and redo. The other
    tools' files are still saved. Tested at the level of the save helper, not by a failing save in the running app.

### Medium

- [x] **R1. The web demo shows "Automatic checkpoint failed", and that can fail the gate.** (reproduced)
  - Where: [index.ts:18](../app/src/builtin/checkpoints/index.ts#L18), [index.ts:383](../app/src/builtin/checkpoints/index.ts#L383), [checkpoints.ts:99](../app/src/builtin/checkpoints/checkpoints.ts#L99)
  - What happens: a project without checkpoints is due for one at once. The first check runs 20 s after start, calls
    `project_pack`, and the demo refuses that call. A visitor who stays about 20 s gets a warning that stays.
  - Gate: `demo-check.mjs` fails on any "needs the desktop app" message, so the result depends on whether the check
    takes longer than 20 s on that machine. It failed here.
  - Fixed: automatic checkpoints are off in the demo. Checked by letting the demo check wait 25 s: it failed before
    the change and passes after it.

- [x] **R2. A project that can't be packed gets a new sticky warning and a full pack attempt every 20 s.** (by code)
  - Where: [index.ts:137-160](../app/src/builtin/checkpoints/index.ts#L137-L160), [notifications.ts:79-80](../app/src/workbench/notifications.ts#L79-L80)
  - What happens: after a failure the checkpoint is still due, so the next poll tries again. The warning has a button,
    and messages with buttons never time out, so about three a minute pile up until the user mutes them.
  - Fix: keep one warning open at a time, and wait the normal checkpoint interval after a failure. The code comment
    says repeating the message is deliberate; the pile-up and the missing wait are the problem.
  - Fixed: one warning at a time, and the next try waits the checkpoint interval.

- [x] **R3. CI skips the tests for shipped guides and schemas.** (by code)
  - Where: [ci.yml:36](../.github/workflows/ci.yml#L36)
  - What happens: every `*.md` and everything in `docs/` counts as documentation. The MCP guides
    (`app/src/builtin/mcp-server/guides/*.md`) are built into the app and tested by `guides.test.ts`, and
    `docs/schemas/*.json` is tested by `schemas.test.ts`. A change to only those files runs neither test.
  - Fix: count those two folders as code.
  - Fixed: `docs/schemas/`, the MCP guides and a crate's test files count as code. The rule was tried locally on sample
    file lists, not in a CI run.

- [x] **R4. `fs_copy` writes straight onto the target.** (by code)
  - Where: [fs.rs:230](../app/src-tauri/src/commands/fs.rs#L230)
  - What happens: other project writes go through a temporary file; this one uses `std::fs::copy`. If it fails partway
    (disk full, drive removed), an existing target is left cut short. Checkpoint restore
    ([index.ts:171](../app/src/builtin/checkpoints/index.ts#L171)), sound replacement, imports and exports use it.
  - Same file as source and target: on Windows the copy fails and the file is unharmed (tested). On Linux the Rust
    documentation warns that the file is likely to be truncated (not tested).
  - Fix: copy through `w3proj::atomic`, and refuse when both paths are the same file.
  - Fixed: `atomic::copy` does it in one step and refuses a file copied onto itself.

- [x] **R5. A refused settings change stays active in memory.** (by code)
  - Where: [workspace.ts:789](../app/src/workbench/workspace.ts#L789)
  - What happens: `SettingsService.set` changes the value in memory, then writes. If the user declines the
    "allow this program" question, the write is refused but the value isn't put back. The settings page shows the
    refused value, and each later settings change asks again and is not saved if declined again.
  - Not a security hole: the backend reads program paths from disk.
  - Fix: put the old value back when the write fails.
  - Fixed: a failed write puts the file's value back.

- [x] **R12. An aborted merge leaves its conflicts listed, and settling one still changes the file.** (reproduced)
  - Where: [side.rs](../crates/w3proj/src/merge/side.rs) (`entries`, `settle`)
  - What happens: `git merge --abort` doesn't remove `build/merge-conflicts.json`. The conflicts are still reported, and
    taking the incoming side writes the abandoned branch's value into a clean working tree.
  - Fix: record the merge the entries belong to (`MERGE_HEAD` or its equivalents), and drop or mark entries when that
    merge is no longer in progress.
  - Fixed: each record names the commit the merge began on and, for `git merge`, the merged one. Conflicts of a merge
    given up are dropped; those of a merge committed on another branch are hidden until it is checked out. In doubt
    they stay listed (records of earlier versions; an aborted cherry-pick or rebase followed by a commit before
    anything looked at the list).

- [x] **R13. A merge with two merge bases can succeed and still report a conflict.** (reproduced)
  - Where: [side.rs](../crates/w3proj/src/merge/side.rs) (`drive`)
  - What happens: when branches have merged each other before, git first merges the two bases and runs the driver for
    that too. The driver records that inner conflict. In the test git finished cleanly (exit 0), but
    `w3proj merge-conflicts` still listed one.
  - Fix: set `merge.w3proj.recursive` to `text` or `binary` in the set-up, so git doesn't use the driver for bases (both values tested).
  - Fixed: the set-up sets it to `binary`. A repository set up before needs `w3proj git-setup` (or Project: Set Up Git
    Merge) run once more.

- [x] **R15. Two Rust tests fail on a game install that isn't English, and stop the rest.** (reproduced)
  - Where: [game_data.rs:43](../crates/cli/tests/game_data.rs#L43), [game_data.rs:75](../crates/cli/tests/game_data.rs#L75)
  - What happens: the tests expect "Footman" and "Blizzard". With a German Warcraft III the tool correctly answers
    "Fußsoldat", so the gate can't pass on such a machine. Cargo stops at the first failing test file, so the test
    files after it didn't run.
  - Fixed on `mcp-feedback`: the tests read the expected names from the game's own string tables. Checked on a German
    install only.

- [x] **R16. Compiling vJASS maps sometimes fails on Windows when JassHelper runs twice at once.** (reproduced)
  - Where: [tools.rs:338-344](../crates/backend/src/tools.rs#L338-L344), [run.ts:104-106](../app/src/builtin/vjass/run.ts#L104-L106)
  - What happens: `rebuild_replace_script_of_a_vjass_map_compiles_it_and_backs_up_the_old_one` failed in 2 of 3 full
    runs of `rebuild.rs` with "JassHelper exited without writing its output or its errors, 3 times". It passed when only
    the two JassHelper tests ran. The lock that makes such programs take turns is compiled for Unix only. Two projects
    compiling at once, or the app and the command line, may meet this too. It also makes the gate unreliable.
  - Cause confirmed: alone, JassHelper wrote its output in 8 of 8 runs; two at once in 6 of 12; four at once in 2 of 12.
    The rest exited with code 0 and no output.
  - Fixed: the lock works on Windows too, per program. `rebuild.rs` then passed 4 of 4 full runs.

### Low

- [x] **R6. A batch copy or delete can continue in another project.** (by code)
  - Where: [workspace.ts:607-632](../app/src/workbench/workspace.ts#L607-L632)
  - What happens: `copyMany` and `deleteMany` look up the project folder again for each file. If another project opens
    during the loop, the remaining relative paths are copied into, or deleted from, that one. The time window is
    short, but the result is lost files.
  - Fix: take the root once, and stop when the project changes.
  - Fixed: the loop stops with an error once another project is open.

- [x] **R7. Extensions that depend on each other can hang activation.** (by code)
  - Where: [host.ts:169-211](../app/src/extensions/host.ts#L169-L211)
  - What happens: the cycle check only sees its own chain. If A needs X and B, B needs A, and both start on the same
    event, B waits for A while A waits for X; A then waits for B. Neither finishes, and whoever fired the event waits
    too. Two extensions asking for each other's service while activating (`getService`) hang the same way.
  - Reaches third-party extensions; no built-in cycle is known.
  - Fix: check the declared dependencies for cycles before activating.
  - Fixed for declared dependencies: a loop is told by the manifests before anything waits. Still open: two extensions
    that ask for each other's service while activating; the host can't tell a request that is waited for from one that isn't.

- [x] **R8. Checkpoint order depends on local time.** (by code)
  - Where: [checkpoints.ts:10-24](../app/src/builtin/checkpoints/checkpoints.ts#L10-L24)
  - What happens: names hold local time without an offset. In the hour after clocks go back, a new checkpoint sorts
    before older ones, so automatic ones pause and pruning can pick the wrong one.
  - Fix: use UTC in the name, or the file's modification time to order.
  - Fixed: new names carry the offset from UTC (`2026-10-25 02-10-00+0100`); names without one are read as local time, as
    before. An older version of Studio doesn't list or prune the new names.

- [x] **R9. MCP client setup may miss Claude Code on Windows, and loses `env` on a failed update.** (plausible)
  - Where: [mcpclients.rs:448](../app/src-tauri/src/mcpclients.rs#L448), [mcpclients.rs:484](../app/src-tauri/src/mcpclients.rs#L484)
  - What happens: `Command::new("claude")` doesn't find an npm install's `claude.cmd`, so setup falls back to editing
    `.claude.json`, which the code's own comment says a running Claude Code can overwrite. Separately, when adding the
    new entry fails, the old one is restored without its `env`.
  - Fixed: `claude.cmd` is found on PATH, and the old entry is put back with its `env` (or the message says it couldn't
    be). Tested with a stand-in `claude.cmd`, not with Claude Code itself.

- [x] **R10. An extension with an invalid `extension.json` disappears without a message.** (by code)
  - Where: [extensions.rs:37-41](../app/src-tauri/src/extensions.rs#L37-L41)
  - What happens: the scan skips it. A file saved with a UTF-8 byte order mark is also skipped, although the other
    readers in this file accept one.
  - Fix: strip the mark, and list the extension with its error.
  - Fixed: the mark is accepted, and a broken extension is listed as failed with the reason, which also goes to the log.

## Checks run

| Check | Result |
| --- | --- |
| Types, module boundaries, scripts load | passed |
| TypeScript unit tests | passed |
| UI smoke (headless) | passed |
| Web demo build and check | **failed** in the gate, 1 problem (R1, fixed since) |
| Rust tests | **failed** in the gate: 2 tests in `game_data.rs` (R15, fixed since). Run separately, the 11 test files the gate didn't reach passed, except one test in `rebuild.rs` that fails sometimes (R16) |
| Clippy | passed |

Commit gate, Windows, logs in `target/gate-logs/commit-6484/`. The batch and corpus tests were not run, and the desktop
app was not started by hand. R11 to R13 were reproduced with the debug `w3proj` and real git merges in throwaway
repositories; setting `merge.w3proj.recursive` to `text` or `binary` stopped R13 there.

## What was covered

Read, with no finding beyond those above:

- File access limits: links, `..`, `.git`, protected settings and trust files. Git argument and config filtering.
  Program launching. The MCP pipe's access and size limits. The page's content security policy.
- Archive unpacking (path escaping, link refusal), the parsers' size limits that were looked at, sync order and atomic
  writes, string table parsing and pruning.
- The per-entry merge rules themselves (R11 to R13 are about what happens around them).
- Raw HTML in the frontend: a search found one place, which uses fixed icon data.
- Editor save and conflict handling, undo history, the Object Editor's save, and the MCP edit log.
- The two newest commits, `f348d01b` and `58c67bfc`: no defect found. The end of the `pathcheck.ts` change was not read.
- CI and release workflows.

**Partly read**: `flatview.rs`, `triggers.rs`, `toolrun.rs`, `scope.rs`, `scoped.rs`, the terrain viewer (save, undo and
part of the editor), and the Object Editor.

**Not reviewed**, so no conclusion either way:

- Most of `app/src/lib`: model and texture reading, rendering, script generation and checking, terrain rules.
- Most of the terrain viewer and the other terrain tools' own logic.
- The trigger, sound, AI, campaign, map info and import editors, apart from single call sites.
- `trigger_layout`, `object_layout`, `terrain_objects` and `terrain_ids` in the Rust core, and most of the CLI.
- The test suites and smoke scripts themselves, and Linux and Proton behaviour.

Next areas worth reading: the Rust layout modules, because they rewrite user files, then script generation.
