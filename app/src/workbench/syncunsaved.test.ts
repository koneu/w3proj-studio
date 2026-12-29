// A sync from a map under editors with unsaved changes: the extension's own commands with the workbench's real
// EditorService over a made-up disk. The backend's unpack writes the map's version of every file.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { activate } from "../builtin/map-project/index";
import { syncReplaces, unsavedQuestion } from "../builtin/map-project/syncunsaved";
import type { EditorDocument, EditorInstance, ExtensionContext, W3Api } from "../extensions/api";
import { EditorService, type OpenEditors } from "./editors";

class FakeElement {
  hidden = false;
  style = {};
  value = "";
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  setAttribute() {}
  addEventListener() {}
  append() {}
  prepend() {}
  remove() {}
  replaceChildren() {}
  focus() {}
  scrollIntoView() {}
  contains() { return false; }
  querySelectorAll() { return []; }
}
before(() => {
  const g = globalThis as Record<string, unknown>;
  g.HTMLTextAreaElement ??= class {};
  g.HTMLInputElement ??= class {};
  g.document ??= { activeElement: null, body: new FakeElement(), createElement: () => new FakeElement(), createTextNode: () => ({}) };
});

const ROOT = "/home/u/maps/One";
const MAP = `${ROOT}/build/One.edit.w3x`;
const A = "map/a.txt", B = "map/b.txt", SIDE = "map/a.side.txt", NOTE = "notes.txt";
const tick = () => new Promise<void>((r) => setImmediate(r));

interface Open { doc: EditorDocument; text: string; type(text: string): void }

/** `answers`: what each question (its message) is answered with, in turn; a function runs first what happens while it
 *  waits. `during`: what happens while the backend writes, after its files are written. */
async function app(opts: { mode?: string; wouldDelete?: boolean; during?: () => unknown; answers?: (string | undefined | (() => string | undefined | Promise<string | undefined>))[]; unchanged?: boolean } = {}) {
  const disk = new Map([[A, "a old"], [B, "b old"], [SIDE, "side old"], [NOTE, "note old"]]);
  const asked: string[] = [], overwrite: string[] = [], said: string[] = [], out: string[] = [];
  let unpacks = 0, overwriteAnswer = "Cancel", memory: OpenEditors | null = null;
  const open = new Map<string, Open>();
  const editors = new EditorService({
    resolve: (p) => p, readOnly: () => false,
    readText: async (p) => disk.get(p)!, readBytes: async () => new Uint8Array(),
    writeText: async (p, t) => { disk.set(p, t); }, writeBytes: async () => {},
    stat: async (p) => (disk.has(p) ? { size: disk.get(p)!.length, modified: 1, hash: disk.get(p)! } : null),
    key: (p) => p,
  });
  editors.memory = { load: () => memory, store: (s) => { memory = structuredClone(s); } };
  editors.confirm = async (m) => { overwrite.push(m); return overwriteAnswer; };
  editors.registerProvider("test.ed", {
    async resolve(_el, doc): Promise<EditorInstance> {
      const e: Open = { doc, text: await doc.readText(), type(t) { e.text = t; doc.setDirty(true); } };
      open.set(doc.path, e);
      return {
        // Two files, as the terrain editor and Map Properties write theirs: the second isn't the tab's own.
        save: async () => {
          const text = e.text;
          if (doc.path === A) disk.set(SIDE, `side of ${text}`);
          else await doc.writeText(text);
          doc.setDirty(false);
        },
      };
    },
  });
  await editors.restore();
  for (const p of [A, B, NOTE]) await editors.open(p, "test.ed");
  const commands = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const listeners = new Map<string, (e: unknown) => Promise<unknown>>();
  const none = { dispose() {} };
  const answers = [...opts.answers ?? []];
  const w3 = {
    output: { channel: () => ({ append: (s: string) => out.push(s), show() {}, clear() {} }) },
    statusBar: { add: () => ({ text: "", tooltip: "", dispose() {} }) },
    workspace: { project: () => ({ root: ROOT, name: "One", default_output: `${ROOT}/One.w3x` }), files: () => [], onDidChange: () => none, refresh: async () => {}, open: async () => {}, close() {} },
    settings: { get: (k: string, d?: unknown) => (k === "project.syncOnWorldEditorSave" ? opts.mode ?? "always" : d) },
    backend: {
      invoke: async (cmd: string, a: { refuseDeletes?: boolean }) => {
        if (cmd === "project_strays") return [];
        if (cmd !== "project_unpack") throw new Error(cmd);
        if (opts.wouldDelete && a.refuseDeletes) throw "WOULD_DELETE: [\"map/gone.txt\"]";
        unpacks++;
        if (!opts.unchanged) { disk.set(SIDE, "side synced"); disk.set(B, "b synced"); }
        await opts.during?.();
        return { files: [], unnamed: [], errors: [], written: opts.unchanged ? 0 : 2, deleted: 0, unchanged: 1 };
      },
      listen: async (name: string, fn: (e: unknown) => Promise<unknown>) => { listeners.set(name, fn); return none; },
    },
    mcp: { registerTool: () => none },
    commands: { execute: async () => {}, register: (id: string, fn: (...a: unknown[]) => Promise<unknown>) => { commands.set(id, fn); return none; } },
    editors,
    window: {
      withProgress: (_t: string, fn: () => Promise<unknown>) => fn(),
      showInfo: async (m: string) => { said.push(m); return undefined; },
      showError: async (m: string) => { said.push(m); },
      showWarning: async (m: string, ...actions: string[]) => {
        if (!actions.length) { said.push(m); return undefined; }
        asked.push(m);
        const next = answers.shift();
        return typeof next === "function" ? next() : next;
      },
    },
  } as unknown as W3Api;
  activate(w3, { subscriptions: [] } as unknown as ExtensionContext);
  await tick();
  return {
    disk, asked, overwrite, said, out, editors, open,
    unpacks: () => unpacks, overwriteWith: (a: string) => { overwriteAnswer = a; },
    command: (o?: { replace?: boolean }) => commands.get("w3.project.syncFromMap")!(MAP, o),
    worldEditorSaved: () => listeners.get("w3://map-saved")!({ map: MAP, root: ROOT }),
  };
}
const YES = "Sync and Discard Changes";

for (const way of ["command", "worldEditorSaved"] as const) {
  for (const answer of ["Cancel", undefined]) {
    test(`${way}: with unsaved changes the sync asks before anything is replaced; ${answer ?? "dismissed"} leaves disk and tabs alone`, async () => {
      const a = await app({ answers: [answer] });
      a.open.get(A)!.type("a mine");
      const before = new Map(a.disk), tabs = a.editors.openPaths();
      await a[way]();
      assert.equal(a.open.get(A)!.text, "a mine");
      assert.ok(a.editors.isDirty(A), "the edit is still there, unsaved");
      assert.equal(a.unpacks(), 0, "nothing was unpacked");
      assert.deepEqual(a.disk, before);
      assert.deepEqual(a.editors.openPaths(), tabs);
      assert.equal(a.asked.length, 1);
      assert.ok(a.asked[0].includes(A) && a.asked[0].includes("Sync Project from .w3x…") && a.asked[0].includes(MAP), a.asked[0]);
      assert.ok(a.out.some((l) => l.startsWith("not synced from") && l.includes(A)), a.out.join("\n"));
      // Nothing is left held: a save goes through.
      assert.equal(await a.editors.saveAll(), 1);
    });
  }

  test(`${way}: agreed, the changes are discarded and the tabs show the synced files`, async () => {
    const a = await app({ answers: [YES] });
    a.open.get(B)!.type("b mine");
    await a[way]();
    await tick();
    assert.equal(a.unpacks(), 1);
    assert.equal(a.asked.length, 1);
    assert.deepEqual(a.editors.openPaths(), [A, B, NOTE]);
    assert.deepEqual(a.editors.unsavedPaths(), []);
    await a.editors.open(B);
    await tick();
    assert.equal(a.open.get(B)!.text, "b synced");
  });

  test(`${way}: nothing unsaved, nothing asked (control)`, async () => {
    const a = await app();
    await a[way]();
    assert.equal(a.unpacks(), 1);
    assert.deepEqual(a.asked, []);
    assert.deepEqual(a.editors.openPaths(), [A, B, NOTE]);
  });
}

for (const replace of [false, true]) {
  test(`an edit made while the files are replaced stays in its tab, and its save asks first${replace ? " (a checkpoint's restore)" : ""}`, async () => {
    const a = await app({ during: () => a.open.get(A)!.type("a mine") });
    await a.command({ replace });
    await tick();
    assert.equal(a.open.get(A)!.text, "a mine");
    assert.deepEqual(a.editors.unsavedPaths(), [A]);
    assert.deepEqual([...a.editors.openPaths()].sort(), [A, B, NOTE].sort(), "the others came back");
    assert.deepEqual(a.asked, []);
    assert.ok(a.said.some((m) => m.startsWith("Edited while the sync ran") && m.includes(A)), a.said.join("\n"));
    // The tab's own file wasn't changed by the sync, only the other one it writes: asked all the same.
    assert.equal(a.disk.get(A), "a old");
    assert.equal(await a.editors.saveAll(), 0);
    assert.equal(a.overwrite.length, 1);
    assert.equal(a.disk.get(SIDE), "side synced", "Cancel wrote nothing");
    a.overwriteWith("Overwrite");
    assert.equal(await a.editors.saveAll(), 1);
    assert.equal(a.disk.get(SIDE), "side of a mine");
    a.open.get(A)!.type("a again");
    assert.equal(await a.editors.saveAll(), 1);
    assert.equal(a.overwrite.length, 2, "asked once, not at every save after it");
  });
}

test("an edit after the user agreed to discard isn't discarded with the others", async () => {
  const a = await app({ answers: [YES], during: () => a.open.get(A)!.type("a newer") });
  a.open.get(A)!.type("a mine");
  a.open.get(B)!.type("b mine");
  await a.command();
  assert.deepEqual(a.editors.unsavedPaths(), [A]);
  assert.equal(a.open.get(A)!.text, "a newer");
});

test("an edit or a save made while a question waits is asked about before anything is written", async () => {
  const a = await app({ wouldDelete: true, answers: [
    () => { a.open.get(A)!.type("a newer"); return YES; },
    YES,
    async () => { a.open.get(B)!.type("b mine"); await a.editors.saveFile(B); return "Remove and sync"; },
    "Cancel",
  ] });
  a.open.get(A)!.type("a mine");
  await a.command();
  assert.equal(a.asked.length, 4, a.asked.join("\n"));
  assert.ok(a.asked[1].includes(A));
  assert.ok(a.asked[3].includes(`Saved meanwhile: ${B}`), a.asked[3]);
  assert.equal(a.unpacks(), 0);
  assert.equal(a.disk.get(B), "b mine");
  assert.equal(a.open.get(A)!.text, "a newer");
});

test("a save asked for while the files are replaced waits, then asks: it is neither written over nor writes over them", async () => {
  let saving!: Promise<number>;
  const a = await app({ during: async () => { a.open.get(B)!.type("b mine"); saving = a.editors.saveAll(); await tick(); assert.equal(a.disk.get(B), "b synced", "held"); } });
  await a.command();
  assert.equal(await saving, 0);
  assert.equal(a.overwrite.length, 1);
  assert.equal(a.disk.get(B), "b synced");
  assert.ok(a.editors.isDirty(B));
  assert.equal(a.open.get(B)!.text, "b mine");
});

test("a document written outside a save (the Import Manager's list) waits and asks too", async () => {
  let writing!: Promise<unknown>;
  const a = await app({ during: async () => { const b = a.open.get(B)!; b.type("b mine"); writing = b.doc.writeText("b mine").then(() => "written", (e) => String(e)); await tick(); } });
  await a.command();
  assert.match(String(await writing), /wasn't written/);
  assert.equal(a.disk.get(B), "b synced");
  assert.ok(a.editors.isDirty(B));
});

test("the outside-change check during a sync waits, so a tab the user gave up isn't taken for edited", async () => {
  let reloading!: Promise<string[]>;
  const a = await app({ answers: [YES], during: async () => { reloading = a.editors.reload(new Set([B])); await tick(); } });
  a.open.get(B)!.type("b mine");
  await a.command();
  assert.deepEqual(await reloading, []);
  assert.deepEqual(a.editors.unsavedPaths(), []);
});

for (const merges of [true, false]) {
  test(`an editor that ${merges ? "merges" : "can't merge"} the synced files into an edit made meanwhile ${merges ? "asks nothing" : "asks"} at its save`, async () => {
    const a = await app({ during: () => a.open.get(B)!.type("b merged") });
    const tab = (a.editors as unknown as { tabs: { path: string; instance: EditorInstance }[] }).tabs.find((t) => t.path === B)!;
    tab.instance.mergeOutside = async () => merges;
    await a.command();
    assert.deepEqual(a.editors.unsavedPaths(), [B]);
    assert.equal(await a.editors.saveAll(), merges ? 1 : 0);
    assert.equal(a.overwrite.length, merges ? 0 : 1);
    assert.equal(a.disk.get(B), merges ? "b merged" : "b synced");
  });
}

for (const later of [false, true]) {
  test(`a draft no save writes is asked about too, and ${later ? "stays when it was drawn on after the answer" : "goes when the user agreed"}`, async () => {
    let draft = "one";
    const a = await app({ answers: [YES], during: () => { if (later) draft = "two"; } });
    const tab = (a.editors as unknown as { tabs: { path: string; instance?: EditorInstance }[] }).tabs.find((t) => t.path === B)!;
    const instance = tab.instance!;
    Object.assign(instance, { discardQuestion: () => "The draft isn't applied.", draftMark: () => draft });
    await a.command();
    assert.equal(a.asked.length, 1);
    assert.ok(a.asked[0].includes(B), a.asked[0]);
    assert.equal(tab.instance === instance, later);
  });
}

test("unsaved changes of a file the sync doesn't write stay, unasked", async () => {
  const a = await app();
  a.open.get(NOTE)!.type("my note");
  await a.command();
  assert.deepEqual(a.asked, []);
  assert.equal(a.open.get(NOTE)!.text, "my note");
  assert.deepEqual(a.editors.unsavedPaths(), [NOTE]);
  assert.equal(await a.editors.saveAll(), 1);
  assert.deepEqual(a.overwrite, []);
  assert.equal(a.disk.get(NOTE), "my note");
});

test("a sync that changes nothing leaves the tabs, with the changes the user would have given up", async () => {
  const a = await app({ answers: [YES], unchanged: true });
  a.open.get(A)!.type("a mine");
  await a.command();
  assert.equal(a.open.get(A)!.text, "a mine");
  assert.deepEqual(a.editors.unsavedPaths(), [A]);
});

test("another World Editor save while the question waits asks no second one", async () => {
  const a = await app({ answers: [async () => { await a.worldEditorSaved(); return YES; }] });
  a.open.get(A)!.type("a mine");
  await a.worldEditorSaved();
  assert.equal(a.asked.length, 1);
  assert.equal(a.unpacks(), 1);
});

test("which tabs a sync concerns, and the question's words", () => {
  for (const p of ["map/war3map.w3i.json", "map/triggers", "maps/One.w3x/map/war3map.j", "w3proj.toml", "w3:terrainLayout", `${ROOT}/map/x.txt`]) assert.ok(syncReplaces(p, ROOT), p);
  for (const p of ["README.md", "mapping/x.txt", "/home/u/maps/One2/map/x.txt", "/home/u/x.wai", "game:war3.w3mod:x.txt"]) assert.ok(!syncReplaces(p, ROOT), p);
  assert.ok(syncReplaces("C:\\Maps\\One\\map\\x.txt", "c:\\maps\\one"));
  const q = unsavedQuestion({ unsaved: [A, B], saved: [] }, MAP, true);
  assert.ok(q.message.startsWith(`Unsaved changes in 2 files (${A}, ${B}).`), q.message);
  assert.ok(q.later.includes("before you open the project in the World Editor again"));
  assert.ok(!q.actions.some((x) => /save/i.test(x)));
});
