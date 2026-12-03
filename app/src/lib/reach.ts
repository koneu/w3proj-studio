// Files outside the open project that Studio remembers from an earlier session (a .wai's test map and AI scripts, an
// editor tab of a file opened by full path). The backend's file commands reach such a file only once the user has
// picked it in this session (src-tauri/src/scope.rs), so a remembered path is asked for again instead of failing.

/** The backend's refusal of a path outside what it let in (scope.rs `Scope::check`). */
const OUTSIDE = /is outside the open project and the files picked in Studio/;

export function isOutsideScope(e: unknown): boolean {
  return OUTSIDE.test(e instanceof Error ? e.message : String(e));
}

/** What the user is told when a remembered file has to be picked again (`pickAgain`'s question). */
export function pickAgainMessage(path: string): string {
  return `${path} was picked in an earlier session. Studio reads a file outside the open project only once it is picked in this session: pick it again to go on.`;
}

/** Reads `path`; when the backend refuses it as out of reach, asks for it again (`pickAgain`: the path picked, null when
 *  cancelled) and reads what was picked, which the pick brought within reach. Any other failure is thrown as it is. */
export async function readReachable<T>(path: string, read: (path: string) => Promise<T>, pickAgain: (path: string) => Promise<string | null>): Promise<{ path: string; value: T }> {
  try {
    return { path, value: await read(path) };
  } catch (e) {
    if (!isOutsideScope(e)) throw e;
    const again = await pickAgain(path);
    if (!again) throw new Error(`${path} was picked in an earlier session and wasn't picked again, so Studio can't read it (it reads a file outside the open project only once it is picked in this session).`);
    return { path: again, value: await read(again) };
  }
}

/** Whether two full paths name the same file as written (separators and, on Windows, case aside). */
export function samePath(a: string, b: string): boolean {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(a);
  const norm = (p: string) => (windows ? p.replace(/\//g, "\\").toLowerCase() : p);
  return norm(a) === norm(b);
}
