// tests/fixtures/cross is read by crates/w3proj/tests/pairs_cross.rs too: the *-inputs.json files are the cases, the
// others what the Rust side answers for them (W3PROJ_WRITE_CROSS=1 writes them anew). This side must answer the same
// for the archive-name <-> project-path mapping, TriggerData.txt's argument counts and the string table.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFixture } from "../testhelpers/testutil";
import { toArchiveName, toProjectPath } from "./archivepath";
import { StringTable, pruneStrings } from "./wts";
import { parseTriggerData } from "../triggers/triggerdata";

const json = (name: string) => JSON.parse(readFixture("cross", name)) as never;

test("archive names and project paths map as the Rust side's answers say", () => {
  const want = json("paths.json") as { toProject: [string, string][]; toArchive: [string, string][] };
  assert.ok(want.toProject.length > 20 && want.toArchive.length > 15, "control: the cases are there");
  for (const [archive, project] of want.toProject) assert.equal(toProjectPath(archive), project, `toProjectPath ${JSON.stringify(archive)}`);
  for (const [project, archive] of want.toArchive) assert.equal(toArchiveName(project), archive, `toArchiveName ${JSON.stringify(project)}`);
});

test("TriggerData.txt argument counts are the Rust side's", () => {
  const text = (json("triggerdata-inputs.json") as { text: string }).text;
  const want = json("triggerdata.json") as { counts: [number, string, number | null][] };
  const data = parseTriggerData(text);
  assert.ok(want.counts.some((c) => c[2] === null) && want.counts.some((c) => (c[2] ?? 0) > 1), "control");
  for (const [kind, name, n] of want.counts) assert.equal(data.find(kind, name)?.args.length ?? null, n, `${kind} ${name}`);
});

test("string tables read and prune as the Rust side's answers say", () => {
  const want = json("wts.json") as { text: string; referenced: number[]; strings: [number, string][]; pruned: { text: string; dropped: number[] } | { error: string } }[];
  assert.ok(want.length >= 8, "control: the cases are there");
  for (const c of want) {
    assert.deepEqual([...new StringTable(c.text).entries()].sort((a, b) => a[0] - b[0]), c.strings, JSON.stringify(c.text));
    if ("error" in c.pruned) assert.throws(() => pruneStrings(c.text, new Set(c.referenced)), JSON.stringify(c.text));
    else assert.deepEqual(pruneStrings(c.text, new Set(c.referenced)), c.pruned, JSON.stringify(c.text));
  }
});
