// set_player: a player's race, force and Fixed Start Location in the map's properties (war3map.w3i), as the Players
// and Forces sections of Map Properties set them (index.ts).

import { FIXED_START, fixedStartForRace } from "./priorities";

interface W3iPlayer { id: number; race: number; fixedStart: number; name: string }
interface W3iForce { flags: number; players: number; name: string }
interface W3i { players: W3iPlayer[]; forces: W3iForce[]; flags: number }

/** The races as the file numbers them (Map Properties' list). */
export const PLAYER_RACES: readonly string[] = ["selectable", "human", "orc", "undead", "night elf"];
/** "Use custom forces" in the map's flags: without it the forces' members are ignored by the game. */
const CUSTOM_FORCES = 0x40;

/** Changes the player `number` (from 1) of `doc` (the w3i's JSON) and says what changed, one line each; nothing when
 *  it was so already. Throws, changing nothing, for a player the map hasn't, a race or force that doesn't exist.
 *  `force` is a force's number from 1 or its name as the file holds it ("TRIGSTR_..." names go by number). */
export function applyPlayer(doc: W3i, number: unknown, set: { race?: unknown; force?: unknown; fixedStart?: unknown }): string[] {
  if (!Number.isInteger(number) || (number as number) < 1) throw new Error("player must be a number from 1.");
  const id = (number as number) - 1;
  const player = doc.players.find((p) => p.id === id);
  if (!player) throw new Error(`The map has no player ${number}: its players are ${doc.players.map((p) => p.id + 1).join(", ") || "none"}. A player is added by placing its start location (place_objects with sloc).`);
  if (set.race === undefined && set.force === undefined && set.fixedStart === undefined) throw new Error("set_player needs at least one of race, force and fixedStart.");
  // Everything is checked before anything changes.
  let race: number | undefined;
  if (set.race !== undefined) {
    race = PLAYER_RACES.indexOf(String(set.race).trim().toLowerCase().replace(/^night.?elf$/, "night elf"));
    if (race < 0) throw new Error(`race must be one of: ${PLAYER_RACES.join(", ")}.`);
  }
  let force: number | undefined;
  if (set.force !== undefined) {
    force = typeof set.force === "number" ? set.force - 1 : doc.forces.findIndex((f) => f.name === set.force);
    if (!Number.isInteger(force) || force < 0 || force >= doc.forces.length) throw new Error(`force must be a number from 1 to ${doc.forces.length}, the map's forces.`);
  }
  if (set.fixedStart !== undefined && typeof set.fixedStart !== "boolean") throw new Error("fixedStart must be true or false.");
  const changes: string[] = [];
  if (race !== undefined && race !== player.race) {
    player.race = race;
    // Race selectable follows the race, as Map Properties pairs them.
    player.fixedStart = fixedStartForRace(player.fixedStart, race);
    changes.push(`player ${number}'s race is ${PLAYER_RACES[race]}`);
  }
  if (force !== undefined) {
    const bit = (1 << id) >>> 0;
    const was = doc.forces.findIndex((f) => (f.players & bit) !== 0);
    const only = was === force && doc.forces.filter((f) => (f.players & bit) !== 0).length === 1;
    if (!only) {
      for (const f of doc.forces) f.players = (f.players & ~bit) >>> 0;
      doc.forces[force].players = (doc.forces[force].players | bit) >>> 0;
      changes.push(`player ${number} is in force ${force + 1}`);
    }
    // Members count only with custom forces: otherwise the game puts the players in teams by itself.
    if (!(doc.flags & CUSTOM_FORCES)) {
      doc.flags = (doc.flags | CUSTOM_FORCES) >>> 0;
      changes.push("Use custom forces is on, so the forces count");
    }
  }
  if (set.fixedStart !== undefined && ((player.fixedStart & FIXED_START) !== 0) !== set.fixedStart) {
    player.fixedStart = (set.fixedStart ? player.fixedStart | FIXED_START : player.fixedStart & ~FIXED_START) >>> 0;
    changes.push(`player ${number}'s Fixed Start Location is ${set.fixedStart ? "on" : "off"}`);
  }
  return changes;
}
