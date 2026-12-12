import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTechGraph, layoutTechGraph, makeKindOf, requirementCycles, reach, tieredRequirements, NODE_H, NODE_W, type TechEdge, type TechObject } from "./techtree";

// Made-up objects: a hall that trains workers and upgrades, workers that build, a barracks that needs the hall and
// trains soldiers, who need an upgrade researched at a smithy.
const o = (id: string, kind: TechObject["kind"], extra: Partial<TechObject> = {}): TechObject => ({ id, kind, name: `N-${id}`, race: "human", custom: false, changed: false, ...extra });
const base = (): TechObject[] => [
  o("hall", "building", { trains: ["wrk"], upgradesTo: ["keep"], gold: 300, lumber: 100, time: 60, foodMade: 8 }),
  o("keep", "building", { requires: [{ id: "hall" }], sells: ["merc"], sellsItems: ["pot"], abilities: ["Aaaa"] }),
  o("wrk", "unit", { builds: ["hall", "rax", "smith"], foodUsed: 1 }),
  o("rax", "building", { requires: [{ id: "hall" }], trains: ["sol"] }),
  o("smith", "building", { researches: ["UP1"] }),
  o("UP1", "upgrade", { requires: [{ id: "keep", level: 1 }] }),
  o("sol", "unit", { requires: [{ id: "UP1", level: 2 }] }),
  o("merc", "unit", { race: "creeps" }),
  o("pot", "item", { race: "" }),
  o("Aaaa", "ability", { race: "" }),
  o("elf", "unit", { race: "nightelf" }),
];
const kinds = (edges: TechEdge[]) => new Set(edges.map((e) => `${e.from}>${e.to}:${e.kind}`));

test("a race graph has each kind of edge between its objects", () => {
  const g = buildTechGraph(base(), { scope: { kind: "race", race: "human" } });
  const k = kinds(g.edges);
  for (const e of ["hall>wrk:trains", "hall>keep:upgrades", "wrk>rax:builds", "hall>rax:requires", "smith>UP1:researches", "UP1>sol:requires"]) assert.ok(k.has(e), e);
  assert.equal(g.edges.find((e) => e.from === "UP1" && e.to === "sol")?.level, 2);
  assert.equal(g.edges.find((e) => e.from === "hall" && e.to === "rax")?.level, undefined);
  assert.ok(!g.nodes.some((n) => n.id === "elf" || n.id === "merc"), "other races are left out");
  assert.ok(!g.nodes.some((n) => n.id === "pot" || n.id === "Aaaa"), "items and abilities only when asked");
  assert.deepEqual(g.findings, []);
});

test("sells and has edges appear with the toggles", () => {
  const g = buildTechGraph(base(), { scope: { kind: "race", race: "human" }, items: true, abilities: true });
  const k = kinds(g.edges);
  assert.ok(k.has("keep>pot:sells") && k.has("keep>Aaaa:has"));
  assert.ok(g.nodes.some((n) => n.id === "pot"));
  const only = buildTechGraph(base(), { scope: { kind: "race", race: "human" }, items: true });
  assert.ok(!only.nodes.some((n) => n.id === "Aaaa"));
  // A unit sold is an edge of its own, to a unit of another race that is not in the race but is shown for it.
  const sold = buildTechGraph(base(), { scope: { kind: "object", id: "keep" }, depth: 1 });
  assert.ok(kinds(sold.edges).has("keep>merc:sells"));
});

test("an object's graph holds what it needs, transitively, and what it enables, to the depth", () => {
  const list = base();
  const g = buildTechGraph(list, { scope: { kind: "object", id: "sol" }, depth: 10 });
  const ids = new Set(g.nodes.map((n) => n.id));
  // sol needs UP1 (needs keep (needs hall (trains wrk (builds smith, researching UP1)))).
  for (const id of ["sol", "UP1", "keep", "hall", "smith", "rax", "wrk"]) assert.ok(ids.has(id), id);
  const shallow = buildTechGraph(list, { scope: { kind: "object", id: "sol" }, depth: 1 });
  assert.deepEqual(new Set(shallow.nodes.map((n) => n.id)), new Set(["sol", "UP1", "rax"]));
  const enables = buildTechGraph(list, { scope: { kind: "object", id: "UP1" }, depth: 1 });
  assert.ok(enables.nodes.some((n) => n.id === "sol") && enables.nodes.some((n) => n.id === "smith") && !enables.nodes.some((n) => n.id === "hall"));
  assert.deepEqual([...reach(g.edges, "sol", true, 1)].sort(), ["UP1", "rax"]);
});

test("a requirement naming nothing is a finding with a missing node", () => {
  const list = base();
  list.push(o("tower", "building", { requires: [{ id: "ghost" }, { id: "hall" }] }));
  const g = buildTechGraph(list, { scope: { kind: "race", race: "human" } });
  const f = g.findings.filter((x) => x.kind === "missing");
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].nodes.sort(), ["ghost", "tower"]);
  assert.equal(g.nodes.find((n) => n.id === "ghost")?.kind, "missing");
  assert.ok(kinds(g.edges).has("ghost>tower:requires"));
  assert.ok(g.nodes.find((n) => n.id === "tower")!.problem);
  // A missing trained unit too.
  list.push(o("camp", "building", { trains: ["nope"] }));
  assert.equal(buildTechGraph(list, { scope: { kind: "race", race: "human" } }).findings.filter((x) => x.kind === "missing").length, 2);
  // Blank entries of a list are no objects.
  list.push(o("odd", "building", { trains: ["_", "", "-"], requires: [{ id: "-" }] }));
  assert.equal(buildTechGraph(list, { scope: { kind: "race", race: "human" } }).findings.filter((x) => x.kind === "missing").length, 2);
  assert.equal(buildTechGraph(list, { scope: { kind: "object", id: "nothing" } }).findings.length, 1);
});

test("a requirement cycle is found, a chain is not", () => {
  const list = [o("a", "unit", { requires: [{ id: "b" }] }), o("b", "unit", { requires: [{ id: "c" }] }), o("c", "unit", { requires: [{ id: "a" }] }), o("d", "unit", { requires: [{ id: "a" }] }), o("self", "unit", { requires: [{ id: "self" }] })];
  const g = buildTechGraph(list, { scope: { kind: "race", race: "human" } });
  const cycles = g.findings.filter((f) => f.kind === "cycle").map((f) => f.nodes);
  assert.deepEqual(cycles, [["a", "b", "c"], ["self"]]);
  assert.ok(!g.nodes.find((n) => n.id === "d")!.problem);
  assert.deepEqual(requirementCycles(g.edges), [["a", "b", "c"], ["self"]]);
  // Layout still gives every node a layer.
  assert.equal(new Set(g.nodes.map((n) => `${n.x},${n.y}`)).size, g.nodes.length);
  // A worker that builds its own town hall is no cycle.
  assert.deepEqual(buildTechGraph(base(), { scope: { kind: "race", race: "human" } }).findings, []);
});

test("a custom unit nothing trains, builds or places is an orphan", () => {
  const list = [...base(), o("u001", "unit", { custom: true }), o("u002", "unit", { custom: true }), o("u003", "unit", { custom: true }), o("u004", "hero", { custom: true }), o("rax2", "building", { custom: true, trains: ["u002"] })];
  list.push(o("u005", "unit", { changed: true }));
  const g = buildTechGraph(list, { scope: { kind: "custom" }, placed: new Set(["u003"]) });
  const orphans = g.findings.filter((f) => f.kind === "orphan").map((f) => f.nodes[0]).sort();
  assert.deepEqual(orphans, ["rax2", "u001", "u004"]);
  assert.ok(g.nodes.find((n) => n.id === "u002")!.custom);
  assert.ok(g.nodes.find((n) => n.id === "u005")!.changed);
  // A standard unit is no orphan; a custom one trained from a standard building isn't one either.
  const trained = buildTechGraph([...list, o("hall2", "building", { trains: ["u001"] })], { scope: { kind: "custom" }, placed: new Set() });
  assert.ok(!trained.findings.some((f) => f.kind === "orphan" && f.nodes[0] === "u001"));
  assert.ok(!g.findings.some((f) => f.nodes.includes("hall")));
  // Without the placed ids nobody can tell: no orphans.
  assert.deepEqual(buildTechGraph(list, { scope: { kind: "custom" } }).findings, []);
});

test("layers follow requirements, nodes never share a spot", () => {
  const g = buildTechGraph(base(), { scope: { kind: "race", race: "human" } });
  const layer = (id: string) => g.nodes.find((n) => n.id === id)!.layer;
  assert.equal(layer("hall"), 0);
  assert.ok(layer("keep") > layer("hall") && layer("rax") > layer("hall"));
  assert.ok(layer("UP1") > layer("keep") && layer("UP1") > layer("smith"));
  assert.ok(layer("sol") > layer("UP1") && layer("sol") > layer("rax"));
  assert.equal(g.layers, Math.max(...g.nodes.map((n) => n.layer)) + 1);
  for (const e of g.edges) if (e.kind !== "builds") assert.ok(layer(e.to) > layer(e.from), `${e.from}>${e.to}`);
  assert.equal(new Set(g.nodes.map((n) => `${n.x},${n.y}`)).size, g.nodes.length);
  assert.ok(g.nodes.every((a) => g.nodes.every((b) => a === b || Math.abs(a.x - b.x) >= NODE_W || Math.abs(a.y - b.y) >= NODE_H)), "no two boxes overlap");
});

test("a big graph keeps its nodes apart and the layout is the same every time", () => {
  const list: TechObject[] = [];
  for (let i = 0; i < 60; i++) list.push(o(`n${i}`, "unit", { requires: i ? [{ id: `n${Math.floor(i / 3)}` }, { id: `n${i - 1}` }] : [] }));
  const a = buildTechGraph(list, { scope: { kind: "race", race: "human" } });
  const b = buildTechGraph([...list].reverse(), { scope: { kind: "race", race: "human" } });
  assert.deepEqual(a.nodes.map((n) => [n.id, n.x, n.y]), b.nodes.map((n) => [n.id, n.x, n.y]));
  assert.equal(new Set(a.nodes.map((n) => `${n.x},${n.y}`)).size, 60);
  layoutTechGraph(a);
  assert.equal(new Set(a.nodes.map((n) => `${n.x},${n.y}`)).size, 60);
});

test("tieredRequirements names a tier only where an object has later ones, an upgrade's every level", () => {
  assert.deepEqual(tieredRequirements([{ ids: ["a"], amounts: [2] }]), [{ id: "a", level: 2 }]);
  assert.deepEqual(tieredRequirements([{ ids: [] }, { ids: ["k"] }, { ids: ["c", "d"] }]), [{ id: "k", tier: 2 }, { id: "c", tier: 3 }, { id: "d", tier: 3 }]);
  assert.deepEqual(tieredRequirements([{ ids: ["a"] }], true), [{ id: "a", tier: 1 }]);
});

test("requirements of later tiers and of an upgrade's levels are edges of their own", () => {
  const list = [
    ...base(),
    // A hero whose second and third come with a keep and a castle.
    o("hero", "hero", { requires: tieredRequirements([{ ids: [] }, { ids: ["keep"] }, { ids: ["cast"] }]) }),
    o("cast", "building", { requires: [{ id: "keep" }] }),
    // An upgrade with three levels: its second needs the keep, its third the castle (and the barracks again).
    o("UP3", "upgrade", { requires: tieredRequirements([{ ids: [] }, { ids: ["keep"] }, { ids: ["cast", "rax"] }], true) }),
  ];
  const g = buildTechGraph(list, { scope: { kind: "race", race: "human" } });
  const req = (to: string) => g.edges.filter((e) => e.kind === "requires" && e.to === to).map((e) => `${e.from}:${e.tier}`).sort();
  assert.deepEqual(req("hero"), ["cast:3", "keep:2"]);
  assert.deepEqual(req("UP3"), ["cast:3", "keep:2", "rax:3"]);
  // The same requirement at every level is one edge for each.
  const three = buildTechGraph([...base(), o("UP4", "upgrade", { requires: tieredRequirements([{ ids: ["keep"] }, { ids: ["keep"] }, { ids: ["keep"] }], true) })], { scope: { kind: "race", race: "human" } });
  assert.equal(three.edges.filter((e) => e.kind === "requires" && e.to === "UP4").length, 3);
  assert.deepEqual(three.edges.filter((e) => e.to === "UP4").map((e) => e.tier), [1, 2, 3]);
  // A tier's missing id and a cycle through a later tier are still found.
  const bad = buildTechGraph([...list, o("lost", "unit", { requires: [{ id: "ghost", tier: 2 }] }), o("p", "unit", { requires: [{ id: "q", tier: 1 }] }), o("q", "unit", { requires: [{ id: "p", tier: 2 }] })], { scope: { kind: "race", race: "human" } });
  assert.ok(bad.findings.some((f) => f.kind === "missing" && f.nodes.includes("ghost")));
  assert.deepEqual(bad.findings.filter((f) => f.kind === "cycle").map((f) => f.nodes), [["p", "q"]]);
});

test("equivalents give one 'any of' node for a requirement, listing who counts", () => {
  const list = [
    o("htow", "building"), o("hkee", "building", { requires: [{ id: "htow" }] }),
    o("a", "unit", { requires: [{ id: "TWN2" }] }), o("b", "unit", { requires: [{ id: "TWN2" }, { id: "htow" }] }),
    o("tank", "unit", { requires: [{ id: "htow" }] }),
  ];
  const equivalents = new Map([["TWN2", ["hkee", "gone", "TWN2"]], ["htow", ["hkee"]]]);
  const g = buildTechGraph(list, { scope: { kind: "race", race: "human" }, equivalents });
  const group = g.nodes.find((n) => n.id === "any:TWN2")!;
  assert.equal(group.kind, "any");
  assert.deepEqual(group.members, ["hkee"]);
  // One node, an edge from each equivalent and one to each requirer; the stand-in is not missing, the unknown equivalent no finding.
  assert.deepEqual(g.edges.filter((e) => e.to === "any:TWN2").map((e) => `${e.from}:${e.kind}`), ["hkee:either"]);
  assert.deepEqual(g.edges.filter((e) => e.from === "any:TWN2").map((e) => e.to).sort(), ["a", "b"]);
  assert.deepEqual(g.findings, []);
  // A real object with an equivalent: the node holds it too; the requirer of it goes through the node.
  const real = g.nodes.find((n) => n.id === "any:htow")!;
  assert.deepEqual(real.members, ["hkee", "htow"]);
  assert.ok(g.edges.some((e) => e.from === "any:htow" && e.to === "tank") && !g.edges.some((e) => e.from === "htow" && e.to === "tank"));
  // Layers: the group sits after its equivalents, the requirer after the group; no requirement cycle comes from it.
  const layer = (id: string) => g.nodes.find((n) => n.id === id)!.layer;
  assert.ok(layer("hkee") < layer("any:TWN2") && layer("any:TWN2") < layer("a"));
  // Without the table the stand-in is a missing requirement, as before.
  assert.ok(buildTechGraph(list, { scope: { kind: "race", race: "human" } }).findings.some((f) => f.kind === "missing" && f.nodes.includes("TWN2")));
  // An object's tree reaches the equivalents through the node.
  const tree = buildTechGraph(list, { scope: { kind: "object", id: "a" }, depth: 5, equivalents });
  assert.ok(["any:TWN2", "hkee", "htow"].every((id) => tree.nodes.some((n) => n.id === id)));
});

test("a unit an ability summons or turns into is not an orphan; one nothing makes still is", () => {
  const make = (kind: "summons" | "morphs", id: string) => ({ id, kind });
  const list = [
    ...base(),
    o("A001", "ability", { race: "", custom: true, makes: [make("summons", "u010"), make("morphs", "u011"), make("summons", "nobody")] }),
    o("u010", "unit", { custom: true }), o("u011", "unit", { custom: true }), o("u012", "unit", { custom: true }), o("u013", "unit", { custom: true }),
    o("u014", "unit", { custom: true }),
  ];
  const orphans = (extra: Partial<Parameters<typeof buildTechGraph>[1]> = {}) =>
    buildTechGraph(list, { scope: { kind: "custom" }, placed: new Set(), ...extra }).findings.filter((f) => f.kind === "orphan").map((f) => f.nodes[0]).sort();
  assert.deepEqual(orphans(), ["u012", "u013", "u014"]);
  // A trigger's or script's mention counts (the caller's placed set holds those too).
  assert.deepEqual(orphans({ placed: new Set(["u013"]), scripted: new Set(["u014"]) }), ["u012"]);
  // The ability's edges show only with abilities, and bring the ability in beside a shown unit.
  const off = buildTechGraph(list, { scope: { kind: "custom" }, placed: new Set() });
  assert.ok(!off.edges.some((e) => e.kind === "summons" || e.kind === "morphs"));
  const on = buildTechGraph(list, { scope: { kind: "custom" }, placed: new Set(), abilities: true });
  assert.deepEqual(on.edges.filter((e) => e.from === "A001").map((e) => `${e.to}:${e.kind}`).sort(), ["u010:summons", "u011:morphs"]);
  assert.ok(!on.findings.some((f) => f.kind === "missing"), "a unit that doesn't exist is no finding");
  // A race graph shows the ability that makes one of its units.
  const race = buildTechGraph([...list, o("a1", "ability", { race: "", makes: [make("summons", "wrk")] })], { scope: { kind: "race", race: "human" }, abilities: true });
  assert.ok(race.edges.some((e) => e.from === "a1" && e.to === "wrk" && e.kind === "summons"));
});

test("units made by a trigger get an edge from the triggers node with abilities on", () => {
  const list = [...base(), o("u020", "unit", { custom: true }), o("u021", "unit", { custom: true })];
  const scripted = new Set(["u020"]);
  const on = buildTechGraph(list, { scope: { kind: "custom" }, placed: scripted, scripted, abilities: true });
  assert.deepEqual(on.edges.filter((e) => e.kind === "trigger").map((e) => `${e.from}>${e.to}`), ["map:triggers>u020"]);
  assert.equal(on.nodes.find((n) => n.id === "map:triggers")?.kind, "trigger");
  assert.deepEqual(on.findings.filter((f) => f.kind === "orphan").map((f) => f.nodes[0]), ["u021"]);
  const off = buildTechGraph(list, { scope: { kind: "custom" }, placed: scripted, scripted });
  assert.ok(!off.nodes.some((n) => n.id === "map:triggers") && !off.edges.some((e) => e.kind === "trigger"));
});

test("makeKindOf reads what a unit-type field means from its label", () => {
  for (const [label, kind] of [["Summoned Unit Type", "summons"], ["Spawned Units", "summons"], ["Alternate Form Unit", "morphs"], ["Morph Units - Ground", "morphs"], ["Resulting Unit Type", "morphs"], ["Allowed Unit Type", null], ["Corpse Unit Type", null], ["Required Unit Type", null], ["Partner Unit Type One", null]] as const) {
    assert.equal(makeKindOf(label), kind, label);
  }
});
