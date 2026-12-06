//! A split project whose store (build/derived/) lacks pathing, shadows, the minimap or its icons is never packed, by any
//! caller of `w3proj::pack` (the app's Pack Map, MCP, `w3proj pack`): the game crashes as soon as such a map is
//! selected in Single Player > Custom Game (play checklist 02, 2026-12-05: `w3proj pack --allow-terrain-only-derived`
//! made a map without war3map.wpm, war3map.shd, war3mapMap.blp and war3map.mmp). No map is written. Control: the same
//! project with all four packs, and one the source map came without (the record's `absent`) isn't missing.

use std::fs;
use std::path::{Path, PathBuf};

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

fn scratch(test: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("pack-derived-missing-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_split_project_without_its_derived_files_is_never_packed() {
    let dir = scratch("split");
    let project = dir.join("mini");
    copy_dir(&fixture(), &project);
    // The mini map has pathing and minimap icons; shadows and a minimap image besides make all four.
    fs::write(project.join("map/war3map.shd"), b"shadows").unwrap();
    fs::write(project.join("map/war3mapMap.blp"), b"minimap").unwrap();
    w3proj::terrain_layout::split_project(&project, &[]).unwrap();
    let store = w3proj::derived::store_dir(&project);
    let codecs = Registry::default();

    // Control: all four in the store, packed.
    let whole = dir.join("whole.w3x");
    w3proj::pack(&project, Some(&whole), &codecs).unwrap();
    assert!(whole.is_file());

    for name in ["war3map.wpm", "war3map.shd", "war3mapMap.blp", "war3map.mmp.json"] {
        let aside = dir.join(name);
        fs::rename(store.join(name), &aside).unwrap();
        let out = dir.join(format!("without-{name}.w3x"));
        let e = w3proj::pack(&project, Some(&out), &codecs).expect_err(name).to_string();
        let shown = name.trim_end_matches(".json");
        assert!(e.contains(&format!("{shown} is missing in build/derived/")) && e.contains("crashes the game"), "{name}: {e}");
        assert!(!out.exists(), "{name}: a refused pack writes no map");
        fs::rename(&aside, store.join(name)).unwrap();
    }

    // A folder in a derived file's place: refused as unreadable, not as missing (app smoke resizeUnreadable).
    let shd_aside = dir.join("shd-aside");
    fs::rename(store.join("war3map.shd"), &shd_aside).unwrap();
    fs::create_dir(store.join("war3map.shd")).unwrap();
    let folder_out = dir.join("folder.w3x");
    let e = w3proj::pack(&project, Some(&folder_out), &codecs).unwrap_err().to_string();
    assert!(e.contains("war3map.shd can't be read in build/derived/") && e.contains("crashes the game"), "{e}");
    assert!(!folder_out.exists());
    fs::remove_dir(store.join("war3map.shd")).unwrap();
    fs::rename(&shd_aside, store.join("war3map.shd")).unwrap();

    // All four gone, as the checklist's map: refused, naming them.
    let aside = dir.join("store-aside");
    fs::rename(&store, &aside).unwrap();
    let e = w3proj::pack(&project, Some(&dir.join("none.w3x")), &codecs).unwrap_err().to_string();
    assert!(e.contains("war3map.wpm, war3map.shd, war3mapMap.blp, war3map.mmp are missing"), "{e}");
    fs::rename(&aside, &store).unwrap();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_derived_file_the_source_map_came_without_is_not_missing() {
    let dir = scratch("absent");
    let project = dir.join("mini");
    copy_dir(&fixture(), &project);
    let codecs = Registry::default();
    // The mini map has no shadows and no minimap image: unpacked (split, as unpack makes it), it packs as it was.
    let first = dir.join("first.w3x");
    w3proj::pack(&project, Some(&first), &codecs).unwrap();
    let unpacked = dir.join("unpacked");
    w3proj::unpack(&first, &unpacked, &codecs, &w3proj::UnpackOptions::default()).unwrap();
    assert!(w3proj::derived::uses_store(&unpacked).unwrap(), "unpack splits the terrain");
    let again = dir.join("again.w3x");
    w3proj::pack(&unpacked, Some(&again), &codecs).unwrap();
    assert!(again.is_file());
    let _ = fs::remove_dir_all(&dir);
}
