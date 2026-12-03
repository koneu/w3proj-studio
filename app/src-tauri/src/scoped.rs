//! The file commands as the page calls them, each held to the backend's scope (`scope.rs`) before the command of the
//! same name in `lib.rs` runs; and the commands that widen the scope: a project opened or made, a dialog's pick.
//! `fs_exists`, `fs_stat` and `fs_stat_hashed` stay open: they tell whether a file is there and when it changed, never
//! what is in it (the page checks a game program or a folder a new map would go to before anything is picked).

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
) -> CmdResult<Value> {
    scope.may_make_project(&dir)?;
    scope.allow_folder(Path::new(&dir));
    super::project_unpack(app, map, dir, allow_incomplete, install, refuse_deletes, replaces, overwrite_mdl_headers).await
}

#[tauri::command]
pub fn fs_read_text(scope: State<'_, Scope>, path: String) -> CmdResult<String> {
    scope.check(&path)?;
    super::fs_read_text(path)
}

#[tauri::command]
pub fn fs_write_text(scope: State<'_, Scope>, path: String, text: String) -> CmdResult<Stamp> {
    scope.check(&path)?;
    super::fs_write_text(path, text)
}

#[tauri::command]
pub fn fs_write_bytes(scope: State<'_, Scope>, request: tauri::ipc::Request<'_>) -> CmdResult<Stamp> {
    super::fs_write_bytes(request, |path| scope.check(path))
}

#[tauri::command]
pub fn fs_read_bytes(scope: State<'_, Scope>, path: String) -> CmdResult<tauri::ipc::Response> {
    scope.check(&path)?;
    super::fs_read_bytes(path)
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

#[tauri::command]
pub fn fs_remove_held(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_remove_held(root, path)
}

#[tauri::command]
pub fn fs_delete(scope: State<'_, Scope>, root: String, path: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_delete(root, path)
}

#[tauri::command]
pub fn fs_rename(scope: State<'_, Scope>, root: String, from: String, to: String) -> CmdResult<()> {
    scope.check(&root)?;
    super::fs_rename(root, from, to)
}

#[tauri::command]
pub async fn fs_copy(scope: State<'_, Scope>, from: String, to: String) -> CmdResult<()> {
    scope.check(&from)?;
    scope.check(&to)?;
    super::fs_copy(from, to).await
}

#[tauri::command]
pub async fn fs_list_tree(scope: State<'_, Scope>, path: String) -> CmdResult<Vec<String>> {
    scope.check(&path)?;
    super::fs_list_tree(path).await
}

// Object data in and out of the World Editor's files: paths picked in a dialog.

#[tauri::command]
pub fn objects_export(scope: State<'_, Scope>, name: String, text: String, path: String) -> CmdResult<()> {
    scope.check(&path)?;
    super::objects_export(name, text, path)
}

#[tauri::command]
pub fn objects_import(scope: State<'_, Scope>, name: String, path: String) -> CmdResult<String> {
    scope.check(&path)?;
    super::objects_import(name, path)
}

#[tauri::command]
pub fn w3o_export(scope: State<'_, Scope>, parts: Vec<super::W3oPart>, path: String) -> CmdResult<()> {
    scope.check(&path)?;
    super::w3o_export(parts, path)
}

#[tauri::command]
pub fn w3o_import(scope: State<'_, Scope>, path: String) -> CmdResult<Vec<super::W3oPart>> {
    scope.check(&path)?;
    super::w3o_import(path)
}

// The codec commands: a project's root, and a path inside it (relative, or a full one that must be inside too).

fn check_project_file(scope: &Scope, root: &str, path: &str) -> CmdResult<()> {
    scope.check(root)?;
    scope.check(&Path::new(root).join(path).to_string_lossy())
}

#[tauri::command]
pub fn codec_canonicalize(app: AppHandle, scope: State<'_, Scope>, root: String, path: String, text: String) -> CmdResult<String> {
    check_project_file(&scope, &root, &path)?;
    super::codec_canonicalize(app, root, path, text)
}

#[tauri::command]
pub async fn codec_decode(app: AppHandle, scope: State<'_, Scope>, root: String, path: String) -> CmdResult<String> {
    check_project_file(&scope, &root, &path)?;
    super::codec_decode(app, root, path).await
}

#[tauri::command]
pub fn codec_write(app: AppHandle, scope: State<'_, Scope>, root: String, path: String, text: String) -> CmdResult<Stamp> {
    check_project_file(&scope, &root, &path)?;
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
    let d = with_filters(window.dialog().file(), title, filters);
    #[cfg(any(windows, target_os = "macos"))]
    let d = d.set_parent(&window);
    // A remembered file asked for again (the page's pickAgain): the dialog opens at it.
    let d = with_default_path(d, default_path);
    if directory == Some(true) {
        return Ok(match d.blocking_pick_folder().and_then(picked) {
            Some(p) => {
                scope.allow_folder(&p);
                Value::String(text(&p))
            }
            None => Value::Null,
        });
    }
    if multiple == Some(true) {
        let Some(files) = d.blocking_pick_files() else { return Ok(Value::Null) };
        let files: Vec<PathBuf> = files.into_iter().filter_map(picked).collect();
        for f in &files {
            scope.allow_file(f);
        }
        return Ok(Value::Array(files.iter().map(|f| Value::String(text(f))).collect()));
    }
    Ok(match d.blocking_pick_file().and_then(picked) {
        Some(p) => {
            scope.allow_file(&p);
            Value::String(text(&p))
        }
        None => Value::Null,
    })
}

/// A native dialog to choose where to save (the page's pickSaveFile): the file chosen comes into the scope.
#[tauri::command]
pub async fn dialog_save(window: tauri::Window, scope: State<'_, Scope>, title: Option<String>, default_path: Option<String>, filters: Option<Vec<Filter>>) -> CmdResult<Option<String>> {
    let d = with_filters(window.dialog().file(), title, filters);
    #[cfg(any(windows, target_os = "macos"))]
    let d = d.set_parent(&window);
    let d = with_default_path(d, default_path);
    Ok(d.blocking_save_file().and_then(picked).map(|p| {
        scope.allow_file(&p);
        text(&p)
    }))
}
