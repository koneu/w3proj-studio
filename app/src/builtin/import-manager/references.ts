// Files of the project that use an import's archive path (see lib/formats/pathrefs): text files
// (object data and other JSON, scripts, trigger text, string tables, .txt, .mdl) and the
// texture paths of .mdx models are updated when the import moves; map data still kept in its
// binary form can only be reported.

import type { W3Api } from "../../extensions/api";
import { countPathRefs, replacePathRefs, samePathRef } from "../../lib/formats/pathrefs";
import { contains, IMPORT_LISTS, RAW_DATA, TEXT } from "../../lib/importrefs";
import { renameTextures, parseMdx } from "../../lib/model/mdx";

export interface PathRefs {
  /** Project path and number of references. */
  files: { path: string; count: number }[];
  /** Binary map data files mentioning the path (not changed). */
  raw: string[];
}

/** References to `from` (an archive path) in the project's map files, except `skip` (the
 *  moved file itself). */
export async function findPathRefs(w3: W3Api, from: string, skip: string): Promise<PathRefs> {
  return (await findPathRefsOf(w3, [{ from, skip }]))[0];
}

/** The same for several paths, each file read once: one result per item, in order. */
export async function findPathRefsOf(w3: W3Api, items: { from: string; skip: string }[]): Promise<PathRefs[]> {
  const out: PathRefs[] = items.map(() => ({ files: [], raw: [] }));
  // Without a model's extension: object data can name it either way, or not at all.
  const needles = items.map((i) => new TextEncoder().encode(i.from.toLowerCase().replace(/\.(mdx|mdl)$/, "")));
  for (const f of w3.workspace.files()) {
    const p = f.path;
    if (!p.toLowerCase().startsWith("map/") || IMPORT_LISTS.test(p)) continue;
    const mine = items.map((_, n) => n).filter((n) => p.toLowerCase() !== items[n].skip.toLowerCase());
    if (!mine.length) continue;
    if (TEXT.test(p)) {
      const text = await w3.workspace.readText(p);
      for (const n of mine) { const count = countPathRefs(text, items[n].from); if (count) out[n].files.push({ path: p, count }); }
    } else if (/\.mdx$/i.test(p)) {
      for (const n of mine) { const count = await modelRefs(w3, p, items[n].from); if (count) out[n].files.push({ path: p, count }); }
    } else if (RAW_DATA.test(p)) {
      const bytes = await w3.workspace.readBytes(p);
      for (const n of mine) if (contains(bytes, needles[n])) out[n].raw.push(p);
    }
  }
  return out;
}

/** Changes the references `findPathRefs` found. */
export async function updatePathRefs(w3: W3Api, refs: PathRefs, from: string, to: string): Promise<void> {
  for (const { path } of refs.files) {
    if (/\.mdx$/i.test(path)) {
      const bytes = await w3.workspace.readBytes(path);
      await w3.workspace.writeBytes(path, renameTextures(bytes, (t) => (samePathRef(t, from) ? replacePathRefs(t, from, to) : t)));
    } else {
      await w3.workspace.writeText(path, replacePathRefs(await w3.workspace.readText(path), from, to));
    }
  }
}

async function modelRefs(w3: W3Api, path: string, from: string): Promise<number> {
  try {
    return parseMdx(await w3.workspace.readBytes(path)).textures.filter((t) => samePathRef(t.path, from)).length;
  } catch {
    return 0; // not a model we can read: not a reference we can change either
  }
}

