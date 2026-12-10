// Recordings of a test game (docs/formats/test-recording.md): what Test Map's recorder (script/recorder.ts) writes into
// the game's CustomMapData through the Preload natives, read back for the terrain view's Replay layer. The names and
// lines are made here and there from the same constants. The files come from the game's folder, where anything can
// be: every line is checked, sizes and counts are capped, and what isn't a record of this format is passed over.

/** The format's version, the second word of each file's first record. */
export const RECORDING_VERSION = 1;
/** The folder under CustomMapData the recorder writes into. */
export const RECORDING_FOLDER = "w3proj-studio";
/** The most chunk files of one run the recorder writes and the reader takes. */
export const MAX_CHUNKS = 10_000;
/** The lines after which the recorder closes a chunk: about 100 KB, under the reader's cap of a file. */
export const CHUNK_LINES = 2_000;
/** The longest record line the recorder writes is well under this; the reader passes over longer ones. */
export const MAX_RECORD = 200;
/** The most bytes of one run the reader takes (the files' sizes as listed). */
export const MAX_RUN_BYTES = 64 << 20;
/** A chunk older than the run's first by more than this is an earlier game's (the same test copy played again). */
const STALE_MS = 2_000;

/** The map's part of a recording's file names: the map file's name without folder and .w3x/.w3m, lower case, other
 *  characters than a-z, 0-9 and _ as _, at most 40 characters ("map" when nothing is left). */
export function recordingKey(mapPath: string | null | undefined): string {
  const name = (mapPath ?? "").split(/[\\/]/).pop() ?? "";
  const key = name.replace(/\.w3[xm]$/i, "").toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40);
  return key || "map";
}

/** A run's id: the time the test copy was made, in base 36 (each Test Map makes a new one). */
export const recordingRun = (now: number) => Math.max(0, Math.floor(now)).toString(36);

/** A chunk file's name in its folder. */
export const chunkName = (key: string, run: string, chunk: number) => `${key}-${run}-${chunk}.txt`;

export interface RecPoint { t: number; x: number; y: number; owner: number }
export interface RecDeath { t: number; unit: number; owner: number; type: number; killer: number; x: number; y: number }
/** One unit's recorded positions, in time order; a unit whose type changes (or whose number the game gives a new unit
 *  after a death) starts another track. */
export interface RecTrack { unit: number; type: number; points: RecPoint[]; death?: RecDeath }
export interface Recording {
  key: string; run: string;
  /** The recorder's tick, from the files' first records. */
  intervalMs: number;
  /** The last record's time. */
  endMs: number;
  /** Player colour per player number (0-based), from the last colour record; missing ones are the player's number. */
  colors: number[];
  tracks: RecTrack[];
  deaths: RecDeath[];
  /** Chunk files read. */
  chunks: number;
  /** Record lines that weren't one of this format's (or out of range), passed over. */
  skipped: number;
  /** Why fewer chunks were read than there are, if so. */
  stopped?: string;
}

/** What a listing of the recordings folder gives per file (the backend's recordings_list). */
export interface ListedFile { name: string; mtimeMs: number; size: number }

/** The newest run of the map `key` in a folder's listing and its chunk files in order: chunk 0, 1, … as long as each
 *  is there and isn't older than chunk 0 (a chunk of an earlier game of the same test copy that went on longer is
 *  left over: its time tells it). Null when the map has no run there. Capped at MAX_CHUNKS files and MAX_RUN_BYTES. */
export function newestRun(files: readonly ListedFile[], key: string): { run: string; files: ListedFile[]; stopped?: string } | null {
  const pattern = /^(.+)-([0-9a-z]{1,12})-(\d{1,5})\.txt$/i;
  const runs = new Map<string, Map<number, ListedFile>>();
  for (const f of files) {
    const m = pattern.exec(f.name);
    if (!m || m[1].toLowerCase() !== key) continue;
    const run = m[2].toLowerCase(), n = Number(m[3]);
    if (String(n) !== m[3]) continue;
    let chunks = runs.get(run);
    if (!chunks) runs.set(run, chunks = new Map());
    chunks.set(n, f);
  }
  let best: { run: string; first: ListedFile } | null = null;
  for (const [run, chunks] of runs) {
    const first = chunks.get(0);
    if (!first) continue;
    if (!best || first.mtimeMs > best.first.mtimeMs || (first.mtimeMs === best.first.mtimeMs && parseInt(run, 36) > parseInt(best.run, 36))) best = { run, first };
  }
  if (!best) return null;
  const chunks = runs.get(best.run)!;
  const out: ListedFile[] = [];
  let bytes = 0, stopped: string | undefined;
  for (let n = 0; ; n++) {
    const f = chunks.get(n);
    if (!f || f.mtimeMs < best.first.mtimeMs - STALE_MS) break;
    if (out.length >= MAX_CHUNKS) { stopped = `more than ${MAX_CHUNKS} chunk files`; break; }
    if (bytes + f.size > MAX_RUN_BYTES) { stopped = `more than ${MAX_RUN_BYTES >> 20} MB`; break; }
    bytes += f.size;
    out.push(f);
  }
  return { run: best.run, files: out, ...(stopped ? { stopped } : {}) };
}

/** The strings of a Preload file's `call Preload( "…" )` lines, in order; every other line (the function around them,
 *  PreloadStart, PreloadEnd, anything else) is passed over. At most `max` strings. */
export function preloadStrings(text: string, max = CHUNK_LINES * 4): string[] {
  const out: string[] = [];
  const line = /^[ \t]*call[ \t]+Preload[ \t]*\([ \t]*"([^"\r\n]*)"[ \t]*\)[ \t]*$/;
  for (let at = 0; at < text.length && out.length < max;) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    // A line far longer than any record isn't looked into.
    if (end - at <= MAX_RECORD + 40) {
      const m = line.exec(text.slice(at, end).replace(/\r$/, ""));
      if (m) out.push(m[1]);
    }
    at = end + 1;
  }
  return out;
}

const INT = /^-?\d{1,11}$/;
const int = (s: string | undefined) => (s !== undefined && INT.test(s) ? Number(s) : NaN);
/** Game coordinates beyond any map's (a map is at most 480 tiles of 128 across, centred near 0). */
const COORD = 1 << 20;

interface ChunkRead { header: { chunk: number; intervalMs: number } | null; colors: number[] | null; points: { t: number; unit: number; owner: number; type: number; x: number; y: number }[]; deaths: RecDeath[]; skipped: number }

/** One chunk file's records. Its header must name `key`, `run` and `chunk`, else the file counts as none (null). */
export function readChunk(text: string, key: string, run: string, chunk: number): ChunkRead | null {
  const strings = preloadStrings(text);
  const out: ChunkRead = { header: null, colors: null, points: [], deaths: [], skipped: 0 };
  for (const s of strings) {
    if (s.length > MAX_RECORD) { out.skipped++; continue; }
    const w = s.split(" ");
    if (w[0] === "w3ps") {
      if (out.header || int(w[1]) !== RECORDING_VERSION || w[2] !== key || w[3] !== run || int(w[4]) !== chunk) return null;
      const interval = int(w[5]);
      out.header = { chunk, intervalMs: interval > 0 && interval <= 3_600_000 ? interval : 0 };
      continue;
    }
    if (!out.header) { out.skipped++; continue; }
    if (w[0] === "c") {
      const cols = w.slice(1).map(int);
      if (cols.length > 0 && cols.length <= 32 && cols.every((c) => c >= 0 && c < 32)) out.colors = cols; else out.skipped++;
    } else if (w[0] === "p" && w.length === 7) {
      const [t, unit, owner, type, x, y] = w.slice(1).map(int);
      if (t >= 0 && unit > 0 && owner >= 0 && owner < 32 && Number.isFinite(type) && Math.abs(x) < COORD && Math.abs(y) < COORD) out.points.push({ t, unit, owner, type, x, y });
      else out.skipped++;
    } else if (w[0] === "d" && w.length === 8) {
      const [t, unit, owner, type, killer, x, y] = w.slice(1).map(int);
      if (t >= 0 && unit > 0 && owner >= 0 && owner < 32 && Number.isFinite(type) && killer >= 0 && Math.abs(x) < COORD && Math.abs(y) < COORD) out.deaths.push({ t, unit, owner, type, killer, x, y });
      else out.skipped++;
    } else out.skipped++;
  }
  return out.header ? out : null;
}

/** The run's chunks (texts in chunk order, from 0) as tracks and deaths. A chunk whose header isn't its own ends the
 *  run there (`stopped`). */
export function readRecording(texts: readonly string[], key: string, run: string): Recording {
  const rec: Recording = { key, run, intervalMs: 0, endMs: 0, colors: [], tracks: [], deaths: [], chunks: 0, skipped: 0 };
  const current = new Map<number, RecTrack>();
  for (let n = 0; n < texts.length; n++) {
    const c = readChunk(texts[n], key, run, n);
    if (!c) { rec.stopped = `chunk ${n} isn't this recording's`; break; }
    rec.chunks++;
    rec.skipped += c.skipped;
    if (!rec.intervalMs) rec.intervalMs = c.header!.intervalMs;
    if (c.colors) rec.colors = c.colors;
    // Points and deaths of one chunk in time order (a death between two ticks lands between their points).
    const events = [...c.points.map((p) => ({ t: p.t, p, d: null as RecDeath | null })), ...c.deaths.map((d) => ({ t: d.t, p: null, d }))].sort((a, b) => a.t - b.t);
    for (const e of events) {
      rec.endMs = Math.max(rec.endMs, e.t);
      if (e.p) {
        const p = e.p;
        let track = current.get(p.unit);
        if (!track || track.type !== p.type || track.death) {
          track = { unit: p.unit, type: p.type, points: [] };
          current.set(p.unit, track);
          rec.tracks.push(track);
        }
        track.points.push({ t: p.t, x: p.x, y: p.y, owner: p.owner });
      } else {
        const d = e.d!;
        let track = current.get(d.unit);
        if (!track || track.type !== d.type || track.death) {
          // Made and killed between two ticks: its death is all there is of it.
          track = { unit: d.unit, type: d.type, points: [] };
          current.set(d.unit, track);
          rec.tracks.push(track);
        }
        track.points.push({ t: d.t, x: d.x, y: d.y, owner: d.owner });
        track.death = d;
        rec.deaths.push(d);
      }
    }
  }
  return rec;
}

/** A unit type's number as its four-character id (`hfoo`), as the game's integer of it holds. */
export function typeText(type: number): string {
  if (!Number.isInteger(type) || type <= 0 || type > 0xffffffff) return String(type);
  const s = String.fromCharCode((type >>> 24) & 255, (type >>> 16) & 255, (type >>> 8) & 255, type & 255);
  return /^[\x20-\x7e]{4}$/.test(s) ? s : String(type);
}
