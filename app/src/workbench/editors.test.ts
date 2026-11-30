import assert from "node:assert/strict";
import { test } from "node:test";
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
g.HTMLTextAreaElement ??= class {};
g.HTMLInputElement ??= class {};
g.document ??= {
  activeElement: null,
  body: new FakeElement(),
  createElement: () => new FakeElement(),
  createTextNode: () => ({}),
};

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

