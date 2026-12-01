import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { BlobUrls, imageLoader, type PictureDeps } from "./imagecache";

/** A workbench with a project that can be switched, the game's files, and object URLs that are counted. */
function setup() {
  let root: string | null = "/maps/a";
  const listeners: (() => void)[] = [];
  const w3 = {
    workspace: { project: () => (root === null ? null : { root }), files: () => [], onDidChange: (l: () => void) => { listeners.push(l); return { dispose() {} }; }, readBytes: async () => new Uint8Array() },
    settings: { get: () => undefined },
    game: { read: async (path: string) => new TextEncoder().encode(path) },
  } as unknown as W3Api;
  const live = new Set<string>(), made: string[] = [], revoked: string[] = [];
  /** Encodes wait for `release` when held. */
  let hold: Promise<void> | null = null;
  const deps: PictureDeps = {
    encode: async (bytes, path) => { if (hold) await hold; if (/broken/.test(path)) throw new Error("no"); return new Blob([bytes.slice()]); },
    createUrl: () => { const u = `blob:test/${made.length}`; made.push(u); live.add(u); return u; },
    revokeUrl: (u) => { assert.ok(live.delete(u), `${u} revoked once, after it was made`); revoked.push(u); },
  };
  return {
    w3, deps, live, made, revoked,
    switchTo(next: string | null, tell = true) { root = next; if (tell) for (const l of listeners) l(); },
    holdEncodes() { let release!: () => void; hold = new Promise((r) => { release = r; }); return () => { hold = null; release(); }; },
  };
}

test("each picture gets one URL, cached; none is revoked while the project stays (control)", async () => {
  const s = setup();
  const load = imageLoader(s.w3, 64, s.deps);
  const a = await load("Icons\\A.blp"), again = await load("icons\\a.BLP"), b = await load("Icons\\B.blp");
  assert.equal(a, again, "the same path (any case) is cached");
  assert.notEqual(a, b);
  assert.deepEqual(s.made, [a, b]);
  assert.equal(s.revoked.length, 0, "a URL that is shown stays valid");
  assert.equal(load.held, 2);
  assert.equal(await load("Icons\\broken.blp"), null, "a picture that can't be made is null, and makes no URL");
  assert.equal(s.made.length, 2);
});

test("every URL made is revoked when the project changes, and the new project's are made anew", async () => {
  const s = setup();
  const load = imageLoader(s.w3, 64, s.deps);
  const first = [await load("A.blp"), await load("B.blp"), await load("C.blp")];
  s.switchTo("/maps/b");
  assert.deepEqual(s.revoked.sort(), [...first].sort(), "all of the old project's are revoked at the switch");
  assert.equal(s.live.size, 0);
  assert.equal(load.held, 0);
  const again = await load("A.blp");
  assert.ok(!first.includes(again!), "the new project reads its own picture (its imports may differ)");
  assert.equal(s.live.size, 1);
  // A switch the loader wasn't told of is seen at the next picture asked.
  s.switchTo("/maps/c", false);
  await load("B.blp");
  assert.ok(!s.live.has(again!), "revoked when the next picture is asked in another project");
  // Closing the project drops them too.
  s.switchTo(null);
  assert.equal(s.live.size, 0);
  assert.equal(s.revoked.length, s.made.length, "every URL made was revoked");
});

test("a picture still being made when the project changes leaves no URL behind", async () => {
  const s = setup();
  const load = imageLoader(s.w3, 64, s.deps);
  const release = s.holdEncodes();
  const pending = load("Slow.blp");
  s.switchTo("/maps/b");
  release();
  assert.equal(await pending, null, "the old project's picture isn't given out");
  assert.equal(s.made.length, 0, "and no URL was made for it");
  assert.notEqual(await load("Slow.blp"), null, "the new project's own is made");
  assert.equal(s.live.size, 1);
});

test("clear drops and revokes everything; BlobUrls revokes a replaced entry", async () => {
  const s = setup();
  const load = imageLoader(s.w3, undefined, s.deps);
  await load("A.blp");
  await load("B.blp");
  load.clear();
  assert.equal(s.live.size, 0);
  const urls = new BlobUrls(s.deps);
  const one = urls.add("k", new Blob(["1"]));
  const two = urls.add("k", new Blob(["2"]));
  assert.ok(!s.live.has(one) && s.live.has(two));
  urls.drop("k");
  urls.drop("k");
  assert.equal(urls.size, 0);
  assert.equal(s.live.size, 0);
});
