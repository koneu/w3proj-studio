// Which imports the map's files refer to (the Object Manager's Unused only filter, and the same file kinds the Import
// Manager's reference search (builtin/import-manager/references.ts) looks in).

import type { W3Api } from "../extensions/api";
import { mentionedPathsInTurns, samePathRef } from "./formats/pathrefs";
import { projectPath } from "./imports";
import { parseMdx } from "./model/mdx";

export const TEXT = /\.(json|txt|j|lua|wts|mdl|fdf|toc|ai|slk)$/i;

/** The import lists themselves are changed by the Import Manager. */
export const IMPORT_LISTS = /^map\/war3(map|campaign)\.imp(\.json)?$/i;
/** Binary map data with paths in it: object data, map info, sounds, triggers. */
export const RAW_DATA = /^map\/war3(map|mapskin|campaign)\.(w3[utbdahqis]|wtg|wct|w3f)$/i;

/** Which of the imports (archive paths) some project file refers to: the same files `findPathRefs` looks in (text files,
 *  the texture paths of .mdx models, binary map data), each read once for all the imports. A file doesn't count for
 *  its own import. A file that can't be read counts as referring to every import it could (err on the side of used). */
export async function usedImports(w3: W3Api, imports: readonly string[]): Promise<Set<string>> {
  const used = new Set<string>();
  // The imports no file has referred to yet, made again only when one more is found: a list of thousands, filtered
  // once per file, was millions of steps on a big map.
  let left = [...imports];
  let leftAt = 0;
  const rest = () => {
    if (leftAt !== used.size) { left = left.filter((p) => !used.has(p)); leftAt = used.size; }
    return left;
  };
  // Which import each project file is (the first of that file's path), looked up once: a map has thousands of both.
  const importOf = new Map<string, string>();
  for (const i of imports) { const key = projectPath(i).toLowerCase(); if (!importOf.has(key)) importOf.set(key, i); }
  for (const f of w3.workspace.files()) {
    if (!rest().length) break;
    const p = f.path;
    if (!p.toLowerCase().startsWith("map/") || IMPORT_LISTS.test(p)) continue;
    const self = importOf.get(p.toLowerCase());
    try {
      if (TEXT.test(p)) {
        for (const i of await mentionedPathsInTurns(await w3.workspace.readText(p), rest(), self)) used.add(i);
      } else if (/\.mdx$/i.test(p)) {
        const textures = parseMdx(await w3.workspace.readBytes(p)).textures.map((t) => t.path);
        for (const i of rest()) if (i !== self && textures.some((t) => samePathRef(t, i))) used.add(i);
      } else if (RAW_DATA.test(p)) {
        const bytes = await w3.workspace.readBytes(p);
        // The bytes become one lower-cased (ASCII) string once, the names are looked up in it with includes.
        const hay = asciiLower(bytes);
        const enc = new TextEncoder();
        let began = performance.now();
        for (const i of rest()) {
          if (i === self) continue;
          if (hay.includes(asciiLower(enc.encode(i.toLowerCase().replace(/\.(mdx|mdl)$/, ""))))) used.add(i);
          if (performance.now() - began >= 20) { await new Promise<void>((r) => setTimeout(r, 0)); began = performance.now(); }
        }
      }
    } catch {
      for (const i of rest()) if (i !== self) used.add(i);
    }
  }
  return used;
}

/** The bytes as a string of one char per byte, A-Z lower-cased (the same case folding as `contains`). */
export function asciiLower(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192) as unknown as number[]);
  return out.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

/** Case-insensitive (ASCII) byte search. */
export function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  const lower = (b: number) => (b >= 65 && b <= 90 ? b + 32 : b);
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++) if (lower(hay[i + k]) !== needle[k]) continue outer;
    return true;
  }
  return false;
}
