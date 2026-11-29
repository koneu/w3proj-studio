import { test } from "node:test";
import assert from "node:assert/strict";
import { byTypeId, editorSort } from "./editorsort";

/** The places in the file's order that the sort puts first, second, …: what the World Editor's script shows. */
const order = (ids: string[]) => editorSort(ids.map((id, at) => ({ id, at })), byTypeId).map((o) => o.at);

test("a short run (8 or fewer) comes out as the World Editor's selection sort leaves it", () => {
  // The created destructables of the game's maps, as type ids in war3map.doo's order, and where the World Editor's
  // CreateAllDestructables has them: NightElfX06Interlude (two ITcr), HumanX04Interlude (three ATtr), Undead06
  // (Reforged: two WTtw and an LOcg).
  assert.deepEqual(order(["ITcr", "ITcr"]), [1, 0]);
  assert.deepEqual(order(["ATtr", "ATtr", "ATtr"]), [1, 2, 0]);
  assert.deepEqual(order(["WTtw", "WTtw", "LOcg"]), [2, 1, 0]);
});

test("a longer run goes through the World Editor's partitioning", () => {
  // UndeadX03 (classic): 12 created destructables.
  const ids = ["LOcg", "LTcr", "LTcr", "LTbx", "LTg1", "LTcr", "LTcr", "OTsp", "LTbr", "LTbr", "LTbx", "LTcr"];
  const want = [0, 9, 8, 10, 3, 6, 1, 5, 2, 11, 4, 7];
  assert.deepEqual(order(ids), want);
  // Control: a stable sort by type id gives another order, so the test tells the two apart.
  const stable = ids.map((id, at) => ({ id, at })).sort(byTypeId).map((o) => o.at);
  assert.notDeepEqual(stable, want);
});

test("it sorts: every type in order, nothing lost, the input left alone", () => {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (const n of [0, 1, 2, 8, 9, 10, 33, 200, 1000]) {
    const ids = Array.from({ length: n }, () => ["ATtr", "LTlt", "LTbr", "ZZzz", "BTsc"][next() % 5]);
    const input = ids.map((id, at) => ({ id, at }));
    const copy = input.slice();
    const out = editorSort(input, byTypeId);
    assert.deepEqual(input, copy);
    assert.deepEqual(out.map((o) => o.id), ids.slice().sort());
    assert.deepEqual(out.map((o) => o.at).sort((a, b) => a - b), ids.map((_, at) => at));
  }
});
