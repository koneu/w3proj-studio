//! An unpack asked to record its source (the app's Import Map and Sync from Map, `w3proj unpack`) writes the map file's
//! identity into w3proj.toml's `[[replay.maps]]` (`project::map_sources`), so replays of that file count as of the
//! project. The entry never goes into a packed map, a sync keeps what the person added, and an unpack not asked to
//! record (a checkpoint, a chapter) writes the manifest as it always did.

use std::fs;
use std::path::{Path, PathBuf};

use w3proj::project::map_sources::{self, MapSource};
use w3proj::{Registry, UnpackOptions};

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

fn scratch(test: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("unpack-records-source-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn an_import_records_the_map_file_and_the_entry_stays_out_of_the_packed_map() {
    let dir = scratch("import");
    let codecs = Registry::default();
    let src = dir.join("src");
    copy_dir(&fixture(), &src);
    let map = dir.join("Made Up.w3x");
    w3proj::pack(&src, Some(&map), &codecs).unwrap();
    let hashes = w3proj::replay::file_hashes(&map).unwrap().unwrap();

    let project = dir.join("proj");
    let record = UnpackOptions { record_source: true, ..Default::default() };
    let report = w3proj::unpack(&map, &project, &codecs, &record).unwrap();
    assert_eq!(report.source_error, None);
    let got = map_sources::list(&project).unwrap();
    assert!(got.problems.is_empty(), "{got:?}");
    assert_eq!(got.maps.len(), 1);
    let s = &got.maps[0];
    assert_eq!(report.source.as_ref(), Some(s));
    assert_eq!((s.from.as_str(), s.file.as_deref(), s.size), ("import", Some("Made Up.w3x"), Some(fs::metadata(&map).unwrap().len())));
    assert_eq!((s.sha1.as_deref(), s.md5.as_deref()), (Some(hashes.sha1.as_str()), Some(hashes.md5.as_str())));
    assert!(s.date.is_some());
    assert_eq!(s.map_digest, map_sources::map_digest(&project).unwrap(), "the digest is of the map as written");

    // The packed map is the same with and without the entry.
    let with = dir.join("with.w3x");
    w3proj::pack(&project, Some(&with), &codecs).unwrap();
    let manifest = fs::read(project.join(w3proj::project::MANIFEST)).unwrap();
    let remembered = MapSource { from: map_sources::FROM_REMEMBERED.into(), name: Some("someothername".into()), ..Default::default() };
    assert!(map_sources::add(&project, remembered.clone()).unwrap());
    let with_two = dir.join("with-two.w3x");
    w3proj::pack(&project, Some(&with_two), &codecs).unwrap();
    assert_eq!(fs::read(&with).unwrap(), fs::read(&with_two).unwrap(), "w3proj.toml's [[replay.maps]] never goes into the map");

    // A sync from the same file keeps what the person added and doesn't record the file twice.
    let manifest_two = fs::read(project.join(w3proj::project::MANIFEST)).unwrap();
    assert_ne!(manifest, manifest_two);
    w3proj::unpack(&map, &project, &codecs, &record).unwrap();
    assert_eq!(fs::read(project.join(w3proj::project::MANIFEST)).unwrap(), manifest_two, "the manifest is as it was");
    assert!(map_sources::remove(&project, &remembered).unwrap());
    assert!(map_sources::remove(&project, s).unwrap());
    let without = dir.join("without.w3x");
    w3proj::pack(&project, Some(&without), &codecs).unwrap();
    assert_eq!(fs::read(&with).unwrap(), fs::read(&without).unwrap());

    // Control: an unpack not asked to record writes no section (a checkpoint's, a chapter's), byte for byte as before.
    let plain = dir.join("plain");
    let r = w3proj::unpack(&map, &plain, &codecs, &UnpackOptions::default()).unwrap();
    assert!(r.source.is_none() && r.source_error.is_none());
    let text = fs::read_to_string(plain.join(w3proj::project::MANIFEST)).unwrap();
    assert!(!text.contains("replay"), "{text}");
    assert_eq!(fs::read_to_string(project.join(w3proj::project::MANIFEST)).unwrap(), text, "removing both gives the plain manifest back");
    let _ = fs::remove_dir_all(&dir);
}
