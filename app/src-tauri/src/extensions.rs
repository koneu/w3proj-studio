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
    /// Why its extension.json can't be used; `manifest` then only names it, by its folder.
    pub error: Option<String>,
}

/// An extension's manifest (a UTF-8 byte order mark before it is fine): JSON, an object, with an id. None: no such file.
fn read_manifest(file: &Path) -> Option<Result<Value, String>> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => return Some(Err(format!("extension.json can't be read: {e}"))),
    };
    Some(match serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) {
        Err(e) => Err(format!("extension.json isn't valid JSON: {e}")),
        Ok(v) if v.get("id").and_then(Value::as_str).is_none_or(str::is_empty) => Err("extension.json has no \"id\"".into()),
        Ok(v) => Ok(v),
    })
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
        let Some(read) = read_manifest(&d.join("extension.json")) else { continue };
        let (manifest, error) = match read {
            Ok(manifest) => (manifest, None),
            Err(e) => {
                let name = d.file_name().unwrap_or_default().to_string_lossy();
                (serde_json::json!({ "id": name, "name": name, "version": "" }), Some(e))
            }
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
            error,
        });
    }
}

/// Whether a project has extensions of its own: a folder below `.w3proj/extensions` with an `extension.json`.
pub fn project_has_extensions(root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(project_dir(root)) else { return false };
    entries.flatten().any(|e| e.path().join("extension.json").is_file())
}

pub fn project_dir(root: &Path) -> PathBuf {
    root.join(".w3proj").join("extensions")
}

/// Workspace Trust's answers, per project root: `<settings folder>/trusted-folders.json`, never inside a project (a
/// project can't vouch for itself). `{ "folders": { "<root>": true | false } }`; a root not in it was never asked.
pub fn trust_file(config: &Path) -> PathBuf {
    config.join("trusted-folders.json")
}

/// The roots and their answers. No file: none yet. A file that is there but can't be read is an error, never taken
/// for "none" (a write over it would lose every answer).
fn read_trust_file(file: &Path) -> Result<serde_json::Map<String, Value>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(serde_json::Map::new()),
        Err(e) => return Err(format!("{}: {e}", file.display())),
    };
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("{} isn't valid JSON: {e}", file.display()))?;
    match v.get("folders") {
        None => Ok(serde_json::Map::new()),
        Some(Value::Object(m)) => Ok(m.clone()),
        Some(_) => Err(format!("{}: \"folders\" isn't an object", file.display())),
    }
}

/// The key a root's answer is kept under: the root in one spelling (backend::normal_path).
fn trust_key(root: &str) -> String {
    backend::normal_path(root)
}

/// The stored answer for `root`: Some(true) trusted, Some(false) not, None never asked.
pub fn trusted(config: &Path, root: &str) -> Result<Option<bool>, String> {
    Ok(read_trust_file(&trust_file(config))?.get(&trust_key(root)).and_then(Value::as_bool))
}

/// Stores the answer for `root`, keeping every other one (and the file's other keys).
pub fn set_trusted(config: &Path, root: &str, value: bool) -> Result<(), String> {
    let file = trust_file(config);
    let mut folders = read_trust_file(&file)?;
    folders.insert(trust_key(root), Value::Bool(value));
    let mut whole = match std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok()) {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    whole.insert("folders".into(), Value::Object(folders));
    let text = serde_json::to_string_pretty(&Value::Object(whole)).map_err(|e| e.to_string())? + "\n";
    w3proj::atomic::write(&file, text.as_bytes()).map_err(|e| format!("{}: {e}", file.display()))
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
    fn trust_is_kept_per_root_outside_the_project_and_an_unreadable_file_is_never_written_over() {
        let dir = folder("trust");
        let config = dir.join("config");
        std::fs::create_dir_all(&config).unwrap();
        let a = dir.join("exts").to_string_lossy().into_owned();
        let b = dir.join("other").to_string_lossy().into_owned();
        std::fs::create_dir_all(&b).unwrap();
        assert_eq!(trusted(&config, &a), Ok(None), "no file: never asked");
        set_trusted(&config, &a, true).unwrap();
        set_trusted(&config, &b, false).unwrap();
        assert_eq!(trusted(&config, &a), Ok(Some(true)));
        assert_eq!(trusted(&config, &b), Ok(Some(false)));
        assert_eq!(trusted(&config, &dir.to_string_lossy()), Ok(None), "a folder above isn't trusted with it");
        set_trusted(&config, &a, false).unwrap();
        assert_eq!(trusted(&config, &a), Ok(Some(false)));
        assert_eq!(trusted(&config, &b), Ok(Some(false)), "the other answer stays");
        std::fs::write(trust_file(&config), "{ not json").unwrap();
        assert!(trusted(&config, &a).is_err(), "unreadable isn't \"never asked\"");
        assert!(set_trusted(&config, &a, true).is_err());
        assert_eq!(std::fs::read_to_string(trust_file(&config)).unwrap(), "{ not json", "kept as it was");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_without_an_extension_json_below_has_no_extensions() {
        let dir = folder("has");
        assert!(!project_has_extensions(&dir));
        std::fs::create_dir_all(dir.join(".w3proj/extensions/x")).unwrap();
        assert!(!project_has_extensions(&dir), "an empty folder");
        std::fs::write(dir.join(".w3proj/extensions/x/extension.json"), "{}").unwrap();
        assert!(project_has_extensions(&dir));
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

    #[test]
    fn an_extension_json_with_a_byte_order_mark_is_read_and_a_broken_one_is_listed_with_why() {
        let dir = folder("broken");
        let exts = dir.join("exts");
        std::fs::write(exts.join("one/extension.json"), "\u{feff}{\"id\":\"one\",\"main\":\"main.js\"}").unwrap();
        for (name, text) in [("three", "{ \"id\": "), ("two", "{\"name\":\"no id\"}")] {
            std::fs::create_dir_all(exts.join(name)).unwrap();
            std::fs::write(exts.join(name).join("extension.json"), text).unwrap();
        }
        std::fs::create_dir_all(exts.join("zero")).unwrap();
        let mut out = Vec::new();
        scan(&exts, "user", &mut out);
        let ids: Vec<_> = out.iter().map(|e| e.manifest["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["one", "three", "two"], "a folder without an extension.json is none");
        assert!(out[0].error.is_none() && out[0].main_source.is_some());
        assert!(out[1].error.as_deref().unwrap().contains("isn't valid JSON"));
        assert!(out[2].error.as_deref().unwrap().contains("no \"id\""));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
