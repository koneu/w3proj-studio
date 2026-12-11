// The Object Editor's detail view: the selected object's fields by category beside its model preview, several selected
// objects' shared and differing fields, the side-by-side Diff, and the bar over an object changed on both sides.

import { h } from "../../workbench/dom";
import { keyOf } from "../../lib/keys";
import { ModelPreview } from "../../lib/model/preview";
import { REPLACEABLE, TEAM_COLORS } from "../../lib/model/renderer";
import { fieldLevels, fieldMatches, findMod, hiddenByToggles, LEVEL_FIELD, levelsNote, multiRowClass, noFieldsText, commonFields as commonFieldRows, sharesValue } from "./fieldtable";
import { effective, fieldRow, levelCount, outsideToggle, overLimit, rawTable, resetValue, setValue, withRange } from "./fieldrows";
import { applyGoal, focusGoal, type FocusMove } from "./refocus";
import { placeRows } from "../../lib/rowcache";
import type { FieldMeta } from "../../lib/objects/metadata";
import type { ObjectConflict } from "./merge";
import { modLists, objectKey, orderedSelection, type Mod, type Obj } from "./objectlist";
import { ABILITY_ART, abilityArt, freshPicks, modelAt, modelList, previewTeam, previewTextures, syncPicks } from "./previewart";
import { imageLoader, LIST_ICON_SIZE, stripColors } from "./service";
import { MODEL_FIELD } from "./shared";
import { refsOf, valueEditor } from "./valueeditor";
import { commandCardSection, freshCardUi } from "./commandcardview";
import type { EditorState } from "./editorstate";

/** What the detail view asks of the rest of the editor. */
export interface DetailActions {
  /** The file's own entry of a standard object replaces the one only shown. */
  dropStale(): void;
}

export function createDetail(st: EditorState, actions: DetailActions) {
  const { w3, el, kind, file, detailEl, fieldSearch } = st;

  /** Their object in place of the editor's (or the removal of it), as one edit. */
  const takeTheirObject = (o: Obj, c: ObjectConflict) => {
    if (st.doc.readOnly) return;
    const list = o.id ? file.custom : file.original;
    const at = list.indexOf(o);
    if (at < 0) return;
    const theirs = c.theirs && (structuredClone(c.theirs) as Obj);
    if (theirs) list[at] = theirs;
    else list.splice(at, 1);
    st.conflicts.delete(c.key);
    st.select(theirs ?? (o.id ? list[Math.min(at, list.length - 1)] ?? null : st.standardOf(o.base)));
    st.markDirty([]);
    renderDetail();
  };
  /** The bar over an object that was changed on both sides. */
  const conflictNote = (o: Obj): HTMLElement | null => {
    const c = st.conflicts.get(objectKey(o));
    if (!c) return null;
    const names = c.fields.map((id) => st.kd?.fieldById.get(id)?.label ?? id);
    return h("div.obj-conflict-note", {},
      h("span", {}, c.theirs === null ? "Removed outside while you had unsaved edits here: yours is kept."
        : `Changed outside too. Your unsaved edits are kept${c.fields.length ? `; both changed ${names.join(", ")}, where yours stands` : " beside the other changes"}.`),
      h("button", { disabled: st.doc.readOnly, title: c.theirs === null ? "Removes it, as outside" : "Drops your changes to this object", onclick: () => takeTheirObject(o, c) }, "Take Theirs"),
      h("button", { title: "Removes the mark; the object stays as shown", onclick: () => { st.conflicts.delete(c.key); renderDetail(); } }, "Keep Mine"));
  };

  /** How the focus is being moved right now (Tab or a mouse press): known until the event's tasks are done. */
  let move: FocusMove | null = null;
  const moving = (m: FocusMove) => { move = m; setTimeout(() => { if (move === m) move = null; }, 0); };
  let lastFocus: Element | null = null;
  detailEl.addEventListener("focusin", (e) => { if (e.target instanceof Element) lastFocus = e.target; });
  detailEl.addEventListener("keydown", (e) => { if (keyOf(e) === "Tab") moving({ shift: e.shiftKey }); }, true);
  detailEl.addEventListener("mousedown", (e) => { if (e.target instanceof Element) moving({ target: e.target }); }, true);
  const renderDetail = () => {
    const focused = document.activeElement === fieldSearch;
    const caret = [fieldSearch.selectionStart, fieldSearch.selectionEnd] as const;
    const inside = el.contains(document.activeElement);
    // Where the focus is going, if a commit by blur is what draws this (see refocus.ts).
    // (At the change event of a blur, the browser already says the focus is on the page: the control it left is lastFocus.)
    const from = inside ? document.activeElement : lastFocus?.isConnected && detailEl.contains(lastFocus) ? lastFocus : null;
    const goal = move ? focusGoal(detailEl, from, move) : null;
    renderDetailInner();
    if (focused) {
      fieldSearch.focus();
      fieldSearch.setSelectionRange(caret[0], caret[1]);
    } else if (goal && applyGoal(detailEl, goal)) {
      // The control the user was going to has the focus again.
    } else if (inside && !el.contains(document.activeElement)) {
      // The focused field was redrawn: keep the keys (Ctrl+Z) in the editor.
      detailEl.focus({ preventScroll: true });
    }
  };
  // The unit's command card (a section above the fields), with what the user chose to look at in it.
  const cardUi = freshCardUi();
  const cardIcon = imageLoader(w3, LIST_ICON_SIZE);
  // A live view of the selected object's model (units, items, doodads, destructables).
  const preview = MODEL_FIELD[kind] || kind === "w3a" ? new ModelPreview(w3) : null;
  // What the user chose to look at: a player colour, a replaceable texture (destructables), an ability's art field.
  const picks = freshPicks();
  const fieldValue = (o: Obj, id: string): string => { const f = st.kd?.fieldById.get(id); return f ? effective(st, o, f, 0) : ""; };
  const abilityModel = (o: Obj) => abilityArt((id) => fieldValue(o, id), picks.art, picks.model);
  /** The model the object shows (its first variation). */
  const modelOf = (o: Obj): string | null => {
    if (kind === "w3a") return abilityModel(o)?.path ?? null;
    const mf = MODEL_FIELD[kind], f = st.kd?.fieldById.get(mf.model);
    if (!f) return null;
    const path = modelAt(effective(st, o, f, 0), picks.model);
    if (!path) return null;
    const vf = mf.variations ? st.kd!.fieldById.get(mf.variations) : undefined;
    const variations = vf ? Number(effective(st, o, vf, 0)) || 1 : 1;
    return variations > 1 ? `${path.replace(/\.(mdl|mdx)$/i, "")}0` : path;
  };
  /** The look it shows, for a model that holds several (Animprops). */
  const looksOf = (o: Obj): string => {
    const f = kind === "w3u" ? st.kd?.fieldById.get("uani") : undefined;
    return f ? effective(st, o, f, 0) : "";
  };
  /** Shows the object's model with the colour and textures chosen. */
  const showPreview = (o: Obj) => {
    if (!preview) return;
    syncPicks(picks, objectKey(o));
    const num = (id: string) => { const v = fieldValue(o, id).trim(); return v === "" ? NaN : Number(v); };
    preview.setTeamColor(previewTeam(picks.team, kind === "w3u" ? num("utco") : null));
    const pick = picks.texture !== null ? { id: num("btxi") > 0 ? num("btxi") : picks.texture, path: REPLACEABLE[picks.texture] } : undefined;
    preview.setReplaceable(kind === "w3b" ? previewTextures({ texId: num("btxi"), texFile: fieldValue(o, "btxf") }, pick) : {});
    preview.show(modelOf(o), looksOf(o));
  };
  /** The preview's choices: player colour, a tree texture (destructables), an ability's art field. */
  const previewControls = (o: Obj): HTMLElement => {
    const team = h("select", { title: "Player colour of the team colour and glow textures", onchange: () => { picks.team = Number(team.value); showPreview(o); } },
      ...TEAM_COLORS.map(([name], i) => h("option", { value: String(i) }, name))) as HTMLSelectElement;
    team.value = String(previewTeam(picks.team, kind === "w3u" ? Number(fieldValue(o, "utco")) || 0 : null));
    const out: HTMLElement[] = [team];
    if (kind === "w3b") {
      const tex = h("select", { title: "Replaceable texture of the model", onchange: () => { picks.texture = tex.value === "" ? null : Number(tex.value); showPreview(o); } },
        h("option", { value: "" }, "Texture: the type's own"),
        ...Object.entries(REPLACEABLE).map(([id, path]) => h("option", { value: id }, path.split("\\").pop()!.replace(/\.blp$/i, "")))) as HTMLSelectElement;
      tex.value = picks.texture === null ? "" : String(picks.texture);
      out.push(tex);
    }
    if (kind === "w3a") {
      const shown = abilityModel(o);
      const art = h("select", { title: "Which of the ability's models to show", onchange: () => { picks.art = art.value; picks.model = 0; showPreview(o); renderDetail(); } },
        ...ABILITY_ART.map((a) => h("option", { value: a.id }, `${a.label}${abilityArt((id) => fieldValue(o, id), a.id)?.id === a.id ? "" : " (none)"}`))) as HTMLSelectElement;
      art.value = shown?.id ?? picks.art ?? ABILITY_ART[0].id;
      out.push(art);
    }
    // A model field holding a comma list: choose among its models (the first is the default).
    const listed = modelList(kind === "w3a" ? fieldValue(o, abilityModel(o)?.id ?? "") : fieldValue(o, MODEL_FIELD[kind]?.model ?? ""));
    if (listed.length > 1) {
      const model = h("select", { title: "Which model of the list to show", onchange: () => { picks.model = Number(model.value); showPreview(o); } },
        ...listed.map((p, i) => h("option", { value: String(i) }, `${i + 1}. ${p.split("\\").pop()}`))) as HTMLSelectElement;
      model.value = String(Math.min(picks.model, listed.length - 1));
      out.push(model);
    }
    return h("div.obj-preview-controls", {}, ...out);
  };
  /** Values of the shown object past the World Editor's range. */
  let overCount = 0;
  /** Puts the built field rows the field filter keeps into the table (and takes the sections left empty out); null
   *  while the detail shows no field table. A filter key only runs this: nothing is rebuilt, and the list isn't listed again. */
  let applyFieldFilter: (() => void) | null = null;
  const filterFields = () => {
    if (!applyFieldFilter) { renderDetail(); return; }
    applyFieldFilter();
  };
  const renderDetailInner = () => {
    applyFieldFilter = null;
    // Edits can change names and the clean-up count in the list too.
    actions.dropStale();
    st.renderList();
    const scroll = detailEl.scrollTop;
    const { kd, selected } = st;
    if (!selected) {
      detailEl.replaceChildren(h("div.muted", {}, kd ? `No ${st.kindInfo?.label.toLowerCase() ?? "objects"} yet — use "+ New".` : "No objects in this file."));
      return;
    }
    if (st.selection.size > 1) {
      renderMulti();
      detailEl.scrollTop = scroll;
      return;
    }
    const o = selected;
    let pendingFilter: (() => { shown: HTMLElement[]; none: HTMLElement | null }) | null = null;
    const known = new Set<Mod>();
    if (kd) {
      const levels = levelCount(st, o);
      const byCategory = new Map<string, HTMLElement[]>();
      const built: { row: HTMLElement; f: FieldMeta }[] = [];
      overCount = 0;
      for (const f of kd.fieldsFor(o.base)) {
        for (const lv of fieldLevels(f, levels)) {
          const found = findMod(o, f.id, lv);
          if (found) known.add(found.m);
          const over = overLimit(st, o, f, lv);
          if (over) overCount++;
          if (hiddenByToggles(st.modifiedOnly, st.outsideOnly, !!found, over)) continue;
          const rows = byCategory.get(f.category) ?? [];
          const row = fieldRow(st, o, f, lv, f.repeat > 0 ? levels : 1);
          rows.push(row);
          built.push({ row, f });
          byCategory.set(f.category, rows);
        }
      }
      const none = h("div.muted", {}, noFieldsText(st.outsideOnly, st.modifiedOnly));
      const cats = [...byCategory].map(([cat, rows]) => {
        const body = h("tbody", {});
        const section = h("section.obj-section", {},
          h("h3", {}, cat),
          h("table.obj-table", {},
            h("thead", {}, h("tr", {}, h("th", {}, "Field"), h("th", {}, "Lvl"), h("th", {}, "Value"), h("th", {})),
            ), body));
        return { section, body, rows: built.filter((b) => rows.includes(b.row)) };
      });
      // The filter keeps the rows it matches in the page (the others are out of it, as before) and builds none again.
      pendingFilter = () => {
        const q = st.fieldFilter.toLowerCase();
        const shown: HTMLElement[] = [];
        for (const c of cats) {
          const keep = c.rows.filter((r) => fieldMatches(q, r.f)).map((r) => r.row);
          placeRows(c.body, keep);
          if (keep.length) shown.push(c.section);
        }
        return { shown, none: shown.length ? null : none };
      };
    }
    // Mods the field table didn't show: unknown fields, or levels beyond the level count.
    const other = modLists(o).flatMap((l) => l.mods).filter((m) => !known.has(m));
    const raw = rawTable(st, o, other, kd ? "Other modifications" : "Modifications");

    // The model preview stands beside the fields, not floated into them: a float pushed the first table under
    // it (a gap under its heading) and gave the tables beside it a narrower value column than those below.
    const fields = h("div.obj-fields", {});
    const filterNow = pendingFilter as (() => { shown: HTMLElement[]; none: HTMLElement | null }) | null;
    const place = () => {
      const f = filterNow ? filterNow() : { shown: [], none: null };
      placeRows(fields, [...f.shown, ...(f.none ? [f.none] : []), ...(raw ? [raw] : [])]);
    };
    place();
    applyFieldFilter = filterNow ? place : null;
    const parts: (HTMLElement | null)[] = [
      h("div.obj-detail-header", {},
        h("h2", {}, st.nameOf(o) || "(unnamed)"),
        h("code", {}, o.id ? `${o.id} (based on ${o.base}${st.baseName(o) ? ` · ${stripColors(st.baseName(o))}` : ""})` : o.base),
        st.campaignOf(o)
          ? h("span.muted.obj-campaign-note", {}, st.isUntouched(o)
            ? `${o.id ? "A custom object" : "A change to a game object"} of the campaign (war3campaign.${kind}): changing a field gives this map its own override (only the changed fields); the campaign's stays.`
            : "Overrides the campaign's object in this map: the fields set here win, the others are the campaign's. The campaign's own stays.")
          : st.isUntouched(o)
            ? h("span.muted.obj-standard-note", {}, "Standard object: changing a field adds it to this map.")
            : undefined,
        st.campaignOf(o) && !st.isUntouched(o) ? h("button", { title: "Delete key also removes the selection", onclick: st.removeSelection }, "Remove override") : null,
        !st.campaignOf(o) && !st.isUntouched(o) ? h("button", { title: "Delete key also removes the selection", onclick: st.removeSelection }, "Remove object") : null,
        st.campaignOf(o) ? h("button.obj-edit-in-campaign", {
          title: "Opens the campaign project (this map closes) and its Object Editor at this object: a change there reaches every chapter",
          onclick: () => void w3.commands.execute("w3.objectEditor.openInCampaign", kind, o.id ?? o.base).catch(st.failed),
        }, "Edit in the Campaign…") : null,
      ),
      conflictNote(o),
      kd ? h("div.obj-detail-toolbar", {},
        fieldSearch,
        h("label", {}, h("input", { type: "checkbox", checked: st.modifiedOnly, onchange: (e: Event) => { st.modifiedOnly = (e.target as HTMLInputElement).checked; renderDetail(); } }), " Modified only"),
        outsideToggle(st, `Outside limits${overCount ? ` (${overCount})` : ""}`),
        LEVEL_FIELD[kind] ? h("span.muted", {}, levelsNote(levelCount(st, o))) : null,
      ) : null,
      kd ? commandCardSection(st, refsOf(st), cardUi, o, cardIcon) : null,
      preview && kd ? h("div.obj-detail-body", {}, h("div.obj-preview-box", {}, (showPreview(o), preview.el), previewControls(o)), fields) : fields,
    ];
    detailEl.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
    detailEl.scrollTop = scroll;
  };

  /** Fields every selected object has, with the level count they share. */
  const commonFields = (objs: Obj[]) => {
    return commonFieldRows(objs.map((o) => st.kd!.fieldsFor(o.base)), Math.min(...objs.map((o) => levelCount(st, o))));
  };
  const ordered = () => orderedSelection(st.visible, st.selection);

  /** Several objects: shared values on top, differing values below; edits apply to all. */
  const renderMulti = () => {
    const objs = ordered();
    const header = h("div.obj-detail-header", {},
      h("h2", {}, `${objs.length} objects selected`),
      h("code.obj-multi-ids", { title: objs.map((o) => `${o.id || o.base} ${st.nameOf(o)}`).join("\n") }, objs.map((o) => o.id || o.base).join(", ")),
      h("div.obj-toolbar-buttons", {},
        st.kd ? h("button", { title: "Compare the selected objects side by side", onclick: () => showDiff(objs) }, "Diff") : null,
        h("button", { title: "Delete key also removes the selection", onclick: st.removeSelection }, `Remove ${objs.length} objects`)));
    if (!st.kd) {
      detailEl.replaceChildren(header, h("div.muted", {}, "Editing several objects at once needs the game data. Select one object to edit its modifications."));
      return;
    }
    const q = st.fieldFilter.toLowerCase();
    const same = new Map<string, HTMLElement[]>(), diff = new Map<string, HTMLElement[]>();
    let sameCount = 0, diffCount = 0;
    for (const { f, level } of commonFields(objs)) {
      if (!fieldMatches(q, f)) continue;
      const values = objs.map((o) => effective(st, o, f, level));
      const anyModified = objs.some((o) => findMod(o, f.id, level));
      if (st.modifiedOnly && !anyModified) continue;
      const over = objs.some((o) => overLimit(st, o, f, level));
      if (st.outsideOnly && !over) continue;
      const isSame = sharesValue(values);
      const commit = (v: number | string) => { for (const o of objs) setValue(st, o, f, level, v); st.markDirty(objs); renderDetail(); };
      const each = (change: (old: string) => number | string) => { for (const o of objs) setValue(st, o, f, level, change(effective(st, o, f, level))); st.markDirty(objs); renderDetail(); };
      const row = h(multiRowClass(anyModified, over), {},
        h("td", { title: `${f.category} · ${f.type}` }, h("span.obj-field-label", {}, f.label), h("code", {}, f.id)),
        h("td.muted", {}, level ? String(level) : ""),
        h("td", {}, withRange(st, valueEditor(st, f.valueType, f.type, isSame ? values[0] : "", !anyModified, commit, isSame ? undefined : values, each, f.id), f, objs, level)),
        h("td", {}, anyModified
          ? h("button.icon-button", { title: "Reset all selected to their inherited values", onclick: () => { for (const o of objs) resetValue(o, f, level); st.markDirty(objs); renderDetail(); } }, "↺")
          : null));
      const target = isSame ? same : diff;
      if (isSame) sameCount++; else diffCount++;
      target.set(f.category, [...(target.get(f.category) ?? []), row]);
    }
    const block = (key: string, title: string, hint: string, groups: Map<string, HTMLElement[]>) => {
      const folded = st.foldedBlocks.has(key);
      const toggle = () => {
        if (folded) st.foldedBlocks.delete(key);
        else st.foldedBlocks.add(key);
        renderDetail();
      };
      return h("section.obj-multi-block", {},
        h("h2.obj-multi-title", { title: folded ? "Click to expand" : "Click to collapse", onclick: toggle },
          h("span.twistie", {}, folded ? "▸" : "▾"), title, h("small.muted", {}, hint)),
        ...(folded ? [] : groups.size ? [...groups].map(([cat, rows]) => h("section.obj-section", {},
          h("h3", {}, cat),
          h("table.obj-table", {}, h("tbody", {}, ...rows)))) : [h("div.muted", {}, "None.")]));
    };
    detailEl.replaceChildren(
      header,
      h("div.obj-detail-toolbar", {},
        fieldSearch,
        h("label", {}, h("input", { type: "checkbox", checked: st.modifiedOnly, onchange: (e: Event) => { st.modifiedOnly = (e.target as HTMLInputElement).checked; renderDetail(); } }), " Modified in any"),
        outsideToggle(st, "Outside limits in any")),
      block("same", `Same in all (${sameCount})`, " — editing changes every selected object", same),
      block("different", `Different (${diffCount})`, " — a value entered here overrides all selected", diff),
    );
  };

  /** Side-by-side table of the fields whose values differ. */
  const showDiff = (objs: Obj[]) => {
    const rows: HTMLElement[] = [];
    for (const { f, level } of commonFields(objs)) {
      const values = objs.map((o) => effective(st, o, f, level));
      if (sharesValue(values)) continue;
      rows.push(h("tr", {},
        h("td.diff-field", { title: f.id }, f.label, level ? h("small.muted", {}, ` lvl ${level}`) : null),
        ...objs.map((o, i) => {
          const modified = !!findMod(o, f.id, level);
          const text = stripColors(st.resolveStr(values[i]) ?? values[i]);
          return h(`td${modified ? ".diff-modified" : ".diff-inherited"}`, { title: modified ? "modified" : "inherited" }, text || "—");
        })));
    }
    const close = () => overlay.remove();
    const overlay = h("div.picker-overlay", { tabindex: -1, onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(); }, onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(); } },
      h("div.picker.diff-dialog", {},
        h("div.picker-header", {},
          h("strong", {}, `Diff — ${objs.length} objects`),
          h("span.muted", {}, `${rows.length} differing fields · gold = modified, grey = inherited`),
          h("button.icon-button", { title: "Close (Esc)", onclick: close }, "×")),
        h("div.diff-scroll", {},
          rows.length
            ? h("table.diff-table", {},
                h("thead", {}, h("tr", {}, h("th", {}, "Field"), ...objs.map((o) => h("th", {}, h("code", {}, o.id || o.base), h("div", {}, st.nameOf(o)))))),
                h("tbody", {}, ...rows))
            : h("div.muted", {}, "All shared fields have the same values."))));
    el.append(overlay);
    overlay.focus();
  };

  return { renderDetail, filterFields, dispose: () => preview?.dispose() };
}
