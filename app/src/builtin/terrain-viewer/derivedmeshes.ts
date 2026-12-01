// The bulky part of a split project's record of game facts (derivedinputs.ts): the models' shadows and their alpha
// maps (`mesh:<model>`, `alpha:<texture>`), kept in `.w3proj/derived-meshes.bin` beside `.w3proj/derived-inputs.json`
// instead of in it. A big HD map's models come to about 15 MB that no text encoding makes much smaller (the shadows
// must stay the same bit for bit), so the file goes to Git LFS (the project's .gitattributes) and the JSON keeps the
// small, diffable facts and names this file by its length and SHA-256: a file missing, left an LFS pointer (a clone
// without `git lfs pull`), of another version or damaged is said as such and never read as "no models".
//
// The layout (all numbers LEB128 unless said):
//   "W3PMESH" 0x00   magic, 8 bytes
//   version          1 byte, 1
//   count            facts
//   count times      key (string), value
// A value is a JSON value as the facts' codecs make it, one byte of tag first:
//   0 null · 1 false · 2 true · 3 integer (zigzag) · 4 number (64-bit float, little-endian) · 5 string (length, UTF-8)
//   6 bytes of a base64 string (length, the bytes; read back as the same base64 text) · 7 array (count, values)
//   8 object (count, then key string and value each, in their order)
// A string is written as bytes only where it is base64 that reads back as the very same text, so any value comes back
// as it went in. Facts are in the order of their keys: the same facts give the same bytes.

import { fromBase64, toBase64 } from "../../lib/hotexit";
import type { W3Api } from "../../extensions/api";
import { errorText, isNotFoundError } from "../../lib/oserror";

export const MESHES_FILE = ".w3proj/derived-meshes.bin";
const MAGIC = [0x57, 0x33, 0x50, 0x4d, 0x45, 0x53, 0x48, 0x00]; // "W3PMESH\0"
const VERSION = 1;
const MAX_DEPTH = 16;

/** Whether a fact goes into MESHES_FILE: the models' shadows and their alpha maps. */
export const isBulky = (key: string) => key.startsWith("mesh:") || key.startsWith("alpha:");

/** How the JSON names the file it was written with. */
export interface MeshesRef { bytes: number; sha256: string }

/** The facts as the file's bytes. */
export function encodeMeshes(facts: Record<string, unknown>): Uint8Array {
  let buf = new Uint8Array(1 << 16), len = 0;
  const room = (n: number) => {
    if (len + n <= buf.length) return;
    const next = new Uint8Array(Math.max(buf.length * 2, len + n));
    next.set(buf.subarray(0, len));
    buf = next;
  };
  const out = { push: (...xs: number[]) => { room(xs.length); for (const x of xs) buf[len++] = x; } };
  out.push(...MAGIC, VERSION);
  const enc = new TextEncoder();
  const uint = (n: number) => { while (n >= 0x80) { out.push((n % 0x80) | 0x80); n = Math.floor(n / 0x80); } out.push(n); };
  const bytes = (b: Uint8Array) => { uint(b.length); room(b.length); buf.set(b, len); len += b.length; };
  const str = (s: string) => bytes(enc.encode(s));
  const value = (v: unknown): void => {
    if (v === null) out.push(0);
    else if (v === false) out.push(1);
    else if (v === true) out.push(2);
    else if (typeof v === "number") {
      if (Number.isSafeInteger(v) && !Object.is(v, -0)) { out.push(3); uint(v >= 0 ? v * 2 : -v * 2 - 1); }
      else { out.push(4, ...new Uint8Array(Float64Array.of(v).buffer)); }
    } else if (typeof v === "string") {
      const b = base64Bytes(v);
      if (b) { out.push(6); bytes(b); } else { out.push(5); str(v); }
    } else if (Array.isArray(v)) { out.push(7); uint(v.length); v.forEach(value); }
    else if (typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
      out.push(8); uint(entries.length);
      for (const [k, x] of entries) { str(k); value(x); }
    } else throw new Error(`a fact holds a ${typeof v}`);
  };
  const keys = Object.keys(facts).sort();
  uint(keys.length);
  for (const k of keys) { str(k); value(facts[k]); }
  return buf.slice(0, len);
}

/** A string's bytes when it is base64 that gives the very same text back; else null. */
function base64Bytes(s: string): Uint8Array | null {
  if (s.length < 4 || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    const b = fromBase64(s);
    return toBase64(b) === s ? b : null;
  } catch {
    return null;
  }
}

/** The file's facts; throws (saying where) on anything that isn't one. */
export function decodeMeshes(data: Uint8Array): Record<string, unknown> {
  let at = 0;
  const fail = (what: string): never => { throw new Error(`${what} at byte ${at}`); };
  if (data.length < MAGIC.length + 1 || MAGIC.some((b, i) => data[i] !== b)) fail("not a W3PMESH file");
  at = MAGIC.length;
  if (data[at] !== VERSION) fail(`version ${data[at]}, not ${VERSION}`);
  at++;
  const dec = new TextDecoder("utf-8", { fatal: true });
  const uint = () => {
    let n = 0, shift = 0, b;
    do {
      if (at >= data.length) fail("the file ends inside a number");
      if (shift > 49) fail("a number too large");
      b = data[at++];
      n += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return n;
  };
  const take = () => {
    const n = uint();
    if (n > data.length - at) fail("a length past the end");
    const b = data.subarray(at, at + n);
    at += n;
    return b;
  };
  const str = () => { try { return dec.decode(take()); } catch { return fail("text that isn't UTF-8"); } };
  // A count can't be more than the bytes left (each item takes one at least): no allocation from a bad count.
  const count = () => { const n = uint(); if (n > data.length - at) fail("a count past the end"); return n; };
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail("values nested too deep");
    if (at >= data.length) fail("the file ends before a value");
    const tag = data[at++];
    switch (tag) {
      case 0: return null;
      case 1: return false;
      case 2: return true;
      case 3: { const z = uint(); return z % 2 ? -(z + 1) / 2 : z / 2; }
      case 4: {
        if (data.length - at < 8) fail("the file ends inside a number");
        const v = new DataView(data.buffer, data.byteOffset + at, 8).getFloat64(0, true);
        at += 8;
        return v;
      }
      case 5: return str();
      case 6: return toBase64(take());
      case 7: { const n = count(), a: unknown[] = []; for (let i = 0; i < n; i++) a.push(value(depth + 1)); return a; }
      case 8: {
        const n = count(), o: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) { const k = str(); o[k] = value(depth + 1); }
        return o;
      }
      default: return fail(`tag ${tag}`);
    }
  };
  const facts: Record<string, unknown> = {};
  for (let n = count(), i = 0; i < n; i++) {
    const k = str();
    if (!isBulky(k)) fail(`a fact ${JSON.stringify(k)} that isn't a model's`);
    facts[k] = value(0);
  }
  if (at !== data.length) fail("bytes after the last fact");
  return facts;
}

/** The SHA-256 of `data`, as hex. */
export async function sha256(data: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const refOf = async (data: Uint8Array): Promise<MeshesRef> => ({ bytes: data.length, sha256: await sha256(data) });

const WITH_THE_GAME = "or make the shadows with the game (`w3proj rebuild`, or open the project in W3Proj Studio), which writes it anew";
const LFS_POINTER = new TextEncoder().encode("version https://git-lfs.github.com/spec/");

/** The facts of the project's MESHES_FILE, checked against `ref`; or why they can't be had: missing, an LFS pointer,
 *  another version than the record's, damaged, unreadable. */
export async function loadMeshes(w3: W3Api, ref: MeshesRef): Promise<{ facts: Record<string, unknown> } | { problem: string }> {
  let data: Uint8Array;
  try {
    data = await w3.workspace.readBytes(MESHES_FILE);
  } catch (e) {
    if (isNotFoundError(e)) return { problem: `${MESHES_FILE} is missing (the record keeps the models' shadows in it): run \`git lfs pull\` to fetch it, ${WITH_THE_GAME}` };
    return { problem: `${MESHES_FILE} can't be read (${errorText(e)}): ${WITH_THE_GAME}` };
  }
  if (data.length < 200 && LFS_POINTER.every((b, i) => data[i] === b)) {
    return { problem: `${MESHES_FILE} is a Git LFS pointer, not the file itself (the clone didn't fetch it): install Git LFS and run \`git lfs pull\`, ${WITH_THE_GAME}` };
  }
  const has = await refOf(data);
  if (has.bytes !== ref.bytes || has.sha256 !== ref.sha256) {
    return { problem: `${MESHES_FILE} isn't the one the record was written with (${has.bytes} bytes, SHA-256 ${has.sha256.slice(0, 12)}…; the record names ${ref.bytes} bytes, ${ref.sha256.slice(0, 12)}…): check both out from the same commit and run \`git lfs pull\`, ${WITH_THE_GAME}` };
  }
  try {
    return { facts: decodeMeshes(data) };
  } catch (e) {
    return { problem: `${MESHES_FILE} is damaged (${errorText(e)}): ${WITH_THE_GAME}` };
  }
}

/** The .gitattributes line that keeps MESHES_FILE in Git LFS. */
export const MESHES_GIT_RULE = "/.w3proj/derived-meshes.bin filter=lfs diff=lfs merge=lfs -text";

/** The project's .gitattributes with MESHES_GIT_RULE added at its end, when no line names the file yet; null when
 *  nothing is to change. Its other lines stay as they are (and its line endings). */
export function withMeshesRule(text: string | null): string | null {
  if (text !== null && /^\s*\/?\.w3proj\/derived-meshes\.bin\s/m.test(text)) return null;
  const nl = text?.includes("\r\n") ? "\r\n" : "\n";
  const lines = [`# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.`, MESHES_GIT_RULE];
  const head = !text ? "" : text.endsWith("\n") ? text : text + nl;
  return head + lines.join(nl) + nl;
}
