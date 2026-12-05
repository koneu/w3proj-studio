import assert from "node:assert/strict";
import { test } from "node:test";
import { drawsParticles, ObjectLoader, type Placed, QUESTION_LIFT, type Skin } from "./objects";
import { TEAM_COLORS } from "../../lib/model/renderer";
import type { ParticleEmitter2, RibbonEmitter } from "../../lib/model/mdx";
import { doodadLooks, unitLooks, unitSwims } from "./objheights";
import { standClock } from "../../lib/model/renderer";

/** A WebGL context that accepts every call (nothing is drawn): enough to make models and textures. */
function fakeGl(): WebGL2RenderingContext {
  return new Proxy({ getError: () => 0, getAttribLocation: () => 0, getExtension: () => null, getParameter: () => 16384 } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

/** An MDX model of nothing but these animations (name, start, end). */
function mdxOfSequences(seqs: [string, number, number][]): Uint8Array {
  const size = 132 * seqs.length;
  const buf = new Uint8Array(4 + 12 + 8 + size);
  const dv = new DataView(buf.buffer);
  const tag = (p: number, s: string) => { for (let i = 0; i < 4; i++) buf[p + i] = s.charCodeAt(i); };
  tag(0, "MDLX");
  tag(4, "VERS"); dv.setUint32(8, 4, true); dv.setUint32(12, 800, true);
  tag(16, "SEQS"); dv.setUint32(20, size, true);
  seqs.forEach(([name, start, end], i) => {
    const p = 24 + 132 * i;
    for (let k = 0; k < name.length; k++) buf[p + k] = name.charCodeAt(k);
    dv.setUint32(p + 80, start, true);
    dv.setUint32(p + 84, end, true);
  });
  return buf;
}

const placed = (x: number): Placed => ({ id: "nmyr", variation: 0, position: [x, 0, 0], angle: 0, scale: [1, 1, 1] });
const nagaSkin: Skin = {
  kind: "w3u", file: "units\\naga\\NagaMyrmidon\\NagaMyrmidon", numVar: 1, texId: -1, texFile: "", modelScale: 1,
  minScale: 1, maxScale: 1, randScale: false, fixedRot: null, uberSplat: "", moveType: "amph",
};

test("a unit given the swim look stands in its model's Stand Swim, apart from the same type on land", async () => {
  // The naga myrmidon's animations, in the order of the game's model.
  const model = mdxOfSequences([["Stand", 0, 1000], ["Stand Ready", 2000, 3000], ["Stand Swim", 4000, 5000], ["Walk Swim", 6000, 7000], ["Stand Ready Swim", 8000, 9000]]);
  const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
  const land = placed(0), water = placed(1000);
  const out = await loader.load("units", [land, water], new Map([["nmyr", nagaSkin]]), () => 0,
    { looksOf: (p) => (p === water ? ["swim"] : []) });
  assert.equal(out.batches.length, 2, "one model per look");
  const look = (p: Placed) => {
    const b = out.batches.find((x) => x.instances.some((i) => i.pick?.placed === p))!;
    return b.gpu.model.sequences.find((s) => s.start === standClock(b.gpu.model, b.gpu.props).seqStart)?.name;
  };
  assert.equal(look(water), "Stand Swim");
  assert.equal(look(land), "Stand");
});

test("a type of several variations whose numbered file isn't stored is drawn from its plain file, not as a cube", async () => {
  // YSw5 (City wall endcap): numVar 2, but the classic storage has only CityWallEndcap.mdx.
  const endcap: Skin = { ...nagaSkin, kind: "w3d", file: "Doodads\\Cityscape\\Structures\\CityWallEndcap\\CityWallEndcap", numVar: 2, moveType: undefined };
  const read: string[] = [];
  const loader = new ObjectLoader(fakeGl(), (path) => {
    read.push(path);
    return path === "Doodads\\Cityscape\\Structures\\CityWallEndcap\\CityWallEndcap.mdx" ? Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])) : Promise.reject(new Error("not stored"));
  }, () => {});
  const wall = { ...placed(0), id: "YSw5", variation: 1 };
  const out = await loader.load("doodads", [wall], new Map([["YSw5", endcap]]), () => 0);
  assert.deepEqual(read, ["Doodads\\Cityscape\\Structures\\CityWallEndcap\\CityWallEndcap1.mdx", "Doodads\\Cityscape\\Structures\\CityWallEndcap\\CityWallEndcap.mdx"]);
  assert.equal(out.batches.length, 1);
  assert.notEqual(out.batches[0].gpu.model.name, "Placeholder", "the wall's model, not the checkered cube");
  assert.deepEqual(out.problems, []);
});

test("the 3.0 art draws the Exterior Wall (EW00) from its HD model when its plain Classic file isn't stored", async () => {
  const wallSkin: Skin = { ...nagaSkin, kind: "w3d", file: "Doodads\\Ruins\\Terrain\\RuinsWall0\\RuinsWall0", reforgedFile: "Doodads\\RuinTomb\\Structures\\ExteriorWall\\ExteriorWall", moveType: undefined };
  const stored = "Doodads\\RuinTomb\\Structures\\ExteriorWall\\ExteriorWall.mdx";
  const read: string[] = [];
  const loader = new ObjectLoader(fakeGl(), (path) => {
    read.push(path);
    return path === stored ? Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])) : Promise.reject(new Error(`not found: ${path}`));
  }, () => {});
  const out = await loader.load("doodads", [{ ...placed(0), id: "EW00" }], new Map([["EW00", wallSkin]]), () => 0);
  assert.deepEqual(read, ["Doodads\\Ruins\\Terrain\\RuinsWall0\\RuinsWall0.mdx", stored]);
  assert.notEqual(out.batches[0]?.gpu.model.name, "Placeholder");
  assert.deepEqual(out.problems, []);
  // Control: without the HD art the plain file alone is tried, and the wall is reported missing.
  const bare = new ObjectLoader(fakeGl(), (path) => Promise.reject(new Error(`not found: ${path}`)), () => {});
  const { reforgedFile: _, ...classic } = wallSkin;
  assert.equal((await bare.load("doodads", [{ ...placed(0), id: "EW00" }], new Map([["EW00", classic]]), () => 0)).problems.length, 1);
});

test("the Exterior Tower (ET00) beside the Exterior Wall (EW00) in the 3.0 art is drawn from its own HD model, not the wall's", async () => {
  // Both name the plain Classic file RuinsWall0 no DE layer holds; their HD art differs (World Editor --mode de,
  // branch we-batch-4: a tower with arches and a statue beside the wall; Studio drew the wall twice).
  const plain = "Doodads\\Ruins\\Terrain\\RuinsWall0\\RuinsWall0";
  const wallSkin: Skin = { ...nagaSkin, kind: "w3d", file: plain, reforgedFile: "Doodads\\RuinTomb\\Structures\\ExteriorWall\\ExteriorWall", moveType: undefined };
  const towerSkin: Skin = { ...wallSkin, reforgedFile: "Doodads\\RuinTomb\\Structures\\ExteriorTower\\ExteriorTower" };
  const models: Record<string, Uint8Array> = {
    "Doodads\\RuinTomb\\Structures\\ExteriorWall\\ExteriorWall.mdx": mdxOfSequences([["Stand", 0, 1000]]),
    "Doodads\\RuinTomb\\Structures\\ExteriorTower\\ExteriorTower.mdx": mdxOfSequences([["Stand", 0, 2000]]),
  };
  const loader = new ObjectLoader(fakeGl(), (path) => (models[path] ? Promise.resolve(models[path]) : Promise.reject(new Error(`not found: ${path}`))), () => {});
  const wall = { ...placed(0), id: "EW00" }, tower = { ...placed(500), id: "ET00" };
  const out = await loader.load("doodads", [wall, tower], new Map([["EW00", wallSkin], ["ET00", towerSkin]]), () => 0);
  const end = (p: Placed) => out.batches.find((b) => b.instances.some((i) => i.pick?.placed === p))?.gpu.model.sequences[0]?.end;
  assert.equal(end(wall), 1000, "the wall's model");
  assert.equal(end(tower), 2000, "the tower's model");
  assert.deepEqual(out.problems, []);
  // A second load from the same loader (its model cache) keeps them apart too.
  const again = await loader.load("doodads", [tower], new Map([["ET00", towerSkin]]), () => 0);
  assert.equal(again.batches[0]?.gpu.model.sequences[0]?.end, 2000);
});

test("a Reforged model's empty placeholder emitters count as no effects, so the classic ones stand in", () => {
  const emitter = (segmentAlpha: number[]) => ({ segmentAlpha }) as unknown as ParticleEmitter2;
  // The HD Lordaeron brazier (LObr): two emitters, colours and alphas all 0, beside its PopcornFX fire.
  assert.equal(drawsParticles({ particleEmitters2: [emitter([0, 0, 0]), emitter([0, 0, 0])], ribbons: [] }), false);
  assert.equal(drawsParticles({ particleEmitters2: [emitter([0, 0, 0]), emitter([21, 78, 0])], ribbons: [] }), true);
  assert.equal(drawsParticles({ particleEmitters2: [], ribbons: [{} as RibbonEmitter] }), true);
  assert.equal(drawsParticles({ particleEmitters2: [], ribbons: [] }), false);
});

test("a destructable placed dead stands still at the end of its Death animation, a living one and a doodad in their Stand", async () => {
  // The World Editor (we-drive SD, pc-dead.w3x, branch we-picture-checks): a summer tree LTlt placed with life 0 is its
  // stump, a barricade LTba with life 0 isn't seen; both with life 100 stand. The classic tree's animations:
  const model = mdxOfSequences([["stand", 167, 1167], ["stand hit", 1300, 1600], ["death", 1833, 3333], ["Birth", 6667, 9667]]);
  const tree: Skin = { ...nagaSkin, kind: "w3b", file: "Doodads\\Terrain\\LordaeronTree\\LordaeronTree", moveType: undefined };
  const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
  const alive = { ...placed(0), id: "LTlt", life: 100 }, dead = { ...placed(500), id: "LTlt", life: 0 }, rock = { ...placed(900), id: "LTlt", life: 0 };
  const skins = new Map([["LTlt", tree]]);
  const out = await loader.load("doodads", [alive, dead], skins, () => 0, { looksOf: (p, skin) => doodadLooks(skin.kind, (p as { life?: number }).life) });
  assert.equal(out.batches.length, 2, "one model per look");
  const clockOf = (p: Placed) => { const b = out.batches.find((x) => x.instances.some((i) => i.pick?.placed === p))!; return standClock(b.gpu.model, b.gpu.props); };
  assert.deepEqual(clockOf(dead), { frame: 3333, seqStart: 1833, seqEnd: 3333, time: 0, hold: true }, "held at the Death's last frame");
  assert.deepEqual(clockOf(alive), { frame: 167, seqStart: 167, seqEnd: 1167, time: 0 }, "control: the living tree stands, played");
  // Only destructables die: a doodad (no life of its own to fall by) placed with 0 stands, and so does a model without a Death.
  assert.deepEqual(doodadLooks("w3d", 0), []);
  assert.deepEqual(doodadLooks("w3b", 1), []);
  const still = await new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])), () => {})
    .load("doodads", [rock], skins, () => 0, { looksOf: (p, skin) => doodadLooks(skin.kind, (p as { life?: number }).life) });
  assert.equal(standClock(still.batches[0].gpu.model, still.batches[0].gpu.props).seqEnd, 1000);
});

test("an uprooted Ancient stands in its Alternate look, a swimming unit in its Swim one", () => {
  assert.deepEqual(unitLooks(false, false), []);
  assert.deepEqual(unitLooks(true, false), ["alternate"]);
  assert.deepEqual(unitLooks(false, true), ["swim"]);
});

test("amphibious units swim where the water is deeper than units walk; ships and walkers never", () => {
  // Map 03 with naga at several depths (we-drive): standing at 24 and 45, swimming at 62, 66 and 102.
  for (const depth of [24, 45]) assert.equal(unitSwims("amph", 200, 200 + depth), false, `depth ${depth}`);
  for (const depth of [62, 66, 102]) assert.equal(unitSwims("amph", 146, 146 + depth), true, `depth ${depth}`);
  assert.equal(unitSwims("AMPH", 0, 100), true, "the table's case doesn't matter");
  assert.equal(unitSwims("amph", 0, null), false, "no water");
  for (const m of ["float", "foot", "fly", "", undefined]) assert.equal(unitSwims(m, 0, 100), false, String(m));
});

test("a random object drawn as a concrete one has the question mark above it, not picked; without questionAbove there is none", async () => {
  const model = mdxOfSequences([["Stand", 0, 1000]]);
  const random: Placed = { id: "uDNR", variation: 0, position: [64, 32, 10], angle: 0, scale: [1, 1, 1] };
  const questionSkin: Skin = { ...nagaSkin, kind: "w3u", file: "Objects\\RandomObject\\RandomObject", moveType: undefined };
  const skins = new Map([["nmyr", nagaSkin], ["uDNR", questionSkin]]);
  const run = async (questionAbove?: (p: Placed) => boolean) => {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
    return loader.load("units", [random], skins, () => 0, { shownAs: () => "nmyr", questionAbove, heightOf: () => 10 });
  };
  const without = await run();
  assert.equal(without.batches.flatMap((b) => b.instances).length, 1, "control: only the concrete model");
  const out = await run(() => true);
  const all = out.batches.flatMap((b) => b.instances);
  assert.equal(all.length, 2, "the model and the question mark");
  const picked = all.filter((i) => i.pick), mark = all.filter((i) => !i.pick);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].pick!.placed, random, "a click selects the placed object");
  assert.equal(mark.length, 1);
  assert.deepEqual([mark[0].world[12], mark[0].world[13]], [64, 32], "over the same spot");
  assert.ok(mark[0].world[14] > picked[0].world[14] + 50, "above it");
});

test("the question mark floats QUESTION_LIFT above a unit's and above an item's concrete model, the editor's two heights", async () => {
  const model = mdxOfSequences([["Stand", 0, 1000]]);
  const questionSkin = (kind: "w3u" | "w3t"): Skin => ({ ...nagaSkin, kind, file: "Objects\\RandomObject\\RandomObject", moveType: undefined });
  for (const [kind, random, shown] of [["w3u", "uDNR", "nmyr"], ["w3t", "iDNR", "ratc"]] as const) {
    const placed: Placed = { id: random, variation: 0, position: [64, 32, 10], angle: 0, scale: [1, 1, 1] };
    const skins = new Map([[shown, { ...nagaSkin, kind, moveType: undefined }], [random, questionSkin(kind)]]);
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
    const out = await loader.load("units", [placed], skins, () => 0, { shownAs: () => shown, questionAbove: () => true, heightOf: () => 10 });
    const all = out.batches.flatMap((b) => b.instances), body = all.find((i) => i.pick), mark = all.find((i) => !i.pick);
    assert.ok(body && mark, `${kind}: the model and the mark`);
    assert.equal(mark.world[14] - body.world[14], QUESTION_LIFT[kind === "w3t" ? "item" : "unit"], kind);
  }
  assert.notEqual(QUESTION_LIFT.item, QUESTION_LIFT.unit);
});

test("the question mark is in its owner's team colour (the editor's red for Player 1, teal for Player 3), also alone as a random object's stand-in", async () => {
  const model = mdxOfSequences([["Stand", 0, 1000]]);
  const questionSkin: Skin = { ...nagaSkin, kind: "w3u", file: "Objects\\RandomObject\\RandomObject", moveType: undefined };
  const skins = new Map([["nmyr", nagaSkin], ["uDNR", questionSkin]]);
  const random: Placed = { id: "uDNR", variation: 0, position: [64, 32, 10], angle: 0, scale: [1, 1, 1] };
  const paintOfMark = async (team: number, options: Record<string, unknown>) => {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
    const out = await loader.load("units", [random], skins, () => team, { heightOf: () => 10, ...options });
    // The mark is the instance nobody can pick.
    return out.batches.find((b) => b.instances.some((i) => !i.pick) || (!options.shownAs && b.instances.length))?.paint;
  };
  const teamColour = (team: number) => TEAM_COLORS[team][1].map((v) => v / 255);
  assert.deepEqual(teamColour(0), [1, 3 / 255, 3 / 255], "Player 1's colour");
  assert.notDeepEqual(teamColour(0), teamColour(2), "another owner, another colour");
  assert.equal(await paintOfMark(40, {}), undefined, "an owner without a team colour keeps the plain model");
  for (const team of [0, 2]) {
    assert.deepEqual(await paintOfMark(team, { shownAs: () => "nmyr", questionAbove: () => true }), teamColour(team), `the mark above a cycled line, owner ${team}`);
    assert.deepEqual(await paintOfMark(team, {}), teamColour(team), `the stand-in alone, owner ${team}`);
  }
  // Control: the concrete model under the mark isn't painted.
  const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(model), () => {});
  const out = await loader.load("units", [random], skins, () => 0, { shownAs: () => "nmyr", questionAbove: () => true, heightOf: () => 10 });
  const body = out.batches.find((b) => b.instances.some((i) => i.pick));
  assert.equal(body?.paint, undefined);
});
