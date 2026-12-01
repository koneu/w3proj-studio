//! A real campaign unpacked into a git repository (corpus tier): every chapter's local files (`build/`: the derived
//! files' store, their record `build/derived-from.json`) are ignored by the campaign's `.gitignore`, `git status` lists
//! no derived file (pathing, shadows, minimap, a store or a record) after the unpack and after a sync, and the sync
//! writes nothing. `crates/w3proj/tests/campaign_gitignore.rs` checks the same on a made-up campaign; this one on a
//! campaign of 27 chapter maps from `smoketest_maps` (W3PROJ_CORPUS), as the map-roundtrip check of 2026-12-01 did by
//! hand. Control: a chapter's map file isn't ignored.
//!
//! Without the corpus or git it says so and passes; with `W3PROJ_REQUIRE_CORPUS=1` (the gate's `rustcorpus`) it fails.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const CAMPAIGN: &str = "campaign/Curse of the Forsaken Classic v4.0.1.w3n";

fn corpus() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("W3PROJ_CORPUS") {
        return Some(PathBuf::from(p)).filter(|p| p.is_dir());
    }
    // The main checkout holds smoketest_maps; a worktree lies inside it (.worktrees/<name>), so walking up finds it.
    Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().map(|d| d.join("smoketest_maps")).find(|p| p.is_dir())
}

fn git(root: &Path, args: &[&str]) -> Output {
    Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
}

fn ignored(root: &Path, rel: &str) -> bool {
    let out = git(root, &["check-ignore", "-q", "--", rel]);
    match out.status.code() {
        Some(0) => true,
        Some(1) => false,
        c => panic!("git check-ignore {rel} failed ({c:?}): {}", String::from_utf8_lossy(&out.stderr)),
    }
}

/// What `git status` lists (untracked files one by one, nothing committed), sorted.
fn status(root: &Path) -> Vec<String> {
    let out = git(root, &["status", "--porcelain", "-z", "--untracked-files=all"]);
    assert!(out.status.success(), "git status: {}", String::from_utf8_lossy(&out.stderr));
    let mut list: Vec<String> =
        out.stdout.split(|b| *b == 0).filter(|e| !e.is_empty()).map(|e| String::from_utf8_lossy(&e[3..]).into_owned()).collect();
    list.sort();
    list
}

/// Whether a listed path is a derived file or a local one: under a `build/` folder, or a derived file's name in a
/// project's `map/` (`w3proj::derived::FILES`).
fn derived(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    let name = parts.last().copied().unwrap_or("");
    parts.contains(&"build")
        || (parts.len() >= 2 && parts[parts.len() - 2] == "map" && w3proj::derived::derived_name(name).is_some())
        || name.ends_with(".tmp")
}

fn unpack(map: &Path, project: &Path) -> String {
    let o = common::w3proj_cmd().arg("unpack").arg(map).arg(project).output().unwrap();
    let said = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    assert!(o.status.success(), "unpack of {} failed: {said}", map.display());
    said
}

#[test]
fn a_real_campaign_unpacked_and_synced_shows_no_derived_file_in_git() {
    let Some(map) = corpus().map(|c| c.join(CAMPAIGN)).filter(|m| m.is_file()) else {
        common::skip_or_fail(&format!("no {CAMPAIGN} in the corpus (W3PROJ_CORPUS, smoketest_maps)"));
        return;
    };
    if Command::new("git").arg("--version").output().is_err() {
        common::skip_or_fail("no git");
        return;
    }
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("campaign-git-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let root = dir.join("project");
    unpack(&map, &root);
    assert!(git(&root, &["init", "-q"]).status.success());

    let chapters: Vec<String> = fs::read_dir(root.join("maps"))
        .unwrap()
        .flatten()
        .filter(|e| e.path().join("w3proj.toml").is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert!(chapters.len() > 20, "the campaign's chapters became projects: {chapters:?}");
    for c in &chapters {
        assert!(root.join(format!("maps/{c}/build/derived")).is_dir(), "{c}: no derived store");
        for rel in ["build/derived/war3map.wpm", "build/derived/war3map.shd", "build/derived-from.json"] {
            assert!(ignored(&root, &format!("maps/{c}/{rel}")), "maps/{c}/{rel} isn't ignored");
        }
        assert!(!ignored(&root, &format!("maps/{c}/map/war3map.w3i.json")), "control: maps/{c}'s map info is ignored");
        assert!(!ignored(&root, &format!("maps/{c}/.w3proj/derived-inputs.json")), "maps/{c}'s record of the derived inputs is ignored");
    }
    let unpacked = status(&root);
    let shown: Vec<&String> = unpacked.iter().filter(|p| derived(p)).collect();
    assert!(shown.is_empty(), "git status lists derived files after the unpack: {shown:?}");
    assert!(unpacked.iter().any(|p| p.ends_with("/map/war3map.w3i.json")), "control: git status lists the chapters' files");

    let said = unpack(&map, &root);
    assert!(said.contains(" 0 written,"), "the sync of the same campaign wrote files: {said}");
    assert_eq!(status(&root), unpacked, "git status after the sync");
    let _ = fs::remove_dir_all(&dir);
}
