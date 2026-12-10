//! `w3proj size` end to end on the mini map with two imports made up here: one a unit's model field names, one nothing
//! names. The app's own code (lib/sizereport.ts) runs in Node through the CLI, without a game. The files and the
//! archive's overhead add up to exactly the size of the map `w3proj pack` writes, and nothing in the project is written.
mod common;

use std::path::{Path, PathBuf};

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

/// The mini map with `used.mdl` (named by a custom unit's model field) and `unused.blp` (named by nothing), both listed.
fn project() -> TestDir {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-size-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &dir);
    let map = dir.join("map");
    let imported = map.join("war3mapImported");
    std::fs::write(imported.join("used.mdl"), "made-up model text ".repeat(300)).unwrap();
    std::fs::write(imported.join("unused.blp"), "made-up texture bytes ".repeat(500)).unwrap();
    std::fs::create_dir_all(map.join("Sounds")).unwrap();
    std::fs::write(map.join("Sounds").join("custom.wav"), "made-up sound bytes ".repeat(100)).unwrap();
    let list = json!({ "format": "w3proj.imports/1", "version": 1, "files": [
        { "flags": 13, "path": "war3mapImported\\listed.txt" },
        { "flags": 13, "path": "war3mapImported\\used.mdl" },
        { "flags": 13, "path": "war3mapImported\\unused.blp" },
        { "flags": 13, "path": "Sounds\\custom.wav" },
    ] });
    std::fs::write(map.join("war3map.imp.json"), serde_json::to_string_pretty(&list).unwrap()).unwrap();
    let units = json!({ "format": "w3proj.objects/1", "version": 3, "original": [], "custom": [
        { "base": "hfoo", "id": "h000", "mods": [{ "field": "umdl", "type": "string", "value": "war3mapImported\\used.mdl" }] },
    ] });
    std::fs::write(map.join("war3map.w3u.json"), serde_json::to_string_pretty(&units).unwrap()).unwrap();
    TestDir(dir)
}

fn row<'a>(report: &'a Value, name: &str) -> &'a Value {
    report["rows"].as_array().unwrap().iter().find(|r| r["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name))).unwrap_or_else(|| panic!("no row {name}: {report}"))
}

#[test]
fn the_report_adds_up_to_the_packed_map_and_marks_the_import_nothing_names() {
    let dir = project();
    let out = common::w3proj_cmd().arg("size").arg(&dir.0).args(["--json", "--game", "none"]).output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{}\n{}", text, String::from_utf8_lossy(&out.stderr));
    let report: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("not JSON ({e}): {text}"));

    let packed = dir.0.join("packed.w3x");
    let pack = common::w3proj_cmd().arg("pack").arg(&dir.0).arg("-o").arg(&packed).args(["--game", "none"]).output().unwrap();
    assert!(pack.status.success(), "{}", String::from_utf8_lossy(&pack.stderr));
    let file_size = std::fs::metadata(&packed).unwrap().len();
    let held: u64 = report["rows"].as_array().unwrap().iter().map(|r| r["packed"].as_u64().unwrap()).sum();
    assert_eq!(report["total"].as_u64().unwrap(), file_size, "the total is the packed map's size");
    assert_eq!(held + report["overhead"].as_u64().unwrap(), file_size);

    assert_eq!(row(&report, "war3mapImported\\unused.blp")["unused"], true);
    assert_eq!(row(&report, "war3mapImported\\used.mdl")["unused"], false, "a unit's model field names it");
    assert_eq!(row(&report, "war3map.w3u")["note"], "map file");
    assert_eq!(report["unused"]["count"].as_u64().unwrap(), report["rows"].as_array().unwrap().iter().filter(|r| r["unused"] == true).count() as u64);
    let sizes: Vec<u64> = report["rows"].as_array().unwrap().iter().map(|r| r["packed"].as_u64().unwrap()).collect();
    assert!(sizes.windows(2).all(|w| w[0] >= w[1]), "largest first: {sizes:?}");
    assert_eq!(report["gameChecked"], false, "without a game the replaced files can't be told");

    // The lines: a grep-able row per file, then the overhead and the total.
    let lines = common::w3proj_cmd().arg("size").arg(&dir.0).args(["--game", "none"]).output().unwrap();
    let lines = String::from_utf8_lossy(&lines.stdout).to_string();
    assert!(lines.lines().any(|l| l.ends_with("war3mapImported\\unused.blp  unused")), "{lines}");
    assert!(!lines.lines().any(|l| l.contains("used.mdl") && l.contains("unused")), "{lines}");
    assert!(lines.contains(&format!("{file_size:>12}  100.0%  total")), "{lines}");
}

#[test]
fn a_files_project_has_no_packed_map_to_weigh() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-size-files-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("w3proj.toml"), "[project]\nkind = \"files\"\n").unwrap();
    let _guard = TestDir(dir.clone());
    let out = common::w3proj_cmd().arg("size").arg(&dir).args(["--game", "none"]).output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("size"), "{}", String::from_utf8_lossy(&out.stderr));
}
