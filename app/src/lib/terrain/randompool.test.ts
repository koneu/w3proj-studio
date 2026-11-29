import assert from "node:assert/strict";
import { test } from "node:test";
import { isRandomLine, itemClassOf, pickFromPool, randomPool, withMapObjects, type MapObjectFile, type RandomPools } from "./randompool";
import { withItemFilter } from "../objects/randomids";

const pools: RandomPools = {
  units: [
    { id: "ngrk", race: "creeps", building: false, level: 2, minimapIcon: false },
    { id: "nogr", race: "creeps", building: false, level: 3, minimapIcon: false },
    { id: "nftk", race: "creeps", building: false, level: 6, minimapIcon: false },
    { id: "Hamg", race: "human", building: false, level: 5, minimapIcon: false },
    { id: "Nbrn", race: "creeps", building: false, level: 3, minimapIcon: false },
    { id: "hfoo", race: "human", building: false, level: 2, minimapIcon: false },
    { id: "nmer", race: "other", building: true, level: -2, minimapIcon: true },
    { id: "hbar", race: "human", building: true, level: -2, minimapIcon: false },
  ],
  items: [
    { id: "ratc", level: 5, itemClass: 1, pickRandom: true },
    { id: "pghe", level: 2, itemClass: 3, pickRandom: true },
    { id: "ches", level: 5, itemClass: 1, pickRandom: false },
    { id: "ward", level: 2, itemClass: 2, pickRandom: true },
  ],
};

test("a random creep id draws from the creeps of its level; any level from all of them; heroes, buildings and other races stay out", () => {
  assert.deepEqual(randomPool("YYU3", pools), ["nogr"]);
  assert.deepEqual(randomPool("YYU/", pools), ["ngrk", "nogr", "nftk"]);
  assert.deepEqual(randomPool("YYU9", pools), [], "an empty level");
});

test("a random building draws from the neutral passive buildings, whatever the id's last character", () => {
  assert.deepEqual(randomPool("YYB/", pools), ["nmer"]);
  assert.deepEqual(randomPool("YYB0", pools), ["nmer"]);
});

test("a random item draws from the items that may be picked at random, by level and class", () => {
  assert.deepEqual(randomPool("YYI/", pools), ["ratc", "pghe", "ward"], "any class, any level");
  assert.deepEqual(randomPool("YiI5", pools), ["ratc"], "permanent, level 5 (ches is never random)");
  assert.deepEqual(randomPool("YkI2", pools), ["pghe"], "power up, level 2");
  assert.deepEqual(randomPool("YYI2", pools), ["pghe", "ward"]);
});

test("ids that are no random object have no pool", () => {
  for (const id of ["hfoo", "uDNR", "", "0x00000000"]) assert.deepEqual(randomPool(id, pools), [], id);
  assert.equal(isRandomLine("YYU3"), true);
  assert.equal(isRandomLine("hfoo"), false);
  assert.equal(isRandomLine(undefined), false);
});

test("pickFromPool is stable for a seed, varies with it, and is empty for an empty pool", () => {
  const ids = Array.from({ length: 20 }, (_, i) => `u${i}`);
  assert.equal(pickFromPool(ids, "a"), pickFromPool(ids, "a"));
  assert.ok(new Set(Array.from({ length: 30 }, (_, i) => pickFromPool(ids, `seed${i}`))).size > 5, "different seeds reach different members");
  assert.equal(pickFromPool([], "a"), undefined);
});

test("the item table's class names map to the random item classes", () => {
  assert.equal(itemClassOf("Permanent"), 1);
  assert.equal(itemClassOf("PowerUp"), 3);
  assert.equal(itemClassOf("Power Up"), 3);
  assert.equal(itemClassOf("Miscellaneous"), 7);
  assert.equal(itemClassOf(undefined), 0);
  assert.equal(itemClassOf("whatever"), 0);
});

const mod = (field: string, value: unknown) => ({ field, type: "int", value });

test("the map's custom units and buildings are in the pools by what the map sets (we-drive, make-pools.mjs)", () => {
  const files: MapObjectFile[] = [{ kind: "w3u", custom: [
    { id: "n000", base: "nogr", mods: [mod("ulev", 20)] },
    { id: "n001", base: "hfoo", mods: [mod("ulev", 20)] },
    { id: "n002", base: "nmer", mods: [] },
    { id: "n003", base: "hbar", mods: [] },
    { id: "n004", base: "nmer", mods: [mod("unbm", 0)] },
    { id: "n005", base: "unknown", mods: [] },
  ], original: [{ base: "ngrk", mods: [mod("ulev", 9)] }] }];
  const made = withMapObjects(pools, files);
  assert.deepEqual(randomPool("YYUD", made), ["n000"], "a creep of level 20: the custom creep, not the custom footman (human)");
  assert.deepEqual(randomPool("YYU9", made), ["ngrk"], "a changed original moves to its new level");
  assert.deepEqual(randomPool("YYU2", made), [], "and leaves its old one");
  assert.deepEqual(randomPool("YYB/", made), ["nmer", "n002"], "a custom neutral building; not a human one, not one without the minimap icon");
  assert.deepEqual(randomPool("YYU3", made), ["nogr"], "the custom creep's base keeps its own level");
});

test("an item's level in the pool is its ilvo, which a custom item keeps from its base; class and Include As Random Choice are as set", () => {
  const files: MapObjectFile[] = [
    { kind: "w3t", custom: [
      { id: "I000", base: "ratc", mods: [mod("ilev", 8)] },
      { id: "I001", base: "ratc", mods: [mod("iprn", 0)] },
      { id: "I002", base: "ratc", mods: [{ field: "icla", type: "string", value: "Charged" }] },
      { id: "I003", base: "ratc", mods: [mod("ilvo", 7)] },
    ] },
    { kind: "w3t", custom: [{ id: "I000", base: "ratc", mods: [] }] },
  ];
  const made = withMapObjects(pools, files);
  assert.deepEqual(randomPool("YiI5", made), ["ratc", "I000"], "Level (ilev) 8 changed nothing; the Skin file's entry of I000 keeps it");
  assert.deepEqual(randomPool("YiI8", made), [], "the level a custom item was given isn't its pool's");
  assert.deepEqual(randomPool("YiI7", made), ["I003"]);
  assert.deepEqual(randomPool("YjI5", made), ["I002"], "the class as set");
});

test("a random item with an equipment type or a tag is drawn as no item", () => {
  const filtered = withItemFilter("YiI5", 1, 1);
  assert.notEqual(filtered, "YiI5");
  assert.deepEqual(randomPool(filtered, pools), []);
  assert.deepEqual(randomPool("YiI5", pools), ["ratc"], "the plain id still draws");
});
