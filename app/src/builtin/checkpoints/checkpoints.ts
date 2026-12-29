// Checkpoints are packed maps named after the time they were made ("My Map 2026-11-05 10-30-00+0100.w3x"
// in build/checkpoints). Nothing else records them: the names are the list. The time is the local one with its offset
// from UTC: without it, an hour comes twice when the clocks go back. Older versions wrote none: read as local time.

import type { FileInfo } from "../../extensions/api";

const two = (n: number) => String(n).padStart(2, "0");
const STAMP = /(\d{4})-(\d\d)-(\d\d) (\d\d)-(\d\d)-(\d\d)(?:([+-])(\d\d)([0-5]\d))?\.\w+$/;

/** File name of a checkpoint of `output` (the project's packed map) made at `at`. */
export function checkpointName(output: string, at: Date): string {
  const file = output.split(/[\\/]/).pop() ?? "map.w3x";
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file, ext = dot > 0 ? file.slice(dot) : ".w3x";
  const offset = -at.getTimezoneOffset(), minutes = Math.abs(offset);
  const zone = `${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}${two(minutes % 60)}`;
  return `${stem} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}${zone}${ext}`;
}

/** When a checkpoint was made (ms), null for other files. */
export function checkpointTime(name: string): number | null {
  const m = STAMP.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (m[7]) {
    const zh = Number(m[8]), at = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
    const real = at.getUTCMonth() === mo - 1 && at.getUTCDate() === d && at.getUTCHours() === h && at.getUTCMinutes() === mi && at.getUTCSeconds() === s;
    return real && zh <= 14 ? at.getTime() - (m[7] === "-" ? -1 : 1) * (zh * 60 + Number(m[9])) * 60_000 : null;
  }
  const at = new Date(y, mo - 1, d, h, mi, s);
  // Date rolls 2026-13-45 over to a later day: such a stamp isn't one.
  return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === d && at.getHours() === h && at.getMinutes() === mi && at.getSeconds() === s ? at.getTime() : null;
}

/** The checkpoints among `names` (paths below build/checkpoints, `/` between folders), newest first. Only files
 *  directly in the folder are checkpoints here: what is in a folder below (recovered/: strays an older version left)
 *  is `recoveredOf`; `toPrune` counts both. */
export function newestFirst(names: string[]): { name: string; time: number }[] {
  return names.flatMap((name) => {
    if (/[\\/]/.test(name)) return [];
    const time = checkpointTime(name);
    return time === null ? [] : [{ name, time }];
  }).sort((a, b) => b.time - a.time);
}

/** The folder below build/checkpoints that stray checkpoints of an older version were moved to (src-tauri strays.rs). */
export const RECOVERED = "recovered";

/** The recovered checkpoints among `names` (files directly in recovered/, as `names` has them), with the time their
 *  name carries, null when it carries none (a stray may be named anything): the caller falls back to the file's
 *  last write. newestFirst doesn't list them; toPrune counts them with the others. */
export function recoveredOf(names: string[]): { name: string; time: number | null }[] {
  return names.flatMap((name) => {
    const parts = name.split(/[\\/]/);
    if (parts.length !== 2 || parts[0] !== RECOVERED || !parts[1]) return [];
    return [{ name, time: checkpointTime(parts[1]) }];
  });
}

/** The checkpoints to delete so that `keep` remain, oldest first. Recovered ones (strays an older version left, in
 *  recovered/) count like the others; `strayTime` gives a recovered one's time when its name carries none (the file's
 *  last write), and one without any time is the oldest. `protect`: names that are never returned (a checkpoint being
 *  restored), though they still count toward `keep`. */
export function toPrune(names: string[], keep: number, strayTime: (name: string) => number | null = () => null, protect: ReadonlySet<string> = new Set()): string[] {
  const all = [
    ...newestFirst(names),
    ...recoveredOf(names).map((c) => ({ name: c.name, time: c.time ?? strayTime(c.name) ?? 0 })),
  ].sort((a, b) => b.time - a.time);
  return all.slice(Math.max(1, keep)).map((c) => c.name).filter((n) => !protect.has(n)).reverse();
}

/** What a checkpoint holds of the project's files: path -> a fingerprint (size and hash) of its contents. */
export type Manifest = Record<string, string>;

export interface Changes { added: string[]; changed: string[]; removed: string[] }

/** The files that differ between two manifests: `added` are in `after` only, `removed` in `before` only. Sorted. */
export function changesBetween(before: Manifest, after: Manifest): Changes {
  const out: Changes = { added: [], changed: [], removed: [] };
  for (const [path, print] of Object.entries(after)) {
    if (!(path in before)) out.added.push(path);
    else if (before[path] !== print) out.changed.push(path);
  }
  for (const path of Object.keys(before)) if (!(path in after)) out.removed.push(path);
  for (const list of Object.values(out)) list.sort();
  return out;
}

/** "2 changed, 1 added, 3 removed", or "no changes". */
export function changeSummary(c: Changes): string {
  const parts = ([["changed", c.changed], ["added", c.added], ["removed", c.removed]] as const).filter(([, l]) => l.length).map(([w, l]) => `${l.length} ${w}`);
  return parts.length ? parts.join(", ") : "no changes";
}

/** Whether a project file is part of what a checkpoint holds: the map's files (map/) and a campaign's maps (maps/). */
export const inCheckpoint = (path: string): boolean => /^maps?\//.test(path);

/** A fingerprint of a file from its stamp (`fs_stat_hashed`). Without a hash (unreadable) the time stands in. */
export const fingerprint = (s: { size: number; modified: number; hash?: string | null }): string => `${s.size}:${s.hash ?? `t${s.modified}`}`;

export type CheckpointState = "due" | "unchanged" | "wait" | "too large";

/** Whether an automatic checkpoint is due: something changed since the last one, and the last one
 *  is `interval` old. The first one comes at once, so the state a session starts from is kept. */
export function checkpointState(files: FileInfo[], newest: number | null, now: number, interval: number, maxBytes: number): CheckpointState {
  if (files.reduce((n, f) => n + f.size, 0) > maxBytes) return "too large";
  if (newest === null) return files.length ? "due" : "unchanged";
  if (!files.some((f) => f.modified > newest)) return "unchanged";
  return now - newest >= interval ? "due" : "wait";
}

/** What a packed map can't hold but belongs to the map's state: the project's `.w3proj/` (pathing overrides, formats,
 *  settings...) and `unnamed/`, also a campaign chapter's (`maps/<chapter>/`). A checkpoint keeps them beside the pack, in
 *  a folder named `<checkpoint><EXTRA>` with the same relative paths, and a `COMPLETE` file written last. */
export const EXTRA = ".extra";
export const COMPLETE = ".complete";
/** `.w3proj/` content that is no state of the map: caches that are rebuilt, backups a restore must not take away, and the user's own extensions. */
const NOT_STATE = /^\.w3proj\/(derived|replaced-scripts|extensions)(\/|$)/;

/** Whether a path of the project (relative, `/`) is kept with a checkpoint. */
export function isExtra(path: string): boolean {
  const own = path.replace(/^maps\/[^/]+\//, "");
  return (/^\.w3proj\/./.test(own) && !NOT_STATE.test(own)) || /^unnamed\/./.test(own);
}

/** The files of checkpoint `name` kept beside it (relative to the project, from the folder listing `names`), and whether
 *  it is complete. An older checkpoint has none, and isn't complete: it says nothing about what was there. */
export function extrasOf(names: string[], name: string): { files: string[]; complete: boolean } {
  const prefix = `${name}${EXTRA}/`;
  const inside = names.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length));
  return { files: inside.filter(isExtra), complete: inside.includes(COMPLETE) };
}
