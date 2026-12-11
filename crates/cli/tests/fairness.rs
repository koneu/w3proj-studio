//! `w3proj fairness` end to end on the mini map with two start locations, two mines and a camp of two creeps made up
//! here: the app's own code (builtin/terrain-viewer/fairness.ts) runs in Node through the CLI, on the game's unit
//! tables (a creep's level) and the pathing the saved files give. Without the game (W3PROJ_GAME, else the main
//! checkout's `.game-path`) the tests say so and pass; they fail under W3PROJ_REQUIRE_CORPUS=1.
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

/// The game folder, or None when this machine has none set up (as tests/game_data.rs finds it).
fn game() -> Option<String> {
    if let Ok(g) = std::env::var("W3PROJ_GAME") {
        return Some(g).filter(|g| g != "none");
    }
    let common = Command::new("git").args(["rev-parse", "--path-format=absolute", "--git-common-dir"]).current_dir(env!("CARGO_MANIFEST_DIR")).output().ok()?;
    let main = Path::new(String::from_utf8_lossy(&common.stdout).trim()).parent()?.to_path_buf();
    let text = std::fs::read_to_string(main.join(".game-path")).ok()?;
    let listed: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).collect();
    listed.iter().find(|l| Path::new(l).exists()).map(|l| l.to_string())
}

/// The mini map; with `placed`, its units are two starts (players 0 and 1), a gold mine at each and two creeps (ngnb,
/// level 3) of the hostile player 24 between them.
fn project(name: &str, placed: bool) -> TestDir {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-fairness-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &dir);
    if placed {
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
            unit("ngol", -1100.0, 0.0, 15, 12500), unit("ngol", 1100.0, 0.0, 15, 12500),
            unit("ngnb", -700.0, 300.0, 24, 0), unit("ngnb", -668.0, 300.0, 24, 0),
            unit("ngnb", 700.0, 300.0, 24, 0), unit("ngnb", 668.0, 300.0, 24, 0), unit("ngnb", 732.0, 300.0, 24, 0),
        ]);
        std::fs::write(&file, serde_json::to_string_pretty(&doc).unwrap()).unwrap();
        // The mini map's ground is a lake in a corner: a flat dry field 32 x 16 tiles (4096 x 2048) takes its place.
        let field = "W3E version 11\ntileset L\ncustom-tilesets 1\nground Ldrt Lgrs Lrok\ncliffs CLdi\ncorners 33 17\noffset -2048 -1024\n\n[height] all 0\n\n[water] all -300\n\n[water-bits] all 0\n\n[texture] all 1\n\n[variation] all 0\n\n[cliff-variation] all 0\n\n[cliff-texture] all f\n\n[layer] all 2\n\n[flags] all 0\n";
        std::fs::write(dir.join("map").join("war3map.w3e.txt"), field).unwrap();
    }
    TestDir(dir)
}

fn run(dir: &Path, game: &str, extra: &[&str]) -> (bool, String, String) {
    let out = common::w3proj_cmd().arg("fairness").arg(dir).args(extra).env("W3PROJ_GAME", game).output().unwrap();
    (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
}

#[test]
fn the_table_and_the_json_come_from_the_same_numbers() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let dir = project("two", true);
    let (ok, stdout, stderr) = run(&dir.0, &game, &["--json"]);
    assert!(ok, "{stdout}\n{stderr}");
    let report: Value = serde_json::from_str(&stdout).unwrap_or_else(|e| panic!("not JSON ({e}): {stdout}"));
    assert_eq!(report["starts"].as_array().unwrap().len(), 2, "{report}");
    let level = report["rows"].as_array().unwrap().iter().find(|r| r["id"] == "camp.1.level").unwrap_or_else(|| panic!("no camp row: {report}"));
    assert_eq!(level["cells"][0]["text"], "6 (2 creeps)", "two level-3 creeps from the game's UnitBalance.slk");
    assert_eq!(report["tolerance"], 15);
    // The second start's camp has three creeps (9) against two (6): marked at both ends. What is mirrored isn't.
    assert_eq!(level["cells"][1]["text"], "9 (3 creeps)");
    assert!(level["differs"] == true && level["cells"][0]["marked"] == true && level["cells"][1]["marked"] == true, "{level}");
    let own = report["rows"].as_array().unwrap().iter().find(|r| r["id"] == "mine.own").unwrap();
    assert!(own["differs"] == false && own["cells"][0]["value"] == own["cells"][1]["value"] && own["cells"][0]["value"].as_f64().unwrap() > 0.0, "{own}");

    // The plain output is that report as a table: a column per start, a row per measure, the numbers as in the JSON.
    let (ok, table, stderr) = run(&dir.0, &game, &["--tolerance", "0"]);
    assert!(ok, "{table}\n{stderr}");
    let lines: Vec<&str> = table.lines().collect();
    assert!(lines[0].starts_with("Measure") && lines[0].contains("Start 1 (player 1)") && lines[0].contains("Start 2 (player 2)"), "{table}");
    assert!(lines.iter().any(|l| l.starts_with("Camp 1: total creep level") && l.contains("6 (2 creeps)")), "{table}");
    assert!(lines.last().unwrap().contains("measures differ"), "{table}");
    assert!(lines.last().unwrap().contains("more than 0 %"), "the tolerance asked for is stated: {table}");
    let (ok, _, stderr) = run(&dir.0, &game, &["--radius", "0"]);
    assert!(!ok && stderr.contains("--radius must be above 0"), "a bad number is refused: {stderr}");
}

#[test]
fn a_map_without_start_locations_answers_plainly() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let dir = project("none", false);
    let (ok, stdout, stderr) = run(&dir.0, &game, &[]);
    assert!(ok, "{stdout}\n{stderr}");
    assert_eq!(stdout.trim(), "note: This map has no start locations, so there is nothing to compare.");
    assert!(std::fs::read_to_string(dir.0.join("map").join("war3mapUnits.doo.json")).unwrap().contains("hfoo"), "nothing is written");
}
