// How large the terrain view needs the placed models' textures: from the sizes on screen the renderer notes while it
// gathers a frame (farview.ts ViewSizes) and how far each texture runs over its model (lib/model/textureuse.ts). The
// textures themselves are loaded and given up by lib/model/texturestream.ts.

import type { ModelGpu } from "../../lib/model/renderer";
import { StreamedTexture, TextureStream } from "../../lib/model/texturestream";
import { textureUses, type TextureUse } from "../../lib/model/textureuse";
import type { ViewSizes } from "./farview";

/** The setting with the memory the placed models' textures may take, in megabytes, and what it is when it isn't a number. */
export const TEXTURE_LIMIT_SETTING = "terrain.textureMegabytes";
export const TEXTURE_LIMIT_DEFAULT_MB = 1536;

export function textureLimit(setting: unknown): number {
  const mb = typeof setting === "number" && Number.isFinite(setting) ? Math.max(128, setting) : TEXTURE_LIMIT_DEFAULT_MB;
  return mb * 1024 * 1024;
}

/** A particle's picture is needed with this many texels per pixel of its object's bounding radius: a particle can be
 *  several times as large as the object, and shows one cell of a picture of many. From about 60 pixels on (a unit at the
 *  game's distance) that is the whole of a 2048 texels wide one. */
const PARTICLE_TEXELS = 32;

/** The texels along a side a use asks for, the model shown at `ppu` pixels per model unit and `px` pixels in radius. */
export function texelsFor(use: TextureUse, ppu: number, px: number): number {
  const surface = use.spread === Infinity ? 0 : ppu / use.spread;
  return Math.max(surface, use.particles ? px * PARTICLE_TEXELS : 0);
}

const LOOK_MS = 150;
const PARTICLES: TextureUse = { spread: Infinity, cut: false, particles: true };

/** The textures of one ObjectLoader's models, at the sizes the view shows them. */
export class ViewTextures {
  readonly stream: TextureStream;
  private readonly slots = new WeakMap<ModelGpu, Map<number, StreamedTexture>>();
  private readonly uses = new WeakMap<ModelGpu, [StreamedTexture, TextureUse][]>();
  /** The textures of the effects a model runs besides its own (a PopcornFX effect's pictures, its classic model's). */
  private readonly effects = new WeakMap<ModelGpu, readonly StreamedTexture[]>();
  private seen: ViewSizes | null = null;
  private lookedAt = -Infinity;

  constructor(gl: WebGL2RenderingContext, changed: () => void) { this.stream = new TextureStream(gl, changed); }

  /** A model's texture `index` is this one. */
  link(gpu: ModelGpu, index: number, texture: StreamedTexture) {
    let m = this.slots.get(gpu);
    if (!m) this.slots.set(gpu, (m = new Map()));
    m.set(index, texture);
    this.uses.delete(gpu);
  }

  linkEffects(gpu: ModelGpu, textures: readonly StreamedTexture[]) { this.effects.set(gpu, textures); }

  private usesOf(gpu: ModelGpu): [StreamedTexture, TextureUse][] {
    let list = this.uses.get(gpu);
    if (!list) {
      const slots = this.slots.get(gpu);
      // The sequence it stands in: a model keeps it for as long as it is loaded (one ModelGpu per look and variant).
      list = slots ? [...textureUses(gpu.model, gpu.poseClock, gpu.nodeWorld)].flatMap(([i, use]) => { const t = slots.get(i); return t ? [[t, use] as [StreamedTexture, TextureUse]] : []; }) : [];
      this.uses.set(gpu, list);
    }
    return list;
  }

  /** The texels along a side each texture is needed at for a frame with these sizes. */
  needs(sizes: ViewSizes): Map<StreamedTexture, number> {
    const out = new Map<StreamedTexture, number>();
    const note = (t: StreamedTexture, n: number) => { if (n > (out.get(t) ?? 0)) out.set(t, n); };
    for (const [gpu, ppu] of sizes.near) {
      const px = sizes.px.get(gpu) ?? ppu;
      for (const [t, use] of this.usesOf(gpu)) note(t, texelsFor(use, ppu, px));
      for (const t of this.effects.get(gpu) ?? []) note(t, texelsFor(PARTICLES, ppu, px));
    }
    // What only casts into the view is seen by its outline in the sun's shadow map.
    for (const [gpu, ppu] of sizes.cast) for (const [t, use] of this.usesOf(gpu)) if (use.cut) note(t, texelsFor({ ...use, particles: false }, ppu, 0));
    return out;
  }

  /** Follows the view: `sizes` of the last frame drawn (null: none yet). Cheap to call every frame. */
  look(sizes: ViewSizes | null, now: number) {
    if (now - this.lookedAt < LOOK_MS) return;
    this.lookedAt = now;
    this.take(sizes);
    this.stream.update(now);
  }

  private take(sizes: ViewSizes | null) {
    if (!sizes || sizes === this.seen) return;
    this.seen = sizes;
    this.stream.look(this.needs(sizes));
  }

  /** Until everything the last frame showed is as sharp as it can be. */
  async sharp(sizes: ViewSizes | null): Promise<void> {
    this.take(sizes);
    await this.stream.sharp();
  }

  /** Loads what a picture with these sizes shows, whatever the limit; it stays until the function given back is called. */
  holdFor(sizes: ViewSizes | null): { ready: Promise<void>; release: () => void } {
    const release = this.stream.hold(sizes ? this.needs(sizes) : new Map());
    return { ready: this.stream.sharp(), release };
  }

  dispose() {
    this.seen = null;
    this.stream.dispose();
  }
}
