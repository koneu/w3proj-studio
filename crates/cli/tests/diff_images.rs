//! `w3proj diff-images` end to end on the mini map in a temporary git repository: a commit, then a changed ground tile,
//! a moved unit and an added one. The app's own code (builtin/terrain-viewer/mapdiff.ts, diffpicture.ts) runs in Node
//! through the CLI; the game is switched off, so the ground is drawn in the fixed palette.
mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() { copy_dir(&e.path(), &target) } else { std::fs::copy(e.path(), &target).unwrap(); }
    }
}

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn scratch(name: &str) -> TestDir {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-diff-images-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    TestDir(dir)
}

fn git(dir: &Path, args: &[&str]) {
    let o = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
}

fn units_file(dir: &Path) -> PathBuf {
    dir.join("map").join("war3mapUnits.doo.json")
}

/// A repository whose first commit holds only the project file, whose second holds the mini map.
fn repo(name: &str) -> TestDir {
    let dir = scratch(name);
    let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map");
    std::fs::copy(mini.join("w3proj.toml"), dir.0.join("w3proj.toml")).unwrap();
    git(&dir.0, &["init", "-q"]);
    git(&dir.0, &["add", "-A"]);
    git(&dir.0, &["commit", "-q", "-m", "no map yet"]);
    copy_dir(&mini.join("map"), &dir.0.join("map"));
    git(&dir.0, &["add", "-A"]);
    git(&dir.0, &["commit", "-q", "-m", "the map"]);
    dir
}

/// One corner's ground tile (the last row's first digit), the unit moved and another added.
fn change(dir: &Path) {
    let terrain = dir.join("map").join("war3map.w3e.txt");
    let text = std::fs::read_to_string(&terrain).unwrap();
    assert!(text.contains("[texture]\n12012\n20120\n01201\n"), "the fixture's ground changed: this test edits it");
    std::fs::write(&terrain, text.replace("[texture]\n12012\n20120\n01201\n", "[texture]\n12012\n20120\n21201\n")).unwrap();
    let mut doc: Value = serde_json::from_str(&std::fs::read_to_string(units_file(dir)).unwrap()).unwrap();
    let mut added = doc["units"][0].clone();
    added["position"] = json!([-60.0, 20.0, 0.0]);
    added["editorId"] = json!(77);
    doc["units"][0]["position"] = json!([100.0, 0.0, 0.0]);
    doc["units"].as_array_mut().unwrap().push(added);
    std::fs::write(units_file(dir), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
}

fn run(dir: &Path, extra: &[&str]) -> (bool, String, String) {
    let out = common::w3proj_cmd().arg("diff-images").arg(dir).args(extra).output().unwrap();
    (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
}

/// A PNG's width and height, after checking its signature.
fn png_size(path: &Path) -> (u32, u32) {
    let b = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    assert_eq!(&b[..8], &[137, 80, 78, 71, 13, 10, 26, 10], "{} isn't a PNG", path.display());
    (u32::from_be_bytes(b[16..20].try_into().unwrap()), u32::from_be_bytes(b[20..24].try_into().unwrap()))
}

fn bytes(path: &Path) -> Vec<u8> {
    std::fs::read(path).unwrap()
}

#[test]
fn the_working_tree_against_head_gives_three_pictures_and_the_counts() {
    let dir = repo("tree");
    change(&dir.0);
    let out = dir.0.join("out");
    let (ok, stdout, stderr) = run(&dir.0, &["--out", &out.to_string_lossy(), "--size", "64", "--json"]);
    assert!(ok, "{stdout}\n{stderr}");
    let report: Value = serde_json::from_str(&stdout).unwrap_or_else(|e| panic!("not JSON ({e}): {stdout}"));
    let s = &report["summary"];
    assert_eq!(s["same"], false, "{report}");
    // The mini map is 4 x 2 tiles: the longest side is 64 pixels.
    for name in ["before", "after", "diff"] {
        assert_eq!(png_size(&out.join(format!("{name}.png"))), (64, 32), "{name}");
    }
    // One corner on the map's edge touches one tile.
    assert_eq!((s["tiles"]["total"].clone(), s["tiles"]["tile"].clone()), (json!(1), json!(1)), "{s}");
    assert_eq!((s["objects"]["added"].clone(), s["objects"]["removed"].clone(), s["objects"]["moved"].clone()), (json!(1), json!(0), json!(1)), "{s}");
    assert_eq!(s["legend"]["objects"]["added"], "#3ddc4a");
    assert_eq!(report["from"], "HEAD");
    assert_eq!(report["to"], "the working tree");
    assert_eq!(report["colours"], "palette");
    // The pictures differ: the ground tile changed between before and after, the tint and marks are only in diff.
    assert_ne!(bytes(&out.join("before.png")), bytes(&out.join("after.png")));
    assert_ne!(bytes(&out.join("after.png")), bytes(&out.join("diff.png")));
    assert_eq!(serde_json::from_str::<Value>(&std::fs::read_to_string(out.join("summary.json")).unwrap()).unwrap()["summary"], *s, "summary.json holds the same numbers");

    // The same changes between two commits, in the plain output; and a bigger size.
    git(&dir.0, &["add", "-A"]);
    git(&dir.0, &["commit", "-q", "-m", "changed"]);
    let big = dir.0.join("big");
    let (ok, text, stderr) = run(&dir.0, &["--from", "HEAD~1", "--to", "HEAD", "--out", &big.to_string_lossy(), "--size", "256"]);
    assert!(ok, "{text}\n{stderr}");
    assert!(text.contains("tiles changed: 1 (height 0, ground tile 1, cliff 0, water 0, more than one kind 0)"), "{text}");
    assert!(text.contains("objects: 1 added, 0 removed, 1 moved or changed"), "{text}");
    assert_eq!(png_size(&big.join("diff.png")), (256, 128));
    // Backwards the unit is removed instead of added.
    let back = dir.0.join("back");
    let (ok, text, stderr) = run(&dir.0, &["--from", "HEAD", "--to", "HEAD~1", "--out", &back.to_string_lossy(), "--size", "64"]);
    assert!(ok, "{text}\n{stderr}");
    assert!(text.contains("objects: 0 added, 1 removed, 1 moved or changed"), "{text}");
}

#[test]
fn nothing_changed_says_so_and_the_pictures_are_equal() {
    let dir = repo("same");
    let out = dir.0.join("out");
    let (ok, stdout, stderr) = run(&dir.0, &["--out", &out.to_string_lossy(), "--size", "64"]);
    assert!(ok, "{stdout}\n{stderr}");
    assert!(stdout.lines().any(|l| l == "no differences"), "{stdout}");
    assert_eq!(bytes(&out.join("before.png")), bytes(&out.join("after.png")));
    assert_eq!(bytes(&out.join("after.png")), bytes(&out.join("diff.png")));
}

#[test]
fn a_commit_without_the_map_and_a_project_outside_git_answer_plainly() {
    let dir = repo("errors");
    let out = dir.0.join("out");
    let o = out.to_string_lossy().into_owned();
    let (ok, _, stderr) = run(&dir.0, &["--from", "HEAD~1", "--out", &o]);
    assert!(!ok && stderr.contains("the map didn't exist in HEAD~1"), "{stderr}");
    let (ok, _, stderr) = run(&dir.0, &["--from", "no-such-commit", "--out", &o]);
    assert!(!ok && stderr.contains("not a commit"), "{stderr}");
    let (ok, _, stderr) = run(&dir.0, &["--from", "--output=x", "--out", &o]);
    assert!(!ok, "{stderr}");
    let (ok, _, stderr) = run(&dir.0, &["--size", "3", "--out", &o]);
    assert!(!ok && stderr.contains("--size must be between"), "{stderr}");
    assert!(!out.exists(), "nothing is written when it fails");

    // A copy of the project outside any repository (the system's temp folder; the scratch folder is inside this one).
    let plain = TestDir(std::env::temp_dir().join(format!("w3proj-diff-images-plain-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&plain.0);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &plain.0);
    let (ok, _, stderr) = run(&plain.0, &["--out", &plain.0.join("out").to_string_lossy()]);
    assert!(!ok && stderr.contains("isn't in a git repository"), "{stderr}");
    assert!(!plain.0.join("out").exists());
}
