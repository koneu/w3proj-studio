// describe_style: reads the open map (terrain, doodads, camps) and hands it to describeStyle (stylereport.ts).

import type { W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type ObjectsService } from "../../extensions/services";
import { parseSlk } from "../../lib/formats/text";
import { readArea } from "../../lib/terrain/area";
import { drawnGroundTiles } from "../../lib/terrain/w3e";
import { campsOf } from "./meleecheck";
import { meleeUnits, type WalkSource } from "./meleefacts";
import type { McpTerrainDoc } from "./headlessdoc";
import { describeStyle } from "./stylereport";

/** The describe_style handler. `terrainDoc` and `walkSource` are mcptools.ts's own. */
export function describeStyleTool(w3: W3Api, terrainDoc: (use?: "edit" | "read") => Promise<McpTerrainDoc>, walkSource: (doc: McpTerrainDoc) => WalkSource) {
  return async (args: Record<string, unknown>) => {
    const doc = await terrainDoc("read");
    const t = doc.terrain;
    const area = await readArea(w3, args);
    const tileset = (await doc.tilesets()).find((s) => s.id === t.tileset)?.tiles ?? [];
    const drawn = drawnGroundTiles(t, tileset);
    // Doodads and destructables as placed now (the open editor's unsaved edits included): the list has units and items first.
    const entries = doc.objects.list();
    const kinds = new Map<string, string | undefined>();
    for (const id of new Set(entries.map((e) => e.id))) {
      await doc.objects.ready(id).catch(() => undefined);
      kinds.set(id, doc.objects.type(id)?.kind);
    }
    const doodads = entries.filter((e) => kinds.get(e.id) === "w3d" || kinds.get(e.id) === "w3b").map((e) => ({ x: e.position[0], y: e.position[1], id: e.id }));
    const treeIds = new Set(parseSlk(await w3.game.readText("Units\\DestructableData.slk")).filter((r) => r.targType === "tree").map((r) => r.DestructableID));
    const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
    const names = new Map<string, string | undefined>();
    for (const id of new Set(doodads.map((d) => d.id))) names.set(id, await objects.name(id).catch(() => undefined));
    // Camps and mines from the melee reading of the units, where it can be had (a map without start locations has none).
    let melee: { camps: { centre: [number, number]; level: number; creeps: number }[]; mines: [number, number][] } | null = null;
    try {
      const { units, level } = await meleeUnits(w3, walkSource(doc));
      melee = {
        camps: campsOf(units, { level: (id: string) => level(id) }).map((c) => ({ centre: c.centre, level: c.level, creeps: c.creeps.length })),
        mines: units.filter((u) => u.id === "ngol").map((u) => [u.x, u.y] as [number, number]),
      };
    } catch { /* no melee facts: the answer leaves them out */ }
    return describeStyle({
      terrain: t, area, tileOf: (slot) => drawn[slot] ?? String(slot), doodads, nameOf: (id) => names.get(id),
      isTree: (id) => treeIds.has(id) || treeIds.has(doc.objects.baseOf(id) ?? ""),
      ...(melee ? { camps: melee.camps, mines: melee.mines } : {}),
    });
  };
}
