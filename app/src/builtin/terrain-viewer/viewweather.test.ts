import assert from "node:assert/strict";
import { test } from "node:test";
import { weatherModelFile, weatherPopcorn, weatherWanted } from "./viewweather";
import { gameFiles, gameTable } from "../../lib/testhelpers/gamefiles";
import { skipOrFail } from "../../lib/testhelpers/testutil";

test("weatherModelFile: the row's .mdl read as .mdx; none for an empty or '-' cell", () => {
  assert.equal(weatherModelFile({ modelFile: "Environment\\Weather\\RainLightSplash.mdl" }), "Environment\\Weather\\RainLightSplash.mdx");
  assert.equal(weatherModelFile({ modelFile: "" }), "");
  assert.equal(weatherModelFile({ modelFile: "-" }), "");
  assert.equal(weatherModelFile({}), "");
});

test("weatherPopcorn: an HD weather model's effects; none for a row without a model or one that can't be read", async (ctx) => {
  const rows = gameTable("TerrainArt/Weather.slk", "effectID,modelFile");
  if (!rows) return skipOrFail(ctx, "no game or release CLI (.game-path, target/release/w3proj)");
  const row = (id: string) => rows.find((r) => r.effectID === id)!;
  const reads: string[] = [];
  // The game's HD files, as the terrain view reads them in HD (the game service's HD layer).
  const read = async (p: string) => {
    reads.push(p);
    const [f] = gameFiles([`War3.w3mod:_HD.w3mod:${p.replace(/\\/g, "/")}`]);
    if (!f) throw new Error(`not found: ${p}`);
    return f.bytes;
  };
  const splash = await weatherPopcorn(row("RLls"), read);
  assert.equal(splash.length, 1);
  assert.deepEqual(reads, ["Environment\\Weather\\RainLightSplash.mdx", "Environment/Weather/RainLightSplash.pkb"]);
  assert.deepEqual([...splash[0].attributes.keys()].filter((k) => k.startsWith("Weather.")).sort(), ["Weather.EmissionRate", "Weather.Size", "Weather.TileCenter"]);
  // Rays of light have no model: the row's particles.
  assert.deepEqual(await weatherPopcorn(row("LRaa"), read), []);
  // A model that isn't there, or isn't a model: nothing, no throw.
  assert.deepEqual(await weatherPopcorn({ modelFile: "Environment\\Weather\\Nothing.mdl" }, read), []);
  assert.deepEqual(await weatherPopcorn(row("RLls"), async () => new Uint8Array([1, 2, 3])), []);
});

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
