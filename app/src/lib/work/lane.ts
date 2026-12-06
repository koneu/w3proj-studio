// Holds work back: what reads thousands of files at once keeps every one of them in memory until its turn comes.

/** Runs at most `most` of its jobs at once; the others wait without having started, first come first served. */
export class Lane {
  private queue: (() => void)[] = [];
  private active = 0;

  constructor(readonly most: number) {}

  /** Jobs that haven't started. */
  get waiting(): number { return this.queue.length; }
  /** Jobs started and not ended. */
  get running(): number { return this.active; }

  async run<T>(job: () => Promise<T>): Promise<T> {
    // A job that ends hands its place on: `active` stays as it is, so nobody slips in between.
    if (this.active >= this.most) await new Promise<void>((go) => { this.queue.push(go); });
    else this.active++;
    try {
      return await job();
    } finally {
      const next = this.queue.shift();
      if (next) next(); else this.active--;
    }
  }
}
