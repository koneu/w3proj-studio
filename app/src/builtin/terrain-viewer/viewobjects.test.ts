import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorDocument, W3Api } from "../../extensions/api";
import type { Terrain } from "../../lib/terrain/w3e";
import { worldSphere } from "../../lib/model/frustum";
import { instancePhase } from "./animvariety";
import { placement, type LoadResult, type Placed } from "./objects";
import { onlyPoseChanged, ViewObjects, type ViewObjectsHost } from "./viewobjects";

/** A model's bounding sphere in its own space (centre and radius). */
const BOX = [0, 0, 40, 60];

/** A W3Api that has no game and no project files: every read fails, as for a map without object data. */
const w3 = {
  settings: { get: () => undefined },
  game: { readText: () => Promise.reject(new Error("no game")) },
  workspace: { files: () => [], readText: () => Promise.reject(new Error("absent")), project: () => null },
} as unknown as W3Api;
const terrain = { width: 3, height: 3, offsetX: 0, offsetY: 0, tileset: "L" } as unknown as Terrain;

/** A host whose loader answers each `load` when the test says so; what is drawn and handed back is logged. */
function fixture({ answerAtOnce = false } = {}) {
  const log: string[] = [];
  const pending: { group: string; done: (r: LoadResult) => void }[] = [];
  const result = (tag: string): LoadResult => ({ batches: [{ group: tag, instances: [] } as never], unresolved: [], strays: [], problems: [] } as unknown as LoadResult);
  let importsFail = 0;
  const host: ViewObjectsHost = {
    w3, doc: { path: "terrain" } as EditorDocument, terrain, projectObjects: true,
    loader: { load: (group: string) => (answerAtOnce ? Promise.resolve(result(group)) : new Promise<LoadResult>((done) => { pending.push({ group, done }); })) },
    renderer: {
      setGroup: (group: string, batches: { group: string }[]) => { log.push(`setGroup ${group} ${batches.map((b) => b.group).join(",")}`); },
      setMarkers: () => {}, setSplats: () => {}, setSplatTexture: () => {}, batches: [], showEditorOnly: true,
    } as unknown as ViewObjectsHost["renderer"],
    disposed: () => false, redraw: () => {}, loadRedraw: () => {}, artLoad: (p) => p, track: (p) => p,
    doodads: () => null, units: () => null,
    opened: async () => true, firstCycle: async () => true, firstBuilt: async () => {},
    team: () => 0, drawnZ: () => 0, swims: () => false, shownAs: () => undefined, skinShown: () => undefined, questionAbove: () => false,
    cycling: () => false, ensureRandomPools: async () => {},
    cliffData: () => null, cliffsHidden: () => "", replanCliffs: () => {},
    listed: () => {}, problemsFound: () => {}, typesPlaced: () => {}, shadowObjects: () => {},
    rebuilt: () => { log.push("rebuilt"); },
    importsChanged: async () => { log.push("importsChanged"); if (importsFail-- > 0) throw new Error("imports unreadable"); },
    pathingChanged: () => { log.push("pathingChanged"); }, typesChanged: () => {},
    reloadFailed: () => { log.push("reloadFailed"); },
    startHidden: () => false, startsEdited: () => {}, startStamp: () => "",
  };
  const objects = new ViewObjects(host);
  objects.ctx = { skins: new Map(), bases: new Map() };
  /** Answers the loads asked for so far (the doodads' with `tag`), oldest first. */
  const answer = (tag: string) => { for (const p of pending.splice(0)) p.done(result(p.group === "doodads" ? tag : p.group)); };
  return { objects, log, answer, failImports: (n: number) => { importsFail = n; } };
}
const turn = () => new Promise((done) => setTimeout(done, 0));

test("a rebuild overtaken by a newer one draws nothing: only the newer one's models are drawn, and handed back once", async () => {
  const { objects, log, answer } = fixture();
  const older = objects.rebuild();
  await turn();
  const newer = objects.rebuild();
  await turn();
  // The newer rebuild's loads were asked for last; the older one's land after them.
  answer("new");
  await newer;
  answer("old");
  await older;
  assert.deepEqual(log.filter((l) => l.startsWith("setGroup doodads") || l === "rebuilt"), ["setGroup doodads new", "rebuilt"]);
});

test("control: a rebuild alone draws its models and hands back", async () => {
  const { objects, log, answer } = fixture();
  const one = objects.rebuild();
  await turn();
  answer("only");
  await one;
  assert.deepEqual(log.filter((l) => l.startsWith("setGroup doodads") || l === "rebuilt"), ["setGroup doodads only", "rebuilt"]);
});

test("a reload whose imports can't be taken in keeps them due: the next reload takes them in again", async () => {
  const { objects, log, failImports } = fixture({ answerAtOnce: true });
  failImports(1);
  objects.objectsSaved(true, true);
  await objects.objectReload.settled();
  assert.deepEqual(log, ["importsChanged", "reloadFailed"]);
  log.length = 0;
  // Saved again without imports: the imports and the footprints that failed before are still taken in.
  objects.objectsSaved(false, false);
  await objects.objectReload.settled();
  assert.deepEqual(log.slice(0, 2), ["importsChanged", "pathingChanged"]);
  log.length = 0;
  // Control: once taken in, a save without imports doesn't take them in again.
  objects.objectsSaved(false, false);
  await objects.objectReload.settled();
  assert.equal(log.includes("importsChanged"), false);
});

test("an outside change that can't be read goes to its handler: objectsPlaced settles, nothing is left uncaught, a later change is waited for", async () => {
  const { objects } = fixture();
  const uncaught: unknown[] = [];
  const onUncaught = (e: unknown) => { uncaught.push(e); };
  process.on("unhandledRejection", onUncaught);
  try {
    // As the backend refuses an assembled doodads file whose subterrain file can't be read (a string, not an Error).
    const bad = "map/terrain/sw/doodads.json: doodads[0]: an entry's creation number (trailer[0]) isn't a whole number from 0 to 4294967295";
    const failed: unknown[] = [];
    objects.takeChange(Promise.reject(bad), (e) => failed.push(e));
    await objects.objectsPlaced;
    await turn();
    assert.deepEqual(failed, [bad]);
    assert.deepEqual(uncaught, [], "the failed change was left as an unhandled rejection");
    // The next change still counts: objectsPlaced waits for it (it doesn't stay failed, nor settle at once).
    let finish = () => {};
    const laterFailed: unknown[] = [];
    objects.takeChange(new Promise<boolean>((done) => { finish = () => done(true); }), (e) => laterFailed.push(e));
    let settled = false;
    void objects.objectsPlaced.then(() => { settled = true; });
    await turn();
    assert.equal(settled, false, "objectsPlaced didn't wait for the later change");
    finish();
    await objects.objectsPlaced;
    assert.equal(settled, true);
    assert.deepEqual(laterFailed, []);
  } finally {
    process.off("unhandledRejection", onUncaught);
  }
});

test("findInstances answers as findInstance for each entry: the first instance, batches before strays, null without one", () => {
  const { objects } = fixture();
  const placed = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}` }));
  const inst = (p: object | undefined, tag: string) => ({ tag, ...(p ? { pick: { placed: p } } : {}) });
  // p0 twice in batches (the first counts), p1 in a batch and a stray (the batch's), p2 a stray only, p11 nowhere.
  const batches = [
    { group: "doodads", instances: [inst(placed[0], "a"), inst(undefined, "no pick"), inst(placed[1], "b"), ...placed.slice(3, 11).map((p, i) => inst(p, `d${i}`))] },
    { group: "units", instances: [inst(placed[0], "second p0")] },
  ];
  (objects as unknown as { host: { renderer: { batches: unknown[] } } }).host.renderer.batches = batches;
  objects.strays = [{ group: "units", inst: inst(placed[1], "stray p1") }, { group: "units", inst: inst(placed[2], "stray p2") }] as never;
  const asked = [placed[11], ...placed, placed[2], placed[0]] as never[];
  const one = asked.map((p) => objects.findInstance(p));
  assert.deepEqual(objects.findInstances(asked), one);
  assert.deepEqual(one.slice(0, 4).map((i) => (i as { tag?: string } | null)?.tag ?? null), [null, "a", "b", "stray p2"]);
  // Few entries take the same answers by the one-by-one path.
  assert.deepEqual(objects.findInstances(asked.slice(0, 3)), one.slice(0, 3));
});

/** Objects whose loads are real enough to patch: each placed entry becomes one instance of its group's one model. */
function patchFixture() {
  const loads: { group: string; count: number }[] = [];
  const log: string[] = [];
  const gpu = {} as never;
  const batches: { group: string; gpu: never; instances: { pick?: { placed: unknown; model: string }; follows?: unknown }[] }[] = [];
  const doodads = { list: [{ id: "A", position: [0, 0, 0] }, { id: "B", position: [1, 1, 0] }] as never[], doc: {} };
  let unknownIds = false, judged = 0, stamp = "0";
  const units = { list: [] as never[], doc: {} };
  const host = {
    w3, doc: { path: "terrain" } as EditorDocument, terrain, projectObjects: true,
    loader: {
      load: async (group: string, placed: { id: string }[]): Promise<LoadResult> => {
        loads.push({ group, count: placed.length });
        const bad = unknownIds ? placed.filter((p) => p.id === "?") : [];
        const ok = placed.filter((p) => !bad.includes(p));
        // Placed as the real loader places a doodad: at its stored height, culled by its model's box.
        const instances = ok.map((p) => {
          const world = placement({ angle: 0, scale: [1, 1, 1], ...p } as never, 1);
          return { world, bounds: BOX, sphere: worldSphere(world, BOX), phase: instancePhase(p.id, (p as never as Placed).position[0], (p as never as Placed).position[1]), pick: { placed: p, model: "m", extraScale: 1 } };
        });
        const out = group === "doodads" && ok.length ? [{ group, gpu, instances }] : [];
        return { batches: out, unresolved: bad, strays: [], problems: bad.length ? [{ message: "unknown", items: bad }] : [] } as unknown as LoadResult;
      },
    },
    renderer: {
      setGroup: (group: string, next: typeof batches) => { log.push(`setGroup ${group} ${next.length}`); const rest = batches.filter((b) => b.group !== group); batches.length = 0; batches.push(...rest, ...next); },
      setMarkers: () => {}, setSplats: () => {}, setSplatTexture: () => {}, batches, showEditorOnly: true, terrainRevision: 0,
    } as unknown as ViewObjectsHost["renderer"],
    disposed: () => false, redraw: () => {}, loadRedraw: () => {}, artLoad: (p: Promise<unknown>) => p, track: (p: Promise<unknown>) => p,
    doodads: () => doodads, units: () => units,
    opened: async () => true, firstCycle: async () => true, firstBuilt: async () => {},
    team: () => 0, drawnZ: () => 0, swims: () => false, shownAs: () => undefined, skinShown: () => undefined, questionAbove: () => false,
    cycling: () => false, ensureRandomPools: async () => {},
    cliffData: () => null, cliffsHidden: () => "", replanCliffs: () => {},
    listed: () => {}, problemsFound: () => {}, typesPlaced: () => {}, shadowObjects: () => {},
    rebuilt: () => { log.push("rebuilt"); },
    importsChanged: async () => {}, pathingChanged: () => {}, typesChanged: () => {}, reloadFailed: () => {},
    startHidden: () => false, startsEdited: () => { judged++; }, startStamp: () => stamp,
  } as unknown as ViewObjectsHost;
  const objects = new ViewObjects(host);
  objects.ctx = { skins: new Map(), bases: new Map() };
  return { objects, loads, log, batches, doodads, judged: () => judged, setStamp: (v: string) => { stamp = v; }, unknownIds: (v: boolean) => { unknownIds = v; } };
}

test("one placed doodad loads only itself and joins the batch of its model; the others stay as they are", async () => {
  const f = patchFixture();
  await f.objects.rebuild();
  assert.equal(f.batches.length, 1);
  const before = f.batches[0];
  f.loads.length = 0;
  const made = { id: "C", position: [2, 2, 0] } as never;
  f.doodads.list.push(made);
  await f.objects.patch({ doodads: { add: [made] } });
  assert.deepEqual(f.loads, [{ group: "doodads", count: 1 }]);
  assert.equal(f.batches[0], before);
  assert.equal(before.instances.length, 3);
  assert.equal(before.instances[2].pick?.placed, made);
});

test("a deleted doodad's instance leaves its batch without any load; an object the view doesn't draw is the full rebuild", async () => {
  const f = patchFixture();
  await f.objects.rebuild();
  f.loads.length = 0;
  const gone = f.doodads.list.splice(0, 1)[0];
  await f.objects.patch({ doodads: { remove: [gone] } });
  assert.deepEqual(f.loads, []);
  assert.deepEqual(f.batches[0].instances.map((i) => i.pick?.placed), [f.doodads.list[0]]);
  // Control: an entry that isn't drawn can't be taken out of a batch, so everything is loaded again.
  await f.objects.patch({ doodads: { remove: [{ id: "Z", position: [0, 0, 0] } as never] } });
  assert.ok((f.loads as { group: string; count: number }[]).some((l) => l.group === "doodads" && l.count === f.doodads.list.length));
});

test("an inserted object whose type has no model is the full rebuild", async () => {
  const f = patchFixture();
  await f.objects.rebuild();
  f.loads.length = 0;
  f.unknownIds(true);
  const made = { id: "?", position: [2, 2, 0] } as never;
  f.doodads.list.push(made);
  await f.objects.patch({ doodads: { add: [made] } });
  assert.deepEqual(f.loads.filter((l) => l.group === "doodads").map((l) => l.count), [1, 3]);
});

test("the start previews are looked at again only when an edit, a judge answer, a rebuild or the races moved on, not on every frame", async () => {
  const f = patchFixture();
  await f.objects.rebuild();
  f.objects.refreshStartPreviews();
  const first = f.judged();
  for (let i = 0; i < 5; i++) f.objects.refreshStartPreviews();
  assert.equal(f.judged(), first);
  // Control: a new stamp (an edit or an answer of the judge) is looked at once.
  f.setStamp("1");
  f.objects.refreshStartPreviews();
  f.objects.refreshStartPreviews();
  assert.equal(f.judged(), first + 1);
  await f.objects.rebuild();
  f.objects.refreshStartPreviews();
  assert.equal(f.judged(), first + 2);
});

type DrawnInstance = { world: Float32Array; sphere: number[]; phase?: number; pick?: { placed: unknown } };
/** What is drawn of each entry of the list, in the list's order: its world matrix, sphere and start moment. */
const drawnOf = (f: ReturnType<typeof patchFixture>) => {
  const all = f.batches.flatMap((b) => b.instances as DrawnInstance[]);
  return f.doodads.list.map((p) => {
    const inst = all.find((i) => i.pick?.placed === p);
    return inst ? { world: [...inst.world], sphere: [...inst.sphere], phase: inst.phase } : null;
  });
};
/** Doodads with every field a placement reads. */
const fullDoodads = (f: ReturnType<typeof patchFixture>) => {
  f.doodads.list.splice(0, f.doodads.list.length, ...[
    { id: "A", position: [0, 0, 0], angle: 0, scale: [1, 1, 1] },
    { id: "B", position: [128, 64, 5], angle: 1, scale: [1, 1, 1] },
    { id: "C", position: [-64, 32, 0], angle: 2, scale: [0.8, 0.8, 0.8] },
  ] as never[]);
};

test("a moved, turned and sized doodad is placed again in place: nothing loads, and it is drawn as a full rebuild draws it", async () => {
  const f = patchFixture();
  fullDoodads(f);
  await f.objects.rebuild();
  f.loads.length = 0;
  f.log.length = 0;
  const p = f.doodads.list[1] as Placed;
  p.position = [512, -256, 30];
  p.angle = 2.5;
  p.scale = [1.4, 1.4, 1.4];
  await f.objects.moved([p]);
  assert.deepEqual(f.loads, [], "no load: the full rebuild would load every doodad");
  assert.ok(!f.log.some((l) => l.startsWith("setGroup")), "no batch made again");
  assert.ok(f.log.includes("rebuilt"), "the selection and rings follow as after a rebuild");
  const patched = drawnOf(f);
  // What a full rebuild of the same lists draws.
  await f.objects.rebuild();
  assert.deepEqual(patched, drawnOf(f));
  // Control: an entry that isn't drawn can't be placed again, so everything is loaded again.
  f.loads.length = 0;
  await f.objects.moved([{ id: "Z", position: [0, 0, 0], angle: 0, scale: [1, 1, 1] } as never]);
  assert.deepEqual((f.loads as { group: string; count: number }[]).filter((l) => l.group === "doodads").map((l) => l.count), [3]);
});

test("update() with the entry's earlier fields: a move draws in place, another owner is patched, another type is the full rebuild", async () => {
  const f = patchFixture();
  fullDoodads(f);
  await f.objects.rebuild();
  f.loads.length = 0;
  f.log.length = 0;
  const p = f.doodads.list[1] as Placed;
  const was = structuredClone(p);
  p.position = [512, -256, 0];
  await f.objects.changed([p], [was]);
  assert.deepEqual(f.loads, [], "a move loads nothing");
  assert.ok(!f.log.some((l) => l.startsWith("setGroup")), "no batch made again");
  const patched = drawnOf(f);
  await f.objects.rebuild();
  assert.deepEqual(patched, drawnOf(f), "drawn as the full rebuild draws it");
  // Another owner: that entry alone is loaded again.
  f.loads.length = 0;
  const was2 = structuredClone(p);
  (p as { player?: number }).player = 3;
  await f.objects.changed([p], [was2]);
  assert.deepEqual(f.loads, [{ group: "doodads", count: 1 }]);
  const again = drawnOf(f);
  await f.objects.rebuild();
  assert.deepEqual(again, drawnOf(f));
  // Control: no earlier fields, or another type, is the full rebuild.
  f.loads.length = 0;
  await f.objects.changed([p]);
  assert.deepEqual((f.loads as { group: string; count: number }[]).filter((l) => l.group === "doodads").map((l) => l.count), [3]);
  f.loads.length = 0;
  await f.objects.changed([p], [{ ...structuredClone(p), id: "Q" }]);
  assert.deepEqual((f.loads as { group: string; count: number }[]).filter((l) => l.group === "doodads").map((l) => l.count), [3]);
});

test("a file read again (an AI tool's edit) keeps the drawn entries it has the same, loads only the new ones and drops the gone", async () => {
  const f = patchFixture();
  fullDoodads(f);
  await f.objects.rebuild();
  f.loads.length = 0;
  // As read from the file: new objects for the same entries, one gone (A), one placed (D).
  const next = structuredClone(f.doodads.list.slice(1)) as never[];
  next.push({ id: "D", position: [256, 256, 0], angle: 0.5, scale: [1, 1, 1] } as never);
  f.doodads.list.splice(0, f.doodads.list.length, ...next);
  await f.objects.relist("doodads");
  assert.deepEqual(f.loads, [{ group: "doodads", count: 1 }], "only the placed one loads");
  const patched = drawnOf(f);
  assert.ok(patched.every((d) => d), "every entry of the new list is drawn, picked as itself");
  assert.equal(f.batches.flatMap((b) => b.instances).length, 3, "the gone one is taken out");
  await f.objects.rebuild();
  assert.deepEqual(patched, drawnOf(f));
});

test("a doodad file read again with other special doodads (cliff and cave models by tile) is the full rebuild, which draws them", async () => {
  const f = patchFixture();
  fullDoodads(f);
  await f.objects.rebuild();
  f.loads.length = 0;
  // The same placed doodads, read anew; the file now has specials.
  f.doodads.list.splice(0, f.doodads.list.length, ...structuredClone(f.doodads.list));
  (f.doodads.doc as Record<string, unknown>).specials = [{ id: "ZZZZ", x: 1, y: 1 }];
  await f.objects.relist("doodads");
  assert.ok(f.loads.some((l) => l.group === "specials"), "the specials are loaded");
  assert.ok(f.loads.some((l) => l.group === "doodads" && l.count === 3), "by the full rebuild");
  // Control: read again with the same specials, nothing is loaded.
  f.loads.length = 0;
  f.doodads.list.splice(0, f.doodads.list.length, ...structuredClone(f.doodads.list));
  await f.objects.relist("doodads");
  assert.deepEqual(f.loads, []);
});

test("an object still loading when the file is read again without it isn't drawn after all", async () => {
  const f = patchFixture();
  fullDoodads(f);
  await f.objects.rebuild();
  const made = { id: "D", position: [256, 256, 0], angle: 0, scale: [1, 1, 1] } as never;
  f.doodads.list.push(made);
  const placing = f.objects.patch({ doodads: { add: [made] } });
  // The file as an AI tool wrote it meanwhile: the three that were there, read anew.
  f.doodads.list.splice(0, f.doodads.list.length, ...structuredClone(f.doodads.list.slice(0, 3)));
  await Promise.all([placing, f.objects.relist("doodads")]);
  const drawn = f.batches.flatMap((b) => b.instances).map((i) => i.pick?.placed);
  assert.equal(drawn.length, 3);
  assert.ok(drawn.every((p) => f.doodads.list.includes(p as never)), "each drawn instance is of an entry on the list");
});

test("only a change of place, facing, scale or flags counts as a move", () => {
  const was = { player: 0, variation: 1, scale: [1, 1, 1], position: [0, 0, 0], angle: 0, flags: 2 };
  assert.equal(onlyPoseChanged(was, { ...was, position: [64, 0, 0], angle: 1, scale: [2, 2, 2], flags: 6 }), true);
  assert.equal(onlyPoseChanged(was, { ...was, variation: 2 }), false);
  assert.equal(onlyPoseChanged(was, { ...was, player: 3 }), false);
});
