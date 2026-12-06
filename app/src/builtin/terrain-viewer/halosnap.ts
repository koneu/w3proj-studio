// Doodads in a seam's halo that Snap Doodads on Load moves (spec "Working on Part of the Map", item 2). A doodad stored
// in subterrain A within two corners of subterrain B is drawn, read-only, in B's halo when B is open and A is closed;
// the terrain view puts it on its grid there (doodadgrid.ts), but nothing is written: A's file keeps the old place. The
// view of B shows it one place, A opened shows (and saves) it another, and one that the snap moves over the seam
// changes owner with the save. This lists them, from the files as stored, with where each goes.

import type { W3Api } from "../../extensions/api";
import { isNotFoundError } from "../../lib/oserror";
import { doodadNumber } from "../../lib/terrain/dooversion";
import { doodadSnaps, snapSize, type PathSize } from "./doodadgrid";
import { appOpenRulesIo, type OpenRulesIo } from "./openrules";
import type { Placed } from "./objectskins";

/** Corners a closed neighbour is read for (open_set.rs HALO). */
export const HALO_CORNERS = 2;
/** World units between two corners. */
const CORNER = 128;

export interface HaloRect { name: string; folder: string; x: number; y: number; w: number; h: number }

export interface HaloSnap {
  /** The subterrain whose file holds the doodad. */
  subterrain: string;
  /** Its folder under map/terrain/. */
  folder: string;
  /** The subterrains whose halo it lies in: with one of them open and this one closed, it is drawn at `to`. */
  halos: string[];
  /** The doodad's index in the subterrain's doodads.json, its type and creation number. */
  index: number;
  id: string;
  editorId: number | null;
  from: [number, number];
  to: [number, number];
  /** Radians: stored and snapped. */
  angle: [number, number];
  /** The snapped place lies in another subterrain's rectangle: the next save of the view moves it into that file. */
  crosses: string | null;
}

/** A doodad's creation number (a version-13 one's trailer[0], not its unset editorId: doodadNumber), null without one. */
function numberOf(d: Placed): number | null {
  const n = doodadNumber(d as unknown as Record<string, unknown>);
  return typeof n === "number" ? n : null;
}

/** The subterrain holding the world place (x, y) by corner ownership (spec section 4.3), null when it lies in none. */
function ownerOf(subs: readonly HaloRect[], offset: [number, number], x: number, y: number): HaloRect | null {
  const cx = Math.floor((x - offset[0]) / CORNER), cy = Math.floor((y - offset[1]) / CORNER);
  return subs.find((s) => cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h) ?? null;
}

/** The subterrains (other than `own`) whose rectangle widened by the halo holds the world place (x, y). */
function haloOf(subs: readonly HaloRect[], offset: [number, number], x: number, y: number, own: string): HaloRect[] {
  const fx = (x - offset[0]) / CORNER, fy = (y - offset[1]) / CORNER;
  return subs.filter((s) => s.name !== own
    && fx >= s.x - HALO_CORNERS && fx <= s.x + s.w - 1 + HALO_CORNERS
    && fy >= s.y - HALO_CORNERS && fy <= s.y + s.h - 1 + HALO_CORNERS);
}

/** The doodads of `lists` (per subterrain, as its doodads.json holds them) that lie in a neighbour's halo and that Snap
 *  Doodads on Load moves or turns. `sizeOf`/`fixedRot` as doodadSnaps has them. A doodad that stays isn't listed. */
export function haloSnaps(subs: readonly HaloRect[], offset: [number, number], lists: ReadonlyMap<string, readonly Placed[]>,
  sizeOf: (id: string) => PathSize | null, fixedRot: (id: string) => number | null = () => null): HaloSnap[] {
  const out: HaloSnap[] = [];
  for (const s of subs) {
    const list = lists.get(s.name) ?? [];
    const inHalo = new Map<Placed, HaloRect[]>();
    list.forEach((d) => {
      const [x, y] = d.position;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const near = haloOf(subs, offset, x, y, s.name);
      if (near.length) inHalo.set(d, near);
    });
    for (const sn of doodadSnaps([...inHalo.keys()], sizeOf, fixedRot)) {
      const here = sn.entry;
      const moved = sn.x !== here.position[0] || sn.y !== here.position[1];
      // A turn alone changes how it looks in the halo as well; the place is what the report names.
      const owner = moved ? ownerOf(subs, offset, sn.x, sn.y) : null;
      out.push({
        subterrain: s.name,
        folder: s.folder,
        halos: inHalo.get(here)!.map((r) => r.name),
        index: list.indexOf(here),
        id: here.id,
        editorId: numberOf(here),
        from: [here.position[0], here.position[1]],
        to: [sn.x, sn.y],
        angle: [here.angle, sn.angle],
        crosses: owner && owner.name !== s.name ? owner.name : null,
      });
    }
  }
  return out;
}

interface LayoutJson { offset?: [number, number]; subterrains?: HaloRect[] }

/** What `haloSnaps` finds in the open project's files as stored (nothing is written, no editor is touched). Null for a
 *  flat project, or when Snap Doodads on Load is off. A file that is there but can't be read throws, as the check
 *  that names it must not call it clean. The doodad types' pathing sizes are read only for the doodads that lie in a
 *  halo. */
export async function readHaloSnaps(w3: W3Api, snapOn: boolean, io: OpenRulesIo = appOpenRulesIo(w3)): Promise<HaloSnap[] | null> {
  if (!snapOn) return null;
  const root = w3.workspace.project()?.root;
  if (!root) return null;
  const read = async (p: string): Promise<string | null> => {
    if (!w3.workspace.files().some((f) => f.path === p)) return null;
    try { return await w3.workspace.readText(p); } catch (e) { if (isNotFoundError(e)) return null; throw e; }
  };
  const layoutText = await read("map/terrain/terrain.json");
  if (layoutText === null) return null;
  const layout = JSON.parse(layoutText) as LayoutJson;
  const subs = layout.subterrains ?? [];
  if (subs.length < 2) return [];
  const offset: [number, number] = layout.offset ?? [0, 0];
  const lists = new Map<string, Placed[]>();
  for (const s of subs) {
    const text = await read(`map/terrain/${s.folder}/doodads.json`);
    if (text === null) continue;
    let doc: { doodads?: unknown };
    try { doc = JSON.parse(text); } catch (e) { throw new Error(`map/terrain/${s.folder}/doodads.json can't be read: ${e instanceof Error ? e.message : String(e)}`); }
    if (!Array.isArray(doc.doodads)) throw new Error(`map/terrain/${s.folder}/doodads.json has no doodads list`);
    lists.set(s.name, doc.doodads as Placed[]);
  }
  // Only the types of doodads in a halo need their texture read.
  const near = new Set<string>();
  for (const s of subs) for (const d of lists.get(s.name) ?? []) if (haloOf(subs, offset, d.position[0], d.position[1], s.name).length) near.add(d.id);
  if (!near.size) return [];
  const objects = await io.objects();
  const data = await io.pathing(objects.bases);
  const sizes = new Map<string, PathSize | null>();
  await Promise.all([...near].map(async (id) => {
    const info = data.placedTex(id);
    sizes.set(id, info?.path ? snapSize(await data.placedImage(info)) : null);
  }));
  // A destructable's fixed rotation comes from its type, when the map's own data could be read (openrules.ts).
  const known = !objects.unread.some((p) => /\.w3[bd]\.json$/i.test(p));
  const fixedRot = (id: string) => {
    if (!known) return null;
    const skin = objects.skins.get(id) ?? objects.skins.get(objects.bases.get(id) ?? "");
    return skin?.kind === "w3b" ? skin.fixedRot : null;
  };
  return haloSnaps(subs, offset, lists, (id) => sizes.get(id) ?? null, fixedRot);
}
