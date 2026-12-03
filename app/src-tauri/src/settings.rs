//! The user's settings as the backend reads them itself (`<settings folder>/settings.json`): what decides which
//! programs it starts and which game folder is the user's comes from the user's own file, never from the page's call or
//! a project's settings (the page reads settings.json the same way: workbench/workspace.ts readSettingsFile).

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

/// game.installDir's default (workbench/workspace.ts).
pub const DEFAULT_INSTALL_DIR: &str = r"C:\Program Files (x86)\Warcraft III";

/// The values of settings.json; none when it isn't there or can't be read (then the defaults hold, as in the page).
pub fn read(config: &Path) -> Map<String, Value> {
    std::fs::read_to_string(config.join("settings.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok())
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default()
}

/// A string setting, when it is set to a string that isn't blank.
pub fn string(values: &Map<String, Value>, key: &str) -> Option<String> {
    values.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(str::to_string)
}

pub fn install_dir(values: &Map<String, Value>) -> String {
    values.get("game.installDir").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| DEFAULT_INSTALL_DIR.to_string())
}

/// A program of the game: as set in `key`, else `file` under `_retail_/x86_64` of game.installDir, as the page builds
/// it (lib/paths.ts gameProgram; the vJASS extension's JassHelper the same way).
pub fn game_program(values: &Map<String, Value>, key: &str, file: &[&str]) -> PathBuf {
    if let Some(own) = string(values, key) {
        return PathBuf::from(own);
    }
    let mut p = PathBuf::from(install_dir(values)).join("_retail_").join("x86_64");
    for part in file {
        p = p.join(part);
    }
    p
}

/// The programs the backend starts, by what for: the World Editor (worldEditor.path), the game (game.path) and
/// JassHelper (vjass.jassHelper), each defaulting into game.installDir. Nothing else is started from a path.
pub struct Programs {
    pub world_editor: PathBuf,
    pub game: PathBuf,
    pub jass_helper: PathBuf,
}

pub fn programs(values: &Map<String, Value>) -> Programs {
    Programs {
        world_editor: game_program(values, "worldEditor.path", &["World Editor.exe"]),
        game: game_program(values, "game.path", &["Warcraft III.exe"]),
        jass_helper: game_program(values, "vjass.jassHelper", &["JassHelper", "jasshelper.exe"]),
    }
}

/// Whether `exe` is the program `allowed`: the same file, resolved through links (and on Windows short names and
/// case). A program that isn't there is never the same.
pub fn same_program(exe: &Path, allowed: &Path) -> bool {
    match (std::fs::canonicalize(exe), std::fs::canonicalize(allowed)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_come_from_the_settings_else_from_the_install_folder() {
        let values: Map<String, Value> = serde_json::from_str(r#"{ "game.installDir": "/games/wc3", "worldEditor.path": "/own/we.exe", "game.path": "  " }"#).unwrap();
        let p = programs(&values);
        assert_eq!(p.world_editor, PathBuf::from("/own/we.exe"));
        assert_eq!(p.game, PathBuf::from("/games/wc3").join("_retail_").join("x86_64").join("Warcraft III.exe"), "a blank path is the default");
        assert_eq!(p.jass_helper, PathBuf::from("/games/wc3").join("_retail_").join("x86_64").join("JassHelper").join("jasshelper.exe"));
        assert_eq!(install_dir(&Map::new()), DEFAULT_INSTALL_DIR);
    }

    #[test]
    fn settings_that_cant_be_read_are_the_defaults() {
        let dir = std::env::temp_dir().join(format!("w3proj-settings-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(read(&dir).is_empty(), "no file");
        std::fs::write(dir.join("settings.json"), "\u{feff}{ \"game.path\": \"/x\" }").unwrap();
        assert_eq!(string(&read(&dir), "game.path").as_deref(), Some("/x"));
        std::fs::write(dir.join("settings.json"), "{ broken").unwrap();
        assert!(read(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_same_file_is_the_same_program() {
        let dir = std::env::temp_dir().join(format!("w3proj-same-program-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.exe"), "").unwrap();
        std::fs::write(dir.join("b.exe"), "").unwrap();
        assert!(same_program(&dir.join("sub/../a.exe"), &dir.join("a.exe")));
        assert!(!same_program(&dir.join("b.exe"), &dir.join("a.exe")));
        assert!(!same_program(&dir.join("gone.exe"), &dir.join("gone.exe")), "a program that isn't there");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
