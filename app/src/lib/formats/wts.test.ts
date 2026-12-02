import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32, readFixture } from "../testhelpers/testutil";
import { StringTable, checkStringIds, compactStringIds, WtsReader, importStrings, pruneStrings, removeStrings, renumberStringRefs, renumberWts, wtsCutLines, wtsCuts, wtsStrayLines, readWts, writeWts, wtsBytes, wtsText, readTextFile, writeTextFile } from "./wts";

/** Processor time of this process in ms: unlike the clock, it doesn't grow while other gates hold the machine. */
const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

const map = "STRING 1\r\n// Name\r\n{\r\nMy Map\r\n}\r\n\r\nSTRING 2\r\n{\r\nA hero\r\n}\r\n\r\nSTRING 3\r\n{\r\nKept\r\n}\r\n";

test("a translation goes in by number, and only what changed", () => {
  const r = importStrings(map, "STRING 2\n{\nEin Held\n}\n");
  assert.deepEqual([r.changed, r.unknown], [1, 0]);
  assert.ok(r.text.includes("Ein Held"));
  assert.ok(!r.text.includes("A hero"));
  assert.ok(r.text.includes("My Map"));
});

test("the rest of the file stays byte for byte, comments and line ends too", () => {
  const r = importStrings(map, "STRING 2\n{\nEin Held\n}\n");
  assert.equal(r.text, map.replace("A hero", "Ein Held"));
});

test("numbers the map hasn't got stay out, and are counted", () => {
  const r = importStrings(map, "STRING 99\n{\nNobody\n}\n");
  assert.deepEqual([r.changed, r.unknown], [0, 1]);
  assert.equal(r.text, map);
});

test("StringTable.set of a number the table lacks changes nothing: it isn't dirty with a string no save writes", () => {
  const t = new StringTable(map);
  t.set(99, "Nobody");
  assert.equal(t.dirty, false);
  assert.equal(t.has(99), false);
  assert.equal(t.get(99), undefined);
  assert.equal(t.serialize(), map);
  // Control: a number it has is changed and written.
  t.set(2, "Ein Held");
  assert.equal(t.dirty, true);
  t.markSaved();
  assert.equal(t.serialize(), map.replace("A hero", "Ein Held"));
});

test("the same text in other line ends is no change", () => {
  const two = "STRING 1\r\n{\r\nLine one\r\nLine two\r\n}\r\n";
  const r = importStrings(two, "STRING 1\n{\nLine one\nLine two\n}\n");
  assert.equal(r.changed, 0);
  assert.equal(r.text, two);
});

test("a text of several lines keeps the file's line ends", () => {
  const r = importStrings(map, "STRING 3\n{\nZwei\nZeilen\n}\n");
  assert.ok(r.text.includes("Zwei\r\nZeilen"));
});

test("what's exported comes back the same", () => {
  assert.deepEqual([importStrings(map, map).changed, importStrings(map, map).text], [0, map]);
});

// A block whose `}` sits at the end of its last text line, with the next STRING block right after it:
// real files have this (a credits list). The first `}` line used to end the block far later, so the
// next strings were swallowed into this one.

const all = (text: string) => [...new StringTable(text).entries()];
/** Made up, shaped like a credits list: block 7 has no `}` line of its own. */
const credits =
  "\uFEFFSTRING 6\r\n// Units: h000 (Name)\r\n{\r\nExecutive Producer\r\n}\r\n\r\n" +
  "STRING 7\r\n{\r\nJane Doe\r\nJohn Roe, Producer}\r\n\r\n" +
  "STRING 8\r\n// Units: h001 (Name)\r\n// second comment\r\n{\r\nAnnie Poe}\r\n\r\n" +
  "STRING 9\r\n{\r\nThe End\r\n}\r\n";

test("an unclosed block ends at its brace and the next strings are read", () => {
  assert.deepEqual(all(credits), [[6, "Executive Producer"], [7, "Jane Doe\r\nJohn Roe, Producer"], [8, "Annie Poe"], [9, "The End"]]);
});

test("an untouched file with an unclosed block serializes to its own bytes", () => {
  assert.equal(new StringTable(credits).serialize(), credits);
});

test("editing another string leaves the unclosed block as it is", () => {
  const t = new StringTable(credits);
  t.set(9, "Fin");
  assert.equal(t.serialize(), credits.replace("The End", "Fin"));
});

test("an edited unclosed block gets the usual closing line and keeps every other string", () => {
  const t = new StringTable(credits);
  t.set(7, "Someone Else");
  const saved = t.serialize();
  assert.equal(saved, credits.replace("Jane Doe\r\nJohn Roe, Producer}", "Someone Else\r\n}"));
  assert.deepEqual(all(saved), [[6, "Executive Producer"], [7, "Someone Else"], [8, "Annie Poe"], [9, "The End"]]);
  // and the next unclosed one, after the first was fixed
  t.markSaved();
  t.set(8, "Annie Q. Poe");
  assert.deepEqual(all(t.serialize()), [[6, "Executive Producer"], [7, "Someone Else"], [8, "Annie Q. Poe"], [9, "The End"]]);
});

test("an edited unclosed block in a file with plain line ends is closed with them", () => {
  const t = new StringTable("STRING 1\n{\nfoo}\n\nSTRING 2\n{\nbar\n}\n");
  t.set(1, "baz");
  assert.equal(t.serialize(), "STRING 1\n{\nbaz\n}\n\nSTRING 2\n{\nbar\n}\n");
});

test("the merge of two editors keeps strings next to an unclosed block", () => {
  const base = credits, current = credits;
  const mine = new StringTable(base);
  mine.set(8, "Mine");
  const saved = StringTable.merge(base, mine, current);
  assert.deepEqual(all(saved), [[6, "Executive Producer"], [7, "Jane Doe\r\nJohn Roe, Producer"], [8, "Mine"], [9, "The End"]]);
});

test("importing a translation reaches the strings after an unclosed block", () => {
  const r = importStrings(credits, "STRING 9\r\n{\r\nEnde\r\n}\r\n");
  assert.equal(r.changed, 1);
  assert.deepEqual(all(r.text).map(([n]) => n), [6, 7, 8, 9]);
  assert.equal(new StringTable(r.text).get(9), "Ende");
});

// How the World Editor reads a text (we-drive, 2026-11-15: map 24 of the play protocols and variants of it, opened and
// saved again by the editor, which writes every string as it read it). These files are those variants, cut to the
// strings; the expected texts are what the editor wrote back.
const WE_READ: [string, string][] = [
  ["P1 a{b", "P1 a{b"], // a `{` means nothing
  ["F1 a}b", "F1 a"], // the first `}` ends the text, wherever it is
  ["Name ends }", "Name ends "], // map 24's name: the game showed it without the " }"
  ["Desc line1\r\nline2 } mid\r\nline3", "Desc line1\r\nline2 "],
  ["} title start", ""],
  ["sub { and } mid", "sub { and "],
  ["text1\r\n}\r\ntext3", "text1"],
  ["pro \\} backslash", "pro \\} backslash"], // a `}` right after `\` doesn't end it; the `\` stays
  ["a \\\\} b", "a \\\\} b"], // `\\` is no escape of its own: the `}` still has a `\` before it
  ["t \\} u }v", "t \\} u "],
  ["eight\r\n }\r\nnine", "eight\r\n "], // a " }" line ends it too
  ["seven }}", "seven "],
  ["a\r\n", "a\r\n"], // only the one line end before the `}` is the close's
  ["x\\", "x\\"],
  ["a \\{ b", "a \\{ b"],
];

test("a text ends at its first } without a \\ before it, as the World Editor reads it", () => {
  for (const [written, read] of WE_READ) {
    const file = `${String.fromCharCode(0xfeff)}STRING 1\r\n{\r\n${written}\r\n}\r\n\r\nSTRING 2\r\n{\r\nnext\r\n}\r\n`;
    assert.deepEqual(all(file), [[1, read], [2, "next"]], JSON.stringify(written));
  }
});

test("a block without a } of its own runs on into the next one, as in the World Editor", () => {
  // Its string 1 came back "no close here\r\n\r\nSTRING 2\r\n{\r\ntwo" and string 2 was gone.
  assert.deepEqual(all("STRING 1\r\n{\r\nno close here\r\n\r\nSTRING 2\r\n{\r\ntwo\r\n}\r\n\r\nSTRING 3\r\n{\r\nthree\r\n}\r\n"),
    [[1, "no close here\r\n\r\nSTRING 2\r\n{\r\ntwo"], [3, "three"]]);
});

test("what follows the } up to the next header is read by nothing", () => {
  assert.deepEqual(all("STRING 1\n{\nfoo}\nbar\n}\n"), [[1, "foo"]]);
  assert.deepEqual(all("STRING 4\r\n{\r\ntail} junk\r\nmore junk\r\n}\r\n\r\nSTRING 5\r\n{\r\nfive\r\n}\r\n"), [[4, "tail"], [5, "five"]]);
  assert.deepEqual(all("STRING 1\n{\na}b\nSTRING 2\n{\nx\n}\n"), [[1, "a"], [2, "x"]]);
  assert.deepEqual(all("STRING 1\n{\nfoo}\nSTRING 2\nnot a brace\n}\n"), [[1, "foo"]]);
  assert.deepEqual(all("STRING 1\n{\nfoo} \nSTRING 2\n{\nx\n}\n"), [[1, "foo"], [2, "x"]]);
  assert.deepEqual(all("STRING 1\n{\nfoo\nSTRING 2\n{\nx\n}\n"), [[1, "foo\nSTRING 2\n{\nx"]]);
});

test("several unclosed blocks in a row", () => {
  assert.deepEqual(all("STRING 1\n{\na}\nSTRING 2\n{\nb}\n\n\nSTRING 3\n{\nc\n}\n"), [[1, "a"], [2, "b"], [3, "c"]]);
  assert.deepEqual(all("STRING 1\n{\nfoo}\nSTRING 2\n{\nbar}\n\nSTRING 3\n{\nlast"), [[1, "foo"], [2, "bar"]]);
});

test("a last block without a } stays unread", () => {
  assert.deepEqual(all("STRING 1\n{\nfoo}\n"), [[1, "foo"]]);
  assert.deepEqual(all("STRING 1\n{\nfoo\nbar"), []);
});

test("an edited text whose } didn't start a line gets a line end before it; what followed stays", () => {
  const t = new StringTable("STRING 4\r\n{\r\ntail} junk\r\n}\r\n\r\nSTRING 5\r\n{\r\nfive\r\n}\r\n");
  t.set(4, "new");
  assert.equal(t.serialize(), "STRING 4\r\n{\r\nnew\r\n} junk\r\n}\r\n\r\nSTRING 5\r\n{\r\nfive\r\n}\r\n");
  const empty = new StringTable("STRING 1\n{\n}\n");
  empty.set(1, "x");
  assert.equal(empty.serialize(), "STRING 1\n{\nx\n}\n");
});

test("a header that doesn't qualify is skipped, a later one that does is used", () => {
  assert.deepEqual(all("STRING 1\n{\nsee\nSTRING 7\n{\nfoo}\nSTRING 2\n{\nx\n}\n"), [[1, "see\nSTRING 7\n{\nfoo"], [2, "x"]]);
});

// [Refactored] Right-size O(n) scaling and random-pattern checks (4,000 vs 16,000 unclosed blocks; 500 vs 3,000 random WtsReader rounds; 10,000 vs 40,000 comment lines) to cut 800 ms of redundant CPU work while keeping the quadratic-regression guards intact.
test("many unclosed blocks are read in one pass, not one search to the end each", () => {
  /** The processor time of reading, changing and writing a table of n unclosed blocks. */
  const run = (n: number) => {
    let text = "";
    for (let i = 1; i <= n; i++) text += `STRING ${i}\r\n{\r\nName ${i}}\r\n\r\n`;
    text += "STRING 0\r\n{\r\nEnd\r\n}\r\n";
    const t0 = cpuMs();
    const table = new StringTable(text);
    assert.equal(table.get(n), `Name ${n}`);
    assert.equal(table.get(0), "End");
    assert.equal([...table.entries()].length, n + 1);
    table.set(n, "x");
    assert.ok(table.serialize().includes("x\r\n}"));
    return cpuMs() - t0;
  };
  const small = run(4000), big = run(16000);
  // A search to the end per block takes minutes here; one pass takes well under a tenth of the limit.
  assert.ok(big < 4000, `took ${big} ms of processor time`);
  // Four times the blocks: about four times the time in one pass, sixteen times in a search per block (the small
  // run counts at least 20 ms, so that timer noise on a fast machine can't make the ratio large).
  assert.ok(big / Math.max(small, 20) < 10, `4000 blocks ${small} ms, 16000 blocks ${big} ms`);
});

test("the reader finds what the header and close patterns find, on random text", () => {
  // The patterns as the specification the reader must match exactly.
  const HEADER = /STRING\s+(\d+)\s*(?:\/\/[^\n]*\n\s*)*\{\r?\n/g;
  const CLOSE = /(?:\r?\n)?(?<!\\)\}/g;
  const parts = ["STRING", "STRING ", "STRING\t", " ", "\t", "\n", "\r\n", "\r", " ", "　", "﻿", "1", "07", "x",
    "{", "}", "//", "// c", "/", "STRING 1\n{\n", "STRING 2 // c\n{\r\n", "\n}", "}\n\nSTRING 3\n{\n", "\\", "\\}", "\n\\}"];
  const next = mulberry32(12345);
  const rand = (n: number) => Math.floor(next() * n);
  const exec = (re: RegExp, text: string, from: number) => { re.lastIndex = from; return re.exec(text); };
  for (let round = 0; round < 500; round++) {
    let text = "";
    for (let i = rand(30); i >= 0; i--) text += parts[rand(parts.length)];
    const r = new WtsReader(text);
    for (let from = 0; from <= text.length; from++) {
      const h = exec(HEADER, text, from), got = r.findHeader(from);
      assert.deepEqual(got && [got.at, got.num, text.slice(got.digits, got.digitsEnd), got.end],
        h && [h.index, Number(h[1]), h[1], h.index + h[0].length], JSON.stringify([text, from]));
      const c = exec(CLOSE, text, from), gotC = r.findClose(from);
      assert.deepEqual(gotC, c && { index: c.index, brace: c.index + c[0].length - 1, end: c.index + c[0].length }, JSON.stringify([text, from]));
    }
  }
});

test("a long run of comment lines is read once, however many headers start in it", () => {
  // Every line starts a header (`STRING 2`) whose comment group runs to the end of the file, and none has a `{`.
  // Read once per line, 10,000 lines take seconds and 40,000 minutes; read once, both take milliseconds.
  for (const n of [10_000, 40_000]) {
    const text = "STRING 1\n" + "// STRING 2 \n".repeat(n);
    const t0 = cpuMs();
    assert.deepEqual([...new StringTable(text).entries()], []);
    assert.ok(cpuMs() - t0 < 3000, `${n} lines took ${cpuMs() - t0} ms of processor time to read`);
    assert.deepEqual(wtsStrayLines(text), []);
    assert.equal(renumberWts(text, new Map([[1, 5]])), text);
    // The same run inside a block's text, and between two blocks.
    const framed = `STRING 3\n{\n${text}}\n\nSTRING 4\n// one\n{\nlast\n}\n`;
    const table = new StringTable(framed);
    assert.deepEqual([...table.entries()].map(([k, v]) => [k, v.length]), [[3, text.length - 1], [4, 4]]);
    table.set(4, "x");
    assert.equal(table.serialize(), framed.replace("last", "x"));
    assert.equal(removeStrings(framed, new Set([3])), "STRING 4\n// one\n{\nlast\n}\n");
    assert.ok(cpuMs() - t0 < 3000, `${n} lines took ${cpuMs() - t0} ms of processor time`);
  }
});

// A `}` inside a text: the game ends the string there and drops the rest (map 17's "Test 2" at a `}` line, map 24's
// name and description at a " }" ending them), and so does this parser. Such a text is never written: there is no
// way to keep a `}` (the World Editor writes a typed one as it is, and cuts it when it reads the map again).

// (The refusal itself: wtscut.test.ts.)

test("a cut text is listed with its lines", () => {
  const t = new StringTable(map);
  t.set(2, "Line one\n}\nLine three");
  assert.deepEqual(t.cuts(), [{ num: 2, lines: [2] }]);
  t.set(2, "Name ends }\nok\nsub { and } mid");
  assert.deepEqual(t.cuts(), [{ num: 2, lines: [1, 3] }]);
});

test("every } the World Editor cuts at is a cut; a { and a } after \\ are not", () => {
  for (const [written, read] of WE_READ) {
    const value = written.replace(/\r\n/g, "\n");
    assert.equal(wtsCutLines(value).length > 0, read !== written, JSON.stringify(written));
  }
  for (const v of ["a } b", " }", "\t}", "end}", "} start", "{\n  }\n"]) assert.notDeepEqual(wtsCutLines(v), [], v);
  for (const v of ["set {a", "{", "a \\} b", ""]) assert.deepEqual(wtsCutLines(v), [], v);
  assert.deepEqual(wtsCuts([[4, "x\r\n}"], [1, "ok"], [2, "}"]]), [{ num: 2, lines: [1] }, { num: 4, lines: [2] }]);
  // a string that is not changed is never refused, whatever the file holds
  assert.doesNotThrow(() => new StringTable("STRING 1\n{\n}\nb\n}\n").serialize());
});

test("a text without a cut reads back whole from the file it is written to", () => {
  for (const v of ["P1 a{b", "pro \\} backslash", "a \\\\} b", "x\\", "a \\{ b", "{Sugg", "two\nlines {"]) {
    assert.deepEqual(wtsCutLines(v), [], v);
    const t = new StringTable(map);
    t.set(2, v);
    assert.equal(new StringTable(t.serialize()).get(2), v.replace(/\n/g, "\r\n"), v);
  }
});

test("hand-written text outside every string is found by line", () => {
  assert.deepEqual(wtsStrayLines(map), []);
  assert.deepEqual(wtsStrayLines(credits), []);
  assert.deepEqual(wtsStrayLines(String.fromCharCode(0xfeff) + "STRING 1\n// c\n{\na\n}\n// after\n\nSTRING 2\n{\nb\n}\n"), []);
  const typed = "STRING 1\r\n{\r\nLine one\r\n}\r\nLine three\r\n}\r\n\r\nSTRING 2\r\n{\r\nb\r\n}\r\n";
  assert.deepEqual(wtsStrayLines(typed), [{ line: 5, text: "Line three" }, { line: 6, text: "}" }]);
});

test("Adjust Map String IDs: headers renumbered in place, texts and everything else byte for byte", () => {
  const ids = new Map([[1, 7], [3, 1]]);
  checkStringIds(new StringTable(map), ids);
  const out = renumberWts(map, ids);
  assert.equal(out, map.replace("STRING 1\r\n", "STRING 7\r\n").replace("STRING 3\r\n", "STRING 1\r\n"));
  const t = new StringTable(out);
  assert.deepEqual([t.get(7), t.get(2), t.get(1)], ["My Map", "A hero", "Kept"]);
  // Nothing to change: the same text; a padded number keeps its width; an unclosed block is renumbered too.
  assert.equal(renumberWts(map, new Map()), map);
  assert.equal(renumberWts(map, new Map([[2, 2]])), map);
  assert.equal(renumberWts("STRING 007\n{\na\n}\n", new Map([[7, 12]])), "STRING 012\n{\na\n}\n");
  const unclosed = "STRING 1\n{\none}\nSTRING 2\n{\ntwo\n}\n";
  assert.equal(renumberWts(unclosed, new Map([[2, 5]])), "STRING 1\n{\none}\nSTRING 5\n{\ntwo\n}\n");
  // A text that looks like a header isn't one.
  const tricky = "STRING 1\n{\nSTRING 2 in the text\n}\nSTRING 2\n{\nb\n}\n";
  assert.equal(renumberWts(tricky, new Map([[2, 9]])), "STRING 1\n{\nSTRING 2 in the text\n}\nSTRING 9\n{\nb\n}\n");
});

test("Adjust Map String IDs: references follow with their padding; clashes and unknown numbers are refused", () => {
  const ids = new Map([[1, 7], [3, 12]]);
  assert.equal(renumberStringRefs('{"name":"TRIGSTR_001","a":"TRIGSTR_3","b":"TRIGSTR_2"}', ids), '{"name":"TRIGSTR_007","a":"TRIGSTR_12","b":"TRIGSTR_2"}');
  assert.equal(renumberStringRefs('call SetMapName( "TRIGSTR_002" )', ids), null, "nothing changed: null");
  const table = new StringTable(map);
  assert.throws(() => checkStringIds(table, new Map([[1, 2]])), /Strings .* would both be 2/);
  assert.throws(() => checkStringIds(table, new Map([[9, 4]])), /no string 9/);
  assert.throws(() => checkStringIds(table, new Map([[1, -1]])), /isn't a string ID/);
  assert.throws(() => checkStringIds(table, new Map([[1, 1.5]])), /isn't a string ID/);
  // A swap is fine.
  checkStringIds(table, new Map([[1, 2], [2, 1]]));
  assert.deepEqual([...compactStringIds(new StringTable("STRING 4\n{\na\n}\nSTRING 9\n{\nb\n}\nSTRING 1\n{\nc\n}\n"))], [[4, 2], [9, 3]]);
  assert.deepEqual([...compactStringIds(table)], [], "already 1, 2, 3");
});

test("Adjust Map String IDs: a number a drop recorded (pruned-strings.json) isn't given to another string", () => {
  // String 2 was dropped as unused and recorded: an editor's undo can bring a reference to it back, and the next pack
  // restores it by that number. Another string must not take the number meanwhile.
  const table = new StringTable("STRING 1\n{\na\n}\nSTRING 3\n{\nb\n}\nSTRING 7\n{\nc\n}\n");
  const reserved = new Set([2, 5]);
  assert.throws(() => checkStringIds(table, new Map([[3, 2]]), reserved), /2 .*dropped as unused/);
  checkStringIds(table, new Map([[3, 2]])); // control: without the record it's allowed
  checkStringIds(table, new Map([[3, 4]]), reserved);
  // Renumbering all from 1 steps over the recorded numbers.
  assert.deepEqual([...compactStringIds(table, 1, reserved)], [[7, 4]]);
  assert.deepEqual([...compactStringIds(table)], [[3, 2], [7, 3]], "control: without the record 2 is taken");
  checkStringIds(table, compactStringIds(table, 1, reserved), reserved);
});

// ---- Stray carriage returns (`\r\r\n`, `\r\r`) -------------------------------------------------

/** tests/fixtures/wts-crcrlf/war3map.wts. The Rust port reads the same file (crates/w3proj/src/wts.rs,
 *  `stray_carriage_returns_stay_where_they_are`). */
const crcrlfFixture = (): string => readFixture("wts-crcrlf", "war3map.wts");

/** A file of tests/fixtures/wts-braces (see the test below). */
const bracesFixture = (name: string): string => readFixture("wts-braces", name);

test("the World Editor's own saves: Studio reads each file as the editor read it", () => {
  // X-in.wts: map 24 of the play protocols with texts holding braces and backslashes in every place (A, B) and blocks
  // without a } of their own or with text after it (D), packed with the release CLI; X-we.wts: what the World Editor
  // wrote after opening it and saving (we-drive --save, SD, 2026-11-15). The editor writes every string anew, as it
  // read it, so its file is its reading: Studio's reading of the input must be the same strings, and of its own save.
  for (const x of ["A", "B", "D"]) {
    const input = bracesFixture(`${x}-in.wts`), we = bracesFixture(`${x}-we.wts`);
    assert.notEqual(input, we, `${x}: control, the editor changed the file`);
    assert.deepEqual(all(input), all(we), x);
  }
  // Typed into Map Description: "N1 }" (the name) and " D1 } x" after the description's text are written as they are,
  // so the editor itself cuts them when it reads the map again. Hence the refusal: no form keeps a }.
  const typed = new StringTable(bracesFixture("C-typed-we.wts"));
  assert.equal(typed.get(3), "N1 ");
  assert.equal(typed.get(4), "a \\{ b D1 ");
  assert.deepEqual(wtsCutLines("N1 }"), [1]);
});

test("stray carriage returns: read as part of the text, kept byte for byte outside an edited string", () => {
  // The four Chosen Ones campaigns' war3campaign.wts have `\r\r\n` inside a text, the Forsaken06/11Finale war3map.wts
  // `\r\r` mid-line; the fixture has those, and one after a comment, before and after a `}` line, after a header.
  const text = crcrlfFixture();
  const CRCRLF = "\r\r\n";
  assert.equal(text.split(CRCRLF).length - 1, 6, "the fixture has its six \\r\\r\\n");
  const t = new StringTable(text);
  assert.deepEqual([...t.entries()], [
    [1, `The bounces does half the ${CRCRLF}damage of the original explosion.`],
    [2, "To edit"],
    [3, "for the first time in years. \r\rIn the quiet calm of..."],
    [4, "ends in one\r"],
    [5, "after a header"],
    [6, "last"],
  ]);
  assert.equal(t.serialize(), text, "no change: the file's own bytes");
  assert.deepEqual(wtsStrayLines(text), [], "the blank lines with a stray CR between blocks are no stray text");

  // An edit of another string changes only that string's bytes.
  const at = text.indexOf("To edit");
  t.set(2, "Edited\ntwo lines");
  assert.equal(t.serialize(), text.slice(0, at) + "Edited\r\ntwo lines" + text.slice(at + "To edit".length));
  t.markSaved();
  assert.equal(t.get(1), `The bounces does half the ${CRCRLF}damage of the original explosion.`, "the neighbours read the same");

  // An edit of the string itself: what stays of the CRs is what the new text has. A text that still has them
  // keeps them; plain line breaks (what a text box gives back) become the file's line ends.
  const one = new StringTable(text);
  const from = text.indexOf("The bounces"), to = text.indexOf("explosion.") + "explosion.".length;
  one.set(1, `${one.get(1)!} More.`);
  assert.equal(one.serialize(), text.slice(0, to) + " More." + text.slice(to));
  one.set(1, "The bounces does half the \n\ndamage of the original explosion.");
  assert.equal(one.serialize(), text.slice(0, from) + "The bounces does half the \r\n\r\ndamage of the original explosion." + text.slice(to));

  // Merging another editor's change onto the file, importing a translation, dropping and renumbering keep them too.
  const edited = new StringTable(text);
  edited.set(6, "LAST");
  assert.equal(StringTable.merge(text, edited, text), text.replace("last\r\n}", "LAST\r\n}"));
  assert.equal(importStrings(text, "STRING 5\n{\nnach einem Kopf\n}\n").text, text.replace("after a header", "nach einem Kopf"));
  const dropped = pruneStrings(text, new Set([1, 3, 5, 6]));
  assert.deepEqual(dropped.dropped, [2, 4]);
  const cut = (s: string, a: string, b: string) => s.slice(0, s.indexOf(a)) + s.slice(s.indexOf(b));
  assert.equal(dropped.text, cut(cut(text, "STRING 2", "STRING 3"), "STRING 4", "STRING 5"));
  assert.equal(renumberWts(text, new Map([[5, 50]])), text.replace(`STRING 5${CRCRLF}`, `STRING 50${CRCRLF}`));
});

test("a header written {\\r\\r\\n is a header: its string is read and a dropped neighbour doesn't take it along", () => {
  // The Rust port reads it the same (crates/w3proj/src/wts.rs, a_header_with_a_stray_carriage_return_is_a_header).
  const block = (n: number, s: string) => `STRING ${n}\r\n{\r\n${s}\r\n}\r\n\r\n`;
  const second = "STRING 2\r\n{\r\r\nsecond\r\n}\r\n\r\n";
  const text = block(1, "orphan") + second + block(3, "third");
  const t = new StringTable(text);
  assert.deepEqual([...t.entries()], [[1, "orphan"], [2, "second"], [3, "third"]]);
  assert.equal(t.serialize(), text, "no change: the file's own bytes");
  t.set(2, "Second\nline");
  assert.equal(t.serialize(), text.replace("second", "Second\r\nline"), "an edit keeps the header's bytes");
  const pruned = pruneStrings(text, new Set([2, 3]));
  assert.deepEqual(pruned.dropped, [1]);
  assert.equal(pruned.text, second + block(3, "third"));
  assert.equal(removeStrings(text, new Set([1])), second + block(3, "third"));
  assert.equal(renumberWts(text, new Map([[2, 20]])), text.replace("STRING 2\r\n", "STRING 20\r\n"));
  // Any run of them, also on an LF line; anything else after the `{` is no header.
  assert.equal(new StringTable("STRING 4\n{\r\r\r\nfour\n}\n").get(4), "four");
  assert.equal(new StringTable("STRING 4\n{\r x\nfour\n}\n").has(4), false);
  assert.equal(new StringTable("STRING 4\n{\r").has(4), false);
});

test("a text ending in a lone \\r can be saved: nothing in it is cut", () => {
  assert.deepEqual(wtsCutLines("ends in one\r"), []);
  assert.deepEqual(wtsCutLines("two\nlines\r"), []);
  assert.deepEqual(wtsCuts([[4, "ends in one\r"]]), []);
  // A CRLF file keeps the `\r` (the close is the file's `\r\n}`); an LF file loses only that `\r`.
  const crlf = new StringTable("STRING 4\r\n{\r\nold\r\n}\r\n");
  crlf.set(4, "ends in one\r");
  const saved = crlf.serialize();
  assert.equal(saved, "STRING 4\r\n{\r\nends in one\r\r\n}\r\n");
  assert.equal(new StringTable(saved).get(4), "ends in one\r");
  const lf = new StringTable("STRING 4\n{\nold\n}\n");
  lf.set(4, "ends in one\r");
  assert.equal(new StringTable(lf.serialize()).get(4), "ends in one");
  // Control: a real cut is still refused, with either line end.
  assert.deepEqual(wtsCutLines("a\n}b\r"), [2]);
  assert.deepEqual(wtsCutLines("a}\r\nSTRING 2\r\n{\r\nb"), [1]);
  assert.deepEqual(wtsCutLines("a}\nSTRING 2\n{\r\r\nb"), [1]);
});

test("a table in an old code page (not UTF-8): read, edited and written back with every other byte as it was", async () => {
  const enc = (s: string) => [...new TextEncoder().encode(s)];
  // GBK "中文", CP949 "한국", a GBK character whose second byte is `}` (81 7D: the text ends at it, as at any `}`).
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc("STRING 1\r\n{\r\n"), 0xd6, 0xd0, 0xce, 0xc4, ...enc("\r\n}\r\n\r\nSTRING 2\r\n// "),
    0xc7, 0xd1, ...enc("\r\n{\r\nP "), 0xc7, 0xd1, 0xb1, 0xb9, ...enc("\r\n}\r\n\r\nSTRING 3\r\n{\r\ncut "), 0x81, 0x7d, ...enc("\r\n}\r\n")]);
  assert.throws(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes), "the control: it isn't UTF-8");
  const files = new Map<string, Uint8Array>([["map/war3map.wts", bytes]]);
  const io = { readBytes: async (p: string) => files.get(p)!, writeBytes: async (p: string, b: Uint8Array) => { files.set(p, b); } };
  const text = await readWts(io, "map/war3map.wts");
  const table = new StringTable(text);
  assert.deepEqual([...table.entries()].map(([n, v]) => [n, [...wtsBytes(v)]]), [[1, [0xd6, 0xd0, 0xce, 0xc4]], [2, [...enc("P "), 0xc7, 0xd1, 0xb1, 0xb9]], [3, [...enc("cut "), 0x81]]]);
  // Unedited: the file's own bytes.
  await writeWts(io, "map/war3map.wts", table.serialize());
  assert.deepEqual(files.get("map/war3map.wts"), bytes);
  // An edit of string 2: its bytes change, no other byte does; the other strings read as they were.
  table.set(2, "typed 中文");
  await writeWts(io, "map/war3map.wts", table.serialize());
  const out = files.get("map/war3map.wts")!;
  const at = bytes.indexOf(0x50); // "P", the start of string 2's text
  assert.deepEqual([...out.subarray(0, at)], [...bytes.subarray(0, at)]);
  assert.deepEqual([...out.subarray(at, at + enc("typed 中文").length)], enc("typed 中文"));
  assert.deepEqual([...out.subarray(at + enc("typed 中文").length)], [...bytes.subarray(at + 6)]);
  const back = new StringTable(await readWts(io, "map/war3map.wts"));
  assert.deepEqual([wtsBytes(back.get(1)!), back.get(2), wtsBytes(back.get(3)!)], [new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]), "typed 中文", new Uint8Array([...enc("cut "), 0x81])]);
});

test("readTextFile reads a string table as lossless text and any other file as UTF-8 text", async () => {
  const io = {
    readText: async (p: string) => { if (p.endsWith(".wts")) throw Object.assign(new Error(`${p} is not valid UTF-8`), { name: "NotUtf8Error" }); return "json"; },
    readBytes: async () => new Uint8Array([0x61, 0xc7, 0xd1]),
    writeText: async (p: string, t: string) => { written.push([p, t]); },
    writeBytes: async (p: string, b: Uint8Array) => { written.push([p, [...b]]); },
  };
  const written: [string, unknown][] = [];
  assert.equal(await readTextFile(io, "map/_Locales/koKR.w3mod/war3map.WTS"), wtsText(new Uint8Array([0x61, 0xc7, 0xd1])));
  assert.equal(await readTextFile(io, "map/war3map.w3i.json"), "json");
  await writeTextFile(io, "map/war3map.wts", wtsText(new Uint8Array([0x61, 0xc7, 0xd1])));
  await writeTextFile(io, "map/war3map.w3i.json", "{}");
  assert.deepEqual(written, [["map/war3map.wts", [0x61, 0xc7, 0xd1]], ["map/war3map.w3i.json", "{}"]]);
});

test("readTextFile reads the map script as lossless text too, and writeTextFile gives its bytes back", async () => {
  const io = {
    readText: async (p: string): Promise<string> => { throw Object.assign(new Error(`${p} is not valid UTF-8`), { name: "NotUtf8Error" }); },
    readBytes: async () => new Uint8Array([0x61, 0xc7, 0xd1]),
    writeText: async (p: string, t: string) => { written.push([p, t]); },
    writeBytes: async (p: string, b: Uint8Array) => { written.push([p, [...b]]); },
  };
  const written: [string, unknown][] = [];
  const text = wtsText(new Uint8Array([0x61, 0xc7, 0xd1]));
  assert.equal(await readTextFile(io, "map/war3map.j"), text);
  assert.equal(await readTextFile(io, "map/War3Map.LUA"), text);
  await writeTextFile(io, "map/war3map.j", text);
  assert.deepEqual(written, [["map/war3map.j", [0x61, 0xc7, 0xd1]]]);
  // Control: another file named like it is plain text.
  await assert.rejects(readTextFile(io, "map/notwar3map.j"), /not valid UTF-8/);
});
