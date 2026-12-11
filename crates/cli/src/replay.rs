//! `w3proj replay`: what a replay (.w3g) holds, read by `w3proj::replay`. The summary names how much could be read
//! (its coverage); `--json` prints all of it, each order's point included.

use std::path::Path;
use std::process::ExitCode;

use anyhow::{Context, Result};
use w3proj::replay::{clock, parse, version_name, Replay};

pub fn run(file: &Path, json: bool) -> Result<ExitCode> {
    let bytes = std::fs::read(file).with_context(|| format!("reading {}", file.display()))?;
    let r = parse(&bytes).map_err(|e| anyhow::anyhow!("{}: {e}", file.display()))?;
    if json {
        println!("{}", serde_json::to_string_pretty(&r)?);
    } else {
        print_summary(&r);
    }
    Ok(ExitCode::SUCCESS)
}

fn print_summary(r: &Replay) {
    println!("Replay version {}, build {}{}", version_name(r.version), r.build, if r.multiplayer { ", multiplayer" } else { "" });
    println!("Length:  {}", clock(r.length_ms));
    println!("Map:     {}", r.map_path);
    if !r.game_name.is_empty() {
        println!("Game:    {}", r.game_name);
    }
    println!("Players:");
    for p in &r.players {
        let left = p.left_ms.map(|t| format!(", left at {}", clock(t))).unwrap_or_default();
        let team = if p.observer { "observer".to_string() } else { format!("team {}", p.team + 1) };
        let clan = p.clan.as_deref().map(|c| format!(" [{c}]")).unwrap_or_default();
        println!(
            "  {:<24} {:<8} {:<9} slot {:<2} colour {:<2} {:>6} actions {:>6} orders{left}",
            format!("{}{clan}", p.name),
            p.race,
            team,
            p.slot + 1,
            p.color,
            p.actions,
            p.orders
        );
    }
    if !r.chat.is_empty() {
        println!("Chat:");
        for c in &r.chat {
            let who = r.players.iter().find(|p| p.id == c.player).map(|p| p.name.as_str()).unwrap_or("?");
            println!("  {:>7}  [{}] {who}: {}", clock(c.time_ms), c.to, c.text);
        }
    }
    let cov = &r.coverage;
    let share = if cov.data_bytes == 0 { 100.0 } else { cov.parsed_bytes as f64 * 100.0 / cov.data_bytes as f64 };
    println!(
        "Coverage: {} of {} bytes read ({share:.2} %), {} command blocks whole, {} cut short",
        cov.parsed_bytes, cov.data_bytes, cov.whole_blocks, cov.cut_blocks
    );
    if !cov.unknown_actions.is_empty() {
        let ids: Vec<String> = cov.unknown_actions.iter().map(|(id, n)| format!("{id} x{n}")).collect();
        println!("  unknown actions (cut their blocks): {}", ids.join(", "));
    }
    match &cov.stopped {
        Some(why) => println!("  stopped: {why}; the timeline holds up to {}", clock(cov.trusted_ms)),
        None => println!("  the timeline holds to the end ({})", clock(cov.trusted_ms)),
    }
    for w in &r.warnings {
        println!("warning: {w}");
    }
    println!("A replay holds the orders players gave, not where units were, fought or died.");
}

pub struct FolderOptions {
    pub folder: std::path::PathBuf,
    pub project: std::path::PathBuf,
    pub json: bool,
    pub game: String,
    pub formats: Vec<std::path::PathBuf>,
}

/// The job for the app's own code (app/src/headless/replayfolder.ts).
fn folder_job(o: &FolderOptions, root: &str) -> serde_json::Value {
    serde_json::json!({ "task": "replayFolder", "root": root, "folder": o.folder.to_string_lossy(), "settings": { "game.installDir": o.game } })
}

/// A folder's replays counted for a project's map, by the app's own code in Node: what "Replay: Open Folder…" shows.
pub fn folder_report(o: &FolderOptions) -> Result<serde_json::Value> {
    use crate::rebuild::{run_host, Server};
    let info = backend::open_project(&o.project.to_string_lossy()).map_err(anyhow::Error::msg).with_context(|| format!("opening {}", o.project.display()))?;
    let server = Server { root: std::path::PathBuf::from(&info.root), formats: o.formats.clone(), game: backend::GameCache::default(), read_only: true, jasshelper: None };
    let report = run_host(&folder_job(o, &info.root), &server)?;
    if let Some(e) = report.get("error").and_then(serde_json::Value::as_str) {
        anyhow::bail!("reading the replays stopped: {e}");
    }
    Ok(report)
}

pub fn run_folder(o: FolderOptions) -> Result<()> {
    let report = folder_report(&o)?;
    if o.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        for l in folder_lines(&report) {
            println!("{l}");
        }
    }
    Ok(())
}

/// The report as lines: what was read and skipped, one row per expansion mine, each start's first buildings, the notes.
pub fn folder_lines(report: &serde_json::Value) -> Vec<String> {
    use serde_json::Value;
    let text = |v: &Value| v.as_str().unwrap_or("?").to_string();
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let mut out = vec![text(&report["summary"])];
    for s in list(&report["skipped"]) {
        out.push(format!("  skipped {}: {} ({})", text(&s["file"]), text(&s["kind"]), text(&s["message"])));
    }
    let replays = report["replays"].as_u64().unwrap_or(0);
    if replays == 0 {
        return out;
    }
    let expansions = list(&report["expansions"]);
    if !expansions.is_empty() {
        out.push(format!("Expansion mines (taken: a town hall ordered within {} of the mine):", report["radius"]));
        out.push(format!("  {:<4} {:<14} {:>6}  {:>9}  {:>6}", "Mine", "At", "Gold", "Taken", "Median"));
        for e in &expansions {
            out.push(format!(
                "  {:<4} {:<14} {:>6}  {:>9}  {:>6}",
                e["index"],
                format!("{}, {}", e["x"], e["y"]),
                e["gold"],
                format!("{} of {}", e["taken"], replays),
                text(&e["medianText"])
            ));
        }
    }
    for s in list(&report["starts"]) {
        out.push(format!("Start {} (player {}) at {}, {}: first buildings in {} replays", s["index"], s["player"].as_i64().unwrap_or(0) + 1, s["x"], s["y"], s["replays"]));
        for o in list(&s["openings"]) {
            out.push(format!("  {}. {:<20} {:>6}  in {} replays", o["rank"], format!("{} ({})", text(&o["name"]), text(&o["unit"])), text(&o["medianText"]), o["count"]));
        }
    }
    for n in list(&report["notes"]) {
        out.push(format!("note: {}", text(&n)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_folder_report_is_a_table_of_the_numbers() {
        let r = json!({
            "summary": "3 replays of m read, 1 skipped: 1 unreadable.", "replays": 3, "radius": 700,
            "skipped": [{ "file": "x.w3g", "kind": "unreadable", "message": "not a Warcraft III replay" }],
            "expansions": [{ "index": 1, "x": 100, "y": -200, "gold": 12500, "taken": 2, "medianText": "4:12" }, { "index": 2, "x": 5, "y": 6, "gold": 5000, "taken": 0, "medianText": "-" }],
            "starts": [{ "index": 1, "player": 0, "x": 1, "y": 2, "replays": 3, "openings": [{ "rank": 1, "unit": "hbar", "name": "Barracks", "count": 3, "medianText": "1:02" }] }],
            "notes": ["a note"],
        });
        let l = folder_lines(&r);
        assert_eq!(l[0], "3 replays of m read, 1 skipped: 1 unreadable.");
        assert_eq!(l[1], "  skipped x.w3g: unreadable (not a Warcraft III replay)");
        assert!(l[2].contains("within 700 of the mine"));
        assert!(l[4].contains("100, -200") && l[4].contains("2 of 3") && l[4].ends_with("4:12"), "{}", l[4]);
        assert!(l[5].contains("0 of 3") && l[5].ends_with("-"), "{}", l[5]);
        assert!(l[6].starts_with("Start 1 (player 1) at 1, 2"), "{}", l[6]);
        assert!(l[7].contains("Barracks (hbar)") && l[7].contains("1:02") && l[7].contains("in 3 replays"), "{}", l[7]);
        assert_eq!(l[8], "note: a note");
        // Nothing of this map: only what was said.
        let none = json!({ "summary": "The folder holds no replay (.w3g file).", "replays": 0, "skipped": [] });
        assert_eq!(folder_lines(&none), vec!["The folder holds no replay (.w3g file)."]);
    }

    #[test]
    fn the_job_names_the_folder_and_the_game() {
        let o = FolderOptions { folder: "/r".into(), project: "/p".into(), json: false, game: "g".into(), formats: Vec::new() };
        let j = folder_job(&o, "/p");
        assert_eq!((j["task"].as_str(), j["folder"].as_str(), j["settings"]["game.installDir"].as_str()), (Some("replayFolder"), Some("/r"), Some("g")));
    }
}
