import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../image/index.ts";
import { DecodePool, decodeImageAsync, parseModelAsync, type WorkerLike } from "./decodepool";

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
