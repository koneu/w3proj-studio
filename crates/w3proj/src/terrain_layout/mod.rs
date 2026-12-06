//! The split terrain layout `map/terrain/`: the map's ground in named rectangles (subterrains), so
//! people working on different parts of a large map edit different files.
//!
//! ```text
//! map/terrain/terrain.json        canvas, palettes, the corner uncovered corners get, the subterrains
//! map/terrain/<folder>/terrain.txt   one subterrain's corners, in the grid text of war3map.w3e.txt
//! map/terrain/<folder>/doodads.json, units.json, regions.json   its placed objects (`terrain_objects`)
//! ```
//!
//! The flat `map/war3map.w3e.txt` stays the default; a project has one layout or the other. Reading
//! assembles the subterrains into one whole terrain (`flatten`, used by `project::read_project`, so
//! packing sees `war3map.w3e.txt` either way); writing slices a whole terrain back into the
//! project's rectangles (`slice`), and only files whose bytes changed are written (`write_changed`). The file layer
//! (reading `map/terrain/`, writing what changed, removing what a slice no longer has) is the one the trigger folders
//! use too (`crate::folder_codec`).
//! Every slice is assembled again in memory and compared before anything is written: a terrain that
//! can't come back byte for byte is refused, never stored.
//!
//! A subterrain owns corners `x <= cx < x + w`, `y <= cy < y + h` (row 0 is the south row, as in
//! war3map.w3e); rectangles don't overlap, and a corner no rectangle covers gets `defaultCorner`. So
//! a corner is left out of the files only where it equals `defaultCorner`; a slice that would have to
//! drop another one is refused.
//!
//! Placed objects (war3map.doo.json, war3mapUnits.doo.json) and regions (war3map.w3r.json) go into
//! the subterrains by position (`terrain_objects`); what those files hold besides their lists is in
//! `terrain.json` (`dooHeader`, `objects`). A kind whose flat file isn't there (or is kept raw) has no
//! files in the subterrains and no entry in `objects`; a raw one stays in `map/` as it is. The first write of a kind
//! that isn't there (`write_flat`, `adopt_kind`) puts it into the subterrains, as does the next write of one an older
//! version left flat beside the layout.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

use serde_json::{Map, Value};

use crate::folder_codec::{read_if_there, Files, Folder};
use crate::terrain_objects::{self as objects, Flats, Heads, Kind, KINDS};
use crate::w3e::{self, Corner, Terrain};
use crate::{Error, Result};

pub const FORMAT: &str = "w3proj.terrain/1";
/// The layout's folder under `map/`.
pub const DIR: &str = "terrain";
/// The layout's folder (`crate::folder_codec`).
pub const FOLDER: Folder = Folder::new(DIR);
/// The layout file, relative to `map/`.
pub const LAYOUT_FILE: &str = "terrain/terrain.json";
/// A subterrain's ground, in its folder.
pub const GROUND_FILE: &str = "terrain.txt";
/// The flat layout's terrain, relative to `map/`.
pub const FLAT_FILE: &str = "war3map.w3e.txt";
/// The flat terrain kept raw (its text form couldn't be read when it was unpacked).
const FLAT_RAW: &str = "war3map.w3e";

pub(crate) fn bad(m: impl Into<String>) -> Error {
    Error::Format(format!("map/{LAYOUT_FILE}: {}", m.into()))
}

/// One named rectangle of the canvas, in corners.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Subterrain {
    pub name: String,
    pub folder: String,
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    /// The creation numbers new objects in it get: `[min, max]` ranges, lowest first (one, until a range is full and
    /// Studio adds another, `crate::terrain_ids`). Never checked against existing objects.
    pub id_ranges: Vec<[u32; 2]>,
}

impl Subterrain {
    /// Its ground file, relative to `map/`.
    pub fn ground_path(&self) -> String {
        format!("{DIR}/{}/{GROUND_FILE}", self.folder)
    }

    /// Its file of placed objects of a kind, relative to `map/`.
    pub fn object_path(&self, kind: Kind) -> String {
        format!("{DIR}/{}/{}", self.folder, kind.file())
    }
}

/// The placed objects' file headers (`war3map.doo`, `war3mapUnits.doo`) once objects live in the
/// subterrains (`Heads::doo_header`); kept when there without objects.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DooHeader {
    pub doodads_version: u32,
    pub doodads_subversion: u32,
    pub units_version: u32,
    pub units_subversion: u32,
    pub skin_ids: bool,
}

/// `terrain.json`: the whole terrain's header (its corners left empty), the default corner, the
/// subterrains.
#[derive(Clone)]
pub struct Layout {
    pub(crate) head: Terrain,
    pub(crate) default_corner: Corner,
    pub doo_header: Option<DooHeader>,
    /// The object files in the subterrains (`terrain.json`'s `objects`, with `dooHeader`).
    pub objects: Heads,
    pub subterrains: Vec<Subterrain>,
}

/// A rectangle asked for by a split (`name:x,y,w,h`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rect {
    pub name: String,
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

impl std::str::FromStr for Rect {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Rect, String> {
        let (name, nums) = s.rsplit_once(':').ok_or_else(|| format!("\"{s}\" isn't name:x,y,w,h"))?;
        let n: Vec<usize> = nums
            .split(',')
            .map(|v| v.trim().parse::<usize>())
            .collect::<std::result::Result<_, _>>()
            .map_err(|_| format!("\"{s}\" isn't name:x,y,w,h (whole numbers of corners)"))?;
        let [x, y, w, h] = n[..] else { return Err(format!("\"{s}\" isn't name:x,y,w,h")) };
        Ok(Rect { name: name.to_string(), x, y, w, h })
    }
}

/// A folder name that is one plain folder on every system: not empty, not `.` or `..`, no path
/// separator or other character Windows refuses, no trailing dot or space, no device name, not the
/// layout file's name.
pub fn check_folder(name: &str) -> std::result::Result<(), String> {
    let device = crate::paths::is_device_name_or_zero(name.split('.').next().unwrap_or(""));
    if name.is_empty() {
        Err("a folder name can't be empty".into())
    } else if name == "." || name == ".." {
        Err(format!("\"{name}\" isn't a folder name"))
    } else if let Some(c) = name.chars().find(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()) {
        Err(format!("folder \"{name}\" holds {c:?}, which isn't allowed in a folder name"))
    } else if name.ends_with('.') || name.ends_with(' ') || name.starts_with(' ') {
        Err(format!("folder \"{name}\" starts with a space or ends with a dot or space"))
    } else if device {
        Err(format!("folder \"{name}\" is a device name on Windows"))
    } else if name.eq_ignore_ascii_case("terrain.json") {
        Err("a subterrain's folder can't be named terrain.json".into())
    } else {
        Ok(())
    }
}

mod disk;
mod relayout;
mod schema;
mod slice;
mod views;
pub use disk::*;
pub use relayout::*;
pub use schema::*;
pub use slice::*;
pub use views::*;

#[cfg(test)]
mod tests {
    use super::*;

    /// A 9×7 terrain with a bit of everything; `texture_bits` on one corner when `bits`.
    fn terrain(version: u32, bits: bool) -> Terrain {
        let (width, height) = (9, 7);
        let corners = (0..width * height)
            .map(|i| Corner {
                height: 0x2000 + if i % 5 == 0 { -40 } else { (i % 3) as i16 * 8 },
                water: 0x2000 - 80 + if i % 9 == 8 { 0x4000 } else { 0 },
                texture: (i % 4) as u8,
                flags: if i == 10 { 0b0101 } else { 0 },
                texture_bits: if bits && i == 20 { 3 } else { 0 },
                variation: (i * 7 % 18) as u8,
                cliff_variation: (i % 2) as u8,
                cliff_texture: 15,
                layer: 2 + (i % 2) as u8,
            })
            .collect();
        Terrain {
            version,
            tileset: b'L',
            custom_tilesets: 1,
            ground: vec![*b"Ldrt", *b"Lgrs", *b"Lrok", [0, 1, 2, 3]],
            cliffs: vec![*b"CLdi", *b"CLgr"],
            width,
            height,
            offset: [-576.0, 0.25],
            corners,
            trailer: vec![0xde, 0xad],
        }
    }

    fn flat_files(t: &Terrain) -> BTreeMap<String, Vec<u8>> {
        BTreeMap::from([(FLAT_FILE.to_string(), w3e::terrain_text(t).unwrap()), ("war3map.j".to_string(), b"// script".to_vec())])
    }

    fn rect(s: &str) -> Rect {
        s.parse().unwrap()
    }

    #[test]
    fn split_and_merge_give_back_the_same_files() {
        for t in [terrain(12, false), terrain(12, true), terrain(11, false)] {
            let flat = flat_files(&t);
            for rects in [vec![], grid_2x2(t.width, t.height), vec![rect("a:0,0,1,7"), rect("b:1,0,8,3"), rect("c:1,3,8,4")]] {
                let mut files = flat.clone();
                split(&mut files, &rects).unwrap();
                assert!(!files.contains_key(FLAT_FILE));
                assert!(is_split(&files).unwrap());
                assert_eq!(assemble(&files).unwrap(), w3e::write(&t));
                assert!(flatten(&mut files).unwrap());
                assert_eq!(files, flat, "{rects:?}");
            }
        }
    }

    #[test]
    fn one_subterrain_main_by_default() {
        let mut files = flat_files(&terrain(12, false));
        split(&mut files, &[]).unwrap();
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        assert_eq!(layout.subterrains, vec![Subterrain { name: "main".into(), folder: "main".into(), x: 0, y: 0, w: 9, h: 7, id_ranges: vec![[10000, 19999]] }]);
        let ground = String::from_utf8(files["terrain/main/terrain.txt"].clone()).unwrap();
        assert!(ground.starts_with("corners 9 7\n\n[height]\n"), "{ground}");
        assert!(!ground.contains("[trailer]"));
        let json = String::from_utf8(files[LAYOUT_FILE].clone()).unwrap();
        assert!(json.contains("\"ground\": [\"Ldrt\", \"Lgrs\", \"Lrok\", \"hex:00010203\"],\n"), "{json}");
        assert!(json.contains("\"offset\": [-576, \"bits:3e800000\"],\n"), "{json}");
        assert!(json.contains("\"trailer\": \"dead\",\n"), "{json}");
    }

    /// A rectangle typed with numbers as large as a usize goes: its far edge is past the canvas, not past the number
    /// range (which panicked in a debug build). The split gives an answer either way; the control is the same split
    /// with an ordinary rectangle.
    #[test]
    fn a_rectangle_at_the_top_of_the_number_range_does_not_overflow() {
        let max = usize::MAX;
        for r in [format!("far:0,0,{max},{max}"), format!("far:{max},{max},{max},{max}"), "far:0,0,9,7".into()] {
            let mut files = flat_files(&terrain(12, false));
            let _ = split(&mut files, &[rect(&r)]);
        }
    }

    /// Uncovered corners come from defaultCorner, every field of it; a split leaves out only corners
    /// equal to it, and refuses to drop any other.
    #[test]
    fn default_corner_round_trip() {
        let mut t = terrain(12, true);
        let fill = Corner { height: 0x2000 + 12, water: 0x4000 | (0x2000 - 3), texture: 33, flags: 9, texture_bits: 5, variation: 17, cliff_variation: 6, cliff_texture: 14, layer: 13 };
        // Columns 6.. and rows 5.. outside the subterrains, all the fill corner.
        for y in 0..t.height {
            for x in 0..t.width {
                if x >= 6 || y >= 5 {
                    t.corners[y * t.width + x] = fill;
                }
            }
        }
        let flat = flat_files(&t);
        let mut files = flat.clone();
        split(&mut files, &[rect("left:0,0,3,5"), rect("mid:3,0,3,5")]).unwrap();
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        assert_eq!(layout.default_corner, fill);
        let json = String::from_utf8(files[LAYOUT_FILE].clone()).unwrap();
        for f in ["\"height\": 12", "\"water\": -3", "\"waterBits\": 1", "\"texture\": 33", "\"textureBits\": 5", "\"variation\": 17", "\"cliffVariation\": 6", "\"cliffTexture\": 14", "\"layer\": 13", "\"flags\": 9"] {
            assert!(json.contains(f), "{f} in {json}");
        }
        // Written again from what was read, it is the same text.
        assert_eq!(layout.to_json().unwrap(), files[LAYOUT_FILE]);
        let mut back = files.clone();
        flatten(&mut back).unwrap();
        assert_eq!(back, flat);
        // One uncovered corner that isn't the default: refused, not dropped.
        t.corners[t.width * t.height - 1].height += 1;
        let mut files = flat_files(&t);
        let e = split(&mut files, &[rect("left:0,0,3,5"), rect("mid:3,0,3,5")]).unwrap_err().to_string();
        assert!(e.contains("would be lost"), "{e}");
        assert!(files.contains_key(FLAT_FILE), "a refused split leaves the files as they were");
    }

    /// Map Size beside an edge no subterrain reaches (the corners there are the default corner). Ground equal to the
    /// default corner stays outside every subterrain (as `w3proj verify`'s round trip grows it); ground with the new
    /// variations the app rolls goes into a new subterrain, which shrinking the map back removes again.
    #[test]
    fn map_size_beside_an_uncovered_edge_adds_a_subterrain() {
        let mut t = terrain(12, true);
        let fill = t.corners[t.width * t.height - 1];
        for y in 0..t.height {
            for x in 0..t.width {
                if x >= 6 || y >= 5 {
                    t.corners[y * t.width + x] = fill;
                }
            }
        }
        let mut files = flat_files(&t);
        split(&mut files, &[rect("left:0,0,3,5"), rect("mid:3,0,3,5")]).unwrap();
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        let flats: Flats = Flats::new();
        let names = |l: &Layout| l.subterrains.iter().map(|s| s.name.clone()).collect::<Vec<_>>();
        let split_files: BTreeMap<String, Vec<u8>> = files.iter().filter(|(k, _)| under_dir(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
        // Copied exactly (map_sized): the new corners are the default corner, kept outside every subterrain.
        for change in [[0, 2, 0, 0], [0, 0, 0, 2], [0, 2, 0, 2]] {
            let grown = resized_files(&files, &layout, &map_sized(&t, change), &flats, Some(&layout.objects.twice)).unwrap();
            assert_eq!(names(&Layout::parse(&grown[LAYOUT_FILE]).unwrap()), ["left", "mid"], "{change:?}");
        }
        // With new variations, as the app's resize rolls them, on the uncovered edges: every such corner is kept in a
        // subterrain named after its side. [left, right, bottom, top].
        for (change, want) in [([0, 2, 0, 0], vec!["east_edge"]), ([0, 0, 0, 2], vec!["north_edge"]), ([0, 2, 0, 2], vec!["east_edge", "north_edge"])] {
            let mut grown = map_sized(&t, change);
            let (w, h) = (grown.width, grown.height);
            for y in 0..h {
                for x in 0..w {
                    if x >= t.width || y >= t.height {
                        grown.corners[y * w + x].variation ^= 1;
                    }
                }
            }
            let sliced = resized_files(&files, &layout, &grown, &flats, Some(&layout.objects.twice)).unwrap_or_else(|e| panic!("{change:?}: {e}"));
            let new = Layout::parse(&sliced[LAYOUT_FILE]).unwrap();
            assert_eq!(names(&new)[2..], want[..], "{change:?}");
            let ranges: Vec<[u32; 2]> = new.subterrains.iter().flat_map(|s| s.id_ranges.clone()).collect();
            assert_eq!(ranges, (1..=ranges.len() as u32).map(|i| [i * 10000, i * 10000 + 9999]).collect::<Vec<_>>(), "{change:?}");
            let mut flat = sliced.clone();
            flatten(&mut flat).unwrap();
            assert_eq!(w3e::terrain_from_text(&flat[FLAT_FILE]).unwrap().corners, grown.corners, "{change:?}: nothing lost");
            // Shrunk back: the strip's subterrain goes, every file as it was.
            let back = resized_files(&sliced, &new, &t, &flats, Some(&new.objects.twice)).unwrap();
            assert_eq!(back, split_files, "{change:?} shrunk back");
        }
        // Growth on the covered sides (west, south) adds none.
        let mut grown = map_sized(&t, [2, 0, 2, 0]);
        grown.corners[0].variation ^= 1;
        let sliced = resized_files(&files, &layout, &grown, &flats, Some(&layout.objects.twice)).unwrap();
        assert_eq!(names(&Layout::parse(&sliced[LAYOUT_FILE]).unwrap()), ["left", "mid"]);
    }

    fn layout_json(subterrains: &str) -> String {
        format!(
            "{{\"format\":\"w3proj.terrain/1\",\"tileset\":\"L\",\"customTilesets\":1,\"ground\":[\"Ldrt\"],\"cliffs\":[],\"corners\":[10,10],\"offset\":[0,0],\"w3eVersion\":12,\"trailer\":\"\",\
             \"defaultCorner\":{{\"height\":0,\"water\":0,\"waterBits\":0,\"texture\":0,\"textureBits\":0,\"variation\":0,\"cliffVariation\":0,\"cliffTexture\":15,\"layer\":2,\"flags\":8}},\"subterrains\":[{subterrains}]}}"
        )
    }

    fn sub(name: &str, folder: &str, x: usize, y: usize, w: usize, h: usize, ids: [u32; 2]) -> String {
        format!("{{\"name\":\"{name}\",\"folder\":\"{folder}\",\"x\":{x},\"y\":{y},\"w\":{w},\"h\":{h},\"idRange\":[{},{}]}}", ids[0], ids[1])
    }

    #[test]
    fn validation() {
        let ok = |s: String| Layout::parse(layout_json(&s).as_bytes());
        let fails = |s: String, why: &str| {
            let e = ok(s.clone()).err().unwrap_or_else(|| panic!("accepted {s}")).to_string();
            assert!(e.contains(why), "{e} (expected {why})");
        };
        ok(format!("{},{}", sub("a", "a", 0, 0, 5, 10, [1, 9]), sub("b", "b", 5, 0, 5, 10, [10, 19]))).unwrap();
        fails(String::new(), "no subterrain");
        fails(sub("a", "a", 0, 0, 11, 10, [1, 9]), "past the canvas");
        fails(sub("a", "a", 6, 0, 5, 1, [1, 9]), "past the canvas");
        fails(sub("a", "a", 0, 0, 0, 1, [1, 9]), "empty");
        fails(format!("{},{}", sub("a", "a", 0, 0, 5, 5, [1, 9]), sub("b", "b", 4, 4, 2, 2, [10, 19])), "overlap");
        fails(format!("{},{}", sub("a", "a", 0, 0, 5, 5, [1, 10]), sub("b", "b", 5, 5, 2, 2, [10, 19])), "idRanges");
        fails(sub("a", "a", 0, 0, 5, 5, [9, 1]), "starts after");
        // idRange as a list of ranges (once one was full): read, written back the same; overlaps within one subterrain
        // and with another's are errors, as are an empty list and a range that isn't two numbers.
        let list = |r: &str| sub("a", "a", 0, 0, 5, 5, [1, 9]).replace("[1,9]", r);
        let two = ok(format!("{},{}", list("[[1,9],[20,29]]"), sub("b", "b", 5, 0, 5, 10, [10, 19]))).unwrap();
        assert_eq!(two.subterrains[0].id_ranges, [[1, 9], [20, 29]]);
        assert_eq!(two.subterrains[1].id_ranges, [[10, 19]]);
        let text = String::from_utf8(two.to_json().unwrap()).unwrap();
        assert!(text.contains("\"idRange\": [[1, 9], [20, 29]]\n") && text.contains("\"idRange\": [10, 19]\n"), "{text}");
        assert_eq!(Layout::parse(text.as_bytes()).unwrap().subterrains, two.subterrains);
        fails(list("[[1,9],[5,12]]"), "two idRanges of \"a\" overlap");
        fails(format!("{},{}", list("[[1,9],[15,29]]"), sub("b", "b", 5, 0, 5, 10, [10, 19])), "the idRanges of \"b\" and \"a\" overlap");
        fails(list("[]"), "idRange");
        fails(list("[[1,9],[3]]"), "idRange");
        fails(list("[[1,9],[9,1]]"), "starts after");
        fails(format!("{},{}", sub("a", "x", 0, 0, 5, 5, [1, 9]), sub("b", "X", 5, 5, 2, 2, [10, 19])), "ignoring case");
        fails(format!("{},{}", sub("a", "x", 0, 0, 5, 5, [1, 9]), sub("a", "y", 5, 5, 2, 2, [10, 19])), "named");
        for folder in ["", ".", "..", "a/b", "a\\\\b", "../up", "c:", "con", "Lpt1.txt", "x.", " x", "terrain.json"] {
            fails(sub("a", folder, 0, 0, 5, 5, [1, 9]), "");
            assert!(check_folder(&folder.replace("\\\\", "\\")).is_err(), "{folder}");
        }
        for folder in ["elwynn_forest", "Westfall 2", "a..b", "über"] {
            assert!(check_folder(folder).is_ok(), "{folder}");
        }
        fails(sub("a", "a", 0, 0, 5, 5, [1, 9]).replace("\"idRange\"", "\"extra\":1,\"idRange\""), "unknown key");
        fails(sub("a", "a", 0, 0, 5, 5, [1, 9]).replace(",\"h\":5", ""), "lacks \"h\"");
        let base = layout_json(&sub("a", "a", 0, 0, 5, 5, [1, 9]));
        for (from, to, why) in [
            ("\"layer\":2", "\"layer\":16", "defaultCorner.layer"),
            ("\"height\":0", "\"height\":40000", "defaultCorner.height"),
            ("\"w3eVersion\":12", "\"w3eVersion\":13", "w3eVersion"),
            ("\"format\":\"w3proj.terrain/1\"", "\"format\":\"w3proj.terrain/2\"", "format"),
            ("\"corners\":[10,10]", "\"corners\":[100000,100000]", "too large"),
            ("\"trailer\":\"\"", "\"trailer\":\"abc\"", "hex"),
            ("\"tileset\":\"L\"", "\"tileset\":\"LL\"", "tileset"),
            ("\"offset\":[0,0]", "\"offset\":[0.5,0]", "offset"),
            ("\"ground\":[\"Ldrt\"]", "\"ground\":[\"hex:€12345\"]", "ground"),
        ] {
            let e = Layout::parse(base.replace(from, to).as_bytes()).err().unwrap_or_else(|| panic!("accepted {to}")).to_string();
            assert!(e.contains(why), "{e} (expected {why})");
        }
        // A dooHeader is optional, all of it when there.
        let doo = base.replace("\"subterrains\"", "\"dooHeader\":{\"doodadsVersion\":8,\"doodadsSubversion\":11,\"unitsVersion\":8,\"unitsSubversion\":11,\"skinIds\":true},\"subterrains\"");
        let l = Layout::parse(doo.as_bytes()).unwrap();
        assert_eq!(l.doo_header, Some(DooHeader { doodads_version: 8, doodads_subversion: 11, units_version: 8, units_subversion: 11, skin_ids: true }));
        assert_eq!(Layout::parse(&l.to_json().unwrap()).unwrap().doo_header, l.doo_header);
        assert!(Layout::parse(doo.replace(",\"skinIds\":true", "").as_bytes()).is_err());
    }

    #[test]
    fn ground_files_are_checked() {
        let mut files = flat_files(&terrain(12, false));
        split(&mut files, &grid_2x2(9, 7)).unwrap();
        let path = "terrain/sw/terrain.txt";
        let good = files[path].clone();
        let text = String::from_utf8(good.clone()).unwrap();
        for (bad, why) in [
            (text.replace("corners 4 3", "corners 4 4"), "size"),
            (text.replace("corners 4 3\n", ""), "size"),
            (format!("{text}\n[trailer]\nff\n"), "unknown section [trailer]"),
            (text.replace("[layer]", "[layers]"), "unknown section"),
        ] {
            let mut f = files.clone();
            f.insert(path.into(), bad.into_bytes());
            let e = flatten(&mut f).unwrap_err().to_string();
            assert!(e.contains(why) && e.contains("map/terrain/sw/terrain.txt"), "{e} (expected {why})");
        }
        let mut f = files.clone();
        f.remove(path);
        assert!(flatten(&mut f).unwrap_err().to_string().contains("missing"));
        let mut f = files.clone();
        f.insert("terrain/sw/doodads.json".into(), b"[]".to_vec());
        assert!(flatten(&mut f).unwrap_err().to_string().contains("isn't part of the terrain layout"));
    }

    #[test]
    fn which_layout() {
        let mut files = flat_files(&terrain(12, false));
        assert!(!is_split(&files).unwrap());
        // A terrain.json of the map's own next to the flat terrain is just a file.
        files.insert(LAYOUT_FILE.into(), b"{\"format\":\"something else\"}".to_vec());
        assert!(!is_split(&files).unwrap());
        files.insert(LAYOUT_FILE.into(), b"not json".to_vec());
        assert!(!is_split(&files).unwrap());
        let mut split_files = flat_files(&terrain(12, false));
        split(&mut split_files, &[]).unwrap();
        // Both layouts: an error, never one of them silently.
        let mut both = split_files.clone();
        both.insert(FLAT_FILE.into(), b"x".to_vec());
        assert!(is_split(&both).unwrap_err().to_string().contains("both terrain layouts"));
        // A layout file that can't be read, or isn't of this format, with no flat terrain: an error, never
        // "flat without terrain".
        for junk in [&b"{ broken"[..], b"{\"format\":\"w3proj.terrrain/1\"}", b"[]"] {
            let mut broken = split_files.clone();
            broken.insert(LAYOUT_FILE.into(), junk.to_vec());
            assert!(is_split(&broken).unwrap());
            assert!(flatten(&mut broken).is_err());
        }
    }

    #[test]
    fn only_changed_files_are_written() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-layout-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let t = terrain(12, false);
        let mut files = flat_files(&t);
        files.remove("war3map.j");
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        let first = write_changed(&dir, &files).unwrap();
        assert_eq!(first.len(), 5);
        assert!(write_changed(&dir, &files).unwrap().is_empty(), "nothing changed, nothing written");
        // One corner in the north-east changes: only that subterrain's file is written again.
        let mut edited = t.clone();
        let at = (t.height - 1) * t.width + t.width - 1;
        edited.corners[at].height += 4;
        let mut sync = BTreeMap::from([(FLAT_FILE.to_string(), w3e::terrain_text(&edited).unwrap())]);
        prepare_sync(&dir, &mut sync).unwrap();
        assert_eq!(write_changed(&dir, &sync).unwrap(), vec!["terrain/ne/terrain.txt".to_string()]);
        assert_eq!(assemble(&read_layout_files(&dir).unwrap()).unwrap(), w3e::write(&edited));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A sync from a map whose size changed (Map Size in the World Editor) into a project with one subterrain over the
    /// whole map, as every new project has: the subterrain follows the new canvas and the painted pathing its ground.
    #[test]
    fn a_sync_follows_a_changed_map_size() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-syncsize-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let t = terrain(12, false);
        let mut files = flat_files(&t);
        files.remove("war3map.j");
        split(&mut files, &[]).unwrap();
        write_changed(&dir, &files).unwrap();
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        let painted = crate::terrain_pathing::sample_json([t.width, t.height]).unwrap();
        write_changed(&dir, &crate::terrain_pathing::slice(&painted, &layout).unwrap()).unwrap();
        let cells = crate::terrain_pathing::parse_json(&painted, [t.width, t.height]).unwrap();
        // Grown on the west and north, then cut back.
        for (change, shift) in [([2i64, 0, 0, 3], 8i64), ([-2, 0, 0, -3], 0)] {
            let from = if shift == 0 { map_sized(&t, [2, 0, 0, 3]) } else { t.clone() };
            let to = map_sized(&from, change);
            let mut sync = BTreeMap::from([(FLAT_FILE.to_string(), w3e::terrain_text(&to).unwrap())]);
            prepare_sync(&dir, &mut sync).unwrap();
            write_changed(&dir, &sync).unwrap();
            let now = read_layout_files(&dir).unwrap();
            assert_eq!(assemble(&now).unwrap(), w3e::write(&to));
            let layout = Layout::parse(&now[LAYOUT_FILE]).unwrap();
            assert_eq!(layout.subterrains.iter().map(|s| (s.name.as_str(), s.w, s.h)).collect::<Vec<_>>(), [("main", to.width, to.height)]);
            let got = crate::terrain_pathing::assemble(&layout, &|p| now.get(p).cloned()).unwrap();
            let want: Vec<crate::terrain_pathing::Cell> = cells.iter().map(|c| crate::terrain_pathing::Cell { x: (i64::from(c.x) + shift) as u32, ..*c }).collect();
            assert_eq!(got, Some(crate::terrain_pathing::json_text([to.width, to.height], &want)));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// Flat object files for `terrain`'s canvas (offset -576, 0.25; corners 9×7): a doodad and a unit in each
    /// corner of the canvas, a region, a special doodad.
    fn with_objects(files: &mut BTreeMap<String, Vec<u8>>, doodads_version: u32) {
        let pretty = |v: Value| [serde_json::to_vec_pretty(&v).unwrap(), b"\n".to_vec()].concat();
        let at = [(-500.0, 10.0), (400.0, 10.0), (-500.0, 700.0), (400.0, 700.0)];
        let doodads: Vec<Value> = at.iter().enumerate().map(|(i, (x, y))| serde_json::json!({"id": "LTlt", "position": [x, y, 0.0], "editorId": 10 - i})).collect();
        let units: Vec<Value> = at.iter().enumerate().map(|(i, (x, y))| serde_json::json!({"id": "hfoo", "position": [x, y, 0.0], "editorId": i})).collect();
        let mut doo = serde_json::json!({"format": "w3proj.doodads/1", "magic": "W3do", "version": doodads_version, "subversion": 11, "skinIds": true, "doodads": doodads, "specialVersion": 2, "specials": [{"id": "YTlc", "z": 0, "x": 7, "y": 6}]});
        if doodads_version != 8 {
            doo.as_object_mut().unwrap().shift_remove("skinIds");
        }
        files.insert("war3map.doo.json".into(), pretty(doo));
        files.insert("war3mapUnits.doo.json".into(), pretty(serde_json::json!({"format": "w3proj.units/1", "magic": "W3do", "version": 8, "subversion": 9, "skinIds": false, "units": units})));
        files.insert("war3map.w3r.json".into(), pretty(serde_json::json!({"format": "w3proj.regions/1", "version": 5, "regions": [{"left": 300.0, "bottom": 600.0, "name": "r", "index": 0}]})));
    }

    #[test]
    fn objects_split_with_the_terrain() {
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        let mut files = flat.clone();
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        for name in ["war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json"] {
            assert!(!files.contains_key(name), "{name} stayed flat");
        }
        let names = |path: &str, list: &str, key: &str| -> Vec<Value> {
            let v: Value = serde_json::from_slice(&files[path]).unwrap();
            v[list].as_array().unwrap().iter().map(|e| e[key].clone()).collect()
        };
        // Grid split at corner 4 (world x -64) and 3 (world y 384.25).
        assert_eq!(names("terrain/sw/units.json", "units", "editorId"), vec![Value::from(0)]);
        assert_eq!(names("terrain/ne/units.json", "units", "editorId"), vec![Value::from(3)]);
        assert_eq!(names("terrain/ne/doodads.json", "doodads", "editorId"), vec![Value::from(7)]);
        assert_eq!(names("terrain/ne/doodads.json", "specials", "id"), vec![Value::from("YTlc")]);
        assert_eq!(names("terrain/ne/regions.json", "regions", "name"), vec![Value::from("r")]);
        assert_eq!(names("terrain/nw/regions.json", "regions", "name"), Vec::<Value>::new());
        // dooHeader from the flat files' headers; what it lacks in objects; read and written again, the same text.
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        assert_eq!(layout.doo_header, Some(DooHeader { doodads_version: 8, doodads_subversion: 11, units_version: 8, units_subversion: 9, skin_ids: true }));
        let json = String::from_utf8(files[LAYOUT_FILE].clone()).unwrap();
        assert!(
            json.contains(
                "  \"objects\": {\n    \"doodads\": { \"magic\": \"W3do\", \"specialVersion\": 2 },\n    \"units\": { \"magic\": \"W3do\", \"skinIds\": false },\n    \"regions\": { \"version\": 5 }\n  },\n"
            ),
            "{json}"
        );
        assert_eq!(layout.to_json().unwrap(), files[LAYOUT_FILE]);
        let mut back = files.clone();
        assert!(flatten(&mut back).unwrap());
        assert_eq!(back, flat);

        // A flat object file next to the subterrains' of that kind: both layouts, an error.
        for name in ["war3map.doo.json", "war3map.doo"] {
            let mut both = files.clone();
            both.insert(name.into(), b"{}".to_vec());
            assert!(flatten(&mut both).unwrap_err().to_string().contains("both"), "{name}");
        }
        // A kind's file gone from a subterrain: an error, never a map without it.
        let mut gone = files.clone();
        gone.remove("terrain/se/regions.json");
        assert!(flatten(&mut gone).unwrap_err().to_string().contains("map/terrain/se/regions.json is missing"));
        // terrain.json without objects: the subterrains' object files aren't part of the layout.
        let mut no_objects = files.clone();
        let mut layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        layout.objects = Heads::default();
        no_objects.insert(LAYOUT_FILE.into(), layout.to_json().unwrap());
        assert!(flatten(&mut no_objects).unwrap_err().to_string().contains("isn't part of the terrain layout"));
    }

    /// A kind without a flat file, or kept raw, has no files in the subterrains and stays as it is; a layout of
    /// stage 1a (no objects) keeps flat object files beside it.
    #[test]
    fn object_kinds_that_stay_flat() {
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 13);
        flat.remove("war3mapUnits.doo.json");
        let doo = flat.remove("war3map.doo.json").unwrap();
        flat.insert("war3map.doo".into(), doo);
        let mut files = flat.clone();
        split(&mut files, &[]).unwrap();
        assert!(files.contains_key("war3map.doo") && files.contains_key("terrain/main/regions.json"));
        assert!(!files.keys().any(|k| k.ends_with("units.json") || k.ends_with("doodads.json")), "{:?}", files.keys());
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        assert_eq!(layout.doo_header, None);
        assert_eq!(layout.objects, Heads { regions: Some(5), ..Heads::default() });
        let mut back = files.clone();
        flatten(&mut back).unwrap();
        assert_eq!(back, flat);
        // Stage 1a: only the terrain split, the objects flat.
        let mut ground_only = flat_files(&t);
        let mut grounds = ground_only.clone();
        split(&mut grounds, &[]).unwrap();
        with_objects(&mut ground_only, 8);
        with_objects(&mut grounds, 8);
        flatten(&mut grounds).unwrap();
        assert_eq!(grounds, ground_only);
        // A flat object file named in another case can't go into the subterrains.
        let mut odd = flat_files(&t);
        odd.insert("War3map.w3r.json".into(), b"{}".to_vec());
        assert!(split(&mut odd, &[]).unwrap_err().to_string().contains("rename it to war3map.w3r.json"));
    }

    /// An object moved over a seam changes file on the next slice, with its creation number; only the two files
    /// it left and entered are written.
    #[test]
    fn an_object_moved_over_a_seam_changes_file() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-objects-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let t = terrain(12, false);
        let mut files = flat_files(&t);
        files.remove("war3map.j");
        with_objects(&mut files, 8);
        let flat = files.clone();
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        write_changed(&dir, &files).unwrap();
        // Unit 0 goes from the south-west to the south-east.
        let mut sync = flat.clone();
        let units = String::from_utf8(sync["war3mapUnits.doo.json"].clone()).unwrap().replacen("-500.0", "100.0", 1);
        sync.insert("war3mapUnits.doo.json".into(), units.into_bytes());
        prepare_sync(&dir, &mut sync).unwrap();
        assert_eq!(write_changed(&dir, &sync).unwrap(), vec!["terrain/se/units.json".to_string(), "terrain/sw/units.json".to_string()]);
        let se: Value = serde_json::from_slice(&sync["terrain/se/units.json"]).unwrap();
        let ids: Vec<&Value> = se["units"].as_array().unwrap().iter().map(|u| &u["editorId"]).collect();
        assert_eq!(ids, vec![&Value::from(0), &Value::from(1)]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Stage 3 on disk: a split moves the derived files into the store and `.w3proj/pathing.json` into the subterrains'
    /// `pathing.txt` (kept as `.bak`), the record stays fresh; what would refuse refuses before anything is written; a
    /// project split before (its derived files in map/, a pathing.json) is moved by `migrate_split`; a merge gives
    /// both back byte for byte.
    #[test]
    fn a_split_moves_derived_files_and_pathing_and_a_merge_moves_them_back() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-stage3-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        crate::project::create(&dir, None).unwrap();
        let map_dir = dir.join("map");
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        write_changed(&map_dir, &flat).unwrap();
        fs::write(map_dir.join("war3map.wpm"), b"pathing").unwrap();
        crate::derived::record_now(&dir).unwrap();
        let json = crate::terrain_pathing::sample_json([t.width, t.height]).unwrap();
        let pj = crate::terrain_pathing::json_path(&dir);
        fs::create_dir_all(pj.parent().unwrap()).unwrap();
        fs::write(&pj, &json).unwrap();
        let snapshot = || crate::project::walk(&dir).unwrap().into_iter().map(|p| (p.clone(), fs::read(crate::paths::join_rel(&dir, &p)).unwrap())).collect::<BTreeMap<_, _>>();
        let grid = grid_2x2(t.width, t.height);

        // Refused before anything is written: a store file that differs, a pathing.json a split can't keep.
        let store = crate::derived::store_dir(&dir);
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join("war3map.wpm"), b"other").unwrap();
        let before = snapshot();
        assert!(split_project(&dir, &grid).unwrap_err().to_string().contains("both there and differ"));
        assert_eq!(snapshot(), before);
        fs::remove_file(store.join("war3map.wpm")).unwrap();
        let noted = String::from_utf8(json.clone()).unwrap().replacen("\"format\"", "\"note\": 1,\n  \"format\"", 1);
        fs::write(&pj, &noted).unwrap();
        let before = snapshot();
        assert!(split_project(&dir, &grid).unwrap_err().to_string().contains("\"note\""));
        assert_eq!(snapshot(), before);
        fs::write(&pj, &json).unwrap();

        let done = split_project(&dir, &grid).unwrap();
        assert!(!map_dir.join("war3map.wpm").exists() && fs::read(store.join("war3map.wpm")).unwrap() == b"pathing");
        assert!(done.removed.contains(&"map/war3map.wpm".to_string()) && done.removed.contains(&".w3proj/pathing.json".to_string()), "{done:?}");
        assert!(!pj.exists() && fs::read(dir.join("build/pathing.json.bak")).unwrap() == json);
        assert_eq!(read_pathing(&dir).unwrap().as_deref(), Some(&json[..]));
        assert!(pathing_files(&dir).unwrap().len() >= 3, "the overrides cross the seams");
        assert_eq!(crate::derived::check(&dir).unwrap(), crate::derived::Freshness::Fresh);
        assert!(fs::read_to_string(dir.join(".gitignore")).unwrap().lines().any(|l| l == "build/"));

        // As a project split before stage 3 has it: migrated, the record still fresh.
        fs::rename(store.join("war3map.wpm"), map_dir.join("war3map.wpm")).unwrap();
        delete_pathing(&dir).unwrap();
        fs::write(&pj, &json).unwrap();
        let moved = migrate_split(&dir).unwrap();
        assert_eq!(moved, ["map/war3map.wpm", ".w3proj/pathing.json"]);
        assert!(store.join("war3map.wpm").is_file() && !pj.exists() && dir.join("build/pathing.json.bak2").is_file());
        assert_eq!(read_pathing(&dir).unwrap().as_deref(), Some(&json[..]));
        assert_eq!(crate::derived::check(&dir).unwrap(), crate::derived::Freshness::Fresh);
        assert!(migrate_split(&dir).unwrap().is_empty(), "nothing more to move");

        merge_project(&dir).unwrap();
        assert_eq!(fs::read(&pj).unwrap(), json, "pathing.json back byte for byte");
        assert_eq!(fs::read(map_dir.join("war3map.wpm")).unwrap(), b"pathing");
        assert!(!store.exists());
        for (name, bytes) in &flat {
            assert_eq!(&fs::read(map_dir.join(name)).unwrap(), bytes, "{name}");
        }
        assert_eq!(crate::derived::check(&dir).unwrap(), crate::derived::Freshness::Fresh);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The Terrain Settings tab's two edits as a save writes them: the corners outside every subterrain all set to one
    /// new value make it the default corner (terrain.json alone changes, and reading gives it back); the w3e version
    /// changes terrain.json's w3eVersion and, with no texture bits, no subterrain file. Uncovered corners that differ
    /// are still refused, with nothing written.
    #[test]
    fn write_flat_takes_a_new_default_corner_and_version() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-default-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let mut t = terrain(12, false);
        let uncovered = |x: usize, y: usize| x >= 6 || y >= 5;
        let fill = t.corners[t.width * t.height - 1];
        for i in 0..t.corners.len() {
            if uncovered(i % t.width, i / t.width) {
                t.corners[i] = fill;
            }
        }
        let mut files = flat_files(&t);
        files.remove("war3map.j");
        split(&mut files, &[rect("left:0,0,3,5"), rect("mid:3,0,3,5")]).unwrap();
        write_changed(&dir, &files).unwrap();
        let layout_now = || Layout::parse(&fs::read(dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        assert_eq!(layout_now().default_corner, fill);

        let new_fill = Corner { height: 0x2000 + 40, texture: 2, variation: 3, layer: 3, cliff_texture: 1, ..fill };
        let mut edited = t.clone();
        for i in 0..edited.corners.len() {
            if uncovered(i % t.width, i / t.width) {
                edited.corners[i] = new_fill;
            }
        }
        let text = w3e::terrain_text(&edited).unwrap();
        assert_eq!(write_flat(&dir, FLAT_FILE, &text).unwrap(), [LAYOUT_FILE]);
        assert_eq!(layout_now().default_corner, new_fill);
        assert_eq!(read_flat(&dir, FLAT_FILE).unwrap(), text);
        // Back (Undo, saved): the old default again.
        write_flat(&dir, FLAT_FILE, &w3e::terrain_text(&t).unwrap()).unwrap();
        assert_eq!(layout_now().default_corner, fill);

        // Control: one uncovered corner other than the rest is refused, nothing written.
        let before = read_layout_files(&dir).unwrap();
        let mut odd = edited.clone();
        *odd.corners.last_mut().unwrap() = fill;
        let e = write_flat(&dir, FLAT_FILE, &w3e::terrain_text(&odd).unwrap()).unwrap_err().to_string();
        assert!(e.contains("differs from defaultCorner"), "{e}");
        assert_eq!(read_layout_files(&dir).unwrap(), before);

        // Version 12 to 11 and back: terrain.json's w3eVersion only (the corners hold no texture bits).
        let mut v11 = t.clone();
        v11.version = 11;
        assert_eq!(write_flat(&dir, FLAT_FILE, &w3e::terrain_text(&v11).unwrap()).unwrap(), [LAYOUT_FILE]);
        assert_eq!(layout_now().head.version, 11);
        assert_eq!(assemble(&read_layout_files(&dir).unwrap()).unwrap(), w3e::with_version(&w3e::write(&t), 11).unwrap());
        assert_eq!(write_flat(&dir, FLAT_FILE, &w3e::terrain_text(&t).unwrap()).unwrap(), [LAYOUT_FILE]);
        assert_eq!(read_layout_files(&dir).unwrap(), before, "12 to 11 to 12: the same files");
        let _ = fs::remove_dir_all(&dir);
    }

    /// The flat names of a split project: listed with what they are made from, read as merge would write them,
    /// written back into the owning subterrain only; a write that can't be kept writes nothing; two writes at once
    /// both land.
    #[test]
    fn flat_files_of_a_split_project() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-flat-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(flat_views(&dir).unwrap(), None, "a flat project has no flat views");
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        flat.remove("war3map.j");
        with_objects(&mut flat, 8);
        let mut files = flat.clone();
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        write_changed(&dir, &files).unwrap();

        let views = flat_views(&dir).unwrap().unwrap();
        assert_eq!(views.iter().map(|v| v.name).collect::<Vec<_>>(), FLAT_NAMES.to_vec());
        assert!(views[0].sources.contains(&"terrain/terrain.json".to_string()) && views[0].sources.contains(&"terrain/ne/terrain.txt".to_string()));
        assert!(!views[0].sources.iter().any(|s| s.ends_with("units.json")), "{:?}", views[0].sources);
        // The choice of open subterrains too (`crate::terrain_open`): changing it changes what the flat files hold.
        assert_eq!(
            views[2].sources,
            ["terrain/terrain.json", "terrain/sw/units.json", "terrain/se/units.json", "terrain/nw/units.json", "terrain/ne/units.json", "../build/open-subterrains.json"]
        );
        for name in FLAT_NAMES {
            assert_eq!(read_flat(&dir, name).unwrap(), flat[name], "{name}");
        }

        // The same content: nothing written. One corner in the north-east: that subterrain's ground only.
        assert!(write_flat(&dir, FLAT_FILE, &flat[FLAT_FILE]).unwrap().is_empty());
        let mut edited = t.clone();
        edited.corners[(t.height - 1) * t.width + t.width - 1].height += 4;
        let text = w3e::terrain_text(&edited).unwrap();
        assert_eq!(write_flat(&dir, FLAT_FILE, &text).unwrap(), ["terrain/ne/terrain.txt"]);
        assert_eq!(read_flat(&dir, FLAT_FILE).unwrap(), text);
        // A unit over the seam: the two files it left and entered.
        let units = String::from_utf8(flat["war3mapUnits.doo.json"].clone()).unwrap().replacen("-500.0", "100.0", 1);
        assert_eq!(write_flat(&dir, "war3mapUnits.doo.json", units.as_bytes()).unwrap(), ["terrain/se/units.json", "terrain/sw/units.json"]);
        assert!(objects::same(&read_flat(&dir, "war3mapUnits.doo.json").unwrap(), units.as_bytes()));

        // Refused, nothing written: another canvas whose offset moved by part of a tile (Map Size moves it by tiles),
        // text that isn't a terrain, a name the layout doesn't hold.
        let before = read_layout_files(&dir).unwrap();
        let mut bigger = edited.clone();
        bigger.width += 1;
        bigger.offset[0] += 1.0;
        bigger.corners = vec![bigger.corners[0]; bigger.width * bigger.height];
        let e = write_flat(&dir, FLAT_FILE, &w3e::terrain_text(&bigger).unwrap()).unwrap_err().to_string();
        assert!(e.contains("part of a tile"), "{e}");
        assert!(write_flat(&dir, FLAT_FILE, b"not a terrain").is_err());
        assert!(write_flat(&dir, "war3map.w3c.json", b"{}").is_err());
        assert_eq!(read_layout_files(&dir).unwrap(), before, "a refused write changes nothing");

        // Two writes at once, of different files: each keeps the other's change.
        let mut moved = edited.clone();
        moved.corners[0].height += 8;
        let text2 = w3e::terrain_text(&moved).unwrap();
        let regions = String::from_utf8(flat["war3map.w3r.json"].clone()).unwrap().replace("\"r\"", "\"renamed\"");
        std::thread::scope(|s| {
            s.spawn(|| write_flat(&dir, FLAT_FILE, &text2).unwrap());
            s.spawn(|| write_flat(&dir, "war3map.w3r.json", regions.as_bytes()).unwrap());
        });
        assert_eq!(read_flat(&dir, FLAT_FILE).unwrap(), text2);
        assert!(String::from_utf8(read_flat(&dir, "war3map.w3r.json").unwrap()).unwrap().contains("renamed"));

        // A terrain.json that can't be read: the terrain alone is listed, and reading it says why.
        fs::write(dir.join(LAYOUT_FILE), b"{").unwrap();
        let views = flat_views(&dir).unwrap().unwrap();
        assert_eq!(views.iter().map(|v| v.name).collect::<Vec<_>>(), [FLAT_FILE]);
        assert!(read_flat(&dir, FLAT_FILE).unwrap_err().to_string().contains("isn't JSON"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A creation number new in a write and above every id range (what Studio's allocator hands out once a
    /// subterrain's ranges are full): its block is recorded in terrain.json for the subterrain holding the object, in
    /// the same write. Numbers already there, inside a range or below the top record nothing.
    #[test]
    fn a_new_number_above_every_range_records_its_range() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-ranges-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        flat.remove("war3map.j");
        with_objects(&mut flat, 8);
        let mut files = flat.clone();
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        write_changed(&dir, &files).unwrap();
        let ranges = |name: &str| Layout::parse(&fs::read(dir.join(LAYOUT_FILE)).unwrap()).unwrap().subterrains.into_iter().find(|s| s.name == name).unwrap().id_ranges;
        assert_eq!(ranges("sw"), [[10000, 19999]]);
        // The flat units with one more at the end (so no other entry's place changes).
        let unit_at = |n: u32, x: f64, y: f64| {
            let mut doc: Value = serde_json::from_slice(&flat["war3mapUnits.doo.json"]).unwrap();
            doc["units"].as_array_mut().unwrap().push(serde_json::json!({"id": "hfoo", "position": [x, y, 0.0], "editorId": n}));
            serde_json::to_string_pretty(&doc).unwrap() + "\n"
        };
        let units = |n: u32| unit_at(n, -500.0, 10.0);
        // A number typed by hand below the top, and one inside ne's range, in sw: nothing recorded.
        for n in [15, 40000] {
            let written = write_flat(&dir, "war3mapUnits.doo.json", units(n).as_bytes()).unwrap();
            assert_eq!(written, ["terrain/sw/units.json"], "{n}");
        }
        // 50003 in sw: above every range (ne's ends at 49999).
        let text = units(50003);
        let written = write_flat(&dir, "war3mapUnits.doo.json", text.as_bytes()).unwrap();
        assert_eq!(written, ["terrain/sw/units.json", "terrain/terrain.json"]);
        assert_eq!(ranges("sw"), [[10000, 19999], [50000, 59999]]);
        let json = String::from_utf8(fs::read(dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        assert!(json.contains("\"idRange\": [[10000, 19999], [50000, 59999]]\n") && json.contains("\"idRange\": [20000, 29999]\n"), "{json}");
        // The same file again (the number isn't new now), and the object moved to ne: nothing more recorded.
        assert!(write_flat(&dir, "war3mapUnits.doo.json", text.as_bytes()).unwrap().is_empty());
        let moved = unit_at(50003, 400.0, 700.0);
        assert_eq!(write_flat(&dir, "war3mapUnits.doo.json", moved.as_bytes()).unwrap(), ["terrain/ne/units.json", "terrain/sw/units.json"]);
        assert_eq!(ranges("ne"), [[40000, 49999]]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The test terrain with objects and pathing overrides over the seams, split 2×2 with the overrides sliced in: the
    /// flat files and the split ones.
    type Files = BTreeMap<String, Vec<u8>>;

    fn split_with_everything() -> (Files, Files, Vec<u8>) {
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        let mut files = flat.clone();
        split(&mut files, &grid_2x2(t.width, t.height)).unwrap();
        let json = crate::terrain_pathing::sample_json([t.width, t.height]).unwrap();
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        files.extend(crate::terrain_pathing::slice(&json, &layout).unwrap());
        (flat, files, json)
    }

    fn plan(list: &[&str]) -> Vec<Planned> {
        list.iter().map(|s| s.parse().unwrap()).collect()
    }

    /// What `relayout` must keep: the flat files come back the same, so do the pathing overrides; every object lies in
    /// the subterrain that owns its position (a region by its minimum corner).
    fn assert_lossless(files: &BTreeMap<String, Vec<u8>>, flat: &BTreeMap<String, Vec<u8>>, json: &[u8], what: &str) {
        let layout = Layout::parse(&files[LAYOUT_FILE]).unwrap();
        let mut back = files.clone();
        assert!(flatten(&mut back).unwrap(), "{what}");
        assert_eq!(&back, flat, "{what}: the map changed");
        assert_eq!(crate::terrain_pathing::assemble(&layout, &|p| files.get(p).cloned()).unwrap().as_deref(), Some(json), "{what}: the pathing overrides changed");
        for (i, s) in layout.subterrains.iter().enumerate() {
            for (kind, list, x, y) in [(Kind::Units, "units", "position", ""), (Kind::Doodads, "doodads", "position", ""), (Kind::Regions, "regions", "left", "bottom")] {
                let doc: Value = serde_json::from_slice(&files[&s.object_path(kind)]).unwrap();
                for e in doc[list].as_array().unwrap() {
                    let (px, py) = if y.is_empty() { (e[x][0].as_f64().unwrap(), e[x][1].as_f64().unwrap()) } else { (e[x].as_f64().unwrap(), e[y].as_f64().unwrap()) };
                    assert_eq!(objects::owner(&layout.subterrains, layout.offset(), px, py), i, "{what}: {list} at {px},{py} is in {}", s.name);
                }
            }
        }
    }

    #[test]
    fn subterrains_renamed_joined_resized_and_new_keep_the_map_ids_and_folders() {
        let (flat, split, json) = split_with_everything();
        let ranges = |files: &BTreeMap<String, Vec<u8>>, name: &str| Layout::parse(&files[LAYOUT_FILE]).unwrap().subterrains.into_iter().find(|s| s.name == name).map(|s| (s.folder, s.id_ranges));
        // The grid's rows are 0–2 and 3–6, columns 0–3 and 4–8; sw 10000…, se 20000…, nw 30000…, ne 40000….
        let mut files = split.clone();
        relayout(&mut files, &plan(&["south=sw+se:0,0,9,3", "west=nw:0,3,4,4", "ne:4,3,5,4"])).unwrap();
        assert_lossless(&files, &flat, &json, "joined and renamed");
        assert_eq!(ranges(&files, "south"), Some(("south".into(), vec![[10000, 19999], [20000, 29999]])), "a join keeps both ranges");
        assert_eq!(ranges(&files, "west"), Some(("west".into(), vec![[30000, 39999]])), "a rename keeps its range, the folder follows the name");
        assert_eq!(ranges(&files, "ne"), Some(("ne".into(), vec![[40000, 49999]])));
        assert!(files.keys().all(|k| !k.starts_with("terrain/sw/") && !k.starts_with("terrain/nw/")), "the old folders' files are gone");
        assert!(files.contains_key("terrain/south/pathing.txt") && files.contains_key("terrain/south/units.json"));
        // Resized (the seam moved one corner east) and a new one carved out: the new one gets the next block.
        let mut files = split.clone();
        relayout(&mut files, &plan(&["sw:0,0,2,3", "mid:2,0,3,3", "se:5,0,4,3", "nw:0,3,5,4", "ne:5,3,4,4"])).unwrap();
        assert_lossless(&files, &flat, &json, "resized, one new");
        assert_eq!(ranges(&files, "mid"), Some(("mid".into(), vec![[50000, 59999]])));
        assert_eq!(ranges(&files, "nw"), Some(("nw".into(), vec![[30000, 39999]])));
        // The same layout again: the same files.
        let mut same = split.clone();
        relayout(&mut same, &plan(&["sw:0,0,4,3", "se:4,0,5,3", "nw:0,3,4,4", "ne:4,3,5,4"])).unwrap();
        assert_eq!(same, split);
        // Refused, the files as they were: an overlap, a corner left out that isn't the default one, an old subterrain
        // that isn't there or goes into two, a folder that would only change its case, no subterrain.
        for (bad, why) in [
            (vec!["sw:0,0,5,3", "se:4,0,5,3", "nw:0,3,4,4", "ne:4,3,5,4"], "overlap"),
            (vec!["sw:0,0,4,3", "nw:0,3,4,4", "ne:4,3,5,4"], "would be lost"),
            (vec!["x=nope:0,0,9,7"], "no subterrain \"nope\""),
            (vec!["a=sw:0,0,4,3", "b=sw+se:4,0,5,3", "nw:0,3,4,4", "ne:4,3,5,4"], "both"),
            (vec!["SW=sw:0,0,4,3", "se:4,0,5,3", "nw:0,3,4,4", "ne:4,3,5,4"], "only the case"),
        ] {
            let mut f = split.clone();
            let e = relayout(&mut f, &plan(&bad)).unwrap_err().to_string();
            assert!(e.contains(why), "{bad:?}: {e}");
            assert_eq!(f, split, "{bad:?}: refused, yet changed");
        }
        let mut f = split.clone();
        assert!(relayout(&mut f, &[]).is_err());
        assert_eq!("a=b+c:1,2,3,4".parse::<Planned>().unwrap(), Planned { rect: rect("a:1,2,3,4"), from: Some(vec!["b".into(), "c".into()]) });
        assert_eq!("a=:1,2,3,4".parse::<Planned>().unwrap().from, Some(vec![]));
        assert_eq!("a:1,2,3,4".parse::<Planned>().unwrap().from, None);
    }

    /// Random layouts, one after the other (fixed seed): a canvas cut into rectangles by random cuts, each continuing a
    /// random old subterrain or none. Every relayout keeps the map, the pathing overrides and every object in the
    /// subterrain that owns its position, and the ranges of what it continues; one that drops a rectangle either
    /// works (its corners were all the default one) or leaves the files as they were.
    #[test]
    fn random_layouts_lose_nothing() {
        let (flat, mut files, json) = split_with_everything();
        let mut seed: u64 = 0x5eed_7e44;
        let mut next = |n: usize| -> usize {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) as usize) % n.max(1)
        };
        eprintln!("random_layouts_lose_nothing: seed 0x5eed7e44");
        let (mut ok, mut refused) = (0, 0);
        for round in 0..60 {
            let mut rects = vec![(0usize, 0usize, 9usize, 7usize)];
            for _ in 0..next(5) {
                let k = next(rects.len());
                let (x, y, w, h) = rects[k];
                if next(2) == 0 && w > 1 {
                    let c = 1 + next(w - 1);
                    rects[k] = (x, y, c, h);
                    rects.push((x + c, y, w - c, h));
                } else if h > 1 {
                    let c = 1 + next(h - 1);
                    rects[k] = (x, y, w, c);
                    rects.push((x, y + c, w, h - c));
                }
            }
            let old = Layout::parse(&files[LAYOUT_FILE]).unwrap();
            let mut olds: Vec<&Subterrain> = old.subterrains.iter().collect();
            let mut list = Vec::new();
            for (i, (x, y, w, h)) in rects.iter().enumerate() {
                let from = if !olds.is_empty() && next(3) > 0 { vec![olds.remove(next(olds.len())).name.clone()] } else { vec![] };
                list.push(Planned { rect: Rect { name: format!("r{round}_{i}"), x: *x, y: *y, w: *w, h: *h }, from: Some(from) });
            }
            let drop = list.len() > 1 && next(6) == 0;
            if drop {
                list.remove(next(list.len()));
            }
            let mut f = files.clone();
            match relayout(&mut f, &list) {
                Ok(()) => {
                    assert_lossless(&f, &flat, &json, &format!("round {round}"));
                    let new = Layout::parse(&f[LAYOUT_FILE]).unwrap();
                    for p in &list {
                        let mut want: Vec<[u32; 2]> = p.from.iter().flatten().flat_map(|n| old.subterrains.iter().find(|s| &s.name == n).unwrap().id_ranges.clone()).collect();
                        want.sort();
                        let got = &new.subterrains.iter().find(|s| s.name == p.rect.name).unwrap().id_ranges;
                        if !want.is_empty() {
                            assert_eq!(got, &want, "round {round}: {}", p.rect.name);
                        }
                    }
                    files = f;
                    ok += 1;
                }
                Err(e) => {
                    assert!(drop, "round {round}: a layout covering the canvas was refused: {e}");
                    assert_eq!(f, files, "round {round}: refused, yet changed");
                    refused += 1;
                }
            }
        }
        assert!(ok > 30 && refused > 0, "ok {ok}, refused {refused}: the rounds reached too little");
    }

    /// On disk: a renamed subterrain's folder goes, the open choice follows the names, the derived files' record stays
    /// fresh, and a merge afterwards gives back the flat files the project had before it was split.
    #[test]
    fn a_relayout_on_disk_renames_folders_and_keeps_the_open_choice() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-relayout-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        crate::project::create(&dir, None).unwrap();
        let map_dir = dir.join("map");
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        write_changed(&map_dir, &flat).unwrap();
        fs::write(map_dir.join("war3map.wpm"), b"pathing").unwrap();
        crate::derived::record_now(&dir).unwrap();
        let json = crate::terrain_pathing::sample_json([t.width, t.height]).unwrap();
        fs::create_dir_all(dir.join(".w3proj")).unwrap();
        fs::write(crate::terrain_pathing::json_path(&dir), &json).unwrap();
        split_project(&dir, &grid_2x2(t.width, t.height)).unwrap();
        let layout = Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        crate::terrain_open::store(&dir, &layout, &["sw".into(), "ne".into()]).unwrap();
        let before: Vec<String> = crate::project::walk(&dir).unwrap();

        // Refused: nothing on disk changes.
        assert!(relayout_project(&dir, &plan(&["sw:0,0,4,3", "nw:0,3,4,4", "ne:4,3,5,4"])).is_err());
        assert_eq!(crate::project::walk(&dir).unwrap(), before);

        let done = relayout_project(&dir, &plan(&["south_west=sw:0,0,4,3", "se:4,0,5,3", "north=nw+ne:0,3,9,4"])).unwrap();
        assert!(done.removed.iter().any(|p| p == "map/terrain/sw/terrain.txt") && done.written.iter().any(|p| p == "map/terrain/south_west/terrain.txt"), "{done:?}");
        assert!(!map_dir.join("terrain").join("sw").exists() && !map_dir.join("terrain").join("nw").exists() && !map_dir.join("terrain").join("ne").exists(), "the old folders are gone");
        assert!(map_dir.join("terrain").join("se").join("terrain.txt").is_file());
        let open = crate::terrain_open::parse(&fs::read(crate::terrain_open::path(&dir)).unwrap()).unwrap();
        assert_eq!(open, ["south_west", "north"], "sw was open, so is south_west; ne was, so is north; se wasn't");
        assert_eq!(crate::derived::check(&dir).unwrap(), crate::derived::Freshness::Fresh, "the same map: the derived files still follow");
        assert_eq!(crate::terrain_pathing::assemble(&Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).unwrap()).unwrap(), &|p| fs::read(crate::paths::join_rel(&map_dir, p)).ok()).unwrap(), Some(json.clone()));
        fs::remove_file(crate::terrain_open::path(&dir)).unwrap();
        merge_project(&dir).unwrap();
        for (name, bytes) in &flat {
            assert_eq!(&fs::read(map_dir.join(name)).unwrap(), bytes, "{name} after split, relayout and merge");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// The layout editor: a preview says what a split or relayout would write and which objects change subterrain,
    /// writing nothing, and refuses with the change's own reason; a change kept for undo is taken back byte for byte
    /// (the open choice and the derived files' record too) and made again, and refused once a file changed since.
    #[test]
    fn a_relayout_previewed_taken_back_and_made_again() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-undo-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        crate::project::create(&dir, None).unwrap();
        let map_dir = dir.join("map");
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        write_changed(&map_dir, &flat).unwrap();
        fs::write(map_dir.join("war3map.wpm"), b"pathing").unwrap();
        crate::derived::record_now(&dir).unwrap();
        let disk = || -> Vec<(String, Vec<u8>)> { crate::project::walk(&dir).unwrap().into_iter().map(|p| (p.clone(), fs::read(crate::paths::join_rel(&dir, &p)).unwrap())).collect() };

        // A split previewed: one subterrain with every object, the flat files to go; nothing written.
        let flat_disk = disk();
        let p = split_preview(&dir, &[]).unwrap();
        assert_eq!(p.subterrains.iter().map(|s| (s.name.as_str(), s.doodads, s.units, s.regions)).collect::<Vec<_>>(), [("main", 5, 4, 1)]);
        assert!(p.written.contains(&"map/terrain/terrain.json".to_string()) && p.removed.contains(&"map/war3map.w3e.txt".to_string()), "{p:?}");
        assert!(p.moves.is_empty());
        assert!(split_preview(&dir, &[rect("west:0,0,2,3")]).unwrap_err().to_string().contains("would be lost"));
        assert_eq!(disk(), flat_disk, "a preview writes nothing");

        split_project(&dir, &grid_2x2(t.width, t.height)).unwrap();
        let layout = Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        crate::terrain_open::store(&dir, &layout, &["sw".into(), "ne".into()]).unwrap();
        let split_disk = disk();
        // Column 0 (the objects at world x -500) into a new subterrain: those of sw and nw move into it.
        let new = plan(&["west=:0,0,1,7", "sw:1,0,3,3", "se:4,0,5,3", "nw:1,3,3,4", "ne:4,3,5,4"]);
        let p = relayout_preview(&dir, &new).unwrap();
        let moves: Vec<(&str, &str, &str, usize)> = p.moves.iter().map(|m| (m.kind, m.from.as_str(), m.to.as_str(), m.count)).collect();
        assert_eq!(moves, [("doodads", "nw", "west", 1), ("doodads", "sw", "west", 1), ("units", "nw", "west", 1), ("units", "sw", "west", 1)]);
        assert_eq!(p.subterrains.iter().map(|s| (s.name.as_str(), s.units, s.from.clone())).collect::<Vec<_>>()[..2], [("west", 2, vec![]), ("sw", 0, vec!["sw".to_string()])]);
        assert_eq!(p.subterrains[0].id_ranges, [[50000, 59999]], "a new one gets the next block");
        assert!(p.written.contains(&"map/terrain/west/units.json".to_string()) && p.removed.is_empty(), "{p:?}");
        let refused = relayout_preview(&dir, &plan(&["sw:0,0,4,3", "nw:0,3,4,4", "ne:4,3,5,4"])).unwrap_err().to_string();
        assert!(refused.contains("would be lost"), "{refused}");
        assert_eq!(disk(), split_disk, "a preview writes nothing");

        // Applied, kept for undo; the preview said what it wrote.
        let (done, before, after) = relayout_project_undoable(&dir, &new).unwrap();
        assert_eq!(done.written, p.written);
        let applied_disk = disk();
        assert_ne!(applied_disk, split_disk);
        assert_eq!(crate::terrain_open::parse(after.open.as_deref().unwrap()).unwrap(), ["west", "sw", "ne"], "a new one is open");
        // Taken back: every file as before, the new folder gone, the open choice back, the derived files still follow.
        let back = restore_layout(&dir, &after, &before).unwrap();
        assert!(back.removed.contains(&"map/terrain/west/units.json".to_string()) && back.written.contains(&crate::terrain_open::NAME.to_string()), "{back:?}");
        assert_eq!(disk(), split_disk);
        assert!(!map_dir.join("terrain").join("west").exists());
        assert_eq!(crate::derived::check(&dir).unwrap(), crate::derived::Freshness::Fresh);
        // Made again, then a file changed since: taking it back is refused and changes nothing.
        restore_layout(&dir, &before, &after).unwrap();
        assert_eq!(disk(), applied_disk);
        let units = map_dir.join("terrain").join("west").join("units.json");
        let original = fs::read(&units).unwrap();
        let edited = [original.clone(), b" ".to_vec()].concat();
        fs::write(&units, &edited).unwrap();
        let changed = disk();
        let e = restore_layout(&dir, &after, &before).unwrap_err().to_string();
        assert!(e.contains("changed since (map/terrain/west/units.json)"), "{e}");
        assert_eq!(disk(), changed);
        // Control: refused when the layout isn't the one it was made from, also for the open choice alone.
        fs::write(&units, &original).unwrap();
        assert_eq!(disk(), applied_disk);
        fs::remove_file(crate::terrain_open::path(&dir)).unwrap();
        assert!(restore_layout(&dir, &after, &before).unwrap_err().to_string().contains(crate::terrain_open::NAME));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The flat object files as the app's Map Size leaves them for terrain `t`: objects strictly inside the new map, the
    /// special doodads moved with their tiles (those off the map gone), regions whose minimum corner is off the map gone.
    fn objects_map_sized(flat: &Files, t: &Terrain, shift: [i64; 2]) -> Files {
        let (left, bottom) = (f64::from(t.offset[0]), f64::from(t.offset[1]));
        let (right, top) = (left + 128.0 * (t.width - 1) as f64, bottom + 128.0 * (t.height - 1) as f64);
        let inside = |x: f64, y: f64| left < x && x < right && bottom < y && y < top;
        let mut out = Files::new();
        for (name, list, special) in [("war3map.doo.json", "doodads", true), ("war3mapUnits.doo.json", "units", false), ("war3map.w3r.json", "regions", false)] {
            let mut doc: Value = serde_json::from_slice(&flat[name]).unwrap();
            doc[list].as_array_mut().unwrap().retain(|e| match e.get("position") {
                Some(p) => inside(p[0].as_f64().unwrap(), p[1].as_f64().unwrap()),
                None => inside(e["left"].as_f64().unwrap(), e["bottom"].as_f64().unwrap()),
            });
            if special {
                let specials = doc["specials"].as_array_mut().unwrap();
                for s in specials.iter_mut() {
                    s["x"] = (s["x"].as_i64().unwrap() + shift[0]).into();
                    s["y"] = (s["y"].as_i64().unwrap() + shift[1]).into();
                }
                specials.retain(|s| (0..t.width as i64 - 1).contains(&s["x"].as_i64().unwrap()) && (0..t.height as i64 - 1).contains(&s["y"].as_i64().unwrap()));
            }
            out.insert(name.into(), [serde_json::to_vec_pretty(&doc).unwrap(), b"\n".to_vec()].concat());
        }
        out
    }

    /// Map Size on a split terrain (what `write_flat` does when the terrain comes with another size): random changes of
    /// the four sides (seeded), the terrain and objects as the app's resize leaves them. The layout's files then hold
    /// exactly that map; every object lies in the subterrain owning its position; the subterrains left keep name,
    /// folder and ranges; the pathing overrides move with their ground (those off the map go). A growth shrunk back
    /// gives the split files back byte for byte (nothing was cut). A partial load refuses the change.
    #[test]
    fn random_map_sizes_keep_the_split_map() {
        let (flat, split, json) = split_with_everything();
        let old_layout = Layout::parse(&split[LAYOUT_FILE]).unwrap();
        let old_t = w3e::terrain_from_text(&flat[FLAT_FILE]).unwrap();
        let old_cells = crate::terrain_pathing::parse_json(&json, old_layout.corners()).unwrap();
        let mut seed: u64 = 0x5eed_512e;
        let mut next = |n: i64| -> i64 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) % n as u64) as i64
        };
        eprintln!("random_map_sizes_keep_the_split_map: seed 0x5eed512e");
        let (mut grown_back, mut cut, mut dropped) = (0, 0, 0);
        for round in 0..60 {
            let mut change = [0i64; 4];
            for c in change.iter_mut() {
                *c = next(9) - 4;
            }
            // At least two corners each way.
            if old_t.width as i64 + change[0] + change[1] < 2 || old_t.height as i64 + change[2] + change[3] < 2 {
                continue;
            }
            let t = map_sized(&old_t, change);
            let shift = [change[0], change[2]];
            let objects = objects_map_sized(&flat, &t, shift);
            let mut files = split.clone();
            files.insert(FLAT_FILE.into(), w3e::terrain_text(&t).unwrap());
            files.extend(objects.clone());
            let flats: Flats = KINDS.into_iter().map(|k| (k, objects[k.flat()].clone())).collect();
            let out = resized_files(&files, &old_layout, &t, &flats, Some(&old_layout.objects.twice)).unwrap_or_else(|e| panic!("round {round} {change:?}: {e}"));
            assert!(out.keys().all(|k| under_dir(k)), "round {round}");
            let layout = Layout::parse(&out[LAYOUT_FILE]).unwrap();
            assert_eq!(layout.corners(), [t.width, t.height]);
            // The map is the resized one.
            let mut back = out.clone();
            assert!(flatten(&mut back).unwrap());
            assert_eq!(back[FLAT_FILE], files[FLAT_FILE], "round {round} {change:?}: the terrain");
            for (name, bytes) in &objects {
                assert!(objects::same(&back[name], bytes), "round {round} {change:?}: {name}");
            }
            // Owners by position, names, folders and ranges kept.
            for (i, s) in layout.subterrains.iter().enumerate() {
                let was = old_layout.subterrains.iter().find(|o| o.name == s.name).expect("only old subterrains");
                assert_eq!((&s.folder, &s.id_ranges), (&was.folder, &was.id_ranges), "round {round}");
                for (kind, list) in [(Kind::Units, "units"), (Kind::Doodads, "doodads")] {
                    let doc: Value = serde_json::from_slice(&out[&s.object_path(kind)]).unwrap();
                    for e in doc[list].as_array().unwrap() {
                        let (x, y) = (e["position"][0].as_f64().unwrap(), e["position"][1].as_f64().unwrap());
                        assert_eq!(objects::owner(&layout.subterrains, layout.offset(), x, y), i, "round {round}: {list} at {x},{y}");
                    }
                }
            }
            dropped += old_layout.subterrains.len() - layout.subterrains.len();
            // The pathing overrides moved with their ground.
            let (w, h) = (4 * (t.width - 1) as i64, 4 * (t.height - 1) as i64);
            let want: Vec<crate::terrain_pathing::Cell> = old_cells
                .iter()
                .filter_map(|c| {
                    let (x, y) = (i64::from(c.x) + 4 * shift[0], i64::from(c.y) + 4 * shift[1]);
                    (x >= 0 && y >= 0 && x < w && y < h).then_some(crate::terrain_pathing::Cell { x: x as u32, y: y as u32, ..*c })
                })
                .collect();
            let got = crate::terrain_pathing::assemble(&layout, &|p| out.get(p).cloned()).unwrap();
            if want.is_empty() {
                assert_eq!(got, None, "round {round}");
            } else {
                assert_eq!(got, Some(crate::terrain_pathing::json_text([t.width, t.height], &want)), "round {round} {change:?}: the overrides");
            }
            // Grown only: shrunk back, the split files as they were.
            if change.iter().all(|c| *c >= 0) {
                let mut again = out.clone();
                again.insert(FLAT_FILE.into(), flat[FLAT_FILE].clone());
                let flats: Flats = KINDS.into_iter().map(|k| (k, flat[k.flat()].clone())).collect();
                let undone = resized_files(&again, &layout, &old_t, &flats, Some(&layout.objects.twice)).unwrap();
                let before: Files = split.iter().filter(|(k, _)| under_dir(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
                assert_eq!(undone, before, "round {round} {change:?}: grown and shrunk back");
                grown_back += 1;
            } else {
                cut += 1;
            }
        }
        assert!(grown_back > 0 && cut > 20 && dropped > 0, "grown back {grown_back}, cut {cut}, subterrains cut away {dropped}: the rounds reached too little");
        // An offset moved by part of a tile is refused.
        let mut odd = map_sized(&old_t, [1, 0, 0, 0]);
        odd.offset[0] += 1.0;
        assert!(canvas_shift(&old_layout, &odd).unwrap_err().to_string().contains("part of a tile"));
    }

    /// On disk: Map Size cutting the east half off a 2×2 split removes the east subterrains' folders and their pathing
    /// overrides, the west ones keep theirs; grown back, the east is the west ones' (the ground Map Size adds copies the
    /// edge), and the map reads as written.
    #[test]
    fn map_size_on_disk_removes_what_it_cuts_away() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-mapsize-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        crate::project::create(&dir, None).unwrap();
        let map_dir = dir.join("map");
        let t = terrain(12, false);
        let mut flat = flat_files(&t);
        with_objects(&mut flat, 8);
        write_changed(&map_dir, &flat).unwrap();
        let json = crate::terrain_pathing::json_path(&dir);
        fs::create_dir_all(json.parent().unwrap()).unwrap();
        fs::write(&json, crate::terrain_pathing::sample_json([t.width, t.height]).unwrap()).unwrap();
        split_project(&dir, &grid_2x2(t.width, t.height)).unwrap();
        assert!(map_dir.join("terrain/se/pathing.txt").is_file() || map_dir.join("terrain/ne/pathing.txt").is_file());
        // Cut 5 corners off the east (the east subterrains start at corner 4): objects there go, as Map Size removes them.
        let cut = map_sized(&t, [0, -5, 0, 0]);
        for (name, list) in [("war3map.doo.json", "doodads"), ("war3mapUnits.doo.json", "units")] {
            let mut doc: Value = serde_json::from_slice(&read_flat(&map_dir, name).unwrap()).unwrap();
            doc[list].as_array_mut().unwrap().retain(|e| e["position"][0].as_f64().unwrap() < -100.0);
            if list == "doodads" {
                doc["specials"] = serde_json::json!([]);
            }
            write_flat(&map_dir, name, &serde_json::to_vec_pretty(&doc).unwrap()).unwrap();
        }
        let mut regions: Value = serde_json::from_slice(&read_flat(&map_dir, "war3map.w3r.json").unwrap()).unwrap();
        regions["regions"] = serde_json::json!([]);
        write_flat(&map_dir, "war3map.w3r.json", &serde_json::to_vec_pretty(&regions).unwrap()).unwrap();
        write_flat(&map_dir, FLAT_FILE, &w3e::terrain_text(&cut).unwrap()).unwrap();
        let layout = Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        assert_eq!(layout.subterrains.iter().map(|s| (s.name.as_str(), s.w)).collect::<Vec<_>>(), [("sw", 4), ("nw", 4)]);
        assert!(!map_dir.join("terrain/se").exists() && !map_dir.join("terrain/ne").exists(), "the cut subterrains' folders are gone");
        assert_eq!(read_flat(&map_dir, FLAT_FILE).unwrap(), w3e::terrain_text(&cut).unwrap());
        // The overrides on the west half stay, those cut off go.
        let cells = crate::terrain_pathing::parse_json(&crate::terrain_pathing::sample_json([t.width, t.height]).unwrap(), [t.width, t.height]).unwrap();
        let kept: Vec<_> = cells.into_iter().filter(|c| c.x < 4 * 3).collect();
        assert!(!kept.is_empty());
        let got = crate::terrain_pathing::assemble(&layout, &|p| fs::read(crate::paths::join_rel(&map_dir, p)).ok()).unwrap();
        assert_eq!(got, Some(crate::terrain_pathing::json_text([cut.width, cut.height], &kept)));
        // Grown back east: the west subterrains reach the new edge.
        let grown = map_sized(&cut, [0, 5, 0, 0]);
        write_flat(&map_dir, FLAT_FILE, &w3e::terrain_text(&grown).unwrap()).unwrap();
        let layout = Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).unwrap()).unwrap();
        assert_eq!(layout.subterrains.iter().map(|s| (s.name.as_str(), s.w)).collect::<Vec<_>>(), [("sw", 9), ("nw", 9)]);
        assert_eq!(read_flat(&map_dir, FLAT_FILE).unwrap(), w3e::terrain_text(&grown).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The growth rule of `resized_canvas` side by side, on a 65×65 canvas split 2×2 and into one `main`: the strip added
    /// on a side joins the subterrains on that side (each over its span), a corner region the corner one; the others
    /// only move with their ground. The layout still tiles the canvas. A cut takes rows off the edge ones, and one cut
    /// off entirely goes.
    #[test]
    fn map_size_grows_and_cuts_the_edge_subterrains() {
        let sub = |r: &Rect| Subterrain { name: r.name.clone(), folder: r.name.clone(), x: r.x, y: r.y, w: r.w, h: r.h, id_ranges: vec![[1, 2]] };
        let grid: Vec<Subterrain> = grid_2x2(65, 65).iter().map(sub).collect();
        let main = vec![sub(&Rect { name: "main".into(), x: 0, y: 0, w: 65, h: 65 })];
        let rects = |subs: &[Subterrain]| subs.iter().map(|s| (s.name.clone(), s.x, s.y, s.w, s.h)).collect::<Vec<_>>();
        // [west, east, south, north] in corners: the canvas and the shift resized_canvas is given (as canvas_shift makes it).
        let resized = |subs: &[Subterrain], c: [i64; 4]| {
            let new = [(65 + c[0] + c[1]) as usize, (65 + c[2] + c[3]) as usize];
            resized_canvas(subs, [65, 65], new, [c[0], c[2]]).map(|s| rects(&s))
        };
        let tiles = |subs: &[(String, usize, usize, usize, usize)], w: usize, h: usize| {
            let mut n = vec![0u8; w * h];
            for (_, x, y, sw, sh) in subs {
                for yy in *y..y + sh {
                    for xx in *x..x + sw {
                        n[yy * w + xx] += 1;
                    }
                }
            }
            n.iter().all(|&k| k == 1)
        };
        let r = |n: &str, x, y, w, h| (n.to_string(), x, y, w, h);
        // 2×2 (sw 0,0 32×32; se 32,0 33×32; nw 0,32 32×33; ne 32,32 33×33), one side at a time.
        type Want<'a> = [(&'a str, usize, usize, usize, usize); 4];
        let cases: [([i64; 4], Want); 6] = [
            ([4, 0, 0, 0], [("sw", 0, 0, 36, 32), ("se", 36, 0, 33, 32), ("nw", 0, 32, 36, 33), ("ne", 36, 32, 33, 33)]),
            ([0, 4, 0, 0], [("sw", 0, 0, 32, 32), ("se", 32, 0, 37, 32), ("nw", 0, 32, 32, 33), ("ne", 32, 32, 37, 33)]),
            ([0, 0, 4, 0], [("sw", 0, 0, 32, 36), ("se", 32, 0, 33, 36), ("nw", 0, 36, 32, 33), ("ne", 32, 36, 33, 33)]),
            ([0, 0, 0, 4], [("sw", 0, 0, 32, 32), ("se", 32, 0, 33, 32), ("nw", 0, 32, 32, 37), ("ne", 32, 32, 33, 37)]),
            // Two sides at once: the corner region (west and north) is nw's, the one subterrain on both sides.
            ([8, 0, 0, 4], [("sw", 0, 0, 40, 32), ("se", 40, 0, 33, 32), ("nw", 0, 32, 40, 37), ("ne", 40, 32, 33, 37)]),
            // Every side: each corner region to its corner subterrain.
            ([4, 4, 4, 4], [("sw", 0, 0, 36, 36), ("se", 36, 0, 37, 36), ("nw", 0, 36, 36, 37), ("ne", 36, 36, 37, 37)]),
        ];
        for (c, want) in cases {
            let got = resized(&grid, c).unwrap();
            assert_eq!(got, want.iter().map(|&(n, x, y, w, h)| r(n, x, y, w, h)).collect::<Vec<_>>(), "2×2 grown by {c:?}");
            assert!(tiles(&got, (65 + c[0] + c[1]) as usize, (65 + c[2] + c[3]) as usize), "2×2 grown by {c:?} tiles the canvas");
            // `main` covers the whole new canvas.
            assert_eq!(resized(&main, c).unwrap(), vec![r("main", 0, 0, (65 + c[0] + c[1]) as usize, (65 + c[2] + c[3]) as usize)], "main grown by {c:?}");
        }
        // Cuts: 8 off the west and 4 off the north take them off the edge subterrains; the others keep their size.
        let got = resized(&grid, [-8, 0, 0, -4]).unwrap();
        assert_eq!(got, vec![r("sw", 0, 0, 24, 32), r("se", 24, 0, 33, 32), r("nw", 0, 32, 24, 29), r("ne", 24, 32, 33, 29)]);
        assert!(tiles(&got, 57, 61));
        // 36 off the west: the west column (32 wide) is gone entirely, the east one is the canvas's west edge now.
        let got = resized(&grid, [-36, 0, 0, 0]).unwrap();
        assert_eq!(got, vec![r("se", 0, 0, 29, 32), r("ne", 0, 32, 29, 33)]);
        assert!(tiles(&got, 29, 65));
        // Cut and grown at once (west cut, east grown): the east column takes the new strip.
        assert_eq!(resized(&grid, [-4, 8, 0, 0]).unwrap(), vec![r("sw", 0, 0, 28, 32), r("se", 28, 0, 41, 32), r("nw", 0, 32, 28, 33), r("ne", 28, 32, 41, 33)]);
        assert_eq!(resized(&main, [-8, 0, -4, 0]).unwrap(), vec![r("main", 0, 0, 57, 61)]);
        // Nothing left is refused (control: a canvas of 0 corners leaves no rectangle).
        assert!(resized_canvas(&grid, [65, 65], [0, 65], [-65, 0]).is_err());
    }

    /// The mini map's terrain and placed objects (tests/fixtures/mini-map), flat.
    fn mini_flat() -> Files {
        let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map");
        FLAT_NAMES.iter().map(|n| (n.to_string(), fs::read(mini.join(n)).unwrap())).collect()
    }

    /// A split that fails leaves the files as they were: a sync tries it on the map's files themselves, not on a copy
    /// (`split_incoming`), and keeps them flat when it fails.
    #[test]
    fn a_split_that_fails_changes_no_file() {
        let mut flat = mini_flat();
        flat.insert("war3map.wpm".into(), vec![1, 2, 3]);
        let mut ok = flat.clone();
        split(&mut ok, &[]).unwrap();
        assert_ne!(ok, flat, "control: a split that works changes the files");
        for (name, bad) in [(Kind::Units.flat(), &b"{ not json"[..]), (FLAT_FILE, &b"not a terrain"[..])] {
            let mut files = flat.clone();
            files.insert(name.to_string(), bad.to_vec());
            let before = files.clone();
            assert!(split(&mut files, &[]).is_err(), "{name}");
            assert_eq!(files, before, "{name}");
        }
    }

    /// A split project whose map had no file of a kind when it was split gains its first object of that kind: the
    /// write goes into every subterrain by position, with the id-range rules, never beside the layout; read back and
    /// packed, the object files are the flat project's bytes. A flat file of the kind that an older version left beside
    /// the layout is read as before, stays where it is through a relayout, and goes in on the next write of it (the
    /// numbers it held twice still allowed, a new duplicate refused). With subterrains closed too; a kind kept raw stays.
    #[test]
    fn a_kind_new_after_the_split_goes_into_the_subterrains() {
        let codecs = crate::codec::Registry::default();
        let flat = mini_flat();
        let t = w3e::terrain_from_text(&flat[FLAT_FILE]).unwrap();
        let base = std::env::temp_dir().join(format!("w3proj-terrain-newkind-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        // The map without that kind's file, unpacked and split 2×2.
        let setup = |name: &str, without: Kind| -> std::path::PathBuf {
            let dir = base.join(name);
            crate::project::create(&dir, None).unwrap();
            let mut files = flat.clone();
            files.remove(without.flat());
            write_changed(&dir.join("map"), &files).unwrap();
            split_project(&dir, &grid_2x2(t.width, t.height)).unwrap();
            assert!(!layout_of(&dir.join("map")).unwrap().objects.has(without));
            dir
        };
        let encode = |kind: Kind, json: &[u8]| codecs.for_project_path(kind.flat()).unwrap().1.encode(kind.raw(), json).unwrap();
        // The object files as `w3proj pack` puts them into the map.
        let packed = |dir: &Path| -> BTreeMap<Kind, Vec<u8>> {
            let (_, _, files) = crate::project::read_project(dir).unwrap();
            KINDS.into_iter().filter(|k| files.contains_key(k.flat())).map(|k| (k, encode(k, &files[k.flat()]))).collect()
        };
        let pretty = |v: &Value| (serde_json::to_string_pretty(v).unwrap() + "\n").into_bytes();
        for kind in KINDS {
            let dir = setup(kind.name(), kind);
            let map_dir = dir.join("map");
            let layout = layout_of(&map_dir).unwrap();
            let ne = layout.subterrains.iter().find(|s| s.name == "ne").unwrap().clone();
            assert!(adopts(&map_dir, kind.flat()).unwrap() && !adopts(&map_dir, "war3map.w3c.json").unwrap());
            assert!(!flat_views(&map_dir).unwrap().unwrap().iter().any(|v| v.name == kind.flat()), "absent until written");
            // The map's own objects of the kind, and for units one more in the north-east numbered above every range
            // (as Studio's allocator does once a subterrain's ranges are full).
            let mut doc: Value = serde_json::from_slice(&flat[kind.flat()]).unwrap();
            if kind == Kind::Units {
                let mut extra = doc["units"][0].clone();
                let at = |c: usize, i: usize| f64::from(t.offset[i]) + 128.0 * (c as f64 + 0.5);
                extra["position"] = serde_json::json!([at(ne.x + 1, 0), at(ne.y + 1, 1), 0.0]);
                extra["editorId"] = 50003.into();
                doc["units"].as_array_mut().unwrap().push(extra);
            }
            let content = pretty(&doc);
            let written = write_flat(&map_dir, kind.flat(), &content).unwrap();
            let files_of_kind: Vec<String> = layout.subterrains.iter().map(|s| s.object_path(kind)).collect();
            for f in files_of_kind.iter().chain([&LAYOUT_FILE.to_string()]) {
                assert!(written.contains(f), "{}: {f} not in {written:?}", kind.name());
            }
            assert!(!map_dir.join(kind.flat()).exists(), "{} written beside the layout", kind.flat());
            let after = layout_of(&map_dir).unwrap();
            assert!(after.objects.has(kind) && after.doo_header.is_some());
            if kind == Kind::Units {
                let ne_units: Value = serde_json::from_slice(&fs::read(map_dir.join(ne.object_path(kind))).unwrap()).unwrap();
                assert!(ne_units["units"].as_array().unwrap().iter().any(|u| u["editorId"] == 50003), "the unit in the north-east is in ne's file");
                assert_eq!(after.subterrains.iter().find(|s| s.name == "ne").unwrap().id_ranges, [[40000, 49999], [50000, 59999]]);
            }
            assert!(objects::same(&read_flat(&map_dir, kind.flat()).unwrap(), &content));
            assert!(flat_views(&map_dir).unwrap().unwrap().iter().any(|v| v.name == kind.flat()));
            assert!(write_flat(&map_dir, kind.flat(), &content).unwrap().is_empty(), "the same again: nothing written");
            // Packed: every object file is the flat project's.
            let mut want = flat.clone();
            want.insert(kind.flat().to_string(), content.clone());
            let want: BTreeMap<Kind, Vec<u8>> = KINDS.into_iter().map(|k| (k, encode(k, &want[k.flat()]))).collect();
            assert_eq!(packed(&dir), want, "{}", kind.name());
            // Deleted again (an undo of the add): the kind leaves the subterrains, the others read as they did.
            let others: BTreeMap<Kind, Vec<u8>> = packed(&dir).into_iter().filter(|(k, _)| *k != kind).collect();
            assert_eq!(delete_flat(&map_dir, kind.flat()).unwrap(), files_of_kind);
            assert!(!layout_of(&map_dir).unwrap().objects.has(kind) && files_of_kind.iter().all(|f| !map_dir.join(f).exists()));
            assert_eq!(packed(&dir), others);
            assert!(adopts(&map_dir, kind.flat()).unwrap());
        }
        // The terrain can't be deleted; nor a kind while subterrains are closed (their objects would go unseen).
        let dir = base.join(Kind::Doodads.name());
        assert!(delete_flat(&dir.join("map"), FLAT_FILE).unwrap_err().to_string().contains("isn't a file of its own"));
        crate::terrain_open::store(&dir, &layout_of(&dir.join("map")).unwrap(), &["ne".into()]).unwrap();
        let before = read_layout_files(&dir.join("map")).unwrap();
        assert!(delete_flat(&dir.join("map"), "war3mapUnits.doo.json").unwrap_err().to_string().contains("closed"));
        assert_eq!(read_layout_files(&dir.join("map")).unwrap(), before);

        // A flat file left beside the layout by an older version: read as before, kept by a relayout, moved in by the
        // next write of it.
        let dir = setup("legacy", Kind::Regions);
        let map_dir = dir.join("map");
        let mut doc: Value = serde_json::from_slice(&flat["war3map.w3r.json"]).unwrap();
        let mut twin = doc["regions"][0].clone();
        twin["name"] = "Twin".into();
        doc["regions"].as_array_mut().unwrap().push(twin);
        let legacy = pretty(&doc);
        fs::write(map_dir.join("war3map.w3r.json"), &legacy).unwrap();
        assert_eq!(packed(&dir)[&Kind::Regions], encode(Kind::Regions, &legacy));
        let layout = layout_of(&map_dir).unwrap();
        let rects: Vec<String> = layout.subterrains.iter().map(|s| format!("{}{}:{},{},{},{}", if s.name == "sw" { "south_west=" } else { "" }, s.name, s.x, s.y, s.w, s.h)).collect();
        relayout_project(&dir, &plan(&rects.iter().map(String::as_str).collect::<Vec<_>>())).unwrap();
        assert_eq!(fs::read(map_dir.join("war3map.w3r.json")).unwrap(), legacy, "a relayout leaves the flat file as it is");
        assert!(!layout_of(&map_dir).unwrap().objects.has(Kind::Regions));
        assert_eq!(packed(&dir)[&Kind::Regions], encode(Kind::Regions, &legacy), "the project still reads after the relayout");
        // A new duplicate (index 7 twice) is refused, nothing written; the old one (index 0) is the map's own.
        let mut dup = doc.clone();
        for name in ["A", "B"] {
            let mut r = doc["regions"][0].clone();
            r["name"] = name.into();
            r["index"] = 7.into();
            dup["regions"].as_array_mut().unwrap().push(r);
        }
        let before = read_layout_files(&map_dir).unwrap();
        assert!(write_flat(&map_dir, "war3map.w3r.json", &pretty(&dup)).unwrap_err().to_string().contains('7'));
        assert_eq!(read_layout_files(&map_dir).unwrap(), before, "a refused write changes nothing");
        assert!(map_dir.join("war3map.w3r.json").exists());
        doc["regions"][1]["name"] = "Renamed".into();
        let renamed = pretty(&doc);
        write_flat(&map_dir, "war3map.w3r.json", &renamed).unwrap();
        assert!(!map_dir.join("war3map.w3r.json").exists(), "moved into the subterrains");
        let layout = layout_of(&map_dir).unwrap();
        assert_eq!(layout.objects.twice.get(&Kind::Regions).map(|s| s.iter().copied().collect::<Vec<_>>()), Some(vec![0]));
        assert_eq!(packed(&dir)[&Kind::Regions], encode(Kind::Regions, &renamed));

        // Subterrains closed (only ne open): the first units still go into every subterrain's file.
        let dir = setup("partial", Kind::Units);
        let map_dir = dir.join("map");
        crate::terrain_open::store(&dir, &layout_of(&map_dir).unwrap(), &["ne".into()]).unwrap();
        write_flat(&map_dir, "war3mapUnits.doo.json", &flat["war3mapUnits.doo.json"]).unwrap();
        assert!(!map_dir.join("war3mapUnits.doo.json").exists() && layout_of(&map_dir).unwrap().objects.has(Kind::Units));
        fs::remove_file(crate::terrain_open::path(&dir)).unwrap();
        assert_eq!(packed(&dir)[&Kind::Units], encode(Kind::Units, &flat["war3mapUnits.doo.json"]));

        // A kind kept raw stays where it is: not adopted, a write into the layout refused.
        let dir = setup("raw", Kind::Regions);
        let map_dir = dir.join("map");
        fs::write(map_dir.join("war3map.w3r"), b"raw").unwrap();
        assert!(!adopts(&map_dir, "war3map.w3r.json").unwrap());
        assert!(write_flat(&map_dir, "war3map.w3r.json", &flat["war3map.w3r.json"]).unwrap_err().to_string().contains("kept raw"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rect_arguments() {
        assert_eq!(rect("west:0,0,64,129"), Rect { name: "west".into(), x: 0, y: 0, w: 64, h: 129 });
        for bad in ["west", "west:1,2,3", "west:1,2,3,x", "west:-1,0,1,1"] {
            assert!(bad.parse::<Rect>().is_err(), "{bad}");
        }
    }
}
