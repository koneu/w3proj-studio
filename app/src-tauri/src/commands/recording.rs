//! Recordings of a test game for the terrain view's Replay layer: the files Test Map's recorder (app/src/lib/script/
//! recorder.ts) wrote through the game's Preload natives into CustomMapData. Listed and read here, size-capped; the
//! page picks the newest run and parses the lines (app/src/lib/recording.ts). Read only.

use std::path::Path;

use backend::{err, CmdResult};
use serde::Serialize;

/// The most files a listing names (a folder of other maps' saves stays cheap to look at).
pub(crate) const MAX_LISTED: usize = 20_000;
/// The biggest recording file read: a chunk the recorder writes is closed at 2,000 lines of under 200 bytes.
pub(crate) const MAX_FILE: u64 = 8 << 20;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    name: String,
    mtime_ms: u64,
    size: u64,
}

/// The `.txt` files directly in `folder` with their modification time and size; `None` when the folder isn't there
/// (no test game was recorded), an error when it is there and can't be read.
pub(crate) async fn recordings_list(folder: String) -> CmdResult<Option<Vec<Listed>>> {
    crate::blocking(move || list(Path::new(&folder))).await
}

fn list(folder: &Path) -> CmdResult<Option<Vec<Listed>>> {
    let entries = match std::fs::read_dir(folder) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", folder.display())),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(err)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.to_ascii_lowercase().ends_with(".txt") {
            continue;
        }
        // A link or folder by that name isn't a recording.
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime_ms = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        out.push(Listed { name, mtime_ms, size: meta.len() });
        if out.len() >= MAX_LISTED {
            break;
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Some(out))
}

/// One recording file's text (invalid UTF-8 replaced: the recorder writes ASCII). One bigger than `MAX_FILE` is
/// refused before it is read.
pub(crate) async fn recording_read(path: String) -> CmdResult<String> {
    crate::blocking(move || read(Path::new(&path))).await
}

fn read(path: &Path) -> CmdResult<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut bytes = Vec::new();
    // Read through the cap, not by the size asked first: a file growing meanwhile is still cut off.
    file.take(MAX_FILE + 1).read_to_end(&mut bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    if bytes.len() as u64 > MAX_FILE {
        return Err(format!("{} is bigger than {} MB: not a recording of Test Map's", path.display(), MAX_FILE >> 20));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_text_files_only_and_tells_a_missing_folder_from_a_file_in_its_place() {
        let dir = std::env::temp_dir().join(format!("w3proj-recordings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub.txt")).unwrap();
        std::fs::write(dir.join("b-1-0.txt"), "call Preload( \"x\" )").unwrap();
        std::fs::write(dir.join("a-1-0.TXT"), "").unwrap();
        std::fs::write(dir.join("other.pld"), "").unwrap();
        let listed = list(&dir).unwrap().unwrap();
        assert_eq!(listed.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), ["a-1-0.TXT", "b-1-0.txt"]);
        assert_eq!(listed[1].size, 19);
        assert!(listed[1].mtime_ms > 0);
        assert_eq!(list(&dir.join("missing")).unwrap(), None, "no folder: none");
        assert!(list(&dir.join("b-1-0.txt")).is_err(), "a file where the folder should be is an error, not none");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_up_to_the_cap_and_refuses_a_bigger_file() {
        let dir = std::env::temp_dir().join(format!("w3proj-recording-read-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("ok.txt");
        std::fs::write(&ok, b"call Preload( \"p\xff\" )").unwrap();
        assert_eq!(read(&ok).unwrap(), "call Preload( \"p\u{fffd}\" )");
        let big = dir.join("big.txt");
        std::fs::File::create(&big).unwrap().set_len(MAX_FILE + 1).unwrap();
        assert!(read(&big).unwrap_err().contains("bigger than"));
        let at = dir.join("at.txt");
        std::fs::File::create(&at).unwrap().set_len(MAX_FILE).unwrap();
        assert_eq!(read(&at).unwrap().len() as u64, MAX_FILE, "control: one at the cap is read");
        assert!(read(&dir.join("missing.txt")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
