import test from "node:test";
import assert from "node:assert/strict";
import { isOutsideScope, readReachable, samePath } from "./reach";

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

test("reach: a remembered file out of reach is asked for again and read once picked; cancelled, the error says why", async () => {
  const d = disk({ "/maps/a.w3x": "map" });
  const asked: string[] = [];
  const got = await readReachable("/maps/a.w3x", d.read, async (p) => { asked.push(p); d.reach.add(p); return p; });
  assert.deepEqual(asked, ["/maps/a.w3x"]);
  assert.equal(new TextDecoder().decode(got.value), "map");
  await assert.rejects(readReachable("/maps/b.w3x", async (p) => { throw refusal(p); }, async () => null), /picked in an earlier session and wasn't picked again/);
  // Control: any other failure isn't a reason to ask.
  let askedOther = false;
  await assert.rejects(readReachable("/maps/gone.w3x", d.read, async () => { askedOther = true; return null; }), /No such file/);
  assert.equal(askedOther, false);
  assert.equal(isOutsideScope(new Error(refusal("/x"))), true);
  assert.equal(samePath("C:\\Maps\\A.w3x", "c:/maps/a.w3x"), true);
  assert.equal(samePath("/maps/A.w3x", "/maps/a.w3x"), false);
});
