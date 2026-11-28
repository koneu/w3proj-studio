import assert from "node:assert/strict";
import { test } from "node:test";
import { createRegen, type RegenRequest } from "./regen";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const req = (reason: string, root = "/p"): RegenRequest => ({ root, reason, language: "vJASS" });

test("a burst of requests is one run, after the last one", async () => {
  const runs: string[] = [];
  const r = createRegen(60, async (x) => { runs.push(x.reason); });
  r.request(req("a"));
  await wait(30);
  r.request(req("b"));
  await wait(30);
  r.request(req("c"));
  assert.deepEqual(runs, [], "nothing runs while requests keep coming");
  await r.idle();
  assert.deepEqual(runs, ["c"]);
});

test("a request during a run asks for one more after it, never two at once", async () => {
  let live = 0, peak = 0;
  const runs: string[] = [];
  const r = createRegen(10, async (x) => {
    live++; peak = Math.max(peak, live);
    runs.push(x.reason);
    await wait(80);
    live--;
  });
  r.request(req("first"));
  await wait(40);
  assert.deepEqual(runs, ["first"], "control: the first run is going");
  // Several during the run: one run follows, with the last.
  r.request(req("x"));
  await wait(20);
  r.request(req("y"));
  await r.idle();
  assert.deepEqual(runs, ["first", "y"]);
  assert.equal(peak, 1);
});

test("a failing run doesn't stop the next one; cancel drops what is due", async () => {
  const runs: string[] = [];
  const r = createRegen(10, async (x) => { runs.push(x.reason); if (x.reason === "bad") throw new Error("JassHelper failed"); });
  r.request(req("bad"));
  await r.idle();
  r.request(req("good"));
  await r.idle();
  assert.deepEqual(runs, ["bad", "good"]);
  r.request(req("dropped"));
  r.cancel();
  await wait(40);
  assert.deepEqual(runs, ["bad", "good"]);
});
