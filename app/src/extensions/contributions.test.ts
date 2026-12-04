import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiScope, ContributionRegistry, disableOrder, disposeAll, enableOrder, scopeApi } from "./contributions";

const all = [
  { id: "core" },
  { id: "terrain", extensionDependencies: ["core"] },
  { id: "painter", extensionDependencies: ["terrain"] },
  { id: "objects", extensionDependencies: ["terrain", "core"] },
  { id: "alone" },
  { id: "broken", extensionDependencies: ["gone"] },
];

test("the registry takes away what one extension added, the last first, and nothing of the others", () => {
  const r = new ContributionRegistry();
  const log: string[] = [];
  r.add("a", () => log.push("a1"), { dispose: () => log.push("a2") });
  r.add("b", () => log.push("b1"));
  r.add("a", () => log.push("a3"));
  assert.equal(r.count("a"), 3);
  assert.deepEqual(r.remove("a"), []);
  assert.deepEqual(log, ["a3", "a2", "a1"]);
  assert.equal(r.count("a"), 0);
  // Gone: a second remove undoes nothing again.
  assert.deepEqual(r.remove("a"), []);
  assert.deepEqual(log, ["a3", "a2", "a1"]);
  assert.equal(r.count("b"), 1);
  r.remove("b");
  assert.deepEqual(log, ["a3", "a2", "a1", "b1"]);
});

test("one undo that throws doesn't keep the rest: its error is told", () => {
  const r = new ContributionRegistry();
  const log: string[] = [];
  r.add("a", () => log.push("first"), () => { throw new Error("stuck"); }, () => log.push("last"));
  assert.deepEqual(r.remove("a"), ["stuck"]);
  assert.deepEqual(log, ["last", "first"]);
});

test("the same disposable held twice (subscriptions and the API) is disposed once", () => {
  let n = 0;
  const d = { dispose: () => { n++; } };
  assert.deepEqual(disposeAll([d, d]), []);
  assert.equal(n, 1);
});

test("disabling one disables what needs it first, declared or found using its services", () => {
  assert.deepEqual(disableOrder("core", all, new Set()), ["objects", "painter", "terrain", "core"]);
  assert.deepEqual(disableOrder("terrain", all, new Set()), ["objects", "painter", "terrain"]);
  assert.deepEqual(disableOrder("alone", all, new Set()), ["alone"]);
  // Already off: not listed again.
  assert.deepEqual(disableOrder("terrain", all, new Set(["painter"])), ["objects", "terrain"]);
  // "alone" got a service from "painter" at run time without declaring it: it goes too, before painter.
  assert.deepEqual(disableOrder("painter", all, new Set(), new Map([["alone", new Set(["painter"])]])), ["alone", "painter"]);
  // Every dependent comes before what it needs.
  const order = disableOrder("core", all, new Set());
  for (const m of all) for (const dep of m.extensionDependencies ?? []) {
    if (order.includes(m.id) && order.includes(dep)) assert.ok(order.indexOf(m.id) < order.indexOf(dep), `${m.id} before ${dep}`);
  }
});

test("a dependency loop ends", () => {
  const loop = [{ id: "a", extensionDependencies: ["b"] }, { id: "b", extensionDependencies: ["a"] }];
  assert.deepEqual(disableOrder("a", loop, new Set()), ["b", "a"]);
  assert.deepEqual(enableOrder("a", loop, new Set(["a", "b"])), ["b", "a"]);
});

test("enabling one enables what it needs that is off, those first; missing ones are left out", () => {
  assert.deepEqual(enableOrder("painter", all, new Set(["painter", "terrain", "core"])), ["core", "terrain", "painter"]);
  assert.deepEqual(enableOrder("painter", all, new Set(["painter"])), ["painter"]);
  assert.deepEqual(enableOrder("broken", all, new Set(["broken"])), ["broken"]);
});

test("the scoped API holds what an extension registers, and undoes it on close", async () => {
  const handlers = new Set<string>();
  const api = {
    commands: { register: (id: string) => { handlers.add(id); return { dispose: () => handlers.delete(id) }; } },
    window: { showInfo: (m: string) => `info ${m}` },
    backend: { listen: async (_e: string) => ({ dispose: () => handlers.delete("listener") }) },
    services: { get: async (id: string) => ({ id, dispose: () => assert.fail("a service got is the provider's, never disposed by its user") }) },
  };
  const got: string[] = [];
  const scope = new ApiScope("x", (s) => got.push(s));
  const w3 = scopeApi(api, scope);
  w3.commands.register("x.run");
  handlers.add("listener");
  await w3.backend.listen("ev");
  assert.equal(w3.window.showInfo("hi"), "info hi");
  await w3.services.get("w3.terrain");
  assert.deepEqual(got, ["w3.terrain"]);
  assert.deepEqual([...handlers].sort(), ["listener", "x.run"]);
  // A function replaced on the API afterwards (a test's stub) is the one called.
  api.window.showInfo = (m: string) => `stub ${m}`;
  assert.equal(w3.window.showInfo("hi"), "stub hi");
  assert.deepEqual(scope.close(), []);
  assert.deepEqual([...handlers], []);
  // Registered after the close (an async continuation of a gone extension): undone at once.
  w3.commands.register("x.late");
  assert.deepEqual([...handlers], []);
});

test("control: without the scope, what activate() registered stays", () => {
  const handlers = new Set<string>();
  const api = { commands: { register: (id: string) => { handlers.add(id); return { dispose: () => handlers.delete(id) }; } } };
  api.commands.register("x.run");
  new ApiScope("x").close();
  assert.deepEqual([...handlers], ["x.run"]);
});

test("the scoped API keeps a class instance's methods working (settings)", () => {
  class Store {
    private values = new Map<string, number>([["a", 1]]);
    get(k: string) { return this.values.get(k); }
    onDidChange(_l: () => void) { return { dispose: () => {} }; }
  }
  const scope = new ApiScope("x");
  const w3 = scopeApi({ settings: new Store() }, scope);
  assert.equal(w3.settings.get("a"), 1);
  assert.ok(w3.settings instanceof Store);
});

test("what the extension disposes itself is let go of by the scope: a closed editor's listeners don't stay held", async () => {
  const listeners = new Set<() => void>();
  const disposed: string[] = [];
  const api = {
    settings: { onDidChange: (l: () => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l); disposed.push("settings"); } }; } },
    backend: { listen: async (_e: string) => () => { disposed.push("listen"); } },
  };
  const scope = new ApiScope("x");
  const w3 = scopeApi(api, scope);
  // An editor opened and closed a hundred times: each subscribes and disposes its own.
  for (let i = 0; i < 100; i++) {
    const sub = w3.settings.onDidChange(() => {});
    const unlisten = await w3.backend.listen("ev");
    assert.equal(scope.count, 2);
    sub.dispose();
    unlisten();
  }
  assert.equal(scope.count, 0);
  assert.equal(listeners.size, 0);
  assert.equal(disposed.length, 200);
  // What is still open when the scope closes is undone once, also when the extension's own list names it too.
  const open = w3.settings.onDidChange(() => {});
  const stop = await w3.backend.listen("ev");
  disposed.length = 0;
  assert.deepEqual(scope.close([open, stop]), []);
  assert.deepEqual(disposed.sort(), ["listen", "settings"]);
  assert.equal(scope.count, 0);
});
