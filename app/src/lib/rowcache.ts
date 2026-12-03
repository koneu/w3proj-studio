// The built rows of a list (the Import Manager's, the Trigger Editor's tree), kept between redraws: a row is built again
// only when what it shows changed (its signature), so typing in a filter, clicking a row or an edit doesn't rebuild
// every row. `K`: what tells the rows apart (a string, or the item a row shows).

export class RowCache<T, K = string> {
  private rows = new Map<K, { sig: string; el: T }>();
  /** How many rows were built (not reused) so far. */
  built = 0;

  /** The row for `key`: the kept one if it was built from the same `sig`, else `build()`'s (kept from now on). */
  get(key: K, sig: string, build: () => T): T {
    const hit = this.rows.get(key);
    if (hit && hit.sig === sig) return hit.el;
    this.built++;
    const el = build();
    this.rows.set(key, { sig, el });
    return el;
  }

  /** Forgets every row whose key isn't in `keep` (rows that left the list). */
  prune(keep: ReadonlySet<K>): void {
    for (const k of this.rows.keys()) if (!keep.has(k)) this.rows.delete(k);
  }

  /** Forgets every row. */
  clear(): void { this.rows.clear(); }

  entries(): IterableIterator<[K, T]> {
    return (function* (rows) { for (const [k, v] of rows) yield [k, v.el] as [K, T]; })(this.rows);
  }
}

/** Makes `parent`'s children `rows`, in order, moving only those out of place (replaceChildren would take every row
 *  out and put it back). Returns how many were put in or moved. */
export function placeRows(parent: Element, rows: readonly Element[]): number {
  const wanted = new Set(rows);
  for (const c of [...parent.children]) if (!wanted.has(c)) c.remove();
  let moved = 0, at = parent.firstElementChild;
  for (const row of rows) {
    if (row === at) { at = at.nextElementSibling; continue; }
    parent.insertBefore(row, at);
    moved++;
  }
  return moved;
}
