// Image decoding and model parsing off the main thread: a small pool of module workers, with the same code
// (decodejob.ts) run synchronously where there are none (unit tests, a browser without them) or one fails to start.

import type { DecodedImage } from "../image/index.ts";
import type { Shrunk } from "../image/shrink.ts";
import type { ModelLook } from "../model/look";
import type { Model } from "../model/mdx";
import { imageOf, runJob, type DecodeJob, type DecodeResult } from "./decodejob";
import { Lane } from "./lane";

export interface WorkerLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
  onmessage: ((ev: { data: { id: number; result: DecodeResult } }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

interface Pending { job: DecodeJob; resolve: (r: DecodeResult) => void }

export class DecodePool {
  private workers: { w: WorkerLike; busy: number | null }[] = [];
  private queue: Pending[] = [];
  private running = new Map<number, Pending>();
  private next = 0;

  constructor(private make: (() => WorkerLike) | null, private size: number) {}

  private spawn(): boolean {
    if (!this.make || this.workers.length >= this.size) return false;
    let w: WorkerLike;
    try { w = this.make(); } catch { this.make = null; return false; }
    const slot = { w, busy: null as number | null };
    w.onmessage = (ev) => this.done(slot, ev.data.id, ev.data.result);
    w.onerror = () => this.broke(slot);
    this.workers.push(slot);
    return true;
  }

  /** A worker that fails (not startable, crashed): its job and the rest run here, and no more are started. */
  private broke(slot: { w: WorkerLike; busy: number | null }) {
    this.make = null;
    this.workers = this.workers.filter((s) => s !== slot);
    try { slot.w.terminate(); } catch { /* gone */ }
    const lost = slot.busy === null ? undefined : this.running.get(slot.busy);
    if (slot.busy !== null) this.running.delete(slot.busy);
    if (lost) lost.resolve(runJob(lost.job));
    if (!this.workers.length) for (const p of this.queue.splice(0)) p.resolve(runJob(p.job));
    else this.pump();
  }

  private done(slot: { busy: number | null }, id: number, result: DecodeResult) {
    const p = this.running.get(id);
    this.running.delete(id);
    slot.busy = null;
    p?.resolve(result);
    this.pump();
  }

  private pump() {
    while (this.queue.length) {
      let slot = this.workers.find((s) => s.busy === null);
      if (!slot && this.spawn()) slot = this.workers[this.workers.length - 1];
      if (!slot) {
        // No worker could be started: here, then.
        if (!this.make && !this.workers.length) for (const q of this.queue.splice(0)) q.resolve(runJob(q.job));
        return;
      }
      const p = this.queue.shift()!, id = this.next++;
      slot.busy = id;
      this.running.set(id, p);
      // Copied only now, and the copy handed over: a job that waits holds nothing but the caller's bytes, and the worker's
      // are the one copy made (the caller may have them from a cache: they are never handed over themselves).
      const bytes = p.job.bytes.slice();
      slot.w.postMessage({ id, job: { ...p.job, bytes } }, [bytes.buffer]);
    }
  }

  run(job: DecodeJob): Promise<DecodeResult> {
    if (!this.make) return Promise.resolve(runJob(job));
    return new Promise((resolve) => { this.queue.push({ job, resolve }); this.pump(); });
  }

  dispose() {
    for (const s of this.workers) s.w.terminate();
    this.workers = [];
    for (const p of this.queue.splice(0)) p.resolve(runJob(p.job));
  }
}

const sizeOf = () => Math.max(1, Math.min(4, ((globalThis.navigator?.hardwareConcurrency as number | undefined) ?? 2) - 1));

// Declared here, not taken from the DOM lib: the headless build has none and reaches this file. Written as `new Worker(new URL(..))` for the bundler.
declare const Worker: (new (url: URL, options: { type: "module" }) => WorkerLike) | undefined;

/** How many images, and how many models, are read for the pool at once, from the read to the use of what came of it.
 *  A file read and waiting for a worker is memory held for nothing (measured on a large map: up to 550 of them, 430 MB;
 *  the larger part of the peak were the second copies pump() no longer makes). Enough that the workers never wait for
 *  a read. */
export const imageLane = new Lane(12);
export const modelLane = new Lane(16);

let shared: DecodePool | undefined;
/** The app's pool: workers where the environment has them. */
export function decodePool(): DecodePool {
  return shared ??= new DecodePool(
    typeof Worker === "undefined" ? null : () => new Worker(new URL("./decode.worker.ts", import.meta.url), { type: "module" }),
    sizeOf());
}

/** decodeImage, in a worker when there is one. The bytes are copied, not taken: the caller keeps them, and doesn't change
 *  them until this is done. `need`: only at the size that has so many texels along a side (shrinkImage). */
export async function decodeImageAsync(bytes: Uint8Array, name = "", pool: DecodePool = decodePool(), need?: number): Promise<DecodedImage & { from?: Shrunk }> {
  const r = await pool.run({ kind: "image", bytes, name, ...(need === undefined ? {} : { need }) });
  if (!r.ok) throw new Error(r.message);
  if (!("image" in r)) throw new Error("decode worker: wrong answer");
  return imageOf(r.image, bytes, name);
}

/** parseModel (kind "mdx": parseMdx, which takes no MDL text), in a worker when there is one. `full`: without the meshes
 *  of the lower detail levels (fullDetailOnly). */
export async function parseModelAsync(bytes: Uint8Array, pool: DecodePool = decodePool(), kind: "model" | "mdx" = "model", full = false): Promise<Model> {
  const r = await pool.run({ kind, bytes, ...(full ? { full } : {}) });
  if (!r.ok) throw new Error(r.message);
  if (!("model" in r)) throw new Error("decode worker: wrong answer");
  return r.model;
}

/** modelLook of parseModel(bytes), in a worker when there is one (the model itself stays there). */
export async function modelLookAsync(bytes: Uint8Array, pool: DecodePool = decodePool()): Promise<ModelLook> {
  const r = await pool.run({ kind: "look", bytes });
  if (!r.ok) throw new Error(r.message);
  if (!("look" in r)) throw new Error("decode worker: wrong answer");
  return r.look;
}

/** smallestMipColor of decodeImage(bytes, name), in a worker when there is one (the picture itself stays there). */
export async function mipColorAsync(bytes: Uint8Array, name = "", pool: DecodePool = decodePool()): Promise<[number, number, number] | null> {
  const r = await pool.run({ kind: "color", bytes, name });
  if (!r.ok) throw new Error(r.message);
  if (!("color" in r)) throw new Error("decode worker: wrong answer");
  return r.color;
}
