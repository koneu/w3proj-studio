//! Replays (.w3g) for the terrain view's Replay layer: read by `w3proj::replay`, handed to the page as JSON (the page
//! doesn't parse replays itself).

use std::path::Path;

use backend::{err, CmdResult};
use serde_json::Value;

/// The replay at `path`, as `w3proj::replay::parse` reads it; its error (not a replay, damaged, an older build) as the
/// answer's error. Off the main thread: an hour-long game is a few MB of records.
pub(crate) async fn replay_read(path: String) -> CmdResult<Value> {
    crate::blocking(move || {
        let bytes = backend::read_bytes(Path::new(&path))?;
        let replay = w3proj::replay::parse(&bytes).map_err(|e| e.to_string())?;
        serde_json::to_value(replay).map_err(err)
    })
    .await
}

/// The `.w3g` files directly in `folder` (names), for "Replay: Open Folder…" (w3proj::replay::folder_list).
pub(crate) async fn replay_folder_list(folder: String) -> CmdResult<Vec<String>> {
    crate::blocking(move || w3proj::replay::folder_list(Path::new(&folder))).await
}

/// One file of such a folder: `{replay}` or `{skipped: {kind, message}}` (w3proj::replay::folder_read).
pub(crate) async fn replay_folder_read(path: String) -> CmdResult<Value> {
    crate::blocking(move || Ok(w3proj::replay::folder_read(Path::new(&path)))).await
}

/// The MD5 and SHA-1 of the project's packed map files, which a replay may name its map by
/// (w3proj::replay::map_hashes: each `{path, md5, sha1}`, `{path, missing}` or `{path, error}`).
pub(crate) async fn replay_map_hashes(paths: Vec<String>) -> CmdResult<Value> {
    crate::blocking(move || Ok(w3proj::replay::map_hashes(&paths))).await
}

/// The map identities the project records (w3proj.toml `[[replay.maps]]`, w3proj::project::map_sources::list):
/// `{maps, problems}`. A manifest that can't be read is the answer's error.
pub(crate) async fn replay_map_sources(root: String) -> CmdResult<Value> {
    crate::blocking(move || serde_json::to_value(w3proj::project::map_sources::list(Path::new(&root)).map_err(err)?).map_err(err)).await
}

/// The project's map/ folder's fingerprint now (map_sources::map_digest), to tell whether the map changed since an
/// identity was recorded; null for a project with no map/.
pub(crate) async fn replay_map_digest(root: String) -> CmdResult<Value> {
    crate::blocking(move || Ok(w3proj::project::map_sources::map_digest(Path::new(&root)).map_err(err)?.into())).await
}

/// Records an identity: the map file `file` ("Replay: This Project Is Also Map…"), else `entry` (a replay group's
/// `name` or `md5`/`sha1`, the folder report's "…and remember"), with the date and the map digest. `{added, entry}`:
/// `added` false when the project knew that map already. Not while a pack reads the project (`hold_writes`).
pub(crate) async fn replay_map_source_add(root: String, file: Option<String>, entry: Option<w3proj::project::map_sources::MapSource>) -> CmdResult<Value> {
    use w3proj::project::map_sources as ms;
    crate::blocking(move || {
        let root = Path::new(&root);
        let source = match (file, entry) {
            (Some(file), _) => ms::of_file(root, Path::new(&file), ms::FROM_ADDED).map_err(err)?,
            (None, Some(e)) => ms::MapSource {
                from: ms::FROM_REMEMBERED.into(),
                date: Some(ms::utc_now()),
                map_digest: ms::map_digest(root).map_err(err)?,
                ..e
            },
            (None, None) => return Err("replay_map_source_add takes a file or an entry".into()),
        };
        let _writes = backend::triggers::hold_writes();
        let added = ms::add(root, source.clone()).map_err(err)?;
        Ok(serde_json::json!({ "added": added, "entry": source }))
    })
    .await
}

/// Removes the identity `entry` names (map_sources::remove): whether one was there.
pub(crate) async fn replay_map_source_remove(root: String, entry: w3proj::project::map_sources::MapSource) -> CmdResult<bool> {
    crate::blocking(move || {
        let _writes = backend::triggers::hold_writes();
        w3proj::project::map_sources::remove(Path::new(&root), &entry).map_err(err)
    })
    .await
}

/// "Replay: Convert…": `input` written to `output` with the map path `map_path` (w3proj::replay::convert_file: the
/// input never written, an output that is there refused unless `force`).
pub(crate) async fn replay_convert(input: String, output: String, map_path: String, force: bool) -> CmdResult<Value> {
    crate::blocking(move || {
        let c = w3proj::replay::convert_file(Path::new(&input), Path::new(&output), &map_path, force)?;
        serde_json::to_value(c).map_err(err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_replay_and_refuses_what_isnt_one() {
        let dir = std::env::temp_dir().join(format!("w3proj-replay-cmd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("a.w3g");
        std::fs::write(&good, w3proj::replay::write::sample("Maps/x.w3x")).unwrap();
        let bad = dir.join("b.w3g");
        std::fs::write(&bad, b"not a replay").unwrap();
        let v = tauri::async_runtime::block_on(replay_read(good.to_string_lossy().into_owned())).unwrap();
        assert_eq!(v["mapPath"], "Maps/x.w3x");
        assert_eq!(v["orders"].as_array().unwrap().len(), 6);
        let e = tauri::async_runtime::block_on(replay_read(bad.to_string_lossy().into_owned())).unwrap_err();
        assert!(e.contains("not a Warcraft III replay"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
