import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { NO_BUILD, NO_WALK, NO_WATER } from "../../lib/terrain/pathing";
import { parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { renderMinimap, type MinimapInput, type Rgb } from "./minimap";
import { DEFAULT_EXPORT, PANEL_EXPORT, exportMinimap, gameMinimapSource, panelExport, exportPicture, pathingOverlay, type ExportOptions, type ExportSource } from "./minimapexport";
import { minimapObjects } from "./minimapgen";
import type { Placed } from "./objects";
import { fixturePath } from "../../lib/testhelpers/testutil";
import { iconPixel, iconWorld } from "../../lib/terrain/minimapicons";

/** 17×17 corners, all one tile, no water; the playable area is the inner 8×8 tiles (margins 4). */
function source(opts: { units?: Placed[]; regions?: Awaited<ReturnType<ExportSource["regions"]>>; camps?: Awaited<ReturnType<ExportSource["camps"]>> } = {}): ExportSource & { asked: string[] } {
  const width = 17, height = 17;
  const corners = Array.from({ length: width * height }, () => ({ texture: 0, hasWater: false, water: 0, height: 0, layer: 2, boundary: false }));
  const terrain = { width, height, offsetX: -1024, offsetY: -1024, corners, groundTiles: ["Lgrs"], tileset: "L" } as unknown as Terrain;
  const asked: string[] = [];
  const icon = { width: 2, height: 2, rgba: Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]) };
  return {
    asked,
    base: { terrain, margins: [4, 4, 4, 4], tileColor: () => [100, 200, 100], waterColor: [0, 0, 192], objects: [{ x: 0, y: 0, rgb: [250, 0, 250] }] },
    terrain, units: opts.units ?? [],
    pathing: async () => { asked.push("pathing"); const cells = new Uint8Array(64 * 64).fill(NO_WATER); cells.fill(NO_WATER | NO_WALK, 0, 64 * 32); return { cells, width: 64, height: 64 }; },
    regions: async () => { asked.push("regions"); return opts.regions ?? []; },
    iconKind: async () => { asked.push("icons"); return (u) => (u.id === "ngol" ? 0 : null); },
    iconImage: async () => icon,
    camps: async () => { asked.push("camps"); return opts.camps ?? []; },
    // Flat colours: the grain would scatter the pixels these tests look at.
    params: { groundNoise: 0 },
  };
}
const px = (rgba: Uint8ClampedArray, size: number, x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 3)];
const opts = (o: Partial<ExportOptions> = {}): ExportOptions => ({ ...DEFAULT_EXPORT, smooth: false, ...o });
const unit = (id: string, x: number, y: number, player = 0): Placed => ({ id, variation: 0, position: [x, y, 0], angle: 0, scale: [1, 1, 1], player });

test("the picture has the chosen size, and the playable area fills it unless the whole map is asked for", async () => {
  const s = source();
  const playable = await exportPicture(s, opts({ size: 64, doodads: false }));
  assert.equal(playable.length, 64 * 64 * 4);
  // The map's 4 outer columns of tiles (of 16) are another ground: the playable picture is all the inner ground, the
  // whole map's picture has the border at its west edge.
  const bordered = source();
  bordered.terrain.groundTiles = ["Lgrs", "Ldrt"];
  bordered.terrain.corners.forEach((c, i) => { c.texture = i % 17 < 4 ? 1 : 0; });
  bordered.base = { ...bordered.base, tileColor: (id) => (id === "Ldrt" ? [10, 20, 30] : [100, 200, 100]) };
  assert.deepEqual(px(await exportPicture(bordered, opts({ size: 64, doodads: false })), 64, 0, 32), [100, 200, 100]);
  const whole = await exportPicture(bordered, opts({ size: 64, doodads: false, playableOnly: false }));
  assert.deepEqual(px(whole, 64, 0, 32), [10, 20, 30]);
  assert.deepEqual(px(whole, 64, 32, 32), [100, 200, 100]);
  // The doodad at the centre is bigger on the playable picture (it covers fewer tiles).
  const dot = (rgba: Uint8ClampedArray) => { let n = 0; for (let i = 0; i < 64 * 64; i++) if (rgba[i * 4] === 250) n++; return n; };
  const a = await exportPicture(s, opts({ size: 64 })), b = await exportPicture(s, opts({ size: 64, playableOnly: false }));
  assert.ok(dot(a) > dot(b) && dot(b) > 0, `${dot(a)} vs ${dot(b)}`);
  assert.equal(dot(await exportPicture(s, opts({ size: 64, doodads: false }))), 0);
});

test("without terrain the ground is black; pathing, units, regions and icons are drawn when asked", async () => {
  const s = source({ units: [unit("hfoo", -256, 256, 1), unit("ngol", 256, 256), unit("sloc", 256, -256, 0), unit("hfoo", -256, -256, 27)], regions: [{ left: -512, bottom: -512, right: -256, top: -256, color: { red: 255, green: 0, blue: 0 } }] });
  const bare = await exportPicture(s, opts({ size: 64, terrain: false, doodads: false, units: false, icons: false }));
  assert.deepEqual(px(bare, 64, 10, 10), [0, 0, 0]);
  assert.deepEqual(s.asked, []);
  // Pathing: the south half unwalkable (red over the ground), the north half free.
  const paths = await exportPicture(s, opts({ size: 64, doodads: false, units: false, icons: false, pathing: true }));
  assert.ok(px(paths, 64, 32, 60)[0] > 150 && px(paths, 64, 32, 60)[1] < 120, String(px(paths, 64, 32, 60)));
  assert.deepEqual(px(paths, 64, 32, 4), [100, 200, 100]);
  // A unit in its owner's colour (blue for player 2), start locations aren't units.
  const units = await exportPicture(s, opts({ size: 64, doodads: false, units: true, icons: false }));
  assert.deepEqual(px(units, 64, 16, 16), [0, 66, 255]);
  assert.deepEqual(px(units, 64, 48, 48), [100, 200, 100]);
  // The gold mine is the owner's (player 0: red here); a unit of a player past the colours is the neutral grey.
  assert.deepEqual(px(units, 64, 48, 16), [255, 3, 3]);
  assert.deepEqual(px(units, 64, 16, 48), [46, 45, 46]);
  // Regions: outlined in their colour.
  const regions = await exportPicture(s, opts({ size: 64, doodads: false, units: false, icons: false, regions: true }));
  assert.deepEqual(px(regions, 64, 0, 63), [255, 0, 0]);
  // Icons: the gold mine white, the start location in its player's colour; the footman has none.
  const icons = await exportPicture(s, opts({ size: 64, doodads: false, units: false, icons: true }));
  assert.deepEqual(px(icons, 64, 48, 16), [255, 255, 255]);
  assert.deepEqual(px(icons, 64, 48, 48), [255, 3, 3]);
  assert.deepEqual(px(icons, 64, 16, 16), [100, 200, 100]);
  assert.deepEqual(s.asked, ["pathing", "regions", "icons"]);
});

test("Include Creep Camp Icons draws one icon per camp in its colour, only when asked", async () => {
  const marks = [{ x: -256, y: 256, rgb: [0, 200, 0] as Rgb, tough: false }, { x: 256, y: 256, rgb: [255, 128, 0] as Rgb, tough: false }, { x: 256, y: -256, rgb: [220, 0, 0] as Rgb, tough: true }];
  // The large picture (type 4, for the tough camp) is grey, so which picture a camp got shows in its colour.
  const darker = { width: 2, height: 2, rgba: Uint8Array.from({ length: 16 }, (_, i) => (i % 4 === 3 ? 255 : 128)) };
  const s = source({ camps: marks });
  const white = s.iconImage;
  s.iconImage = async (type) => (type === 4 ? darker : white(type));
  const without = await exportPicture(s, opts({ size: 64, doodads: false }));
  assert.ok(!s.asked.includes("camps"), "not asked for without the option");
  assert.deepEqual(px(without, 64, 16, 16), [100, 200, 100]);
  const picture = await exportPicture(s, opts({ size: 64, doodads: false, camps: true }));
  // The test icon is white: the tint is the colour.
  assert.deepEqual(px(picture, 64, 16, 16), [0, 200, 0]);
  assert.deepEqual(px(picture, 64, 48, 16), [255, 128, 0]);
  assert.deepEqual(px(picture, 64, 48, 48), [110, 0, 0], "a tough camp takes the large picture");
  assert.deepEqual(px(picture, 64, 16, 48), [100, 200, 100], "no camp there");
  assert.deepEqual(px(picture, 64, 16, 22), [100, 200, 100], "the icon is small");
  // On a whole pixel as war3map.mmp has it, measured against the editor: the point (65.5, 65.5) of 256 is pixel 65 in x (cut), 66 in y
  // (up), the icon 16 across from there (the exact point would have it start one pixel to the right).
  const cut = await exportPicture(source({ camps: [{ x: -250, y: 250, rgb: [220, 0, 0], tough: false }] }), opts({ size: 256, doodads: false, camps: true }));
  assert.deepEqual([px(cut, 256, 57, 70), px(cut, 256, 56, 70), px(cut, 256, 70, 58), px(cut, 256, 70, 57)], [[220, 0, 0], [100, 200, 100], [220, 0, 0], [100, 200, 100]]);
  // A picture larger than the icon is averaged (the editor's large camp picture is 32 pixels, drawn 16 across): columns of black and
  // white texels give grey, where the nearest texel would give black or white.
  const stripes = { width: 8, height: 8, rgba: Uint8Array.from({ length: 8 * 8 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 2 ? 0 : 255)) };
  const averaged = source({ camps: [{ x: -256, y: 256, rgb: [255, 255, 255], tough: true }] });
  averaged.iconImage = async (type) => (type === 4 ? stripes : null);
  const mixed = await exportPicture(averaged, opts({ size: 64, doodads: false, camps: true }));
  assert.deepEqual(px(mixed, 64, 16, 16), [127, 127, 127]);
  // Control: a source with no camps draws none even when asked.
  assert.deepEqual(px(await exportPicture(source(), opts({ size: 64, doodads: false, camps: true })), 64, 16, 16), [100, 200, 100]);
});

test("a partial load: the open part drawn from the editor, the rest from the stored minimap and its icons", async () => {
  // Open: the west half (x < 0). The stored minimap (32 × 32, the playable area) one flat colour.
  const STORED: Rgb = [9, 99, 199];
  const picture = { width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4).map((_, i) => (i % 4 === 3 ? 255 : STORED[i % 4])) };
  const white = [255, 255, 255] as Rgb;
  const s = source({ units: [unit("ngol", -256, 256), unit("ngol", 256, 256), unit("hfoo", 320, -320, 1)] });
  // Stored icons: a gold mine in the east (drawn) and one in the west, which the edit deleted (the open part's are live).
  const stored = [{ type: 0 as const, x: 256, y: -256 }, { type: 0 as const, x: -256, y: -256 }];
  const partial = { open: (x: number) => x < 0, picture, icons: stored };
  const plain = await exportPicture(s, opts({ size: 64, doodads: false, icons: false }));
  assert.deepEqual(px(plain, 64, 48, 40), [100, 200, 100], "the control: without it, everything as loaded");
  s.partial = partial;
  const part = await exportPicture(s, opts({ size: 64, doodads: false, icons: false }));
  assert.deepEqual(px(part, 64, 16, 40), [100, 200, 100], "the open part as the editor has it");
  assert.deepEqual(px(part, 64, 48, 40), STORED, "the rest as stored");
  // Units over the stored picture, as loaded (the halo's).
  const units = await exportPicture(s, opts({ size: 64, doodads: false, icons: false, units: true }));
  assert.deepEqual(px(units, 64, 52, 52), [0, 66, 255]);
  // Icons: the live gold mine in the open part, the stored one in the east; not the loaded east one's (the stored
  // file has none there) nor the stored west one.
  const icons = await exportPicture(s, opts({ size: 64, doodads: false, icons: true }));
  assert.deepEqual(px(icons, 64, 16, 16), white, "live, open");
  assert.deepEqual(px(icons, 64, 48, 48), white, "stored, closed");
  assert.deepEqual(px(icons, 64, 48, 16), STORED, "loaded but not open: as stored (none)");
  assert.deepEqual(px(icons, 64, 16, 48), [100, 200, 100], "stored but open: as the editor has it (deleted)");
  // The whole map: the stored picture covers the playable area only; the border is drawn as loaded.
  const whole = await exportPicture(s, opts({ size: 64, doodads: false, icons: false, playableOnly: false }));
  assert.deepEqual(px(whole, 64, 40, 32), STORED);
  assert.deepEqual(px(whole, 64, 62, 32), [100, 200, 100]);
  // No stored minimap (absent or unreadable): drawn as loaded.
  s.partial = { ...partial, picture: null };
  assert.deepEqual(px(await exportPicture(s, opts({ size: 64, doodads: false, icons: false })), 64, 48, 40), [100, 200, 100]);
});

test("a stored icon's pixel goes back to its world point (iconPixel the other way round)", () => {
  const a = { width: 17, height: 17, offsetX: -1024, offsetY: -1024, margins: [4, 4, 4, 4] };
  for (const [x, y] of [[256, -256], [-500, 300], [0, 0]]) {
    const [px, py] = iconPixel(a, x, y), [wx, wy] = iconWorld(a, px, py);
    assert.ok(Math.abs(wx - x) <= 16 && Math.abs(wy - y) <= 16, `${x},${y} -> ${px},${py} -> ${wx},${wy}`);
  }
});

test("the options start as the World Editor's", () => {
  // World Editor 7003 (2026-11-12): terrain, water, doodads and Playable Area Only on; the rest off.
  const on = Object.entries(DEFAULT_EXPORT).filter(([, v]) => v === true).map(([k]) => k).sort();
  assert.deepEqual(on, ["doodads", "playableOnly", "smooth", "terrain", "water"]);
  assert.equal(DEFAULT_EXPORT.size, 256);
});

test("Playable Area Only cuts doodads past the playable area, as the editor's export", async () => {
  // A square map (8 × 8 playable tiles) made wide: margins 4 left and right, 6 at the bottom and top, so the picture
  // has black bands above and below. A tree just past the top edge and one just past the bottom.
  const s = source();
  // Dots are tiles: 10 units past the edge a one tile texture still reaches the tile inside (a quarter tile either way).
  s.base = { ...s.base, margins: [4, 4, 6, 6], objects: [{ x: 0, y: 2 * 128 + 10, rgb: [250, 0, 250] }, { x: 0, y: -2 * 128 - 10, rgb: [250, 0, 250] }] };
  const rgba = await exportPicture(s, opts({ size: 64 }));
  let past = 0, inside = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (px(rgba, 64, x, y)[0] === 250) (y < 16 || y >= 48 ? past++ : inside++);
  assert.equal(past, 0, "nothing in the black bands");
  assert.ok(inside > 0, "control: the trees' dots reach into the playable area");
});

test("Include Blight colours blighted ground in the tileset's blight colour", async () => {
  const s = source();
  s.terrain.corners.forEach((c, i) => { (c as { blight?: boolean }).blight = i % 17 < 8; });
  s.base = { ...s.base, blightColor: [60, 50, 40] };
  const west = (o: Partial<ExportOptions>) => exportPicture(s, opts({ size: 64, doodads: false, ...o })).then((p) => px(p, 64, 4, 32));
  assert.deepEqual(await west({ blight: true }), [60, 50, 40]);
  assert.deepEqual(await west({}), [100, 200, 100], "off by default");
  const east = px(await exportPicture(s, opts({ size: 64, doodads: false, blight: true })), 64, 60, 32);
  assert.deepEqual(east, [100, 200, 100], "unblighted ground keeps its colour");
});

test("the minimap panel's options draw blight; Export Minimap's defaults don't", async () => {
  const s = source();
  s.terrain.corners.forEach((c, i) => { (c as { blight?: boolean }).blight = i % 17 < 8; });
  s.base = { ...s.base, blightColor: [60, 50, 40] };
  const west = (o: ExportOptions) => exportPicture(s, { ...o, size: 64, doodads: false }).then((p) => px(p, 64, 4, 32));
  assert.deepEqual(await west(PANEL_EXPORT), [60, 50, 40], "the panel shows the blight");
  assert.deepEqual(await west(DEFAULT_EXPORT), [100, 200, 100], "control: the export's default doesn't");
  assert.ok(PANEL_EXPORT.units && PANEL_EXPORT.icons && PANEL_EXPORT.playableOnly, "units and icons stay on");
});

test("smoothing softens the edges", async () => {
  const s = source();
  const sharp = await exportPicture(s, opts({ size: 64 })), soft = await exportPicture(s, opts({ size: 64, smooth: true }));
  // The doodad's dot (radius 4.8 pixels here) at its edge: sharp, its colour or the ground's; smoothed, a mix.
  const edge = [...Array(10).keys()].map((d) => px(sharp, 64, 32 + d, 32));
  const last = edge.map((c) => c[0] === 250).lastIndexOf(true);
  assert.ok(last > 0 && last < 9, String(last));
  assert.deepEqual(px(sharp, 64, 33 + last, 32), [100, 200, 100]);
  const mixed = px(soft, 64, 32 + last, 32);
  assert.ok(mixed[0] > 100 && mixed[0] < 250 && mixed[1] > 0 && mixed[1] < 200, String(mixed));
});

test("the pathing map's colours", () => {
  const cells = [NO_WATER, NO_WATER | NO_WALK, NO_WALK, 0, NO_WATER | NO_BUILD, NO_WATER | NO_WALK | NO_BUILD, NO_BUILD, NO_WALK | NO_BUILD];
  const rgba = pathingOverlay(Uint8Array.from(cells));
  const at = (i: number) => [...rgba.subarray(i * 4, i * 4 + 4)];
  assert.deepEqual(at(0), [0, 0, 0, 0], "free land");
  assert.deepEqual(at(1), [230, 30, 30, 170], "unwalkable land");
  assert.deepEqual(at(2), [30, 90, 240, 170], "unwalkable water");
  assert.deepEqual(at(3), [60, 150, 255, 110], "water");
  assert.deepEqual(at(4), [230, 200, 40, 110], "unbuildable land");
  assert.deepEqual(at(5), [230, 30, 30, 170], "unwalkable beats unbuildable on land");
  assert.deepEqual(at(6), [60, 150, 255, 110], "no-build on water is water");
  assert.deepEqual(at(7), [30, 90, 240, 170], "unwalkable beats unbuildable on water");
});

function pixels(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  // The layout this reads: signature, IHDR (8-bit RGBA, no interlace), one IDAT up to the 12 bytes of IEND.
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(String.fromCharCode(...png.subarray(12, 16)), "IHDR");
  assert.deepEqual([png[24], png[25], png[28]], [8, 6, 0], "8 bit RGBA, not interlaced");
  assert.equal(String.fromCharCode(...png.subarray(37, 41)), "IDAT");
  assert.equal(String.fromCharCode(...png.subarray(png.length - 8, png.length - 4)), "IEND");
  const width = view.getUint32(16), height = view.getUint32(20);
  const raw = inflateSync(Buffer.from(png.subarray(41, png.length - 12)));
  for (let y = 0; y < height; y++) assert.equal(raw[y * (1 + width * 4)], 0, `row ${y} unfiltered`);
  return { width, height, at: (x: number, y: number) => [...raw.subarray(y * (1 + width * 4) + 1 + x * 4, y * (1 + width * 4) + 1 + x * 4 + 3)] };
}

// The paths are opaque to the export (it only adds .png): neutral names, no platform's separator.
function fake(pick: string | null = "out-mini") {
  const written: { path: string; bytes: Uint8Array }[] = [];
  const picked: unknown[] = [];
  const w3 = {
    workspace: { project: () => ({ name: "My Map", root: "proj" }) },
    window: { pickSaveFile: async (o: unknown) => { picked.push(o); return pick; }, showInfo: async () => undefined },
    backend: { writeBytes: async (path: string, bytes: Uint8Array) => { written.push({ path, bytes }); } },
  } as unknown as W3Api;
  return { w3, written, picked };
}

test("Export Minimap writes the picture as a PNG to the chosen file, adding .png", async () => {
  const { w3, written, picked } = fake();
  let sourced = 0;
  assert.equal(await exportMinimap(w3, async () => { sourced++; return source(); }, { size: 128, smooth: false }), "out-mini.png");
  assert.equal(sourced, 1);
  assert.equal(written.length, 1);
  assert.equal(written[0].path, "out-mini.png");
  const png = pixels(written[0].bytes);
  assert.deepEqual([png.width, png.height], [128, 128]);
  assert.deepEqual(png.at(0, 0), [100, 200, 100]);
  assert.deepEqual(png.at(64, 64), [250, 0, 250]);
  assert.equal((picked[0] as { defaultPath: string }).defaultPath, "My Map minimap.png");
});

test("another project opened while the file was chosen: nothing is written", async () => {
  const { w3, written } = fake();
  let root = "proj";
  (w3.workspace as { project: () => unknown }).project = () => ({ name: "My Map", root });
  await assert.rejects(exportMinimap(w3, async () => { root = "other-proj"; return source(); }, {}), /Another project/);
  assert.equal(written.length, 0);
});

test("a chosen .PNG name stays; cancelling writes nothing and draws nothing; a bad size is refused", async () => {
  const a = fake("Mini.PNG");
  assert.equal(await exportMinimap(a.w3, async () => source(), {}), "Mini.PNG");
  assert.deepEqual(a.written.map((w) => w.path), ["Mini.PNG"]);
  const b = fake(null);
  assert.equal(await exportMinimap(b.w3, async () => { throw new Error("not drawn"); }, {}), null);
  assert.equal(b.written.length, 0);
  const c = fake();
  for (const size of [0, 15.4, 4096.6, NaN, Infinity, -Infinity]) {
    await assert.rejects(exportMinimap(c.w3, async () => source(), { size }), /image size/, `size ${size}`);
  }
  assert.equal(c.picked.length, 0);
  assert.equal(c.written.length, 0);
  // The edges: 15.6 rounds to 16, 4096.4 to 4096 (both accepted; the biggest is only checked as far as its size).
  assert.equal(await exportMinimap(c.w3, async () => source(), { size: 15.6 }), "out-mini.png");
  assert.equal(c.written.length, 1);
  assert.deepEqual([pixels(c.written[0].bytes).width], [16]);
  // No project open.
  const d = fake();
  (d.w3.workspace as { project: () => unknown }).project = () => null;
  await assert.rejects(exportMinimap(d.w3, async () => source(), {}), /Open or import a project/);
  assert.equal(d.picked.length, 0);
});

/** A file of tests/fixtures/minimap-we. */
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(fixturePath("minimap-we", name)));

// cliff.w3m (smoketest_maps): Lordaeron dirt with a grass patch and a raised plateau of grass cliffs. The colours are
// the smallest mip levels of Lords_Dirt, Lords_Grass and Lords_Cliff1 (Classic, the game's 2.0 files), which is what
// minimapBase reads (smallestMipColor). The editor's picture: its Export Minimap (256 px TGA, playable area, terrain,
// water and doodads on; 2026-11-11), the part at 80, 40 of 128 × 96 pixels with the plateau and an edge of the grass.
const CLIFF_TILES: Record<string, Rgb> = { Ldrt: [145, 104, 60], Lgrs: [44, 108, 27] };
const CLIFF_CLIFFS: Record<string, Rgb> = { CLgr: [96, 124, 66] };
const CROP = { x: 80, y: 40, width: 128, height: 96 };
// [Refactored] Parse cliff.w3e.txt once instead of on every cliffExport() call.
const CLIFF_TERRAIN = parseW3e(w3eFromText(new TextDecoder().decode(fixture("cliff.w3e.txt"))));

/** cliff.w3m exported with Export Minimap's defaults (as the editor's picture was). */
function cliffExport(params: MinimapInput["params"] = {}) {
  const terrain = CLIFF_TERRAIN;
  const src: ExportSource = {
    base: {
      terrain, margins: [6, 6, 4, 8], waterColor: [0, 0, 192], objects: [],
      tileColor: (id) => CLIFF_TILES[id] ?? [255, 0, 255],
      cliffColor: (id) => CLIFF_CLIFFS[id] ?? [255, 0, 255],
    },
    terrain, units: [], params,
    pathing: async () => { throw new Error("not asked"); },
    regions: async () => [],
    iconKind: async () => () => null,
    iconImage: async () => null,
    camps: async () => [],
  };
  return exportPicture(src, DEFAULT_EXPORT);
}

/** Per channel over the crop: the mean of both pictures; the mean absolute difference of their pixels, and of the
 *  means of `block` × `block` squares (the grain is random in both, so pixels can't agree closer than it). */
function compare(ours: Uint8ClampedArray, editor: { width: number; rgba: ArrayLike<number> }, block: number) {
  const mine = (x: number, y: number, k: number) => ours[((CROP.y + y) * 256 + CROP.x + x) * 4 + k];
  const theirs = (x: number, y: number, k: number) => editor.rgba[(y * editor.width + x) * 4 + k];
  const mean = [[0, 0, 0], [0, 0, 0]];
  let mad = 0, blockMad = 0, blocks = 0;
  for (let y = 0; y < CROP.height; y++) for (let x = 0; x < CROP.width; x++) for (let k = 0; k < 3; k++) {
    mean[0][k] += mine(x, y, k); mean[1][k] += theirs(x, y, k);
    mad += Math.abs(mine(x, y, k) - theirs(x, y, k));
  }
  for (let by = 0; by + block <= CROP.height; by += block) for (let bx = 0; bx + block <= CROP.width; bx += block) for (let k = 0; k < 3; k++) {
    let d = 0;
    for (let y = by; y < by + block; y++) for (let x = bx; x < bx + block; x++) d += mine(x, y, k) - theirs(x, y, k);
    blockMad += Math.abs(d) / (block * block);
    blocks++;
  }
  const n = CROP.width * CROP.height;
  return { ours: mean[0].map((s) => s / n), editor: mean[1].map((s) => s / n), mad: mad / (n * 3), blockMad: blockMad / blocks };
}

/** Mean colour of an area (x, y, w, h) of a picture `width` pixels wide. */
function meanOf(rgba: ArrayLike<number>, width: number, [x0, y0, w, h]: number[]): number[] {
  const s = [0, 0, 0];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) for (let k = 0; k < 3; k++) s[k] += rgba[(y * width + x) * 4 + k];
  return s.map((v) => v / (w * h));
}

/** How far the green channel scatters around its mean in a flat area (x, y, w, h), relative to it. */
function grainOf(rgba: ArrayLike<number>, width: number, [x0, y0, w, h]: number[]): number {
  const g: number[] = [];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) g.push(rgba[(y * width + x) * 4 + 1]);
  const m = g.reduce((s, v) => s + v, 0) / g.length;
  return Math.sqrt(g.reduce((s, v) => s + (v - m) ** 2, 0) / g.length) / m;
}

test("cliff.w3m against the World Editor's Export Minimap: colours, the lighter cliffs, the grain", async (t) => {
  const editor = decodeImage(fixture("export-crop.tga"), "export-crop.tga").mip(0);
  assert.deepEqual([editor.width, editor.height], [CROP.width, CROP.height]);
  const ours = await cliffExport();
  const c = compare(ours, editor, 4);
  const report = `ours ${c.ours.map((v) => v.toFixed(1))}, the editor's ${c.editor.map((v) => v.toFixed(1))}, pixels ${c.mad.toFixed(2)} apart, 4 × 4 squares ${c.blockMad.toFixed(2)}`;
  t.diagnostic(report);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(c.ours[k] - c.editor[k]) < 2, `channel ${k}: ${report}`);
  // 1.35 with the editor's sampling and one softening pass (2026-11-13); 2.01 with centre sampling and two.
  assert.ok(c.blockMad < 1.7, report);
  // The plateau (grass cliffs and the ground around them) is lighter than the grass, in both.
  const plateau = [40, 36, 20, 8], grass = [5, 60, 20, 30];
  const inOurs = (r: number[]) => [r[0] + CROP.x, r[1] + CROP.y, r[2], r[3]];
  for (const [name, p, g] of [
    ["the editor's", meanOf(editor.rgba, CROP.width, plateau), meanOf(editor.rgba, CROP.width, grass)],
    ["ours", meanOf(ours, 256, inOurs(plateau)), meanOf(ours, 256, inOurs(grass))],
  ] as const) {
    assert.ok(p[0] > g[0] + 30 && p[2] > g[2] + 20, `${name}: plateau ${p.map(Math.round)}, grass ${g.map(Math.round)}`);
  }
  // The grain: about ±10 % on the editor's grass (control) and on ours; none when it is turned off.
  const editorGrain = grainOf(editor.rgba, CROP.width, grass);
  assert.ok(editorGrain > 0.045 && editorGrain < 0.07, `the editor's grain ${editorGrain}`);
  const ourGrain = grainOf(ours, 256, inOurs(grass));
  assert.ok(ourGrain > 0.045 && ourGrain < 0.07, `our grain ${ourGrain}`);
  assert.ok(grainOf(await cliffExport({ groundNoise: 0 }), 256, inOurs(grass)) < 0.01);
});

// HillsbradCreek (smoketest_maps): water, cliffs, and the Lordaeron and Ruins rocks, which have no minimap colour of
// their own. The World Editor's SD save writes the map's own war3mapMap.blp again (we-drive 2026-11-11, mean
// difference 0.08), so that picture is the editor's. hillsbrad-crop.tga: its part at 0, 192 of 64 × 64 pixels (the
// south-west corner: sea, shore, rocky cliffs); hillsbrad.w3e.txt: the terrain there, corners 13–51 × 13–51 of the
// map (its tiles and 3 more around); hillsbrad-doodads.json: the doodads placed on it (id, x, y). The colours are
// the game's (2.0, SD files) as minimapBase reads them: ground and cliff textures' smallest mips, the models'
// textures' (LordsRockwall, Ruins_Rock) for the types without a minimap colour; the rows are Doodads.slk's and
// DestructableData.slk's showInMM, useMMColor, MMRed, MMGreen, MMBlue, pathTex (LPrs, the most placed, isn't shown);
// Water.slk's Lordaeron water is 0, 0, 192 at mmAlpha 64.
const HB_TILES: Record<string, Rgb> = {
  Bdrt: [85, 55, 36], Ldrt: [145, 104, 60], Ldro: [140, 100, 57], Ldrg: [120, 106, 44], Vgrs: [69, 81, 30], Fdrg: [110, 85, 36],
  Bdrg: [77, 47, 19], Vcbp: [74, 68, 41], Lrok: [135, 114, 90], Lgrs: [44, 108, 27], Lgrd: [27, 89, 19], cFc1: [107, 74, 24],
  Vrck: [99, 104, 71], Qrck: [104, 89, 69], Fgrd: [93, 65, 24],
};
const HB_CLIFFS: Record<string, Rgb> = { CLdi: [140, 104, 71], CLgr: [96, 124, 66] };
const HB_ROWS: Record<string, string> = {
  LPrs: "0,0,0,0,0,none", LTlt: "1,1,32,90,32,PathTextures\\4x4Default.tga", LRrk: "1,0,0,0,0,PathTextures\\4x4Default.tga",
  ZRrk: "1,0,0,0,0,PathTextures\\4x4Default.tga", ZRrs: "1,0,0,0,0,PathTextures\\LargeRockSpire.tga", ZRsp: "1,0,0,0,0,PathTextures\\4x4Default.tga",
};
const HB_MODELS: Record<string, Rgb> = { LRrk: [87, 88, 82], ZRrk: [71, 96, 54], ZRrs: [71, 96, 54], ZRsp: [71, 96, 54] };
/** The pathing textures' sides in tiles (4 cells each; LargeRockSpire is 12 × 12). */
const HB_PATHS: Record<string, number> = { "PathTextures\\4x4Default.tga": 1, "PathTextures\\LargeRockSpire.tga": 3 };
/** The window's picture: 2 pixels per tile as on the map's 256 pixel minimap (128 playable tiles); the crop starts 3
 *  tiles in. */
const HB = { size: 76, at: 6, crop: 64 };
// [Refactored] Parse hillsbrad.w3e.txt and hillsbrad-doodads.json once instead of re-reading and re-parsing on every hillsbrad() call.
const HB_TERRAIN = parseW3e(w3eFromText(new TextDecoder().decode(fixture("hillsbrad.w3e.txt"))));
const HB_PLACED = (JSON.parse(new TextDecoder().decode(fixture("hillsbrad-doodads.json"))) as [string, number, number][])
  .map(([id, x, y]) => ({ id, position: [x, y, 0] as [number, number, number] }));
const HB_ROW_MAP = new Map(Object.entries(HB_ROWS).map(([id, v]) => {
  const [showInMM, useMMColor, MMRed, MMGreen, MMBlue, pathTex] = v.split(",");
  return [id, { showInMM, useMMColor, MMRed, MMGreen, MMBlue, pathTex }];
}));

/** The window drawn as a save draws war3mapMap.blp (minimapBase's objects, renderMinimap); `models`: the colours of
 *  the types without a minimap colour of their own. */
async function hillsbrad(models: Record<string, Rgb> = HB_MODELS) {
  const terrain = HB_TERRAIN;
  const objects = await minimapObjects(HB_PLACED, {
    rows: HB_ROW_MAP, bases: new Map(),
    modelColor: async (id) => models[id] ?? null,
    footprint: async (p) => HB_PATHS[p] ?? assert.fail(`pathing texture ${p}`),
  });
  const rgba = renderMinimap({
    terrain, margins: [0, 0, 0, 0], wholeMap: true, size: HB.size, objects,
    tileColor: (id) => HB_TILES[id] ?? [255, 0, 255], cliffColor: (id) => HB_CLIFFS[id] ?? [255, 0, 255],
    waterColor: [0, 0, 192], waterAlpha: 64 / 255,
  });
  return { terrain, rgba };
}

test("HillsbradCreek against its own war3mapMap.blp: water, the rocks without a minimap colour, cliffs", async (t) => {
  const editor = decodeImage(fixture("hillsbrad-crop.tga"), "hillsbrad-crop.tga").mip(0);
  assert.deepEqual([editor.width, editor.height], [HB.crop, HB.crop]);
  const { terrain, rgba } = await hillsbrad();
  const theirs = (x: number, y: number, k: number) => editor.rgba[(y * HB.crop + x) * 4 + k];
  /** Per channel, the mean of our picture and the editor's over the pixels `pick` takes; the mean absolute difference
   *  of the pixels and of 4 × 4 squares' means (the grain is random in both: the pixels can't agree closer than it). */
  const compareWhere = (pick: (x: number, y: number) => boolean, picture = rgba) => {
    const ours = (x: number, y: number, k: number) => picture[((HB.at + y) * HB.size + HB.at + x) * 4 + k];
    const mean = [[0, 0, 0], [0, 0, 0]];
    let n = 0, mad = 0, blockMad = 0, blocks = 0;
    for (let y = 0; y < HB.crop; y++) for (let x = 0; x < HB.crop; x++) {
      if (!pick(x, y)) continue;
      n++;
      for (let k = 0; k < 3; k++) { mean[0][k] += ours(x, y, k); mean[1][k] += theirs(x, y, k); mad += Math.abs(ours(x, y, k) - theirs(x, y, k)); }
    }
    for (let by = 0; by < HB.crop; by += 4) for (let bx = 0; bx < HB.crop; bx += 4) {
      if (!pick(bx, by)) continue;
      for (let k = 0; k < 3; k++) {
        let d = 0;
        for (let y = by; y < by + 4; y++) for (let x = bx; x < bx + 4; x++) d += ours(x, y, k) - theirs(x, y, k);
        blockMad += Math.abs(d) / 16;
      }
      blocks++;
    }
    const f = (v: number) => v.toFixed(1);
    return { ours: mean[0].map((s) => s / n), editor: mean[1].map((s) => s / n), mad: mad / (n * 3), blockMad: blockMad / (blocks * 3),
      text: `ours ${mean[0].map((s) => f(s / n))}, the editor's ${mean[1].map((s) => f(s / n))}, pixels ${(mad / (n * 3)).toFixed(2)} apart, 4 × 4 squares ${(blockMad / (blocks * 3)).toFixed(2)} (${n} px)` };
  };
  // The tile point that colours a pixel of the crop (its tile's south-west corner).
  const point = (x: number, y: number) => {
    const tx = Math.floor((HB.at + x + 0.5) / 2), ty = Math.floor((HB.size - (HB.at + y + 0.5)) / 2);
    return terrain.corners[ty * terrain.width + tx];
  };
  const wet = (x: number, y: number) => { const c = point(x, y); return c.hasWater && c.water - c.height > 0; };
  /** Whether a pixel's tile point is next to a cliff (the layers around it differ), on land. */
  const cliff = (x: number, y: number) => {
    const tx = Math.floor((HB.at + x + 0.5) / 2), ty = Math.floor((HB.size - (HB.at + y + 0.5)) / 2), c = point(x, y);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (terrain.corners[(ty + j) * terrain.width + tx + i].layer !== c.layer) return !wet(x, y);
    return false;
  };
  const whole = compareWhere(() => true), water = compareWhere(wet), cliffs = compareWhere(cliff);
  t.diagnostic(`whole: ${whole.text}`);
  t.diagnostic(`water: ${water.text}`);
  t.diagnostic(`cliffs: ${cliffs.text}`);
  // Water: the water colour a quarter over the ground, twice where deep (Studio's older fit was bluer: B +6).
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(water.ours[k] - water.editor[k]) < 3, `water, channel ${k}: ${water.text}`);
  // Cliffs covered with rocks, in their models' grey and green.
  // (3.2 in channel 1 since the dots became tiles, 2026-11-17: this fixture draws the rock spires as 3 x 3 tile dots, the
  // map's own picture as their cells, and the whole crop is nearer the editor's than before: 3.6, see below.)
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(cliffs.ours[k] - cliffs.editor[k]) < 3.5, `cliffs, channel ${k}: ${cliffs.text}`);
  // 3.62 since the dots became tiles and the edges the editor's smoothing (2026-11-17); 4.15 since 2026-11-13 (the
  // editor's sampling, one softening pass, bigger dots, cut values); 4.84 before.
  assert.ok(whole.blockMad < 4, whole.text);
  // Control: the rocks left out (as before), the cliffs show their own colour, far lighter than the editor's.
  const bare = compareWhere(cliff, (await hillsbrad({})).rgba);
  t.diagnostic(`cliffs without the rocks: ${bare.text}`);
  assert.ok(bare.ours[0] - bare.editor[0] > 6 && bare.ours[1] - bare.editor[1] > 6, `cliffs without the rocks: ${bare.text}`);
});

import { inDeLayer } from "./minimapgen";

// Export Minimap in HD (we-compare 2026-11-17): the editor draws a grey dot for a doodad whose model only the 3.0 art layer has.
test("a game path resolved into the _DE layer is told from the base game's and HD's", () => {
  assert.equal(inDeLayer("War3.w3mod:_de.w3mod:Doodads/Terrain/EOcr/EOcr.mdx"), true);
  assert.equal(inDeLayer("war3.w3mod:_DE.w3mod:_tilesets/l.w3mod:Doodads/x.mdx"), true);
  assert.equal(inDeLayer("War3.w3mod:_hd.w3mod:Doodads/x.mdx"), false);
  assert.equal(inDeLayer("War3.w3mod:Doodads/x.mdx"), false);
  assert.equal(inDeLayer(null), false);
});

test("the panel's Show Neutral Buildings leaves out gold mines and neutral buildings, not the start locations", async () => {
  const s = source({ units: [unit("ngol", 256, 256), unit("sloc", 256, -256, 0)] });
  const on = await exportPicture(s, opts({ size: 64, doodads: false, icons: true }));
  assert.deepEqual(px(on, 64, 48, 16), [255, 255, 255], "control: the gold mine's icon is there");
  const off = await exportPicture(s, opts({ size: 64, doodads: false, icons: true, neutralBuildings: false }));
  assert.deepEqual(px(off, 64, 48, 16), [100, 200, 100], "no gold mine icon");
  assert.deepEqual(px(off, 64, 48, 48), [255, 3, 3], "the start location stays");
  // Stored icons of a partial load too.
  s.partial = { open: () => false, picture: null, icons: [{ type: 1, x: -256, y: 256 }] };
  assert.deepEqual(px(await exportPicture(s, opts({ size: 64, doodads: false, icons: true, neutralBuildings: false })), 64, 16, 16), [100, 200, 100]);
});

test("panelExport: the toggles set the neutral buildings and the camps; the game's minimap has no units", () => {
  assert.deepEqual(panelExport({ neutralBuildings: true, creepCamps: true, game: false }), { ...PANEL_EXPORT, neutralBuildings: true, camps: true, units: true });
  const off = panelExport({ neutralBuildings: false, creepCamps: false, game: true });
  assert.deepEqual([off.neutralBuildings, off.camps, off.units], [false, false, false]);
});

test("View Game Minimap draws the stored picture and icons everywhere; with none it is the editor's picture", async () => {
  const STORED: Rgb = [9, 99, 199];
  const picture = { width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4).map((_, i) => (i % 4 === 3 ? 255 : STORED[i % 4])) };
  const s = source({ units: [unit("hfoo", -256, 256, 1)] });
  const stored = { open: (x: number) => x < 0, picture, icons: [{ type: 0 as const, x: -256, y: -256 }] };
  const live = await exportPicture(s, opts({ size: 64, doodads: false }));
  assert.deepEqual(px(live, 64, 16, 16), [100, 200, 100], "control: the editor's picture");
  const game = await exportPicture(gameMinimapSource(s, stored), opts({ size: 64, doodads: false, icons: true }));
  assert.deepEqual(px(game, 64, 16, 40), STORED, "even where the editor's part was open");
  assert.deepEqual(px(game, 64, 16, 48), [255, 255, 255], "the stored icon");
  assert.equal(gameMinimapSource(s, { ...stored, picture: null }), s, "no stored picture: unchanged");
});
