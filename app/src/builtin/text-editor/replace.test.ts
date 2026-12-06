import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { docChangeBetween, replaceBetween } from "./replace";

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

test("docChangeBetween counts a line break as one place, as the editor's document does", () => {
  for (const eol of ["\r\n", "\n", "\r"]) {
    const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `STRING ${i}${i === 5 ? tag : ""}`).join(eol);
    const pairs: [string, string][] = [
      [lines(70, ""), `${lines(70, "")}${eol}STRING 99${eol}{${eol}new${eol}}`],
      [lines(70, "x"), lines(70, "yy")],
      [lines(70, ""), lines(3, "")],
      [`a${eol}b`, `a${eol}${eol}b`],
      [`a${eol}${eol}b`, `a${eol}b`],
      [`a\r${eol}b`, `a\r\n${eol}b`],
      ["", `x${eol}y`],
      [`x${eol}y`, ""],
    ];
    for (const [cur, next] of pairs) {
      const state = EditorState.create({ doc: cur, extensions: [EditorState.lineSeparator.of(eol)] });
      assert.equal(state.sliceDoc(), cur);
      const c = docChangeBetween(cur, next, eol);
      const after = c ? state.update({ changes: c }).state : state;
      assert.equal(after.sliceDoc(), next, `${JSON.stringify(eol)}: ${JSON.stringify(cur.slice(0, 20))} -> ${JSON.stringify(next.slice(0, 20))}`);
      // The lines as the editor would make them on opening the new text.
      const fresh = EditorState.create({ doc: next, extensions: [EditorState.lineSeparator.of(eol)] });
      assert.equal(after.doc.lines, fresh.doc.lines);
    }
  }
});
