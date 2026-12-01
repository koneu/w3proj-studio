/** Reads for several keys started together; the map has the keys in the order given. */
export async function readTogether<K, V>(keys: readonly K[], read: (key: K) => Promise<V>): Promise<Map<K, V>> {
  const values = await Promise.all(keys.map(read));
  return new Map(keys.map((k, i) => [k, values[i]]));
}

/** The first (in the order given) result of `find` that isn't undefined; every lookup is started together. */
export async function firstFound<T, R>(items: readonly T[], find: (item: T) => Promise<R | undefined>): Promise<R | undefined> {
  return (await Promise.all(items.map(find))).find((r) => r !== undefined);
}
