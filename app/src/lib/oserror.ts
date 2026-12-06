// What the backend's file errors say. Rust's io::Error text ends in "(os error N)" whatever the
// system language, so the number is what to go by, not the words.

/** Whether a failed file operation says the file is not there: Windows error 2 (file) or 3 (path),
 *  as an Error or as the plain string a backend call rejects with. Nothing else is "not there": a
 *  file locked by another program (32, 33) or a bad name (123, 267) is there and must not be taken
 *  for gone. */
/** The words of an error, for showing it: an Error's message, or the plain string a backend call rejects with
 *  (`(e as Error).message` on that string is undefined). */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return String(e);
}

export function isNotFoundError(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return /os error (2|3)(?!\d)/.test(text);
}

/** The promise's value, or null when it fails because the file is not there. Any other failure (a file that is there but
 *  can't be read: locked, no access, broken) is rethrown: it must not be taken for a missing file. */
export async function orNullIfMissing<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (isNotFoundError(e)) return null;
    throw e;
  }
}
