// Opening a folder without a w3proj.toml: asked first, nothing written before the user said so.

import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareFolder, type FolderDeps } from "./openfolder";

/** A fake disk of file paths ("/" separators; a folder is there when something is below it) and the user's answers. */
function setup(disk: string[], answer?: string) {
  const asked: { message: string; buttons: string[] }[] = [];
  const log: string[] = [];
  const there = (p: string) => disk.some((f) => f === p || f.startsWith(`${p}/`));
  const deps: FolderDeps = {
    exists: async (p) => there(p),
    ask: async (message, ...buttons) => { asked.push({ message, buttons }); return answer; },
    createFiles: async (dir) => { log.push(`create ${dir}`); },
    importMap: async (dir) => { log.push(`import ${dir}`); },
  };
  return { deps, asked, log };
}

const DIR = "/home/u/models";

test("a folder with a w3proj.toml opens without a question", async () => {
  const { deps, asked, log } = setup([`${DIR}/w3proj.toml`]);
  assert.equal(await prepareFolder(deps, DIR), "open");
  assert.deepEqual([asked.length, log], [0, []]);
});

test("a folder without one asks, and Create and Open writes the manifest and goes on to open", async () => {
  const { deps, asked, log } = setup([`${DIR}/a.mdx`], "Create and Open");
  assert.equal(await prepareFolder(deps, DIR), "open");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].message, `${DIR} has no w3proj.toml. Create one to open it as a files project?`);
  assert.deepEqual(asked[0].buttons, ["Create and Open", "Cancel"], "no import offered for a folder without map files");
  assert.deepEqual(log, [`create ${DIR}`]);
});

test("Cancel, or a question dismissed, writes nothing and opens nothing", async () => {
  for (const answer of ["Cancel", undefined]) {
    const { deps, asked, log } = setup([`${DIR}/a.mdx`], answer);
    assert.equal(await prepareFolder(deps, DIR), "cancelled", String(answer));
    assert.equal(asked.length, 1);
    assert.deepEqual(log, [], "nothing written before the user said yes");
  }
});

test("a folder with loose war3map files also offers Import as Map…, which imports that folder", async () => {
  for (const file of ["war3map.w3i", "war3campaign.w3f"]) {
    const { deps, asked, log } = setup([`${DIR}/${file}`, `${DIR}/war3map.j`], "Import as Map…");
    assert.equal(await prepareFolder(deps, DIR), "done", file);
    assert.deepEqual(asked[0].buttons, ["Create and Open", "Import as Map…", "Cancel"]);
    assert.deepEqual(log, [`import ${DIR}`], "imported, not made a files project");
  }
});

test("a path that isn't there, or a manifest named itself, is left to the open (which fails or opens as before)", async () => {
  const { deps, asked, log } = setup([]);
  assert.equal(await prepareFolder(deps, "/nowhere"), "open");
  assert.equal(await prepareFolder(deps, `${DIR}/w3proj.toml`), "open");
  assert.equal(await prepareFolder(deps, `${DIR}\\w3proj.toml`), "open");
  assert.deepEqual([asked.length, log], [0, []]);
});

test("an answer outside the offered buttons is no answer", async () => {
  // Import isn't offered for a folder without map files: a stale answer of it must not import.
  const { deps, log } = setup([`${DIR}/a.mdx`], "Import as Map…");
  assert.equal(await prepareFolder(deps, DIR), "cancelled");
  assert.deepEqual(log, []);
});
