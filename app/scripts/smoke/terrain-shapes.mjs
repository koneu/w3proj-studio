// The app smoke test's checks of the terrain shape tools (make_terrace, paint_slopes, line_rim_blockers, and the
// polygon and path areas of sculpt_terrain and remove_objects).
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { deflateSync, crc32 } from "node:zlib";
import { heightKit, Hands, join, lit, mkdirSync, restoreWindow, rmSync, settled, sleep, snapshot, work, writeFileSync } from "../app-smoke.mjs";

/** A terrace with a rock slope and a ramp made by one make_terrace call on a new map, read back through terrain_info
 *  (heights and the tile at single corners): the slope's corners rock, the ramp's floor not; line_rim_blockers walls the
 *  top's rim with the game's ground pathing blocker and leaves the ramp open (check_path from below the slope to the
 *  top goes round by the ramp, which it didn't before the blockers), the saved war3map.doo has them on the rim and none
 *  on the ramp; the map saved, packed and verified, with no new error in the map check. undo_last_edit takes the
 *  blockers and then the terrace back, one step each. Then sculpt_terrain in a polygon moves no corner outside it,
 *  smooth answers what it moved, roughen without an area works on the whole playable map, and remove_objects in a
 *  triangle takes the trees in it and leaves those beside it. */
async function terraceTools(page, found) {
  const fail = (what) => found.push(`terrace tools: ${what}`);
  let k;
  try {
    k = await heightKit(page, "Terrace");
    const json = (r) => (typeof r === "string" ? JSON.parse(r) : r);
    const refused = (name, args) => k.tool(name, args).then(() => null, (e) => e.message);
    const errors = () => page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.filter((x) => x.severity === "error").map((x) => x.message))`);
    const errorsBefore = await errors();
    /** World heights at corners (128 apart) through terrain_info's heights grid. */
    const heights = async () => {
      const h = json(await k.tool("terrain_info", { left: -1792, bottom: -1792, right: 1792, top: 1792, heights: true })).heights;
      return (x, y) => h.rows[Math.round((h.top - y) / h.cellSize)]?.[Math.round((x - h.left) / h.cellSize)];
    };
    /** The ground tile at one corner, through terrain_info. */
    const tileAt = async (x, y) => json(await k.tool("terrain_info", { left: x - 1, bottom: y - 1, right: x + 1, top: y + 1 })).groundTiles.map((g) => g.id).join();
    const flatTile = await tileAt(0, 0);
    const square = [[-512, -512], [512, -512], [512, 512], [-512, 512]];
    const ramp = { points: [[0, 0], [-1600, 0]], width: 256 };

    const made = json(await k.tool("make_terrace", { points: square, height: 256, slopeWidth: 256, tile: "Lrok", ramps: [ramp], seed: 5 }));
    if (made.rampsCut !== 1 || !(made.slopeCornersPainted > 20) || made.topCorners !== 81 || !(made.cornersRaised > 100) || !(made.maxSlope >= 128) || typeof made.walkable !== "string") {
      fail(`make_terrace answered ${lit({ rampsCut: made.rampsCut, painted: made.slopeCornersPainted, top: made.topCorners, raised: made.cornersRaised, maxSlope: made.maxSlope, walkable: made.walkable })}`);
    }
    const h = await heights();
    if (h(0, 0) !== 256 || h(512, 512) !== 256) fail(`the top is at ${h(0, 0)} (middle) and ${h(512, 512)} (corner), not 256`);
    if (h(640, 256) !== 128 || h(256, -640) !== 128) fail(`half way down the slope: ${h(640, 256)} east, ${h(256, -640)} south, not 128`);
    if (h(1024, 0) !== 0 || h(0, 1024) !== 0) fail(`past the slope's foot the ground moved: ${h(1024, 0)}, ${h(0, 1024)}`);
    // The ramp runs 768 (3 x 256) out at one grade: 128 out it is 256 - 256 / 6 up.
    if (h(-640, 0) !== 213 || h(-1152, 0) !== 43) fail(`the ramp's floor is at ${h(-640, 0)} and ${h(-1152, 0)}, not 213 and 43`);
    for (const [x, y] of [[640, 256], [256, -640], [-640, 384], [640, -640]]) if (await tileAt(x, y) !== "Lrok") fail(`the slope corner ${x}, ${y} is ${await tileAt(x, y)}, not Lrok`);
    for (const [x, y] of [[-640, 0], [-896, 128], [-640, -128]]) if (await tileAt(x, y) !== flatTile) fail(`the ramp corner ${x}, ${y} is ${await tileAt(x, y)}, not ${flatTile} (unpainted)`);
    if (await tileAt(0, 0) !== flatTile) fail(`the top got ${await tileAt(0, 0)} without topTile`);

    // Walled: before the blockers a unit walks straight up the slope (slopes from height block nothing); after them it
    // goes round by the ramp.
    const path = async () => json(await k.tool("check_path", { from: [0, -1600], to: [0, 0], unitSize: 16 }));
    const open = await path();
    const lengthOf = (p) => p.length ?? p.distance ?? p.route?.length;
    if (open.reachable === false || !(lengthOf(open) < 1800)) fail(`before the blockers check_path answered ${lit(open).slice(0, 300)}`);
    const lined = json(await k.tool("line_rim_blockers", { above: 64, keepOpen: [ramp] }));
    const id = lined.blocker?.id;
    if (!id || lined.blocker.cells !== "4 x 4" || !(lined.placed >= 28) || lined.skipped !== 0) fail(`line_rim_blockers answered ${lit(lined).slice(0, 400)}`);
    await k.save();
    const blockers = k.doodads().filter((d) => d.id === id);
    if (blockers.length !== lined.placed) fail(`the saved war3map.doo has ${blockers.length} ${id}, the answer said ${lined.placed}`);
    const onRamp = blockers.filter((d) => Math.abs(d.position[1]) < 192 && d.position[0] < -448);
    if (onRamp.length) fail(`blockers stand on the ramp: ${lit(onRamp.map((d) => d.position.slice(0, 2)))}`);
    for (const [x, y] of [[512, 0], [0, 512], [0, -512], [-512, 384], [-512, -384]]) {
      if (!blockers.some((d) => Math.abs(d.position[0] - x) <= 32 && Math.abs(d.position[1] - y) <= 32)) fail(`no blocker on the rim at ${x}, ${y}`);
    }
    if (blockers.some((d) => d.life === undefined || !Array.isArray(d.scale))) fail(`a blocker was written without the saved fields: ${lit(blockers[0])}`);
    const walled = await path();
    if (walled.reachable === false || !(lengthOf(walled) > 2400)) fail(`after the blockers check_path answered ${lit(walled).slice(0, 300)}: the ramp should be the way, round`);
    await k.verify(fail);
    const added = (await errors()).filter((m) => !errorsBefore.includes(m));
    if (added.length) fail(`the map check reports new errors: ${lit(added).slice(0, 400)}`);

    // One undo step each: the blockers, then the whole terrace with its paint.
    await k.tool("undo_last_edit");
    await settled(page);
    if ((await heights())(0, 0) !== 256) fail("undoing the blockers took the terrace too");
    await k.tool("undo_last_edit");
    await settled(page);
    const back = await heights();
    if (back(0, 0) !== 0 || back(640, 256) !== 0 || back(-640, 0) !== 0) fail(`one undo left the terrace: ${back(0, 0)}, ${back(640, 256)}, ${back(-640, 0)}`);
    if (await tileAt(640, 256) !== flatTile) fail(`one undo left the rock: ${await tileAt(640, 256)}`);
    await k.save();
    if (k.doodads().some((d) => d.id === id)) fail("undo left blockers in war3map.doo");

    // A polygon (a triangle) for sculpt_terrain: nothing outside it moves; smooth says what it moved.
    const tri = [[-1024, -1024], [1024, -1024], [-1024, 1024]];
    const raised = json(await k.tool("sculpt_terrain", { mode: "raise", amount: 200, points: tri }));
    const r = await heights();
    if (r(512, 512) !== 0 || r(1024, 1024) !== 0) fail(`raise in a triangle moved ground outside it: ${r(512, 512)}, ${r(1024, 1024)}`);
    if (!(r(-512, -512) > 100) || !(raised.heightChange?.max > 150)) fail(`raise in a triangle: ${r(-512, -512)} inside, answered ${lit(raised.heightChange)}`);
    const smooth = json(await k.tool("sculpt_terrain", { mode: "smooth", strength: 0.5, passes: 2, points: [[-1024, 0], [1024, 0]], width: 512 }));
    if (!(smooth.heightChange?.cornersMoved > 0) || !(smooth.heightChange.max > 0) || !(smooth.heightChange.mean > 0) || !(smooth.heightChange.mean <= smooth.heightChange.max)) fail(`smooth answered ${lit(smooth.heightChange)}`);
    const rough = json(await k.tool("sculpt_terrain", { mode: "roughen", amount: 16, seed: 3 }));
    if (!(rough.heightChange?.cornersMoved > 1000) || !rough.area || rough.area.name !== "the whole playable map") fail(`roughen without an area answered ${lit({ heightChange: rough.heightChange, area: rough.area })}`);
    const mixed = await refused("sculpt_terrain", { mode: "raise", points: tri, left: 0, bottom: 0, right: 100, top: 100 });
    if (!/not both/.test(mixed ?? "")) fail(`points with a rectangle: ${lit(mixed)}`);

    // remove_objects in a triangle: the trees in it go, those in the box round it but outside the triangle stay.
    await k.tool("place_objects", { kind: "doodads", objects: [{ id: "LTlt", x: -1792, y: -1792 }, { id: "LTlt", x: -1536, y: -1536 }, { id: "LTlt", x: -1024, y: -1024 }, { id: "LTlt", x: -1024, y: -2048 }], ignoreRoom: true });
    const gone = json(await k.tool("remove_objects", { kind: "doodads", points: [[-2048, -2048], [-1280, -2048], [-2048, -1280]] }));
    await k.save();
    const left = k.doodads().filter((d) => d.id === "LTlt").map((d) => d.position.slice(0, 2).map(Math.round).join(","));
    if (gone.removed !== 1 || left.length !== 3 || left.includes("-1792,-1792")) fail(`remove_objects in a triangle removed ${gone.removed}, left ${lit(left)}`);
  } catch (e) {
    fail(e.stack ?? String(e));
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** An 8-bit greyscale PNG of `w` x `h` pixels from `value(x, y)`, made here with Node's zlib (the oracle isn't the app's writer). */
function grayPng(w, h, value) {
  const raw = Buffer.alloc(h * (1 + w));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (1 + w) + 1 + x] = value(x, y);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Height maps: Terrain: Export Height Map… writes the map's ground heights as a PNG and Import Height Map… of the same
 *  file changes no saved byte (the map's files by hash); a made-up gradient imported into a rectangle sets the corners
 *  inside it (0, 100 and 200 at its west edge, middle and east edge) and none outside, and one undo gives all the
 *  heights back; the MCP export_height_map / import_height_map do the same round trip; the Hills and Erode brushes make
 *  one stroke each that changes the ground and is one undo step (a Hills click twice gives the same ground, the seed
 *  being the same), and sculpt_terrain's noise and erode modes answer what they moved. The map ends saved as it began. */
async function heightMapTools(page, found) {
  const fail = (what) => found.push(`height map tools: ${what}`);
  let k;
  try {
    k = await heightKit(page, "HeightMap");
    const json = (r) => (typeof r === "string" ? JSON.parse(r) : r);
    const files = join(work, "heights", "HeightMapFiles");
    rmSync(files, { recursive: true, force: true });
    mkdirSync(files, { recursive: true });
    const run = (id, arg) => page.evaluate(`w3.commands.execute(${lit(id)}, ${lit(arg)}).then((r) => ({ ok: r }), (e) => ({ error: String(e) }))`);
    const heightRows = async () => json(await k.tool("terrain_info", { left: -1792, bottom: -1792, right: 1792, top: 1792, heights: true })).heights;
    const at = (h, x, y) => h.rows[Math.round((h.top - y) / h.cellSize)]?.[Math.round((x - h.left) / h.cellSize)];
    const mapFiles = () => snapshot(join(k.root, "map"));
    const same = (a, b) => a.size === b.size && [...a].every(([name, sum]) => b.get(name) === sum);
    const differing = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((n) => a.get(n) !== b.get(n)).join(", ");

    await k.tool("sculpt_terrain", { mode: "roughen", amount: 40, seed: 11 });
    await k.save();
    const saved = mapFiles(), heights0 = JSON.stringify(await heightRows());

    // Export and import of the same file: no saved byte changes.
    const png = join(files, "heights.png");
    const exported = await run("w3.terrain.exportHeightMap", { file: png });
    if (exported.error || exported.ok?.width !== 65 || exported.ok?.height !== 65 || !(exported.ok.max > exported.ok.min)) fail(`Export Height Map answered ${lit(exported)}`);
    const imported = await run("w3.terrain.importHeightMap", { file: png });
    if (imported.error || imported.ok?.changed !== 0 || imported.ok?.clamped !== 0) fail(`importing the file just exported answered ${lit(imported)}, not 0 changed`);
    await k.save();
    if (!same(saved, mapFiles())) fail(`export then import changed saved files: ${differing(saved, mapFiles())}`);
    if (await page.evaluate(`w3.editors.unsavedPaths().length > 0`)) fail("an import that changed nothing left unsaved changes");

    // A gradient into a rectangle: black at its west edge, white at the east, 0 to 200 over 9 corners.
    const gradient = join(files, "gradient.png");
    writeFileSync(gradient, grayPng(16, 16, (x) => Math.round(x * 255 / 15)));
    const box = { left: -512, bottom: -512, right: 512, top: 512 };
    const before = await heightRows();
    const r = await run("w3.terrain.importHeightMap", { file: gradient, ...box, min: 0, max: 200, mode: "replace" });
    if (r.error || !(r.ok?.changed > 60)) fail(`the gradient import answered ${lit(r)}`);
    const h = await heightRows();
    for (const y of [-512, -128, 0, 384, 512]) {
      const want = [[-512, 0], [-256, 50], [0, 100], [256, 150], [512, 200]];
      for (const [x, v] of want) if (Math.abs(at(h, x, y) - v) > 0.5) fail(`the gradient put ${at(h, x, y)} at ${x}, ${y}, not ${v}`);
    }
    for (const [x, y] of [[640, 0], [-640, 0], [0, 640], [0, -640], [1792, 1792], [-1792, -1792], [640, 640]]) {
      if (at(h, x, y) !== at(before, x, y)) fail(`the import changed ${x}, ${y} outside its rectangle: ${at(before, x, y)} to ${at(h, x, y)}`);
    }
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    if (JSON.stringify(await heightRows()) !== heights0) fail("one undo didn't give all the heights back");
    // Add mode on the same file: heights go up by the picture's, then one undo again.
    const added = await run("w3.terrain.importHeightMap", { file: gradient, ...box, min: 10, max: 10, mode: "add" });
    if (added.error || !(added.ok?.changed > 60)) fail(`add answered ${lit(added)}`);
    const h2 = await heightRows();
    if (Math.abs(at(h2, 0, 0) - at(before, 0, 0) - 10) > 0.5) fail(`add 10 changed ${at(before, 0, 0)} to ${at(h2, 0, 0)}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    if (JSON.stringify(await heightRows()) !== heights0) fail("one undo of the add import didn't give all the heights back");
    // A refused file changes nothing and says why.
    writeFileSync(join(files, "bad.png"), Buffer.from("not a png at all"));
    const bad = await run("w3.terrain.importHeightMap", { file: join(files, "bad.png") });
    if (!/not a PNG/.test(bad.error ?? "")) fail(`a file that isn't a PNG answered ${lit(bad)}`);

    // The AI tools: the same round trip, then noise and erode.
    const out = json(await k.tool("export_height_map", { path: "heightmaps/all.png" }));
    if (out.path !== "heightmaps/all.png" || out.width !== 65) fail(`export_height_map answered ${lit(out)}`);
    const refusedMap = await k.tool("export_height_map", { path: "map/war3map.png" }).then(() => null, (e) => e.message);
    if (!/inside map/.test(refusedMap ?? "")) fail(`export_height_map into map/ answered ${lit(refusedMap)}`);
    const round = json(await k.tool("import_height_map", { path: "heightmaps/all.png" }));
    if (round.changed !== false && round.corners !== 0) fail(`import_height_map of its own export changed ${lit(round)}`);
    await k.save();
    if (!same(saved, mapFiles())) fail(`export_height_map and import_height_map changed saved files: ${differing(saved, mapFiles())}`);
    const noisy = json(await k.tool("sculpt_terrain", { mode: "noise", amount: 30, scale: 4, seed: 2, ...box }));
    if (!(noisy.heightChange?.cornersMoved > 40)) fail(`noise answered ${lit(noisy)}`);
    const eroded = json(await k.tool("sculpt_terrain", { mode: "erode", passes: 5, talus: 2, ...box }));
    if (!(eroded.heightChange?.cornersMoved > 10)) fail(`erode answered ${lit(eroded)}`);
    await k.tool("undo_last_edit");
    await k.tool("undo_last_edit");
    await settled(page);
    await k.save();
    if (!same(saved, mapFiles())) fail(`undoing noise and erode left a difference: ${differing(saved, mapFiles())}`);

    // The brushes, with the mouse: a Hills click twice (undone between) gives the same ground; an Erode drag over it
    // changes the ground once more; each stroke is one undo step.
    await k.tab("Terrain");
    const hands = new Hands(page);
    const canvas = await hands.where(".model-stage canvas");
    const brush = async (title, size) => {
      await page.evaluate(`document.querySelector('button.tool-button[title^=${lit(title)}]').click()`);
      await page.evaluate(`(() => { const i = document.querySelector(".painter-options input[type=range]"); i.value = "${size}"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    };
    const field = (name, value) => page.evaluate(`(() => { const i = document.querySelector(".painter-hills-${name}"); i.value = ${lit(String(value))}; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const click = async () => {
      await hands.mouse("mouseMoved", canvas.x, canvas.y);
      await hands.mouse("mousePressed", canvas.x, canvas.y, 1);
      await sleep(80);
      await hands.mouse("mouseReleased", canvas.x, canvas.y);
      await k.save();
    };
    await brush("Hills:", 5);
    await field("scale", 2);
    await field("seed", 7);
    await page.evaluate(`(() => { const i = document.querySelector(".painter-strength input"); i.value = "200"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    // The editor's own save writes the start location's hp and mana as -1 where the AI tool's edit left 0 (the same
    // file otherwise): one click and its undo first, so that what the strokes are compared with is the editor's.
    await click();
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    const base = mapFiles();
    await click();
    const hilled = mapFiles();
    if (same(base, hilled)) fail("a Hills click changed nothing on disk");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (!same(base, mapFiles())) fail(`one undo didn't take the Hills click back: ${differing(base, mapFiles())}`);
    await click();
    if (!same(hilled, mapFiles())) fail(`the same Hills click twice gave other ground: ${differing(hilled, mapFiles())}`);
    await brush("Erode:", 5);
    await hands.drag({ x: canvas.x - 30, y: canvas.y }, { x: canvas.x + 30, y: canvas.y });
    await k.save();
    const worn = mapFiles();
    if (same(hilled, worn)) fail("an Erode drag over the hills changed nothing on disk");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (!same(hilled, mapFiles())) fail(`one undo didn't take the whole Erode stroke back: ${differing(hilled, mapFiles())}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (!same(base, mapFiles())) fail(`undoing the Hills click again left a difference: ${differing(base, mapFiles())}`);
    await k.verify(fail);
  } catch (e) {
    fail(e.stack ?? String(e));
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { heightMapTools, terraceTools };
