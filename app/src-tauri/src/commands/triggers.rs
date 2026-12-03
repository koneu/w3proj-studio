//! The trigger tree (`map/triggers/`): read, plan, write, Check Trigger Tree and its fixes.

use backend::{err, CmdResult};
use serde_json::Value;
use tauri::AppHandle;

use crate::user_format_dirs;

/// The project's trigger tree (`map/triggers/`) in one call, as the app holds it (backend::triggers::read); null without
/// one. Off the UI thread: a big map has thousands of files.
pub(crate) async fn triggers_read(app: AppHandle, root: String) -> CmdResult<Option<backend::triggers::Read>> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::read(&root, &formats)).await.map_err(err)?
}

/// What saving the app's trigger tree would write and remove (backend::triggers::plan): nothing is written.
pub(crate) async fn triggers_plan(app: AppHandle, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::plan(&root, &formats, &save, create.unwrap_or(false)).and_then(|p| backend::triggers::plan_json(&p)))
        .await
        .map_err(err)?
}

/// Check Trigger Tree: what the files of `map/triggers/` get wrong (backend::triggers::check); [] without them.
pub(crate) async fn triggers_check(app: AppHandle, root: String) -> CmdResult<Vec<w3proj::trigger_check::Issue>> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::check(&root, &formats)).await.map_err(err)?
}
/// What Check Trigger Tree's fixes ("renumber", "order", "collapse") would write and remove (backend::triggers::fix):
/// nothing is written, the app writes them as one undoable edit.
pub(crate) async fn triggers_fix(app: AppHandle, root: String, fixes: Vec<String>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::fix(&root, &formats, &fixes)).await.map_err(err)?
}

/// Saves the app's trigger tree into `map/triggers/`, only the files whose content changed (backend::triggers::write).
pub(crate) async fn triggers_write(app: AppHandle, root: String, save: backend::triggers::Save, create: Option<bool>) -> CmdResult<backend::triggers::Written> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::triggers::write(&root, &formats, &save, create.unwrap_or(false))).await.map_err(err)?
}
