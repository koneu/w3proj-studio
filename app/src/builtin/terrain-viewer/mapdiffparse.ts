// The map of a commit (or of the saved files) as the diff reads it: the flat files git_flat_at gives (backend gitflat.rs),
// parsed with the codecs the view loads them with. Without a window: `w3proj diff-images` runs it too.

import { splitOwners } from "../../lib/terrain/owner";
import { parseW3e } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import type { PlacedFacts } from "./mapdiff";
import type { PictureMap } from "./diffpicture";

/** What git_flat_at answers (app/src-tauri/src/commands/git.rs, crates/backend/src/gitflat.rs FlatAt). */
export interface FlatAt { terrain: string | null; doodads: string | null; units: string | null; split: boolean }

/** The entries of a placed-objects file (none: no file), read as the editor reads them. */
export function placed(text: string | null, key: "doodads" | "units"): PlacedFacts[] {
  if (text === null) return [];
  const list = (JSON.parse(text) as Record<string, unknown>)[key] ?? [];
  if (!Array.isArray(list)) throw new Error(`its ${key} aren't a list`);
  splitOwners(list as { player?: number; playerFlags?: number }[]);
  return list as PlacedFacts[];
}

/** The terrain and placed objects of flat files; throws with the reason when they don't parse. */
export function parseFlat(flat: FlatAt): PictureMap {
  if (flat.terrain === null) throw new Error("it has no readable terrain (map/war3map.w3e.txt or map/terrain/)");
  return { terrain: parseW3e(w3eFromText(flat.terrain)), doodads: placed(flat.doodads, "doodads"), units: placed(flat.units, "units") };
}
