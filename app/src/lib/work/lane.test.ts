import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImageAsync, DecodePool, type WorkerLike } from "./decodepool";
import { runJob, type DecodeJob } from "./decodejob";
import { Lane } from "./lane";

const turn = () => new Promise<void>((done) => setTimeout(done));

test("a lane runs so many jobs at once, the others in the order they came, also after one that fails", async () => {
  const lane = new Lane(2), started: number[] = [], end: (() => void)[] = [];
  let running = 0, most = 0;
  const jobs = [0, 1, 2, 3, 4].map((i) => lane.run(async () => {
    started.push(i);
    most = Math.max(most, ++running);
    await new Promise<void>((done) => { end[i] = done; });
    running--;
    if (i === 1) throw new Error("one");
    return i;
  }));
  const results = Promise.allSettled(jobs);
  await turn();
  assert.deepEqual([started, lane.running, lane.waiting], [[0, 1], 2, 3]);
  end[1]();
  await turn();
  assert.deepEqual(started, [0, 1, 2], "the failed one's place is taken");
  end[0]();
  end[2]();
  await turn();
  assert.deepEqual(started, [0, 1, 2, 3, 4]);
  end[3]();
  end[4]();
  assert.deepEqual((await results).map((r) => (r.status === "fulfilled" ? r.value : "failed")), [0, "failed", 2, 3, 4]);
  assert.deepEqual([most, lane.running, lane.waiting], [2, 0, 0], "never more than two, and the lane is empty again");
  // A job asked for the moment another ends doesn't get in beside the one that waited.
  const l = new Lane(1);
  let inside = 0, worst = 0;
  const job = async () => { worst = Math.max(worst, ++inside); await turn(); inside--; };
  const first = l.run(job), second = l.run(job);
  await first;
  await Promise.all([second, l.run(job)]);
  assert.equal(worst, 1);
});

/** A 2×1 uncompressed 32-bit TGA. */
const tga = () => new Uint8Array([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 32, 8, 10, 20, 255, 30, 40, 50, 60, 70, 80, 90]);

test("the pool copies a file when a worker takes it, not while it waits, and hands over the copy only", async () => {
  const sent: { bytes: Uint8Array; transfer: ArrayBuffer[] }[] = [], answer: (() => void)[] = [];
  const pool = new DecodePool(() => {
    const w: WorkerLike = {
      onmessage: null, onerror: null, terminate() {},
      postMessage(m, transfer = []) {
        const { id, job } = structuredClone(m, { transfer }) as { id: number; job: DecodeJob };
        sent.push({ bytes: (m as { job: DecodeJob }).job.bytes, transfer });
        answer.push(() => w.onmessage?.({ data: { id, result: runJob(job) } }));
      },
    };
    return w;
  }, 1);
  const files = [tga(), tga(), tga()];
  let copies = 0;
  for (const f of files) Object.defineProperty(f, "slice", { value: (...a: [number?, number?]) => { copies++; return Uint8Array.prototype.slice.apply(f, a); } });
  const done = files.map((f, i) => decodeImageAsync(f, `${i}.tga`, pool));
  assert.equal(copies, 1, "one worker, one file copied: the two that wait are the caller's bytes still");
  for (let i = 0; i < 3; i++) { answer[i](); await turn(); }
  assert.deepEqual((await Promise.all(done)).map((d) => d.width), [2, 2, 2]);
  assert.equal(copies, 3);
  assert.ok(sent.every((s) => s.transfer.length === 1 && s.bytes.length === 0), "handed over, not copied once more by the message");
  assert.ok(files.every((f) => f.length === tga().length), "the caller's bytes stay whole");
});
