//! `pack_with_script`: the map's script replaced in one packed map (the app's Test Map recorder,
//! app/src/lib/script/recorder.ts), never in the project, and refused when the project's script isn't the one the
//! replacement was made from.

use std::path::{Path, PathBuf};

use mpq::{Archive, ArchiveBuilder, WriteOptions};
use w3proj::project::{self, packed_script, script_token, PackOptions, ScriptReplace, UnpackOptions};
use w3proj::Registry;

const SCRIPT: &[u8] = b"function main takes nothing returns nothing\nendfunction\n";

fn project_from(tag: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("pack-script-{tag}"));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    let mut b = ArchiveBuilder::new(WriteOptions::default());
    b.add("war3map.w3i", vec![28, 0, 0, 0]);
    for (name, bytes) in files {
        b.add(name, bytes.to_vec());
    }
    let map = d.join("original.w3x");
    std::fs::write(&map, b.write(b"HM3W\0\0\0\0").unwrap()).unwrap();
    project::unpack(&map, &d.join("proj"), &Registry::empty(), &UnpackOptions::default()).unwrap();
    d
}

#[test]
fn the_packed_map_gets_the_replacement_and_the_project_and_a_normal_pack_keep_their_script() {
    let d = project_from("ok", &[("war3map.j", SCRIPT)]);
    let proj = d.join("proj");
    let (name, bytes) = packed_script(&proj).unwrap().expect("the project has a script");
    assert_eq!((name.as_str(), bytes.as_slice()), ("war3map.j", SCRIPT));
    let text = b"// recorder\nfunction main takes nothing returns nothing\nendfunction\n".to_vec();
    let script = ScriptReplace { name, token: script_token(&bytes), text: text.clone() };
    let test = d.join("test").join("original.w3x");
    project::pack_with_script(&proj, &test, &Registry::empty(), PackOptions::default(), &script).unwrap();
    assert_eq!(Archive::open(&test).unwrap().read("war3map.j").unwrap(), text);
    // The project and a pack without it: as they were.
    assert_eq!(std::fs::read(proj.join("map").join("war3map.j")).unwrap(), SCRIPT);
    let normal = d.join("normal.w3x");
    project::pack(&proj, Some(&normal), &Registry::empty()).unwrap();
    assert_eq!(Archive::open(&normal).unwrap().read("war3map.j").unwrap(), SCRIPT);
}

#[test]
fn a_script_changed_since_it_was_read_is_refused_and_nothing_is_written() {
    let d = project_from("changed", &[("war3map.j", SCRIPT)]);
    let proj = d.join("proj");
    let script = ScriptReplace { name: "war3map.j".into(), token: script_token(b"another script"), text: b"x".to_vec() };
    let test = d.join("test.w3x");
    let e = project::pack_with_script(&proj, &test, &Registry::empty(), PackOptions::default(), &script).unwrap_err();
    assert!(e.to_string().contains("changed since it was read"), "{e}");
    assert!(!test.exists(), "nothing was packed");
    // A name the map doesn't have is refused too (a Lua replacement for a JASS map).
    let lua = ScriptReplace { name: "war3map.lua".into(), token: script_token(SCRIPT), text: b"x".to_vec() };
    let e = project::pack_with_script(&proj, &test, &Registry::empty(), PackOptions::default(), &lua).unwrap_err();
    assert!(e.to_string().contains("no war3map.lua"), "{e}");
    assert!(!test.exists());
}

#[test]
fn no_script_is_none_and_two_scripts_are_an_error() {
    let none = project_from("none", &[]);
    assert!(packed_script(&none.join("proj")).unwrap().is_none());
    let two = project_from("two", &[("war3map.j", SCRIPT), ("war3map.lua", b"function main() end\n")]);
    let e = packed_script(&two.join("proj")).unwrap_err();
    assert!(e.to_string().contains("both"), "{e}");
}

#[test]
fn the_token_follows_every_byte_and_the_length() {
    assert_ne!(script_token(b"abc"), script_token(b"abd"));
    assert_ne!(script_token(b""), script_token(b"\0"));
    assert_eq!(script_token(SCRIPT), script_token(SCRIPT));
}
