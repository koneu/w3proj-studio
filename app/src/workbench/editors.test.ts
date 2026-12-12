import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { EditorDocument, EditorInstance } from "../extensions/api";
import { EditorService, type DocumentIO } from "./editors";

class FakeElement {
  className = "";
  hidden = false;
  style: Record<string, string> = {};
  value = "";
  attrs = new Map<string, string>();
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  addEventListener() {}
  append() {}
  prepend() {}
  remove() {}
  replaceChildren() {}
  focus() {}
  scrollIntoView() {}
  contains() { return false; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

const g = globalThis as Record<string, unknown>;
const savedGlobals: [string, PropertyDescriptor | undefined][] = [];

before(() => {
  const defaults: [string, unknown][] = [
    ["HTMLTextAreaElement", class {}],
    ["HTMLInputElement", class {}],
    ["document", {
      activeElement: null,
      body: new FakeElement(),
      createElement: () => new FakeElement(),
      createTextNode: () => ({}),
    }],
  ];
  for (const [k, v] of defaults) {
    savedGlobals.push([k, Object.getOwnPropertyDescriptor(g, k)]);
    if (g[k] === undefined) g[k] = v;
  }
});

after(() => {
  for (const [k, desc] of savedGlobals) {
    if (desc) Object.defineProperty(g, k, desc);
    else delete g[k];
  }
  savedGlobals.length = 0;
});

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flushMicrotasks = async (n = 8) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function makeIO(): DocumentIO {
  return {
    resolve: (p) => p,
    readOnly: () => false,
    readText: async () => "",
    readBytes: async () => new Uint8Array(),
    writeText: async () => {},
    writeBytes: async () => {},
  };
}

function setup() {
  const editors = new EditorService(makeIO());
  editors.projectOpened();
  const docs = new Map<string, EditorDocument>();
  return { editors, docs };
}

test("two overlapping saves on the same tab run strictly sequentially", async () => {
  const { editors, docs } = setup();
  const events: string[] = [];
  const d1 = deferred();
  const d2 = deferred();
  let call = 0;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          const n = ++call;
          events.push(`start-${n}`);
          await (n === 1 ? d1.promise : d2.promise);
          events.push(`end-${n}`);
        },
      };
    },
  });

  await editors.open("a.txt", "test.ed");
  docs.get("a.txt")!.setDirty(true);

  const p1 = editors.save();
  const p2 = editors.save();

  await flushMicrotasks();
  assert.deepEqual(events, ["start-1"], "second save must wait while first save is still running");

  d1.resolve();
  await flushMicrotasks();
  assert.deepEqual(events, ["start-1", "end-1", "start-2"], "second save starts only after first completes");

  d2.resolve();
  await Promise.all([p1, p2]);
  assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);
});

test("a failing first save propagates its error without blocking or poisoning later saves on the same tab", async () => {
  const { editors, docs } = setup();
  const events: string[] = [];
  const d1 = deferred();
  const d2 = deferred();
  let call = 0;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          const n = ++call;
          events.push(`start-${n}`);
          if (n === 1) {
            await d1.promise;
            throw new Error("disk full");
          }
          if (n === 2) await d2.promise;
          events.push(`end-${n}`);
        },
      };
    },
  });

  await editors.open("a.txt", "test.ed");
  docs.get("a.txt")!.setDirty(true);

  // Single failing save with nothing queued afterwards: must propagate and leave queue clean.
  const solo = editors.save();
  await flushMicrotasks();
  d1.reject(new Error("boom"));
  await assert.rejects(solo, /boom/);

  // Reset for overlapping failing + succeeding saves.
  call = 0;
  events.length = 0;
  const firstGate = deferred();
  const secondGate = deferred();
  editors.registerProvider("test.ed2", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          const n = ++call;
          events.push(`start-${n}`);
          if (n === 1) {
            await firstGate.promise;
            throw new Error("first failed");
          }
          await secondGate.promise;
          events.push(`end-${n}`);
        },
      };
    },
  });

  await editors.open("b.txt", "test.ed2");
  docs.get("b.txt")!.setDirty(true);

  const p1 = editors.save();
  const p2 = editors.save();

  await flushMicrotasks();
  assert.deepEqual(events, ["start-1"]);

  firstGate.resolve();
  await assert.rejects(p1, /first failed/);

  await flushMicrotasks();
  assert.deepEqual(events, ["start-1", "start-2"], "queued second save starts after first save rejected");

  secondGate.resolve();
  await p2;
  assert.deepEqual(events, ["start-1", "start-2", "end-2"]);

  // A subsequent save after the queue emptied also works cleanly.
  await editors.save();
  assert.deepEqual(events, ["start-1", "start-2", "end-2", "start-3", "end-3"]);
});

test("closing a tab while the first save is running makes the queued second save return false without calling instance.save", async () => {
  const { editors, docs } = setup();
  const d1 = deferred();
  let saveCalls = 0;
  let flushCalls = 0;
  let disposed = false;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      const inst: EditorInstance = {
        flush: () => { flushCalls++; },
        save: async () => {
          saveCalls++;
          await d1.promise;
        },
        dispose: () => { disposed = true; },
      };
      return inst;
    },
  });

  await editors.open("a.txt", "test.ed");
  docs.get("a.txt")!.setDirty(true);

  const p1 = editors.saveFile("a.txt");
  await flushMicrotasks();
  assert.equal(saveCalls, 1);

  const flushBeforeQueue = flushCalls;
  const p2 = editors.saveFile("a.txt");
  await flushMicrotasks();
  assert.equal(saveCalls, 1, "second save is queued behind first");

  // Force-close the tab while save 1 is still in flight.
  await editors.closeWhere((p) => p === "a.txt");
  assert.equal(disposed, true);

  d1.resolve();
  assert.equal(await p1, 1);
  assert.equal(await p2, 0, "queued save on closed tab returns false (0 saved)");
  assert.equal(saveCalls, 1, "instance.save must not be called for closed tab");
  // saveFile calls unsaved() -> flush() synchronously before saveTab(), so flushBeforeQueue + 1,
  // but saveTab's queued body must NOT call flush() again after the tab was closed.
  assert.equal(flushCalls, flushBeforeQueue + 1, "queued saveTab body must return before flush on closed tab");
});

test("saves of two different tabs run concurrently without blocking each other", async () => {
  const { editors, docs } = setup();
  const events: string[] = [];
  const dA = deferred();
  const dB = deferred();

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          events.push(`start-${doc.path}`);
          await (doc.path === "a.txt" ? dA.promise : dB.promise);
          events.push(`end-${doc.path}`);
        },
      };
    },
  });

  await editors.open("a.txt", "test.ed");
  await editors.open("b.txt", "test.ed");
  docs.get("a.txt")!.setDirty(true);
  docs.get("b.txt")!.setDirty(true);

  const pA = editors.saveFile("a.txt");
  const pB = editors.saveFile("b.txt");

  await flushMicrotasks();
  assert.deepEqual(events, ["start-a.txt", "start-b.txt"], "both tabs start saving concurrently");

  dB.resolve();
  assert.equal(await pB, 1);
  assert.deepEqual(events, ["start-a.txt", "start-b.txt", "end-b.txt"]);

  dA.resolve();
  assert.equal(await pA, 1);
  assert.deepEqual(events, ["start-a.txt", "start-b.txt", "end-b.txt", "end-a.txt"]);
});

test("three queued saves with middle failure preserve strict order and tail clearing", async () => {
  const { editors, docs } = setup();
  const events: string[] = [];
  const gates = [deferred(), deferred(), deferred()];
  let call = 0;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          const idx = call++;
          events.push(`start-${idx + 1}`);
          await gates[idx].promise;
          if (idx === 1) throw new Error("second failed");
          events.push(`end-${idx + 1}`);
        },
      };
    },
  });

  await editors.open("c.txt", "test.ed");
  docs.get("c.txt")!.setDirty(true);

  const p1 = editors.save();
  const p2 = editors.save();
  const p3 = editors.save();

  await flushMicrotasks();
  assert.deepEqual(events, ["start-1"]);

  gates[0].resolve();
  await p1;
  await flushMicrotasks();
  assert.deepEqual(events, ["start-1", "end-1", "start-2"]);

  gates[1].resolve();
  await assert.rejects(p2, /second failed/);
  await flushMicrotasks();
  assert.deepEqual(events, ["start-1", "end-1", "start-2", "start-3"]);

  gates[2].resolve();
  await p3;
  assert.deepEqual(events, ["start-1", "end-1", "start-2", "start-3", "end-3"]);
});

test("reopening a tab while a save is queued makes the queued save return false without saving the new instance", async () => {
  const { editors, docs } = setup();
  const d1 = deferred();
  let resolves = 0;
  let save1Calls = 0;
  let save2Calls = 0;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      const id = ++resolves;
      docs.set(doc.path, doc);
      if (id === 2) {
        // New instance immediately has unsaved changes too: queued save from instance 1 must still refuse.
        doc.setDirty(true);
      }
      return {
        save: async () => {
          if (id === 1) {
            save1Calls++;
            doc.setDirty(false);
            await d1.promise;
          } else {
            save2Calls++;
          }
        },
      };
    },
  });

  await editors.open("reopen.txt", "test.ed");
  docs.get("reopen.txt")!.setDirty(true);

  const p1 = editors.saveFile("reopen.txt");
  await flushMicrotasks();
  assert.equal(save1Calls, 1);

  // Queue second save while instance 1 is still in flight; then reopen via reload().
  const p2 = editors.save();
  await editors.reload(new Set(["reopen.txt"]));
  assert.equal(resolves, 2, "tab reopened with a fresh EditorInstance");

  d1.resolve();
  assert.equal(await p1, 1);
  await p2;
  assert.equal(save1Calls, 1, "old instance must not be saved a second time");
  assert.equal(save2Calls, 0, "queued save from old instance must not call new instance's save");
});

test("saveFile and saveAll skip a queued save when the in-flight save already cleared dirty", async () => {
  const { editors, docs } = setup();
  const d1 = deferred();
  let saveCalls = 0;

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          saveCalls++;
          await d1.promise;
          doc.setDirty(false);
        },
      };
    },
  });

  await editors.open("clean.txt", "test.ed");
  docs.get("clean.txt")!.setDirty(true);

  const p1 = editors.saveFile("clean.txt");
  const p2 = editors.saveFile("clean.txt");
  const p3 = editors.saveAll();

  await flushMicrotasks();
  assert.equal(saveCalls, 1);

  d1.resolve();
  assert.equal(await p1, 1);
  assert.equal(await p2, 0, "saveFile skips because first save already cleared dirty");
  assert.equal(await p3, 0, "saveAll skips because first save already cleared dirty");
  assert.equal(saveCalls, 1, "instance.save ran only once");
});

// The hang of we-compare studio-paths-terrain-save (2026-11-28): the map script's run after a terrain save asked the
// terrain editor to save its destructables' flags (w3.editors.save of the same tab) while the saveAll of that tab still
// wrote its files. The second save saw its own tab's write as "changed on disk" and asked Overwrite/Cancel; nobody
// answered, so the script's queue and the workbench's settled() waited for ever.
test("a save asked for while the same tab's save writes its file asks nothing about the file changing on disk", async () => {
  const io = makeIO();
  let modified = 1;
  io.stat = async () => ({ size: 10, modified });
  const editors = new EditorService(io);
  editors.projectOpened();
  const asked: string[] = [];
  editors.confirm = async (msg) => { asked.push(msg); return undefined; };
  const d1 = deferred();
  let doc!: EditorDocument;
  let saves = 0;
  // An edit made during a save stays unsaved after it (the editor's own version mark).
  let edits = 0;
  editors.registerProvider("test.ed", {
    async resolve(_el, d) {
      doc = d;
      return {
        save: async () => {
          const n = ++saves;
          const at = edits;
          // The file on disk is written partway through the save (the terrain's save writes several files).
          modified++;
          if (n === 1) await d1.promise;
          if (edits === at) doc.setDirty(false);
        },
      };
    },
  });

  await editors.open("map/war3map.w3e.txt", "test.ed");
  edits++;
  doc.setDirty(true);
  const first = editors.saveAll();
  await flushMicrotasks();
  assert.equal(saves, 1, "the first save is writing");
  // What followFlags does: the flags taken into the editor, then a save of the same file.
  edits++;
  doc.setDirty(true);
  const second = editors.saveFile("map/war3map.w3e.txt");
  await flushMicrotasks();
  d1.resolve();
  assert.equal(await first, 1);
  assert.equal(await second, 1, "the second save runs after the first, with the flags");
  assert.deepEqual(asked, [], "the tab's own write is no change on disk");
  assert.equal(saves, 2);
});

test("closeRelative continues closing remaining tabs if a tab was closed externally during saveTab", async () => {
  const { editors, docs } = setup();
  const d1 = deferred();
  const confirmReady = deferred();
  let closedTarget = false;

  editors.confirm = async (msg) => {
    if (msg.startsWith("Save changes to a.txt")) {
      confirmReady.resolve();
      return "Save";
    }
    return "Don't Save";
  };

  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      docs.set(doc.path, doc);
      return {
        save: async () => {
          if (doc.path === "a.txt") await d1.promise;
        },
        dispose: () => { if (doc.path === "b.txt") closedTarget = true; },
      };
    },
  });

  await editors.open("a.txt", "test.ed");
  await editors.open("b.txt", "test.ed");
  await editors.open("c.txt", "test.ed");
  docs.get("a.txt")!.setDirty(true);

  // Start saving a.txt in the background so close(a.txt)'s saveTab queues behind it.
  const saving = editors.saveFile("a.txt");
  await flushMicrotasks();

  const closing = editors.closeRelative(undefined, "all");
  await confirmReady.promise;
  await flushMicrotasks();

  // Externally close a.txt while close(a.txt)'s saveTab is queued behind `saving`.
  await editors.closeWhere((p) => p === "a.txt");
  d1.resolve();

  await saving;
  assert.equal(await closing, true, "closeRelative must succeed when a.txt was already closed externally");
  assert.equal(closedTarget, true, "remaining tabs (b.txt) must also be closed");
  assert.deepEqual(editors.openPaths(), []);
});

/** A tab watching `art.blp`, whose in-place reload waits on `gate` and then can't take the file (false). */
async function watcherWithSlowReload(gate: Promise<void>) {
  const { editors, docs } = setup();
  let resolves = 0;
  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      resolves++;
      docs.set(doc.path, doc);
      return { watches: ["art.blp"], reloadFile: async () => { await gate; return false; } };
    },
  });
  await editors.open("a.txt", "test.ed");
  return { editors, doc: docs.get("a.txt")!, resolves: () => resolves };
}

test("an edit made while a watched file's in-place reload runs isn't thrown away by opening the tab again (reload)", async () => {
  const gate = deferred();
  const { editors, doc, resolves } = await watcherWithSlowReload(gate.promise);
  const reloading = editors.reload(new Set(["art.blp"]));
  await flushMicrotasks();
  doc.setDirty(true);
  gate.resolve();
  const kept = await reloading;
  assert.equal(resolves(), 1, "the tab with the new edit wasn't opened again");
  assert.equal(editors.isDirty("a.txt"), true);
  assert.deepEqual(kept, ["a.txt"], "reported as left for its unsaved changes");
});

test("an edit made while a watched file's in-place reload runs isn't thrown away by opening the tab again (fileSaved)", async () => {
  const gate = deferred();
  const { editors, doc, resolves } = await watcherWithSlowReload(gate.promise);
  const saved = editors.fileSaved("art.blp");
  await flushMicrotasks();
  doc.setDirty(true);
  gate.resolve();
  await saved;
  assert.equal(resolves(), 1, "the tab with the new edit wasn't opened again");
});

test("a tab closed while an earlier tab of the same reload reloads isn't opened again", async () => {
  const gate = deferred();
  const { editors, docs } = setup();
  const resolved: string[] = [];
  editors.registerProvider("test.ed", {
    async resolve(_el, doc) {
      resolved.push(doc.path);
      docs.set(doc.path, doc);
      return { watches: ["art.blp"], reloadFile: async () => { resolved.push(`reload ${doc.path}`); if (doc.path === "a.txt") await gate.promise; return false; } };
    },
  });
  await editors.open("a.txt", "test.ed");
  await editors.open("b.txt", "test.ed");
  resolved.length = 0;
  const reloading = editors.reload(new Set(["art.blp"]));
  await flushMicrotasks();
  await editors.closeWhere((p) => p === "b.txt");
  gate.resolve();
  await reloading;
  assert.deepEqual(resolved, ["reload a.txt", "a.txt"], "b.txt, closed, was neither asked to reload nor made again");
  assert.deepEqual(editors.openPaths(), ["a.txt"]);
});

test("a remembered tab whose editor can't start is tried again each time it's opened, also after a second failure", async () => {
  const { editors } = setup();
  let failures = 2, resolves = 0;
  editors.activate = async () => { if (failures > 0) { failures--; throw new Error("the extension failed to start"); } };
  editors.registerProvider("test.ed", { async resolve() { resolves++; return {}; } });
  editors.memory = { load: () => ({ tabs: [{ path: "a.txt", editor: "test.ed" }], active: "a.txt" }), store() {} };
  await editors.restore();
  await flushMicrotasks();
  // The first try (the restore) failed; opening it again fails too; the third time the extension starts.
  await assert.rejects(editors.open("a.txt"), /failed to start/);
  assert.equal(resolves, 0);
  await editors.open("a.txt");
  assert.equal(resolves, 1, "opened once the extension starts");
});

test("a file asked for in another spelling of the same file (Windows: case, backslashes) shows its tab, never a second editor of it", async () => {
  const editors = new EditorService({ ...makeIO(), key: (p) => p.replace(/\\/g, "/").toLowerCase() });
  editors.projectOpened();
  let resolves = 0;
  editors.registerProvider("test.ed", { async resolve() { resolves++; return {}; } });
  await editors.open("map/war3map.j", "test.ed");
  await editors.open("Map\\War3map.J", "test.ed");
  await editors.open("MAP/WAR3MAP.J");
  assert.equal(resolves, 1);
  assert.deepEqual(editors.openPaths(), ["map/war3map.j"]);
  // Control: where the key keeps the case (Linux), they are two files.
  const linux = new EditorService({ ...makeIO(), key: (p) => p });
  linux.projectOpened();
  linux.registerProvider("test.ed", { async resolve() { return {}; } });
  await linux.open("map/a.j", "test.ed");
  await linux.open("map/A.j", "test.ed");
  assert.deepEqual(linux.openPaths(), ["map/a.j", "map/A.j"]);
});

test("before the window closes, the focused field's typed text is committed and counts as unsaved", async () => {
  const { editors } = setup();
  const doc = globalThis.document as unknown as { activeElement: unknown; body: unknown };
  const Input = g.HTMLInputElement as new () => Record<string, unknown>;
  let editorDoc: EditorDocument | null = null;
  // A name field typed into: the editor takes its text on `change`, which leaving the field fires.
  const input = Object.assign(new Input(), {
    type: "text", readOnly: false, disabled: false, isConnected: true, selectionStart: null, selectionEnd: null, value: "Footman 2",
    blur() { doc.activeElement = doc.body; editorDoc?.setDirty(true); },
    focus() { doc.activeElement = input; },
  });
  editors.registerProvider("test.ed", {
    async resolve(el, d) {
      editorDoc = d;
      (el as unknown as { contains: (x: unknown) => boolean }).contains = (x) => x === input;
      return {};
    },
  });
  await editors.open("map/war3map.w3u.json", "test.ed");
  doc.activeElement = input;
  try {
    assert.deepEqual(editors.unsavedPaths(), [], "the typed text isn't taken yet");
    editors.commitFields();
    assert.deepEqual(editors.unsavedPaths(), ["map/war3map.w3u.json"]);
    assert.equal(doc.activeElement, input, "the field has the focus back");
  } finally {
    doc.activeElement = null;
  }
});

test("control: without an edit meanwhile, a reload the editor can't take in place opens the tab again", async () => {
  const gate = deferred();
  const { editors, resolves } = await watcherWithSlowReload(gate.promise);
  gate.resolve();
  assert.deepEqual(await editors.reload(new Set(["art.blp"])), []);
  assert.equal(resolves(), 2);
});



test("closeAll (a project switch) doesn't show the next tab after each close: no remembered tab starts its editor just to be closed", async () => {
  const { editors } = setup();
  const activated: string[] = [], resolved: string[] = [], active: (string | null)[] = [];
  editors.activate = async (event) => { activated.push(event); };
  editors.registerProvider("test.ed", { async resolve(_el, doc) { resolved.push(doc.path); return {}; } });
  editors.memory = { load: () => ({ tabs: ["a.txt", "b.txt", "c.txt", "d.txt"].map((path) => ({ path, editor: "test.ed" })), active: "a.txt" }), store() {} };
  await editors.restore();
  await flushMicrotasks();
  assert.deepEqual(resolved, ["a.txt"], "control: only the shown tab started its editor");
  editors.onDidChangeActive.on((a) => active.push(a?.path ?? null));
  const before = activated.length;
  await editors.closeAll();
  assert.deepEqual(editors.openPaths(), []);
  assert.deepEqual(resolved, ["a.txt"], "the others were never started");
  assert.equal(activated.length, before, "nor their extensions");
  assert.deepEqual(active, [null], "told once that nothing is shown");
});

test("a workspace step whose change sits in editors (offerUndo editors): their saying they're unsaved doesn't end it, another editor's does; live() gives the one unsaved editor's state", async () => {
  const { editors, docs } = setup();
  const model = { kind: "text" as const, paths: ["a.j"], read: () => "x", apply: () => ({ undoable: () => true, undo: () => true }) };
  editors.registerProvider("test.ed", { async resolve(_el, doc) { docs.set(doc.path, doc); return doc.path === "a.j" ? { live: () => model } : {}; } });
  await editors.open("a.j", "test.ed");
  await editors.open("b.j", "test.ed");
  assert.equal(editors.live("a.j"), null, "not unsaved: nothing to hand on");
  docs.get("a.j")!.setDirty(true);
  docs.get("b.j")!.setDirty(true);
  assert.equal(editors.live("a.j"), model);
  assert.equal(editors.live("b.j"), null, "an editor without a state of its own");
  let undone = 0;
  editors.offerUndo({ label: "rename", live: () => true, undo: async () => { undone++; }, editors: ["a.j"] });
  docs.get("a.j")!.setDirty(true);
  assert.notEqual(editors.workspaceUndo(), null, "the editor holding its step doesn't end it");
  docs.get("b.j")!.setDirty(true);
  assert.equal(editors.workspaceUndo(), null, "control: another editor's change does");
  editors.offerUndo({ label: "rename", live: () => true, undo: async () => { undone++; } });
  docs.get("a.j")!.setDirty(true);
  assert.equal(editors.workspaceUndo(), null, "control: without editors, any editor's change ends it");
  assert.equal(undone, 0);
});

test("Undo of a workspace step is work under way until it has ended: waiting for the editors to settle waits for it", async () => {
  const { editors } = setup();
  const gate = deferred();
  let done = false;
  editors.offerUndo({ label: "rename", live: () => true, undo: async () => { await gate.promise; done = true; } });
  assert.equal(editors.undo(), true);
  assert.equal(editors.pending.size, 1, "the undo is counted while it runs");
  const idle = editors.pending.idle().then(() => done);
  await flushMicrotasks();
  assert.equal(done, false);
  gate.resolve();
  assert.equal(await idle, true, "idle() resolves only after the undo ended");
});
