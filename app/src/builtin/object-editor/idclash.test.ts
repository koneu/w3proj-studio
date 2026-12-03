// A new object's id is checked against the other object types' files as the Object Editor edits them: in a campaign
// project the campaign's own (war3campaign.<kind>), and a file kept raw through its codec. One that is there but can't
// be read is an error, not "no clash".

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { idUsedElsewhere } from "./idclash";

/** A project with `docs` (project path → JSON, or a string kept as it is) and `raw` files (decoded by the codec). */
function project(docs: Record<string, unknown>, raw: Record<string, unknown> = {}) {
  const text = (p: string) => (typeof docs[p] === "string" ? docs[p] as string : JSON.stringify(docs[p]));
  return {
    workspace: {
      project: () => ({ root: "/p" }),
      resolve: (p: string) => `/p/${p}`,
      readText: async (p: string) => { if (p in docs) return text(p); throw new Error(`no ${p}`); },
    },
    backend: {
      invoke: async (command: string, args: { path: string }) => {
        const rel = args.path.replace(/^\/p\//, "");
        if (command === "fs_exists") return rel in docs || rel in raw;
        if (command === "codec_decode" && rel in raw) return JSON.stringify(raw[rel]);
        throw new Error(`${command} ${args.path}: not here`);
      },
    },
  } as unknown as W3Api;
}

const deps = (campaign: boolean) => ({
  campaignIds: async () => new Map<string, string>(),
  docPath: (ext: string) => `map/${campaign ? "war3campaign" : "war3map"}.${ext}.json`,
  loadKind: async () => null,
});
const item = { custom: [{ base: "ratc", id: "I000", mods: [] }], original: [] };

test("in a campaign project, a unit id that is one of the campaign's custom items clashes", async () => {
  const w3 = project({ "map/war3campaign.w3t.json": item, "map/war3campaign.w3f.json": {} });
  assert.equal(await idUsedElsewhere(w3, "w3u", "I000", deps(true)), "a custom item of this campaign");
  assert.equal(await idUsedElsewhere(w3, "w3u", "I001", deps(true)), null, "control: another id is free");
});

test("a map's object data kept raw is read through its codec", async () => {
  const w3 = project({}, { "map/war3map.w3t": item });
  assert.equal(await idUsedElsewhere(w3, "w3u", "I000", deps(false)), "a custom item of this map");
});

test("a map's object data that is there but can't be read is an error, not a free id", async () => {
  const w3 = project({ "map/war3map.w3t.json": "{not json" });
  await assert.rejects(idUsedElsewhere(w3, "w3u", "I000", deps(false)), /war3map\.w3t\.json is there but can't be read/);
});

test("control: the map's own item clashes as before", async () => {
  const w3 = project({ "map/war3map.w3t.json": item });
  assert.equal(await idUsedElsewhere(w3, "w3u", "I000", deps(false)), "a custom item of this map");
});
