// What a drop from the operating system's file manager holds: files and folders as the webview hands them over (File
// objects and, for folders, file system entries), flattened to paths below the drop target. The webview gives no
// disk path (Tauri's drag-drop events would, but they switch off the page's own drag and drop on Windows, which the
// Explorer's rows use), so the bytes are read from the File. Where the window takes drops itself (Linux), the paths
// come as `DropItem`s instead.

import { joinPath } from "../../lib/paths";

export interface Dropped {
  /** The path below the target, `/`-separated; a folder's files start with its name. */
  rel: string;
  /** Null for a folder (empty ones are kept). */
  file: File | null;
  /** The file's full path on disk, when the drop came as paths (Tauri's drag-drop event): copied by the backend. */
  from?: string;
}

/** What `drop_expand` answers for one dropped path (scoped.rs DropItem). */
export interface DropItem {
  path: string;
  name: string;
  dir: boolean;
  /** Below the path, `/`-separated; a folder ends in `/`. */
  entries: string[];
}

/** The drop given as paths flattened like `takeDropped`'s: a folder's own name first, then what is in it. */
export function droppedFromPaths(items: DropItem[]): Dropped[] {
  const out: Dropped[] = [];
  for (const item of items) {
    if (!item.name || /[\\/]/.test(item.name) || item.name === "." || item.name === "..") throw new Error(`"${item.name}" isn't a name that can be copied.`);
    if (!item.dir) { out.push({ rel: item.name, file: null, from: item.path }); continue; }
    out.push({ rel: item.name, file: null });
    for (const e of item.entries) {
      const folder = e.endsWith("/");
      const rel = folder ? e.slice(0, -1) : e;
      out.push({ rel: `${item.name}/${rel}`, file: null, ...(folder ? {} : { from: joinPath(item.path, rel) }) });
    }
  }
  return out;
}

/** A point of Tauri's drag-drop event (physical pixels) as the page's (CSS pixels). */
export const cssPoint = (p: { x: number; y: number }, dpr: number) => ({ x: p.x / (dpr || 1), y: p.y / (dpr || 1) });

/** Whether a drag's types (DataTransfer.types) are files from the file manager: "Files" (WebView2), or "text/uri-list"
 *  (WebKitGTK: files dragged in from outside the window show only as their URIs; the window takes the drop and Tauri's
 *  drag-drop event brings the paths). The page must accept such a drag over a folder, or WebKitGTK refuses it at the
 *  window and the drop never happens. */
export const osDragTypes = (types: readonly string[] | null | undefined): boolean =>
  !!types && (types.includes("Files") || types.includes("text/uri-list"));

/** The paths of Tauri's drag-drop event that are files on disk: a link dragged from a browser comes as its URI. */
export const diskPaths = (paths: readonly string[]): string[] => paths.filter((p) => !!p && !/^[a-z][a-z0-9+.-]*:\/\//i.test(p));

/** Whether a drag of the Explorer's own rows copies: Ctrl (Alt on a Mac) held, or the drop effect the system chose is
 *  "copy". WebKitGTK gives a drag event no modifier keys but the drop effect follows them, when the page didn't set it. */
export function copyingDrag(e: { ctrlKey: boolean; altKey: boolean; dataTransfer?: { dropEffect?: string } | null }, mac: boolean): boolean {
  return (mac ? e.altKey : e.ctrlKey) || e.dataTransfer?.dropEffect === "copy";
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
