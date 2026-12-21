//! Replacing a file in one step, so a write that fails partway (a full disk, a crash) never leaves it
//! cut short.
//!
//! The bytes go to a temporary file next to the target (same folder, so the same file system), which
//! is flushed to disk and then renamed over the target. The temporary file is named
//! `.<name>.<pid>-<n>.tmp`: [`is_temp`] tells it, and every file listing (the app's, the packer's)
//! leaves such names out. A leftover one (from a crash) older than [`STALE`] goes on the next write
//! of the same file.
//!
//! - **Symbolic links**: the write goes through to the file the link points at (the link stays a link).
//! - **Hard links**: the target becomes a file of its own; other names of the old file keep the old bytes.
//! - **Permissions**: the old file's go over to the new one (Unix). A read-only target is refused on
//!   every platform, as a plain overwrite (`fs::write`) refuses it on both: the rename would replace it
//!   on Unix (only the folder's permission counts there) and fail on Windows, so the check is ours.
//!   A folder without write permission (Unix) is refused too, though a plain overwrite of a writable
//!   file in it would work: in place, a write cut short damages the file. On Windows a folder's
//!   read-only attribute doesn't stop files being made in it (Explorer sets it on many folders), so
//!   the write goes through there as a plain overwrite would.
//! - **Windows**: `fs::rename` replaces an existing file (it is opened for deletion, so a file another
//!   program holds open without sharing deletion can't be replaced, just as it couldn't be truncated).
//!   A rename refused for a moment (a virus scanner or indexer looking at the new file) is tried again.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How old a leftover temporary file must be before a later write removes it: a write running in
/// another process (the CLI, a second app window) is never that slow.
pub const STALE: Duration = Duration::from_secs(60 * 60);

/// Writes `bytes` to `path` in one step (see the module).
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_with(path, |f| f.write_all(bytes))
}

/// As [`write`], with the contents written by `fill` into the temporary file. An error from `fill`
/// leaves the target as it was and removes the temporary file.
pub fn write_with(path: &Path, fill: impl FnOnce(&mut fs::File) -> io::Result<()>) -> io::Result<()> {
    replace(path, fill, Flush::Always)
}

/// As [`write`], but a new file (none at `path` yet) isn't flushed to disk before it is named: for
/// the many files a sync or unpack writes, where flushing each costs more than the writing (an unpack
/// of 1,700 files took three times as long). A file replaced is still flushed first, so its old
/// contents are never lost; a new one cut short by a power loss is written again by the next sync from
/// the map that still holds it. A write failing partway (a full disk, the program ending) leaves no
/// part of a file in either case.
pub fn write_lazily(path: &Path, bytes: &[u8]) -> io::Result<()> {
    replace(path, |f| f.write_all(bytes), Flush::Replacing)
}

/// Copies the file `from` to `to` in one step (see the module), flushed as [`write_lazily`] does. A new file gets the
/// permissions of `from` (Unix), one replaced keeps its own. Refused when both are the same file.
pub fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let mut source = fs::File::open(from)?;
    if fs::canonicalize(to).is_ok_and(|to| fs::canonicalize(from).is_ok_and(|from| from == to)) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "both are the same file"));
    }
    replace(
        to,
        |f| {
            io::copy(&mut source, f)?;
            #[cfg(unix)]
            f.set_permissions(source.metadata()?.permissions())?;
            Ok(())
        },
        Flush::Replacing,
    )
}

#[derive(Clone, Copy, PartialEq)]
enum Flush {
    Always,
    /// Only when there is a file to replace.
    Replacing,
}

fn replace(path: &Path, fill: impl FnOnce(&mut fs::File) -> io::Result<()>, flush: Flush) -> io::Result<()> {
    let path = follow_links(path)?;
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("{}: no file name", path.display())))?;
    let old = match fs::metadata(&path) {
        Ok(m) if m.is_dir() => {
            return Err(io::Error::new(io::ErrorKind::IsADirectory, format!("{} is a folder", path.display())))
        }
        Ok(m) if m.permissions().readonly() => {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is read-only", path.display())))
        }
        Ok(m) => Some(m),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    remove_stale(dir, &name);
    // One temporary name per process and call, so two writers never share one.
    static COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!("{}{}-{n}.tmp", temp_prefix(&name), std::process::id()));
    let done = (|| -> io::Result<()> {
        // A folder the user may not write in (Unix: no write permission) can't take the temporary file. The file is
        // left as it is, though writing into it in place might have worked: a write cut short there would damage it.
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| {
            if e.kind() == io::ErrorKind::PermissionDenied {
                io::Error::new(e.kind(), format!("{} can't be written: its folder {} is read-only ({e})", path.display(), dir.display()))
            } else {
                e
            }
        })?;
        fill(&mut f)?;
        if flush == Flush::Always || old.is_some() {
            f.sync_all()?;
        }
        drop(f);
        // The new file is made with default permissions: the old file's go over to it (a file the
        // user made private stays private).
        #[cfg(unix)]
        if let Some(old) = &old {
            fs::set_permissions(&tmp, old.permissions())?;
        }
        #[cfg(not(unix))]
        let _ = &old;
        rename_over(&tmp, &on_disk_name(&path, old.is_some()))
    })();
    if let Err(e) = done {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    // The rename itself lives in the folder: until the folder is flushed too, a power loss can bring back the old
    // file (or none) though the call returned. Only for writes that ask for the full flush; best effort, as the file
    // is already in place and some file systems refuse to flush a folder.
    if flush == Flush::Always {
        let _ = sync_dir(dir);
    }
    Ok(())
}

/// Flushes a folder's entries (names made, renamed or removed in it) to disk. Unix only: Windows has no way to open
/// a folder for flushing, and NTFS logs the rename itself.
fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    #[cfg(test)]
    DIR_SYNCS.with(|n| n.set(n.get() + 1));
    Ok(())
}

#[cfg(test)]
thread_local! {
    /// Folder flushes done on this thread (tests run side by side, each on its own thread).
    static DIR_SYNCS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Whether a file name is one of [`write`]'s temporary files: `.<name>.<digits>-<digits>.tmp`.
pub fn is_temp(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('.').and_then(|r| r.strip_suffix(".tmp")) else {
        return false;
    };
    let Some((head, id)) = rest.rsplit_once('.') else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    !head.is_empty() && id.split_once('-').is_some_and(|(pid, n)| digits(pid) && digits(n))
}

/// `.<name>.`, with a long name shortened so the temporary name stays within the usual 255-byte limit.
fn temp_prefix(name: &str) -> String {
    let mut end = name.len().min(200);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    format!(".{}.", &name[..end])
}

/// The file a symbolic link leads to (through any chain of links); the path itself when it is none.
/// A link to nothing yet leads to where the file will be made.
fn follow_links(path: &Path) -> io::Result<PathBuf> {
    let mut at = path.to_path_buf();
    for _ in 0..40 {
        match fs::symlink_metadata(&at) {
            Ok(m) if m.file_type().is_symlink() => {
                let to = fs::read_link(&at)?;
                at = match at.parent() {
                    Some(parent) if to.is_relative() => parent.join(to),
                    _ => to,
                };
            }
            _ => return Ok(at),
        }
    }
    Err(io::Error::other(format!("{}: too many levels of symbolic links", path.display())))
}

/// The temporary files found in a folder when it was last listed, with their modification times.
struct Listing {
    at: std::time::Instant,
    temps: Vec<(String, Option<std::time::SystemTime>)>,
}

/// Each folder's [`Listing`], made by the first write into it and made again once it is [`STALE`] old:
/// a sync writing 2,000 files into one folder lists it once, not 2,000 times. A temporary file made
/// after the listing is fresh then, so it can't be stale before the folder is listed again.
static LISTINGS: std::sync::Mutex<Option<std::collections::HashMap<PathBuf, Listing>>> = std::sync::Mutex::new(None);

/// Removes leftover temporary files of `name` in `dir` older than [`STALE`]. Best effort: one that
/// can't be listed or removed stays (listings leave it out anyway).
fn remove_stale(dir: &Path, name: &str) {
    let prefix = temp_prefix(name);
    // The prefix must be followed by the id alone: `.a.b.1-2.tmp` belongs to `a.b`, not to `a`.
    let ours = |file: &str| file.strip_prefix(prefix.as_str()).is_some_and(|id| !id.trim_end_matches(".tmp").contains('.'));
    let mut listings = LISTINGS.lock().unwrap_or_else(|e| e.into_inner());
    let listings = listings.get_or_insert_with(Default::default);
    let listing = match listings.get_mut(dir) {
        Some(l) if l.at.elapsed() < STALE => l,
        _ => {
            let Ok(entries) = fs::read_dir(dir) else { return };
            let mut temps = Vec::new();
            for entry in entries.flatten() {
                let file = entry.file_name().to_string_lossy().into_owned();
                if is_temp(&file) && entry.file_type().is_ok_and(|t| t.is_file()) {
                    temps.push((file, entry.metadata().ok().and_then(|m| m.modified().ok())));
                }
            }
            listings.insert(dir.to_path_buf(), Listing { at: std::time::Instant::now(), temps });
            listings.get_mut(dir).expect("just inserted")
        }
    };
    listing.temps.retain_mut(|(file, modified)| {
        let stale = |t: Option<std::time::SystemTime>| t.and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= STALE);
        if !ours(file) || !stale(*modified) {
            return true;
        }
        // Looked at again before it goes: a write still filling it would have touched it since the listing.
        let path = dir.join(file);
        let now = fs::symlink_metadata(&path).ok().filter(|m| m.is_file()).and_then(|m| m.modified().ok());
        if now.is_some() && !stale(now) {
            *modified = now;
            return true;
        }
        // Gone already (another process) counts as removed; one that can't be removed is tried again next time.
        match fs::remove_file(&path) {
            Ok(()) => false,
            Err(e) => e.kind() != io::ErrorKind::NotFound,
        }
    });
}

/// The name to rename onto: on a file system that ignores case (Windows, macOS), a file that is
/// already there under another case keeps its name, as writing into it would have kept it (a rename
/// onto `foo.txt` would otherwise turn `Foo.txt` into `foo.txt`).
fn on_disk_name(path: &Path, exists: bool) -> PathBuf {
    #[cfg(any(windows, target_os = "macos"))]
    if exists {
        if let (Ok(real), Some(dir)) = (fs::canonicalize(path), path.parent()) {
            if let Some(name) = real.file_name() {
                return dir.join(name);
            }
        }
    }
    let _ = exists;
    path.to_path_buf()
}

/// Renames `from` over `to`. On Windows a refusal (access denied, sharing violation) is tried again a
/// few times: right after a file is written, a scanner may hold it for a moment.
fn rename_over(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let mut wait = 10;
        for _ in 0..5 {
            match fs::rename(from, to) {
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(32) => {
                    std::thread::sleep(Duration::from_millis(wait));
                    wait *= 2;
                }
                r => return r,
            }
        }
    }
    fs::rename(from, to)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-atomic-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[test]
    fn a_copy_replaces_in_one_step_and_a_failed_one_leaves_the_old_file() {
        let dir = scratch("copy");
        let (from, to) = (dir.join("a.wav"), dir.join("sub/b.wav"));
        fs::write(&from, b"sound").unwrap();
        copy(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"sound", "into a new folder");
        fs::write(&from, b"louder sound").unwrap();
        copy(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"louder sound");
        assert_eq!(names(&dir.join("sub")), ["b.wav"], "no temporary file is left");
        assert!(copy(&dir.join("missing.wav"), &to).is_err());
        assert!(copy(&dir, &to).is_err(), "a folder");
        assert_eq!(fs::read(&to).unwrap(), b"louder sound", "kept when the source can't be read");
        // Onto itself, in another spelling too.
        for same in [from.clone(), dir.join("sub/../a.wav")] {
            assert!(copy(&from, &same).unwrap_err().to_string().contains("same file"));
        }
        assert_eq!(fs::read(&from).unwrap(), b"louder sound");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            fs::set_permissions(&from, fs::Permissions::from_mode(0o600)).unwrap();
            copy(&from, &dir.join("new.wav")).unwrap();
            assert_eq!(mode(&dir.join("new.wav")), 0o600, "a private file's copy stays private");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_failing_partway_leaves_the_old_file() {
        let dir = scratch("fail");
        let p = dir.join("war3map.w3i");
        fs::write(&p, b"old contents").unwrap();
        let e = write_with(&p, |f| {
            f.write_all(b"new, but only ha")?;
            Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"))
        })
        .unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::StorageFull);
        assert_eq!(fs::read(&p).unwrap(), b"old contents");
        assert_eq!(names(&dir), ["war3map.w3i"], "the temporary file is removed");
        write(&p, b"new").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        assert_eq!(names(&dir), ["war3map.w3i"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_flushed_write_flushes_its_folder_a_lazy_one_does_not() {
        let dir = scratch("dirsync");
        let syncs = || DIR_SYNCS.with(|n| n.get());
        let before = syncs();
        write_lazily(&dir.join("lazy.txt"), b"a").unwrap();
        assert_eq!(syncs(), before, "a lazy write leaves the folder alone");
        write(&dir.join("full.txt"), b"b").unwrap();
        assert_eq!(syncs(), before + 1, "a full write flushes the folder after the rename");
        assert_eq!(fs::read(dir.join("full.txt")).unwrap(), b"b");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn temp_names_are_told() {
        assert!(is_temp(".war3map.w3i.123-0.tmp"));
        assert!(is_temp(".a.b.c.1-22.tmp"));
        for n in ["war3map.w3i", ".gitignore", ".x.tmp", "..1-2.tmp", ".a.1-.tmp", ".a.-2.tmp", ".a.1-2x.tmp", "a.1-2.tmp", ".a.12.tmp"] {
            assert!(!is_temp(n), "{n}");
        }
        let long = "é".repeat(150);
        assert!(is_temp(&format!("{}{}-{}.tmp", temp_prefix(&long), 1, 2)));
        assert!(temp_prefix(&long).len() <= 202);
    }

    #[test]
    fn stale_temp_files_of_the_file_go_others_stay() {
        let dir = scratch("stale");
        let p = dir.join("a");
        let old = dir.join(".a.999-1.tmp");
        let fresh = dir.join(".a.999-2.tmp");
        let other = dir.join(".a.b.999-3.tmp");
        for f in [&old, &fresh, &other] {
            fs::write(f, b"x").unwrap();
        }
        let past = std::time::SystemTime::now() - STALE - Duration::from_secs(60);
        for f in [&old, &other] {
            fs::File::options().write(true).open(f).unwrap().set_modified(past).unwrap();
        }
        write(&p, b"1").unwrap();
        assert_eq!(names(&dir), [".a.999-2.tmp", ".a.b.999-3.tmp", "a"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_listed_by_an_earlier_write_still_gives_up_the_stale_temp_files() {
        let dir = scratch("stale-listed");
        let old = dir.join(".a.999-1.tmp");
        let other = dir.join(".a.b.999-3.tmp");
        let past = std::time::SystemTime::now() - STALE - Duration::from_secs(60);
        for f in [&old, &other] {
            fs::write(f, b"x").unwrap();
            fs::File::options().write(true).open(f).unwrap().set_modified(past).unwrap();
        }
        // The write of `b` lists the folder; `a`'s writes use that listing.
        write(&dir.join("b"), b"1").unwrap();
        assert_eq!(names(&dir), [".a.999-1.tmp", ".a.b.999-3.tmp", "b"]);
        write(&dir.join("a"), b"1").unwrap();
        assert_eq!(names(&dir), [".a.b.999-3.tmp", "a", "b"]);
        // One touched since the listing (a write still filling it) stays.
        fs::File::options().write(true).open(&other).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
        write(&dir.join("a.b"), b"1").unwrap();
        assert_eq!(names(&dir), [".a.b.999-3.tmp", "a", "a.b", "b"]);
        // Removed by someone else meanwhile: no error, and it leaves the listing.
        fs::remove_file(&other).unwrap();
        write(&dir.join("a.b"), b"2").unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn read_only_targets_are_refused() {
        let dir = scratch("ro");
        let p = dir.join("a");
        fs::write(&p, b"old").unwrap();
        let mut perm = fs::metadata(&p).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&p, perm.clone()).unwrap();
        // A plain overwrite refuses it too, on Windows and on Unix (unless run as root, whom permissions don't stop:
        // then it went through, and the old bytes go back for the check below).
        if fs::write(&p, b"plain").is_ok() {
            fs::write(&p, b"old").unwrap();
        }
        for e in [write(&p, b"new").unwrap_err(), write_lazily(&p, b"new").unwrap_err()] {
            assert_eq!(e.kind(), io::ErrorKind::PermissionDenied);
            assert!(e.to_string().ends_with("a is read-only"), "{e}");
        }
        assert_eq!(fs::read(&p).unwrap(), b"old");
        assert_eq!(names(&dir), ["a"], "no temporary file is left");
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        fs::set_permissions(&p, perm).unwrap();
        // Writable again: written.
        write(&p, b"new").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_without_write_permission_is_refused_with_the_file_left_whole() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("rodir");
        let sub = dir.join("map");
        fs::create_dir_all(&sub).unwrap();
        let p = sub.join("war3map.w3i");
        fs::write(&p, b"old").unwrap();
        fs::set_permissions(&sub, fs::Permissions::from_mode(0o555)).unwrap();
        // Root isn't stopped by permissions: nothing to pin there.
        let root = fs::write(sub.join("probe"), b"").is_ok();
        if !root {
            let e = write(&p, b"new").unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::PermissionDenied);
            assert!(e.to_string().contains("its folder") && e.to_string().contains("is read-only"), "{e}");
            assert_eq!(fs::read(&p).unwrap(), b"old");
            assert_eq!(names(&sub), ["war3map.w3i"]);
        }
        fs::set_permissions(&sub, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Opens `p` as another program would, sharing reading and writing, and deletion only if `share_delete`.
    #[cfg(windows)]
    fn held(p: &Path, share_delete: bool) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        const READ: u32 = 1;
        const WRITE: u32 = 2;
        const DELETE: u32 = 4;
        fs::File::options().read(true).share_mode(READ | WRITE | if share_delete { DELETE } else { 0 }).open(p).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_open_without_delete_sharing_is_refused_whole_and_one_sharing_it_is_replaced() {
        let dir = scratch("held");
        let p = dir.join("war3map.w3x");
        fs::write(&p, b"old").unwrap();
        // As the World Editor or a viewer may hold a map: the replace is refused, the old bytes stay, no temp file.
        let h = held(&p, false);
        assert!(write(&p, b"new").is_err(), "a file held without delete sharing was replaced");
        assert_eq!(fs::read(&p).unwrap(), b"old");
        assert_eq!(names(&dir), ["war3map.w3x"], "the temporary file is removed");
        drop(h);
        // A program that shares deletion (as POSIX programs see it) doesn't stand in the way.
        let h = held(&p, true);
        write(&p, b"new").unwrap();
        drop(h);
        assert_eq!(fs::read(&p).unwrap(), b"new");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_refusal_for_a_moment_is_tried_again() {
        // A scanner or indexer holding the file for 50 ms: the rename is tried again (10 + 20 + 40 + … ms) and goes through.
        let dir = scratch("moment");
        let p = dir.join("war3map.w3e");
        fs::write(&p, b"old").unwrap();
        let h = held(&p, false);
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(h);
        });
        write(&p, b"new").unwrap();
        t.join().unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        assert_eq!(names(&dir), ["war3map.w3e"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn permissions_are_kept_and_links_written_through() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = scratch("unix");
        let real = dir.join("real.txt");
        fs::write(&real, b"old").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        let link = dir.join("link.txt");
        symlink("real.txt", &link).unwrap();
        write(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link stays a link");
        assert_eq!(fs::read(&real).unwrap(), b"new");
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        // A link to nothing yet: the file is made where it points.
        let dangling = dir.join("dangling");
        symlink("sub/made.txt", &dangling).unwrap();
        write(&dangling, b"made").unwrap();
        assert_eq!(fs::read(dir.join("sub/made.txt")).unwrap(), b"made");
        fs::remove_dir_all(&dir).unwrap();
    }
}
