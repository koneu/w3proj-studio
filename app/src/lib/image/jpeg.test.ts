import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeBlp1Jpeg, encodeJpeg4 } from "./encode";
import { decodeImage } from "./index";
import { decodeJpeg, jpegFrameSize } from "./jpeg";
import { MAX_SIDE } from "./limits";
import { decodeWebImage, webImageSize } from "./web";

/** Runs `f` with the arrays the decoder makes of a picture's size replaced by ones that throw past `limit` elements
 *  instead of allocating; what was asked for at most. */
function allocating(limit: number, f: () => void): number {
  const g = globalThis as unknown as Record<string, unknown>, names = ["Int32Array", "Uint8Array", "Uint8ClampedArray", "Float64Array"], old = names.map((n) => g[n]);
  let most = 0;
  names.forEach((n, i) => {
    g[n] = new Proxy(old[i] as new (...a: unknown[]) => object, {
      construct(t, args, self) {
        if (typeof args[0] === "number") {
          most = Math.max(most, args[0]);
          if (args[0] > limit) throw new Error(`allocates ${args[0]}`);
        }
        return Reflect.construct(t, args, self === g[n] ? t : self);
      },
    });
  });
  try { f(); } finally { names.forEach((n, i) => { g[n] = old[i]; }); }
  return most;
}

/** Where the first frame header's marker is. */
function sofAt(b: Uint8Array, from = 0): number {
  for (let i = from; i + 1 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0xc0) return i;
  throw new Error("no SOF0");
}
/** The file with its frame header naming another size, and zeros after it up to `length` bytes in all. */
function resized(b: Uint8Array, width: number, height: number, length = b.length): Uint8Array {
  const out = new Uint8Array(Math.max(length, b.length)), at = sofAt(b);
  out.set(b);
  out.set([height >> 8, height & 255, width >> 8, width & 255], at + 5);
  return out;
}
/** A plain four-component JPEG of 16×16. */
function jpeg(): Uint8Array {
  const { tables, frame } = encodeJpeg4(16, 16, new Uint8Array(16 * 16 * 4).fill(100));
  return Uint8Array.of(...tables, ...frame);
}
/** A BLP1 of 64×64 (`side`) whose only level's JPEG, the file's last bytes, names another size and has room for it. */
function blp(width: number, height: number, length: number, side = 64): Uint8Array {
  const b = encodeBlp1Jpeg(16, 16, new Uint8Array(16 * 16 * 4).fill(100)), out = resized(b, width, height, length), v = new DataView(out.buffer);
  v.setUint32(12, side, true); v.setUint32(16, side, true);
  v.setUint32(92, out.length - v.getUint32(28, true), true);
  return out;
}
const MB = 1 << 20;

test("a JPEG or BLP1 JPEG naming a picture past the side limit is refused at its frame header, nothing of its size allocated", () => {
  // 32768×32768 with four components in 8.5 MB (a bit a block): 17 GB of coefficients.
  for (const [w, h] of [[32768, 32768], [MAX_SIDE + 1, 8], [8, MAX_SIDE + 1], [65535, 65535]]) {
    const plain = resized(jpeg(), w, h, 9 * MB), packed = blp(w, h, 9 * MB);
    assert.ok(allocating(MB, () => assert.throws(() => decodeJpeg(plain), new RegExp(`JPEG of ${w}×${h}, at most 16384×16384`))) <= 4096);
    allocating(10 * MB, () => assert.throws(() => decodeImage(packed).mip(0), new RegExp(`JPEG of ${w}×${h}, at most 64×64`)));
  }
  for (const [w, h] of [[0, 16], [16, 0]]) assert.throws(() => decodeJpeg(resized(jpeg(), w, h)), /JPEG of/, "no pixels");
  // Controls: the files as they were, and one as long as the limit.
  assert.equal(decodeJpeg(jpeg()).width, 16);
  assert.equal(decodeJpeg(resized(jpeg(), MAX_SIDE, 8, 4096)).width, MAX_SIDE);
});

test("a BLP1 level's JPEG is refused when it is larger than the whole image, not when only larger than its level", () => {
  allocating(MB, () => assert.throws(() => decodeImage(blp(4096, 4096, MB / 2)).mip(0), /JPEG of 4096×4096, at most 64×64/));
  assert.equal(decodeImage(blp(64, 64, 4096)).mip(0).width, 64, "control: as large as the image");
  // As many files have them: every small level holds the same 16×16 picture.
  const b = encodeBlp1Jpeg(16, 16, new Uint8Array(16 * 16 * 4).fill(100)), v = new DataView(b.buffer);
  v.setUint32(24, 1, true);
  for (let i = 1; i < 5; i++) { v.setUint32(28 + i * 4, v.getUint32(28, true), true); v.setUint32(92 + i * 4, v.getUint32(92, true), true); }
  const img = decodeImage(b);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => img.mip(i).width), [16, 8, 4, 2, 1]);
});

test("within the side limit, a picture of more than 1 GB of coefficients is refused", () => {
  const big = blp(MAX_SIDE, MAX_SIDE, 3 * MB, MAX_SIDE);
  allocating(4 * MB, () => assert.throws(() => decodeImage(big).mip(0), /JPEG of 16384×16384 with 4 components is too large/));
  // 8192×8192 passes the header and asks for its planes (a fourth of the limit each).
  allocating(4 * MB, () => assert.throws(() => decodeJpeg(resized(jpeg(), 8192, 8192, 3 * MB)), /allocates 67108864/));
});

test("a second frame header and sampling factors over 4 are refused", () => {
  const j = jpeg(), at = sofAt(j), sof = j.subarray(at, at + 2 + ((j[at + 2] << 8) | j[at + 3]));
  const twice = Uint8Array.of(...j.subarray(0, at), ...sof, ...j.subarray(at));
  assert.throws(() => decodeJpeg(twice), /second frame header/);
  const sampled = (f: number) => { const c = j.slice(); c[at + 11] = f; return c; };
  for (const f of [0x51, 0x15, 0xff]) assert.throws(() => decodeJpeg(sampled(f)), /sampling factor over 4/);
  assert.equal(decodeJpeg(sampled(0x44)).width, 16, "control: 4 is allowed");
});

test("PNG and JPEG files for the webview's decoder: the header's size is checked before it decodes", async () => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 1, 0, 0, 0, 0, 0, 5, 8, 6, 0, 0, 0);
  assert.deepEqual(webImageSize(png), { width: 65536, height: 5 });
  assert.deepEqual(webImageSize(jpeg()), { width: 16, height: 16 });
  assert.deepEqual(jpegFrameSize(resized(jpeg(), 40000, 300)), { width: 40000, height: 300 });
  assert.equal(webImageSize(png.subarray(0, 20)), null);
  assert.equal(webImageSize(jpeg().subarray(0, 40)), null, "cut off before the frame header");
  const g = globalThis as { createImageBitmap?: unknown }, old = g.createImageBitmap;
  let decoded = 0;
  g.createImageBitmap = async () => { decoded++; throw new Error("decoded"); };
  try {
    await assert.rejects(decodeWebImage(png), /image of 65536×5/);
    await assert.rejects(decodeWebImage(resized(jpeg(), 32768, 32768)), /image of 32768×32768/);
    assert.equal(decoded, 0);
    await assert.rejects(decodeWebImage(jpeg()), /decoded/, "control: a small one gets there");
  } finally { g.createImageBitmap = old; }
});
