// The idle JassHelper run (live.ts): typing moves it back, one run at a time, a stale answer is dropped.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LiveSlow } from "./live";

/** A run the test finishes by hand. */
function fakeRuns() {
  const runs: { text: string; stale: () => boolean; finish: () => void }[] = [];
  const run = (text: string, stale: () => boolean) => new Promise<void>((done) => { runs.push({ text, stale, finish: done }); });
  return { runs, run };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test("a run starts after the quiet time, and typing moves it back (debounce)", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { runs, run } = fakeRuns();
    const live = new LiveSlow({ idleMs: 3000, run });
    live.typed("a");
    mock.timers.tick(2999);
    assert.equal(runs.length, 0, "not before the quiet time");
    live.typed("ab");
    mock.timers.tick(2999);
    assert.equal(runs.length, 0, "typing started the quiet time again");
    mock.timers.tick(1);
    assert.deepEqual(runs.map((r) => r.text), ["ab"], "one run, on the last text");
    live.dispose();
  } finally { mock.timers.reset(); }
});

test("never two runs at once: typing during a run makes it stale and the next one waits for it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { runs, run } = fakeRuns();
    const live = new LiveSlow({ idleMs: 1000, run });
    live.typed("a");
    mock.timers.tick(1000);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].stale(), false);
    live.typed("ab");
    assert.equal(runs[0].stale(), true, "more typing cancels the run's answer");
    mock.timers.tick(5000);
    assert.equal(runs.length, 1, "the first run is still going: no second one");
    assert.equal(live.running, true);
    runs[0].finish();
    await flush();
    assert.equal(live.running, false);
    mock.timers.tick(1000);
    assert.deepEqual(runs.map((r) => r.text), ["a", "ab"], "the next run starts once the first is through");
    assert.equal(runs[1].stale(), false);
    live.dispose();
    assert.equal(runs[1].stale(), true, "disposed: stale");
  } finally { mock.timers.reset(); }
});

test("not ready (setting off, nothing to compile with): no run, asked again later", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { runs, run } = fakeRuns();
    let ready = false;
    const live = new LiveSlow({ idleMs: 1000, run, ready: () => ready, retryMs: 500 });
    live.typed("a");
    mock.timers.tick(1000);
    mock.timers.tick(500);
    assert.equal(runs.length, 0);
    ready = true;
    mock.timers.tick(500);
    assert.equal(runs.length, 1);
    live.dispose();
  } finally { mock.timers.reset(); }
});

test("cancel and dispose stop a waiting run; a failing run doesn't stop the next", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let calls = 0;
    const live = new LiveSlow({ idleMs: 1000, run: async () => { calls++; throw new Error("boom"); } });
    live.typed("a");
    live.cancel();
    mock.timers.tick(5000);
    assert.equal(calls, 0, "cancelled before it started");
    live.typed("b");
    mock.timers.tick(1000);
    await flush();
    assert.equal(calls, 1);
    live.typed("c");
    mock.timers.tick(1000);
    assert.equal(calls, 2, "a run that failed is over");
    live.dispose();
    live.typed("d");
    mock.timers.tick(5000);
    await flush();
    assert.equal(calls, 2, "nothing after dispose");
  } finally { mock.timers.reset(); }
});
