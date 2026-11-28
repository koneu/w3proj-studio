import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNumber, formatNumList, listValue, moveItem, parseNumList } from "./numlist";
import { readIni, setIniValue } from "../../lib/formats/iniedit";

test("lists read and write as the World Editor stores them: plain numbers joined by a comma", () => {
  // From the corpus maps' war3mapMisc.txt.
  for (const t of ["150,250,10000,10000,10000,10000,10000,10000,10000,10000", "120,160,220,300,350,400,450,500", "80,70,60", "140", "0.15,0"]) {
    assert.equal(formatNumList(parseNumList(t)), t);
  }
  assert.deepEqual(parseNumList(" 1, 2 ,3"), ["1", "2", "3"]);
  assert.deepEqual(parseNumList(""), []);
});

test("entries are checked like the single values: number, whole for int lists, within min and max", () => {
  assert.equal(checkNumber("150", "intList", "1", "300"), null);
  assert.equal(checkNumber("0", "intList", "1", "300"), "At least 1");
  assert.equal(checkNumber("301", "intList", "1", "300"), "At most 300");
  assert.equal(checkNumber("1.5", "intList"), "Must be a whole number");
  assert.equal(checkNumber("0.15", "unrealList", "0", "1"), null);
  assert.equal(checkNumber("1.5", "unrealList", "0", "1"), "At most 1");
  assert.equal(checkNumber("", "intList"), "Not a number");
  assert.equal(checkNumber("1e3", "unrealList"), "Not a number");
  assert.equal(checkNumber("abc", "unrealList"), "Not a number");
  // A limit that isn't a number (the metadata leaves some empty) sets none.
  assert.equal(checkNumber("5", "intList", "", "-"), null);
});

test("a list's value: refused when empty or with a bad entry, nothing half written", () => {
  assert.deepEqual(listValue(["0.5", "0"], "unrealList", "0", "1"), { value: "0.5,0" });
  assert.ok("error" in listValue([], "intList"));
  assert.ok("error" in listValue(["10", "x"], "intList"));
  assert.ok("error" in listValue(["10", "400"], "intList", "1", "300"));
});

test("moving entries", () => {
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 0, -1), ["a", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 2, 1), ["a", "b", "c"]);
});

test("a saved edited list is the text the file keeps", () => {
  const file = "[Misc]\nUpkeepUsage=150,250,10000\nHeroFactorXP=80,70,60\n";
  const items = moveItem(parseNumList(readIni(file).get("misc")!.get("upkeepusage")!), 2, -1);
  const r = listValue([...items, "20000"], "intList", "1", "300");
  assert.ok("error" in r);
  const ok = listValue(["150", "300", "250"], "intList", "1", "300");
  assert.ok("value" in ok);
  const out = setIniValue(file, "Misc", "UpkeepUsage", (ok as { value: string }).value);
  assert.match(out, /^UpkeepUsage=150,300,250\r?$/m);
  assert.match(out, /^HeroFactorXP=80,70,60\r?$/m);
});
