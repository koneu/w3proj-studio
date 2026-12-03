//! Object data: canonical JSON, the game's binary files and `.w3o` in and out, Check Objects.

use std::path::Path;

use backend::{err, CmdResult};

/// Validates object-data JSON by encoding it, and returns it in canonical
/// formatting so edits from the UI produce minimal diffs. Runs on the `IN_ORDER` thread (`run`).
#[tauri::command]
pub(crate) fn objects_canonicalize(name: String, text: String) -> CmdResult<String> {
    let stem = name.strip_suffix(".json").unwrap_or(&name);
    let opt = w3proj::objdata::kind(stem).ok_or("not an object data file")?;
    let bin = w3proj::objdata::from_json(text.as_bytes(), opt).map_err(err)?;
    let json = w3proj::objdata::to_json(&bin, opt).map_err(err)?;
    String::from_utf8(json).map_err(err)
}

/// Writes object data (`text`, in project JSON) as the game's binary file, which the
/// World Editor imports. `name` says which kind, like `war3map.w3u`.
pub(crate) fn objects_export(name: String, text: String, path: String) -> CmdResult<()> {
    let opt = w3proj::objdata::kind(&name).ok_or("not an object data file")?;
    let bin = w3proj::objdata::from_json(text.as_bytes(), opt).map_err(err)?;
    w3proj::atomic::write(Path::new(&path), &bin).map_err(err)
}

/// Reads a binary object data file, like one the World Editor exported, as project JSON.
pub(crate) fn objects_import(name: String, path: String) -> CmdResult<String> {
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
pub(crate) fn w3o_export(parts: Vec<W3oPart>, path: String) -> CmdResult<()> {
    let parts: Vec<(String, String)> = parts.into_iter().map(|p| (p.kind, p.text)).collect();
    let bin = w3proj::w3o::pack_json(&parts).map_err(err)?;
    w3proj::atomic::write(Path::new(&path), &bin).map_err(err)
}

/// Reads a `.w3o` as the project JSON of each kind it holds.
pub(crate) fn w3o_import(path: String) -> CmdResult<Vec<W3oPart>> {
    let bin = std::fs::read(&path).map_err(err)?;
    let parts = w3proj::w3o::unpack_json(&bin).map_err(err)?;
    Ok(parts.into_iter().map(|(kind, text)| W3oPart { kind, text }).collect())
}

/// Check Objects: what the files of `map/objects/` get wrong (backend::objectview::check); [] without them.
pub(crate) async fn objects_check(root: String) -> CmdResult<Vec<w3proj::object_layout::check::Issue>> {
    tauri::async_runtime::spawn_blocking(move || backend::objectview::check(&root)).await.map_err(err)?
}

