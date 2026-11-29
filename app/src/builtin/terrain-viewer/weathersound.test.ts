import assert from "node:assert/strict";
import { test } from "node:test";
import { ambientSound, WeatherSound, type LoadedAudio } from "./weathersound";

const table = [
  { SoundName: "AmbientSoundRain", FileNames: "Sound\\Ambient\\RainAmbience.flac,Other.flac", Volume: "127" },
  { SoundName: "AmbientSoundTestWind", FileNames: "Sound\\Ambient\\Wind.flac", Volume: "63.5" },
  { SoundName: "Nothing", FileNames: "_", Volume: "100" },
];

test("a weather's AmbientSound is a row of the ambience table: its first file at its volume (0 to 127)", () => {
  assert.deepEqual(ambientSound(table, "AmbientSoundRain"), { file: "Sound\\Ambient\\RainAmbience.flac", volume: 1 });
  assert.equal(ambientSound(table, "ambientsoundtestwind")?.volume, 0.5);
  assert.equal(ambientSound(table, "Nothing"), null);
  assert.equal(ambientSound(table, "Unknown"), null);
  assert.equal(ambientSound(table, ""), null);
});

function fake() {
  const log: string[] = [];
  const pending: ((v: LoadedAudio | null) => void)[] = [];
  const make = (file: string): LoadedAudio => ({
    audio: { loop: false, volume: 0, play: () => { log.push(`play ${file}`); }, pause: () => { log.push(`pause ${file}`); } },
    dispose: () => { log.push(`dispose ${file}`); },
  });
  return { log, pending, make, load: (file: string) => new Promise<LoadedAudio | null>((res) => { pending.push(() => res(make(file))); log.push(`load ${file}`); }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("the sound plays while it is on, pauses when it isn't, and is let go of when the weather goes", async () => {
  const f = fake(), s = new WeatherSound(f.load);
  const rain = { file: "rain", volume: 1 };
  s.update([rain], true);
  s.update([rain], true);
  assert.deepEqual(f.log, ["load rain"], "asked for once, not once per update");
  f.pending[0](null);
  await tick();
  assert.deepEqual(s.playing(), ["rain"]);
  assert.ok(f.log.includes("play rain"));
  s.update([rain], false);
  assert.deepEqual(s.playing(), []);
  assert.equal(f.log.at(-1), "pause rain");
  s.update([], true);
  assert.equal(f.log.at(-1), "dispose rain");
  s.dispose();
});

test("a sound that arrives after it stopped being wanted, or after the view closed, is let go of at once", async () => {
  const f = fake(), s = new WeatherSound(f.load);
  s.update([{ file: "a", volume: 1 }], true);
  s.update([], true);
  f.pending[0](null);
  await tick();
  assert.deepEqual(f.log.filter((l) => l.includes("a")), ["load a", "dispose a"]);
  s.update([{ file: "b", volume: 1 }], true);
  s.dispose();
  f.pending[1](null);
  await tick();
  assert.ok(f.log.includes("dispose b"));
  assert.ok(!f.log.includes("play b"));
  s.update([{ file: "c", volume: 1 }], true);
  assert.ok(!f.log.includes("load c"), "closed: nothing starts");
});

test("a sound that can't be read is no sound, not an error", async () => {
  const s = new WeatherSound(() => Promise.reject(new Error("missing")));
  s.update([{ file: "x", volume: 1 }], true);
  await tick();
  assert.deepEqual(s.playing(), []);
});
