// The TypeScript half of the shared hostile-input corpus (tests/fixtures/hostile/, testhelpers/hostilecorpus.ts): each
// file is read by the TypeScript parser and must give what expect.json says, which the Rust parsers are held to as
// well (crates/w3proj/tests/hostile_corpus.rs). And the folder is what the corpus script writes, and every pair of
// parsers in the two languages has its format there or a reason why it has none.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { corpusFiles, expectOf, FORMATS, readers, type Expect, type Format, type Params } from "./testhelpers/hostilecorpus";
import { repoPath } from "./testhelpers/testutil";

const repo = join(repoPath("tests", "fixtures", "hostile"), "..", "..", "..");
const root = join(repo, "tests", "fixtures", "hostile");
const triggerData = readFileSync(join(repo, "tests", "fixtures", "TriggerData.txt"), "utf8");

interface ExpectFile { cases: Record<string, Expect> }
const expectFile = (f: string): ExpectFile => JSON.parse(readFileSync(join(root, f, "expect.json"), "utf8"));

/** The cases of a format where `read` gives something else than expect.json. */
function disagreements(f: Format, read: (b: Uint8Array, p: Params) => string): string[] {
  const out: string[] = [];
  for (const [name, want] of Object.entries(expectFile(f).cases)) {
    const input = new Uint8Array(readFileSync(join(root, f, `${name}.bin`)));
    const got = expectOf(read, { name, about: want.about, input, params: want.params });
    if (got.ok !== want.ok || got.out !== want.out) {
      out.push(`${f}/${name} (${want.about}): the TypeScript ${got.ok ? `accepts it as ${got.out}` : "refuses it"}, expect.json says ${want.ok ? `accepted as ${want.out}` : "refused"}`);
    }
  }
  return out;
}

test("the TypeScript parsers read every file of the shared hostile corpus as expect.json says (what the Rust ones are held to)", () => {
  const read = readers(triggerData);
  const problems = (Object.keys(FORMATS) as Format[]).flatMap((f) => disagreements(f, read[f]));
  assert.deepEqual(problems, [], "a file read differently: if the change is meant, run `node scripts/hostile-corpus.mjs` and make crates/w3proj/tests/hostile_corpus.rs agree");
});

test("control: a reader that skips the first byte, or refuses everything, is caught", () => {
  const read = readers(triggerData);
  for (const f of Object.keys(FORMATS) as Format[]) {
    assert.ok(disagreements(f, () => { throw new Error("no"); }).length > 0, `${f}: refusing everything passed`);
    assert.ok(disagreements(f, (b, p) => read[f](b.subarray(1), p)).length > 0, `${f}: skipping the first byte passed`);
  }
});

test("every format of the corpus has files it accepts and files it refuses (or, for text readers that refuse nothing, many accepted)", () => {
  for (const f of Object.keys(FORMATS) as Format[]) {
    const cases = Object.values(expectFile(f).cases);
    assert.ok(cases.length >= 10, `${f}: ${cases.length} cases`);
    assert.ok(cases.some((c) => c.ok), `${f}: nothing accepted`);
    // Readers that take any text (string tables, TriggerData, lossless strings, archive names) have no refusal.
    if (!["wts", "lossless", "triggerdata", "archivepath"].includes(f)) assert.ok(cases.some((c) => !c.ok), `${f}: nothing refused`);
  }
});

test("tests/fixtures/hostile is what scripts/hostile-corpus.mjs writes", () => {
  const files = corpusFiles(triggerData);
  const stale: string[] = [];
  for (const [path, bytes] of files) {
    const file = join(root, ...path.split("/"));
    if (!existsSync(file) || Buffer.compare(readFileSync(file), Buffer.from(bytes)) !== 0) stale.push(path);
  }
  for (const dir of readdirSync(root)) for (const name of readdirSync(join(root, dir))) if (!files.has(`${dir}/${name}`)) stale.push(`${dir}/${name} (not in the corpus)`);
  assert.deepEqual(stale, [], "run `node scripts/hostile-corpus.mjs` in app/");
});

/**
 * Pairs of a TypeScript and a Rust file whose header comments name each other, and what the corpus does about each:
 * its formats, or why it has none (not a parser of the same input). A new pair fails the test below until it's here.
 */
const PAIRS: Record<string, Format[] | string> = {
  "app/src/lib/formats/lossless.ts crates/w3proj/src/lossless.rs": ["lossless"],
  "app/src/lib/terrain/w3etext.ts crates/w3proj/src/w3e.rs": ["w3e", "w3e-text"],
  "app/src/lib/triggers/wtg.ts crates/w3proj/src/wtg.rs": ["wtg", "wct"],
  "app/src/lib/formats/wts.ts crates/w3proj/src/wts.rs": ["wts"],
  "app/src/lib/formats/archivepath.ts crates/w3proj/src/paths.rs": ["archivepath"],
  "app/src/lib/formats/mapdoc.ts crates/w3proj/src/wts.rs": "which strings a map refers to, from files both sides read with their own codecs: pruneStrings tests (wtsprune.test.ts, wts_prune.rs)",
  "app/src/lib/formats/prunedstrings.ts crates/w3proj/src/wts.rs": "the record of pruned strings, JSON both write and read: prunedstrings.test.ts, wts_prune.rs",
  "app/src/lib/triggers/wtg.ts crates/backend/src/triggers.rs": "the backend's read of map/triggers/ for the app, checked against parseWtg on real maps (app/scripts/twin-check.mjs)",
  "app/src/lib/testhelpers/triggers.ts crates/backend/src/triggers.rs": "a test fake of the backend's trigger read",
  "app/src/lib/triggers/project.ts crates/backend/src/triggers.rs": "calls the backend's trigger read; parses nothing itself",
  "app/src/lib/terrain/resize.ts crates/w3proj/src/terrain_pathing.rs": "pathing.json: the split refuses on purpose what the editor keeps (fields of its own, another size), so the two don't accept the same files",
  "app/src/lib/terrain/startlocations.ts crates/w3proj/src/allies.rs": "start locations and alliances computed, no bytes read",
  "app/src/lib/terrain/creationids.ts crates/w3proj/src/terrain_ids.rs": "creation numbers handed out, no bytes read",
  "app/src/lib/terrain/seams.ts crates/cli/src/seams.rs": "a check over terrain already read, no bytes read",
  "app/src/lib/ai/wai.ts crates/w3proj/src/w3o.rs": "w3o.rs only borrows wai.ts's way of writing; Rust has no war3map.wai parser",
  "app/src/headless/check.ts crates/cli/src/check.rs": "the CLI's check runs the TypeScript itself",
  "app/src/builtin/source-control/mergedriver.ts crates/backend/src/mergedriver.rs": "calls the backend's merge driver commands and lists their answers; parses no map bytes itself",
  "app/src/builtin/terrain-viewer/fairness.ts crates/cli/src/fairness.rs": "the CLI's fairness runs the TypeScript itself, no bytes read",
  "app/src/builtin/terrain-viewer/mapdiff.ts crates/cli/src/diff_images.rs": "the CLI's diff-images runs the TypeScript itself over map files read by gitflat.rs (the flat files the app's parsers read); parses nothing",
  "app/src/lib/sizereport.ts crates/cli/src/size.rs": "the CLI's size report runs the TypeScript itself over sizes the pack code counted; parses nothing",
  "app/src/builtin/map-project/index.ts crates/cli/src/release.rs": "the Release command names the CLI command it mirrors; parses nothing",
  "app/src/lib/release.ts crates/cli/src/release.rs": "the release command only reads the Problems checks' answers and runs check, size and pack in a row; parses nothing",
  "app/src/headless/gamedata.ts crates/cli/src/gamedata.rs": "the CLI's game data runs the TypeScript itself",
  "app/src/headless/rustbackend.ts crates/cli/src/rebuild.rs": "the headless backend calls the CLI",
  "app/src/extensions/backendcommands.ts crates/cli/src/rebuild.rs": "a generated list of command names; parses nothing",
  "app/src/builtin/map-project/prunestrings.ts crates/w3proj/src/project/pack.rs": "pruning at pack, held together by wts_prune.rs and prunestrings.test.ts",
  "app/src/builtin/problems/triggertree.ts crates/w3proj/src/trigger_check.rs": "checks over a trigger tree already read, no bytes read",
};

/** Pairs not linked by a header comment that read the same input all the same. */
const UNLINKED: Record<string, Format[]> = {
  "app/src/lib/triggers/triggerdata.ts crates/w3proj/src/triggerdata.rs": ["triggerdata"],
};

/** The comment lines a file starts with. */
function header(file: string): string {
  const lines: string[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(\/\/|$)/.test(l)) lines.push(l);
    else break;
  }
  return lines.join("\n");
}

function sources(dir: string, ext: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(repo, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (!["node_modules", "tests"].includes(e.name)) sources(p, ext, out); }
    else if (p.endsWith(ext) && !/\.test\.ts$|tests?\.rs$/.test(p)) out.push(p);
  }
  return out;
}

test("every TypeScript and Rust file pair that names each other has its formats in the corpus or a reason why not", () => {
  const found = new Set<string>();
  for (const rs of readdirSync(join(repo, "crates")).flatMap((c) => existsSync(join(repo, "crates", c, "src")) ? sources(`crates/${c}/src`, ".rs") : [])) {
    for (const ts of header(join(repo, rs)).match(/app\/src\/[\w/.-]+\.ts/g) ?? []) if (!ts.endsWith(".test.ts")) found.add(`${ts} ${rs}`);
  }
  for (const ts of sources("app/src", ".ts")) {
    // Only the crates' code: a test there (the Rust half of this corpus) pairs with nothing.
    for (const rs of header(join(repo, ts)).match(/crates\/[\w-]+\/src\/[\w/.-]+\.rs/g) ?? []) found.add(`${ts} ${rs}`);
  }
  const missing = [...found].filter((p) => !(p in PAIRS)).sort();
  assert.deepEqual(missing, [], "add each to PAIRS: the formats of the corpus it is held to, or why it has none");
  const gone = Object.keys(PAIRS).filter((p) => !found.has(p));
  assert.deepEqual(gone, [], "pairs that no longer name each other");
  const covered = new Set([...Object.values(PAIRS), ...Object.values(UNLINKED)].flatMap((v) => (typeof v === "string" ? [] : v)));
  assert.deepEqual([...covered].sort(), Object.keys(FORMATS).sort(), "every format of the corpus belongs to a pair");
  for (const p of Object.keys(UNLINKED)) for (const f of p.split(" ")) assert.ok(existsSync(join(repo, f)), f);
});
