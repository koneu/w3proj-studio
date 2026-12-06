//! The user's settings as the backend reads them itself (`<settings folder>/settings.json`): what decides which
//! programs it starts and which game folder is the user's comes from the user's own file, never from the page's call or
//! a project's settings (the page reads settings.json the same way: workbench/workspace.ts readSettingsFile).

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

/// game.installDir's default (workbench/workspace.ts).
pub const DEFAULT_INSTALL_DIR: &str = r"C:\Program Files (x86)\Warcraft III";

/// The values of settings.json; none when it isn't there or can't be read (then the defaults hold, as in the page).
pub fn read(config: &Path) -> Map<String, Value> {
    std::fs::read_to_string(config.join("settings.json")).ok().and_then(|t| parse(&t)).unwrap_or_default()
}

/// The values of a settings.json's text; None when it isn't a JSON object (then the defaults hold).
pub fn parse(text: &str) -> Option<Map<String, Value>> {
    match serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

/// What a new settings.json changes of the programs the backend starts and the game folder it reads, that the user
/// didn't choose in a dialog (`chosen`: picked in a dialog this run; an install game_find found isn't chosen): one line each, for the question the
/// backend asks before it writes. A program that follows a chosen game folder (its own key not set) counts as chosen.
pub fn unchosen_changes(old: &Map<String, Value>, new: &Map<String, Value>, chosen: impl Fn(&Path) -> bool) -> Vec<String> {
    let mut out = Vec::new();
    let install = install_dir(new);
    let install_chosen = chosen(Path::new(&install));
    if install_dir(old) != install && !install_chosen {
        out.push(format!("the game folder (game.installDir): {install}"));
    }
    let (was, now) = (programs(old), programs(new));
    for (before, after, key, what) in [
        (&was.world_editor, &now.world_editor, "worldEditor.path", "the World Editor"),
        (&was.game, &now.game, "game.path", "the game"),
        (&was.jass_helper, &now.jass_helper, "vjass.jassHelper", "JassHelper"),
    ] {
        let follows_install = string(new, key).is_none() && install_chosen;
        if before != after && !follows_install && !chosen(after) {
            out.push(format!("{what} ({key}): {}", after.display()));
        }
    }
    out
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
    fn a_program_or_game_folder_the_user_didnt_pick_is_a_change_to_ask_about() {
        let parse_ = |t: &str| parse(t).unwrap();
        let none = |_: &Path| false;
        let old = parse_(r#"{ "game.installDir": "/games/wc3", "editor.fontSize": 12 }"#);
        assert!(unchosen_changes(&old, &parse_(r#"{ "game.installDir": "/games/wc3", "editor.fontSize": 14 }"#), none).is_empty(), "other settings");
        let jh = unchosen_changes(&old, &parse_(r#"{ "game.installDir": "/games/wc3", "vjass.jassHelper": "/bin/sh" }"#), none);
        assert_eq!(jh.len(), 1, "{jh:?}");
        assert!(jh[0].contains("vjass.jassHelper") && jh[0].contains("sh"), "{jh:?}");
        // The game folder moves the programs that follow it: one question names all four.
        assert_eq!(unchosen_changes(&old, &parse_(r#"{ "game.installDir": "/elsewhere" }"#), none).len(), 4);
        // Picked in a dialog: no question, and the programs that follow it neither.
        let picked = |p: &Path| p == Path::new("/elsewhere") || p == Path::new("/own/we.exe");
        assert!(unchosen_changes(&old, &parse_(r#"{ "game.installDir": "/elsewhere" }"#), picked).is_empty());
        assert!(unchosen_changes(&old, &parse_(r#"{ "game.installDir": "/games/wc3", "worldEditor.path": "/own/we.exe" }"#), picked).is_empty());
        assert!(parse("{ broken").is_none());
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
