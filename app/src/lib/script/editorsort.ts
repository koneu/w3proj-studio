// The World Editor's order for placed objects of one kind in war3map.j: it sorts them by type id with an unstable
// quicksort (median of three, a selection sort for runs of 8 or fewer, equal keys gathered around the pivot, the
// smaller part first), so objects of one type come out in an order that follows from that algorithm and the file
// order, not from anything the objects store. Written from the description of that algorithm; on the game's maps it
// gives the World Editor's order for every map's destructables and items (docs/testing/saved-data-rules.md,
// "Order of placed objects").

/** Runs of this many or fewer are sorted by selection (the largest to the end, repeatedly). */
const CUTOFF = 8;

/** A copy of `list` sorted by `compare` the way the World Editor sorts placed objects: not stable. */
export function editorSort<T>(list: readonly T[], compare: (a: T, b: T) => number): T[] {
  const a = list.slice();
  const n = a.length;
  if (n < 2) return a;
  const c = (i: number, j: number) => compare(a[i], a[j]);
  const swap = (i: number, j: number) => {
    if (i === j) return;
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  };
  const stack: [number, number][] = [];
  let lo = 0, hi = n - 1;
  for (;;) {
    const size = hi - lo + 1;
    let next = false;
    if (size <= CUTOFF) {
      for (let h = hi; h > lo; h--) {
        let max = lo;
        for (let p = lo + 1; p <= h; p++) if (c(p, max) > 0) max = p;
        swap(max, h);
      }
    } else {
      let mid = lo + Math.floor(size / 2);
      // The first, middle and last put in order: the middle one is the pivot.
      if (c(lo, mid) > 0) swap(lo, mid);
      if (c(lo, hi) > 0) swap(lo, hi);
      if (c(mid, hi) > 0) swap(mid, hi);
      let loguy = lo, higuy = hi;
      for (;;) {
        if (mid > loguy) {
          do loguy++; while (loguy < mid && c(loguy, mid) <= 0);
        }
        if (mid <= loguy) {
          do loguy++; while (loguy <= hi && c(loguy, mid) <= 0);
        }
        do higuy--; while (higuy > mid && c(higuy, mid) > 0);
        if (higuy < loguy) break;
        swap(loguy, higuy);
        // The pivot moved with the swap: follow it.
        if (mid === higuy) mid = loguy;
      }
      // Elements equal to the pivot next to it stay out of both parts.
      higuy++;
      if (mid < higuy) {
        do higuy--; while (higuy > mid && c(higuy, mid) === 0);
      }
      if (mid >= higuy) {
        do higuy--; while (higuy > lo && c(higuy, mid) === 0);
      }
      // The smaller part first, the larger one saved for later.
      if (higuy - lo >= hi - loguy) {
        if (lo < higuy) stack.push([lo, higuy]);
        if (loguy < hi) { lo = loguy; next = true; }
      } else {
        if (loguy < hi) stack.push([loguy, hi]);
        if (lo < higuy) { hi = higuy; next = true; }
      }
    }
    if (next) continue;
    const part = stack.pop();
    if (!part) return a;
    [lo, hi] = part;
  }
}

/** Type ids in the World Editor's order (character codes, as the four bytes read as a big-endian number). */
export function byTypeId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
