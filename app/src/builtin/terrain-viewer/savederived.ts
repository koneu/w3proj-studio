import type { Turns } from "./turns";

/** Where the saving editor stands when its update of the derived files gets its turn. */
export type SaveDerivedPlace =
  /** Still open, in the same project: it makes the files. */
  | "open"
  /** Closed since the save, the project still open: the files are due from the saved files (a rebuild). */
  | "closed"
  /** Another project is open: nothing of this one's is written into it. */
  | "elsewhere";

/** A terrain editor's save updates pathing, shadows and the minimap in the rebuilds' turn (they write the same files).
 *  The save waits at most `ms` for a rebuild before it; past that the save ends, and the update still runs once the
 *  rebuild ends, never dropped: so the derived files don't silently stay those of the file before. `update` reads
 *  what it derives from (and advances the state the next update starts from) only when its turn has come, so a save
 *  queued after this one starts from what this one made. Resolves with whether it was in time, and `done`: the
 *  update's outcome (rejects when it fails). */
export async function deriveAfterSave(turns: Pick<Turns, "runWithin">, ms: number, d: {
  place(): SaveDerivedPlace;
  update(): Promise<void>;
  /** The editor closed meanwhile: the update is handed to a rebuild of the saved files. */
  handOver(): void;
}): Promise<{ inTime: boolean; done: Promise<void> }> {
  const r = await turns.runWithin(async () => {
    const place = d.place();
    if (place === "open") return d.update();
    if (place === "closed") d.handOver();
  }, ms);
  return r.ran ? { inTime: true, done: Promise.resolve() } : { inTime: false, done: r.later };
}
