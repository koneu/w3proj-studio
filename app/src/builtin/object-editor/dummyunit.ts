// create_object's "dummy" preset: a unit that carries a missile or casts for a trigger, seen by nobody. The values are
// those the game's own dummy units have (oimd, oie1 in Units/UnitData.slk, UnitBalance.slk, UnitAbilities.slk,
// UnitSkin.txt): the empty model, Locust (not selectable, not targeted, no collision), flying, turning at once, no
// food, no collision size, invulnerable, hidden on the minimap, no upkeep of upgrades; plus no attack, no cast delay
// and no shadow, so it shows nothing and acts at once.

export interface DummyField { field: string; value: string | number; why: string }

export const DUMMY_FIELDS: readonly DummyField[] = [
  { field: "umdl", value: "Doodads\\Cinematic\\Empty\\Empty.mdl", why: "no model to see (the game's dummies use it)" },
  { field: "uabi", value: "Aloc", why: "Locust: can't be selected or targeted, no collision" },
  { field: "umvt", value: "fly", why: "flies: no ground pathing" },
  { field: "umvr", value: 3, why: "turns at once" },
  { field: "utar", value: "invulnerable", why: "nothing targets it" },
  { field: "ufoo", value: 0, why: "costs no food" },
  { field: "ucol", value: 0, why: "no collision size" },
  { field: "ushu", value: "_", why: "no shadow" },
  { field: "uhom", value: 1, why: "not on the minimap" },
  { field: "uaen", value: 0, why: "no attack" },
  { field: "ucbs", value: 0, why: "no cast backswing" },
  { field: "ucpt", value: 0, why: "no cast point" },
  { field: "udea", value: 0, why: "can't be raised, doesn't decay" },
  { field: "upgr", value: "", why: "no upgrades" },
  { field: "ugol", value: 0, why: "costs no gold" },
  { field: "ulum", value: 0, why: "costs no lumber" },
];

/** The preset's fields that `fieldIds` (the base's fields) has, in order, and those it hasn't. */
export function dummyFieldsFor(fieldIds: ReadonlySet<string>): { set: DummyField[]; missing: string[] } {
  return { set: DUMMY_FIELDS.filter((f) => fieldIds.has(f.field)), missing: DUMMY_FIELDS.filter((f) => !fieldIds.has(f.field)).map((f) => f.field) };
}
