import { test } from "node:test";
import assert from "node:assert/strict";
import { GpuMemory, pixelBytes } from "./gpumemory";

const TEXTURE_2D = 0x0DE1, CUBE = 0x8513, ARRAY_BUFFER = 0x8892, ELEMENT = 0x8893, RGBA8 = 0x8058, DXT5 = 0x83F3, DXT1 = 0x83F1;

/** A context that keeps its bindings (as a real one does, answering getParameter from them) and does nothing else. */
function fakeGl() {
  const calls: string[] = [];
  const gl: Record<string, any> = {};
  const texture = new Map<string, unknown>(), buffer = new Map<number, unknown>();
  let unit = 0, vao: unknown = null, renderbuffer: unknown = null;
  const elements = new Map<unknown, unknown>();
  const textureParams: Record<number, number> = { 0x8069: 0x0DE1, 0x8514: 0x8513 };
  const bufferParams: Record<number, number> = { 0x8894: 0x8892, 0x8895: 0x8893 };
  for (const n of ["texImage2D", "texImage3D", "compressedTexImage2D", "texStorage2D", "texStorage3D", "generateMipmap", "bufferData", "renderbufferStorage", "renderbufferStorageMultisample",
    "deleteTexture", "deleteBuffer", "deleteRenderbuffer", "drawArrays"]) {
    gl[n] = (..._a: unknown[]) => { calls.push(n); return n; };
  }
  gl.activeTexture = (t: number) => { unit = t - 0x84C0; };
  gl.bindTexture = (target: number, t: unknown) => { texture.set(`${unit}:${target}`, t); return "bindTexture"; };
  gl.bindVertexArray = (v: unknown) => { vao = v; };
  gl.bindBuffer = (target: number, b: unknown) => { if (target === ELEMENT) elements.set(vao, b); else buffer.set(target, b); };
  gl.bindRenderbuffer = (_t: number, r: unknown) => { renderbuffer = r; };
  gl.getParameter = (p: number) => {
    if (p === 0x8CA7) return renderbuffer;
    if (p === 0x8895) return elements.get(vao) ?? null;
    if (textureParams[p] !== undefined) return texture.get(`${unit}:${textureParams[p]}`) ?? null;
    if (bufferParams[p] !== undefined) return buffer.get(bufferParams[p]) ?? null;
    return null;
  };
  return { gl, calls };
}
const tex = () => ({ kind: "texture" });
const buf = () => ({ kind: "buffer" });

test("a texture's levels add up, a replaced level is not counted twice, a delete frees them", () => {
  const { gl, calls } = fakeGl(), m = new GpuMemory(gl), t = tex();
  gl.bindTexture(TEXTURE_2D, t);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 64, 64, 0, 0x1908, 0x1401, null);
  assert.equal(m.allocated, 64 * 64 * 4);
  gl.texImage2D(TEXTURE_2D, 1, RGBA8, 32, 32, 0, 0x1908, 0x1401, null);
  assert.equal(m.allocated, 64 * 64 * 4 + 32 * 32 * 4);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 16, 16, 0, 0x1908, 0x1401, null); // resized
  assert.equal(m.allocated, 16 * 16 * 4 + 32 * 32 * 4);
  gl.deleteTexture(t);
  assert.equal(m.allocated, 0);
  gl.deleteTexture(t); // twice: no negative
  assert.equal(m.allocated, 0);
  // The calls reached the context (control: the counter doesn't swallow them).
  assert.deepEqual(calls.filter((c) => c === "texImage2D").length, 3);
});

test("mips: generateMipmap adds the chain, texStorage2D the declared levels, a cube map six faces", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), t = tex(), s = tex(), c = tex();
  gl.bindTexture(TEXTURE_2D, t);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 8, 8, 0, 0x1908, 0x1401, null);
  gl.generateMipmap(TEXTURE_2D);
  assert.equal(m.allocated, (64 + 16 + 4 + 1) * 4);
  gl.bindTexture(TEXTURE_2D, s);
  gl.texStorage2D(TEXTURE_2D, 3, RGBA8, 8, 8);
  assert.equal(m.allocated, (64 + 16 + 4 + 1) * 4 + (64 + 16 + 4) * 4);
  gl.bindTexture(CUBE, c);
  gl.texStorage2D(CUBE, 1, RGBA8, 4, 4);
  assert.equal(m.allocated, (64 + 16 + 4 + 1) * 4 + (64 + 16 + 4) * 4 + 6 * 16 * 4);
});

test("a compressed texture takes its data's size, or its blocks' when only a size is declared", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), a = tex(), b = tex();
  gl.bindTexture(TEXTURE_2D, a);
  gl.compressedTexImage2D(TEXTURE_2D, 0, DXT5, 16, 16, 0, new Uint8Array(256));
  assert.equal(m.allocated, 256);
  gl.bindTexture(TEXTURE_2D, b);
  gl.texStorage2D(TEXTURE_2D, 1, DXT1, 16, 16);
  assert.equal(m.allocated, 256 + 16 * 8);
});

test("texture units: the bound texture is the one of the active unit", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), a = tex(), b = tex();
  gl.bindTexture(TEXTURE_2D, a);
  gl.activeTexture(0x84C0 + 1);
  gl.bindTexture(TEXTURE_2D, b);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 2, 2, 0, 0x1908, 0x1401, null);
  gl.activeTexture(0x84C0);
  gl.deleteTexture(a);
  assert.equal(m.allocated, 16); // b's, a had nothing
  gl.deleteTexture(b);
  assert.equal(m.allocated, 0);
});

test("buffers: data or size, resized by a second bufferData, an element buffer follows its vertex array, deletes free", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), v = buf(), e1 = buf(), e2 = buf(), vao1 = {}, vao2 = {};
  gl.bindBuffer(ARRAY_BUFFER, v);
  gl.bufferData(ARRAY_BUFFER, new Float32Array(100), 0x88E4);
  assert.equal(m.allocated, 400);
  gl.bufferData(ARRAY_BUFFER, 1000, 0x88E8);
  assert.equal(m.allocated, 1000);
  gl.bindVertexArray(vao1);
  gl.bindBuffer(ELEMENT, e1);
  gl.bufferData(ELEMENT, new Uint16Array(10), 0x88E4);
  gl.bindVertexArray(vao2);
  gl.bindBuffer(ELEMENT, e2);
  gl.bufferData(ELEMENT, new Uint16Array(5), 0x88E4);
  gl.bindVertexArray(vao1); // e1 is bound again, not e2
  gl.bufferData(ELEMENT, new Uint16Array(20), 0x88E4);
  assert.equal(m.allocated, 1000 + 40 + 10);
  gl.deleteBuffer(v);
  gl.deleteBuffer(e1);
  gl.deleteBuffer(e2);
  assert.equal(m.allocated, 0);
});

test("render buffers: size, multisampling and delete", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), r = {}, d = {};
  gl.bindRenderbuffer(0x8D41, r);
  gl.renderbufferStorageMultisample(0x8D41, 4, RGBA8, 100, 50);
  assert.equal(m.allocated, 100 * 50 * 4 * 4);
  gl.bindRenderbuffer(0x8D41, d);
  gl.renderbufferStorage(0x8D41, 0x81A5, 10, 10); // DEPTH_COMPONENT16
  assert.equal(m.allocated, 100 * 50 * 16 + 200);
  gl.deleteRenderbuffer(r);
  assert.equal(m.allocated, 200);
});

test("a lost context counts nothing; what is made after the restore counts, and a late delete of the old object does not subtract", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl), old = tex(), fresh = tex();
  gl.bindTexture(TEXTURE_2D, old);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 4, 4, 0, 0x1908, 0x1401, null);
  assert.equal(m.allocated, 64);
  m.lost();
  assert.equal(m.allocated, 0);
  gl.bindTexture(TEXTURE_2D, fresh);
  gl.texImage2D(TEXTURE_2D, 0, RGBA8, 4, 4, 0, 0x1908, 0x1401, null);
  gl.deleteTexture(old);
  assert.equal(m.allocated, 64);
});

test("nothing on the draw path is wrapped: binds and draws are the context's own functions", () => {
  const { gl } = fakeGl();
  const before = ["bindTexture", "activeTexture", "bindBuffer", "bindBufferBase", "bindVertexArray", "bindRenderbuffer", "drawArrays", "getParameter"].map((n) => gl[n]);
  new GpuMemory(gl);
  assert.deepEqual(["bindTexture", "activeTexture", "bindBuffer", "bindBufferBase", "bindVertexArray", "bindRenderbuffer", "drawArrays", "getParameter"].map((n) => gl[n]), before);
  // Control: an allocation call is wrapped.
  const { gl: other } = fakeGl(), texImage = other.texImage2D;
  new GpuMemory(other);
  assert.notEqual(other.texImage2D, texImage);
});

test("the counter never changes a call's result, and a bad argument doesn't throw out of it", () => {
  const { gl } = fakeGl(), m = new GpuMemory(gl);
  assert.equal(gl.drawArrays(4, 0, 3), "drawArrays");
  assert.equal(gl.bindTexture(TEXTURE_2D, null), "bindTexture");
  assert.doesNotThrow(() => gl.texImage2D(TEXTURE_2D, 0, RGBA8, undefined, undefined));
  assert.doesNotThrow(() => gl.bufferData(ARRAY_BUFFER, undefined, 0));
  assert.equal(m.allocated, 0);
});

test("pixel sizes of the common formats", () => {
  assert.deepEqual([pixelBytes(RGBA8), pixelBytes(0x8051), pixelBytes(0x881A), pixelBytes(0x1908, 0x1908, 0x1401), pixelBytes(0x1907, 0x1907, 0x1406)], [4, 3, 8, 4, 12]);
});

test("a method put on the context's prototype after the counting began is called, and the count goes on", () => {
  const { gl: proto } = fakeGl(), gl = Object.create(proto), m = new GpuMemory(gl), b = buf(), freed: unknown[] = [];
  gl.bindBuffer(ARRAY_BUFFER, b);
  gl.bufferData(ARRAY_BUFFER, 100, 0x88E4);
  assert.equal(m.allocated, 100);
  const before = proto.deleteBuffer;
  proto.deleteBuffer = function (o: unknown) { freed.push(o); return before.call(this, o); };
  gl.deleteBuffer(b);
  assert.deepEqual(freed, [b]);
  assert.equal(m.allocated, 0);
});
