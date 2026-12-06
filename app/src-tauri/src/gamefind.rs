//! Warcraft III installs in the usual places, for the first start (and whenever the configured folder
//! doesn't open): on Windows where Battle.net registered it and the usual folders of every fixed drive (those on a
//! drive root only when no other user can have put them there: `folder_is_trusted`), on
//! Linux the Wine prefixes of Steam (Proton), Lutris and plain Wine. Only each install's `.build.info` is
//! read, for its build; the storage isn't opened.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct FoundGame {
    pub path: String,
    /// The build from `.build.info` ("3.0.1.24371"), or empty when it couldn't be read.
    pub version: String,
}

/// The build in a `.build.info`: a `|`-separated table whose header names a `Version!…` column.
pub fn build_version(text: &str) -> Option<String> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let header = lines.next()?;
    let col = header.split('|').position(|h| h.starts_with("Version!"))?;
    lines.find_map(|l| l.split('|').nth(col).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string))
}

/// Compares builds part by part as numbers ("3.0.1.24371" > "2.0.10.1" > "2.0.2.22796"); unreadable last.
pub fn newer_first(a: &FoundGame, b: &FoundGame) -> std::cmp::Ordering {
    let parts = |v: &str| v.split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    match (a.version.is_empty(), b.version.is_empty()) {
        (true, false) => std::cmp::Ordering::Greater,
        (false, true) => std::cmp::Ordering::Less,
        _ => parts(&b.version).cmp(&parts(&a.version)).then_with(|| a.path.cmp(&b.path)),
    }
}

const WC3: &str = "Warcraft III";

/// The game's names as Battle.net installs and registers it: the game and its public test realm.
#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_NAMES: [&str; 2] = [WC3, "Warcraft III Public Test"];

/// The folders that may hold the game on Windows, as two lists. First the places only an administrator (or the
/// installer Battle.net runs) puts it: where Battle.net says it installed it (`registered`, from its entry among the
/// installed programs, wherever that is), then the Program Files folders (`program_files`). Second the usual places on
/// each fixed drive (`drives`, their roots): Program Files (x86), Program Files, the root, Games. Any local user may
/// create such a folder on a drive root, so those are offered only after [`folder_is_trusted`].
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_candidates(registered: &[PathBuf], program_files: &[PathBuf], drives: &[PathBuf]) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut sure: Vec<PathBuf> = registered.to_vec();
    let mut on_drives = Vec::new();
    for name in WINDOWS_NAMES {
        sure.extend(program_files.iter().map(|p| p.join(name)));
        for d in drives {
            for parent in [d.join("Program Files (x86)"), d.join("Program Files"), d.clone(), d.join("Games")] {
                on_drives.push(parent.join(name));
            }
        }
    }
    (sure, on_drives)
}

/// One entry of a folder's access list (DACL), as read on Windows: its SID as a string (`S-1-5-32-544`).
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub struct Ace {
    pub kind: AceKind,
    /// Only handed down to what is created inside; doesn't apply to the folder itself.
    pub inherit_only: bool,
    pub mask: u32,
    pub sid: String,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AceKind {
    Allow,
    Deny,
    /// Any other kind (object, callback, conditional): not judged, so not trusted.
    Other,
}

#[cfg_attr(not(windows), allow(dead_code))]
const ADMINISTRATORS: &str = "S-1-5-32-544";
#[cfg_attr(not(windows), allow(dead_code))]
const LOCAL_SYSTEM: &str = "S-1-5-18";
#[cfg_attr(not(windows), allow(dead_code))]
const TRUSTED_INSTALLER: &str = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
#[cfg_attr(not(windows), allow(dead_code))]
const CREATOR_OWNER: &str = "S-1-3-0";

/// The rights that let someone change what is in a folder or who may: add or delete files and folders, change its
/// attributes or access list, take it over (GENERIC_ALL, GENERIC_WRITE and MAXIMUM_ALLOWED included).
#[cfg_attr(not(windows), allow(dead_code))]
const WRITE_RIGHTS: u32 = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x1_0000 | 0x4_0000 | 0x8_0000 | 0x200_0000 | 0x1000_0000 | 0x4000_0000;

/// Whether a folder found on a drive root may be offered as the game: its owner is Administrators, TrustedInstaller,
/// SYSTEM or this user (`me`), and no one else may write to it (an allowing entry with a write right for another SID;
/// deny entries aren't counted, an entry of another kind or no access list at all fails). Otherwise another local user
/// may have put programs there, which Studio would then start as the World Editor, the game or JassHelper.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn folder_is_trusted(owner: &str, dacl: Option<&[Ace]>, me: &str) -> bool {
    let trusted = |sid: &str| [ADMINISTRATORS, LOCAL_SYSTEM, TRUSTED_INSTALLER].contains(&sid) || (!me.is_empty() && sid == me);
    let Some(dacl) = dacl else { return false };
    trusted(owner)
        && dacl.iter().filter(|a| !a.inherit_only).all(|a| match a.kind {
            AceKind::Deny => true,
            AceKind::Other => false,
            AceKind::Allow => trusted(&a.sid) || a.sid == CREATOR_OWNER || a.mask & WRITE_RIGHTS == 0,
        })
}

/// [`folder_is_trusted`] for a folder on disk and each folder above it up to the drive's root (the owner of a parent
/// could swap the folder); false when its security can't be read.
#[cfg(windows)]
fn trusted_on_disk(dir: &Path) -> bool {
    let Some(me) = w3proj::winsec::own_sid() else { return false };
    dir.ancestors().take_while(|a| a.parent().is_some()).all(|a| match folder_security(a) {
        Some((owner, dacl)) => folder_is_trusted(&owner, dacl.as_deref(), &me),
        None => false,
    })
}

/// A folder's owner and access list (None inside: a NULL DACL, open to everyone).
#[cfg(windows)]
fn folder_security(dir: &Path) -> Option<(String, Option<Vec<Ace>>)> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{AclSizeInformation, GetAce, GetAclInformation, ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION, INHERIT_ONLY_ACE, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};
    let wide: Vec<u16> = dir.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
    let (mut owner, mut dacl, mut sd): (PSID, *mut ACL, PSECURITY_DESCRIPTOR) = (std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: a NUL-terminated path; the owner and DACL point into `sd`, which is freed below.
    let r = unsafe { GetNamedSecurityInfoW(wide.as_ptr(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &mut owner, std::ptr::null_mut(), &mut dacl, std::ptr::null_mut(), &mut sd) };
    if r != 0 {
        return None;
    }
    let read = || -> Option<(String, Option<Vec<Ace>>)> {
        // SAFETY: `owner` points at the descriptor's owner SID.
        let owner = if owner.is_null() { String::new() } else { unsafe { w3proj::winsec::sid_string(owner) }? };
        if dacl.is_null() {
            return Some((owner, None));
        }
        let mut size = ACL_SIZE_INFORMATION::default();
        // SAFETY: `dacl` is the descriptor's DACL; the size is the struct's.
        if unsafe { GetAclInformation(dacl, (&mut size as *mut ACL_SIZE_INFORMATION).cast(), std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32, AclSizeInformation) } == 0 {
            return None;
        }
        let mut aces = Vec::new();
        for i in 0..size.AceCount {
            let mut ace: *mut std::ffi::c_void = std::ptr::null_mut();
            // SAFETY: `i` is below the ACE count.
            if unsafe { GetAce(dacl, i, &mut ace) } == 0 {
                return None;
            }
            // SAFETY: every ACE starts with an ACE_HEADER; for the allowed and denied kinds (0, 1) the mask and the
            // SID follow as in ACCESS_ALLOWED_ACE.
            let a = unsafe { &*ace.cast::<ACCESS_ALLOWED_ACE>() };
            let kind = match a.Header.AceType {
                0 => AceKind::Allow,
                1 => AceKind::Deny,
                _ => AceKind::Other,
            };
            let sid = match kind {
                // SAFETY: the SID starts at SidStart inside the ACE.
                AceKind::Allow | AceKind::Deny => unsafe { w3proj::winsec::sid_string((&a.SidStart as *const u32).cast_mut().cast()) }?,
                AceKind::Other => String::new(),
            };
            aces.push(Ace { kind, inherit_only: u32::from(a.Header.AceFlags) & INHERIT_ONLY_ACE != 0, mask: a.Mask, sid });
        }
        Some((owner, Some(aces)))
    };
    let out = read();
    // SAFETY: from GetNamedSecurityInfoW (LocalAlloc).
    unsafe { LocalFree(sd) };
    out
}

/// Where Battle.net installed the game (Windows): the InstallLocation of its uninstall entries, machine-wide (both
/// registry views) and the user's own.
#[cfg(windows)]
fn registered_installs() -> Vec<PathBuf> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let mut out = Vec::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for view in [r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"] {
            for name in WINDOWS_NAMES {
                let key = wide(&format!(r"{view}\{name}"));
                let value = wide("InstallLocation");
                let mut buf = vec![0u16; 1024];
                let mut len = (buf.len() * 2) as u32;
                // SAFETY: the key and value names are NUL-terminated, and `len` is the buffer's size in bytes.
                let r = unsafe { RegGetValueW(root, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len) };
                if r == 0 {
                    let n = (len as usize / 2).saturating_sub(1).min(buf.len());
                    let s = String::from_utf16_lossy(&buf[..n]);
                    let s = s.trim_end_matches('\0').trim();
                    if !s.is_empty() {
                        out.push(PathBuf::from(s));
                    }
                }
            }
        }
    }
    out
}

/// The roots of the fixed drives (Windows): no network, removable or optical drives, which can keep a look slow.
#[cfg(windows)]
fn fixed_drives() -> Vec<PathBuf> {
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    const DRIVE_FIXED: u32 = 3;
    // SAFETY: no arguments; the answer is a bit mask of drive letters.
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .map(|i| format!("{}:\\", (b'A' + i) as char))
        .filter(|root| {
            let w: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: a NUL-terminated root path.
            unsafe { GetDriveTypeW(w.as_ptr()) == DRIVE_FIXED }
        })
        .map(PathBuf::from)
        .collect()
}

/// The folders that may hold the game: on Windows (the home folder isn't used), else in this home folder's Wine prefixes.
#[cfg(windows)]
fn candidates(_home: Option<&Path>) -> Vec<PathBuf> {
    let program_files: Vec<PathBuf> = ["ProgramFiles(x86)", "ProgramFiles"].iter().filter_map(|v| std::env::var(v).ok()).map(PathBuf::from).collect();
    let (sure, on_drives) = windows_candidates(&registered_installs(), &program_files, &fixed_drives());
    // A drive-root folder only when it holds an install and no other user can have put it there (or changed it).
    sure.into_iter().chain(on_drives.into_iter().filter(|d| d.join(".build.info").is_file() && trusted_on_disk(d))).collect()
}

#[cfg(not(windows))]
fn candidates(home: Option<&Path>) -> Vec<PathBuf> {
    prefix_candidates(home)
}

/// The game's folder in the Wine prefixes of this home folder: Steam (Proton, every library), Lutris, plain Wine.
#[cfg_attr(windows, allow(dead_code))]
fn prefix_candidates(home: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Some(home) = home else { return out };
    let in_prefix = |prefix: &Path| prefix.join("drive_c").join("Program Files (x86)").join(WC3);

    // Steam: its own folder in its usual places, and further libraries listed in libraryfolders.vdf.
    let mut libraries: Vec<PathBuf> = [".steam/steam", ".steam/debian-installation", ".local/share/Steam", ".var/app/com.valvesoftware.Steam/.local/share/Steam"]
        .iter()
        .map(|p| home.join(p))
        .collect();
    for lib in libraries.clone() {
        if let Ok(text) = std::fs::read_to_string(lib.join("steamapps/libraryfolders.vdf")) {
            libraries.extend(library_paths(&text).into_iter().map(PathBuf::from));
        }
    }
    for lib in &libraries {
        for prefix in subdirs(&lib.join("steamapps/compatdata")) {
            out.push(in_prefix(&prefix.join("pfx")));
        }
    }
    // Lutris (its default "Games" folder and its own prefixes) and plain Wine.
    for parent in [home.join("Games"), home.join(".local/share/lutris/prefixes")] {
        out.extend(subdirs(&parent).iter().map(|p| in_prefix(p)));
    }
    out.push(in_prefix(&home.join(".wine")));
    out
}

/// The `"path"` entries of a Steam libraryfolders.vdf.
#[cfg_attr(windows, allow(dead_code))]
fn library_paths(vdf: &str) -> Vec<String> {
    vdf.lines()
        .filter_map(|l| {
            let mut parts = l.split('"').filter(|s| !s.trim().is_empty());
            (parts.next()? == "path").then(|| parts.next().map(|p| p.replace("\\\\", "\\")))?
        })
        .collect()
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|it| it.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default()
}

/// Every install found, newest build first, each folder once (also when two ways lead to it).
pub fn find(home: Option<&Path>) -> Vec<FoundGame> {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<FoundGame> = candidates(home)
        .into_iter()
        .filter_map(|dir| {
            let text = std::fs::read_to_string(dir.join(".build.info")).ok()?;
            // One spelling (links and short names resolved), without the `\\?\` canonicalize puts before a Windows path
            // (the folder offered at start showed as "\\?\C:\Program Files (x86)\Warcraft III").
            let real = PathBuf::from(backend::normal_path(&dir.to_string_lossy()));
            seen.insert(real.clone()).then(|| FoundGame { path: real.to_string_lossy().into_owned(), version: build_version(&text).unwrap_or_default() })
        })
        .collect();
    out.sort_by(newer_first);
    out
}

/// The game's own folder for the player's files (`Documents/Warcraft III`, where its `Maps` are listed in Custom
/// Game). For an install inside a Wine prefix (Proton, Lutris, plain Wine) that's the Documents of the prefix's
/// user: the one that already has the folder (the game made it on its first start), else Proton's `steamuser`.
/// Otherwise it's in `documents`, the system's Documents folder.
pub fn user_folder(install: &Path, documents: Option<&Path>) -> Result<PathBuf, String> {
    let drive_c = install.ancestors().find(|a| a.file_name().is_some_and(|n| n.eq_ignore_ascii_case("drive_c")));
    let Some(drive_c) = drive_c else {
        return documents.map(|d| d.join("Warcraft III")).ok_or_else(|| "The system's Documents folder isn't known.".to_string());
    };
    let mut users = subdirs(&drive_c.join("users"));
    users.sort();
    // Proton's user first, so a stray user of the same prefix doesn't win a tie.
    users.sort_by_key(|u| u.file_name().is_none_or(|n| n != "steamuser"));
    let of = |u: &PathBuf| u.join("Documents").join("Warcraft III");
    users
        .iter()
        .map(of)
        .find(|d| d.is_dir())
        .or_else(|| users.iter().find(|u| u.file_name().is_some_and(|n| n == "steamuser")).map(of))
        .ok_or_else(|| format!("No Warcraft III folder in the Documents of {}: start the game there once.", drive_c.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn home() -> PathBuf {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("w3proj-gamefind-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn install(dir: &Path, version: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(".build.info"), format!("Branch!STRING:0|Active!DEC:1|Version!STRING:0|Product!STRING:0\neu|1|{version}|w3\nus|1|{version}|w3\n")).unwrap();
    }

    #[test]
    fn the_build_comes_from_the_version_column() {
        assert_eq!(build_version("A!X:0|Version!STRING:0\nx|3.0.1.24371\n").as_deref(), Some("3.0.1.24371"));
        assert_eq!(build_version("A!X:0|Version!STRING:0\nx|\ny|2.0.2.1\n").as_deref(), Some("2.0.2.1"));
        assert_eq!(build_version("A!X:0|B!X:0\nx|y\n"), None);
        assert_eq!(build_version(""), None);
    }

    #[test]
    fn builds_compare_as_numbers_newest_first() {
        let g = |v: &str| FoundGame { path: v.into(), version: v.into() };
        let mut list = [g("2.0.2.22796"), g(""), g("3.0.1.24371"), g("2.0.10.1")];
        list.sort_by(newer_first);
        assert_eq!(list.iter().map(|x| x.version.as_str()).collect::<Vec<_>>(), ["3.0.1.24371", "2.0.10.1", "2.0.2.22796", ""]);
    }

    #[test]
    fn windows_looks_where_battle_net_registered_it_first_then_program_files_then_every_fixed_drive() {
        // Paths compared as built with the same joins: on Linux, where this runs too, a join puts `/` after "D:\".
        let registered = [PathBuf::from(r"E:\Blizzard\Warcraft III")];
        let program_files = [PathBuf::from(r"C:\Program Files (x86)")];
        let (c, d) = (PathBuf::from(r"C:\"), PathBuf::from(r"D:\"));
        let (sure, got) = windows_candidates(&registered, &program_files, &[c.clone(), d.clone()]);
        assert_eq!(sure[0], registered[0], "the registered folder comes first");
        assert_eq!(sure[1], program_files[0].join("Warcraft III"));
        // The folders any local user may create on a drive root are the second list, checked before they're offered.
        assert!(!sure.contains(&c.join("Warcraft III")) && !sure.contains(&c.join("Games").join("Warcraft III")), "{sure:?}");
        for want in [
            d.join("Program Files (x86)").join("Warcraft III"),
            d.join("Program Files").join("Warcraft III"),
            d.join("Warcraft III"),
            d.join("Games").join("Warcraft III"),
            d.join("Games").join("Warcraft III Public Test"),
        ] {
            assert!(got.contains(&want), "{} isn't looked at: {got:?}", want.display());
        }
        // Nothing registered, no drives: the Program Files folders alone (as before).
        let (sure, on_drives) = windows_candidates(&[], &program_files, &[]);
        assert_eq!((sure.len(), on_drives.len()), (2, 0));
    }

    #[test]
    fn a_drive_root_folder_is_trusted_only_when_owned_by_admins_or_this_user_and_no_one_else_may_write() {
        let me = "S-1-5-21-1-2-3-1001";
        let ace = |kind, inherit_only, mask, sid: &str| Ace { kind, inherit_only, mask, sid: sid.into() };
        // As Battle.net or an administrator leaves it: full access for admins, SYSTEM, the owner; others read.
        let installed = [
            ace(AceKind::Allow, false, 0x1F_01FF, ADMINISTRATORS),
            ace(AceKind::Allow, false, 0x1F_01FF, LOCAL_SYSTEM),
            ace(AceKind::Allow, false, 0x12_00A9, "S-1-5-32-545"),
            ace(AceKind::Allow, true, 0x1000_0000, CREATOR_OWNER),
        ];
        for owner in [ADMINISTRATORS, TRUSTED_INSTALLER, LOCAL_SYSTEM, me] {
            assert!(folder_is_trusted(owner, Some(&installed), me), "owner {owner}");
        }
        // Another user made it: refused, whatever the list says.
        assert!(!folder_is_trusted("S-1-5-21-1-2-3-1002", Some(&installed), me));
        assert!(!folder_is_trusted("", Some(&installed), ""), "an unknown user isn't this user");
        // Others may write (what a folder made on C:\ inherits: Authenticated Users modify; or Users add files).
        for (mask, sid) in [(0x1_301BF, "S-1-5-11"), (0x2, "S-1-5-32-545"), (0x4000_0000, "S-1-1-0"), (0x4_0000, "S-1-5-21-1-2-3-1002")] {
            let mut open = installed.to_vec();
            open.push(ace(AceKind::Allow, false, mask, sid));
            assert!(!folder_is_trusted(ADMINISTRATORS, Some(&open), me), "{sid} {mask:#x}");
            // The same right only handed down to new files (inherit-only) doesn't apply to the folder.
            let open = [installed.to_vec(), vec![ace(AceKind::Allow, true, mask, sid)]].concat();
            assert!(folder_is_trusted(ADMINISTRATORS, Some(&open), me), "{sid} {mask:#x} inherit-only");
        }
        // No access list is open to everyone; an entry kind not judged isn't trusted; a deny entry takes nothing away.
        assert!(!folder_is_trusted(ADMINISTRATORS, None, me));
        assert!(!folder_is_trusted(ADMINISTRATORS, Some(&[ace(AceKind::Other, false, 0x1F_01FF, "")]), me));
        assert!(folder_is_trusted(ADMINISTRATORS, Some(&[ace(AceKind::Deny, false, 0x1F_01FF, "S-1-1-0")]), me));
    }

    #[test]
    fn steam_library_paths_are_read_from_the_vdf() {
        let vdf = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"/mnt/games/SteamLibrary\"\n\t\t\"label\"\t\t\"\"\n\t}\n}\n";
        assert_eq!(library_paths(vdf), ["/mnt/games/SteamLibrary"]);
    }

    #[cfg(not(windows))]
    #[test]
    fn installs_in_steam_lutris_and_wine_prefixes_are_found_newest_first() {
        let h = home();
        let wc3 = |prefix: PathBuf| prefix.join("drive_c/Program Files (x86)/Warcraft III");
        install(&wc3(h.join(".steam/steam/steamapps/compatdata/111/pfx")), "3.0.1.24371");
        install(&wc3(h.join("Games/battlenet")), "2.0.2.22796");
        install(&wc3(h.join(".wine")), "2.0.4.23745");
        // A Steam prefix without the game, and a folder without .build.info, aren't installs.
        std::fs::create_dir_all(h.join(".steam/steam/steamapps/compatdata/222/pfx")).unwrap();
        std::fs::create_dir_all(wc3(h.join("Games/empty"))).unwrap();
        // A second Steam library on another drive, listed in libraryfolders.vdf.
        let other = h.join("other-drive/SteamLibrary");
        install(&wc3(other.join("steamapps/compatdata/333/pfx")), "1.36.2.21230");
        std::fs::write(h.join(".steam/steam/steamapps/libraryfolders.vdf"), format!("\"libraryfolders\"\n{{\n\"1\"\n{{\n\"path\"\t\"{}\"\n}}\n}}\n", other.display())).unwrap();

        let found = find(Some(&h));
        assert_eq!(found.iter().map(|g| g.version.as_str()).collect::<Vec<_>>(), ["3.0.1.24371", "2.0.4.23745", "2.0.2.22796", "1.36.2.21230"]);
        assert!(found[0].path.ends_with("compatdata/111/pfx/drive_c/Program Files (x86)/Warcraft III"), "{}", found[0].path);
        std::fs::remove_dir_all(&h).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn one_install_reached_two_ways_is_listed_once() {
        let h = home();
        install(&h.join(".local/share/Steam/steamapps/compatdata/1/pfx/drive_c/Program Files (x86)/Warcraft III"), "3.0.1.1");
        std::fs::create_dir_all(h.join(".steam")).unwrap();
        std::os::unix::fs::symlink(h.join(".local/share/Steam"), h.join(".steam/steam")).unwrap();
        assert_eq!(find(Some(&h)).len(), 1);
        std::fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn the_user_folder_is_in_the_prefixs_documents_or_the_systems() {
        let h = home();
        let game = h.join("pfx/drive_c/Program Files (x86)/Warcraft III");
        install(&game, "3.0.1.24371");
        std::fs::create_dir_all(h.join("pfx/drive_c/users/Public/Documents")).unwrap();
        // Before the game's first start: Proton's user, if the prefix has one.
        assert!(user_folder(&game, None).unwrap_err().contains("start the game there once"));
        std::fs::create_dir_all(h.join("pfx/drive_c/users/steamuser")).unwrap();
        assert_eq!(user_folder(&game, None).unwrap(), h.join("pfx/drive_c/users/steamuser/Documents/Warcraft III"));
        // The user whose Documents the game already uses wins (plain Wine: the login name).
        std::fs::create_dir_all(h.join("pfx/drive_c/users/koneu/Documents/Warcraft III")).unwrap();
        assert_eq!(user_folder(&game, None).unwrap(), h.join("pfx/drive_c/users/koneu/Documents/Warcraft III"));
        std::fs::create_dir_all(h.join("pfx/drive_c/users/steamuser/Documents/Warcraft III")).unwrap();
        assert_eq!(user_folder(&game, None).unwrap(), h.join("pfx/drive_c/users/steamuser/Documents/Warcraft III"));
        // Not in a prefix: the system's Documents.
        let docs = h.join("Documents");
        assert_eq!(user_folder(&h.join("Warcraft III"), Some(&docs)).unwrap(), docs.join("Warcraft III"));
        assert!(user_folder(&h.join("Warcraft III"), None).is_err());
    }
}
