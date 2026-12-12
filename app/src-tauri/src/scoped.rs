//! The file commands as the page calls them, each held to the backend's scope (`scope.rs`) before the command of the
//! same name in `commands/` runs; and the commands that widen the scope: a project opened or made, a dialog's pick.
//!
//! Every command that takes a path, and how it is held (the test `every_command_that_takes_a_path_is_checked` keeps
//! this list whole):
//! - checked here, each path argument: the fs_* and codec_* commands, project_files/_partial/folders/strays/fix_stray,
//!   project_pack (root and output), pack_sizes (root), merge_* (root), project_unpack (map, replaces; dir by `may_make_project`), project_create (dir by
//!   `may_make_project`), project_create_files (dir), derived_*, script_*, terrain_* (terrain_convert_on_open: a project folder, let in as
//!   project_open does), triggers_*, objects_check, objects_export/import, w3o_export/import, formats_list,
//!   format_customize, reveal_in_explorer, fs_stat_hashed, git_status/show/size, tool_run (cwd), world_editor_open and
//!   game_test_map (map, root), project_watch, extensions_scan, workspace_trust, workspace_trust_set, replay_read, replay_folder_list, replay_folder_read,
//!   replay_map_hashes (each path), replay_map_sources/_digest (root), replay_map_source_add (root's manifest by `check_write`, file),
//!   replay_map_source_remove (root's manifest by `check_write`), replay_convert (input; output by `check_write`), project_script (root), recordings_list (folder), recording_read. The commands that
//!   write, delete or replace a file (fs_write_*, fs_copy's target, fs_delete, fs_rename, codec_write, objects_export,
//!   w3o_export) never touch the user's settings.json or the trust answers (`Scope::check_write`): settings.json is
//!   written by `settings_write`, which asks before a program or game folder the user didn't pick takes effect, and a
//!   folder is trusted only after the user said yes in the backend's own question (`workspace_trust_set`).
//!   Limit: the rest of the settings folder stays in the scope (user extensions, formats, guides): a page that runs
//!   bad code can still put an extension there, which loads at the next start.
//! - an install of the game (game_info, game_list, game_resolve, game_resolve_many, game_read, project_unpack's
//!   install): only the one the user's settings name, one `game_find` found, or a folder picked (`check_install`).
//! - open on purpose: `fs_exists` and `fs_stat` tell whether a file is there and when it changed, never what is in it
//!   (the page checks a game program or a folder a new map would go to before anything is picked); `path_normalize`
//!   gives a path's spelling; `project_open` opens only a folder with a project manifest (and lets it in);
//!   `game_maps_folder` names a folder and lets in only the configured install's; the dialogs let in what the user
//!   picked.

use std::path::{Path, PathBuf};

use backend::{CmdResult, ProjectInfo, Stamp};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::scope::Scope;

#[tauri::command]
pub async fn project_open(scope: State<'_, Scope>, path: String) -> CmdResult<ProjectInfo> {
    let info = super::project_open(path).await?;
    // A folder with a project manifest the user opened (recent projects, a pick, an AI client's open_project).
    scope.opened_project(Path::new(&info.root));
    Ok(info)
}

#[tauri::command]
pub fn project_create(scope: State<'_, Scope>, dir: String, name: String, flags: u32, max_players: u32, campaign: Option<bool>, header: Option<bool>) -> CmdResult<()> {
    scope.may_make_project(&dir)?;
    scope.allow_folder(Path::new(&dir));
    super::project_create(dir, name, flags, max_players, campaign, header)
}

/// The question "create a w3proj.toml here?" was answered yes: the folder must be one the page may reach already (picked in
/// a dialog this run, or inside an opened project), as for any file the page writes.
#[tauri::command]
pub fn project_create_files(scope: State<'_, Scope>, dir: String) -> CmdResult<()> {
    scope.check(&dir)?;
    super::project_create_files(dir)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_unpack(
    app: AppHandle,
    scope: State<'_, Scope>,
    map: String,
    dir: String,
    allow_incomplete: bool,
    install: Option<String>,
    refuse_deletes: Option<bool>,
    replaces: Option<String>,
    overwrite_mdl_headers: Option<bool>,
    record_source: Option<bool>,
) -> CmdResult<Value> {
    scope.check(&map)?;
    if let Some(r) = &replaces {
        scope.check(r)?;
    }
    if let Some(i) = install.as_deref().filter(|i| !i.is_empty()) {
        check_install(&app, &scope, i)?;
    }
    scope.may_make_project(&dir)?;
    scope.allow_folder(Path::new(&dir));
    super::project_unpack(app, map, dir, allow_incomplete, install, refuse_deletes, replaces, overwrite_mdl_headers, record_source).await
}

/// Whether `install` names no folder at all ("none", one that isn't there): reading the game from it fails by itself.
fn no_game_there(install: &str) -> bool {
    !Path::new(install).is_dir()
}

/// Ok for an install of the game the page may have read: the one the user's settings name (game.installDir), one
/// `game_find` found, or a folder the user picked. Once passed, an install isn't looked up again (game_read is called
/// thousands of times).
fn check_install(app: &AppHandle, scope: &Scope, install: &str) -> CmdResult<()> {
    if scope.install_ok(install) {
        return Ok(());
    }
    // No game there ("none", a folder that isn't there): nothing is read, and the read fails as without the check. Not
    // remembered: a folder made there later is checked then.
    if no_game_there(install) {
        return Ok(());
    }
    let configured = crate::settings::install_dir(&crate::settings::read(&super::config_dir(app)?));
    if install == configured || scope.allows(Path::new(install)) {
        scope.approve_install(install);
        return Ok(());
    }
    Err(format!("{install} isn't the game folder your settings name (game.installDir), one Studio found or one picked: its files aren't read"))
}

// The user's settings and Workspace Trust: written only through these, never as files (scope::check_write), and a
// change the page alone asks for (a program to start, a folder whose extensions run) only after the user said yes in a
// question of the backend's own, which the page can't answer.

/// `W3PROJ_CONFIRM` (test builds only, `honoured`): "yes" or "no" answers the backend's questions without showing them
/// (app-smoke runs with no one to click). A release build always asks.
pub fn test_answer(value: Option<std::ffi::OsString>, honoured: bool) -> Option<bool> {
    match value?.to_str()? {
        "yes" if honoured => Some(true),
        "no" if honoured => Some(false),
        _ => None,
    }
}

/// A question of the backend's own (a native dialog over the window): true for `yes`. Blocks: never on the main thread
/// (the commands that ask are async).
fn confirm(app: &AppHandle, title: &str, text: String, yes: &str) -> bool {
    if let Some(answer) = test_answer(std::env::var_os("W3PROJ_CONFIRM"), cfg!(debug_assertions)) {
        return answer;
    }
    app.dialog()
        .message(text)
        .title(title)
        .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom(yes.to_string(), "Cancel".to_string()))
        .blocking_show()
}

/// Writes the user's settings.json (the page's settings and the file's own editor; workbench/backend.ts). A change of
/// a program Studio starts or of the game folder that the user didn't pick in a dialog is asked about first.
#[tauri::command]
pub async fn settings_write(app: AppHandle, scope: State<'_, Scope>, text: String) -> CmdResult<Stamp> {
    let config = super::config_dir(&app)?;
    // Text that isn't a JSON object sets nothing: the defaults hold, which name no program the page chose.
    if let Some(new) = crate::settings::parse(&text) {
        let config_read = config.clone();
        let current = tauri::async_runtime::spawn_blocking(move || crate::settings::read(&config_read)).await.map_err(backend::err)?;
        let changes = crate::settings::unchosen_changes(&current, &new, |p| scope.was_chosen(p));
        if !changes.is_empty() {
            let text = format!("Studio is asked to start other programs or read another game folder from now on:\n\n{}\n\nAllow it only if you made this change.", changes.join("\n"));
            let app2 = app.clone();
            let yes = tauri::async_runtime::spawn_blocking(move || confirm(&app2, "Change programs", text, "Allow")).await.map_err(backend::err)?;
            if !yes {
                return Err("The settings weren't changed: the new programs weren't allowed.".into());
            }
        }
    }
    let path = config.join("settings.json");
    // No project file: it doesn't wait for a pack, as fs_write_text does.
    crate::blocking(move || backend::write_bytes(&path, text.as_bytes())).await
}

/// Stores the user's Workspace Trust answer for a project root. Trusting asks first, in the backend's own question:
/// the page can't trust a folder by itself (its extensions would then run with Studio's rights). Not trusting needs no
/// question.
#[tauri::command]
pub async fn workspace_trust_set(app: AppHandle, scope: State<'_, Scope>, root: String, trusted: bool) -> CmdResult<()> {
    scope.check(&root)?;
    if trusted {
        let text = format!("Trust {root}? Its own extensions run with all of Studio's rights: they can read and change any file and start programs. Its vJASS may have JassHelper read files and start programs (//! import, //! external).");
        let app2 = app.clone();
        let yes = tauri::async_runtime::spawn_blocking(move || confirm(&app2, "Workspace Trust", text, "Trust")).await.map_err(backend::err)?;
        if !yes {
            return Err("The folder wasn't trusted.".into());
        }
    }
    super::workspace_trust_set(app, root, trusted)
}

// The commands on a project's root (and paths inside it): the root must be in the scope; each keeps its own check that
// what it writes stays inside that root.

fn check_opt(scope: &Scope, path: Option<&str>) -> CmdResult<()> {
    path.map_or(Ok(()), |p| scope.check(p).map(|_| ()))
}

#[tauri::command]
pub fn fs_stat_hashed(scope: State<'_, Scope>, path: String) -> CmdResult<Option<backend::HashedStamp>> {
    scope.check(&path)?;
    Ok(super::fs_stat_hashed(path))
}

#[tauri::command]
pub fn project_files(scope: State<'_, Scope>, root: String) -> CmdResult<Vec<backend::FileInfo>> {
    scope.check(&root)?;
    super::project_files(root)
}

#[tauri::command]
pub fn project_files_partial(scope: State<'_, Scope>, root: String) -> CmdResult<super::PartialFiles> {
    scope.check(&root)?;
    super::project_files_partial(root)
}

#[tauri::command]
pub fn project_folders(scope: State<'_, Scope>, root: String) -> CmdResult<Vec<String>> {
    scope.check(&root)?;
    super::project_folders(root)
}

#[tauri::command]
pub async fn project_strays(scope: State<'_, Scope>, root: String) -> CmdResult<Vec<crate::strays::Stray>> {
    scope.check(&root)?;
    super::project_strays(root).await
}

#[tauri::command]
pub async fn project_fix_stray(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<crate::strays::Fixed> {
    check_project_file(&scope, &root, &path)?;
    super::project_fix_stray(root, path).await
}

#[tauri::command]
pub async fn project_pack(app: AppHandle, scope: State<'_, Scope>, root: String, output: Option<String>, attributes: Option<bool>, list_locale_tables: Option<bool>, script: Option<super::PackScript>) -> CmdResult<Value> {
    scope.check(&root)?;
    check_opt(&scope, output.as_deref())?;
    super::project_pack(app, root, output, attributes, list_locale_tables, script).await
}

#[tauri::command]
pub async fn project_script(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::project_script(root).await
}

#[tauri::command]
pub async fn pack_sizes(app: AppHandle, scope: State<'_, Scope>, root: String, attributes: Option<bool>, list_locale_tables: Option<bool>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::pack_sizes(app, root, attributes, list_locale_tables).await
}

#[tauri::command]
pub async fn derived_sources(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::derived_sources(root).await
}

#[tauri::command]
pub async fn derived_record(scope: State<'_, Scope>, root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    scope.check(&root)?;
    super::derived_record(root, sources).await
}

#[tauri::command]
pub async fn script_state(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::script_state(root).await
}

#[tauri::command]
pub async fn script_sources(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::script_sources(root).await
}

#[tauri::command]
pub async fn script_record(scope: State<'_, Scope>, root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    scope.check(&root)?;
    super::script_record(root, sources).await
}

#[tauri::command]
pub async fn script_set_mode(scope: State<'_, Scope>, root: String, mode: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::script_set_mode(root, mode).await
}

#[tauri::command]
pub async fn terrain_split(scope: State<'_, Scope>, root: String, rects: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_split(root, rects).await
}

#[tauri::command]
pub async fn terrain_create(scope: State<'_, Scope>, root: String, files: std::collections::BTreeMap<String, String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_create(root, files).await
}

/// Called before the project is opened (layoutconvert.ts): a folder with a project manifest is let in as project_open
/// lets it in; any other path out of the scope is refused.
#[tauri::command]
pub async fn terrain_convert_on_open(scope: State<'_, Scope>, path: String) -> CmdResult<Value> {
    if !scope.allows(Path::new(&path)) {
        let root = backend::project_root(&path);
        if root.join(w3proj::project::MANIFEST).is_file() {
            scope.opened_project(&root);
        } else {
            scope.check(&path)?;
        }
    }
    super::terrain_convert_on_open(path).await
}

#[tauri::command]
pub async fn terrain_merge_hook(scope: State<'_, Scope>, root: String, remove: bool) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_merge_hook(root, remove).await
}

#[tauri::command]
pub async fn merge_setup(scope: State<'_, Scope>, root: String, remove: bool) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_setup(root, remove).await
}

#[tauri::command]
pub async fn merge_conflicts(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_conflicts(root).await
}

#[tauri::command]
pub async fn merge_settle(scope: State<'_, Scope>, root: String, file: String, ids: Vec<String>, choice: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_settle(root, file, ids, choice).await
}

#[tauri::command]
pub async fn merge_forget(scope: State<'_, Scope>, root: String, file: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_forget(root, file).await
}

#[tauri::command]
pub async fn merge_references(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_references(root).await
}

#[tauri::command]
pub async fn merge_stage(scope: State<'_, Scope>, root: String, files: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::merge_stage(root, files).await
}

#[tauri::command]
pub async fn terrain_relayout(scope: State<'_, Scope>, root: String, plan: Vec<String>, undoable: Option<bool>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_relayout(root, plan, undoable).await
}

#[tauri::command]
pub async fn terrain_relayout_undo(scope: State<'_, Scope>, root: String, id: u64, redo: Option<bool>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_relayout_undo(root, id, redo).await
}

#[tauri::command]
pub async fn terrain_relayout_preview(scope: State<'_, Scope>, root: String, plan: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_relayout_preview(root, plan).await
}

#[tauri::command]
pub async fn terrain_split_preview(scope: State<'_, Scope>, root: String, rects: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_split_preview(root, rects).await
}

#[tauri::command]
pub async fn terrain_id_layout(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_id_layout(root).await
}

#[tauri::command]
pub async fn terrain_open_state(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_open_state(root).await
}

#[tauri::command]
pub async fn terrain_reach_doodads(scope: State<'_, Scope>, root: String, reach: f64) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_reach_doodads(root, reach).await
}

#[tauri::command]
pub async fn terrain_set_open(scope: State<'_, Scope>, root: String, names: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_set_open(root, names).await
}

#[tauri::command]
pub async fn terrain_check(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_check(root).await
}

#[tauri::command]
pub async fn terrain_fix_ids(app: AppHandle, scope: State<'_, Scope>, root: String, mode: Option<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_fix_ids(app, root, mode).await
}

#[tauri::command]
pub async fn terrain_fix_ranges(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_fix_ranges(root).await
}

#[tauri::command]
pub async fn terrain_whole(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::terrain_whole(root).await
}

#[tauri::command]
pub async fn triggers_read(app: AppHandle, scope: State<'_, Scope>, root: String) -> CmdResult<Option<backend::triggers::Read>> {
    scope.check(&root)?;
    super::triggers_read(app, root).await
}

#[tauri::command]
pub async fn triggers_plan(app: AppHandle, scope: State<'_, Scope>, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::triggers_plan(app, root, save, create).await
}

#[tauri::command]
pub async fn triggers_check(app: AppHandle, scope: State<'_, Scope>, root: String) -> CmdResult<Vec<w3proj::trigger_check::Issue>> {
    scope.check(&root)?;
    super::triggers_check(app, root).await
}

#[tauri::command]
pub async fn objects_check(scope: State<'_, Scope>, root: String) -> CmdResult<Vec<w3proj::object_layout::check::Issue>> {
    scope.check(&root)?;
    super::objects_check(root).await
}

#[tauri::command]
pub async fn triggers_fix(app: AppHandle, scope: State<'_, Scope>, root: String, fixes: Vec<String>) -> CmdResult<Value> {
    scope.check(&root)?;
    super::triggers_fix(app, root, fixes).await
}

#[tauri::command]
pub async fn triggers_write(app: AppHandle, scope: State<'_, Scope>, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<backend::triggers::Written> {
    scope.check(&root)?;
    super::triggers_write(app, root, save, create).await
}

#[tauri::command]
pub fn formats_list(app: AppHandle, scope: State<'_, Scope>, root: Option<String>) -> CmdResult<Vec<super::FormatInfo>> {
    check_opt(&scope, root.as_deref())?;
    super::formats_list(app, root)
}

#[tauri::command]
pub fn format_customize(scope: State<'_, Scope>, root: String, name: String) -> CmdResult<String> {
    scope.check(&root)?;
    super::format_customize(root, name)
}

#[tauri::command]
pub fn reveal_in_explorer(scope: State<'_, Scope>, path: String) -> CmdResult<()> {
    scope.check(&path)?;
    super::reveal_in_explorer(path)
}

#[tauri::command]
pub fn extensions_scan(app: AppHandle, scope: State<'_, Scope>, project_root: Option<String>) -> CmdResult<Vec<crate::extensions::ExternalExtension>> {
    check_opt(&scope, project_root.as_deref())?;
    super::extensions_scan(app, project_root)
}

#[tauri::command]
pub fn workspace_trust(app: AppHandle, scope: State<'_, Scope>, root: String) -> CmdResult<super::TrustState> {
    scope.check(&root)?;
    super::workspace_trust(app, root)
}

#[tauri::command]
pub async fn project_watch(app: AppHandle, scope: State<'_, Scope>, root: String) -> CmdResult<()> {
    scope.check(&root)?;
    // Off the main thread: setting the watches reads the root's folders. The page asks one call after the other.
    crate::blocking(move || {
        let watch = tauri::Manager::state::<crate::watcher::ProjectWatch>(&app);
        crate::watcher::project_watch(app.clone(), &watch, root)
    })
    .await
}

// Programs: what they're given to open, and the folder they run in.

#[tauri::command]
pub async fn world_editor_open(app: AppHandle, scope: State<'_, Scope>, exe: String, map: String, root: String) -> CmdResult<()> {
    scope.check(&map)?;
    scope.check(&root)?;
    super::blocking(move || super::world_editor_start(app, exe, map, root)).await
}

#[tauri::command]
pub async fn game_test_map(app: AppHandle, scope: State<'_, Scope>, exe: String, map: String, args: Option<Vec<String>>) -> CmdResult<()> {
    scope.check(&map)?;
    super::blocking(move || super::game_test_start(app, exe, map, args)).await
}

#[tauri::command]
pub async fn tool_run(app: AppHandle, scope: State<'_, Scope>, exe: String, args: Vec<String>, cwd: String, guard: Option<backend::toolrun::Guard>) -> CmdResult<backend::toolrun::ToolResult> {
    scope.check(&cwd)?;
    super::tool_run(app, exe, args, cwd, guard).await
}

/// Ends the git push, pull or merge `tool_run` runs in `cwd` (it answers `killed: "cancelled"`); how many it asked.
#[tauri::command]
pub fn tool_cancel(scope: State<'_, Scope>, cwd: String) -> CmdResult<usize> {
    scope.check(&cwd)?;
    Ok(backend::tools::cancel_git(&cwd))
}

#[tauri::command]
pub async fn git_status(scope: State<'_, Scope>, root: String) -> CmdResult<Option<super::GitStatus>> {
    scope.check(&root)?;
    super::git_status(root).await
}

#[tauri::command]
pub async fn git_show(scope: State<'_, Scope>, root: String, path: String, rev: Option<String>, lossless: Option<bool>) -> CmdResult<Option<String>> {
    scope.check(&root)?;
    super::git_show(root, path, rev, lossless).await
}

#[tauri::command]
pub async fn git_flat_at(scope: State<'_, Scope>, root: String, rev: String) -> CmdResult<Option<super::FlatAt>> {
    scope.check(&root)?;
    super::git_flat_at(root, rev).await
}

#[tauri::command]
pub async fn git_size(scope: State<'_, Scope>, root: String, path: String, rev: Option<String>) -> CmdResult<Option<u64>> {
    scope.check(&root)?;
    super::git_size(root, path, rev).await
}

// The game's data: only an install `check_install` passes.

#[tauri::command]
pub async fn game_info(app: AppHandle, scope: State<'_, Scope>, state: State<'_, super::Game>, install: String) -> CmdResult<backend::GameInfo> {
    check_install(&app, &scope, &install)?;
    super::game_info(state, install).await
}

#[tauri::command]
pub async fn game_list(app: AppHandle, scope: State<'_, Scope>, state: State<'_, super::Game>, install: String) -> CmdResult<String> {
    check_install(&app, &scope, &install)?;
    super::game_list(state, install).await
}

#[tauri::command]
pub async fn game_resolve(app: AppHandle, scope: State<'_, Scope>, state: State<'_, super::Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<Option<String>> {
    check_install(&app, &scope, &install)?;
    super::game_resolve(state, install, path, mode_name, tileset).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn game_resolve_many(app: AppHandle, scope: State<'_, Scope>, state: State<'_, super::Game>, install: String, paths: Vec<String>, mode_name: String, tileset: Option<String>) -> CmdResult<Vec<Option<String>>> {
    check_install(&app, &scope, &install)?;
    super::game_resolve_many(state, install, paths, mode_name, tileset).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn game_read(app: AppHandle, scope: State<'_, Scope>, state: State<'_, super::Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<tauri::ipc::Response> {
    check_install(&app, &scope, &install)?;
    super::game_read(state, install, path, mode_name, tileset).await
}

/// Warcraft III installs in the usual places: each one found may be read (`check_install`) before the user chose it.
/// Found isn't chosen: its programs are started only once the user's settings name it, and a new game.installDir is
/// asked about first (settings::unchosen_changes).
#[tauri::command]
pub async fn game_find(scope: State<'_, Scope>) -> CmdResult<Vec<crate::gamefind::FoundGame>> {
    let found = super::game_find().await?;
    for g in &found {
        scope.approve_install(&g.path);
    }
    Ok(found)
}

#[tauri::command]
pub fn fs_read_text(scope: State<'_, Scope>, path: String) -> CmdResult<tauri::ipc::Response> {
    let path = scope.check(&path)?;
    super::fs_read_text(path)
}

#[tauri::command]
pub fn fs_write_text(scope: State<'_, Scope>, path: String, text: String) -> CmdResult<Stamp> {
    let path = scope.check_write(&path)?;
    super::fs_write_text(path, text)
}

#[tauri::command]
pub fn fs_write_bytes(scope: State<'_, Scope>, request: tauri::ipc::Request<'_>) -> CmdResult<Stamp> {
    super::fs_write_bytes(request, |path| scope.check_write(path))
}

#[tauri::command]
pub fn fs_read_bytes(scope: State<'_, Scope>, path: String) -> CmdResult<tauri::ipc::Response> {
    let path = scope.check(&path)?;
    super::fs_read_bytes(path)
}

/// A replay picked in the dialog (or inside the project): read as the Replay layer takes it (commands/replay.rs).
#[tauri::command]
pub async fn replay_read(scope: State<'_, Scope>, path: String) -> CmdResult<Value> {
    let path = scope.check(&path)?;
    super::replay_read(path).await
}

/// "Replay: Open Folder…": the folder's replay files, then each read (commands/replay.rs).
#[tauri::command]
pub async fn replay_folder_list(scope: State<'_, Scope>, folder: String) -> CmdResult<Vec<String>> {
    let folder = scope.check(&folder)?;
    super::replay_folder_list(folder).await
}

#[tauri::command]
pub async fn replay_folder_read(scope: State<'_, Scope>, path: String) -> CmdResult<Value> {
    let path = scope.check(&path)?;
    super::replay_folder_read(path).await
}

/// The project's packed map files hashed, to tell which replays of a folder were played on it (commands/replay.rs).
#[tauri::command]
pub async fn replay_map_hashes(scope: State<'_, Scope>, paths: Vec<String>) -> CmdResult<Value> {
    let paths = paths.iter().map(|p| scope.check(p)).collect::<CmdResult<Vec<_>>>()?;
    super::replay_map_hashes(paths).await
}

/// The project's recorded map identities, its map digest, and adding or removing one (commands/replay.rs): the root
/// held to the scope, and the map file added too; the writes go to the root's w3proj.toml only.
#[tauri::command]
pub async fn replay_map_sources(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::replay_map_sources(root).await
}

#[tauri::command]
pub async fn replay_map_digest(scope: State<'_, Scope>, root: String) -> CmdResult<Value> {
    scope.check(&root)?;
    super::replay_map_digest(root).await
}

#[tauri::command]
pub async fn replay_map_source_add(scope: State<'_, Scope>, root: String, file: Option<String>, entry: Option<w3proj::project::map_sources::MapSource>) -> CmdResult<Value> {
    scope.check_write(&Path::new(&root).join(w3proj::project::MANIFEST).to_string_lossy())?;
    if let Some(f) = &file {
        scope.check(f)?;
    }
    super::replay_map_source_add(root, file, entry).await
}

#[tauri::command]
pub async fn replay_map_source_remove(scope: State<'_, Scope>, root: String, entry: w3proj::project::map_sources::MapSource) -> CmdResult<bool> {
    scope.check_write(&Path::new(&root).join(w3proj::project::MANIFEST).to_string_lossy())?;
    super::replay_map_source_remove(root, entry).await
}

/// "Replay: Convert…": the replay picked and the file picked to write (commands/replay.rs).
#[tauri::command]
pub async fn replay_convert(scope: State<'_, Scope>, input: String, output: String, map_path: String, force: bool) -> CmdResult<Value> {
    let input = scope.check(&input)?;
    let output = scope.check_write(&output)?;
    super::replay_convert(input, output, map_path, force).await
}

/// Test Map's recordings (commands/recording.rs): in the game's user folder, which `game_maps_folder` lets in, or a
/// folder inside the project (scripts and tests).
#[tauri::command]
pub async fn recordings_list(scope: State<'_, Scope>, folder: String) -> CmdResult<Option<Vec<super::Listed>>> {
    let folder = scope.check(&folder)?;
    super::recordings_list(folder).await
}

#[tauri::command]
pub async fn recording_read(scope: State<'_, Scope>, path: String) -> CmdResult<String> {
    let path = scope.check(&path)?;
    super::recording_read(path).await
}

// The commands that take the project's root: the root must be in the scope; each keeps its own check that the path is
// inside that root.

#[tauri::command]
pub fn fs_mkdir(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_mkdir(root, path)
}

#[tauri::command]
pub fn fs_rmdir(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_rmdir(root, path)
}

#[tauri::command]
pub fn fs_list_held(scope: State<'_, Scope>, root: String) -> CmdResult<Vec<String>> {
    scope.check(&root)?;
    super::fs_list_held(root)
}

/// Removes a folder `tool_temp_dir` made, or one inside it (backend::tools::temp_remove allows nothing else).
#[tauri::command]
pub fn tool_temp_remove(scope: State<'_, Scope>, path: String) -> CmdResult<()> {
    scope.check_write(&path)?;
    super::commands::launch::tool_temp_remove_checked(path)
}

#[tauri::command]
pub fn fs_remove_held(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_remove_held(root, path)
}

#[tauri::command]
pub fn fs_delete(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    scope.check_write(&in_root(&root, &path))?;
    super::fs_delete(root, path)
}

/// `path` inside `root` as the command takes it: a relative one joined on, a full one as it is.
fn in_root(root: &str, path: &str) -> String {
    Path::new(root).join(path).to_string_lossy().into_owned()
}

#[tauri::command]
pub fn fs_rename(scope: State<'_, Scope>, root: String, from: String, to: String) -> CmdResult<()> {
    scope.check(&root)?;
    scope.check_write(&in_root(&root, &from))?;
    scope.check_write(&in_root(&root, &to))?;
    super::fs_rename(root, from, to)
}

#[tauri::command]
pub async fn fs_copy(scope: State<'_, Scope>, from: String, to: String) -> CmdResult<()> {
    let from = scope.check(&from)?;
    let to = scope.check_write(&to)?;
    super::fs_copy(from, to).await
}

/// One path of a drop from the file manager and what is in it, `/`-separated below it: files, and folders (also the
/// empty ones) with a `/` at the end. A file has no entries.
#[derive(serde::Serialize)]
pub struct DropItem {
    pub path: String,
    pub name: String,
    pub dir: bool,
    pub entries: Vec<String>,
}

fn walk_drop(dir: &Path, rel: &str, out: &mut Vec<String>, depth: usize) -> CmdResult<()> {
    if depth > 64 {
        return Err(format!("{}: folders nested too deep", dir.display()));
    }
    let mut names: Vec<_> = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?.filter_map(|e| e.ok()).collect();
    names.sort_by_key(|e| e.file_name());
    for e in names {
        let name = e.file_name().to_string_lossy().into_owned();
        let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        // Links aren't followed, so a link back up can't make this endless (and none leads out of the drop).
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            out.push(format!("{r}/"));
            walk_drop(&e.path(), &r, out, depth + 1)?;
        } else if kind.is_file() {
            out.push(r);
        }
    }
    Ok(())
}

/// What is in the paths dropped onto the window (the page asks after the native drop event).
#[tauri::command]
pub async fn drop_expand(scope: State<'_, Scope>, paths: Vec<String>) -> CmdResult<Vec<DropItem>> {
    let mut items = Vec::new();
    for p in &paths {
        let real = scope.check_dropped(p)?;
        items.push((p.clone(), real));
    }
    tauri::async_runtime::spawn_blocking(move || {
        items
            .into_iter()
            .map(|(path, real)| {
                let dir = real.is_dir();
                let mut entries = Vec::new();
                if dir {
                    walk_drop(&real, "", &mut entries, 0)?;
                }
                let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or_else(|| format!("{path} has no name"))?;
                Ok(DropItem { path, name, dir, entries })
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Copies one file of the last drop into the project.
#[tauri::command]
pub async fn drop_copy(scope: State<'_, Scope>, from: String, to: String) -> CmdResult<()> {
    let from = crate::scope::spelled(&scope.check_dropped(&from)?);
    let to = scope.check_write(&to)?;
    super::fs_copy(from, to).await
}

#[tauri::command]
pub async fn fs_list_tree(scope: State<'_, Scope>, path: String) -> CmdResult<Vec<String>> {
    let path = scope.check(&path)?;
    super::fs_list_tree(path).await
}

// Object data in and out of the World Editor's files: paths picked in a dialog.

#[tauri::command]
pub fn objects_export(scope: State<'_, Scope>, name: String, text: String, path: String) -> CmdResult<()> {
    let path = scope.check_write(&path)?;
    super::objects_export(name, text, path)
}

#[tauri::command]
pub fn objects_import(scope: State<'_, Scope>, name: String, path: String) -> CmdResult<String> {
    let path = scope.check(&path)?;
    super::objects_import(name, path)
}

#[tauri::command]
pub fn w3o_export(scope: State<'_, Scope>, parts: Vec<super::W3oPart>, path: String) -> CmdResult<()> {
    let path = scope.check_write(&path)?;
    super::w3o_export(parts, path)
}

#[tauri::command]
pub fn w3o_import(scope: State<'_, Scope>, path: String) -> CmdResult<Vec<super::W3oPart>> {
    let path = scope.check(&path)?;
    super::w3o_import(path)
}

// The codec commands: a project's root, and a path inside it (relative, or a full one that must be inside too).

fn check_project_file(scope: &Scope, root: &str, path: &str) -> CmdResult<()> {
    scope.check(root)?;
    scope.check(&Path::new(root).join(path).to_string_lossy()).map(|_| ())
}

#[tauri::command]
pub fn codec_canonicalize(app: AppHandle, scope: State<'_, Scope>, root: String, path: String, text: String) -> CmdResult<String> {
    check_project_file(&scope, &root, &path)?;
    super::codec_canonicalize(app, root, path, text)
}

#[tauri::command]
pub async fn codec_decode(app: AppHandle, scope: State<'_, Scope>, root: String, path: String) -> CmdResult<tauri::ipc::Response> {
    check_project_file(&scope, &root, &path)?;
    super::codec_decode(app, root, path).await
}

#[tauri::command]
pub fn codec_write(app: AppHandle, scope: State<'_, Scope>, root: String, path: String, text: String) -> CmdResult<Stamp> {
    check_project_file(&scope, &root, &path)?;
    scope.check_write(&in_root(&root, &path))?;
    super::codec_write(app, root, path, text)
}

/// The game's Maps folder for the player's own maps. For the install the user set (game.installDir), the user folder
/// of the game it is in comes into the scope: packs go to its Maps, and the AI Editor's Test AI reads maps named
/// "Maps\…" from it, as the World Editor does.
#[tauri::command]
pub fn game_maps_folder(app: AppHandle, scope: State<'_, Scope>, install: String) -> CmdResult<String> {
    let maps = super::game_maps_folder(app.clone(), install.clone())?;
    if install == crate::settings::install_dir(&crate::settings::read(&super::config_dir(&app)?)) {
        if let Some(user) = Path::new(&maps).parent() {
            scope.allow_folder(user);
        }
    }
    Ok(maps)
}

#[derive(Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

fn with_filters<R: tauri::Runtime>(mut d: tauri_plugin_dialog::FileDialogBuilder<R>, title: Option<String>, filters: Option<Vec<Filter>>) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    if let Some(title) = title {
        d = d.set_title(title);
    }
    for f in filters.unwrap_or_default() {
        let exts: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
        d = d.add_filter(f.name, &exts);
    }
    d
}

/// `default_path` as the dialog plugin takes it: a folder opens there, a file's folder opens with its name filled in.
fn with_default_path<R: tauri::Runtime>(mut d: tauri_plugin_dialog::FileDialogBuilder<R>, default_path: Option<String>) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    if let Some(default) = default_path.filter(|p| !p.is_empty()) {
        // As the dialog plugin's own: on Windows its separators made native first.
        let default: PathBuf = Path::new(&default).components().collect();
        if default.is_dir() {
            d = d.set_directory(&default);
        } else {
            if let Some(parent) = default.parent().filter(|p| p.components().count() > 0) {
                d = d.set_directory(parent);
            }
            if let Some(name) = default.file_name() {
                d = d.set_file_name(name.to_string_lossy());
            }
        }
    }
    d
}

fn picked(p: tauri_plugin_dialog::FilePath) -> Option<PathBuf> {
    p.into_path().ok()
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// A native dialog to pick a file, files or a folder (the page's pickFile, pickFiles, pickFolder): what the user
/// picked comes into the scope (a folder with everything below it). Null when cancelled; a list for `multiple`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn dialog_open(window: tauri::Window, scope: State<'_, Scope>, title: Option<String>, filters: Option<Vec<Filter>>, multiple: Option<bool>, directory: Option<bool>, default_path: Option<String>) -> CmdResult<Value> {
    enum Picked {
        Folder(Option<PathBuf>),
        Many(Option<Vec<PathBuf>>),
        One(Option<PathBuf>),
    }
    let res = tauri::async_runtime::spawn_blocking(move || {
        let d = with_filters(window.dialog().file(), title, filters);
        #[cfg(any(windows, target_os = "macos"))]
        let d = d.set_parent(&window);
        // A remembered file asked for again (the page's pickAgain): the dialog opens at it.
        let d = with_default_path(d, default_path);
        if directory == Some(true) {
            Picked::Folder(d.blocking_pick_folder().and_then(picked))
        } else if multiple == Some(true) {
            Picked::Many(d.blocking_pick_files().map(|files| files.into_iter().filter_map(picked).collect()))
        } else {
            Picked::One(d.blocking_pick_file().and_then(picked))
        }
    })
    .await
    .map_err(backend::err)?;
    Ok(match res {
        Picked::Folder(Some(p)) => {
            scope.allow_folder(&p);
            scope.chose(&p);
            Value::String(text(&p))
        }
        Picked::Folder(None) | Picked::Many(None) | Picked::One(None) => Value::Null,
        Picked::Many(Some(files)) => {
            for f in &files {
                scope.allow_file(f);
                scope.chose(f);
            }
            Value::Array(files.iter().map(|f| Value::String(text(f))).collect())
        }
        Picked::One(Some(p)) => {
            scope.allow_file(&p);
            scope.chose(&p);
            Value::String(text(&p))
        }
    })
}

/// A native dialog to choose where to save (the page's pickSaveFile): the file chosen comes into the scope.
#[tauri::command]
pub async fn dialog_save(window: tauri::Window, scope: State<'_, Scope>, title: Option<String>, default_path: Option<String>, filters: Option<Vec<Filter>>) -> CmdResult<Option<String>> {
    let picked_path = tauri::async_runtime::spawn_blocking(move || {
        let d = with_filters(window.dialog().file(), title, filters);
        #[cfg(any(windows, target_os = "macos"))]
        let d = d.set_parent(&window);
        let d = with_default_path(d, default_path);
        d.blocking_save_file().and_then(picked)
    })
    .await
    .map_err(backend::err)?;
    Ok(picked_path.map(|p| {
        scope.allow_file(&p);
        scope.chose(&p);
        text(&p)
    }))
}

#[cfg(test)]
mod tests {
    /// The commands the page calls that take a path but aren't held here, each on purpose (see the module's list).
    const OPEN: &[&str] = &["fs_exists", "fs_stat", "path_normalize"];
    /// What an argument that names a place on disk is called.
    const PATHS: &[&str] = &["root", "path", "paths_on_disk", "dir", "map", "output", "install", "cwd", "from", "to", "project_root", "replaces", "folder", "file"];

    fn source(module: &str) -> &'static str {
        match module {
            "" => include_str!("lib.rs"),
            "commands::config" => include_str!("commands/config.rs"),
            "commands::fs" => include_str!("commands/fs.rs"),
            "commands::game" => include_str!("commands/game.rs"),
            "commands::launch" => include_str!("commands/launch.rs"),
            "commands::memory" => include_str!("commands/memory.rs"),
            "commands::objects" => include_str!("commands/objects.rs"),
            "commands::project" => include_str!("commands/project.rs"),
            "mcp" => include_str!("mcp.rs"),
            "mcpclients" => include_str!("mcpclients.rs"),
            "watcher" => include_str!("watcher.rs"),
            other => panic!("a command of module {other}: add its source here"),
        }
    }

    /// The names of `name`'s arguments in `src` (`fn name(a: T, b: U)`).
    fn arguments(src: &str, name: &str) -> Vec<String> {
        let at = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}"));
        let rest = &src[at + name.len() + 4..];
        let (mut depth, mut end) = (1, 0);
        for (i, c) in rest.char_indices() {
            match c {
                '(' | '<' => depth += 1,
                ')' | '>' => depth -= 1,
                _ => {}
            }
            if depth == 0 {
                end = i;
                break;
            }
        }
        rest[..end].split(',').filter_map(|a| a.split(':').next()).map(|a| a.trim().trim_start_matches("mut ").to_string()).filter(|a| !a.is_empty()).collect()
    }

    /// The commands of `lib`'s handler list that take a path and aren't scoped.rs's (nor in OPEN).
    fn unchecked(lib: &str, source: impl Fn(&str) -> &'static str) -> Vec<String> {
        let list = &lib[lib.find("generate_handler![").unwrap()..];
        let list = &list[..list.find("]);").unwrap()];
        let mut out = Vec::new();
        for entry in list.lines().skip(1).map(|l| l.trim().trim_end_matches(',')).filter(|l| !l.is_empty()) {
            if entry.starts_with("scoped::") {
                continue;
            }
            let (module, name) = entry.rsplit_once("::").unwrap_or(("", entry));
            if OPEN.contains(&name) {
                continue;
            }
            let args = arguments(source(module), name);
            if args.iter().any(|a| PATHS.contains(&a.as_str())) {
                out.push(format!("{entry}({})", args.join(", ")));
            }
        }
        out
    }

    /// The no-game runs (app-smoke's unpack with install "none", game.installDir a folder that isn't there) aren't
    /// refused: their reads fail as without the check. A folder that is there is checked.
    #[test]
    fn an_install_that_names_no_folder_is_no_game_not_a_refusal() {
        assert!(super::no_game_there("none"));
        assert!(super::no_game_there(&std::env::temp_dir().join("w3proj-no-such-game-folder").to_string_lossy()));
        assert!(!super::no_game_there(&std::env::temp_dir().to_string_lossy()));
    }

    #[test]
    fn the_backends_questions_are_answered_ahead_only_in_test_builds() {
        use super::test_answer;
        assert_eq!(test_answer(Some("yes".into()), true), Some(true));
        assert_eq!(test_answer(Some("no".into()), true), Some(false));
        assert_eq!(test_answer(Some("yes".into()), false), None, "a release build asks");
        assert_eq!(test_answer(Some("maybe".into()), true), None);
        assert_eq!(test_answer(None, true), None);
    }

    #[test]
    fn every_command_that_takes_a_path_is_checked() {
        let found = unchecked(source(""), source);
        assert!(found.is_empty(), "commands that take a path without scoped.rs's check: {found:?}");
        // Control: a command on a root, handed to the page as it is, is found.
        let before = "generate_handler![\n    scoped::fs_read_text,\n    audio_muted,\n    project_files,\n]);\nfn audio_muted() -> bool {}\nfn project_files(root: String) -> X {}";
        assert_eq!(unchecked(before, |_| before), vec!["project_files(root)".to_string()]);
    }
}
