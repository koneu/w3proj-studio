// WebGL2 terrain: textured ground (Warcraft's corner-mask tile atlas), water,
// placed doodads/units as models, and point markers for objects without one.
// Cliff tiles get cliff models (see cliffs.ts); ramps stay sloped ground.

import { crispPixels, widenPixels } from "./crispline";
import type { DecodedImage } from "../../lib/image/index";
import { setFog, viewFog, type Fog } from "../../lib/model/fog";
import { createTexture } from "../../lib/model/gltexture";
import { rayBox, rayMesh, unionBox } from "./meshpick";
import { frustumPlanes, sphereInView, worldSphere } from "../../lib/model/frustum";
import { isFarView, keepPicture, PARTICLES_EVERY, pixelsPerUnit, POPCORN_EVERY, poseDue, poseEvery, sameGather, sameMatrix, sizeOnScreen, type GatherScene, type ViewSizes } from "./farview";
import { bounds, compile, INSTANCE_BYTES, mat4, flushBones, noSunTexture, poseCost, poseNodes, standClock, type Clock, type EdgeShade, type HeightMap, type InstanceRuns, type Mat4, type ModelGpu, type Vec3, type GroundShadow } from "../../lib/model/renderer";
import type { SceneLight } from "../../lib/model/dnclight";
import { classicGroundLight, groundFloor, groundLight, groundPow, hdLight, hdModelLight, setGroundLight, setTone, shadeWrap, type Tone } from "../../lib/model/tone";
import { setSunShadow, sunShadowFrame, SunShadowMap, viewRays, type SunShadow } from "../../lib/model/sunshadow";
import { pickPointLights, pointLightArrays, setPointLights, type PointLightArrays } from "../../lib/model/pointlights";
import { placedLights } from "./groundlights";
import { mirrorViewProj, ViewDepth } from "../../lib/model/viewdepth";
import { fitCanvas } from "../../lib/model/canvassize";
import { HD_MIRROR_FADE, HD_WATER_DEFAULTS, HD_WAVES, hdDepthExtra, hdReflectScale, hdSkyFlat, hdTintReflect, hdWaveLight, hdWaveShift, type HdWaterSettings } from "./hdwater";

/** How long a frame of what moves by itself (placed objects' animation, particles) stays up at least: about 30 a second,
 *  two frames of a 60 Hz display (33.3 ms) less the frame's own lateness (drawn a little after the display's beat, a
 *  bound of 33 waited three beats every so often: 25 a second). */
export const ANIM_FRAME_MS = 28;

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

import { particleDensity, ParticleInstance, ParticleRenderer, type SceneDepth, type SpriteItem } from "../../lib/model/particles";
import { PopcornInstance } from "../../lib/model/popcorn/instance";
import type { PopcornEffect } from "../../lib/model/popcorn/effect";
import { terrainScene } from "../../lib/model/popcorn/scene";
import { PopcornWeather } from "../../lib/model/popcorn/weather";
import { MOST_PARTICLES, placeWeather, viewBox, type WeatherBox, type WeatherEffect } from "../../lib/model/weather";
import { PHASES, phasesNamed } from "./animvariety";
import { campPaint, isCampUnit } from "./viewmodes";
import { cornerNormal, heightAt, pickGroundOn, mapEdgeTiles, playableEdgeTiles, rampLift, waterSurfaceAt, type Terrain } from "../../lib/terrain/w3e";
import { BORDER_ALPHA, BORDER_SPREAD, borderReach, borderShade, borderShadeRect, borderStretch, type BorderSpread } from "../../lib/terrain/area";
import { lensMatrix, lensPoint, levelAxes, rollMatrix, rollPoint, unlensPoint, unrollPoint, viewDepthRange, type ViewLens } from "../../lib/terrain/cameras";
import { zoomPivotRow } from "./wheelzoom";
import { gridLines, regionOutline, type RegionBox } from "./viewcmds";
import { BORDER_BAND_MARGIN, borderBandOf, screenBox, type BorderChunk } from "./borderband";
import { GROUND_FLOATS, TerrainMeshes, WATER_FLOATS, type CornerBox, type MeshChanges, type MeshInputs } from "./groundmesh";
import { CLIFF_FOOT, castsSunShadow, edgeMode, fixedRuns, GROUND_DEFAULT, hasSun, inWaterDepth, lightSlotOf, particlesAfterWater, placedParticles, rectHasWater, shapeLight, shapesSeeThrough, shapesTint, withGroup, type EffectSource, type FixedInstances, type Marker, type ObjectBatch, type ObjectInstance, type Ring } from "./batches";
export { CLIFF_FOOT, castsSunShadow, edgeMode, fixedRuns, GROUND_DEFAULT, GROUP_ORDER, hasSun, inWaterDepth, lightSlotOf, particlesAfterWater, placedParticles, rectHasWater, shapeLight, shapesSeeThrough, shapesTint, withGroup, type EffectSource, type FixedInstances, type Marker, type ObjectBatch, type ObjectInstance, type PickInfo, type Ring } from "./batches";
import { BORDER_HD_FS, COLOR_FS, COLOR_VS, GRID_FS, GRID_VS, GROUND_DEPTH_FS, GROUND_DEPTH_VS, GROUND_FS, GROUND_VS, LINEAR_MODEL_FS, LINEAR_OVERLAY_FS, LINEAR_SHAPES_FS, LINEAR_SHAPES_VS, OVERLAY_FS, OVERLAY_VS, SHAPE_FS, SHAPE_VS, SPLAT_FS, SPLAT_VS, WATER_FS, WATER_VS } from "./shaders";
import { hdWaterColor, hdWaterShallow, meanRedGreen, mirrorGroups, WATER_DEFAULT, waterLight, waterRamp, waterShadowDark, type WaterLook } from "./waterlook";

const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };


/** Texture unit of HD water's depth picture of the models (drawWaterDepth): past the water's others and every unit the
 *  model shader samples (MODEL_TEXTURE_UNITS). It stays bound there after the water is drawn, and the next frame's
 *  models are drawn into it: on the ground shadows' unit (6), as it was, WebGL refused every one of those draws (a
 *  feedback loop), the picture stayed empty and the water hid all of a model under it as it hides the bed (a footman
 *  on a 100 deep bed showed only its plume). */
export const WATER_DEPTH_UNIT = 10;
/** Texture units of HD water's mirror of the models standing in it and of its depth (drawWaterMirror): past the model
 *  shader's units too, for the same reason. */
export const WATER_MIRROR_UNIT = 11, WATER_MIRROR_DEPTH_UNIT = 12;
/** Texture unit of the picture HD water lies over (copyScene). */
const WATER_BED_UNIT = 7;
/** Texture unit of the normal map of HD water's waves (setWaterWave). */
const WATER_WAVE_UNIT = 8;
/** Texture unit of HD water's sky cube (setWaterCube). */
const WATER_CUBE_UNIT = 9;
/**
 * How far below the eye the sky model's middle lies, in its drawn radius: its horizon shows 11° below the eye's level.
 * The editor's game view (we-drive, HD, branch feat-hd-water-sky, 2026-12-02: Blizzard Sky over wt-L.w3x from 340,
 * the strip above the map's edge) shows the bright band of clouds over the sky texture's horizon there: 186, 222, 225
 * against Studio's 95, 126, 134 with the sky's middle at the eye (its upper clouds), 183, 212, 216 lowered by 0.2 of
 * the radius (0.4: its dark sea). The sky is drawn unlit (the HD skies' layers carry no Unshaded flag, but the editor's
 * is as bright as the texture).
 */
const SKY_DROP = 0.2;

/** How far above the water's surface a model's origin may be and still count as possibly under it (underWater). */
const WET_MARGIN = 16;

export { wetLevels } from "./groundmesh";

export { waterTile } from "./groundmesh";



const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** A copy of the picture so far in a texture (TerrainRenderer.copyPicture). */
interface PictureCopy { tex: WebGLTexture; width: number; height: number }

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

interface Mesh {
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


/** The sun's shadow map (HD): texels each way, how far above the ground in view a caster can stand and still be in
 *  it (flying units, tall trees and buildings), and how far from the eye (in camera distances) shadows are drawn. */
const SUN_MAP_SIZE = 2048, SUN_CASTER_HEIGHT = 800, SUN_REACH = 4;
/** Most placed models whose PopcornFX effects run in one frame. */
const MOST_POPCORN = 48;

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
/** How solid a placement preview is drawn, and the part of it in the ground or behind something. */
const PREVIEW_ALPHA = 0.75, PREVIEW_HIDDEN_ALPHA = 0.2;

export { BLIGHT_TEXTURE } from "./groundmesh";

/** A weather's emitter doesn't animate: it has one still node. */
const WEATHER_CLOCK = { frame: 0, seqStart: 0, seqEnd: 0, time: 0 };
const WEATHER_NODES = [new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])];

/** The View toggles' picture. `top`: the part drawn after the water at the border (alpha over). `linear`: `tex` itself is
 *  drawn after the water too, blended in linear light over what is there (LINEAR_OVERLAY_FS). */
interface ViewLayer { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture; top?: WebGLTexture; under?: WebGLTexture; linear?: boolean }

/** The y (the view's height 2, up positive) of the point a camera's roll turns the picture about: the camera target's, at zoomPivotRow of a view `cssHeight` high. */
const rollPivotY = (cssHeight: number): number => {
  const h = Math.max(1, cssHeight);
  return 1 - (2 * zoomPivotRow(h)) / h;
};

export class TerrainRenderer {
  readonly gl: WebGL2RenderingContext;
  // Made by makeGpu (from the constructor, and again in contextRestored).
  private groundProg!: WebGLProgram;
  private colorProg!: WebGLProgram;
  private shapeProg!: WebGLProgram;
  /** The ground's and the water's vertex data by chunk of tiles (groundmesh.ts): an edit makes again only the chunks
   *  it touched (terrainChanged, setCliffTiles). */
  private readonly meshes: TerrainMeshes;
  /** Per chunk, its ground's and its water's vertex array (null until it has any). */
  private groundVaos: (WebGLVertexArrayObject | null)[] = [];
  private waterVaos: (Mesh | null)[] = [];
  /** The quads' triangles (0 1 2, 0 2 3 per four vertices), as many as a chunk can hold, shared by every ground chunk. */
  private quadIndex!: WebGLBuffer;
  /** The ground's draws in order: by texture (rising), then by chunk; index offsets in bytes. */
  private ranges: { texture: number; vao: WebGLVertexArrayObject; offset: number; count: number; sphere: readonly number[] }[] = [];
  /** Each ground chunk's bounding sphere (made when its vertices are uploaded), for the frustum test. */
  private groundSpheres: ([number, number, number, number] | null)[] = [];
  private textures: ({ tex: WebGLTexture; extended: boolean } | null)[];
  private placeholder!: WebGLTexture;
  /** The water's triangles, all chunks together, and the chunks to draw. */
  private water: { count: number; chunks: Mesh[] } = { count: 0, chunks: [] };
  private waterProg!: WebGLProgram;
  /** The tileset's water (see setWaterLook); the default ramp until then. */
  private waterLook: WaterLook = WATER_DEFAULT;
  /** Water frame shown by the last render (the view redraws when it changes). */
  private waterFrameShown = -1;
  /** HD water's waves: the game's water normal map and its mean red and green (meanRedGreen); null until it's read
   *  (and where the game has none): flat water. */
  private waterWave: { tex: WebGLTexture; mean: [number, number] } | null = null;
  /** HD water's sky cube (setWaterCube); null until it's read and where the game has none. */
  private waterCube: WebGLTexture | null = null;
  /** A black cube bound in place of waterCube when there is none (a sampler always has a texture). */
  private waterCubeBlank!: WebGLTexture;
  /** When the water was last drawn (performance.now): HD's waves have drifted on since (animating). */
  private waterWaveShown = 0;
  /** White texture for untextured water. */
  private waterWhite!: WebGLTexture;
  /** The map's water tint as stored (b, g, r, a in 0–255; see waterRamp) when tinting is on; null: none. */
  waterTint: number[] | null = null;
  /** The map's HD water settings (war3map.w3i's `water`: the reflection's strength, hdwater.ts). */
  hdWater: HdWaterSettings = HD_WATER_DEFAULTS;
  private splatProg!: WebGLProgram;
  /** Splat meshes by texture path and blend mode. */
  private splats: { texture: string; blend: number; color: number[]; vao: WebGLVertexArrayObject; count: number }[] = [];
  private splatTextures = new Map<string, WebGLTexture>();
  /** View > Shadows: the ground's shadow map (setShadowMap) and the units' shadow textures (setUnitShadows). */
  showShadows = true;
  /** How shadows are drawn (see viewshadows.ts SHADOW_LOOK): how much of the ground's picture a cell in full baked
   *  shadow and in an object's shadow image takes away, how much a unit's shadow texture at full alpha does, and
   *  how far (world units, east and north) the objects' shadow images lie from their cells. */
  shadowLook: { baked: number; stamp: number; unit: number; stampShift: [number, number] } = { baked: 0, stamp: 0, unit: 0, stampShift: [0, 0] };
  private shadowMap: WebGLTexture | null = null;
  /** No shadow anywhere: what the ground samples without a shadow map. */
  private noShadow!: WebGLTexture;
  private unitShadows: { texture: string; wet: boolean; vao: WebGLVertexArrayObject; count: number }[] = [];
  /** HD: the sun's shadow map of the models (sunshadow.ts), made on first use. */
  private sunMap: SunShadowMap | null = null;
  /** The last frame's: whether it cast the models' real shadows (HD, the map's lighting on, View > Shadows), how big a
   *  texel of the shadow map was on the ground, and how many instances cast into it. For tests and measuring. */
  readonly sunShadowState = { drawn: false, texel: 0, casters: 0 };
  /** The ground's lowest and highest point (water included), for fitting the shadow map; null: worked out again. */
  private heightRange: [number, number] | null = null;
  private overlayProg: WebGLProgram | null = null;
  private overlay: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture } | null = null;
  /** The dark over the map's border: its own layer, as tools use the overlay. */
  private border: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer; tex: WebGLTexture } | null = null;
  showBorder = true;
  /** What the View toggles show over the ground (Height Map, Pathing - Naval, Camera Objects), one texture; tools keep `overlay`. */
  private viewLayer: ViewLayer | null = null;
  private held: { viewLayer: ViewLayer | null } | null = null;
  /** Grid lines every this many world units (0: none). */
  gridStep = 0;
  private gridProg: WebGLProgram | null = null;
  private gridMesh: { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } | null = null;
  /** The map's fog, and whether it's shown. */
  fog: Fog | null = null;
  showFog = true;
  /** A sky model drawn around the camera, and the radius it reaches at scale 1. */
  sky: { gpu: ModelGpu; radius: number } | null = null;
  showSky = true;
  private markers = new Map<string, Mesh>();
  /** Named sets of solid editor marks (the Camera Objects layer's cameras): coloured triangles, see setShapes. */
  private shapes = new Map<string, Mesh>();
  private selection: Mesh[] = [];
  showWater = true;
  /** The map's day/night lighting at the chosen hour: terrain (ground, cliffs) and
   *  units (doodads too: lightSlotOf); null: a neutral default light. */
  terrainLight: SceneLight | null = null;
  unitLight: SceneLight | null = null;
  /** How lit colours become pixels: the graphics mode's (tone.ts). */
  tone: Tone = 2;

  /** A map light as it's drawn: in HD the editor's response to it (hdLight). */
  private drawnLight(l: SceneLight | null): SceneLight | null {
    return l && this.tone === 2 ? hdLight(l) : l;
  }
  /** A map light as the HD models take it (hdModelLight): what isn't part of the ground. */
  private modelLight(l: SceneLight | null): SceneLight | null {
    return l && this.tone === 2 ? hdModelLight(l) : l;
  }

  /** The light on a flat surface (normal straight up: water, building marks), shaded as the ground is
   *  (shadeWrap); without the map's lighting the even light, 1. `sun` is already drawnLight's; `lit` how much of the
   *  sun gets there (0: in the real shadows' full shadow, see tone.ts sunLight). */
  private flatLight(sun: SceneLight | null, lit = 1): number[] {
    if (!sun) return [1, 1, 1];
    const wrap = shadeWrap(this.tone, sun), floor = groundFloor(this.tone, sun);
    return [0, 1, 2].map((k) => groundLight(sun.ambient[k], sun.diffuse[k], [0, 0, 1], sun.dir, wrap, sun.fill ?? 0, lit, floor, groundPow(this.tone), this.tone === 2));
  }
  /** Particle effects (fires, glows, …) of placed objects. */
  showEffects = true;
  /** How many particles placed objects emit: terrain.particles.detail ("low", "medium", "high"; placedParticles). */
  particleDetail: unknown = "medium";
  /** Info Display's tint: the units placed with the target acquisition "camp" (-2) are drawn in CAMP_TINT (viewmodes.ts). */
  campTint = false;
  private particleRenderer: ParticleRenderer | null = null;
  /** Particles per placed object (new instances after a rebuild start fresh). */
  private particleStates = new WeakMap<ObjectInstance, ParticleInstance>();
  /** The last frame's PopcornFX effects: placed models whose emitters ran, and the quads drawn for them. */
  popcornDrawn = { instances: 0, quads: 0 };
  /** The PopcornFX emitters of placed Reforged models, running. */
  private popcornStates = new WeakMap<ObjectInstance, PopcornInstance>();
  /** What their particles collide with (`scene.intersect`): the ground and the water over it. */
  private readonly popcornScene = terrainScene(() => this.terrain);
  private lastParticleTime = -1;
  /** The time step of this frame's particles (seconds), for the pass drawn after the water. */
  private particleDt = 0;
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
  private ringSets = new Map<string, Mesh[]>();
  /** The wireframe of View > Terrain > Wireframe, made when first drawn and again after the ground changed. */
  private terrainWire: Mesh | null = null;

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
  ghosts: NonNullable<TerrainRenderer["ghost"]>[] = [];
  /** Several at once, for what a tool's brush would place (Scatter). */
  toolGhosts: NonNullable<TerrainRenderer["ghost"]>[] = [];
  /** Every preview drawn now. */
  private previews(): NonNullable<TerrainRenderer["ghost"]>[] {
    return [...(this.ghost ? [this.ghost] : []), ...this.ghosts, ...this.toolGhosts];
  }
  /** The previews' world matrices, one buffer for all of them (a brush previews hundreds of one model). */
  private previewBuffer: { buffer: WebGLBuffer | null; bytes: number } | null = null;
  /** The previews by model and by whether they fit, each lot's instances in runs of one player colour. */
  private gatherPreviews(previews: NonNullable<TerrainRenderer["ghost"]>[]): { gpu: ModelGpu; ok: boolean; list: InstanceRuns }[] {
    const gl = this.gl, lots = new Map<ModelGpu, [NonNullable<TerrainRenderer["ghost"]>[], NonNullable<TerrainRenderer["ghost"]>[]]>();
    for (const g of previews) {
      let lot = lots.get(g.gpu);
      if (!lot) lots.set(g.gpu, (lot = [[], []]));
      lot[g.ok ? 0 : 1].push(g);
    }
    const entry = (this.previewBuffer ??= { buffer: gl.createBuffer(), bytes: 0 });
    const data = new Float32Array(previews.length * 16), out: { gpu: ModelGpu; ok: boolean; list: InstanceRuns }[] = [];
    let at = 0;
    for (const [gpu, lot] of lots) {
      for (const [i, some] of lot.entries()) {
        if (!some.length) continue;
        const runs: InstanceRuns["runs"] = [];
        for (const g of [...some].sort((a, b) => a.team - b.team)) {
          data.set(g.world, at * 16);
          const last = runs[runs.length - 1];
          if (last && last.team === g.team) last.count++;
          else runs.push({ team: g.team, first: at, count: 1 });
          at++;
        }
        out.push({ gpu, ok: i === 0, list: { buffer: entry.buffer, runs } });
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    if (entry.bytes < data.byteLength) {
      entry.bytes = Math.max(data.byteLength, 16 * INSTANCE_BYTES, entry.bytes * 2);
      gl.bufferData(gl.ARRAY_BUFFER, entry.bytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    return out;
  }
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
  private fixedBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The last frame's fixed instances (the ground's foliage): batches drawn, instances in view. */
  readonly fixedDrawn = { batches: 0, instances: 0 };

  /** A batch's fixed instances in view (all without `planes`), from its buffer, uploaded on first use. */
  private gatherFixed(b: ObjectBatch, fixed: FixedInstances, planes: Float32Array | null): InstanceRuns {
    const gl = this.gl;
    let entry = this.fixedBuffers.get(b);
    if (!entry) {
      entry = { buffer: gl.createBuffer(), bytes: fixed.data.byteLength };
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, fixed.data, gl.STATIC_DRAW);
      this.fixedBuffers.set(b, entry);
    }
    return { buffer: entry.buffer, runs: fixedRuns(fixed.chunks, (s) => !planes || sphereInView(planes, s)) };
  }

  /** The models and effects this draws or holds now (batches, sky, ghosts): what a loader must not delete. */
  inUse(): { gpus: ModelGpu[]; effects: (EffectSource | undefined)[] } {
    return {
      gpus: [...this.batches.map((b) => b.gpu), ...(this.sky ? [this.sky.gpu] : []), ...this.previews().map((g) => g.gpu)],
      effects: this.batches.map((b) => b.effects),
    };
  }

  /** Per batch, a GPU buffer of the world matrices of its instances in view, filled at each frame. */
  private instanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  private campBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances that cast into the sun's shadow map (in view of the sun, not of the camera). */
  private sunInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** The same for the instances in view that may show through HD water (underWater), drawn into `waterDepth`. */
  private wetInstanceBuffers = new Map<ObjectBatch, { buffer: WebGLBuffer | null; bytes: number }>();
  /** HD: the depth picture of the models under water (viewdepth.ts), made on first use. */
  private waterDepth: ViewDepth | null = null;
  /** HD: the mirror of the models standing in water (drawWaterMirror), made on first use. */
  private waterMirror: ViewDepth | null = null;
  /** Depth picture of opaque ground and models for soft PopcornFX particles, made on first use. */
  private softDepth: ViewDepth | null = null;
  private groundDepthProg: WebGLProgram | null = null;
  /** The last frame's: whether HD water read the depth picture of models under it, how many were in it, and how many
   *  models its mirror held (drawWaterMirror). */
  readonly waterDepthState = { drawn: false, models: 0, mirrored: 0 };
  /** Room to gather a batch's matrices before they're uploaded. */
  private instanceData = new Float32Array(16 * 1024);

  /** Fills a batch's instance buffer with its instances in view (all of them without `planes`), in runs
   *  of one player colour, and says what's where. */
  private gatherInstances(b: ObjectBatch, planes: Float32Array | null, store = this.instanceBuffers,
    opts: { from?: readonly ObjectInstance[]; wet?: ObjectInstance[]; sizes?: ViewSizes; lift?: readonly [number, number] } = {}): InstanceRuns {
    const gl = this.gl;
    const byTeam = new Map<number, ObjectInstance[]>();
    let n = 0;
    // `from`: these instead of the batch's; `wet`: collects those in view that stand in the water (underWater);
    // `sizes`: notes the model's largest instance in view, in pixels (ViewSizes).
    // `lift`: the lowest and highest height the model is lifted by (the ground's, for one that follows it).
    const { from = b.instances, wet, sizes, lift } = opts;
    const widened = [0, 0, 0, 0];
    let px = sizes ? sizes.px.get(b.gpu) ?? 0 : 0;
    for (const inst of from) {
      if (inst.follows) {
        inst.world = mat4.mul(inst.follows.owner.world, inst.follows.local);
        if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
      }
      if (planes && inst.sphere) {
        let sphere: readonly number[] = inst.sphere;
        if (lift) {
          widened[0] = sphere[0]; widened[1] = sphere[1]; widened[2] = sphere[2] + (lift[0] + lift[1]) / 2; widened[3] = sphere[3] + (lift[1] - lift[0]) / 2;
          sphere = widened;
        }
        if (!sphereInView(planes, sphere)) continue;
      }
      if (wet && this.underWater(inst.world)) wet.push(inst);
      if (sizes) px = Math.max(px, sizeOnScreen(inst.sphere, sizes));
      let list = byTeam.get(inst.team);
      if (!list) byTeam.set(inst.team, (list = []));
      list.push(inst);
      n++;
    }
    if (sizes && n) sizes.px.set(b.gpu, px);
    const runs: InstanceRuns["runs"] = [];
    let entry = store.get(b);
    if (!entry) store.set(b, (entry = { buffer: gl.createBuffer(), bytes: 0 }));
    if (!n) return { buffer: entry.buffer, runs };
    if (this.instanceData.length < n * 16) this.instanceData = new Float32Array(Math.max(n * 16, this.instanceData.length * 2));
    const data = this.instanceData;
    let at = 0;
    for (const [team, list] of byTeam) {
      runs.push({ team, first: at, count: list.length });
      for (const inst of list) {
        data.set(inst.world, at * 16);
        // The phase rides in the world matrix's element that a placement leaves 0 (lib/model INSTANCE_BYTES).
        data[at * 16 + 3] = inst.phase ?? 0;
        at++;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    if (entry.bytes < n * INSTANCE_BYTES) {
      entry.bytes = Math.max(n, 16, (entry.bytes / INSTANCE_BYTES) * 2) * INSTANCE_BYTES;
      gl.bufferData(gl.ARRAY_BUFFER, entry.bytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 16);
    return { buffer: entry.buffer, runs };
  }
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
  private heightMap!: HeightMap;
  /** Tiles covered by cliff models and the cliff ground rim, kept for rebuilds. */
  private cliffTiles = new Set<number>();
  private groundOverrides = new Map<number, number>();
  /** Brush outline under the pointer (editing tools). */
  private brush: Mesh | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly terrain: Terrain, partial: Parameters<TerrainRenderer["setPartial"]>[0] = null) {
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

  private uniformLookup = new WeakMap<WebGLProgram, (name: string) => WebGLUniformLocation | null>();

  /** Resolves uniform locations once per WebGLProgram; a new program after context restore gets a fresh entry. */
  private uniforms(prog: WebGLProgram): (name: string) => WebGLUniformLocation | null {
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
  private makeGpu() {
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
  private replays = new Map<string, () => void>();
  /** The weather's textures as given (setWeatherTexture, setWeatherPicture), for contextRestored. */
  private weatherImages = new WeakMap<TerrainRenderer["weather"][number], DecodedImage>();
  private weatherPictures = new WeakMap<TerrainRenderer["weather"][number], Map<string, DecodedImage>>();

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

  private corner(x: number, y: number) {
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
  private partial: { hidden: Uint8Array; halo: Uint8Array; locked: { index: number; corner: Terrain["corners"][number] }[] } | null = null;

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
  private meshInputs(): MeshInputs {
    return {
      skip: this.cliffTiles, overrides: this.groundOverrides, hidden: this.partial?.hidden ?? null, halo: this.partial?.halo ?? null,
      showBlight: this.showBlight, edge: () => this.edgeTiles(),
    };
  }

  /** Uploads the chunks a build or an update made again, and lists the ground's draws anew. */
  private uploadMeshes(changes: Pick<MeshChanges, "ground" | "water">) {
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
      const draws: TerrainRenderer["ranges"] = [];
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
  private makeQuadIndex(): WebGLBuffer {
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
  private groundHeightData(x0 = 0, y0 = 0, x1 = this.terrain.width - 1, y1 = this.terrain.height - 1): Float32Array {
    const t = this.terrain, w = x1 - x0 + 1, out = new Float32Array(w * (y1 - y0 + 1) * 4);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const c = t.corners[y * t.width + x], n = cornerNormal(t, x, y);
      const k = ((y - y0) * w + x - x0) * 4;
      out[k] = c.height - (c.layer - 2) * 128;
      out[k + 1] = n[0]; out[k + 2] = n[1]; out[k + 3] = n[2];
    }
    return out;
  }

  private buildHeightMap(): HeightMap {
    const t = this.terrain, gl = this.gl;
    const data = this.groundHeightData();
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, t.width, t.height, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return { texture, x: t.offsetX, y: t.offsetY, width: t.width, height: t.height };
  }

  private colorMesh(data: number[], reuse?: Mesh): Mesh {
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

  /** Whether a placed model stands in the water near it, so that parts of it may show through: its origin (where it's
   *  drawn: a swimming unit's or a ship's on the surface, a unit wading through a ford on the bed) at most a little
   *  above the surface. Trees and buildings on the shore stand above it; flying units fly above it. */
  private underWater(world: Mat4): boolean {
    const t = this.terrain, tx = Math.floor((world[12] - t.offsetX) / 128), ty = Math.floor((world[13] - t.offsetY) / 128);
    if (tx < 0 || ty < 0 || tx >= t.width - 1 || ty >= t.height - 1) return false;
    return world[14] < this.meshes.wet[ty * (t.width - 1) + tx] + WET_MARGIN;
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
  private drapeQuad(data: number[], x0: number, y0: number, w: number, h: number, onWater = false) {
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

  private drapedVao(data: number[]): WebGLVertexArrayObject {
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

  /** The units' shadows over the ground (`wet` false) or over the water's surface (true): the picture under them
   *  darkened by the texture's alpha. */
  private drawUnitShadows(wet: boolean, viewProj: Float32Array, fog: Fog | null, noSun: WebGLTexture) {
    const gl = this.gl, list = this.unitShadows.filter((s) => s.wet === wet);
    if (!list.length) return;
    const splatU = this.uniforms(this.splatProg);
    gl.useProgram(this.splatProg);
    setSunShadow(gl, splatU, null, noSun);
    setFog(gl, splatU, fog);
    gl.uniformMatrix4fv(splatU("uViewProj"), false, viewProj);
    gl.uniform1i(splatU("uTex"), 0);
    setTone(gl, splatU, this.tone);
    gl.uniform4f(splatU("uColor"), 0, 0, 0, this.shadowLook.unit);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    for (const s of list) {
      const tex = this.splatTextures.get(s.texture.toLowerCase());
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindVertexArray(s.vao);
      gl.drawArrays(gl.TRIANGLES, 0, s.count);
    }
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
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

  /** The water animation frame for now. */
  private waterFrame(): number {
    const n = this.waterLook.frames.length;
    return n > 1 ? Math.floor((performance.now() / 1000) * this.waterLook.rate) % n : 0;
  }

  /** View > Terrain > Wireframe: every tile's edges and one diagonal, green, as the World Editor draws it. */
  private buildTerrainWire(): Mesh {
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
    const { hiddenGroups, showWater, showEffects, overlay, showBorder, showFog, showSky, showWeather, viewLayer, gridStep, groundLook, showEditorOnly, ringSets } = this;
    // The view layer is put aside, not dropped: a layer set while this lasts goes there, and is what comes back.
    this.held = { viewLayer };
    this.groundLook = "textured";
    this.showEditorOnly = true;
    this.ringSets = new Map();
    this.hiddenGroups = new Set(hide.groups);
    this.showWater = !hide.water;
    this.showEffects = true;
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
      Object.assign(this, { hiddenGroups, showWater, showEffects, overlay, showBorder, showFog, showSky, showWeather, viewLayer: held?.viewLayer ?? null, gridStep, groundLook, showEditorOnly, ringSets });
    };
  }

  /** Shows an RGBA texture over the ground (`width` × `height` texels, rows from
   *  the south, covering the whole map); null removes it. Re-calling with the
   *  same size only re-uploads the pixels. */
  setGroundOverlay(rgba: Uint8Array | null, width = 0, height = 0) {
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
    this.uploadOverlay(this.overlay.tex, rgba, width, height);
  }

  /** The View toggles' picture (one texel per pathing cell, rows from the south); null removes it. */
  setViewLayer(rgba: Uint8Array | null, width = 0, height = 0, top: Uint8Array | null = null, linear = false, under: Uint8Array | null = null) {
    this.replay("viewLayer", rgba && (() => this.setViewLayer(rgba, width, height, top, linear, under)));
    const gl = this.gl;
    // While showEverything lasts the layer lives in `held`; the picture taken doesn't show it.
    const slot = this.held ?? (this as unknown as NonNullable<TerrainRenderer["held"]>);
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
  private complements: number[] | null = null;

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
  private borderChunks: BorderChunk[] = [];
  /** The marks the border's shade was made from. */
  private borderMarks: Uint8Array | null = null;
  /** How far in it reaches (area.ts BORDER_SPREAD, by the graphics mode it was made in): made again when that changes. */
  private borderSpread: BorderSpread = BORDER_SPREAD.hd;
  /** The playable rectangle round them, for HD water's dark edge (playRect). */
  private playRect: [number, number, number, number] = [0, 0, 0, 0];

  /** Where the border's texture lies in the world (x, y, width, height): its texels on the pathing cells' corners or
   *  middles, as it was made (area.ts borderShadeRect). */
  private borderRect(): [number, number, number, number] {
    return borderShadeRect(this.terrain, this.borderSpread);
  }

  /** The border's shade for the placed models (EdgeShade: cliffs, doodads, specials, units, items, start locations,
   *  the shore's waves), from the ground's own texture, so what's shaded as the ground fades out over the same first
   *  playable cell; each batch takes it as edgeMode says. Null when the ground's shade isn't drawn (Boundary off, or
   *  no textured ground). */
  private edgeShade(textured: boolean): EdgeShade | null {
    if (!textured || !this.showBorder || !this.border) return null;
    // Four texels a tile (borderShade: one per pathing cell's corner or middle; the one at 4 t + 2 lies in tile t).
    return { texture: this.border.tex, rect: this.borderRect(), tiles: [this.terrain.offsetX, this.terrain.offsetY, 128, 4], mode: "pixel", reach: borderReach(this.terrain, this.borderSpread), stretch: borderStretch(this.terrain, this.borderSpread), knee: this.borderKnee() };
  }

  /** The full shade's alpha for HD's fade knee (area.ts hdBorderKnee), 0 where the shade made has none. */
  private borderKnee(): number {
    return this.borderSpread.knee ? BORDER_ALPHA / 255 : 0;
  }

  /** Whether the ground's shader draws the border's shade (SD with the shade shown: GROUND_FS, so an object's shadow
   *  image past the edge can lighten it as the World Editor's does), rather than the overlay after it. */
  private borderInGround(textured: boolean): boolean {
    return textured && this.showBorder && !!this.border && this.tone !== 2;
  }

  /** The overlay program, compiled the first time; null once the context is gone (the editor closed
   *  while a file was still being read for a layer): a shader can't compile then, and nothing is drawn anyway. */
  private overlayProgram(): WebGLProgram | null {
    if (this.gl.isContextLost()) return null;
    return (this.overlayProg ??= compile(this.gl, OVERLAY_VS, OVERLAY_FS));
  }

  /** `smooth`: drawn blended between the texels (the border's shade), else a texel's square each. */
  private uploadOverlay(tex: WebGLTexture, rgba: Uint8Array, width: number, height: number, smooth = false) {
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
  private vaoBuffers = new Map<WebGLVertexArrayObject, WebGLBuffer[]>();
  private buf(vao: WebGLVertexArrayObject): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    const list = this.vaoBuffers.get(vao);
    if (list) list.push(b); else this.vaoBuffers.set(vao, [b]);
    return b;
  }
  private freeVao(vao: WebGLVertexArrayObject) {
    for (const b of this.vaoBuffers.get(vao) ?? []) this.gl.deleteBuffer(b);
    this.vaoBuffers.delete(vao);
    this.gl.deleteVertexArray(vao);
  }

  /** Corner positions for the overlay meshes, a little above the ground: made once, then kept up to date by
   *  terrainChanged (placeOverlayCorners). */
  private overlayPositions(): Float32Array {
    const t = this.terrain;
    if (this.overlayPos) return this.overlayPos;
    const pos = this.overlayPos = new Float32Array(t.width * t.height * 3);
    this.placeOverlayCorners(pos, 0, 0, t.width - 1, t.height - 1);
    return pos;
  }
  private overlayPos: Float32Array | null = null;

  /** Puts the overlay positions of the corners x0..x1, y0..y1 where the ground is now. */
  private placeOverlayCorners(pos: Float32Array, x0: number, y0: number, x1: number, y1: number) {
    const t = this.terrain;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = (y * t.width + x) * 3;
      pos[o] = t.offsetX + x * 128; pos[o + 1] = t.offsetY + y * 128; pos[o + 2] = this.corner(x, y).height + rampLift(t, x, y) + 2;
    }
  }

  /** The ground changed height: the same mesh, new positions (`data` from byte `offset` on). */
  private reshapeOverlay(pos: WebGLBuffer, offset: number, data: Float32Array) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferSubData(gl.ARRAY_BUFFER, offset, data);
  }

  /** The overlays' one position buffer and one full-map index buffer, shared by every overlay's vertex array (the
   *  view layer, the grid, the tools' layer, the border's positions): each had its own 8 MB copy on a 480×480 map.
   *  Made when the first is wanted; the vertex arrays don't own them (vaoBuffers), so dropping one frees neither. */
  private sharedOverlay: { pos: WebGLBuffer; idx: WebGLBuffer; count: number } | null = null;
  private overlayShared() {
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
  private overlayMesh(prog = this.overlayProg!, band?: Uint32Array): { vao: WebGLVertexArrayObject; count: number; pos: WebGLBuffer } {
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

  /** Camera position. */
  eye(): Vec3 {
    return [
      this.target[0] + this.distance * Math.cos(this.pitch) * Math.cos(this.yaw),
      this.target[1] + this.distance * Math.cos(this.pitch) * Math.sin(this.yaw),
      this.target[2] + this.distance * Math.sin(this.pitch),
    ];
  }

  /** World-space ray through a canvas point (CSS pixels). Matches render()'s camera. */
  ray(px: number, py: number): { origin: Vec3; dir: Vec3 } {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const eye = this.eye();
    const f = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
    const { right: r, up: u } = levelAxes(f);
    // A rolled picture is the level one turned (rollPoint): the point of the level picture that is here.
    const [lx, ly] = unlensPoint((px / w) * 2 - 1, 1 - (py / h) * 2, this.lens);
    const [x, y] = unrollPoint(lx, ly, this.roll, w / h, rollPivotY(this.canvas.clientHeight));
    const t = Math.tan(this.fov / 2), nx = x * t * (w / h), ny = y * t;
    return { origin: eye, dir: norm([f[0] + r[0] * nx + u[0] * ny, f[1] + r[1] * nx + u[1] * ny, f[2] + r[2] * nx + u[2] * ny]) };
  }

  /** Ground height (layers and ramps included) at a world point, bilinear between corners. */
  groundHeight(x: number, y: number): number {
    return heightAt(this.terrain, x, y);
  }

  /** The nearest placed object a ray hits. With `radiusOf`, objects are
   *  upright cylinders of that radius (their footprint) standing at their
   *  position up to the top of the model (a doodad or destructable with a model: its bounding box); otherwise the model's bounding sphere.
   *  `extra` are objects drawn without a model of their own (the stand-ins of
   *  objects shown as markers), picked the same way; a hidden group's are left out too. */
  pickObject(ray: { origin: Vec3; dir: Vec3 }, radiusOf?: (inst: ObjectInstance) => number | undefined,
    extra: readonly { group: string; inst: ObjectInstance }[] = []): ObjectInstance | null {
    const { origin: o, dir: d } = ray;
    let best: ObjectInstance | null = null, bestT = Infinity;
    const sources = [...this.batches.map((b) => ({ group: b.group, instances: b.instances, editorOnly: b.editorOnly, box: b.gpu?.model ? bounds(b.gpu.model) : undefined, geosets: b.gpu?.model?.geosets, gpu: b.gpu as ModelGpu | undefined })),
      ...extra.map((s) => ({ group: s.group, instances: [s.inst], editorOnly: s.inst.pick?.id === "sloc", box: undefined, geosets: undefined, gpu: undefined }))];
    for (const b of sources) {
      // By the toggles alone: what's left out otherwise (the shoreline) has nothing to pick. Nor have the start
      // locations in game view.
      if (this.hiddenGroups.has(b.group) || (b.editorOnly && !this.showEditorOnly)) continue;
      for (const inst of b.instances) {
        // A doodad's click helper picks its doodad, by the helper's own sphere.
        const target = inst.follows?.owner ?? inst, pick = target.pick;
        if (!pick || !inst.sphere) continue;
        const [cx, cy, cz, sr] = inst.sphere;
        const r = inst.follows ? undefined : radiusOf?.(inst);
        let t = Infinity;
        // A doodad or destructable is picked by its model (the World Editor, doodad-pick-we), when the ray is near it
        // at all (the model's box is inside its bounding sphere); its footprint's cylinder (below) picks it too, so
        // that a model of next to no triangles under the click (a rune's ring) can still be hit at its foot.
        const meshed = !inst.follows && !!b.box && (pick.kind === "w3d" || pick.kind === "w3b");
        if (meshed) {
          const ox = o[0] - cx, oy = o[1] - cy, oz = o[2] - cz;
          const p = ox * d[0] + oy * d[1] + oz * d[2], q = ox * ox + oy * oy + oz * oz - sr * sr;
          if (p * p - q >= 0) {
            // Where the model is drawn: an animated one (a swaying tree) by its vertices in the pose of the instance's
            // phase, in the box of those and the standing pose's; one its pose doesn't move by the model's own.
            const posed = typeof b.gpu?.posedMesh === "function" ? b.gpu.posedMesh(inst.phase ?? 0) : null;
            const box = posed?.box ? unionBox(b.box!, posed.box) : b.box!, geosets = posed?.geosets ?? b.geosets;
            if (rayBox(box, inst.world, o, d) < Infinity) t = geosets?.some((g) => g.lod === 0 && g.faces.length >= 3) ? rayMesh(geosets, inst.world, o, d) : rayBox(box, inst.world, o, d);
          }
        }
        if (r === undefined) {
          if (!meshed) {
            const ox = o[0] - cx, oy = o[1] - cy, oz = o[2] - cz;
            const p = ox * d[0] + oy * d[1] + oz * d[2], q = ox * ox + oy * oy + oz * oz - sr * sr;
            const disc = p * p - q;
            if (disc >= 0) t = -p - Math.sqrt(disc);
          }
        } else {
          const [px, py, pz] = pick.placed.position;
          const bottom = pz - 16, top = Math.max(pz + 32, cz + sr * 0.8);
          // Side of the cylinder (the xy circle), then its top cap.
          const ox = o[0] - px, oy = o[1] - py;
          const a = d[0] * d[0] + d[1] * d[1], bq = ox * d[0] + oy * d[1], c = ox * ox + oy * oy - r * r;
          const disc = bq * bq - a * c;
          if (a > 1e-9 && disc >= 0) {
            const t0 = (-bq - Math.sqrt(disc)) / a, t1 = (-bq + Math.sqrt(disc)) / a;
            for (const tt of [t0, t1]) {
              const z = o[2] + d[2] * tt;
              if (tt > 0 && z >= bottom && z <= top) { t = Math.min(t, tt); break; }
            }
          }
          if (Math.abs(d[2]) > 1e-9) {
            const tc = (top - o[2]) / d[2];
            const hx = o[0] + d[0] * tc - px, hy = o[1] + d[1] * tc - py;
            if (tc > 0 && hx * hx + hy * hy <= r * r) t = Math.min(t, tc);
          }
        }
        if (t > 0 && t < bestT) { bestT = t; best = target; }
      }
    }
    return best;
  }

  /** Where a ray meets the ground, or null if it misses the map. */
  pickGround(ray: { origin: Vec3; dir: Vec3 }): Vec3 | null {
    return pickGroundOn(this.terrain, ray, this.distance * 10);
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

  /** Canvas point (CSS pixels) of a world point, or null behind the camera. Inverse of ray(). */
  project(p: Vec3): [number, number] | null {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const eye = this.eye();
    const f = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
    const { right: r, up: u } = levelAxes(f);
    const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    if (z <= 0) return null;
    const t = Math.tan(this.fov / 2);
    const [rx, ry] = rollPoint((d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / z / (t * (w / h)), (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / z / t, this.roll, w / h, rollPivotY(this.canvas.clientHeight));
    const [nx, ny] = lensPoint(rx, ry, this.lens);
    return [((nx + 1) / 2) * w, ((1 - ny) / 2) * h];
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
  private regionOutlines: Mesh | null = null;

  /** The ground's shadows as the ground and what is part of it are drawn with them. */
  private groundShadow(standIns: boolean): GroundShadow {
    const shadowMap = this.showShadows ? this.shadowMap : null;
    const width = (this.terrain.width - 1) * 128, height = (this.terrain.height - 1) * 128, look = this.shadowLook;
    return {
      texture: shadowMap ?? this.noShadow,
      rect: [this.terrain.offsetX, this.terrain.offsetY, width, height],
      shift: [look.stampShift[0] / width, look.stampShift[1] / height],
      // The real shadows take the objects' shadow images' place (they stand in for them without a shadow map).
      dark: [shadowMap ? look.baked : 0, shadowMap && standIns ? look.stamp : 0],
    };
  }

  /** The brush outline (editing tools); null hides it. */
  setBrush(b: Ring | null) {
    this.replay("brush", b && (() => this.setBrush(b)));
    const old = this.brush;
    this.brush = b ? this.ring(b, 64, old ?? undefined) : null;
    if (old && old.vao !== this.brush?.vao) this.freeVao(old.vao);
  }

  /** Keeps `again` as what contextRestored makes again under `key`; null takes the entry out. */
  private replay(key: string, again: (() => void) | null) {
    if (again) this.replays.set(key, again); else this.replays.delete(key);
  }

  private ring(r: Ring, segments = 64, reuse?: Mesh): Mesh {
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
  private animate = true;
  private animStart = performance.now();
  /** A moment (ms into the animation) the placed objects are posed at instead of the running one, for pictures that
   *  must match (TerrainEditorHandle.holdAnimation); null: it runs. */
  heldAnimTime: number | null = null;
  /** The share of the foliage's WindStrength that sways it (TerrainEditorHandle.foliageWind). */
  windScale = 1;
  /** The wind that sways a batch's clumps now (DrawOptions.sway); none for a batch without WindStrength. */
  private swayOf(b: ObjectBatch): { time: number; strength: number } | undefined {
    return b.wind && this.windScale > 0 ? { time: this.animate ? this.animTime() / 1000 : 0, strength: b.wind * this.windScale } : undefined;
  }
  /** Milliseconds into the placed objects' animation now. */
  private animTime(): number { return this.heldAnimTime ?? performance.now() - this.animStart; }
  /** When the last frame with animated objects was drawn (they redraw about 30 times a second). */
  private lastAnimFrame = 0;

  /** The last frame's lights of placed models on the ground: how many the objects shown have, and how many lit it
   *  (the nearest MAX_POINT_LIGHTS to the camera's target). */
  groundLights = { placed: 0, used: 0 };
  private pointArrays: PointLightArrays | null = null;
  /** The placed models' lights for this frame's ground and models, null without the map's lighting (`light`) and in
   *  HD: the World Editor's classic view lights them with them when its lighting is on, by day too (where the ground is
   *  fully lit already); its HD view drew no lamp post's or brazier's light on the ground (pointlights.ts). */
  private framePointLights(light: SceneLight | null): PointLightArrays | null {
    if (!light || this.tone === 2) { this.groundLights = { placed: 0, used: 0 }; return null; }
    const all = placedLights(this.batches, (b) => this.batchShown(b), (b) => this.standMoment(b.gpu));
    const used = pickPointLights(all, this.target);
    this.groundLights = { placed: all.length, used: used.length };
    if (!used.length) return null;
    this.pointArrays = pointLightArrays(used, 1, this.pointArrays ?? undefined);
    return this.pointArrays;
  }

  /** Where a model's Stand animation is now, for what follows it (a light's pulsing ring): its clock and global
   *  sequence lengths. The start of the sequence while objects stand still. */
  standMoment(gpu: ModelGpu): { clock: Clock; globalSeqs: number[] } {
    const base = standClock(gpu.model, gpu.props), t = this.animate ? this.animTime() : 0;
    const clock: Clock = base.hold ? { ...base, time: t } : { ...base, frame: base.seqStart + (t % Math.max(1, base.seqEnd - base.seqStart)), time: t };
    return { clock, globalSeqs: gpu.model.globalSequences };
  }

  /** Placed objects play their Stand animation in a loop, or stand still at its start. */
  setAnimate(on: boolean) {
    this.animate = on;
    if (!on) for (const gpu of new Set(this.batches.map((b) => b.gpu))) gpu.pose(standClock(gpu.model, gpu.props, gpu.variant));
  }

  /** Poses the placed models at the current moment of their Stand animation (one pose per
   *  model and start moment its instances name, animvariety), and the classic models whose effects stand in. Only models
   *  with an instance in view (`inView`) are posed, and those whose particles follow their pose
   *  (near objects have particles in view) or that a placement preview shows: the others are posed
   *  when they come into view, before they're drawn. `sizes` (a far view): per model in view its largest instance's
   *  radius in pixels; one a few pixels across is posed only every few frames (farview.ts poseEvery), unless the
   *  animation is held (a picture's moment is every model's).
   */
  private poseAnimated(inView: ReadonlySet<ObjectBatch>, sizes?: ReadonlyMap<ModelGpu, number>): { posed: number; thinned: number } {
    let thinnedOut = 0;
    const t = this.animTime();
    const thinned = sizes && this.heldAnimTime === null ? sizes : null;
    const at =(c: Clock, phase = 0): Clock => {
      if (c.hold) return c;
      const span = Math.max(1, c.seqEnd - c.seqStart), moment = t + phase * span;
      return { ...c, frame: c.seqStart + (moment % span), time: moment };
    };
    const previewed = new Set(this.previews().map((g) => g.gpu));
    const shown = this.batches.filter((b) => this.groupShown(b.group) && (inView.has(b) || b.effects || previewed.has(b.gpu)));
    const named = phasesNamed(shown);
    const posed = new Set<ModelGpu>();
    // A preview's model is posed every frame. One posed for its particles alone, with no instance in view, counts as
    // the smallest (its particles follow the pose it was last given).
    for (const b of shown) {
      if (!posed.has(b.gpu) && b.gpu.model.sequences.length) {
        posed.add(b.gpu);
        if (thinned && !previewed.has(b.gpu) && b.gpu.fullPoses > 0 && !poseDue(this.frameNo, poseEvery(thinned.get(b.gpu) ?? 0), this.poseSlot(b.gpu))) {
          thinnedOut++;
          continue;
        }
        const stand = standClock(b.gpu.model, b.gpu.props, b.gpu.variant), mask = named.get(b.gpu) ?? 1;
        // A held pose is one for every instance: one phase (an instance naming another stands in the first).
        const top = stand.hold ? 1 : 32 - Math.clz32(mask);
        b.gpu.posePhases(Array.from({ length: top }, (_, k) => (k === 0 || mask & (1 << k) ? at(stand, b.gpu.phase + k / PHASES) : null)));
      }
      const fx = b.effects;
      if (fx?.classic) {
        fx.clock = at(standClock(fx.model, b.gpu.props, b.gpu.variant), b.gpu.phase);
        fx.nodeWorld = poseNodes(fx.model, fx.clock);
      }
    }
    return { posed: posed.size, thinned: thinnedOut };
  }

  /** A model's number among those posed (poseSlots), for spreading a far view's poses over the frames. */
  private poseSlot(gpu: ModelGpu): number {
    let slot = this.poseSlots.get(gpu);
    if (slot === undefined) this.poseSlots.set(gpu, (slot = this.nextPoseSlot++));
    return slot;
  }

  /** Whether the view changes by itself (animation, particles, water): then it's redrawn. */
  get animating(): boolean {
    if (this.showWater && this.water.count && this.waterLook.frames.length > 1 && this.waterFrame() !== this.waterFrameShown) return true;
    // HD's waves drift whether or not the tileset's classic water has frames (Outland's has one): 15 pictures a second.
    if (this.showWater && this.water.count && this.tone === 2 && this.waterWave && performance.now() - this.waterWaveShown > 66) return true;
    if (this.animate && performance.now() - this.lastAnimFrame > ANIM_FRAME_MS
      && this.batches.some((b) => (b.wind && this.windScale > 0 && b.fixed && this.groupShown(b.group)) || b.instances.length && b.gpu.model.sequences.length && this.groupShown(b.group))) return true;
    // Particles move on by the time since their last step (steady emission, exact flight: lib/model/particles), so 30
    // steps a second look as 60 do: they redraw at the animation's rate too.
    if (performance.now() - this.lastFrameAt <= ANIM_FRAME_MS) return false;
    if (this.showWeather && this.weather.length) return true;
    return this.showEffects && this.batches.some((b) => b.instances.length && b.effects && this.groupShown(b.group));
  }
  /** When the last frame was drawn (performance.now). */
  private lastFrameAt = -Infinity;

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
  setWeatherTexture(w: TerrainRenderer["weather"][number], img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    this.weatherImages.set(w, img);
    if (w.texture) this.gl.deleteTexture(w.texture);
    w.texture = createTexture(this.gl, img, { repeat: [false, false] });
  }

  /** A picture of a weather's PopcornFX effects by its game path (effectTextures). As setWeatherTexture. */
  setWeatherPicture(w: TerrainRenderer["weather"][number], name: string, img: DecodedImage) {
    if (!this.weather.includes(w)) return;
    const pictures = this.weatherPictures.get(w) ?? new Map<string, DecodedImage>();
    pictures.set(name, img);
    this.weatherPictures.set(w, pictures);
    const old = w.pictures.get(name);
    if (old) this.gl.deleteTexture(old);
    w.pictures.set(name, createTexture(this.gl, img, { repeat: [false, false] }));
  }

  /** Steps and draws the particles of placed objects near the view. `afterWater`: the second pass, after the water:
   *  only the groups `particlesAfterWater` names, stepped by the first pass's time step; the first pass draws the
   *  others and the weather. */
  private drawParticles(viewProj: Mat4, eye: Vec3, fog: Fog | null, afterWater = false, near = 1, far = 1000, getSoftDepth?: () => WebGLTexture | null) {
    let dt = this.particleDt;
    if (!afterWater) {
      const now = performance.now();
      dt = this.lastParticleTime < 0 ? 0 : Math.min(0.1, (now - this.lastParticleTime) / 1000);
      this.lastParticleTime = now;
      this.particleDt = dt;
    }
    // Far objects aren't simulated (they keep their particles until the view comes back).
    const reach = this.distance * 2.5 + 1024;
    const items: Parameters<ParticleRenderer["draw"]>[2] = [];
    const sprites: SpriteItem[] = [];
    if (!afterWater) this.popcornDrawn = { instances: 0, quads: 0 };
    const popcorn: { b: ObjectBatch; inst: ObjectInstance; away: number }[] = [];
    const stepStarted = performance.now();
    // A far view (farview.ts) steps each object's particles every few frames, spread over the frames, by the time since
    // their last step (their flight and steady emission come out the same: lib/model/particles); they're drawn every
    // frame. `may`: whether it may wait.
    const thin = this.thinParticles;
    let k = 0;
    const stepNow = (inst: ObjectInstance, owing: WeakMap<ObjectInstance, number>, may = true, every = PARTICLES_EVERY): number | null => {
      const owed = owing.get(inst) ?? 0;
      if (thin && (this.frameNo + k++) % every !== 0 && may) {
        owing.set(inst, owed + dt);
        return null;
      }
      if (owed) owing.delete(inst);
      return dt + owed;
    };
    for (const b of this.showEffects ? this.batches : []) {
      const fx = b.effects;
      if (!fx || !this.groupShown(b.group) || particlesAfterWater(b.group) !== afterWater) continue;
      for (const inst of b.instances) {
        const away = Math.hypot(inst.world[12] - this.target[0], inst.world[13] - this.target[1]);
        if (away > reach) continue;
        if (fx.popcorn) {
          popcorn.push({ b, inst, away });
          if (!fx.model.particleEmitters2.length && !fx.model.ribbons.length) continue;
        }
        let p = this.particleStates.get(inst);
        if (!p) this.particleStates.set(inst, (p = placedParticles(fx.model, this.particleDetail)));
        else p.density = particleDensity(this.particleDetail);
        // A model's own emitters follow its current pose; a classic stand-in has its own.
        const step = stepNow(inst, this.particleOwed);
        if (step !== null) {
          p.step(step, fx.classic ? fx.clock : b.gpu.poseClock, fx.classic ? fx.nodeWorld : b.gpu.nodeWorld, inst.world);
          this.frameCost.stepped++;
        }
        items.push({ particles: p, textures: fx.textures, world: inst.world });
      }
    }
    // PopcornFX effects run their own scripts for every particle: the nearest to what the camera looks at get to,
    // the others wait as they are (seen from far enough for more to be in reach, they are a few pixels each).
    if (popcorn.length > MOST_POPCORN) popcorn.sort((x, y) => x.away - y.away).length = MOST_POPCORN;
    for (const { b, inst } of popcorn) {
      const fx = b.effects!, source = fx.popcorn!;
      let pop = this.popcornStates.get(inst);
      if (!pop || pop.model !== fx.model) {
        this.popcornStates.set(inst, (pop = new PopcornInstance(fx.model, source.effects)));
        pop.scene = this.popcornScene;
      }
      // Not stepped, it shows its last quads again (the particle renderer leaves them as they are), while the eye is
      // where they were made for.
      const last = this.popcornQuads.get(pop);
      const step = stepNow(inst, this.popcornOwed, !!last && sameMatrix(last.eye, eye), POPCORN_EVERY);
      let batches: ReturnType<PopcornInstance["quads"]>;
      if (step === null) batches = last!.batches;
      else {
        pop.step(step, b.gpu.poseClock, b.gpu.nodeWorld, inst.world, eye);
        batches = pop.quads(eye);
        if (thin) this.popcornQuads.set(pop, { eye: [...eye], batches });
        else this.popcornQuads.delete(pop);
      }
      if (batches.length) sprites.push({ batches, textures: source.textures, linear: this.tone === 2 });
      this.popcornDrawn.instances++;
      this.frameCost.popcorn++;
      for (const q of batches) this.popcornDrawn.quads += q.quads.length / 54;
    }
    this.frameCost.stepMs += performance.now() - stepStarted;
    if (!afterWater) this.weatherDrawn = { running: 0, particles: 0, quads: 0, pictures: {} };
    if (this.showWeather && !afterWater) for (const w of this.weather) {
      if (w.popcorn) {
        // HD: the model's effects around what the camera looks at, a region's while that is inside it (popcorn/weather.ts).
        const [x, y] = this.target;
        w.popcorn.step(dt, w.box, x, y, this.groundHeight(x, y), eye);
        const batches = w.popcorn.quads(eye);
        if (batches.length) sprites.push({ batches, textures: w.pictures });
        if (w.popcorn.running) this.weatherDrawn.running++;
        this.weatherDrawn.particles += w.popcorn.count;
        for (const q of batches) {
          this.weatherDrawn.quads += q.quads.length / 54;
          this.weatherDrawn.pictures[q.texture] = (this.weatherDrawn.pictures[q.texture] ?? 0) + q.quads.length / 54;
        }
        continue;
      }
      const box = w.box ?? viewBox(this.target[0], this.target[1]);
      const world = placeWeather(w.effect, box, w.box ? this.groundHeight((box.left + box.right) / 2, (box.bottom + box.top) / 2) : this.target[2]);
      w.particles.step(dt, WEATHER_CLOCK, WEATHER_NODES, world);
      items.push({ particles: w.particles, textures: [w.texture], world, fogged: w.effect.fogged });
    }
    if (!items.length && !sprites.length) return;
    this.particleRenderer ??= new ParticleRenderer(this.gl);
    const hasSoft = !!getSoftDepth && sprites.some((it) => it.batches.some((b) => (b.softness ?? 0) > 0));
    const sceneTex = hasSoft ? getSoftDepth() : null;
    const depth: SceneDepth | null = sceneTex ? { texture: sceneTex, near, far } : null;
    this.particleRenderer.draw(viewProj, eye, items, fog, sprites, depth);
  }

  /** CPU time of the frames drawn (ms, by performance.now): all of render, posing the placed models
   *  in it, the particles, and HD water's depth picture of the models in it (drawWaterDepth). For measuring (see
   *  TerrainEditorHandle.frameCost). */
  readonly frameCost = { frames: 0, frameMs: 0, poseMs: 0, particleMs: 0, stepMs: 0, waterMs: 0, uploadMs: 0, listMs: 0, uploads: 0, drawMs: 0, gatherMs: 0, sunMs: 0, softMs: 0, posed: 0, thinned: 0, stepped: 0, popcorn: 0, timeOnly: 0, kept: 0 };

  /** Draws the view. `timeOnly`: nothing changed since the last frame but the time (the animation, particles, water):
   *  a far view may keep some of its pictures (farview.ts). */
  render(timeOnly = false) {
    const started = performance.now();
    this.lastFrameAt = started;
    this.frameNo++;
    if (timeOnly) this.frameCost.timeOnly++;
    try {
      this.drawFrame(timeOnly);
    } finally {
      this.frameCost.frames++;
      this.frameCost.frameMs += performance.now() - started;
    }
  }

  /** Frames drawn (render). */
  private frameNo = 0;
  /** The pictures a far view keeps (KeptPictures). */
  private kept: KeptPictures = keptNothing();
  /** What the last frame found in view and casting (drawFrame), with the camera, the objects and the switches it was
   *  found for (gatherScene), and the frame it was last used in. */
  private lastGather: {
    frame: number; viewProj: Float32Array; scene: GatherScene;
    gathered: [ObjectBatch, InstanceRuns, boolean?][]; wet: Map<ObjectBatch, ObjectInstance[]>; sizes: ViewSizes | undefined;
    fixed: { batches: number; instances: number };
    casting: { fit: Float32Array; list: [ObjectBatch, InstanceRuns][] } | null;
  } | null = null;

  /** What the objects found in view depend on besides the camera: the batches (each with its instances' array and how
   *  many it holds, whether it is shown and casts), and the switches that sort them (sameGather). */
  private gatherScene(wetWanted: boolean): GatherScene {
    return {
      batches: this.batches.map((b) => ({ b, instances: b.instances, count: b.instances.length, shown: this.batchShown(b), casts: this.casts(b) })),
      flags: `${wetWanted}|${this.campTint}`,
    };
  }

  /** A far view's particles: whether this frame steps each object's every other frame (drawParticles), the time each
   *  object's classic and PopcornFX particles are owed, and a PopcornFX effect's last quads with the eye they face. */
  private thinParticles = false;
  private particleOwed = new WeakMap<ObjectInstance, number>();
  private popcornOwed = new WeakMap<ObjectInstance, number>();
  private popcornQuads = new WeakMap<PopcornInstance, { eye: number[]; batches: ReturnType<PopcornInstance["quads"]> }>();
  /** Per model, a number that spreads the far view's poses over the frames (poseDue). */
  private poseSlots = new WeakMap<ModelGpu, number>();
  private nextPoseSlot = 0;

  private drawFrame(timeOnly: boolean) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    // The border's shade follows the graphics mode (set after the renderer was made).
    if (this.border && this.borderSpread !== BORDER_SPREAD[this.tone === 2 ? "hd" : "sd"]) this.refreshBorder();
    const [w, h] = fitCanvas(this.canvas, devicePixelRatio);
    const { near, far } = viewDepthRange(this.distance, this.farZ, this.nearZ);
    const level = mat4.mul(
      mat4.perspective(this.fov, w / Math.max(1, h), near, far),
      mat4.lookAt(this.eye(), this.target, [0, 0, 1]),
    );
    // A camera's roll turns the finished picture about the camera target's point (rollPoint).
    const rolled = this.roll ? mat4.mul(rollMatrix(this.roll, w / Math.max(1, h), rollPivotY(this.canvas.clientHeight)), level) : level;
    const viewProj = this.lens ? mat4.mul(lensMatrix(this.lens), rolled) : rolled;
    // The classic view lights its terrain with a white ambient light (classicGroundLight).
    const terrainLight = this.tone === 1 && this.terrainLight ? classicGroundLight(this.terrainLight) : this.drawnLight(this.terrainLight);
    const unitLight = this.drawnLight(this.unitLight);
    const terrainModelLight = this.modelLight(this.terrainLight), unitModelLight = this.modelLight(this.unitLight);
    // Zoomed far out, models a few pixels on screen are posed less often and some pictures are kept a frame (farview.ts):
    // the size on screen of each model's largest instance in view is noted while gathering.
    const farOut = isFarView(pixelsPerUnit(h, this.fov, this.distance));
    let sizes: ViewSizes | undefined = farOut ? { eye: this.eye(), scale: h / (2 * Math.tan(this.fov / 2)), px: new Map<ModelGpu, number>() } : undefined;

    // Placed objects in view, and (HD's real shadows) those that cast into it, posed before anything is drawn: the
    // sun's shadow map is drawn first. Cliffs aren't culled: the ground they follow moves them up in the shader.
    const gatherStarted = performance.now();
    // HD water reads a depth picture of the models in view that stand in it (drawWaterDepth), found on the way.
    const wetWanted = this.tone === 2 && this.showWater && this.water.count > 0;
    // A frame drawn because time moved on, from the camera of the last frame, over the same objects, finds what the
    // last one found: its lists and instance buffers are taken as they are (sameGather).
    const scene = this.gatherScene(wetWanted);
    const last = this.lastGather;
    const again = timeOnly && !!last && last.frame === this.frameNo - 1 && sameMatrix(last.viewProj, viewProj) && sameGather(last.scene, scene);
    let gathered: [ObjectBatch, InstanceRuns, boolean?][] = [];
    let wet = new Map<ObjectBatch, ObjectInstance[]>();
    if (again) {
      ({ gathered, wet } = last);
      if (sizes) sizes = last.sizes ?? sizes;
      this.fixedDrawn.batches = last.fixed.batches;
      this.fixedDrawn.instances = last.fixed.instances;
      last.frame = this.frameNo;
    } else this.lastGather = null;
    const planes = frustumPlanes(viewProj);
    if (!again) this.fixedDrawn.batches = this.fixedDrawn.instances = 0;
    for (const b of again ? [] : this.batches) {
      if (b.fixed) {
        // The ground's foliage: culled by chunk, from a buffer filled once; it neither casts nor shows through water.
        if (!this.batchShown(b)) continue;
        const list = this.gatherFixed(b, b.fixed, planes);
        if (!list.runs.length) continue;
        gathered.push([b, list]);
        this.fixedDrawn.batches++;
        for (const r of list.runs) this.fixedDrawn.instances += r.count;
        continue;
      }
      if (!this.batchShown(b) || !b.instances.length) continue;
      const found: ObjectInstance[] | undefined = wetWanted && inWaterDepth(b) ? [] : undefined;
      // Info Display's tint: the camp units of a units batch are gathered apart and drawn flat (campTint).
      const camp: ObjectInstance[] = [], rest: ObjectInstance[] = [];
      if (this.campTint && b.group === "units") for (const i of b.instances) (isCampUnit(i.pick?.placed) ? camp : rest).push(i);
      if (camp.length) {
        const own = this.gatherInstances(b, planes, this.instanceBuffers, { from: rest, wet: found, sizes });
        if (own.runs.length) gathered.push([b, own]);
        const tinted = this.gatherInstances(b, planes, this.campBuffers, { from: camp, wet: found, sizes });
        if (tinted.runs.length) gathered.push([b, tinted, true]);
        if (found?.length) wet.set(b, found);
        continue;
      }
      // A model that follows the ground (the cliffs) gets the ground's height added per vertex: culled by its sphere
      // widened over the ground's height range.
      const list = this.gatherInstances(b, planes, this.instanceBuffers, { wet: found, sizes, lift: b.followGround ? (this.heightRange ??= this.groundRange()) : undefined });
      if (list.runs.length) gathered.push([b, list]);
      if (found?.length) wet.set(b, found);
    }
    if (!again) {
      this.lastGather = {
        frame: this.frameNo, viewProj: Float32Array.from(viewProj), scene, gathered, wet, sizes,
        fixed: { ...this.fixedDrawn }, casting: null,
      };
    }
    // Shadows fall from the units' sun (map 03's footmen's to the north-east, as its unit light, not to the east as its
    // terrain light: we-drive), the ground's where the map has no unit light. A far view keeps its map for a few frames
    // (keepPicture, drawn on frames of phase 0), while the sun's view of the map is the same.
    const sunFit = this.sunFit(w, h, unitLight ?? terrainLight);
    const keptSun = this.kept.sun;
    const keepSun = !!sunFit && !!keptSun.map && keepPicture(this.frameNo, keptSun.frame, 0, timeOnly, farOut) && sameMatrix(keptSun.fit, sunFit.viewProj);
    let casting: [ObjectBatch, InstanceRuns][] = [];
    // What casts, found for the same sun's view over the same objects, is taken again as the view's lists are.
    const castAgain = again && sunFit && last!.casting && sameMatrix(last!.casting.fit, sunFit.viewProj) ? last!.casting.list : null;
    if (castAgain && !keepSun) casting = castAgain;
    else if (sunFit && !keepSun) {
      if (this.lastGather) this.lastGather.casting = { fit: Float32Array.from(sunFit.viewProj), list: casting };
      const sunPlanes = frustumPlanes(sunFit.viewProj);
      for (const b of this.batches) {
        if (b.fixed) {
          // The ground's foliage casts nothing: the World Editor's darkens no ground (we-drive 2026-12-05, a Lgrs field at
          // Low, Foliage on against off: 0.4 % of the pixels changed by 10 to 60, Studio's casting 11 %, darker by 27 in
          // green, which merged its tufts into a carpet).
          continue;
        }
        if (!this.casts(b)) continue;
        const list = this.gatherInstances(b, b.followGround ? null : sunPlanes, this.sunInstanceBuffers);
        if (list.runs.length) casting.push([b, list]);
      }
    }
    this.frameCost.gatherMs += performance.now() - gatherStarted;
    if (this.animate) {
      const started = performance.now(), up = poseCost.uploadMs, list = poseCost.listMs, uploads = poseCost.uploads;
      // Only what's in view moves: a model that only casts into it keeps the pose it was last seen in (a model never
      // posed yet is, so its shadow isn't missing), which saves half a millisecond on GoldRush's trees.
      const counts = this.poseAnimated(new Set([...gathered.map(([b]) => b), ...casting.filter(([b]) => b.gpu.fullPoses === 0).map(([b]) => b)]), sizes?.px);
      this.frameCost.posed += counts.posed;
      this.frameCost.thinned += counts.thinned;
      // Every model's new bones in one upload.
      flushBones(gl);
      this.lastAnimFrame = performance.now();
      this.frameCost.poseMs += this.lastAnimFrame - started;
      this.frameCost.uploadMs += poseCost.uploadMs - up;
      this.frameCost.listMs += poseCost.listMs - list;
      this.frameCost.uploads += poseCost.uploads - uploads;
    }
    const sunStarted = performance.now();
    const sun = !sunFit ? null : keepSun ? keptSun.map : this.drawSunMap(sunFit, casting);
    if (sunFit && !keepSun) {
      const casters = sun ? casting.reduce((n, [, l]) => n + l.runs.reduce((k, r) => k + r.count, 0), 0) : 0;
      this.kept.sun = { frame: this.frameNo, fit: Float32Array.from(sunFit.viewProj), casters, map: sun };
    } else if (!sunFit) this.kept.sun = { frame: -1, fit: null, casters: 0, map: null };
    this.frameCost.sunMs += performance.now() - sunStarted;
    this.sunShadowState.drawn = !!sun;
    this.sunShadowState.texel = sun ? sun.texel : 0;
    this.sunShadowState.casters = sun ? this.kept.sun.casters : 0;
    const noSun = noSunTexture(gl);
    const waterStarted = performance.now();
    // A far view keeps its depth picture and mirror for a few frames as the sun's map (drawn on frames of phase 2),
    // while the camera and the view's size are the same.
    const kw = this.kept.water;
    const keepWater = keepPicture(this.frameNo, kw.frame, 2, timeOnly, farOut) && kw.w === w && kw.h === h && sameMatrix(kw.viewProj, viewProj);
    let seen = kw.seen, mirror = kw.mirror;
    if (keepWater) this.frameCost.kept++;
    if (keepSun) this.frameCost.kept++;
    // The mirror's depth scale: every point up to twice the fade's top kept, near and far (mirrorViewProj).
    const mirrorK = near / HD_MIRROR_FADE[1];
    if (!keepWater) {
      seen = this.drawWaterDepth(viewProj, wet, w, h);
      mirror = this.drawWaterMirror(viewProj, wet, w, h, mirrorK, { sun, unit: unitModelLight, terrain: terrainModelLight });
      this.kept.water = { frame: this.frameNo, viewProj: Float32Array.from(viewProj), w, h, seen, mirror };
    }
    this.frameCost.waterMs += performance.now() - waterStarted;
    // The classic view's objects' shadows (images and textures): in SD, and in HD only in place of real shadows that
    // couldn't be drawn (a GPU without the shadow map). HD without the map's lighting has none at all, as the editor.
    // A light without a sun casts nothing (hasSun), stand-ins neither.
    const standIns = this.tone !== 2 || (!sun && !!terrainLight && hasSun(unitLight ?? terrainLight));

    gl.viewport(0, 0, w, h);
    // Past the end of the fog there's nothing to see, so the background is the fog too. The fog counts from
    // the eye as in the game, also from further out than the game's camera: zoomed out, a near fog covers
    // everything, as it does there (the view's Fog box turns it off). What the World Editor's view draws of it in the
    // graphics mode (viewFog).
    const fog = this.showFog ? viewFog(this.fog, this.tone === 1) : null;
    // With the terrain as a wireframe or hidden, the World Editor shows black behind it, and past the map's edge too
    // (we-drive, map 03 and HillsbradCreek, 2026-11-12: 0, 0, 0 there; Studio's was 28, 31, 36).
    const textured = this.groundLook === "textured";
    const back = textured && fog ? fog.color : [0, 0, 0];
    gl.clearColor(back[0], back[1], back[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);

    // The sky: behind everything, around the camera, as far as the view reaches, unlit and lowered by SKY_DROP.
    if (this.sky && this.showSky) {
      const s = (far * 0.7) / Math.max(1, this.sky.radius), [x, y, z] = this.eye();
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      this.sky.gpu.draw(viewProj, new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z - SKY_DROP * far * 0.7, 1]), { onTop: true, unshaded: true, pass: "all", fog: fog?.overSky ? fog : null, fogUnfogged: true });
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    }

    // Ground: lowest texture first, the others blend over it.
    gl.useProgram(this.groundProg);
    const groundU = this.uniforms(this.groundProg);
    setFog(gl, groundU, fog);
    gl.uniformMatrix4fv(groundU("uViewProj"), false, viewProj);
    const groundSun = terrainLight ?? GROUND_DEFAULT;
    setSunShadow(gl, groundU, sun, noSun);
    setTone(gl, groundU, this.tone, groundSun);
    setGroundLight(gl, groundU, this.tone, groundSun);
    gl.uniform3fv(groundU("uLightDir"), groundSun.dir);
    gl.uniform3fv(groundU("uDiffuse"), groundSun.diffuse);
    gl.uniform3fv(groundU("uAmbient"), groundSun.ambient);
    // The placed models' lights (groundlights.ts; SD): per terrain corner on the ground, the models get them too.
    const points = this.framePointLights(terrainLight);
    setPointLights(gl, groundU, points);
    gl.uniform1i(groundU("uTex"), 0);
    const shadowMap = this.showShadows ? this.shadowMap : null;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, shadowMap ?? this.noShadow);
    gl.uniform1i(groundU("uShadow"), 1);
    const under = this.groundShadow(standIns);
    gl.uniform4f(groundU("uShadowRect"), ...under.rect);
    gl.uniform2f(groundU("uStampShift"), ...under.shift);
    gl.uniform2f(groundU("uShadowDark"), ...under.dark);
    // SD's border shade goes with the ground (GROUND_FS); HD's over the picture after it (drawHdBorder).
    const borderInGround = this.borderInGround(textured);
    gl.uniform1f(groundU("uBorderOn"), borderInGround ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, borderInGround && this.border ? this.border.tex : this.noShadow);
    gl.uniform1i(groundU("uBorder"), 2);
    if (borderInGround) {
      const rect = this.borderRect(), reach = borderReach(this.terrain, this.borderSpread), stretch = borderStretch(this.terrain, this.borderSpread);
      gl.uniform4f(groundU("uBorderRect"), rect[0], rect[1], rect[2], rect[3]);
      gl.uniform2f(groundU("uBorderReach"), reach[0], reach[1]);
      gl.uniform4f(groundU("uBorderStretch"), stretch[0], stretch[1], stretch[2], stretch[3]);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // By texture, then by chunk (uploadMeshes): a texture is bound once.
    const extended = groundU("uExtended");
    let bound = -1;
    for (const r of textured ? this.ranges : []) {
      if (!sphereInView(planes, r.sphere)) continue;
      if (r.texture !== bound) {
        bound = r.texture;
        const t = this.textures[r.texture];
        gl.bindTexture(gl.TEXTURE_2D, t?.tex ?? this.placeholder);
        gl.uniform1f(extended, t?.extended ? 1 : 0);
      }
      gl.bindVertexArray(r.vao);
      gl.drawElements(gl.TRIANGLES, r.count, gl.UNSIGNED_SHORT, r.offset);
    }

    // What lies on the ground goes with it when the terrain is hidden.
    const onGround = this.groundLook !== "hidden";
    // The border's dark first: the View layers and the tools' marks go over it, as the World Editor's naval view
    // lies over the map's edge. They lie under the water, which is drawn later (but not Regions and Pathing - Ground
    // alone: `linear`, drawn after the water, as the editor's lie over it at any depth).
    // SD's border goes with the ground (borderInGround), HD's over the picture so far (drawHdBorder).
    if (onGround && textured && this.showBorder && this.border && this.overlayProg && this.tone === 2) this.drawHdBorder(viewProj, fog);
    for (const layer of onGround ? [this.viewLayer?.linear ? null : this.viewLayer, this.overlay] : []) {
      if (!layer || !this.overlayProg) continue;
      const t = this.terrain;
      const overlayU = this.uniforms(this.overlayProg);
      gl.useProgram(this.overlayProg);
      // What a tool shows has to stay readable: no fog.
      setFog(gl, overlayU, null);
      gl.uniformMatrix4fv(overlayU("uViewProj"), false, viewProj);
      // The layers' texels sit on the pathing cells.
      gl.uniform4f(overlayU("uRect"), t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.tex);
      gl.uniform1i(overlayU("uTex"), 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(layer.vao);
      gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      if (layer === this.viewLayer && this.viewLayer.under) this.drawLinearLayer(viewProj, this.viewLayer.under);
    }
    // A layer drawn after the water whose `under` part still lies under it.
    if (onGround && this.viewLayer?.linear && this.viewLayer.under) this.drawLinearLayer(viewProj, this.viewLayer.under);

    if (this.gridStep > 0 && onGround) this.drawGrid(viewProj);

    // Building ground marks, on the ground under the objects.
    if (this.splats.length && !this.hiddenGroups.has("units") && textured) {
      const splatU = this.uniforms(this.splatProg);
      gl.useProgram(this.splatProg);
      setFog(gl, splatU, fog);
      gl.uniformMatrix4fv(splatU("uViewProj"), false, viewProj);
      gl.uniform1i(splatU("uTex"), 0);
      setTone(gl, splatU, this.tone);
      setSunShadow(gl, splatU, sun, noSun);
      const lit = this.flatLight(terrainLight), shade = this.flatLight(terrainLight, 0);
      gl.uniform3f(splatU("uLight"), lit[0], lit[1], lit[2]);
      gl.uniform3f(splatU("uShadeLight"), shade[0], shade[1], shade[2]);
      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      const splatColorLoc = splatU("uColor");
      for (const s of this.splats) {
        const tex = this.splatTextures.get(s.texture.toLowerCase());
        if (!tex) continue;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform4fv(splatColorLoc, s.color);
        gl.blendFunc(gl.SRC_ALPHA, s.blend === 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(s.vao);
        gl.drawArrays(gl.TRIANGLES, 0, s.count);
      }
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    // The units' shadows: the ground under them darkened by the texture's alpha. Not with the real shadows (HD), whose
    // stand-ins they are.
    const unitShadowsOn = this.showShadows && standIns && !this.hiddenGroups.has("units");
    if (unitShadowsOn) this.drawUnitShadows(false, viewProj, fog, noSun);

    // Placed objects (gathered and posed above): every opaque layer, then every blended one; each model once per layer
    // for all its instances in view. Past the playable map they're shaded as the ground there, by the same texture.
    const edge = this.edgeShade(textured);
    const edges = new Map<EdgeShade["mode"], EdgeShade>();
    const drawStarted = performance.now();
    const drawBatch = (b: ObjectBatch, list: InstanceRuns, flat: boolean | undefined, pass: "opaque" | "blended" | "all", linearPass?: "color" | "keep" | "rest") => {
      const unitSlot = lightSlotOf(b.group) === "unit";
      const light = (b.followGround || b.group === "cliffs" ? (unitSlot ? unitLight : terrainLight) : unitSlot ? unitModelLight : terrainModelLight) ?? undefined;
      const mode = edgeMode(b, this.tone);
      const shade = edge && (edges.get(mode) ?? edges.set(mode, { ...edge, mode }).get(mode));
      // What is part of the ground (cliffs, special doodads) is lit and shadowed as the ground, a cliff's foot too.
      b.gpu.drawInstances(viewProj, list, {
        pass, linearPass, heightMap: b.followGround ? this.heightMap : undefined, light, fog, tint: b.tint,
        paint: flat ? campPaint(b.paint) : b.paint, tone: this.tone, sun, edge: shade, alphaMip: b.alphaMip, mipCap: b.mipCap,
        sway: this.swayOf(b), groundShadow: b.followGround && textured ? under : null,
        cliffFoot: b.group === "cliffs" ? CLIFF_FOOT[this.tone === 2 ? "hd" : "classic"] : 0, points,
      });
    };
    for (const [b, list, flat] of gathered) {
      // A see-through batch is blended whole, after everything opaque (which then shows through it).
      if (!b.tint) drawBatch(b, list, flat, "opaque");
    }
    const linearBatches = this.tone === 2 ? gathered.filter(([b]) => !b.tint && b.gpu.hasLinearBlended()) : [];
    if (linearBatches.length) {
      const clear = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
      gl.activeTexture(gl.TEXTURE0);
      const scene = this.copyScene();
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.colorMask(true, false, false, false);
      for (const [b, list, flat] of linearBatches) drawBatch(b, list, flat, "blended", "keep");
      gl.colorMask(true, true, true, true);
      gl.activeTexture(gl.TEXTURE1);
      this.keepCopy = this.copyPicture(this.keepCopy);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const [b, list, flat] of linearBatches) drawBatch(b, list, flat, "blended", "color");
      gl.activeTexture(gl.TEXTURE2);
      this.overCopy = this.copyPicture(this.overCopy);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      const prog = (this.linearModelProg ??= compile(gl, LINEAR_SHAPES_VS, LINEAR_MODEL_FS));
      const u = this.uniforms(prog);
      gl.useProgram(prog);
      gl.uniform1i(u("uScene"), 0);
      gl.uniform1i(u("uKeep"), 1);
      gl.uniform1i(u("uOver"), 2);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.keepCopy.tex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.overCopy.tex);
      gl.bindVertexArray((this.emptyVao ??= gl.createVertexArray()));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
      for (const [b, list, flat] of gathered) drawBatch(b, list, flat, b.tint ? "all" : "blended", b.tint ? undefined : "rest");
    } else {
      for (const [b, list, flat] of gathered) drawBatch(b, list, flat, b.tint ? "all" : "blended");
    }
    this.frameCost.drawMs += performance.now() - drawStarted;
    let softDepthCache: WebGLTexture | null | undefined;
    const ensureSoftDepth = () => {
      if (softDepthCache === undefined) {
        const started = performance.now();
        // A far view keeps its picture for a few frames as the sun's map (drawn on frames of phase 1).
        const ks = this.kept.soft;
        if (keepPicture(this.frameNo, ks.frame, 1, timeOnly, farOut) && ks.w === w && ks.h === h && sameMatrix(ks.viewProj, viewProj)) softDepthCache = ks.tex;
        else {
          softDepthCache = this.drawSoftDepth(viewProj, gathered, w, h, textured);
          this.kept.soft = { frame: this.frameNo, viewProj: Float32Array.from(viewProj), w, h, tex: softDepthCache };
        }
        this.frameCost.softMs += performance.now() - started;
      }
      return softDepthCache;
    };
    // A picture at a held moment steps every particle (pictures.ts), as it poses every model.
    this.thinParticles = farOut && this.heldAnimTime === null;
    if (this.showEffects || this.showWeather) {
      const started = performance.now();
      this.drawParticles(viewProj, this.eye(), fog, false, near, far, ensureSoftDepth);
      this.frameCost.particleMs += performance.now() - started;
    }
    else this.lastParticleTime = -1;
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const colorU = this.uniforms(this.colorProg);
    gl.useProgram(this.colorProg);
    gl.uniformMatrix4fv(colorU("uViewProj"), false, viewProj);
    gl.uniform1f(colorU("uPointSize"), 5000);
    if (this.groundLook === "wireframe") {
      this.terrainWire ??= this.buildTerrainWire();
      gl.bindVertexArray(this.terrainWire.vao);
      gl.drawArrays(gl.LINES, 0, this.terrainWire.count);
    }
    gl.disable(gl.BLEND);
    for (const [name, m] of this.markers) {
      // "starts": start locations without their model, shown and hidden with the units, and left out in game view.
      if (this.hiddenGroups.has(name) || (name === "starts" && (this.hiddenGroups.has("units") || !this.showEditorOnly))) continue;
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.POINTS, 0, m.count);
    }
    // Solid marks (camera objects): both sides of each opaque face, the faces turned to the eye of a see-through set
    // (the editor's camera model, whose material isn't two-sided); not in a picture taken by showEverything.
    if (this.shapes.size && !this.held) {
      // Lit as shapeLight says. With Lighting off the editor's camera model keeps its own colour on every face, as the
      // ground does (GROUND_DEFAULT; we-drive 2026-12-03, HD). In HD a see-through set of one colour blends before the
      // picture's curve (drawLinearShapes), else over the finished picture.
      const light = shapeLight(this.tone, this.unitLight);
      gl.useProgram(this.shapeProg);
      const where = this.uniforms(this.shapeProg);
      gl.uniformMatrix4fv(where("uViewProj"), false, viewProj);
      setTone(gl, where, this.tone, light);
      setFog(gl, where, fog);
      gl.uniform3fv(where("uLightDir"), light.dir);
      gl.uniform3fv(where("uDiffuse"), light.diffuse);
      gl.uniform3fv(where("uAmbient"), light.ambient);
      gl.uniform1f(where("uShapePass"), 0);
      gl.disable(gl.CULL_FACE);
      const linear: Mesh[] = [];
      for (const m of this.shapes.values()) {
        if (m.seeThrough && m.tint && this.tone === 2) { linear.push(m); continue; }
        if (m.seeThrough) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.CULL_FACE); }
        gl.bindVertexArray(m.vao);
        gl.drawArrays(gl.TRIANGLES, 0, m.count);
        if (m.seeThrough) { gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.CULL_FACE); }
      }
      if (linear.length) this.drawLinearShapes(linear, where, fog);
      gl.enable(gl.CULL_FACE);
      gl.useProgram(this.colorProg);
    }
    if (this.showWater && this.water.count) {
      const look = this.waterLook, frame = this.waterFrame(), groundShadow = this.groundShadow(standIns);
      this.waterFrameShown = frame;
      this.waterWaveShown = performance.now();
      const waterU = this.uniforms(this.waterProg);
      gl.useProgram(this.waterProg);
      setSunShadow(gl, waterU, sun, noSun);
      setFog(gl, waterU, fog);
      gl.uniformMatrix4fv(waterU("uViewProj"), false, viewProj);
      gl.uniform1i(waterU("uTex"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, groundShadow.texture);
      gl.uniform1i(waterU("uShadow"), 1);
      gl.uniform4f(waterU("uShadowRect"), ...groundShadow.rect);
      gl.uniform2f(waterU("uStampShift"), ...groundShadow.shift);
      gl.uniform2f(waterU("uShadowDark"), ...waterShadowDark(groundShadow.dark));
      gl.activeTexture(gl.TEXTURE0);
      const ramp = waterRamp(look, this.waterTint);
      for (const [name, v] of [["uShallowMin", ramp.shallowMin], ["uShallowMax", ramp.shallowMax], ["uDeepMin", ramp.deepMin], ["uDeepMax", ramp.deepMax]] as const) {
        gl.uniform4fv(waterU(name), v);
      }
      setTone(gl, waterU, this.tone);
      gl.uniform3fv(waterU("uHdWater"), hdWaterColor(this.terrain.tileset, this.waterTint));
      gl.uniform3fv(waterU("uHdShallow"), hdWaterShallow(this.terrain.tileset, this.waterTint));
      const [reflect, dim] = hdReflectScale(this.hdWater);
      gl.uniform2f(waterU("uReflect"), reflect * hdTintReflect(this.waterTint), dim);
      const flatSky = hdSkyFlat(this.terrain.tileset);
      gl.uniform4fv(waterU("uSkyFlat"), flatSky ? [...flatSky.sky, flatSky.waves] : [0, 0, 0, 0]);
      gl.uniform1f(waterU("uDepthExtra"), hdDepthExtra(this.terrain.tileset));
      // The waves' normal map, drifted to where it is now (a texture is always bound to the sampler).
      const wave = this.waterWave;
      gl.activeTexture(gl.TEXTURE0 + WATER_WAVE_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, wave?.tex ?? this.waterWhite);
      gl.uniform1i(waterU("uWave"), WATER_WAVE_UNIT);
      gl.uniform2fv(waterU("uWaveSize"), HD_WAVES.map((l) => l.size));
      gl.uniform4fv(waterU("uWaveShift"), hdWaveShift(performance.now() / 1000));
      gl.uniform2fv(waterU("uWaveMean"), wave?.mean ?? [0, 0]);
      gl.uniform3fv(waterU("uWaveLight"), wave ? hdWaveLight(this.hdWater) : [0, 0, 0]);
      gl.activeTexture(gl.TEXTURE0 + WATER_CUBE_UNIT);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.waterCube ?? this.waterCubeBlank);
      gl.uniform1i(waterU("uSkyCube"), WATER_CUBE_UNIT);
      gl.uniform1f(waterU("uCubeOn"), this.waterCube ? 1 : 0);
      // HD water blends over the picture so far itself, in linear light (hdwater.ts): a copy of it before the water.
      const hd = this.tone === 2;
      gl.activeTexture(gl.TEXTURE0 + WATER_BED_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, hd ? this.copyScene() : this.waterWhite);
      gl.uniform1i(waterU("uBed"), WATER_BED_UNIT);
      // The border's black water goes with the border's shade (the Boundary switch, and the textured ground it lies on).
      gl.uniform1f(waterU("uEdgeDark"), this.showBorder && textured ? 1 : 0);
      gl.uniform4fv(waterU("uPlayRect"), this.playRect);
      gl.uniform1f(waterU("uLight"), look.lit ? waterLight(this.unitLight ?? this.terrainLight) : 1);
      // The models' depth picture (a texture of its own is always bound to the sampler, as for the shadow map).
      const eye = this.eye(), forward = norm([this.target[0] - eye[0], this.target[1] - eye[1], this.target[2] - eye[2]]);
      gl.activeTexture(gl.TEXTURE0 + WATER_DEPTH_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, seen ?? this.waterWhite);
      gl.uniform1i(waterU("uScene"), WATER_DEPTH_UNIT);
      gl.uniform1f(waterU("uSceneOn"), seen ? 1 : 0);
      gl.uniform2f(waterU("uViewSize"), w, h);
      gl.uniform3f(waterU("uEye"), eye[0], eye[1], eye[2]);
      gl.uniform3f(waterU("uForward"), forward[0], forward[1], forward[2]);
      gl.uniform2f(waterU("uNearFar"), near, far);
      // The mirror of the models standing in the water (drawWaterMirror; textures of their own bound when there's none).
      gl.activeTexture(gl.TEXTURE0 + WATER_MIRROR_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, mirror?.color ?? this.waterWhite);
      gl.uniform1i(waterU("uMirror"), WATER_MIRROR_UNIT);
      gl.activeTexture(gl.TEXTURE0 + WATER_MIRROR_DEPTH_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, mirror?.depth ?? this.waterWhite);
      gl.uniform1i(waterU("uMirrorDepth"), WATER_MIRROR_DEPTH_UNIT);
      gl.uniform1f(waterU("uMirrorOn"), mirror ? 1 : 0);
      gl.uniform1f(waterU("uMirrorK"), mirrorK);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, look.frames[frame] ?? look.frames.find((f) => f) ?? this.waterWhite);
      if (hd) gl.disable(gl.BLEND);
      else gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      for (const m of this.water.chunks) {
        if (m.sphere && !sphereInView(planes, m.sphere)) continue;
        gl.bindVertexArray(m.vao);
        gl.drawArrays(gl.TRIANGLES, 0, m.count);
      }
      gl.depthMask(true);
      gl.enable(gl.BLEND);
      // The rings below use the colour program (its view matrix is still set).
      gl.useProgram(this.colorProg);
    }
    // The units' shadows that lie on the water's surface, over the water just drawn.
    if (unitShadowsOn) this.drawUnitShadows(true, viewProj, fog, noSun);
    // The shoreline's waves over the water (particlesAfterWater).
    if (this.showEffects) {
      const started = performance.now(), culled = gl.isEnabled(gl.CULL_FACE);
      this.drawParticles(viewProj, this.eye(), fog, true, near, far, ensureSoftDepth);
      this.frameCost.particleMs += performance.now() - started;
      // What follows is drawn in the state the water left (the particles' renderer turns culling back on).
      if (!culled) gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.colorProg);
    }
    // Placement previews: see-through, red where the object doesn't fit. Over the water (a ship's hull shows through
    // it), and what is in the ground or behind something only faintly, so where the object will stand can be seen.
    const previews = this.previews();
    if (previews.length) {
      const culled = gl.isEnabled(gl.CULL_FACE);
      for (const { gpu, ok, list } of this.gatherPreviews(previews)) {
        const mix: [number, number, number, number] | undefined = ok ? undefined : [1, 0.1, 0.1, 0.65];
        gpu.drawInstances(viewProj, list, { pass: "all", tint: [1, 1, 1, PREVIEW_HIDDEN_ALPHA], mix, behind: true });
        gpu.drawInstances(viewProj, list, { pass: "all", tint: [1, 1, 1, PREVIEW_ALPHA], mix });
      }
      // What follows is drawn in the state the water left.
      if (culled) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.colorProg);
    }
    // Regions and Pathing - Ground over the playable map: after the water, blended in linear light (setViewLayer's `linear`).
    if (onGround && this.viewLayer?.linear) this.drawLinearLayer(viewProj);
    // The View layers' part over the border, over the water too (setViewLayer's `top`).
    if (onGround && this.viewLayer?.top && this.overlayProg) {
      const layer = this.viewLayer, t = this.terrain, prog = this.overlayProg;
      const u = this.uniforms(prog);
      gl.useProgram(prog);
      setFog(gl, u, null);
      gl.uniformMatrix4fv(u("uViewProj"), false, viewProj);
      gl.uniform4f(u("uRect"), t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.top!);
      gl.uniform1i(u("uTex"), 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(layer.vao);
      gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      gl.useProgram(this.colorProg);
    }
    // Rings stay visible through trees and water.
    gl.disable(gl.DEPTH_TEST);
    if (onGround && this.regionOutlines && !this.held) {
      gl.useProgram(this.colorProg);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.regionOutlines.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.regionOutlines.count);
    }
    for (const ring of [...[...this.ringSets.values()].flat(), ...this.selection, this.brush]) {
      if (!ring) continue;
      if (ring.crisp) { this.drawCrisp(ring.crisp, viewProj); continue; }
      gl.bindVertexArray(ring.vao);
      if (ring.filled) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, ring.count);
      } else gl.drawArrays(gl.LINE_LOOP, 0, ring.count);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  private crispVao: WebGLVertexArrayObject | null = null;
  private crispBuf: WebGLBuffer | null = null;

  /** A closed line of world points as pixels (crispPixels), each one point of size 1 at its centre, so none is shared
   *  between two pixels. */
  private drawCrisp(line: NonNullable<Mesh["crisp"]>, viewProj: Float32Array) {
    const gl = this.gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const out: number[] = [], [cr, cg, cb] = [line.rgb[0] / 255, line.rgb[1] / 255, line.rgb[2] / 255];
    const pixels = line.wide ? widenPixels(crispPixels(line.points, viewProj, W, H)) : crispPixels(line.points, viewProj, W, H);
    for (let i = 0; i < pixels.length; i += 2) out.push((pixels[i] + 0.5) / W * 2 - 1, 1 - (pixels[i + 1] + 0.5) / H * 2, 0, cr, cg, cb, 1);
    if (!out.length) return;
    if (!this.crispVao) {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      this.crispBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.crispBuf);
      const pos = gl.getAttribLocation(this.colorProg, "aPos"), col = gl.getAttribLocation(this.colorProg, "aColor");
      gl.enableVertexAttribArray(pos); gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(col); gl.vertexAttribPointer(col, 4, gl.FLOAT, false, 28, 12);
      this.crispVao = vao;
    }
    gl.bindVertexArray(this.crispVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.crispBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.DYNAMIC_DRAW);
    const ident = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const colorU = this.uniforms(this.colorProg);
    gl.uniformMatrix4fv(colorU("uViewProj"), false, ident);
    gl.uniform1f(colorU("uPointSize"), 1);
    gl.drawArrays(gl.POINTS, 0, out.length / 7);
    gl.uniformMatrix4fv(colorU("uViewProj"), false, viewProj);
    gl.uniform1f(colorU("uPointSize"), 5000);
  }

  /** Whether a batch casts into the sun's shadow map: one that's drawn and castsSunShadow. */
  private casts(b: ObjectBatch): boolean {
    return castsSunShadow(b) && this.batchShown(b);
  }

  /** The ground's lowest and highest point, water included. */
  private groundRange(): [number, number] {
    let lo = Infinity, hi = -Infinity;
    const t = this.terrain;
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
      const c = this.corner(x, y), z = c.height + rampLift(t, x, y);
      lo = Math.min(lo, z); hi = Math.max(hi, z, c.hasWater ? c.water : -Infinity);
    }
    return lo <= hi ? [lo, hi] : [0, 0];
  }

  /**
   * The sun's shadow map for this frame, fitted to the view (sunshadow.ts), or null where the World Editor casts no
   * real shadows: they're HD's (its classic view has war3map.shd and the stand-in images instead), need the map's
   * lighting (with View > Lighting off the editor's HD view has none, we-drive 2026-11-09), View > Shadows, the
   * textured ground, and something to cast.
   */
  private sunFit(w: number, h: number, light: SceneLight | null) {
    if (this.tone !== 2 || !this.showShadows || !light || !hasSun(light) || this.groundLook !== "textured" || this.gl.isContextLost()) return null;
    if (!this.batches.some((b) => this.casts(b))) return null;
    const eye = this.eye(), t = this.terrain;
    const [zMin, zMax] = (this.heightRange ??= this.groundRange());
    return sunShadowFrame(light.dir, {
      eye, rays: viewRays(eye, this.target, this.fov, w / Math.max(1, h), this.lens), zMin, zMax, reach: this.distance * SUN_REACH,
      rect: [t.offsetX, t.offsetY, t.offsetX + (t.width - 1) * 128, t.offsetY + (t.height - 1) * 128],
    }, SUN_CASTER_HEIGHT, SUN_MAP_SIZE);
  }

  /** Draws what casts into the sun's shadow map: depth only, pushed back a little against a surface shadowing itself. */
  private drawSunMap(fit: NonNullable<ReturnType<TerrainRenderer["sunFit"]>>, casting: [ObjectBatch, InstanceRuns][]): SunShadow | null {
    const gl = this.gl;
    this.sunMap ??= new SunShadowMap(gl, SUN_MAP_SIZE);
    if (!this.sunMap.begin()) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    for (const [b, list] of casting) b.gpu.drawInstances(fit.viewProj, list, { shadowPass: true, heightMap: b.followGround ? this.heightMap : undefined, alphaMip: b.alphaMip, mipCap: b.mipCap, sway: this.swayOf(b) });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    return this.sunMap.end(fit.lookup, fit.texel);
  }

  /**
   * HD water's depth picture: the models in view that stand in the water (underWater), drawn from
   * the camera into a depth texture of the view's size, opaque layers only (as into the sun's map). The water shader
   * reads it to see how much water lies in front of a model under the surface (the World Editor shows a swimming naga's
   * body through the water: we-drive, branch render-fixes-6). Null when there's nothing to draw or no texture.
   */
  private drawWaterDepth(viewProj: Mat4, found: ReadonlyMap<ObjectBatch, readonly ObjectInstance[]>, w: number, h: number): WebGLTexture | null {
    this.waterDepthState.drawn = false;
    this.waterDepthState.models = 0;
    if (!found.size) return null;
    const wet: [ObjectBatch, InstanceRuns][] = [];
    let models = 0;
    for (const [b, from] of found) {
      wet.push([b, this.gatherInstances(b, null, this.wetInstanceBuffers, { from })]);
      models += from.length;
    }
    const gl = this.gl;
    this.waterDepth ??= new ViewDepth(gl);
    if (!this.waterDepth.begin(w, h)) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    for (const [b, list] of wet) b.gpu.drawInstances(viewProj, list, { shadowPass: true });
    const tex = this.waterDepth.end();
    this.waterDepthState.drawn = !!tex;
    this.waterDepthState.models = tex ? models : 0;
    return tex;
  }

  /**
   * Depth picture of opaque scene geometry (ground + opaque model layers) from the camera for soft-particle fading.
   * Built on demand when an active sprite batch enables `SoftParticles`.
   */
  private drawSoftDepth(viewProj: Mat4, gathered: readonly [ObjectBatch, InstanceRuns, boolean?][], w: number, h: number, textured: boolean): WebGLTexture | null {
    const gl = this.gl;
    if (gl.isContextLost()) return null;
    this.softDepth ??= new ViewDepth(gl);
    if (!this.softDepth.begin(w, h)) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    if (textured && this.ranges.length) {
      const prog = (this.groundDepthProg ??= compile(gl, GROUND_DEPTH_VS, GROUND_DEPTH_FS));
      gl.useProgram(prog);
      gl.uniformMatrix4fv(this.uniforms(prog)("uViewProj"), false, viewProj);
      const planes = frustumPlanes(viewProj);
      for (const r of this.ranges) {
        if (!sphereInView(planes, r.sphere)) continue;
        gl.bindVertexArray(r.vao);
        gl.drawElements(gl.TRIANGLES, r.count, gl.UNSIGNED_SHORT, r.offset);
      }
      gl.bindVertexArray(null);
    }
    for (const [b, list] of gathered) {
      if (b.tint) continue;
      b.gpu.drawInstances(viewProj, list, { shadowPass: true, heightMap: b.followGround ? this.heightMap : undefined, alphaMip: b.alphaMip, mipCap: b.mipCap, sway: this.swayOf(b) });
    }
    const tex = this.softDepth.end();
    gl.viewport(0, 0, w, h);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    return tex;
  }

  /**
   * HD water's mirror of the models standing in it (the same as the depth picture's): each drawn lit as in the
   * picture, mirrored in the water's surface where it stands with only what stood above the surface (mirrorViewProj),
   * into a colour picture of the view's size and its depth (only for what's drawn there). The water shader puts it in
   * place of the sky it reflects (the World Editor's mirrored copy of a tree or a footman in a lake, we-drive
   * 2026-12-03). Null when there's nothing to mirror or no picture.
   */
  private drawWaterMirror(viewProj: Mat4, found: ReadonlyMap<ObjectBatch, readonly ObjectInstance[]>, w: number, h: number, k: number,
    lit: { sun: SunShadow | null; unit: SceneLight | null; terrain: SceneLight | null }): { color: WebGLTexture; depth: WebGLTexture } | null {
    this.waterDepthState.mirrored = 0;
    if (!found.size) return null;
    const t = this.terrain;
    const groups = mirrorGroups(found, (x, y) => waterSurfaceAt(t, x, y));
    if (!groups.length) return null;
    const gl = this.gl;
    this.waterMirror ??= new ViewDepth(gl, true);
    if (!this.waterMirror.begin(w, h)) return null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // The mirror turns the triangles' winding round.
    gl.frontFace(gl.CW);
    let models = 0;
    for (const { level, batches } of groups) {
      const mirrored = mirrorViewProj(viewProj, level, k);
      for (const [b, from] of batches) {
        const list = this.gatherInstances(b, null, this.wetInstanceBuffers, { from });
        const light = (lightSlotOf(b.group) === "unit" ? lit.unit : lit.terrain) ?? undefined;
        // The opaque layers only (cut-out leaves among them): the blended ones' glow is lost in the faint mirror.
        b.gpu.drawInstances(mirrored, list, { pass: "opaque", light, tone: this.tone, sun: lit.sun, paint: b.paint, alphaMip: b.alphaMip, mipCap: b.mipCap, sway: this.swayOf(b) });
        models += from.length;
      }
    }
    gl.frontFace(gl.CCW);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const depth = this.waterMirror.end(), color = this.waterMirror.colorTexture;
    if (!depth || !color) return null;
    this.waterDepthState.mirrored = models;
    return { color, depth };
  }

  /** Grid lines over the ground; the larger the cell, the stronger the line. */
  private drawGrid(viewProj: Mat4) {
    const gl = this.gl, t = this.terrain;
    if (gl.isContextLost()) return;
    this.gridProg ??= compile(gl, GRID_VS, GRID_FS);
    this.gridMesh ??= this.overlayMesh(this.gridProg);
    const gridU = this.uniforms(this.gridProg);
    gl.useProgram(this.gridProg);
    setFog(gl, gridU, null);
    gl.uniformMatrix4fv(gridU("uViewProj"), false, viewProj);
    gl.uniform2f(gridU("uOrigin"), t.offsetX, t.offsetY);
    // As the World Editor's: the medium grid keeps the large one's yellow lines, the small one both (gridLines).
    const lines = gridLines(this.gridStep);
    gl.uniform1i(gridU("uLevels"), lines.length);
    gl.uniform1fv(gridU("uSteps"), new Float32Array([0, 1, 2].map((i) => lines[i]?.step ?? 1)));
    gl.uniform4fv(gridU("uColors"), new Float32Array([0, 1, 2].flatMap((i) => lines[i]?.rgba ?? [0, 0, 0, 0])));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(this.gridMesh.vao);
    gl.drawElements(gl.TRIANGLES, this.gridMesh.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
  }

  /** The picture so far, for the layers that blend over it themselves (drawLinearLayer); made the size of the canvas. */
  private sceneCopy: PictureCopy | null = null;
  private linearProg: WebGLProgram | null = null;

  /** The picture so far copied into sceneCopy (made again at another size); returns its texture, bound to the active
   *  texture unit. */
  private copyScene(): WebGLTexture {
    this.sceneCopy = this.copyPicture(this.sceneCopy);
    return this.sceneCopy.tex;
  }

  /** The picture so far copied into `old` (made again at another size, or made when null), bound to the active
   *  texture unit. */
  private copyPicture(old: PictureCopy | null, rect?: readonly [number, number, number, number]): PictureCopy {
    const gl = this.gl;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    let copy = old;
    if (!copy || copy.width !== w || copy.height !== h) {
      if (copy) gl.deleteTexture(copy.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // RGB: the canvas has no alpha, and a copy into a texture with more channels than the framebuffer fails.
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      copy = { tex, width: w, height: h };
    }
    gl.bindTexture(gl.TEXTURE_2D, copy.tex);
    // `rect` (x, y, width, height in pixels): only that part, for a draw that reads nothing else.
    if (rect) gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, rect[0], rect[1], rect[0], rect[1], rect[2], rect[3]);
    else gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
    return copy;
  }

  /** drawLinearShapes' copies of the picture: what the shapes let through and their fog, and the light on them. */
  private keepCopy: PictureCopy | null = null;
  private overCopy: PictureCopy | null = null;
  private linearShapesProg: WebGLProgram | null = null;
  private linearModelProg: WebGLProgram | null = null;
  private emptyVao: WebGLVertexArrayObject | null = null;

  /**
   * See-through shapes of one colour (the camera model at alpha 0.5) blended over the picture before its curve, in
   * linear light, as HD's picture blends: each face over the one before in drawing order, without writing depth, and
   * only the faces turned to the eye (the model's material isn't two-sided). we-drive (branch fix-cam-lit-water,
   * 2026-12-03, HD): seen from behind the World Editor's model is blue 255 over brown ground lit and 246 with Lighting
   * off, and seen from the side over cliff.w3m's lit grass one face lets half of the grass through yet stays blue 255,
   * which a blend of the finished colours can't give (188 at most). The picture is copied, then cleared and the faces
   * drawn three times: to multiply white by their (1 - a) (what they let through, red) and to blend their fog over
   * black (green), then to blend the light on them over black; the copies are put together in LINEAR_SHAPES_FS. The
   * shape program is in use, its uniforms set (uShapePass 0); on return blending is off and depth written.
   */
  private drawLinearShapes(meshes: readonly Mesh[], where: (name: string) => WebGLUniformLocation | null, fog: Fog | null) {
    const gl = this.gl;
    const back = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const groups = new Map<string, { tint: Vec3; meshes: Mesh[] }>();
    for (const m of meshes) {
      if (!m.tint) continue;
      const key = m.tint.join(",");
      const group = groups.get(key) ?? groups.set(key, { tint: m.tint, meshes: [] }).get(key)!;
      group.meshes.push(m);
    }
    const prog = (this.linearShapesProg ??= compile(gl, LINEAR_SHAPES_VS, LINEAR_SHAPES_FS));
    for (const { tint, meshes: set } of groups.values()) {
      const drawAll = () => { for (const m of set) { gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.count); } };
      gl.useProgram(this.shapeProg);
      gl.activeTexture(gl.TEXTURE0);
      const scene = this.copyScene();
      gl.depthMask(false);
      gl.enable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.colorMask(true, false, false, false);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      drawAll();
      gl.colorMask(false, true, false, false);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(where("uShapePass"), 2);
      drawAll();
      gl.colorMask(true, true, true, true);
      gl.activeTexture(gl.TEXTURE1);
      this.keepCopy = this.copyPicture(this.keepCopy);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(where("uShapePass"), 1);
      drawAll();
      gl.uniform1f(where("uShapePass"), 0);
      gl.activeTexture(gl.TEXTURE2);
      this.overCopy = this.copyPicture(this.overCopy);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      const u = this.uniforms(prog);
      gl.useProgram(prog);
      gl.uniform1i(u("uScene"), 0);
      gl.uniform1i(u("uKeep"), 1);
      gl.uniform1i(u("uLight"), 2);
      gl.uniform3fv(u("uBase"), tint);
      const fogColor = fog?.color ?? [0, 0, 0];
      gl.uniform3f(u("uFogColor"), fogColor[0], fogColor[1], fogColor[2]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scene);
      gl.bindVertexArray((this.emptyVao ??= gl.createVertexArray()));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.clearColor(back[0], back[1], back[2], back[3]);
    gl.depthMask(true);
    gl.useProgram(this.shapeProg);
  }

  /** The view layer's `tex` (or another of its textures), blended over the picture in linear light (LINEAR_OVERLAY_FS). */
  private drawLinearLayer(viewProj: Mat4, tex?: WebGLTexture) {
    const gl = this.gl, layer = this.viewLayer, t = this.terrain;
    if (!layer || gl.isContextLost()) return;
    const prog = (this.linearProg ??= compile(gl, OVERLAY_VS, LINEAR_OVERLAY_FS));
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.copyScene());
    const u = this.uniforms(prog);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(u("uViewProj"), false, viewProj);
    gl.uniform4f(u("uRect"), t.offsetX, t.offsetY, (t.width - 1) * 128, (t.height - 1) * 128);
    gl.uniform1i(u("uDst"), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex ?? layer.tex);
    gl.uniform1i(u("uTex"), 0);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.bindVertexArray(layer.vao);
    gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.useProgram(this.colorProg);
  }

  private borderHdProg: WebGLProgram | null = null;

  /** The border's shade in HD, over the picture so far in linear light (BORDER_HD_FS, area.ts hdBorderKeep). */
  private drawHdBorder(viewProj: Mat4, fog: Fog | null) {
    const gl = this.gl, layer = this.border;
    if (!layer || gl.isContextLost() || !this.borderChunks.length) return;
    // Only the chunks of the band in view are drawn, and the picture is copied only where they land.
    const planes = frustumPlanes(viewProj), [zMin, zMax] = (this.heightRange ??= this.groundRange());
    const seen = this.borderChunks.filter((c) => sphereInView(planes, [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2, (zMin + zMax) / 2, Math.hypot((c.x1 - c.x0) / 2, (c.y1 - c.y0) / 2, (zMax - zMin) / 2 + 256)]));
    if (!seen.length) return;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const rect = screenBox(viewProj, seen, zMin - 256, zMax + 256, w, h);
    const prog = (this.borderHdProg ??= compile(gl, OVERLAY_VS, BORDER_HD_FS));
    gl.activeTexture(gl.TEXTURE1);
    this.sceneCopy = this.copyPicture(this.sceneCopy, rect);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneCopy.tex);
    const u = this.uniforms(prog);
    gl.useProgram(prog);
    setFog(gl, u, fog);
    gl.uniformMatrix4fv(u("uViewProj"), false, viewProj);
    const shade = this.borderRect(), reach = borderReach(this.terrain, this.borderSpread);
    gl.uniform4f(u("uRect"), shade[0], shade[1], shade[2], shade[3]);
    gl.uniform2f(u("uReach"), reach[0], reach[1]);
    gl.uniform1f(u("uKnee"), this.borderKnee());
    gl.uniform1i(u("uDst"), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, layer.tex);
    gl.uniform1i(u("uTex"), 0);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(rect[0], rect[1], rect[2], rect[3]);
    gl.bindVertexArray(layer.vao);
    for (const c of seen) gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_INT, c.first * 4);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
  }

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
