import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatNumber, parseTooltip, renderTooltip, type TooltipRef } from "./tooltip";

const none = () => undefined;
const texts = (lines: ReturnType<typeof parseTooltip>) => lines.map((l) => l.map((r) => r.text).join(""));

describe("parseTooltip", () => {
  it("splits colours, |n and real line breaks into lines", () => {
    const lines = parseTooltip("a|cffFF0303red|rb|nc\nd", none);
    assert.deepEqual(lines, [[{ text: "a" }, { text: "red", color: "FF0303" }, { text: "b" }], [{ text: "c" }], [{ text: "d" }]]);
  });
  it("lets an unclosed colour last to the end, over line breaks, and a new colour replace the old", () => {
    const lines = parseTooltip("|cff112233a|n|cff445566b", none);
    assert.deepEqual(lines, [[{ text: "a", color: "112233" }], [{ text: "b", color: "445566" }]]);
    assert.deepEqual(parseTooltip("|cff112233a|nb", none), [[{ text: "a", color: "112233" }], [{ text: "b", color: "112233" }]]);
  });
  it("takes |r without a colour as nothing", () => {
    assert.deepEqual(parseTooltip("a|rb", none), [[{ text: "a" }, { text: "b" }]]);
  });
  it("resolves a reference with a level, as a number without float noise", () => {
    const seen: TooltipRef[] = [];
    const lines = parseTooltip("Deals <A000,DataA1> damage.", (r) => { seen.push(r); return 0.1 + 0.2; });
    assert.deepEqual(texts(lines), ["Deals 0.3 damage."]);
    assert.deepEqual(seen.map((r) => [r.id, r.name, r.field, r.level, r.percent]), [["A000", "DataA1", "DataA", 1, false]]);
  });
  it("resolves a reference without a level, and a text value as it is", () => {
    const seen: TooltipRef[] = [];
    assert.deepEqual(texts(parseTooltip("<hfoo,Name> <hfoo,Cool>", (r) => { seen.push(r); return r.field === "Name" ? "Footman" : 4; })), ["Footman 4"]);
    assert.deepEqual(seen.map((r) => [r.field, r.level]), [["Name", null], ["Cool", null]]);
  });
  it("shows ,% as the value times 100", () => {
    assert.deepEqual(texts(parseTooltip("Slows by <AUts,DataA1,%>%.", () => 0.25)), ["Slows by 25%."]);
    assert.deepEqual(texts(parseTooltip("<AUts,DataA1,%>", () => "0.07")), ["7"]);
    assert.deepEqual(texts(parseTooltip("<AUts,DataA1,%>", () => "text")), ["text"]);
  });
  it("keeps the colour around a reference", () => {
    assert.deepEqual(parseTooltip("|cffFF0303<A000,Dur1>|r s", () => 5), [[{ text: "5", color: "FF0303" }, { text: " s" }]]);
  });
  it("leaves a reference nobody knows as written and marks it", () => {
    assert.deepEqual(parseTooltip("x <A000,Nope1> y", none), [[{ text: "x " }, { text: "<A000,Nope1>", unresolved: true }, { text: " y" }]]);
    assert.deepEqual(parseTooltip("<A000,Dur1>", () => null), [[{ text: "<A000,Dur1>", unresolved: true }]]);
  });
  it("leaves text that only looks like a reference alone", () => {
    assert.deepEqual(texts(parseTooltip("a <b> <A000> <A00,X1> <A000,1x>", () => 9)), ["a <b> <A000> <A00,X1> <A000,1x>"]);
  });
  it("gives one empty line for no text, and an empty line between breaks", () => {
    assert.deepEqual(parseTooltip("", none), [[]]);
    assert.deepEqual(texts(parseTooltip("a|n|nb", none)), ["a", "", "b"]);
  });
});

describe("formatNumber", () => {
  it("trims zeros and float noise", () => {
    assert.equal(formatNumber(2.5), "2.5");
    assert.equal(formatNumber(100), "100");
    assert.equal(formatNumber(0.1 * 3), "0.3");
    assert.equal(formatNumber(-0.00001), "0");
  });
});

// A minimal stand-in for the DOM: the renderer only creates elements and appends them.
class FakeEl {
  children: FakeEl[] = [];
  style: Record<string, string> = {};
  className = "";
  textContent = "";
  constructor(readonly tag: string, readonly ownerDocument: { createElement(t: string): FakeEl }) {}
  append(c: FakeEl) { this.children.push(c); }
  replaceChildren() { this.children = []; }
}
const fakeDoc = { createElement: (t: string): FakeEl => new FakeEl(t, fakeDoc) };

describe("renderTooltip", () => {
  it("draws nested and unclosed colours, |n as a break, and the text as text", () => {
    const el = fakeDoc.createElement("div");
    renderTooltip(parseTooltip("<b>x</b>|cffFF0000a|cff00FF00b|rc|nd|cff112233e", none), el as unknown as HTMLElement, "FFFFFF");
    assert.deepEqual(el.children.map((c) => c.tag), ["span", "span", "span", "span", "br", "span", "span"]);
    assert.deepEqual(el.children.map((c) => c.textContent), ["<b>x</b>", "a", "b", "c", "", "d", "e"]);
    assert.deepEqual(el.children.map((c) => c.style.color), ["#FFFFFF", "#FF0000", "#00FF00", "#FFFFFF", undefined, "#FFFFFF", "#112233"]);
  });
});
