import { test } from "node:test";
import assert from "node:assert/strict";
import { RamPoll, RAM_EVERY_MS, bytesText, memoryText } from "./memoryline";

const GB = 1024 ** 3, MB = 1024 ** 2;
const later = () => new Promise<void>((r) => setTimeout(r, 0));

test("sizes read in MB below a GB and GB above", () => {
  assert.deepEqual([bytesText(820 * MB), bytesText(1.84 * GB), bytesText(0)], ["820 MB", "1.8 GB", "0 MB"]);
});

test("the text names what is counted, and leaves out a line that isn't known", () => {
  assert.equal(memoryText(2.4 * GB, 1.8 * GB), "RAM 2.4 GB (app and web view)\nVRAM about 1.8 GB (this view)");
  assert.equal(memoryText(null, 300 * MB), "VRAM about 300 MB (this view)");
  assert.equal(memoryText(null, null), "");
});

test("RAM is asked at most every 2 s, never twice at once, and only while wanted", async () => {
  let asked = 0, release: (n: number) => void = () => {};
  const poll = new RamPoll(() => { asked++; return new Promise<number>((r) => { release = r; }); });
  poll.poll(0, false);
  assert.equal(asked, 0);
  poll.poll(0, true);
  poll.poll(RAM_EVERY_MS + 1, true); // the first is still out
  assert.equal(asked, 1);
  release(5 * GB);
  await later();
  assert.equal(poll.bytes, 5 * GB);
  poll.poll(RAM_EVERY_MS - 1, true); // too soon after the first ask (at 0)
  assert.equal(asked, 1);
  poll.poll(RAM_EVERY_MS + 1, true);
  assert.equal(asked, 2);
});

test("no backend: the line stays out; a stopped poll asks no more and drops a late answer", async () => {
  const none = new RamPoll(() => Promise.reject(new Error("no such command")));
  none.poll(0, true);
  await later();
  assert.equal(none.bytes, null);
  let release: (n: number) => void = () => {};
  const poll = new RamPoll(() => new Promise<number>((r) => { release = r; }));
  poll.poll(0, true);
  poll.stop();
  release(GB);
  await later();
  assert.equal(poll.bytes, null);
  poll.poll(10 * RAM_EVERY_MS, true);
  assert.equal(poll.bytes, null);
});
