// The Subterrains view's overview pictures and object counts, made from the subterrains' files and cached in
// build/overview/ (lib/terrain/subterrainoverview.ts). Nothing here opens an editor or loads a subterrain: the backend's
// terrain_whole assembles the ground from every file on disk (as Check Terrain Seams reads it), and only a subterrain
// whose files changed since its cache file was made is drawn again.

import type { W3Api } from "../../extensions/api";
import { errorText, isNotFoundError } from "../../lib/oserror";
import type { Rgb } from "../../lib/terrain/layoutpicture";
import { countOf, overviewCachePath, overviewCacheText, overviewKey, overviewPicture, readOverviewCache, type Overview } from "../../lib/terrain/subterrainoverview";
import { parseW3e } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";

interface WholeTerrain { text: string; subterrains: { name: string; x: number; y: number; w: number; h: number }[] }

/** What the view shows per subterrain: its overview, or why there is none. */
export type OverviewResult = Overview | { error: string };
export const isOverview = (r: OverviewResult | undefined): r is Overview => !!r && !("error" in r);

/** Some colour per ground slot: the game's textures when `colors` can give them. */
export type SlotColors = (w3: W3Api, t: ReturnType<typeof parseW3e>) => Promise<(slot: number) => Rgb>;

const running = new Map<string, Promise<Map<string, OverviewResult>>>();

/** The overviews of the project's subterrains (by name), from the cache where it is current, else made from the files
 *  and cached. Reads only the project's files; writes only build/overview/. One run per project and state of its files
 *  at a time: a view painted twice meanwhile shares it. */
export function loadOverviews(w3: W3Api, colors: SlotColors): Promise<Map<string, OverviewResult>> {
  const root = w3.workspace.project()?.root;
  if (!root) return Promise.resolve(new Map());
  const files = w3.workspace.files();
  const stamp = `${root}|${files.filter((f) => f.path.startsWith("map/terrain/")).map((f) => `${f.path}:${f.size}:${f.modified}`).join("|")}`;
  const going = running.get(stamp);
  if (going) return going;
  const run = make(w3, root, colors).finally(() => { if (running.get(stamp) === run) running.delete(stamp); });
  running.set(stamp, run);
  return run;
}

async function readOrNull(w3: W3Api, path: string): Promise<string | null> {
  try { return await w3.workspace.readText(path); } catch (e) { if (isNotFoundError(e)) return null; throw e; }
}

async function make(w3: W3Api, root: string, colors: SlotColors): Promise<Map<string, OverviewResult>> {
  const out = new Map<string, OverviewResult>();
  const files = w3.workspace.files();
  const layoutText = await readOrNull(w3, "map/terrain/terrain.json");
  if (layoutText === null) return out;
  const subs = (JSON.parse(layoutText) as { subterrains?: { name: string; folder: string; x: number; y: number; w: number; h: number }[] }).subterrains ?? [];
  const stale: { sub: (typeof subs)[number]; key: string }[] = [];
  for (const sub of subs) {
    const key = overviewKey(files, sub.folder);
    // A cache file that can't be read or isn't current is made again; it is only a cache.
    const cached = readOverviewCache(await readOrNull(w3, overviewCachePath(sub.folder)).catch(() => null), key);
    if (cached) out.set(sub.name, cached);
    else stale.push({ sub, key });
  }
  if (!stale.length) return out;
  let picture: ((sub: (typeof subs)[number]) => Pick<Overview, "width" | "height" | "rgba">) | null = null;
  try {
    const whole = await w3.backend.invoke<WholeTerrain | null>("terrain_whole", { root });
    if (!whole) throw new Error("the terrain isn't split");
    const t = parseW3e(w3eFromText(whole.text));
    const color = await colors(w3, t);
    picture = (sub) => overviewPicture(t, sub, color);
  } catch (e) {
    for (const { sub } of stale) out.set(sub.name, { error: `no picture: ${errorText(e)}` });
    return out;
  }
  for (const { sub, key } of stale) {
    try {
      const at = (n: string) => readOrNull(w3, `map/terrain/${sub.folder}/${n}`);
      const counts = {
        units: countOf(await at("units.json"), "units", `${sub.name}/units.json`),
        doodads: countOf(await at("doodads.json"), "doodads", `${sub.name}/doodads.json`),
        regions: countOf(await at("regions.json"), "regions", `${sub.name}/regions.json`),
      };
      const overview: Overview = { ...picture!(sub), counts };
      out.set(sub.name, overview);
      // Another project may be open by now: nothing is written into it.
      if (w3.workspace.project()?.root !== root) continue;
      await w3.workspace.writeText(overviewCachePath(sub.folder), overviewCacheText(key, overview)).catch(() => {});
    } catch (e) {
      out.set(sub.name, { error: errorText(e) });
    }
  }
  return out;
}
