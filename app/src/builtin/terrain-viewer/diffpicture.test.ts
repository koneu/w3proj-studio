import assert from "node:assert/strict";
import { test } from "node:test";
import type { Corner, Terrain } from "../../lib/terrain/w3e";
import { inflateSync } from "node:zlib";
import { encodePng } from "../../lib/image/png";
import { CHANGE_RGB, MARK_RGB, diffPlaced, diffTerrain, type PlacedFacts } from "./mapdiff";
import { DOODAD_DOT, TINT_ALPHA, UNIT_DOT, drawPicture, marksOf, placeholderLook, summarize, type GroundLook, type PictureMap } from "./diffpicture";

const corner = (over: Partial<Corner> = {}): Corner => ({
  height: 0, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 15, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false,
  rawHeight: 8192, rawWater: 0x4000, texExtra: 0, ...over,
});
/** A made-up map of `tiles` x `tiles` flat tiles, its south-west corner at (-tiles * 64, -tiles * 64). */
function terrain(tiles: number, over: (x: number, y: number) => Partial<Corner> = () => ({})): Terrain {
  const w = tiles + 1;
  const corners = Array.from({ length: w * w }, (_, i) => corner(over(i % w, Math.floor(i / w))));
  return { width: w, height: w, offsetX: -tiles * 64, offsetY: -tiles * 64, groundTiles: ["Ldrt", "Lgrs"], cliffTiles: ["CLdi"], tileset: "L", corners } as unknown as Terrain;
}
const look: GroundLook = { tileColor: (id) => (id === "Ldrt" ? [120, 90, 60] : [40, 140, 50]), waterColor: [0, 0, 192] };
const empty = (t: Terrain): PictureMap => ({ terrain: t, units: [], doodads: [] });
const at = (p: { width: number; rgba: Uint8ClampedArray }, x: number, y: number) => Array.from(p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4));
const thing = (id: string, x: number, y: number, editorId: number): PlacedFacts & { editorId: number } => ({ id, position: [x, y, 0], editorId });

test("a map is drawn square at the size asked, the longest side of a wider one is that size", () => {
  const p = drawPicture(empty(terrain(8)), look, 64);
  assert.deepEqual([p.width, p.height], [64, 64]);
  assert.equal(p.rgba.length, 64 * 64 * 4);
  assert.ok(p.rgba.every((v, i) => i % 4 !== 3 || v === 255), "opaque");
  const wide = terrain(8);
  const w = { ...wide, width: 17, corners: Array.from({ length: 17 * 9 }, () => corner()), height: 9 } as unknown as Terrain;
  const q = drawPicture(empty(w), look, 100);
  assert.deepEqual([q.width, q.height], [100, 50], "16 x 8 tiles");
  assert.equal(drawPicture(empty(terrain(8)), look, 5).width, 8, "a tiny size is the least there is");
});

test("the ground takes its tile's colour and the height shades it: higher is lighter", () => {
  const t = terrain(8, (x) => ({ texture: x < 4 ? 0 : 1, height: x === 6 ? 200 : 0 }));
  const p = drawPicture(empty(t), look, 64);
  const [dirt, grass, hill] = [at(p, 4, 32), at(p, 36, 32), at(p, 52, 32)];
  assert.ok(dirt[0] > dirt[1] && dirt[1] > dirt[2], `brown ${dirt}`);
  assert.ok(grass[1] > grass[0] && grass[1] > grass[2], `green ${grass}`);
  assert.ok(hill[1] > grass[1], `a hill is lighter than the flat ground beside it: ${hill} / ${grass}`);
  assert.deepEqual(at(drawPicture(empty(terrain(8)), placeholderLook(), 64), 0, 0), at(drawPicture(empty(terrain(8)), placeholderLook(), 64), 0, 0), "the palette is stable");
});

test("a changed tile is tinted at its pixel and no other is", () => {
  const was = terrain(8), now = terrain(8, (x, y) => (x === 2 && y === 5 ? { rawHeight: 9000 } : {}));
  const d = diffTerrain(was, now);
  assert.ok(!("error" in d));
  if ("error" in d) return;
  const plain = drawPicture(empty(now), look, 64), marked = drawPicture(empty(now), look, 64, { tiles: d });
  // The raised corner (2, 5) touches the tiles 1..2 across and 4..5 up; 8 pixels a tile, row 0 is the north.
  const inside = (px: number, py: number) => px >= 8 && px < 24 && py >= (8 - 6) * 8 && py < (8 - 4) * 8;
  let tinted = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const same = at(plain, x, y).every((v, k) => v === at(marked, x, y)[k]);
      assert.equal(!same, inside(x, y), `pixel ${x},${y}`);
      tinted += same ? 0 : 1;
    }
  }
  assert.equal(tinted, 16 * 16);
  const c = CHANGE_RGB.height, base = at(plain, 10, 20), got = at(marked, 10, 20);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(got[k] - (base[k] * (1 - TINT_ALPHA) + c[k] * TINT_ALPHA)) <= 1, `channel ${k}: ${got} from ${base}`);
});

test("objects are dots, and added, removed and moved ones get their marks in three colours", () => {
  const t = terrain(8);
  const was = { terrain: t, units: [thing("hfoo", -200, -200, 1), thing("hfoo", 200, 200, 2), thing("hfoo", 0, 0, 3)], doodads: [thing("LTlt", 100, -100, 4)] };
  const now = { terrain: t, units: [thing("hfoo", -200, -200, 1), thing("hfoo", 200, 250, 2), thing("hfoo", -100, 150, 5)], doodads: [] as PlacedFacts[] };
  const d = diffPlaced(was, now);
  assert.deepEqual([d.units.added.length, d.units.removed.length, d.units.changed.length, d.doodads.removed.length], [1, 1, 1, 1]);
  const marks = marksOf(d.units, d.doodads);
  assert.deepEqual(marks.map((m) => m.kind).sort(), ["added", "moved", "removed", "removed"]);
  const p = drawPicture(now, look, 128, { marks });
  const pixel = (x: number, y: number) => at(p, ...(p.toPixel(x, y).map(Math.round) as [number, number])).slice(0, 3);
  assert.deepEqual(pixel(-100, 150), [...MARK_RGB.added], "added, where it is now");
  assert.deepEqual(pixel(200, 250), [...MARK_RGB.moved], "moved, where it is now");
  assert.deepEqual(pixel(0, 0), [...MARK_RGB.removed], "a removed unit, where it was");
  assert.deepEqual(pixel(100, -100), [...MARK_RGB.removed], "a removed doodad, where it was");
  // Without marks the unchanged unit is a plain dot, and where nothing stands there is only ground.
  const plain = drawPicture(now, look, 128);
  assert.deepEqual(at(plain, ...(plain.toPixel(-200, -200).map(Math.round) as [number, number])).slice(0, 3), [...UNIT_DOT]);
  assert.notDeepEqual(at(plain, ...(plain.toPixel(0, 0).map(Math.round) as [number, number])).slice(0, 3), [...MARK_RGB.removed], "control: no mark without marks");
  assert.notEqual(DOODAD_DOT[0], UNIT_DOT[0]);
});

test("a picture of equal maps with no marks is the picture of either", () => {
  const t = terrain(8);
  const d = diffTerrain(t, t);
  assert.ok(!("error" in d));
  if ("error" in d) return;
  assert.equal(d.counts.total, 0);
  const a = drawPicture(empty(t), look, 64), b = drawPicture(empty(t), look, 64, { tiles: d, marks: [] });
  assert.deepEqual(a.rgba, b.rgba);
});

test("the summary counts per kind, says when nothing differs and carries the legend colours", () => {
  const was = terrain(8), now = terrain(8, (x, y) => (x === 1 && y === 1 ? { texture: 1 } : {}));
  const d = diffTerrain(was, now);
  const units = diffPlaced({ units: [thing("a", 0, 0, 1)], doodads: [] }, { units: [], doodads: [] }).units;
  const none = diffPlaced({ units: [], doodads: [] }, { units: [], doodads: [] });
  const s = summarize(d, units, none.doodads);
  assert.equal(s.same, false);
  assert.deepEqual([s.tiles.total, s.tiles.tile, s.objects.removed, s.objects.total, s.units.removed, s.doodads.removed], [4, 4, 1, 1, 1, 0]);
  assert.equal(s.legend.objects.added, "#3ddc4a");
  assert.equal(s.legend.tiles.height, "#ffa000");
  const same = summarize(diffTerrain(was, was), none.units, none.doodads);
  assert.equal(same.same, true);
  const bad = summarize({ error: "far apart" }, none.units, none.doodads);
  assert.equal(bad.same, false);
  assert.match(bad.note ?? "", /far apart/);
});

test("a picture is a valid PNG of its size", async () => {
  const p = drawPicture(empty(terrain(8)), look, 64);
  const png = await encodePng(p.width, p.height, p.rgba);
  // Read back with Node's own zlib: the oracle isn't the writer's.
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([view.getUint32(16), view.getUint32(20)], [64, 64]);
  const raw = inflateSync(Buffer.from(png.subarray(41, png.length - 12)));
  assert.equal(raw.length, 64 * (1 + 64 * 4));
  assert.deepEqual(Array.from(raw.subarray(1, 5)), at(p, 0, 0));
});
