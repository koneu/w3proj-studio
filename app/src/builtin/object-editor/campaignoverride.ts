// A chapter map's override of one of its campaign's objects, as the World Editor makes it (measured 2026-11-29, docs/testing/saved-data-rules.md,
// "Campaign object edited in a chapter"): the first edit of a field of a campaign object gives the chapter an object of
// the same id and base in its own object data that holds only the fields changed; every other field still comes from
// the campaign's object. Pure functions over the object lists; the Object Editor decides when to call them.

import type { EditMod, EditObject } from "./objectedit";

export interface CampaignLists { custom: EditObject[]; original: EditObject[] }

const modLists = (o: EditObject): EditMod[][] => (o.sets ? o.sets.map((s) => s.mods) : [(o.mods ??= [])]);
const hasMods = (o: EditObject) => modLists(o).some((l) => l.length > 0);

/** The campaign's object an object of the chapter overrides: the custom one of the same id, or for a game object the
 *  campaign's change of the same base. */
export function campaignCounterpart(campaign: CampaignLists | null | undefined, o: Pick<EditObject, "id" | "base">): EditObject | undefined {
  if (!campaign) return undefined;
  return o.id ? campaign.custom.find((c) => c.id === o.id) : campaign.original.find((c) => c.base === o.base);
}

/** The campaign's modification of a field, if it sets one. */
export function inheritedMod(co: EditObject | undefined, field: string, level: number): EditMod | undefined {
  if (!co) return undefined;
  for (const mods of modLists(co)) {
    const m = mods.find((m) => m.field === field && (m.level ?? 0) === level);
    if (m) return m;
  }
  return undefined;
}

/** An override that holds no field yet: it is only shown, and joins the chapter's object data on its first change. */
export function virtualOverride(version: number, co: Pick<EditObject, "id" | "base">): EditObject {
  const o: EditObject = { base: co.base, mods: [] };
  if (co.id) o.id = co.id;
  if (version < 3) o.end = co.id ?? co.base;
  return o;
}

/** Sets a field of an override. `inherited` is the value it has without the override (the campaign's, else the
 *  game's); a value equal to it leaves no modification, so setting a field back to the campaign's value drops it.
 *  A plain object (`co` undefined) keeps a modification that equals the inherited value, as it always did. */
export function setOverrideField(o: EditObject, co: EditObject | undefined, field: string, level: number, value: number | string, inherited: number | string | undefined, make: () => EditMod): void {
  let found: { mods: EditMod[]; m: EditMod } | null = null;
  for (const mods of modLists(o)) {
    const m = mods.find((m) => m.field === field && (m.level ?? 0) === level);
    if (m) { found = { mods, m }; break; }
  }
  const same = String(value) === String(inherited ?? "");
  if (found) {
    if (co && same) found.mods.splice(found.mods.indexOf(found.m), 1);
    else found.m.value = value;
    return;
  }
  if (same) return;
  modLists(o)[0].push(make());
}

/** Takes the overrides that have no field left out of the lists (the objects stay valid, for showing). */
export function removeEmptyOverrides(file: { custom: EditObject[]; original: EditObject[] }, campaign: CampaignLists | null | undefined): EditObject[] {
  const gone: EditObject[] = [];
  for (const list of [file.custom, file.original]) {
    for (const o of [...list]) {
      if (hasMods(o) || !campaignCounterpart(campaign, o)) continue;
      list.splice(list.indexOf(o), 1);
      gone.push(o);
    }
  }
  return gone;
}

/** What a field is worth in an override without its own modification: the campaign's value (a text reference in it
 *  read out with `resolve`), else the game's (`gameValue`). */
export function inheritedValue(co: EditObject | undefined, field: string, level: number, resolve: (v: string) => string | null, gameValue: number | string | undefined): number | string | undefined {
  const m = inheritedMod(co, field, level);
  if (!m) return gameValue;
  return typeof m.value === "string" ? (resolve(m.value) ?? m.value) : m.value;
}
