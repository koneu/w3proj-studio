// For tests only: writes small made-up MDX models, chunk by chunk as parseMdx reads them (mdx.ts). Nothing here comes
// from a game file.

class Bytes {
  parts: number[] = [];
  u32(v: number) { this.parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); }
  f32(v: number) { this.parts.push(...new Uint8Array(new Float32Array([v]).buffer)); }
  u8(v: number) { this.parts.push(v & 255); }
  /** `s` in a field of `pad` bytes (zero filled). */
  str(s: string, pad = s.length) { this.parts.push(...[...s].map((c) => c.charCodeAt(0) & 255), ...new Array(Math.max(0, pad - s.length)).fill(0)); }
  /** A u32 placeholder at the end, filled by `close` with the bytes written after it (`inclusive`: itself counted). */
  open(): number { const at = this.parts.length; this.u32(0); return at; }
  close(at: number, inclusive: boolean) {
    const n = this.parts.length - at - (inclusive ? 0 : 4);
    this.parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  }
  chunk(tag: string, body: () => void) { this.str(tag); const at = this.open(); body(); this.close(at, false); }
  /** A node without tracks (96 bytes): name, id, no parent, `flags`. */
  node(name: string, id: number, flags = 0) { this.u32(96); this.str(name, 80); this.u32(id); this.u32(0xffffffff); this.u32(flags); }
}

export interface TestMdx {
  /** Texture paths (TEXS), none replaceable. */
  textures?: string[];
  /** Particle emitters (PRE2) by the texture each draws, seen (segment alpha 255) and emitting. */
  emitters?: number[];
  /** PopcornFX emitters (CORN) by the effect's path, running in every animation ("Always=on"). */
  popcorn?: string[];
}

/** A version 1000 model of a Stand animation (0 to 1000) with these textures and emitters, and no geosets. */
export function testMdx({ textures = [], emitters = [], popcorn = [] }: TestMdx = {}): Uint8Array {
  const b = new Bytes();
  let id = 0;
  b.str("MDLX");
  b.chunk("VERS", () => b.u32(1000));
  b.chunk("SEQS", () => {
    b.str("Stand", 80); b.u32(0); b.u32(1000); b.f32(0); b.u32(0); b.f32(0); b.u32(0);
    for (let i = 0; i < 7; i++) b.f32(0);
  });
  if (textures.length) b.chunk("TEXS", () => { for (const t of textures) { b.u32(0); b.str(t, 260); b.u32(0); } });
  if (emitters.length) b.chunk("PRE2", () => {
    for (const texture of emitters) {
      const at = b.open();
      b.node(`Emitter${id}`, id++, 0x1000);
      // speed, variation, latitude, gravity, lifespan, emission rate, width, length
      for (const v of [100, 0, 0, 0, 1, 10, 10, 10]) b.f32(v);
      b.u32(0); b.u32(1); b.u32(1); b.u32(0); // filter mode, rows, columns, head
      b.f32(1); b.f32(0.5); // tail length, time
      for (let i = 0; i < 9; i++) b.f32(1); // segment colours
      b.u8(255); b.u8(255); b.u8(255); // segment alphas
      for (let i = 0; i < 3; i++) b.f32(1); // segment scaling
      for (let i = 0; i < 12; i++) b.u32(0); // head, head decay, tail, tail decay intervals
      b.u32(texture); b.u32(0); b.u32(0); b.u32(0); // texture, squirt, priority plane, replaceable id
      b.close(at, true);
    }
  });
  if (popcorn.length) b.chunk("CORN", () => {
    for (const path of popcorn) {
      const at = b.open();
      b.node(`Popcorn${id}`, id++, 0x1000);
      b.f32(1); b.f32(1); b.f32(1); // life span, emission rate, speed
      b.f32(1); b.f32(1); b.f32(1); b.f32(1); b.u32(0); // colour, alpha, replaceable id
      b.str(path, 260); b.str("Always=on", 260);
      b.close(at, true);
    }
  });
  return new Uint8Array(b.parts);
}
