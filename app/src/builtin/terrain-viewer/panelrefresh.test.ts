import assert from "node:assert/strict";
import { test } from "node:test";
import { PanelRefresh } from "./panelrefresh";

const tick = () => new Promise<void>((done) => setTimeout(done, 5));
const gate = () => { let open = () => {}; const passed = new Promise<void>((r) => { open = r; }); return { open, passed }; };

/** A panel whose pictures are numbered; `ready` holds the whole one back, as the placed objects do. */
function panel(ready: Promise<void> = Promise.resolve()) {
  const log: string[] = [], lives: (() => boolean)[] = [];
  const state = { shown: true, whole: false, ready, n: 0, fail: "" };
  const refresh = new PanelRefresh<string>({
    shown: () => state.shown,
    hasWhole: () => state.whole,
    ground: async () => { if (state.fail === "both") throw new Error("no ground"); return `ground ${state.n}`; },
    whole: async (live) => {
      const n = state.n;
      lives.push(live);
      await state.ready;
      if (!live()) throw new Error("stopped");
      if (state.fail) throw new Error("no picture");
      return `whole ${n}`;
    },
    show: (p, whole) => { assert.equal(p.startsWith("whole"), whole); state.whole = whole; log.push(p); },
    failed: (e) => { log.push(`failed: ${(e as Error).message}`); },
  });
  return { log, lives, state, refresh };
}

test("the panel shows the ground while the objects load, then the whole picture; later refreshes make the whole one only", async () => {
  const objects = gate(), p = panel(objects.passed);
  p.refresh.soon(0);
  await tick();
  assert.deepEqual(p.log, ["ground 0"], "the ground without waiting for the objects");
  let settled = false;
  const rest = p.refresh.settled().then(() => { settled = true; });
  await tick();
  assert.equal(settled, false, "the view isn't at rest with the ground alone");
  objects.open();
  await rest;
  assert.deepEqual(p.log, ["ground 0", "whole 0"]);
  p.state.n = 1;
  p.refresh.soon(0);
  await p.refresh.settled();
  assert.deepEqual(p.log, ["ground 0", "whole 0", "whole 1"], "the old whole picture stays until the new one");
});

test("an edit while the first picture is made: the ground is drawn again, the overtaken picture stops and is never shown, settled waits for the later one", async () => {
  const objects = gate(), p = panel(objects.passed);
  p.refresh.soon(0);
  await tick();
  const rest = p.refresh.settled();
  p.state.n = 1;
  p.refresh.soon(0);
  await tick();
  assert.deepEqual(p.lives.map((live) => live()), [false, true], "only the later one goes on");
  // The later one's objects take longer than the first's: the first ending mustn't end the wait.
  objects.open();
  await rest;
  assert.deepEqual(p.log, ["ground 0", "ground 1", "whole 1"], "no stale picture, no error of the stopped one");
});

test("the editor closed or the panel turned off while a picture is made: it stops, nothing is shown or said, nothing starts", async () => {
  for (const end of ["close", "hide"] as const) {
    const objects = gate(), p = panel(objects.passed);
    p.refresh.soon(0);
    await tick();
    assert.equal(p.lives[0](), true, "control: it was going on");
    if (end === "close") p.refresh.dispose(); else p.state.shown = false;
    assert.equal(p.lives[0](), false);
    objects.open();
    await p.refresh.settled();
    p.refresh.soon(0);
    await tick();
    assert.deepEqual([p.log, p.lives.length], [["ground 0"], 1], end);
  }
  // A refresh that is due when the editor closes doesn't start either.
  const p = panel();
  p.refresh.soon(0);
  p.refresh.dispose();
  await p.refresh.settled();
  await tick();
  assert.deepEqual(p.log, []);
});

test("the whole picture doesn't wait for the ground, and a ground that comes after it isn't shown", async () => {
  const slow = gate(), shown: string[] = [];
  let whole = false, wanted = () => true;
  const refresh = new PanelRefresh<string>({
    shown: () => true, hasWhole: () => whole,
    ground: async (live) => { wanted = live; await slow.passed; return "ground"; },
    whole: async () => "whole",
    show: (p, w) => { whole = w; shown.push(p); },
    failed: (e) => assert.fail(String(e)),
  });
  refresh.soon(0);
  await refresh.settled();
  assert.deepEqual(shown, ["whole"]);
  assert.equal(wanted(), false, "it is told to stop");
  slow.open();
  await tick();
  assert.deepEqual(shown, ["whole"]);
});

test("a picture that fails is said once, by the whole one", async () => {
  const p = panel();
  p.state.fail = "both";
  p.refresh.soon(0);
  await p.refresh.settled();
  assert.deepEqual(p.log, ["failed: no picture"]);
});
