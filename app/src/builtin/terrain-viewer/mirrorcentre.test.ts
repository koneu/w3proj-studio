import assert from "node:assert/strict";
import { test } from "node:test";
import { mirrorCentre } from "../../lib/terrain/mirrorcentre";

test("it is the point the mirror tools really turn around (twinPlace)", () => {
  const c = mirrorCentre({ cameraComplements: [2, 6, 0, 0] }, { offsetX: -1000, offsetY: -200, width: 17, height: 9 });
  const [x, y] = twinPlace([100, 50] as const, { offsetX: -1000, offsetY: -200, width: 17, height: 9 });
  assert.deepEqual([c.mirrorsAround[0] * 2 - 100, c.mirrorsAround[1] * 2 - 50], [x, y]);
  assert.match(c.warning ?? "", /along the (west|east) edge/);
});

// mirrorCentre "playable" (MirrorAbout): twins about the playable area's middle.
import { MirrorAbout, checkMirror, mirrorArea, mirrorOn, mirrorSums, mirroredChange, twinMayLand } from "../../lib/terrain/mirrorcentre";
import { playableArea } from "../../lib/terrain/area";
import { groundHeight, type Corner, type Terrain } from "../../lib/terrain/w3e";
import { twinShape, withTwinShape, type ToolShape } from "../../lib/terrain/shapes";
import { sculptCorners, twinPlace, withTwin } from "./aitools";
import { twinTerrace } from "./shapetools";

/** 17 × 13 corners from (-1024, -640), flat. */
function land(): Terrain {
  const c = { height: 0, water: 0, texture: 0, variation: 0, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0 } as Corner;
  return { tileset: "L", groundTiles: ["Ldrt"], width: 17, height: 13, offsetX: -1024, offsetY: -640, corners: Array.from({ length: 17 * 13 }, () => ({ ...c })) } as unknown as Terrain;
}
const tall = (t: Terrain, x: number, y: number) => groundHeight(t.corners[y * t.width + x]);
// Margins in corners (left, right, bottom, top): 2, 3 gives 11 playable cells across (the centre on a cell's middle), 2, 4 gives 10 (on a corner).
const odd = (t: Terrain) => new MirrorAbout(playableArea({ cameraComplements: [2, 3, 1, 3] }, t));
const even = (t: Terrain) => new MirrorAbout(playableArea({ cameraComplements: [2, 4, 1, 4] }, t));

test("the twin of a point, an area and a line turns around the playable middle for both parities, the default around the map's", () => {
  const t = land();
  for (const about of [odd(t), even(t)]) {
    const a = about.area, [sx, sy] = [a.left + a.right, a.bottom + a.top];
    assert.deepEqual(mirrorSums(about, t), [sx, sy]);
    assert.deepEqual(twinPlace([-300, 77] as const, t, about), [sx + 300, sy - 77]);
    assert.deepEqual(twinPlace({ left: -128, bottom: 0, right: 256, top: 64 }, t, about), { left: sx - 256, bottom: sy - 64, right: sx + 128, top: sy });
    assert.deepEqual(twinPlace({ points: [[0, 0], [128, 64]] as [number, number][], width: 5 }, t, about).points, [[sx, sy], [sx - 128, sy - 64]]);
    assert.deepEqual(twinShape({ kind: "polygon", points: [[0, 0], [128, 0], [0, 128]] }, t, about), { kind: "polygon", points: [[sx, sy], [sx - 128, sy], [sx, sy - 128]] });
    const [ts] = twinTerrace({ kind: "box", area: { left: 0, bottom: 0, right: 128, top: 128 } }, { height: 1, slopeWidth: 1, profile: "linear", ramps: [{ points: [[0, 0], [10, 20]], width: 5 }], rampLength: 1 }, t, about);
    assert.deepEqual(ts, { kind: "box", area: { left: sx - 128, bottom: sy - 128, right: sx, top: sy } });
    // Every corner and every cell middle inside has its twin on the grid inside.
    for (let x = a.left; x <= a.right; x += 128) for (let y = a.bottom; y <= a.top; y += 128) {
      const [tx, ty] = twinPlace([x, y] as const, t, about);
      assert.ok(twinMayLand(about, mirrorArea(about, a), tx, ty) && (tx - t.offsetX) % 128 === 0 && (ty - t.offsetY) % 128 === 0, `corner ${x}, ${y}`);
      if (x < a.right && y < a.top) {
        const [mx, my] = twinPlace([x + 64, y + 64] as const, t, about);
        assert.ok(inside(about, mx, my) && (mx - t.offsetX) % 128 === 64 && (my - t.offsetY) % 128 === 64, `cell ${x}, ${y}`);
      }
    }
  }
  // 11 cells: the middle cell is its own twin (its middle is the centre); 10: the middle corner is.
  const o = odd(t), centre = [(o.area.left + o.area.right) / 2, (o.area.bottom + o.area.top) / 2] as const;
  assert.deepEqual(twinPlace(centre, t, o), centre);
  assert.equal((centre[0] - t.offsetX) % 128, 64);
  const e = even(t);
  assert.equal(((e.area.left + e.area.right) / 2 - t.offsetX) % 128, 0);
  // Without a centre named: the whole map's middle, as before.
  assert.deepEqual(twinPlace([-300, 77] as const, t), [2 * t.offsetX + 16 * 128 + 300, 2 * t.offsetY + 12 * 128 - 77]);
  assert.deepEqual(twinPlace([-300, 77] as const, t, true), twinPlace([-300, 77] as const, t));
});
const inside = (a: MirrorAbout, x: number, y: number) => x >= a.area.left && x <= a.area.right && y >= a.area.bottom && y <= a.area.top;

test("an object's twin must land inside the map and the playable area", () => {
  const t = land(), about = odd(t), whole = { left: -1024, bottom: -640, right: 1024, top: 896 };
  assert.ok(twinMayLand(true, whole, 1000, 880) && !twinMayLand(true, whole, 1100, 0));
  assert.ok(!twinMayLand(about, whole, 960, 0), "inside the map, in the border");
  assert.ok(twinMayLand(about, whole, 0, 0));
  assert.ok(mirrorOn(about) && mirrorOn(true) && !mirrorOn(false) && !mirrorOn(undefined));
  assert.doesNotThrow(() => checkMirror(about));
  assert.throws(() => checkMirror("playable"), /mirror must be true or false/);
});

test("sculpt (withTwin) and a shape tool (withTwinShape) with playable: every inside corner has its twin, none is written in the border", () => {
  for (const make of [odd, even]) {
    const t = land(), about = make(t), a = about.area;
    const at = (x: number, y: number) => ({ left: a.left + x * 128, bottom: a.bottom + y * 128 });
    // A hill wholly inside the playable area: both halves alike, nothing skipped.
    const inner = { left: at(1, 1).left, bottom: at(1, 1).bottom, right: at(4, 4).left, top: at(4, 4).bottom };
    const changed = withTwin(about, inner, (g, p) => sculptCorners(g, p, "ellipse", "raise", 100))(t);
    assert.ok(changed.length > 6);
    assert.equal(about.skippedCorners, 0);
    const sx = a.left + a.right, sy = a.bottom + a.top;
    let raised = 0;
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      const wx = t.offsetX + x * 128, wy = t.offsetY + y * 128;
      if (!inside(about, wx, wy)) { assert.equal(tall(t, x, y), 0, `border corner ${x}, ${y}`); continue; }
      const tx = (sx - wx - t.offsetX) / 128, ty = (sy - wy - t.offsetY) / 128;
      assert.equal(tall(t, x, y), tall(t, tx, ty), `corner ${x}, ${y} and its twin`);
      if (tall(t, x, y) > 0) raised++;
    }
    assert.ok(raised > 6);
    // A shape reaching into the border on the west: its border corners are the source's only, counted, and the twin's do not reach the border.
    const u = land(), about2 = make(u);
    const reach: ToolShape = { kind: "box", area: { left: about2.area.left - 256, bottom: about2.area.bottom + 128, right: about2.area.left + 384, top: about2.area.bottom + 640 } };
    const done = withTwinShape<Terrain>(about2, reach, (g, s) => sculptCorners(g, s, "ellipse", "raise", 100))(u);
    // What the source alone changes, and how many of those corners have their twin outside the playable area.
    const own = land(), alone = sculptCorners(own, reach.area, "ellipse", "raise", 100);
    const [sx2, sy2] = mirrorSums(about2, u);
    const lost = alone.filter((i) => !inside(about2, sx2 - (u.offsetX + (i % u.width) * 128), sy2 - (u.offsetY + Math.floor(i / u.width) * 128))).length;
    assert.ok(lost > 0);
    assert.equal(about2.skippedCorners, lost);
    for (let i = 0; i < u.corners.length; i++) {
      const wx = u.offsetX + (i % u.width) * 128;
      if (!inside(about2, wx, u.offsetY + Math.floor(i / u.width) * 128) && wx > about2.area.left) assert.equal(groundHeight(u.corners[i]), 0, "no border corner east or north or south got a twin write");
    }
    // The twin written on the east edge's side stayed inside.
    assert.ok(done.some((i) => (u.offsetX + (i % u.width) * 128) > about2.area.right - 384));
  }
});

test("without a named centre mirroredChange is the old map-middle twin (control: it does write into the border)", () => {
  const t = land();
  const reach = { left: -1024, bottom: -640, right: -640, top: -256 };
  withTwin(true, reach, (g, p) => sculptCorners(g, p, "ellipse", "raise", 100))(t);
  assert.ok(tall(t, 14, 10) > 0, "the map-middle twin lies in the north-east corner, in the border");
  const p = land(), about = odd(p);
  assert.ok(mirroredChange(about, p, () => [], () => []).length === 0);
  assert.equal(about.skippedCorners, 0);
});
