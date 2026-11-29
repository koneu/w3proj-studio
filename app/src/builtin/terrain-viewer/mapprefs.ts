// What the map's own preferences (war3mapExtra.txt, Map Properties > Prefs) decide in the terrain view: the sky model
// shown and a fixed time of day. Left out there, each is "Use Editor Preference": the view's own setting.

import type { MapExtra } from "../../lib/formats/mapextra";
import type { SkyChoice } from "../../lib/terrain/skies";

/** The hour the view is lit at for Time of Day's fixed choices (1 dawn, 2 noon, 3 dusk, 4 midnight): the game day's
 *  own times, dawn at 6, dusk at 18. 0 (not fixed) and numbers the editor doesn't offer have none. */
const FIXED_HOURS: Readonly<Record<number, number>> = { 1: 6, 2: 12, 3: 18, 4: 0 };

/** The hour the map fixes, or null when it leaves the time of day to the view. */
export function mapFixedHour(extra: MapExtra): number | null {
  return typeof extra.timeOfDay === "number" ? FIXED_HOURS[extra.timeOfDay] ?? null : null;
}

/** The sky model the map names (SkyModel is a number of the game's sky list), or null when it names none or one the game
 *  doesn't list: the view's own choice then stands. */
export function mapSkyPath(extra: MapExtra, skies: readonly SkyChoice[]): string | null {
  return typeof extra.skyModel === "number" ? skies.find((s) => s.id === extra.skyModel)?.path ?? null : null;
}
