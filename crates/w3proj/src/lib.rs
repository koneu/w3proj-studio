//! Warcraft III map projects: unpack a `.w3x` into a git-friendly folder and
//! pack it back as a release step.

pub mod agent_file;
pub mod allies;
pub mod atomic;
pub mod codec;
pub mod derived;
pub mod digest;
pub mod folder_codec;
pub mod format;
pub mod header;
pub(crate) mod json;
pub mod lossless;
pub mod merge;
mod manifest_text;
pub mod names;
pub mod objdata;
pub mod object_layout;
pub mod paths;
pub mod project;
pub mod replay;
pub mod terrain_ids;
pub mod terrain_layout;
pub mod terrain_objects;
pub mod terrain_open;
pub mod terrain_pathing;
pub mod trigger_check;
pub mod trigger_layout;
pub mod triggerdata;
pub mod w3o;
pub mod w3e;
pub mod wct;
pub mod wtg;
pub mod wts;
#[cfg(windows)]
pub mod winsec;

/// The pipe between `w3proj mcp` and the running app. Per user: two people's apps don't meet.
/// Windows: a named pipe named after the user's SID ([`pipe_name_for`]), made for that user alone
/// ([`pipe_sddl`]); the bridge checks that the server end runs as the same user. Elsewhere: a Unix socket in a folder
/// only this user can open ([`mcp_socket_dir`]); both ends check that folder ([`private_dir`]) before using the socket.
pub fn mcp_pipe_name() -> String {
    #[cfg(windows)]
    {
        pipe_name_for(&winsec::own_sid().unwrap_or_default())
    }
    #[cfg(unix)]
    {
        let uid = own_uid().map(|u| u.to_string()).unwrap_or_default();
        mcp_socket_dir().join(format!("w3proj-studio-{uid}.sock")).to_string_lossy().into_owned()
    }
    #[cfg(not(any(windows, unix)))]
    {
        String::new()
    }
}

/// The folder the MCP socket is in: the user's runtime folder (XDG_RUNTIME_DIR, the user's own, mode 0700); without
/// that variable `/run/user/<uid>` when it is this user's alone (a launcher such as the Claude app starts the `w3proj
/// mcp` bridge with little more than HOME set, while the app runs in a session that has the variable); or else
/// `w3proj-studio-<uid>` in the temp folder, which the app makes with mode 0700. A temp folder is shared with other
/// users, so the socket never sits in it directly: a name there could be taken by someone else first.
#[cfg(unix)]
pub fn mcp_socket_dir() -> std::path::PathBuf {
    pick_socket_dir(std::env::var_os("XDG_RUNTIME_DIR"), std::path::Path::new("/run/user"), &std::env::temp_dir(), own_uid())
}

#[cfg(unix)]
fn pick_socket_dir(xdg: Option<std::ffi::OsString>, run_user: &std::path::Path, temp: &std::path::Path, uid: Option<u32>) -> std::path::PathBuf {
    if let Some(dir) = xdg.filter(|d| !d.is_empty()) {
        return std::path::PathBuf::from(dir);
    }
    if let Some(uid) = uid {
        let run = run_user.join(uid.to_string());
        if private_dir(&run).is_ok() {
            return run;
        }
    }
    temp.join(format!("w3proj-studio-{}", uid.map(|u| u.to_string()).unwrap_or_default()))
}

/// The Windows pipe's name for the user with this SID: pipe names are one machine-wide namespace, and a user name is
/// easy to guess and can be reused, so the name carries the SID (only its letters, digits and dashes).
pub fn pipe_name_for(sid: &str) -> String {
    let sid: String = sid.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    format!(r"\\.\pipe\w3proj-studio-{sid}")
}

/// The Windows pipe's security descriptor (SDDL): full access for the user with this SID alone, nothing inherited, so
/// no other user (and no other session's service) can connect to it or create an instance of it.
pub fn pipe_sddl(sid: &str) -> String {
    format!("D:P(A;;GA;;;{sid})")
}

#[cfg(test)]
mod pipe_name_tests {
    use super::*;

    #[test]
    fn the_windows_pipe_is_named_after_the_users_sid_and_only_that_user_may_open_it() {
        let sid = "S-1-5-21-1004336348-1177238915-682003330-1001";
        assert_eq!(pipe_name_for(sid), format!(r"\\.\pipe\w3proj-studio-{sid}"));
        // Nothing but the SID's own characters gets into the name (no second path part, no other pipe).
        assert_eq!(pipe_name_for(r"S-1-5\..\other pipe"), r"\\.\pipe\w3proj-studio-S-1-5otherpipe");
        assert_eq!(pipe_sddl(sid), format!("D:P(A;;GA;;;{sid})"));
    }
}

/// This process's user id: the owner of /proc/self on Linux, else of the home folder.
#[cfg(unix)]
pub fn own_uid() -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata("/proc/self").ok().or_else(|| std::fs::metadata(std::env::var_os("HOME")?).ok())?;
    Some(meta.uid())
}

/// Whether a folder is this user's alone: owned by them, a real folder (not a link), no access for anyone else.
/// The MCP socket is used only in such a folder, so no other user can put a socket of their own in its place
/// or reach ours.
#[cfg(unix)]
pub fn private_dir(dir: &std::path::Path) -> std::result::Result<(), String> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let m = std::fs::symlink_metadata(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if !m.is_dir() {
        return Err(format!("{} isn't a folder", dir.display()));
    }
    if Some(m.uid()) != own_uid() {
        return Err(format!("{} belongs to another user", dir.display()));
    }
    if m.permissions().mode() & 0o077 != 0 {
        return Err(format!("{} can be opened by other users (mode {:o})", dir.display(), m.permissions().mode() & 0o777));
    }
    Ok(())
}

/// Studio's folder in the system's temp folder, made when missing: a tool run's files and output, and the locks
/// that keep runs apart. On Unix the temp folder is shared with other users, so it is `w3proj-studio-tmp-<uid>`,
/// made with mode 0700, and refused when it belongs to someone else, is a link, or others can open it (they could
/// read a run's output, hold its locks, or swap its files for links). Elsewhere `w3proj-studio` in the user's own
/// temp folder.
pub fn studio_temp() -> std::io::Result<std::path::PathBuf> {
    #[cfg(unix)]
    {
        let uid = own_uid().map(|u| u.to_string()).unwrap_or_default();
        private_folder(&std::env::temp_dir().join(format!("w3proj-studio-tmp-{uid}")))
    }
    #[cfg(not(unix))]
    {
        let dir = std::env::temp_dir().join("w3proj-studio");
        std::fs::create_dir_all(&dir)?;
        Ok(dir)
    }
}

/// `dir`, made with mode 0700 when missing, once it is this user's alone ([`private_dir`]).
#[cfg(unix)]
fn private_folder(dir: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    private_dir(dir).map_err(|e| std::io::Error::new(std::io::ErrorKind::PermissionDenied, format!("Studio's temp folder isn't safe to use: {e}")))?;
    Ok(dir.to_path_buf())
}

#[cfg(all(test, unix))]
mod studio_temp_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn studios_temp_folder_is_this_users_alone() {
        let dir = studio_temp().unwrap();
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700, "{}", dir.display());
        let scratch = std::env::temp_dir().join(format!("w3proj-private-folder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        // Made by someone for everyone (or left open): not used.
        let open = scratch.join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(private_folder(&open).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
        // A link to a folder of ours is not the folder.
        let own = private_folder(&scratch.join("own")).unwrap();
        std::os::unix::fs::symlink(&own, scratch.join("link")).unwrap();
        assert!(private_folder(&scratch.join("link")).is_err());
        std::fs::remove_dir_all(&scratch).unwrap();
    }
}

pub use codec::{Codec, Registry};
pub use project::{
    create, pack, pack_pruned, pack_sizes, pack_with, unpack, verify, Manifest, PackOptions, PackReport, UnpackOptions, UnpackReport,
    VerifyReport,
};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Mpq(#[from] mpq::Error),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Format(String),
    #[error("{0}")]
    Project(String),
    #[error("map could not be fully unpacked ({} unreadable, {} unnamed files)", .0.errors.len(), .0.unnamed.len())]
    Incomplete(Box<UnpackReport>),
    /// A sync asked not to delete would have (`UnpackOptions::refuse_deletes`): what it would
    /// delete, from the project root. Nothing was written.
    #[error("the sync would delete {} files the map doesn't have", .0.len())]
    WouldDelete(Vec<String>),
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(all(test, unix))]
mod socket_dir_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn runtime_folder_without_the_variable() {
        let base = std::env::temp_dir().join(format!("w3proj-sockdir-{}", std::process::id()));
        let uid = own_uid().unwrap();
        let run = base.join("run");
        let mine = run.join(uid.to_string());
        std::fs::create_dir_all(&mine).unwrap();
        let temp = base.join("tmp");
        let fallback = temp.join(format!("w3proj-studio-{uid}"));
        // The variable wins.
        assert_eq!(pick_socket_dir(Some("/x".into()), &run, &temp, Some(uid)), std::path::PathBuf::from("/x"));
        // Without it, the user's own /run/user/<uid>, as the app's session has it.
        std::fs::set_permissions(&mine, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(pick_socket_dir(None, &run, &temp, Some(uid)), mine);
        assert_eq!(pick_socket_dir(Some("".into()), &run, &temp, Some(uid)), mine);
        // Not when others can open it, nor when it's missing: the temp folder's private one.
        std::fs::set_permissions(&mine, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(pick_socket_dir(None, &run, &temp, Some(uid)), fallback);
        std::fs::remove_dir_all(&base).unwrap();
        assert_eq!(pick_socket_dir(None, &run, &temp, Some(uid)), fallback);
    }
}
