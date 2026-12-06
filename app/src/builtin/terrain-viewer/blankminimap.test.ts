// The blank minimap `w3proj pack` writes when the real one can't be made (a clone without the game,
// crates/w3proj/src/derived/blank-minimap.blp, w3proj::derived::BLANK_MINIMAP). A map without war3mapMap.blp crashes
// the game when it is selected (play checklist 02, 2026-12-05), so the pack never leaves it out.
//
// It is the app's encoding of a black picture in the layout the app wrote until 2026-12-06 (JPEG components 1–4,
// luminance tables only), not the World Editor's (lib/image/encode.ts): with it the game draws the map's terrain as
// the minimap (play checklist 02, 2026-12-06), which is what a pack without the game should give; a black picture the
// game takes would likely be shown black (play map 02-minimap-black-we-layout asks). So the file is kept as it is.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeBlp1Jpeg } from "../../lib/image/encode";
import { decodeImage } from "../../lib/image/index.ts";
import { repoPath } from "../../lib/testhelpers/testutil";
import { MINIMAP_JPEG_QUALITY, MINIMAP_SIZE } from "./minimap";

const file = () => new Uint8Array(readFileSync(repoPath("crates", "w3proj", "src", "derived", "blank-minimap.blp")));

test("the pack's blank minimap is the file the game was seen to draw the terrain for", () => {
  assert.equal(createHash("sha256").update(file()).digest("hex"), "68fbef2596a97c263cf004499ed0888bec7c889b3483469090c006c143f238a5");
  const black = new Uint8Array(MINIMAP_SIZE * MINIMAP_SIZE * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  const editorLayout = encodeBlp1Jpeg(MINIMAP_SIZE, MINIMAP_SIZE, black, MINIMAP_JPEG_QUALITY);
  assert.ok(!Buffer.from(file()).equals(Buffer.from(editorLayout)), "kept in the old layout, not remade in the World Editor's");
});

test("the pack's blank minimap reads back black, at the minimap's size", () => {
  const img = decodeImage(file(), "war3mapMap.blp");
  assert.deepEqual([img.width, img.height], [MINIMAP_SIZE, MINIMAP_SIZE]);
  const { rgba } = img.mip(0);
  let brightest = 0;
  for (let i = 0; i < img.width * img.height; i++) brightest = Math.max(brightest, rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  assert.ok(brightest < 8, `brightest channel ${brightest}`);
});
