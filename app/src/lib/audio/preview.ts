// A sound previewed one at a time (the Sound Editor's Play, the Object Manager's Play Sound): playing another stops
// the one before, and stop() ends it and frees its object URL.

/** A sound started: its element and the object URL it plays from. */
export interface Started { audio: { pause(): void }; url: string }

export class PreviewPlayer<S extends Started = Started> {
  private now: S | null = null;
  /** Counts stops (a Play stops first): a sound whose file arrives after a later one is out of date. */
  private gen = 0;

  /** The sound playing (or played last and not stopped), or null. */
  get current(): S | null { return this.now; }

  stop() {
    this.gen++;
    if (this.now) end(this.now);
    this.now = null;
  }

  /** Stops the sound before, then starts one (`start` reads its file and starts it; null: nothing to play). One that
   *  arrives after a Stop or another Play is ended at once (it would play on with nothing to stop it): null. */
  async play(start: () => Promise<S | null>): Promise<S | null> {
    this.stop();
    const gen = this.gen;
    const s = await start();
    if (s && gen !== this.gen) { end(s); return null; }
    this.now = s;
    return s;
  }
}

const end = (s: Started) => { s.audio.pause(); URL.revokeObjectURL(s.url); };
