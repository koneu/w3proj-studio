// The map's Scripts\ files as the editors have them: an open editor's unsaved text first, else the saved file, else a
// chapter map's campaign's (as Problems takes it).

import assert from "node:assert/strict";
import { test } from "node:test";
import { readOwnScript } from "./jassenv";

const enc = (s: string) => new TextEncoder().encode(s);

/** A project at `root` with `own` files (project path → text); `campaign` files by their path in the campaign project. */
function fake(root: string, own: Record<string, string>, campaign?: Record<string, string>) {
  const listed: string[] = [];
  return {
    listed,
    w3: {
      workspace: {
        project: () => ({ root }),
        files: () => Object.keys(own).map((path) => ({ path, size: 1, modified: 1 })),
        readBytes: async (p: string) => { if (own[p] === undefined) throw new Error(`no ${p}`); return enc(own[p]); },
      },
      backend: {
        invoke: async (command: string, args: { path?: string; root?: string }) => {
          if (command === "fs_exists") return campaign !== undefined && /war3campaign\.w3f\.json$/.test(args.path ?? "");
          if (command === "project_files_partial") { listed.push(args.root!); return { files: Object.keys(campaign ?? {}).map((path) => ({ path, size: 1, modified: 1 })), unreadable: [] }; }
          throw new Error(command);
        },
        readBytes: async (p: string) => {
          const rel = Object.keys(campaign ?? {}).find((k) => p.endsWith(`/${k}`));
          if (rel === undefined) throw new Error(`no ${p}`);
          return enc(campaign![rel]);
        },
      },
    } as never,
  };
}

test("an open editor's unsaved text wins over the saved file", async () => {
  const { w3 } = fake("/p/maps/one", { "map/Scripts/common.j": "saved" });
  assert.equal(await readOwnScript(w3, "Scripts\\common.j", (p) => (p === "map/Scripts/common.j" ? "unsaved" : null)), "unsaved");
  assert.equal(await readOwnScript(w3, "Scripts\\common.j", () => null), "saved");
});

test("a chapter map without its own common.j gets its campaign's; a map that has one keeps it", async () => {
  const campaign = { "map/war3campaign.w3f.json": "{}", "map/Scripts/common.j": "campaign's" };
  const chapter = fake("/c/maps/one", {}, campaign);
  assert.equal(await readOwnScript(chapter.w3, "Scripts\\common.j", () => null), "campaign's");
  assert.equal(await readOwnScript(chapter.w3, "Scripts\\Blizzard.j", () => null), null);
  const own = fake("/c/maps/one", { "map/Scripts/common.j": "chapter's" }, campaign);
  assert.equal(await readOwnScript(own.w3, "Scripts\\common.j", () => null), "chapter's");
  assert.deepEqual(own.listed, [], "the campaign isn't listed for a file the chapter has");
});

test("a map that isn't a chapter has no campaign's file; an unreadable own file rejects instead of passing for none", async () => {
  const plain = fake("/p/mymap", {});
  assert.equal(await readOwnScript(plain.w3, "Scripts\\common.j", () => null), null);
  const broken = fake("/p/mymap", { "map/Scripts/common.j": "x" });
  (broken.w3 as { workspace: { readBytes: unknown } }).workspace.readBytes = async () => { throw new Error("denied"); };
  await assert.rejects(readOwnScript(broken.w3, "Scripts\\common.j", () => null), /denied/);
});
