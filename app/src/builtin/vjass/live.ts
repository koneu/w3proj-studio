// The slow layer of the vJASS live check: the JassHelper run on idle. Typing moves it back (`idleMs` after the last
// change); a run is never started while another is running (a cancelled one keeps running to its end: its process
// can't be taken back, only its answer is dropped); an answer to a text that has been typed on since isn't shown.

export interface LiveSlowOptions {
  /** Quiet time after the last change before a run starts. */
  idleMs: number | (() => number);
  /** One run on `text`. `stale()` turns true once more was typed (or the check was disposed): then its answer is dropped. */
  run(text: string, stale: () => boolean): Promise<void>;
  /** Whether a run may start now (settings allow it, nothing else is compiling); asked again after `retryMs` when not. */
  ready?(): boolean;
  /** How long to wait before asking `ready` again, and for a run still going (default: `idleMs`). */
  retryMs?: number;
}

export class LiveSlow {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private text = "";
  private generation = 0;
  private busy = false;
  private done = false;

  constructor(private readonly opts: LiveSlowOptions) {}

  /** Whether a run is going (also one whose answer is dropped by now). */
  get running(): boolean { return this.busy; }

  /** The text changed: the quiet time starts again, a run going now is made stale. */
  typed(text: string): void {
    if (this.done) return;
    this.text = text;
    this.generation++;
    this.arm(this.idle());
  }

  /** Stops waiting and makes the run going stale. */
  cancel(): void {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  dispose(): void {
    this.done = true;
    this.cancel();
  }

  private idle(): number { const m = this.opts.idleMs; return typeof m === "function" ? m() : m; }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fire(), ms);
  }

  private fire(): void {
    this.timer = undefined;
    if (this.done) return;
    if (this.busy || (this.opts.ready && !this.opts.ready())) { this.arm(this.opts.retryMs ?? this.idle()); return; }
    const mine = this.generation;
    const stale = () => this.done || mine !== this.generation;
    this.busy = true;
    void this.opts.run(this.text, stale).catch(() => { /* the run tells its own failure */ }).finally(() => { this.busy = false; });
  }
}
