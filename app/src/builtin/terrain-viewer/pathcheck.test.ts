import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32 } from "../../lib/testhelpers/testutil";
import { DEFAULT_UNIT_SIZE, checkPath, checkRoute, clearance, findPockets, nearestObject, type Grid } from "./pathcheck";

/** A grid from rows, north last in the text order given: "#" is blocked. Row 0 is the south. */
function grid(rows: string[]): Grid {
  const width = rows[0].length, height = rows.length;
  const blocked = new Uint8Array(width * height);
  rows.forEach((row, y) => [...row].forEach((ch, x) => { blocked[y * width + x] = ch === "#" ? 1 : 0; }));
  return { blocked, width, height, offsetX: 0, offsetY: 0 };
}
const at = (x: number, y: number): [number, number] => [x * 32 + 16, y * 32 + 16];
const open = (w: number, h: number) => Array.from({ length: h }, () => ".".repeat(w));

test("clearance counts cells to what's blocked, and the map's edge counts", () => {
  const c = clearance(grid([".....", ".....", "..#..", ".....", "....."]));
  assert.equal(c[2 * 5 + 2], 0);
  assert.equal(c[2 * 5 + 1], 1);
  assert.equal(c[0], 1);
});

test("open ground is walkable, with its length", () => {
  const r = checkPath(grid(open(20, 20)), at(1, 10), at(18, 10), 16);
  assert.equal(r.walkable, true);
  assert.equal(r.length, 17 * 32);
  assert.deepEqual(r.route?.at(-1), at(18, 10));
});

test("a wall without a gap stops it, and says how far it got", () => {
  const rows = open(21, 9).map((row, y) => (y === 9 ? row : `${row.slice(0, 10)}#${row.slice(11)}`));
  const r = checkPath(grid(rows), at(2, 4), at(18, 4), 16);
  assert.equal(r.walkable, false);
  assert.equal(r.problem, "There's no way through.");
  assert.equal(r.stuckAt?.[0], 9 * 32, "a unit of 2 cells stands on cells 8 and 9: its middle is on their border");
  assert.equal(r.largestUnitThatFits, 0);
});

/** A wall across, with a gap `gap` cells wide. */
const gapped = (gap: number) => {
  const h = 31, mid = 15;
  return grid(open(31, h).map((row, y) => (Math.abs(y - mid) * 2 < gap ? row : `${row.slice(0, 15)}#${row.slice(16)}`)));
};

test("a gap is measured, and the tightest place is found", () => {
  const r = checkPath(gapped(5), at(4, 15), at(26, 15), 16);
  assert.equal(r.walkable, true);
  assert.equal(r.narrowest?.width, 5 * 32);
  // The unit's middle there: on the border of two cells.
  assert.deepEqual(r.narrowest?.at, [16 * 32, 16 * 32]);
});

test("a gap too small for a big unit says what would fit", () => {
  const r = checkPath(gapped(3), at(4, 15), at(26, 15), 64);
  assert.equal(r.walkable, false);
  assert.equal(r.problem, "The way through is too narrow for this unit.");
  assert.equal(r.largestUnitThatFits, 48);
  assert.equal(checkPath(gapped(3), at(4, 15), at(26, 15), 32).walkable, true);
});

test("the way is the shortest this unit fits, and the wider detour is mentioned", () => {
  // Between the walls: a gap of 2 at the direct line, a gap of 7 far off.
  const h = 41;
  const rows = open(31, h).map((row, y) => (y === 8 || y === 9 || (y >= 30 && y <= 36) ? row : `${row.slice(0, 15)}#${row.slice(16)}`));
  const small = checkPath(grid(rows), at(4, 8), at(26, 8), 16);
  assert.equal(small.length, 22 * 32);
  assert.equal(small.narrowest?.width, 64);
  assert.equal(small.widestWay, 7 * 32);
  const big = checkPath(grid(rows), at(4, 8), at(26, 8), 48);
  assert.ok((big.length ?? 0) > 40 * 32, "too big for the gap: the detour");
});

test("a diagonal between two blocks isn't a way through", () => {
  const r = checkPath(grid(["..#", ".#.", "#.."]), at(0, 0), at(2, 2), 16);
  assert.equal(r.walkable, false);
});

test("blocked or outside ends are said to be", () => {
  const inside = checkPath(grid(["#..", "...", "..."]), at(0, 0), at(2, 2), 16);
  assert.match(inside.problem ?? "", /start is inside something/);
  // All three cells beside it are as near: the one with the shortest walk from the other end.
  assert.deepEqual(inside.nearestFree, at(1, 1));
  assert.deepEqual(checkPath(grid(["#..", "...", "..."]), at(0, 0), at(0, 0), 16).nearestFree, at(1, 0), "no open end to come from: the first beside it");
  assert.match(checkPath(grid(open(3, 3)), at(0, 0), [9999, 0], 16).problem ?? "", /end is outside/);
});

test("standing right beside something still counts as a start", () => {
  const r = checkPath(grid(open(21, 21).map((row, y) => (y === 0 ? "#".repeat(21) : row))), at(10, 1), at(10, 15), 48);
  assert.equal(r.walkable, true);
});

test("the biggest maps work: too many cells to pass as arguments", () => {
  // [Refactored] 512x512 (262,144 cells) exceeds JavaScript's ~65,536 variadic argument limit by >4x while running 14x faster than 1920x1920.
  const size = 512, blocked = new Uint8Array(size * size);
  const r = checkPath({ blocked, width: size, height: size, offsetX: 0, offsetY: 0 }, at(10, 10), at(500, 500), 32);
  assert.equal(r.walkable, true);
  assert.ok((r.route?.length ?? 0) <= 14);
});

test("a fenced-in field is a pocket; open ground isn't", () => {
  const rows = open(40, 40).map((row, y) => {
    if (y < 10 || y > 20) return row;
    const wall = y === 10 || y === 20;
    return `${row.slice(0, 10)}${wall ? "#".repeat(11) : `#${".".repeat(9)}#`}${row.slice(21)}`;
  });
  const got = findPockets(grid(rows), 16, null, 4);
  assert.equal(got.pockets.length, 1);
  assert.equal(got.pockets[0].cells, 64, "lower left corners of a 2-cell square in 9 x 9");
  assert.deepEqual(got.pockets[0].box, { left: 11 * 32, right: 20 * 32, bottom: 11 * 32, top: 20 * 32 });
  assert.equal(findPockets(grid(open(30, 30)), 16, null).pockets.length, 0);
});

test("a gate only big units can't use makes a pocket for them alone", () => {
  const rows = open(41, 41).map((row, y) => (Math.abs(y - 20) < 2 ? row : `${row.slice(0, 20)}#${row.slice(21)}`));
  assert.equal(findPockets(grid(rows), 16, null).pockets.length, 0);
  assert.equal(findPockets(grid(rows), 64, null).pockets.length, 1);
});

test("tiny gaps and pockets elsewhere stay out", () => {
  const rows = open(40, 40).map((row, y) => (y >= 5 && y <= 8 ? `${row.slice(0, 5)}#..#${row.slice(9)}` : y === 4 || y === 9 ? `${row.slice(0, 5)}####${row.slice(9)}` : row));
  assert.equal(findPockets(grid(rows), 16, null, 16).pockets.length, 0);
  assert.equal(findPockets(grid(rows), 16, null, 3).pockets.length, 1);
  assert.equal(findPockets(grid(rows), 16, { left: 800, bottom: 800, right: 1000, top: 1000 }, 3).pockets.length, 0);
});

test("gaps between canopy trees are no pockets: a pocket needs a free square of minWidth", () => {
  // Posts 5 cells apart with a 1-cell footprint (a canopy: the footprint is smaller than the spacing) fence off a
  // 4 x 4 gap every 5 cells; a 12 x 12 field is fenced in as well.
  const rows = open(60, 40).map((row, y) => {
    const chars = [...row];
    for (let x = 0; x < 60; x++) {
      const forest = x < 28 && y > 3 && y < 36;
      if (forest && (x % 5 === 0 || y % 5 === 0)) chars[x] = "#";
      const ring = x >= 38 && x <= 51 && y >= 10 && y <= 23 && (x === 38 || x === 51 || y === 10 || y === 23);
      if (ring) chars[x] = "#";
    }
    return chars.join("");
  });
  const all = findPockets(grid(rows), 16, null, 4);
  assert.ok(all.pockets.length > 3, "the gaps are walkable ground the main part can't reach");
  const got = findPockets(grid(rows), 16, null, 4, 160);
  assert.equal(got.pockets.length, 1, "only the fenced field is left");
  assert.equal(got.minWidth, 160);
  assert.equal(got.leftOutNarrow, all.pockets.length - 1);
  assert.equal(got.pockets[0].box.left, 39 * 32);
  assert.equal("minWidth" in findPockets(grid(rows), 16, null), false, "without the filter the answer is as before");
});

test("a route stays in its corridor, and fails where it would have to leave", () => {
  const rows = open(41, 21).map((row, y) => (y === 15 || y === 16 ? row : `${row.slice(0, 20)}#${row.slice(21)}`));
  const line: [number, number][] = [at(2, 10), at(38, 10)];
  const narrow = checkRoute(grid(rows), line, 16, 200);
  assert.equal(narrow.walkable, false);
  assert.equal(narrow.failedLeg, 0);
  assert.equal(narrow.stuckAt?.[0], 19 * 32);
  const wide = checkRoute(grid(rows), line, 16, 500);
  assert.equal(wide.walkable, true);
  assert.equal(wide.narrowest?.width, 64);
});

test("a road's narrowest place doesn't depend on the unit, or the side a way hugs", () => {
  const rows = open(41, 21).map((row, y) => (y >= 7 && y <= 13 ? row : "#".repeat(41)));
  const line: [number, number][] = [at(8, 9), at(32, 11)];
  const small = checkRoute(grid(rows), line, 16, 600), big = checkRoute(grid(rows), line, 48, 600);
  assert.equal(small.walkable && big.walkable, true);
  assert.equal(small.narrowest?.width, 7 * 32);
  assert.equal(big.narrowest?.width, 7 * 32);
});

test("a route goes through all its points, and a blocked one is named", () => {
  const free = checkRoute(grid(open(30, 30)), [at(2, 2), at(20, 2), at(20, 20)], 16, 128);
  assert.equal(free.walkable, true);
  assert.ok((free.length ?? 0) >= 36 * 32);
  const rows = open(10, 10).map((row, y) => (y === 5 ? "#####.....".slice(0, 10) : row));
  const closed = checkRoute(grid(rows), [at(1, 1), at(2, 5), at(1, 9)], 16, 200);
  assert.match(closed.problem ?? "", /Point 1 is inside/);
  assert.equal(closed.failedLeg, 0);
  assert.match(checkRoute(grid(open(5, 5)), [at(1, 1), [9000, 0]], 16, 100).problem ?? "", /Point 1 is outside/);
});

test("the object nearest a tight spot is found, if there's one close", () => {
  const list = [{ id: "a", position: [0, 0, 0] }, { id: "b", position: [100, 0, 0] }];
  assert.equal(nearestObject(list, [90, 0])?.id, "b");
  assert.equal(nearestObject(list, [900, 0]), null);
});

test("offsets are the map's", () => {
  const g = { ...grid(open(10, 10)), offsetX: -160, offsetY: -160 };
  assert.equal(checkPath(g, [-140, -140], [130, 130], 16).walkable, true);
  assert.match(checkPath(g, [200, 0], [0, 0], 16).problem ?? "", /outside/);
});

/** A wall across column 10 with a gap `cells` wide in the middle. */
const wallWithGap = (cells: number) => {
  const mid = 10;
  return open(21, 21).map((row, y) => (y >= mid - Math.floor(cells / 2) && y < mid - Math.floor(cells / 2) + cells ? row : `${row.slice(0, 10)}#${row.slice(11)}`));
};

test("the game's answer (map 30, played 2026-11-22): a Footman (31) gets through 64, a Peasant (16) not through 32; 96 and up pass", () => {
  assert.equal(DEFAULT_UNIT_SIZE, 31, "UnitBalance.slk: hfoo collision 31");
  const way = (rows: string[], size = DEFAULT_UNIT_SIZE) => checkPath(grid(rows), at(2, 10), at(18, 10), size);
  const two = way(wallWithGap(2));
  assert.equal(two.walkable, true, "2 cells = 64: the Footman came out");
  assert.equal(two.narrowest?.width, 64);
  assert.equal(way(wallWithGap(3)).narrowest?.width, 96);
  assert.equal(way(open(21, 21).map((row) => `${row.slice(0, 10)}#${row.slice(11)}`)).walkable, false, "a solid line");
  const one = way(wallWithGap(1));
  assert.equal(one.walkable, false, "32 is too narrow for a Footman");
  assert.equal(one.largestUnitThatFits, 0, "no unit fits one cell");
  assert.equal(way(wallWithGap(1), 16).walkable, false, "a Peasant (16) does not get through 32 either");
  assert.equal(way(wallWithGap(2), 16).walkable, true, "a Peasant takes 64");
  assert.equal(way(wallWithGap(2), 48).walkable, false, "a ship (48) needs 96");
  assert.equal(way(wallWithGap(3), 48).walkable, true);
});

test("a way and its mirrored twin get the same answer, for every size of unit and for a route", () => {
  const w = 60, middle = w * 16;
  let compared = 0, ways = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const r = mulberry32(seed), blocked = new Uint8Array(w * w);
    for (let k = 0; k < 22; k++) {
      const x = Math.floor(r() * w), y = Math.floor(r() * w), side = 2 + Math.floor(r() * 5);
      for (let j = y; j < Math.min(w, y + side); j++) for (let i = x; i < Math.min(w, x + side); i++) blocked[j * w + i] = blocked[(w - 1 - j) * w + w - 1 - i] = 1;
    }
    const g = { blocked, width: w, height: w, offsetX: -middle, offsetY: -middle };
    // On the borders of cells, as most places are, and inside them.
    const step = seed % 2 ? 32 : 10, place = () => Math.round((r() * 1700 - 850) / step) * step;
    const from: [number, number] = [place(), place()], to: [number, number] = [place(), place()], twin = (p: [number, number]): [number, number] => [-p[0], -p[1]];
    for (const size of [16, 31, 48, 72]) {
      const pick = (q: { walkable: boolean; length?: number; narrowest?: { width: number }; widestWay?: number; largestUnitThatFits?: number }) => [q.walkable, q.length, q.narrowest?.width, q.widestWay, q.largestUnitThatFits];
      const a = checkPath(g, from, to, size), b = checkPath(g, twin(from), twin(to), size);
      assert.deepEqual(pick(a), pick(b), `seed ${seed}, size ${size}`);
      assert.deepEqual(pick(checkRoute(g, [from, to], size, 700)), pick(checkRoute(g, [twin(from), twin(to)], size, 700)), `route, seed ${seed}, size ${size}`);
      compared++;
      if (a.walkable) ways++;
    }
  }
  assert.ok(ways > 40 && ways < compared, `both kinds are among them: ${ways} of ${compared} walkable`);
});

test("a unit's square doesn't hang over the map's edge, on any side", () => {
  // A way 1 cell wide along each edge.
  const w = 20, ring = (x: number, y: number) => x === 0 || y === 0 || x === w - 1 || y === w - 1;
  const g = grid(Array.from({ length: w }, (_, y) => Array.from({ length: w }, (_, x) => (ring(x, y) ? "." : "#")).join("")));
  for (const [a, b] of [[at(2, 0), at(17, 0)], [at(2, 19), at(17, 19)], [at(0, 2), at(0, 17)], [at(19, 2), at(19, 17)]]) assert.equal(checkPath(g, a, b, 31).walkable, false);
});

test("beside a mine the place to stand is on the side the unit comes from, mirrored for a mirrored way", () => {
  const w = 60, h = 40, blocked = new Uint8Array(w * h);
  for (const [cx, cy] of [[30, 8], [30, 32]]) for (let y = cy - 4; y < cy + 4; y++) for (let x = cx - 4; x < cx + 4; x++) blocked[y * w + x] = 1;
  const g = { blocked, width: w, height: h, offsetX: 0, offsetY: 0 };
  const to = (from: [number, number], mine: [number, number]) => {
    const first = checkPath(g, from, mine, 31);
    assert.ok(!first.walkable && first.nearestFree, "a mine stands in its own way");
    return { free: first.nearestFree!, length: checkPath(g, from, first.nearestFree!, 31).length! };
  };
  const west = to([10 * 32 + 16, 20 * 32 + 16], [30 * 32, 8 * 32]), east = to([49 * 32 + 16, 19 * 32 + 16], [30 * 32, 32 * 32]);
  assert.ok(west.free[0] < 30 * 32 && east.free[0] > 30 * 32, `each on its own side: ${west.free} and ${east.free}`);
  assert.ok(Math.abs(west.length - east.length) <= 64, `walks ${west.length} and ${east.length}`);
});
