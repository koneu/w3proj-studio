// One JassHelper run (run.ts) against a fake backend: how its exit code and the files it left are read, and the run
// that exited 0 having written nothing (seen through Proton with another JassHelper in the prefix, 2026-11-14) is run
// again; one app runs one at a time.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BackendCommand } from "../../extensions/api";
import { JASSHELPER_ATTEMPTS, jassHelperFlags, runJassHelper, type RunIo, type ToolResult } from "./run";

test("the map's switches reach JassHelper as the World Editor passes them: only vJass off, as --nooptimize; the settings add theirs", () => {
  // Debug mode and the optimizer on in the map: the editor's saved script has no debug lines and is inlined.
  assert.deepEqual(jassHelperFlags({ debug: true, optimizer: false, vjass: true }, {}), []);
  // vJass off: reformatted and not inlined, the optimizer on or off (tests/we-compare/jass-helper-real.json).
  assert.deepEqual(jassHelperFlags({ debug: false, optimizer: true, vjass: false }, {}), ["--nooptimize"]);
  assert.deepEqual(jassHelperFlags({ debug: false, optimizer: false, vjass: false }, {}), ["--nooptimize"]);
  assert.deepEqual(jassHelperFlags(undefined, {}), []);
  assert.deepEqual(jassHelperFlags(undefined, { debug: true, optimize: false }), ["--debug", "--nooptimize"]);
  assert.deepEqual(jassHelperFlags({ debug: false, optimizer: false, vjass: false }, { debug: true, optimize: true }), ["--debug", "--nooptimize"]);
  assert.deepEqual(jassHelperFlags({ debug: false, optimizer: false, vjass: false }, { optimize: false }), ["--nooptimize"], "once");
});

/** A backend whose tool_run "runs" one scripted outcome per call: the files it writes into its folder and its result. */
function fakeIo(runs: { files: Record<string, string>; result: ToolResult }[], trusted: () => Promise<boolean> = async () => false) {
  const files = new Map<string, string>();
  let dirs = 0, ran = 0;
  const removed: string[] = [];
  const io: RunIo = {
    async invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
      if (cmd === "tool_temp_dir") return `/tmp/tool-${++dirs}` as T;
      if (cmd === "tool_temp_remove") { removed.push(String(args.path)); return undefined as T; }
      if (cmd === "fs_exists") {
        const p = String(args.path);
        return [...files.keys()].some((f) => f === p || f.startsWith(p + "/")) as T;
      }
      if (cmd === "tool_run") {
        const run = runs[ran++];
        if (!run) throw new Error("ran too often");
        for (const [name, text] of Object.entries(run.files)) files.set(`${String(args.cwd)}/${name}`, text);
        return run.result as T;
      }
      throw new Error(cmd);
    },
    async writeText(path, text) { files.set(path, text); },
    trusted,
    async sleep() { /* no wait */ },
    async readText(path) {
      const t = files.get(path);
      if (t === undefined) throw new Error(`${path}: No such file or directory (os error 2)`);
      return t;
    },
  };
  return { io, ran: () => ran, removed, files, dirs: () => dirs };
}
const ok: ToolResult = { code: 0, stdout: "", stderr: "" };
const run = (io: RunIo) => runJassHelper(io, "jasshelper.exe", "script", "common", "blizzard", [], 60000);

test("a run that writes its output gives it, once", async () => {
  const f = fakeIo([{ files: { "output.j": "compiled", "logs/currentmapscript.j": "x" }, result: ok }]);
  assert.deepEqual(await run(f.io), { output: "compiled" });
  assert.equal(f.ran(), 1);
  assert.deepEqual(f.removed, ["/tmp/tool-1"], "its folder goes once the output is read");
});

test("a run with errors keeps its folder: the result points to it", async () => {
  const f = fakeIo([{ files: { "logs/compileerrors.txt": "Line 1: x" }, result: { ...ok, code: 1 } }]);
  const r = await run(f.io);
  assert.ok("dir" in r && r.dir === "/tmp/tool-1");
  assert.deepEqual(f.removed, []);
});

test("a run made again drops the folder of the one that did nothing, and a refused removal doesn't fail the run", async () => {
  const f = fakeIo([{ files: {}, result: ok }, { files: { "output.j": "compiled" }, result: ok }]);
  const invoke = f.io.invoke;
  f.io.invoke = async <T,>(cmd: BackendCommand, args?: Record<string, unknown>) => { if (cmd === "tool_temp_remove") { await invoke(cmd, args); throw new Error("refused"); } return invoke<T>(cmd, args); };
  assert.deepEqual(await run(f.io), { output: "compiled" });
  assert.deepEqual(f.removed, ["/tmp/tool-1", "/tmp/tool-2"]);
});

test("a run with errors gives its log, not run again", async () => {
  const f = fakeIo([{ files: { "logs/compileerrors.txt": "Line 1: Missing requirement: A" }, result: { ...ok, code: 1 } }]);
  const r = await run(f.io);
  assert.ok("log" in r && r.log.includes("Missing requirement"));
  assert.equal(f.ran(), 1);
});

test("a run that exited 0 having written nothing (no logs folder, or an empty one) is run again, in a new folder", async () => {
  const f = fakeIo([{ files: {}, result: ok }, { files: { "logs/currentmapscript.j": "x" }, result: ok }, { files: { "output.j": "compiled" }, result: ok }]);
  assert.deepEqual(await run(f.io), { output: "compiled" });
  assert.equal(f.ran(), 3);
});

test("nothing written every time is an error that says so, not a missing file", async () => {
  const f = fakeIo(Array.from({ length: JASSHELPER_ATTEMPTS }, (_, i) => ({ files: {}, result: { ...ok, stderr: `wine: try ${i + 1}` } })));
  await assert.rejects(run(f.io), new RegExp(`JassHelper exited without writing its output or its errors, ${JASSHELPER_ATTEMPTS} times \\(files in /tmp/tool-${JASSHELPER_ATTEMPTS}\\): wine: try ${JASSHELPER_ATTEMPTS}$`));
  assert.equal(f.ran(), JASSHELPER_ATTEMPTS);
});

test("a run ended for hanging with nothing written is made once more, then is an error", async () => {
  const hung: ToolResult = { code: -1, stdout: "", stderr: "", killed: "nothing happened for 60 s; ended after 60 s" };
  const twice = fakeIo([{ files: {}, result: hung }, { files: { "output.j": "compiled" }, result: ok }]);
  assert.deepEqual(await run(twice.io), { output: "compiled" });
  const never = fakeIo([{ files: {}, result: hung }, { files: {}, result: hung }]);
  await assert.rejects(run(never.io), /JassHelper didn't finish: nothing happened for 60 s; ended after 60 s, and wrote no result \(files in \/tmp\/tool-2\)/);
  assert.equal(never.ran(), 2);
});

test("errors written with exit code 0 are its errors, not run again", async () => {
  const f = fakeIo([{ files: { "logs/compileerrors.txt": "Line 2: Undeclared variable x" }, result: ok }]);
  const r = await run(f.io);
  assert.ok("log" in r && r.log.includes("Undeclared variable x"));
  assert.equal(f.ran(), 1);
});

test("two runs asked for at once run one after the other", async () => {
  let running = 0, most = 0;
  const f = fakeIo([{ files: { "output.j": "one" }, result: ok }, { files: { "output.j": "two" }, result: ok }]);
  const invoke = f.io.invoke.bind(f.io);
  f.io.invoke = async <T>(cmd: BackendCommand, args?: Record<string, unknown>): Promise<T> => {
    if (cmd !== "tool_run") return invoke<T>(cmd, args);
    most = Math.max(most, ++running);
    await new Promise<void>((r) => setImmediate(r));
    running--;
    return invoke<T>(cmd, args);
  };
  assert.deepEqual(await Promise.all([run(f.io), run(f.io)]), [{ output: "one" }, { output: "two" }]);
  assert.equal(most, 1);
});

// ---- directives that read files or start programs (directives.ts) ------------------------------------------------

const macro = (takes: string, body: string, args: string) => `//! textmacro Make takes ${takes}\r\n${body}\r\n//! endtextmacro\r\n//! runtextmacro Make(${args})`;
/** [the script, the line that has it]. "taken": the game's jasshelper.exe follows it (2026-12-07); "unsure": this
 *  version ignores it, refused all the same. */
const REACHING: Record<string, [string, number]> = {
  // taken
  "import": ['//! import "C:\\secret.txt"', 1],
  "import once": ['//! import once "a.j"', 1],
  "import zinc": ['//! import zinc "a.j"', 1],
  "tabs and blanks": ['globals\r\nendglobals\r\n \t//!\t  import\t"a.j"', 3],
  "behind a block comment": ['/* x *///! import "a.j"', 1],
  "behind the end of a longer one": ['/*\r\nx */ //! import "a.j"', 2],
  "behind // in a block comment that ends there": ['/*\r\n// x */ //! import "a.j"', 2],
  "after a string with /*": ['globals\r\nstring s = "/*"\r\nendglobals\r\n//! import "a.j"\r\n//*/', 4],
  "after a line comment with /*": ['// /*\r\n//! import "a.j"\r\n// */', 2],
  "a lone CR ends the line before": ['//x\r//! import "a.j"', 2],
  "LF line ends": ['\n\n//! import "a.j"\n', 3],
  "in a Zinc block": ['//! zinc\r\n//! import "a.j"\r\n//! endzinc', 2],
  "external": ["//! external ObjectMerger w3a AHbz anew", 1],
  "externalblock": ["//! externalblock extension=lua ObjectMerger $FILENAME$\r\n//! i x()\r\n//! endexternalblock", 1],
  "loaddata": ['//! loaddata "units.slk"', 1],
  "require": ["//! require foo", 1],
  "in a textmacro": ["//! textmacro Make\r\n//! external FOO a\r\n//! endtextmacro\r\n//! runtextmacro Make()", 2],
  "a macro's argument is the word": [macro("W", "//! $W$ FOO a", '"external"'), 2],
  "a macro's argument is half the word": [macro("W", '//! load$W$ "a.slk"', '"data"'), 2],
  "a macro's arguments are //! and the word": [macro("A, B", "/$A$ $B$ernal FOO a", '"/!", "ext"'), 2],
  "a macro's argument twice": [macro("S", "$S$$S$! external FOO a", '"/"'), 2],
  "a macro's empty argument in between": [macro("E", "/$E$/$E$! ext$E$ernal FOO a", '""'), 2],
  "a macro's argument with a quote in it": [macro("W", "//! ex$W$", '"ternal \\"FOO\\" a"'), 2],
  "an optional macro": [macro("W", "//! $W$ FOO a", '"external"').replace("runtextmacro", "runtextmacro optional"), 2],
  "a macro's argument behind //": [macro("W", "//$W$ernal FOO a", '"! ext"'), 2],
  "a macro behind a lone $": [macro("W", "$FF //! $W$ FOO a", '"external"'), 2],
  // unsure
  "no blank": ['//!import "a.j"', 1],
  "capitals": ['//! IMPORT "a.j"', 1],
  "glued to its file": ['//! import"a.j"', 1],
  "in a block comment": ['/*\r\n//! import "a.j"\r\n*/', 2],
  "in novjass": ["//! novjass\r\n//! external FOO a\r\n//! endnovjass", 2],
  "behind code": ['endglobals //! import "a.j"', 1],
  "other white space": ['//!\u00a0\u000bimport "a.j"', 1],
  "an import a macro puts together": [macro("W", '//! $W$port "a.j"', '"im"'), 2],
};
const HARMLESS: Record<string, string> = {
  "plain JASS": "function import takes nothing returns nothing\r\nendfunction\r\n// import \"a.j\", external, loaddata",
  "the other directives": "//! zinc\r\n//! endzinc\r\n//! inject main\r\n//! dovjassinit\r\n//! endinject\r\n//! novjass\r\n//! endnovjass",
  "a word over two lines": "//!\r\nimport",
  // As UnitDex and UnitEventEx ship them (WoWR has both).
  "commented out": `///! external ObjectMerger w3a Adef uDex anam "Detect Leave"\r\n\t// //! external ObjectMerger w3a Adef EETD\r\n//x//! import "a.j"\r\n${macro("ID", "//   //! external ObjectMerger w3a Adef $ID$ $ID$", '"A000"')}`,
  "ordinary textmacros": `${macro("NAME, TYPE, OP", "library $NAME$ requires Table\r\n//! runs $NAME$\r\nprivate $TYPE$ array a\r\nset r = 1 $OP$ 2 //$OP$$OP$ import\r\nendlibrary", '"external", "real", "/"')}\r\nset x = $FF + $AA`,
};
const runScript = (io: RunIo, script: string) => runJassHelper(io, "jasshelper.exe", script, "common", "blizzard", [], 60000);

test("a script that reads files or starts programs isn't given to JassHelper in a folder that isn't trusted: nothing written, nothing started", async () => {
  for (const [name, [script, line]] of Object.entries(REACHING)) {
    const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }]);
    const said = await runScript(f.io, script).then(() => "ran", (e: Error) => e.message);
    assert.match(said, new RegExp(`^JassHelper wasn't started: line ${line} of the map's script is `), name);
    assert.ok(said.includes(`\`${script.split(/\r\n|\r|\n/)[line - 1].trim()}\``), `${name}: names the directive: ${said}`);
    assert.match(said, /"Manage Workspace Trust"/, name);
    assert.deepEqual([f.ran(), f.dirs(), f.files.size], [0, 0, 0], name);
  }
});

test("in a trusted folder the same scripts run as they are", async () => {
  for (const [name, [script]] of Object.entries(REACHING)) {
    const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }], async () => true);
    assert.deepEqual(await runScript(f.io, script), { output: "compiled" }, name);
    assert.equal(f.files.get("/tmp/tool-1/input.j"), script, `${name}: nothing taken out`);
  }
});

test("a script without such directives runs in both, and the folder's trust isn't even asked for", async () => {
  for (const [name, script] of Object.entries(HARMLESS)) {
    const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }], async () => { throw new Error("asked"); });
    assert.deepEqual(await runScript(f.io, script), { output: "compiled" }, name);
    assert.equal(f.ran(), 1, name);
  }
});

test("trust that can't be read is no trust, and a refused run doesn't hold up the next", async () => {
  const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }], async () => { throw new Error("trusted-folders.json can't be read"); });
  await assert.rejects(runScript(f.io, '//! import "a.j"'), /JassHelper wasn't started/);
  assert.deepEqual(await runScript(f.io, "x"), { output: "compiled" });
});

test("hostile scripts are looked through quickly", async () => {
  const run1 = macro("A", "x", '"/"');
  for (const s of ["//!".repeat(1_000_000), `//!${" ".repeat(3_000_000)}`, `${run1}\n${"$".repeat(1_000_000)}`, `${run1}\n${"$a".repeat(500_000)}`,
    Array.from({ length: 50_000 }, (_, i) => `//! runtextmacro M("//! ${i}", "/${"/".repeat(i % 20)}")\n/$A$/$B$! $C$`).join("\n")]) {
    const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }]), start = performance.now();
    await runScript(f.io, s).catch(() => {});
    assert.ok(performance.now() - start < 5000, `${s.slice(0, 40)}: ${performance.now() - start} ms`);
  }
});

test("a run that failed doesn't hold up the next", async () => {
  const bad = fakeIo([]);
  await assert.rejects(run(bad.io), /ran too often/);
  const f = fakeIo([{ files: { "output.j": "compiled" }, result: ok }]);
  assert.deepEqual(await run(f.io), { output: "compiled" });
});
