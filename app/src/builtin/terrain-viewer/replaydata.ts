// What a replay read by the backend (w3proj::replay) looks like on the page, and the two small helpers on it: no DOM here,
// so the headless host (`w3proj replay <folder>`) and the terrain view (replaylayer.ts) share it.


export interface ReplayOrder { timeMs: number; player: number; kind: string; orderId: number; unit?: string; x: number; y: number; onObject: boolean; selection: number }
export interface ReplayPlayer { id: number; name: string; slot: number; team: number; color: number; race: string; computer: boolean; observer: boolean; clan?: string; actions: number; orders: number; leftMs?: number }
export interface ReplayData {
  version: number; build: number; multiplayer: boolean; lengthMs: number; gameName: string; mapPath: string; creator: string;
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
