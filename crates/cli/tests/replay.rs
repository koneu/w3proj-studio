//! `w3proj replay` end to end on a made-up replay (`w3proj::replay::write::sample`): the summary's lines, the JSON, and
//! a replay of an older build refused with its version named. Real replays hold players' names, so none is committed:
//! `W3PROJ_REPLAYS=<folder>` reads every `.w3g` under that folder (the game's `Documents/Warcraft III/BattleNet/*/
//! Replays`, say) and each must read whole.
mod common;

use std::path::{Path, PathBuf};

use common::w3proj_cmd;
use serde_json::Value;

struct TestFile(PathBuf);

impl Drop for TestFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write(name: &str, bytes: &[u8]) -> TestFile {
    let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-replay-{}-{name}", std::process::id()));
    std::fs::write(&path, bytes).unwrap();
    TestFile(path)
}

#[test]
fn prints_the_summary_and_the_json() {
    let f = write("sample.w3g", &w3proj::replay::write::sample("Maps/Test/WorldEditTestMap.w3x"));
    let out = w3proj_cmd().arg("replay").arg(&f.0).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let text = String::from_utf8(out.stdout).unwrap();
    for line in [
        "Replay version 10200, build 7003, multiplayer",
        "Length:  0:10",
        "Map:     Maps/Test/WorldEditTestMap.w3x",
        "Alice#1111 [CLN]",
        "0:05  [allies] Bob#2222: push mid",
        "Coverage: ",
        "(100.00 %)",
        "the timeline holds to the end (0:10)",
        "not where units were",
    ] {
        assert!(text.contains(line), "{line:?} missing from:\n{text}");
    }
    let alice = text.lines().find(|l| l.contains("Alice")).unwrap();
    assert!(alice.contains("human") && alice.contains("team 1") && alice.contains("slot 1") && alice.contains("7 actions") && alice.contains("4 orders"), "{alice}");
    let out = w3proj_cmd().arg("replay").arg("--json").arg(&f.0).output().unwrap();
    assert!(out.status.success());
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["orders"].as_array().unwrap().len(), 6);
    assert_eq!(v["orders"][4]["unit"], "hbar");
    assert_eq!(v["players"][2]["name"], "Computer (Normal)");
    assert_eq!(v["coverage"]["unparsedBytes"], 0);
}

#[test]
fn an_older_build_is_refused_naming_its_version() {
    let mut b = w3proj::replay::write::sample("Maps/x.w3x");
    b[0x34..0x38].copy_from_slice(&10036u32.to_le_bytes());
    let f = write("old.w3g", &b);
    let out = w3proj_cmd().arg("replay").arg(&f.0).output().unwrap();
    assert!(!out.status.success());
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(err.contains("10036 (game 1.36)"), "{err}");
    assert!(out.stdout.is_empty(), "nothing half-read is printed");
}

fn replays_under(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() {
            replays_under(&p, out);
        } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("w3g")) {
            out.push(p);
        }
    }
}

#[test]
fn real_replays_read_whole() {
    let Some(dir) = std::env::var_os("W3PROJ_REPLAYS") else {
        eprintln!("skipped: W3PROJ_REPLAYS isn't set (a folder of real replays)");
        return;
    };
    let mut files = Vec::new();
    replays_under(Path::new(&dir), &mut files);
    assert!(!files.is_empty(), "no .w3g under {dir:?}");
    for f in files {
        let r = w3proj::replay::parse(&std::fs::read(&f).unwrap()).unwrap_or_else(|e| panic!("{}: {e}", f.display()));
        assert_eq!((r.coverage.unparsed_bytes, r.coverage.stopped.as_deref()), (0, None), "{}: {:?}", f.display(), r.coverage);
        eprintln!("{}: version {} build {}, {} orders, read whole", f.display(), r.version, r.build, r.orders.len());
    }
}
