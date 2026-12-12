// File system paths in the system's own form. The backend hands out roots as the system writes them:
// `C:\…` or `\\server\…` on Windows, `/…` on Linux. A path inside a project (or inside a map) is written
// with `/` and joined onto a root here, never with a hand-written `\`: on Linux a backslash is an ordinary
// character in a file name, so `/home/u/a\map\x` is one oddly named file next to the project, not a file in it.
//
// Paths inside a map archive or the game's storage (`Units\Human\…`) are not file system paths; they keep
// their backslashes and don't go through here.

/** A Windows path: a drive (`C:`) or a network share (`\\server`). Anything else is a POSIX path. */
export const isWindowsPath = (p: string) => /^[a-z]:/i.test(p) || p.startsWith("\\\\");

/** The separator of the root's system. */
export const separatorOf = (root: string) => (isWindowsPath(root) ? "\\" : "/");

/** A path below a root, in the root's system. The parts may hold `/` or `\`; empty parts are left out. */
export function joinPath(root: string, ...parts: string[]): string {
  const sep = separatorOf(root);
  const base = root.length > 1 ? root.replace(/[\\/]+$/, "") : root;
  const rest = parts.flatMap((p) => p.split(/[\\/]+/)).filter(Boolean);
  if (!rest.length) return base;
  return base.endsWith(sep) ? base + rest.join(sep) : `${base}${sep}${rest.join(sep)}`;
}

/** Where Test Map packs the test copy with the recorder: build/test/ under the project, under the release output's
 *  file name (a replay of the test game then names the map as a release's would), never the release output itself.
 *  Here, not in map-project, because the replay folder report (terrain viewer) hashes it too. */
export function testCopyPath(root: string, defaultOutput: string): string {
  const name = defaultOutput.split(/[\\/]/).pop() || "map.w3x";
  return joinPath(root, "build", "test", name);
}

/** The key a project file is known by (the file list, own writes, open tabs): its project path with `/`, lower
 *  case only where the file system doesn't tell case apart. That follows the project's root: a Windows root
 *  (`C:\…`, `\\server\…`) is case-insensitive, a POSIX one is not, so on Linux `map/A.txt` and `map/a.txt` are
 *  two files with two keys, and a write to one is never taken for the other. (Names inside a map archive stay
 *  case-insensitive, as the game has them; packing refuses two that differ only in case.) */
export function fileKey(path: string, root: string): string {
  const p = path.replace(/\\/g, "/");
  return isWindowsPath(root) ? p.toLowerCase() : p;
}

/** The file name of a path a tab or a message names (a project path, a full path, `game:War3.w3mod:…`): after the
 *  last `/` or `:`, and for a Windows path (`C:\…`, `\\server\…`) after the last `\` too. Elsewhere a `\` is part of
 *  the name (Linux). */
export function baseName(path: string): string {
  return path.split(isWindowsPath(path) ? /[\\/:]/ : /[/:]/).pop() ?? path;
}

/** Whether the app runs on Windows (the webview says so in its user agent). */
export const onWindows = () => typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent ?? "");

/** Whether a path is a full file system path, for a path with no project root to compare with (a folder the
 *  user or an AI client gave, a saved tab): `C:\…` or `\\server\…`, and off Windows also `/…`. On Windows a
 *  leading `/` means the current drive's root, which isn't a full path. Project paths never start with `/`. */
export const isFullPath = (p: string, windows = onWindows()) => /^(?:[a-z]:[\\/]|\\\\)/i.test(p) || (!windows && p.startsWith("/"));

/** A program of the game (`World Editor.exe`, `Warcraft III.exe`): the path set for it if there is one, else the
 *  one in the game's folder. With the default game folder this is the old default path on Windows; on Linux it
 *  follows the folder chosen for the game (in a Steam prefix, started through Proton by the backend). */
export function gameProgram(own: unknown, installDir: string, file: string): string {
  return typeof own === "string" && own.trim() ? own : joinPath(installDir, "_retail_", "x86_64", file);
}

/** Whether a path is already a full path in the root's system, rather than one inside the project. */
export function isAbsolutePath(p: string, root: string): boolean {
  if (/^[a-z]:[\\/]/i.test(p) || p.startsWith("\\\\")) return true;
  return !isWindowsPath(root) && p.startsWith("/");
}
