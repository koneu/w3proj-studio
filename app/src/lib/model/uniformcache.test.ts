import assert from "node:assert/strict";
import { test } from "node:test";
import { UniformCache } from "./uniformcache";

/** A context that notes every uniform call as [method, location, ...values]. */
function recording() {
  const calls: unknown[][] = [];
  const note = (name: string) => (...args: unknown[]) => { calls.push([name, ...args.map((a) => (ArrayBuffer.isView(a) ? [...(a as Float32Array)] : a))]); };
  const gl = {
    TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1,
    uniform1f: note("1f"), uniform1i: note("1i"), uniform2f: note("2f"), uniform2i: note("2i"), uniform3f: note("3f"), uniform4f: note("4f"),
    uniform3fv: note("3fv"), uniform4fv: note("4fv"), uniformMatrix3fv: note("m3"), uniformMatrix4fv: note("m4"),
    activeTexture: note("active"), bindTexture: note("bind"),
  } as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

test("a uniform set again to the value it holds makes no call; a new value does", () => {
  const { gl, calls } = recording();
  const uc = new UniformCache(gl);
  const a = {} as WebGLUniformLocation, b = {} as WebGLUniformLocation;
  uc.uniform1f(a, 0.5);
  uc.uniform1f(a, 0.5);
  uc.uniform1f(b, 0.5);
  uc.uniform1f(a, 0.25);
  uc.uniform3f(a, 1, 2, 3);
  uc.uniform3f(a, 1, 2, 3);
  uc.uniform3f(a, 1, 2, 4);
  assert.deepEqual(calls, [["1f", a, 0.5], ["1f", b, 0.5], ["1f", a, 0.25], ["3f", a, 1, 2, 3], ["3f", a, 1, 2, 4]]);
});

test("values are compared as the shader holds them (32-bit floats), integers as they are", () => {
  const { gl, calls } = recording();
  const uc = new UniformCache(gl);
  const a = {} as WebGLUniformLocation, i = {} as WebGLUniformLocation;
  uc.uniform1f(a, 0.1);
  uc.uniform1f(a, Math.fround(0.1));
  assert.equal(calls.length, 1, "0.1 and its 32-bit float are the same uniform value");
  uc.uniform1i(i, 16777217);
  uc.uniform1i(i, 16777216);
  assert.equal(calls.length, 3, "control: integers past 2^24 stay apart");
  uc.uniform1f(a, NaN);
  uc.uniform1f(a, NaN);
  assert.equal(calls.length, 5, "NaN is never taken as held");
});

test("a location the shader doesn't have (null) makes no call at all", () => {
  const { gl, calls } = recording();
  const uc = new UniformCache(gl);
  uc.uniform1f(null, 1);
  uc.uniform4fv(null, new Float32Array(4));
  uc.uniformMatrix4fv(null, false, new Float32Array(16));
  assert.deepEqual(calls, []);
});

test("arrays and matrices are compared whole; a part of an array goes through and is forgotten", () => {
  const { gl, calls } = recording();
  const uc = new UniformCache(gl);
  const m = {} as WebGLUniformLocation, v = {} as WebGLUniformLocation;
  const id = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  uc.uniformMatrix4fv(m, false, id);
  uc.uniformMatrix4fv(m, false, Float32Array.from(id));
  const moved = Float32Array.from(id);
  moved[12] = 5;
  uc.uniformMatrix4fv(m, false, moved);
  assert.equal(calls.length, 2, "the same matrix in a new array is held; one changed element isn't");
  uc.uniform4fv(v, [1, 2, 3, 4]);
  uc.uniform4fv(v, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(calls.length, 4, "a longer array is new");
  uc.uniform4fv(v, new Float32Array([9, 9, 9, 9, 1, 2, 3, 4]), 4, 4);
  uc.uniform4fv(v, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(calls.length, 6, "after a set with an offset the next whole set goes to the program");
});

test("clear forgets every value: each next set goes to the program", () => {
  const { gl, calls } = recording();
  const uc = new UniformCache(gl);
  const a = {} as WebGLUniformLocation;
  uc.uniform2f(a, 1, 2);
  uc.clear();
  uc.uniform2f(a, 1, 2);
  assert.equal(calls.length, 2);
});
