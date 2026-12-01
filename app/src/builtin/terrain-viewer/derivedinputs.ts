// The game's facts a split project's pathing (war3map.wpm) and shadows (war3map.shd) are made from, kept in the
// project (`.w3proj/derived-inputs.json`, in git), so a clone without the game (CI, another machine) makes the same
// two files: `w3proj rebuild` / `w3proj pack` replay them instead of reading the game.
//
// A split project's derived files live in build/derived/, which git leaves out (docs/terrain-subterrains-spec.md,
// section 5). What they need from the game is small next to the game itself: per placed type its pathing texture
// (decoded), per model its shadow-casting triangles (the alpha of alpha-tested textures only as "casts or not"), the
// cliff models' heights, the tables' few values used. Each run that makes pathing or shadows with the game records the
// facts it used (`Facts.recording`), keyed by what asked for them (a type id, a game path); a run without the game
// gets them back (`Facts.replaying`). A fact the record doesn't have is noted (`missing`) and the caller refuses to
// write: never pathing or shadows made from a guess. The project's own files (terrain, doodads, object data, the
// Pathing tool's overrides) are read as always; only game facts are recorded. A model the map imports is recorded as
// read when the facts were made: an import changed outside Studio afterwards isn't seen by a replay.
//
// The minimap needs the tilesets' textures and is not recorded.
//
// The file: `{"format", "pathing": {"settings", "facts"}, "shadows": {"settings", "meshes", "facts"}}`, one fact a
// line, keys sorted, so two branches that each placed a new type merge by line. The models' shadows and alpha maps are
// in `.w3proj/derived-meshes.bin` (derivedmeshes.ts, Git LFS), which `meshes` names by its length and SHA-256.

import { fromBase64, toBase64 } from "../../lib/hotexit";
import type { W3Api } from "../../extensions/api";
import { errorText, isNotFoundError } from "../../lib/oserror";
import { encodeMeshes, isBulky, loadMeshes, MESHES_FILE, refOf, withMeshesRule, type MeshesRef } from "./derivedmeshes";

export const INPUTS_FILE = ".w3proj/derived-inputs.json";
/** The format written. /2 keeps vertex indices as varint deltas and a model's shadow more compactly (shadowmap.ts
 *  meshFact); /3 keeps the models' shadows and alpha maps in MESHES_FILE (derivedmeshes.ts), named by the shadows
 *  section's `meshes`. /1 and /2 records (every fact inline) are read as they are and written anew as /3. */
export const INPUTS_FORMAT = "w3proj.derived-inputs/3";
const FORMATS_READ = ["w3proj.derived-inputs/1", "w3proj.derived-inputs/2", INPUTS_FORMAT];
/** The section whose bulky facts (isBulky) go into MESHES_FILE. */
const BULKY_SECTION: Section = "shadows";
export const SECTIONS = ["pathing", "shadows"] as const;
export type Section = (typeof SECTIONS)[number];

/** How a fact is kept as JSON. `decode` throws on anything it wasn't made from. */
export interface Codec<T> { encode(v: T): unknown; decode(j: unknown): T }

export class Facts {
  /** Facts asked for that the record doesn't have, or has unreadable (replaying only). */
  readonly missing = new Set<string>();
  /** The settings the files were made with (the sun, the graphics mode, the deep water), which a replay applies. */
  readonly settings: Record<string, unknown>;
  private constructor(readonly replaying: boolean, private readonly kept: Map<string, unknown>, settings: Record<string, unknown>) {
    this.settings = settings;
  }

  static recording(): Facts { return new Facts(false, new Map(), {}); }
  static replaying(section: SectionDoc): Facts { return new Facts(true, new Map(Object.entries(section.facts)), { ...section.settings }); }

  /** The fact `key`: recording, `live`'s value, kept; replaying, the recorded one, or `absent` with the key noted. */
  get<T>(key: string, live: () => T, codec: Codec<T>, absent: T): T {
    if (this.replaying) return this.replay(key, codec, absent);
    const v = live();
    this.kept.set(key, codec.encode(v));
    return v;
  }

  /** `get` for a fact read asynchronously. */
  async getAsync<T>(key: string, live: () => Promise<T>, codec: Codec<T>, absent: T): Promise<T> {
    if (this.replaying) return this.replay(key, codec, absent);
    const v = await live();
    this.kept.set(key, codec.encode(v));
    return v;
  }

  /** Whether the record has `key` (replaying); recording, whether it was kept. */
  has(key: string): boolean { return this.kept.has(key); }

  /** Each fact decoded once (a model is asked for by every doodad of its type). */
  private readonly decoded = new Map<string, unknown>();

  private replay<T>(key: string, codec: Codec<T>, absent: T): T {
    if (!this.kept.has(key)) { this.missing.add(key); return absent; }
    if (this.decoded.has(key)) return this.decoded.get(key) as T;
    try {
      const v = codec.decode(this.kept.get(key));
      this.decoded.set(key, v);
      return v;
    } catch {
      this.missing.add(`${key} (unreadable)`);
      return absent;
    }
  }

  /** What was recorded, as the file keeps it. */
  section(): SectionDoc {
    return { settings: { ...this.settings }, facts: Object.fromEntries(this.kept) };
  }
}

/** Why a replay can't make its file: the facts it lacks (a few named). */
export function notRecordedText(f: Facts): string {
  const keys = [...f.missing].sort();
  const named = keys.slice(0, 5).join(", ") + (keys.length > 5 ? ` and ${keys.length - 5} more` : "");
  return `${INPUTS_FILE} doesn't have what the game would give for ${named}: open the project in W3Proj Studio with the game (or run \`w3proj rebuild\` with the game) to record them`;
}

// ---------------------------------------------------------------- codecs

const fail = (what: string): never => { throw new Error(`not ${what}`); };

/** Plain JSON, checked by `ok`. */
export function json<T>(ok: (v: unknown) => boolean, what: string): Codec<T> {
  return { encode: (v) => v, decode: (j) => (ok(j) ? (j as T) : fail(what)) };
}

/** `codec`'s value or null. */
export function nullable<T>(codec: Codec<T>): Codec<T | null> {
  return { encode: (v) => (v === null ? null : codec.encode(v)), decode: (j) => (j === null ? null : codec.decode(j)) };
}

export const str = json<string>((v) => typeof v === "string", "a text");
export const num = json<number>((v) => typeof v === "number" && Number.isFinite(v), "a number");
export const strList = json<string[]>((v) => Array.isArray(v) && v.every((s) => typeof s === "string"), "a list of texts");

const bytesOf = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
function b64(j: unknown, unit: number): ArrayBuffer {
  if (typeof j !== "string") fail("base64 text");
  let bytes: Uint8Array;
  try { bytes = fromBase64(j as string); } catch { return fail("base64 text"); }
  if (bytes.length % unit) fail(`a list of ${unit}-byte numbers`);
  // A fresh buffer (aligned for the typed array).
  return bytes.slice().buffer;
}
// Little-endian on every platform the app runs on (x86, ARM), as the typed arrays' own bytes.
export const f32: Codec<Float32Array> = { encode: (v) => toBase64(bytesOf(v)), decode: (j) => new Float32Array(b64(j, 4)) };
export const u32: Codec<Uint32Array> = { encode: (v) => toBase64(bytesOf(v)), decode: (j) => new Uint32Array(b64(j, 4)) };
export const i16: Codec<Int16Array> = { encode: (v) => toBase64(bytesOf(v)), decode: (j) => new Int16Array(b64(j, 2)) };

const MAX_SIDE = 8192;
const side = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_SIDE;
const obj = (j: unknown): Record<string, unknown> => (j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : fail("an object"));

/** An image as RGBA (rows top to bottom), e.g. a pathing texture. */
export interface Rgba { width: number; height: number; rgba: Uint8ClampedArray }
export const image: Codec<Rgba> = {
  encode: (v) => ({ w: v.width, h: v.height, rgba: toBase64(bytesOf(v.rgba)) }),
  decode: (j) => {
    const o = obj(j);
    if (!side(o.w) || !side(o.h)) fail("an image size");
    const rgba = new Uint8ClampedArray(b64(o.rgba, 1));
    if (rgba.length !== (o.w as number) * (o.h as number) * 4) fail("an image of its size");
    return { width: o.w as number, height: o.h as number, rgba };
  },
};

/** An alpha map kept as what the shadows read of it: cast (255, at or over `cutoff`) or not (0), as the lengths of the
 *  runs of each (LEB128), starting with one that doesn't cast (0 long when the first pixel does). A 2048 × 2048 leaf
 *  texture comes to a few kilobytes. */
export function alphaMask(cutoff: number): Codec<{ width: number; height: number; alpha: Uint8Array }> {
  return {
    encode: (v) => {
      const out: number[] = [];
      const put = (n: number) => { do { out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0)); n >>>= 7; } while (n); };
      let casts = false, run = 0;
      for (let i = 0; i < v.alpha.length; i++) {
        if ((v.alpha[i] >= cutoff) === casts) { run++; continue; }
        put(run);
        casts = !casts;
        run = 1;
      }
      put(run);
      return { w: v.width, h: v.height, runs: toBase64(Uint8Array.from(out)) };
    },
    decode: (j) => {
      const o = obj(j);
      // The game's largest textures are 4096 on a side; the size is checked against the runs before it's allocated.
      if (!side(o.w) || !side(o.h) || (o.w as number) > 4096 || (o.h as number) > 4096) fail("an alpha map size");
      const n = (o.w as number) * (o.h as number);
      const bytes = new Uint8Array(b64(o.runs, 1));
      const runs: number[] = [];
      let total = 0;
      for (let i = 0; i < bytes.length;) {
        let run = 0, shift = 0, b;
        do {
          if (i >= bytes.length || shift > 28) fail("runs");
          b = bytes[i++];
          run += (b & 0x7f) * 2 ** shift;
          shift += 7;
        } while (b & 0x80);
        total += run;
        if (total > n) fail("an alpha map of its size");
        runs.push(run);
      }
      if (total !== n) fail("an alpha map of its size");
      const alpha = new Uint8Array(n);
      let at = 0;
      runs.forEach((run, k) => { if (k % 2) alpha.fill(255, at, at + run); at += run; });
      return { width: o.w as number, height: o.h as number, alpha };
    },
  };
}

/** Vertex indices as each one's difference to the one before (zigzag: 0, -1, 1, -2, … as 0, 1, 2, 3, …), LEB128: a
 *  face's corners and the next face's lie close together, most take a byte. Read: also as 16-bit or 32-bit numbers
 *  (format /1). */
export const indices: Codec<Uint32Array> = {
  encode: (v) => {
    const out: number[] = [];
    let prev = 0;
    for (const x of v) {
      const d = x - prev;
      let z = d >= 0 ? d * 2 : -d * 2 - 1;
      while (z >= 0x80) { out.push((z % 0x80) | 0x80); z = Math.floor(z / 0x80); }
      out.push(z);
      prev = x;
    }
    return { d: toBase64(Uint8Array.from(out)) };
  },
  decode: (j) => {
    const o = obj(j);
    if (o.d !== undefined) {
      const bytes = new Uint8Array(b64(o.d, 1)), out: number[] = [];
      let prev = 0;
      for (let i = 0; i < bytes.length;) {
        let z = 0, shift = 0, b;
        do {
          if (i >= bytes.length || shift > 35) fail("vertex indices");
          b = bytes[i++];
          z += (b & 0x7f) * 2 ** shift;
          shift += 7;
        } while (b & 0x80);
        const x = prev + (z % 2 ? -(z + 1) / 2 : z / 2);
        if (x < 0 || x > 0xffffffff) fail("vertex indices");
        out.push(x);
        prev = x;
      }
      return Uint32Array.from(out);
    }
    if (o.u16 !== undefined) return Uint32Array.from(new Uint16Array(b64(o.u16, 2)));
    if (o.u32 !== undefined) return u32.decode(o.u32);
    return fail("vertex indices");
  },
};

/** Numbers as exactly as they were: 32-bit floats where each one is one (a model's), else 64-bit. */
export const numbers: Codec<number[]> = {
  encode: (v) => {
    const f = Float32Array.from(v);
    return f.every((x, i) => x === v[i]) ? { f32: f32.encode(f) } : { f64: toBase64(bytesOf(Float64Array.from(v))) };
  },
  decode: (j) => {
    const o = obj(j);
    if (o.f32 !== undefined) return Array.from(f32.decode(o.f32));
    if (o.f64 !== undefined) return Array.from(new Float64Array(b64(o.f64, 8)));
    return fail("numbers");
  },
};

/** Triangles: positions (x, y, z a vertex) and faces (three vertex indices each), checked against each other. */
export const triangles: Codec<{ positions: number[]; faces: number[] }> = {
  encode: (v) => ({ p: numbers.encode(v.positions), f: indices.encode(Uint32Array.from(v.faces)) }),
  decode: (j) => {
    const o = obj(j);
    const positions = numbers.decode(o.p), faces = Array.from(indices.decode(o.f));
    checkTriangles(positions.length, faces);
    return { positions, faces };
  },
};

/** Throws unless `faces` are whole triangles of the `positions` (that many numbers, three a vertex). */
export function checkTriangles(positions: number, faces: ArrayLike<number>) {
  if (positions % 3 || faces.length % 3) fail("triangles");
  const vertices = positions / 3;
  for (let i = 0; i < faces.length; i++) if (faces[i] >= vertices) fail("triangles of their vertices");
}

// ---------------------------------------------------------------- the file

/** A section as the file keeps it. `meshes`: its bulky facts are in MESHES_FILE, which is that long and has that
 *  SHA-256 (only as read, before loadSections; a section in memory has all its facts in `facts`). */
export interface SectionDoc { settings: Record<string, unknown>; facts: Record<string, unknown>; meshes?: MeshesRef }
export type InputsDoc = Partial<Record<Section, SectionDoc>>;

/** The file's text: one fact a line, keys sorted, ending in a line break. */
export function serializeInputs(doc: InputsDoc): string {
  const lines = ["{", `  "format": ${JSON.stringify(INPUTS_FORMAT)}`];
  for (const s of SECTIONS) {
    const sec = doc[s];
    if (!sec) continue;
    lines[lines.length - 1] += ",";
    const settings = Object.keys(sec.settings).sort().map((k) => [k, sec.settings[k]]);
    const facts = Object.keys(sec.facts).sort().map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(sec.facts[k])}`);
    const body = facts.length ? `   "facts": {\n${facts.join(",\n")}\n   }` : `   "facts": {}`;
    const meshes = sec.meshes ? [`   "meshes": ${JSON.stringify({ file: MESHES_FILE, bytes: sec.meshes.bytes, sha256: sec.meshes.sha256 })},`] : [];
    lines.push(`  ${JSON.stringify(s)}: {`, `   "settings": ${JSON.stringify(Object.fromEntries(settings))},`, ...meshes, body, "  }");
  }
  lines.push("}");
  return lines.join("\n") + "\n";
}

/** The file read back; throws when it isn't one (another format, a merge conflict left in it). */
export function parseInputs(text: string): InputsDoc {
  const o = obj(JSON.parse(text));
  if (!FORMATS_READ.includes(o.format as string)) fail(`a ${INPUTS_FORMAT} file`);
  const out: InputsDoc = {};
  for (const s of SECTIONS) {
    if (o[s] === undefined) continue;
    const sec = obj(o[s]);
    out[s] = { settings: { ...obj(sec.settings) }, facts: { ...obj(sec.facts) } };
    if (sec.meshes !== undefined) {
      const m = obj(sec.meshes);
      if (s !== BULKY_SECTION || m.file !== MESHES_FILE || !Number.isSafeInteger(m.bytes) || (m.bytes as number) < 0 || typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) fail("a reference to the models' file");
      out[s]!.meshes = { bytes: m.bytes as number, sha256: m.sha256 as string };
    }
  }
  return out;
}

/** `doc` with each section's bulky facts read from MESHES_FILE into its `facts`. A section whose file can't be had
 *  (missing, an LFS pointer, another version, damaged) is left out of the doc, and `problem` says why. */
async function loadSections(w3: W3Api, doc: InputsDoc): Promise<{ doc: InputsDoc; problem?: string; lost?: Section }> {
  const sec = doc[BULKY_SECTION];
  if (!sec?.meshes) return { doc };
  const got = await loadMeshes(w3, sec.meshes);
  if ("problem" in got) {
    const rest = { ...doc };
    delete rest[BULKY_SECTION];
    return { doc: rest, problem: got.problem, lost: BULKY_SECTION };
  }
  return { doc: { ...doc, [BULKY_SECTION]: { settings: sec.settings, facts: { ...sec.facts, ...got.facts } } } };
}

/** The project's record: null when there is none; `problem` when it is there but can't be read or parsed (the doc
 *  then null), or when its models' file can't be had (the doc then without the shadows section). */
export async function readInputs(w3: W3Api): Promise<{ doc: InputsDoc | null; problem?: string }> {
  let text: string;
  try {
    text = await w3.workspace.readText(INPUTS_FILE);
  } catch (e) {
    return isNotFoundError(e) ? { doc: null } : { doc: null, problem: `${INPUTS_FILE} can't be read (${errorText(e)})` };
  }
  let doc: InputsDoc;
  try {
    doc = parseInputs(text);
  } catch (e) {
    return { doc: null, problem: `${INPUTS_FILE} isn't a record of derived inputs (${errorText(e)})` };
  }
  const { doc: loaded, problem } = await loadSections(w3, doc);
  return problem ? { doc: loaded, problem } : { doc: loaded };
}

/** Whether the open project keeps its terrain split (map/terrain/): only then are the inputs recorded. */
export const isSplit = (w3: W3Api) => w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json");

let writing: Promise<unknown> = Promise.resolve();

/** The project's .gitattributes with the models' file's LFS line (derivedmeshes.ts MESHES_GIT_RULE), added when no line
 *  names it; a .gitattributes there but unreadable is left alone. */
async function addMeshesRule(w3: W3Api, root: string): Promise<void> {
  let text: string | null = null;
  try {
    text = await w3.workspace.readText(".gitattributes");
  } catch (e) {
    if (!isNotFoundError(e)) return;
  }
  const next = withMeshesRule(text);
  if (next !== null && w3.workspace.project()?.root === root) await w3.workspace.writeText(".gitattributes", next);
}

/** Writes what `made` recorded into the project's record, one section each: in place of the section (`merge` false: it
 *  was made from the whole map) or added to it (a partial load's, which saw only part of the doodads). Only for a
 *  split project, only while `root` is still the project open, and only when the text changes. One write at a time:
 *  two runs finishing together each add theirs. A record that can't be read is written anew from the whole map, and
 *  left as it is by a part's facts. The models' shadows go into MESHES_FILE (written first, then the JSON naming it;
 *  the project's .gitattributes gets its LFS line the first time). A models' file that can't be had is the same: a
 *  part's shadow facts leave the record as it is, the whole map's write it anew; another section's write keeps the
 *  shadows section and its file untouched. */
export function saveInputs(w3: W3Api, root: string, made: Partial<Record<Section, Facts>>, merge: boolean): Promise<void> {
  const run = writing.then(async () => {
    if (w3.workspace.project()?.root !== root || !isSplit(w3)) return;
    const sections = SECTIONS.filter((s) => made[s] && !made[s]!.replaying);
    if (!sections.length) return;
    let before = "", readable = true;
    try {
      before = await w3.workspace.readText(INPUTS_FILE);
    } catch (e) {
      readable = isNotFoundError(e);
    }
    let doc: InputsDoc = {};
    try { doc = before ? parseInputs(before) : {}; } catch { readable = false; }
    // One that can't be read (a merge conflict left in it) is written anew only from the whole map: a part's facts
    // added to nothing would stand for all, and the file left as it is says the record is to be mended.
    if (!readable && merge) return;
    // The shadows section's models, where they are kept (a part's are added to them) or the section stays as it is.
    let keepBulky = false;
    const bulky = doc[BULKY_SECTION];
    if (bulky?.meshes) {
      const replaced = sections.includes(BULKY_SECTION) && !merge;
      if (replaced) {
        delete bulky.meshes;
      } else {
        const loaded = await loadSections(w3, doc);
        if (loaded.lost && sections.includes(BULKY_SECTION)) return;
        if (loaded.lost) keepBulky = true;
        else doc = loaded.doc;
      }
    }
    for (const s of sections) {
      const sec = made[s]!.section();
      doc[s] = merge && doc[s] ? { settings: { ...doc[s]!.settings, ...sec.settings }, facts: { ...doc[s]!.facts, ...sec.facts } } : sec;
    }
    // The bulky facts out of the JSON, into the models' file.
    let meshes: Uint8Array | null = null;
    const sec = doc[BULKY_SECTION];
    if (sec && !keepBulky) {
      const inline: Record<string, unknown> = {}, apart: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(sec.facts)) (isBulky(k) ? apart : inline)[k] = v;
      if (Object.keys(apart).length) {
        meshes = encodeMeshes(apart);
        doc[BULKY_SECTION] = { settings: sec.settings, facts: inline, meshes: await refOf(meshes) };
      }
    }
    const text = serializeInputs(doc);
    if (meshes) {
      let onDisk: Uint8Array | null = null;
      try { onDisk = await w3.workspace.readBytes(MESHES_FILE); } catch { /* written below */ }
      if (w3.workspace.project()?.root !== root) return;
      if (!onDisk || onDisk.length !== meshes.length || onDisk.some((b, i) => b !== meshes![i])) await w3.workspace.writeBytes(MESHES_FILE, meshes);
      await addMeshesRule(w3, root);
    }
    if (text === before || w3.workspace.project()?.root !== root) return;
    await w3.workspace.writeText(INPUTS_FILE, text);
  });
  writing = run.catch(() => {});
  return run;
}
