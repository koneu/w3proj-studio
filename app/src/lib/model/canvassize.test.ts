import assert from "node:assert/strict";
import { test } from "node:test";
import { countingGl, tinyMdx } from "../testhelpers/countinggl";
import { backbufferSize, fitCanvas } from "./canvassize";
import { parseModel } from "./mdl";
import { ModelRenderer } from "./renderer";

/** A canvas like the browser's: width and height keep whole numbers only, and every set reallocates the buffer. */
function fakeCanvas(clientWidth: number, clientHeight: number, extra: object = {}) {
  let width = 300, height = 150;
  const c = {
    clientWidth, clientHeight, sets: 0, ...extra,
    get width() { return width; },
    set width(v: number) { width = Math.trunc(v) >>> 0; c.sets++; },
    get height() { return height; },
    set height(v: number) { height = Math.trunc(v) >>> 0; c.sets++; },
  };
  return c;
}

test("backbufferSize: whole pixels at fractional display scales, at least 1", () => {
  assert.deepEqual(backbufferSize(801, 601, 1.25), [1001, 751]);
  assert.deepEqual(backbufferSize(801, 601, 1.5), [1202, 902]);
  assert.deepEqual(backbufferSize(801, 601, 1.75), [1402, 1052]);
  assert.deepEqual(backbufferSize(0, 0, 1.5), [1, 1]);
  assert.deepEqual(backbufferSize(10, 10, Number.NaN), [10, 10]);
});

test("fitCanvas resizes once, then never again while nothing changes (DPR 1.25/1.5/1.75)", () => {
  for (const dpr of [1.25, 1.5, 1.75]) {
    const canvas = fakeCanvas(801, 601);
    assert.equal(fitCanvas(canvas, dpr)[2], true);
    const sets = canvas.sets;
    for (let i = 0; i < 5; i++) assert.equal(fitCanvas(canvas, dpr)[2], false, `frame ${i} at ${dpr}`);
    assert.equal(canvas.sets, sets, `no reallocation at ${dpr}`);
    canvas.clientWidth = 802;
    assert.equal(fitCanvas(canvas, dpr)[2], true, "a real change still resizes");
  }
});

test("ModelRenderer.render doesn't reallocate the backbuffer every frame at a fractional DPR", () => {
  const g = globalThis as { devicePixelRatio?: number };
  const before = g.devicePixelRatio;
  try {
    for (const dpr of [1.25, 1.5, 1.75]) {
      g.devicePixelRatio = dpr;
      const c = countingGl();
      const canvas = fakeCanvas(801, 601, { getContext: () => c.gl });
      const r = new ModelRenderer(canvas as unknown as HTMLCanvasElement, parseModel(tinyMdx("a.tga")));
      const clock = { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 };
      r.render(clock as never);
      const sets = canvas.sets;
      r.render(clock as never);
      r.render(clock as never);
      assert.equal(canvas.sets, sets, `frames after the first set no size at ${dpr}`);
      r.free();
    }
  } finally {
    g.devicePixelRatio = before;
  }
});
