//! The merge driver for unpacked maps (`backend::mergedriver`, as `w3proj git-setup` and `w3proj merge-conflicts`):
//! Project: Set Up Git Merge, and the conflicts it left listed in the Problems view and settled there.

use backend::{err, CmdResult};
use serde_json::Value;

use crate::mcp;

async fn blocking<T: serde::Serialize + Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || f().and_then(|v| serde_json::to_value(v).map_err(err))).await.map_err(err)?
}

/// Set Up Git Merge / its removal: the driver line names the w3proj next to this program (its name alone when there is
/// none).
pub(crate) async fn merge_setup(root: String, remove: bool) -> CmdResult<Value> {
    blocking(move || {
        let program = mcp::bridge_path().unwrap_or_else(|| "w3proj".to_string());
        backend::mergedriver::setup(std::path::Path::new(&root), &program, remove)
    })
    .await
}

pub(crate) async fn merge_conflicts(root: String) -> CmdResult<Value> {
    blocking(move || backend::mergedriver::entries(std::path::Path::new(&root))).await
}

pub(crate) async fn merge_settle(root: String, file: String, ids: Vec<String>, choice: String) -> CmdResult<Value> {
    blocking(move || {
        let choice = match choice.as_str() {
            "ours" => w3proj::merge::Choice::Ours,
            "theirs" => w3proj::merge::Choice::Theirs,
            other => return Err(format!("no such side: {other:?} (ours or theirs)")),
        };
        backend::mergedriver::settle(std::path::Path::new(&root), &file, &ids, choice)
    })
    .await
}

pub(crate) async fn merge_forget(root: String, file: String) -> CmdResult<Value> {
    blocking(move || backend::mergedriver::forget(std::path::Path::new(&root), &file)).await
}

pub(crate) async fn merge_references(root: String) -> CmdResult<Value> {
    blocking(move || backend::mergedriver::follow_references(std::path::Path::new(&root))).await
}

pub(crate) async fn merge_stage(root: String, files: Vec<String>) -> CmdResult<Value> {
    blocking(move || backend::mergedriver::stage(std::path::Path::new(&root), &files)).await
}
