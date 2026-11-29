// The one place the app makes audio elements. A test run starts the app with W3PROJ_MUTE=1 (the backend's
// `audio_muted`): every element made here is then muted, so a smoke run never plays on the user's speakers, while
// the code still plays (play(), loops, volumes and what a WeatherSound lists stay as they are).

let muted = false;
const live = new Set<WeakRef<HTMLAudioElement>>();

/** Sets the mute for elements made from now on, and for those made before. */
export function setAudioMuted(on: boolean) {
  muted = on;
  for (const ref of [...live]) {
    const audio = ref.deref();
    if (!audio) live.delete(ref);
    else if (on) audio.muted = true;
  }
}

export function audioMuted(): boolean { return muted; }

/** An audio element, muted when the run is. `make` is for tests (the default is `new Audio(url)`). */
export function newAudio(url: string, make: (url: string) => HTMLAudioElement = (u) => new Audio(u)): HTMLAudioElement {
  const audio = make(url);
  if (muted) audio.muted = true;
  live.add(new WeakRef(audio));
  return audio;
}

/** The elements made and still alive, with whether each is muted (for the smoke test). */
export function liveAudio(): { src: string; muted: boolean; paused: boolean }[] {
  const out: { src: string; muted: boolean; paused: boolean }[] = [];
  for (const ref of [...live]) {
    const audio = ref.deref();
    if (!audio) live.delete(ref);
    else out.push({ src: audio.src, muted: audio.muted, paused: audio.paused });
  }
  return out;
}

/** Asks the backend whether this run is muted; the answer is kept. Fails open (sound on) if it can't answer. */
export async function initAudioMute(ask: () => Promise<boolean>): Promise<void> {
  setAudioMuted(await ask().catch(() => false));
}
