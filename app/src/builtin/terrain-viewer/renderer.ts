// WebGL2 terrain: textured ground (Warcraft's corner-mask tile atlas), water,
// placed doodads/units as models, and point markers for objects without one.
// Cliff tiles get cliff models (see cliffs.ts); ramps stay sloped ground.
// This file draws the frames: render() and what it draws with, and the view's queries (eye, ray, picking, projection).
// The state it draws from and the GPU resources (programs, meshes, textures, batches) are renderresources.ts'.

import { crispPixels, widenPixels } from "./crispline";
import { setFog, viewFog, type Fog } from "../../lib/model/fog";
import { rayBox, rayMesh, unionBox } from "./meshpick";
import { frustumPlanes, sphereInView, worldSphere } from "../../lib/model/frustum";
import { beyondDistance, isFarView, keepPicture, PARTICLES_EVERY, pixelsPerModelUnit, pixelsPerUnit, POPCORN_EVERY, poseDue, poseEvery, sameGather, sameMatrix, sizeOnScreen, viewSizes, worldScale, type GatherScene, type ViewSizes } from "./farview";
import { bounds, compile, INSTANCE_BYTES, mat4, flushBones, noSunTexture, poseCost, poseNodesInto, standClock, type Clock, type EdgeShade, type InstanceRuns, type Mat4, type ModelGpu, type Vec3, type GroundShadow } from "../../lib/model/renderer";
import type { SceneLight } from "../../lib/model/dnclight";
import { classicGroundLight, groundFloor, groundLight, groundPow, hdLight, hdModelLight, setGroundLight, setTone, shadeWrap } from "../../lib/model/tone";
import { setSunShadow, sunShadowFrame, SunShadowMap, viewRays, type SunShadow } from "../../lib/model/sunshadow";
import { pickPointLights, pointLightArrays, setPointLights, type PointLightArrays } from "../../lib/model/pointlights";
import { placedLights } from "./groundlights";
import { mirrorViewProj, ViewDepth } from "../../lib/model/viewdepth";
import { fitCanvas } from "../../lib/model/canvassize";
import { HD_MIRROR_FADE, HD_WAVES, hdDepthExtra, hdReflectScale, hdSkyFlat, hdTintReflect, hdWaveLight, hdWaveShift } from "./hdwater";
import { particleDensity, ParticleRenderer, type SceneDepth, type SpriteItem } from "../../lib/model/particles";
import { PopcornInstance } from "../../lib/model/popcorn/instance";
import { placeWeather, viewBox } from "../../lib/model/weather";
import { phaseBit, PHASES, phasesNamed } from "./animvariety";
import { campPaint, isCampUnit } from "./viewmodes";
import { pickGroundOn, rampLift, waterSurfaceAt } from "../../lib/terrain/w3e";
import { BORDER_ALPHA, BORDER_SPREAD, borderReach, borderStretch } from "../../lib/terrain/area";
import { lensMatrix, lensPoint, levelAxes, rollMatrix, rollPoint, unlensPoint, unrollPoint, viewDepthRange } from "../../lib/terrain/cameras";
import { zoomPivotRow } from "./wheelzoom";
import { gridLines } from "./viewcmds";
import { screenBox } from "./borderband";
import { CLIFF_FOOT, castsSunShadow, edgeMode, fixedRuns, GROUND_DEFAULT, hasSun, inWaterDepth, lightSlotOf, particlesAfterWater, placedParticles, shapeLight, type FixedInstances, type ObjectBatch, type ObjectInstance } from "./batches";
import { BORDER_HD_FS, GRID_FS, GRID_VS, GROUND_DEPTH_FS, GROUND_DEPTH_VS, LINEAR_MODEL_FS, LINEAR_OVERLAY_FS, LINEAR_SHAPES_FS, LINEAR_SHAPES_VS, OVERLAY_VS } from "./shaders";
import { hdWaterColor, hdWaterShallow, mirrorGroups, waterLight, waterRamp, waterShadowDark } from "./waterlook";
import { TerrainRendererResources, type Mesh, type PictureCopy } from "./renderresources";

/** How long a frame of what moves by itself (placed objects' animation, particles) stays up at least: about 30 a second,
 *  two frames of a 60 Hz display (33.3 ms) less the frame's own lateness (drawn a little after the display's beat, a
 *  bound of 33 waited three beats every so often: 25 a second). */
export const ANIM_FRAME_MS = 28;

/** Whether the render distance concerns a batch: placed doodads, destructables, units and items. */
const distanceGroup = (b: { group: string; fixed?: unknown }): boolean => !b.fixed && (b.group === "doodads" || b.group === "units");

/** Whether an instance's particles are stepped in this view (drawParticles): those near enough to what the camera looks at
 *  (far ones keep their particles until the view comes back) and within `limit`, the render distance (0: none). */
export function stepsParticles(inst: Pick<ObjectInstance, "world" | "sphere">, view: { target: ArrayLike<number>; distance: number }, eye: ArrayLike<number>, limit: number): boolean {
  const reach = view.distance * 2.5 + 1024, x = inst.world[12] - view.target[0], y = inst.world[13] - view.target[1];
  return x * x + y * y <= reach * reach && !beyondDistance(eye, inst.sphere, inst.world, limit);
}

/** A batch and what a frame draws of it. */
type Drawn = readonly [ObjectBatch, InstanceRuns, boolean?];

export { CLIFF_FOOT, castsSunShadow, edgeMode, fixedRuns, GROUND_DEFAULT, GROUP_ORDER, hasSun, inWaterDepth, lightSlotOf, particlesAfterWater, placedParticles, rectHasWater, shapeLight, shapesSeeThrough, shapesTint, withGroup, type EffectSource, type FixedInstances, type Marker, type ObjectBatch, type ObjectInstance, type PickInfo, type Ring } from "./batches";
export { wetLevels } from "./groundmesh";
export { waterTile } from "./groundmesh";
export { BLIGHT_TEXTURE } from "./groundmesh";
export { playRect } from "./renderresources";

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
/** A batch with nothing in view (gatherInstances). */
const NO_INSTANCES: InstanceRuns = { buffer: null, runs: [] };

/** The sun's shadow map (HD): texels each way, how far above the ground in view a caster can stand and still be in
 *  it (flying units, tall trees and buildings), and how far from the eye (in camera distances) shadows are drawn. */
const SUN_MAP_SIZE = 2048, SUN_CASTER_HEIGHT = 800, SUN_REACH = 4;
/** Most placed models whose PopcornFX effects run in one frame. */
const MOST_POPCORN = 48;

/** How solid a placement preview is drawn, and the part of it in the ground or behind something. */
const PREVIEW_ALPHA = 0.75, PREVIEW_HIDDEN_ALPHA = 0.2;

/** A weather's emitter doesn't animate: it has one still node. */
const WEATHER_CLOCK = { frame: 0, seqStart: 0, seqEnd: 0, time: 0 };
const WEATHER_NODES = [new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])];

/** The y (the view's height 2, up positive) of the point a camera's roll turns the picture about: the camera target's, at zoomPivotRow of a view `cssHeight` high. */
const rollPivotY = (cssHeight: number): number => {
  const h = Math.max(1, cssHeight);
  return 1 - (2 * zoomPivotRow(h)) / h;
};

export class TerrainRenderer extends TerrainRendererResources {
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

  /** gatherInstances' own, used again by every call: the instances found in view (the first n), and a widened sphere. */
  private readonly gatherSeen: ObjectInstance[] = [];
  private readonly gatherWidened = [0, 0, 0, 0];

  /** Fills a batch's instance buffer with its instances in view (all of them without `planes`), in runs
   *  of one player colour, and says what's where. */
  private gatherInstances(b: ObjectBatch, planes: Float32Array | null, store = this.instanceBuffers,
    opts: { from?: readonly ObjectInstance[]; wet?: ObjectInstance[]; sizes?: ViewSizes; lift?: readonly [number, number] } = {}): InstanceRuns {
    const gl = this.gl;
    // Called for every batch of the map for each view, most of which have nothing in it: nothing is made until it's needed.
    const seen = this.gatherSeen;
    let n = 0, oneTeam = true;
    // `from`: these instead of the batch's; `wet`: collects those in view that stand in the water (underWater);
    // `sizes`: notes the model's largest instance in view, in pixels (ViewSizes).
    // `lift`: the lowest and highest height the model is lifted by (the ground's, for one that follows it).
    const { from = b.instances, wet, sizes, lift } = opts;
    const widened = this.gatherWidened;
    // The render distance applies to the placed objects (not the cliffs, the shoreline or the specials).
    const limit = this.renderDistance > 0 && distanceGroup(b) ? this.renderDistance : 0, eye = limit ? this.eye() : null;
    let px = sizes ? sizes.px.get(b.gpu) ?? 0 : 0, near = sizes ? sizes.near.get(b.gpu) ?? 0 : 0;
    const lifted = lift ? Math.max(Math.abs(lift[0]), Math.abs(lift[1])) : 0;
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
      if (eye && beyondDistance(eye, inst.sphere, inst.world, limit)) continue;
      if (wet && this.underWater(inst.world)) wet.push(inst);
      if (sizes) { px = Math.max(px, sizeOnScreen(inst.sphere, sizes)); near = Math.max(near, pixelsPerModelUnit(inst, sizes, lifted)); }
      if (n && inst.team !== seen[0].team) oneTeam = false;
      seen[n++] = inst;
    }
    if (!n) return NO_INSTANCES;
    if (sizes) { sizes.px.set(b.gpu, px); sizes.near.set(b.gpu, near); }
    const runs: InstanceRuns["runs"] = [];
    let entry = store.get(b);
    if (!entry) store.set(b, (entry = { buffer: gl.createBuffer(), bytes: 0 }));
    if (this.instanceData.length < n * 16) this.instanceData = new Float32Array(Math.max(n * 16, this.instanceData.length * 2));
    const data = this.instanceData;
    let at = 0, phases = 1;
    // The player colours in the order they come.
    const teams = oneTeam ? null : new Set<number>();
    if (teams) for (let i = 0; i < n; i++) teams.add(seen[i].team);
    for (const team of teams ?? [seen[0].team]) {
      const first = at;
      for (let i = 0; i < n; i++) {
        const inst = seen[i];
        if (inst.team !== team) continue;
        data.set(inst.world, at * 16);
        // The phase rides in the world matrix's element that a placement leaves 0 (lib/model INSTANCE_BYTES).
        data[at * 16 + 3] = inst.phase ?? 0;
        phases |= phaseBit(inst.phase);
        at++;
      }
      runs.push({ team, first, count: at - first });
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    if (entry.bytes < n * INSTANCE_BYTES) {
      entry.bytes = Math.max(n, 16, (entry.bytes / INSTANCE_BYTES) * 2) * INSTANCE_BYTES;
      gl.bufferData(gl.ARRAY_BUFFER, entry.bytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 16);
    return { buffer: entry.buffer, runs, phases };
  }
  /** Whether a placed instance (of a batch of the model's own, not a marker's stand-in) is beyond the render distance. */
  beyondRenderDistance(inst: ObjectInstance, eye: Vec3 = this.eye()): boolean {
    return beyondDistance(eye, inst.sphere, inst.world, this.renderDistance);
  }
  /** Whether a placed model stands in the water near it, so that parts of it may show through: its origin (where it's
   *  drawn: a swimming unit's or a ship's on the surface, a unit wading through a ford on the bed) at most a little
   *  above the surface. Trees and buildings on the shore stand above it; flying units fly above it. */
  private underWater(world: Mat4): boolean {
    const t = this.terrain, tx = Math.floor((world[12] - t.offsetX) / 128), ty = Math.floor((world[13] - t.offsetY) / 128);
    if (tx < 0 || ty < 0 || tx >= t.width - 1 || ty >= t.height - 1) return false;
    return world[14] < this.meshes.wet[ty * (t.width - 1) + tx] + WET_MARGIN;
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

  /** The water animation frame for now. */
  private waterFrame(): number {
    const n = this.waterLook.frames.length;
    return n > 1 ? Math.floor((performance.now() / 1000) * this.waterLook.rate) % n : 0;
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

  /** The nearest placed object a ray hits. With `radiusOf`, objects are
   *  upright cylinders of that radius (their footprint) standing at their
   *  position up to the top of the model (a doodad or destructable with a model: its bounding box); otherwise the model's bounding sphere.
   *  `extra` are objects drawn without a model of their own (the stand-ins of
   *  objects shown as markers), picked the same way; a hidden group's are left out too. */
  pickObject(ray: { origin: Vec3; dir: Vec3 }, radiusOf?: (inst: ObjectInstance) => number | undefined,
    extra: readonly { group: string; inst: ObjectInstance }[] = []): ObjectInstance | null {
    const { origin: o, dir: d } = ray, limit = this.renderDistance, eye = limit > 0 ? this.eye() : null;
    let best: ObjectInstance | null = null, bestT = Infinity;
    const sources = [...this.batches.map((b) => ({ group: b.group, instances: b.instances, editorOnly: b.editorOnly, culled: limit > 0 && distanceGroup(b), box: b.gpu?.model ? bounds(b.gpu.model) : undefined, geosets: b.gpu?.model?.geosets, gpu: b.gpu as ModelGpu | undefined })),
      ...extra.map((s) => ({ group: s.group, instances: [s.inst], editorOnly: s.inst.pick?.id === "sloc", culled: false, box: undefined, geosets: undefined, gpu: undefined }))];
    for (const b of sources) {
      // By the toggles alone: what's left out otherwise (the shoreline) has nothing to pick. Nor have the start
      // locations in game view.
      if (this.hiddenGroups.has(b.group) || (b.editorOnly && !this.showEditorOnly)) continue;
      for (const inst of b.instances) {
        // Not drawn beyond the render distance, so not picked (a marker's stand-in is drawn always).
        if (b.culled && beyondDistance(eye!, inst.sphere, inst.world, limit)) continue;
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

  /** The wind that sways a batch's clumps now (DrawOptions.sway); none for a batch without WindStrength. */
  private swayOf(b: ObjectBatch): { time: number; strength: number } | undefined {
    return b.wind && this.windScale > 0 ? { time: this.animate ? this.animTime() / 1000 : 0, strength: b.wind * this.windScale } : undefined;
  }
  /** Milliseconds into the placed objects' animation now. */
  private animTime(): number { return this.heldAnimTime ?? performance.now() - this.animStart; }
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

  /** Poses the placed models at the current moment of their Stand animation (one pose per model and start moment, its
   *  phases, animvariety), and the classic models whose effects stand in. Only models with an instance in view (`inView`)
   *  are posed, and those whose particles are stepped or that a placement preview shows: the others are posed when they
   *  come into view, before they're drawn. What only casts into the view (`casting`) keeps the pose it was last seen in,
   *  unless that lacks a phase it casts in. Only the phases the instances in view or casting name are made: of a tree
   *  placed all over the map, the view may show two or three. `sizes` (a far view): per model in view its largest
   *  instance's radius in pixels; one a few pixels across is posed only every few frames (farview.ts poseEvery), unless
   *  the animation is held (a picture's moment is every model's).
   */
  private poseAnimated(inView: readonly Drawn[], casting: readonly Drawn[] = [], sizes?: ReadonlyMap<ModelGpu, number>): { posed: number; thinned: number } {
    let thinnedOut = 0;
    const t = this.animTime();
    const thinned = sizes && this.heldAnimTime === null ? sizes : null;
    const at =(c: Clock, phase = 0): Clock => {
      if (c.hold) return c;
      const span = Math.max(1, c.seqEnd - c.seqStart), moment = t + phase * span;
      return { ...c, frame: c.seqStart + (moment % span), time: moment };
    };
    const previewed = new Set(this.previews().map((g) => g.gpu));
    const named = phasesNamed([...inView, ...casting]);
    const needed = new Set(inView.map(([b]) => b));
    for (const [b] of casting) if (!b.gpu.hasPhases(named.get(b.gpu) ?? 1)) needed.add(b);
    // Particles follow their model's pose: those that are stepped (drawParticles) need it.
    const eye = this.eye();
    const stepped = new Set(this.showEffects ? this.batches.filter((b) => {
      const limit = b.effects && distanceGroup(b) ? this.renderDistance : 0;
      return b.effects && b.instances.some((i) => stepsParticles(i, this, eye, limit));
    }) : []);
    const shown = this.batches.filter((b) => this.groupShown(b.group) && (needed.has(b) || stepped.has(b) || previewed.has(b.gpu)));
    const posed = new Set<ModelGpu>();
    // A preview's model is posed every frame. One posed for its particles alone, with no instance in view, counts as
    // the smallest (its particles follow the pose it was last given).
    for (const b of shown) {
      if (!posed.has(b.gpu) && b.gpu.model.sequences.length) {
        posed.add(b.gpu);
        const mask = named.get(b.gpu) ?? 1;
        if (thinned && !previewed.has(b.gpu) && b.gpu.hasPhases(mask) && !poseDue(this.frameNo, poseEvery(thinned.get(b.gpu) ?? 0), this.poseSlot(b.gpu))) {
          thinnedOut++;
          continue;
        }
        const stand = standClock(b.gpu.model, b.gpu.props, b.gpu.variant);
        // A held pose is one for every instance: one phase (an instance naming another stands in the first). Else as many
        // as it ever had: its range stays where it is as instances come and go.
        const top = stand.hold ? 1 : Math.max(32 - Math.clz32(mask), b.gpu.room);
        b.gpu.posePhases(Array.from({ length: top }, (_, k) => (k === 0 || mask & (1 << k) ? at(stand, b.gpu.phase + k / PHASES) : null)));
      }
      const fx = b.effects;
      if (fx?.classic && stepped.has(b)) {
        fx.clock = at(standClock(fx.model, b.gpu.props, b.gpu.variant), b.gpu.phase);
        poseNodesInto(fx.model, fx.clock, fx.nodeWorld);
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
      const limit = distanceGroup(b) ? this.renderDistance : 0;
      for (const inst of b.instances) {
        if (!stepsParticles(inst, this, eye, limit)) continue;
        if (fx.popcorn) {
          popcorn.push({ b, inst, away: Math.hypot(inst.world[12] - this.target[0], inst.world[13] - this.target[1]) });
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

  /** What the objects found in view depend on besides the camera: the batches (each with its instances' array and how
   *  many it holds, whether it is shown and casts), and the switches that sort them (sameGather). */
  private gatherScene(wetWanted: boolean): GatherScene {
    return {
      batches: this.batches.map((b) => ({ b, instances: b.instances, count: b.instances.length, shown: this.batchShown(b), casts: this.casts(b) })),
      flags: `${wetWanted}|${this.campTint}|${this.renderDistance}`,
    };
  }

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
    // the size on screen of each model's largest instance in view is noted while gathering, at any zoom for the textures'
    // size (viewtextures.ts).
    const farOut = isFarView(pixelsPerUnit(h, this.fov, this.distance));
    let sizes = viewSizes(this.eye(), this.target, h / (2 * Math.tan(this.fov / 2)));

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
      sizes = last.sizes;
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
        // Read at the full size at every distance (FOLIAGE_MIP_CAP).
        sizes.near.set(b.gpu, Infinity);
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
    this.seenSizes = sizes;
    if (!again) {
      // What is drawn besides the batches, close up or around everything.
      if (this.sky && this.showSky) sizes.near.set(this.sky.gpu, Infinity);
      for (const g of this.previews()) sizes.near.set(g.gpu, Infinity);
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
        if (!list.runs.length) continue;
        casting.push([b, list]);
        // (The first instance's scale for all: what only casts is a little finer or coarser.)
        sizes.cast.set(b.gpu, Math.max(sizes.cast.get(b.gpu) ?? 0, worldScale(b.instances[0].world) / sunFit.texel));
      }
    }
    this.frameCost.gatherMs += performance.now() - gatherStarted;
    if (this.animate) {
      const started = performance.now(), up = poseCost.uploadMs, list = poseCost.listMs, uploads = poseCost.uploads;
      const counts = this.poseAnimated(gathered, casting, farOut ? sizes.px : undefined);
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

}
