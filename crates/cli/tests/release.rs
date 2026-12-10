//! `w3proj release` end to end on the mini map: the check, the size report and the pack in a row, without a game. A
//! project whose checks that need the game are switched off ([checks] disable) is packed (exit 0, the map exists, its
//! size is said, the unused imports are warnings); the same project with a made-up error-level problem is refused:
//! non-zero exit, the problem is printed, no map file exists.
mod common;

use std::path::{Path, PathBuf};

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

/// The mini map with the checks that read the game switched off, so nothing in it is an error without a game.
fn project(name: &str) -> TestDir {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-release-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &dir);
    let toml = dir.join("w3proj.toml");
    let mut text = std::fs::read_to_string(&toml).unwrap();
    text.push_str("\n[checks]\ndisable = [\"jass\", \"classicModels\", \"leaks\", \"triggerValidate\", \"triggerCodes\", \"terrainTiles\"]\n");
    std::fs::write(&toml, text).unwrap();
    TestDir(dir)
}

fn release(dir: &Path, out: &Path) -> std::process::Output {
    common::w3proj_cmd().arg("release").arg(dir).args(["--game", "none", "-o"]).arg(out).output().unwrap()
}

#[test]
fn a_clean_project_is_packed_and_says_where_and_how_big() {
    let dir = project("clean");
    let map = dir.0.join("released.w3x");
    let out = release(&dir.0, &map);
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{text}\n{}", String::from_utf8_lossy(&out.stderr));
    let size = std::fs::metadata(&map).expect("the map is written").len();
    assert!(text.contains(&format!("released: {} ({size} bytes)", map.display())), "{text}");
    assert!(text.contains("0 errors"), "warnings are counted, not stopping: {text}");
    assert!(text.contains("warning: unused import war3mapImported\\readme.txt"), "{text}");
    // Control: it is the real pack's file.
    let packed = dir.0.join("packed.w3x");
    let pack = common::w3proj_cmd().arg("pack").arg(&dir.0).arg("-o").arg(&packed).args(["--game", "none"]).output().unwrap();
    assert!(pack.status.success());
    assert_eq!(std::fs::read(&packed).unwrap(), std::fs::read(&map).unwrap(), "release writes what pack writes");
}

#[test]
fn an_error_level_problem_refuses_and_writes_no_map() {
    let dir = project("refused");
    // An error that needs no game: the check that reads the game isn't switched off.
    let toml = dir.0.join("w3proj.toml");
    let text = std::fs::read_to_string(&toml).unwrap().replace("\"jass\", ", "");
    std::fs::write(&toml, text).unwrap();
    let map = dir.0.join("refused.w3x");
    let out = release(&dir.0, &map);
    let (text, err) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(!out.status.success(), "{text}\n{err}");
    assert!(text.lines().any(|l| l.starts_with("error") && l.contains("jass")), "the problem is named: {text}");
    assert!(err.contains("release stopped") && err.contains("nothing was packed"), "{err}");
    assert!(!map.exists(), "no map file is written");
    assert!(!dir.0.join("build").exists() || std::fs::read_dir(dir.0.join("build")).unwrap().all(|e| !e.unwrap().path().extension().is_some_and(|x| x == "w3x")), "nor in build/");
}
