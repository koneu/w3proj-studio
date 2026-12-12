//! `w3proj` — unpack Warcraft III maps into git-friendly projects and pack
//! them back.

mod mcp;
mod slk;

/// `println!`/`print!` that end the command quietly when the reader has gone away
/// (`w3proj ... | head`) instead of panicking. Any other write error is reported.
macro_rules! println {
    ($($arg:tt)*) => { $crate::out(format_args!("{}\n", format_args!($($arg)*))) };
}
macro_rules! print {
    ($($arg:tt)*) => { $crate::out(format_args!($($arg)*)) };
}

// After the macros: its reports end quietly on a closed pipe too.
mod rebuild;
mod check;
mod release;
mod diff_images;
mod fairness;
mod size;
mod gamedata;
mod seams;
mod mergefile;
mod mergehook;
mod triggers;
mod replay;

/// Set once the reader of stdout has closed the pipe: the output is dropped from then on, but the
/// command still finishes its work (writes, exit code) as if nothing happened.
static PIPE_CLOSED: AtomicBool = AtomicBool::new(false);

fn out(args: std::fmt::Arguments) {
    use std::io::Write;
    if PIPE_CLOSED.load(Ordering::Relaxed) {
        return;
    }
    if let Err(e) = std::io::stdout().write_fmt(args) {
        if e.kind() == std::io::ErrorKind::BrokenPipe {
            PIPE_CLOSED.store(true, Ordering::Relaxed);
            return;
        }
        eprintln!("error: writing to stdout: {e}");
        std::process::exit(EXIT_ERROR.into());
    }
}

/// Writes raw bytes to stdout. A closed pipe is not an error; any other failure is.
fn write_stdout(bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    if PIPE_CLOSED.load(Ordering::Relaxed) {
        return Ok(());
    }
    let mut so = std::io::stdout();
    match so.write_all(bytes).and_then(|()| so.flush()) {
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => {
            PIPE_CLOSED.store(true, Ordering::Relaxed);
            Ok(())
        }
        r => Ok(r?),
    }
}

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use w3proj::{Registry, UnpackOptions};

const DEFAULT_INSTALL: &str = r"C:\Program Files (x86)\Warcraft III";

/// The installed game's data, opened when first needed (None: "none", or it can't be opened).
type LazyGame = Arc<dyn Fn() -> Option<Arc<casc::GameData>> + Send + Sync>;

fn lazy_game(install: &str) -> Option<LazyGame> {
    if install.eq_ignore_ascii_case("none") {
        return None;
    }
    let install = PathBuf::from(install);
    let game = OnceLock::new();
    Some(Arc::new(move || {
        game.get_or_init(|| match casc::GameData::open(&install) {
            Ok(g) => Some(Arc::new(g)),
            Err(e) => {
                eprintln!("note: game data not used ({e})");
                None
            }
        })
        .clone()
    }))
}

/// The installed game's file names, read when first needed.
fn game_names(game: &Option<LazyGame>) -> Option<w3proj::project::NameSource> {
    let game = game.clone()?;
    let names = OnceLock::new();
    Some(Arc::new(move || {
        names
            .get_or_init(|| game().map(|g| w3proj::names::from_game_paths(g.all_paths())).unwrap_or_default())
            .clone()
    }))
}

/// Lets `codecs` read GUI triggers with the game's TriggerData.txt.
/// Map name → (file → codec id or "raw").
type Baseline = BTreeMap<String, BTreeMap<String, String>>;

const BASELINE_HEADER: &str = "# w3proj verify --baseline: map, file, codec that reads it (\"raw\": a codec claims it but fell back)\n";

fn read_baseline(path: &std::path::Path) -> Result<Baseline> {
    let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut base = Baseline::new();
    for line in text.lines().filter(|l| !l.is_empty() && !l.starts_with('#')) {
        let mut cols = line.split('\t');
        let (Some(map), Some(file), Some(codec)) = (cols.next(), cols.next(), cols.next()) else {
            anyhow::bail!("{}: expected map, file and codec separated by tabs: {line}", path.display());
        };
        base.entry(map.to_string()).or_default().insert(file.to_string(), codec.to_string());
    }
    Ok(base)
}

fn write_baseline(path: &std::path::Path, base: &Baseline) -> Result<()> {
    let mut out = String::from(BASELINE_HEADER);
    for (map, files) in base {
        for (file, codec) in files {
            out.push_str(&format!("{map}\t{file}\t{codec}\n"));
        }
    }
    w3proj::atomic::write(path, out.as_bytes()).with_context(|| format!("writing {}", path.display()))
}

/// What changed from the baseline, one line per file.
fn baseline_diffs(before: &BTreeMap<String, String>, now: &BTreeMap<String, String>) -> Vec<String> {
    let mut out = Vec::new();
    for (file, old) in before {
        match now.get(file) {
            Some(new) if new == old => {}
            Some(new) => out.push(format!("{file}: {old} → {new}")),
            None => out.push(format!("{file}: {old} → no codec claims it")),
        }
    }
    for (file, new) in now.iter().filter(|(f, _)| !before.contains_key(*f)) {
        out.push(format!("{file}: not in the baseline → {new}"));
    }
    out
}

/// Whether a file is a project's output written with Windows separators on Linux, where a backslash is part
/// of the name: `<project>\build\checkpoints\….w3x` next to the project folder `<project>`.
fn is_misnamed_project_output(path: &std::path::Path) -> bool {
    let Some(dir) = path.parent() else { return false };
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match name.split_once('\\') {
        Some((first, _)) if !first.is_empty() => dir.join(first).join(w3proj::project::MANIFEST).is_file(),
        _ => false,
    }
}

/// Maps given directly, plus the maps and campaigns found in given folders (sorted), each with
/// its baseline key: the path below the given folder (`/`-separated), or the file name. Projects
/// found below a given folder (folders holding `w3proj.toml`) are left out, with their outputs
/// under other names (`is_misnamed_project_output`): their `build/` maps and checkpoints are made
/// by packing, not maps of their own. Any folder named `build` below a given folder is left out too (the
/// user's rebuilt maps would make the baseline stale). A folder given directly is searched, even one named `build`.
fn expand_maps(args: &[PathBuf]) -> Result<Vec<(PathBuf, String)>> {
    fn walk(dir: &std::path::Path, out: &mut Vec<PathBuf>, top: bool) -> Result<()> {
        if !top && dir.join(w3proj::project::MANIFEST).is_file() {
            return Ok(());
        }
        let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
            .with_context(|| format!("reading {}", dir.display()))?
            .map(|e| e.map(|e| e.path()))
            .collect::<std::io::Result<_>>()?;
        entries.sort();
        for p in entries {
            if p.is_dir() {
                // A folder named `build` holds what packing wrote (the user's rebuilt maps), not maps of the corpus.
                if p.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("build")) {
                    continue;
                }
                walk(&p, out, false)?;
            } else if p.extension().and_then(|e| e.to_str()).is_some_and(|e| ["w3x", "w3m", "w3n"].contains(&e.to_ascii_lowercase().as_str()))
                && !is_misnamed_project_output(&p)
            {
                out.push(p);
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    for a in args {
        if a.is_dir() {
            let mut found = Vec::new();
            walk(a, &mut found, true)?;
            if found.is_empty() && a.join(w3proj::project::MANIFEST).is_file() {
                anyhow::bail!(
                    "{} is a project folder with no packed map in it: verify checks packed maps (.w3x/.w3m/.w3n). Pack it first (`w3proj pack`) and verify the result",
                    a.display()
                );
            }
            out.extend(found.into_iter().map(|p| {
                let rel = p.strip_prefix(a).unwrap_or(&p);
                let key = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
                (p, key)
            }));
        } else {
            out.push((a.clone(), a.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
        }
    }
    Ok(out)
}

/// File bytes of maps being checked at once (W3PROJ_VERIFY_MEMORY_MB overrides). Checking a map
/// takes about 4.5 times its size in memory (a 1 GB campaign peaked at 4.3 GB), and campaigns are
/// 1-2 GB, so only so much runs together; a map above it runs alone. The default lets the two
/// biggest campaigns of the corpus run side by side (about 12 GB) and nothing more.
fn in_flight_bytes() -> u64 {
    std::env::var("W3PROJ_VERIFY_MEMORY_MB").ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(3072) << 20
}

/// Threads for `verify`: the cores, or W3PROJ_VERIFY_JOBS (1 checks one map after the other).
fn verify_threads() -> usize {
    std::env::var("W3PROJ_VERIFY_JOBS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()))
}

/// Gives back a map's share of the memory budget, also when its check panics.
struct Share<'a> {
    state: &'a Mutex<(Vec<usize>, u64)>,
    freed: &'a Condvar,
    bytes: u64,
}

impl Drop for Share<'_> {
    fn drop(&mut self) {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).1 -= self.bytes;
        self.freed.notify_all();
    }
}

/// Runs `work` on every path on several threads, biggest files first and within the memory
/// budget, and hands the results to `each` on this thread in the order of `paths`.
fn in_order<R: Send>(paths: &[&std::path::Path], work: impl Fn(&std::path::Path) -> R + Sync, mut each: impl FnMut(usize, R)) {
    let threads = verify_threads().min(paths.len());
    if threads <= 1 {
        for (i, p) in paths.iter().enumerate() {
            each(i, work(p));
        }
        return;
    }
    let budget = in_flight_bytes();
    let sizes: Vec<u64> = paths.iter().map(|p| std::fs::metadata(p).map_or(0, |m| m.len())).collect();
    let mut queue: Vec<usize> = (0..paths.len()).collect();
    queue.sort_by_key(|&i| std::cmp::Reverse(sizes[i]));
    let state = Mutex::new((queue, 0u64));
    let freed = Condvar::new();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|s| {
        for _ in 0..threads {
            let (tx, state, freed, sizes, work, budget) = (tx.clone(), &state, &freed, &sizes, &work, budget);
            s.spawn(move || loop {
                let (i, _share) = {
                    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
                    loop {
                        if st.0.is_empty() {
                            return;
                        }
                        let in_flight = st.1;
                        // Nothing in flight: whatever comes next fits, however big.
                        if let Some(at) = st.0.iter().position(|&i| in_flight == 0 || in_flight + sizes[i] <= budget) {
                            let i = st.0.remove(at);
                            st.1 += sizes[i];
                            break (i, Share { state, freed, bytes: sizes[i] });
                        }
                        st = freed.wait(st).unwrap_or_else(|e| e.into_inner());
                    }
                };
                if tx.send((i, work(paths[i]))).is_err() {
                    return;
                }
            });
        }
        drop(tx);
        let mut ready = BTreeMap::new();
        let mut next = 0;
        // A closed channel before all results: a worker panicked, and the scope reports it.
        while next < paths.len() {
            let Ok((i, r)) = rx.recv() else { break };
            ready.insert(i, r);
            while let Some(r) = ready.remove(&next) {
                each(next, r);
                next += 1;
            }
        }
    });
}

/// A `--trigger-data` file that can't be read is an error, before any work starts.
fn check_trigger_data(file: &Option<PathBuf>) -> Result<()> {
    if let Some(file) = file {
        std::fs::read(file).with_context(|| format!("--trigger-data {}: can't read the file", file.display()))?;
    }
    Ok(())
}

/// Refuses a files project (`[project] kind = "files"`) for what needs a map (`what`: "pack", "check", "rebuild"), saying
/// so. A folder with no manifest, or one that can't be read, goes on: the command says what is wrong with it.
pub(crate) fn needs_map(project: &std::path::Path, what: &str) -> Result<()> {
    let root = backend::project_root(&project.to_string_lossy());
    if let Ok(manifest) = w3proj::project::Manifest::load(&root) {
        manifest.require_map(&root, what)?;
    }
    Ok(())
}

/// A project and its chapter maps (`maps/<folder>/` with a manifest), as a pack takes them: (place in the pack, folder).
fn packed_projects(project: &std::path::Path) -> Vec<(String, PathBuf)> {
    let mut projects = vec![(String::new(), project.to_path_buf())];
    let maps = project.join(w3proj::project::MAPS_DIR);
    if let Ok(entries) = std::fs::read_dir(&maps) {
        let mut chapters: Vec<_> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().join(w3proj::project::MANIFEST).is_file())
            .map(|e| (format!("{}/{}/", w3proj::project::MAPS_DIR, e.file_name().to_string_lossy()), e.path()))
            .collect();
        chapters.sort();
        projects.extend(chapters);
    }
    projects
}

/// Pathing, shadows and the minimap that no longer follow the terrain and doodads (`w3proj::derived`) stop a pack, in the
/// project and its chapter maps: the app makes them again a moment after an edit, this program can't. `force_stale`:
/// stale ones go in as they are (not the check of a split project's missing ones). `terrain_only`
/// (`--allow-terrain-only-derived`): stale ones of a split project go in as they are, said; missing ones are never left
/// out (`check_split_derived`).
/// Without the game, a split project's that would stop it are made first from the game's facts the project recorded
/// (`rebuild::derived_for_pack`).
fn check_derived(project: &std::path::Path, force_stale: bool, terrain_only: bool, game: &str, formats: &[PathBuf]) -> Result<()> {
    use w3proj::derived::{check, Freshness, DERIVED, STAMP_FILE};
    // A project from before the local files were in build/: moved there first, so they are found.
    for path in w3proj::derived::move_local(project).with_context(|| format!("moving the local files of {} into build/", project.display()))? {
        println!("moved      {path} (generated and local files are in build/ now)");
    }
    let projects = packed_projects(project);
    let again = "`w3proj rebuild` makes them again (W3Proj Studio does a few seconds after an edit made there and on every \
                 terrain save), then pack again; --force-stale packs them as they are";
    for (at, dir) in projects {
        if w3proj::derived::uses_store(&dir).with_context(|| format!("checking {}", dir.display()))? {
            check_split_derived(&at, &dir, force_stale, terrain_only, game, formats)?;
            continue;
        }
        if force_stale {
            continue;
        }
        match check(&dir).with_context(|| format!("checking {}", dir.display()))? {
            Freshness::Fresh | Freshness::Unknown => {}
            Freshness::Stale(files) => {
                let files = files.iter().map(|f| format!("{at}map/{f}")).collect::<Vec<_>>().join(", ");
                anyhow::bail!("{files} changed since {DERIVED} were made from them: {again}");
            }
            Freshness::Unreadable(why) => {
                anyhow::bail!("{at}{why}, so it can't be told whether {DERIVED} follow the terrain and doodads: {again} (that writes {at}{STAMP_FILE} anew)");
            }
            // Only a split project records closed subterrains; a flat one with such a record (merged since) is stale.
            Freshness::Partial(n) => anyhow::bail!("{DERIVED}: {}; {again}", Freshness::partial_text(n)),
        }
    }
    Ok(())
}

/// `check_derived` for a project whose terrain is split (map/terrain/): its derived files are in the store
/// (build/derived/, not in git) and go into the map only when the record says they follow the sources. Missing or
/// not known to follow (stale, no record, a record that can't be read): the pack stops, saying which and why, unless
/// `terrain_only`, which packs stale ones as they are and says so. What would stop it is made first where it can be
/// (`rebuild::derived_for_pack`); a minimap that can't be made goes in blank (`derived::fill_blank_minimap`). Missing
/// ones are never left out, whatever the flags: the game crashes when a map without them is selected (play checklist 02,
/// 2026-12-05). `force_stale` lets stale ones go in, never missing ones.
fn check_split_derived(at: &str, dir: &std::path::Path, force_stale: bool, terrain_only: bool, game: &str, formats: &[PathBuf]) -> Result<()> {
    use w3proj::derived::{check, missing, Freshness, STAMP_FILE};
    // A project split before the store existed: its derived files in map/ go there first.
    for path in w3proj::terrain_layout::migrate_split(dir).with_context(|| format!("moving the derived files and pathing overrides of {} out of git", dir.display()))? {
        println!("moved      {at}{path} (a split terrain keeps derived files in build/derived/ and pathing overrides in map/terrain/*/pathing.txt)");
    }
    let store = format!("{at}build/derived/");
    let missing = missing(dir)?;
    let stale = match check(dir).with_context(|| format!("checking {}", dir.display()))? {
        Freshness::Fresh => None,
        Freshness::Stale(files) => Some(format!("{} changed since they were made", files.iter().map(|f| format!("{at}map/{f}")).collect::<Vec<_>>().join(", "))),
        Freshness::Unknown => Some(format!("there is no {at}{STAMP_FILE} saying what they were made from")),
        Freshness::Unreadable(why) => Some(format!("{at}{why}")),
        Freshness::Partial(n) => Some(Freshness::partial_text(n)),
    };
    let fix = "open the project in W3Proj Studio and save the terrain, or run `w3proj rebuild` (both need the game's data, and \
               record what pathing and shadows need of it in .w3proj/derived-inputs.json for a clone without the game), \
               then pack again (a map without them crashes the game, so missing ones are never left out)";
    if terrain_only {
        if let Some(why) = &stale {
            eprintln!("warning: --allow-terrain-only-derived: the derived files in {store} go into the map as they are, though {why}");
        }
        if missing.is_empty() {
            return Ok(());
        }
    }
    // On a machine without the game (a fresh clone, CI), what would stop the pack is made first: pathing and shadows from
    // the game's facts the project recorded; the minimap then goes in as the store has it, or blank. With the game the
    // pack refuses as before (`w3proj rebuild` makes them all).
    let mut tried = String::new();
    if !missing.is_empty() || (stale.is_some() && !force_stale && !terrain_only) {
        match rebuild::derived_for_pack(dir, at, game, formats) {
            Ok(made) => {
                if !made.contains(&"minimap") {
                    let without = "the minimap is drawn from the game's terrain textures, which aren't recorded";
                    let blank = w3proj::derived::fill_blank_minimap(dir)?;
                    if blank.is_empty() {
                        eprintln!("warning: {at}the minimap (war3mapMap.blp, war3map.mmp) goes into the map as {store} has it ({without}): it may not show the terrain as it is now");
                    } else {
                        eprintln!(
                            "warning: {} written blank into {store} and packed so ({without}; a map without them crashes the game): \
                             the packed minimap is black until W3Proj Studio or `w3proj rebuild` makes it with the game",
                            blank.join(", ")
                        );
                    }
                }
                return Ok(());
            }
            Err(why) => tried = format!(" (they couldn't be made here: {why})"),
        }
    }
    if !missing.is_empty() {
        anyhow::bail!(
            "{} {} missing in {store} (the terrain is split, so its derived files aren't in git and are made by W3Proj Studio){tried}: {fix}",
            missing.join(", "),
            if missing.len() == 1 { "is" } else { "are" }
        );
    }
    if let (Some(why), false) = (&stale, force_stale) {
        anyhow::bail!("the derived files in {store} may not follow the terrain: {why}{tried}. {fix}; --force-stale packs them as they are");
    }
    Ok(())
}

/// A generated map script (map/triggers/triggers.json "script": "generated", `w3proj::trigger_layout`) isn't in git: it is in
/// build/derived/, made by W3Proj Studio's generator (this program can't make it), and goes into the map only when the
/// record says it follows its sources (the triggers, objects, regions, … `w3proj::derived::check_script`). Missing: the pack
/// stops, whatever the flags (a map without a script is never packed). Not known to follow (changed sources, no record, a
/// record that can't be read): it stops unless `allow_stale` (`--allow-stale-script`), which packs it as it is and says so.
fn check_script(project: &std::path::Path, allow_stale: bool) -> Result<()> {
    use w3proj::derived::{check_script, read_script_store, Freshness, STAMP_FILE};
    let fix = "open the project in W3Proj Studio and save, or make it again headless (`w3proj rebuild --only script`), then pack again";
    for (at, dir) in packed_projects(project) {
        let mode = w3proj::trigger_layout::script_mode_on_disk(&dir.join(w3proj::project::MAP_DIR)).with_context(|| format!("checking {}", dir.display()))?;
        if mode != Some(w3proj::trigger_layout::ScriptMode::Generated) {
            continue;
        }
        let store = format!("{at}build/derived/");
        // A script left in map/ beside it: not packed until one of them goes (backend::flatview::script_of).
        if let Some(left) = backend::flatview::script_left_in_map(&dir.join(w3proj::project::MAP_DIR)).map_err(|e| anyhow::anyhow!("{e}"))? {
            anyhow::bail!("{at}map/{left}: {}", backend::flatview::left_in_map_message(&dir, &left));
        }
        if read_script_store(&dir)?.is_empty() {
            anyhow::bail!(
                "the map script is missing in {store} ({at}map/{} says it is generated, so it isn't in git): {fix}. A map without a script is never packed",
                w3proj::trigger_layout::ROOT_FILE
            );
        }
        let stale = match check_script(&dir).with_context(|| format!("checking {}", dir.display()))? {
            Freshness::Fresh => continue,
            Freshness::Stale(files) => format!("{} changed since it was made", files.iter().map(|f| format!("{at}map/{f}")).collect::<Vec<_>>().join(", ")),
            Freshness::Unknown => format!("there is no record in {at}{STAMP_FILE} of what it was made from"),
            Freshness::Unreadable(why) => format!("{at}{why}"),
            Freshness::Partial(n) => Freshness::partial_text(n),
        };
        if allow_stale {
            eprintln!("warning: --allow-stale-script: the map script in {store} goes into the map as it is, though {stale}");
        } else {
            anyhow::bail!("the map script in {store} may not follow the map: {stale}. {fix}; --allow-stale-script packs it as it is (not for a release)");
        }
    }
    Ok(())
}

/// `file`: a TriggerData.txt to use instead of the game's (the tests bring a made-up one).
fn with_trigger_data(mut codecs: Registry, game: &Option<LazyGame>, file: &Option<PathBuf>) -> Registry {
    if let Some(file) = file.clone() {
        codecs.set_trigger_data(Arc::new(move || {
            let bytes = std::fs::read(&file).ok()?;
            Some(Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes))))
        }));
    } else if let Some(game) = game.clone() {
        codecs.set_trigger_data(Arc::new(move || {
            let (_, bytes) = game()?.read(r"UI\TriggerData.txt", casc::Mode::Hd, None).ok()?;
            Some(Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes))))
        }));
    }
    codecs
}

#[derive(Parser)]
#[command(name = "w3proj", version, about)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Unpack a map into a project folder (creates or re-syncs it).
    Unpack {
        map: PathBuf,
        project: PathBuf,
        /// Write the project even if some files can't be read or named.
        #[arg(long)]
        allow_incomplete: bool,
        /// Re-syncing, delete the files under map/ and maps/ the map doesn't have (files you added
        /// there). Without it such a sync writes nothing and lists them.
        #[arg(long)]
        allow_deletes: bool,
        /// Don't write the map file's identity (its hashes, name and date) into w3proj.toml `[[replay.maps]]`. With
        /// it, two unpacks of maps with the same content give the same project; replays of the map file are then
        /// counted only once it is recorded another way.
        #[arg(long)]
        no_source_record: bool,
        /// Game install folder: its TriggerData.txt reads the triggers (war3map.wtg and war3map.wct
        /// go into map/triggers/, one file per trigger; without it they stay raw), its file names
        /// are tried when a map's names are missing (protected maps, files replacing the game's).
        /// "none" to skip both.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Read GUI triggers with this TriggerData.txt instead of the game's.
        #[arg(long, hide = true)]
        trigger_data: Option<PathBuf>,
    },
    /// Pack a project folder into a .w3x (the release step).
    ///
    /// Strings nothing refers to are left out of war3map.wts, as the World Editor's save and the
    /// app's packing drop them (the project's files stay as they are; a campaign's war3campaign.wts
    /// keeps what its chapter maps refer to too). Unless a map has "Modify ally priorities" on, its user
    /// players get the ally priorities in war3map.w3i the World Editor's save works out from their
    /// start locations. A map script W3Proj Studio wrote last is made again first (see
    /// --keep-script), so it follows them; a map with no script at all gets one written into
    /// map/ first, as the app's packing does (the game can't run a map without one).
    Pack {
        project: PathBuf,
        /// Output map; defaults to [pack].output or build/<folder>.w3x.
        #[arg(short, long)]
        output: Option<PathBuf>,
        /// Pack war3map.wts as it is, unused strings included.
        #[arg(long)]
        keep_unused_strings: bool,
        /// Write an (attributes) into the map (and its chapter maps), as the World Editor's save does: a CRC32 of
        /// each file and no time stamps, so the map has the same entries as a World Editor save and packing twice
        /// still gives the same bytes. Without it the map has one entry fewer (the game loads it either way).
        #[arg(long)]
        attributes: bool,
        /// List every language's string table (`_Locales\deDE.w3mod\war3map.wts`, a campaign's war3campaign.wts) that
        /// the import list doesn't name in the packed map's import list (flags 21), so a World Editor save keeps it (its
        /// save drops a file the list doesn't name); the project's own war3map.imp stays as it is. Off by default:
        /// Blizzard's maps don't list theirs. w3proj.toml `[pack] list_locale_tables = true` does the same.
        #[arg(long)]
        list_locale_tables: bool,
        /// Pack pathing, shadows and the minimap as they are, even when the terrain or doodads
        /// changed since they were made (the app makes them again a moment after an edit).
        #[arg(long)]
        force_stale: bool,
        /// A project whose terrain is split (map/terrain/) keeps its derived files out of git, in build/derived/,
        /// and packs only when they follow the terrain. This packs them as they are even when they don't. Missing ones
        /// are never left out (the game crashes on a map without them): they stop the pack, unless made first from the
        /// project's record without the game (pathing, shadows; the minimap then goes in blank). Not for a release.
        #[arg(long)]
        allow_terrain_only_derived: bool,
        /// A project whose terrain is split (map/terrain/) is first checked along its seams (`w3proj terrain seams`, the
        /// app's Check Terrain Seams: the terrain brushes' cliff and ramp rules where two subterrains meet, run in
        /// Node.js), and errors there stop the pack, as does a check that can't run. This packs anyway and tells them as
        /// warnings.
        #[arg(long)]
        allow_seam_issues: bool,
        /// A project whose map script is generated (map/triggers/triggers.json "script": "generated") keeps it out of
        /// git, in build/derived/, and packs only when it follows the triggers and the other files it is made from. This
        /// packs it as it is even when it doesn't (a missing script still stops the pack). Not for a release.
        #[arg(long)]
        allow_stale_script: bool,
        /// Pack the map script as the project has it (a map without one is packed without one). Without it, a script that is the one W3Proj
        /// Studio wrote last is made again from the project's files first, as `w3proj rebuild
        /// --only script` makes it (so it follows changed players, start locations and ally
        /// priorities); a script edited by hand or from the World Editor stays as it is anyway.
        #[arg(long)]
        keep_script: bool,
        /// Pack the placed objects as the project has them. Without it, with the game's data there, they are first made
        /// what the app's Pack Map makes them (the World Editor's own rules on opening a map: doodads on their grids,
        /// the scales and flags it saves, the units' facings, the destructables' flags the script goes by), written
        /// into the project.
        #[arg(long)]
        keep_objects: bool,
        /// Game install folder: its tables go into a map script made again ("none": the script
        /// isn't made again), its TriggerData.txt checks the GUI functions of map/triggers/ (one
        /// it doesn't know, or given another number of parameters, would make war3map.wtg unreadable).
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Check the GUI functions with this TriggerData.txt instead of the game's.
        #[arg(long, hide = true)]
        trigger_data: Option<PathBuf>,
    },
    /// Make a project's derived files again from its files, as W3Proj Studio makes them: pathing
    /// (war3map.wpm), shadows (war3map.shd), the minimap (war3mapMap.blp, war3map.mmp) and the map
    /// script (war3map.j / war3map.lua from the triggers).
    ///
    /// Runs the app's own code in Node.js (22 or newer; W3PROJ_NODE names another node). Without
    /// --only: pathing, shadows and the minimap when the terrain or doodads changed since they were
    /// made (then `w3proj pack` takes them again), and the script. Shadows are updated only where the terrain and doodads changed since the last
    /// record when its sources are kept (a sync from a map keeps them), else calculated in whole; --force makes them whole.
    /// A script that isn't the one Studio wrote last (edited by hand, from the World Editor with other code) is kept
    /// unless --force; a vJASS map's is compiled with the game's JassHelper. A campaign: every chapter map in one call.
    Rebuild {
        project: PathBuf,
        /// Only these parts, comma-separated: wpm, shd, minimap, script.
        #[arg(long, value_delimiter = ',')]
        only: Option<Vec<String>>,
        /// Make pathing, shadows and the minimap even when they follow the terrain and doodads, and
        /// replace a war3map.j / war3map.lua that isn't the script Studio wrote last (its code the
        /// triggers don't make is lost; the line says which file was replaced). vJASS stays kept.
        #[arg(long)]
        force: bool,
        /// Replace the map script with the one the triggers make, as the app's "Replace the script":
        /// a war3map.j / war3map.lua that isn't the script Studio wrote last is copied byte for byte
        /// to build/replaced-scripts/ first (git-ignored; the line says where). Refused for a
        /// project without triggers (map/triggers/ or war3map.wtg); a vJASS map's is compiled with
        /// the game's JassHelper, and fails when that can't run.
        #[arg(long)]
        replace_script: bool,
        /// You trust the project: JassHelper also compiles a vJASS script that makes it read files or
        /// start programs on this computer (//! import, //! external, //! loaddata). Without it such a
        /// script isn't compiled, and the line says which directive.
        #[arg(long)]
        trust: bool,
        /// Game install folder: its tables, models and textures go into the files.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Art set (sd, hd or de) instead of the project's game.graphicsMode setting (default hd, as the app).
        #[arg(long)]
        mode: Option<String>,
    },
    /// Check a project as W3Proj Studio does: the Problems view's checks, check_melee and check_path.
    ///
    /// Prints one line per report (severity, check, location, message) and how many the project's
    /// .w3proj/problems-ignore.json left out. Exits with 1 when there are errors (with
    /// --warnings-fail also on warnings). Without --only: the Problems checks, check_melee when the
    /// map's war3map.w3i has the Melee flag (--only melee runs it on any map; --melee on|off|auto and
    /// w3proj.toml's [checks] melee = "on" | "off" | "auto" force it on or off),
    /// and check_path when --path gives its points. w3proj.toml's [checks] disable = ["id", ...]
    /// switches checks off (a Problems check id, "melee/<rule>" or "melee"); a [checks.severity] table
    /// (id = "error" | "warning" | "info" | "off") sets their severity. Runs the
    /// app's own code in Node.js (22 or newer; W3PROJ_NODE names another node); writes nothing.
    Check {
        project: PathBuf,
        /// Only these, comma-separated: problems, melee (also on a map without the Melee flag), path.
        #[arg(long, value_delimiter = ',')]
        only: Option<Vec<String>>,
        /// check_path from one point to another, in world coordinates: x1,y1:x2,y2.
        #[arg(long, allow_hyphen_values = true)]
        path: Option<String>,
        /// Whether check_melee runs, whatever w3proj.toml's [checks] melee says: on (any map), off (none) or auto (maps with the Melee flag).
        #[arg(long)]
        melee: Option<String>,
        /// Collision size of the unit check_path and check_melee walk with (default 31, a Footman's, as the MCP tools).
        #[arg(long)]
        unit_size: Option<f64>,
        /// Fail (exit 1) on warnings too.
        #[arg(long)]
        warnings_fail: bool,
        /// The whole report as JSON (the Problems checks by check, check_melee's and check_path's answers as the MCP tools give them).
        #[arg(long)]
        json: bool,
        /// Game install folder: its tables, models and textures.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Art set (sd, hd or de) instead of the project's game.graphicsMode setting (default hd, as the app).
        #[arg(long)]
        mode: Option<String>,
    },
    /// The start locations side by side: walks to the mines and camps, lumber near, room to build, differences marked.
    ///
    /// One column per start, one row per measure: walking distance to the own gold mine and to the nearest expansion
    /// mine, to each creep camp (camps matched between starts by rank of distance, with their total creep level), the
    /// trees within a walk of --walk-range (default the setting terrain.fairness.walkRange, 1500), and the free buildable
    /// cells within --radius straight (terrain.fairness.radius, 900). A measure that differs between starts by more than
    /// --tolerance percent (terrain.fairness.tolerance, 15) is marked. A map with one start, no mines or no camps says so.
    /// Runs the app's own code in Node.js (22 or newer; W3PROJ_NODE names another node), as `check` does; writes nothing.
    Fairness {
        project: PathBuf,
        /// Percent a measure may differ between starts before it is marked.
        #[arg(long)]
        tolerance: Option<f64>,
        /// Lumber: trees within this walking distance of a start, world units.
        #[arg(long)]
        walk_range: Option<f64>,
        /// Room: buildable cells within this straight distance of a start, world units.
        #[arg(long)]
        radius: Option<f64>,
        /// The report as JSON.
        #[arg(long)]
        json: bool,
        /// Game install folder: its tables (unit levels, trees) and models.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
    },
    /// A map before and after as pictures: three PNGs from above, the second with the differences marked.
    ///
    /// Compares the unpacked project's map in git commit --from (default HEAD) with --to (a commit; default the working
    /// tree, the saved files) and writes before.png, after.png and diff.png into --out, the longest side --size pixels
    /// (default 1024), plus summary.json. The ground is drawn as the minimap draws it, with height shading; objects are
    /// dots. In diff.png tiles whose ground, height, cliffs or water changed are tinted (orange height, blue ground
    /// tile, red cliff, cyan water, magenta more than one) and objects are marked green (added), red (removed) and yellow
    /// (moved or changed); the colours are in summary.json and the counts are printed (--json: as JSON). The same
    /// comparison as the terrain view's Compare with Commit. Without the game folder the ground is a fixed palette.
    /// Needs a git repository with the map in the commit; runs the app's own code in Node.js, no window or GPU needed.
    DiffImages {
        project: PathBuf,
        /// The older commit (default HEAD).
        #[arg(long)]
        from: Option<String>,
        /// The newer commit (default: the working tree, what is saved on disk).
        #[arg(long)]
        to: Option<String>,
        /// Folder the pictures are written to (made when it isn't there).
        #[arg(long)]
        out: PathBuf,
        /// The pictures' longest side in pixels.
        #[arg(long, default_value_t = 1024)]
        size: u32,
        /// The summary as JSON.
        #[arg(long)]
        json: bool,
        /// Game install folder: its ground textures.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
    },
    /// What the packed map weighs, file by file, largest first, with the imports nothing refers to marked unused.
    ///
    /// One line per file (packed bytes, share of the total, archive path, `unused` or a note: "loaded by name",
    /// "replaces a game file"), then the archive's own overhead (headers and tables) and the total: the files and the
    /// overhead add up to the size of the map `w3proj pack` writes for the same options. Packs the project's files as
    /// they are on disk, in memory, and writes nothing. An import is unused when no object field, trigger, script, map
    /// info or other file names its path (case, .mdl/.mdx, .tga/.blp/.dds and the slash direction aside). Runs the
    /// app's own code in Node.js (22 or newer; W3PROJ_NODE names another node), as `check` does.
    Size {
        project: PathBuf,
        /// Sizes of a pack with an (attributes), as `pack --attributes`.
        #[arg(long)]
        attributes: bool,
        /// Sizes of a pack that lists the languages' string tables in its import list, as `pack --list-locale-tables`.
        #[arg(long)]
        list_locale_tables: bool,
        /// The whole report as JSON.
        #[arg(long)]
        json: bool,
        /// Game install folder: its files tell an import that replaces one of them ("none" to skip).
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
    },
    /// The release step as one command: the map check, the size report, then the pack.
    ///
    /// Runs everything `w3proj check` runs (the Problems checks, check_melee on a melee map) and stops with the
    /// problems, writing no map, when one has severity error (warnings and infos are shown and counted, they don't
    /// stop it). Then the size report: imports nothing refers to are listed as warnings, not a stop. Then the pack, as
    /// `w3proj pack` does it (its default options; the project's files are prepared first as `pack` does, before the
    /// check, so the check sees what is packed). Says where the packed map is and how big. Exits 1 on a refusal.
    Release {
        project: PathBuf,
        /// Output map; defaults to [pack].output or build/<folder>.w3x.
        #[arg(short, long)]
        output: Option<PathBuf>,
        /// As `pack --attributes`.
        #[arg(long)]
        attributes: bool,
        /// As `pack --list-locale-tables`.
        #[arg(long)]
        list_locale_tables: bool,
        /// Game install folder, as for `check` and `pack` ("none" to skip).
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Art set (sd, hd or de) for the checks, as `check --mode`.
        #[arg(long)]
        mode: Option<String>,
    },
    /// Check that maps survive unpack → pack unchanged (in memory), and warn about TRIGSTR
    /// references their war3map.wts lacks. A file that can't be read as a map fails.
    Verify {
        /// Maps and campaigns, or folders searched for .w3x/.w3m/.w3n files.
        maps: Vec<PathBuf>,
        /// Also compare which codec reads each file with this file (tab-separated: map, file,
        /// codec or "raw"); a codec that stops reading a file fails like a mismatch.
        #[arg(long)]
        baseline: Option<PathBuf>,
        /// Write the checked maps' codec use into the baseline (other maps' lines stay).
        #[arg(long, requires = "baseline")]
        update_baseline: bool,
        /// Only print failures, warnings and a summary.
        #[arg(short, long)]
        quiet: bool,
        /// Fail (exit 1) on warnings too (unresolved TRIGSTR references, references that can't be told).
        #[arg(long)]
        warnings_fail: bool,
        /// Game install folder: its TriggerData.txt reads the triggers (map/triggers/), its file
        /// names are tried when a map's names are missing (protected maps, files replacing the
        /// game's). "none" to skip both.
        #[arg(long, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        game: String,
        /// Read GUI triggers with this TriggerData.txt instead of the game's.
        #[arg(long, hide = true)]
        trigger_data: Option<PathBuf>,
    },
    /// List the files in a map.
    Ls { map: PathBuf },
    /// Print a project's trigger tree (map/triggers/) as JSON, as W3Proj Studio reads it: `file` (the tree, every
    /// item with an id, given in memory where the files store none), `custom` (the header and texts), `files` (each
    /// item's file). Exit 1 when the folders can't be read; `null` without them. `--check`: Check Trigger Tree instead,
    /// as W3Proj Studio's Problems view runs it (conflict markers, files that can't be read, ids or variables found
    /// twice, order.txt entries, names, …); exit 1 when it finds errors.
    Triggers {
        project: PathBuf,
        /// Check Trigger Tree: what the files of map/triggers/ get wrong, mostly after a Git merge.
        #[arg(long)]
        check: bool,
        /// With --check: repair first (comma-separated): renumber (the later of two items sharing a stored id loses
        /// it; pack gives it a free one), order (order.txt as the tree is read), collapse (the later of two alike
        /// variable definitions goes), or all.
        #[arg(long, requires = "check", value_delimiter = ',')]
        fix: Vec<String>,
        /// With --check: the report as JSON.
        #[arg(long, requires = "check")]
        json: bool,
    },
    /// Print a project's object data as JSON, as W3Proj Studio reads it: each packed file's tables (format
    /// w3proj.objects/1) under its flat name (`war3map.w3u.json`, `war3mapSkin.w3a.json`, a campaign's
    /// `war3campaign.w3u.json`), assembled from map/objects/ (one file per object), or a project's flat files as they
    /// are. Exit 1 when a file can't be read. `--check`: Check Objects instead, as W3Proj Studio's Problems view runs
    /// it (conflict markers, files that can't be read, a name or folder that doesn't fit the id, order.txt entries);
    /// exit 1 when it finds errors.
    Objects {
        project: PathBuf,
        /// Report what the files of map/objects/ get wrong.
        #[arg(long)]
        check: bool,
        /// With --check: the report as JSON.
        #[arg(long, requires = "check")]
        json: bool,
    },
    /// Set up git to merge a project's map files by entry (object data per object and field, placed objects per
    /// creation number, strings per number, triggers per trigger and variable, …) instead of by text line: writes
    /// the `merge=w3proj` lines into the project's .gitattributes and the driver (this program's `merge-file`) into
    /// the repository's own config. Commit .gitattributes; every clone runs this once for its config. --remove takes
    /// both out again.
    #[command(name = "git-setup")]
    GitSetup {
        project: PathBuf,
        #[arg(long)]
        remove: bool,
    },
    /// The merge driver git runs (`merge-file %O %A %B %P`, set up by `w3proj git-setup`): merges BASE, OURS and
    /// THEIRS of the project file PATH by entry and writes the result over OURS. A conflict (one entry changed
    /// differently on both sides, or deleted on one and changed on the other) keeps ours' entry, so the file stays
    /// valid; the driver then exits 1 and lists the open conflicts in the project's build/merge-conflicts.json, which
    /// W3Proj Studio's Problems view and `w3proj merge-conflicts` settle. A placed object or string both sides added
    /// under one number: the merged branch's gets a free one (the driver exits 1 too, so its references can follow:
    /// `w3proj merge-conflicts --references`). Files it doesn't merge by entry, and sides it can't read, get git's own
    /// text merge (`git merge-file`).
    #[command(name = "merge-file")]
    MergeFile { base: PathBuf, ours: PathBuf, theirs: PathBuf, path: String },
    /// The open conflicts the merge driver left in a project (build/merge-conflicts.json), one per line, and settling
    /// them: --settle FILE#ID (or FILE for all of its conflicts) with --theirs or --ours; --references points what
    /// refers to renumbered entries at their new numbers (while git's merge is stopped); --forget FILE takes a file
    /// settled by hand out of the list. --stage runs `git add` for the files with nothing left open. Exit 1 while
    /// anything is open.
    #[command(name = "merge-conflicts")]
    MergeConflicts {
        project: PathBuf,
        #[arg(long)]
        settle: Vec<String>,
        #[arg(long, conflicts_with = "ours")]
        theirs: bool,
        #[arg(long)]
        ours: bool,
        #[arg(long)]
        references: bool,
        #[arg(long)]
        forget: Vec<String>,
        #[arg(long)]
        stage: bool,
        #[arg(long)]
        json: bool,
    },
    /// MCP server over stdin and stdout: AI clients start this to use the running W3Proj Studio.
    Mcp,
    /// The app's backend commands over stdin and stdout, framed as `w3proj rebuild` answers them: for the app's
    /// TypeScript tests (app/src/headless/rustbackend.ts).
    #[command(hide = true)]
    ServeBackend {
        project: PathBuf,
        /// Refuse every write.
        #[arg(long)]
        read_only: bool,
    },
    /// Print one file from a map to stdout. MAP may be a project folder: then FILE is under its map/ and is printed as
    /// W3Proj Studio reads it (war3map.w3e.txt and the placed objects' files assembled from map/terrain/, pathing,
    /// shadows and the minimap from build/derived/).
    Cat { map: PathBuf, file: String },
    /// Summarize a replay (.w3g, or .nwg of the NetEase platform) of the current game: version and build, length, map
    /// path, players (name, race, team, slot), actions and orders per player, chat with times, and how much of it could
    /// be read. A replay holds the players' actions, not where units were: orders are what was asked for.
    ///
    /// Given a folder instead of a file: every replay (.w3g, .nwg) in it that was played on the map of --map PROJECT
    /// (by the map's file name, or a hash of the project's packed map: the others are skipped and counted, those of
    /// another map grouped by its name), and per expansion gold mine in how many of them a town hall was ordered near
    /// it with the median time, and per start the median times of its first buildings. The same numbers as the terrain
    /// view's "Replay: Open Folder…" (the app's own code runs in Node.js, as `fairness` does).
    ///
    /// `w3proj replay convert` writes a copy with another map path (see its --help).
    #[command(args_conflicts_with_subcommands = true, subcommand_negates_reqs = true)]
    Replay(replay::ReplayArgs),
    /// List the format definitions in use (built-in, W3PROJ_FORMATS, project).
    Formats {
        /// Include the project's .w3proj/formats overrides.
        #[arg(long)]
        project: Option<PathBuf>,
        /// Print the definition with this name instead of the list.
        #[arg(long)]
        show: Option<String>,
    },
    /// Convert a project's terrain between the flat layout (map/war3map.w3e.txt, the default) and the
    /// split one (map/terrain/: terrain.json and one folder per subterrain). Both ways are lossless:
    /// the project packs into the same map either way.
    Terrain {
        #[command(subcommand)]
        cmd: TerrainCmd,
    },
    /// Read the game's own data (CASC storage of the installed game).
    Game {
        #[command(subcommand)]
        cmd: GameCmd,
        /// Game install folder (the one containing .build.info).
        #[arg(long, global = true, env = "W3PROJ_GAME", default_value = DEFAULT_INSTALL)]
        install: PathBuf,
        /// Art set used to resolve plain paths: sd, hd or de (default sd; `game model` shows all three).
        #[arg(long, global = true)]
        mode: Option<String>,
    },
}

#[derive(Subcommand)]
enum TerrainCmd {
    /// Split map/war3map.w3e.txt into map/terrain/: one subterrain "main" over the whole canvas, or
    /// the --rect rectangles. Corners no rectangle covers must all be alike (they become
    /// defaultCorner); otherwise nothing is written. Placed doodads, units and regions
    /// (war3map.doo.json, war3mapUnits.doo.json, war3map.w3r.json) go into the subterrain their
    /// position lies in (outside every rectangle: the nearest one).
    Split {
        project: PathBuf,
        /// A subterrain: name:x,y,w,h in corners, (0,0) the south-west corner; the name is its folder.
        /// Repeat for more.
        #[arg(long = "rect", value_name = "NAME:X,Y,W,H")]
        rects: Vec<w3proj::terrain_layout::Rect>,
    },
    /// Merge map/terrain/ back into map/war3map.w3e.txt and the flat object files.
    Merge { project: PathBuf },
    /// Change a split terrain's subterrains: the new set of rectangles, each continuing old subterrains or none. The
    /// map stays the same (terrain, objects, regions and pathing overrides are cut into the new rectangles, objects by
    /// position); a subterrain keeps the id ranges of those it continues and its folder while it keeps its name; a
    /// renamed one's folder is renamed, a new one gets the next block of 10000 above every range. Refused, with nothing
    /// written, when rectangles overlap or reach past the canvas, or a corner left out differs from defaultCorner.
    Relayout {
        project: PathBuf,
        /// A subterrain of the new set: NAME:x,y,w,h (the one of that name, or a new one) or NAME=OLD[+OLD…]:x,y,w,h (a
        /// rename, or old ones joined; NAME=:x,y,w,h a new one). Repeat for each; old ones not continued are dropped.
        #[arg(long = "rect", value_name = "NAME[=OLD+OLD]:X,Y,W,H", required = true)]
        rects: Vec<w3proj::terrain_layout::Planned>,
    },
    /// Check a project's creation numbers (what scripts call gg_unit_hfoo_0012, gg_dest_…): a number found twice in one
    /// kind (units and items, doodads, regions) is an error (exit code 1), listed with every object holding it, in a
    /// flat project too, except in a split one a number terrain.json keeps as the imported map had it
    /// (objects.<kind>.importedTwice), which is listed as information; in a split one id ranges that overlap are errors
    /// as well, and objects whose number lies outside their subterrain's idRange are listed as information only (moved
    /// objects and imported maps have them).
    Check {
        project: PathBuf,
        /// The report as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Fix creation numbers found twice (flat or split project), or overlapping id ranges (--ranges). Without --apply
    /// only the plan is printed. 0 and
    /// 4294967295 (doodads, units) aren't numbers and are left alone; split and pack never renumber on their own.
    #[command(name = "fix-ids")]
    FixIds {
        project: PathBuf,
        /// Every object of a number but the first (lowest index) gets the next free number: in its subterrain's
        /// idRange (full: the next block above every range, recorded), in a flat map the next above the highest.
        #[arg(long, conflicts_with = "delete_copies")]
        renumber: bool,
        /// Remove the objects that are exact copies of an earlier one (every field alike but the number); objects that
        /// differ stay, still sharing the number, and are listed.
        #[arg(long)]
        delete_copies: bool,
        /// Re-assign overlapping id ranges (a Git merge of two branches that each added a range block): the later
        /// subterrain's range moves to a fresh block above every range, its objects get the numbers at the same place
        /// there, and every reference follows (gg_unit_hfoo_0012 and the like in triggers and scripts, waygates).
        /// Refused, saying why, when a reference could mean an object of either side.
        #[arg(long, conflicts_with_all = ["renumber", "delete_copies"])]
        ranges: bool,
        /// Write the files (without it nothing changes).
        #[arg(long)]
        apply: bool,
        /// The plan as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Check a split terrain's seams as W3Proj Studio's Check Terrain Seams does: the terrain as saved (every
    /// subterrain) with the terrain brushes' rules where two subterrains meet. Errors (exit code 1): a cliff of more
    /// than two levels, ramp flags that don't climb one level; warnings: water that steps within a tile. Each line
    /// names the corners and their subterrains; nothing is changed. Runs the app's own code in Node.js (22 or newer;
    /// W3PROJ_NODE names another node). `w3proj pack` runs it too.
    Seams {
        project: PathBuf,
        /// The report as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Install the opt-in git hook (post-merge, in the repository holding PROJECT) that runs `w3proj terrain seams`
    /// after a merge that changed two subterrains or terrain.json of the split project, and `w3proj triggers --check`
    /// after one that changed map/triggers/: it only reports. A post-merge
    /// hook that isn't this one is never replaced (the line to add to it is printed); installing again updates this one.
    #[command(name = "merge-hook")]
    MergeHook {
        project: PathBuf,
        /// Remove the hook (only this one).
        #[arg(long)]
        remove: bool,
    },
}

#[derive(Subcommand)]
enum GameCmd {
    /// Show build, locale, file counts and layer order.
    Info,
    /// List stored files whose full path contains FILTER (case-insensitive).
    Ls { filter: Option<String> },
    /// Print a file. Plain paths (Units/UnitData.slk) are resolved through the
    /// mod layers; full paths (War3.w3mod:...) are read as-is.
    Cat { path: String },
    /// Show which stored file a plain path resolves to.
    Resolve { path: String },
    /// Print a SYLK table (Units/UnitData.slk) tab-separated, header line first: the rows whose id (first
    /// column) is one of IDS, all without; only the --col columns (comma-separated, any case) if given.
    Slk {
        path: String,
        ids: Vec<String>,
        #[arg(long, value_delimiter = ',')]
        col: Vec<String>,
    },
    /// One object (unit, item, ability, ...) with its name and every field that has a value: rawcode, display
    /// name, type and the game's value (L1=.. L2=.. for a leveled field), as the Object Editor shows the defaults.
    /// The art fields follow --mode (default sd). Needs Node.js, like `w3proj check`.
    Object {
        /// The object's id (hfoo, AHbz, ...; case-sensitive).
        id: String,
        /// Where to look: units, items, abilities, buffs, destructables, doodads, upgrades (default: wherever the id is).
        #[arg(long)]
        kind: Option<String>,
        /// Also the fields that have no value.
        #[arg(long)]
        all: bool,
        /// The full data as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Object ids with their names, one per line (`id  kind  name`); --search keeps those whose id or name contains the text.
    Objects {
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        search: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// What an object field is: name, type, table and column, range, and which objects use it (e.g. uhpm).
    Field {
        /// The field's rawcode (case-sensitive).
        rawcode: String,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// The model path(s) an object uses (per art set unless --mode is given) and the textures each model needs and
    /// where the game stores them. Takes an object id or a model path (Units/Human/Footman/Footman.mdx).
    Model {
        target: String,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        json: bool,
    },
}

impl GameCmd {
    /// The object-data commands, which are answered by the app's code (gamedata.rs) rather than read here.
    fn query(&self, mode: &Option<String>) -> Option<gamedata::Query> {
        let q = |op, arg: Option<&String>, kind: &Option<String>, search: Option<&String>, all, json| gamedata::Query {
            op,
            arg: arg.cloned(),
            kind: kind.clone(),
            search: search.cloned(),
            mode: mode.clone(),
            all,
            json,
        };
        match self {
            GameCmd::Object { id, kind, all, json } => Some(q("object", Some(id), kind, None, *all, *json)),
            GameCmd::Objects { kind, search, json } => Some(q("objects", None, kind, search.as_ref(), false, *json)),
            GameCmd::Field { rawcode, kind, json } => Some(q("field", Some(rawcode), kind, None, false, *json)),
            GameCmd::Model { target, kind, json } => Some(q("model", Some(target), kind, None, false, *json)),
            _ => None,
        }
    }
}

/// The exit code of a command that couldn't do its job (a file that isn't there, a map that doesn't read, wrong
/// arguments: clap exits 2 for those too). Exit 1 is kept for a check that ran and found errors, so a script can tell
/// "the map has problems" from "the check didn't run".
const EXIT_ERROR: u8 = 2;

/// The stack the commands run on. `run` is one long match whose frame holds every command's locals in a debug build:
/// with the commands of 2026-12-11 it outgrew the 1 MB a Windows program's first thread gets (Linux gives 8 MB, so
/// only Windows overflowed), hence a thread of our own size on every platform.
const STACK: usize = 32 << 20;

fn main() -> ExitCode {
    let work = std::thread::Builder::new().stack_size(STACK).spawn(|| match run(Cli::parse()) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("error: {e:#}");
            ExitCode::from(EXIT_ERROR)
        }
    });
    match work.map(std::thread::JoinHandle::join) {
        Ok(Ok(code)) => code,
        // A panic has printed its message already.
        Ok(Err(_)) => ExitCode::from(101),
        Err(e) => {
            eprintln!("error: the command's thread didn't start: {e}");
            ExitCode::from(EXIT_ERROR)
        }
    }
}

/// Extra format definition folders from W3PROJ_FORMATS (separated by ';').
/// What `w3proj pack` does to the project before it writes the map: the derived files checked, the placed objects as the
/// app's Pack Map leaves them, the seams checked, the map script made again. `w3proj release` runs it before its check.
#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_prepare(project: &std::path::Path, force_stale: bool, allow_terrain_only_derived: bool, allow_seam_issues: bool, keep_script: bool, keep_objects: bool, game: &str, extra: &[PathBuf]) -> Result<()> {
    check_derived(project, force_stale, allow_terrain_only_derived, game, extra)?;
    // The placed objects as the app's Pack Map leaves them, before the script reads them (without the game: said
    // to be left as they are).
    if !keep_objects {
        for (at, dir) in packed_projects(project) {
            rebuild::prepare_for_pack(&dir, &at, game, extra)?;
        }
    }
    seams::check_for_pack(&packed_projects(project), allow_seam_issues, extra)?;
    // The script Studio wrote last, made again from the files now there (the pack works out war3map.w3i's ally
    // priorities as the generator does, so the two agree); one that isn't Studio's goes in as it is, and
    // allies.rs's check of it warns when its priorities aren't those.
    if !keep_script && game != "none" {
        for (at, dir) in packed_projects(project) {
            match rebuild::script_for_pack(&dir, &at, game, extra) {
                rebuild::PackScript::NotMade(why) => eprintln!(
                    "warning: {at}map script not made again ({why}): packed as the project has it, so it may not follow \
                     the players, start locations and ally priorities of war3map.w3i (--keep-script packs it as it is without trying)"
                ),
                rebuild::PackScript::NoneMade(why) => eprintln!("warning: {at}the map has no script and none could be made ({why})"),
                _ => {}
            }
        }
    }
    Ok(())
}

/// The pack itself, and what it says; returns the map written and its size in bytes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_write(project: &std::path::Path, output: Option<&std::path::Path>, keep_unused_strings: bool, attributes: bool, list_locale_tables: bool, allow_stale_script: bool, game: &str, trigger_data: &Option<PathBuf>, extra: &[PathBuf]) -> Result<(PathBuf, u64)> {
    check_script(project, allow_stale_script)?;
    // The game's TriggerData (read only for a project with map/triggers/) checks the GUI functions.
    let codecs = with_trigger_data(Registry::for_project(project, extra)?, &lazy_game(game), trigger_data);
    let options = w3proj::PackOptions { prune: !keep_unused_strings, attributes, list_locale_tables };
    let r = w3proj::pack_with(project, output, &codecs, options)
        .with_context(|| format!("packing {}", project.display()))?;
    if let Some(s) = &r.strings {
        let list = |v: &[w3proj::wts::StringNum]| v.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ");
        let say = |at: &str, s: &w3proj::wts::PruneOutcome| {
            let table = s.table.as_deref().unwrap_or("war3map.wts");
            if let Some(why) = &s.kept {
                println!("{at}unused strings kept in {table}: {why}");
            }
            if !s.restored.is_empty() {
                println!("{at}restored {} string(s) an earlier pack dropped and the map refers to again: {}", s.restored.len(), list(&s.restored));
            }
            if !s.dropped.is_empty() {
                println!("{at}left {} unused string(s) out of {table}: {}", s.dropped.len(), list(&s.dropped));
            }
        };
        say("", s);
        for (dir, c) in &s.chapters {
            say(&format!("maps/{dir}: "), c);
        }
    }
    for t in &r.listed_locale_tables {
        println!("listed a language's string table in the packed import list: {t}");
    }
    for w in &r.warnings {
        eprintln!("warning: {w}");
    }
    println!("{} files, {} bytes → {}", r.files, r.bytes, r.output.display());
    Ok((r.output.clone(), r.bytes as u64))
}

fn extra_format_dirs() -> Vec<PathBuf> {
    std::env::var("W3PROJ_FORMATS")
        .map(|v| v.split(';').filter(|s| !s.is_empty()).map(PathBuf::from).collect())
        .unwrap_or_default()
}

/// What `w3proj unpack` says of the map file it recorded for replays (w3proj.toml `[[replay.maps]]`).
fn replay_source_line(report: &w3proj::UnpackReport) {
    if let Some(s) = &report.source {
        println!("recorded {} (SHA-1 {}) in w3proj.toml: its replays count as of this project", s.file.as_deref().unwrap_or("the map"), s.sha1.as_deref().unwrap_or("?"));
    }
    if let Some(e) = &report.source_error {
        println!("warning: the map file was not recorded for replays: {e}");
    }
}

fn run(cli: Cli) -> Result<ExitCode> {
    let extra = extra_format_dirs();
    match cli.cmd {
        Cmd::Unpack {
            map,
            project,
            allow_incomplete,
            allow_deletes,
            no_source_record,
            game,
            trigger_data,
        } => {
            check_trigger_data(&trigger_data)?;
            let game = lazy_game(&game);
            let opts = UnpackOptions {
                allow_incomplete,
                more_names: game_names(&game),
                refuse_deletes: !allow_deletes,
                replaces: None,
                overwrite_mdl_headers: false,
                record_source: !no_source_record,
            };
            let codecs = with_trigger_data(Registry::for_project(&project, &extra)?, &game, &trigger_data);
            let report = match w3proj::unpack(&map, &project, &codecs, &opts) {
                Err(w3proj::Error::Incomplete(r)) => {
                    for (f, e) in &r.errors {
                        eprintln!("  unreadable {f}: {e}");
                    }
                    for f in &r.unnamed {
                        eprintln!("  unnamed    {f}");
                    }
                    anyhow::bail!(
                        "map could not be fully unpacked; pass --allow-incomplete to write it anyway \
                         (unnamed/unreadable files will be missing from packed builds)"
                    );
                }
                Err(w3proj::Error::WouldDelete(gone)) => {
                    for f in &gone {
                        eprintln!("  would delete {f}");
                    }
                    anyhow::bail!(
                        "nothing was written: the sync would delete {} file{} or folder{} the map doesn't have; \
                         move them away, or pass --allow-deletes to delete them",
                        gone.len(),
                        if gone.len() == 1 { "" } else { "s" },
                        if gone.len() == 1 { "" } else { "s" }
                    );
                }
                r => r.with_context(|| format!("unpacking {}", map.display()))?,
            };
            for f in report.files.iter().filter(|f| f.note.is_some()) {
                println!("  raw {} ({})", f.archive_name, f.note.as_deref().unwrap());
            }
            for f in &report.files {
                for i in &f.info {
                    println!("  note {}: {i}", f.archive_name);
                }
            }
            println!(
                "{} files ({} via codecs): {} written, {} unchanged, {} deleted",
                report.files.len(),
                report.files.iter().filter(|f| f.codec.is_some()).count(),
                report.written,
                report.unchanged,
                report.deleted
            );
            if !report.is_complete() {
                println!(
                    "warning: {} unnamed and {} unreadable files are not part of the project",
                    report.unnamed.len(),
                    report.errors.len()
                );
            }
            for s in &report.strays {
                println!("  kept {s} (a \"\\\" in the name, left by an older version: move it where it belongs)");
            }
            for s in &report.kept_classic {
                println!("  kept the project's {s}: the map had its _HD.w3mod version's bytes in its place (the World Editor in HD mode saves so)");
            }
            for s in &report.kept_mdl {
                println!("  kept the project's {s}: only its export header changed");
            }
            replay_source_line(&report);
        }
        Cmd::Pack { project, output, keep_unused_strings, attributes, list_locale_tables, force_stale, allow_terrain_only_derived, allow_seam_issues, allow_stale_script, keep_script, keep_objects, game, trigger_data } => {
            needs_map(&project, "pack")?;
            check_trigger_data(&trigger_data)?;
            pack_prepare(&project, force_stale, allow_terrain_only_derived, allow_seam_issues, keep_script, keep_objects, &game, &extra)?;
            pack_write(&project, output.as_deref(), keep_unused_strings, attributes, list_locale_tables, allow_stale_script, &game, &trigger_data, &extra)?;
        }
        Cmd::Verify { maps, baseline, update_baseline, quiet, warnings_fail, game, trigger_data } => {
            check_trigger_data(&trigger_data)?;
            let given = maps;
            let maps = expand_maps(&given)?;
            if maps.is_empty() {
                // "0 ok" with exit 0 would pass a typo'd or empty folder as a clean run.
                let at = given.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join(", ");
                anyhow::bail!("no maps (.w3x/.w3m/.w3n) found in {at}: nothing to verify");
            }
            let mut base = match &baseline {
                Some(path) if path.exists() => read_baseline(path)?,
                _ => Baseline::new(),
            };
            let mut changed = 0;
            let game = lazy_game(&game);
            let codecs = with_trigger_data(Registry::with_formats(&extra)?, &game, &trigger_data);
            let names = game_names(&game);
            let (mut ok, mut failed, mut incomplete, mut warned) = (0, 0, 0, 0);
            // The maps are checked on all cores; their reports come back here in the order given,
            // so the output is the same as one map after the other.
            let paths: Vec<&std::path::Path> = maps.iter().map(|(p, _)| p.as_path()).collect();
            let verify_one = |map: &std::path::Path| w3proj::verify(map, &codecs, names.as_ref());
            in_order(&paths, verify_one, |i, report| {
                let (map, key) = &maps[i];
                if let (Some(_), Ok(r)) = (&baseline, &report) {
                    let now: BTreeMap<String, String> = r.codec_use.iter().cloned().collect();
                    if update_baseline {
                        base.insert(key.clone(), now);
                    } else if let Some(before) = base.get(key) {
                        let diffs = baseline_diffs(before, &now);
                        changed += usize::from(!diffs.is_empty());
                        for d in diffs {
                            println!("CODEC {} — {d}", map.display());
                        }
                    } else {
                        println!("new  {} — not in the baseline", map.display());
                    }
                }
                match &report {
                    Ok(r) if r.ok() => {
                        ok += 1;
                        let partial = r.unnamed + r.errors.len() > 0;
                        incomplete += usize::from(partial);
                        if !quiet || partial {
                            println!(
                                "ok   {} — {} files, {} via codecs{}",
                                map.display(),
                                r.files,
                                r.codec_files,
                                if partial {
                                    format!(" ({} unnamed, {} unreadable)", r.unnamed, r.errors.len())
                                } else {
                                    String::new()
                                }
                            );
                        }
                        if !quiet {
                            for (f, n) in &r.codec_fallbacks {
                                println!("       raw {f}: {n}");
                            }
                        }
                    }
                    Ok(r) => {
                        failed += 1;
                        println!("FAIL {} — mismatched: {}", map.display(), r.mismatches.join(", "));
                    }
                    Err(e) => {
                        failed += 1;
                        println!("FAIL {} — {e}", map.display());
                    }
                }
                if let Ok(r) = report {
                    warned += usize::from(!r.unresolved_strings.is_empty() || !r.strings_unchecked.is_empty());
                    if !r.unresolved_strings.is_empty() {
                        println!(
                            "warn {} — {} TRIGSTR reference(s) not in war3map.wts: {}",
                            map.display(),
                            r.unresolved_strings.len(),
                            r.unresolved_strings.join(", ")
                        );
                    }
                    for (at, why) in &r.strings_unchecked {
                        let at = if at.is_empty() { String::new() } else { format!(" ({at})") };
                        println!("warn {}{at} — TRIGSTR references not checked: {why}", map.display());
                    }
                }
            });
            println!("{ok} ok ({incomplete} incomplete), {failed} failed, {warned} with warnings");
            if let Some(path) = &baseline {
                if update_baseline {
                    write_baseline(path, &base)?;
                    println!("baseline written: {}", path.display());
                } else {
                    println!("{changed} with codec changes against the baseline");
                }
            }
            if failed + changed > 0 || (warnings_fail && warned > 0) {
                return Ok(ExitCode::FAILURE);
            }
        }
        Cmd::Rebuild { project, only, force, replace_script, trust, game, mode } => {
            needs_map(&project, "rebuild")?;
            // A campaign: every chapter map (a project of its own under maps/), one after the other; the campaign's own
            // archive has no terrain or script to make. One failing chapter doesn't stop the others.
            if w3proj::project::is_campaign_project(&project).with_context(|| format!("looking at {}", project.display()))? {
                let chapters: Vec<_> = packed_projects(&project).into_iter().filter(|(at, _)| !at.is_empty()).collect();
                if chapters.is_empty() {
                    println!("{} is a campaign with no chapter maps (maps/<folder>/ with a w3proj.toml): nothing to rebuild", project.display());
                }
                let mut failed = Vec::new();
                for (at, dir) in chapters {
                    println!("== {at}");
                    let options = rebuild::Options { project: dir, only: only.clone(), force, replace_script, trust, game: game.clone(), mode: mode.clone(), formats: extra.clone() };
                    match rebuild::run(options) {
                        Ok(code) if code == ExitCode::SUCCESS => {}
                        Ok(_) => failed.push(at),
                        Err(e) => {
                            eprintln!("error: {at}: {e:#}");
                            failed.push(at);
                        }
                    }
                }
                if !failed.is_empty() {
                    eprintln!("error: not rebuilt: {}", failed.join(", "));
                    return Ok(ExitCode::FAILURE);
                }
                return Ok(ExitCode::SUCCESS);
            }
            return rebuild::run(rebuild::Options { project, only, force, replace_script, trust, game, mode, formats: extra });
        }
        Cmd::Check { project, only, path, melee, unit_size, warnings_fail, json, game, mode } => {
            needs_map(&project, "check")?;
            return check::run(check::Options { project, only, path, melee, unit_size, warnings_fail, json, game, mode, formats: extra });
        }
        Cmd::Fairness { project, tolerance, walk_range, radius, json, game } => {
            needs_map(&project, "fairness")?;
            fairness::run(fairness::Options { project, tolerance, walk_range, radius, json, game, formats: extra })?;
        }
        Cmd::DiffImages { project, from, to, out, size, json, game } => {
            needs_map(&project, "diff-images")?;
            diff_images::run(diff_images::Options { project, from, to, out, size, json, game, formats: extra })?;
        }
        Cmd::Size { project, attributes, list_locale_tables, json, game } => {
            needs_map(&project, "size")?;
            size::run(size::Options { project, attributes, list_locale_tables, json, game, formats: extra })?;
        }
        Cmd::Release { project, output, attributes, list_locale_tables, game, mode } => {
            needs_map(&project, "release")?;
            return release::run(release::Options { project, output, attributes, list_locale_tables, game, mode, formats: extra });
        }
        Cmd::Mcp => mcp::run()?,
        Cmd::ServeBackend { project, read_only } => rebuild::serve_stdio(&project, extra, read_only)?,
        Cmd::Terrain { cmd: TerrainCmd::Check { project, json } } => {
            let report = w3proj::terrain_ids::check(&project).with_context(|| format!("checking the creation numbers of {}", project.display()))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                for line in report.lines() {
                    println!("{line}");
                }
            }
            if report.has_errors() {
                return Ok(ExitCode::FAILURE);
            }
        }
        Cmd::Terrain { cmd: TerrainCmd::Seams { project, json } } => return seams::run(&project, json, &extra),
        Cmd::Terrain { cmd: TerrainCmd::MergeHook { project, remove } } => return mergehook::run(&project, remove),
        Cmd::GitSetup { project, remove } => return mergefile::setup(&project, remove),
        Cmd::MergeFile { base, ours, theirs, path } => return mergefile::run(&base, &ours, &theirs, &path),
        Cmd::MergeConflicts { project, settle, theirs, ours, references, forget, stage, json } => {
            return mergefile::conflicts(&project, &mergefile::Asked { settle, theirs, ours, references, forget, stage, json });
        }
        Cmd::Terrain { cmd: TerrainCmd::FixIds { project, renumber, delete_copies, ranges, apply, json } } => {
            let mode = if renumber { Some("renumber") } else if delete_copies { Some("deleteCopies") } else if ranges { Some("ranges") } else { None };
            let root = project.to_string_lossy().into_owned();
            let v: serde_json::Value = match ranges {
                true => backend::flatview::fix_ranges(&root, apply),
                false => backend::flatview::fix_ids(&root, mode, apply && mode.is_some(), &extra),
            }
            .map_err(|e: String| anyhow::anyhow!("fixing the creation numbers of {}: {e}", project.display()))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&v)?);
            } else {
                for line in v["lines"].as_array().into_iter().flatten() {
                    println!("{}", line.as_str().unwrap_or_default());
                }
                let written: Vec<&str> = v["written"].as_array().into_iter().flatten().filter_map(|w| w.as_str()).collect();
                if apply && mode.is_some() {
                    println!("wrote {}", if written.is_empty() { "nothing".to_string() } else { written.join(", ") });
                } else if mode.is_some() && v["files"].as_array().is_some_and(|f| !f.is_empty()) {
                    println!("(a plan only: --apply writes it)");
                }
            }
        }
        Cmd::Terrain { cmd } => {
            let (r, what) = match cmd {
                TerrainCmd::Check { .. } | TerrainCmd::Seams { .. } | TerrainCmd::FixIds { .. } | TerrainCmd::MergeHook { .. } => unreachable!("matched above"),
                TerrainCmd::Split { project, rects } => (
                    w3proj::terrain_layout::split_project(&project, &rects).with_context(|| format!("splitting the terrain of {}", project.display()))?,
                    "split into map/terrain/",
                ),
                TerrainCmd::Merge { project } => (
                    w3proj::terrain_layout::merge_project(&project).with_context(|| format!("merging the terrain of {}", project.display()))?,
                    "merged into map/war3map.w3e.txt",
                ),
                TerrainCmd::Relayout { project, rects } => (
                    w3proj::terrain_layout::relayout_project(&project, &rects).with_context(|| format!("changing the subterrains of {}", project.display()))?,
                    "subterrains changed",
                ),
            };
            for f in &r.written {
                println!("  wrote   {f}");
            }
            for f in &r.removed {
                println!("  removed {f}");
            }
            println!("terrain {what}: {} written, {} removed", r.written.len(), r.removed.len());
            if let Some(note) = &r.note {
                println!("note: {note}");
            }
        }
        Cmd::Triggers { project, check: true, fix, json } => return triggers::run(&project, &fix, json, &extra),
        Cmd::Triggers { project, .. } => {
            let read = backend::triggers::read(&project.to_string_lossy(), &extra).map_err(anyhow::Error::msg)?;
            println!("{}", serde_json::to_string(&read)?);
        }
        Cmd::Objects { project, check: true, json } => {
            let issues = backend::objectview::check(&project.to_string_lossy()).map_err(anyhow::Error::msg)?;
            let errors = issues.iter().filter(|i| i.severity == w3proj::trigger_check::Severity::Error).count();
            if json {
                println!("{}", serde_json::to_string_pretty(&issues)?);
            } else {
                for i in &issues {
                    let sev = if i.severity == w3proj::trigger_check::Severity::Error { "error" } else { "warning" };
                    let line = i.line.map(|l| format!(":{l}")).unwrap_or_default();
                    println!("{sev:<7}  {}{line}  {}", i.file, i.message);
                }
                let plural = |n: usize, one: &str| format!("{n} {one}{}", if n == 1 { "" } else { "s" });
                println!("Check Objects: {}, {}", plural(errors, "error"), plural(issues.len() - errors, "warning"));
            }
            if errors > 0 {
                return Ok(ExitCode::FAILURE);
            }
        }
        Cmd::Objects { project, .. } => {
            // Through the app's file layer (backend), so a flat file reads as the app reads it in either layout.
            let map_dir = project.join(w3proj::project::MAP_DIR);
            let prefix = w3proj::object_layout::Prefix::of_map_dir(&map_dir)?;
            let mut out = serde_json::Map::new();
            for kind in w3proj::object_layout::KINDS {
                for half in 0..2 {
                    let name = prefix.flat(kind, half);
                    let path = map_dir.join(&name);
                    if !backend::exists(&path).map_err(anyhow::Error::msg)? {
                        continue;
                    }
                    let bytes = backend::read_bytes(&path).map_err(anyhow::Error::msg)?;
                    let v: serde_json::Value = serde_json::from_slice(&bytes).with_context(|| format!("map/{name}"))?;
                    out.insert(name, v);
                }
            }
            println!("{}", serde_json::Value::Object(out));
        }
        Cmd::Ls { map } => {
            let archive = mpq::Archive::open(&map)?;
            let ex = w3proj::project::extract(&archive, &Registry::empty());
            println!("{:>10}  {:>10}  {:<8}  name", "size", "stored", "flags");
            let mut stored_total = 0u64;
            for f in &ex.report.files {
                let b = archive.find(&f.archive_name).map(|s| s.block);
                let stored = b.map_or(0, |b| b.compressed_size);
                stored_total += stored as u64;
                println!(
                    "{:>10}  {:>10}  {:08x}  {}",
                    f.size,
                    stored,
                    b.map_or(0, |b| b.flags),
                    f.archive_name
                );
            }
            for f in &ex.report.unnamed {
                println!("{:>10}  {:>10}  {:<8}  <unnamed {f}>", "?", "?", "");
            }
            let h = archive.header();
            println!(
                "file data {stored_total} bytes; archive {} bytes; sector size {}; hash table {} entries, block table {} entries",
                h.archive_size,
                archive.sector_size(),
                h.hash_table_entries,
                h.block_table_entries
            );
        }
        Cmd::Game { cmd, install, mode } => {
            if let Some(q) = cmd.query(&mode) {
                return gamedata::run(&install, q, &extra).map(|()| ExitCode::SUCCESS);
            }
            let mode = casc::Mode::parse(mode.as_deref().unwrap_or("sd")).context("--mode must be sd, hd or de")?;
            let game = casc::GameData::open(&install)
                .with_context(|| format!("opening game data in {}", install.display()))?;
            match cmd {
                GameCmd::Info => {
                    println!("build    {}", game.storage.build.version);
                    println!("locale   {}", game.locale);
                    println!(
                        "entries  {} ({} stored locally)",
                        game.total_entries(),
                        game.local_paths().count()
                    );
                    println!("layers   {}", game.layers(mode, None).join(" > "));
                }
                GameCmd::Ls { filter } => {
                    let f = filter.unwrap_or_default().to_lowercase();
                    for p in game.local_paths().filter(|p| p.to_lowercase().contains(&f)) {
                        println!("{p}");
                    }
                }
                GameCmd::Cat { path } => {
                    let bytes = if path.contains(".w3mod:") {
                        game.read_exact(&path)?
                    } else {
                        game.read(&path, mode, None)?.1
                    };
                    write_stdout(&bytes)?;
                }
                GameCmd::Slk { path, ids, col } => {
                    let bytes = if path.contains(".w3mod:") { game.read_exact(&path)? } else { game.read(&path, mode, None)?.1 };
                    let table = slk::parse(&String::from_utf8_lossy(&bytes));
                    let cols: Vec<usize> = if col.is_empty() {
                        (0..table.columns.len()).collect()
                    } else {
                        table.column_indexes(&col).map_err(|missing| anyhow::anyhow!("no column {} in {path}", missing.join(", ")))?
                    };
                    let line = |cells: &[String]| cols.iter().map(|&i| cells.get(i).map_or("", |c| c.as_str())).collect::<Vec<_>>().join("\t");
                    let mut out = format!("{}\n", line(&table.columns));
                    let mut shown = 0;
                    for row in &table.rows {
                        let id = row.first().map_or("", |c| c.as_str());
                        if ids.is_empty() || ids.iter().any(|w| w.eq_ignore_ascii_case(id)) {
                            out.push_str(&line(row));
                            out.push('\n');
                            shown += 1;
                        }
                    }
                    write_stdout(out.as_bytes())?;
                    if !ids.is_empty() && shown == 0 {
                        anyhow::bail!("no row {} in {path}", ids.join(", "));
                    }
                }
                GameCmd::Object { .. } | GameCmd::Objects { .. } | GameCmd::Field { .. } | GameCmd::Model { .. } => unreachable!("answered above"),
                GameCmd::Resolve { path } => match game.resolve(&path, mode, None) {
                    Some(full) => println!("{full}"),
                    None => anyhow::bail!("{path} not found in {mode:?} layers"),
                },
            }
        }
        Cmd::Formats { project, show } => {
            let codecs = match &project {
                Some(p) => Registry::for_project(p, &extra)?,
                None => Registry::with_formats(&extra)?,
            };
            for f in codecs.formats() {
                let def = &f.def;
                let source = match &def.source {
                    w3proj::format::Source::Builtin => "built-in".to_string(),
                    w3proj::format::Source::File(p) => p.display().to_string(),
                };
                match &show {
                    Some(name) if name == &def.name => match &def.source {
                        w3proj::format::Source::File(p) => print!("{}", std::fs::read_to_string(p)?),
                        w3proj::format::Source::Builtin => print!("{}", w3proj::format::builtin_text(&def.name).unwrap_or_default()),
                    },
                    Some(_) => {}
                    None => println!("{:<8} {:<28} {}  ({source})", def.name, def.files.join(", "), def.description),
                }
            }
        }
        Cmd::Replay(args) => return replay::main(args, extra),
        Cmd::Cat { map, file } => {
            let bytes = if map.join(w3proj::project::MANIFEST).is_file() {
                let path = file.split(['/', '\\']).fold(map.join(w3proj::project::MAP_DIR), |p, c| p.join(c));
                backend::read_bytes(&path).map_err(|e| anyhow::anyhow!("{e}"))?
            } else {
                mpq::Archive::open(&map)?.read(&file)?
            };
            write_stdout(&bytes)?;
        }
    }
    Ok(ExitCode::SUCCESS)
}
