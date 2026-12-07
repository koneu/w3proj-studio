import assert from "node:assert/strict";
import { test } from "node:test";
import { editablePath, EditLog, loggedPath, type EditIO } from "./edits";
import { projectOpening } from "../../lib/formats/mapdoc";
import type { W3Api } from "../../extensions/api";
import { checkpointIfOn, forgetCheckpointsOffWarning } from "../../lib/checkpoint";
import { commandNotFound } from "../../lib/commanderror";
import { mcpErrorText } from "../../extensions/mcp";
import { ResizeHistory } from "../../lib/terrain/resizeundo";

function setup(start: Record<string, string> = {}) {
  const files = new Map(Object.entries(start));
  const state = { unsaved: [] as string[], checkpoints: 0, failCheckpoint: false, failWrite: "", logged: [] as string[], viewSaves: 0, viewOnly: false };
  const io: EditIO = {
    read: async (p) => files.get(p) ?? null,
    write: async (p, t) => {
      if (p === state.failWrite && t !== null && t.startsWith("new")) throw new Error("disk full");
      if (t === null) files.delete(p); else files.set(p, t);
    },
    unsaved: () => state.unsaved,
    saveViewOnly: async () => { state.viewSaves++; if (state.viewOnly) state.unsaved = []; },
    checkpoint: async () => { state.checkpoints++; if (state.failCheckpoint) throw new Error("pack failed"); },
    log: (l) => state.logged.push(l),
  };
  return { log: new EditLog(io), files, state, io };
}
const put = (path: string, text: string) => async () => [{ path, text }];

test("an edit changes the file and can be undone", async () => {
  const { log, files } = setup({ "map/a": "old" });
  assert.equal(await log.edit("Change a", put("map/a", "new")), true);
  assert.equal(files.get("map/a"), "new");
  assert.equal(await log.undo(), "Change a");
  assert.equal(files.get("map/a"), "old");
  assert.equal(await log.undo(), null);
});

test("an edit's own undo (Adjust Map String IDs' Ctrl+Z) takes back that edit only while it is the newest", async () => {
  const { log, files } = setup({ "map/a": "1", "map/b": "1" });
  const id = await log.editRecord("Adjust", put("map/a", "2"));
  assert.ok(id !== null);
  assert.equal(log.newest(), id);
  const later = await log.editRecord("AI edit", put("map/b", "2"));
  assert.notEqual(later, id);
  assert.equal(log.newest(), later);
  // Another edit came after it: nothing is undone, the later edit stays.
  assert.equal(await log.undo(id!), null);
  assert.deepEqual([files.get("map/a"), files.get("map/b")], ["2", "2"]);
  assert.equal(await log.undo(later!), "AI edit");
  assert.equal(await log.undo(id!), "Adjust");
  assert.deepEqual([files.get("map/a"), files.get("map/b")], ["1", "1"]);
  assert.equal(log.newest(), null);
  // Nothing changed: no id.
  assert.equal(await log.editRecord("Nothing", put("map/a", "1")), null);
});

test("undoing an edit that made a file removes it", async () => {
  const { log, files } = setup();
  await log.edit("Make b", put("map/b", "new"));
  await log.undo();
  assert.equal(files.has("map/b"), false);
});

test("edits undo newest first, and several files as one", async () => {
  const { log, files } = setup({ "map/a": "1", "map/b": "1" });
  await log.edit("First", put("map/a", "2"));
  await log.edit("Second", async () => [{ path: "map/a", text: "3" }, { path: "map/b", text: "2" }]);
  assert.equal(await log.undo(), "Second");
  assert.deepEqual([files.get("map/a"), files.get("map/b")], ["2", "1"]);
  assert.equal(await log.undo(), "First");
  assert.equal(files.get("map/a"), "1");
});

test("nothing is written while something is unsaved", async () => {
  const { log, files, state } = setup({ "map/a": "old" });
  await log.edit("One", put("map/a", "new"));
  state.unsaved = ["map/war3map.w3e.txt"];
  await assert.rejects(log.edit("Two", put("map/a", "newer")), /war3map\.w3e\.txt has unsaved changes/);
  await assert.rejects(log.undo(), /unsaved changes/);
  assert.equal(files.get("map/a"), "new");
});

test("an edit the user makes while the change is worked out, the script settles or the checkpoint is made isn't written over", async () => {
  for (const during of ["change", "settle", "checkpoint", "nothing"] as const) {
    for (const how of ["typed", "saved"] as const) {
      const { log, files, state, io } = setup({ "map/a": "old" });
      const user = (at: string) => {
        if (at !== during) return;
        if (how === "typed") state.unsaved = ["map/a"]; else files.set("map/a", "the user's");
      };
      io.derived = () => ["map/script"];
      // The first is before the file is read: a save during it is what the tool reads.
      let settles = 0;
      io.settle = async () => { if (++settles === 2) user("settle"); };
      io.checkpoint = async () => user("checkpoint");
      const edit = log.edit("Slow", async (read) => { const t = await read("map/a"); user("change"); return [{ path: "map/a", text: `${t}+tool` }]; });
      const label = `${how} during ${during}`;
      if (during === "nothing") {
        assert.equal(await edit, true, "control");
        assert.equal(files.get("map/a"), "old+tool");
        continue;
      }
      await assert.rejects(edit, how === "typed" ? /Not changed: map\/a has unsaved changes/ : /Not changed: map\/a was changed by something else/, label);
      assert.equal(files.get("map/a"), how === "typed" ? "old" : "the user's", label);
      assert.equal(log.list().length, 0, `${label}: no record`);
    }
  }
});

test("a map info the earlier save's script run still writes is read after it: the edit goes through and keeps the flag", async () => {
  const { log, files, io } = setup({ "map/info": "flags 4", "map/units": "" });
  let due = true;
  io.derived = () => ["map/script"];
  io.settle = async () => { if (due) files.set("map/info", "flags 0"); due = false; };
  assert.equal(await log.edit("Place", async (read) => {
    const units = await read("map/units"), info = await read("map/info");
    return [{ path: "map/units", text: `${units}+unit` }, { path: "map/info", text: `${info}, player 1` }];
  }), true);
  assert.equal(files.get("map/info"), "flags 0, player 1");
});

test("an edit the user makes while an undo waits for the map script isn't written over", async () => {
  for (const how of ["typed", "saved", "nothing"] as const) {
    const { log, files, state, io } = setup({ "map/a": "old", "map/script": "1" });
    io.derived = () => ["map/script"];
    let made = 1, undoing = false;
    io.settle = async () => {
      if (undoing && how === "typed") state.unsaved = ["map/a"];
      if (undoing && how === "saved") files.set("map/a", "the user's");
    };
    await log.edit("Tool", put("map/a", "tool"), async () => { files.set("map/script", String(++made)); });
    undoing = true;
    if (how === "nothing") {
      assert.equal(await log.undo(), "Tool", "control");
      assert.equal(files.get("map/a"), "old");
      continue;
    }
    await assert.rejects(log.undo(), how === "typed" ? /Not undone: map\/a has unsaved changes/ : /Not undone: map\/a was changed by something else/);
    assert.equal(files.get("map/a"), how === "typed" ? "tool" : "the user's");
    assert.equal(log.list().length, 1, "still there to undo");
  }
});

test("the refusal over unsaved changes speaks to the person in the app, and to an AI client through MCP", async () => {
  const { log, state } = setup({ "map/a": "old" });
  state.unsaved = ["map/war3map.wtg.json"];
  const e = await log.edit("Adjust Map String IDs", put("map/a", "new")).then(() => null, (x: unknown) => x);
  assert.ok(e instanceof Error, "refused");
  assert.match(e.message, /war3map\.wtg\.json has unsaved changes in the editor\. Save or discard them first/);
  assert.doesNotMatch(e.message, /Ask the user/, "the app's own command isn't told to ask the user");
  assert.match(mcpErrorText(e), /war3map\.wtg\.json has unsaved changes in the editor\. Ask the user to save or discard them first\./);
});

test("only map/ can be written, and only inside the project", async () => {
  const { log, files } = setup();
  for (const bad of [".w3proj/extensions/x/index.js", "w3proj.toml", "map/../w3proj.toml", "C:\\x", "../x",
    "maps/One.w3x/.w3proj/extensions/x/index.js", "maps/One.w3x/w3proj.toml", "maps/map/x", "maps/One.w3x/map/../.w3proj/x"]) {
    const want = !bad.includes("..") && (bad === "w3proj.toml" || bad.startsWith(".w3proj/") || bad.startsWith("maps/")) ? /AI edits stay inside map\// : /isn't a path inside the project/;
    await assert.rejects(log.edit("Bad", put(bad, "x")), want, bad);
  }
  await assert.rejects(log.edit("Bad read", async (read) => { await read(".w3proj/x"); return []; }), /stay inside map/);
  assert.equal(files.size, 0);
  assert.equal(editablePath("map\\war3map.j"), "map/war3map.j");
  // A campaign's chapter map keeps its map files in its own map/ folder (the pack's string rules change them).
  assert.equal(editablePath("maps/One.w3x/map/war3map.wts"), "maps/One.w3x/map/war3map.wts");
  await log.edit("Chapter", put("maps/One.w3x/map/war3map.wts", "x"));
  assert.equal(files.get("maps/One.w3x/map/war3map.wts"), "x");
});

test("a checkpoint comes before the first edit only; if it fails the edit still happens, and says so", async () => {
  const { log, state, files } = setup({ "map/a": "1" });
  state.failCheckpoint = true;
  await log.edit("One", put("map/a", "2"));
  await log.edit("Two", put("map/a", "3"));
  assert.equal(state.checkpoints, 1);
  assert.equal(files.get("map/a"), "3");
  assert.ok(state.logged.some((l) => l.includes("pack failed")));
  log.reset();
  state.failCheckpoint = false;
  await log.edit("Other project", put("map/a", "4"));
  assert.equal(state.checkpoints, 2);
  assert.equal(log.list().length, 1);
});

test("another project while an edit is under way: the edit stays out of the new project's log and checkpoint", async () => {
  const { log, state } = setup({ "map/a": "1" });
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const first = log.edit("Project A", async () => { await held; return [{ path: "map/a", text: "2" }]; });
  await new Promise((r) => setTimeout(r, 0));
  const reset = log.reset();
  release();
  await first;
  await reset;
  assert.deepEqual(log.list(), [], "project A's edit isn't undoable in project B");
  assert.deepEqual(log.history(), []);
  await log.edit("Project B", put("map/a", "3"));
  assert.equal(state.checkpoints, 2, "project B's first edit gets its own checkpoint");
});

test("an edit changing nothing leaves no trace", async () => {
  const { log, state } = setup({ "map/a": "same" });
  assert.equal(await log.edit("Nothing", put("map/a", "same")), false);
  assert.equal(log.list().length, 0);
  assert.equal(state.checkpoints, 0);
});

test("a failed write puts back what was already written", async () => {
  const { log, files, state } = setup({ "map/a": "old a", "map/b": "old b" });
  state.failWrite = "map/b";
  await assert.rejects(log.edit("Both", async () => [{ path: "map/a", text: "new a" }, { path: "map/b", text: "new b" }]), /disk full/);
  assert.deepEqual([files.get("map/a"), files.get("map/b")], ["old a", "old b"]);
  assert.equal(log.list().length, 0);
});

test("while a map resize rewrites the files, edits and undos are refused and write nothing", async () => {
  const { log, files, io } = setup({ "map/a": "old" });
  const resizes = new ResizeHistory();
  // As the app wires it (mcp-server/index.ts): the resize lock says the files are busy.
  io.busy = () => (resizes.busy ? "the map is being resized" : null);
  await log.edit("Before", put("map/a", "mid"));
  await resizes.exclusive(async () => {
    await assert.rejects(log.edit("During", put("map/a", "new")), /Not changed: the map is being resized/);
    await assert.rejects(log.undo(), /Not undone: the map is being resized/);
  });
  assert.equal(files.get("map/a"), "mid");
  assert.equal(log.list().length, 1);
  // A resize that starts while an edit works out its change (read from the old files): the edit writes nothing.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let started!: () => void;
  const reading = new Promise<void>((r) => { started = r; });
  const edit = log.edit("Racing", async (read) => { const t = await read("map/a"); started(); await held; return [{ path: "map/a", text: `${t}+edit` }]; });
  await reading;
  const resize = resizes.exclusive(async () => { release(); await assert.rejects(edit, /Not changed: the map is being resized/); });
  await resize;
  assert.equal(files.get("map/a"), "mid");
  // Afterwards edits go through again.
  assert.equal(await log.edit("After", put("map/a", "new")), true);
});

test("undo refuses when the file changed since", async () => {
  const { log, files } = setup({ "map/a": "old" });
  await log.edit("Change", put("map/a", "new"));
  files.set("map/a", "the user's own edit");
  await assert.rejects(log.undo(), /changed after "Change"/);
  assert.equal(files.get("map/a"), "the user's own edit");
  assert.equal(log.list().length, 1);
});

test("parallel edits happen one after the other, each seeing the last", async () => {
  const { log, files } = setup({ "map/n": "0" });
  const add = (read: (p: string) => Promise<string | null>) => read("map/n").then((t) => [{ path: "map/n", text: String(Number(t) + 1) }]);
  await Promise.all([log.edit("a", add), log.edit("b", add), log.edit("c", add)]);
  assert.equal(files.get("map/n"), "3");
});

test("a failing edit doesn't stop the next one", async () => {
  const { log, files } = setup({ "map/a": "1" });
  await assert.rejects(log.edit("Bad", async () => { throw new Error("no such object"); }), /no such object/);
  await log.edit("Good", put("map/a", "2"));
  assert.equal(files.get("map/a"), "2");
});

test("follow-up work runs after an edit and after its undo, and can't take either back", async () => {
  const { log, files, state } = setup({ "map/a": "old" });
  const seen: [boolean, string | undefined][] = [];
  await log.edit("Change", put("map/a", "new"), async (undoing) => { seen.push([undoing, files.get("map/a")]); throw new Error("no minimap"); });
  await log.undo();
  assert.deepEqual(seen, [[false, "new"], [true, "old"]]);
  assert.equal(files.get("map/a"), "old");
  assert.ok(state.logged.some((l) => l.includes("no minimap")));
  await log.edit("Nothing", put("map/a", "old"), async () => { seen.push([false, "ran"]); });
  assert.equal(seen.length, 2, "nothing changed, nothing follows");
});

test("a group is one entry and one undo, whatever it changed", async () => {
  const { log, files } = setup({ "map/a": "1", "map/b": "1" });
  await log.edit("Before", put("map/a", "2"));
  await log.beginGroup("Forest");
  await log.edit("Trees", put("map/a", "3"));
  await log.edit("Paint", put("map/b", "2"));
  await log.edit("More trees", put("map/a", "4"));
  assert.deepEqual(await log.endGroup(), { title: "Forest", files: 2 });
  assert.deepEqual(log.list().map((e) => e.title), ["Before", "Forest"]);
  assert.equal(await log.undo(), "Forest");
  assert.deepEqual([files.get("map/a"), files.get("map/b")], ["2", "1"]);
  assert.equal(await log.undo(), "Before");
});

test("a group's follow-up work runs each time, and backwards on undo", async () => {
  const { log } = setup({ "map/a": "1" });
  const seen: string[] = [];
  await log.beginGroup("G");
  await log.edit("One", put("map/a", "2"), async (u) => { seen.push(`one ${u}`); });
  await log.edit("Two", put("map/a", "3"), async (u) => { seen.push(`two ${u}`); });
  await log.endGroup();
  await log.undo();
  assert.deepEqual(seen, ["one false", "two false", "two true", "one true"]);
});

test("an empty group leaves nothing, and ending none is harmless", async () => {
  const { log } = setup();
  await log.beginGroup("Nothing");
  assert.deepEqual(await log.endGroup(), { title: "Nothing", files: 0 });
  assert.equal(log.list().length, 0);
  assert.equal(await log.endGroup(), null);
});

test("undo closes an open group, and a failed edit doesn't end it", async () => {
  const { log, files } = setup({ "map/a": "1" });
  await log.beginGroup("G");
  await log.edit("One", put("map/a", "2"));
  await assert.rejects(log.edit("Bad", async () => { throw new Error("no"); }));
  await log.edit("Two", put("map/a", "3"));
  assert.equal(log.list().length, 1);
  await log.undo();
  assert.equal(files.get("map/a"), "1");
  await log.edit("After", put("map/a", "5"));
  assert.deepEqual(log.list().map((e) => e.title), ["After"]);
});

test("what was done stays listed after an undo, marked", async () => {
  const { log } = setup({ "map/a": "1" });
  await log.edit("One", put("map/a", "2"));
  await log.beginGroup("Forest");
  await log.edit("In it", put("map/a", "3"));
  await log.endGroup();
  await log.undo();
  assert.deepEqual(log.history(), [{ title: "Forest", undone: true }, { title: "One", undone: false }].map((e) => ({ id: e.title === "One" ? 1 : 2, ...e })));
  assert.equal(log.list().length, 1);
  await log.reset();
  assert.equal(log.history().length, 0);
});

test("old edits drop off", async () => {
  const { log } = setup({ "map/a": "0" });
  for (let i = 1; i <= 35; i++) await log.edit(`E${i}`, put("map/a", String(i)));
  assert.equal(log.list().length, 30);
  assert.equal(log.list()[0].title, "E6");
});

test("with the Checkpoints extension off, AI edits go on and the user is told once that no checkpoint is made", async () => {
  forgetCheckpointsOffWarning();
  const warned: string[] = [];
  // As the MCP server wires it: its checkpoint is checkpointIfOn.
  const w3 = {
    commands: { execute: async (id: string) => { throw new Error(commandNotFound(id)); } },
    window: { showWarning: async (m: string) => { warned.push(m); } },
  } as unknown as W3Api;
  for (const project of ["one", "two"]) {
    const files = new Map([["map/a", "old"]]);
    const log = new EditLog({
      read: async (p) => files.get(p) ?? null, write: async (p, t) => { if (t !== null) files.set(p, t); }, unsaved: () => [],
      checkpoint: () => checkpointIfOn(w3, "The first AI edit of this project").then(() => undefined), log: () => {},
    });
    assert.equal(await log.edit("Change a", put("map/a", `new ${project}`)), true);
    assert.equal(files.get("map/a"), `new ${project}`);
  }
  assert.equal(warned.length, 1, "once per session, not per project");
  assert.match(warned[0], /AI edit of this project went on without a checkpoint/);
  forgetCheckpointsOffWarning();
});

/** A project with a map script made from the triggers (map/war3map.wtg.json), as the Map Script extension does it: a
 *  save of the triggers makes a run due (`pending`), which replaces the script when it's the one written last (the
 *  stamp holds its hash) or when `force` (the user chose Replace). `flush`: the due run, as the save's timer would. */
function scripted(start: Record<string, string>) {
  const files = new Map(Object.entries(start));
  const state = { pending: false, force: false, settles: 0, logged: [] as string[] };
  const J = "map/war3map.j", STAMP = "build/generated-script", WTG = "map/war3map.wtg.json";
  const made = (wtg: string | undefined) => `script of ${wtg}`;
  const hash = (t: string | undefined) => `#${t}`;
  const flush = () => {
    if (!state.pending) return;
    state.pending = false;
    if (!state.force && files.get(STAMP) !== hash(files.get(J))) return;
    files.set(J, made(files.get(WTG)));
    files.set(STAMP, hash(files.get(J)));
  };
  const io: EditIO = {
    read: async (p) => files.get(p) ?? null,
    write: async (p, t) => {
      if (t === null) files.delete(p); else files.set(p, t);
      if (p === WTG) state.pending = true;
    },
    unsaved: () => [],
    checkpoint: async () => {},
    log: (l) => state.logged.push(l),
    derived: (changed) => (changed.includes(WTG) ? [J, "map/war3map.lua", STAMP] : []),
    settle: async () => { state.settles++; flush(); },
  };
  return { log: new EditLog(io), files, state, flush, made, hash, J, STAMP, WTG };
}

test("undo puts back the map script the edit's regeneration replaced, and its stamp", async () => {
  const s = scripted({ "map/war3map.wtg.json": "a", "map/war3map.j": "written by hand", "build/generated-script": "#other" });
  // The edit's regeneration replaces it (as after "Replace the script").
  s.state.force = true;
  await s.log.edit("Triggers", put(s.WTG, "b"));
  s.flush();
  assert.equal(s.files.get(s.J), s.made("b"), "control: the edit replaced the script");
  s.state.force = false;
  assert.equal(await s.log.undo(), "Triggers");
  s.flush();
  assert.equal(s.files.get(s.WTG), "a");
  assert.equal(s.files.get(s.J), "written by hand");
  assert.equal(s.files.get(s.STAMP), "#other");
});

test("a script changed after the edit isn't put back over; the rest of the edit is undone", async () => {
  const s = scripted({ "map/war3map.wtg.json": "a", "map/war3map.j": "script of a", "build/generated-script": "#script of a" });
  await s.log.edit("Triggers", put(s.WTG, "b"));
  s.flush();
  assert.equal(s.files.get(s.J), s.made("b"));
  assert.deepEqual(s.log.list()[0].files.map((f) => f.path), [s.WTG], "the script isn't listed as the edit's file");
  s.files.set(s.J, "changed by hand later");
  assert.equal(await s.log.undo(), "Triggers");
  s.flush();
  assert.equal(s.files.get(s.WTG), "a");
  assert.equal(s.files.get(s.J), "changed by hand later");
  assert.ok(s.state.logged.some((l) => l.includes("map/war3map.j") && l.includes("changed")), s.state.logged.join(" | "));
});

test("a group puts back the script as it was before its first edit; edits of other files don't wait for the script", async () => {
  const s = scripted({ "map/war3map.wtg.json": "a", "map/war3map.j": "mine", "build/generated-script": "#x", "map/other.txt": "1" });
  await s.log.edit("Other", put("map/other.txt", "2"));
  assert.equal(s.state.settles, 0, "nothing the script is made from changed");
  s.state.force = true;
  await s.log.beginGroup("G");
  await s.log.edit("One", put(s.WTG, "b"));
  s.flush();
  await s.log.edit("Two", put(s.WTG, "c"));
  s.flush();
  await s.log.endGroup();
  s.state.force = false;
  assert.equal(s.files.get(s.J), s.made("c"));
  await s.log.undo();
  s.flush();
  assert.deepEqual([s.files.get(s.WTG), s.files.get(s.J), s.files.get(s.STAMP)], ["a", "mine", "#x"]);
});

test("unsaved opened and closed categories are saved, other unsaved changes still refuse", async () => {
  const { log, files, state } = setup({ "map/a": "old" });
  state.unsaved = ["map/war3map.wtg"];
  state.viewOnly = true;
  assert.equal(await log.edit("One", put("map/a", "new1")), true);
  assert.equal(state.viewSaves, 1);
  assert.equal(files.get("map/a"), "new1");
  state.unsaved = ["map/war3map.wtg"];
  state.viewOnly = false;
  await assert.rejects(log.edit("Two", put("map/a", "new2")), /war3map\.wtg has unsaved changes/);
  assert.equal(files.get("map/a"), "new1");
});

test("the tools' own files outside map/ join the edit list; a client's text never does", async () => {
  assert.equal(loggedPath(".w3proj/reserved-areas.json"), ".w3proj/reserved-areas.json");
  assert.equal(loggedPath("ai/Rush.wai"), "ai/Rush.wai");
  assert.equal(loggedPath("map/war3map.w3c.json"), "map/war3map.w3c.json");
  assert.throws(() => loggedPath(".w3proj/settings.json"), /stay inside map/);
  assert.throws(() => loggedPath(".w3proj/extensions/x.wai"), /stay inside map/);
  assert.throws(() => loggedPath("../Rush.wai"), /isn't a path inside the project/);
  // edit_text_file's own check is the narrow one.
  assert.throws(() => editablePath(".w3proj/reserved-areas.json"), /stay inside map/);
  // Reserving is an edit like any other: listed, and undone.
  const { log, files } = setup();
  const file = ".w3proj/reserved-areas.json";
  assert.equal(await log.edit('Reserve "gate"', async (read) => [{ path: file, text: JSON.stringify([...(JSON.parse((await read(file)) ?? "[]")), { name: "gate" }]) }]), true);
  assert.equal(files.get(file), '[{"name":"gate"}]');
  assert.equal(await log.undo(), 'Reserve "gate"');
  assert.equal(files.has(file), false, "the list wasn't there before");
});

/** Two projects, and a workspace whose reads and writes go to whichever is open (as the app's EditIO does). `switchOn`:
 *  the user opens the other project at that moment of the edit. */
function twoProjects() {
  const projects = { one: { root: "/maps/one", open: 1 }, two: { root: "/maps/two", open: 2 } };
  const disk = { one: new Map([["map/a", "1a"], ["map/b", "1b"]]), two: new Map([["map/a", "2a"], ["map/b", "2b"]]) };
  const state = { at: "one" as "one" | "two", switchOn: "" as string, checkpoints: [] as string[], logged: [] as string[], follows: 0 };
  const openOther = () => { state.at = state.at === "one" ? "two" : "one"; };
  const io: EditIO = {
    read: async (p) => {
      const text = disk[state.at].get(p) ?? null;
      if (state.switchOn === `read ${p}`) openOther();
      return text;
    },
    write: async (p, t) => {
      const files = disk[state.at];
      if (t === null) files.delete(p); else files.set(p, t);
      if (state.switchOn === `write ${p}`) openOther();
    },
    unsaved: () => [],
    checkpoint: async () => { state.checkpoints.push(state.at); if (state.switchOn === "checkpoint") openOther(); },
    log: (l) => state.logged.push(l),
    opening: () => projectOpening(projects[state.at]),
  };
  return { log: new EditLog(io), disk, state, projects, openOther };
}
const both = (a: string, b: string) => async () => [{ path: "map/a", text: a }, { path: "map/b", text: b }];
/** The refusal of an edit or undo whose project was switched (edits.ts ProjectSwitchedError). */
const SWITCHED = /another project was opened while it was under way, so nothing was written into the project open now/;

test("an edit whose project is switched halfway writes nothing more, and nothing into the new project", async () => {
  const { log, disk, state } = twoProjects();
  state.switchOn = "write map/a";
  await assert.rejects(log.edit("Change both", both("new a", "new b")), (e: unknown) => {
    assert.match(String(e), SWITCHED);
    assert.match(String(e), /map\/a was written in the project it started in before that/);
    return true;
  });
  assert.deepEqual([...disk.two], [["map/a", "2a"], ["map/b", "2b"]], "the new project is unchanged: no write, no putting back");
  assert.deepEqual([...disk.one], [["map/a", "new a"], ["map/b", "1b"]]);
  assert.equal(log.list().length, 0, "no record");
});

test("a switch while the change is worked out, or during the checkpoint, writes nothing anywhere", async () => {
  for (const at of ["read map/a", "checkpoint"]) {
    const { log, disk, state } = twoProjects();
    state.switchOn = at;
    await assert.rejects(log.edit("Change both", both("new a", "new b")), SWITCHED, at);
    assert.deepEqual([...disk.one], [["map/a", "1a"], ["map/b", "1b"]], at);
    assert.deepEqual([...disk.two], [["map/a", "2a"], ["map/b", "2b"]], at);
    assert.deepEqual(state.checkpoints, at === "checkpoint" ? ["one"] : [], `${at}: no checkpoint of the new project`);
  }
});

test("an edit asked for before a switch and run after it (it waited its turn) is refused; one asked for after runs", async () => {
  const { log, disk, state, openOther } = twoProjects();
  let release = () => {};
  const first = log.edit("Slow", async (read) => { await new Promise<void>((r) => { release = r; }); return [{ path: "map/a", text: `${await read("map/a")}!` }]; });
  const queued = log.edit("Queued", both("q a", "q b"));
  await new Promise((r) => setTimeout(r, 0));
  openOther();
  const after = log.edit("After", both("after a", "after b"));
  release();
  await assert.rejects(first, SWITCHED, "the slow one read in the old project and is refused");
  await assert.rejects(queued, SWITCHED);
  assert.equal(await after, true);
  assert.deepEqual([...disk.one], [["map/a", "1a"], ["map/b", "1b"]]);
  assert.deepEqual([...disk.two], [["map/a", "after a"], ["map/b", "after b"]]);
  assert.deepEqual(state.checkpoints, ["two"]);
});

test("an edit bound to the opening a tool started in is refused once another is open, the same folder opened again too", async () => {
  const { log, disk, projects } = twoProjects();
  const started = projectOpening(projects.one);
  projects.one = { root: "/maps/one", open: 3 };
  await assert.rejects(log.edit("Stale", both("x", "y"), undefined, started), SWITCHED);
  assert.deepEqual([...disk.one], [["map/a", "1a"], ["map/b", "1b"]]);
  assert.notEqual(projectOpening({ root: "/maps/one", open: 1 }), projectOpening({ root: "/maps/one", open: 3 }));
  assert.equal(projectOpening(null), null);
});

test("what follows an edit isn't done in a project opened meanwhile, and the edit stays written", async () => {
  const { log, disk, state } = twoProjects();
  state.switchOn = "write map/b";
  assert.equal(await log.edit("Change both", both("new a", "new b"), async () => { state.follows++; }), true);
  assert.equal(state.follows, 0);
  assert.ok(state.logged.some((l) => l.includes("another project is open")), state.logged.join(" | "));
  assert.deepEqual([...disk.one], [["map/a", "new a"], ["map/b", "new b"]]);
  assert.deepEqual([...disk.two], [["map/a", "2a"], ["map/b", "2b"]]);
});

test("an undo whose project is switched halfway puts nothing back into the new project", async () => {
  const { log, disk, state } = twoProjects();
  await log.edit("Change both", both("new a", "new b"));
  // Undo puts files back last first: b, then a.
  state.switchOn = "write map/b";
  await assert.rejects(log.undo(), (e: unknown) => SWITCHED.test(String(e)) && /^Error: Not undone: another project/.test(String(e)));
  assert.deepEqual([...disk.two], [["map/a", "2a"], ["map/b", "2b"]]);
  assert.deepEqual([...disk.one], [["map/a", "new a"], ["map/b", "1b"]]);
});
