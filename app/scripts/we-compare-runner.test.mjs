// we-compare's verdicts on recorded and made-up saves: a lost or unreadable file is never "the expected difference",
// expectPaths names what must differ, --no-we is not a pass, options a kind doesn't use are refused, the child's last
// line is read, the work folder is locked. No World Editor and no app: fake readers stand for the unpacked saves.
// New functions are reached through the module objects (core.x, run.x), so on the old code a test fails, not the file.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import * as core from "./we-compare-core.mjs";
import * as w3e from "./we-compare-w3e.mjs";
import * as run from "./we-compare.mjs";
import { scratchDir } from "../../tests/scratch.mjs";
import { repoPath } from "../src/lib/testhelpers/testutil";

const { asExpected, compareFile, diffJson, formatReport, parseSpec } = core;
const good = () => ({ name: "ramp", input: { map: "R.w3x" }, compare: ["war3map.wpm"] });

/** A reader of an unpacked save (we-compare.mjs `reader`) from a table: name -> { json } | { text } | { bytes } | { raw }. */
function fakeReader(files) {
  const has = (f) => Object.hasOwn(files, f);
  return {
    has,
    listed: has,
    unpackedAs: (f) => (!has(f) ? null : files[f].json !== undefined ? "json" : files[f].text !== undefined ? "text" : "raw"),
    json: (f) => files[f].json,
    text: (f) => files[f].text,
    bytes: (f) => files[f].bytes ?? Buffer.from(files[f].text ?? ""),
  };
}

/** A version 11 w3e of w x h corners, all flat and dry. */
function w3eFile(w, h, ground = 0) {
  const head = Buffer.alloc(41);
  head.write("W3E!", 0, "latin1");
  head.writeUInt32LE(11, 4);
  head.write("L", 8, "latin1");
  head.writeUInt32LE(1, 13);
  head.write("Ldrt", 17, "latin1");
  head.writeUInt32LE(w, 25);
  head.writeUInt32LE(h, 29);
  const body = Buffer.alloc(w * h * 7);
  for (let i = 0; i < w * h; i++) body.writeInt16LE(0x2000 + ground, i * 7);
  return Buffer.concat([head, body]);
}

// "any": these tests are about the comparison, not about the rule that a "differs" names its paths.
const entry = (c) => parseSpec({ ...good(), compare: [c] }, "/s", {}, "spec", { differsWithoutPaths: "any" }).compare[0];

// ---------------------------------------------------------------- 1: lost and unreadable files

test("expect differs: a save that can't be read is ERROR, not the expected difference, and the run exits 2", () => {
  const c = entry({ file: "war3map.w3e", as: "w3e", expect: "differs" });
  const cut = fakeReader({ "war3map.w3e": { bytes: w3eFile(4, 4).subarray(0, 60) } });
  const whole = fakeReader({ "war3map.w3e": { bytes: w3eFile(4, 4) } });
  const f = core.compareEntry(c, cut, whole);
  assert.equal(f.status, "ERROR");
  assert.match(f.diffs[0].text, /World Editor's save: truncated/);
  assert.equal(asExpected(f), false);
  assert.match(formatReport({ name: "s", files: [f] }), /s: UNEXPECTED/);
  assert.equal(core.runOutcome([{ name: "s", files: [f], error: null }]).code, 2);
  // Control: a real difference of heights is DIFFERS, as expected, exit 0.
  const real = core.compareEntry(c, fakeReader({ "war3map.w3e": { bytes: w3eFile(4, 4, 5) } }), whole);
  assert.equal(real.status, "DIFFERS");
  assert.equal(asExpected(real), true);
  const out = core.runOutcome([{ name: "s", files: [real], error: null }]);
  assert.deepEqual([out.ok, out.code], [true, 0]);
});

test("a file that is in the save but didn't unpack as JSON is ERROR, not 'in one save only'", () => {
  for (const as of ["parsed", "unit-heights", "doodad-places", "unit-ids"]) {
    const c = entry({ file: "war3mapUnits.doo", as, expect: "differs" });
    const json = fakeReader({ "war3mapUnits.doo": { json: { units: [], doodads: [] } } });
    const raw = fakeReader({ "war3mapUnits.doo": { raw: true, bytes: Buffer.from([1, 2, 3]) } });
    const f = core.compareEntry(c, json, raw);
    assert.equal(f.status, "ERROR", as);
    assert.match(f.diffs[0].text, /Studio's save: .*no JSON/, as);
    assert.equal(asExpected(f), false, as);
  }
});

test("a file absent from one save is MISSING (exit 1), absent from both too; neither satisfies expect differs", () => {
  const c = entry({ file: "war3map.w3i", as: "parsed", expect: "differs" });
  const f = core.compareEntry(c, fakeReader({ "war3map.w3i": { json: { a: 1 } } }), fakeReader({}));
  assert.equal(f.status, "MISSING");
  assert.equal(asExpected(f), false);
  assert.equal(core.runOutcome([{ name: "s", files: [f], error: null }]).code, 1);
  assert.equal(core.compareEntry(c, fakeReader({}), fakeReader({})).status, "MISSING");
});

// ---------------------------------------------------------------- 2: expectPaths

test("expectPaths: every listed path must differ and nothing else may", () => {
  const we = { players: [{ start: [1, 2], name: "A", allyLow: 2 }], flags: 1 };
  const st = (patch) => ({ players: [{ start: [5, 6], name: "B", allyLow: 2, ...patch }], flags: 1 });
  const expectPaths = ["players[].start", "players[].name"];
  const exact = { expect: "differs", ...compareFile("war3map.w3i", "parsed", { json: we }, { json: st({}) }, 10, 0, [], expectPaths) };
  assert.equal(exact.status, "DIFFERS");
  assert.equal(asExpected(exact), true);
  // Something else differs too: not the expected difference.
  const more = { expect: "differs", ...compareFile("war3map.w3i", "parsed", { json: we }, { json: st({ allyLow: 9 }) }, 10, 0, [], expectPaths) };
  assert.equal(more.status, "DIFFERS");
  assert.deepEqual(more.unexpected, { count: 1, paths: ["players[0].allyLow"] });
  assert.equal(asExpected(more), false);
  assert.match(formatReport({ name: "s", files: [more] }), /outside expectPaths: players\[0\]\.allyLow/);
  // A listed path that doesn't differ: not the expected difference either.
  const less = { expect: "differs", ...compareFile("war3map.w3i", "parsed", { json: we }, { json: st({ name: "A" }) }, 10, 0, [], expectPaths) };
  assert.deepEqual(less.expectMissing, ["players[].name"]);
  assert.equal(asExpected(less), false);
  assert.match(formatReport({ name: "s", files: [less] }), /expected to differ but don't: players\[\]\.name/);
});

test("expectPaths in a spec: with expect differs only, on JSON kinds only; studio-paths-matrix-masks has them", () => {
  assert.deepEqual(entry({ file: "war3map.w3i", as: "parsed", expect: "differs", expectPaths: ["players[].start"] }).expectPaths, ["players[].start"]);
  assert.throws(() => entry({ file: "war3map.w3i", as: "parsed", expectPaths: ["players[].start"] }), /goes with "expect": "differs"/);
  assert.throws(() => entry({ file: "war3map.j", as: "text-set", expect: "differs", expectPaths: ["x"] }), /no effect on "as": "text-set"/);
  assert.throws(() => entry({ file: "x.bin", as: "bytes", expect: "differs", expectPaths: ["x"] }), /no effect on "as": "bytes"/);
  assert.throws(() => entry({ file: "war3map.w3i", as: "parsed", expect: "differs", expectPaths: [] }), /expectPaths/);
  // The tests run from a copy of the scripts: the spec folder is found from where they run (app/ or the repository).
  const specs = core.parseSpecFile(readFileSync(repoPath("tests", "we-compare", "studio-paths.json"), "utf8"), "/r/tests/we-compare/studio-paths.json", { MAIN: "/m", REPO: "/r" }, { differsWithoutPaths: core.readDiffersAllowlist(resolve(repoPath("tests"), "..")) });
  const masks = specs.find((s) => s.name === "studio-paths-matrix-masks").compare.find((c) => c.file === "war3map.w3i");
  assert.ok(masks.expectPaths?.includes("players[].start"));
});

test("expectLines (text-set): each side's lines only it has must match its patterns, every pattern must be hit", () => {
  const we = "a\nb\nc";
  const expectLines = { studio: ["^call SetSoundDuration"], we: ["^old "] };
  const c = entry({ file: "war3map.j", as: "text-set", expect: "differs", expectLines });
  const side = (t) => fakeReader({ "war3map.j": { text: t } });
  const exact = core.compareEntry(c, side(`${we}\nold x`), side(`c\nb\na\ncall SetSoundDuration(s, 1)`));
  assert.equal(exact.status, "DIFFERS");
  assert.equal(asExpected(exact), true);
  // A line the pattern names, but on the other side: not the expected difference.
  const swapped = core.compareEntry(c, side(`${we}\nold x\ncall SetSoundDuration(s, 1)`), side(we));
  assert.equal(asExpected(swapped), false);
  assert.equal(swapped.unexpected.count, 1);
  assert.match(formatReport({ name: "s", files: [swapped] }), /outside expectLines: WE only: "call SetSoundDuration/);
  assert.deepEqual(swapped.expectMissing, ["Studio /^call SetSoundDuration/"]);
  // Another line differs too: unexpected.
  const more = core.compareEntry(c, side(`${we}\nold x`), side(`${we}\ncall SetSoundDuration(s, 1)\nd`));
  assert.equal(asExpected(more), false);
  assert.deepEqual(more.unexpected.paths, ['Studio only: "d"']);
  // A pattern no line hits (the World Editor's step missed): unexpected.
  const less = core.compareEntry(c, side(we), side(`${we}\ncall SetSoundDuration(s, 1)`));
  assert.equal(less.status, "DIFFERS");
  assert.deepEqual(less.expectMissing, ["WE /^old /"]);
  assert.equal(asExpected(less), false);
  assert.match(formatReport({ name: "s", files: [less] }), /expected to differ but don't: WE \/\^old \//);
  // Nothing differs: not the expected difference.
  assert.equal(asExpected(core.compareEntry(c, side(we), side(we))), false);
  // In a spec: with differs and text-set only; it names what differs, so no allowlist entry is needed.
  const strict = (e) => parseSpec({ ...good(), compare: [e] }, "/s").compare[0];
  assert.deepEqual(strict({ file: "war3map.j", as: "text-set", expect: "differs", expectLines }).expectLines, expectLines);
  assert.throws(() => strict({ file: "war3map.j", as: "text-set", expect: "differs" }), /can't name what differs/, "control: without expectLines it is refused");
  assert.throws(() => strict({ file: "war3map.j", as: "text", expect: "differs", expectLines }), /goes with "as": "text-set"/);
  assert.throws(() => strict({ file: "war3map.j", as: "text-set", expectLines }), /goes with "expect": "differs"/);
  assert.throws(() => strict({ file: "war3map.j", as: "text-set", expect: "differs", expectLines: { we: [] } }), /expectLines is/);
  assert.throws(() => strict({ file: "war3map.j", as: "text-set", expect: "differs", expectLines: { both: ["x"] } }), /expectLines is/);
  assert.throws(() => strict({ file: "war3map.j", as: "text-set", expect: "differs", expectLines: { we: ["("] } }), /not a regular expression/);
  assert.equal(compareFile("war3map.j", "text", { text: "a" }, { text: "b" }, 10, 0, [], [], { we: ["a"] }).status, "ERROR");
});

// ---------------------------------------------------------------- 3: --no-we

test("--no-we compares nothing: NOT COMPARED, not ok, exit 3", () => {
  const r = { name: "s", files: [], error: null, notCompared: true };
  const out = core.runOutcome([r]);
  assert.equal(out.ok, false);
  assert.equal(out.code, 3);
  assert.match(formatReport(r), /s: NOT COMPARED/);
  // Control: a compared spec with a match is ok.
  assert.equal(core.runOutcome([{ name: "s", files: [{ ...compareFile("f", "parsed", { json: 1 }, { json: 1 }), expect: "match" }], error: null }]).code, 0);
});

// ---------------------------------------------------------------- 4: options per kind

test("tolerance applies to every JSON kind (unit-heights' z), and is refused where nothing uses it", () => {
  const units = (z) => ({ json: w3e.unitHeights({ units: [{ id: "hfoo", position: [0, 0, z] }] }) });
  assert.equal(compareFile("war3mapUnits.doo", "unit-heights", units(0), units(0.4), 10, 0.5).status, "MATCH");
  assert.equal(compareFile("war3mapUnits.doo", "unit-heights", units(0), units(0.6), 10, 0.5).status, "DIFFERS", "control: beyond it");
  for (const as of ["text", "bytes", "wpm"]) {
    assert.throws(() => entry({ file: "f", as, tolerance: 1 }), /tolerance has no effect/, as);
    assert.throws(() => entry({ file: "f", as, ignore: ["x"] }), /ignore has no effect/, as);
  }
  // "auto" is worked out later: a text file then is ERROR, not a silent exact compare.
  const f = compareFile("war3map.j", "text", { text: "a" }, { text: "a" }, 10, 1);
  assert.equal(f.status, "ERROR");
  assert.equal(compareFile("war3map.j", "text", { text: "a" }, { text: "a" }, 10, 0, ["x"]).status, "ERROR");
  assert.equal(compareFile("war3map.j", "text", { text: "a" }, { text: "a" }).status, "MATCH", "control: without options");
});

test("minimap: the tolerance is for the block colours, the picture's size is compared exactly", () => {
  const view = (width, height) => ({ json: w3e.minimapView({ width, height, rgba: new Uint8Array(width * height * 4).fill(100) }) });
  assert.equal(compareFile("war3mapMap.blp", "minimap", view(32, 32), view(32, 32), 10, 24).status, "MATCH");
  const r = compareFile("war3mapMap.blp", "minimap", view(32, 32), view(32, 16), 10, 24);
  assert.equal(r.status, "DIFFERS");
  assert.ok(r.diffs.some((d) => d.path === "size[1]"));
});

test("ignore: a pattern naming no path is listed (a warning, an error with strictIgnore); metacharacters are themselves", () => {
  const d = diffJson({ a: 1, units: [{ z: 1 }] }, { a: 2, units: [{ z: 1 }] }, 10, 0, ["a", "unit[].z", "units[].z"]);
  assert.deepEqual(d.ignoreUnmatched, ["unit[].z"]);
  const f = { ...compareFile("f", "parsed", { json: { a: 1 } }, { json: { a: 1 } }, 10, 0, ["nope"]), expect: "match" };
  assert.equal(asExpected(f), true, "a warning only");
  assert.equal(asExpected(f, { strictIgnore: true }), false);
  assert.match(formatReport({ name: "s", files: [f] }), /warning: ignore names no path of either file: nope/);
  // Keys with regex characters: "a+b" is that key, not "a", "aab" or "ab".
  assert.equal(diffJson({ "a+b": 1 }, { "a+b": 2 }, 10, 0, ["a+b"]).equal, true);
  assert.equal(diffJson({ aab: 1 }, { aab: 2 }, 10, 0, ["a+b"]).equal, false, "control: another key");
  assert.equal(diffJson({ "x(1)": 1 }, { "x(1)": 2 }, 10, 0, ["x(1)"]).equal, true);
  // A pattern below a field one side lacks still counts as naming a path.
  assert.deepEqual(diffJson({ u: [{ h: { s: 1 } }] }, { u: [] }, 10, 0, ["u[].h.s"]).ignoreUnmatched, []);
});

// ---------------------------------------------------------------- 5: the child's output

test("runLines: the last line without a line break is kept; output is read to its end", async () => {
  const script = "process.stdout.write('x'.repeat(200000) + '\\n'); process.stdout.write(JSON.stringify({ step: '--save', saved: true }));";
  const { code, lines } = await run.runLines(process.execPath, ["-e", script]);
  assert.equal(code, 0);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].length, 200000);
  assert.deepEqual(JSON.parse(lines[1]), { step: "--save", saved: true });
});

test("runLines: a program that can't start rejects instead of hanging", async () => {
  await assert.rejects(run.runLines(join(scratchDir("we-compare-noprog-"), "no-such-program"), []), /ENOENT/);
});

// [Removed] Duplicate binfresh test ("a prebuilt app older than a file of app/src is stale"): covered by app/scripts/binfresh.test.mjs.

// ---------------------------------------------------------------- 7: names and the work folder

test("spec names: we-compare's own folders are refused, in any case; two names differing in case collide", () => {
  for (const name of ["studio-app", "we-drive", "Studio-App", "report.json", "WE-DRIVE"]) assert.throws(() => parseSpec({ ...good(), name }, "/s"), /we-compare's own folders/, name);
  assert.equal(parseSpec({ ...good(), name: "studio-apps" }, "/s").name, "studio-apps", "control");
  assert.throws(() => core.parseSpecFile(JSON.stringify([good(), { ...good(), name: "Ramp" }]), "/s/f.json"), /two specs are named/);
});

// [Refactored] Merged the two lockWork tests and replaced 3 dummy child `spawn(process.execPath)` calls with
// a guaranteed-dead PID (2**22 + 12345) and live parent PID (process.ppid).
test("the work folder's lock: live holder, dead holder takeover, empty lock grace period, and race recovery", () => {
  const work = scratchDir("we-compare-lock-");
  const file = join(work, "we-compare.lock");
  const deadPid = 2 ** 22 + 12345;
  const livePid = process.ppid;
  try {
    const release = run.lockWork(work);
    assert.equal(readFileSync(file, "utf8"), String(process.pid));
    assert.throws(() => run.lockWork(work), /another we-compare \(pid \d+\) uses/);
    release();
    // A lock left by a process that has ended.
    writeFileSync(file, String(deadPid));
    const again = run.lockWork(work);
    assert.equal(readFileSync(file, "utf8"), String(process.pid));
    again();
    // Between another run's create and its write: empty and fresh, so not stale.
    writeFileSync(file, "");
    assert.throws(() => run.lockWork(work), /has no pid yet/);
    // Control: an empty lock older than the grace is a run that died between the two: taken over.
    const old = (Date.now() - 60000) / 1000;
    utimesSync(file, old, old);
    run.lockWork(work)();
    // A stale lock of an ended process, and another run that takes the lock just before the rename: its lock stays.
    writeFileSync(file, String(deadPid));
    const steal = () => { rmSync(file); writeFileSync(file, String(livePid)); };
    assert.throws(() => run.lockWork(work, process.pid, { beforeRename: steal }), new RegExp(`another we-compare \\(pid ${livePid}\\) uses`));
    assert.equal(readFileSync(file, "utf8"), String(livePid), "the other run's lock is where it was");
    assert.deepEqual(readdirSync(work).filter((n) => n.includes("stale")), [], "nothing left behind");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 8: the empty minimap

test("minimapView refuses an empty picture (two would compare equal)", () => {
  assert.throws(() => w3e.minimapView({ width: 0, height: 0, rgba: new Uint8Array(0) }), /nothing to compare/);
  assert.throws(() => w3e.minimapView({ width: 16, height: 0, rgba: new Uint8Array(0) }), /nothing to compare/);
  assert.deepEqual(w3e.minimapView({ width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 255]) }), { size: [1, 1], blocks: { "0,0": [1, 2, 3] } }, "control");
});

// ---------------------------------------------------------------- 10: ui actions

test("ui keys get a real code; clicks outside the editor's view and bad actions are refused before the run", () => {
  assert.deepEqual(core.uiKey("d"), { key: "d", code: "KeyD" });
  assert.deepEqual(core.uiKey("6"), { key: "6", code: "Digit6" });
  assert.deepEqual(core.uiKey("Numpad6"), { key: "6", code: "Numpad6" });
  assert.deepEqual(core.uiKey("Escape"), { key: "Escape", code: "Escape" });
  assert.deepEqual(core.uiKey("6", "Numpad6"), { key: "6", code: "Numpad6" });
  const ui = (actions) => parseSpec({ ...good(), studio: { steps: [{ terrain: true }, { ui: actions }] } }, "/s");
  assert.ok(ui([["click", 748, 500], ["drag", 600, 500, 730, 930], ["size", 3], ["key", "d"]]), "control: inside the view; a drag may end past it");
  assert.throws(() => ui([["click", 100, 500]]), /outside the editor's terrain view/);
  assert.throws(() => ui([["drag", 100, 500, 600, 500]]), /starts outside/);
  assert.ok(ui([["drag", 600, 500, 900, 500, 3000]]), "a drag's time");
  for (const ms of [10, 2.5, 60001]) assert.throws(() => ui([["drag", 600, 500, 900, 500, ms]]), /MS \(the drag's time\)/, String(ms));
  assert.throws(() => ui([["drag", 600, 500, 900, 500, 3000, 1]]), /wants X, Y, X2, Y2\[, MS\]/);
  assert.throws(() => ui([["size", "big"]]), /wants a number/);
  assert.throws(() => ui([["wiggle"]]), /unknown ui action/);
});

// ---------------------------------------------------------------- 11: specs after a failure, numeric options

test("after a World Editor failure the specs behind it are run again, not left without an error or a save", () => {
  const outs = [{ step: "--map" }, { step: "--key", error: "no such window" }];
  const { errors, rerun } = core.weOutcome(3, outs);
  assert.match(errors[0], /World Editor: no such window/);
  assert.deepEqual(rerun, [1, 2]);
  // Control: all saved, nothing to run again.
  const all = core.weOutcome(2, [{ step: "--map" }, { step: "--save", saved: true }, { step: "--map" }, { step: "--save", saved: true }]);
  assert.deepEqual(all, { errors: [null, null], rerun: [], lost: [], warnings: [null, null], closes: [null, null] });
  // A spec saved after the failed one isn't run again; one that stopped without a save before any failure is named.
  const mid = core.weOutcome(3, [{ step: "--map" }, { step: "--save", saved: false, dialogs: ["x"] }, { step: "--map" }, { step: "--save", saved: true }]);
  assert.match(mid.errors[0], /the save didn't finish/);
  assert.equal(mid.errors[1], null);
  assert.deepEqual(mid.rerun, [2]);
});

/** A spec as runWorldEditor reads it (sd, nothing accepted, no steps). */
const weSpec = (name, we = {}) => ({ name, compare: [], we: { mode: "sd", saveAccept: [], prefs: [], steps: [], save: "plain", from: "input", ...we } });

/**
 * A fake we-drive for runWorldEditor: reads the steps it is given and answers as we-drive does, one JSON line a step.
 * The editor dies (`the editor exited while opening`) when it is asked for its `dieAt`th map of one session (a --close
 * ends a session), or on every start with `dieAt: 1` and `always`. Records each process's sessions (maps per editor).
 */
function fakeWeDrive({ dieAt = Infinity, always = false } = {}) {
  const log = { processes: [], saved: [] };
  const run = async (_node, args) => {
    const lines = [];
    const sessions = [];
    let inEditor = 0;
    let died = false;
    log.processes.push(sessions);
    for (let i = 0; i < args.length && !died; i++) {
      const a = args[i];
      if (a === "--map") {
        if (inEditor === 0) sessions.push(0);
        inEditor++;
        sessions[sessions.length - 1] = inEditor;
        i++;
        if (inEditor >= dieAt && (always || !log.diedOnce)) {
          log.diedOnce = true;
          lines.push(JSON.stringify({ step: "--map", error: "the editor exited while opening (see w.log)" }));
          died = true;
        } else lines.push(JSON.stringify({ step: "--map" }));
      } else if (a === "--wait-ready") lines.push(JSON.stringify({ step: "--wait-ready", ready: true }));
      else if (a === "--save") { log.saved.push(args[++i]); lines.push(JSON.stringify({ step: "--save", saved: true })); }
      else if (a === "--close") { inEditor = 0; lines.push(JSON.stringify({ step: "--close", closed: true })); }
      else if (a.startsWith("--") && !["--expect-layout"].includes(a)) i++; // an option and its value
    }
    return { code: died ? 1 : 0, lines };
  };
  return { run, log };
}

test("long editor sessions: a fresh editor every --session-maps maps (default SESSION_MAPS), counted per editor", async () => {
  const of = { mapOf: (s) => `${s.name}.w3x`, saveOf: (s) => `${s.name}-we.w3x` };
  const closes = (args) => args.map((a, i) => (a === "--close" ? args[i - 1] : null)).filter(Boolean);
  const specs = Array.from({ length: 7 }, (_, i) => weSpec(`s${i}`));
  assert.deepEqual(closes(core.weDriveSteps(specs, { ...of, sessionMaps: 3 })), ["s2-we.w3x", "s5-we.w3x", "s6-we.w3x"]);
  // A freshEditor resets the count: its editor's maps count from it.
  specs[1] = weSpec("s1", { freshEditor: true });
  assert.deepEqual(closes(core.weDriveSteps(specs, { ...of, sessionMaps: 3 })), ["s0-we.w3x", "s3-we.w3x", "s6-we.w3x"]);
  assert.deepEqual(closes(core.weDriveSteps([weSpec("a"), weSpec("b")], of)), ["b-we.w3x"], "control: no limit given, one editor");
  assert.ok(core.SESSION_MAPS >= 5 && core.SESSION_MAPS < 54, "well below the 54th map, where an editor died");
  assert.equal(run.parseArgs(["x.json"]).sessionMaps, core.SESSION_MAPS);
  assert.equal(run.parseArgs(["--session-maps", "7", "x.json"]).sessionMaps, 7);
  for (const bad of ["0", "-1", "2.5", "x"]) assert.throws(() => run.parseArgs(["--session-maps", bad, "x.json"]), /--session-maps/);

  // 60 specs against an editor that dies at the 30th map of a session: by default no session gets that far.
  const work = scratchDir("we-compare-sessions-");
  const fake = fakeWeDrive({ dieAt: 30 });
  const many = Array.from({ length: 60 }, (_, i) => weSpec(`m${i}`));
  await run.runWorldEditor(many, { work, renderer: "software" }, "G", { run: fake.run });
  assert.deepEqual(many.filter((s) => s.error).map((s) => [s.name, s.error]), []);
  assert.equal(fake.log.processes.length, 1, "one we-drive process");
  assert.deepEqual(fake.log.processes[0], [20, 20, 20], "three editors of 20 maps");
  assert.equal(fake.log.saved.length, 60);
  rmSync(work, { recursive: true, force: true });
});

test("an editor that dies mid-run: the spec under it runs once more in a fresh editor, the rest after it; done ones stay", async () => {
  const work = scratchDir("we-compare-lost-");
  // Control of the old way: one session for all, the editor dies at its 31st map.
  const fake = fakeWeDrive({ dieAt: 31 });
  const specs = Array.from({ length: 60 }, (_, i) => weSpec(`m${i}`));
  await run.runWorldEditor(specs, { work, renderer: "software", sessionMaps: Infinity }, "G", { run: fake.run });
  assert.deepEqual(specs.filter((s) => s.error).map((s) => s.name), [], "m30 was run again, not left with the dead editor's error");
  assert.deepEqual(fake.log.processes.map((p) => p.length), [1, 1]);
  assert.deepEqual(fake.log.processes[0], [31]);
  assert.deepEqual(fake.log.processes[1], [30], "the next process starts at m30, in a fresh editor");
  assert.equal(new Set(fake.log.saved).size, 60);
  assert.ok(specs[30].weRetried);

  // An editor that dies at every start: the first spec gets its error after two tries, the rest that error, not a start each.
  const dead = fakeWeDrive({ dieAt: 1, always: true });
  const few = Array.from({ length: 5 }, (_, i) => weSpec(`d${i}`));
  await run.runWorldEditor(few, { work, renderer: "software" }, "G", { run: dead.run });
  assert.equal(dead.log.processes.length, 2);
  assert.match(few[0].error, /the editor exited while opening/);
  for (const s of few.slice(1)) assert.match(s.error, /went away twice in a row: not run/);

  // A spec's own step failing in a live editor is its error, not run again.
  const stepFail = async () => ({ code: 1, lines: [JSON.stringify({ step: "--map" }), JSON.stringify({ step: "--key", error: "no such window" })] });
  const one = [weSpec("k")];
  await run.runWorldEditor(one, { work, renderer: "software" }, "G", { run: stepFail });
  assert.match(one[0].error, /no such window/);
  assert.equal(one[0].weRetried, undefined);
  const lost = core.weOutcome(2, [{ step: "--map" }, { step: "--key", crashed: true, error: "the World Editor crashed" }]);
  assert.deepEqual([lost.lost, lost.rerun], [[0], [1]]);
  rmSync(work, { recursive: true, force: true });
});

test("--limit takes a positive whole number", () => {
  assert.equal(run.parseArgs(["--limit", "5", "a.json"]).limit, 5);
  for (const v of ["abc", "0", "-2", "1.5"]) assert.throws(() => run.parseArgs(["--limit", v]), /--limit is a positive whole number/, v);
});

test("--only picks specs by name and refuses a name no spec has", () => {
  const specs = ["alpha", "Beta", "gamma"].map((name) => ({ name }));
  assert.deepEqual(run.parseArgs(["--only", "alpha, gamma", "a.json"]).only, ["alpha", "gamma"]);
  assert.throws(() => run.parseArgs(["--only", "a,,b", "a.json"]), /--only wants spec names/);
  assert.deepEqual(core.selectSpecs(specs, ["gamma", "beta"]).map((s) => s.name), ["Beta", "gamma"]);
  // Control: an unknown name is refused and the message lists the names there are.
  assert.throws(() => core.selectSpecs(specs, ["alpha", "delta"]), (e) => /no spec named delta/.test(e.message) && /alpha, Beta, gamma/.test(e.message));
});

// ---------------------------------------------------------------- 12: review round of 2026-11-17

test("expect differs on a JSON kind needs expectPaths, unless the spec and file are on the allowlist", () => {
  const spec = (c) => ({ ...good(), compare: [c] });
  const differs = { file: "war3map.w3e", as: "w3e", expect: "differs" };
  assert.throws(() => parseSpec(spec(differs), "/s"), /expects "differs" without "expectPaths"/);
  // "auto" on a file that may be the codecs' JSON counts too; on a script (text) or a pathing map it can't take paths:
  // refused as well (any difference would pass), with the way out named; allowed only through the list.
  assert.throws(() => parseSpec(spec({ file: "war3map.w3i", expect: "differs" }), "/s"), /without "expectPaths"/);
  for (const c of [{ file: "war3map.j", expect: "differs" }, { file: "war3map.wpm", expect: "differs" }, { file: "war3map.lua", as: "text", expect: "differs" }, { file: "war3map.wpm", as: "wpm", expect: "differs" }, { file: "war3map.j", as: "text-set", expect: "differs" }, { file: "war3map.w3i", as: "bytes", expect: "differs" }]) {
    assert.throws(() => parseSpec(spec(c), "/s"), /can't name what differs.*JSON kind.*"lines"/, `${c.file} as ${c.as ?? "auto"}`);
    assert.ok(parseSpec(spec(c), "/s", {}, "spec", { differsWithoutPaths: new Set([`ramp ${c.file}`]) }), `control: ${c.file} on the list`);
    assert.ok(parseSpec(spec({ ...c, expect: "match" }), "/s"), `control: ${c.file} expected to match`);
  }
  // Controls: with its paths, or listed as "name file", it parses; another spec of the list's file does not.
  assert.ok(parseSpec(spec({ ...differs, expectPaths: ["corners[]"] }), "/s"));
  assert.ok(parseSpec(spec(differs), "/s", {}, "spec", { differsWithoutPaths: new Set(["ramp war3map.w3e"]) }));
  assert.throws(() => parseSpec(spec(differs), "/s", {}, "spec", { differsWithoutPaths: new Set(["ramp war3map.wpm", "other war3map.w3e"]) }), /without "expectPaths"/);
});

test("the allowlist of differs without paths only shrinks: every entry exists and still needs it, in its section", () => {
  const root = repoPath("tests", "we-compare");
  const { entries, textEntries } = core.readDiffersAllowlistSections(resolve(root, "..", ".."));
  // Lower these as entries get their paths (or a JSON kind, or "lines" and a match); never raise them.
  assert.ok(entries.size <= 0, `the JSON kinds' list grew to ${entries.size}`);
  assert.ok(textEntries.size <= 0, `the text kinds' list grew to ${textEntries.size}`);
  const needed = { json: new Set(), text: new Set() };
  let differs = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".json") && p !== core.differsAllowlistPath(resolve(root, "..", ".."))) {
        const raw = JSON.parse(readFileSync(p, "utf8"));
        for (const s of Array.isArray(raw) ? raw : [raw]) for (const c of s.compare ?? []) {
          if (typeof c !== "object" || c.expect !== "differs") continue;
          differs++;
          if (!c.expectPaths && !c.expectLines && !c.expectCorners) needed[core.takesPaths(c.as ?? "auto", c.file) ? "json" : "text"].add(`${s.name} ${c.file}`);
        }
      }
    }
  };
  walk(root);
  assert.ok(differs > 30, `found the specs' "differs" entries (${differs})`);
  for (const [list, need, name] of [[entries, needed.json, "entries"], [textEntries, needed.text, "textEntries"]]) {
    for (const e of list) assert.ok(need.has(e), `${e} is in the allowlist's ${name} but no spec needs it there (gone, or it names what differs now): take it out`);
    for (const e of need) assert.ok(list.has(e), `${e} expects differs without expectPaths and isn't in the allowlist's ${name}`);
  }
});

test("text-exact keeps line endings: CRLF against LF differs, which text doesn't see; it reads the map's bytes", () => {
  const crlf = "a\r\nb\r\n", lf = "a\nb\n";
  assert.equal(compareFile("war3map.j", "text", { text: crlf }, { text: lf }).status, "MATCH", "text: line endings normalised");
  const exact = compareFile("war3map.j", "text-exact", { text: crlf }, { text: lf });
  assert.equal(exact.status, "DIFFERS");
  assert.match(exact.diffs[0].text, /\\r/);
  assert.equal(compareFile("war3map.j", "text-exact", { text: crlf }, { text: crlf }).status, "MATCH", "control");
  // A trailing line break is a line of its own.
  assert.equal(compareFile("war3map.j", "text-exact", { text: "a\r\n" }, { text: "a\r\n\r\n" }).status, "DIFFERS");
  // The map's own bytes, not the unpack's text (which may be normalised); a file only the unpack has is its text.
  const r = { ...fakeReader({ "war3map.j": { text: lf, bytes: Buffer.from(crlf) } }) };
  assert.equal(core.loadSide(r, "war3map.j", "text-exact").text, crlf);
  assert.equal(core.loadSide(r, "war3map.j", "text").text, lf, "control: text reads the unpacked text");
  const wct = { ...fakeReader({ "war3map.wct.txt": { text: crlf } }), listed: () => false };
  assert.equal(core.loadSide(wct, "war3map.wct.txt", "text-exact").text, crlf);
  // The header specs pin their line endings with it (the script; war3map.wct is the header's JSON, which keeps them in its string).
  const specs = core.parseSpecFile(readFileSync(repoPath("tests", "we-compare", "script-inputs-e.json"), "utf8"), "script-inputs-e.json", { REPO: "/r", MAIN: "/m" });
  for (const n of ["header-newlines", "header-newlines-lua", "header-spaces", "header-spaces-lua", "header-tab-lines"]) {
    const compare = specs.find((s) => s.name === n).compare;
    assert.ok(compare.filter((c) => c.file !== "war3map.wct").every((c) => c.as === "text-exact"), n);
    assert.ok(compare.some((c) => c.file === "war3map.wct" && c.as === "parsed"), `${n}: the header's JSON`);
  }
});

test("a crash while closing after the spec's save is a warning, the save kept; before the save it is a failure", () => {
  const crash = { step: "--close", closed: true, crashed: true, message: "the World Editor crashed; report dismissed without sending" };
  const saved = core.weOutcome(1, [{ step: "--map" }, { step: "--wait-ready", ready: true }, { step: "--save", saved: true }, crash]);
  assert.deepEqual(saved.errors, [null]);
  assert.match(saved.warnings[0], /crashed while closing, after the save/);
  assert.match(formatReport({ name: "s", files: [], error: null, warnings: saved.warnings }), /warning: World Editor: the World Editor crashed while closing/);
  // Control: a crash before the save (no save line) fails the spec.
  const unsaved = core.weOutcome(1, [{ step: "--map" }, { step: "--key", crashed: true, error: "the World Editor crashed" }]);
  assert.match(unsaved.errors[0], /crashed/);
  // --restart-per-map: the process stopped at the crash, so the specs after it run again (not "no save").
  const per = core.weOutcome(3, [{ step: "--map" }, { step: "--save", saved: true }, crash]);
  assert.deepEqual(per.errors, [null, null, null]);
  assert.deepEqual(per.rerun, [1, 2]);
  // A close that didn't close is still a failure.
  const stuck = core.weOutcome(1, [{ step: "--map" }, { step: "--save", saved: true }, { step: "--close", closed: false, crashed: true, error: "still running" }]);
  assert.match(stuck.errors[0], /still running/);
});

test("Studio's state is put back after a spec: the settings it changes, stubbed w3.window functions, its window globals", () => {
  const spec = parseSpec({ ...good(), input: { new: { name: "N", width: 32, height: 32 }, steps: [{ setting: ["script.generateOnSave", false] }] }, studio: { settings: { "mcp.writeTools": true }, steps: [{ setting: ["terrain.resetFixedHeights", false] }, { setting: ["mcp.writeTools", true] }] } }, "/s");
  assert.deepEqual(core.settingKeys(spec),["mcp.writeTools", "script.generateOnSave", "terrain.resetFixedHeights"]);
  // The page's side, on fakes: the runner's own stub (confirm) is the baseline; the spec's are undone.
  const original = { showWarning() {}, confirm() {} };
  const w3 = { window: { ...original } };
  const runnerConfirm = async () => true;
  w3.window.confirm = runnerConfirm;
  const win = { __compareGroup: 1, __driveEd: null };
  run.isolateSnapshot(win, w3);
  w3.window.showWarning = async () => undefined;
  w3.window.pickFile = async () => "x";
  delete w3.window.showInfo;
  win.__prefs = () => {};
  win.__asked = [];
  win.__driveEd = { ed: 1 };
  const back = run.isolateRestore(win, w3);
  assert.equal(w3.window.showWarning, original.showWarning);
  assert.equal(w3.window.confirm, runnerConfirm, "the runner's own stub stays");
  assert.ok(!("pickFile" in w3.window));
  assert.deepEqual(Object.keys(win).sort(), ["__compareGroup", "__driveEd"]);
  assert.deepEqual(back.sort(), ["w3.window.pickFile", "w3.window.showWarning", "window.__asked", "window.__prefs"]);
  // Control: a spec that changes nothing gets nothing put back.
  run.isolateSnapshot(win, w3);
  assert.deepEqual(run.isolateRestore(win, w3), []);
});

test("a missing input map is that spec's error, naming the generator that makes it", () => {
  const repoDir = resolve(repoPath("tests"), "..");
  assert.match(run.missingInput(join(repoDir, "target", "melee-valid", "melee-valid-tree-256.w3x"), repoDir), /no input map at .*make-melee-valid\.mjs/);
  assert.match(run.missingInput(join(repoDir, "target", "studio-paths", "echo-plain.w3x"), repoDir), /make-studio-paths\.mjs/);
  // Control: a map outside target/ has no generator to name.
  const plain = run.missingInput(join(repoDir, "tests", "nothing.w3x"), repoDir);
  assert.match(plain, /^no input map at /);
  assert.doesNotMatch(plain, /made by/);
});

test("input.make: a missing map's generator runs once with the CLI and the game, a failed one is its specs' error; an existing map makes nothing", () => {
  const dir = scratchDir("we-compare-make-");
  try {
    writeFileSync(join(dir, "there.w3x"), "");
    const spec = (name, map, make) => parseSpec({ name, input: { map, ...(make ? { make } : {}) }, compare: ["war3map.j"] }, dir);
    assert.equal(spec("a", "gone.w3x", "make-x.mjs").input.make, "make-x.mjs");
    assert.throws(() => spec("b", "gone.w3x", "../make-x.mjs"), /input\.make is the file name of a make-\*\.mjs/);
    const calls = [];
    const specs = [spec("a", "gone.w3x", "make-x.mjs"), spec("b", "gone2.w3x", "make-x.mjs"), spec("c", "there.w3x", "make-y.mjs"), spec("d", "gone3.w3x", "make-z.mjs"), spec("e", "gone4.w3x")];
    const failed = run.makeInputs(specs, "/game", { repoDir: "/repo", cli: () => "/cli", run: (args) => { calls.push(args); return { status: args[0].endsWith("make-z.mjs") ? 1 : 0, stderr: "no game\n" }; } });
    assert.deepEqual(calls, [[join("/repo", "tests", "fixtures", "we-specs", "make-x.mjs"), "/cli", "/game"], [join("/repo", "tests", "fixtures", "we-specs", "make-z.mjs"), "/cli", "/game"]]);
    assert.deepEqual(failed, ["make-z.mjs"]);
    assert.match(specs[3].error, /make-z\.mjs failed \(exit 1: no game\)/);
    assert.equal(specs[0].error, undefined);
    // The committed specs that name a generator name one that exists.
    const repoDir = resolve(repoPath("tests"), "..");
    for (const f of ["paste-negative-reals.json", "header-printf.json"]) {
      for (const s of JSON.parse(readFileSync(join(repoDir, "tests", "we-compare", f), "utf8"))) {
        assert.ok(readdirSync(join(repoDir, "tests", "fixtures", "we-specs")).includes(s.input.make), `${f} ${s.name}: ${s.input.make}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unpack with trigger folders and a generated script: war3map.wtg / .wct are `w3proj triggers`' file and custom, war3map.j is the derived one", () => {
  const dir = scratchDir("we-compare-forms-");
  try {
    mkdirSync(join(dir, "map", "triggers"), { recursive: true });
    mkdirSync(join(dir, "build", "derived"), { recursive: true });
    writeFileSync(join(dir, "build", "derived", "war3map.j"), "function main takes nothing returns nothing\r\nendfunction\r\n");
    let runs = 0;
    const forms = run.projectForms(dir, () => { runs++; return { file: { items: [{ name: "T" }] }, custom: { header: "// h" } }; });
    assert.equal(forms.triggerForm("war3map.wtg"), "json");
    assert.equal(forms.triggerForm("war3map.w3i"), null);
    assert.deepEqual(forms.triggerJson("war3map.wtg"), { items: [{ name: "T" }] });
    assert.deepEqual(forms.triggerJson("war3map.wct"), { header: "// h" });
    assert.equal(runs, 1, "the CLI runs once per unpack");
    assert.equal(forms.derivedPath("war3map.j"), join(dir, "build", "derived", "war3map.j"));
    assert.equal(forms.derivedPath("war3map.lua"), null);
    // No map/objects/ here: no object file is claimed, and the CLI isn't asked.
    assert.equal(forms.objectForm("war3map.w3a"), null);
    // Object folders (map/objects/objects.json): the object data files are `w3proj objects`' tables by flat name.
    mkdirSync(join(dir, "map", "objects"), { recursive: true });
    writeFileSync(join(dir, "map", "objects", "objects.json"), "{}");
    let objectRuns = 0;
    const w3a = { format: "w3proj.objects/1", version: 3, original: [], custom: [{ id: "A000", base: "Ahea", mods: [] }] };
    const withObjects = run.projectForms(dir, () => ({}), () => { objectRuns++; return { "war3map.w3a.json": w3a, "war3mapSkin.w3a.json": { custom: [] } }; });
    assert.equal(withObjects.objectForm("war3map.w3a"), "json");
    assert.equal(withObjects.objectForm("war3mapSkin.w3a"), "json");
    assert.equal(withObjects.objectForm("war3map.w3u"), null, "a kind the map has no objects of");
    assert.deepEqual(withObjects.objectJson("war3map.w3a"), w3a);
    assert.equal(objectRuns, 1, "the CLI runs once per unpack");
    // Control: an unpack without trigger folders (the game's TriggerData missing) keeps the raw files: no JSON claimed.
    const flat = scratchDir("we-compare-forms-flat-");
    try {
      mkdirSync(join(flat, "map"), { recursive: true });
      const none = run.projectForms(flat, () => { throw new Error("not called"); });
      assert.equal(none.triggerForm("war3map.wtg"), null);
      assert.equal(none.derivedPath("war3map.j"), null);
    } finally {
      rmSync(flat, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saving for the pack: the app's pack preparation runs; an editor left unsaved or a failed terrain rebuild stops the spec", async () => {
  const fake = ({ dirtyAfter = [], settle = async () => {}, prepare = async () => {} } = {}) => {
    const tabs = [{ path: "map/a.txt", dirty: true }, { path: "map/b.txt", dirty: false }];
    const ran = [];
    const w3 = { editors: { saveAll: async () => { for (const t of tabs) t.dirty = dirtyAfter.includes(t.path); return 1; } }, commands: { execute: async (id) => {
      ran.push(id);
      if (id === "w3.project.preparePack") return prepare();
      assert.equal(id, "w3.terrain.settle");
      return settle();
    } } };
    return [w3, { editors: { tabs } }, ran];
  };
  const ok = fake();
  await run.saveForPack(ok[0], ok[1]);
  // The script due from the last save and the string rules of the app's own pack come before the backend packs.
  assert.deepEqual(ok[2], ["w3.project.preparePack", "w3.terrain.settle"]);
  await assert.rejects(run.saveForPack(...fake({ dirtyAfter: ["map/a.txt"] })), /unsaved changes in map\/a\.txt/);
  await assert.rejects(run.saveForPack(...fake({ settle: async () => { throw new Error("derive failed"); } })), /derived files weren't written: derive failed/);
  await assert.rejects(run.saveForPack(...fake({ prepare: async () => { throw new Error("no such command"); } })), /pack's preparation failed: no such command/);
});

test("parsed compares: a World Editor save the codecs don't give back is ERROR for that file", () => {
  assert.deepEqual(core.verifyOutcome("ok   /w/we.w3x — 17 files, 9 via codecs\n"), {});
  assert.deepEqual(core.verifyOutcome("FAIL /w/we.w3x — mismatched: war3map.w3i, war3map.doo\n"), { mismatched: ["war3map.w3i", "war3map.doo"] });
  assert.deepEqual(core.verifyOutcome("FAIL /w/we.w3x — bad header\n"), { error: "bad header" });
  const files = [
    { file: "war3map.w3i", kind: "parsed", status: "MATCH", count: 0, diffs: [] },
    { file: "war3map.w3e", kind: "w3e", status: "MATCH", count: 0, diffs: [] },
    { file: "war3map.doo", kind: "parsed", status: "MATCH", count: 0, diffs: [] },
  ];
  const r = core.applyRoundtrip(files, { mismatched: ["war3map.w3i", "war3map.w3e"] });
  assert.equal(r[0].status, "ERROR");
  assert.match(r[0].diffs[0].text, /doesn't come back the same/);
  assert.equal(r[1].status, "MATCH", "not a parsed compare");
  assert.equal(r[2].status, "MATCH", "control: a file that round-trips");
  assert.equal(core.runOutcome([{ name: "s", files: r, error: null }]).code, 2);
  assert.ok(core.applyRoundtrip(files, { error: "x" }).filter((f) => f.kind === "parsed").every((f) => f.status === "ERROR"));
  assert.deepEqual(core.applyRoundtrip(files, {}), files, "control: nothing to say");
});

// [Merged] Second lockWork test merged into "the work folder's lock" test above.

// ---------------------------------------------------------------- 13: second review round of 2026-11-17 (fix-we-infra)

const textReader = (text) => ({ has: () => true, listed: () => true, text: () => text, bytes: () => Buffer.from(text), unpackedAs: () => "text" });

test("lines that match nothing in a save are ERROR, not two empty texts that match", () => {
  const e = (lines, as = "text-set") => ({ file: "war3map.j", as, expect: "match", tolerance: 0, ignore: [], lines });
  const we = textReader("call A()\ncall SetDestructableVertexColor(x)\n"), none = textReader("call A()\n");
  const both = core.compareEntry(e("SetDestructableVertexColour"), we, we);
  assert.equal(both.status, "ERROR", "a typo matches nothing on either side");
  assert.match(both.diffs[0].text, /matches no line/);
  assert.equal(core.compareEntry(e("SetDestructableVertexColor", "text"), we, none).status, "ERROR", "one side without the lines");
  assert.equal(runOutcomeOf(both).code, 2);
  // Control: lines both saves have match.
  assert.equal(core.compareEntry(e("SetDestructableVertexColor"), we, we).status, "MATCH");
});

const runOutcomeOf = (f) => core.runOutcome([{ name: "s", files: [f], error: null }]);

test("a text kind on a binary file (NUL bytes) is ERROR: its bytes split at LF compare nothing meaningful", () => {
  const bin = { has: () => true, listed: () => true, text: () => "W3E!\0\0\nab", bytes: () => Buffer.from("W3E!\0\0\nab"), unpackedAs: () => "raw" };
  for (const as of ["text", "text-set", "text-exact"]) {
    const r = core.compareEntry({ file: "war3map.w3e", as, expect: "match", tolerance: 0, ignore: [] }, bin, bin);
    assert.equal(r.status, "ERROR", as);
    assert.match(r.diffs[0].text, /binary.*NUL/);
  }
  // Control: the codecs' text of it (war3map.w3e.txt) compares as text.
  assert.equal(core.compareEntry({ file: "war3map.w3e", as: "text", expect: "match", tolerance: 0, ignore: [] }, textReader("w3e 11\n"), textReader("w3e 11\n")).status, "MATCH");
});

test("tolerance per path: the longest matching pattern wins, default for the rest; the number form is unchanged", () => {
  const we = { camera: { x: 100, y: 100 }, doodads: [{ angle: 1, z: 10 }] }, st = { camera: { x: 103, y: 100.5 }, doodads: [{ angle: 1.5, z: 10.5 }] };
  // One number for all hides the angle (0.5) under the camera's 4.
  assert.equal(diffJson(we, st, 10, 4).count, 0);
  const per = diffJson(we, st, 10, { camera: 4, "doodads[].z": 1, default: 0 });
  assert.deepEqual(per.diffs.map((d) => d.path), ["doodads[0].angle"], "only the angle, outside both patterns, differs");
  // The longer pattern wins over a shorter one that also matches.
  assert.deepEqual(diffJson(we, st, 10, { doodads: 1, "doodads[].z": 0 }).diffs.map((d) => d.path), ["camera.x", "camera.y", "doodads[0].z"]);
  assert.equal(diffJson(we, st, 10, { default: 4 }).count, 0, "default alone is the number form");
  // In a spec: checked; refused on kinds without numbers to compare.
  const ok = parseSpec({ ...good(), compare: [{ file: "war3map.w3c", as: "parsed", tolerance: { "cameras[].x": 4, default: 0.01 } }] }, "/s");
  assert.deepEqual(ok.compare[0].tolerance, { "cameras[].x": 4, default: 0.01 });
  for (const bad of [{}, { a: -1 }, { a: "1" }, [1]]) assert.throws(() => parseSpec({ ...good(), compare: [{ file: "a.doo", as: "parsed", tolerance: bad }] }, "/s"), /tolerance/, JSON.stringify(bad));
  assert.throws(() => parseSpec({ ...good(), compare: [{ file: "a.j", as: "text", tolerance: { a: 1 } }] }, "/s"), /no effect/);
  assert.equal(compareFile("f", "text", { text: "a" }, { text: "a" }, 10, { a: 1 }).status, "ERROR", "compareFile refuses it too");
  // The minimap: an object tolerance still only reaches the block colours.
  const mm = (w, c) => ({ json: { width: w, height: 16, blocks: { "0,0": c } } });
  assert.equal(compareFile("m", "minimap", mm(16, [10, 10, 10]), mm(16, [12, 10, 10]), 10, { default: 3 }).status, "MATCH");
  assert.equal(compareFile("m", "minimap", mm(16, [10, 10, 10]), mm(32, [10, 10, 10]), 10, { default: 30 }).status, "DIFFERS", "control: the size is exact");
});

test("checkoutFiles: the files a --type text or an eval names in the checkouts; a missing one is the spec's error, naming its generator", () => {
  const vars = { REPO: "/r", MAIN: "/m" };
  const raw = {
    ...good(),
    we: { steps: [["--type", "${REPO_WE}\\target\\import-modes\\Rabbit.mdx"], "--type ${MAIN_WE}\\tests\\a b.wav", ["--key", "${REPO}/x"]] },
    studio: { steps: [{ eval: "w3.window.pickFiles = async () => ['${REPO}/target/import-modes/Rabbit.mdx', \"${MAIN}/f/beep.wav\"]; x(`${other}`)" }] },
  };
  const s = parseSpec(raw, "/s", vars);
  assert.deepEqual(s.files.sort(), [join("/m", "f", "beep.wav"), join("/m", "tests", "a"), join("/r", "target", "import-modes", "Rabbit.mdx")].sort());
  // Control: a spec naming no checkout file has none.
  assert.deepEqual(parseSpec(good(), "/s", vars).files, []);
  // A missing helper of target/ names the make-*.mjs that writes it, as a missing input map does.
  const repoDir = resolve(repoPath("tests"), "..");
  const msg = run.missingInput(join(repoDir, "target", "import-modes", "Rabbit.mdx"), repoDir, "file");
  assert.match(msg, /^no file at .*Rabbit\.mdx \(made by node tests\/fixtures\/we-specs\/make-import-modes\.mjs/);
});

test("an --open step's map is a path as input.map's, and one of the files the spec needs", () => {
  const vars = { REPO: "/r", MAIN: "/m" };
  const s = parseSpec({ ...good(), we: { steps: [["--open", "${REPO}/target/paste-cliff/b.w3x"], "--open c.w3x", ["--key", "${REPO}/x"]] } }, "/s", vars);
  // Each is waited for; only --open's path is filled in.
  // Compared as paths of this platform: on Windows a path that was already absolute keeps its '/' (the same file).
  const same = (steps) => steps.map((st) => (st[0] === "--open" ? [st[0], normalize(st[1])] : st));
  assert.deepEqual(same(s.we.steps), [["--open", join("/r", "target", "paste-cliff", "b.w3x")], ["--wait-ready"], ["--open", resolve("/s", "c.w3x")], ["--wait-ready"], ["--key", "${REPO}/x"]]);
  assert.deepEqual(s.files.map(normalize).sort(), [join("/r", "target", "paste-cliff", "b.w3x"), resolve("/s", "c.w3x")].sort());
  assert.throws(() => parseSpec({ ...good(), we: { steps: [["--open", "${NOPE}/b.w3x"]] } }, "/s", vars), /unknown \$\{NOPE\}/);
});

test("we options: freshEditor, expectCrash and prefs are checked; prefs key the editor group; an unknown we key is refused", () => {
  const s = parseSpec({ ...good(), we: { freshEditor: true, expectCrash: true, prefs: { Misc: { "Enforce Water Limits": "false", "Undo Limit": 0 } } } }, "/s");
  assert.equal(s.we.freshEditor, true);
  assert.equal(s.we.expectCrash, true);
  assert.deepEqual(s.we.prefs, ["Misc/Enforce Water Limits=false", "Misc/Undo Limit=0"]);
  const plain = parseSpec(good(), "/s");
  assert.deepEqual([plain.we.freshEditor, plain.we.expectCrash, plain.we.prefs], [false, false, []]);
  assert.notEqual(core.weGroupKey(s), core.weGroupKey(plain), "other prefs: another we-drive process");
  assert.equal(core.weGroupKey(parseSpec({ ...good(), we: { freshEditor: true } }, "/s")), core.weGroupKey(plain), "control: freshEditor alone stays in the group (its own editor, same process)");
  assert.notEqual(core.weGroupKey(parseSpec({ ...good(), we: { mode: "hd" } }, "/s")), core.weGroupKey(plain));
  for (const [we, re] of [[{ fresh: true }, /unknown we\.fresh/], [{ freshEditor: "yes" }, /freshEditor is true or false/], [{ prefs: { Misc: "x" } }, /we\.prefs/], [{ prefs: { Misc: { "a=b": "1" } } }, /key name/], [{ prefs: { "a/b": { k: "1" } } }, /section name/], [{ prefs: { Misc: { k: "1\n2" } } }, /one line/]]) {
    assert.throws(() => parseSpec({ ...good(), we }, "/s"), re, JSON.stringify(we));
  }
});

test("weDriveSteps: --close after the last spec, after an expectCrash, before a freshEditor, after each with restart", () => {
  const spec = (name, we = {}) => ({ name, we: { steps: [["--key", "d"]], freshEditor: false, expectCrash: false, ...we } });
  const of = { mapOf: (s) => `${s.name}.w3x`, saveOf: (s) => `${s.name}-we.w3x` };
  const closesAfter = (args) => args.flatMap((a, i) => (a === "--close" ? [args[args.lastIndexOf("--save", i) + 1]] : []));
  assert.deepEqual(closesAfter(core.weDriveSteps([spec("a"), spec("b"), spec("c")], of)), ["c-we.w3x"], "control: one editor for all");
  assert.deepEqual(closesAfter(core.weDriveSteps([spec("a"), spec("b", { freshEditor: true }), spec("c")], of)), ["a-we.w3x", "c-we.w3x"]);
  assert.deepEqual(closesAfter(core.weDriveSteps([spec("a", { expectCrash: true }), spec("b")], of)), ["a-we.w3x", "b-we.w3x"]);
  assert.deepEqual(closesAfter(core.weDriveSteps([spec("a"), spec("b")], { ...of, restart: true })), ["a-we.w3x", "b-we.w3x"]);
  assert.deepEqual(core.weDriveSteps([spec("a")], of), ["--map", "a.w3x", "--wait-ready", "--key", "d", "--save", "a-we.w3x", "--close"]);
});

test("we.save shadows: the save is File > Calculate Shadows and Save Map (--save-shadows), counted as the spec's save", () => {
  const s = parseSpec({ ...good(), we: { save: "shadows" } }, "/s");
  assert.equal(s.we.save, "shadows");
  assert.equal(parseSpec(good(), "/s").we.save, "plain", "control: Ctrl+S by default");
  assert.throws(() => parseSpec({ ...good(), we: { save: "calc" } }, "/s"), /we\.save is plain/);
  assert.throws(() => parseSpec({ ...good(), we: { steps: [["--save-shadows", "x.w3x"]] } }, "/s"), /done by we-compare itself/);
  const of = { mapOf: (x) => `${x.name}.w3x`, saveOf: (x) => `${x.name}-we.w3x` };
  assert.deepEqual(core.weDriveSteps([s], of), ["--map", `${s.name}.w3x`, "--wait-ready", "--save-shadows", `${s.name}-we.w3x`, "--close"]);
  assert.deepEqual(core.weOutcome(1, [{ step: "--map" }, { step: "--save-shadows", saved: true }, { step: "--close", closed: true }]).errors, [null]);
  assert.match(core.weOutcome(1, [{ step: "--map" }, { step: "--save-shadows", saved: false, dialogs: ["Error"] }]).errors[0], /save didn't finish/);
});

test("an editor of the wrong layout fails every spec with one message and none is run again; closes are reported", () => {
  const layout = "the editor's main window is at 0,0 1200x700, not 4,30 1352x937";
  const r = core.weOutcome(3, [{ step: "--map" }, { step: "--wait-ready", ready: false, layout }]);
  assert.deepEqual(r.rerun, [], "running the others again would meet the same window");
  for (const e of r.errors) assert.equal(e, `World Editor: ${layout}`);
  // Control: a map that wasn't shown for another reason runs the rest again.
  assert.deepEqual(core.weOutcome(3, [{ step: "--map" }, { step: "--wait-ready", ready: false, dialogs: ["Error"] }]).rerun, [1, 2]);
  const ok = core.weOutcome(2, [{ step: "--map" }, { step: "--save", saved: true }, { step: "--close", closed: true, answered: [] }, { step: "--map" }, { step: "--save", saved: true }, { step: "--close", closed: true, crashed: true }]);
  assert.deepEqual(ok.closes, ["clean", "crashed"]);
});

test("expectCrash: the crash on close is required (its absence is the error); seen, it is a note, not a failure", () => {
  assert.match(core.crashExpectation(true, "clean", null, null).error, /expectCrash: the editor closed without a crash/);
  assert.match(core.crashExpectation(true, null, null, null).error, /wasn't seen closing/);
  const seen = core.crashExpectation(true, "crashed", null, "World Editor: the World Editor crashed while closing");
  assert.equal(seen.error, null);
  assert.match(seen.warning, /as we\.expectCrash says/);
  // Controls: an earlier error stays; without expectCrash nothing changes (a crash stays the warning it was).
  assert.equal(core.crashExpectation(true, "clean", "World Editor: the save didn't finish", null).error, "World Editor: the save didn't finish");
  assert.deepEqual(core.crashExpectation(false, "clean", null, null), { error: null, warning: null });
  assert.deepEqual(core.crashExpectation(false, "crashed", null, "w"), { error: null, warning: "w" });
});

// ---------------------------------------------------------------- 13: expectCorners (2026-11-17, branch fix-we-stable)

/** A version 11 w3e of w x h corners from `corner(x, y)`: { ground, tex (texture | flags << 4), layer }, defaults 0. */
function w3eOf(w, h, corner) {
  const buf = w3eFile(w, h);
  for (let i = 0; i < w * h; i++) {
    const c = corner(i % w, Math.floor(i / w)) ?? {};
    buf.writeInt16LE(0x2000 + (c.ground ?? 0), 41 + i * 7);
    buf[41 + i * 7 + 4] = c.tex ?? 0;
    buf[41 + i * 7 + 6] = c.layer ?? 0;
  }
  return buf;
}
const w3eRun = (c, we, studio) => core.compareEntry(entry(c), fakeReader({ "war3map.w3e": { bytes: we } }), fakeReader({ "war3map.w3e": { bytes: studio } }));

test("expectCorners: the corners of a box, the fields, the values and the count are named; anything outside stays red", () => {
  const flat = w3eOf(8, 8, () => ({}));
  // The World Editor turns 4 corners of the box 2,2 to 5,5 to texture 1 (boundary-flags-wpm's second ground tile).
  const turned = new Set(["2,2", "3,4", "5,5", "4,2"]);
  const we = (extra = () => ({})) => w3eOf(8, 8, (x, y) => ({ ...(turned.has(`${x},${y}`) ? { tex: 1 } : {}), ...extra(x, y) }));
  const rule = { box: [2, 2, 5, 5], fields: ["texture"], we: 1, studio: 0, corners: [3, 5] };
  const spec = (rules) => ({ file: "war3map.w3e", as: "w3e", expect: "differs", expectCorners: rules });
  const ok = w3eRun(spec([rule]), we(), flat);
  assert.equal(ok.status, "DIFFERS");
  assert.ok(asExpected(ok), JSON.stringify(ok.expectMissing ?? ok.unexpected));
  assert.deepEqual(ok.cornerCounts, [4]);
  assert.match(formatReport({ name: "s", files: [ok] }), /expectCorners: \[0\] 4 corners \(wants 3 to 5\)/);
  // Controls, each of them red: a corner outside the box, another field in the box, another value, a count out of
  // range (too few: a World Editor step that missed; too many), nothing differing at all, the header differing.
  const outside = w3eRun(spec([rule]), we((x, y) => (x === 7 && y === 7 ? { tex: 1 } : {})), flat);
  assert.ok(!asExpected(outside));
  assert.deepEqual(outside.unexpected.paths, ["corners.7,7.texture"]);
  const blight = w3eRun(spec([rule]), we((x, y) => (x === 3 && y === 3 ? { tex: 0x20 } : {})), flat);
  assert.deepEqual(blight.unexpected.paths, ["corners.3,3.blight"]);
  const other = w3eRun(spec([rule]), we((x, y) => (x === 3 && y === 3 ? { tex: 2 } : {})), flat);
  assert.deepEqual(other.unexpected.paths, ["corners.3,3.texture"], "texture 2 is not the named value 1");
  const few = w3eRun(spec([{ ...rule, corners: [5, 8] }]), we(), flat);
  assert.ok(!asExpected(few));
  assert.match(few.expectMissing[0], /expectCorners\[0\] \(texture in 2,2 to 5,5\): 4 corners, wants 5 to 8/);
  assert.ok(!asExpected(w3eRun(spec([{ ...rule, corners: [1, 3] }]), we(), flat)), "too many");
  assert.ok(!asExpected(w3eRun(spec([rule]), flat, flat)), "a MATCH is not the difference");
  const head = Buffer.from(we());
  head.write("A", 8, "latin1");
  assert.deepEqual(w3eRun(spec([rule]), head, flat).unexpected.paths, ["header.tileset"]);
});

test("expectCorners: a map-wide difference of one field by a constant, with a region where more may differ", () => {
  // water-floor-e: the World Editor lifts every corner by 512 and changes more round the click (2,2 to 3,3); Studio nothing.
  const studio = w3eOf(6, 6, () => ({ ground: -8192, layer: 1 }));
  const we = (odd) => w3eOf(6, 6, (x, y) => (x >= 2 && x <= 3 && y >= 2 && y <= 3 ? { ground: -7168, tex: 0x40, layer: 0 } : odd?.(x, y) ?? { ground: -7680, layer: 1 }));
  const rules = [
    { box: [2, 2, 3, 3], fields: ["ground", "wet", "layer"], corners: [4, 4] },
    { fields: ["ground"], delta: 512, corners: [32, 32] },
  ];
  const c = { file: "war3map.w3e", as: "w3e", expect: "differs", expectCorners: rules };
  const ok = w3eRun(c, we(), studio);
  assert.ok(asExpected(ok), JSON.stringify(ok.expectMissing ?? ok.unexpected));
  assert.deepEqual(ok.cornerCounts, [4, 32]);
  // Controls: one corner off by another amount, one with another field, and the "we"/"studio" values form of the rule.
  const off = w3eRun(c, we((x, y) => (x === 0 && y === 5 ? { ground: -7700, layer: 1 } : undefined)), studio);
  assert.deepEqual(off.unexpected.paths, ["corners.0,5.ground"]);
  assert.ok(!asExpected(off));
  const layer = w3eRun(c, we((x, y) => (x === 5 && y === 0 ? { ground: -7680, layer: 2 } : undefined)), studio);
  assert.deepEqual(layer.unexpected.paths, ["corners.5,0.layer"]);
  const values = [rules[0], { fields: ["ground"], we: -7680, studio: -8192, corners: [32, 32] }];
  assert.ok(asExpected(w3eRun({ ...c, expectCorners: values }, we(), studio)));
  assert.ok(!asExpected(w3eRun({ ...c, expectCorners: [rules[0], { ...values[1], we: -7000 }] }, we(), studio)));
});

test("expectCorners is checked when the spec is read: w3e and differs only, known fields, a box, a count that wants a corner", () => {
  const spec = (e) => ({ ...good(), compare: [{ file: "war3map.w3e", as: "w3e", expect: "differs", ...e }] });
  const rule = { box: [0, 0, 3, 3], fields: ["texture"], corners: [1, 4] };
  const parsed = parseSpec(spec({ expectCorners: [rule] }), "/s");
  assert.deepEqual(parsed.compare[0].expectCorners, [rule], "no allowlist entry needed: it names what differs");
  const bad = (e, re) => assert.throws(() => parseSpec(spec(e), "/s"), re, JSON.stringify(e));
  bad({ expectCorners: [] }, /expectCorners is a list of rules/);
  bad({ expectCorners: [{ ...rule, fields: ["variation"] }] }, /fields is a list of corner fields/);
  bad({ expectCorners: [{ ...rule, fields: [] }] }, /fields is a list/);
  bad({ expectCorners: [{ ...rule, box: [3, 0, 1, 3] }] }, /box is \[x0, y0, x1, y1\]/);
  bad({ expectCorners: [{ ...rule, corners: [4, 1] }] }, /corners is \[min, max\]/);
  bad({ expectCorners: [{ ...rule, corners: [0, 4] }] }, /no rule wants a corner/);
  bad({ expectCorners: [{ ...rule, delta: "512" }] }, /delta is a number/);
  bad({ expectCorners: [{ ...rule, area: 1 }] }, /unknown key area/);
  bad({ expect: "match", expectCorners: [rule] }, /goes with "expect": "differs"/);
  assert.throws(() => parseSpec({ ...good(), compare: [{ file: "war3map.w3e", as: "w3e-spread", expect: "differs", expectCorners: [rule] }] }, "/s"), /goes with "as": "w3e"/);
  // compareFile refuses it on another kind too (a spec made without parseSpec).
  assert.equal(compareFile("war3map.w3i", "parsed", { json: {} }, { json: { a: 1 } }, 10, 0, [], [], null, [rule]).status, "ERROR");
});

// ---------------------------------------------------------------- the renderer of the editor processes

test("--renderer auto: gpu for hd/de and full runs, software otherwise; the spec field forces; an explicit flag wins", () => {
  const pick = (o) => core.chooseRenderer(o);
  assert.equal(pick({ mode: "sd" }), "software");
  assert.equal(pick({ mode: "hd" }), "gpu");
  assert.equal(pick({ mode: "de" }), "gpu");
  assert.equal(pick({ mode: "sd", fullRun: true }), "gpu");
  // The spec's field beats auto, in both directions.
  assert.equal(pick({ mode: "hd", specRenderer: "software" }), "software");
  assert.equal(pick({ mode: "sd", specRenderer: "gpu" }), "gpu");
  assert.equal(pick({ mode: "hd", fullRun: true, specRenderer: "software" }), "software");
  // An explicit flag (or W3PROJ_WE_RENDERER) beats everything.
  assert.equal(pick({ asked: "software", mode: "hd", fullRun: true }), "software");
  assert.equal(pick({ asked: "gpu", mode: "sd", specRenderer: "software" }), "gpu");
  assert.throws(() => pick({ asked: "fast" }), /software, gpu or auto/);
  // parseArgs: default auto, the flag, a bad value.
  assert.equal(run.parseArgs(["a.json"]).renderer, process.env.W3PROJ_WE_RENDERER || "auto");
  assert.equal(run.parseArgs(["--renderer", "gpu", "a.json"]).renderer, "gpu");
  assert.throws(() => run.parseArgs(["--renderer", "fast", "a.json"]), /wants software, gpu or auto/);
});

test("a full run is the whole spec folder or a shard of it", () => {
  const all = ["/s/a.json", "/s/b.json", "/s/c.json"];
  assert.equal(core.isFullRun(all, all), true);
  assert.equal(core.isFullRun([...all].reverse(), all), true);
  assert.equal(core.isFullRun(["/s/a.json", "/s/b.json"], all), false);
  assert.equal(core.isFullRun(["/s/a.json"], all, { index: 1, count: 3 }), true);
  assert.equal(core.isFullRun([], []), false);
});

test("no hardware driver: we-drive's skip message is recognised (software fallback), other skips are not", () => {
  const msg = "no hardware Vulkan driver for --renderer gpu (a manifest other than lavapipe's in /usr/share/vulkan/icd.d)";
  assert.equal(core.gpuMissing(msg), msg);
  assert.equal(core.gpuMissing("no lavapipe Vulkan driver (lvp_icd*.json)"), null);
  assert.equal(core.gpuMissing(undefined), null);
});

test("we.renderer is software or gpu, we.why is text, and a spec with another renderer is another editor process", () => {
  const spec = (we) => core.parseSpecFile(JSON.stringify({ name: "r", input: { new: { name: "x", width: 32, height: 32 } }, we, compare: [{ file: "war3map.w3i" }] }), "r.json", {});
  assert.equal(spec({ mode: "hd", renderer: "software", why: "picture" })[0].we.renderer, "software");
  assert.equal(spec({})[0].we.renderer, null);
  assert.throws(() => spec({ renderer: "fast" }), /we.renderer is software or gpu/);
  assert.throws(() => spec({ why: 3 }), /we.why is text/);
  assert.notEqual(core.weGroupKey(spec({ mode: "hd" })[0]), core.weGroupKey(spec({ mode: "hd", renderer: "software" })[0]));
});

test("we.nullAudio: true or false (default false); specs with it get another we-drive process", () => {
  const spec = (we) => core.parseSpecFile(JSON.stringify({ name: "r", input: { new: { name: "x", width: 32, height: 32 } }, we, compare: [{ file: "war3map.w3i" }] }), "r.json", {});
  assert.equal(spec({ nullAudio: true })[0].we.nullAudio, true);
  assert.equal(spec({})[0].we.nullAudio, false);
  assert.throws(() => spec({ nullAudio: "yes" }), /we.nullAudio is true or false/);
  assert.notEqual(core.weGroupKey(spec({})[0]), core.weGroupKey(spec({ nullAudio: true })[0]));
  assert.equal(core.weGroupKey(spec({ nullAudio: false })[0]), core.weGroupKey(spec({})[0]), "control: false is the default");
});

test("--frame-cap and we.frameCap: the flag wins, else the spec's, else we-drive's default; another cap is another editor process", () => {
  const spec = (we) => core.parseSpecFile(JSON.stringify({ name: "r", input: { new: { name: "x", width: 32, height: 32 } }, we, compare: [{ file: "war3map.w3i" }] }), "r.json", {});
  assert.equal(spec({ frameCap: 0, why: "timed drags" })[0].we.frameCap, 0);
  assert.equal(spec({})[0].we.frameCap, null);
  for (const bad of [-1, 2.5, "10", 10000]) assert.throws(() => spec({ frameCap: bad }), /we.frameCap is a whole number/, String(bad));
  assert.notEqual(core.weGroupKey(spec({})[0]), core.weGroupKey(spec({ frameCap: 0 })[0]));
  assert.equal(core.weGroupKey(spec({ frameCap: 20 })[0]), core.weGroupKey(spec({ frameCap: 20 })[0]));
  assert.equal(core.chooseFrameCap({}), null, "we-drive's own default");
  assert.equal(core.chooseFrameCap({ specCap: 0 }), 0);
  assert.equal(core.chooseFrameCap({ asked: 10, specCap: 0 }), 10, "the flag wins");
  assert.equal(core.chooseFrameCap({ asked: 0, specCap: 20 }), 0);
  assert.equal(run.parseArgs(["a.json"]).frameCap, undefined);
  assert.equal(run.parseArgs(["--frame-cap", "0", "a.json"]).frameCap, 0);
  assert.throws(() => run.parseArgs(["--frame-cap", "x", "a.json"]), /--frame-cap wants a whole number/);
});

test("a palette setting that stays for the editor's session (the brush shape) is set back by the spec that sets it, else the spec is refused", () => {
  const steps = (...clicks) => [["--key", "t"], ...clicks.map((c) => ["--click", c]), ["--sleep", "1500"]];
  assert.deepEqual(core.togglesLeft(steps("1456,569", "1424,624", "748,500")).map((t) => t.awayIs), ["square"]);
  assert.deepEqual(core.togglesLeft(steps("1424,624", "748,500", "1392,624")), [], "set back after the stroke");
  assert.deepEqual(core.togglesLeft(steps("1392,624", "748,500")), [], "control: the circle alone");
  assert.deepEqual(core.togglesLeft(steps("748,500")), [], "control: no shape click");
  assert.deepEqual(core.togglesLeft(steps("1392,624", "1424,624", "748,500")).length, 1, "the last shape click counts");
  const we = (s) => ({ ...good(), we: { steps: s } });
  assert.throws(() => parseSpec(we(steps("1424,624", "748,500")), "/s"), /brush shape square \(--click 1424,624\).*click 1392,624/);
  assert.throws(() => parseSpec(we(["--key t", "--click 1424,624"]), "/s"), /brush shape square/, "the string form of a step too");
  assert.doesNotThrow(() => parseSpec(we(steps("1424,624", "748,500", "1392,624")), "/s"));
});

// ---------------------------------------------------------------- Studio's page dying mid-run

/** A fake Studio driver: each start is a new session; `dies(session, spec)` says when a session's page is gone. */
function fakeStudio(dies) {
  const log = { starts: 0, stops: [], packed: [], startArgs: [], unpacked: [] };
  const start = async (args) => {
    log.startArgs.push(args);
    const session = ++log.starts;
    let current = null;
    let gone = false;
    return {
      stop: async () => { log.stops.push(session); },
      page: {
        async evaluate(expr) {
          if (gone) throw new Error("WebDriver /execute/async: session deleted because of page crash or hang");
          if (expr.includes("project_unpack")) log.unpacked.push(JSON.parse(/ map: ("(?:[^"\\]|\\.)*")/.exec(expr)[1]));
          const root = / dir: "([^"]*)"/.exec(expr)?.[1];
          if (root) current = root.split(/[\\/]+/).at(-2); // a Windows path comes JSON-escaped with backslashes
          if (current && dies(session, current) && expr.includes("project_pack")) { gone = true; throw new Error("WebDriver /execute/async: session deleted because of page crash or hang"); }
          if (expr.includes("w3.workspace.project()?.root ===")) return true;
          if (expr.includes("w3.workspace.project()?.root")) return "/p";
          const out = / output: "([^"]*)"/.exec(expr)?.[1];
          if (out) { writeFileSync(out, "x"); log.packed.push([session, current]); }
          return undefined;
        },
      },
    };
  };
  return { log, start };
}

function studioSpecs(work, names) {
  const map = join(work, "in.w3x");
  writeFileSync(map, "m");
  return names.map((name) => ({ name, input: { map }, studio: { settings: {}, steps: [] }, exports: [] }));
}

test("Studio: a spec whose page died is ERROR, Studio is stopped and restarted, and the next spec runs on the new session", async () => {
  const work = scratchDir("we-compare-studio-restart-");
  const specs = studioSpecs(work, ["a", "b", "c"]);
  const { log, start } = fakeStudio((session, spec) => session === 1 && spec === "b");
  await run.runStudio(specs, { work }, null, { start, build: () => {}, maxRestarts: 3 });
  assert.equal(specs[0].error, undefined);
  assert.match(specs[1].error, /^Studio: .*session deleted because of page crash or hang/);
  assert.equal(specs[2].error, undefined);
  assert.deepEqual(log.packed.map(([s, n]) => `${s}:${n}`), ["1:a", "2:c"]);
  assert.equal(log.starts, 2);
  assert.deepEqual(log.stops, [1, 2]);
});

test("Studio: the app reaches the whole work folder and unpacks the spec's copy, not the input map where it lies", async () => {
  const work = scratchDir("we-compare-studio-scope-");
  const outside = scratchDir("we-compare-studio-scope-input-");
  const map = join(outside, "in.w3x");
  writeFileSync(map, "m");
  const specs = [{ name: "a", input: { map }, studio: { settings: {}, steps: [] }, exports: [] }];
  const { log, start } = fakeStudio(() => false);
  await run.runStudio(specs, { work }, null, { start, build: () => {}, maxRestarts: 0 });
  assert.equal(specs[0].error, undefined);
  // The app's file scope (scope.rs W3PROJ_SCOPE_EXTRA) since 2026-12-03 refuses a map outside it.
  assert.equal(resolve(log.startArgs[0].env?.W3PROJ_SCOPE_EXTRA ?? ""), resolve(work));
  assert.equal(log.unpacked.length, 1);
  assert.equal(resolve(log.unpacked[0]), resolve(work, "a", "input.w3x"));
  assert.notEqual(resolve(log.unpacked[0]), resolve(map));
});

test("Studio: restarts are capped, the specs after the cap are ERROR, and a non-crash failure restarts nothing", async () => {
  const work = scratchDir("we-compare-studio-cap-");
  const specs = studioSpecs(work, ["a", "b", "c", "d", "e"]);
  const { log, start } = fakeStudio(() => true);
  await run.runStudio(specs, { work }, null, { start, build: () => {}, maxRestarts: 2 });
  assert.equal(log.starts, 3);
  assert.deepEqual(log.stops, [1, 2, 3]);
  for (const s of specs) assert.ok(s.error, s.name);
  assert.match(specs[3].error, /no more restarts/);
  assert.match(specs[4].error, /no more restarts/);
  assert.equal(core.pageGone(new Error("in the page: x is not defined")), false);
  assert.equal(core.pageGone(new Error("the app ended: its process 5 is gone")), true);
  assert.equal(core.pageGone(new Error("the connection to the page closed")), true);
});
