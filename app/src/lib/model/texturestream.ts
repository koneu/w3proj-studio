// The placed models' textures on the GPU, each only as large as it is seen. A texture is first uploaded small
// (lib/image/shrink.ts SMALL_SIDE); when a model using it is large enough on screen to show more, its file is read again
// and a larger one takes its place. Over a limit of memory, large ones that weren't needed for longest go first.
//
// The small and the large version are textures of their own, each starting at its own level 0, and the handle is swapped
// wherever it is held. One texture with a raised TEXTURE_BASE_LEVEL would need no swap, but a driver (ANGLE on D3D11) may
// allocate its whole chain all the same. The small one stays beside the large one (a 64th of a 2048×2048's memory), so
// giving up the large one needs no file and can't fail.

import { dropLevels, levelForNeed, type ShrunkImage } from "../image/shrink";
import type { DecodedImage } from "../image/index";
import { contextLost, createTexture, textureBytes } from "./gltexture";

/** What planning reads and follows of a texture. Levels count from the file's largest (0); `low` is the small version's. */
export interface StreamState {
  /** The file's size in texels; 0 until it was first loaded. */
  width: number;
  height: number;
  /** How many of the file's largest levels can be left off, and how many the small version leaves off. */
  most: number;
  low: number;
  /** The level it is drawn from now: `low` without a large version. */
  level: number;
  /** Bytes per texel of the top level, its smaller levels included, and the small version's bytes. */
  perTexel: number;
  smallBytes: number;
  /** Texels along a side it is needed at now: 0 when nothing in view shows it, Infinity for the whole file. */
  need: number;
  /** When a large version was last needed (ms). */
  usedAt: number;
  /** A larger or smaller version is being loaded, at this level. */
  loading: number | null;
  /** Not loaded again before this moment (ms): its file couldn't be read. */
  retryAt: number;
}

/** A large version of no use now is given up for another only after so long (ms): a camera moving to and fro would
 *  have the same files read again and again. */
export const KEEP_MS = 3000;
/** Everything in view at full sharpness must fit in this part of the limit before a lowered sharpness is raised again. */
const RAISE_AT = 0.85;
/** The most every need is lowered by, in levels, when what is in view doesn't fit. */
const MOST_LOWERED = 6;

/** The memory a version at `level` takes besides the small one. */
export function largeBytes(t: StreamState, level: number): number {
  return level >= t.low ? 0 : (t.perTexel * t.width * t.height) / 4 ** level;
}

/** The level a texture should have for its need, lowered by `lowered` levels. */
export function wantedLevel(t: StreamState, lowered: number): number {
  return t.need > 0 ? levelForNeed(t.width, t.height, t.need / 2 ** lowered, t.most) : t.low;
}

export interface StreamPlan<T> {
  /** Large versions to give up now. */
  drop: T[];
  /** Versions to load, the most needed first. */
  load: { texture: T; level: number }[];
  /** How many levels every need is lowered by from here on. */
  lowered: number;
}

/**
 * What to load and what to give up so that what is in view is sharp within `limit` bytes. `lowered` is the last plan's.
 * When even the textures in view don't fit, all of them get a level less, until they do: the same view always gives the
 * same plan, so nothing is loaded and given up in turns. `slots`: how many loads may be started. `now` (ms) tells how
 * long a large version has been of no use (KEEP_MS, not waited for with `hurry`).
 */
export function planTextures<T extends StreamState>(textures: Iterable<T>, limit: number, lowered: number, slots: number, now: number, hurry = false): StreamPlan<T> {
  const all = [...textures].filter((t) => t.width > 0), seen = all.filter((t) => t.need > 0);
  const small = all.reduce((n, t) => n + t.smallBytes, 0);
  const inView = (by: number) => seen.reduce((n, t) => n + largeBytes(t, wantedLevel(t, by)), small);
  while (lowered < MOST_LOWERED && inView(lowered) > limit) lowered++;
  while (lowered > 0 && inView(lowered - 1) <= limit * RAISE_AT) lowered--;

  let used = small;
  const spare: T[] = [], wanted: { texture: T; level: number; by: number }[] = [], tooFine: T[] = [];
  for (const t of all) {
    const want = wantedLevel(t, lowered);
    // A load under way counts with what it will hold, beside the version it replaces.
    used += largeBytes(t, t.level) + (t.loading === null ? 0 : largeBytes(t, t.loading));
    if (t.level < t.low && want < t.low) t.usedAt = now;
    if (t.loading !== null) continue;
    if (want < t.level) { if (now >= t.retryAt) wanted.push({ texture: t, level: want, by: t.level - want }); }
    else if (want > t.level) (want >= t.low ? spare : tooFine).push(t);
  }
  // Longest of no use first.
  spare.sort((a, b) => a.usedAt - b.usedAt);
  // Furthest from its need first; of two, the one that shows it larger.
  wanted.sort((a, b) => b.by - a.by || b.texture.need - a.texture.need);
  const drop: T[] = [], load: StreamPlan<T>["load"] = [];
  const makeRoom = (bytes: number, anyAge: boolean) => {
    while (used + bytes > limit && spare.length && (anyAge || now - spare[0].usedAt >= KEEP_MS)) {
      const t = spare.shift()!;
      used -= largeBytes(t, t.level);
      drop.push(t);
    }
    return used + bytes <= limit;
  };
  makeRoom(0, true);
  for (const { texture, level } of wanted) {
    if (load.length >= slots) break;
    const bytes = largeBytes(texture, level);
    if (!makeRoom(bytes, hurry)) break;
    used += bytes;
    load.push({ texture, level });
  }
  // Still over, or something waits for room: what is in view finer than it needs to be is loaded again smaller.
  if (used > limit || load.length < Math.min(slots, wanted.length)) {
    tooFine.sort((a, b) => largeBytes(b, b.level) - largeBytes(a, a.level));
    for (const t of tooFine) if (load.length < slots && now >= t.retryAt) load.push({ texture: t, level: wantedLevel(t, lowered) });
  }
  return { drop, load, lowered };
}

/** A texture whose GL handle changes with its size: whoever draws with it gets each one through `hold`. */
export class StreamedTexture implements StreamState {
  width = 0; height = 0; most = 0; low = 0; level = 0; perTexel = 0; smallBytes = 0;
  need = 0; usedAt = 0; loading: number | null = null; retryAt = 0;
  small: WebGLTexture | null = null;
  large: WebGLTexture | null = null;
  /** Deleted: nothing is loaded or uploaded for it any more. */
  freed = false;
  private holders: ((texture: WebGLTexture | null) => void)[] = [];
  /** Reads the file and decodes it at the size with `need` texels along a side; null until a file was found. */
  read: ((need: number) => Promise<DecodedImage & { from?: ShrunkImage["from"] }>) | null = null;
  /** The first load: the handle, null when there is no texture to be had. */
  loaded: Promise<WebGLTexture | null> = Promise.resolve(null);

  constructor(readonly repeat: [boolean, boolean]) {}

  /** The handle to draw with now. */
  get handle(): WebGLTexture | null { return this.large ?? this.small; }

  /** Gives `set` the handle, now if there is one and whenever it changes. */
  hold(set: (texture: WebGLTexture | null) => void) {
    this.holders.push(set);
    if (this.handle) set(this.handle);
  }

  changed() { for (const set of this.holders) set(this.handle); }
  release() { this.holders = []; }
}

/** How many larger versions are loaded at once. */
const LOADS = 4;
/** How long a texture whose file couldn't be read again is left as it is (ms). */
const RETRY_MS = 30_000;

/** One GL context's streamed textures. */
export class TextureStream {
  private readonly textures = new Set<StreamedTexture>();
  private readonly jobs = new Set<Promise<void>>();
  private lowered = 0;
  private limitBytes = Infinity;
  private disposed = false;
  /** Pictures being made (sharpFor): what they show isn't given up, and the limit doesn't count meanwhile. */
  private readonly held = new Set<ReadonlyMap<StreamedTexture, number>>();
  private view: ReadonlyMap<StreamedTexture, number> = new Map();
  /** Whether anything a plan depends on changed since the last one. */
  private stale = true;
  /** When the next load that failed is due again (ms): planned then even if nothing changed. */
  private retryDue = Infinity;
  /** Loads of another size ended, and large versions given up, so far. */
  readonly counts = { loads: 0, drops: 0, failed: 0 };

  /** `changed`: a texture was replaced by a larger or smaller one (the view is drawn again). */
  constructor(private readonly gl: WebGL2RenderingContext, private readonly changed: () => void) {}

  /** The most memory the textures should take, in bytes. The small versions stay even if they alone take more. */
  set limit(bytes: number) { if (bytes !== this.limitBytes) { this.limitBytes = bytes; this.stale = true; } }
  get limit() { return this.limitBytes; }

  /** What the textures take now, in bytes: all, and the small versions alone; how many there are, how many of them have a
   *  large version; and by how many levels everything in view is kept under its need to fit the limit. */
  get use() {
    let bytes = 0, small = 0, large = 0;
    for (const t of this.textures) {
      const s = textureBytes(t.small), l = textureBytes(t.large);
      bytes += s + l;
      small += s;
      if (t.large) large++;
    }
    return { bytes, small, textures: this.textures.size, large, lowered: this.lowered, loading: this.jobs.size };
  }

  /** Takes a texture in: from here on it is kept at the size it is needed at. */
  add(t: StreamedTexture): StreamedTexture { this.textures.add(t); return t; }

  /** Puts an image of the texture's file on the GPU (its first, or one of another size) and deletes what it replaces.
   *  Nothing once the texture or the stream is gone, or while the context is lost: the texture stays as it was, and a
   *  larger version is asked for again when the context is back (update). */
  place(t: StreamedTexture, image: DecodedImage & { from?: ShrunkImage["from"] }): WebGLTexture | null {
    if (t.freed || this.disposed || contextLost(this.gl)) return null;
    const gl = this.gl, from = image.from ?? { width: image.width, height: image.height, level: 0, most: 0 };
    const low = levelForNeed(from.width, from.height, 0, from.most), options = { repeat: t.repeat };
    // The file may be another one by now (the map's import was replaced): then its small version goes too.
    const same = !!t.small && t.width === from.width && t.height === from.height && t.low === low;
    const made = createTexture(gl, image, options);
    const small = made && from.level < low && !same ? createTexture(gl, dropLevels(image, low - from.level), options) : null;
    // The context went during an upload: what was made went with it.
    if (!made || contextLost(gl)) return null;
    const old = [t.large];
    if (from.level < low) {
      t.large = made;
      if (small) { old.push(t.small); t.small = small; }
    } else {
      old.push(t.small);
      t.small = made;
      t.large = null;
    }
    Object.assign(t, { width: from.width, height: from.height, most: from.most, low, level: Math.min(from.level, low) });
    t.smallBytes = textureBytes(t.small);
    t.perTexel = textureBytes(made) / Math.max(1, image.width * image.height);
    t.changed();
    for (const o of old) if (o) gl.deleteTexture(o);
    this.stale = true;
    return t.handle;
  }

  private drop(t: StreamedTexture) {
    const old = t.large;
    if (!old || !t.small) return;
    t.large = null;
    t.level = t.low;
    t.changed();
    this.gl.deleteTexture(old);
    this.counts.drops++;
  }

  /** Deletes a texture. A load of it that is still running ends without uploading anything. */
  free(t: StreamedTexture) {
    if (t.freed) return;
    t.freed = true;
    for (const x of [t.large, t.small]) if (x) this.gl.deleteTexture(x);
    t.large = t.small = null;
    t.release();
    this.textures.delete(t);
    this.stale = true;
  }

  /** What the view shows: the texels along a side each texture is needed at (those left out: not in view). */
  look(needs: ReadonlyMap<StreamedTexture, number>) { this.view = needs; this.stale = true; }

  private setNeeds() {
    for (const t of this.textures) t.need = 0;
    for (const needs of [this.view, ...this.held]) for (const [t, n] of needs) if (n > t.need) t.need = n;
  }

  /** Starts the loads and gives up the textures the view asks for now (planTextures). */
  update(now: number, hurry = false) {
    if (this.disposed || this.gl.isContextLost() || (!this.stale && !hurry && now < this.retryDue)) return;
    this.stale = false;
    // Needed up to now, however long ago the last plan was.
    for (const t of this.textures) if (t.need > 0) t.usedAt = now;
    this.setNeeds();
    const free = LOADS - this.jobs.size, limit = this.held.size ? Infinity : this.limitBytes;
    const plan = planTextures(this.textures, limit, this.lowered, free, now, hurry);
    this.lowered = plan.lowered;
    for (const t of plan.drop) this.drop(t);
    if (plan.drop.length) this.changed();
    for (const { texture, level } of plan.load) this.load(texture, level, now);
    // What waits for its retry is asked again when that is due; what waits for room (KEEP_MS), at the next update.
    this.retryDue = Infinity;
    for (const t of this.textures) {
      if (!t.width || t.loading !== null) continue;
      const want = wantedLevel(t, this.lowered);
      if (now < t.retryAt) { if (want !== t.level) this.retryDue = Math.min(this.retryDue, t.retryAt); }
      else if (want < t.level && !plan.load.length) this.stale = true;
    }
  }

  private load(t: StreamedTexture, level: number, now: number) {
    if (!t.read) { t.retryAt = Infinity; return; }
    t.loading = level;
    // The side of the level wanted: the same level comes of it (levelForNeed).
    const job = t.read(Math.sqrt(t.width * t.height) / 2 ** level).then((image) => {
      this.counts.loads++;
      if (this.place(t, image)) this.changed();
    }).catch(() => {
      // As sharp as it was. (A file that is gone or broken now was read once; the next try is a while off.)
      this.counts.failed++;
      t.retryAt = now + RETRY_MS;
    }).finally(() => {
      t.loading = null;
      this.jobs.delete(job);
      this.stale = true;
    });
    this.jobs.add(job);
  }

  /** Until what is in view (and held) is as sharp as it is needed, as far as the limit and the files allow. */
  async sharp(clock: () => number = () => performance.now()): Promise<void> {
    for (;;) {
      this.update(clock(), true);
      if (!this.jobs.size || this.disposed) return;
      await Promise.race(this.jobs);
    }
  }

  /** sharp() for a picture that shows `needs`, whatever the limit. Until the function it gives back is called, what the
   *  picture shows stays. */
  hold(needs: ReadonlyMap<StreamedTexture, number>): () => void {
    this.held.add(needs);
    this.stale = true;
    return () => { this.held.delete(needs); this.stale = true; };
  }

  /** The view is closed, or its context lost: nothing is loaded or uploaded any more (the textures go with the context). */
  dispose() {
    this.disposed = true;
    this.view = new Map();
    this.held.clear();
  }
  get ended() { return this.disposed; }
}
