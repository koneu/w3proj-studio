// we-compare's "exports": Export Minimap's pictures from both sides compared as blocks of the minimap kind. No World
// Editor and no app: pictures are made up.

import test from "node:test";
import assert from "node:assert/strict";
import * as core from "./we-compare-core.mjs";
import { decodePng } from "./pic-compare.mjs";
import { decodeImage } from "../src/lib/image/index";

const spec = (exports) => ({ name: "camps", input: { map: "C.w3x" }, exports });
const ok = { name: "camps", boxes: "terrain,water,doodads,camps,playable" };

test("a spec may name exports instead of files: boxes are checked, Studio's options come from them", () => {
  const s = core.parseSpec(spec([ok]), "/s");
  assert.deepEqual(s.compare, []);
  assert.deepEqual(s.exports.map((e) => [e.name, e.boxes, e.tolerance, e.block]), [["camps", "terrain,water,doodads,camps,playable", 8, 4]]);
  assert.deepEqual(s.exports[0].studio, {
    terrain: true, water: true, blight: false, pathing: false, doodads: true, units: false, regions: false, icons: false, camps: true, playableOnly: true, size: 256, smooth: true,
  });
  assert.equal(core.parseSpec({ name: "p", input: { map: "R.w3x" }, compare: ["war3map.wpm"] }, "/s").exports.length, 0, "control: none by default");
  for (const [e, re] of [[{ ...ok, boxes: "terrain,creeps" }, /unknown box creeps/], [{ ...ok, name: "Camps" }, /"name" is lower case/], [{ ...ok, tolerance: -1 }, /tolerance/],
    [{ ...ok, block: 0 }, /block/], [{ ...ok, extra: 1 }, /unknown key extra/], [{ name: "x" }, /boxes/]]) {
    assert.throws(() => core.parseSpec(spec([e]), "/s"), re, JSON.stringify(e));
  }
  assert.throws(() => core.parseSpec(spec([ok, ok]), "/s"), /used twice/);
  assert.throws(() => core.parseSpec({ name: "n", input: { map: "R.w3x" } }, "/s"), /names at least one file/, "control: no compare and no exports is still refused");
});

test("weDriveSteps: the export steps go after the spec's own, before the save", () => {
  const s = core.parseSpec(spec([ok]), "/s");
  const args = core.weDriveSteps([s], { mapOf: () => "in.w3x", saveOf: () => "we.w3x", exportOf: (sp, x) => `${sp.name}-${x.name}.tga` });
  assert.deepEqual(args, ["--map", "in.w3x", "--wait-ready", "--export-options", ok.boxes, "--export-minimap", "camps-camps.tga", "--save", "we.w3x", "--close"]);
  assert.equal(core.exportFile("camps", s.exports[0], "we"), "we-camps.tga");
  assert.equal(core.exportFile("camps", s.exports[0], "studio"), "studio-camps.png");
});

/** A PNG of RGB pixels (8 bits, no filter) for decodePng. */
async function png(size, at) {
  const { deflateSync } = await import("node:zlib");
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set(at(x, y), y * (size * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const b = Buffer.alloc(data.length + 12);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); data.copy(b, 8);
    b.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, "latin1"), data])), data.length + 8);
    return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function crc(buf) {
  let c, crcv = 0xffffffff;
  for (const byte of buf) { c = (crcv ^ byte) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcv = (crcv >>> 8) ^ c; }
  return (crcv ^ 0xffffffff) >>> 0;
}
/** A 24-bit TGA (top-left origin) of the same pixels, for the decoder of the app. */
function tga(size, at) {
  const out = Buffer.alloc(18 + size * size * 3);
  out[2] = 2; out.writeUInt16LE(size, 12); out.writeUInt16LE(size, 14); out[16] = 24; out[17] = 0x20;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const [r, g, b] = at(x, y); out.set([b, g, r], 18 + (y * size + x) * 3); }
  return out;
}

test("compareExport: the editor's TGA against Studio's PNG, blocks within the tolerance; an icon in another place differs", async () => {
  const [exp] = core.parseExports([ok]);
  const ground = (x, y) => [140, 100, 60];
  const withIcon = (cx, cy) => (x, y) => (Math.abs(x - cx) < 4 && Math.abs(y - cy) < 4 ? [0, 200, 0] : ground(x, y));
  const opts = { decode: decodeImage, decodePng };
  const same = core.compareExport(exp, tga(32, withIcon(10, 10)), await png(32, withIcon(10, 10)), opts);
  assert.equal(same.status, "MATCH", JSON.stringify(same.diffs));
  assert.equal(same.file, "export:camps");
  const moved = core.compareExport(exp, tga(32, withIcon(10, 10)), await png(32, withIcon(17, 10)), opts);
  assert.equal(moved.status, "DIFFERS", "control: the icon 7 pixels away is seen");
  const grain = core.compareExport(exp, tga(32, withIcon(10, 10)), await png(32, (x, y) => (Math.abs(x - 10) < 4 && Math.abs(y - 10) < 4 ? [0, 200, 0] : [143 + (x % 3), 100, 60])), opts);
  assert.equal(grain.status, "MATCH", "a little noise is within the tolerance");
  assert.equal(core.compareExport(exp, null, await png(32, ground), opts).status, "MISSING", "a picture that wasn't written is missing, not equal");
  assert.equal(core.compareExport(exp, Buffer.from("not an image"), await png(32, ground), opts).status, "ERROR");
});
