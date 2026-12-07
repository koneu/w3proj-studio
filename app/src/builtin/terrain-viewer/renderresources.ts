// The terrain renderer's state and GPU resources (renderer.ts draws the frames from them): the WebGL context, the
// programs, the ground's and the water's meshes by chunk, textures, overlays, marks, rings, the placed models'
// batches and instance buffers, the weather, and what a lost context makes again (contextRestored). Its setters
// change what is drawn; nothing here draws.

import type { DecodedImage } from "../../lib/image/index";
import { type Fog } from "../../lib/model/fog";
import { createTexture } from "../../lib/model/gltexture";
import { type GatherScene, type ViewSizes } from "./farview";
import { compile, standClock, type HeightMap, type InstanceRuns, type Mat4, type ModelGpu, type Vec3 } from "../../lib/model/renderer";
import type { SceneLight } from "../../lib/model/dnclight";
import { type Tone } from "../../lib/model/tone";
import { SunShadowMap, type SunShadow } from "../../lib/model/sunshadow";
import { type PointLightArrays } from "../../lib/model/pointlights";
import { ViewDepth } from "../../lib/model/viewdepth";
import { HD_WATER_DEFAULTS, type HdWaterSettings } from "./hdwater";
import { ParticleInstance, ParticleRenderer } from "../../lib/model/particles";
import { PopcornInstance } from "../../lib/model/popcorn/instance";
import type { PopcornEffect } from "../../lib/model/popcorn/effect";
import { terrainScene } from "../../lib/model/popcorn/scene";
import { PopcornWeather } from "../../lib/model/popcorn/weather";
import { MOST_PARTICLES, type WeatherBox, type WeatherEffect } from "../../lib/model/weather";
import { cornerNormal, heightAt, mapEdgeTiles, playableEdgeTiles, rampLift, waterSurfaceAt, type Terrain } from "../../lib/terrain/w3e";
import { cutTexels, isEmpty, type TexelRect } from "../../lib/terrain/overlaypicture";
import { BORDER_SPREAD, borderShade, borderShadeRect, type BorderSpread } from "../../lib/terrain/area";
import { type ViewLens } from "../../lib/terrain/cameras";
import { regionOutline, type RegionBox } from "./viewcmds";
import { BORDER_BAND_MARGIN, borderBandOf, type BorderChunk } from "./borderband";
import { GROUND_FLOATS, TerrainMeshes, WATER_FLOATS, type CornerBox, type MeshChanges, type MeshInputs } from "./groundmesh";
import { rectHasWater, shapesSeeThrough, shapesTint, withGroup, type EffectSource, type Marker, type ObjectBatch, type ObjectInstance, type Ring } from "./batches";
import { COLOR_FS, COLOR_VS, GROUND_FS, GROUND_VS, OVERLAY_FS, OVERLAY_VS, SHAPE_FS, SHAPE_VS, SPLAT_FS, SPLAT_VS, WATER_FS, WATER_VS } from "./shaders";
import { meanRedGreen, WATER_DEFAULT, type WaterLook } from "./waterlook";

/** The playable map's rectangle (left, bottom, right, top in world units) round the tiles `edge` leaves (1 per tile
 *  past it, rows from the south); an empty one in the map's middle when there are none. */
export function playRect(t: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, edge: ArrayLike<number>): [number, number, number, number] {
  const tilesX = Math.max(0, t.width - 1), tilesY = Math.max(0, t.height - 1);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    if (edge[y * tilesX + x]) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  if (x0 > x1) { const cx = t.offsetX + tilesX * 64, cy = t.offsetY + tilesY * 64; return [cx, cy, cx, cy]; }
  return [t.offsetX + x0 * 128, t.offsetY + y0 * 128, t.offsetX + x1 * 128, t.offsetY + y1 * 128];
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** A copy of the picture so far in a texture (TerrainRenderer.copyPicture). */
export interface PictureCopy { tex: WebGLTexture; width: number; height: number }

/** Matches every view (a chunk whose sphere isn't known). */
const NO_CORNERS: CornerBox = [1, 1, 0, 0];
const NO_SPHERE: readonly number[] = [0, 0, 0, 1e9];

/** The sphere round a chunk's vertices (x, y, z first in each `stride` floats): the middle of their box, half its
 *  diagonal as radius; null without vertices. */
function meshSphere(data: Float32Array, stride: number): [number, number, number, number] | null {
  if (data.length < stride) return null;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i + 2 < data.length; i += stride) {
    const x = data[i], y = data[i + 1], z = data[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2];
}

export interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
  /** Floats the vertex buffer holds (colorMesh): a mesh made again with no more can reuse it. */
  cap?: number;
  /** A water chunk's bounding sphere [x, y, z, r], for the frustum test (see meshSphere). */
  sphere?: [number, number, number, number];
  /** A closed line drawn one pixel wide without smoothing (`Ring.crisp`): its corners (x, y, z, ...) and colour. */
  crisp?: { points: number[]; rgb: Vec3; wide?: boolean };
  /** Triangles of a disc (`Ring.filled`) instead of a closed line. */
  filled?: boolean;
  /** Solid marks with a corner of alpha under 1 (shapesSeeThrough): blended, without writing depth. */
  seeThrough?: boolean;
  /** Solid marks' one colour (shapesTint), null when their corners differ. */
  tint?: Vec3 | null;
}

/** What a far view keeps for the frames after (farview.ts keepPicture): the frame each picture was drawn in and the
 *  matrix it was drawn with (the sun's for its shadow map, the view's for the others), with the view's size. */
interface KeptPictures {
  sun: { frame: number; fit: Float32Array | null; casters: number; map: SunShadow | null };
  water: { frame: number; viewProj: Float32Array | null; w: number; h: number; seen: WebGLTexture | null; mirror: { color: WebGLTexture; depth: WebGLTexture } | null };
  soft: { frame: number; viewProj: Float32Array | null; w: number; h: number; tex: WebGLTexture | null };
}
const keptNothing = (): KeptPictures => ({
  sun: { frame: -1, fit: null, casters: 0, map: null },
  water: { frame: -1, viewProj: null, w: 0, h: 0, seen: null, mirror: null },
  soft: { frame: -1, viewProj: null, w: 0, h: 0, tex: null },
});

/** The View toggles' picture. `top`: the part drawn after the water at the border (alpha over). `linear`: `tex` itself is
 *  drawn after the water too, blended in linear light over what is there (LINEAR_OVERLAY_FS). */
interface ViewLayer { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture; top?: WebGLTexture; under?: WebGLTexture; linear?: boolean }

export abstract class TerrainRendererResources {
  readonly gl: WebGL2RenderingContext;
  // Made by makeGpu (from the constructor, and again in contextRestored).
  protected groundProg!: WebGLProgram;
  protected colorProg!: WebGLProgram;
  protected shapeProg!: WebGLProgram;
  /** The ground's and the water's vertex data by chunk of tiles (groundmesh.ts): an edit makes again only the chunks
   *  it touched (terrainChanged, setCliffTiles). */
  protected readonly meshes: TerrainMeshes;
  /** Per chunk, its ground's and its water's vertex array (null until it has any). */
  protected groundVaos: (WebGLVertexArrayObject | null)[] = [];
  protected waterVaos: (Mesh | null)[] = [];
  /** The quads' triangles (0 1 2, 0 2 3 per four vertices), as many as a chunk can hold, shared by every ground chunk. */
  protected quadIndex!: WebGLBuffer;
  /** The ground's draws in order: by texture (rising), then by chunk; index offsets in bytes. */
  protected ranges: { texture: number; vao: WebGLVertexArrayObject; offset: number; count: number; sphere: readonly number[] }[] = [];
  /** Each ground chunk's bounding sphere (made when its vertices are uploaded), for the frustum test. */
  protected groundSpheres: ([number, number, number, number] | null)[] = [];
  protected textures: ({ tex: WebGLTexture; extended: boolean } | null)[];
  protected placeholder!: WebGLTexture;
  /** The water's triangles, all chunks together, and the chunks to draw. */
  protected water: { count: number; chunks: Mesh[] } = { count: 0, chunks: [] };
  protected waterProg!: WebGLProgram;
  /** The tileset's water (see setWaterLook); the default ramp until then. */
  protected waterLook: WaterLook = WATER_DEFAULT;
  /** Water frame shown by the last render (the view redraws when it changes). */
  protected waterFrameShown = -1;
  /** HD water's waves: the game's water normal map and its mean red and green (meanRedGreen); null until it's read
   *  (and where the game has none): flat water. */
  protected waterWave: { tex: WebGLTexture; mean: [number, number] } | null = null;
  /** HD water's sky cube (setWaterCube); null until it's read and where the game has none. */
  protected waterCube: WebGLTexture | null = null;
  /** A black cube bound in place of waterCube when there is none (a sampler always has a texture). */
  protected waterCubeBlank!: WebGLTexture;
  /** When the water was last drawn (performance.now): HD's waves have drifted on since (animating). */
  protected waterWaveShown = 0;
  /** White texture for untextured water. */
  protected waterWhite!: WebGLTexture;
  /** The map's water tint as stored (b, g, r, a in 0–255; see waterRamp) when tinting is on; null: none. */
  waterTint: number[] | null = null;
  /** The map's HD water settings (war3map.w3i's `water`: the reflection's strength, hdwater.ts). */
  hdWater: HdWaterSettings = HD_WATER_DEFAULTS;
  protected splatProg!: WebGLProgram;
  /** Splat meshes by texture path and blend mode. */
  protected splats: { texture: string; blend: number; color: number[]; vao: WebGLVertexArrayObject; count: number }[] = [];
  protected splatTextures = new Map<string, WebGLTexture>();
  /** View > Shadows: the ground's shadow map (setShadowMap) and the units' shadow textures (setUnitShadows). */
  showShadows = true;
  /** How shadows are drawn (see viewshadows.ts SHADOW_LOOK): how much of the ground's picture a cell in full baked
   *  shadow and in an object's shadow image takes away, how much a unit's shadow texture at full alpha does, and
   *  how far (world units, east and north) the objects' shadow images lie from their cells. */
  shadowLook: { baked: number; stamp: number; unit: number; stampShift: [number, number] } = { baked: 0, stamp: 0, unit: 0, stampShift: [0, 0] };
  protected shadowMap: WebGLTexture | null = null;
  /** No shadow anywhere: what the ground samples without a shadow map. */
  protected noShadow!: WebGLTexture;
  protected unitShadows: { texture: string; wet: boolean; vao: WebGLVertexArrayObject; count: number }[] = [];
  /** HD: the sun's shadow map of the models (sunshadow.ts), made on first use. */
  protected sunMap: SunShadowMap | null = null;
  /** The last frame's: whether it cast the models' real shadows (HD, the map's lighting on, View > Shadows), how big a
   *  texel of the shadow map was on the ground, and how many instances cast into it. For tests and measuring. */
  readonly sunShadowState = { drawn: false, texel: 0, casters: 0 };
  /** The ground's lowest and highest point (water included), for fitting the shadow map; null: worked out again. */
  protected heightRange: [number, number] | null = null;
  protected overlayProg: WebGLProgram | null = null;
  /** `shown`: the picture its texture holds. */
  protected overlay: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture; shown?: { rgba: Uint8Array; width: number; height: number } } | null = null;
  /** The dark over the map's border: its own layer, as tools use the overlay. */
  protected border: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture } | null = null;
  showBorder = true;
  /** What the View toggles show over the ground (Height Map, Pathing - Naval, Camera Objects), one texture; tools keep `overlay`. */
  protected viewLayer: ViewLayer | null = null;
  protected held: { viewLayer: ViewLayer | null } | null = null;
  /** Grid lines every this many world units (0: none). */
  gridStep = 0;
  protected gridProg: WebGLProgram | null = null;
  protected gridMesh: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } | null = null;
  /** The map's fog, and whether it's shown. */
  fog: Fog | null = null;
  showFog = true;
  /** A sky model drawn around the camera, and the radius it reaches at scale 1. */
  sky: { gpu: ModelGpu; radius: number } | null = null;
  showSky = true;
  protected markers = new Map<string, Mesh>();
  /** Named sets of solid editor marks (the Camera Objects layer's cameras): coloured triangles, see setShapes. */
  protected shapes = new Map<string, Mesh>();
  protected selection: Mesh[] = [];
  showWater = true;
  /** The map's day/night lighting at the chosen hour: terrain (ground, cliffs) and
   *  units (doodads too: lightSlotOf); null: a neutral default light. */
  terrainLight: SceneLight | null = null;
  unitLight: SceneLight | null = null;
  /** How lit colours become pixels: the graphics mode's (tone.ts). */
  tone: Tone = 2;

  /** Particle effects (fires, glows, …) of placed objects. */
  showEffects = true;
  /** The render distance (terrain.renderDistance, map units from the eye; 0: off): placed doodads, destructables, units
   *  and items further away are neither drawn, cast, posed nor stepped, nor picked (farview.ts beyondDistance). */
  renderDistance = 0;
  /** How many particles placed objects emit: terrain.particles.detail ("low", "medium", "high"; placedParticles). */
  particleDetail: unknown = "medium";
  /** Info Display's tint: the units placed with the target acquisition "camp" (-2) are drawn in CAMP_TINT (viewmodes.ts). */
  campTint = false;
  protected particleRenderer: ParticleRenderer | null = null;
  /** Particles per placed object (new instances after a rebuild start fresh). */
  protected particleStates = new WeakMap<ObjectInstance, ParticleInstance>();
  /** The last frame's PopcornFX effects: placed models whose emitters ran, and the quads drawn for them. */
  popcornDrawn = { instances: 0, quads: 0 };
  /** The PopcornFX emitters of placed Reforged models, running. */
  protected popcornStates = new WeakMap<ObjectInstance, PopcornInstance>();
  /** What their particles collide with (`scene.intersect`): the ground and the water over it. */
  protected readonly popcornScene = terrainScene(() => this.terrain);
  protected lastParticleTime = -1;
  /** The time step of this frame's particles (seconds), for the pass drawn after the water. */
  protected particleDt = 0;
  /** The map's weather: over its box, or following the view without one. In HD a weather whose model has PopcornFX
   *  effects runs them (`popcorn`, with their pictures by game path) instead of the table row's particles. */
  weather: { effect: WeatherEffect; particles: ParticleInstance; texture: WebGLTexture | null; box: WeatherBox | null;
    popcorn: PopcornWeather | null; pictures: Map<string, WebGLTexture | null> }[] = [];
  /** The last frame's PopcornFX weather: weathers on, particles alive, quads drawn, and those by picture. */
  weatherDrawn: { running: number; particles: number; quads: number; pictures: Record<string, number> } = { running: 0, particles: 0, quads: 0, pictures: {} };
  showWeather = true;
  /** Object groups (models and markers) that aren't drawn. */
  hiddenGroups = new Set<string>();
  /** Lit as the game is (the map's lighting on): the pair of the World Editor's game view. */
  gameView = false;
  /** The ground textured, as a wireframe (lines on black, no cliff models), or not drawn (View > Terrain). */
  groundLook: "textured" | "wireframe" | "hidden" = "textured";
  /** Batches marked `editorOnly` (the start locations and their start buildings) are drawn and picked. */
  showEditorOnly = true;
  /** Blighted ground shows the blight; off, its own tile (the ground is built again: see terrainChanged). */
  showBlight = true;
  /** Named sets of rings drawn over everything but the selection (the light ranges). */
  protected ringSets = new Map<string, Mesh[]>();
  /** The wireframe of View > Terrain > Wireframe, made when first drawn and again after the ground changed. */
  protected terrainWire: Mesh | null = null;

  /** Whether a group's objects are drawn: not hidden by its toggle, and not the shoreline waves in HD with the
   *  lighting on. The World Editor's HD game view draws no shoreline waves (map 03, we-drive 2026-11-08); its
   *  classic game view, and either mode without game view, does. */
  groupShown(group: string): boolean {
    if (group === "cliffs" && this.groundLook !== "textured") return false;
    return !this.hiddenGroups.has(group) && !(group === "shoreline" && this.gameView && this.tone === 2);
  }
  /** Whether a batch is drawn and can be picked: its group is shown, and it isn't an editor-only one hidden. */
  batchShown(b: Pick<ObjectBatch, "group" | "editorOnly">): boolean {
    return this.groupShown(b.group) && (this.showEditorOnly || !b.editorOnly);
  }
  /** A model previewing a placement (drawn see-through; red when `ok` is false). */
  ghost: { gpu: ModelGpu; world: Mat4; team: number; ok: boolean } | null = null;
  /** Several at once, for what's being pasted. */
  ghosts: NonNullable<TerrainRendererResources["ghost"]>[] = [];
  /** Several at once, for what a tool's brush would place (Scatter). */
  toolGhosts: NonNullable<TerrainRendererResources["ghost"]>[] = [];
  /** Every preview drawn now. */
  protected previews(): NonNullable<TerrainRendererResources["ghost"]>[] {
    return [...(this.ghost ? [this.ghost] : []), ...this.ghosts, ...this.toolGhosts];
  }
  /** The previews' world matrices, one buffer for all of them (a brush previews hundreds of one model). */
  protected previewBuffer: { buffer: WebGLBuffer | null; bytes: number } | null = null;
  readonly batches: ObjectBatch[] = [];

  /** Puts the batches of one group in place of its old ones. Groups keep a fixed order, so what is
   *  drawn over what (see-through layers blend in drawing order) doesn't follow which group
   *  finished loading first. */
  setGroup(group: string, batches: ObjectBatch[]) {
    // A model that stays in the group (the cliffs, planned again after each stamp of a layer tool, with new batch
    // objects) keeps its instance buffers: they're filled again at the next draw, but not made again.
    const taken = new Set<ObjectBatch>();
    for (const nb of batches) {
      const old = this.batches.find((o) => o.group === group && o.gpu === nb.gpu && !taken.has(o));
      if (!old || old === nb) continue;
      taken.add(old);
      for (const store of [this.instanceBuffers, this.campBuffers, this.sunInstanceBuffers, this.wetInstanceBuffers]) {
        const buf = store.get(old);
        if (buf && !store.has(nb)) { store.set(nb, buf); store.delete(old); }
      }
    }
    const next = withGroup(this.batches, group, batches);
    this.batches.length = 0;
    this.batches.push(...next);
    // The instance buffers of batches that are gone go with them.
    const kept = new Set(next);
    for (const store of [this.instanceBuffers, this.campBuffers, this.sunInstanceBuffers, this.wetInstanceBuffers, this.fixedBuffers]) {
      for (const [b, buf] of store) if (!kept.has(b)) { this.gl.deleteBuffer(buf.buffer); store.delete(b); }
    }
  }

  /** Per batch with fixed instances, their buffer (filled once). */
  protected fixedBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The last frame's fixed instances (the ground's foliage): batches drawn, instances in view. */
  readonly fixedDrawn = { batches: 0, instances: 0 };

  /** The models and effects this draws or holds now (batches, sky, ghosts): what a loader must not delete. */
  inUse(): { gpus: ModelGpu[]; effects: (EffectSource | undefined)[] } {
    return {
      gpus: [...this.batches.map((b) => b.gpu), ...(this.sky ? [this.sky.gpu] : []), ...this.previews().map((g) => g.gpu)],
      effects: this.batches.map((b) => b.effects),
    };
  }

  /** Per batch, a GPU buffer of the world matrices of its instances in view, filled at each frame. */
  protected instanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  protected campBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances that cast into the sun's shadow map (in view of the sun, not of the camera). */
  protected sunInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances in view that may show through HD water (underWater), drawn into `waterDepth`. */
  protected wetInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** HD: the depth picture of the models under water (viewdepth.ts), made on first use. */
  protected waterDepth: ViewDepth | null = null;
  /** HD: the mirror of the models standing in water (drawWaterMirror), made on first use. */
  protected waterMirror: ViewDepth | null = null;
  /** Depth picture of opaque ground and models for soft PopcornFX particles, made on first use. */
  protected softDepth: ViewDepth | null = null;
  protected groundDepthProg: WebGLProgram | null = null;
  /** The last frame's: whether HD water read the depth picture of models under it, how many were in it, and how many
   *  models its mirror held (drawWaterMirror). */
  readonly waterDepthState = { drawn: false, models: 0, mirrored: 0 };
  /** Room to gather a batch's matrices before they're uploaded. */
  protected instanceData = new Float32Array(16 * 1024);

  /** Camera: looks at `target` from `distance` away. */
  yaw = -Math.PI / 2;
  pitch = 0.95;
  /** Vertical field of view (radians). */
  fov = Math.PI / 4;
  /** The far plane's depth from the eye: the view's far clipping (lib/terrain/cameras.ts ViewClipping), not the zoom's. */
  farZ = 50000;
  /** The preview of a camera object: its roll (radians) and near clipping; 0 and null for the editor view. */
  roll = 0;
  nearZ: number | null = null;
  /** A lens after the projection (app-drive's World Editor eye, lib/terrain/cameras.ts ViewLens); null for none. */
  lens: ViewLens | null = null;
  distance: number;
  target: Vec3;
  readonly center: Vec3;
  /** Ground heights without cliff layers, for models that follow the terrain. */
  protected heightMap!: HeightMap;
  /** Tiles covered by cliff models and the cliff ground rim, kept for rebuilds. */
  protected cliffTiles = new Set<number>();
  protected groundOverrides = new Map<number, number>();
  /** Brush outline under the pointer (editing tools). */
  protected brush: Mesh | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly terrain: Terrain, partial: Parameters<TerrainRendererResources["setPartial"]>[0] = null) {
    // Opaque: blended layers (leaves, the boundary's shade) would otherwise leave the picture part see-through,
    // and the page behind lightened them, as pale ghosts in a fog that hides everything else.
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.textures = terrain.groundTiles.map(() => null);
    this.partial = partial && { hidden: partial.hiddenTiles, halo: partial.haloTiles, locked: partial.locked.map((index) => ({ index, corner: { ...terrain.corners[index] } })) };
    this.meshes = new TerrainMeshes(terrain);
    this.makeGpu();

    const t = terrain, w = (t.width - 1) * 128, h = (t.height - 1) * 128;
    this.center = [t.offsetX + w / 2, t.offsetY + h / 2, 0];
    this.target = [...this.center];
    this.distance = Math.max(w, h) * 0.9;
  }

  protected uniformLookup = new WeakMap<WebGLProgram, (name: string) => WebGLUniformLocation | null>();

  /** Resolves uniform locations once per WebGLProgram; a new program after context restore gets a fresh entry. */
  protected uniforms(prog: WebGLProgram): (name: string) => WebGLUniformLocation | null {
    const lookup = (this.uniformLookup ??= new WeakMap());
    let get = lookup.get(prog);
    if (!get) {
      const cache = new Map<string, WebGLUniformLocation | null>();
      get = (name: string) => {
        let loc = cache.get(name);
        if (loc === undefined) {
          loc = this.gl.getUniformLocation(prog, name);
          cache.set(name, loc);
        }
        return loc;
      };
      lookup.set(prog, get);
    }
    return get;
  }

  /** What every frame needs on the GPU: the programs, the small textures, and the ground, water, height map and
   *  border made from the terrain (with the cliffs' tiles and the playable map as set). */
  protected makeGpu() {
    const gl = this.gl;
    this.groundProg = compile(gl, GROUND_VS, GROUND_FS);
    this.colorProg = compile(gl, COLOR_VS, COLOR_FS);
    this.shapeProg = compile(gl, SHAPE_VS, SHAPE_FS);
    this.waterProg = compile(gl, WATER_VS, WATER_FS);
    this.splatProg = compile(gl, SPLAT_VS, SPLAT_FS);
    this.waterWhite = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.waterWhite);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.waterCubeBlank = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.waterCubeBlank);
    for (let f = 0; f < 6; f++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.noShadow = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.noShadow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    this.placeholder = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.placeholder);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([110, 110, 100, 255]));
    // A new context has none of the old vertex arrays: every chunk is made and uploaded again.
    this.quadIndex = this.makeQuadIndex();
    this.groundVaos = []; this.groundSpheres = [];
    this.waterVaos = [];
    this.uploadMeshes(this.meshes.build(this.meshInputs()));
    this.heightMap = this.buildHeightMap();
    this.refreshBorder();
  }

  /** Per setter (and name), its last call: what contextRestored makes again on the new context. A call that clears
   *  takes its entry out. */
  protected replays = new Map<string, () => void>();
  /** The weather's textures as given (setWeatherTexture, setWeatherPicture), for contextRestored. */
  protected weatherImages = new WeakMap<TerrainRendererResources["weather"][number], DecodedImage>();
  protected weatherPictures = new WeakMap<TerrainRendererResources["weather"][number], Map<string, DecodedImage>>();

  /**
   * The canvas's context was lost and is back: the same context object, with nothing on it any more. The GPU side is
   * made again from what this holds (the terrain, the cliffs' tiles, the playable map, the camera and every toggle stay
   * as they are), and each setter's last call is made again (replays): ground and water textures, ground marks,
   * shadows, overlays, layers, rings, markers and shapes. What came from the view's model loader (the batches, the
   * sky, the placement previews) is emptied: the view loads it again with a loader on the new context. Nothing made
   * before the loss is deleted: it went with the old context.
   */
  contextRestored() {
    this.vaoBuffers.clear();
    this.sharedOverlay = null;
    for (const store of [this.instanceBuffers, this.campBuffers, this.sunInstanceBuffers, this.wetInstanceBuffers, this.fixedBuffers]) store.clear();
    this.batches.length = 0;
    this.sky = null;
    this.ghost = null;
    this.ghosts = [];
    this.toolGhosts = [];
    this.previewBuffer = null;
    this.particleRenderer = null;
    this.particleStates = new WeakMap();
    this.popcornStates = new WeakMap();
    this.lastParticleTime = -1;
    this.sunMap?.dispose(true);
    this.sunMap = null;
    this.waterDepth?.dispose(true);
    this.waterDepth = null;
    this.waterMirror?.dispose(true);
    this.waterMirror = null;
    this.softDepth?.dispose(true);
    this.softDepth = null;
    // What a frame keeps for the next ones was on the lost context.
    this.kept = keptNothing();
    this.lastGather = null;
    this.seenSizes = null;
    this.groundDepthProg = null;
    this.sceneCopy = this.keepCopy = this.overCopy = null;
    this.linearShapesProg = this.linearModelProg = this.emptyVao = null;
    this.crispVao = this.crispBuf = null;
    this.overlayProg = this.gridProg = this.linearProg = this.borderHdProg = null;
    this.gridMesh = null;
    this.terrainWire = null;
    this.overlay = this.border = null;
    this.borderMarks = null;
    this.viewLayer = null;
    this.held = null;
    this.brush = this.regionOutlines = null;
    this.selection = [];
    this.markers.clear();
    this.shapes.clear();
    this.ringSets.clear();
    this.splats = [];
    this.splatTextures.clear();
    this.unitShadows = [];
    this.shadowMap = null;
    this.textures = this.textures.map(() => null);
    this.waterLook = { ...this.waterLook, frames: this.waterLook.frames.map(() => null) };
    this.waterFrameShown = -1;
    this.waterWave = null;
    this.waterCube = null;
    this.ranges = [];
    this.makeGpu();
    for (const w of this.weather) {
      const img = this.weatherImages.get(w);
      w.texture = img ? createTexture(this.gl, img, { repeat: [false, false] }) : null;
      for (const [name, pic] of this.weatherPictures.get(w) ?? []) w.pictures.set(name, createTexture(this.gl, pic, { repeat: [false, false] }));
    }
    for (const again of [...this.replays.values()]) again();
  }

  protected corner(x: number, y: number) {
    return this.terrain.corners[y * this.terrain.width + x];
  }

  /** Draws the ground without the tiles that cliff models cover, with ground textures replaced at some corners (corner
   *  index → texture): the chunks whose tiles that changes are made again. */
  setCliffTiles(tiles: Set<number>, overrides = new Map<number, number>(), cornersSame = false) {
    this.cliffTiles = tiles;
    this.groundOverrides = overrides;
    // `cornersSame`: a plan made during a stroke, whose stamps each told the corners they changed: none is compared again.
    this.terrainChanged(cornersSame ? NO_CORNERS : undefined);
  }

  /** A partial load (lib/terrain/openset.ts): tiles not drawn (a corner of them in a closed subterrain), tiles drawn
   *  dimmed (in the halo, locked), and the corners no edit may change (they get their values of now back at every
   *  terrainChanged, so a stroke or an undo over them changes nothing there). Null: everything open. */
  protected partial: { hidden: Uint8Array; halo: Uint8Array; locked: { index: number; corner: Terrain["corners"][number] }[] } | null = null;

  setPartial(p: { hiddenTiles: Uint8Array; haloTiles: Uint8Array; locked: readonly number[] } | null) {
    this.partial = p && { hidden: p.hiddenTiles, halo: p.haloTiles, locked: p.locked.map((index) => ({ index, corner: { ...this.terrain.corners[index] } })) };
    this.terrainChanged();
  }

  /** Whether a tile is left out (partial load). */
  tileHidden(x: number, y: number): boolean {
    return !!this.partial?.hidden[y * (this.terrain.width - 1) + x];
  }

  /** Puts the corners outside the open subterrains (a partial load) back as they were loaded, whatever changed them; true
   *  when one had changed. */
  restoreLocked(): boolean {
    let changed = false;
    for (const { index, corner } of this.partial?.locked ?? []) {
      const c = this.terrain.corners[index];
      if ((Object.keys(corner) as (keyof typeof corner)[]).some((k) => c[k] !== corner[k])) {
        Object.assign(c, corner);
        changed = true;
      }
    }
    return changed;
  }

  /** Counts terrainChanged calls: what depends on the ground (the start previews' water test) compares it. */
  terrainRevision = 0;
  /** Makes again what is derived from the corners after an edit: of the ground and the water the chunks the changed
   *  corners (and the cliffs' tiles, the blight shown, a partial load) touch (groundmesh.ts), of the overlays' positions
   *  and the height map the rows and the box of the changed corners. `hint`: the box of corners (inclusive) that are the
   *  only ones changed since the last call, as a stroke's stamp knows it; without it every corner is looked at. */
  terrainChanged(hint?: CornerBox | null) {
    this.terrainRevision++;
    const gl = this.gl;
    this.restoreLocked();
    const changes = this.meshes.update(this.meshInputs(), hint);
    this.uploadMeshes(changes);
    const box = changes.corners;
    if (box) {
      this.heightRange = null;
      if (this.terrainWire) { this.freeVao(this.terrainWire.vao); this.terrainWire = null; }
      // Same size, new heights: the overlays' meshes only get new positions, in the rows that changed.
      const [x0, y0, x1, y1] = box, W = this.terrain.width;
      const pos = this.overlayPositions(), first = y0 * W * 3, rows = pos.subarray(first, (y1 + 1) * W * 3);
      this.placeOverlayCorners(pos, x0, y0, x1, y1);
      if (this.sharedOverlay) this.reshapeOverlay(this.sharedOverlay.pos, first * 4, rows);
      const rx0 = Math.max(0, x0 - 2), ry0 = Math.max(0, y0 - 2);
      const rx1 = Math.min(W - 1, x1 + 2), ry1 = Math.min(this.terrain.height - 1, y1 + 2);
      gl.bindTexture(gl.TEXTURE_2D, this.heightMap.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, rx0, ry0, rx1 - rx0 + 1, ry1 - ry0 + 1, gl.RGBA, gl.FLOAT, this.groundHeightData(rx0, ry0, rx1, ry1));
    }
    // Without the w3i's complements the marks of the tiles past the playable map are part of the corners.
    if (!this.complements || !this.border) this.refreshBorder();
  }

  /** What the ground's and the water's chunks are made from besides the corners. */
  protected meshInputs(): MeshInputs {
    return {
      skip: this.cliffTiles, overrides: this.groundOverrides, hidden: this.partial?.hidden ?? null, halo: this.partial?.halo ?? null,
      showBlight: this.showBlight, edge: () => this.edgeTiles(),
    };
  }

  /** Uploads the chunks a build or an update made again, and lists the ground's draws anew. */
  protected uploadMeshes(changes: Pick<MeshChanges, "ground" | "water">) {
    const gl = this.gl;
    for (const k of changes.ground) {
      const { data } = this.meshes.ground[k];
      let vao = this.groundVaos[k] ?? null;
      if (!vao && !data.length) continue;
      if (!vao) {
        vao = this.groundVaos[k] = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buf(vao));
        const attr = (name: string, size: number, offset: number) => {
          const loc = gl.getAttribLocation(this.groundProg, name);
          if (loc < 0) return;
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, GROUND_FLOATS * 4, offset * 4);
        };
        attr("aPos", 3, 0); attr("aNormal", 3, 3); attr("aLocal", 2, 6); attr("aCell", 1, 8); attr("aShade", 1, 9);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIndex);
        gl.bindVertexArray(null);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vaoBuffers.get(vao)![0]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      this.groundSpheres[k] = meshSphere(data, GROUND_FLOATS);
    }
    for (const k of changes.water) {
      const data = this.meshes.water[k];
      let mesh = this.waterVaos[k] ?? null;
      if (!mesh && !data.length) continue;
      if (!mesh) {
        const vao = gl.createVertexArray()!;
        mesh = this.waterVaos[k] = { vao, count: 0 };
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buf(vao));
        const attr = (name: string, size: number, offset: number) => {
          const loc = gl.getAttribLocation(this.waterProg, name);
          if (loc < 0) return;
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, WATER_FLOATS * 4, offset * 4);
        };
        attr("aPos", 3, 0); attr("aUv", 2, 3); attr("aDepth", 1, 5); attr("aDark", 1, 6);
        gl.bindVertexArray(null);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vaoBuffers.get(mesh.vao)![0]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      mesh.count = data.length / WATER_FLOATS;
      mesh.sphere = meshSphere(data, WATER_FLOATS) ?? undefined;
    }
    if (changes.ground.length) {
      const draws: TerrainRendererResources["ranges"] = [];
      this.meshes.ground.forEach((chunk, k) => {
        const vao = this.groundVaos[k];
        if (vao) for (const r of chunk.ranges) draws.push({ texture: r.texture, vao, offset: r.first * 6 * 2, count: r.quads * 6, sphere: this.groundSpheres[k] ?? NO_SPHERE });
      });
      // Stable: within a texture the chunks stay in their order.
      this.ranges = draws.sort((a, b) => a.texture - b.texture);
    }
    if (changes.water.length) {
      const chunks = this.waterVaos.filter((m): m is Mesh => !!m && m.count > 0);
      this.water = { count: chunks.reduce((n, m) => n + m.count, 0), chunks };
    }
  }

  /** The quads' index buffer: 0 1 2, 0 2 3 for every four vertices, as many as a chunk's tiles can have (four texture
   *  layers each). */
  protected makeQuadIndex(): WebGLBuffer {
    const gl = this.gl, quads = this.meshes.chunk * this.meshes.chunk * 4, index = new Uint16Array(quads * 6);
    for (let i = 0; i < quads; i++) {
      const b = i * 4;
      index.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
    }
    const buf = gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    return buf;
  }

  /** Heights for the height map (cliff layers left out), of the corners x0..x1, y0..y1 (all by default). */
  protected groundHeightData(x0 = 0, y0 = 0, x1 = this.terrain.width - 1, y1 = this.terrain.height - 1): Float32Array {
    const t = this.terrain, w = x1 - x0 + 1, out = new Float32Array(w * (y1 - y0 + 1) * 4);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const c = t.corners[y * t.width + x], n = cornerNormal(t, x, y);
      const k = ((y - y0) * w + x - x0) * 4;
      out[k] = c.height - (c.layer - 2) * 128;
      out[k + 1] = n[0]; out[k + 2] = n[1]; out[k + 3] = n[2];
    }
    return out;
  }

  protected buildHeightMap(): HeightMap {
    const t = this.terrain, gl = this.gl;
    const data = this.groundHeightData();
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, t.width, t.height, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return { texture, x: t.offsetX, y: t.offsetY, width: t.width, height: t.height };
  }

  protected colorMesh(data: number[], reuse?: Mesh): Mesh {
    const gl = this.gl;
    // Same buffer, new vertices (the brush ring follows the mouse): no new vertex array, no new buffer.
    if (reuse?.cap !== undefined && data.length <= reuse.cap && this.vaoBuffers.has(reuse.vao)) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vaoBuffers.get(reuse.vao)![0]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(data));
      return { vao: reuse.vao, count: data.length / 7, cap: reuse.cap };
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const b = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(this.colorProg, "aPos"), col = gl.getAttribLocation(this.colorProg, "aColor");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(col);
    gl.vertexAttribPointer(col, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    return { vao, count: data.length / 7, cap: data.length };
  }

  /** Building ground marks: squares (half-size `scale`) draped over the ground in 32-unit
   *  cells, grouped by texture, blend mode and colour. */
  setSplats(list: { x: number; y: number; scale: number; texture: string; blend: number; color: number[] }[]) {
    this.replay("splats", list.length ? () => this.setSplats(list) : null);
    for (const s of this.splats) this.freeVao(s.vao);
    const groups = new Map<string, { texture: string; blend: number; color: number[]; data: number[] }>();
    for (const s of list) {
      const key = `${s.texture}|${s.blend}|${s.color.join(",")}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { texture: s.texture, blend: s.blend, color: s.color, data: [] }));
      this.drapeQuad(g.data, s.x - s.scale, s.y - s.scale, 2 * s.scale, 2 * s.scale);
    }
    this.splats = [...groups.values()].map((g) => ({ texture: g.texture, blend: g.blend, color: g.color, vao: this.drapedVao(g.data), count: g.data.length / 5 }));
  }

  /** A texture's square draped over the ground in 32-unit cells: position and texture coordinate per vertex. */
  protected drapeQuad(data: number[], x0: number, y0: number, w: number, h: number, onWater = false) {
    const t = this.terrain;
    const nx = Math.max(1, Math.ceil(w / 32)), ny = Math.max(1, Math.ceil(h / 32));
    const v = (i: number, j: number) => {
      const x = x0 + (w * i) / nx, y = y0 + (h * j) / ny;
      return [x, y, (onWater ? Math.max(heightAt(t, x, y), waterSurfaceAt(t, x, y) ?? -Infinity) : heightAt(t, x, y)) + 2, i / nx, 1 - j / ny];
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      data.push(...v(i, j), ...v(i + 1, j), ...v(i + 1, j + 1), ...v(i, j), ...v(i + 1, j + 1), ...v(i, j + 1));
    }
  }

  protected drapedVao(data: number[]): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = this.buf(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(this.splatProg, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 20, offset * 4);
    };
    attr("aPos", 3, 0); attr("aUv", 2, 3);
    gl.bindVertexArray(null);
    return vao;
  }

  /** The ground's shadow map: three values per 32 × 32 cell (baked, objects' images, those of them that lie on water too; 0 lit, 255 in shadow, see
   *  viewshadows.ts groundShadows), rows from the south, over the whole map; null: none. Filtered between cells, as
   *  the World Editor softens it. */
  setShadowMap(values: Uint8Array | null, width = 0, height = 0) {
    this.replay("shadowMap", values && (() => this.setShadowMap(values, width, height)));
    const gl = this.gl;
    if (!values) { if (this.shadowMap) gl.deleteTexture(this.shadowMap); this.shadowMap = null; return; }
    if (gl.isContextLost()) return;
    this.shadowMap ??= gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, values);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** The units' shadows: textures (by path; their images come through setSplatTexture) draped over the ground,
   *  each over its rectangle (x0, y0 the south-west corner). One with `onWater` that reaches water lies on the water's
   *  surface (drawn after the water), the others on the ground. */
  setUnitShadows(list: { x0: number; y0: number; w: number; h: number; texture: string; onWater?: boolean }[]) {
    this.replay("unitShadows", list.length ? () => this.setUnitShadows(list) : null);
    for (const s of this.unitShadows) this.freeVao(s.vao);
    const groups = new Map<string, { texture: string; wet: boolean; data: number[] }>();
    for (const s of list) {
      const wet = !!s.onWater && rectHasWater(this.terrain, s.x0, s.y0, s.w, s.h);
      const key = `${wet ? 1 : 0}|${s.texture}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { texture: s.texture, wet, data: [] }));
      this.drapeQuad(g.data, s.x0, s.y0, s.w, s.h, wet);
    }
    this.unitShadows = [...groups.values()].map((g) => ({ texture: g.texture, wet: g.wet, vao: this.drapedVao(g.data), count: g.data.length / 5 }));
  }

  setSplatTexture(path: string, img: DecodedImage) {
    const key = path.toLowerCase();
    this.replay(`splatTexture ${key}`, () => this.setSplatTexture(path, img));
    // An image read again (an import changed) replaces the texture: the one before is freed, not left on the GPU.
    const old = this.splatTextures.get(key);
    if (old) this.gl.deleteTexture(old);
    this.splatTextures.set(key, createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** The tileset's water (frames are filled in by setWaterFrame as they load). */
  setWaterLook(look: Omit<WaterLook, "frames">, frames: number) {
    // The frames of the look before go with it (a reload of the tileset's art sets the look again). The look itself
    // stays through a lost context (contextRestored): only its frames are made again.
    for (const old of this.waterLook.frames) if (old) this.gl.deleteTexture(old);
    for (let i = 0; i < this.waterLook.frames.length; i++) this.replay(`waterFrame ${i}`, null);
    this.waterLook = { ...look, frames: new Array(frames).fill(null) };
    this.waterFrameShown = -1;
  }

  setWaterFrame(i: number, img: DecodedImage) {
    if (i >= this.waterLook.frames.length) return;
    this.replay(`waterFrame ${i}`, () => this.setWaterFrame(i, img));
    const old = this.waterLook.frames[i];
    if (old) this.gl.deleteTexture(old);
    this.waterLook.frames[i] = createTexture(this.gl, img, { repeat: [true, true] });
  }

  /** The normal map of HD water's waves (the game's ReplaceableTextures\Water\Water_Normal); null takes it away. */
  setWaterWave(img: DecodedImage | null) {
    this.replay("waterWave", img && (() => this.setWaterWave(img)));
    if (this.waterWave) this.gl.deleteTexture(this.waterWave.tex);
    const mean = img && meanRedGreen(img);
    this.waterWave = img && mean ? { tex: createTexture(this.gl, img, { repeat: [true, true] }), mean } : null;
  }

  /** HD water's sky cube: six square faces of one size (+x, −x, +y, −y, +z, −z, as a DDS cube stores them; the cube's
   *  y is up: hdwater.ts hdCubeDir), or null to take it away. Faces of other sizes, or not six, set none. */
  setWaterCube(faces: readonly DecodedImage[] | null) {
    const gl = this.gl;
    const size = faces?.[0]?.width ?? 0;
    const ok = !!faces && faces.length === 6 && size > 0 && faces.every((f) => f.width === size && f.height === size);
    this.replay("waterCube", ok ? () => this.setWaterCube(faces) : null);
    if (this.waterCube) gl.deleteTexture(this.waterCube);
    this.waterCube = null;
    if (!ok) return;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
    faces.forEach((f, i) => gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.mip(0).rgba));
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, wrap, gl.CLAMP_TO_EDGE);
    this.waterCube = tex;
  }

  /** View > Terrain > Wireframe: every tile's edges and one diagonal, green, as the World Editor draws it. */
  protected buildTerrainWire(): Mesh {
    const t = this.terrain, out: number[] = [];
    const p = (x: number, y: number) => [t.offsetX + x * 128, t.offsetY + y * 128, this.corner(x, y).height + rampLift(t, x, y), 0.15, 0.85, 0.15, 0.9];
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      if (x + 1 < t.width) out.push(...p(x, y), ...p(x + 1, y));
      if (y + 1 < t.height) out.push(...p(x, y), ...p(x, y + 1));
      if (x + 1 < t.width && y + 1 < t.height) out.push(...p(x, y), ...p(x + 1, y + 1));
    }
    return this.colorMesh(out);
  }

  /** Everything shown, whatever the user switched off, apart from what the tool asks to `hide`,
   *  until the function it returns runs: a tool sees the map, not this person's way of looking at it. */
  showEverything(hide: { groups: string[]; water: boolean } = { groups: [], water: false }) {
    const { hiddenGroups, showWater, showEffects, renderDistance, overlay, showBorder, showFog, showSky, showWeather, viewLayer, gridStep, groundLook, showEditorOnly, ringSets } = this;
    // The view layer is put aside, not dropped: a layer set while this lasts goes there, and is what comes back.
    this.held = { viewLayer };
    this.groundLook = "textured";
    this.showEditorOnly = true;
    this.ringSets = new Map();
    this.hiddenGroups = new Set(hide.groups);
    this.showWater = !hide.water;
    this.showEffects = true;
    this.renderDistance = 0;
    this.overlay = null;
    this.viewLayer = null;
    this.gridStep = 0;
    this.showBorder = false;
    this.showFog = false;
    this.showSky = false;
    this.showWeather = false;
    const overlayAgain = this.replays.get("overlay");
    return () => {
      this.setGroundOverlay(null);
      // The overlay put aside comes back (Object.assign below), and with it what a lost context makes again.
      this.replay("overlay", overlayAgain ?? null);
      const held = this.held;
      this.held = null;
      // Rings set while this lasted (none: the picture is taken in one go) replace the ones put aside.
      for (const [name, rings] of this.ringSets) { ringSets.get(name)?.forEach((r) => this.freeVao(r.vao)); ringSets.set(name, rings); }
      Object.assign(this, { hiddenGroups, showWater, showEffects, renderDistance, overlay, showBorder, showFog, showSky, showWeather, viewLayer: held?.viewLayer ?? null, gridStep, groundLook, showEditorOnly, ringSets });
    };
  }

  /** Shows an RGBA texture over the ground (`width` × `height` texels, rows from
   *  the south, covering the whole map); null removes it. Re-calling with the
   *  same size only re-uploads the pixels, and with `changed` and the array shown already only that part of them. */
  setGroundOverlay(rgba: Uint8Array | null, width = 0, height = 0, changed?: TexelRect) {
    this.replay("overlay", rgba && (() => this.setGroundOverlay(rgba, width, height)));
    const gl = this.gl;
    if (!rgba) {
      if (this.overlay) { this.freeVao(this.overlay.vao); gl.deleteTexture(this.overlay.tex); }
      this.overlay = null;
      return;
    }
    if (!this.overlayProgram()) return;
    if (!this.overlay) {
      const tex = gl.createTexture()!;
      this.overlay = { ...this.overlayMesh(), tex };
    }
    const { tex, shown } = this.overlay;
    if (changed && shown?.rgba === rgba && shown.width === width && shown.height === height) {
      if (isEmpty(changed)) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, changed.x0, changed.y0, changed.x1 - changed.x0, changed.y1 - changed.y0, gl.RGBA, gl.UNSIGNED_BYTE, cutTexels(rgba, width, changed));
      return;
    }
    this.uploadOverlay(tex, rgba, width, height);
    this.overlay.shown = { rgba, width, height };
  }

  /** The View toggles' picture (one texel per pathing cell, rows from the south); null removes it. */
  setViewLayer(rgba: Uint8Array | null, width = 0, height = 0, top: Uint8Array | null = null, linear = false, under: Uint8Array | null = null) {
    this.replay("viewLayer", rgba && (() => this.setViewLayer(rgba, width, height, top, linear, under)));
    const gl = this.gl;
    // While showEverything lasts the layer lives in `held`; the picture taken doesn't show it.
    const slot = this.held ?? (this as unknown as NonNullable<TerrainRendererResources["held"]>);
    if (!rgba) {
      if (slot.viewLayer) {
        this.freeVao(slot.viewLayer.vao); gl.deleteTexture(slot.viewLayer.tex);
        if (slot.viewLayer.top) gl.deleteTexture(slot.viewLayer.top);
        if (slot.viewLayer.under) gl.deleteTexture(slot.viewLayer.under);
      }
      slot.viewLayer = null;
      return;
    }
    if (!this.overlayProgram()) return;
    slot.viewLayer ??= { ...this.overlayMesh(), tex: gl.createTexture()! };
    this.uploadOverlay(slot.viewLayer.tex, rgba, width, height);
    slot.viewLayer.linear = linear;
    // `top`: the part drawn after the water (over the border: Pathing - Ground and Regions show over water there).
    if (top) { slot.viewLayer.top ??= gl.createTexture()!; this.uploadOverlay(slot.viewLayer.top, top, width, height); }
    else if (slot.viewLayer.top) { gl.deleteTexture(slot.viewLayer.top); slot.viewLayer.top = undefined; }
    // `under`: a part blended in linear light but under the water (HD's naval view: under the border's black water).
    if (under) { slot.viewLayer.under ??= gl.createTexture()!; this.uploadOverlay(slot.viewLayer.under, under, width, height); }
    else if (slot.viewLayer.under) { gl.deleteTexture(slot.viewLayer.under); slot.viewLayer.under = undefined; }
  }

  /** The w3i's camera complements (left, right, bottom, top, in tiles), which say where the playable map ends; null
   *  until the editor has read them (or when the w3i can't say), and the terrain's own marks stand in. */
  protected complements: number[] | null = null;

  /** The playable map as the w3i's camera complements leave it (null: the terrain's marks stand in). The border's
   *  shade and its black water follow; nothing is made again when they didn't change. */
  setPlayable(complements: readonly number[] | null): boolean {
    const next = complements ? [...complements] : null;
    if (JSON.stringify(next) === JSON.stringify(this.complements)) return false;
    this.complements = next;
    this.refreshBorder();
    this.uploadMeshes({ ground: [], water: this.meshes.rebuildWater(this.meshInputs()) });
    return true;
  }

  /** The tiles past the playable map (1 per tile, rows from the south): by the w3i's complements, as the World Editor
   *  draws them (w3e.ts playableEdgeTiles), else by the terrain's marks. */
  edgeTiles(): Uint8Array {
    return this.complements ? playableEdgeTiles(this.terrain, this.complements) : mapEdgeTiles(this.terrain);
  }

  /** The border's shade over the tiles past the playable map (edgeTiles, area.ts borderShade): made with the
   *  renderer, after each change of the corners and when the playable map changes (setPlayable). */
  refreshBorder() {
    if (!this.overlayProgram()) return;
    // Most edits leave the edge alone, and a big map's shade has millions of texels: made again only when it moved.
    const marks = this.edgeTiles(), spread = BORDER_SPREAD[this.tone === 2 ? "hd" : "sd"];
    if (this.border && this.borderMarks && sameBytes(marks, this.borderMarks) && spread === this.borderSpread) return;
    this.borderMarks = marks;
    this.borderSpread = spread;
    this.playRect = playRect(this.terrain, marks);
    const { rgba, width, height } = borderShade(this.terrain, marks, spread);
    // The mesh is the band the shade can reach (borderBandOf), not the whole map.
    const { indices, chunks } = borderBandOf(this.terrain, marks, BORDER_BAND_MARGIN);
    this.borderChunks = chunks;
    if (this.border) { this.freeVao(this.border.vao); Object.assign(this.border, this.overlayMesh(this.overlayProg!, indices)); }
    else this.border = { ...this.overlayMesh(this.overlayProg!, indices), tex: this.gl.createTexture()! };
    this.uploadOverlay(this.border.tex, rgba, width, height, true);
  }
  /** The border mesh's chunks of tiles (borderBandOf), for the frustum test and the scissor of drawHdBorder. */
  protected borderChunks: BorderChunk[] = [];
  /** The marks the border's shade was made from. */
  protected borderMarks: Uint8Array | null = null;
  /** How far in it reaches (area.ts BORDER_SPREAD, by the graphics mode it was made in): made again when that changes. */
  protected borderSpread: BorderSpread = BORDER_SPREAD.hd;
  /** The playable rectangle round them, for HD water's dark edge (playRect). */
  protected playRect: [number, number, number, number] = [0, 0, 0, 0];

  /** Where the border's texture lies in the world (x, y, width, height): its texels on the pathing cells' corners or
   *  middles, as it was made (area.ts borderShadeRect). */
  protected borderRect(): [number, number, number, number] {
    return borderShadeRect(this.terrain, this.borderSpread);
  }

  /** The overlay program, compiled the first time; null once the context is gone (the editor closed
   *  while a file was still being read for a layer): a shader can't compile then, and nothing is drawn anyway. */
  protected overlayProgram(): WebGLProgram | null {
    if (this.gl.isContextLost()) return null;
    return (this.overlayProg ??= compile(this.gl, OVERLAY_VS, OVERLAY_FS));
  }

  /** `smooth`: drawn blended between the texels (the border's shade), else a texel's square each. */
  protected uploadOverlay(tex: WebGLTexture, rgba: Uint8Array, width: number, height: number, smooth = false) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const filter = smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Every buffer made for a vertex array, so that dropping the array drops them too. */
  protected vaoBuffers = new Map<WebGLVertexArrayObject, WebGLBuffer[]>();
  protected buf(vao: WebGLVertexArrayObject): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    const list = this.vaoBuffers.get(vao);
    if (list) list.push(b); else this.vaoBuffers.set(vao, [b]);
    return b;
  }
  protected freeVao(vao: WebGLVertexArrayObject) {
    for (const b of this.vaoBuffers.get(vao) ?? []) this.gl.deleteBuffer(b);
    this.vaoBuffers.delete(vao);
    this.gl.deleteVertexArray(vao);
  }

  /** Corner positions for the overlay meshes, a little above the ground: made once, then kept up to date by
   *  terrainChanged (placeOverlayCorners). */
  protected overlayPositions(): Float32Array {
    const t = this.terrain;
    if (this.overlayPos) return this.overlayPos;
    const pos = this.overlayPos = new Float32Array(t.width * t.height * 3);
    this.placeOverlayCorners(pos, 0, 0, t.width - 1, t.height - 1);
    return pos;
  }
  protected overlayPos: Float32Array | null = null;

  /** Puts the overlay positions of the corners x0..x1, y0..y1 where the ground is now. */
  protected placeOverlayCorners(pos: Float32Array, x0: number, y0: number, x1: number, y1: number) {
    const t = this.terrain;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = (y * t.width + x) * 3;
      pos[o] = t.offsetX + x * 128; pos[o + 1] = t.offsetY + y * 128; pos[o + 2] = this.corner(x, y).height + rampLift(t, x, y) + 2;
    }
  }

  /** The ground changed height: the same mesh, new positions (`data` from byte `offset` on). */
  protected reshapeOverlay(pos: WebGLBuffer, offset: number, data: Float32Array) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferSubData(gl.ARRAY_BUFFER, offset, data);
  }

  /** The overlays' one position buffer and one full-map index buffer, shared by every overlay's vertex array (the
   *  view layer, the grid, the tools' layer, the border's positions): each had its own 8 MB copy on a 480×480 map.
   *  Made when the first is wanted; the vertex arrays don't own them (vaoBuffers), so dropping one frees neither. */
  protected sharedOverlay: { pos: WebGLBuffer; idx: WebGLBuffer; count: number } | null = null;
  protected overlayShared() {
    if (this.sharedOverlay) return this.sharedOverlay;
    const t = this.terrain, gl = this.gl;
    const idx = new Uint32Array(Math.max(0, t.width - 1) * Math.max(0, t.height - 1) * 6);
    let k = 0;
    for (let y = 0; y < t.height - 1; y++) for (let x = 0; x < t.width - 1; x++) {
      const a = y * t.width + x, b = a + 1, c = a + t.width, d = c + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = d; idx[k++] = a; idx[k++] = d; idx[k++] = c;
    }
    const pos = gl.createBuffer()!, ibo = gl.createBuffer()!;
    // Bound to a vertex array of its own: the element binding belongs to the array bound at the time.
    const holder = gl.createVertexArray()!;
    gl.bindVertexArray(holder);
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, this.overlayPositions(), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.deleteVertexArray(holder);
    return this.sharedOverlay = { pos, idx: ibo, count: idx.length };
  }

  /** Ground-hugging tile quads for the overlay (positions only), on the shared buffers; `band`: indices of its own
   *  (the border's few tiles) instead of the whole map's. */
  protected overlayMesh(prog = this.overlayProg!, band?: Uint32Array): { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } {
    const gl = this.gl, shared = this.overlayShared();
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, shared.pos);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 12, 0);
    if (band) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buf(vao));
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, band, gl.STATIC_DRAW);
    } else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shared.idx);
    gl.bindVertexArray(null);
    return { vao, count: band ? band.length : shared.count, pos: shared.pos };
  }

  /** Replaces a named group of point markers (e.g. "doodads", "units"). */
  setMarkers(name: string, markers: Marker[]) {
    this.replay(`markers ${name}`, () => this.setMarkers(name, markers));
    const old = this.markers.get(name);
    if (old) this.freeVao(old.vao);
    this.markers.set(name, this.colorMesh(markers.flatMap((m) => [m.x, m.y, m.z + 8, m.rgb[0] / 255, m.rgb[1] / 255, m.rgb[2] / 255, 1])));
  }

  /** Replaces a named set of solid marks: triangles, 10 floats per corner (x, y, z, the face's normal, then r, g, b, a
   *  in 0..1: the colour before light), drawn with depth over the ground and models and lit as the units are
   *  (SHAPE_FS); null or [] removes it. Like the view layer, left out of showEverything's picture. */
  setShapes(name: string, triangles: readonly number[] | null) {
    this.replay(`shapes ${name}`, triangles?.length ? () => this.setShapes(name, triangles) : null);
    const old = this.shapes.get(name);
    if (old) this.freeVao(old.vao);
    this.shapes.delete(name);
    if (!triangles?.length) return;
    const gl = this.gl, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf(vao));
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(triangles), gl.STATIC_DRAW);
    for (const [attr, size, at] of [["aPos", 3, 0], ["aNormal", 3, 12], ["aColor", 4, 24]] as const) {
      const loc = gl.getAttribLocation(this.shapeProg, attr);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 40, at);
    }
    gl.bindVertexArray(null);
    this.shapes.set(name, { vao, count: Math.floor(triangles.length / 10), seeThrough: shapesSeeThrough(triangles), tint: shapesTint(triangles) });
  }

  /** How many corners each set of shapes has (for tests and the app's state). */
  shapeCounts(): Record<string, number> {
    return Object.fromEntries([...this.shapes].map(([name, m]) => [name, m.count]));
  }

  /** What the renderer holds to draw (for measuring, TerrainEditorHandle.renderStats): the ground's quads (one per tile
   *  and texture layer), the water's triangles, per object group the batches (models) and instances. */
  renderStats(): { groundQuads: number; waterTriangles: number; groups: Record<string, { batches: number; instances: number }> } {
    const groups: Record<string, { batches: number; instances: number }> = {};
    for (const b of this.batches) {
      const g = (groups[b.group] ??= { batches: 0, instances: 0 });
      g.batches++;
      g.instances += b.instances.length;
    }
    return { groundQuads: this.ranges.reduce((n, r) => n + r.count / 6, 0), waterTriangles: this.water.count / 3, groups };
  }

  /** How many rings each named set has (setRings; for tests and the app's state). */
  ringCounts(): Record<string, number> {
    return Object.fromEntries([...this.ringSets].map(([name, rings]) => [name, rings.length]));
  }

  setGroundTexture(i: number, img: DecodedImage) {
    this.replay(`groundTexture ${i}`, () => this.setGroundTexture(i, img));
    // Deeper mip levels would blend neighbouring cells together.
    const tex = createTexture(this.gl, img, { repeat: [false, false], maxLevel: Math.max(0, Math.log2(img.height / 4) - 3) });
    const old = this.textures[i];
    this.textures[i] = { tex, extended: img.width > img.height };
    if (old) this.gl.deleteTexture(old.tex);
  }

  /** Ground height (layers and ramps included) at a world point, bilinear between corners. */
  groundHeight(x: number, y: number): number {
    return heightAt(this.terrain, x, y);
  }

  /** Marks spots with rings that follow the ground; null or [] clears them. */
  setSelection(sel: Ring | Ring[] | null) {
    for (const m of this.selection) this.freeVao(m.vao);
    const rings = sel === null ? [] : Array.isArray(sel) ? sel : [sel];
    this.replay("selection", rings.length ? () => this.setSelection(rings) : null);
    this.selection = rings.map((r) => this.ring(r, rings.length > 50 ? 16 : 64));
  }

  /** A named set of rings (the light ranges), drawn until replaced; [] removes it. A ring with `z` stays at that
   *  height, the others follow the ground. */
  setRings(name: string, rings: readonly Ring[]) {
    this.replay(`rings ${name}`, rings.length ? () => this.setRings(name, rings) : null);
    this.ringSets.get(name)?.forEach((m) => this.freeVao(m.vao));
    if (rings.length) this.ringSets.set(name, rings.map((r) => this.ring(r, rings.length > 50 ? 24 : 64)));
    else this.ringSets.delete(name);
  }

  /** The Regions layer's outlines (viewcmds.ts regionOutline: the dim band in the region's colour and the black line on
   *  the ground along each box's edges, drawn after the layer's fill, over the border too); null or none removes them. */
  setRegionOutlines(boxes: readonly RegionBox[] | null) {
    this.replay("regionOutlines", boxes?.length ? () => this.setRegionOutlines(boxes) : null);
    if (this.regionOutlines) this.freeVao(this.regionOutlines.vao);
    this.regionOutlines = null;
    if (!boxes?.length) return;
    const data: number[] = [];
    for (const b of boxes) {
      const tri = regionOutline(b);
      const c = b.color ?? { red: 255, green: 255, blue: 255 };
      for (let i = 0; i < tri.length; i += 4) {
        const s = tri[i + 2] / 255;
        data.push(tri[i], tri[i + 1], this.groundHeight(tri[i], tri[i + 1]) + 3, c.red * s, c.green * s, c.blue * s, tri[i + 3]);
      }
    }
    if (data.length) this.regionOutlines = this.colorMesh(data);
  }
  protected regionOutlines: Mesh | null = null;

  /** The brush outline (editing tools); null hides it. */
  setBrush(b: Ring | null) {
    this.replay("brush", b && (() => this.setBrush(b)));
    const old = this.brush;
    this.brush = b ? this.ring(b, 64, old ?? undefined) : null;
    if (old && old.vao !== this.brush?.vao) this.freeVao(old.vao);
  }

  /** Keeps `again` as what contextRestored makes again under `key`; null takes the entry out. */
  protected replay(key: string, again: (() => void) | null) {
    if (again) this.replays.set(key, again); else this.replays.delete(key);
  }

  protected ring(r: Ring, segments = 64, reuse?: Mesh): Mesh {
    const data: number[] = [];
    const [cr, cg, cb] = [r.rgb[0] / 255, r.rgb[1] / 255, r.rgb[2] / 255];
    if (r.outline) {
      for (const [x, y] of r.outline) data.push(x, y, (r.z ?? this.groundHeight(x, y)) + 4, cr, cg, cb, 1);
      const mesh = this.colorMesh(data, reuse);
      if (r.crisp) mesh.crisp = { points: r.outline.flatMap(([x, y]) => [x, y, (r.z ?? this.groundHeight(x, y)) + 4]), rgb: r.rgb, wide: r.wide };
      return mesh;
    }
    if (r.filled) {
      // A fan of triangles round the middle, at the ring's height (the ground's under the middle without one).
      const z = (r.z ?? this.groundHeight(r.x, r.y)) + 4;
      const rim = (i: number) => [r.x + Math.cos((i / segments) * Math.PI * 2) * r.r, r.y + Math.sin((i / segments) * Math.PI * 2) * r.r];
      for (let i = 0; i < segments; i++) {
        const [ax, ay] = rim(i), [bx, by] = rim(i + 1);
        data.push(r.x, r.y, z, cr, cg, cb, 0.5, ax, ay, z, cr, cg, cb, 0.5, bx, by, z, cr, cg, cb, 0.5);
      }
      return { ...this.colorMesh(data, reuse), filled: true };
    }
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      let dx = Math.cos(a), dy = Math.sin(a);
      // Square: the same directions pushed out to the square's edge.
      if (r.square) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx /= m; dy /= m; }
      const x = r.x + dx * r.r, y = r.y + dy * r.r;
      data.push(x, y, (r.z ?? this.groundHeight(x, y)) + 4, r.rgb[0] / 255, r.rgb[1] / 255, r.rgb[2] / 255, 1);
    }
    return this.colorMesh(data, reuse);
  }

  /** Placed objects play their Stand animation (see setAnimate). */
  protected animate = true;
  protected animStart = performance.now();
  /** A moment (ms into the animation) the placed objects are posed at instead of the running one, for pictures that
   *  must match (TerrainEditorHandle.holdAnimation); null: it runs. */
  heldAnimTime: number | null = null;
  /** The share of the foliage's WindStrength that sways it (TerrainEditorHandle.foliageWind). */
  windScale = 1;
  /** When the last frame with animated objects was drawn (they redraw about 30 times a second). */
  protected lastAnimFrame = 0;

  /** The last frame's lights of placed models on the ground: how many the objects shown have, and how many lit it
   *  (the nearest MAX_POINT_LIGHTS to the camera's target). */
  groundLights = { placed: 0, used: 0 };
  protected pointArrays: PointLightArrays | null = null;
  /** Placed objects play their Stand animation in a loop, or stand still at its start. */
  setAnimate(on: boolean) {
    this.animate = on;
    if (!on) for (const gpu of new Set(this.batches.map((b) => b.gpu))) gpu.pose(standClock(gpu.model, gpu.props, gpu.variant));
  }

  /** When the last frame was drawn (performance.now). */
  protected lastFrameAt = -Infinity;

  /** Weather to draw from now on. `popcorn`: the effects of the weather's HD model, run instead of the row's particles
   *  (none, or empty: the row's particles). The textures of the weather it replaces are deleted. */
  setWeather(list: { effect: WeatherEffect; box: WeatherBox | null; popcorn?: readonly PopcornEffect[] | null }[]) {
    for (const old of this.weather) {
      if (old.texture) this.gl.deleteTexture(old.texture);
      for (const tex of old.pictures.values()) if (tex) this.gl.deleteTexture(tex);
    }
    this.weather = list.map(({ effect, box, popcorn }) => {
      const run = popcorn?.length ? new PopcornWeather(popcorn, effect.height) : null;
      if (run) run.scene = this.popcornScene;
      return { effect, box, particles: new ParticleInstance(effect.model, Math.random, MOST_PARTICLES), texture: null, popcorn: run, pictures: new Map() };
    });
    return this.weather;
  }

  /** The texture of a weather's particles. A weather no longer shown (setWeather replaced it) is left alone. */
  setWeatherTexture(w: TerrainRendererResources["weather"][number], img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    this.weatherImages.set(w, img);
    if (w.texture) this.gl.deleteTexture(w.texture);
    w.texture = createTexture(this.gl, img, { repeat: [false, false] });
  }

  /** A picture of a weather's PopcornFX effects by its game path (effectTextures). As setWeatherTexture. */
  setWeatherPicture(w: TerrainRendererResources["weather"][number], name: string, img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    const pictures = this.weatherPictures.get(w) ?? new Map<string, DecodedImage>();
    pictures.set(name, img);
    this.weatherPictures.set(w, pictures);
    const old = w.pictures.get(name);
    if (old) this.gl.deleteTexture(old);
    w.pictures.set(name, createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** CPU time of the frames drawn (ms, by performance.now): all of render, posing the placed models
   *  in it, the particles, and HD water's depth picture of the models in it (drawWaterDepth). For measuring (see
   *  TerrainEditorHandle.frameCost). */
  readonly frameCost = { frames: 0, frameMs: 0, poseMs: 0, particleMs: 0, stepMs: 0, waterMs: 0, uploadMs: 0, listMs: 0, uploads: 0, drawMs: 0, gatherMs: 0, sunMs: 0, softMs: 0, posed: 0, thinned: 0, stepped: 0, popcorn: 0, timeOnly: 0, kept: 0 };

  /** Frames drawn (render). */
  protected frameNo = 0;
  /** The pictures a far view keeps (KeptPictures). */
  protected kept: KeptPictures = keptNothing();
  /** What the last frame found in view and casting (drawFrame), with the camera, the objects and the switches it was
   *  found for (gatherScene), and the frame it was last used in. */
  protected lastGather: {
    frame: number; viewProj: Float32Array; scene: GatherScene;
    gathered: [ObjectBatch, InstanceRuns, boolean?][]; wet: Map<ObjectBatch, ObjectInstance[]>; sizes: ViewSizes;
    fixed: { batches: number; instances: number };
    casting: { fit: Float32Array; list: [ObjectBatch, InstanceRuns][] } | null;
  } | null = null;

  /** How large the last frame showed each model (the same object while a frame takes the last one's lists): what the
   *  textures' size follows (viewtextures.ts). */
  seenSizes: ViewSizes | null = null;

  /** A far view's particles: whether this frame steps each object's every other frame (drawParticles), the time each
   *  object's classic and PopcornFX particles are owed, and a PopcornFX effect's last quads with the eye they face. */
  protected thinParticles = false;
  protected particleOwed = new WeakMap<ObjectInstance, number>();
  protected popcornOwed = new WeakMap<ObjectInstance, number>();
  protected popcornQuads = new WeakMap<PopcornInstance, { eye: number[]; batches: ReturnType<PopcornInstance["quads"]> }>();
  /** Per model, a number that spreads the far view's poses over the frames (poseDue). */
  protected poseSlots = new WeakMap<ModelGpu, number>();
  protected nextPoseSlot = 0;

  protected crispVao: WebGLVertexArrayObject | null = null;
  protected crispBuf: WebGLBuffer | null = null;

  /** The picture so far, for the layers that blend over it themselves (drawLinearLayer); made the size of the canvas. */
  protected sceneCopy: PictureCopy | null = null;
  protected linearProg: WebGLProgram | null = null;

  /** drawLinearShapes' copies of the picture: what the shapes let through and their fog, and the light on them. */
  protected keepCopy: PictureCopy | null = null;
  protected overCopy: PictureCopy | null = null;
  protected linearShapesProg: WebGLProgram | null = null;
  protected linearModelProg: WebGLProgram | null = null;
  protected emptyVao: WebGLVertexArrayObject | null = null;

  protected borderHdProg: WebGLProgram | null = null;

  dispose() {
    this.setRegionOutlines(null);
    for (const copy of [this.sceneCopy, this.keepCopy, this.overCopy]) if (copy) this.gl.deleteTexture(copy.tex);
    this.sceneCopy = this.keepCopy = this.overCopy = null;
    this.linearShapesProg = this.linearModelProg = null;
    this.sunMap?.dispose();
    this.sunMap = null;
    this.waterDepth?.dispose();
    this.waterDepth = null;
    this.waterMirror?.dispose();
    this.waterMirror = null;
    this.softDepth?.dispose();
    this.softDepth = null;
    if (this.groundDepthProg) this.gl.deleteProgram(this.groundDepthProg);
    this.groundDepthProg = null;
    this.replays.clear();
    this.batches.length = 0;
    this.textures = [];
    this.splatTextures.clear();
    this.weather.length = 0;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
