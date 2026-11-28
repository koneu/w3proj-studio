import assert from "node:assert/strict";
import { test } from "node:test";
import { AutoRun } from "./autorun";

function rig(enabled = () => true) {
  const timers: { f: () => void; ms: number; live: boolean }[] = [];
  const gates: (() => void)[] = [];
  let runs = 0, active = 0, maxActive = 0;
  const a = new AutoRun({
    delay: 500, enabled,
    run: () => { runs++; active++; maxActive = Math.max(maxActive, active); return new Promise<void>((r) => gates.push(() => { active--; r(); })); },
    setTimer: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { (t as { live: boolean }).live = false; },
  });
  const fireTimer = async () => { const t = timers.filter((x) => x.live).pop(); if (t) { t.live = false; t.f(); } await Promise.resolve(); };
  const finish = async () => { gates.shift()?.(); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { a, timers, fireTimer, finish, runs: () => runs, maxActive: () => maxActive };
}

test("one run after a burst of requests", async () => {
    const r = rig();
    r.a.request(); r.a.request(); r.a.request();
    assert.equal(r.timers.filter((t) => t.live).length, 1);
    await r.fireTimer();
    assert.equal(r.runs(), 1);
    await r.finish();
    assert.equal(r.timers.filter((t) => t.live).length, 0);
  });
test("a request during a run gives exactly one more run after it, never two at once", async () => {
    const r = rig();
    r.a.request(); await r.fireTimer();
    r.a.request(); r.a.request();
    assert.equal(r.runs(), 1);
    await r.finish();
    await r.fireTimer();
    assert.equal(r.runs(), 2);
    await r.finish();
    assert.equal(r.timers.filter((t) => t.live).length, 0);
    assert.equal(r.maxActive(), 1);
  });
test("off: nothing is scheduled, and a run due when it is switched off doesn't start", async () => {
    let on = false;
    const r = rig(() => on);
    r.a.request();
    assert.equal(r.timers.length, 0);
    on = true; r.a.request(); on = false;
    await r.fireTimer();
    assert.equal(r.runs(), 0);
  });
test("dispose cancels the pending run", async () => {
    const r = rig();
    r.a.request(); r.a.dispose();
    await r.fireTimer();
    assert.equal(r.runs(), 0);
    r.a.request();
    assert.equal(r.timers.length, 1);
  });
