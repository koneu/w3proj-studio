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
    write_export(Path::new(&path), &bin)
}

/// The file picked may be one of the project: not while a pack reads it (`backend::triggers::hold_writes`, as the page's
/// other writes, commands/fs.rs). Held for the write alone, not while the data is encoded.
fn write_export(path: &Path, bytes: &[u8]) -> CmdResult<()> {
    let _writes = backend::triggers::hold_writes();
    w3proj::atomic::write(path, bytes).map_err(err)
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
    write_export(Path::new(&path), &bin)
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

#[cfg(test)]
mod lock_tests {
    use super::*;
    use crate::commands::{runs_while_a_pack_reads, waits_while_a_pack_reads};

    /// Both exports wait while a pack reads the project and write afterwards; importing the file back doesn't (control).
    #[test]
    fn the_exports_wait_while_a_pack_reads_the_project() {
        let dir = std::env::temp_dir().join(format!("w3proj-objects-lock-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let units = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map/war3map.w3u.json");
        let text = std::fs::read_to_string(units).unwrap();
        let (one, all) = (dir.join("a.w3u").to_string_lossy().into_owned(), dir.join("a.w3o").to_string_lossy().into_owned());
        let (t, p) = (text.clone(), one.clone());
        assert!(waits_while_a_pack_reads(move || objects_export("war3map.w3u".into(), t, p).unwrap()), "objects_export");
        let p = all.clone();
        assert!(waits_while_a_pack_reads(move || w3o_export(vec![W3oPart { kind: "w3u".into(), text }], p).unwrap()), "w3o_export");
        assert!(runs_while_a_pack_reads(move || drop(objects_import("war3map.w3u".into(), one).unwrap())), "objects_import only reads");
        assert_eq!(w3o_import(all).unwrap().len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

