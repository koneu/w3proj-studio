// A terrain editor's Cycle Random Groups and Auto Cycle Random Groups: 0 shows objects placed from a random group as
// the question mark, n as what the group's nth line puts there (a shorter group wraps). The groups are Map Properties'
// list, read when cycling starts and again after war3map.w3i is saved. A view setting: nothing in the map changes.

import { readMapDocStrict } from "../../lib/formats/mapdoc";
import { isRandomLine, pickFromPool, randomPool, type RandomPools } from "../../lib/terrain/randompool";
import { autoCycleLine, cycledId, cycledRandomLabel, startAutoCycle, type RandomGroup } from "../../lib/terrain/randomplace";
import type { Placed } from "./objectskins";
import { loadGamePools, loadRandomPools } from "./randompools";
import type { TerrainSession } from "./session";

export interface RandomCycleDeps {
  /** The selection panel's line of what a selected group object shows as. */
  refreshCycleLine(): void;
  rebuildObjects(): Promise<unknown>;
  redrawGhost(force?: boolean): void;
}

export function createRandomCycle(session: TerrainSession, deps: RandomCycleDeps) {
  const { w3, canvas } = session;
  const { refreshCycleLine, rebuildObjects, redrawGhost } = deps;
  let groupCycle = 0;
  let randomGroups: RandomGroup[] = [];
  const cycleText = (pl: Placed): string => {
    const id = groupCycle > 0 ? cycledId(pl as Placed & { randomType?: number }, randomGroups, groupCycle - 1) : undefined;
    return id === undefined ? "the question mark" : cycledRandomLabel(id) ?? id;
  };
  /** The game's creeps, neutral buildings and items, from which a random object of a group's line is drawn as a
   *  concrete one (loaded when cycling needs them; none readable: the random object's own model stays). */
  let randomPools: RandomPools | null = null;
  const poolOf = new Map<string, string[]>();
  let gamePools: RandomPools | null = null, poolsKey = "";
  /** The pools with the map's object data as saved: made again when that changed (its key). */
  const ensureRandomPools = async () => {
    const game = gamePools ?? await loadGamePools(w3).catch(() => null);
    if (!game) return;
    gamePools = game;
    const got = await loadRandomPools(w3, game).catch(() => null);
    if (got && (!randomPools || got.key !== poolsKey)) { randomPools = got.pools; poolsKey = got.key; poolOf.clear(); }
  };
  /** Counts the turns of the cycle: a random object is drawn as another member of its pool after each. */
  let cycleStamp = 0;
  /** What a placed object from a random group is drawn as: its line's type, a line that is a random object as one
   *  of that object's pool (stable until the next turn of the cycle). The question mark goes above every one of
   *  them, a plain footman line too (the editor's). */
  const cycledDrawn = (p: Placed): { id: string } | undefined => {
    const line = groupCycle > 0 ? cycledId(p as Placed & { randomType?: number }, randomGroups, groupCycle - 1) : undefined;
    if (line === undefined) return undefined;
    if (!isRandomLine(line) || !randomPools) return { id: line };
    let pool = poolOf.get(line);
    if (!pool) poolOf.set(line, pool = randomPool(line, randomPools));
    const pick = pickFromPool(pool, `${cycleStamp}|${p.position[0]}|${p.position[1]}|${line}`);
    return { id: pick ?? line };
  };
  /** The line is also on the canvas (data-random-line), for the smoke tests. */
  const setGroupCycle = (n: number) => { groupCycle = n; cycleStamp++; canvas.dataset.randomLine = String(n); refreshCycleLine(); };
  /** Map Properties' random groups; null when war3map.w3i can't be read (what is shown stays). */
  const readRandomGroups = async (): Promise<RandomGroup[] | null> => {
    // A file that isn't there has no groups; one that can't be read keeps what is shown.
    return readMapDocStrict<{ unitTables?: RandomGroup[] }>(w3, "map/war3map.w3i.json").then((i) => i?.unitTables ?? [], () => null);
  };
  /** war3map.w3i was saved: its groups are read again, and the objects drawn from them. */
  const groupsSaved = () => readRandomGroups().then((g) => { if (g && !session.disposed) { randomGroups = g; return rebuildObjects(); } });
  /** Cycle Random Groups - Next (1) or Previous (-1): what is shown now, for the status line. */
  const cycleRandomGroups = async (step: 1 | -1): Promise<string> => {
    const groups = (await readRandomGroups()) ?? randomGroups;
    if (session.disposed) return "";
    randomGroups = groups;
    const most = Math.max(0, ...groups.map((g) => g.lines?.length ?? 0));
    if (!most) { setGroupCycle(0); void rebuildObjects(); return "This map has no random groups with lines (Map Properties › Random Groups)."; }
    setGroupCycle((((groupCycle + step) % (most + 1)) + most + 1) % (most + 1));
    await rebuildObjects();
    return groupCycle === 0 ? "Random groups: objects from a group show as the question mark." : `Random groups: showing line ${groupCycle} of each group.`;
  };
  const autoCycleOn = () => w3.settings.get<boolean>("terrain.placement.autoCycleRandomGroups", true) !== false;
  const mostLines = (groups: readonly RandomGroup[]) => Math.max(0, ...groups.map((g) => g.lines?.length ?? 0));
  /** One tick of Auto Cycle Random Groups (the World Editor's timer): a random line of the groups. */
  const autoCycleTick = async () => {
    if (session.disposed || !autoCycleOn() || !session.objects.ctx) return;
    const groups = (await readRandomGroups()) ?? randomGroups;
    if (session.disposed || !autoCycleOn()) return;
    randomGroups = groups;
    const line = autoCycleLine(mostLines(groups));
    if (line === groupCycle) return;
    setGroupCycle(line);
    // Only what is drawn from a group changes: no rebuild for a map without group objects.
    const placedGroup = (session.unitsFile?.list ?? []).some((u) => (u as { randomType?: number }).randomType === 1);
    if (placedGroup) await rebuildObjects();
    redrawGhost(true);
  };
  let stopAutoCycleTimer = startAutoCycle(() => autoCycleTick());
  // Switched on: the first change comes 3 s later, not at whatever was left of the wait while it was off.
  const stopAutoCycleSetting = w3.settings.onDidChange((key) => {
    if (key !== "terrain.placement.autoCycleRandomGroups" || session.disposed || !autoCycleOn()) return;
    stopAutoCycleTimer();
    stopAutoCycleTimer = startAutoCycle(() => autoCycleTick());
  });
  /** Auto Cycle Random Groups: a group's objects are drawn as one of its lines from the start, a random one.
   *  False: the view closed meanwhile. */
  const firstCycle = async (): Promise<boolean> => {
    if (autoCycleOn()) {
      const g = await readRandomGroups();
      if (session.disposed) return false;
      if (g) { randomGroups = g; setGroupCycle(autoCycleLine(mostLines(g))); }
    }
    return true;
  };
  return {
    /** 0: the question mark; n: the groups' nth line. */
    get groupCycle() { return groupCycle; },
    get randomGroups() { return randomGroups; },
    cycleText, cycledDrawn, ensureRandomPools, groupsSaved, cycleRandomGroups, firstCycle,
    dispose: () => { stopAutoCycleTimer(); stopAutoCycleSetting.dispose(); },
  };
}
