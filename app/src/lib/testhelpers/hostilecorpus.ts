// The shared hostile-input corpus of the formats that have a parser in TypeScript and one in Rust
// (tests/fixtures/hostile/<format>/). Each case is an input file, `<case>.bin`, and the format's expect.json says what
// reading it gives: refused, or accepted with this output (a canonical text of what was read). The TypeScript test
// (lib/hostilecorpus.test.ts) holds the TypeScript parsers to it, crates/w3proj/tests/hostile_corpus.rs the Rust ones,
// so both read every file alike: both refuse it, or both accept it with the same result. The error wording may differ.
//
// Everything here is made up (no game or map content): small files written from scratch, then cut, given huge
// counts, other versions, flipped bytes and garbage. `node scripts/hostile-corpus.mjs` writes the folder from this.

import { decodeLossless, encodeLossless } from "../formats/lossless";
import { toArchiveName, toProjectPath } from "../formats/archivepath";
import { StringTable } from "../formats/wts";
import { w3eFromText, w3eToText } from "../terrain/w3etext";
import { parseTriggerData } from "../triggers/triggerdata";
import { parseWct, parseWtg, writeWct, writeWtg, type CustomTextFile, type Eca, type Param, type TriggerFile, type TriggerItem } from "../triggers/wtg";

/** Per-case values the reader needs besides the bytes. */
export interface Params { triggers?: number; queries?: string[]; dir?: "archive" | "project" }
export interface Case { name: string; about: string; input: Uint8Array; params?: Params }
export interface Expect { about: string; params?: Params; ok: boolean; out?: string }

/** The corpus's formats, each with the TypeScript and the Rust code it holds to the same results. */
export const FORMATS = {
  "w3e": { ts: "lib/terrain/w3etext.ts w3eToText", rust: "w3proj::w3e::to_text" },
  "w3e-text": { ts: "lib/terrain/w3etext.ts w3eFromText", rust: "w3proj::w3e::from_text" },
  "wtg": { ts: "lib/triggers/wtg.ts parseWtg", rust: "w3proj::wtg::parse" },
  "wct": { ts: "lib/triggers/wtg.ts parseWct", rust: "w3proj::wct::parse (and trigger_layout's count of texts)" },
  "wts": { ts: "lib/formats/wts.ts StringTable", rust: "w3proj::wts::strings" },
  "lossless": { ts: "lib/formats/lossless.ts decodeLossless", rust: "w3proj::lossless::decode" },
  "triggerdata": { ts: "lib/triggers/triggerdata.ts parseTriggerData", rust: "w3proj::triggerdata::TriggerData::parse" },
  "archivepath": { ts: "lib/formats/archivepath.ts toProjectPath, toArchiveName", rust: "w3proj::paths::to_project_path, to_archive_name" },
} as const;
export type Format = keyof typeof FORMATS;

// ---- canonical output ---------------------------------------------------------------------------------------------

/** JSON with every object's keys sorted, as the Rust test writes it (serde_json, keys sorted the same way). */
export function canonicalJson(v: unknown): string {
  const sort = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sort);
    if (x && typeof x === "object") return Object.fromEntries(Object.keys(x).sort().filter((k) => (x as Record<string, unknown>)[k] !== undefined).map((k) => [k, sort((x as Record<string, unknown>)[k])]));
    return x;
  };
  return JSON.stringify(sort(v));
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** FNV-1a, 64 bits, of the text's UTF-8. */
function fnv(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
}

/** What expect.json keeps of an output: itself when short, else its length and hash. */
export function digest(out: string): string {
  return out.length <= 160 ? out : `fnv1a64:${fnv(out)}:${new TextEncoder().encode(out).length}`;
}

/** A string table's number as text: whole digits, as Rust's `{}` of an f64 prints it (JavaScript writes 1e21 and up
 *  with an exponent); "inf" past the largest double. */
function numText(n: number): string {
  if (!Number.isFinite(n)) return "inf";
  const s = String(n), m = /^(\d)(?:\.(\d+))?e\+(\d+)$/.exec(s);
  return m ? (m[1] + (m[2] ?? "")).padEnd(Number(m[3]) + 1, "0") : s;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The TypeScript reading of each format: the canonical output, or a throw when refused. `triggerData`: the text of
 *  tests/fixtures/TriggerData.txt, which the wtg cases are read with. */
export function readers(triggerData: string): Record<Format, (b: Uint8Array, p: Params) => string> {
  const data = parseTriggerData(triggerData);
  return {
    "w3e": (b) => w3eToText(b),
    "w3e-text": (b) => hex(w3eFromText(strictUtf8.decode(b))),
    "wtg": (b) => canonicalJson(parseWtg(b, data)),
    "wct": (b, p) => {
      const c = parseWct(b, p.triggers ?? 0);
      return canonicalJson({ reforged: c.reforged, version: c.version, comment: c.comment, header: c.header, texts: c.texts });
    },
    "wts": (b) => canonicalJson([...new StringTable(decodeLossless(b)).entries()].sort((x, y) => x[0] - y[0]).map(([n, t]) => [numText(n), t])),
    "lossless": (b) => {
      const s = decodeLossless(b);
      if (hex(encodeLossless(s)) !== hex(b)) throw new Error("the bytes don't come back");
      return hex(new TextEncoder().encode(s));
    },
    "triggerdata": (b, p) => {
      const d = parseTriggerData(strictUtf8.decode(b));
      return canonicalJson(Object.fromEntries((p.queries ?? []).map((q) => [q, [0, 1, 2, 3].map((k) => d.find(k, q)?.args.length ?? null)])));
    },
    "archivepath": (b, p) => {
      const s = strictUtf8.decode(b);
      if (p.dir === "project") return canonicalJson([toArchiveName(s)]);
      const path = toProjectPath(s);
      return canonicalJson([path, toArchiveName(path)]);
    },
  };
}

/** What a reader makes of a case. */
export function expectOf(read: (b: Uint8Array, p: Params) => string, c: Case): Expect {
  try {
    const out = read(c.input, c.params ?? {});
    return { about: c.about, ...(c.params ? { params: c.params } : {}), ok: true, out: digest(out) };
  } catch {
    return { about: c.about, ...(c.params ? { params: c.params } : {}), ok: false };
  }
}

// ---- making the cases ---------------------------------------------------------------------------------------------

/** A seeded random source (mulberry32): the same corpus on every run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32 = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
const withU32 = (b: Uint8Array, at: number, v: number) => { const c = b.slice(); new DataView(c.buffer).setUint32(at, v >>> 0, true); return c; };

/** The usual damage to a valid file: cut at `cuts`, then `flips` bytes set at random, then garbage. */
function damaged(name: string, seed: Uint8Array, cuts: number[], flips: number, rnd: () => number): Case[] {
  const out: Case[] = [];
  for (const n of new Set(cuts.filter((n) => n >= 0 && n < seed.length))) out.push({ name: `${name}-cut-${n}`, about: `the first ${n} bytes`, input: seed.slice(0, n) });
  for (let i = 0; i < flips; i++) {
    const b = seed.slice(), at = Math.floor(rnd() * b.length);
    b[at] = Math.floor(rnd() * 256);
    out.push({ name: `${name}-flip-${i}`, about: `byte ${at} set to ${b[at]}`, input: b });
  }
  return out;
}

function garbage(rnd: () => number, n: number, len: number, prefix?: Uint8Array): Case[] {
  return Array.from({ length: n }, (_, i) => {
    const b = new Uint8Array(len + i * 7).map(() => Math.floor(rnd() * 256));
    if (prefix) b.set(prefix.subarray(0, Math.min(prefix.length, b.length)));
    return { name: `garbage-${prefix ? "after-magic-" : ""}${i}`, about: `${b.length} random bytes${prefix ? " after the magic" : ""}`, input: b };
  });
}

// w3e -----------------------------------------------------------------------------------------------------------------

interface W3e { version: number; tileset: number; custom: number; ground: Uint8Array[]; cliffs: Uint8Array[]; width: number; height: number; offset: [number, number]; corner: (i: number) => number[]; trailer?: number[] }

function w3eBytes(t: W3e): Uint8Array {
  const list = (l: Uint8Array[]) => cat(u32(l.length), ...l);
  const per = t.version === 12 ? 8 : 7, corners: number[] = [];
  for (let i = 0; i < t.width * t.height; i++) {
    const [h, w, tex, v, c] = t.corner(i);
    corners.push(h & 0xff, (h >> 8) & 0xff, w & 0xff, w >> 8);
    if (per === 8) corners.push(tex & 0xff, tex >> 8); else corners.push(tex);
    corners.push(v, c);
  }
  return cat(enc("W3E!"), u32(t.version), [t.tileset], u32(t.custom), list(t.ground), list(t.cliffs), u32(t.width), u32(t.height), u32(t.offset[0]), u32(t.offset[1]), corners, t.trailer ?? []);
}

const f32bits = (v: number) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v); return b.getUint32(0); };

function w3eSeeds(): { name: string; about: string; t: W3e }[] {
  const ids = (...s: string[]) => s.map(enc);
  const base: W3e = {
    version: 11, tileset: 0x4c, custom: 1, ground: ids("Ldrt", "Lgrs", "Lrok"), cliffs: ids("CLdi"), width: 5, height: 3,
    offset: [f32bits(-320), f32bits(0.5)],
    corner: (i) => [0x2000 + (i % 7 === 0 ? -12 : i * 3), 0x2000 + 100 + (i === 3 ? 0x4000 : 0), (i % 3) | (i === 4 ? 0x50 : 0), (i * 5) % 32 | ((i % 4) << 5), 0xf2],
  };
  return [
    { name: "v11", about: "version 11, 5×3 corners", t: base },
    { name: "v12", about: "version 12 with texture bits", t: { ...base, version: 12, corner: (i) => { const c = base.corner(i); c[2] = (i % 3) | ((i % 2) << 6) | (i === 2 ? 0x400 : 0); return c; } } },
    { name: "trailer", about: "bytes after the corners", t: { ...base, trailer: [1, 2, 0xff] } },
    { name: "flat", about: "every corner alike, odd ids and offsets", t: { ...base, ground: [new Uint8Array(4), enc("A b!")], offset: [0x80000000, 0x7fc00000], corner: () => [0x2000, 0x2000, 0, 0, 0x22] } },
    { name: "empty", about: "no corners", t: { ...base, width: 0, height: 0 } },
    { name: "column", about: "width 0, height 3", t: { ...base, width: 0, height: 3 } },
    { name: "row", about: "width 3, height 0", t: { ...base, width: 3, height: 0 } },
  ];
}

function w3eCases(rnd: () => number): Case[] {
  const out: Case[] = [];
  const seeds = w3eSeeds();
  for (const s of seeds) out.push({ name: s.name, about: s.about, input: w3eBytes(s.t) });
  const v11 = w3eBytes(seeds[0].t), v12 = w3eBytes(seeds[1].t);
  const tiles = 13, size = 13 + 4 + 12 + 4 + 4; // after the tile lists: width at `size`
  out.push(
    { name: "magic", about: "W3e! for W3E!", input: cat(enc("W3e!"), v11.subarray(4)) },
    { name: "version-10", about: "version 10", input: withU32(v11, 4, 10) },
    { name: "version-13", about: "version 13", input: withU32(v11, 4, 13) },
    { name: "tileset-space", about: "tileset a space", input: (() => { const b = v11.slice(); b[8] = 0x20; return b; })() },
    { name: "tileset-high", about: "tileset 0xc4", input: (() => { const b = v11.slice(); b[8] = 0xc4; return b; })() },
    { name: "ground-huge", about: "0x7fffffff ground tiles", input: withU32(v11, tiles, 0x7fffffff) },
    { name: "ground-max", about: "0xffffffff ground tiles", input: withU32(v11, tiles, 0xffffffff) },
    { name: "size-overflow", about: "65536×65536 corners", input: withU32(withU32(v11, size, 0x10000), size + 4, 0x10000) },
    { name: "size-max", about: "0xffffffff×0xffffffff corners", input: withU32(withU32(v11, size, 0xffffffff), size + 4, 0xffffffff) },
    { name: "size-short", about: "one corner more than stored", input: withU32(v11, size, 6) },
  );
  out.push(...damaged("v11", v11, [0, 3, 4, 8, 9, 12, 13, 16, 17, 29, size, size + 15, size + 16, v11.length - 1], 8, rnd));
  out.push(...damaged("v12", v12, [size + 16, v12.length - 1], 6, rnd));
  out.push(...garbage(rnd, 3, 40), ...garbage(rnd, 3, 60, v11.subarray(0, 13)));
  return out;
}

function w3eTextCases(rnd: () => number): Case[] {
  const out: Case[] = [];
  const texts = w3eSeeds().map((s) => ({ ...s, text: w3eToText(w3eBytes(s.t)) }));
  for (const s of texts) out.push({ name: s.name, about: `the text of the w3e case ${s.name}`, input: enc(s.text) });
  const v11 = texts[0].text, v12 = texts[1].text;
  const edit = (name: string, about: string, from: string | RegExp, to: string, text = v11) => {
    const t = text.replace(from, to);
    if (t === text) throw new Error(`hostile corpus: the edit ${name} changes nothing`);
    out.push({ name, about, input: enc(t) });
  };
  edit("crlf", "CRLF line ends", /\n/g, "\r\n");
  edit("cr-cr-lf", "two CRs before each line end", /\n/g, "\r\r\n");
  edit("comments", "comments and blank lines", "\n[height]", "\n# a comment\n\n   \n[height]");
  out.push({ name: "bom", about: "a byte-order mark first", input: enc("\ufeff" + v11) });
  edit("version-plus", "W3E version +11", "W3E version 11", "W3E version +11");
  edit("version-spaces", "two spaces after version", "W3E version 11", "W3E version  11");
  edit("version-12-texture", "version 12 header on a version 11 text with textures above 15", /^W3E version 11/, "W3E version 12", v11.replace(/\[texture\]\n[^[]*/, "[texture] all z\n"));
  edit("texture-high-v11", "version 11 with textures above 15", /\[texture\]\n[^[]*/, "[texture] all z\n");
  edit("custom-plus", "custom-tilesets +1", "custom-tilesets 1", "custom-tilesets +1");
  edit("custom-huge", "custom-tilesets past 32 bits", "custom-tilesets 1", "custom-tilesets 4294967296");
  edit("corners-plus", "corners +5 3", "corners 5 3", "corners +5 3");
  edit("corners-three", "corners 5 3 1", "corners 5 3", "corners 5 3 1");
  edit("corners-huge", "corners 99999 99999", "corners 5 3", "corners 99999 99999");
  edit("corners-wide-zero", "a width past 32 bits, height 0", "corners 5 3", "corners 4294967301 0");
  edit("offset-big", "an offset past 64 bits", "offset -320", "offset 99999999999999999999");
  edit("offset-round", "an offset a float rounds", "offset -320", "offset 16777217");
  edit("offset-safe", "an offset of 2^53 - 1", "offset -320", "offset -9007199254740991");
  edit("offset-unsafe", "an offset of 2^53", "offset -320", "offset 9007199254740992");
  edit("offset-minus-zero", "an offset of -0", "offset -320", "offset -0");
  edit("offset-bits-plus", "offset bits:+ff", "offset -320", "offset bits:+ff");
  edit("offset-bits-long", "offset bits with 9 digits", "offset -320", "offset bits:000000001");
  edit("offset-fraction", "offset 1.5", "offset -320", "offset 1.5");
  edit("tileset-two", "tileset LL", "tileset L", "tileset LL");
  edit("tileset-umlaut", "tileset Ä", "tileset L", "tileset Ä");
  edit("id-umlaut-3", "a tile id of 3 characters and 4 bytes", "Ldrt", "Ädr");
  edit("id-umlaut-4", "a tile id of 4 characters and 5 bytes", "Ldrt", "Ädrt");
  edit("id-hex", "a tile id in hex", "Ldrt", "hex:00ff10A0");
  edit("id-hex-bad", "a tile id in bad hex", "Ldrt", "hex:00ff10zz");
  edit("id-hex-plus", "a tile id in hex with signs", "Ldrt", "hex:+f+f+f+f");
  edit("id-short", "a tile id of 3 characters", "Ldrt", "Ldr");
  edit("missing-key", "no cliffs line", /cliffs [^\n]*\n/, "");
  edit("missing-section", "no [layer]", /\n\[layer\][^\n]*\n/, "\n");
  edit("section-twice", "[flags] twice", "\n[flags]", "\n[layer] all 2\n[flags]");
  edit("section-unknown", "an unknown section", "\n[flags]", "\n[colour] all 1\n[flags]");
  edit("section-unclosed", "a section without ]", "\n[flags]", "\n[flags");
  edit("texture-bits-v11", "[texture-bits] in version 11", "\n[flags]", "\n[texture-bits] all 0\n[flags]");
  edit("row-long", "a height row too long", /\[height\]\n([^\n]*)/, "[height]\n$1 0");
  edit("row-short", "a height row too short", /\[height\]\n([^\n ]*) /, "[height]\n");
  edit("rows-few", "a grid row missing", /\[variation\]\n[^\n]*\n/, "[variation]\n");
  edit("run-zero", "a run of 0", /\[height\]\n[^\n]*/, "[height]\n0*0 0*5");
  edit("run-long", "a run past the row", /\[height\]\n[^\n]*/, "[height]\n0*999");
  edit("run-plus", "a run of +5", /\[height\]\n[^\n]*/, "[height]\n0*+5");
  edit("value-plus", "a height of +3", /\[height\]\n[^\n]*/, "[height]\n+3 0*4");
  edit("value-high", "a height past its range", /\[height\]\n[^\n]*/, "[height]\n24576 0*4");
  edit("value-digit-high", "a layer digit past 15", /\[layer\][^\n]*/, "[layer] all g");
  edit("all-two", "all with two values", /\[layer\][^\n]*/, "[layer] all 2 3");
  edit("trailer-odd", "an odd number of trailer digits", /$/, "\n[trailer]\nabc\n");
  edit("trailer-bad", "trailer digits that aren't hex", /$/, "\n[trailer]\nzz\n");
  edit("trailer-plus", "trailer digits with a sign", /$/, "\n[trailer]\n+f\n");
  edit("trailer-spaced", "trailer digits with spaces", /$/, "\n[trailer]\nab cd\n");
  edit("v12-texture-bits", "version 12, the text of v12 with a texture-bits row too long", /\[texture-bits\]\n([^\n]*)/, "[texture-bits]\n$1 1", v12);
  out.push({ name: "empty-text", about: "an empty file", input: new Uint8Array() });
  for (let i = 0; i < 4; i++) {
    const b = enc(v11), at = Math.floor(rnd() * b.length);
    b[at] = 0x20 + Math.floor(rnd() * 0x5f);
    out.push({ name: `flip-${i}`, about: `character ${at} set to ${String.fromCharCode(b[at])}`, input: b });
  }
  return out;
}

// wtg, wct ----------------------------------------------------------------------------------------------------------

/** A parameter `depth` levels deep: each holds the next as its array index. */
function chain(depth: number): Param {
  let p: Param = { type: 3, value: "x" };
  for (let i = 1; i < depth; i++) p = { type: 1, value: `v${i}`, index: p };
  return p;
}

/** An action with `depth` levels of actions below it (version 7 only). */
function nested(depth: number): Eca {
  let e: Eca = { kind: 2, group: 1, name: "IfThenElseMultiple", enabled: true, params: [], children: [] };
  for (let i = 1; i < depth; i++) e = { kind: 2, group: 1, name: "IfThenElseMultiple", enabled: true, params: [], children: [e] };
  return e;
}

function reforgedFile(ecas: Eca[] = []): TriggerFile {
  return {
    reforged: true, version: 7, unknown: 2,
    counts: Array.from({ length: 8 }, (_, i) => ({ count: i + 1, deleted: i === 3 ? [7, 9] : [] })),
    variables: [{ name: "Score", type: "integer", unknown: 1, isArray: true, arraySize: 4, initialized: true, initialValue: "12", id: 100, parent: 2 }],
    items: [
      { type: 1, id: 1, name: "Karte", isComment: 0, expanded: 1, parent: -1 },
      { type: 4, id: 2, name: "Start", isComment: 0, expanded: 0, parent: 1 },
      { type: 64, id: 100, name: "Score", parent: 2 },
      { type: 8, name: "Init", description: "two\r\nlines", isComment: 0, id: 3, enabled: true, isCustom: false, initiallyOff: false, runOnInit: true, parent: 2, ecas: [
        { kind: 0, name: "MapFooStart", enabled: true, params: [], children: [] },
        { kind: 1, name: "IsFooReady", enabled: true, params: [{ type: 3, value: "1" }, { type: 2, value: "GetFooValue", call: { kind: 3, name: "GetFooValue", hasParams: true, trailer: 0, params: [{ type: 3, value: "2" }] } }], children: [] },
        { kind: 2, name: "DoFooThing", enabled: false, params: [{ type: 3, value: "hi" }, { type: 1, value: "Score", index: { type: 3, value: "1" } }], children: [] },
        ...ecas,
      ] },
      { type: 32, name: "Script", description: "", isComment: 0, id: 4, enabled: true, isCustom: true, initiallyOff: true, runOnInit: false, parent: 2, ecas: [] },
    ],
  };
}

function classicFile(version: 4 | 7): TriggerFile {
  const v7 = version === 7;
  return {
    reforged: false, version, unknown: 2, counts: [],
    variables: [{ name: "Count", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0, parent: -1 }],
    items: [
      { type: 4, id: 0, name: "Setup", isComment: 0, expanded: 1, parent: -1 },
      { type: 8, name: "Tick", description: "", isComment: 0, id: 0, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas: [
        { kind: 0, name: "FooTimerEvent", enabled: true, params: [{ type: 3, value: "2.00" }], children: [] },
        { kind: 2, name: "LogFoo", enabled: true, params: [{ type: 2, value: "GetFooValue", call: { kind: 3, name: "GetFooValue", hasParams: true, ...(v7 ? { trailer: 0 } : {}), params: [{ type: 3, value: "5" }] } }], children: [] },
      ] },
    ],
  };
}

/** Where the first ECA of the trigger "Init" starts in `reforgedFile()`'s bytes (its kind). */
function firstEcaAt(): number {
  const f = reforgedFile(), init = f.items[3] as TriggerItem;
  init.ecas = [];
  f.items.length = 4;
  return writeWtg(f).length; // ends with the ECA count of Init
}

function wtgCases(rnd: () => number): Case[] {
  const out: Case[] = [];
  const reforged = writeWtg(reforgedFile()), v7 = writeWtg(classicFile(7)), v4 = writeWtg(classicFile(4));
  out.push(
    { name: "reforged", about: "a Reforged file", input: reforged },
    { name: "classic-7", about: "a version 7 file", input: v7 },
    { name: "classic-4", about: "a version 4 file", input: v4 },
    { name: "depth-ok", about: "parameters 127 deep below an action (128 levels)", input: writeWtg(reforgedFile([{ kind: 2, name: "LogFoo", enabled: true, params: [chain(127)], children: [] }])) },
    { name: "depth-over", about: "parameters 128 deep below an action (129 levels)", input: writeWtg(reforgedFile([{ kind: 2, name: "LogFoo", enabled: true, params: [chain(128)], children: [] }])) },
    { name: "depth-far", about: "parameters 1500 deep", input: writeWtg(reforgedFile([{ kind: 2, name: "LogFoo", enabled: true, params: [chain(1500)], children: [] }])) },
    { name: "children-ok", about: "actions 128 levels deep", input: writeWtg(reforgedFile([{ ...nested(128), group: undefined }])) },
    { name: "children-over", about: "actions 129 levels deep", input: writeWtg(reforgedFile([{ ...nested(129), group: undefined }])) },
    { name: "magic", about: "WTG? for WTG!", input: cat(enc("WTG?"), reforged.subarray(4)) },
    { name: "version-5", about: "classic version 5", input: withU32(v7, 4, 5) },
    { name: "version-0", about: "classic version 0", input: withU32(v7, 4, 0) },
    { name: "trailing", about: "a byte after the data", input: cat(reforged, [0]) },
    { name: "deleted-huge", about: "0x7fffffff deleted ids", input: withU32(reforged, 16, 0x7fffffff) },
    { name: "variables-huge", about: "0x7fffffff variables", input: withU32(reforged, 12 + 8 * 8 + 8 + 4, 0x7fffffff) },
    { name: "categories-max", about: "0xffffffff classic categories", input: withU32(v7, 8, 0xffffffff) },
    { name: "string-open", about: "the last string without its zero", input: cat(enc("WTG!"), u32(7), u32(1), u32(0), enc("open")) },
  );
  // Flags (enabled, has-call, has-index) other than 0 and 1, and an unknown function or item type.
  const eca = firstEcaAt(); // MapFooStart: kind, name, enabled
  const enabledAt = eca + 4 + "MapFooStart".length + 1;
  out.push({ name: "flag-2", about: "an action's enabled flag 2", input: withU32(reforged, enabledAt, 2) });
  const unknown = reforged.slice();
  unknown.set(enc("MapBarStart"), eca + 4);
  out.push({ name: "unknown-function", about: "a function TriggerData doesn't know", input: unknown });
  const varFlagAt = 12 + 8 * 8 + 8 + 4 + 4 + "Score".length + 1 + "integer".length + 1 + 4; // isArray
  out.push({ name: "variable-flag-7", about: "a variable's is-array flag 7", input: withU32(reforged, varFlagAt, 7) });
  const itemsAt = (() => { const f = reforgedFile(); f.items = []; return writeWtg(f).length; })(); // first item's type
  out.push({ name: "item-type-3", about: "item type 3", input: withU32(reforged, itemsAt, 3) });
  out.push({ name: "items-huge", about: "0x7fffffff items", input: withU32(reforged, itemsAt - 4, 0x7fffffff) });
  out.push(...damaged("reforged", reforged, [0, 4, 8, 11, 12, 80, itemsAt, eca, reforged.length - 1], 10, rnd));
  out.push(...damaged("classic-7", v7, [8, 12, v7.length - 1], 5, rnd));
  out.push(...garbage(rnd, 3, 64, cat(enc("WTG!"), u32(0x80000004), u32(7))));
  return out;
}

function wctCases(rnd: () => number): Case[] {
  const out: Case[] = [];
  const reforged: CustomTextFile = { reforged: true, version: 1, comment: "a comment", header: "// header\r\n", texts: ["call Foo()\n", null, ""] };
  const v1: CustomTextFile = { reforged: false, version: 1, comment: "", header: null, texts: ["x", "y"] };
  const v0: CustomTextFile = { reforged: false, version: 0, comment: "", header: null, texts: ["only"] };
  const r = writeWct(reforged), c1 = writeWct(v1), c0 = writeWct(v0);
  const p = (triggers: number) => ({ triggers });
  out.push(
    { name: "reforged", about: "a Reforged file, 3 texts", input: r, params: p(3) },
    { name: "classic-1", about: "classic version 1", input: c1, params: p(2) },
    { name: "classic-0", about: "classic version 0", input: c0, params: p(1) },
    { name: "reforged-fewer-triggers", about: "3 texts for 2 triggers", input: r, params: p(2) },
    { name: "reforged-more-triggers", about: "3 texts for 4 triggers", input: r, params: p(4) },
    { name: "classic-fewer-triggers", about: "classic, 2 texts for 1 trigger", input: c1, params: p(1) },
    { name: "classic-more-triggers", about: "classic, 2 texts for 3 triggers", input: c1, params: p(3) },
    { name: "version-2", about: "classic version 2", input: withU32(c1, 0, 2), params: p(2) },
    { name: "classic-trailing", about: "classic with a byte after the texts", input: cat(c1, [0]), params: p(2) },
    { name: "reforged-trailing", about: "Reforged with a byte after the texts", input: cat(r, [0]), params: p(3) },
    { name: "unterminated", about: "a text without its terminating zero", input: cat(u32(0), u32(1), u32(3), enc("abc")), params: p(1) },
    { name: "inner-zero", about: "zero bytes inside a text", input: cat(u32(0), u32(1), u32(4), [0x61, 0, 0x62, 0]), params: p(1) },
    { name: "text-huge", about: "a text of 0xffffffff bytes", input: cat(u32(0), u32(1), u32(0xffffffff), [0]), params: p(1) },
    { name: "count-huge", about: "0x7fffffff classic texts", input: cat(u32(0), u32(0x7fffffff), u32(0)), params: p(1) },
    { name: "comment-open", about: "a comment without its zero", input: cat(u32(0x80000004), u32(1), enc("open")), params: p(0) },
    { name: "empty", about: "no bytes", input: new Uint8Array(), params: p(0) },
  );
  out.push(...damaged("reforged", r, [4, 8, 18, r.length - 1], 6, rnd).map((c) => ({ ...c, params: p(3) })));
  out.push(...damaged("classic-1", c1, [4, 6, c1.length - 1], 4, rnd).map((c) => ({ ...c, params: p(2) })));
  return out;
}

// wts, lossless -------------------------------------------------------------------------------------------------------

function wtsCases(rnd: () => number): Case[] {
  const base = "STRING 1\n{\nFirst\n}\n\nSTRING 2 // a comment\n{\nTwo\nlines\n}\n\nSTRING 3\r\n{\r\nCRLF\r\n}\r\n";
  const t = (name: string, about: string, text: string | Uint8Array): Case => ({ name, about, input: typeof text === "string" ? enc(text) : text });
  const out = [
    t("plain", "three strings", base),
    t("comments", "comment lines between header and brace", "STRING 1\n// one\n// two\n{\nx\n}\n"),
    t("cr-cr-lf", "a header ending {\\r\\r\\n", "STRING 1\n{\r\r\nx\r\n}\n"),
    t("escaped-brace", "a \\} inside a text", "STRING 1\n{\na \\} b\n}\n"),
    t("brace-inside", "a } inside a line ends the text", "STRING 1\n{\nends } here\n}\nSTRING 2\n{\ny\n}\n"),
    t("unclosed", "the last string without }", "STRING 1\n{\nx\n}\nSTRING 2\n{\nopen"),
    t("twice", "a number given twice", "STRING 1\n{\nold\n}\nSTRING 1\n{\nnew\n}\n"),
    t("no-space", "STRING1 without a space", "STRING1\n{\nx\n}\n"),
    t("tabs", "tabs and a no-break space between STRING and its number", "STRING\t\u00a07\n{\nx\n}\n"),
    t("ideographic-space", "U+3000 after STRING", "STRING\u30008\n{\nx\n}\n"),
    t("nel", "U+0085 after STRING (not a JavaScript space)", "STRING\u00859\n{\nx\n}\n"),
    t("bom", "a byte-order mark first", "\ufeffSTRING 1\n{\nx\n}\n"),
    t("big-number", "a 25-digit number", "STRING 1234567890123456789012345\n{\nx\n}\n"),
    t("huge-number", "a 400-digit number", `STRING ${"9".repeat(400)}\n{\nx\n}\n`),
    t("zero-padded", "number 007", "STRING 007\n{\nx\n}\n"),
    t("header-in-text", "a header inside a text", "STRING 1\n{\nSTRING 2\n{\ny\n}\n"),
    t("no-newline", "{ with text on its line", "STRING 1 {x}\n"),
    t("code-page", "bytes that aren't UTF-8", cat(enc("STRING 1\n{\n"), [0xc7, 0xd1, 0xb1, 0xdb], enc("\n}\n"))),
    t("high-escape", "a real U+10FF41 in a text", "STRING 1\n{\n\u{10ff41}\n}\n"),
    t("empty", "an empty file", ""),
    t("empty-text", "an empty text", "STRING 1\n{\n}\n"),
  ];
  for (let i = 0; i < 4; i++) {
    const b = enc(base), at = Math.floor(rnd() * b.length);
    b[at] = Math.floor(rnd() * 256);
    out.push({ name: `flip-${i}`, about: `byte ${at} set to ${b[at]}`, input: b });
  }
  out.push(...garbage(rnd, 2, 50, enc("STRING 1\n{\n")));
  return out;
}

function losslessCases(rnd: () => number): Case[] {
  const b = (name: string, about: string, bytes: number[] | Uint8Array): Case => ({ name, about, input: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
  return [
    b("ascii", "ASCII", enc("plain text\n")),
    b("utf8", "UTF-8 of several scripts", enc("Größe 한국어 中文 😀")),
    b("bom", "a byte-order mark", [0xef, 0xbb, 0xbf, 0x41]),
    b("continuation", "a lone continuation byte", [0x41, 0x80, 0x42]),
    b("overlong-2", "an overlong 2-byte form", [0xc0, 0x80]),
    b("overlong-3", "an overlong 3-byte form", [0xe0, 0x80, 0x80]),
    b("overlong-4", "an overlong 4-byte form", [0xf0, 0x80, 0x80, 0x80]),
    b("surrogate", "a surrogate in UTF-8", [0xed, 0xa0, 0x80]),
    b("past-max", "a code point past U+10FFFF", [0xf4, 0x90, 0x80, 0x80]),
    b("cut-4", "a 4-byte sequence cut after 3", [0xf0, 0x9f, 0x98]),
    b("cut-then-ascii", "a cut sequence before ASCII", [0xf0, 0x90, 0x80, 0x41]),
    b("high-escape", "a real U+10FF41", [0xf4, 0x8f, 0xbd, 0x81]),
    b("cp949", "Korean in CP949", [0xc7, 0xd1, 0xb1, 0xdb]),
    b("f5", "bytes 0xf5 to 0xff", [0xf5, 0xf8, 0xfe, 0xff]),
    b("empty", "no bytes", []),
    b("zero", "zero bytes", [0, 0x41, 0]),
    ...Array.from({ length: 4 }, (_, i) => b(`garbage-${i}`, "random bytes", new Uint8Array(24 + i * 5).map(() => Math.floor(rnd() * 256)))),
  ];
}

// triggerdata, archive paths ------------------------------------------------------------------------------------------

function triggerDataCases(fixture: string): Case[] {
  const queries = ["MapFooStart", "FooTimerEvent", "IsFooReady", "DoFooThing", "LogFoo", "IfThenElseMultiple", "GetFooValue", "Quoted", "Spaced", "Twice", "Late", "Nothing", "Empty", "_Hidden", "Outside", "Plain"];
  const t = (name: string, about: string, text: string): Case => ({ name, about, input: enc(text), params: { queries } });
  const extra = [
    "[TriggerActions]", "Quoted=0,\"a,b\",string", "Spaced = 0 , unit , real ", "Twice=0,unit", "Twice=0,unit,unit,unit",
    "Nothing=0,nothing,nothing", "Empty=0,,,", "_Hidden=0,unit", "=0,unit", "//Plain=0,unit",
    "[TriggerCalls]", "Late=0,1,real,unit,unit", "[Other]", "Outside=0,unit",
  ].join("\n");
  return [
    t("fixture", "tests/fixtures/TriggerData.txt", fixture),
    t("crlf", "the fixture with CRLF", fixture.replace(/\n/g, "\r\n")),
    t("extra", "quotes, spaces, duplicates, empty and hidden entries", `${fixture}\n${extra}\n`),
    t("bom", "a byte-order mark before the first section", `\ufeff[TriggerActions]\nPlain=0,unit\n`),
    t("unclosed-section", "a section line without ]", "[TriggerActions\nPlain=0,unit\n"),
    t("before-sections", "entries before any section", "Plain=0,unit\n[TriggerEvents]\n"),
    t("odd-quotes", "an unclosed quote", "[TriggerActions]\nPlain=0,\"unit,real\n"),
    t("nbsp", "no-break spaces around an argument", "[TriggerActions]\nPlain=0,\u00a0unit\u00a0,\u00a0\n"),
    t("feff-arg", "an argument of a lone U+FEFF", "[TriggerActions]\nPlain=0,unit,\ufeff\n"),
    t("nel-arg", "an argument of a lone U+0085", "[TriggerActions]\nPlain=0,unit,\u0085\n"),
    t("lone-cr", "lines ended by CR alone", "[TriggerActions]\rPlain=0,unit\r"),
    t("empty", "an empty file", ""),
  ];
}

function archivePathCases(): Case[] {
  const archive = [
    "war3map.j", "war3mapImported\\a b.mdx", "\\lead", "end\\", "double\\\\sep", "con.txt", "CON", "lpt1.x.blp", "CON.foo_", "com10",
    "trailing.", "trailing ", "a:b?.txt", "100%.blp", "a/b", "tab\there", "Größe\\中文.blp", "\u{1f600}.mdx", "\uf780\uf7ff", "nul.",
    "a\\.\\b", "..\\up", "AUX\\x", "%41", "x%",
  ];
  const project = ["war3map.j", "a/b", "a%+1b", "%zz", "%4", "%41%42", "%C3%A9", "%FF", "%ED%A0%80", "%2F", "%25", "a//b", "%e4%b8%ad", "\uf780", "%5C", "%-1"];
  return [
    ...archive.map((s, i): Case => ({ name: `archive-${i}`, about: `archive name ${JSON.stringify(s)}`, input: enc(s), params: { dir: "archive" } })),
    ...project.map((s, i): Case => ({ name: `project-${i}`, about: `project path ${JSON.stringify(s)}`, input: enc(s), params: { dir: "project" } })),
  ];
}

/** Every case of every format. */
export function corpus(triggerData: string): Record<Format, Case[]> {
  const rnd = random(0x5eed);
  const all: Record<Format, Case[]> = {
    "w3e": w3eCases(rnd), "w3e-text": w3eTextCases(rnd), "wtg": wtgCases(rnd), "wct": wctCases(rnd), "wts": wtsCases(rnd),
    "lossless": losslessCases(rnd), "triggerdata": triggerDataCases(triggerData), "archivepath": archivePathCases(),
  };
  for (const [f, cases] of Object.entries(all)) {
    const names = new Set<string>();
    for (const c of cases) {
      if (!/^[a-z0-9-]+$/.test(c.name) || names.has(c.name)) throw new Error(`hostile corpus: ${f} case "${c.name}" is no name or there twice`);
      names.add(c.name);
    }
  }
  return all;
}

/** The files of tests/fixtures/hostile/ (paths below it), as the TypeScript reads them now. */
export function corpusFiles(triggerData: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const read = readers(triggerData);
  for (const [f, cases] of Object.entries(corpus(triggerData)) as [Format, Case[]][]) {
    const expect: Record<string, Expect> = {};
    for (const c of cases) {
      files.set(`${f}/${c.name}.bin`, c.input);
      expect[c.name] = expectOf(read[f], c);
    }
    const doc = { note: "Written by app/scripts/hostile-corpus.mjs from app/src/lib/testhelpers/hostilecorpus.ts; the TypeScript and the Rust parsers are both held to it.", reader: FORMATS[f], cases: expect };
    files.set(`${f}/expect.json`, enc(JSON.stringify(doc, null, 1) + "\n"));
  }
  return files;
}
