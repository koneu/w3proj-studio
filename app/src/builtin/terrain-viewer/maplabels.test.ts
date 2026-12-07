import assert from "node:assert/strict";
import { test } from "node:test";
import { keepLabels, placeLabel, type LabelSpec, type MapLabel } from "./maplabels";

const spec = (text: string, x = 0, rgb?: [number, number, number]): LabelSpec => ({ x, y: 0, text, rgb });
function labelsOf() {
  let made = 0, now: MapLabel<{ n: number }>[] = [];
  return { set(list: LabelSpec[]) { const before = made, r = keepLabels(now, list, () => ({ n: ++made })); now = r.labels; return { made: made - before, same: r.same, els: now.map((l) => l.el.n), x: now.map((l) => l.x) }; } };
}

test("a name that only moves keeps its element; a new text or colour gets another", () => {
  const l = labelsOf();
  assert.deepEqual(l.set([spec("a"), spec("b"), spec("b")]), { made: 3, same: false, els: [1, 2, 3], x: [0, 0, 0] });
  assert.deepEqual(l.set([spec("a"), spec("b", 5), spec("b")]), { made: 0, same: true, els: [1, 2, 3], x: [0, 5, 0] });
  assert.deepEqual(l.set([spec("a"), spec("c"), spec("b")]), { made: 1, same: false, els: [1, 4, 2], x: [0, 0, 0] });
  assert.deepEqual(l.set([spec("a", 0, [1, 2, 3]), spec("c"), spec("b")]).made, 1);
});

test("one added, one removed, another order: the rest keep theirs, each element is used once, and the page is told", () => {
  const l = labelsOf();
  l.set([spec("a"), spec("b"), spec("c")]);
  assert.deepEqual(l.set([spec("b"), spec("c")]), { made: 0, same: false, els: [2, 3], x: [0, 0] });
  assert.deepEqual(l.set([spec("c"), spec("b")]), { made: 0, same: false, els: [3, 2], x: [0, 0] });
  assert.deepEqual(l.set([spec("c"), spec("c"), spec("b")]), { made: 1, same: false, els: [3, 4, 2], x: [0, 0, 0] });
  assert.deepEqual(l.set([]), { made: 0, same: false, els: [], x: [] });
});

test("an element is only written to when its place in the view changed", () => {
  let writes = 0, hidden = false, transform = "";
  const el = { get hidden() { return hidden; }, set hidden(v) { writes++; hidden = v; }, style: { get transform() { return transform; }, set transform(v: string) { writes++; transform = v; } } };
  placeLabel(el, [10.2, 20]);
  assert.match(transform, /translate\(10px, 20px\)$/);
  const first = writes;
  placeLabel(el, [10.4, 20]);
  assert.equal(writes, first);
  placeLabel(el, null);
  assert.equal(hidden, true);
  placeLabel(el, [10, 20]);
  assert.equal(hidden, false);
});
