import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gameCli, mainCheckout } from "../testhelpers/gamefiles";
import { skipOrFail } from "../testhelpers/testutil";
import { encodeBlp1Jpeg } from "./encode";
import { decodeImage } from "./index";

/** 8×8: red rising left to right, alpha opaque on the left half, clear on the right. */
function sample(): Uint8Array {
  const px = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const i = (y * 8 + x) * 4;
    px.set([x * 32, 128, 64, x < 4 ? 255 : 0], i);
  }
  return px;
}

test("BLP1 JPEG with alpha and mipmaps: every level, alpha kept", () => {
  const img = decodeImage(encodeBlp1Jpeg(8, 8, sample(), 95, { alpha: true, mipmaps: true }));
  assert.equal(img.mipCount, 4);
  assert.deepEqual([0, 1, 2, 3].map((k) => img.mip(k).width), [8, 4, 2, 1]);
  const top = img.mip(0).rgba;
  // JPEG is lossy: close, not exact.
  assert.ok(Math.abs(top[3] - 255) < 12, `left alpha ${top[3]}`);
  assert.ok(top[7 * 4 + 3] < 12, `right alpha ${top[7 * 4 + 3]}`);
  assert.ok(Math.abs(top[7 * 4] - 224) < 20, `red ${top[7 * 4]}`);
});

test("defaults (minimaps): one level, opaque", () => {
  const img = decodeImage(encodeBlp1Jpeg(8, 8, sample()));
  assert.equal(img.mipCount, 1);
  assert.ok(img.mip(0).rgba[7 * 4 + 3] > 240);
});

// The World Editor's war3mapMap.blp (play checklist 02, 2026-12-06: the game showed the app's minimap black, written
// with JPEG components 1–4 and only the luminance tables; every editor-saved minimap of the corpus has components 0–3,
// both Annex K table pairs, EOI and zeros up to its only level at 1180, picture type 5).
// SHA-256 of bytes 160–1179 (the JPEG header's tables, EOI, zeros) in all 24 JPEG minimaps of smoketest_maps.
const EDITOR_HEADER_SHA256 = "f3902d293b5288b80383d972b445dae01c811d1cea6f31b2544584d64be0afc3";

/** The segments (marker, body) of a JPEG stream up to its first scan. */
function segments(b: Uint8Array): { marker: number; body: Uint8Array }[] {
  const out: { marker: number; body: Uint8Array }[] = [];
  for (let i = 0; i + 4 <= b.length;) {
    assert.equal(b[i], 0xff, `marker at ${i}`);
    const marker = b[i + 1];
    if (marker === 0xd8) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    out.push({ marker, body: b.subarray(i + 4, i + 2 + len) });
    if (marker === 0xda) break;
    i += 2 + len;
  }
  return out;
}

test("minimap BLP in the World Editor's layout: components 0-3, both table pairs, first level at 1180, type 5", () => {
  const px = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 37) & 255;
  const b = encodeBlp1Jpeg(256, 256, px, 40);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  assert.equal(v.getUint32(20, true), 5, "picture type");
  assert.equal(v.getUint32(156, true), 572, "JPEG header size");
  assert.equal(v.getUint32(28, true), 1180, "first level's offset");
  assert.equal(createHash("sha256").update(b.subarray(160, 1180)).digest("hex"), EDITOR_HEADER_SHA256, "header bytes as the editor's");
  const header = segments(b.subarray(160, 160 + 572));
  assert.deepEqual(header.map((s) => [s.marker, s.body[0]]), [[0xdb, 0], [0xdb, 1], [0xc4, 0x00], [0xc4, 0x10], [0xc4, 0x01], [0xc4, 0x11]]);
  const level = segments(b.subarray(1180, 1180 + v.getUint32(92, true)));
  const sof = level.find((s) => s.marker === 0xc0)!.body, sos = level.find((s) => s.marker === 0xda)!.body;
  assert.deepEqual(Array.from(sof.subarray(5)), [4, 0, 0x11, 0, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0], "frame components (count; id, sampling, table)");
  assert.deepEqual(Array.from(sos), [4, 0, 0, 1, 0, 2, 0, 3, 0, 0, 63, 0], "scan components");
  // Still the picture: B, G, R, A in that order, read back by the app's reader.
  const back = decodeImage(b, "war3mapMap.blp").mip(0).rgba;
  for (const i of [0, 1, 2, 4000 * 4 + 1]) assert.ok(Math.abs(back[i] - px[i]) < 60, `channel ${i}: ${back[i]} vs ${px[i]}`);
});

// Maps the current World Editor saved (smoketest_maps): their war3mapMap.blp, decoded and encoded again at the
// editor's quality, are the same bytes; the picture the app makes is written as the editor writes it.
const EDITOR_SAVED = ["cliff.w3m", "empty_map_on_newest_world_editor.w3m", "light_map.w3m"];

test("the World Editor's saved minimaps encode again into the same bytes (corpus)", (ctx): void => {
  const cli = gameCli(), where = mainCheckout();
  const corpus = where ? process.env.W3PROJ_CORPUS ?? join(where.main, "smoketest_maps") : null;
  if (!cli || !corpus || !EDITOR_SAVED.every((m) => existsSync(join(corpus, m)))) return skipOrFail(ctx, "no release CLI or corpus maps (smoketest_maps)");
  for (const m of EDITOR_SAVED) {
    const r: SpawnSyncReturns<Buffer> = spawnSync(cli.bin, ["cat", join(corpus, m), "war3mapMap.blp"], { maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, `${m}: ${r.stderr}`);
    const saved = new Uint8Array(r.stdout);
    const again = encodeBlp1Jpeg(256, 256, decodeImage(saved, "war3mapMap.blp").mip(0).rgba, 40);
    assert.ok(Buffer.from(again).equals(Buffer.from(saved)), `${m}: ${again.length} bytes against the editor's ${saved.length}`);
  }
});

test("BLP1 JPEG whose header claims 16384×16384 over a 16×16 picture is refused, not allocated (1 GB)", () => {
  const b = encodeBlp1Jpeg(16, 16, new Uint8Array(16 * 16 * 4).fill(128), 80, { alpha: true, mipmaps: true });
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  d.setUint32(12, 16384, true);
  d.setUint32(16, 16384, true);
  assert.throws(() => decodeImage(b).mip(0), /BLP1 JPEG level of 16384×16384 over a 16×16 picture/);
  // Control: the honest file decodes.
  const ok = encodeBlp1Jpeg(16, 16, new Uint8Array(16 * 16 * 4).fill(128), 80, { alpha: true, mipmaps: true });
  assert.equal(decodeImage(ok).mip(0).width, 16);
});
