//! The settings folder and what lives in it (guides, user extensions, Workspace Trust), and the window's small asks:
//! the mouse pointer before a dialog, whether sound is muted.

use std::path::{Path, PathBuf};

use backend::{err, CmdResult};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::extensions;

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
pub(crate) fn ui_show_cursor(app: AppHandle) -> CmdResult<()> {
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


pub(crate) fn config_dir(app: &AppHandle) -> CmdResult<PathBuf> {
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
pub(crate) struct Paths {
    config_dir: String,
    settings: String,
    user_extensions: String,
    user_guides: String,
}

#[tauri::command]
pub(crate) fn app_paths(app: AppHandle) -> CmdResult<Paths> {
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
pub(crate) fn guide_remove(app: AppHandle, topic: String) -> CmdResult<()> {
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
pub(crate) fn extensions_scan(app: AppHandle, project_root: Option<String>) -> CmdResult<Vec<extensions::ExternalExtension>> {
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
pub(crate) struct TrustState {
    /// The user's answer for this folder; null when never asked.
    trusted: Option<bool>,
    /// Whether the project has extensions of its own (a project without any is never asked).
    extensions: bool,
}

/// Workspace Trust of a project root: the stored answer and whether there is anything to trust. A trust file that can't
/// be read is an error (the page takes it for "not trusted" and asks nothing).
pub(crate) fn workspace_trust(app: AppHandle, root: String) -> CmdResult<TrustState> {
    Ok(TrustState { trusted: extensions::trusted(&config_dir(&app)?, &root)?, extensions: extensions::project_has_extensions(Path::new(&root)) })
}

/// Stores the user's Workspace Trust answer for a project root (in the settings folder, not the project); the page calls
/// it through `scoped::workspace_trust_set`, which asks the user before trusting.
pub(crate) fn workspace_trust_set(app: AppHandle, root: String, trusted: bool) -> CmdResult<()> {
    extensions::set_trusted(&config_dir(&app)?, &root, trusted)
}

/// Whether the app's sound is muted for this run (`W3PROJ_MUTE` set to anything but empty or 0): the tests start it so.
fn mute_flag(value: Option<std::ffi::OsString>) -> bool {
    value.is_some_and(|v| !v.is_empty() && v != "0")
}

#[tauri::command]
pub(crate) fn audio_muted() -> bool {
    mute_flag(std::env::var_os("W3PROJ_MUTE"))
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
