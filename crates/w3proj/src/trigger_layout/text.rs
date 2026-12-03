//! Texts, the `// @w3proj` frontmatter, file name slugs.

use super::*;

// ---------------------------------------------------------------- texts and frontmatter

/// A text (`crate::lossless`) as a file's bytes: UTF-8, a zero byte as U+10FF00.
pub(super) fn text_file(text: &str) -> Vec<u8> {
    text.replace('\0', ZERO).into_bytes()
}

/// A file's bytes as a text: UTF-8 as it is (U+10FF00 + b is byte b); a file that isn't UTF-8 (saved in a code page)
/// goes into the map byte for byte.
pub(crate) fn file_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => crate::lossless::decode(bytes),
    }
}

pub(super) fn marker(lua: bool) -> &'static str {
    if lua {
        "-- @w3proj"
    } else {
        "// @w3proj"
    }
}

/// A script file's frontmatter (None: it has none) and its text.
pub type Split = (Option<Map<String, Value>>, Vec<u8>);

/// A script file: the text's BOM (if it has one), the frontmatter line with the text's own line ending (LF when it
/// has none), then the text as it is.
pub fn with_frontmatter(meta: &Map<String, Value>, body: &[u8], lua: bool) -> Vec<u8> {
    let (bom, rest) = match body.strip_prefix(&BOM[..]) {
        Some(rest) => (&BOM[..], rest),
        None => (&[][..], body),
    };
    let eol: &[u8] = match rest.iter().position(|&c| c == b'\n') {
        Some(i) if i > 0 && rest[i - 1] == b'\r' => b"\r\n",
        _ => b"\n",
    };
    let mut out = bom.to_vec();
    out.extend_from_slice(marker(lua).as_bytes());
    out.push(b' ');
    out.extend_from_slice(Value::Object(meta.clone()).to_string().as_bytes());
    out.extend_from_slice(eol);
    out.extend_from_slice(rest);
    out
}

/// A script file's frontmatter and text: exactly the first line (after a BOM) goes, the BOM stays in front of the
/// text; everything else passes as it is. No frontmatter: the whole file is the text. Err: why the first line, which
/// looks like frontmatter, can't be read (it is on line 1).
pub fn split_frontmatter(file: &[u8], lua: bool) -> std::result::Result<Split, String> {
    let (bom, rest) = match file.strip_prefix(&BOM[..]) {
        Some(rest) => (&BOM[..], rest),
        None => (&[][..], file),
    };
    let end = rest.iter().position(|&c| c == b'\n');
    let line = &rest[..end.unwrap_or(rest.len())];
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let starts = |m: &str| line.strip_prefix(m.as_bytes()).filter(|after| after.is_empty() || matches!(after[0], b' ' | b'\t' | b'{'));
    let Some(json) = starts(marker(lua)) else {
        if starts(marker(!lua)).is_some() {
            return Err(format!("the frontmatter starts with {}, a {} file's needs {}", marker(!lua), if lua { "Lua" } else { "JASS" }, marker(lua)));
        }
        return Ok((None, file.to_vec()));
    };
    let json = std::str::from_utf8(json).map_err(|_| "the frontmatter isn't UTF-8".to_string())?;
    let meta = match serde_json::from_str::<Value>(json.trim()) {
        Ok(Value::Object(m)) => m,
        Ok(_) => return Err("the frontmatter isn't a JSON object".into()),
        Err(e) => return Err(format!("malformed frontmatter ({e})")),
    };
    let mut body = bom.to_vec();
    if let Some(e) = end {
        body.extend_from_slice(&rest[e + 1..]);
    }
    Ok((Some(meta), body))
}

/// Whether a text defines `InitTrig_<name>` (`function InitTrig_X takes …` in JASS, `function InitTrig_X(` in Lua).
pub(crate) fn defines_init_trig(text: &str, name: &str) -> bool {
    let want = format!("InitTrig_{name}");
    let mut rest = text;
    while let Some(i) = rest.find("function") {
        let before_ok = rest[..i].chars().next_back().is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
        let after = &rest[i + "function".len()..];
        let trimmed = after.trim_start_matches([' ', '\t']);
        if before_ok && trimmed.len() < after.len() {
            if let Some(tail) = trimmed.strip_prefix(want.as_str()) {
                if tail.starts_with([' ', '\t', '(']) {
                    return true;
                }
            }
        }
        rest = after;
    }
    false
}

// ---------------------------------------------------------------- slugs

pub(super) const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6",
    "LPT7", "LPT8", "LPT9",
];

/// A display name as a file or folder name's stem, the same on every system: characters Windows or Linux refuse,
/// spaces, a leading `$` (order.txt's variable mark) or `.` (a hidden file) and trailing dots become `_`; a name with
/// no letter or digit gets `fixed` (comment, folder, trigger, script); a Windows device name (with any extension:
/// `CON.foo` is refused too) gets `_` after it, before the first dot; at most 80 characters.
pub fn slug(name: &str, fixed: &str) -> String {
    if !name.chars().any(char::is_alphanumeric) {
        return fixed.to_string();
    }
    let mut s: String = name
        .chars()
        .enumerate()
        .map(|(i, c)| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | ' ' => '_',
            '$' | '.' if i == 0 => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let cut = |s: &mut String| {
        if s.chars().count() > MAX_STEM {
            *s = s.chars().take(MAX_STEM).collect();
        }
        let kept = s.trim_end_matches('.').len();
        let dots = s.len() - kept;
        s.truncate(kept);
        s.extend(std::iter::repeat_n('_', dots));
    };
    cut(&mut s);
    let base = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&base.as_str()) {
        s.insert(base.len(), '_');
        cut(&mut s);
    }
    s
}

/// A file name's stem: without the layout's suffix (`.gui.json`, `.comment.json`, `.j`, `.vjass`, `.lua`; any case).
pub(super) fn stem_of(name: &str) -> &str {
    let l = name.to_ascii_lowercase();
    for suffix in [".gui.json", ".comment.json", ".vjass", ".lua", ".j"] {
        if l.ends_with(suffix) {
            return &name[..name.len() - suffix.len()];
        }
    }
    name
}
