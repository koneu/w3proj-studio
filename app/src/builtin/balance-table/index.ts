// Balance Table: the map's units side by side, with the numbers the fields come to (damage per second, effective hit
// points, cost per DPS). It opens as a tab; a click on a row opens the unit in the Object Editor. The arithmetic is
// lib/objects/balance.ts.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type LiveObject, type ObjectsService } from "../../extensions/services";
import { findCampaign, readCampaignMisc } from "../../lib/objects/campaign";
import { GAME_CONSTANT_FILES, MAP_CONSTANTS } from "../../lib/objects/constlimits";
import {
  balanceRow, parseDefenseOrder, readBalanceConstants, sortRows,
  type AttackInput, type BalanceConstants, type SortKey, type UnitInput,
} from "../../lib/objects/balance";
import { loadKind, type KindData } from "../../lib/objects/metadata";
import { h } from "../../workbench/dom";

const EDITOR_PATH = "w3:balance-table";

/** The numbers shown to one decimal, whole numbers without; null as a dash. */
const fmt = (n: number | null, digits = 1) => (n === null || !Number.isFinite(n) ? "–" : String(Math.round(n * 10 ** digits) / 10 ** digits));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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
        let showAll = false, level = 1, sortKey: SortKey | null = null, descending = false;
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
              })));
          if (!loaded) { root.replaceChildren(toolbar, h("div.muted.bal-note", {}, error || (loading ? "Reading the units…" : ""))); return; }
          const { constants, heroes } = loaded;
          level = Math.min(level, constants.hero.maxLevel);
          const all = loaded.units.map((u) => balanceRow(u, constants, level));
          const rows = sortKey ? sortRows(all, sortKey, descending) : all;
          const types = [...constants.damageBonus.keys()];
          const head = h("tr", {},
            header("Name", "name", undefined, false), header("Id", "id", undefined, false),
            header("DPS 1", "dps1", "Damage per second of attack 1: (base + dice × (sides + 1) / 2) / cooldown"), header("DPS 2", "dps2", "Damage per second of attack 2 (only when enabled)"),
            header("Hit points", "hp"), header("Armour", "armor"), header("Armour type", "armorType", undefined, false),
            ...types.map((t, i) => header(`EHP ${capital(t)}`, `ehp${i}`, `Effective hit points against ${t} attacks: hit points / (factor of the armour type × damage taken by armour)`)),
            header("HP vs armour", "hpArmor", "Hit points against armour alone, without an attack type's factor"),
            header("Gold", "gold"), header("Lumber", "lumber"), header("Cost", "cost", "Gold + lumber"),
            header("Cost / DPS", "costPerDps", "Cost (gold + lumber) per point of DPS, both attacks added"),
            header("Cost / 100 HP", "costPer100Hp", "Cost (gold + lumber) per 100 hit points against armour alone"));
          const body = rows.map((r) => h("tr.bal-row", { "data-id": r.id, title: `Open ${r.name} in the Object Editor`, onclick: () => { void w3.commands.execute("w3.objectEditor.open", "w3u", r.id).catch((e) => w3.window.showError(String(e))); } },
            h("td.bal-name", {}, r.custom ? h("b", {}, r.name) : r.name, r.hero ? h("span.bal-hero", { title: `Hero, shown at level ${r.level} without items or abilities`, style: "margin-left:.5em;opacity:.7" }, `Hero L${r.level}`) : ""), h("td", {}, h("code", {}, r.id)),
            h("td.num", { title: r.dps[0] === null ? "" : `${r.attackType[0]} attack` }, fmt(r.dps[0])), h("td.num", { title: r.dps[1] === null ? "" : `${r.attackType[1]} attack` }, fmt(r.dps[1])),
            h("td.num", {}, fmt(r.hp, 0)), h("td.num", {}, fmt(r.armor)), h("td", {}, r.armorType),
            ...r.ehp.map((e) => h("td.num", {}, fmt(e, 0))), h("td.num", {}, fmt(r.hpArmor, 0)),
            h("td.num", {}, fmt(r.gold, 0)), h("td.num", {}, fmt(r.lumber, 0)), h("td.num", {}, fmt(r.cost, 0)),
            h("td.num", {}, fmt(r.costPerDps, 2)), h("td.num", {}, fmt(r.costPer100Hp, 2))));
          root.replaceChildren(
            toolbar,
            h("div.muted.bal-note", {},
              `${rows.length} unit${rows.length === 1 ? "" : "s"}${showAll ? "" : " (custom and changed)"}.`,
              heroes ? ` Heroes are shown at level ${level} without items or abilities: attributes at that level give their hit points, armour, attack speed and damage.` : "",
              " Base values: no upgrades, auras or items. Cost = gold + lumber. DPS = average damage over the cooldown, enabled attacks only."),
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
    const attack = (n: 1 | 2): AttackInput => ({ base: num(field(`ua${n}b`)), dice: num(field(`ua${n}d`)), sides: num(field(`ua${n}s`)), cooldown: num(field(`ua${n}c`)), type: String(field(`ua${n}t`) ?? "").trim().toLowerCase() });
    const name = isCustom || entry ? (live?.names.get(id) ?? (await svc.name(id, ["w3u"]).catch(() => undefined))) : kd.names.get(id);
    const input: UnitInput = {
      id, name: name ?? kd.names.get(base) ?? id, custom: isCustom,
      hp: num(field("uhpm")), armor: num(field("udef")), armorType: String(field("udty") ?? "").trim().toLowerCase(),
      gold: num(field("ugol")), lumber: num(field("ulum")), attacksOn: num(field("uaen")), attacks: [attack(1), attack(2)],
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
