// The Balance Table's arithmetic: what a unit's fields come to in damage per second, effective hit points and cost.
// Pure: the values go in as numbers, the game's constants as parsed text.
//
// Rules used (the game's own formulas, with the constants read from Gameplay Constants):
// - An attack's average damage is base + dice * (sides + 1) / 2; its damage per second is that over the cooldown. An attack
//   counts only when its bit of "Attacks Enabled" is set (1: attack 1, 2: attack 2, 3: both).
// - Armour A takes a share of the damage: for A >= 0 the damage taken is 1 / (1 + c*A), c = DefenseArmor (0.06); for A < 0
//   it is 2 - (1 - c)^(-A) (the game's rule: negative armour adds damage, less and less per point).
// - Effective hit points against an attack type: hit points / (DamageBonus<type>[armour type] * damage taken by armour).
//   A factor of 0 means the attack can't hurt: no number.
// - A unit's numbers are its base ones: no upgrades, auras or items. A hero's are worked out at a level from its attributes:
//   attribute at level L = max(1, floor(start + gain * (L - 1))) (the rule the terrain viewer's hero panel uses for "Use Default
//   Attributes", checked against the World Editor; the game's files don't state a rounding, so the total is floored);
//   hit points = base + strength * StrHitPointBonus; armour = base + agility * AgiDefenseBonus + AgiDefenseBase;
//   cooldown = cooldown / (1 + agility * AgiAttackSpeedBonus) (the game's attack speed rises by that share; no cap is in the
//   constants); damage per hit = base + dice average + primary attribute * <Str|Agi|Int>AttackBonus (StrAttackBonus when the
//   game's files only have that one, as they do).

import { parseIni } from "../formats/text";

/** The armour types in the order of the DamageBonus lists, when the game's UnitEditorData.txt can't say. */
export const DEFAULT_DEFENSE_ORDER = ["small", "medium", "large", "fort", "normal", "hero", "divine", "none"];

/** The Gameplay Constants the arithmetic needs. */
export interface BalanceConstants {
  /** DefenseArmor: the damage share one point of armour takes (c above). */
  armorConstant: number;
  /** Armour type names in the order of the factor lists. */
  defenseOrder: readonly string[];
  /** Attack type (lower case) to its factors, one per armour type; the attack types in the game's order. */
  damageBonus: ReadonlyMap<string, readonly number[]>;
  hero: HeroConstants;
}

/** The hero constants (Gameplay Constants): what a point of an attribute gives, and the highest hero level. */
export interface HeroConstants {
  maxLevel: number;
  /** StrHitPointBonus: hit points per point of strength. */
  hpPerStr: number;
  /** AgiDefenseBonus and AgiDefenseBase: armour per point of agility, and the armour added once. */
  armorPerAgi: number; armorBase: number;
  /** AgiAttackSpeedBonus: the attack speed share a point of agility adds. */
  speedPerAgi: number;
  /** <Str|Agi|Int>AttackBonus: damage per point of the primary attribute. */
  damagePerPrimary: { str: number; agi: number; int: number };
}

/** The armour types' order from UI\UnitEditorData.txt's [defenseTypeInt] ("01=0,WESTRING_UE_DEFENSETYPE_SMALL": the number
 *  before the comma is the place in the factor lists); the default order when that isn't there. */
export function parseDefenseOrder(editorData: string | null): string[] {
  if (!editorData) return [...DEFAULT_DEFENSE_ORDER];
  const sec = [...parseIni(editorData)].find(([n]) => n.toLowerCase() === "defensetypeint")?.[1];
  const out: string[] = [];
  for (const [k, v] of sec ?? []) {
    if (!/^\d+$/.test(k)) continue;
    const [place, label] = v.split(",");
    const name = /DEFENSETYPE_(\w+)/i.exec(label ?? "")?.[1]?.toLowerCase();
    const at = Number(place);
    if (name && Number.isInteger(at) && at >= 0 && at < 64) out[at] = name;
  }
  let whole = out.length > 0;
  for (let i = 0; i < out.length; i++) if (!out[i]) whole = false;
  return whole ? out : [...DEFAULT_DEFENSE_ORDER];
}

const miscOf = (text: string | null | undefined) => {
  if (!text) return undefined;
  for (const [name, section] of parseIni(text)) if (name.toLowerCase() === "misc") return section;
  return undefined;
};
const numberOf = (raw: string | undefined) => {
  const t = (raw ?? "").replace(/\s*\/\/.*$/, "").trim();
  const n = t === "" ? NaN : Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const listOf = (raw: string | undefined, length: number) => {
  const parts = (raw ?? "").replace(/\s*\/\/.*$/, "").split(",").map((p) => numberOf(p));
  return parts.length === length && parts.every((p) => p !== undefined) ? (parts as number[]) : undefined;
};

/** The constants as the map has them: the map's war3mapMisc.txt first, then its campaign's, then the game's files in the order
 *  given (MiscGame.txt, MiscData.txt). Each constant comes from the first of them that holds a valid value (a number; a list
 *  with one number per armour type); an invalid one in the map is skipped, so the next layer's value stands. */
export function readBalanceConstants(map: string | null, campaign: string | null, game: readonly (string | null)[], defenseOrder: readonly string[] = DEFAULT_DEFENSE_ORDER): BalanceConstants {
  const layers = [miscOf(map), miscOf(campaign), ...game.map(miscOf)];
  let armorConstant = 0.06;
  for (const l of layers) { const v = numberOf(l?.get("defensearmor")); if (v !== undefined) { armorConstant = v; break; } }
  // The attack types are the DamageBonus<Type> keys, in the order of the first layer that has them (the game's files).
  const names: string[] = [];
  for (const l of [...layers].reverse()) for (const k of l?.keys() ?? []) {
    const m = /^damagebonus(.+)$/.exec(k);
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  const gameOrder: string[] = [];
  for (const l of game.map(miscOf)) for (const k of l?.keys() ?? []) { const m = /^damagebonus(.+)$/.exec(k); if (m && !gameOrder.includes(m[1])) gameOrder.push(m[1]); }
  const damageBonus = new Map<string, readonly number[]>();
  for (const name of [...gameOrder, ...names.filter((n) => !gameOrder.includes(n))]) {
    for (const l of layers) {
      const v = listOf(l?.get(`damagebonus${name}`), defenseOrder.length);
      if (v) { damageBonus.set(name, v); break; }
    }
  }
  const get = (name: string, or: number) => { for (const l of layers) { const v = numberOf(l?.get(name.toLowerCase())); if (v !== undefined) return v; } return or; };
  const strDamage = get("StrAttackBonus", 1);
  const hero: HeroConstants = {
    maxLevel: Math.max(1, Math.floor(get("MaxHeroLevel", 10))), hpPerStr: get("StrHitPointBonus", 25),
    armorPerAgi: get("AgiDefenseBonus", 0.3), armorBase: get("AgiDefenseBase", -2), speedPerAgi: get("AgiAttackSpeedBonus", 0.02),
    damagePerPrimary: { str: strDamage, agi: get("AgiAttackBonus", strDamage), int: get("IntAttackBonus", strDamage) },
  };
  return { armorConstant, defenseOrder, damageBonus, hero };
}

/** A hero attribute at a level: the start plus the gain for each level after the first, floored, at least 1. */
export const attributeAt = (start: number, gain: number, level: number) => Math.max(1, Math.floor(start + gain * (level - 1)));

/** The share of damage that gets through `armor`. */
export function damageTaken(armor: number, constant: number): number {
  if (armor >= 0) return 1 / (1 + constant * armor);
  return 2 - Math.pow(1 - constant, -armor);
}

/** An attack's average damage per hit. */
export const averageDamage = (base: number, dice: number, sides: number) => base + (dice * (sides + 1)) / 2;

/** `targets`: the attack's "Targets Allowed" (ground, air, structure, …); absent when not read (then every target counts). */
export interface AttackInput { base: number; dice: number; sides: number; cooldown: number; type: string; targets?: readonly string[] }
export interface UnitInput {
  id: string; name: string; custom: boolean;
  hp: number; armor: number; armorType: string; gold: number; lumber: number;
  /** "Attacks Enabled" bits: 1 attack 1, 2 attack 2. */
  attacksOn: number;
  attacks: readonly [AttackInput, AttackInput];
  /** Food used (Fight calculator); the "Targeted as" classes (ground, air, structure, ward, …). Absent when not read. */
  food?: number; classes?: readonly string[];
  /** Heroes: the primary attribute and the attributes at level 1 and per level. */
  hero?: { primary: "str" | "agi" | "int"; str: number; agi: number; int: number; strPlus: number; agiPlus: number; intPlus: number };
}

export interface BalanceRow {
  id: string; name: string; custom: boolean;
  /** A hero: its numbers are at `level`, from its attributes. */
  hero: boolean; level: number;
  /** Damage per second of attack 1 and 2; null when the attack is off or has no cooldown. */
  dps: [number | null, number | null];
  /** The higher of the two (the unit uses one attack at a time); null without any. */
  dpsBest: number | null;
  attackType: [string, string];
  hp: number; armor: number; armorType: string;
  /** Effective hit points by attack type (the constants' order); null when the armour type is unknown or takes no damage. */
  ehp: (number | null)[];
  /** Hit points against armour alone (no type factor). */
  hpArmor: number;
  gold: number; lumber: number;
  /** Gold plus lumber. */
  cost: number;
  /** Cost per point of DPS (both attacks added); null without damage. */
  costPerDps: number | null;
  /** Cost per 100 hit points against armour alone. */
  costPer100Hp: number | null;
}

const finite = (n: number | null): n is number => n !== null && Number.isFinite(n);

/** A unit's hit points, armour, damage bonus and attack speed factor at a hero level (a unit that isn't a hero: its own fields). */
export function resolveUnit(u: UnitInput, c: BalanceConstants, level = 1): { hp: number; armor: number; bonus: number; speed: number } {
  let hp = u.hp, armor = u.armor, bonus = 0, speed = 1;
  if (u.hero) {
    const h = u.hero, k = c.hero;
    const str = attributeAt(h.str, h.strPlus, level), agi = attributeAt(h.agi, h.agiPlus, level), int = attributeAt(h.int, h.intPlus, level);
    hp += str * k.hpPerStr;
    armor += agi * k.armorPerAgi + k.armorBase;
    speed = 1 + agi * k.speedPerAgi;
    bonus = { str, agi, int }[h.primary] * k.damagePerPrimary[h.primary];
  }
  return { hp, armor, bonus, speed };
}

export function balanceRow(u: UnitInput, c: BalanceConstants, level = 1): BalanceRow {
  const { hp, armor, bonus, speed } = resolveUnit(u, c, level);
  const dps = u.attacks.map((a, i) => ((u.attacksOn >> i) & 1 && a.cooldown > 0 ? (averageDamage(a.base, a.dice, a.sides) + bonus) / (a.cooldown / speed) : null)) as [number | null, number | null];
  const taken = damageTaken(armor, c.armorConstant);
  const at = c.defenseOrder.indexOf(u.armorType.toLowerCase());
  const ehp = [...c.damageBonus.values()].map((factors) => {
    const f = at >= 0 ? factors[at] : undefined;
    return f !== undefined && f > 0 && taken > 0 ? hp / (f * taken) : null;
  });
  const hpArmor = taken > 0 ? hp / taken : hp;
  const total = dps.reduce<number>((s, d) => s + (d ?? 0), 0);
  const cost = u.gold + u.lumber;
  return {
    id: u.id, name: u.name, custom: u.custom, hero: !!u.hero, level: u.hero ? level : 0, dps, dpsBest: dps.some((d) => d !== null) ? Math.max(...dps.map((d) => d ?? 0)) : null, attackType: [u.attacks[0].type, u.attacks[1].type],
    hp, armor, armorType: u.armorType, ehp, hpArmor, gold: u.gold, lumber: u.lumber, cost,
    costPerDps: total > 0 ? cost / total : null,
    costPer100Hp: hpArmor > 0 ? (cost / hpArmor) * 100 : null,
  };
}

/** A column's value of a row: a number, text, or null (empty, sorted last whichever way). */
export type SortKey = "name" | "id" | "hp" | "armor" | "armorType" | "dps1" | "dps2" | "dpsBest" | "hpArmor" | "gold" | "lumber" | "cost" | "costPerDps" | "costPer100Hp" | `ehp${number}`;
export function sortValue(r: BalanceRow, key: SortKey): number | string | null {
  switch (key) {
    case "name": return r.name.toLowerCase();
    case "id": return r.id;
    case "armorType": return r.armorType.toLowerCase();
    case "dps1": return r.dps[0];
    case "dps2": return r.dps[1];
    case "dpsBest": return r.dpsBest;
    default: {
      if (key.startsWith("ehp")) return r.ehp[Number(key.slice(3))] ?? null;
      return r[key as "hp"];
    }
  }
}

/** The rows sorted by a column; an empty value is last in both directions, equal values keep their order. */
export function sortRows(rows: readonly BalanceRow[], key: SortKey, descending: boolean): BalanceRow[] {
  const keyed = rows.map((r, i) => ({ r, i, v: sortValue(r, key) }));
  keyed.sort((a, b) => {
    const an = a.v === null || (typeof a.v === "number" && !finite(a.v)), bn = b.v === null || (typeof b.v === "number" && !finite(b.v));
    if (an || bn) return an === bn ? a.i - b.i : an ? 1 : -1;
    const d = typeof a.v === "string" ? a.v.localeCompare(b.v as string) : (a.v as number) - (b.v as number);
    return d === 0 ? a.i - b.i : descending ? -d : d;
  });
  return keyed.map((k) => k.r);
}
