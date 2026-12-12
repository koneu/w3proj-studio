//! `w3proj replay <folder> --map <project>` end to end: a folder of made-up replays (w3proj::replay::write) on the mini
//! map with two starts, their own mines and one expansion mine. The app's own code (builtin/terrain-viewer/
//! replayfolder.ts) runs in Node through the CLI and the replay files are read by Rust; the table and the JSON are one
//! report. Real replays hold players' names, so none is committed.
mod common;

use std::path::{Path, PathBuf};

use common::w3proj_cmd;
use serde_json::{json, Value};
use w3proj::digest;
use w3proj::replay::write::{game_start, game_start_hashed, point_order, replay, time_slot, Slot};
use w3proj::replay::CHECKED_VERSION;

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

/// The mini map with two starts (players 0 and 1), a gold mine by each and an expansion mine at (0, 2000): the
/// project folder's name is the map's name a replay is matched by.
fn project(name: &str) -> (TestDir, String) {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &dir);
    let file = dir.join("map").join("war3mapUnits.doo.json");
    let mut doc: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    let template = doc["units"][0].clone();
    let unit = |id: &str, x: f64, y: f64, player: i64, gold: i64| {
        let mut u = template.clone();
        u["id"] = json!(id);
        u["skinId"] = json!(id);
        u["position"] = json!([x, y, 0.0]);
        u["player"] = json!(player);
        u["gold"] = json!(gold);
        u["editorId"] = json!(100 + x as i64 + y as i64);
        u
    };
    doc["units"] = json!([
        unit("sloc", -1500.0, 0.0, 0, 0), unit("sloc", 1500.0, 0.0, 1, 0),
        unit("ngol", -1100.0, 0.0, 15, 12500), unit("ngol", 1100.0, 0.0, 15, 12500), unit("ngol", 0.0, 2000.0, 15, 8000),
    ]);
    std::fs::write(&file, serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    (TestDir(dir), name.to_string())
}

fn code(c: &str) -> u32 {
    u32::from_be_bytes(c.as_bytes().try_into().unwrap())
}

/// A replay of `map` in which player 1 (slot 0) and player 2 (slot 1) give these build orders: (ms after the one
/// before, player id, building, x, y).
fn game(map: &str, builds: &[(u16, u8, &str, f32, f32)]) -> Vec<u8> {
    let slots = [
        Slot { id: 1, name: "Alice", team: 0, color: 0, race: 0x41, computer: false },
        Slot { id: 2, name: "Bob", team: 1, color: 1, race: 0x42, computer: false },
    ];
    let mut d = game_start(map, &slots);
    for (dt, player, unit, x, y) in builds {
        d.extend(time_slot(*dt, &[(*player, point_order(code(unit), *x, *y, None))]));
    }
    replay(CHECKED_VERSION, 7003, 200_000, &d)
}

fn write(dir: &Path, name: &str, bytes: &[u8]) {
    std::fs::write(dir.join(name), bytes).unwrap();
}

fn run(args: &[&Path], extra: &[&str]) -> (bool, String, String) {
    let out = w3proj_cmd().arg("replay").args(args).args(extra).output().unwrap();
    (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
}

#[test]
fn a_folder_of_replays_gives_the_table_and_the_json_from_one_report() {
    let (p, name) = project("w3proj-replayfolder-main");
    let folder = TestDir(Path::new(env!("CARGO_TARGET_TMPDIR")).join("w3proj-replayfolder-main-replays"));
    let _ = std::fs::remove_dir_all(&folder.0);
    std::fs::create_dir_all(&folder.0).unwrap();
    let map = format!("Maps/{name}.w3x");
    // 1: the expansion at 1:00, 2: at 2:00, 3: never. Player 1 builds a barracks first in two of them.
    write(&folder.0, "a1.w3g", &game(&map, &[(30000, 1, "hbar", -1700.0, 100.0), (30000, 1, "htow", 0.0, 2300.0), (10000, 2, "hlum", 1800.0, 0.0)]));
    write(&folder.0, "a2.w3g", &game(&map, &[(40000, 1, "hbar", -1700.0, 100.0), (20000, 2, "ohou", 1800.0, 0.0), (60000, 1, "htow", 0.0, 2300.0)]));
    write(&folder.0, "a3.w3g", &game(&map, &[(50000, 1, "hlum", -1700.0, 100.0), (5000, 1, "htow", -1500.0, 400.0)]));
    write(&folder.0, "other.w3g", &game("Maps/somewhere else.w3x", &[(1000, 1, "htow", 0.0, 2300.0)]));
    write(&folder.0, "junk.w3g", b"not a replay");
    let mut old = game(&map, &[]);
    old[0x34..0x38].copy_from_slice(&10036u32.to_le_bytes());
    write(&folder.0, "old.w3g", &old);
    write(&folder.0, "readme.txt", b"ignored");

    let (ok, stdout, stderr) = run(&[&folder.0], &["--map", &p.0.to_string_lossy(), "--json"]);
    assert!(ok, "{stdout}\n{stderr}");
    let r: Value = serde_json::from_str(&stdout).unwrap_or_else(|e| panic!("not JSON ({e}): {stdout}"));
    assert_eq!((r["replays"].as_u64(), r["files"].as_u64()), (Some(3), Some(6)), "{r}");
    assert_eq!((r["skippedCount"]["other map"].as_u64(), r["skippedCount"]["unreadable"].as_u64(), r["skippedCount"]["older version"].as_u64()), (Some(1), Some(1), Some(1)));
    let exp = r["expansions"].as_array().unwrap();
    assert_eq!(exp.len(), 1, "the own mines are no expansion: {r}");
    assert_eq!((exp[0]["taken"].as_u64(), exp[0]["medianMs"].as_u64(), exp[0]["medianText"].as_str()), (Some(2), Some(90_000), Some("1:30")), "{r}");
    let first = &r["starts"][0]["openings"][0];
    assert_eq!((first["unit"].as_str(), first["name"].as_str(), first["count"].as_u64()), (Some("hbar"), Some("Barracks"), Some(3)), "{r}");

    let (ok, table, stderr) = run(&[&folder.0], &["--map", &p.0.to_string_lossy()]);
    assert!(ok, "{table}\n{stderr}");
    assert!(table.starts_with("3 replays of "), "{table}");
    for want in ["3 skipped: 1 of another map, 1 unreadable, 1 of an older version", "skipped junk.w3g: unreadable", "skipped old.w3g: older version", "skipped other.w3g: other map", "0, 2000", "2 of 3", "1:30", "Barracks (hbar)", "Start 1 (player 1)"] {
        assert!(table.contains(want), "{want:?} missing from:\n{table}");
    }
}

/// As `game`, the settings holding the map file's SHA-1 as the current game's do.
fn hashed_game(map: &str, sha1: [u8; 20], builds: &[(u16, u8, &str, f32, f32)]) -> Vec<u8> {
    let slots = [Slot { id: 1, name: "Alice", team: 0, color: 0, race: 0x41, computer: false }, Slot { id: 2, name: "Bob", team: 1, color: 1, race: 0x42, computer: false }];
    let mut d = game_start_hashed(map, Some(sha1), &slots);
    for (dt, player, unit, x, y) in builds {
        d.extend(time_slot(*dt, &[(*player, point_order(code(unit), *x, *y, None))]));
    }
    replay(CHECKED_VERSION, 7003, 200_000, &d)
}

#[test]
fn nwg_and_w3g_replays_count_by_name_by_the_packed_maps_hash_or_on_request() {
    let (p, name) = project("w3proj-replayfolder-nwg");
    let folder = TestDir(Path::new(env!("CARGO_TARGET_TMPDIR")).join("w3proj-replayfolder-nwg-replays"));
    let _ = std::fs::remove_dir_all(&folder.0);
    std::fs::create_dir_all(&folder.0).unwrap();
    // A made-up packed map at the project's release output: its bytes are what a replay names by hash.
    let packed = b"made-up packed map bytes";
    std::fs::create_dir_all(p.0.join("build")).unwrap();
    std::fs::write(p.0.join("build").join(format!("{name}.w3x")), packed).unwrap();
    let (md5, sha1) = (digest::hex(&digest::md5(packed)).to_uppercase(), digest::sha1(packed));
    let builds: &[(u16, u8, &str, f32, f32)] = &[(30000, 1, "htow", 0.0, 2300.0)];
    write(&folder.0, "a.w3g", &game(&format!("Maps/{name}.w3x"), builds));
    write(&folder.0, "b.nwg", &game(&format!("Maps/dz/rpg/{md5}.w3x"), builds));
    write(&folder.0, "c.w3g", &hashed_game("maps\\Renamed.w3x", sha1, builds));
    write(&folder.0, "d.NWG", &game(&format!("Maps/dz/rpg/{}.w3x", "A".repeat(32)), builds));
    write(&folder.0, "e.nwg", &game(&format!("Maps/dz/rpg/{}.w3x", "A".repeat(32)), builds));
    write(&folder.0, "f.w3g", &game("Maps/Elsewhere.w3x", builds));
    let proj = p.0.to_string_lossy().into_owned();

    let (ok, out, err) = run(&[&folder.0], &["--map", &proj, "--json"]);
    assert!(ok, "{out}\n{err}");
    let r: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((r["files"].as_u64(), r["replays"].as_u64(), r["byHash"].as_u64()), (Some(6), Some(3), Some(2)), "{r}");
    assert_eq!(r["otherMaps"], json!([{ "name": "a".repeat(32), "count": 2 }, { "name": "elsewhere", "count": 1 }]));
    assert_eq!(r["expansions"][0]["taken"].as_u64(), Some(3));
    let (ok, table, err) = run(&[&folder.0], &["--map", &proj]);
    assert!(ok, "{table}\n{err}");
    for want in ["3 replays of ", "(2 by the map file's hash)", "3 skipped: 3 of another map", "--map-name <name>", &format!("  {}: 2", "a".repeat(32)), "  elsewhere: 1"] {
        assert!(table.contains(want), "{want:?} missing from:\n{table}");
    }
    // The group counted, as the report names it (any case, with the extension); then every replay.
    let (ok, out, err) = run(&[&folder.0], &["--map", &proj, "--json", "--map-name", &format!("{}.w3x", "A".repeat(32))]);
    assert!(ok, "{out}\n{err}");
    let r: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((r["replays"].as_u64(), r["byRequest"].as_u64(), r["otherMaps"].as_array().map(Vec::len)), (Some(5), Some(2), Some(1)), "{r}");
    let (ok, out, _) = run(&[&folder.0], &["--map", &proj, "--any-map"]);
    assert!(ok && out.starts_with("6 replays of "), "{out}");
    // Control: without the packed map, only the one of this name counts.
    std::fs::remove_file(p.0.join("build").join(format!("{name}.w3x"))).unwrap();
    let (ok, out, _) = run(&[&folder.0], &["--map", &proj, "--json"]);
    let r: Value = serde_json::from_str(&out).unwrap();
    assert!(ok);
    assert_eq!((r["replays"].as_u64(), r["byHash"].as_u64()), (Some(1), Some(0)), "{r}");
}

#[test]
fn an_empty_folder_and_one_without_a_replay_of_the_map_answer_plainly() {
    let (p, name) = project("w3proj-replayfolder-plain");
    let empty = TestDir(Path::new(env!("CARGO_TARGET_TMPDIR")).join("w3proj-replayfolder-plain-empty"));
    let _ = std::fs::remove_dir_all(&empty.0);
    std::fs::create_dir_all(&empty.0).unwrap();
    let (ok, out, err) = run(&[&empty.0], &["--map", &p.0.to_string_lossy()]);
    assert!(ok, "{out}\n{err}");
    assert_eq!(out.trim(), "The folder holds no replay (.w3g or .nwg file).");
    write(&empty.0, "x.w3g", &game("Maps/elsewhere.w3x", &[(1000, 1, "hbar", 0.0, 0.0)]));
    let (ok, out, err) = run(&[&empty.0], &["--map", &p.0.to_string_lossy()]);
    assert!(ok, "{out}\n{err}");
    assert!(out.starts_with(&format!("None of the 1 replay was played on {}", name.to_lowercase())), "{out}");
    assert!(out.contains("1 of another map") && !out.contains("Expansion"), "{out}");
    // A folder needs its map; a missing folder is an error naming it.
    let (ok, _, err) = run(&[&empty.0], &[]);
    assert!(!ok && err.contains("--map"), "{err}");
}
