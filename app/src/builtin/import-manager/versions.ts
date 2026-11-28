// A file's version per graphics mode in the Import Manager (lib/imports.ts: Reforged reads `_HD.w3mod\<path>` before
// `<path>`): which version a row can still get, which file of a row is shown in a mode, and the textures a model added
// for one mode brings along from next to it on disk. Pure, so tests need no app.

import { newEntryFlags, ownNames, sidePathOf, type ImportEntry, type ImportRow, type Side } from "../../lib/imports";
import { parseModel } from "../../lib/model/mdl";

/** What a side is called in the Import Manager. */
export const SIDE_NAME: Record<Side, string> = { classic: "Classic", reforged: "Reforged", de: "3.0" };
/** The graphics mode a side's file is previewed in (ModelPreview's `prefer`); Classic follows the graphics mode set. */
export const SIDE_PREFER: Record<Side, "reforged" | "de" | undefined> = { classic: undefined, reforged: "reforged", de: "de" };

/** The versions a row can still get ("Add Reforged Version…", "Add Classic Version…", "Add 3.0 Version…"), each with its
 *  side, archive path and the flags of its entry; the likeliest first (Reforged for a plain file, Classic for a Reforged
 *  one). Empty: the row has all three. */
export function versionsToAdd(row: ImportRow): { side: Side; path: string; flags: number }[] {
  return (["reforged", "classic", "de"] as const).filter((side) => !row[side]).map((side) => {
    const path = sidePathOf(row.path, side);
    return { side, path, flags: newEntryFlags(path) };
  });
}
/** The version a row can still get: `side`'s, else the likeliest. Null: the row has it (has all three). */
export function versionToAdd(row: ImportRow, side?: Side): { side: Side; path: string; flags: number } | null {
  const all = versionsToAdd(row);
  return (side ? all.find((v) => v.side === side) : all[0]) ?? null;
}

/** The entry of a row a graphics mode shows (game.graphicsMode), in the order the mode reads the versions (modeNames):
 *  Classic its plain one; Reforged its `_HD.w3mod\` one, then the plain one; 3.0 its `_DE.w3mod\` one, then the plain
 *  one. A version the mode never reads is shown when the row has nothing else. */
export function shownEntry(row: ImportRow, mode: string | undefined): ImportEntry {
  const order: Side[] = mode === "sd" ? ["classic", "reforged", "de"] : mode === "de" ? ["de", "classic", "reforged"] : ["reforged", "classic", "de"];
  return row[order.find((s) => row[s])!]!;
}

/** Where a texture a model names may lie next to the model on disk (`dir`, the model's folder), most exact first: its
 *  path below `dir` from the longest tail to the file name alone, and for Reforged's .blp/.tif/.tga names the .dds the
 *  game reads instead. `archive`: the path it is stored at in the map (a .dds keeps its extension). */
export function textureSpots(dir: string, texture: string): { file: string; archive: string }[] {
  const parts = texture.replace(/\//g, "\\").split("\\").filter((p) => p && p !== "." && p !== "..");
  if (!parts.length) return [];
  const base = dir.replace(/[\\/]+$/, "");
  const out: { file: string; archive: string }[] = [];
  const archive = parts.join("\\");
  const dds = /\.(blp|tif|tga)$/i.test(archive) ? archive.replace(/\.\w+$/, ".dds") : null;
  for (const name of [archive, ...(dds ? [dds] : [])]) {
    const p = name.split("\\");
    for (let i = 0; i < p.length; i++) out.push({ file: `${base}/${p.slice(i).join("/")}`, archive: name });
  }
  return out;
}

/** Whether a file imported at `path` is a model whose textures can come along with it: .mdx, or .mdl text. */
export function bringsTextures(path: string): boolean {
  return /\.md[xl]$/i.test(path);
}

/** The textures a model file names, read as MDX or MDL text by content (lib/model/mdl.ts parseModel); null when the
 *  bytes can't be read as a model. */
export function modelTextures(bytes: Uint8Array): { path: string; replaceableId: number }[] | null {
  try { return parseModel(bytes).textures; } catch { return null; }
}

/** The textures of a model (`textures` as the model names them) to bring along with it: the colour textures (not
 *  replaceable, not empty) that lie next to it on disk (`exists`, first of textureSpots) and whose path in the map
 *  (`target`: the mode's path of the texture) isn't taken, and that the map doesn't hold already (`held`, textureHeld).
 *  One per texture path; in the model's order. */
export async function followingTextures(
  dir: string, textures: { path: string; replaceableId: number }[], target: (archive: string) => string,
  exists: (file: string) => Promise<boolean>, taken: (archive: string) => boolean, held?: (texture: string) => boolean,
): Promise<{ file: string; archive: string }[]> {
  const out: { file: string; archive: string }[] = [];
  const seen = new Set<string>();
  for (const t of textures) {
    if (t.replaceableId || !t.path || /^[a-z]:|^[\\/]/i.test(t.path)) continue;
    const key = t.path.replace(/\//g, "\\").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // The map already has it for the model's mode: satisfied, nothing to offer from disk.
    if (held?.(t.path)) continue;
    for (const spot of textureSpots(dir, t.path)) {
      if (!(await exists(spot.file))) continue;
      const archive = target(spot.archive);
      if (!taken(archive)) out.push({ file: spot.file, archive });
      break;
    }
  }
  return out;
}

/** The graphics mode (modeNames) a side's model is read in. */
const SIDE_MODE: Record<Side, string> = { classic: "sd", reforged: "hd", de: "de" };

/** Whether the map already holds a texture a model of `side` names, as that side's mode would read it (`taken`: an
 *  archive path the map has, as list entry or file): the texture's own version for the mode, else the plain one, and
 *  for a .blp/.tif/.tga name the .dds the game reads instead. A model whose textures the map holds is satisfied: its
 *  textures aren't offered from disk (and no second copy goes below `_HD.w3mod\` beside a plain one). */
export function textureHeld(texture: string, side: Side, taken: (archive: string) => boolean): boolean {
  const name = texture.replace(/\//g, "\\");
  const variants = /\.(blp|tif|tga)$/i.test(name) ? [name, name.replace(/\.\w+$/, ".dds")] : [name];
  return ownNames(variants, SIDE_MODE[side]).some((n) => taken(n));
}

/** The textures a model names (`textures` as parseModel lists them) that sit in the model's own folder (`fromPlain`, the
 *  model's plain path) and that the import list holds (`rowOf`: the row of a plain path, also under another extension),
 *  with the path each gets when the model moves to `toPlain`: the same name in the model's new folder (`to`: its file's, `renamed`: as the model names it from then on, `named`: as it names it now). One per row;
 *  nothing when the folder stays. Textures elsewhere stay where they are. */
export function texturesToMove(textures: { path: string; replaceableId: number }[], fromPlain: string, toPlain: string,
  rowOf: (plain: string) => ImportRow | undefined): { row: ImportRow; to: string; named: string; renamed: string }[] {
  const dirOf = (p: string) => p.replace(/\//g, "\\").replace(/[^\\]*$/, "");
  const fromDir = dirOf(fromPlain), toDir = dirOf(toPlain);
  if (fromDir.toLowerCase() === toDir.toLowerCase()) return [];
  const out: { row: ImportRow; to: string; named: string; renamed: string }[] = [];
  for (const t of textures) {
    if (t.replaceableId || !t.path) continue;
    const name = t.path.replace(/\//g, "\\");
    if (dirOf(name).toLowerCase() !== fromDir.toLowerCase()) continue;
    const row = rowOf(name) ?? (/\.(blp|tif|tga)$/i.test(name) ? rowOf(name.replace(/\.\w+$/, ".dds")) : undefined);
    if (!row || out.some((o) => o.row.key === row.key)) continue;
    out.push({ row, to: `${toDir}${row.path.replace(/^.*\\/, "")}`, named: name, renamed: `${toDir}${name.replace(/^.*\\/, "")}` });
  }
  return out;
}
