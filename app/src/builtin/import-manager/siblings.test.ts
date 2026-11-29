import assert from "node:assert/strict";
import { test } from "node:test";
import { soundSiblings } from "./siblings";

const list = ["Sound\\Boom.wav", "Sound\\Boom.OGG", "sound\\boom.flac", "Sound\\Boomer.mp3", "Other\\Boom.mp3", "Sound\\Boom.blp"].map((path, i) => ({ path, entry: i }));

test("moving a .wav finds its .ogg and .flac siblings, with their own extensions at the new name", () => {
  assert.deepEqual(soundSiblings(list, "Sound\\Boom.wav", "Fx\\Bang.wav"), [
    { entry: 1, from: "Sound\\Boom.OGG", to: "Fx\\Bang.OGG" },
    { entry: 2, from: "sound\\boom.flac", to: "Fx\\Bang.flac" },
  ]);
});

test("not the same name in another folder, a longer name or a texture; nothing for a non-sound file", () => {
  assert.ok(!soundSiblings(list, "Sound\\Boom.wav", "Fx\\Bang.wav").some((s) => [3, 4, 5].includes(s.entry)));
  // Control: from a non-sound, or to a non-sound, nothing is offered.
  assert.deepEqual(soundSiblings(list, "Sound\\Boom.blp", "Fx\\Bang.blp"), []);
  assert.deepEqual(soundSiblings(list, "Sound\\Boom.wav", "Fx\\Bang.blp"), []);
});
