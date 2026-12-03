import test from "node:test";
import assert from "node:assert/strict";
import { ProjectTrust, type TrustState } from "./trust";

/** A backend and user stand-in: `stored` per root, `has` the roots with extensions; `answers` the user's replies in turn. */
function setup(opts: { stored?: Record<string, boolean>; has?: string[]; answers?: (boolean | undefined | "never")[] } = {}) {
  const stored = new Map(Object.entries(opts.stored ?? {}));
  const answers = [...(opts.answers ?? [])];
  const calls = { asked: [] as string[], loaded: [] as string[], set: [] as [string, boolean][] };
  let current: string | null = null;
  let release: (() => void) | null = null;
  const trust = new ProjectTrust({
    get: async (root): Promise<TrustState> => ({ trusted: stored.get(root) ?? null, extensions: (opts.has ?? []).includes(root) }),
    set: async (root, t) => { stored.set(root, t); calls.set.push([root, t]); },
    ask: (root, signal) => {
      calls.asked.push(root);
      const a = answers.shift();
      if (a !== "never") return Promise.resolve(a);
      return new Promise((resolve) => { release = () => resolve(true); signal.addEventListener("abort", () => resolve(undefined)); });
    },
    load: async (root) => { calls.loaded.push(root); },
    current: () => current,
    log: () => {},
  });
  const open = async (root: string | null) => { current = root; await trust.opened(root); await new Promise((r) => setTimeout(r, 0)); };
  return { trust, calls, stored, open, release: () => release?.() };
}

test("trust: a project without extensions never asks and loads nothing", async () => {
  const s = setup();
  await s.open("/p");
  assert.deepEqual(s.calls.asked, []);
  assert.deepEqual(s.calls.loaded, []);
  assert.equal(s.trust.isTrusted(), false);
});

test("trust: an unknown project with extensions asks once; its extensions load only after a yes, which is stored", async () => {
  const s = setup({ has: ["/p"], answers: [true] });
  await s.open("/p");
  assert.deepEqual(s.calls.asked, ["/p"]);
  assert.deepEqual(s.calls.set, [["/p", true]]);
  assert.deepEqual(s.calls.loaded, ["/p"]);
  assert.equal(s.trust.isTrusted(), true);
  // Opened again (another session): no question, it loads at once.
  const again = setup({ has: ["/p"], stored: { "/p": true } });
  await again.open("/p");
  assert.deepEqual(again.calls.asked, []);
  assert.deepEqual(again.calls.loaded, ["/p"]);
});

test("trust: a no is stored and runs nothing; a dismissed question stores nothing and asks again next time", async () => {
  const no = setup({ has: ["/p"], answers: [false] });
  await no.open("/p");
  assert.deepEqual(no.calls.loaded, []);
  assert.deepEqual(no.calls.set, [["/p", false]]);
  await no.open("/p");
  assert.deepEqual(no.calls.asked, ["/p"], "a stored no isn't asked again");
  const dismissed = setup({ has: ["/p"], answers: [undefined, undefined] });
  await dismissed.open("/p");
  await dismissed.open("/p");
  assert.deepEqual(dismissed.calls.asked, ["/p", "/p"]);
  assert.deepEqual(dismissed.calls.set, []);
  assert.deepEqual(dismissed.calls.loaded, []);
});

test("trust: a question left open when another project opens is dropped; its project's extensions never load into the next", async () => {
  const s = setup({ has: ["/a", "/b"], answers: ["never", false] });
  await s.open("/a");
  await s.open("/b");
  s.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(s.calls.loaded, []);
  assert.deepEqual(s.calls.set, [["/b", false]]);
  assert.equal(s.trust.isTrusted("/a"), false);
});

test("trust: changing it later loads the extensions now; withdrawing it asks for a reload only when they were loaded", async () => {
  const s = setup({ has: ["/p"], stored: { "/p": false } });
  await s.open("/p");
  assert.deepEqual((await s.trust.change("/p", false)), { reload: false });
  await s.trust.change("/p", true);
  assert.deepEqual(s.calls.loaded, ["/p"]);
  assert.equal(s.trust.isTrusted(), true);
  assert.deepEqual(await s.trust.change("/p", false), { reload: true });
  assert.equal(s.trust.isTrusted(), false);
  await s.trust.change("/p", true);
  assert.deepEqual(s.calls.loaded, ["/p"], "loaded once a session");
});

test("trust: a trust that can't be read is no trust, and nothing is asked", async () => {
  const s = setup({ has: ["/p"] });
  const broken = new ProjectTrust({
    get: async () => { throw new Error("trusted-folders.json isn't valid JSON"); },
    set: async () => { throw new Error("never"); }, ask: async () => { throw new Error("never"); }, load: async () => { throw new Error("never"); },
    current: () => "/p", log: () => {},
  });
  await broken.opened("/p");
  assert.equal(broken.isTrusted(), false);
  void s;
});
