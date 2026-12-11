//! Source Control: git status, a committed file's text and size.

use std::path::Path;

use backend::{err, CmdResult};
use serde::Serialize;

/// Runs git in `root` (no console window; git from PATH with backend::tools::git_safety): stdout, or git's message on
/// failure.
fn git(root: &str, args: &[&str]) -> CmdResult<Vec<u8>> {
    let mut cmd = backend::tools::git_command(Path::new(root))?;
    cmd.args(args);
    let out = cmd.output().map_err(|e| format!("git: {e} (is git installed and on PATH?)"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

#[derive(Serialize)]
struct GitChange {
    /// Project-relative, forward slashes.
    path: String,
    /// "M" modified, "A" added, "D" deleted, "R" renamed, "U" untracked, "C" conflict.
    status: String,
    /// Renames: the old path.
    from: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct GitStatus {
    branch: String,
    /// The repository's folder, when the project is a subfolder of it (else empty).
    outer_repo: String,
    changes: Vec<GitChange>,
}

/// The project's uncommitted changes (it may sit anywhere inside a repository); None when it
/// isn't in one.
pub(crate) async fn git_status(root: String) -> CmdResult<Option<GitStatus>> {
    tauri::async_runtime::spawn_blocking(move || {
        // A repository whose own config names a program (backend::tools::check_repo_config) says so: not "no repository".
        let prefix = match git(&root, &["rev-parse", "--show-prefix"]) {
            Ok(p) => p,
            Err(e) if e.starts_with(backend::tools::REFUSED_CONFIG) => return Err(e),
            Err(_) => return Ok(None),
        };
        let prefix = String::from_utf8_lossy(&prefix).trim().to_string();
        let outer_repo = if prefix.is_empty() {
            String::new()
        } else {
            git(&root, &["rev-parse", "--show-toplevel"]).map(|t| String::from_utf8_lossy(&t).trim().to_string()).unwrap_or_default()
        };
        let branch = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .map(|b| String::from_utf8_lossy(&b).trim().to_string())
            .unwrap_or_default();
        let out = git(&root, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."])?;
        let text = String::from_utf8_lossy(&out);
        let rel = |p: &str| p.strip_prefix(&prefix).unwrap_or(p).to_string();
        let mut changes = Vec::new();
        let mut parts = text.split('\0').filter(|s| !s.is_empty());
        while let Some(entry) = parts.next() {
            if entry.len() < 4 {
                continue;
            }
            let (x, y) = (entry.as_bytes()[0] as char, entry.as_bytes()[1] as char);
            let path = rel(&entry[3..]);
            // Renames and copies are followed by the old path.
            let from = if matches!(x, 'R' | 'C') { parts.next().map(rel) } else { None };
            let status = match (x, y) {
                ('?', _) => "U",
                ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => "C",
                (_, 'D') | ('D', _) => "D",
                ('R', _) => "R",
                ('A', _) => "A",
                _ => "M",
            };
            changes.push(GitChange { path, status: status.into(), from });
        }
        Ok(Some(GitStatus { branch, outer_repo, changes }))
    })
    .await
    .map_err(err)?
}

/// A committed file's bytes as text: lossless text (w3proj::lossless, as the editors read a string table or
/// map script in an old code page) when `lossless`, else UTF-8 or "binary file".
fn shown_text(bytes: Vec<u8>, lossless: bool) -> CmdResult<String> {
    if lossless {
        return Ok(w3proj::lossless::decode(&bytes));
    }
    String::from_utf8(bytes).map_err(|_| "binary file".to_string())
}

/// A project file as committed in HEAD: its text, or None when HEAD doesn't have it. Fails for
/// files that aren't UTF-8 text, unless `lossless` (see `shown_text`).
pub(crate) async fn git_show(root: String, path: String, rev: Option<String>, lossless: Option<bool>) -> CmdResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let spec = git_spec(rev.as_deref(), &path)?;
        if git(&root, &["cat-file", "-e", &spec]).is_err() {
            return Ok(None);
        }
        let bytes = git(&root, &["show", &spec])?;
        shown_text(bytes, lossless == Some(true)).map(Some)
    })
    .await
    .map_err(err)?
}

/// `<rev>:./<path>`, a file of the project (the folder git runs in) in a commit or the index: a path that climbs out of
/// the project (`..`, a leading `/`) is refused, as it would read the outer repository's files, and so is a revision
/// git would take for an option.
fn git_spec(rev: Option<&str>, path: &str) -> CmdResult<String> {
    let rev = rev.unwrap_or("HEAD");
    if rev.is_empty() || rev.starts_with('-') {
        return Err(format!("{rev}: not a revision"));
    }
    // On Linux a `\` is part of a file name.
    let seps: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    if path.starts_with(seps) || path.split(seps).any(|c| c == "..") {
        return Err(format!("{path} is outside the project"));
    }
    Ok(format!("{rev}:./{path}"))
}

/// Size of a file in HEAD (for binary files), or None.
pub(crate) async fn git_size(root: String, path: String, rev: Option<String>) -> CmdResult<Option<u64>> {
    tauri::async_runtime::spawn_blocking(move || {
        let spec = git_spec(rev.as_deref(), &path)?;
        Ok(git(&root, &["cat-file", "-s", &spec]).ok().and_then(|b| String::from_utf8_lossy(&b).trim().parse().ok()))
    })
    .await
    .map_err(err)?
}

pub(crate) use backend::gitflat::FlatAt;

/// The terrain and the placed units and doodads of a commit as flat files (backend::gitflat, which `w3proj diff-images`
/// reads them with too).
pub(crate) async fn git_flat_at(root: String, rev: String) -> CmdResult<Option<FlatAt>> {
    tauri::async_runtime::spawn_blocking(move || backend::gitflat::flat_at(&root, &rev)).await.map_err(err)?
}

#[cfg(test)]
mod shown_text_tests {
    use super::shown_text;

    #[test]
    fn code_page_bytes_are_lossless_text_only_when_asked() {
        // GBK bytes, as an old Chinese map's string table has them: not UTF-8.
        let gbk = vec![b'a', 0xd6, 0xd0, b'\n'];
        assert_eq!(shown_text(gbk.clone(), false).unwrap_err(), "binary file");
        let text = shown_text(gbk.clone(), true).unwrap();
        assert_eq!(text, "a\u{10ffd6}\u{10ffd0}\n");
        assert_eq!(w3proj::lossless::encode(&text), gbk);
        assert_eq!(shown_text(b"plain".to_vec(), false).unwrap(), "plain");
    }
}
