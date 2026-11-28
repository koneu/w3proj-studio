// Background regeneration of a generated script whose texts a language extension compiles (vJASS: JassHelper, seconds
// per run, through Proton on Linux). Requests come in bursts (every save, and the open of a stale project): they wait
// until nothing new has asked for `delayMs`, then one run starts; a request during a run asks for exactly one more run
// after it (never two at once, and a burst never queues several).

export interface RegenRequest { root: string; reason: string; /** Which language is to compile (its title). */ language: string }

export interface Regen {
  /** Asks for a run (again): restarts the wait. */
  request(r: RegenRequest): void;
  /** Drops what hasn't started yet (another project opened, the extension is disposed); a run in progress goes on. */
  cancel(): void;
  /** Settles when no run is going and none is due or waiting. */
  idle(): Promise<void>;
}

export function createRegen(delayMs: number, run: (r: RegenRequest) => Promise<void>): Regen {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: RegenRequest | null = null;
  let active: Promise<void> | null = null;
  /** Asked for during the run: one more after it. */
  let queued = false;
  const start = () => {
    timer = undefined;
    if (!latest) return;
    if (active) { queued = true; return; }
    active = (async () => {
      try {
        do {
          queued = false;
          const r = latest;
          latest = null;
          if (!r) break;
          // A failed run is its own business (run reports it): the queue goes on.
          await run(r).catch(() => {});
        } while (queued && latest);
      } finally {
        active = null;
        // A request that came while the last run was ending, after its timer had fired.
        if (latest && timer === undefined) timer = setTimeout(start, delayMs);
      }
    })();
  };
  return {
    request(r) {
      latest = r;
      clearTimeout(timer);
      timer = setTimeout(start, delayMs);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      latest = null;
      queued = false;
    },
    async idle() {
      while (timer !== undefined || active) {
        if (active) await active;
        else await new Promise((done) => setTimeout(done, Math.min(delayMs, 20)));
      }
    },
  };
}
