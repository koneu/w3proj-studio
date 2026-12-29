//! Codec-backed project files (decode, canonicalize, write) and the format definitions in effect.

use std::path::{Path, PathBuf};

use backend::{err, exists_checked, CmdResult, Stamp};
use serde::Serialize;
use tauri::AppHandle;
use w3proj::Registry;

use crate::config_dir;

/// Validates a codec-backed project file (e.g. `map/war3map.w3i.json`) by
/// encoding it to the archive format, and returns it in canonical form. Runs on the `IN_ORDER` thread (`run`).
pub(crate) fn codec_canonicalize(app: AppHandle, root: String, path: String, text: String) -> CmdResult<String> {
    backend::codec_canonicalize(&root, &path, &text, &user_format_dirs(&app)?)
}

/// Decodes a raw project file (e.g. `map/war3map.doo`) to JSON with the
/// format definitions in effect, for viewers that read either form. Off the UI thread: a big file
/// takes a while to read and decode. The JSON goes to the page as its UTF-8 bytes (an ArrayBuffer there, made a string
/// by `invoke` in app/src/workbench/backend.ts), not as a JSON string: no escaping here, one parse there.
pub(crate) async fn codec_decode(app: AppHandle, root: String, path: String) -> CmdResult<tauri::ipc::Response> {
    let json = tauri::async_runtime::spawn_blocking(move || backend::codec_decode(&root, &path, &user_format_dirs(&app)?)).await.map_err(err)??;
    Ok(tauri::ipc::Response::new(json.into_bytes()))
}

/// Encodes JSON (as produced by `codec_decode`) back to the archive format
/// and writes it to a raw project file (e.g. `map/war3map.doo`). Runs on the `IN_ORDER` thread (`run`).
pub(crate) fn codec_write(app: AppHandle, root: String, path: String, text: String) -> CmdResult<Stamp> {
    codec_write_held(&root, &path, &text, &user_format_dirs(&app)?)
}

/// Not while a pack reads the project (`backend::triggers::hold_writes`, as the page's other writes, commands/fs.rs).
fn codec_write_held(root: &str, path: &str, text: &str, formats: &[PathBuf]) -> CmdResult<Stamp> {
    let _writes = backend::triggers::hold_writes();
    backend::codec_write(root, path, text, formats)
}

/// The app's user format folder: `<config>/formats`.
pub(crate) fn user_format_dirs(app: &AppHandle) -> CmdResult<Vec<PathBuf>> {
    Ok(vec![config_dir(app)?.join("formats")])
}

#[derive(Serialize)]
pub(crate) struct FormatInfo {
    name: String,
    description: String,
    files: Vec<String>,
    /// "builtin", or the definition file's path.
    source: String,
    builtin: bool,
}

/// Format definitions in effect for a project (or without one).
pub(crate) fn formats_list(app: AppHandle, root: Option<String>) -> CmdResult<Vec<FormatInfo>> {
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
pub(crate) fn format_customize(root: String, name: String) -> CmdResult<String> {
    let text = w3proj::format::builtin_text(&name).ok_or_else(|| format!("no built-in format {name:?}"))?;
    let dir = w3proj::format::project_dir(Path::new(&root));
    // A pack reads the project's formats: not meanwhile (as `codec_write_held`).
    let _writes = backend::triggers::hold_writes();
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!("{name}.json"));
    if !exists_checked(&path)? {
        w3proj::atomic::write(&path, text.as_bytes()).map_err(err)?;
    }
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod lock_tests {
    use super::*;
    use crate::commands::{runs_while_a_pack_reads, waits_while_a_pack_reads};

    /// `codec_write` waits while a pack reads the project, whatever it then answers (here a refusal: no such project);
    /// decoding a file doesn't (control).
    #[test]
    fn a_codec_write_waits_while_a_pack_reads_the_project() {
        let root = std::env::temp_dir().join("w3proj-codec-lock-test-none").to_string_lossy().into_owned();
        let r = root.clone();
        assert!(waits_while_a_pack_reads(move || drop(codec_write_held(&r, "map/war3map.doo", "{}", &[]))), "codec_write");
        assert!(runs_while_a_pack_reads(move || drop(backend::codec_decode(&root, "map/war3map.doo", &[]))), "codec_decode only reads");
    }

    /// `format_customize` waits while a pack reads the project, then writes the definition.
    #[test]
    fn a_format_copied_into_the_project_waits_while_a_pack_reads_it() {
        let dir = std::env::temp_dir().join(format!("w3proj-format-lock-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let name = Registry::default().formats()[0].def.name.clone();
        let (root, n) = (dir.to_string_lossy().into_owned(), name.clone());
        assert!(waits_while_a_pack_reads(move || drop(format_customize(root, n).unwrap())), "format_customize");
        assert!(w3proj::format::project_dir(&dir).join(format!("{name}.json")).is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

