//! A split terrain (`map/terrain/`): split, create, convert, relayout, open subterrains, checks and fixes, merge hook.

use backend::{err, CmdResult};
use serde_json::Value;
use tauri::AppHandle;

use crate::{mcp, user_format_dirs};

/// Splits the project's terrain and placed objects into `map/terrain/` (`backend::flatview::split`): `rects` as
/// `name:x,y,w,h`, none for one subterrain `main`. The refusal's reason (corners left uncovered that differ from
/// the default corner, …) is the error; nothing is written then.
pub(crate) async fn terrain_split(root: String, rects: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        // The terrain writers here (split, create, convert, set_open, relayout) rewrite many files at once: not while a
        // pack reads them (backend::triggers::hold_writes). fix_ids/fix_ranges write nothing (the page writes their plan).
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::flatview::split(&root, &rects)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// A new project's first terrain and placed objects (New Map), given as the flat files, written as the split layout
/// (`backend::flatview::create`): no flat terrain file reaches the disk.
pub(crate) async fn terrain_create(root: String, files: std::collections::BTreeMap<String, String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::flatview::create(&root, files)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// Converts a project opened in the app whose terrain is still flat, its chapter maps too (`backend::flatview::
/// convert_on_open`): what was converted, what stayed flat and why, and the message for the user. Called once per open,
/// before the project's files are listed (not by the refreshes that read `project_open` again).
pub(crate) async fn terrain_convert_on_open(path: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::flatview::convert_on_open(&path)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// "Install Merge Hook" / "Remove Merge Hook" (`backend::mergehook`, as `w3proj terrain merge-hook`): the hook runs the
/// w3proj next to this program (its name alone when there is none; W3PROJ_BIN overrides it when the hook runs).
pub(crate) async fn terrain_merge_hook(root: String, remove: bool) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let program = mcp::bridge_path().unwrap_or_else(|| "w3proj".to_string());
        serde_json::to_value(backend::mergehook::run(std::path::Path::new(&root), remove, &program)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// New, resized, renamed and joined subterrains (`backend::flatview::relayout`); `undoable`: kept so
/// `terrain_relayout_undo` can take it back (`backend::flatview::relayout_undoable`, the layout editor's Apply).
pub(crate) async fn terrain_relayout(root: String, plan: Vec<String>, undoable: Option<bool>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        // Rewrites many terrain files at once: not while a pack reads them (backend::triggers::hold_writes).
        let _writes = backend::triggers::hold_writes();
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
pub(crate) async fn terrain_relayout_undo(root: String, id: u64, redo: Option<bool>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::flatview::relayout_undo(&root, id, redo == Some(true))?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// What `terrain_relayout` would do, nothing written (`backend::flatview::relayout_preview`).
pub(crate) async fn terrain_relayout_preview(root: String, plan: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::relayout_preview(&root, &plan)?).map_err(err))
        .await
        .map_err(err)?
}

/// What `terrain_split` would do, nothing written (`backend::flatview::split_preview`).
pub(crate) async fn terrain_split_preview(root: String, rects: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::split_preview(&root, &rects)?).map_err(err))
        .await
        .map_err(err)?
}

/// What the app's creation-number allocator goes by in a split project (`backend::flatview::id_layout`); null for a
/// flat one.
pub(crate) async fn terrain_id_layout(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::id_layout(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// Which subterrains of a split project are open (`backend::flatview::open_state`); null for a flat one.
pub(crate) async fn terrain_open_state(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::open_state(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// The doodads reaching into a partial load's open part from beyond its halo (`backend::flatview::reach_doodads`): a
/// flat war3map.doo.json text, or null.
pub(crate) async fn terrain_reach_doodads(root: String, reach: f64) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::reach_doodads(&root, reach)?).map_err(err))
        .await
        .map_err(err)?
}

/// Open Subterrains…: opens these subterrains (`backend::flatview::set_open`); the new state.
pub(crate) async fn terrain_set_open(root: String, names: Vec<String>) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::flatview::set_open(&root, &names)?).map_err(err)
    })
    .await
    .map_err(err)?
}

/// "Check Terrain IDs": creation numbers twice, overlapping id ranges, numbers outside their ranges
/// (`backend::flatview::check`).
pub(crate) async fn terrain_check(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || backend::flatview::check(&root)).await.map_err(err)?
}

/// "Fix Duplicate Creation Numbers…": the plan and the new files' text, nothing written (`backend::flatview::fix_ids`;
/// the app writes the files as one undoable edit).
pub(crate) async fn terrain_fix_ids(app: AppHandle, root: String, mode: Option<String>) -> CmdResult<Value> {
    let formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || backend::flatview::fix_ids(&root, mode.as_deref(), false, &formats)).await.map_err(err)?
}

/// "Re-assign Overlapping ID Ranges…": the plan and the new files' text, nothing written (`backend::flatview::fix_ranges`;
/// the app writes the files as one undoable edit).
pub(crate) async fn terrain_fix_ranges(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || backend::flatview::fix_ranges(&root, false)).await.map_err(err)?
}

/// "Check Terrain Seams": the split project's whole terrain from disk, closed subterrains too, and its rectangles
/// (`backend::flatview::whole`); null for a flat one.
pub(crate) async fn terrain_whole(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::flatview::whole(&root)?).map_err(err))
        .await
        .map_err(err)?
}

#[cfg(test)]
mod lock_tests {
    use super::*;
    use crate::commands::{runs_while_a_pack_reads, waits_while_a_pack_reads};
    use tauri::async_runtime::block_on;

    /// Each terrain writer waits while a pack reads the project (`backend::triggers::hold_writes`), whatever it then
    /// answers (an empty folder: mostly a refusal); read-only commands don't (control).
    #[test]
    fn the_terrain_writers_wait_while_a_pack_reads_the_project() {
        let dir = std::env::temp_dir().join(format!("w3proj-terrain-lock-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().into_owned();
        let r = root.clone();
        assert!(waits_while_a_pack_reads(move || drop(block_on(terrain_split(r, Vec::new())))), "terrain_split");
        let r = root.clone();
        assert!(waits_while_a_pack_reads(move || drop(block_on(terrain_create(r, Default::default())))), "terrain_create");
        let r = root.clone();
        assert!(waits_while_a_pack_reads(move || drop(block_on(terrain_convert_on_open(r)))), "terrain_convert_on_open");
        let r = root.clone();
        assert!(waits_while_a_pack_reads(move || drop(block_on(terrain_set_open(r, Vec::new())))), "terrain_set_open");
        let r = root.clone();
        assert!(runs_while_a_pack_reads(move || drop(block_on(terrain_open_state(r)))), "terrain_open_state only reads");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
