# Agent notes for this W3Proj Studio project

This folder is a Warcraft III project of W3Proj Studio, unpacked into files that Git can version. Edit the files here,
then `w3proj pack` builds the map. Do not edit a packed `.w3x` / `.w3m` / `.w3n`; edit the project.

## Layout

- `w3proj.toml`: the project's settings (pack output, raw files, checks). `header.bin` (if there): the map file's header.
- `map/`: the map's files; this is all that goes into the packed map.
  - `war3map.w3i.json`: map info (name, players, forces, flags). Other `*.json` / `*.txt` files are the readable form of
    the map's binary files (`war3map.doo.json` doodads, `war3mapUnits.doo.json` units and items, `war3map.w3r.json`
    regions, `war3map.w3c.json` cameras, `war3map.w3s.json` sounds, `war3map.imp.json` import list), and
    `*.w3u.json`, `*.w3t.json`, `*.w3a.json`, ... are object data (units, items, abilities, ...).
  - `war3map.wts`: the map's string table. Other files refer to its entries as `TRIGSTR_<number>`.
  - `terrain/`: the terrain in subterrains (rectangles). `terrain/terrain.json` has the canvas and the rectangles,
    `terrain/<folder>/terrain.txt` one subterrain's corners, `doodads.json`, `units.json` and `regions.json` the objects
    placed in it. Split and merge with `w3proj terrain split` and `w3proj terrain merge`.
  - `triggers/`: the triggers, one file per trigger (`.gui.json` GUI, `.j` / `.lua` / `.vjass` custom text, `.comment.json`),
    in folders; `triggers/triggers.json` is the root (script language and mode), `order.txt` the order in a folder.
  - `war3map.j` / `war3map.lua` is the map script. With `"script": "generated"` in `triggers/triggers.json` it is made
    from the triggers and lives in `.w3proj/derived/`, not in `map/`.
- `.w3proj/`: tool state. `.w3proj/derived/` and `.w3proj/derived-from.json` are local, ignored by Git.
- `build/`: pack output, ignored by Git.

## Derived files: do not edit by hand

- `war3map.wpm` (pathing), `war3map.shd` (shadows) and `war3mapMap.blp` (the minimap) are made from the terrain and
  the doodads. After you change `war3map.w3e*`, `terrain/`, or the doodads, make them again with `w3proj rebuild`.
- A generated `war3map.j` / `war3map.lua` is made from the triggers (`w3proj rebuild --only script`); change the
  triggers, never the generated script. A script kept in `map/` (`"script": "kept"`) is yours to edit.
- Everything in `.w3proj/derived/` and `.w3proj/derived-from.json`.

## Rules

- `war3map.wts`: never change the numbers (`TRIGSTR_<n>`) by hand, other files point at them. Change a string's text
  only; a new string takes the next free number.
- Keep every file's `format` tag (`"w3proj.<name>/<n>"`) and the JSON's structure; a file that doesn't parse or
  doesn't follow its schema is refused when packing.
- Keep objects' creation numbers (`gg_unit_..._0012`) unique: `w3proj terrain check` lists duplicates and
  `w3proj terrain fix-ids` repairs them.

## After every edit

1. `w3proj rebuild <project>` makes the derived files again.
2. `w3proj check <project>` runs the Problems checks (and the melee checks); fix errors before you pack.
3. `w3proj pack <project>` builds the map (`build/` by default, `-o` names another file).

`w3proj --help` lists everything; `w3proj <command> --help` the flags. A running W3Proj Studio also serves the same
project to AI clients over MCP (`w3proj mcp`); its `read_guide` tool has guides for terrain, melee maps, spells and
more. That is for live work in the app: with only files, use the commands above.

## Where the formats are

In the W3Proj Studio repository: `docs/schemas/README.md` (a JSON Schema for each project file),
`crates/w3proj/formats/README.md` (the binary formats), `docs/terrain-subterrains-spec.md` (the split terrain) and
`docs/trigger-folders-spec.md` (the trigger folders).
