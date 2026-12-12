// The languages' string tables (`_Locales/xxXX.w3mod/war3map.wts`) under Adjust Map String IDs and the tools that add
// strings: the shared fixture tests/fixtures/wts-prune (war3map.wts with 1-10, 0012 and 13; a German table with 1, 3, 5,
// 12 and a German-only 30, LF line ends, a block that ends on its last line).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixturePath } from "../testhelpers/testutil";
import { addLocaleStrings, adjustStringTables, isLocaleCampaignWts, isLocaleWts, localeNumbers, localeOnlyNumbers, localeTableOf, localeTablesOf, renumberLocaleTables } from "./localewts";
import { localeOfTable } from "./translations";
import { compactStringIds, renumberWts, StringTable } from "./wts";

// [Refactored] Cache fixture texts once at module load instead of calling readFileSync 8 times across 5 tests.
const FIXTURE_DIR = fixturePath("wts-prune");
const DE_PATH = "map/_Locales/deDE.w3mod/war3map.wts";
const FR_PATH = "map/_Locales/frFR.w3mod/war3map.wts";
const MAIN_TEXT = readFileSync(join(FIXTURE_DIR, "map", "war3map.wts"), "utf8");
const DE_TEXT = readFileSync(join(FIXTURE_DIR, DE_PATH), "utf8");
const mainText = (): string => MAIN_TEXT;
const deText = (): string => DE_TEXT;
const block = (n: number, t: string, eol = "\r\n") => `STRING ${n}${eol}{${eol}${t}${eol}}${eol}${eol}`;
/** A French table in CRLF holding none of the numbers that move. */
const FR = block(1, "Nom de la carte") + block(2, "Fantassin");
const entries = (wts: string) => [...new StringTable(wts).entries()];

test("the languages' own numbers: those war3map.wts lacks, with the first table that has them", () => {
  const MAIN = mainText(), DE = deText();
  const main = new StringTable(MAIN);
  assert.deepEqual([...localeOnlyNumbers(main, [{ path: DE_PATH, wts: DE }])], [[30, DE_PATH]]);
  assert.deepEqual([...localeOnlyNumbers(main, [{ path: FR_PATH, wts: FR + block(30, "x") }, { path: DE_PATH, wts: DE }])], [[30, FR_PATH]]);
  // Without war3map.wts every number is a language's own.
  assert.deepEqual([...localeOnlyNumbers(null, [{ path: FR_PATH, wts: FR }]).keys()], [1, 2]);
  assert.deepEqual([...localeNumbers([DE, new StringTable(FR)])].sort((a, b) => a - b), [1, 2, 3, 5, 12, 30]);
});

test("renumbering all from 1 steps over a language's own number and renumbers the German table the same way", () => {
  const MAIN = mainText(), DE = deText();
  const main = new StringTable(MAIN);
  const localeOnly = localeOnlyNumbers(main, [{ path: DE_PATH, wts: DE }]);
  // The control: without the German table's numbers 0012 and 13 become 11 and 12 all the same (30 is out of reach).
  assert.deepEqual([...compactStringIds(main, 1)], [[12, 11], [13, 12]]);
  const ids = compactStringIds(main, 1, new Set(localeOnly.keys()));
  assert.deepEqual([...ids], [[12, 11], [13, 12]]);
  const r = adjustStringTables(MAIN, [{ path: DE_PATH, wts: DE }, { path: FR_PATH, wts: FR }], ids);
  assert.equal(r.wts, renumberWts(MAIN, ids));
  assert.ok(r.wts.includes("STRING 0011\n"), "the padded number keeps its width");
  // Only the German table changes (French has none of the numbers): its 12 is 11 now, its header's digits the only
  // bytes that changed, and its own 30 stays.
  assert.deepEqual(r.locales.map((l) => l.path), [DE_PATH]);
  const de = r.locales[0].wts;
  assert.equal(de, DE.replace("STRING 12\n", "STRING 11\n"));
  assert.notEqual(de, DE, "the control: the German table did change");
  const before = new Map(entries(DE));
  assert.deepEqual(entries(de), [...before].map(([n, v]) => [ids.get(n) ?? n, v]));
  assert.equal(new StringTable(de).get(30), "nur deutsch");
  // Main and German agree again: 11 is the string 12 was in both.
  assert.equal(new StringTable(r.wts).get(11), new StringTable(MAIN).get(12));
  assert.equal(new StringTable(de).get(11), before.get(12));
});

test("renumbering all from 1: a language's own number in reach is stepped over", () => {
  const main = block(1, "one") + block(2, "two") + block(5, "five");
  const de = block(1, "eins") + block(3, "nur deutsch") + block(5, "fünf");
  const locales = [{ path: DE_PATH, wts: de }];
  // The control: without the German table 5 would become 3, the German-only number.
  assert.deepEqual([...compactStringIds(new StringTable(main), 1)], [[5, 3]]);
  const ids = compactStringIds(new StringTable(main), 1, new Set(localeOnlyNumbers(new StringTable(main), locales).keys()));
  assert.deepEqual([...ids], [[5, 4]]);
  const r = adjustStringTables(main, locales, ids);
  assert.deepEqual(entries(r.locales[0].wts), [[1, "eins"], [3, "nur deutsch"], [4, "fünf"]]);
  assert.deepEqual(entries(r.wts), [[1, "one"], [2, "two"], [4, "five"]]);
});

test("a string can't take a number only a language has; one past it can", () => {
  const MAIN = mainText(), DE = deText();
  const locales = [{ path: DE_PATH, wts: DE }];
  assert.throws(() => adjustStringTables(MAIN, locales, new Map([[13, 30]])),
    /String 30 is in map\/_Locales\/deDE\.w3mod\/war3map\.wts but not in war3map\.wts/);
  // The control: without the German table 30 is free.
  assert.ok(adjustStringTables(MAIN, [], new Map([[13, 30]])).wts.includes("STRING 30\n"));
  const r = adjustStringTables(MAIN, locales, new Map([[3, 31]]));
  assert.equal(r.locales[0].wts, DE.replace("STRING 3\n", "STRING 31\n"));
  // Swapping two numbers both tables have.
  const swap = adjustStringTables(MAIN, locales, new Map([[1, 3], [3, 1]]));
  const de = new StringTable(swap.locales[0].wts), was = new StringTable(DE);
  assert.deepEqual([de.get(1), de.get(3)], [was.get(3), was.get(1)]);
  // A string war3map.wts doesn't have is refused as before, whatever a language has.
  assert.throws(() => adjustStringTables(MAIN, locales, new Map([[30, 40]])), /There's no string 30/);
});

test("a table that doesn't read back under its new numbers throws", () => {
  // 5 onto a number the table has already (what checkStringIds refuses first): two blocks of 6 would hide one another.
  const table = block(5, "a", "\n") + block(6, "b", "\n");
  assert.throws(() => renumberLocaleTables([{ path: DE_PATH, wts: table }], new Map([[5, 6]])), /of .* wouldn't read back as string 6/);
  assert.deepEqual(renumberLocaleTables([{ path: DE_PATH, wts: table }], new Map([[5, 7]])).map((l) => entries(l.wts)), [[[7, "a"], [6, "b"]]]);
});

test("new strings: added in the table's own line ends, a number it has with the same text left, another text refused", () => {
  const DE = deText();
  const blocks = [{ num: 31, text: "new\nline two", comment: "Sounds: a comment" }, { num: 32, text: "other" }];
  const de = addLocaleStrings(DE_PATH, DE, blocks);
  assert.ok(de.startsWith(DE));
  assert.equal(de.slice(DE.length), "STRING 31\n// Sounds: a comment\n{\nnew\nline two\n}\n\nSTRING 32\n{\nother\n}\n\n");
  const fr = addLocaleStrings(FR_PATH, FR, blocks);
  assert.equal(fr.slice(FR.length), "STRING 31\r\n// Sounds: a comment\r\n{\r\nnew\r\nline two\r\n}\r\n\r\nSTRING 32\r\n{\r\nother\r\n}\r\n\r\n");
  assert.equal(addLocaleStrings(DE_PATH, de, blocks), de, "a second time: nothing to add");
  assert.throws(() => addLocaleStrings(DE_PATH, DE, [{ num: 30, text: "something else" }]), /string 30 is in .*deDE.* already, with another text/);
  assert.equal(addLocaleStrings(DE_PATH, DE, []), DE);
});

// Blizzard's maps unpack each language's table as one file whose name escapes the archive name's `/`
// (`map/_Locales%2FdeDE.w3mod%2Fwar3map.wts`); a table Studio adds is a folder. Both are the same archive name, so every
// tool that lists the tables (Adjust Map String IDs, Move Texts, the Sound Editor, stringNumbersTaken) takes both.
const DE_ESCAPED = "map/_Locales%2FdeDE.w3mod%2Fwar3map.wts";

test("one decider: a language's table and its locale, as a folder or as one escaped file, a map's or a campaign's", () => {
  assert.deepEqual(localeTableOf(DE_PATH), { locale: "deDE", kind: "map" });
  assert.deepEqual(localeTableOf(DE_ESCAPED), { locale: "deDE", kind: "map" });
  assert.deepEqual(localeTableOf("map\\_locales\\ZHTW.W3MOD\\WAR3MAP.WTS"), { locale: "ZHTW", kind: "map" });
  assert.deepEqual(localeTableOf("map/_locales%2ffrFR.w3mod%2fWAR3CAMPAIGN.WTS"), { locale: "frFR", kind: "campaign" });
  // Half escaped (a folder _Locales%2FdeDE.w3mod holding war3map.wts) is the same archive name too.
  assert.deepEqual(localeTableOf("map/_Locales%2FdeDE.w3mod/war3map.wts"), { locale: "deDE", kind: "map" });
  for (const p of ["map/war3map.wts", "map/_Locales/deDE.w3mod/sub/war3map.wts", "map/_Locales/war3map.wts", "map/_HD.w3mod/war3map.wts",
    "map/_Locales%2F.w3mod%2Fwar3map.wts", "map/_Locales%2FdeDE.w3mod%2Fsub%2Fwar3map.wts", "map/_Locales%2FdeDE%2Fwar3map.wts",
    "maps/One.w3x/map/_Locales%2FdeDE.w3mod%2Fwar3map.wts", "_Locales%2FdeDE.w3mod%2Fwar3map.wts", "map/_Locales%2FdeDE.w3mod%2Fwar3map.wts.bak",
    "map/_Locales%ZZdeDE.w3mod%2Fwar3map.wts", "map/%"]) assert.equal(localeTableOf(p), null, p);
  assert.equal(isLocaleWts(DE_ESCAPED), true);
  assert.equal(isLocaleCampaignWts(DE_ESCAPED), false);
  assert.equal(isLocaleCampaignWts("map/_Locales%2FdeDE.w3mod%2Fwar3campaign.wts"), true);
  // The Translation Table reads the same.
  assert.equal(localeOfTable(DE_ESCAPED), "deDE");
  assert.equal(localeOfTable("map/_Locales%2FdeDE.w3mod%2Fwar3campaign.wts"), null);
  const paths = ["map/war3map.wts", DE_ESCAPED, FR_PATH, "map/_Locales%2FdeDE.w3mod%2Fwar3campaign.wts", "map/_Locales%2FdeDE.w3mod%2Fwar3map.w3i"];
  assert.deepEqual(localeTablesOf("map/war3map.wts", paths), [DE_ESCAPED, FR_PATH]);
  assert.deepEqual(localeTablesOf("map/war3campaign.wts", paths), [paths[3]]);
});

test("Adjust Map String IDs on the tables a file list holds: an escaped table follows the renumber as a folder one does", () => {
  const main = block(1, "Player", "\n") + block(2, "Footman", "\n");
  const de = block(1, "Spieler", "\n") + block(40, "nur deutsch", "\n");
  const it = block(1, "Giocatore") + block(41, "solo italiano");
  const fr = block(2, "Fantassin");
  const files: Record<string, string> = { "map/war3map.wts": main, [DE_ESCAPED]: de, "map/_Locales/itIT.w3mod/war3map.wts": it, [FR_PATH]: fr };
  // As the Trigger Editor picks them (isLocaleWts on the file list).
  const locales = Object.keys(files).filter(isLocaleWts).map((path) => ({ path, wts: files[path] }));
  assert.deepEqual(locales.map((l) => l.path), [DE_ESCAPED, "map/_Locales/itIT.w3mod/war3map.wts", FR_PATH]);
  // A number only the escaped table has isn't given away, nor one only the folder table has.
  assert.throws(() => adjustStringTables(main, locales, new Map([[1, 40]])), /String 40 is in map\/_Locales%2FdeDE\.w3mod%2Fwar3map\.wts but not in/);
  assert.throws(() => adjustStringTables(main, locales, new Map([[1, 41]])), /String 41 is in map\/_Locales\/itIT\.w3mod\/war3map\.wts but not in/);
  const r = adjustStringTables(main, locales, new Map([[1, 42]]));
  // Each table holding 1: only its number line changed; the French table (no 1) isn't written at all.
  assert.deepEqual(r.locales, [
    { path: DE_ESCAPED, wts: de.replace("STRING 1\n", "STRING 42\n") },
    { path: "map/_Locales/itIT.w3mod/war3map.wts", wts: it.replace("STRING 1\r\n", "STRING 42\r\n") },
  ]);
});

test("a campaign's war3campaign.wts has languages' tables of its own; a map's tools never take them, nor the other way round", () => {
  const paths = ["map/war3campaign.wts", "map/_Locales/deDE.w3mod/war3campaign.wts", "map\\_locales\\FRFR.W3MOD\\WAR3CAMPAIGN.WTS",
    DE_PATH, "map/_Locales/deDE.w3mod/war3campaign.w3f", "map/_Locales/war3campaign.wts", "maps/c1/map/_Locales/deDE.w3mod/war3campaign.wts"];
  assert.deepEqual(localeTablesOf("map/war3campaign.wts", paths), [paths[1], paths[2]]);
  assert.deepEqual(localeTablesOf("MAP\\War3Map.wts", paths), [DE_PATH]);
  assert.equal(isLocaleCampaignWts(DE_PATH), false);
  assert.equal(isLocaleWts(paths[1]), false);
  assert.throws(() => localeTablesOf("map/_Locales/deDE.w3mod/war3map.wts", paths), /isn't a map's or a campaign's string table/);
  // The campaign's tables follow the same rules: renumbered with the campaign's table, their own numbers kept free.
  const campaign = block(1, "Kampagne") + block(2, "Kapitel eins") + block(9, "nur deutsch");
  const r = adjustStringTables(block(1, "Campaign") + block(2, "Chapter one"), [{ path: paths[1], wts: campaign }], new Map([[2, 3]]));
  assert.deepEqual(entries(r.locales[0].wts), [[1, "Kampagne"], [3, "Kapitel eins"], [9, "nur deutsch"]]);
  assert.throws(() => adjustStringTables(block(1, "Campaign") + block(2, "Chapter one"), [{ path: paths[1], wts: campaign }], new Map([[2, 9]])),
    /String 9 is in map\/_Locales\/deDE\.w3mod\/war3campaign\.wts but not in/);
});
