import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { exampleCalls, GUIDES, guideSections, guideTemplate, hasRules, isTopic, LAYOUT_GRAPHS, LAYOUT_IDEAS, layoutIdea, MELEE_EXAMPLE, MELEE_PARTS, MELEE_SUMMARY, MELEE_TOPICS, meleePart, ownTopics, parseGuide, parseOwnGuide, rulesTemplate, withOwnRules } from "./guides";

/** The app's src folder, found from where the tests run (app/ or the repository). */
const appSrc = (() => {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    for (const p of [join(dir, "src"), join(dir, "app", "src")]) if (existsSync(join(p, "builtin", "terrain-viewer", "extension.json"))) return p;
    if (dirname(dir) === dir) throw new Error("app/src not found from " + process.cwd());
  }
})();
const builtin = join(appSrc, "builtin");
interface Schema { type?: string | string[]; enum?: unknown[]; required?: string[]; properties?: Record<string, Schema>; items?: Schema }
const declared = new Map(readdirSync(builtin, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => {
  const manifest = JSON.parse(readFileSync(join(builtin, d.name, "extension.json"), "utf8")) as { contributes?: { mcpTools?: { name: string; inputSchema: Schema }[] } };
  return (manifest.contributes?.mcpTools ?? []).map((t) => [t.name, t.inputSchema] as const);
}));
const tools = new Set(declared.keys());

test("guides only name tools that exist", () => {
  assert.ok(tools.size > 40);
  for (const [topic, guide] of [...Object.entries(GUIDES), ["melee summary", { text: MELEE_SUMMARY }] as const, ["melee example", MELEE_EXAMPLE] as const]) {
    for (const [word] of guide.text.matchAll(/\b[a-z]+_[a-z_]+\b/g)) assert.ok(tools.has(word), `${topic} names ${word}, which is no tool`);
  }
});

test("sources and notes stay out of what the AI reads", () => {
  const g = parseGuide("<!--\nsummary: What it's for.\n\nSources: https://example.org\n-->\n\n# Title\n\nText <!-- inline --> here.\n");
  assert.equal(g.summary, "What it's for.");
  assert.ok(g.text.startsWith("# Title") && !/example/.test(g.text) && !g.text.includes("inline"));
  for (const guide of Object.values(GUIDES)) assert.ok(!/<!--|https?:/.test(guide.text));
});

test("every guide keeps its sources in its file", () => {
  for (const topic of Object.keys(GUIDES)) assert.match(readFileSync(join(builtin, "mcp-server", "guides", `${topic}.md`), "utf8"), /Sources of the \w+ guide/);
});

test("a user's rules follow the guide and win", () => {
  const text = withOwnRules(GUIDES.melee.text, "Camps only in corners.");
  assert.ok(text.startsWith(GUIDES.melee.text));
  assert.match(text, /own rules[\s\S]*they win[\s\S]*Camps only in corners\.$/m);
});

test("a template nobody filled in changes nothing", () => {
  const empty = rulesTemplate("melee");
  assert.equal(hasRules(empty), false);
  assert.equal(hasRules(""), false);
  assert.equal(withOwnRules("Guide.\n", empty), "Guide.\n");
  assert.equal(hasRules(`${empty}No trees.`), true);
  assert.ok(!withOwnRules("Guide.\n", `${empty}No trees.`).includes("Your own rules for"), "the comment isn't sent");
});

test("a file dropped in the folder is a guide, and one named like a built-in holds rules", () => {
  const folder = "C:\\Users\\me\\AppData\\guides";
  assert.deepEqual(ownTopics([`${folder}\\pathing.md`, `${folder}\\melee.md`, `${folder}\\My Style.md`, `${folder}\\notes.txt`], folder), ["My Style", "pathing"]);
  assert.deepEqual(ownTopics(["pathing.md", "MELEE.md"], folder), ["pathing"], "relative paths too, in any case");
});

test("a folder inside the folder, or an odd name, is no topic", () => {
  assert.deepEqual(ownTopics(["C:/g/old/pathing.md", "C:/g/a.b.md", "C:/g/../x.md"], "C:/g"), []);
  for (const bad of ["", " x", "a/b", "..", "a.b", "a\\b"]) assert.equal(isTopic(bad), false, bad);
  assert.equal(isTopic("Über pathing_2"), true);
});

test("a user's guide can be plain text", () => {
  const plain = parseOwnGuide("# Pathing\n\nKeep ways wide.\n");
  assert.equal(plain.summary, "Pathing");
  assert.match(plain.text, /Keep ways wide/);
  assert.equal(parseOwnGuide("Just some rules.\n").summary, "Just some rules.");
  const made = parseOwnGuide(`${guideTemplate("pathing")}Text.\n`);
  assert.equal(made.summary, "One line on when the AI should read this guide.");
  assert.ok(made.text.startsWith("# pathing") && !made.text.includes("AI doesn't see"));
});

test("layout ideas differ by chance, and every one can come up", () => {
  const seen = new Set(LAYOUT_IDEAS.map((_, i) => layoutIdea(() => i / LAYOUT_IDEAS.length)));
  assert.equal(seen.size, LAYOUT_IDEAS.length);
  assert.ok(layoutIdea(() => 0.999999).includes(LAYOUT_IDEAS[LAYOUT_IDEAS.length - 1]));
  assert.ok(!LAYOUT_IDEAS.some((idea) => /main base on|plateau for the base/i.test(idea)), "not the habit it's meant to break");
  // Each idea comes with its graph: the same one, with a base, a natural, camps and a shop joined by ways of a width.
  assert.equal(LAYOUT_GRAPHS.length, LAYOUT_IDEAS.length);
  LAYOUT_IDEAS.forEach((idea, i) => {
    const text = layoutIdea(() => i / LAYOUT_IDEAS.length);
    assert.ok(text.includes(idea) && text.includes(LAYOUT_GRAPHS[i]), `idea ${i} with its graph`);
    assert.match(LAYOUT_GRAPHS[i], /^base\b/);
    for (const part of [/natural \[mine, guard level 9-11/, /camp A \[level \d+-\d+\]/, /shop/, /second expansion/, /-\([^)]*\d{3}[^)]*\)-|ramp, width 4/]) assert.match(LAYOUT_GRAPHS[i], part, `graph ${i}`);
  });
  assert.match(layoutIdea(() => 0), /reserve_area[\s\S]*fill_forest[\s\S]*check_melee's comparison/);
});

test("the guides a client is pointed at exist", () => {
  for (const topic of ["melee", "terrain", "spells"]) assert.ok(GUIDES[topic], topic);
});

test("read_guide is offered, and every guide says what it's for", () => {
  assert.ok(tools.has("read_guide"));
  for (const guide of Object.values(GUIDES)) assert.ok(guide.summary.length > 20 && guide.text.startsWith("# "));
});

test("the place_objects options the melee guide relies on are declared", () => {
  const manifest = readFileSync(join(builtin, "terrain-viewer", "extension.json"), "utf8");
  const tool = (JSON.parse(manifest) as { contributes: { mcpTools: { name: string; inputSchema: { properties: { objects: { items: { properties: Record<string, unknown> } } } } }[] } })
    .contributes.mcpTools.find((t) => t.name === "place_objects")!;
  for (const option of ["camp", "gold", "drops"]) assert.ok(option in tool.inputSchema.properties.objects.items.properties, option);
  for (const option of ["camp", "gold", "drops"]) assert.ok(GUIDES.melee.text.includes(option), `the melee guide mentions ${option}`);
});

test("no MCP setting can come from a project: a map from someone else mustn't open the door", () => {
  const manifest = JSON.parse(readFileSync(join(builtin, "mcp-server", "extension.json"), "utf8")) as { contributes: { configuration: { properties: Record<string, { scope?: string }> } } };
  const settings = Object.entries(manifest.contributes.configuration.properties);
  assert.ok(settings.length >= 6);
  for (const [key, value] of settings) assert.equal(value.scope, "user", key);
});

test("the terrain guide has the faux cliff section, the melee guide the style and mirror notes", () => {
  const terrain = GUIDES.terrain.text, melee = GUIDES.melee.text;
  assert.match(terrain, /## Faux cliffs from height and rock tile/);
  for (const part of [/the terrace tool/, /paint by slope/, /the rim blocker helper/, /never block|doesn't block ground units/, /stays walkable at any steepness/, /256 to 384/]) assert.match(terrain, part);
  assert.match(melee, /skip the random layout idea/);
  assert.match(melee, /map_info's mirror centre/);
  assert.match(melee, /mirrorCentre "playable"/);
  assert.match(terrain, /mirrorCentre "playable"/);
  assert.ok(tools.has("map_info"));
  // The tools are named, and they exist.
  for (const name of ["make_terrace", "paint_slopes", "line_rim_blockers", "export_height_map", "import_height_map"]) { assert.ok(terrain.includes(name), name); assert.ok(tools.has(name), name); }
  assert.ok(melee.includes("describe_style") && tools.has("describe_style"));
  assert.ok(melee.includes("fairness_report") && tools.has("fairness_report"));
  assert.ok(melee.includes("list_drops") && tools.has("list_drops"));
});

test("the melee guide says how to find the tileset's own Mercenary Camp", () => {
  assert.match(meleePart("melee economy")!, /list_objects with kind units, scope game, filter nmr and\s+tileset map/);
});

test("melee is one page, and its parts hold the whole guide: no heading left out, none twice", () => {
  assert.ok(MELEE_SUMMARY.length < 5000, `${MELEE_SUMMARY.length}`);
  assert.ok(MELEE_SUMMARY.startsWith("# ") && !/<!--|https?:/.test(MELEE_SUMMARY));
  const headings = [...guideSections(GUIDES.melee.text).keys()];
  assert.ok(headings.length > 10);
  assert.deepEqual(Object.values(MELEE_PARTS).flat().sort(), headings.sort());
  for (const topic of MELEE_TOPICS) {
    assert.ok(MELEE_SUMMARY.includes(`| ${topic} |`), `the summary names ${topic}`);
    assert.ok(meleePart(topic)!.length > 500, topic);
  }
  assert.match(meleePart("Melee  Creeps")!, /^# Melee maps: creeps[\s\S]*## Item drops[\s\S]*\| 23 to 26 \|/);
  assert.equal(meleePart("melee all"), GUIDES.melee.text);
  for (const no of ["melee", "melee constructor", "terrain layout", "melee creeps now", ""]) assert.equal(meleePart(no), null, no);
});

test("the example's calls fit the tools' declared arguments", () => {
  /** What is wrong with a value for a schema, as far as names, kinds and choices go. */
  const wrong = (v: unknown, s: Schema, at: string): string[] => {
    const kind = Array.isArray(v) ? "array" : typeof v, kinds = s.type === undefined ? null : [s.type].flat();
    if (kinds && !kinds.includes(kind) && !(kind === "number" && kinds.includes("integer") && Number.isInteger(v))) return [`${at} is ${kind}`];
    if (s.enum && !s.enum.includes(v)) return [`${at} is ${String(v)}`];
    if (Array.isArray(v)) return s.items ? v.flatMap((x, i) => wrong(x, s.items!, `${at}[${i}]`)) : [];
    if (kind !== "object" || !s.properties) return [];
    return [...(s.required ?? []).filter((k) => !(k in (v as object))).map((k) => `${at} lacks ${k}`),
      ...Object.entries(v as object).flatMap(([k, x]) => (s.properties![k] ? wrong(x, s.properties![k], `${at}.${k}`) : [`${at} has ${k}`]))];
  };
  const calls = exampleCalls(MELEE_EXAMPLE.text);
  assert.ok(calls.length > 15);
  for (const [name, args] of calls) assert.deepEqual(wrong(args, declared.get(name) ?? { type: "no such tool" }, name), []);
  // Control: a wrong name, kind and choice are seen.
  assert.equal(wrong({ mode: "dig", tile: 3, layer: 1 }, { type: "object", properties: { mode: { enum: ["raise"] }, tile: { type: "string" } } }, "t").length, 3);
});

test("the terrain guide explains shorelines, theme and the order that keeps edits fast", () => {
  const terrain = GUIDES.terrain.text;
  assert.match(terrain, /## Shorelines[\s\S]*Raise the bank above the surface[\s\S]*spread/);
  assert.match(terrain, /## Theme[\s\S]*landmark is several props/);
  for (const text of [terrain, GUIDES.melee.text, MELEE_SUMMARY]) assert.match(text, /Finish the ground before you place\s+objects[;:] each terrain edit gets slower with every object standing on it/);
  for (const text of [terrain, GUIDES.melee.text]) assert.match(text, /ZWca \(Coral Arch\)[\s\S]{0,80}blocks 18 x 12 pathing cells/);
});
