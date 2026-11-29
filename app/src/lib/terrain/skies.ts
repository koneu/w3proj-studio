// The game's skies, as the World Editor lists them: UI\WorldEditData.txt, [SkyModels], "00=path,WESTRING_NAME".

import { lookupWestring } from "../formats/text";

/** A sky: the number war3mapExtra.txt's SkyModel stores (its key in the list), its model and its name. */
export interface SkyChoice { id: number; path: string; name: string }

export function skyList(worldEditData: string, strings: string): SkyChoice[] {
  const names = new Map([...strings.matchAll(/^(WESTRING_\w+)=(.*?)\r?$/gm)].map((m) => [m[1].toUpperCase(), m[2].replace(/^"|"$/g, "")]));
  const name = (key: string) => lookupWestring(names, key)?.replace(/&/g, "");
  const at = worldEditData.search(/^\[SkyModels\]/m);
  if (at < 0) return [];
  const out: SkyChoice[] = [];
  for (const line of worldEditData.slice(at).split(/\r?\n/).slice(1)) {
    if (line.startsWith("[")) break;
    const m = /^(\d+)=([^,]+),(\S+)/.exec(line.trim());
    if (m) out.push({ id: Number(m[1]), path: m[2], name: name(m[3]) ?? m[2].split("\\").pop()!.replace(/\.mdl$/i, "") });
  }
  return out;
}
