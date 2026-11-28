// What a drop from the operating system's file manager holds: files and folders as the webview hands them over (File
// objects and, for folders, file system entries), flattened to paths below the drop target. The webview gives no
// disk path (Tauri's drag-drop events would, but they switch off the page's own drag and drop on Windows, which the
// Explorer's rows use), so the bytes are read from the File.

export interface Dropped {
  /** The path below the target, `/`-separated; a folder's files start with its name. */
  rel: string;
  /** Null for a folder (empty ones are kept). */
  file: File | null;
}

/** The slice of the file system entry API used here (lib.dom's types are deprecated and partial). */
export interface DropEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?(ok: (f: File) => void, err: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (e: DropEntry[]) => void, err: (e: unknown) => void): void };
}

const readAll = (entry: DropEntry): Promise<DropEntry[]> => new Promise((resolve, reject) => {
  const reader = entry.createReader!();
  const all: DropEntry[] = [];
  const next = () => reader.readEntries((batch) => { if (!batch.length) resolve(all); else { all.push(...batch); next(); } }, reject);
  next();
});

/** Walks an entry (a folder is read to its end: readEntries gives it in batches). Names that can't be a project path
 *  part are refused. */
export async function walkEntry(entry: DropEntry, base = "", out: Dropped[] = []): Promise<Dropped[]> {
  if (!entry.name || /[\\/]/.test(entry.name) || entry.name === "." || entry.name === "..") throw new Error(`"${entry.name}" isn't a name that can be copied.`);
  const rel = base ? `${base}/${entry.name}` : entry.name;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, err) => entry.file!(ok, err));
    out.push({ rel, file });
  } else if (entry.isDirectory && entry.createReader) {
    out.push({ rel, file: null });
    for (const child of await readAll(entry)) await walkEntry(child, rel, out);
  }
  return out;
}

/** The drop's contents. The entries are taken at once (they are gone after the event); then read. */
export function takeDropped(dt: DataTransfer): Promise<Dropped[]> {
  const taken: { entry: DropEntry | null; file: File | null }[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    taken.push({ entry: (item as unknown as { webkitGetAsEntry?(): DropEntry | null }).webkitGetAsEntry?.() ?? null, file: item.getAsFile() });
  }
  if (!taken.length) for (const file of Array.from(dt.files ?? [])) taken.push({ entry: null, file });
  return (async () => {
    const out: Dropped[] = [];
    for (const { entry, file } of taken) {
      if (entry) {
        // A file whose entry can't be read (a File made by the page: WebKit says "Path does not exist") is still the
        // File the item gives.
        try { await walkEntry(entry, "", out); } catch (e) { if (!entry.isFile || !file) throw e; out.push({ rel: file.name, file }); }
      } else if (file) out.push({ rel: file.name, file });
    }
    return out;
  })();
}
