// The "Properties" part of the terrain viewer's Selection panel: the fields of unitprops.ts for the
// selected placed objects, one control each. Every control hands one change to the host, which makes
// it one undo step (or refuses it whole) and shows the panel again. With several objects selected it
// shows the fields they all have; a value they don't share shows as "mixed" and stays as it is until
// something is chosen.

import { h } from "../../workbench/dom";
import {
  ACQUIRE_CAMP, ACQUIRE_NORMAL, CAMP_RANGE, COLORS, DEFAULT, activeOthers, attributesAt, commonFields, isActive, maxSkillLevel, pointsSpent,
  heroPools, randomItemLabel, sameValue, setTotal, skinOfEntry, type PropChange, type TypeFacts,
} from "./unitprops";
import type { Placed } from "./objectskins";
import { lightValue, tiltOf, toDegrees, type LightKey } from "./doodadtilt";
import {
  ITEM_CLASSES, MAX_RANDOM_LEVEL, positionsFor, randomOf, randomWhatOf, type RandomChoice, type RandomGroup, type RandomUnit,
} from "../../lib/terrain/randomplace";

export interface PropsPanelHost {
  items: { entry: Placed; facts: TypeFacts }[];
  /** Shown, nothing can be changed (a read-only document). */
  readOnly?: boolean;
  /** The map's regions (war3map.w3r): number and name. */
  regions: { index: number; name: string }[];
  /** Map Properties' random groups; null when war3map.w3i couldn't be read. */
  groups: RandomGroup[] | null;
  /** Opens Map Properties on its random groups (the World Editor's Edit Random Groups). */
  editGroups?(): void;
  /** Makes the change as one undo step and shows the panel again; the reason when it's refused. */
  change(c: PropChange): string | null;
  /** Display name of an object id. */
  name(id: string, kinds?: string[]): Promise<string | undefined>;
  /** The object browser over `kinds`; the id, or undefined when cancelled. */
  pick(title: string, kinds: string[]): Promise<string | undefined>;
  /** A player colour's name (0 Red …). */
  colorName(n: number): string;
  /** Tells the user why a change was refused. */
  warn(message: string): void;
}

type Entry = Placed & Record<string, unknown>;
const MIXED = "mixed";

/** The number fields of a light, as the World Editor's Lights tab names them (its scales: doodadtilt.ts). */
const LIGHT_LABELS: readonly [LightKey, string][] = [["intensity", "Intensity"], ["shadowStart", "Shadow start"], ["shadowEnd", "Shadow end"],
  ["quadratic", "Quadratic"], ["linear", "Linear falloff"], ["damping", "Damping"]];

const row = (label: string, ...els: (Node | string)[]) =>
  h("div.terrain-sel-row.terrain-prop-row", {}, h("span.muted", {}, label), h("span.terrain-prop-value", {}, ...els));

/** A drop-down; `value` undefined: the objects differ ("mixed", until something is chosen). */
function select(value: string | undefined, options: [string, string][], prop: string, commit: (v: string) => void): HTMLSelectElement {
  const opts = value === undefined ? [["", MIXED] as [string, string], ...options] : [...options];
  if (value !== undefined && !opts.some(([v]) => v === value)) opts.push([value, `#${value}`]);
  const sel = h("select.terrain-prop-select", { "data-prop": prop, onchange: () => { if (sel.value !== "") commit(sel.value); } },
    ...opts.map(([v, label]) => h("option", { value: v, selected: v === (value ?? "") }, label)));
  return sel;
}

/** An id shown with its name once known. */
function named(host: PropsPanelHost, id: string, kinds?: string[]): HTMLElement {
  const random = randomItemLabel(id);
  const el = h("span.terrain-prop-name", { title: id }, random ?? id);
  if (random) return el;
  // The whole name in the tooltip too: a narrow side view cuts it off with an ellipsis.
  void host.name(id, kinds).then((n) => { if (n) el.textContent = el.title = `${n} (${id})`; }).catch(() => { /* id stays */ });
  return el;
}

const RANDOM_TITLES = { unit: "Random unit", building: "Random building", item: "Random item" } as const;
const ANY_OF = { unit: "Any neutral hostile unit", building: "Any neutral passive building", item: "Any item" } as const;

/** The World Editor's Random Unit tab for Random Units, Buildings or Items of one id: any of a level (an item also of
 *  a class; a building any neutral passive one), a random group's position, or the object's own table of types and
 *  chances (Use Custom Table). Each control sends the whole choice. */
function randomRows(host: PropsPanelHost, entries: readonly Entry[], send: (c: PropChange) => void): HTMLElement[] {
  const what = randomWhatOf(entries[0].id)!;
  const choice = sameValue(entries, (e) => randomOf(e as unknown as Record<string, unknown>));
  const kinds = what === "item" ? ["w3t"] : ["w3u"];
  const plural = what === "item" ? "items" : `${what}s`;
  const choose = (v: RandomChoice) => send({ field: "random", value: v });
  const usable = (host.groups ?? []).filter((g) => positionsFor(g, what).length);
  const out: HTMLElement[] = [h("div.terrain-sel-sub.muted", {}, RANDOM_TITLES[what])];
  const by = select(choice === undefined ? undefined : choice?.by ?? "unknown", [
    ["level", ANY_OF[what]], ["group", "From a random group"], ["table", "Own table"],
    ...(choice === null ? [["unknown", "Unknown (kept as stored)"] as [string, string]] : []),
  ], "random-by", (v) => {
    if (v === "level") choose({ by: "level", level: what === "building" ? -1 : 1, ...(what === "item" ? { itemClass: 0 } : {}) });
    else if (v === "table") choose({ by: "table", units: [] });
    else if (v === "group") {
      const g = usable[0];
      if (!g) { host.warn(host.groups === null ? "Map Properties couldn't be read (war3map.w3i), so its random groups aren't known." : `No random group of Map Properties has a position for ${plural}.`); return; }
      choose({ by: "group", group: g.number, position: positionsFor(g, what)[0] });
    }
  });
  out.push(row("Chosen from", by));
  if (!choice) return out;
  if (choice.by === "level" && what !== "building") {
    out.push(row("Level", select(String(choice.level), [["-1", "Any"], ...Array.from({ length: MAX_RANDOM_LEVEL + 1 }, (_, i) => [String(i), String(i)] as [string, string])],
      "random-level", (v) => choose({ ...choice, level: Number(v) }))));
    if (what === "item") {
      out.push(row("Class", select(String(choice.itemClass ?? 0), ITEM_CLASSES.map((c, i) => [String(i), c] as [string, string]),
        "random-class", (v) => choose({ ...choice, itemClass: Number(v) }))));
    }
  } else if (choice.by === "group") {
    const g = (host.groups ?? []).find((x) => x.number === choice.group);
    const groupOptions = usable.map((x) => [String(x.number), `${x.number}: ${x.name}`] as [string, string]);
    out.push(row("Group", select(String(choice.group), groupOptions, "random-group", (v) => {
      const next = usable.find((x) => String(x.number) === v);
      if (next) choose({ by: "group", group: next.number, position: positionsFor(next, what)[0] });
    }), ...(host.editGroups ? [" ", h("button", { title: "Map Properties › Random Groups", onclick: () => host.editGroups?.() }, "Edit…")] : [])));
    const positions = g ? positionsFor(g, what) : [];
    out.push(row("Position", select(String(choice.position), positions.map((p) => [String(p), `Position ${p + 1}`] as [string, string]),
      "random-position", (v) => choose({ ...choice, position: Number(v) }))));
  } else if (choice.by === "table") {
    const units = choice.units;
    const put = (list: RandomUnit[]) => choose({ by: "table", units: list });
    units.forEach((u, i) => {
      const chance = h("input.terrain-sel-num.terrain-prop-chance", { type: "number", min: 0, max: 100, step: 1, value: String(u.chance), "data-prop": `random-chance-${i}`, title: "Chance in percent",
        onchange: () => {
          const v = Number(chance.value);
          if (chance.value.trim() === "" || !Number.isFinite(v)) { chance.value = String(u.chance); return; }
          put(units.map((x, k) => (k === i ? { ...x, chance: v } : x)));
        } });
      out.push(row("", named(host, u.id, kinds), " ", chance, "%",
        h("button.icon-button", { title: "Take it out of the table", "data-prop": `random-remove-${i}`, onclick: () => put(units.filter((_, k) => k !== i)) }, "×")));
    });
    const total = setTotal(units);
    const add = h("button", { "data-prop": "random-add", title: `Add a type to the table (the World Editor's New Unit)`, onclick: async () => {
      const picked = await host.pick(`Add to the random ${what}'s table`, kinds);
      if (picked !== undefined) put([...units, { id: picked, chance: Math.max(0, 100 - total) }]);
    } }, "Add…");
    out.push(row(units.length ? "Total" : "", ...(units.length ? [h(total > 100 ? "span.terrain-prop-over" : "span", { title: total > 100 ? "More than 100%: the game picks by the chances' shares" : "" }, `${total}%`), " "] : [h("span.muted", {}, "empty: nothing is placed "), " "]), add));
  }
  return out;
}

/** The properties of the selected objects, or null when none apply. */
export function propsPanel(host: PropsPanelHost): HTMLElement | null {
  const items = host.items, entries = items.map((it) => it.entry as Entry);
  const fields = commonFields(items);
  if (!fields.length) return null;
  const same = <T,>(get: (e: Entry) => T) => sameValue(entries, (e) => get(e as Entry));
  const send = (c: PropChange) => { const why = host.change(c); if (why) host.warn(`Not changed: ${why}`); };
  const facts = items[0].facts;

  /** A number box; empty with a placeholder for "default" (when allowed) or mixed values. */
  const numberBox = (value: number | undefined, opts: { min?: number; max?: number; step?: number | "any"; empty?: number; placeholder?: string; title?: string; prop: string }, commit: (v: number) => void) => {
    const shown = value === undefined || value === opts.empty ? "" : String(value);
    const input = h("input.terrain-sel-num", {
      type: "number", value: shown, min: opts.min, max: opts.max, step: opts.step ?? 1, title: opts.title ?? "",
      placeholder: value === undefined ? MIXED : (opts.placeholder ?? ""), "data-prop": opts.prop,
      onchange: () => {
        const text = input.value.trim();
        if (text === "") { if (opts.empty !== undefined) commit(opts.empty); else input.value = shown; return; }
        const v = Number(text);
        if (Number.isFinite(v)) commit(v); else input.value = shown;
      },
    });
    return input;
  };
  const rows: HTMLElement[] = [];
  const ofMax = (n: number) => (n > 0 ? h("span.muted", {}, ` of ${n}`) : "");
  const maxShared = (get: (f: TypeFacts) => number) => { const v = items.map((it) => get(it.facts)); return v.every((x) => x === v[0]) ? v[0] : 0; };
  /** Hit points (0) or mana (1) the objects have in full, if they all have the same: a hero's grow with its attributes. */
  const pool = (k: 0 | 1) => {
    const v = items.map((it) => (it.facts.hero ? heroPools(it.facts, it.entry)?.[k] ?? 0 : k === 0 ? it.facts.maxHp : it.facts.maxMana));
    return v.every((x) => x === v[0]) ? Math.floor(v[0]) : 0;
  };

  for (const field of fields) {
    switch (field) {
      case "hp":
        rows.push(row("Hit points %", numberBox(same((e) => e.hp as number), { min: 1, max: 100, empty: DEFAULT, placeholder: "100 (default)", prop: "hp",
          title: "Percent of the type's hit points. Empty: the default (full)." }, (v) => send({ field: "hp", value: v })),
        ofMax(pool(0))));
        break;
      case "mana":
        rows.push(row("Mana", numberBox(same((e) => e.mana as number), { min: 1, empty: DEFAULT, placeholder: "default", prop: "mana",
          title: "Mana points the unit starts with. Empty: the default." }, (v) => send({ field: "mana", value: v })),
        ofMax(pool(1))));
        break;
      case "gold":
        rows.push(row("Gold", numberBox(same((e) => e.gold as number), { min: 0, step: 100, prop: "gold", title: "Gold in the mine" }, (v) => send({ field: "gold", value: v }))));
        break;
      case "level":
        rows.push(row("Hero level", numberBox(same((e) => e.level as number), { min: 1, max: facts.maxLevel, prop: "level",
          title: "Lowering it takes back skill points it no longer has" }, (v) => send({ field: "level", value: v })), ofMax(facts.maxLevel)));
        break;
      case "attributes": {
        const stats = same((e) => [e.strength, e.agility, e.intelligence] as number[]);
        const isDefault = stats !== undefined && stats.every((v) => v === 0);
        const level = same((e) => e.level as number) ?? 1;
        const shownStats = isDefault ? attributesAt(facts, level) ?? [0, 0, 0] : stats;
        const boxes = ["Strength", "Agility", "Intelligence"].map((label, i) => numberBox(shownStats?.[i], { min: 1, prop: `attr-${i}`, title: label }, (v) => {
          const next = [...(shownStats ?? [1, 1, 1])] as [number, number, number];
          next[i] = v;
          send({ field: "attributes", value: next });
        }));
        // Mixed attributes: one box would set the other two as well, so only Default can be chosen for all.
        if (isDefault || stats === undefined) for (const b of boxes) b.disabled = true;
        const def = h("input", { type: "checkbox", checked: isDefault, indeterminate: stats === undefined, "data-prop": "attr-default", onchange: () => {
          send({ field: "attributes", value: def.checked ? null : (attributesAt(facts, level) ?? [1, 1, 1]) });
        } });
        rows.push(row("Attributes", h("label.terrain-prop-check", { title: "The hero's own attributes for its level" }, def, " Default")),
          row("Str/Agi/Int", h("span.terrain-sel-triple", {}, ...boxes)));
        break;
      }
      case "skills": {
        // Several heroes (of one type): a skill they don't all have at one level shows as mixed.
        const e = entries[0];
        type Abilities = { id: string; level: number; autocast: number }[];
        const abilities = (e.abilities as Abilities) ?? [];
        const level = (e.level as number) ?? 1;
        const spent = pointsSpent(abilities);
        rows.push(h("div.terrain-sel-sub.muted", {}, entries.length > 1 ? "Skills" : `Skills: ${spent} of ${level} point${level === 1 ? "" : "s"} spent`));
        for (const s of facts.skills) {
          const now = same((x) => ((x.abilities as Abilities) ?? []).find((a) => a.id === s.id)?.level ?? 0);
          const max = maxSkillLevel(s, level, facts.levelSkip);
          rows.push(row("", named(host, s.id, ["w3a"]), numberBox(now, { min: 0, max: s.levels, prop: `skill-${s.id}`,
            title: `Up to level ${max} at hero level ${level} (the skill has ${s.levels})` }, (v) => send({ field: "skill", id: s.id, level: v })), ofMax(s.levels)));
        }
        // Skills the hero has learned that its type no longer lists: shown, and can be taken off.
        for (const a of abilities.filter((x) => x.level > 0 && !facts.skills.some((s) => s.id === x.id))) {
          rows.push(row("", named(host, a.id, ["w3a"]), ` level ${a.level} `,
            h("button.icon-button", { title: "Not one of this hero's skills: take it off", onclick: () => send({ field: "skill", id: a.id, level: 0 }) }, "×")));
        }
        break;
      }
      case "active": {
        // The World Editor's Abilities tab, its Active boxes: abilities placed switched on (autocast, or a toggle
        // like Defend). Objects of one type; one that differs shows as mixed until clicked.
        rows.push(h("div.terrain-sel-sub.muted", {}, "Abilities placed switched on"));
        const ids = [...new Set([...facts.toggles, ...entries.flatMap((e) => activeOthers(e, facts))])];
        for (const id of ids) {
          const now = same((e) => isActive(e, id));
          const own = facts.toggles.includes(id);
          const box = h("input", { type: "checkbox", "data-prop": `active-${id}`, checked: now === true,
            title: own ? "Active: the unit starts with it switched on" : "Not one of this unit type's: it can only be switched off",
            onchange: () => send({ field: "active", id, on: box.checked }) });
          box.indeterminate = now === undefined;
          if (!own && now === false) continue;
          rows.push(row("", h("label.terrain-prop-check", {}, box, " ", named(host, id, ["w3a"]))));
        }
        break;
      }
      case "inventory": {
        const slots = Math.max(facts.slots, ...entries.flatMap((e) => ((e.inventory as { slot: number }[]) ?? []).map((it) => it.slot + 1)));
        rows.push(h("div.terrain-sel-sub.muted", {}, "Inventory"));
        for (let slot = 0; slot < slots; slot++) {
          const id = same((e) => ((e.inventory as { slot: number; id: string }[]) ?? []).find((it) => it.slot === slot)?.id ?? null);
          const choose = h("button", { "data-prop": `slot-${slot}`, title: "Choose an item for this slot", onclick: async () => {
            const picked = await host.pick(`Item for slot ${slot + 1}`, ["w3t"]);
            if (picked !== undefined) send({ field: "slot", slot, id: picked });
          } }, "Choose…");
          rows.push(row(`Slot ${slot + 1}`, id === undefined ? MIXED : id === null ? h("span.muted", {}, "empty") : named(host, id, ["w3t"]), " ", choose,
            ...(id !== null ? [h("button.icon-button", { title: "Empty this slot", onclick: () => send({ field: "slot", slot, id: null }) }, "×")] : [])));
        }
        break;
      }
      case "acquire": {
        const ta = same((e) => e.targetAcquisition as number);
        const mode = ta === undefined ? undefined : ta === ACQUIRE_NORMAL ? "normal" : ta === ACQUIRE_CAMP ? "camp" : "custom";
        // The World Editor offers Normal and Camp; a range of its own (MCP place_objects can give one) is shown and kept.
        const normal = maxShared((f) => f.acquireRange);
        const options: [string, string][] = [["normal", normal > 0 ? `Normal (${normal})` : "Normal"], ["camp", `Camp (${CAMP_RANGE})`],
          ...(mode === "custom" ? [["custom", "Own range"] as [string, string]] : [])];
        const sel = select(mode, options, "acquire", (v) => {
          if (v === "normal") send({ field: "acquire", value: ACQUIRE_NORMAL });
          else if (v === "camp") send({ field: "acquire", value: ACQUIRE_CAMP });
        });
        rows.push(row("Acquire range", sel, ...(mode === "custom" ? [numberBox(ta, { min: 1, max: 5000, step: 50, prop: "acquire-range" }, (v) => send({ field: "acquire", value: v }))] : [])));
        break;
      }
      case "waygate": {
        const wg = same((e) => e.waygate as number);
        rows.push(row("Destination", select(wg === undefined ? undefined : String(wg), [[String(DEFAULT), "None (inactive)"], ...host.regions.map((r) => [String(r.index), r.name] as [string, string])],
          "waygate", (v) => send({ field: "waygate", value: Number(v) }))));
        break;
      }
      case "color": {
        const c = same((e) => e.color as number);
        rows.push(row("Custom colour", select(c === undefined ? undefined : String(c), [[String(DEFAULT), "None (the owner's)"], ...Array.from({ length: COLORS }, (_, i) => [String(i), host.colorName(i)] as [string, string])],
          "color", (v) => send({ field: "color", value: Number(v) }))));
        break;
      }
      case "life":
        rows.push(row("Life %", numberBox(same((e) => e.life as number), { min: 0, max: 100, prop: "life", title: "Percent of its hit points; 0 places it dead" }, (v) => send({ field: "life", value: v })),
          ofMax(maxShared((f) => f.maxHp))));
        break;
      case "skin": {
        // The World Editor's Skin (Choose Skin lists the types of the object's kind): null is the type's own look.
        const skin = same((e) => (skinOfEntry(e) === e.id ? null : skinOfEntry(e)));
        const kinds = [facts.kind];
        const choose = h("button", { "data-prop": "skin", title: "Draw and create it with another type's look (the game's BlzCreateUnitWithSkin)", onclick: async () => {
          const picked = await host.pick("Skin", kinds);
          if (picked !== undefined) send({ field: "skin", value: picked });
        } }, "Choose…");
        rows.push(row("Skin", skin === undefined ? MIXED : skin === null ? h("span.muted", {}, "its own") : named(host, skin, kinds), " ", choose,
          ...(skin !== null ? [h("button.icon-button", { "data-prop": "skin-own", title: "Back to the type's own look", onclick: () => send({ field: "skin", value: null }) }, "×")] : [])));
        break;
      }
      case "random":
        rows.push(...randomRows(host, entries, send));
        break;
      case "tilt":
        // Doodad Properties' Roll and Pitch, in degrees (stored in radians: doodadtilt.ts).
        for (const [key, label] of [["roll", "Roll"], ["pitch", "Pitch"]] as const) {
          rows.push(row(`${label} °`, numberBox(same((e) => { const t = tiltOf(e); return t ? toDegrees(t[key]) : 0; }), { step: "any", prop: key,
            title: `${label} in degrees: the model turned about its own ${key === "roll" ? "x (front)" : "y (side)"} axis` }, (v) => send({ field: key, value: v }))));
        }
        break;
      case "lights": {
        // The Lights tab of one doodad: each light of its file (war3map.doo v13 `extras`, doodadtilt.ts).
        const blocks = (entries[0].extras as number[][]) ?? [];
        blocks.forEach((b, i) => {
          const set = (key: LightKey, value: number) => send({ field: "light", index: i, key, value });
          rows.push(h("div.terrain-sel-sub.muted", {}, blocks.length > 1 ? `Light ${i + 1}` : "Light"));
          const shadows = h("input", { type: "checkbox", checked: lightValue(b, "shadows") === 1, "data-prop": `light-${i}-shadows`,
            onchange: () => set("shadows", shadows.checked ? 1 : 0) });
          const argb = lightValue(b, "color");
          const hex = `#${(argb & 0xffffff).toString(16).padStart(6, "0")}`;
          const color = h("input.terrain-prop-color", { type: "color", value: hex, "data-prop": `light-${i}-color`, title: "Color",
            onchange: () => set("color", ((argb & 0xff000000) | parseInt(color.value.slice(1), 16)) >>> 0) });
          rows.push(row("Color", color, " ", h("label.terrain-prop-check", {}, shadows, " Casts shadows")));
          for (const [key, label] of LIGHT_LABELS) {
            rows.push(row(label, numberBox(lightValue(b, key), { step: "any", prop: `light-${i}-${key}`, title: label }, (v) => set(key, v))));
          }
        });
        break;
      }
      case "drops":
        // A block of its own higher up in the panel (dropsedit.ts dropsBlock).
        break;
    }
  }
  if (!rows.length) return null;
  // A fieldset: read-only, every control in it is off at once.
  return h("fieldset.terrain-props", { disabled: !!host.readOnly },
    h("legend.terrain-sel-sub.muted", {}, items.length > 1 ? `Properties (${items.length} objects)` : "Properties"), ...rows);
}
