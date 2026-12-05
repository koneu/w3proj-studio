import type { EditorDocument, ExtensionContext, W3Api } from "../../extensions/api";
import { cameraOf } from "../../lib/viewstate";
import { errorView, formatBytes, h } from "../../workbench/dom";
import { decodeImage, type DecodedImage } from "../../lib/image/index.ts";
import { parseModel } from "../../lib/model/mdl";
import { parseMdx, type Model } from "../../lib/model/mdx";
import { drawable, effectTextures, parseEffect, type PopcornEffect } from "../../lib/model/popcorn/effect";
import { effectFile } from "../../lib/model/popcorn/instance";
import { watchContextLoss } from "../../lib/model/contextloss";
import { neverStoredLast, projectTextureFile, textureCandidates } from "../../lib/model/texpath";
import { isFilesProject } from "../../lib/projectkind";
import { ModelRenderer, TEAM_COLORS, type Clock } from "../../lib/model/renderer";
import { errorText } from "../../lib/oserror";
import { readImportedFor } from "../../lib/imports";
import { projectTileset } from "../../lib/terrain/projecttileset";

const FILTER_NAMES = ["none", "transparent", "blend", "additive", "add alpha", "modulate", "modulate 2x"];

/** Where a model's textures are looked up: the model's own layer, the
 *  project (for imported models), then the game's layer resolution, in the open map's `tileset` (some textures are the tileset's own). */
function textureLoader(w3: W3Api, doc: EditorDocument, tileset?: string) {
  const gamePath = doc.path.startsWith("game:") ? doc.path.slice(5) : null;
  // "War3.w3mod:_HD.w3mod:Units/…/X.mdx" → "War3.w3mod:_HD.w3mod:"
  const layer = gamePath ? gamePath.slice(0, gamePath.lastIndexOf(":") + 1) : null;
  // HD models name .tif/.blp sources that the game ships as .dds; a .tif is never there, so last.
  const variants = (p: string) => neverStoredLast(textureCandidates(p));
  return async (path: string): Promise<Uint8Array> => {
    const slash = path.replace(/\\/g, "/");
    if (layer) {
      for (const v of variants(slash)) {
        try { return await w3.game.read(layer + v, { shared: true }); } catch { /* next */ }
      }
    } else if (isFilesProject(w3.workspace.project())) {
      // A folder opened for its files: the textures beside the model (relative to the folder's root, then to the model's own), then the game's.
      const own = projectTextureFile(path, doc.path, w3.workspace.files().map((x) => x.path));
      if (own) { try { return await w3.workspace.readBytes(own); } catch { /* next */ } }
    } else if (w3.workspace.project()) {
      // Under its name on disk, whatever the case the model asks for (as the game finds it). A map's Reforged version
      // (below _HD.w3mod) reads the Reforged textures first, another model those of the graphics mode set.
      const mode = /^map\/_hd\.w3mod\//i.test(doc.path.replace(/\\/g, "/")) ? "hd" : w3.settings.get<string>("game.graphicsMode") ?? "hd";
      try { const own = await readImportedFor(w3, path, mode); if (own) return own; } catch { /* next */ }
    }
    let failed: unknown;
    for (const v of variants(path)) {
      try { return await w3.game.read(v, { tileset, shared: true }); } catch (e) { failed = e; }
    }
    throw failed;
  };
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(
    w3.editors.registerProvider("w3.modelViewer", {
      async resolve(el, doc) {
        const bytes = await doc.readBytes();
        let model;
        try {
          model = parseModel(bytes);
        } catch (e) {
          el.append(errorView(`Can't read ${doc.path}: ${errorText(e)}`, h("button.link-inline", { onclick: () => w3.editors.open(doc.path, "w3.hexViewer") }, "Open in Binary Viewer")));
          return {};
        }

        const canvas = h("canvas.model-canvas");
        const stage = h("div.model-stage", {}, canvas);
        let renderer: ModelRenderer;
        try {
          renderer = new ModelRenderer(canvas, model);
        } catch (e) {
          el.append(errorView(`WebGL: ${errorText(e)}`));
          return {};
        }

        // A lost context (a GPU reset, a driver hiccup): drawing stops and a message says so. When the
        // context comes back, a new renderer is made on it with what the old one had: the model is
        // read-only and already parsed, and its textures are kept decoded, so nothing is read again.
        /** From a loss until a renderer is made again: the one there is draws nothing. */
        let glDead = false;
        /** The team colour chosen. */
        let team = 0;
        const glMessage = h("div.gl-lost-text");
        const glLost = h("div.gl-lost", { hidden: true }, glMessage);
        const rebuild = () => {
          const old = renderer, next = new ModelRenderer(canvas, model);
          next.setTeamColor(team);
          // Exactly the old set: a new renderer starts with the LOD geosets hidden, which the person may have shown.
          next.hidden.clear();
          for (const i of old.hidden) next.hidden.add(i);
          Object.assign(next, { wireframe: old.wireframe, showGrid: old.showGrid, showParticles: old.showParticles, yaw: old.yaw, pitch: old.pitch, distance: old.distance, target: [...old.target] });
          textureImages.forEach((img, i) => { if (img) next.setTexture(i, img); });
          for (const i of missingImages) next.textureUnavailable(i);
          if (effectModel) {
            next.setEffectModel(effectModel);
            effectImages.forEach((img, i) => { if (img) next.setEffectTexture(i, img); });
          }
          if (popcornFx) {
            next.setPopcorn(popcornFx);
            popcornImages.forEach((img, name) => next.setPopcornTexture(name, img));
          }
          // The old renderer isn't disposed: its dispose() would lose the context that was just given back.
          renderer = next;
        };
        const glWatch = watchContextLoss(canvas, {
          lost: () => {
            glDead = true;
            glMessage.textContent = "The graphics device was reset (WebGL context lost). The view comes back when the system gives it back.";
            glLost.hidden = false;
          },
          restored: () => {
            try {
              rebuild();
              glDead = false;
              glLost.hidden = true;
            } catch (e) {
              glMessage.replaceChildren(`The view couldn't be made again: ${errorText(e)} `,
                h("button", { onclick: () => void w3.editors.close(doc.path).then(() => w3.editors.open(doc.path, "w3.modelViewer")) }, "Reopen"));
            }
          },
        });

        // Reforged copies (_DE/_HD) have PopcornFX effects (CORN): their baked effects (.pkb beside the model) are run
        // and drawn; where none of them can be, the classic model's particles and ribbons stand in, as in the terrain view.
        let classicFx = false;
        /** The effect of each PopcornFX emitter (null: none drawn), and their pictures as decoded. */
        let popcornFx: (PopcornEffect | null)[] | null = null;
        const popcornImages = new Map<string, DecodedImage>();
        /** What was handed to the renderer, kept to hand it to a new one when the context comes back. */
        let effectModel: Model | null = null;
        const textureImages: (DecodedImage | undefined)[] = [], effectImages: (DecodedImage | undefined)[] = [];
        const missingImages = new Set<number>();
        const gamePath = doc.path.startsWith("game:") ? doc.path.slice(5) : null;
        if (gamePath && model.popcorn?.length) {
          const layer = gamePath.slice(0, gamePath.lastIndexOf(":"));
          const files = new Map<string, Promise<PopcornEffect | null>>();
          const effect = (file: string) => {
            let e = files.get(file);
            if (!e) {
              e = (async () => {
                // Beside the model; a shared effect may live in the other Reforged layer.
                for (const from of new Set([layer, "War3.w3mod:_HD.w3mod", "War3.w3mod:_DE.w3mod", "War3.w3mod"])) {
                  let bytes: Uint8Array;
                  try { bytes = await w3.game.read(`${from}:${file}`, { shared: true }); } catch { continue; }
                  try { return parseEffect(bytes); } catch { return null; }
                }
                return null;
              })();
              files.set(file, e);
            }
            return e;
          };
          const effects = await Promise.all(model.popcorn.map((e) => { const file = effectFile(e.path); return file ? effect(file) : null; }));
          if (effects.some((e) => e && drawable(e))) {
            popcornFx = effects;
            renderer.setPopcorn(effects);
            for (const name of new Set(effects.flatMap((e) => (e ? effectTextures(e) : [])))) {
              w3.game.read(name, { shared: true }).then((buf) => {
                const img = decodeImage(buf, name);
                popcornImages.set(name, img);
                if (!glDead) renderer.setPopcornTexture(name, img);
              }, () => {});
            }
          }
        }
        if (!popcornFx && gamePath && /:_(hd|de)\.w3mod:/i.test(gamePath) && !model.particleEmitters2.length && !model.ribbons.length && (model.popcorn?.length || model.skipped.includes("CORN"))) {
          try {
            const sd = parseMdx(await w3.game.read(`War3.w3mod:${gamePath.slice(gamePath.lastIndexOf(":") + 1)}`, { shared: true }));
            if (sd.particleEmitters2.length || sd.ribbons.length) {
              renderer.setEffectModel(sd);
              effectModel = sd;
              classicFx = true;
              const load = textureLoader(w3, { path: "game:War3.w3mod:" } as EditorDocument);
              sd.textures.forEach((t, i) => {
                if (t.replaceableId !== 0 || !t.path) return;
                load(t.path).then((buf) => {
                  effectImages[i] = decodeImage(buf, t.path);
                  if (!glDead) renderer.setEffectTexture(i, effectImages[i]!);
                }, () => {});
              });
            }
          } catch { /* no classic copy */ }
        }

        stage.append(glLost);

        // ---- animation state ----------------------------------------------------
        let seqIndex = model.sequences.findIndex((s) => /^stand/i.test(s.name));
        if (seqIndex < 0) seqIndex = model.sequences.length ? 0 : -1;
        let playing = true, speed = 1, frame = 0, time = 0;
        const seq = () => model.sequences[seqIndex];
        const resetFrame = () => { frame = seq()?.start ?? 0; };
        resetFrame();

        // ---- toolbar -------------------------------------------------------------
        const seqSelect = h("select", {
          onchange: () => { seqIndex = Number(seqSelect.value); resetFrame(); playing = true; playBtn.textContent = "❚❚"; },
        }, ...model.sequences.map((s, i) =>
          h("option", { value: String(i), selected: i === seqIndex }, `${s.name} (${((s.end - s.start) / 1000).toFixed(2)}s)`)));
        if (!model.sequences.length) seqSelect.append(h("option", {}, "no animations"));
        const playBtn = h("button", { title: "Play / pause", onclick: () => { playing = !playing; playBtn.textContent = playing ? "❚❚" : "▶"; } }, "❚❚");
        const speedSelect = h("select", { title: "Speed", onchange: () => { speed = Number(speedSelect.value); } },
          ...[0.1, 0.25, 0.5, 1, 1.5, 2].map((s) => h("option", { value: String(s), selected: s === 1 }, `${s}×`)));
        const teamSelect = h("select", { title: "Team colour", onchange: () => { team = Number(teamSelect.value); renderer.setTeamColor(team); } },
          ...TEAM_COLORS.map(([name], i) => h("option", { value: String(i) }, name)));
        const toggle = (label: string, get: () => boolean, set: (v: boolean) => void) => {
          const box = h("input", { type: "checkbox", checked: get(), onchange: () => set(box.checked) });
          return h("label.model-toggle", {}, box, ` ${label}`);
        };
        const scrub = h("input.model-scrub", { type: "range", min: "0", max: "1000", value: "0",
          oninput: () => { const s = seq(); if (s) { frame = s.start + ((s.end - s.start) * Number(scrub.value)) / 1000; playing = false; playBtn.textContent = "▶"; } } });
        const frameLabel = h("span.model-frame.muted");

        // ---- side panel --------------------------------------------------------------
        /** The editor was closed: a texture list still being made is dropped. */
        let gone = false;
        const texList = h("div.model-list");
        const loadTextures = async () => {
          const tileset = await projectTileset(w3);
          if (gone) return;
          const load = textureLoader(w3, doc, tileset);
          const paths = renderer.texturePaths();
          texList.replaceChildren(...model.textures.map((t, i) => {
            const label = t.replaceableId === 1 ? "team colour" : t.replaceableId === 2 ? "team glow" : paths[i] ?? `replaceable #${t.replaceableId}`;
            const row = h("div.model-row", { title: label }, h("span.model-dot.pending", {}, "●"), h("span", {}, label));
            if (paths[i]) {
              load(paths[i]!).then((buf) => {
                textureImages[i] = decodeImage(buf, paths[i]!);
                if (!glDead) renderer.setTexture(i, textureImages[i]!);
                row.firstElementChild!.className = "model-dot ok";
              }).catch((e) => {
                missingImages.add(i);
                if (!glDead) renderer.textureUnavailable(i);
                row.firstElementChild!.className = "model-dot missing";
                row.title = `${label}: ${(e as Error).message ?? e}`;
              });
            } else {
              row.firstElementChild!.className = t.replaceableId <= 2 ? "model-dot ok" : "model-dot missing";
            }
            return row;
          }));
        };
        loadTextures();

        const geoList = h("div.model-list", {}, ...model.geosets.map((g, i) => {
          const mat = model.materials[g.materialId];
          const desc = mat ? mat.layers.map((l) => FILTER_NAMES[l.filterMode] ?? l.filterMode).join("+") : "?";
          const box = h("input", { type: "checkbox", checked: !renderer.hidden.has(i), onchange: () => { if (box.checked) renderer.hidden.delete(i); else renderer.hidden.add(i); } });
          return h("label.model-row", { title: g.lodName || `geoset ${i}` }, box,
            h("span", {}, `${i}${g.lodName ? ` · ${g.lodName.split(":").pop()}` : ""}`), h("small.muted", {}, ` ${g.positions.length / 3}v · ${desc}${g.lod ? ` · LOD ${g.lod}` : ""}`));
        }));

        const st = renderer.stats;
        const side = h("div.model-side", {},
          h("h3", {}, model.name || doc.path.split(/[/:]/).pop()),
          h("div.model-facts", {},
            h("div", {}, `${/\.mdl$/i.test(doc.path) ? "MDL" : "MDX"} v${model.version} · ${formatBytes(bytes.length)}`),
            h("div", {}, `${st.vertices.toLocaleString()} vertices · ${st.triangles.toLocaleString()} triangles`),
            h("div", {}, `${st.geosets} geosets · ${model.materials.length} materials · ${st.nodes} nodes`),
            h("div", {}, `${model.sequences.length} animations`),
            model.particleEmitters2.length ? h("div", {}, `${model.particleEmitters2.length} particle emitter${model.particleEmitters2.length === 1 ? "" : "s"}`) : null,
            model.ribbons.length ? h("div", {}, `${model.ribbons.length} ribbon${model.ribbons.length === 1 ? "" : "s"}`) : null,
            model.popcorn?.length && popcornFx ? h("div", {}, `${model.popcorn.length} PopcornFX emitter${model.popcorn.length === 1 ? "" : "s"}`) : null,
            model.popcorn?.length && !popcornFx ? h("div.muted", { title: "This model's PopcornFX effects (.pkb) couldn't be read or have nothing this viewer draws" },
              `${model.popcorn.length} PopcornFX emitter${model.popcorn.length === 1 ? "" : "s"} (not drawn)`) : null,
            classicFx ? h("div.muted", { title: "This Reforged model's own effects are PopcornFX (CORN), which this viewer can't draw; the effects shown are the classic model's" }, "effects: the classic model's (PopcornFX not drawn)") : null,
            model.skipped.length ? h("div.muted", { title: "Present in the model but not drawn by this viewer" }, `not drawn: ${[...new Set(model.skipped)].join(", ")}`) : null,
            ...model.warnings.map((w) => h("div.model-warn", {}, w)),
          ),
          h("h4", {}, `Textures (${model.textures.length})`), texList,
          h("h4", {}, `Geosets (${model.geosets.length})`), geoList,
        );

        el.append(h("div.model-viewer", {},
          h("div.model-main", {},
            h("div.model-toolbar", {}, seqSelect, playBtn, speedSelect, scrub, frameLabel, teamSelect,
              toggle("Wireframe", () => renderer.wireframe, (v) => { renderer.wireframe = v; }),
              toggle("Grid", () => renderer.showGrid, (v) => { renderer.showGrid = v; }),
              renderer.hasParticles ? toggle("Particles", () => renderer.showParticles, (v) => { renderer.showParticles = v; }) : null,
              h("button", { title: "Reset camera", onclick: () => resetCamera() }, "⟲")),
            stage),
          side));

        // ---- camera controls -------------------------------------------------------------
        const initial = { yaw: renderer.yaw, pitch: renderer.pitch, distance: renderer.distance, target: [...renderer.target] as typeof renderer.target };
        const remembered = cameraOf(doc.viewState);
        if (remembered) Object.assign(renderer, { yaw: remembered.yaw, pitch: remembered.pitch, distance: remembered.distance, target: [...remembered.target] });
        const resetCamera = () => Object.assign(renderer, { ...initial, target: [...initial.target] });
        let drag: { x: number; y: number; button: number } | null = null;
        canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        canvas.addEventListener("mousedown", (e) => { drag = { x: e.clientX, y: e.clientY, button: e.button }; });
        const onMove = (e: MouseEvent) => {
          if (!drag) return;
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          drag.x = e.clientX; drag.y = e.clientY;
          if (drag.button === 0) {
            renderer.yaw -= dx * 0.01;
            renderer.pitch = Math.max(-1.5, Math.min(1.5, renderer.pitch + dy * 0.01));
          } else {
            // Pan in the view plane.
            const s = renderer.distance / 600, cy = Math.cos(renderer.yaw), sy = Math.sin(renderer.yaw);
            renderer.target[0] += (sy * dx - cy * Math.sin(renderer.pitch) * dy) * s;
            renderer.target[1] += (-cy * dx - sy * Math.sin(renderer.pitch) * dy) * s;
            renderer.target[2] += Math.cos(renderer.pitch) * dy * s;
          }
        };
        const onUp = () => { drag = null; };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        canvas.addEventListener("wheel", (e) => {
          e.preventDefault();
          renderer.distance = Math.max(5, renderer.distance * (e.deltaY > 0 ? 1.12 : 1 / 1.12));
        }, { passive: false });

        // ---- render loop ---------------------------------------------------------------------
        let raf = 0, last = performance.now();
        const tick = (now: number) => {
          const dt = Math.min(100, now - last);
          last = now;
          const s = seq();
          if (playing) {
            time += dt * speed;
            if (s) {
              frame += dt * speed;
              if (frame > s.end) frame = s.start + ((frame - s.start) % Math.max(1, s.end - s.start));
            }
          }
          if (s) {
            scrub.value = String(Math.round(((frame - s.start) / Math.max(1, s.end - s.start)) * 1000));
            frameLabel.textContent = `${Math.round(frame - s.start)} / ${s.end - s.start} ms`;
          }
          const clock: Clock = { frame, seqStart: s?.start ?? 0, seqEnd: s?.end ?? 0, time };
          // Hidden tabs have zero size; skip drawing until visible.
          if (canvas.clientWidth > 0 && !glDead) {
            renderer.render(clock);
            // For tests and tools: how many particles are alive.
            const alive = String(renderer.particleCount);
            if (canvas.dataset.particles !== alive) canvas.dataset.particles = alive;
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);

        return {
          viewState: () => ({ camera: { target: [...renderer.target], distance: renderer.distance, yaw: renderer.yaw, pitch: renderer.pitch } }),
          dispose: () => {
            gone = true;
            cancelAnimationFrame(raf);
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            glWatch.dispose();
            renderer.dispose();
          },
        };
      },
    }),
  );
}
