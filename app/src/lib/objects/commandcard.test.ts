import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costLines, idList, layoutCommandCards, maxLevels, positionOf, type ButtonSource, type ObjectKind, type UnitCardInput } from "./commandcard";

// Made-up objects: nothing here is from the game's data.
const src = (kind: ObjectKind, id: string, o: Partial<ButtonSource> = {}): ButtonSource =>
  ({ kind, id, name: `N-${id}`, icon: `icon\\${id}.blp`, x: 0, y: 0, hotkey: "", tip: "", ubertip: "", costs: {}, levels: 1, ...o });

function unit(o: Partial<UnitCardInput> & { sources?: ButtonSource[]; research?: ButtonSource[] } = {}): UnitCardInput {
  const { sources = [], research = [], ...rest } = o;
  return {
    abilities: [], heroAbilities: [], trains: [], researches: [], builds: [], sellsUnits: [], sellsItems: [], makes: [], isHero: false, isBuilding: false,
    lookup: (kind, id, mode) => (mode === "research" ? research : sources).find((s) => s.kind === kind && s.id === id),
    ...rest,
  };
}

describe("layoutCommandCards", () => {
  it("puts a button at its position and gives a unit with no abilities an empty card", () => {
    const [main, ...more] = layoutCommandCards(unit({ abilities: ["A001"], sources: [src("w3a", "A001", { x: 2, y: 1 })] }));
    assert.equal(more.length, 0);
    assert.deepEqual(main.buttons.map((b) => [b.ref?.id, b.x, b.y, b.shown]), [["A001", 2, 1, true]]);
    assert.deepEqual(main.findings, []);
    const empty = layoutCommandCards(unit());
    assert.equal(empty.length, 1);
    assert.deepEqual(empty[0].buttons, []);
    assert.deepEqual(empty[0].findings, []);
  });

  it("adds the standard buttons a unit's abilities give, at the game's positions", () => {
    const [main] = layoutCommandCards(unit({ abilities: ["Amov", "Aatk"] }));
    assert.deepEqual(main.buttons.map((b) => [b.standard, b.x, b.y]), [["move", 0, 0], ["stop", 1, 0], ["hold", 2, 0], ["attack", 3, 0], ["patrol", 0, 1]]);
    // What the unit can do gives them too: a footman's ability list holds neither.
    const [can] = layoutCommandCards(unit({ canMove: true, canAttack: true }));
    assert.deepEqual(can.buttons.map((b) => b.standard), ["move", "stop", "hold", "attack", "patrol"]);
    assert.deepEqual(layoutCommandCards(unit({ canMove: false, canAttack: false }))[0].buttons, []);
    const [mover] = layoutCommandCards(unit({ abilities: ["Amov"] }));
    assert.deepEqual(mover.buttons.map((b) => b.standard), ["move", "stop", "hold", "patrol"]);
    const [tower] = layoutCommandCards(unit({ abilities: ["Aatk"], isBuilding: true }));
    assert.deepEqual(tower.buttons.map((b) => b.standard), ["stop", "hold", "attack"]);
    const [barracks] = layoutCommandCards(unit({ isBuilding: true, trains: ["u001"], sources: [src("w3u", "u001", { x: 1, y: 1 })] }));
    assert.deepEqual(barracks.buttons.map((b) => b.standard ?? b.ref?.id), ["rally", "u001"]);
    // Not a rally point for a unit that trains nothing, nor for a unit (not a building).
    assert.deepEqual(layoutCommandCards(unit({ isBuilding: true }))[0].buttons, []);
    assert.deepEqual(layoutCommandCards(unit({ trains: ["u001"], sources: [src("w3u", "u001")] }))[0].buttons.map((b) => b.standard), [undefined]);
  });

  it("makes no button of its own of Amov, Aatk and Aral, and none for an object the data doesn't have", () => {
    const [main] = layoutCommandCards(unit({ abilities: ["Amov", "Aatk", "Aral", "A404"], isBuilding: true, sources: [src("w3a", "Amov", { x: 1, y: 2 })] }));
    assert.ok(main.buttons.every((b) => b.role === "standard"));
  });

  it("places units trained, upgrades, items sold and items made at their own positions", () => {
    const [main] = layoutCommandCards(unit({
      isBuilding: true, trains: ["u001"], researches: ["R001"], sellsUnits: ["u002"], sellsItems: ["I001"], makes: ["I002"],
      sources: [src("w3u", "u001", { x: 0, y: 0 }), src("w3q", "R001", { x: 1, y: 0 }), src("w3u", "u002", { x: 2, y: 0 }), src("w3t", "I001", { x: 0, y: 1 }), src("w3t", "I002", { x: 1, y: 1 })],
    }));
    const rows = main.buttons.filter((b) => b.ref).map((b) => [b.role, b.ref!.kind, b.ref!.id, b.x, b.y]);
    assert.deepEqual(rows, [["train", "w3u", "u001", 0, 0], ["upgrade", "w3q", "R001", 1, 0], ["sellUnit", "w3u", "u002", 2, 0], ["sellItem", "w3t", "I001", 0, 1], ["make", "w3t", "I002", 1, 1]]);
  });

  it("gives a hero a skill menu of research buttons with Cancel, and keeps the learned abilities on the main card", () => {
    const cards = layoutCommandCards(unit({
      isHero: true, abilities: ["Amov"], heroAbilities: ["A010", "A011"],
      sources: [src("w3a", "A010", { x: 0, y: 2 }), src("w3a", "A011", { x: 1, y: 2 })],
      research: [src("w3a", "A010", { x: 0, y: 0, icon: "r\\a010.blp" }), src("w3a", "A011", { x: 1, y: 0 })],
    }));
    assert.deepEqual(cards.map((c) => c.id), ["main", "skills"]);
    assert.deepEqual(cards[0].buttons.filter((b) => b.role === "heroAbility").map((b) => [b.ref!.id, b.x, b.y]), [["A010", 0, 2], ["A011", 1, 2]]);
    assert.ok(cards[0].buttons.some((b) => b.standard === "skill" && b.x === 3 && b.y === 1));
    assert.deepEqual(cards[1].buttons.map((b) => [b.standard ?? b.ref!.id, b.x, b.y, b.icon]), [["A010", 0, 0, "r\\a010.blp"], ["A011", 1, 0, "icon\\A011.blp"], ["cancel", 3, 2, cards[1].buttons[2].icon]]);
    // A hero with no hero abilities has no skill card.
    assert.equal(layoutCommandCards(unit({ isHero: true, abilities: ["Amov"] })).length, 1);
  });

  it("gives a worker a build card of its structures, reached by the Build button, and a Cancel", () => {
    const cards = layoutCommandCards(unit({ abilities: ["Amov"], builds: ["h001", "h002"], sources: [src("w3u", "h001", { x: 0, y: 0 }), src("w3u", "h002", { x: 3, y: 2 })] }));
    assert.deepEqual(cards.map((c) => c.id), ["main", "build"]);
    assert.ok(cards[0].buttons.some((b) => b.standard === "build" && b.x === 0 && b.y === 2));
    assert.deepEqual(cards[1].buttons.map((b) => b.standard ?? b.ref!.id), ["h001", "h002", "cancel"]);
    // The structure at Cancel's place covers it, or is covered by it.
    assert.deepEqual(cards[1].findings.map((f) => f.kind), ["clash"]);
    assert.equal(cards[1].buttons[1].shown, true);
    assert.equal(cards[1].buttons[2].shown, false);
  });

  it("finds two buttons on one position: the first placed is shown, the other isn't", () => {
    const [main] = layoutCommandCards(unit({ abilities: ["A001", "A002"], sources: [src("w3a", "A001", { x: 1, y: 1 }), src("w3a", "A002", { x: "1", y: "1" })] }));
    assert.deepEqual(main.buttons.map((b) => b.shown), [true, false]);
    assert.deepEqual(main.findings.map((f) => [f.kind, f.refs.map((r) => r.id)]), [["clash", ["A001", "A002"]]]);
    assert.deepEqual(main.buttons.map((b) => b.problems), [["clash"], ["clash"]]);
  });

  it("finds a custom ability on a standard button's position, and two with one hotkey", () => {
    const [main] = layoutCommandCards(unit({ abilities: ["Amov", "A001", "A002"], sources: [src("w3a", "A001", { x: 0, y: 0, hotkey: "q" }), src("w3a", "A002", { x: 2, y: 2, hotkey: "Q" })] }));
    const kinds = main.findings.map((f) => f.kind).sort();
    assert.deepEqual(kinds, ["clash", "hotkey"]);
    // A standard hotkey counts too.
    const [m2] = layoutCommandCards(unit({ abilities: ["Amov", "A003"], sources: [src("w3a", "A003", { x: 3, y: 2, hotkey: "m" })] }));
    assert.deepEqual(m2.findings.map((f) => f.kind), ["hotkey"]);
    // No hotkey is no clash.
    const [m3] = layoutCommandCards(unit({ abilities: ["A001", "A002"], sources: [src("w3a", "A001", { x: 0, y: 0 }), src("w3a", "A002", { x: 1, y: 0 })] }));
    assert.deepEqual(m3.findings, []);
  });

  it("finds a position outside the grid, leaves the game's hidden mark alone, and takes text that isn't a number for 0", () => {
    const [main] = layoutCommandCards(unit({
      abilities: ["A001", "A002", "A003", "A004"],
      sources: [src("w3a", "A001", { x: 4, y: 0 }), src("w3a", "A002", { x: 0, y: 3 }), src("w3a", "A003", { x: 0, y: -11 }), src("w3a", "A004", { x: "", y: "x" })],
    }));
    assert.deepEqual(main.findings.map((f) => [f.kind, f.refs[0].id]), [["outside", "A001"], ["outside", "A002"]]);
    assert.deepEqual(main.buttons.map((b) => b.shown), [false, false, false, true]);
    assert.deepEqual([main.buttons[3].x, main.buttons[3].y], [0, 0]);
    const [neg] = layoutCommandCards(unit({ abilities: ["A001"], sources: [src("w3a", "A001", { x: -1, y: 0 })] }));
    assert.equal(neg.findings[0].kind, "outside");
  });

  it("finds a button with no icon (not a standard one)", () => {
    const [main] = layoutCommandCards(unit({ abilities: ["Amov", "A001"], sources: [src("w3a", "A001", { x: 1, y: 2, icon: "  " })] }));
    assert.deepEqual(main.findings.map((f) => f.kind), ["noicon"]);
  });

  it("asks for the level it is given, and offers the highest level count", () => {
    const asked: number[] = [];
    const u = unit({ abilities: ["A001"], lookup: (k, id, _m, level) => { asked.push(level); return src(k, id, { levels: 3 }); } });
    const cards = layoutCommandCards(u, 2);
    assert.deepEqual(asked, [2]);
    assert.equal(maxLevels(cards), 3);
    assert.equal(maxLevels(layoutCommandCards(unit())), 1);
  });
});

describe("helpers", () => {
  it("reads positions, lists and costs", () => {
    assert.equal(positionOf("2"), 2);
    assert.equal(positionOf(" "), 0);
    assert.equal(positionOf("abc"), 0);
    assert.equal(positionOf(1.9), 1);
    assert.deepEqual(idList("hfoo, hrif,_,,-"), ["hfoo", "hrif"]);
    assert.deepEqual(idList("_"), []);
    assert.deepEqual(costLines({ gold: 135, lumber: 0, food: 2, mana: 25 }), ["Gold 135", "Food 2", "Mana 25"]);
  });
});
