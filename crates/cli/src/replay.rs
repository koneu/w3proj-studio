//! `w3proj replay`: what a replay (.w3g, or .nwg of the NetEase platform) holds, read by `w3proj::replay`. The summary
//! names how much could be read (its coverage); `--json` prints all of it, each order's point included. `w3proj replay
//! convert` writes a copy with another map path.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use anyhow::{Context, Result};
use w3proj::replay::{clock, parse, version_name, Replay};

#[derive(clap::Args)]
pub struct ReplayArgs {
    #[command(subcommand)]
    action: Option<ReplayCmd>,
    /// A replay (.w3g, .nwg) or a folder of them.
    #[arg(required = true)]
    file: Option<PathBuf>,
    /// A folder of replays: the project (folder) whose map they were played on.
    #[arg(long)]
    map: Option<PathBuf>,
    /// Print everything read (a replay's orders with their points; a folder's report) as JSON.
    #[arg(long)]
    json: bool,
    /// A folder of replays: the game install folder (names its tables and files).
    #[arg(long, env = "W3PROJ_GAME", default_value = crate::DEFAULT_INSTALL)]
    game: String,
    /// A folder of replays: count the replays of this map name as of the project's map too (the name as the report
    /// prints it under "other maps"; repeatable). For replays whose map can't be told by its name or a hash.
    #[arg(long = "map-name", value_name = "NAME")]
    map_names: Vec<String>,
    /// A folder of replays: count every replay that reads, whatever map it names.
    #[arg(long)]
    any_map: bool,
}

#[derive(clap::Subcommand)]
enum ReplayCmd {
    /// Write a copy of a replay (.w3g or .nwg) with another map path in its game settings, all else the same (the data
    /// compressed again, the blocks' and the header's sizes and checksums made new); e.g. a NetEase replay (.nwg),
    /// whose map path is `Maps/dz/rpg/<MD5 of the map>.w3x`, for the game's own map folder. Our reader reads the output
    /// whole and converting back gives the same data; whether the game plays the converted file is NOT tested.
    /// The input is never overwritten; an output that is there is refused unless --force.
    Convert {
        /// The replay to convert.
        input: PathBuf,
        /// The file to write (e.g. a .w3g).
        #[arg(short, long)]
        output: PathBuf,
        /// The map path to write, as the game would store it (e.g. `Maps\Download\MyMap.w3x`).
        #[arg(long)]
        map_path: Option<String>,
        /// Without --map-path: the map file (or project, whose packed map and test copy count) the replay was played
        /// on; when its MD5 or SHA-1 is the one the replay names, the map path becomes `maps\<its file name>`.
        #[arg(long)]
        map: Option<PathBuf>,
        /// Replace an output file that is there (never the input).
        #[arg(long)]
        force: bool,
    },
}

/// `w3proj replay …`: a file, a folder, or `convert`.
pub fn main(a: ReplayArgs, formats: Vec<PathBuf>) -> Result<ExitCode> {
    if let Some(ReplayCmd::Convert { input, output, map_path, map, force }) = a.action {
        return convert(&input, &output, map_path, map.as_deref(), force);
    }
    let Some(file) = a.file else { anyhow::bail!("name a replay (.w3g, .nwg) or a folder of them") };
    if file.is_dir() {
        let Some(map) = a.map else { anyhow::bail!("{} is a folder: --map <project> names the map its replays were played on", file.display()) };
        crate::needs_map(&map, "replay")?;
        run_folder(FolderOptions { folder: file, project: map, json: a.json, game: a.game, formats, count_maps: a.map_names, any_map: a.any_map })?;
        return Ok(ExitCode::SUCCESS);
    }
    run(&file, a.json)
}

/// The map files `--map` names: a project's packed map (its default output) and Test Map's test copy
/// (`build/test/<the same name>`), or the one file given.
pub fn map_files(map: &Path) -> Result<Vec<PathBuf>> {
    if !map.is_dir() {
        return Ok(vec![map.to_path_buf()]);
    }
    let info = backend::open_project(&map.to_string_lossy()).map_err(anyhow::Error::msg).with_context(|| format!("opening {}", map.display()))?;
    let output = PathBuf::from(&info.default_output);
    let mut files = vec![output.clone()];
    if let Some(name) = output.file_name() {
        files.push(PathBuf::from(&info.root).join("build").join("test").join(name));
    }
    Ok(files)
}

/// The map path for `r` from the map files: `maps\<file name>` of the first whose MD5 or SHA-1 the replay names. A
/// file that is there but can't be read is an error; one that isn't there is passed over.
pub fn proposed_map_path(r: &Replay, files: &[PathBuf]) -> Result<Option<String>> {
    for f in files {
        let Some(h) = w3proj::replay::file_hashes(f).map_err(anyhow::Error::msg)? else { continue };
        if w3proj::replay::hash_match(r, &h).is_some() {
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            return Ok(Some(format!("maps\\{name}")));
        }
    }
    Ok(None)
}

fn convert(input: &Path, output: &Path, map_path: Option<String>, map: Option<&Path>, force: bool) -> Result<ExitCode> {
    let path = match (map_path, map) {
        (Some(p), _) => p,
        (None, Some(m)) => {
            let bytes = std::fs::read(input).with_context(|| format!("reading {}", input.display()))?;
            let r = parse(&bytes).map_err(|e| anyhow::anyhow!("{}: {e}", input.display()))?;
            let files = map_files(m)?;
            match proposed_map_path(&r, &files)? {
                Some(p) => p,
                None => anyhow::bail!(
                    "{} doesn't name {} by its hash (map path {}): give the map path to write with --map-path",
                    input.display(),
                    files.iter().map(|f| f.display().to_string()).collect::<Vec<_>>().join(" or "),
                    r.map_path
                ),
            }
        }
        (None, None) => anyhow::bail!("give the map path to write with --map-path, or the map file it was played on with --map"),
    };
    let c = w3proj::replay::convert_file(input, output, &path, force).map_err(anyhow::Error::msg)?;
    println!("Wrote {} ({} bytes): map path {} -> {}", output.display(), c.bytes, c.from_path, c.map_path);
    println!("Our reader reads it whole; whether the game plays it is not tested.");
    Ok(ExitCode::SUCCESS)
}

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
    /// Map names (as the report prints them) whose replays count as of the project's map; or every replay.
    pub count_maps: Vec<String>,
    pub any_map: bool,
}

/// The job for the app's own code (app/src/headless/replayfolder.ts).
fn folder_job(o: &FolderOptions, root: &str) -> serde_json::Value {
    serde_json::json!({
        "task": "replayFolder", "root": root, "folder": o.folder.to_string_lossy(), "settings": { "game.installDir": o.game },
        "countMaps": o.count_maps, "anyMap": o.any_map,
    })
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
    // Replays matched through a recorded map although the project's map changed since (replayfolder.ts changedSince).
    if let Some(c) = report["changed"].as_str() {
        out.push(format!("warning: {c}"));
    }
    for s in list(&report["skipped"]) {
        out.push(format!("  skipped {}: {} ({})", text(&s["file"]), text(&s["kind"]), text(&s["message"])));
    }
    let others = list(&report["otherMaps"]);
    if !others.is_empty() {
        out.push("Replays of other maps (to count a group as this map: --map-name <name>, every replay: --any-map):".into());
        for g in &others {
            out.push(format!("  {}: {}", text(&g["name"]), g["count"]));
        }
    }
    for h in list(&report["hashed"]) {
        if let Some(e) = h["error"].as_str() {
            out.push(format!("  map file not hashed: {e}"));
        }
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
        // Matched through the import source although the map changed since: one line under the summary.
        let changed = json!({ "summary": "s", "replays": 0, "changed": "1 replay went in through …" });
        assert_eq!(folder_lines(&changed), vec!["s", "warning: 1 replay went in through …"]);
    }

    #[test]
    fn the_job_names_the_folder_and_the_game() {
        let o = FolderOptions { folder: "/r".into(), project: "/p".into(), json: false, game: "g".into(), formats: Vec::new(), count_maps: vec!["abc".into()], any_map: false };
        let j = folder_job(&o, "/p");
        assert_eq!((j["task"].as_str(), j["folder"].as_str(), j["settings"]["game.installDir"].as_str()), (Some("replayFolder"), Some("/r"), Some("g")));
    }
}
