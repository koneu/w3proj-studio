import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTime, soundFacts } from "./facts";

/** A PCM WAV made here: `frames` frames of silence. */
function tinyWav(rate: number, channels: number, frames: number): Uint8Array {
  const dataLen = frames * channels * 2;
  const b = new Uint8Array(44 + dataLen), dv = new DataView(b.buffer);
  const put = (o: number, s: string) => [...s].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
  put(0, "RIFF"); dv.setUint32(4, 36 + dataLen, true); put(8, "WAVE"); put(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, channels, true); dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * channels * 2, true); dv.setUint16(32, channels * 2, true); dv.setUint16(34, 16, true);
  put(36, "data"); dv.setUint32(40, dataLen, true);
  return b;
}

test("soundFacts reads a wav", () => {
  assert.deepEqual(soundFacts(tinyWav(8000, 1, 4000)), { format: "WAV", sampleRate: 8000, channels: 1, durationMs: 500 });
  const f = soundFacts(tinyWav(44100, 2, 44100));
  assert.equal(f.sampleRate, 44100);
  assert.equal(f.channels, 2);
  assert.equal(f.durationMs, 1000);
});

test("soundFacts reads a flac STREAMINFO", () => {
  const b = new Uint8Array(42);
  b.set([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 34]);
  // 44100 Hz (0x0AC44), 2 channels (stored 1), 16 bits, 88200 samples.
  b[18] = 0x0a; b[19] = 0xc4; b[20] = (0x4 << 4) | (1 << 1);
  new DataView(b.buffer).setUint32(22, 88200);
  const f = soundFacts(b);
  assert.deepEqual([f.format, f.sampleRate, f.channels, f.durationMs], ["FLAC", 44100, 2, 2000]);
});

test("soundFacts reads an mp3 frame header after an ID3 tag", () => {
  const b = new Uint8Array(20);
  b.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 2]); // ID3v2 with 2 bytes of tag
  b.set([0xff, 0xfb, 0x90, 0x00], 12); // MPEG-1 layer III, 44100 Hz, stereo
  const f = soundFacts(b);
  assert.deepEqual([f.format, f.sampleRate, f.channels], ["MP3", 44100, 2]);
});

test("soundFacts gives nulls, not errors, for junk and cut-off files", () => {
  for (const b of [new Uint8Array(0), new Uint8Array(100).fill(0xff), tinyWav(8000, 1, 10).subarray(0, 20), new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0])]) {
    const f = soundFacts(b);
    assert.ok(f.durationMs === null || typeof f.durationMs === "number");
  }
  assert.deepEqual(soundFacts(new Uint8Array([1, 2, 3])), { format: null, sampleRate: null, channels: null, durationMs: null });
});

test("control: a wrong duration is told apart", () => {
  assert.notEqual(soundFacts(tinyWav(8000, 1, 4000)).durationMs, 400);
});

test("formatTime shows minutes, seconds and tenths", () => {
  assert.equal(formatTime(0), "0:00.0");
  assert.equal(formatTime(83456), "1:23.4");
  assert.equal(formatTime(-5), "0:00.0");
});
