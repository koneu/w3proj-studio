import type { Disposable, EditorContribution, EditorDocument, EditorInstance, EditorProvider, FilesReplace, LiveModel, MenuItem, ReplaceWork } from "../extensions/api";
import { disposable, errorView, Emitter, globMatch, h } from "./dom";
import { closeInOrder, tabsToClose, type CloseMode } from "./tabclose";
import { graphicsModeReopens, keptView } from "./tabmemory";
import type { Stamp } from "./workspace";
import { backupBytes, backupName, backupWait, readBackups, type Backup, type BackupStore } from "../lib/hotexit";
import { baseName, joinPath } from "../lib/paths";
import { PendingWork } from "../lib/settle";

/** A change of several files that Undo takes back while it is the newest action (EditorService.offerUndo). */
export interface WorkspaceUndo {
  label: string;
  /** Whether it can still be taken back (nothing changed the files after it). */
  live(): boolean;
  /** Takes it back; reports its own failure. */
  undo(): Promise<unknown>;
  /** Files whose editors hold a step of it: `live` checks those itself, so their changes don't end it. */
  editors?: readonly string[];
}

interface Tab {
  path: string;
  providerId: string;
  el: HTMLElement;
  tabEl: HTMLElement;
  instance?: EditorInstance;
  dirty: boolean;
  doc?: EditorDocument;
  provider?: EditorProvider;
  /** Restored but not opened yet: the editor is created when the tab is first shown. */
  pending?: boolean;
  /** The view state the tab gave as it went to the background (hidden elements read as unscrolled). */
  viewAtHide?: { view: unknown };
  /** Writes of its own in progress (its document's writes, its save): those aren't "someone else". */
  writing: number;
  /** The bar saying another writer saved the file while it had unsaved changes. */
  conflict?: HTMLElement;
  /** Its editor is being created: what is saved meanwhile may have been read before the save. */
  loading?: boolean;
  /** Files saved (in the app or on disk; their keys) while it loaded: looked at once it's there. */
  missed?: Set<string>;
  /** Its editor couldn't be created: opening the file again, or the file being saved, tries again. */
  failed?: boolean;
  /** The file's size, time and contents' hash when the editor read it or last wrote it; a save over anything
   *  else asks first. Undefined: not a file on disk, or not known. */
  stamp?: Stamp | null;
  /** How often the editor said it has unsaved changes, and how often when the last snapshot was taken (hot exit). */
  edits: number;
  backedUp: number;
  /** The snapshot file of its unsaved changes, when there is one. */
  backupFile?: string;
  /** The unsaved changes its next editor starts from (EditorDocument.restore). */
  restoring?: string | object;
  /** Hot exit: no new snapshot of this tab before this time (milliseconds, Date.now()) after a big or slow one. */
  backupNotBefore?: number;
  /** The view state its next editor gets (remembered from the last session, or kept over a reopen in place). */
  view?: unknown;
  /** A sync replaced the project's files under its unsaved changes (replaceFiles): its next save asks first, whichever
   *  of its files the sync wrote (`stamp` is only about its own). */
  replaced?: boolean;
  /** Tail of the tab's save queue: saves of one tab run one after another. */
  saving?: Promise<unknown>;
}

/** Size and time alike, and, where both have one, the contents' hash: a same-size write in the same millisecond
 *  leaves the first two as they were. */
/** A field text is typed into (commitField): a text area or an input that isn't a box, a button or a picker. */
function isTextField(e: Element | null): e is HTMLInputElement | HTMLTextAreaElement {
  return e instanceof HTMLTextAreaElement
    || (e instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "file", "color", "range", "image"].includes(e.type));
}
const textFields = (root: HTMLElement) => [...root.querySelectorAll("input, textarea")].filter(isTextField);
/** What tells two fields apart when an editor draws them again: their kind and classes. */
const fieldShape = (e: HTMLInputElement | HTMLTextAreaElement) => `${e.tagName}.${e instanceof HTMLInputElement ? e.type : ""}.${e.className}`;

const sameStamp =(a: Stamp | null, b: Stamp | null) => a === b
  || (!!a && !!b && a.size === b.size && a.modified === b.modified && (a.hash === undefined || b.hash === undefined || a.hash === b.hash));

/** Open tabs as remembered per project (see EditorService.memory). */
export interface OpenEditors {
  /** `view`: what the tab's editor gave as its viewState (see keptView). */
  tabs: { path: string; editor: string; view?: unknown }[];
  active?: string;
}

export interface DocumentIO {
  resolve(path: string): string | null;
  readOnly(path: string): boolean;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** The file's size and time on disk now, and a hash of its contents where it can (null: it doesn't exist;
   *  undefined: not a file on disk). */
  stat?(path: string): Promise<Stamp | null | undefined>;
  /** The key a file is known by (the workspace's `key`: lower case only where the file system ignores case);
   *  without it, lower case. Saved and changed files are matched to tabs by it. */
  key?(path: string): string;
  /** Resolves once the project's whole file list is read (at once when no project is open), so that an editor
   *  deciding by it whether its file is there (new and empty, or read) never takes "not listed yet" for absent. */
  filesReady?(path: string): Promise<void>;
  /** A tab's name and tooltip where the file's own would mislead (a virtual file, the terrain editor's among them). */
  tab?(path: string): { label: string; tooltip: string } | null;
}

/** Tabbed editor area. Picks an editor provider per file from the
 *  manifests' `editors` contributions. */
export class EditorService {
  readonly root = h("div.editor-area");
  private tabsEl = h("div.tabs");
  private undoButton = h("button.tabs-action", { title: "Undo", "aria-label": "Undo", onclick: () => this.undo() }, "↶");
  private redoButton = h("button.tabs-action", { title: "Redo", "aria-label": "Redo", onclick: () => this.redo() }, "↷");
  private tabActions = h("div.tabs-actions", {}, this.undoButton, this.redoButton);
  private content = h("div.editor-content");
  private empty = h("div.editor-empty", {}, h("div.watermark", {}, "W3Proj Studio"), h("div.hint", {}, "Ctrl+Shift+P — Command Palette"));
  private contributions: (EditorContribution & { extensionId: string })[] = [];
  private providers = new Map<string, EditorProvider>();
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  /** The active tab (file and editor id), or null when none is open. */
  readonly onDidChangeActive = new Emitter<{ path: string; editor: string } | null>();
  activate: (event: string) => Promise<void> = async () => {};
  /** Shows a context menu (the workbench's). */
  showMenu: (at: { x: number; y: number }, items: MenuItem[]) => void = () => {};
  /** "editorAssociations" setting: glob → editor id; checked before manifest defaults. */
  associations: () => Record<string, string> = () => ({});
  /** Fallback when no contribution matches: decides text vs binary. */
  fallback: (path: string) => Promise<string> = async () => "w3.textEditor";
  confirm: (message: string, ...actions: string[]) => Promise<string | undefined> = async () => undefined;
  /** Why an extension's editor isn't available (disabled, failed to activate). */
  whyUnavailable: (extensionId: string) => string | undefined = () => undefined;
  /** Where the open tabs are remembered (per project; null: not remembered). `load` may wait (for the project's file
   *  list: a file not listed yet is no file that is gone). */
  memory: { load(): OpenEditors | null | Promise<OpenEditors | null>; store(state: OpenEditors): void } | null = null;
  /** Where snapshots of unsaved changes are kept (hot exit); null: none are. */
  backups: BackupStore | null = null;
  /** Snapshots found when the project opened and not decided about yet: no tab's snapshot writes over them. */
  private held = new Set<string>();
  /** Snapshot writes and removals, one after the other. */
  private backupQueue: Promise<unknown> = Promise.resolve();
  /** Off while tabs are closed for a project switch or restored. */
  private remembering = true;
  /** From startup, and whenever a project opens, until its tabs are restored: tabs closed
   *  meanwhile (the welcome page at startup) must not overwrite what is remembered. */
  private awaitingRestore = true;
  /** Tabs the user closed while awaiting the restore: they stay closed when it brings the others back. */
  private closedWhileAwaiting = new Set<string>();
  /** Counts the projectOpened() calls: a restore that waited through another one is out of date. */
  private openedGen = 0;

  /** A change of several files made outside the editors (Adjust Map String IDs) while it is the newest action: Undo
   *  takes it back before the active editor's own steps (offerUndo). */
  private workspaceStep: WorkspaceUndo | null = null;

  /**
   * Makes `step` the newest action: Undo (Ctrl+Z in any editor, the Edit menu, the button by the tabs) takes it back
   * first, once. It stops being the newest when an editor gets a change of its own (it says it has unsaved changes:
   * view state alone, the Trigger Editor's opened categories, doesn't count), when `step.live()` says it can't be taken
   * back any more (another change of the files came after it), when another step is offered, and when a project opens.
   * Disposing takes it back out.
   */
  offerUndo(step: WorkspaceUndo): Disposable {
    this.workspaceStep = step;
    this.showActions();
    return disposable(() => { if (this.workspaceStep === step) { this.workspaceStep = null; this.showActions(); } });
  }

  /** The step Undo takes back first, if there is one now (offerUndo). */
  workspaceUndo(): WorkspaceUndo | null {
    const s = this.workspaceStep;
    if (s && !s.live()) this.workspaceStep = null;
    return this.workspaceStep;
  }

  /** Takes the workspace step back (offerUndo), when there is one: true then (the key or command is used up). The
   *  step's own failure is its to report. */
  undoWorkspace(): boolean {
    const s = this.workspaceUndo();
    if (!s) return false;
    this.workspaceStep = null;
    this.showActions();
    // Counted as work under way (settled() waits for it): the key's job isn't done until the files and editors are back.
    void this.pending.run(() => s.undo());
    return true;
  }

  /** A project was opened: the next restore() brings its tabs back; until then nothing is stored. */
  projectOpened() {
    this.workspaceStep = null;
    this.openedGen++;
    this.awaitingRestore = true;
    this.closedWhileAwaiting.clear();
  }

  /** `pending`: where saves and the reloads after them are counted, for the workbench's settled(). */
  constructor(private io: DocumentIO, readonly pending = new PendingWork()) {
    this.content.append(this.empty);
    this.tabActions.hidden = true;
    this.root.append(h("div.tabs-row", {}, this.tabsEl, this.tabActions), this.content);
  }

  /** Declares an editor; disposing takes the declaration away (its extension disabled: its tabs are closed first). */
  contribute(extensionId: string, c: EditorContribution): Disposable {
    const entry = { ...c, extensionId };
    this.contributions.push(entry);
    return disposable(() => { const i = this.contributions.indexOf(entry); if (i >= 0) this.contributions.splice(i, 1); });
  }

  registerProvider(id: string, provider: EditorProvider): Disposable {
    this.providers.set(id, provider);
    // Only its own: one registered again meanwhile (the extension enabled anew) stays.
    return disposable(() => { if (this.providers.get(id) === provider) this.providers.delete(id); });
  }

  /** The open tabs of these editors (by editor id), as their paths. */
  openWith(editorIds: ReadonlySet<string>): string[] {
    return this.tabs.filter((t) => editorIds.has(t.providerId)).map((t) => t.path);
  }

  /** Closes the tabs of these editors, each asking about its unsaved changes as a close does; false when one was kept
   *  (it and the tabs after it stay open). */
  closeWith(editorIds: ReadonlySet<string>): Promise<boolean> {
    return closeInOrder(this.tabs.filter((t) => editorIds.has(t.providerId)), (t) => this.close(t));
  }

  /** Set by the workbench: whether an editor isn't offered now (one that needs a map, in a files project). */
  notOffered: (c: EditorContribution) => boolean = () => false;

  /** Editors that can open a path, default ones first. */
  candidates(path: string) {
    return this.contributions
      .filter((c) => c.patterns.some((p) => globMatch(p, path)) && !this.notOffered(c))
      // Defaults first; among them an exact file name ("war3mapMisc.txt") before a wildcard ("*.txt").
      .sort((a, b) => (a.priority === "option" ? 1 : 0) - (b.priority === "option" ? 1 : 0)
        || Number(!a.patterns.some((p) => !p.includes("*") && globMatch(p, path))) - Number(!b.patterns.some((p) => !p.includes("*") && globMatch(p, path))));
  }

  /** Editor chosen for a path by the "editorAssociations" setting, if it exists. */
  associated(path: string): string | undefined {
    for (const [glob, id] of Object.entries(this.associations())) {
      if (globMatch(glob, path) && this.contributions.some((c) => c.id === id)) return id;
    }
    return undefined;
  }

  allContributions() {
    return this.contributions;
  }

  /** Whether the tab has unsaved changes, counting edits its editor still holds back (EditorInstance.flush):
   *  typed a moment ago, they would otherwise be lost to a close or a reload that thinks the tab is clean. */
  private unsaved(t: Tab): boolean {
    this.flush(t);
    return t.dirty;
  }
  /** Applies the tab's held-back edits (EditorInstance.flush); one that fails leaves the tab as it was. */
  private flush(t: Tab) {
    try { t.instance?.flush?.(); } catch (e) { console.error(`flushing ${t.path}:`, e); }
  }

  /** The `catch` of an editor's reload or merge that failed: logged with the tab's path, and the answer is "not taken"
   *  (false), so the tab is reloaded or kept dirty the usual way. */
  private notTaken(what: string, t: Tab): (e: unknown) => false {
    return (e) => { console.error(`${what} ${t.path}:`, e); return false; };
  }

  /** The question about work a close would lose that no save writes (EditorInstance.discardQuestion); null: none. */
  private draftOf(t: Tab): string | null {
    try { return t.instance?.discardQuestion?.() ?? null; } catch (e) { console.error(`asking ${t.path} about its draft:`, e); return null; }
  }
  /** Whether any tab holds such work. */
  holdsDrafts(): boolean {
    return this.tabs.some((t) => this.draftOf(t) !== null);
  }
  /** Asks about each tab's draft among `tabs`; false as soon as one is to be kept. */
  private async mayDropDrafts(tabs: readonly Tab[]): Promise<boolean> {
    for (const t of tabs) {
      const question = this.draftOf(t);
      if (question !== null && (await this.confirm(question, "Discard", "Cancel")) !== "Discard") return false;
    }
    return true;
  }

  /** Before a save or a close only (it moves the focus, so never where unsaved changes are merely asked about): the text field
   *  with the focus in the tab commits what was typed into it, as leaving it would. Most editors take a field's text
   *  on its `change` event, which a key like Ctrl+S doesn't cause. The field loses the focus and gets it back with the
   *  caret where it was, so the browser fires `change` only when the text differs from what it last committed, and the
   *  editor's own handler checks it as it does any other time; one that draws its fields again in the handler gets
   *  the focus back in the same field of the new ones. An editor with its own `flush` commits its fields
   *  itself (the Trigger Editor leaves names out: a rename asks questions). */
  private commitField(t: Tab) {
    if (t.instance?.flush) return;
    const a = document.activeElement;
    if (!isTextField(a) || !t.el.contains(a) || a.readOnly || a.disabled) return;
    // Null for inputs without a caret (number fields): their text is all there is to keep.
    let caret: [number, number, "forward" | "backward" | "none"] | null = null;
    try { caret = a.selectionStart === null || a.selectionEnd === null ? null : [a.selectionStart, a.selectionEnd, a.selectionDirection ?? "none"]; } catch { /* no caret */ }
    // Where the field is among the tab's fields, to find it again if the editor draws its fields anew.
    const before = textFields(t.el);
    const at = before.indexOf(a);
    try {
      a.blur();
    } catch (e) { console.error(`committing the field of ${t.path}:`, e); }
    const now = document.activeElement;
    let back: HTMLInputElement | HTMLTextAreaElement | null = a;
    if (!a.isConnected) {
      // The editor drew its fields again in its handler (the AI and Campaign Editors' number fields do): the focus
      // goes to the same place among the new ones, unless the editor put it into a field or a dialog itself, or the
      // fields are no longer the same (then the edit changed what is there, and no field is the same one). The new
      // field shows what was typed, else it may be another one at that place (a list sorted again).
      const after = textFields(t.el);
      const same = after.length === before.length && after.every((f, i) => fieldShape(f) === fieldShape(before[i])) && after[at].value === a.value;
      const handled = now !== null && now !== document.body && (isTextField(now) || !t.el.contains(now));
      back = same && !handled ? after[at] : null;
    } else if (now !== document.body && now !== null) back = null;
    if (!back) return;
    back.focus({ preventScroll: true });
    if (caret) try { back.setSelectionRange(...caret); } catch { /* no caret */ }
  }

  /** Before the window closes: the focused text field commits what was typed into it (commitField), so that text counts
   *  as an unsaved change rather than going with the window. */
  commitFields() {
    for (const t of this.tabs) this.commitField(t);
  }

  /** Whether an editor of the file has unsaved changes. */
  unsavedPaths(): string[] {
    return [...new Set(this.tabs.filter((t) => this.unsaved(t)).map((t) => t.path))];
  }

  openPaths(): string[] {
    return this.tabs.map((t) => t.path);
  }

  /** The unsaved state of the one unsaved editor of `path` (EditorInstance.live); null for none, several, or one
   *  without it. */
  live(path: string): LiveModel | null {
    const key = this.key(path);
    const unsaved = this.tabs.filter((t) => this.key(t.path) === key && this.unsaved(t));
    if (unsaved.length !== 1) return null;
    try { return unsaved[0].instance?.live?.() ?? null; } catch (e) { console.error(`the unsaved state of ${path}:`, e); return null; }
  }

  isDirty(path: string): boolean {
    const key = this.key(path);
    return this.tabs.some((t) => this.key(t.path) === key && this.unsaved(t));
  }

  /** Undoes in the active editor, wherever the focus is, and leaves the focus in it. False: it can't. */
  undo() { return this.undoWorkspace() || this.step("undo"); }
  redo() { return this.step("redo"); }
  /** Whether a tab's only unsaved change is view state (EditorInstance.viewOnlyUnsaved); one that throws counts as a change. */
  private viewOnly(t: Tab): boolean {
    try { return !!t.instance?.viewOnlyUnsaved?.(); } catch { return false; }
  }
  private step(what: "undo" | "redo") {
    const t = this.active?.instance;
    if (!t?.[what]) return false;
    t[what]!();
    t.focus?.();
    return true;
  }
  /** The buttons belong to the active editor: without undo of its own it shows none. */
  private showActions() { this.tabActions.hidden = !this.active?.instance?.undo && !this.workspaceStep; }

  activePath(): string | null {
    return this.active?.path ?? null;
  }

  /** Whether the editor in front is the terrain editor (`when: "terrain"` commands act on it). */
  terrainActive() { return this.active?.providerId === "w3.terrainViewer"; }

  /** What the active editor can do: the Welcome page is a tab, but has nothing to save. */
  canSave() { return !!this.active?.instance?.save; }
  canUndo() { return !!this.active?.instance?.undo || !!this.workspaceUndo(); }

  async open(path: string, providerId?: string) {
    // A file is known by its key (on Windows another case or `\` is the same file): never a second tab of it.
    const key = this.key(path), same = (t: Tab) => this.key(t.path) === key;
    const opened = () => this.tabs.find((t) => same(t) && (!providerId || t.providerId === providerId));
    /** The file's tab in another editor is closed first: false when that's cancelled (unsaved changes). */
    const closeOther = async () => {
      const other = this.tabs.find(same);
      return !other || !providerId || this.close(other);
    };
    const existing = opened();
    if (existing) return this.showAgain(existing);
    if (!(await closeOther())) return;

    let id = providerId ?? this.associated(path) ?? this.candidates(path).find((c) => c.priority !== "option")?.id;
    id ??= await this.fallback(path);
    const provider = await this.provider(id, path);
    // Opened meanwhile, while the editor's extension started: by the project's tabs coming back
    // (restore) or another open of the same file. That tab, not a second editor loading it all
    // again; in another editor, it's closed as above, and if that's cancelled nothing opens.
    for (;;) {
      const meanwhile = opened();
      if (meanwhile) return this.showAgain(meanwhile);
      if (!this.tabs.some(same)) break;
      if (!(await closeOther())) return;
    }
    const tab = this.addTab(path, id);
    this.show(tab);
    await this.resolveTab(tab, provider);
  }

  /** An open tab asked for again: shown, and if its editor couldn't be created (the file wasn't
   *  there yet: a tab of the project's last session, a file being written), created again. */
  private async showAgain(tab: Tab) {
    this.show(tab);
    if (!tab.failed || tab.loading) return;
    if (tab.provider) return this.reopen(tab);
    // Still failed while the editor's extension can't start (asked again, it's tried again); one call at a time makes it.
    const provider = await this.provider(tab.providerId, tab.path);
    if (!tab.failed || tab.loading || tab.provider || !this.tabs.includes(tab)) return;
    tab.failed = false;
    await this.resolveTab(tab, provider);
  }

  /** The provider of an editor id, its extension activated first. */
  private async provider(id: string, path: string): Promise<EditorProvider> {
    // Always fired: extensions that hook into an editor (e.g. terrain tool groups)
    // start with it even when the editor's own extension is already running.
    await this.activate(`onEditor:${id}`);
    const provider = this.providers.get(id);
    if (!provider) {
      const ext = this.contributions.find((c) => c.id === id)?.extensionId;
      const why = ext ? this.whyUnavailable(ext) : undefined;
      throw new Error(why ? `Can't open ${path}: ${why}` : `no editor provider ${id} — is its extension disabled ("extensions.disabled") or failed to load?`);
    }
    return provider;
  }

  /** Where keys go that no element has the focus for: a focusable canvas (3D editors listen
   *  there), else the active editor's pane. */
  keyTarget(): HTMLElement | null {
    return this.active ? this.active.el.querySelector<HTMLElement>("canvas[tabindex]") ?? this.active.el : null;
  }

  private addTab(path: string, id: string): Tab {
    const el = h("div.editor-pane", { tabindex: -1 });
    // Virtual documents show their editor's title; "w3:<kind>:<file>" ones (e.g. a diff) the file too.
    const editorTitle = this.contributions.find((c) => c.id === id)?.title ?? path;
    const about = /^w3:[^:]+:(.+)$/.exec(path)?.[1];
    const named = this.io.tab?.(path);
    const title = named?.label ?? (path.startsWith("w3:")
      ? (about ? `${about.split("/").pop()} (${editorTitle})` : editorTitle)
      : baseName(path));
    const tab: Tab = { path, providerId: id, el, dirty: false, writing: 0, edits: 0, backedUp: 0, tabEl: h("div.tab", { title: named?.tooltip ?? path }) };
    const closeBtn = h("span.tab-close", { onclick: (e: MouseEvent) => { e.stopPropagation(); this.close(tab); } }, "×");
    tab.tabEl.append(h("span.tab-label", {}, title), closeBtn);
    tab.tabEl.addEventListener("mousedown", (e) => {
      if (e.button === 1) { e.preventDefault(); this.close(tab); }
      else if (e.button === 0) this.show(tab);
    });
    tab.tabEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const run = (f: () => Promise<unknown>) => () => { f().catch((err) => console.error("closing tabs:", err)); };
      const n = (mode: CloseMode) => tabsToClose(this.tabs, tab, mode).length;
      this.showMenu({ x: e.clientX, y: e.clientY }, [
        { label: "Close", run: run(() => this.close(tab)) },
        { label: "Close Others", run: run(() => this.closeRelative(tab, "others")), disabled: n("others") === 0 },
        { label: "Close to the Right", run: run(() => this.closeRelative(tab, "right")), disabled: n("right") === 0 },
        { label: "Close All", run: run(() => this.closeRelative(tab, "all")) },
      ]);
    });
    if (this.remembering) this.closedWhileAwaiting.delete(path);
    this.tabs.push(tab);
    this.tabsEl.append(tab.tabEl);
    this.content.append(el);
    el.hidden = true;
    return tab;
  }

  private async resolveTab(tab: Tab, provider: EditorProvider) {
    const path = tab.path;
    const doc: EditorDocument = {
      path,
      absolutePath: this.io.resolve(path),
      readOnly: this.io.readOnly(path),
      readText: () => this.io.readText(path),
      readBytes: () => this.io.readBytes(path),
      writeText: (text) => this.ownWrite(tab, () => this.io.writeText(path, text)),
      writeBytes: (bytes) => this.ownWrite(tab, () => this.io.writeBytes(path, bytes)),
      setDirty: (d) => {
        // An editor's own change is the newest action now: Undo there takes it back, not the workspace step.
        // One whose editor holds a step of the workspace step checks that editor itself (WorkspaceUndo.editors).
        const owned = this.workspaceStep?.editors?.some((p) => this.key(p) === this.key(tab.path));
        if (d && this.workspaceStep && !this.viewOnly(tab) && !owned) { this.workspaceStep = null; this.showActions(); }
        tab.dirty = d;
        tab.tabEl.classList.toggle("dirty", d);
        if (d) tab.edits++;
        else this.dropBackup(tab);
      },
      // Read when the editor is made: a reopen in place gives the state from just before.
      get viewState() { return tab.view; },
      get restore() { return tab.restoring; },
    };
    tab.doc = doc;
    tab.provider = provider;
    await this.load(tab);
  }

  /** Reopens the tabs remembered for the current project (the active one is loaded, the
   *  others when they are first shown). Tabs already open stay. */
  async restore() {
    // The memory may wait for the project's file list (right after a start or an open): until it has answered, tabs
    // closed meanwhile (the welcome page at startup) are still noted, and nothing is stored over what is remembered.
    const gen = this.openedGen;
    const state = await this.memory?.load();
    // Another project opened meanwhile: its own restore brings its tabs back.
    if (gen !== this.openedGen) return;
    this.awaitingRestore = false;
    const closed = this.closedWhileAwaiting;
    this.closedWhileAwaiting = new Set();
    if (!state?.tabs.length) return;
    this.remembering = false;
    try {
      for (const { path, editor, view } of state.tabs) {
        if (this.tabs.some((t) => this.key(t.path) === this.key(path)) || closed.has(path) || !this.contributions.some((c) => c.id === editor) && !this.providers.has(editor)) continue;
        const tab = this.addTab(path, editor);
        tab.pending = true;
        tab.view = keptView(view);
      }
    } finally {
      this.remembering = true;
    }
    const active = this.tabs.find((t) => t.path === state.active) ?? this.tabs.find((t) => t.pending);
    if (active) this.show(active);
    // Nothing left to show (all closed meanwhile): what is remembered is still the old set.
    else if (closed.size) this.remember();
  }

  /** Stores the open tabs (with their editors' view states) for the project: on every tab change, and before the
   *  window closes or the tabs close for a project switch. */
  remember() {
    if (!this.remembering || this.awaitingRestore || !this.memory) return;
    this.memory.store({ tabs: this.tabs.map((t) => ({ path: t.path, editor: t.providerId, view: this.viewOf(t) })), active: this.active?.path });
  }

  /** What a tab's editor gives as its view state now; a tab not opened yet keeps the one it came back with. */
  private viewOf(t: Tab): unknown {
    // A tab in the background: its elements are hidden and a browser reads their scroll as 0, so the state taken when it
    // went to the background (show) stands.
    if (t.instance?.viewState && t.el.hidden && t.viewAtHide !== undefined) return t.viewAtHide.view;
    if (!t.instance?.viewState) return t.instance ? undefined : t.view;
    try { return keptView(t.instance.viewState()); } catch { return undefined; }
  }

  /** The file's size and time on disk now; undefined when that isn't known. */
  private async stampOf(path: string): Promise<Stamp | null | undefined> {
    return this.io.stat ? this.io.stat(path).catch(() => undefined) : undefined;
  }

  /** The key a file is known by (DocumentIO.key). */
  private key(path: string) {
    return this.io.key ? this.io.key(path) : path.replace(/\\/g, "/").toLowerCase();
  }

  /** The files a tab's editor shows: its own and those it watches (`key`: a file's key). */
  private shows(t: Tab, key: string) {
    return this.key(t.path) === key || !!t.instance?.watches?.some((w) => this.key(w) === key) || !!t.instance?.watchesPath?.(key);
  }

  private async load(tab: Tab) {
    // Set before anything is awaited: a save from now on may come after the editor read the file.
    tab.loading = true;
    tab.failed = false;
    tab.missed = new Set();
    try {
      // Right after an open the file list may still be read: an editor that started empty for a file not listed yet
      // would write its empty document over the real one.
      await this.io.filesReady?.(tab.path);
      if (!this.tabs.includes(tab)) return;
      tab.stamp = await this.stampOf(tab.path);
      const instance = await tab.provider!.resolve(tab.el, tab.doc!);
      // The tab was closed while its editor loaded: nobody would dispose it (GPU buffers, timers, listeners).
      if (!this.tabs.includes(tab)) { instance.dispose?.(); return; }
      tab.instance = instance;
      this.showActions();
      if (this.active === tab) tab.instance.focus?.();
    } catch (e) {
      tab.failed = true;
      tab.el.replaceChildren(errorView(`Could not open ${tab.path}: ${e}`));
    } finally {
      tab.loading = false;
    }
    // Saved while it loaded (an AI tool right after the project opened and brought this tab back, a
    // file still being written): what it shows may be from before. Opened again, or flagged.
    const missed = [...tab.missed ?? []];
    tab.missed = undefined;
    if (!this.tabs.includes(tab)) return;
    if (tab.failed ? missed.includes(this.key(tab.path)) : missed.some((k) => this.shows(tab, k))) {
      if (!this.unsaved(tab)) await this.reopen(tab);
      else this.flagConflict(tab);
    }
  }

  /** Files changed outside the app: their editors without unsaved changes, and those watching
   *  them, open the file again (in place); resolves with the paths whose editors have unsaved
   *  changes (left as they are). */
  async reload(paths: Set<string>): Promise<string[]> {
    const kept: string[] = [];
    const tabs = this.tabs.filter((x) => x.provider);
    // A sync is replacing the files (replaceFiles): it closes these tabs, and those it keeps are looked at after it. The
    // ones opened again since have read the new files.
    while (this.replacing) await this.replacing;
    for (const t of tabs) {
      if (!this.tabs.includes(t)) continue;
      if (t.loading) { for (const k of paths) t.missed?.add(k); continue; }
      if (![...paths].some((k) => this.shows(t, k)) && !(t.failed && paths.has(this.key(t.path)))) continue;
      if (this.unsaved(t)) {
        if (await this.mergeIn(t)) continue;
        // Unsaved changes stay. Only files the editor takes without touching them (imported art) are reloaded; its own file isn't.
        const safe = [...paths].filter((k) => this.key(t.path) !== k && this.shows(t, k) && t.instance?.reloadsWithEdits?.(k.toLowerCase()));
        const taken = t.instance?.reloadFile && safe.length ? (await Promise.all(safe.map((k) => t.instance!.reloadFile!(k.toLowerCase()).catch(this.notTaken(`reloading ${k} in`, t))))).every(Boolean) : false;
        // All taken in place (the trigger folders, merged with the unsaved changes): what the editor read is what is
        // on disk now, so its next save doesn't ask about them again.
        if (taken && t.stamp !== undefined) t.stamp = await this.stampOf(t.path);
        // (A tab a sync kept is named by the sync.)
        if (!t.replaced && (paths.has(this.key(t.path)) || [...paths].some((k) => this.shows(t, k) && !safe.includes(k)))) kept.push(t.path);
        continue;
      }
      const own = paths.has(this.key(t.path));
      const inPlace = !own && t.instance?.reloadFile
        ? (await Promise.all([...paths].filter((k) => this.shows(t, k)).map((k) => t.instance!.reloadFile!(k.toLowerCase()).catch(this.notTaken(`reloading ${k} in`, t))))).every(Boolean)
        : false;
      if (inPlace) t.stamp = await this.stampOf(t.path);
      else if (!this.tabs.includes(t)) continue;
      // Edited while the editor tried the files in place: the edit stays, as for a tab that had it before.
      else if (this.unsaved(t)) kept.push(t.path);
      else await this.reopen(t);
    }
    return kept;
  }

  /** Opens the editors of one file (of one provider, if given) again in place, in their tabs: what they show
   *  depends on more than the file (the graphics mode). Those with unsaved changes are left as they are; one still
   *  loading opens again once it's there (if it has none then); one not opened yet loads anew anyway. Resolves with
   *  how many were left for unsaved changes. */
  async reopenClean(path: string, providerId?: string): Promise<number> {
    const key = this.key(path);
    return (await this.reopenCleanWhere((t) => this.key(t.path) === key && (!providerId || t.providerId === providerId))).length;
  }

  /** reopenClean for the tabs `which` picks; resolves with the paths of those left for unsaved changes. */
  private async reopenCleanWhere(which: (t: Tab) => boolean): Promise<string[]> {
    const kept: string[] = [];
    for (const t of this.tabs.filter((x) => x.provider && which(x))) {
      // Closed while an earlier tab of this loop was opening again.
      if (!this.tabs.includes(t)) continue;
      if (t.loading) { t.missed?.add(this.key(t.path)); continue; }
      if (this.unsaved(t) || this.draftOf(t) !== null) { kept.push(t.path); continue; }
      await this.reopen(t);
    }
    return kept;
  }

  /** The graphics mode changed: the tabs showing the mode's art (graphicsModeReopens) open again in place, their
   *  view states kept. Resolves with the files of those left as they are for unsaved changes. */
  async followGraphicsMode(): Promise<string[]> {
    const kept = await this.reopenCleanWhere((t) => graphicsModeReopens(this.contributions.find((c) => c.id === t.providerId), t.path));
    return [...new Set(kept)];
  }

  /** reopen for a restore: the tab is made anew from `tab.restoring`, and may be unsaved once it is there. */
  private async reopenFrom(t: Tab) {
    if (t.instance) t.view = this.viewOf(t);
    t.conflict = undefined;
    t.instance?.dispose?.();
    t.instance = undefined;
    t.el.replaceChildren();
    await this.load(t);
  }

  /** Opens a tab's editor again in place (its file as it is now), where it was (its view state). */
  private async reopen(t: Tab) {
    if (t.instance) t.view = this.viewOf(t);
    t.conflict = undefined;
    t.replaced = false;
    t.instance?.dispose?.();
    t.instance = undefined;
    t.el.replaceChildren();
    t.doc?.setDirty(false);
    await this.load(t);
  }

  /** Runs one of a tab's own writes (or its save): saves meanwhile aren't another writer's. What
   *  the file is afterwards is the editor's own. */
  private own<T>(tab: Tab, f: () => Promise<T>): Promise<T> {
    const run = this.pending.track((async () => {
      tab.writing++;
      let r: T;
      try { r = await f(); } finally { tab.writing--; }
      if (tab.stamp !== undefined) tab.stamp = await this.stampOf(tab.path);
      return r;
    })());
    this.writes.add(run);
    const done = () => { this.writes.delete(run); };
    run.then(done, done);
    return run;
  }

  /** A document's write. One that isn't part of a save (the Import Manager writes its list after every change) waits
   *  while a sync replaces the files, and then asks as a save does. */
  private async ownWrite(tab: Tab, f: () => Promise<void>): Promise<void> {
    if (!tab.writing && this.replacing) {
      const instance = tab.instance;
      while (this.replacing) await this.replacing;
      if (!this.tabs.includes(tab) || tab.instance !== instance) throw new Error(`${baseName(tab.path)} wasn't written: its editor was closed.`);
      if (instance && !(await this.mayOverwrite(tab, instance))) throw new Error(`${baseName(tab.path)} wasn't written: the project was synced meanwhile.`);
    }
    return this.own(tab, f);
  }

  /** The editors' writes and saves under way. */
  private writes = new Set<Promise<unknown>>();
  /** While a sync replaces the project's files (replaceFiles): resolves when it is through. Saves wait for it. */
  private replacing: Promise<void> | null = null;
  /** The syncs under way, told of every save. */
  private replaces = new Set<{ saved(t: Tab): void }>();

  /** For what replaces the project's files under the open editors (a sync from a map; see FilesReplace). `touched`:
   *  whether a tab's file is among those (a tab of another file keeps its unsaved changes, unasked). `ask`: the question
   *  about the unsaved work they would be replaced under; null asks nothing (agreed already, the editors closed). */
  replaceFiles(touched: (path: string) => boolean, ask: ((work: ReplaceWork) => Promise<boolean>) | null): FilesReplace {
    // What the user agreed to lose, as it was when asked: a tab edited since isn't in it any more.
    const agreed = new Map<Tab, string>();
    const saved = new Set<string>();
    const watch = { saved: (t: Tab) => { if (touched(t.path)) saved.add(t.path); } };
    this.replaces.add(watch);
    /** The unsaved work of a tab (a file's changes, a draft) as a text that changes with it; null: none. */
    const workOf = (t: Tab): string | null => {
      this.commitField(t);
      const dirty = this.unsaved(t), draft = this.draftOf(t) !== null;
      return dirty || draft ? `${t.edits} ${draft ? t.instance?.draftMark?.() ?? "" : ""}` : null;
    };
    let release: (() => void) | null = null;
    const letGo = () => { release?.(); release = null; };
    /** The project (openedGen) whose tabs `close` closed, until `restore` brings them back. */
    let closedIn: number | null = null;
    return {
      run: async (write) => {
        for (;;) {
          if (this.replacing) { await this.replacing; continue; }
          // A save under way lands first, and is asked about like the rest.
          if (this.writes.size) { await Promise.allSettled([...this.writes]); continue; }
          if (!ask) break;
          const work = this.tabs.filter((t) => touched(t.path)).map((t) => ({ t, mark: workOf(t) })).filter((w) => w.mark !== null && agreed.get(w.t) !== w.mark);
          if (!work.length && !saved.size) break;
          const also = [...saved];
          // One saved while the question is open is asked about again.
          saved.clear();
          if (!(await ask({ unsaved: [...new Set(work.map((w) => w.t.path))], saved: also }))) return null;
          for (const w of work) agreed.set(w.t, w.mark!);
        }
        this.replacing = new Promise<void>((done) => { release = () => { this.replacing = null; done(); }; });
        try { return { value: await write() }; } catch (e) { letGo(); throw e; }
      },
      close: async () => {
        const kept: Tab[] = [];
        await this.closeTabs((t) => {
          const mark = workOf(t);
          if (mark === null || (touched(t.path) && agreed.get(t) === mark)) return true;
          kept.push(t);
          return false;
        }, () => {
          // What was remembered before they closed stays until restore(): a kept tab shown now isn't all there is.
          if (!this.awaitingRestore) { closedIn = this.openedGen; this.awaitingRestore = true; }
        });
        const stale: string[] = [];
        for (const t of kept) {
          if (!touched(t.path)) continue;
          stale.push(t.path);
          if (!t.dirty || (await this.mergeIn(t)) || !this.tabs.includes(t)) continue;
          t.replaced = true;
          this.flagConflict(t, "The project was synced from a map while you had unsaved changes here.");
        }
        letGo();
        return stale;
      },
      end: () => {
        letGo();
        this.replaces.delete(watch);
        if (closedIn === this.openedGen) this.awaitingRestore = false;
      },
    };
  }

  /** Every editor commits what it holds back (a debounced edit, a field being typed in), as before a save. */
  flushAll() {
    for (const t of this.tabs) this.flush(t);
  }

  /** Whether a tab may save: when its file changed on disk since the editor read or last wrote it
   *  (another program, git, a tool it didn't hear of), only if the user says so. */
  private async mayOverwrite(t: Tab, instance: EditorInstance): Promise<boolean> {
    if (t.replaced) {
      const r = await this.confirm(`The project was synced from a map while ${baseName(t.path)} had unsaved changes. Saving writes over what the sync brought with what this editor has.`, "Overwrite", "Cancel");
      if (r !== "Overwrite" || !this.tabs.includes(t) || t.instance !== instance) return false;
      t.replaced = false;
      return true;
    }
    if (t.stamp === undefined) return true;
    const now = await this.stampOf(t.path);
    if (!this.tabs.includes(t) || t.instance !== instance) return false;
    if (now === undefined || sameStamp(now, t.stamp)) return true;
    const name = baseName(t.path);
    const r = await this.confirm(`${name} changed on disk since this editor read it${now ? "" : " (it was deleted)"}. Saving writes over that change with what the editor has.`, "Overwrite", "Cancel");
    return r === "Overwrite";
  }

  /** Saves a tab (asking first if its file changed on disk meanwhile). False: not saved.
   *  Serialized per tab: `EditorInstance.save` and `mergeOutside` must not await `editors.save*` on the same tab (deadlock). */
  private saveTab(t: Tab, when?: () => boolean): Promise<boolean> {
    const instance = t.instance;
    const live = () => !!instance?.save && this.tabs.includes(t) && t.instance === instance;
    const prev = t.saving ?? Promise.resolve();
    const run = prev.catch(() => {}).then(async (): Promise<boolean> => {
      do {
        // Saved while a sync replaces the files it would be lost: saved after the sync, asking first.
        while (this.replacing) await this.replacing;
        if (!live()) return false;
        // What was typed a moment ago is saved with the rest (and isn't left unsaved after the save).
        this.commitField(t);
        this.flush(t);
        if (!live()) return false;
        if (when && !when()) return false;
        if (instance!.mergeOutside && t.stamp !== undefined) {
          const now = await this.stampOf(t.path);
          if (!live()) return false;
          if (now !== undefined && !sameStamp(now, t.stamp)) await this.mergeIn(t);
          if (!live()) return false;
        }
        if (!(await this.mayOverwrite(t, instance!))) return false;
        if (!live()) return false;
        // Typed while the question about the file on disk was open.
        this.flush(t);
        if (!live()) return false;
      } while (this.replacing);
      await this.own(t, () => instance!.save!());
      for (const r of this.replaces) r.saved(t);
      if (live()) this.resolved(t);
      return true;
    });
    const tail = run.then(
      () => { if (t.saving === tail) t.saving = undefined; },
      () => { if (t.saving === tail) t.saving = undefined; },
    );
    t.saving = tail;
    return run;
  }

  /** A project file was saved inside the app (another editor, a tool, a sync). Editors of it
   *  other than the writer open it again, or, with unsaved changes, say so and offer to; editors
   *  watching it (`EditorInstance.watches`) open again when they have no unsaved changes. */
  async fileSaved(path: string) {
    const key = this.key(path);
    for (const t of this.tabs.filter((x) => x.provider && x.writing === 0)) {
      // Closed while an earlier tab of this loop was reloading.
      if (!this.tabs.includes(t)) continue;
      // Still loading: it may have read the file before this save. Looked at once it's there.
      if (t.loading) { t.missed?.add(key); continue; }
      const own = this.key(t.path) === key;
      // Its editor couldn't be created, perhaps because the file wasn't there yet: it is now.
      if (!t.instance) { if (own && t.failed) await this.reopen(t); continue; }
      if (!this.shows(t, key)) continue;
      if (!this.unsaved(t)) {
        const inPlace = await t.instance!.reloadFile?.(key.toLowerCase()).catch(this.notTaken(`reloading ${key} in`, t));
        if (inPlace) t.stamp = await this.stampOf(t.path);
        else if (!this.tabs.includes(t) || !t.instance) continue;
        // Edited while the editor tried the file in place: the edit stays, as for a tab that had it before.
        else if (this.unsaved(t)) { if (own) this.flagConflict(t); }
        else await this.reopen(t);
        continue;
      }
      if (await this.mergeIn(t)) continue;
      // A watched file the editor takes with unsaved changes too (the trigger folders' files, saved in the text editor).
      if (!own && t.instance?.reloadsWithEdits?.(key.toLowerCase()) && t.instance.reloadFile) {
        if (await t.instance.reloadFile(key.toLowerCase()).catch(this.notTaken(`reloading ${key} in`, t))) t.stamp = await this.stampOf(t.path);
        continue;
      }
      if (own) this.flagConflict(t);
    }
  }

  /** Lets a tab with unsaved changes take a change on disk into them (`EditorInstance.mergeOutside`); true when it
   *  did: what is on disk is then what it has read. */
  private async mergeIn(t: Tab): Promise<boolean> {
    if (!t.instance?.mergeOutside) return false;
    // What was typed a moment ago is an edit the change is merged with.
    this.commitField(t);
    this.flush(t);
    // Taken before the editor reads: a write after this one is seen as another change.
    const stamp = await this.stampOf(t.path);
    if (!(await t.instance?.mergeOutside?.().catch(this.notTaken("merging the outside change into", t)))) return false;
    if (t.stamp !== undefined) t.stamp = stamp;
    t.replaced = false;
    this.resolved(t);
    return true;
  }

  /** The bar saying that something else saved the tab's file while it has unsaved changes. */
  private flagConflict(t: Tab, text = "This file was saved by another editor or tool while you have unsaved changes here.") {
    if (t.conflict) return;
    const bar: HTMLElement = h("div.editor-conflict", {},
      h("span", {}, text),
      h("button", { onclick: () => void this.reopen(t) }, "Reload (discard mine)"),
      h("button", { title: "Saving here overwrites the other save", onclick: () => void (async () => {
        bar.remove();
        t.conflict = undefined;
        t.replaced = false;
        // Chosen: the next save doesn't ask again about this change.
        if (t.stamp !== undefined) t.stamp = await this.stampOf(t.path);
      })() }, "Keep mine"));
    t.conflict = bar;
    t.el.prepend(bar);
  }

  async save() {
    const t = this.active;
    if (t) await this.saveTab(t);
  }

  /** After a tab's own save: its "saved elsewhere" bar is answered (the file is now its own). */
  private resolved(t: Tab) {
    t.conflict?.remove();
    t.conflict = undefined;
  }

  async closeActive() {
    if (this.active) await this.close(this.active);
  }

  /** Close Others / to the Right / All, relative to a tab (the active one by default). Each goes through close(), so a
   *  tab with unsaved changes asks first and a cancelled question leaves it and the tabs after it open. */
  async closeRelative(from: Tab | null | undefined = this.active, mode: CloseMode): Promise<boolean> {
    if (!from) return true;
    return closeInOrder(tabsToClose(this.tabs, from, mode), (t) => this.close(t));
  }

  /** Closes tabs whose files no longer exist (e.g. after a sync). */
  async closeWhere(pred: (path: string) => boolean) {
    for (const t of this.tabs.filter((t) => pred(t.path))) await this.close(t, true);
  }

  /** Saves the editors of one file that have unsaved changes; resolves with how many were saved. */
  async saveFile(path: string): Promise<number> {
    const key = this.key(path);
    let n = 0;
    for (const t of this.tabs.filter((x) => this.key(x.path) === key)) {
      // Closed while an earlier one was saving.
      if (!this.tabs.includes(t)) continue;
      this.commitField(t);
      if (this.unsaved(t) && (await this.saveTab(t, () => this.unsaved(t)))) n++;
    }
    return n;
  }

  /** Saves the editors whose only unsaved change is view state (EditorInstance.viewOnlyUnsaved): the normal save. */
  async saveViewOnly(): Promise<number> {
    let n = 0;
    for (const t of [...this.tabs]) {
      if (!this.tabs.includes(t) || !t.dirty) continue;
      // Asked after the flush, so held-back edits count as the changes they are.
      this.flush(t);
      if (t.instance?.viewOnlyUnsaved?.() && (await this.saveTab(t, () => t.dirty && !!t.instance?.viewOnlyUnsaved?.()))) n++;
    }
    return n;
  }

  /** Saves every editor with unsaved changes; resolves with how many were saved. */
  async saveAll(): Promise<number> {
    let n = 0;
    for (const t of [...this.tabs]) {
      if (!this.tabs.includes(t)) continue;
      // A field typed in but not left yet has changes its tab doesn't know of.
      this.commitField(t);
      if (this.unsaved(t) && (await this.saveTab(t, () => this.unsaved(t)))) n++;
    }
    return n;
  }

  // ---- hot exit (lib/hotexit.ts) --------------------------------------------------------------------------------

  private queued(work: () => Promise<unknown>): Promise<void> {
    const next = this.backupQueue.then(work).then(() => {}, (e) => console.error("keeping unsaved changes:", e));
    this.backupQueue = next;
    return next;
  }

  private dropBackup(t: Tab) {
    const file = t.backupFile;
    // An edit after this is kept anew.
    t.backedUp = 0;
    t.backupNotBefore = undefined;
    if (!file) return;
    t.backupFile = undefined;
    const store = this.backups;
    if (store) void this.queued(() => store.remove(file));
  }

  /** Keeps a snapshot of every editor with unsaved changes that has edits since its last one (`EditorInstance.backup`).
   *  Called every few seconds (`throttled`: a tab whose last snapshot was big or slow waits, `backupWait`); asked for
   *  without it, every tab with edits is kept now. */
  backupUnsaved(throttled = false): Promise<void> {
    const store = this.backups, folder = store?.folder();
    if (!store || !folder) return Promise.resolve();
    for (const t of this.tabs) {
      if (!t.dirty || t.loading || t.edits === t.backedUp || !t.instance?.backup || t.path.startsWith("w3:")) continue;
      const file = joinPath(folder, backupName(t.providerId, t.path));
      if (this.held.has(file)) continue;
      // After a big or slow snapshot the next waits (backupWait): a map being painted isn't stopped every 3 seconds.
      if (throttled && t.backupNotBefore !== undefined && Date.now() < t.backupNotBefore) continue;
      const began = performance.now();
      let data: string | object | null, bytes: Uint8Array;
      try {
        data = t.instance.backup();
        if (data === null) continue;
        bytes = backupBytes({ path: t.path, editor: t.providerId, saved: t.stamp?.hash ?? null, time: Date.now(), data });
      } catch (e) { console.error(`keeping the unsaved changes of ${t.path}:`, e); continue; }
      const edits = t.edits;
      t.backupNotBefore = Date.now() + backupWait(bytes.length, performance.now() - began);
      t.backedUp = edits;
      t.backupFile = file;
      // A save or close queued after this removes it again.
      void this.queued(async () => {
        try { await store.write(file, bytes); } catch (e) { t.backedUp = 0; throw e; }
      });
    }
    return this.backupQueue.then(() => {});
  }

  /** The snapshots the open project has from before, held until `restoreBackups` or `discardBackups` decides. */
  async leftBackups(): Promise<{ file: string; backup: Backup }[]> {
    if (!this.backups) return [];
    // What this session's tabs wrote isn't left over.
    const own = new Set(this.tabs.map((t) => t.backupFile));
    const found = (await readBackups(this.backups)).filter((b) => !own.has(b.file));
    for (const b of found) this.held.add(b.file);
    return found;
  }

  async discardBackups(found: readonly { file: string }[]): Promise<void> {
    for (const { file } of found) {
      this.held.delete(file);
      const store = this.backups;
      if (store) await this.queued(() => store.remove(file));
    }
  }

  /** Opens each snapshot's editor and gives it the changes back. One that can't be keeps its snapshot; the reasons. */
  async restoreBackups(found: readonly { file: string; backup: Backup }[]): Promise<string[]> {
    const failed: string[] = [];
    for (const { file, backup } of found) {
      try {
        await this.open(backup.path, backup.editor);
        const tab = this.tabs.find((t) => t.path === backup.path && t.providerId === backup.editor);
        if (!tab) throw new Error("its editor didn't open");
        // A tab brought back with the project loads when shown, without anyone waiting for it.
        for (let i = 0; i < 1200 && this.tabs.includes(tab) && !tab.instance && !tab.failed; i++) await new Promise((r) => setTimeout(r, 100));
        if (!tab.instance) throw new Error("its editor didn't open");
        if (!tab.instance.restoreBackup && !tab.instance.restoresOnOpen) throw new Error("its editor can't take unsaved changes back");
        if (this.unsaved(tab)) throw new Error("it has unsaved changes already: save or close it, then open the project again");
        const stamp = await this.stampOf(tab.path);
        if (tab.instance.restoreBackup) await tab.instance.restoreBackup(typeof backup.data === "string" ? backup.data : JSON.stringify(backup.data));
        else {
          tab.restoring = backup.data;
          try { await this.reopenFrom(tab); } finally { tab.restoring = undefined; }
          const opened = tab.instance as EditorInstance | undefined;
          if (!opened || opened.restoreFailed !== undefined) throw new Error(opened?.restoreFailed ?? "its editor didn't open");
        }
        this.held.delete(file);
        // The tab's next snapshot goes into the same file; until then this one stays.
        tab.backupFile = file;
        tab.backedUp = 0;
        // Nothing unsaved came of it (the files hold it already): not to be offered again.
        if (!tab.dirty) this.dropBackup(tab);
        if (!tab.instance.restoreMergesDisk && backup.saved !== null && stamp?.hash !== undefined && stamp.hash !== backup.saved) this.flagConflict(tab);
      } catch (e) {
        failed.push(`${backup.path}: ${e instanceof Error ? e.message : e}`);
      }
    }
    return failed;
  }

  /** Before switching projects: asks once about unsaved changes (save all, discard, cancel),
   *  then closes every editor. False when cancelled (nothing closed). */
  async closeAllAsking(): Promise<boolean> {
    for (const t of this.tabs) this.commitField(t);
    // Drafts first: a Cancel there leaves everything as it is, nothing saved either.
    if (!(await this.mayDropDrafts([...this.tabs]))) return false;
    const dirty = this.tabs.filter((t) => this.unsaved(t));
    if (dirty.length) {
      const names = dirty.map((t) => baseName(t.path)).join(", ");
      const r = await this.confirm(`Unsaved changes in ${dirty.length === 1 ? names : `${dirty.length} files (${names})`}. Save before closing?`,
        "Save All", "Don't Save", "Cancel");
      if (r === "Save All") {
        // One not saved (its file changed on disk and overwriting it was refused): nothing closes.
        let all = true;
        for (const t of dirty) if (t.instance?.save && !(await this.saveTab(t))) all = false;
        if (!all) return false;
      } else if (r !== "Don't Save") return false;
    }
    await this.closeAll();
    return true;
  }

  /** Closes every editor (e.g. for a project switch: the project's tabs stay remembered). */
  closeAll(): Promise<void> {
    return this.closeTabs(() => true);
  }
  /** closeAll for the tabs `which` picks, each asked right before it closes. `closed`: called once they are, before
   *  another tab is shown (and the open tabs are remembered). */
  private async closeTabs(which: (t: Tab) => boolean, closed?: () => void) {
    // Where each editor was, before they go.
    this.remember();
    this.remembering = false;
    this.closingAll = true;
    try {
      for (const t of [...this.tabs]) if (which(t)) await this.close(t, true);
    } finally {
      this.closingAll = false;
      this.remembering = true;
    }
    closed?.();
    // Told once, at the end: no tab was shown meanwhile (a remembered one not opened yet would have started its editor
    // and its extension just to be closed). A tab that came in during the closing is shown.
    if (this.closedActive && !this.active) {
      const next = this.tabs[0];
      if (next) this.show(next);
      else {
        this.empty.hidden = false;
        this.onDidChangeActive.fire(null);
      }
    }
    this.closedActive = false;
  }
  /** `closeAll` is under way: closing the shown tab doesn't show another. */
  private closingAll = false;
  /** The shown tab was closed by `closeAll`: its end tells that nothing is shown. */
  private closedActive = false;

  /** True when the tab is gone (closed here or meanwhile), false when closing it was cancelled. */
  private async close(tab: Tab, force = false): Promise<boolean> {
    if (!this.tabs.includes(tab)) return true;
    // A field still being typed in counts as a change: closing would drop it without asking (the focus leaving
    // doesn't matter here, the tab goes away).
    if (!force) this.commitField(tab);
    if (!force && !(await this.mayDropDrafts([tab]))) return false;
    if (!force && this.unsaved(tab)) {
      const r = await this.confirm(`Save changes to ${tab.path}?`, "Save", "Don't Save");
      if (r === "Save" && tab.instance?.save) { if (!(await this.saveTab(tab))) return !this.tabs.includes(tab); }
      else if (r !== "Don't Save") return false;
    }
    // Closed by something else while the question was open: splice(-1) would take another tab.
    const i = this.tabs.indexOf(tab);
    if (i < 0) return true;
    // Saved or given up: nothing of it is to come back.
    this.dropBackup(tab);
    tab.instance?.dispose?.();
    tab.instance = undefined;
    tab.el.remove();
    tab.tabEl.remove();
    this.tabs.splice(i, 1);
    if (this.awaitingRestore && this.remembering) this.closedWhileAwaiting.add(tab.path);
    if (this.active === tab) {
      this.active = null;
      this.showActions();
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (this.closingAll) this.closedActive = true;
      else if (next) this.show(next);
      else {
        this.empty.hidden = false;
        this.onDidChangeActive.fire(null);
      }
    }
    this.remember();
    return true;
  }

  private show(tab: Tab) {
    // The tab going to the background gives its view state while it is still in front.
    const leaving = this.active;
    if (leaving && leaving !== tab && leaving.instance?.viewState && !leaving.el.hidden) leaving.viewAtHide = { view: this.viewOf(leaving) };
    if (tab.viewAtHide) tab.viewAtHide = undefined;
    this.active = tab;
    this.empty.hidden = true;
    for (const t of this.tabs) {
      t.el.hidden = t !== tab;
      t.tabEl.classList.toggle("active", t === tab);
    }
    tab.tabEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    tab.instance?.focus?.();
    this.showActions();
    this.onDidChangeActive.fire({ path: tab.path, editor: tab.providerId });
    this.remember();
    if (tab.pending) {
      tab.pending = false;
      this.provider(tab.providerId, tab.path).then((p) => this.resolveTab(tab, p),
        (e) => { tab.failed = true; tab.el.replaceChildren(errorView(`Could not open ${tab.path}: ${e instanceof Error ? e.message : e}`)); });
    }
  }
}
