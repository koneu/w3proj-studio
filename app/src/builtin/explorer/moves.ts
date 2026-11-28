// What dropping files and folders on a folder does, or why it can't be done.

/** What the project can't work without at its place. */
const FIXED = new Set(["map", "w3proj.toml"]);

export interface MovePlan { moves: [from: string, to: string][]; problem: string | null }

/** `paths`: project paths; `folder`: the target ("" is the project's top); `exists`: whether a
 *  project path is taken (any case). Files inside a selected folder go with it. */
export function planMoves(paths: string[], folder: string, exists: (path: string) => boolean): MovePlan {
  const inside = (p: string, dir: string) => p.toLowerCase().startsWith(`${dir.toLowerCase()}/`);
  const roots = paths.filter((p) => !paths.some((q) => q !== p && inside(p, q)));
  const moves: [string, string][] = [];
  const targets = new Set<string>();
  for (const from of roots) {
    if (FIXED.has(from.toLowerCase())) return { moves: [], problem: `${from} has to stay where it is.` };
    if (from.toLowerCase() === folder.toLowerCase() || inside(folder, from)) return { moves: [], problem: `${from} can't be moved into itself.` };
    const name = from.slice(from.lastIndexOf("/") + 1);
    const to = folder ? `${folder}/${name}` : name;
    if (to.toLowerCase() === from.toLowerCase()) continue;
    if (exists(to) || targets.has(to.toLowerCase())) return { moves: [], problem: `${to} already exists.` };
    targets.add(to.toLowerCase());
    moves.push([from, to]);
  }
  return { moves, problem: null };
}

/** Asks the disk about each target of a plan, as the file list may be behind it (a file written outside Studio, or
 *  right after an open): the problem to show, or null when none is taken. `exists` rejecting means it can't be told,
 *  which isn't "free". */
export async function takenOnDisk(moves: readonly (readonly [from: string, to: string])[], exists: (path: string) => Promise<boolean>): Promise<string | null> {
  for (const [, to] of moves) {
    let taken: boolean;
    try {
      taken = await exists(to);
    } catch (e) {
      return `${to} can't be checked: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (taken) return `${to} already exists.`;
  }
  return null;
}

/** VS Code's name for a copy beside its original: "a copy.txt", then "a copy 2.txt" (a folder: "docs copy"). A dot at
 *  the start of a name isn't an extension. `taken`: whether a name is in use (any case). */
export function copyName(name: string, taken: (name: string) => boolean, isDir = false): string {
  const dot = isDir ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; ; n++) {
    const candidate = `${stem} copy${n > 1 ? ` ${n}` : ""}${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** What copying `paths` (project paths) into `folder` makes: [from, to] pairs. A name in use (on disk or by another
 *  copy of this plan) gets VS Code's "copy" name, so nothing is written over. `dirs`: which paths are folders. */
export function planCopies(paths: string[], folder: string, exists: (path: string) => boolean, dirs: (path: string) => boolean = () => false): MovePlan {
  const inside = (p: string, dir: string) => p.toLowerCase().startsWith(`${dir.toLowerCase()}/`);
  const roots = paths.filter((p) => !paths.some((q) => q !== p && inside(p, q)));
  const copies: [string, string][] = [];
  const used = new Set<string>();
  for (const from of roots) {
    if (FIXED.has(from.toLowerCase())) return { moves: [], problem: `${from} can't be copied.` };
    if (from.toLowerCase() === folder.toLowerCase() || inside(folder, from)) return { moves: [], problem: `${from} can't be copied into itself.` };
    const name = from.slice(from.lastIndexOf("/") + 1);
    const at = (n: string) => (folder ? `${folder}/${n}` : n);
    const taken = (n: string) => exists(at(n)) || used.has(at(n).toLowerCase());
    const to = at(taken(name) ? copyName(name, taken, dirs(from)) : name);
    used.add(to.toLowerCase());
    copies.push([from, to]);
  }
  return { moves: copies, problem: null };
}

/** The project path each name dropped from outside gets in `folder`: its own name, or the "copy" name when taken. */
export function planDrops(names: string[], folder: string, exists: (path: string) => boolean): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const at = (n: string) => (folder ? `${folder}/${n}` : n);
    const taken = (n: string) => exists(at(n)) || used.has(at(n).toLowerCase());
    const to = at(taken(name) ? copyName(name, taken) : name);
    used.add(to.toLowerCase());
    return to;
  });
}

/** A plan's moves as what they come to on disk: each file under a moved folder, and each folder (the moved one and
 *  the ones in it, empty ones too, parents first) with its new path. A folder left empty by a move stays where it is
 *  (as in VS Code), so a moved folder's old place is removed by the caller after its files went. */
export function expandMoves(moves: readonly (readonly [from: string, to: string])[], files: string[], folders: string[]): { files: [string, string][]; dirs: [string, string][] } {
  const at = (p: string, from: string) => p.toLowerCase() === from.toLowerCase() || p.toLowerCase().startsWith(`${from.toLowerCase()}/`);
  const out = { files: [] as [string, string][], dirs: [] as [string, string][] };
  for (const [from, to] of moves) {
    for (const f of files) if (at(f, from)) out.files.push([f, to + f.slice(from.length)]);
    for (const d of folders.filter((d) => at(d, from)).sort((a, b) => a.length - b.length)) out.dirs.push([d, to + d.slice(from.length)]);
  }
  return out;
}
