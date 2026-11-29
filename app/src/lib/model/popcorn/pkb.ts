// The container of a baked PopcornFX effect (`.pkb`, version 2.5.1.1 in the game's files): a header, records of
// classes with numbered fields, and a string table at the end (docs/formats/popcornfx.md). The bytes are a stranger's:
// every count is held against what is left, and a class or field this reader doesn't know costs that record only.

/** Field types: u u32, i i32, f f32, b u8, a u32[], af f32[], f3 three f32, x8/x16 raw bytes, r u32[] kept as bytes,
 *  v8/v12/v16 a count and that many elements of 8, 12 or 16 bytes (kept as bytes). */
type FieldType = "u" | "i" | "f" | "b" | "a" | "af" | "f3" | "x8" | "x16" | "r" | "v8" | "v12" | "v16";

const all = (t: FieldType, ...ids: number[]): Record<number, FieldType> => Object.fromEntries(ids.map((i) => [i, t]));

/** Fields by class. A class that isn't here is skipped whole. */
const SCHEMA: Record<string, Record<number, FieldType>> = {
  CParticleEffect: all("u", 1, 3),
  CParticleAttributeList: { 0: "a" },
  CParticleAttributeDeclaration: { ...all("u", 0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), 2: "v8", 13: "x16" },
  CLayerGraphCompileCache: { 1: "a", 2: "a", 3: "a", 5: "v12" },
  CLayerGraphCompileCache_EntrySlot: all("u", 0, 1),
  CLayerGraphCompileCache_EventSlot: { 0: "u", 1: "i", 2: "a" },
  CLayerGraphCompileCache_LayerSlot: { 0: "u", 1: "a", 2: "a" },
  CLayerCompileCache: { 0: "v16", 1: "v16", ...all("a", 2, 3, 5, 6, 7, 8, 10), 9: "u", 12: "u", 13: "u", 14: "b", 15: "b", 20: "u", 22: "f", 23: "f" },
  CLayerCompileCacheField: all("u", 0, 1, 2, 3, 4, 5),
  CLayerCompileCacheSampler: all("u", 0, 1, 2, 3, 4, 5),
  CLayerCompileCacheEvent: { 0: "u", 1: "u", 2: "a", 3: "u" },
  CLayerCompileCacheEventPayload: all("u", 0, 1, 2, 3, 4, 5),
  CLayerCompileCacheRenderer: { 0: "u", 1: "a", 2: "a", 3: "u", 4: "i" },
  CLayerCompileCacheRendererParticleInput: all("u", 0, 1, 2, 3),
  CLayerCompileCacheRendererProperty: { 0: "u", 1: "u", 2: "x16", 3: "u" },
  CCompilerBlobCache: { 1: "u", 2: "r", 3: "a", 4: "a", 5: "u" },
  CCompilerBlobCacheExternal: all("u", 0, 1, 2, 3, 4, 5, 6),
  CCompilerBlobCacheEntryPoint: all("u", 0, 1, 2),
  CCompilerBlobCacheFunctionDef: { 0: "u", 1: "u", 2: "u", 3: "a" },
  CCompilerBlobCacheFunctionArg: all("u", 0, 1, 2),
  CParticleNodeSamplerData_Curve: { 0: "v8", 7: "x8", 9: "u", 10: "u", 14: "u", 16: "af", 17: "af", 18: "af" },
  CParticleNodeSamplerData_Shape: { 0: "v8", 7: "x8", 9: "u", 13: "f3", 14: "f3", 15: "u", 16: "f3", 17: "f", 18: "f", 20: "f", 21: "b", 22: "f3", 23: "u" },
  CParticleNodeSamplerData_Turbulence: { 0: "v8", 7: "x8", ...all("f", 11, 12, 18, 20, 21, 22, 23, 24, 25, 26, 27) },
  CParticleNodeSamplerData_EventStream: { 10: "af" },
};

export type FieldValue = number | number[] | Uint8Array;

export interface PkbRecord {
  cls: string;
  /** Fields by number; one left at its default isn't in the file. */
  f: Record<number, FieldValue>;
  /** A field this reader doesn't know cut the record short: what came before it is in `f`. */
  partial: boolean;
}

export interface Pkb {
  version: [number, number, number, number];
  strings: string[];
  /** Records in file order; a reference to one is its index plus one. Null: a class this reader skips. */
  records: (PkbRecord | null)[];
  /** How many records each class has (the skipped ones too). */
  classes: Map<string, number>;
}

const MAGIC = 0xca000b11;
/** The game's largest file is 1.5 MB with 16,000 records. */
const MAX_BYTES = 64 << 20, MAX_RECORDS = 1 << 20, MAX_STRINGS = 1 << 18;

export function parsePkb(bytes: Uint8Array): Pkb {
  if (bytes.length > MAX_BYTES) throw new Error(`pkb: ${bytes.length} bytes is more than this reader takes`);
  if (bytes.length < 0x24) throw new Error("pkb: too short for a header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== MAGIC) throw new Error("pkb: not a baked PopcornFX effect (magic)");
  const version: Pkb["version"] = [bytes[4], bytes[5], bytes[6], bytes[7]];
  const classCount = v.getUint32(0x10, true), stringsAt = v.getUint32(0x14, true);
  const recordsAt = 0x20 + 4 * (2 * classCount - 1);
  if (classCount < 1 || classCount > 4096 || recordsAt > stringsAt || stringsAt + 4 > bytes.length) throw new Error("pkb: header out of range");

  const strings: string[] = [];
  let p = stringsAt;
  const stringCount = v.getUint32(p, true);
  p += 4;
  if (stringCount > MAX_STRINGS || stringCount > bytes.length - p) throw new Error(`pkb: ${stringCount} strings`);
  for (let i = 0; i < stringCount; i++) {
    if (p >= bytes.length) throw new Error("pkb: string table cut off");
    const len = bytes[p++];
    if (p + len > bytes.length) throw new Error("pkb: string table cut off");
    let s = "";
    for (let k = 0; k < len; k++) s += String.fromCharCode(bytes[p + k]);
    strings.push(s);
    p += len;
  }

  const records: (PkbRecord | null)[] = [];
  const classes = new Map<string, number>();
  p = recordsAt;
  while (p < stringsAt) {
    if (p + 4 > stringsAt) throw new Error(`pkb: record size cut off at ${p}`);
    const size = v.getUint32(p, true), end = p + 4 + size;
    if (size < 7 || end > stringsAt) throw new Error(`pkb: record of ${size} bytes at ${p}`);
    if (records.length >= MAX_RECORDS) throw new Error("pkb: too many records");
    const cls = strings[v.getUint32(p + 5, true)] ?? "";
    classes.set(cls, (classes.get(cls) ?? 0) + 1);
    const schema = Object.hasOwn(SCHEMA, cls) ? SCHEMA[cls] : null;
    records.push(schema ? readRecord(bytes, v, p + 9, end, cls, schema) : null);
    p = end;
  }
  return { version, strings, records, classes };
}

function readRecord(bytes: Uint8Array, v: DataView, at: number, end: number, cls: string, schema: Record<number, FieldType>): PkbRecord {
  const rec: PkbRecord = { cls, f: {}, partial: false };
  let p = at;
  const count = v.getUint16(p, true);
  p += 2;
  for (let i = 0; i < count; i++) {
    if (p + 2 > end) { rec.partial = true; break; }
    const id = v.getUint16(p, true);
    p += 2;
    const type = Object.hasOwn(schema, id) ? schema[id] : undefined;
    const fixed = type === "u" || type === "i" || type === "f" ? 4 : type === "b" ? 1 : type === "f3" ? 12 : type === "x8" ? 8 : type === "x16" ? 16 : 0;
    if (!type || p + (fixed || 4) > end) { rec.partial = true; break; }
    if (fixed) {
      rec.f[id] = type === "u" ? v.getUint32(p, true) : type === "i" ? v.getInt32(p, true) : type === "f" ? v.getFloat32(p, true) : type === "b" ? bytes[p]
        : type === "f3" ? [v.getFloat32(p, true), v.getFloat32(p + 4, true), v.getFloat32(p + 8, true)] : bytes.subarray(p, p + fixed);
      p += fixed;
      continue;
    }
    const n = v.getUint32(p, true), each = type === "v8" ? 8 : type === "v12" ? 12 : type === "v16" ? 16 : 4;
    p += 4;
    if (n > (end - p) / each) { rec.partial = true; break; }
    if (type === "a" || type === "af") {
      const list: number[] = new Array(n);
      for (let k = 0; k < n; k++) list[k] = type === "a" ? v.getUint32(p + k * 4, true) : v.getFloat32(p + k * 4, true);
      rec.f[id] = list;
    } else {
      rec.f[id] = bytes.subarray(p, p + n * each);
    }
    p += n * each;
  }
  return rec;
}

/** Field readers that never throw: a missing or mistyped field gives the default. */
export const num = (r: PkbRecord | null | undefined, id: number, dflt = 0): number => { const x = r?.f[id]; return typeof x === "number" ? x : dflt; };
export const list = (r: PkbRecord | null | undefined, id: number): number[] => { const x = r?.f[id]; return Array.isArray(x) ? x : []; };
export const raw = (r: PkbRecord | null | undefined, id: number): Uint8Array | null => { const x = r?.f[id]; return x instanceof Uint8Array ? x : null; };
export const str = (pkb: Pkb, r: PkbRecord | null | undefined, id: number): string => { const x = r?.f[id]; return typeof x === "number" ? pkb.strings[x] ?? "" : ""; };
/** The record a reference names, when it is of class `cls`. */
export const ref = (pkb: Pkb, id: number, cls: string): PkbRecord | null => { const r = pkb.records[id - 1]; return r && r.cls === cls ? r : null; };
