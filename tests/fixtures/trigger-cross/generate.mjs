// Writes the binary fixtures of this folder with the app's TypeScript writer. From app/:
//   npx esbuild --bundle --platform=node --format=esm --outfile=$TMPDIR/gen.mjs ../tests/fixtures/trigger-cross/generate.mjs && node $TMPDIR/gen.mjs ../tests/fixtures/trigger-cross
// app/src/lib/triggers/crosswtg.test.ts and crates/w3proj/tests/trigger_cross.rs read them with each side's own parser
// and must write the same bytes back; depth128.wtg is read by both, depth129.wtg is refused by both (MAX_DEPTH).
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseTriggerData } from "../../../app/src/lib/triggers/triggerdata.ts";
import { writeWct, writeWtg } from "../../../app/src/lib/triggers/wtg.ts";

const here = resolve(process.argv[2] ?? ".");
void parseTriggerData(readFileSync(join(here, "TriggerData.txt"), "utf8"));
const add = { kind: 3, name: "OperatorInt", hasParams: true, trailer: 0, params: [
  { type: 3, value: "1" }, { type: 0, value: "OperatorAdd" }, { type: 1, value: "Score", index: { type: 3, value: "2" } },
] };
const setScore = { kind: 2, name: "SetVariable", enabled: true, children: [], params: [{ type: 1, value: "Score" }, { type: 2, value: "OperatorInt", call: add }] };
const branch = { kind: 2, name: "IfThenElseMultiple", enabled: false, params: [], children: [
  { kind: 1, group: 0, name: "OperatorCompareInteger", enabled: true, children: [], params: [{ type: 1, value: "Score" }, { type: 0, value: "OperatorEqualENE" }, { type: 3, value: "0" }] },
  { ...setScore, group: 1 },
  { ...setScore, group: 2, enabled: false },
] };
const ecas = [{ kind: 0, name: "MapInitializationEvent", enabled: true, params: [], children: [] }, setScore, branch];
const trig = (id, name, parent, extra) => ({ type: 8, name, description: "Zeile 1\r\nZeile 2", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: true, parent, ecas, ...extra });
const reforged = {
  reforged: true, version: 7, unknown: 2,
  counts: Array.from({ length: 8 }, (_, i) => ({ count: i, deleted: i === 3 ? [7, 9] : [] })),
  variables: [{ name: "Score", type: "integer", unknown: 1, isArray: true, arraySize: 4, initialized: true, initialValue: "12", id: 100, parent: 2 }],
  items: [
    { type: 1, id: 1, name: "Äpfel & Karten", isComment: 0, expanded: 1, parent: -1 },
    { type: 4, id: 2, name: "Initialisierung", isComment: 0, expanded: 0, parent: 1 },
    { type: 64, id: 100, name: "Score", parent: 2 },
    trig(3, "Start", 2),
    trig(4, "Script", 2, { isCustom: true, initiallyOff: true, runOnInit: false, ecas: [] }),
    { type: 16, name: "A comment", description: "note", isComment: 1, id: 5, enabled: false, isCustom: false, initiallyOff: false, runOnInit: false, parent: 2, ecas: [] },
  ],
};
const classic = (version) => ({
  reforged: false, version, unknown: 0, counts: [], variables: [{ name: "Score", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: true, initialValue: "3", id: 0, parent: 0 }],
  items: [{ type: 4, id: 0, name: "Cat", isComment: 0, expanded: 1, parent: -1 }, trig(0, "Start", 0, version === 4 ? { ecas: ecas.map((e) => ({ ...e, children: [] })).filter((e) => e.name !== "IfThenElseMultiple") } : {})],
});
const nested = (levels) => {
  let deep = { kind: 2, name: "DoIt", enabled: true, params: [{ type: 3, value: "x" }], children: [] };
  for (let i = 1; i < levels; i++) deep = { kind: 2, name: "DoIt", enabled: true, params: [{ type: 3, value: "x" }], children: [{ ...deep, group: 0 }] };
  return { ...classic(7), variables: [], items: [{ type: 4, id: 0, name: "Cat", isComment: 0, expanded: 1, parent: -1 }, trig(0, "Deep", 0, { ecas: [deep] })] };
};
const out = (name, bytes) => writeFileSync(join(here, name), bytes);
out("reforged.wtg", writeWtg(reforged));
out("classic7.wtg", writeWtg(classic(7)));
out("classic4.wtg", writeWtg(classic(4)));
// Levels: each DoIt is one, plus its parameter: 127 actions = 128 levels (read), 128 actions = 129 (refused).
out("depth128.wtg", writeWtg(nested(127)));
out("depth129.wtg", writeWtg(nested(128)));
out("reforged.wct", writeWct({ reforged: true, version: 1, comment: "c", header: "// header\r\n", texts: [null, "", "call Foo()\r\n", "ä\0x"] }));
out("classic.wct", writeWct({ reforged: false, version: 1, comment: "c", header: null, texts: [null, "x", "ä"] }));
out("classic0.wct", writeWct({ reforged: false, version: 0, comment: "", header: null, texts: [null, "y"] }));
