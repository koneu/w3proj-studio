// The decode pool against the game's own files: what a worker hands back is, byte for byte, what the main thread
// reads (decodeImage / parseModel). The workers here are stand-ins that run the worker's job over a real structured
// clone with transfer, as postMessage does. Skipped without the game (the corpus tier needs it).

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../image/index.ts";
import { gameFiles } from "../testhelpers/gamefiles";
import { skipOrFail } from "../testhelpers/testutil";
import { parseMdx } from "../model/mdx";
import { parseModel } from "../model/mdl";
import { runJob, transferables, type DecodeJob } from "./decodejob";
import { DecodePool, decodeImageAsync, parseModelAsync, type WorkerLike } from "./decodepool";

const WHY = "no game or release CLI (.game-path, target/release/w3proj)";
const TEXTURES = ["Textures\\Footman.blp", "ReplaceableTextures\\TeamColor\\TeamColor00.blp", "Textures\\Black32.blp", "UI\\Glues\\Loading\\Loading-Background.blp"];
const MODELS = ["Units\\Human\\Footman\\Footman.mdx", "Doodads\\Terrain\\Rock\\Rock0.mdx", "Units\\Orc\\Grunt\\Grunt.mdx"];

/** A worker that answers on the next tick, over structured clones of what it is sent and what it answers. */
function fakeWorker(log: { started: number; busy: number; peak: number }): WorkerLike {
  log.started++;
  const w: WorkerLike = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(message) {
      const { id, job } = structuredClone(message) as { id: number; job: DecodeJob };
      log.busy++; log.peak = Math.max(log.peak, log.busy);
      setTimeout(() => {
        const result = runJob(job);
        const sent = structuredClone({ id, result }, { transfer: transferables(result) });
        log.busy--;
        w.onmessage?.({ data: sent });
      }, 1);
    },
  };
  return w;
}

const same = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

test("a texture decoded by the pool is the one decodeImage reads", async (t) => {
  const files = gameFiles(TEXTURES);
  if (!files.length) return skipOrFail(t, WHY);
  const log = { started: 0, busy: 0, peak: 0 };
  const pool = new DecodePool(() => fakeWorker(log), 3);
  for (const f of files) {
    const want = decodeImage(f.bytes, f.name), before = f.bytes.slice();
    const got = await decodeImageAsync(f.bytes, f.name, pool);
    assert.ok(same(f.bytes, before), "the caller's bytes are kept");
    assert.deepEqual([got.format, got.width, got.height, got.hasAlpha, got.mipCount], [want.format, want.width, want.height, want.hasAlpha, want.mipCount]);
    assert.equal(!!got.blocks, !!want.blocks);
    got.blocks?.levels.forEach((l, i) => assert.ok(same(l.data, want.blocks!.levels[i].data), `${f.name} block level ${i}`));
    for (let level = 0; level < Math.min(3, want.mipCount); level++) assert.ok(same(got.mip(level).rgba, want.mip(level).rgba), `${f.name} mip ${level}`);
  }
  assert.ok(log.started >= 1);
  pool.dispose();
});

test("a model parsed by the pool is the one parseModel reads; jobs run side by side", async (t) => {
  const files = gameFiles(MODELS);
  if (!files.length) return skipOrFail(t, WHY);
  const log = { started: 0, busy: 0, peak: 0 };
  const pool = new DecodePool(() => fakeWorker(log), 3);
  const got = await Promise.all(files.map((f) => parseModelAsync(f.bytes, pool)));
  files.forEach((f, i) => assert.deepEqual(got[i], parseModel(f.bytes), f.name));
  const mdx = await Promise.all(files.map((f) => parseModelAsync(f.bytes, pool, "mdx")));
  files.forEach((f, i) => assert.deepEqual(mdx[i], parseMdx(f.bytes), f.name));
  if (files.length > 1) assert.ok(log.peak > 1 && log.started <= 3, `peak ${log.peak}, started ${log.started}`);
  pool.dispose();
});

test("control: the comparison sees a changed byte", async (t) => {
  const [f] = gameFiles([TEXTURES[0]]);
  if (!f) return skipOrFail(t, WHY);
  const want = decodeImage(f.bytes, f.name).mip(0).rgba, got = (await decodeImageAsync(f.bytes, f.name, new DecodePool(null, 1))).mip(0).rgba.slice();
  assert.ok(same(got, want));
  got[got.length >> 1] ^= 1;
  assert.ok(!same(got, want));
});
