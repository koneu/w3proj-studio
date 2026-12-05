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
interface Ctx { state?: string; resume?(): Promise<void>; createMediaElementSource(a: HTMLAudioElement): { connect(n: unknown): void }; createGain(): { gain: { value: number }; connect(n: unknown): void }; destination: unknown }
let context: Ctx | null | undefined;
const seen = new Set<WeakRef<HTMLAudioElement>>();

/** The context, made on first use; a suspended one (WebKit starts it so until a gesture) is asked to run. */
function audioContext(): Ctx | null {
  if (context === undefined) context = typeof AudioContext === "function" ? new AudioContext() as unknown as Ctx : null;
  if (context && context.state === "suspended") void context.resume?.().catch(() => {});
  return context;
}

/** Makes the context at the first key or click (a gesture the engine lets it run on), so a sound played later isn't silent. */
export function primeAudioOnGesture(doc: Pick<Document, "addEventListener" | "removeEventListener"> = document) {
  const go = () => {
    audioContext();
    for (const ev of ["pointerdown", "keydown"]) doc.removeEventListener(ev, go, true);
  };
  for (const ev of ["pointerdown", "keydown"]) doc.addEventListener(ev, go, true);
}

/** What the preview elements play at now (for the smoke test): the element's volume, the gain when routed, the context's state. */
export function playbackLevels(): { src: string; volume: number; gain: number | null; state: string | null }[] {
  const out: { src: string; volume: number; gain: number | null; state: string | null }[] = [];
  for (const ref of [...seen]) {
    const a = ref.deref();
    if (!a) { seen.delete(ref); continue; }
    const r = routes.get(a);
    out.push({ src: a.src, volume: a.volume, gain: r ? r.gain.value : null, state: r ? (context?.state ?? null) : null });
  }
  return out;
}
const routes = new WeakMap<object, GainRoute | null>();
/** Test hook: the Web Audio context to use (null: none, elements keep their own volume). */
export function setAudioContextForTests(c: Ctx | null) { context = c; }

/** Sets how loud `audio` plays, 0 to 1, now and while it plays: through a GainNode when possible. */
export function setPlaybackVolume(audio: HTMLAudioElement, v: number) {
  let route = routes.get(audio);
  if (route === undefined) {
    route = null;
    try {
      const ctx = audioContext();
      if (ctx) {
        const src = ctx.createMediaElementSource(audio), g = ctx.createGain();
        src.connect(g); g.connect(ctx.destination);
        route = { gain: g.gain };
      }
    } catch { route = null; }
    routes.set(audio, route);
    seen.add(new WeakRef(audio));
  }
  if (route) { route.gain.value = v; audio.volume = 1; } else audio.volume = v;
}

/** The preview volumes (Increase/Decrease Sound/Music Volume): what a preview's playback is scaled by, 0 to 1. They
 *  belong to this session, not to the map (nothing of them is saved in war3map.w3s). The Sound Editor moves them,
 *  the Sound Player plays at the sound one. */
export const previewVolume = { sound: 1, music: 1 };

/** The one sound the Sound Player plays (and the w3.sounds.play command): another one starting stops it. */
export const soundPreview = new PreviewPlayer();

/** Sets a preview volume (`kind`) and lets the sound playing now follow it when it is of that kind (music or sound). */
export function setPreviewVolume(player: { current: { audio: HTMLAudioElement; music: boolean } | null }, kind: "sound" | "music", v: number) {
  previewVolume[kind] = v;
  const now = player.current;
  if (now && now.music === (kind === "music")) setPlaybackVolume(now.audio, v);
}
