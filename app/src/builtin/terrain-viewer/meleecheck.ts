// Tests a melee map against what ladder maps do, and says how far each answer can be trusted.
// Limits come from the same six 1v1 maps as the melee guide, with some room around what was measured.

import { campGroups } from "./clusters";
import { compareFeatures, median, type Features, type Outlier, type Reference } from "./meleefeatures";

type Point = readonly [number, number];

export interface MeleeUnit {
  id: string;
  x: number;
  y: number;
  /** From 0: 24 is Neutral Hostile, 27 Neutral Passive. */
  player: number;
  /** -1 the type's own range, -2 Camp mode, above 0 a range of its own. */
  acquisition: number;
  drops: boolean;
  /** Level of a random creep. */
  randomLevel?: number;
}

export interface MeleeFacts {
  units: readonly MeleeUnit[];
  trees: readonly Point[];
  /** A unit type's level and acquisition range; undefined for what the game data doesn't know. */
  level(id: string): number | undefined;
  sight(id: string): number | undefined;
  /** Ways units walk, as points along them. */
  routes: readonly { name: string; to?: Point; points?: readonly Point[]; problem?: string; from?: number; length?: number }[];
  /** The cliff level at a place, and the commonest on the map. */
  levelAt?(x: number, y: number): number;
  commonLevel?: number;
  /** How wide the widest way from a start to a place is. */
  widestTo?(x: number, y: number): number;
  /** How the ring round a place is closed (meleeshape.ts ringAround). */
  ringAt?(x: number, y: number): { closed: number; ways: number; widest: number };
  /** The share of the walkable ground more than 400 from anything in the way (meleeshape.ts openness). */
  openShare?: number;
  /** Whether a place is inside the playable map (not in its border). */
  playable?(x: number, y: number): boolean;
  /** Pathing cells units walk on, and those of the playable map. */
  walkableCells?: number;
  playableCells?: number;
  /** The reference maps' features (meleefeatures.ts): the map is compared with them. */
  reference?: Reference;
  /** Stray narrow paths, as narrowStrips gives them. */
  narrow?: { percent: number; strips: readonly { cells: number; at: readonly [number, number] }[] };
  /** War3's own numbers (Units/MiscGame.txt, MiscData.txt). */
  callForHelp: number;
  shopNotify: number;
  /** The collision size the routes were walked with. */
  unitSize?: number;
}

export type Severity = "error" | "warning" | "info";
/** What a balance finding compares: each side's start, where it walks to (or the measure), and the number. check_path
 *  from `start` to `to` with `unitSize` gives the walk again. */
export interface Compared { start: [number, number]; to?: [number, number]; value: number; unitSize?: number }
export interface MeleeFinding { rule: string; severity: Severity; message: string; at?: [number, number]; fix?: string; compares?: Compared[] }

/** What to do about a finding, by rule. */
const FIX: Record<string, string> = {
  natural: "find_spots with kind expansion, then a straight, wide way from the base on one level.",
  "base height": "Lower the base to the usual level with set_cliff_level, unless the map's idea needs it.",
  starts: "place_objects with sloc, one for each player.",
  mine: "move_object: a town hall goes right beside its mine, 771 to 781 from the start.",
  expansion: "find_spots with kind expansion.",
  guard: "place_objects: creeps within 750 of the mine, without camp.",
  camps: "find_spots with kind camp, and mirror.",
  "camp distance": "move_object or remove_objects, then find_spots with kind camp.",
  "camp overlap": "Move one camp away: find_spots with kind camp gives free places.",
  "camp strength": "Replace the strongest creep with a weaker one, or move the camp further out.",
  "camp mode": "set_object_properties with acquireRange camp, or normal.",
  "camp access": "Open the way with remove_objects on trees, or move the camp: find_spots checks the way in.",
  "camp shelter": "Wall it in: make_pocket puts a horseshoe of trees round it with one opening, or move it into a pocket (find_spots with kind camp).",
  "open ground": "Break the open ground up with forest, cliffs or water, so armies meet in ways and clearings: fill_rows and make_pocket for trees, set_cliff_level for plateaus.",
  "narrow path": "Close it with fill_rows, or widen it with remove_objects. A path should be wide enough for an army, or not exist.",
  drops: "Give its strongest creep drops, by the table in the melee guide.",
  lumber: "Trees as walls with fill_rows, then compare both starts.",
  balance: "Use mirror when placing, so both sides match.",
  aggro: "Move the camp off the route, or the route off the camp: find_spots keeps 800 clear.",
  route: "check_path shows where it stops.",
};

const HOSTILE = 24, MINE = "ngol", START = "sloc";
/** Neutral structures that carry or teleport ground units across water or cliffs. */
const TRANSPORT = new Set(["ngad", "nshp", "nwgt"]);
/** Mines this far from a start belong to it. Measured: 771 to 781. */
const OWN_MINE = [700, 850] as const;
/** Measured: nothing nearer than 1,758. */
const NEAREST_CAMP = 1750;
/** A camp this close to a mine guards it. */
const GUARD = 750;
/** Measured over the ladder maps, with a little room. */
const TREE_NEAR = [500, 750] as const, TREES_1000 = [30, 60] as const;
/** Ladder camps have at most 6 creeps, reach 364 from their middle, keep creeps 100 apart and other
 *  camps 1,047; these leave a little room. */
const MOST_CREEPS = 6, CAMP_RADIUS = 400, CREEP_GAP = 80, CAMP_GAP = 1000;
/** How far a camp is walled in (meleeshape.ts ringAround), measured on the six ladder maps' 92 camps that guard no
 *  mine: 0.42 to 0.88 of the ring closed but for one (0.33, on Echo Isles), with 1 way in (86) or 2 (6). */
export const CAMP_SHELTER = 0.41, CAMP_OPEN = 0.25, CAMP_WAYS = 2;
/** The share of walkable ground more than 400 from anything in the way: 10.8% (Last Refuge) to 26.1% (Northern Isles)
 *  on the six ladder maps, 10.0 to 35.0% over the game's 34 two-player maps (meleereference.json). The warning goes by
 *  the wider span, with a little room; the comparison says where a map lies in it. */
const OPEN_GROUND = [8, 36] as const;
/** Trees in the playable area: 1,055 to 1,983 on the six ladder maps (4 to 26% more stand in the border), 809 to 3,194
 *  over the game's 34 two-player maps. */
const TREES_PLAYABLE = 800;
/** How much walks to a mine may differ between starts. */
/** The natural on team maps (more than two starts): every start of the game's own 4-, 6- and 8-player melee maps
 *  (164 maps, 972 starts, measured 2026-11-28 with this check; numbers only). Warned past the 5th and 95th
 *  percentile; the text gives the middle 80 %. */
const TEAM_NATURAL = {
  warnWalk: [3250, 7600] as const,
  walkText: "On the game's team maps 9 in 10 starts have 3,700 to 7,000.",
  warnWinding: 2.0,
  windingText: "On the game's team maps 9 in 10 starts have up to 1.75.",
};
const WALK_GAP = 400;
/** Real maps are symmetric to within about this. */
const FAIR = 300;

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const near = (from: Point, list: readonly Point[]) => list.reduce((best, p) => Math.min(best, dist(from, p)), Infinity);
const round = ([x, y]: Point): [number, number] => [Math.round(x), Math.round(y)];

/** Distance from a point to a path. */
function toPath(p: Point, path: readonly Point[]) {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i], [bx, by] = path[i + 1], dx = bx - ax, dy = by - ay, span = dx * dx + dy * dy || 1;
    const k = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / span));
    best = Math.min(best, dist(p, [ax + k * dx, ay + k * dy]));
  }
  return best;
}

/** A unit type's level (MeleeFacts.level): the map's object data first (its `ulev`, for a custom or a modified
 *  standard unit), else the game's UnitBalance.slk row of the type, else of a custom type's base. `balance` is that
 *  table's rows, `mods` the map's war3map.w3u by object id (pathmap.ts objectMods), `baseOf` a custom type's base
 *  for types `mods` doesn't hold (the map's other object files). */
export function unitLevels(balance: readonly Record<string, string>[], mods: ReadonlyMap<string, { base: string; mods: ReadonlyMap<string, unknown> }>,
  baseOf: (id: string) => string | undefined = () => undefined): (id: string) => number | undefined {
  const number = (v: unknown) => (v === undefined || v === null || String(v).trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const game = new Map<string, number>();
  for (const r of balance) { const n = number(r.level); if (r.unitBalanceID && n !== undefined) game.set(r.unitBalanceID, n); }
  return (id) => {
    const own = mods.get(id);
    const base = own?.base ?? baseOf(id);
    return number(own?.mods.get("ulev")) ?? game.get(id) ?? (base ? game.get(base) : undefined);
  };
}

/** The acquisition range of a creep on Camp mode (acquireRange -2), as the user stated it. */
export const CAMP_SIGHT = 200;
interface Camp { centre: [number, number]; creeps: MeleeUnit[]; level: number; strongest: number }

/** Neutral hostile units in groups: each within 832 of the camp's first creep (clusters.ts). */
export function campsOf(units: readonly MeleeUnit[], facts: Pick<MeleeFacts, "level">): Camp[] {
  const levelOf = (u: MeleeUnit) => u.randomLevel ?? facts.level(u.id) ?? 0;
  const hostile = units.filter((u) => u.player === HOSTILE && u.id !== START && u.id !== MINE);
  const camps: Camp[] = [];
  for (const creeps of campGroups(hostile, (u) => [u.x, u.y])) {
    const count = creeps.length, x = creeps.reduce((n, u) => n + u.x, 0) / count, y = creeps.reduce((n, u) => n + u.y, 0) / count;
    const levels = creeps.map(levelOf);
    camps.push({ centre: [x, y], creeps, level: levels.reduce((a, b) => a + b, 0), strongest: Math.max(...levels) });
  }
  return camps;
}

export function checkMelee(f: MeleeFacts) {
  const findings: MeleeFinding[] = [];
  const add = (rule: string, severity: Severity, message: string, at?: Point, compares?: Compared[]) => findings.push({ rule, severity, message, ...(compares ? { compares } : {}), ...(at ? { at: round(at) } : {}), ...(severity !== "info" && FIX[rule] ? { fix: FIX[rule] } : {}) });
  const place = (u: MeleeUnit): Point => [u.x, u.y];
  const starts = f.units.filter((u) => u.id === START).map(place);
  const mines = f.units.filter((u) => u.id === MINE).map(place);
  const shops = f.units.filter((u) => u.player === 27 && u.id !== MINE && u.id !== START);
  const hasTransport = f.units.some((u) => TRANSPORT.has(u.id));
  const camps = campsOf(f.units, f);
  const unknown = [...new Set(camps.flatMap((c) => c.creeps).filter((u) => u.randomLevel === undefined && f.level(u.id) === undefined).map((u) => u.id))];
  const unknownSight = [...new Set(camps.flatMap((c) => c.creeps).filter((u) => u.acquisition < 0 && f.sight(u.id) === undefined).map((u) => u.id))];
  const notes = [
    "Limits come from six ladder 1v1 maps, with room around what was measured. Team maps have fewer rules that apply: read warnings on them as questions.",
    "An error is outside everything measured, or can't work. A warning is unusual, or a matter of judgement. Neither says whether the map is fun: only playing it can.",
  ];
  if (starts.length < 2) {
    add("starts", "error", `A melee map needs at least 2 start locations (${START}); this one has ${starts.length}.`);
    return { errors: findings.length, warnings: 0, findings, measures: null, features: {} as Features, ...({} as { comparison?: { referenceMaps: number; outside: Outlier[] } }), accuracy: notes };
  }

  // A start's camps. On maps for more players, creeps standing on a start guard it while it's empty,
  // and melee setup removes them when it's taken: those are no camps near a base.
  const onStart = (c: Camp) => starts.length > 2 && near(c.centre, starts) < 600;
  const field = camps.filter((c) => !onStart(c));
  const guards = field.filter((c) => mines.some((m) => dist(m, c.centre) < GUARD && near(m, starts) > OWN_MINE[1]));
  const isGuard = (c: Camp) => guards.includes(c);

  const perStart = starts.map((s) => {
    const own = mines.filter((m) => dist(m, s) <= OWN_MINE[1] + 300);
    const treeNear = Math.round(near(s, f.trees));
    return {
      start: round(s),
      mine: mines.length ? Math.round(near(s, mines)) : null,
      minesClose: own.length,
      nearestExpansion: (() => { const d = mines.map((m) => dist(m, s)).filter((v) => v > OWN_MINE[1] + 300); return d.length ? Math.round(Math.min(...d)) : null; })(),
      nearestCamp: field.length ? Math.round(near(s, field.map((c) => c.centre))) : null,
      nearestTree: f.trees.length ? treeNear : null,
      treesWithin1000: f.trees.filter((t) => dist(t, s) < 1000).length,
      /** The way to the natural (the nearest mine walked to), on foot and in a straight line; null without one. */
      natural: null as { walk: number; straight: number } | null,
    };
  });

  // Gold.
  for (const m of perStart) {
    if (m.mine === null || m.mine > OWN_MINE[1] + 300) add("mine", "error", `The start has no mine of its own. On ladder maps it's 771 to 781 away.`, m.start);
    else if (m.mine < OWN_MINE[0] || m.mine > OWN_MINE[1]) add("mine", "error", `The start's mine is ${m.mine} away. On ladder maps it's 771 to 781, so a town hall sits right beside it.`, m.start);
    if (m.minesClose > 1) add("mine", "warning", `${m.minesClose} mines lie close to this start. One is usual: two hurt Night Elves.`, m.start);
    if (starts.length === 2 && m.nearestExpansion !== null && (m.nearestExpansion < 3000 || m.nearestExpansion > 6500)) add("expansion", "warning", `The nearest expansion is ${m.nearestExpansion} away. Ladder 1v1 maps have 3,800 to 5,800.`, m.start);
  }
  const expansions = mines.filter((m) => near(m, starts) > OWN_MINE[1] + 300);
  if (mines.length < starts.length + 1) add("expansion", "warning", `${mines.length} mines for ${starts.length} starts leaves nowhere to expand. Ladder 1v1 maps have 5 or 6.`);
  for (const m of expansions) if (!field.some((c) => dist(m, c.centre) < GUARD)) add("guard", "warning", "This expansion's mine has no creeps guarding it, so it's free to take.", m);

  // Camps.
  const perPlayer = field.length / starts.length;
  if (perPlayer < 7 || perPlayer > 12) add("camps", "warning", `${field.length} camps for ${starts.length} starts. Ladder 1v1 maps have 9 or 10 for each player.`);
  for (const c of field) {
    const away = near(c.centre, starts), label = `A camp of total level ${c.level}`;
    if (away < NEAREST_CAMP) add("camp distance", "error", `${label} is ${Math.round(away)} from a start. The nearest camp on any ladder map is 1,758, so this one fights the base.`, c.centre);
    if (c.level > 24) add("camp strength", "warning", `${label} is above the 24 of the strongest camps measured.`, c.centre);
    if (away < 2500 && c.strongest >= 6) add("camp strength", "warning", `This camp, ${Math.round(away)} from a start, has a level ${c.strongest} creep. First camps shouldn't.`, c.centre);
    if (!c.creeps.some((u) => u.drops)) add("drops", "warning", `${label} drops nothing, so it isn't worth fighting. Every measured camp drops something.`, c.centre);
    const camped = c.creeps.filter((u) => u.acquisition === -2).length;
    if (isGuard(c) && camped === c.creeps.length) add("camp mode", "warning", "This camp guards a mine but is all on Camp mode, so a player could expand beside it. None of the 23 measured guards is.", c.centre);
    if (!isGuard(c) && camped < c.creeps.length) add("camp mode", "error", `${c.creeps.length - camped} of ${c.creeps.length} creeps here aren't on Camp mode, and the camp guards no mine. All 92 such camps measured are.`, c.centre);
    if (c.creeps.length === 1 && c.level > 4) add("camp strength", "info", "A lone strong creep: measured camps have 2 to 6.", c.centre);
    if (c.creeps.length > MOST_CREEPS) add("camp overlap", "error", `${c.creeps.length} creeps stand together here. Ladder camps have at most ${MOST_CREEPS}, so these are camps run into each other.`, c.centre);
    const spread = Math.max(...c.creeps.map((u) => dist([u.x, u.y], c.centre)));
    if (c.creeps.length <= MOST_CREEPS && spread > CAMP_RADIUS) add("camp overlap", "warning", `This camp spreads ${Math.round(spread)} from its middle. Ladder camps reach at most 364.`, c.centre);
    const crowded = c.creeps.some((a, i) => c.creeps.slice(i + 1).some((b) => dist([a.x, a.y], [b.x, b.y]) < CREEP_GAP));
    if (crowded) add("camp overlap", "error", `Creeps here stand under ${CREEP_GAP} apart, on top of each other. In ladder camps they're at least 100 apart.`, c.centre);
    if (f.widestTo && !isGuard(c)) {
      const way = Math.max(f.widestTo(c.centre[0], c.centre[1]), ...c.creeps.map((u) => f.widestTo!(u.x, u.y)));
      if (way === 0 && hasTransport) add("camp access", "warning", "No way on foot reaches this camp (an island, behind trees, or past a waygate). The map has transport, so check that players can reach it.", c.centre);
      else if (way < 160) add("camp access", "error", `The widest way to this camp is ${way}. On ladder maps it's usually 480 and never under 160: a group can't fight here.`, c.centre);
      else if (way < 224) add("camp access", "warning", `The widest way to this camp is ${way}. On ladder maps it's usually 480.`, c.centre);
    }
  }
  // Camps in the open: the ring round each, as far as it is walled in and how many ways lead in.
  if (f.ringAt) for (const c of field) {
    if (isGuard(c)) continue; // A mine's guards stand where the mine is: out in the clearing.
    const r = f.ringAt(c.centre[0], c.centre[1]), closed = Math.round(r.closed * 100);
    if (r.closed < CAMP_OPEN) add("camp shelter", "warning", `This camp stands in the open: ${closed}% of the ring round it is walled off${r.widest >= 360 ? "" : `, the widest gap ${Math.round(r.widest)}°`}. On ladder maps 42 to 88% is, so a camp is fought from one side and can't be walked round.`, c.centre);
    else if (r.closed < CAMP_SHELTER) add("camp shelter", "warning", `This camp is exposed: ${closed}% of the ring round it is walled off. On ladder maps 42 to 88% is (one of 92 camps has less).`, c.centre);
    else if (r.ways > CAMP_WAYS) add("camp shelter", "warning", `${r.ways} ways lead to this camp. Ladder camps have 1 or 2: a pocket with one mouth.`, c.centre);
  }
  field.forEach((c, i) => {
    for (const o of field.slice(i + 1)) {
      const gap = dist(c.centre, o.centre);
      if (gap < CAMP_GAP) add("camp overlap", "error", `Two camps stand ${Math.round(gap)} apart. On ladder maps the nearest other camp is usually 1,900 away, and never under 1,047, so these wake each other.`, c.centre);
    }
  });

  // Paths.
  // Measured on this grid (every tree and doodad counted; branch tm-units-data, 2026-11-20): the game's 18 two-player
  // melee maps and smoketest_maps' 6 ladder 1v1 maps have 2.3 to 8.4% and 11 to 48 strips (all but one up to 7.1% and
  // 24), the game's and smoketest_maps' maps for 4 and 8 3.1 to 11% and 13 to 54.
  if (f.narrow) {
    const duel = starts.length <= 2;
    const [most, many] = duel ? [9, 30] : [12, 60];
    const usual = duel ? ["2.3 to 8.4%", "11 to 24"] : ["3.1 to 11%", "13 to 54"];
    const kind = duel ? "1v1 maps" : "maps for 4 and 8";
    const wide = f.narrow.percent > most, stray = f.narrow.strips.length > many;
    if (wide) add("narrow path", "warning", `${f.narrow.percent.toFixed(1)}% of the walkable ground is narrow strips. Ladder ${kind} have ${usual[0]}.`);
    if (stray) add("narrow path", "warning", `${f.narrow.strips.length} stray narrow paths. Ladder ${kind} have ${usual[1]}.`);
    for (const s of f.narrow.strips.slice(0, 5)) if (wide || stray) add("narrow path", "info", `A narrow strip of ${s.cells} pathing cells starts near here.`, s.at);
  }

  // Open ground: how much of the map is field instead of ways and clearings.
  if (f.openShare !== undefined && starts.length === 2) {
    const open = Math.round(f.openShare * 1000) / 10;
    if (open > OPEN_GROUND[1]) add("open ground", "warning", `${open}% of the walkable ground is more than 400 from any tree, cliff or water. The game's two-player maps have 10 to 35% (the six ladder maps 10.8 to 26.1%): this map is mostly open field, with little to go round or hold.`);
    else if (open < OPEN_GROUND[0]) add("open ground", "warning", `Only ${open}% of the walkable ground is more than 400 from anything in the way. The game's two-player maps have 10 to 35%: there is little room for armies to fight.`);
  }

  // Lumber.
  const treesPlayable = f.playable ? f.trees.filter((t) => f.playable!(t[0], t[1])).length : null;
  if (treesPlayable !== null && f.trees.length) {
    const border = f.trees.length - treesPlayable;
    if (starts.length === 2 && treesPlayable < TREES_PLAYABLE) add("lumber", "warning", `${treesPlayable.toLocaleString("en-US")} trees stand in the playable area${border ? ` (${border.toLocaleString("en-US")} more in the border, which no one reaches)` : ""}. The game's two-player maps have 809 to 3,194 there (the six ladder maps 1,055 to 1,983).`);
    else if (border > f.trees.length * 0.35) add("lumber", "info", `${border.toLocaleString("en-US")} of the ${f.trees.length.toLocaleString("en-US")} trees stand in the border, outside the playable area: ${treesPlayable.toLocaleString("en-US")} count. On ladder maps 4 to 26% stand there.`);
  }
  for (const m of perStart) {
    if (m.nearestTree === null) continue;
    if (m.nearestTree < TREE_NEAR[0] || m.nearestTree > TREE_NEAR[1]) add("lumber", "warning", `The nearest tree is ${m.nearestTree} from the start. Ladder maps have 547 to 692.`, m.start);
    if (m.treesWithin1000 < TREES_1000[0] || m.treesWithin1000 > TREES_1000[1]) add("lumber", "warning", `${m.treesWithin1000} trees within 1,000 of the start. Ladder maps have 36 to 54.`, m.start);
  }
  if (!f.trees.length) add("lumber", "error", "The map has no trees, so no lumber.");

  // Each start against the others.
  const spread = (values: (number | null)[]) => { const v = values.filter((n): n is number => n !== null); return v.length > 1 ? Math.max(...v) - Math.min(...v) : 0; };
  const compare = (what: string, key: "mine" | "nearestCamp" | "nearestTree" | "nearestExpansion", limit: number) => {
    const gap = spread(perStart.map((m) => m[key]));
    if (gap > limit) {
      const sides = perStart.flatMap((m, i) => (m[key] === null ? [] : [{ i, start: m.start, value: m[key] as number }]));
      const [low, high] = [sides.reduce((a, b) => (b.value < a.value ? b : a)), sides.reduce((a, b) => (b.value > a.value ? b : a))];
      add("balance", "warning", `${what} differs by ${gap} between starts: start ${low.i + 1} at ${low.start.join(", ")} has ${low.value}, start ${high.i + 1} at ${high.start.join(", ")} has ${high.value}.`, undefined, [low, high].map(({ start, value }) => ({ start, value })));
    }
  };
  compare("The own mine's distance", "mine", 20);
  compare("The nearest camp's distance", "nearestCamp", FAIR);
  compare("The nearest tree's distance", "nearestTree", 150);
  compare("The nearest expansion's distance", "nearestExpansion", FAIR);
  if (spread(perStart.map((m) => m.treesWithin1000)) > 15) add("balance", "warning", `Trees near the start differ by ${spread(perStart.map((m) => m.treesWithin1000))} between starts.`);

  // The natural, and the base's own height: what an AI gets wrong by habit.
  if (f.levelAt && f.commonLevel !== undefined) for (const s of starts) {
    const level = f.levelAt(s[0], s[1]);
    if (level > f.commonLevel) add("base height", "warning", `This start is at cliff level ${level}, above the map's usual ${f.commonLevel}. All six ladder maps have it on the usual level.`, s);
  }
  starts.forEach((s, i) => {
    const near = f.routes.filter((r) => r.from === i && r.to && r.length !== undefined).sort((a, b) => (a.length as number) - (b.length as number))[0];
    if (!near?.to || near.length === undefined) return;
    const straight = dist(s, near.to), walk = near.length;
    perStart[i].natural = { walk: Math.round(walk), straight: Math.round(straight) };
    // Team maps (more than two starts) by their own measure: the game's are far less alike than the 1v1 ladder's.
    const team = starts.length > 2;
    const [shortest, longest] = team ? TEAM_NATURAL.warnWalk : [3300, 7000];
    if (walk < shortest || walk > longest) add("natural", "warning", `The natural is ${Math.round(walk)} to walk from the start. ${team ? TEAM_NATURAL.walkText : "Ladder maps have 3,900 to 6,500."}`, near.to);
    if (walk / straight > (team ? TEAM_NATURAL.warnWinding : 1.25)) add("natural", "warning", `The way to the natural winds: ${(walk / straight).toFixed(2)} times the straight line. ${team ? TEAM_NATURAL.windingText : "On ladder maps it's 1.02 to 1.10."}`, near.to);
    if (f.levelAt && f.levelAt(s[0], s[1]) !== f.levelAt(near.to[0], near.to[1])) add("natural", "warning", "The natural is on another cliff level than its base. On all six ladder maps it's the same.", near.to);
    if (starts.length === 2) {
      const enemy = starts[1 - i], toward = Math.atan2(enemy[1] - s[1], enemy[0] - s[0]), to = Math.atan2(near.to[1] - s[1], near.to[0] - s[0]);
      const turn = Math.abs((((to - toward) * 180) / Math.PI + 540) % 360 - 180);
      if (turn > 100) add("natural", "warning", `The natural lies ${Math.round(turn)}° away from the enemy's direction, behind the base. On ladder maps it's 23 to 54°, forward and to the side.`, near.to);
    }
  });

  // Real walking, which straight lines can hide. Each start's ways to the mines, shortest first.
  const walkRoutes = starts.map((_, i) => f.routes.filter((r) => r.from === i && r.length !== undefined).sort((a, b) => (a.length as number) - (b.length as number)));
  for (let k = 0; k < Math.min(...walkRoutes.map((w) => w.length)); k++) {
    const sides = walkRoutes.map((w, i) => ({ i, route: w[k], length: Math.round(w[k].length as number) }));
    const gap = spread(sides.map((x) => x.length));
    if (gap <= WALK_GAP) continue;
    const [low, high] = [sides.reduce((a, b) => (b.length < a.length ? b : a)), sides.reduce((a, b) => (b.length > a.length ? b : a))];
    const side = (x: typeof low) => `start ${x.i + 1} at ${round(starts[x.i]).join(", ")} to the mine at ${x.route.to ? round(x.route.to).join(", ") : "?"}: ${x.length}`;
    add("balance", "warning", `Walking to the ${k === 0 ? "nearest" : "next"} mine differs by ${gap} between starts, though it may look even on the map (${side(low)}; ${side(high)}; check_path with unitSize ${f.unitSize ?? 32} gives each).`, undefined,
      [low, high].map((x) => ({ start: round(starts[x.i]), ...(x.route.to ? { to: round(x.route.to) } : {}), value: x.length, unitSize: f.unitSize ?? 32 })));
  }

  // Routes: who wakes.
  let camped = 0;
  for (const r of f.routes) {
    if (!r.points) { add("route", "error", `${r.name}: ${r.problem ?? "no way through"}.`); continue; }
    for (const c of field) {
      if (r.to && dist(r.to, c.centre) < GUARD) continue; // Going there means going to its guards.
      if (r.points.length && near(c.centre, [r.points[0]]) < 900) continue;
      let wakes = 0, soft = 0, closest = Infinity;
      for (const u of c.creeps) {
        const gap = toPath([u.x, u.y], r.points), sight = u.acquisition > 0 ? u.acquisition : u.acquisition === -2 ? CAMP_SIGHT : f.sight(u.id) ?? 600;
        closest = Math.min(closest, gap);
        if (gap > sight) continue;
        if (u.acquisition === -2) soft++; else wakes++;
      }
      if (wakes) add("aggro", "error", `${r.name} passes ${Math.round(closest)} from a level ${c.level} camp with ${wakes} creep${wakes === 1 ? "" : "s"} not on Camp mode, inside their sight. They'll attack.`, c.centre);
      else if (soft) { camped++; add("aggro", "warning", `${r.name} passes ${Math.round(closest)} from a level ${c.level} camp, within the Camp mode sight (${CAMP_SIGHT}) of ${soft} creep${soft === 1 ? "" : "s"}. They're on Camp mode, which may leave them in place: see accuracy.`, c.centre); }
    }
  }

  // What using a shop does.
  for (const s of shops) {
    const by = field.filter((c) => dist(c.centre, [s.x, s.y]) < f.shopNotify);
    if (by.length) add("shop", "info", `${s.id}: using it alerts ${by.length} camp${by.length === 1 ? "" : "s"} within ${f.shopNotify}. That's how a shop gets guarded.`, [s.x, s.y]);
    else add("shop", "info", `${s.id} has no camp within ${f.shopNotify}, so it's free to use. Ladder maps usually guard shops.`, [s.x, s.y]);
  }

  notes.push(
    `Normal sight comes from the game data, per creep. Camp mode counts as ${CAMP_SIGHT} (a stated value, not read from the game's files), so a route within that of a camped creep is a warning. Ladder maps pass this close too.`,
    "A route inside the sight of creeps not on Camp mode is reported as a sure thing, which holds by day: nearly all creeps sleep at night, though some never do, and wake the others.",
    "Numbers from ladder maps describe six maps, and aren't laws of the game: a warning asks for a reason, not always for a change. Game facts in here come from the game's files.",
    "Camps are judged by levels, Camp mode and distance, not by their creeps' spells, damage or experience. Whether they're fair to fight only a match can show.",
    `One creep that wakes calls others within ${f.callForHelp} (the game's CreepCallForHelp), so a whole camp comes, even though only one saw the unit.`,
    "Routes are the shortest ways on this app's pathing grid, for one size of unit, not the paths the game picks. Players also walk elsewhere; a route passing clear says nothing about the rest of the map.",
    "Widths and narrow strips come from this app's pathing grid, in steps of 64, with every tree and doodad as it stands. A wide way can still be a long detour.",
    "A camp's shelter is how much of the ring 320 to 640 round its middle is blocked, in 24 directions, on this app's pathing grid; a way in is a gap of 30° or more. Mine guards aren't judged by it.",
    "Open ground is the share of walkable cells more than 400 from the nearest blocked one. The tree count for lumber leaves out the border (past the playable area or on Boundary).",
    "Camps are worked out by distance: creeps within 450 of each other count as one, and a camp within 750 of an expansion's mine counts as its guard.",
    "Levels follow the map's saved unit data. Sight ranges of map-made units come from the unit they're based on, so the map's changes to those aren't seen.",
  );
  if (unknown.length) notes.push(`These types' levels weren't found, so they count as 0: ${unknown.join(", ")}.`);
  if (unknownSight.length) notes.push(`These types' sight wasn't found, so they count as 600: ${unknownSight.join(", ")}.`);

  // The map as numbers, and where they fall outside the reference maps' (two-player maps: that is what those are).
  const mean = (v: (number | null)[]) => { const n = v.filter((x): x is number => x !== null); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : NaN; };
  const rings = f.ringAt ? field.filter((c) => !isGuard(c)).map((c) => f.ringAt!(c.centre[0], c.centre[1])) : [];
  const naturals = starts.map((_, i) => f.routes.filter((r) => r.from === i && r.length !== undefined).map((r) => r.length as number).sort((a, b) => a - b)[0] ?? null);
  const between = f.routes.find((r) => r.from === undefined && r.length !== undefined && /^Start 1 to start 2$/.test(r.name))?.length;
  const all: Features = {
    ...(f.openShare !== undefined ? { openGround: f.openShare * 100 } : {}),
    ...(f.walkableCells !== undefined && f.playableCells ? { walkable: (f.walkableCells / f.playableCells) * 100 } : {}),
    ...(f.narrow ? { narrowGround: f.narrow.percent } : {}),
    campsPerPlayer: field.length / starts.length,
    ...(rings.length ? { campShelter: median(rings.map((r) => r.closed)), campShelterLowest: Math.min(...rings.map((r) => r.closed)), campWays: mean(rings.map((r) => r.ways)) } : {}),
    ...(field.length ? { campLevel: median(field.map((c) => c.level)), campLevelHighest: Math.max(...field.map((c) => c.level)) } : {}),
    nearestCamp: mean(perStart.map((m) => m.nearestCamp)),
    nearestExpansion: mean(perStart.map((m) => m.nearestExpansion)),
    naturalWalk: mean(naturals),
    ...(between !== undefined ? { startToStart: between } : {}),
    mines: mines.length,
    ...(treesPlayable !== null ? { treesPlayable } : {}),
    ...(treesPlayable !== null && f.walkableCells ? { treesPer100Walkable: (treesPlayable / f.walkableCells) * 100 } : {}),
  };
  const features: Features = Object.fromEntries(Object.entries(all).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => [k, Math.round(v * 100) / 100]));
  const comparison = f.reference && starts.length === 2 ? { referenceMaps: f.reference.maps, outside: compareFeatures(features, f.reference) } : null;
  if (comparison) notes.push(`The comparison sets this map's numbers beside ${f.reference!.maps} two-player melee maps of the game: "usual" is the span the middle eight in ten lie in, "range" all of them. Outside isn't wrong: it says where this map is unlike them, and asks whether that is meant.`);

  const order = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    errors: findings.filter((x) => x.severity === "error").length,
    warnings: findings.filter((x) => x.severity === "warning").length,
    measures: { starts: perStart, camps: field.length, guards: guards.length, startGuards: camps.length - field.length, mines: mines.length, trees: f.trees.length,
      ...(treesPlayable !== null ? { treesPlayable } : {}),
      ...(f.openShare !== undefined ? { openGround: Math.round(f.openShare * 1000) / 10 } : {}),
      ...(f.ringAt ? { campRings: field.map((c) => { const r = f.ringAt!(c.centre[0], c.centre[1]); return { at: round(c.centre), guard: isGuard(c), closed: Math.round(r.closed * 100) / 100, ways: r.ways, widest: r.widest }; }) } : {}),
      campedRoutePasses: camped,
      ...(f.narrow ? { narrow: { percent: Math.round(f.narrow.percent * 10) / 10, strips: f.narrow.strips.length } } : {}) },
    features,
    ...(comparison ? { comparison } : {}),
    findings,
    accuracy: notes,
  };
}
