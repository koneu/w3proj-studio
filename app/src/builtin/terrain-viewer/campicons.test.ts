import assert from "node:assert/strict";
import { test } from "node:test";
import { campMarks, campStyle, DEFAULT_CAMP_STYLE } from "./campicons";

const green = DEFAULT_CAMP_STYLE.weak, orange = DEFAULT_CAMP_STYLE.middleColor, red = DEFAULT_CAMP_STYLE.toughColor;
const camp = (...levels: (number | undefined)[]) => campMarks(levels.map((level, i) => ({ x: i * 60, y: 0, level })))[0];

// The World Editor's export of tests/fixtures/we-specs/camps-g.w3x (we-compare spec minimap-camps): totals 9 green,
// 10 and 19 orange, 20 and 30 red, a hero by its own level (12: orange).
test("a camp's colour by its levels added up: below 10 green, from 10 orange, from 20 red", () => {
  assert.deepEqual(camp(7, 1, 1).rgb, green);
  assert.deepEqual(camp(10).rgb, orange);
  assert.deepEqual(camp(10, 7, 1, 1).rgb, orange);
  assert.deepEqual(camp(10, 10).rgb, red);
  assert.deepEqual(camp(10, 10, 10).rgb, red);
  assert.deepEqual(camp(12).rgb, orange);
  assert.equal(camp(7, 1, 1).total, 9, "control: the sum is what counts");
  assert.deepEqual([camp(7, 1, 1).tough, camp(10).tough, camp(10, 7, 1, 1).tough, camp(10, 10).tough], [false, false, false, true], "only a tough camp has the large picture");
  assert.deepEqual(camp(undefined, 9).rgb, green, "a level not known counts 0");
});

test("one icon per camp, on the camp's first creep, camps as clusters.ts groups them (832 from the first creep)", () => {
  const creeps = [{ x: -1500, y: 0, level: 1 }, { x: -900, y: 0, level: 1 }, { x: -416, y: 0, level: 1 }, { x: 416, y: 0, level: 12 }, { x: 1200, y: 0, level: 1 }];
  const marks = campMarks(creeps);
  assert.deepEqual(marks.map((m) => [m.x, m.total]), [[-1500, 2], [-416, 1], [416, 13]]);
  assert.deepEqual(marks[2].rgb, orange);
  assert.deepEqual(campMarks([]), []);
});

test("the style comes from MiscData.txt's [Minimap] (alpha first in a colour), the game's values where it is missing", () => {
  const text = "[Other]\nMinimapMiddleCampThreshold=99\n[Minimap]\nMinimapMiddleCampThreshold=10\nMinimapToughCampThreshold=25 // c\n"
    + "MinimapWeakCampColor=255,0,200,0\nMinimapMiddleCampColor=255,255,128,0\nMinimapToughCampColor=bad\n[Next]\nMinimapMiddleCampThreshold=1\n";
  assert.deepEqual(campStyle(text), { ...DEFAULT_CAMP_STYLE, tough: 25 });
  assert.deepEqual(campStyle("MinimapMiddleCampThreshold=3"), DEFAULT_CAMP_STYLE, "outside the section: ignored");
  assert.equal(campStyle("[Minimap]\nMinimapMiddleCampThreshold=3\n").middle, 3);
  assert.deepEqual(campStyle("[Minimap]\nMinimapWeakCampColor=255,1,2,3").weak, [1, 2, 3]);
  assert.deepEqual(campStyle(""), DEFAULT_CAMP_STYLE);
});
