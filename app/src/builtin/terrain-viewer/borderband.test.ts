import assert from "node:assert/strict";
import { test } from "node:test";
import { BORDER_SPREAD, borderShade } from "../../lib/terrain/area";
import { BORDER_BAND_MARGIN, borderBandOf, screenBox } from "./borderband";

const terrain = (w: number, h: number) => ({ width: w, height: h, offsetX: -(w - 1) * 64, offsetY: -(h - 1) * 64 });

/** A playable map with a ragged border: 6 tiles on the west, 3 on the east, 2 south, 5 north, and a notch. */
function marks(w: number, h: number): Uint8Array {
  const tw = w - 1, th = h - 1, out = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    if (x < 6 || x >= tw - 3 || y < 2 || y >= th - 5 || (x > 20 && x < 24 && y > 30 && y < 33)) out[y * tw + x] = 1;
  }
  return out;
}

test("the band holds every tile the HD border's shade reaches, and a good deal fewer than the map's", () => {
  const t = terrain(61, 53), m = marks(61, 53), tw = t.width - 1, th = t.height - 1;
  const { indices, chunks } = borderBandOf(t, m, BORDER_BAND_MARGIN);
  const inBand = new Uint8Array(tw * th);
  for (let i = 0; i < indices.length; i += 6) {
    const a = indices[i], x = a % t.width, y = (a - x) / t.width;
    inBand[y * tw + x] = 1;
  }
  // The shade's texels (4 a tile, on the cell middles in HD): any with alpha lies in a tile of the band, and so do the
  // tiles the filter and the reach read from.
  const spread = BORDER_SPREAD.hd, { rgba, width, height } = borderShade(t, m, spread);
  let shaded = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!rgba[(y * width + x) * 4 + 3]) continue;
    shaded++;
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const tx = Math.min(tw - 1, Math.max(0, (x + dx) >> 2)), ty = Math.min(th - 1, Math.max(0, (y + dy) >> 2));
      assert.equal(inBand[ty * tw + tx], 1, `texel ${x},${y} reads tile ${tx},${ty}, left out of the band`);
    }
  }
  assert.ok(shaded > 0);
  assert.ok(indices.length / 6 < tw * th * 0.8, `${indices.length / 6} of ${tw * th} tiles`);
  assert.equal(chunks.reduce((n, c) => n + c.count, 0), indices.length);
  // Control: a band made with no margin misses tiles the shade reaches.
  const bare = borderBandOf(t, m, 0);
  assert.ok(bare.indices.length < indices.length);
  // Chunks run one after another through the indices, each inside its own world box.
  let at = 0;
  for (const c of chunks) {
    assert.equal(c.first, at); at += c.count;
    for (let i = c.first; i < c.first + c.count; i++) {
      const a = indices[i], x = t.offsetX + (a % t.width) * 128, y = t.offsetY + Math.floor(a / t.width) * 128;
      assert.ok(x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1);
    }
  }
  assert.equal(borderBandOf(t, new Uint8Array((t.width - 1) * (t.height - 1)), 2).indices.length, 0, "no border, no mesh");
});

test("the scissor box holds the chunks' corners, and is the whole canvas when one is behind the camera", () => {
  const chunks = [{ x0: 0, y0: 0, x1: 100, y1: 100, first: 0, count: 6 }];
  // A matrix that maps x, y to the clip space as they are (w 1), z to 0.
  const flat = [0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  const box = screenBox(flat, chunks, 0, 0, 200, 100);
  // x 0..100 → ndc 0..1 → pixels 100..200; y the same over 100 pixels: 50..100.
  assert.deepEqual(box, [98, 48, 102, 52]);
  const behind = [0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1];
  assert.deepEqual(screenBox(behind, chunks, 0, 0, 200, 100), [0, 0, 200, 100]);
});
