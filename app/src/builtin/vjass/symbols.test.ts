import assert from "node:assert/strict";
import { test } from "node:test";
import { vjassExports, vjassSymbols } from "./symbols";

const SMOKE_LIB = `library SmokeLib initializer Init requires Other
    globals
        public integer Count = 0
        private real hidden = 1.0
        boolean Plain = true
    endglobals

    public function Build takes unit u returns nothing
        local integer i = 0
    endfunction

    private function Secret takes nothing returns nothing
    endfunction

    function Helper takes nothing returns integer
        return 1
    endfunction

    public struct Box
        integer size
        static method create takes nothing returns thistype
            return 0
        endmethod
    endstruct

    module Mod
    endmodule

    private function Init takes nothing returns nothing
    endfunction
endlibrary

function Outside takes nothing returns nothing
endfunction
`;

test("another library's functions: public ones by Library_Name, plain ones by name, private ones not", () => {
  const out = vjassExports(SMOKE_LIB, "trigger:Smoke Lib");
  const names = out.map((s) => s.name);
  assert.ok(names.includes("SmokeLib_Build"), names.join(" "));
  assert.deepEqual(names.filter((n) => n.startsWith("SmokeLib_Bu")), ["SmokeLib_Build"]);
  assert.deepEqual(names.sort(), ["Helper", "Outside", "Plain", "SmokeLib_Box", "SmokeLib_Build", "SmokeLib_Count"]);
  const build = out.find((s) => s.name === "SmokeLib_Build")!;
  assert.equal(build.kind, "function");
  assert.equal(build.location, "trigger:Smoke Lib");
  assert.equal(build.at, undefined);
  assert.match(build.detail, /public function Build takes unit u/);
});

test("scopes prefix their public members too; CRLF texts", () => {
  const out = vjassExports("scope Spells\r\n    public function Cast takes nothing returns nothing\r\n    endfunction\r\nendscope\r\n", "trigger:x");
  assert.deepEqual(out.map((s) => s.name), ["Spells_Cast"]);
});

/** The text JassHelper compiled in crates/cli/tests/rebuild.rs (rebuild_compiles_a_vjass_map_with_jasshelper), where the
 *  game's JassHelper named these functions Lib_Top, Lib_Inner_Deep, Lib_Inner_Innermost_Core, Outer_Plain
 *  and Outer_Nested_Z (2026-11-29): a public member's prefix is the whole chain of libraries and scopes around it. */
const NESTED = [
  "library Lib", "    public function Top takes nothing returns nothing", "    endfunction",
  "    scope Inner", "        public function Deep takes nothing returns nothing", "        endfunction",
  "        private function Hid takes nothing returns nothing", "        endfunction",
  "        scope Innermost", "            public function Core takes nothing returns nothing", "            endfunction",
  "        endscope", "    endscope", "endlibrary", "",
  "scope Outer", "    public function Plain takes nothing returns nothing", "    endfunction",
  "    scope Nested", "        public function Z takes nothing returns nothing", "        endfunction",
  "    endscope", "endscope", "",
].join("\n");

test("a public member of a scope in a library or in a scope is prefixed with the whole chain, as JassHelper names it", () => {
  assert.deepEqual(vjassExports(NESTED, "trigger:x").map((s) => s.name), ["Lib_Top", "Lib_Inner_Deep", "Lib_Inner_Innermost_Core", "Outer_Plain", "Outer_Nested_Z"]);
  // Controls: the symbols themselves keep their written names, and without the chain a single scope is as before.
  assert.deepEqual(vjassSymbols(NESTED).filter((s) => s.kind === "function").map((s) => s.name), ["Top", "Deep", "Hid", "Core", "Plain", "Z"]);
  assert.deepEqual(vjassExports("scope S\n public function F takes nothing returns nothing\n endfunction\nendscope\n", "x").map((s) => s.name), ["S_F"]);
});

test("library globals know their library", () => {
  const g = vjassSymbols(SMOKE_LIB).find((s) => s.name === "Count")!;
  assert.equal(g.container, "SmokeLib");
});

test("what is commented out or in a novjass block declares nothing, and a comment opener in a string comments nothing out", () => {
  const src = [
    "library Real",
    "    public function Live takes nothing returns nothing",
    "    endfunction",
    "    // public function Dead takes nothing returns nothing",
    "    /* public function AlsoDead takes nothing returns nothing",
    "    endfunction */",
    '    private constant string S = "/* a comment opener in a string"',
    "    public function AfterString takes nothing returns nothing",
    "    endfunction",
    "endlibrary",
    "//! novjass",
    "library Docs",
    "    public function InDocs takes nothing returns nothing",
    "    endfunction",
    "endlibrary",
    "//! endnovjass",
    "",
  ].join("\n");
  assert.deepEqual(vjassSymbols(src).filter((s) => s.kind === "function" || s.kind === "library").map((s) => s.name), ["Real", "Live", "AfterString"]);
  assert.deepEqual(vjassExports(src, "trigger:x").map((s) => s.name), ["Real_Live", "Real_AfterString"]);
  // Control: without the comment marks the same declarations are found.
  const live = src.replace("// public function Dead", "public function Dead").replace("//! novjass", "//");
  assert.ok(vjassSymbols(live).some((s) => s.name === "Dead") && vjassSymbols(live).some((s) => s.name === "InDocs"));
});
