import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPlayer } from "./playerprops";

const doc = () => ({
  flags: 0,
  players: [{ id: 0, race: 1, fixedStart: 0, name: "P1" }, { id: 1, race: 0, fixedStart: 2, name: "P2" }],
  forces: [{ flags: 0, players: 0b01, name: "Force 1" }, { flags: 0, players: 0b10, name: "Force 2" }],
});

test("set_player changes race, force and Fixed Start Location, with the pairs Map Properties keeps", () => {
  const d = doc();
  assert.deepEqual(applyPlayer(d, 1, { race: "Night Elf", force: 2, fixedStart: true }), [
    "player 1's race is night elf", "player 1 is in force 2", "Use custom forces is on, so the forces count", "player 1's Fixed Start Location is on",
  ]);
  assert.equal(d.players[0].race, 4);
  assert.equal(d.players[0].fixedStart, 1);
  assert.deepEqual(d.forces.map((f) => f.players), [0, 0b11]);
  assert.equal(d.flags, 0x40);
  // Selectable again sets its lobby bit; a fixed start stays.
  assert.deepEqual(applyPlayer(d, 1, { race: "selectable" }), ["player 1's race is selectable"]);
  assert.equal(d.players[0].fixedStart, 3);
});

test("what is already so changes nothing; a force may be named", () => {
  const d = doc();
  assert.deepEqual(applyPlayer(d, 1, { race: "human", force: "Force 1", fixedStart: false }), ["Use custom forces is on, so the forces count"]);
  assert.deepEqual(applyPlayer(d, 1, { race: "human", force: 1 }), []);
  assert.deepEqual(applyPlayer(d, 2, { force: "Force 1" }), ["player 2 is in force 1"]);
  assert.deepEqual(d.forces.map((f) => f.players), [0b11, 0]);
});

test("a wrong player, race, force or nothing to set is refused whole", () => {
  const d = doc(), before = JSON.stringify(d);
  assert.throws(() => applyPlayer(d, 3, { race: "orc" }), /no player 3/);
  assert.throws(() => applyPlayer(d, 1, { race: "elf" }), /race must be/);
  assert.throws(() => applyPlayer(d, 1, { race: "orc", force: 3 }), /force must be/);
  assert.throws(() => applyPlayer(d, 1, { fixedStart: "yes" }), /true or false/);
  assert.throws(() => applyPlayer(d, 1, {}), /at least one/);
  assert.throws(() => applyPlayer(d, 0, { race: "orc" }), /from 1/);
  assert.equal(JSON.stringify(d), before, "the control: nothing changed");
});
