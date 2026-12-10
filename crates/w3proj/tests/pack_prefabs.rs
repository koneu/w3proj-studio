//! Prefabs (`prefabs/<name>.prefab.json`, saved by the terrain viewer's Save Selection as Prefab…) are files of the
//! project, not of the map: packing leaves the folder out. The control: the same file inside `map/` is packed.

use std::path::{Path, PathBuf};

use mpq::{Archive, ArchiveBuilder, WriteOptions};
use w3proj::project::{self, UnpackOptions};
use w3proj::Registry;

fn dir(tag: &str) -> PathBuf {
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("pack-prefabs-{tag}"));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

const PREFAB: &str = "{\n  \"format\": \"w3proj.prefab\",\n  \"objects\": [],\n  \"version\": 1\n}\n";

#[test]
fn pack_leaves_the_prefabs_folder_out() {
    let d = dir("out");
    let mut b = ArchiveBuilder::new(WriteOptions::default());
    b.add("war3map.w3i", vec![28, 0, 0, 0]);
    b.add("war3map.j", b"function main takes nothing returns nothing\nendfunction\n".to_vec());
    let map = d.join("original.w3x");
    std::fs::write(&map, b.write(b"HM3W\0\0\0\0").unwrap()).unwrap();
    let codecs = Registry::empty();
    let proj = d.join("proj");
    project::unpack(&map, &proj, &codecs, &UnpackOptions::default()).unwrap();
    std::fs::create_dir_all(proj.join("prefabs")).unwrap();
    std::fs::write(proj.join("prefabs").join("Tower.prefab.json"), PREFAB).unwrap();
    // The control: a file of that name inside map/ is a map file, and packed.
    std::fs::create_dir_all(proj.join("map").join("prefabs")).unwrap();
    std::fs::write(proj.join("map").join("prefabs").join("Inside.prefab.json"), PREFAB).unwrap();
    let out = d.join("packed.w3x");
    project::pack(&proj, Some(&out), &codecs).unwrap();
    let packed = Archive::open(&out).unwrap();
    assert_eq!(packed.read("prefabs\\Inside.prefab.json").unwrap(), PREFAB.as_bytes(), "control: a file in map/ is packed");
    let list = String::from_utf8(packed.read("(listfile)").unwrap()).unwrap();
    assert!(!list.split("\r\n").any(|n| n.eq_ignore_ascii_case("prefabs\\Tower.prefab.json") || n.eq_ignore_ascii_case("Tower.prefab.json")), "the project's prefab isn't packed: {list:?}");
    assert!(packed.read("prefabs\\Tower.prefab.json").is_err());
    assert!(packed.read("war3map.j").is_ok(), "the map's files are packed");
}
