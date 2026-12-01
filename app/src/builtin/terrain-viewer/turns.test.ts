import test from "node:test";
import assert from "node:assert/strict";
import { Turns } from "./turns";

/** A job that takes a while: it gives other work a turn (the length doesn't matter, the queue is what is tested). */
const later = (_ms: number) => new Promise<void>((r) => setImmediate(r));

test("jobs run one at a time, in the order they were queued", async () => {
  const t = new Turns(), log: string[] = [];
  let inFlight = 0, most = 0;
  const job = (name: string, ms: number) => async () => {
    inFlight++; most = Math.max(most, inFlight); log.push(`${name} start`);
    await later(ms);
    inFlight--; log.push(`${name} end`);
    return name;
  };
  const results = await Promise.all([t.run(job("a", 30)), t.run(job("b", 5)), t.runWithin(job("c", 1), 1000)]);
  assert.equal(most, 1);
  assert.deepEqual(log, ["a start", "a end", "b start", "b end", "c start", "c end"]);
  assert.deepEqual(results, ["a", "b", { ran: true, value: "c" }]);
});

test("a failed job doesn't hold the next, and its caller gets the failure", async () => {
  const t = new Turns();
  const failed = t.run(async () => { throw new Error("broken"); });
  const next = t.runWithin(async () => "ok", 1000);
  await assert.rejects(failed, /broken/);
  assert.deepEqual(await next, { ran: true, value: "ok" });
  await assert.rejects(t.runWithin(async () => { throw new Error("own"); }, 1000), /own/);
  assert.equal(await t.run(async () => 1), 1);
});

test("runWithin stops waiting for jobs before it that don't end in time, but its job still runs in its turn", async () => {
  const t = new Turns(), log: string[] = [];
  let release!: () => void;
  const hung = t.run(() => new Promise<void>((r) => { release = r; }));
  const r = await t.runWithin(async () => { log.push("late job"); return "late"; }, 20);
  assert.equal(r.ran, false);
  assert.equal(log.length, 0, "not run while the job before it holds the turn");
  const after = t.run(async () => { log.push("after"); return "after"; });
  release();
  await hung;
  assert.equal(await after, "after");
  assert.equal(r.ran === false && await r.later, "late");
  assert.deepEqual(log, ["late job", "after"], "in its turn: before the jobs queued after it");
});

test("a late job's failure is its `later`'s, not an unhandled rejection", async () => {
  const t = new Turns();
  let release!: () => void;
  const hung = t.run(() => new Promise<void>((r) => { release = r; }));
  const r = await t.runWithin(async () => { throw new Error("late failure"); }, 10);
  release();
  await hung;
  assert.equal(r.ran, false);
  if (!r.ran) await assert.rejects(r.later, /late failure/);
  assert.equal(await t.run(async () => "next"), "next");
});

test("a job that has started is waited for past the time limit", async () => {
  const t = new Turns();
  const r = await t.runWithin(async () => { await later(40); return "slow"; }, 10);
  assert.deepEqual(r, { ran: true, value: "slow" });
});
