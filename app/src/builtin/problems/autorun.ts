// The Problems list follows the project: a save (or a change of files on disk) asks for a run, and the run
// starts once the burst of saves is over. Never two runs at once: a save during a run gives one more run after it.

export interface AutoRunOptions {
  /** Milliseconds of quiet after the last request before the run starts. */
  delay: number;
  /** One run; the next one doesn't start before this resolves (or rejects). */
  run: () => Promise<unknown>;
  /** Asked when a request comes and again when the run is due: off means nothing runs. */
  enabled: () => boolean;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class AutoRun {
  private timer: unknown = null;
  private running = false;
  private again = false;
  private disposed = false;
  private readonly setTimer: (f: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private readonly o: AutoRunOptions) {
    this.setTimer = o.setTimer ?? ((f, ms) => setTimeout(f, ms));
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  /** Something changed: a run follows after the delay (each further request moves it back). */
  request(): void {
    if (this.disposed || !this.o.enabled()) return;
    if (this.running) { this.again = true; return; }
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => { this.timer = null; void this.fire(); }, this.o.delay);
  }

  private async fire(): Promise<void> {
    if (this.disposed || !this.o.enabled()) return;
    this.running = true;
    this.again = false;
    try { await this.o.run(); } catch { /* the run reports its own failures */ } finally { this.running = false; }
    // Changes during the run may be unseen by it: one more run, after the delay again.
    if (this.again) { this.again = false; this.request(); }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }
}
