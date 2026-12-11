import assert from "node:assert/strict";
import { test } from "node:test";
import { spliceJson } from "./jsonsplice";

const TEXT = `\u{feff}{
  "format": "w3proj.units/1",
  "units": [
    {"id":"h001","position":[1.50,  -0,1e3],"skinId":"h001","unknownField":{"deep":["h001", 7]}},
    {
      "id": "hfoo", "escaped": "a\\u0041\\"b", "n": 12345678901234567890
    }
  ]
}
`;

test("spliceJson: unchanged gives null; changed strings are the only bytes that change", () => {
  const d = spliceJson<{ units: { id: string; skinId?: string; unknownField?: { deep: unknown[] } }[] }>(TEXT);
  assert.equal(d.text(), null);
  d.doc.units[0].id = "h009";
  d.doc.units[0].skinId = "h009";
  (d.doc.units[0].unknownField!.deep as string[])[0] = "q\"x";
  const out = d.text()!;
  assert.equal(out, TEXT.replace(`"id":"h001"`, `"id":"h009"`).replace(`"skinId":"h001"`, `"skinId":"h009"`).replace(`["h001", 7]`, `["q\\"x", 7]`));
  // Numbers as written, the byte order mark, an escaped string not touched, the key order: all as they were.
  assert.ok(out.startsWith("\u{feff}{") && out.includes("[1.50,  -0,1e3]") && out.includes("12345678901234567890") && out.includes(`"a\\u0041\\"b"`));
  assert.deepEqual(JSON.parse(out.slice(1)).units[0].unknownField.deep, ["q\"x", 7]);
});

test("spliceJson: a change of anything but a string value is refused", () => {
  const cases: ((doc: Record<string, unknown> & { units: Record<string, unknown>[] }) => void)[] = [
    (doc) => { doc.units[0].id = 5; },
    (doc) => { doc.units[0].added = "x"; },
    (doc) => { delete doc.units[1].escaped; },
    (doc) => { doc.units.pop(); },
    (doc) => { doc.units[1].n = 1; },
  ];
  for (const change of cases) {
    const d = spliceJson<Record<string, unknown> & { units: Record<string, unknown>[] }>(TEXT);
    change(d.doc);
    assert.throws(() => d.text(), /Only string values/);
  }
});

test("spliceJson: a key given twice keeps the last, as JSON.parse; __proto__ is a plain key", () => {
  const d = spliceJson<Record<string, string>>(`{"a":"1","a":"2","__proto__":"p"}`);
  assert.deepEqual({ ...d.doc }, JSON.parse(`{"a":"1","a":"2","__proto__":"p"}`));
  d.doc.a = "3";
  assert.equal(d.text(), `{"a":"1","a":"3","__proto__":"p"}`);
  assert.equal(Object.getPrototypeOf(d.doc), Object.prototype);
});

test("spliceJson: what isn't JSON throws, quickly, and never hangs (hostile input)", () => {
  const bad = ["", "{", "[1,]", "{\"a\" 1}", "\"abc", "\"a\u0001\"", "{} x", "nul", "[".repeat(600) + "]".repeat(600), "{\"a\":01}", "[1e]"];
  for (const t of bad) assert.throws(() => spliceJson(t), /Not JSON/, JSON.stringify(t.slice(0, 20)));
  // A long run of nesting just under the limit and a big flat text are read in time.
  const started = Date.now();
  spliceJson("[".repeat(500) + "]".repeat(500));
  spliceJson(JSON.stringify(Array.from({ length: 50_000 }, (_, i) => ({ id: `x${i}`, v: i }))));
  // Random bytes: an error or a value, never a hang.
  let seed = 7;
  for (let i = 0; i < 300; i++) {
    const chars = Array.from({ length: 40 }, () => "{}[]\",:0123456789aeflnrstu \\-.".charAt((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 32)).join("");
    try { spliceJson(chars); } catch (e) { assert.ok(e instanceof Error); }
  }
  assert.ok(Date.now() - started < 5000);
});
