import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NODE_ID, parseMdx, renameTextures } from "./mdx";

/** A minimal model: version, two textures. */
function model(paths: string[]): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const tag = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  tag("MDLX");
  tag("VERS"); u32(4); u32(1800);
  tag("TEXS"); u32(paths.length * 268);
  for (const p of paths) {
    u32(0);
    const b = new Array(260).fill(0);
    [...p].forEach((c, i) => { b[i] = c.charCodeAt(0); });
    parts.push(...b);
    u32(3);
  }
  return new Uint8Array(parts);
}

/** A v1800 model with one material of one Reforged layer: textures 0 (stone) to 4, slots diffuse 0, normal 1,
 *  ORM 2; the diffuse slot plays textures 3, 4 and the normal slot 1, 2 when `flipbook` is set (as the HD City
 *  Fountain's water does), on global sequence 0. */
function reforgedLayer(flipbook: boolean): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const f32 = (v: number) => { const b = new Uint8Array(new Float32Array([v]).buffer); parts.push(...b); };
  const tag = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  const kmtf = (ids: number[]) => { tag("KMTF"); u32(ids.length); u32(0); u32(0); ids.forEach((id, i) => { u32(i * 33); u32(id); }); };
  const sizeAt = (at: number) => { const n = parts.length - at; parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24); };
  tag("MDLX");
  tag("VERS"); u32(4); u32(1800);
  tag("GLBS"); u32(4); u32(1633);
  tag("TEXS"); u32(5 * 268);
  for (let t = 0; t < 5; t++) { u32(0); parts.push(...new Array(260).fill(0)); u32(3); }
  tag("MTLS");
  const chunk = parts.length; u32(0);
  const material = parts.length; u32(0); u32(0); u32(0);
  tag("LAYS"); u32(1);
  const layer = parts.length; u32(0);
  u32(2); u32(0); u32(0); u32(0xffffffff); u32(0); f32(0.5); // filter, shading, texture, no TXAN, coord, alpha
  f32(1); f32(0); f32(0); f32(0); f32(0); f32(0); // emissive gain, fresnel colour, opacity, team colour
  u32(1); u32(3); // HD, three slots
  u32(0); u32(0); if (flipbook) kmtf([3, 4]);
  u32(0); u32(1); if (flipbook) kmtf([1, 2]);
  u32(2); u32(2);
  sizeAt(layer); sizeAt(material);
  const n = parts.length - chunk - 4; parts.splice(chunk, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  return new Uint8Array(parts);
}

test("a Reforged layer's diffuse flipbook is its texture track; the normal slot's is kept per slot", () => {
  const layer = parseMdx(reforgedLayer(true)).materials[0].layers[0];
  assert.deepEqual(layer.textureIds, [0, 0, 2], "the stone's diffuse is what the layer names");
  assert.deepEqual([...(layer.textureTrack?.values ?? [])], [3, 4], "the water's frames");
  assert.equal(layer.textureTrack?.globalSeq, 0);
  assert.deepEqual([...(layer.slotTracks?.[1]?.values ?? [])], [1, 2]);
  assert.equal(layer.slotTracks?.[2], undefined);
  const still = parseMdx(reforgedLayer(false)).materials[0].layers[0];
  assert.equal(still.textureTrack, undefined);
  assert.equal(still.slotTracks, undefined);
});

/** A model of `version` with one light per entry of `lights`, in one of the three layouts measured on real models:
 *  `words` 18 (72 bytes, versions 1600–1800: type, a word, start, end, colour, intensity, ambient colour and
 *  intensity, shadow intensity and five more), 12 (48 bytes, version 1200: type, start, end, colour, intensity,
 *  ambient colour and intensity, shadow intensity) or 11 (44 bytes, versions 800–1100: the same without the shadow
 *  intensity). `values` are the words after the end (colour, intensity, …; 1 for those not given); `track` adds an
 *  intensity track (KLAI, 10) after the values, `visibility` a visibility track (KLAV, two Hermite keys) after that;
 *  `size` overrides the light's stated size. */
function lightModel(lights: { words: 11 | 12 | 18; start: number; end: number; values?: number[]; track?: boolean; visibility?: boolean; size?: number }[], version = 1800): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const f32 = (v: number) => { const b = new Uint8Array(new Float32Array([v]).buffer); parts.push(...b); };
  const tag = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  tag("MDLX");
  tag("VERS"); u32(4); u32(version);
  tag("LITE");
  const chunk = parts.length; u32(0);
  lights.forEach((l, i) => {
    const at = parts.length; u32(0);
    u32(96); parts.push(...new Array(80).fill(0)); u32(i); u32(0xffffffff); u32(0x200); // node: size, name, id, parent, flags
    u32(0); if (l.words === 18) u32(i % 2);
    f32(l.start); f32(l.end);
    const rest = l.words === 18 ? 14 : l.words - 3;
    for (let k = 0; k < rest; k++) f32(l.values?.[k] ?? 1);
    if (l.track) { tag("KLAI"); u32(1); u32(0); u32(0xffffffff); u32(0); f32(10); }
    if (l.visibility) { tag("KLAV"); u32(2); u32(2); u32(0xffffffff); for (const [t, v] of [[0, 1], [500, 0]]) { u32(t); f32(v); f32(0); f32(0); } }
    const n = l.size ?? parts.length - at;
    parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  });
  const n = parts.length - chunk - 4;
  parts.splice(chunk, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  return new Uint8Array(parts);
}

test("lights: how far each reaches, in the Reforged layout (version 1800), with or without tracks", () => {
  const m = parseMdx(lightModel([{ words: 18, start: 80, end: 200 }, { words: 18, start: 0, end: 10, track: true }, { words: 18, start: 50, end: 300, visibility: true }, { words: 18, start: 5, end: 60, track: true, visibility: true }]));
  assert.deepEqual(m.lights?.map((l) => [l.attenuationStart, l.attenuationEnd]), [[80, 200], [0, 10], [50, 300], [5, 60]]);
  assert.deepEqual(m.lights?.map((l) => l.node.objectId), [0, 1, 2, 3]);
  // Colour and intensity (the helper writes 1 for every value after the attenuation; an animated one's first key, 10,
  // stands in for it), and the intensity's track.
  assert.deepEqual(m.lights?.map((l) => [...l.color, l.intensity]), [[1, 1, 1, 1], [1, 1, 1, 10], [1, 1, 1, 1], [1, 1, 1, 10]]);
  assert.deepEqual(m.lights?.map((l) => (l.intensityTrack ? [...l.intensityTrack.values] : null)), [null, [10], null, [10]]);
  assert.equal(m.lights?.some((l) => l.colorTrack), false);
  assert.deepEqual(m.warnings, []);
  assert.equal(parseMdx(model(["a.blp"])).lights, undefined, "a model without lights has none");
});

test("lights: the classic 44-byte layout (versions 800–1100) and version 1200's 48 bytes, with and without tracks", () => {
  // As the custom models measured: colour, intensity 18, white ambient colour, ambient intensity 0 (a torch's light).
  const values = [1, 0.5, 0.25, 18, 1, 1, 1, 0];
  for (const version of [800, 1000, 1100]) {
    const m = parseMdx(lightModel([{ words: 11, start: 80, end: 200, values }, { words: 11, start: 30, end: 120, values, track: true }, { words: 11, start: 60, end: 250, values, visibility: true }, { words: 11, start: 5, end: 40, values, track: true, visibility: true }], version));
    assert.deepEqual(m.lights?.map((l) => [l.attenuationStart, l.attenuationEnd]), [[80, 200], [30, 120], [60, 250], [5, 40]], `v${version}`);
    assert.deepEqual(m.lights?.map((l) => [...l.color, l.intensity]), [[1, 0.5, 0.25, 18], [1, 0.5, 0.25, 10], [1, 0.5, 0.25, 18], [1, 0.5, 0.25, 10]], `v${version}`);
    assert.deepEqual(m.lights?.map((l) => !!l.intensityTrack), [false, true, false, true], `v${version}`);
    assert.deepEqual(m.warnings, []);
  }
  // Version 1200: a shadow intensity (0.4) after the ambient intensity.
  const v1200 = parseMdx(lightModel([{ words: 12, start: 80, end: 200, values: [...values, 0.4] }, { words: 12, start: 30, end: 120, values: [...values, 0.4], track: true, visibility: true }], 1200));
  assert.deepEqual(v1200.lights?.map((l) => [l.attenuationStart, l.attenuationEnd, l.intensity]), [[80, 200, 18], [30, 120, 10]]);
});

test("lights: the fixed values the World Editor copies into a doodad's light block, an animated intensity's too", () => {
  // Version 1800: colour, intensity 0 (animated: KLAI 10), ambient colour and intensity, shadow intensity 0.6, casting
  // start 30 and end 90, quadratic 0.002, linear 0.03, damping 0.0004 (make-doo-lights.mjs LightA's numbers).
  const f = Math.fround;
  const values = [0.25, 0.5, 0.75, 0, 0.1, 0.2, 0.3, 0.7, 0.6, 30, 90, 0.002, 0.03, 0.0004];
  const [hd] = parseMdx(lightModel([{ words: 18, start: 50, end: 300, values, track: true }])).lights ?? [];
  assert.equal(hd.intensity, 10, "the drawn intensity is the track's first key");
  assert.deepEqual(hd.fixed, { color: [0.25, 0.5, 0.75], intensity: 0, shadowStart: 30, shadowEnd: 90, quadratic: f(0.002), linear: f(0.03), damping: f(0.0004) });
  // Before version 1600 there is no casting range or falloff: the editor's defaults (a version-800 text model measured).
  const defaults = { shadowStart: 0, shadowEnd: 0, quadratic: f(0.0005), linear: 0, damping: f(0.00001) };
  for (const [words, version] of [[11, 800], [12, 1200]] as const) {
    const [old] = parseMdx(lightModel([{ words, start: 80, end: 200, values: [1, 0.5, 0.25, 18, 1, 1, 1, 0, 0.4] }], version)).lights ?? [];
    assert.deepEqual(old.fixed, { color: [1, 0.5, 0.25], intensity: 18, ...defaults }, `v${version}`);
  }
});

test("lights: a damaged one is left out or warned about, never read past its end", () => {
  // Too short to hold the values: no light, but the node is there and the model reads.
  const short = parseMdx(lightModel([{ words: 12, start: 1, end: 2, size: 4 + 96 + 20 }]));
  assert.equal(short.lights, undefined);
  assert.ok(short.warnings.length > 0, "the light's stated size doesn't match the chunk");
  // Values that make no sense.
  assert.equal(parseMdx(lightModel([{ words: 18, start: -5, end: NaN }])).lights, undefined);
  // A stated size under the size field itself.
  const tiny = parseMdx(lightModel([{ words: 18, start: 1, end: 2, size: 2 }]));
  assert.equal(tiny.lights, undefined);
  assert.ok(tiny.warnings.some((w) => w.startsWith("LITE")));
});

/** A chunk `tag` of objects with an outer size (attachments, emitters, cameras' kin): each a node numbered `i` and
 *  8 bytes of the object's own after it; `sizes[i]` overrides an object's stated size. */
function objectModel(tag: string, count: number, sizes: Record<number, number> = {}): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const put = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  put("MDLX");
  put("VERS"); u32(4); u32(800);
  put(tag);
  const chunk = parts.length; u32(0);
  for (let i = 0; i < count; i++) {
    const at = parts.length; u32(0);
    u32(96); parts.push(...new Array(80).fill(0)); u32(i); u32(0xffffffff); u32(0); // node: size, name, id, parent, flags
    u32(7); u32(7);
    const n = sizes[i] ?? parts.length - at;
    parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  }
  const n = parts.length - chunk - 4;
  parts.splice(chunk, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  return new Uint8Array(parts);
}

test("objects with an outer size: their nodes are read and the rest skipped; a size of 0 or past the chunk is refused", () => {
  for (const tag of ["ATCH", "PREM", "CORN", "LITE"]) {
    const sane = parseMdx(objectModel(tag, 2));
    assert.deepEqual(sane.nodes.map((n) => n.objectId), [0, 1], tag);
    assert.deepEqual(sane.warnings, [], tag);
    // A size of 0 (or under the size field) sent the reader back to the object's start for ever; past the chunk
    // it read the next chunk as this one's objects. Either way the chunk is left out with a warning.
    for (const size of [0, 3, 4 + 104 + 4]) {
      const bad = parseMdx(objectModel(tag, 2, { 1: size }));
      assert.ok(bad.warnings.some((w) => w.startsWith(`${tag}: `)), `${tag}, size ${size}: ${bad.warnings}`);
    }
  }
});

test("PopcornFX emitters (CORN): multipliers, the effect's path, the animation guide and the tracks; a short one is only its node", () => {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const f32 = (v: number) => parts.push(...new Uint8Array(new Float32Array([v]).buffer));
  const put = (s: string, pad = s.length) => parts.push(...[...s].map((c) => c.charCodeAt(0)), ...new Array(pad - s.length).fill(0));
  const sized = (at: number) => { const n = parts.length - at; parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24); };
  put("MDLX"); put("VERS"); u32(4); u32(1000);
  put("CORN");
  const chunk = parts.length; u32(0);
  // The first: everything. The second: cut after its node, as the older test's objects are.
  for (const whole of [true, false]) {
    const at = parts.length; u32(0);
    u32(96); put(whole ? "Fire" : "Short", 80); u32(whole ? 0 : 1); u32(0xffffffff); u32(0x1000);
    if (whole) {
      f32(1.5); f32(2); f32(0.5);
      f32(0.25); f32(0.5); f32(0.75); f32(0.4); u32(1);
      put("Doodads\\Torch\\Fire.pkfx", 260); put("Always=on, Death=off", 260);
      put("KPPV"); u32(2); u32(0); u32(0xffffffff); u32(0); f32(1); u32(500); f32(0);
      put("KPPE"); u32(1); u32(0); u32(0xffffffff); u32(0); f32(3);
    } else { u32(7); u32(7); }
    sized(at);
  }
  const n = parts.length - chunk - 4;
  parts.splice(chunk, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  const m = parseMdx(new Uint8Array(parts));
  assert.deepEqual(m.warnings, []);
  assert.deepEqual(m.nodes.map((n) => n.name), ["Fire", "Short"]);
  assert.equal(m.popcorn?.length, 1);
  const e = m.popcorn![0];
  assert.deepEqual([e.node.objectId, e.lifeSpan, e.emissionRate, e.speed, e.color, Math.fround(e.alpha), e.replaceableId], [0, 1.5, 2, 0.5, [0.25, 0.5, 0.75], Math.fround(0.4), 1]);
  assert.deepEqual([e.path, e.guide], ["Doodads\\Torch\\Fire.pkfx", "Always=on, Death=off"]);
  assert.deepEqual([[...e.visibilityTrack!.times], [...e.visibilityTrack!.values], [...e.emissionRateTrack!.values], e.alphaTrack], [[0, 500], [1, 0], [3], undefined]);
  // Drawn now, so no longer among the chunks left out.
  assert.equal(m.skipped.includes("CORN"), false);
});

test("texture paths are renamed in place; the rest of the file stays", () => {
  const src = model(["Doodads/X/Rock_Diffuse.tif", "ReplaceableTextures/EnvironmentMap.blp"]);
  const out = renameTextures(src, (p) => p.replace(/\.tif$/, ".dds"));
  assert.equal(out.length, src.length);
  const m = parseMdx(out);
  assert.deepEqual(m.textures.map((t) => t.path), ["Doodads/X/Rock_Diffuse.dds", "ReplaceableTextures/EnvironmentMap.blp"]);
  assert.deepEqual(m.textures.map((t) => t.flags), [3, 3]);
  // The source is untouched.
  assert.equal(parseMdx(src).textures[0].path, "Doodads/X/Rock_Diffuse.tif");
  assert.throws(() => renameTextures(src, () => "x".repeat(300)));
});

test("renaming walks only the texture entries a file holds, whatever its TEXS size claims", () => {
  const src = model(["A.blp", "B.blp"]);
  const at = [...src.keys()].find((i) => String.fromCharCode(...src.subarray(i, i + 4)) === "TEXS")!;
  const seen = (buf: Uint8Array) => { const paths: string[] = []; renameTextures(buf, (p) => (paths.push(p), p)); return paths; };
  // The control: the true size walks both entries.
  assert.deepEqual(seen(src), ["A.blp", "B.blp"]);
  // A size of billions over the same bytes: the two entries there, not 16 million absent ones.
  const damaged = src.slice();
  new DataView(damaged.buffer).setUint32(at + 4, 0xfffffff0, true);
  assert.deepEqual(seen(damaged).slice(0, 2), ["A.blp", "B.blp"]);
  assert.ok(seen(damaged).length <= damaged.length / 268, `${seen(damaged).length} entries walked in ${damaged.length} bytes`);
});

test("a geoset that claims more vertices than the file holds is refused before anything that large is made", () => {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const tag = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  tag("MDLX");
  tag("VERS"); u32(4); u32(800);
  tag("GEOS"); u32(16);
  u32(16); tag("VRTX"); u32(0x15555555); u32(0);
  assert.throws(() => parseMdx(new Uint8Array(parts)), /GEOS: geoset VRTX: \d+ bytes needed/);
});

test("the container: nothing, a wrong magic and every cut of a model are refused with an Error or read with a warning", () => {
  assert.throws(() => parseMdx(new Uint8Array(0)), /not an MDX model|short|end|need|read/i, "an empty file");
  assert.throws(() => parseMdx(new Uint8Array([0x4d, 0x44])), Error, "two bytes");
  assert.throws(() => parseMdx(new TextEncoder().encode("MDLY\0\0\0\0")), /not an MDX model/, "a wrong magic");
  assert.throws(() => parseMdx(new TextEncoder().encode("mdlx")), /not an MDX model|short|end|need|read/i, "the magic in lower case");
  // Just the magic is a model with nothing in it.
  assert.equal(parseMdx(new TextEncoder().encode("MDLX")).geosets.length, 0);
  for (const [what, whole] of [["two textures", model(["a.blp", "b.blp"])], ["a Reforged layer", reforgedLayer(true)]] as const) {
    assert.ok(parseMdx(whole).warnings.length === 0, `${what}: the whole model reads clean (control)`);
    let refused = 0, warned = 0;
    for (let n = 0; n < whole.length; n++) {
      try {
        const m = parseMdx(whole.subarray(0, n));
        if (m.warnings.length) warned++;
      } catch (e) {
        // A refusal is the parser's own Error: a TypeError or RangeError would be an unchecked read.
        assert.ok(e instanceof Error && e.constructor === Error, `${what}, ${n} of ${whole.length} bytes: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`);
        refused++;
      }
    }
    assert.ok(refused > 0, `${what}: a cut file is refused at least sometimes (control)`);
  }
});

/** A model of `version` with one material that names `shader` and has one classic layer per texture id in `ids`. */
function shaderMaterial(version: number, shader: string, ids: number[]): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const f32 = (v: number) => parts.push(...new Uint8Array(new Float32Array([v]).buffer));
  const tag = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  const sizeAt = (at: number) => { const n = parts.length - at; parts.splice(at, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24); };
  tag("MDLX");
  tag("VERS"); u32(4); u32(version);
  tag("MTLS");
  const chunk = parts.length; u32(0);
  const material = parts.length; u32(0); u32(0); u32(0);
  const name = new Array(80).fill(0);
  [...shader].forEach((c, i) => { name[i] = c.charCodeAt(0); });
  parts.push(...name);
  tag("LAYS"); u32(ids.length);
  for (const id of ids) {
    const layer = parts.length; u32(0);
    u32(0); u32(0); u32(id); u32(0xffffffff); u32(0); f32(1);
    sizeAt(layer);
  }
  sizeAt(material);
  const n = parts.length - chunk - 4; parts.splice(chunk, 4, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  return new Uint8Array(parts);
}

test("a version 900/1000 HD material is one layer with a texture per slot, not stacked layers", () => {
  for (const version of [900, 1000]) {
    const [mat] = parseMdx(shaderMaterial(version, "Shader_HD_DefaultUnit", [4, 5, 6, 7])).materials;
    assert.equal(mat.layers.length, 1, `v${version}`);
    assert.deepEqual(mat.layers[0].textureIds, [4, 5, 6, 7], "diffuse, normal, ORM, emissive by layer index");
    assert.equal(mat.shader, "Shader_HD_DefaultUnit");
  }
  // Control: another shader (or none) keeps its layers stacked.
  assert.equal(parseMdx(shaderMaterial(1000, "Shader_SD_Default", [4, 5, 6])).materials[0].layers.length, 3);
  assert.equal(parseMdx(shaderMaterial(1000, "", [4, 5])).materials[0].layers.length, 2);
});

test("a node id past MAX_NODE_ID is refused, whatever the file's size", () => {
  // One bone, numbered `id`, and 200 KB the parser skips: the limit was the file's length once.
  const bone = (id: number) => {
    const b = new Uint8Array(4 + 8 + 104 + 8 + 200_000), v = new DataView(b.buffer);
    b.set(new TextEncoder().encode("MDLXBONE"));
    v.setUint32(8, 104, true); v.setUint32(12, 96, true); v.setUint32(96, id, true); v.setInt32(100, -1, true);
    b.set(new TextEncoder().encode("SKIP"), 116); v.setUint32(120, 200_000, true);
    return b;
  };
  assert.throws(() => parseMdx(bone(MAX_NODE_ID + 1)), /BONE: node id 65536/);
  assert.throws(() => parseMdx(bone(199_999)), /BONE: node id 199999/);
  assert.equal(parseMdx(bone(MAX_NODE_ID)).nodes[MAX_NODE_ID].kind, "bone", "control: the last one allowed");
});

test("a layer's texture slots are counted against the layer's bytes before they are read", () => {
  const good = reforgedLayer(false), three = [1, 0, 0, 0, 3, 0, 0, 0], at = good.length - 24 - 4;
  assert.deepEqual([...good.subarray(at - 4, at + 4)], three, "the HD flag and the count");
  const counted = (n: number, after = 0) => { const b = new Uint8Array(good.length + after); b.set(good); new DataView(b.buffer).setUint32(at, n, true); return b; };
  // Four slots fit the file (64 bytes follow the chunk), not the layer.
  for (const n of [4, 0xffffffff]) assert.throws(() => parseMdx(counted(n, 64)), new RegExp(`MTLS: layer: ${n} texture slots, 24 bytes left`));
  assert.equal(parseMdx(counted(3)).materials[0].layers[0].textureIds.length, 3, "control");
});
