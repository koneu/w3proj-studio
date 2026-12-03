/** Reads for several keys started together; the map has the keys in the order given. */
export async function readTogether<K, V>(keys: readonly K[], read: (key: K) => Promise<V>): Promise<Map<K, V>> {
  const values = await Promise.all(keys.map(read));
  return new Map(keys.map((k, i) => [k, values[i]]));
}

/** `run` one at a time, and every call waits for a run that began after it: a call while one runs gets the next run
 *  (one, however many calls come meanwhile), which starts when the running one ends. A view refreshed so never keeps
 *  what a run read before the change that asked for the refresh (another project opened, a file saved). */
export function rerunning(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null, next: Promise<void> | null = null;
  const start = (): Promise<void> => {
    const r: Promise<void> = run().finally(() => { if (running === r && !next) running = null; });
    running = r;
    return r;
  };
  return () => {
    if (!running) return start();
    next ??= running.catch(() => {}).then(() => { next = null; return start(); });
    return next;
  };
}

/** The first (in the order given) result of `find` that isn't undefined; every lookup is started together. */
export async function firstFound<T, R>(items: readonly T[], find: (item: T) => Promise<R | undefined>): Promise<R | undefined> {
  return (await Promise.all(items.map(find))).find((r) => r !== undefined);
}
