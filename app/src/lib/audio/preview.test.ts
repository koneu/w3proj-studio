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
