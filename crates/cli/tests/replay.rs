//! `w3proj replay` end to end on a made-up replay (`w3proj::replay::write::sample`): the summary's lines, the JSON, and
//! a replay of an older build refused with its version named. Real replays hold players' names, so none is committed:
//! `W3PROJ_REPLAYS=<folder>` reads every `.w3g` and `.nwg` under that folder (the game's `Documents/Warcraft III/
//! BattleNet/*/Replays`, say) and each must read whole. `replay convert` on a made-up `.nwg`.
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
        } else if p.file_name().is_some_and(|n| w3proj::replay::is_replay_name(&n.to_string_lossy())) {
            out.push(p);
        }
    }
}

/// A replay as the NetEase platform names its map (the file's MD5, forward slashes) with the map's SHA-1 in the
/// settings, of the made-up `map` bytes.
fn nwg(map: &[u8]) -> Vec<u8> {
    use w3proj::digest::{hex, md5, sha1};
    use w3proj::replay::write::*;
    let mut d = game_start_hashed(&format!("Maps/dz/rpg/{}.w3x", hex(&md5(map)).to_uppercase()), Some(sha1(map)), &[Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }]);
    d.extend(time_slot(500, &[(1, point_order(0x000D_0012, 1.0, 2.0, None))]));
    replay(w3proj::replay::CHECKED_VERSION, 7003, 500, &d)
}

#[test]
fn convert_writes_another_map_path_and_never_the_input() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-replay-convert-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let map = b"made-up map bytes";
    let (input, out, map_file) = (dir.join("game.nwg"), dir.join("game.w3g"), dir.join("Tide.w3x"));
    std::fs::write(&input, nwg(map)).unwrap();
    std::fs::write(&map_file, map).unwrap();
    let convert = |args: &[&std::ffi::OsStr]| {
        let o = w3proj_cmd().arg("replay").arg("convert").args(args).output().unwrap();
        (o.status.success(), String::from_utf8_lossy(&o.stdout).into_owned(), String::from_utf8_lossy(&o.stderr).into_owned())
    };
    let os = |s: &str| std::ffi::OsString::from(s);
    // --map: the map path from the map file whose MD5 the replay names.
    let (ok, stdout, stderr) = convert(&[input.as_os_str(), &os("-o"), out.as_os_str(), &os("--map"), map_file.as_os_str()]);
    assert!(ok, "{stdout}\n{stderr}");
    assert!(stdout.contains("-> maps\\Tide.w3x") && stdout.contains("whether the game plays it is not tested"), "{stdout}");
    let v: Value = serde_json::from_slice(&w3proj_cmd().arg("replay").arg("--json").arg(&out).output().unwrap().stdout).unwrap();
    assert_eq!((v["mapPath"].as_str(), v["coverage"]["unparsedBytes"].as_u64(), v["orders"].as_array().map(Vec::len)), (Some("maps\\Tide.w3x"), Some(0), Some(1)));
    // There already: refused, then replaced with --force; the input as the output: refused even with --force.
    let (ok, _, stderr) = convert(&[input.as_os_str(), &os("-o"), out.as_os_str(), &os("--map-path"), &os("maps\\B.w3x")]);
    assert!(!ok && stderr.contains("there already"), "{stderr}");
    let (ok, _, stderr) = convert(&[input.as_os_str(), &os("-o"), out.as_os_str(), &os("--map-path"), &os("maps\\B.w3x"), &os("--force")]);
    assert!(ok, "{stderr}");
    let before = std::fs::read(&input).unwrap();
    let (ok, _, stderr) = convert(&[input.as_os_str(), &os("-o"), input.as_os_str(), &os("--map-path"), &os("maps\\B.w3x"), &os("--force")]);
    assert!(!ok && stderr.contains("never overwritten"), "{stderr}");
    assert_eq!(std::fs::read(&input).unwrap(), before);
    // Back again with the old path: the same replay as read.
    let back = dir.join("back.nwg");
    let old = w3proj::replay::parse(&before).unwrap().map_path;
    assert!(convert(&[out.as_os_str(), &os("-o"), back.as_os_str(), &os("--map-path"), &os(&old)]).0);
    assert_eq!(w3proj::replay::parse(&std::fs::read(&back).unwrap()).unwrap(), w3proj::replay::parse(&before).unwrap());
    // A map whose hash the replay doesn't name, or neither option: refused, nothing written.
    std::fs::write(dir.join("Other.w3x"), b"other").unwrap();
    let none = dir.join("none.w3g");
    let (ok, _, stderr) = convert(&[input.as_os_str(), &os("-o"), none.as_os_str(), &os("--map"), dir.join("Other.w3x").as_os_str()]);
    assert!(!ok && stderr.contains("--map-path"), "{stderr}");
    let (ok, _, stderr) = convert(&[input.as_os_str(), &os("-o"), none.as_os_str()]);
    assert!(!ok && stderr.contains("--map-path"), "{stderr}");
    assert!(!none.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_nwg_reads_as_a_w3g_does() {
    let f = write("game.nwg", &nwg(b"m"));
    let out = w3proj_cmd().arg("replay").arg(&f.0).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stdout).contains("Map:     Maps/dz/rpg/"));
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
