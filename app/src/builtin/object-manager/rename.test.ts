// Change Object Id and Rename Variable with editors holding unsaved changes (rename.ts saveFirst): editors whose state
// can take the change stay as they are and are handed on; about the others the user is asked, naming exactly those
// files, they are saved through their editors before anything is read, and nothing happens when the user says no or a
// file stays unsaved.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { LiveModel, W3Api } from "../../extensions/api";
import { saveFirst } from "./rename";

/** Editors with `unsaved` files (`viewOnly`: of those, the ones whose only change is view state; `live`: those with a
 *  state of their own, by kind); the question answered with `answer`; `stuck`: files whose save leaves them unsaved. */
function editors(unsaved: string[], answer: string | undefined, opts: { viewOnly?: string[]; stuck?: string[]; live?: Record<string, LiveModel["kind"]> } = {}) {
  const state = { unsaved: [...unsaved], saved: [] as string[], asked: [] as string[] };
  const models = new Map(Object.entries(opts.live ?? {}).map(([p, kind]): [string, LiveModel] => [p, { kind, paths: [p], read: () => null, apply: () => ({ undoable: () => false, undo: () => false }) }]));
  const w3 = {
    editors: {
      unsavedPaths: () => [...state.unsaved],
      saveViewOnly: async () => { const v = state.unsaved.filter((p) => opts.viewOnly?.includes(p)); state.unsaved = state.unsaved.filter((p) => !v.includes(p)); return v.length; },
      save: async (p: string) => { state.saved.push(p); if (!opts.stuck?.includes(p)) state.unsaved = state.unsaved.filter((x) => x !== p); return 1; },
      live: (p: string) => (state.unsaved.includes(p) ? models.get(p) ?? null : null),
    },
    window: { showWarning: async (text: string) => { state.asked.push(text); return answer; } },
  } as unknown as W3Api;
  return { w3, state, models };
}

test("nothing unsaved (or only view state): no question, the rename goes on", async () => {
  const { w3, state } = editors(["map/war3map.w3e.txt"], undefined, { viewOnly: ["map/war3map.w3e.txt"] });
  assert.deepEqual(await saveFirst(w3, "Change Object Id h001"), new Map());
  assert.deepEqual([state.asked, state.saved], [[], []]);
});

test("unsaved editors whose state takes the change: no question, nothing saved, handed on by path", async () => {
  const live = { "map/war3map.w3u.json": "objects", "map/triggers": "triggers", "map/Lib.j": "text" } as const;
  const { w3, state, models } = editors(Object.keys(live), undefined, { live });
  const taken = await saveFirst(w3, "Change Object Id h001");
  assert.deepEqual([...taken!.keys()], ["map/war3map.w3u.json", "map/triggers", "map/lib.j"]);
  assert.equal(taken!.get("map/lib.j"), models.get("map/Lib.j"));
  assert.deepEqual([state.asked, state.saved, state.unsaved], [[], [], Object.keys(live)]);
});

test("unsaved editors that can't take it: asked naming exactly those files; agreed, each is saved through its editor before the rename", async () => {
  const { w3, state } = editors(["map/war3map.w3u.json", "map/war3map.w3e", "map/triggers/header.j"], "Save and Continue", { live: { "map/war3map.w3u.json": "objects", "map/triggers/header.j": "text" } });
  const taken = await saveFirst(w3, "Change Object Id h001");
  assert.equal(state.asked.length, 1);
  assert.match(state.asked[0], /^Change Object Id h001: map\/war3map\.w3e, map\/triggers\/header\.j have unsaved changes in an editor the rename can't change: save them first\?$/);
  assert.deepEqual(state.saved, ["map/war3map.w3e", "map/triggers/header.j"]);
  assert.deepEqual(state.unsaved, ["map/war3map.w3u.json"]);
  assert.deepEqual([...taken!.keys()], ["map/war3map.w3u.json"]);
});

test("the user says no: nothing is saved, the rename stops", async () => {
  for (const answer of ["Cancel", undefined]) {
    const { w3, state } = editors(["map/war3map.w3e"], answer);
    assert.equal(await saveFirst(w3, "Rename Variable Score"), null);
    assert.deepEqual(state.saved, []);
    assert.deepEqual(state.unsaved, ["map/war3map.w3e"]);
  }
});

test("a file still unsaved after its save stops the rename, naming it", async () => {
  const { w3 } = editors(["map/war3map.w3e", "map/war3map.w3i.json"], "Save and Continue", { stuck: ["map/war3map.w3i.json"] });
  await assert.rejects(saveFirst(w3, "Change Object Id h001"), /Not changed: map\/war3map\.w3i\.json still has unsaved changes/);
});
