// The terrain editor's shadows (View > Shadows; viewshadows.ts draws them): the project's war3map.shd with the cells
// unsaved edits change predicted once the edits pause, the objects' own shadows (hidden units or doodads leave none),
// and the stored file read again after a save. Game view shows them whatever View > Shadows says. Taken out of the
// terrain editor (index.ts): the placed files and the saved state come through the session and the host.

import { shadowLookFor, ViewShadows, type Baked } from "./viewshadows";
import { switchedOn } from "./switches";
import { isNotFoundError } from "../../lib/oserror";
import { readFile } from "./projectfiles";
import { decodeImage, type DecodedImage } from "../../lib/image/index.ts";
import { textureCandidates } from "../../lib/model/texpath";
import { readSpecialShadows, predictShadows } from "./shadowmap";
import { specialsOf } from "./pathmap";
import { type Placed, type Skin } from "./objectskins";
import { parseW3e } from "../../lib/terrain/w3e";
import { isShadowFile } from "./reload";
import type { TerrainSession } from "./session";

/** How long the shadow map waits for edits to pause before predicting the cells they change (ms). */
const SHADOW_EDIT_DELAY = 700;

/** What createEditorShadows needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface EditorShadowsHost {
  readonly artMode: () => string;
  readonly savedW3e: Uint8Array<ArrayBufferLike>;
  readonly gameViewOn: () => boolean;
  readonly savedDoodads: Placed[] | null;
  readonly skinOf: (p: Placed) => Skin | undefined;
  readonly viewSyncs: (() => void)[];
}

export function createEditorShadows(sess: TerrainSession, d: EditorShadowsHost) {
  const { renderer, w3, terrain, loadRedraw, doc, artLoad, viewWork, redraw } = sess;
  const { gameViewOn, artMode, skinOf } = d;
  // The project's terrain shows its war3map.shd (classic graphics), with the cells unsaved edits change
  // predicted; a game map's view only the objects' own shadows (see viewshadows.ts).
  renderer.shadowLook = shadowLookFor(renderer.tone);
  // Game view draws them whatever View > Shadows says, as the World Editor's Lock to Game View Settings does
  // (we-drive SD, (2)LastRefuge's opening view, 2026-11-18: Shadows off and on the same picture with game view
  // on, the same as Shadows on without it; Shadows off without it 2.8, 7.9, 1.5 lighter on the mean).
  const shadowsShown = () => gameViewOn() || switchedOn(w3, "terrain.shadows.visible", true);
  renderer.showShadows = shadowsShown();
  const viewShadows = new ViewShadows({
    terrain, target: renderer, redraw: loadRedraw,
    readBaked: async (): Promise<Baked> => {
      if (doc.path.startsWith("game:") || !w3.workspace.project()) return "absent";
      // A file that isn't there is no shadows; one that's there but can't be read isn't predicted over.
      return w3.workspace.readBytes("map/war3map.shd").then((bytes) => ({ bytes }), (e): Baked => (isNotFoundError(e) ? "absent" : "unreadable"));
    },
    readImage: async (path) => {
      const read = (p: string) => readFile(w3, doc, p, terrain.tileset).then((buf) => decodeImage(buf, p));
      return textureCandidates(path).reduce<Promise<DecodedImage>>((p, c) => p.catch(() => read(c)), Promise.reject(new Error("no candidates")));
    },
    predict: sess.editable ? async (t, doodads, pause, memo) => {
      const sun = { azimuth: w3.settings.get<number>("terrain.shadows.sunAzimuth") ?? 225, elevation: w3.settings.get<number>("terrain.shadows.sunElevation") ?? 30 };
      const skins = sess.objects.ctx?.skins ?? new Map();
      // The special doodads aren't edited here: the saved state's prediction and the edits' read the same ones.
      const specials = await readSpecialShadows(w3, specialsOf(sess.dooFile?.doc), skins, (p) => readFile(w3, doc, p, terrain.tileset));
      return predictShadows(t, doodads, skins, (id) => sess.objects.ctx?.bases.get(id), (p) => readFile(w3, doc, p), sun, pause, artMode, undefined, specials, undefined, memo);
    } : null,
  });
  void artLoad(viewShadows.reloadBaked());
  /** Whether units and doodads are shown (View, Ctrl+U, Ctrl+D): hidden ones leave no shadow on the ground either. */
  const shadowsOf = { units: true, doodads: true };
  const showShadowObjects = () => {
    if (sess.objects.ctx) void viewShadows.objectsChanged(shadowsOf.units ? sess.unitsFile?.list ?? [] : [], shadowsOf.doodads ? sess.dooFile?.list ?? [] : [], skinOf);
  };
  /** Set while a new prediction of the shadow map is due: it waits for the edits to pause. */
  let shadowTimer: ReturnType<typeof setTimeout> | undefined;
  const NO_DOODADS: Placed[] = [];
  const shadowEditsSoon = () => {
    viewShadows.editing();
    clearTimeout(shadowTimer);
    shadowTimer = setTimeout(() => {
      if (sess.disposed || !sess.objects.ctx) return;
      const key = d.savedW3e, saved = d.savedDoodads ?? NO_DOODADS;
      void viewShadows.editsChanged({ key, terrain: () => parseW3e(key), doodads: saved }, structuredClone(sess.dooFile?.list ?? []));
    }, SHADOW_EDIT_DELAY);
  };
  // Saving (or a rebuild after a tool's edit) wrote the shadow map: it's what's stored now.
  const onShadowFile = (path: string) => { if (isShadowFile(path)) void viewWork.track(viewShadows.reloadBaked()); };
  const stopShadowSaves = w3.workspace.onDidSave(onShadowFile);
  const stopShadowSetting = w3.settings.onDidChange((key) => {
    if (key !== "terrain.shadows.visible" && key !== "terrain.gameView") return;
    renderer.showShadows = shadowsShown();
    d.viewSyncs.forEach((f) => f());
    redraw();
  });
  const stopShadows = () => { clearTimeout(shadowTimer); viewShadows.dispose(); stopShadowSaves.dispose(); stopShadowSetting.dispose(); };
  return {
    shadowEditsSoon, showShadowObjects, shadowsOf, viewShadows, onShadowFile, stopShadows,
  };
}
