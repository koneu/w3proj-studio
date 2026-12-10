import assert from "node:assert/strict";
import { test } from "node:test";
import { attributeAt, averageDamage, balanceRow, damageTaken, parseDefenseOrder, readBalanceConstants, sortRows, type UnitInput } from "./balance";

const close = (a: number | null, b: number, digits: number) => assert.ok(a !== null && Math.abs(a - b) < 10 ** -digits, `${a} is not ${b}`);
const order = ["small", "medium", "large", "fort", "normal", "hero", "divine", "none"];
// Constants as the game's MiscGame.txt writes them (typed here, not read from the game).
const GAME = [
"[Misc]", "DefenseArmor=0.06",
"DamageBonusNormal=1.00,1.50,1.00,0.70,1.00,1.00,0.05,1.00",
"DamageBonusPierce=2.00,0.75,0.9,0.35,1.00,0.50,0.05,1.50",
"DamageBonusMagic=1.25,0.75,2.00,0.35,1.00,0.50,0.05,1.00",
].join("\n");
const none = { base: 0, dice: 0, sides: 0, cooldown: 0, type: "_" };
// The Footman's fields: 11 + 1d2 damage, cooldown 1.35, normal attack, 420 hit points, armour 2 (large), 135 gold.
const footman: UnitInput = {
id: "hfoo", name: "Footman", custom: false, hp: 420, armor: 2, armorType: "large", gold: 135, lumber: 0, attacksOn: 1,
attacks: [{ base: 11, dice: 1, sides: 2, cooldown: 1.35, type: "normal" }, none],
};

test("a Footman's numbers match the hand calculation", () => {
  const c = readBalanceConstants(null, null, [GAME], order);
  const r = balanceRow(footman, c);
  // average damage 11 + 1 * (2 + 1) / 2 = 12.5; over 1.35 s: 9.259259...
  assert.equal(averageDamage(11, 1, 2), 12.5);
  close(r.dps[0], 12.5 / 1.35, 10);
  assert.equal(r.dps[1], null);
  // armour 2: damage taken 1 / (1 + 0.06 * 2) = 1 / 1.12, so 420 * 1.12 = 470.4 hit points against armour alone
  close(r.hpArmor, 470.4, 10);
  // the attack types in the game's order; armour type large is index 2: normal 1.0, pierce 0.9, magic 2.0
  close(r.ehp[0], 470.4, 10);
  close(r.ehp[1], 470.4 / 0.9, 10);
  close(r.ehp[2], 470.4 / 2, 10);
  // cost 135 gold, no lumber: per point of DPS and per 100 hit points
  assert.equal(r.cost, 135);
  close(r.costPerDps, 135 / (12.5 / 1.35), 10);
  close(r.costPer100Hp, (135 / 470.4) * 100, 10);
});

test("negative armour adds damage by the game's rule", () => {
  close(damageTaken(-2, 0.06), 2 - 0.94 ** 2, 12);
  assert.equal(damageTaken(0, 0.06), 1);
  close(damageTaken(10, 0.06), 1 / 1.6, 12);
});

test("only enabled attacks count; both added for the cost", () => {
  const c = readBalanceConstants(null, null, [GAME], order);
  const two: UnitInput = { ...footman, attacksOn: 3, attacks: [footman.attacks[0], { base: 4, dice: 2, sides: 6, cooldown: 2, type: "pierce" }] };
  const r = balanceRow(two, c);
  close(r.dps[1], (4 + 2 * 3.5) / 2, 10);
  assert.equal(balanceRow({ ...two, attacksOn: 2 }, c).dps[0], null);
  assert.equal(balanceRow({ ...two, attacksOn: 0 }, c).costPerDps, null);
});

test("the map's constants win; an invalid one falls back to the game's", () => {
  const map = "[Misc]\nDefenseArmor=0.1\nDamageBonusNormal=2,2,2,2,2,2,2,2\nDamageBonusPierce=1,2,3";
  const c = readBalanceConstants(map, null, [GAME], order);
  assert.equal(c.armorConstant, 0.1);
  assert.deepEqual(c.damageBonus.get("normal"), [2, 2, 2, 2, 2, 2, 2, 2]);
  assert.equal(c.damageBonus.get("pierce")?.[2], 0.9);
  assert.deepEqual([...c.damageBonus.keys()], ["Normal", "Pierce", "Magic"].map((s) => s.toLowerCase()));
});

test("an unknown armour type or a factor of 0 gives no effective hit points", () => {
  const c = readBalanceConstants(null, null, [GAME], order);
  assert.deepEqual(balanceRow({ ...footman, armorType: "bogus" }, c).ehp, [null, null, null]);
  const zero = readBalanceConstants("[Misc]\nDamageBonusNormal=0,0,0,0,0,0,0,0", null, [GAME], order);
  assert.equal(balanceRow(footman, zero).ehp[0], null);
});

test("reads the armour type order from UnitEditorData", () => {
  // places 4, 0 and 1 leave a gap: not a whole list, so the default order stands
  assert.deepEqual(parseDefenseOrder("[defenseTypeInt]\n00=4,WESTRING_UE_DEFENSETYPE_NORMAL\n01=0,WESTRING_UE_DEFENSETYPE_SMALL\n02=1,WESTRING_UE_DEFENSETYPE_MEDIUM"), order);
  assert.deepEqual(parseDefenseOrder("[defenseTypeInt]\n00=1,WESTRING_UE_DEFENSETYPE_SMALL\n01=0,WESTRING_UE_DEFENSETYPE_MEDIUM"), ["medium", "small"]);
  assert.deepEqual(parseDefenseOrder(null), order);
});

test("sorts by a column, empty values last either way", () => {
  const c = readBalanceConstants(null, null, [GAME], order);
  const mk = (id: string, hp: number, atk: number) => balanceRow({ ...footman, id, name: id, hp, attacksOn: atk }, c);
  const rows = [mk("b", 300, 1), mk("a", 500, 0), mk("c", 100, 1)];
  assert.deepEqual(sortRows(rows, "hp", false).map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual(sortRows(rows, "hp", true).map((r) => r.id), ["a", "b", "c"]);
  assert.deepEqual(sortRows(rows, "dps1", false).map((r) => r.id), ["b", "c", "a"]);
  assert.deepEqual(sortRows(rows, "dps1", true).map((r) => r.id), ["b", "c", "a"]);
  assert.deepEqual(sortRows(rows, "name", false).map((r) => r.id), ["a", "b", "c"]);
});

// A hero's fields and the constants as typed here (not read from the game): 100 base hit points, armour 2 (hero), attack
// 2d6 + 0 over 2 s, primary strength; attributes 20 / 10 / 15 at level 1, gaining 2.5 / 1.5 / 1.
const HERO_CONSTS = ["[Misc]", "StrHitPointBonus=25", "AgiDefenseBonus=0.30", "AgiDefenseBase=-2", "AgiAttackSpeedBonus=0.02", "StrAttackBonus=1.0", "MaxHeroLevel=10"].join("\n");
const hero: UnitInput = {
  id: "Hxxx", name: "Probe Hero", custom: true, hp: 100, armor: 2, armorType: "hero", gold: 400, lumber: 100, attacksOn: 1,
  attacks: [{ base: 0, dice: 2, sides: 6, cooldown: 2, type: "hero" }, none],
  hero: { primary: "str", str: 20, agi: 10, int: 15, strPlus: 2.5, agiPlus: 1.5, intPlus: 1 },
};

test("a hero at level 1 and level 5 matches the hand calculation", () => {
  const c = readBalanceConstants(null, null, [GAME, HERO_CONSTS], order);
  assert.equal(c.hero.maxLevel, 10);
  const r1 = balanceRow(hero, c, 1);
  assert.equal(r1.hero, true);
  // level 1: strength 20 -> hit points 100 + 20 * 25 = 600; agility 10 -> armour 2 + 10 * 0.3 - 2 = 3
  assert.equal(r1.hp, 600);
  close(r1.armor, 3, 10);
  // damage 7 + 20 (strength is primary) = 27; cooldown 2 / (1 + 10 * 0.02) = 2 / 1.2; DPS 27 * 1.2 / 2 = 16.2
  close(r1.dps[0], 16.2, 10);
  close(r1.hpArmor, 600 * 1.18, 10);
  // level 5: strength 20 + 4 * 2.5 = 30, agility 10 + 4 * 1.5 = 16, floors included -> hp 100 + 750 = 850, armour 2 + 4.8 - 2 = 4.8
  const r5 = balanceRow(hero, c, 5);
  assert.equal(r5.hp, 850);
  close(r5.armor, 4.8, 10);
  // damage 7 + 30 = 37; speed 1 + 16 * 0.02 = 1.32; DPS 37 * 1.32 / 2 = 24.42
  close(r5.dps[0], 24.42, 10);
  close(r5.costPerDps, 500 / 24.42, 10);
});

test("hero attributes are floored and at least 1; the primary attribute picks the damage bonus", () => {
  assert.equal(attributeAt(13, 1.5, 2), 14);
  assert.equal(attributeAt(13, 1.5, 3), 16);
  assert.equal(attributeAt(0, 0, 4), 1);
  const c = readBalanceConstants("[Misc]\nAgiAttackBonus=2", null, [GAME, HERO_CONSTS], order);
  // agility primary at level 1: agility 10 * 2 = 20 damage (the map's AgiAttackBonus), not strength's
  const r = balanceRow({ ...hero, hero: { ...hero.hero!, primary: "agi" } }, c, 1);
  close(r.dps[0], (7 + 20) * 1.2 / 2, 10);
  // a unit that isn't a hero ignores the level
  assert.equal(balanceRow(footman, c, 5).hp, 420);
});
