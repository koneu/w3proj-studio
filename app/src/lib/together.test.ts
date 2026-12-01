import assert from "node:assert/strict";
import { test } from "node:test";
import { firstFound, readTogether } from "./together";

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

test("control: the recorder sees one at a time when reads go one after another", async () => {
  const { state, read } = recorder();
  for (const k of ["a", "b", "c"]) await read(k);
  assert.equal(state.peak, 1);
});
