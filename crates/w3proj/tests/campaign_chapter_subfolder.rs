//! A campaign whose chapter map sits in a folder of the archive (`Chapters\One.w3x`): unpack makes it a project under
//! `maps/Chapters/One.w3x/`, and pack and the sync find it there again. Before, they looked one folder deep only, so the
//! repacked campaign lost the chapter and a second unpack wrote it again beside nothing. Control: a chapter at the
//! archive's root (`Two.w3x`) as before.

use std::fs;
use std::path::{Path, PathBuf};

use mpq::Archive;
use w3proj::Registry;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &to.join(e.file_name()));
        } else {
            fs::copy(e.path(), to.join(e.file_name())).unwrap();
        }
    }
}

fn names(map: &Path) -> Vec<String> {
    let archive = Archive::open(map).unwrap();
    let list = String::from_utf8(archive.read("(listfile)").unwrap()).unwrap();
    list.lines().map(|l| l.trim().to_ascii_lowercase()).filter(|l| !l.is_empty()).collect()
}

#[test]
fn a_chapter_map_in_a_folder_survives_unpack_pack_and_sync() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("campaign-chapter-subfolder-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let codecs = Registry::default();
    // The chapter map, packed once; the campaign holds it as a file in a folder and one at its root.
    let chapter_src = dir.join("chapter");
    copy_dir(&fixture(), &chapter_src);
    let chapter = dir.join("One.w3x");
    w3proj::pack(&chapter_src, Some(&chapter), &codecs).unwrap();
    let src = dir.join("src");
    fs::create_dir_all(src.join("map/Chapters")).unwrap();
    fs::copy(fixture().join("w3proj.toml"), src.join("w3proj.toml")).unwrap();
    fs::write(src.join("map/war3campaign.w3f"), [1u8, 0, 0, 0]).unwrap();
    fs::copy(&chapter, src.join("map/Chapters/One.w3x")).unwrap();
    fs::copy(&chapter, src.join("map/Two.w3x")).unwrap();
    let w3n = dir.join("camp.w3n");
    w3proj::pack(&src, Some(&w3n), &codecs).unwrap();
    let packed = names(&w3n);
    assert!(packed.contains(&"chapters\\one.w3x".to_string()) && packed.contains(&"two.w3x".to_string()), "{packed:?}");

    let root = dir.join("proj");
    w3proj::unpack(&w3n, &root, &codecs, &w3proj::UnpackOptions::default()).unwrap();
    assert!(root.join("maps/Chapters/One.w3x/w3proj.toml").is_file(), "the chapter in a folder became a project");
    assert!(root.join("maps/Two.w3x/w3proj.toml").is_file(), "control: the chapter at the root became a project");

    // Pack: both chapters are in the campaign again, byte for byte.
    let again = dir.join("again.w3n");
    w3proj::pack(&root, Some(&again), &codecs).unwrap();
    let repacked = names(&again);
    assert!(repacked.contains(&"two.w3x".to_string()), "control: {repacked:?}");
    assert!(repacked.contains(&"chapters\\one.w3x".to_string()), "the chapter in a folder is packed: {repacked:?}");
    let (a, b) = (Archive::open(&w3n).unwrap(), Archive::open(&again).unwrap());
    assert_eq!(a.read("Chapters\\One.w3x").unwrap(), b.read("Chapters\\One.w3x").unwrap());

    // The sync (unpack again into the project) keeps it and reports nothing changed in it.
    w3proj::unpack(&again, &root, &codecs, &w3proj::UnpackOptions::default()).unwrap();
    assert!(root.join("maps/Chapters/One.w3x/w3proj.toml").is_file());
    let refuse = w3proj::UnpackOptions { refuse_deletes: true, ..Default::default() };
    w3proj::unpack(&again, &root, &codecs, &refuse).unwrap();

    // A chapter dropped from the campaign: the sync removes its folder in a folder too.
    let mut builder = mpq::ArchiveBuilder::new(mpq::WriteOptions::default());
    for n in ["war3campaign.w3f", "Two.w3x"] {
        builder.add(n, b.read(n).unwrap());
    }
    let less = dir.join("less.w3n");
    fs::write(&less, builder.write(b"").unwrap()).unwrap();
    match w3proj::unpack(&less, &root, &codecs, &refuse) {
        Err(w3proj::Error::WouldDelete(paths)) => {
            assert!(paths.iter().any(|p| p.starts_with("maps/Chapters/One.w3x/")), "{paths:?}")
        }
        other => panic!("the sync must want to delete the gone chapter: {other:?}"),
    }
    w3proj::unpack(&less, &root, &codecs, &w3proj::UnpackOptions::default()).unwrap();
    assert!(!root.join("maps/Chapters/One.w3x").exists(), "the gone chapter's project is removed");
    assert!(root.join("maps/Two.w3x/w3proj.toml").is_file());
    let _ = fs::remove_dir_all(&dir);
}
