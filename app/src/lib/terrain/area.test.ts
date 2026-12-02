import assert from "node:assert/strict";
import { test } from "node:test";
import { BORDER_ALPHA, BORDER_PATCH, BORDER_SPREAD, borderPatch, borderReach, borderShade, borderShadeRect, borderStretch, darkWaterCorners, hdBorderKeep, hdBorderKnee, isBackdrop, stretchedBorderAlpha, type BorderSpread } from "./area";
import { mapEdgeTiles, markMapEdge, onBoundary, playableEdgeTiles, setWaterLevel, validComplements, type Corner, type Terrain } from "./w3e";

/** A terrain of `tilesX` by `tilesY` tiles, its map edge marked for these complements (left, right, bottom, top). */
function marked(tilesX: number, tilesY: number, complements: number[]): Terrain {
  const corners = Array.from({ length: (tilesX + 1) * (tilesY + 1) }, () => ({ rawWater: 0x2000 }) as Corner);
  const t = { width: tilesX + 1, height: tilesY + 1, offsetX: 0, offsetY: 0, corners } as Terrain;
  markMapEdge(t, complements);
  return t;
}

test("the border's shade covers the tiles the terrain marks as past the playable map, fading over the first playable cell", () => {
  // Left 1, right 2, bottom 1, top 0, on 5 by 3 tiles: texels on the pathing cells' corners, 21 by 13.
  const { rgba, width, height } = borderShade({ width: 6, height: 4 }, playableEdgeTiles({ width: 6, height: 4 }, [1, 2, 1, 0]));
  assert.deepEqual([width, height], [21, 13]);
  const a = (x: number, y: number) => rgba[(y * width + x) * 4 + 3];
  // Row 8 (inside the bottom border's reach): dark up to the corner on the playable edge (x 4), clear from the first
  // playable cell's far corner (x 5) to the last one before the right border (x 11), dark again from its edge (x 12).
  const row = [...Array(width).keys()].map((x) => (a(x, 8) ? "#" : ".")).join("");
  assert.equal(row, "#####.......#########");
  // The bottom border's top edge (y 4) is dark, the next corner row clear; the top row (no border there) clear inside.
  assert.equal(a(8, 4), 218);
  assert.equal(a(8, 5), 0);
  assert.equal(a(8, 12), 0);
  assert.ok([...rgba].every((v, i) => i % 4 === 3 || v === 0), "black");
});

/** The border shade's alpha (0 to 1) at world (x, y), sampled as the GPU's linear filter reads the texture over its rect
 *  (area.ts borderShadeRect; clamped at the edges). */
function shadeAt(t: Terrain, edge: Uint8Array, spread: BorderSpread, x: number, y: number): number {
  const { rgba, width, height } = borderShade(t, edge, spread);
  const [rx, ry, rw, rh] = borderShadeRect(t, spread);
  const u = ((x - rx) / rw) * width - 0.5, v = ((y - ry) / rh) * height - 0.5;
  const at = (i: number, j: number) => rgba[(Math.min(height - 1, Math.max(0, j)) * width + Math.min(width - 1, Math.max(0, i))) * 4 + 3] / 255;
  const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
  return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
}

/** How far inside an edge the shade's alpha falls to half of BORDER_ALPHA (`shade(d)`: the alpha d units inside). */
function halfInside(shade: (d: number) => number): number {
  const half = BORDER_ALPHA / 255 / 2;
  for (let d = 0; d < 200; d += 0.25) if (shade(d) <= half) return d;
  return Infinity;
}

test("the border's shade reaches a further half cell in where the editor's does: HD on every side, SD west and east", () => {
  // 10 by 10 tiles from 0, 0; left 2, right 2, bottom 2, top 2: the playable edges at 256 and 1024 on both axes.
  const t = marked(10, 10, [2, 2, 2, 2]), edge = mapEdgeTiles(t);
  const sides = (spread: BorderSpread) => ({
    west: halfInside((d) => shadeAt(t, edge, spread, 256 + d, 640)),
    east: halfInside((d) => shadeAt(t, edge, spread, 1024 - d, 640)),
    south: halfInside((d) => shadeAt(t, edge, spread, 640, 256 + d)),
    north: halfInside((d) => shadeAt(t, edge, spread, 640, 1024 - d)),
  });
  // we-drive 2026-11-19 (nv-L.w3x, game view, oblique): the editor's half 37 units in on every side in HD; in SD 30.6
  // west, 39.0 east, 13.5 south, 22.4 north. Corners on every side (Studio before, the control) put it at 16.
  assert.deepEqual(sides({ x: false, y: false }), { west: 16, east: 16, south: 16, north: 16 });
  assert.deepEqual(sides(BORDER_SPREAD.hd), { west: 32, east: 32, south: 32, north: 32 });
  // SD moved 4 units south (branch we-compare-18) and 4.5 west (2026-12-02): within 3 units of the editor in the south
  // and north, where the centred shade (the control) was 6.4 too little in the north. West and east, where the reach
  // and the stretch come in too, are compared in the next test.
  assert.deepEqual(sides(BORDER_SPREAD.sd), { west: 27.5, east: 36.5, south: 12, north: 20 });
  const editorSd = { south: 13.5, north: 22.4 };
  const off = (s: Record<string, number>) => Math.max(...Object.entries(editorSd).map(([k, v]) => Math.abs(s[k] - v)));
  assert.ok(off(sides(BORDER_SPREAD.sd)) <= 3);
  assert.ok(off(sides({ x: true, y: false })) > 6, "control: not moved");
  // Past the edge and well inside, the same as before: full shade one cell out, none two cells in.
  for (const spread of [BORDER_SPREAD.hd, BORDER_SPREAD.sd]) {
    // (Within rounding: SD's half-unit shift leaves the linear filter's weights a hair off whole numbers.)
    assert.ok(Math.abs(shadeAt(t, edge, spread, 256 - 32, 640) - BORDER_ALPHA / 255) < 1e-12);
    assert.ok(Math.abs(shadeAt(t, edge, spread, 640, 1024 + 32) - BORDER_ALPHA / 255) < 1e-12);
    assert.ok(Math.abs(shadeAt(t, edge, spread, 256 + 64, 640)) < 1e-12);
    assert.ok(Math.abs(shadeAt(t, edge, spread, 640, 640)) < 1e-12);
  }
  // The texture's size and place: a texel per cell's middle along a spread axis, per corner along the other.
  assert.deepEqual(borderShadeRect(t, BORDER_SPREAD.sd), [-4.5, -20, 1280, 1312]);
  const { width, height } = borderShade(t, edge, BORDER_SPREAD.sd);
  assert.deepEqual([width, height], [40, 41]);
});

/** The border shade's alpha at world (x, y) as the shaders read it (lib/model/renderer.ts BORDER_ALPHA_GLSL): the
 *  reachedAlpha over shadeAt (the largest of the shade there and `reach` away along each axis; borderReach gives the
 *  shaders that distance in texture units), and with the reach grown by the stretch, the two put together by
 *  stretchedBorderAlpha (borderStretch). */
function fadeAt(t: Terrain, edge: Uint8Array, spread: BorderSpread, x: number, y: number): number {
  const [ru, rv] = borderReach(t, spread), [su, sv, k, full] = borderStretch(t, spread), [, , rw, rh] = borderShadeRect(t, spread);
  const reached = (rx: number, ry: number) => Math.max(shadeAt(t, edge, spread, x, y), shadeAt(t, edge, spread, x - rx, y), shadeAt(t, edge, spread, x + rx, y), shadeAt(t, edge, spread, x, y - ry), shadeAt(t, edge, spread, x, y + ry));
  const a0 = reached(ru * rw, rv * rh);
  return k > 0 ? stretchedBorderAlpha(a0, reached((ru + su) * rw, (rv + sv) * rh), k, full) : a0;
}

test("the reach grows the dark into the playable map: the fade's halves where the editor's are", () => {
  const t = marked(10, 10, [2, 2, 2, 2]), edge = mapEdgeTiles(t);
  const sides = (spread: BorderSpread) => {
    const at = (x: number, y: number) => (spread.knee ? hdBorderKnee(fadeAt(t, edge, spread, x, y)) : fadeAt(t, edge, spread, x, y));
    return {
      west: halfInside((d) => at(256 + d, 640)), east: halfInside((d) => at(1024 - d, 640)),
      south: halfInside((d) => at(640, 256 + d)), north: halfInside((d) => at(640, 1024 - d)),
    };
  };
  assert.deepEqual(borderReach(t, BORDER_SPREAD.hd), [3 / 1280, 3 / 1280]);
  assert.deepEqual(borderReach(t, { x: true, y: true }), [0, 0], "none without a reach");
  assert.deepEqual(borderReach(t, { x: true, y: false, reach: [3, 1] }), [3 / 1280, 1 / 1312], "x and y apart");
  // The editor: HD 37 on every side (we-drive 2026-11-19, nv-L); SD south 13.5 and north 22.4 (the same), west 32.7
  // and east 42.5 (2026-12-02, the checker map from above at 1200, the fade with the ground's texture divided out by
  // a copy of the map whose playable part reaches 2 tiles further: the same round as the next test; 2026-11-19's
  // oblique look on nv-L gave 30.6 and 39.0). HD with its knee (hdBorderKnee): the 2026-12-02 round from above put the
  // editor's half 39.4 units in on the west and east, a little further than that oblique 37.
  assert.deepEqual(sides(BORDER_SPREAD.hd), { west: 40, east: 40, south: 40, north: 40 });
  const sd = sides(BORDER_SPREAD.sd), editorSd = { west: 32.7, east: 42.5, south: 13.5, north: 22.4 };
  for (const [k, v] of Object.entries(editorSd)) assert.ok(Math.abs(sd[k as keyof typeof sd] - v) <= 1.1, `${k}: ${sd[k as keyof typeof sd]} against ${v}`);
});

test("SD's fade across the west and east edges is the editor's within 4 levels at every 4 pixels", () => {
  // checker.w3x (make-camera-checker.mjs: 64 by 64 tiles from -4096, complements 6, 6, 4, 8: the playable edges at x
  // -3328 and 3328), we-drive 2026-12-02, SD, game view, `--look ±3600,0,1200,270,70,90`, 0.961 pixels a unit with
  // the camera's x at pixel 592. The editor's share of the lit ground (the picture over the same view of a copy whose
  // playable part reaches 2 tiles further, so the texture divides out; rows 30 to 810, the channels summed) every
  // 4 pixels across each fade, the lit grass's green there about 105.
  const t = { ...marked(64, 64, [6, 6, 4, 8]), offsetX: -4096, offsetY: -4096 }, edge = mapEdgeTiles(t);
  const west = [[864, 0.158], [868, 0.158], [872, 0.26], [876, 0.353], [880, 0.46], [884, 0.553], [888, 0.655], [892, 0.757], [896, 0.859], [900, 0.965], [904, 1]];
  const east = [[310, 0.163], [306, 0.174], [302, 0.275], [298, 0.37], [294, 0.472], [290, 0.568], [286, 0.674], [282, 0.775], [278, 0.881], [274, 0.998], [270, 0.999]];
  const worst = (spread: BorderSpread) => Math.max(...[[-3600, west], [3600, east]].flatMap(([camera, list]) => (list as number[][]).map(([px, editor]) => {
    const x = (camera as number) + (px - 592) / 0.961;
    return Math.abs(1 - fadeAt(t, edge, spread, x, 0) - editor) * 105;
  })));
  assert.ok(worst(BORDER_SPREAD.sd) <= 4, `${worst(BORDER_SPREAD.sd).toFixed(1)} levels`);
  // The control: Studio before (reach 2.5 both ways, no stretch) was up to 9 to 11 levels brighter mid-fade.
  assert.ok(worst({ ...BORDER_SPREAD.sd, reach: 2.5, stretch: undefined }) > 6);
});

test("HD's fade across the west and east edges is the editor's within 4 levels at every 4 pixels", () => {
  // The same map, looks and pictures as the SD test above (we-drive 2026-12-02), HD: per column the alpha that turns
  // the lit picture into the border picture under hdBorderKeep's rule (rows 200 to 600, the channels together), every
  // 4 pixels across each fade; the lit grass's green there about 100 (west) and 117 (east).
  const t = { ...marked(64, 64, [6, 6, 4, 8]), offsetX: -4096, offsetY: -4096 }, edge = mapEdgeTiles(t);
  const west = [[868, 0.85], [872, 0.834], [876, 0.782], [880, 0.713], [884, 0.654], [888, 0.562], [892, 0.397], [896, 0.238], [900, 0.08], [904, 0], [908, 0]];
  const east = [[316, 0.85], [312, 0.85], [308, 0.794], [304, 0.731], [300, 0.674], [296, 0.604], [292, 0.438], [288, 0.276], [284, 0.117], [280, 0], [276, 0]];
  const dec = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const enc = (l: number) => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
  const green = (lit: number, a: number) => enc(dec(lit / 255) * hdBorderKeep(a));
  const worst = (spread: BorderSpread) => Math.max(...([[-3600, west, 100], [3600, east, 117]] as const).flatMap(([camera, list, lit]) => list.map(([px, editor]) => {
    const x = camera + (px - 592) / 0.961, a = fadeAt(t, edge, spread, x, 0);
    return Math.abs(green(lit, spread.knee ? hdBorderKnee(a) : a) - green(lit, editor));
  })));
  assert.ok(worst(BORDER_SPREAD.hd) <= 4, `${worst(BORDER_SPREAD.hd).toFixed(1)} levels`);
  // The control: Studio before (reach 5, the straight fade) was up to 12 levels brighter mid-fade.
  assert.ok(worst({ ...BORDER_SPREAD.hd, reach: 5, knee: false }) > 9);
  // The knee: the full shade and none stay, half way along the fade it keeps the full shade's square root.
  const full = BORDER_ALPHA / 255;
  assert.equal(hdBorderKnee(full), full);
  assert.equal(hdBorderKnee(1), 1, "a tile mode's black");
  assert.equal(hdBorderKnee(0), 0);
  assert.ok(Math.abs(1 - hdBorderKnee(full / 2) - Math.sqrt(1 - full)) < 1e-9);
});

test("the stretched fade keeps its dark end and lights the extra cells' share further in, and nothing else", () => {
  const full = BORDER_ALPHA / 255, k = 0.1;
  // A straight fade along a spread axis: the plain one lights u of the way at u cells from its dark end, the grown one
  // u - k; the stretched one u / (1 + k), out to 1 + k cells.
  const plain = (u: number) => full * (1 - Math.min(1, Math.max(0, u)));
  for (const u of [0, 0.05, 0.1, 0.3, 0.5, 0.9, 1, 1.05, 1.1, 1.3]) {
    const got = stretchedBorderAlpha(plain(u), plain(u - k), k, full);
    assert.ok(Math.abs(got - full * (1 - Math.min(1, u / (1 + k)))) < 1e-9, `at ${u}: ${got}`);
  }
  // Where the grown reach changes nothing (an edge of the other axis, or all lit or dark) the plain alpha stays.
  for (const a of [0, 0.3, full]) assert.equal(stretchedBorderAlpha(a, a, k, full), a);
  assert.equal(stretchedBorderAlpha(0.3, 0.5, 0, full), 0.3, "no stretch");
  assert.deepEqual(borderStretch(marked(10, 10, [2, 2, 2, 2]), BORDER_SPREAD.hd), [0, 0, 0, 0], "HD keeps its fade");
  assert.deepEqual(borderStretch(marked(10, 10, [2, 2, 2, 2]), BORDER_SPREAD.sd), [3 / 1280, 0, 3 / 32, full], "SD along x only");
});

test("past the edge an object's shadow image lightens the SD border shade to the editor's patch", () => {
  // we-drive 2026-12-02, SD, the checker map with six LTlt trees past the west edge, from above at 1200: the patch's
  // core on grass and dirt (the editor's colours), the same ground lit inside the map and under the border's shade.
  const full = BORDER_ALPHA / 255, s = (c: number[]) => c.map((v) => v / 255);
  const seen = [
    { lit: [36.0, 115.8, 23.7], shaded: [6.2, 16.5, 5.8], patch: [19.6, 43.9, 25.3] }, // grass
    { lit: [142.9, 99.4, 52.8], shaded: [20.6, 14.9, 9.9], patch: [52.2, 39.5, 34.2] }, // dirt
  ];
  for (const { lit, shaded, patch } of seen) {
    const got = borderPatch(s(shaded), s(lit), 1, full).map((v) => v * 255);
    got.forEach((v, i) => assert.ok(Math.abs(v - patch[i]) <= 4, `${lit}: ${got.map((g) => g.toFixed(1))} against ${patch}`));
    // The control: Studio before darkened the shaded ground further under the image (keeping 0.59 of it).
    assert.ok(Math.max(...shaded.map((v, i) => Math.abs(v * 0.59 - patch[i]))) > 20);
    // No image, or inside the playable map (no shade): the ground as it was.
    assert.deepEqual(borderPatch(s(shaded), s(lit), 0, full), s(shaded));
    assert.deepEqual(borderPatch(s(lit), s(lit), 1, 0), s(lit));
  }
  // Half the image's share, or half the shade, goes half way.
  const half = borderPatch([0.1, 0.1, 0.1], [0.5, 0.5, 0.5], 0.5, full)[0], whole = borderPatch([0.1, 0.1, 0.1], [0.5, 0.5, 0.5], 1, full)[0];
  assert.ok(Math.abs(half - (0.1 + whole) / 2) < 1e-9);
  assert.ok(Math.abs(borderPatch([0.1, 0.1, 0.1], [0.5, 0.5, 0.5], 1, full / 2)[0] - half) < 1e-9);
  assert.ok(BORDER_PATCH.alpha > 0 && BORDER_PATCH.color[2] > BORDER_PATCH.color[0], "a dark blue");
});

test("the tiles past the playable map come from the w3i's complements, whatever the terrain's marks say", () => {
  // As the World Editor (we-drive, AutumnLeaves_S2 with the w3i's left margin 23 and the marks' 15, and the other way
  // round: the dark edge followed the w3i both times). 6 by 4 tiles; the w3i says left 2, right 1, bottom 1, top 0.
  const t = marked(6, 4, [0, 0, 0, 0]);
  t.corners[2 * 7 + 3].rawWater |= 0x4000; // A stale mark inside.
  const rows = (tiles: Uint8Array) => [3, 2, 1, 0].map((y) => [...tiles.slice(y * 6, y * 6 + 6)].map((v) => (v ? "#" : ".")).join(""));
  assert.deepEqual(rows(playableEdgeTiles(t, [2, 1, 1, 0])), ["##...#", "##...#", "##...#", "######"]);
  assert.deepEqual(rows(mapEdgeTiles(t)), ["......", "...#..", "......", "......"], "the marks are another thing");
  // Agreeing marks give the same tiles (markMapEdge writes them from the same rule).
  assert.deepEqual(mapEdgeTiles(marked(6, 4, [2, 1, 1, 0])), playableEdgeTiles(t, [2, 1, 1, 0]));
  // The shade covers what it's given, not the marks.
  const shade = borderShade(t, playableEdgeTiles(t, [2, 1, 1, 0])).rgba, width = 6 * 4 + 1;
  assert.equal(shade[(10 * width + 2) * 4 + 3], 218, "west border");
  assert.equal(shade[(10 * width + 14) * 4 + 3], 0, "the stale mark's tile stays lit");
  // Margins wider than the map leave nothing playable; an empty w3i rule nothing past it.
  assert.ok(playableEdgeTiles(t, [9, 9, 9, 9]).every((v) => v === 1));
  assert.ok(playableEdgeTiles(t, [0, 0, 0, 0]).every((v) => v === 0));
});

test("only four whole numbers from 0 up stand for the playable map", () => {
  assert.deepEqual(validComplements([15, 15, 15, 15]), [15, 15, 15, 15]);
  for (const bad of [undefined, null, [1, 2, 3], [1, 2, 3, 4, 5], [1, 2, -1, 4], [1, 2, 3.5, 4], ["1", 2, 3, 4], { 0: 1 }]) {
    assert.equal(validComplements(bad), null, JSON.stringify(bad));
  }
});

test("HD's border keeps the shade's 1 - a in linear light: the editor's dark land past the edge", () => {
  const dec = (v: number) => ((v / 255 + 0.055) / 1.055) ** 2.4;
  const enc = (l: number) => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
  const keep = hdBorderKeep(BORDER_ALPHA / 255);
  // we-drive 2026-11-19, ws-L and ws-A (make-water-tilesets.mjs --shore), HD, game view, from above: the land inside
  // and past the west edge.
  const seen: [number[], number[]][] = [[[133.2, 92.6, 26.3], [14.5, 7.0, 1.0]], [[31.1, 34.7, 44.7], [1.0, 1.0, 1.8]]];
  for (const [inside, past] of seen) {
    inside.forEach((v, i) => assert.ok(Math.abs(enc(dec(v) * keep) - past[i]) <= 1, `${v} keeps ${enc(dec(v) * keep).toFixed(1)}, the editor ${past[i]}`));
  }
  // The control: SD's plain share of the sRGB value (Studio's HD before) is 4 to 7 levels off on Lordaeron's land.
  assert.ok(Math.abs(133.2 * (1 - BORDER_ALPHA / 255) - 14.5) > 4 || Math.abs(92.6 * (1 - BORDER_ALPHA / 255) - 7.0) > 4);
  assert.equal(hdBorderKeep(0), 1);
  assert.equal(hdBorderKeep(1), 0);
  assert.ok(Math.abs(keep - 0.0185) < 0.0005);
});

test("the classic water is black at corners whose north-east tile is past the playable map, as the editor's", () => {
  // 6 by 4 tiles, left 2, right 1, bottom 1, top 1.
  const t = marked(6, 4, [2, 1, 1, 1]);
  const dark = darkWaterCorners(t, mapEdgeTiles(t));
  const rows = [4, 3, 2, 1, 0].map((y) => [0, 1, 2, 3, 4, 5, 6].map((x) => (dark[y * 7 + x] ? "#" : ".")).join(""));
  // West and south: the corners on the playable edge (column 2, row 1) lit, so the fade lies in the last border tile.
  // East and north: the corners on the playable edge (column 5, row 3) dark, so it lies in the last playable tile.
  assert.deepEqual(rows, ["#######", "#######", "##...##", "##...##", "#######"]);
  assert.equal(darkWaterCorners({ width: 1, height: 1 }, new Uint8Array(0)).length, 1, "no tiles");
});

test("the map edge marks each tile past the playable map at its lower left corner, as the World Editor's maps do", () => {
  // 4 by 3 tiles, so 5 by 4 corners. Left 1, right 1, bottom 0, top 1.
  const corners = Array.from({ length: 20 }, () => ({ rawWater: 0x2000 + 5 }) as Corner);
  corners[0].rawWater |= 0x8000;
  corners[7].rawWater |= 0x4000; // Stale: inside the map.
  const t = { width: 5, height: 4, corners } as Terrain;
  markMapEdge(t, [1, 1, 0, 1]);
  const rows = [0, 1, 2, 3].map((y) => [0, 1, 2, 3, 4].map((x) => (corners[y * 5 + x].rawWater & 0x4000 ? "#" : ".")).join(""));
  assert.deepEqual(rows, ["#..#.", "#..#.", "####.", "....."]);
  assert.equal(corners[0].rawWater & 0x3fff, 0x2000 + 5, "the water level stays");
  assert.equal(corners[0].rawWater & 0x8000, 0x8000, "the other bit stays");
  setWaterLevel(corners[0], 0x2100);
  assert.equal(corners[0].rawWater & 0x4000, 0x4000, "a new water level keeps the mark");
});

test("a tile counts as Boundary when one of its corners is painted, the same tiles the view darkens", () => {
  const corners = Array.from({ length: 16 }, () => ({ boundary: false }) as Corner);
  corners[5].boundary = true; // Corner (1, 1), at world 128, 128.
  const t = { width: 4, height: 4, offsetX: 0, offsetY: 0, corners } as Terrain;
  assert.equal(onBoundary(t, 64, 64), true, "the tile south-west of it");
  assert.equal(onBoundary(t, 200, 200), true, "the tile north-east of it");
  assert.equal(onBoundary(t, 300, 64), false, "two tiles away");
  assert.equal(onBoundary(t, -10, 64), false, "off the map");
  assert.equal(onBoundary(t, 64, 400), false, "past the last row of tiles");
});

test("trees and doodads may stand in the border, units and items may not", () => {
  const playable = { left: 0, bottom: 0, right: 1000, top: 1000 }, whole = { left: -500, bottom: -500, right: 1500, top: 1500 };
  assert.equal(isBackdrop("w3b", -100, 500, playable, whole), true);
  assert.equal(isBackdrop("w3d", 1200, 1200, playable, whole), true);
  assert.equal(isBackdrop("w3u", -100, 500, playable, whole), false);
  assert.equal(isBackdrop("w3t", -100, 500, playable, whole), false);
  assert.equal(isBackdrop("w3b", 500, 500, playable, whole), false, "inside, the ground still decides");
  assert.equal(isBackdrop("w3b", -900, 500, playable, whole), false, "off the map altogether");
  assert.equal(isBackdrop("w3b", -100, 500, null, whole), false, "bounds unknown: no exception");
});
