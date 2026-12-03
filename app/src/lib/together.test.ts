import assert from "node:assert/strict";
import { test } from "node:test";
import { firstFound, readTogether, rerunning } from "./together";

/** A reader that records how many calls were running at once. */
function recorder(delays: Record<string, number> = {}) {
  const state = { running: 0, peak: 0, started: [] as string[] };
  const read = async (key: string) => {
    state.started.push(key);
    state.peak = Math.max(state.peak, ++state.running);
    await new Promise((r) => setTimeout(r, delays[key] ?? 5));
    state.running--;
    return key.toUpperCase();
  };
  return { state, read };
}

test("readTogether starts every read before one finishes and keeps the order of the keys", async () => {
  const { state, read } = recorder({ a: 20, b: 1 });
  const got = await readTogether(["a", "b", "c"], read);
  assert.equal(state.peak, 3);
  assert.deepEqual([...got], [["a", "A"], ["b", "B"], ["c", "C"]]);
});

test("firstFound asks all kinds together and the first kind in order wins, not the first to finish", async () => {
  const { state, read } = recorder({ a: 20, b: 1 });
  const got = await firstFound(["a", "b", "c"], async (k) => { const v = await read(k); return k === "a" || k === "b" ? v : undefined; });
  assert.equal(state.peak, 3);
  assert.equal(got, "A");
  assert.equal(await firstFound(["a"], async () => undefined), undefined);
});

test("rerunning: a call while a run reads waits for a run begun after it (one for many calls), one at a time", async () => {
  let project = "A", runs = 0, running = 0, peak = 0;
  const shown: string[] = [];
  const gates: (() => void)[] = [];
  const refresh = rerunning(async () => {
    runs++;
    peak = Math.max(peak, ++running);
    const read = project;
    await new Promise<void>((r) => gates.push(r));
    shown.push(read);
    running--;
  });
  const first = refresh();
  // Another project opens while the first run reads: its refresh, and two more, wait for one run that reads B.
  project = "B";
  const second = refresh(), third = refresh(), fourth = refresh();
  assert.equal(second, third);
  assert.equal(third, fourth);
  gates.shift()!();
  await first;
  await new Promise((r) => setImmediate(r));
  gates.shift()!();
  await second;
  assert.deepEqual(shown, ["A", "B"], "the last read is B's");
  assert.equal(runs, 2);
  assert.equal(peak, 1);
  // Idle again: a call runs at once; a failed run doesn't stop the next.
  const failing = rerunning(async () => { runs++; throw new Error("git failed"); });
  await assert.rejects(failing(), /git failed/);
  await assert.rejects(failing(), /git failed/);
});

test("control: the recorder sees one at a time when reads go one after another", async () => {
  const { state, read } = recorder();
  for (const k of ["a", "b", "c"]) await read(k);
  assert.equal(state.peak, 1);
});
