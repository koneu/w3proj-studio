// What an AI tool's edit of a placement file (index.ts editPlaced: place_objects, scatter_objects, move, delete,
// replace, new owners, …) does besides changing the entries, as the terrain view's save would do it: the players follow
// the start locations, the w3i's flags follow what is placed (meleesave.ts savedMelee), the units file takes the layout
// of flag 0x4000 (tftflag.ts savedUnitsLayout), and (settlePlacedEdit) the rest of what the save gives the file: start
// locations for the players without one, Units on the Ground on Save, version 13 with the doodads' model lights. The
// terrain view's save calls the same pieces (groundUnits, addStartLocations, doodadLightsOf), so an edit writes what a
// save would, whether or not the terrain editor is open. Apart from the tools so a test drives the same code.

import type { Model } from "../../lib/model/mdx";
import { playableArea } from "../../lib/terrain/area";
import { editorDooVersion, lightBlocks, type DoodadLights } from "../../lib/terrain/dooversion";
import { newStartPlaces, type StartSurroundings } from "../../lib/terrain/meleesave";
import type { MeleeInfo } from "../../lib/terrain/owner";
import { playersWithoutStart, startLocations, syncWithStarts, type PlayerInfo, type StartPlayer } from "../../lib/terrain/startlocations";
import { savedUnitsLayout } from "../../lib/terrain/tftflag";
import { editorUnitsVersion } from "../../lib/terrain/unitsversion";
import { heightAt, waterSurfaceAt, type Terrain } from "../../lib/terrain/w3e";
import type { Placed, Skin } from "./objectskins";
import { savedUnitZ, unitGround, unitZTolerance } from "./objheights";
import { newEntry, type PlacedFile } from "./placement";

export interface PlacedEditAfter {
  key: "doodads" | "units";
  /** The placement file's document as the edit left it. */
  doc: Record<string, unknown>;
  /** Its entries (doc[key]). */
  list: Placed[];
  /** war3map.w3i.json's text; null when it is missing, kept raw or wasn't read. */
  infoText: string | null;
  /** The start locations before the edit (units only). */
  startsBefore: Map<number, number[]> | null;
  /** The w3i's flags as the World Editor's save leaves them with these entries (meleesave.ts savedMelee). */
  flagsAfter: (info: MeleeInfo, list: readonly Placed[]) => Promise<number>;
}

/**
 * Settles an edit of a placement file: gives the w3i to write along (its JSON, not canonical yet), null when it stays as
 * it is, and changes `doc` to the layout it is written in. A w3i that is missing, kept raw or can't be read is left
 * alone: the placing doesn't depend on it.
 */
export async function afterPlacedEdit(edit: PlacedEditAfter): Promise<string | null> {
  const w3i = await settleInfo(edit);
  // Under flag 0x4000 as the edit leaves the w3i, the units file in the layout with item tables and hero attributes, as
  // the terrain view's save writes it (tftflag.ts savedUnitsLayout). A w3i that can't be read leaves it as it is.
  if (edit.key === "units") savedUnitsLayout(edit.doc, w3i.flags);
  return w3i.text;
}

/** The w3i's text to write (null: stays) and its flags after the edit (undefined: it can't be read). */
async function settleInfo({ key, list, infoText, startsBefore, flagsAfter }: PlacedEditAfter): Promise<{ text: string | null; flags?: number }> {
  if (key !== "units" || infoText === null) return { text: null };
  type Info = { flags?: unknown; players?: unknown; forces?: unknown };
  let info: Info | null = null;
  try { info = JSON.parse(infoText) as Info; } catch { /* left alone */ }
  if (!info || typeof info.flags !== "number") return { text: null };
  if (!Array.isArray(info.players) || !Array.isArray(info.forces)) return { text: null, flags: info.flags };
  let changed = false;
  // Placed, moved or removed start locations add, move or remove the map's players, as the terrain editor's save does,
  // in the same edit (one undo step).
  if (startsBefore && syncWithStarts(info as unknown as PlayerInfo & { flags: number }, startLocations(list), startsBefore)) changed = true;
  // Placing can make a player own something: Melee goes off as the save would take it off. The ground is the saved
  // terrain's (a start under water).
  const flags = info.flags, after = await flagsAfter(info as unknown as MeleeInfo, list);
  if (after !== flags) { info.flags = after; changed = true; }
  return { text: changed ? JSON.stringify(info) : null, flags: after };
}

/** Whether a doodad has no lights of its own: the World Editor's save gives it its model's (dooversion.ts). */
export const lightless = (d: Placed) => { const x = (d as unknown as { extras?: unknown }).extras; return x === undefined || (Array.isArray(x) && x.length === 0); };

/** A placed type's model (its variation's, in the art the view draws), for its lights; null or a throw when it can't be
 *  read. The open terrain view's loader (ObjectLoader.modelFor) or, with none open, the files read the same way
 *  (objects.ts readTypeModel). */
export type ModelOf = (skin: Skin, variation: number) => Promise<Pick<Model, "lights"> | null>;

/** The light blocks of the models of the doodads in `list` without lights of their own (dooversion.ts lightBlocks), for
 *  editorDooVersion. A doodad whose type or model can't be read gets none (null), and keeps its []. `list` is read again
 *  when the lookups end: a doodad of a type or variation not looked up yet that was placed meanwhile (the live list of
 *  an open editor, while its save waits here) is looked up too, up to LIGHT_ROUNDS times, so the save that follows
 *  with no await gives it its lights rather than [] until the next save. */
export async function doodadLightsOf(list: readonly Placed[], skinOf: (p: Placed) => Skin | undefined, modelOf: ModelOf): Promise<DoodadLights> {
  const known = new Map<string, number[][] | null>();
  const tried = new Set<string>();
  const keyOf = (d: Readonly<Record<string, unknown>>) => `${String(d.id)}|${Number(d.variation) || 0}`;
  for (let round = 0; round < LIGHT_ROUNDS; round++) {
    const due = new Map<string, Placed>();
    for (const d of list) {
      if (!lightless(d)) continue;
      const key = keyOf(d as unknown as Record<string, unknown>);
      if (!tried.has(key)) due.set(key, d);
    }
    if (!due.size) break;
    for (const key of due.keys()) tried.add(key);
    await Promise.all([...due].map(async ([key, d]) => {
      const skin = skinOf(d);
      if (!skin) return;
      const model = await modelOf(skin, Number(d.variation) || 0).catch(() => null);
      if (model) known.set(key, lightBlocks(model.lights));
    }));
  }
  return (d) => known.get(keyOf(d)) ?? null;
}

/** How often doodadLightsOf looks again for doodads placed while it looked: a user placing a new type during every
 *  lookup doesn't hold a save for ever (what is left keeps its [] until the next save). */
const LIGHT_ROUNDS = 8;

/** Whether a place may change: on a partial load (Open Subterrains…) only inside the open subterrains. */
export type OpenAt = (p: { position: readonly number[] }) => boolean;

/** Units on the Ground on Save (objheights.ts savedUnitZ): every object of `list` (war3mapUnits.doo) goes to the height
 *  the World Editor's save writes for it, a ship in water to the surface, anything else to the ground the editor works
 *  out for its type (unitGround). One whose type isn't known (no skin; a start location has none, and goes to the
 *  ground) keeps its height, and so does one outside the open subterrains. A height within unitZTolerance of the one
 *  wanted is left as it is, so a map the World Editor saved isn't rewritten for rounding. True when one changed. */
export function groundUnits(list: readonly Placed[], terrain: Terrain, skinOf: (p: Placed) => Skin | undefined, openAt: OpenAt): boolean {
  let changed = false;
  for (const p of list) {
    if (p.id !== "sloc" && !skinOf(p)) continue;
    if (!openAt(p)) continue;
    const [x, y, z] = p.position;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const skin = skinOf(p), moveType = skin?.moveType;
    const ground = unitGround(terrain, x, y, p.angle, skin);
    const want = savedUnitZ(moveType, ground ?? heightAt(terrain, x, y), waterSurfaceAt(terrain, x, y));
    if (Math.abs(want - z) <= unitZTolerance(ground !== null)) continue;
    p.position = [x, y, want];
    changed = true;
  }
  return changed;
}

/** The players of `players` (the w3i's) who get a start location from the save: those without one now that had none
 *  at `before` (one deleted since removes its player instead, startlocations.ts syncPlayers). */
export function startsWanted(players: unknown, list: readonly Placed[], before: ReadonlyMap<number, unknown>): StartPlayer[] {
  return Array.isArray(players) ? playersWithoutStart(players as StartPlayer[], startLocations(list), before) : [];
}

/** Gives every player of `want` a start location in `f`, as the World Editor's save gives every player of the map one
 *  (there at a random valid place; here the valid place nearest to the w3i's start: meleesave.ts newStartPlaces), as it
 *  writes them: the player's number as the variation, level 0. One whose place is outside the open subterrains isn't
 *  added (`notOpen`). */
export function addStartLocations(f: PlacedFile, terrain: Terrain, want: readonly StartPlayer[], around: StartSurroundings | null,
  info: { cameraComplements?: number[] }, openAt: OpenAt): { added: number[]; notOpen: number[] } {
  const places = newStartPlaces(terrain, want, f.list, around, playableArea(info, terrain));
  const notOpen = [...places].filter(([, [x, y]]) => !openAt({ position: [x, y] })).map(([player]) => player);
  for (const player of notOpen) places.delete(player);
  for (const [player, [x, y]] of places) {
    // Its hit points and mana 0 Studio's save writes as -1, as the editor's next save does (owner.ts savedUnitValues).
    const e = newEntry(f, "sloc", [x, y, heightAt(terrain, x, y)], player) as ReturnType<typeof newEntry> & Record<string, unknown>;
    e.variation = player;
    if ("level" in e) e.level = 0;
    f.list.push(e);
  }
  return { added: [...places.keys()], notOpen };
}

const playersText = (players: readonly number[]) => `${players.length === 1 ? "player" : "players"} ${players.map((p) => p + 1).join(", ")}`;

/** What the user is told of the start locations addStartLocations gave (`around`: whether the ground's pathing was read). */
export const startsAddedText = (added: readonly number[], around: boolean) =>
  `Added start locations for ${playersText(added)}, as the World Editor's save gives every player of the map one: each at the valid place nearest to where the map's players file has it${around ? "" : " (the ground's pathing couldn't be read: at that place itself)"}.`;

/** What the user is told of the start locations addStartLocations left out on a partial load. */
export const startsNotOpenText = (notOpen: readonly number[]) =>
  `No start location added for ${playersText(notOpen)}: the place found is outside the open subterrains. Open them all (Open Subterrains…) and save to add ${notOpen.length === 1 ? "it" : "them"}.`;

/** What settlePlacedEdit reads besides the edit: the saved project's, the same whether the terrain editor is open. */
export interface SaveRulesIo {
  /** On a partial load (Open Subterrains…) the open subterrains' test, else null: the save then leaves the files'
   *  version as it is, and changes nothing outside them. */
  open: ((x: number, y: number) => boolean) | null;
  /** Whether Units on the Ground on Save is on. */
  groundOnSave: boolean;
  /** The saved ground with its tileset's water; null when it can't be read (nothing is grounded or added then). */
  terrain(): Promise<Terrain | null>;
  /** The placed types (the game's with the map's art); `unitMovesKnown` false while the map's unit data can't be read
   *  (the heights stay then, as the save leaves them). */
  objects(): Promise<{ skinOf: (p: Placed) => Skin | undefined; unitMovesKnown: boolean }>;
  /** The lights of the doodads' models (doodadLightsOf): the open terrain view's loader's, else read from the files. */
  lights(list: readonly Placed[]): Promise<DoodadLights>;
  /** What stands round where a start may go (meleesave.ts startSurroundings); null when it can't be read. */
  surroundings(terrain: Terrain): Promise<StartSurroundings | null>;
}

/** The w3i's players and playable area from its JSON; null when it is missing, kept raw or can't be read. */
function parsedInfo(text: string | null): { players?: unknown; cameraComplements?: number[] } | null {
  if (text === null) return null;
  try {
    const info = JSON.parse(text) as unknown;
    return info && typeof info === "object" && !Array.isArray(info) ? info as { players?: unknown; cameraComplements?: number[] } : null;
  } catch { return null; }
}

/**
 * Settles an AI tool's edit of a placement file as the terrain view's save would write it, in its order: the players
 * without a start location get one, Units on the Ground on Save (units), the players and w3i flags and the units'
 * layout (afterPlacedEdit), then the World Editor's version 13 with the doodads' model lights (left on a partial load).
 * Gives the w3i to write along (afterPlacedEdit), the players that got a start, those whose start lay outside the open
 * subterrains, and whether the ground round the starts could be read (startsAddedText).
 */
export async function settlePlacedEdit(edit: PlacedEditAfter & { file: PlacedFile }, io: SaveRulesIo): Promise<{ infoText: string | null; startsAdded: number[]; startsNotOpen: number[]; surroundingsRead: boolean }> {
  const { key, doc, list, file } = edit;
  const openAt: OpenAt = (p) => !io.open || io.open(p.position[0], p.position[1]);
  let startsAdded: number[] = [], startsNotOpen: number[] = [], surroundingsRead = false;
  if (key === "units") {
    const info = parsedInfo(edit.infoText);
    const objects = io.groundOnSave ? await io.objects() : null;
    const want = info && edit.startsBefore ? startsWanted(info.players, list, edit.startsBefore) : [];
    const terrain = want.length || objects?.unitMovesKnown ? await io.terrain() : null;
    if (terrain && info && want.length) {
      const around = await io.surroundings(terrain).catch(() => null);
      surroundingsRead = !!around;
      ({ added: startsAdded, notOpen: startsNotOpen } = addStartLocations(file, terrain, want, around, info, openAt));
    }
    if (terrain && objects?.unitMovesKnown) groundUnits(list, terrain, objects.skinOf, openAt);
  }
  const infoText = await afterPlacedEdit(edit);
  if (!io.open) {
    if (key === "units") editorUnitsVersion(doc);
    else editorDooVersion(doc, await io.lights(list));
  }
  return { infoText, startsAdded, startsNotOpen, surroundingsRead };
}

/** The w3i's flags as stored (war3map.w3i.json read through an edit's `read`): for an edit that moves units without
 *  changing what is placed (a ground tool's), so the flags stay. Undefined when the w3i is missing, kept raw or can't be
 *  read. */
export async function storedFlags(read: (path: string) => Promise<string | null>): Promise<number | undefined> {
  try {
    const text = await read("map/war3map.w3i.json");
    const flags = text === null ? undefined : (JSON.parse(text) as { flags?: unknown } | null)?.flags;
    return typeof flags === "number" ? flags : undefined;
  } catch { return undefined; }
}
