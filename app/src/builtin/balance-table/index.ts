// Balance Table: the map's units side by side, with the numbers the fields come to (damage per second, effective hit
// points, cost per DPS). It opens as a tab; a click on a row opens the unit in the Object Editor. The arithmetic is
// lib/objects/balance.ts. Two rows ticked in the first column are compared in a panel above the table (lib/objects/fight.ts):
// what each hits the other for, in how many hits and seconds, and what it gets per cost and per food.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type LiveObject, type ObjectsService } from "../../extensions/services";
import { findCampaign, readCampaignMisc } from "../../lib/objects/campaign";
import { GAME_CONSTANT_FILES, MAP_CONSTANTS } from "../../lib/objects/constlimits";
import {
  balanceRow, parseDefenseOrder, readBalanceConstants, sortRows,
  type AttackInput, type BalanceConstants, type SortKey, type UnitInput,
} from "../../lib/objects/balance";
import { fight, FIGHT_LEFT_OUT, type AttackResult, type Direction } from "../../lib/objects/fight";
import { loadKind, type KindData } from "../../lib/objects/metadata";
import { h } from "../../workbench/dom";

const EDITOR_PATH = "w3:balance-table";

/** The numbers shown to one decimal, whole numbers without; null as a dash. */
const fmt = (n: number | null, digits = 1) => (n === null || !Number.isFinite(n) ? "–" : String(Math.round(n * 10 ** digits) / 10 ** digits));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A comma list field ("ground,structure") as lower case words. */
const list = (v: unknown) => String(v ?? "").split(",").map((t) => t.trim().toLowerCase()).filter((t) => t !== "");

/** The number a field value stands for ("-", "_" and empty are 0). */
const num = (v: unknown) => { const n = typeof v === "number" ? v : Number(String(v ?? "").trim()); return Number.isFinite(n) ? n : 0; };

interface Loaded { units: UnitInput[]; constants: BalanceConstants; heroes: number; total: number }

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(
    w3.commands.register("w3.balanceTable.open", () => w3.editors.open(EDITOR_PATH)),
    w3.editors.registerProvider("w3.balanceTable", {
      resolve(el) {
        const root = h("div.settings.bal");
        el.append(root);
        let showAll = false, extra = false, ehpType = "", picked: string[] = [], level = 1, sortKey: SortKey | null = null, descending = false;
        let loaded: Loaded | null = null, error = "", loading = true, token = 0, closed = false;
        let objects: ObjectsService | null = null;
        const subs: { dispose(): void }[] = [];

        const load = async () => {
          const mine = ++token, project = w3.workspace.project()?.root ?? null;
          const current = () => !closed && mine === token && (w3.workspace.project()?.root ?? null) === project;
          try {
            if (!project) { loaded = null; error = "Open a map to see its units."; loading = false; render(); return; }
            const svc = objects ?? (objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE));
            if (!current()) return;
            if (!subs.length) subs.push(svc.onDidEdit((kind) => { if (kind === "w3u") void load(); }));
            const next = await build(w3, svc, showAll);
            if (!current()) return;
            loaded = next; error = "";
          } catch (e) {
            if (!current()) return;
            loaded = null; error = e instanceof Error ? e.message : String(e);
          }
          loading = false;
          render();
        };

        const header = (label: string, key: SortKey, title?: string, numeric = true) =>
          h("th", { class: numeric ? "num" : "" },
            h("button.link-inline.bal-sort", {
              title: title ?? `Sort by ${label}`, "data-sort": key,
              onclick: () => { if (sortKey === key) descending = !descending; else { sortKey = key; descending = numeric; } render(); },
            }, label + (sortKey === key ? (descending ? " ▼" : " ▲") : "")));

        const render = () => {
          const toolbar = h("div.bal-toolbar", {},
            h("h1", {}, "Balance Table"),
            h("label.bal-switch", { title: "Custom and changed units, or every unit of the game and the map" },
              h("input", { type: "checkbox", checked: showAll, onchange: (e: Event) => { showAll = (e.target as HTMLInputElement).checked; loading = true; void load(); } }),
              " All units"),
            h("label.bal-switch", { title: "The hero level the heroes' rows are worked out at (1 to the map's highest hero level)" },
              " Hero level ",
              h("input.bal-level", {
                type: "number", min: 1, max: loaded?.constants.hero.maxLevel ?? 10, step: 1, value: String(level), style: "width:4em",
                onchange: (e: Event) => {
                  const max = loaded?.constants.hero.maxLevel ?? 10, n = Math.floor(Number((e.target as HTMLInputElement).value));
                  level = Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : 1;
                  render();
                },
              })),
            h("label.bal-switch", { title: "Two more columns for every row: the best attack's damage per second, and effective hit points against the attack type picked here" },
              h("input.bal-extra", { type: "checkbox", checked: extra, onchange: (e: Event) => { extra = (e.target as HTMLInputElement).checked; render(); } }),
              " DPS and EHP columns vs ",
              h("select.bal-ehp-type", { onchange: (e: Event) => { ehpType = (e.target as HTMLSelectElement).value; render(); } },
                ...[...(loaded?.constants.damageBonus.keys() ?? [])].map((t) => h("option", { value: t, selected: t === (ehpType || [...(loaded?.constants.damageBonus.keys() ?? [])][0]) }, capital(t))))));
          if (!loaded) { root.replaceChildren(toolbar, h("div.muted.bal-note", {}, error || (loading ? "Reading the units…" : ""))); return; }
          const { constants, heroes } = loaded;
          level = Math.min(level, constants.hero.maxLevel);
          const all = loaded.units.map((u) => balanceRow(u, constants, level));
          picked = picked.filter((id) => loaded!.units.some((u) => u.id === id));
          const rows = sortKey ? sortRows(all, sortKey, descending) : all;
          const types = [...constants.damageBonus.keys()];
          const typeAt = Math.max(0, types.indexOf(ehpType || types[0]));
          const head = h("tr", {},
            h("th", { title: "Tick two rows to compare them" }, ""),
            header("Name", "name", undefined, false), header("Id", "id", undefined, false),
            header("DPS 1", "dps1", "Damage per second of attack 1: (base + dice × (sides + 1) / 2) / cooldown"), header("DPS 2", "dps2", "Damage per second of attack 2 (only when enabled)"),
            header("Hit points", "hp"), header("Armour", "armor"), header("Armour type", "armorType", undefined, false),
            ...types.map((t, i) => header(`EHP ${capital(t)}`, `ehp${i}`, `Effective hit points against ${t} attacks: hit points / (factor of the armour type × damage taken by armour)`)),
            ...(extra && types.length ? [header("DPS", "dpsBest", "Damage per second of the better enabled attack"), header(`EHP vs ${capital(types[typeAt])}`, `ehp${typeAt}`, `Effective hit points against ${types[typeAt]} attacks`)] : []),
            header("HP vs armour", "hpArmor", "Hit points against armour alone, without an attack type's factor"),
            header("Gold", "gold"), header("Lumber", "lumber"), header("Cost", "cost", "Gold + lumber"),
            header("Cost / DPS", "costPerDps", "Cost (gold + lumber) per point of DPS, both attacks added"),
            header("Cost / 100 HP", "costPer100Hp", "Cost (gold + lumber) per 100 hit points against armour alone"));
          const body = rows.map((r) => h("tr.bal-row", { "data-id": r.id, title: `Open ${r.name} in the Object Editor`, onclick: () => { void w3.commands.execute("w3.objectEditor.open", "w3u", r.id).catch((e) => w3.window.showError(String(e))); } },
            h("td", {}, h("input.bal-pick", {
              type: "checkbox", checked: picked.includes(r.id), title: "Tick two rows to compare them",
              onclick: (e: Event) => e.stopPropagation(),
              onchange: (e: Event) => { picked = (e.target as HTMLInputElement).checked ? [...picked.filter((x) => x !== r.id), r.id].slice(-2) : picked.filter((x) => x !== r.id); render(); },
            })),
            h("td.bal-name", {}, r.custom ? h("b", {}, r.name) : r.name, r.hero ? h("span.bal-hero", { title: `Hero, shown at level ${r.level} without items or abilities`, style: "margin-left:.5em;opacity:.7" }, `Hero L${r.level}`) : ""), h("td", {}, h("code", {}, r.id)),
            h("td.num", { title: r.dps[0] === null ? "" : `${r.attackType[0]} attack` }, fmt(r.dps[0])), h("td.num", { title: r.dps[1] === null ? "" : `${r.attackType[1]} attack` }, fmt(r.dps[1])),
            h("td.num", {}, fmt(r.hp, 0)), h("td.num", {}, fmt(r.armor)), h("td", {}, r.armorType),
            ...r.ehp.map((e) => h("td.num", {}, fmt(e, 0))),
            ...(extra && types.length ? [h("td.num", {}, fmt(r.dpsBest)), h("td.num", {}, fmt(r.ehp[typeAt], 0))] : []),
            h("td.num", {}, fmt(r.hpArmor, 0)),
            h("td.num", {}, fmt(r.gold, 0)), h("td.num", {}, fmt(r.lumber, 0)), h("td.num", {}, fmt(r.cost, 0)),
            h("td.num", {}, fmt(r.costPerDps, 2)), h("td.num", {}, fmt(r.costPer100Hp, 2))));
          root.replaceChildren(
            toolbar,
            h("div.muted.bal-note", {},
              `${rows.length} unit${rows.length === 1 ? "" : "s"}${showAll ? "" : " (custom and changed)"}.`,
              heroes ? ` Heroes are shown at level ${level} without items or abilities: attributes at that level give their hit points, armour, attack speed and damage.` : "",
              " Base values: no upgrades, auras or items. Cost = gold + lumber. DPS = average damage over the cooldown, enabled attacks only."),
            fightPanel(loaded.units, picked, constants, level),
            rows.length ? h("table.bal-table", {}, h("thead", {}, head), h("tbody", {}, body)) : h("div.muted.bal-none", {}, showAll ? "No units." : "The map has no custom or changed units. Tick “All units” to see every unit."));
        };

        subs.push(w3.workspace.onDidChange(() => { loading = true; void load(); }));
        // A change written with no Object Editor open (an AI tool, a save elsewhere): the units' files and the map's constants.
        subs.push(w3.workspace.onDidSave((path) => { if (/\.w3u\.json$|war3mapMisc\.txt$/i.test(path)) void load(); }));
        render();
        void load();
        return { focus: () => root.focus(), dispose: () => { closed = true; token++; subs.forEach((s) => s.dispose()); } };
      },
    }),
  );
}

type Entry = LiveObject & { id?: string };

/** The table's rows from the Object Editor's data (open editors first, else the saved files) and the game's tables. */
async function build(w3: W3Api, svc: ObjectsService, showAll: boolean): Promise<Loaded> {
  const [kd, saved, constants] = await Promise.all([loadKind(w3, "w3u"), svc.savedObjects("w3u"), loadConstants(w3)]);
  const live = svc.liveObjects().get("w3u");
  const file = live ?? saved;
  const original = (file?.original ?? []) as readonly Entry[], custom = (file?.custom ?? []) as readonly Entry[];
  const entries = new Map<string, { entry: Entry | null; base: string; custom: boolean }>();
  if (showAll) for (const id of kd.baseIds) entries.set(id, { entry: null, base: id, custom: false });
  for (const o of original) { const id = o.id ?? o.base; if (id) entries.set(id, { entry: o, base: id, custom: false }); }
  for (const o of custom) if (o.id) entries.set(o.id, { entry: o, base: o.base, custom: true });
  const units: UnitInput[] = [];
  let heroes = 0;
  for (const [id, { entry, base, custom: isCustom }] of entries) {
    const field = (code: string) => valueOf(kd, entry, base, code);
    const primary = String(field("upra") ?? "").trim();
    const primaryKey = /^(str|agi|int)/i.exec(primary)?.[1].toLowerCase() as "str" | "agi" | "int" | undefined;
    if (primary !== "" && primary !== "_" && primary !== "-") heroes++;
    const attack = (n: 1 | 2): AttackInput => ({ base: num(field(`ua${n}b`)), dice: num(field(`ua${n}d`)), sides: num(field(`ua${n}s`)), cooldown: num(field(`ua${n}c`)), type: String(field(`ua${n}t`) ?? "").trim().toLowerCase(), targets: list(field(`ua${n}g`)) });
    const name = isCustom || entry ? (live?.names.get(id) ?? (await svc.name(id, ["w3u"]).catch(() => undefined))) : kd.names.get(id);
    const input: UnitInput = {
      id, name: name ?? kd.names.get(base) ?? id, custom: isCustom,
      hp: num(field("uhpm")), armor: num(field("udef")), armorType: String(field("udty") ?? "").trim().toLowerCase(),
      gold: num(field("ugol")), lumber: num(field("ulum")), food: num(field("ufoo")), classes: list(field("utar")), attacksOn: num(field("uaen")), attacks: [attack(1), attack(2)],
    };
    if (primary !== "" && primary !== "_" && primary !== "-") {
      input.hero = { primary: primaryKey ?? "str", str: num(field("ustr")), agi: num(field("uagi")), int: num(field("uint")), strPlus: num(field("ustp")), agiPlus: num(field("uagp")), intPlus: num(field("uinp")) };
    }
    units.push(input);
  }
  return { units, constants, heroes, total: entries.size };
}

/** A field's value: the object's own modification (the last one), else what its base object has. */
function valueOf(kd: KindData, entry: Entry | null, base: string, code: string): unknown {
  const mods = [...(entry?.mods ?? []), ...(entry?.sets ?? []).flatMap((s) => s.mods)];
  for (let i = mods.length - 1; i >= 0; i--) if (mods[i].field === code) return mods[i].value;
  const f = kd.fieldById.get(code);
  return f ? kd.defaultValue(base, f, 0) : undefined;
}

/** The Gameplay Constants: the map's, its campaign's, then the game's. A file that's there but can't be read stops the
 *  table (the game's numbers could be wrong for it); one that's missing counts as none. */
async function loadConstants(w3: W3Api): Promise<BalanceConstants> {
  const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === MAP_CONSTANTS.toLowerCase());
  const map = listed ? await w3.workspace.readText(MAP_CONSTANTS).catch((e) => { throw new Error(`${MAP_CONSTANTS} can't be read: ${e instanceof Error ? e.message : String(e)}`); }) : null;
  const campaignRoot = await findCampaign(w3);
  const campaign = campaignRoot ? await readCampaignMisc(w3, campaignRoot) : null;
  const game = await Promise.all(GAME_CONSTANT_FILES.map((p) => w3.game.readText(p).catch(() => null)));
  const editorData = await w3.game.readText("UI\\UnitEditorData.txt").catch(() => null);
  return readBalanceConstants(map, campaign, game, parseDefenseOrder(editorData));
}

const secs = (n: number | null) => (n === null ? "–" : `${fmt(n, 2)} s`);
const range = (r: AttackResult) => (r.hits === null ? "–" : r.hitsMin === r.hitsMax ? String(r.hits) : `${r.hits} (${r.hitsMin} to ${r.hitsMax})`);

/** The Fight calculator: the two ticked units, what each does to the other. Nothing when fewer than two are ticked. */
function fightPanel(units: readonly UnitInput[], picked: readonly string[], constants: BalanceConstants, level: number): HTMLElement | string {
  const [a, b] = picked.map((id) => units.find((u) => u.id === id));
  if (!a || !b) return picked.length ? h("div.muted.bal-fight", {}, "Tick a second row to compare it with the first.") : "";
  const [ab, ba] = fight(a, b, constants, level, level);
  const side = (d: Direction, from: UnitInput, to: UnitInput) => {
    const title = h("h3", {}, `${from.name} hits ${to.name}`);
    if (!d.used) return h("div.bal-dir", { "data-dir": `${from.id}>${to.id}` }, title, h("div.bal-cant", {}, `${from.name} can't attack ${to.name}: none of its enabled attacks may target it.`));
    return h("div.bal-dir", { "data-dir": `${from.id}>${to.id}` }, title, ...d.attacks.filter((r) => r.enabled).map((r) => h("table.bal-fight-table", { "data-attack": String(r.index) },
      h("caption", {}, `Attack ${r.index} (${r.type || "?"})${r === d.used ? ", used" : ""}`),
      !r.canHit ? h("tr", {}, h("td", {}, "can't target it")) : [
        ["Damage per hit", fmt(r.perHit, 2)], ["Hits to kill", range(r)], ["Time to kill", secs(r.timeToKill)], ["Damage per second", fmt(r.dps, 2)],
        ["DPS per cost", fmt(r.dpsPerCost, 3)], ["DPS per food", fmt(r.dpsPerFood, 2)],
      ].map(([k, v]) => h("tr", {}, h("th", {}, k), h("td.num", { "data-k": k }, v))))));
  };
  return h("div.bal-fight", {}, side(ab, a, b), side(ba, b, a), h("div.muted.bal-left-out", {}, `${FIGHT_LEFT_OUT} DPS per cost = per gold + lumber. Heroes at level ${level}.`));
}
