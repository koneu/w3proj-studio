// Whether a new object's id is already taken in another object type: the campaign's, the map's own, the game's.

import type { W3Api } from "../../extensions/api";
import type { KindData } from "../../lib/objects/metadata";
import { readMapDocStrict } from "../../lib/formats/mapdoc";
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

/** Where `id` is in use in the object types other than `kind` ("a custom item of this map"), or null. The other
 *  types' files are read as the Object Editor edits them (a campaign's own, raw ones through their codec); one that is
 *  there but can't be read rejects (it isn't known which ids it uses). */
export async function idUsedElsewhere(w3: W3Api, kind: string, id: string, deps: IdClashDeps): Promise<string | null> {
  const ofCampaign = (await deps.campaignIds()).get(id);
  if (ofCampaign) return `a custom ${ofCampaign} of the campaign`;
  for (const k of KINDS) {
    if (k.ext === kind) continue;
    const path = deps.docPath(k.ext);
    const other = await readMapDocStrict<ObjectFile>(w3, path);
    if (other?.custom?.some((o) => o.id === id)) return `a custom ${k.singular} of this ${/war3campaign\./i.test(path) ? "campaign" : "map"}`;
    const okd = await deps.loadKind(w3, k.ext).catch(() => null);
    if (okd?.baseIds.includes(id)) return `a game ${k.singular} (${stripColors(okd.names.get(id) ?? id)})`;
  }
  return null;
}
