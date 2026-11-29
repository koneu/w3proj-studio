import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { audioMuted, initAudioMute, newAudio, setAudioMuted } from "./mute";

const fake = (url: string) => ({ src: url, muted: false, paused: true }) as unknown as HTMLAudioElement;

beforeEach(() => setAudioMuted(false));

test("the flag mutes the elements it makes", async () => {
  await initAudioMute(async () => true);
  assert.equal(audioMuted(), true);
  assert.equal(newAudio("a", fake).muted, true);
});

test("without the flag nothing is muted (control)", async () => {
  await initAudioMute(async () => false);
  assert.equal(newAudio("a", fake).muted, false);
});

test("a backend that can't answer leaves the sound on", async () => {
  await initAudioMute(async () => { throw new Error("no backend"); });
  assert.equal(newAudio("a", fake).muted, false);
});

test("an element made before the flag arrived is muted when it does", () => {
  const early = newAudio("a", fake);
  setAudioMuted(true);
  assert.equal(early.muted, true);
});
