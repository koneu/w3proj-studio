// The merge driver's open conflicts in the Problems view (mergedriver.ts): one problem per entry with Take Current /
// Take Incoming (a renumbered entry: Update References), settled through the backend; refused under unsaved changes
// and after a switch of the project; when nothing is left, Stage Files runs `git add` of the settled files.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { mergeConflictsCheck, type MergeEntry, type Settled } from "./mergedriver";

const ROOT = "/home/u/maps/Turtle";
const CONFLICT: MergeEntry = { file: "map/objects/units/original/hfoo.json", kind: "conflict", id: "data/mods/ua1p", label: "data: mods: field ua1p", reason: "both sides changed it, differently", ours: "ground", theirs: "air" };
const RENUMBERED: MergeEntry = { file: "map/terrain/main/units.json", kind: "renumbered", id: "units/10000", label: "unit hfoo 10000 → 10001", reason: "both sides added this number", ours: "10000", theirs: "10001" };

function app(entries: MergeEntry[], settled: Settled, opts: { unsaved?: string[]; answer?: string } = {}) {
  const log: string[] = [];
  let root = ROOT;
  const w3 = {
    workspace: { project: () => ({ root }), refresh: async () => { log.push("refresh"); } },
    editors: { unsavedPaths: () => opts.unsaved ?? [] },
    commands: { execute: async (id: string) => { log.push(id); } },
    window: {
      showInfo: async (m: string, ...actions: string[]) => { log.push(`info ${m} [${actions.join(",")}]`); return opts.answer; },
      showWarning: async (m: string) => { log.push(`warning ${m}`); return undefined; },
      showError: async (m: string) => { log.push(`error ${m}`); return undefined; },
    },
    backend: {
      invoke: async (cmd: string, a: { root: string; file?: string; ids?: string[]; choice?: string; files?: string[] }) => {
        assert.equal(a.root, ROOT);
        if (cmd === "merge_conflicts") return entries;
        if (cmd === "merge_settle") { log.push(`settle ${a.file} ${a.ids!.join(",")} ${a.choice}`); return settled; }
        if (cmd === "merge_references") { log.push("references"); return { rewritten: [["map/triggers/a.gui.json", 2]], ambiguous: [], settled }; }
        if (cmd === "merge_stage") { log.push(`stage ${a.files!.join(",")}`); return null; }
        throw new Error(`unexpected ${cmd}`);
      },
    },
  } as unknown as W3Api;
  return { w3, log, switchTo: (r: string) => { root = r; } };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("each entry is a problem at its file, with its fixes", async () => {
  const { w3 } = app([CONFLICT, RENUMBERED], { remaining: 0, done: [], sideFile: true });
  const list = await mergeConflictsCheck(w3).run();
  assert.deepEqual(list.map((p) => [p.severity, p.location, p.about, p.fixes?.map((f) => f.label)]), [
    ["error", CONFLICT.file, `${CONFLICT.file}#${CONFLICT.id}`, ["Take Current", "Take Incoming"]],
    ["error", RENUMBERED.file, `${RENUMBERED.file}#${RENUMBERED.id}`, ["Update References"]],
  ]);
  assert.match(list[0].message, /field ua1p: both sides changed it, differently \(current: ground; incoming: air\)/);
  assert.doesNotMatch(list[0].message, /chapter/);
});

test("a campaign chapter's conflict names its chapter and opens the chapter's file", async () => {
  const file = "maps/One.w3x/map/triggers/Setup/Made_Up.gui.json";
  const { w3 } = app([{ ...CONFLICT, file, chapter: "One.w3x", id: "ecas/b2", label: "trigger Made Up, action 2" }], { remaining: 0, done: [], sideFile: true });
  const [p] = await mergeConflictsCheck(w3).run();
  assert.match(p.message, /^chapter One\.w3x, trigger Made Up, action 2: both sides changed it/);
  assert.equal(p.location, file);
  assert.deepEqual(p.reveal, { command: "w3.text.revealLine", args: [file, 1] });
});

test("Take Incoming settles the entry; the last one offers Stage Files, which adds the settled files", async () => {
  const { w3, log } = app([CONFLICT], { remaining: 0, done: [CONFLICT.file], sideFile: false }, { answer: "Stage Files" });
  const [p] = await mergeConflictsCheck(w3).run();
  await p.fixes![1].run();
  await tick();
  await tick();
  assert.deepEqual(log.slice(0, 3), [`settle ${CONFLICT.file} ${CONFLICT.id} theirs`, "refresh", `info Merge conflicts settled: git add ${CONFLICT.file} to finish the merge. [Stage Files]`]);
  assert.ok(log.includes(`stage ${CONFLICT.file}`), log.join("\n"));
  // Without the answer, nothing is staged.
  const quiet = app([CONFLICT], { remaining: 0, done: [CONFLICT.file], sideFile: false });
  const [q] = await mergeConflictsCheck(quiet.w3).run();
  await q.fixes![0].run();
  await tick();
  assert.ok(quiet.log.includes(`settle ${CONFLICT.file} ${CONFLICT.id} ours`));
  assert.ok(!quiet.log.some((l) => l.startsWith("stage")));
});

test("Stage Files adds every file settled in the merge, not only the last one", async () => {
  const answer: Settled = { remaining: 1, done: [CONFLICT.file], sideFile: true };
  const other = { ...CONFLICT, file: "map/objects/items/original/ratc.json" };
  const { w3, log } = app([CONFLICT, other], answer, { answer: "Stage Files" });
  const [a, b] = await mergeConflictsCheck(w3).run();
  await a.fixes![1].run();
  await tick();
  assert.ok(!log.some((l) => l.startsWith("stage")), log.join("\n"));
  Object.assign(answer, { remaining: 0, done: [other.file], sideFile: false });
  await b.fixes![1].run();
  await tick();
  await tick();
  assert.ok(log.includes(`stage ${other.file},${CONFLICT.file}`), log.join("\n"));
});

test("refused under the file's unsaved changes and after the project changed; references follow", async () => {
  const dirty = app([CONFLICT], { remaining: 0, done: [], sideFile: true }, { unsaved: [CONFLICT.file] });
  const [p] = await mergeConflictsCheck(dirty.w3).run();
  await assert.rejects(p.fixes![1].run(), /save or discard the changes in map\/objects\/units\/original\/hfoo\.json first/);
  assert.ok(!dirty.log.some((l) => l.startsWith("settle")));
  const moved = app([CONFLICT], { remaining: 0, done: [], sideFile: true });
  const [m] = await mergeConflictsCheck(moved.w3).run();
  moved.switchTo("/home/u/maps/Other");
  await assert.rejects(m.fixes![1].run(), /the project changed meanwhile/);
  const refs = app([RENUMBERED], { remaining: 0, done: [RENUMBERED.file], sideFile: false });
  const [r] = await mergeConflictsCheck(refs.w3).run();
  await r.fixes![0].run();
  assert.equal(refs.log[0], "references");
});
