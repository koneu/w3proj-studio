// The editors' name table follows their live state: unsaved triggers (functions, InitTrig_, udg_), placed objects (gg_),
// an open common.j's text; and is rebuilt only after a change.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkJass, envWithout } from "./check";
import { JassTables, type LiveScript, type TableSources } from "./tables";

const GAME_COMMON = "type agent extends handle\ntype unit extends agent\nnative KillUnit takes unit u returns nothing\n";
const GAME_BLIZZARD = "function DoNothing takes nothing returns nothing\nendfunction\n";
const SAVED = "function InitTrig_Old takes nothing returns nothing\nendfunction\n";
const LIVE = "globals\n    unit gg_unit_hfoo_0001 = null\n    integer udg_Fresh = 0\nendglobals\nfunction InitTrig_New takes nothing returns nothing\nendfunction\n";
const CALL = (name: string) => `function T takes nothing returns nothing\n    call ${name}()\nendfunction\n`;
const SET = (name: string, value = "null") => `function T takes nothing returns nothing\n    set ${name} = ${value}\nendfunction\n`;

function sources(over: Partial<TableSources> & { live?: LiveScript | null } = {}): TableSources & { builds: number } {
  const s = {
    builds: 0,
    game: async (p: string) => (p === "Scripts\\common.j" ? GAME_COMMON : GAME_BLIZZARD),
    own: async () => null,
    script: async () => { s.builds++; return over.live === undefined ? { text: LIVE, vjass: false } : over.live; },
    saved: async () => SAVED,
    ...over,
  } as TableSources & { builds: number };
  delete (s as { live?: unknown }).live;
  return s;
}
const messages = async (t: JassTables, src: string) => { const { env } = await t.map(); return checkJass(src, envWithout(env, src), { ordered: false }).map((d) => d.message); };

test("a trigger not saved yet: its function and global are known; one only the saved script had is not", async () => {
  const t = new JassTables(sources(), 0);
  assert.deepEqual(await messages(t, CALL("InitTrig_New")), []);
  assert.deepEqual(await messages(t, SET("udg_Fresh", "1")), []);
  assert.deepEqual(await messages(t, SET("gg_unit_hfoo_0001")), []);
  // The saved script's function was deleted in the editor: unknown now.
  assert.match((await messages(t, CALL("InitTrig_Old")))[0], /InitTrig_Old/);
  // Control: with no live script it is the saved one, as before.
  const saved = new JassTables(sources({ live: null }), 0);
  assert.deepEqual(await messages(saved, CALL("InitTrig_Old")), []);
  assert.match((await messages(saved, CALL("InitTrig_New")))[0], /InitTrig_New/);
});

test("the trigger of each function comes from the live script", async () => {
  const live = { text: "// Trigger: Fresh Trigger\nfunction InitTrig_Fresh takes nothing returns nothing\nendfunction\n", vjass: false };
  const t = new JassTables(sources({ live }), 0);
  assert.equal((await t.map()).triggers.get("InitTrig_Fresh"), "Fresh Trigger");
});

test("vJASS texts: the live script's names on top of the saved (compiled) script's", async () => {
  const t = new JassTables(sources({ live: { text: LIVE, vjass: true } }), 0);
  assert.deepEqual(await messages(t, CALL("InitTrig_Old")), []);
  assert.deepEqual(await messages(t, CALL("InitTrig_New")), []);
});

test("an open common.j's unsaved text is the map's common.j, and a change to it is seen", async () => {
  let common: string | null = null;
  const t = new JassTables(sources({ own: async (p) => (p === "Scripts\\common.j" ? common : null) }), 0);
  assert.match((await messages(t, CALL("MyNative")))[0], /MyNative/);
  common = `${GAME_COMMON}native MyNative takes nothing returns nothing\n`;
  t.changed();
  assert.deepEqual(await messages(t, CALL("MyNative")), []);
  // base() alone (the text editor's check of a plain .j file) sees it too.
  assert.ok((await t.base()).functions.has("MyNative"));
});

test("rebuilt on a change only, and not before the changes paused", async () => {
  const src = sources();
  const t = new JassTables(src, 20);
  await t.map(); await t.map(); await t.map();
  assert.equal(src.builds, 1, "unchanged: one build");
  let heard = 0;
  t.onDidChange(() => heard++);
  t.changed(); t.changed(); t.changed();
  assert.equal(heard, 3);
  assert.equal(src.builds, 1, "a change builds nothing by itself");
  await t.map();
  assert.equal(src.builds, 2, "three changes, one build");
});

test("a script that can't be made leaves the saved names, and the next change gets the live ones", async () => {
  let fail = true;
  const t = new JassTables(sources({ script: async () => { if (fail) throw new Error("nope"); return { text: LIVE, vjass: false }; } }), 0);
  assert.deepEqual(await messages(t, CALL("InitTrig_Old")), []);
  fail = false;
  t.changed();
  assert.deepEqual(await messages(t, CALL("InitTrig_New")), []);
});

test("the table hands out the live script it was made from (JassEnvService.liveScript); none when the saved script is used", async () => {
  const t = new JassTables(sources(), 0);
  assert.deepEqual((await t.map()).live, { text: LIVE, vjass: false });
  // Control: with no live script the table is the saved one and has none.
  assert.equal((await new JassTables(sources({ live: null }), 0).map()).live ?? null, null);
  // A vJASS one is handed out too (its saved script holds more: the caller decides).
  const vj = { text: LIVE, vjass: true };
  assert.deepEqual((await new JassTables(sources({ live: vj }), 0).map()).live, vj);
});
