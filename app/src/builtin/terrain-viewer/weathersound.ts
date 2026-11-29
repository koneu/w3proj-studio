// The ambient sound of the map's weather: the weather type's AmbientSound (Weather.slk) names a row of
// UI\SoundInfo\AmbienceSounds.slk, and its file plays in a loop while the weather is shown and the view is the one in
// front. The playing itself is behind `load`, so that the choice of what plays when is tested without a sound card.

/** A sound of the ambience table: the file to play and its volume, 0 to 1. */
export interface AmbientSound { file: string; volume: number }

/** The AmbienceSounds.slk row (SoundName) a label names, as the sound it plays: the first of its FileNames, its Volume
 *  (0 to 127 there). Null for no label, an unknown one, or a row without a file ("-" and "_" are the table's none). */
export function ambientSound(rows: readonly Record<string, string>[], label: string): AmbientSound | null {
  const want = label.trim().toLowerCase();
  if (!want) return null;
  const row = rows.find((r) => (r.SoundName ?? "").trim().toLowerCase() === want);
  const file = (row?.FileNames ?? "").split(",")[0].trim();
  if (!row || !file || file === "-" || file === "_") return null;
  const volume = Number(row.Volume);
  return { file, volume: Number.isFinite(volume) && volume > 0 ? Math.min(1, volume / 127) : 1 };
}

/** What `load` gives back: an audio element (or the like) and how to let go of it. */
export interface LoadedAudio {
  audio: { loop: boolean; volume: number; play(): Promise<void> | void; pause(): void };
  dispose(): void;
}

/**
 * Keeps the sounds playing that should be: `update(wanted, on)` plays the wanted sounds in a loop while `on` (the weather
 * is shown, the view is in front, the sound is not turned off), pauses them while not, and lets go of those no longer
 * wanted. A sound still loading when it stops being wanted is let go of when it arrives.
 */
export class WeatherSound {
  private loaded = new Map<string, LoadedAudio>();
  private loading = new Set<string>();
  private wanted = new Map<string, AmbientSound>();
  private on = false;
  private closed = false;

  constructor(private load: (file: string) => Promise<LoadedAudio | null>, private volumeScale: () => number = () => 1) {}

  /** The files playing now (for tests and the app's state). */
  playing(): string[] { return this.on ? [...this.loaded.keys()].filter((f) => this.wanted.has(f)) : []; }

  update(wanted: readonly AmbientSound[], on: boolean) {
    if (this.closed) return;
    this.wanted = new Map(wanted.map((s) => [s.file, s]));
    this.on = on;
    for (const [file, entry] of [...this.loaded]) {
      const want = this.wanted.get(file);
      if (!want) { entry.dispose(); this.loaded.delete(file); continue; }
      entry.audio.volume = want.volume * this.volumeScale();
      if (on) void Promise.resolve(entry.audio.play()).catch(() => {});
      else entry.audio.pause();
    }
    if (!on) return;
    for (const file of this.wanted.keys()) {
      if (this.loaded.has(file) || this.loading.has(file)) continue;
      this.loading.add(file);
      void this.load(file).catch(() => null).then((entry) => {
        this.loading.delete(file);
        if (!entry) return;
        // Closed, no longer wanted or loaded by someone else meanwhile: not kept.
        if (this.closed || !this.wanted.has(file) || this.loaded.has(file)) { entry.dispose(); return; }
        entry.audio.loop = true;
        this.loaded.set(file, entry);
        // What is wanted and whether it plays are asked again now: the view may have gone to the back while it loaded.
        this.update([...this.wanted.values()], this.on);
      });
    }
  }

  /** Stops everything and lets go; later updates do nothing. */
  dispose() {
    this.closed = true;
    for (const entry of this.loaded.values()) { entry.audio.pause(); entry.dispose(); }
    this.loaded.clear();
  }
}
