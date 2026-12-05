// The blank minimap `w3proj pack` writes when the real one can't be made (a clone without the game): it must be what
// the app's own minimap encoder makes of an all-black picture, in the format and size of the minimaps the app writes
// (crates/w3proj/src/derived/blank-minimap.blp, w3proj::derived::BLANK_MINIMAP). A map without war3mapMap.blp crashes
// the game when it is selected (play checklist 02, 2026-12-05), so the pack never leaves it out.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeBlp1Jpeg } from "../../lib/image/encode";
import { decodeImage } from "../../lib/image/index.ts";
import { repoPath } from "../../lib/testhelpers/testutil";
import { MINIMAP_JPEG_QUALITY, MINIMAP_SIZE } from "./minimap";

const file = () => new Uint8Array(readFileSync(repoPath("crates", "w3proj", "src", "derived", "blank-minimap.blp")));

function black(): Uint8Array {
  const px = new Uint8Array(MINIMAP_SIZE * MINIMAP_SIZE * 4);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  return px;
}

test("the pack's blank minimap is the app's minimap encoding of a black picture", () => {
  const made = encodeBlp1Jpeg(MINIMAP_SIZE, MINIMAP_SIZE, black(), MINIMAP_JPEG_QUALITY);
  assert.ok(Buffer.from(file()).equals(Buffer.from(made)), "crates/w3proj/src/derived/blank-minimap.blp is not the encoder's output");
});

test("the pack's blank minimap reads back black, at the minimap's size", () => {
  const img = decodeImage(file(), "war3mapMap.blp");
  assert.deepEqual([img.width, img.height], [MINIMAP_SIZE, MINIMAP_SIZE]);
  const { rgba } = img.mip(0);
  let brightest = 0;
  for (let i = 0; i < img.width * img.height; i++) brightest = Math.max(brightest, rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  assert.ok(brightest < 8, `brightest channel ${brightest}`);
});
