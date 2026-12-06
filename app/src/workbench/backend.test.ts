// The page's side of the backend's text answers and text writes (backend.ts): fs_read_text and codec_decode come as
// their UTF-8 bytes (no JSON string escaped by the backend and parsed by the IPC before the caller parses the JSON
// inside), and `invoke` gives callers the string as before; a host answering with a string (the web demo, test fakes)
// is passed through. writeText sends the text as the raw body of fs_write_bytes, not as an escaped JSON argument.

import test from "node:test";
import assert from "node:assert/strict";

const calls: { command: string; args: unknown; headers?: Record<string, string> }[] = [];
let answer: (command: string) => unknown = () => null;
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.__TAURI_INTERNALS__ = {
  async invoke(command: string, args: unknown, options?: { headers?: Record<string, string> }) {
    calls.push({ command, args, headers: options?.headers });
    return answer(command);
  },
  transformCallback: () => 1, unregisterCallback() {},
};

const { invoke, readText, writeText, NotUtf8Error } = await import("./backend");

const DOC = `{"name":"Gnoll \\"Hut\\"","path":"Units\\\\gnoll.mdx","note":"é ✓ 𝄞"}`;

test("text answers come as bytes and reach the caller as the same string", async () => {
  answer = () => new TextEncoder().encode(DOC).buffer;
  assert.equal(await invoke<string>("codec_decode", { root: "/p", path: "map/war3map.doo" }), DOC);
  assert.deepEqual(JSON.parse(await invoke<string>("codec_decode", { root: "/p", path: "map/war3map.doo" })), JSON.parse(DOC));
  assert.equal(await readText("/p/map/a.json"), DOC);
  assert.equal(await invoke<string>("fs_read_text", { path: "/p/map/a.json" }), DOC);
  // A view of the bytes (a typed array) as well.
  answer = () => new TextEncoder().encode(DOC);
  assert.equal(await readText("/p/map/a.json"), DOC);
});

test("a host that answers text as a string is passed through; other commands' answers are untouched", async () => {
  answer = () => DOC;
  assert.equal(await readText("/p/map/a.json"), DOC);
  assert.equal(await invoke<string>("codec_decode", { root: "/p", path: "map/war3map.doo" }), DOC);
  // Control: a binary command keeps its ArrayBuffer.
  const bytes = new Uint8Array([0xff, 0, 1]).buffer;
  answer = () => bytes;
  assert.equal(await invoke("fs_read_bytes", { path: "/p/x.blp" }), bytes);
});

test("a file that isn't UTF-8 is still told apart", async () => {
  answer = () => { throw "NOT_UTF8"; };
  await assert.rejects(readText("/p/map/b.txt"), NotUtf8Error);
});

test("writeText sends the text as the raw body of fs_write_bytes, the path as a header", async () => {
  calls.length = 0;
  answer = () => ({ size: 1, modified: 2 });
  assert.deepEqual(await writeText("/p/map/ä b.json", DOC), { size: 1, modified: 2 });
  assert.equal(calls.length, 1);
  const [{ command, args, headers }] = calls;
  assert.equal(command, "fs_write_bytes");
  assert.ok(args instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(args), DOC);
  assert.equal(decodeURIComponent(headers!.path), "/p/map/ä b.json");
});
