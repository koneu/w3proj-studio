import assert from "node:assert/strict";
import { test } from "node:test";
import { GAME_VIEW, MOST_PARTICLES, WEATHER_DENSITY, placeWeather, viewBox, weatherEffect } from "./weather";

const rain: Record<string, string> = {
  effectID: "RAhr", texDir: "ReplaceableTextures\\Weather", texFile: "rainTail", alphaMode: "1", height: "768", angx: "15", angy: "15",
  lifespan: "0.9", particles: "1800", veloc: "-1200", accel: "0", var: "0", texr: "1", texc: "1", head: "0", tail: "1", taillen: "0.14",
  lati: "4.5", midTime: "0.5", redStart: "100", greenStart: "150", blueStart: "140", alphaStart: "0", alphaMid: "255", alphaEnd: "255",
  scaleStart: "1.5", scaleMid: "1", scaleEnd: "0.75",
};
const box = (size: number) => ({ left: -size / 2, right: size / 2, bottom: -size / 2, top: size / 2 });

test("a row becomes an emitter", () => {
  const w = weatherEffect(rain), e = w.model.particleEmitters2[0];
  assert.equal(w.texture, "ReplaceableTextures\\Weather\\rainTail");
  assert.deepEqual([e.speed, e.lifespan, e.filterMode, e.headOrTail, e.tailLength], [-1200, 0.9, 1, 1, 0.14]);
  assert.deepEqual(e.segmentAlpha, [0, 255, 255]);
  assert.deepEqual(e.segmentColor[0].map((c) => Math.round(c * 255)), [100, 150, 140]);
});

test("head or tail or both", () => {
  const kind = (head: string, tail: string) => weatherEffect({ ...rain, head, tail }).model.particleEmitters2[0].headOrTail;
  assert.deepEqual([kind("1", "0"), kind("0", "1"), kind("1", "1")], [0, 1, 2]);
});

test("a region holds about as many streaks as the editor draws over it", () => {
  // we-drive 2026-12-02, SD, 1408 by 1408 regions seen from 1650 (weather.ts WEATHER_DENSITY): the editor drew 185
  // (RLhr, 1800 particles) and 87 (RLlr, 880) streaks where Studio drew 76 and 37 with 0.25 of the row alive over a
  // game view, so its streaks follow the particles alive: the editor's are about 0.25 * 185 / 76 and 0.25 * 87 / 37.
  const seen = [{ particles: "1800", editor: 185, studio: 76 }, { particles: "880", editor: 87, studio: 37 }];
  for (const { particles, editor, studio } of seen) {
    const w = weatherEffect({ ...rain, particles }), e = w.model.particleEmitters2[0];
    placeWeather(w, box(1408), 0);
    const alive = e.emissionRate * e.lifespan, before = (Number(particles) * 0.25 * 1408 * 1408) / (GAME_VIEW * GAME_VIEW);
    const streaks = (alive / before) * studio;
    assert.ok(Math.abs(streaks - editor) / editor < 0.15, `${streaks.toFixed(0)} streaks against the editor's ${editor}`);
    // The control: a quarter drew well under half of the editor's.
    assert.ok(studio / editor < 0.45);
  }
  const w = weatherEffect(rain), e = w.model.particleEmitters2[0];
  placeWeather(w, box(GAME_VIEW), 0);
  assert.equal(e.width, GAME_VIEW);
  assert.ok(Math.abs(e.emissionRate * e.lifespan - 1800 * WEATHER_DENSITY) < 1e-6);
});

test("a small region has as thick a rain, a big one is capped", () => {
  const w = weatherEffect(rain), e = w.model.particleEmitters2[0];
  placeWeather(w, box(GAME_VIEW / 2), 0);
  assert.ok(Math.abs(e.emissionRate * e.lifespan - 450 * WEATHER_DENSITY) < 1e-6);
  placeWeather(w, box(GAME_VIEW * 10), 0);
  assert.ok(Math.abs(e.emissionRate * e.lifespan - MOST_PARTICLES) < 1e-6);
});

test("it starts at its height over the ground", () => {
  const w = weatherEffect(rain), at = placeWeather(w, box(1000), 50);
  assert.equal(at[14], 818);
  // Over the box's middle, less half the way the rain goes sideways (the row leans 15 and 15).
  assert.ok(Math.abs(at[12] + w.drift[0] / 2) < 1e-3 && Math.abs(at[13] + w.drift[1] / 2) < 1e-3);
});

test("rain leans by angx toward +y and by angy toward -x, as the editor's streaks", () => {
  // we-drive SD 2026-12-02 (weather.ts weatherTilt): the streaks' vanishing points give the world direction they fall
  // in, per unit down: RLhr (angx, angy 10) -0.204, +0.206 from four views; RLlr (5) -0.094, +0.146 from one.
  const seen = [{ ang: "10", x: -0.204, y: 0.206 }, { ang: "5", x: -0.094, y: 0.146 }];
  for (const { ang, x, y } of seen) {
    const w = weatherEffect({ ...rain, angx: ang, angy: ang });
    // The emitter's +Z times the (negative) speed: where a drop goes.
    const fall = [w.tilt[8] * -1200, w.tilt[9] * -1200, w.tilt[10] * -1200];
    const perDown = [fall[0] / -fall[2], fall[1] / -fall[2]];
    assert.ok(Math.abs(perDown[0] - x) < 0.04 && Math.abs(perDown[1] - y) < 0.06, `${perDown} against ${x}, ${y}`);
    // The control: straight down is 0.2 off for RLhr.
    if (ang === "10") assert.ok(Math.abs(0 - x) > 0.15 && Math.abs(0 - y) > 0.15);
    // The box starts upwind by half its sideways way, so the rain comes down over it.
    const at = placeWeather(w, box(1000), 0);
    assert.ok(at[12] > 0 && at[13] < 0, `${at[12]}, ${at[13]}`);
    assert.ok(Math.abs(w.drift[0] - fall[0] * 0.9) < 1e-3 && Math.abs(w.drift[1] - fall[1] * 0.9) < 1e-3);
  }
  // No angles: straight down, no drift.
  const still = weatherEffect({ ...rain, angx: "0", angy: "0" });
  assert.deepEqual([still.tilt[8], still.tilt[9], still.tilt[10], ...still.drift].map((v) => v + 0), [0, 0, 1, 0, 0]);
});

test("the box is a game view's size at any distance", () => {
  const wide = (x: number, y: number) => viewBox(x, y).right - viewBox(x, y).left;
  assert.equal(wide(100, 0), GAME_VIEW);
  assert.equal(viewBox(100, 50).left, 100 - GAME_VIEW / 2);
  assert.equal(viewBox(0, 0).top - viewBox(0, 0).bottom, GAME_VIEW);
});

test("a row says whether the fog goes over it (useFog) and which ambient sound plays with it", () => {
  const w = weatherEffect({ ...rain, useFog: "1", AmbientSound: "AmbientSoundRain" });
  assert.deepEqual([w.fogged, w.sound], [true, "AmbientSoundRain"]);
  const clear = weatherEffect({ ...rain, useFog: "0", AmbientSound: "-" });
  assert.deepEqual([clear.fogged, clear.sound], [false, ""]);
  // A row without the columns is fogged and silent.
  assert.deepEqual([weatherEffect(rain).fogged, weatherEffect(rain).sound], [true, ""]);
});
