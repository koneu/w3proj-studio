//! Tauri backend: exposes the w3proj core, file access, settings, extension
//! discovery and World Editor / game launching to the web UI.
//!
//! The backend stays small on purpose. Features live in UI extensions, which
//! reach the core only through these commands.

use std::sync::Arc;

mod commands;
mod extensions;
mod gamefind;
mod mcp;
mod mcpclients;
mod pagecrash;
mod scope;
mod scoped;
mod settings;
mod strays;
mod watcher;

use tauri::Manager;

use backend::{err, CmdResult};
// The commands by domain (commands/), under the names scoped.rs and the handler list call them by.
use commands::codecs::*;
use commands::config::*;
use commands::fs::*;
use commands::game::*;
use commands::git::*;
use commands::launch::*;
use commands::objects::*;
use commands::project::*;
use commands::merge::*;
use commands::recording::*;
use commands::replay::*;
use commands::terrain::*;
use commands::triggers::*;

/// Runs blocking work (the disk, the game's storage, a child process) on Tauri's blocking pool: not on the main
/// thread, where a command that isn't `async` runs and holds the window, nor on an async worker, where it holds the
/// other `async` commands. For work whose order doesn't matter; file commands that must keep theirs are `IN_ORDER`.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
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
    "project_create_files",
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
            commands::config::audio_muted,
            commands::memory::process_memory,
            commands::project::path_normalize,
            commands::fs::fs_stat,
            scoped::fs_stat_hashed,
            scoped::project_files,
            scoped::project_files_partial,
            scoped::project_folders,
            scoped::project_unpack,
            scoped::project_create,
            scoped::project_create_files,
            commands::config::ui_show_cursor,
            scoped::project_pack,
            scoped::pack_sizes,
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
            scoped::merge_setup,
            scoped::merge_conflicts,
            scoped::merge_settle,
            scoped::merge_forget,
            scoped::merge_references,
            scoped::merge_stage,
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
            commands::objects::objects_canonicalize,
            scoped::objects_export,
            scoped::objects_import,
            scoped::w3o_export,
            scoped::w3o_import,
            scoped::codec_canonicalize,
            scoped::codec_decode,
            scoped::codec_write,
            scoped::formats_list,
            scoped::format_customize,
            commands::config::guide_remove,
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
            scoped::drop_expand,
            scoped::drop_copy,
            scoped::fs_list_tree,
            scoped::fs_read_bytes,
            scoped::replay_read,
            scoped::replay_folder_list,
            scoped::replay_folder_read,
            scoped::replay_map_hashes,
            scoped::replay_map_sources,
            scoped::replay_map_digest,
            scoped::replay_map_source_add,
            scoped::replay_map_source_remove,
            scoped::replay_convert,
            scoped::recordings_list,
            scoped::recording_read,
            scoped::project_script,
            commands::fs::fs_exists,
            scoped::project_strays,
            scoped::project_fix_stray,
            scoped::reveal_in_explorer,
            commands::config::app_paths,
            scoped::extensions_scan,
            scoped::dialog_open,
            scoped::dialog_save,
            scoped::workspace_trust,
            scoped::workspace_trust_set,
            scoped::settings_write,
            scoped::world_editor_open,
            scoped::game_test_map,
            scoped::tool_run,
            scoped::tool_cancel,
            scoped::git_status,
            scoped::git_show,
            scoped::git_size,
            scoped::git_flat_at,
            commands::launch::tool_temp_dir,
            scoped::tool_temp_remove,
            commands::launch::watched_maps,
            scoped::project_watch,
            watcher::project_unwatch,
            scoped::game_find,
            scoped::game_maps_folder,
            scoped::game_info,
            scoped::game_list,
            scoped::game_resolve,
            scoped::game_resolve_many,
            scoped::game_read,
            commands::game::game_fast_transfer,
            commands::game::game_fast_transfer_served,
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
        .manage(pagecrash::PageCrash::default())
        // Files dragged from the file manager: the paths the system names (not the page's word) may be copied into the
        // project (scoped::drop_copy). Where the window takes drops (Linux: tauri.linux.conf.json), the page gets the
        // event too.
        // A close is the page's to answer, unless the page crashed (pagecrash.rs).
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => window.app_handle().state::<scope::Scope>().set_dropped(paths),
            tauri::WindowEvent::CloseRequested { .. } => pagecrash::close_requested(window.app_handle()),
            _ => {}
        })
        .on_page_load(|webview, load| {
            if load.event() == tauri::webview::PageLoadEvent::Finished {
                webview.app_handle().state::<pagecrash::PageCrash>().loaded();
            }
        })
        // What the page reaches on disk from the start (scope.rs): the settings folder and the app's temp folder (a tool
        // run's files); in a test build also the folders W3PROJ_SCOPE_EXTRA names.
        .setup(|app| {
            pagecrash::watch(app.handle())?;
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
            // What earlier runs left there (tool folders of ended processes, old ones, unheld old locks), off the start.
            std::thread::spawn(backend::tools::sweep_studio_temp);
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
        // These wait for a running pack (`backend::triggers::hold_writes`): on the main thread the window would too.
        for command in ["fs_mkdir", "format_customize", "objects_export", "w3o_export"] {
            assert!(in_order(command), "{command}");
        }
        // The app-smoke checks' probe of the main thread (inOrderOffMain, fileCommandsOffMain) stays there.
        assert!(!in_order("audio_muted"));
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
