// Greyscale PNGs with 16 bits per pixel (height maps), written and read by our own code: the webview's decoder
// reduces a 16-bit PNG to 8 bits. The reader also takes the other PNG layouts (8 and 16 bit grey, grey with alpha,
// palette, RGB and RGBA; no interlacing) and turns colour into its luminance. Text chunks (tEXt) carry the
// height range a height map maps.

import { crc32, MAX_PNG_PIXELS, zlibStored } from "./png";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const read32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  out.set(be32(data.length), 0);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  out.set(be32(crc32(out.subarray(4, 8 + data.length))), 8 + data.length);
  return out;
}

type Streams = { CompressionStream?: new (f: string) => GenericTransformStream; DecompressionStream?: new (f: string) => GenericTransformStream };

/** Text of a tEXt chunk: Latin-1 keyword, NUL, Latin-1 text. Only ASCII is written. */
const textChunk = (key: string, value: string) => {
  const bytes = new Uint8Array(key.length + 1 + value.length);
  for (let i = 0; i < key.length; i++) bytes[i] = key.charCodeAt(i) & 127;
  for (let i = 0; i < value.length; i++) bytes[key.length + 1 + i] = value.charCodeAt(i) & 127;
  return chunk("tEXt", bytes);
};

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const Stream = (globalThis as Streams).CompressionStream;
  if (!Stream) return zlibStored(data);
  const stream = new Stream("deflate") as unknown as { writable: WritableStream; readable: ReadableStream<Uint8Array> };
  const writer = stream.writable.getWriter();
  const written = writer.write(data as never).then(() => writer.close());
  written.catch(() => {});
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  await written;
  return join(chunks);
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** A greyscale PNG of `values` (rows top to bottom, 0 to 65535 for 16 bit, 0 to 255 for 8 bit) with the text chunks
 *  `text` (ASCII keyword → value). */
export async function encodeGrayPng(width: number, height: number, values: ArrayLike<number>, bits: 8 | 16 = 16, text: Record<string, string> = {}): Promise<Uint8Array> {
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height) || width > 65535 || height > 65535) throw new Error(`can't write a PNG of ${width}×${height}`);
  if (width * height > MAX_PNG_PIXELS) throw new Error(`a PNG of ${width}×${height} is more than ${MAX_PNG_PIXELS} pixels`);
  if (values.length !== width * height) throw new Error(`a ${width}×${height} image needs ${width * height} values, got ${values.length}`);
  const bytes = bits / 8, row = 1 + width * bytes;
  const raw = new Uint8Array(height * row);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = values[y * width + x], o = y * row + 1 + x * bytes;
      if (bits === 16) { raw[o] = v >> 8; raw[o + 1] = v & 255; } else raw[o] = v;
    }
  }
  const ihdr = new Uint8Array([...be32(width), ...be32(height), bits, 0, 0, 0, 0]);
  const parts = [new Uint8Array(SIGNATURE), chunk("IHDR", ihdr), ...Object.entries(text).map(([k, v]) => textChunk(k, v)), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array(0))];
  return join(parts);
}

/** A PNG read as one grey value per pixel: `max` is the largest value of the file's sample depth (255 or 65535), `grey`
 *  holds the values 0 to `max` (a colour pixel's luminance, rounded). */
export interface GrayImage { width: number; height: number; grey: Uint16Array; max: number; bits: number; text: Record<string, string> }

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const Stream = (globalThis as Streams).DecompressionStream;
  if (!Stream) throw new Error("this system can't read compressed PNGs");
  const stream = new Stream("deflate") as unknown as { writable: WritableStream; readable: ReadableStream<Uint8Array> };
  const writer = stream.writable.getWriter();
  const written = writer.write(data as never).then(() => writer.close());
  written.catch(() => {});
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.readable.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      // A small file that inflates to far more than its header says is refused before it fills the memory.
      if (total > limit) throw new Error("the PNG's pixel data is longer than its header says");
      chunks.push(value);
    }
  } catch (e) {
    void reader.cancel().catch(() => {});
    throw e;
  }
  await written.catch(() => {});
  return join(chunks);
}

/** The Paeth predictor of PNG's filter 4. */
const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Reads a PNG's pixels as grey values. Throws on a file that isn't a PNG, is damaged or uses interlacing. */
export async function decodeGrayPng(file: Uint8Array): Promise<GrayImage> {
  if (file.length < 8 || SIGNATURE.some((v, i) => file[i] !== v)) throw new Error("not a PNG file");
  let o = 8, width = 0, height = 0, depth = 0, color = -1, interlace = 0, seenHeader = false;
  const idat: Uint8Array[] = [], text: Record<string, string> = {};
  let palette: Uint8Array | null = null;
  for (;;) {
    if (o + 12 > file.length) throw new Error("the PNG is cut off");
    const len = read32(file, o), type = String.fromCharCode(file[o + 4], file[o + 5], file[o + 6], file[o + 7]);
    if (o + 12 + len > file.length) throw new Error("the PNG is cut off");
    const body = file.subarray(o + 8, o + 8 + len);
    if (crc32(file.subarray(o + 4, o + 8 + len)) !== read32(file, o + 8 + len)) throw new Error(`the PNG's ${type} chunk is damaged`);
    if (type === "IHDR") {
      if (len !== 13) throw new Error("the PNG's header is damaged");
      width = read32(body, 0); height = read32(body, 4); depth = body[8]; color = body[9]; interlace = body[12];
      seenHeader = true;
    } else if (!seenHeader) throw new Error("not a PNG file");
    else if (type === "PLTE") palette = body.slice();
    else if (type === "IDAT") idat.push(body);
    else if (type === "tEXt") {
      const z = body.indexOf(0);
      if (z > 0 && z <= 79 && Object.keys(text).length < 32) text[String.fromCharCode(...body.subarray(0, z))] = String.fromCharCode(...body.subarray(z + 1, Math.min(body.length, z + 1 + 1000)));
    } else if (type === "IEND") break;
    o += 12 + len;
  }
  const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const allowed: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!channels[color] || !allowed[color].includes(depth)) throw new Error(`the PNG's layout (colour type ${color}, ${depth} bit) can't be read`);
  if (interlace !== 0) throw new Error("an interlaced PNG can't be read: save it without interlacing");
  if (!(width > 0 && height > 0) || width > 65535 || height > 65535 || width * height > MAX_PNG_PIXELS) throw new Error(`a PNG of ${width}×${height} is too large`);
  if (color === 3 && !palette) throw new Error("the PNG has no palette");
  const nch = channels[color], bitsPerPixel = nch * depth, stride = Math.ceil(width * bitsPerPixel / 8), bpp = Math.max(1, bitsPerPixel >> 3);
  const raw = await inflate(join(idat), height * (stride + 1));
  if (raw.length < height * (stride + 1)) throw new Error("the PNG's pixel data is cut off");
  // Undo the line filters.
  const lines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    if (f > 4) throw new Error("the PNG's pixel data is damaged");
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? lines[dst + i - bpp] : 0, up = y ? lines[dst - stride + i] : 0, upLeft = y && i >= bpp ? lines[dst - stride + i - bpp] : 0;
      const add = f === 0 ? 0 : f === 1 ? left : f === 2 ? up : f === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
      lines[dst + i] = (raw[src + i] + add) & 255;
    }
  }
  // The sample at index `n` of a row, `depth` bits wide, as a number.
  const sample = (y: number, n: number): number => {
    const base = y * stride;
    if (depth === 8) return lines[base + n];
    if (depth === 16) return (lines[base + n * 2] << 8) | lines[base + n * 2 + 1];
    const bit = n * depth;
    return (lines[base + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const grey = new Uint16Array(width * height);
  const max = depth === 16 && color !== 3 ? 65535 : 255;
  const top = (1 << depth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v: number;
      if (color === 0) v = depth === 16 || depth === 8 ? sample(y, x) : Math.round(sample(y, x) * 255 / top);
      else if (color === 3) {
        const p = sample(y, x) * 3;
        v = Math.round(0.2126 * (palette![p] ?? 0) + 0.7152 * (palette![p + 1] ?? 0) + 0.0722 * (palette![p + 2] ?? 0));
      } else if (color === 4) v = sample(y, x * 2);
      else v = Math.round(0.2126 * sample(y, x * nch) + 0.7152 * sample(y, x * nch + 1) + 0.0722 * sample(y, x * nch + 2));
      grey[y * width + x] = v;
    }
  }
  return { width, height, grey, max, bits: depth, text };
}
