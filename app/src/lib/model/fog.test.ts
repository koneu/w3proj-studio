import assert from "node:assert/strict";
import { test } from "node:test";
import { fogAmount, fogColorForBlend, fogOf, particleFog, viewFog } from "./fog";

const fog = { style: 0, start: 3000, end: 5000, density: 0.5, color: [255, 128, 0, 255] };

test("fog counts only when the map switches it on: most hold values they don't use", () => {
  assert.equal(fogOf({ flags: 0, fog }), null);
  assert.equal(fogOf({ flags: 0x10, fog }), null);
  assert.equal(fogOf({ flags: 0x2000 }), null, "older maps have no fog at all");
  assert.ok(fogOf({ flags: 0x2000 | 0x10, fog }));
});

test("the colour is stored blue first", () => {
  assert.deepEqual(fogOf({ flags: 0x2000, fog })?.color, [0, 128 / 255, 1]);
});

test("the far fog is the colour the World Editor draws for the w3i's bytes (we-drive, branch fog-rb-swap)", () => {
  // Copies of cliff.w3m with linear fog 200–1500, game view on, SD: w3i bytes 40, 80, 220 drew 220, 80, 40 (red)
  // in the editor's far fog, bytes 220, 80, 40 drew 40, 80, 220 (blue). The editor's own script for
  // 02c_Fog_Linear_Near (bytes 220, 200, 190) says SetTerrainFogExV( …, 0.745, 0.784, 0.863 ): red 190 first.
  const drawn = (bytes: number[]) => fogOf({ flags: 0x2000, fog: { ...fog, color: [...bytes, 255] } })!.color.map((c) => Math.round(c * 255));
  assert.deepEqual(drawn([40, 80, 220]), [220, 80, 40]);
  assert.deepEqual(drawn([220, 80, 40]), [40, 80, 220]);
  assert.deepEqual(drawn([220, 200, 190]), [190, 200, 220]);
});

test("linear fog runs from start to end, squared", () => {
  assert.equal(fogAmount(fog, 1000), 0);
  assert.equal(fogAmount(fog, 3000), 0);
  assert.equal(fogAmount(fog, 4000), 0.25);
  assert.equal(fogAmount(fog, 5000), 1);
  assert.equal(fogAmount(fog, 9000), 1);
});

test("a fog with no length is a wall, not a division by nothing", () => {
  const wall = { ...fog, start: 4000, end: 4000 };
  assert.equal(fogAmount(wall, 3999), 0);
  assert.equal(fogAmount(wall, 4000), 1);
});

test("exponential fog grows with distance and density, and stays in range", () => {
  const exp = { ...fog, style: 1, density: 0.0005 };
  assert.equal(fogAmount(exp, 0), 0);
  assert.ok(fogAmount(exp, 2000) > fogAmount(exp, 1000));
  assert.ok(fogAmount({ ...exp, density: 2 }, 1000) > fogAmount(exp, 1000));
  assert.ok(fogAmount(exp, 1e7) <= 1);
  assert.ok(fogAmount({ ...exp, style: 2 }, 100) < fogAmount(exp, 100), "squared starts slower");
});

const close = (actual: number, expected: number, what?: string) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what ?? ""} ${actual} is not ${expected}`);

test("the exponential styles are Direct3D's squared, the density per world unit as the map stores it", () => {
  // exp: 1/e^(d·density) is left of the colour; exp2: 1/e^((d·density)²); the amount squared.
  close(fogAmount({ ...fog, style: 1, density: 0.001 }, 1000), (1 - Math.exp(-1)) ** 2);
  close(fogAmount({ ...fog, style: 1, density: 0.002 }, 1000), (1 - Math.exp(-2)) ** 2);
  close(fogAmount({ ...fog, style: 2, density: 0.001 }, 1000), (1 - Math.exp(-1)) ** 2);
  close(fogAmount({ ...fog, style: 2, density: 0.001 }, 2000), (1 - Math.exp(-4)) ** 2);
  close(fogAmount({ ...fog, style: 1, density: 0.0003 }, 0), 0, "nothing at the eye");
});

test("density 0.5 is fog all over from the game's camera, as the game shows (02e, 02f)", () => {
  // The game's camera is 1650 from what it looks at, 56° down: the nearest ground on screen is about 1000 away.
  for (const style of [1, 2]) {
    const map = fogOf({ flags: 0x2000, fog: { ...fog, style, density: 0.5 } })!;
    assert.ok(fogAmount(map, 1000) > 0.999, `style ${style}: ${fogAmount(map, 1000)}`);
    assert.ok(fogAmount(map, 100) > 0.999, `style ${style} even close: ${fogAmount(map, 100)}`);
  }
});

test("a near linear fog (02c, 500 to 2200) covers the far rows from the game's camera", () => {
  const map = fogOf({ flags: 0x2000, fog: { ...fog, style: 0, start: 500, end: 2200 } })!;
  // What the camera looks at is 1650 from the eye: two thirds of the way, (2/3)² fog. Rows further north are deeper still.
  close(fogAmount(map, 1650), (1150 / 1700) ** 2);
  assert.equal(fogAmount(map, 2200), 1);
});

test("layers that add or multiply fade to what leaves the picture alone, the others to the fog's colour", () => {
  const c: [number, number, number] = [0.75, 0.78, 0.86];
  assert.deepEqual(fogColorForBlend(0, c), c, "none");
  assert.deepEqual(fogColorForBlend(1, c), c, "transparent");
  assert.deepEqual(fogColorForBlend(2, c), c, "blend");
  assert.deepEqual(fogColorForBlend(3, c), [0, 0, 0], "additive adds nothing");
  assert.deepEqual(fogColorForBlend(4, c), [0, 0, 0], "add alpha adds nothing");
  assert.deepEqual(fogColorForBlend(5, c), [1, 1, 1], "modulate times one");
  assert.deepEqual(fogColorForBlend(6, c), [0.5, 0.5, 0.5], "modulate 2x times two halves");
});

test("the 3.0 terrain fog block brings its Max Opacity and Draw Fog Over Sky; a map without it has neither", () => {
  assert.equal(fogOf({ flags: 0x2000, fog })?.maxOpacity, undefined);
  assert.equal(fogOf({ flags: 0x2000, fog })?.overSky, undefined);
  const block = { heightStart: 0, heightEnd: 0, linearStart: 0, linearEnd: 0, maxOpacity: 0.8, drawOverSky: 1 };
  const f = fogOf({ flags: 0x2000, fog, terrainFog: block })!;
  assert.equal(f.maxOpacity, 0.8);
  assert.equal(f.overSky, true);
  // Any other number than 0 is drawn over the sky too; 0 isn't.
  assert.equal(fogOf({ flags: 0x2000, fog, terrainFog: { ...block, drawOverSky: 0 } })?.overSky, undefined);
  assert.equal(fogOf({ flags: 0x2000, fog, terrainFog: { ...block, drawOverSky: 7 } })?.overSky, true);
  // Max Opacity stays within 0 to 1; a value that isn't a number is left out (no cap).
  assert.equal(fogOf({ flags: 0x2000, fog, terrainFog: { ...block, maxOpacity: 5 } })?.maxOpacity, 1);
  assert.equal(fogOf({ flags: 0x2000, fog, terrainFog: { ...block, maxOpacity: -1 } })?.maxOpacity, 0);
  assert.equal(fogOf({ flags: 0x2000, fog, terrainFog: { ...block, maxOpacity: "f32:0x7fc00000" } })?.maxOpacity, undefined);
  // The block counts only with the fog on.
  assert.equal(fogOf({ flags: 0, fog, terrainFog: block }), null);
});

test("Max Opacity scales the fog before the square, at any depth and style", () => {
  assert.equal(fogAmount({ ...fog, maxOpacity: 0.5 }, 9000), 0.25);
  assert.equal(fogAmount({ ...fog, maxOpacity: 0.5 }, 4000), 0.0625);
  assert.equal(fogAmount({ ...fog, style: 1, maxOpacity: 0.5 }, 1e9), 0.25);
  assert.equal(fogAmount({ ...fog, maxOpacity: undefined }, 9000), 1);
});

test("particles and weather are fogged like models: the map's fog, in the colour that changes nothing for their blend", () => {
  const f = fogOf({ flags: 0x2000, fog, terrainFog: { maxOpacity: 0.6, drawOverSky: 0 } })!;
  // Blend and alpha key fade to the fog's colour; additive to black, modulate to white, modulate 2x to grey.
  for (const filter of [0, 4]) assert.deepEqual(particleFog(f, filter)?.color, f.color);
  assert.deepEqual(particleFog(f, 1)?.color, [0, 0, 0]);
  assert.deepEqual(particleFog(f, 2)?.color, [1, 1, 1]);
  assert.deepEqual(particleFog(f, 3)?.color, [0.5, 0.5, 0.5]);
  // The rest of the fog goes with it, Max Opacity too.
  assert.deepEqual([particleFog(f, 0)?.start, particleFog(f, 0)?.end, particleFog(f, 0)?.maxOpacity], [3000, 5000, 0.6]);
  // No map fog, or a weather the table says is not fogged: none.
  assert.equal(particleFog(null, 0), null);
  assert.equal(particleFog(f, 0, false), null);
});

test("fog styles 3 to 5 are not exponential 2: height by height, new exponentials from the start", () => {
  const height = { style: 3, start: 0, end: 1000, density: 0.5, heightStart: 100, heightEnd: 0 };
  assert.equal(fogAmount(height, 1000, 200), 0, "above the height start: none");
  assert.equal(fogAmount(height, 1000, 50), 0.25);
  assert.equal(fogAmount(height, 1000, -10), 1);
  assert.equal(fogAmount(height, 500, -10), 0.25, "and by distance");
  const e1 = { style: 4, start: 100, end: 5000, density: 0.001 };
  assert.equal(fogAmount(e1, 100), 0);
  assert.ok(Math.abs(fogAmount(e1, 1100) - (1 - Math.exp(-1)) ** 2) < 1e-9);
  assert.ok(Math.abs(fogAmount({ ...e1, style: 5 }, 600) - (1 - Math.exp(-0.25)) ** 2) < 1e-9);
  assert.equal(fogAmount({ ...e1, style: 5 }, 5000), 1);
  assert.notEqual(fogAmount(e1, 1100), fogAmount({ ...e1, style: 2 }, 1100));
});

test("the terrain view draws the fog as the World Editor's view does: no New Exponential, Classic without Height or Max Opacity", () => {
  // we-drive 2026-12-05 (make-picture-checks fog maps, 1650 away): styles 4 and 5 drew the fogless picture in SD and HD;
  // in SD Height drew the Linear map's amounts (0.32, 0.25, 0.18 from the top) and Max Opacity 0.5 changed nothing.
  const block = { heightStart: 100, heightEnd: -100, maxOpacity: 0.5, drawOverSky: 0 };
  const map = (style: number) => fogOf({ flags: 0x2000, fog: { ...fog, style, start: 500, end: 3000, density: 0.0005 }, terrainFog: block })!;
  for (const style of [4, 5]) for (const classic of [true, false]) assert.equal(viewFog(map(style), classic), null, `style ${style}, ${classic ? "SD" : "HD"}`);
  const linear = viewFog(map(0), true)!;
  close(fogAmount(linear, 1650), (1150 / 2500) ** 2, "Classic: no cap");
  const height = viewFog(map(3), true)!;
  assert.equal(height.style, 0, "Classic: Height is Linear");
  close(fogAmount(height, 1650, 0), fogAmount(linear, 1650), "whatever the height range");
  close(fogAmount(viewFog(map(1), true)!, 1650), fogAmount({ ...map(1), maxOpacity: 1 }, 1650), "Exponential: no cap either");
  // Reforged keeps the map's fog as it is, mixed in linear light; no fog stays none.
  assert.deepEqual(viewFog(map(3), false), { ...map(3), linear: true });
  assert.equal(viewFog(null, true), null);
});

test("the fog amounts are the World Editor's (we-drive 2026-12-05): Direct3D's fog squared", () => {
  // Bands of the editor's pictures (SD, sRGB), the depth from Studio's own Linear picture of the same view.
  const lin = { style: 0, start: 500, end: 3000, density: 0.0005 };
  for (const [depth, measured] of [[935, 0.030], [1208, 0.080], [1739, 0.246], [2446, 0.607], [2997, 0.998]]) {
    assert.ok(Math.abs(fogAmount(lin, depth) - measured) < 0.01, `Linear at ${depth}: ${fogAmount(lin, depth)} against ${measured}`);
  }
  assert.ok(Math.abs(fogAmount({ ...lin, start: 0 }, 1552) - 0.268) < 0.01, "start 0");
  assert.ok(Math.abs(fogAmount({ ...lin, start: 1000 }, 1552) - 0.076) < 0.01, "start 1000");
  assert.ok(Math.abs(fogAmount({ ...lin, style: 1 }, 1552) - 0.291) < 0.01, "Exponential");
  assert.ok(Math.abs(fogAmount({ ...lin, style: 2 }, 1552) - 0.205) < 0.01, "Exponential 2");
  // HD, in linear light: Max Opacity 0.5 kept 0.243 of the fog.
  assert.ok(Math.abs(fogAmount({ ...lin, maxOpacity: 0.5 }, 1739) / fogAmount(lin, 1739) - 0.243) < 0.01);
});
