// Tech tree: which object needs which. Pure: the caller hands in the objects (units, buildings, heroes, upgrades and,
// when asked for, items and abilities) as `TechObject`s read from the object data; `buildTechGraph` picks the part to
// show, adds the edges and finds problems, `layoutTechGraph` puts the nodes in layers by requirement depth.
//
// Every edge points the way things come into being: from the required object, the builder, the trainer, the building
// that researches or sells it, or the unit it upgrades, to the thing made available.

export type TechKind = "unit" | "building" | "hero" | "upgrade" | "item" | "ability";
export type EdgeKind = "builds" | "trains" | "researches" | "upgrades" | "requires" | "sells" | "has" | "summons" | "morphs" | "trigger" | "either";

/** What the legend says for each edge kind. */
export const EDGE_LABELS: Record<EdgeKind, string> = {
  builds: "builds", trains: "trains", researches: "researches", upgrades: "upgrades to", requires: "requires", sells: "sells", has: "has ability",
  summons: "summons", morphs: "morphs into", trigger: "made by trigger", either: "or equivalent",
};
export const EDGE_KINDS = Object.keys(EDGE_LABELS) as EdgeKind[];

export interface TechRequirement {
  id: string;
  /** The level or amount needed of the required object (an upgrade's level, a building's count), where the data has one. */
  level?: number;
  /** The tier of the object (a hero's first, second, third; an upgrade's level) this requirement is for; absent: it is the only one. */
  tier?: number;
}

/** What an ability makes: a unit it summons, spawns or creates, or one a unit turns into. */
export interface TechMake { id: string; kind: "summons" | "morphs" }

/** What an ability's unit-type data field means, from its label ("Summoned Unit Type", "Alternate Form Unit", "Allowed
 *  Unit Type"): `summons` (makes the unit), `morphs` (a unit turns into it) or null (names a unit without making it:
 *  one allowed, required, preserved, lured or counted, a corpse, a partner). */
export function makeKindOf(label: string): TechMake["kind"] | null {
  const l = label.toLowerCase();
  if (/allowed|required|corpse|preserve|lure|limit check|partner|destructible/.test(l)) return null;
  if (/morph|alternate|normal form|conver|resulting|new unit/.test(l)) return "morphs";
  return "summons";
}

/** The requirement lists of an object's tiers (index 0 is tier 1) as requirements; a tier is named only when the object
 *  has requirements in a later one (or `always`: an upgrade's levels). `amounts[i]` pairs with `ids[i]`. */
export function tieredRequirements(tiers: readonly { ids: readonly string[]; amounts?: readonly (number | undefined)[] }[], always = false): TechRequirement[] {
  const named = always || tiers.some((t, i) => i > 0 && t.ids.length > 0);
  const out: TechRequirement[] = [];
  tiers.forEach((t, i) => t.ids.forEach((id, j) => {
    const r: TechRequirement = { id };
    const amount = t.amounts?.[j];
    if (amount !== undefined) r.level = amount;
    if (named) r.tier = i + 1;
    out.push(r);
  }));
  return out;
}

/** One object as the tech tree reads it. The lists hold object ids. */
export interface TechObject {
  id: string;
  kind: TechKind;
  name: string;
  /** "human", "orc", "undead", "nightelf", "creeps", …; empty when the object has none. */
  race: string;
  /** Made by the map (an id of its own); `changed`: a game object the map changes. */
  custom: boolean;
  changed: boolean;
  gold?: number; lumber?: number; time?: number; foodUsed?: number; foodMade?: number;
  requires?: TechRequirement[];
  /** An ability's units. */
  makes?: TechMake[];
  builds?: string[]; trains?: string[]; researches?: string[]; upgradesTo?: string[]; sells?: string[]; sellsItems?: string[]; abilities?: string[];
}

export type TechScope =
  | { kind: "race"; race: string }
  | { kind: "custom" }
  | { kind: "object"; id: string };

export interface TechOptions {
  scope: TechScope;
  /** For an object: how many steps to follow what it needs and what it enables (default 3). */
  depth?: number;
  /** Abilities of the units and items sold become nodes (the objects must be in the list). */
  abilities?: boolean;
  items?: boolean;
  /** Ids of custom units that are placed on the map or named by a trigger; without it nobody can tell, and no unit is called an orphan. */
  placed?: ReadonlySet<string>;
  /** The ids a trigger or script names (a subset of what is placed or named: which of them the map script makes). They get a "made by trigger" edge when abilities are shown. */
  scripted?: ReadonlySet<string>;
  /** For a requirement id (a real object or a stand-in such as a "town hall" tier): the ids that count as it (the game's DependencyOr). */
  equivalents?: ReadonlyMap<string, readonly string[]>;
}

export interface TechNode {
  id: string;
  kind: TechKind | "missing" | "any" | "trigger";
  name: string;
  custom: boolean;
  changed: boolean;
  gold?: number; lumber?: number; time?: number; foodUsed?: number; foodMade?: number;
  /** Set by `layoutTechGraph`. */
  layer: number;
  x: number;
  y: number;
  /** In a finding. */
  problem: boolean;
  /** An "any of" node: the ids that count for it. */
  members?: string[];
}

export interface TechEdge { from: string; to: string; kind: EdgeKind; level?: number; tier?: number }

/** The node standing for what the map's triggers and scripts make, and the id prefix of an "any of" node. */
export const TRIGGER_NODE = "map:triggers";
export const anyId = (id: string) => `any:${id}`;

export type FindingKind = "missing" | "cycle" | "orphan";
export interface TechFinding { kind: FindingKind; message: string; nodes: string[] }

export interface TechGraph { nodes: TechNode[]; edges: TechEdge[]; findings: TechFinding[]; layers: number }

const BLANK = new Set(["", "_", "-"]);
/** The ids in a list; blanks dropped, each once. */
const idsOf = (l: readonly string[] | undefined) => [...new Set((l ?? []).map((s) => s.trim()).filter((s) => !BLANK.has(s)))];

/** Every edge of the objects. An id naming no object is `missing` (listed, with who names it). Items and abilities are
 *  left out, and not looked for, unless asked for. */
function edgesOf(objects: ReadonlyMap<string, TechObject>, opts: { abilities: boolean; items: boolean; scripted?: ReadonlySet<string>; equivalents?: ReadonlyMap<string, readonly string[]> }) {
  const edges: TechEdge[] = [];
  /** `owner`: the object whose list names `id`. */
  const missing: { owner: string; id: string; kind: EdgeKind }[] = [];
  /** The "any of" nodes: id → what they are for. */
  const groups = new Map<string, string>();
  const add = (from: string, to: string, kind: EdgeKind, level?: number, tier?: number) => {
    const owner = kind === "requires" ? to : from, named = kind === "requires" ? from : to;
    if (!objects.has(named)) missing.push({ owner, id: named, kind });
    const e: TechEdge = { from, to, kind };
    if (level !== undefined) e.level = level;
    if (tier !== undefined) e.tier = tier;
    edges.push(e);
  };
  for (const o of objects.values()) {
    for (const r of o.requires ?? []) {
      const id = r.id.trim();
      if (BLANK.has(id)) continue;
      // Where the game counts others as this requirement, one "any of" node takes the place of it: they all point to it,
      // and it points to whoever requires it (once for each requirer, not once for each of the equivalents).
      const alts = idsOf(opts.equivalents?.get(id) as string[] | undefined).filter((a) => a !== id && objects.has(a));
      if (alts.length) {
        const group = anyId(id);
        if (!groups.has(group)) {
          groups.set(group, id);
          for (const a of objects.has(id) ? [id, ...alts] : alts) edges.push({ from: a, to: group, kind: "either" });
        }
        const e: TechEdge = { from: group, to: o.id, kind: "requires" };
        if (r.level !== undefined) e.level = r.level;
        if (r.tier !== undefined) e.tier = r.tier;
        edges.push(e);
        continue;
      }
      add(id, o.id, "requires", r.level, r.tier);
    }
    if (opts.abilities) for (const m of o.makes ?? []) if (objects.has(m.id)) edges.push({ from: o.id, to: m.id, kind: m.kind });
    if (opts.abilities && opts.scripted && o.kind !== "ability" && opts.scripted.has(o.id)) edges.push({ from: TRIGGER_NODE, to: o.id, kind: "trigger" });
    for (const id of idsOf(o.builds)) add(o.id, id, "builds");
    for (const id of idsOf(o.trains)) add(o.id, id, "trains");
    for (const id of idsOf(o.researches)) add(o.id, id, "researches");
    for (const id of idsOf(o.upgradesTo)) add(o.id, id, "upgrades");
    for (const id of idsOf(o.sells)) add(o.id, id, "sells");
    if (opts.items) for (const id of idsOf(o.sellsItems)) add(o.id, id, "sells");
    if (opts.abilities) for (const id of idsOf(o.abilities)) add(o.id, id, "has");
  }
  return { edges, missing, groups };
}

/** The groups of objects that require each other round (a requirement of itself too): strongly connected parts of the
 *  requirement edges. */
export function requirementCycles(edges: readonly TechEdge[]): string[][] {
  const out = new Map<string, string[]>();
  for (const e of edges) if (e.kind === "requires") { if (!out.has(e.from)) out.set(e.from, []); out.get(e.from)!.push(e.to); }
  // Tarjan, without recursion (a long chain must not overflow the stack).
  const index = new Map<string, number>(), low = new Map<string, number>(), onStack = new Set<string>(), stack: string[] = [], result: string[][] = [];
  let counter = 0;
  for (const start of [...out.keys()].sort()) {
    if (index.has(start)) continue;
    const work: { v: string; i: number }[] = [{ v: start, i: 0 }];
    index.set(start, counter); low.set(start, counter++); stack.push(start); onStack.add(start);
    while (work.length) {
      const top = work[work.length - 1];
      const next = out.get(top.v) ?? [];
      if (top.i < next.length) {
        const w = next[top.i++];
        if (!index.has(w)) {
          index.set(w, counter); low.set(w, counter++); stack.push(w); onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1].v; low.set(p, Math.min(low.get(p)!, low.get(top.v)!)); }
        if (low.get(top.v) === index.get(top.v)) {
          const group: string[] = [];
          let w: string;
          do { w = stack.pop()!; onStack.delete(w); group.push(w); } while (w !== top.v);
          if (group.length > 1 || (out.get(group[0]) ?? []).includes(group[0])) result.push(group.sort());
        }
      }
    }
  }
  return result.sort((a, b) => a[0].localeCompare(b[0]));
}

/** What `id` needs (`up`: what must exist before it can be made) or enables (what it makes available), `depth` steps
 *  along the edges; the ids reached, not the start. */
export function reach(edges: readonly TechEdge[], id: string, up: boolean, depth: number): Set<string> {
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const [a, b] = up ? [e.to, e.from] : [e.from, e.to];
    if (!next.has(a)) next.set(a, []);
    next.get(a)!.push(b);
  }
  const seen = new Set<string>([id]);
  let frontier = [id];
  for (let d = 0; d < depth && frontier.length; d++) {
    const grown: string[] = [];
    for (const v of frontier) for (const w of next.get(v) ?? []) if (!seen.has(w)) { seen.add(w); grown.push(w); }
    frontier = grown;
  }
  seen.delete(id);
  return seen;
}

/** The part of the objects a scope shows, with its edges, the layer of each node and what looks wrong. Positions come
 *  from `layoutTechGraph` (this calls it). */
export function buildTechGraph(list: readonly TechObject[], opts: TechOptions): TechGraph {
  const objects = new Map<string, TechObject>();
  for (const o of list) objects.set(o.id, o);
  const withItems = opts.items === true, withAbilities = opts.abilities === true;
  const { edges: all, missing, groups } = edgesOf(objects, { abilities: withAbilities, items: withItems, scripted: opts.scripted, equivalents: opts.equivalents });
  const visible = (o: TechObject) => (o.kind !== "item" || withItems) && (o.kind !== "ability" || withAbilities);

  // The ids shown.
  const findings0: string[] = [];
  const shown = new Set<string>();
  const scope = opts.scope;
  const cores = new Set<string>();
  if (scope.kind === "race") {
    const race = scope.race.toLowerCase();
    for (const o of objects.values()) if (o.race.toLowerCase() === race && o.kind !== "item" && o.kind !== "ability") { cores.add(o.id); shown.add(o.id); }
  } else if (scope.kind === "custom") {
    for (const o of objects.values()) if ((o.custom || o.changed) && visible(o)) { cores.add(o.id); shown.add(o.id); }
    // What they touch directly, to see where they fit in.
    for (const e of all) { if (cores.has(e.from)) shown.add(e.to); if (cores.has(e.to)) shown.add(e.from); }
  } else {
    const depth = Math.max(1, Math.floor(opts.depth ?? 3));
    // Missing: the object asked for may not exist; it is shown as a missing node.
    shown.add(scope.id); cores.add(scope.id);
    if (!objects.has(scope.id)) findings0.push(`${scope.id} doesn't exist.`);
    for (const id of reach(all, scope.id, true, depth)) shown.add(id);
    for (const id of reach(all, scope.id, false, depth)) shown.add(id);
  }
  // Items and abilities belong to what has or sells them.
  if (scope.kind !== "object") {
    for (const e of all) {
      if ((e.kind === "has" || (e.kind === "sells" && objects.get(e.to)?.kind === "item")) && cores.has(e.from)) shown.add(e.to);
    }
  }

  // What makes a shown unit (an ability's summons and morphs) is shown with it when abilities are; so are the "any of"
  // nodes of what a shown object requires, and the node of the triggers.
  if (scope.kind !== "object" && withAbilities) {
    for (const e of all) if ((e.kind === "summons" || e.kind === "morphs") && cores.has(e.to)) shown.add(e.from);
  }
  for (const e of all) {
    if (e.kind === "requires" && groups.has(e.from) && shown.has(e.to)) shown.add(e.from);
    if (e.kind === "trigger" && shown.has(e.to)) shown.add(e.from);
  }
  const edges = all.filter((e) => shown.has(e.from) && shown.has(e.to));
  const nodes: TechNode[] = [];
  for (const id of [...shown].sort()) {
    const equal = groups.get(id);
    if (equal !== undefined) {
      const named = objects.get(equal);
      const members = all.filter((e) => e.kind === "either" && e.to === id).map((e) => e.from).sort();
      nodes.push({ id, kind: "any", name: named ? `${named.name || equal} or equivalent` : `${equal}: any of`, custom: false, changed: false, layer: 0, x: 0, y: 0, problem: false, members });
      continue;
    }
    if (id === TRIGGER_NODE) { nodes.push({ id, kind: "trigger", name: "Triggers and scripts", custom: false, changed: false, layer: 0, x: 0, y: 0, problem: false }); continue; }
    const o = objects.get(id);
    if (!o) { nodes.push({ id, kind: "missing", name: id, custom: false, changed: false, layer: 0, x: 0, y: 0, problem: true }); continue; }
    nodes.push({
      id, kind: o.kind, name: o.name || id, custom: o.custom, changed: o.changed,
      gold: o.gold, lumber: o.lumber, time: o.time, foodUsed: o.foodUsed, foodMade: o.foodMade,
      layer: 0, x: 0, y: 0, problem: false,
    });
  }
  const nodeOf = new Map(nodes.map((n) => [n.id, n]));
  const findings: TechFinding[] = [];
  const flag = (kind: FindingKind, message: string, ids: string[]) => {
    findings.push({ kind, message, nodes: ids });
    for (const id of ids) { const n = nodeOf.get(id); if (n) n.problem = true; }
  };
  const label = (id: string) => { const o = objects.get(id); return o ? `${o.name || id} (${id})` : id; };

  for (const m of findings0) flag("missing", m, [scope.kind === "object" ? scope.id : ""]);
  // A requirement (or another list) naming something that doesn't exist.
  const seenMissing = new Set<string>();
  for (const m of missing) {
    if (!shown.has(m.owner) || seenMissing.has(`${m.owner}|${m.id}|${m.kind}`)) continue;
    seenMissing.add(`${m.owner}|${m.id}|${m.kind}`);
    if (!nodeOf.has(m.id)) nodeOf.set(m.id, nodes[nodes.push({ id: m.id, kind: "missing", name: m.id, custom: false, changed: false, layer: 0, x: 0, y: 0, problem: true }) - 1]);
    const [from, to] = m.kind === "requires" ? [m.id, m.owner] : [m.owner, m.id];
    for (const e of all) if (e.from === from && e.to === to && e.kind === m.kind && !edges.includes(e)) edges.push(e);
    flag("missing", `${label(m.owner)} ${m.kind === "requires" ? "requires" : EDGE_LABELS[m.kind]} ${m.id}, which doesn't exist.`, [m.owner, m.id]);
  }
  // A requirement from itself round to itself.
  for (const group of requirementCycles(all)) {
    if (!group.some((id) => shown.has(id))) continue;
    flag("cycle", `Requirement cycle: ${group.map(label).join(" → ")} → ${label(group[0])}. None of them can ever be made.`, group);
  }
  // A custom unit or building nothing makes available.
  const made = new Set<string>();
  for (const e of all) if (e.kind === "builds" || e.kind === "trains" || e.kind === "sells" || e.kind === "upgrades") made.add(e.to);
  // An ability's summons, morphs and spawns count whether or not abilities are shown.
  for (const o of objects.values()) for (const m of o.makes ?? []) made.add(m.id);
  for (const o of objects.values()) {
    if (!opts.placed || !o.custom || !shown.has(o.id) || (o.kind !== "unit" && o.kind !== "building" && o.kind !== "hero")) continue;
    if (made.has(o.id) || opts.placed.has(o.id) || opts.scripted?.has(o.id)) continue;
    flag("orphan", `${label(o.id)} is custom and nothing trains, builds, summons or places it, and no trigger names it.`, [o.id]);
  }

  const graph: TechGraph = { nodes, edges, findings, layers: 0 };
  layoutTechGraph(graph);
  return graph;
}

/** Node size and the gaps of the layout, in pixels. */
export const NODE_W = 176, NODE_H = 48, GAP_X = 70, GAP_Y = 18;

/** Layers by requirement depth and a place for every node: a node sits one layer after what it requires, what trains,
 *  researches, sells or upgrades into it (a worker's `builds` doesn't count: it would put a town hall after its own
 *  peasant). A cycle's last edge is left out. Within a layer the nodes are ordered by the average place of their
 *  neighbours. Sets `layer`, `x`, `y` of the nodes and `layers`. */
export function layoutTechGraph(g: TechGraph): void {
  const ids = g.nodes.map((n) => n.id).sort();
  const known = new Set(ids);
  const giving = g.edges.filter((e) => e.kind !== "builds" && e.from !== e.to && known.has(e.from) && known.has(e.to));
  const out = new Map<string, string[]>();
  for (const e of giving) { if (!out.has(e.from)) out.set(e.from, []); out.get(e.from)!.push(e.to); }
  for (const l of out.values()) l.sort();

  // Depth-first from the ids that nothing gives, then the rest: an edge to a node on the path is a cycle's, dropped.
  const hasIn = new Set(giving.map((e) => e.to));
  const order = [...ids.filter((id) => !hasIn.has(id)), ...ids.filter((id) => hasIn.has(id))];
  const state = new Map<string, 1 | 2>();
  const kept = new Map<string, string[]>();
  for (const root of order) {
    if (state.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    state.set(root, 1); kept.set(root, []);
    while (work.length) {
      const top = work[work.length - 1];
      const next = out.get(top.v) ?? [];
      if (top.i >= next.length) { state.set(top.v, 2); work.pop(); continue; }
      const w = next[top.i++];
      if (state.get(w) === 1) continue;
      kept.get(top.v)!.push(w);
      if (!state.has(w)) { state.set(w, 1); kept.set(w, []); work.push({ v: w, i: 0 }); }
    }
  }
  // Longest path over the acyclic edges, in topological order.
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const l of kept.values()) for (const w of l) indeg.set(w, indeg.get(w)! + 1);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => indeg.get(id) === 0);
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi];
    for (const w of kept.get(v) ?? []) {
      layer.set(w, Math.max(layer.get(w)!, layer.get(v)! + 1));
      indeg.set(w, indeg.get(w)! - 1);
      if (indeg.get(w) === 0) queue.push(w);
    }
  }

  const layers: string[][] = [];
  for (const id of ids) { const l = layer.get(id)!; (layers[l] ??= []).push(id); }
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];
  const neighbours = new Map<string, string[]>();
  for (const e of g.edges) {
    if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) continue;
    (neighbours.get(e.from) ?? neighbours.set(e.from, []).get(e.from)!).push(e.to);
    (neighbours.get(e.to) ?? neighbours.set(e.to, []).get(e.to)!).push(e.from);
  }
  const pos = new Map<string, number>();
  const place = () => layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  place();
  const sweep = (l: string[]) => {
    const bary = new Map(l.map((id) => {
      const ns = (neighbours.get(id) ?? []).filter((n) => layer.get(n) !== layer.get(id));
      return [id, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : pos.get(id)!] as const;
    }));
    l.sort((a, b) => bary.get(a)! - bary.get(b)! || a.localeCompare(b));
    l.forEach((id, i) => pos.set(id, i));
  };
  for (let round = 0; round < 3; round++) { layers.forEach(sweep); [...layers].reverse().forEach(sweep); }

  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  layers.forEach((l, li) => l.forEach((id, i) => {
    const n = byId.get(id)!;
    n.layer = li; n.x = li * (NODE_W + GAP_X); n.y = i * (NODE_H + GAP_Y);
  }));
  g.layers = layers.length;
}
