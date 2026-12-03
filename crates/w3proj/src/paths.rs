//! Mapping between archive names (`war3mapImported\x.mdx`) and project
//! paths (`war3mapImported/x.mdx`) that are safe on every file system.
//!
//! Each path component is escaped with `%XX` for characters Windows rejects,
//! `%` itself, trailing dots/spaces and reserved device names, so any archive
//! name survives a round trip through the file system.

const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Whether `stem` (a file name up to its first dot) is one of Windows' device names, in any case: CON, PRN, AUX, NUL,
/// COM1–COM9, LPT1–LPT9. The one list for the project's file names (archive paths, trigger, terrain and object files).
pub fn is_device_name(stem: &str) -> bool {
    RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem))
}

/// `is_device_name`, and also COM0 and LPT0 (which newer Windows documentation lists too): for names the project makes
/// up itself (terrain folders, object files), where refusing one more name changes no existing archive path.
pub fn is_device_name_or_zero(stem: &str) -> bool {
    is_device_name(stem) || stem.eq_ignore_ascii_case("com0") || stem.eq_ignore_ascii_case("lpt0")
}

fn must_escape(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '%' | '/' | '\\') || (c as u32) < 0x20
}

fn push_escaped(out: &mut String, c: char) {
    // A byte of a name that isn't UTF-8 (`mpq::name`): escaped as itself.
    if let Some(b) = mpq::name::raw_byte(c) {
        out.push_str(&format!("%{b:02X}"));
        return;
    }
    let mut buf = [0u8; 4];
    for b in c.encode_utf8(&mut buf).bytes() {
        out.push_str(&format!("%{b:02X}"));
    }
}

fn escape_component(comp: &str) -> String {
    let mut out = String::with_capacity(comp.len());
    let stem = comp.split('.').next().unwrap_or("");
    let reserved = is_device_name(stem);
    let n = comp.chars().count();
    for (i, c) in comp.chars().enumerate() {
        let trailing = i + 1 == n && (c == '.' || c == ' ');
        if must_escape(c) || trailing || (reserved && i == 0) || mpq::name::raw_byte(c).is_some() {
            push_escaped(&mut out, c);
        } else {
            out.push(c);
        }
    }
    out
}

/// Archive name → relative project path (always `/`-separated).
pub fn to_project_path(archive_name: &str) -> String {
    // Separators that would produce empty components are kept literally.
    let chars: Vec<char> = archive_name.chars().collect();
    let mut comps: Vec<String> = vec![String::new()];
    for (i, &c) in chars.iter().enumerate() {
        let empty_side = i == 0 || i + 1 == chars.len() || chars[i - 1] == '\\';
        if c == '\\' && !empty_side {
            comps.push(String::new());
        } else {
            // A `\` kept inside a component is escaped by escape_component.
            comps.last_mut().unwrap().push(c);
        }
    }
    comps
        .iter()
        .map(|c| escape_component(c))
        .collect::<Vec<_>>()
        .join("/")
}

/// A `/`-separated relative path (as project files are named) under `base`, joined one component at a time: the result
/// has the platform's separator throughout (a `/` left inside would be mixed with `\` on Windows). Only plain names are
/// joined: `.`, `..`, a root or a drive (`C:`, a `\` on Windows) are left out, so the result stays under `base`
/// whatever a project file names (project files never hold them).
pub fn join_rel(base: &std::path::Path, rel: &str) -> std::path::PathBuf {
    rel.split('/')
        .flat_map(|part| std::path::Path::new(part).components())
        .filter_map(|c| match c {
            std::path::Component::Normal(name) => Some(name),
            _ => None,
        })
        .fold(base.to_path_buf(), |p, c| p.join(c))
}

/// Relative project path → archive name.
pub fn to_archive_name(project_path: &str) -> String {
    project_path
        .split('/')
        .map(percent_decode)
        .collect::<Vec<_>>()
        .join("\\")
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        // `get` below also stops at the end, so `<=` here would change nothing (cargo-mutants' one survivor).
        if b[i] == b'%' && i + 2 < b.len() {
            // Two hex digits, nothing else: from_str_radix alone takes a sign too ("%+1" isn't an escape; the app's
            // archivepath.ts toArchiveName keeps it as it is).
            let hex = s.get(i + 1..i + 3).filter(|h| h.bytes().all(|c| c.is_ascii_hexdigit()));
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    // Bytes that aren't UTF-8 (a name from an archive in another code page) stay those bytes (`mpq::name`).
    mpq::name::decode_name(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rt(name: &str) -> String {
        let p = to_project_path(name);
        assert_eq!(to_archive_name(&p), name, "via {p}");
        p
    }

    #[test]
    fn plain() {
        assert_eq!(rt("war3map.j"), "war3map.j");
        assert_eq!(rt("war3mapImported\\a b.mdx"), "war3mapImported/a b.mdx");
    }

    #[test]
    fn awkward() {
        assert_eq!(rt("con.txt"), "%63on.txt");
        assert_eq!(rt("a:b?.txt"), "a%3Ab%3F.txt");
        assert_eq!(rt("100%.blp"), "100%25.blp");
        assert_eq!(rt("trailing."), "trailing%2E");
        assert_eq!(rt("a/b"), "a%2Fb");
        rt("\\lead");
        rt("double\\\\sep");
        rt("end\\");
    }

    /// A separator that would leave an empty component stays in its component, escaped: a file
    /// system drops empty components (`a//b` is `a/b`, and `join_rel` skips them), so such a name
    /// would come back without its `\`. A round trip alone doesn't show this: `a//b` turns back
    /// into `a\\b` as text.
    #[test]
    fn no_component_is_ever_empty() {
        assert_eq!(rt("\\lead"), "%5Clead");
        assert_eq!(rt("end\\"), "end%5C");
        assert_eq!(rt("double\\\\sep"), "double/%5Csep");
        assert_eq!(rt("a\\\\\\b"), "a/%5C%5Cb");
        assert_eq!(rt("\\"), "%5C");
        assert_eq!(rt("x\\y\\"), "x/y%5C");
        assert_eq!(rt(""), "");
        for name in ["\\lead", "end\\", "double\\\\sep", "a\\\\\\b", "x\\y\\", "\\\\"] {
            let p = to_project_path(name);
            assert!(!p.split('/').any(str::is_empty), "{name:?} gave {p:?}");
            // Through the file system: the path joined and read back component by component.
            let joined = join_rel(std::path::Path::new("root"), &p);
            let back: Vec<String> = joined.iter().skip(1).map(|c| c.to_string_lossy().into_owned()).collect();
            assert_eq!(to_archive_name(&back.join("/")), name);
        }
    }

    #[test]
    fn percent_decoding_takes_only_two_hex_digits() {
        assert_eq!(to_archive_name("%41%4a"), "AJ");
        // Too short or not hex at the end of a component: kept as typed.
        assert_eq!(to_archive_name("100%"), "100%");
        assert_eq!(to_archive_name("a%4"), "a%4");
        assert_eq!(to_archive_name("a%4/b"), "a%4\\b");
        assert_eq!(to_archive_name("%zz%"), "%zz%");
        // A multi-byte character right after a % isn't cut in half.
        assert_eq!(to_archive_name("%é1"), "%é1");
        // Bytes that aren't UTF-8 together: kept as those bytes (`mpq::name`), never a panic.
        assert_eq!(mpq::name::name_bytes(&to_archive_name("%FF")).as_ref(), b"\xFF");
    }

    /// A name read from an archive in another code page (CP949 "효과", CP1251 "Тест") is written as `%XX` of its
    /// bytes: ASCII on disk, valid on every file system, and the same bytes again when packed.
    #[test]
    fn code_page_names_are_escaped_as_their_bytes() {
        let cp949 = mpq::name::decode_name(b"war3mapImported\\\xC8\xBF\xB0\xFA.mdx");
        assert_eq!(rt(&cp949), "war3mapImported/%C8%BF%B0%FA.mdx");
        let cp1251 = mpq::name::decode_name(b"\xD2\xE5\xF1\xF2\\a.blp");
        assert_eq!(rt(&cp1251), "%D2%E5%F1%F2/a.blp");
        // GBK's trail byte may be 0x5C, the separator: still the same bytes back.
        let gbk = mpq::name::decode_name(b"\x95\\x.tga");
        assert_eq!(mpq::name::name_bytes(&to_archive_name(&rt(&gbk))).as_ref(), b"\x95\\x.tga");
        // A real private-use character keeps its UTF-8.
        let real = mpq::name::decode_name("\u{F780}.blp".as_bytes());
        assert_eq!(rt(&real), "%EF%9E%80.blp");
    }

    #[test]
    fn device_names_whole_stem_any_case() {
        for d in ["CON", "prn", "Aux", "nul", "COM1", "com9", "LPT1", "lpt9"] {
            assert!(is_device_name(d), "{d}");
            assert!(is_device_name_or_zero(d), "{d}");
        }
        for plain in ["", "CONS", "CO", "COM", "COM10", "COM0", "LPT0", "LPTX", "con.txt", "x"] {
            assert!(!is_device_name(plain), "{plain}");
        }
        assert!(is_device_name_or_zero("com0") && is_device_name_or_zero("LPT0"));
        assert!(!is_device_name_or_zero("com10") && !is_device_name_or_zero("lpta"));
    }

    #[test]
    fn reserved_names_are_escaped_whatever_their_case_or_extension() {
        assert_eq!(rt("LPT9"), "%4CPT9");
        assert_eq!(rt("aux.tar.gz"), "%61ux.tar.gz");
        assert_eq!(rt("Nul"), "%4Eul");
        // Only the whole stem: these are ordinary names.
        assert_eq!(rt("console.txt"), "console.txt");
        assert_eq!(rt("COM10"), "COM10");
        assert_eq!(rt("x.con"), "x.con");
        // A control character, a trailing space, and a non-ASCII character escaped by its UTF-8 bytes.
        assert_eq!(rt("a\tb "), "a%09b%20");
        assert_eq!(rt("é."), "é%2E");
    }

    #[test]
    fn join_rel_uses_one_separator_and_skips_empty_parts() {
        let base = std::path::Path::new("base");
        assert_eq!(join_rel(base, "a/b/c.txt"), base.join("a").join("b").join("c.txt"));
        assert_eq!(join_rel(base, "/a//b/"), base.join("a").join("b"));
        assert_eq!(join_rel(base, ""), base.to_path_buf());
        // Nothing climbs out or starts over at a root or drive.
        assert_eq!(join_rel(base, "../a/./../b"), base.join("a").join("b"));
        assert_eq!(join_rel(base, "a/.."), base.join("a"));
        #[cfg(windows)]
        {
            assert_eq!(join_rel(base, "C:/a"), base.join("a"));
            assert_eq!(join_rel(base, "a/\\b"), base.join("a").join("b"));
            assert_eq!(join_rel(base, "a/..\\..\\b"), base.join("a").join("b"));
        }
        #[cfg(not(windows))]
        assert_eq!(join_rel(base, "a\\..\\b"), base.join("a\\..\\b"), "on Linux a backslash is part of a name");
    }

    /// The pairs the app's TypeScript side checks too (`app/src/lib/formats/archivepath.test.ts`):
    /// both sides name every file the same way, a U+FEFF at the start of a name included.
    #[test]
    fn the_names_the_app_uses() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/archive-names.json");
        let fixture: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let pairs = |key: &str| -> Vec<(String, String)> {
            fixture[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| (c["path"].as_str().unwrap().to_string(), c["archive"].as_str().unwrap().to_string()))
                .collect()
        };
        let both = pairs("roundTrip");
        // Control: the cases this is about are there.
        assert!(both.iter().filter(|(p, _)| p.contains('\u{feff}')).count() >= 4);
        for (path, archive) in &both {
            assert_eq!(&to_archive_name(path), archive, "{path:?}");
            assert_eq!(&to_project_path(archive), path, "{archive:?}");
        }
        let one_way = pairs("toArchive");
        assert!(one_way.len() >= 2);
        for (path, archive) in &one_way {
            assert_eq!(&to_archive_name(path), archive, "{path:?}");
        }
    }
}
