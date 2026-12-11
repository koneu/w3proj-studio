// The Fight calculator's arithmetic: what one unit does to another, per direction, from the fields and the map's constants.
// Pure: the units go in as UnitInput (lib/objects/balance.ts), the constants as BalanceConstants.
//
// Where each number comes from (constants named as in Gameplay Constants / MiscData.txt):
// - Damage per hit: the attack's base + dice average (or lowest: base + dice, highest: base + dice * sides), plus, for a hero, the
//   primary attribute at the picked level times <Str|Agi|Int>AttackBonus (balance.ts resolveUnit).
// - Attack type against armour type: the factor in DamageBonus<AttackType> at the armour type's place (DamageBonusNormal,
//   DamageBonusPierce, ...). Then armour: damage taken = 1 / (1 + DefenseArmor * A) for A >= 0, 2 - (1 - DefenseArmor)^(-A) for A < 0.
//   A hero's armour is its base + AgiDefenseBonus * agility + AgiDefenseBase.
// - Cooldown: the attack's cooldown; a hero's is divided by 1 + AgiAttackSpeedBonus * agility.
// - Which attack hits: an attack counts when its bit of "Attacks Enabled" is set and its "Targets Allowed" list holds one of the
//   target's "Targeted as" classes (ground, air, structure, ward). A list that wasn't read counts as allowing everything.
//
// Assumptions (the game's files don't state them):
// - A unit with two attacks that can hit uses the first one (attack 1 comes first); both are shown, the first usable is `used`.
// - Damage isn't rounded per hit; the game rounds it down to whole numbers, so real hit counts can be one different on close calls.
// - The first hit lands at the start of the fight, the next after one cooldown: time to kill = (hits - 1) * cooldown. Damage
//   point, backswing, projectile flight, turning and walking are left out.
// - An attack type the constants don't list, or an armour type they don't place, counts as factor 1.

import { damageTaken, resolveUnit, type BalanceConstants, type UnitInput } from "./balance";

/** One attack of the attacker against the defender. */
export interface AttackResult {
  /** 1 or 2. */
  index: 1 | 2;
  type: string;
  enabled: boolean;
  /** The attack may hit the defender (enabled, with a target class allowed). */
  canHit: boolean;
  /** Damage per hit on the defender after attack type and armour: average, lowest, highest. */
  perHit: number; perHitMin: number; perHitMax: number;
  /** Cooldown between hits in seconds (after attack speed); 0 means none is set. */
  cooldown: number;
  /** Hits to kill at the average, fewest (highest rolls) and most (lowest rolls); null when the hit does no damage. */
  hits: number | null; hitsMin: number | null; hitsMax: number | null;
  /** Seconds to kill at the average hits; null without hits or without a cooldown. */
  timeToKill: number | null;
  /** Damage per second on the defender; null without a cooldown. */
  dps: number | null;
  /** DPS per point of the attacker's cost (gold + lumber) and per food; null when that is 0. */
  dpsPerCost: number | null; dpsPerFood: number | null;
}

export interface Direction {
  attacker: string; defender: string;
  /** The defender's hit points and armour the numbers are worked out with. */
  defenderHp: number; defenderArmor: number;
  attacks: [AttackResult, AttackResult];
  /** The attack the attacker uses (the first that canHit); null: the pair can't attack in this direction. */
  used: AttackResult | null;
}

const EPS = 1e-9;
/** Whole hits to bring `hp` down with hits of `damage`: null when the hit does nothing. */
export function hitsToKill(hp: number, damage: number): number | null {
  if (!(damage > 0) || !Number.isFinite(damage)) return null;
  if (!(hp > 0)) return 0;
  return Math.max(1, Math.ceil(hp / damage - EPS));
}

/** The attack type's factor against an armour type (1 when the constants don't have it). */
export function typeFactor(c: BalanceConstants, attackType: string, armorType: string): number {
  const list = c.damageBonus.get(attackType.toLowerCase());
  const at = c.defenseOrder.indexOf(armorType.toLowerCase());
  return list && at >= 0 && list[at] !== undefined ? list[at] : 1;
}

const present = (l: readonly string[] | undefined) => (l ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s !== "" && s !== "_" && s !== "-");

/** May an attack with these target flags hit a unit of these classes? Unread flags (undefined) allow everything. */
export function mayTarget(targets: readonly string[] | undefined, classes: readonly string[] | undefined): boolean {
  if (targets === undefined) return true;
  const allowed = present(targets), cls = present(classes);
  if (cls.length === 0) return allowed.length > 0; // the defender's classes are unknown: any attack with targets may try
  return cls.some((k) => allowed.includes(k));
}

export function direction(attacker: UnitInput, defender: UnitInput, c: BalanceConstants, attackerLevel = 1, defenderLevel = 1): Direction {
  const a = resolveUnit(attacker, c, attackerLevel), d = resolveUnit(defender, c, defenderLevel);
  const taken = damageTaken(d.armor, c.armorConstant);
  const cost = attacker.gold + attacker.lumber, food = attacker.food ?? 0;
  const make = (i: 0 | 1): AttackResult => {
    const at = attacker.attacks[i];
    const enabled = ((attacker.attacksOn >> i) & 1) === 1;
    const canHit = enabled && mayTarget(at.targets, defender.classes);
    const factor = typeFactor(c, at.type, defender.armorType) * taken;
    const lo = Math.max(0, at.base + a.bonus + at.dice) * factor, hi = Math.max(0, at.base + a.bonus + at.dice * at.sides) * factor;
    const avg = Math.max(0, at.base + a.bonus + (at.dice * (at.sides + 1)) / 2) * factor;
    const cooldown = at.cooldown > 0 ? at.cooldown / a.speed : 0;
    const hits = hitsToKill(d.hp, avg);
    const dps = cooldown > 0 ? avg / cooldown : null;
    return {
      index: (i + 1) as 1 | 2, type: at.type, enabled, canHit, perHit: avg, perHitMin: lo, perHitMax: hi, cooldown,
      hits, hitsMin: hitsToKill(d.hp, hi), hitsMax: hitsToKill(d.hp, lo),
      timeToKill: hits !== null && cooldown > 0 ? Math.max(0, hits - 1) * cooldown : null,
      dps, dpsPerCost: dps !== null && cost > 0 ? dps / cost : null, dpsPerFood: dps !== null && food > 0 ? dps / food : null,
    };
  };
  const attacks: [AttackResult, AttackResult] = [make(0), make(1)];
  return { attacker: attacker.id, defender: defender.id, defenderHp: d.hp, defenderArmor: d.armor, attacks, used: attacks.find((r) => r.canHit) ?? null };
}

/** A against B and B against A. */
export function fight(a: UnitInput, b: UnitInput, c: BalanceConstants, levelA = 1, levelB = 1): [Direction, Direction] {
  return [direction(a, b, c, levelA, levelB), direction(b, a, c, levelB, levelA)];
}

/** What the result leaves out, for the line under it. */
export const FIGHT_LEFT_OUT = "Left out: abilities, auras, upgrades, items, regeneration, damage point and attack travel time, rounding of damage. Dice use the average; the range of hits goes from the highest to the lowest rolls. The first hit lands at the start.";
