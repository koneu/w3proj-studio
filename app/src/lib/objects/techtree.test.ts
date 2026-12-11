import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTechGraph, layoutTechGraph, requirementCycles, reach, NODE_H, NODE_W, type TechEdge, type TechObject } from "./techtree";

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
