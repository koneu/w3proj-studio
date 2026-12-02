import assert from "node:assert/strict";
import { test } from "node:test";
import { builtPathLines, countPathRefs, mentionedPaths, mentionedPathsInTurns, replacePathRefs, samePathRef } from "./pathrefs";

test("JSON (escaped backslashes), keeping the reference's case of the rest", () => {
  const json = '{"field":"umdl","value":"war3mapImported\\\\Hero.mdl"},{"field":"uico","value":"War3mapImported\\\\BTNHero.blp"}';
  assert.equal(countPathRefs(json, "war3mapImported\\Hero.mdx"), 1);
  assert.equal(replacePathRefs(json, "war3mapImported\\Hero.mdx", "Units\\Knight.mdx"),
    '{"field":"umdl","value":"Units\\\\Knight.mdl"},{"field":"uico","value":"War3mapImported\\\\BTNHero.blp"}');
  assert.equal(replacePathRefs(json, "war3mapimported\\btnhero.blp", "Icons\\BTNKnight.blp"),
    '{"field":"umdl","value":"war3mapImported\\\\Hero.mdl"},{"field":"uico","value":"Icons\\\\BTNKnight.blp"}');
});

test("scripts and plain text: \\\\, \\ and / separators", () => {
  const jass = 'call AddSpecialEffect("war3mapImported\\\\fx\\\\Boom.mdx", x, y)';
  assert.equal(replacePathRefs(jass, "war3mapImported\\fx\\Boom.mdx", "fx\\Bang.mdx"), 'call AddSpecialEffect("fx\\\\Bang.mdx", x, y)');
  assert.equal(replacePathRefs("Art=war3mapImported/fx/Boom.mdl", "war3mapImported\\fx\\Boom.mdx", "fx\\Bang.mdx"), "Art=fx/Bang.mdl");
  assert.equal(replacePathRefs("Bitmap \"war3mapImported\\Skin.blp\"", "war3mapImported\\Skin.blp", "Skin2.blp"), "Bitmap \"Skin2.blp\"");
});

test("only whole paths: no longer names, no other folders", () => {
  const text = '"war3mapImported\\\\Hero.mdl" "war3mapImported\\\\Hero_portrait.mdl" "Units\\\\war3mapImported\\\\Hero.mdl" "war3mapImported\\\\Hero.mdl2"';
  assert.equal(countPathRefs(text, "war3mapImported\\Hero.mdx"), 1);
  assert.equal(countPathRefs("Hero.blp Hero.blp.bak xHero.blp", "Hero.blp"), 1);
});

test("models without an extension (doodad and destructable object data)", () => {
  const model = "war3mapImported\\Fx\\Chest.mdx";
  const json = '{"field":"bfil","value":"war3mapImported\\\\Fx\\\\Chest"}';
  assert.equal(countPathRefs(json, model), 1);
  assert.equal(replacePathRefs(json, model, "Art\\Box.mdx"), '{"field":"bfil","value":"Art\\\\Box"}');
  assert.equal(countPathRefs("Art=war3mapImported/Fx/Chest\r\nNext=1", model), 1);
  assert.equal(countPathRefs("Art=war3mapImported/Fx/Chest", model), 1);
  // A folder of that name and longer names aren't that model.
  for (const other of ["Chest\\\\Lid.blp", "Chest_portrait", "Chest-2", "Chest 2", "Chest.blp"]) {
    assert.equal(countPathRefs(`"war3mapImported\\\\Fx\\\\${other}"`, model), 0, other);
  }
  // A model at the archive root: its bare name is only a word.
  assert.equal(countPathRefs('"Chest" Chest', "Chest.mdx"), 0);
  assert.equal(countPathRefs('"Chest.mdl"', "Chest.mdx"), 1);
  // Textures have no such form.
  assert.equal(countPathRefs('"war3mapImported\\\\Fx\\\\Chest"', "war3mapImported\\Fx\\Chest.blp"), 0);
});

test("samePathRef", () => {
  assert.ok(samePathRef("war3mapImported/Hero.MDL", "War3mapImported\\hero.mdx"));
  assert.ok(!samePathRef("a\\b.blp", "a\\c.blp"));
});

test("mentionedPaths: whole references, the path without its extension, never the file itself", () => {
  const paths = ["war3mapImported\\Hero.mdx", "war3mapImported\\fx\\Boom.blp", "war3mapImported\\Spare.blp", "Hero.blp"];
  const json = '{"umdl":"war3mapImported\\\\Hero.mdl","art":"war3mapImported\\\\fx\\\\Boom","x":"Hero.blp.bak"}';
  assert.deepEqual([...mentionedPaths(json, paths)].sort(), ["war3mapImported\\Hero.mdx", "war3mapImported\\fx\\Boom.blp"].sort());
  assert.deepEqual([...mentionedPaths(json, paths, "war3mapImported\\Hero.mdx")], ["war3mapImported\\fx\\Boom.blp"], "its own file doesn't count for an import");
  assert.deepEqual([...mentionedPaths("nothing here", paths)], []);
});

test("a bare model name counts only as the whole value of a model-typed field", () => {
  const opts = { modelFields: new Set(["umdl", "dfil"]) };
  const json = '{"mods":[{"field":"umdl","type":"string","level":0,"data":0,"value":"Hero"},{"field":"unam","type":"string","level":0,"data":0,"value":"Hero"},{"field":"dfil","value":"Hero 2"}]}';
  assert.equal(countPathRefs(json, "Hero.mdx", opts), 1);
  assert.equal(replacePathRefs(json, "Hero.mdx", "Units\\Knight.mdx", opts),
    '{"mods":[{"field":"umdl","type":"string","level":0,"data":0,"value":"Units\\\\Knight"},{"field":"unam","type":"string","level":0,"data":0,"value":"Hero"},{"field":"dfil","value":"Hero 2"}]}');
  // INI lines: the key decides; free text and other keys stay.
  assert.equal(replacePathRefs("dfil=Hero\r\nTip=Hero\r\nText=the dfil=Hero", "Hero.mdx", "Fx\\Box.mdx", opts), "dfil=Fx\\Box\r\nTip=Hero\r\nText=the dfil=Hero");
  // Controls: without the field list, or for a path with a folder, nothing new is found.
  assert.equal(countPathRefs(json, "Hero.mdx"), 0);
  assert.equal(countPathRefs('{"field":"umdl","value":"Other\\\\Hero"}', "Hero.mdx", opts), 0);
});

test("scripts: lines that build the path from pieces are listed, whole literals are not", () => {
  const jass = [
    'call AddSpecialEffect("war3mapImported\\\\fx\\\\Boom.mdx", x, y)',
    'call AddSpecialEffect("war3mapImported\\\\fx\\\\" + name + ".mdx", x, y)',
    'set s = "war3mapImported\\\\fx\\\\Boom" + suffix',
    'local p = "war3mapImported\\\\fx\\\\" .. name',
    'call Display("Boom" + "now")',
  ].join("\n");
  assert.deepEqual(builtPathLines(jass, "war3mapImported\\fx\\Boom.mdx"), [2, 4]); // line 3 holds the whole model path without extension: that one is updated
  assert.deepEqual(builtPathLines(jass, "Other\\Thing.mdx"), []);
});

/** What mentionedPaths answers by looking at the whole text for each path (the plain reading of its doc). */
function mentionedSlowly(text: string, paths: string[]): string[] {
  const flat = text.toLowerCase().replace(/\\\\|\//g, "\\");
  return paths.filter((p) => {
    const stem = p.replace(/\.[^.\\/]*$/, "");
    const name = stem.split(/[\\/]/).pop()!.toLowerCase();
    if (!name || !text.toLowerCase().includes(name)) return false;
    return countPathRefs(text, p) > 0 || ((stem.includes("\\") || stem.includes("/")) && flat.includes(stem.replace(/\//g, "\\").toLowerCase()));
  });
}

test("mentionedPaths: finds what a whole-text search finds, at the text's edges and among near misses", () => {
  const paths = ["Fx\\Boom.blp", "Fx\\boom2.blp", "Hero.mdx", "A\\B\\Hero.mdx", "x.tga", "Units\\Orc\\Grunt.mdl", "Fx.blp"];
  const texts = [
    "Fx\\Boom.blp", "xFx\\Boom.blp", "Fx\\Boom.blpx", "a Fx/boom.BLP b", '"Fx\\\\Boom"', "Fx\\Boom2.blp Fx\\Boom.blp.bak",
    '"Hero.mdl"', '"A\\\\B\\\\Hero"', "a.B.Hero.mdx", "x.tga", "x.tgax", ".x.tga", "Units/Orc/Grunt\n", "Units\\Orc\\Grunt", "x Units\\Orc\\Grunt2",
    "Fx.blp", "Fx.blp.", "-Fx.blp", "zz".repeat(50) + "Fx\\Boom.blp" + "zz".repeat(50), "nothing",
  ];
  for (const t of texts) assert.deepEqual([...mentionedPaths(t, paths)].sort(), mentionedSlowly(t, paths).sort(), JSON.stringify(t));
});

test("mentionedPaths: a large text with many imports is not searched whole for each of them", () => {
  // As a big map: megabytes of object data, and hundreds of imports whose file names stand in it a few times as words.
  const filler = '{"field":"unam","type":"string","level":0,"data":0,"value":"Footman of the Hall"},';
  const mentions = Array.from({ length: 400 }, (_, i) => `"note n${i} n${i} n${i}"`).join(",");
  const text = filler.repeat(Math.ceil(4_000_000 / filler.length)) + mentions;
  const paths = Array.from({ length: 400 }, (_, i) => `war3mapImported\\n${i}.blp`);
  // What the pattern is run over, in characters: every call of exec, which match and test go through.
  const exec = RegExp.prototype.exec;
  let scanned = 0;
  RegExp.prototype.exec = function (this: RegExp, s: string) { scanned += String(s).length; return exec.call(this, s); };
  let used: Set<string>;
  try { used = mentionedPaths(text, paths); } finally { RegExp.prototype.exec = exec; }
  assert.equal(used.size, 0);
  // Searching the whole text for each path is 400 times its length (half a minute in the webview); the places of the names are a few thousand characters each.
  assert.ok(scanned < text.length * 4, `ran the pattern over ${scanned} characters of a text of ${text.length}`);
  // Control: a reference at the very end is still found, and the count does see a whole search.
  assert.deepEqual([...mentionedPaths(text + '"war3mapImported\\\\n7.blp"', paths)], ["war3mapImported\\n7.blp"]);
  scanned = 0;
  RegExp.prototype.exec = function (this: RegExp, s: string) { scanned += String(s).length; return exec.call(this, s); };
  try { countPathRefs(text, paths[0]); } finally { RegExp.prototype.exec = exec; }
  assert.ok(scanned >= text.length, "countPathRefs reads the whole text");
});

test("mentionedPathsInTurns: the same answer as mentionedPaths, with the event loop given a turn every budget", async () => {
  const paths = Array.from({ length: 50 }, (_, i) => `war3mapImported\\fx${i}.blp`);
  const text = '"war3mapImported\\\\fx3.blp" "war3mapImported\\\\fx41" fx7';
  let clock = 0, pauses = 0;
  // Each look at a path costs 1 ms on this clock; a turn is 10 ms.
  const turns = { budgetMs: 10, now: () => clock++, pause: async () => { pauses++; } };
  const found = await mentionedPathsInTurns(text, paths, undefined, turns);
  assert.deepEqual([...found].sort(), [...mentionedPaths(text, paths)].sort());
  // fx3 as a whole reference, fx41 as folder and name without the extension, and fx4 as the start of that (the rule errs toward "used").
  assert.deepEqual([...found].sort(), ["war3mapImported\\fx3.blp", "war3mapImported\\fx4.blp", "war3mapImported\\fx41.blp"].sort());
  assert.ok(pauses >= 2, `paused ${pauses} times`);
  // Control: with a budget no work reaches there is no pause.
  pauses = 0;
  await mentionedPathsInTurns(text, paths, undefined, { ...turns, budgetMs: 1e9 });
  assert.equal(pauses, 0);
});
