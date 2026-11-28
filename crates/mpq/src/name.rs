//! File names that aren't UTF-8. An MPQ names its files by a hash over the name's bytes, and old maps saved on a
//! Windows with another code page (Korean CP949, Chinese GBK, Russian CP1251, German CP1252) list names in its bytes:
//! `(listfile)` holds "효과.mdx" as CP949, which isn't UTF-8. Such a name is kept in a `String` with each byte >= 0x80
//! as one character of a private-use range (U+F780 + byte - 0x80), and turned back into its
//! bytes wherever it's hashed or written (`crypto::hash_string`, the writer's `(listfile)`, project paths as `%XX`).
//!
//! A real character of that range, in a name read from bytes, is kept as its three UTF-8 bytes the same way, so
//! `name_bytes(decode_name(b)) == b` for all bytes `b`.

use std::borrow::Cow;

const FIRST: u32 = 0xF780;
const LAST: u32 = 0xF7FF;

/// The character that stands for raw byte `b` (`b >= 0x80`).
fn byte_char(b: u8) -> char {
    char::from_u32(FIRST + u32::from(b & 0x7F)).unwrap_or(char::REPLACEMENT_CHARACTER)
}

/// The raw byte `c` stands for, if it's one of the private-use characters.
pub fn raw_byte(c: char) -> Option<u8> {
    let v = c as u32;
    (FIRST..=LAST).contains(&v).then(|| (v - FIRST) as u8 | 0x80)
}

fn push_valid(out: &mut String, s: &str) {
    for c in s.chars() {
        if raw_byte(c).is_some() {
            let mut buf = [0u8; 4];
            out.extend(c.encode_utf8(&mut buf).bytes().map(byte_char));
        } else {
            out.push(c);
        }
    }
}

/// A name's bytes as a `String`: a name that is UTF-8 as it is, any other with each byte >= 0x80 as its private-use
/// character. A whole name, not byte by byte: CP949's "효" (C8 BF) happens to be valid UTF-8 ("ȿ") too, and a name
/// that isn't UTF-8 is in a code page throughout.
pub fn decode_name(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    match std::str::from_utf8(bytes) {
        Ok(s) => push_valid(&mut out, s),
        Err(_) => out.extend(bytes.iter().map(|&b| if b < 0x80 { b as char } else { byte_char(b) })),
    }
    out
}

/// The bytes a name stands for: its UTF-8, with each private-use character as the byte it was read from.
pub fn name_bytes(name: &str) -> Cow<'_, [u8]> {
    if !name.chars().any(|c| raw_byte(c).is_some()) {
        return Cow::Borrowed(name.as_bytes());
    }
    let mut out = Vec::with_capacity(name.len());
    let mut buf = [0u8; 4];
    for c in name.chars() {
        match raw_byte(c) {
            Some(b) => out.push(b),
            None => out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes()),
        }
    }
    Cow::Owned(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rt(bytes: &[u8]) -> String {
        let s = decode_name(bytes);
        assert_eq!(name_bytes(&s).as_ref(), bytes, "via {s:?}");
        s
    }

    #[test]
    fn utf8_stays_as_it_is() {
        assert_eq!(rt(b"war3mapImported\\a.mdx"), "war3mapImported\\a.mdx");
        assert_eq!(rt("Übung\\효과.mdx".as_bytes()), "Übung\\효과.mdx");
        assert!(matches!(name_bytes("war3map.j"), Cow::Borrowed(_)));
    }

    #[test]
    fn code_page_bytes_survive() {
        // CP949 "효과" (C8 BF B0 FA), CP1251 "Тест" (D2 E5 F1 F2), CP1252 "Übung" (DC), GBK with a 0x5C trail byte.
        for b in [&b"war3mapImported\\\xC8\xBF\xB0\xFA.mdx"[..], b"\xD2\xE5\xF1\xF2.blp", b"\xDCbung.mp3", b"\x95\x5C.tga", b"end\xE2\x82"] {
            let s = rt(b);
            // Every byte >= 0x80 is a stand-in, even C8 BF, which alone would be UTF-8.
            assert_eq!(s.chars().filter(|c| raw_byte(*c).is_some()).count(), b.iter().filter(|&&x| x >= 0x80).count(), "{s:?}");
        }
    }

    #[test]
    fn a_real_private_use_character_is_not_taken_for_a_byte() {
        let real = "\u{F780}x.blp";
        let s = rt(real.as_bytes());
        assert_ne!(s, real);
        assert_eq!(name_bytes(&s).as_ref(), real.as_bytes());
    }

    #[test]
    fn every_byte_pair_round_trips() {
        for a in 0..=255u8 {
            for b in 0..=255u8 {
                rt(&[a, b, b'x', a]);
            }
        }
    }
}
