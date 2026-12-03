// Whether a new object's id is already taken in another object type: the campaign's, the map's own, the game's.

import type { W3Api } from "../../extensions/api";
import type { KindData } from "../../lib/objects/metadata";
import { stripColors } from "./service";
import { KINDS } from "./shared";
import type { ObjectFile } from "./editorstate";

export interface IdClashDeps {
  /** The campaign's custom objects of every kind (id → its kind, singular); rejects when they can't be read. */
  campaignIds(): Promise<Map<string, string>>;
  /** The object data file the Object Editor edits for a kind in the open project (war3campaign.<kind> in a campaign). */
  docPath(ext: string): string;
  loadKind(w3: W3Api, ext: string): Promise<KindData | null>;
}

/** Where `id` is in use in the object types other than `kind` ("a custom item of this map"), or null. */
export async function idUsedElsewhere(w3: W3Api, kind: string, id: string, deps: IdClashDeps): Promise<string | null> {
  const ofCampaign = (await deps.campaignIds()).get(id);
  if (ofCampaign) return `a custom ${ofCampaign} of the campaign`;
  for (const k of KINDS) {
    if (k.ext === kind) continue;
    const text = await w3.workspace.readText(`map/war3map.${k.ext}.json`).catch(() => null);
    const other = text ? (JSON.parse(text) as ObjectFile) : null;
    if (other?.custom.some((o) => o.id === id)) return `a custom ${k.singular} of this map`;
    const okd = await deps.loadKind(w3, k.ext).catch(() => null);
    if (okd?.baseIds.includes(id)) return `a game ${k.singular} (${stripColors(okd.names.get(id) ?? id)})`;
  }
  return null;
}
