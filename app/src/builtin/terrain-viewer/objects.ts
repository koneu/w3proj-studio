// Turns placed doodads/destructables/units/items into model batches for the
// terrain renderer: model paths and replaceable textures come from the game's
// skin tables, models and textures are loaded once and shared.

import { decodeImageAsync, imageLane, modelLane, parseModelAsync } from "../../lib/work/decodepool";
import { readModel } from "../../lib/model/mdl";
import { type PopcornEmitter } from "../../lib/model/mdx";
import { drawable, effectTextures, parseEffect, type PopcornEffect } from "../../lib/model/popcorn/effect";
import { effectFile, guideAllows } from "../../lib/model/popcorn/instance";
import { neverStoredLast, textureCandidates } from "../../lib/model/texpath";
import { createTexture, drawnTextures } from "../../lib/model/gltexture";
import { StreamedTexture } from "../../lib/model/texturestream";
import { placeholderImage, placeholderModel } from "../../lib/model/placeholder";
import { worldSphere } from "../../lib/model/frustum";
import { skinTextures } from "../../lib/model/replaceable";
import { bounds, hdSlots, mat4, ModelGpu, poseNodes, standChoice, standClock, type Mat4 } from "../../lib/model/renderer";
import { drawnTeam, plainModelPath, typeModelPaths, placement, scaleRange, modelPath, reforgedModelPath, paintOf, questionPaint, QUESTION_LIFT, RANDOM_KINDS, CLICK_HELPER, drawsParticles, unitsEntryKind, reforgedRequest, type ModelRequest, type PlacedTextures, type Stray, type Placed, type Skin } from "./objectskins";
export * from "./objectskins";
import { instancePhase, modelSlot } from "./animvariety";
import type { EffectSource, ObjectBatch, ObjectInstance } from "./renderer";
import { ViewTextures } from "./viewtextures";

/** A read that failed because the file isn't there (the game's words, see workbench/game.ts): for good. Any other
 *  failure (the storage busy, a file of the map that couldn't be read just now) may pass. */
const isMissing = (e: unknown) => /^not found: /.test(typeof e === "string" ? e : String((e as Error)?.message ?? e));

/** The centre and radius of a model-space box: the sphere an instance is picked and culled by. */
export function boxSphere(box: { min: readonly number[]; max: readonly number[] }): [number, number, number, number] {
  return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2,
    Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2];
}


/** `ObjectLoader.load`'s optional parts; each is described at `load`. */
export interface LoadOptions {
  baseOf?: (id: string) => string | undefined;
  heightOf?: (p: Placed, skin: Skin) => number;
  placeholders?: boolean;
  shownAs?: (p: Placed) => string | undefined;
  /** For an object `shownAs` draws as another: whether the random object's question mark also stands above it (Cycle Random Groups). */
  questionAbove?: (p: Placed) => boolean;
  looksOf?: (p: Placed, skin: Skin) => readonly string[];
  texturesOf?: (p: Placed, skin: Skin) => PlacedTextures | undefined;
}

export interface LoadResult {
  batches: ObjectBatch[];
  /** Objects without a drawable model (start locations, unknown ids, load errors). */
  unresolved: Placed[];
  /** Selection stand-ins for the unresolved objects (not start locations). */
  strays: Stray[];
  /** Models that didn't load and ids without a model, with the placements concerned. */
  problems: LoadProblem[];
}

export interface LoadProblem { message: string; items: Placed[] }

/** Loads models for the terrain view. `readFile` reads map-imported files
 *  first; textures are shared between models. */
/** What the view says about a model that didn't load: its path and why, the path once (the storage's "not found: X"
 *  names it already). */
export function modelFailure(path: string, why: unknown): string {
  const text = String(why);
  return text.toLowerCase().includes(path.toLowerCase()) ? text : `${path}: ${text}`;
}

export class ObjectLoader {
  private textures = new Map<string, StreamedTexture>();
  /** Keeps the textures at the size the view shows them (viewtextures.ts). */
  readonly view: ViewTextures;
  /** Textures that couldn't be read or decoded, with the reason. */
  readonly missing = new Map<string, string>();
  /** Counts the changes of `missing`: a list made from it is made again only when this moved on. */
  missingVersion = 0;
  /** Texture path (lower case) → model paths (lower case) that use it. */
  private textureUsers = new Map<string, Set<string>>();
  /** Models, textures and effects still loading. */
  private running = 0;

  /** Whether anything asked for is still loading: the view then draws less often (see the terrain viewer's tick). */
  get busy(): boolean { return this.running > 0; }

  private track<T>(load: Promise<T>): Promise<T> {
    this.running++;
    const done = () => { this.running--; };
    load.then(done, done);
    return load;
  }

  /** Forgets every loaded model and texture (and what was missing): files the map imports
   *  changed, so they're read again on the next load. */
  reset() {
    // What was loaded is no longer found by the loader, but groups drawn now (cliffs, shoreline, sky, the objects until
    // they are rebuilt) still use it: it is deleted by release() once nothing draws it.
    this.retired.textures.push(...this.textures.values());
    this.retired.models.push(...this.models.values());
    this.retired.effects.push(...this.effectSources.values());
    this.textures.clear();
    if (this.missing.size) this.missingVersion++;
    this.missing.clear();
    this.textureUsers.clear();
    this.models.clear();
    this.effectSources.clear();
    this.popcornEffects.clear();
    this.releaseSoon();
  }

  /** Models, textures and effects that reset() forgot and whose GL objects aren't deleted yet. */
  private retired = { models: [] as Promise<ModelGpu>[], textures: [] as StreamedTexture[], effects: [] as Promise<EffectSource | null>[] };
  /** What is drawn or held outside the loader now (set by the view): release() deletes a retired model only if it isn't
   *  among `gpus`, and a retired texture only if no model of `gpus` and none of `effects` has it. Without it nothing
   *  is ever deleted. */
  live: (() => { gpus: Iterable<ModelGpu>; effects: Iterable<EffectSource | undefined> }) | null = null;
  /** Calls of load, loadModels and modelFor that haven't returned: what they hand back isn't drawn yet. */
  private leases = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private releasing: Promise<void> | null = null;

  private lease<T>(call: Promise<T>): Promise<T> {
    this.leases++;
    const done = () => { if (--this.leases === 0) this.releaseSoon(); };
    call.then(done, done);
    return call;
  }

  /** release() after what the callers got back has been put in place (a later turn of the event loop). */
  private releaseSoon() {
    if (this.releaseTimer !== undefined || !this.live || !this.hasRetired()) return;
    this.releaseTimer = setTimeout(() => { this.releaseTimer = undefined; void this.release().catch(() => {}); });
  }
  private hasRetired() { return this.retired.models.length + this.retired.textures.length + this.retired.effects.length > 0; }

  /** Deletes the GL objects of what reset() forgot, as far as nothing draws it any more (`live`): models' buffers and
   *  arrays, and their textures. What is still drawn stays retired, for the next call (the view calls it after it puts
   *  a group in place). Waits for loads that reset() cut off; skipped while a load's result isn't placed yet. */
  release(): Promise<void> {
    // One at a time: a call made meanwhile finds its work done or comes after.
    return this.releasing ??= this.releaseNow().finally(() => { this.releasing = null; this.releaseSoon(); });
  }

  private async releaseNow() {
    const live = this.live;
    if (!live || !this.hasRetired()) return;
    const textures = [...this.retired.textures];
    const [models, effects] = await Promise.all([
      Promise.allSettled(this.retired.models), Promise.allSettled(this.retired.effects), Promise.allSettled(textures.map((t) => t.loaded))]);
    // A load that ended this turn: its caller places it first.
    await new Promise((done) => setTimeout(done));
    if (this.leases > 0) return;
    const { gpus, effects: shownEffects } = live();
    const shown = new Set(gpus), used = new Set<WebGLTexture>();
    for (const g of shown) for (const t of g.textures) if (t) used.add(t);
    for (const e of shownEffects) {
      if (!e) continue;
      for (const t of e.textures) if (t) used.add(t);
      if (e.popcorn) for (const t of e.popcorn.textures.values()) if (t) used.add(t);
    }
    const keep = { models: [] as Promise<ModelGpu>[], textures: [] as StreamedTexture[] };
    models.forEach((r, i) => {
      if (r.status !== "fulfilled") return;
      if (shown.has(r.value)) keep.models.push(this.retired.models[i]); else r.value.dispose();
    });
    // (The handle of now: every model that has the texture got it when it last changed size.) One still drawn goes on
    // following the view's size; one of which another size is being loaded ends that without an upload.
    for (const t of textures) if (t.handle && used.has(t.handle)) keep.textures.push(t); else this.view.stream.free(t);
    // An effect's textures are loader textures too: they go with the texture list, kept while a shown effect has them.
    // Whatever came in during the wait stays for the next round.
    const now = this.retired;
    this.retired = {
      models: [...keep.models, ...now.models.slice(models.length)],
      textures: [...keep.textures, ...now.textures.slice(textures.length)],
      effects: now.effects.slice(effects.length),
    };
  }

  /** Resolves when everything asked for so far has loaded. Models draw before their textures
   *  are there (white), and a model can ask for more while loading. The textures are then as sharp as the last frames
   *  needed them: whoever shows something else asks `view` for that (sharp, holdFor). */
  async settled() {
    let seen = -1;
    while (seen !== this.textures.size + this.models.size) {
      seen = this.textures.size + this.models.size;
      await Promise.allSettled([...[...this.textures.values()].map((t) => t.loaded), ...this.models.values()]);
    }
    // Whoever waits for a texture takes it in a callback of its own.
    await new Promise((done) => setTimeout(done));
  }

  /** Model paths (lower case) that use a texture (as listed in `missing`). */
  modelsUsing(texture: string): Set<string> {
    return this.textureUsers.get(texture.toLowerCase()) ?? new Set();
  }

  constructor(private gl: WebGL2RenderingContext,
    private readFile: (path: string) => Promise<Uint8Array>, private onTexture: () => void) {
    this.view = new ViewTextures(gl, onTexture);
  }

  /** The view is closed (or its context gone): textures not read yet aren't, and nothing is uploaded any more. */
  dispose() {
    this.view.dispose();
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.live = null;
  }

  /** Reads a texture's file (`bytes`, else again) at the size the view needs now, or `need`. */
  private async readTexture(path: string, need: number, bytes?: Uint8Array) {
    return decodeImageAsync(bytes ?? await this.readFile(path), path, undefined, need);
  }

  private texture(path: string, flags: number): StreamedTexture {
    const key = `${path.toLowerCase()}|${flags}`;
    let t = this.textures.get(key);
    if (!t) {
      // Reforged models name .tif/.blp sources the game ships as .dds, and some (even the game's own DE
      // Goldmine) name an absolute path on the artist's machine: one rule for all views (texpath.ts).
      const variants = neverStoredLast(textureCandidates(path));
      const own = t = this.view.stream.add(new StreamedTexture([(flags & 1) !== 0, (flags & 2) !== 0]));
      // Few at a time, from the read to the upload: all at once, every file waited in memory for its turn.
      own.loaded = this.track(imageLane.run(async () => {
        if (this.view.stream.ended) return null;
        let error = "", again = false;
        for (const v of variants) {
          try {
            const bytes = await this.readFile(v).catch((e: unknown) => { again ||= !isMissing(e); throw e; });
            const tex = this.view.stream.place(own, await this.readTexture(v, own.need, bytes));
            own.read = (need) => this.readTexture(v, need);
            if (this.missing.delete(path)) this.missingVersion++;
            this.onTexture();
            return tex;
          } catch (e) { error += `${error ? " | " : ""}${v}: ${(e as Error).message ?? e}`; }
        }
        this.missing.set(path, error);
        this.missingVersion++;
        // A read that failed for another reason than the file not being there is tried again by the next load.
        if (again && this.textures.get(key) === own) { this.textures.delete(key); this.view.stream.free(own); }
        this.onTexture();
        return null;
      }));
      this.textures.set(key, t);
    }
    return t;
  }

  /** GPU models by path + replaceable textures, so re-planning (e.g. cliffs
   *  after an edit) doesn't load them again. */
  private models = new Map<string, Promise<ModelGpu>>();

  private effectSources = new Map<string, Promise<EffectSource | null>>();

  /** Baked PopcornFX effects by file (null: not stored or not readable), read once however many models name them. */
  private popcornEffects = new Map<string, Promise<PopcornEffect | null>>();

  private popcornEffect(file: string): Promise<PopcornEffect | null> {
    const key = file.toLowerCase();
    let e = this.popcornEffects.get(key);
    if (!e) {
      const load: Promise<PopcornEffect | null> = e = this.readFile(file).then((bytes) => { try { return parseEffect(bytes); } catch { return null; } }, (err: unknown) => {
        // A read that failed for another reason than the file not being there is tried again by the next load.
        if (!isMissing(err) && this.popcornEffects.get(key) === load) this.popcornEffects.delete(key);
        return null;
      });
      this.popcornEffects.set(key, e);
    }
    return e;
  }

  /** A picture of a PopcornFX effect by its full game path (null: not there). One of the loader's textures: it goes
   *  with them on reset(). It never counts as a missing texture of the map. */
  private popcornTexture(path: string): StreamedTexture {
    const key = `popcorn|${path.toLowerCase()}`;
    let t = this.textures.get(key);
    if (!t) {
      const own = t = this.view.stream.add(new StreamedTexture([false, false]));
      own.loaded = this.track(imageLane.run(async () => {
        if (this.view.stream.ended) return null;
        const tex = this.view.stream.place(own, await this.readTexture(path, own.need));
        own.read = (need) => this.readTexture(path, need);
        this.onTexture();
        return tex;
      }).catch(() => null));
      this.textures.set(key, t);
    }
    return t;
  }

  /** The textures of an effect that aren't its model's own: they are needed as large as the models running it are seen. */
  private effectTextures = new WeakMap<EffectSource, StreamedTexture[]>();

  /** Particle effects of a model: its own emitters (PRE2), or for a Reforged model whose effects
   *  are PopcornFX (CORN, not drawn here) the emitters of the game's classic model of the same
   *  path, which keeps the classic models' scale and layout. */
  private effects(req: ModelRequest, gpu: ModelGpu): Promise<EffectSource | null> {
    const m = gpu.model;
    const own = (): EffectSource => ({ model: m, textures: gpu.textures, nodeWorld: gpu.nodeWorld, clock: gpu.poseClock, classic: false });
    if (!m.popcorn?.length) {
      if (drawsParticles(m)) return Promise.resolve(own());
      if (!m.skipped.includes("CORN")) return Promise.resolve(null);
    }
    const key = `${req.path.toLowerCase()}|${req.props ?? ""}`;
    let e = this.effectSources.get(key);
    if (!e) {
      e = this.track((async () => {
        // The model's PopcornFX effects (baked .pkb files at the emitters' paths, in the art set's layers), with its
        // own emitters if it has some too.
        if (m.popcorn?.length) {
          // Only those the animations placed objects stand in allow (an emitter's guide): a gold mine's are for its
          // birth, its death and its work, and aren't read for a mine that stands.
          const stands = standChoice(m, gpu.props).map((q) => q.name);
          const runs = (p: PopcornEmitter) => (stands.length ? stands.some((name) => guideAllows(p.guide, name)) : guideAllows(p.guide, ""));
          const effects = await Promise.all(m.popcorn.map((p) => { const file = runs(p) ? effectFile(p.path) : ""; return file ? this.popcornEffect(file) : null; }));
          if (effects.some((x) => x && drawable(x))) {
            // The emitters of its own read the model's texture list itself: its textures may still be loading.
            const pictures = new Map<string, WebGLTexture | null>();
            const streamed = [...new Set(effects.flatMap((x) => (x ? effectTextures(x) : [])))].map((name) => {
              const t = this.popcornTexture(name);
              t.hold((tex) => { pictures.set(name, tex); });
              void t.loaded.then((tex) => { if (!tex) pictures.set(name, null); });
              return t;
            });
            const source: EffectSource = { ...own(), popcorn: { effects, textures: pictures } };
            this.effectTextures.set(source, streamed);
            return source;
          }
          if (drawsParticles(m)) return own();
        }
        let sd;
        try { sd = await modelLane.run(async () => parseModelAsync(await this.readFile(`War3.w3mod:${req.path.replace(/\\/g, "/")}`), undefined, "mdx")); } catch { return null; }
        if (!sd.particleEmitters2.length && !sd.ribbons.length) return null;
        const clock = standClock(sd, req.props);
        const textures: (WebGLTexture | null)[] = sd.textures.map(() => null);
        const streamed = sd.textures.flatMap((t, i) => {
          if (t.replaceableId !== 0 || !t.path) return [];
          const own = this.texture(t.path, t.flags);
          own.hold((tex) => { textures[i] = tex; });
          return [own];
        });
        const source: EffectSource = { model: sd, textures, nodeWorld: poseNodes(sd, clock), clock, classic: true };
        this.effectTextures.set(source, streamed);
        return source;
      })());
      this.effectSources.set(key, e);
    }
    return e;
  }

  private model(req: ModelRequest): Promise<ModelGpu> {
    // The 3.0 art's stand-in (`reforged`) counts: EW00 and ET00 name one plain file and have different HD models.
    const key = `${req.path.toLowerCase()}|${req.reforged?.toLowerCase() ?? ""}|${JSON.stringify(req.replaceable)}|${req.props ?? ""}|${req.retextureKey ?? ""}`;
    let m = this.models.get(key);
    if (!m) {
      // A model that can't be read or parsed stays so (asked for again, it fails at once), except when a read failed
      // for another reason than the file not being there: that one is read again by the next load.
      let again = false;
      const read = (p: string) => this.readFile(p).catch((e: unknown) => { again ||= !isMissing(e); throw e; });
      // Few at a time, as the textures are, in a lane of their own: the objects are drawn once their models are there.
      const load = m = this.track(modelLane.run(async () => {
        // The .mdx names first, then a model the map only has as MDL text (imported next to its object data).
        // Only the full detail is ever drawn here: the lower levels' meshes aren't kept.
        const model = await readModel([req.path, req.plain, req.reforged], read, (b) => parseModelAsync(b, undefined, undefined, true));
        const gpu = new ModelGpu(this.gl, model);
        gpu.releaseUploaded();
        // Stand still at the start of its "Stand" animation.
        gpu.props = req.props ?? [];
        // Where the model starts in its Stand, and which Stand: its own, so models of one scene aren't in step (animvariety).
        const slot = modelSlot(model, req.path, gpu.props);
        gpu.variant = slot.variant;
        gpu.phase = slot.phase;
        gpu.pose(standClock(model, gpu.props, gpu.variant));
        const drawn = drawnTextures(model);
        const slots = req.retexture ? hdSlots(model) : undefined;
        gpu.texturePaths(req.replaceable).forEach((p, i) => {
          if (!p || !drawn.has(i)) return;
          const tex = req.retexture?.(p, slots?.get(i)) ?? p;
          let users = this.textureUsers.get(tex.toLowerCase());
          if (!users) this.textureUsers.set(tex.toLowerCase(), (users = new Set()));
          users.add(req.path.toLowerCase());
          const own = this.texture(tex, model.textures[i].flags);
          own.hold((t) => { gpu.textures[i] = t; });
          void own.loaded.then((t) => { if (!t) gpu.unavailable.add(i); });
          this.view.link(gpu, i, own);
        });
        return gpu;
      }));
      this.models.set(key, m);
      load.catch(() => { if (again && this.models.get(key) === load) this.models.delete(key); });
    }
    return m;
  }

  /** The GPU model for a placed type (shared with the batches; for previews). */
  modelFor(skin: Skin, variation: number): Promise<ModelGpu> {
    const replaceable = skinTextures(skin);
    return this.lease(this.model({ ...typeModelPaths(skin, variation), replaceable, props: skin.animProps, instances: [] }));
  }

  /** Loads each requested model; failed ones are reported by index. The batches keep the order of
   *  the requests, whichever model loads first: see-through layers blend in drawing order. */
  loadModels(group: string, requests: ModelRequest[]): Promise<{ batches: ObjectBatch[]; failed: { index: number; error: string }[] }> {
    return this.lease(this.loadModelsNow(group, requests));
  }

  private async loadModelsNow(group: string, requests: ModelRequest[]): Promise<{ batches: ObjectBatch[]; failed: { index: number; error: string }[] }> {
    const loaded: ObjectBatch[][] = [], failed: { index: number; error: string }[] = [];
    await Promise.all(requests.map(async (req, index) => {
      try {
        const gpu = await this.model(req);
        const model = gpu.model;
        // Bounding sphere per instance, for picking and culling; the model's own is kept for when the object turns.
        const local = boxSphere(bounds(model));
        for (const inst of req.instances) {
          inst.bounds = local;
          inst.sphere = worldSphere(inst.world, local);
        }
        const effects = await this.effects(req, gpu) ?? undefined, pictures = effects && this.effectTextures.get(effects);
        if (pictures) this.view.linkEffects(gpu, pictures);
        loaded[index] = [{ group, gpu, instances: req.instances, effects, ...(req.paint ? { paint: req.paint } : {}) }];
      } catch (e) {
        failed.push({ index, error: modelFailure(req.path, (e as Error).message ?? e) });
      }
    }));
    failed.sort((a, b) => a.index - b.index);
    return { batches: loaded.flat(), failed };
  }

  private placeholderGpu: ModelGpu | null = null;

  /** The World Editor's checkered cube (placeholder.ts), made once. */
  private placeholder(): ModelGpu {
    if (!this.placeholderGpu) {
      // Kept only once whole: a context lost on the way throws, and the next load tries again.
      const gpu = new ModelGpu(this.gl, placeholderModel());
      gpu.pose(standClock(gpu.model));
      gpu.textures[0] = createTexture(this.gl, placeholderImage(), { repeat: [false, false] });
      this.placeholderGpu = gpu;
    }
    return this.placeholderGpu;
  }

  /** Placed doodads/units: models from the skin tables. Custom object ids
   *  use their base object's model (`baseOf`, from the map's object data). An object whose model doesn't load
   *  (or whose id is unknown) is drawn as the World Editor's checkered cube, a batch of its own in the group, and
   *  selected like any other; without `placeholders` (the start buildings' previews) it's only a stray.
   *  `looksOf`: looks a placed object stands in besides its type's Animprops (a swimming unit's "swim").
   *  `texturesOf`: textures a placed object takes instead of its type's (a special doodad's cliff texture). */
  load(group: string, placed: Placed[], skins: Map<string, Skin>, teamOf: (p: Placed) => number, options: LoadOptions = {}): Promise<LoadResult> {
    return this.lease(this.loadNow(group, placed, skins, teamOf, options));
  }

  private async loadNow(group: string, placed: Placed[], skins: Map<string, Skin>, teamOf: (p: Placed) => number,
    { baseOf = () => undefined, heightOf, placeholders = true, shownAs, questionAbove, looksOf, texturesOf }: LoadOptions = {}): Promise<LoadResult> {
    const byModel = new Map<string, { req: ModelRequest; items: Placed[] }>();
    const unresolved: Placed[] = [];
    // Ids without a model (start locations have none on purpose).
    const unknown = new Map<string, Placed[]>();
    // `shownAs`: drawn as another type (Cycle Random Groups shows a group's unit), its own when that has no model.
    const skinFor = (id: string) => skins.get(id) ?? skins.get(baseOf(id) ?? "");
    for (const [index, p] of placed.entries()) {
      const other = shownAs?.(p);
      const skin = (other !== undefined ? skinFor(other) : undefined) ?? skinFor(p.id);
      if (!skin) {
        unresolved.push(p);
        if (p.id !== "sloc") { const same = unknown.get(p.id); if (same) same.push(p); else unknown.set(p.id, [p]); }
        continue;
      }
      const path = modelPath(skin, p.variation);
      const more = looksOf?.(p, skin).filter((l) => !skin.animProps?.includes(l)) ?? [];
      const props = more.length ? [...(skin.animProps ?? []), ...more] : skin.animProps;
      const own = texturesOf?.(p, skin);
      // A random object's own model is its question mark: in its owner's colour (questionPaint).
      const paint = paintOf(skin, p.variation) ?? (other === undefined && RANDOM_KINDS.some(([id]) => id === p.id) ? questionPaint(teamOf(p)) : undefined);
      const key = `${path}|${reforgedModelPath(skin, p.variation) ?? ""}|${own ? `=${own.key}` : skin.texFile}|${props ?? ""}|${paint ?? ""}`;
      let entry = byModel.get(key);
      if (!entry) {
        const replaceable = own?.replaceable ?? skinTextures(skin);
        entry = { req: { path, plain: plainModelPath(skin), ...reforgedRequest(skin, p.variation), replaceable, props, instances: [], ...(paint ? { paint } : {}), ...(own?.retexture ? { retexture: own.retexture, retextureKey: own.key } : {}) }, items: [] };
        byModel.set(key, entry);
      }
      entry.items.push(p);
      const range = scaleRange(skin);
      const z = heightOf?.(p, skin);
      entry.req.instances.push({
        world: placement(p, skin.modelScale, z, range), team: drawnTeam(skin, teamOf(p), (p as Placed & { color?: number }).color),
        phase: instancePhase(p.id, p.position[0], p.position[1]),
        pick: { kind: skin.kind, id: p.id, base: skins.has(p.id) ? undefined : baseOf(p.id), index, placed: p, model: path, extraScale: skin.modelScale, ...(range ? { scaleRange: range } : {}) },
      });
      // A random object drawn as a concrete one (Cycle Random Groups): the question mark stays above it, not picked.
      const mark = other !== undefined && questionAbove?.(p) ? skinFor(p.id) : undefined;
      if (mark) {
        const qPath = modelPath(mark, 0), qPaint = questionPaint(teamOf(p));
        const qKey = `${qPath}|${reforgedModelPath(mark, 0) ?? ""}|${mark.texFile}|${mark.animProps ?? ""}|${qPaint ?? ""}`;
        let q = byModel.get(qKey);
        if (!q) {
          q = { req: { path: qPath, plain: plainModelPath(mark), ...reforgedRequest(mark, 0), replaceable: skinTextures(mark), props: mark.animProps, instances: [], ...(qPaint ? { paint: qPaint } : {}) }, items: [] };
          byModel.set(qKey, q);
        }
        q.req.instances.push({ world: placement({ ...p, scale: [1, 1, 1], angle: 0 }, mark.modelScale, (z ?? p.position[2]) + QUESTION_LIFT[skin.kind === "w3t" ? "item" : "unit"]), team: teamOf(p) });
      }
    }
    const entries = [...byModel.values()];
    const { batches, failed } = await this.loadModels(group, entries.map((e) => e.req));
    for (const f of failed) unresolved.push(...entries[f.index].items);
    const problems: LoadProblem[] = [
      ...failed.map((f) => ({ message: f.error, items: entries[f.index].items })),
      ...[...unknown].map(([id, items]) => ({ message: `${id}: unknown object (no model; not in the game's or the map's object data)`, items })),
    ];
    const helpers = await this.clickHelpers(group, batches, (inst) => !!inst.pick && !!skinFor(inst.pick.id)?.clickHelper);
    if (helpers) batches.push(helpers);
    const strays = strayInstances(group, placed, unresolved, skins, teamOf, baseOf, heightOf);
    // A start location stays a marker and a stray (the game view leaves it out): no cube for it.
    const starts = strays.filter((s) => s.inst.pick?.id === "sloc"), cubed = strays.filter((s) => s.inst.pick?.id !== "sloc");
    if (!placeholders || !cubed.length) return { batches, unresolved, strays, problems };
    let gpu: ModelGpu;
    // A lost context can't compile the model shader: the objects stay markers (the view is reopened anyway).
    try { gpu = this.placeholder(); } catch { return { batches, unresolved, strays, problems }; }
    const instances = placeholderInstances(cubed, bounds(gpu.model));
    const cubes = new Set(instances.map((inst) => inst.pick?.placed));
    return { batches: [...batches, { group, gpu, instances }], unresolved: unresolved.filter((p) => !cubes.has(p)), strays: starts, problems };
  }

  /** The click helpers (CLICK_HELPER) of the batches' instances that `wanted` says have one: a batch of their own,
   *  see-through and only in the editor's view, each following its doodad. Null when there are none, or the cube's
   *  model doesn't load (then the doodads are drawn without; it isn't one of theirs that failed). */
  private async clickHelpers(group: string, batches: readonly ObjectBatch[], wanted: (inst: ObjectInstance) => boolean): Promise<ObjectBatch | null> {
    const owners = batches.flatMap((b) => b.instances.filter(wanted));
    if (!owners.length) return null;
    let gpu: ModelGpu;
    try { gpu = await this.model({ path: CLICK_HELPER.model, replaceable: {}, instances: [] }); } catch { return null; }
    const local = boxSphere(bounds(gpu.model));
    const instances = owners.map((owner): ObjectInstance => {
      const follows = { owner, local: clickHelperLocal(owner) };
      const world = mat4.mul(owner.world, follows.local);
      return { world, team: owner.team, bounds: local, sphere: worldSphere(world, local), follows };
    });
    return { group, gpu, instances, tint: [...CLICK_HELPER.tint], editorOnly: true };
  }
}

/** Where a doodad's click helper stands in the doodad's own space (its world matrix times this): CLICK_HELPER.scale. */
export function clickHelperLocal(_owner: ObjectInstance): Mat4 {
  const s = CLICK_HELPER.scale;
  return new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
}

/** The strays as instances of the placeholder cube: picked and culled by the cube's bounds (`box`, model space). */
export function placeholderInstances(strays: readonly Stray[], box: { min: readonly number[]; max: readonly number[] }): ObjectInstance[] {
  const local = boxSphere(box);
  return strays.map(({ inst }) => ({ ...inst, bounds: local, sphere: worldSphere(inst.world, local) }));
}


/** Stand-ins for the unresolved objects of one group, start locations too: a click, a box and Select All take them
 *  (the game view leaves them out, see shownInstances in index.ts). */

export function strayInstances(group: string, placed: readonly Placed[], unresolved: readonly Placed[], skins: Map<string, Skin>,
  teamOf: (p: Placed) => number, baseOf: (id: string) => string | undefined = () => undefined, heightOf?: (p: Placed, skin: Skin) => number): Stray[] {
  const index = new Map(placed.map((p, i) => [p, i]));
  return unresolved.map((p) => {
    const skin = skins.get(p.id) ?? skins.get(baseOf(p.id) ?? "");
    // A known type whose model didn't load stands where its model would (a ship on the water).
    const [x, y] = p.position, z = skin && heightOf ? heightOf(p, skin) : p.position[2];
    return {
      group,
      inst: {
        world: placement(p, 1, z), team: teamOf(p), sphere: [x, y, z, 32] as [number, number, number, number],
        pick: { kind: skin?.kind ?? (group === "doodads" ? "w3d" : unitsEntryKind(p)), id: p.id, base: skins.has(p.id) ? undefined : baseOf(p.id), index: index.get(p) ?? -1, placed: p, model: "", extraScale: 1 },
      },
    };
  });
}


/** The placed objects whose position projects into a rectangle of the canvas (CSS pixels), among
 *  the doodads and units not hidden, of the kinds wanted. */
export function objectsInRect(sources: Iterable<Stray>, project: (position: [number, number, number]) => [number, number] | null | undefined,
  hidden: ReadonlySet<string>, kinds: ReadonlySet<string>, x0: number, y0: number, x1: number, y1: number): Placed[] {
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)], [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  const out: Placed[] = [];
  for (const { group, inst } of sources) {
    if ((group !== "doodads" && group !== "units") || hidden.has(group)) continue;
    if (!inst.pick || !kinds.has(inst.pick.kind)) continue;
    // Where it's drawn: a ship sits on the water, above its stored height.
    const s = project([inst.world[12], inst.world[13], inst.world[14]]);
    if (s && s[0] >= ax && s[0] <= bx && s[1] >= ay && s[1] <= by) out.push(inst.pick.placed);
  }
  return out;
}
