import type { ConfigurationProperty, FileInfo, ProjectInfo, SettingInfo, Settings, SettingsTarget, Disposable } from "../extensions/api";
import { invoke, isAbsolutePath, joinPath, readBytes, readText, setSettingsFile, writeBytes, writeText } from "./backend";
import { fileKey, isWindowsPath, onWindows } from "../lib/paths";
import { Emitter } from "./emitter";
import { PendingWork } from "../lib/settle";
import { isTriggerLayoutPath, type ProjectTriggers, type TriggerSave, type TriggersPlan, type TriggersWritten } from "../lib/triggers/project";

/** A file's size and last write (ms) as the backend reports them. */
/** A file's size and last write (ms); `hash`: of its contents, where asked for (`statHashed`). */
export interface Stamp {
  size: number; modified: number; hash?: string;
  /** Other files the write changed (absolute paths): a split terrain's flat file is written into the subterrain files
   *  it stands for (backend flatview.rs), and the other flat files made from them change with them. */
  also?: { path: string; size: number; modified: number; unknown?: boolean }[];
  /** A write's answer when the file was written but its size and time couldn't be read back (backend
   *  `stamp_or_unknown`): size and time mean nothing; the next check takes the disk's as ours. */
  unknown?: boolean;
}
/** A write's stamp as `noteOwn` takes it: null when the backend couldn't read it back. */
const known = (s: { size: number; modified: number; unknown?: boolean }): Stamp | null => (s.unknown ? null : { size: s.size, modified: s.modified });

/** The files one write can change together, by the tag of their group (the `map/` folder's project folder in front):
 *  a trigger save writes any of its layout's files (backend triggers.rs); a split terrain's flat files and its Pathing
 *  file are written into the subterrain files and change the other flat files (backend flatview.rs `write_flat`,
 *  `write_pathing`); a split project's derived files and generated script are its store's files (`write_derived`); the
 *  flat object files of a project with object folders are written into `map/objects/`, where a kind's two halves share
 *  their files (backend objectview.rs). Matched in any case and in a flat project too: one group more only orders writes that needn't be. The outermost
 *  `map/` counts (`??`: no folder in front is tried first), so a trigger folder named `map` stays in its layout's group. */
const WRITE_GROUPS: [RegExp, string][] = [
  [/^(?:(.*?)\/)??map\/triggers\//, "triggers"],
  [/^(?:(.*?)\/)??(?:map\/terrain\/|map\/(?:war3map\.w3e\.txt|war3map\.doo\.json|war3mapunits\.doo\.json|war3map\.w3r\.json)$|\.w3proj\/pathing\.json$)/, "terrain"],
  [/^(?:(.*?)\/)??(?:build\/derived\/|map\/(?:war3map\.wpm|war3map\.shd|war3mapmap\.blp|war3map\.mmp|war3map\.mmp\.json|war3map\.j|war3map\.lua)$)/, "derived"],
  [/^(?:(.*?)\/)??map\/(?:objects\/(?:objects\.json$|(?:units|items|destructables|doodads|abilities|buffs|upgrades)\/)|war3(?:map|campaign)(?:skin)?\.w3[utbdahq]\.json$)/, "objects"],
];
/** The group of files (`WRITE_GROUPS`) a project file's key (`WorkspaceService.key`) belongs to, or null: writes of a
 *  group's files are queued together (`trackedWrite`, `writeTriggers`), so two writes that may touch one file reach the
 *  disk in the order they started. The NUL keeps a group apart from any file's key. Not a lock on the disk: a write
 *  that doesn't go through the workspace (the backend's own, another program's) isn't ordered by it. */
export function writeGroup(key: string): string | null {
  const lower = key.toLowerCase();
  for (const [re, tag] of WRITE_GROUPS) {
    const m = re.exec(lower);
    // In lower case: two folders that differ only in it share a group on Linux, which only orders more.
    if (m) return `\0${m[1] ?? ""}/${tag}`;
  }
  return null;
}
/** A file of the root's trigger layout: its group is a root trigger save's. */
const TRIGGERS_ROOT_FILE = "map/triggers/";
import { timeLimit } from "./timelimit";
import { validateSetting } from "./settingsvalidate";

/** The record of what the generated files were made from (w3proj::derived), a campaign's chapters' too. Studio's
 *  backend rewrites it a while after a save, past the workspace's own writes; git ignores it and nobody edits it. So its
 *  change is none from outside. */
const DERIVED_RECORD = /(^|\/)build\/derived-from\.json$/i;

/** What tells two recent projects apart: as `fileKey`, case counts only off a Windows root, so on Linux
 *  `/home/u/Map` and `/home/u/map` are two projects, both listed. A `\` is a separator only on Windows. */
export const recentKey = (root: string) => (isWindowsPath(root) ? root.replace(/\//g, "\\").toLowerCase() : root);

export class WorkspaceService {
  private info: ProjectInfo | null = null;
  private fileList: FileInfo[] = [];
  /** The file list's keys (see `key`): the lookup for a written file. */
  private listed = new Set<string>();
  private setList(list: FileInfo[]) {
    this.fileList = list;
    this.listed = new Set(list.map((f) => this.key(f.path)));
  }
  /** The key a project file is known by in the list, `ownWrites` and `externalChanges`: forward slashes, and lower
   *  case only on a case-insensitive file system (see `fileKey`). Editors match their tabs by it too. */
  key(path: string, root = this.info?.root): string {
    return root ? fileKey(path, root) : fileKey(path, onWindows() ? "C:\\" : "/");
  }
  private folderList: string[] = [];
  /** Folders of the project that couldn't be read at the last listing (a chapter of a campaign the user may not
   *  open): skipped, not failing the list; their files stay listed as they were known. */
  private unreadableList: { path: string; error: string }[] = [];
  readonly onDidChange = new Emitter<void>();
  /** A project file was written (its path as given, with forward slashes). */
  readonly onDidSave = new Emitter<string>();

  /** `pending`: where the writes of project files are counted, for the workbench's settled(). */
  constructor(private settings: SettingsService, readonly pending = new PendingWork()) {}

  project() {
    return this.info;
  }

  files() {
    return this.fileList;
  }
  folders() {
    return this.folderList;
  }
  /** The folders below the root the last listing couldn't read, and why (project paths, forward slashes). */
  unreadable() {
    return this.unreadableList;
  }

  /** The project's files: a subfolder that can't be read is skipped and named, and the files last known inside it stay
   *  (taken for deleted otherwise: an external change that removes them from every editor). An unreadable root fails. */
  private async listFiles(root: string): Promise<{ files: FileInfo[]; unreadable: { path: string; error: string }[] }> {
    const known = this.info?.root === root ? this.fileList : [];
    const got = await invoke<{ files: FileInfo[]; unreadable: { path: string; error: string }[] }>("project_files_partial", { root });
    if (!got.unreadable.length) return got;
    const under = (path: string) => got.unreadable.some((u) => {
      const a = this.key(path, root), b = this.key(u.path, root);
      return a === b || a.startsWith(b + "/");
    });
    const have = new Set(got.files.map((f) => this.key(f.path, root)));
    const kept = known.filter((f) => under(f.path) && !have.has(this.key(f.path, root)));
    const files = kept.length ? [...got.files, ...kept].sort((x, y) => x.path.toLowerCase().localeCompare(y.path.toLowerCase())) : got.files;
    return { files, unreadable: got.unreadable };
  }

  /** The root whose files `fileList` holds all of (read from its disk once at least), or null: right after an open the
   *  project is there before its list is, and a file not listed yet is no file that is absent. */
  private listedRoot: string | null = null;
  /** For app-smoke only (stringsBeforeListing): while set, a listing waits for it before it reads the folder, as a
   *  slow disk would (the backend's invoke can't be wrapped from the page). */
  testListingHold: Promise<void> | null = null;
  /** The last listing started (open or refresh): what filesReady waits for. */
  private listing: Promise<void> = Promise.resolve();
  /** Whether files() lists every file of the open project (false while the first listing after an open runs). */
  filesComplete() {
    return !!this.info && this.listedRoot === this.info.root;
  }
  /** Resolves once files() lists every file of the project open now (at once when it does). Rejects when no project is
   *  open, or the listing failed: code that deletes, drops or renumbers by what the list has waits for it, so a file not
   *  listed yet never passes for one that isn't there. A switch to another project meanwhile waits for that one's. */
  async filesReady(): Promise<void> {
    for (;;) {
      const root = this.info?.root;
      if (!root) throw new Error("No project is open.");
      if (this.listedRoot === root) return;
      const listing = this.listing;
      await listing.catch(() => {});
      if (this.info?.root === root && this.listing === listing && this.listedRoot !== root) {
        throw new Error("The project's file list couldn't be read, so what it holds can't be told.");
      }
    }
  }

  async open(path: string) {
    const info = await invoke<ProjectInfo>("project_open", { path });
    const gen = ++this.openGen;
    // Another project's list (or this one's from before) isn't this one's: none until it's read.
    this.info = this.numbered(info);
    this.listedRoot = null;
    this.setList([]);
    this.folderList = [];
    this.unreadableList = [];
    // A list that can't be read doesn't stop the open: the project is open all the same (settings, recent list, tabs
    // and extensions told), the next refresh or focus check reads it again, and the open rejects at the end with why.
    let listFailed: unknown = null;
    // Closed, or another project opened, during a wait: the rest is the later one's (its settings, its place in the
    // recent list, its change event); this open ends there.
    const overtaken = () => gen !== this.openGen || !this.info;
    await this.refresh(false).catch((e) => { listFailed = e ?? new Error("The project's file list couldn't be read."); });
    if (overtaken()) return;
    const root = this.info!.root;
    await this.settings.loadProject(root);
    if (overtaken()) return;
    // The list first, as the entries were saved; then, off the open's way, the entries under another
    // spelling of a folder (8.3 short name) are merged (see tidyRecents).
    const seen = new Set([recentKey(root)]);
    const others = this.settings.get<string[]>("recentProjects", []).filter((p) => !seen.has(recentKey(p)) && !!seen.add(recentKey(p)));
    await this.settings.set("recentProjects", [root, ...others].slice(0, 10));
    if (overtaken()) return;
    this.tidying = this.tidyRecents(root, gen);
    this.onDidChange.fire();
    if (listFailed) throw listFailed;
  }

  private tidying: Promise<void> = Promise.resolve();
  /** Counts the opens: a tidy that finishes after a later open is out of date and writes nothing. */
  private openGen = 0;
  /** The project's facts read again keep the number of the open they belong to (`ProjectInfo.open`). */
  private numbered(info: ProjectInfo): ProjectInfo {
    info.open = this.openGen;
    return info;
  }
  /** Resolves when the recent list has been tidied after the last open(). */
  recentsTidied() {
    return this.tidying;
  }

  /** Recent entries that are another spelling of one already listed go; each question to the disk
   *  has a time limit, since an offline share may never answer. */
  private async tidyRecents(root: string, gen: number) {
    try {
      const spelled = await Promise.all(this.settings.get<string[]>("recentProjects", []).map((p) => timeLimit(invoke<string>("path_normalize", { path: p }), 2000).catch(() => p)));
      if (gen !== this.openGen || this.info?.root !== root) return;
      const seen = new Set<string>();
      const list = spelled.filter((p) => !seen.has(recentKey(p)) && !!seen.add(recentKey(p)));
      if (list.length !== spelled.length || list.some((p, i) => p !== spelled[i])) await this.settings.set("recentProjects", list);
    } catch (e) {
      // Only a tidier list is lost; the open itself went well.
      console.warn(`could not tidy the recent projects: ${e}`);
    }
  }

  close() {
    this.info = null;
    this.listedRoot = null;
    this.setList([]);
    this.folderList = [];
    this.unreadableList = [];
    void this.settings.loadProject(null);
    this.onDidChange.fire();
  }

  refresh(fire = true): Promise<void> {
    if (!this.info) return Promise.resolve();
    const listing = this.relist(this.info.root, fire);
    this.listing = listing;
    return listing;
  }

  private async relist(root: string, fire: boolean) {
    // Writes that finish while this reads are neither lost from the list nor left for the next
    // external-change check to report: only what was known when it started is cleared.
    const ownBefore = new Map(this.ownWrites), listedBefore = this.listed;
    const info = await invoke<ProjectInfo>("project_open", { path: root });
    if (this.testListingHold) await this.testListingHold;
    const { files: list, unreadable } = await this.listFiles(root);
    const folders = await invoke<string[]>("project_folders", { root });
    // Another project was opened meanwhile (or none): this list isn't its.
    if (this.info?.root !== root) return;
    this.info = this.numbered(info);
    this.folderList = folders;
    this.unreadableList = unreadable;
    this.setList(this.keepNoticed(list, listedBefore, ownBefore));
    this.listedRoot = info.root;
    for (const [k, v] of ownBefore) if (this.ownWrites.get(k) === v) this.ownWrites.delete(k);
    if (fire) this.onDidChange.fire();
  }

  /** Files written through the workspace since the last check (by key), with their size and time as
   *  the disk had them right after the write (null: not known yet). The write counts as ours only while
   *  the disk still matches: another program changing the file afterwards is an external change. */
  private ownWrites = new Map<string, { stamp: Stamp | null; seq: number }>();

  /** `list`, just read from the disk, plus the files our own writes added to the list since
   *  `listedBefore` (the read may have started before they existed). */
  private keepNoticed(list: FileInfo[], listedBefore: ReadonlySet<string>, ownBefore: { has(k: string): boolean }): FileInfo[] {
    const have = new Set(list.map((f) => this.key(f.path)));
    const extra = this.fileList.filter((f) => {
      const k = this.key(f.path);
      return !listedBefore.has(k) && this.ownWrites.has(k) && !ownBefore.has(k) && !have.has(k);
    });
    return extra.length ? [...list, ...extra].sort((x, y) => x.path.toLowerCase().localeCompare(y.path.toLowerCase())) : list;
  }

  /** Re-reads the file list and returns the files changed, added or removed by something else
   *  (git, another program) since the last refresh, by key (see `key`); fires onDidChange if any. `paths`: the files the
   *  live watcher named (full paths): only those are looked at, one stat each, and the list isn't read again; without
   *  them (the window got the focus, the watcher lost events, a folder came or went) the whole project is. */
  async externalChanges(paths?: readonly string[] | null): Promise<Set<string>> {
    if (!this.info) return new Set();
    const root = this.info.root;
    // Right after an open the list is still read: compared with it, every file would be "changed" (editors reloaded,
    // unsaved ones flagged). The check waits for it; a list that couldn't be read is no "before", so nothing is reported.
    if (this.listedRoot !== root) {
      await this.filesReady().catch(() => {});
      if (this.info?.root !== root) return new Set();
    }
    if (paths && this.listedRoot === root) {
      const among = await this.changesAmong(root, paths);
      if (among) return among;
      if (this.info?.root !== root) return new Set();
    }
    const baseline = this.listedRoot === root;
    const before = new Map(this.fileList.map((f) => [this.key(f.path, root), f]));
    const ownBefore = new Map(this.ownWrites), listedBefore = this.listed;
    const { files: after, unreadable } = await this.listFiles(root);
    if (this.info?.root !== root) return new Set();
    // Whether a difference is our own write: one that finished during the read always is (the read may
    // have missed it); an earlier one only while the file still has the size and time it was left with.
    const isOwn = (k: string, f?: FileInfo) => {
      if (this.writing.get(k) || (this.writingTriggers && isTriggerLayoutPath(k))) return true;
      if (!this.ownWrites.has(k)) return false;
      if (this.ownWrites.get(k) !== ownBefore.get(k)) return true;
      const stamp = ownBefore.get(k)!.stamp;
      return !stamp || (!!f && f.size === stamp.size && f.modified === stamp.modified);
    };
    // The listing and a stat of the file can differ in time or size (Windows takes the listing's from the
    // directory entry): where an own write seems changed, the file itself is asked, and if it still has
    // what the write left, the listing is the one that lags and its entry is corrected.
    const at = new Map(after.map((f, i) => [this.key(f.path, root), i]));
    for (const [k, own] of ownBefore) {
      const i = own.stamp ? at.get(k) ?? -1 : -1;
      if (i < 0 || (after[i].size === own.stamp!.size && after[i].modified === own.stamp!.modified)) continue;
      const truth = await invoke<Stamp | null>("fs_stat", { path: this.resolve(after[i].path) }).catch(() => null);
      if (truth && truth.size === own.stamp!.size && truth.modified === own.stamp!.modified) after[i] = { ...after[i], ...truth };
    }
    if (this.info?.root !== root) return new Set();
    for (const [k, f] of this.rewritten(ownBefore, root)) { const i = at.get(k); if (f && i !== undefined) after[i] = f; }
    const changed = new Set<string>();
    for (const f of after) {
      const k = this.key(f.path, root), b = before.get(k);
      before.delete(k);
      if ((!b || b.size !== f.size || b.modified !== f.modified) && !isOwn(k, f)) changed.add(k);
    }
    for (const k of before.keys()) if (!isOwn(k)) changed.add(k);
    for (const k of changed) if (DERIVED_RECORD.test(k)) changed.delete(k);
    if (!baseline) changed.clear();
    this.setList(this.keepNoticed(after, listedBefore, ownBefore));
    const unreadableChanged = unreadable.map((u) => u.path).join("\n") !== this.unreadableList.map((u) => u.path).join("\n");
    this.unreadableList = unreadable;
    this.listedRoot = root;
    for (const [k, v] of ownBefore) if (this.ownWrites.get(k) === v) this.ownWrites.delete(k);
    if (changed.size || !baseline || unreadableChanged) {
      const again = await invoke<ProjectInfo>("project_open", { path: root });
      if (this.info?.root === root) this.info = this.numbered(again);
      this.onDidChange.fire();
    }
    return changed;
  }

  /** The files we wrote again since `ownBefore` was taken, with their entries in the list now (undefined: removed). What
   *  a read under way says of them may be any of the writes: the list keeps what our last one left, so another
   *  program's change after it still differs from the list at the next check. */
  private rewritten(ownBefore: ReadonlyMap<string, unknown>, root: string): Map<string, FileInfo | undefined> {
    const out = new Map<string, FileInfo | undefined>();
    for (const [k, own] of ownBefore) if (this.ownWrites.has(k) && this.ownWrites.get(k) !== own) out.set(k, undefined);
    if (out.size) for (const f of this.fileList) { const k = this.key(f.path, root); if (out.has(k)) out.set(k, f); }
    return out;
  }
  /** `externalChanges` for the files the watcher named. Null: this needs the whole list (a name that is a folder). */
  private async changesAmong(root: string, named: readonly string[]): Promise<Set<string> | null> {
    const rels = new Map<string, string>();
    for (const n of named) {
      const at = this.keyOf(n, root);
      if (at) rels.set(at.key, at.rel);
    }
    const before = new Map(this.fileList.map((f) => [this.key(f.path, root), f]));
    // The virtual files (a split terrain's flat file, derived files) are made of others: a change below them is theirs.
    for (const [k, f] of before) if (f.virtual) rels.set(k, f.path);
    if (!rels.size) return new Set();
    const ownBefore = new Map(this.ownWrites), listedBefore = this.listed;
    const keys = [...rels.keys()];
    const stats = await Promise.all(keys.map((k) => invoke<Stamp | null>("fs_stat", { path: this.resolve(rels.get(k)!) })));
    if (this.info?.root !== root) return new Set();
    const got = new Map(keys.map((k, i) => [k, stats[i]]));
    // A folder that went (the watcher names it alone): the listed files below it went with it.
    const gone = keys.filter((k) => !got.get(k) && !before.has(k));
    if (gone.length) {
      const goneSet = new Set(gone);
      for (const [k, f] of before) {
        for (let at = k.lastIndexOf("/"); at > 0; at = k.lastIndexOf("/", at - 1)) {
          if (goneSet.has(k.slice(0, at))) { got.set(k, null); rels.set(k, f.path); break; }
        }
      }
    }
    const after = new Map(before);
    for (const [k, st] of got) {
      const b = before.get(k);
      if (st) after.set(k, { ...(b ?? { path: rels.get(k)! }), size: st.size, modified: st.modified });
      else if (!b?.virtual) after.delete(k);
    }
    for (const [k, f] of this.rewritten(ownBefore, root)) if (got.has(k)) { if (f) after.set(k, f); else after.delete(k); }
    const isOwn = (k: string, f?: FileInfo) => {
      if (this.writing.get(k) || (this.writingTriggers && isTriggerLayoutPath(k))) return true;
      if (!this.ownWrites.has(k)) return false;
      if (this.ownWrites.get(k) !== ownBefore.get(k)) return true;
      const stamp = ownBefore.get(k)!.stamp;
      return !stamp || (!!f && f.size === stamp.size && f.modified === stamp.modified);
    };
    const changed = new Set<string>();
    let membership = false, ownParts = false;
    for (const k of got.keys()) {
      const b = before.get(k), f = after.get(k);
      if (!!b !== !!f) membership = true;
      const moved = f ? !b || b.size !== f.size || b.modified !== f.modified : !!b && !b.virtual;
      if (moved && !isOwn(k, f)) changed.add(k);
      // (Its stamp is in the list since the write already.)
      else if (!b?.virtual && ownBefore.has(k) && isOwn(k, f)) ownParts = true;
    }
    // A virtual file changed with its parts: when the files named that changed are all the app's own writes (and one
    // at least is), so is its change. A write of one virtual file goes into parts another is made of too (war3mapSkin.w3u.json's into
    // map/objects/…, which war3map.w3u.json reads), and only the parts come back with the write.
    if (ownParts && ![...changed].some((k) => !before.get(k)?.virtual)) changed.clear();
    for (const k of changed) if (DERIVED_RECORD.test(k)) changed.delete(k);
    const list = membership
      ? [...after.values()].sort((x, y) => x.path.toLowerCase().localeCompare(y.path.toLowerCase()))
      : this.fileList.map((f) => after.get(this.key(f.path, root)) ?? f);
    this.setList(this.keepNoticed(list, listedBefore, ownBefore));
    for (const k of got.keys()) if (ownBefore.has(k) && this.ownWrites.get(k) === ownBefore.get(k)) this.ownWrites.delete(k);
    if (changed.size || membership) {
      const again = await invoke<ProjectInfo>("project_open", { path: root });
      if (this.info?.root === root) this.info = this.numbered(again);
      this.onDidChange.fire();
    }
    return changed;
  }

  resolve(projectPath: string): string {
    if (/^[a-z]:[\\/]/i.test(projectPath) || projectPath.startsWith("\\\\")) return projectPath;
    // A full Linux path (the settings file, a user's rules) works with no project open too.
    if (!onWindows() && projectPath.startsWith("/")) return projectPath;
    if (!this.info) throw new Error("no project is open");
    if (isAbsolutePath(projectPath, this.info.root)) return projectPath;
    return joinPath(this.info.root, projectPath);
  }

  readText(p: string) {
    return readText(this.resolve(p));
  }
  readBytes(p: string) {
    return readBytes(this.resolve(p));
  }
  /** Whether the disk has something at the project path now (a file or a folder), whatever the file list says. Rejects
   *  when that can't be told (a folder above it can't be looked into). */
  exists(p: string) {
    return invoke<boolean>("fs_exists", { path: this.resolve(p) });
  }
  /** The file's size and time as the disk has them now; null when it doesn't exist. */
  stat(p: string) {
    return invoke<Stamp | null>("fs_stat", { path: this.resolve(p) });
  }
  /** As `stat`, with a hash of the contents: what tells a same-size write in the same millisecond. */
  statHashed(p: string) {
    return invoke<Stamp | null>("fs_stat_hashed", { path: this.resolve(p) });
  }
  async writeText(p: string, text: string) {
    await this.tracked(p, new TextEncoder().encode(text).length, (target) => writeText(target, text));
    this.onDidSave.fire(p.replace(/\\/g, "/"));
  }
  /** The key a file is known by in `ownWrites` and the list: project-relative, `/` (see `key`). Null for a
   *  file outside the project or in a folder the list never has (build, .git, node_modules at the top). */
  private keyOf(target: string, root: string | undefined): { rel: string; key: string } | null {
    if (!root) return null;
    const abs = target.replace(/\\/g, "/"), base = root.replace(/\\/g, "/").replace(/\/+$/, "");
    const within = isWindowsPath(root) ? abs.toLowerCase().startsWith(base.toLowerCase() + "/") : abs.startsWith(base + "/");
    if (!within) return null;
    const rel = abs.slice(base.length + 1), key = this.key(rel, root);
    return /^(build|\.git|node_modules)\//.test(key) ? null : { rel, key };
  }
  /** Runs a write of project file `p` that answers with the size and time it left (every backend write
   *  of a project file does), and notes it: the file counts as ours while the write runs, and afterwards
   *  while the disk still has that size and time, so that a change by another program is told from it.
   *  Overlapping writes to one file run one after another, in the order they started, so the one that started
   *  last has the last word, on disk and here. An answer with an unknown stamp (written, not read back) counts as
   *  ours until the next check, which takes what the disk has. A file the list
   *  doesn't have yet (an export into map/Scripts/) is added to it at once, alone: nothing else is
   *  re-read, so what others changed stays to be noticed. A write that ends after a project switch
   *  is not noted. `size`: what the file will be, for the list until the answer comes. Counted in `pending`. */
  tracked(p: string, size: number, write: (target: string) => Promise<Stamp | void>): Promise<void> {
    return this.pending.track(this.trackedWrite(p, size, write));
  }
  private async trackedWrite(p: string, size: number, write: (target: string) => Promise<Stamp | void>): Promise<void> {
    const root = this.info?.root, target = this.resolve(p), at = this.keyOf(target, root);
    if (!at) { await write(target); return; }
    const seq = ++this.writeSeq;
    this.writing.set(at.key, (this.writing.get(at.key) ?? 0) + 1);
    // Writes of one file go to the disk one after another, in the order they started: one that started later can't
    // land first and be overwritten by the earlier one's bytes (which the stamps would then report as a change). A
    // file that a write of another can change too (`writeGroup`) queues with its whole group.
    let stamp: Stamp | void;
    try {
      stamp = await this.queued(`${root}\n${writeGroup(at.key) ?? at.key}`, () => write(target));
    } finally {
      const left = (this.writing.get(at.key) ?? 1) - 1;
      if (left > 0) this.writing.set(at.key, left); else this.writing.delete(at.key);
    }
    if (this.info?.root !== root) return;
    // A write that went into other files only is of a virtual one (FileInfo.virtual): listed as one if it is new.
    const items = [{ at, stamp: stamp ? known(stamp) : null, size, virtual: !!stamp?.also?.length }];
    // The files the write went into besides (a split terrain's subterrain files, the trigger layout's files): ours
    // too, not another program's. One removed has size and time 0.
    for (const a of stamp?.also ?? []) {
      const other = this.keyOf(a.path, root);
      if (other) items.push({ at: other, stamp: known(a), size: a.size, virtual: false });
    }
    const listChanged = this.noteOwnMany(items, seq, root);
    if (listChanged) this.onDidChange.fire();
  }
  /** Notes files written (or, with size and time 0, removed) by us (`trackedWrite`): each one's stamp as the write left
   *  it, its entry in the list. The list is changed once for all of them (one sort, one index of the listed keys), not
   *  once per file: a trigger save names a file per trigger. Whether the list got or lost an entry. */
  private noteOwnMany(items: { at: { rel: string; key: string }; stamp: Stamp | null; size: number; virtual?: boolean }[], seq: number, root: string | undefined): boolean {
    let index: Map<string, number> | null = null;
    const adds = new Map<string, FileInfo>(), removes = new Set<string>();
    for (const { at, stamp, size, virtual } of items) {
      const known = this.ownWrites.get(at.key);
      if (known && known.seq > seq) continue;
      if (stamp && stamp.size === 0 && stamp.modified === 0) {
        // Removed: gone from the list, and its absence is ours.
        this.ownWrites.set(at.key, { stamp: null, seq });
        adds.delete(at.key);
        if (this.listed.has(at.key)) removes.add(at.key);
        continue;
      }
      this.ownWrites.set(at.key, { stamp, seq });
      const entry: FileInfo = { path: at.rel, size: stamp ? stamp.size : size, modified: stamp ? stamp.modified : Date.now(), ...(virtual ? { virtual } : {}) };
      if (this.listed.has(at.key)) {
        removes.delete(at.key);
        index ??= new Map(this.fileList.map((f, i) => [this.key(f.path, root), i]));
        const i = index.get(at.key);
        if (i !== undefined && stamp) this.fileList[i] = { ...this.fileList[i], size: entry.size, modified: entry.modified };
      } else {
        adds.set(at.key, entry);
      }
    }
    if (!adds.size && !removes.size) return false;
    let list = this.fileList;
    if (removes.size) list = list.filter((f) => !removes.has(this.key(f.path, root)));
    if (adds.size) list = [...list, ...adds.values()].sort((x, y) => x.path.toLowerCase().localeCompare(y.path.toLowerCase()));
    this.setList(list);
    return true;
  }

  /** The project's trigger tree (`map/triggers/`) in one backend call; null when it has none (lib/triggers/project.ts). */
  readTriggers(): Promise<ProjectTriggers | null> {
    if (!this.info) return Promise.reject(new Error("no project is open"));
    return invoke<ProjectTriggers | null>("triggers_read", { root: this.info.root });
  }
  /** What saving a trigger tree would write and remove; nothing is written. */
  planTriggers(save: TriggerSave): Promise<TriggersPlan> {
    if (!this.info) return Promise.reject(new Error("no project is open"));
    return invoke<TriggersPlan>("triggers_plan", { root: this.info.root, save });
  }
  /** Saves a trigger tree into `map/triggers/` in one backend call: only the files whose content changed are written
   *  (and the files of deleted items removed). Every file it touched counts as our own write, not another program's
   *  change, and is announced (onDidSave) for the editors showing it. `create`: a new map's, where there is none yet. */
  async writeTriggers(save: TriggerSave, opts: { create?: boolean } = {}): Promise<TriggersWritten> {
    if (!this.info) throw new Error("no project is open");
    const root = this.info.root;
    const seq = ++this.writeSeq;
    this.writingTriggers++;
    let w: TriggersWritten & { also: { path: string; size: number; modified: number; unknown?: boolean }[] };
    try {
      // Queued with every write of a file of the root's trigger layout (`writeGroup`), in the order they started.
      w = await this.pending.track(this.queued(`${root}\n${writeGroup(TRIGGERS_ROOT_FILE)!}`, () =>
        invoke<TriggersWritten & { also: { path: string; size: number; modified: number; unknown?: boolean }[] }>("triggers_write", { root, save, create: opts.create === true })));
    } finally {
      this.writingTriggers--;
    }
    if (this.info?.root !== root) return { written: w.written, deleted: w.deleted, files: w.files, headerFile: w.headerFile };
    const items = [];
    for (const a of w.also) {
      const at = this.keyOf(a.path, root);
      if (at) items.push({ at, stamp: known(a), size: a.size });
    }
    const listChanged = this.noteOwnMany(items, seq, root);
    if (listChanged) this.onDidChange.fire();
    for (const p of [...w.written, ...w.deleted]) this.onDidSave.fire(p);
    return { written: w.written, deleted: w.deleted, files: w.files, headerFile: w.headerFile };
  }
  /** Trigger saves under way: the layout's files they touch are ours meanwhile. */
  private writingTriggers = 0;
  private writeSeq = 0;
  /** Own writes under way, per key. */
  private writing = new Map<string, number>();
  /** The last write of each file (root + key) or group of files (root + `writeGroup`) started: the next one waits for it
   *  (`queued`). */
  private writeQueue = new Map<string, Promise<void>>();
  /** Runs `run` once every write queued under `queueKey` before it has ended (landed or failed): writes under one key
   *  reach the disk in the order they started. */
  private async queued<T>(queueKey: string, run: () => Promise<T>): Promise<T> {
    const before = this.writeQueue.get(queueKey);
    let done!: () => void;
    const mine = new Promise<void>((r) => { done = r; });
    this.writeQueue.set(queueKey, mine);
    try {
      if (before) await before;
      return await run();
    } finally {
      done();
      if (this.writeQueue.get(queueKey) === mine) this.writeQueue.delete(queueKey);
    }
  }
  /** Deletes a project file (empty folders it leaves go too); the file list is refreshed. */
  async delete(p: string) {
    if (!this.info) throw new Error("no project is open");
    await invoke("fs_delete", { root: this.info.root, path: this.resolve(p) });
    await this.refresh();
  }
  /** Creates a project folder; the file list is refreshed. */
  async createFolder(p: string) {
    if (!this.info) throw new Error("no project is open");
    await invoke("fs_mkdir", { root: this.info.root, path: this.resolve(p) });
    await this.refresh();
  }
  /** Removes an empty project folder; the file list is refreshed. */
  async removeFolder(p: string) {
    if (!this.info) throw new Error("no project is open");
    await invoke("fs_rmdir", { root: this.info.root, path: this.resolve(p) });
    await this.refresh();
  }
  /** Moves a project file to another project path; the file list is refreshed. */
  async rename(from: string, to: string) {
    if (!this.info) throw new Error("no project is open");
    await invoke("fs_rename", { root: this.info.root, from: this.resolve(from), to: this.resolve(to) });
    await this.refresh();
  }
  /** Copies a file (project paths or absolute ones) in the backend; the file list is refreshed. */
  async copy(from: string, to: string) {
    await invoke("fs_copy", { from: this.resolve(from), to: this.resolve(to) });
    if (this.info) await this.refresh();
    this.onDidSave.fire(to.replace(/\\/g, "/"));
  }
  /** For a loop over project paths: throws once another project (or none) is open than when this was called, since the
   *  rest of the paths would be taken as that one's. */
  private sameProject(): () => void {
    const root = this.info?.root;
    return () => { if (this.info?.root !== root) throw new Error("stopped: another project was opened meanwhile"); };
  }
  /** Copies pairs in order, stopping at the first failure or when another project opens; one refresh at the end. */
  async copyMany(pairs: [string, string][]) {
    let copied = 0, error: string | null = null;
    const root = this.info?.root, still = this.sameProject();
    try {
      for (const [from, to] of pairs) {
        still();
        await invoke("fs_copy", { from: this.resolve(from), to: this.resolve(to) });
        copied++;
      }
    } catch (e) { error = String(e); }
    if (this.info) await this.refresh();
    // The paths are those of the project it began in.
    if (this.info?.root === root) for (const [, to] of pairs.slice(0, copied)) this.onDidSave.fire(to.replace(/\\/g, "/"));
    return { copied, error };
  }
  /** Deletes project files in order, stopping at the first failure or when another project opens; one refresh at the end. */
  async deleteMany(paths: string[]) {
    if (!this.info) throw new Error("no project is open");
    let deleted = 0, error: string | null = null;
    const still = this.sameProject();
    try {
      for (const p of paths) {
        still();
        await invoke("fs_delete", { root: this.info.root, path: this.resolve(p) });
        deleted++;
      }
    } catch (e) { error = String(e); }
    if (this.info) await this.refresh();
    return { deleted, error };
  }
  /** Every file below a folder, relative to it (`/`-separated, sorted). */
  listFolder(path: string) {
    return invoke<string[]>("fs_list_tree", { path: this.resolve(path) });
  }
  async writeBytes(p: string, bytes: Uint8Array) {
    await this.tracked(p, bytes.length, (target) => writeBytes(target, bytes));
    this.onDidSave.fire(p.replace(/\\/g, "/"));
  }
}

/** settings.json in the app config dir. */
/** The workbench's own settings (machine-specific, so user scope). */
const CORE_SETTINGS: Record<string, ConfigurationProperty> = {
  "worldEditor.path": { type: "string", scope: "user", default: "", description: "World Editor executable (Open in World Editor, F5). Empty: _retail_/x86_64/World Editor.exe in game.installDir. On Linux a Windows program is started through Steam's Proton, in the Steam prefix it's in." },
  "game.path": { type: "string", scope: "user", default: "", description: "Game executable (Test Map, Ctrl+F5). Empty: _retail_/x86_64/Warcraft III.exe in game.installDir. On Linux started through Steam's Proton, in the Steam prefix it's in." },
  "game.installDir": { type: "string", scope: "user", default: "C:\\Program Files (x86)\\Warcraft III", description: "Game install folder whose data (CASC) is read." },
  "game.graphicsMode": { type: "string", scope: "user", default: "hd", enum: ["sd", "hd", "de"], enumDescriptions: ["Classic", "Reforged HD", "Reforged (DE)"], description: "Art set used to resolve game files (models, textures)." },
  "game.cacheMegabytes": { type: "number", scope: "user", default: 256, description: "Game files read are kept in memory up to this size, so they aren't read from the game's storage again. With more than a map reads (GoldRush in HD: about 600 MB), opening it again reads nothing, but the app can need several times that much more memory on large maps. 0 keeps nothing." },
  "game.fastTransfer": { type: "boolean", scope: "user", default: false, description: "Read game files over a local HTTP connection to the app itself (127.0.0.1, a random port and a secret token, served only to this app's pages) instead of the app's internal messages: several times faster for big models and textures. A request that fails is read the usual way." },
  "project.syncOnWorldEditorSave": { type: "string", scope: "user", default: "ask", enum: ["ask", "always", "never"], description: "Sync the project back when the World Editor saves the map." },
  "recentProjects": { type: "array", scope: "user", default: [], description: "Recently opened projects (Welcome page, File > Open Recent)." },
  "extensions.disabled": { type: "array", scope: "user", default: [], description: "Extension ids that aren't loaded (built-ins included). Enable and Disable in the Extensions view apply at once; a change made here by hand applies after a reload." },
  "editorAssociations": { type: "object", scope: "user", default: {}, description: "File glob → editor id, e.g. { \"*.w3u.json\": \"w3.textEditor\" }." },
};

export class SettingsService implements Settings {
  private user: Record<string, unknown> = {};
  private project: Record<string, unknown> = {};
  private path = "";
  private projectFile: string | null = null;
  private changed = new Emitter<string>();
  private schema = new Map<string, SettingInfo>(
    Object.entries(CORE_SETTINGS).map(([key, property]) => [key, { key, property, source: "core", section: "Workbench" }]),
  );

  /** Declares settings from an extension manifest. */
  contribute(source: string, section: string, properties: Record<string, ConfigurationProperty>): Disposable {
    const added: SettingInfo[] = [];
    for (const [key, property] of Object.entries(properties)) {
      const info = { key, property, source, section };
      this.schema.set(key, info);
      added.push(info);
    }
    // Disposed (its extension disabled), the settings are hidden; their values stay in the files and in memory.
    return { dispose: () => { for (const info of added) if (this.schema.get(info.key) === info) this.schema.delete(info.key); } };
  }

  declared(): SettingInfo[] {
    return [...this.schema.values()];
  }

  /** What in a layer's file doesn't fit the declarations (type, enum, range): one message per key. Keys nobody
   *  declares are left alone (their extension may be off). Such a value is still used as written. */
  issues(target: SettingsTarget = "user"): { key: string; message: string }[] {
    const out: { key: string; message: string }[] = [];
    for (const [key, value] of Object.entries(target === "project" ? this.project : this.user)) {
      const decl = this.schema.get(key);
      if (!decl) continue;
      const message = validateSetting(key, decl.property, value);
      if (message) out.push({ key, message });
      else if (target === "project" && decl.property.scope === "user") out.push({ key, message: `${key} is a user setting; the project's value is ignored.` });
    }
    return out;
  }

  /** Tells the user what a layer's file has wrong (after it is read and the extensions declared their settings). */
  warnIssues(target: SettingsTarget = "user") {
    const list = this.issues(target);
    if (!list.length) return;
    const name = target === "project" ? PROJECT_SETTINGS : "settings.json";
    this.warn(`${name}: ${list.map((i) => i.message).join(" ")} See the Settings editor.`);
  }

  /** Why each layer's file can't be written: it is there but couldn't be read. Such a file is never written over
   *  (its settings would be lost): changes stay in memory for the session, and the user is told. */
  private problems: Record<SettingsTarget, string | null> = { user: null, project: null };
  /** Whether a refused write was said since the file was last read (once, not at every change). */
  private toldRefused: Record<SettingsTarget, boolean> = { user: false, project: false };
  /** Counts the loads of each layer: a read that finishes after a later load is out of date. */
  private loads: Record<SettingsTarget, number> = { user: 0, project: 0 };
  /** Shows a warning to the user (the workbench's notifications); console only until it is set. */
  warn: (message: string) => void = (m) => console.warn(m);

  /** Why a layer's file is left as it is, or null when it can be written. */
  problem(target: SettingsTarget = "user"): string | null {
    return this.problems[target];
  }

  private fileOf(target: SettingsTarget) {
    return target === "project" ? this.projectFile : this.path;
  }

  private describe(target: SettingsTarget, why: string) {
    const name = target === "project" ? PROJECT_SETTINGS : "Your settings file";
    const open = target === "project" ? "Open Project Settings (JSON)" : "Open Settings (JSON)";
    return `${name} (${this.fileOf(target)}) is there, but ${why}. Its settings aren't used, and it is left as it is: changes made now last only until the app closes. Fix it with "${open}".`;
  }

  /** Takes in a layer's file as read; says when it can't be used. */
  private took(target: SettingsTarget, file: SettingsFile) {
    this.problems[target] = file.problem;
    this.toldRefused[target] = false;
    if (file.problem) this.warn(this.describe(target, file.problem));
  }

  async load(path: string) {
    this.path = path;
    setSettingsFile(path);
    const gen = ++this.loads.user;
    const file = await readSettingsFile(path);
    if (gen !== this.loads.user) return;
    const before = Object.keys(this.user);
    this.user = file.values;
    this.took("user", file);
    for (const k of new Set([...before, ...Object.keys(this.user)])) this.changed.fire(k);
  }

  /** Switches the project layer (null: no project open). */
  async loadProject(root: string | null) {
    const gen = ++this.loads.project;
    const projectFile = root ? joinPath(root, PROJECT_SETTINGS) : null;
    const file = projectFile ? await readSettingsFile(projectFile) : { values: {}, problem: null };
    // Another project (or none) was asked for meanwhile: its layer wins, this read is void.
    if (gen !== this.loads.project) return;
    const before = Object.keys(this.project);
    this.projectFile = projectFile;
    this.project = file.values;
    this.took("project", file);
    for (const k of new Set([...before, ...Object.keys(this.project)])) this.changed.fire(k);
  }

  settingsPath() {
    return this.path;
  }

  /** Absolute path of the open project's settings file, or null. */
  projectSettingsPath() {
    return this.projectFile;
  }

  private projectAllowed(key: string) {
    return this.schema.get(key)?.property.scope !== "user";
  }

  // A layer's own keys only: "toString" and the like, which every object has, are no settings.
  get<T>(key: string, fallback?: T): T {
    if (Object.hasOwn(this.project, key) && this.projectAllowed(key)) return this.project[key] as T;
    if (Object.hasOwn(this.user, key)) return this.user[key] as T;
    const decl = this.schema.get(key);
    return (decl && "default" in decl.property ? decl.property.default : fallback) as T;
  }

  inspect(key: string) {
    const own = (values: Record<string, unknown>) => (Object.hasOwn(values, key) ? values[key] : undefined);
    return { defaultValue: this.schema.get(key)?.property.default, user: own(this.user), project: own(this.project) };
  }

  async set(key: string, value: unknown, target: SettingsTarget = "user") {
    // Assigned, it would replace the layer's prototype (and its keys would seem set), and the file would lose it.
    if (key === "__proto__") throw new Error(`"${key}" isn't a setting.`);
    if (target === "project") {
      if (!this.projectFile) throw new Error("No project is open.");
      if (!this.projectAllowed(key)) throw new Error(`${key} is a user setting; projects can't override it.`);
    }
    const layer = () => (target === "project" ? this.project : this.user);
    const apply = (values: Record<string, unknown>) => {
      if (value === undefined) delete values[key];
      else values[key] = value;
    };
    // In memory at once: callers read the value right after asking for it.
    const mine = layer();
    apply(mine);
    const turn = Symbol(), slot = `${target}:${key}`;
    this.latest.set(slot, turn);
    const file = this.fileOf(target)!;
    const job = this.writing[target].catch(() => {}).then(async () => {
      if (this.fileOf(target) !== file) return; // another project's layer now: the change went with the old one
      // The file is read again right before it is written: one that is there but can't be read (now, or since it
      // was loaded) is never written over, since everything in it would be lost.
      const disk = await readSettingsFile(file);
      const problem = this.problems[target] ?? disk.problem;
      if (this.fileOf(target) !== file) return;
      if (problem) {
        this.problems[target] = problem;
        if (!this.toldRefused[target]) {
          this.toldRefused[target] = true;
          this.warn(`${key} was changed for this session only. ${this.describe(target, problem)}`);
        }
        return;
      }
      // The layer may have been loaded again meanwhile (the file saved as JSON): the change goes onto that.
      const values = layer();
      if (values !== mine) apply(values);
      try {
        await writeText(file, JSON.stringify(values, null, 2) + "\n");
      } catch (e) {
        // Refused (a program the user didn't allow) or failed: the value the file has holds again, or every later change
        // would carry this one along. A newer change of the same setting decides for itself.
        if (this.fileOf(target) === file && this.latest.get(slot) === turn) {
          const now = layer();
          if (Object.hasOwn(disk.values, key)) now[key] = disk.values[key];
          else delete now[key];
          this.changed.fire(key);
        }
        throw e;
      }
    });
    this.writing[target] = job;
    this.changed.fire(key);
    await job;
  }

  /** The last change asked for per layer and setting. */
  private latest = new Map<string, symbol>();
  /** The writes of each layer's file, one after the other. */
  private writing: Record<SettingsTarget, Promise<void>> = { user: Promise.resolve(), project: Promise.resolve() };

  onDidChange(listener: (key: string) => void): Disposable {
    return this.changed.on(listener);
  }
}

/** Project settings, versioned with the project. */
export const PROJECT_SETTINGS = ".w3proj/settings.json";

/** A settings file as read: its values, and why it couldn't be used when it is there but unreadable (not JSON,
 *  not an object, not UTF-8, no access). A file that isn't there, or is empty, has no values and no problem. */
export interface SettingsFile { values: Record<string, unknown>; problem: string | null }

export async function readSettingsFile(path: string): Promise<SettingsFile> {
  let text: string;
  try {
    text = await readText(path);
  } catch (e) {
    // Absent and unreadable are told apart: only a file that is surely not there is "no settings yet".
    let there: boolean;
    try {
      there = await invoke<boolean>("fs_exists", { path });
    } catch (e2) {
      return { values: {}, problem: `it can't be checked (${errorText(e2)})` };
    }
    return there ? { values: {}, problem: `it can't be read (${errorText(e)})` } : { values: {}, problem: null };
  }
  if (!text.trim()) return { values: {}, problem: null };
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { values: {}, problem: `it isn't valid JSON (${errorText(e)})` };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { values: {}, problem: "it doesn't hold a JSON object" };
  return { values: v as Record<string, unknown>, problem: null };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
