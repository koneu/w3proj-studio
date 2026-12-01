import assert from "node:assert/strict";
import { test } from "node:test";
import { weatherWanted } from "./viewweather";

test("weatherWanted: the map's weather over the whole map first, then each region's in its box; none left out", () => {
  const regions = { regions: [
    { weather: "RAhr", left: 0, right: 512, bottom: -256, top: 256 },
    { weather: "0x00000000", left: 1, right: 2, bottom: 3, top: 4 },
    { weather: "", left: 1, right: 2, bottom: 3, top: 4 },
    { weather: "SNbs", left: -1024, right: -512, bottom: 0, top: 128 },
  ] };
  assert.deepEqual(weatherWanted({ weather: "RLlr" }, regions), [
    { id: "RLlr", box: null },
    { id: "RAhr", box: { left: 0, right: 512, bottom: -256, top: 256 } },
    { id: "SNbs", box: { left: -1024, right: -512, bottom: 0, top: 128 } },
  ]);
  // Unreadable files (null) want nothing from them.
  assert.deepEqual(weatherWanted(null, null), []);
  // Control: the map's own "no weather" isn't shown, its regions' still are.
  assert.deepEqual(weatherWanted({ weather: "0x00000000" }, regions).map((w) => w.id), ["RAhr", "SNbs"]);
});
