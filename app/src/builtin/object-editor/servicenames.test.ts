import assert from "node:assert/strict";
import { test } from "node:test";
import type { KindData } from "../../lib/objects/metadata";
import { entriesOf } from "./service";

const kd = { names: new Map([["hfoo", "Footman"]]) } as unknown as KindData;
const wts = "STRING 5\r\n{\r\nGreen Orc\r\n}\r\n\r\nSTRING 12\r\n{\r\nBlue Orc\r\n}\r\n";

test("custom object names resolve TRIGSTR_ references padded or not", () => {
  const obj = (id: string, name: string) => ({ base: "hfoo", id, mods: [{ field: "unam", value: name }] });
  const out = entriesOf("units", kd, [obj("h000", "TRIGSTR_5"), obj("h001", "TRIGSTR_005"), obj("h002", "TRIGSTR_012"), obj("h003", "TRIGSTR_99")], wts, false);
  assert.deepEqual(out.map((e) => e.name), ["Green Orc", "Green Orc", "Blue Orc", "TRIGSTR_99"]);
  // Control: without a string table the reference stays.
  assert.equal(entriesOf("units", kd, [obj("h000", "TRIGSTR_5")], null, false)[0].name, "TRIGSTR_5");
});
