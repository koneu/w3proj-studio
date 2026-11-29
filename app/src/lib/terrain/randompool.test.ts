import assert from "node:assert/strict";
import { test } from "node:test";
import { isRandomLine, itemClassOf, pickFromPool, randomPool, type RandomPools } from "./randompool";

const pools: RandomPools = {
  units: [
    { id: "ngrk", race: "creeps", building: false, level: 2, neutralBuilding: false },
    { id: "nogr", race: "creeps", building: false, level: 3, neutralBuilding: false },
    { id: "nftk", race: "creeps", building: false, level: 6, neutralBuilding: false },
    { id: "Hamg", race: "human", building: false, level: 5, neutralBuilding: false },
    { id: "Nbrn", race: "creeps", building: false, level: 3, neutralBuilding: false },
    { id: "hfoo", race: "human", building: false, level: 2, neutralBuilding: false },
    { id: "nmer", race: "other", building: true, level: -2, neutralBuilding: true },
    { id: "hbar", race: "human", building: true, level: -2, neutralBuilding: false },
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
