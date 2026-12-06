import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../image/index.ts";
import { smallestMipColor } from "../image/mipcolor";
import { parseModel, readModel } from "../model/mdl";
import { runJob, type DecodeJob } from "./decodejob";
import { DecodePool, decodeImageAsync, mipColorAsync, parseModelAsync, type WorkerLike } from "./decodepool";

/** A 2×1 uncompressed 32-bit TGA. */
const tga = new Uint8Array([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 32, 8, 10, 20, 255, 30, 40, 50, 60, 70, 80, 90]);

test("without workers the same code runs here, and errors keep their message", async () => {
  const pool = new DecodePool(null, 2);
  const got = await decodeImageAsync(tga, "a.tga", pool), want = decodeImage(tga, "a.tga");
  assert.deepEqual(Buffer.from(got.mip(0).rgba), Buffer.from(want.mip(0).rgba));
  await assert.rejects(decodeImageAsync(new Uint8Array(8), "x.blp", pool), (e: Error) => { try { decodeImage(new Uint8Array(8), "x.blp"); } catch (w) { return e.message === (w as Error).message; } return false; });
  await assert.rejects(parseModelAsync(new Uint8Array(8), pool), Error);
});

test("a worker that fails to start or crashes leaves the job to the main thread", async () => {
  const pool = new DecodePool(() => { throw new Error("no worker"); }, 2);
  assert.equal((await decodeImageAsync(tga, "a.tga", pool)).width, 2);
  const crashing = new DecodePool(() => {
    const w: WorkerLike = { onmessage: null, onerror: null, terminate() {}, postMessage() { setTimeout(() => w.onerror?.({}), 1); } };
    return w;
  }, 2);
  const [a, b] = await Promise.all([decodeImageAsync(tga, "a.tga", crashing), decodeImageAsync(tga, "b.tga", crashing)]);
  assert.deepEqual([a.width, b.width], [2, 2]);
});

/** A pool whose "worker" runs the job here but hands the result back through a structured clone, as a message does. */
const cloningPool = () => new DecodePool(() => {
  const w: WorkerLike = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(m) { const { id, job } = structuredClone(m) as { id: number; job: DecodeJob }; const result = structuredClone(runJob(job)); setTimeout(() => w.onmessage?.({ data: { id, result } }), 0); },
  };
  return w;
}, 2);

const MDL = new TextEncoder().encode('Version { FormatVersion 800, }\nModel "x" { NumGeosets 0, BlendTime 150, }\nSequences 1 {\n\tAnim "Stand" {\n\t\tInterval { 0, 1000 },\n\t}\n}\n');

test("the moved callers give the same through a worker pool and the synchronous fallback", async () => {
  for (const pool of [new DecodePool(null, 1), cloningPool()]) {
    assert.deepEqual(await mipColorAsync(tga, "a.tga", pool), smallestMipColor(decodeImage(tga, "a.tga")));
    assert.deepEqual(await parseModelAsync(MDL, pool), parseModel(MDL));
    const want = await readModel(["a.mdx", "b.mdl"], async (p) => { if (p.endsWith(".mdl")) return MDL; throw new Error("missing"); });
    const got = await readModel(["a.mdx", "b.mdl"], async (p) => { if (p.endsWith(".mdl")) return MDL; throw new Error("missing"); }, (b) => parseModelAsync(b, pool));
    assert.deepEqual(got, want);
    await assert.rejects(mipColorAsync(new Uint8Array(8), "x.blp", pool), Error);
  }
});

test("control: the clone-through pool really goes through the queue (a job that fails comes back as an error)", async () => {
  await assert.rejects(parseModelAsync(new Uint8Array(8), cloningPool()), Error);
});
