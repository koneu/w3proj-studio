import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxPicture, cutTexels, isEmpty, NO_TEXELS, texel, unite, type Box } from "./overlaypicture";

/** What the Regions tab drew before: every texel of every box, over a new picture. */
function plain(W: number, H: number, boxes: readonly Box[]): Uint8Array {
  const out = new Uint32Array(W * H);
  for (const b of boxes) for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
    out[y * W + x] = x === b.x0 || x === b.x1 - 1 || y === b.y0 || y === b.y1 - 1 ? b.edge : b.fill;
  }
  return new Uint8Array(out.buffer);
}

test("a texel's number holds its bytes in the order the texture takes them", () => {
  assert.deepEqual([...new Uint8Array(new Uint32Array([texel(1, 2, 3, 250)]).buffer)], [1, 2, 3, 250]);
});

test("boxes moved, resized, recoloured, added, removed and reordered: the picture is the one drawn from nothing, and nothing outside the part named changed", () => {
  const W = 40, H = 30;
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const box = (): Box => { const x0 = rnd(W), y0 = rnd(H); return { x0, y0, x1: Math.min(W, x0 + rnd(15)), y1: Math.min(H, y0 + rnd(12)), fill: texel(rnd(4), 9, 9, 60), edge: texel(rnd(4), 9, 9, 230) }; };
  const pic = new BoxPicture(W, H);
  let boxes = Array.from({ length: 12 }, box), partial = 0;
  for (let step = 0; step < 400; step++) {
    const before = pic.rgba.slice(), dirty = pic.draw(boxes);
    assert.deepEqual(pic.rgba, plain(W, H, boxes), `step ${step}`);
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = Math.floor(i / W);
      if (x >= dirty.x0 && x < dirty.x1 && y >= dirty.y0 && y < dirty.y1) continue;
      for (let c = 0; c < 4; c++) assert.equal(pic.rgba[i * 4 + c], before[i * 4 + c], `step ${step}: ${x},${y} changed outside the part named`);
    }
    if (!isEmpty(dirty) && (dirty.x1 - dirty.x0) * (dirty.y1 - dirty.y0) < W * H) partial++;
    const i = rnd(boxes.length), kind = rnd(6);
    boxes = [...boxes];
    if (kind < 3) boxes[i] = box();
    else if (kind === 3) boxes.splice(i, 1, ...(boxes.length > 4 ? [] : [box(), box()]));
    else if (kind === 4) boxes.push(rnd(2) ? { ...boxes[i] } : box());
    else boxes.push(...boxes.splice(i, 1));
  }
  assert.ok(partial > 100, `only ${partial} of 400 steps drew a part`);
});

test("one box moved: only where it was and is; the same boxes again: nothing", () => {
  const pic = new BoxPicture(100, 100);
  const still: Box = { x0: 0, y0: 0, x1: 90, y1: 90, fill: 1, edge: 2 }, b: Box = { x0: 10, y0: 10, x1: 20, y1: 20, fill: 3, edge: 4 };
  pic.draw([still, b]);
  assert.deepEqual(pic.draw([still, { ...b, x0: 12, x1: 22 }]), { x0: 10, y0: 10, x1: 22, y1: 20 });
  assert.ok(isEmpty(pic.draw([{ ...still }, { ...b, x0: 12, x1: 22 }])));
});

test("a part cut out for the upload, and rectangles united", () => {
  const rgba = new Uint8Array(new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).buffer);
  assert.deepEqual([...new Uint32Array(cutTexels(rgba, 4, { x0: 1, y0: 1, x1: 3, y1: 3 }).buffer)], [5, 6, 9, 10]);
  const r = { x0: 1, y0: 2, x1: 3, y1: 4 };
  assert.deepEqual(unite(NO_TEXELS, r), r);
  assert.deepEqual(unite(r, { x0: 5, y0: 0, x1: 6, y1: 3 }), { x0: 1, y0: 0, x1: 6, y1: 4 });
});
