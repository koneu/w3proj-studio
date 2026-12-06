import assert from "node:assert/strict";
import { test } from "node:test";
import { parseW3e } from "./w3e";
import { w3eFromText, w3eToText } from "./w3etext";

/** The Rust tests' sample (crates/w3proj/src/w3e.rs), with an unprintable cliff id. */
const TEXT = "W3E version 12\ntileset L\ncustom-tilesets 1\nground Ldrt Lgrs Lrok\ncliffs CLdi hex:00000000\ncorners 5 3\noffset -320 bits:3f000000\n"
  + "\n[height]\n0*4 -12\n0 0 -12 0 0\n-12 0*4\n"
  + "\n[water] all 100\n"
  + "\n[water-bits]\n00000\n00000\n00010\n"
  + "\n[texture]\n12012\n20120\n01201\n"
  + "\n[variation]\nins16\npu38d\n05afk\n"
  + "\n[cliff-variation] all 0\n"
  + "\n[cliff-texture] all f\n"
  + "\n[layer] all 2\n"
  + "\n[flags]\n00000\n00000\n00005\n";

test("unprintable tile ids round-trip as hex:XXXXXXXX", () => {
  const bytes = w3eFromText(TEXT);
  // Header 13 bytes, 3 ground ids (+count), the cliff count and CLdi: the zero id follows.
  assert.deepEqual([...bytes.subarray(13 + 4 + 12 + 4 + 4, 13 + 4 + 12 + 4 + 8)], [0, 0, 0, 0]);
  assert.equal(w3eToText(bytes), TEXT);
  assert.throws(() => w3eFromText(TEXT.replace("hex:00000000", "hex:0000000g")), /war3map\.w3e: tile id "hex:0000000g" isn't 4 characters or hex:XXXXXXXX/);
});

test("a cliff list of three and corners on number 2 round-trip (example map 29: CLdi CLgr CAdi)", () => {
  const text = TEXT.replace("cliffs CLdi hex:00000000", "cliffs CLdi CLgr CAdi").replace("[cliff-texture] all f", "[cliff-texture]\nf2f2f\n01201\nfffff");
  const bytes = w3eFromText(text);
  assert.equal(w3eToText(bytes), text);
  const t = parseW3e(bytes);
  assert.deepEqual(t.cliffTiles, ["CLdi", "CLgr", "CAdi"]);
  // The text's first row is the north one.
  assert.deepEqual(t.corners.slice(10, 15).map((c) => c.cliffTexture), [15, 2, 15, 2, 15]);
});

test("tile numbers up to 63 (more tiles than the World Editor's 16) round-trip", () => {
  // The grid's digits for 15, 16, 35, 36 and 63: past base 36 they go on through the capitals, "+" and "/".
  const ids = Array.from({ length: 64 }, (_, i) => `T${String(i).padStart(3, "0")}`).join(" ");
  const text = TEXT.replace("ground Ldrt Lgrs Lrok", `ground ${ids}`).replace("[texture]\n12012\n20120\n01201", "[texture]\nfgzA/\n00000\n00000");
  const bytes = w3eFromText(text);
  assert.equal(w3eToText(bytes), text);
  assert.deepEqual(parseW3e(bytes).corners.slice(10, 15).map((c) => c.texture), [15, 16, 35, 36, 63]);
});

test("the header takes the keys the writer writes, each once, and no conflict markers (w3e.rs alike)", () => {
  assert.doesNotThrow(() => w3eFromText(TEXT));
  assert.throws(() => w3eFromText(TEXT.replace("corners 5 3\n", "corners 5 3\ncorner 5 3\n")), /war3map\.w3e: unknown header line "corner 5 3"/);
  assert.throws(() => w3eFromText(TEXT.replace("tileset L\n", "tileset L\ntileset A\n")), /war3map\.w3e: "tileset" appears twice in the header/);
  assert.throws(() => w3eFromText(TEXT.replace("tileset L\n", "<<<<<<< HEAD\ntileset L\n=======\ntileset A\n>>>>>>> theirs\n")), /war3map\.w3e\.txt has merge conflict markers: resolve the conflict first/);
});

test("a terrain without corners (a width or height of 0) is written all 0 and reads back (w3e.rs alike)", () => {
  for (const size of ["0 3", "4 0", "0 0"]) {
    const head = TEXT.slice(0, TEXT.indexOf("\n\n")).replace("corners 5 3", `corners ${size}`);
    const grids = ["height", "water", "water-bits", "texture", "variation", "cliff-variation", "cliff-texture", "layer", "flags"].map((n) => `[${n}] all 0`);
    const bytes = w3eFromText(`${head}\n\n${grids.join("\n")}\n`);
    const text = w3eToText(bytes);
    assert.match(text, /\n\[height\] all 0\n/, size);
    assert.deepEqual(w3eFromText(text), bytes, size);
  }
});
