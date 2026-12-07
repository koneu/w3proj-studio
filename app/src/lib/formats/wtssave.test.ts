import assert from "node:assert/strict";
import { test } from "node:test";
import { StringTable, wtsBytes, WtsCutError, wtsText } from "./wts";
import { saveTableTexts } from "./wtssave";

const block = (n: number, text: string) => `STRING ${n}\r\n{\r\n${text}\r\n}\r\n\r\n`;
const base = "﻿" + block(1, "Old name") + block(2, "A tale.") + block(3, "Unit name");

/** A string table on disk: what it holds (an Error: what reading it fails with), and the writes it got. */
function disk(text: string | Error) {
  const writes: string[] = [];
  let now = text;
  return {
    writes,
    get now() { return now; },
    set now(t: string | Error) { now = t; },
    io: {
      readBytes: async () => { if (now instanceof Error) throw now; return wtsBytes(now); },
      writeBytes: async (_: string, b: Uint8Array) => { now = wtsText(b); writes.push(now); },
    },
  };
}
const save = (d: ReturnType<typeof disk>, texts: [number, string][], path = "map/war3campaign.wts", editor = "the Campaign Editor") =>
  saveTableTexts(d.io, path, editor, base, new Map(texts));

test("a save keeps strings another editor saved meanwhile", async () => {
  // The Campaign Object Editor changed string 3 and added string 4 after the Campaign Editor read the file.
  const meanwhile = "﻿" + block(1, "Old name") + block(2, "A tale.") + block(3, "Renamed unit") + block(4, "New tooltip");
  const d = disk(meanwhile);
  const saved = await save(d, [[1, "New name"]]);
  assert.equal(d.writes.length, 1);
  assert.equal(saved, d.now);
  const t = new StringTable(d.now as string);
  assert.equal(t.get(1), "New name", "the Campaign Editor's text");
  assert.equal(t.get(3), "Renamed unit", "the other editor's change stays");
  assert.equal(t.get(4), "New tooltip", "the other editor's new string stays");
  // Only the changed block is rewritten: the rest of the file byte for byte.
  assert.equal(d.now, meanwhile.replace("Old name", "New name"));
});

test("nothing changed: nothing is read or written; a text as on disk already: nothing written", async () => {
  const gone = disk(new Error("not read"));
  assert.equal(await save(gone, [[1, "Old name"]]), null, "the same text as read");
  assert.equal(await save(gone, [[9, "Not in the table"]]), null, "a number the table lacks");
  const same = disk(base.replace("Old name", "New name"));
  assert.equal(await save(same, [[1, "New name"]]), same.now);
  assert.equal(same.writes.length, 0);
});

test("a file gone or unreadable since is not written over, and the save works once it is back", async () => {
  const d = disk(new Error("The system cannot find the file specified. (os error 2)"));
  await assert.rejects(save(d, [[1, "New name"]]), /^Error: Not saved: war3campaign\.wts was there when the Campaign Editor read it and is gone now.*packed campaign has it/);
  await assert.rejects(save(d, [[1, "New name"]], "map/war3map.wts", "Map Properties"), /war3map\.wts was there when Map Properties read it and is gone now.*packed map has it/);
  d.now = new Error("The process cannot access the file (os error 32)");
  await assert.rejects(save(d, [[1, "New name"]]), /^Error: Not saved: war3campaign\.wts is there but can't be read \(The process .*os error 32\)/);
  assert.equal(d.writes.length, 0);
  d.now = base + block(4, "Saved elsewhere");
  await save(d, [[1, "New name"]]);
  assert.equal(d.now, base.replace("Old name", "New name") + block(4, "Saved elsewhere"));
});

test("a text the game would cut is refused", async () => {
  const cut = disk(base);
  await assert.rejects(save(cut, [[1, "a } b"]]), WtsCutError);
  assert.equal(cut.writes.length, 0);
});
