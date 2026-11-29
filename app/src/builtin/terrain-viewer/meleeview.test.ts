import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMelee, type MeleeFacts, type MeleeUnit } from "./meleecheck";
import { findingKey, meleeView } from "./meleeview";

type Point = [number, number];
const unit = (id: string, x: number, y: number, more: Partial<MeleeUnit> = {}): MeleeUnit => ({ id, x, y, player: 24, acquisition: -2, drops: true, ...more });
const neutral = (id: string, x: number, y: number) => unit(id, x, y, { player: 27, acquisition: -1, drops: false });
const facts = (routes: MeleeFacts["routes"] = [], unitSize?: number): MeleeFacts => ({
  units: [unit("sloc", -5000, 0, { player: 0 }), unit("sloc", 5000, 0, { player: 0 }), neutral("ngol", -5000, 776), neutral("ngol", 5000, -776), neutral("ngol", 0, 3000), neutral("ngol", 1000, -3000)],
  trees: [[-5000, 600], [5000, 600]], level: () => 1, sight: () => 600, routes, callForHelp: 600, shopNotify: 900, ...(unitSize ? { unitSize } : {}),
});
const walk = (from: number, to: Point, length: number) => ({ name: `Start ${from + 1} to the mine at ${to[0]}, ${to[1]}`, points: [] as Point[], from, to, length });

test("a walk balance finding names the starts, mines and both lengths, so check_path can reproduce it", () => {
  const r = checkMelee(facts([walk(0, [0, 3000], 5000), walk(1, [1000, -3000], 5659)], 31));
  const hit = r.findings.find((x) => x.rule === "balance" && /mine differs/.test(x.message));
  assert.ok(hit);
  assert.match(hit.message, /differs by 659/);
  assert.match(hit.message, /start 1 at -5000, 0 to the mine at 0, 3000: 5000/);
  assert.match(hit.message, /start 2 at 5000, 0 to the mine at 1000, -3000: 5659/);
  assert.deepEqual(hit.compares, [
    { start: [-5000, 0], to: [0, 3000], value: 5000, unitSize: 31 },
    { start: [5000, 0], to: [1000, -3000], value: 5659, unitSize: 31 },
  ]);
  // The control: an even walk has no finding.
  assert.ok(!checkMelee(facts([walk(0, [0, 3000], 5000), walk(1, [1000, -3000], 5100)])).findings.some((x) => /mine differs/.test(x.message)));
});

test("a measure's balance finding names what each start has", () => {
  const f = facts();
  const uneven = { ...f, trees: [[-5000, 550], [5000, 1300]] as Point[] };
  const hit = checkMelee(uneven).findings.find((x) => x.rule === "balance" && /nearest tree/.test(x.message));
  assert.ok(hit);
  assert.equal(hit.compares?.length, 2);
  assert.match(hit.message, /start 1 at -5000, 0 has 550, start 2 at 5000, 0 has 1300/);
});

test("summary findings drops the accuracy notes and per-camp rings; changes gives what is new and gone", () => {
  const full = checkMelee(facts([walk(0, [0, 3000], 5000), walk(1, [1000, -3000], 5659)]));
  assert.equal(meleeView(full, undefined, null), full);
  const lean = meleeView(full, "findings", null) as Record<string, unknown> & { measures: Record<string, unknown> };
  assert.equal("accuracy" in lean, false);
  assert.equal("campRings" in lean.measures, false);
  assert.deepEqual(lean.findings, full.findings);
  assert.ok(JSON.stringify(lean).length < JSON.stringify(full).length);

  const none = meleeView(full, "changes", null) as { findings: unknown[]; note: string };
  assert.equal(none.findings.length, full.findings.length);
  assert.match(none.note, /No earlier run/);
  const fixed = checkMelee(facts([walk(0, [0, 3000], 5000), walk(1, [1000, -3000], 5100)]));
  const diff = meleeView(fixed, "changes", full.findings) as { new: { message: string }[]; gone: { message: string }[]; unchanged: number };
  assert.ok(diff.gone.some((x) => /mine differs/.test(x.message)));
  assert.equal(diff.new.length, 0);
  assert.equal(diff.unchanged, fixed.findings.length);
  // The control: the same run twice has nothing new or gone.
  const same = meleeView(full, "changes", full.findings) as { new: unknown[]; gone: unknown[] };
  assert.deepEqual([same.new.length, same.gone.length], [0, 0]);
  assert.equal(findingKey(full.findings[0]), findingKey(full.findings[0]));
  assert.throws(() => meleeView(full, "short", null), /summary must be/);
});
