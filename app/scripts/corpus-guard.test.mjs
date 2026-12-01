import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corpusChanges, corpusListing, corpusProblem } from "./corpus-guard.mjs";

function corpus() {
  const root = mkdtempSync(join(tmpdir(), "corpus-guard-"));
  mkdirSync(join(root, "campaign"));
  writeFileSync(join(root, "a.w3x"), "map a");
  writeFileSync(join(root, "campaign", "c.w3n"), "campaign c");
  return root;
}

test("an untouched corpus passes", () => {
  const root = corpus();
  try {
    const before = corpusListing(root);
    assert.deepEqual(before.map((l) => l.split(" ")[0]), ["a.w3x", "campaign/", "campaign/c.w3n"]);
    assert.equal(corpusProblem(root, before), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed, added or removed file fails the run", () => {
  const root = corpus();
  try {
    const before = corpusListing(root);
    // Same size, new mtime: a save in place.
    writeFileSync(join(root, "a.w3x"), "map b");
    utimesSync(join(root, "a.w3x"), new Date(2000, 0, 1), new Date(2000, 0, 1));
    const p = corpusProblem(root, before);
    assert.match(p ?? "", /changed the read-only map corpus \(2 entries, e\.g\. a\.w3x/);

    const r2 = corpus();
    try {
      const b2 = corpusListing(r2);
      writeFileSync(join(r2, "campaign", "new.w3m"), "x");
      rmSync(join(r2, "a.w3x"));
      const changed = corpusChanges(b2, corpusListing(r2));
      assert.deepEqual(changed.map((l) => l.split(" ")[0]).sort(), ["a.w3x", "campaign/new.w3m"]);
      assert.notEqual(corpusProblem(r2, b2), null);
    } finally {
      rmSync(r2, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no corpus before the run checks nothing; a corpus gone after it fails", () => {
  const root = corpus();
  const before = corpusListing(root);
  rmSync(root, { recursive: true, force: true });
  assert.equal(corpusListing(root), null);
  assert.equal(corpusProblem(root, null), null);
  assert.match(corpusProblem(root, before) ?? "", /can no longer be read/);
});
