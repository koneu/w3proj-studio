//! `w3proj check` end to end on the mini map: the app's own Problems checks run in Node through the CLI,
//! without a game (its reads fail, which those checks report as failed), the project's ignore file honoured
//! and counted, the exit code from the errors, and nothing in the project written.
mod common;

use std::path::{Path, PathBuf};

use serde_json::Value;

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() { copy_dir(&e.path(), &target) } else { std::fs::copy(e.path(), &target).unwrap(); }
    }
}

/// Every file under `dir` with its bytes, sorted.
fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() { stack.push(p) } else { out.push((p.clone(), std::fs::read(&p).unwrap())) }
        }
    }
    out.sort();
    out
}

/// A test project folder under the build's own scratch folder (not the OS temp folder); removed when it goes out of
/// scope, also when the test fails.
struct TestDir(PathBuf);

impl std::ops::Deref for TestDir {
    type Target = PathBuf;
    fn deref(&self) -> &PathBuf {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn mini_map(name: &str) -> TestDir {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-check-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &dir);
    TestDir(dir)
}

fn check(project: &Path, args: &[&str]) -> (Option<i32>, Value) {
    let out = common::w3proj_cmd()
        .arg("check")
        .arg(project)
        .args(["--json", "--game"])
        .arg(project.join("no-game-here"))
        .args(args)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    let report = serde_json::from_str(&text).unwrap_or_else(|e| panic!("not a JSON report ({e}): {text}\n{}", String::from_utf8_lossy(&out.stderr)));
    (out.status.code(), report)
}

fn rows<'a>(r: &'a Value, check: &str) -> Vec<&'a Value> {
    r["rows"].as_array().unwrap().iter().filter(|row| row["check"] == check).collect()
}

#[test]
fn the_problems_checks_run_honour_the_ignore_file_and_write_nothing() {
    let dir = mini_map("ignore");
    let before = snapshot(&dir);
    // [Merged] Run without --only=problems on the first call so we verify both problems rows and skipped ["melee", "path"] sections in one Node host invocation.
    let (code, r) = check(&dir, &[]);
    let skipped: Vec<&str> = r["sections"].as_array().unwrap().iter().filter(|s| s["ran"] == false).map(|s| s["section"].as_str().unwrap()).collect();
    assert_eq!(skipped, ["melee", "path"], "{r}");
    assert!(rows(&r, "melee").is_empty());
    // Without a game, the checks that read it fail: failures are errors, not "no problems".
    assert_eq!(code, Some(1), "{r}");
    assert!(rows(&r, "jass").iter().any(|row| row["severity"] == "error" && row["message"].as_str().unwrap().contains("the check failed")), "{r}");
    let unlisted = rows(&r, "unlistedImports");
    assert_eq!(unlisted.len(), 1, "{r}");
    assert_eq!(r["ignored"], 0);
    assert_eq!(snapshot(&dir), before, "the check wrote into the project");

    // Ignored by the project: gone from the rows, counted.
    let about = format!("{}\n{}", unlisted[0]["location"].as_str().unwrap(), unlisted[0]["message"].as_str().unwrap());
    std::fs::create_dir_all(dir.join(".w3proj")).unwrap();
    let ignore = serde_json::json!({ "version": 1, "rules": [], "items": [{ "check": "unlistedImports", "about": about }] });
    std::fs::write(dir.join(".w3proj/problems-ignore.json"), serde_json::to_string(&ignore).unwrap()).unwrap();
    let (_, r) = check(&dir, &["--only=problems"]);
    assert!(rows(&r, "unlistedImports").is_empty(), "{r}");
    assert_eq!(r["ignored"], 1);
    assert_eq!(r["ignoreError"], Value::Null);

    // An ignore file that is there but broken hides nothing, and says so.
    std::fs::write(dir.join(".w3proj/problems-ignore.json"), "{ broken").unwrap();
    let (_, r) = check(&dir, &["--only=problems"]);
    assert_eq!(rows(&r, "unlistedImports").len(), 1, "{r}");
    assert!(r["ignoreError"].as_str().unwrap().contains("can't be used"), "{r}");
}

#[test]
fn melee_is_left_out_of_a_map_without_the_melee_flag_and_path_needs_points() {
    let dir = mini_map("sections");
    // [Refactored] Section skipping on mini-map is already asserted above; here we only test --only=path CLI argument rejection (fast, no Node host needed).
    let out = common::w3proj_cmd().arg("check").arg(&*dir).arg("--only=path").output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("--path"), "{}", String::from_utf8_lossy(&out.stderr));
}

/// A language added as the Translation Table's Add Language makes it (app/src/builtin/translation-table): its table at
/// `map/_Locales/deDE.w3mod/war3map.wts` and an entry in the import list (flags 21, as the Import Manager's add writes
/// it). The check has nothing to say about it (the control: unlisted, it warns), and the table comes out of pack and
/// unpack byte for byte: a BOM, CRLF, a comment, numbers out of order, a translation the main table lacks.
#[test]
fn an_added_language_passes_the_check_and_comes_back_from_pack_and_unpack_byte_for_byte() {
    let dir = mini_map("locale");
    let table: &[u8] = b"\xEF\xBB\xBFSTRING 3\r\n// Map info: description\r\n{\r\nEine Karte f\xC3\xBCr Tests.\r\n}\r\n\r\nSTRING 1\r\n{\r\n|cffffcc00Mini-Karte|r\r\n}\r\n\r\nSTRING 2\r\n{\r\ndie Tests\r\n}\r\n";
    let rel = Path::new("map").join("_Locales").join("deDE.w3mod").join("war3map.wts");
    std::fs::create_dir_all(dir.join(&rel).parent().unwrap()).unwrap();
    std::fs::write(dir.join(&rel), table).unwrap();
    let locale_rows = |r: &Value| -> Vec<String> {
        r["rows"].as_array().unwrap().iter().filter(|row| row.to_string().contains("_Locales")).map(|row| row.to_string()).collect()
    };
    // The control: not on the import list, the check warns about it.
    let (_, r) = check(&dir, &["--only=problems"]);
    assert_eq!(rows(&r, "unlistedLocaleTexts").len(), 1, "{r}");
    // Listed: nothing about it.
    let list_path = dir.join("map").join("war3map.imp.json");
    let mut list: Value = serde_json::from_str(&std::fs::read_to_string(&list_path).unwrap()).unwrap();
    list["files"].as_array_mut().unwrap().push(serde_json::json!({ "flags": 21, "path": "_Locales\\deDE.w3mod\\war3map.wts" }));
    std::fs::write(&list_path, serde_json::to_string_pretty(&list).unwrap()).unwrap();
    let (_, r) = check(&dir, &["--only=problems"]);
    assert!(locale_rows(&r).is_empty(), "{:?}", locale_rows(&r));
    assert_eq!(std::fs::read(dir.join(&rel)).unwrap(), table, "the check wrote the table");

    // Packed: the archive holds it under its own name, its bytes as they are.
    let map = dir.join("out").join("Locale.w3x");
    let run = |args: &[&std::ffi::OsStr]| {
        let o = common::w3proj_cmd().args(args).output().unwrap();
        assert!(o.status.success(), "w3proj {args:?}: {}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
        o.stdout
    };
    run(&["pack".as_ref(), dir.as_os_str(), "-o".as_ref(), map.as_os_str()]);
    assert_eq!(run(&["cat".as_ref(), map.as_os_str(), "_Locales\\deDE.w3mod\\war3map.wts".as_ref()]), table);
    // Unpacked into a new project: the same file in the same place, and packed again the same archive entry.
    let back = dir.join("out").join("unpacked");
    let trigger_data = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/TriggerData.txt");
    run(&["unpack".as_ref(), map.as_os_str(), back.as_os_str(), "--game".as_ref(), "none".as_ref(), "--trigger-data".as_ref(), trigger_data.as_os_str()]);
    assert_eq!(std::fs::read(back.join(&rel)).unwrap(), table);
    let again = dir.join("out").join("Again.w3x");
    run(&["pack".as_ref(), back.as_os_str(), "-o".as_ref(), again.as_os_str()]);
    assert_eq!(run(&["cat".as_ref(), again.as_os_str(), "_Locales\\deDE.w3mod\\war3map.wts".as_ref()]), table);
    // The import list still names it after the round trip.
    let listed = run(&["cat".as_ref(), again.as_os_str(), "war3map.imp".as_ref()]);
    assert!(listed.windows(b"_Locales\\deDE.w3mod\\war3map.wts".len()).any(|w| w == b"_Locales\\deDE.w3mod\\war3map.wts"), "the import list lost the table");
}
