//! Tauri backend: exposes the w3proj core, file access, settings, extension
//! discovery and World Editor / game launching to the web UI.
//!
//! The backend stays small on purpose. Features live in UI extensions, which
//! reach the core only through these commands.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

mod extensions;
mod gamefind;
mod mcp;
mod mcpclients;
mod scope;
mod scoped;
mod settings;
mod strays;
mod watcher;

#[cfg(unix)]
use backend::proton;
use backend::toolrun;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use w3proj::{Registry, UnpackOptions};

// The commands that need no window are the backend crate's, shared with `w3proj rebuild`'s headless host.
use backend::{err, exists_checked, list_tree, normal_path, CmdResult, FileInfo, ProjectInfo, Stamp, Unreadable};
#[cfg(test)]
use backend::{keep_spelling, strip_verbatim, write_file};
#[cfg(test)]
use std::io::Write;

#[derive(Default)]
struct Watches(Mutex<Vec<PathBuf>>);

/// Runs blocking work (the disk, the game's storage, a child process) on Tauri's blocking pool: not on the main
/// thread, where a command that isn't `async` runs and holds the window, nor on an async worker, where it holds the
/// other `async` commands. For work whose order doesn't matter; file commands that must keep theirs are `IN_ORDER`.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

// ---------------------------------------------------------------- project

/// The path in one spelling (see `normal_path`): the key open tabs are remembered under. Off the
/// UI thread: an offline share can take a long time to answer.
#[tauri::command]
async fn path_normalize(path: String) -> String {
    let fallback = path.clone();
    tauri::async_runtime::spawn_blocking(move || normal_path(&path)).await.unwrap_or(fallback)
}

/// Off the UI thread: resolving the path (see `path_normalize`) and reading the manifest wait on
/// the disk, which on a network or mapped drive can take long.
async fn project_open(path: String) -> CmdResult<ProjectInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = backend::open_project(&path)?;
        // A project from before the local files (derived files, their record, the script stamp, the open subterrains) were
        // in build/: moved there. What can't move stays where it was; the next open tries again.
        let _ = w3proj::derived::move_local(Path::new(&info.root));
        // A project split before derived files and pathing overrides moved out of git: moved now. One that can't move
        // (two copies that differ, overrides that don't fit) stays, and reading those files says why.
        let _ = w3proj::terrain_layout::migrate_split(Path::new(&info.root));
        Ok(info)
    })
    .await
    .map_err(err)?
}

/// Size and last write of one file, as `project_files` reports them: what a write left, to tell it
/// from a later change by another program. None when there is no such file.
/// A split terrain's flat file (`backend::flatview`) has the size and time of the files it is made from.
#[tauri::command]
fn fs_stat(path: String) -> Option<Stamp> {
    backend::stat(Path::new(&path))
}

/// Size, last write and a hash of the contents: what an editor read or wrote. A write of the same size within
/// the same millisecond leaves size and time alike; the hash still tells it. None when there is no such file;
/// no hash when it is there but can't be read (it isn't taken for missing).
fn fs_stat_hashed(path: String) -> Option<backend::HashedStamp> {
    backend::stat_hashed(Path::new(&path))
}

/// All project files except build output and VCS metadata. Any folder that can't be read fails the
/// whole list: the workspace takes a file missing from it for one deleted by another program.
fn project_files(root: String) -> CmdResult<Vec<FileInfo>> {
    backend::walk_project(Path::new(&root), false).map(|(files, _)| files)
}

#[derive(Serialize)]
struct PartialFiles {
    files: Vec<FileInfo>,
    /// What was skipped: the caller decides whether a skipped folder matters to it.
    unreadable: Vec<Unreadable>,
}

/// As `project_files`, but a subfolder that can't be read is skipped and named in `unreadable`
/// instead of failing the whole list (an unreadable root still fails): for a campaign's files,
/// where one chapter's unreadable folder must not hide the campaign's own files from every chapter.
fn project_files_partial(root: String) -> CmdResult<PartialFiles> {
    backend::walk_project(Path::new(&root), true).map(|(files, unreadable)| PartialFiles { files, unreadable })
}

/// Imports a map into `dir` (new project) or re-syncs an existing one. `refuse_deletes`: write nothing when
/// files under map/ or maps/ would be deleted, and fail with `WOULD_DELETE: <JSON list>` (so the app asks first).
/// `replaces`: with `refuse_deletes`, the project `dir` will take the place of (see `UnpackOptions::replaces`).
/// `overwrite_mdl_headers`: write incoming `.mdl` files verbatim even when only their export header lines changed.
#[allow(clippy::too_many_arguments)]
async fn project_unpack(
    app: AppHandle,
    map: String,
    dir: String,
    allow_incomplete: bool,
    install: Option<String>,
    refuse_deletes: Option<bool>,
    replaces: Option<String>,
    overwrite_mdl_headers: Option<bool>,
) -> CmdResult<Value> {
    let user_formats = user_format_dirs(&app)?;
    // The game's file names, for files a map has replaced (asked only when names are missing).
    let install = install.filter(|i| !i.is_empty());
    let more_names = install.clone().map(|install| {
        let app = app.clone();
        Arc::new(move || match game_data(&app.state::<Game>(), &install) {
            Ok(g) => w3proj::names::from_game_paths(g.all_paths()),
            Err(_) => Vec::new(),
        }) as w3proj::project::NameSource
    });
    // GUI triggers (war3map.wtg) become JSON when the game's TriggerData.txt can be read.
    // W3PROJ_TRIGGERDATA (debug builds only, for the app smoke test): a TriggerData.txt to use
    // instead of the game's. An unreadable file is an error, never a silent fallback.
    #[cfg(debug_assertions)]
    let trigger_data: Option<w3proj::codec::TriggerDataSource> = match std::env::var_os("W3PROJ_TRIGGERDATA").map(PathBuf::from) {
        Some(file) => {
            let bytes = std::fs::read(&file).map_err(|e| format!("W3PROJ_TRIGGERDATA {}: {e}", file.display()))?;
            let data = Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes)));
            Some(Arc::new(move || Some(data.clone())))
        }
        None => None,
    };
    #[cfg(not(debug_assertions))]
    let trigger_data: Option<w3proj::codec::TriggerDataSource> = None;
    let trigger_data = trigger_data.or_else(|| install.map(|install| {
        let app = app.clone();
        Arc::new(move || {
            let g = game_data(&app.state::<Game>(), &install).ok()?;
            let (_, bytes) = g.read(r"UI\TriggerData.txt", casc::Mode::Hd, None).ok()?;
            Some(Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes))))
        }) as w3proj::codec::TriggerDataSource
    }));
    tauri::async_runtime::spawn_blocking(move || {
        let opts = UnpackOptions {
            allow_incomplete,
            more_names,
            refuse_deletes: refuse_deletes.unwrap_or(false),
            replaces: replaces.map(PathBuf::from),
            overwrite_mdl_headers: overwrite_mdl_headers.unwrap_or(false),
        };
        let mut codecs = Registry::for_project(Path::new(&dir), &user_formats).map_err(err)?;
        if let Some(source) = trigger_data {
            codecs.set_trigger_data(source);
        }
        match w3proj::unpack(Path::new(&map), Path::new(&dir), &codecs, &opts) {
            Ok(report) => serde_json::to_value(&report).map_err(err),
            Err(w3proj::Error::Incomplete(r)) => Err(format!(
                "INCOMPLETE: {} unnamed and {} unreadable files (protected map?)",
                r.unnamed.len(),
                r.errors.len()
            )),
            Err(w3proj::Error::WouldDelete(gone)) => Err(format!("WOULD_DELETE: {}", serde_json::to_string(&gone).map_err(err)?)),
            Err(e) => Err(err(e)),
        }
    })
    .await
    .map_err(err)?
}

/// Creates an empty project for a new map, or a new campaign with `campaign` (see `w3proj::create`). Runs on the
/// `IN_ORDER` thread, not the main one (`run`).
fn project_create(dir: String, name: String, flags: u32, max_players: u32, campaign: Option<bool>, header: Option<bool>) -> CmdResult<()> {
    // Campaigns have no map header; maps saved by World Editor 3.0.1 don't either (`header: false`).
    let with_header = !campaign.unwrap_or(false) && header.unwrap_or(true);
    let header = with_header.then_some(w3proj::header::MapHeader { name, flags, max_players, unknown: 0 });
    w3proj::project::create_as(Path::new(&dir), header, campaign.unwrap_or(false)).map_err(err)
}

/// Packs the project (`w3proj::pack`). `attributes`: the map (and its chapter maps) gets an (attributes) as
/// `w3proj pack --attributes` writes it (setting pack.attributes); left out, the output is as without it.
/// `list_locale_tables`: the packed import lists name the languages' string tables they don't, as
/// `w3proj pack --list-locale-tables` (setting pack.listLocaleTables; w3proj.toml's `[pack] list_locale_tables` too).
async fn project_pack(app: AppHandle, root: String, output: Option<String>, attributes: Option<bool>, list_locale_tables: Option<bool>) -> CmdResult<Value> {
    let user_formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let codecs = Registry::for_project(Path::new(&root), &user_formats).map_err(err)?;
        let r = pack_project(Path::new(&root), output.as_deref().map(Path::new), &codecs, attributes, list_locale_tables).map_err(err)?;
        serde_json::to_value(&r).map_err(err)
    })
    .await
    .map_err(err)?
}

/// `project_pack`'s packing: the project's files as they are (the app pruned its strings first), through the CLI's own
/// `w3proj::pack_with`, so `attributes` gives the (attributes) of `w3proj pack --attributes` (and `list_locale_tables`
/// the import lists of `--list-locale-tables`).
fn pack_project(root: &Path, output: Option<&Path>, codecs: &Registry, attributes: Option<bool>, list_locale_tables: Option<bool>) -> w3proj::Result<w3proj::PackReport> {
    let options = w3proj::PackOptions { attributes: attributes.unwrap_or(false), list_locale_tables: list_locale_tables.unwrap_or(false), ..Default::default() };
    w3proj::pack_with(root, output, codecs, options)
}

/// The project's terrain and doodad files as they are now (`w3proj::derived`), taken before pathing, shadows and the
/// minimap are made from them. With subterrains closed, those of the open ones and how many are closed
/// (`sources_open`): the record then says the files follow part of the map only.
async fn derived_sources(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = w3proj::derived::sources_open(Path::new(&root)).map_err(err)?;
        serde_json::to_value(&s).map_err(err)
    })
    .await
    .map_err(err)?
}

/// Records that pathing, shadows and the minimap were made from `sources` (`derived_sources`): a pack outside the app
/// (`w3proj pack`) refuses them once the terrain or doodads change again.
async fn derived_record(root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || w3proj::derived::record(Path::new(&root), &sources).map_err(err))
        .await
        .map_err(err)?
}

/// The project's map script mode and, for a generated script, whether it follows its sources (`backend::script::state`).
async fn script_state(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::script::state(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// The files the map script is made from as they are now, taken before the generator runs (`backend::script::sources`).
async fn script_sources(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::script::sources(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// Records that the generated map script was made from `sources` (`script_sources`): `w3proj pack` takes it while they
/// stay so (`backend::script::record`).
async fn script_record(root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || backend::script::record(&root, &sources))
        .await
        .map_err(err)?
}

/// Switches the map script between a tracked file and a generated one in `build/derived/` (`backend::script::set_mode`).
async fn script_set_mode(root: String, mode: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::script::set_mode(&root, &mode)?).map_err(err))
        .await
        .map_err(err)?
}

/// Splits the project's terrain and placed objects into `map/terrain/` (`backend::flatview::split`): `rects` as
/// `name:x,y,w,h`, none for one subterrain `main`. The refusal's reason (corners left uncovered that differ from
/// the default corner, …) is the error; nothing is written then.
async fn terrain_split(root: String, rects: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::split(&root, &rects)?).map_err(err))
        .await
        .map_err(err)?
}

/// A new project's first terrain and placed objects (New Map), given as the flat files, written as the split layout
/// (`backend::flatview::create`): no flat terrain file reaches the disk.
async fn terrain_create(root: String, files: std::collections::BTreeMap<String, String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::create(&root, files)?).map_err(err))
        .await
        .map_err(err)?
}

/// Converts a project opened in the app whose terrain is still flat, its chapter maps too (`backend::flatview::
/// convert_on_open`): what was converted, what stayed flat and why, and the message for the user. Called once per open,
/// before the project's files are listed (not by the refreshes that read `project_open` again).
async fn terrain_convert_on_open(path: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::convert_on_open(&path)?).map_err(err))
        .await
        .map_err(err)?
}

/// "Install Merge Hook" / "Remove Merge Hook" (`backend::mergehook`, as `w3proj terrain merge-hook`): the hook runs the
/// w3proj next to this program (its name alone when there is none; W3PROJ_BIN overrides it when the hook runs).
async fn terrain_merge_hook(root: String, remove: bool) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let program = mcp::bridge_path().unwrap_or_else(|| "w3proj".to_string());
        serde_json::to_value(backend::mergehook::run(std::path::Path::new(&root), remove, &program)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// New, resized, renamed and joined subterrains (`backend::flatview::relayout`); `undoable`: kept so
/// `terrain_relayout_undo` can take it back (`backend::flatview::relayout_undoable`, the layout editor's Apply).
async fn terrain_relayout(root: String, plan: Vec<String>, undoable: Option<bool>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if undoable == Some(true) {
            serde_json::to_value(backend::flatview::relayout_undoable(&root, &plan)?).map_err(err)
        } else {
            serde_json::to_value(backend::flatview::relayout(&root, &plan)?).map_err(err)
        }
    })
    .await
    .map_err(err)?
}

/// Takes a change of `terrain_relayout` with `undoable` back, or makes it again (`backend::flatview::relayout_undo`).
async fn terrain_relayout_undo(root: String, id: u64, redo: Option<bool>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::relayout_undo(&root, id, redo == Some(true))?).map_err(err))
        .await
        .map_err(err)?
}

/// What `terrain_relayout` would do, nothing written (`backend::flatview::relayout_preview`).
async fn terrain_relayout_preview(root: String, plan: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::relayout_preview(&root, &plan)?).map_err(err))
        .await
        .map_err(err)?
}

/// What `terrain_split` would do, nothing written (`backend::flatview::split_preview`).
async fn terrain_split_preview(root: String, rects: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::split_preview(&root, &rects)?).map_err(err))
        .await
        .map_err(err)?
}

/// What the app's creation-number allocator goes by in a split project (`backend::flatview::id_layout`); null for a
/// flat one.
async fn terrain_id_layout(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::id_layout(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// Which subterrains of a split project are open (`backend::flatview::open_state`); null for a flat one.
async fn terrain_open_state(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::open_state(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// The doodads reaching into a partial load's open part from beyond its halo (`backend::flatview::reach_doodads`): a
/// flat war3map.doo.json text, or null.
async fn terrain_reach_doodads(root: String, reach: f64) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::reach_doodads(&root, reach)?).map_err(err))
        .await
        .map_err(err)?
}

/// Open Subterrains…: opens these subterrains (`backend::flatview::set_open`); the new state.
async fn terrain_set_open(root: String, names: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::set_open(&root, &names)?).map_err(err))
        .await
        .map_err(err)?
}

/// "Check Terrain IDs": creation numbers twice, overlapping id ranges, numbers outside their ranges
/// (`backend::flatview::check`).
async fn terrain_check(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || backend::flatview::check(&root)).await.map_err(err)?
}

/// "Fix Duplicate Creation Numbers…": the plan and the new files' text, nothing written (`backend::flatview::fix_ids`;
/// the app writes the files as one undoable edit).
async fn terrain_fix_ids(app: AppHandle, root: String, mode: Option<String>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::flatview::fix_ids(&root, mode.as_deref(), false, &formats)).await.map_err(err)?
}

/// "Re-assign Overlapping ID Ranges…": the plan and the new files' text, nothing written (`backend::flatview::fix_ranges`;
/// the app writes the files as one undoable edit).
async fn terrain_fix_ranges(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || backend::flatview::fix_ranges(&root, false)).await.map_err(err)?
}

/// "Check Terrain Seams": the split project's whole terrain from disk, closed subterrains too, and its rectangles
/// (`backend::flatview::whole`); null for a flat one.
async fn terrain_whole(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::whole(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// Validates object-data JSON by encoding it, and returns it in canonical
/// formatting so edits from the UI produce minimal diffs. Runs on the `IN_ORDER` thread (`run`).
#[tauri::command]
fn objects_canonicalize(name: String, text: String) -> CmdResult<String> {
    let stem = name.strip_suffix(".json").unwrap_or(&name);
    let opt = w3proj::objdata::kind(stem).ok_or("not an object data file")?;
    let bin = w3proj::objdata::from_json(text.as_bytes(), opt).map_err(err)?;
    let json = w3proj::objdata::to_json(&bin, opt).map_err(err)?;
    String::from_utf8(json).map_err(err)
}

/// Writes object data (`text`, in project JSON) as the game's binary file, which the
/// World Editor imports. `name` says which kind, like `war3map.w3u`.
fn objects_export(name: String, text: String, path: String) -> CmdResult<()> {
    let opt = w3proj::objdata::kind(&name).ok_or("not an object data file")?;
    let bin = w3proj::objdata::from_json(text.as_bytes(), opt).map_err(err)?;
    w3proj::atomic::write(Path::new(&path), &bin).map_err(err)
}

/// Reads a binary object data file, like one the World Editor exported, as project JSON.
fn objects_import(name: String, path: String) -> CmdResult<String> {
    let opt = w3proj::objdata::kind(&name).ok_or("not an object data file")?;
    let bin = std::fs::read(&path).map_err(err)?;
    let json = w3proj::objdata::to_json(&bin, opt).map_err(err)?;
    String::from_utf8(json).map_err(err)
}

/// One kind's object data (project JSON) in a `.w3o`.
#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) struct W3oPart {
    kind: String,
    text: String,
}

/// Writes all given kinds of object data into one `.w3o` file.
fn w3o_export(parts: Vec<W3oPart>, path: String) -> CmdResult<()> {
    let parts: Vec<(String, String)> = parts.into_iter().map(|p| (p.kind, p.text)).collect();
    let bin = w3proj::w3o::pack_json(&parts).map_err(err)?;
    w3proj::atomic::write(Path::new(&path), &bin).map_err(err)
}

/// Reads a `.w3o` as the project JSON of each kind it holds.
fn w3o_import(path: String) -> CmdResult<Vec<W3oPart>> {
    let bin = std::fs::read(&path).map_err(err)?;
    let parts = w3proj::w3o::unpack_json(&bin).map_err(err)?;
    Ok(parts.into_iter().map(|(kind, text)| W3oPart { kind, text }).collect())
}

/// Validates a codec-backed project file (e.g. `map/war3map.w3i.json`) by
/// encoding it to the archive format, and returns it in canonical form. Runs on the `IN_ORDER` thread (`run`).
fn codec_canonicalize(app: AppHandle, root: String, path: String, text: String) -> CmdResult<String> {
    backend::codec_canonicalize(&root, &path, &text, &user_format_dirs(&app)?)
}

/// Decodes a raw project file (e.g. `map/war3map.doo`) to JSON with the
/// format definitions in effect, for viewers that read either form. Off the UI thread: a big file
/// takes a while to read and decode.
async fn codec_decode(app: AppHandle, root: String, path: String) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || backend::codec_decode(&root, &path, &user_format_dirs(&app)?)).await.map_err(err)?
}

/// Encodes JSON (as produced by `codec_decode`) back to the archive format
/// and writes it to a raw project file (e.g. `map/war3map.doo`). Runs on the `IN_ORDER` thread (`run`).
fn codec_write(app: AppHandle, root: String, path: String, text: String) -> CmdResult<Stamp> {
    backend::codec_write(&root, &path, &text, &user_format_dirs(&app)?)
}

/// The project's trigger tree (`map/triggers/`) in one call, as the app holds it (backend::triggers::read); null without
/// one. Off the UI thread: a big map has thousands of files.
async fn triggers_read(app: AppHandle, root: String) -> CmdResult<Option<backend::triggers::Read>> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::read(&root, &formats)).await.map_err(err)?
}

/// What saving the app's trigger tree would write and remove (backend::triggers::plan): nothing is written.
async fn triggers_plan(app: AppHandle, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::plan(&root, &formats, &save, create.unwrap_or(false)).and_then(|p| backend::triggers::plan_json(&p)))
        .await
        .map_err(err)?
}

/// Check Trigger Tree: what the files of `map/triggers/` get wrong (backend::triggers::check); [] without them.
async fn triggers_check(app: AppHandle, root: String) -> CmdResult<Vec<w3proj::trigger_check::Issue>> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::check(&root, &formats)).await.map_err(err)?
}

/// Check Objects: what the files of `map/objects/` get wrong (backend::objectview::check); [] without them.
async fn objects_check(root: String) -> CmdResult<Vec<w3proj::object_layout::check::Issue>> {
    tauri::async_runtime::spawn_blocking(move || backend::objectview::check(&root)).await.map_err(err)?
}

/// What Check Trigger Tree's fixes ("renumber", "order", "collapse") would write and remove (backend::triggers::fix):
/// nothing is written, the app writes them as one undoable edit.
async fn triggers_fix(app: AppHandle, root: String, fixes: Vec<String>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::fix(&root, &formats, &fixes)).await.map_err(err)?
}

/// Saves the app's trigger tree into `map/triggers/`, only the files whose content changed (backend::triggers::write).
async fn triggers_write(app: AppHandle, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<backend::triggers::Written> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::write(&root, &formats, &save, create.unwrap_or(false))).await.map_err(err)?
}

/// The app's user format folder: `<config>/formats`.
fn user_format_dirs(app: &AppHandle) -> CmdResult<Vec<PathBuf>> {
    Ok(vec![config_dir(app)?.join("formats")])
}

#[derive(Serialize)]
struct FormatInfo {
    name: String,
    description: String,
    files: Vec<String>,
    /// "builtin", or the definition file's path.
    source: String,
    builtin: bool,
}

/// Format definitions in effect for a project (or without one).
fn formats_list(app: AppHandle, root: Option<String>) -> CmdResult<Vec<FormatInfo>> {
    let user = user_format_dirs(&app)?;
    let registry = match root {
        Some(r) => Registry::for_project(Path::new(&r), &user),
        None => Registry::with_formats(&user),
    }
    .map_err(err)?;
    Ok(registry
        .formats()
        .into_iter()
        .map(|f| {
            let d = &f.def;
            let (source, builtin) = match &d.source {
                w3proj::format::Source::Builtin => ("builtin".to_string(), true),
                w3proj::format::Source::File(p) => (p.to_string_lossy().into_owned(), false),
            };
            FormatInfo { name: d.name.clone(), description: d.description.clone(), files: d.files.clone(), source, builtin }
        })
        .collect())
}

/// Copies a built-in definition into `<project>/.w3proj/formats/<name>.json`
/// so it can be edited; returns the new file's path.
fn format_customize(root: String, name: String) -> CmdResult<String> {
    let text = w3proj::format::builtin_text(&name).ok_or_else(|| format!("no built-in format {name:?}"))?;
    let dir = w3proj::format::project_dir(Path::new(&root));
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!("{name}.json"));
    if !exists_checked(&path)? {
        w3proj::atomic::write(&path, text.as_bytes()).map_err(err)?;
    }
    Ok(path.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------- files

fn fs_read_text(path: String) -> CmdResult<String> {
    backend::read_text(Path::new(&path))
}

/// A split terrain's flat file (`backend::flatview`) is written into its subterrains.
fn fs_write_text(path: String, text: String) -> CmdResult<Stamp> {
    backend::write_bytes(Path::new(&path), text.as_bytes())
}

/// Writes the raw request body to the file named by the (URI-encoded) `path`
/// header; binary files skip JSON encoding this way.
/// `check`: whether the page may write the path (scoped.rs); its answer, the path as checked, is what is written.
fn fs_write_bytes(request: tauri::ipc::Request<'_>, check: impl FnOnce(&str) -> CmdResult<String>) -> CmdResult<Stamp> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing path header")?;
    let path = check(&percent_decode(path)?)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw byte body".into());
    };
    backend::write_bytes(Path::new(&path), bytes)
}

/// Decodes `%XX` escapes (as produced by encodeURIComponent).
fn percent_decode(s: &str) -> CmdResult<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(err)?;
            out.push(u8::from_str_radix(hex, 16).map_err(err)?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(err)
}

fn fs_read_bytes(path: String) -> CmdResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(backend::read_bytes(Path::new(&path))?))
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn ShowCursor(show: i32) -> i32;
}

/// Makes the mouse pointer visible before a native dialog opens. With
/// Windows' "hide pointer while typing", the web view hides it on a key
/// press and only shows it again when the mouse moves over the page, which
/// a dialog opened from the keyboard (command palette, shortcut) prevents.
/// The display counter is shared with the dialog (same UI thread).
#[tauri::command]
fn ui_show_cursor(app: AppHandle) -> CmdResult<()> {
    #[cfg(windows)]
    app.run_on_main_thread(|| unsafe {
        let mut count = ShowCursor(1);
        while count < 0 {
            count = ShowCursor(1);
        }
        // It was visible already: undo the extra increment.
        if count > 0 {
            ShowCursor(0);
        }
    })
    .map_err(err)?;
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

// A file path inside `root` (the open project); deleting and renaming go nowhere else.
use backend::inside;

/// The project's folders (forward slashes), the ones without files too; what `project_files`
/// leaves out is left out here.
fn project_folders(root: String) -> CmdResult<Vec<String>> {
    backend::project_folders(Path::new(&root))
}

/// Creates a folder of the project (with the folders above it).
fn fs_mkdir(root: String, path: String) -> CmdResult<()> {
    let target = Path::new(&path);
    // Through any link on the way: a linked folder that leads out of the project gets no folders made in it.
    backend::write_lands_inside(Path::new(&root), target)?;
    std::fs::create_dir_all(target).map_err(|e| format!("{path}: {e}"))
}

/// Removes an empty folder of the project (a folder with anything in it stays: it fails).
fn fs_rmdir(root: String, path: String) -> CmdResult<()> {
    let p = inside(&root, &path)?;
    std::fs::remove_dir(&p).map_err(|e| format!("{}: {e}", p.display()))
}

/// The folders directly below build/campaign-maps (also empty ones, which a map moved out leaves behind); none when
/// there is no such folder.
fn fs_list_held(root: String) -> CmdResult<Vec<String>> {
    let held = Path::new(&root).join("build").join("campaign-maps");
    let Ok(entries) = std::fs::read_dir(&held) else { return Ok(Vec::new()) };
    let mut names: Vec<String> = entries.flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).filter_map(|e| e.file_name().into_string().ok()).collect();
    names.sort();
    Ok(names)
}

/// Deletes a folder below build/campaign-maps with everything in it (removed and replaced chapter maps wait there; a
/// chapter's project has files `fs_delete` refuses). Nothing else goes: the folder itself stays, and so does anything
/// outside it.
fn fs_remove_held(root: String, path: String) -> CmdResult<()> {
    let p = inside(&root, &path)?;
    let held = std::fs::canonicalize(&root).map_err(|e| format!("{root}: {e}"))?.join("build").join("campaign-maps");
    if p == held || !p.starts_with(&held) {
        return Err(format!("{path} isn't a folder below build/campaign-maps"));
    }
    if !p.exists() {
        return Ok(());
    }
    std::fs::remove_dir_all(&p).map_err(|e| format!("{}: {e}", p.display()))
}

/// Deletes a file of the project; empty folders it leaves behind go too (up to the root).
fn fs_delete(root: String, path: String) -> CmdResult<()> {
    // A split project's flat files can't be deleted; its derived files go from the store, the Pathing tool's file from
    // the subterrains (backend::flatview).
    // Checked first: a split project's file outside this project isn't deleted either.
    let p = inside(&root, &path)?;
    if backend::flatview::delete_view(Path::new(&path))? {
        return Ok(());
    }
    std::fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    remove_empty_parents(&root, &p)
}

/// Removes the folders above `file` that are empty now (up to the project root; the project's
/// `map` folder stays even when its last file goes).
fn remove_empty_parents(root: &str, file: &Path) -> CmdResult<()> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let map = root.join("map");
    let mut dir = file.parent().map(Path::to_path_buf);
    while let Some(d) = dir {
        if d == root || d == map || std::fs::remove_dir(&d).is_err() {
            break;
        }
        dir = d.parent().map(Path::to_path_buf);
    }
    Ok(())
}

/// Renames (moves) a file or folder within the project, creating folders as needed. A folder
/// it leaves empty stays, as in VS Code (a delete removes them, `fs_delete`).
fn fs_rename(root: String, from: String, to: String) -> CmdResult<()> {
    backend::flatview::refuse_moving(Path::new(&from))?;
    let src = inside(&root, &from)?;
    // Checked through any link on the way before any folder is created, then again resolved.
    let target = Path::new(&to);
    backend::write_lands_inside(Path::new(&root), target.parent().ok_or_else(|| format!("{to} is outside the project"))?)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let dst = inside(&root, &to)?;
    if exists_checked(&dst)? {
        return Err(format!("{to} already exists"));
    }
    std::fs::rename(&src, &dst).map_err(|e| format!("{}: {e}", src.display()))
}

/// Copies a file (creating folders as needed), without passing its bytes through the webview:
/// imports and exports of large files (maps, campaigns, movies).
async fn fs_copy(from: String, to: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        // A file of a split project that stands for others (backend::flatview: the Pathing tool's backup of its file)
        // is copied by its content.
        if backend::flatview::view_of(Path::new(&from))?.is_some() || backend::flatview::view_of(Path::new(&to))?.is_some() {
            // The Pathing tool's file that can't be assembled (a damaged pathing.txt) is copied as its files are stored.
            let bytes = match backend::read_bytes(Path::new(&from)) {
                Ok(bytes) => bytes,
                Err(e) => backend::flatview::pathing_as_stored(Path::new(&from)).ok().flatten().ok_or_else(|| format!("{from} → {to}: {e}"))?,
            };
            return backend::write_bytes(Path::new(&to), &bytes).map(|_| ());
        }
        if let Some(parent) = Path::new(&to).parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        std::fs::copy(&from, &to).map(|_| ()).map_err(|e| format!("{from} → {to}: {e}"))
    })
    .await
    .map_err(err)?
}

/// Every file below a folder (any folder, for importing), as sorted paths relative to it with
/// `/` separators. Links aren't followed, so a link back up can't make this endless.
async fn fs_list_tree(path: String) -> CmdResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || list_tree(Path::new(&path)))
        .await
        .map_err(err)?
}

/// Whether something is at the path. A path that can't be checked (a folder above it may not be looked
/// into) is an error, never "not there": callers create or write over what they take for absent.
#[tauri::command]
fn fs_exists(path: String) -> CmdResult<bool> {
    backend::exists(Path::new(&path))
}

/// Stray files of the project at `root` (see `strays`): found, never changed.
async fn project_strays(root: String) -> CmdResult<Vec<strays::Stray>> {
    tauri::async_runtime::spawn_blocking(move || strays::scan(Path::new(&root))).await.map_err(err)
}

/// Moves one stray file of the project where it belongs, or deletes it when it is a copy of the file there.
async fn project_fix_stray(root: String, path: String) -> CmdResult<strays::Fixed> {
    tauri::async_runtime::spawn_blocking(move || strays::fix(Path::new(&root), Path::new(&path))).await.map_err(err)?
}

fn reveal_in_explorer(path: String) -> CmdResult<()> {
    reveal_command(&path)?.spawn().map(|_| ()).map_err(err)
}

/// What of `path` is there: the path itself, else the deepest folder above it that is (a split project's flat file
/// is shown by its folder). Only a full path of this computer: a URL or a relative path, which `xdg-open` / `open`
/// would hand to another program or read as an option, and Explorer would take apart at a `"`, is refused.
fn existing_part(path: &str) -> CmdResult<PathBuf> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(format!("{path} isn't a full path on this computer"));
    }
    p.ancestors().find(|a| a.exists()).map(Path::to_path_buf).ok_or_else(|| format!("{path}: nothing of it is there"))
}

/// Shows a file in the system's file manager: selected in Explorer (Windows) and Finder (macOS); on Linux its
/// folder is opened with xdg-open, as there's no common way to select a file. A folder is opened itself.
fn reveal_command(path: &str) -> CmdResult<Command> {
    let path = existing_part(path)?;
    #[cfg(windows)]
    {
        // Explorer only understands backslashes, and needs `/select,"path"` as one
        // raw argument (Rust would quote the whole thing, which it misreads). A path that is there holds no `"`.
        use std::os::windows::process::CommandExt;
        let native = path.to_string_lossy().replace('/', "\\");
        let mut cmd = Command::new("explorer");
        if Path::new(&native).is_file() {
            cmd.raw_arg(format!("/select,\"{native}\""));
        } else {
            cmd.raw_arg(format!("\"{native}\""));
        }
        Ok(cmd)
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if path.is_file() {
            cmd.arg("-R");
        }
        cmd.arg(&path);
        Ok(cmd)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let folder = if path.is_file() { path.parent().unwrap_or(&path) } else { path.as_path() };
        let mut cmd = Command::new("xdg-open");
        cmd.arg(folder);
        Ok(cmd)
    }
}

// ---------------------------------------------------------------- settings & extensions

fn config_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    let dir = chosen_config_dir(std::env::var_os("W3PROJ_CONFIG_DIR"), || app.path().app_config_dir().map_err(err))?;
    std::fs::create_dir_all(dir.join("extensions")).map_err(err)?;
    Ok(dir)
}

/// The settings folder: W3PROJ_CONFIG_DIR when set (two smoke-test apps of one build run side by side, each with its
/// own settings: app-smoke.mjs --part), else the system's folder for the app's identifier.
fn chosen_config_dir(over: Option<std::ffi::OsString>, system: impl FnOnce() -> CmdResult<PathBuf>) -> CmdResult<PathBuf> {
    match over {
        Some(dir) if !dir.is_empty() => Ok(PathBuf::from(dir)),
        _ => system(),
    }
}

#[derive(Serialize)]
struct Paths {
    config_dir: String,
    settings: String,
    user_extensions: String,
    user_guides: String,
}

#[tauri::command]
fn app_paths(app: AppHandle) -> CmdResult<Paths> {
    let dir = config_dir(&app)?;
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    Ok(Paths {
        settings: s(dir.join("settings.json")),
        user_extensions: s(dir.join("extensions")),
        user_guides: s(dir.join("guides")),
        config_dir: s(dir),
    })
}

/// Removes a user's guide, or their rules for a built-in one. A topic is a plain name, so nothing else can go.
#[tauri::command]
fn guide_remove(app: AppHandle, topic: String) -> CmdResult<()> {
    if topic.is_empty() || !topic.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' ')) {
        return Err(format!("{topic:?} is no guide"));
    }
    let path = config_dir(&app)?.join("guides").join(format!("{topic}.md"));
    if path.exists() {
        std::fs::remove_file(&path).map_err(err)?;
    }
    Ok(())
}

/// User extensions (config dir) plus project-local ones
/// (`<project>/.w3proj/extensions`) of a trusted project.
fn extensions_scan(app: AppHandle, project_root: Option<String>) -> CmdResult<Vec<extensions::ExternalExtension>> {
    let mut out = Vec::new();
    extensions::scan(&config_dir(&app)?.join("extensions"), "user", &mut out);
    // A project's own extensions only when the user trusts that folder (Workspace Trust): its code runs with the app's
    // rights. Untrusted, never asked, or a trust file that can't be read: they aren't listed.
    if let Some(root) = project_root {
        if extensions::trusted(&config_dir(&app)?, &root) == Ok(Some(true)) {
            extensions::scan(&extensions::project_dir(Path::new(&root)), "project", &mut out);
        }
    }
    Ok(out)
}

#[derive(Serialize)]
struct TrustState {
    /// The user's answer for this folder; null when never asked.
    trusted: Option<bool>,
    /// Whether the project has extensions of its own (a project without any is never asked).
    extensions: bool,
}

/// Workspace Trust of a project root: the stored answer and whether there is anything to trust. A trust file that can't
/// be read is an error (the page takes it for "not trusted" and asks nothing).
fn workspace_trust(app: AppHandle, root: String) -> CmdResult<TrustState> {
    Ok(TrustState { trusted: extensions::trusted(&config_dir(&app)?, &root)?, extensions: extensions::project_has_extensions(Path::new(&root)) })
}

/// Stores the user's Workspace Trust answer for a project root (in the settings folder, not the project); the page calls
/// it through `scoped::workspace_trust_set`, which asks the user before trusting.
fn workspace_trust_set(app: AppHandle, root: String, trusted: bool) -> CmdResult<()> {
    extensions::set_trusted(&config_dir(&app)?, &root, trusted)
}

// ---------------------------------------------------------------- game data (CASC)
//
// The game commands are `async` and do their work in `blocking`: opening the storage and decompressing a file take
// long, and on an async worker they held the other async commands.

/// The opened game storage, keyed by install folder (backend::GameCache). Shared with the fast transfer's server.
#[derive(Default)]
struct Game(Arc<backend::GameCache>);

/// The fast game file transfer's server (backend::fastgame), while `game.fastTransfer` is on.
#[derive(Default)]
struct FastGame(Mutex<Option<backend::fastgame::Server>>);

/// Where the page fetches game files from. The token is for the page only: never print it.
#[derive(Serialize)]
struct FastGameEndpoint {
    port: u16,
    token: String,
}

/// The origin a page's requests carry (`tauri://localhost`, `http://tauri.localhost`, the dev server's): scheme, host
/// and port as written (the url crate calls a custom scheme's origin opaque).
fn page_origin(url: &tauri::Url) -> CmdResult<String> {
    let host = url.host_str().ok_or_else(|| format!("the page's address has no host: {}", url.scheme()))?;
    Ok(match url.port() {
        Some(p) => format!("{}://{host}:{p}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    })
}

/// `on`: starts the fast transfer's server (once; again after a stop) and says where it is, for pages of this
/// webview's origin only. Off: stops it, closing its port. Off by default; the page asks when `game.fastTransfer` is on.
#[tauri::command]
fn game_fast_transfer(webview: tauri::Webview, game: State<'_, Game>, fast: State<'_, FastGame>, on: bool) -> CmdResult<Option<FastGameEndpoint>> {
    let mut slot = fast.0.lock().unwrap_or_else(|e| e.into_inner());
    if !on {
        if let Some(mut server) = slot.take() {
            server.stop();
        }
        return Ok(None);
    }
    let origin = page_origin(&webview.url().map_err(err)?)?;
    if slot.as_ref().is_some_and(|s| s.origin() != origin) {
        if let Some(mut old) = slot.take() {
            old.stop();
        }
    }
    if slot.is_none() {
        let source: Arc<dyn backend::fastgame::GameSource> = game.0.clone();
        *slot = Some(backend::fastgame::Server::start(source, &origin, Default::default()).map_err(|e| format!("fast game transfer: {e}"))?);
    }
    let server = slot.as_ref().expect("started above");
    Ok(Some(FastGameEndpoint { port: server.port(), token: server.token().to_string() }))
}

/// Files the fast transfer served since it started (0 while it's off): the app smoke's proof the page used it.
#[tauri::command]
fn game_fast_transfer_served(fast: State<'_, FastGame>) -> u64 {
    fast.0.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(0, |s| s.served())
}

fn game_data(state: &Game, install: &str) -> CmdResult<Arc<casc::GameData>> {
    state.0.get(install)
}

use backend::{mode, tileset_letter, GameInfo};

/// Warcraft III installs in the usual places (Windows default folders; Steam, Lutris and Wine prefixes on
/// Linux), newest build first. Reads only each one's .build.info.
async fn game_find() -> CmdResult<Vec<gamefind::FoundGame>> {
    blocking(|| {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        Ok(gamefind::find(home.as_deref()))
    })
    .await
}

/// The game's `Maps` folder for the player's own maps (gamefind::user_folder), which its Custom Game lists. The
/// folder itself may not exist yet; packing into it makes it.
fn game_maps_folder(app: AppHandle, install: String) -> CmdResult<String> {
    let documents = app.path().document_dir().ok();
    let dir = gamefind::user_folder(Path::new(&install), documents.as_deref())?;
    Ok(dir.join("Maps").to_string_lossy().into_owned())
}

async fn game_info(state: State<'_, Game>, install: String) -> CmdResult<GameInfo> {
    let cache = state.0.clone();
    blocking(move || Ok(backend::game_info(&*cache.get(&install)?))).await
}

/// Newline-separated full paths of every stored file (one string keeps the
/// IPC payload small for ~90k entries).
async fn game_list(state: State<'_, Game>, install: String) -> CmdResult<String> {
    let cache = state.0.clone();
    blocking(move || Ok(backend::game_list(&*cache.get(&install)?))).await
}

/// Resolves a plain path (`Units\UnitData.slk`) to the stored full path.
async fn game_resolve(state: State<'_, Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<Option<String>> {
    let cache = state.0.clone();
    blocking(move || backend::game_resolve(&*cache.get(&install)?, &path, &mode_name, &tileset)).await
}

/// `game_resolve` for many paths in one call (the Problems checks look up thousands): the stored
/// full path of each, or null, in the order given.
async fn game_resolve_many(state: State<'_, Game>, install: String, paths: Vec<String>, mode_name: String, tileset: Option<String>) -> CmdResult<Vec<Option<String>>> {
    let cache = state.0.clone();
    blocking(move || {
        let g = cache.get(&install)?;
        let mode = mode(&mode_name)?;
        let tileset = tileset_letter(&tileset);
        Ok(paths.iter().map(|p| g.resolve(p, mode, tileset).map(str::to_string)).collect())
    })
    .await
}

/// Reads a full path (`War3.w3mod:…`) as-is, or resolves a plain path.
async fn game_read(state: State<'_, Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<tauri::ipc::Response> {
    let cache = state.0.clone();
    let bytes = blocking(move || backend::game_read(&*cache.get(&install)?, &path, &mode_name, &tileset)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

// ---------------------------------------------------------------- World Editor & game

fn modified(p: &Path) -> Option<SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

/// Launches an executable with `-launch -loadfile <map>` and `extra` arguments. `-launch`
/// makes the Reforged binaries start directly instead of bouncing to the launcher.
fn launch(exe: &str, map: &str, extra: &[&str]) -> CmdResult<std::process::Child> {
    if !Path::new(exe).exists() {
        return Err(format!("not found: {exe} (check settings)"));
    }
    let args: Vec<String> = ["-launch", "-loadfile", map].iter().chain(extra).map(|s| s.to_string()).collect();
    program(exe, args)?
        .current_dir(Path::new(exe).parent().unwrap_or(Path::new(".")))
        .spawn()
        .map_err(err)
}

fn program(exe: &str, args: Vec<String>) -> CmdResult<Command> {
    backend::tools::program(exe, args)
}

/// The program that stands in for the World Editor's start when `W3PROJ_WE_LAUNCH` names one (`value`), only in a build
/// where `honoured` (test builds: `cfg!(debug_assertions)`); else None, and the editor starts as always. For app-smoke's
/// `worldEditorReal`: `app/scripts/we-launch.mjs` (through a wrapper) starts the real editor inside we-drive's sandbox
/// (own display, no network, the game's files read-only), which the app's own start can't (a slot's farm isn't in a
/// Steam prefix). A release build ignores the variable, so nobody can be talked into setting it to run something else.
fn we_launch_hook(value: Option<std::ffi::OsString>, honoured: bool) -> Option<PathBuf> {
    value.filter(|v| honoured && !v.is_empty()).map(PathBuf::from)
}

/// The World Editor's start: the hook with the arguments the editor would get (`-launch -loadfile <map>`, paths as on
/// this machine: the hook turns them into Wine's), else `launch`. Either way a child the caller waits on, so the
/// editor's end (the hook ends with it) ends the "● World Editor" mark.
fn launch_world_editor(exe: &str, map: &str, hook: Option<PathBuf>) -> CmdResult<std::process::Child> {
    match hook {
        Some(hook) => world_editor_hook_command(&hook, map).spawn().map_err(|e| format!("W3PROJ_WE_LAUNCH {}: {e}", hook.display())),
        None => launch(exe, map, &[]),
    }
}

/// The program whose prefix gets its idle Wine server ended after the World Editor exits (proton::end_idle_server_of):
/// the configured editor, unless the hook started it (elsewhere: the configured editor's prefix is the user's and
/// this run didn't use it).
#[cfg_attr(not(any(unix, test)), allow(dead_code))]
fn idle_server_exe_after_editor<'a>(exe: &'a str, hook: Option<&Path>) -> Option<&'a Path> {
    hook.is_none().then(|| Path::new(exe))
}

fn world_editor_hook_command(hook: &Path, map: &str) -> Command {
    let mut cmd = Command::new(hook);
    cmd.args(["-launch", "-loadfile", map]);
    cmd
}

/// Whether the app's sound is muted for this run (`W3PROJ_MUTE` set to anything but empty or 0): the tests start it so.
fn mute_flag(value: Option<std::ffi::OsString>) -> bool {
    value.is_some_and(|v| !v.is_empty() && v != "0")
}

#[tauri::command]
fn audio_muted() -> bool {
    mute_flag(std::env::var_os("W3PROJ_MUTE"))
}

/// Opens a map in the World Editor and watches it. Every time the editor
/// saves, `w3://map-saved` is emitted so the UI can sync the project.
/// Run in `blocking` by scoped::world_editor_open: on Linux the start through Proton looks through /proc and compares
/// graphics DLLs (proton.rs).
pub(crate) fn world_editor_start(app: AppHandle, exe: String, map: String, root: String) -> CmdResult<()> {
    let hook = we_launch_hook(std::env::var_os("W3PROJ_WE_LAUNCH"), cfg!(debug_assertions));
    // The hook (test builds) starts its own program, not `exe`.
    if hook.is_none() {
        configured_program(&app, &exe, Program::WorldEditor)?;
    }
    #[cfg(unix)]
    let hooked = hook.clone();
    let mut child = launch_world_editor(&exe, &map, hook)?;
    let map_path = PathBuf::from(&map);
    app.state::<Watches>().0.lock().unwrap().push(map_path.clone());
    std::thread::spawn(move || {
        let mut last = modified(&map_path);
        loop {
            std::thread::sleep(Duration::from_millis(1000));
            let exited = !matches!(child.try_wait(), Ok(None));
            let now = modified(&map_path);
            if now != last {
                last = now;
                // Give the editor a moment to finish writing.
                std::thread::sleep(Duration::from_millis(1500));
                last = modified(&map_path).or(last);
                let _ = app.emit("w3://map-saved", serde_json::json!({ "map": map, "root": root }));
            }
            if exited {
                let _ = app.emit("w3://world-editor-exited", serde_json::json!({ "map": map, "root": root }));
                let w = app.state::<Watches>();
                w.0.lock().unwrap().retain(|p| p != &map_path);
                // A Wine server with nothing but its services left in the prefix is ended, as after tool_run; not
                // after the hook, which ran the editor elsewhere.
                #[cfg(unix)]
                if let Some(exe) = idle_server_exe_after_editor(&exe, hooked.as_deref()) {
                    proton::end_idle_server_of(exe);
                }
                break;
            }
        }
    });
    Ok(())
}

/// Starts the game with the map as the World Editor's Test Map does (seen on 3.0.1): normal
/// difficulty, the "WorldEdit" test profile (not the player's own), a fixed random seed.
/// Unlike the World Editor, which Battle.net starts with its session, the game asks for a
/// login when this app wasn't started by Battle.net.
/// `args`: the Test Map options as flags (map-project/testmap.ts builds them from the settings); without them
/// the defaults above. Only the World Editor's Test Map flags are let through.
/// Run in `blocking` by scoped::game_test_map, as `world_editor_start`.
pub(crate) fn game_test_start(app: AppHandle, exe: String, map: String, args: Option<Vec<String>>) -> CmdResult<()> {
    let args = args.unwrap_or_else(|| ["-mapdiff", "1", "-testmapprofile", "WorldEdit", "-fixedseed", "1"].map(String::from).to_vec());
    check_test_map_args(&args)?;
    configured_program(&app, &exe, Program::Game)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // The game isn't waited on, but the Wine server it leaves in the prefix is ended after it (proton.rs).
    let child = launch(&exe, &map, &args)?;
    #[cfg(unix)]
    proton::end_idle_server_after(PathBuf::from(&exe), child);
    #[cfg(not(unix))]
    drop(child);
    Ok(())
}

/// The programs the backend starts from a path, each as the user's settings name it (settings.rs).
#[derive(Clone, Copy)]
enum Program {
    WorldEditor,
    Game,
    JassHelper,
}

/// Ok when `exe` is the program of this kind the user's own settings (settings.json, not a project's, not the page's
/// call) name: worldEditor.path, game.path or vjass.jassHelper, or its default in game.installDir. A program that isn't
/// there fails as `launch` says it, so the message points at the settings.
fn configured_program(app: &AppHandle, exe: &str, which: Program) -> CmdResult<()> {
    if !Path::new(exe).exists() {
        return Err(format!("not found: {exe} (check settings)"));
    }
    allowed_program(&settings::read(&config_dir(app)?), exe, which)
}

fn allowed_program(values: &serde_json::Map<String, Value>, exe: &str, which: Program) -> CmdResult<()> {
    let programs = settings::programs(values);
    let (allowed, what, key) = match which {
        Program::WorldEditor => (&programs.world_editor, "World Editor", "worldEditor.path"),
        Program::Game => (&programs.game, "game", "game.path"),
        Program::JassHelper => (&programs.jass_helper, "JassHelper", "vjass.jassHelper"),
    };
    if settings::same_program(Path::new(exe), allowed) {
        Ok(())
    } else {
        Err(format!("{exe} isn't the {what} your settings name ({key}, else in game.installDir): Studio starts no other program"))
    }
}

/// Whether `args` are Test Map flags the World Editor passes, each with a value it allows (a profile is any name
/// that doesn't look like a flag): nothing else reaches the game's command line.
fn check_test_map_args(args: &[String]) -> CmdResult<()> {
    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let value = args.get(i + 1).map(String::as_str);
        let ok = match flag {
            "-nowfpause" => { i += 1; continue; }
            "-windowmode" => matches!(value, Some("windowed" | "windowedfullscreen" | "fullscreen")),
            "-hd" => matches!(value, Some("0" | "1" | "2")),
            "-teen" => matches!(value, Some("0" | "1")),
            "-mapdiff" => matches!(value, Some("0" | "1" | "2" | "3")),
            "-fixedseed" => matches!(value, Some("0" | "1")),
            "-testmapprofile" => value.is_some_and(|v| !v.is_empty() && !v.starts_with('-') && !v.contains('"')),
            _ => false,
        };
        if !ok {
            return Err(format!("Test Map: {flag} {} isn't a Test Map option the game takes", value.unwrap_or("")));
        }
        i += 2;
    }
    Ok(())
}

/// Runs an external program (e.g. a script compiler a language extension uses, like the game's
/// JassHelper) in `cwd` and waits for it to exit; no console window, output captured (backend::tools::run).
async fn tool_run(app: AppHandle, exe: String, args: Vec<String>, cwd: String, guard: Option<toolrun::Guard>) -> CmdResult<toolrun::ToolResult> {
    // git (Source Control) by its name, found on PATH, only its subcommands (backend::tools::check_git_args); else only
    // the JassHelper the settings name.
    if exe != "git" {
        configured_program(&app, &exe, Program::JassHelper)?;
    }
    tauri::async_runtime::spawn_blocking(move || backend::tools::run(&exe, args, &cwd, guard.as_ref())).await.map_err(err)?
}

// ---------------------------------------------------------------- git

/// Runs git in `root` (no console window; git from PATH with backend::tools::git_safety): stdout, or git's message on
/// failure.
fn git(root: &str, args: &[&str]) -> CmdResult<Vec<u8>> {
    let mut cmd = backend::tools::git_command(Path::new(root))?;
    cmd.args(args);
    let out = cmd.output().map_err(|e| format!("git: {e} (is git installed and on PATH?)"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

#[derive(Serialize)]
struct GitChange {
    /// Project-relative, forward slashes.
    path: String,
    /// "M" modified, "A" added, "D" deleted, "R" renamed, "U" untracked, "C" conflict.
    status: String,
    /// Renames: the old path.
    from: Option<String>,
}

#[derive(Serialize)]
struct GitStatus {
    branch: String,
    /// The repository's folder, when the project is a subfolder of it (else empty).
    outer_repo: String,
    changes: Vec<GitChange>,
}

/// The project's uncommitted changes (it may sit anywhere inside a repository); None when it
/// isn't in one.
async fn git_status(root: String) -> CmdResult<Option<GitStatus>> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(prefix) = git(&root, &["rev-parse", "--show-prefix"]) else { return Ok(None) };
        let prefix = String::from_utf8_lossy(&prefix).trim().to_string();
        let outer_repo = if prefix.is_empty() {
            String::new()
        } else {
            git(&root, &["rev-parse", "--show-toplevel"]).map(|t| String::from_utf8_lossy(&t).trim().to_string()).unwrap_or_default()
        };
        let branch = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .map(|b| String::from_utf8_lossy(&b).trim().to_string())
            .unwrap_or_default();
        let out = git(&root, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."])?;
        let text = String::from_utf8_lossy(&out);
        let rel = |p: &str| p.strip_prefix(&prefix).unwrap_or(p).to_string();
        let mut changes = Vec::new();
        let mut parts = text.split('\0').filter(|s| !s.is_empty());
        while let Some(entry) = parts.next() {
            if entry.len() < 4 {
                continue;
            }
            let (x, y) = (entry.as_bytes()[0] as char, entry.as_bytes()[1] as char);
            let path = rel(&entry[3..]);
            // Renames and copies are followed by the old path.
            let from = if matches!(x, 'R' | 'C') { parts.next().map(rel) } else { None };
            let status = match (x, y) {
                ('?', _) => "U",
                ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => "C",
                (_, 'D') | ('D', _) => "D",
                ('R', _) => "R",
                ('A', _) => "A",
                _ => "M",
            };
            changes.push(GitChange { path, status: status.into(), from });
        }
        Ok(Some(GitStatus { branch, outer_repo, changes }))
    })
    .await
    .map_err(err)?
}

/// A committed file's bytes as text: lossless text (w3proj::lossless, as the editors read a string table or
/// map script in an old code page) when `lossless`, else UTF-8 or "binary file".
fn shown_text(bytes: Vec<u8>, lossless: bool) -> CmdResult<String> {
    if lossless {
        return Ok(w3proj::lossless::decode(&bytes));
    }
    String::from_utf8(bytes).map_err(|_| "binary file".to_string())
}

/// A project file as committed in HEAD: its text, or None when HEAD doesn't have it. Fails for
/// files that aren't UTF-8 text, unless `lossless` (see `shown_text`).
async fn git_show(root: String, path: String, rev: Option<String>, lossless: Option<bool>) -> CmdResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let spec = git_spec(rev.as_deref(), &path)?;
        if git(&root, &["cat-file", "-e", &spec]).is_err() {
            return Ok(None);
        }
        let bytes = git(&root, &["show", &spec])?;
        shown_text(bytes, lossless == Some(true)).map(Some)
    })
    .await
    .map_err(err)?
}

/// `<rev>:./<path>`, a file of the project (the folder git runs in) in a commit or the index: a path that climbs out of
/// the project (`..`, a leading `/`) is refused, as it would read the outer repository's files, and so is a revision
/// git would take for an option.
fn git_spec(rev: Option<&str>, path: &str) -> CmdResult<String> {
    let rev = rev.unwrap_or("HEAD");
    if rev.is_empty() || rev.starts_with('-') {
        return Err(format!("{rev}: not a revision"));
    }
    // On Linux a `\` is part of a file name.
    let seps: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    if path.starts_with(seps) || path.split(seps).any(|c| c == "..") {
        return Err(format!("{path} is outside the project"));
    }
    Ok(format!("{rev}:./{path}"))
}

/// Size of a file in HEAD (for binary files), or None.
async fn git_size(root: String, path: String, rev: Option<String>) -> CmdResult<Option<u64>> {
    tauri::async_runtime::spawn_blocking(move || {
        let spec = git_spec(rev.as_deref(), &path)?;
        Ok(git(&root, &["cat-file", "-s", &spec]).ok().and_then(|b| String::from_utf8_lossy(&b).trim().parse().ok()))
    })
    .await
    .map_err(err)?
}

/// A new empty folder in the system's temp folder, for one tool run's input and output files.
#[tauri::command]
fn tool_temp_dir() -> CmdResult<String> {
    backend::tools::temp_dir()
}

#[tauri::command]
fn watched_maps(watches: State<Watches>) -> Vec<String> {
    watches
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Commands that run on one thread of their own (`backend::serial`), one at a time in the order they come, instead of
/// on the main thread: Tauri runs a command that isn't `async` on the main thread, which held the window while these
/// encode, and an `async` one in a pool, where two calls may run side by side and end in either order. The main thread
/// hands them over as they come (`run`), so they still start and end in that order, as on the main thread: two writes
/// of one file land in the order they were asked for (the page's write queue waits for each anyway,
/// `WorkspaceService.queued`). Which answer reaches the page first was never certain: a big one takes longer to get there
/// (app-smoke `inOrderOffMain`). Each stays a plain function, so its answer and its errors are as before.
/// The file commands that read, write, hash or walk the disk are here too (app-smoke `fileCommandsOffMain`): on the
/// main thread a big file's hash or a big project's walk held the window, and here they keep the order they had there,
/// with each other and with the codec's writes (a read asked for after a write reads what it wrote).
const IN_ORDER: &[&str] = &[
    "codec_write",
    "codec_canonicalize",
    "objects_canonicalize",
    "project_create",
    "fs_read_text",
    "fs_write_text",
    "fs_write_bytes",
    "fs_read_bytes",
    "fs_stat",
    "fs_stat_hashed",
    "fs_exists",
    "fs_mkdir",
    "fs_rmdir",
    "fs_list_held",
    "fs_remove_held",
    "fs_delete",
    "fs_rename",
    "project_files",
    "project_files_partial",
    "project_folders",
    "objects_export",
    "objects_import",
    "w3o_export",
    "w3o_import",
    "format_customize",
];

/// Whether `command` runs on the `IN_ORDER` thread.
fn in_order(command: &str) -> bool {
    IN_ORDER.contains(&command)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let in_order_thread = backend::serial::Serial::new("w3proj-in-order").expect("cannot start the commands' thread");
    let on_exit = in_order_thread.clone();
    let handler: Arc<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Arc::new(tauri::generate_handler![
            scoped::project_open,
            audio_muted,
            path_normalize,
            fs_stat,
            scoped::fs_stat_hashed,
            scoped::project_files,
            scoped::project_files_partial,
            scoped::project_folders,
            scoped::project_unpack,
            scoped::project_create,
            ui_show_cursor,
            scoped::project_pack,
            scoped::derived_sources,
            scoped::derived_record,
            scoped::script_state,
            scoped::script_sources,
            scoped::script_record,
            scoped::script_set_mode,
            scoped::terrain_split,
            scoped::terrain_create,
            scoped::terrain_convert_on_open,
            scoped::terrain_merge_hook,
            scoped::terrain_relayout,
            scoped::terrain_relayout_undo,
            scoped::terrain_relayout_preview,
            scoped::terrain_split_preview,
            scoped::terrain_id_layout,
            scoped::terrain_check,
            scoped::terrain_fix_ids,
            scoped::terrain_fix_ranges,
            scoped::terrain_whole,
            scoped::triggers_read,
            scoped::triggers_plan,
            scoped::triggers_write,
            scoped::triggers_check,
            scoped::objects_check,
            scoped::triggers_fix,
            scoped::terrain_open_state,
            scoped::terrain_reach_doodads,
            scoped::terrain_set_open,
            objects_canonicalize,
            scoped::objects_export,
            scoped::objects_import,
            scoped::w3o_export,
            scoped::w3o_import,
            scoped::codec_canonicalize,
            scoped::codec_decode,
            scoped::codec_write,
            scoped::formats_list,
            scoped::format_customize,
            guide_remove,
            scoped::fs_read_text,
            scoped::fs_write_text,
            scoped::fs_write_bytes,
            scoped::fs_delete,
            scoped::fs_mkdir,
            scoped::fs_rmdir,
            scoped::fs_remove_held,
            scoped::fs_list_held,
            scoped::fs_rename,
            scoped::fs_copy,
            scoped::fs_list_tree,
            scoped::fs_read_bytes,
            fs_exists,
            scoped::project_strays,
            scoped::project_fix_stray,
            scoped::reveal_in_explorer,
            app_paths,
            scoped::extensions_scan,
            scoped::dialog_open,
            scoped::dialog_save,
            scoped::workspace_trust,
            scoped::workspace_trust_set,
            scoped::settings_write,
            scoped::world_editor_open,
            scoped::game_test_map,
            scoped::tool_run,
            scoped::git_status,
            scoped::git_show,
            scoped::git_size,
            tool_temp_dir,
            watched_maps,
            scoped::project_watch,
            watcher::project_unwatch,
            scoped::game_find,
            scoped::game_maps_folder,
            scoped::game_info,
            scoped::game_list,
            scoped::game_resolve,
            scoped::game_resolve_many,
            scoped::game_read,
            game_fast_transfer,
            game_fast_transfer_served,
            mcp::mcp_serve,
            mcp::mcp_respond,
            mcp::mcp_progress,
            mcp::mcp_bridge_path,
            mcpclients::mcp_clients,
            mcpclients::mcp_client_setup,
        ]);
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Watches::default())
        .manage(watcher::ProjectWatch::default())
        .manage(Game::default())
        .manage(FastGame::default())
        .manage(mcp::Mcp::default())
        .manage(scope::Scope::default())
        // What the page reaches on disk from the start (scope.rs): the settings folder and the app's temp folder (a tool
        // run's files); in a test build also the folders W3PROJ_SCOPE_EXTRA names.
        .setup(|app| {
            let scope = app.state::<scope::Scope>();
            let config = config_dir(app.handle())?;
            scope.allow_folder(&config);
            // Read by the page, written only through settings_write and workspace_trust_set (scoped.rs).
            scope.protect(&config.join("settings.json"));
            scope.protect(&extensions::trust_file(&config));
            // One that isn't safe to use (w3proj::studio_temp) isn't reached: a tool run then says why.
            if let Ok(temp) = w3proj::studio_temp() {
                scope.allow_folder(&temp);
            }
            for extra in scope::extra_folders(std::env::var_os("W3PROJ_SCOPE_EXTRA"), cfg!(debug_assertions)) {
                scope.allow_folder(&extra);
            }
            Ok(())
        })
        // Called on the main thread as each command comes, so the `IN_ORDER` thread gets them in that order.
        .invoke_handler(move |invoke| {
            if !in_order(invoke.message.command()) {
                return handler(invoke);
            }
            let resolver = invoke.resolver.clone();
            let handler = handler.clone();
            if !in_order_thread.run(move || {
                handler(invoke);
            }) {
                resolver.reject("W3Proj Studio is closing");
            }
            true
        })
        .build(tauri::generate_context!())
        .expect("error while running W3Proj Studio")
        .run(move |app, event| {
            if let tauri::RunEvent::Exit = event {
                // A write under way (or asked for before the close) lands whole before the process ends; none starts after.
                on_exit.close();
                // The fast transfer's port closes with the app (the process ending would close it too).
                if let Some(mut server) = app.state::<FastGame>().0.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    server.stop();
                }
            }
        });
}

#[cfg(test)]
mod off_main_tests {
    use super::*;

    #[test]
    fn blocking_work_runs_on_another_thread_and_passes_its_answer_and_errors_on() {
        let caller = std::thread::current().id();
        let ran = tauri::async_runtime::block_on(blocking(move || Ok(std::thread::current().id()))).unwrap();
        assert_ne!(ran, caller);
        let failed: CmdResult<()> = tauri::async_runtime::block_on(blocking(|| Err("refused".to_string())));
        assert_eq!(failed, Err("refused".to_string()));
    }

    #[test]
    fn the_file_commands_run_in_order_off_the_main_thread_and_quick_ones_stay() {
        for command in ["fs_write_text", "fs_write_bytes", "fs_read_text", "fs_read_bytes", "fs_stat_hashed", "project_files", "fs_delete", "fs_rename", "codec_write"] {
            assert!(in_order(command), "{command}");
        }
        // The app-smoke checks' probe of the main thread (inOrderOffMain, fileCommandsOffMain) stays there.
        assert!(!in_order("audio_muted"));
    }
}

#[cfg(test)]
mod fs_tests {
    use super::*;

    fn project() -> (PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("w3proj-fs-test-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(dir.join("map/sub")).unwrap();
        std::fs::write(dir.join("map/sub/a.txt"), b"a").unwrap();
        let root = dir.to_string_lossy().into_owned();
        (dir, root)
    }
    /// Unique within this run: the tests run side by side, and a shared folder gets deleted under one.
    fn rand_suffix() -> usize {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn on_linux_a_file_is_shown_by_opening_its_folder_with_xdg_open() {
        let (dir, root) = project();
        let file = dir.join("map/sub/a.txt");
        let cmd = reveal_command(&file.to_string_lossy()).unwrap();
        assert_eq!(cmd.get_program(), "xdg-open");
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [dir.join("map/sub").as_os_str()]);
        let cmd = reveal_command(&root).unwrap();
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [dir.as_os_str()]);
        // A file that isn't there (a split project's flat file): its folder that is.
        let cmd = reveal_command(&dir.join("map/sub/gone/x.txt").to_string_lossy()).unwrap();
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [dir.join("map/sub").as_os_str()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A folder of the project linked to one outside it: making a folder in it, or moving a file into it, is refused
    /// before anything is made out there; deleting a file of another project (named with this one's root) is refused
    /// before the split project's views are asked. Inside the project all three work as before.
    #[cfg(unix)]
    #[test]
    fn folders_files_and_deletes_stay_inside_the_project_through_links() {
        let (dir, root) = project();
        let outside = dir.with_extension("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("map/link")).unwrap();
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        assert!(fs_mkdir(root.clone(), s(dir.join("map/link/made"))).is_err());
        assert!(!outside.join("made").exists(), "no folder made outside");
        assert!(fs_rename(root.clone(), s(dir.join("map/sub/a.txt")), s(dir.join("map/link/deeper/a.txt"))).is_err());
        assert!(!outside.join("deeper").exists(), "no folder made outside");
        assert!(dir.join("map/sub/a.txt").is_file(), "the file stays");
        // Another project, whose map script is generated (kept in its store): this project's fs_delete leaves it.
        let other = outside.join("other");
        let triggers = other.join("map/triggers");
        std::fs::create_dir_all(&triggers).unwrap();
        std::fs::write(other.join(w3proj::project::MANIFEST), b"format = 1\n").unwrap();
        std::fs::write(triggers.join("triggers.json"), b"{\"script\": \"generated\"}\n").unwrap();
        let stored = w3proj::derived::store_dir(&other).join("war3map.j");
        std::fs::create_dir_all(stored.parent().unwrap()).unwrap();
        std::fs::write(&stored, b"// generated").unwrap();
        let script = other.join("map/war3map.j");
        assert_eq!(backend::flatview::script_of(&script), Ok(Some(stored.clone())), "control: the script is the store's file");
        assert!(fs_delete(root.clone(), s(script)).is_err());
        assert!(stored.exists(), "another project's stored script stays");
        // Inside: as before.
        fs_mkdir(root.clone(), s(dir.join("map/new/deeper"))).unwrap();
        fs_rename(root.clone(), s(dir.join("map/sub/a.txt")), s(dir.join("map/new/b/a.txt"))).unwrap();
        fs_delete(root.clone(), s(dir.join("map/new/b/a.txt"))).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&outside).unwrap();
    }

    /// Only a full path of this computer is shown: a URL or a relative path (xdg-open / open would hand it to a
    /// browser, or read `-x` as an option) is refused before anything starts.
    #[test]
    fn reveal_refuses_what_isnt_a_path_of_this_computer() {
        for bad in ["https://example.invalid/x", "--help", "map/a.txt", ""] {
            assert!(reveal_command(bad).is_err(), "{bad}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn on_linux_a_windows_program_outside_a_steam_prefix_is_refused_and_others_run_as_they_are() {
        let e = program("/home/u/Games/battlenet/drive_c/Warcraft III/World Editor.exe", vec![]).unwrap_err();
        assert!(e.contains("Steam"), "{e}");
        let cmd = program("git", vec!["status".into()]).unwrap();
        assert_eq!(cmd.get_program(), "git");
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["status"]);
    }

    #[test]
    fn a_mapped_drive_keeps_its_spelling_and_its_root_separator() {
        assert_eq!(keep_spelling(r"Z:\"), r"Z:\");
        assert_eq!(keep_spelling("Z:/"), r"Z:\");
        assert_eq!(keep_spelling(r"Z:"), r"Z:\");
        assert_eq!(keep_spelling(r"Z:\maps\p\"), r"Z:\maps\p");
        assert_eq!(keep_spelling("Z:/maps/p"), "Z:/maps/p");
    }

    /// git_show and git_size read the project's files only: in a project that is a folder of a bigger repository, a
    /// path climbing out (`..`) is refused, and so is a revision git would take for an option; the project's own
    /// files are read as before.
    #[test]
    fn git_show_reads_only_the_project_s_files() {
        let (dir, _) = project();
        let proj = dir.join("proj");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(dir.join("secret.txt"), b"outer").unwrap();
        std::fs::write(proj.join("a.txt"), b"inner").unwrap();
        let git = |args: &[&str]| {
            let o = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).current_dir(&dir).output().unwrap();
            assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        };
        git(&["init", "-q"]);
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "one"]);
        let root = proj.to_string_lossy().into_owned();
        let show = |path: &str, rev: Option<&str>| tauri::async_runtime::block_on(git_show(root.clone(), path.into(), rev.map(Into::into), None));
        let size = |path: &str, rev: Option<&str>| tauri::async_runtime::block_on(git_size(root.clone(), path.into(), rev.map(Into::into)));
        assert_eq!(show("a.txt", None), Ok(Some("inner".into())));
        assert_eq!(size("a.txt", Some("HEAD")), Ok(Some(5)));
        for path in ["../secret.txt", "x/../../secret.txt", "/secret.txt"] {
            assert!(show(path, None).is_err(), "{path}");
            assert!(size(path, None).is_err(), "{path}");
        }
        assert!(show("a.txt", Some("--output=x")).is_err());
        assert!(size("a.txt", Some("-p")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn path_normalize_off_the_main_thread_gives_normal_paths_answer() {
        let (dir, root) = project();
        assert_eq!(tauri::async_runtime::block_on(path_normalize(root.clone())), normal_path(&root));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn project_open_off_the_main_thread_gives_the_project_by_folder_or_manifest() {
        let (base, _) = project();
        let dir = base.join("new");
        let root = dir.to_string_lossy().into_owned();
        w3proj::create(&dir, None).unwrap();
        let open = |path: String| tauri::async_runtime::block_on(project_open(path));
        let by_folder = open(root.clone()).unwrap_or_else(|e| panic!("{e}"));
        let by_manifest = open(dir.join(w3proj::project::MANIFEST).to_string_lossy().into_owned()).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(by_folder.root, normal_path(&root));
        assert_eq!(by_manifest.root, by_folder.root);
        assert_eq!(by_manifest.name, by_folder.name);
        assert_eq!(by_manifest.manifest, by_folder.manifest);
        // No manifest: the manifest's own error, as before.
        let Err(err) = open(dir.join("map").to_string_lossy().into_owned()) else { panic!("a folder without a manifest opened") };
        assert!(err.contains("cannot read w3proj.toml"), "{err}");
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A save that fails partway (here the writer fails after half the bytes, as on a full disk) leaves
    /// the old file whole and no temporary file behind; std::fs::write would have cut the file short.
    #[test]
    fn a_save_failing_partway_leaves_the_old_file_whole() {
        let (dir, _) = project();
        let file = dir.join("map/sub/a.txt");
        std::fs::write(&file, b"the old contents").unwrap();
        let e = write_file(&file, |f| {
            f.write_all(b"the new con")?;
            Err(std::io::Error::new(std::io::ErrorKind::StorageFull, "No space left on device"))
        })
        .unwrap_err();
        assert!(e.contains("No space left"), "{e}");
        assert_eq!(std::fs::read(&file).unwrap(), b"the old contents");
        let names: Vec<_> = std::fs::read_dir(dir.join("map/sub")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, ["a.txt"], "no temporary file is left");
        // A save that goes through: the new bytes and their stamp; a new folder is made.
        let stamp = fs_write_text(file.to_string_lossy().into_owned(), "new".into()).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"new");
        assert_eq!(stamp.size, 3);
        let deep = dir.join("map/new/b.txt");
        fs_write_text(deep.to_string_lossy().into_owned(), "b".into()).unwrap();
        assert_eq!(std::fs::read(&deep).unwrap(), b"b");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A save's temporary file (there while it runs, or left by a crash) isn't in the file list the
    /// workspace checks for external changes, nor in an import's list; a dot file of the user's is.
    #[test]
    fn a_saves_temporary_file_is_in_no_listing() {
        let (dir, root) = project();
        let tmp = ".a.txt.4242-7.tmp";
        assert!(w3proj::atomic::is_temp(tmp));
        std::fs::write(dir.join("map/sub").join(tmp), b"half").unwrap();
        std::fs::write(dir.join("map/sub/.keep"), b"").unwrap();
        let listed: Vec<String> = project_files(root.clone()).unwrap().into_iter().map(|f| f.path).collect();
        assert_eq!(listed, ["map/sub/.keep", "map/sub/a.txt"]);
        let partial: Vec<String> = project_files_partial(root.clone()).unwrap().files.into_iter().map(|f| f.path).collect();
        assert_eq!(partial, listed);
        assert_eq!(list_tree(&dir.join("map")).unwrap(), ["sub/.keep", "sub/a.txt"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A same-size write that keeps the time (as one in the same millisecond does) changes the hash, not the stamp.
    #[test]
    fn fs_stat_hashed_tells_a_same_size_write_in_the_same_millisecond() {
        let (dir, _) = project();
        let file = dir.join("map/sub/a.txt");
        let p = file.to_string_lossy().into_owned();
        std::fs::write(&file, "abcd").unwrap();
        let first = fs_stat_hashed(p.clone()).unwrap();
        let same = fs_stat_hashed(p.clone()).unwrap();
        assert!(first.hash.is_some());
        assert_eq!(first.hash, same.hash, "the same bytes, the same hash");
        let time = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::fs::write(&file, "abce").unwrap();
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(time).unwrap();
        let after = fs_stat_hashed(p.clone()).unwrap();
        assert_eq!((after.size, after.modified), (first.size, first.modified), "size and time alike");
        assert_ne!(after.hash, first.hash);
        assert!(fs_stat_hashed(dir.join("nope").to_string_lossy().into_owned()).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// fs_write_bytes takes its path from a header the app escapes with encodeURIComponent: a name that starts
    /// with U+FEFF (which archive names may) comes back with it, not without.
    #[test]
    fn percent_decode_keeps_a_leading_byte_order_mark() {
        assert_eq!(percent_decode("%2Fp%2Fmap%2F%EF%BB%BFb.mdx").unwrap(), "/p/map/\u{feff}b.mdx");
        assert_eq!(percent_decode("%EF%BB%BF%EF%BB%BFx").unwrap(), "\u{feff}\u{feff}x");
        assert_eq!(percent_decode("\u{feff}plain").unwrap(), "\u{feff}plain");
        // Control: other escapes decode as before.
        assert_eq!(percent_decode("a%20b%25").unwrap(), "a b%");
    }

    #[test]
    fn fs_stat_reports_what_project_files_does() {
        let (dir, root) = project();
        let file = dir.join("map/sub/a.txt");
        let st = fs_stat(file.to_string_lossy().into_owned()).unwrap();
        let listed = project_files(root).unwrap().into_iter().find(|f| f.path == "map/sub/a.txt").unwrap();
        assert_eq!((st.size, st.modified), (listed.size, listed.modified));
        assert!(fs_stat(dir.join("nope").to_string_lossy().into_owned()).is_none());
        // A write answers with the stamp of what it left.
        let w = dir.join("new/dir/w.txt").to_string_lossy().into_owned();
        let wrote = fs_write_text(w.clone(), "hello".into()).unwrap();
        let st = fs_stat(w).unwrap();
        assert_eq!((wrote.size, wrote.modified), (5, st.modified));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A file in a folder that can't be looked into isn't "not there": fs_exists says it can't tell, as
    /// fs_rename does before moving onto it. Absent and present are answered as before.
    #[cfg(unix)]
    #[test]
    fn fs_exists_tells_a_path_it_cant_check_from_one_that_isnt_there() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, root) = project();
        let locked = dir.join("maps").join("Chapter 2");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::write(locked.join("war3campaign.w3f"), b"c").unwrap();
        let inside = locked.join("war3campaign.w3f").to_string_lossy().into_owned();
        // As the app receives the answers (a value, or an error it rejects with).
        let answer = |p: String| format!("{:?}", fs_exists(p));
        let present = answer(dir.join("map").join("sub").join("a.txt").to_string_lossy().into_owned());
        let absent = answer(dir.join("map").join("nope.txt").to_string_lossy().into_owned());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        // Running as root looks into it anyway: then there's nothing unreadable to test with.
        let readable = std::fs::metadata(locked.join("war3campaign.w3f")).is_ok();
        let unknown = answer(inside.clone());
        let from = dir.join("map").join("sub").join("a.txt").to_string_lossy().into_owned();
        let renamed = fs_rename(root.clone(), from.clone(), inside.clone());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        let kept = std::fs::read(locked.join("war3campaign.w3f")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        if !readable {
            assert!(unknown.starts_with("Err(") && unknown.contains("can't be checked"), "a file in a folder that can't be looked into was answered {unknown}");
            assert!(renamed.is_err(), "a move onto a path that can't be checked went ahead");
        }
        assert_eq!(kept, b"c");
        assert_eq!(present, "Ok(true)");
        assert_eq!(absent, "Ok(false)");
    }

    /// A campaign with one chapter folder that can't be read: the partial list skips and names it and
    /// still has the campaign's own files; the strict list (the workspace's) fails as before.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_subfolder_is_skipped_and_named_by_the_partial_list_only() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, root) = project();
        let locked = dir.join("maps/Chapter 2");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::write(locked.join("secret.txt"), b"s").unwrap();
        std::fs::create_dir_all(dir.join("maps/Chapter 1/map")).unwrap();
        std::fs::write(dir.join("maps/Chapter 1/map/war3map.w3i"), b"i").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        // Running as root reads it anyway: then there's nothing unreadable to test with.
        let readable = std::fs::read_dir(&locked).is_ok();
        let partial = project_files_partial(root.clone());
        let strict = project_files(root.clone());
        let folders = project_folders(root.clone());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        if readable {
            return;
        }
        let partial = partial.expect("one unreadable chapter folder failed the whole campaign list");
        let paths: Vec<&str> = partial.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["map/sub/a.txt", "maps/Chapter 1/map/war3map.w3i"]);
        assert_eq!(partial.unreadable.len(), 1, "{:?}", partial.unreadable);
        assert_eq!(partial.unreadable[0].path, "maps/Chapter 2");
        assert!(!partial.unreadable[0].error.is_empty());
        assert!(strict.is_err(), "the strict list must not pass a folder it couldn't read for an empty one");
        let mut folders = folders.expect("the folder list failed on one unreadable chapter folder");
        folders.sort();
        assert_eq!(folders, ["map", "map/sub", "maps", "maps/Chapter 1", "maps/Chapter 1/map", "maps/Chapter 2"]);
        // An unreadable root fails the partial list too: there is nothing it could list.
        assert!(project_files_partial(dir.join("nope").to_string_lossy().into_owned()).is_err());
    }

    /// A name with a literal `\` (an older version's stray file, strays.rs) isn't listed, and never as the path its
    /// name looks like: `map/sub\b.txt` next to `map/sub/a.txt` isn't `map/sub/b.txt`, and nothing below a folder named
    /// `x\y` is `x/y/…`. Unix only: on Windows a name can't hold a `\`.
    #[cfg(unix)]
    #[test]
    fn a_name_with_a_backslash_is_left_out_not_taken_for_a_path() {
        let (dir, root) = project();
        std::fs::write(dir.join("map").join(r"sub\b.txt"), b"stray").unwrap();
        std::fs::create_dir_all(dir.join(r"map\deep")).unwrap();
        std::fs::write(dir.join(r"map\deep").join("c.txt"), b"stray").unwrap();
        std::fs::write(dir.join("map").join("plain.txt"), b"p").unwrap();
        let strict = project_files(root.clone());
        let partial = project_files_partial(root.clone());
        let mut folders = project_folders(root).unwrap();
        folders.sort();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(folders, ["map", "map/sub"], "folders");
        let paths: Vec<String> = strict.unwrap().into_iter().map(|f| f.path).collect();
        assert_eq!(paths, ["map/plain.txt", "map/sub/a.txt"]);
        let partial = partial.unwrap();
        let paths: Vec<&str> = partial.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["map/plain.txt", "map/sub/a.txt"]);
        assert!(partial.unreadable.is_empty(), "{:?}", partial.unreadable);
    }

    #[test]
    fn strip_verbatim_takes_the_prefix_off() {
        assert_eq!(strip_verbatim(r"\\?\C:\x\y"), r"C:\x\y");
        assert_eq!(strip_verbatim(r"\\?\UNC\server\share\x"), r"\\server\share\x");
        assert_eq!(strip_verbatim(r"C:\x"), r"C:\x");
        assert_eq!(strip_verbatim("/home/x"), "/home/x");
    }

    #[test]
    #[cfg(windows)]
    fn normal_path_has_a_drive_letter_and_no_verbatim_prefix() {
        let (dir, root) = project();
        let long = normal_path(&root);
        let b = long.as_bytes();
        assert!(!long.starts_with(r"\\"), "{long}");
        assert!(b[1] == b':' && b[0].is_ascii_alphabetic(), "{long}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn normal_path_is_one_spelling_for_short_and_long_names() {
        let (dir, root) = project();
        let long = normal_path(&root);
        // A trailing separator and a dotted detour are the same place.
        assert_eq!(normal_path(&format!("{root}{}", std::path::MAIN_SEPARATOR)), long);
        assert_eq!(normal_path(&dir.join("map").join("..").to_string_lossy()), long);
        #[cfg(windows)]
        {
            assert_eq!(normal_path(&root.to_uppercase()).to_lowercase(), long.to_lowercase());
            // The 8.3 name of the folder, as the shell hands it out.
            let out = Command::new("cmd").args(["/C", "for", "%I", "in"]).arg(format!("({root})")).args(["do", "@echo", "%~sI"]).output().unwrap();
            let short = String::from_utf8_lossy(&out.stdout).trim().to_string();
            assert_eq!(normal_path(&short).to_lowercase(), long.to_lowercase(), "short {short}");
        }
        assert_eq!(normal_path("Z:/no/such/place"), "Z:/no/such/place");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rename_keeps_the_emptied_folder_and_delete_removes_empty_folders() {
        let (dir, root) = project();
        let from = dir.join("map/sub/a.txt").to_string_lossy().into_owned();
        let to = dir.join("map/new/deep/b.txt").to_string_lossy().into_owned();
        fs_rename(root.clone(), from.clone(), to.clone()).unwrap();
        assert!(!Path::new(&from).exists() && Path::new(&to).exists());
        // Moving the last file out leaves its folder, as in VS Code.
        assert!(dir.join("map/sub").is_dir());
        fs_delete(root.clone(), to).unwrap();
        // The emptied folders go, the project root and map/ stay (map/sub stays, a move left it).
        assert!(!dir.join("map/new").exists());
        assert!(dir.join("map").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn folders_empty_ones_too() {
        let (dir, root) = project();
        let empty = dir.join("map/empty/deep").to_string_lossy().into_owned();
        fs_mkdir(root.clone(), empty.clone()).unwrap();
        std::fs::create_dir_all(dir.join("build/x")).unwrap();
        let mut list = project_folders(root.clone()).unwrap();
        list.sort();
        assert_eq!(list, ["map", "map/empty", "map/empty/deep", "map/sub"]);
        // Only an empty folder goes.
        assert!(fs_rmdir(root.clone(), dir.join("map/sub").to_string_lossy().into_owned()).is_err());
        fs_rmdir(root.clone(), empty).unwrap();
        assert!(!dir.join("map/empty/deep").exists() && dir.join("map/empty").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn fs_remove_held_takes_only_folders_below_the_hold() {
        let (dir, root) = project();
        let held = dir.join("build/campaign-maps");
        std::fs::create_dir_all(held.join("1-1/One.w3x/map")).unwrap();
        std::fs::write(held.join("1-1/One.w3x/map/a.txt"), "x").unwrap();
        std::fs::write(dir.join("build/keep.txt"), "x").unwrap();
        let s = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
        // Not the hold itself, not what is beside it, not the project.
        assert!(fs_remove_held(root.clone(), s(held.clone())).is_err());
        assert!(fs_remove_held(root.clone(), s(dir.join("build/keep.txt"))).is_err());
        assert!(fs_remove_held(root.clone(), s(dir.join("map"))).is_err());
        assert!(fs_remove_held(root.clone(), format!("{}/../../map", s(held.join("1-1")))).is_err());
        assert!(held.join("1-1/One.w3x/map/a.txt").exists() && dir.join("map").exists());
        fs_remove_held(root.clone(), s(held.join("1-1"))).unwrap();
        assert!(!held.join("1-1").exists() && held.exists() && dir.join("build/keep.txt").exists());
        // Gone already: nothing to do.
        fs_remove_held(root.clone(), s(held.join("1-1"))).unwrap();
        std::fs::create_dir_all(held.join("2-2/old")).unwrap();
        assert_eq!(fs_list_held(root.clone()).unwrap(), ["2-2"]);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(fs_list_held(root.clone()).unwrap().is_empty());
    }

    #[test]
    fn folders_stay_inside_the_project() {
        let (dir, root) = project();
        let outside = std::env::temp_dir().join(format!("w3proj-outside-{}", rand_suffix()));
        assert!(fs_mkdir(root.clone(), outside.to_string_lossy().into_owned()).is_err());
        assert!(fs_mkdir(root.clone(), format!(r"{root}\map\..\..\escape")).is_err());
        assert!(fs_rmdir(root.clone(), std::env::temp_dir().to_string_lossy().into_owned()).is_err());
        assert!(!outside.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn nothing_outside_the_project() {
        let (dir, root) = project();
        let from = dir.join("map/sub/a.txt").to_string_lossy().into_owned();
        let outside = std::env::temp_dir().join(format!("w3proj-outside-{}", rand_suffix()));
        assert!(fs_rename(root.clone(), from.clone(), outside.join("x.txt").to_string_lossy().into_owned()).is_err());
        assert!(!outside.exists(), "no folder created outside");
        let sneaky = format!(r"{root}\map\..\..\escape.txt");
        assert!(fs_rename(root.clone(), from.clone(), sneaky).is_err());
        let victim = std::env::temp_dir().join(format!("w3proj-victim-{}.txt", rand_suffix()));
        std::fs::write(&victim, b"keep").unwrap();
        assert!(fs_delete(root.clone(), victim.to_string_lossy().into_owned()).is_err());
        assert!(victim.exists());
        std::fs::remove_file(victim).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_tree_gives_relative_sorted_files() {
        let (dir, _) = project();
        std::fs::create_dir_all(dir.join("map/sub/deep")).unwrap();
        std::fs::create_dir_all(dir.join("map/empty")).unwrap();
        std::fs::write(dir.join("map/sub/deep/b.txt"), b"b").unwrap();
        std::fs::write(dir.join("map/top.txt"), b"t").unwrap();
        let files = list_tree(&dir.join("map")).unwrap();
        assert_eq!(files, ["sub/a.txt", "sub/deep/b.txt", "top.txt"]);
        assert!(list_tree(&dir.join("missing")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

/// A Windows program on Linux starts through Proton in a way that ends with the program (see proton::command):
/// Test Map and Open in World Editor left a `proton run` and its steam.exe behind for as long as Battle.net ran.
#[cfg(all(test, not(windows)))]
mod program_tests {
    use super::program;

    #[test]
    fn a_windows_program_runs_through_proton_runinprefix_not_run() {
        let root = std::env::temp_dir().join(format!("w3proj-program-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let tool = root.join("compatibilitytools.d/GE");
        std::fs::create_dir_all(tool.join("files/share/fonts")).unwrap();
        std::fs::write(tool.join("proton"), "").unwrap();
        std::fs::write(root.join("steam.sh"), "").unwrap();
        let data = root.join("steamapps/compatdata/123");
        let bin = data.join("pfx/drive_c/Warcraft III/_retail_/x86_64");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(data.join("config_info"), format!("GE\n{}/files/share/fonts/\n", tool.display())).unwrap();
        let exe = bin.join("Warcraft III.exe");
        let cmd = program(&exe.to_string_lossy(), vec!["-launch".into(), "-loadfile".into(), "/m/a.w3x".into()]).unwrap();
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(cmd.get_program(), tool.join("proton").as_os_str());
        assert_eq!(args[0], "runinprefix", "proton run's steam.exe waits for every program in the prefix, Battle.net too");
        assert_eq!(args[1..], [exe.to_string_lossy().into_owned(), "-launch".into(), "-loadfile".into(), r"Z:\m\a.w3x".into()]);
    }
}

#[cfg(test)]
mod pack_tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map")
    }
    /// The built-in codecs with the fixture's made-up TriggerData, as the CLI's tests pack the mini map.
    fn registry() -> Registry {
        let text = std::fs::read_to_string(fixture().join("../TriggerData.txt")).unwrap();
        let data = std::sync::Arc::new(w3proj::triggerdata::TriggerData::parse(&text));
        let mut codecs = Registry::default();
        codecs.set_trigger_data(std::sync::Arc::new(move || Some(data.clone())));
        codecs
    }
    /// The mini map packed by `pack` into a file of its own; its bytes.
    fn packed(name: &str, pack: impl FnOnce(&Path) -> w3proj::Result<w3proj::PackReport>) -> Vec<u8> {
        let dir = std::env::temp_dir().join(format!("w3proj-pack-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join(name);
        pack(&out).unwrap();
        let bytes = std::fs::read(&out).unwrap();
        let _ = std::fs::remove_file(&out);
        bytes
    }

    #[test]
    fn without_the_setting_the_app_packs_as_before_and_with_it_writes_the_clis_attributes() {
        let (root, codecs) = (fixture(), registry());
        let before = packed("before.w3x", |o| w3proj::pack(&root, Some(o), &codecs));
        let unset = packed("unset.w3x", |o| pack_project(&root, Some(o), &codecs, None, None));
        let off = packed("off.w3x", |o| pack_project(&root, Some(o), &codecs, Some(false), Some(false)));
        assert!(unset == before, "with no attributes asked for, the app's pack isn't byte for byte what it was");
        assert!(off == before, "with attributes off, the app's pack isn't byte for byte what it was");
        let none = mpq::Archive::from_bytes(before.clone()).unwrap();
        assert!(none.read(mpq::attributes::NAME).is_err(), "a default pack has an (attributes)");

        // `w3proj pack --attributes --keep-unused-strings` (main.rs: PackOptions { prune: false, attributes, list_locale_tables }).
        let cli_options = w3proj::PackOptions { prune: false, attributes: true, list_locale_tables: false };
        let cli = packed("cli.w3x", |o| w3proj::pack_with(&root, Some(o), &codecs, cli_options));
        let on = packed("on.w3x", |o| pack_project(&root, Some(o), &codecs, Some(true), None));
        assert!(on != before, "control: the pack with (attributes) is another archive");
        assert!(on == cli, "the app's pack with (attributes) isn't the CLI's");
        let archive = mpq::Archive::from_bytes(on).unwrap();
        let raw = archive.read(mpq::attributes::NAME).expect("the app's pack with the setting has an (attributes)");
        let blocks = archive.header().block_table_entries as usize;
        assert!(mpq::attributes::Attributes::parse(&raw, blocks).is_ok(), "its (attributes) reads");
    }
}

#[cfg(test)]
mod config_dir_tests {
    use super::chosen_config_dir;
    use std::path::PathBuf;

    #[test]
    fn the_variable_wins_when_set_and_not_empty() {
        let system = || Ok(PathBuf::from("system"));
        assert_eq!(chosen_config_dir(Some("smoke/config".into()), system).unwrap(), PathBuf::from("smoke/config"));
        assert_eq!(chosen_config_dir(Some("".into()), system).unwrap(), PathBuf::from("system"));
        assert_eq!(chosen_config_dir(None, system).unwrap(), PathBuf::from("system"));
    }
}

#[cfg(test)]
mod csp_tests {
    /// The built app's page connects to nothing but the backend and 127.0.0.1 (the fast game transfer); the dev
    /// server's websocket (Vite's reload, ws://localhost:1420) is let in only by the dev CSP (`tauri dev`).
    #[test]
    fn only_the_dev_csp_reaches_the_dev_server() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let security = &conf["app"]["security"];
        let release = security["csp"]["connect-src"].as_str().unwrap();
        assert!(!release.contains("localhost:1420") && !release.contains("ws:"), "{release}");
        assert!(security["devCsp"]["connect-src"].as_str().unwrap().contains("ws://localhost:1420"));
        // Otherwise the two say the same.
        let (mut csp, mut dev) = (security["csp"].clone(), security["devCsp"].clone());
        csp["connect-src"] = serde_json::Value::Null;
        dev["connect-src"] = serde_json::Value::Null;
        assert_eq!(csp, dev);
    }
}

#[cfg(test)]
mod shown_text_tests {
    use super::shown_text;

    #[test]
    fn code_page_bytes_are_lossless_text_only_when_asked() {
        // GBK bytes, as an old Chinese map's string table has them: not UTF-8.
        let gbk = vec![b'a', 0xd6, 0xd0, b'\n'];
        assert_eq!(shown_text(gbk.clone(), false).unwrap_err(), "binary file");
        let text = shown_text(gbk.clone(), true).unwrap();
        assert_eq!(text, "a\u{10ffd6}\u{10ffd0}\n");
        assert_eq!(w3proj::lossless::encode(&text), gbk);
        assert_eq!(shown_text(b"plain".to_vec(), false).unwrap(), "plain");
    }
}

#[cfg(test)]
mod mute_flag_tests {
    use super::mute_flag;
    #[test]
    fn only_a_real_value_mutes() {
        assert!(mute_flag(Some("1".into())));
        assert!(!mute_flag(None));
        assert!(!mute_flag(Some("".into())));
        assert!(!mute_flag(Some("0".into())));
    }
}

#[cfg(test)]
mod we_launch_hook_tests {
    use super::{idle_server_exe_after_editor, launch_world_editor, we_launch_hook, world_editor_hook_command};
    use std::path::{Path, PathBuf};

    #[test]
    fn the_hook_is_honoured_only_when_set_in_a_test_build() {
        assert_eq!(we_launch_hook(Some("/t/we-launch.sh".into()), true), Some(PathBuf::from("/t/we-launch.sh")));
        // A release build ignores it, set or not.
        assert_eq!(we_launch_hook(Some("/t/we-launch.sh".into()), false), None);
        assert_eq!(we_launch_hook(None, true), None);
        assert_eq!(we_launch_hook(Some("".into()), true), None);
    }

    #[test]
    fn the_hook_gets_the_editors_arguments() {
        let cmd = world_editor_hook_command(std::path::Path::new("/t/we-launch.sh"), "/p/build/p.edit.w3x");
        assert_eq!(cmd.get_program(), "/t/we-launch.sh");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, ["-launch", "-loadfile", "/p/build/p.edit.w3x"]);
    }

    /// After the editor: the configured editor's prefix gets its idle server ended; after the hook it isn't touched, since
    /// the hook ran the editor elsewhere (we-drive's sandbox) and the configured editor's prefix is the user's.
    #[test]
    fn after_the_hook_the_configured_editors_prefix_is_left_alone() {
        let exe = "/s/steamapps/compatdata/1/pfx/drive_c/World Editor.exe";
        assert_eq!(idle_server_exe_after_editor(exe, None), Some(Path::new(exe)));
        assert_eq!(idle_server_exe_after_editor(exe, Some(Path::new("/t/we-launch.sh"))), None);
    }

    #[test]
    fn without_the_hook_the_configured_editor_is_started() {
        // The control: no hook, so the editor's own path is checked (and isn't there); with the hook it isn't looked at.
        let gone = std::env::temp_dir().join("w3proj-no-such-dir").join("World Editor.exe");
        let e = launch_world_editor(&gone.to_string_lossy(), "/m.w3x", None).unwrap_err();
        assert!(e.contains("not found"), "{e}");
        let e = launch_world_editor(&gone.to_string_lossy(), "/m.w3x", Some(gone.with_file_name("no-hook"))).unwrap_err();
        assert!(e.starts_with("W3PROJ_WE_LAUNCH"), "{e}");
    }

    /// The hook's child is the one the app waits on: its exit code comes through.
    #[cfg(unix)]
    #[test]
    fn the_hooks_exit_is_seen() {
        let dir = std::env::temp_dir().join(format!("w3proj-we-hook-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hook = dir.join("hook.sh");
        std::fs::write(&hook, "#!/bin/sh\n[ \"$1 $2\" = \"-launch -loadfile\" ] && exit 7\nexit 1\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        // A script this test has just written can fail to start "Text file busy" (ETXTBSY) while another test's fork
        // is between fork and exec and still holds its write handle; that ends in microseconds: try again.
        let mut child = None;
        for _ in 0..100 {
            match launch_world_editor("/nowhere/World Editor.exe", "/m.w3x", Some(hook.clone())) {
                Err(e) if e.contains("Text file busy") => std::thread::sleep(std::time::Duration::from_millis(20)),
                r => {
                    child = Some(r.unwrap());
                    break;
                }
            }
        }
        let mut child = child.expect("the hook never started: Text file busy for 2 s");
        assert_eq!(child.wait().unwrap().code(), Some(7));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod program_check_tests {
    use super::*;

    #[test]
    fn only_the_programs_the_settings_name_are_started() {
        let dir = std::env::temp_dir().join(format!("w3proj-program-check-{}", std::process::id()));
        let x86 = dir.join("game/_retail_/x86_64");
        std::fs::create_dir_all(x86.join("JassHelper")).unwrap();
        for f in ["World Editor.exe", "Warcraft III.exe", "JassHelper/jasshelper.exe"] {
            std::fs::write(x86.join(f), "").unwrap();
        }
        let other = dir.join("other.exe");
        std::fs::write(&other, "").unwrap();
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        let values: serde_json::Map<String, Value> = serde_json::from_value(serde_json::json!({ "game.installDir": s(dir.join("game")) })).unwrap();
        assert!(allowed_program(&values, &s(x86.join("World Editor.exe")), Program::WorldEditor).is_ok());
        assert!(allowed_program(&values, &s(x86.join("Warcraft III.exe")), Program::Game).is_ok());
        assert!(allowed_program(&values, &s(x86.join("JassHelper/jasshelper.exe")), Program::JassHelper).is_ok());
        let err = allowed_program(&values, &s(other.clone()), Program::Game).unwrap_err();
        assert!(err.contains("game.path"), "{err}");
        assert!(allowed_program(&values, &s(x86.join("Warcraft III.exe")), Program::WorldEditor).is_err(), "the game isn't the World Editor");
        assert!(allowed_program(&values, &s(other.clone()), Program::JassHelper).is_err());
        // Set in the settings, that program and no longer the default.
        let own: serde_json::Map<String, Value> = serde_json::from_value(serde_json::json!({ "game.installDir": s(dir.join("game")), "game.path": s(other.clone()) })).unwrap();
        assert!(allowed_program(&own, &s(other), Program::Game).is_ok());
        assert!(allowed_program(&own, &s(x86.join("Warcraft III.exe")), Program::Game).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod test_map_tests {
    use super::check_test_map_args;

    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn the_world_editors_flags_pass() {
        assert!(check_test_map_args(&args(&["-mapdiff", "1", "-testmapprofile", "WorldEdit", "-fixedseed", "1"])).is_ok());
        let all = ["-windowmode", "windowedfullscreen", "-hd", "2", "-teen", "0", "-nowfpause", "-mapdiff", "2", "-testmapprofile", "My Name"];
        assert!(check_test_map_args(&args(&all)).is_ok());
        assert!(check_test_map_args(&[]).is_ok());
    }

    #[test]
    fn anything_else_is_refused() {
        for bad in [
            &["-loadfile", "x.w3x"][..],
            &["-mapdiff", "9"],
            &["-hd", "3"],
            &["-windowmode", "maximized"],
            &["-testmapprofile", "-launch"],
            &["-testmapprofile"],
            &["-fixedseed"],
            &["-mapdiff", "1", "extra"],
        ] {
            assert!(check_test_map_args(&args(bad)).is_err(), "{bad:?}");
        }
    }
}
