import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jsonModel, mergeModel, textModel, type Choice } from "./merge";

/** The few matchers these tests use, over node's assert. */
const expect = (actual: unknown) => ({
  toBe: (v: unknown) => assert.equal(actual, v),
  toEqual: (v: unknown) => assert.deepEqual(actual, v),
  toHaveLength: (n: number) => assert.equal((actual as { length: number }).length, n),
  toContain: (v: string) => assert.ok((actual as string).includes(v), `${String(actual)} lacks ${v}`),
  toBeNull: () => assert.equal(actual, null),
  toMatchObject: (v: Record<string, unknown>) => { for (const [k, x] of Object.entries(v)) assert.deepEqual((actual as Record<string, unknown>)[k], x); },
});

const pick = (...c: [number, Choice][]) => new Map<number, Choice>(c);

describe("text merge", () => {
  const base = "a\nb\nc\nd\ne\n";
  it("takes changes that don't meet from both sides", () => {
    const m = textModel(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n");
    expect(m.conflicts).toEqual([]);
    expect(m.render(new Map())).toBe("A\nb\nc\nd\nE\n");
  });
  it("makes a conflict where both change the same line, and the choices make the result", () => {
    const m = textModel(base, "a\nB1\nc\nd\ne\n", "a\nB2\nc\nd\ne\n");
    expect(m.conflicts).toHaveLength(1);
    expect(m.conflicts[0]).toMatchObject({ base: "b\n", ours: "B1\n", theirs: "B2\n" });
    expect(m.render(new Map())).toBe(base);
    expect(m.render(pick([0, "ours"]))).toBe("a\nB1\nc\nd\ne\n");
    expect(m.render(pick([0, "theirs"]))).toBe("a\nB2\nc\nd\ne\n");
    expect(m.render(pick([0, "both"]))).toBe("a\nB1\nB2\nc\nd\ne\n");
    expect(m.render(pick([0, "base"]))).toBe(base);
  });
  it("is no conflict when both made the same change", () => {
    expect(textModel(base, "a\nX\nc\nd\ne\n", "a\nX\nc\nd\ne\n").conflicts).toEqual([]);
  });
  it("conflicts a change against a deletion, and two separate hunks stay apart", () => {
    const m = textModel(base, "a\nb\nC\nd\ne\n", "a\nb\nd\ne\n");
    expect(m.conflicts).toHaveLength(1);
    expect(m.render(pick([0, "theirs"]))).toBe("a\nb\nd\ne\n");
    const two = textModel(base, "A\nb\nc\nd\nE\n", "Z\nb\nc\nd\nY\n");
    expect(two.conflicts).toHaveLength(2);
    expect(two.render(pick([0, "ours"], [1, "theirs"]))).toBe("A\nb\nc\nd\nY\n");
  });
  it("keeps a last line without a line break when both is taken", () => {
    const m = textModel("a\nb", "a\nX", "a\nY");
    expect(m.render(pick([0, "both"]))).toBe("a\nX\nY");
  });
  it("handles empty versions", () => {
    expect(textModel("", "x\n", "x\n").render(new Map())).toBe("x\n");
    expect(textModel("", "x\n", "y\n").conflicts).toHaveLength(1);
  });
});

const units = (list: unknown[]) => JSON.stringify({ format: "w3proj.units/1", units: list }, null, 2) + "\n";
const u = (editorId: number, extra: Record<string, unknown> = {}) => ({ id: "hfoo", editorId, player: 0, ...extra });

describe("structural JSON merge", () => {
  it("merges entries keyed by creation number: different entries changed, added and removed", () => {
    const base = units([u(1), u(2), u(3)]);
    const ours = units([u(1, { player: 1 }), u(2), u(3), u(4)]);
    const theirs = units([u(1), u(2, { player: 2 }), u(5)]);
    const m = jsonModel(base, ours, theirs)!;
    expect(m.conflicts).toEqual([]);
    const out = JSON.parse(m.render(new Map()));
    expect(out.units.map((x: { editorId: number }) => x.editorId)).toEqual([1, 2, 5, 4]);
    expect(out.units[0].player).toBe(1);
    expect(out.units[1].player).toBe(2);
    expect(m.render(new Map()).endsWith("\n")).toBe(true);
  });
  it("conflicts when both changed the same entry's same field, and the choice decides", () => {
    const base = units([u(1), u(2)]);
    const m = jsonModel(base, units([u(1, { player: 1 }), u(2)]), units([u(1, { player: 2 }), u(2)]))!;
    expect(m.conflicts).toHaveLength(1);
    expect(m.conflicts[0].label).toContain("units[1].player");
    expect(JSON.parse(m.render(pick([0, "theirs"]))).units[0].player).toBe(2);
    expect(JSON.parse(m.render(pick([0, "ours"]))).units[0].player).toBe(1);
    expect(JSON.parse(m.render(new Map())).units[0].player).toBe(0);
  });
  it("merges different fields of the same entry", () => {
    const m = jsonModel(units([u(1)]), units([u(1, { player: 1 })]), units([u(1, { angle: 3 })]))!;
    expect(m.conflicts).toEqual([]);
    expect(JSON.parse(m.render(new Map())).units[0]).toMatchObject({ player: 1, angle: 3 });
  });
  it("conflicts a changed entry against a removed one; removing takes it out", () => {
    const m = jsonModel(units([u(1), u(2)]), units([u(1, { player: 1 }), u(2)]), units([u(2)]))!;
    expect(m.conflicts).toHaveLength(1);
    expect(JSON.parse(m.render(pick([0, "theirs"]))).units).toHaveLength(1);
    expect(JSON.parse(m.render(pick([0, "ours"]))).units).toHaveLength(2);
  });
  it("merges object files by id and by modification", () => {
    const file = (custom: unknown[]) => JSON.stringify({ format: "w3proj.objects/1", original: [], custom }, null, 2) + "\n";
    const mod = (field: string, value: number) => ({ field, type: "int", level: 0, data: 0, value });
    const o1 = (mods: unknown[]) => ({ base: "hfoo", id: "h000", mods });
    const base = file([o1([mod("ua1b", 1)])]);
    const m = jsonModel(base, file([o1([mod("ua1b", 1), mod("uhpm", 5)])]), file([o1([mod("ua1b", 2)]), { base: "hpea", id: "h001", mods: [] }]))!;
    expect(m.conflicts).toEqual([]);
    const out = JSON.parse(m.render(new Map()));
    expect(out.custom.map((c: { id: string }) => c.id)).toEqual(["h000", "h001"]);
    expect(out.custom[0].mods.map((x: { field: string; value: number }) => `${x.field}=${x.value}`)).toEqual(["ua1b=2", "uhpm=5"]);
  });
  it("treats arrays without a key as one value", () => {
    const f = (a: number[]) => JSON.stringify({ list: a });
    expect(jsonModel(f([1, 2]), f([1, 3]), f([1, 2, 4]))!.conflicts).toHaveLength(1);
    expect(jsonModel(f([1, 2]), f([1, 3]), f([1, 2]))!.conflicts).toEqual([]);
  });
  it("leaves reordered entries to the user", () => {
    const m = jsonModel(units([u(1), u(2)]), units([u(2), u(1)]), units([u(1), u(2, { player: 3 })]))!;
    expect(m.conflicts).toHaveLength(1);
  });
  it("falls back to text when it can't carry the file", () => {
    expect(jsonModel("{", "{}", "{}")).toBeNull();
    expect(jsonModel('{"a":1234567890123456789}', '{"a":1}', '{"a":2}')).toBeNull();
    expect(jsonModel("", "{}", "{}")).toBeNull();
    expect(mergeModel("x.json", "{", "{}", "{}").kind).toBe("text");
    expect(mergeModel("x.txt", "a\n", "b\n", "a\n").kind).toBe("text");
    expect(mergeModel("x.json", units([u(1)]), units([u(1)]), units([u(1)])).kind).toBe("json");
  });
});
