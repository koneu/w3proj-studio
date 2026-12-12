// Change Object Id and Rename Variable with editors holding unsaved changes (rename.ts saveFirst): the user is asked
// about exactly those files, they are saved through their editors before anything is read, and nothing happens when
// the user says no or a file stays unsaved.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { saveFirst } from "./rename";

/** Editors with `unsaved` files (`viewOnly`: of those, the ones whose only change is view state); the question answered
 *  with `answer`; `stuck`: files whose save leaves them unsaved. */
function editors(unsaved: string[], answer: string | undefined, opts: { viewOnly?: string[]; stuck?: string[] } = {}) {
  const state = { unsaved: [...unsaved], saved: [] as string[], asked: [] as string[] };
  const w3 = {
    editors: {
      unsavedPaths: () => [...state.unsaved],
      saveViewOnly: async () => { const v = state.unsaved.filter((p) => opts.viewOnly?.includes(p)); state.unsaved = state.unsaved.filter((p) => !v.includes(p)); return v.length; },
      save: async (p: string) => { state.saved.push(p); if (!opts.stuck?.includes(p)) state.unsaved = state.unsaved.filter((x) => x !== p); return 1; },
    },
    window: { showWarning: async (text: string) => { state.asked.push(text); return answer; } },
  } as unknown as W3Api;
  return { w3, state };
}

test("nothing unsaved (or only view state): no question, the rename goes on", async () => {
  const { w3, state } = editors(["map/war3map.w3e.txt"], undefined, { viewOnly: ["map/war3map.w3e.txt"] });
  assert.equal(await saveFirst(w3, "Change Object Id h001"), true);
  assert.deepEqual([state.asked, state.saved], [[], []]);
});

test("unsaved editors: asked naming exactly those files; agreed, each is saved through its editor before the rename", async () => {
  const { w3, state } = editors(["map/war3map.w3u.json", "map/triggers"], "Save and Continue");
  assert.equal(await saveFirst(w3, "Change Object Id h001"), true);
  assert.equal(state.asked.length, 1);
  assert.match(state.asked[0], /^Change Object Id h001: map\/war3map\.w3u\.json, map\/triggers have unsaved changes/);
  assert.deepEqual(state.saved, ["map/war3map.w3u.json", "map/triggers"]);
  assert.deepEqual(state.unsaved, []);
});

test("the user says no: nothing is saved, the rename stops", async () => {
  for (const answer of ["Cancel", undefined]) {
    const { w3, state } = editors(["map/war3map.w3u.json"], answer);
    assert.equal(await saveFirst(w3, "Rename Variable Score"), false);
    assert.deepEqual(state.saved, []);
    assert.deepEqual(state.unsaved, ["map/war3map.w3u.json"]);
  }
});

test("a file still unsaved after its save stops the rename, naming it", async () => {
  const { w3 } = editors(["map/war3map.w3u.json", "map/war3map.w3i.json"], "Save and Continue", { stuck: ["map/war3map.w3i.json"] });
  await assert.rejects(saveFirst(w3, "Change Object Id h001"), /Not changed: map\/war3map\.w3i\.json still has unsaved changes/);
});
