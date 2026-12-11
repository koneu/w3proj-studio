// A unit's, building's or hero's command card as the game lays it out, from object data (pure: data in, cards out).
// The grid is 4 columns (X 0..3) by 3 rows (Y 0..2); Y 0 is the top row. A card holds buttons at their Button Position.
//
// Cards: "main" (what the unit shows when selected), "skills" (a hero's skill menu: the research buttons of its hero
// abilities at their Research Button Position), "build" (the structures a worker builds, at their own Button Position).
//
// Rules chosen where the game isn't observed here (each is an assumption, not a measurement):
//   - Standard buttons come from what the unit can do (the game's ability lists don't hold Amov and Aatk of its own
//     units: a footman's is "Adef,Aihn"): a unit that can move (a speed above 0 and a movement type) gets Move, Stop, Hold
//     Position and Patrol, one that can attack (Attacks Enabled not 0) gets Attack, and Stop and Hold Position too (the
//     attack-only building such as a tower is assumed to show them). Amov and Aatk in the list give the same. A building that trains units (or has Aral) gives Set Rally Point, a worker
//     (Structures Built not empty) gives Build Structure (the main card's entry to the build card), a hero with hero
//     abilities gives Hero Abilities (the entry to the skills card). Their positions and hotkeys are the game's own
//     (CommandFunc.txt / CommandStrings.txt: Move 0,0 M; Stop 1,0 S; Hold 2,0 H; Attack 3,0 A; Patrol 0,1 P;
//     Rally 3,1 Y; Hero Abilities 3,1 O; Build 0,2 B; Cancel 3,2 Esc).
//   - Amov, Aatk and Aral in the ability list make no button of their own (the standard buttons stand for them).
//   - (The ability data of one that has no button: no icon and no tooltip at all, is left out by the caller.)
//   - A button position that isn't a number counts as 0; Y = -11 is the game's own "hidden" mark (about a hundred
//     campaign abilities use it): such a button isn't placed and isn't reported.
//   - Two buttons on one position: the game shows one. Assumed: the first placed, in this order: standard buttons,
//     abilities, hero abilities, units trained, upgrades researched, units sold, items sold, items made. The others
//     stay in the list as hidden (`shown: false`).
//   - Hotkeys are compared as upper-case text of every placed button of a card (the hidden one too), standard ones with
//     their keys; Cancel (Esc) takes part in positions only.

export type ObjectKind = "w3u" | "w3t" | "w3a" | "w3q";
export type CardId = "main" | "skills" | "build";
export const GRID_W = 4;
export const GRID_H = 3;
/** Y of a button the game doesn't show. */
export const HIDDEN_Y = -11;

export interface Costs { gold?: number; lumber?: number; food?: number; mana?: number }

/** What a button needs to know about an object. Position fields may be raw text from the data. */
export interface ButtonSource {
  kind: ObjectKind;
  id: string;
  /** The object's name. */
  name: string;
  /** The icon path as the data holds it; empty when none. */
  icon: string;
  x: number | string;
  y: number | string;
  hotkey: string;
  /** The tooltip's name line (Tip); the name when the data has none. */
  tip: string;
  /** The extended tooltip. */
  ubertip: string;
  costs: Costs;
  /** How many levels it has (1 for objects without). */
  levels: number;
}

/** `mode` "research": an ability as its hero skill menu button (research icon, position, hotkey and tooltips). */
export type SourceLookup = (kind: ObjectKind, id: string, mode: "normal" | "research", level: number) => ButtonSource | undefined;

export interface UnitCardInput {
  abilities: readonly string[];
  heroAbilities: readonly string[];
  trains: readonly string[];
  researches: readonly string[];
  builds: readonly string[];
  sellsUnits: readonly string[];
  sellsItems: readonly string[];
  makes: readonly string[];
  isHero: boolean;
  isBuilding: boolean;
  /** Whether the unit moves (speed and movement type) and attacks (Attacks Enabled). */
  canMove?: boolean;
  canAttack?: boolean;
  lookup: SourceLookup;
}

export type ButtonRole = "standard" | "ability" | "heroAbility" | "research" | "train" | "upgrade" | "build" | "sellUnit" | "sellItem" | "make" | "skill";
export type FindingKind = "clash" | "hotkey" | "outside" | "noicon";

export interface Button {
  role: ButtonRole;
  x: number;
  y: number;
  name: string;
  tip: string;
  ubertip: string;
  hotkey: string;
  icon: string;
  costs: Costs;
  levels: number;
  /** The object it stands for (clicking opens it); null for a standard button. */
  ref: { kind: ObjectKind; id: string } | null;
  /** The standard button's name (Move …), else undefined. */
  standard?: string;
  /** Whether the game draws it: false for a button another one covers, or one outside the grid. */
  shown: boolean;
  problems: FindingKind[];
}

export interface Finding {
  kind: FindingKind;
  card: CardId;
  message: string;
  refs: { kind: ObjectKind; id: string }[];
}

export interface Card {
  id: CardId;
  title: string;
  buttons: Button[];
  findings: Finding[];
}

interface Std { name: string; x: number; y: number; hotkey: string; icon: string }
const ART = "ReplaceableTextures\\CommandButtons\\";
export const STANDARD: Readonly<Record<string, Std>> = {
  move: { name: "Move", x: 0, y: 0, hotkey: "M", icon: `${ART}BTNMove.blp` },
  stop: { name: "Stop", x: 1, y: 0, hotkey: "S", icon: `${ART}BTNStop.blp` },
  hold: { name: "Hold Position", x: 2, y: 0, hotkey: "H", icon: `${ART}BTNHoldPosition.blp` },
  attack: { name: "Attack", x: 3, y: 0, hotkey: "A", icon: `${ART}BTNAttack.blp` },
  patrol: { name: "Patrol", x: 0, y: 1, hotkey: "P", icon: `${ART}BTNPatrol.blp` },
  rally: { name: "Set Rally Point", x: 3, y: 1, hotkey: "Y", icon: `${ART}BTNRallyPoint.blp` },
  skill: { name: "Hero Abilities", x: 3, y: 1, hotkey: "O", icon: `${ART}BTNSkillz.blp` },
  build: { name: "Build Structure", x: 0, y: 2, hotkey: "B", icon: `${ART}BTNBasicStruct.blp` },
  cancel: { name: "Cancel", x: 3, y: 2, hotkey: "", icon: `${ART}BTNCancel.blp` },
};

/** The abilities the standard buttons stand for. */
const STANDARD_ABILITY = new Set(["amov", "aatk", "aral"]);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (list: readonly string[], id: string) => list.some((x) => same(x, id));

/** A button position value as a grid number: text that isn't a number counts as 0 (see the rules above). */
export function positionOf(v: number | string): number {
  const n = typeof v === "number" ? v : v.trim() === "" ? 0 : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** A list value ("hfoo,hrif", "_" or "-" for none) as ids; blanks and the none marks are left out. */
export function idList(value: string): string[] {
  return value.split(",").map((s) => s.trim()).filter((s) => s !== "" && s !== "_" && s !== "-");
}

const stdButton = (key: string): Button => {
  const s = STANDARD[key];
  return { role: "standard", x: s.x, y: s.y, name: s.name, tip: s.name, ubertip: "", hotkey: s.hotkey, icon: s.icon, costs: {}, levels: 1, ref: null, standard: key, shown: true, problems: [] };
};

function fromSource(role: ButtonRole, s: ButtonSource): Button {
  return { role, x: positionOf(s.x), y: positionOf(s.y), name: s.name, tip: s.tip || s.name, ubertip: s.ubertip, hotkey: s.hotkey, icon: s.icon, costs: s.costs, levels: s.levels, ref: { kind: s.kind, id: s.id }, shown: true, problems: [] };
}

const label = (b: Button) => (b.ref ? `${b.ref.id} ${b.name}`.trim() : b.name);
const inGrid = (b: Button) => b.x >= 0 && b.x < GRID_W && b.y >= 0 && b.y < GRID_H;

/** Marks what shows and what is wrong on a card's placed buttons (in their order). */
function check(id: CardId, title: string, placed: Button[]): Card {
  const findings: Finding[] = [];
  const refs = (bs: Button[]) => bs.flatMap((b) => (b.ref ? [b.ref] : []));
  const add = (b: Button[], kind: FindingKind, message: string) => {
    for (const x of b) if (!x.problems.includes(kind)) x.problems.push(kind);
    findings.push({ kind, card: id, message, refs: refs(b) });
  };
  for (const b of placed) if (b.y === HIDDEN_Y) b.shown = false;
  const buttons = placed.filter((b) => b.y !== HIDDEN_Y);
  for (const b of buttons) {
    if (!inGrid(b)) {
      b.shown = false;
      add([b], "outside", `${label(b)}: position (${b.x}, ${b.y}) is outside the ${GRID_W} x ${GRID_H} grid, the game doesn't show it`);
    }
    if (!b.icon.trim() && b.role !== "standard") add([b], "noicon", `${label(b)}: has no icon`);
  }
  const at = new Map<string, Button[]>();
  for (const b of buttons) if (inGrid(b)) at.set(`${b.x},${b.y}`, [...(at.get(`${b.x},${b.y}`) ?? []), b]);
  for (const [pos, list] of at) {
    if (list.length < 2) continue;
    for (const x of list.slice(1)) x.shown = false;
    add(list, "clash", `${list.map(label).join(" and ")} are both at (${pos.replace(",", ", ")}): the game shows only ${label(list[0])}`);
  }
  const keys = new Map<string, Button[]>();
  for (const b of buttons) {
    const k = b.hotkey.trim().toUpperCase();
    if (k) keys.set(k, [...(keys.get(k) ?? []), b]);
  }
  for (const [k, list] of keys) if (list.length > 1) add(list, "hotkey", `${list.map(label).join(" and ")} have the same hotkey ${k}`);
  return { id, title, buttons: placed, findings };
}

/** The cards of a unit: the main card, a hero's skill menu, a worker's build menu. `level`: the ability level the
 *  tooltips and costs are read at (1 = the first). */
export function layoutCommandCards(u: UnitCardInput, level = 1): Card[] {
  const main: Button[] = [];
  const ask = (kind: ObjectKind, id: string, mode: "normal" | "research" = "normal") => u.lookup(kind, id, mode, level);
  const place = (into: Button[], role: ButtonRole, kind: ObjectKind, ids: readonly string[], mode: "normal" | "research" = "normal") => {
    for (const id of ids) {
      if (kind === "w3a" && mode === "normal" && STANDARD_ABILITY.has(id.toLowerCase())) continue;
      const s = ask(kind, id, mode);
      if (s) into.push(fromSource(role, s));
    }
  };
  const mover = !!u.canMove || has(u.abilities, "Amov"), attacker = !!u.canAttack || has(u.abilities, "Aatk");
  if (mover) main.push(stdButton("move"));
  if (mover || attacker) main.push(stdButton("stop"), stdButton("hold"));
  if (attacker) main.push(stdButton("attack"));
  if (mover) main.push(stdButton("patrol"));
  if (u.isBuilding && (u.trains.length > 0 || has(u.abilities, "Aral"))) main.push(stdButton("rally"));
  if (u.builds.length > 0) main.push(stdButton("build"));
  if (u.isHero && u.heroAbilities.length > 0) main.push(stdButton("skill"));
  place(main, "ability", "w3a", u.abilities);
  place(main, "heroAbility", "w3a", u.heroAbilities);
  place(main, "train", "w3u", u.trains);
  place(main, "upgrade", "w3q", u.researches);
  place(main, "sellUnit", "w3u", u.sellsUnits);
  place(main, "sellItem", "w3t", u.sellsItems);
  place(main, "make", "w3t", u.makes);
  const cards = [check("main", "Command card", main)];
  if (u.isHero && u.heroAbilities.length > 0) {
    const skills: Button[] = [];
    place(skills, "research", "w3a", u.heroAbilities, "research");
    skills.push(stdButton("cancel"));
    cards.push(check("skills", "Hero skills", skills));
  }
  if (u.builds.length > 0) {
    const build: Button[] = [];
    place(build, "build", "w3u", u.builds);
    build.push(stdButton("cancel"));
    cards.push(check("build", "Build menu", build));
  }
  return cards;
}

/** The highest level count among the abilities of the cards' buttons (what the level switch offers). */
export function maxLevels(cards: readonly Card[]): number {
  return Math.max(1, ...cards.flatMap((c) => c.buttons.filter((b) => b.ref?.kind === "w3a").map((b) => b.levels)));
}

/** The lines a button's tooltip shows besides its texts: costs as "Gold 135", in the game's order. */
export function costLines(c: Costs): string[] {
  const out: string[] = [];
  if (c.gold) out.push(`Gold ${c.gold}`);
  if (c.lumber) out.push(`Lumber ${c.lumber}`);
  if (c.food) out.push(`Food ${c.food}`);
  if (c.mana) out.push(`Mana ${c.mana}`);
  return out;
}
