import test from "node:test";
import assert from "node:assert/strict";
import { Turns } from "./turns";
import { deriveAfterSave, type SaveDerivedPlace } from "./savederived";

/** A rebuild holding the turns until `release` is called. */
function heldRebuild(t: Turns) {
  let release!: () => void;
  const running = t.run(() => new Promise<void>((r) => { release = r; }));
  return { running, release: () => release() };
}

/** The editor's state the update works from: `saved` is what the derived files were last made for. */
function editor() {
  const s = { place: "open" as SaveDerivedPlace, saved: "old", written: [] as string[], handedOver: 0 };
  const deps = (snap: string) => ({
    place: () => s.place,
    update: async () => { s.written.push(`${s.saved}->${snap}`); s.saved = snap; },
    handOver: () => { s.handedOver++; },
  });
  return { s, deps };
}

test("a save in time updates the derived files before it ends", async () => {
  const t = new Turns(), { s, deps } = editor();
  const r = await deriveAfterSave(t, 1000, deps("v1"));
  assert.equal(r.inTime, true);
  assert.deepEqual(s.written, ["old->v1"]);
  assert.equal(s.saved, "v1");
});

test("a save past the limit behind a rebuild still updates the derived files once the rebuild ends", async () => {
  const t = new Turns(), { s, deps } = editor(), rebuild = heldRebuild(t);
  const r = await deriveAfterSave(t, 20, deps("v1"));
  assert.equal(r.inTime, false);
  assert.deepEqual(s.written, [], "not while the rebuild holds the turn");
  // A second save meanwhile queues after it, and starts from what the first made.
  const second = deriveAfterSave(t, 20, deps("v2"));
  rebuild.release();
  await rebuild.running;
  await r.done;
  await (await second).done;
  assert.deepEqual(s.written, ["old->v1", "v1->v2"]);
  assert.equal(s.saved, "v2", "the state the next update starts from advanced");
});

test("closed while the late update waits: it is handed to a rebuild of the saved files", async () => {
  const t = new Turns(), { s, deps } = editor(), rebuild = heldRebuild(t);
  const r = await deriveAfterSave(t, 20, deps("v1"));
  s.place = "closed";
  rebuild.release();
  await r.done;
  assert.deepEqual(s.written, []);
  assert.equal(s.handedOver, 1);
});

test("another project opened while the late update waits: nothing is written or handed on", async () => {
  const t = new Turns(), { s, deps } = editor(), rebuild = heldRebuild(t);
  const r = await deriveAfterSave(t, 20, deps("v1"));
  s.place = "elsewhere";
  rebuild.release();
  await r.done;
  assert.deepEqual(s.written, []);
  assert.equal(s.handedOver, 0);
});

test("a late update's failure is reported through `done`", async () => {
  const t = new Turns(), rebuild = heldRebuild(t);
  const r = await deriveAfterSave(t, 20, { place: () => "open", update: async () => { throw new Error("disk full"); }, handOver: () => {} });
  rebuild.release();
  await assert.rejects(r.done, /disk full/);
});
