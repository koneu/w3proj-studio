# PopcornFX effects in Reforged models (MDX `CORN`, `.pkb`)

Research notes, 2026-11-29 (game build of that date). Outcome: **not built**. Studio keeps showing the classic
model's `PRE2`/`RIBB` emitters for a Reforged model whose own effects are PopcornFX
(`app/src/builtin/terrain-viewer/objects.ts` `effects`, `app/src/builtin/model-viewer/index.ts` "classicFx").
This file is what a later attempt can start from. Everything here was read from the game's files themselves with
throw-away scripts; no PopcornFX code or documentation was used (none of the baked format is public, as far as
could be found), and no bytes of the game's files are in the repository.

## Why not

- The `CORN` chunk holds almost nothing but a path: the effect is entirely in the `.pkb`.
- A `.pkb` is a *baked* effect: a serialised object graph whose container is easy to walk (below), but the effect's
  behaviour (spawn count or rate, duration, lifetime, initial velocity, size and colour over life, forces, child
  layers spawned on events) is not stored as values. It is compiled into bytecode for PopcornFX's own VM
  (`CCompilerBlobCache` records), with the constants in a pool and the wiring (which constant or curve feeds
  which particle field) only in the instructions. Reading spawn rate or lifetime means writing a decoder and
  interpreter for an undocumented instruction set from samples. That is a research project, not a timeboxed job.
- What *is* readable without the VM (renderer kind, texture, blend mode, the raw curves) is not enough to drive
  Studio's PRE2 particle system: rate, lifetime, speed and size would all be guesses, and guessed particles would
  look worse than the classic emitters Studio draws now (which are the real classic effect, scaled and placed
  right).

## `CORN` in the MDX (ParticleEmitterPopcorn)

Chunk `CORN`, a list of objects. Each object:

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
| tracks | | `KPPV` visibility (2,328), `KPPE` emission rate (297), `KPPA` alpha (106); each object ends after its tracks (no bytes left in any) |

The scalars look like multipliers on the effect's own values (1.0 = as authored), not values of their own.
The path names a `.pkfx` (PopcornFX's source file); the game stores the baked `.pkb` beside the model at the same
path in the same layer (`War3.w3mod:_HD.w3mod:Abilities/Spells/Human/StormBolt/StormBoltMissile.pkb` for
`StormBoltMissile.pkfx`). No `.pkfx`, `.pkma` (materials), `.pkat` (atlases) or `Popcorn/…` textures are stored.

Counts (that build):

- 2,233 `.pkb` files: 912 under `_HD.w3mod`, 1,253 under `_DE.w3mod`, 68 in the base layer (58 of them cinematics).
- Of the 5,607 HD models (`War3.w3mod:_HD.w3mod:…mdx`), 1,687 have a `CORN` chunk (3,138 objects, 883 distinct effect
  paths); 105 of those also have `PRE2` and 48 `RIBB`. Only 365 HD models have `PRE2` at all: in HD, PopcornFX is
  the particle system. By folder: Units 522, Abilities 340, Buildings 312, Doodads 212, `_Teen.w3mod` 130,
  Objects 104, Environment 65. The 5,982 DE models were not counted.
- Of the 1,443 HD models with `CORN` and neither `PRE2` nor `RIBB`, the classic model at the same path
  (`War3.w3mod:<path>`, what Studio's stand-in reads) has `PRE2` or `RIBB` for 742; for 187 it has none, and 514
  have no classic model at that path (Reforged-only art, `_Teen.w3mod` copies). Those 701 show no effect in Studio.
- Inside the 2,233 `.pkb`: 14,804 renderers, median 4 per file (16 have none, 245 one): 14,575 billboards (in 2,209
  files), 228 ribbons (112 files), one light; meshes named in 24 files. 1,570 files use an atlas (flipbook)
  texture. Textures named: 6,564 under `_DE.w3mod/`, 3,045 under `_HD.w3mod/`, 1,587 under `Popcorn/` (not stored).

## `.pkb` container

All 2,233 files start `11 0b 00 ca 02 05 01 01` (magic, then what looks like a version 2.5.1.1). Little-endian.

| offset | type | meaning |
|---|---|---|
| 0x00 | u32 | magic `0xca000b11` |
| 0x04 | u8 × 4 | version (2, 5, 1, 1) |
| 0x08 | u32 | `0xf7d7` in the 12 files looked at (unknown) |
| 0x0c | u32 | unknown (differs per file, 0x175…0x89a in those 12) |
| 0x10 | u32 | C = number of class names (the first C strings of the string table) |
| 0x14 | u32 | offset of the string table |
| 0x18 | u32 × 2 | zero |
| 0x20 | u32, then (u32 i, u32 n<sub>i</sub>) for i = 1 … C−1 | instance count of class 0, then of each further class with its index |
| 0x20 + 4·(2C−1) | records | up to the string table |
| string table | u32 count, then count × (u8 length, bytes) | class names first, then field names, stream names, texture paths, descriptions; ends at the end of the file |

Sizes run from 216 bytes to 1.5 MB (median 80 KB). A record: `u32 size`, then `size` bytes: `u8 0x20`,
`u32 class` (an index into the string table), `u16 n`, then `n` fields, each `u16 field index` and a value. The value's size depends on the field's type, which
the file does not say; fixed-size values (u32, f32, string index, object index) are 4 bytes, arrays are a u32 count
and the elements. Fields left at their default are not written (indices skip). Walking records by `size` lands
exactly on the string table in all 2,233 files, and the string table ends at the end of the file in all of them.
Classes found beyond the list below, in a few files: `CLayerCompileCacheSpatialLayer` (+`Payload`, 62 files),
`CParticleNodePinIn`/`PinOut` (21/7), `CParticleNodeSamplerData_AnimTrack` (1).

Classes seen (one effect, StormBolt's missile, as an example of counts): `CParticleEffect` 1,
`CParticleAttributeList` 1, `CParticleAttributeDeclaration` 2 (the effect's inputs: name, description, default,
range), `CLayerGraphCompileCache` 1 (+ `_EntrySlot`, `_EventSlot`, `_LayerSlot`), `CLayerCompileCache` 16 (one per
layer: its particle fields and samplers), `CLayerCompileCacheField` 130 (a particle stream field: name such as
`n37__Size`, `n37__Color`, `LifeRatio`, type, size), `CLayerCompileCacheSampler` 21,
`CParticleNodeSamplerData_Curve` 14, `_Shape` 5, `_Turbulence` 1, `_EventStream` 1, `CLayerCompileCacheEvent` 33,
`…EventPayload` 77, `CCompilerBlobCache` 50 (bytecode), `CCompilerBlobCacheExternal` 312,
`…EntryPoint` 50, `…FunctionDef` 200, `…FunctionArg` 515, `CLayerCompileCacheAttrib` 7,
`CLayerCompileCacheRenderer` 6, `…RendererParticleInput` 35, `…RendererProperty` 134.

What could be read:

- **Renderer** (`CLayerCompileCacheRenderer`): field 1 = its particle inputs (record ids), field 2 = its properties
  (record ids), field 3 = the material (string index, e.g. `Popcorn/Library/PopcornFXCore/Materials/Default_Billboard.pkma`,
  `Default_Ribbon.pkma`).
- **Renderer property**: field 0 = name (string index): `GeometryBillboard`/`GeometryRibbon`/`GeometryLight`, `Transparent`,
  `Diffuse`, `Atlas`, `Emissive`, `BillboardingMode`, `Transparent.Type`, `Transparent.SortMode`, …; field 1 = the
  value for enums and numbers (u32); field 3 = a string value (index), e.g. `Diffuse.DiffuseMap` →
  `_HD.w3mod/Textures/FX/Flare/FlareSimple_BW.tif`. A `.tif` named there is stored as `.dds` at that path in that layer
  (`War3.w3mod:_HD.w3mod:Textures/FX/Flare/FlareSimple_BW.dds`); `Popcorn/Textures/…` ones are not stored.
- **Renderer particle input**: field 0 = which input (Position, Size, Color, …, a small number), field 1 = the
  stream field it reads; field 3 = its name string (`n10__Position`).
- **Curve** (`CParticleNodeSamplerData_Curve`): field 7 = two i32 (unknown), field 9 = dimension (absent = 1; 4 for
  RGBA), field 10 = u32 count + key times (f32, 0…1), field 11 = u32 count + values (count × dimension f32), field 12 =
  u32 count + tangents (2 × dimension f32 per key; Hermite, presumably). Which particle field a curve drives, and over
  what (life ratio, effect age, a random number), is only in the bytecode, by way of `__sampler_N` externals.
- **Bytecode** (`CCompilerBlobCache`): a header of counts, a constant pool stored as 8-lane splats (each constant
  eight times: 1.0, 0.5, 30.0, 360.0, 0.3, …), then the instructions (bytes such as `43 …`, `53 02 …`, `4e …` that
  repeat with operands), then lists of record ids for its externals (`CCompilerBlobCacheExternal`: a name such as
  `LifeSpan`, `SpawnCount`, `Flux`, `EmittedCount`, `FirstSpawnDelay`, `scene.dt`, `effect.age`, `__sampler_0`, a type
  `float`/`float3`/`int2`/`bool`, a size) and function defs (`kick`, `generate`, `duration`, `initPayload`).

## The blocking unknowns, in order

1. The VM's instruction set: opcode, operand layout and meaning, enough to evaluate the spawner script (`duration`,
   spawn count or flux) and the spawn script (`LifeSpan`, initial size, colour, velocity) for constants and simple
   expressions (random ranges, curve samples).
2. Which external each `CCompilerBlobCache` belongs to (spawner, spawn, evolve, event) and how layers chain by events
   (`__e_OnDeath`, `__e_Trail`, `__e_Child`).
3. Per-property value types of the renderer properties beyond field 1 / field 3 (colours, floats, atlas
   subdivisions), and the `Transparent.Type` enum (additive, alpha, …) needed to pick a blend mode.

A later attempt could start with the small effects (the selection marker,
`Abilities/Spells/Other/SelectionMarker/SelectionMarker.pkb` in `_DE.w3mod`, is 26,858 bytes with 4 layers and 2
billboard renderers) and compare their constants against the look in the game. The files can be listed and read with `w3proj game ls .pkb` and `w3proj game cat <full path>`; the
counts above came from throw-away scripts over those (about 30 minutes for all HD models).
