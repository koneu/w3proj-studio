// One preview at a time, also while a file is still being read: a sound whose file arrives after Stop, after its
// editor closed or after another Play doesn't play on (with nothing left to stop it) and its object URL is freed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveObjectURL } from "node:buffer";
import { audioType, PreviewPlayer, soundFromBytes } from "./preview";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** A started sound that records whether it was paused, and the URLs revoked. */
const revoked: string[] = [];
URL.revokeObjectURL = (url: string) => { revoked.push(url); };
const made = (url: string) => {
  const x = { url, paused: false, audio: { pause() { x.paused = true; } } };
  return x;
};

test("a sound whose file arrives after Stop is stopped and freed at once", async () => {
  revoked.length = 0;
  const player = new PreviewPlayer();
  const file = deferred<ReturnType<typeof made> | null>();
  const playing = player.play(() => file.promise);
  player.stop();
  const late = made("blob:late");
  file.resolve(late);
  assert.equal(await playing, null, "nothing playing");
  assert.equal(late.paused, true);
  assert.deepEqual(revoked, ["blob:late"]);
  assert.equal(player.current, null);
});

test("of two Plays whose files arrive in the other order, the later Play's sound is the one playing", async () => {
  revoked.length = 0;
  const player = new PreviewPlayer();
  const first = deferred<ReturnType<typeof made> | null>(), second = deferred<ReturnType<typeof made> | null>();
  const p1 = player.play(() => first.promise);
  const p2 = player.play(() => second.promise);
  const b = made("blob:b");
  second.resolve(b);
  await p2;
  const a = made("blob:a");
  first.resolve(a);
  await p1;
  assert.equal(player.current, b);
  assert.equal(a.paused, true, "the earlier Play's sound doesn't play on");
  assert.deepEqual(revoked, ["blob:a"]);
  player.stop();
  assert.equal(b.paused, true, "and Stop still stops the one playing");
});

test("control: a Play left alone plays until Stop", async () => {
  revoked.length = 0;
  const player = new PreviewPlayer();
  const x = made("blob:x");
  await player.play(async () => x);
  assert.equal(player.current, x);
  assert.equal(x.paused, false);
  player.stop();
  assert.equal(x.paused, true);
  assert.deepEqual(revoked, ["blob:x"]);
});

test("a sound file plays as the MIME type of its extension, any case; anything else as FLAC", () => {
  assert.equal(audioType("Sound/Music/mp3Music/Comradeship.MP3"), "audio/mpeg");
  assert.equal(audioType("a.ogg"), "audio/ogg");
  assert.equal(audioType("Units/Human/Footman/FootmanYes1.wav"), "audio/wav");
  assert.equal(audioType("a.flac"), "audio/flac");
  assert.equal(audioType("noextension"), "audio/flac");
  assert.notEqual(audioType("a.wav"), audioType("a.mp3"), "control: the types differ");
});

test("soundFromBytes plays the bytes from an object URL of the type given, or none", async () => {
  const made: string[] = [];
  const make = (url: string) => { made.push(url); return { muted: false } as unknown as HTMLAudioElement; };
  const typed = soundFromBytes(new Uint8Array([1, 2, 3]), "audio/wav", make);
  assert.deepEqual(made, [typed.url], "the element plays the URL returned");
  const blob = resolveObjectURL(typed.url);
  assert.equal(blob?.type, "audio/wav");
  assert.deepEqual([...new Uint8Array(await blob!.arrayBuffer())], [1, 2, 3]);
  const plain = soundFromBytes(new Uint8Array([4]), undefined, make);
  assert.equal(resolveObjectURL(plain.url)?.type, "", "no type: the engine sniffs it");
});

test("playback volume goes through a GainNode when there is a Web Audio context, and live", async () => {
  const { setAudioContextForTests, setPlaybackVolume } = await import("./preview");
  const gain = { value: 1 };
  setAudioContextForTests({
    createMediaElementSource: () => ({ connect() {} }),
    createGain: () => ({ gain, connect() {} }),
    destination: {},
  });
  const audio = { volume: 1 } as unknown as HTMLAudioElement;
  setPlaybackVolume(audio, 0.8);
  setPlaybackVolume(audio, 0.4);
  assert.equal(gain.value, 0.4, "the gain follows");
  assert.equal(audio.volume, 1, "the element is not scaled twice");
  setAudioContextForTests(null);
  const plain = { volume: 1 } as unknown as HTMLAudioElement;
  setPlaybackVolume(plain, 0.3);
  assert.equal(plain.volume, 0.3, "without a context the element's own volume is used");
});

test("the volume keys move the gain of the playing sound of their kind only", async () => {
  const { setAudioContextForTests, setPlaybackVolume, setPreviewVolume, previewVolume } = await import("./preview");
  const gains: { value: number }[] = [];
  setAudioContextForTests({
    createMediaElementSource: () => ({ connect() {} }),
    createGain: () => { const g = { value: 1 }; gains.push(g); return { gain: g, connect() {} }; },
    destination: {},
  });
  const music = { volume: 1 } as unknown as HTMLAudioElement;
  setPlaybackVolume(music, previewVolume.music);
  const player = { current: { audio: music, music: true } };
  setPreviewVolume(player, "music", 0.5);
  assert.equal(gains[0].value, 0.5, "the playing music got quieter");
  setPreviewVolume(player, "sound", 0.1);
  assert.equal(gains[0].value, 0.5, "the sound volume leaves music alone");
  player.current.music = false;
  setPreviewVolume(player, "sound", 0.2);
  assert.equal(gains[0].value, 0.2, "a sound follows the sound volume");
  setPreviewVolume(player, "music", 1); setPreviewVolume(player, "sound", 1);
  setAudioContextForTests(null);
});
