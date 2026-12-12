import { openTarget, realFiles, virtualTab } from "../lib/projectview";
import { adoptOldTabKeys, tabsKey } from "./tabmemory";
import { layoutKey, readLayout, writeLayout } from "./viewmemory";
import { timeLimit } from "./timelimit";
import { convertFlatTerrain } from "./layoutconvert";
import { followGraphicsMode } from "./graphicsmode";
import type { CommandContribution, W3Api } from "../extensions/api";
import { ExtensionHost, type ExtensionRecord } from "../extensions/host";
import { disableOrder, enableOrder, type Undo } from "../extensions/contributions";

/** What enabling or disabling an extension did (Workbench.setExtensionEnabled). */
export interface ExtensionToggle {
  result: "done" | "cancelled" | "reload";
  /** The extensions enabled or disabled, in the order they were. */
  changed: string[];
  errors: string[];
}
import { McpTools } from "../extensions/mcp";
import { ProjectTrust, type TrustState } from "./trust";
import { pickAgainMessage, readReachable, samePath } from "../lib/reach";
import { backendInvoke } from "./trackedinvoke";
import { invoke, listen, NotUtf8Error, readBytes, readText, writeBytes, writeText } from "./backend";
import { CommandService } from "./commands";
import { conflictsOf, eventChord, isViewBinding, keyLabel, KeybindingService, mouseChord, normalizeKey, physicalChord, REDO_COMMAND, setLayoutKeyNames, targetContext, UNDO_BINDINGS, UNDO_COMMAND, UNDO_CONTEXT, undoStepOf } from "../lib/keybindings";
import { h, showContextMenu } from "./dom";
import { MenuBar } from "./menubar";
import { menuTree, whyBlocked } from "./menus";
import { isFilesProject, noMapSentence } from "../lib/projectkind";
import { TitleBar } from "./titlebar";
import { createWindowEdges } from "./window-edges";
import { EditorService, type OpenEditors } from "./editors";
import { GAME_SCHEME, GameService } from "./game";
import { Notifications, Progress } from "./notifications";
import { OutputPanel } from "./output";
import { QuickInput } from "./quickinput";
import { StatusBar } from "./statusbar";
import { ViewService } from "./views";
import { PROJECT_SETTINGS, SettingsService, WorkspaceService } from "./workspace";
import { baseName, isFullPath, joinPath, separatorOf } from "../lib/paths";
import { BACKUP_FOLDER } from "../lib/hotexit";
import { settleRounds } from "../lib/settle";

/** Shows the mouse pointer before a native dialog (see ui_show_cursor in the backend). */
const showCursor = () => invoke("ui_show_cursor").catch(() => {});

const TEXT_EXT = /\.(j|lua|ai|txt|wts|json|toml|fdf|toc|slk|md|csv|ini|xml|html|css|js|ts|gitignore|gitattributes)$/i;

const TRUST_YES = "Yes, I trust the authors", TRUST_NO = "No, open without them";

/** What the user's "don't care about undo steps" tells AI clients. */
const UNDO_NOTE = "The user doesn't need undo steps for this work: don't plan around them, skip begin_edit unless it helps you, split the work however is quickest, and don't mention undo.";

export class Workbench {
  readonly commands = new CommandService();
  /** Keys of the commands: their defaults and the user's keybindings.json (in the settings folder). */
  readonly keybindings = new KeybindingService(this.commands, {
    readText,
    writeText,
    exists: (path) => invoke<boolean>("fs_exists", { path }),
  });
  readonly views = new ViewService();
  readonly settings = new SettingsService();
  readonly workspace = new WorkspaceService(this.settings);
  readonly output = new OutputPanel();
  readonly game = new GameService(this.settings);
  readonly mcp = new McpTools({
    activate: (event) => this.host.fire(event),
    // A list that couldn't be read is read once more; failing again, the tool runs all the same (project info, opening
    // another project, reads): what decides by the list (projectWithFiles, the edit log's "absent") refuses on its own.
    ready: async () => {
      if (!this.workspace.project()) return;
      await this.workspace.filesReady().catch(() => this.workspace.refresh().catch(() => {}));
    },
    note: (name) => (name === "begin_edit" && this.settings.get<boolean>("mcp.ignoreUndoSteps", false) === true ? UNDO_NOTE : undefined),
    allowed: ({ source, readOnly, needs }) => (readOnly || this.settings.get<boolean>("mcp.writeTools", false) === true)
      // A project's own tools only while that project is trusted (trust.ts), and the user let them in.
      && (source !== "project" || (this.settings.get<boolean>("mcp.projectTools", false) === true && this.trust.isTrusted()))
      && (!needs || this.settings.get<boolean>(needs, false) === true),
    noMap: () => {
      const p = this.workspace.project();
      return p && isFilesProject(p) ? noMapSentence(p.root, "work on") : undefined;
    },
    activity: () => this.progress.current()?.replace(/[….]+$/, ""),
    whyUnavailable: (id) => {
      const e = this.host.extensions.find((x) => x.manifest.id === id);
      return e?.error ? `${e.manifest.name} ${e.error}.` : undefined;
    },
    log: (line) => this.log.append(line),
  });
  readonly editors: EditorService;
  readonly statusBar: StatusBar;
  private menuBar: MenuBar;
  private titleBar: TitleBar;
  readonly notifications: Notifications;
  readonly quickInput: QuickInput;
  readonly progress: Progress;
  readonly host: ExtensionHost;
  readonly api: W3Api;
  private log = this.output.channel("Extension Host");
  /** Workspace Trust: a project's own extensions run only in a folder the user trusts. */
  readonly trust = new ProjectTrust({
    get: (root) => invoke<TrustState>("workspace_trust", { root }),
    set: (root, trusted) => invoke("workspace_trust_set", { root, trusted }),
    ask: async (root, signal) => {
      const answer = await this.notifications.show("warning",
        `Do you trust the authors of the extensions in this folder? ${joinPath(root, ".w3proj", "extensions")} has extensions of its own, which run with all of Studio's rights: they can read and change any file and start programs. Trust it only if you know where it comes from; otherwise it opens without them.`,
        [TRUST_YES, TRUST_NO], undefined, undefined, signal);
      return answer === TRUST_YES ? true : answer === TRUST_NO ? false : undefined;
    },
    load: (root) => this.loadProjectExtensions(root),
    current: () => this.workspace.project()?.root ?? null,
    log: (line) => this.log.append(line),
  });

  constructor(root: HTMLElement) {
    const isGame = (p: string) => p.startsWith(GAME_SCHEME);
    const gamePath = (p: string) => p.slice(GAME_SCHEME.length);
    this.editors = new EditorService({
      tab: (p) => virtualTab(p, this.workspace.files()),
      resolve: (p) => (p.startsWith("w3:") || isGame(p) ? null : this.workspace.resolve(p)),
      readOnly: isGame,
      // A tab of a file outside the project remembered from an earlier session: asked for again (lib/reach.ts).
      readText: async (p) => {
        if (!isGame(p)) return isFullPath(p) ? this.reachable(p, (q) => this.workspace.readText(q)) : this.workspace.readText(p);
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(await this.game.read(gamePath(p)));
        } catch (e) {
          if (e instanceof TypeError) throw new NotUtf8Error(p);
          throw e;
        }
      },
      readBytes: (p) => (isGame(p) ? this.game.read(gamePath(p)) : isFullPath(p) ? this.reachable(p, (q) => this.workspace.readBytes(q)) : this.workspace.readBytes(p)),
      stat: async (p) => (p.startsWith("w3:") || isGame(p) ? undefined : this.workspace.statHashed(p)),
      writeBytes: async (p, b) => {
        if (isGame(p)) throw new Error("game files are read-only");
        await this.workspace.writeBytes(p, b);
      },
      writeText: async (p, t) => {
        if (isGame(p)) throw new Error("game files are read-only");
        await this.workspace.writeText(p, t);
        // Settings edited as JSON take effect on save, and so do keys.
        if (p === this.settings.settingsPath()) { await this.settings.load(p); this.settings.warnIssues("user"); }
        if (p === this.keybindings.filePath()) await this.keybindings.load(p);
        const project = this.workspace.project();
        if (project && (p === PROJECT_SETTINGS || p === this.settings.projectSettingsPath())) { await this.settings.loadProject(project.root); this.settings.warnIssues("project"); }
      },
      key: (p) => this.workspace.key(p),
      // A game file needs no project list. A project file whose list can't be read doesn't open (its editor couldn't
      // tell new from unlisted); a virtual document or one outside the project (settings.json) opens all the same.
      filesReady: async (p) => {
        if (isGame(p) || !this.workspace.project()) return;
        await this.workspace.filesReady().catch((e) => {
          if (!p.startsWith("w3:") && !isFullPath(p)) throw e;
        });
      },
    }, this.workspace.pending);
    // Snapshots of unsaved changes (lib/hotexit.ts), written past the workspace: they are no project files.
    this.editors.backups = {
      folder: () => { const root = this.workspace.project()?.root; return root ? joinPath(root, ...BACKUP_FOLDER) : null; },
      list: (folder) => invoke<string[]>("fs_list_tree", { path: folder }).catch(() => []),
      read: (file) => invoke<string>("fs_read_text", { path: file }),
      write: async (file, bytes) => {
        const root = file.replace(/[\\/]build[\\/]unsaved[\\/][^\\/]+$/, "");
        await invoke("fs_mkdir", { root, path: file.replace(/[\\/][^\\/]+$/, "") });
        await writeBytes(file, bytes);
      },
      remove: async (file) => {
        if (await invoke<boolean>("fs_exists", { path: file })) await invoke("fs_delete", { root: file.replace(/[\\/]build[\\/]unsaved[\\/][^\\/]+$/, ""), path: file });
      },
    };
    setInterval(() => void this.editors.backupUnsaved(true), 3000);
    this.statusBar = new StatusBar((c) => this.run(c));
    this.progress = new Progress(this.statusBar.progress);

    const main = h("div.main", {}, this.views.activityBar, this.views.sidebar, h("div.editor-column", {}, this.editors.root, this.output.root));
    // The menus show each command's key in effect (the user's, else its default).
    this.menuBar = new MenuBar(() => menuTree(this.commands.all().map((c) => ({ ...c, keybinding: this.keybindings.primaryKey(c.id) }))), (c) => this.run(c),
      (when) => this.blockedNow(when));
    this.titleBar = new TitleBar(this.menuBar.root, () => this.run("workbench.commandPalette"));
    // A field's text typed and not yet taken (no change event before Alt+F4) counts: it's committed first.
    this.titleBar.guardClose(() => { this.editors.commitFields(); return this.editors.unsavedPaths().length + (this.editors.holdsDrafts() ? 1 : 0); },
      () => this.editors.closeAllAsking(), () => this.editors.remember());
    this.workspace.onDidChange.on(() => this.titleBar.show(this.workspace.project()?.name ?? null));
    this.workspace.onDidChange.on(() => this.warnUnreadable());
    root.append(this.titleBar.root, main, this.statusBar.root, createWindowEdges());
    this.notifications = new Notifications(root);
    // A settings file that is there but can't be read is never written over: said where the user sees it.
    this.settings.warn = (m) => void this.notifications.show("warning", m);
    this.keybindings.warn = (m) => void this.notifications.show("warning", m);
    this.keybindings.onDidChange(() => this.menuBar.render());
    this.quickInput = new QuickInput(root);

    this.api = this.createApi();
    this.host = new ExtensionHost(this.api, (rec) => this.applyContributions(rec), (l) => this.log.append(l),
      (id) => this.settings.get<string[]>("extensions.disabled", []).includes(id));
    this.editors.associations = () => this.settings.get<Record<string, string>>("editorAssociations", {});
    const fire = (event: string) => this.host.fire(event);
    this.commands.activate = fire;
    this.views.activate = fire;
    this.editors.activate = fire;
    this.views.run = (c) => this.run(c);
    // A files project has no map: the commands and side-bar views that need one are held back (api.ts `when: "map"`).
    this.commands.refuse = (info) => {
      const p = this.workspace.project();
      return info.when === "map" && p && isFilesProject(p) ? noMapSentence(p.root, `work on (${info.title})`) : undefined;
    };
    this.editors.notOffered = (c) => c.when === "map" && isFilesProject(this.workspace.project());
    this.views.hidden = (c) => c.when === "map" && isFilesProject(this.workspace.project());
    this.workspace.onDidChange.on(() => this.views.refreshContainers());
    this.views.settingsTitle = () => { const key = this.keybindings.primaryKey("w3.settings.open"); return key ? `Open Settings (${keyLabel(key)})` : "Open Settings"; };
    this.editors.confirm = (m, ...a) => this.notifications.show("warning", m, a);
    this.editors.showMenu = (at, items) => showContextMenu(at, items);
    followGraphicsMode({ get: () => this.settings.get<string>("game.graphicsMode"), onDidChange: (l) => this.settings.onDidChange(l),
      follow: () => this.editors.followGraphicsMode(), save: (p) => this.editors.saveFile(p), reopen: (p) => this.editors.reopenClean(p),
      ask: (m, ...a) => this.notifications.show("info", m, a) });
    this.editors.whyUnavailable = (id) => {
      const e = this.host.extensions.find((x) => x.manifest.id === id);
      if (!e) return undefined;
      if (e.disabled) return `${e.manifest.name} is disabled ("extensions.disabled").`;
      return e.error ? `${e.manifest.name} ${e.error}.` : undefined;
    };
    this.editors.fallback = async (path) => {
      if (path.startsWith("w3:")) throw new Error(`unknown virtual document ${path}`);
      if (TEXT_EXT.test(path)) return "w3.textEditor";
      const read = isGame(path) ? this.game.read(gamePath(path)) : this.workspace.readBytes(path);
      const bytes = await read.catch(() => new Uint8Array());
      const sample = bytes.subarray(0, 4096);
      return sample.includes(0) ? "w3.hexViewer" : "w3.textEditor";
    };
    // Open tabs are remembered per project in the webview's storage (this machine only, not
    // in the project): files that are gone by the next start are left out.
    const memoryKey = () => {
      const root = this.workspace.project()?.root;
      return root ? tabsKey(root) : null;
    };
    this.editors.memory = {
      load: async () => {
        // Right after a start or an open the file list may still be read: a tab whose file isn't listed yet isn't gone
        // (taken so, every tab was dropped and the empty list stored over the remembered one). A list that can't be read
        // tells nothing: the tabs all come back (their editors say why they can't open) and stay remembered.
        const root = this.workspace.project()?.root;
        if (!root) return null;
        const listed = await this.workspace.filesReady().then(() => true, () => false);
        if (this.workspace.project()?.root !== root) return null;
        const key = memoryKey();
        let state: OpenEditors | null = null;
        try { state = key ? JSON.parse(localStorage.getItem(key) ?? "null") : null; } catch { return null; }
        if (!state || !Array.isArray(state.tabs)) return null;
        const files = new Set(this.workspace.files().map((f) => f.path.toLowerCase()));
        const exists = (p: string) => !listed || p.startsWith("w3:") || isGame(p) || isFullPath(p) || files.has(p.replace(/\\/g, "/").toLowerCase());
        return { tabs: state.tabs.filter((t) => typeof t.path === "string" && typeof t.editor === "string" && exists(t.path)), active: state.active };
      },
      store: (state) => {
        const key = memoryKey();
        try { if (key) localStorage.setItem(key, JSON.stringify(state)); } catch { /* not remembered */ }
      },
    };
    // The side bar (container, width, collapsed views, scroll) is remembered per project as well, once this project's
    // own has been put back: until then the side bar still shows the last project's.
    this.views.onLayoutChange = () => {
      const root = this.workspace.project()?.root;
      if (!root || this.layoutRoot !== root) return;
      try { localStorage.setItem(layoutKey(root), writeLayout(this.views.layout())); } catch { /* not remembered */ }
    };
    this.registerCoreCommands();
    this.registerKeybindings();
  }

  /** The project whose remembered side bar is in place (null: none yet). */
  private layoutRoot: string | null = null;

  /** The check for changes made outside the app (the focus and the live watcher run it); set by start(). */
  outsideCheck: (() => Promise<void>) | null = null;

  async start() {
    // A promise nobody awaited that failed: into the Output panel (the console still gets it too).
    const errors = this.output.channel("Errors");
    window.addEventListener("unhandledrejection", (e) => {
      const r = e.reason;
      errors.append(`Unhandled rejection: ${r instanceof Error ? r.stack ?? r.message : String(r)}`);
    });
    const paths = await invoke<{ settings: string; user_extensions: string }>("app_paths");
    await this.settings.load(paths.settings);
    // keybindings.json lives next to settings.json.
    const settingsDir = paths.settings.slice(0, Math.max(0, paths.settings.lastIndexOf(separatorOf(paths.settings))));
    await this.keybindings.load(joinPath(settingsDir || ".", "keybindings.json"));
    this.host.addBuiltins();
    try {
      this.host.addExternal(await invoke("extensions_scan", { projectRoot: null }));
    } catch (e) {
      this.log.append(`could not scan user extensions: ${e}`);
    }
    this.settings.warnIssues("user");
    // The side bar shows the explorer as soon as the explorer extension is up, not after the other eleven that start
    // with the app (each is loaded in parallel; the slowest took longest). Shown once: the late call below is the same one.
    let explorerShown: Promise<void> | undefined;
    const showExplorer = () => (explorerShown ??= this.views.showContainer("explorer"));
    const explorer = this.host.extensions.find((e) => e.manifest.id === "w3.explorer" && !e.disabled);
    if (explorer) void this.host.activate(explorer).then(showExplorer).catch((e) => this.log.append(`the side bar could not be shown early: ${e}`));
    await this.host.fire("onStartup");
    await this.host.fire("*");
    await showExplorer();

    // A file saved inside the app reopens (or flags) other editors showing it.
    this.workspace.onDidSave.on((p) => void this.workspace.pending.track(this.editors.fileSaved(p)).catch(() => {}));

    // Files changed outside the app (git checkout, another editor, an AI tool) are noticed when the window gets the
    // focus back and, while it has it, when the live watcher on the project folder reports them (watcher.rs): the file
    // list refreshes and their open editors reload. A report that comes during a check runs another after it.
    let checking = false, again = false;
    // What the reports since the last check named: the files (full paths), or null for the whole project.
    let named: Set<string> | null = new Set();
    const checkOutside = async (paths?: readonly string[] | null) => {
      if (paths) { if (named) for (const p of paths) named.add(p); } else named = null;
      if (checking) { again = true; return; }
      if (!this.workspace.project()) return;
      checking = true;
      try {
        do {
          again = false;
          const take = named ? [...named] : null;
          named = new Set();
          const changed = await this.workspace.externalChanges(take);
          if (!changed.size) continue;
          this.log.append(`${changed.size} file(s) changed outside the app`);
          const kept = await this.editors.reload(changed);
          if (kept.length) {
            void this.notifications.show("warning", `Changed on disk while you have unsaved edits: ${kept.join(", ")}. Saving overwrites the file; close without saving to load it again.`, []);
          }
        } while (again);
      } catch (e) {
        this.log.append(`checking for external changes failed: ${e}`);
        named = null;
      } finally {
        checking = false;
      }
    };
    window.addEventListener("focus", () => {
      // keybindings.json edited in another program: its keys apply now.
      void this.keybindings.reloadIfChanged().catch((e) => this.log.append(`reading keybindings.json failed: ${e}`));
      void checkOutside();
    });
    this.outsideCheck = () => checkOutside();
    void listen<{ root: string; paths?: string[] | null }>("w3://project-changed", (e) => {
      if (e.root === this.workspace.project()?.root) void checkOutside(e.paths ?? null);
    }).catch((e) => this.log.append(`live file watching is unavailable, changes are noticed when the window gets the focus: ${e}`));
    // The watcher follows the open project; where it can't be made the focus check stays the only one.
    let watchedRoot: string | null = null;
    // One call after the other: the backend sets the watches off the main thread, and the last one asked must win.
    let watching: Promise<unknown> = Promise.resolve();
    const followProject = () => {
      const root = this.workspace.project()?.root ?? null;
      if (root === watchedRoot) return;
      watchedRoot = root;
      watching = watching.then(() => (root ? invoke("project_watch", { root }) : invoke("project_unwatch"))).catch((e) => {
        if (root) this.log.append(`live file watching is unavailable for this project, changes are noticed when the window gets the focus: ${e}`);
      });
    };
    this.workspace.onDidChange.on(followProject);
    followProject();

    // Projects can ship their own extensions in .w3proj/extensions. Then the project's tabs
    // from last time are opened again. The last project may already be open (reopened by an
    // extension during onStartup), so this also runs once now.
    let scannedRoot: string | null = null;
    const projectChanged = () => {
      const root = this.workspace.project()?.root ?? null;
      if (root === scannedRoot) return Promise.resolve();
      scannedRoot = root;
      // Nothing is remembered until the new project's own side bar is back: closed, a change of the side bar isn't
      // this project's, and the next open() names its root (project()) before it tells anyone (onDidChange) — a change
      // landing in between (a late resize) would else be stored as the reopened project's own.
      this.layoutRoot = null;
      if (!root) return Promise.resolve();
      // Counted as work, so settled() waits for the tabs to come back: until then nothing is remembered.
      return this.workspace.pending.track(openedProject(root));
    };
    const openedProject = async (root: string) => {
      this.editors.projectOpened();
      this.layoutRoot = null;
      // Tabs saved under another spelling of this folder (8.3 short name) move to the key it has now,
      // before anything (the extension scan) can open or close a tab. Storing is off until restore().
      await adoptOldTabKeys(localStorage, root, (p) => timeLimit(invoke<string>("path_normalize", { path: p }), 2000)).catch(() => 0);
      // Only a trusted folder's own extensions load (trust.ts); an unknown one with extensions asks, not waited for.
      await this.trust.opened(root);
      if (this.workspace.project()?.root === root) {
        let saved: string | null = null;
        try { saved = localStorage.getItem(layoutKey(root)); } catch { /* nothing remembered */ }
        if (saved) await this.views.applyLayout(readLayout(saved)).catch((e) => this.log.append(`could not restore the side bar: ${e}`));
        if (this.workspace.project()?.root === root) this.layoutRoot = root;
      }
      if (this.workspace.project()?.root === root) await this.editors.restore().catch((e) => this.log.append(`could not restore tabs: ${e}`));
      // Not waited for: the question stays until it is answered.
      if (this.workspace.project()?.root === root) void this.offerUnsaved(root).catch((e) => this.log.append(`could not offer unsaved changes back: ${e}`));
    };
    this.workspace.onDidChange.on(projectChanged);
    void projectChanged();
  }

  /** Questions to pick a remembered file again, one per path at a time. */
  private pickingAgain = new Map<string, Promise<string | null>>();

  /** `pickAgain` of the API: says why and opens the pick dialog at the remembered file. */
  pickAgain(path: string, title?: string): Promise<string | null> {
    const asked = this.pickingAgain.get(path);
    if (asked) return asked;
    const ask = (async () => {
      const answer = await this.notifications.show("warning", pickAgainMessage(path), ["Pick Again", "Cancel"]);
      if (answer !== "Pick Again") return null;
      await showCursor();
      const ext = /\.([^.\\/]+)$/.exec(path)?.[1];
      return invoke<string | null>("dialog_open", { title: title ?? `Pick ${path.split(/[\\/]/).pop()} again`, defaultPath: path, multiple: false, directory: false,
        filters: ext ? [{ name: `.${ext} file`, extensions: [ext] }] : undefined });
    })().finally(() => this.pickingAgain.delete(path));
    this.pickingAgain.set(path, ask);
    return ask;
  }

  /** An editor's read of a full path: one out of reach is asked for again, and must be picked as the same file (the
   *  tab stays on its path). */
  private async reachable<T>(path: string, read: (path: string) => Promise<T>): Promise<T> {
    return (await readReachable(path, read, async (p) => {
      const again = await this.pickAgain(p);
      return again && samePath(again, p) ? again : null;
    })).value;
  }

  /** A trusted project's own extensions (.w3proj/extensions): the backend lists them only for a trusted root. */
  private async loadProjectExtensions(root: string) {
    try {
      this.host.addExternal(await invoke("extensions_scan", { projectRoot: root }));
      await this.host.fire("onStartup");
      await this.host.fire("*");
    } catch (e) {
      this.log.append(`could not scan project extensions: ${e}`);
    }
  }

  /** Unsaved changes Studio didn't get to settle last time (lib/hotexit.ts): asks to restore or discard them.
   *  Dismissed, they are asked about again when the project next opens. */
  private async offerUnsaved(root: string) {
    const found = await this.editors.leftBackups();
    if (!found.length || this.workspace.project()?.root !== root) return;
    const names = found.map((b) => virtualTab(b.backup.path, this.workspace.files())?.label ?? baseName(b.backup.path));
    const when = new Date(Math.max(...found.map((b) => b.backup.time))).toLocaleString();
    const answer = await this.notifications.show("warning", `Studio didn't close properly: restore the unsaved changes of ${names.join(", ")} (last kept ${when})?`, ["Restore", "Discard"]);
    if (this.workspace.project()?.root !== root) return;
    if (answer === "Discard") await this.editors.discardBackups(found);
    if (answer !== "Restore") return;
    const failed = await this.editors.restoreBackups(found);
    if (failed.length) void this.notifications.show("error", `Not restored (kept for the next time the project opens): ${failed.join("; ")}`, []);
  }

  /**
   * Resolves once the app is at rest, for tests and scripts to wait on instead of a fixed pause. In rounds, until a
   * round starts no new work (a save that sets off a script, whose write sets off a reload):
   *  - every editor commits what it holds back (`flush`: a debounced edit, a field being typed in);
   *  - saves of editors, writes of project files and the editors' reloads after a write have ended;
   *  - the map script due after a save is written now (w3.script.settle), and so are pathing, shadows and the
   *    minimap due after a terrain edit (w3.terrain.settle): work on a timer is done at once, not waited for;
   *  - every open terrain view has placed its objects, loaded what it asked for and drawn a frame with nothing left
   *    to draw (w3.terrain.settleViews), and the custom types a Ctrl+C in a terrain view gathers for a paste are read;
   *  - the Object Manager's menu commands have ended (Rename Object counts once its name is typed), and its rows are
   *    built anew now if an edit made them due (w3.objectManager.settle).
   * Not waited for: a question on screen (a save asking about a file changed on disk counts once answered), and
   * reads of the game's files nobody waits on (`game.readsPending`). Resolves with the number of rounds; throws when
   * work keeps starting more work. A step whose extension is off is left out.
   */
  settled(): Promise<number> {
    const command = (id: string) => () => (this.commands.registered(id) ? this.commands.execute(id) : undefined);
    return settleRounds([
      () => this.editors.flushAll(),
      command("w3.script.settle"),
      command("w3.terrain.settle"),
      command("w3.terrain.settleViews"),
      command("w3.objectManager.settle"),
    ], this.workspace.pending);
  }

  run(command: string, ...args: unknown[]) {
    this.commands.execute(command, ...args).catch((e) => {
      this.notifications.show("error", `${this.commands.info(command)?.title ?? command}: ${e?.message ?? e}`);
    });
  }

  /** What the user was told is unreadable, by project: one notice per change, not one per file refresh. */
  private toldUnreadable: { root: string | null; paths: string } = { root: null, paths: "" };
  /** A folder of the open project the listing couldn't read (a campaign's chapter): said where the user sees it, the
   *  rest of the project works (the Problems view has an entry too). */
  private warnUnreadable() {
    const root = this.workspace.project()?.root ?? null, list = this.workspace.unreadable();
    const paths = list.map((u) => u.path).join("\n");
    if (this.toldUnreadable.root === root && this.toldUnreadable.paths === paths) return;
    this.toldUnreadable = { root, paths };
    if (!root || !list.length) return;
    const what = list.length === 1 ? "A folder of the project can't be read and is" : `${list.length} folders of the project can't be read and are`;
    void this.notifications.show("warning", `${what} left out: ${list.map((u) => `${u.path} (${u.error})`).join("; ")}. The rest of the project opens; the Problems view lists it.`, []);
  }

  /** Applies an extension's manifest contributions; what it hands back takes them away again (the extension disabled). */
  private applyContributions(rec: ExtensionRecord): Undo[] {
    const c = rec.manifest.contributes ?? {};
    const undo: Undo[] = [];
    const id = rec.manifest.id;
    for (const cmd of c.commands ?? []) undo.push(this.commands.contribute(id, cmd));
    if (c.commands?.length) {
      this.menuBar.render();
      this.keybindings.commandsChanged();
      // Gone: the menus and the commands' default keys go with them.
      undo.unshift(() => { this.menuBar.render(); this.keybindings.commandsChanged(); });
    }
    for (const vc of c.viewContainers ?? []) undo.push(this.views.contributeContainer(vc));
    for (const v of c.views ?? []) undo.push(this.views.contributeView(v));
    for (const e of c.editors ?? []) undo.push(this.editors.contribute(id, e));
    if (c.configuration) undo.push(this.settings.contribute(id, c.configuration.title ?? rec.manifest.name, c.configuration.properties));
    if (c.mcpTools) undo.push(this.mcp.declare(id, rec.source, c.mcpTools));
    if (Array.isArray(c.keybindings)) undo.push(this.keybindings.contribute(id, c.keybindings));
    return undo;
  }

  /** The editor ids the given extensions' manifests contribute. */
  private editorsOf(ids: readonly string[]): Set<string> {
    return new Set(this.host.extensions.filter((e) => ids.includes(e.manifest.id)).flatMap((e) => (e.manifest.contributes?.editors ?? []).map((x) => x.id)));
  }

  /**
   * Enables or disables an extension now, without a reload (as VS Code does). Disabling asks first when it has open
   * editors (they close, each asking about unsaved changes) or dependents (disabled with it, named in the question);
   * enabling asks to enable what it needs that is off. The choice is kept in "extensions.disabled".
   * Resolves with what happened: "cancelled" (nothing changed), "done", or "reload" when something didn't unload
   * cleanly (it is off and contributes nothing, but a reload finishes the job).
   */
  setExtensionEnabled(id: string, enable: boolean, opts: { ask?: boolean } = {}): Promise<ExtensionToggle> {
    // One at a time: a second toggle decides by what the first left (its dependents, its closed editors).
    const run = this.toggling.then(() => this.toggleExtension(id, enable, opts.ask !== false));
    this.toggling = run.catch(() => {});
    return run;
  }
  private toggling: Promise<unknown> = Promise.resolve();

  private async toggleExtension(id: string, enable: boolean, ask: boolean): Promise<ExtensionToggle> {
    const rec = this.host.extensions.find((e) => e.manifest.id === id);
    if (!rec) throw new Error(`No extension ${id} is installed.`);
    const manifests = this.host.extensions.map((e) => e.manifest);
    const off = new Set(this.host.extensions.filter((e) => e.disabled).map((e) => e.manifest.id));
    const nameOf = (x: string) => manifests.find((m) => m.id === x)?.name ?? x;
    const names = (xs: string[]) => xs.map(nameOf).join(", ");
    const nothing = { result: "done" as const, changed: [], errors: [] };
    if (enable) {
      if (!rec.disabled) return nothing;
      const order = enableOrder(id, manifests, off);
      const deps = order.filter((x) => x !== id);
      if (deps.length && ask) {
        const c = await this.notifications.show("warning", `${nameOf(id)} needs ${names(deps)}, which ${deps.length === 1 ? "is" : "are"} disabled. Enable ${deps.length === 1 ? "it" : "them"} too?`, ["Enable", "Cancel"]);
        if (c !== "Enable") return { result: "cancelled", changed: [], errors: [] };
      }
      await this.settings.set("extensions.disabled", this.settings.get<string[]>("extensions.disabled", []).filter((x) => !order.includes(x)));
      for (const x of order) {
        const e = this.host.extensions.find((r) => r.manifest.id === x);
        if (e) await this.host.enable(e);
      }
      return { result: "done", changed: order, errors: [] };
    }
    if (rec.disabled) return nothing;
    const order = disableOrder(id, manifests, off, this.host.serviceUsers);
    const dependents = order.filter((x) => x !== id);
    const editorIds = this.editorsOf(order);
    const open = this.editors.openWith(editorIds);
    if ((dependents.length || open.length) && ask) {
      const parts = [
        dependents.length ? `${names(dependents)} ${dependents.length === 1 ? "needs" : "need"} it and ${dependents.length === 1 ? "is" : "are"} disabled too` : "",
        open.length ? `${open.length === 1 ? "its open editor closes" : `its ${open.length} open editors close`} (${[...new Set(open.map((p) => p.split(/[/:\\]/).pop()))].join(", ")})` : "",
      ].filter(Boolean);
      const c = await this.notifications.show("warning", `Disable ${nameOf(id)}? ${parts.join("; ")}.`, ["Disable", "Cancel"]);
      if (c !== "Disable") return { result: "cancelled", changed: [], errors: [] };
    }
    // Their editors close first, each asking about unsaved changes: one kept, nothing is disabled. Tabs of theirs
    // opened while the question was up close too.
    if (!(await this.editors.closeWith(editorIds))) return { result: "cancelled", changed: [], errors: [] };
    await this.settings.set("extensions.disabled", [...new Set([...this.settings.get<string[]>("extensions.disabled", []), ...order])]);
    const errors: string[] = [];
    for (const x of order) {
      const e = this.host.extensions.find((r) => r.manifest.id === x);
      if (e) errors.push(...(await this.host.disable(e)).map((m) => `${x}: ${m}`));
    }
    return { result: errors.length ? "reload" : "done", changed: order, errors };
  }

  private createApi(): W3Api {
    const wb = this;
    return {
      version: "0.1.0",
      commands: {
        register: (id, handler) => wb.commands.register(id, handler),
        execute: (id, ...args) => wb.commands.execute(id, ...args),
      },
      views: {
        register: (id, provider) => wb.views.register(id, provider),
        refresh: (id) => wb.views.refresh(id),
        show: (container) => wb.views.showContainer(container),
      },
      editors: {
        registerProvider: (id, provider) => wb.editors.registerProvider(id, provider),
        open: (path, providerId) => wb.editors.open(path, providerId),
        activePath: () => wb.editors.activePath(),
        onDidChangeActive: (l) => wb.editors.onDidChangeActive.on(l),
        isDirty: (p) => wb.editors.isDirty(p),
        openPaths: () => wb.editors.openPaths(),
        unsavedPaths: () => wb.editors.unsavedPaths(),
        saveViewOnly: () => wb.editors.saveViewOnly(),
        closeAll: () => wb.editors.closeAll(),
        closeAllAsking: () => wb.editors.closeAllAsking(),
        replaceFiles: (touched, ask) => wb.editors.replaceFiles(touched, ask),
        saveAll: () => wb.editors.saveAll(),
        save: (p) => wb.editors.saveFile(p),
        close: (p) => wb.editors.closeWhere((x) => x === p),
        reopen: (p, providerId) => wb.editors.reopenClean(p, providerId),
        restore: () => wb.editors.restore(),
        offerUndo: (step) => wb.editors.offerUndo(step),
        live: (p) => wb.editors.live(p),
      },
      window: {
        showInfo: (m, ...a) => wb.notifications.show("info", m, a),
        showWarning: (m, ...a) => wb.notifications.show("warning", m, a),
        askDelete: async (m, yes) => (await wb.notifications.show("warning", m, [yes, "Cancel"], undefined, yes)) === yes,
        confirm: async (m, yes, expires) => (await wb.notifications.show("warning", m, [yes, "Cancel"], expires)) === yes,
        showError: (m, ...a) => wb.notifications.show("error", m, a),
        notify: (severity, m, a, opts) => wb.notifications.show(severity, m, a, undefined, undefined, opts?.signal),
        quickPick: (items, opts) => wb.quickInput.pick(items, opts),
        inputBox: (opts) => wb.quickInput.ask(opts),
        // The backend shows the dialogs: what the user picks is what the file commands may then reach (scope.rs).
        pickFile: async (opts) => (await showCursor(), await invoke<string | null>("dialog_open", { title: opts?.title, filters: opts?.filters, multiple: false, directory: false })),
        pickFiles: async (opts) => (await showCursor(), (await invoke<string[] | null>("dialog_open", { title: opts?.title, filters: opts?.filters, multiple: true, directory: false })) ?? []),
        pickFolder: async (opts) => (await showCursor(), await invoke<string | null>("dialog_open", { title: opts?.title, directory: true, multiple: false })),
        pickSaveFile: async (opts) => (await showCursor(), await invoke<string | null>("dialog_save", { title: opts?.title, defaultPath: opts?.defaultPath, filters: opts?.filters })),
        pickAgain: (path, opts) => wb.pickAgain(path, opts?.title),
        withProgress: (title, task) => wb.progress.run(title, task),
        showContextMenu: (at, items) => showContextMenu(at, items),
      },
      statusBar: { add: (opts) => wb.statusBar.add(opts) },
      output: { channel: (name) => wb.output.channel(name) },
      workspace: {
        project: () => wb.workspace.project(),
        // A project still in the flat terrain layout is converted first (layoutconvert.ts), then told once it is open.
        open: async (p) => {
          const tell = await convertFlatTerrain(invoke, p);
          await wb.workspace.open(p);
          tell((severity, m) => void wb.notifications.show(severity, m, []));
        },
        close: () => wb.workspace.close(),
        files: () => wb.workspace.files(),
        filesReady: () => wb.workspace.filesReady(),
        folders: () => wb.workspace.folders(),
        unreadable: () => wb.workspace.unreadable(),
        createFolder: (p) => wb.workspace.createFolder(p),
        removeFolder: (p) => wb.workspace.removeFolder(p),
        refresh: () => wb.workspace.refresh(),
        resolve: (p) => wb.workspace.resolve(p),
        readText: (p) => wb.workspace.readText(p),
        writeText: (p, t) => wb.workspace.writeText(p, t),
        readBytes: (p) => wb.workspace.readBytes(p),
        writeBytes: (p, b) => wb.workspace.writeBytes(p, b),
        onDidChange: (l) => wb.workspace.onDidChange.on(l),
        onDidSave: (l) => wb.workspace.onDidSave.on(l),
        delete: (p) => wb.workspace.delete(p),
        rename: (a, b) => wb.workspace.rename(a, b),
        exists: (p) => wb.workspace.exists(p),
        copy: (a, b) => wb.workspace.copy(a, b),
        copyMany: (pairs) => wb.workspace.copyMany(pairs),
        deleteMany: (paths) => wb.workspace.deleteMany(paths),
        listFolder: (path) => wb.workspace.listFolder(path),
        readTriggers: () => wb.workspace.readTriggers(),
        writeTriggers: (save, opts) => wb.workspace.writeTriggers(save, opts),
        planTriggers: (save) => wb.workspace.planTriggers(save),
      },
      settings: wb.settings,
      keybindings: {
        commandsFor: (e) => {
          const chord = eventChord(e);
          return chord ? wb.keybindings.commandsFor(chord, wb.keyContext(e.target).ctx, physicalChord(e)) : [];
        },
        mouseCommandsFor: (e) => {
          const chord = mouseChord(e);
          return chord ? wb.keybindings.mouseCommandsFor(chord, wb.keyContext(e.target).ctx) : [];
        },
        chordOf: (e) => eventChord(e),
        mouseChordOf: (e) => mouseChord(e),
        normalize: (key) => normalizeKey(key),
        label: (key) => keyLabel(key),
        labelFor: (command) => { const k = wb.keybindings.primaryKey(command); return k ? keyLabel(k) : undefined; },
        items: () => wb.keybindings.items(),
        conflicts: (b) => conflictsOf(wb.keybindings.bindings(), b),
        changeKey: (b, key) => wb.keybindings.changeKey({ ...b }, key),
        changeWhen: (b, when) => wb.keybindings.changeWhen({ ...b }, when),
        addKey: (command, key, when) => wb.keybindings.addKey(command, key, when),
        remove: (b) => wb.keybindings.remove({ ...b }),
        reset: (command) => wb.keybindings.reset(command),
        file: () => ({ path: wb.keybindings.filePath(), problem: wb.keybindings.fileProblem(), ignored: wb.keybindings.ignored() }),
        onDidChange: (l) => wb.keybindings.onDidChange(l),
      },
      game: {
        info: () => wb.game.info(),
        list: () => wb.game.list(),
        resolve: (p, o) => wb.game.resolve(p, o?.tileset),
        resolveMany: (paths, o) => wb.game.resolveMany(paths, o?.tileset),
        read: (p, o) => wb.game.read(p, o?.tileset, o?.background === true, o?.shared === true),
        readText: (p, o) => wb.game.readText(p, o?.tileset, o?.background === true),
        reload: () => wb.game.reload(),
      },
      backend: { invoke: (command, args) => backendInvoke(wb.workspace, command, args), listen, readBytes, writeBytes: (path, bytes) => writeBytes(path, bytes).then(() => {}) },
      lib: () => import("../extensions/lib"),
      mcp: { registerTool: (name, handler) => wb.mcp.registerTool(name, handler), list: () => wb.mcp.list(), handle: (message, notify) => wb.mcp.handle(message, notify) },
      extensions: {
        all: () => wb.host.extensions.map((e) => ({ manifest: e.manifest, source: e.source, active: e.active, disabled: e.disabled, error: e.error })),
        setEnabled: (id, enabled) => wb.setExtensionEnabled(id, enabled),
      },
      services: {
        provide: (id, impl) => wb.host.provideService(id, impl),
        get: (id) => wb.host.getService(id),
      },
    };
  }

  /** Why a command with this `when` can't run now (menus and the palette); undefined when it can. */
  private blockedNow(when: CommandContribution["when"]) {
    return whyBlocked(when, { project: !!this.workspace.project(), files: isFilesProject(this.workspace.project()), editor: !!this.editors.activePath(), save: this.editors.canSave(), undo: this.editors.canUndo(), terrain: this.editors.terrainActive() });
  }

  private registerCoreCommands() {
    const c = (id: string, title: string, run: (...a: any[]) => unknown, extra: Partial<Pick<CommandContribution, "keybinding" | "category" | "hidden" | "menu" | "when">> = {}) => {
      this.commands.contribute("core", { id, title, category: extra.category ?? "View", ...extra });
      this.commands.register(id, run);
    };
    c("workbench.commandPalette", "Show All Commands", async () => {
      const items = this.commands.all().map((cmd) => {
        const key = this.keybindings.primaryKey(cmd.id);
        const why = this.blockedNow(cmd.when);
        return { label: cmd.category ? `${cmd.category}: ${cmd.title}` : cmd.title, description: key ? keyLabel(key) : undefined, value: cmd.id, ...(why ? { disabled: why } : {}) };
      });
      items.sort((a, b) => a.label.localeCompare(b.label));
      const pick = await this.quickInput.pick(items, { placeholder: "Type a command" });
      if (pick) this.run(pick.value!);
    }, { keybinding: "ctrl+shift+p", menu: "Edit:2:2" });
    c("workbench.quickOpen", "Go to File…", async () => {
      const files = this.workspace.files();
      if (!files.length) return;
      const pick = await this.quickInput.pick(
        realFiles(files).map((f) => ({ label: f.path.split("/").pop()!, description: f.path, value: f.path })),
        { placeholder: "Search files by name" },
      );
      if (pick) await this.editors.open(openTarget(pick.value!, files));
    }, { keybinding: "ctrl+p", category: "Go", menu: "Edit:2:1", when: "project" });
    c("workbench.toggleSidebar", "Toggle Side Bar", () => this.views.toggleSidebar(), { keybinding: "ctrl+b", menu: "View:1:1" });
    c("workbench.togglePanel", "Toggle Output Panel", () => this.output.toggle(), { keybinding: "ctrl+j", menu: "View:1:2" });
    c("workbench.save", "Save", () => this.editors.save(), { keybinding: "ctrl+s", category: "File", menu: "File:3:1", when: "save" });
    c("workbench.closeEditor", "Close Editor", () => this.editors.closeActive(), { keybinding: "ctrl+w", category: "File", menu: "File:3:2", when: "editor" });
    c("workbench.closeOthers", "Close Other Editors", () => this.editors.closeRelative(undefined, "others"), { category: "File", when: "editor" });
    c("workbench.closeToTheRight", "Close Editors to the Right", () => this.editors.closeRelative(undefined, "right"), { category: "File", when: "editor" });
    c("workbench.closeAll", "Close All Editors", () => this.editors.closeRelative(undefined, "all"), { category: "File", when: "editor" });
    c("workbench.reopenWith", "Reopen Editor With…", async () => {
      const path = this.editors.activePath();
      if (!path) return;
      const options = [...this.editors.candidates(path)];
      for (const id of ["w3.textEditor", "w3.hexViewer"]) {
        const contrib = this.editors.allContributions().find((e) => e.id === id);
        if (contrib && !options.includes(contrib)) options.push(contrib);
      }
      const pick = await this.quickInput.pick(options.map((o) => ({ label: o.title, description: o.extensionId, value: o.id })), { placeholder: `Open ${path} with…` });
      if (pick) await this.editors.open(path, pick.value!);
    }, { category: "File" });
    c("workbench.configureEditorAssociation", "Configure Default Editor for This File Type…", async () => {
      const path = this.editors.activePath();
      if (!path || path.startsWith("w3:")) throw new Error("Open a file first.");
      // "*.w3u.json" for "map/war3map.w3u.json": everything from the first dot of the name.
      const name = baseName(path);
      const glob = name.includes(".") ? `*${name.slice(name.indexOf("."))}` : name;
      const options = [...this.editors.candidates(path)];
      for (const id of ["w3.textEditor", "w3.hexViewer"]) {
        const contrib = this.editors.allContributions().find((e) => e.id === id);
        if (contrib && !options.includes(contrib)) options.push(contrib);
      }
      const current = this.editors.associated(path);
      const pick = await this.quickInput.pick(
        [
          ...options.map((o) => ({ label: o.title, description: `${o.id}${o.id === current ? " · current default" : ""}`, value: o.id })),
          ...(current ? [{ label: "Remove association", description: `back to the extensions' default for ${glob}`, value: "" }] : []),
        ],
        { placeholder: `Default editor for ${glob}` },
      );
      if (!pick) return;
      const assoc = { ...this.settings.get<Record<string, string>>("editorAssociations", {}) };
      if (pick.value) assoc[glob] = pick.value;
      else delete assoc[glob];
      await this.settings.set("editorAssociations", assoc);
      if (pick.value) await this.editors.open(path, pick.value);
      this.notifications.show("info", pick.value ? `${glob} now opens with ${pick.label}.` : `Removed the default editor for ${glob}.`);
    }, { category: "File" });
    // Their keys (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z) are bound under undoKeys: the editors read them (lib/keybindings.ts
    // undoStepOf), and the workbench leaves them to the editor, so a key steps once.
    c(UNDO_COMMAND, "Undo", () => { if (!this.editors.undo()) this.notifications.show("info", "This editor has no undo."); }, { category: "Edit", menu: "Edit:1:1", when: "undo" });
    c(REDO_COMMAND, "Redo", () => { if (!this.editors.redo()) this.notifications.show("info", "This editor has no redo."); }, { category: "Edit", menu: "Edit:1:2", when: "undo" });
    c("workbench.openSettings", "Open Settings (JSON)", async () => {
      const p = this.settings.settingsPath();
      // The file is made with the setting most likely to need changing: the game's folder (the programs follow it).
      if (!(await invoke<boolean>("fs_exists", { path: p }))) await this.settings.set("game.installDir", this.settings.get("game.installDir"));
      await this.editors.open(p, "w3.textEditor");
    }, { category: "Preferences" });
    c("workbench.openProjectSettings", "Open Project Settings (JSON)", async () => {
      const p = this.settings.projectSettingsPath();
      if (!p) throw new Error("Open a project first.");
      if (!(await invoke<boolean>("fs_exists", { path: p }))) await this.workspace.writeText(PROJECT_SETTINGS, "{}\n");
      await this.workspace.refresh();
      await this.editors.open(PROJECT_SETTINGS, "w3.textEditor");
    }, { category: "Preferences" });
    // The Settings editor's "Edit in JSON": the file opens with the setting's line selected. A setting not in the
    // file yet is written there first, with the value in effect, so there is a line to edit.
    c("workbench.editSettingInJson", "Edit Setting in JSON", async (key: string, target: "user" | "project" = "user") => {
      const info = this.settings.inspect(key);
      if (target === "project" ? info.project === undefined : info.user === undefined) {
        if (target === "project") await this.commands.execute("workbench.openProjectSettings");
        await this.settings.set(key, this.settings.get(key), target);
      }
      const file = target === "project" ? this.settings.projectSettingsPath() : this.settings.settingsPath();
      if (!file) throw new Error("Open a project first.");
      let at = 0;
      try { at = Math.max(0, (await invoke<string>("fs_read_text", { path: file })).indexOf(JSON.stringify(key))); } catch { /* opens at the top */ }
      await this.commands.execute("w3.text.revealAt", target === "project" ? PROJECT_SETTINGS : file, at);
    }, { category: "Preferences" });
    c("workbench.openKeybindingsFile", "Open Keyboard Shortcuts (JSON)", async () => {
      const p = this.keybindings.filePath();
      if (!p) throw new Error("The settings folder isn't known yet.");
      // Made as an empty list the first time; a file that is there is opened as it is, readable or not.
      if (!(await invoke<boolean>("fs_exists", { path: p }))) await this.keybindings.update((raw) => [...raw]);
      await this.editors.open(p, "w3.textEditor");
    }, { category: "Preferences" });
    c("workbench.reload", "Reload Window", () => location.reload(), { category: "Developer", keybinding: "ctrl+r" });
    c("workbench.trust.manage", "Manage Workspace Trust", async (answer?: unknown) => {
      const root = this.workspace.project()?.root;
      if (!root) throw new Error("Open or import a project first.");
      const now = this.trust.isTrusted(root);
      let trusted: boolean;
      if (typeof answer === "boolean") trusted = answer;
      else {
        const pick = await this.quickInput.pick([
          { label: "Trust this folder", detail: "Its own extensions run, and its vJASS may have JassHelper read files (//! import)", description: now ? "current" : undefined, value: "yes" },
          { label: "Don't trust this folder", description: now ? undefined : "current", value: "no" },
        ], { placeholder: `${root}: ${this.trust.hasExtensions() ? "has extensions of its own" : "has no extensions of its own"}` });
        if (!pick) return;
        trusted = pick.value === "yes";
      }
      if (this.workspace.project()?.root !== root) return;
      const { reload } = await this.trust.change(root, trusted);
      // Offered, not waited for: the command is done once the answer is stored.
      if (reload) void this.notifications.show("info", "The project's extensions stop running with a reload.", ["Reload Window"]).then((a) => { if (a === "Reload Window") location.reload(); });
    }, { category: "Workspaces", when: "project" });
    this.keybindings.contribute("core", UNDO_BINDINGS);
    c("workbench.showLog", "Show Extension Host Log", () => this.log.show(), { category: "Developer", menu: "Help:2:1" });
  }

  /** The context a key is pressed in (keybindings' `when`), and the context keys the element it went to gives. */
  keyContext(target: EventTarget | null): { ctx: Record<string, unknown>; own: Set<string>; allKeys: boolean } {
    const t = targetContext(target);
    const ctx: Record<string, unknown> = { project: !!this.workspace.project(), editor: !!this.editors.activePath(), inputFocus: t.inputFocus };
    for (const k of t.own) ctx[k] = true;
    return { ctx, own: t.own, allKeys: t.allKeys };
  }

  /** The first chord of a two-chord key (Ctrl+K of Ctrl+K Ctrl+S) while the second is awaited. */
  private pendingChord: string | null = null;
  private chordStatus: { text: string } | null = null;
  private chordStatusTimer: ReturnType<typeof setTimeout> | undefined;
  private showChordStatus(text: string, ms = 0) {
    this.chordStatus ??= this.statusBar.add({ id: "keybindings.chord", text: "", priority: -100 });
    this.chordStatus.text = text;
    clearTimeout(this.chordStatusTimer);
    if (ms) this.chordStatusTimer = setTimeout(() => { if (this.chordStatus) this.chordStatus.text = ""; }, ms);
  }

  private registerKeybindings() {
    // What the layout calls the keys bound by their place (the ~ key: ^ on a German keyboard), for the labels; again
    // when the layout changes. WebKitGTK has no layout map: there the labels say "Backquote".
    type LayoutKeyboard = EventTarget & { getLayoutMap?: () => Promise<{ get(code: string): string | undefined }> };
    const keyboard = (navigator as Navigator & { keyboard?: LayoutKeyboard }).keyboard;
    const readLayout = () => { keyboard?.getLayoutMap?.().then((m) => { setLayoutKeyNames(m); }, () => {}); };
    if (keyboard?.getLayoutMap) { readLayout(); keyboard.addEventListener?.("layoutchange", readLayout); }
    window.addEventListener("keydown", (e) => {
      const chord = eventChord(e);
      if (!chord) return; // a modifier alone (and the first chord of two stays awaited)
      const { ctx, own, allKeys } = this.keyContext(e.target);
      // A field recording a key takes every key itself.
      if (allKeys) return;
      if (this.pendingChord) {
        const first = this.pendingChord;
        this.pendingChord = null;
        e.preventDefault();
        e.stopPropagation();
        const r = this.keybindings.resolve([first, chord], ctx);
        if (r && "binding" in r) { this.showChordStatus(""); this.run(r.binding.command); }
        else this.showChordStatus(`The key combination (${keyLabel(first)}, ${keyLabel(chord)}) is not a command.`, 4000);
        return;
      }
      const phys = physicalChord(e);
      // The newest action is a change of several files made outside the editors (Adjust Map String IDs,
      // EditorService.offerUndo): Undo's key takes it back first, wherever in the editors the keyboard is (a code
      // editor too, whose own undo starts after it), before the editor's own handler sees the key.
      const inEditors = e.target === document.body || (e.target instanceof Node && this.editors.root.contains(e.target));
      if (inEditors && this.editors.workspaceUndo() && undoStepOf(this.keybindings.commandsFor(chord, { ...ctx, [UNDO_CONTEXT]: true }, phys)) === "undo") {
        e.preventDefault();
        e.stopPropagation();
        this.editors.undoWorkspace();
        return;
      }
      const r = this.keybindings.resolve([chord], ctx) ?? (phys ? this.keybindings.resolve([phys], ctx) : null);
      if (r && "pending" in r) {
        this.pendingChord = chord;
        e.preventDefault();
        e.stopPropagation();
        this.showChordStatus(`(${keyLabel(chord)}) was pressed. Waiting for the second key of the chord…`);
        return;
      }
      if (r && "binding" in r) {
        // A key bound under the context of the element with the keyboard (the terrain view's G, its Ctrl+R: Regions, not
        // Reload Window) goes on to it: the view reads its keys itself (w3.keybindings.commandsFor).
        if (isViewBinding(r.binding, own)) return;
        e.preventDefault();
        e.stopPropagation();
        this.run(r.binding.command);
        return;
      }
      // A re-render removed the focused field, or the clicked button: the focus fell to the page
      // and the key would reach no editor (Ctrl+Z, Delete, …). It goes to the active editor.
      if (e.target !== document.body || document.querySelector(".picker-overlay")) return;
      const target = this.editors.keyTarget();
      if (!target) return;
      e.stopPropagation();
      target.focus({ preventScroll: true });
      const copy = new KeyboardEvent("keydown", e);
      target.dispatchEvent(copy);
      if (copy.defaultPrevented) e.preventDefault();
    }, true);
  }
}

export { NotUtf8Error };
