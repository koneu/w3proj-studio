//! `w3proj rebuild`: a project's derived files (pathing war3map.wpm, shadows war3map.shd, the minimap
//! war3mapMap.blp with its icons war3map.mmp, and the map script war3map.j / .lua) made again from its
//! files, without the app.
//!
//! They are made by the app's own TypeScript, not by a second copy of it here: this starts it in Node
//! (`app/src/headless`, one bundled file) and answers its backend commands over a pipe with the same Rust
//! the app answers them with (the `backend` crate). So a rebuild here writes what the app writes, and a fix
//! to a generator reaches both. What is due is decided here: pathing, shadows and the minimap only when the
//! terrain or doodads changed since they were made (w3proj::derived), the script always (the app's own
//! guard keeps a script that was edited by hand). Afterwards the record pack checks is written anew.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use w3proj::derived::{self, script_hash, Freshness, SCRIPT_STAMP};

/// The parts, in the order they are reported. The script is made first: it may write war3map.doo (the destructables'
/// flag "placed by the game"), which the others are made from (app/src/headless/rebuild.ts).
pub const PARTS: [&str; 4] = ["wpm", "shd", "minimap", "script"];
/// The parts made from the terrain and doodads (w3proj::derived records them as one).
const DERIVED_PARTS: [&str; 3] = ["wpm", "shd", "minimap"];

fn derived_file(part: &str) -> &'static str {
    match part {
        "wpm" => "war3map.wpm",
        "shd" => "war3map.shd",
        _ => "war3mapMap.blp",
    }
}

fn what(part: &str) -> &'static str {
    match part {
        "wpm" => "pathing",
        "shd" => "shadows",
        "minimap" => "minimap",
        _ => "map script",
    }
}

pub struct Options {
    pub project: PathBuf,
    /// The parts asked for by name (`--only`); None: what is due.
    pub only: Option<Vec<String>>,
    /// Pathing, shadows and the minimap even when they follow the terrain and doodads, and the script also over one
    /// that isn't the one Studio wrote last (its line says it replaced it).
    pub force: bool,
    /// The script replaced by the generated one, as the app's "Replace the script": one that isn't Studio's is backed
    /// up first (`back_up_scripts`). Refused without triggers; a script the generator keeps (vJASS) fails the run.
    pub replace_script: bool,
    /// The user trusts the project: JassHelper also runs on a script that reads files or starts programs (`//! import`,
    /// `//! external`, `//! loaddata`). Without it such a script fails (app/src/builtin/vjass/directives.ts).
    pub trust: bool,
    /// The game folder (its data: tables, models, textures).
    pub game: String,
    /// The graphics mode the app's setting would give (sd, hd, de); None: the project's, else the app's default.
    pub mode: Option<String>,
    /// Format definition folders besides the project's own (W3PROJ_FORMATS).
    pub formats: Vec<PathBuf>,
}

pub fn run(o: Options) -> Result<ExitCode> {
    let info = backend::open_project(&o.project.to_string_lossy()).map_err(anyhow::Error::msg).with_context(|| format!("opening {}", o.project.display()))?;
    let root = PathBuf::from(&info.root);
    // A rebuild is of the whole map: every subterrain open, whatever build/open-subterrains.json says (it makes the
    // derived files fresh after a partial open's save marked them stale).
    w3proj::terrain_open::set_override(Some(w3proj::terrain_open::Choice::All));
    // A project from before the local files were in build/: moved there first.
    for path in w3proj::derived::move_local(&root)? {
        println!("moved      {path} (generated and local files are in build/ now)");
    }
    // A project split before derived files and pathing overrides moved out of git: moved first, so they are written there.
    for path in w3proj::terrain_layout::migrate_split(&root)? {
        println!("moved      {path} (a split terrain keeps derived files in build/derived/ and pathing overrides in map/terrain/*/pathing.txt)");
    }
    // Taken before `due` finds that the derived files follow them: a file written since shows as changed.
    let sources = derived::sources(&root)?;
    let mut parts = due(&o, &root)?;
    // --replace-script: refused before anything is made; the script it replaces is kept aside before the generator runs.
    let backups = if o.replace_script {
        if !parts.run.iter().any(|p| p == "script") {
            bail!("--replace-script replaces the map script: --only must name script too");
        }
        replacement_inputs(&root)?;
        back_up_scripts(&root)?
    } else {
        Vec::new()
    };
    let jasshelper = Path::new(&o.game).join("_retail_/x86_64/JassHelper/jasshelper.exe");
    let server = Server { root: root.clone(), formats: o.formats.clone(), game: backend::GameCache::default(), read_only: false, jasshelper: Some(JassHelper { exe: jasshelper, trusted: o.trust }) };
    let mut made = make(&o, &server, &info.root, std::mem::take(&mut parts.run))?;
    // Pathing, shadows and the minimap followed the terrain and doodads, so only the script was made; it may have changed
    // war3map.doo (the destructables' flags), or someone else did meanwhile: then they are due after all.
    if !parts.fresh.is_empty() && derived::check(&root)? != Freshness::Fresh {
        println!("note: the terrain or doodads changed while the map script was made; pathing, shadows and the minimap are made again");
        parts.fresh.clear();
        parts.skipped.clear();
        let again = make(&o, &server, &info.root, DERIVED_PARTS.iter().map(|p| p.to_string()).collect())?;
        made = Made { done: again.done, sources: again.sources, derived: true, failed: made.failed || again.failed, script: made.script };
    }
    let mut failed = made.failed;
    if o.replace_script {
        failed |= replace_outcome(&root, &backups, made.script.as_ref());
    }
    for (parts, why) in &parts.skipped {
        println!("skipped    {}: {why}", parts.iter().map(|p| what(p)).collect::<Vec<_>>().join(", "));
    }
    // The record says pathing, shadows and the minimap follow the sources: only when each of them does now. Made now, they
    // follow what was there just before they were made (the host's `sources`), else what was there at the start.
    let follow = |p: &&str| made.done.contains(p) || parts.fresh.contains(p);
    if DERIVED_PARTS.iter().all(follow) {
        match if parts.fresh.is_empty() { made.sources } else { Some(sources) } {
            Some(s) if !s.is_empty() => derived::record_with_base(&root, &s)?,
            Some(_) => {}
            None => println!("not recorded as up to date ({}): what they were made from couldn't be read, `w3proj pack` takes them for outdated", derived::STAMP_FILE),
        }
    } else if made.derived {
        let left = DERIVED_PARTS.iter().filter(|p| !follow(p)).map(|p| what(p)).collect::<Vec<_>>().join(", ");
        println!("not recorded as up to date ({}): {left} still to be made, `w3proj pack` takes them for outdated", derived::STAMP_FILE);
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

/// What one run of the host made (`make`).
#[derive(Default)]
struct Made {
    /// The parts written or made again unchanged.
    done: Vec<&'static str>,
    failed: bool,
    /// The script's status and note, when it was asked for.
    script: Option<(String, String)>,
    /// Whether any of pathing, shadows and the minimap was tried.
    derived: bool,
    /// The terrain and doodad files as they were just before those were made, after the script; None: not known.
    sources: Option<derived::Sources>,
}

/// Makes the parts `run` with the host and prints what became of each; those that need the game's data are kept without it.
fn make(o: &Options, server: &Server, project: &str, mut run: Vec<String>) -> Result<Made> {
    let mut made = Made::default();
    // Pathing, shadows and the minimap read the game's tables, models and textures. Without it some would still come
    // out, wrong: shadows without the doodads' models (the app's Calculate Shadows does the same), written over the
    // good ones. So those stay as they are, said part by part as kept; the script is made from the triggers alone.
    let mut no_game = None;
    if run.iter().any(|p| DERIVED_PARTS.contains(&p.as_str())) {
        if let Err(e) = server.game.get(&o.game) {
            no_game = Some(e.to_string());
        }
    }
    // A split project's recorded game facts (derived::INPUTS_FILE) make pathing and shadows without the game, as the app
    // made them; the minimap needs the game's terrain textures.
    let replay = no_game.is_some() && has_inputs(&server.root)?;
    if let Some(e) = &no_game {
        let reason = format!("the game's data can't be read ({e}); give its folder with --game or W3PROJ_GAME");
        let replayed = |p: &str| replay && p != "minimap";
        for p in run.iter().filter(|p| DERIVED_PARTS.contains(&p.as_str()) && !replayed(p)) {
            println!("kept       {} ({}): {reason}", derived_file(p), what(p));
        }
        if run.iter().any(|p| replayed(p)) {
            println!("note: {reason}; pathing and shadows are made from the game's facts in {}", derived::INPUTS_FILE);
        }
        run.retain(|p| !DERIVED_PARTS.contains(&p.as_str()) || replayed(p));
        if run.is_empty() {
            println!("nothing was made: the stored files are kept");
        }
    }
    made.derived = run.iter().any(|p| DERIVED_PARTS.contains(&p.as_str()));
    if !run.is_empty() {
        // The game's JassHelper by this path whatever the user's setting says: it is the one program the job may start.
        let jasshelper = server.jasshelper.as_ref().map(|j| j.exe.to_string_lossy().into_owned()).unwrap_or_default();
        let mut settings = json!({ "game.installDir": o.game, "vjass.jassHelper": jasshelper });
        if let Some(mode) = &o.mode {
            backend::mode(mode).map_err(anyhow::Error::msg)?;
            settings["game.graphicsMode"] = json!(mode);
        }
        // The host's `force` is about the script only (what of the rest is made is decided here, `due`).
        let job = json!({ "task": "rebuild", "root": project, "parts": run, "force": o.force || o.replace_script, "fullShadows": o.force, "compileVjass": true, "settings": settings, "replay": replay });
        let report = run_host(&job, server)?;
        if let Some(e) = report.get("error").and_then(Value::as_str) {
            bail!("the rebuild stopped: {e}");
        }
        for r in report["parts"].as_array().into_iter().flatten() {
            let part = r["part"].as_str().unwrap_or("?");
            let status = r["status"].as_str().unwrap_or("?");
            let files = r["files"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join(", ");
            let note = r["note"].as_str().map(|n| format!(": {n}")).unwrap_or_default();
            println!("{status:<9}  {files} ({}){note}", what(part));
            made.failed |= status == "failed";
            if part == "script" {
                made.script = Some((status.to_string(), r["note"].as_str().unwrap_or("").to_string()));
            }
            if status == "written" || status == "unchanged" {
                made.done.push(PARTS.iter().find(|p| **p == part).copied().unwrap_or("?"));
            }
        }
        made.sources = serde_json::from_value(report["sources"].clone()).context("the rebuild's report: sources")?;
        let also = report["alsoChanged"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>();
        if !also.is_empty() {
            println!("also written: {} (as the app's save of the script writes it)", also.join(", "));
        }
        // What the app would have shown besides: not the questions nobody answers here, nor what a part's line said.
        let notes: Vec<&str> = report["parts"].as_array().into_iter().flatten().filter_map(|r| r["note"].as_str()).collect();
        for m in report["messages"].as_array().into_iter().flatten() {
            if let (Some(sev), Some(text)) = (m["severity"].as_str(), m["text"].as_str()) {
                if m["asked"] != json!(true) && !notes.iter().any(|n| n.contains(text)) {
                    println!("  {sev}: {text}");
                }
            }
        }
    }
    Ok(made)
}

/// Whether a split project has the record of the game's facts its pathing and shadows are made from
/// (`derived::INPUTS_FILE`). One that is there but can't be read counts: the replay says why it can't use it.
fn has_inputs(root: &Path) -> Result<bool> {
    if !derived::uses_store(root)? {
        return Ok(false);
    }
    let path = root.join(derived::INPUTS_FILE);
    path.try_exists().with_context(|| format!("{} can't be looked at", derived::INPUTS_FILE))
}

/// The derived files of a split project made for `w3proj pack` on a machine without the game (a fresh clone, CI) when
/// its store lacks them or they don't follow the sources: pathing and shadows from the game's facts the project
/// recorded (`derived::INPUTS_FILE`), the minimap left as the store has it. With the game there nothing is made here:
/// the pack refuses as before and `w3proj rebuild` makes them (all of them, with the minimap). `at`: the project's place
/// in the pack, for the lines printed. Ok: the parts made (written or unchanged); Err: why none could be, or what failed.
pub fn derived_for_pack(project: &Path, at: &str, game: &str, formats: &[PathBuf]) -> Result<Vec<&'static str>, String> {
    let server = Server { root: project.to_path_buf(), formats: formats.to_vec(), game: backend::GameCache::default(), read_only: false, jasshelper: None };
    let Err(e) = server.game.get(game) else {
        return Err("the game's data can be read: `w3proj rebuild` makes them with it, the minimap too".into());
    };
    match has_inputs(project) {
        Ok(true) => {}
        Ok(false) => return Err(format!("the game's data can't be read ({e}) and there is no {at}{} to make pathing and shadows from", derived::INPUTS_FILE)),
        Err(e) => return Err(format!("{e:#}")),
    }
    // The whole map, whatever subterrains are chosen to be open (a pack takes them all).
    w3proj::terrain_open::set_override(Some(w3proj::terrain_open::Choice::All));
    let made = replay_derived(project, at, game, &server);
    w3proj::terrain_open::set_override(None);
    made
}

/// `derived_for_pack`'s run of the host: pathing and shadows from the record.
fn replay_derived(project: &Path, at: &str, game: &str, server: &Server) -> Result<Vec<&'static str>, String> {
    let job = json!({ "task": "rebuild", "root": project.to_string_lossy(), "parts": ["wpm", "shd"], "settings": { "game.installDir": game }, "replay": true });
    let report = run_host(&job, server).map_err(|e| format!("{e:#}"))?;
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        return Err(e.to_string());
    }
    let mut done = Vec::new();
    let mut failed = Vec::new();
    for r in report["parts"].as_array().into_iter().flatten() {
        let Some(part) = DERIVED_PARTS.iter().copied().find(|p| r["part"] == *p) else { continue };
        let status = r["status"].as_str().unwrap_or("?");
        if status == "written" || status == "unchanged" {
            println!("made       {at}{} ({}) before packing from {at}{}", derived_file(part), what(part), derived::INPUTS_FILE);
            done.push(part);
        } else {
            failed.push(format!("{} {status}{}", what(part), r["note"].as_str().map(|n| format!(": {n}")).unwrap_or_default()));
        }
    }
    // Not recorded as following the sources: the minimap isn't made.
    if !failed.is_empty() {
        return Err(failed.join("; "));
    }
    Ok(done)
}

// ---------------------------------------------------------------- the script, for pack

/// The map script's files, as the generator writes them (guard.ts SCRIPT_FILES).
const SCRIPT_FILES: [&str; 2] = ["map/war3map.j", "map/war3map.lua"];

/// Whether the project's map script is the one Studio wrote last (its hash is the record's), so making it again
/// from the project's files replaces nothing but what the generator made. Err: why it isn't, to be told (a record
/// or script that is there but can't be read); Ok(false): no record or no script (a map from the World Editor, a
/// script edited since), nothing to tell.
pub fn script_is_studios(root: &Path) -> Result<bool, String> {
    let stamp = match std::fs::read(root.join(SCRIPT_STAMP)) {
        Ok(b) => String::from_utf8_lossy(&b).trim().to_string(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("{SCRIPT_STAMP} is there but can't be read ({e})")),
    };
    for file in SCRIPT_FILES {
        let path = root.join(file);
        // The hash is of the text as the app reads it (guard.ts readScriptFile: lossless, so a script whose strings came
        // from a table in an old code page holds those bytes and is Studio's all the same).
        match std::fs::read(&path) {
            Ok(bytes) if script_hash(&w3proj::lossless::decode(&bytes)) == stamp => return Ok(true),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{file} is there but can't be read ({e})")),
        }
    }
    Ok(false)
}

// ---------------------------------------------------------------- --replace-script

/// Where `w3proj rebuild --replace-script` keeps the scripts it replaced, relative to the project (the CLI has no
/// checkpoints). Local, as the derived files are: in `build/`.
pub const REPLACED_DIR: &str = "build/replaced-scripts";

/// A script kept aside before the generator replaces it.
struct Backup {
    /// The project's script file (`SCRIPT_FILES`).
    file: &'static str,
    path: PathBuf,
    /// `path` relative to the project, as printed.
    shown: String,
    bytes: Vec<u8>,
}

/// Err when the project has nothing to make a replacement from: no triggers (map/triggers/ or a raw war3map.wtg). The
/// generator would make a script without any (as a pack of a map without one does), but writing that over a script
/// that has code of its own would only lose it.
fn replacement_inputs(root: &Path) -> Result<()> {
    let map = root.join(w3proj::project::MAP_DIR);
    for rel in [w3proj::trigger_layout::ROOT_FILE, w3proj::trigger_layout::WTG] {
        match map.join(rel).try_exists() {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(e) => bail!("--replace-script: {}/{rel} can't be looked at ({e}); nothing was replaced", w3proj::project::MAP_DIR),
        }
    }
    bail!(
        "--replace-script: the project has no triggers to make a map script from ({}/{} or {}/{}); nothing was replaced",
        w3proj::project::MAP_DIR,
        w3proj::trigger_layout::DIR,
        w3proj::project::MAP_DIR,
        w3proj::trigger_layout::WTG
    )
}

/// Copies the project's script files byte for byte to `REPLACED_DIR` when they aren't the script Studio wrote last
/// (`script_is_studios`: Studio's own is made again anyway, nothing of it is lost), under the file's name with the time
/// (UTC) in it: `war3map.20261125-143005.j`. On disk (synced) before the generator runs. A script that is there but
/// can't be read is an error: it can't be kept aside, so it isn't replaced.
fn back_up_scripts(root: &Path) -> Result<Vec<Backup>> {
    match script_is_studios(root) {
        Ok(true) => return Ok(Vec::new()),
        Ok(false) => {}
        Err(why) => bail!("--replace-script: {why}; nothing was replaced"),
    }
    let stamp = utc_stamp(std::time::SystemTime::now());
    let dir = root.join(REPLACED_DIR);
    let mut out = Vec::new();
    for file in SCRIPT_FILES {
        let bytes = match std::fs::read(root.join(file)) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => bail!("--replace-script: {file} is there but can't be read ({e}); nothing was replaced"),
        };
        std::fs::create_dir_all(&dir).with_context(|| format!("--replace-script: making {REPLACED_DIR}"))?;
        let (stem, ext) = file.trim_start_matches("map/").rsplit_once('.').expect("a script file has an extension");
        // Never over an earlier backup: two runs in one second get -2, -3, ...
        let mut n = 1;
        let (path, mut f) = loop {
            let name = if n == 1 { format!("{stem}.{stamp}.{ext}") } else { format!("{stem}.{stamp}-{n}.{ext}") };
            let path = dir.join(&name);
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(f) => break (path, f),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
                Err(e) => bail!("--replace-script: {REPLACED_DIR}/{name} can't be written ({e}); nothing was replaced"),
            }
        };
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        f.write_all(&bytes)
            .and_then(|_| f.sync_all())
            .with_context(|| format!("--replace-script: writing {REPLACED_DIR}/{name}; nothing was replaced"))?;
        out.push(Backup { file, path, shown: format!("{REPLACED_DIR}/{name}"), bytes });
    }
    if !out.is_empty() {
        if let Err(e) = derived::ensure_ignored(root) {
            println!("note: build/ isn't in .gitignore ({e}): the backups below would be committed");
        }
    }
    Ok(out)
}

/// After a rebuild with --replace-script: says where each replaced script went, removes the backups of files the run
/// left as they were (nothing of them was replaced), and tells when the script wasn't replaced. True: the run failed
/// at what was asked (the script kept, failed, or not reported).
fn replace_outcome(root: &Path, backups: &[Backup], script: Option<&(String, String)>) -> bool {
    for b in backups {
        let now = std::fs::read(root.join(b.file)).ok();
        if now.as_deref() == Some(b.bytes.as_slice()) {
            let _ = std::fs::remove_file(&b.path);
        } else {
            println!("backup     {} (the replaced {}, byte for byte)", b.shown, b.file);
        }
    }
    // Only when empty: earlier backups stay.
    let _ = std::fs::remove_dir(root.join(REPLACED_DIR));
    match script {
        Some((status, _)) if status == "written" || status == "unchanged" => false,
        Some((status, note)) => {
            let jasshelper = if note.contains("vJASS") || note.contains("JassHelper") {
                ": JassHelper didn't compile it (see the note above); make the script in the app (Regenerate Map Script…) or the World Editor"
            } else {
                ""
            };
            eprintln!("error: --replace-script: the map script wasn't replaced ({status}){jasshelper}");
            true
        }
        None => {
            eprintln!("error: --replace-script: the map script wasn't made (the rebuild reported nothing for it)");
            true
        }
    }
}

/// `t` in UTC as `YYYYMMDD-HHMMSS`.
fn utc_stamp(t: std::time::SystemTime) -> String {
    let secs = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Days since 1970-01-01 to a civil date (H. Hinnant's days_from_civil, inverted).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// What `w3proj pack` did with a project's map script before packing (`script_for_pack`).
#[derive(Debug, PartialEq, Eq)]
pub enum PackScript {
    /// Not Studio's own (or a campaign's own archive, which has no script): packed as it is, the generator not started.
    NotStudios,
    /// A generated script that follows its sources: packed as it is, the generator not started.
    Fresh,
    /// Made again: written (it was stale) or unchanged.
    Made,
    /// Studio's own, yet not made again (the generator kept it, failed or couldn't start): why.
    NotMade(String),
    /// The map had no script and none was made (the generator failed or couldn't start): why. The pack goes on without
    /// one and says so (w3proj `missing_map_files`).
    NoneMade(String),
}

/// What the app's Pack Map does to a project's placed objects, for a command-line pack, by the app's own code
/// (app/src/headless/packprepare.ts): Snap and Fix Doodads on Load, the units' facings, pathing, shadows and the minimap
/// after doodads that moved, and the destructables' flags the map script goes by. `at`: the project's place in the pack,
/// for the lines printed. Derived files that followed the project's sources before are recorded as following them
/// after; when they couldn't be made again after doodads moved, the pack stops.
pub fn prepare_for_pack(project: &Path, at: &str, game: &str, formats: &[PathBuf]) -> Result<()> {
    let map = project.join(w3proj::project::MAP_DIR);
    // A campaign's own archive has no terrain and no placed objects.
    if !map.join(w3proj::terrain_layout::LAYOUT_FILE).is_file() && !map.join(w3proj::terrain_layout::FLAT_FILE).is_file() {
        return Ok(());
    }
    let server = Server { root: project.to_path_buf(), formats: formats.to_vec(), game: backend::GameCache::default(), read_only: false, jasshelper: None };
    let skipped = |why: String| {
        eprintln!("warning: {at}placed objects packed as the project has them ({why}): the app's Pack Map would first put doodads on their grids and give them the values the World Editor saves (--keep-objects packs them as they are without trying)");
    };
    // Snap and Fix Doodads on Load go by the game's doodad and destructable tables and pathing textures; the project
    // has none of them (a pack with the game writes their result into it, and later packs without it take that).
    if game.eq_ignore_ascii_case("none") {
        skipped("--game none: the grids, scales and flags come from the game's doodad and destructable tables and pathing textures, so pathing and shadows follow the doodads as stored; a pack with the game may give other doodads and another war3map.shd".into());
        return Ok(());
    }
    if let Err(e) = server.game.get(game) {
        skipped(format!("the game's data can't be read: {e}"));
        return Ok(());
    }
    // The whole map, whatever subterrains are chosen to be open (a pack takes them all).
    w3proj::terrain_open::set_override(Some(w3proj::terrain_open::Choice::All));
    let fresh = derived::check(project)? == Freshness::Fresh;
    let job = json!({ "task": "packPrepare", "root": project.to_string_lossy(), "settings": { "game.installDir": game } });
    let report = run_host(&job, &server);
    w3proj::terrain_open::set_override(None);
    let report = match report {
        Ok(r) => r,
        Err(e) => {
            skipped(format!("{e:#}"));
            return Ok(());
        }
    };
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        skipped(e.to_string());
        return Ok(());
    }
    for note in report["notes"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        eprintln!("warning: {at}{note}");
    }
    if report["changed"].as_array().is_none_or(Vec::is_empty) {
        return Ok(());
    }
    let count = |k: &str| report[k].as_u64().unwrap_or(0);
    // Where they are on disk: a split terrain's in its subterrains (the report names the app's single files).
    let place = if map.join(w3proj::terrain_layout::LAYOUT_FILE).is_file() { "map/terrain/" } else { "map/" };
    println!(
        "written    the placed objects in {at}{place} (as the app's Pack Map writes them: {} doodads put on their grid and facing, {} given the World Editor's values, {} units its facing)",
        count("snapped"), count("fixed"), count("units")
    );
    if let Some(why) = report.get("derivedFailed").and_then(Value::as_str) {
        bail!("{at}doodads moved, and pathing, shadows and the minimap couldn't be made again ({why}): run `w3proj rebuild`, then pack again");
    }
    if fresh {
        derived::record_with_base(project, &derived::sources(project)?)?;
    }
    Ok(())
}

/// Makes the project's map script again from its files when it is the one Studio wrote last (`script_is_studios`),
/// as `w3proj rebuild --only script` makes it, so a pack doesn't ship a script made from other players, start
/// locations or ally priorities than war3map.w3i has. `at`: the project's place in the pack, for the lines printed
/// ("" or "maps/<chapter>/"). A script that isn't Studio's (edited by hand, the World Editor's, vJASS) stays. A map with
/// no script at all gets one written into map/, as the app's packing does.
pub fn script_for_pack(project: &Path, at: &str, game: &str, formats: &[PathBuf]) -> PackScript {
    // A generated script (map/triggers/triggers.json "script": "generated", in build/derived/) is the generator's
    // whatever its stamp says: made again when it doesn't follow its sources, or isn't there (a fresh clone). `w3proj
    // pack` checks the record afterwards (main.rs check_script).
    let mut missing = false;
    match w3proj::trigger_layout::script_mode_on_disk(&project.join(w3proj::project::MAP_DIR)) {
        Ok(Some(w3proj::trigger_layout::ScriptMode::Generated)) => {
            let stored = derived::read_script_store(project).map(|s| !s.is_empty());
            if matches!((derived::check_script(project), stored), (Ok(Freshness::Fresh), Ok(true))) {
                return PackScript::Fresh;
            }
        }
        // No tracked script at all (a map made without one, its script deleted): made, as the app's packing makes it
        // (map-script w3.script.forPack): the game can't run a map without one, and nothing is replaced.
        // Only a map (war3map.w3i there): a campaign's own archive has none (its chapter maps are packed with theirs),
        // and a folder without map info has nothing to make one from.
        Ok(_) if no_script(project) => match is_map(project) {
            Ok(true) => missing = true,
            Ok(false) => return PackScript::NotStudios,
            Err(e) => return PackScript::NoneMade(e),
        },
        Ok(_) => match script_is_studios(project) {
            Ok(true) => {}
            Ok(false) => return PackScript::NotStudios,
            Err(why) => return PackScript::NotMade(why),
        },
        Err(e) => return PackScript::NotMade(e.to_string()),
    }
    let not_made = |why: String| if missing { PackScript::NoneMade(why) } else { PackScript::NotMade(why) };
    let server = Server { root: project.to_path_buf(), formats: formats.to_vec(), game: backend::GameCache::default(), read_only: false, jasshelper: None };
    let job = json!({ "task": "rebuild", "root": project.to_string_lossy(), "parts": ["script"], "settings": { "game.installDir": game } });
    let report = match run_host(&job, &server) {
        Ok(r) => r,
        Err(e) => return not_made(format!("{e:#}")),
    };
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        return not_made(e.to_string());
    }
    let Some(r) = report["parts"].as_array().and_then(|p| p.iter().find(|r| r["part"] == "script")) else {
        return not_made("the generator reported nothing for it".into());
    };
    let status = r["status"].as_str().unwrap_or("?");
    let note = r["note"].as_str().unwrap_or("");
    let files = r["files"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|f| format!("{at}{f}")).collect::<Vec<_>>().join(", ");
    let also = report["alsoChanged"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|f| format!("{at}{f}")).collect::<Vec<_>>();
    if status == "written" && missing {
        println!("written    {files} (the map had no script: made from the project's files before packing)");
    } else if status == "written" {
        println!("written    {files} (map script made again from the project's files before packing)");
    }
    if !also.is_empty() {
        println!("also written: {} (as the app's save of the script writes it)", also.join(", "));
    }
    match status {
        "written" | "unchanged" if !missing || !no_script(project) => PackScript::Made,
        "written" | "unchanged" => PackScript::NoneMade("the generator wrote none".into()),
        _ => not_made(if note.is_empty() { status.to_string() } else { note.to_string() }),
    }
}

/// Whether the project tracks no map script: neither file of `SCRIPT_FILES` is there. One that is there but can't be
/// looked at counts as there (left alone; `script_is_studios` says why).
fn no_script(root: &Path) -> bool {
    SCRIPT_FILES.iter().all(|f| matches!(root.join(f).try_exists(), Ok(false)))
}

/// Whether the project is a map, not a campaign's own archive: it has map info (war3map.w3i, raw or as JSON) and no
/// campaign info. Err: one of them can't be looked at.
fn is_map(root: &Path) -> Result<bool, String> {
    let map = root.join(w3proj::project::MAP_DIR);
    let there = |name: &str| map.join(name).try_exists().map_err(|e| format!("{}/{name} can't be looked at ({e})", w3proj::project::MAP_DIR));
    if w3proj::project::is_campaign_project(root).map_err(|e| e.to_string())? {
        return Ok(false);
    }
    Ok(there("war3map.w3i")? || there("war3map.w3i.json")?)
}

struct Due {
    run: Vec<String>,
    /// Derived parts not made because they follow the terrain and doodads.
    fresh: Vec<&'static str>,
    skipped: Vec<(Vec<&'static str>, String)>,
}

fn due(o: &Options, root: &Path) -> Result<Due> {
    if let Some(only) = &o.only {
        for p in only {
            if !PARTS.contains(&p.as_str()) {
                bail!("--only: no part {p:?} (wpm, shd, minimap, script)");
            }
        }
        let run = PARTS.iter().filter(|p| only.iter().any(|q| q == *p)).map(|p| p.to_string()).collect();
        return Ok(Due { run, fresh: Vec::new(), skipped: Vec::new() });
    }
    let mut run = Vec::new();
    let mut fresh = Vec::new();
    let mut skipped = Vec::new();
    let freshness = derived::check(root)?;
    // A split project's store (build/derived/, not in git) may lack some even when the record says they follow.
    let missing = derived::missing(root)?;
    if !missing.is_empty() {
        println!("note: {} missing in build/derived/; pathing, shadows and the minimap are made again", missing.join(", "));
    }
    if freshness == Freshness::Fresh && missing.is_empty() && !o.force {
        fresh.extend(DERIVED_PARTS);
        skipped.push((DERIVED_PARTS.to_vec(), "they follow the terrain and doodads (--force makes them again)".to_string()));
    } else {
        if let Freshness::Unreadable(why) = &freshness {
            println!("note: {why}; pathing, shadows and the minimap are made again");
        }
        run.extend(DERIVED_PARTS.iter().map(|p| p.to_string()));
    }
    run.push("script".to_string());
    Ok(Due { run, fresh, skipped })
}

// ---------------------------------------------------------------- the host

/// The bundle's file name, as a release ships it.
const BUNDLE: &str = "w3proj-headless.mjs";

/// Where a release puts the bundle, seen from this program's folder `exe_dir`: beside it (Windows installers, the
/// loose download, macOS beside the program), Tauri's resource folder of the installed app (Linux packages and the
/// AppImage: the program in usr/bin, resources in usr/lib/<the app>/; macOS: ../Resources).
fn bundle_places(exe_dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![exe_dir.join(BUNDLE), exe_dir.join("../Resources").join(BUNDLE)];
    // The app's folder under lib is named by Tauri after the app (its product or program name): every folder there
    // that holds the bundle counts, so a renamed product still finds it.
    for name in ["w3proj-studio", "W3Proj Studio"] {
        out.push(exe_dir.join("../lib").join(name).join(BUNDLE));
    }
    if let Ok(entries) = std::fs::read_dir(exe_dir.join("../lib")) {
        let mut more: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path().join(BUNDLE)).collect();
        more.sort();
        out.extend(more);
    }
    out
}

/// Where the app's code for Node is: a bundle named by W3PROJ_HEADLESS, the one a release installs with this
/// program (`bundle_places`), else the checkout this was built from, which bundles its code as it is now.
fn host_command(job: &Value) -> Result<Command> {
    let node = std::env::var_os("W3PROJ_NODE").unwrap_or_else(|| "node".into());
    let mut cmd = Command::new(&node);
    let shipped = std::env::current_exe().ok().and_then(|e| e.parent().map(bundle_places)).unwrap_or_default();
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../app");
    if let Some(file) = std::env::var_os("W3PROJ_HEADLESS") {
        cmd.arg(file);
    } else if let Some(file) = shipped.iter().find(|f| f.is_file()) {
        cmd.arg(file);
    } else if checkout.join("scripts/headless.mjs").is_file() && checkout.join("node_modules/esbuild").is_dir() {
        cmd.arg(checkout.join("scripts/headless.mjs"));
    } else {
        bail!(
            "w3proj rebuild runs W3Proj Studio's own code in Node.js, and found none of it: {BUNDLE} isn't beside this \
             program or in the installed app's resources. Put it there (node app/scripts/headless.mjs --out <file> makes \
             it), or set W3PROJ_HEADLESS to it"
        );
    }
    cmd.arg(job.to_string());
    Ok(cmd)
}

/// How long the host may send nothing before it counts as stuck (W3PROJ_REBUILD_IDLE_SECS changes it). Its own
/// watchdog (ipc.ts) says sooner what it waited for; this one also catches a host stuck in a loop.
fn idle_limit() -> Duration {
    let secs = std::env::var("W3PROJ_REBUILD_IDLE_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
    Duration::from_secs(secs)
}

/// Runs the host with `job`, answering its commands until it reports; its report.
pub(crate) fn run_host(job: &Value, server: &Server) -> Result<Value> {
    let mut cmd = host_command(job)?;
    let idle = idle_limit();
    cmd.env("W3PROJ_REBUILD_IDLE_SECS", (idle.as_secs() / 2).max(1).to_string());
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| {
            let node = cmd.get_program().to_string_lossy().into_owned();
            anyhow::anyhow!("can't start {node} ({e}): w3proj rebuild needs Node.js 22 or newer (or W3PROJ_NODE naming it)")
        })?;
    let mut to = child.stdin.take().expect("piped stdin");
    let frames = read_frames(BufReader::new(child.stdout.take().expect("piped stdout")));
    let report = serve(&frames, &mut to, server, idle);
    drop(to);
    // Nothing more is answered: a host still running would wait for answers that never come.
    if !matches!(report, Ok(Some(_))) {
        let _ = child.kill();
    }
    let status = child.wait()?;
    match report {
        Ok(Some(r)) => Ok(r),
        Ok(None) => bail!("the rebuild in Node ended without a report ({status})"),
        Err(e) => Err(e.context(format!("the rebuild in Node ({status})"))),
    }
}

/// `w3proj serve-backend` (hidden, for the app's TypeScript tests): answers the backend commands framed on stdin (as
/// app/src/headless/ipc.ts sends them) on stdout with `Server`, until stdin ends. The app's own code then runs in a
/// test over the same Rust the app and `w3proj rebuild` answer it with.
pub fn serve_stdio(project: &Path, formats: Vec<PathBuf>, read_only: bool) -> Result<()> {
    let info = backend::open_project(&project.to_string_lossy()).map_err(anyhow::Error::msg)?;
    let server = Server { root: PathBuf::from(&info.root), formats, game: backend::GameCache::default(), read_only, jasshelper: None };
    let frames = read_frames(BufReader::new(std::io::stdin()));
    let mut out = std::io::stdout().lock();
    if let Some(done) = serve(&frames, &mut out, &server, Duration::from_secs(24 * 3600))? {
        bail!("serve-backend got a report it doesn't take: {done}");
    }
    Ok(())
}

/// One frame of app/src/headless/ipc.ts: a JSON line, and the raw bytes its `len` counts.
type Frame = (Value, Option<Vec<u8>>);

fn read_frame(from: &mut impl BufRead) -> Result<Option<Frame>> {
    let mut line = Vec::new();
    if from.read_until(b'\n', &mut line)? == 0 {
        return Ok(None);
    }
    let msg: Value = serde_json::from_slice(&line).context("a message from Node that isn't JSON")?;
    let body = match msg.get("len").and_then(Value::as_u64) {
        Some(n) => {
            let mut b = vec![0; usize::try_from(n)?];
            from.read_exact(&mut b)?;
            Some(b)
        }
        None => None,
    };
    Ok(Some((msg, body)))
}

/// The frames from `from`, read on a thread of their own (so waiting for the next has a time limit); the channel
/// ends after the pipe's end or a broken frame.
fn read_frames(mut from: impl BufRead + Send + 'static) -> Receiver<Result<Option<Frame>>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || loop {
        let frame = read_frame(&mut from);
        let last = !matches!(frame, Ok(Some(_)));
        if tx.send(frame).is_err() || last {
            return;
        }
    });
    rx
}

/// Answers the frames until the report comes (Some) or the pipe ends (None); an error when the host sends nothing
/// for `idle`.
///
/// An answer that can't be written because the host closed its end (it exited) doesn't end the job: the host may
/// have sent a command it didn't wait for (an extension's work started without an await) and its report after it,
/// both still in the pipe. The frames are read on, and the report counts; without one the pipe's end says so.
fn serve(frames: &Receiver<Result<Option<Frame>>>, to: &mut impl Write, server: &Server, idle: Duration) -> Result<Option<Value>> {
    let mut closed = false;
    loop {
        let (msg, body) = match frames.recv_timeout(idle) {
            Ok(frame) => match frame? {
                Some(f) => f,
                None => return Ok(None),
            },
            Err(RecvTimeoutError::Timeout) => bail!("the rebuild in Node sent nothing for {} s: stopped", idle.as_secs()),
            Err(RecvTimeoutError::Disconnected) => return Ok(None),
        };
        if let Some(report) = msg.get("done") {
            return Ok(Some(report.clone()));
        }
        let id = msg.get("id").cloned().unwrap_or(Value::Null);
        let cmd = msg.get("cmd").and_then(Value::as_str).unwrap_or("");
        let args = msg.get("args").cloned().unwrap_or(Value::Null);
        let answer = match server.answer(cmd, &args, body) {
            Ok(Answer::Json(v)) => format!("{}\n", json!({ "id": id, "ok": v })).into_bytes(),
            Ok(Answer::Bytes(b)) => {
                let mut out = format!("{}\n", json!({ "id": id, "len": b.len() })).into_bytes();
                out.extend_from_slice(&b);
                out
            }
            Err(e) => format!("{}\n", json!({ "id": id, "err": e })).into_bytes(),
        };
        if closed {
            continue;
        }
        match to.write_all(&answer).and_then(|()| to.flush()) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => closed = true,
            Err(e) => return Err(e.into()),
        }
    }
}

pub enum Answer {
    Json(Value),
    Bytes(Vec<u8>),
}

/// The game's JassHelper, and whether the user trusts the project it compiles (`--trust`).
pub struct JassHelper {
    pub exe: PathBuf,
    pub trusted: bool,
}

/// The backend commands the app's code calls, answered as the app answers them (crates/backend).
pub struct Server {
    pub root: PathBuf,
    pub formats: Vec<PathBuf>,
    pub game: backend::GameCache,
    /// Every write refused (`w3proj check` only reads).
    pub read_only: bool,
    /// The one program `tool_run` may start: the game's JassHelper, for a vJASS map's script (rebuild only).
    pub jasshelper: Option<JassHelper>,
}

fn arg<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args.get(name).and_then(Value::as_str).ok_or_else(|| format!("missing argument {name}"))
}

fn opt_arg(args: &Value, name: &str) -> Option<String> {
    args.get(name).and_then(Value::as_str).map(str::to_string)
}

fn to_json(v: impl serde::Serialize) -> Result<Answer, String> {
    serde_json::to_value(v).map(Answer::Json).map_err(backend::err)
}

impl Server {
    /// A file this job may write: inside the project. The app's code writes only the project's files here; one
    /// outside it is refused rather than written where nobody asked for a change.
    fn writable(&self, path: &str) -> Result<PathBuf, String> {
        if self.read_only {
            return Err(format!("{path} wasn't written: this job only reads the project"));
        }
        let p = PathBuf::from(path);
        // A tool's own input files (tool_temp_dir: JassHelper's script and the game's common.j) go in its temp folder.
        if let Ok(tools) = w3proj::studio_temp() {
            if p.starts_with(&tools) && backend::write_lands_inside(&tools, &p).is_ok() {
                return Ok(p);
            }
        }
        backend::write_lands_inside(&self.root, &p).map_err(|e| format!("{e}: w3proj rebuild writes only the project's files"))?;
        Ok(p)
    }

    pub fn answer(&self, cmd: &str, args: &Value, body: Option<Vec<u8>>) -> Result<Answer, String> {
        let path = || arg(args, "path");
        let root = || arg(args, "root");
        match cmd {
            "project_open" => to_json(backend::open_project(path()?)?),
            "project_files" => to_json(backend::walk_project(Path::new(root()?), false)?.0),
            "project_files_partial" => {
                let (files, unreadable) = backend::walk_project(Path::new(root()?), true)?;
                to_json(serde_json::json!({ "files": files, "unreadable": unreadable }))
            }
            "project_folders" => to_json(backend::project_folders(Path::new(root()?))?),
            "path_normalize" => to_json(backend::normal_path(path()?)),
            // A split terrain's flat files are answered from map/terrain/ (backend::flatview), as the app answers them.
            "fs_stat" => to_json(backend::stat(Path::new(path()?))),
            "fs_stat_hashed" => to_json(backend::stat_hashed(Path::new(path()?))),
            "fs_exists" => to_json(backend::exists(Path::new(path()?))?),
            // Text answers go as their bytes, as the app sends them (app/src-tauri/src/commands/fs.rs).
            "fs_read_text" => Ok(Answer::Bytes(backend::read_text(Path::new(path()?))?.into_bytes())),
            "fs_read_bytes" => Ok(Answer::Bytes(backend::read_bytes(Path::new(path()?))?)),
            // The replays of a folder (w3proj replay <folder>), as the app's commands of these names answer them.
            "replay_folder_list" => to_json(w3proj::replay::folder_list(Path::new(arg(args, "folder")?))?),
            "replay_folder_read" => to_json(w3proj::replay::folder_read(Path::new(path()?))),
            "replay_map_hashes" => {
                let paths: Vec<String> = serde_json::from_value(args.get("paths").cloned().unwrap_or_default()).map_err(|e| format!("paths: {e}"))?;
                to_json(w3proj::replay::map_hashes(&paths))
            }
            // The map identities the project records, and its map's fingerprint (w3proj::project::map_sources).
            "replay_map_sources" => to_json(w3proj::project::map_sources::list(Path::new(root()?)).map_err(|e| e.to_string())?),
            "replay_map_digest" => to_json(w3proj::project::map_sources::map_digest(Path::new(root()?)).map_err(|e| e.to_string())?),
            "fs_list_tree" => to_json(backend::list_tree(Path::new(path()?))?),
            "fs_write_text" => {
                let text = arg(args, "text")?;
                to_json(backend::write_bytes(&self.writable(path()?)?, text.as_bytes())?)
            }
            "fs_write_bytes" => {
                let bytes = body.ok_or("expected a raw byte body")?;
                to_json(backend::write_bytes(&self.writable(path()?)?, &bytes)?)
            }
            "terrain_split" => {
                self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                let rects: Vec<String> = args.get("rects").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                to_json(backend::flatview::split(root()?, &rects)?)
            }
            "terrain_merge_hook" => {
                self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                let remove = args.get("remove").and_then(Value::as_bool) == Some(true);
                let me = std::env::current_exe().map_err(|e| e.to_string())?;
                to_json(backend::mergehook::run(Path::new(root()?), remove, &me.to_string_lossy())?)
            }
            "terrain_relayout" => {
                self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                let plan: Vec<String> = args.get("plan").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                if args.get("undoable").and_then(Value::as_bool) == Some(true) {
                    to_json(backend::flatview::relayout_undoable(root()?, &plan)?)
                } else {
                    to_json(backend::flatview::relayout(root()?, &plan)?)
                }
            }
            "terrain_relayout_undo" => {
                self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                let id = args.get("id").and_then(Value::as_u64).ok_or("expected id")?;
                to_json(backend::flatview::relayout_undo(root()?, id, args.get("redo").and_then(Value::as_bool) == Some(true))?)
            }
            "terrain_relayout_preview" => {
                let plan: Vec<String> = args.get("plan").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                to_json(backend::flatview::relayout_preview(root()?, &plan)?)
            }
            "terrain_split_preview" => {
                let rects: Vec<String> = args.get("rects").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                to_json(backend::flatview::split_preview(root()?, &rects)?)
            }
            "terrain_id_layout" => to_json(backend::flatview::id_layout(root()?)?),
            "terrain_check" => to_json(backend::flatview::check(root()?)?),
            // The plan only: the caller writes its files.
            "terrain_fix_ids" => to_json(backend::flatview::fix_ids(root()?, args.get("mode").and_then(Value::as_str), false, &self.formats)?),
            "terrain_fix_ranges" => to_json(backend::flatview::fix_ranges(root()?, false)?),
            "terrain_whole" => to_json(backend::flatview::whole(root()?)?),
            // The trigger tree in one call each way, as the app reads and saves it (backend::triggers).
            "triggers_read" => to_json(backend::triggers::read(root()?, &self.formats)?),
            // Check Trigger Tree, and its fixes as a plan only (the caller writes the files).
            "triggers_check" => to_json(backend::triggers::check(root()?, &self.formats)?),
            "objects_check" => to_json(backend::objectview::check(root()?)?),
            "triggers_fix" => {
                let fixes: Vec<String> = args.get("fixes").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                Ok(Answer::Json(backend::triggers::fix(root()?, &self.formats, &fixes)?))
            }
            "triggers_plan" | "triggers_write" => {
                let save: backend::triggers::Save = serde_json::from_value(args.get("save").cloned().unwrap_or(Value::Null)).map_err(|e| format!("argument save: {e}"))?;
                let create = args.get("create").and_then(Value::as_bool).unwrap_or(false);
                if cmd == "triggers_plan" {
                    Ok(Answer::Json(backend::triggers::plan_json(&backend::triggers::plan(root()?, &self.formats, &save, create)?)?))
                } else {
                    self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                    to_json(backend::triggers::write(root()?, &self.formats, &save, create)?)
                }
            }
            "codec_decode" => Ok(Answer::Bytes(backend::codec_decode(root()?, path()?, &self.formats)?.into_bytes())),
            "codec_canonicalize" => to_json(backend::codec_canonicalize(root()?, path()?, arg(args, "text")?, &self.formats)?),
            "codec_write" => {
                self.writable(&Path::new(root()?).join(path()?).to_string_lossy())?;
                to_json(backend::codec_write(root()?, path()?, arg(args, "text")?, &self.formats)?)
            }
            "derived_base" => to_json(backend::derived_base(root()?, &self.formats)?),
            "derived_base_terrain" => Ok(Answer::Bytes(backend::derived_base_terrain(root()?)?)),
            "derived_sources" => to_json(w3proj::derived::sources_open(Path::new(root()?)).map_err(backend::err)?),
            "terrain_open_state" => to_json(backend::flatview::open_state(root()?)?),
            "terrain_reach_doodads" => {
                let reach = args.get("reach").and_then(Value::as_f64).ok_or("missing argument reach")?;
                to_json(backend::flatview::reach_doodads(root()?, reach)?)
            }
            "terrain_set_open" => {
                self.writable(&Path::new(root()?).join("build").to_string_lossy())?;
                let names: Vec<String> = args.get("names").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                to_json(backend::flatview::set_open(root()?, &names)?)
            }
            // The CLI records what the files follow itself, once the job is done and only if all of them do (rebuild::run).
            "derived_record" => Ok(Answer::Json(Value::Null)),
            // The generated map script's record is the generator's, as in the app (map-script/index.ts).
            "script_state" => to_json(backend::script::state(root()?)?),
            "script_sources" => to_json(backend::script::sources(root()?)?),
            // What a pack would write, file by file (`w3proj size`, the app's Size Report).
            "pack_sizes" => {
                let flag = |k: &str| args.get(k).and_then(Value::as_bool) == Some(true);
                to_json(backend::pack_sizes(root()?, &self.formats, flag("attributes"), flag("listLocaleTables"))?)
            }
            "script_record" => {
                self.writable(&Path::new(root()?).join("build").to_string_lossy())?;
                let sources: std::collections::BTreeMap<String, String> = serde_json::from_value(args.get("sources").cloned().unwrap_or(Value::Null)).map_err(|e| format!("argument sources: {e}"))?;
                to_json(backend::script::record(root()?, &sources)?)
            }
            "script_set_mode" => {
                self.writable(&Path::new(root()?).join("map").to_string_lossy())?;
                to_json(backend::script::set_mode(root()?, arg(args, "mode")?)?)
            }
            // Whether the user trusts the project (the app: its trusted-folders.json): `--trust` says so here. A project's
            // own extensions never run in this host.
            "workspace_trust" => Ok(Answer::Json(json!({ "trusted": self.jasshelper.as_ref().is_some_and(|j| j.trusted), "extensions": false }))),
            // A script compiler's run (JassHelper for vJASS maps): the same code the app's tool_run runs. Only for the jobs
            // that write (`check` and serve-backend's read-only mode run no programs).
            "tool_temp_dir" => {
                if self.read_only {
                    return Err("this job only reads the project: no tool is run".into());
                }
                to_json(backend::tools::temp_dir()?)
            }
            "tool_temp_remove" => {
                if self.read_only {
                    return Err("this job only reads the project: no tool is run".into());
                }
                to_json(backend::tools::temp_remove(path()?)?)
            }
            "tool_run" => {
                if self.read_only {
                    return Err("this job only reads the project: no tool is run".into());
                }
                let exe = arg(args, "exe")?;
                if self.jasshelper.as_ref().map(|j| j.exe.as_path()) != Some(Path::new(exe)) {
                    return Err(format!("w3proj runs no program but the game's JassHelper (for a vJASS map's script): {exe} wasn't started"));
                }
                let list: Vec<String> = args.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                let guard: Option<backend::toolrun::Guard> = match args.get("guard") {
                    None | Some(Value::Null) => None,
                    Some(g) => Some(serde_json::from_value(g.clone()).map_err(|e| format!("argument guard: {e}"))?),
                };
                to_json(backend::tools::run(exe, list, arg(args, "cwd")?, guard.as_ref())?)
            }
            "game_read" => {
                let g = self.game.get(arg(args, "install")?)?;
                Ok(Answer::Bytes(backend::game_read(&g, path()?, arg(args, "modeName")?, &opt_arg(args, "tileset"))?))
            }
            "game_resolve" => {
                let g = self.game.get(arg(args, "install")?)?;
                to_json(backend::game_resolve(&g, path()?, arg(args, "modeName")?, &opt_arg(args, "tileset"))?)
            }
            "game_list" => to_json(backend::game_list(&*self.game.get(arg(args, "install")?)?)),
            "game_info" => to_json(backend::game_info(&*self.game.get(arg(args, "install")?)?)),
            "game_resolve_many" => {
                let g = self.game.get(arg(args, "install")?)?;
                let paths = args.get("paths").and_then(Value::as_array).ok_or("missing argument paths")?;
                let (mode, tileset) = (arg(args, "modeName")?, opt_arg(args, "tileset"));
                let out = paths
                    .iter()
                    .map(|p| backend::game_resolve(&g, p.as_str().unwrap_or(""), mode, &tileset))
                    .collect::<Result<Vec<_>, _>>()?;
                to_json(out)
            }
            _ => Err(format!("w3proj rebuild has no backend command {cmd:?}: it needs the app")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn server(root: &Path) -> Server {
        Server { root: root.to_path_buf(), formats: Vec::new(), game: backend::GameCache::default(), read_only: false, jasshelper: None }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-rebuild-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("map")).unwrap();
        dir
    }

    /// The frames of ipc.ts: a JSON line, a raw body after it when it says `len`; answers in the same form.
    #[test]
    fn frames_with_and_without_a_body_are_answered_and_the_report_ends_it() {
        let dir = scratch("frames");
        let file = dir.join("map").join("a.bin");
        let p = file.to_string_lossy().into_owned();
        let mut input = Vec::new();
        input.extend(format!("{}\n", json!({ "id": 1, "cmd": "fs_write_bytes", "args": { "path": p }, "len": 3 })).as_bytes());
        input.extend([0u8, 10, 255]);
        input.extend(format!("{}\n", json!({ "id": 2, "cmd": "fs_read_bytes", "args": { "path": p } })).as_bytes());
        input.extend(format!("{}\n", json!({ "id": 3, "cmd": "no_such_command", "args": {} })).as_bytes());
        input.extend(format!("{}\n", json!({ "done": { "parts": [] } })).as_bytes());
        let mut out = Vec::new();
        let report = serve(&read_frames(std::io::Cursor::new(input)), &mut out, &server(&dir), Duration::from_secs(10)).unwrap();
        assert_eq!(report, Some(json!({ "parts": [] })));
        assert_eq!(std::fs::read(&file).unwrap(), [0, 10, 255]);
        // Answer 1: the stamp; answer 2: the bytes after a line with their length; answer 3: an error.
        let mut r = &out[..];
        let next_line = |r: &mut &[u8]| {
            let mut l = Vec::new();
            r.read_until(b'\n', &mut l).unwrap();
            serde_json::from_slice::<Value>(&l).unwrap()
        };
        let one = next_line(&mut r);
        assert_eq!((one["id"].clone(), one["ok"]["size"].clone()), (json!(1), json!(3)));
        let two = next_line(&mut r);
        assert_eq!((two["id"].clone(), two["len"].clone()), (json!(2), json!(3)));
        let mut bytes = [0u8; 3];
        r.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, [0, 10, 255]);
        let three = next_line(&mut r);
        assert_eq!(three["id"], 3);
        assert!(three["err"].as_str().unwrap().contains("no_such_command"), "{three}");
        assert!(r.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Text answers (a file's text, a decoded file's JSON) go as their bytes, as the app sends them (commands/fs.rs,
    /// commands/codecs.rs): not as a JSON string the host would parse before parsing the JSON inside.
    #[test]
    fn text_answers_go_as_bytes() {
        let dir = scratch("text-bytes");
        let s = server(&dir);
        let text = "a \"quoted\" é\n";
        let p = dir.join("map").join("a.txt");
        std::fs::write(&p, text).unwrap();
        let Ok(Answer::Bytes(b)) = s.answer("fs_read_text", &json!({ "path": p.to_string_lossy() }), None) else { panic!("fs_read_text: not bytes") };
        assert_eq!(b, text.as_bytes());
        // Regions: format 5, none.
        std::fs::write(dir.join("map").join("war3map.w3r"), [5u8, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        let args = json!({ "root": dir.to_string_lossy(), "path": "map/war3map.w3r" });
        let Ok(Answer::Bytes(b)) = s.answer("codec_decode", &args, None) else { panic!("codec_decode: not bytes") };
        let doc: Value = serde_json::from_slice(&b).unwrap();
        assert!(doc.is_object(), "{doc}");
        // A file that isn't UTF-8 is still refused as such.
        std::fs::write(&p, [0xffu8, 0xfe]).unwrap();
        assert!(s.answer("fs_read_text", &json!({ "path": p.to_string_lossy() }), None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_outside_the_project_are_refused() {
        let dir = scratch("outside");
        let s = server(&dir);
        let outside = std::env::temp_dir().join(format!("w3proj-rebuild-outside-{}.txt", std::process::id()));
        let e = s.answer("fs_write_text", &json!({ "path": outside.to_string_lossy(), "text": "x" }), None).err().unwrap();
        assert!(e.contains("outside the project"), "{e}");
        assert!(!outside.exists());
        let sneaky = dir.join("map").join("..").join("..").join("x.txt");
        assert!(s.answer("fs_write_text", &json!({ "path": sneaky.to_string_lossy(), "text": "x" }), None).is_err());
        let inside = dir.join("map").join("ok.txt");
        assert!(s.answer("fs_write_text", &json!({ "path": inside.to_string_lossy(), "text": "x" }), None).is_ok());
        assert_eq!(std::fs::read_to_string(&inside).unwrap(), "x");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Only a script whose hash is the record's counts as Studio's; none, another, or no record: not.
    #[test]
    fn a_script_is_studios_only_when_the_record_has_its_hash() {
        let dir = scratch("stamp");
        std::fs::write(dir.join("map/war3map.j"), "function main takes nothing returns nothing\nendfunction\n").unwrap();
        assert_eq!(script_is_studios(&dir), Ok(false), "no record");
        std::fs::create_dir_all(dir.join("build")).unwrap();
        let hash = script_hash(&std::fs::read_to_string(dir.join("map/war3map.j")).unwrap());
        std::fs::write(dir.join(SCRIPT_STAMP), format!("{hash}\n")).unwrap();
        assert_eq!(script_is_studios(&dir), Ok(true));
        std::fs::write(dir.join("map/war3map.j"), "// edited\n").unwrap();
        assert_eq!(script_is_studios(&dir), Ok(false), "edited since");
        std::fs::remove_file(dir.join("map/war3map.j")).unwrap();
        assert_eq!(script_is_studios(&dir), Ok(false), "no script");
        // A script holding a name from a table in CP949 ("한국", not UTF-8), stamped by the app with the hash of its
        // lossless text (readScriptFile), is Studio's; other bytes are not.
        let korean = [b"// ".as_slice(), &[0xc7, 0xd1, 0xb1, 0xb9], b"\r\nfunction main takes nothing returns nothing\r\nendfunction\r\n"].concat();
        std::fs::write(dir.join("map/war3map.j"), &korean).unwrap();
        std::fs::write(dir.join(SCRIPT_STAMP), format!("{}\n", script_hash(&w3proj::lossless::decode(&korean)))).unwrap();
        assert_eq!(script_is_studios(&dir), Ok(true), "a script in a code page");
        std::fs::write(dir.join("map/war3map.j"), [0xffu8, 0xfe]).unwrap();
        assert_eq!(script_is_studios(&dir), Ok(false), "other bytes");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A pipe that ends before the report is told apart from a report (Node died).
    #[test]
    fn backup_names_carry_the_utc_time() {
        let at = |s: u64| utc_stamp(std::time::UNIX_EPOCH + Duration::from_secs(s));
        assert_eq!(at(0), "19700101-000000");
        assert_eq!(at(951_782_400), "20000229-000000", "a leap day");
        assert_eq!(at(1_700_000_000), "20231114-221320");
        assert_eq!(at(4_102_444_799), "20991231-235959");
    }

    #[test]
    fn a_pipe_that_ends_without_a_report_is_none() {
        let dir = scratch("eof");
        let mut out = Vec::new();
        assert_eq!(serve(&read_frames(std::io::Cursor::new(Vec::new())), &mut out, &server(&dir), Duration::from_secs(10)).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The host's end of the pipe, closed: every write is a broken pipe (the host exited).
    struct Closed;
    impl Write for Closed {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
    }

    /// A host that sent a command it didn't wait for (an extension's read started without an await) and then its
    /// report, and exited: the answer can't be written, the report is still the job's (21_Drops_Waygates_Random and
    /// 26_Sounds failed with "Broken pipe" here).
    #[test]
    fn a_report_after_a_command_the_exited_host_didnt_wait_for_counts() {
        let dir = scratch("closed");
        let p = dir.join("map").join("war3map.j");
        std::fs::write(&p, "x").unwrap();
        let mut input = Vec::new();
        input.extend(format!("{}\n", json!({ "id": 1, "cmd": "fs_read_text", "args": { "path": p.to_string_lossy() } })).as_bytes());
        input.extend(format!("{}\n", json!({ "done": { "parts": [] } })).as_bytes());
        let report = serve(&read_frames(std::io::Cursor::new(input)), &mut Closed, &server(&dir), Duration::from_secs(10)).unwrap();
        assert_eq!(report, Some(json!({ "parts": [] })));
        // Control: without a report, the closed pipe ends in None (the host died), not in a report.
        let input = format!("{}\n", json!({ "id": 1, "cmd": "fs_read_text", "args": { "path": p.to_string_lossy() } }));
        assert_eq!(serve(&read_frames(std::io::Cursor::new(input.into_bytes())), &mut Closed, &server(&dir), Duration::from_secs(10)).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A host that sends nothing (stuck on a promise that never settles, or in a loop) stops the job after the
    /// idle limit instead of holding it for good.
    #[test]
    fn a_host_that_sends_nothing_is_stopped() {
        let dir = scratch("idle");
        let (_tx, rx) = mpsc::channel::<Result<Option<Frame>>>();
        let started = std::time::Instant::now();
        let e = serve(&rx, &mut Vec::new(), &server(&dir), Duration::from_millis(200)).unwrap_err();
        assert!(e.to_string().contains("sent nothing"), "{e}");
        // 200 ms idle limit; the bound only catches a hang, and a loaded machine needs room.
        assert!(started.elapsed() < Duration::from_secs(60));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The bundle of an installed app is found beside the program and in Tauri's resource folder (Linux packages:
    /// usr/bin and usr/lib/<app>/), whatever the app's folder there is called.
    #[test]
    fn the_shipped_bundle_is_found_beside_the_program_and_in_the_resources() {
        let dir = scratch("places");
        let bin = dir.join("usr").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(dir.join("usr/lib/Some App")).unwrap();
        std::fs::write(dir.join("usr/lib/Some App").join(BUNDLE), "").unwrap();
        let found: Vec<_> = bundle_places(&bin).into_iter().filter(|p| p.is_file()).collect();
        assert_eq!(found.len(), 1, "{found:?}");
        std::fs::write(bin.join(BUNDLE), "").unwrap();
        assert_eq!(bundle_places(&bin).into_iter().find(|p| p.is_file()), Some(bin.join(BUNDLE)), "beside the program wins");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A link inside the project to a file or folder outside it doesn't let a write land outside.
    #[cfg(unix)]
    #[test]
    fn writes_through_links_out_of_the_project_are_refused() {
        let dir = scratch("links");
        let away = std::env::temp_dir().join(format!("w3proj-rebuild-away-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&away);
        std::fs::create_dir_all(&away).unwrap();
        std::fs::write(away.join("victim.shd"), "keep").unwrap();
        std::os::unix::fs::symlink(away.join("victim.shd"), dir.join("map/war3map.shd")).unwrap();
        std::os::unix::fs::symlink(&away, dir.join("linked")).unwrap();
        std::os::unix::fs::symlink(away.join("missing.txt"), dir.join("map/dangling.txt")).unwrap();
        let s = server(&dir);
        for p in [dir.join("map/war3map.shd"), dir.join("linked/new.txt"), dir.join("linked/deeper/new.txt"), dir.join("map/dangling.txt")] {
            let e = s.answer("fs_write_text", &json!({ "path": p.to_string_lossy(), "text": "x" }), None).err();
            assert!(e.as_deref().is_some_and(|e| e.contains("outside the project")), "{} was written: {e:?}", p.display());
        }
        assert_eq!(std::fs::read_to_string(away.join("victim.shd")).unwrap(), "keep");
        assert!(!away.join("new.txt").exists() && !away.join("deeper").exists() && !away.join("missing.txt").exists());
        // Control: a new file in a new folder inside the project is written.
        let fresh = dir.join(".w3proj/new/ok.txt");
        assert!(s.answer("fs_write_text", &json!({ "path": fresh.to_string_lossy(), "text": "x" }), None).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&away);
    }
}
