import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceInCode, textSpans } from "./codespans";

const kinds = (text: string, lang: "jass" | "lua") => textSpans(text, lang).map((s) => [s.kind, text.slice(s.start, s.end)]);

test("textSpans, JASS: strings (with escapes), line and block comments; a rawcode is code, a quote in it no string", () => {
  const text = `call X('h001', "a \\" 'h001'", '"') // 'h001'\n/* 'h001'\n */ set y = '\\''`;
  assert.deepEqual(kinds(text, "jass"), [["string", `"a \\" 'h001'"`], ["comment", "// 'h001'"], ["comment", "/* 'h001'\n */"]]);
});

test("textSpans, Lua: both quotes are strings, long strings and long comments with levels", () => {
  const text = `x = FourCC("h001") -- 'h001'\ny = [==[ ]] 'h001' ]==] --[[ a\n'h001' ]] z = 'q'`;
  assert.deepEqual(kinds(text, "lua"), [["string", `"h001"`], ["comment", "-- 'h001'"], ["string", "[==[ ]] 'h001' ]==]"], ["comment", "--[[ a\n'h001' ]]"], ["string", "'q'"]]);
});

test("textSpans: an unterminated string ends at its line, an unterminated block comment at the text's end", () => {
  assert.deepEqual(kinds(`call X("abc\ncall Y('h001')`, "jass"), [["string", `"abc`]]);
  assert.deepEqual(kinds(`/* open\n'h001'`, "jass"), [["comment", "/* open\n'h001'"]]);
  assert.deepEqual(kinds(`--[[ open\nx`, "lua"), [["comment", "--[[ open\nx"]]);
});

test("replaceInCode: only matches that start in code; the rest counted as left", () => {
  const re = /'h001'|FourCC\(\s*["']h001["']\s*\)/g;
  const jass = replaceInCode(`call X('h001') // 'h001'\ncall Y("'h001'")`, re, () => "'h009'", "jass");
  assert.deepEqual([jass.text, jass.replaced, jass.left], [`call X('h009') // 'h001'\ncall Y("'h001'")`, 1, 2]);
  const lua = replaceInCode(`a = FourCC('h001') b = 'h001' -- FourCC("h001")`, re, (m) => m[0].replace("h001", "h009"), "lua");
  assert.deepEqual([lua.text, lua.replaced, lua.left], [`a = FourCC('h009') b = 'h001' -- FourCC("h001")`, 1, 2]);
  // Control: nothing to replace gives the same text.
  assert.equal(replaceInCode("call Z()", re, () => "x", "jass").text, "call Z()");
});

test("textSpans: hostile input ends (quotes and brackets alone, long runs)", () => {
  for (const t of ["\"", "'", "[[", "--[==[", "/*", "\\", "[".repeat(10000), "\"\\".repeat(5000), "--[" + "=".repeat(5000)]) {
    textSpans(t, "jass");
    textSpans(t, "lua");
  }
});
