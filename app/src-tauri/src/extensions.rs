//! Finding the user's and a project's own extensions (`extensions_scan`).

use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
pub struct ExternalExtension {
    pub dir: String,
    pub source: &'static str,
    pub manifest: Value,
    pub main_source: Option<String>,
}

/// The file an extension's `main` names, when it is inside the extension's folder `dir`: a relative path without `..`,
/// and, resolved through any link, still below the folder. Anything else (an absolute path, a climb out, a link that
/// leads elsewhere) is None: an extension's manifest can't make the app read and run another file of the computer.
pub fn main_inside(dir: &Path, main: &str) -> Option<PathBuf> {
    let rel = Path::new(main);
    if main.is_empty() || rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return None;
    }
    let folder = std::fs::canonicalize(dir).ok()?;
    let file = std::fs::canonicalize(dir.join(rel)).ok()?;
    (file.starts_with(&folder) && file.is_file()).then_some(file)
}

/// The extensions in the folders below `dir` (each with an `extension.json`), sorted by folder.
pub fn scan(dir: &Path, source: &'static str, out: &mut Vec<ExternalExtension>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort();
    for d in dirs {
        let Ok(text) = std::fs::read_to_string(d.join("extension.json")) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let main = manifest
            .get("main")
            .and_then(Value::as_str)
            .and_then(|m| main_inside(&d, m))
            .and_then(|m| std::fs::read_to_string(m).ok());
        out.push(ExternalExtension {
            dir: d.to_string_lossy().into_owned(),
            source,
            manifest,
            main_source: main,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-ext-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("exts/one/lib")).unwrap();
        std::fs::write(dir.join("exts/one/main.js"), "export function activate() {}").unwrap();
        std::fs::write(dir.join("exts/one/lib/more.js"), "more").unwrap();
        std::fs::write(dir.join("secret.js"), "secret").unwrap();
        dir
    }

    #[test]
    fn main_is_read_only_from_inside_the_extension_folder() {
        let dir = folder("main");
        let ext = dir.join("exts/one");
        assert!(main_inside(&ext, "main.js").is_some());
        assert!(main_inside(&ext, "./lib/more.js").is_some());
        assert_eq!(main_inside(&ext, "../../secret.js"), None, "a climb out");
        assert_eq!(main_inside(&ext, "lib/../main.js"), None, "any `..` at all");
        assert_eq!(main_inside(&ext, &dir.join("secret.js").to_string_lossy()), None, "an absolute path");
        assert_eq!(main_inside(&ext, ""), None);
        assert_eq!(main_inside(&ext, "lib"), None, "a folder");
        assert_eq!(main_inside(&ext, "missing.js"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_extension_folder_isnt_followed() {
        let dir = folder("link");
        let ext = dir.join("exts/one");
        std::os::unix::fs::symlink(dir.join("secret.js"), ext.join("link.js")).unwrap();
        std::os::unix::fs::symlink(&dir, ext.join("up")).unwrap();
        assert_eq!(main_inside(&ext, "link.js"), None);
        assert_eq!(main_inside(&ext, "up/secret.js"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_scan_leaves_out_a_main_outside_the_folder() {
        let dir = folder("scan");
        std::fs::write(dir.join("exts/one/extension.json"), r#"{"id":"one","main":"../../secret.js"}"#).unwrap();
        let mut out = Vec::new();
        scan(&dir.join("exts"), "project", &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].main_source, None);
        std::fs::write(dir.join("exts/one/extension.json"), r#"{"id":"one","main":"main.js"}"#).unwrap();
        let mut out = Vec::new();
        scan(&dir.join("exts"), "project", &mut out);
        assert_eq!(out[0].main_source.as_deref(), Some("export function activate() {}"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
