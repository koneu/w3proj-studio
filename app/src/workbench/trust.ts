// Workspace Trust, as in VS Code: a project's own extensions (.w3proj/extensions) run with all of Studio's rights, so they
// load only once the user said they trust that folder. The answer is kept per project root by the backend
// (`workspace_trust`, in the app's settings folder, never inside the project). A project without extensions never asks.
// The vJASS extension reads the same answer before JassHelper gets a script that reads files or starts programs.

/** What the backend knows of a project root: the stored answer (null: never asked) and whether it has extensions. */
export interface TrustState {
  trusted: boolean | null;
  extensions: boolean;
}

export interface TrustIo {
  get(root: string): Promise<TrustState>;
  set(root: string, trusted: boolean): Promise<void>;
  /** Asks the user (a question that stays until answered): true trust, false don't, undefined dismissed or aborted. */
  ask(root: string, signal: AbortSignal): Promise<boolean | undefined>;
  /** Loads the project's own extensions (the backend lists them only for a trusted root). */
  load(root: string): Promise<void>;
  /** The open project's root, or null. */
  current(): string | null;
  log(line: string): void;
}

export class ProjectTrust {
  private root: string | null = null;
  private trusted = false;
  private extensions = false;
  private asking: AbortController | null = null;
  /** Roots whose extensions were loaded this session: they stay loaded until a reload. */
  private loaded = new Set<string>();

  constructor(private io: TrustIo) {}

  /** Whether the open project (or `root`) is trusted: its extensions may run, and its MCP tools may be offered. */
  isTrusted(root: string | null = this.io.current()): boolean {
    return root !== null && root === this.root && this.trusted;
  }

  /** Whether the open project has extensions of its own. */
  hasExtensions(): boolean {
    return this.root !== null && this.root === this.io.current() && this.extensions;
  }

  /** A project was opened (null: closed). Trusted: its extensions load (waited for). Never asked and with extensions:
   *  the question is shown, not waited for; the extensions load when it is answered with trust. */
  async opened(root: string | null): Promise<void> {
    this.asking?.abort();
    this.asking = null;
    this.root = root;
    this.trusted = false;
    this.extensions = false;
    if (root === null) return;
    let state: TrustState;
    try {
      state = await this.io.get(root);
    } catch (e) {
      // Unreadable trust is no trust, and nothing is asked or stored over it.
      this.io.log(`the project's trust can't be read, its extensions don't run: ${e}`);
      return;
    }
    if (this.io.current() !== root || this.root !== root) return;
    this.trusted = state.trusted === true;
    this.extensions = state.extensions;
    if (this.trusted) await this.loadOnce(root);
    else if (state.extensions && state.trusted === null) void this.askNow(root);
    else if (state.extensions) this.io.log(`${root} isn't trusted: its own extensions don't run ("Manage Workspace Trust" changes it)`);
  }

  private async askNow(root: string) {
    const asking = new AbortController();
    this.asking = asking;
    let answer: boolean | undefined;
    try {
      answer = await this.io.ask(root, asking.signal);
    } finally {
      if (this.asking === asking) this.asking = null;
    }
    // Dismissed: nothing is stored, and the next open asks again. Another project now: the answer was for this one.
    if (answer === undefined || asking.signal.aborted || this.io.current() !== root) return;
    await this.change(root, answer);
  }

  /** Stores the user's answer for `root`. Trusted, its extensions load now; untrusted, the result says whether some of
   *  them are loaded already (they stop with a reload). */
  async change(root: string, trusted: boolean): Promise<{ reload: boolean }> {
    await this.io.set(root, trusted);
    if (root === this.root) {
      this.trusted = trusted;
      this.asking?.abort();
    }
    if (trusted) {
      if (this.io.current() === root) await this.loadOnce(root);
      return { reload: false };
    }
    return { reload: this.loaded.has(root) };
  }

  private async loadOnce(root: string) {
    if (this.loaded.has(root)) return;
    this.loaded.add(root);
    await this.io.load(root);
  }
}
