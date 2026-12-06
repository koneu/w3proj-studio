import assert from "node:assert/strict";
import { test } from "node:test";
import { readIni, setIniValue } from "./iniedit";

test("setIniValue: with two sections of one name, the value readIni shows (the later) is the one set", () => {
  const text = "[Misc]\r\nA=1\r\n[Other]\r\nX=1\r\n[Misc]\r\nA=2\r\n";
  const out = setIniValue(text, "Misc", "A", "3");
  assert.equal(out, "[Misc]\r\nA=1\r\n[Other]\r\nX=1\r\n[Misc]\r\nA=3\r\n");
  assert.equal(readIni(out).get("misc")?.get("a"), "3");
  // A key only in the first section: set there, not duplicated.
  assert.equal(setIniValue("[Misc]\r\nB=1\r\n[Misc]\r\nA=2\r\n", "Misc", "B", "9"), "[Misc]\r\nB=9\r\n[Misc]\r\nA=2\r\n");
});

test("setIniValue: removing a key removes it from every section of that name", () => {
  const text = "[Misc]\nA=1\nB=1\n\n[Misc]\nA=2\n";
  const out = setIniValue(text, "Misc", "A", null);
  assert.equal(readIni(out).get("misc")?.has("a"), false);
  assert.equal(out, "[Misc]\nB=1\n");
  assert.equal(setIniValue(text, "Misc", "Z", null), text);
});

test("setIniValue: mixed line endings keep their own", () => {
  const text = "[Misc]\r\nA=1\nB=2\r\nC=3\n";
  assert.equal(setIniValue(text, "Misc", "B", "9"), "[Misc]\r\nA=1\nB=9\r\nC=3\n");
  assert.equal(setIniValue(text, "Misc", "A", null), "[Misc]\r\nB=2\r\nC=3\n");
});

test("setIniValue: a section with only comments left keeps them; an empty one goes", () => {
  assert.equal(setIniValue("[Misc]\r\n// why\r\nA=1\r\n", "Misc", "A", null), "[Misc]\r\n// why\r\n");
  assert.equal(setIniValue("[Misc]\r\nA=1\r\n", "Misc", "A", null), "");
  // Adding a section and removing its only key again gives the old text back.
  const base = "[Other]\r\nX=1\r\n";
  assert.equal(setIniValue(setIniValue(base, "Misc", "A", "1"), "Misc", "A", null), base);
  assert.equal(setIniValue("[Other]\r\nX=1", "Misc", "A", "1"), "[Other]\r\nX=1\r\n\r\n[Misc]\r\nA=1\r\n");
});
