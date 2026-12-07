import assert from "node:assert/strict";
import { test } from "node:test";
import { ObjectLoader } from "./objects";
import { testMdx } from "../../lib/model/testmdx";

/** A WebGL context that accepts every call and has textures of at most `size` a side. */
function fakeGl(size: number): WebGL2RenderingContext {
  return new Proxy({ getError: () => 0, getAttribLocation: () => 0, getExtension: () => null, getParameter: () => size, isContextLost: () => false } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

test("a model with more bones than the graphics card has room for is reported; the models beside it load", async () => {
  const files: Record<string, Uint8Array> = { "a.mdx": testMdx({ emitters: [0] }), "huge.mdx": testMdx({ emitters: new Array(1100).fill(0) }), "b.mdx": testMdx({ emitters: [0, 0] }) };
  const load = async (size: number) => {
    const loader = new ObjectLoader(fakeGl(size), (path) => (files[path] ? Promise.resolve(files[path]) : Promise.reject(new Error(`not found: ${path}`))), () => {});
    const { batches, failed } = await loader.loadModels("doodads", Object.keys(files).map((path) => ({ path, replaceable: {}, instances: [] })));
    return { nodes: batches.map((b) => b.gpu.stats.nodes), failed };
  };
  const { nodes, failed } = await load(4);
  assert.deepEqual(nodes, [1, 2]);
  assert.deepEqual(failed.map((f) => f.index), [1]);
  assert.match(failed[0].error, /huge\.mdx.*no room for 1100 more bone matrices/);
  assert.deepEqual(await load(16384), { nodes: [1, 1100, 2], failed: [] }, "control: with room");
});
