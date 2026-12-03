// The Output panel keeps the last 5000 lines of each channel, in memory and in the page: a channel that is shown
// while it logs for a long session (a game's or a tool's log) doesn't grow the page's text without end.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OutputPanel } from "./output";

/** Just enough of an element: children (text nodes count), textContent, and the attributes h() sets. */
class FakeElement {
  className = "";
  hidden = false;
  value = "";
  scrollTop = 0;
  scrollHeight = 0;
  style: Record<string, string> = {};
  childNodes: unknown[] = [];
  addEventListener() {}
  setAttribute() {}
  append(...nodes: unknown[]) { this.childNodes.push(...nodes); }
  get textContent() { return this.childNodes.map((n) => (typeof n === "string" ? n : (n as { data?: string }).data ?? "")).join(""); }
  set textContent(t: string) { this.childNodes = t ? [t] : []; }
}

const g = globalThis as Record<string, unknown>;
const saved: [string, PropertyDescriptor | undefined][] = [];
before(() => {
  const fakes: [string, unknown][] = [
    ["document", { createElement: () => new FakeElement(), createTextNode: (data: string) => ({ data }) }],
    ["HTMLTextAreaElement", class {}],
  ];
  for (const [k, v] of fakes) { saved.push([k, Object.getOwnPropertyDescriptor(g, k)]); g[k] = v; }
});
after(() => {
  for (const [k, desc] of saved) {
    if (desc) Object.defineProperty(g, k, desc);
    else delete g[k];
  }
});

/** The panel's text body (the <pre>). */
const bodyOf = (panel: OutputPanel) => (panel as unknown as { body: FakeElement }).body;

test("a shown channel's page text keeps to the last 5000 lines, as its memory does", () => {
  const panel = new OutputPanel();
  const log = panel.channel("Log");
  for (let i = 0; i < 20_000; i++) log.append(`line ${i}`);
  const body = bodyOf(panel);
  const lines = body.textContent.split("\n").filter(Boolean);
  assert.ok(lines.length <= 5500, `the page holds ${lines.length} lines`);
  assert.ok(body.childNodes.length <= 5500, `the page holds ${body.childNodes.length} text nodes`);
  assert.match(lines[lines.length - 1], /line 19999$/, "the newest line is shown last");
  assert.ok(lines.length >= 5000 && /line 15000$/.test(lines[lines.length - 5000]), "the last 5000 lines are all there");
});

test("control: below the cap every line is shown, in order", () => {
  const panel = new OutputPanel();
  const log = panel.channel("Log");
  for (let i = 0; i < 10; i++) log.append(`line ${i}`);
  const lines = bodyOf(panel).textContent.split("\n").filter(Boolean);
  assert.equal(lines.length, 10);
  assert.match(lines[0], /line 0$/);
});
