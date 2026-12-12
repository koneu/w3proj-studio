// What the cinematic timeline reads from the map to lay a trigger out (lib/triggers/cinematic.ts): the trigger (the open
// Trigger Editor's, unsaved changes included, else the saved file), the camera objects, the lengths of the sounds its
// transmissions play, the regions its pans go to, the map's texts and TriggerData's presets.

import type { W3Api } from "../../extensions/api";
import { SOUNDS_SERVICE, TRIGGERS_SERVICE, type SoundsService, type TriggersService } from "../../extensions/services";
import { soundDurationMs } from "../../lib/audio/duration";
import { soundVariants } from "../../lib/audio/variants";
import { mapStrings, readMapDoc } from "../../lib/formats/mapdoc";
import { readImported } from "../../lib/imports";
import { keptUntilGameReload } from "../../lib/modecache";
import { ident } from "../../lib/script/names";
import { presetScripts, type CinCamera, type CinematicContext } from "../../lib/triggers/cinematic";
import type { Eca, Param, TriggerFile, TriggerItem } from "../../lib/triggers/wtg";

/** Which trigger the timeline shows: its id (names may repeat) and name. */
export interface CinematicRef { id: number; name: string }

export interface CinematicSource {
  trigger: TriggerItem;
  /** Everything the layout needs except the choice of branches. */
  ctx: Omit<CinematicContext, "ifChoice">;
}

/** The trigger items with ECAs that are triggers (not comments): GUI or custom script. */
const findTrigger = (file: TriggerFile, ref: CinematicRef): TriggerItem | undefined => {
  const all = file.items.filter((i): i is TriggerItem => "ecas" in i && i.type !== 16);
  return all.find((i) => i.id === ref.id && i.name === ref.name) ?? all.find((i) => i.id === ref.id) ?? all.find((i) => i.name === ref.name);
};

/** The variables a trigger names with a prefix (gg_snd_…), in its actions' parameters. */
function named(ecas: readonly Eca[], prefix: string, into = new Set<string>()): Set<string> {
  const visit = (p: Param) => {
    if (p.type === 1 && p.value.startsWith(prefix)) into.add(p.value);
    p.call?.params.forEach(visit);
    if (p.index) visit(p.index);
  };
  for (const e of ecas) { e.params.forEach(visit); named(e.children, prefix, into); }
  return into;
}

/** The trigger's file as the app has it now: the open Trigger Editor's, else the saved one; null when the map has no triggers.
 *  A saved file that can't be read throws (it isn't "no triggers"). */
export async function currentTriggers(w3: W3Api): Promise<TriggerFile | null> {
  const service = await w3.services.get<TriggersService>(TRIGGERS_SERVICE).catch(() => null);
  return service?.liveTriggers() ?? (await w3.workspace.readTriggers())?.file ?? null;
}

/**
 * The trigger `ref` and what its layout needs, or the plain reason it can't be had. `cameras` are the map's camera objects
 * as the view shows them (free cameras looked through). `alive` ends the work early when the editor or project went away.
 */
export async function readCinematicSource(w3: W3Api, ref: CinematicRef, cameras: () => Promise<readonly CinCamera[]>, alive: () => boolean): Promise<CinematicSource | string> {
  const root = w3.workspace.project()?.root;
  let file: TriggerFile | null;
  try { file = await currentTriggers(w3); } catch (e) { return `The triggers couldn't be read: ${String((e as Error)?.message ?? e)}`; }
  if (!alive()) return "The terrain editor was closed.";
  if (!file) return "This map has no triggers.";
  const trigger = findTrigger(file, ref);
  if (!trigger) return `There is no trigger "${ref.name}" any more.`;
  const cams = await cameras();
  const sounds = await soundLengths(w3, named(trigger.ecas, "gg_snd_"));
  const regions = (await readMapDoc<{ regions?: { name?: string; left: number; bottom: number; right: number; top: number }[] }>(w3, "map/war3map.w3r.json").catch(() => null))?.regions ?? [];
  const strings = await mapStrings(w3).catch(() => (v: string) => v);
  const presets = await presetTexts(w3).catch(() => new Map<string, string>());
  // The project or the editor changed while this was read: the answer is for something else.
  if (!alive() || w3.workspace.project()?.root !== root) return "The terrain editor was closed.";
  return {
    trigger,
    ctx: {
      cameras: cams,
      soundSeconds: (variable) => sounds.get(variable),
      preset: (value) => presets.get(value) ?? value,
      text: (value) => strings(value),
      point: (p) => {
        // GetRectCenter(gg_rct_<region>): the middle of the region.
        if (p.call?.name !== "GetRectCenter") return undefined;
        const r = p.call.params[0];
        const region = r && r.type === 1 ? regions.find((x) => x.name !== undefined && `gg_rct_${ident(x.name)}` === r.value) : undefined;
        return region ? [(region.left + region.right) / 2, (region.bottom + region.top) / 2] : undefined;
      },
    },
  };
}

/** The game's presets by name → script text, read once per game folder. */
const presetTexts = keptUntilGameReload(async (w3: W3Api): Promise<Map<string, string>> => presetScripts(await w3.game.readText("UI\\TriggerData.txt")));

/** The lengths in seconds of the sounds the map names by these variables: the map's own file first, then the game's. */
async function soundLengths(w3: W3Api, variables: ReadonlySet<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!variables.size) return out;
  const live = (await w3.services.get<SoundsService>(SOUNDS_SERVICE).catch(() => null))?.liveSounds();
  const list = live ?? (await readMapDoc<{ sounds?: { name: string; file: string }[] }>(w3, "map/war3map.w3s.json").catch(() => null))?.sounds ?? [];
  for (const v of variables) {
    const s = list.find((x) => x.name === v || `gg_snd_${ident(x.name)}` === v);
    if (!s?.file) continue;
    for (const variant of soundVariants(s.file)) {
      const bytes = await readImported(w3, variant).catch(() => null) ?? await w3.game.read(variant, { shared: true }).catch(() => null);
      const ms = bytes ? soundDurationMs(bytes) : null;
      if (ms !== null) { out.set(v, ms / 1000); break; }
    }
  }
  return out;
}
