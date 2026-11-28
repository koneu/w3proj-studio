import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldSound, findListed, folderTree, foldersOf, inFolder, labelFiles, mapSoundTables, pickVariation, soundSets, storedSound } from "./browse";

const paths = ["Units\\Human\\Footman\\Footman.mdl", "Units\\Human\\Knight\\Knight.mdl", "units\\Orc\\Grunt\\Grunt.mdl", "Doodads\\Rock.mdl", "war3mapImported\\x.mdl", "Top.mdl"];

test("folders nest, count what lies under them, and come in name order", () => {
  const root = folderTree(paths);
  assert.equal(root.files, 6);
  assert.deepEqual(root.children.map((f) => f.name), ["Doodads", "Units", "war3mapImported"]);
  const units = root.children[1];
  assert.equal(units.files, 3);
  assert.deepEqual(units.children.map((f) => [f.name, f.files]), [["Human", 2], ["Orc", 1]]);
  assert.equal(units.children[0].children[0].path, "Units\\Human\\Footman");
});

test("case doesn't make two folders", () => {
  assert.equal(folderTree(["A\\x.mdl", "a\\y.mdl"]).children.length, 1);
});

test("a folder holds what's under it, and no folder merely starting the same", () => {
  assert.ok(inFolder("Units\\Human\\Footman.mdl", "Units"));
  assert.ok(inFolder("units\\Human\\Footman.mdl", "Units\\Human"));
  assert.ok(!inFolder("Units2\\x.mdl", "Units"));
  assert.ok(inFolder("Top.mdl", ""));
});

test("a path opens the tree down to its own folder", () => {
  assert.deepEqual(foldersOf("A\\B\\c.mdl"), ["A", "A\\B"]);
  assert.deepEqual(foldersOf("c.mdl"), []);
});

test("a field's value finds its file, without extension and in any case", () => {
  assert.equal(findListed("units\\human\\footman\\footman", paths), "Units\\Human\\Footman\\Footman.mdl");
  assert.equal(findListed("Units/Human/Knight/Knight.mdx", paths), "Units\\Human\\Knight\\Knight.mdl");
  assert.equal(findListed("Doodads\\Rock.mdl, Other.mdl", paths), "Doodads\\Rock.mdl");
  assert.equal(findListed("_", paths), null);
  assert.equal(findListed("", paths), null);
});

const LABELS = ["FootmanWhat", "FootmanYes", "FootmanYesAttack", "FootmanPissed", "KnightReady", "MetalHeavyBashFlesh", "MetalHeavyBashStone", "SpellHit"];

test("sound sets are what the labels of a unit share", () => {
  assert.deepEqual(soundSets(LABELS), ["Footman", "Knight"]);
  assert.deepEqual(soundSets(["What", "YesAttack"]), [], "a name needs something before its ending");
});

test("a sound field plays what its kind means", () => {
  assert.equal(fieldSound("unitSound", "Footman", LABELS), "FootmanWhat");
  assert.equal(fieldSound("unitSound", "Knight", LABELS), "KnightReady", "not every set has every line");
  assert.equal(fieldSound("combatSound", "MetalHeavyBash", LABELS), "MetalHeavyBashFlesh");
  assert.equal(fieldSound("soundLabel", "spellhit", LABELS), "SpellHit", "whatever the case");
});

test("a sound field with nothing to play says so", () => {
  for (const v of ["", " ", "_", "Nothing", "None", "Missing"]) {
    assert.equal(fieldSound("unitSound", v, LABELS), null, v);
    assert.equal(fieldSound("combatSound", v, LABELS), null, v);
  }
  assert.equal(fieldSound("string", "Footman", LABELS), null, "other fields aren't sound");
});

test("a label has all its files as variations, and the first row of a label counts", () => {
  const files = labelFiles([
    { SoundName: "Roar", FileNames: "Abilities/Roar1.wav, Abilities/Roar2.wav" },
    { SoundName: "Roar", FileNames: "Other.wav" },
    { SoundName: "Mute", FileNames: "" },
  ]);
  assert.deepEqual(files.get("Roar"), ["Abilities\\Roar1.wav", "Abilities\\Roar2.wav"]);
  assert.ok(!files.has("Mute"));
});

test("a map's table comes before the game's: its label wins, and it can add labels", () => {
  const map = [{ SoundName: "Roar", FileNames: "war3mapImported\\MyRoar.wav" }, { SoundName: "MyLabel", FileNames: "a.wav,b.wav" }];
  const game = [{ SoundName: "Roar", FileNames: "Abilities\\Roar1.wav,Abilities\\Roar2.wav" }, { SoundName: "Other", FileNames: "o.wav" }];
  const files = labelFiles([...map, ...game]);
  assert.deepEqual(files.get("Roar"), ["war3mapImported\\MyRoar.wav"]);
  assert.deepEqual(files.get("MyLabel"), ["a.wav", "b.wav"]);
  assert.deepEqual(files.get("Other"), ["o.wav"]);
});

test("the map's sound tables are the imported SLKs of UI\\SoundInfo, whatever their case and separator", () => {
  assert.deepEqual(mapSoundTables(["map/war3map.w3e", "map/UI/SoundInfo/UnitAckSounds.slk", "map/ui/soundinfo/Mine.SLK", "map/UI/SoundInfo/x.txt", "map/Units/UnitData.slk", "UI/SoundInfo/Outside.slk"]),
    ["UI\\SoundInfo\\Mine.SLK".replace("UI", "ui").replace("SoundInfo", "soundinfo"), "UI\\SoundInfo\\UnitAckSounds.slk"].sort((a, b) => a.localeCompare(b)));
});

test("a press plays any of a label's variations, each with equal chance", () => {
  const v = ["a1", "a2", "a3", "a4"];
  assert.equal(pickVariation(v, () => 0), "a1");
  assert.equal(pickVariation(v, () => 0.26), "a2");
  assert.equal(pickVariation(v, () => 0.99), "a4");
  assert.equal(pickVariation(v, () => 1), "a4", "never past the end");
  assert.equal(pickVariation(["only"]), "only");
  const seen = new Set(Array.from({ length: 200 }, () => pickVariation(v)));
  assert.equal(seen.size, 4);
});

test("a sound is found whatever its extension, and by bare name", () => {
  const game = ["Sound\\Roar.flac", "Units\\Human\\Footman\\FootmanWhat1.flac", "Units\\Footman.mdl"];
  assert.equal(storedSound("Sound\\Roar.wav", game), "Sound\\Roar.flac");
  assert.equal(storedSound("FootmanWhat1.wav", game), "Units\\Human\\Footman\\FootmanWhat1.flac");
  assert.equal(storedSound("Footman.wav", game), null, "only sound files count");
  assert.equal(storedSound("Nothing.wav", game), null);
});
