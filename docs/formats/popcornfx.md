# PopcornFX effects in Reforged models (MDX `CORN`, `.pkb`)

Reforged (HD/DE) models keep their particle effects outside the model: a `CORN` chunk names a PopcornFX effect, and the
game stores that effect baked as a `.pkb` file. Studio reads both, runs the effect's own scripts and draws the result
(`app/src/lib/model/popcorn/`: `pkb.ts` the container, `effect.ts` the effect, `vm.ts` the script interpreter, `sim.ts`
the simulation and its quads, `instance.ts` a model's emitters; drawn by `lib/model/particles.ts`).

Everything here was worked out from the game's files themselves (2,233 `.pkb`, game build of 2026-11-29): no PopcornFX
code, SDK or documentation of the baked format was used, nothing of the game is linked or loaded, and no bytes of the
game's files are in the repository. Meanings were found by walking all files (every count below is over all 2,233),
by the names the files carry (field, function and property names are stored as text) and by what a script must mean for
its effect to make sense. What is certain and what is a guess is said per item.

## `CORN` in the MDX (ParticleEmitterPopcorn)

Chunk `CORN`, a list of objects (`mdx.ts` `readPopcornEmitter`, `Model.popcorn`). Each object:

| field | type | seen in the game's HD models (3,138 objects) |
|---|---|---|
| inclusive size | u32 | |
| node | the usual MDX node (`flags` 0x1000 = particle emitter; 276 have 0x41000) | |
| life span | f32 | 1.0 (40 have 0.0) |
| emission rate | f32 | 1.0 (123 have 0.0) |
| speed | f32 | 1.0 (36 have 0.0) |
| colour | f32 × 3 | (0,0,0) 1,355, (1,1,1) 1,783 |
| alpha | f32 | 1.0 (124 have 0.0, one 0.4) |
| replaceable id | u32 | 0 (one has 1) |
| path | char[260] | the effect, `….pkfx` (3,111; 26 hold a folder or a path without an ending, one is empty) |
| animation visibility guide | char[260] | sequence names to on/off, e.g. `Always=off, Birth=on`, `Always=on, Death=off, Decay=off` (spelling and case vary: `always=On`, `Alwyas=on`, `Allways=off`, stray spaces) |
| tracks | | `KPPV` visibility (2,328), `KPPE` emission rate (297), `KPPA` alpha (106); each object ends after its tracks |

The path names a `.pkfx` (PopcornFX's source file); the game stores the baked `.pkb` at the same path in the art set's
layer (`War3.w3mod:_HD.w3mod:Abilities/Spells/Human/StormBolt/StormBoltMissile.pkb`). No `.pkfx`, `.pkma` (materials),
`.pkat` (atlases) or `Popcorn/…` textures are stored.

How Studio uses it (`instance.ts`):

- The effect runs while the emitter is visible: the guide allows the current animation (an animation's own entry, which
  also counts for its numbered variants, wins over `Always`; no guide: on) and the `KPPV` track, if any, is above 0.
  Turning visible starts the effect anew; turning invisible stops it (its scripts then let their particles end). When
  the animation comes round again and nothing of the effect is alive (a one-shot), it starts again.
- The numbers go to the effect as attributes its scripts read: emission rate (the `KPPE` track's value if there is a
  track) → `Game.EmissionRateMultiplier`, life span → `Game.LifespanMultiplier`, speed → `Game.SpeedMultiplier`, alpha
  (`KPPA`) → the alpha of `Game.ColorMultiplier`, the team colour → `Game.TeamColor`, the emitter's scale →
  `Game.Scale`. A value of 0.0 without a track is taken as "not set" (1): **a guess** (those emitters would otherwise
  never show; what the game does with them wasn't measured). The emitter's colour isn't used (it is (0,0,0) for 43% of
  the emitters, which can't be a multiplier).
- The emitter stands at its node's pivot, turned as the node is.

## `.pkb` container

All 2,233 files start `11 0b 00 ca 02 05 01 01` (magic, version 2.5.1.1). Little-endian.

| offset | type | meaning |
|---|---|---|
| 0x00 | u32 | magic `0xca000b11` |
| 0x04 | u8 × 4 | version (2, 5, 1, 1) |
| 0x08 | u32 × 2 | unknown |
| 0x10 | u32 | C = number of class names (the first C strings of the string table) |
| 0x14 | u32 | offset of the string table |
| 0x18 | u32 × 2 | zero |
| 0x20 | u32, then (u32 i, u32 n<sub>i</sub>) for i = 1 … C−1 | instance count of class 0, then of each further class with its index |
| 0x20 + 4·(2C−1) | records | up to the string table |
| string table | u32 count, then count × (u8 length, bytes) | class names first, then field names, type names, function names, texture paths; ends at the end of the file |

A record: `u32 size`, then `size` bytes: `u8 0x20`, `u32 class` (a string index), `u16 n`, then `n` fields, each a
`u16 field number` and a value. The value's size depends on the field's type, which the file doesn't say; fields left
at their default are not written. A reference to a record is its index in file order **plus one**. Walking records by
`size` lands on the string table in all files. `pkb.ts` holds the field types of the classes it reads (`SCHEMA`); a
class it doesn't know is skipped by its size, a field it doesn't know ends that record only.

Value types seen: u32 / i32 / f32 (4 bytes), u8 (flags), 3 × f32, 16 raw bytes (a value of up to four lanes), an array
(u32 count, then u32 or f32 each), arrays of 8, 12 or 16 bytes an element. A localized text is an array of
(`gne\0`, string index).

### The classes that matter

- **CLayerGraphCompileCache**: 2 = layer slots, 3 = event slots (1 = entry slots).
  - **…_LayerSlot**: 0 = its CLayerCompileCache.
  - **…_EventSlot**: 0 = the event's name, 1 = the layer (slot index) that raises it (absent: 0; −1: nobody, the
    effect's start), 2 = the layers (slot indices) it spawns particles in.
- **CLayerCompileCache** (a layer: one kind of particle): 2 = fields, 5 = events it raises, 7 = samplers,
  8 = renderers, 9 = the script run every step for each particle, 10 = scripts: the first is run once for a new
  particle; the others (their blob field 1 is 3 or 4) compute what 9 does in other arrangements (uniform values in
  registers of their own) and aren't needed. 12 = the event that spawns this layer's particles (its payload list).
- **CLayerCompileCacheField**: 0 = name (`self.lifeRatio`, `self.invLife`, `n18__Position`, `internal_36c940dd`, …),
  1 = type (1 bool, 25 int, 26 int2, 27 int3, 31 float, 32 float2, 33 float3, 34 float4, 36 quaternion), 2 = bytes.
- **CLayerCompileCacheSampler**: 0 = name (`__sampler_0`, `EventStream`), 1 = its data record.
- **CLayerCompileCacheEvent**: 0 = name (`Signal`, `__e_Child`, `__e_OnDeath`, `__e_Trigger`), 2 = payload
  declarations, 3 = payload bytes. **…EventPayload**: 0 = name (`Position`, `Orientation`, `Size`, `Color`,
  `Velocity`, `EmittedCount`, `LifeRatio`, `LifeSpan`, `SpawnCount`, `Flux`, `FirstSpawnDelay`), 1 = type, 2 = bytes.
- **CCompilerBlobCache** (a script): 2 = the blob (below), 3 = externals, 4 = functions, 5 = entry point.
  - **…External**: 0 = name, 1 = type name (`float`, `float3`, `int2`, `bool`, `pCtxS`, `RandCtx`,
    `samplerCurve1C`, `particleEvent`, …). A name that is a field of the layer is that field; `scene.dt`,
    `scene.time`; `__a_<name>` an attribute of the effect; `__sampler_N` a sampler; an event's name.
  - **…FunctionDef**: 0 = name, 1 = the external it belongs to (absent: a free function), 3 = arguments.
- **CLayerCompileCacheRenderer**: 1 = particle inputs, 2 = properties, 3 = material (`…/Default_Billboard.pkma`,
  `Distortion_Billboard.pkma`).
  - **…RendererParticleInput**: 0 = which (0 position, 1 size, 2 enabled, 4 axis, 5 normal, 6 rotation, 7 size as
    two numbers, 9 and 10 a ribbon's ids; 100 and up are the material's, named by 2: `Color`, `TextureID`,
    `UVOffset`, …), 1 = the layer's field (index).
  - **…RendererProperty**: 0 = name, 1 = value type (0 a feature, 1 bool, 3 int, 4 int vector, 7 float, 12 a
    picture's path), 2 = the value (16 bytes: ints or floats; a feature or bool that is on is all ones; absent: the
    default, which is 0 for the two below), 3 = a string value.
    `GeometryBillboard` / `GeometryRibbon` / `GeometryLight` (14,575 / 228 / 1): the kind.
    `Diffuse.DiffuseMap`: the picture, e.g. `_HD.w3mod/Textures/FX/Flare/FlareSimple_BW.tif`, stored as `.dds` at
    `War3.w3mod:_HD.w3mod:Textures/FX/Flare/FlareSimple_BW.dds`; 1,587 name `Popcorn/…` pictures the game doesn't have.
    `Transparent.Type`: 0 or absent additive (11,658 + 445, nearly all with `_BW` pictures), 1 additive without alpha,
    2 alpha blend (smoke, dust), 3 premultiplied: **the names are a reading of which pictures use which value**.
    `BillboardingMode`: absent faces the screen, 1 the camera position, 2 a quad along its axis, 3 and 4 the same
    with rounded ends (the size added to the length), 5 in the plane of its normal: read off which inputs each value
    comes with (2–4 with an axis, 5 with axis and normal).
    `Atlas` with `Atlas.SubDiv` (columns, rows): a flipbook whose cell is the `TextureID` input.
    `EnableSize2D`, `SoftParticles`, `AlphaRemap`, `Emissive`, `Lit`, …: not used by Studio.
- **CParticleAttributeDeclaration**: 0 = name (`Game.Scale`, `Game.TeamColor`, `Game.ColorMultiplier`,
  `Game.TargetPosition`, `Weather.TileCenter`, `RadialAccel`, …), 1 = type, 13 = default (16 bytes).
- **CParticleNodeSamplerData_Curve**: 9 = values per key (absent: 1), 16 = key times, 17 = values, 18 = slopes: per
  key the incoming slopes of all values, then the outgoing, each already multiplied by the length of the segment on
  that side (so a segment is a plain cubic Hermite of its two values, the first key's outgoing and the second's
  incoming slope: held by 2,025 of 2,844 three-key colour curves, the rest have a kink at the key). 14 = 2 (192
  curves): taken as straight lines.
- **CParticleNodeSamplerData_Shape**: 15 = type (absent box, 1 sphere, 2 sphere with a scale, 3 cylinder, 4 capsule,
  5 cone, 6 mesh), 13 = position, 14 = angles (degrees), 16 = box size, 17 = radius, 18 = inner radius, 20 = height,
  22 = scale, 23 = the mesh. Stored as authored, **y up**, while the scripts' own constants are baked z up
  ((x, y, z) → (x, −z, y): a baked `(0, −0, 0.5)` gives it away): a sampled point is turned the same way. Where in a
  shape points fall (volume or surface) is **a guess** (volume; between the two radii).
- **CParticleNodeSamplerData_EventStream**: 10 = event times (the root layer fires `Signal` at these).
- **CParticleNodeSamplerData_Turbulence**: 11 = strength, 12 = scale, more: **not decoded**; Studio puts a smooth field
  of that strength and reach in its place (403 samplers).

## The scripts

A blob (field 2 of CCompilerBlobCache, an array of u32) is nine u32, the constants, the code:

| u32 | meaning |
|---|---|
| 2 | bytes of constants (a multiple of 32) |
| 3 | bytes of code |
| 6, 7, 8 | how many registers of the three files (uniform, per-batch, per-particle) |
| others | zero or unknown |

A constant is 32 bytes: its lanes over and over (a float 8 times, a float3 as x y z x y z x y, a float4 twice); ints
and bools (all ones: true) likewise. A spawner's carry is an int2 whose first lane holds a **float's bits**.

Code is straight-line (no jumps): all 84,837 scripts of the game decode with the eleven opcodes below, to their last
byte. An operand is 4 bytes: `u16 index`, `u8 kind` (0 constant, 0x10 constant too, 1 / 2 / 3 a register of one of the
three files, 0xff none), `u8 type` (the field type plus one: 0x20 float, 0x21 float2, 0x22 float3, 0x23 float4, 0x25
quaternion, 0x1a int, 0x1b int2, 0x1c int3, 2 bool, 4 bool3, 0 a context or sampler handle).

| opcode | layout after it | meaning |
|---|---|---|
| 0x43 | dst, u16 external | load an external (a particle field, `scene.dt`, an attribute, a handle) |
| 0x44 | src, u16 external | store into a particle field |
| 0x4a | dst, src | float4 ↔ quaternion (a copy) |
| 0x4b | dst, src | int or bool → float |
| 0x4c | u8 n, dst, n+1 sources | a vector from parts (float4 from float3 and float, …) |
| 0x4d | u8 lo, u8, u8 hi, dst, src | swizzle; the code is `lo` and the low 4 bits of `hi` |
| 0x4e | u8 op, dst, a, b | 0 + · 1 − · 2 × · 3 ÷ · 4 remainder (ints) · 5 negate · 8 and · 9 or · 11 not · 12 < · 13 ≤ · 14 > · 15 ≥ · 16 = · 17 ≠ (b is "none" for 5 and 11) |
| 0x4f | u8 op, dst, a | 0 sqrt · 1 1/sqrt · 7 (sin, cos) as a float2 · 13 exp · 17 1/x · 18 abs · 19 sign · 22, 23 fractional part · 24 clamp to 0…1 · 49 all (bool3 → bool) · 51 is finite · 36 and 44: below |
| 0x50 | u8 op, dst, a, b | 25 power · 27 min · 28 max · 29 dot · 30 cross |
| 0x51 | u8 0, dst, a, b, t | lerp |
| 0x52 | dst, a, b, condition | b where the condition holds, else a |
| 0x53 | u8 flags, u16 object external (0xffff none), u16 function, u8 n, dst, n × (u8, operand) | call a function of the runtime by name |

Swizzle code: the components as a number in bijective base 6, less one: x, y, z, w, the constant 0 and the constant 1
are the digits 1 to 6, the first component the lowest digit. So `.x` is 0, `.xxx` 42, `.xyz` 120, `.xy` 12, `.xxxx`
258, `.www` 171, `.111x` 473, `.xxx1` 1338: every code in the game's files reads as a swizzle of the
right width for its destination.

How sure: the arithmetic, logic, select, lerp, min/max, dot, sqrt, 1/x, exp, clamp and swizzles are certain (each is
used in a pattern with one reading: `lifeRatio + dt × invLife`, `v × 1/sqrt(dot(v, v))`, `exp(−dt × k)`, `x ÷ dt` unless
`dt = 0`, …). The comparison order 12–15 follows `age ≤ duration`, `lengthSquared < 1e-24`, `count > 1` and
`lifeRatio ≥ 1`. 22 and 23 both turn a growing time into a looped cursor for a curve (how they differ, perhaps for
negative numbers, isn't known). **Guesses**: 36 (3 uses, float3 of angles) as sine, 44 (9 uses, in
`1 − f(k × dt)`) as exp(−x).

### Functions (the 70 names of the game's files)

Decoded and run by `sim.ts`:

- `rand(a, b, ctx)`: evenly between a and b, per lane. `vrand`: a random direction (**its distribution is a guess**).
- `sample` of a curve (the cursor), `samplePosition` of a shape, `sample` of a turbulence (the stand-in above).
- `effect.isRunning`, `effect.age`, `effect.position`, `effect.axisSide/Forward/Up`, `scene.dt`, `scene.time`.
- `self.kill(condition, ctx)`. A particle also ends when its `self.lifeRatio` reaches 1: the runtime adds
  `dt × self.invLife` before the script runs (the scripts only read it; the root layer writes it itself).
- `xform_l2w_f_masked(v, mask, ctx)` and `_d_` (a direction), `w2l` (the inverse), `w2w` (nothing): local space to the
  world. Mask bit 1 moves, 2 turns, 4 scales (17 = place only, 19 = turn and place, 18 = turn a direction). "Local" is
  the emitter, or for a particle spawned by an event with a `Position` (and `Orientation`) payload, that place.
- `generate(carry, amount, per, 0, 1, ctx)` → int3: `amount ÷ per` more particles are due (`dt × rate ÷ 1`, or a
  distance moved ÷ a spacing); the carry keeps the fraction and the count so far; the third lane is how many now.
  `EventStream.generate(carry, previous age, age, …)`: how many of the stream's times were passed.
  `EventStream.duration`. `trigger(condition, moment, ctx)`: one particle when the condition holds. The second
  argument is no count: it is 1 in the game's constant calls, and RainLightSplash passes how far through its move a
  drop hit the ground (a fraction below 1), where a count would spawn no splash at all.
- `scene.intersect(start, direction, length, enabled, filter, ctx)` → float4 (normal, distance; an endless distance is
  no hit), in the effect's world space: the start and direction of a particle's move this step. Studio answers it
  against the terrain (`scene.ts`): the ground, or water drawn above it, marched in quarter-cell steps and halved down
  to the crossing; a move that starts under the surface hits nothing. RainLightSplash's drops die where they hit and
  spawn a ring and droplets there (`popcorn.game.test.ts`). Only the terrain view gives effects a scene (the model
  viewer has no ground).
- `initPayload` → `buildPayloadElement(generated, value before, value now, kind, ctx)` → `appendPayload(payload,
  index, element)` → `kick(payload, …)` on an event: spawns in the event's layers. A spawned particle gets each value
  between "before" and "now" by its place in the step. `extractPayloadElement…(index, ctx)` in the spawned layer's
  first script reads by **its own** payload list; the values are matched to the sender's **by name** (a reading of
  one layer fed by senders with different lists). Kind 0x300 is the running count (`EmittedCount`).
- `hsv2rgb`, `rgb2hsv` (hue 0…1: the scripts shift it by ±0.03), `rotate(v, quaternion)`, `radians.rotate(v, axis,
  angle)`, `scene.orientation_f_norm(direction)` (the turn from "forward", y, to a direction), `orientation_axis…`,
  `orientation_mult`, `view.position`, `view.distance`.

Stand-ins (the effect runs, this part of it doesn't do what the game does):

- A shape's `intersect`/`project`: never hit. `scene.intersect` sees only the terrain (no doodads, units or
  buildings).
- Spatial layers (`closestF3`, `insert`, 62 files): nothing is ever near.
- `sample` of a spectrum or animation track (5 calls), `sampleNormal`, `samplePCoords` and kin (80): zero.
- `_pksi_War3.HasTeleported_SI`: no.

## What Studio draws, and what it doesn't

- Units: 1 of PopcornFX's is **100 of the game's** (`sim.ts` `UNIT`): an aura's ground ring has a size of 0.55 and
  lies 0.15 above its emitter, gravity is (0, 0, −10), a torch's flames are 0.1–0.2. A billboard's size is its
  half-width. The whole effect is scaled by its emitter's matrix (the placed object's scale times the emitter node's):
  places, sizes, speeds and gravity (`PopcornSim.step` runs it in units of 100 × that scale). The HD torch `LOth`'s
  emitter sits on a node scaled 0.5 and its scripts never read the scale, yet the World Editor's flame is half the
  effect's own size; torches placed at the type's 0.8 and 1.2 show flames in that ratio (we-drive, HD, game view,
  2026-12-02, `make-torch-necro.mjs`). (An earlier reading, 2026-11-29, took a torch stored at scale 2 as scale 2: the
  editor draws it at its type's most, 1.2.) `Game.Scale` is handed to the scripts as 1, so a script that multiplies
  by it isn't scaled twice. Of the 912 HD effects, 153 name it somewhere in their bytes but only 5 layer scripts read
  it (Hero_Glow, Infernal, IcecrownObeliskTeamColor, OgreCastFX AttackSlam and Spell); Hero_Glow multiplies its
  sizes by it, so its glow grows with the scale as before, now with its 17-unit offset too (not compared).
- Blending (HD views, `SpriteItem.linear`): a quad's texture is taken from sRGB to linear light and multiplied by its
  colour, and the quads are blended with the picture before its curve (particles.ts `drawLinear`): the picture is
  brought back before the curve (`hdUncurve`), the quads' light over black in drawing order (additive ones adding,
  blended ones mixing) is added times the exposure (HD_EXPOSURE), what the blended ones let through multiplies the
  picture, and the sum goes through the curve. The classic view, the model viewer and HD weather keep the colours as
  they are. The torch at scale 1 from 500 away (`we:-1024,-512,500`, a 160 × 240 box round the head, net of the same
  map without torches, 16 frames, branch fix-torch-glow-flame, 2026-12-03): editor red 261, green 94, blue 218, grey 191
  thousand; Studio adding linear light onto the finished sRGB picture 304, 17, 72, 131 (the glow and smoke only
  reddened the ground), blended before the curve 337, 117, 157, 204 (without the exposure 526, 230, 222, 326). Over the
  head (rows 190–230) the editor's grey is 138 and Studio's 132; with quadratic soft particles
  (`SoftParticles`, `SoftnessDistance` × `UNIT` in world units, faded against ground and non-tinted opaque
  models via `renderer.ts` `drawSoftDepth`), the glow disc is no longer drawn over the torch's pole and cup
  (branch fix-hd-soft-particles, 2026-12-04; red/green/blue/grey from 500: editor 258.3, 94.1, 219.0, 190.5 K;
  Studio 298.3, 96.9, 149.7, 181.6 K; cup rows 240–259 dropped from 23.0 K to 8.0 K red against editor
  2.6 K, grey 9.9 against 9.8 K).
- Billboards (every mode, flipbooks, rotation in degrees) and ribbons (a strip through a layer's particles in spawn
  order) with additive or alpha blending, through the classic particles' renderer. Colours above 1 (the effects are
  authored for HDR) saturate. A picture the game doesn't store (`Popcorn/…`) is a soft dot.
- Not drawn: distortion materials (103 renderers), the one light, meshes (24 files), alpha remap,
  motion vectors, lighting of particles.
- Of the 2,233 files, all are read whole (no script fails to decode); 2,208 have something Studio draws, and 2,162
  show quads within three seconds of starting when played alone (`sim.ts` over each; the others wait for a trigger,
  a target or a later time).
- The model viewer and the terrain view prefer a model's PopcornFX effects; a Reforged model none of whose effects can
  be read still gets the classic model's emitters as a stand-in, as before. The terrain view reads only the effects
  an emitter's guide allows in the animations placed objects stand in (a gold mine's four are for its birth, death
  and work: none is read, and it keeps its stand-in), and runs those of the 48 placed models nearest to what the
  camera looks at. The model viewer reads them all (any animation can be picked).
- Of the 5,607 HD models, 1,687 have `CORN` (3,138 emitters; 3,075 name a `.pkb` the game has, 3,046 one Studio
  draws). 814 of them showed no effect before (no emitters of their own and no classic model with some): 801 now
  draw theirs. 748 showed the classic model's emitters: 743 now draw their own effects instead. The 125 with classic
  emitters of their own draw both.

Limits (`sim.ts`): 600 particles a layer, 200 a spawn, 8 million script instructions a step for one effect. What it
costs: over all 2,208 drawable effects a step takes 0.09 ms on average (Node, one effect alone); the terrain view on
a melee map in HD from the game's camera ran 48 models' effects (764 quads) in 7.8 ms a frame (debug build).

The files can be listed and read with `w3proj game ls .pkb` and `w3proj game cat <full path>`.
