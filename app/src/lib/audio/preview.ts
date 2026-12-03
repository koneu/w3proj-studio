// A sound previewed one at a time (the Sound Editor's Play, the Object Manager's Play Sound): playing another stops
// the one before, and stop() ends it and frees its object URL.

/** A sound started: its element and the object URL it plays from. */
export interface Started { audio: { pause(): void }; url: string }

export class PreviewPlayer<S extends Started = Started> {
  private now: S | null = null;

  /** The sound playing (or played last and not stopped), or null. */
  get current(): S | null { return this.now; }

  stop() {
    this.now?.audio.pause();
    if (this.now) URL.revokeObjectURL(this.now.url);
    this.now = null;
  }

  /** Stops the sound before, then starts one (`start` reads its file and starts it; null: nothing to play). */
  async play(start: () => Promise<S | null>): Promise<S | null> {
    this.stop();
    const s = await start();
    this.now = s;
    return s;
  }
}
