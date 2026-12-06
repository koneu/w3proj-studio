//! A split project's flat file read alone (`terrain_layout::read_flat`, only its own sources read) is byte for byte
//! the one assembling the whole layout gives (`project::read_project`, which `w3proj pack` and the old read used): the
//! mini map, and big maps of the corpus (skipped without it, unless `W3PROJ_REQUIRE_CORPUS=1`), split 2×2.

use std::fs;
use std::path::{Path, PathBuf};

use w3proj::terrain_layout::{self as tl, FLAT_NAMES};
use w3proj::{Registry, UnpackOptions};

fn corpus() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("W3PROJ_CORPUS") {
        return Some(PathBuf::from(p)).filter(|p| p.is_dir());
    }
    // The main checkout holds smoketest_maps; a worktree lies inside it (.worktrees/<name>), so walking up finds it.
    Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().map(|d| d.join("smoketest_maps")).find(|p| p.is_dir())
}

fn scratch(test: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("read-flat-one-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Splits the flat project 2×2 and compares each flat file read alone with the whole layout's assembly.
fn split_and_compare(project: &Path, what: &str) {
    let map_dir = project.join("map");
    // An unpack writes one subterrain over the whole canvas: merged first, then cut into four.
    if map_dir.join(tl::LAYOUT_FILE).exists() {
        tl::merge_project(project).unwrap();
    }
    let text =fs::read(map_dir.join(tl::FLAT_FILE)).unwrap_or_else(|e| panic!("{what}: no flat terrain: {e}"));
    // The canvas from the text's `corners <width> <height>` line.
    let text = String::from_utf8(text).unwrap();
    let corners: Vec<usize> = text.lines().find_map(|l| l.strip_prefix("corners ")).unwrap().split(' ').map(|n| n.parse().unwrap()).collect();
    let (_, _, flat) = w3proj::project::read_project(project).unwrap();
    tl::split_project(project, &tl::grid_2x2(corners[0], corners[1])).unwrap();
    assert!(!map_dir.join(tl::FLAT_FILE).exists(), "{what}: control: the terrain is split");
    let (_, _, mut whole) = w3proj::project::read_project(project).unwrap();
    let mut compared = 0;
    for name in FLAT_NAMES {
        let alone = tl::read_flat(&map_dir, name);
        match whole.remove(name) {
            Some(assembled) => {
                let alone = alone.unwrap_or_else(|e| panic!("{what}: {name}: {e}"));
                assert!(alone == assembled, "{what}: {name} read alone differs from the whole layout's");
                assert!(flat.get(name) == Some(&alone), "{what}: {name} differs from the flat project's");
                compared += 1;
            }
            None => assert!(alone.is_err(), "{what}: {name}: the layout doesn't hold it, so reading it fails"),
        }
    }
    assert!(compared >= 2, "{what}: control: the terrain and some object file compared");
}

#[test]
fn the_mini_maps_flat_files_read_alone() {
    let dir = scratch("mini");
    let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map");
    let project = dir.join("mini");
    let map = dir.join("mini.w3x");
    let codecs = Registry::default();
    w3proj::project::pack(&mini, Some(&map), &codecs).unwrap();
    w3proj::unpack(&map, &project, &codecs, &UnpackOptions { allow_incomplete: true, ..Default::default() }).unwrap();
    split_and_compare(&project, "mini map");
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn big_corpus_maps_flat_files_read_alone() {
    let Some(corpus) = corpus() else {
        assert!(std::env::var("W3PROJ_REQUIRE_CORPUS").as_deref() != Ok("1"), "W3PROJ_REQUIRE_CORPUS=1 but there is no corpus");
        eprintln!("skipped: no corpus (smoketest_maps or W3PROJ_CORPUS)");
        return;
    };
    let dir = scratch("corpus");
    let codecs = Registry::default();
    let mut seen = 0;
    for name in ["wowr4.6.w3x", "FiresOverEversong(FOE)-v3.0.0.w3x", "OriginZ 1.04h.w3m", "26_w3c_251104_0950_GoldRush.w3x"] {
        let map = corpus.join(name);
        if !map.is_file() {
            continue;
        }
        let project = dir.join(name);
        w3proj::unpack(&map, &project, &codecs, &UnpackOptions { allow_incomplete: true, ..Default::default() }).unwrap();
        split_and_compare(&project, name);
        let _ = fs::remove_dir_all(&project);
        seen += 1;
    }
    assert!(seen > 0 || std::env::var("W3PROJ_REQUIRE_CORPUS").as_deref() != Ok("1"), "none of the maps is in {}", corpus.display());
    let _ = fs::remove_dir_all(dir);
}
