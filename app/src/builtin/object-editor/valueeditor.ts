// The Object Editor's editor of one field value (a text box, a checkbox, a choice, an object browser) and the buttons
// beside it (Browse…, Choose…, ▶, View, the art thumbnail).

import { h } from "../../workbench/dom";
import { withColorTools } from "../../extensions/colortools";
import { objectFieldContext } from "../../lib/text/colorcontext";
import { importedPathFor } from "../../lib/imports";
import { parseSlk } from "../../lib/formats/text";
import { UnencodableError } from "../../lib/formats/codepage";
import { mdxPathOf } from "../../lib/model/mdxpath";
import type { ValueType } from "../../lib/objects/metadata";
import { fieldSound, soundSets } from "./browse";
import { CHOICE_TYPES, orderChoices, splatChoices } from "./choices";
import { addListEntries, OBJECT_CODE, OBJECT_LIST, objectEditor, typeEditor, type MixedValues } from "./fields";
import { PATH_KIND, pickChoice, pickFile, pickLabel, type FileKind } from "./filepicker";
import { boolNote, boxValue, mixedPlaceholder, mixedShown, parseValue, valueClass } from "./fieldtable";
import { clampsToZero, NEGATIVE_REALS_SETTING, stringRefused, valueRefused } from "./objectedit";
import { soundLabels, stripColors } from "./service";
import { tooltipRefs } from "./tooltiprefs";
import type { EditorState } from "./editorstate";

/** The resolver of the field references in the tab's texts, made once per tab. */
const refs = new WeakMap<EditorState, ReturnType<typeof tooltipRefs>>();
export const refsOf = (st: EditorState) => { let r = refs.get(st); if (!r) refs.set(st, (r = tooltipRefs(st))); return r; };

/** Icons and textures as a thumbnail; models with a button opening the model viewer. */
export function artPreview(st: EditorState, metaType: string, value: string): HTMLElement | null {
  const { w3, images } = st;
  const path = value.split(",")[0]?.trim();
  if (!path || path === "_") return null;
  if (metaType === "icon" || metaType === "texture") {
    const img = h("img.obj-art-thumb", { alt: "", title: path });
    void images(/\.\w+$/.test(path) ? path : `${path}.blp`).then((src) => { if (src) img.src = src; else img.remove(); });
    return img;
  }
  if (metaType === "model" || metaType === "modelList") {
    // Data names .mdl; the game stores .mdx. The map's imports come first.
    const mdx = mdxPathOf(path);
    return h("button.obj-art-view", { title: `Open ${mdx} in the model viewer`, onclick: async () => {
      // The import under its name on disk, whatever the case the field names (as the game finds it).
      const imported = importedPathFor(w3, mdx, w3.settings.get<string>("game.graphicsMode") ?? "hd");
      await w3.editors.open(imported ?? `game:${mdx}`).catch((e) => w3.window.showError(String(e)));
    } }, "View");
  }
  return null;
}

/** "Browse…" for path fields: a file from the map's imports or the game. List fields
 *  (modelList) get the file added to the list. */
export function browseButton(st: EditorState, metaType: string, value: string, onCommit: (v: number | string) => void, each?: MixedValues["each"]): HTMLElement | null {
  const kind: FileKind | undefined = PATH_KIND[metaType];
  if (!kind) return null;
  const list = metaType.endsWith("List");
  return h("button.obj-art-view", {
    title: list ? "Add a file to the list" : "Choose a file from the map's imports or the game",
    onclick: async () => {
      const path = await pickFile(st.w3, st.el, { title: list ? "Add a model" : kind === "model" ? "Choose a model" : "Choose an image", kind, current: value, thumb: st.images });
      if (path === null) return;
      // Several objects: the file goes to each one's own list, or is the value of all.
      if (each) { each((old) => (list ? addListEntries(old, [path]) : path)); return; }
      const rest = value.split(",").map((x) => x.trim()).filter((x) => x && x !== "_");
      onCommit(list && rest.length ? [...rest, path].join(",") : path);
    },
  }, "Browse…");
}

/** A sound label from the game's tables. */
export function labelButton(st: EditorState, metaType: string, value: string, onCommit: (v: number | string) => void): HTMLElement | null {
  const { w3, el } = st;
  return (metaType !== "soundLabel" && metaType !== "unitSound" ? null
    : h("button.obj-art-view", { title: metaType === "unitSound" ? "Choose one of the game's unit sound sets" : "Choose one of the game's sound labels", onclick: async () => {
      const sets = metaType === "unitSound";
      const label = await pickLabel(w3, el, {
        title: sets ? "Choose a unit sound set" : "Choose a sound label", current: value,
        labels: async () => (sets ? soundSets(await soundLabels(w3)) : soundLabels(w3)),
        playAs: async (entry) => fieldSound(metaType, entry, await soundLabels(w3)),
      });
      if (label !== null) onCommit(label);
    } }, "Choose…"));
}

/** One of the known values of an order string or ground texture field, from a searchable list. */
export function choiceButton(st: EditorState, metaType: string, value: string, onCommit: (v: number | string) => void): HTMLElement | null {
  return (!CHOICE_TYPES[metaType] ? null
    : h("button.obj-art-view", { title: metaType === "orderString" ? "Choose one of the orders the game's abilities use" : "Choose one of the game's ground textures", onclick: async () => {
      const picked = await pickChoice(st.el, {
        ...CHOICE_TYPES[metaType], current: value,
        choices: async () => (metaType === "orderString" ? orderChoices(st.kd!) : splatChoices(parseSlk(await st.w3.game.readText("Splats\\UberSplatData.slk")))),
      });
      if (picked !== null) onCommit(picked);
    } }, "Choose…"));
}

/** ▶ beside a sound field, to hear what it's set to without opening anything. */
export function playButton(st: EditorState, metaType: string, value: string): HTMLElement | null {
  const { w3 } = st;
  return (!["soundLabel", "unitSound", "combatSound"].includes(metaType) ? null
    : h("button.obj-art-view", { title: "Play this sound", onclick: async () => {
      const label = fieldSound(metaType, value, await soundLabels(w3));
      if (!label) { void w3.window.showInfo("This field has no sound to play."); return; }
      await st.sounds.play(label).catch((e) => w3.window.showWarning(String((e as Error).message ?? e)));
    } }, "▶"));
}

/** What was typed into a text box that showed `stored`, as stored (the map's text encoding); null, with the box
 *  marked and a word why, when the encoding can't write it. */
export function encoded(st: EditorState, input: HTMLInputElement, stored: string): string | null {
  try {
    return st.codec.store(input.value, stored);
  } catch (e) {
    if (!(e instanceof UnencodableError)) throw e;
    input.classList.add("invalid");
    void st.w3.window.showWarning(e.message);
    return null;
  }
}

/** Editor for one field value. `mixed`: the differing values of a multi-selection, and
 *  how to change each object's own one (flags and lists tick per object). */
export function valueEditor(st: EditorState, type: ValueType, metaType: string, current: number | string, inherited: boolean, onCommit: (v: number | string) => void, mixed?: string[], each?: MixedValues["each"], fieldId?: string) {
  const { w3, el, codec, wts, kd } = st;
  const context = fieldId ? objectFieldContext(fieldId) : undefined;
  if (metaType === "bool") {
    const box = h("input", { type: "checkbox", checked: !mixed && Number(current) === 1, onchange: () => onCommit(box.checked ? 1 : 0) });
    if (mixed) box.indeterminate = true;
    return h("label.obj-bool", {}, box, h("span.muted", {}, boolNote(!!mixed, inherited)));
  }
  // A string kept in war3map.wts: the text itself is edited (shared by everything using it).
  const ref = mixed || type !== "string" ? null : st.trigRef(current);
  if (ref !== null) {
    const text = wts.table.get(ref) ?? "";
    const input = h(`input.obj-value${inherited ? ".inherited" : ""}`, {
      value: codec.show(text), title: `Text of TRIGSTR_${ref} in ${st.wtsName} (every use of this string changes)`,
      onchange: () => {
        const typed = encoded(st, input, text);
        if (typed === null) return;
        wts.set(ref, typed); st.markDirty([]); st.renderDetail();
      },
    });
    return h("div.obj-value-cell", {}, withColorTools(input, { commit: true, context, refs: refsOf(st) }), h("div.obj-resolved", {}, h("code", {}, `TRIGSTR_${ref}`), " · map string"));
  }
  // Object codes and lists of them: the object browser; the value types of UnitEditorData:
  // a choice, a list or flags.
  if (OBJECT_CODE[metaType] || OBJECT_LIST[metaType]) {
    return objectEditor(st.objects, el, OBJECT_CODE[metaType] ?? OBJECT_LIST[metaType], !!OBJECT_LIST[metaType], mixed ? "" : current, onCommit, mixed ? (each ? { values: mixed, each } : true) : false);
  }
  const et = st.editorTypes?.get(metaType);
  if (et) {
    const editor = typeEditor(et, mixed ? "" : current, type !== "string", onCommit, mixed && each ? { values: mixed, each } : undefined);
    const play = mixed ? null : playButton(st, metaType, String(current));
    return play ? h("div.obj-sound-cell", {}, editor, play) : editor;
  }
  const resolved = mixed ? null : st.resolveStr(current) ?? (typeof current === "string" && kd && /^WESTRING_/i.test(current) && kd.westring(current) !== current ? kd.westring(current) : null);
  const shown = mixed && mixedShown(mixed, (v) => stripColors(st.resolveStr(v) ?? v), codec.show);
  const input = h(`input.obj-value${valueClass(inherited, !!mixed)}`, {
    value: boxValue(type, current, !!mixed, codec.show),
    placeholder: shown ? mixedPlaceholder(shown) : "",
    title: shown ? shown.join("\n") : (resolved ?? ""),
    onchange: () => {
      const allowNegative = w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true;
      // The World Editor's Modify Selected Field takes a typed negative for a real of the game's unsigned kind as 0
      // (Cast Range 350, -7 typed: 0.000), where it asks for none (docs/testing/branch-rounds.md "Negative reals").
      if (clampsToZero(type, input.value, allowNegative)) input.value = "0";
      // A text as stored: a field that showed a text in an old code page keeps its bytes where it wasn't changed.
      const text = type === "string" ? encoded(st, input, mixed ? "" : String(current)) : input.value;
      if (text === null) return;
      const v = parseValue(type, text, allowNegative);
      if (v === null) {
        input.classList.add("invalid");
        if (type === "string") {
          void w3.window.showWarning(`The text ${stringRefused(text)}.`);
          return;
        }
        const n = Number(input.value);
        const why = valueRefused(type, n, allowNegative);
        if (why) void w3.window.showWarning(`${input.value} ${why}.`);
        return;
      }
      input.classList.remove("invalid");
      onCommit(v);
    },
  });
  return h("div.obj-value-cell", {}, type === "string" && metaType === "string" && !mixed ? withColorTools(input, { commit: true, context, refs: refsOf(st) }) : input, resolved ? h("div.obj-resolved", {}, codec.show(stripColors(resolved))) : null,
    browseButton(st, metaType, mixed ? "" : String(current), onCommit, mixed ? each : undefined), labelButton(st, metaType, mixed ? "" : String(current), onCommit), choiceButton(st, metaType, mixed ? "" : String(current), onCommit),
    mixed ? null : playButton(st, metaType, String(current)),
    mixed ? null : artPreview(st, metaType, String(current)));
}
