// The size report: what the packed map weighs, file by file, and which imports nothing refers to. The sizes are the
// backend's (`pack_sizes`: the blocks a pack writes, read back, so the files and the archive's own overhead add up to
// the packed map's size exactly); which imports are used is `usedImports` (lib/importrefs.ts), the same search the Object
// Manager's Unused filter makes. The Size Report tab (builtin/size-report) and `w3proj size` (headless/size.ts) both come here.

import type { W3Api } from "../extensions/api";
import { usedImports } from "./importrefs";
import { CAMPAIGN_IMPORT_FOLDER, classicPathOf, IMPORT_FOLDER, isMapFile } from "./imports";

/** One file of the packed map as the backend reports it (crates/w3proj `PackedFile`). */
export interface PackedFile { name: string; size: number; packed: number }
/** The backend's answer (crates/w3proj `SizeReport`). */
export interface PackedSizes { files: PackedFile[]; overhead: number; total: number }

export interface SizeRow {
  /** The archive path, `\` as the map has it. */
  name: string;
  /** The file's own size, and what it takes in the archive. */
  size: number;
  packed: number;
  /** `packed` as a share of the packed map's size (0 to 1). */
  share: number;
  /** An import (not one of the map's own files) that no object field, trigger, script, map info or other file names. */
  unused: boolean;
  /** Why a file is not an "unused" candidate or what it is: "map file", "loaded by name" or "replaces a game file". */
  note?: "map file" | "loaded by name" | "replaces a game file";
}

export interface SizeReport {
  /** Largest packed size first. */
  rows: SizeRow[];
  /** The archive's own bytes (map header, archive header, hash and block tables): not a file's. */
  overhead: number;
  /** The packed map's size: the rows' `packed` and `overhead` add up to it. */
  total: number;
  /** The unused imports: how many, and what they take. */
  unused: { count: number; packed: number };
  /** Whether the game's files were looked up, to tell an import that replaces one of them. When not, an import outside
   *  war3mapImported\ that nothing names may still be one: the game loads it by its path. */
  gameChecked: boolean;
}

/** Files the game loads by their fixed name, whatever names them (the minimap preview; the map's own files are not imports). */
const BY_NAME = /^war3mapPreview\.[^\\/]+$/i;
/** A chapter map inside a campaign is its own archive, not an import. */
const NESTED_MAP = /\.(w3x|w3m|w3n)$/i;

/** Whether a name in the packed archive is an import: not one of the map's own files, not a chapter map. */
export const isImportName = (name: string) => !isMapFile(name) && !NESTED_MAP.test(name);

const inImportFolder = (name: string) => {
  const parts = name.split("\\");
  return parts.length > 1 && [IMPORT_FOLDER, CAMPAIGN_IMPORT_FOLDER].some((f) => f.toLowerCase() === parts[0].toLowerCase());
};

/** The rows of a report: `used` says which of the imports (by their archive names as the pack has them) something refers
 *  to, `replaces` which of them the game has a file of that path (None: not looked up). */
export function sizeRows(sizes: PackedSizes, used: ReadonlySet<string>, replaces: ReadonlySet<string> | null): SizeReport {
  const key = (n: string) => classicPathOf(n).toLowerCase();
  const rows = sizes.files.map<SizeRow>((f) => {
    const base = { name: f.name, size: f.size, packed: f.packed, share: sizes.total ? f.packed / sizes.total : 0 };
    if (!isImportName(f.name)) return { ...base, unused: false, note: "map file" };
    if (BY_NAME.test(classicPathOf(f.name))) return { ...base, unused: false, note: "loaded by name" };
    if (replaces?.has(f.name.toLowerCase())) return { ...base, unused: false, note: "replaces a game file" };
    return { ...base, unused: !used.has(key(f.name)) };
  });
  const unused = rows.filter((r) => r.unused);
  return { rows, overhead: sizes.overhead, total: sizes.total, unused: { count: unused.length, packed: unused.reduce((n, r) => n + r.packed, 0) }, gameChecked: replaces !== null };
}

/** The report of the open project: the pack's sizes (of the saved files, packed in memory, nothing written) and the
 *  imports' use. `options`: as the pack's (settings pack.attributes, pack.listLocaleTables). Rejects when the project
 *  changed while it was working: an old answer is never given for a new project. */
export async function sizeReport(w3: W3Api, options: { attributes?: boolean; listLocaleTables?: boolean } = {}): Promise<SizeReport> {
  const root = w3.workspace.project()?.root;
  if (!root) throw new Error("no project is open");
  const stillOpen = () => {
    if (w3.workspace.project()?.root !== root) throw new Error("the project changed while the size report was made");
  };
  await w3.workspace.filesReady();
  stillOpen();
  const sizes = await w3.backend.invoke<PackedSizes>("pack_sizes", { root, ...(options.attributes ? { attributes: true } : {}), ...(options.listLocaleTables ? { listLocaleTables: true } : {}) });
  stillOpen();
  const imports = sizes.files.map((f) => f.name).filter(isImportName);
  const asked = [...new Set(imports.map((n) => classicPathOf(n)))];
  const used = new Set([...(await usedImports(w3, asked))].map((p) => p.toLowerCase()));
  stillOpen();
  // An import outside the import folders may stand where the game has a file of that path: the game then loads it.
  const outside = imports.filter((n) => !inImportFolder(n));
  let replaces: Set<string> | null = null;
  try {
    const where = outside.length ? await w3.game.resolveMany(outside) : [];
    replaces = new Set(outside.filter((_, i) => where[i]).map((n) => n.toLowerCase()));
  } catch {
    replaces = null;
  }
  stillOpen();
  return sizeRows(sizes, used, replaces);
}
