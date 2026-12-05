import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, specFor } from "./we-nogpu-fallback.mjs";
import { parseSpec } from "./we-compare-core.mjs";

const good = [
  "we-compare: the World Editor on 1 map (hd), one we-drive process",
  "we-compare: no hardware Vulkan driver, using the software renderer (no hardware Vulkan driver for --renderer gpu)",
  "we-compare: the World Editor on 1 map (hd), one we-drive process",
  "1 spec, 0 unexpected; Studio 49 s",
].join("\n");

test("the fallback check's spec is one we-compare reads, in HD (so auto asks for gpu)", () => {
  const s = parseSpec(specFor("/maps/a.w3x", "/tmp/t.png")[0], "/specs", {}, "spec");
  assert.equal(s.we.mode, "hd");
  assert.deepEqual(s.we.steps, [["--shot", "/tmp/t.png"], ["--sleep", "500"]]);
});

test("judge passes a run that fell back and drew, and names what is missing otherwise (control)", () => {
  assert.deepEqual(judge({ out: good, driver: "lavapipe", colours: 160000 }), []);
  assert.match(judge({ out: good.replace("no hardware Vulkan driver, using", "using"), driver: "lavapipe", colours: 160000 }).join(), /no fallback line/);
  assert.match(judge({ out: good, driver: "nvidia", colours: 160000 }).join(), /nvidia, not lavapipe/);
  assert.match(judge({ out: good, driver: "lavapipe", colours: 3 }).join(), /didn't draw/);
  assert.match(judge({ out: good.replace(/\nwe-compare: the World Editor on 1 map \(hd\), one we-drive process$/m, ""), driver: "lavapipe", colours: 160000 }).join(), /started twice/);
});
