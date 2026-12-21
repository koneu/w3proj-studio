//! The agent file (`AGENTS.md`) in a project's root: what an AI agent (or a new team member) needs to know before it
//! edits the project's files. One template, here, for every writer: a new map or campaign (`project::create`) and an
//! unpack that makes a project (`project::write_files`, the top project only; a chapter map is no project of its own).
//!
//! It is written only when absent: a file the user edited or deleted-and-replaced is never touched, and sync, rebuild
//! and pack never rewrite it. The one exception is `w3proj terrain split` / `merge` (`refresh`): they change what the
//! text says about the terrain, so a file that is still exactly a generated text, of this version or an earlier one,
//! becomes the new layout's text; any other file stays as it is. It is an ordinary tracked file of the project's root (not ignored). Pack reads only
//! `map/` (and `maps/<chapter>/map/`), so it never goes into the map.
//!
//! Every command named in the text exists in the CLI (`crates/cli/tests/agent_file.rs` checks the text against
//! `w3proj --help`).

use std::path::Path;

use crate::project::{there, write_atomic};
use crate::Result;

/// The file's name. `AGENTS.md` is the cross-tool convention; no `CLAUDE.md` is written next to it.
pub const FILE: &str = "AGENTS.md";

/// Which folder layout the text describes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A map project, terrain in `map/war3map.w3e.txt`.
    Flat,
    /// A map project whose terrain is split into subterrains (`map/terrain/`).
    Split,
    /// A campaign: chapter maps as projects under `maps/`.
    Campaign,
}

impl Kind {
    /// The kind of an existing project folder (what the layout is now).
    pub fn of(project: &Path) -> Result<Kind> {
        if crate::project::is_campaign_project(project)? {
            Ok(Kind::Campaign)
        } else if crate::terrain_layout::is_split_on_disk(&project.join(crate::project::MAP_DIR))? {
            Ok(Kind::Split)
        } else {
            Ok(Kind::Flat)
        }
    }
}

const HEAD: &str = "# Agent notes for this W3Proj Studio project

This folder is a Warcraft III project of W3Proj Studio, unpacked into files that Git can version. Edit the files here,
then `w3proj pack` builds the map. Do not edit a packed `.w3x` / `.w3m` / `.w3n`; edit the project.

";

const MAP_LAYOUT: &str = "## Layout

- `w3proj.toml`: the project's settings (pack output, raw files, checks). `header.bin` (if there): the map file's header.
- `map/`: the map's files; this is all that goes into the packed map.
  - `war3map.w3i.json`: map info (name, players, forces, flags). Other `*.json` / `*.txt` files are the readable form of
    the map's binary files (`war3map.doo.json` doodads, `war3mapUnits.doo.json` units and items, `war3map.w3r.json`
    regions, `war3map.w3c.json` cameras, `war3map.w3s.json` sounds, `war3map.imp.json` import list).
  - `objects/`: the object data (units, items, destructables, doodads, abilities, buffs, upgrades), one file per object:
    `objects/<kind>/custom/<id>.json` the objects made in the map, `objects/<kind>/original/<id>.json` the changed
    standard ones. `data` is the object's entry in `war3map.w3u` (and the other kinds' files), `skin` its entry in
    `war3mapSkin.w3u`; both are packed. An upper-case letter in the id is marked in the file name (`H000~8.json`: `~` and
    a hex digit, 8 the first letter, 4 the second, 2 the third, 1 the fourth); the id inside the file is what counts.
    `objects/objects.json` lists the packed files and their versions, `order.txt` the order where it isn't by id.
  - `war3map.wts`: the map's string table. Other files refer to its entries as `TRIGSTR_<number>`.
";

const TERRAIN_FLAT: &str = "  - `war3map.w3e.txt`: the terrain (a grid of corners; row 0 is the south row). Equal values side by side are written
    as `value*count`: `0*64` is 64 zeros, not a product.
";

const TERRAIN_SPLIT: &str = "  - `terrain/`: the terrain in subterrains (rectangles). `terrain/terrain.json` has the canvas and the rectangles,
    `terrain/<folder>/terrain.txt` one subterrain's corners, `doodads.json`, `units.json` and `regions.json` the objects
    placed in it. In `terrain.txt` equal values side by side are written as `value*count`: `0*64` is 64 zeros, not a
    product. Split and merge with `w3proj terrain split` and `w3proj terrain merge`.
";

const MAP_LAYOUT_2: &str = "  - `triggers/`: the triggers, one file per trigger (`.gui.json` GUI, `.j` / `.lua` / `.vjass` custom text, `.comment.json`),
    in folders; `triggers/triggers.json` is the root (script language and mode), `order.txt` the order in a folder.
  - `war3map.j` / `war3map.lua` is the map script. With `\"script\": \"generated\"` in `triggers/triggers.json` it is made
    from the triggers and lives in `build/derived/`, not in `map/`.
- `.w3proj/`: the project's tool settings, kept in Git.
- `build/`: pack output, derived files and other local files, ignored by Git.

";

const CAMPAIGN_LAYOUT: &str = "## Layout

- `w3proj.toml`: the project's settings (pack output, raw files, checks).
- `map/`: the campaign's own files: `war3campaign.w3f.json` (campaign info, the chapters' order and names),
  `war3campaign.imp.json` (imports) and the campaign's object data (`objects/`, one file per object, as in a map
  project; it packs into `war3campaign.w3u`, ...).
- `maps/<chapter>/`: each chapter map, a project of its own (`maps/<chapter>/map/` has the map's files as in a map
  project: `war3map.w3i.json`, `war3map.wts`, `triggers/`, terrain, ...). Edit a chapter by editing its folder.
- `.w3proj/`: the project's tool settings, kept in Git. `build/`: pack output and local files, ignored by Git.

";

const DERIVED: &str = "## Derived files: do not edit by hand

- `war3map.wpm` (pathing), `war3map.shd` (shadows) and `war3mapMap.blp` (the minimap) are made from the terrain and
  the doodads. After you change `war3map.w3e*`, `terrain/`, or the doodads, make them again with `w3proj rebuild`.
- A generated `war3map.j` / `war3map.lua` is made from the triggers (`w3proj rebuild --only script`); change the
  triggers, never the generated script. A script kept in `map/` (`\"script\": \"kept\"`) is yours to edit.
  To replace a script that isn't Studio's with the generated one, use `w3proj rebuild --replace-script` (the old
  script is first copied to `build/replaced-scripts/`).
- Everything in `build/derived/` and `build/derived-from.json`.
";

const RULES: &str = "
## The commands

- `w3proj` comes with W3Proj Studio and may not be on the PATH. It is in the app's install folder: on Windows
  `%LOCALAPPDATA%\\W3Proj Studio\\w3proj.exe` unless another folder was chosen when installing.
- `w3proj rebuild` and `w3proj check` need Node.js 22 or newer, and so does `w3proj pack` when the terrain has two
  subterrains or more (it checks their seams); with one it can pack without Node.js and warns about what it left out.
  The environment variable `W3PROJ_NODE` names a node that isn't on the PATH.
- To connect an AI client to a running W3Proj Studio, use the app's command \"MCP: Copy Client Setup\"; it copies what the
  client's settings need.

## Rules

- `war3map.wts`: never change the numbers (`TRIGSTR_<n>`) by hand, other files point at them. Change a string's text
  only; a new string takes the next free number.
- Keep every file's `format` tag (`\"w3proj.<name>/<n>\"`) and the JSON's structure; a file that doesn't parse or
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
";

/// The text for a project of this kind.
pub fn text(kind: Kind) -> String {
    let mut out = String::from(HEAD);
    match kind {
        Kind::Campaign => out.push_str(CAMPAIGN_LAYOUT),
        Kind::Flat | Kind::Split => {
            out.push_str(MAP_LAYOUT);
            out.push_str(if kind == Kind::Split { TERRAIN_SPLIT } else { TERRAIN_FLAT });
            out.push_str(MAP_LAYOUT_2);
        }
    }
    out.push_str(DERIVED);
    out.push_str(RULES);
    out
}

/// Writes `AGENTS.md` into the project folder unless there is a file (or anything) of that name. Whether it wrote.
pub fn ensure(project: &Path, kind: Kind) -> Result<bool> {
    let path = project.join(FILE);
    if there(&path)? {
        return Ok(false);
    }
    write_atomic(&path, text(kind).as_bytes())?;
    Ok(true)
}

/// What `refresh` found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refresh {
    /// There is no `AGENTS.md`; nothing written.
    Absent,
    /// It was a generated text and now is the text of `kind`.
    Updated,
    /// It already is the text of `kind`.
    Current,
    /// It is not a generated text (edited, unreadable, not a file): left as it was.
    Edited,
}

/// 64-bit FNV-1a, for the list of earlier generated texts.
fn fnv(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// Hashes (`fnv`, line ends as `\n`) of the texts earlier versions generated, for Flat, Split and Campaign each.
/// Add the old texts' hashes here whenever a template changes; never remove one.
const EARLIER: [u64; 12] = [
    0xb165_3f59_42a4_fe2d, 0xb096_5f45_d326_9d83, 0x5bd5_91e2_1111_df82, // a36f92c9: the first template
    0xb713_3a70_b839_fc76, 0xb9d0_47cb_d84d_b080, 0x90b4_ed06_3252_3a67, // 1081399b: --replace-script named
    0xf9ae_00f4_e438_5c24, 0xd1e3_9431_04fc_8d9e, 0xf7a5_3ea4_8121_6885, // 59499b68: objects, one file each
    0x4145_b1ef_cd05_ab87, 0xae01_7a01_c2f6_1819, 0xce43_0f8a_00f0_1546, // 07fa0fb4: local files in build/
];

/// Whether `file`'s text is one the generator made, now or earlier.
pub fn is_generated(file: &str) -> bool {
    let file = file.replace("\r\n", "\n");
    [Kind::Flat, Kind::Split, Kind::Campaign].iter().any(|k| text(*k) == file) || EARLIER.contains(&fnv(&file))
}

/// Makes an existing `AGENTS.md` the text of `kind` when it is still a generated text (the project's terrain layout
/// changed). Absent, hand-edited or unreadable files are left alone.
pub fn refresh(project: &Path, kind: Kind) -> Result<Refresh> {
    let path = project.join(FILE);
    if !there(&path)? {
        return Ok(Refresh::Absent);
    }
    let Ok(bytes) = std::fs::read(&path) else { return Ok(Refresh::Edited) };
    let Ok(old) = String::from_utf8(bytes) else { return Ok(Refresh::Edited) };
    if !is_generated(&old) {
        return Ok(Refresh::Edited);
    }
    let new = text(kind);
    if old == new {
        return Ok(Refresh::Current);
    }
    write_atomic(&path, new.as_bytes())?;
    Ok(Refresh::Updated)
}
