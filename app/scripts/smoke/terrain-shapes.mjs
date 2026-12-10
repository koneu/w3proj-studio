// The app smoke test's checks of the terrain shape tools (make_terrace, paint_slopes, line_rim_blockers, and the
// polygon and path areas of sculpt_terrain and remove_objects).
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { heightKit, lit, restoreWindow, settled } from "../app-smoke.mjs";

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

export { terraceTools };
