import assert from "node:assert/strict";
import { test } from "node:test";
import { readBalanceConstants, balanceRow, type AttackInput, type UnitInput } from "./balance";
import { direction, fight, hitsToKill, mayTarget, typeFactor } from "./fight";

const close = (a: number | null, b: number, msg = "") => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${msg} ${a} is not ${b}`);
const order = ["small", "medium", "large", "fort", "normal", "hero", "divine", "none"];
// Made-up constants: three attack types, hero constants of round numbers.
const MISC = [
  "[Misc]", "DefenseArmor=0.1",
  "DamageBonusNormal=1.00,1.50,1.00,0.70,1.00,1.00,0.05,1.00",
  "DamageBonusPierce=2.00,0.75,0.9,0.35,1.00,0.50,0.05,1.50",
  "StrHitPointBonus=10", "AgiDefenseBonus=0.5", "AgiDefenseBase=-1", "AgiAttackSpeedBonus=0.1", "StrAttackBonus=2", "AgiAttackBonus=3", "IntAttackBonus=1",
].join("\n");
const c = readBalanceConstants(null, null, [MISC], order);
const none: AttackInput = { base: 0, dice: 0, sides: 0, cooldown: 0, type: "_", targets: ["_"] };
const unit = (o: Partial<UnitInput> & { id: string }): UnitInput => ({
  name: o.id, custom: true, hp: 100, armor: 0, armorType: "medium", gold: 0, lumber: 0, attacksOn: 1, attacks: [none, none], food: 0, classes: ["ground"], ...o,
});
const melee: AttackInput = { base: 9, dice: 1, sides: 4, cooldown: 2, type: "normal", targets: ["ground", "structure"] };

test("attack type factor and armour: hand-worked", () => {
  // A: 9 + 1d4 (average 11.5) normal, cooldown 2. B: 100 hp, armour 5, medium (normal 1.5).
  const a = unit({ id: "A", attacks: [melee, none] }), b = unit({ id: "B", armor: 5 });
  const d = direction(a, b, c);
  // armour 5: 1 / (1 + 0.1 * 5) = 2/3; 11.5 * 1.5 * 2/3 = 11.5
  close(d.used!.perHit, 11.5); close(d.used!.perHitMin, 10 * 1.5 * 2 / 3); close(d.used!.perHitMax, 13 * 1.5 * 2 / 3);
  assert.equal(d.used!.hits, 9); // 100 / 11.5 = 8.7
  assert.equal(d.used!.hitsMin, 8); // 100 / 13 = 7.69
  assert.equal(d.used!.hitsMax, 10); // 100 / 10
  close(d.used!.timeToKill, 16); close(d.used!.dps, 5.75);
  assert.equal(typeFactor(c, "Pierce", "Small"), 2);
  assert.equal(typeFactor(c, "weird", "small"), 1);
  assert.equal(typeFactor(c, "normal", "unknown"), 1);
});

test("negative armour adds damage", () => {
  const a = unit({ id: "A", attacks: [{ ...melee, dice: 0, base: 10, type: "pierce" }, none] }), b = unit({ id: "B", armor: -2, armorType: "large" });
  // pierce vs large 0.9; armour -2: 2 - 0.9^2 = 1.19
  close(direction(a, b, c).used!.perHit, 10 * 0.9 * 1.19);
});

test("two attacks: the first that can hit is used, flags decide", () => {
  const ground: AttackInput = { ...melee, targets: ["ground"] };
  const air: AttackInput = { base: 5, dice: 0, sides: 0, cooldown: 1, type: "pierce", targets: ["air"] };
  const a = unit({ id: "A", attacksOn: 3, attacks: [ground, air] });
  const flyer = unit({ id: "F", classes: ["air"] }), walker = unit({ id: "W", classes: ["ground", "organic"] }), tower = unit({ id: "T", classes: ["structure"] });
  assert.equal(direction(a, flyer, c).used!.index, 2);
  assert.equal(direction(a, walker, c).used!.index, 1);
  assert.equal(direction(a, tower, c).used, null);
  // the attack that is switched off never hits
  const off = unit({ id: "O", attacksOn: 2, attacks: [ground, air] });
  assert.equal(direction(off, walker, c).used, null);
  assert.equal(direction(off, flyer, c).used!.index, 2);
  // both can hit a unit that is both
  const both = unit({ id: "B", classes: ["ground", "air"] });
  const d = direction(a, both, c);
  assert.ok(d.attacks[0].canHit && d.attacks[1].canHit);
  assert.equal(d.used!.index, 1);
});

test("a pair that can't attack each other: both directions", () => {
  const archer = unit({ id: "A", attacks: [{ ...melee, targets: ["air"] }, none] });
  const grunt = unit({ id: "G", attacks: [{ ...melee, targets: ["ground"] }, none], classes: ["ground"] });
  const [ab, ba] = fight(archer, grunt, c);
  assert.equal(ab.used, null);
  assert.ok(ba.used);
  assert.equal(ba.used!.hits, hitsToKill(archer.hp, ba.used!.perHit));
});

test("target flags: unread flags allow all, '_' none, unknown classes", () => {
  assert.equal(mayTarget(undefined, ["ground"]), true);
  assert.equal(mayTarget(["_"], ["ground"]), false);
  assert.equal(mayTarget(["Ground"], [" GROUND"]), true);
  assert.equal(mayTarget(["ground"], undefined), true);
  assert.equal(mayTarget(["ground"], []), true);
  assert.equal(mayTarget([], []), false);
});

test("zero cooldown, zero damage, zero hit points: plain answers", () => {
  const noCd = unit({ id: "A", attacks: [{ ...melee, cooldown: 0 }, none] });
  const r = direction(noCd, unit({ id: "B" }), c).used!;
  assert.equal(r.dps, null); assert.equal(r.timeToKill, null); assert.ok(r.hits! > 0);
  const zero = unit({ id: "Z", attacks: [{ ...melee, base: 0, dice: 0 }, none] });
  const z = direction(zero, unit({ id: "B" }), c).used!;
  assert.equal(z.hits, null); assert.equal(z.hitsMin, null); assert.equal(z.timeToKill, null); assert.equal(z.dps, 0);
  // armour type with factor 0 can't be hurt
  const c0 = readBalanceConstants(null, null, ["[Misc]\nDamageBonusNormal=0,0,0,0,0,0,0,0"], order);
  assert.equal(direction(unit({ id: "A", attacks: [melee, none] }), unit({ id: "B" }), c0).used!.hits, null);
  const dead = direction(unit({ id: "A", attacks: [melee, none] }), unit({ id: "B", hp: 0 }), c).used!;
  assert.equal(dead.hits, 0); assert.equal(dead.timeToKill, 0);
  assert.equal(hitsToKill(100, 50), 2); assert.equal(hitsToKill(100, 49.9), 3);
});

test("dice: average, lowest and highest; hits follow", () => {
  const a = unit({ id: "A", attacks: [{ base: 0, dice: 2, sides: 6, cooldown: 1, type: "normal", targets: ["ground"] }, none] });
  const r = direction(a, unit({ id: "B", armorType: "small", hp: 70 }), c).used!; // small: normal 1.0
  close(r.perHit, 7); close(r.perHitMin, 2); close(r.perHitMax, 12);
  assert.deepEqual([r.hitsMin, r.hits, r.hitsMax], [6, 10, 35]);
});

test("cost and food: DPS per gold + lumber and per food", () => {
  const a = unit({ id: "A", attacks: [melee, none], gold: 100, lumber: 25, food: 5 });
  const r = direction(a, unit({ id: "B", armorType: "small" }), c).used!;
  close(r.dpsPerCost, r.dps! / 125); close(r.dpsPerFood, r.dps! / 5);
  const free = direction(unit({ id: "A", attacks: [melee, none] }), unit({ id: "B" }), c).used!;
  assert.equal(free.dpsPerCost, null); assert.equal(free.dpsPerFood, null);
});

test("heroes: attributes at the picked level act as damage, armour, hit points and attack speed", () => {
  const hero = unit({
    id: "H", hp: 100, armor: 1, armorType: "hero", attacks: [{ base: 10, dice: 0, sides: 0, cooldown: 2, type: "normal", targets: ["ground"] }, none],
    hero: { primary: "agi", str: 10, agi: 10, int: 5, strPlus: 2, agiPlus: 1, intPlus: 1 },
  });
  const foe = unit({ id: "F", armorType: "small", hp: 1000 });
  // level 1: agi 10 -> damage 10 + 10 * 3 = 40, cooldown 2 / (1 + 10 * 0.1) = 1
  const r1 = direction(hero, foe, c, 1).used!;
  close(r1.perHit, 40); close(r1.cooldown, 1); close(r1.dps, 40);
  // level 3: agi 12 -> 10 + 36 = 46, cooldown 2 / 2.2
  const r3 = direction(hero, foe, c, 3).used!;
  close(r3.perHit, 46); close(r3.cooldown, 2 / 2.2);
  // as defender at level 3: str 14 -> 100 + 140 = 240 hp; armour 1 + 12 * 0.5 - 1 = 6
  const d = direction(unit({ id: "A", attacks: [melee, none] }), hero, c, 1, 3);
  close(d.defenderHp, 240); close(d.defenderArmor, 6);
  // the Balance Table's row agrees with the same arithmetic
  close(balanceRow(hero, c, 3).dps[0], 46 / (2 / 2.2));
});
