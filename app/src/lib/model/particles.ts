// Particle emitters (PRE2) at run time: each placed model instance gets a ParticleInstance
// that spawns, moves and ages its particles; ParticleRenderer draws the particles of many
// instances as camera-facing quads, batched by texture and blend mode.
//
// Rules (Warcraft III's ParticleEmitter2): particles start in a width × length rectangle
// around the emitter's pivot and fly along the emitter's +Z axis, spread randomly within
// `latitude` degrees, at `speed` ± `variation`; gravity pulls them down; colour, opacity and
// size go from the start to the middle segment (at `time` of the life) and on to the end;
// the sprite cell walks through the head interval in the first part of the life and the
// decay interval in the second. "Tail" particles are streaks along their motion.

import { particleFog, setFog, FOG_FS, FOG_VS, type Fog } from "./fog";
import { HD_CURVE_GLSL, HD_EXPOSURE, hdUntone, SRGB_GLSL } from "./tone";
import { compile, sample, type Clock, type Mat4, type Vec3 } from "./renderer";
import { eyeDistance } from "./viewdepth";
import { PRE2_FLAGS, type Model, type ParticleEmitter2, type RibbonEmitter } from "./mdx";
import { QUAD_STRIDE, Quads } from "./quads";
import { sampleOne } from "./sampling";

interface Particle {
  /** World position (or model space for ModelSpace emitters). */
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
}

interface EmitterState {
  e: ParticleEmitter2;
  particles: Particle[];
  /** Fractional particles carried to the next step. */
  carry: number;
  /** Frame at the last step, for squirt bursts. */
  lastFrame: number;
}

/** One cut across a ribbon: its top and bottom point (world), falling at `vz`. */
interface RibbonSegment { a: Vec3; b: Vec3; vz: number; age: number }

interface RibbonState {
  r: RibbonEmitter;
  /** Oldest first. */
  segments: RibbonSegment[];
  /** Where the ribbon starts now (the emitter), while it emits. */
  head: { a: Vec3; b: Vec3 } | null;
  carry: number;
  /** Colour (r, g, b, a) and texture cell at the last step. */
  color: [number, number, number, number];
  cell: number;
}

/** Most particles one emitter of one instance keeps (a runaway emission rate stays bounded). */
const MAX_PER_EMITTER = 1000;

/** The share of a model emitter's steady emission rate the World Editor emits at each particle detail (Preferences >
 *  Video > Particles; WorldEditPreferences.txt [Video] Particles=0, 1, 2): we-drive at 0, 1 and 2 kept a quarter, half
 *  and all of the particles a still probe of Shoreline0's emitter shows, spaced twice as far apart on their track at 1
 *  as at 2 (the rate, not the lifespan; branch fix-foam-light, docs/testing/terrain-and-water.md). */
export const PARTICLE_DETAIL = { low: 0.25, medium: 0.5, high: 1 } as const;

/** The share of the emission rate for a terrain.particles.detail value: medium (the editor's fresh preferences hold
 *  Particles=1) for anything else. */
export function particleDensity(detail: unknown): number {
  return typeof detail === "string" && Object.hasOwn(PARTICLE_DETAIL, detail) ? PARTICLE_DETAIL[detail as keyof typeof PARTICLE_DETAIL] : PARTICLE_DETAIL.medium;
}

const transformPoint = (m: Mat4, x: number, y: number, z: number): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14],
];
const transformDir = (m: Mat4, x: number, y: number, z: number): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z,
];
const mul = (a: Mat4, b: Mat4): Mat4 => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
};

/** Moves a particle on for `t` seconds under `gravity` (exactly: the same however the time is cut into steps). */
function fly(p: Particle, gravity: number, t: number) {
  p.x += p.vx * t; p.y += p.vy * t;
  p.z += p.vz * t - 0.5 * gravity * t * t;
  p.vz -= gravity * t;
}

/** The particles of one placed model. Step it with the model's pose, then hand it to a ParticleRenderer. */
export class ParticleInstance {
  readonly emitters: EmitterState[];
  readonly ribbons: RibbonState[];

  /** `density`: the share of each emitter's steady emission rate that comes out (particleDensity for placed models as
   *  the World Editor shows them; 1 the model's own rate). It can change between steps. */
  constructor(readonly model: Model, private random: () => number = Math.random, private limit = MAX_PER_EMITTER, public density = 1) {
    this.emitters = model.particleEmitters2.map((e) => ({ e, particles: [], carry: 0, lastFrame: -1 }));
    this.ribbons = model.ribbons.map((r) => ({ r, segments: [], head: null, carry: 0, color: [1, 1, 1, 1], cell: 0 }));
  }

  /** Particles and ribbon segments alive now. */
  get count() { return this.emitters.reduce((n, s) => n + s.particles.length, 0) + this.ribbons.reduce((n, s) => n + s.segments.length, 0); }

  /** Advances `dt` seconds. `nodeWorld`: the model's node matrices at `clock` (ModelGpu.nodeWorld);
   *  `world`: where the instance stands. */
  step(dt: number, clock: Clock, nodeWorld: Mat4[], world: Mat4) {
    this.stepRibbons(dt, clock, nodeWorld, world);
    const m = this.model, gs = m.globalSequences, rnd = this.random;
    for (const s of this.emitters) {
      const e = s.e;
      const node = nodeWorld[e.node.objectId];
      const modelSpace = (e.node.flags & PRE2_FLAGS.modelSpace) !== 0;
      const gravity = sampleOne(e.gravityTrack, clock, gs, e.gravity);
      // Age and move what's there.
      let keep = 0;
      for (const p of s.particles) {
        p.age += dt;
        if (p.age >= e.lifespan) continue;
        fly(p, gravity, dt);
        s.particles[keep++] = p;
      }
      s.particles.length = keep;

      // Spawn.
      const visible = sampleOne(e.visibilityTrack, clock, gs, 1) > 0;
      const keyed = sampleOne(e.emissionRateTrack, clock, gs, e.emissionRate);
      // A squirt's burst is its key's own count (not measured at a lower particle detail).
      const rate = e.squirt ? keyed : keyed * this.density;
      let spawn = 0;
      if (e.squirt) {
        // A burst of `rate` particles when the animation passes an emission rate key.
        const t = e.emissionRateTrack;
        if (t && s.lastFrame >= 0 && clock.frame !== s.lastFrame) {
          for (let i = 0; i < t.times.length; i++) {
            const k = t.times[i];
            if (k > s.lastFrame && k <= clock.frame && k >= clock.seqStart && k <= clock.seqEnd) spawn += t.values[i];
          }
        }
      }
      // When in the step each of them came out (seconds before its end): the emission is steady, not a burst per step,
      // so stepping 30 times a second gives what 60 do.
      const carried = s.carry;
      if (!e.squirt && visible) {
        s.carry += rate * dt;
        spawn = Math.floor(s.carry);
        s.carry -= spawn;
      }
      const ageAt = (i: number) => (e.squirt || !(rate > 0) ? 0 : Math.min(dt, Math.max(0, dt - (i + 1 - carried) / rate)));
      s.lastFrame = clock.frame;
      if (!visible || spawn <= 0 || !node) continue;

      const speed = sampleOne(e.speedTrack, clock, gs, e.speed);
      const variation = sampleOne(e.variationTrack, clock, gs, e.variation);
      const latitude = (sampleOne(e.latitudeTrack, clock, gs, e.latitude) * Math.PI) / 180;
      const width = sampleOne(e.widthTrack, clock, gs, e.width);
      const length = sampleOne(e.lengthTrack, clock, gs, e.length);
      const toWorld = modelSpace ? node : mul(world, node);
      const pivot: Vec3 = [m.pivots[e.node.objectId * 3] ?? 0, m.pivots[e.node.objectId * 3 + 1] ?? 0, m.pivots[e.node.objectId * 3 + 2] ?? 0];
      const line = (e.node.flags & PRE2_FLAGS.lineEmitter) !== 0;
      for (let i = 0; i < spawn && s.particles.length < this.limit; i++) {
        const lx = pivot[0] + (rnd() - 0.5) * width, ly = pivot[1] + (rnd() - 0.5) * length, lz = pivot[2];
        // Within the cone around +Z (line emitters: in the XZ plane).
        const polar = rnd() * latitude, azimuth = line ? (rnd() < 0.5 ? 0 : Math.PI) : rnd() * Math.PI * 2;
        const sp = speed * (1 + (rnd() * 2 - 1) * variation);
        const [x, y, z] = transformPoint(toWorld, lx, ly, lz);
        const d = transformDir(toWorld, Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
        const dl = Math.hypot(d[0], d[1], d[2]) || 1;
        const p = { x, y, z, vx: (d[0] / dl) * sp, vy: (d[1] / dl) * sp, vz: (d[2] / dl) * sp, age: ageAt(i) };
        // Out since then: it has flown so far already.
        if (p.age > 0) fly(p, gravity, p.age);
        if (p.age < e.lifespan) s.particles.push(p);
      }
    }
  }

  /** Ribbons: segments age and fall; a visible emitter adds `emissionRate` segments a second
   *  at its node (`heightAbove` up and `heightBelow` down its Y axis). */
  stepRibbons(dt: number, clock: Clock, nodeWorld: Mat4[], world: Mat4) {
    const m = this.model, gs = m.globalSequences;
    for (const s of this.ribbons) {
      const r = s.r;
      let keep = 0;
      for (const seg of s.segments) {
        seg.age += dt;
        if (seg.age >= r.lifespan) continue;
        seg.vz -= r.gravity * dt;
        seg.a[2] += seg.vz * dt; seg.b[2] += seg.vz * dt;
        s.segments[keep++] = seg;
      }
      s.segments.length = keep;
      const color = sample(r.colorTrack, clock, gs, r.color);
      s.color = [color[0], color[1], color[2], sample(r.alphaTrack, clock, gs, [r.alpha])[0]];
      s.cell = Math.round(sample(r.textureSlotTrack, clock, gs, [r.textureSlot])[0]);
      const node = nodeWorld[r.node.objectId];
      if (!node || sample(r.visibilityTrack, clock, gs, [1])[0] <= 0) { s.head = null; s.carry = 0; continue; }
      const above = sample(r.heightAboveTrack, clock, gs, [r.heightAbove])[0];
      const below = sample(r.heightBelowTrack, clock, gs, [r.heightBelow])[0];
      const id = r.node.objectId, toWorld = mul(world, node);
      const px = m.pivots[id * 3] ?? 0, py = m.pivots[id * 3 + 1] ?? 0, pz = m.pivots[id * 3 + 2] ?? 0;
      s.head = { a: transformPoint(toWorld, px, py + above, pz), b: transformPoint(toWorld, px, py - below, pz) };
      s.carry += r.emissionRate * dt;
      if (s.carry >= 1 && s.segments.length < MAX_PER_EMITTER) {
        // Segments spawned in one step would lie on top of each other: one is enough.
        s.carry -= Math.floor(s.carry);
        s.segments.push({ a: [...s.head.a], b: [...s.head.b], vz: 0, age: 0 });
      }
    }
  }
}

const VS = `#version 300 es
in vec3 aPos; in vec2 aUv; in vec4 aColor;
uniform mat4 uViewProj;
out vec2 vUv; out vec4 vColor;
${FOG_VS}
void main() { vUv = aUv; vColor = aColor; gl_Position = uViewProj * vec4(aPos, 1.0); vFogDepth = gl_Position.w; vFogZ = aPos.z; }`;
const FS = `#version 300 es
precision mediump float;
in vec2 vUv; in vec4 vColor;
uniform sampler2D uTex; uniform float uAlphaTest;
// Modulate modes multiply the scene by the colour, which ignores alpha: fade toward the
// colour that changes nothing (white for modulate, grey for modulate 2x) where it's clear.
uniform float uNeutral;
// 1: the quads' colours are linear light (an HD PopcornFX effect, SpriteItem.linear): the texture is taken from sRGB to
// linear and multiplied by them, and the result stays linear (ParticleRenderer.drawLinear blends it before the curve).
uniform float uLinear;
// Soft particles (SoftParticles.SoftnessDistance in world units): fade alpha where scene depth lies close behind.
uniform highp sampler2D uSceneDepth;
uniform highp float uSoftness;
uniform highp vec2 uNearFar;
out vec4 outColor;
${FOG_FS}
${SRGB_GLSL}
highp float eyeDist(highp float d, highp float near, highp float far) {
  highp float ndc = 2.0 * d - 1.0;
  return (2.0 * near * far) / (far + near - ndc * (far - near));
}
void main() {
  vec4 t = texture(uTex, vUv);
  if (uLinear > 0.0) t.rgb = srgbToLinear(t.rgb);
  vec4 c = t * vColor;
  if (uSoftness > 0.0) {
    highp float sceneD = texelFetch(uSceneDepth, ivec2(gl_FragCoord.xy), 0).r;
    highp float delta = eyeDist(sceneD, uNearFar.x, uNearFar.y) - eyeDist(gl_FragCoord.z, uNearFar.x, uNearFar.y);
    float f = clamp(delta / uSoftness, 0.0, 1.0);
    c.a *= f * f;
  }
  if (c.a < uAlphaTest) discard;
  vec4 o = uNeutral > 0.0 ? vec4(mix(vec3(uNeutral), c.rgb, c.a), 1.0) : c;
  outColor = vec4(fogged(o.rgb), o.a);
}`;

// HD's PopcornFX quads put together with the picture before its curve (ParticleRenderer.drawLinear): the picture
// before them (uScene, sRGB) brought back before its curve (hdUncurve), times what the blended quads let through
// (uKeep's red: their (1 - a) multiplied; all of it without blended quads, uKeepOn 0), plus the quads' own light over
// black in drawing order (uAdd, linear), then through the curve. Pixels no quad touched keep the picture as it was.
const LINEAR_VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const LINEAR_FS = `#version 300 es
precision highp float; uniform sampler2D uScene; uniform sampler2D uAdd; uniform sampler2D uKeep; uniform float uKeepOn;
out vec4 outColor;
${HD_CURVE_GLSL}
${SRGB_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 scene = texelFetch(uScene, p, 0).rgb;
  vec3 add = texelFetch(uAdd, p, 0).rgb;
  float keep = uKeepOn > 0.5 ? texelFetch(uKeep, p, 0).r : 1.0;
  if (keep > 0.998 && max(add.r, max(add.g, add.b)) < 0.5 / 255.0) { outColor = vec4(scene, 1.0); return; }
  outColor = vec4(linearToSrgb(hdCurve(add * ${HD_EXPOSURE.toFixed(3)} + keep * hdUncurve(srgbToLinear(scene)))), 1.0);
}`;

/** A copy of the picture so far (ParticleRenderer.drawLinear). */
interface PictureCopy { tex: WebGLTexture; width: number; height: number }

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Texture unit of the opaque scene depth texture for soft particles (past terrain-viewer water units 7–12). */
export const SOFT_DEPTH_UNIT = 13;

/** Scene depth texture for soft-particle fading (world-unit fade over eye-space depth delta). */
export interface SceneDepth {
  texture: WebGLTexture;
  near: number;
  far: number;
}

/** Quadratic fade factor (0–1) for a soft particle at depth `fragDepth` in front of `sceneDepth`. */
export function softFade(sceneDepth: number, fragDepth: number, near: number, far: number, softness: number): number {
  if (!(softness > 0)) return 1;
  const delta = eyeDistance(sceneDepth, near, far) - eyeDistance(fragDepth, near, far);
  const f = Math.min(1, Math.max(0, delta / softness));
  return f * f;
}

/** Quads made elsewhere (a PopcornFX effect's, lib/model/popcorn): six vertices each, in this renderer's vertex layout.
 *  `textures`: the pictures by the batches' texture names (missing or null: a soft dot). */
export interface SpriteItem {
  batches: { texture: string; filter: number; quads: Float32Array | number[]; softness?: number }[];
  textures: ReadonlyMap<string, WebGLTexture | null>;
  /** The colours are linear light, as the HD game blends its PopcornFX effects: the textures are taken from sRGB to
   *  linear first, and the quads are blended with the picture's values before its curve (tone.ts; drawLinear). */
  linear?: boolean;
}

const STRIDE = QUAD_STRIDE;

/** Quads drawn together. `quads`: a sprite batch's own array as it was given, or a list of the renderer's. */
interface QuadGroup { tex: WebGLTexture; filter: number; prio: number; quads: Quads | Float32Array; fogged: boolean; linear?: boolean; softness?: number }

/** Draws the particles of many instances. One per WebGL context. */
export class ParticleRenderer {
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  /** The lists a frame's groups are put together in, used again by the next draw (the first `listsUsed` are in use). */
  private readonly lists: Quads[] = [];
  private listsUsed = 0;
  private white: WebGLTexture;

  constructor(readonly gl: WebGL2RenderingContext) {
    this.prog = compile(gl, VS, FS);
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(this.prog, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
    };
    attr("aPos", 3, 0); attr("aUv", 2, 3); attr("aColor", 4, 5);
    gl.bindVertexArray(null);
    this.white = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  }

  /** Numbers for the textures of sprite items, to group their quads by. */
  private textureIds = new WeakMap<WebGLTexture, number>();
  private nextTextureId = 0;
  private soft: WebGLTexture | null = null;

  /** A soft round dot: what a sprite draws with while its picture isn't there (not loaded yet, or one of PopcornFX's
   *  own library pictures, which the game doesn't store). */
  private softTexture(): WebGLTexture {
    if (this.soft) return this.soft;
    const gl = this.gl, n = 32, px = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - (n - 1) / 2, y - (n - 1) / 2) / (n / 2), a = Math.max(0, 1 - d);
      px.set([255, 255, 255, Math.round(255 * a * a)], (y * n + x) * 4);
    }
    this.soft = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.soft);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return this.soft;
  }

  /** Deletes the program, buffer, vertex array and the textures made here. */
  dispose() {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    if (this.soft) gl.deleteTexture(this.soft);
    this.soft = null;
    for (const copy of [this.sceneCopy, this.addCopy, this.keepCopy]) if (copy) gl.deleteTexture(copy.tex);
    this.sceneCopy = this.addCopy = this.keepCopy = null;
    if (this.linearProg) gl.deleteProgram(this.linearProg);
    if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
    this.linearProg = this.emptyVao = null;
    gl.deleteProgram(this.prog);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    gl.deleteTexture(this.white);
  }

  /** Draws after the scene's opaque geometry (depth test on, depth writes off).
   *  `eye`: the camera position (quads face it); `textures`: the GPU textures of the emitters'
   *  model (by texture id; null: not loaded yet, drawn white). `fog`: the map's, over what is drawn (an item with
   *  `fogged: false` stays clear: a weather whose table row says it isn't fogged). */
  draw(viewProj: Mat4, eye: Vec3, items: { particles: ParticleInstance; textures: (WebGLTexture | null)[]; world: Mat4; fogged?: boolean }[], fog?: Fog | null, sprites: SpriteItem[] = [], depth?: SceneDepth | null) {
    const gl = this.gl;
    // Quads grouped by texture, blend mode and soft-particle distance.
    const groups = new Map<string, QuadGroup>();
    this.listsUsed = 0;
    // Ready-made quads (PopcornFX effects): those of one picture and blend mode go in one draw. A group of one batch draws
    // the batch's own array; a second batch's quads go into a copy of it, so a batch is left as it was given (a far view
    // shows a PopcornFX effect's last quads again).
    const ids = this.textureIds;
    for (const it of sprites) {
      for (const b of it.batches) {
        const tex = it.textures.get(b.texture) ?? this.softTexture();
        let id = ids.get(tex);
        if (id === undefined) ids.set(tex, (id = this.nextTextureId++));
        const softness = b.softness ?? 0;
        const key = `sprite|${b.filter}|${id}|${!!it.linear}|${softness}`;
        const g = groups.get(key);
        if (!g) groups.set(key, { tex, filter: b.filter, prio: 0, quads: b.quads instanceof Float32Array ? b.quads : this.list(b.quads), fogged: true, linear: !!it.linear, softness });
        else {
          if (g.quads instanceof Float32Array) g.quads = this.list(g.quads);
          g.quads.append(b.quads);
        }
      }
    }
    for (const it of items) {
      for (const s of it.particles.emitters) {
        if (!s.particles.length) continue;
        const e = s.e;
        const tex = it.textures[e.textureId] ?? this.white;
        const key = `${e.filterMode}|${e.priorityPlane}|${e.textureId}|${it.particles.model.name}|${it.fogged !== false}`;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { tex, filter: e.filterMode, prio: e.priorityPlane, quads: this.list(), fogged: it.fogged !== false }));
        this.quads(g.quads as Quads, s, eye, (e.node.flags & PRE2_FLAGS.modelSpace) !== 0 ? it.world : null);
      }
      for (const s of it.particles.ribbons) {
        if (!s.segments.length) continue;
        // A ribbon draws with its material's first layer; layer blend modes map onto the
        // particles' (none/alpha key/blend/additive/add alpha/modulate/modulate 2x).
        const mat = it.particles.model.materials[s.r.materialId];
        const layer = mat?.layers[0];
        const texId = layer?.textureIds[0] ?? -1;
        const filter = [0, 4, 0, 1, 1, 2, 3][layer?.filterMode ?? 2] ?? 0;
        const prio = mat?.priorityPlane ?? 0;
        const key = `ribbon|${filter}|${prio}|${texId}|${it.particles.model.name}|${it.fogged !== false}`;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { tex: it.textures[texId] ?? this.white, filter, prio, quads: this.list(), fogged: it.fogged !== false }));
        ribbonQuads(g.quads as Quads, s);
      }
    }
    if (!groups.size) return;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.prog, "uViewProj"), false, viewProj);
    gl.uniform1i(gl.getUniformLocation(this.prog, "uTex"), 0);
    gl.activeTexture(gl.TEXTURE0 + SOFT_DEPTH_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, depth?.texture ?? this.white);
    gl.uniform1i(gl.getUniformLocation(this.prog, "uSceneDepth"), SOFT_DEPTH_UNIT);
    gl.uniform2f(gl.getUniformLocation(this.prog, "uNearFar"), depth?.near ?? 1, depth?.far ?? 1000);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const sorted = [...groups.values()].sort((a, b) => a.prio - b.prio);
    const linear = sorted.filter((g) => g.linear);
    const soft = (g: { softness?: number }) => (depth && (g.softness ?? 0) > 0 ? g.softness! : 0);
    if (linear.length) this.drawLinear(linear, fog ?? null, !!depth);
    for (const g of sorted) {
      if (g.linear) continue;
      this.drawGroup(g, particleFog(fog, g.filter, g.fogged), 0, soft(g));
      switch (g.filter) {
        case 1: gl.blendFunc(gl.SRC_ALPHA, gl.ONE); break;
        case 2: gl.blendFunc(gl.ZERO, gl.SRC_COLOR); break;
        case 3: gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR); break;
        default: gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.drawArrays(gl.TRIANGLES, 0, g.quads.length / STRIDE);
    }
    gl.activeTexture(gl.TEXTURE0 + SOFT_DEPTH_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Uploads a group's quads and sets its texture and uniforms (the particle program in use, its vertex array bound);
   *  the caller sets the blend and draws. */
  private drawGroup(g: QuadGroup, fog: Fog | null, linear: number, softness: number) {
    const gl = this.gl;
    gl.bufferData(gl.ARRAY_BUFFER, g.quads instanceof Float32Array ? g.quads : g.quads.view(), gl.STREAM_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    setFog(gl, (name) => gl.getUniformLocation(this.prog, name), fog);
    gl.uniform1f(gl.getUniformLocation(this.prog, "uAlphaTest"), g.filter === 4 ? 0.75 : 0.003);
    gl.uniform1f(gl.getUniformLocation(this.prog, "uNeutral"), g.filter === 2 ? 1 : g.filter === 3 ? 0.5 : 0);
    gl.uniform1f(gl.getUniformLocation(this.prog, "uLinear"), linear);
    gl.uniform1f(gl.getUniformLocation(this.prog, "uSoftness"), softness);
  }

  private sceneCopy: PictureCopy | null = null;
  private addCopy: PictureCopy | null = null;
  private keepCopy: PictureCopy | null = null;
  private linearProg: WebGLProgram | null = null;
  private emptyVao: WebGLVertexArrayObject | null = null;

  /**
   * HD's PopcornFX quads (`groups`, additive or blended), blended with the picture before its curve in linear light,
   * as the HD game draws them into its picture before the curve. we-drive (branch fix-torch-glow-flame, 2026-12-03, HD
   * torch LOth from 500): the editor's torch adds green and blue to the ground round its head (grey net of the ground
   * 191 K, red 261 K) where Studio's sum of linear light onto the finished sRGB picture gave red alone (grey 131 K, red
   * 304 K). The picture is copied, then cleared and the quads drawn twice: their light over black in drawing order,
   * additive ones adding and blended ones mixing (the light they give), then the blended ones multiplying white by
   * their (1 - a) (what they let through); LINEAR_FS puts the copies together. On return the particle program is in
   * use with its vertex array bound, blending and the depth test on, depth writes off.
   */
  private drawLinear(groups: QuadGroup[], fog: Fog | null, hasDepth: boolean) {
    const gl = this.gl;
    const back = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array | null;
    gl.activeTexture(gl.TEXTURE1);
    this.sceneCopy = this.copyPicture(this.sceneCopy);
    gl.activeTexture(gl.TEXTURE0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const soft = (g: { softness?: number }) => (hasDepth && (g.softness ?? 0) > 0 ? g.softness! : 0);
    for (const g of groups) {
      // The fog the quads fade to, before the curve: black for additive ones (particleFog), the fog's colour for blended.
      const f = particleFog(fog, g.filter, g.fogged);
      this.drawGroup(g, f && { ...f, color: f.color.map((c) => hdUntone(srgbToLinear(c))) as typeof f.color }, 1, soft(g));
      if (g.filter === 1) gl.blendFunc(gl.SRC_ALPHA, gl.ONE); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLES, 0, g.quads.length / STRIDE);
    }
    gl.activeTexture(gl.TEXTURE2);
    this.addCopy = this.copyPicture(this.addCopy);
    gl.activeTexture(gl.TEXTURE0);
    const blended = groups.filter((g) => g.filter !== 1);
    if (blended.length) {
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.colorMask(true, false, false, false);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      for (const g of blended) {
        this.drawGroup(g, null, 1, soft(g));
        gl.drawArrays(gl.TRIANGLES, 0, g.quads.length / STRIDE);
      }
      gl.colorMask(true, true, true, true);
      gl.activeTexture(gl.TEXTURE3);
      this.keepCopy = this.copyPicture(this.keepCopy);
    } else {
      // A texture for the sampler all the same (a 1-by-1 one: uKeepOn 0 keeps it from being read).
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.white);
    }
    const prog = (this.linearProg ??= compile(gl, LINEAR_VS, LINEAR_FS));
    gl.useProgram(prog);
    gl.uniform1i(gl.getUniformLocation(prog, "uScene"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "uAdd"), 2);
    gl.uniform1i(gl.getUniformLocation(prog, "uKeep"), 3);
    gl.uniform1f(gl.getUniformLocation(prog, "uKeepOn"), blended.length ? 1 : 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray((this.emptyVao ??= gl.createVertexArray()));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    if (back) gl.clearColor(back[0], back[1], back[2], back[3]);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
  }

  /** The picture so far copied into `old` (made again at another size, or made when null), bound to the active
   *  texture unit. */
  private copyPicture(old: PictureCopy | null): PictureCopy {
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
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
    return copy;
  }

  /** An empty list for a group of this draw, or one that begins with a copy of `floats`. */
  private list(floats?: ArrayLike<number>): Quads {
    const q = (this.lists[this.listsUsed++] ??= new Quads());
    q.length = 0;
    if (floats) q.append(floats);
    return q;
  }

  /** Two triangles per particle (head) and per tail. `modelWorld`: for model-space emitters. */
  private quads(out: Quads, s: EmitterState, eye: Vec3, modelWorld: Mat4 | null) {
    const e = s.e;
    const cols = Math.max(1, e.columns), rows = Math.max(1, e.rows);
    const mid = Math.min(Math.max(e.time, 0.0001), 0.9999);
    const head = e.headOrTail === 0 || e.headOrTail === 2, tail = e.headOrTail === 1 || e.headOrTail === 2;
    const xy = (e.node.flags & PRE2_FLAGS.xyQuad) !== 0;
    let list = s.particles;
    // Blended (not additive) sprites look right only when drawn back to front.
    if (e.filterMode === 0 || e.node.flags & PRE2_FLAGS.sortPrimsFarZ) {
      list = [...list].sort((a, b) => (b.x - eye[0]) ** 2 + (b.y - eye[1]) ** 2 + (b.z - eye[2]) ** 2 - ((a.x - eye[0]) ** 2 + (a.y - eye[1]) ** 2 + (a.z - eye[2]) ** 2));
    }
    // Every particle of the frame comes through here: no array is made for one.
    const c = COLOUR, pos = POS, vel = VEL, toEye = TO_EYE, right = RIGHT, up = UP, m = modelWorld;
    for (const p of list) {
      const t = p.age / e.lifespan;
      const first = t < mid, f = first ? t / mid : (t - mid) / (1 - mid);
      const a = first ? 0 : 1, b = a + 1;
      const scale = lerp(e.segmentScaling[a], e.segmentScaling[b], f);
      const ca = e.segmentColor[a], cb = e.segmentColor[b];
      c[0] = lerp(ca[0], cb[0], f); c[1] = lerp(ca[1], cb[1], f); c[2] = lerp(ca[2], cb[2], f);
      c[3] = lerp(e.segmentAlpha[a], e.segmentAlpha[b], f) / 255;
      for (let i = 0; i < 3; i++) {
        pos[i] = m ? m[i] * p.x + m[4 + i] * p.y + m[8 + i] * p.z + m[12 + i] : i === 0 ? p.x : i === 1 ? p.y : p.z;
        vel[i] = m ? m[i] * p.vx + m[4 + i] * p.vy + m[8 + i] * p.vz : i === 0 ? p.vx : i === 1 ? p.vy : p.vz;
        toEye[i] = eye[i] - pos[i];
      }
      // Camera-facing axes at the particle (or flat on the ground for XYQuad emitters).
      if (xy) {
        // Flat on the ground, the texture's up along the particle's motion (waves face the way
        // they roll); straight up or still: the world's axes.
        const len = Math.hypot(vel[0], vel[1]);
        up[0] = len > 1e-6 ? vel[0] / len : 0; up[1] = len > 1e-6 ? vel[1] / len : 1; up[2] = 0;
        right[0] = up[1]; right[1] = -up[0]; right[2] = 0;
      } else {
        crossUnit(right, UPWARDS, toEye);
        crossUnit(up, toEye, right);
      }
      if (head) {
        const cell = spriteCell(first ? e.headIntervals : e.headDecayIntervals, f);
        quad(out, pos, right, up, scale, scale, cell, cols, rows, c);
      }
      if (tail) tailQuad(out, e, pos, vel, toEye, scale, spriteCell(first ? e.tailIntervals : e.tailDecayIntervals, f), c);
    }
  }
}

/** A particle's tail: a streak from the particle `pos` back along its velocity for `tailLength` seconds, facing the
 *  eye (`toEye`: from the particle to the eye), as two triangles into `out` (9 floats a corner: position, uv, colour).
 *  A model's emitter: `scale` to either side, its texture's v along the streak. A weather's (Weather.slk; weather.ts):
 *  the texture's u along it from the particle (0) to the tail's end (1) and `scale` wide in all: its picture
 *  (rainTail, 32 by 16) is the streak lying along u, bright at its head; drawn as the model's, Studio's classic rain
 *  had 1.4 to 1.9 times the editor's streak widths and lengths on screen (we-drive SD, RLhr and RLlr, branch
 *  fix-rain-grass, 2026-12-02; median width 1.12 against 1.27 px now, length 48 against 51). */
export function tailQuad(out: Quads, e: Pick<ParticleEmitter2, "node" | "tailLength" | "rows" | "columns">, pos: Vec3, vel: Vec3, toEye: Vec3, scale: number, cell: number, color: number[]) {
  const cols = Math.max(1, e.columns), rows = Math.max(1, e.rows);
  const centre = TAIL_AT, along = TAIL_ALONG, side = TAIL_SIDE;
  for (let i = 0; i < 3; i++) {
    along[i] = -vel[i] * e.tailLength;
    centre[i] = pos[i] + along[i] / 2;
  }
  const whole = Math.hypot(along[0], along[1], along[2]), len = whole / 2;
  if (!(len > 0)) return;
  for (let i = 0; i < 3; i++) along[i] /= whole;
  crossUnit(side, along, toEye);
  if (e.node.kind === "weather") quad(out, centre, along, side, len, scale / 2, cell, cols, rows, color);
  else quad(out, centre, side, along, scale, len, cell, cols, rows, color);
}

/** A ribbon as quads from its head (the emitter) back through its segments, newest first;
 *  the texture runs along it by age (u) and across from top to bottom (v), in its cell. */
function ribbonQuads(out: Quads, s: RibbonState) {
  const r = s.r;
  const cols = Math.max(1, r.columns), rows = Math.max(1, r.rows);
  const cu = (s.cell % cols) / cols, cv = Math.floor(s.cell / cols) / rows;
  const points = [...s.segments].reverse().map((seg) => ({ a: seg.a, b: seg.b, u: seg.age / r.lifespan }));
  if (s.head) points.unshift({ a: s.head.a, b: s.head.b, u: 0 });
  const c = s.color;
  const v = (p: Vec3, u: number, across: number) => out.vertex(p[0], p[1], p[2], cu + (u / cols), cv + across / rows, c[0], c[1], c[2], c[3]);
  for (let i = 0; i + 1 < points.length; i++) {
    const p = points[i], q = points[i + 1];
    v(p.a, p.u, 0); v(p.b, p.u, 1); v(q.b, q.u, 1);
    v(p.a, p.u, 0); v(q.b, q.u, 1); v(q.a, q.u, 0);
  }
}

// What the quads of one particle are worked out in, filled anew for each.
const POS: Vec3 = [0, 0, 0], VEL: Vec3 = [0, 0, 0], TO_EYE: Vec3 = [0, 0, 0], RIGHT: Vec3 = [0, 0, 0], UP: Vec3 = [0, 0, 0], COLOUR = [0, 0, 0, 0];
const TAIL_AT: Vec3 = [0, 0, 0], TAIL_ALONG: Vec3 = [0, 0, 0], TAIL_SIDE: Vec3 = [0, 0, 0];
const UPWARDS: Vec3 = [0, 0, 1];

const lerp = (x: number, y: number, f: number) => x + (y - x) * f;

/** The unit vector across a and b into `out` (neither of them); zero when they run the same way. */
function crossUnit(out: Vec3, a: Vec3, b: Vec3) {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0], l = Math.hypot(x, y, z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
}

/** The sprite cell at `f` (0–1) of a part of the life: [start, end, repeat] cycles `repeat` times. */
export function spriteCell(interval: [number, number, number], f: number): number {
  const [start, end, repeat] = interval;
  const n = end - start + 1;
  if (n <= 1) return start;
  const k = Math.max(1, repeat);
  return start + Math.min(n - 1, Math.floor(((f * k) % 1) * n));
}

/** One quad (two triangles) of half-size (w, h) along `right` and `up`, with sprite cell `cell`. */
function quad(out: Quads, c: Vec3, right: Vec3, up: Vec3, w: number, h: number, cell: number, cols: number, rows: number, color: number[]) {
  const u0 = (cell % cols) / cols, v0 = Math.floor(cell / cols) / rows;
  out.quad(c, right, up, w, h, u0, v0, u0 + 1 / cols, v0 + 1 / rows, color);
}
