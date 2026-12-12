// The Translation Table's save on made-up string tables: an edit changes that string's bytes and nothing else of the
// file (comments, order, CRLF, the byte order mark, what no string reads), numbers never change, a missing translation
// is added at the end of the language's table, undo goes back past a save, strings another editor saved meanwhile stay,
// and a text the game would cut stops the save before anything is written.

import assert from "node:assert/strict";
import { test } from "node:test";
import { History } from "../../lib/undo";
import { StringTable, wtsBytes, WtsCutError, wtsText } from "../../lib/formats/wts";
import { EditSet, saveEdits, type TableState } from "./model";

/** war3map.wts as a person might have it: a BOM, CRLF, comments, a zero-padded number, numbers out of order, a block
 *  whose `}` isn't on a line of its own, text between blocks no string reads, and bytes of an old code page. */
const MAIN = "﻿// made by hand\r\n"
  + "STRING 7\r\n// Units: h000 (Smoke Unit), Name (Name)\r\n{\r\nSmoke Unit\r\n}\r\n\r\n"
  + "STRING 002\r\n{\r\nFirst line\r\nsecond line\r\n}\r\n\r\n"
  + "stray words nothing reads\r\n"
  + "STRING 3\r\n{\r\nAll on one line }\r\n\r\n"
  + "STRING 4\r\n{\r\nOld bytes: \r\n}\r\n";
const DE = "STRING 7\n{\nRauch\n}\n\nSTRING 002\n{\nErste\n}\n";

/** Tables on a made-up disk: the text each holds and the writes. */
function disk(files: Record<string, string>) {
  const writes: string[] = [];
  return {
    files, writes,
    io: {
      readBytes: async (p: string) => { if (!(p in files)) throw new Error("No such file or directory (os error 2)"); return wtsBytes(files[p]); },
      writeBytes: async (p: string, b: Uint8Array) => { files[p] = wtsText(b); writes.push(p); },
    },
  };
}
const MAIN_PATH = "map/war3map.wts", DE_PATH = "map/_Locales/deDE.w3mod/war3map.wts";
const tables = (d: ReturnType<typeof disk>): TableState[] => [
  { path: MAIN_PATH, locale: null, base: d.files[MAIN_PATH] },
  { path: DE_PATH, locale: "deDE", base: d.files[DE_PATH] },
];

test("an edit changes only that string's bytes: comments, order, CRLF, BOM and unknown content stay, no number changes", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  assert.ok(edits.set(ts[0], 2, "New first\nnew second"));
  assert.equal(await saveEdits(d.io, ts, edits), 1);
  assert.deepEqual(d.writes, [MAIN_PATH], "only war3map.wts is written");
  assert.equal(d.files[MAIN_PATH], MAIN.replace("First line\r\nsecond line", "New first\r\nnew second"));
  assert.equal(ts[0].base, d.files[MAIN_PATH], "the tab reads the file as written from now on");
  // The bytes: the BOM and the old code page's byte as they were.
  const bytes = wtsBytes(d.files[MAIN_PATH]);
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  // A block whose `}` didn't start a line, edited: its text changes, and nothing before or after it.
  edits.set(ts[0], 3, "Now on one line");
  await saveEdits(d.io, ts, edits);
  assert.equal(d.files[MAIN_PATH], MAIN.replace("First line\r\nsecond line", "New first\r\nnew second").replace("All on one line }", "Now on one line\r\n}"));
  assert.match(d.files[MAIN_PATH], /STRING 002\r\n/, "the zero-padded number keeps its digits");
  assert.deepEqual([...new StringTable(d.files[MAIN_PATH]).entries()].map(([n]) => n), [7, 2, 3, 4], "the numbers and their order");
});

test("a translation the language's table lacks is added at its end, in its own line ends; one it has is changed in place", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  edits.set(ts[1], 4, "Alte Bytes");
  edits.set(ts[1], 7, "Rauch-Einheit");
  // Typed and emptied again: nothing to add.
  edits.set(ts[1], 3, "");
  await saveEdits(d.io, ts, edits);
  assert.deepEqual(d.writes, [DE_PATH]);
  assert.equal(d.files[DE_PATH], DE.replace("Rauch", "Rauch-Einheit") + "\nSTRING 4\n{\nAlte Bytes\n}\n\n");
  assert.equal(d.files[MAIN_PATH], MAIN, "war3map.wts untouched");
});

test("the same text in other line ends is no edit; nothing typed writes nothing", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  assert.equal(edits.set(ts[0], 2, "First line\nsecond line"), false);
  assert.equal(await saveEdits(d.io, ts, edits), 0);
  assert.deepEqual(d.writes, []);
});

test("undo goes back past a save, and the next save writes the old text back", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  const history = new History(() => edits.snapshot(), (s) => edits.restore(s));
  edits.set(ts[1], 7, "Rauch-Einheit");
  history.commit();
  const taken = history.mark();
  await saveEdits(d.io, ts, edits);
  history.markSaved(taken);
  assert.equal(history.dirty, false);
  assert.match(d.files[DE_PATH], /Rauch-Einheit/);
  history.undo();
  assert.equal(history.dirty, true);
  assert.equal(edits.value(ts[1], 7), "Rauch", "the text from before the edit, not the saved one");
  await saveEdits(d.io, ts, edits);
  assert.equal(d.files[DE_PATH], DE, "the file is as it was, byte for byte");
  history.redo();
  assert.equal(edits.value(ts[1], 7), "Rauch-Einheit");
});

test("strings another editor saved meanwhile stay; the table that is gone stops the save without a write", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  // The Object Editor saved string 7 after the tab read the file.
  d.files[MAIN_PATH] = MAIN.replace("{\r\nSmoke Unit", "{\r\nRenamed Elsewhere");
  edits.set(ts[0], 4, "New bytes");
  await saveEdits(d.io, ts, edits);
  const t = new StringTable(d.files[MAIN_PATH]);
  assert.equal(t.get(7), "Renamed Elsewhere");
  assert.equal(t.get(4), "New bytes");
  // Gone: nothing is written, the save says so.
  delete d.files[DE_PATH];
  edits.set(ts[1], 7, "Weg");
  const writes = d.writes.length;
  await assert.rejects(saveEdits(d.io, ts, edits), /^Error: map\/_Locales\/deDE\.w3mod\/war3map\.wts: Not saved: .*gone now/);
  assert.equal(d.writes.length, writes);
});

test("a text the game would cut stops the save before any table is written", async () => {
  const d = disk({ [MAIN_PATH]: MAIN, [DE_PATH]: DE });
  const ts = tables(d), edits = new EditSet();
  edits.set(ts[0], 7, "Fine");
  edits.set(ts[1], 4, "cut } here");
  await assert.rejects(saveEdits(d.io, ts, edits), WtsCutError);
  assert.deepEqual(d.writes, []);
  // A table that can't be read is never written, whatever was typed for it.
  const broken: TableState[] = [{ ...ts[0] }, { ...ts[1], error: "can't be read" }];
  const e2 = new EditSet();
  e2.set(broken[1], 7, "x");
  assert.equal(await saveEdits(d.io, broken, e2), 0);
  assert.deepEqual(d.writes, []);
});
