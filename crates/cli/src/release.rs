//! `w3proj release`: the release step as one command, in a row: the map check (everything `w3proj check` runs), the
//! size report (`w3proj size`), then the pack (`w3proj pack` with its default options). An error-level problem stops it
//! before anything is packed (no map file is written or changed); warnings, infos and unused imports are shown and
//! counted, they don't stop it. The app's "Release" command (`app/src/builtin/map-project/index.ts`, reading the check with `app/src/lib/release.ts`) does the same
//! steps in the same order. What a pack does to the project first (the placed objects, the map script) is done before
//! the check, so the check sees the state that is packed.

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Result;
use serde_json::Value;

use crate::{check, size};

pub struct Options {
    pub project: PathBuf,
    pub output: Option<PathBuf>,
    pub attributes: bool,
    pub list_locale_tables: bool,
    pub game: String,
    pub mode: Option<String>,
    pub formats: Vec<PathBuf>,
}

/// The unused imports of a size report as warning lines: `warning: unused import <name> (<packed> bytes)`.
pub fn unused_lines(report: &Value) -> Vec<String> {
    report["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["unused"] == true)
        .map(|r| format!("warning: unused import {} ({} bytes packed)", r["name"].as_str().unwrap_or("?"), r["packed"].as_u64().unwrap_or(0)))
        .collect()
}

pub fn run(o: Options) -> Result<ExitCode> {
    // What a pack does to the project first, so the check below sees what is packed.
    crate::pack_prepare(&o.project, false, false, false, false, false, &o.game, &o.formats)?;

    let checked = check::report(&check::Options {
        project: o.project.clone(),
        only: None,
        path: None,
        melee: None,
        unit_size: None,
        warnings_fail: false,
        json: false,
        game: o.game.clone(),
        mode: o.mode.clone(),
        formats: o.formats.clone(),
    })?;
    for l in check::lines(&checked) {
        println!("{l}");
    }
    let (errors, _, _) = check::counts(&checked);
    if errors > 0 {
        eprintln!("release stopped: {errors} error{} in the check, nothing was packed", if errors == 1 { "" } else { "s" });
        return Ok(ExitCode::FAILURE);
    }

    let sized = size::report(&size::Options { project: o.project.clone(), attributes: o.attributes, list_locale_tables: o.list_locale_tables, json: false, game: o.game.clone(), formats: o.formats.clone() })?;
    for l in unused_lines(&sized) {
        println!("{l}");
    }

    let (map, bytes) = crate::pack_write(&o.project, o.output.as_deref(), false, o.attributes, o.list_locale_tables, false, &o.game, &None, &o.formats)?;
    println!("released: {} ({bytes} bytes)", map.display());
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_unused_imports_are_listed() {
        let r = json!({ "rows": [
            { "name": "a.blp", "packed": 10, "unused": true },
            { "name": "b.mdx", "packed": 20, "unused": false },
        ] });
        assert_eq!(unused_lines(&r), vec!["warning: unused import a.blp (10 bytes packed)".to_string()]);
        assert!(unused_lines(&json!({})).is_empty());
    }
}
