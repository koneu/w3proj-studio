//! What the page may reach on disk through the file commands (`fs_*`, `codec_*`): the backend keeps it, not the page.
//! A command names a path; it is done only when the path, resolved through any link, lies in a folder the backend let
//! in (the projects opened, the app's settings folder, its temp folder, folders picked in a dialog) or is a file picked
//! in a dialog or named by an AI client over MCP. A root the page sends along is checked the same way: it can't widen
//! what the page reaches. So a script that got into the page (a bad extension that wasn't trusted, a page bug) can't
//! read or change the computer's other files through these commands.

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use backend::CmdResult;

#[derive(Default)]
pub struct Scope(Mutex<Grants>);

#[derive(Default)]
struct Grants {
    /// Resolved folders: everything below them.
    folders: Vec<PathBuf>,
    /// Resolved files: only these.
    files: Vec<PathBuf>,
    /// Resolved folders a new project may be made in (a new or empty folder anywhere below), without letting in what
    /// is there: a new map's folder an AI client named.
    places: Vec<PathBuf>,
    /// Resolved folders of opened projects' parents: a new or empty folder right in one may become a project (an AI
    /// client's new map without a folder goes next to the open project), unless its name starts with a dot.
    beside: Vec<PathBuf>,
    /// Installs of the game the page may read (scoped::check_install), as the page names them.
    installs: Vec<String>,
}

/// `path` as a write to it would land: the deepest part of it that is there resolved through links (and, on Windows,
/// short names and case), the rest joined on. A path that is a link whose target isn't there, or a part that can't be
/// checked, is an error. Only a full path without `..` is taken.
pub fn resolved(path: &Path) -> CmdResult<PathBuf> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("{} isn't a full path", path.display()));
    }
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    let mut at = path;
    loop {
        match std::fs::canonicalize(at) {
            Ok(real) => return Ok(rest.iter().rev().fold(real, |p, part| p.join(part))),
            Err(_) if at.symlink_metadata().is_ok() => return Err(format!("{} leads nowhere", at.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                rest.push(at.file_name().ok_or_else(|| format!("{}: nothing of it is there", path.display()))?);
                at = at.parent().ok_or_else(|| format!("{}: nothing of it is there", path.display()))?;
            }
            Err(e) => return Err(format!("{}: can't be checked: {e}", at.display())),
        }
    }
}

impl Scope {
    /// Lets in everything below `folder` (a project opened, a folder picked). One that can't be resolved stays out.
    pub fn allow_folder(&self, folder: &Path) {
        if let Ok(real) = resolved(folder) {
            let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !g.folders.iter().any(|f| real.starts_with(f)) {
                g.folders.push(real);
            }
        }
    }

    /// Lets in one file (picked to open or to save as; it needn't be there yet).
    pub fn allow_file(&self, file: &Path) {
        if let Ok(real) = resolved(file) {
            let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !g.files.contains(&real) {
                g.files.push(real);
            }
        }
    }

    /// Lets in what an AI client named over MCP: a folder that is there as a folder, anything else as one file (and,
    /// for a new map's folder that isn't there yet, a place a project may be made in).
    pub fn allow_named(&self, path: &Path) {
        if path.is_dir() {
            self.allow_folder(path)
        } else {
            self.allow_file(path);
            self.allow_place(path);
        }
    }

    /// A folder a new project may be made in, below it; what is there isn't let in.
    pub fn allow_place(&self, folder: &Path) {
        if let Ok(real) = resolved(folder) {
            let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !g.places.contains(&real) {
                g.places.push(real);
            }
        }
    }

    /// A project opened at `root`: a new project may also be made right next to it (`may_make_project`).
    pub fn opened_project(&self, root: &Path) {
        self.allow_folder(root);
        if let Some(parent) = resolved(root).ok().and_then(|r| r.parent().map(Path::to_path_buf)) {
            let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !g.beside.contains(&parent) {
                g.beside.push(parent);
            }
        }
    }

    /// An install of the game the page may read from now on (configured, found by game_find, picked).
    pub fn approve_install(&self, install: &str) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !g.installs.iter().any(|i| i == install) {
            g.installs.push(install.to_string());
        }
    }

    pub fn install_ok(&self, install: &str) -> bool {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).installs.iter().any(|i| i == install)
    }

    pub fn allows(&self, path: &Path) -> bool {
        let Ok(real) = resolved(path) else { return false };
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        g.folders.iter().any(|f| real.starts_with(f)) || g.files.contains(&real)
    }

    /// Ok when the page may read or write `path`; else an error that says why.
    pub fn check(&self, path: &str) -> CmdResult<()> {
        if self.allows(Path::new(path)) {
            Ok(())
        } else {
            Err(format!("{path} is outside the open project and the files picked in Studio: it isn't read or written"))
        }
    }

    /// Whether a new project may be made in `dir` (project_create, project_unpack): a folder let in already (inside a
    /// project, a folder picked in a dialog this run, the app's temp folder), or one that isn't there or is empty and
    /// lies below a place an AI client named for it or right next to an opened project (not a dot-folder there). Never
    /// a new folder elsewhere on the computer (`~/.ssh`, an autostart folder) the page names by itself.
    pub fn may_make_project(&self, dir: &str) -> CmdResult<()> {
        let p = Path::new(dir);
        if self.allows(p) {
            return Ok(());
        }
        let refused = || format!("{dir} is outside the open project and the folders picked in Studio: no project is made there");
        let fresh = match std::fs::read_dir(p) {
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            Ok(mut entries) => entries.next().is_none(),
        };
        let Ok(real) = resolved(p) else { return Err(refused()) };
        if !fresh {
            return Err(refused());
        }
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let below_place = g.places.iter().any(|f| real.starts_with(f) && real != *f);
        let dotted = real.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'));
        let next_to_project = !dotted && real.parent().is_some_and(|parent| g.beside.iter().any(|b| b == parent));
        if below_place || next_to_project {
            Ok(())
        } else {
            Err(refused())
        }
    }
}

/// The folders `W3PROJ_SCOPE_EXTRA` names (the system's path list separator between them), only in a build where
/// `honoured` (test builds: `cfg!(debug_assertions)`): app-smoke and app-drive let in their work folder, whose files they
/// hand to the app without a dialog. A release build ignores it.
pub fn extra_folders(value: Option<std::ffi::OsString>, honoured: bool) -> Vec<PathBuf> {
    match value {
        Some(v) if honoured && !v.is_empty() => std::env::split_paths(&v).filter(|p| p.is_absolute()).collect(),
        _ => Vec::new(),
    }
}

/// The full paths among the arguments of an MCP tool call (any depth): what an AI client asks Studio to read or write
/// on the computer (an import's source, an export's target, a new map's folder). The client runs on this computer as
/// the user and reaches these files itself; the page gets them for this call's sake.
pub fn named_paths(args: &serde_json::Value, out: &mut Vec<PathBuf>) {
    match args {
        serde_json::Value::String(s) if s.len() < 4096 && Path::new(s).is_absolute() => out.push(PathBuf::from(s)),
        serde_json::Value::Array(items) => items.iter().take(10_000).for_each(|v| named_paths(v, out)),
        serde_json::Value::Object(map) => map.values().take(10_000).for_each(|v| named_paths(v, out)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-scope-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("project/map")).unwrap();
        std::fs::create_dir_all(dir.join("other")).unwrap();
        std::fs::write(dir.join("project/map/a.txt"), b"a").unwrap();
        std::fs::write(dir.join("other/secret.txt"), b"s").unwrap();
        dir
    }
    fn s(p: PathBuf) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn only_paths_inside_what_was_let_in_pass() {
        let dir = folder("inside");
        let scope = Scope::default();
        assert!(scope.check(&s(dir.join("project/map/a.txt"))).is_err(), "nothing is let in at first");
        scope.allow_folder(&dir.join("project"));
        assert!(scope.check(&s(dir.join("project/map/a.txt"))).is_ok());
        assert!(scope.check(&s(dir.join("project/map/new/b.txt"))).is_ok(), "a file to be made");
        assert!(scope.check(&s(dir.join("project"))).is_ok(), "the root itself");
        let err = scope.check(&s(dir.join("other/secret.txt"))).unwrap_err();
        assert!(err.contains("outside the open project"), "{err}");
        assert!(scope.check(&s(dir.join("project/../other/secret.txt"))).is_err(), "a climb out");
        assert!(scope.check("map/a.txt").is_err(), "a relative path");
        assert!(scope.check(&s(dir.join("projectX/a.txt"))).is_err(), "a sibling whose name starts alike");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_picked_file_lets_in_that_file_only() {
        let dir = folder("file");
        let scope = Scope::default();
        scope.allow_file(&dir.join("other/secret.txt"));
        scope.allow_file(&dir.join("other/export.w3x"));
        assert!(scope.check(&s(dir.join("other/secret.txt"))).is_ok());
        assert!(scope.check(&s(dir.join("other/export.w3x"))).is_ok(), "a save target that isn't there yet");
        assert!(scope.check(&s(dir.join("other/else.txt"))).is_err());
        assert!(scope.check(&s(dir.join("other"))).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_that_leads_out_is_outside() {
        let dir = folder("link");
        let scope = Scope::default();
        scope.allow_folder(&dir.join("project"));
        std::os::unix::fs::symlink(dir.join("other"), dir.join("project/out")).unwrap();
        std::os::unix::fs::symlink(dir.join("other/secret.txt"), dir.join("project/secret.txt")).unwrap();
        std::os::unix::fs::symlink(dir.join("other/gone.txt"), dir.join("project/gone.txt")).unwrap();
        assert!(scope.check(&s(dir.join("project/out/secret.txt"))).is_err());
        assert!(scope.check(&s(dir.join("project/out/new.txt"))).is_err());
        assert!(scope.check(&s(dir.join("project/secret.txt"))).is_err());
        assert!(scope.check(&s(dir.join("project/gone.txt"))).is_err(), "a dangling link would make its target");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_is_made_only_in_a_folder_let_in_or_a_new_or_empty_one() {
        let dir = folder("make");
        let scope = Scope::default();
        std::fs::create_dir_all(dir.join("empty")).unwrap();
        assert!(scope.may_make_project(&s(dir.join("other"))).is_err(), "a folder with files");
        // Nothing picked: no new folder anywhere (~/.ssh, ~/.config/autostart), not an empty one either.
        assert!(scope.may_make_project(&s(dir.join("new/deeper"))).is_err(), "a new folder nothing let in");
        assert!(scope.may_make_project(&s(dir.join("empty"))).is_err(), "an empty folder nothing let in");
        // A folder picked in a dialog: anything below it.
        scope.allow_folder(&dir.join("other"));
        assert!(scope.may_make_project(&s(dir.join("other"))).is_ok());
        assert!(scope.may_make_project(&s(dir.join("other/new/deeper"))).is_ok());
        // A place an AI client named: a new or empty folder below it, not one with files.
        scope.allow_place(&dir.join("named"));
        assert!(scope.may_make_project(&s(dir.join("named/map"))).is_ok());
        std::fs::create_dir_all(dir.join("named/full")).unwrap();
        std::fs::write(dir.join("named/full/x"), b"x").unwrap();
        assert!(scope.may_make_project(&s(dir.join("named/full"))).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_project_may_go_right_next_to_an_opened_one_but_not_into_a_dot_folder() {
        let dir = folder("beside");
        let scope = Scope::default();
        scope.opened_project(&dir.join("project"));
        assert!(scope.may_make_project(&s(dir.join("Second Map"))).is_ok());
        assert!(scope.may_make_project(&s(dir.join(".ssh"))).is_err());
        assert!(scope.may_make_project(&s(dir.join("new/deeper"))).is_err(), "not deeper");
        assert!(scope.may_make_project(&s(dir.join("other"))).is_err(), "not over a folder with files");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn extra_folders_count_only_in_test_builds() {
        let dir = folder("extra");
        let list = std::env::join_paths([dir.join("project"), PathBuf::from("relative")]).unwrap();
        assert_eq!(extra_folders(Some(list.clone()), true), vec![dir.join("project")]);
        assert!(extra_folders(Some(list), false).is_empty());
        assert!(extra_folders(None, true).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn full_paths_named_in_a_tool_call_are_found_at_any_depth() {
        let abs = if cfg!(windows) { r"C:\maps\a.w3x" } else { "/maps/a.w3x" };
        let args = serde_json::json!({ "from": abs, "path": "war3mapImported\\a.blp", "list": [{ "to": abs }], "n": 3 });
        let mut out = Vec::new();
        named_paths(&args, &mut out);
        assert_eq!(out, vec![PathBuf::from(abs), PathBuf::from(abs)]);
    }
}
