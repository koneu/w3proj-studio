// What `await w3.lib()` offers is a contract with user and project extensions (they don't get rebuilt with the app).
// This snapshot lists every namespace and name with what it is, and the version they were taken at. Removing or
// renaming something, or changing what it is, breaks extensions: bump `version` in lib.ts and VERSION here with the
// new snapshot. Adding a name keeps extensions working, but the snapshot has to list it too.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as lib from "./lib";

const VERSION = 1;
const SURFACE = {
  formats: ["StringTable:function", "decodeLossless:function", "encodeLossless:function", "parseIni:function", "parseSlk:function", "readIni:function", "setIniValue:function", "toArchiveName:function", "toProjectPath:function", "westring:function"],
  image: ["decodeImage:function", "encodeBlp1Jpeg:function"],
  keys: ["keyOf:function"],
  model: ["parseMdx:function"],
  objects: ["loadKind:function"],
  script: ["checkJass:function", "checkLua:function", "gameJassEnv:function", "generateScript:function", "lostFunctions:function"],
  terrain: ["heightAt:function", "parseW3e:function", "readTerrainBytes:function", "terrainPath:function", "writeTerrainBytes:function", "writeW3e:function"],
  triggers: ["missingRefs:function", "parseTriggerData:function", "parseWct:function", "parseWtg:function", "readTriggerFiles:function", "triggerRefs:function", "writeTriggerFiles:function", "writeWct:function", "writeWtg:function", "wtgPath:function"],
} as const;

/** The same list, read from the module itself. */
function actual(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [ns, members] of Object.entries(lib)) {
    if (ns === "version") continue;
    out[ns] = Object.entries(members as Record<string, unknown>).map(([k, v]) => `${k}:${typeof v}`).sort();
  }
  return out;
}

// Type level: the namespaces and the names in each, as the types an extension compiles against. A name missing
// or added here fails `tsc` (npm run check) before the test runs.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Names = { [N in Exclude<keyof typeof lib, "version">]: keyof (typeof lib)[N] };
const namesMatch: Same<Names, {
  formats: "StringTable" | "decodeLossless" | "encodeLossless" | "parseIni" | "parseSlk" | "readIni" | "setIniValue" | "toArchiveName" | "toProjectPath" | "westring";
  image: "decodeImage" | "encodeBlp1Jpeg";
  keys: "keyOf";
  model: "parseMdx";
  objects: "loadKind";
  script: "checkJass" | "checkLua" | "gameJassEnv" | "generateScript" | "lostFunctions";
  terrain: "heightAt" | "parseW3e" | "readTerrainBytes" | "terrainPath" | "writeTerrainBytes" | "writeW3e";
  triggers: "missingRefs" | "parseTriggerData" | "parseWct" | "parseWtg" | "readTriggerFiles" | "triggerRefs" | "writeTriggerFiles" | "writeWct" | "writeWtg" | "wtgPath";
}> = true;

test("w3.lib() offers exactly the snapshot's names, at the snapshot's version", () => {
  assert.equal(namesMatch, true);
  assert.deepEqual(actual(), SURFACE, "the surface of w3.lib() changed: bump version in extensions/lib.ts and VERSION here if it breaks extensions, and update the snapshot");
  assert.equal(lib.version, VERSION, "lib.version and the snapshot's VERSION go up together");
});

test("control: the check sees a removed and a renamed name", () => {
  const without = { ...actual(), keys: [] };
  assert.notDeepEqual(without, SURFACE);
  assert.notDeepEqual({ ...actual(), keys: ["keyName:function"] }, SURFACE);
});
