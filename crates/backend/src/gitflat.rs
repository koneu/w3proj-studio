//! The map of a git commit, or of the working tree, as the flat files the app reads (`map/war3map.w3e.txt`,
//! `war3map.doo.json`, `war3mapUnits.doo.json`): the app's Compare with Commit (its `git_flat_at` command) and
//! `w3proj diff-images` read the old state of a map with this. A split terrain (`map/terrain/`) is assembled in memory,
//! as `w3proj terrain merge` would. Read-only: nothing is written to the project or the repository.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use crate::CmdResult;

/// Runs git in `root` (no console window; git from PATH with tools::git_safety): stdout, or git's message on failure.
fn git(root: &str, args: &[&str]) -> CmdResult<Vec<u8>> {
    let mut cmd = crate::tools::git_command(Path::new(root))?;
    cmd.args(args);
    let out = cmd.output().map_err(|e| format!("git: {e} (is git installed and on PATH?)"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

/// The terrain and the placed units and doodads of a map, as the flat files the app reads. `None` for a file the map
/// doesn't have; a terrain that is only there as a binary `war3map.w3e` gives `terrain: None`.
#[derive(Serialize, Debug, PartialEq)]
pub struct FlatAt {
    pub terrain: Option<String>,
    pub doodads: Option<String>,
    pub units: Option<String>,
    pub split: bool,
}

/// Whether `root` is inside a git repository (a repository whose own config names a program is an error saying so).
pub fn is_repository(root: &str) -> CmdResult<bool> {
    match git(root, &["rev-parse", "--show-prefix"]) {
        Ok(_) => Ok(true),
        Err(e) if e.starts_with(crate::tools::REFUSED_CONFIG) => Err(e),
        Err(_) => Ok(false),
    }
}

/// What `rev` holds of the project's map: None when the commit has no `map/` folder at all (the map didn't exist yet).
/// A terrain that is only there as a binary `war3map.w3e` gives `terrain: None`; a layout that can't be assembled is
/// an error naming why.
pub fn flat_at(root: &str, rev: &str) -> CmdResult<Option<FlatAt>> {
    if rev.is_empty() || rev.starts_with('-') {
        return Err(format!("{rev}: not a revision"));
    }
    let commit = format!("{rev}^{{commit}}");
    if git(root, &["cat-file", "-e", &commit]).is_err() {
        return Err(format!("{rev}: not a commit"));
    }
    let listed = git(root, &["ls-tree", "-r", "-z", "--name-only", rev, "--", "map/"])?;
    let names: Vec<String> = String::from_utf8_lossy(&listed).split('\0').filter(|s| !s.is_empty()).map(String::from).collect();
    if names.is_empty() {
        return Ok(None);
    }
    let split = names.iter().any(|n| n == "map/terrain/terrain.json");
    let mut files = BTreeMap::new();
    for name in &names {
        let Some(inside) = name.strip_prefix("map/") else { continue };
        if wanted(inside, split) {
            files.insert(inside.to_string(), git(root, &["show", &format!("{rev}:./{name}")])?);
        }
    }
    assemble(files, split, rev).map(Some)
}

/// The map as the working tree holds it (what is saved on disk, committed or not): None when there is no `map/` folder.
pub fn flat_worktree(root: &str) -> CmdResult<Option<FlatAt>> {
    let map = Path::new(root).join("map");
    if !map.is_dir() {
        return Ok(None);
    }
    let split = map.join("terrain").join("terrain.json").is_file();
    let mut files = BTreeMap::new();
    let mut stack = vec![(map.clone(), String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        for e in entries {
            let e = e.map_err(|e| format!("{}: {e}", dir.display()))?;
            let name = e.file_name().to_string_lossy().into_owned();
            let inside = format!("{prefix}{name}");
            let kind = e.file_type().map_err(|e| format!("{inside}: {e}"))?;
            // Only the folder the split layout keeps its terrain in is walked: the rest of map/ is many megabytes of imports.
            if kind.is_dir() {
                if split && inside == "terrain" {
                    stack.push((e.path(), "terrain/".to_string()));
                }
            } else if kind.is_file() && wanted(&inside, split) {
                files.insert(inside, std::fs::read(e.path()).map_err(|e| format!("{}: {e}", dir.display()))?);
            }
        }
    }
    assemble(files, split, "the working tree").map(Some)
}

/// Whether a file (relative to `map/`) is part of the map this reads.
fn wanted(inside: &str, split: bool) -> bool {
    if split {
        inside.starts_with("terrain/") && !inside.ends_with("/pathing.txt")
    } else {
        matches!(inside, "war3map.w3e.txt" | "war3map.doo.json" | "war3mapUnits.doo.json")
    }
}

fn assemble(mut files: BTreeMap<String, Vec<u8>>, split: bool, what: &str) -> CmdResult<FlatAt> {
    if split {
        w3proj::terrain_layout::flatten(&mut files).map_err(|e| format!("the terrain of {what} can't be put together: {e}"))?;
    }
    let mut text = |name: &str| files.remove(name).map(|b| String::from_utf8(b).map_err(|_| format!("map/{name} of {what} isn't text")));
    Ok(FlatAt {
        terrain: text("war3map.w3e.txt").transpose()?,
        doodads: text("war3map.doo.json").transpose()?,
        units: text("war3mapUnits.doo.json").transpose()?,
        split,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// A flat project's three files come back as the flat files; a commit before the map existed gives None; a bad
    /// revision an error; the working tree is what is on disk, committed or not.
    #[test]
    fn a_commit_s_map_files_come_back_flat() {
        let dir = std::env::temp_dir().join(format!("w3proj-flat-at-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("map")).unwrap();
        let git = |args: &[&str]| {
            let o = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).current_dir(&dir).output().unwrap();
            assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        };
        git(&["init", "-q"]);
        std::fs::write(dir.join("readme.txt"), b"x").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "empty"]);
        std::fs::write(dir.join("map/war3map.w3e.txt"), b"terrain text").unwrap();
        std::fs::write(dir.join("map/war3mapUnits.doo.json"), b"{\"units\":[]}").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "flat"]);
        let root = dir.to_string_lossy().into_owned();
        assert_eq!(flat_at(&root, "HEAD~1"), Ok(None));
        let flat = FlatAt { terrain: Some("terrain text".into()), doodads: None, units: Some("{\"units\":[]}".into()), split: false };
        assert_eq!(flat_at(&root, "HEAD"), Ok(Some(flat)));
        assert!(flat_at(&root, "--output=x").is_err());
        assert!(flat_at(&root, "nonsense").is_err());
        assert_eq!(is_repository(&root), Ok(true));
        std::fs::write(dir.join("map/war3map.w3e.txt"), b"edited").unwrap();
        let now = flat_worktree(&root).unwrap().unwrap();
        assert_eq!((now.terrain.as_deref(), now.doodads, now.split), (Some("edited"), None, false));
        std::fs::remove_dir_all(dir.join("map")).unwrap();
        assert_eq!(flat_worktree(&root), Ok(None));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
