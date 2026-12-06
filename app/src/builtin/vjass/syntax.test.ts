// The vJASS live check's fast layer (syntax.ts): valid vJASS gives no errors (the corpus maps' own texts: wowr4.6 and
// Frostwolf Clan), broken text gives the line that is wrong.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gameCli, mainCheckout } from "../../lib/testhelpers/gamefiles";
import { skipOrFail } from "../../lib/testhelpers/testutil";
import { checkVjassSyntax } from "./syntax";

const at = (text: string) => checkVjassSyntax(text).map((d) => `${d.line}: ${d.message}`);
const lines = (...l: string[]) => l.join("\r\n") + "\r\n";

const VALID = lines(
  "library Foo initializer Init requires A, optional B, C",
  "    globals",
  "        private integer count = 0",
  "        public constant real PI = 3.14",
  "    endglobals",
  "    /* a block comment with endlibrary and function in it",
  "       over lines */",
  "    struct Data extends array",
  "        static method create takes integer a returns thistype",
  "            local thistype this = allocate()",
  "            if a > 1 then",
  "                set this.x = a",
  "            elseif a == 0 then",
  "                call BJDebugMsg(\"endmethod // not a comment\")",
  "            else",
  "                debug call BJDebugMsg(\"x\")",
  "            endif",
  "            return this",
  "        endmethod",
  "        method operator x= takes integer v returns nothing",
  "        endmethod",
  "    endstruct",
  "    interface Face",
  "        method run takes nothing returns nothing",
  "        static method make takes nothing returns thistype defaults 0",
  "    endinterface",
  "    //! textmacro Wrap takes NAME",
  "    function $NAME$ takes nothing returns nothing",
  "    //! endtextmacro",
  "    //! runtextmacro Wrap(\"X\")",
  "    //! novjass",
  "    this is not code at all if",
  "    //! endnovjass",
  "    private function Init takes nothing returns nothing",
  "        local integer i = 0",
  "        loop",
  "            exitwhen i > 3",
  "            set i = i + 1",
  "        endloop",
  "        call TimerStart(CreateTimer(), 1.5, false, function Init)",
  "    endfunction",
  "    public function Pub takes integer a returns real",
  "        return a * .5",
  "    endfunction",
  "endlibrary",
  "scope S",
  "    private struct P",
  "    endstruct",
  "endscope",
);

test("valid vJASS gives no errors", () => {
  assert.deepEqual(at(VALID), []);
  assert.deepEqual(at(""), []);
});

test("an unclosed block is told at its opening line, a wrong end at the end line", () => {
  assert.deepEqual(at(lines("library A", "    function F takes nothing returns nothing", "    endfunction")), ["1: The library A is never closed (missing endlibrary)"]);
  assert.deepEqual(at(lines("library A", "    struct S", "        method m takes nothing returns nothing", "        endstruct", "endlibrary")),
    ["4: endstruct found, but the method on line 3 isn't closed"]);
  assert.deepEqual(at(lines("library A", "endlibrary", "endlibrary")), ["3: endlibrary without a library"]);
  assert.deepEqual(at(lines("function F takes nothing returns nothing", "    if true then", "endfunction")), ["3: endfunction found, but the if on line 2 isn't closed"]);
  assert.deepEqual(at(lines("function A takes nothing returns nothing", "function B takes nothing returns nothing", "endfunction")),
    ["2: The function on line 1 isn't closed with endfunction before this function"]);
});

test("header lines: names, initializer, requires lists", () => {
  assert.deepEqual(at(lines("library", "endlibrary")), ["1: Expected a library name"]);
  assert.deepEqual(at(lines("library A requires", "endlibrary")), [`1: Expected a library name after "requires"`]);
  assert.deepEqual(at(lines("library A initializer", "endlibrary")), [`1: Expected a function name after "initializer"`]);
  assert.deepEqual(at(lines("library A bogus B", "endlibrary")), [`1: Unexpected "bogus" in the library line (expected initializer <function>, or requires/needs/uses <libraries>)`]);
  // JassHelper takes lists loosely: spaces, a comma too many or too few before optional.
  assert.deepEqual(at(lines("library A initializer I requires B C,, D optional E,", "endlibrary")), []);
  assert.deepEqual(at(lines("library A needs B, C initializer I", "endlibrary")), []);
  assert.deepEqual(at(lines("struct", "endstruct")), ["1: Expected a struct name"]);
  assert.deepEqual(at(lines("function F takes nothing", "endfunction")), [`1: Expected "function <name> takes … returns …"`]);
  assert.deepEqual(at(lines("function F takes nothing returns nothing", "    if true", "    endif", "endfunction")), [`2: Expected "then" at the end of the if line`]);
});

test("else and methods in the wrong place", () => {
  assert.deepEqual(at(lines("function F takes nothing returns nothing", "    else", "endfunction")), ["2: else without an if"]);
  assert.deepEqual(at(lines("library A", "    method m takes nothing returns nothing", "    endmethod", "endlibrary")), ["2: A method belongs inside a struct, module or interface"]);
  // An interface's method has no body.
  assert.deepEqual(at(lines("interface I", "    method m takes nothing returns nothing", "endinterface")), []);
});

test("plain JASS inside is checked; vJASS inside a function keeps it out", () => {
  const bad = lines("library A", "    function F takes nothing returns nothing", "        local integer i = ", "        call Foo(", "    endfunction", "endlibrary");
  assert.ok(at(bad).some((m) => m.startsWith("3:") || m.startsWith("4:")), at(bad).join(" | "));
  // The same mistake in a function that uses vJASS syntax is left to JassHelper.
  const vj = lines("library A", "    function F takes nothing returns nothing", "        call this.run(", "    endfunction", "endlibrary");
  assert.deepEqual(at(vj), []);
  // Control: the same function without the vJASS call is judged.
  assert.notDeepEqual(at(lines("library A", "    function F takes nothing returns nothing", "        call run(", "    endfunction", "endlibrary")), []);
});

test("directive blocks and block comments are skipped; unclosed ones are told", () => {
  assert.deepEqual(at(lines("//! zinc", "library X { function f() { } }", "//! endzinc")), []);
  assert.deepEqual(at(lines("//! textmacro M", "struct broken")), ["1: //! textmacro is never closed with //! endtextmacro"]);
  assert.deepEqual(at(lines("/* never closed", "library A")), ["1: This /* comment is never closed with */"]);
  assert.deepEqual(at(lines("// library A", "//endfunction", 'call BJDebugMsg("endlibrary")')), []);
});

test("errors carry offsets inside the text, on the line's code", () => {
  const text = lines("library A", "    endfunction", "endlibrary");
  const [d] = checkVjassSyntax(text);
  assert.equal(d.line, 2);
  assert.equal(text.slice(d.from, d.to), "endfunction");
});

test("hostile input neither throws nor hangs", () => {
  const junk = ["\0\0\0", "\"\"\"", "'", "/*", "//!", "//! zinc", "library ".repeat(2000), "endif\n".repeat(5000), "method\nfunction\n".repeat(2000), "/*".repeat(5000), "\u{10FF00}"];
  for (const j of junk) checkVjassSyntax(j);
});

/** Every .j/.vj text under `dir` (the project's map/triggers). */
function texts(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(?:j|vj)$/i.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

function corpus(dir: string, label: string): string {
  const files = texts(dir);
  assert.ok(files.length > 0, `${label} has script texts`);
  const wrong: string[] = [];
  let vjass = 0;
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    // A disabled trigger isn't in the map's script (a readme in wowr4.6's): not checked, as the Problems view leaves it out.
    if (/^\/\/ @w3proj \{[^\n]*"enabled":false/.test(text)) continue;
    if (/^\s*(?:(?:private|public)\s+)?(?:library|scope|struct|module|interface)\b/m.test(text)) vjass++;
    for (const d of checkVjassSyntax(text)) wrong.push(`${f.slice(dir.length)}:${d.line}: ${d.message}`);
  }
  assert.ok(vjass > 0, `${label} has vJASS texts`);
  assert.deepEqual(wrong.slice(0, 20), [], `${label}: ${wrong.length} errors in ${files.length} texts (${vjass} vJASS)`);
  return `${label}: ${files.length} texts, ${vjass} with vJASS, 0 errors`;
}

test("the corpus maps' own texts give no errors (wowr4.6, Frostwolf Clan)", (ctx) => {
  const where = mainCheckout();
  const root = where ? join(process.env.W3PROJ_CORPUS ?? join(where.main, "smoketest_maps")) : "";
  const wowr = join(root, "wowr4.6", "map", "triggers");
  if (!existsSync(wowr)) return skipOrFail(ctx, "no smoketest_maps/wowr4.6");
  ctx.diagnostic(corpus(wowr, "wowr4.6"));
  const map = join(root, "new(er)_maps", "Frostwolf Clan v1.0.w3x");
  const cli = gameCli();
  if (!existsSync(map) || !cli) return skipOrFail(ctx, "no Frostwolf Clan or release CLI (wowr4.6 passed)");
  const dir = mkdtempSync(join(tmpdir(), "vjass-syntax-"));
  try {
    const r = spawnSync(cli.bin, ["unpack", "--game", cli.install[1] ?? "none", map, dir], { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stderr);
    ctx.diagnostic(corpus(join(dir, "map", "triggers"), "Frostwolf Clan"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("lineAtOffset finds the line like counting newlines", async () => {
  const { lineAtOffset } = await import("./syntax");
  const text = "ab\n\ncde\nf\n";
  const lines = text.split("\n");
  const starts: number[] = [];
  for (let i = 0, at = 0; i < lines.length; i++) { starts.push(at); at += lines[i].length + 1; }
  for (let o = 0; o < text.length; o++) assert.equal(lineAtOffset(starts, o), text.slice(0, o).split("\n").length - 1, `offset ${o}`);
});
