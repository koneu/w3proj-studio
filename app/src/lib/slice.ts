// Cutting a long job into pieces the page can bear: the job awaits `turn()` between its pieces, which gives the timers,
// input and drawing a go once `ms` of work have passed since the last one.

/** A function to await between pieces of work (resolves at once while the slice isn't used up). */
export function sliceTurn(ms = 12): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < ms) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  };
}

/** A job written as a generator that yields between its pieces, run to its end at once. */
export function finish<T>(steps: Generator<void, T>): T {
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/** The same job, awaiting `turn` after each piece. */
export async function drive<T>(steps: Generator<void, T>, turn: () => Promise<void>): Promise<T> {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await turn();
  }
}
