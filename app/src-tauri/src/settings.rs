//! The user's settings as the backend reads them itself (`<settings folder>/settings.json`): what decides which game
//! folder is the user's comes from the user's own file, never from the page's call or a project's settings (the page reads settings.json the same way: workbench/workspace.ts readSettingsFile).

use std::path::Path;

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

pub fn install_dir(values: &Map<String, Value>) -> String {
    values.get("game.installDir").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| DEFAULT_INSTALL_DIR.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_install_folder_defaults_as_in_the_page() {
        assert_eq!(install_dir(&Map::new()), DEFAULT_INSTALL_DIR);
    }

    #[test]
    fn settings_that_cant_be_read_are_the_defaults() {
        let dir = std::env::temp_dir().join(format!("w3proj-settings-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(read(&dir).is_empty(), "no file");
        std::fs::write(dir.join("settings.json"), "\u{feff}{ \"game.path\": \"/x\" }").unwrap();
        assert_eq!(read(&dir).get("game.path").and_then(Value::as_str), Some("/x"));
        std::fs::write(dir.join("settings.json"), "{ broken").unwrap();
        assert!(read(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
