//! A campaign's chapter maps become projects of their own when unpacked; a chapter map's own campaign files and
//! "chapter maps" (only a crafted file has them) don't nest further: each level of a file nested inside a file would
//! be another level of recursion, and a small crafted archive could nest thousands deep (a stack overflow ends the
//! app). Control: the campaign's chapter itself is still unpacked as a project.

use std::fs;
use std::path::{Path, PathBuf};

use mpq::{Archive, ArchiveBuilder, WriteOptions};
use w3proj::Registry;

fn campaign_fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-campaign")
}

/// The files of an archive by name (its listfile's names).
fn files_of(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let a = Archive::from_bytes(bytes.to_vec()).unwrap();
    let list = String::from_utf8(a.read("(listfile)").unwrap()).unwrap();
    list.lines().filter(|n| !n.is_empty() && !n.starts_with('(')).map(|n| (n.to_string(), a.read(n).unwrap())).collect()
}

#[test]
fn a_chapter_maps_own_chapter_maps_stay_packed() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("campaign-nesting-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let codecs = Registry::default();
    let out = dir.join("c.w3n");
    w3proj::pack(&campaign_fixture(), Some(&out), &codecs).unwrap();
    let campaign = files_of(&fs::read(&out).unwrap());
    // Each level: the campaign's files and the level below as Chapter.w3x.
    let mut bytes = fs::read(&out).unwrap();
    for _ in 0..3 {
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        for (name, data) in &campaign {
            b.add(name, data.clone());
        }
        b.add("Chapter.w3x", bytes);
        bytes = b.write(&[]).unwrap();
    }
    let ex = w3proj::project::extract(&Archive::from_bytes(bytes).unwrap(), &codecs);
    let chapter = ex.nested.get("Chapter.w3x").unwrap_or_else(|| panic!("the campaign's chapter wasn't unpacked: {:?}", ex.nested.keys()));
    assert!(chapter.nested.is_empty(), "a chapter map's own chapter map was unpacked too: {:?}", chapter.nested.keys());
    assert!(chapter.files.contains_key("Chapter.w3x"), "kept as a file of the chapter: {:?}", chapter.files.keys());
    let _ = fs::remove_dir_all(&dir);
}
