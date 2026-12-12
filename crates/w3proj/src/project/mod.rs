//! The unpacked project format.
//!
//! ```text
//! MyMap/
//!   w3proj.toml      manifest: map header, archive settings, pack settings
//!   header.bin       only if the HM3W header can't be regenerated exactly
//!   map/             one file per archive file (codec suffix appended)
//!   maps/            campaigns: each chapter map as a project of its own
//!                    (folder named like the map file in the campaign)
//!   unnamed/         files whose names could not be recovered (not packed)
//!   build/           pack output (git-ignored)
//! ```
//!
//! Unpacking is split into `extract` (archive → in-memory file set) and
//! `write_files` (file set → disk, touching only files that changed), so the
//! same code backs import, re-sync after editing in the World Editor, and
//! in-memory verification.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use mpq::{Archive, ArchiveBuilder, WriteOptions};
use serde::{Deserialize, Serialize};

use crate::codec::Registry;
use crate::header::MapHeader;
use crate::{allies, names, paths, w3e, wts, Error, Result};

pub const MANIFEST: &str = "w3proj.toml";
pub const MAP_DIR: &str = "map";
pub const UNNAMED_DIR: &str = "unnamed";
pub const MAPS_DIR: &str = "maps";
pub const HEADER_FILE: &str = "header.bin";
pub const FORMAT_VERSION: u32 = 1;

/// Whether something is at `path`. A path that can't be checked (a folder above it may not be looked
/// into) is an error, never "not there": what is taken for absent gets created or written over.
pub(crate) fn there(path: &Path) -> Result<bool> {
    path.try_exists()
        .map_err(|e| Error::Project(format!("{} can't be checked: {e}", path.display())))
}

/// Whether `path` is a folder; an error when that can't be checked (as `there`).
fn is_folder(path: &Path) -> Result<bool> {
    match fs::metadata(path) {
        Ok(m) => Ok(m.is_dir()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(Error::Project(format!("{} can't be checked: {e}", path.display()))),
    }
}

mod extract;
mod manifest;
pub mod map_sources;
mod pack;
mod skin;
mod sync;
mod verify;
pub use extract::*;
pub use manifest::*;
pub use pack::*;
pub use skin::*;
pub use sync::*;
pub use verify::*;

#[cfg(test)]
mod tests {
    use super::*;

    /// A sync writes a file only when its bytes differ, and tells a file of another size without reading it: one
    /// that isn't a regular file (a FIFO, whose read would wait for a writer forever) is replaced, not read.
    #[test]
    fn a_file_is_compared_by_its_size_before_its_bytes() {
        let dir = std::env::temp_dir().join(format!("w3proj-write-if-changed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        assert!(write_if_changed(&file, b"abc").unwrap(), "new");
        assert!(!write_if_changed(&file, b"abc").unwrap(), "the same bytes");
        assert!(write_if_changed(&file, b"abd").unwrap(), "the same size, other bytes");
        assert!(write_if_changed(&file, b"abcd").unwrap(), "another size");
        assert_eq!(fs::read(&file).unwrap(), b"abcd");
        #[cfg(unix)]
        {
            let fifo = dir.join("fifo.txt");
            assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
            let (tx, rx) = std::sync::mpsc::channel();
            let at = fifo.clone();
            std::thread::spawn(move || tx.send(write_if_changed(&at, b"text").map_err(|e| e.to_string())));
            let wrote = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("the FIFO was read: the write waits for a writer");
            assert_eq!(wrote, Ok(true));
            assert_eq!(fs::read(&fifo).unwrap(), b"text");
        }
        let _ = fs::remove_dir_all(dir);
    }

    /// The default `.gitattributes` keeps the record's models' file in LFS; the default before it is replaced on a sync
    /// (as the ones before), the current one and a file the user changed are not.
    #[test]
    fn the_default_gitattributes_keeps_the_models_file_in_lfs_and_replaces_the_one_before() {
        assert!(GITATTRIBUTES.contains("/.w3proj/derived-meshes.bin filter=lfs diff=lfs merge=lfs -text\n"));
        let before = GITATTRIBUTES.replace(GITATTRIBUTES_MESHES, "");
        assert_ne!(before, GITATTRIBUTES);
        assert!(outdated_gitattributes(before.as_bytes()), "the default before the models' file");
        assert!(outdated_gitattributes(GITATTRIBUTES_V1.as_bytes()), "the first default");
        assert!(!outdated_gitattributes(GITATTRIBUTES.as_bytes()), "the current default");
        assert!(!outdated_gitattributes(format!("{before}*.psd filter=lfs\n").as_bytes()), "one the user changed");
    }
    use crate::format::{decode, encode, load_definitions};

    fn w3i_bytes(version: u32, editor_version: u32) -> Vec<u8> {
        let def = load_definitions(&[]).unwrap().into_iter().find(|d| d.name == "w3i").unwrap();
        let mut doc = serde_json::json!({
            "format": "w3proj.mapinfo/1",
            "version": version,
            "saves": 1,
            "editorVersion": editor_version,
            "name": "Map",
            "author": "A",
            "description": "D",
            "suggestedPlayers": "1",
            "cameraBounds": [-128.0, -128.0, 128.0, 128.0, -128.0, 128.0, 128.0, -128.0],
            "cameraComplements": [1, 1, 1, 1],
            "playableWidth": 2,
            "playableHeight": 2,
            "flags": 0,
            "tileset": "L",
            "loadingScreen": { "number": -1, "model": "", "text": "", "title": "", "subtitle": "" },
            "gameDataSet": 0,
            "prologue": { "path": "", "text": "", "title": "", "subtitle": "" },
            "fog": { "style": 0, "start": 3000.0, "end": 5000.0, "density": 0.5, "color": [255, 255, 255, 255] },
            "weather": "0x00000000",
            "soundEnvironment": "",
            "lightEnvironment": "",
            "waterTint": [255, 255, 255, 255],
            "players": [{ "id": 0, "controller": 1, "race": 1, "fixedStart": 0, "name": "P1", "start": [0.0, 0.0], "allyLow": 0, "allyHigh": 0 }],
            "forces": [{ "flags": 0, "players": 1, "name": "F1" }],
            "upgrades": [],
            "techs": [],
            "unitTables": [],
            "itemTables": [],
        });
        let o = doc.as_object_mut().unwrap();
        if version >= 27 {
            o.insert("gameVersion".into(), serde_json::json!([1, 32, 0, 0]));
        }
        if version >= 28 {
            o.insert("scriptType".into(), serde_json::json!(0));
        }
        if version >= 31 {
            o.insert("supportedModes".into(), serde_json::json!(3));
            o.insert("gameDataVersion".into(), serde_json::json!(1));
            let p = o.get_mut("players").unwrap().as_array_mut().unwrap()[0].as_object_mut().unwrap();
            p.insert("enemyLow".into(), serde_json::json!(0));
            p.insert("enemyHigh".into(), serde_json::json!(0));
        }
        encode(&def, &doc).unwrap()
    }

    fn empty_v8_doo(with_specials: bool) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"W3do");
        out.extend_from_slice(&8u32.to_le_bytes());
        out.extend_from_slice(&11u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        if with_specials {
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
        }
        out
    }

    fn non_empty_v8_skin_unit() -> Vec<u8> {
        let def = load_definitions(&[]).unwrap().into_iter().find(|d| d.name == "units").unwrap();
        let doc = serde_json::json!({
            "format": "w3proj.units/1",
            "magic": "W3do",
            "version": 8,
            "subversion": 11,
            "skinIds": true,
            "units": [{
                "id": "sloc",
                "variation": 0,
                "position": [0.0, 0.0, 0.0],
                "angle": 4.712389,
                "scale": [1.0, 1.0, 1.0],
                "skinId": "sloc",
                "flags": 2,
                "player": 0,
                "unknown1": 0,
                "unknown2": 0,
                "hp": -1,
                "mana": -1,
                "itemTable": -1,
                "itemSets": [],
                "gold": 0,
                "targetAcquisition": 0.0,
                "level": 0,
                "strength": 0,
                "agility": 0,
                "intelligence": 0,
                "inventory": [],
                "abilities": [],
                "randomType": 0,
                "randomLevel": "010000",
                "randomClass": 0,
                "color": -1,
                "waygate": -1,
                "editorId": 0
            }]
        });
        encode(&def, &doc).unwrap()
    }

    fn skin_ids_field(ex: &Extracted, path: &str) -> bool {
        let v: serde_json::Value = serde_json::from_slice(&ex.files[path]).unwrap();
        v["skinIds"].as_bool().unwrap()
    }

    fn make_archive(w3i: Option<&[u8]>, units: &[u8], doodads: &[u8]) -> Archive {
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        if let Some(w3i) = w3i {
            b.add("war3map.w3i", w3i.to_vec());
        }
        b.add("war3map.doo", doodads.to_vec());
        b.add("war3mapUnits.doo", units.to_vec());
        b.add("war3map.j", b"function main takes nothing returns nothing\nendfunction\n".to_vec());
        let bytes = b.write(b"HM3W\0\0\0\0").unwrap();
        Archive::from_bytes(bytes).unwrap()
    }

    #[test]
    fn pack_keeps_the_hash_table_size_of_the_map_it_was_unpacked_from() {
        let codecs = Registry::with_formats(&[]).unwrap();
        let mut b = ArchiveBuilder::new(WriteOptions { min_hash_table_size: 1024, ..WriteOptions::default() });
        b.add("war3map.j", b"function main takes nothing returns nothing\nendfunction\n".to_vec());
        let ar = Archive::from_bytes(b.write(b"").unwrap()).unwrap();
        assert_eq!(ar.header().hash_table_entries, 1024);
        let mut ex = extract_with(&ar, &codecs, &[]);
        assert_eq!(ex.manifest.archive.hash_table_size, Some(1024));
        let kept = Archive::from_bytes(pack_extracted(&ex, &codecs).unwrap()).unwrap();
        assert_eq!(kept.header().hash_table_entries, 1024);
        // The key taken out of w3proj.toml: the smallest table that fits.
        ex.manifest.archive.hash_table_size = None;
        let small = Archive::from_bytes(pack_extracted(&ex, &codecs).unwrap()).unwrap();
        assert_eq!(small.header().hash_table_entries, 16);
        // A map with the smallest table (as Studio packs) records none: its project's w3proj.toml stays as it was.
        assert_eq!(extract_with(&small, &codecs, &[]).manifest.archive.hash_table_size, None);
        // Written to and read back from w3proj.toml.
        let text = toml::to_string(&ex.manifest.archive).unwrap();
        assert!(!text.contains("hash_table_size"), "{text}");
        ex.manifest.archive.hash_table_size = Some(1024);
        let text = toml::to_string(&ex.manifest.archive).unwrap();
        assert!(text.contains("hash_table_size = 1024"), "{text}");
        let back: ArchiveSettings = toml::from_str(&text).unwrap();
        assert_eq!(back.hash_table_size, Some(1024));
    }

    /// Packs a project unpacked from a map of these files and gives the packed w3i's editorVersion.
    fn packed_editor_version(tag: &str, w3i: &[u8], units: &[u8], doodads: &[u8]) -> u64 {
        let codecs = Registry::with_formats(&[]).unwrap();
        let ex = extract_with(&make_archive(Some(w3i), units, doodads), &codecs, &[]);
        let dir = std::env::temp_dir().join(format!("w3proj-skin-ed-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        write_files(&dir.join("p"), ex).unwrap();
        let out = dir.join("out.w3x");
        pack(&dir.join("p"), Some(&out), &codecs).unwrap();
        let packed = Archive::from_bytes(fs::read(&out).unwrap()).unwrap();
        let _ = fs::remove_dir_all(&dir);
        let def = load_definitions(&[]).unwrap().into_iter().find(|d| d.name == "w3i").unwrap();
        decode(&def, &packed.read("war3map.w3i").unwrap()).unwrap().value["editorVersion"].as_u64().unwrap()
    }

    #[test]
    fn pack_raises_a_pre_reforged_editor_version_under_version_13_placements() {
        // Studio's terrain save upgrades both files to 13 (skin ids); the World Editor read them by the
        // w3i's editorVersion 6059 and crashed (MatrixPCDefense_v4.3, 2026-12-02).
        let mut v13 = empty_v8_doo(false);
        v13[4..8].copy_from_slice(&13u32.to_le_bytes());
        let v8 = empty_v8_doo(false);
        let v8_doo = empty_v8_doo(true);
        assert_eq!(packed_editor_version("units13", &w3i_bytes(25, 6059), &v13, &v8_doo), 6089);
        assert_eq!(packed_editor_version("edge", &w3i_bytes(28, 6088), &v13, &v8_doo), 6089);
        // Controls: version 8 files keep the w3i's version (their skin ids follow it), a Reforged one stays.
        assert_eq!(packed_editor_version("v8", &w3i_bytes(25, 6059), &v8, &v8_doo), 6059);
        assert_eq!(packed_editor_version("reforged", &w3i_bytes(31, 6114), &v13, &v8_doo), 6114);
        assert_eq!(placement_version(b"W3d"), None, "a file too short to have a version");
        assert_eq!(placement_version(b"XXXX\x0d\0\0\0"), None, "not a placement file");
    }

    #[test]
    fn empty_v8_placements_follow_war3map_w3i_editor_version() {
        let codecs = Registry::with_formats(&[]).unwrap();
        let doo = empty_v8_doo(true);
        let units = empty_v8_doo(false);

        for (ver, ed, want) in [(25, 6059, false), (28, 6088, false), (28, 6089, true), (31, 6114, true)] {
            let w3i = w3i_bytes(ver, ed);
            let ar = make_archive(Some(&w3i), &units, &doo);
            let ex = extract_with(&ar, &codecs, &[]);
            assert_eq!(skin_ids_field(&ex, "war3map.doo.json"), want, "archive doo v{ver} ed{ed}");
            assert_eq!(skin_ids_field(&ex, "war3mapUnits.doo.json"), want, "archive units v{ver} ed{ed}");
            let packed = pack_extracted(&ex, &codecs).unwrap();
            let repacked = Archive::from_bytes(packed).unwrap();
            assert_eq!(repacked.read("war3map.doo").unwrap(), doo);
            assert_eq!(repacked.read("war3mapUnits.doo").unwrap(), units);

            // Folder unpack produces the same resolution.
            let dir = std::env::temp_dir().join(format!("w3proj-v8-dir-{ver}-{ed}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("war3map.w3i"), &w3i).unwrap();
            fs::write(dir.join("war3map.doo"), &doo).unwrap();
            fs::write(dir.join("war3mapUnits.doo"), &units).unwrap();
            let ex_dir = extract_dir(&dir, &codecs).unwrap();
            let _ = fs::remove_dir_all(&dir);
            assert_eq!(skin_ids_field(&ex_dir, "war3map.doo.json"), want, "dir doo v{ver} ed{ed}");
            assert_eq!(skin_ids_field(&ex_dir, "war3mapUnits.doo.json"), want, "dir units v{ver} ed{ed}");
        }

        // Absent war3map.w3i defaults conservatively to false.
        let ar_absent = make_archive(None, &units, &doo);
        let ex_absent = extract_with(&ar_absent, &codecs, &[]);
        assert!(!skin_ids_field(&ex_absent, "war3map.doo.json"));
        assert!(!skin_ids_field(&ex_absent, "war3mapUnits.doo.json"));
        let u_info = &ex_absent.report.files.iter().find(|f| f.archive_name == "war3mapUnits.doo").unwrap().info;
        assert!(u_info.iter().any(|s| s.contains("absent")), "{u_info:?}");

        // Unreadable war3map.w3i keeps false and reports unreadable rather than absent.
        let ar_bad = make_archive(Some(b"truncated"), &units, &doo);
        let ex_bad = extract_with(&ar_bad, &codecs, &[]);
        assert!(!skin_ids_field(&ex_bad, "war3map.doo.json"));
        assert!(!skin_ids_field(&ex_bad, "war3mapUnits.doo.json"));
        let u_info = &ex_bad.report.files.iter().find(|f| f.archive_name == "war3mapUnits.doo").unwrap().info;
        assert!(u_info.iter().any(|s| s.contains("unreadable")), "{u_info:?}");

        // Non-empty Reforged v8 file preserves skinIds: true byte-exact even when decoded standalone.
        let non_empty = non_empty_v8_skin_unit();
        let def_units = load_definitions(&[]).unwrap().into_iter().find(|d| d.name == "units").unwrap();
        let dec = decode(&def_units, &non_empty).unwrap();
        assert_eq!(dec.value["skinIds"], true);
        assert_eq!(encode(&def_units, &dec.value).unwrap(), non_empty);
    }

    /// The w3i of a protected map, cut by its protector, stays raw and packs back unchanged. Every map of the
    /// campaign "The Chosen Ones" (corpus, all four versions; protected: script moved to `scripts\war3map.j`, no
    /// trigger files, files without names in some chapters) ends its v25 w3i after the forces with one byte 0xff
    /// where the upgrade, techtree, random group and item table counts belong. No World Editor writes that, and a
    /// typed form would hide that the tables are gone (adding one there would change the layout), so raw is
    /// right; tests/corpus-baseline.tsv records them as `raw`.
    #[test]
    fn protector_cut_w3i_stays_raw_and_packs_back_unchanged() {
        let codecs = Registry::with_formats(&[]).unwrap();
        let whole = w3i_bytes(25, 6059);
        // The four table counts (all zero here) are the last 16 bytes; the protector left one 0xff instead.
        assert!(whole.ends_with(&[0; 16]));
        let mut cut = whole[..whole.len() - 16].to_vec();
        cut.push(0xff);
        for (w3i, want) in [(&whole, Some("format:w3i")), (&cut, None)] {
            let ar = make_archive(Some(w3i), &empty_v8_doo(false), &empty_v8_doo(true));
            let ex = extract_with(&ar, &codecs, &[]);
            let entry = ex.report.files.iter().find(|f| f.archive_name == "war3map.w3i").unwrap();
            assert_eq!(entry.codec.as_deref(), want, "{entry:?}");
            if want.is_none() {
                assert_eq!(ex.files.get("war3map.w3i"), Some(w3i), "kept as the raw bytes");
                assert!(!ex.files.contains_key("war3map.w3i.json"));
                assert!(entry.note.as_deref().is_some_and(|n| n.contains("unexpected end of file")), "{entry:?}");
            }
            let repacked = Archive::from_bytes(pack_extracted(&ex, &codecs).unwrap()).unwrap();
            assert_eq!(&repacked.read("war3map.w3i").unwrap(), w3i);
        }
    }

    /// verify's split-terrain round trip (terrain and placed objects) passes a map whose files come back, and
    /// reports one whose project files don't (a terrain text, or an object file, that isn't the one unpack
    /// writes, so the merged text differs) or that can't be split.
    #[test]
    fn verify_splits_the_terrain_and_reports_what_doesnt_come_back() {
        let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map");
        let codecs = Registry::default();
        let text = fs::read(mini.join("war3map.w3e.txt")).unwrap();
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        b.add("war3map.w3e", w3e::from_text(&text).unwrap());
        b.add("war3map.w3i", w3i_bytes(31, 6114));
        for name in ["war3map.doo", "war3mapUnits.doo", "war3map.w3r"] {
            let json = fs::read(mini.join(format!("{name}.json"))).unwrap();
            b.add(name, codecs.for_project_path(&format!("{name}.json")).unwrap().1.encode(name, &json).unwrap());
        }
        let archive = b.write(b"").unwrap();
        let ex = extract_with(&Archive::from_bytes(archive.clone()).unwrap(), &codecs, &[]);
        assert_eq!(ex.files["war3map.w3e.txt"], text);
        assert!(ex.files.contains_key("war3map.doo.json") && ex.files.contains_key("war3mapUnits.doo.json") && ex.files.contains_key("war3map.w3r.json"));
        let mut out = Vec::new();
        split_terrain_round_trip(&ex, &codecs, "", &mut out);
        assert!(out.is_empty(), "{out:?}");
        // Three doodads sharing a creation number (a real map's pattern): split as they are, kept in terrain.json, and the
        // round trip passes without renumbering anything; the map's own files are untouched.
        let mut twins = extract_with(&Archive::from_bytes(archive).unwrap(), &codecs, &[]);
        let doo = String::from_utf8(twins.files["war3map.doo.json"].clone()).unwrap();
        let mut v: serde_json::Value = serde_json::from_str(&doo).unwrap();
        let first = v["doodads"][1].clone();
        let mut lt = first.clone();
        lt["editorId"] = 581.into();
        let mut other = lt.clone();
        other["variation"] = 3.into();
        v["doodads"].as_array_mut().unwrap().extend([other, lt.clone(), lt]);
        let bytes = codecs.for_project_path("war3map.doo.json").unwrap().1.encode("war3map.doo", &serde_json::to_vec(&v).unwrap()).unwrap();
        let canonical = codecs.for_project_path("war3map.doo.json").unwrap().1.decode("war3map.doo", &bytes).unwrap();
        twins.files.insert("war3map.doo.json".into(), canonical.clone());
        split_terrain_round_trip(&twins, &codecs, "", &mut out);
        assert!(out.is_empty(), "{out:?}");
        let mut split = twins.files.clone();
        crate::terrain_layout::split(&mut split, &[]).unwrap();
        let layout = String::from_utf8(split[crate::terrain_layout::LAYOUT_FILE].clone()).unwrap();
        assert!(layout.contains("\"importedTwice\": [581]"), "{layout}");
        assert_eq!(twins.files["war3map.doo.json"], canonical, "the map's files aren't changed");
        let mut odd = ex;
        odd.files.insert("war3map.w3e.txt".into(), [&b"# a comment\n"[..], &text].concat());
        split_terrain_round_trip(&odd, &codecs, "", &mut out);
        assert_eq!(out, vec!["war3map.w3e and placed objects (split into map/terrain/ and merged: another project files)".to_string()]);
        // An object file in another form than unpack writes (the same JSON on one line).
        odd.files.insert("war3map.w3e.txt".into(), text.clone());
        let units: serde_json::Value = serde_json::from_slice(&odd.files["war3mapUnits.doo.json"]).unwrap();
        odd.files.insert("war3mapUnits.doo.json".into(), serde_json::to_vec(&units).unwrap());
        out.clear();
        split_terrain_round_trip(&odd, &codecs, "", &mut out);
        assert_eq!(out, vec!["war3map.w3e and placed objects (split into map/terrain/ and merged: another project files)".to_string()]);
        // One that can't be split.
        odd.files.insert("war3mapUnits.doo.json".into(), b"{ broken".to_vec());
        out.clear();
        split_terrain_round_trip(&odd, &codecs, "", &mut out);
        assert!(out.len() == 1 && out[0].contains("war3mapUnits.doo.json can't go into map/terrain/"), "{out:?}");
    }

    /// A map file named like another one's codec output (war3map.w3i.json beside war3map.w3i, in any case): both are
    /// kept, the codec's file stays raw so their project paths differ, and the pack gives both back byte for byte.
    /// Before, the one added second overwrote the first or was skipped as "the same file under another locale".
    /// Control: war3map.w3i alone is still decoded.
    #[test]
    fn a_file_named_like_a_codec_output_keeps_both_files() {
        let codecs = Registry::default();
        let w3i = w3i_bytes(31, 6114);
        let import = b"an import that happens to have this name".to_vec();
        let check = |ex: &Extracted, json_name: &str| {
            assert!(ex.files.contains_key("war3map.w3i"), "the w3i stays raw: {:?}", ex.files.keys().collect::<Vec<_>>());
            assert_eq!(ex.files["war3map.w3i"], w3i);
            assert_eq!(ex.files[json_name], import);
            assert_eq!(ex.report.files.len(), 2, "one entry each: {:?}", ex.report.files);
            let paths: BTreeSet<String> = ex.report.files.iter().map(|e| e.project_path.to_ascii_lowercase()).collect();
            assert_eq!(paths.len(), 2, "two project paths: {paths:?}");
            let packed = Archive::from_bytes(pack_extracted(ex, &codecs).unwrap()).unwrap();
            assert_eq!(packed.read("war3map.w3i").unwrap(), w3i);
            assert_eq!(packed.read(json_name).unwrap(), import);
        };
        for json_name in ["war3map.w3i.json", "WAR3MAP.W3I.JSON"] {
            let mut b = ArchiveBuilder::new(WriteOptions::default());
            b.add("war3map.w3i", w3i.clone());
            b.add(json_name, import.clone());
            let ex = extract_with(&Archive::from_bytes(b.write(b"").unwrap()).unwrap(), &codecs, &[]);
            check(&ex, json_name);

            let dir = std::env::temp_dir().join(format!("w3proj-codec-name-{}-{}", json_name.starts_with('W'), std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("war3map.w3i"), &w3i).unwrap();
            fs::write(dir.join(json_name), &import).unwrap();
            check(&extract_dir(&dir, &codecs).unwrap(), json_name);
            let _ = fs::remove_dir_all(&dir);
        }
        // Control: alone, the w3i is decoded.
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        b.add("war3map.w3i", w3i.clone());
        let ex = extract_with(&Archive::from_bytes(b.write(b"").unwrap()).unwrap(), &codecs, &[]);
        assert!(ex.files.contains_key("war3map.w3i.json") && !ex.files.contains_key("war3map.w3i"));
    }
}
