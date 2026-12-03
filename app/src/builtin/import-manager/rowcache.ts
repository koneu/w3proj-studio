// The built rows of the Import Manager's list, kept between redraws: a row is built again only when what it shows
// changed (its signature), so typing in the filter or clicking a row doesn't rebuild every row.

export class RowCache<T> {
  private rows = new Map<string, { sig: string; el: T }>();
  /** How many rows were built (not reused) so far. */
  built = 0;

  /** The row for `key`: the kept one if it was built from the same `sig`, else `build()`'s (kept from now on). */
  get(key: string, sig: string, build: () => T): T {
    const hit = this.rows.get(key);
    if (hit && hit.sig === sig) return hit.el;
    this.built++;
    const el = build();
    this.rows.set(key, { sig, el });
    return el;
  }

  /** Forgets every row whose key isn't in `keep` (rows that left the list). */
  prune(keep: ReadonlySet<string>): void {
    for (const k of this.rows.keys()) if (!keep.has(k)) this.rows.delete(k);
  }

  entries(): IterableIterator<[string, T]> {
    return (function* (rows) { for (const [k, v] of rows) yield [k, v.el] as [string, T]; })(this.rows);
  }
}
