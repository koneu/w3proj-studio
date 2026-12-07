// A count of what a view has allocated on its own WebGL context: textures (every level), vertex/index/uniform buffers
// and render buffers, added up from the calls that make and free them. WebGL can't ask the driver how much video memory
// is used, so this is the view's own share, from the sizes it asked for (a driver may pad or compress more).
//
// One place counts it all: the context's allocation methods are wrapped on the context object itself (the prototype is
// left alone), so no caller keeps books. Drawing and bind calls aren't wrapped. Every record is held by a WeakMap keyed
// on the GL object, so a texture nobody frees doesn't stay in memory here, and a FinalizationRegistry takes its bytes
// off once it is collected.
// A lost context frees everything on the GPU: the count goes to zero and starts again after the restore.

const TEXTURE_3D = 0x806F, TEXTURE_CUBE_MAP = 0x8513;
/** Texture target -> the getParameter name of its binding. */
const TEXTURE_BINDING = new Map([[0x0DE1, 0x8069], [TEXTURE_3D, 0x806A], [0x8C1A, 0x8C1D], [TEXTURE_CUBE_MAP, 0x8514]]);
/** Buffer target -> the getParameter name of its binding. */
const BUFFER_BINDING = new Map([[0x8892, 0x8894], [0x8893, 0x8895], [0x8A11, 0x8A28], [0x8F36, 0x8F36], [0x8F37, 0x8F37], [0x88EB, 0x88ED], [0x88EC, 0x88EF], [0x8C8E, 0x8C8F]]);
const RENDERBUFFER_BINDING = 0x8CA7;

type Entry = { w: number; h: number; d: number; bpp: number; bytes: number };
/** What is known about one GL object: its bytes now and the generation of the context it was made in. */
interface Record { bytes: number; gen: number; dead: boolean; levels?: Map<number, Entry>; target?: number }

const BPP = new Map<number, number>();
for (const [bytes, formats] of [
  [1, [0x8229, 0x8231, 0x8232, 0x8D48]], // R8, R8I, R8UI, STENCIL_INDEX8
  [2, [0x822B, 0x8237, 0x8238, 0x8D62, 0x8056, 0x8057, 0x822D, 0x81A5, 0x8233, 0x8234]], // RG8(I/UI), RGB565, RGBA4, RGB5_A1, R16F, DEPTH16, R16I/UI
  [3, [0x8051, 0x8C41, 0x8D7D, 0x8D8F]], // RGB8, SRGB8, RGB8UI, RGB8I
  [4, [0x8058, 0x8C43, 0x8059, 0x8D7C, 0x8D8E, 0x906F, 0x822F, 0x8239, 0x823A, 0x822E, 0x8235, 0x8236, 0x8CAC, 0x81A6, 0x81A7, 0x88F0, 0x8C3A, 0x8C3D]], // RGBA8, SRGB8_A8, RGB10_A2, RG16, R32, DEPTH24/32F, DEPTH24_STENCIL8, R11F_G11F_B10F, RGB9_E5
  [6, [0x881B]], [8, [0x881A, 0x8230, 0x8CAD]], [12, [0x8815]], [16, [0x8814, 0x8D70, 0x8D82]],
] as [number, number[]][]) for (const f of formats) BPP.set(f, bytes);

/** Bytes per pixel of an internal format (sized), or of a format and type (unsized); 4 when unknown. */
export function pixelBytes(internal: number, format?: number, type?: number): number {
  const known = BPP.get(internal);
  if (known) return known;
  if (internal >= 0x1906 && internal <= 0x190A) { // unsized ALPHA, RGB, RGBA, LUMINANCE, LUMINANCE_ALPHA
    if (type === 0x8363 || type === 0x8033 || type === 0x8034) return 2; // packed 16-bit types
    const channels = internal === 0x1908 ? 4 : internal === 0x1907 ? 3 : internal === 0x190A ? 2 : 1;
    return channels * (type === 0x1406 ? 4 : type === 0x140B || type === 0x8D61 ? 2 : 1); // FLOAT, HALF_FLOAT(_OES)
  }
  void format;
  return 4;
}

/** Bytes of one block and its pixel size, for a compressed internal format (S3TC, RGTC, BPTC, ETC2, ASTC 4x4). */
function blockOf(internal: number): { bytes: number; w: number; h: number } {
  // DXT1 (RGB, RGBA), RGTC1, ETC2 RGB/R11 take 8 bytes per 4x4; the rest 16.
  if (internal === 0x83F0 || internal === 0x83F1 || internal === 0x8DBB || internal === 0x8DBC || internal === 0x9274 || internal === 0x9275 || internal === 0x9270 || internal === 0x9271) return { bytes: 8, w: 4, h: 4 };
  return { bytes: 16, w: 4, h: 4 };
}

const isCompressed = (internal: number): boolean =>
  (internal >= 0x83F0 && internal <= 0x83F3) || (internal >= 0x8C4C && internal <= 0x8C4F) || (internal >= 0x8DBB && internal <= 0x8DBE) ||
  (internal >= 0x8E8C && internal <= 0x8E8F) || (internal >= 0x9270 && internal <= 0x9279) || (internal >= 0x93B0 && internal <= 0x93DD);

const levelBytes = (internal: number, w: number, h: number, d: number): number => {
  if (isCompressed(internal)) {
    const b = blockOf(internal);
    return Math.ceil(w / b.w) * Math.ceil(h / b.h) * d * b.bytes;
  }
  return w * h * d * pixelBytes(internal);
};

/** Levels in a full chain for a base size. */
const chainLength = (w: number, h: number, d = 1): number => Math.floor(Math.log2(Math.max(w, h, d, 1))) + 1;

const byteSize = (src: unknown, offset = 0, length = 0): number => {
  if (typeof src === "number") return src;
  if (src && typeof src === "object") {
    const v = src as { byteLength?: number; BYTES_PER_ELEMENT?: number };
    if (typeof v.byteLength === "number") {
      const bpe = v.BYTES_PER_ELEMENT ?? 1;
      if (offset || length) return (length || v.byteLength / bpe - offset) * bpe;
      return v.byteLength;
    }
  }
  return 0;
};

/** Counts the allocations of one WebGL2 context. `gl` is any object with the context's methods (the tests pass a fake). */
export class GpuMemory {
  private gen = 0;
  private sum = 0;
  private records = new WeakMap<object, Record>();
  private registry = new FinalizationRegistry<Record>((r) => this.collected(r));
  /** Bytes of the context's own back buffer, estimated on request. */
  backBuffer = (): number => 0;

  constructor(private readonly gl: any) { this.wrap(); }

  /** Bytes the context's objects take, by the sizes asked for, plus the back buffer. */
  get bytes(): number { return this.sum + this.backBuffer(); }
  /** Only what the calls allocated (textures, buffers, render buffers). */
  get allocated(): number { return this.sum; }

  /** The context was lost: everything on it is gone. A new generation ignores what the old objects say. */
  lost(): void {
    this.gen++;
    this.sum = 0;
    this.records = new WeakMap();
  }

  private collected(r: Record): void {
    if (!r.dead && r.gen === this.gen) { r.dead = true; this.sum -= r.bytes; }
  }

  private record(obj: object): Record {
    let r = this.records.get(obj);
    if (!r) {
      r = { bytes: 0, gen: this.gen, dead: false };
      this.records.set(obj, r);
      this.registry.register(obj, r, r);
    }
    return r;
  }

  private set(obj: object | null | undefined, bytes: number): void {
    if (!obj || !(bytes >= 0)) return;
    const r = this.record(obj);
    this.sum += bytes - r.bytes;
    r.bytes = bytes;
  }

  private free(obj: object | null | undefined): void {
    const r = obj && this.records.get(obj);
    if (!r || r.dead) return;
    r.dead = true;
    this.sum -= r.bytes;
    r.bytes = 0;
    this.records.delete(obj as object);
    this.registry.unregister(r);
  }

  /** The object bound to `binding` (a getParameter name) now. The context answers from its own state, so no bind call is
   *  wrapped: those run for every draw. */
  private bound(binding: number): object | null {
    const o = this.gl.getParameter(binding);
    return o && typeof o === "object" ? o : null;
  }

  private setLevel(target: number, face: number, level: number, e: Entry): void {
    const cube = face >= 0;
    const tex = this.bound(TEXTURE_BINDING.get(cube ? TEXTURE_CUBE_MAP : target) ?? 0);
    if (!tex) return;
    const r = this.record(tex);
    r.levels ??= new Map();
    r.target = cube ? TEXTURE_CUBE_MAP : target;
    r.levels.set(Math.max(face, 0) * 64 + level, e);
    this.set(tex, this.textureTotal(r));
  }

  private textureTotal(r: Record): number {
    let t = 0;
    for (const e of r.levels?.values() ?? []) t += e.bytes;
    return t;
  }

  private faceOf(target: number): number {
    return target >= 0x8515 && target <= 0x851A ? target - 0x8515 : -1;
  }

  private wrap(): void {
    const gl = this.gl;
    const wrapped = (name: string, after: (args: any[], result: unknown) => void, before?: (args: any[]) => void) => {
      const own = gl[name], proto = Object.getPrototypeOf(gl);
      if (typeof own !== "function") return;
      gl[name] = (...args: any[]) => {
        // What is counted never changes what the call does: a failure here only loses the count.
        if (before) try { before(args); } catch { /* the count only */ }
        // The prototype's method as it is now: one put there after this (app-smoke counts makes and frees so) is called too.
        const result = (proto?.[name] ?? own).apply(gl, args);
        try { after(args, result); } catch { /* the count only */ }
        return result;
      };
    };

    wrapped("deleteTexture", () => {}, (a) => this.free(a[0]));
    // Texture images: per level, per face. Replacing a level replaces its bytes.
    const image = (internal: number, w: number, h: number, d: number) => ({ w, h, d, bpp: isCompressed(internal) ? 0 : pixelBytes(internal), bytes: levelBytes(internal, w, h, d) });
    wrapped("texImage2D", (a) => {
      // texImage2D(target, level, internalformat, width, height, border, format, type, …) or the 6-argument (…, format, type, source)
      if (a.length >= 8 && typeof a[3] === "number") {
        const bpp = pixelBytes(a[2], a[6], a[7]);
        const e: Entry = isCompressed(a[2]) ? image(a[2], a[3], a[4], 1) : { w: a[3], h: a[4], d: 1, bpp, bytes: a[3] * a[4] * bpp };
        this.setLevel(a[0], this.faceOf(a[0]), a[1], e);
      } else if (a.length >= 6) {
        const src = a[5] ?? {};
        const w = src.width ?? src.videoWidth ?? 0, h = src.height ?? src.videoHeight ?? 0;
        const bpp = pixelBytes(a[2], a[3], a[4]);
        const e: Entry = { w, h, d: 1, bpp, bytes: w * h * bpp };
        this.setLevel(a[0], this.faceOf(a[0]), a[1], e);
      }
    });
    wrapped("texImage3D", (a) => { this.setLevel(a[0], -1, a[1], image(a[2], a[3], a[4], a[5])); });
    wrapped("compressedTexImage2D", (a) => {
      const e = image(a[2], a[3], a[4], 1);
      const given = byteSize(a[6], typeof a[7] === "number" ? a[7] : 0, typeof a[8] === "number" ? a[8] : 0);
      if (given > 0) e.bytes = given;
      this.setLevel(a[0], this.faceOf(a[0]), a[1], e);
    });
    wrapped("compressedTexImage3D", (a) => { this.setLevel(a[0], -1, a[1], image(a[2], a[3], a[4], a[5])); });
    const storage = (a: any[], depth: number) => {
      const target = a[0], levels = a[1], internal = a[2];
      const tex = this.bound(TEXTURE_BINDING.get(target) ?? 0);
      if (!tex) return;
      const r = this.record(tex);
      r.levels = new Map();
      r.target = target;
      const faces = target === TEXTURE_CUBE_MAP ? 6 : 1;
      let w = a[3], h = a[4], d = depth;
      for (let l = 0; l < levels; l++) {
        const e = image(internal, w, h, d);
        for (let f = 0; f < faces; f++) r.levels.set(f * 64 + l, { ...e });
        w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
        if (target === TEXTURE_3D) d = Math.max(1, d >> 1);
      }
      this.set(tex, this.textureTotal(r));
    };
    wrapped("texStorage2D", (a) => storage(a, 1));
    wrapped("texStorage3D", (a) => storage([a[0], a[1], a[2], a[3], a[4]], a[5]));
    wrapped("generateMipmap", (a) => {
      const tex = this.bound(TEXTURE_BINDING.get(a[0]) ?? 0);
      const r = tex && this.records.get(tex);
      if (!tex || !r?.levels) return;
      const faces = a[0] === TEXTURE_CUBE_MAP ? 6 : 1;
      for (let f = 0; f < faces; f++) {
        const base = r.levels.get(f * 64);
        if (!base) continue;
        let w = base.w, h = base.h, d = base.d;
        const n = chainLength(w, h, a[0] === TEXTURE_3D ? d : 1);
        for (let l = 1; l < n; l++) {
          w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
          if (a[0] === TEXTURE_3D) d = Math.max(1, d >> 1);
          r.levels.set(f * 64 + l, { w, h, d, bpp: base.bpp, bytes: w * h * d * base.bpp });
        }
      }
      this.set(tex, this.textureTotal(r));
    });

    // Buffers.
    wrapped("bufferData", (a) => {
      // bufferData(target, size | data, usage[, srcOffset, length])
      this.set(this.bound(BUFFER_BINDING.get(a[0]) ?? 0), byteSize(a[1], a[3] ?? 0, a[4] ?? 0));
    });
    wrapped("deleteBuffer", () => {}, (a) => this.free(a[0]));

    // Render buffers.
    wrapped("renderbufferStorage", (a) => { this.set(this.bound(RENDERBUFFER_BINDING), a[2] * a[3] * pixelBytes(a[1])); });
    wrapped("renderbufferStorageMultisample", (a) => { this.set(this.bound(RENDERBUFFER_BINDING), a[3] * a[4] * pixelBytes(a[2]) * Math.max(1, a[1])); });
    wrapped("deleteRenderbuffer", () => {}, (a) => this.free(a[0]));
  }
}

/** Starts counting the WebGL2 context `canvas` gives (now or later: this canvas's `getContext` is wrapped to count what it
 *  returns). The count follows a lost context. */
export function trackGpuMemory(canvas: HTMLCanvasElement): { readonly bytes: number; readonly allocated: number } {
  let memory: GpuMemory | null = null;
  const original = canvas.getContext.bind(canvas) as (...a: any[]) => RenderingContext | null;
  (canvas as any).getContext = (type: string, ...rest: any[]) => {
    const ctx = original(type, ...rest);
    if (type === "webgl2" && ctx && !memory) {
      const gl = ctx as WebGL2RenderingContext, m = (memory = new GpuMemory(ctx));
      m.backBuffer = () => {
        const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
        // Colour and depth/stencil (4 bytes each), with four samples when antialiased, plus the resolved colour.
        return w * h * (gl.getContextAttributes?.()?.antialias !== false ? 4 * 8 + 4 : 8);
      };
      canvas.addEventListener("webglcontextlost", () => m.lost());
    }
    return ctx;
  };
  return { get bytes() { return memory?.bytes ?? 0; }, get allocated() { return memory?.allocated ?? 0; } };
}
