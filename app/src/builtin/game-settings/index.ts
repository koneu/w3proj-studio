// Gameplay Constants (war3mapMisc.txt) and Game Interface (war3mapSkin.txt),
// like the World Editor's Advanced menu. Every value the game has is listed
// (Units\MiscMetaData.slk / UI\SkinMetaData.slk) with its default from the
// game's files; the map's file holds only the values it changes, so editing a
// value adds or changes one line and "reset" removes it. Texts that are TRIGSTR
// references are edited in war3map.wts.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type ObjectsService } from "../../extensions/services";
import { readIni, setIniValue } from "../../lib/formats/iniedit";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { StateStack } from "../../lib/undo";
import { lookupWestring, parseIni, parseSlk, westring } from "../../lib/formats/text";
import { readWts, StringTable, WtsCutError, wtsCuts } from "../../lib/formats/wts";
import { saveTableTexts } from "../../lib/formats/wtssave";
import { h } from "../../workbench/dom";
import { settingsFiles, settingsOf } from "./files";
import { checkNumber, listValue, moveItem, parseNumList, type ListType } from "./numlist";
import { projectWithFiles } from "../../lib/formats/mapdoc";
import { forgetWithGameFiles, keptUntilGameReload } from "../../lib/modecache";
import { loadWorldEditStrings } from "../../lib/objects/metadata";

type Mode = "misc" | "skin";

interface Field {
  /** Section in the map's file ("Misc", "CustomSkin", "TWN1", …) and key. */
  section: string;
  key: string;
  label: string;
  type: string;
  /** The game's value (and for interface values, what each race uses). */
  def: string;
  races?: [string, string][];
  min?: string;
  max?: string;
}

const SECTION_TITLES: Record<string, string> = {
  CustomSkin: "Interface", Errors: "Error Messages", FrameDef: "Interface Texts", Categories: "Categories",
  Misc: "Gameplay", HERO: "Hero Dependencies", TALT: "Altar Dependencies",
};
/** Columns of the damage tables, in the order their values are stored. */
interface Columns { defense: string[]; attack: string[] }
/** Each armor type's number in UI\\UnitEditorData.txt is its place in the table. Attack types have
 *  no such list: their place is the order of the DamageBonus rows, which the values confirm. */
const loadColumns = keptUntilGameReload(async (w3: W3Api): Promise<Columns> => {
  const we = new Map<string, string>();
  for (const sec of parseIni(await w3.game.readText("UI\\WorldEditStrings.txt").catch(() => "")).values()) for (const [k, v] of sec) we.set(k.toUpperCase(), v);
  const ini = parseIni(await w3.game.readText("UI\\UnitEditorData.txt"));
  const sec = [...ini].find(([s]) => s.toLowerCase() === "defensetypeint")?.[1] ?? new Map<string, string>();
  const defense: string[] = [];
  for (const [k, v] of sec) {
    if (!/^\d+$/.test(k)) continue;
    const [place, label] = v.split(",");
    defense[Number(place)] = westring(we, label);
  }
  const attack = ["NORMAL", "PIERCE", "SIEGE", "MAGIC", "CHAOS", "SPELLS", "HERO"].map((a) => westring(we, `WESTRING_UE_ATTACKTYPE_${a}`));
  return { defense, attack };
});

const sectionTitle = (s: string) => SECTION_TITLES[s] ?? (/^TWN(\d)$/.exec(s) ? `Town Hall Tier ${s.slice(3)}` : s);

/** The fields of a mode with labels and defaults, loaded once (again once the game folder changes). */
const fieldCache = new Map<Mode, Promise<Field[]>>();
forgetWithGameFiles(() => fieldCache.clear());
function loadFields(w3: W3Api, mode: Mode): Promise<Field[]> {
  let p = fieldCache.get(mode);
  if (!p) {
    p = (async () => {
      const text = (f: string) => w3.game.readText(f).catch(() => "");
      const strings = await loadWorldEditStrings(w3);
      const label = (name: string, key: string) => (name.startsWith("WESTRING_") ? lookupWestring(strings, name) ?? key : key).replace(/&/g, "");
      const lookup = (ini: Map<string, Map<string, string>>[], section: string, key: string) => {
        for (const m of ini) {
          const sec = [...m].find(([s]) => s.toLowerCase() === section.toLowerCase())?.[1];
          const v = sec && [...sec].find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
          if (v !== undefined) return v;
        }
        return undefined;
      };
      if (mode === "misc") {
        // Later files win (MiscGame over MiscData); per-object sections are in ItemFunc.txt.
        const files = (await Promise.all(["Units\\MiscGame.txt", "Units\\MiscData.txt", "Units\\ItemFunc.txt"].map(text))).map((t) => parseIni(t));
        return parseSlk(await text("Units\\MiscMetaData.slk")).filter((r) => r.field).map((r) => ({
          section: r.section, key: r.field, label: label(r.displayName, r.field), type: r.type,
          // Values may be followed by a comment ("0.75 // for cancelled construction").
          def: (lookup(files, r.section, r.field) ?? "").replace(/\s*\/\/.*$/, "").trim(), min: r.minVal, max: r.maxVal,
        }));
      }
      const skins = parseIni(await text("UI\\war3skins.txt"));
      const races = (skins.get("Main")?.get("Skins") ?? "Human,Orc,NightElf,Undead").split(",").map((s) => s.trim()).filter(Boolean);
      // Interface values come per race and game version (_V1 Frozen Throne, _V0 Reign of Chaos).
      const skinValue = (section: string, key: string) => {
        const sec = [...skins].find(([s]) => s.toLowerCase() === section.toLowerCase())?.[1];
        if (!sec) return undefined;
        for (const k of [key, `${key}_V1`, `${key}_V0`]) {
          const v = [...sec].find(([x]) => x.toLowerCase() === k.toLowerCase())?.[1];
          if (v !== undefined) return v;
        }
        return undefined;
      };
      const errors = parseIni(await text("Units\\CommandStrings.txt")), categories = parseIni(await text("Units\\UnitGlobalStrings.txt"));
      const frame = new Map<string, string>();
      for (const m of (await text("UI\\FrameDef\\GlobalStrings.fdf")).matchAll(/^\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"/gm)) frame.set(m[1].toUpperCase(), m[2]);
      return parseSlk(await text("UI\\SkinMetaData.slk")).filter((r) => r.field).map((r): Field => {
        let def = "", raceValues: [string, string][] | undefined;
        if (r.section === "CustomSkin") {
          raceValues = races.map((race): [string, string] => [race, skinValue(race, r.field) ?? ""]).filter(([, v]) => v);
          def = skinValue("Default", r.field) ?? raceValues[0]?.[1] ?? "";
        } else if (r.section === "Errors") def = lookup([errors], "Errors", r.field) ?? "";
        else if (r.section === "Categories") def = lookup([categories], "Categories", r.field) ?? "";
        else if (r.section === "FrameDef") def = frame.get(r.field.toUpperCase()) ?? "";
        return { section: r.section, key: r.field, label: label(r.displayName, r.field), type: r.type, def, races: raceValues };
      });
    })();
    const made = p;
    made.catch(() => { if (fieldCache.get(mode) === made) fieldCache.delete(mode); });
    fieldCache.set(mode, made);
  }
  return p;
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  /** Opens the map's file, creating an empty one first (the game's values apply until one changes). */
  const open = async (pick: (paths: string[]) => string) => {
    if (!w3.workspace.project()) throw new Error("Open or import a project first.");
    // Which file (the map's or the campaign's) and whether it's there come from the whole list: right after an open,
    // a file not listed yet would be written over with an empty one.
    await projectWithFiles(w3);
    const path = pick(w3.workspace.files().map((f) => f.path));
    if (!w3.workspace.files().some((f) => f.path.toLowerCase() === path.toLowerCase())) {
      await w3.workspace.writeText(path, "");
      await w3.workspace.refresh();
    }
    const real = w3.workspace.files().find((f) => f.path.toLowerCase() === path.toLowerCase())?.path ?? path;
    await w3.editors.open(real, "w3.gameSettings");
  };
  ctx.subscriptions.push(
    // A campaign project has the campaign's files (war3campaignMisc.txt, war3campaignSkin.txt).
    w3.commands.register("w3.gameplayConstants.open", () => open((paths) => settingsFiles(paths).misc)),
    w3.commands.register("w3.gameInterface.open", () => open((paths) => settingsFiles(paths).skin)),
    w3.editors.registerProvider("w3.gameSettings", {
      async resolve(el, doc) {
        const { mode, wts, campaign } = settingsOf(doc.path);
        el.append(h("div.muted.gs-loading", {}, "Loading game data…"));
        const [fields, text, wtsText, objects, cols] = await Promise.all([loadFields(w3, mode), doc.readText(), readWts(w3.workspace, wts).catch(() => null),
          w3.services.get<ObjectsService>(OBJECTS_SERVICE).catch(() => null), loadColumns(w3).catch(() => ({ defense: [], attack: [] }))]);
        const view = new SettingsView(w3, el, mode, fields, text, wtsText !== null ? new StringTable(wtsText) : null, !doc.readOnly, (d) => doc.setDirty(d), objects, cols,
          wts, doc.path.replace(/\\/g, "/").split("/").pop() ?? doc.path, campaign);
        return {
          undo: () => view.undo(),
          redo: () => view.redo(),
          save: async () => {
            await view.checkCuts();
            // What is saved is taken now: an edit made while the save waits stays unsaved.
            const taken = view.take(), text = view.text;
            // The strings first: a string table that is gone or can't be read stops the save before anything is written.
            await view.saveStrings();
            await doc.writeText(text);
            view.saved(taken);
          },
          focus: () => el.focus(),
          watches: [wts],
          // A file left empty (opened, nothing changed) isn't kept: the game's values apply anyway.
          dispose: () => {
            if (doc.readOnly) return;
            void w3.workspace.readText(doc.path).then((t) => (t.trim() === "" ? w3.workspace.delete(doc.path) : undefined)).catch(() => {});
          },
        };
      },
    }),
  );
}

interface State { text: string; texts: Map<number, string> }

class SettingsView {
  private query = "";
  private changedOnly = false;
  private history = new StateStack<State>();
  /** Edited texts of war3map.wts (written on save). */
  private texts = new Map<number, string>();
  private folded = new Set<string>();
  /** Loads pictures of rows that scroll into view (the list has hundreds). */
  private thumbs: IntersectionObserver | null = null;

  constructor(private w3: W3Api, private el: HTMLElement, private mode: Mode, private fields: Field[], public text: string,
    private strings: StringTable | null, private editable: boolean, private setDirty: (d: boolean) => void,
    private objects: ObjectsService | null, private columns: Columns,
    /** The string table its TRIGSTR references point into, the file's name, and whether it is a campaign's. */
    private wts: string, private fileName: string, private campaign: boolean) {
    el.classList.add("gs-editor");
    el.tabIndex = -1;
    addKeyContext(el, UNDO_CONTEXT);
    el.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if ((t instanceof HTMLInputElement && t.type !== "checkbox") || t instanceof HTMLTextAreaElement) return;
      const step = undoStepOf(w3.keybindings.commandsFor(e));
      if (step) { this.step(step); e.preventDefault(); }
    });
    this.render();
  }

  /** What the next save writes is of this point; `saved` with it once written (edits meanwhile stay unsaved). */
  take() { return this.history.take(); }
  saved(taken: ReturnType<StateStack<State>["take"]>) { this.history.saved(taken); this.setDirty(this.history.dirty); }
  /** Before a save: a text with a `}` would be cut by the game, and there is no way to keep it: the save stops with
   *  the reason, nothing changed. */
  async checkCuts() {
    const cuts = wtsCuts(this.texts);
    if (cuts.length) throw new WtsCutError(cuts);
  }
  /** Merges the edited texts onto war3map.wts as it is now (other editors may have saved
   *  strings since it was read); `strings` holds the file as read or last saved here. */
  async saveStrings() {
    if (!this.strings || !this.texts.size) return;
    const saved = await saveTableTexts(this.w3.workspace, this.wts, this.mode === "misc" ? "Gameplay Constants" : "Game Interface", this.strings.serialize(), this.texts);
    if (saved !== null) this.strings.rebase(saved);
  }

  private change(fn: () => void) {
    if (!this.editable) return;
    this.history.push(this.state());
    fn();
    this.setDirty(this.history.dirty);
    this.render();
  }
  private state(): State { return { text: this.text, texts: new Map(this.texts) }; }
  undo() { this.step("undo"); }
  redo() { this.step("redo"); }
  private step(dir: "undo" | "redo") {
    const s = this.history.move(dir, () => this.state());
    if (!s) return;
    this.text = s.text;
    this.texts = s.texts;
    this.setDirty(this.history.dirty);
    this.render();
  }

  /** Fields shown in a damage table (without its column labels they stay plain rows). */
  private isTable(f: Field) {
    return (f.type === "defenseTable" && this.columns.defense.length > 0) || (f.type === "attackTable" && this.columns.attack.length > 0);
  }
  /** The map's raw value of a field, if it sets one. */
  private mapValue(ini: Map<string, Map<string, string>>, f: Field) {
    return ini.get(f.section.toLowerCase())?.get(f.key.toLowerCase());
  }
  /** Text shown for a value: TRIGSTR references through the string table. */
  private shown(v: string) {
    const n = StringTable.ref(v.trim());
    if (n === null || !this.strings?.has(n)) return v;
    return this.texts.get(n) ?? this.strings.get(n)!;
  }
  private set(f: Field, value: string | null, current: string | undefined) {
    // A TRIGSTR value edits its string table text.
    const n = current !== undefined ? StringTable.ref(current.trim()) : null;
    if (value !== null && n !== null && this.strings?.has(n)) { this.change(() => { this.texts.set(n, value); }); return; }
    this.change(() => { this.text = setIniValue(this.text, f.section, f.key, value); });
  }

  private control(f: Field, current: string | undefined): HTMLElement {
    const value = current ?? f.def;
    if (f.type === "bool") {
      return h("input", { type: "checkbox", checked: value.trim() === "1", disabled: !this.editable,
        onchange: (e: Event) => this.set(f, (e.target as HTMLInputElement).checked ? "1" : "0", current) });
    }
    if (f.type === "unitList" && this.objects && this.editable) {
      return this.objects.objectField(this.el, { kinds: ["w3u"], list: true, current: value, onCommit: (v) => this.set(f, v, current) });
    }
    if ((f.type === "intList" || f.type === "unrealList") && this.editable) return this.numberList(f, f.type, value, (v) => this.set(f, v, current));
    const numeric = ["int", "real", "unreal"].includes(f.type);
    const input = h("input.gs-input", {
      type: numeric ? "number" : "text", value: this.shown(value), readOnly: !this.editable, step: f.type === "int" ? "1" : "any",
      // Some values aren't in the game's files (the game supplies them itself).
      placeholder: value === "" ? "game default (not in the game data)" : "",
      min: f.min && /^-?\d/.test(f.min) ? f.min : undefined, max: f.max && /^-?\d/.test(f.max) ? f.max : undefined,
      title: f.type.endsWith("List") || f.type.endsWith("Table") ? "Comma-separated values" : "",
      onchange: () => { if (input.value !== this.shown(value)) this.set(f, input.value, current); },
    });
    const pick = this.picker(f, value, (v) => this.set(f, v, current));
    return pick ? h("span.gs-picked", {}, input, ...pick) : input;
  }

  /** A list of numbers as rows (one number each, add, remove, reorder). An entry that fails its range stays marked and
   *  nothing is stored until every entry is valid; the rows meanwhile are the editor's own. */
  private numberList(f: Field, type: ListType, value: string, commit: (v: string) => void): HTMLElement {
    let items = parseNumList(value);
    const box = h("span.gs-numlist", { title: "One number per row; the list is saved comma-separated" });
    const store = () => {
      const r = listValue(items, type, f.min, f.max);
      if ("value" in r) { if (r.value !== value.trim()) commit(r.value); }
      return r;
    };
    const draw = () => {
      box.replaceChildren(...items.map((s, i) => {
        const input = h("input.gs-cell", { value: s, title: checkNumber(s, type, f.min, f.max) ?? "" });
        const mark = () => { const e = checkNumber(input.value, type, f.min, f.max); input.classList.toggle("invalid", e !== null); input.title = e ?? ""; };
        mark();
        input.addEventListener("input", mark);
        input.addEventListener("change", () => { items[i] = input.value; mark(); store(); });
        const btn = (t: string, title: string, on: () => void, off = false) => h("button.icon-button", { title, disabled: off, onclick: on }, t);
        return h("span.gs-numrow", {}, input,
          btn("↑", "Move up", () => { items = moveItem(items, i, -1); store(); draw(); }, i === 0),
          btn("↓", "Move down", () => { items = moveItem(items, i, 1); store(); draw(); }, i === items.length - 1),
          btn("✕", "Remove", () => { items.splice(i, 1); store(); draw(); }, items.length <= 1));
      }), h("button", { title: "Add a number after the last one", onclick: () => { items.push(items[items.length - 1] ?? (f.min && /^-?\d/.test(f.min) ? f.min : "0")); store(); draw(); } }, "+ Add"));
    };
    draw();
    return box;
  }

  /** A choose button for art and sound fields, with a small picture for images. */
  private picker(f: Field, value: string, commit: (v: string) => void): HTMLElement[] | null {
    const objects = this.objects;
    if (!objects || !this.editable || !["icon", "model", "soundLabel", "musicFile"].includes(f.type)) return null;
    if (f.type === "musicFile") {
      return [h("button", { title: "Choose one of the game's music labels", onclick: async () => {
        const chosen = await objects.pickMusic(this.el, { title: "Choose music", current: value });
        if (chosen !== null) commit(chosen);
      } }, "Choose…")];
    }
    const button = h("button", { title: f.type === "soundLabel" ? "Choose one of the game's sound labels" : "Choose a file from the map's imports or the game", onclick: async () => {
      const chosen = f.type === "soundLabel" ? await objects.pickSoundLabel(this.el, { title: "Choose a sound label", current: value })
        : await objects.pickFile(this.el, { title: f.type === "icon" ? "Choose an image" : "Choose a model", kind: f.type === "icon" ? "image" : "model", current: value });
      if (chosen !== null) commit(chosen);
    } }, f.type === "soundLabel" ? "Choose…" : "Browse…");
    if (f.type !== "icon" || !value) return [button];
    const thumb = h("img.gs-thumb", { alt: "", "data-path": value });
    this.thumbs?.observe(thumb);
    return [thumb, button];
  }

  /** Damage multipliers: one row per field, a column per armor or attack type. */
  private table(fields: Field[], cols: string[], ini: Map<string, Map<string, string>>): HTMLElement {
    const number = (v: string) => v.trim() !== "" && Number.isFinite(Number(v));
    const row = (f: Field) => {
      const current = this.mapValue(ini, f);
      const cells = (current ?? f.def).split(",").map((c) => c.trim());
      return h(`tr${current !== undefined ? ".set" : ""}`, { title: `${f.section} › ${f.key}\nDefault: ${f.def}` },
        h("th", {}, f.label),
        ...cols.map((_, i) => {
          const input = h("input.gs-cell", { value: cells[i] ?? "", readOnly: !this.editable, onchange: () => {
            if (!number(input.value)) { input.classList.add("invalid"); return; }
            const next = cols.map((__, k) => cells[k] ?? "0");
            next[i] = input.value.trim();
            this.set(f, next.join(","), current);
          } });
          return h("td", {}, input);
        }),
        h("td", {}, current !== undefined && this.editable ? h("button.icon-button", { title: "Reset to the game's value (removes it from the map)", onclick: () => this.set(f, null, undefined) }, "↺") : null));
    };
    return h("div.gs-table-wrap", {}, h("table.gs-table", {},
      h("thead", {}, h("tr", {}, h("th", {}), ...cols.map((c) => h("th", {}, c)), h("th", {}))),
      h("tbody", {}, ...fields.map(row))));
  }

  render() {
    this.thumbs?.disconnect();
    this.thumbs = new IntersectionObserver((seen) => {
      for (const e of seen) {
        if (!e.isIntersecting) continue;
        const img = e.target as HTMLImageElement;
        this.thumbs?.unobserve(img);
        void this.objects?.image(img.dataset.path!).then((src) => { if (src) img.src = src; else img.remove(); });
      }
    });
    const scroll = this.el.querySelector(".gs-list")?.scrollTop ?? 0;
    const ini = readIni(this.text);
    const q = this.query.trim().toLowerCase();
    const rows = this.fields.filter((f) => {
      if (this.changedOnly && this.mapValue(ini, f) === undefined) return false;
      // Every word somewhere in the name, key or section ("hero level" finds "Hero Maximum Level").
      const hay = `${f.label} ${f.key} ${f.section}`.toLowerCase();
      return !q || q.split(/\s+/).every((w) => hay.includes(w));
    });
    const changed = this.fields.filter((f) => this.mapValue(ini, f) !== undefined).length;
    const bySection = new Map<string, Field[]>();
    for (const f of rows) bySection.set(f.section, [...(bySection.get(f.section) ?? []), f]);
    const search = h("input.gs-search", { type: "search", placeholder: "Filter by name or key", value: this.query,
      oninput: () => {
        const caret = search.selectionStart ?? search.value.length;
        this.query = search.value;
        this.render();
        // The redrawn box keeps the focus and the cursor where it was.
        const box = this.el.querySelector(".gs-search") as HTMLInputElement | null;
        box?.focus();
        box?.setSelectionRange(caret, caret);
      } });
    const list = h("div.gs-list", {}, ...[...bySection].flatMap(([section, fs]) => {
      const fold = this.folded.has(section) && !q;
      return [
        h("div.gs-section", { onclick: () => { if (fold) this.folded.delete(section); else this.folded.add(section); this.render(); } },
          `${fold ? "▸" : "▾"} ${sectionTitle(section)}`, h("small.muted", {}, ` ${fs.length}`)),
        // The damage tables come first, whole: their rows are stored separately, but read as one.
        ...(fold ? [] : (["defenseTable", "attackTable"] as const).flatMap((type) => {
          const inTable = fs.filter((f) => f.type === type);
          const cols = type === "defenseTable" ? this.columns.defense : this.columns.attack;
          return inTable.length && cols.length ? [this.table(inTable, cols, ini)] : [];
        })),
        ...(fold ? [] : fs.filter((f) => !this.isTable(f)).sort((a, b) => a.label.localeCompare(b.label)).map((f) => {
          const current = this.mapValue(ini, f);
          const isSet = current !== undefined;
          const raceInfo = f.races && f.races.length > 1 && new Set(f.races.map(([, v]) => v)).size > 1
            ? `\nPer race: ${f.races.map(([r, v]) => `${r}: ${v}`).join(" · ")}` : "";
          return h(`div.gs-row${isSet ? ".set" : ""}`, { title: `${f.section} › ${f.key} (${f.type})\nDefault: ${this.shown(f.def) || "(empty)"}${raceInfo}` },
            h("span.gs-label", {}, f.label),
            h("span.gs-control", {}, this.control(f, current)),
            h("span.gs-default.muted", {}, isSet ? `default ${this.shown(f.def) || "(empty)"}` : ""),
            isSet && this.editable ? h("button.icon-button", { title: "Reset to the game's value (removes it from the map)", onclick: () => this.set(f, null, undefined) }, "↺") : h("span"));
        })),
      ];
    }));
    const file = this.fileName;
    this.el.replaceChildren(
      h("div.gs-toolbar", {},
        h("strong", {}, `${this.campaign ? "Campaign " : ""}${this.mode === "misc" ? "Gameplay Constants" : "Game Interface"}`),
        search,
        h("label.gs-check", {}, h("input", { type: "checkbox", checked: this.changedOnly, onchange: (e: Event) => { this.changedOnly = (e.target as HTMLInputElement).checked; this.render(); } }), " Changed only"),
        h("span.muted", {}, `${changed} of ${this.fields.length} changed in ${file}`),
        changed && this.editable ? h("button", { title: "Remove every changed value (the game's values apply)", onclick: () => this.change(() => {
          for (const f of this.fields) if (this.mapValue(readIni(this.text), f) !== undefined) this.text = setIniValue(this.text, f.section, f.key, null);
        }) }, "Reset all") : null),
      rows.length ? list : h("p.muted.gs-empty", {}, this.changedOnly ? "The map changes none of these values." : "Nothing matches."));
    const l = this.el.querySelector(".gs-list");
    if (l) l.scrollTop = scroll;
    const a = document.activeElement;
    if ((!a || a === document.body || !a.isConnected) && this.el.isConnected) this.el.focus({ preventScroll: true });
  }
}
