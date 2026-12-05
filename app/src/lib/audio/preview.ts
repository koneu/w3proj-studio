// A sound previewed one at a time (the Sound Editor's Play, the Object Manager's Play Sound): playing another stops
// the one before, and stop() ends it and frees its object URL.

import { newAudio } from "./mute";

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

/** The MIME type a sound file of the game plays as, by its extension (mp3, ogg, wav; anything else is FLAC). */
export function audioType(path: string): string {
  const ext = (/\.(\w+)$/.exec(path)?.[1] ?? "").toLowerCase();
  return ext === "mp3" ? "audio/mpeg" : ext === "ogg" ? "audio/ogg" : ext === "wav" ? "audio/wav" : "audio/flac";
}

/** An audio element playing `bytes` from an object URL, and that URL (revoke it when done: PreviewPlayer's stop does).
 *  `type`: the Blob's MIME type (audioType; none lets the engine sniff). `make`: the element (tests). */
export function soundFromBytes(bytes: Uint8Array, type?: string, make?: (url: string) => HTMLAudioElement): { audio: HTMLAudioElement; url: string } {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], type === undefined ? undefined : { type }));
  return { audio: newAudio(url, make), url };
}

/** Where an element's volume is applied: a Web Audio GainNode when the engine has one (WebKitGTK ignores
 *  `HTMLMediaElement.volume` for some sources, so the element is routed through a gain), else the element's own volume. */
export interface GainRoute { gain: { value: number } }
let context: { createMediaElementSource(a: HTMLAudioElement): { connect(n: unknown): void }; createGain(): { gain: { value: number }; connect(n: unknown): void }; destination: unknown } | null | undefined;
const routes = new WeakMap<object, GainRoute | null>();
/** Test hook: the Web Audio context to use (null: none, elements keep their own volume). */
export function setAudioContextForTests(c: typeof context) { context = c; }

/** Sets how loud `audio` plays, 0 to 1, now and while it plays: through a GainNode when possible. */
export function setPlaybackVolume(audio: HTMLAudioElement, v: number) {
  let route = routes.get(audio);
  if (route === undefined) {
    route = null;
    try {
      if (context === undefined) context = typeof AudioContext === "function" ? new AudioContext() as unknown as NonNullable<typeof context> : null;
      if (context) {
        const src = context.createMediaElementSource(audio), g = context.createGain();
        src.connect(g); g.connect(context.destination);
        route = { gain: g.gain };
      }
    } catch { route = null; }
    routes.set(audio, route);
  }
  if (route) { route.gain.value = v; audio.volume = 1; } else audio.volume = v;
}

/** The preview volumes (Increase/Decrease Sound/Music Volume): what a preview's playback is scaled by, 0 to 1. They
 *  belong to this session, not to the map (nothing of them is saved in war3map.w3s). The Sound Editor moves them,
 *  the Sound Player plays at the sound one. */
export const previewVolume = { sound: 1, music: 1 };

/** The one sound the Sound Player plays (and the w3.sounds.play command): another one starting stops it. */
export const soundPreview = new PreviewPlayer();
