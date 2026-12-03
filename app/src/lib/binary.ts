// Little-endian bytes of the map's binary files that are made of 32-bit numbers and zero-ended strings (the trigger
// files war3map.wtg and .wct, the AI files .wai): read with every read checked against the end, written with every
// number checked against its field.

import { decodeLossless, encodeLossless } from "./formats/lossless";

/** Reads from `b`, at `o`. A read past the end throws (a cut-off file), never returns zeros or runs on. */
export class ByteReader {
  o = 0;
  private readonly dv: DataView;
  constructor(private readonly b: Uint8Array) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  /** Refuses a read of `n` bytes past the end, as a cut-off file, before the DataView would. */
  need(n: number) {
    if (this.o + n > this.b.length) throw new Error(`truncated: ${n} bytes wanted at ${this.o}, the file ends at ${this.b.length}`);
  }
  u32() { this.need(4); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  i32() { this.need(4); const v = this.dv.getInt32(this.o, true); this.o += 4; return v; }
  f32() { this.need(4); const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  /** The next `n` bytes (a view, not a copy). */
  bytes(n: number) { this.need(n); const s = this.b.subarray(this.o, this.o + n); this.o += n; return s; }
  /** A four-character id (a raw code). */
  id() { return decodeLossless(this.bytes(4)); }
  /** A zero-ended string; old maps' text may not be UTF-8, and has to survive being saved again (decodeLossless). */
  str() {
    const e = this.b.indexOf(0, this.o);
    if (e < 0) throw new Error(`unterminated string at ${this.o}`);
    const s = decodeLossless(this.b.subarray(this.o, e));
    this.o = e + 1;
    return s;
  }
  get done() { return this.o >= this.b.length; }
}

/** Writes bytes in order; `done` joins them. A number its field can't hold is refused, never wrapped (nothing is
 *  written: the caller gets the error). `file`: what the error calls the file ("the trigger file"). */
export class ByteWriter {
  private parts: Uint8Array[] = [];
  private len = 0;
  constructor(private readonly file = "the file") {}
  private push(p: Uint8Array) { this.parts.push(p); this.len += p.length; }
  u32(v: number) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Error(`${v} doesn't fit an unsigned 32-bit field of ${this.file}`);
    const p = new Uint8Array(4); new DataView(p.buffer).setUint32(0, v, true); this.push(p); return this;
  }
  i32(v: number) {
    if (!Number.isInteger(v) || v < -0x80000000 || v > 0x7fffffff) throw new Error(`${v} doesn't fit a signed 32-bit field of ${this.file}`);
    const p = new Uint8Array(4); new DataView(p.buffer).setInt32(0, v, true); this.push(p); return this;
  }
  /** A four-character id: cut or padded with zeros to four bytes. */
  id(s: string) { const p = new Uint8Array(4); p.set(encodeLossless(s).subarray(0, 4)); this.push(p); return this; }
  /** A zero-ended string (encodeLossless: what decodeLossless read comes back byte for byte). */
  str(s: string) { this.push(encodeLossless(s)); this.push(new Uint8Array(1)); return this; }
  /** A string without its zero (a file's magic, "WTG!"). */
  raw(s: string) { this.push(encodeLossless(s)); return this; }
  bytes(b: Uint8Array) { this.push(b); return this; }
  done() { const out = new Uint8Array(this.len); let o = 0; for (const p of this.parts) { out.set(p, o); o += p.length; } return out; }
}
