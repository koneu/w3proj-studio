import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceBetween } from "./replace";

const apply = (s: string, c: { from: number; to: number; insert: string } | null) => (c ? s.slice(0, c.from) + c.insert + s.slice(c.to) : s);

test("replaceBetween is the one change from a text to another", () => {
  assert.equal(replaceBetween("same", "same"), null);
  const cur = "call RemoveRect(gg_rct_Gate)\ncall X(gg_rct_Gate)";
  const next = "call RemoveRect(gg_rct_Door)\ncall X(gg_rct_Door)";
  const c = replaceBetween(cur, next);
  assert.deepEqual(c, { from: 23, to: 47, insert: "Door)\ncall X(gg_rct_Door" });
  assert.equal(apply(cur, c), next);
  for (const [a, b] of [["", "x"], ["x", ""], ["abc", "abcabc"], ["abcabc", "abc"], ["aXa", "aa"], ["aa", "aXa"]]) assert.equal(apply(a, replaceBetween(a, b)), b, `${a} -> ${b}`);
});
