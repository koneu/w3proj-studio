// What a replay read by the backend (w3proj::replay) looks like on the page, and the two small helpers on it: no DOM here,
// so the headless host (`w3proj replay <folder>`) and the terrain view (replaylayer.ts) share it.


export interface ReplayOrder { timeMs: number; player: number; kind: string; orderId: number; unit?: string; x: number; y: number; onObject: boolean; selection: number }
export interface ReplayPlayer { id: number; name: string; slot: number; team: number; color: number; race: string; computer: boolean; observer: boolean; clan?: string; actions: number; orders: number; leftMs?: number }
export interface ReplayData {
  version: number; build: number; multiplayer: boolean; lengthMs: number; gameName: string; mapPath: string; creator: string;
  /** The SHA-1 of the map file (lower-case hex) when the replay's settings hold it (the current game's do). */
  mapSha1?: string;
  players: ReplayPlayer[]; orders: ReplayOrder[];
  chat: { timeMs: number; player: number; to: string; text: string }[];
  coverage: { dataBytes: number; parsedBytes: number; unparsedBytes: number; cutBlocks: number; wholeBlocks: number; unknownActions: Record<string, number>; trustedMs: number; stopped?: string };
  warnings: string[];
}

/** A time as m:ss (h:mm:ss past an hour), as `w3proj replay` prints it. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0"), ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
}

/** The map file's name in a path of either slash, lower case and without .w3x/.w3m: what a replay's map path and the
 *  project's map are compared by (the folders differ: the game saw the map where it was tested). */
export function mapKey(path: string | undefined | null): string {
  const name = (path ?? "").split(/[\\/]/).pop() ?? "";
  return name.replace(/\.w3[xm]$/i, "").toLowerCase();
}

/** The replay file extensions: the game's (.w3g) and the NetEase platform's (.nwg, the same layout). */
export const REPLAY_EXTENSIONS = ["w3g", "nwg"];

/** The MD5 a map path names its file by (`Maps/dz/rpg/<32 hex digits>.w3x`, as a NetEase replay's does), lower case;
 *  "" for any other name. As w3proj::replay::map_name_md5. */
export function mapNameMd5(path: string | undefined | null): string {
  const key = mapKey(path);
  return /^[0-9a-f]{32}$/.test(key) ? key : "";
}

/** What a replay is matched to the open map by: the project's map name (mapKey) and the hashes of its packed map files
 *  that are there (the release output, the test copy). */
export interface MapIdentity { name: string; md5: string[]; sha1: string[] }

/** How a replay was recognised as of the map: its map file name ("name"; also a replay or a map of no name at all), the
 *  map file's MD5 as its name ("md5", a NetEase replay), the map file's SHA-1 in its settings ("sha1"); null: not. */
export type MapMatch = "name" | "md5" | "sha1" | null;

export function mapMatch(r: Pick<ReplayData, "mapPath" | "mapSha1">, map: MapIdentity | string): MapMatch {
  const id = typeof map === "string" ? { name: map, md5: [], sha1: [] } : map;
  const theirs = mapKey(r.mapPath), ours = mapKey(id.name);
  if (!theirs || !ours || theirs === ours) return "name";
  const md5 = mapNameMd5(r.mapPath);
  if (md5 && id.md5.some((h) => h.toLowerCase() === md5)) return "md5";
  const sha1 = r.mapSha1?.toLowerCase();
  if (sha1 && id.sha1.some((h) => h.toLowerCase() === sha1)) return "sha1";
  return null;
}
