// The checkpoint extension through its own commands and timer, on a made-up app: a checkpoint a
// command asks for exists before it returns, also while an automatic one is being made, and an
// automatic one never lands in a project opened while it was looking at the old one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { waitUntil } from "../../lib/testhelpers/testutil";
import type { ExtensionContext, FileInfo, ProjectInfo, W3Api } from "../../extensions/api";
import { joinPath } from "../../lib/paths";
import { activate } from "./index";

type Gate = { promise: Promise<void>; open: () => void };
const gate = (): Gate => {
  let open = () => {};
  const promise = new Promise<void>((r) => { open = r; });
  return { promise, open };
};

// [Refactored] Virtual clock + immediate positive-delay timer: eliminates ~6.9s of real 1-second wall-clock waits
// in `while (\`${project.root}|${name}\` === last)` while still exercising the exact collision-retry loop.
const RealDate = globalThis.Date;
const realSetTimeout = globalThis.setTimeout;
let virtualNow = new RealDate(2026, 10, 21, 12, 0, 0, 100).getTime();
let earlyTimerStepMs = 0;

test.before(() => {
  const FakeDate = function (this: unknown, ...args: unknown[]) {
    if (args.length === 0) return new RealDate(virtualNow);
    return new (RealDate as unknown as new (...a: unknown[]) => Date)(...args);
  } as unknown as DateConstructor;
  Object.setPrototypeOf(FakeDate, RealDate);
  Object.defineProperty(FakeDate, "prototype", { value: RealDate.prototype });
  FakeDate.now = () => virtualNow;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  globalThis.Date = FakeDate;
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms && ms > 0) virtualNow += earlyTimerStepMs > 0 ? earlyTimerStepMs : ms;
    return realSetTimeout(fn, 0, ...args);
  }) as unknown as typeof setTimeout;
});

test.after(() => {
  globalThis.Date = RealDate;
  globalThis.setTimeout = realSetTimeout;
});

const turn = () => new Promise<void>((r) => realSetTimeout(r, 0));

/** A project at `root` whose packed map is `<root>\build\Map.w3x`. */
const project = (root: string) => ({ root, default_output: `${root}\\build\\Map.w3x` }) as unknown as ProjectInfo;

/** `existing`: checkpoint files already in C:\one\build\checkpoints. `keep`: the setting. */
/** `busy`: the map keeps changing and a checkpoint is due at every look (interval 0). */
/** `minutes`: the interval setting (with `busy`). `ignore`: a warning stays on the screen, unanswered. */
/** `modified`: last writes fs_stat gives, by name below build/checkpoints (others: no such file). */
function fakeApp(opts: { existing?: string[]; keep?: number; failDelete?: boolean; failCopy?: boolean; busy?: boolean; answer?: string; minutes?: number; ignore?: boolean; modified?: Record<string, number> } = {}) {
  let current: ProjectInfo | null = project("C:\\one");
  const files: FileInfo[] = [{ path: "map/war3map.w3e", size: 10, modified: Date.now() + (opts.busy ? 3_600_000 : 0) }];
  const log: string[] = [];
  const commands = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  /** Checkpoint files on disk, by full path. */
  const disk = new Set((opts.existing ?? []).map((n) => joinPath(FOLDER, n)));
  /** Other files by full path (the project's, and what is kept beside a checkpoint), with their text. */
  const files2 = new Map<string, string>();
  /** project_pack calls wait on these when set, in order. */
  const packGates: Gate[] = [];
  /** listFolder waits on this when set. */
  let listGate: Gate | null = null;
  /** What listing the checkpoint folder fails with now (a backend call rejects with a string); null: it doesn't. */
  let listFailure: () => string | null = () => null;
  /** Runs while the editors close for a restore (the user opening another project, say). */
  let duringClose: () => void = () => {};
  /** Run while the AI tool's question waits, and while the rebuilds settle after it. */
  let duringQuestion: () => void = () => {}, duringSettle: () => void = () => {};
  /** The files with unsaved changes. */
  let unsaved: string[] = [];
  /** Runs while the map files are being replaced from the checkpoint. */
  let duringSync: () => Promise<void> = async () => {};
  /** What the restore picks. */
  let pick = "";
  /** What the restore offered, at its last quick pick. */
  let offered: { label: string; description?: string; value: string }[] = [];
  let tick: (() => void) | null = null;
  const none = { dispose() {} };
  const warnings: { m: string; b: string[] }[] = [];
  const w3 = {
    output: { channel: () => ({ append: (s: string) => log.push(`out ${s}`) }) },
    workspace: {
      project: () => current,
      files: () => files,
      onDidChange: () => none,
      exists: async (path: string) => [...files2.keys()].some((p) => p === path || p.startsWith(`${path}\\`)),
      listFolder: async (folder: string) => {
        const g = listGate;
        if (g) await g.promise;
        const failure = folder === FOLDER ? listFailure() : null;
        if (failure) throw failure;
        return [...disk, ...files2.keys()].filter((p) => p.startsWith(`${folder}\\`)).map((p) => p.slice(folder.length + 1).replace(/\\/g, "/"));
      },
    },
    settings: { get: (key: string) => (key === "checkpoints.keep" ? opts.keep : key === "checkpoints.intervalMinutes" && opts.busy ? opts.minutes ?? 0 : undefined) },
    backend: {
      invoke: async (cmd: string, a: { root: string; output?: string; path?: string }) => {
        if (cmd === "project_pack") {
          log.push(`pack start ${a.output}`);
          const g = packGates.shift();
          if (g) await g.promise;
          disk.add(a.output!);
          log.push(`pack done ${a.output}`);
          return null;
        }
        if (cmd === "fs_stat") {
          const name = String(a.path).slice(`${FOLDER}\\`.length);
          const modified = opts.modified?.[name];
          return modified === undefined ? null : { size: 1, modified };
        }
        if (cmd === "fs_delete" && opts.failDelete) throw new Error("access denied");
        if (cmd === "fs_delete") { disk.delete(a.path!); files2.delete(a.path!); }
        if (cmd === "fs_copy") {
          const c = a as unknown as { from: string; to: string };
          if (opts.failCopy && c.to.includes(".extra")) throw new Error("disk full");
          files2.set(c.to, files2.get(c.from) ?? "");
        }
        if (cmd === "fs_write_text") files2.set(a.path!, String((a as unknown as { text: string }).text));
        if (cmd !== "fs_copy" && cmd !== "fs_write_text" && !String(a.path).includes(".extra")) log.push(`${cmd} ${a.path}`);
        return null;
      },
    },
    commands: {
      execute: async (id: string, arg?: unknown) => {
        log.push(`command ${id}`);
        if (id === "w3.terrain.settle") duringSettle();
        if (id !== "w3.project.syncFromMap") return;
        log.push(`sync ${disk.has(String(arg)) ? "from" : "FROM MISSING"} ${String(arg)}`);
        await duringSync();
        if (!disk.has(String(arg))) log.push(`sync lost ${String(arg)}`);
      },
      register: (id: string, fn: (...a: unknown[]) => Promise<unknown>) => { commands.set(id, fn); return none; },
    },
    views: { register: () => none, refresh: () => {}, show: async () => {} },
    mcp: { registerTool: (name: string, fn: (args: Record<string, unknown>) => Promise<unknown>) => { tools.set(name, fn); return none; } },
    editors: {
      saveAll: async () => {}, unsavedPaths: () => unsaved,
      closeAll: async () => { log.push("closed all"); duringClose(); }, closeAllAsking: async () => { duringClose(); return true; },
    },
    window: {
      showInfo: async () => undefined, showError: async () => undefined, showWarning: async (m: string, ...b: string[]) => { if (b.includes("Restore")) return "Restore"; warnings.push({ m, b }); if (opts.ignore) await new Promise(() => {}); return opts.answer; }, confirm: async () => { duringQuestion(); return true; },
      quickPick: async (items: typeof offered) => { offered = items; return items.find((i) => i.value === pick); },
    },
  } as unknown as W3Api;
  const ctx = { subscriptions: [] as { dispose(): void }[] } as unknown as ExtensionContext;
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((fn: () => void) => { tick = fn; return 0; }) as unknown as typeof setInterval;
  try { activate(w3, ctx); } finally { globalThis.setInterval = realSetInterval; }
  return {
    log, commands, tools, packGates, disk, files2, warnings,
    offered: () => offered,
    setList: (g: Gate | null) => { listGate = g; },
    failList: (f: () => string | null) => { listFailure = f; },
    setPick: (name: string) => { pick = name; },
    onClose: (f: () => void) => { duringClose = f; },
    onSync: (f: () => Promise<void>) => { duringSync = f; },
    onQuestion: (f: () => void) => { duringQuestion = f; },
    onSettle: (f: () => void) => { duringSettle = f; },
    edit: (path: string) => { unsaved = [path]; },
    open: (p: ProjectInfo | null) => { current = p; },
    tick: () => tick!(),
    dispose: () => ctx.subscriptions.forEach((s) => s.dispose()),
  };
}

const packs = (log: string[], what: "start" | "done") => log.filter((l) => l.startsWith(`pack ${what}`));

test("a checkpoint asked for while an automatic one runs is made after it, before the command returns", async () => {
  const app = fakeApp();
  const auto = gate();
  app.packGates.push(auto);
  app.tick();
  for (let i = 0; i < 5 && !packs(app.log, "start").length; i++) await turn();
  assert.equal(packs(app.log, "start").length, 1, "the automatic checkpoint is running");

  let returned = false;
  const asked = app.commands.get("w3.checkpoints.create")!({ quiet: true }).then(() => { returned = true; });
  for (let i = 0; i < 5; i++) await turn();
  assert.equal(returned, false, "the command waits while the automatic one is still packing");

  auto.open();
  await asked;
  assert.equal(packs(app.log, "done").length, 2, "a fresh checkpoint of its own, after the running one");
  const [first, second] = packs(app.log, "start");
  assert.ok(app.log.indexOf(second) > app.log.indexOf(packs(app.log, "done")[0]), "started after the automatic one finished");
  assert.notEqual(first.slice("pack start ".length), second.slice("pack start ".length), "its own file, not the automatic one's");
  app.dispose();
});

test("two commands asking at once each get their own checkpoint", async () => {
  const app = fakeApp();
  const create = app.commands.get("w3.checkpoints.create")!;
  await Promise.all([create({ quiet: true }), create({ quiet: true })]);
  const done = packs(app.log, "done");
  assert.equal(done.length, 2);
  assert.equal(new Set(done).size, 2, "different files");
  app.dispose();
});

test("an automatic checkpoint started for one project never packs the project opened during its look", async () => {
  const app = fakeApp();
  const list = gate();
  app.setList(list);
  app.tick();
  await turn();
  app.open(project("C:\\two"));
  app.setList(null);
  list.open();
  for (let i = 0; i < 10; i++) await turn();
  assert.deepEqual(packs(app.log, "start").filter((l) => l.includes("C:\\two")), [], "nothing packed into the new project");
  app.dispose();
});

test("control: with nothing in the way, the automatic checkpoint packs its project", async () => {
  const app = fakeApp();
  app.tick();
  for (let i = 0; i < 10 && !packs(app.log, "done").length; i++) await turn();
  assert.equal(packs(app.log, "done").length, 1);
  assert.match(packs(app.log, "done")[0], /^pack done C:\\one\\build\\checkpoints\\Map \d{4}-\d\d-\d\d \d\d-\d\d-\d\d[+-]\d{4}\.w3x$/);
  app.dispose();
});

const OLDEST = "Map 2020-01-01 10-00-00.w3x", NEWER = "Map 2020-01-02 10-00-00.w3x";
const FOLDER = "C:\\one\\build\\checkpoints";
const syncs = (log: string[]) => log.filter((l) => l.startsWith("sync "));

test("restoring the oldest kept checkpoint: the checkpoint made first doesn't prune it away before it's read", async () => {
  for (const how of ["command", "tool"] as const) {
    const app = fakeApp({ existing: [OLDEST, NEWER], keep: 2 });
    app.setPick(OLDEST);
    if (how === "command") await app.commands.get("w3.checkpoints.restore")!();
    else await app.tools.get("restore_checkpoint")!({ name: OLDEST });
    assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\${OLDEST}`], how);
    assert.equal(packs(app.log, "done").length, 1, `${how}: what was there is kept first`);
    app.dispose();
  }
});

test("with keep = 1, restoring a checkpoint that isn't the newest still finds it", async () => {
  const app = fakeApp({ existing: [OLDEST], keep: 1 });
  app.setPick(OLDEST);
  await app.commands.get("w3.checkpoints.restore")!();
  assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\${OLDEST}`]);
  app.dispose();
});

test("an automatic checkpoint during a restore doesn't prune the chosen one either", async () => {
  const app = fakeApp({ existing: [OLDEST, NEWER], keep: 2, busy: true });
  app.setPick(OLDEST);
  // While the files are replaced, an automatic checkpoint comes due and is made.
  app.onSync(async () => {
    app.tick();
    // Within the restore's second it waits for the next one.
    await waitUntil(() => packs(app.log, "done").length >= 2, "the automatic checkpoint to be made", 3000);
  });
  await app.commands.get("w3.checkpoints.restore")!();
  assert.equal(packs(app.log, "done").length, 2, "the automatic one was made meanwhile");
  assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\${OLDEST}`]);
  assert.ok(app.disk.has(`${FOLDER}\\${OLDEST}`), "still there after the restore");
  app.dispose();
});

test("a project opened while the editors closed for a restore isn't restored into, nor checkpointed", async () => {
  for (const how of ["command", "tool"] as const) {
    const app = fakeApp({ existing: [OLDEST, NEWER], keep: 10 });
    app.setPick(OLDEST);
    app.onClose(() => app.open(project("C:\\two")));
    const run = how === "command" ? app.commands.get("w3.checkpoints.restore")!() : app.tools.get("restore_checkpoint")!({ name: OLDEST });
    await assert.rejects(run, /another project/i, how);
    assert.deepEqual(syncs(app.log), [], `${how}: nothing synced`);
    assert.deepEqual(packs(app.log, "start"), [], `${how}: nothing packed`);
    app.dispose();
  }
});

test("MCP restore_checkpoint: an edit made while the question waits, or while the rebuilds settle after it, stops it before a tab closes", async () => {
  for (const during of ["question", "settle", "nothing"] as const) {
    const app = fakeApp({ existing: [OLDEST, NEWER], keep: 10 });
    const type = () => app.edit("map/war3map.w3i.json");
    if (during === "question") app.onQuestion(type);
    if (during === "settle") app.onSettle(type);
    const run = app.tools.get("restore_checkpoint")!({ name: OLDEST });
    if (during === "nothing") {
      await run;
      assert.ok(app.log.includes("closed all"), "control: without an edit the tabs close and it restores");
      assert.equal(syncs(app.log).length, 1);
    } else {
      await assert.rejects(run, /Not restored: map\/war3map\.w3i\.json has unsaved changes/, during);
      assert.ok(!app.log.includes("closed all"), `${during}: no tab closed`);
      assert.deepEqual(syncs(app.log), [], `${during}: nothing synced`);
    }
    app.dispose();
  }
});

test("an old checkpoint that can't be deleted doesn't fail the new one; it's said in the output", async () => {
  const app = fakeApp({ existing: [OLDEST, NEWER], keep: 1, failDelete: true });
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.equal(packs(app.log, "done").length, 1);
  assert.ok(app.log.some((l) => l.startsWith("out ") && l.includes(OLDEST) && /access denied/.test(l)), app.log.join("\n"));
  app.dispose();
});

test("checkpoints recovered from an older version's stray files (build/checkpoints/recovered) count toward the number kept and are pruned, oldest first", async () => {
  const RECOVERED = "recovered\\Map 2019-01-01 10-00-00.w3x";
  // keep = 1: the new checkpoint stays, everything older goes, the recovered one too.
  const app = fakeApp({ existing: [OLDEST, NEWER, RECOVERED], keep: 1 });
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.ok(!app.disk.has(`${FOLDER}\\${RECOVERED}`), `the recovered checkpoint wasn't pruned: ${app.log.join("\n")}`);
  assert.ok(!app.disk.has(`${FOLDER}\\${OLDEST}`) && !app.disk.has(`${FOLDER}\\${NEWER}`), app.log.join("\n"));
  app.dispose();
  // keep = 3 of four: only the oldest goes, and that is the recovered one (2019), not a regular one.
  const some = fakeApp({ existing: [OLDEST, NEWER, RECOVERED], keep: 3 });
  await some.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.deepEqual(some.log.filter((l) => l.startsWith("fs_delete")), [`fs_delete ${FOLDER}\\${RECOVERED}`], some.log.join("\n"));
  assert.ok(some.disk.has(`${FOLDER}\\${OLDEST}`) && some.disk.has(`${FOLDER}\\${NEWER}`));
  some.dispose();
});

test("the Restore list offers recovered checkpoints after the others, timed by name or by last write, and restores one like a checkpoint", async () => {
  // As listFolder gives them: `/` between folders.
  const NAMED = "recovered/Map 2019-01-01 10-00-00.w3x", STRAY = "recovered/x.w3x", UNREAD = "recovered/y.w3x";
  const strayTime = new Date(2018, 5, 1, 12, 0, 0).getTime();
  const app = fakeApp({ existing: [OLDEST, NAMED, STRAY, UNREAD], keep: 2, modified: { [`recovered\\x.w3x`]: strayTime } });
  app.setPick(STRAY);
  await app.commands.get("w3.checkpoints.restore")!();
  const offered = app.offered();
  assert.deepEqual(offered.map((i) => i.value), [OLDEST, NAMED, STRAY, UNREAD], "checkpoints first, then the recovered ones newest first, the unreadable one last");
  assert.equal(offered[1].label, `${new Date(2019, 0, 1, 10, 0, 0).toLocaleString()} (recovered)`, "the time its name carries");
  assert.equal(offered[2].label, `${new Date(strayTime).toLocaleString()} (recovered)`, "a name without a time: the file's last write");
  assert.equal(offered[3].label, "unknown time (recovered)");
  // Restored through the same flow: a checkpoint of what's there first, then the files replaced from it.
  assert.equal(packs(app.log, "done").length, 1, "what was there is kept first");
  assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\recovered\\x.w3x`]);
  // Counted: keep = 2 holds OLDEST and the new one; the other recovered ones go, but not the one being restored.
  assert.deepEqual(app.log.filter((l) => l.startsWith("fs_delete")).sort(), [NAMED, UNREAD].map((n) => `fs_delete ${joinPath(FOLDER, n)}`).sort(), app.log.join("\n"));
  for (const n of [OLDEST, STRAY]) assert.ok(app.disk.has(joinPath(FOLDER, n)), `${n} still there`);
  app.dispose();
});

test("MCP list_checkpoints appends recovered ones (recovered: true, at null without a time); restore_checkpoint takes their names; nothing pruned within the number kept", async () => {
  const NAMED = "recovered/Map 2019-01-01 10-00-00.w3x", STRAY = "recovered/x.w3x", UNREAD = "recovered/y.w3x";
  const strayTime = new Date(2018, 5, 1, 12, 0, 0).getTime();
  const app = fakeApp({ existing: [OLDEST, NEWER, NAMED, STRAY, UNREAD], keep: 10, modified: { [`recovered\\x.w3x`]: strayTime } });
  const listed = (await app.tools.get("list_checkpoints")!({})) as { name: string; at: string | null; recovered?: boolean }[];
  assert.deepEqual(listed.map((c) => c.name), [NEWER, OLDEST, NAMED, STRAY, UNREAD]);
  assert.deepEqual(listed.map((c) => c.recovered), [undefined, undefined, true, true, true]);
  assert.equal(listed[3].at, new Date(strayTime).toLocaleString());
  assert.equal(listed[4].at, null);
  // A regular one still restores (control), a recovered one restores through the same flow, and nothing is pruned.
  await app.tools.get("restore_checkpoint")!({ name: OLDEST });
  await app.tools.get("restore_checkpoint")!({ name: STRAY });
  assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\${OLDEST}`, `sync from ${FOLDER}\\recovered\\x.w3x`]);
  for (const n of [NAMED, STRAY, UNREAD]) assert.ok(app.disk.has(joinPath(FOLDER, n)), `${n} still there`);
  await assert.rejects(app.tools.get("restore_checkpoint")!({ name: "recovered/nope.w3x" }), /no checkpoint/);
  app.dispose();
});

test("a project with only recovered checkpoints can still restore one", async () => {
  const NAMED = "recovered/Map 2019-01-01 10-00-00.w3x";
  const app = fakeApp({ existing: [NAMED], keep: 1 });
  app.setPick(NAMED);
  await app.commands.get("w3.checkpoints.restore")!();
  assert.deepEqual(syncs(app.log), [`sync from ${FOLDER}\\recovered\\Map 2019-01-01 10-00-00.w3x`]);
  // The restore kept the one it read (protected while it ran); the next checkpoint prunes it and the one made before
  // the restore, both older than the new one.
  assert.equal(app.log.filter((l) => l.startsWith("fs_delete")).length, 0, app.log.join("\n"));
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.equal(app.log.filter((l) => l.startsWith("fs_delete")).length, 2, app.log.join("\n"));
  assert.ok(!app.disk.has(joinPath(FOLDER, NAMED)));
  app.dispose();
});

test("a timer that fires early can't give two checkpoints the same name", async () => {
  const app = fakeApp();
  // [Refactored] Each timer wait advances virtualNow by only 400ms (firing early within the same second twice before
  // crossing the 1s boundary), testing the while-loop retry in <1ms instead of 2,000ms of real-time busy-waiting.
  earlyTimerStepMs = 400;
  try {
    const create = app.commands.get("w3.checkpoints.create")!;
    await Promise.all([create({ quiet: true }), create({ quiet: true }), create({ quiet: true })]);
  } finally { earlyTimerStepMs = 0; }
  const done = packs(app.log, "done");
  assert.equal(done.length, 3);
  assert.equal(new Set(done).size, 3, done.join("\n"));
  app.dispose();
});

const ROOT = "C:\\one";
const PATHING = `${ROOT}\\.w3proj\\pathing.json`;
const kept = (name: string, rel: string) => `${FOLDER}\\${name}.extra\\${rel}`;

test("a checkpoint keeps .w3proj/ and unnamed/ beside its pack, never what is a cache or a backup", async () => {
  const app = fakeApp();
  app.files2.set(PATHING, "old");
  app.files2.set(`${ROOT}\\unnamed\\a.bin`, "u");
  app.files2.set(`${ROOT}\\.w3proj\\derived\\x`, "cache");
  app.files2.set(`${ROOT}\\.w3proj\\replaced-scripts\\war3map.j`, "backup");
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  const name = packs(app.log, "done")[0].replace(`pack done ${FOLDER}\\`, "");
  assert.equal(app.files2.get(kept(name, ".w3proj\\pathing.json")), "old");
  assert.equal(app.files2.get(kept(name, "unnamed\\a.bin")), "u");
  assert.ok(app.files2.has(kept(name, ".complete")), "marked complete");
  assert.equal([...app.files2.keys()].filter((k) => k.includes(".extra")).length, 3, "no cache, no backup");
  app.dispose();
});

test("control: a restore brings back the pathing override and removes a file the checkpoint didn't have; one without them keeps what is there", async () => {
  const app = fakeApp({ existing: [OLDEST] });
  // A checkpoint made by this version: its extras are kept, complete.
  app.files2.set(kept(OLDEST, ".w3proj\\pathing.json"), "then");
  app.files2.set(kept(OLDEST, ".complete"), "");
  app.files2.set(PATHING, "newer");
  app.files2.set(`${ROOT}\\.w3proj\\formats\\new.json`, "later");
  app.setPick(OLDEST);
  await app.commands.get("w3.checkpoints.restore")!();
  assert.equal(app.files2.get(PATHING), "then");
  assert.ok(!app.files2.has(`${ROOT}\\.w3proj\\formats\\new.json`), "an override made after the checkpoint is gone");
  // Old checkpoint (no marker): left as they are, and the user is told.
  const old = fakeApp({ existing: [OLDEST] });
  old.files2.set(PATHING, "newer");
  old.setPick(OLDEST);
  const note = await old.tools.get("restore_checkpoint")!({ name: OLDEST });
  assert.equal(old.files2.get(PATHING), "newer");
  assert.match(String(note), /left as they are/);
  app.dispose(); old.dispose();
});

test("a checkpoint whose extras can't be kept fails, and leaves no pack or half folder behind", async () => {
  const app = fakeApp({ failCopy: true });
  app.files2.set(PATHING, "x");
  await assert.rejects(app.commands.get("w3.checkpoints.create")!({ quiet: true }), /couldn't be kept/);
  assert.equal([...app.disk].length, 0, "no pack");
  assert.equal([...app.files2.keys()].filter((k) => k.includes(".extra")).length, 0);
  app.dispose();
});

test("pruning a checkpoint removes what is kept beside it", async () => {
  const app = fakeApp({ existing: [OLDEST], keep: 1 });
  app.files2.set(kept(OLDEST, ".w3proj\\pathing.json"), "then");
  app.files2.set(kept(OLDEST, ".complete"), "");
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.ok(!app.disk.has(`${FOLDER}\\${OLDEST}`));
  assert.equal([...app.files2.keys()].filter((k) => k.startsWith(kept(OLDEST, ""))).length, 0);
  app.dispose();
});

const DENIED = `${FOLDER}: Access is denied. (os error 5)`;

test("a checkpoint folder that can't be listed isn't an empty one: a restore stops before the map is replaced, or brings everything back", async () => {
  /** Restores OLDEST, the listing failing from its `from`th call on. */
  const restore = async (from: number) => {
    const app = fakeApp({ existing: [OLDEST] });
    app.files2.set(kept(OLDEST, ".w3proj\\pathing.json"), "then");
    app.files2.set(kept(OLDEST, ".complete"), "");
    app.files2.set(PATHING, "newer");
    let calls = 0;
    app.failList(() => (++calls >= from ? DENIED : null));
    const said = await app.tools.get("restore_checkpoint")!({ name: OLDEST }).then(String, (e: Error) => `failed: ${e.message}`);
    const replaced = app.log.some((l) => l.startsWith("sync "));
    app.dispose();
    return { said, replaced, pathing: app.files2.get(PATHING), calls };
  };
  const quiet = await restore(Infinity);
  assert.deepEqual([quiet.replaced, quiet.pathing], [true, "then"], "control: the listing works");
  for (let from = 1; from <= quiet.calls + 1; from++) {
    const r = await restore(from);
    assert.equal(r.replaced, r.pathing === "then", `failing from listing ${from}: the map and .w3proj/ come back together or not at all (${r.said})`);
    if (!r.replaced) assert.match(r.said, /failed: .*can't be listed.*os error 5/);
  }
});

test("a checkpoint is made where the folder can't be listed: only the old ones stay, and that is said in the output", async () => {
  const app = fakeApp({ existing: [OLDEST], keep: 1 });
  app.failList(() => DENIED);
  await app.commands.get("w3.checkpoints.create")!({ quiet: true });
  assert.equal(packs(app.log, "done").length, 1);
  assert.ok(app.disk.has(`${FOLDER}\\${OLDEST}`));
  assert.ok(app.log.some((l) => l.startsWith("out no old checkpoint was removed") && l.includes("os error 5")));
  await assert.rejects(app.tools.get("list_checkpoints")!({}), /can't be listed/);
  app.dispose();
});

test("automatic checkpoints: a folder that can't be listed is said, not packed into at every look; a missing one is empty", async () => {
  const denied = fakeApp({ busy: true, answer: "Don't show again this session" });
  denied.failList(() => DENIED);
  for (let i = 0; i < 3; i++) { denied.tick(); await turn(); await turn(); }
  assert.equal(packs(denied.log, "start").length, 0);
  assert.equal(denied.warnings.length, 1);
  assert.match(denied.warnings[0].m, /can't be listed.*os error 5/);
  denied.dispose();
  for (const gone of [`dir: ${FOLDER}: No such file or directory (os error 2)`, `dir: ${FOLDER}: Das System kann den angegebenen Pfad nicht finden. (os error 3)`]) {
    const fresh = fakeApp({ busy: true });
    fresh.failList(() => gone);
    fresh.tick();
    await waitUntil(() => packs(fresh.log, "done").length > 0, "the first checkpoint");
    assert.equal(fresh.warnings.length, 0);
    fresh.dispose();
  }
});

test("an automatic checkpoint that fails warns every time, until 'Don't show again this session'", async () => {
  for (const [answer, expected] of [[undefined, 3], ["Don't show again this session", 1]] as const) {
    const app = fakeApp({ busy: true, failCopy: true, answer });
    app.files2.set(PATHING, "x");
    for (let i = 0; i < 3; i++) { await app.tick(); await turn(); await turn(); }
    assert.equal(app.warnings.length, expected, `answer ${answer}`);
    assert.match(app.warnings[0].m, /disk full|failed/);
    assert.ok(app.warnings[0].b.includes("Don't show again this session"));
    app.dispose();
  }
});

test("an automatic checkpoint that fails is tried again after the interval, not at every look; its warning is there once", async () => {
  const app = fakeApp({ busy: true, minutes: 5, failCopy: true, ignore: true });
  app.files2.set(PATHING, "x");
  const look = async () => { await app.tick(); await turn(); await turn(); };
  for (let i = 0; i < 3; i++) { await look(); virtualNow += 20_000; }
  assert.equal(packs(app.log, "start").length, 1, "one try in a minute");
  virtualNow += 5 * 60_000;
  await look();
  assert.equal(packs(app.log, "start").length, 2, "another after the interval");
  assert.equal(app.warnings.length, 1, "the first warning is still open");
  app.dispose();
});
