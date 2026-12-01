/** Jobs in a row, one at a time: the rebuilds of pathing, shadows and the minimap and a save's update of them all write
 *  the same files (the shadow map is read and written back). A job that fails doesn't hold the next. */
export class Turns {
  private tail: Promise<void> = Promise.resolve();

  /** `job` once every job queued before it has ended. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const run = this.tail.then(job);
    this.tail = run.then(() => {}, () => {});
    return run;
  }

  /** As `run`, but the caller waits at most `ms` for the jobs before it. When they haven't ended by then, the result is
   *  `{ ran: false, later }`: `job` stays queued and runs in its turn all the same (later jobs wait for it), `later`
   *  being its outcome. A job that has started is waited for to its end. */
  async runWithin<T>(job: () => Promise<T>, ms: number): Promise<{ ran: true; value: T } | { ran: false; later: Promise<T> }> {
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = this.run(async () => {
      started = true;
      clearTimeout(timer);
      return job();
    });
    // The caller may never look at `later`: its failure isn't an unhandled rejection here (it is `later`'s to report).
    run.catch(() => {});
    const timeout = new Promise<"late">((done) => {
      timer = setTimeout(() => { if (!started) done("late"); }, ms);
    });
    try {
      const first = await Promise.race([run.then((value) => ({ ran: true as const, value })), timeout]);
      return first === "late" ? { ran: false, later: run } : first;
    } finally {
      clearTimeout(timer);
    }
  }
}
