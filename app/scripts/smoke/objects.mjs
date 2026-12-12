// The app smoke test's checks of the object editor and object manager: lists, fields, skins, item tables and drops.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { chmodSync, cli, colorButtonStaysOpen, contextMenuItem, dirname, existsSync, game, gameName, Hands, hash,
  heightKit, join, lit, mapFileThere, mcpTool, mkdirSync, readdirSync, readDiskFile, readFileSync, readMapFile,
  readMapJson, relative, resolve, restoreWindow, retype, rmSync, run, scriptOnDisk, settled, soon, spawnSync,
  statSync, typeInto, until, walk, work, writeFileSync } from "../app-smoke.mjs";

async function unitProperties(page, found) {
  try {
  const fail = (what) => found.push(`unit properties: ${what}`);
  const k = await heightKit(page, "UnitProps");
  const TXT = "map/war3map.w3e.txt";
  // A Random Unit given its own table as it's placed (place_objects takes set_object_properties' properties).
  const table = [{ id: "nfsp", chance: 60 }, { id: "nfsh", chance: 40 }];
  await k.tool("place_objects", { objects: [{ id: "Hpal", x: 0, y: 0, player: 1 }, { id: "ngol", x: 768, y: 0 }, { id: "nwgt", x: 0, y: 768 }, { id: "hfoo", x: 768, y: 768, player: 1 },
    { id: "uDNR", x: -768, y: 768, player: 25, properties: { random: { units: table } } }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: -768, y: 0 }], ignoreRoom: true });
  await k.save();
  const placedRandom = k.units().find((u) => u.id === "uDNR");
  if (placedRandom?.randomType !== 2 || JSON.stringify(placedRandom.randomUnits) !== JSON.stringify(table) || "randomLevel" in placedRandom) fail(`the random unit placed with its table: ${lit(placedRandom)}`);
  // A property an object can't have refuses the whole call: nothing is placed.
  const placedBefore = hash(join(k.root, "map", "war3mapUnits.doo.json"));
  const wrong = await k.tool("place_objects", { objects: [{ id: "hkni", x: -768, y: -768, player: 1 }, { id: "hfoo", x: -1024, y: -768, player: 1, properties: { gold: 5 } }], ignoreRoom: true })
    .then(() => "accepted", (e) => e.message);
  if (!/objects\[1\]: hfoo has no gold/.test(wrong)) fail(`place_objects with a footman's gold: ${wrong}`);
  if (hash(join(k.root, "map", "war3mapUnits.doo.json")) !== placedBefore) fail("a refused place_objects changed war3mapUnits.doo");
  // Refused with room checked: the knight it had found room for leaves no footprint behind (the next call finds the
  // spot free, review 1.11.1).
  const roomRefused = await k.tool("place_objects", { objects: [{ id: "hkni", x: -768, y: -768, player: 1 }, { id: "hfoo", x: -1024, y: -768, player: 1, properties: { gold: 5 } }] })
    .then(() => "accepted", (e) => e.message);
  if (!/objects\[1\]: hfoo has no gold/.test(roomRefused)) fail(`place_objects with a footman's gold, room checked: ${roomRefused}`);
  const after = JSON.parse(await k.tool("place_objects", { objects: [{ id: "hkni", x: -768, y: -768, player: 1 }], dryRun: true }));
  if (after?.wouldPlace !== 1 || after.skipped) fail(`after a refused place_objects its knight's spot isn't free: ${lit(after)}`);
  const units = k.read("war3mapUnits.doo.json"), info = k.read("war3map.w3i.json"), regions = k.read("war3map.w3r.json");
  if (!Array.isArray(info.itemTables)) return fail(`a new map's war3map.w3i has no item tables: ${Object.keys(info).join(", ")}`);
  units.subversion = 11;
  units.units = units.units.map((u) => {
    const out = {};
    for (const [key, v] of Object.entries(u)) {
      out[key] = v;
      if (key === "mana") out.itemTable = -1;
      if (key === "level") Object.assign(out, { strength: 0, agility: 0, intelligence: 0 });
    }
    return out;
  });
  info.itemTables = [{ number: 3, name: "Smoke Loot", sets: [[{ chance: 100, id: "ratf" }]] }];
  regions.regions.push({ left: 512, bottom: 512, right: 640, top: 640, name: "Smoke Gate", index: 0, weather: "0x00000000", sound: "",
    color: { blue: 255, green: 128, red: 128, alpha: 255 }, ...(regions.version >= 7 ? { trailer: [0, 0] } : {}) });
  await page.evaluate(`w3.editors.closeAll()`);
  for (const [file, doc] of [["war3mapUnits.doo.json", units], ["war3map.w3i.json", info], ["war3map.w3r.json", regions]]) {
    await page.evaluate(`w3.workspace.writeText(${lit(`map/${file}`)}, ${lit(JSON.stringify(doc, null, 2))})`);
  }
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", async () => (await page.evaluate(`w3.editors.activePath()`)) === TXT, 20000);
  await k.tab("Select");

  const at = (prop) => `.terrain-props [data-prop="${prop}"]`;
  const value = (prop) => page.evaluate(`document.querySelector(${lit(at(prop))})?.value ?? null`);
  const shown = (prop) => page.evaluate(`!!document.querySelector(${lit(at(prop))})`);
  const panel = () => until("the properties panel", () => page.evaluate(`!!document.querySelector(".terrain-props")`), 20000);
  /** After a change the objects are drawn again and the panel made anew. */
  const redrawn = async () => { await settled(page); await panel(); };
  const select = async (ref) => { await k.look(ref.x, ref.y, ref); await panel(); };
  const typeInto = async (prop, text) => { await retype(k.hands, at(prop), text); await redrawn(); };
  const choose = async (prop, v) => {
    await page.evaluate(`(() => { const s = document.querySelector(${lit(at(prop))}); s.value = ${lit(v)}; s.dispatchEvent(new Event("change")); })()`);
    await redrawn();
  };
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(TXT)})`);
  const undo = async () => { await page.evaluate(`w3.commands.execute("workbench.undo")`); await redrawn(); };
  const unit = (id) => k.units().find((u) => u.id === id);
  /** The sizes of the properties row holding the × button `prop` (side view's inner width, row, ×, Choose…, number box). */
  const rowLayout = (prop) => page.evaluate(`(() => {
    const b = document.querySelector(${lit(at(prop))}), row = b?.closest(".terrain-prop-row");
    if (!row) return { missing: ${lit(prop)} };
    const r = (e) => e?.getBoundingClientRect(), rr = r(row), br = r(b);
    const choose = row.querySelector("button:not(.icon-button)"), input = row.querySelector("input"), name = row.querySelector(".terrain-prop-name");
    return { sideWidth: row.closest(".model-side")?.clientWidth, rowHeight: Math.round(rr.height), rowMid: Math.round(rr.y + rr.height / 2),
      buttonHeight: Math.round(br.height), buttonWidth: Math.round(br.width), buttonMid: Math.round(br.y + br.height / 2),
      chooseHeight: choose ? Math.round(r(choose).height) : 0, inputWidth: input ? Math.round(r(input).width) : 0,
      nameTitle: name?.title ?? "", nameText: name?.textContent ?? "", nameCut: name ? name.scrollWidth > name.clientWidth : false };
  })()`);

  // The hero: what applies shows, what doesn't (gold, colour) doesn't; showing it changes nothing.
  const before = hash(join(k.root, "map", "war3mapUnits.doo.json"));
  await select({ id: "Hpal", x: 0, y: 0 });
  for (const p of ["hp", "mana", "level", "attr-default", "skill-AHhb", "slot-5", "acquire", "drops-mode"]) if (!(await shown(p))) fail(`the Paladin's ${p} isn't shown`);
  for (const p of ["gold", "color", "waygate", "life"]) if (await shown(p)) fail(`the Paladin shows ${p}`);
  // Its skills in the World Editor's order: Resurrection, the ultimate, last (the game's table has it third).
  const skillOrder = await page.evaluate(`[...document.querySelectorAll('.terrain-props [data-prop^="skill-"]')].map((e) => e.dataset.prop).join()`);
  if (skillOrder !== "skill-AHhb,skill-AHds,skill-AHad,skill-AHre") fail(`the Paladin's skills are listed ${skillOrder}, the World Editor lists the ultimate last`);
  if (await dirty()) fail("selecting the Paladin and showing its properties made the map changed");
  await k.save();
  if (hash(join(k.root, "map", "war3mapUnits.doo.json")) !== before) fail("saving after only looking changed war3mapUnits.doo");

  await typeInto("hp", "40");
  if (!(await dirty())) fail("a property edit didn't mark the map changed");
  await typeInto("level", "3");
  await typeInto("skill-AHhb", "2");
  await k.hands.click(at("attr-default"));
  await redrawn();
  await typeInto("attr-0", "30");
  await k.save();
  let h = unit("Hpal");
  if (h.hp !== 40 || h.level !== 3 || h.strength !== 30 || !(h.agility > 0 && h.intelligence > 0)) fail(`the Paladin after the edits: ${lit([h.hp, h.level, h.strength, h.agility, h.intelligence])}`);
  if (JSON.stringify(h.abilities) !== JSON.stringify([{ id: "AHhb", autocast: 0, level: 2 }])) fail(`the Paladin's skills: ${lit(h.abilities)}`);
  if (h.mana !== -1 || h.itemTable !== -1 || h.color !== -1 || h.targetAcquisition !== -1 || h.itemSets.length) fail(`values not edited lost their defaults: ${lit([h.mana, h.itemTable, h.color, h.targetAcquisition, h.itemSets])}`);

  // An item picked with the object browser goes into the slot.
  await k.hands.click(at("slot-0"));
  await until("the item browser", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 20000);
  await k.hands.click("input.picker-search");
  await k.hands.type("ankh");
  // The list filtered with the Ankh first, the row Enter picks.
  await soon(() => page.evaluate(`document.querySelector(".picker-rows > .picker-row code")?.textContent === "ankh"`), 5000);
  await k.hands.key("Enter", "Enter", 13);
  await redrawn();
  await k.save();
  if (JSON.stringify(unit("Hpal").inventory) !== JSON.stringify([{ slot: 0, id: "ankh" }])) fail(`the Paladin's inventory: ${lit(unit("Hpal").inventory)}`);
  // Every slot's buttons end at the row's right edge, filled (Choose… ×) or not (Choose…): the × of a filled slot and of
  // a mixed one (a text, not a name) stood at different places, after the name or right after "mixed".
  const slotEnds = await page.evaluate(`[...document.querySelectorAll('.terrain-props [data-prop^="slot-"]')].map((b) => {
    const value = b.closest(".terrain-prop-value"), buttons = [...value.querySelectorAll(":scope > button")];
    return { slot: b.dataset.prop, filled: buttons.length > 1, gap: Math.round(value.getBoundingClientRect().right - buttons.at(-1).getBoundingClientRect().right) };
  })`);
  if (!slotEnds.some((s) => s.filled) || !slotEnds.some((s) => !s.filled)) fail(`the Paladin's slots aren't filled and empty both (control): ${lit(slotEnds)}`);
  else if (slotEnds.some((s) => Math.abs(s.gap) > 1)) fail(`the inventory slots' buttons don't end at the row's edge: ${lit(slotEnds)}`);
  // One undo takes the item back, and only that.
  await undo();
  await k.save();
  h = unit("Hpal");
  if (h.inventory.length || h.strength !== 30) fail(`one undo after the item: ${lit([h.inventory, h.strength])}`);
  // A value out of range is refused whole: nothing changes, and the next undo is the strength's again, back to what
  // unchecking Default gave it (the Paladin's at level 3: 22 + 2 × 2.7).
  await typeInto("hp", "150");
  await k.save();
  if (unit("Hpal").hp !== 40) fail(`hit points 150 % were taken: ${unit("Hpal").hp}`);
  if (Number(await value("hp")) !== 40) fail(`after the refusal the box shows ${await value("hp")}, not the hit points`);
  await k.clearToasts();
  await undo();
  await k.save();
  if (unit("Hpal").strength !== 27 || unit("Hpal").hp !== 40) fail(`the undo after a refused value: ${lit([unit("Hpal").strength, unit("Hpal").hp])}`);
  await undo();
  await k.save();
  if (unit("Hpal").strength !== 0) fail(`two undos: the attributes aren't the default again (${unit("Hpal").strength})`);

  // A gold mine has gold and no hit points; a waygate a destination and a colour.
  await select({ id: "ngol", x: 768, y: 0 });
  if (await shown("hp")) fail("the gold mine shows hit points (the World Editor doesn't: it's invulnerable)");
  await typeInto("gold", "9000");
  await select({ id: "nwgt", x: 0, y: 768 });
  await choose("waygate", "0");
  await choose("color", "3");
  await k.save();
  if (unit("ngol").gold !== 9000) fail(`the gold mine's gold: ${unit("ngol").gold}`);
  if (unit("nwgt").waygate !== 0 || unit("nwgt").color !== 3) fail(`the waygate: ${lit([unit("nwgt").waygate, unit("nwgt").color])}`);
  // Drawn as the World Editor draws them: the waygate in its own colour (Allow Custom Team Color), a footman given a
  // knight's skin as the knight.
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__propsGroup?.dispose();
    window.__propsGroup = s.registerToolGroup({ id: "smoke-props", title: "smoke-props", order: 998, create: (ed) => { window.__propsEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  const drawn = (id) => page.evaluate(`window.__propsEd?.drawnUnits().find((u) => u.id === ${lit(id)}) ?? null`);
  try {
    await until("the waygate drawn in its colour", async () => (await drawn("nwgt"))?.team === 3, 20000)
      .catch(async (e) => { throw new Error(`${e.message}: ${lit(await drawn("nwgt"))}`); });
  } catch (e) { fail(e.message); }
  await select({ id: "hfoo", x: 768, y: 768 });
  if (!(await shown("skin"))) fail("the footman has no Skin");
  else {
    await k.hands.click(at("skin"));
    await until("the unit browser", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 20000);
    await k.hands.click("input.picker-search");
    await k.hands.type("hkni");
    const knightRow = `[...document.querySelectorAll(".picker-rows > .picker-row")].find((r) => r.querySelector("code")?.textContent === "hkni")`;
    await until("the knight in the browser", () => page.evaluate(`!!${knightRow}`), 10000).catch((e) => fail(e.message));
    await page.evaluate(`${knightRow}?.setAttribute("data-smoke-pick", "")`);
    await k.hands.click('[data-smoke-pick]');
    await redrawn();
    await k.save();
    if (unit("hfoo").skinId !== "hkni") fail(`the footman's skin: ${unit("hfoo").skinId}`);
    await until("the footman drawn as a knight", async () => /knight/i.test((await drawn("hfoo"))?.model ?? ""), 20000)
      .catch(async (e) => fail(`${e.message}: ${lit(await drawn("hfoo"))}`));
    await k.clearToasts();
    // The × at the row's end: WebKitGTK's overlay scrollbar of the side view lay over it and took the click.
    const hit = await page.evaluate(`(() => { const b = document.querySelector(${lit(at("skin-own"))}); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e === b || b.contains(e) ? "" : String(e?.tagName) + "." + String(e?.className) + " at x " + Math.round(r.x); })()`);
    if (hit) fail(`the skin's × is covered by ${hit}`);
    // At the side view's width the Skin row is one line: the name cut with an ellipsis (whole in its tooltip), Choose…
    // on one line, the × of a normal size in the row's middle.
    const skinRow = await rowLayout("skin-own");
    if (skinRow.rowHeight > 30 || skinRow.chooseHeight > 28 || skinRow.buttonHeight < 20 || Math.abs(skinRow.buttonMid - skinRow.rowMid) > 2 || !/hkni/.test(skinRow.nameText) || skinRow.nameTitle !== skinRow.nameText)
      fail(`the Skin row in a side view ${skinRow.sideWidth} px wide: ${lit(skinRow)}`);
    await k.hands.click(at("skin-own"));
    await redrawn();
    await k.save();
    if (unit("hfoo").skinId !== "hfoo") fail(`the footman's skin back to its own: ${unit("hfoo").skinId} (${await shown("skin-own") ? "the button is there" : "no button"}; ${await k.toasts()})`);
  }
  // The Random Unit tab: its own table shown; by level instead, written without the table; one undo puts the table
  // back without a level.
  await select({ id: "uDNR", x: -768, y: 768 });
  if (await value("random-by") !== "table" || Number(await value("random-chance-0")) !== 60) fail(`the random unit's choice shows ${await value("random-by")}, ${await value("random-chance-0")}`);
  // Each line of the table on one line at the side view's width: the chance box takes three digits and the spinner
  // (it was 34 px, "60" showed as "6"), the × of a normal size in the row's middle, not up at its corner.
  for (const i of [0, 1]) {
    const line = await rowLayout(`random-remove-${i}`);
    if (line.inputWidth < 56 || line.rowHeight > 30 || line.buttonHeight < 20 || line.buttonWidth < 20 || Math.abs(line.buttonMid - line.rowMid) > 2)
      fail(`the random unit's line ${i} in a side view ${line.sideWidth} px wide: ${lit(line)}`);
  }
  await choose("random-by", "level");
  await choose("random-level", "3");
  await k.save();
  let r = unit("uDNR");
  if (r.randomType !== 0 || r.randomLevel !== "030000" || "randomUnits" in r) fail(`the random unit by level 3: ${lit(r)}`);
  await undo();
  await undo();
  await k.save();
  r = unit("uDNR");
  if (r.randomType !== 2 || JSON.stringify(r.randomUnits) !== JSON.stringify(table) || "randomLevel" in r || "randomClass" in r) fail(`two undos back to the table: ${lit(r)}`);

  // A destructable's life, in war3map.doo.
  await select({ id: "LTlt", x: -768, y: 0 });
  await typeInto("life", "30");
  await k.save();
  const tree = k.doodads().find((d) => d.id === "LTlt");
  if (tree?.life !== 30) fail(`the tree's life: ${tree?.life}`);
  // Its Skin (only where the doo version stores one): another type's look, drawn as that, one undo back, byte-exact
  // while unchanged.
  if (!tree || !("skinId" in tree)) fail(`the placed tree has no skinId, so the Skin row can't be tried: ${lit(tree)}`);
  else {
    if (!(await shown("skin"))) fail("the destructable has no Skin row");
    else {
      const drawnTree = () => page.evaluate(`window.__propsEd?.drawnUnits("doodads").find((u) => Math.round(u.x) === -768 && Math.round(u.y) === 0)?.model ?? ""`);
      const before = await drawnTree();
      await k.hands.click(at("skin"));
      await until("the destructable browser", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 20000);
      await k.hands.click("input.picker-search");
      await k.hands.type("LTe1");
      const row = `[...document.querySelectorAll(".picker-rows > .picker-row")].find((r) => r.querySelector("code")?.textContent === "LTe1")`;
      await until("the other destructable in the browser", () => page.evaluate(`!!${row}`), 10000).catch((e) => fail(e.message));
      await page.evaluate(`${row}?.setAttribute("data-smoke-pick", "")`);
      await k.hands.click("[data-smoke-pick]");
      await redrawn();
      await k.save();
      if (k.doodads().find((d) => d.id === "LTlt")?.skinId !== "LTe1") fail(`the tree's skin: ${k.doodads().find((d) => d.id === "LTlt")?.skinId}`);
      await until("the tree drawn with the other skin", async () => { const m = await drawnTree(); return m !== "" && m !== before; }, 20000)
        .catch(async (e) => fail(`${e.message}: ${before} -> ${await drawnTree()}`));
      await undo();
      await k.save();
      if (k.doodads().find((d) => d.id === "LTlt")?.skinId !== "LTlt") fail("one undo didn't put the tree's skin back");
    }
  }

  // A footman's Defend placed switched on (the World Editor's Active box): a level-0 entry with autocast 1, and one undo
  // takes it off again. The Paladin's skills have no box (its inventory can't be switched on).
  await select({ id: "hfoo", x: 768, y: 768 });
  if (!(await shown("active-Adef"))) fail("the footman's Defend has no Active box");
  else {
    await k.hands.click(at("active-Adef"));
    await redrawn();
    await k.save();
    if (JSON.stringify(unit("hfoo").abilities) !== JSON.stringify([{ id: "Adef", autocast: 1, level: 0 }])) fail(`the footman's Defend switched on: ${lit(unit("hfoo").abilities)}`);
    if (!(await page.evaluate(`document.querySelector(${lit(at("active-Adef"))})?.checked`))) fail("the Active box isn't ticked after the change");
    await undo();
    await k.save();
    if (unit("hfoo").abilities.length) fail(`one undo didn't take Defend's Active off: ${lit(unit("hfoo").abilities)}`);
  }
  await select({ id: "Hpal", x: 0, y: 0 });
  if (await page.evaluate(`!!document.querySelector('.terrain-props [data-prop^="active-"]')`)) fail("the Paladin shows an Active box");

  // Everything at once (Ctrl+A): only what they all have, the drops; own sets, then the map's table, each one step.
  await k.focusMap();
  await k.hands.key("a", "KeyA", 65, 2);
  await until("the properties of the selection", () => page.evaluate(`/objects/.test(document.querySelector(".terrain-props legend")?.textContent ?? "")`), 20000);
  if (await shown("hp") || await shown("gold")) fail("several objects of different kinds show fields not all of them have");
  await choose("drops-mode", "custom");
  await choose("drops-mode", "table");
  await k.save();
  const dropping = () => [...k.units().filter((u) => u.id !== "sloc"), ...k.doodads()];
  if (!dropping().every((o) => o.itemTable === 3 && o.itemSets.length === 0)) fail(`drops from the map's table: ${lit(dropping().map((o) => [o.id, o.itemTable, o.itemSets]))}`);
  await undo();
  await k.save();
  if (!dropping().every((o) => o.itemTable === -1 && JSON.stringify(o.itemSets) === "[[]]")) fail(`one undo back to own (empty) sets: ${lit(dropping().map((o) => [o.id, o.itemTable, o.itemSets]))}`);
  if (unit("sloc") && JSON.stringify(unit("sloc").itemSets) !== "[]") fail("the start location took drops");

  // The same through the AI tool set_object_properties: what the panel offers, with its checks, all or nothing.
  const indexOf = (id) => k.units().findIndex((u) => u.id === id);
  const paladin = { index: indexOf("Hpal"), id: "Hpal" }, footman = { index: indexOf("hfoo"), id: "hfoo" };
  await k.tool("set_object_properties", { kind: "units", items: [paladin], properties: { level: 4, skills: { AHhb: 2, AHds: 1 }, hp: 60, inventory: [{ slot: 3, item: "ankh" }], active: {} } })
    .catch((e) => fail(`set_object_properties on the Paladin: ${e.message}`));
  h = unit("Hpal");
  if (h.level !== 4 || h.hp !== 60 || JSON.stringify(h.abilities) !== JSON.stringify([{ id: "AHhb", autocast: 0, level: 2 }, { id: "AHds", autocast: 0, level: 1 }]) || JSON.stringify(h.inventory) !== JSON.stringify([{ slot: 2, id: "ankh" }])) {
    fail(`set_object_properties on the Paladin wrote ${lit([h.level, h.hp, h.abilities, h.inventory])}`);
  }
  const unitsBefore = hash(join(k.root, "map", "war3mapUnits.doo.json"));
  const refusals = [
    [[footman], { gold: 5 }, /hfoo has no gold/],
    [[paladin, footman], { level: 2 }, /Nothing was changed.*hfoo has no level/],
    [[paladin], { level: 5, hp: 0 }, /hp: Hit points go from 1 to 100/],
    [[footman], { active: { Ahea: true } }, /isn't one of this unit's abilities/],
    [[footman], { random: { level: 1 } }, /hfoo has no random/],
    [[paladin], { skin: "kni" }, /skin: A skin is an object id of four characters/],
  ];
  for (const [items, properties, why] of refusals) {
    const r = await k.tool("set_object_properties", { kind: "units", items, properties }).then(() => "accepted", (e) => e.message);
    if (!why.test(r)) fail(`set_object_properties ${lit(properties)}: ${r}`);
  }
  if (hash(join(k.root, "map", "war3mapUnits.doo.json")) !== unitsBefore) fail("a refused set_object_properties changed war3mapUnits.doo");
  await k.verify(fail);
  } finally {
    await page.evaluate(`window.__propsGroup?.dispose(); delete window.__propsGroup; delete window.__propsEd;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    // This check views a gold mine and a tree with the game's tables read: kept, they'd leave gameReadsOnce's scene
    // nothing to read from the game (its control). The game's files are forgotten, as after a patch.
    await page.evaluate(`w3Workbench.game.reload()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Map Properties › Techtree & Tables: a random group's positions get random objects by level from their Random… choice
 *  (a level 3 creep, the World Editor's "YYU3"; a permanent level 2 item, "YiI2"), an item table's item a random item, and
 *  the per-player grid makes an object available again to player 1. Saved: war3map.w3i holds the ids, the script picks
 *  them (ChooseRandomCreep), the packed map verifies, and Map Properties opened again shows them by the editor's names. */
async function techtreeRandomLevels(page, found) {
  try {
  const fail = (what) => found.push(`techtree random levels: ${what}`);
  const k = await heightKit(page, "TechRandom");
  const W3I = "map/war3map.w3i.json";
  const GROUP = "[data-group=\"0\"] tbody tr:nth-child(1)";
  const cell = (position) => `${GROUP} td:nth-child(${position + 2})`;
  const ITEM = "[data-anchor=\"item-table-0\"] .techtree-row";
  const GRID_CELL = ".techtree-grid-techs tr[data-object=\"hkni\"] td[data-player=\"0\"] input";
  const has = (sel) => page.evaluate(`!!document.querySelector(${lit(sel)})`);
  const text = (sel) => page.evaluate(`document.querySelector(${lit(sel)})?.textContent ?? null`);
  const value = (sel) => page.evaluate(`document.querySelector(${lit(sel)})?.value ?? null`);
  const choose = (sel, v) => page.evaluate(`(() => { const s = document.querySelector(${lit(sel)}); if (!s || ![...s.options].some((o) => o.value === ${lit(v)})) return false;
    s.value = ${lit(v)}; s.dispatchEvent(new Event("change")); return true; })()`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(W3I)})`);
  const open = async () => {
    await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "techtree")`);
    await until("Map Properties' random group", () => has(`${cell(0)} select.techtree-random`), 20000);
  };
  try {
    const info = k.read("war3map.w3i.json");
    if (!Array.isArray(info.itemTables)) return fail(`a new map's war3map.w3i has no item tables: ${Object.keys(info).join(", ")}`);
    info.unitTables = [{ number: 0, name: "Smoke Random", positions: [0, 2], lines: [{ chance: 100, ids: ["hfoo", "ratc"] }] },
      { number: 1, name: "Smoke Chances", positions: [0], lines: [30, 14, 14, 14, 14, 14].map((chance) => ({ chance, ids: ["hfoo"] })) }];
    info.itemTables = [{ number: 0, name: "Smoke Table", sets: [[{ chance: 100, id: "ratf" }],
      [1, 1, 1, 97].map((chance, i) => ({ chance, id: ["ratc", "rat6", "rat9", "ckng"][i] }))] }];
    info.techs = [{ players: 1, id: "hkni" }];
    info.upgrades = [{ players: 1, id: "Rhme", level: 0, availability: 2 }];
    await page.evaluate(`w3.workspace.writeText(${lit(W3I)}, ${lit(JSON.stringify(info, null, 2))})`);
    await settled(page);
    await open();

    // A unit position offers the creeps by level, an item position and the item table the items by class and level.
    if (!(await choose(`${cell(0)} select.techtree-random`, "YYU3"))) fail("the unit position's Random… has no level 3 creep");
    if (!(await choose(`${cell(1)} select.techtree-random`, "YiI2"))) fail("the item position's Random… has no permanent level 2 item");
    if (await choose(`${cell(0)} select.techtree-random`, "YiI2")) fail("the unit position's Random… offers items");
    if (!(await choose(`${ITEM} select.techtree-random`, "YkI1"))) fail("the item table's Random… has no power-up level 1 item");
    if ((await value(`${cell(0)} input.techtree-id`)) !== "YYU3") fail(`the unit position's id box says ${await value(`${cell(0)} input.techtree-id`)}`);
    const label = await text(`${cell(0)} .techtree-name`);
    if (label !== "Random Level 3 Neutral Hostile Unit") fail(`the unit position is named ${lit(label)}`);
    if ((await value(`${cell(0)} select.techtree-random`)) !== "") fail("the Random… choice didn't go back to its title");
    // With Choose Item's equipment type and tag the item's id is the one the World Editor saved for that choice
    // (level 2 Permanent, Head, Droppable); with both "any" again it is the plain one.
    const filter = async (equipment, tag) => (await choose(`${cell(1)} [data-prop="random-equipment"]`, equipment)) && (await choose(`${cell(1)} [data-prop="random-tag"]`, tag));
    if (await has(`${cell(0)} [data-prop="random-equipment"]`)) fail("the unit position offers an equipment type");
    if (!(await filter("1", "1"))) fail("the item position has no equipment type Head and tag Droppable");
    await choose(`${cell(1)} select.techtree-random`, "YiI2");
    if ((await value(`${cell(1)} input.techtree-id`)) !== "0x5a45490a") fail(`level 2 Permanent, Head, Droppable is ${await value(`${cell(1)} input.techtree-id`)}, the editor saves 0x5a45490a`);
    const filtered = await text(`${cell(1)} .techtree-name`);
    if (filtered !== "Random Level 2 Permanent Item (Head, Droppable)") fail(`the filtered item is named ${lit(filtered)}`);
    // The two lists are the item's own: changed back to "any", the item in the cell is the plain one again, and a
    // typed filtered id shows its limits in them.
    await filter("-1", "-1");
    if ((await value(`${cell(1)} input.techtree-id`)) !== "YiI2") fail(`with any equipment type and tag again the item is ${await value(`${cell(1)} input.techtree-id`)}`);
    await page.evaluate(`(() => { const i = document.querySelector(${lit(`${cell(1)} input.techtree-id`)}); i.value = "0x5a6a490c"; i.dispatchEvent(new Event("change")); })()`);
    const shown = [await value(`${cell(1)} [data-prop="random-equipment"]`), await value(`${cell(1)} [data-prop="random-tag"]`)].join(",");
    if (shown !== "2,7") fail(`a Chest, Shop item's lists show ${shown}`);
    await filter("-1", "-1");
    if ((await value(`${cell(1)} input.techtree-id`)) !== "YiI2") fail("the Chest, Shop item didn't become the plain one");
    // At 900 px (#app narrowed) the row's name label wraps or is cut with an ellipsis and a tooltip: never silently clipped by the pane.
    await page.evaluate(`document.getElementById("app").style.width = "900px"`);
    try {
      await page.evaluate(`new Promise((r) => { const t = setTimeout(r, 1000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); })`);
      const m = await page.evaluate(`(() => { const row = document.querySelector(${lit(`${cell(0)} .techtree-object`)}), l = row.querySelector(".techtree-name");
        // The group's own box scrolls sideways when its cells are wider than the pane (boxOverflow); the label is judged against the pane.
        const box = row.closest(".techtree-table");
        let p = box.parentElement; while (p && !/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) p = p.parentElement;
        const lr = l.getBoundingClientRect(), pr = (p ?? document.documentElement).getBoundingClientRect();
        return { right: lr.right, paneRight: pr.right, cut: l.scrollWidth > l.clientWidth, title: l.title, text: l.textContent, w: lr.width,
          boxOverflow: box.scrollWidth > box.clientWidth + 1 ? getComputedStyle(box).overflowX : "fits" }; })()`);
      if (m.boxOverflow !== "fits" && !/^(auto|scroll)$/.test(m.boxOverflow)) fail(`at 900 px the random group's cells run past its box, which doesn't scroll (overflow-x ${m.boxOverflow}): the Random… row is cut off`);
      if (m.w < 1 || (m.boxOverflow === "fits" && m.right > m.paneRight + 0.5 && !(m.cut && m.title === m.text))) fail(`at 900 px the random row's name label ends at ${m.right}, past its pane's ${m.paneRight}, and is not cut with a tooltip: ${lit(m)}`);
    } finally { await page.evaluate(`document.getElementById("app").style.width = ""`); }
    if (!(await dirty())) fail("choosing a random object didn't mark Map Properties changed");

    // Chances (we-drive 2026-11-25, lib/chances.ts): one that takes the total past 100 scales the other lines down as the
    // World Editor rounds them (30, 14 × 5 with 33 typed: 13, 13, 13, 14, 14), the boxes and the total follow in place, as
    // one undo step; a lower one leaves the others; an item's 0 is refused (the editor's item box starts at 1).
    const GROUP1 = "[data-group=\"1\"]";
    const groupChances = () => page.evaluate(`[...document.querySelectorAll(${lit(`${GROUP1} tbody input.techtree-num`)})].map((e) => e.value).join(",")`);
    const setBoxes = `([...document.querySelectorAll(${lit("[data-anchor=\"item-table-0\"] .techtree-set")})][1]?.querySelectorAll("input.techtree-num") ?? [])`;
    const setChances = () => page.evaluate(`[...${setBoxes}].map((e) => e.value).join(",")`);
    const typeChance = (sel, v) => page.evaluate(`(() => { const e = ${sel}; if (!e) return false; e.value = ${lit(v)}; e.dispatchEvent(new Event("change")); return true; })()`);
    const groupBox = (row) => `document.querySelectorAll(${lit(`${GROUP1} tbody input.techtree-num`)})[${row}]`;
    const groupTotal = () => page.evaluate(`(() => { const t = document.querySelector(${lit(`${GROUP1} .techtree-total`)}); return t ? t.textContent + (t.classList.contains("techtree-warn") ? " warn" : "") : null; })()`);
    if ((await groupChances()) !== "30,14,14,14,14,14") fail(`the chance group shows ${await groupChances()}`);
    if (!(await typeChance(groupBox(0), "33"))) fail("no chance box in the second group");
    if ((await groupChances()) !== "33,13,13,13,14,14") fail(`33 typed into 30, 14 × 5 gave ${await groupChances()}, not the editor's 33, 13, 13, 13, 14, 14`);
    if ((await groupTotal()) !== "total 100%") fail(`the total after the scaling says ${await groupTotal()}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the chances undone", async () => (await groupChances()) === "30,14,14,14,14,14", 5000).catch(async () => fail(`one undo after the scaled chance shows ${await groupChances()}`));
    if ((await value(`${cell(0)} input.techtree-id`)) !== "YYU3") fail("the undo of the chance took back the random choice before it too");
    await typeChance(groupBox(0), "33");
    await typeChance(groupBox(1), "5");
    if ((await groupChances()) !== "33,5,13,13,14,14") fail(`a lower chance moved the others: ${await groupChances()}`);
    if ((await groupTotal()) !== "total 92% warn") fail(`the total after a lower chance says ${await groupTotal()}`);
    if ((await setChances()) !== "1,1,1,97") fail(`the item set shows ${await setChances()}`);
    await typeChance(`${setBoxes}[3]`, "99");
    if ((await setChances()) !== "0,0,1,99") fail(`99 typed into an item of 1, 1, 1, 97 gave ${await setChances()}, not the editor's 0, 0, 1, 99`);
    await typeChance(`${setBoxes}[2]`, "0");
    if (!(await page.evaluate(`${setBoxes}[2]?.classList.contains("invalid") ?? false`))) fail("an item's chance of 0 wasn't refused");
    // Add item…: the new item enters at 100 and the set's others scale down (0,0,1,99 -> 0,0,0,0,100); one undo takes it back.
    const addItem = `[...document.querySelectorAll(${lit("[data-anchor=\"item-table-0\"] .techtree-set")})][1]?.querySelector(":scope > button")`;
    if (!(await page.evaluate(`!!(${addItem})`))) fail("the second item set has no Add item button");
    else {
      await page.evaluate(`(${addItem}).click()`);
      await until("the item picker", () => has(".picker-rows > .picker-row"), 30000).catch(() => fail("Add item… opened no picker"));
      await page.evaluate(`document.querySelector(".picker-rows > .picker-row")?.click()`);
      await until("the item added", async () => (await setChances()).split(",").length === 5, 5000).catch(() => {});
      if ((await setChances()) !== "0,0,0,0,100") fail(`Add item… on 0, 0, 1, 99 gave ${await setChances()}, not the editor's 0, 0, 0, 0, 100`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await until("the add undone", async () => (await setChances()) === "0,0,1,99", 5000).catch(async () => fail(`one undo after Add item… shows ${await setChances()}`));
    }

    // The per-player grid: the knight, unavailable to player 1, ticked available again.
    await k.hands.click("[data-switch=\"techs\"] .techtree-view-grid");
    await until("the techtree grid", () => has(GRID_CELL), 10000).catch(() => fail("Per player didn't show the techtree grid"));
    if (await page.evaluate(`document.querySelector(${lit(GRID_CELL)})?.checked !== false`)) fail("the grid shows the knight available to player 1");
    await k.hands.click(GRID_CELL);
    await until("the cell ticked", () => page.evaluate(`document.querySelector(${lit(GRID_CELL)})?.checked === true`), 5000).catch(() => fail("the click didn't tick the grid's cell"));

    // The upgrades grid scrolls inside its own box instead of widening the pane; an upgrade is one line with its name as tooltip.
    await k.hands.click("[data-switch=\"upgrades\"] .techtree-view-grid");
    await until("the upgrades grid", () => has(".techtree-grid-upgrades tbody tr"), 10000).catch(() => fail("Per player didn't show the upgrades grid"));
    const fit = await page.evaluate(`(() => {
      const box = document.querySelector(".techtree-grid-upgrades").closest(".techtree-grid-scroll");
      if (!box) return "the upgrades grid isn't in a scrolling box";
      const label = document.querySelector(".techtree-grid-upgrades .techtree-grid-object");
      let p = box.parentElement; while (p && p.scrollWidth <= p.clientWidth + 1 && p !== document.body) p = p.parentElement;
      if (p && p !== document.body) return "the pane scrolls sideways: " + p.className + " " + p.scrollWidth + " > " + p.clientWidth;
      if (getComputedStyle(box).overflowX !== "auto") return "the box doesn't scroll";
      if (label.getBoundingClientRect().height > 1.6 * parseFloat(getComputedStyle(label).lineHeight || "20")) return "the upgrade's name wraps";
      if (!label.title) return "the upgrade's name has no tooltip";
      return "";
    })()`);
    if (fit) fail(fit);

    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    await until("Map Properties saved", async () => !(await dirty()), 20000).catch(() => fail("Map Properties is unsaved after its save"));
    const saved = k.read("war3map.w3i.json");
    if (JSON.stringify(saved.unitTables?.[0]?.lines?.[0]?.ids) !== JSON.stringify(["YYU3", "YiI2"])) fail(`the saved group's ids: ${lit(saved.unitTables?.[0]?.lines)}`);
    if (saved.itemTables?.[0]?.sets?.[0]?.[0]?.id !== "YkI1") fail(`the saved item table: ${lit(saved.itemTables)}`);
    if (JSON.stringify(saved.unitTables?.[1]?.lines?.map((l) => l.chance)) !== "[33,5,13,13,14,14]") fail(`the saved chances of the second group: ${lit(saved.unitTables?.[1]?.lines)}`);
    if (JSON.stringify(saved.itemTables?.[0]?.sets?.[1]?.map((x) => x.chance)) !== "[0,0,1,99]") fail(`the saved chances of the item set: ${lit(saved.itemTables?.[0]?.sets?.[1])}`);
    if (JSON.stringify(saved.techs) !== "[]") fail(`the saved techtree after the knight was made available to player 1: ${lit(saved.techs)}`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    const script = readFileSync(scriptOnDisk(k.root), "utf8");
    for (const line of ["set gg_rg_000[0] = ChooseRandomCreep( 3 )", "ITEM_TYPE_PERMANENT, 2", "ITEM_TYPE_POWERUP, 1"]) {
      if (!script.includes(line)) fail(`war3map.j has no "${line}"`);
    }
    await k.verify(fail);

    // Opened again: the ids and their names, the grid with no unavailable object left.
    await page.evaluate(`w3.editors.closeAll()`);
    await until("Map Properties closed", async () => !(await has(".map-info")), 10000);
    await open();
    if ((await value(`${cell(0)} input.techtree-id`)) !== "YYU3" || (await value(`${cell(1)} input.techtree-id`)) !== "YiI2") fail("Map Properties opened again doesn't show the saved random ids");
    const names = [await text(`${cell(0)} .techtree-name`), await text(`${cell(1)} .techtree-name`), await text(`${ITEM} .techtree-name`)];
    if (JSON.stringify(names) !== JSON.stringify(["Random Level 3 Neutral Hostile Unit", "Random Level 2 Permanent Item", "Random Level 1 Power Up Item"])) fail(`the names opened again: ${lit(names)}`);
    if (await has(".techtree-grid-techs tbody tr")) fail("the grid still lists an object after it was made available to every player");
    if (await dirty()) fail("opening Map Properties again marked it changed");
    // The list again for the checks after this one.
    await k.hands.click("[data-switch=\"techs\"] .techtree-view-list");
    await until("the techtree list", async () => !(await has(".techtree-grid-techs")), 5000).catch(() => fail("List didn't bring the list back"));
    if (await dirty()) fail("switching the view marked Map Properties changed");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Object Editor's list shows the name and the Editor Suffix with a space between, as the World Editor's does: a custom unit with its own suffix (kept as a TRIGSTR with colour
 *  codes), a modified standard ability with the game's, and the filter box matches the suffix. */
async function objectListSuffix(page, found) {
  const fail = (what) => found.push(`object list suffix: ${what}`);
  try {
    const k = await heightKit(page, "ObjListSuffix");
    const wtsFile = join(k.root, "map", "war3map.wts");
    const wts = readFileSync(wtsFile, "utf8"), eol = wts.includes("\r\n") ? "\r\n" : "\n";
    await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(`${wts.replace(/(\r?\n)*$/, "")}${eol}${eol}STRING 8${eol}{${eol}|cffff0000Smoke|r suffix${eol}}${eol}`)})`);
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "Suffixed" }, { field: "unsf", value: "TRIGSTR_008" }] });
    const plain = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: plain, changes: [{ field: "unam", value: "Plain" }] });
    await k.tool("set_object_fields", { kind: "abilities", id: "ANfb", changes: [{ field: "atp1", level: 1, value: "Changed tip" }] });
    const ed = `[...document.querySelectorAll(".object-editor")].find((d) => d.offsetParent !== null)`;
    const rowText = (id) => page.evaluate(`[...(${ed}?.querySelectorAll(".obj-item") ?? [])].find((x) => x.querySelector("code")?.textContent === ${lit(id)})?.querySelector("span")?.textContent ?? null`);
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the custom unit's row", async () => (await rowText(unit)) !== null, 30000);
    const search = (text) => page.evaluate(`(() => { const s = ${ed}.querySelector(".obj-search"); s.value = ${lit(text)}; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    await search(""); // opening one object filters the list to it
    await until("the game data", async () => (await rowText(plain)) === "Plain", 30000);
    if ((await rowText(unit)) !== "Suffixed Smoke suffix") fail(`the custom unit shows ${lit(await rowText(unit))}`);
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3a", "ANfb")`);
    await until("the standard ability's row", async () => (await rowText("ANfb")) !== null, 30000);
    const std = await rowText("ANfb");
    if (!/^Firebolt \(Neutral Hostile\)$/.test(std ?? "")) fail(`the modified standard ability shows ${lit(std)}`);
    // Control: a text that matches nothing takes the row away, so the row seen next is the filter's doing.
    await search("zzz no such object");
    if (!(await soon(async () => (await rowText("ANfb")) === null))) fail("the search box doesn't filter the list (control)");
    await search("neutral hostile");
    if (!(await soon(async () => (await rowText("ANfb")) !== null))) fail("the filter doesn't find the suffix");
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The Object Editor watches the raw Skin file it reads (war3mapSkin.w3u, when the project holds no .json one): a hooked
 *  raw write of it reopens the editor with the new name. Control: the same write that skips the hook (the Tauri invoke
 *  itself) leaves the editor, its DOM node and its name alone. */
async function objectEditorRawSkin(page, found) {
  const fail = (what) => found.push(`object editor raw skin: ${what}`);
  const k = await heightKit(page, "OeRawSkin");
  try {
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Raw Skin Main" })).id;
    await k.save();
    const skin = (name) => JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: unit, mods: [{ field: "unam", type: "string", value: name }] }] });
    const write = (name, hooked) => page.evaluate(`(async () => {
      const args = { root: w3.workspace.project().root, path: "map/war3mapSkin.w3u", text: ${lit(skin(name))} };
      if (${hooked}) await w3.backend.invoke("codec_write", args); else await window.__TAURI_INTERNALS__.invoke("codec_write", args);
    })()`);
    // The project holds the raw Skin file alone (the editor reads the .json one when there is one).
    rmSync(join(k.root, "map", "war3mapSkin.w3u.json"), { force: true });
    await write("Raw Skin One", true);
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    const ed = `[...document.querySelectorAll(".object-editor")].find((d) => d.offsetParent !== null)`;
    const rowText = () => page.evaluate(`[...(${ed}?.querySelectorAll(".obj-item") ?? [])].find((x) => x.querySelector("code")?.textContent === ${lit(unit)})?.querySelector("span")?.textContent ?? null`);
    await until("the unit with the raw Skin name", async () => (await rowText()) === "Raw Skin One", 30000).catch(async () => fail(`the editor shows ${lit(await rowText())}`));
    await page.evaluate(`window.__oeNode = ${ed}`);
    const same = () => page.evaluate(`window.__oeNode === ${ed}`);
    // The live watcher (watcher.rs) would take the unhooked write as an outside change and reload the editor, rightly:
    // it is off for the control, so what's left is the hook alone.
    await page.evaluate(`window.__TAURI_INTERNALS__.invoke("project_unwatch")`);
    try {
      await write("Raw Skin Hidden", false);
      await new Promise((r) => setTimeout(r, 2500));
      if (!(await same()) || (await rowText()) !== "Raw Skin One") fail("a write that skips the hook changed the editor (control)");
    } finally {
      await page.evaluate(`window.__TAURI_INTERNALS__.invoke("project_watch", { root: w3.workspace.project().root })`);
    }
    await write("Raw Skin Two", true);
    await until("the reopened editor", async () => !(await same()) && (await rowText()) === "Raw Skin Two", 20000)
      .catch(async () => fail(`a hooked raw Skin write didn't reopen the editor (same node ${await same()}, name ${lit(await rowText())})`));
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Object Editor's pickers list standard units as "Name - Editor Suffix" (the game's suffix, read from its profile
 *  table: nmr3 is a Mercenary Camp "(Lordaeron Winter)"), for "Edit standard…" and "New … based on…", and the search
 *  box finds a row by its suffix word. */
async function objectPickerSuffix(page, found) {
  const fail = (what) => found.push(`object picker suffix: ${what}`);
  try {
    const k = await heightKit(page, "ObjPickerSuffix");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the object list", () => page.evaluate(`!!document.querySelector("input.obj-search")`), 30000);
    const rowName = (id) => page.evaluate(`[...document.querySelectorAll(".picker-rows > .picker-row")].find((r) => r.querySelector("code")?.textContent === ${lit(id)})?.querySelector(".picker-name")?.textContent ?? null`);
    const shownIds = () => page.evaluate(`[...document.querySelectorAll(".picker-rows > .picker-row code")].map((c) => c.textContent)`);
    for (const label of ["Edit standard…", "+ New"]) {
      const clicked = await page.evaluate(`(() => { const b = [...document.querySelectorAll(".obj-toolbar-buttons button")].find((x) => x.textContent === ${lit(label)}); b?.click(); return !!b; })()`);
      if (!clicked) { fail(`no "${label}" button`); continue; }
      await until("the picker", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 20`), 30000);
      await k.hands.click("input.picker-search");
      await k.hands.type("lordaeron winter");
      await soon(async () => (await rowName("nmr3")) !== null, 5000);
      const name = await rowName("nmr3");
      // The value is the one the game's table holds (NeutralUnitStrings.txt, [nmr3]: " (Lordaeron Winter)").
      if (name !== "Mercenary Camp (Lordaeron Winter)") fail(`${label}: nmr3 shows ${lit(name)}`);
      const ids = await shownIds();
      if (!ids.includes("nmr3") || ids.includes("hfoo")) fail(`${label}: "lordaeron winter" finds ${lit(ids.slice(0, 8))}`);
      await page.evaluate(`document.querySelector(".picker-search").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await until("the picker closed", () => page.evaluate(`!document.querySelector(".picker-rows")`), 5000);
    }
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** "+ New" offers the map's custom objects beside the game's: a new unit based on a custom Footman is a copy of it
 *  (the Footman underneath, the same hit points) under an id of its own. */
async function objectNewFromCustom(page, found) {
  const fail = (what) => found.push(`new object from a custom one: ${what}`);
  try {
    const k = await heightKit(page, "ObjNewFromCustom");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "Gate Guard" }, { field: "uhpm", value: 777 }] });
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the object list", () => page.evaluate(`!!document.querySelector("input.obj-search")`), 30000);
    await page.evaluate(`[...document.querySelectorAll(".obj-toolbar-buttons button")].find((x) => x.textContent === "+ New").click()`);
    await until("the picker", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 20`), 30000);
    await k.hands.click("input.picker-search");
    await k.hands.type("gate guard");
    const row = `[...document.querySelectorAll(".picker-rows > .picker-row")].find((r) => r.querySelector("code")?.textContent === ${lit(unit)})`;
    if (!(await soon(() => page.evaluate(`!!${row}`), 5000))) return fail(`the browser doesn't list the custom unit ${unit}`);
    await page.evaluate(`${row}.click()`);
    await until("the picker closed", () => page.evaluate(`!document.querySelector(".picker-rows")`), 5000);
    // The id is looked for among the other kinds of object first: the new unit comes a moment after the browser closed.
    const shown = () => page.evaluate(`(document.querySelector(".obj-detail")?.textContent ?? "").match(/(\\w{4}) \\(based on/)?.[1] ?? null`);
    if (!(await soon(async () => { const id = await shown(); return id !== null && id !== unit; }, 15000))) return fail(`the editor shows ${lit(await shown())} after choosing ${unit}, not a new unit`);
    await k.save();
    const units = ["war3map.w3u.json", "war3mapSkin.w3u.json"].flatMap((n) => { try { return k.read(n).custom; } catch { return []; } });
    const made = units.filter((o) => o.id !== unit);
    const hp = (o) => (o.mods ?? o.sets?.flatMap((x) => x.mods) ?? []).find((m) => m.field === "uhpm")?.value;
    if (!made.length) return fail(`no second unit was saved (${lit(units.map((o) => o.id))})`);
    if (!made.some((o) => o.base === "hfoo" && hp(o) === 777)) fail(`the new unit isn't a copy: ${lit(made.map((o) => [o.id, o.base, hp(o)]))}`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The preview under a tooltip shows the colour, the line break and a field reference of another object (an ability's
 *  cooldown) as the game does, follows typing without a save, and keeps an unknown reference as written, marked. */
async function objectTooltipPreview(page, found) {
  const fail = (what) => found.push(`tooltip preview: ${what}`);
  try {
    const k = await heightKit(page, "ObjTooltip");
    const ability = JSON.parse(await k.tool("create_object", { kind: "abilities", base: "AHhb" })).id;
    await k.tool("set_object_fields", { kind: "abilities", id: ability, changes: [{ field: "acdn", level: 1, value: 12.5 }, { field: "Hhb1", level: 1, value: 0.25 }] });
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    const text = `|cffFF0303Heal|r <${ability},Cool1> s|nSlow <${ability},DataA1,%>% <${ability},Nope1>`;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "utip", value: text }] });
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    const cell = ".obj-table .obj-value-cell";
    await until("the unit's fields", () => page.evaluate(`!!document.querySelector("input.obj-field-search") && document.querySelectorAll(${lit(cell)}).length >= 1`), 30000);
    await retype(k.hands, "input.obj-field-search", "utip");
    const box = `[...document.querySelectorAll(".obj-table tr")].find((r) => r.querySelector("code")?.textContent === "utip")?.querySelector("input:not(.color-tools-picker)")`;
    await until("the utip field", () => page.evaluate(`!!${box}`), 5000);
    // The lines of the preview as text, the colours of its first line's runs and the runs marked as unresolved.
    const read = () => page.evaluate(`(() => { const p = ${box}.closest(".color-tools").querySelector(".color-tools-preview"); if (!p || p.hidden) return null;
      const lines = [[]]; for (const n of p.childNodes) { if (n.nodeName === "BR") lines.push([]); else lines.at(-1).push(n); }
      return { lines: lines.map((l) => l.map((n) => n.textContent).join("")), colors: lines[0].map((n) => n.style.color), marked: [...p.querySelectorAll(".tooltip-unresolved")].map((n) => n.textContent) }; })()`);
    const want = ["Heal 12.5 s", `Slow 25% <${ability},Nope1>`];
    let got = null;
    // The ability's value comes a moment after the editor opened (its kind's tables are read in the background).
    await soon(async () => { got = await read(); return !!got && got.lines[0] === want[0]; }, 15000);
    if (!got) return fail("no preview under the tooltip");
    if (JSON.stringify(got.lines) !== JSON.stringify(want)) fail(`the preview shows ${lit(got.lines)}, not ${lit(want)}`);
    if (got.colors[0] !== "rgb(255, 3, 3)" || got.colors.slice(1).some((c) => c !== "rgb(255, 255, 255)")) fail(`the colours of the first line: ${lit(got.colors)}`);
    if (JSON.stringify(got.marked) !== JSON.stringify([`<${ability},Nope1>`])) fail(`marked as unresolved: ${lit(got.marked)}`);
    // Typing changes it without a save or a change event: a reference to the cooldown as a percentage.
    await page.evaluate(`(() => { const e = ${box}; e.focus(); e.setSelectionRange(e.value.length, e.value.length); })()`);
    await k.hands.type(` <${ability},Cool1,%>`);
    if (!(await soon(async () => ((await read())?.lines[1] ?? "").endsWith(" 1250"), 5000))) fail(`after typing the second line is ${lit((await read())?.lines[1])}, not ending in 1250`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The command card of a unit in the Object Editor: two custom abilities put on one position with one hotkey show both
 *  marks (and the card's tooltip of a button), a click on a button opens that ability, a changed position there takes
 *  the position mark off the card of the unit without a reload. */
async function commandCard(page, found) {
  const fail = (what) => found.push(`command card: ${what}`);
  const k = await heightKit(page, "CommandCard");
  try {
    // A map with no ability or upgrade file of its own (the new map): the game's objects still give their buttons.
    for (const [id, button] of [["hfoo", "ability:Adef"], ["hbar", "upgrade:Rhde"]]) {
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(id)})`);
      if (!(await soon(() => page.evaluate(`!!document.querySelector('.obj-card-btn[data-button=${JSON.stringify(button)}]')`), 30000)))
        fail(`${id}'s card on a map without ability and upgrade files has no ${button}: ${lit(await page.evaluate(`[...document.querySelectorAll(".obj-card-btn")].map((b) => b.dataset.button)`))}`);
      // Where the game's data puts it (Buttonpos=0,2 for Defend; the X is the pair's first number, not the pair).
      if (id === "hfoo") {
        const pos = await page.evaluate(`document.querySelector('.obj-card-btn[data-button="ability:Adef"]')?.dataset.pos ?? null`);
        if (pos !== "0,2") fail(`the Footman's Defend stands at ${lit(pos)}, not 0,2`);
      }
    }
    await page.evaluate(`w3.editors.closeAll()`);
    const make = async (name) => {
      const id = JSON.parse(await k.tool("create_object", { kind: "abilities", base: "AHhb" })).id;
      await k.tool("set_object_fields", { kind: "abilities", id, changes: [{ field: "anam", value: name }, { field: "abpx", value: 1 }, { field: "abpy", value: 1 }, { field: "ahky", value: "Q" }, { field: "atp1", level: 1, value: `|cffFF0303${name}|r (Q)` }] });
      return id;
    };
    const first = await make("Card One"), second = await make("Card Two");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "Card Unit" }, { field: "uabi", value: `Aatk,Amov,${first},${second}` }] });
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);
    const card = (js) => page.evaluate(`(() => { const g = document.querySelector(".obj-card-grid"); return ${js}; })()`);
    const kinds = () => card(`[...document.querySelectorAll(".obj-card-findings [data-finding]")].map((l) => l.dataset.finding).sort()`);
    const open = (kind, id) => page.evaluate(`void w3.commands.execute("w3.objectEditor.open", ${lit(kind)}, ${lit(id)})`);
    await open("w3u", unit);
    if (!(await soon(async () => (await kinds())?.length > 0, 30000))) return fail(`no findings on the card of a unit with two abilities on one position: ${lit(await kinds())}`);
    const got = await kinds();
    if (JSON.stringify(got) !== JSON.stringify(["clash", "hotkey"])) fail(`the findings are ${lit(got)}, not clash and hotkey`);
    const at = (x, y) => card(`g.querySelector('[data-pos="${x},${y}"]')?.dataset.ref ?? null`);
    const standard = await card(`[...g.querySelectorAll(".obj-card-btn")].filter((b) => b.dataset.ref === "").map((b) => b.dataset.pos).sort().join(" ")`);
    if (standard !== "0,0 0,1 1,0 2,0 3,0") fail(`the standard buttons stand at ${lit(standard)}`);
    if ((await at(1, 1)) !== `w3a:${first}`) fail(`the button at 1,1 is ${lit(await at(1, 1))}, not the first ability's (the game shows one of the two)`);
    const marked = await card(`g.querySelector('[data-pos="1,1"]').className.includes("problem-clash")`);
    if (!marked) fail("the shown button has no clash mark");
    // The tooltip of the button under the mouse: its name line with the colour code drawn, the hotkey.
    await page.evaluate(`document.querySelector('.obj-card-btn[data-pos="1,1"]').dispatchEvent(new MouseEvent("mouseenter"))`);
    const tip = await page.evaluate(`(() => { const t = document.querySelector(".obj-card-tip"); return { name: t.querySelector(".obj-card-tip-name")?.textContent, color: t.querySelector(".obj-card-tip-name span")?.style.color, meta: t.querySelector(".obj-card-tip-meta")?.textContent }; })()`);
    if (tip.name !== "Card One (Q)" || tip.color !== "rgb(255, 3, 3)" || !/Hotkey: Q/.test(tip.meta ?? "")) fail(`the tooltip is ${lit(tip)}`);
    // A click opens the ability in its editor, where its position is changed (as typed).
    await page.evaluate(`document.querySelector('.obj-card-btn[data-pos="1,1"]').click()`);
    const row = (field) => `[...document.querySelectorAll(".obj-table tr")].find((r) => r.querySelector("td code")?.textContent === ${lit(field)})?.querySelector("input")`;
    if (!(await soon(async () => (await page.evaluate(`w3.editors.activePath()`)) === "map/war3map.w3a.json" && (await page.evaluate(`!!(${row("abpx")})`)), 30000))) return fail(`the click didn't open the ability: ${lit(await page.evaluate(`w3.editors.activePath()`))}`);
    if (!(await soon(() => page.evaluate(`[...document.querySelectorAll(".obj-detail-header code")].find((c) => c.offsetParent)?.textContent.startsWith(${lit(first)})`), 15000))) fail(`the ability editor shows ${lit(await page.evaluate(`[...document.querySelectorAll(".obj-detail-header")].find((c) => c.offsetParent)?.textContent`))}, not ${first}`);
    await page.evaluate(`(() => { const i = ${row("abpx")}; i.focus(); i.value = "2"; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await open("w3u", unit);
    if (!(await soon(async () => JSON.stringify(await kinds()) === JSON.stringify(["hotkey"]), 30000))) fail(`after the position change the findings are ${lit(await kinds())}, not just the hotkey`);
    if ((await at(2, 1)) !== `w3a:${first}` || (await at(1, 1)) !== `w3a:${second}`) fail(`after the change the buttons are ${lit([await at(2, 1), await at(1, 1)])}`);
  } finally {
    await page.evaluate(`w3.editors.saveAll()`).catch(() => {});
    await settled(page).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Balance Table: a custom unit with set hit points and damage has a row with the numbers worked out from its fields,
 *  a header click sorts, and a click on the row opens the unit in the Object Editor. */
async function balanceTable(page, found) {
  const fail = (what) => found.push(`balance table: ${what}`);
  try {
    const k = await heightKit(page, "BalanceTable");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    const other = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    // 100 + 2d4 damage (average 105) over a cooldown of 2 s: 52.5 a second; 500 hit points; armour 4: 500 * 1.24 = 620.
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "Balance Probe" }, { field: "uhpm", value: 500 }, { field: "ua1b", value: 100 }, { field: "ua1d", value: 2 }, { field: "ua1s", value: 4 }, { field: "ua1c", value: 2 }, { field: "udef", value: 4 }, { field: "ugol", value: 100 }, { field: "ulum", value: 20 }] });
    await k.tool("set_object_fields", { kind: "units", id: other, changes: [{ field: "unam", value: "Balance Weakling" }, { field: "uhpm", value: 50 }] });
    await k.save();
    // A custom hero (base Paladin) at level 1: strength 20 gives 100 + 20 * 25 = 600 hit points, agility 10 gives armour 2 + 10 * 0.3 - 2 = 3,
    // damage 7 + 20 (strength is the primary attribute) over a cooldown of 2 / 1.2 s: 16.2 a second. At level 5 (30 strength, 16 agility):
    // 850 hit points, armour 4.8, 37 * 1.32 / 2 = 24.42 a second. The constants are the game's (25, 0.3, -2, 0.02, 1.0), the mini map has no own.
    const hero = JSON.parse(await k.tool("create_object", { kind: "units", base: "Hpal" })).id;
    const set = await k.tool("set_object_fields", { kind: "units", id: hero, changes: [{ field: "unam", value: "Balance Hero" }, { field: "ustr", value: 20 }, { field: "ustp", value: 2.5 }, { field: "uagi", value: 10 }, { field: "uagp", value: 1.5 }, { field: "uint", value: 15 }, { field: "uinp", value: 1 }, { field: "uhpm", value: 100 }, { field: "udef", value: 2 }, { field: "ua1b", value: 0 }, { field: "ua1d", value: 2 }, { field: "ua1s", value: 6 }, { field: "ua1c", value: 2 }] });
    if (!/^Changed/.test(String(set))) fail(`setting the hero's fields: ${lit(set)}`);
    await k.save();
    await page.evaluate(`void w3.commands.execute("w3.balanceTable.open")`);
    const cells = (id) => page.evaluate(`[...(document.querySelector('.bal-row[data-id="${id}"]')?.children ?? [])].map((c) => c.textContent)`);
    if (!(await soon(async () => (await cells(unit)).length > 0, 30000))) return fail(`no row for ${unit}`);
    const heads = await page.evaluate(`[...document.querySelectorAll(".bal-table thead th")].map((c) => c.textContent.replace(/ [▲▼]$/, ""))`);
    const at = (name) => heads.indexOf(name);
    const row = await cells(unit);
    const want = { "Name": "Balance Probe", "DPS 1": "52.5", "Hit points": "500", "Armour": "4", "HP vs armour": "620", "Gold": "100", "Lumber": "20", "Cost": "120" };
    for (const [col, value] of Object.entries(want)) if (at(col) < 0 || row[at(col)] !== value) fail(`${col} is ${lit(row[at(col)])}, not ${value}`);
    if (row[at("DPS 2")] !== "–") fail(`DPS 2 is ${lit(row[at("DPS 2")])} for a unit with one attack`);
    // 120 / 52.5 = 2.29 a point of DPS; 120 / 620 * 100 = 19.35 per 100 hit points.
    if (row[at("Cost / DPS")] !== "2.29" || row[at("Cost / 100 HP")] !== "19.35") fail(`cost per DPS ${lit(row[at("Cost / DPS")])}, per 100 HP ${lit(row[at("Cost / 100 HP")])}`);
    const heroWant = (hp, armor, dps) => ({ "Hit points": hp, "Armour": armor, "DPS 1": dps });
    const heroCheck = async (level, want) => {
      let got = {};
      const ok = await soon(async () => { const r = await cells(hero); got = Object.fromEntries(Object.keys(want).map((col) => [col, r[at(col)]])); return r.length > 0 && JSON.stringify(got) === JSON.stringify(want) && (r[at("Name")] ?? "").includes(`Hero L${level}`); }, 15000);
      if (!ok) fail(`hero at level ${level}: ${lit(got)}, not ${lit(want)}`);
    };
    await heroCheck(1, heroWant("600", "3", "16.2"));
    await page.evaluate(`(() => { const e = document.querySelector("input.bal-level"); e.value = "5"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await heroCheck(5, heroWant("850", "4.8", "24.4"));
    await page.evaluate(`(() => { const e = document.querySelector("input.bal-level"); e.value = "1"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    // Sorting: a number column's first click puts the largest first (▼), a second click turns it round.
    const ids = () => page.evaluate(`[...document.querySelectorAll(".bal-row")].map((r) => r.dataset.id)`);
    const click = (key) => page.evaluate(`document.querySelector('.bal-sort[data-sort="${key}"]').click()`);
    await click("hp");
    if (!(await soon(async () => { const l = await ids(); return l.indexOf(unit) >= 0 && l.indexOf(unit) < l.indexOf(other) && (await page.evaluate(`!!document.querySelector('.bal-sort[data-sort="hp"]').textContent.includes("▼")`)); }, 5000))) fail(`sorted by hit points (first click) lists ${lit(await ids())}`);
    await click("hp");
    if (!(await soon(async () => { const l = await ids(); return l.indexOf(other) >= 0 && l.indexOf(other) < l.indexOf(unit); }, 5000))) fail(`sorted by hit points (second click) lists ${lit(await ids())}`);
    // A change made with no Object Editor open (an AI tool, another program) reaches the open table.
    await k.tool("set_object_fields", { kind: "units", id: other, changes: [{ field: "uhpm", value: 61 }] });
    if (!(await soon(async () => (await cells(other))[at("Hit points")] === "61", 15000))) fail(`after a tool changed ${other}'s hit points to 61 the open table shows ${lit((await cells(other))[at("Hit points")])}`);
    // A click on the row opens the unit in the Object Editor.
    await page.evaluate(`document.querySelector('.bal-row[data-id="${unit}"]').click()`);
    if (!(await soon(() => page.evaluate(`!!document.querySelector("input.obj-search") && (document.querySelector(".obj-detail")?.textContent ?? "").includes(${lit(unit)})`), 30000))) fail(`the click on ${unit} didn't show it in the Object Editor`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The tech tree: a custom building training a custom unit that requires a custom upgrade, shown as a graph (nodes, edge
 *  kinds, a layer per requirement depth, the custom marks, an orphan, a missing requirement), following an edit of the
 *  requirement, a double-click opening the object in the Object Editor. */
async function techTree(page, found) {
  const fail = (what) => found.push(`tech tree: ${what}`);
  try {
    const k = await heightKit(page, "TechTree");
    const make = async (kind, base, fields) => {
      const id = JSON.parse(await k.tool("create_object", { kind, base })).id;
      await k.tool("set_object_fields", { kind, id, changes: fields });
      return id;
    };
    const rax = await make("units", "hbar", [{ field: "unam", value: "Tree Barracks" }]);
    const unit = await make("units", "hfoo", [{ field: "unam", value: "Tree Footman" }, { field: "ugol", value: 120 }]);
    const up = await make("upgrades", "Rhme", [{ field: "gnam", value: "Tree Upgrade" }]);
    await k.tool("set_object_fields", { kind: "units", id: rax, changes: [{ field: "utra", value: unit }, { field: "ures", value: up }, { field: "uupt", value: "hbar" }] });
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "ureq", value: up }, { field: "urqa", value: "1" }] });
    await k.save();
    const graph = () => page.evaluate(`(() => ({
      nodes: [...document.querySelectorAll(".tt-node")].map((n) => ({ id: n.dataset.id, kind: n.dataset.kind, custom: n.dataset.custom, layer: Number(n.dataset.layer), problem: n.classList.contains("problem"), box: n.getBoundingClientRect().toJSON() })),
      edges: [...document.querySelectorAll(".tt-edge")].map((e) => e.dataset.from + ">" + e.dataset.to + ":" + e.dataset.kind),
      findings: [...document.querySelectorAll(".tt-finding")].map((f) => f.dataset.kind + ": " + f.textContent),
      legend: [...document.querySelectorAll(".tt-legend")].map((l) => l.dataset.kind),
    }))()`);
    await page.evaluate(`void w3.commands.execute("w3.techTree.show", { kind: "custom" })`);
    let g = { nodes: [], edges: [], findings: [], legend: [] };
    const has = (edge) => g.edges.includes(edge);
    const node = (id) => g.nodes.find((n) => n.id === id);
    if (!(await soon(async () => { g = await graph(); return has(`${rax}>${unit}:trains`); }, 30000))) return fail(`no trains edge in ${lit(g)}`);
    for (const e of [`${rax}>${up}:researches`, `${up}>${unit}:requires`, `${rax}>hbar:upgrades`]) if (!has(e)) fail(`no edge ${e} in ${lit(g.edges)}`);
    if (node(unit)?.custom !== "1" || node("hbar")?.custom !== "0") fail(`custom marks: ${lit([node(unit), node("hbar")])}`);
    if (!(node(rax)?.layer < node(unit)?.layer && node(up)?.layer < node(unit)?.layer)) fail(`layers: building ${node(rax)?.layer}, upgrade ${node(up)?.layer}, unit ${node(unit)?.layer}`);
    const overlap = g.nodes.some((a) => g.nodes.some((b) => a !== b && a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1));
    if (overlap) fail("two nodes overlap");
    if (g.legend.length !== 11) fail(`legend: ${lit(g.legend)}`);
    if (!g.findings.some((f) => f.startsWith("orphan") && f.includes(rax))) fail(`no orphan finding for the building nothing builds: ${lit(g.findings)}`);
    // The tree of one object: what it needs, transitively.
    await page.evaluate(`void w3.commands.execute("w3.techTree.show", { kind: "object", id: ${lit(unit)} })`);
    if (!(await soon(async () => { g = await graph(); return g.nodes.some((n) => n.id === unit) && g.nodes.length < 8; }, 15000))) fail(`the tree of ${unit}: ${lit(g.nodes.map((n) => n.id))}`);
    for (const id of [rax, up]) if (!node(id)) fail(`the tree of ${unit} lacks what it needs, ${id}`);
    // Edit the requirement: the open graph follows (a missing id first, then a standard building).
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "ureq", value: "Zzzz" }] });
    if (!(await soon(async () => { g = await graph(); return has(`Zzzz>${unit}:requires`) && g.findings.some((f) => f.startsWith("missing")); }, 20000))) fail(`a requirement naming nothing: ${lit(g)}`);
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "ureq", value: "hbar" }] });
    if (!(await soon(async () => { g = await graph(); return has(`hbar>${unit}:requires`) && !has(`${up}>${unit}:requires`) && !g.findings.some((f) => f.startsWith("missing")); }, 20000))) fail(`after the requirement became hbar: ${lit(g.edges)}`);
    // A requirement of the second tier (Requires1): an edge of its own, labelled with the tier.
    const hero = await make("units", "Hpal", [{ field: "unam", value: "Tree Hero" }, { field: "urq1", value: up }]);
    await page.evaluate(`void w3.commands.execute("w3.techTree.show", { kind: "custom" })`);
    const notes = () => page.evaluate(`[...document.querySelectorAll(".tt-edge-level")].map((t) => t.dataset.for + "=" + t.textContent)`);
    let seen = [];
    if (!(await soon(async () => { g = await graph(); seen = await notes(); return has(`${up}>${hero}:requires`) && seen.includes(`${up}>${hero}=tier 2`); }, 30000))) fail(`no "tier 2" requirement of ${up} for ${hero}: ${lit(seen)} ${lit(g.edges)}`);
    // A unit an ability summons is no orphan; another nothing makes still is. With abilities on, the ability's edge shows.
    const summoned = await make("units", "hfoo", [{ field: "unam", value: "Tree Summoned" }]);
    const lonely = await make("units", "hfoo", [{ field: "unam", value: "Tree Lonely" }]);
    const spell = await make("abilities", "AHwe", [{ field: "anam", value: "Tree Summon" }]);
    await k.tool("set_object_fields", { kind: "abilities", id: spell, changes: [{ field: "Hwe1", level: 1, value: summoned }] });
    await page.evaluate(`void w3.commands.execute("w3.techTree.show", { kind: "custom" })`);
    await page.evaluate(`document.querySelector("input.tt-abilities").click()`);
    if (!(await soon(async () => { g = await graph(); return has(`${spell}>${summoned}:summons`); }, 30000))) fail(`no summons edge from ${spell} to ${summoned}: ${lit(g.edges)}`);
    if (g.findings.some((f) => f.startsWith("orphan") && f.includes(summoned))) fail(`the summoned ${summoned} is called an orphan: ${lit(g.findings)}`);
    if (!g.findings.some((f) => f.startsWith("orphan") && f.includes(lonely))) fail(`no orphan finding for ${lonely}: ${lit(g.findings)}`);
    if (!g.legend.includes("summons") || !g.legend.includes("either")) fail(`legend lacks the new kinds: ${lit(g.legend)}`);
    await page.evaluate(`document.querySelector("input.tt-abilities").click()`);
    // A double-click opens the unit in the Object Editor.
    await page.evaluate(`document.querySelector('.tt-node[data-id="${unit}"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
    if (!(await soon(() => page.evaluate(`!!document.querySelector("input.obj-search") && (document.querySelector(".obj-detail")?.textContent ?? "").includes(${lit(unit)})`), 30000))) fail(`the double-click on ${unit} didn't show it in the Object Editor`);
    await k.save();
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The Balance Table's Fight calculator: two custom units ticked in the table are compared in a panel; the numbers are worked
 *  out by hand here (the footman's own large armour type, the game's Normal-against-Large factor 1 and DefenseArmor 0.06), an edit to
 *  one unit's damage reaches the open panel, and an attack that can't target the other says so. The two DPS and EHP columns are switched on. */
async function balanceFight(page, found) {
  const fail = (what) => found.push(`balance fight calculator: ${what}`);
  try {
    const k = await heightKit(page, "BalanceFight");
    const a = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    const b = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    // A: 50 damage (no dice), cooldown 2, 500 hit points, armour 0, 100 gold, 2 food. B: 30 damage, cooldown 1.5, 400 hit points, armour 4.
    const plain = (name, hp, armor, damage, cooldown) => [{ field: "unam", value: name }, { field: "uhpm", value: hp }, { field: "udef", value: armor }, { field: "ua1b", value: damage }, { field: "ua1d", value: 0 }, { field: "ua1s", value: 0 }, { field: "ua1c", value: cooldown }];
    await k.tool("set_object_fields", { kind: "units", id: a, changes: [...plain("Fight A", 500, 0, 50, 2), { field: "ugol", value: 100 }, { field: "ulum", value: 0 }, { field: "ufoo", value: 2 }] });
    await k.tool("set_object_fields", { kind: "units", id: b, changes: plain("Fight B", 400, 4, 30, 1.5) });
    await k.save();
    await page.evaluate(`void w3.commands.execute("w3.balanceTable.open")`);
    const row = (id) => `document.querySelector('.bal-row[data-id="${id}"]')`;
    if (!(await soon(() => page.evaluate(`!!${row(a)} && !!${row(b)}`), 30000))) return fail("no rows for the two units");
    if (await page.evaluate(`!!document.querySelector(".bal-fight")`)) fail("a panel shows with nothing ticked");
    await page.evaluate(`${row(a)}.querySelector("input.bal-pick").click()`);
    await page.evaluate(`${row(b)}.querySelector("input.bal-pick").click()`);
    const dir = (from, to) => `document.querySelector('.bal-dir[data-dir="${from}>${to}"]')`;
    const cell = (from, to, key) => page.evaluate(`${dir(from, to)}?.querySelector('[data-k="${key}"]')?.textContent ?? null`);
    // A hits B: 50 / (1 + 0.06 * 4) = 40.32 a hit, 400 / 40.32 = 9.92: 10 hits, 9 cooldowns of 2 s = 18 s, 20.16 a second, per gold 0.202, per food 10.08.
    const want = (from, to, pairs) => soon(async () => { for (const [key, value] of pairs) if ((await cell(from, to, key)) !== value) return false; return true; }, 15000);
    const show = async (from, to) => JSON.stringify(await Promise.all(["Damage per hit", "Hits to kill", "Time to kill", "Damage per second", "DPS per cost", "DPS per food"].map((key) => cell(from, to, key))));
    const ab = [["Damage per hit", "40.32"], ["Hits to kill", "10"], ["Time to kill", "18 s"], ["Damage per second", "20.16"], ["DPS per cost", "0.202"], ["DPS per food", "10.08"]];
    if (!(await want(a, b, ab))) fail(`A against B shows ${await show(a, b)}`);
    // B hits A: armour 0: 30 a hit, 500 / 30 = 16.67: 17 hits, 16 cooldowns of 1.5 s = 24 s, 20 a second; B costs the footman's own (nothing set here, so its numbers are the game's: not checked).
    const ba = [["Damage per hit", "30"], ["Hits to kill", "17"], ["Time to kill", "24 s"], ["Damage per second", "20"]];
    if (!(await want(b, a, ba))) fail(`B against A shows ${await show(b, a)}`);
    // An edit through the tool (no Object Editor open) reaches the open panel: A's damage 100 gives 80.65 a hit, 5 hits, 8 s, 40.32 a second.
    await k.tool("set_object_fields", { kind: "units", id: a, changes: [{ field: "ua1b", value: 100 }] });
    if (!(await want(a, b, [["Damage per hit", "80.65"], ["Hits to kill", "5"], ["Time to kill", "8 s"], ["Damage per second", "40.32"]]))) fail(`after A's damage was set to 100: ${await show(a, b)}`);
    // Two more columns: the best attack's DPS and the effective hit points against Normal: B 400 * 1.24 = 496 (factor 1), A 500.
    await page.evaluate(`(() => { const e = document.querySelector("input.bal-extra"); e.click(); })()`);
    const heads = () => page.evaluate(`[...document.querySelectorAll(".bal-table thead th")].map((c) => c.textContent.replace(/ [▲▼]$/, ""))`);
    const cells = (id) => page.evaluate(`[...${row(id)}.children].map((c) => c.textContent)`);
    if (!(await soon(async () => (await heads()).includes("DPS") && (await heads()).includes("EHP vs Normal"), 5000))) return fail(`the extra columns' headers: ${lit(await heads())}`);
    const hs = await heads(), ehpAt = hs.indexOf("EHP vs Normal"), dpsAt = hs.indexOf("DPS");
    const rb = await cells(b), ra = await cells(a);
    if (rb[ehpAt] !== "496" || rb[dpsAt] !== "20" || ra[ehpAt] !== "500" || ra[dpsAt] !== "50") fail(`extra columns: B ${lit([rb[dpsAt], rb[ehpAt]])}, A ${lit([ra[dpsAt], ra[ehpAt]])}, not 20 / 496 and 50 / 500`);
    // A's attack no longer may target ground units: the panel says it can't attack, B's direction stays.
    await k.tool("set_object_fields", { kind: "units", id: a, changes: [{ field: "ua1g", value: "air" }] });
    if (!(await soon(() => page.evaluate(`/can't attack/.test(${dir(a, b)}?.textContent ?? "")`), 15000))) fail(`with A's attack on air targets only: ${lit(await page.evaluate(`${dir(a, b)}?.textContent ?? null`))}`);
    if ((await cell(b, a, "Hits to kill")) !== "17") fail(`B against A changed to ${lit(await cell(b, a, "Hits to kill"))} when A's targets changed`);
    // A third tick replaces the first: only two stay compared.
    const third = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.save();
    if (!(await soon(() => page.evaluate(`!!${row(third)}`), 15000))) return fail("no row for a third unit");
    await page.evaluate(`${row(third)}.querySelector("input.bal-pick").click()`);
    if (!(await soon(() => page.evaluate(`document.querySelectorAll(".bal-pick:checked").length === 2 && !${row(a)}.querySelector(".bal-pick").checked`), 5000))) fail("a third tick didn't replace the first");
    await k.save();
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The colour tools under the Object Editor's text fields: on a name kept in war3map.wts (the TRIGSTR id stays, the table
 *  holds the tags) and on a plain tooltip (the object file holds them); the workbench undo takes each colour back. */
async function objectEditorColorTools(page, found) {
  const fail = (what) => found.push(`Object Editor colour tools: ${what}`);
  try {
    const k = await heightKit(page, "ObjEdColors");
    const mapDir = join(k.root, "map"), wtsFile = join(mapDir, "war3map.wts");
    const wts = readFileSync(wtsFile, "utf8"), eol = wts.includes("\r\n") ? "\r\n" : "\n";
    await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(`${wts.replace(/(\r?\n)*$/, "")}${eol}${eol}STRING 7${eol}{${eol}Hello world${eol}}${eol}`)})`);
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "TRIGSTR_007" }, { field: "utip", value: "Hello world" }] });
    const strings = () => new Map([...readFileSync(wtsFile, "utf8").matchAll(/STRING (\d+)\r?\n\{\r?\n([^}]*?)\r?\n\}/g)].map((m) => [Number(m[1]), m[2]]));
    const mod = (f) => ["war3map.w3u.json", "war3mapSkin.w3u.json"].map((n) => { try { return k.read(n).custom.find((o) => o.id === unit)?.mods?.find((m) => m.field === f)?.value; } catch { return undefined; } }).find((v) => v !== undefined);
    const cell = ".obj-table .obj-value-cell";
    const input = `${cell} input:not(.color-tools-picker)`;
    const show = async (code) => {
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
      // The tab keeps its field filter: the search box is what shows it has opened.
      await until("the unit's fields", () => page.evaluate(`!!document.querySelector("input.obj-field-search") && document.querySelectorAll(${lit(cell)}).length >= 1`), 30000);
      await retype(k.hands, "input.obj-field-search", code);
      await until(`the ${code} field`, () => page.evaluate(`document.querySelectorAll(${lit(input)}).length === 1`), 5000);
    };
    const value = () => page.evaluate(`document.querySelector(${lit(input)})?.value ?? null`);
    for (const [code, label] of [["unam", "name"], ["utip", "tooltip"]]) {
      await show(code);
      const root = `document.querySelector(${lit(input)}).closest(".color-tools")`;
      if (!(await page.evaluate(`!!${root}`))) { fail(`the ${label} field has no colour tools`); continue; }
      if ((await value()) !== "Hello world") { fail(`the ${label} field shows ${lit(await value())} (control)`); continue; }
      await page.evaluate(`(() => { const e = document.querySelector(${lit(input)}); e.focus(); e.setSelectionRange(6, 11); e.dispatchEvent(new Event("select")); })()`);
      await page.evaluate(`${root}.querySelector('.color-tools-swatch[title^="Player 1:"]').click()`);
      const colored = "Hello |cffFF0303world|r";
      if ((await value()) !== colored) { fail(`the ${label} after the colour: ${lit(await value())}`); continue; }
      await k.save();
      if (code === "unam") {
        if (strings().get(7) !== colored || mod("unam") !== "TRIGSTR_007") fail(`name: string 7 ${lit(strings().get(7))}, the unit's name ${lit(mod("unam"))}`);
      } else if (mod("utip") !== colored) fail(`tooltip stored as ${lit(mod("utip"))}`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      if (!(await soon(async () => (await value()) === "Hello world"))) fail(`undo of the ${label} colour left ${lit(await value())}`);
      await k.save();
      if (code === "unam" ? strings().get(7) !== "Hello world" : mod("utip") !== "Hello world") fail(`the ${label} after undo and save isn't the plain text again`);
      // The Color… button with the mouse: the picker stays open and its colour lands in the field.
      const picked = await colorButtonStaysOpen(page, k.hands, input, (what) => fail(`${label}: ${what}`));
      if (picked !== null && picked !== "|cff12AB34Hello|r world") fail(`the ${label} after the picked colour: ${lit(picked)}`);
      else if (picked !== null) {
        await page.evaluate(`w3.commands.execute("workbench.undo")`);
        if (!(await soon(async () => (await value()) === "Hello world"))) fail(`undo of the picked ${label} colour left ${lit(await value())}`);
      }
    }
    // The preview draws an untagged text in the colour the game uses where it shows it (lib/text/colorcontext.ts): a
    // tooltip and a name white, the description of the info panel gold. Typed without a change event: nothing is saved.
    for (const [code, want] of [["utip", "rgb(255, 255, 255)"], ["unam", "rgb(255, 255, 255)"], ["ides", "rgb(252, 211, 18)"]]) {
      // The filter matches "sides1" too: the box of the row whose code is exactly this one.
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
      await until("the unit's fields", () => page.evaluate(`!!document.querySelector("input.obj-field-search") && document.querySelectorAll(${lit(cell)}).length >= 1`), 30000);
      await retype(k.hands, "input.obj-field-search", code);
      const box = `[...document.querySelectorAll(".obj-table tr")].find((r) => r.querySelector("code")?.textContent === ${lit(code)})?.querySelector(${lit("input:not(.color-tools-picker)")})`;
      await until(`the ${code} field`, () => page.evaluate(`!!${box}`), 5000);
      const got = await page.evaluate(`(() => { const e = ${box}; e.value = "Text|nmore"; e.dispatchEvent(new Event("input", { bubbles: true })); return e.closest(".color-tools").querySelector(".color-tools-preview span")?.style.color ?? null; })()`);
      if (got !== want) fail(`the ${code} preview draws untagged text in ${lit(got)}, not ${want} (the game's colour)`);
    }
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** A unit placed by the AI tools alone has pathing, shadows and the minimap made again: a gold mine gets its minimap icon,
 *  and the record of what they were made from takes in the units' file, so a command-line pack doesn't call them stale. */
async function unitEditRederives(page, found) {
  const fail = (what) => found.push(`unit edit rederives: ${what}`);
  const k = await heightKit(page, "UnitRederive");
  try {
    await k.save();
    await settled(page);
    const derived = join(k.root, "build", "derived", "war3map.mmp.json"), record = join(k.root, "build", "derived-from.json");
    const icons = () => JSON.parse(readDiskFile(derived, "utf8")).icons.length;
    const had = icons(), was = readDiskFile(record, "utf8");
    await k.tool("place_objects", { objects: [{ id: "ngol", x: 1024, y: 1024, player: 28 }], ignoreRoom: true });
    // No save and no other edit after it: the rebuild comes by itself.
    if (!(await soon(async () => icons() === had + 1, 60000))) fail(`the minimap has ${icons()} icons after the gold mine, ${had} before`);
    else if (!(await soon(async () => readDiskFile(record, "utf8") !== was, 60000))) fail("the record of the derived files didn't change");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Object Editor takes another program's change of the object data (a Git pull) into its unsaved edits: at the
 *  window's focus and, unnoticed until then, at a save. Objects it didn't change come in, one changed on both sides
 *  keeps its edit and is marked, Take Theirs drops the edit, and the saved file holds both sides. */
async function objectEditorMerge(page, found) {
  const fail = (what) => found.push(`object editor merge: ${what}`);
  const k = await heightKit(page, "ObjectMerge");
  try {
    const own = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Merge Guard" })).id;
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(own)})`);
    const input = (field) => `[...document.querySelectorAll(".obj-table tr")].find((r) => r.querySelector("td code")?.textContent === ${lit(field)})?.querySelector("input")`;
    await until("the object's fields", () => page.evaluate(`!!(${input("uhpm")})`), 60000);
    const type = (field, value) => page.evaluate(`(() => { const i = ${input(field)}; i.focus(); i.value = ${lit(value)}; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const unsaved = () => page.evaluate(`w3.editors.unsavedPaths().includes("map/war3map.w3u.json")`);
    // Another program: written past the app's own file layer, which would tell the editor at once.
    const outside = async (custom, hp, extra) => {
      const file = k.read("war3map.w3u.json");
      const mine = file.custom.find((o) => o.id === custom);
      const set = (id, value) => { const list = mine.sets ? mine.sets[0].mods : mine.mods; const m = list.find((x) => x.field === id); if (m) m.value = value; else list.push({ field: id, type: "int", value }); };
      set("uhpm", hp);
      if (extra) file.custom.push({ ...structuredClone(mine), id: extra });
      await page.evaluate(`(async () => {
        const root = w3.workspace.project().root, path = "map/war3map.w3u.json";
        const text = await w3.backend.invoke("objects_canonicalize", { name: path, text: ${lit(JSON.stringify(file))} });
        await w3.backend.invoke("fs_write_text", { path: root + "/" + path, text });
      })()`);
    };
    const stored = (id, field) => { const o = k.read("war3map.w3u.json").custom.find((x) => x.id === id); return (o?.sets ? o.sets.flatMap((s) => s.mods) : o?.mods ?? []).find((m) => m.field === field)?.value; };
    const note = () => page.evaluate(`document.querySelector(".obj-conflict-note span")?.textContent ?? null`);
    // At the window's focus.
    await type("uhpm", "999");
    if (!(await unsaved())) return fail("control: typing hit points left the editor saved");
    await outside(own, 111, "h0ZZ");
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
    if (!(await soon(async () => /Changed outside too/.test((await note()) ?? ""), 20000))) return fail(`no mark on the object changed on both sides: ${lit(await note())}, ${lit(await k.toasts())}`);
    if (!(await unsaved())) fail("the merge saved the editor, or dropped the edit");
    if ((await page.evaluate(`(${input("uhpm")})?.value`)) !== "999") fail("the typed hit points are gone from the field");
    if (await page.evaluate(`!!document.querySelector(".editor-conflict")`)) fail("the saved-elsewhere bar came up too");
    // At a save the app hasn't noticed the change before.
    await outside(own, 222, "h0ZY");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (await unsaved()) fail(`the save didn't go through: ${lit(await k.toasts())}`);
    const saved = [stored(own, "uhpm"), stored("h0ZZ", "uhpm"), stored("h0ZY", "uhpm")];
    if (JSON.stringify(saved) !== "[999,111,222]") fail(`saved hit points (mine, pulled, pulled later): ${lit(saved)}`);
    // Take Theirs: their value, as an edit.
    await page.evaluate(`[...document.querySelectorAll(".obj-conflict-note button")].find((b) => b.textContent === "Take Theirs")?.click()`);
    if (!(await soon(async () => (await note()) === null && (await page.evaluate(`(${input("uhpm")})?.value`)) === "222", 10000))) fail(`Take Theirs left ${lit(await page.evaluate(`(${input("uhpm")})?.value`))}, note ${lit(await note())}`);
    await k.save();
    if (stored(own, "uhpm") !== 222) fail(`after Take Theirs the file has ${stored(own, "uhpm")} hit points`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Object Editor, several objects selected whose lists differ: "Add to all…" puts a picked entry at the end of each list
 *  (none twice), "Remove from all…" takes one out of each, each is one undo step, and an art field's Browse… sets the
 *  picked file on all of them. */
async function objectEditorMultiLists(page, found) {
  const fail = (what) => found.push(`object editor multi lists: ${what}`);
  const k = await heightKit(page, "ObjectMultiLists");
  const hands = new Hands(page);
  try {
    const a = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Multi A" })).id;
    const b = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Multi B" })).id;
    await k.tool("set_object_fields", { kind: "units", id: a, changes: [{ field: "uabi", value: "AHhb,AHds" }, { field: "umdl", value: "Units\\Human\\Footman\\Footman" }] });
    await k.tool("set_object_fields", { kind: "units", id: b, changes: [{ field: "uabi", value: "AHds,AHbz" }, { field: "umdl", value: "Units\\Human\\Peasant\\Peasant" }] });
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);
    // What reopens the editor while the check runs (it would drop the multi-selection): told when a step fails.
    await page.evaluate(`(() => { const e = w3Workbench.editors; window.__multiReloads = []; e.reload = (p) => { window.__multiReloads.push([...p]); return Object.getPrototypeOf(e).reload.call(e, p); }; })()`);
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u")`);
    await until("both objects in the list", () => page.evaluate(`/Custom \\(2\\)/.test(document.querySelector(".obj-list")?.textContent ?? "")`), 30000).catch(async (e) => { throw new Error(`${e.message}: ${await page.evaluate(`document.querySelector(".obj-list")?.textContent ?? "no list"`)} ${lit(await k.toasts())}`); });
    // The list shows few rows in the hidden window; Ctrl+A takes the map's own objects, these two.
    await until("the object list", () => page.evaluate(`!!document.querySelector(".obj-item")`), 60000);
    await page.evaluate(`document.querySelector(".obj-item").closest("[tabindex]").dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }))`);
    const row = (code) => `[...document.querySelectorAll(".obj-multi-block tr")].find((r) => r.querySelector("td code")?.textContent === ${lit(code)})`;
    await until("the multi-selection's abilities", () => page.evaluate(`!!(${row("uabi")})`), 30000).catch(async (e) => { throw new Error(`${e.message}: ${await page.evaluate(`(document.querySelector(".obj-multi-ids")?.textContent ?? "no multi header") + " | " + [...document.querySelectorAll(".obj-multi-title")].map((x) => x.textContent).join(";") + " | " + document.querySelector(".obj-item")?.closest("[tabindex]")?.className + " | " + (() => { const l = document.querySelector(".obj-list"); return [l.clientHeight, l.scrollHeight, l.children.length, l.textContent.slice(0, 200)].join("/"); })()`)}`); });
    const button = (code, text) => page.evaluate(`(() => { const r = ${row(code)}; r.scrollIntoView({ block: "center" }); [...r.querySelectorAll("button")].find((x) => x.textContent === ${lit(text)}).click(); })()`);
    // Models and art are kept in the Skin file (see skin.ts), the abilities in the main one.
    const stored = (id, field) => { const o = k.read(field === "umdl" ? "war3mapSkin.w3u.json" : "war3map.w3u.json").custom.find((x) => x.id === id); return (o?.sets ? o.sets.flatMap((s) => s.mods) : o?.mods ?? []).find((m) => m.field === field)?.value; };
    const pickFirst = async (search, files) => {
      const rows = files ? ".picker-browse .picker-row" : ".picker-rows > .picker-row";
      await until("the picker's rows", () => page.evaluate(`document.querySelectorAll(${lit(rows)}).length > 0`), 30000);
      if (search) {
        await page.evaluate(`(() => { const s = document.querySelector(".picker-search"); s.value = ${lit(search)}; s.dispatchEvent(new Event("input")); })()`);
        await until("the search's row", () => page.evaluate(`document.querySelector(${lit(rows)})?.textContent.includes(${lit(search)})`), 10000);
      }
      await hands.click(`${rows}:nth-child(1) ${files ? ".picker-name" : "code"}`);
      if (files) await hands.key("Enter", "Enter", 13);
      await until("the picker closed", () => page.evaluate(`!document.querySelector(".picker-overlay")`), 10000);
    };
    const undo = () => page.evaluate(`w3.commands.execute("workbench.undo")`);
    // Add to all…: AHbz is B's already (not twice), A's gets it at the end.
    await button("uabi", "Add to all…");
    await pickFirst("AHbz");
    await k.save();
    if (stored(a, "uabi") !== "AHhb,AHds,AHbz" || stored(b, "uabi") !== "AHds,AHbz") fail(`Add to all gave ${lit([stored(a, "uabi"), stored(b, "uabi")])}`);
    await undo();
    await k.save();
    if (stored(a, "uabi") !== "AHhb,AHds" || stored(b, "uabi") !== "AHds,AHbz") fail(`one undo left ${lit([stored(a, "uabi"), stored(b, "uabi")])}`);
    // Remove from all…: AHds goes from both, A keeps AHhb, B keeps AHbz.
    await page.evaluate(`(() => { const s = ${row("uabi")}.querySelector("select"); s.value = "AHds"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await k.save();
    if (stored(a, "uabi") !== "AHhb" || stored(b, "uabi") !== "AHbz") fail(`Remove from all gave ${lit([stored(a, "uabi"), stored(b, "uabi")])}`);
    await undo();
    await k.save();
    if (stored(a, "uabi") !== "AHhb,AHds" || stored(b, "uabi") !== "AHds,AHbz") fail(`undo of the removal left ${lit([stored(a, "uabi"), stored(b, "uabi")])}`);
    // Browse… on the model: the picked file is every object's.
    await until("the model field", () => page.evaluate(`!!(${row("umdl")})`), 30000);
    await button("umdl", "Browse…");
    await pickFirst("", true);
    await k.save();
    const [ma, mb] = [stored(a, "umdl"), stored(b, "umdl")];
    if (!ma || ma !== mb || /Footman|Peasant/i.test(String(ma))) fail(`Browse set ${lit([ma, mb])}: ${lit(k.read("war3mapSkin.w3u.json").custom.map((o) => o.sets ?? o.mods))}`);
    await undo();
    await k.save();
    if (!/Footman/i.test(String(stored(a, "umdl"))) || !/Peasant/i.test(String(stored(b, "umdl")))) fail(`one undo of Browse left ${lit([stored(a, "umdl"), stored(b, "umdl")])}`);
  } catch (e) {
    throw new Error(`${e.message}; outside changes during the check: ${await page.evaluate(`JSON.stringify(window.__multiReloads ?? null)`).catch(() => "?")}`);
  } finally {
    await page.evaluate(`delete w3Workbench.editors.reload`).catch(() => {});
    await hands.key("Escape", "Escape", 27).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Item tables for unit drops, reached from where they're used: the unit file's older layout (no item table field) offers
 *  only own sets and says why; with the newer layout and no tables, choosing "Map item table" offers to make one, which
 *  Map Properties makes (one undo step there) and opens for editing, and the footman then drops from it (one undo step in
 *  the terrain editor). "Edit item tables…", "or use a map item table…" and the command Item Tables… open Map Properties
 *  at the item tables. */
async function itemTablesAccess(page, found) {
  try {
  const fail = (what) => found.push(`item tables: ${what}`);
  const k = await heightKit(page, "ItemTables");
  const TXT = "map/war3map.w3e.txt", W3I = "map/war3map.w3i.json";
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 0, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  const at = (prop) => `.terrain-props [data-prop="${prop}"]`;
  const shown = (prop) => page.evaluate(`(() => { const e = document.querySelector(${lit(at(prop))}); return !!e && !e.closest("[hidden]"); })()`);
  const value = (prop) => page.evaluate(`document.querySelector(${lit(at(prop))})?.value ?? null`);
  const options = (prop) => page.evaluate(`[...document.querySelectorAll(${lit(`${at(prop)} option`)})].map((o) => o.value)`);
  const panel = () => until("the properties panel", () => page.evaluate(`!!document.querySelector(${lit(at("drops-mode"))})`), 20000);
  /** The app at rest (the objects drawn again, the panel made anew), then the panel. */
  const redrawn = async () => { await settled(page); await panel(); };
  const choose = async (prop, v) => {
    await page.evaluate(`(() => { const s = document.querySelector(${lit(at(prop))}); s.value = ${lit(v)}; s.dispatchEvent(new Event("change")); })()`);
    await settled(page);
  };
  const active = () => page.evaluate(`w3.editors.activePath()`);
  const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
  const toTerrain = async () => { await page.evaluate(`w3.editors.open(${lit(TXT)})`); await until("the terrain editor in front", async () => (await active()) === TXT, 20000); };
  const footman = () => k.units().find((u) => u.id === "hfoo");
  /** Map Properties in front, at Techtree & Tables, with the item tables (or one of them) scrolled into its view (and,
   *  with `focused`, its first box having the keys). Waited for: the editor comes to the front before the command that
   *  opened it has shown the section, scrolled and focused (Create an item table makes the table after that). */
  const atItemTables = async (how, anchor = "item-tables", focused = false) => {
    await until(`Map Properties in front (${how})`, async () => (await active()) === W3I, 20000).catch((e) => fail(e.message));
    const there = (w) => w.section === "Techtree & Tables" && w.target && w.inView && (!focused || w.focused);
    let where = await whereInMapInfo(anchor);
    await until(`Map Properties at ${anchor} (${how})`, async () => there(where = await whereInMapInfo(anchor)), 10000).catch(() => {});
    if (where.section !== "Techtree & Tables" || !where.target || !where.inView) fail(`${how}: Map Properties isn't at ${anchor} (${lit(where)})`);
    return where;
  };
  const whereInMapInfo = (anchor) => page.evaluate(`(() => {
      const pane = [...document.querySelectorAll(".editor-pane")].find((p) => !p.hidden && p.querySelector(".map-info"));
      const section = pane?.querySelector(".form-nav-item.active")?.textContent ?? null;
      const target = pane ? [...pane.querySelectorAll("[data-anchor]")].find((x) => x.dataset.anchor === ${lit(anchor)}) : null;
      if (!target) return { section, target: false };
      let box = target.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      const r = target.getBoundingClientRect(), v = (box ?? document.documentElement).getBoundingClientRect();
      return { section, target: true, inView: r.top >= v.top - 2 && r.top < v.bottom, focused: target.contains(document.activeElement) };
    })()`);

  // The unit file of a new map: if it has the older layout, "Map item table" isn't offered, and the panel says why.
  await k.tab("Select");
  await k.look(0, 0, { id: "hfoo", x: 0, y: 0 });
  await panel();
  const oldLayout = !("itemTable" in footman());
  if (!oldLayout) console.log("  item tables: a new map already has the newer unit layout, the older-layout assertions are skipped");
  if (oldLayout) {
    if ((await options("drops-mode")).includes("table")) fail("a unit file without item tables offers \"Map item table\"");
    if (!(await shown("drops-hint")) || !/Reign of Chaos/.test(await page.evaluate(`document.querySelector(${lit(at("drops-hint"))})?.textContent ?? ""`))) fail("the older layout doesn't say why only own sets are offered");
  }

  // The newer layout (subversion 11, as unitProperties makes it), and a map without item tables.
  const units = k.read("war3mapUnits.doo.json"), info = k.read("war3map.w3i.json");
  if (!Array.isArray(info.itemTables)) return fail(`a new map's war3map.w3i has no item tables: ${Object.keys(info).join(", ")}`);
  units.subversion = 11;
  units.units = units.units.map((u) => {
    const out = {};
    for (const [key, v] of Object.entries(u)) {
      out[key] = v;
      if (key === "mana" && !("itemTable" in u)) out.itemTable = -1;
      if (key === "level" && !("strength" in u)) Object.assign(out, { strength: 0, agility: 0, intelligence: 0 });
    }
    return out;
  });
  info.itemTables = [];
  await page.evaluate(`w3.editors.closeAll()`);
  for (const [file, doc] of [["war3mapUnits.doo.json", units], ["war3map.w3i.json", info]]) {
    await page.evaluate(`w3.workspace.writeText(${lit(`map/${file}`)}, ${lit(JSON.stringify(doc, null, 2))})`);
  }
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", async () => (await active()) === TXT, 20000);
  await k.tab("Select");
  await k.look(0, 0, { id: "hfoo", x: 0, y: 0 });
  await panel();
  if (await shown("drops-hint")) fail("the newer layout still says only own sets can be given");
  if (!(await options("drops-mode")).includes("table")) return fail("the newer layout doesn't offer \"Map item table\"");

  // No tables yet: choosing one offers to make one, and changes nothing by itself.
  if (await shown("table-offer")) fail("the offer to make an item table shows before \"Map item table\" was chosen");
  await choose("drops-mode", "table");
  if (!(await soon(() => shown("table-offer")))) return fail("choosing \"Map item table\" with no tables doesn't offer to make one");
  if ((await value("drops-mode")) !== "none") fail(`with no table made the drops show ${await value("drops-mode")}`);
  if (await dirty(TXT)) fail("choosing \"Map item table\" with no tables changed the map");
  await k.hands.click(at("create-table"));
  const made = await atItemTables("Create an item table", "item-table-0", true);
  if (!made.focused) fail("the new item table isn't open for editing (its name box hasn't the keys)");
  if (!(await dirty(W3I))) fail("making an item table didn't leave Map Properties changed");
  await until("the footman to drop from the new table", () => dirty(TXT), 10000).catch(() => fail("the footman wasn't given the new table (the terrain editor is unchanged)"));
  // Making it is one undo step in Map Properties: undone, the table goes and nothing is left to save; redone, it's back.
  // (Before saving: a save of the terrain opens Map Properties again, as it does for the start locations it shows.)
  const tableShown = () => page.evaluate(`[...document.querySelectorAll(".map-info [data-anchor]")].some((x) => x.dataset.anchor === "item-table-0")`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  if (!(await soon(async () => !(await tableShown()) && !(await dirty(W3I))))) fail(`one undo in Map Properties after Create: the table ${await tableShown() ? "is still there" : "went"}, the editor ${await dirty(W3I) ? "is" : "isn't"} changed`);
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  if (!(await soon(async () => (await tableShown()) && (await dirty(W3I))))) fail("a redo in Map Properties didn't bring the new table back");
  await k.save();
  const table = k.read("war3map.w3i.json").itemTables;
  if (JSON.stringify(table) !== JSON.stringify([{ number: 0, name: "Item Table", sets: [[]] }])) fail(`the map's item tables after Create: ${lit(table)}`);
  if (footman().itemTable !== 0 || footman().itemSets.length) fail(`the footman after Create: ${lit([footman().itemTable, footman().itemSets])}`);

  // Back in the terrain editor the footman shows the table by name, with the button that edits the tables.
  await toTerrain();
  await panel();
  if (!(await soon(async () => (await value("drops-mode")) === "table" && (await value("drops-table")) === "0"))) fail(`the panel after Create: ${await value("drops-mode")} ${await value("drops-table")}`);
  if (!/Item Table \(#0\)/.test(await page.evaluate(`document.querySelector(${lit(`${at("drops-table")} option:checked`)})?.textContent ?? ""`))) fail("the footman's table isn't shown by its name");
  if (!(await shown("edit-tables"))) fail("no \"Edit item tables…\" next to the map item table");
  else {
    // Map Properties shown at another section first: the button goes to the item tables all the same.
    await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
    await toTerrain();
    await redrawn();
    await k.hands.click(at("edit-tables"));
    // At the table the footman drops from.
    await atItemTables("Edit item tables…", "item-table-0");
  }

  // The command (palette and Scenario menu), from anywhere.
  if (!(await page.evaluate(`w3Workbench.commands.all().some((c) => c.id === "w3.mapInfo.itemTables" && c.title === "Item Tables…")`))) fail("the command palette has no Item Tables…");
  if (await page.evaluate(`w3Workbench.commands.all().some((c) => c.id === "w3.mapInfo.createItemTable")`)) fail("the palette lists the panel's Create an Item Table");
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "players")`);
  await toTerrain();
  const ran = await k.run("w3.mapInfo.itemTables");
  if (ran) fail(`Item Tables…: ${ran}`);
  await atItemTables("Item Tables…");
  // Map Properties' own command takes the section and the place in it; a section it hasn't is refused.
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "forces")`);
  await toTerrain();
  if (await k.run("w3.mapInfo.open", "techtree", "item-tables")) fail("w3.mapInfo.open with a section and anchor failed");
  await atItemTables("w3.mapInfo.open techtree item-tables");
  if (!/no section/.test(await k.run("w3.mapInfo.open", "nonsense") ?? "")) fail("w3.mapInfo.open took a section it hasn't");

  // Own sets: the link to the map's tables.
  await toTerrain();
  await redrawn();
  await choose("drops-mode", "custom");
  await panel();
  if (!(await soon(() => shown("use-map-table")))) fail("own sets show no \"or use a map item table…\"");
  else {
    await toTerrain();
    await k.hands.click(at("use-map-table"));
    await atItemTables("or use a map item table…");
  }

  // Undo in the terrain editor: the table again, then the drops as before Create.
  await toTerrain();
  await redrawn();
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (footman().itemTable !== 0) fail(`one undo after own sets: the footman's table is ${footman().itemTable}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (footman().itemTable !== -1 || footman().itemSets.length) fail(`the undo of the table's choice: ${lit([footman().itemTable, footman().itemSets])}`);
  await k.verify(fail);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Item drops (dropsedit.ts, dropstab.ts), by mouse and keyboard in the hidden window: the Selection panel shows a creep's
 *  drops near the top, in words ("Random item, charged, level 2", never "YjI2"), and Edit drops… opens the Item Drops tab
 *  on it. The tab groups the creeps into camps, shows the map's item table with its contents and who uses it, and edits:
 *  an item added from the item browser and its chance typed (one undo step each, Ctrl+Z in the tab takes one back), one
 *  creep's drops copied to its whole camp (one step), a set added to each refused for a camp that uses a table (nothing
 *  changes), the table given to a whole camp. Each camp shows its level; Ctrl+S in the tab saves the terrain editor; a
 *  table renamed in Map Properties shows renamed in the tab and the Selection panel before it is saved, and Ctrl+S in the
 *  tab then saves that table with the drops changed there. Show selects the
 *  creep in the terrain editor. Everything stays unsaved until saved; the saved units file has the drops, the regenerated war3map.j their drop functions, and the packed map verifies. */
async function itemDrops(page, found) {
  try {
  const fail = (what) => found.push(`item drops: ${what}`);
  const k = await heightKit(page, "ItemDrops");
  const TXT = "map/war3map.w3e.txt", TAB = "w3:item-drops";
  // Camp A (three forest trolls, the first dropping a random charged item of level 2) and camp B (two ogres) far apart.
  await k.tool("place_objects", { objects: [
    { id: "nftt", x: 0, y: 0, player: 25, drops: [{ level: 2, kind: "charged" }] }, { id: "nftt", x: 192, y: 0, player: 25 }, { id: "nftt", x: 0, y: 192, player: 25 },
    { id: "nogr", x: 1280, y: 1280, player: 25 }, { id: "nogr", x: 1472, y: 1280, player: 25 },
  ], ignoreRoom: true });
  await k.save();
  // The newer unit layout (map item tables), a table the first ogre drops from.
  const units = k.read("war3mapUnits.doo.json"), info = k.read("war3map.w3i.json");
  if (!Array.isArray(info.itemTables)) return fail(`a new map's war3map.w3i has no item tables: ${Object.keys(info).join(", ")}`);
  if (units.units.filter((u) => u.player === 24).length !== 5) return fail(`the creeps aren't Neutral Hostile: ${lit(units.units.map((u) => [u.id, u.player]))}`);
  units.subversion = 11;
  units.units = units.units.map((u) => {
    const out = {};
    for (const [key, v] of Object.entries(u)) {
      out[key] = v;
      if (key === "mana" && !("itemTable" in u)) out.itemTable = u.id === "nogr" && u.position[0] === 1280 ? 3 : -1;
      if (key === "level" && !("strength" in u)) Object.assign(out, { strength: 0, agility: 0, intelligence: 0 });
    }
    return out;
  });
  info.itemTables = [{ number: 3, name: "Smoke Loot", sets: [[{ chance: 60, id: "ratf" }, { chance: 40, id: "YjI2" }]] }];
  await page.evaluate(`w3.editors.closeAll()`);
  for (const [file, doc] of [["war3mapUnits.doo.json", units], ["war3map.w3i.json", info]]) {
    await page.evaluate(`w3.workspace.writeText(${lit(`map/${file}`)}, ${lit(JSON.stringify(doc, null, 2))})`);
  }
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", async () => (await page.evaluate(`w3.editors.activePath()`)) === TXT, 20000);
  await k.tab("Select");
  const active = () => page.evaluate(`w3.editors.activePath()`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(TXT)})`);
  const troll = (x, y) => k.units().find((u) => u.id === "nftt" && u.position[0] === x && u.position[1] === y);
  const ogre = (x) => k.units().find((u) => u.id === "nogr" && u.position[0] === x);
  // The game's names in the install's language: the forest troll (trapper) and Claws of Attack.
  const trollName = await gameName(page, "nftt"), clawsName = await gameName(page, "ratf");
  if (!trollName || !clawsName) return fail(`the game data has no names for nftt / ratf (${lit([trollName, clawsName])}); the name checks below would be vacuous`);
  const T = (sel) => `.drops-tab ${sel}`;
  const text = (sel) => page.evaluate(`document.querySelector(${lit(sel)})?.textContent ?? null`);
  const has = (sel) => page.evaluate(`!!document.querySelector(${lit(sel)})`);
  /** The app at rest after an edit: the objects drawn again, the tab and the panel made anew. */
  const redrawn = () => settled(page);
  const unitsHash = () => hash(join(k.root, "map", "war3mapUnits.doo.json"));

  // ---- The Selection panel: the drops block near the top, in words -------------------------------------------------
  await k.look(0, 0, { id: "nftt", x: 0, y: 0 });
  await until("the drops block", () => has(".terrain-drops"), 20000);
  const block = await page.evaluate(`(() => {
    const b = document.querySelector(".terrain-drops"), owner = [...document.querySelectorAll(".terrain-selection .terrain-sel-row")].find((r) => r.textContent.startsWith("Owner"));
    return { text: b.textContent, aboveOwner: !!owner && !!(b.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING), mode: b.querySelector('[data-prop="drops-mode"]').value };
  })()`);
  if (!/Random item, charged, level 2/.test(block.text) || /YjI2/.test(block.text)) fail(`the drops block doesn't name the random item in words: ${block.text}`);
  if (!block.aboveOwner) fail("the drops block isn't above the owner and position (it should be found near the top)");
  if (block.mode !== "custom") fail(`the troll's drops show as ${block.mode}`);
  if (!/Set 1 · drops this · 100%/.test(block.text)) fail(`the set's head: ${block.text}`);
  if (await dirty()) fail("showing the drops made the map changed");

  // ---- Edit drops… opens the tab on the troll ---------------------------------------------------------------------------
  await k.hands.click(".terrain-drops [data-prop=\"edit-drops\"]");
  await until("the Item Drops tab", async () => (await active()) === TAB, 20000).catch(() => fail("Edit drops… didn't open the Item Drops tab"));
  await until("the tab's drops", () => has(T(".drops-pane .drops-editor")), 20000).catch(() => fail("the tab doesn't show the troll's drops"));
  if (!(await text(T("[data-prop=\"pane-title\"]")) ?? "").includes(trollName)) fail(`the tab edits ${await text(T("[data-prop=\"pane-title\"]"))}, not the troll`);
  if (!(await has(T(".drops-obj.on[data-entry=\"nftt@0,0\"]")))) fail("the troll isn't marked in the tab's list");
  const camps = await page.evaluate(`[...document.querySelectorAll(".drops-tab .drops-group")].map((g) => [g.querySelector("strong").textContent, g.querySelectorAll(".drops-obj").length])`);
  if (JSON.stringify(camps) !== JSON.stringify([["Camp 1", 2], ["Camp 2", 3]])) fail(`the camps: ${lit(camps)} (the ogres are north of the trolls)`);
  // Each camp's level: its creeps' levels added up (ogres and forest trolls are level 3), in the game minimap's bands.
  const levels = await page.evaluate(`[...document.querySelectorAll(".drops-tab .drops-group")].map((g) => g.querySelector('[data-prop="camp-level"]')?.textContent ?? null)`);
  if (JSON.stringify(levels) !== JSON.stringify(["Level 6 (weak)", "Level 9 (weak)"])) fail(`the camps' levels: ${lit(levels)}`);
  if (!/2 objects drop items · 1 map item table/.test(await text(T("[data-prop=\"drops-count\"]")) ?? "")) fail(`the count: ${await text(T("[data-prop=\"drops-count\"]"))}`);
  const card = await text(T("[data-table-card=\"3\"]")) ?? "";
  if (!/Smoke Loot/.test(card) || !/used by 1/.test(card) || !card.includes(clawsName) || !/Random item, charged, level 2/.test(card) || !/60%/.test(card)) fail(`the table's card: ${card}`);

  // An item from the item browser, then its chance typed: each one undo step.
  await k.hands.click(T("[data-prop=\"add-item-0\"]"));
  await until("the item browser", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 20000);
  await k.hands.click("input.picker-search");
  await k.hands.type("ankh");
  // The list filtered with the Ankh on the row Enter picks.
  await soon(() => page.evaluate(`document.querySelector(".picker-rows > .picker-row.active code")?.textContent === "ankh"`), 5000);
  await k.hands.key("Enter", "Enter", 13);
  await redrawn();
  if (!(await dirty())) fail("adding an item in the tab didn't mark the terrain changed");
  await retype(k.hands, T("[data-prop=\"chance-0-0\"]"), "70");
  await redrawn();
  await retype(k.hands, T("[data-prop=\"chance-0-1\"]"), "30");
  await redrawn();
  if (!/100%/.test(await text(T("[data-prop=\"total-0\"]")) ?? "")) fail(`the set's total after typing: ${await text(T("[data-prop=\"total-0\"]"))}`);
  // Ctrl+Z in the tab: the last chance only.
  await k.hands.click(T(".drops-pane h3"));
  await k.hands.chord("Ctrl+Z");
  await redrawn();
  // Ctrl+S in the tab saves the terrain editor the drops are in, as Ctrl+S there does; the tab stays in front.
  await k.hands.chord("Ctrl+S");
  await until("the terrain saved from the tab", async () => !(await dirty()), 20000).catch(() => fail("Ctrl+S in the Item Drops tab didn't save the terrain editor"));
  if ((await active()) !== TAB) fail(`after Ctrl+S in the tab, ${await active()} is in front`);
  let sets = troll(0, 0)?.itemSets;
  if (JSON.stringify(sets) !== JSON.stringify([[{ id: "YjI2", chance: 70 }, { id: "ankh", chance: 0 }]])) fail(`after the item, two chances and one Ctrl+Z: ${lit(sets)}`);
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  await redrawn();

  // Copy the troll's drops, paste them to its whole camp: one step.
  await k.hands.click(T("[data-prop=\"copy-drops\"]"));
  await redrawn();
  await k.hands.click(T(".drops-group:nth-child(2) [data-prop=\"edit-group\"]"));
  await redrawn();
  await soon(async () => /3 objects/.test(await text(T("[data-prop=\"pane-title\"]")) ?? ""), 5000);
  if (!/3 objects/.test(await text(T("[data-prop=\"pane-title\"]")) ?? "")) fail(`Edit together on the trolls' camp: ${await text(T("[data-prop=\"pane-title\"]"))}`);
  if (!(await has(T("[data-prop=\"drops-mixed\"]")))) fail("the camp's different drops aren't shown as such");
  await k.hands.click(T("[data-prop=\"paste-drops\"]"));
  await redrawn();
  await k.save();
  const pasted = [[{ id: "YjI2", chance: 70 }, { id: "ankh", chance: 30 }]];
  for (const [x, y] of [[0, 0], [192, 0], [0, 192]]) if (JSON.stringify(troll(x, y)?.itemSets) !== JSON.stringify(pasted)) fail(`the troll at ${x}, ${y} after the paste: ${lit(troll(x, y)?.itemSets)}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (troll(192, 0)?.itemSets.length || troll(0, 192)?.itemSets.length || JSON.stringify(troll(0, 0)?.itemSets) !== JSON.stringify(pasted)) fail(`one undo after the paste: ${lit([troll(0, 0)?.itemSets, troll(192, 0)?.itemSets, troll(0, 192)?.itemSets])}`);

  // A random power-up of level 2 from the picker's own class and level choice (the World Editor's "YkI2"): a set for each
  // of the camp's trolls in one step, and one undo takes it back. Control: no YkI2 before the click.
  if (JSON.stringify([troll(0, 0), troll(192, 0), troll(0, 192)]).includes("YkI2")) fail("a random power-up was in the drops before the picker added it");
  await page.evaluate(`(() => { const s = (p, v) => { const e = document.querySelector('.drops-tab [data-prop="' + p + '"]'); e.value = v; }; s("random-class", "3"); s("random-level", "2"); })()`);
  await k.hands.click(T("[data-prop=\"add-random\"]"));
  await redrawn();
  await k.save();
  const power = [{ id: "YkI2", chance: 100 }];
  for (const [x, y] of [[0, 0], [192, 0], [0, 192]]) {
    const got = troll(x, y)?.itemSets, want = x === 0 && y === 0 ? [...pasted, power] : [power];
    if (JSON.stringify(got) !== JSON.stringify(want)) fail(`the troll at ${x}, ${y} after a random power-up, level 2: ${lit(got)}`);
  }
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (JSON.stringify([troll(0, 0), troll(192, 0), troll(0, 192)]).includes("YkI2") || JSON.stringify(troll(0, 0)?.itemSets) !== JSON.stringify(pasted)) fail(`one undo after the random power-up: ${lit([troll(0, 0)?.itemSets, troll(192, 0)?.itemSets])}`);

  // The same picker with an equipment type and a tag: the id the World Editor saved for level 2 Permanent, Head,
  // Droppable goes into the units file, and one undo takes it back.
  await page.evaluate(`(() => { const s = (p, v) => { const e = document.querySelector('.drops-tab [data-prop="' + p + '"]'); e.value = v; }; s("random-class", "1"); s("random-level", "2"); s("random-equipment", "1"); s("random-tag", "1"); })()`);
  await k.hands.click(T("[data-prop=\"add-random\"]"));
  await redrawn();
  await k.save();
  if (troll(192, 0)?.itemSets.at(-1)?.[0]?.id !== "0x5a45490a") fail(`a random item with an equipment type and a tag: ${lit(troll(192, 0)?.itemSets)}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (JSON.stringify([troll(0, 0), troll(192, 0), troll(0, 192)]).includes("0x5a45490a")) fail("one undo left the filtered random item");

  // The item browser itself lists the random items first, as a group: "Add a set to each…" opens it, a search for a
  // level 2 power-up leaves that entry on top and Enter adds YkI2 to each troll as a set, one undo step.
  await k.hands.click(T("[data-prop=\"add-set-each\"]"));
  await until("the item browser with random items", () => page.evaluate(`document.querySelectorAll(".picker-rows > .picker-row .badge").length > 5`), 20000)
    .catch(() => fail("the item browser has no random item group"));
  const firstRows = await page.evaluate(`[...document.querySelectorAll(".picker-rows > .picker-row")].slice(0, 3).map((r) => [r.querySelector("code").textContent, r.querySelector(".picker-name").textContent])`);
  if (JSON.stringify(firstRows[0]) !== JSON.stringify(["YYI/", "Random Any Level Item"])) fail(`the item browser's first rows: ${lit(firstRows)}`);
  await k.hands.click("input.picker-search");
  await k.hands.type("level 2 power up");
  await soon(() => page.evaluate(`document.querySelector(".picker-rows > .picker-row.active code")?.textContent === "YkI2"`), 5000);
  await k.hands.key("Enter", "Enter", 13);
  await redrawn();
  await k.save();
  for (const [x, y] of [[0, 0], [192, 0], [0, 192]]) {
    const got = troll(x, y)?.itemSets, want = x === 0 && y === 0 ? [...pasted, power] : [power];
    if (JSON.stringify(got) !== JSON.stringify(want)) fail(`the troll at ${x}, ${y} after a random power-up from the item browser: ${lit(got)}`);
  }
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (JSON.stringify([troll(0, 0), troll(192, 0), troll(0, 192)]).includes("YkI2")) fail("one undo after the item browser's random power-up left it in");

  // The ogres' camp: one drops from the table, so a set added to each is refused whole; then all get the table.
  await k.hands.click(T(".drops-group:nth-child(1) [data-prop=\"edit-group\"]"));
  await redrawn();
  const before = unitsHash();
  await page.evaluate(`(() => { window.__picked = w3.services.get("w3.objects").then((s) => { const pick = s.pick; window.__pickRestore = () => { s.pick = pick; }; s.pick = async () => { s.pick = pick; return { kind: "w3t", id: "ratf", name: "Claws" }; }; }); })()`);
  await page.evaluate(`window.__picked`);
  await k.hands.click(T("[data-prop=\"add-set-each\"]"));
  await redrawn();
  await soon(async () => /drop from a map item table/.test(await k.toasts()), 5000);
  if (!/drop from a map item table/.test(await k.toasts())) fail(`adding a set to a camp with a table wasn't refused with the reason: ${await k.toasts()}`);
  await k.clearToasts();
  await k.save();
  if (unitsHash() !== before) fail("the refused set changed the units file");
  const variant = await page.evaluate(`[...document.querySelectorAll(".drops-tab .drops-variant")].findIndex((v) => /Smoke Loot/.test(v.textContent))`);
  if (variant < 0) fail("the ogres' variants don't name the table");
  else {
    await k.hands.click(T(`[data-prop="use-variant-${variant}"]`));
    await redrawn();
    await k.save();
    if (ogre(1280)?.itemTable !== 3 || ogre(1472)?.itemTable !== 3 || ogre(1472)?.itemSets.length) fail(`the ogres after Give this to all: ${lit([ogre(1280), ogre(1472)].map((o) => [o?.itemTable, o?.itemSets]))}`);
    if (!/used by 2/.test(await text(T("[data-table-card=\"3\"]")) ?? "")) fail(`the table's card after: ${await text(T("[data-table-card=\"3\"]"))}`);
  }

  // The table renamed in Map Properties, unsaved: the tab shows the new name at once, and says it's unsaved there.
  const NAME = "[data-anchor=\"item-table-3\"] .techtree-table-head input.form-input";
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "techtree", "item-table-3")`);
  await until("Map Properties' item table", () => has(NAME), 20000);
  await retype(k.hands, NAME, "Ogre Loot");
  if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3i.json")`))) fail("renaming the item table didn't mark Map Properties changed");
  await page.evaluate(`w3.editors.open(${lit(TAB)}, "w3.itemDrops")`);
  await until("the renamed table in the tab", async () => /Ogre Loot/.test(await text(T("[data-table-card=\"3\"]")) ?? ""), 10000)
    .catch(async () => fail(`the tab doesn't show Map Properties' unsaved table name: ${await text(T("[data-table-card=\"3\"]"))}`));
  if (!(await has(T("[data-prop=\"tables-unsaved\"]")))) fail("the tab doesn't say the tables are Map Properties' unsaved ones");
  if (k.read("war3map.w3i.json").itemTables?.[0]?.name !== "Smoke Loot") fail("showing the renamed table saved war3map.w3i");
  // A drop changed in the tab while it shows those tables: Ctrl+S there saves the terrain editor and Map Properties together.
  await k.hands.click(T("[data-entry=\"nftt@192,0\"] .drops-obj-name"));
  await redrawn();
  await soon(async () => (await text(T("[data-prop=\"pane-title\"]")) ?? "").includes(trollName), 5000);
  if (!(await text(T("[data-prop=\"pane-title\"]")) ?? "").includes(trollName)) fail(`the click on the second troll edits ${await text(T("[data-prop=\"pane-title\"]"))}`);
  await page.evaluate(`(() => { const s = document.querySelector(${lit(T(".drops-pane [data-prop=\"drops-mode\"]"))}); s.value = "table"; s.dispatchEvent(new Event("change")); })()`);
  await redrawn();
  if (!(await dirty())) fail("giving the troll the table in the tab didn't mark the terrain changed");
  await k.hands.click(T(".drops-pane h3"));
  await k.hands.chord("Ctrl+S");
  const infoDirty = () => page.evaluate(`w3.editors.isDirty("map/war3map.w3i.json")`);
  await until("the terrain and Map Properties saved from the tab", async () => !(await dirty()) && !(await infoDirty()), 20000)
    .catch(async () => fail(`Ctrl+S in the tab with Map Properties' unsaved tables shown left ${(await dirty()) ? "the terrain " : ""}${(await infoDirty()) ? "Map Properties " : ""}unsaved`));
  if ((await active()) !== TAB) fail(`after Ctrl+S in the tab, ${await active()} is in front`);
  if (troll(192, 0)?.itemTable !== 3) fail(`the saved troll's drops after Ctrl+S in the tab: ${lit([troll(192, 0)?.itemTable, troll(192, 0)?.itemSets])}`);
  if (k.read("war3map.w3i.json").itemTables?.[0]?.name !== "Ogre Loot") fail(`the saved item table after Ctrl+S in the tab: ${lit(k.read("war3map.w3i.json").itemTables)}`);

  // Show: the terrain editor in front with that ogre selected.
  await k.hands.click(T("[data-entry=\"nogr@1472,1280\"] [data-prop=\"show-one\"]"));
  await until("the terrain editor in front", async () => (await active()) === TXT, 20000).catch(() => fail("Show didn't bring the terrain editor to the front"));
  await until("the ogre selected", async () => {
    const p = await page.evaluate(`(() => { const i = document.querySelectorAll(".terrain-sel-triple input"); return i.length >= 2 ? [Number(i[0].value), Number(i[1].value)] : null; })()`);
    return p && Math.abs(p[0] - 1472) <= 32 && Math.abs(p[1] - 1280) <= 32;
  }, 20000).catch(() => fail("Show didn't select the ogre"));
  // The panel shows the table by name and what it drops, not only its name.
  const ogreBlock = await text(".terrain-drops") ?? "";
  if (!/Ogre Loot \(#3\)/.test(ogreBlock) || !ogreBlock.includes(clawsName) || !/Random item, charged, level 2/.test(ogreBlock)) fail(`the ogre's drops block: ${ogreBlock}`);

  // The Selection panel's Drops block has the random item control too, except for objects that drop from a table.
  if (await has(".terrain-drops [data-prop=\"block-add-random\"]")) fail("the drops block offers a random set to an object that drops from a map item table");
  await k.look(0, 0, { id: "nftt", x: 0, y: 0 });
  await until("the troll's drops block with the random control", () => has(".terrain-drops [data-prop=\"block-add-random\"]"), 20000).catch(() => fail("the drops block has no random item control"));
  await page.evaluate(`(() => { const s = (p, v) => { const e = document.querySelector('.terrain-drops [data-prop="' + p + '"]'); e.value = v; }; s("block-random-class", "3"); s("block-random-level", "0"); })()`);
  await k.hands.click(".terrain-drops [data-prop=\"block-add-random\"]");
  await redrawn();
  await k.save();
  if (JSON.stringify(troll(0, 0)?.itemSets) !== JSON.stringify([...pasted, [{ id: "YkI0", chance: 100 }]])) fail(`the troll's drops after the block's random power-up, level 0: ${lit(troll(0, 0)?.itemSets)}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await redrawn();
  await k.save();
  if (JSON.stringify(troll(0, 0)?.itemSets) !== JSON.stringify(pasted)) fail(`one undo after the block's random item: ${lit(troll(0, 0)?.itemSets)}`);

  // The script: the trolls' own drop function with both items, the table's function.
  await k.save();
  await page.evaluate(`w3.commands.execute("w3.script.settle")`);
  const script = readFileSync(scriptOnDisk(k.root), "utf8");
  if (!/function ItemTable000003_DropItems/.test(script)) fail("war3map.j has no function for the map's item table");
  if (!/RandomDistAddItem\( 'ankh', 30 \)/.test(script)) fail("war3map.j doesn't drop the ankh the troll was given");
  await k.verify(fail);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** The destructables' flag "placed by the game" (2) follows the map script, as the World Editor's save sets it (we-compare
 *  dest-flags; map-script followFlags): a trigger that names a tree makes the script create it and clears its flag, the
 *  other tree keeps 2; removing the trigger gives it back. With the terrain editor open and saved, it takes the flags on
 *  its own objects: it stays clean, its undo history stays (an undo after it gives the edit back, and its save keeps the
 *  followed flag rather than writing the old one), and the packed map verifies. */
async function destructableFlags(page, found) {
  try {
  const fail = (what) => found.push(`destructable flags: ${what}`);
  const k = await heightKit(page, "DestFlags");
  const TXT = "map/war3map.w3e.txt";
  const script = () => readFileSync(scriptOnDisk(k.root), "utf8");
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 512, y: 0 }], ignoreRoom: true });
  await k.save();
  const trees = () => k.doodads().filter((d) => d.id === "LTlt");
  if (trees().length !== 2 || trees().some((d) => d.flags !== 2)) return fail(`the placed trees (control: two with flags 2): ${lit(trees().map((d) => d.flags))}`);
  const named = trees().find((d) => d.position[0] === 0);
  const global = `gg_dest_LTlt_${String(Array.isArray(named.trailer) && named.trailer.length === 3 ? named.trailer[0] : named.editorId).padStart(4, "0")}`;
  if (/CreateAllDestructables/.test(script())) fail("the script creates a destructable nobody names (control)");
  // An edit in the terrain editor, saved: its undo step is what must stay.
  const err = await k.run("w3.terrain.adjustCliffLevels", 1);
  if (err) return fail(`Adjust Cliff Levels: ${err}`);
  await k.save();
  const levels = () => /^\[layer\][^\n]*/m.exec(readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8"))?.[0];
  const raised = levels();

  await k.tool("create_script_trigger", { name: "Names Tree", script: `function InitTrig_Names_Tree takes nothing returns nothing\n    call KillDestructable( ${global} )\nendfunction\n` });
  await settled(page);
  await until("the script to create the named tree", () => script().includes(`set ${global} = BlzCreateDestructable`), 20000)
    .catch(() => fail(`the script doesn't create ${global}: ${script().slice(script().indexOf("CreateAllDestructables") - 40, script().indexOf("CreateAllDestructables") + 200) || "no CreateAllDestructables"}`));
  await until("the named tree's flag", () => trees().find((d) => d.position[0] === 0)?.flags === 0, 20000)
    .catch(() => fail(`the named tree's flags are ${trees().find((d) => d.position[0] === 0)?.flags}, not 0 (the script creates it)`));
  if (trees().find((d) => d.position[0] === 512)?.flags !== 2) fail(`the other tree's flags: ${trees().find((d) => d.position[0] === 512)?.flags}, not 2`);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`)) fail("following the flags left the terrain editor with unsaved changes");
  if (await page.evaluate(`w3.editors.activePath()`) !== TXT) fail("the terrain editor was closed or replaced");
  // Its undo history stays: one undo takes the cliff levels back, and saving that keeps the followed flag.
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (levels() === raised) fail("an undo after the flags followed didn't take the cliff levels back (the undo history went)");
  if (trees().find((d) => d.position[0] === 0)?.flags !== 0) fail(`the editor's save after the undo wrote the named tree's flags as ${trees().find((d) => d.position[0] === 0)?.flags} (the old ones)`);

  // The trigger gone: the script leaves the tree to the game again, flags 2.
  await k.tool("remove_trigger", { name: "Names Tree" });
  await settled(page);
  await until("the tree's flag back", () => trees().find((d) => d.position[0] === 0)?.flags === 2, 20000)
    .catch(() => fail(`with the trigger gone the tree's flags are ${trees().find((d) => d.position[0] === 0)?.flags}, not 2`));
  if (script().includes(global)) fail(`with the trigger gone the script still has ${global}`);

  // An unsaved edit in the editor: the trigger's script run doesn't save it (the flag waits in the editor); the edit
  // undone, the editor is clean with the file behind the script, and packing follows the flags. The trigger is made
  // disabled first (MCP tools refuse while an editor has unsaved changes) and enabled in its file of map/triggers/, as a
  // Trigger Editor's save would write it.
  await k.tool("create_script_trigger", { name: "Names Tree", script: `function InitTrig_Names_Tree takes nothing returns nothing\n    call KillDestructable( ${global} )\nendfunction\n` });
  await k.tool("set_trigger_enabled", { name: "Names Tree", enabled: false });
  await settled(page);
  if (script().includes(`set ${global} = BlzCreateDestructable`) || trees().find((d) => d.position[0] === 0)?.flags !== 2) fail(`a disabled trigger made the script create the tree (control): flags ${trees().find((d) => d.position[0] === 0)?.flags}`);
  const edit = await k.run("w3.terrain.adjustCliffLevels", 1);
  if (edit) return fail(`Adjust Cliff Levels (unsaved): ${edit}`);
  await page.evaluate(`(async () => {
    const t = await w3.workspace.readTriggers();
    const item = t?.file.items.find((i) => i.name === "Names Tree");
    if (!item) throw new Error("no trigger Names Tree in map/triggers/");
    item.enabled = true;
    await w3.workspace.writeTriggers({ file: t.file, custom: t.custom, stored: t.stored });
  })()`);
  await settled(page);
  await until("the script again", () => script().includes(`set ${global} = BlzCreateDestructable`), 20000).catch(() => fail(`the script doesn't create ${global} again`));
  if (!(await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`))) fail("the editor's unsaved edit was saved by the script's run");
  if (trees().find((d) => d.position[0] === 0)?.flags !== 2) fail(`with an unsaved edit in the editor the file's flags changed (${trees().find((d) => d.position[0] === 0)?.flags}): the edit was saved along`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await settled(page);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`)) fail("undoing the unsaved edit left the editor changed");
  const built = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
  rmSync(built, { force: true });
  await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
  await until("the build", () => existsSync(built), 60000).catch(() => fail("Pack Map wrote no map"));
  await settled(page);
  if (trees().find((d) => d.position[0] === 0)?.flags !== 0) fail(`after packing the named tree's flags are ${trees().find((d) => d.position[0] === 0)?.flags}, not 0 (packing didn't follow them)`);
  await k.tool("set_trigger_enabled", { name: "Names Tree", enabled: false });
  await settled(page);
  await until("the tree's flag back again", () => trees().find((d) => d.position[0] === 0)?.flags === 2, 20000)
    .catch(() => fail(`with the trigger disabled the tree's flags are ${trees().find((d) => d.position[0] === 0)?.flags}, not 2`));

  // The terrain editor closed: the file itself follows.
  await page.evaluate(`w3.editors.closeAll()`);
  await k.tool("set_trigger_enabled", { name: "Names Tree", enabled: true });
  await settled(page);
  await until("the flag in the file", () => trees().find((d) => d.position[0] === 0)?.flags === 0, 20000)
    .catch(() => fail(`with no terrain editor open the named tree's flags are ${trees().find((d) => d.position[0] === 0)?.flags}, not 0`));
  await k.verify(fail);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Copying objects between maps brings what they refer to. Map A has a custom hero with a custom ability that uses a custom
 *  buff, and a custom barracks that trains a custom unit. The hero and the barracks are copied in the Object Editor
 *  (Ctrl+C) and pasted (Ctrl+V) into map B, which has none of it: the question lists what comes along, the answer is
 *  clicked, and B gets the hero under a new id, the ability and the buff under theirs, with the references in place. A copy
 *  pasted again finds them there and asks nothing. Then the buff changes in A: a paste now asks, and "Paste them under new
 *  ids" makes the hero use a new ability that uses a new buff while the old ones stay, in one undo step; "Overwrite" changes
 *  B's buff. Last, placed units copied in the terrain view (Ctrl+C, Ctrl+V) bring their types into a third map. Every
 *  project is packed and verified by the CLI. */
async function objectCopy(page, found) {
  try {
  const fail = (what) => found.push(`object copy: ${what}`);
  const tool = mcpTool(page), hands = new Hands(page);
  const folder = join(work, "object-copy");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  const rootOf = () => page.evaluate(`w3.workspace.project()?.root`);
  const readIn = (root, file) => (mapFileThere(root, file) ? readMapJson(root, file) : { custom: [], original: [] });
  const customs = (root, ext) => readIn(root, `war3map.${ext}.json`).custom;
  const idOf = async (name, args) => JSON.parse(await tool(name, args)).id;
  const save = async () => { await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
  const verify = async (root, name) => {
    const map = join(folder, `${name}.w3x`);
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(map)} })`);
    await until("the pack", () => existsSync(map), 20000);
    const verified = spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
    if (verified.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(verified.stdout)) fail(`verify ${name}: ${(verified.stdout + verified.stderr).trim().slice(-300)}`);
  };
  const newMap = async (name) => {
    await tool("new_map", { name, width: 64, height: 64, folder: join(folder, name) });
    await until("the new map", () => page.evaluate(`w3.workspace.project()?.name === ${lit(name)}`), 30000);
    // A new map opens its terrain editor: closed only once it is there, or it would open later over what follows.
    await until("the new map's terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 30000);
    await page.evaluate(`w3.editors.closeAll()`);
    return rootOf();
  };
  const openEditor = async (ext) => {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", ${lit(ext)})`);
    await until("the object list", () => page.evaluate(`!!document.querySelector("input.obj-search") && !!document.querySelector(".obj-list .obj-group")`), 30000);
  };
  /** How many edits the edit log of the open project holds. A paste that changes several files is one edit, which joins
   *  the log after the last of its writes: the files are read only then, not between two of its writes. */
  const edits = async () => JSON.parse(await tool("list_edits")).length;
  /** Clicks an object of the list by its id, so the list has the keyboard. The list can still be drawn again under the
   *  pointer (a click would then pick its neighbour, and Ctrl+C copy that): clicked until it is the one selected. */
  const pickItem = async (id) => {
    const selected = () => page.evaluate(`[...document.querySelectorAll(".obj-item.selected")].map((x) => x.querySelector("code")?.textContent)`);
    await until(`${id} selected in the list`, async () => {
      const at = await page.evaluate(`(() => {
        const e = [...document.querySelectorAll(".obj-item")].find((x) => x.querySelector("code")?.textContent === ${lit(id)});
        if (!e) return null;
        e.scrollIntoView({ block: "center" });
        const r = e.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!at) throw new Error(`no ${id} in the list`);
      await hands.mouse("mouseMoved", at.x, at.y);
      await hands.mouse("mousePressed", at.x, at.y, 1);
      await hands.mouse("mouseReleased", at.x, at.y);
      return (await selected()).join() === id;
    }, 20000).catch(async (e) => { throw new Error(`${e.message} (selected: ${lit(await selected())})`); });
  };
  // No wait after it: the copy is finished while the next map is being made, and must still be the first map's.
  const copyKey = () => hands.key("c", "KeyC", 67, 2);
  const pasteKey = () => hands.key("v", "KeyV", 86, 2);
  /** The question a paste asks: its choices, and clicks one. */
  const answer = async (label, step = label) => {
    const choices = await until("the paste question", () => page.evaluate(`(() => { if (document.querySelector(".quick-input")?.hidden) return null; const l = [...document.querySelectorAll(".quick-input-item .label")].map((e) => e.textContent); return l.length ? l : null; })()`), 30000).catch(async (e) => { throw new Error(`${e.message} (waiting to answer ${label}, ${step}) | unsaved: ${await page.evaluate(`JSON.stringify(w3.editors.unsavedPaths())`)} active: ${await page.evaluate(`w3.editors.activePath() + " " + (document.activeElement?.className ?? "")`)} project: ${await page.evaluate(`w3.workspace.project()?.name`)} | toasts: ${await page.evaluate(`[...document.querySelectorAll(".toast")].map((t) => t.textContent).join(" | ")`)}`); });
    if (label) await hands.click(".quick-input-item .label", label);
    return choices;
  };
  const detailOfQuestion = () => page.evaluate(`[...document.querySelectorAll(".quick-input-item .detail")].map((e) => e.textContent).join(" || ")`);
  const asking = () => page.evaluate(`document.querySelector(".quick-input") != null && !document.querySelector(".quick-input").hidden`);

  // Map A: the objects.
  const a = await newMap("CopyFrom");
  const buff = await idOf("create_object", { kind: "buffs", base: "Bslo", name: "Smoke Buff" });
  const ability = await idOf("create_object", { kind: "abilities", base: "Aslo", name: "Smoke Slow" });
  await tool("set_object_fields", { kind: "abilities", id: ability, changes: [{ field: "abuf", level: 1, value: buff }] });
  const hero = await idOf("create_object", { kind: "units", base: "Hpal", name: "Smoke Hero" });
  await tool("set_object_fields", { kind: "units", id: hero, changes: [{ field: "uhab", value: ability }] });
  const barracks = await idOf("create_object", { kind: "units", base: "hbar", name: "Smoke Barracks" });
  const trainee = await idOf("create_object", { kind: "units", base: "hfoo", name: "Smoke Trainee" });
  await tool("set_object_fields", { kind: "units", id: barracks, changes: [{ field: "utra", value: trainee }] });
  await save();
  // Reforged maps keep names, art and tooltips of objects in war3mapSkin.*: the buff has a tooltip only there.
  // Into the Skin file the map has: create_object put the names there (the World Editor keeps them there).
  const skinFile = (root, entries) => {
    const had = readIn(root, "war3mapSkin.w3h.json");
    const custom = structuredClone(had.custom ?? []);
    for (const e of entries) {
      const o = custom.find((x) => x.id === e.id);
      if (!o) { custom.push(e); continue; }
      o.mods = [...(o.mods ?? []).filter((m) => !e.mods.some((n) => n.field === m.field)), ...e.mods];
    }
    const text = JSON.stringify({ format: "w3proj.objects/1", version: had.version ?? readIn(root, "war3map.w3h.json").version ?? 3, original: had.original ?? [], custom });
    return page.evaluate(`(async () => { await w3.workspace.writeText("map/war3mapSkin.w3h.json", ${lit(text)}); await w3.workspace.refresh(); })()`);
  };
  await skinFile(a, [{ base: "Bslo", id: buff, mods: [{ field: "ftip", type: "string", value: "Skin Tip" }] }]);

  // Map B has none of it. The hero is pasted.
  await openEditor("w3u");
  await pickItem(hero);
  await copyKey();
  const b = await newMap("CopyTo");
  if (customs(b, "w3u").length || customs(b, "w3a").length) fail("map B isn't empty to begin with");
  await openEditor("w3u");
  await hands.click(".obj-list");
  await pasteKey();
  const choices = await answer(null, "the hero into map B");
  const detail = await detailOfQuestion();
  if (!choices.some((c) => /^Paste with 2 objects it refers to$/.test(c)) || !choices.some((c) => /without/.test(c))) fail(`the question for the hero offers ${lit(choices)}`);
  if (!detail.includes("Smoke Slow") || !detail.includes("Smoke Buff")) fail(`the question doesn't list what comes along: ${detail}`);
  await hands.click(".quick-input-item .label", "Paste with 2 objects it refers to");
  await until("the pasted files", () => customs(b, "w3a").length === 1 && customs(b, "w3h").length === 1 && customs(b, "w3u").length === 1, 20000);
  const heroB = customs(b, "w3u")[0], abilityB = customs(b, "w3a")[0], buffB = customs(b, "w3h")[0];
  const field = (o, id) => [...(o.mods ?? []), ...(o.sets ?? []).flatMap((s) => s.mods)].find((m) => m.field === id)?.value;
  if (heroB.base !== "Hpal" || field(heroB, "uhab") !== abilityB.id) fail(`the pasted hero: ${lit(heroB)}`);
  if (abilityB.base !== "Aslo" || field(abilityB, "abuf") !== buffB.id || buffB.base !== "Bslo") fail(`the pasted ability and buff: ${lit([abilityB, buffB])}`);
  if (abilityB.id !== ability || buffB.id !== buff) fail(`the ability and buff should keep their ids in a map without them: ${abilityB.id} ${buffB.id}`);
  if (field(buffB, "fnam") !== "Smoke Buff" && !JSON.stringify(buffB).includes("Smoke Buff")) fail(`the pasted buff lost its name: ${lit(buffB)}`);
  if (field(buffB, "ftip") !== "Skin Tip") fail(`the pasted buff lost its Skin fields: ${lit(buffB)}`);
  await until("the toast", () => page.evaluate(`[...document.querySelectorAll(".toast")].some((t) => /Pasted 1 object and 2 objects they refer to/.test(t.textContent))`), 10000).catch(() => fail("no message about what was pasted"));
  await verify(b, "CopyTo-1");

  // Pasted again, it finds them there: nothing to ask, and the hero comes as another new object.
  await openEditor("w3u");
  await hands.click(".obj-list");
  await pasteKey();
  await until("the second hero", async () => (await asking()) || (await save(), customs(b, "w3u").length === 2), 20000);
  if (await asking()) fail("the second paste asked about objects that are there already");
  await save();
  if (customs(b, "w3u").length !== 2 || customs(b, "w3a").length !== 1 || customs(b, "w3h").length !== 1) fail(`a second paste: ${customs(b, "w3u").length} units, ${customs(b, "w3a").length} abilities, ${customs(b, "w3h").length} buffs`);
  const hero2 = customs(b, "w3u").find((o) => o.id !== heroB.id);
  if (hero2 && field(hero2, "uhab") !== abilityB.id) fail("the second hero doesn't use the ability that was there");

  // The barracks trains another custom unit, which comes along into a map that has neither.
  await page.evaluate(`w3.workspace.open(${lit(a)})`);
  await until("map A", () => page.evaluate(`w3.workspace.project()?.name === "CopyFrom"`), 30000);
  await openEditor("w3u");
  await pickItem(barracks);
  await copyKey();
  await page.evaluate(`w3.workspace.open(${lit(b)})`);
  await until("map B", () => page.evaluate(`w3.workspace.project()?.name === "CopyTo"`), 30000);
  await openEditor("w3u");
  await hands.click(".obj-list");
  await pasteKey();
  await answer("Paste with 1 object it refers to");
  await until("the barracks", async () => (await save(), customs(b, "w3u").length === 4), 20000);
  const traineeB = customs(b, "w3u").find((o) => o.id === trainee);
  const barracksB = customs(b, "w3u").find((o) => o.base === "hbar");
  if (!traineeB || traineeB.base !== "hfoo" || !barracksB || field(barracksB, "utra") !== trainee) fail(`the barracks and its trainee: ${lit([barracksB, traineeB])}`);
  await verify(b, "CopyTo-2");

  // The buff changes in A. B's buff now differs, so a paste asks.
  await page.evaluate(`w3.workspace.open(${lit(a)})`);
  await until("map A again", () => page.evaluate(`w3.workspace.project()?.name === "CopyFrom"`), 30000);
  await tool("set_object_fields", { kind: "buffs", id: buff, changes: [{ field: "fnam", value: "Smoke Buff Changed" }] });
  await save();
  await openEditor("w3u");
  await pickItem(hero);
  await copyKey();
  await page.evaluate(`w3.workspace.open(${lit(b)})`);
  await until("map B again", () => page.evaluate(`w3.workspace.project()?.name === "CopyTo"`), 30000);
  await openEditor("w3u");
  const before = { u: JSON.stringify(customs(b, "w3u")), a: JSON.stringify(customs(b, "w3a")), h: JSON.stringify(customs(b, "w3h")) };
  const editsBeforeNewIds = await edits();
  await hands.click(".obj-list");
  await pasteKey();
  const conflict = await answer(null, "the hero with a changed buff");
  for (const want of [/^Keep this map's versions$/, /^Overwrite them/, /^Paste them under new ids$/, /^Paste without/]) if (!conflict.some((c) => want.test(c))) fail(`the question about a differing buff lacks ${want}: ${lit(conflict)}`);
  await hands.click(".quick-input-item .label", "Paste them under new ids");
  await until("the paste under new ids, written", async () => (await edits()) > editsBeforeNewIds, 20000);
  await until("new ids", () => customs(b, "w3h").length === 2, 20000);
  const hs = customs(b, "w3h"), as = customs(b, "w3a"), us = customs(b, "w3u");
  const newBuff = hs.find((o) => o.id !== buff), newAbility = as.find((o) => o.id !== ability);
  const newHero = us.find((o) => o.base === "Hpal" && field(o, "uhab") === newAbility?.id);
  if (!newBuff || !newAbility || !newHero || field(newAbility, "abuf") !== newBuff.id) fail(`new ids: ${lit([newBuff, newAbility, newHero])}`);
  if (JSON.stringify(hs.find((o) => o.id === buff)) !== JSON.stringify(JSON.parse(before.h).find((o) => o.id === buff))) fail("B's own buff changed when the copy was pasted under new ids");
  await verify(b, "CopyTo-3");
  // One undo takes the whole paste back.
  await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
  await until("the undo", () => JSON.stringify(customs(b, "w3h")) === before.h && JSON.stringify(customs(b, "w3a")) === before.a && JSON.stringify(customs(b, "w3u")) === before.u, 20000)
    .catch(() => fail("one undo didn't take the paste back in all three files"));

  // Overwrite: B's buff takes the copied content under the same id, and B's old Skin entry for it goes.
  await skinFile(b, [{ base: "Bslo", id: buff, mods: [{ field: "ftip", type: "string", value: "stale" }, { field: "fnam", type: "string", value: "stale name" }] }]);
  await openEditor("w3u");
  const editsBeforeOverwrite = await edits();
  await hands.click(".obj-list");
  await pasteKey();
  const overwriteChoices = await answer(null, "the overwrite");
  const overwriteDetail = await detailOfQuestion();
  if (!/B\w+: \d+ objects?, \d+ placed/.test(overwriteDetail) || !overwriteChoices.some((c) => /^Overwrite/.test(c))) fail(`the overwrite choice doesn't say what uses the buff: ${overwriteDetail}`);
  await hands.click(".quick-input-item .label", "Overwrite them with the copied versions");
  // The buff's file is written before its Skin file: the Skin file is judged once the whole edit is in.
  await until("the overwrite, written", async () => (await edits()) > editsBeforeOverwrite, 20000).catch(() => fail("the overwrite made no edit"));
  await until("the overwrite", () => customs(b, "w3u").length === 5 && JSON.stringify(customs(b, "w3h")).includes("Smoke Buff Changed"), 20000).catch(() => { /* said below */ });
  if (customs(b, "w3h").length !== 1 || !JSON.stringify(customs(b, "w3h")[0]).includes("Smoke Buff Changed")) fail(`overwriting the buff: ${lit(customs(b, "w3h"))}`);
  if ((readIn(b, "war3mapSkin.w3h.json").custom ?? []).some((o) => o.id === buff)) fail("the overwritten buff kept its old Skin entry");
  if (field(customs(b, "w3h")[0], "ftip") !== "Skin Tip") fail(`the overwritten buff: ${lit(customs(b, "w3h")[0])}`);
  await verify(b, "CopyTo-4");

  // Placed custom units copied in the terrain view bring their types into a third map.
  await page.evaluate(`w3.workspace.open(${lit(a)})`);
  await until("map A for the terrain", () => page.evaluate(`w3.workspace.project()?.name === "CopyFrom"`), 30000);
  await tool("place_objects", { objects: [{ id: hero, x: 0, y: 0, player: 1 }], ignoreRoom: true });
  await save();
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const terrainKeys = async () => {
    await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Select")?.click()`);
    await until("the Select tab", () => page.evaluate(`[...document.querySelectorAll(".terrain-tab.on")].some((b) => b.textContent === "Select")`), 10000);
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
  };
  const selectionText = () => page.evaluate(`document.querySelector(".terrain-selection")?.textContent ?? ""`);
  /** The placed objects the open terrain editor holds, start locations left out. */
  const placedLive = () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).placedObjects()?.units ?? []).filter((u) => u.id !== "sloc").length)()`);
  await terrainKeys();
  const paladin = await gameName(page, "Hpal");
  // Ctrl+A selects the objects the view has drawn. Until the hero is drawn it selects nothing, and Ctrl+C would leave
  // the clipboard of an earlier check: pressed again until the hero is the selection.
  await until("the hero, selected by Ctrl+A", async () => {
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
    await hands.key("a", "KeyA", 65, 2);
    // The start location is selected too: with two objects the text lists the types ("1 ×Paladin"), with one it names the id.
    const text = await selectionText();
    return text.includes(`· ${hero}`) || text.includes(`×${paladin}`);
  }, 30000).catch(async (e) => { throw new Error(`${e.message} (the selection says "${await selectionText()}")`); });
  await hands.key("c", "KeyC", 67, 2);
  // The copy whole before another map opens: the custom types it takes along read (settleViews waits for them).
  await settled(page);
  const c = await newMap("CopyTerrain");
  // C has another unit under the hero's id, so the paste has to give the hero a new one.
  await page.evaluate(`w3.workspace.writeText("map/war3map.w3u.json", ${lit(JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: hero, mods: [] }] }))}).then(() => w3.workspace.refresh())`);
  await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
  await until("the terrain editor of C", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  await terrainKeys();
  await until("the paste to start", async () => {
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
    await hands.key("v", "KeyV", 86, 2);
    return (await selectionText()).startsWith("Pasting");
  }, 30000).catch(async (e) => { throw new Error(`${e.message} (the selection says "${await selectionText()}")`); });
  if (!(await selectionText()).startsWith("Pasting 1 object.")) fail(`the paste in map C isn't the copied hero: "${await selectionText()}"`);
  const canvas = await hands.where(".model-stage canvas");
  await hands.mouse("mouseMoved", canvas.x, canvas.y);
  await hands.click(".model-stage canvas");
  const terrainChoices = await answer(null, "the terrain paste into map C");
  if (!terrainChoices.some((x) => /^Paste them under new ids$/.test(x))) fail(`the terrain paste asks ${lit(terrainChoices)}`);
  await hands.click(".quick-input-item .label", "Paste them under new ids");
  await until("the types in map C", () => customs(c, "w3u").length === 2 && customs(c, "w3a").length === 1 && customs(c, "w3h").length === 1, 20000);
  await until("the first pasted hero", async () => (await placedLive()) === 1, 20000).catch(async () => fail(`the first click of the paste placed ${await placedLive()} objects`));
  // The same paste session places again: no new question, no second copy of the types.
  await hands.click(".model-stage canvas");
  await until("the second pasted hero, or a question", async () => (await asking()) || (await placedLive()) === 2, 20000).catch(() => { /* said below */ });
  if (await asking()) fail("a second click of the same paste asked again");
  await page.evaluate(`w3.editors.saveAll()`);
  await until("the saved heroes", () => (readIn(c, "war3mapUnits.doo.json").units?.filter((u) => u.id !== "sloc") ?? []).length === 2, 10000).catch(() => { /* said below */ });
  const terrainHero = customs(c, "w3u").find((o) => o.base === "Hpal");
  const placed = readIn(c, "war3mapUnits.doo.json").units?.filter((u) => u.id !== "sloc") ?? [];
  if (!terrainHero || terrainHero.id === hero) fail(`map C's hero type: ${lit(customs(c, "w3u").map((o) => o.id))}`);
  if (customs(c, "w3u").length !== 2) fail(`a second click added another copy of the types: ${customs(c, "w3u").length} units`);
  if (placed.length !== 2 || placed.some((u) => u.id !== terrainHero?.id || (u.skinId !== undefined && u.skinId !== terrainHero?.id))) fail(`the placed heroes in map C: ${lit(placed.map((u) => [u.id, u.skinId]))}`);
  await verify(c, "CopyTerrain");
  } finally {
    await restoreWindow(page);
  }
}

/** The Object Editor's model preview takes a player colour, a replaceable texture (destructables) and an ability's art
 *  field: read off the preview's data-state, which holds what it shows. */
async function objectPreview(page, found, root) {
  try {
  const fail = (what) => found.push(`object preview: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  const state = () => page.evaluate(`(() => {
    const detail = [...document.querySelectorAll(".obj-detail")].find((d) => d.offsetParent !== null);
    const el = detail?.querySelector(".obj-preview");
    return el?.dataset.state ? JSON.parse(el.dataset.state) : null;
  })()`);
  const choose = (title, value) => page.evaluate(`(() => {
    const detail = [...document.querySelectorAll(".obj-detail")].find((d) => d.offsetParent !== null);
    const sel = detail.querySelector('.obj-preview-controls select[title^="${title}"]');
    if (!sel) return false;
    sel.value = ${lit(String(value))};
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return sel.value === ${lit(String(value))};
  })()`);
  try {
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3b", "BTtw")`);
    await until("the tree wall's preview", async () => (await state())?.ready === true, 30000);
    const first = await state();
    const own = Object.values(first.replaceable);
    if (first.team !== 0) fail(`the player colour starts at ${first.team}, not red (0)`);
    if (own.length !== 1 || !/Tree/i.test(own[0])) fail(`the tree wall's own texture: ${lit(first.replaceable)}`);
    if (!first.textures.includes(own[0]) && !first.textures.some((t) => t && own[0] && t.startsWith(own[0].replace(/\.blp$/i, "")))) fail(`the model's textures ${lit(first.textures)} don't include the tree's ${own[0]}`);
    if (!(await choose("Player colour", 4))) fail("no player colour to choose");
    await until("the yellow team", async () => (await state())?.team === 4, 5000).catch(() => fail(`the player colour stays ${first.team} after choosing Yellow`));
    // Texture: the entry after the type's own ("Texture: the type's own" is value "").
    const other = await page.evaluate(`(() => {
      const sel = [...document.querySelectorAll(".obj-detail")].find((d) => d.offsetParent !== null).querySelector('.obj-preview-controls select[title^="Replaceable"]');
      return sel ? [...sel.options].map((o) => o.value).filter((v) => v !== "") : [];
    })()`);
    if (other.length < 3) fail(`only ${other.length} replaceable textures to choose from (control)`);
    else {
      const idOf = Object.keys(first.replaceable)[0];
      const pick = other.find((v) => v !== idOf) ?? other[0];
      if (!(await choose("Replaceable", pick))) fail("no texture to choose");
      await until("the chosen texture", async () => { const s = await state(); return s && Object.values(s.replaceable)[0] !== own[0]; }, 5000)
        .catch(() => fail("the replaceable texture stays the type's own after choosing another"));
      const after = await state();
      if (after.team !== 4) fail(`choosing a texture put the player colour back to ${after.team}`);
      if (Object.keys(after.replaceable).join() !== idOf) fail(`the texture was set for ids ${Object.keys(after.replaceable)}, the type's is ${idOf}`);
      await choose("Replaceable", "");
      await until("the type's own texture back", async () => (await state())?.replaceable[idOf] === own[0], 5000).catch(() => fail("the type's own texture doesn't come back"));
    }

    // Switching to another object puts the colour and texture back to its defaults.
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3b", "LTlt")`);
    await until("the other tree's preview", async () => { const st = await state(); return st?.ready === true && st.team === 0; }, 30000)
      .catch(() => fail(`the player colour stays ${first.team} .. Yellow after switching to another object`));
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3a", "AHre")`);
    await until("the ability's preview", async () => (await state())?.ready === true && (await state()).path !== null, 30000);
    const art = await state();
    const casterArt = art.path;
    // An art field other than the shown one that has a model too (the options without "(none)").
    const others = await page.evaluate(`(() => {
      const sel = [...document.querySelectorAll(".obj-detail")].find((d) => d.offsetParent !== null).querySelector('.obj-preview-controls select[title^="Which of the ability"]');
      return [...sel.options].filter((o) => !/\\(none\\)/.test(o.textContent) && o.value !== sel.value).map((o) => o.value);
    })()`);
    if (!others.length) { fail("the ability has no second art field with a model (control)"); return; }
    // Two fields can name the same model: one of them must show another.
    let changed = false;
    for (const id of others) {
      if (!(await choose("Which of the ability", id))) { fail("no art field to choose"); break; }
      await until("the field's model", async () => (await state())?.ready === true, 20000);
      if ((await state()).path !== casterArt) { changed = true; break; }
    }
    if (!changed) fail(`the model stays ${casterArt} after choosing ${others.join(", ")}`);
  } finally {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Object Editor's file picker keeps its keys after a row click: a real click on a row, then Enter chooses it (the
 *  field takes the path); reopened, a click and Escape closes it and the field stays. The focus used to land on the
 *  editor pane, where the dialog heard nothing. */
async function objectFilePicker(page, found, root) {
  const fail = (what) => found.push(`object file picker: ${what}`);
  const hands = new Hands(page);
  try {
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", "hbar")`);
  await until("the barracks' fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000);
  const cell = `(() => { const row = [...document.querySelectorAll(".obj-table tr")].find((r) => r.textContent.includes("Shadow Texture (Building)") && r.querySelector(".obj-value-cell")); return row; })()`;
  const value = () => page.evaluate(`(() => { const c = ${cell}.querySelector(".obj-value-cell"); return (c.querySelector("input,textarea")?.value ?? c.textContent).trim(); })()`);
  const open = async () => {
    await page.evaluate(`(() => { ${cell}.scrollIntoView({ block: "center" }); })()`);
    await page.evaluate(`[...${cell}.querySelectorAll("button")].find((b) => b.textContent === "Browse…").click()`);
    await until("the picker's rows", () => page.evaluate(`document.querySelectorAll(".picker-browse .picker-row").length > 0`), 30000);
  };
  const before = await value();
  await open();
  const second = await page.evaluate(`document.querySelectorAll(".picker-browse .picker-row")[2].querySelector(".picker-name").textContent`);
  await hands.click(".picker-browse .picker-row:nth-child(3) .picker-name");
  const focus = await page.evaluate(`!!document.activeElement?.closest(".picker-browse")`);
  if (!focus) fail("after a row click the focus left the picker");
  await hands.key("ArrowDown", "ArrowDown", 40);
  const moved = await page.evaluate(`[...document.querySelectorAll(".picker-browse .picker-row")].findIndex((r) => r.classList.contains("active"))`);
  if (moved !== 3) fail(`ArrowDown after a row click moved the highlight to row ${moved}, not 3`);
  await hands.key("ArrowUp", "ArrowUp", 38);
  await hands.key("Enter", "Enter", 13);
  if (await page.evaluate(`!!document.querySelector(".picker-browse")`)) fail("Enter after a row click left the picker open");
  const after = await value();
  if (after !== second && !after.toLowerCase().includes(second.toLowerCase().replace(/\.\w+$/, ""))) fail(`Enter chose "${after}", not "${second}"`);
  if (after === before) fail("the field didn't change (control)");
  await open();
  await hands.click(".picker-browse .picker-row:nth-child(1) .picker-name");
  await hands.key("Escape", "Escape", 27);
  if (await page.evaluate(`!!document.querySelector(".picker-browse")`)) fail("Escape after a row click left the picker open");
  if ((await value()) !== after) fail("Escape changed the field");
  } finally {
    // An open picker or the changed (dirty) Shadow Texture must not outlive a failure.
    await hands.key("Escape", "Escape", 27).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Object Editor's lists for values the World Editor offers a list for: a doodad's category and tilesets, and
 *  the searchable lists of ground textures, order strings and the Game Interface's music. */
async function objectChoiceLists(page, found, root) {
  const fail = (what) => found.push(`object choice lists: ${what}`);
  const hands = new Hands(page);
  const row = (label) => `[...document.querySelectorAll(".obj-table tr")].find((r) => ${label}.test(r.cells[0]?.textContent ?? "") && r.querySelector("td:nth-child(2)"))`;
  const openObject = async (kind, id, label) => {
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", ${lit(kind)}, ${lit(id)})`);
    await until(`${id}'s fields`, () => page.evaluate(`!!${row(label)}`), 30000);
  };
  const openList = async (label) => {
    await page.evaluate(`(() => { const r = ${row(label)}; r.scrollIntoView({ block: "center" }); [...r.querySelectorAll("button")].find((b) => b.textContent === "Choose…").click(); })()`);
    await until("the list's rows", () => page.evaluate(`document.querySelectorAll(".picker-browse .picker-row").length > 0`), 30000);
    // The list opens on the current value: all of it shows once the search is empty.
    await page.evaluate(`(() => { const s = document.querySelector(".picker-browse .picker-search"); s.value = ""; s.dispatchEvent(new Event("input")); })()`);
    return page.evaluate(`[...document.querySelectorAll(".picker-browse .picker-row .picker-name")].map((n) => n.textContent)`);
  };
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    // The Game Interface's music fields choose from the game's music labels (asked of the service: opening the Game
    // Interface would give this shared project a war3mapSkin.txt).
    await page.evaluate(`void w3.services.get("w3.objects").then((o) => o.pickMusic(document.body, { title: "Choose music", current: "" }))`);
    await until("the music list's rows", () => page.evaluate(`document.querySelectorAll(".picker-browse .picker-row").length > 0`), 30000);
    await page.evaluate(`(() => { const s = document.querySelector(".picker-browse .picker-search"); s.value = "defeat"; s.dispatchEvent(new Event("input")); })()`);
    const music = await page.evaluate(`[...document.querySelectorAll(".picker-browse .picker-row .picker-name")].map((n) => n.textContent)`);
    if (!music.includes("HumanDefeat · HumanDefeat.flac") || music.length > 12) fail(`the music found by "defeat" is ${music.slice(0, 5).join(", ")} (${music.length})`);
    await hands.key("Escape", "Escape", 27);
    await page.evaluate(`w3.editors.closeAll()`);
    // A sound label the map defines itself (a table it imports into UI/SoundInfo) is in the label picker beside the game's.
    const slk = ["ID;PWXL;N;E", "C;X1;Y1;K\"SoundName\"", "C;X2;Y1;K\"FileNames\"", "C;X1;Y2;K\"SmokeMapLabel\"", "C;X2;Y2;K\"war3mapImported\\Smoke1.wav,war3mapImported\\Smoke2.wav\"", "E", ""].join("\r\n");
    const slkPath = "map/UI/SoundInfo/SmokeLabels.slk";
    try {
      await page.evaluate(`w3.workspace.writeText(${lit(slkPath)}, ${lit(slk)})`);
      await page.evaluate(`void w3.services.get("w3.objects").then((o) => o.pickSoundLabel(document.body, { title: "Choose a sound label", current: "" }))`);
      await until("the label list's rows", () => page.evaluate(`document.querySelectorAll(".picker-browse .picker-row").length > 0`), 30000);
      await page.evaluate(`(() => { const s = document.querySelector(".picker-browse .picker-search"); s.value = "SmokeMapLabel"; s.dispatchEvent(new Event("input")); })()`);
      const mine = await page.evaluate(`[...document.querySelectorAll(".picker-browse .picker-row .picker-name")].map((n) => n.textContent)`);
      if (!mine.includes("SmokeMapLabel")) fail(`the map's own sound label isn't in the picker: ${mine.slice(0, 5).join(", ") || "no rows"}`);
      await page.evaluate(`w3.editors.closeAll()`);
      await hands.key("Escape", "Escape", 27);
      await page.evaluate(`void w3.services.get("w3.objects").then((o) => o.pickSoundLabel(document.body, { title: "Choose a sound label", current: "" }))`);
      await until("the label list again", () => page.evaluate(`document.querySelectorAll(".picker-browse .picker-row").length > 0`), 30000);
      await page.evaluate(`(() => { const s = document.querySelector(".picker-browse .picker-search"); s.value = "FootmanYes"; s.dispatchEvent(new Event("input")); })()`);
      const game = await page.evaluate(`[...document.querySelectorAll(".picker-browse .picker-row .picker-name")].map((n) => n.textContent)`);
      if (!game.includes("FootmanYes")) fail(`the game's sound labels are missing beside the map's (control): ${game.slice(0, 5).join(", ") || "no rows"}`);
    } finally {
      await hands.key("Escape", "Escape", 27).catch(() => {});
      await page.evaluate(`w3.workspace.delete(${lit(slkPath)})`).catch(() => {});
    }
    // A doodad: its category is one choice, its tilesets are boxes, "All tilesets" among them.
    await openObject("w3d", "APms", "/^Category/");
    await until("the category's choices", () => page.evaluate(`!!${row("/^Category/")}?.querySelector("select.obj-select")`), 30000);
    const categories = await page.evaluate(`[...${row("/^Category/")}.querySelectorAll("option")].map((o) => o.textContent)`);
    if (!categories.includes("Props") || !categories.includes("Environment")) fail(`a doodad's Category offers ${categories.join(", ")}`);
    const sets = await page.evaluate(`[...(${row("/^Tilesets/")}?.querySelectorAll(".obj-check") ?? [])].map((l) => l.textContent.trim() + (l.querySelector("input").checked ? "*" : ""))`);
    if (sets[0]?.replace(/\*$/, "") !== "All tilesets" || sets.length < 10) fail(`a doodad's Tilesets are ${sets.slice(0, 4).join(", ")}… (${sets.length})`);
    if (!sets.includes("Ashenvale*")) fail(`the Ashenvale mushrooms' tilesets are ${sets.filter((x) => x.endsWith("*")).join(", ") || "none"}`);
    // A building's ground texture: the game's splats by name, the code stored.
    await openObject("w3u", "hbar", "/Ground Texture/");
    const splat = () => page.evaluate(`${row("/Ground Texture/")}.querySelector("input.obj-value").value`);
    const before = await splat();
    const splats = await openList("/Ground Texture/");
    if (splats.length < 20 || !splats.every((x) => /\(\w{4}\)$|^\w{4}$/.test(x))) fail(`the ground textures are ${splats.slice(0, 3).join(", ")}… (${splats.length})`);
    const target = splats.findIndex((x) => !x.includes(`(${before})`));
    await page.evaluate(`document.querySelectorAll(".picker-browse .picker-row")[${target}].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
    await until("the list closed", () => page.evaluate(`!document.querySelector(".picker-browse")`), 5000);
    const after = await until("the chosen ground texture", async () => { const v = await splat(); return v !== before && v; }, 5000).catch(() => splat());
    if (!splats[target].includes(after)) fail(`choosing "${splats[target]}" stored "${after}" (was "${before}")`);
    // An ability's order string: what the game's abilities use.
    await openObject("w3a", "AHtc", "/Order String - Use/");
    const orders = await openList("/Order String - Use/");
    if (!orders.some((x) => x.startsWith("thunderclap · ")) || orders.length < 100) fail(`the order strings are ${orders.slice(0, 3).join(", ")}… (${orders.length})`);
    await hands.key("Escape", "Escape", 27);
    if (await page.evaluate(`!!document.querySelector(".picker-browse")`)) fail("Escape left the list open");
  } finally {
    await hands.key("Escape", "Escape", 27).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Object Editor's field tables beside the model preview: the first table right under its heading (a floated
 *  preview pushed it below itself), every section's Value column in the same place, and the preview over no table. */
async function objectLayout(page, found, root) {
  try {
  const fail = (what) => found.push(`object editor layout: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  try {
    // The image path fields of the Barracks get a Browse… button: pathing map (upat), shadow texture (ushb).
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", "hbar")`);
    await until("the barracks' fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000);
    for (const [id, label] of [["upat", "Pathing Map"], ["ushb", "Shadow Texture (Building)"]]) {
      const browse = await page.evaluate(`(() => { const row = [...document.querySelectorAll(".obj-table tr")].find((r) => r.textContent.includes(${lit(label)}) && r.querySelector(".obj-value-cell")); return row ? [...row.querySelectorAll("button")].some((b) => b.textContent === "Browse…") : null; })()`);
      if (browse === null) fail(`the ${id} field isn't in the barracks' table (control)`);
      else if (!browse) fail(`the ${id} field has no Browse… button`);
    }
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", "hfoo")`);
    await until("the footman's fields and its preview", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20 && !!document.querySelector(".obj-detail .obj-preview")`), 30000);
    const m = await page.evaluate(`(() => {
      const r = (e) => e.getBoundingClientRect();
      const detail = [...document.querySelectorAll(".obj-detail")].find((d) => d.offsetParent !== null);
      const sections = [...detail.querySelectorAll(".obj-section")].filter((s) => s.querySelector(".obj-table thead"));
      const first = sections[0];
      const preview = r(detail.querySelector(".obj-preview"));
      return {
        sections: sections.length,
        gap: first ? r(first.querySelector(".obj-table")).top - r(first.querySelector("h3")).bottom : null,
        valueLefts: sections.map((s) => Math.round(r(s.querySelector(".obj-table thead th:nth-child(3)")).left)),
        overlaps: sections.filter((s) => { const t = r(s.querySelector(".obj-table")); return t.right > preview.left + 1 && t.left < preview.right - 1 && t.bottom > preview.top + 1 && t.top < preview.bottom - 1; }).length,
      };
    })()`);
    if (m.sections < 3) { fail(`only ${m.sections} field sections (control)`); return; }
    if (!(m.gap < 12)) fail(`the first field table starts ${Math.round(m.gap)} px under its heading`);
    if (Math.max(...m.valueLefts) - Math.min(...m.valueLefts) > 1) fail(`the Value columns of the sections start at ${[...new Set(m.valueLefts)].join(", ")} px`);
    if (m.overlaps) fail(`the model preview lies over ${m.overlaps} field tables`);

    // A small window: 800 px (the window's minimum) and 900 px wide, the side bar at its default 280 px. The page's root
    // is narrowed to that (the window itself can't be resized from here); one hidden or of another width is made up for.
    for (const [width, minDetail] of [[800, 270], [900, 360]]) {
      const n = await page.evaluate(`(async () => {
        const side = [...document.querySelectorAll(".sidebar")].find((e) => e.offsetParent !== null)?.getBoundingClientRect().width ?? 0;
        document.getElementById("app").style.width = (${width} - 280 + side) + "px";
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = (e) => e.getBoundingClientRect();
        const shown = (e) => e.offsetParent !== null && r(e).width > 0;
        const detail = [...document.querySelectorAll(".obj-detail")].find(shown);
        const list = [...document.querySelectorAll(".obj-sidebar")].find(shown);
        const d = r(detail), l = r(list);
        const lineHeight = parseFloat(getComputedStyle(detail.querySelector(".obj-field-label")).lineHeight) || 18;
        const labels = [...detail.querySelectorAll(".obj-field-label")].filter(shown);
        const values = [...detail.querySelectorAll(".obj-table .obj-value")].filter(shown);
        const bar = detail.querySelector(".obj-detail-toolbar");
        const out = (e, box) => r(e).right > box.right + 1 || r(e).left < box.left - 1;
        return {
          detail: Math.round(d.width),
          // A field name on more than two lines was broken inside its words ("Upgra" / "de").
          tallLabels: labels.filter((e) => r(e).height > lineHeight * 2 + 2).map((e) => e.textContent).slice(0, 5),
          labels: labels.length,
          narrowValues: values.filter((e) => r(e).width < 150).length,
          values: values.length,
          // The filter row inside the pane, its check boxes' labels on one line each.
          clipped: [...bar.children].filter((e) => out(e, d)).map((e) => e.textContent.trim() || e.className),
          wrappedChecks: [...bar.querySelectorAll("label")].filter((e) => r(e).height > lineHeight * 1.6).map((e) => e.textContent.trim()),
          listClipped: [...list.querySelectorAll(".obj-toolbar button, .obj-toolbar-buttons > *")].filter((e) => out(e, l)).map((e) => e.textContent.trim()),
        };
      })()`);
      const at = `at a ${width} px window`;
      if (!n.labels || !n.values) { fail(`${at}: no field names (${n.labels}) or values (${n.values}) shown (control)`); continue; }
      if (n.detail < minDetail) fail(`${at} the fields pane is ${n.detail} px wide (wanted ${minDetail} px or more)`);
      if (n.tallLabels.length) fail(`${at} field names wrap over more than two lines: ${n.tallLabels.join(", ")}`);
      if (n.narrowValues) fail(`${at} ${n.narrowValues} of ${n.values} value fields are under 150 px wide`);
      if (n.clipped.length) fail(`${at} the filter row sticks out of the pane: ${n.clipped.join(", ")}`);
      if (n.wrappedChecks.length) fail(`${at} the filter row's check boxes wrap their labels: ${n.wrappedChecks.join(", ")}`);
      if (n.listClipped.length) fail(`${at} the object list's buttons stick out of it: ${n.listClipped.join(", ")}`);
    }
  } finally {
    await page.evaluate(`document.getElementById("app").style.width = ""`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Choosing another object in the Object Editor's list keeps the list's rows (it made all of them anew on every
 *  click, which a long list took seconds to draw), and a model shown before is shown again from what the preview
 *  kept: on the same canvas, with nothing to wait for. */
async function objectListKept(page, found, root) {
  const fail = (what) => found.push(`object list kept: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  try {
    const ed = `[...document.querySelectorAll(".object-editor")].find((d) => d.offsetParent !== null)`;
    const shows = (id) => until(`${id} in the Object Editor`, () => page.evaluate(`(() => { const e = ${ed}; return !!e && [...e.querySelectorAll(".obj-item.selected code")].some((c) => c.textContent === ${lit(id)}) && !!e.querySelector(".obj-table"); })()`), 30000);
    const ready = (file) => until(`the preview of ${file}`, () => page.evaluate(`(() => { const s = JSON.parse(${ed}.querySelector(".obj-preview").dataset.state || "{}"); return s.ready && String(s.path).toLowerCase().endsWith(${lit(file)}); })()`), 60000);
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", "hfoo")`);
    await shows("hfoo");
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", "hkni")`);
    await shows("hkni");
    // Both in the list (showing one filtered the list to it).
    await page.evaluate(`(() => { const s = ${ed}.querySelector(".obj-search"); s.value = ""; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    const click = (id) => page.evaluate(`[...${ed}.querySelectorAll(".obj-item")].find((x) => x.querySelector("code")?.textContent === ${lit(id)}).click()`);
    const rows = await page.evaluate(`(window.__smokeRows = [...${ed}.querySelectorAll(".obj-item")]).length`);
    if (rows < 2) { fail(`the list has ${rows} rows, wanted the Footman and the Knight (control)`); return; }
    await ready("knight.mdx");
    await click("hfoo");
    await shows("hfoo");
    await ready("footman.mdx");
    const r = await page.evaluate(`(() => {
      const e = ${ed}, canvas = e.querySelector(".obj-preview canvas");
      [...e.querySelectorAll(".obj-item")].find((x) => x.querySelector("code")?.textContent === "hkni").click();
      const now = [...e.querySelectorAll(".obj-item")], state = JSON.parse(e.querySelector(".obj-preview").dataset.state);
      return {
        kept: now.length === window.__smokeRows.length && now.every((x, i) => x === window.__smokeRows[i]),
        selected: now.filter((x) => x.classList.contains("selected")).map((x) => x.querySelector("code").textContent),
        sameCanvas: e.querySelector(".obj-preview canvas") === canvas,
        path: String(state.path).toLowerCase(), ready: state.ready,
      };
    })()`);
    if (!r.kept) fail("a click on another object made the list's rows anew");
    if (r.selected.join() !== "hkni") fail(`after the click the list marks ${r.selected.join(", ") || "nothing"} as selected, wanted hkni`);
    if (!r.path.endsWith("knight.mdx") || !r.ready) fail(`the Knight's model, shown a moment before, wasn't there at once (${r.path}, ready ${r.ready})`);
    if (!r.sameCanvas) fail("showing a model again made a new canvas (a WebGL context per model)");
  } finally {
    await page.evaluate(`delete window.__smokeRows`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** The list holds the game's objects the map doesn't change too: looking at one changes nothing, a changed field
 *  moves it to "Modified standard", and undo moves it back. */
async function objectStandardList(page, found, root) {
  const fail = (what) => found.push(`object standard list: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  try {
    const ed = `[...document.querySelectorAll(".object-editor")].find((d) => d.offsetParent !== null)`;
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u")`);
    await until("the Standard heading", () => page.evaluate(`!!${ed}?.querySelector(".obj-fold")`), 30000);
    const view = () => page.evaluate(`(() => { const e = ${ed}; return {
      heads: [...e.querySelectorAll(".obj-group > span:first-child")].map((x) => x.textContent),
      selected: [...e.querySelectorAll(".obj-item.selected code")].map((x) => x.textContent),
      unsaved: w3.editors.unsavedPaths().filter((p) => /w3u/i.test(p)),
    }; })()`);
    const count = (heads, name) => Number(heads.map((t) => new RegExp(`^${name} \\((\\d+)\\)$`).exec(t)?.[1]).find(Boolean) ?? NaN);
    const before = await view();
    const standard = count(before.heads, "Standard"), changed = count(before.heads, "Modified standard");
    if (!(standard > 100)) { fail(`the Standard heading counts ${standard} units`); return; }
    if (await page.evaluate(`!!${ed}.querySelector(".obj-subgroup")`)) fail("the standard objects' groups show before Standard is opened");
    const fold = (re) => page.evaluate(`[...${ed}.querySelectorAll(".obj-fold")].find((x) => ${re}.test(x.textContent)).click()`);
    await fold("/^Standard/");
    await fold("/^Human/");
    // A standard unit the map doesn't change (the project may change some): any row under the open group with a gold cost.
    const id = await page.evaluate(`(() => { const all = [...${ed}.querySelector(".obj-list").children];
      const from = all.findIndex((x) => x.classList.contains("obj-subgroup") && x.classList.contains("open"));
      const rows = all.slice(from + 1);
      const row = rows.find((x) => x.querySelector("code")?.textContent === "hfoo") ?? rows.find((x) => x.matches(".obj-item"));
      row?.click(); return row?.querySelector("code").textContent ?? null; })()`);
    if (!id) { fail("opening Standard and Human lists no unit"); return; }
    const gold = `[...${ed}.querySelectorAll(".obj-table tbody tr")].find((r) => r.querySelector("code")?.textContent === "ugol")?.querySelector("input")`;
    await until(`the fields of ${id}`, () => page.evaluate(`!!${gold}`), 30000);
    const looked = await view();
    if (looked.unsaved.length) fail(`looking at ${id} left ${looked.unsaved.join()} unsaved`);
    if (count(looked.heads, "Standard") !== standard) fail("looking at a standard unit changed the counts");
    await page.evaluate(`(() => { const i = ${gold}; i.value = String((Number(i.value) || 0) + 5); i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const edited = await view();
    if (count(edited.heads, "Modified standard") !== changed + 1 || count(edited.heads, "Standard") !== standard - 1) fail(`after a changed field the headings are ${edited.heads.slice(0, 3).join(", ")}`);
    if (!edited.unsaved.length) fail("a changed field of a standard unit leaves nothing unsaved");
    if (edited.selected.join() !== id) fail(`after the change ${edited.selected.join() || "nothing"} is selected, wanted ${id}`);
    await page.evaluate(`${ed}.querySelector(".obj-detail").dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))`);
    const undone = await view();
    if (count(undone.heads, "Modified standard") !== changed || count(undone.heads, "Standard") !== standard) fail(`after undo the headings are ${undone.heads.slice(0, 3).join(", ")}`);
    if (undone.unsaved.length) fail("after undo the unit data is still unsaved");
    if (undone.selected.join() !== id) fail(`after undo ${undone.selected.join() || "nothing"} is selected, wanted ${id}`);
    // A long list (a search that matches most units) makes only the rows near the view, also after scrolling.
    await page.evaluate(`(() => { const s = ${ed}.querySelector(".obj-search"); s.value = "a"; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    const long = () => page.evaluate(`(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const list = ${ed}.querySelector(".obj-list"), box = list.getBoundingClientRect(), rows = list.querySelectorAll(".obj-item");
      const at = document.elementFromPoint(box.left + 60, box.top + box.height / 2);
      return { matches: Number(/\\((\\d+)\\)/.exec([...list.querySelectorAll(".obj-fold, .obj-group")].map((x) => x.textContent).find((t) => /^Standard/.test(t)) ?? "")?.[1] ?? 0),
        made: rows.length, middle: !!at?.closest(".obj-item, .obj-group"), height: list.scrollHeight, view: list.clientHeight, last: rows[rows.length - 1]?.querySelector("code").textContent };
    })()`);
    // The Standard heading may be above the view once scrolled: its count is read at the top.
    const top = await long();
    if (!(top.matches > 300)) { fail(`the search "a" matches ${top.matches} standard units, wanted a long list (control)`); return; }
    if (!(top.made > 0 && top.made < 150)) fail(`a list of ${top.matches} units made ${top.made} rows`);
    if (!(top.height > top.matches * 20)) fail(`the list scrolls over ${top.height} px for ${top.matches} units`);
    for (const where of [0.5, 1]) {
      await page.evaluate(`(() => { const l = ${ed}.querySelector(".obj-list"); l.scrollTop = l.scrollHeight * ${where}; })()`);
      await until(`rows at ${where} of the long list`, async () => { const now = await long(); return now.middle && now.made < 150 && now.last !== top.last; }, 10000)
        .catch(async (e) => fail(`${e.message}: ${lit(await long())}`));
    }
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** The drops editor takes a chance as the World Editor does (dropChance in dropsview.ts): 33.5 isn't a whole number and is
 *  refused with why, the box shows the kept chance, the units file stays as it was; 101 is pulled to 100 (the kept chance,
 *  so no edit) and 0 to 1 (an edit, saved as 1); 40 is taken (control). */
async function dropChancesRefused(page, found) {
  try {
  const fail = (what) => found.push(`drops chances: ${what}`);
  const k = await heightKit(page, "DropRefuse");
  await k.tool("place_objects", { objects: [{ id: "nftt", x: 0, y: 0, player: 25, drops: [{ level: 2, kind: "charged" }] }], ignoreRoom: true });
  await k.save();
  await k.tab("Select");
  await k.look(0, 0, { id: "nftt", x: 0, y: 0 });
  await until("the drops block", () => page.evaluate(`!!document.querySelector(".terrain-drops")`), 20000);
  await k.hands.click(".terrain-drops [data-prop=\"edit-drops\"]");
  const chance = `document.querySelector('.drops-tab [data-prop="chance-0-0"]')`;
  await until("the chance box", () => page.evaluate(`!!${chance}`), 20000);
  const dirty = () => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`);
  const was = await page.evaluate(`${chance}.value`);
  if (was !== "100" || await dirty()) fail(`the chance starts as ${was} (dirty ${await dirty()})`);
  const unitsBefore = JSON.stringify(k.units());
  await k.clearToasts();
  await typeInto(page, chance, "33.5");
  await settled(page);
  const said = await k.toasts();
  if (!/Not changed: A chance must be a whole number from 1 to 100/.test(said)) fail(`a chance typed as 33.5 said "${said}"`);
  if (await page.evaluate(`${chance}.value`) !== was) fail(`a chance typed as 33.5 shows ${await page.evaluate(`${chance}.value`)}, not the kept ${was}`);
  if (await dirty()) fail("a chance typed as 33.5 changed the terrain");
  await typeInto(page, chance, "101");
  await settled(page);
  if (await page.evaluate(`${chance}.value`) !== "100" || await dirty()) fail(`a chance typed as 101 shows ${await page.evaluate(`${chance}.value`)} (dirty ${await dirty()}), not 100 unchanged`);
  await k.save();
  if (JSON.stringify(k.units()) !== unitsBefore) fail("the refused and unchanged chances changed the units file");
  await typeInto(page, chance, "0");
  await settled(page);
  if (await page.evaluate(`${chance}.value`) !== "1" || !(await dirty())) fail(`a chance typed as 0 shows ${await page.evaluate(`${chance}.value`)} (dirty ${await dirty()}), not 1 taken`);
  await k.save();
  if (k.units().find((u) => u.id === "nftt")?.itemSets?.[0]?.[0]?.chance !== 1) fail(`the saved chance for 0 is ${lit(k.units().find((u) => u.id === "nftt")?.itemSets)}`);
  await typeInto(page, chance, "40");
  await settled(page);
  if (!(await dirty())) fail("a chance of 40 wasn't taken (control)");
  await k.save();
  if (k.units().find((u) => u.id === "nftt")?.itemSets?.[0]?.[0]?.chance !== 40) fail(`the saved chance is ${lit(k.units().find((u) => u.id === "nftt")?.itemSets)}`);
  } catch (e) { found.push(`drops chances: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Drop Tables overview (Drop Tables: Show Overview, MCP list_drops): two placed creeps with drops, the rows and a
 *  melee mark in the tab, a click on a row showing the unit in the terrain editor, a chance edited in place (saved into
 *  the units file, set-total mark, refused as the drops editor refuses it) and undone, and list_drops giving the same rows. */
async function dropOverview(page, found) {
  try {
  const fail = (what) => found.push(`drop overview: ${what}`);
  const k = await heightKit(page, "DropOverview");
  const TXT = "map/war3map.w3e.txt", TAB = "w3:drop-overview";
  // One camp of two forest trolls (level 6 together): the guide gives such a camp level 1 items, so the second troll's
  // level 4 permanent is far from it, the first one's level 1 isn't.
  await k.tool("place_objects", { objects: [
    { id: "nftt", x: 0, y: 0, player: 25, drops: [{ level: 1, kind: "permanent" }] },
    { id: "nftt", x: 192, y: 0, player: 25, drops: [{ level: 4, kind: "permanent" }] },
  ], ignoreRoom: true });
  await k.save();
  const troll = (x) => k.units().find((u) => u.id === "nftt" && u.position[0] === x);
  const first = JSON.stringify(troll(0)?.itemSets);
  if (!/YiI1/.test(first) || !/YiI4/.test(JSON.stringify(troll(192)?.itemSets))) return fail(`the drops weren't placed: ${first} ${JSON.stringify(troll(192)?.itemSets)}`);
  await page.evaluate(`w3.commands.execute("w3.terrain.dropOverview")`);
  await until("the overview tab", async () => (await page.evaluate(`w3.editors.activePath()`)) === TAB, 20000);
  const O = (sel) => `.dov ${sel}`;
  const has = (sel) => page.evaluate(`!!document.querySelector(${lit(sel)})`);
  const text = (sel) => page.evaluate(`document.querySelector(${lit(sel)})?.textContent ?? null`);
  const rows = () => page.evaluate(`[...document.querySelectorAll(".dov .dov-row")].map((r) => ({ key: r.dataset.key, text: r.textContent, marks: [...r.querySelectorAll(".dov-mark")].map((m) => m.dataset.rule) }))`);
  await until("the rows", async () => (await rows()).length === 2, 20000).catch(async () => fail(`the overview has ${(await rows()).length} rows, not 2`));
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(TXT)})`);
  const got = await rows();
  if (!/Camp 1/.test(got[0]?.text ?? "") || !/any Permanent level 1/.test(got[0]?.text ?? "") || !/Neutral Hostile/.test(got[0]?.text ?? "")) fail(`the first row: ${got[0]?.text}`);
  if (!/any Permanent level 4/.test(got[1]?.text ?? "")) fail(`the second row: ${got[1]?.text}`);
  const rules = await text(O("[data-prop=\"rules\"]")) ?? "";
  if (!/Melee rules applied/.test(rules)) fail(`the view doesn't say it applied the melee rules (a new map has the melee flag): ${rules}`);
  if (JSON.stringify(got.map((r) => r.marks)) !== JSON.stringify([[], ["drop level"]])) fail(`the marks: ${JSON.stringify(got.map((r) => r.marks))}`);
  if (!/Camp 1.*level 6.*2 creeps.*items expected/.test(await text(O(".dov-group")) ?? "")) fail(`the camp's summary: ${await text(O(".dov-group"))}`);
  if (!/The map: 1 creep camp.*2 droppers.*2 items expected/.test(await text(O("[data-prop=\"map-summary\"]")) ?? "")) fail(`the map's summary: ${await text(O("[data-prop=\"map-summary\"]"))}`);
  if (await dirty()) fail("showing the overview made the map changed");

  // Sorted by chance (control: the order flips), filtered by item.
  await page.evaluate(`document.querySelector('.dov [data-sort="item"]').click()`);
  await page.evaluate(`document.querySelector('.dov [data-sort="item"]').click()`);
  await soon(async () => /level 4/.test((await rows())[0]?.text ?? ""), 5000);
  if (!/level 4/.test((await rows())[0]?.text ?? "")) fail(`sorted by item, descending, the first row is ${(await rows())[0]?.text}`);
  await page.evaluate(`(() => { const i = document.querySelector('.dov [data-prop="filter-item"]'); i.value = "level 1"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await soon(async () => (await rows()).length === 1, 5000);
  if ((await rows()).length !== 1) fail(`filtered by "level 1": ${(await rows()).length} rows`);
  await page.evaluate(`document.querySelector('.dov [data-prop="clear-filters"]').click()`);
  await soon(async () => (await rows()).length === 2, 5000);

  // A click on a row shows the unit in the terrain editor.
  await page.evaluate(`document.querySelector('.dov .dov-row[data-key] td[data-col="who"]').click()`);
  await until("the terrain editor", async () => (await page.evaluate(`w3.editors.activePath()`)) === TXT, 20000).catch(() => fail("a click on a row didn't show the unit in the terrain editor"));
  await until("the unit selected", () => has(".terrain-drops"), 20000).catch(() => fail("a click on a row didn't select the unit (no drops block)"));
  await page.evaluate(`w3.editors.open(${lit(TAB)}, "w3.dropOverview")`);
  await until("the overview again", async () => (await rows()).length === 2, 20000);

  // The chance edited in place: refused as the drops editor refuses it (not a whole number: nothing changes), then 60.
  const chance = `document.querySelector('.dov .dov-row [data-prop^="chance-"]')`;
  const unitsBefore = JSON.stringify(k.units());
  await k.clearToasts();
  await typeInto(page, chance, "33.5");
  await settled(page);
  if (!/Not changed: A chance must be a whole number from 1 to 100/.test(await k.toasts())) fail(`a chance typed as 33.5 said "${await k.toasts()}"`);
  await k.save();
  if (JSON.stringify(k.units()) !== unitsBefore || await dirty()) fail("the refused chance changed the map");
  await typeInto(page, chance, "60");
  await settled(page);
  if (!(await dirty())) fail("a chance typed in the overview didn't change the terrain");
  await until("the new chance and its mark", async () => (await rows())[0]?.marks.includes("set total"), 10000).catch(async () => fail(`after 60 the first row is ${JSON.stringify((await rows())[0])} (set total mark expected)`));
  await k.save();
  const saved = troll(0)?.itemSets;
  if (JSON.stringify(saved) !== JSON.stringify([[{ id: "YiI1", chance: 60 }]])) fail(`the unit's own drops after the edit: ${JSON.stringify(saved)}`);
  // The unit's own drop dialog (the Item Drops tab) shows the change too.
  await page.evaluate(`w3.commands.execute("w3.terrain.itemDrops")`);
  await until("the Item Drops tab", async () => (await page.evaluate(`w3.editors.activePath()`)) === "w3:item-drops", 20000);
  await page.evaluate(`document.querySelector('.drops-tab [data-entry="nftt@0,0"] .drops-obj-name').click()`);
  await until("the chance in the unit's drops", async () => (await page.evaluate(`document.querySelector('.drops-tab [data-prop="chance-0-0"]')?.value`)) === "60", 10000)
    .catch(async () => fail(`the unit's drops show ${await page.evaluate(`document.querySelector('.drops-tab [data-prop="chance-0-0"]')?.value`)}, not 60`));
  // Undo (Ctrl+Z of the editor): the chance is back, in the file and in the overview.
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await settled(page);
  await k.save();
  if (troll(0)?.itemSets?.[0]?.[0]?.chance !== 100) fail(`one undo left ${JSON.stringify(troll(0)?.itemSets)}`);
  await page.evaluate(`w3.editors.open(${lit(TAB)}, "w3.dropOverview")`);
  await until("the overview after the undo", async () => (await rows())[0]?.marks.length === 0 && (await page.evaluate(`${chance}?.value`)) === "100", 10000)
    .catch(async () => fail(`after the undo the overview shows ${JSON.stringify((await rows())[0])}`));

  // list_drops: the same rows and marks.
  const tool = await k.tool("list_drops", {});
  const listed = typeof tool === "string" ? JSON.parse(tool) : tool;
  const onTab = await rows();
  if (listed.rows?.length !== onTab.length || listed.rows?.[1]?.marks?.[0]?.rule !== "drop level" || !listed.rulesApplied?.length) fail(`list_drops: ${JSON.stringify(listed).slice(0, 400)}`);
  const only = await k.tool("list_drops", { onlyMarked: true });
  if ((typeof only === "string" ? JSON.parse(only) : only).rows?.length !== 1) fail(`list_drops onlyMarked: ${JSON.stringify(only).slice(0, 300)}`);
  await k.save();
  await page.evaluate(`w3.editors.closeAll()`);
  } catch (e) { found.push(`drop overview: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Object Manager follows the open editors, unsaved changes included: a placed unit deleted in the terrain editor, a
 *  custom object, a trigger, a variable and a sound renamed or deleted (through the Object Manager's own menu and through
 *  the editors' commands), with undo and redo, and back to the saved files when the editor closes without saving. While
 *  a filter is on, a click on a group row doesn't open or close it behind the filter. */
async function objectManagerLive(page, found) {
  try {
  const fail = (what) => found.push(`object manager live: ${what}`);
  const k = await heightKit(page, "OmLive");
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e) }))`);
  await page.evaluate(`(() => { window.__omLiveKept = { input: w3.window.inputBox, ask: w3.window.askDelete }; w3.window.askDelete = async () => true; })()`);
  const answer = (value) => page.evaluate(`w3.window.inputBox = async () => ${lit(value)}`);
  /** Filters the Object Manager to `filter`; whether a row then has the label (or the detail, `{ detail }`). */
  const omHas = async (filter, want) => {
    await page.evaluate(`(async () => {
      await w3.views.show("objectManager");
      const s = document.querySelector(".om-search");
      // The filter redraws 150 ms after the last key.
      if (s && s.value !== ${lit(filter)}) { s.value = ${lit(filter)}; s.dispatchEvent(new Event("input")); await new Promise((r) => setTimeout(r, 300)); }
    })()`);
    const label = typeof want === "string" ? want : null, detail = typeof want === "string" ? null : want.detail;
    return page.evaluate(`[...document.querySelectorAll(".om-row")].some((r) => ${label !== null
      ? `r.querySelector(".tree-label")?.textContent === ${lit(label)}`
      : `r.querySelector(".om-detail")?.textContent === ${lit(detail)}`})`);
  };
  /** Waits for the rows to have (or not have) an entry; else the failure says `why`. */
  const rows = async (filter, want, present, why) => {
    const ok = await until(why, async () => (await omHas(filter, want)) === present, 10000).then(() => true, () => false);
    if (!ok) fail(why);
    return ok;
  };
  try {
    // Saved first: a knight, a custom unit, a trigger, a variable and a sound.
    await k.tool("place_objects", { objects: [{ id: "hkni", x: 512, y: 0 }], ignoreRoom: true });
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Om Live Unit" })).id;
    await k.tool("create_script_trigger", { name: "Om Live Trigger", script: "" });
    await k.tool("add_trigger_variable", { name: "OmLiveVar", type: "integer" });
    await k.tool("add_region", { name: "Om Live Region", left: -512, bottom: -512, right: -256, top: -256 });
    const sound = {
      name: "gg_snd_omlive", file: "war3mapImported\\omlive.wav", eaxEffect: "DefaultEAXON", flags: 16, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_omlive", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3map.w3s.json", ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [sound] }))}); await w3.workspace.refresh(); })()`);
    await k.save();
    await run("w3.objectManager.refresh");
    for (const [filter, want, what] of [["hkni", { detail: "hkni" }, "the knight"], [`${unit} ←`, "Om Live Unit", "the custom unit"], ["Om Live Trigger", "Om Live Trigger", "the trigger"],
      ["OmLiveVar", "OmLiveVar", "the variable"], ["omlive", "omlive", "the sound"], ["Om Live", "Om Live Region", "the region"]]) await rows(filter, want, true, `the Object Manager doesn't list ${what} after saving`);

    // ---- Unused only: variables, regions and imports as well as custom objects. A custom script text uses one variable and
    // one region (saved); an import the sound names is used, another nothing names is not. ----
    {
      await k.tool("add_trigger_variable", { name: "UnusedProbeUsed", type: "integer" });
      await k.tool("add_trigger_variable", { name: "UnusedProbeFree", type: "integer" });
      await k.tool("add_region", { name: "Probe Used", left: 256, bottom: 256, right: 320, top: 320 });
      await k.tool("add_region", { name: "Probe Free", left: 384, bottom: 256, right: 448, top: 320 });
      await k.tool("create_script_trigger", { name: "Unused Probe", script: "function Trig_Unused_Probe_Actions takes nothing returns nothing\n    set udg_UnusedProbeUsed = 1\n    call RemoveRect(gg_rct_Probe_Used)\nendfunction\n" });
      await page.evaluate(`(async () => {
        await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 13, path: "war3mapImported\\omlive.wav" }, { flags: 13, path: "war3mapImported\\probe_free.blp" }] }))});
        await w3.workspace.writeBytes("map/war3mapImported/omlive.wav", new Uint8Array([1, 2, 3]));
        await w3.workspace.writeBytes("map/war3mapImported/probe_free.blp", new Uint8Array([4, 5, 6]));
        await w3.workspace.refresh();
      })()`);
      await k.save();
      await run("w3.objectManager.refresh");
      await page.evaluate(`w3.views.show("objectManager")`);
      const unusedRows = async () => {
        await page.evaluate(`(() => { const s = document.querySelector(".om-search"); if (s && s.value) { s.value = ""; s.dispatchEvent(new Event("input")); } const b = document.querySelector(".om-filter input"); if (b && !b.checked) b.click(); })()`);
        return page.evaluate(`[...document.querySelectorAll(".om-row")].filter((r) => r.querySelector(".om-unused")).map((r) => r.querySelector(".tree-label")?.textContent)`);
      };
      const want = ["UnusedProbeFree", "Probe Free", "war3mapImported\\probe_free.blp", "OmLiveVar", "Om Live Region", "Om Live Unit"], not = ["UnusedProbeUsed", "Probe Used", "war3mapImported\\omlive.wav", "Om Live Trigger"];
      let got = [];
      await until("the unused rows", async () => (got = await unusedRows()).includes("Probe Free") && got.includes("Unused Probe") === false, 15000).catch(() => {});
      for (const l of want) if (!got.includes(l)) fail(`Unused only doesn't list ${l} (it lists ${lit(got)})`);
      for (const l of not) if (got.includes(l)) fail(`Unused only lists ${l}, which something uses`);
      const tip = await page.evaluate(`document.querySelector(".om-filter")?.title ?? ""`);
      if (!/Variables, regions and cameras/.test(tip) || !/Imports/.test(tip) || !/Unsaved changes count/.test(tip) || /counts as saved/.test(tip)) fail(`the filter's tooltip doesn't say what counts: ${lit(tip)}`);

      // ---- Unsaved changes in the Import Manager, Map Properties and the Trigger Editor show without saving. ----
      const summary = async () => (await run("w3.objectManager.summary")).r ?? [];
      const unusedNow = async (label, present, why) => {
        let got = [];
        const ok = await until(why, async () => ((got = await unusedRows()).includes(label)) === present, 15000).then(() => true, () => false);
        if (!ok) fail(`${why} (unused rows: ${lit(got)})`);
      };
      // An import taken off the list in the open Import Manager: no longer a row.
      await page.evaluate(`w3.commands.execute("w3.imports.open")`);
      await until("the Import Manager", () => page.evaluate(`/war3map\\.imp/.test(w3.editors.activePath() ?? "")`), 20000).catch(() => fail("the Import Manager didn't open"));
      await page.evaluate(`(() => { window.__omImpKept = { pick: w3.window.showWarning }; w3.window.showWarning = async (m, ...b) => b[0]; return true; })()`);
      const rm = await run("w3.imports.removePath", "war3mapImported\\probe_free.blp");
      if (rm.e) fail(`removing an import in the Import Manager: ${rm.e}`);
      else {
        await unusedNow("war3mapImported\\probe_free.blp", false, "after an import was removed in the open Import Manager the Object Manager still lists it as an unused import");
        await run("workbench.undo");
        await unusedNow("war3mapImported\\probe_free.blp", true, "after undoing the removal the Object Manager doesn't list the import again");
      }
      await page.evaluate(`(() => { if (window.__omImpKept) w3.window.showWarning = window.__omImpKept.pick; })()`);
      // A map name typed in Map Properties (not saved): the Map Summary has it.
      const nameBox = `(() => { const l = [...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name"); return l?.querySelector("input, textarea"); })()`;
      const typeName = (v) => page.evaluate(`(() => { const e = ${nameBox}; if (!e) return false; e.value = ${lit(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
      await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
      await until("Map Properties' name box", async () => await page.evaluate(`${nameBox} != null`), 20000).catch(() => fail("Map Properties has no name box"));
      const oldName = await page.evaluate(`${nameBox}?.value ?? ""`);
      await typeName("Om Live Map Name");
      if (!(await soon(() => page.evaluate(`w3.editors.isDirty("map/war3map.w3i.json")`)))) fail("typing the map name left Map Properties unchanged (the next checks need an unsaved change)");
      if (!(await until("the name", async () => (await summary()).some(([a, b]) => a === "Map Name" && b === "Om Live Map Name"), 15000).then(() => true, () => false))) {
        fail(`the Map Summary doesn't show the map name typed in Map Properties (unsaved): ${lit(await summary())}`);
      }
      await typeName(oldName);
      if (!(await until("the old name", async () => !(await summary()).some(([a, b]) => a === "Map Name" && b === "Om Live Map Name"), 15000).then(() => true, () => false))) fail("after the name was typed back in Map Properties the Map Summary still has the other");
      await k.save();
      // A trigger's script typed to use one variable and no longer the other (Trigger Editor, not saved).
      const original = "function Trig_Unused_Probe_Actions takes nothing returns nothing\n    set udg_UnusedProbeUsed = 1\n    call RemoveRect(gg_rct_Probe_Used)\nendfunction\n";
      const typeScript = async (text) => {
        await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Unused Probe")`);
        await until("the trigger's code", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Unused Probe" && !!document.querySelector(".trig-code .cm-content")`), 20000).catch(() => fail("the Trigger Editor didn't show the Unused Probe trigger"));
        await page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${lit(text)} } }); })()`);
      };
      await typeScript("function Trig_Unused_Probe_Actions takes nothing returns nothing\n    set udg_UnusedProbeFree = 1\nendfunction\n");
      await unusedNow("UnusedProbeFree", false, "a trigger script using a variable (unsaved) still leaves it listed as unused");
      await unusedNow("UnusedProbeUsed", true, "a trigger script no longer using a variable (unsaved) doesn't list it as unused");
      await unusedNow("Probe Used", true, "a trigger script no longer using a region (unsaved) doesn't list it as unused");
      await typeScript(original);
      await unusedNow("UnusedProbeFree", true, "after the trigger script was typed back the variable isn't unused again");
      await unusedNow("UnusedProbeUsed", false, "after the trigger script was typed back the other variable is still unused");
      await k.save();
      await page.evaluate(`(() => { const b = document.querySelector(".om-filter input"); if (b?.checked) b.click(); })()`);
    }

    // ---- A placed unit, deleted in the terrain editor (Delete key), undone, redone; the editor closed unsaved. ----------
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await k.tab("Select");
    await k.look(512, 0, { id: "hkni", x: 512, y: 0 });
    await k.focusMap();
    await k.hands.key("Delete", "Delete", 46);
    await until("the knight deleted", async () => !(await page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).placedObjects()?.units ?? []).some((u) => u.id === "hkni"))()`)), 10000)
      .catch(() => fail("the Delete key didn't delete the selected knight"));
    if (await rows("hkni", { detail: "hkni" }, false, "after the knight was deleted in the terrain editor (unsaved) the Object Manager still lists it")) {
      await run("workbench.undo");
      await rows("hkni", { detail: "hkni" }, true, "after undoing the knight's deletion the Object Manager doesn't list it");
      await run("workbench.redo");
      await rows("hkni", { detail: "hkni" }, false, "after redoing the knight's deletion the Object Manager still lists it");
    }
    await page.evaluate(`w3.editors.close("map/war3map.w3e.txt")`);
    await rows("hkni", { detail: "hkni" }, true, "after the terrain editor closed unsaved the Object Manager doesn't list the saved knight");

    // ---- A placed unit deleted from the Object Manager's menu (Delete Object): through the terrain editor's edit path,
    // so the open view loses it, Ctrl+Z (workbench.undo) brings it back, and the saved file is then byte-identical. ----
    {
      const unitsFile = join(k.root, "map", "war3mapUnits.doo.json");
      const before = readFileSync(unitsFile, "utf8");
      const knights = () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).placedObjects()?.units ?? []).filter((u) => u.id === "hkni").length)()`);
      await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
      await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
      await until("the knight in the open editor", async () => (await knights()) === 1, 20000).catch(() => fail("the open terrain editor doesn't hold the saved knight"));
      await omHas("(512, 0)", "(512, 0)");
      // Properties… selects the placed knight in the terrain editor, whose Selection panel holds its properties.
      const shownProps = await contextMenuItem(page, ".om-row", "(512, 0)", "Properties…");
      if (shownProps) fail(`Properties… (placed unit): ${shownProps}`);
      else if (!(await until("the properties panel", () => page.evaluate(`!!document.querySelector(".terrain-props")`), 15000).then(() => true, () => false))) fail("Properties… (placed unit) didn't show the Selection panel's properties in the terrain editor");
      await omHas("(512, 0)", "(512, 0)");
      const why = await contextMenuItem(page, ".om-row", "(512, 0)", "Delete Object");
      if (why) fail(`Delete Object (placed unit): ${why}`);
      else {
        if (!(await until("the knight deleted", async () => (await knights()) === 0, 10000).then(() => true, () => false))) fail("Delete Object (placed unit) left the knight in the open terrain editor");
        await rows("hkni", { detail: "hkni" }, false, "after Delete Object (placed unit, unsaved) the Object Manager still lists it");
        await k.save();
        if (k.units().some((u) => u.id === "hkni")) fail("after Delete Object (placed unit) and saving, the saved units still hold the knight");
        const undone = await run("workbench.undo");
        if (undone.e) fail(`undo after Delete Object (placed unit): ${undone.e}`);
        if (!(await until("the knight back", async () => (await knights()) === 1, 10000).then(() => true, () => false))) fail("Ctrl+Z after Delete Object (placed unit) didn't bring the knight back");
        await k.save();
        if (readFileSync(unitsFile, "utf8") !== before) fail("after Delete Object (placed unit), Ctrl+Z and saving, war3mapUnits.doo.json isn't what it was");
        await omHas("", "");
      }
      await page.evaluate(`w3.editors.close("map/war3map.w3e.txt")`);
    }

    // ---- The same with the terrain editor closed: the command opens it and waits for the placed objects. ----
    {
      await k.tool("place_objects", { objects: [{ id: "hkni", x: 768, y: 0 }], ignoreRoom: true });
      await k.save();
      const knightAt768 = (units) => units.some((u) => u.id === "hkni" && u.position?.[0] === 768);
      if (!knightAt768(k.units())) fail("the knight at 768 wasn't saved before Delete Object (terrain editor closed)");
      await page.evaluate(`w3.editors.close("map/war3map.w3e.txt")`);
      const del = await run("w3.terrain.deletePlaced", 768, 0, { id: "hkni" });
      if (del.e) fail(`Delete Object (placed unit) with the terrain editor closed: ${del.e}`);
      else if (!(await until("the knight gone", () => page.evaluate(`(async () => !((await w3.services.get("w3.terrain")).placedObjects()?.units ?? []).some((u) => u.id === "hkni" && u.position?.[0] === 768))()`), 10000).then(() => true, () => false))) fail("Delete Object (placed unit) with the terrain editor closed left the knight");
      await k.save();
      if (knightAt768(k.units())) fail("Delete Object (placed unit) with the terrain editor closed: the saved units still hold the knight at 768");
      await page.evaluate(`w3.editors.close("map/war3map.w3e.txt")`);
    }

    // ---- A region renamed by typing in the Regions tab's name box (Enter) and deleted with its Delete button: edits by
    // hand, not through the Object Manager, which nothing but the terrain editor's own edit event tells of. ------------
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await k.tab("Regions");
    // The list is filled once the editor has the map's regions, which a busy machine gives later than the tab.
    const chosen = await soon(() => page.evaluate(`(() => {
      const s = [...document.querySelectorAll("select")].find((e) => e.options[0]?.textContent === "Go to region…" && e.offsetParent !== null);
      const o = s && [...s.options].find((x) => x.textContent === "Om Live Region");
      if (!o) return false;
      s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`), 20000);
    if (!chosen) fail(`the Regions tab's Go to region list has no Om Live Region: ${lit(await page.evaluate(`[...document.querySelectorAll("select")].filter((e) => e.options[0]?.textContent === "Go to region…").map((e) => [e.offsetParent !== null, [...e.options].map((o) => o.textContent)])`))}`);
    else if (!(await until("the region's name box", () => page.evaluate(`document.querySelector("input.terrain-region-name")?.value === "Om Live Region"`), 10000).then(() => true, () => false))) fail("choosing Om Live Region in the Regions tab shows no name box with its name");
    else {
      await k.hands.click("input.terrain-region-name");
      await k.hands.key("a", "KeyA", 65, 2);
      await k.hands.type("Om Live Typed");
      await k.hands.key("Enter", "Enter", 13);
      if (!(await soon(() => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)))) fail("typing a region's name and Enter left the terrain editor without the change");
      if (await rows("Om Live", "Om Live Typed", true, "after a region was renamed by typing in the Regions tab (unsaved) the Object Manager doesn't show the new name")) {
        await rows("Om Live", "Om Live Region", false, "after a region was renamed by typing in the Regions tab (unsaved) the Object Manager still shows the old name");
      }
      const removed = await page.evaluate(`(() => { const b = [...document.querySelectorAll(".terrain-region-panel button")].find((e) => e.textContent === "Delete"); if (!b) return false; b.click(); return true; })()`);
      if (!removed) fail("the Regions tab shows no Delete button for the selected region");
      else await rows("Om Live", "Om Live Typed", false, "after a region was deleted with the Regions tab's Delete button (unsaved) the Object Manager still lists it");
    }
    await page.evaluate(`w3.editors.close("map/war3map.w3e.txt")`);
    await rows("Om Live", "Om Live Region", true, "after the terrain editor closed unsaved the Object Manager doesn't list the saved region");

    // ---- A custom unit: Rename Object in the Object Manager's menu, deleted in the Object Editor, undone; closed unsaved.
    await answer("Om Live Renamed");
    if (await rows(`${unit} ←`, "Om Live Unit", true, "the Object Manager doesn't list the saved custom unit (its rename block can't run)")) {
      const why = await contextMenuItem(page, ".om-row", "Om Live Unit", "Rename Object");
      if (why) fail(`Rename Object (custom unit): ${why}`);
      if (!(await soon(() => page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)))) fail("Rename Object (custom unit) left the Object Editor without the change");
      await rows(`${unit} ←`, "Om Live Renamed", true, "after Rename Object (custom unit, unsaved) the Object Manager doesn't show the new name");
      const del = await run("w3.objectEditor.objectAction", "w3u", unit, "delete");
      if (del.e || del.r !== true) fail(`deleting the custom unit in the Object Editor: ${lit(del)}`);
      await rows(`${unit} ←`, "Om Live Renamed", false, "after the custom unit was deleted in the Object Editor (unsaved) the Object Manager still lists it");
      await run("workbench.undo");
      await rows(`${unit} ←`, "Om Live Renamed", true, "after undoing the custom unit's deletion the Object Manager doesn't list it");
      await page.evaluate(`w3.editors.close("map/war3map.w3u.json")`);
      await rows(`${unit} ←`, "Om Live Unit", true, "after the Object Editor closed unsaved the Object Manager doesn't show the saved name");
    }

    // ---- A trigger and a variable: Rename Object in the menu, deleted in the Trigger Editor, undone; closed unsaved. ----
    await answer("Om Live Moved");
    if (await rows("Om Live Trigger", "Om Live Trigger", true, "the Object Manager doesn't list the saved trigger (its rename block can't run)")) {
      const why = await contextMenuItem(page, ".om-row", "Om Live Trigger", "Rename Object");
      if (why) fail(`Rename Object (trigger): ${why}`);
      await rows("Om Live", "Om Live Moved", true, "after Rename Object (trigger, unsaved) the Object Manager doesn't show the new name");
      await rows("Om Live", "Om Live Trigger", false, "after Rename Object (trigger, unsaved) the Object Manager still shows the old name");
      const del = await run("w3.triggers.itemAction", "trigger", "Om Live Moved", "delete");
      if (del.e || del.r !== true) fail(`deleting the trigger in the Trigger Editor: ${lit(del)}`);
      await rows("Om Live", "Om Live Moved", false, "after the trigger was deleted in the Trigger Editor (unsaved) the Object Manager still lists it");
      await run("workbench.undo");
      await rows("Om Live", "Om Live Moved", true, "after undoing the trigger's deletion the Object Manager doesn't list it");
      const delVar = await run("w3.triggers.itemAction", "variable", "OmLiveVar", "delete");
      if (delVar.e || delVar.r !== true) fail(`deleting the variable in the Trigger Editor: ${lit(delVar)}`);
      await rows("OmLiveVar", "OmLiveVar", false, "after the variable was deleted in the Trigger Editor (unsaved) the Object Manager still lists it");
      await page.evaluate(`w3.editors.close("map/triggers")`);
      await rows("Om Live", "Om Live Trigger", true, "after the Trigger Editor closed unsaved the Object Manager doesn't show the saved trigger");
      await rows("OmLiveVar", "OmLiveVar", true, "after the Trigger Editor closed unsaved the Object Manager doesn't list the saved variable");
    }

    // ---- A sound: renamed in the Sound Editor, undone, redone; closed unsaved. ------------------------------------------
    const ren = await run("w3.sounds.soundAction", "gg_snd_omlive", "rename", "omlive_two");
    if (ren.e || ren.r !== true) fail(`renaming the sound in the Sound Editor: ${lit(ren)}`);
    if (await rows("omlive", "omlive_two", true, "after the sound was renamed in the Sound Editor (unsaved) the Object Manager doesn't show the new name")) {
      await rows("omlive", "omlive", false, "after the sound was renamed in the Sound Editor (unsaved) the Object Manager still shows the old name");
      await run("workbench.undo");
      await rows("omlive", "omlive", true, "after undoing the sound's rename the Object Manager doesn't show the old name");
      await run("workbench.redo");
      await rows("omlive", "omlive_two", true, "after redoing the sound's rename the Object Manager doesn't show the new name");
    }
    await page.evaluate(`w3.editors.close("map/war3map.w3s.json")`);
    await rows("omlive", "omlive", true, "after the Sound Editor closed unsaved the Object Manager doesn't show the saved sound");
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail(`closing the editors left unsaved files: ${await page.evaluate(`w3.editors.unsavedPaths().join(", ")`)}`);

    // ---- Two Sound Editors (the json file, a raw w3s): the Object Manager lists the sounds of the one that is shown. ----
    {
      const raw = { ...sound, name: "gg_snd_omraw", variableName: "gg_snd_omraw", file: "war3mapImported\\omraw.wav" };
      await page.evaluate(`w3.backend.invoke("codec_write", { root: ${lit(k.root)}, path: "map/war3map.w3s", text: ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [raw] }))} }).then(() => w3.workspace.refresh())`);
      const show = (path) => page.evaluate(`w3.editors.open(${lit(path)}, "w3.soundEditor")`);
      await show("map/war3map.w3s");
      await until("the raw sound editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3s"`), 20000).catch(() => fail("the raw Sound Editor didn't open"));
      await show("map/war3map.w3s.json");
      await until("the json sound editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3s.json"`), 20000).catch(() => fail("the json Sound Editor didn't open"));
      await rows("omlive", "omlive", true, "two Sound Editors open, the json one shown: the Object Manager doesn't list its sound");
      await rows("omraw", "omraw", false, "two Sound Editors open, the json one shown: the Object Manager lists the other one's sound");
      await show("map/war3map.w3s");
      await rows("omraw", "omraw", true, "switched to the raw Sound Editor: the Object Manager doesn't list its sound");
      await rows("omlive", "omlive", false, "switched to the raw Sound Editor: the Object Manager still lists the json editor's sound");
      await show("map/war3map.w3s.json");
      await rows("omlive", "omlive", true, "switched back to the json Sound Editor: the Object Manager doesn't list its sound");
      await page.evaluate(`w3.editors.close("map/war3map.w3s"); w3.editors.close("map/war3map.w3s.json")`);
    }

    // ---- While filtering, a click on a group row leaves it as it was: closed once the filter is cleared. -----------------
    await omHas("Om Live", "Om Live Trigger");
    const clicked = await page.evaluate(`(() => { const r = [...document.querySelectorAll(".om-row")].find((e) => e.querySelector(".tree-label")?.textContent.startsWith("Triggers (")); if (!r) return false; r.click(); return true; })()`);
    if (!clicked) fail("filtered to Om Live, the Object Manager has no Triggers group");
    await omHas("", "Om Live Trigger");
    const groupRow = await page.evaluate(`(() => { const r = [...document.querySelectorAll(".om-row")].find((e) => e.querySelector(".tree-label")?.textContent.startsWith("Triggers (")); return r ? r.querySelector(".tree-icon").textContent : null; })()`);
    const triggerShown = await omHas("", "Om Live Trigger");
    if (groupRow !== "▸" || triggerShown) fail(`a click on the Triggers group while filtering opened it behind the filter (its icon ${lit(groupRow)}, its trigger ${triggerShown ? "shown" : "hidden"} without the filter)`);
  } finally {
    await page.evaluate(`(() => { const s = document.querySelector(".om-search"); if (s) { s.value = ""; s.dispatchEvent(new Event("input")); } })()`).catch(() => {});
    await page.evaluate(`(() => { const k = window.__omLiveKept; if (k) { w3.window.inputBox = k.input; w3.window.askDelete = k.ask; } })()`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A value committed with Tab (or a click on the next field) leaves the focus on the next field: the detail is drawn
 *  again after the commit, and the field the user went to must be the one that has the focus afterwards. */
async function objectFieldFocus(page, found) {
  const fail = (what) => found.push(`object field focus: ${what}`);
  const k = await heightKit(page, "FieldFocus");
  try {
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Focus Unit" })).id;
    await k.save();
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    const input = ".obj-table .obj-value-cell input:not(.color-tools-picker)";
    await until("the unit's fields", () => page.evaluate(`document.querySelectorAll(${lit(input)}).length > 5`), 30000);
    const where = () => page.evaluate(`(() => { const a = document.activeElement; return { tag: a?.tagName, cls: a?.className ?? "", inTable: !!a?.closest?.(".obj-table"), field: a?.closest?.("tr")?.querySelector("code")?.textContent ?? null }; })()`);
    // Tab out of a changed field: the next control of the table has the focus, not the pane.
    const first = await page.evaluate(`(() => { const i = document.querySelector(${lit(input)}); return i.closest("tr").querySelector("code")?.textContent ?? ""; })()`);
    await k.hands.click(input);
    await k.hands.key("a", "KeyA", 65, 2);
    await k.hands.type("321");
    await page.evaluate(`void (window.__tabbed = document.activeElement)`);
    await k.hands.key("Tab", "Tab", 9);
    await until("focus left the field", () => page.evaluate(`document.activeElement !== window.__tabbed`), 5000);
    await page.evaluate(`new Promise((r) => setTimeout(r, 300))`);
    const at = await where();
    if (!at.inTable) fail(`after Tab out of ${first} the focus is on ${at.tag}.${at.cls}, not on a control of the field table`);
    // A click on another field after a change: that field has the focus.
    await k.hands.click(input);
    await k.hands.key("a", "KeyA", 65, 2);
    await k.hands.type("322");
    await page.evaluate(`window.__second = document.querySelectorAll(${lit(input)})[1]`);
    const secondField = await page.evaluate(`window.__second.closest("tr").querySelector("code")?.textContent ?? ""`);
    await page.evaluate(`window.__second.setAttribute("data-focus-probe", "1")`);
    await k.hands.click(`${input}[data-focus-probe]`);
    await page.evaluate(`new Promise((r) => setTimeout(r, 300))`);
    const clicked = await where();
    if (clicked.field !== secondField) fail(`after a change, a click on ${secondField} leaves the focus on ${lit(clicked)}`);
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

async function objectOneFile(page, found) {
  const fail = (what) => found.push(`object one file: ${what}`);
  const k = await heightKit(page, "OneFile");
  try {
    const make = async (name) => JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name })).id;
    const unit = await make("One File A"), other = await make("One File B");
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "uhpm", value: 500 }] });
    await k.tool("set_object_fields", { kind: "units", id: other, changes: [{ field: "uhpm", value: 600 }] });
    await k.save();
    const dir = join(k.root, "map", "objects");
    const files = () => new Map(readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll("\\", "/"))
      .filter((f) => statSync(join(dir, f)).isFile()).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
    const idOf = (text) => { try { const o = JSON.parse(text); return o.id ?? o.base ?? null; } catch { return null; } };
    const first = files();
    if ([...first.keys()].filter((f) => f.startsWith("units/custom/")).length !== 2) fail(`control: the two units made ${lit([...first.keys()])}`);
    // Edits `field` of `id` in the Object Editor, saves, and gives what changed in map/objects/.
    const edit = async (id, field, value) => {
      const was = files();
      await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(id)})`);
      await until(`${id}'s fields`, () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`
        + ` || !!document.querySelector("input.obj-field-search")`), 30000);
      await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = ${lit(field)}; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
      await until(`the field ${field}`, () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
      await page.evaluate(`(() => { const i = document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)"); i.value = ${lit(value)}; i.dispatchEvent(new Event("change")); })()`);
      await k.save();
      const now = files();
      return [...new Set([...was.keys(), ...now.keys()])].filter((f) => was.get(f) !== now.get(f))
        .map((f) => ({ f, how: !was.has(f) ? "added" : !now.has(f) ? "removed" : "changed", id: idOf(now.get(f) ?? ""), text: now.get(f) ?? "" }));
    };
    const only = (what, changes, how, id, holds) => {
      if (changes.length !== 1 || changes[0].how !== how || changes[0].id !== id || !changes[0].text.includes(holds)) {
        fail(`${what} should have ${how} ${id}'s file alone: ${lit(changes.map((c) => `${c.how} ${c.f}`))}`);
      }
    };
    only("hit points", await edit(unit, "uhpm", "777"), "changed", unit, "777");
    only("the name", await edit(unit, "unam", "One File Renamed"), "changed", unit, "One File Renamed");
    only("a standard unit's first change", await edit("hfoo", "uhpm", "888"), "added", "hfoo", "888");
    // Another unit's file changed outside (a pull) while the editor has an unsaved change: the save takes it in
    // without asking, writes the editor's own unit alone and leaves the pulled file as it is.
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until(`${unit}'s fields`, () => page.evaluate(`!!document.querySelector("input.obj-field-search")`), 30000);
    await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = "uhpm"; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    await until("the field uhpm", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
    // The field filter doesn't build the rows again: the row kept through a wider filter is the same element.
    await page.evaluate(`window.__fieldRow = document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)")`);
    await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = ""; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    await until("the unfiltered fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length > 10`), 5000);
    if (!(await page.evaluate(`document.contains(window.__fieldRow)`))) fail("clearing the field filter built the field rows again (the kept row is gone)");
    await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = "uhpm"; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    await until("the field uhpm again", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
    if (!(await page.evaluate(`document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)") === window.__fieldRow`))) fail("filtering the fields again shows another row than the one kept");
    await page.evaluate(`(() => { const i = document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)"); i.value = "999"; i.dispatchEvent(new Event("change")); })()`);
    const theirs = [...files().keys()].find((f) => f.startsWith("units/custom/") && idOf(files().get(f)) === other);
    writeFileSync(join(dir, theirs), files().get(theirs).replace("600", "650"));
    const pulled = files();
    await page.evaluate(`(() => { window.__ofConfirm = w3Workbench.editors.confirm; window.__ofAsked = [];
      w3Workbench.editors.confirm = async (m) => { window.__ofAsked.push(String(m)); return "Cancel"; }; })()`);
    await k.save();
    const asked = await page.evaluate(`window.__ofAsked`);
    if (asked.length) fail(`saving over another unit's outside change asked ${lit(asked)}`);
    await page.evaluate(`w3Workbench.editors.confirm = window.__ofConfirm`);
    const after = files();
    const touched = [...new Set([...pulled.keys(), ...after.keys()])].filter((f) => pulled.get(f) !== after.get(f));
    if (touched.length !== 1 || idOf(after.get(touched[0]) ?? "") !== unit || !after.get(touched[0]).includes("999")) fail(`the save after a pull should have written ${unit}'s file alone: ${lit(touched)}`);
    if (!after.get(theirs)?.includes("650")) fail("the save lost the pulled hit points");
    // Check Objects: a merge conflict left in an object file is listed at its file and line.
    await page.evaluate(`w3.editors.closeAll()`);
    const clean = await page.evaluate(`w3.commands.execute("w3.problems.checkObjects")`);
    if (!clean || clean.problems.length) fail(`control: Check Objects on a sound project gave ${lit(clean?.problems ?? clean)}`);
    const kept = files().get(theirs);
    const [head, ...rest] = kept.split("\n");
    writeFileSync(join(dir, theirs), [head, "<<<<<<< HEAD", ...rest].join("\n"));
    await page.evaluate(`w3.workspace.refresh()`);
    const group = await page.evaluate(`w3.commands.execute("w3.problems.checkObjects")`);
    const listed = (group?.problems ?? []).map((p) => `${p.severity} ${p.location}: ${p.message}`);
    if (listed.length !== 1 || !listed[0].startsWith(`error map/objects/${theirs}:2: `) || !/merge conflict markers/.test(listed[0])) fail(`Check Objects on a conflicted file gave ${lit(listed)}`);
    writeFileSync(join(dir, theirs), kept);
    await page.evaluate(`w3.workspace.refresh()`);
    // Source Control: a changed object file is listed with the object's name, and its diff says which field changed.
    const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args],
      { cwd: k.root, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(k.root) } });
    const commands = [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "objects"]];
    if (commands.some((c) => git(...c).status !== 0)) return fail("control: the scratch repository couldn't be made");
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "uhpm", value: 779 }] });
    await k.save();
    await page.evaluate(`w3.commands.execute("w3.scm.show")`);
    const rowOf = `[...document.querySelectorAll(".scm-row")].find((r) => r.querySelector(".scm-name")?.textContent === ${lit(`${unit}.json`)})`;
    const label = () => page.evaluate(`${rowOf}?.querySelector(".scm-object")?.textContent ?? null`);
    await until("the object's name in the changes list", async () => (await label())?.trim() === "One File Renamed (unit)", 20000)
      .catch(async () => fail(`the changed object file's row says ${lit(await label())}`));
    await page.evaluate(`${rowOf}?.click()`);
    const summary = () => page.evaluate(`[...document.querySelectorAll(".diff-objects")].find((d) => d.offsetParent !== null)?.textContent ?? null`);
    await until("the diff's object summary", async () => /Objects: 1 changed.*One File Renamed.*uhpm.*779/s.test((await summary()) ?? ""), 20000)
      .catch(async () => fail(`the object file's diff says ${lit(await summary())}`));
    // A GUI trigger's diff says what happened to the trigger: its last action gone, and it starts off now.
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const triggerFile = existsSync(join(k.root, "map", "triggers")) ? walk(join(k.root, "map", "triggers")).find((f) => f.endsWith(".gui.json") && JSON.parse(readFileSync(f, "utf8")).ecas?.some((e) => e.kind === 2)) : undefined;
    if (!triggerFile) fail("control: the new map has no GUI trigger with an action to change");
    else {
      const trigger = JSON.parse(readFileSync(triggerFile, "utf8"));
      const gone = trigger.ecas.filter((e) => e.kind === 2).pop();
      trigger.ecas.splice(trigger.ecas.lastIndexOf(gone), 1);
      trigger.initiallyOff = true;
      writeFileSync(triggerFile, `${JSON.stringify(trigger, null, 2)}\n`);
      await page.evaluate(`w3.workspace.refresh()`);
      const rel = relative(k.root, triggerFile).split("\\").join("/");
      await page.evaluate(`void w3.editors.open(${lit(`w3:diff:${rel}`)})`);
      const told = () => page.evaluate(`[...document.querySelectorAll(".diff-triggers")].find((d) => d.offsetParent !== null)?.textContent ?? null`);
      const want = new RegExp(`Trigger: .*\\(was \\d+\\).*initially on: true → false.*action ${gone.name}`, "s");
      await until("the diff's trigger summary", async () => want.test((await told()) ?? ""), 20000)
        .catch(async () => fail(`the trigger file's diff says ${lit(await told())}, not that ${gone.name} is gone and the trigger starts off`));
    }
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`(() => { if (window.__ofConfirm) w3Workbench.editors.confirm = window.__ofConfirm; w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

async function objectValueRange(page, found) {
  const fail = (what) => found.push(`object value range: ${what}`);
  const k = await heightKit(page, "ValueRange");
  await page.evaluate(`(() => { window.__ovrWarn = w3.window.showWarning; window.__ovrWarnings = []; w3.window.showWarning = async (m) => { window.__ovrWarnings.push(String(m)); }; })()`);
  try {
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Smoke Range" })).id;
    // Something set by hand first, so the file holds the unit's mods.
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "uhpm", value: 500 }, { field: "ucol", value: 20 }] });
    await k.save();
    const w3uNow = () => JSON.stringify(k.read("war3map.w3u.json"));
    const before = w3uNow();
    const refusedBy = (changes) => k.tool("set_object_fields", { kind: "units", id: unit, changes }).then(() => null, (e) => e.message);
    const intWhy = await refusedBy([{ field: "uhpm", value: 99999999999 }]);
    if (!/range of a whole number/.test(intWhy ?? "")) fail(`set_object_fields with hit points 99999999999 gave ${lit(intWhy)}`);
    const realWhy = await refusedBy([{ field: "ucol", value: 1e39 }]);
    if (!/range of a real number/.test(realWhy ?? "")) fail(`set_object_fields with collision 1e39 gave ${lit(realWhy)}`);
    // Typed in the Object Editor.
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the unit's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000).catch(() => fail("the Object Editor shows no fields"));
    const type = async (field, v) => {
      await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = ${lit(field)}; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
      await until(`the field ${field}`, () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000).catch(() => fail(`the field filter doesn't find ${field} alone`));
      return page.evaluate(`(() => { const i = document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)"); i.value = ${lit(v)}; i.dispatchEvent(new Event("change")); return document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)")?.classList.contains("invalid") ?? null; })()`);
    };
    if ((await type("uhpm", "99999999999")) !== true) fail("typing 99999999999 into hit points wasn't refused");
    if ((await type("ucol", "1e39")) !== true) fail("typing 1e39 into collision wasn't refused");
    const warnings = await page.evaluate(`window.__ovrWarnings.slice()`);
    if (!warnings.some((w) => /^99999999999 is past the range of a whole number/.test(w))) fail(`typed 99999999999 warned ${lit(warnings)}`);
    if (!warnings.some((w) => /^1e39 is past the range of a real number/.test(w))) fail(`typed 1e39 warned ${lit(warnings)}`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)) fail("the refused values made the unit file unsaved");
    await k.save();
    if (w3uNow() !== before) fail("the refused values changed war3map.w3u.json");
    // The control: a value in range is taken, so the refusals above aren't the editor refusing everything.
    if ((await type("uhpm", "2147483647")) !== false) fail("typing 2147483647 into hit points was refused");
    await k.save();
    const mod = (k.read("war3map.w3u.json").custom.find((o) => o.id === unit)?.mods ?? []).find((m) => m.field === "uhpm");
    if (mod?.value !== 2147483647) fail(`typed 2147483647 left hit points at ${lit(mod?.value)}`);
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`(() => { w3.window.showWarning = window.__ovrWarn; w3.editors.closeAll(); })()`).catch(() => {});
    // The new map's questions (heightKit) answered too.
    await restoreWindow(page);
  }
}

/** The Object Manager sees what the Object Editor sees: a unit that only war3mapSkin.w3u has (name and a field naming a
 *  main-file unit) is listed with its name, and deleting the main-file unit says the Skin-only one still names it.
 *  Control: neither is so before the Skin file is there. */
async function objectManagerSkin(page, found) {
  const fail = (what) => found.push(`object manager skin: ${what}`);
  const k = await heightKit(page, "OmSkin");
  const listed = () => page.evaluate(`(async () => {
    await w3.views.show("objectManager");
    const s = document.querySelector(".om-search");
    if (s && s.value !== "Om Skin Only") { s.value = "Om Skin Only"; s.dispatchEvent(new Event("input")); }
    return [...document.querySelectorAll(".om-row .tree-label")].some((l) => l.textContent === "Om Skin Only Unit");
  })()`);
  try {
    const main = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Om Main Unit" })).id;
    await k.save();
    await page.evaluate(`w3.commands.execute("w3.objectManager.refresh")`);
    await until("Om Main Unit listed", () => page.evaluate(`(async () => {
      await w3.views.show("objectManager");
      const s = document.querySelector(".om-search");
      if (s && s.value !== "Om Main") { s.value = "Om Main"; s.dispatchEvent(new Event("input")); }
      return [...document.querySelectorAll(".om-row .tree-label")].some((l) => l.textContent === "Om Main Unit");
    })()`), 10000).catch(() => fail("control: the Object Manager doesn't list the saved Om Main Unit (the rows aren't there to judge)"));
    if (await until("the rows", async () => !(await listed()), 10000).then(() => false, () => true)) fail("control: the Skin-only unit is listed before its file exists");
    const skin = { format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: "h0sk", mods: [
      { field: "unam", type: "string", value: "Om Skin Only Unit" }, { field: "uabi", type: "string", value: main }] }] };
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3mapSkin.w3u.json", ${lit(JSON.stringify(skin))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.commands.execute("w3.objectManager.refresh")`);
    await until("the Skin-only unit listed", listed, 10000).catch(() => fail("the Object Manager doesn't list the unit only war3mapSkin.w3u has"));
    const said = await k.tool("delete_object", { kind: "units", id: main });
    if (!/h0sk/.test(said)) fail(`deleting ${main}: its use by the Skin-only unit isn't found (${said})`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Object Editor's save when war3map.wts really can't be written (read-only file; not on Windows, not as root): the
 *  error names the strings, the tab stays dirty with the edit in it, and once the file is writable the next save
 *  writes the name (round 15). */
async function objectEditorWtsWriteFail(page, found) {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const fail = (what) => found.push(`Object Editor wts write failure: ${what}`);
  let strings = null;
  try {
    const k = await heightKit(page, "ObjEdWtsFail");
    const { hands } = k;
    strings = join(k.root, "map", "war3map.wts");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "TRIGSTR_001" }] });
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the object's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000);
    await hands.click("input.obj-field-search");
    await hands.type("unam");
    await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`); // the filter acts 150 ms after the last key
    const field = ".obj-table .obj-value-cell input:not(.color-tools-picker)";
    await until("the name field", () => page.evaluate(`document.querySelectorAll(${lit(field)}).length === 1`), 5000);
    const objects = "map/war3map.w3u.json";
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(objects)})`);
    await retype(hands, field, "Kept Name");
    chmodSync(strings, 0o444);
    try { writeFileSync(strings, readFileSync(strings)); return fail("war3map.wts can still be written after chmod (control)"); } catch { /* locked, as wanted */ }
    await k.clearToasts();
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (readFileSync(strings, "utf8").includes("Kept Name")) fail("the name got into the read-only war3map.wts");
    if (!/strings not saved/.test(await k.toasts())) fail(`no error after the failed write of war3map.wts: "${await k.toasts()}"`);
    if (!(await dirty())) fail("the object file is marked as saved although its strings weren't written");
    if ((await page.evaluate(`document.querySelector(${lit(field)})?.value`)) !== "Kept Name") fail("the typed name is gone from the field after the failed save");
    chmodSync(strings, 0o644);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (!readFileSync(strings, "utf8").includes("Kept Name")) fail("the edit was lost: the save after the file became writable didn't write the name");
    if (await dirty()) fail("the object file is still marked as changed after the retried save");
  } finally {
    if (strings) { try { chmodSync(strings, 0o644); } catch { /* gone */ } }
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Two dirty Object Editor tabs (units and items) whose objects share a string of war3map.wts: the first saves, then the
 *  second's save of the same string asks Overwrite / Keep theirs (editorsave.ts). Keep theirs leaves the first's text on
 *  disk; Overwrite writes the second's, and the first tab's later unsaved edit of another string stays and saves without
 *  a question. */
async function objectEditorWtsTwoTabs(page, found) {
  const fail = (what) => found.push(`Object Editor wts in two tabs: ${what}`);
  try {
    const k = await heightKit(page, "ObjEdTwoTabs");
    const { hands } = k;
    const strings = join(k.root, "map", "war3map.wts");
    const UNITS = "map/war3map.w3u.json", ITEMS = "map/war3map.w3t.json";
    const u1 = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    const u2 = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    const i1 = JSON.parse(await k.tool("create_object", { kind: "items", base: "ratc" })).id;
    const wtsWas = existsSync(strings) ? readDiskFile(strings, "utf8") : "";
    writeFileSync(strings, `${wtsWas.replace(/\s*$/, "")}${wtsWas.trim() ? "\r\n\r\n" : ""}STRING 900\r\n{\r\nShared Name\r\n}\r\n\r\nSTRING 901\r\n{\r\nSecond Name\r\n}\r\n`);
    await page.evaluate(`w3.workspace.refresh()`);
    await k.tool("set_object_fields", { kind: "units", id: u1, changes: [{ field: "unam", value: "TRIGSTR_900" }] });
    await k.tool("set_object_fields", { kind: "units", id: u2, changes: [{ field: "unam", value: "TRIGSTR_901" }] });
    await k.tool("set_object_fields", { kind: "items", id: i1, changes: [{ field: "unam", value: "TRIGSTR_900" }] });
    await settled(page);
    const text = (n) => new RegExp(`STRING ${n}\\r?\\n(?://[^\\n]*\\n)?\\{\\r?\\n([^]*?)\\r?\\n\\}`).exec(readDiskFile(strings, "utf8"))?.[1] ?? null;
    if (text(900) !== "Shared Name" || text(901) !== "Second Name") return fail(`the strings written for the check read ${lit([text(900), text(901)])} (control)`);
    const pane = ".editor-pane:not([hidden])";
    const field = `${pane} .obj-table .obj-value-cell input:not(.color-tools-picker)`;
    /** Opens `id` of `ext` in its tab, its fields filtered to the name; the name field's value. */
    const openName = async (ext, id) => {
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", ${lit(ext)}, ${lit(id)})`);
      // Its detail shown (the field search typed before may still filter its fields to the name).
      await until(`${id}'s fields`, () => page.evaluate(`(document.querySelector(${lit(`${pane} .obj-detail`)})?.textContent ?? "").includes(${lit(`${id} (based on`)}) && document.querySelectorAll(${lit(`${pane} .obj-table .obj-value-cell`)}).length > 0`), 30000)
        .catch(async (e) => { throw new Error(`${e.message} (tabs ${lit(await page.evaluate(`w3.editors.openPaths()`))}, in front ${await page.evaluate(`w3.editors.activePath()`)}, cells shown ${await page.evaluate(`document.querySelectorAll(${lit(`${pane} .obj-table .obj-value-cell`)}).length`)})`); });
      await settled(page);
      await retype(hands, `${pane} input.obj-field-search`, "unam");
      await until(`${id}'s name field`, () => page.evaluate(`document.querySelectorAll(${lit(field)}).length === 1`), 5000);
      return page.evaluate(`document.querySelector(${lit(field)}).value`);
    };
    const rename = async (ext, id, name) => { await openName(ext, id); await retype(hands, field, name); await settled(page); };
    const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
    await page.evaluate(`(() => { window.__twAsked = []; window.__twAnswer = undefined; window.__twWarn = w3.window.showWarning; w3.window.showWarning = async (m, ...a) => { if (/saved by another editor/.test(m)) { window.__twAsked.push({ m, a }); return window.__twAnswer; } return window.__twWarn(m, ...a); }; })()`);
    const asked = () => page.evaluate(`window.__twAsked.splice(0)`);
    const save = async (path, answer) => { await page.evaluate(`window.__twAnswer = ${lit(answer)}`); await page.evaluate(`w3.editors.save(${lit(path)})`); await settled(page); };
    const shown = await openName("w3u", u1);
    if (shown !== "Shared Name") return fail(`the unit's name field shows ${lit(shown)}, not its string's text (control)`);

    // 1. Keep theirs: the units tab's text stays on disk.
    await rename("w3u", u1, "From Units");
    await rename("w3t", i1, "From Items");
    if (!(await dirty(UNITS)) || !(await dirty(ITEMS))) return fail(`the two tabs aren't both unsaved after typing (control): units ${await dirty(UNITS)}, items ${await dirty(ITEMS)}`);
    await save(UNITS, undefined);
    if (text(900) !== "From Units") return fail(`the units tab saved string 900 as ${lit(text(900))} (control)`);
    const first = await asked();
    if (first.length) fail(`the first save asked: ${lit(first[0].m)}`);
    await save(ITEMS, "Keep theirs");
    const kept = await asked();
    if (kept.length !== 1 || lit(kept[0].a) !== lit(["Overwrite", "Keep theirs"])) fail(`saving the items tab over string 900 asked ${lit(kept)}, not once with Overwrite / Keep theirs`);
    if (text(900) !== "From Units") fail(`Keep theirs: string 900 is ${lit(text(900))} on disk, not the units tab's "From Units"`);
    if (await dirty(ITEMS)) fail("Keep theirs: the items tab is still unsaved");

    // 2. Overwrite, with another unsaved edit of the units tab (string 901) open meanwhile.
    await rename("w3u", u1, "Units Two");
    await rename("w3t", i1, "Items Two");
    await save(UNITS, undefined);
    if (text(900) !== "Units Two") return fail(`the units tab saved string 900 as ${lit(text(900))} (control)`);
    await rename("w3u", u2, "Units Three");
    if (!(await dirty(UNITS))) return fail("the second unit's new name left the units tab saved (control)");
    await asked();
    await save(ITEMS, "Overwrite");
    const over = await asked();
    if (over.length !== 1 || lit(over[0].a) !== lit(["Overwrite", "Keep theirs"])) fail(`saving the items tab over string 900 again asked ${lit(over)}, not once with Overwrite / Keep theirs`);
    if (text(900) !== "Items Two") fail(`Overwrite: string 900 is ${lit(text(900))} on disk, not the items tab's "Items Two"`);
    if (text(901) !== "Second Name") fail(`Overwrite: the units tab's unsaved string 901 reached the disk as ${lit(text(901))} with the items tab's save`);
    if (await dirty(ITEMS)) fail("Overwrite: the items tab is still unsaved");
    if (!(await dirty(UNITS))) fail("Overwrite: the units tab's unsaved edit is gone (the tab is marked saved)");
    if ((await openName("w3u", u2)) !== "Units Three") fail(`Overwrite: the units tab shows ${lit(await page.evaluate(`document.querySelector(${lit(field)})?.value`))} for the second unit, not its unsaved "Units Three"`);
    await save(UNITS, undefined);
    const last = await asked();
    if (last.length) fail(`saving the units tab's own string 901 asked: ${lit(last[0].m)}`);
    if (text(901) !== "Units Three") fail(`the units tab's edit of string 901 saved as ${lit(text(901))}, not "Units Three"`);
    if (text(900) !== "Items Two") fail(`the units tab's later save changed string 900 to ${lit(text(900))}; the items tab's "Items Two" was overwritten`);
    if (await dirty(UNITS)) fail("the units tab is still unsaved after its save");
  } finally {
    await page.evaluate(`(() => { if (window.__twWarn) w3.window.showWarning = window.__twWarn; window.__twWarn = null; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Find usages and safe delete: the command lists what refers to an object, a variable and an import (a trigger's script,
 *  another object's field, placed objects), an entry of the Usages view opens its place, and deleting something still used
 *  asks first, naming the uses, while an unused one goes without the question; the unused imports are reported. */
async function findUsages(page, found) {
  try {
  const fail = (what) => found.push(`find usages: ${what}`);
  const k = await heightKit(page, "FindUse");
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e) }))`);
  await page.evaluate(`(() => { window.__fuKept = { ask: w3.window.askDelete }; window.__fuAsked = []; window.__fuAnswer = false;
    w3.window.askDelete = async (m) => { window.__fuAsked.push(m); return window.__fuAnswer; }; })()`);
  const answer = (v) => page.evaluate(`window.__fuAnswer = ${v}`);
  const questions = () => page.evaluate(`window.__fuAsked.splice(0)`);
  try {
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Usage Target" })).id;
    const spell = JSON.parse(await k.tool("create_object", { kind: "abilities", base: "AHhb", name: "Usage Spell" })).id;
    const user = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Usage Caster" })).id;
    await k.tool("set_object_fields", { kind: "units", id: user, changes: [{ field: "uabi", value: spell }] });
    await k.tool("place_objects", { objects: [{ id: unit, x: 0, y: 0 }, { id: unit, x: 256, y: 0 }], ignoreRoom: true });
    await k.tool("create_script_trigger", { name: "Usage Script", script: `function Trig_Usage_Script_Actions takes nothing returns nothing\n    call CreateUnit(Player(0), '${unit}', 0, 0, 0)\n    set udg_UsageVar = 1\nendfunction\n` });
    await k.tool("add_trigger_variable", { name: "UsageVar", type: "integer" });
    await k.tool("add_trigger_variable", { name: "UsageFree", type: "integer" });
    await page.evaluate(`(async () => {
      await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 13, path: "war3mapImported\\usage_free.blp" }, { flags: 13, path: "war3mapImported\\usage_used.blp" }, { flags: 13, path: "war3mapImported\\usage_horn.flac" }] }))});
      await w3.workspace.writeBytes("map/war3mapImported/usage_free.blp", new Uint8Array(11));
      await w3.workspace.writeBytes("map/war3mapImported/usage_used.blp", new Uint8Array(5));
      await w3.workspace.writeBytes("map/war3mapImported/usage_horn.flac", new Uint8Array(7));
      await w3.workspace.refresh();
    })()`);
    await k.tool("set_object_fields", { kind: "units", id: user, changes: [{ field: "uico", value: "war3mapImported\\usage_used.blp" }] });
    // An import only a sound's file names (the Sound Editor's file field).
    await k.tool("set_sound", { name: "UsageHorn", file: "war3mapImported\\usage_horn.flac" });
    await k.save();

    // ---- The search: the unit is in a trigger's script and placed twice; the ability is a field of another unit. ----
    const unitUsages = (await run("w3.usages.findFor", { kind: "object", id: unit }));
    if (unitUsages.e) fail(`find usages of the unit: ${unitUsages.e}`);
    else {
      const u = unitUsages.r;
      const placed = u.find((x) => x.category === "Placed objects");
      if (placed?.count !== 2 || placed.children?.length !== 2) fail(`the placed unit isn't counted twice with two places: ${lit(placed)}`);
      if (!u.some((x) => x.category === "Triggers" && x.label === "Trigger Usage Script")) fail(`the trigger's script isn't listed: ${lit(u.map((x) => x.label))}`);
    }
    const spellUsages = (await run("w3.usages.findFor", { kind: "object", id: spell })).r ?? [];
    if (!spellUsages.some((x) => x.category === "Object fields" && x.place?.id === user && x.place?.field === "uabi")) fail(`the ability list of the other unit isn't listed: ${lit(spellUsages)}`);
    const varUsages = (await run("w3.usages.findFor", { kind: "variable", name: "UsageVar" })).r ?? [];
    if (!varUsages.some((x) => x.label === "Trigger Usage Script")) fail(`the variable's script use isn't listed: ${lit(varUsages)}`);
    const importUsages = (await run("w3.usages.findFor", { kind: "import", path: "war3mapImported\\usage_used.blp" })).r ?? [];
    if (!importUsages.some((x) => x.category === "Object fields" && x.place?.id === user)) fail(`the unit naming the import isn't listed: ${lit(importUsages)}`);
    if ((await run("w3.usages.findFor", { kind: "variable", name: "UsageFree" })).r?.length !== 0) fail("an unused variable lists uses");
    // The sound naming the import: under Sounds (not as the sound list's file; the map script declaring the sound may
    // be listed as a file too), opening the Sound Editor at it.
    const hornUsages = (await run("w3.usages.findFor", { kind: "import", path: "war3mapImported\\usage_horn.flac" })).r ?? [];
    if (lit(hornUsages.filter((x) => x.category === "Sounds").map((x) => x.place)) !== lit([{ kind: "sound", name: "gg_snd_UsageHorn" }])
      || hornUsages.some((x) => /war3map\.w3s/i.test(x.label))) fail(`the sound naming the import isn't listed under Sounds in place of the sound list's file: ${lit(hornUsages)}`);
    else {
      await run("w3.usages.openPlace", hornUsages[0].place);
      await until("the Sound Editor at the sound", () => page.evaluate(`/war3map\\.w3s/i.test(w3.editors.activePath() ?? "") && [...document.querySelectorAll("tr.snd-row.active")].some((e) => /UsageHorn/.test(e.textContent))`), 15000)
        .catch(() => fail("opening the sound's usage didn't show the Sound Editor at the sound"));
    }

    // ---- The view lists them, and an entry opens its place. ----
    await run("w3.usages.findFor", { kind: "object", id: unit });
    // The trigger's text and the placed units (a trigger folder's script file isn't listed again beside its trigger).
    const rows = await until("the Usages view's rows", () => page.evaluate(`(() => { const r = [...document.querySelectorAll(".usage-row")];
      return r.some((x) => x.textContent.includes("Trigger Usage Script")) && r.some((x) => x.querySelector(".tree-icon")) && !r.some((x) => /Usage_Script\\.j/.test(x.textContent)); })()`), 10000).then(() => true, () => false);
    if (!rows) fail("the Usages view shows no rows");
    else {
      await page.evaluate(`[...document.querySelectorAll(".usage-row")].find((r) => r.textContent.includes("Trigger Usage Script"))?.click()`);
      await until("the trigger opened", () => page.evaluate(`/trig/i.test(w3.editors.activePath() ?? "")`), 15000).catch(() => fail(`clicking the trigger entry didn't open the trigger editor`));
      await run("w3.usages.findFor", { kind: "object", id: unit });
      await until("the usages again", () => page.evaluate(`document.querySelectorAll(".usage-row .tree-icon").length > 0`), 10000).catch(() => {});
      await page.evaluate(`document.querySelector(".usage-row .tree-icon")?.click()`);
      await page.evaluate(`(async () => { await new Promise((r) => setTimeout(r, 200)); [...document.querySelectorAll(".usage-child")][0]?.click(); })()`);
      await until("the terrain editor at the placed unit", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 15000).catch(() => fail("clicking a placed unit entry didn't open the terrain editor"));
    }

    // ---- Delete: a used ability asks and names the unit; no leaves it, yes deletes it; an unused variable isn't asked about. ----
    await questions();
    await answer(false);
    const refused = await run("w3.objectEditor.objectAction", "w3a", spell, "delete");
    const q1 = await questions();
    if (!q1.length || !q1[0].includes("Usage Caster") || !/used 1 time/.test(q1[0])) fail(`deleting the used ability asked ${lit(q1)}`);
    if (refused.e || refused.r !== false) fail(`a refused delete returned ${lit(refused)}`);
    const stillThere = (await run("w3.usages.findFor", { kind: "object", id: spell })).r ?? [];
    if (!stillThere.length) fail("the ability's use is gone after a refused delete");
    await answer(true);
    const done = await run("w3.objectEditor.objectAction", "w3a", spell, "delete");
    if (done.e || done.r !== true) fail(`the confirmed delete returned ${lit(done)}`);
    await questions();
    const verdict = (subject) => run("w3.usages.confirmDelete", [subject]);
    if ((await verdict({ kind: "variable", name: "UsageFree" })).r !== "unused" || (await questions()).length) fail("an unused variable was asked about");
    await answer(false);
    if ((await verdict({ kind: "variable", name: "UsageVar" })).r !== "no" || !/UsageVar is used/.test((await questions())[0] ?? "")) fail("a used variable wasn't asked about");
    if ((await verdict({ kind: "import", path: "war3mapImported\\usage_used.blp" })).r !== "no" || !/Usage Caster/.test((await questions())[0] ?? "")) fail("a used import wasn't asked about with the unit named");
    if ((await verdict({ kind: "import", path: "war3mapImported\\usage_free.blp" })).r !== "unused") fail("an unused import was asked about");
    if ((await verdict({ kind: "import", path: "war3mapImported\\usage_horn.flac" })).r !== "no" || !/Sound UsageHorn/.test((await questions())[0] ?? "")) fail("an import only a sound uses wasn't asked about with the sound named");

    // ---- The report: the one nothing refers to, with its size and the total. ----
    const report = (await run("w3.usages.unusedImports")).r;
    const free = report?.rows?.find((r) => /usage_free/.test(r.path));
    if (!free || free.size !== 11 || report.rows.some((r) => /usage_used/.test(r.path)) || report.total < 11) fail(`the unused imports report: ${lit(report)}`);
  } finally {
    await page.evaluate(`(() => { if (window.__fuKept) w3.window.askDelete = window.__fuKept.ask; })()`);
  }
  } catch (e) { found.push(`find usages: ${e.message}`); } finally {
    // The deletes above leave the object files changed: saved, so the next check's new map isn't refused.
    await page.evaluate(`w3.editors.saveAll()`).catch(() => {});
    await settled(page);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Rename across the map: Change Object Id gives a custom unit a new id and every reference follows (a trigger's custom
 *  text and the script header, a script file, another unit's trained list, the placed units), a mention in a comment and
 *  a tooltip stays and is listed as not changed; Rename Variable does the same for a variable; refused ones say why and
 *  write nothing (a taken id, a hero's case, a taken name); the problems are those of before; undoing both puts every
 *  file of map/ back byte for byte. Unsaved changes in the Object Editor, the Trigger Editor and a text editor on a
 *  script take the rename in their state without a question and stay unsaved, their files untouched, and one Undo takes
 *  back files and editors; an unsaved editor the rename can't change (a text editor on a trigger folder file) is asked
 *  about (declined: nothing written; agreed: saved through its editor, then renamed). */
async function renameAcrossMap(page, found) {
  const fail = (what) => found.push(`rename across the map: ${what}`);
  try {
    const k = await heightKit(page, "RenameRefs");
    const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e?.message ?? e) }))`);
    const mapFiles = () => new Map(walk(join(k.root, "map")).map((p) => [relative(k.root, p).replace(/\\/g, "/"), hash(p)]));
    const text = (rel) => readFileSync(join(k.root, rel), "utf8");
    await page.evaluate(`(() => { window.__rnKept = { warn: w3.window.showWarning, info: w3.window.showInfo }; window.__rnAsked = []; window.__rnAnswer = "Change"; window.__rnSave = "Cancel";
      w3.window.showWarning = async (m, ...a) => { window.__rnAsked.push(m); return a.includes("Change") ? window.__rnAnswer : a.includes("Save and Continue") ? window.__rnSave : undefined; };
      w3.window.showInfo = async (m) => { window.__rnInfo.push(m); return undefined; }; window.__rnInfo = []; window.__rnKept.error = w3.window.showError;
      w3.window.showError = async (m) => { window.__rnInfo.push(\`error: \${m}\`); return undefined; }; })()`);
    const asked = () => page.evaluate(`window.__rnAsked.splice(0)`);

    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Rename Target" })).id;
    const barracks = JSON.parse(await k.tool("create_object", { kind: "units", base: "hbar", name: "Rename Barracks" })).id;
    await k.tool("set_object_fields", { kind: "units", id: barracks, changes: [{ field: "utra", value: `${unit},hfoo` }, { field: "utub", value: `Trains ${unit}` }] });
    await k.tool("place_objects", { objects: [{ id: unit, x: 0, y: 0 }, { id: unit, x: 256, y: 0 }], ignoreRoom: true });
    await k.tool("add_trigger_variable", { name: "RenVar", type: "integer" });
    await k.tool("add_trigger_variable", { name: "RenOther", type: "integer" });
    await k.tool("create_script_trigger", { name: "Rename Script", script: `function Trig_Rename_Script_Actions takes nothing returns nothing\n    call CreateUnit(Player(0), '${unit}', 0, 0, 0)\n    set udg_RenVar = udg_RenVar + 1 // '${unit}' and udg_RenVar\nendfunction\n` });
    await k.tool("set_script_header", { script: `function RenameHeader takes nothing returns integer\n    return '${unit}'\nendfunction\n` });
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/renamelib.j", ${lit(`function RenameLib takes nothing returns nothing\n    call CreateUnit(Player(0), '${unit}', 64, 0, 0)\n    set udg_RenVar = 2\nendfunction\n`)}); await w3.workspace.refresh(); })()`);
    await k.save();
    const problems = async () => JSON.parse(await k.tool("list_problems")).map((p) => `${p.severity} ${p.location ?? ""} ${p.message}`).filter((p) => !/renamelib/.test(p)).sort();
    const problemsBefore = await problems();
    const before = mapFiles();

    // ---- Refused: nothing is written, the reason is said. ----
    const refusals = [
      [["w3.usages.changeObjectId", unit, "hfoo"], /taken: it's the id of the game's/],
      [["w3.usages.changeObjectId", unit, barracks], /taken: the map's unit/],
      [["w3.usages.changeObjectId", unit, "Hzz8"], /Only a hero's id starts with a capital/],
      [["w3.usages.changeObjectId", unit, "hz-8"], /isn't an object id/],
      [["w3.usages.renameVariable", "RenVar", "renother"], /There already is a variable RenOther/],
      [["w3.usages.renameVariable", "RenVar", "9bad"], /isn't a variable name/],
    ];
    for (const [args, want] of refusals) {
      const r = await run(...args);
      if (!want.test(r.e ?? "")) fail(`${lit(args)} wasn't refused with ${want}: ${lit(r)}`);
    }
    // An editor with unsaved changes the rename can't change in its state (a text editor on a trigger folder file, which
    // it reads and writes through the backend): the user is asked to save exactly that file first; said no, nothing is
    // written (never behind an open editor's back).
    const layoutFile = await page.evaluate(`(() => { const f = w3.workspace.files().map((x) => x.path); return f.find((p) => /^map\\/triggers\\/header\\.j$/i.test(p)) ?? f.find((p) => /^map\\/triggers\\/.+\\.json$/i.test(p)); })()`);
    /** Opens `path` in the text editor and adds `text` at its end, unsaved. */
    const typeAtEnd = async (path, text) => {
      await page.evaluate(`w3.editors.open(${lit(path)}, "w3.textEditor")`);
      await until(`the text editor of ${path}`, () => page.evaluate(`w3.editors.activePath() === ${lit(path)} && !!document.querySelector(".editor-pane:not([hidden]) .cm-content")`), 20000);
      await page.evaluate(`(() => { const v = document.querySelector(".editor-pane:not([hidden]) .cm-content").cmTile.root.view; v.dispatch({ changes: { from: v.state.doc.length, insert: ${lit(text)} } }); })()`);
    };
    await typeAtEnd(layoutFile, "\n// typed, not saved\n");
    const dirty = await page.evaluate(`w3.editors.unsavedPaths()`);
    if (lit(dirty) !== lit([layoutFile])) fail(`typing into ${layoutFile} left ${lit(dirty)} unsaved (control)`);
    await asked();
    const busy = await run("w3.usages.changeObjectId", unit, "hzz9");
    const busyAsked = await asked();
    if (busy.e || busy.r !== null || busyAsked.length !== 1 || !busyAsked[0].includes(layoutFile) || !/save it first/.test(busyAsked[0])) fail(`a rename with ${lit(dirty)} unsaved, save declined: ${lit(busy)}, asked ${lit(busyAsked)}`);
    if (lit(await page.evaluate(`w3.editors.unsavedPaths()`)) !== lit(dirty)) fail("a declined save changed what is unsaved");
    for (const p of dirty) await page.evaluate(`w3.editors.close(${lit(p)})`);
    await settled(page);
    if (lit([...mapFiles()]) !== lit([...before])) fail("a refused rename changed files in map/");
    await asked();

    // ---- Change Object Id: the preview asks, then every reference follows. ----
    const changed = await run("w3.usages.changeObjectId", unit, "hzz9");
    await settled(page);
    const q = await asked();
    if (changed.e || !changed.r?.references) fail(`Change Object Id: ${lit(changed)}`);
    if (q.length !== 1 || !/Change Object Id .* to hzz9: \d+ references in \d+ places change/.test(q[0]) || !/mentions? as text/.test(q[0])) fail(`the preview's question: ${lit(q)}`);
    const shown = (await run("w3.usages.shown")).r;
    const cats = new Set((shown?.usages ?? []).map((u) => u.category));
    for (const c of ["Triggers", "Scripts", "Object fields", "Placed objects"]) if (!cats.has(c)) fail(`the Usages view's list lacks ${c}: ${lit([...cats])}`);
    if (!(shown?.left ?? []).some((u) => u.category === "Object fields") || !(shown?.left ?? []).some((u) => u.category === "Triggers")) fail(`the tooltip and the comment aren't listed as not changed: ${lit(shown?.left)}`);
    const w3u = k.read("war3map.w3u.json");
    const ids = w3u.custom.map((o) => o.id);
    if (!ids.includes("hzz9") || ids.includes(unit)) fail(`war3map.w3u.json's custom ids: ${lit(ids)}`);
    // The names and tooltips are in the Skin half (a new map's object folders keep both halves).
    let skin = { custom: [] };
    try { skin = k.read("war3mapSkin.w3u.json"); } catch { /* none */ }
    const modsOf = (o) => [...(o?.mods ?? []), ...(o?.sets ?? []).flatMap((s) => s.mods ?? [])];
    const mods = [...modsOf(w3u.custom.find((o) => o.id === barracks)), ...modsOf(skin.custom.find((o) => o.id === barracks))];
    if (mods.find((m) => m.field === "utra")?.value !== "hzz9,hfoo") fail(`the barracks' trained list: ${lit(mods.find((m) => m.field === "utra"))}`);
    if (!/^Trains /.test(String(mods.find((m) => m.field === "utub")?.value)) || String(mods.find((m) => m.field === "utub")?.value).includes("hzz9")) fail(`the tooltip changed: ${lit(mods.find((m) => m.field === "utub"))}`);
    const placed = k.units().filter((u) => u.id === "hzz9" || u.id === unit).map((u) => u.id);
    if (lit(placed) !== lit(["hzz9", "hzz9"])) fail(`placed units: ${lit(placed)}`);
    const t = await k.triggers();
    const scriptText = t.custom.texts.find((x) => x?.includes("Trig_Rename_Script_Actions")) ?? "";
    if (!scriptText.includes("CreateUnit(Player(0), 'hzz9'") || !scriptText.includes(`// '${unit}' and udg_RenVar`)) fail(`the trigger's text: ${lit(scriptText)}`);
    if (!String(t.custom.header).includes("return 'hzz9'")) fail(`the header: ${lit(t.custom.header)}`);
    if (!text("map/renamelib.j").includes("'hzz9', 64")) fail(`map/renamelib.j: ${lit(text("map/renamelib.j"))}`);
    const again = (await run("w3.usages.findFor", { kind: "object", id: unit })).r ?? [];
    if (again.some((u) => u.category !== "Triggers" && u.category !== "Object fields")) fail(`the old id is still found: ${lit(again.map((u) => u.label))}`);

    // ---- Rename Variable: GUI-less here; custom text and a script file follow, a comment stays. ----
    const renamed = await run("w3.usages.renameVariable", "RenVar", "RenScore");
    await settled(page);
    await asked();
    if (renamed.e || !renamed.r?.references) fail(`Rename Variable: ${lit(renamed)}`);
    const t2 = await k.triggers();
    if (!t2.file.variables.some((v) => v.name === "RenScore") || t2.file.variables.some((v) => v.name === "RenVar")) fail(`the variables: ${lit(t2.file.variables.map((v) => v.name))}`);
    const text2 = t2.custom.texts.find((x) => x?.includes("Trig_Rename_Script_Actions")) ?? "";
    if (!text2.includes(`set udg_RenScore = udg_RenScore + 1 // '${unit}' and udg_RenVar`)) fail(`the trigger's text after the variable: ${lit(text2)}`);
    if (!text("map/renamelib.j").includes("set udg_RenScore = 2")) fail(`map/renamelib.j after the variable: ${lit(text("map/renamelib.j"))}`);
    // The map script still compiles: no problem that wasn't there before.
    const problemsAfter = await problems();
    const fresh = problemsAfter.filter((p) => !problemsBefore.includes(p));
    if (fresh.length) fail(`new problems after the renames: ${lit(fresh)}`);

    // ---- Undo, newest first: every file of map/ back byte for byte. ----
    for (let i = 0; i < 2; i++) { await run("w3.mcp.undo"); await settled(page); }
    const after = mapFiles();
    const differ = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p));
    if (differ.length) fail(`after undoing both, these files of map/ differ from before: ${lit(differ)}`);

    // ---- Unsaved changes in the Object Editor, the Trigger Editor and a text editor on a script: the rename goes into
    // their state without a question (also where only they name the unit), they stay unsaved, their files aren't
    // written; one Undo takes back the files and the three editors' steps. ----
    await run("w3.objectEditor.objectAction", "w3u", barracks, "rename", "Live Barracks");
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Rename Script")`);
    await until("the trigger Rename Script", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Rename Script" && !!document.querySelector(".trig-code .cm-content")`), 20000);
    await page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch({ changes: { from: v.state.doc.length, insert: ${lit(`function Trig_Rename_Unsaved takes nothing returns nothing\n    call CreateUnit(Player(0), '${unit}', 128, 0, 0)\nendfunction\n`)} } }); })()`);
    await typeAtEnd("map/renamelib.j", `function RenameLibUnsaved takes nothing returns integer\n    return '${unit}'\nendfunction\n`);
    // Let the Trigger Editor take the typed text as its step (it does after a pause in typing).
    await new Promise((r) => setTimeout(r, 1500));
    const liveDirty = (await page.evaluate(`w3.editors.unsavedPaths()`)).sort();
    const editorPaths = ["map/renamelib.j", "map/triggers", "map/war3map.w3u.json"];
    if (lit(liveDirty) !== lit(editorPaths)) fail(`the three editors aren't what is unsaved (control): ${lit(liveDirty)}`);
    const liveBefore = mapFiles();
    const state = (p) => page.evaluate(`JSON.stringify(w3.editors.live(${lit(p)})?.read() ?? null)`);
    const statesBefore = await Promise.all(editorPaths.map(state));
    await asked();
    await page.evaluate(`window.__rnInfo.splice(0)`);
    const viaEditors = await run("w3.usages.changeObjectId", unit, "hzz8");
    await settled(page);
    const liveAsked = await asked();
    if (viaEditors.e || !viaEditors.r?.references) fail(`Change Object Id with unsaved editors: ${lit(viaEditors)}`);
    if (lit([...(viaEditors.r?.editors ?? [])].sort()) !== lit(editorPaths)) fail(`the editors it went into: ${lit(viaEditors.r?.editors)}`);
    if (liveAsked.length !== 1 || !/unsaved editors of .* \(they stay unsaved\)/.test(liveAsked[0]) || /save .* first/.test(liveAsked[0])) fail(`with unsaved editors it asked: ${lit(liveAsked)}`);
    if (lit((await page.evaluate(`w3.editors.unsavedPaths()`)).sort()) !== lit(editorPaths)) fail(`the editors aren't all still unsaved: ${lit(await page.evaluate(`w3.editors.unsavedPaths()`))}`);
    const [libNow, trigNow, objNow] = await Promise.all(editorPaths.map(state));
    if (!libNow.includes("return 'hzz8'") || !libNow.includes("'hzz8', 64") || libNow.includes(`'${unit}'`)) fail(`the text editor's script: ${libNow.slice(0, 400)}`);
    if (!trigNow.includes("'hzz8', 128") || !trigNow.includes("CreateUnit(Player(0), 'hzz8', 0, 0, 0)") || !trigNow.includes("return 'hzz8'")) fail(`the Trigger Editor's state: ${trigNow.slice(0, 400)}`);
    const objState = JSON.parse(objNow);
    const liveIds = objState.custom.map((o) => o.id);
    if (!liveIds.includes("hzz8") || liveIds.includes(unit)) fail(`the Object Editor's ids: ${lit(liveIds)}`);
    const liveBarracks = modsOf(objState.custom.find((o) => o.id === barracks));
    if (liveBarracks.find((m) => m.field === "utra")?.value !== "hzz8,hfoo") fail(`the Object Editor's barracks: ${lit(liveBarracks)}`);
    if (!liveBarracks.some((m) => m.field === "unam" && m.value === "Live Barracks")) fail("the Object Editor lost its own unsaved change");
    // On disk: the placed units changed; nothing the editors hold.
    if (lit(k.units().filter((u) => u.id === "hzz8" || u.id === unit).map((u) => u.id)) !== lit(["hzz8", "hzz8"])) fail("the placed units on disk didn't follow");
    const liveChanged = [...mapFiles()].filter(([p, h]) => liveBefore.get(p) !== h).map(([p]) => p);
    const editorsFiles = liveChanged.filter((p) => /^map\/(renamelib\.j|triggers\/|objects\/units\/|war3map(Skin)?\.w3u)/i.test(p));
    if (editorsFiles.length || !liveChanged.length) fail(`files changed on disk: ${lit(liveChanged)}`);
    // One Undo (Ctrl+Z's command) takes back the files and the editors' steps; the editors keep their own changes.
    // The undo runs on after the command returns; settled() waits for it (it is counted as work under way).
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    const liveAfter = mapFiles();
    const liveDiffer = [...new Set([...liveBefore.keys(), ...liveAfter.keys()])].filter((p) => liveBefore.get(p) !== liveAfter.get(p));
    if (liveDiffer.length) fail(`after one Undo these files of map/ differ from before: ${lit(liveDiffer)}`);
    const statesAfter = await Promise.all(editorPaths.map(state));
    const firstDiff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${lit(a.slice(Math.max(0, i - 80), i + 80))} now ${lit(b.slice(Math.max(0, i - 80), i + 80))}`; };
    const undoSaid = [...await asked(), ...await page.evaluate(`window.__rnInfo.splice(0)`)];
    editorPaths.forEach((p, i) => { if (statesAfter[i] !== statesBefore[i]) fail(`after one Undo the editor of ${p} isn't as before the rename (${lit(undoSaid)}): ${firstDiff(statesBefore[i], statesAfter[i])}`); });
    if (lit((await page.evaluate(`w3.editors.unsavedPaths()`)).sort()) !== lit(editorPaths)) fail("after Undo the editors aren't still unsaved");
    for (const p of editorPaths) await page.evaluate(`w3.editors.close(${lit(p)})`);
    await settled(page);
    await asked();

    // ---- An editor with unsaved changes the rename can't change, save agreed: it is saved, then the rename runs. ----
    await typeAtEnd(layoutFile, "\n// saved first\n");
    const dirty2 = await page.evaluate(`w3.editors.unsavedPaths()`);
    if (lit(dirty2) !== lit([layoutFile])) fail(`typing into ${layoutFile} again left ${lit(dirty2)} unsaved (control)`);
    await page.evaluate(`window.__rnSave = "Save and Continue"`);
    await asked();
    const agreed = await run("w3.usages.renameVariable", "RenVar", "RenAgreed");
    await settled(page);
    const agreedAsked = await asked();
    if (agreed.e || !agreed.r?.references) fail(`Rename Variable after agreeing to save: ${lit(agreed)}`);
    if (!dirty2.every((p) => agreedAsked[0]?.includes(p))) fail(`the save question didn't name ${lit(dirty2)}: ${lit(agreedAsked)}`);
    if ((await page.evaluate(`w3.editors.unsavedPaths()`)).length) fail("an editor is still unsaved after the agreed save");
    if (!text(layoutFile).includes("// saved first")) fail(`the editor's change wasn't saved before the rename: ${layoutFile}`);
    if (!(await k.triggers()).file.variables.some((v) => v.name === "RenAgreed")) fail("the variable wasn't renamed after the agreed save");
    await run("w3.mcp.undo");
    await settled(page);
    if (!(await k.triggers()).file.variables.some((v) => v.name === "RenVar")) fail("undo didn't bring back the variable's name");
  } catch (e) { found.push(`rename across the map: ${e.message}`); } finally {
    await page.evaluate(`(() => { if (window.__rnKept) { w3.window.showWarning = window.__rnKept.warn; w3.window.showInfo = window.__rnKept.info; w3.window.showError = window.__rnKept.error; } })()`).catch(() => {});
    await page.evaluate(`w3.editors.saveAll()`).catch(() => {});
    await settled(page).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { dropOverview, commandCard, balanceFight, techTree, destructableFlags, dropChancesRefused, findUsages, itemDrops, itemTablesAccess, objectChoiceLists, objectCopy,
  objectEditorColorTools, objectEditorMerge, objectEditorMultiLists, objectEditorRawSkin, objectEditorWtsTwoTabs,
  objectEditorWtsWriteFail, objectFilePicker, objectLayout, objectListKept, objectListSuffix, objectManagerLive,
  balanceTable, objectFieldFocus, objectManagerSkin, objectNewFromCustom, objectOneFile, objectPickerSuffix, objectPreview, objectStandardList, objectTooltipPreview, objectValueRange,
  renameAcrossMap, techtreeRandomLevels, unitEditRederives, unitProperties };
