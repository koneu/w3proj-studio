// Map-wide renames in the trigger files (maprename.ts), through a fake workspace.

import assert from "node:assert/strict";
import { test } from "node:test";
import { globalRenames } from "../../lib/triggers/rename";
import { renameGlobalsInFiles, scriptQuestion, type MapRenameIO } from "./maprename";
import { TRIGGERS_ROOT, type ProjectTriggers, type TriggerSave } from "../../lib/triggers/project";
import type { CustomTextFile, Eca, Param, TriggerFile } from "../../lib/triggers/wtg";

const v = (value: string): Param => ({ type: 1, value });
const eca = (name: string, params: Param[]): Eca => ({ kind: 2, name, enabled: true, params, children: [] });
const trig = (id: number, name: string, ecas: Eca[]) => ({ type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas }) as TriggerFile["items"][number];

function setup(opts: { files?: string[] } = {}) {
  const file: TriggerFile = {
    reforged: true, version: 7, counts: [], unknown: 2, variables: [],
    items: [trig(1, "A", [eca("Move", [v("gg_rct_Old")])]), trig(2, "B", [eca("Move", [v("gg_rct_Old")]), eca("Other", [v("gg_rct_Keep")])])],
  };
  const custom: CustomTextFile = { reforged: true, version: 1, comment: "", header: "globals\nrect gg_rct_Old\nendglobals", texts: ["call Foo(gg_rct_Old)", null] };
  const layout: ProjectTriggers = { file, custom, files: [], headerFile: null, stored: { t1: 1 }, language: "jass", script: "generated", warnings: [] };
  const saves: TriggerSave[] = [];
  const io: MapRenameIO = {
    readBytes: async () => { throw new Error("no bytes"); },
    readTriggers: async () => structuredClone(layout),
    writeBytes: async () => { throw new Error("raw write"); },
    writeTriggers: async (s) => { saves.push(s); return { written: [], deleted: [], files: [], headerFile: null }; },
    filesReady: async () => {},
    files: () => (opts.files ?? [TRIGGERS_ROOT]).map((path) => ({ path })),
  };
  return { io, saves };
}
const data = () => { throw new Error("no TriggerData needed for the layout"); };
const ok = () => "ok" as const;
const renames = globalRenames("rct", [["Old", "New"]]);

test("a global used in several triggers and in script text is renamed, the script part when asked", async () => {
  const { io, saves } = setup();
  let asked = -1;
  const r = await renameGlobalsInFiles(io, data, renames, async (n) => { asked = n; return true; }, ok);
  assert.deepEqual(r, { gui: 2, script: 2, inEditor: false });
  assert.equal(asked, 2);
  assert.equal(saves.length, 1);
  const s = saves[0];
  const used = (s.file.items as { ecas: Eca[] }[]).flatMap((t) => t.ecas.map((e) => e.params[0].value));
  assert.deepEqual(used, ["gg_rct_New", "gg_rct_New", "gg_rct_Keep"]);
  assert.equal(s.custom.header, "globals\nrect gg_rct_New\nendglobals");
  assert.equal(s.custom.texts[0], "call Foo(gg_rct_New)");
});

test("declining the script question keeps script text as it is", async () => {
  const { io, saves } = setup();
  const r = await renameGlobalsInFiles(io, data, renames, async () => false, ok);
  assert.deepEqual(r, { gui: 2, script: 0, inEditor: false });
  assert.equal(saves[0].custom.header, "globals\nrect gg_rct_Old\nendglobals");
});

test("a refused rename (project changed during the question) writes nothing", async () => {
  const { io, saves } = setup();
  let now: "ok" | "project" = "ok";
  const r = await renameGlobalsInFiles(io, data, renames, async () => { now = "project"; return true; }, () => now);
  assert.equal(r, null);
  assert.equal(saves.length, 0);
});

test("the Trigger Editor opening during the question asks for a retry and writes nothing", async () => {
  const { io, saves } = setup();
  let now: "ok" | "editor" = "ok";
  const r = await renameGlobalsInFiles(io, data, renames, async () => { now = "editor"; return true; }, () => now);
  assert.equal(r, "retry");
  assert.equal(saves.length, 0);
});

test("nothing named, no triggers, an unreadable file: no write", async () => {
  const a = setup();
  assert.deepEqual(await renameGlobalsInFiles(a.io, data, globalRenames("rct", [["Other", "Else"]]), async () => true, ok), { gui: 0, script: 0, inEditor: false });
  assert.equal(a.saves.length, 0);
  const b = setup({ files: [] });
  assert.equal(await renameGlobalsInFiles(b.io, data, renames, async () => true, ok), null);
  const c = setup();
  c.io.readTriggers = async () => { throw new Error("broken"); };
  await assert.rejects(renameGlobalsInFiles(c.io, data, renames, async () => true, ok), /broken/);
  assert.equal(c.saves.length, 0);
});

test("the question names up to three globals", () => {
  assert.match(scriptQuestion(globalRenames("rct", [["A", "B"]]), 1), /^gg_rct_A appears 1 time in custom script\. Rename it there too\?$/);
  assert.match(scriptQuestion(globalRenames("rct", [["A", "B"], ["C", "D"], ["E", "F"], ["G", "H"]]), 4), /and 1 more appear 4 times.*Rename them/);
});
