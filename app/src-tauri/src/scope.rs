//! What the page may reach on disk through the file commands (`fs_*`, `codec_*`): the backend keeps it, not the page.
//! A command names a path; it is done only when the path, resolved through any link, lies in a folder the backend let
//! in (the projects opened, the app's settings folder, its temp folder, folders picked in a dialog) or is a file picked
//! in a dialog or named by an AI client over MCP (for that call only). A root the page sends along is checked the same way: it can't widen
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
    /// Resolved folders of opened projects' parents: a new or empty folder right in one may become a project (an AI
    /// client's new map without a folder goes next to the open project), unless its name starts with a dot.
    beside: Vec<PathBuf>,
    /// Installs of the game the page may read (scoped::check_install), as the page names them.
    installs: Vec<String>,
    /// What MCP tool calls under way let in, by call (resolved): gone when the call is answered.
    calls: Vec<(u64, Named, PathBuf)>,
    /// Resolved files the page reads but never writes, deletes or replaces through the file commands: the user's
    /// settings.json (written through `settings_write`) and the Workspace Trust answers (`workspace_trust_set`).
    protected: Vec<PathBuf>,
    /// Resolved paths the user picked in a dialog this run, and installs `game_find` found: a program or game folder
    /// set to one of them needs no question (`settings_write`).
    chosen: Vec<PathBuf>,
    /// Resolved paths of the last drop of files from the operating system's file manager onto the window: they may be
    /// read (not written) to be copied into the project (`drop_expand`, `drop_copy`).
    dropped: Vec<PathBuf>,
}

/// What an MCP tool's path argument names.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Named {
    /// A file to read or write (import_file's source).
    File,
    /// A folder to make a new project in (new_map's folder).
    Place,
}

/// The arguments of Studio's MCP tools that are paths on this computer (their extension.json says "full path"): only
/// these are let in for a call. The test `every_full_path_argument_is_declared` keeps it in step with the manifests.
pub const MCP_PATHS: &[(&str, &str, Named)] = &[("import_file", "source", Named::File), ("new_map", "folder", Named::Place)];

/// The paths of an MCP tools/call's arguments that `MCP_PATHS` declares for its tool: full paths only.
pub fn declared_paths(request: &serde_json::Value) -> Vec<(PathBuf, Named)> {
    let Some(tool) = request["params"]["name"].as_str() else { return Vec::new() };
    MCP_PATHS
        .iter()
        .filter(|(t, _, _)| *t == tool)
        .filter_map(|(_, arg, kind)| {
            let s = request["params"]["arguments"][*arg].as_str()?;
            (s.len() < 4096 && Path::new(s).is_absolute()).then(|| (PathBuf::from(s), *kind))
        })
        .collect()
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

fn outside(path: &str) -> String {
    format!("{path} is outside the open project and the files picked in Studio: it isn't read or written")
}

/// Whether a part of `path` is named `.git` (any case, and with the dots and spaces at the end that Windows drops):
/// a repository's own folder, or the file that names one elsewhere.
fn in_git_folder(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::Normal(n) if n.to_string_lossy().trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git")))
}

/// Whether `path` names a stream of a file (`name:stream`, `name::$DATA`): a ':' anywhere but after a drive letter at
/// its start (also after `\\?\`). Only Windows has them; a function of the text alone, so its test runs anywhere.
fn has_stream(path: &str) -> bool {
    let p = path.strip_prefix(r"\\?\").unwrap_or(path);
    let b = p.as_bytes();
    let rest = if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' { &p[2..] } else { p };
    rest.contains(':')
}

/// `path` as Windows tells files apart: without `\\?\`, `/` taken for `\`, each part without the dots and spaces at
/// its end (Windows drops them: `settings.json.` is `settings.json`) and in lowercase (Windows ignores case).
fn windows_form(path: &Path) -> String {
    let text = path.to_string_lossy();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.split(['\\', '/']).map(|part| part.trim_end_matches(['.', ' ']).to_lowercase()).collect::<Vec<_>>().join("\\")
}

/// Whether two resolved paths are one file: on Windows (`windows`) by [`windows_form`], since a file that isn't
/// there yet isn't resolved to its spelling on disk; else as they are.
fn same_file(a: &Path, b: &Path, windows: bool) -> bool {
    if windows {
        windows_form(a) == windows_form(b)
    } else {
        a == b
    }
}

/// A resolved path as a command takes it: on Windows without the `\\?\` that resolving puts in front.
pub(crate) fn spelled(real: &Path) -> String {
    backend::strip_verbatim(&real.to_string_lossy())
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

    /// Lets in, for the MCP tool call `call` only (`end_call` takes it back), a path an AI client named in an argument
    /// the tool declares as a path (`MCP_PATHS`): one file, or a place a new project may be made in (what is there
    /// isn't let in). A filesystem root or the home folder itself isn't let in as a place.
    pub fn grant_call(&self, call: u64, path: &Path, kind: Named, home: Option<&Path>) -> CmdResult<()> {
        let real = resolved(path)?;
        if kind == Named::Place {
            let home = home.and_then(|h| std::fs::canonicalize(h).ok());
            if real.parent().is_none() || home.as_deref() == Some(real.as_path()) {
                return Err(format!("{}: a whole drive or the home folder isn't given to a tool; name a folder in it", path.display()));
            }
        }
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        g.calls.push((call, kind, real));
        Ok(())
    }

    /// The end of MCP tool call `call`: what it let in goes.
    pub fn end_call(&self, call: u64) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).calls.retain(|(c, _, _)| *c != call);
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

    /// The paths of a drop onto the window (the native event, not the page's word): they replace the earlier drop's.
    pub fn set_dropped(&self, paths: &[PathBuf]) {
        let real: Vec<PathBuf> = paths.iter().filter_map(|p| resolved(p).ok()).collect();
        self.0.lock().unwrap_or_else(|e| e.into_inner()).dropped = real;
    }

    /// `path` resolved, when it is one of the last drop's paths or lies below one (a link inside a dropped folder
    /// resolves elsewhere and is refused), or is in the scope anyway (reading it is no more than the file commands do).
    pub fn check_dropped(&self, path: &str) -> CmdResult<PathBuf> {
        let real = resolved(Path::new(path)).map_err(|_| outside(path))?;
        if self.allows(&real) {
            return Ok(real);
        }
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if g.dropped.iter().any(|d| real.starts_with(d)) { Ok(real) } else { Err(format!("{path} wasn't dropped onto the window")) }
    }

    pub fn allows(&self, path: &Path) -> bool {
        self.admitted(path).is_some()
    }

    /// `path` resolved, when it is in the scope.
    fn admitted(&self, path: &Path) -> Option<PathBuf> {
        let real = resolved(path).ok()?;
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let ok = g.folders.iter().any(|f| real.starts_with(f)) || g.files.contains(&real) || g.calls.iter().any(|(_, k, p)| *k == Named::File && *p == real);
        ok.then_some(real)
    }

    /// A file the file commands never write (`protected`).
    pub fn protect(&self, file: &Path) {
        if let Ok(real) = resolved(file) {
            self.0.lock().unwrap_or_else(|e| e.into_inner()).protected.push(real);
        }
    }

    /// Ok when the page may write, delete or replace `path` through the file commands: in the scope, not protected, and
    /// not in a git repository's own folder (`.git`, or the file of that name: git runs what its config names, and the
    /// hooks there). Studio's own git commands go through git, and the merge hook is written by the backend itself.
    /// Its answer is the path as `check`'s.
    pub fn check_write(&self, path: &str) -> CmdResult<String> {
        // On Windows `settings.json::$DATA` is settings.json itself (a stream of it), whatever the check below says.
        if cfg!(windows) && has_stream(path) {
            return Err(format!("{path}: a name with ':' isn't written (on Windows it names a part of another file)"));
        }
        let real = self.admitted(Path::new(path)).ok_or_else(|| outside(path))?;
        if in_git_folder(&real) {
            return Err(format!("{path} is in a git repository's own folder (.git): only git writes there"));
        }
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if g.protected.iter().any(|p| same_file(p, &real, cfg!(windows))) {
            return Err(format!("{path} is written only through Studio's settings and Workspace Trust, not as a file"));
        }
        Ok(spelled(&real))
    }

    /// A path the user picked in a dialog, or an install game_find found.
    pub fn chose(&self, path: &Path) {
        if let Ok(real) = resolved(path) {
            let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !g.chosen.contains(&real) {
                g.chosen.push(real);
            }
        }
    }

    /// Whether the user picked `path` in a dialog this run (or game_find found it).
    pub fn was_chosen(&self, path: &Path) -> bool {
        resolved(path).is_ok_and(|real| self.0.lock().unwrap_or_else(|e| e.into_inner()).chosen.contains(&real))
    }

    /// Ok when the page may read or write `path`; else an error that says why.
    /// Its answer is the path as checked: resolved through any link, so that the command reads or writes what was
    /// checked, not what a link swapped in after the check leads to.
    pub fn check(&self, path: &str) -> CmdResult<String> {
        self.admitted(Path::new(path)).map(|real| spelled(&real)).ok_or_else(|| outside(path))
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
        let below_place = g.calls.iter().any(|(_, k, f)| *k == Named::Place && real.starts_with(f) && real != *f);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_was_dropped_may_be_read_for_copying() {
        let dir = folder("dropped");
        let scope = Scope::default();
        assert!(scope.check_dropped(&s(dir.join("other/secret.txt"))).is_err(), "nothing dropped yet");
        scope.set_dropped(&[dir.join("other")]);
        assert!(scope.check_dropped(&s(dir.join("other/secret.txt"))).is_ok(), "below a dropped folder");
        assert!(scope.check_dropped(&s(dir.join("project/map/a.txt"))).is_err(), "not dropped");
        assert!(scope.check(&s(dir.join("other/secret.txt"))).is_err(), "a drop doesn't widen the file commands");
        scope.set_dropped(&[dir.join("project")]);
        assert!(scope.check_dropped(&s(dir.join("other/secret.txt"))).is_err(), "a later drop replaces the earlier");
    }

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
    fn a_protected_file_is_read_but_never_written() {
        let dir = folder("protected");
        let scope = Scope::default();
        scope.allow_folder(&dir.join("project"));
        scope.protect(&dir.join("project/map/a.txt"));
        assert!(scope.check(&s(dir.join("project/map/a.txt"))).is_ok(), "read");
        let err = scope.check_write(&s(dir.join("project/map/a.txt"))).unwrap_err();
        assert!(err.contains("only through Studio's settings"), "{err}");
        assert!(scope.check_write(&s(dir.join("project/map/b.txt"))).is_ok(), "the other files");
        assert!(scope.check_write(&s(dir.join("other/secret.txt"))).is_err(), "outside");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// C1: the page can't write a repository's config or hooks (git would run what they name), nor the `.git` file
    /// that points git at another folder; it still reads them, and writes `.gitignore` and the like.
    #[test]
    fn a_repositorys_git_folder_is_read_but_never_written() {
        let dir = folder("git");
        std::fs::create_dir_all(dir.join("project/.git/hooks")).unwrap();
        std::fs::write(dir.join("project/.git/config"), b"[core]\n").unwrap();
        let scope = Scope::default();
        scope.allow_folder(&dir.join("project"));
        assert!(scope.check(&s(dir.join("project/.git/config"))).is_ok(), "read");
        for bad in [".git/config", ".git/hooks/post-merge", ".git/new/x", ".git", ".GIT/config", ".git./config", ".git /config", "map/.git"] {
            let err = scope.check_write(&s(dir.join("project").join(bad))).unwrap_err();
            assert!(err.contains("git repository's own folder"), "{bad}: {err}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("project/.git"), dir.join("project/g")).unwrap();
            assert!(scope.check_write(&s(dir.join("project/g/config"))).is_err(), "through a link");
        }
        for ok in [".gitignore", ".gitattributes", "map/a.txt", ".github/x", "git/config"] {
            assert!(scope.check_write(&s(dir.join("project").join(ok))).is_ok(), "{ok}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// M-P5-4: on Windows a protected file that isn't there yet is the same file in another case, with dots or spaces
    /// at the end, or as a stream (`::$DATA`); the comparison is a function of the text, tested here on any system.
    #[test]
    fn a_protected_file_is_matched_as_windows_names_it() {
        let set = Path::new(r"\\?\C:\Users\me\AppData\Roaming\studio\settings.json");
        for same in [r"C:\Users\me\AppData\Roaming\studio\SETTINGS.JSON", r"\\?\c:\users\ME\appdata\roaming\Studio\settings.json.", r"C:/Users/me/AppData/Roaming/studio/settings.json . .", r"C:\Users\me\AppData\Roaming\studio.\settings.json"] {
            assert!(same_file(set, Path::new(same), true), "{same}");
            assert!(!same_file(set, Path::new(same), false), "{same}: only on Windows");
        }
        for other in [r"C:\Users\me\AppData\Roaming\studio\settings.jsonx", r"C:\Users\me\AppData\Roaming\studio\x\settings.json", r"D:\Users\me\AppData\Roaming\studio\settings.json"] {
            assert!(!same_file(set, Path::new(other), true), "{other}");
        }
        assert!(same_file(Path::new("/a/b"), Path::new("/a/b"), false));
        for stream in [r"C:\studio\settings.json::$DATA", r"C:\studio\settings.json:x", r"\\?\C:\a:b", "ab:c"] {
            assert!(has_stream(stream), "{stream}");
        }
        for plain in [r"C:\studio\settings.json", r"\\?\C:\studio\settings.json", "/home/me/settings.json", "C:"] {
            assert!(!has_stream(plain), "{plain}");
        }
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

    /// The command works on the path as checked: a link swapped after the check doesn't move it out.
    #[cfg(unix)]
    #[test]
    fn the_checked_path_is_the_one_resolved_at_the_check() {
        let dir = folder("swap");
        let scope = Scope::default();
        scope.allow_folder(&dir.join("project"));
        let link = dir.join("project/ln");
        std::os::unix::fs::symlink(dir.join("project/map/a.txt"), &link).unwrap();
        let checked = scope.check(&s(link.clone())).unwrap();
        assert_eq!(Path::new(&checked), std::fs::canonicalize(dir.join("project/map/a.txt")).unwrap());
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(dir.join("other/secret.txt"), &link).unwrap();
        assert_eq!(std::fs::read_to_string(&checked).unwrap(), "a", "the swapped link's target was read");
        assert!(scope.check(&s(link)).is_err(), "checked again, the link leads out");
        assert_eq!(Path::new(&scope.check_write(&s(dir.join("project/map/new.txt"))).unwrap()), std::fs::canonicalize(dir.join("project/map")).unwrap().join("new.txt"));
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
        scope.grant_call(1, &dir.join("named"), Named::Place, None).unwrap();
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
    fn only_the_path_arguments_a_tool_declares_are_taken() {
        let abs = if cfg!(windows) { r"C:\maps\a.w3x" } else { "/maps/a.w3x" };
        let call = |name: &str, args: serde_json::Value| serde_json::json!({ "method": "tools/call", "params": { "name": name, "arguments": args } });
        // import_file's source; not its map path, not a full path in another argument or nested.
        let got = declared_paths(&call("import_file", serde_json::json!({ "source": abs, "path": "war3mapImported\\a.blp", "list": [{ "to": abs }] })));
        assert_eq!(got, vec![(PathBuf::from(abs), Named::File)]);
        assert!(declared_paths(&call("edit_text_file", serde_json::json!({ "path": abs }))).is_empty(), "a tool without path arguments");
        assert!(declared_paths(&call("import_file", serde_json::json!({ "source": "relative.blp" }))).is_empty());
    }

    #[test]
    fn a_tool_calls_grant_lasts_for_the_call_only() {
        let dir = folder("call");
        let scope = Scope::default();
        let file = dir.join("other/secret.txt");
        scope.grant_call(7, &file, Named::File, None).unwrap();
        assert!(scope.check(&s(file.clone())).is_ok());
        assert!(scope.check(&s(dir.join("other/else.txt"))).is_err(), "a file, not its folder");
        // A place: a new project may be made below it, but what is there isn't let in.
        scope.grant_call(7, &dir.join("other"), Named::Place, None).unwrap();
        assert!(scope.may_make_project(&s(dir.join("other/new map"))).is_ok());
        assert!(scope.check(&s(dir.join("other/else.txt"))).is_err());
        scope.end_call(8);
        assert!(scope.check(&s(file.clone())).is_ok(), "another call's end");
        scope.end_call(7);
        assert!(scope.check(&s(file)).is_err(), "gone after the call");
        assert!(scope.may_make_project(&s(dir.join("other/new map"))).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_whole_drive_or_the_home_folder_isnt_a_place() {
        let dir = folder("home");
        let scope = Scope::default();
        let root: PathBuf = dir.ancestors().last().unwrap().to_path_buf();
        assert!(scope.grant_call(1, &root, Named::Place, None).is_err());
        assert!(scope.grant_call(1, &dir.join("project"), Named::Place, Some(&dir.join("project"))).is_err());
        assert!(scope.grant_call(1, &dir.join("project/map"), Named::Place, Some(&dir.join("project"))).is_ok(), "a folder in it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every argument of a built-in MCP tool whose description says "full path" is in MCP_PATHS: an argument missing
    /// there would leave its tool unable to reach the file the client named.
    #[test]
    fn every_full_path_argument_is_declared() {
        let builtin = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/builtin");
        let mut found = Vec::new();
        for ext in std::fs::read_dir(&builtin).unwrap().flatten() {
            let Ok(text) = std::fs::read_to_string(ext.path().join("extension.json")) else { continue };
            let manifest: serde_json::Value = serde_json::from_str(&text).unwrap();
            for tool in manifest["contributes"]["mcpTools"].as_array().into_iter().flatten() {
                for (arg, schema) in tool["inputSchema"]["properties"].as_object().into_iter().flatten() {
                    if schema["description"].as_str().is_some_and(|d| d.to_lowercase().contains("full path")) {
                        found.push((tool["name"].as_str().unwrap().to_string(), arg.clone()));
                    }
                }
            }
        }
        assert!(found.len() >= 2, "the manifests weren't read: {found:?}");
        for (tool, arg) in &found {
            assert!(MCP_PATHS.iter().any(|(t, a, _)| t == tool && a == arg), "{tool}'s {arg} is a full path: add it to MCP_PATHS");
        }
    }
}
