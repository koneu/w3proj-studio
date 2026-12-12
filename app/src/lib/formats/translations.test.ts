// The Translation Table's model on made-up tables: rows across several tables, the marks (missing, same as main, codes
// differing, unused), filters and counts, and the CSV a translator edits (round trip with multi-line and quoted texts,
// what an import would change, what it refuses).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codesDiffer, codeTokens, exportCsv, filterRows, importCsv, isLocaleId, localeName, localeOfTable, localeTablePath, localeTablePaths,
  markCounts, parseCsv, sortRows, translationRows,
} from "./translations";

const block = (n: number | string, t: string, eol = "\r\n") => `STRING ${n}${eol}{${eol}${t.replace(/\n/g, eol)}${eol}}${eol}${eol}`;
const MAIN = "﻿" + block(1, "Footman") + block(2, "|cffffcc00Gold|r: <A000,DataA1>") + block(3, "Line one\nLine two") + block(4, "OK");
const DE = block(1, "Fußsoldat", "\n") + block(2, "|cffffcc00Gold|r: <A000,DataA2>", "\n") + block(4, "OK", "\n") + block(9, "nur deutsch", "\n");
const FR = block(1, "Fantassin") + block(2, "<A000,DataA1> |CFFFFCC00or|R") + block(3, "Ligne un\nLigne deux");

test("rows: one per number of any table, the texts side by side", () => {
  const rows = translationRows(MAIN, [DE, FR], new Set([1, 2, 3]));
  assert.deepEqual(rows.map((r) => r.num), [1, 2, 3, 4, 9]);
  assert.deepEqual(rows[0].texts, ["Fußsoldat", "Fantassin"]);
  assert.equal(rows[2].main, "Line one\r\nLine two");
  // A language's own number: no main text, nothing missing.
  const own = rows.find((r) => r.num === 9)!;
  assert.equal(own.main, undefined);
  assert.deepEqual(own.missing, [false, false]);
  // No war3map.wts: the languages' rows all the same.
  assert.deepEqual(translationRows(null, [DE], null).map((r) => [r.num, r.main, r.unused]), [[1, undefined, null], [2, undefined, null], [4, undefined, null], [9, undefined, null]]);
});

test("marks: missing, same as main, codes differing, unused", () => {
  const rows = translationRows(MAIN, [DE, FR], new Set([1, 2, 3]));
  const by = (n: number) => rows.find((r) => r.num === n)!;
  assert.deepEqual(by(3).missing, [true, false], "German lacks 3");
  assert.deepEqual(by(4).missing, [false, true], "French lacks 4");
  assert.deepEqual(by(4).same, [true, false], "German 4 is the main text");
  assert.deepEqual(by(1).same, [false, false]);
  // A CRLF main text and an LF translation of the same words are the same.
  assert.deepEqual(translationRows(block(5, "a\nb"), [block(5, "a\nb", "\n")], null)[0].same, [true]);
  // German 2 names another level (DataA2): marked. French 2 has the same codes in another order and case: not marked.
  assert.deepEqual(by(2).codes, [true, false]);
  assert.deepEqual([by(1).unused, by(4).unused, by(9).unused], [false, true, true]);
  assert.deepEqual(markCounts(rows, 2), [{ missing: 1, same: 1, codes: 1 }, { missing: 1, same: 0, codes: 0 }]);
});

test("codes: colours by their colour (alpha aside), |r, references with level and %", () => {
  assert.deepEqual(codeTokens("|c00FF0000red|r <Aabc,Cool1,%>"), ["<Aabc,Cool1,%>", "|cff0000", "|r"]);
  assert.equal(codesDiffer("|cffff0000a|r", "|c00FF0000b|R"), false, "the alpha pair and the case don't count");
  assert.equal(codesDiffer("|cffff0000a|r", "|cff00ff00a|r"), true, "another colour");
  assert.equal(codesDiffer("|cffff0000a|r", "|cffff0000a"), true, "a |r left out");
  assert.equal(codesDiffer("<A000,DataA1>", "<A000,DataA1,%>"), true);
  assert.equal(codesDiffer("a|nb", "a b"), false, "a line break isn't a code a translation must keep");
});

test("filters, search and sorting", () => {
  const rows = translationRows(MAIN, [DE, FR], new Set([1, 2, 3]));
  const nums = (rs: { num: number }[]) => rs.map((r) => r.num);
  assert.deepEqual(nums(filterRows(rows, { kind: "missing", locale: 0 })), [3]);
  assert.deepEqual(nums(filterRows(rows, { kind: "missing", locale: 1 })), [4]);
  assert.deepEqual(nums(filterRows(rows, { kind: "same", locale: 0 })), [4]);
  assert.deepEqual(nums(filterRows(rows, { kind: "codes", locale: 0 })), [2]);
  assert.deepEqual(nums(filterRows(rows, { kind: "unused" })), [4, 9]);
  assert.deepEqual(nums(filterRows(rows, { kind: "all" }, "LIGNE")), [3]);
  assert.deepEqual(nums(filterRows(rows, { kind: "all" }, "9")), [9]);
  assert.deepEqual(nums(sortRows(rows, { by: "locale", index: 1 }, false)), [1, 2, 3, 4, 9].sort((a, b) => {
    const t = (n: number) => rows.find((r) => r.num === n)!.texts[1];
    return t(a) === undefined ? 1 : t(b) === undefined ? -1 : t(a)!.localeCompare(t(b)!);
  }));
  assert.deepEqual(nums(sortRows(rows, { by: "num" }, true)), [9, 4, 3, 2, 1]);
  // A text that isn't there sorts last either way round.
  assert.deepEqual(nums(sortRows(rows, { by: "main" }, true)).at(-1), 9);
});

test("locales: names, paths, ids", () => {
  assert.equal(localeName("dede"), "Deutsch");
  assert.equal(localeName("xxXX"), null);
  assert.equal(localeOfTable("map/_Locales/frFR.w3mod/war3map.wts"), "frFR");
  assert.equal(localeOfTable("map\\_locales\\ruRU.w3mod\\war3map.wts"), "ruRU");
  assert.equal(localeOfTable("map/_Locales/frFR.w3mod/war3campaign.wts"), null);
  // Where unpack escaped the archive name's `/` (Blizzard's maps store theirs so): one file in map/.
  assert.equal(localeOfTable("map/_Locales%2FthTH.w3mod%2Fwar3map.wts"), "thTH");
  assert.equal(localeOfTable("map/_locales%2fdede.w3mod%2fwar3map.wts"), "dede");
  assert.equal(localeOfTable("map/_Locales%2FthTH.w3mod%2Fother.wts"), null);
  assert.deepEqual(localeTablePaths(["map/war3map.wts", "map/_Locales/deDE.w3mod/war3map.wts", "map/_Locales%2FfrFR.w3mod%2Fwar3map.wts", "map/x.wts"]),
    ["map/_Locales/deDE.w3mod/war3map.wts", "map/_Locales%2FfrFR.w3mod%2Fwar3map.wts"]);
  assert.equal(localeTablePath("koKR"), "map/_Locales/koKR.w3mod/war3map.wts");
  assert.equal(isLocaleId("deDE"), true);
  assert.equal(isLocaleId("de"), false);
});

test("CSV: a language exported and read back, multi-line texts, quotes and commas included", () => {
  const tricky = block(1, "He said \"hi\", then left") + block(2, "two\nlines, \"quoted\"") + block(3, " padded ") + block(4, "plain");
  const de = block(1, "Er sagte \"hallo\"", "\n") + block(2, "zwei\nZeilen", "\n");
  const rows = translationRows(tricky, [de], null);
  const csv = exportCsv(rows, 0);
  assert.ok(csv.startsWith("﻿number,main,translation\r\n"));
  const back = parseCsv(csv);
  assert.deepEqual(back.map((r) => r.cells), [
    ["number", "main", "translation"],
    ["1", "He said \"hi\", then left", "Er sagte \"hallo\""],
    ["2", "two\nlines, \"quoted\"", "zwei\nZeilen"],
    ["3", " padded ", ""],
    ["4", "plain", ""],
  ]);
  // Line numbers count the line ends inside quoted texts.
  assert.deepEqual(back.map((r) => r.line), [1, 2, 3, 6, 7]);
  // Imported again unchanged: nothing changes, the empty ones are counted.
  assert.deepEqual(importCsv(csv, tricky, de), { changes: [], unchanged: 2, empty: 2, refused: [] });
  // LF rows, no BOM, no header: read the same.
  assert.deepEqual(parseCsv("1,a,b\n2,\"x\ny\",z").map((r) => r.cells), [["1", "a", "b"], ["2", "x\ny", "z"]]);
  assert.throws(() => parseCsv("1,\"open,b"), /line 1: a quote is opened and never closed/);
  assert.throws(() => parseCsv("1,\"a\"b,c"), /text after a closing quote/);
});

test("CSV import: what changes, what is added, what is refused", () => {
  const de = block(1, "Fußsoldat", "\n") + block(2, "alt", "\n");
  const csv = [
    "number,main,translation",
    "1,Footman,Fußsoldat",            // unchanged
    "2,changed main,neu",             // changed; the main text isn't war3map.wts's any more
    "3,\"Line one\nLine two\",\"Zeile eins\nZeile zwei\"", // added: German hasn't 3
    "4,OK,",                          // empty: nothing
    "77,ghost,Geist",                 // the map has no 77
    "2,again,doppelt",                // twice
    "x,y,z",                          // no number
    "5,two columns",                  // wrong shape
    "1,Footman,cut } here",           // twice as well (1 came first)
  ].join("\r\n");
  const r = importCsv(csv, MAIN, de);
  assert.deepEqual(r.changes, [
    { num: 2, before: "alt", after: "neu", mainChanged: true },
    { num: 3, before: undefined, after: "Zeile eins\nZeile zwei", mainChanged: false },
  ]);
  assert.equal(r.unchanged, 1);
  assert.equal(r.empty, 1);
  assert.deepEqual(r.refused.map((x) => [x.num, x.why.split(" ").slice(0, 3).join(" ")]), [
    [77, "the map has"], [2, "the number is"], [null, "\"x\" isn't a"], [5, "2 columns, not"], [1, "the number is"],
  ]);
  // A translation the game would cut is refused (the control: a number not seen before).
  const cut = importCsv("4,OK,cut } here", MAIN, de);
  assert.equal(cut.changes.length, 0);
  assert.match(cut.refused[0].why, /"\}"/);
  // A number only the language has can be imported.
  assert.equal(importCsv("9,,neu", MAIN, block(9, "nur deutsch")).changes.length, 1);
});
