import test from "node:test";
import assert from "node:assert/strict";
import { named } from "./testrun";
import type { W3Api } from "../../extensions/api";

/** The backend's refusal (src-tauri/src/scope.rs Scope::check), word for word. */
const refusal = (p: string) => `${p} is outside the open project and the files picked in Studio: it isn't read or written`;

/** A disk the backend reaches only within `reach`; picking a file brings it in. */
function disk(files: Record<string, string>) {
  const reach = new Set<string>();
  const read = async (p: string) => {
    if (!(p in files)) throw new Error(`${p}: No such file`);
    if (!reach.has(p)) throw refusal(p);
    return new TextEncoder().encode(files[p]);
  };
  return { reach, read };
}

test("Test AI: a .wai's map picked in an earlier session is asked for again, not \"Unable to open map file\"", async () => {
  const d = disk({ "/elsewhere/melee.w3x": "map bytes" });
  const asked: string[] = [];
  const w3 = {
    backend: {
      invoke: async (cmd: string, args: { path?: string }) => (cmd === "fs_exists" ? args.path! in { "/elsewhere/melee.w3x": 1 } : null),
      readBytes: d.read,
    },
    window: { pickAgain: async (p: string) => { asked.push(p); d.reach.add(p); return p; } },
    workspace: { project: () => ({ root: "/project" }) },
    settings: { get: () => undefined },
    game: { read: async () => { throw new Error("not in the game"); } },
  } as unknown as W3Api;
  const bytes = await named(w3, "/elsewhere/melee.w3x");
  assert.deepEqual(asked, ["/elsewhere/melee.w3x"]);
  assert.equal(bytes && new TextDecoder().decode(bytes), "map bytes");
});
