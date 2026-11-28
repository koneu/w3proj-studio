// The open map's tileset letter, for readers of game art outside the terrain view: some game files have their own
// version per tileset (`_Tilesets/<letter>.w3mod`: water, waterfall and cliff textures, ...), and a file read without
// the letter is the wrong one for the map, as the terrain view's readFile (which passes terrain.tileset) knows.

import type { W3Api } from "../../extensions/api";
import { readTerrainBytes, terrainPath } from "./w3etext";

/** The tileset letter of the open project's terrain file (map/war3map.w3e or its text form); undefined when there is
 *  no project or terrain, or the file can't be read (the art is then read as before, for no tileset). Only the
 *  header is looked at: a damaged grid behind it doesn't matter here. */
export async function projectTileset(w3: Pick<W3Api, "workspace">): Promise<string | undefined> {
  try {
    if (!w3.workspace.project()) return undefined;
    const path = terrainPath(w3.workspace.files().map((f) => f.path));
    if (!path) return undefined;
    const bytes = await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) });
    return tilesetOfW3e(bytes);
  } catch { return undefined; }
}

/** The tileset letter in a w3e's header (byte 8, after "W3E!" and the version); undefined when it isn't a w3e or the
 *  byte isn't a letter. */
export function tilesetOfW3e(bytes: Uint8Array): string | undefined {
  if (bytes.length < 13 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "W3E!") return undefined;
  const c = String.fromCharCode(bytes[8]);
  return /^[A-Za-z]$/.test(c) ? c : undefined;
}
