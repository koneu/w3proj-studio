// What a model shows of its textures, without its meshes: all the minimap needs to colour a doodad (minimapgen.ts). A few
// hundred bytes where the model is megabytes, so it can be handed over by a worker and kept.

import type { Model } from "./mdx";

export interface ModelLook {
  textures: { replaceableId: number; path: string }[];
  geosets: { materialId: number; lod?: number }[];
  /** `alphaTrack`: the layer's alpha is animated (the track itself isn't kept). */
  materials: { layers: { textureIds: number[]; alpha: number; alphaTrack?: true }[] }[];
}

export function modelLook(m: Model): ModelLook {
  return {
    textures: m.textures.map((t) => ({ replaceableId: t.replaceableId, path: t.path })),
    geosets: m.geosets.map((g) => ({ materialId: g.materialId, ...(g.lod === undefined ? {} : { lod: g.lod }) })),
    materials: m.materials.map((mat) => ({
      layers: mat.layers.map((l) => ({ textureIds: [...l.textureIds], alpha: l.alpha, ...(l.alphaTrack ? { alphaTrack: true as const } : {}) })),
    })),
  };
}
