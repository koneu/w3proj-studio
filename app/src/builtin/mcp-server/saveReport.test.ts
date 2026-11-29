import assert from "node:assert/strict";
import { test } from "node:test";
import { saveReport } from "./saveReport";

test("save_project says whether a save was needed and what it wrote", () => {
  assert.deepEqual(saveReport([], 0, []), { saved: 0, needed: false, wrote: [], stillUnsaved: [], note: "Nothing was unsaved: the tools' own edits are written to the project files at once." });
  const done = saveReport(["map/a.json", "map/b.json"], 2, []);
  assert.equal(done.needed, true);
  assert.deepEqual(done.wrote, ["map/a.json", "map/b.json"]);
  assert.equal(done.note, "Saved 2 documents.");
  // The control: one that stays unsaved isn't claimed as written.
  const part = saveReport(["map/a.json", "map/b.json"], 1, ["map/b.json"]);
  assert.deepEqual(part.wrote, ["map/a.json"]);
  assert.deepEqual(part.stillUnsaved, ["map/b.json"]);
  assert.match(part.note, /could not be saved/);
});
