import assert from "node:assert/strict";
import { test } from "node:test";
import { StringTable, WtsCutError } from "../../lib/formats/wts";
import { saveCampaignStrings } from "./strings";

const block = (n: number, text: string) => `STRING ${n}\r\n{\r\n${text}\r\n}\r\n\r\n`;
const base = "﻿" + block(1, "Old name") + block(2, "A tale.") + block(3, "Unit name");

/** A war3campaign.wts on disk: what it holds, and the writes it got. */
function disk(text: string | Error) {
  const writes: string[] = [];
  let now = text;
  return {
    writes,
    get now() { return now; },
    io: {
      read: async () => { if (now instanceof Error) throw now; return now; },
      write: async (t: string) => { writes.push(t); now = t; },
    },
  };
}

test("the Campaign Editor's save keeps strings another editor saved meanwhile", async () => {
  // The Campaign Object Editor changed string 3 and added string 4 after the Campaign Editor read the file.
  const meanwhile = "﻿" + block(1, "Old name") + block(2, "A tale.") + block(3, "Renamed unit") + block(4, "New tooltip");
  const d = disk(meanwhile);
  const saved = await saveCampaignStrings(d.io, base, new Map([[1, "New name"]]));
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
  assert.equal(await saveCampaignStrings(gone.io, base, new Map([[1, "Old name"]])), null, "the same text as read");
  assert.equal(await saveCampaignStrings(gone.io, base, new Map([[9, "Not in the table"]])), null, "a number the table lacks");
  const same = disk(base.replace("Old name", "New name"));
  assert.equal(await saveCampaignStrings(same.io, base, new Map([[1, "New name"]])), same.now);
  assert.equal(same.writes.length, 0);
});

test("a file gone or unreadable since is not written over; a text the game would cut is refused", async () => {
  const gone = disk(new Error("The system cannot find the file specified. (os error 2)"));
  await assert.rejects(saveCampaignStrings(gone.io, base, new Map([[1, "New name"]])), /gone now/);
  assert.equal(gone.writes.length, 0);
  const locked = disk(new Error("The process cannot access the file (os error 32)"));
  await assert.rejects(saveCampaignStrings(locked.io, base, new Map([[1, "New name"]])), /os error 32/);
  assert.equal(locked.writes.length, 0);
  const cut = disk(base);
  await assert.rejects(saveCampaignStrings(cut.io, base, new Map([[1, "a } b"]])), WtsCutError);
  assert.equal(cut.writes.length, 0);
});
