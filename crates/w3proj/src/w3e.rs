//! `war3map.w3e` (terrain) as text: one grid per field, so a git diff shows which rows of
//! which field changed. Same text as `app/src/lib/terrain/w3etext.ts`.
//!
//! ```text
//! W3E version 12
//! tileset L
//! custom-tilesets 1
//! ground Ldrt Ldro Lgrs
//! cliffs CLdi CLgr
//! corners 97 97
//! offset -6272 -6272
//!
//! [height]
//! 0*40 12 16 16 0*55
//! …
//! [layer] all 2
//! ```
//!
//! Every grid has one line per row of corners, from north (top) to south, so it reads like
//! the map. Numbers (`height`, `water`) are separated by spaces, with `value*count` for runs
//! of three or more; the other fields are one character per corner (0–9, a–z, A–Z, `+`, `/`
//! for 0–63). A grid whose corners all hold the same value is written as `[name] all value`.
//!
//! Fields: `height` ground height (stored value − 0x2000, quarter world units), `water`
//! water level (bits 0–13 − 0x2000), `water-bits` (bits 14–15 of the water word: 1 on the lower
//! left corner of each tile past the playable map; 2, bit 15, is set in none of 493 maps and a World Editor save
//! clears it), `texture`, `variation`, `cliff-variation`, `cliff-texture`, `layer`, `flags`
//! (1 ramp, 2 blight, 4 water, 8 boundary), and for version 12 `texture-bits` (bits 10–15
//! of the texture word) when any is set. Bytes after the corners go into `[trailer]` as hex.
//! Tile ids that aren't printable ASCII are written as `hex:XXXXXXXX` (their 4 bytes).

use crate::{Error, Result};

const DIGITS: &[u8; 64] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+/";

fn err(m: impl Into<String>) -> Error {
    Error::Format(format!("war3map.w3e: {}", m.into()))
}

/// One corner as the file stores it (also used by `terrain_layout`).
#[derive(Default, Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Corner {
    pub(crate) height: i16,
    pub(crate) water: u16,
    pub(crate) texture: u8,
    pub(crate) flags: u8,
    pub(crate) texture_bits: u8,
    pub(crate) variation: u8,
    pub(crate) cliff_variation: u8,
    pub(crate) cliff_texture: u8,
    pub(crate) layer: u8,
}

/// The whole file: header, corners (row 0 is the south row), trailer.
#[derive(Clone)]
pub(crate) struct Terrain {
    pub(crate) version: u32,
    pub(crate) tileset: u8,
    pub(crate) custom_tilesets: u32,
    pub(crate) ground: Vec<[u8; 4]>,
    pub(crate) cliffs: Vec<[u8; 4]>,
    pub(crate) width: usize,
    pub(crate) height: usize,
    pub(crate) offset: [f32; 2],
    pub(crate) corners: Vec<Corner>,
    pub(crate) trailer: Vec<u8>,
}

/// Most corners a text grid may describe (also the limit of `terrain_layout`'s canvas).
pub(crate) const MAX_CORNERS: usize = 1 << 24;

pub(crate) fn parse(b: &[u8]) -> Result<Terrain> {
    let u32_at = |o: usize| -> Result<u32> {
        b.get(o..o + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap())).ok_or_else(|| err("truncated"))
    };
    if b.get(0..4) != Some(b"W3E!") {
        return Err(err("missing W3E! header"));
    }
    let version = u32_at(4)?;
    if version != 11 && version != 12 {
        return Err(err(format!("unsupported version {version}")));
    }
    let tileset = *b.get(8).ok_or_else(|| err("truncated"))?;
    let custom_tilesets = u32_at(9)?;
    let mut p = 13;
    let list = |p: &mut usize| -> Result<Vec<[u8; 4]>> {
        let n = u32_at(*p)? as usize;
        *p += 4;
        let s = b.get(*p..*p + n * 4).ok_or_else(|| err("truncated tile list"))?;
        *p += n * 4;
        Ok(s.chunks(4).map(|c| c.try_into().unwrap()).collect())
    };
    let ground = list(&mut p)?;
    let cliffs = list(&mut p)?;
    let width = u32_at(p)? as usize;
    let height = u32_at(p + 4)? as usize;
    let offset = [f32::from_bits(u32_at(p + 8)?), f32::from_bits(u32_at(p + 12)?)];
    p += 16;
    let per = if version == 12 { 8 } else { 7 };
    let n = width.checked_mul(height).ok_or_else(|| err("size overflow"))?;
    let end = n.checked_mul(per).and_then(|size| size.checked_add(p)).ok_or_else(|| err("size overflow"))?;
    let body = b.get(p..end).ok_or_else(|| err(format!("truncated: {width}×{height} corners")))?;
    let corners = body
        .chunks(per)
        .map(|c| {
            let (texture, flags, texture_bits) = if version == 12 {
                let t = u16::from_le_bytes([c[4], c[5]]);
                ((t & 0x3f) as u8, ((t >> 6) & 0xf) as u8, (t >> 10) as u8)
            } else {
                (c[4] & 0xf, c[4] >> 4, 0)
            };
            Corner {
                height: i16::from_le_bytes([c[0], c[1]]),
                water: u16::from_le_bytes([c[2], c[3]]),
                texture,
                flags,
                texture_bits,
                variation: c[per - 2] & 0x1f,
                cliff_variation: c[per - 2] >> 5,
                cliff_texture: c[per - 1] >> 4,
                layer: c[per - 1] & 0xf,
            }
        })
        .collect();
    Ok(Terrain {
        version,
        tileset,
        custom_tilesets,
        ground,
        cliffs,
        width,
        height,
        offset,
        corners,
        trailer: b[p + n * per..].to_vec(),
    })
}

pub(crate) fn write(t: &Terrain) -> Vec<u8> {
    let per = if t.version == 12 { 8 } else { 7 };
    let mut out = Vec::with_capacity(13 + 8 + (t.ground.len() + t.cliffs.len()) * 4 + 16 + t.corners.len() * per);
    out.extend_from_slice(b"W3E!");
    out.extend_from_slice(&t.version.to_le_bytes());
    out.push(t.tileset);
    out.extend_from_slice(&t.custom_tilesets.to_le_bytes());
    for list in [&t.ground, &t.cliffs] {
        out.extend_from_slice(&(list.len() as u32).to_le_bytes());
        list.iter().for_each(|id| out.extend_from_slice(id));
    }
    out.extend_from_slice(&(t.width as u32).to_le_bytes());
    out.extend_from_slice(&(t.height as u32).to_le_bytes());
    out.extend_from_slice(&t.offset[0].to_le_bytes());
    out.extend_from_slice(&t.offset[1].to_le_bytes());
    for c in &t.corners {
        out.extend_from_slice(&c.height.to_le_bytes());
        out.extend_from_slice(&c.water.to_le_bytes());
        if t.version == 12 {
            let w = c.texture as u16 | (c.flags as u16) << 6 | (c.texture_bits as u16) << 10;
            out.extend_from_slice(&w.to_le_bytes());
        } else {
            out.push(c.texture | c.flags << 4);
        }
        out.push(c.variation | c.cliff_variation << 5);
        out.push(c.cliff_texture << 4 | c.layer);
    }
    out.extend_from_slice(&t.trailer);
    out
}

/// Most ground tiles a version 11 file can name (a corner's texture is 4 bits there, 6 in version 12).
pub(crate) const MAX_GROUND_V11: usize = 16;

/// Why `t` can't be written as version `to`, or None. Version 12 holds everything 11 does (the texture word is wider),
/// so 11 to 12 always works; 12 to 11 needs every corner's texture in 4 bits (0–15), no texture bits (bits 10–15 of the
/// version 12 texture word, which 11 has no room for) and at most 16 ground tiles. The same rules as the app's
/// `w3eVersionProblem` (app/src/lib/terrain/w3e.ts).
pub(crate) fn version_problem(t: &Terrain, to: u32) -> Option<String> {
    match to {
        12 => None,
        11 => {
            if t.ground.len() > MAX_GROUND_V11 {
                return Some(format!("it has {} ground tiles and version 11 holds {MAX_GROUND_V11}", t.ground.len()));
            }
            let at = |i: usize| format!("{}, {}", i % t.width.max(1), i / t.width.max(1));
            if let Some(i) = t.corners.iter().position(|c| c.texture > 15) {
                return Some(format!("corner {} has ground tile {} and version 11 names 0 to 15", at(i), t.corners[i].texture));
            }
            if let Some(i) = t.corners.iter().position(|c| c.texture_bits != 0) {
                return Some(format!("corner {} has texture bits {} and version 11 has no room for them", at(i), t.corners[i].texture_bits));
            }
            None
        }
        _ => Some(format!("there is no version {to} (11 or 12)")),
    }
}

/// The file `bytes` as version `to` (the corners as they are, only their layout changes); the same bytes when it is
/// that version already. Refused with the reason when `to` can't hold the terrain (`version_problem`).
pub fn with_version(bytes: &[u8], to: u32) -> Result<Vec<u8>> {
    let mut t = parse(bytes)?;
    if let Some(why) = version_problem(&t, to) {
        return Err(err(format!("can't be version {to}: {why}")));
    }
    t.version = to;
    Ok(write(&t))
}

/// A grid field: how it's read from and written to a corner, and whether it's a number grid.
struct Field {
    name: &'static str,
    numbers: bool,
    /// Largest value of a character grid.
    max: u8,
    get: fn(&Corner) -> i32,
    set: fn(&mut Corner, i32),
}

const FIELDS: &[Field] = &[
    Field { name: "height", numbers: true, max: 0, get: |c| c.height as i32 - 0x2000, set: |c, v| c.height = (v + 0x2000) as i16 },
    Field { name: "water", numbers: true, max: 0, get: |c| (c.water & 0x3fff) as i32 - 0x2000, set: |c, v| c.water = c.water & 0xc000 | (v + 0x2000) as u16 },
    Field { name: "water-bits", numbers: false, max: 3, get: |c| (c.water >> 14) as i32, set: |c, v| c.water = c.water & 0x3fff | (v as u16) << 14 },
    Field { name: "texture", numbers: false, max: 63, get: |c| c.texture as i32, set: |c, v| c.texture = v as u8 },
    Field { name: "variation", numbers: false, max: 31, get: |c| c.variation as i32, set: |c, v| c.variation = v as u8 },
    Field { name: "cliff-variation", numbers: false, max: 7, get: |c| c.cliff_variation as i32, set: |c, v| c.cliff_variation = v as u8 },
    Field { name: "cliff-texture", numbers: false, max: 15, get: |c| c.cliff_texture as i32, set: |c, v| c.cliff_texture = v as u8 },
    Field { name: "layer", numbers: false, max: 15, get: |c| c.layer as i32, set: |c, v| c.layer = v as u8 },
    Field { name: "flags", numbers: false, max: 15, get: |c| c.flags as i32, set: |c, v| c.flags = v as u8 },
    Field { name: "texture-bits", numbers: false, max: 63, get: |c| c.texture_bits as i32, set: |c, v| c.texture_bits = v as u8 },
];

/// Number ranges of the number grids (stored value minus the 0x2000 offset).
fn number_range(name: &str) -> (i32, i32) {
    if name == "height" {
        (-0x8000 - 0x2000, 0x7fff - 0x2000)
    } else {
        (-0x2000, 0x3fff - 0x2000)
    }
}

/// Unprintable ids (e.g. four zero bytes in (10)DustwallowKeys) as `hex:XXXXXXXX`: always 12
/// characters, so never mistaken for a 4-character id.
pub(crate) fn id_text(id: &[u8; 4]) -> Result<String> {
    if id.iter().all(|c| c.is_ascii_graphic()) {
        Ok(String::from_utf8(id.to_vec()).unwrap())
    } else {
        Ok(format!("hex:{}", id.iter().map(|b| format!("{b:02x}")).collect::<String>()))
    }
}

/// A whole number written as ASCII digits only, as app/src/lib/terrain/w3etext.ts reads one: `str::parse` alone also
/// takes a `+`, which the app refuses.
fn whole<T: std::str::FromStr>(s: &str) -> Option<T> {
    if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

/// Two hex digits as a byte (`from_str_radix` alone takes a sign too).
fn hex_byte(s: &str) -> Option<u8> {
    if s.len() != 2 || !s.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    u8::from_str_radix(s, 16).ok()
}

pub(crate) fn id_parse(id: &str) -> Result<[u8; 4]> {
    // Four ASCII characters (the app's w3etext.ts reads no others): a character of two bytes and two of one aren't an id.
    if let (true, Ok(b)) = (id.is_ascii(), id.as_bytes().try_into()) {
        return Ok(b);
    }
    let bad = || err(format!("tile id \"{id}\" isn't 4 characters or hex:XXXXXXXX"));
    // ASCII only: a multi-byte character would put the two-digit slices below inside it.
    let hex = id.strip_prefix("hex:").filter(|h| h.len() == 8 && h.is_ascii()).ok_or_else(bad)?;
    let mut out = [0u8; 4];
    for (i, b) in out.iter_mut().enumerate() {
        *b = hex_byte(&hex[i * 2..i * 2 + 2]).ok_or_else(bad)?;
    }
    Ok(out)
}

/// Offsets are written as integers when they are whole numbers, otherwise as their bits.
pub(crate) fn float_text(v: f32) -> String {
    if v.fract() == 0.0 && v.abs() < 1e7 && !(v == 0.0 && v.is_sign_negative()) {
        format!("{}", v as i64)
    } else {
        format!("bits:{:08x}", v.to_bits())
    }
}

pub(crate) fn parse_float(s: &str) -> Result<f32> {
    match s.strip_prefix("bits:") {
        // 1 to 8 hex digits, as the text writes them and the app reads them.
        Some(h) if (1..=8).contains(&h.len()) && h.bytes().all(|c| c.is_ascii_hexdigit()) => {
            u32::from_str_radix(h, 16).map(f32::from_bits).map_err(|_| err(format!("bad offset {s}")))
        }
        Some(_) => Err(err(format!("bad offset {s}"))),
        // A whole number a double holds exactly (up to 2^53 - 1, as the app's w3etext.ts takes it), rounded to a float once.
        None => s.parse::<i64>().ok().filter(|v| v.unsigned_abs() < 1 << 53).map(|v| v as f32).ok_or_else(|| err(format!("bad offset {s}"))),
    }
}

pub fn to_text(bytes: &[u8]) -> Result<Vec<u8>> {
    terrain_text(&parse(bytes)?)
}

/// The text of a whole terrain (`to_text` of its bytes).
pub(crate) fn terrain_text(t: &Terrain) -> Result<Vec<u8>> {
    if !t.tileset.is_ascii_graphic() {
        return Err(err("tileset isn't a printable character"));
    }
    let ids = |l: &[[u8; 4]]| l.iter().map(id_text).collect::<Result<Vec<_>>>().map(|v| v.join(" "));
    let mut s = format!(
        "W3E version {}\ntileset {}\ncustom-tilesets {}\nground {}\ncliffs {}\ncorners {} {}\noffset {} {}\n",
        t.version,
        t.tileset as char,
        t.custom_tilesets,
        ids(&t.ground)?,
        ids(&t.cliffs)?,
        t.width,
        t.height,
        float_text(t.offset[0]),
        float_text(t.offset[1]),
    );
    write_grids(&mut s, &t.corners, t.width, t.version);
    if !t.trailer.is_empty() {
        s.push_str("\n[trailer]\n");
        s.extend(t.trailer.iter().map(|b| format!("{b:02x}")));
        s.push('\n');
    }
    Ok(s.into_bytes())
}

/// The grid sections of `corners` (`width` per row, row 0 the south one), each after a blank line.
/// `[texture-bits]` only for version 12, and only when a corner has some.
pub(crate) fn write_grids(s: &mut String, corners: &[Corner], width: usize, version: u32) {
    for f in FIELDS {
        let values: Vec<i32> = corners.iter().map(f.get).collect();
        if f.name == "texture-bits" && (version != 12 || values.iter().all(|&v| v == 0)) {
            continue;
        }
        s.push('\n');
        // No corners (a width or height of 0): `all 0`, as rows the height asks for would be blank lines, which a reader
        // skips.
        if values.iter().all(|&x| Some(&x) == values.first()) {
            let first = values.first().copied().unwrap_or(0);
            let v = if f.numbers { first.to_string() } else { (DIGITS[first as usize] as char).to_string() };
            s.push_str(&format!("[{}] all {v}\n", f.name));
            continue;
        }
        s.push_str(&format!("[{}]\n", f.name));
        for row in values.chunks(width.max(1)).rev() {
            if f.numbers {
                let mut tokens = Vec::new();
                let mut i = 0;
                while i < row.len() {
                    let run = row[i..].iter().take_while(|&&v| v == row[i]).count();
                    if run >= 3 {
                        tokens.push(format!("{}*{run}", row[i]));
                    } else {
                        tokens.extend(std::iter::repeat_n(row[i].to_string(), run));
                    }
                    i += run;
                }
                s.push_str(&tokens.join(" "));
            } else {
                s.extend(row.iter().map(|&v| DIGITS[v as usize] as char));
            }
            s.push('\n');
        }
    }
}

fn digit(what: &str, c: char, max: u8) -> Result<i32> {
    match DIGITS.iter().position(|&d| d as char == c) {
        Some(v) if v <= max as usize => Ok(v as i32),
        _ => Err(fail(what, format!("'{c}' isn't a value from 0 to {max}"))),
    }
}

fn fail(what: &str, m: impl Into<String>) -> Error {
    Error::Format(format!("{what}: {}", m.into()))
}

/// The lines of a grid text that count: `\r` cut off, blank lines and `#` comments left out.
pub(crate) fn text_lines(text: &str) -> std::iter::Peekable<impl Iterator<Item = &str>> {
    text.lines().map(|l| l.trim_end_matches('\r')).filter(|l| !l.trim().is_empty() && !l.starts_with('#')).peekable()
}

/// Names of the per-corner fields, as the grid sections and `terrain_layout`'s `defaultCorner` call them
/// (section name, JSON name).
pub(crate) const FIELD_NAMES: &[(&str, &str)] = &[
    ("height", "height"),
    ("water", "water"),
    ("water-bits", "waterBits"),
    ("texture", "texture"),
    ("texture-bits", "textureBits"),
    ("variation", "variation"),
    ("cliff-variation", "cliffVariation"),
    ("cliff-texture", "cliffTexture"),
    ("layer", "layer"),
    ("flags", "flags"),
];

/// A field of a corner as its grid section writes it (`height` and `water` without their 0x2000 offset).
pub(crate) fn field_get(c: &Corner, section: &str) -> Option<i32> {
    FIELDS.iter().find(|f| f.name == section).map(|f| (f.get)(c))
}

/// Sets a field as its grid section reads it; a value out of its range is an error (the message names it).
pub(crate) fn field_set(c: &mut Corner, section: &str, v: i64) -> std::result::Result<(), String> {
    let f = FIELDS.iter().find(|f| f.name == section).ok_or_else(|| format!("unknown field {section}"))?;
    let (lo, hi) = if f.numbers { number_range(f.name) } else { (0, f.max as i32) };
    if v < lo as i64 || v > hi as i64 {
        return Err(format!("{v} isn't a value from {lo} to {hi}"));
    }
    (f.set)(c, v as i32);
    Ok(())
}

pub fn from_text(bytes: &[u8]) -> Result<Vec<u8>> {
    Ok(write(&terrain_from_text(bytes)?))
}

/// The header's keys, as `terrain_text` writes them.
const HEADER_KEYS: [&str; 7] = ["W3E", "tileset", "custom-tilesets", "ground", "cliffs", "corners", "offset"];

/// A whole terrain from its text (`from_text` without the bytes).
pub(crate) fn terrain_from_text(bytes: &[u8]) -> Result<Terrain> {
    let text = std::str::from_utf8(bytes).map_err(|_| err("not UTF-8"))?;
    // A merge left unresolved would read as one side of it (or fail on a marker line somewhere): named instead.
    if crate::object_layout::has_conflict_markers(bytes) {
        return Err(Error::Format("war3map.w3e.txt has merge conflict markers: resolve the conflict first".into()));
    }
    // Header keys (those `terrain_text` writes, each once), then sections; blank lines and `#` comments anywhere.
    let mut lines = text_lines(text);
    let mut head = std::collections::HashMap::new();
    while let Some(l) = lines.next_if(|l| !l.starts_with('[')) {
        let (k, v) = l.split_once(' ').unwrap_or((l, ""));
        if !HEADER_KEYS.contains(&k) {
            return Err(err(format!("unknown header line \"{l}\" (the header has {})", HEADER_KEYS.join(", "))));
        }
        if head.insert(k.to_string(), v.trim().to_string()).is_some() {
            return Err(err(format!("\"{k}\" appears twice in the header")));
        }
    }
    let key = |k: &str| head.get(k).map(String::as_str).ok_or_else(|| err(format!("missing \"{k}\"")));
    let version = key("W3E")?.strip_prefix("version ").and_then(whole::<u32>).ok_or_else(|| err("bad \"W3E version\" line"))?;
    if version != 11 && version != 12 {
        return Err(err(format!("unsupported version {version}")));
    }
    let tileset = match key("tileset")?.as_bytes() {
        [c] => *c,
        _ => return Err(err("tileset must be one character")),
    };
    let custom_tilesets = whole(key("custom-tilesets")?).ok_or_else(|| err("bad custom-tilesets"))?;
    let ids = |k: &str| -> Result<Vec<[u8; 4]>> {
        key(k)?
            .split_whitespace()
            .map(id_parse)
            .collect()
    };
    let (ground, cliffs) = (ids("ground")?, ids("cliffs")?);
    let nums: Vec<&str> = key("corners")?.split_whitespace().collect();
    let [w, h] = nums[..] else { return Err(err("\"corners\" needs width and height")) };
    // 32 bits each, as the file stores them (a wider one would be written cut).
    let width = whole::<u32>(w).ok_or_else(|| err("bad width"))? as usize;
    let height = whole::<u32>(h).ok_or_else(|| err("bad height"))? as usize;
    let off: Vec<&str> = key("offset")?.split_whitespace().collect();
    let [ox, oy] = off[..] else { return Err(err("\"offset\" needs x and y")) };
    let offset = [parse_float(ox)?, parse_float(oy)?];

    let (corners, trailer) = read_grids("war3map.w3e", &mut lines, width, height, version, true)?;
    Ok(Terrain { version, tileset, custom_tilesets, ground, cliffs, width, height, offset, corners, trailer })
}

/// Reads the grid sections (all that's left of `lines`) of a `width` × `height` grid: corners (row 0
/// the south one) and, where `trailer_allowed`, the `[trailer]` bytes. Errors start with `what`.
pub(crate) fn read_grids<'a>(
    what: &str,
    lines: &mut std::iter::Peekable<impl Iterator<Item = &'a str>>,
    width: usize,
    height: usize,
    version: u32,
    trailer_allowed: bool,
) -> Result<(Vec<Corner>, Vec<u8>)> {
    let err = |m: String| fail(what, m);
    let n = width.checked_mul(height).filter(|&n| n <= MAX_CORNERS).ok_or_else(|| err("map too large".into()))?;
    let mut corners = vec![Corner::default(); n];
    let mut seen = std::collections::HashSet::new();
    let mut trailer = Vec::new();
    while let Some(l) = lines.next() {
        let (name, rest) = l
            .strip_prefix('[')
            .and_then(|s| s.split_once(']'))
            .ok_or_else(|| err(format!("expected a [section], found \"{l}\"")))?;
        if !seen.insert(name.to_string()) {
            return Err(err(format!("[{name}] appears twice")));
        }
        if name == "trailer" && trailer_allowed {
            let hex: String = lines.next_if(|l| !l.starts_with('[')).unwrap_or("").chars().filter(|c| !c.is_whitespace()).collect();
            trailer = (0..hex.len())
                .step_by(2)
                .map(|i| hex.get(i..i + 2).and_then(hex_byte).ok_or_else(|| err("bad trailer hex".into())))
                .collect::<Result<_>>()?;
            continue;
        }
        let f = FIELDS.iter().find(|f| f.name == name).ok_or_else(|| err(format!("unknown section [{name}]")))?;
        let value = |s: &str| -> Result<i32> {
            if f.numbers {
                let (lo, hi) = number_range(f.name);
                s.parse::<i32>().ok().filter(|v| (lo..=hi).contains(v)).ok_or_else(|| err(format!("[{name}]: bad value \"{s}\"")))
            } else {
                let mut cs = s.chars();
                match (cs.next(), cs.next()) {
                    (Some(c), None) => digit(what, c, f.max),
                    _ => Err(err(format!("[{name}]: bad value \"{s}\""))),
                }
            }
        };
        if let Some(all) = rest.trim().strip_prefix("all ") {
            let v = value(all.trim())?;
            corners.iter_mut().for_each(|c| (f.set)(c, v));
            continue;
        }
        for y in (0..height).rev() {
            let row = lines.next_if(|l| !l.starts_with('[')).ok_or_else(|| err(format!("[{name}] has fewer than {height} rows")))?;
            let mut values = Vec::with_capacity(width);
            if f.numbers {
                for tok in row.split_whitespace() {
                    let (v, count) = match tok.split_once('*') {
                        Some((v, c)) => (v, whole::<usize>(c).filter(|&c| c >= 1 && c <= width).ok_or_else(|| err(format!("[{name}]: bad run \"{tok}\"")))?),
                        None => (tok, 1),
                    };
                    let v = value(v)?;
                    // Checked as it grows: runs of a full row each in one long line would otherwise
                    // fill the memory before the row's length is looked at.
                    if values.len() + count > width {
                        return Err(err(format!("[{name}] row {} has more than {width} values", height - y)));
                    }
                    values.extend(std::iter::repeat_n(v, count));
                }
            } else {
                for c in row.trim().chars() {
                    values.push(digit(what, c, f.max)?);
                }
            }
            if values.len() != width {
                return Err(err(format!("[{name}] row {} has {} values, expected {width}", height - y, values.len())));
            }
            for (x, v) in values.into_iter().enumerate() {
                (f.set)(&mut corners[y * width + x], v);
            }
        }
    }
    for f in FIELDS {
        if !seen.contains(f.name) && f.name != "texture-bits" {
            return Err(err(format!("missing [{}]", f.name)));
        }
    }
    if version == 11 && seen.contains("texture-bits") {
        return Err(err("[texture-bits] needs version 12".into()));
    }
    if version == 11 && corners.iter().any(|c| c.texture > 15) {
        return Err(err("version 11 holds textures 0–15 only".into()));
    }
    Ok((corners, trailer))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(version: u32, trailer: &[u8]) -> Vec<u8> {
        let (width, height) = (5, 3);
        let corners = (0..width * height)
            .map(|i| Corner {
                height: 0x2000 + if i % 7 == 0 { -12 } else { 0 },
                water: 0x2000 + 100 + if i == 3 { 0x4000 } else { 0 },
                texture: (i % 3) as u8,
                flags: if i == 4 { 5 } else { 0 },
                texture_bits: 0,
                variation: (i * 5 % 32) as u8,
                cliff_variation: 0,
                cliff_texture: 15,
                layer: 2,
            })
            .collect();
        write(&Terrain {
            version,
            tileset: b'L',
            custom_tilesets: 1,
            ground: vec![*b"Ldrt", *b"Lgrs", *b"Lrok"],
            cliffs: vec![*b"CLdi"],
            width,
            height,
            offset: [-320.0, 0.5],
            corners,
            trailer: trailer.to_vec(),
        })
    }

    #[test]
    fn round_trips() {
        for b in [sample(12, &[]), sample(11, &[]), sample(12, &[1, 2, 0xff])] {
            let t = to_text(&b).unwrap();
            assert_eq!(from_text(&t).unwrap(), b, "{}", String::from_utf8_lossy(&t));
            let crlf = String::from_utf8(t).unwrap().replace('\n', "\r\n");
            assert_eq!(from_text(crlf.as_bytes()).unwrap(), b);
        }
    }

    #[test]
    fn unprintable_tile_ids_as_hex() {
        let mut b = sample(12, &[]);
        b[13 + 4 + 4..13 + 4 + 8].copy_from_slice(&[0, 0, 0, 0]);
        let t = String::from_utf8(to_text(&b).unwrap()).unwrap();
        assert!(t.contains("ground Ldrt hex:00000000 Lrok\n"), "{t}");
        assert_eq!(from_text(t.as_bytes()).unwrap(), b);
        assert!(from_text(t.replace("hex:00000000", "hex:0000000g").as_bytes()).is_err());
    }

    #[test]
    fn readable() {
        let t = String::from_utf8(to_text(&sample(12, &[])).unwrap()).unwrap();
        assert_eq!(
            t,
            "W3E version 12\ntileset L\ncustom-tilesets 1\nground Ldrt Lgrs Lrok\ncliffs CLdi\ncorners 5 3\noffset -320 bits:3f000000\n\
             \n[height]\n0*4 -12\n0 0 -12 0 0\n-12 0*4\n\
             \n[water] all 100\n\
             \n[water-bits]\n00000\n00000\n00010\n\
             \n[texture]\n12012\n20120\n01201\n\
             \n[variation]\nins16\npu38d\n05afk\n\
             \n[cliff-variation] all 0\n\
             \n[cliff-texture] all f\n\
             \n[layer] all 2\n\
             \n[flags]\n00000\n00000\n00005\n"
        );
    }

    /// The game draws a cliff list of three (openpoints example map 29: CLdi CLgr CAdi, corners on 2); lists run to
    /// 17 in real maps (TurtleRock v2.0). Every length and the numbers 0 to 15 come back byte for byte.
    #[test]
    fn longer_cliff_lists_round_trip() {
        let ids: Vec<[u8; 4]> = [b"CLdi", b"CLgr", b"CAdi", b"CLno", b"CFdi", b"CFgr", b"CWsn", b"CWgr", b"CBde", b"CBgr", b"CNdi", b"CNsn", b"CAgr", b"CYdi", b"CCgr", b"CCdi", b"CYsq"]
            .iter()
            .map(|s| **s)
            .collect();
        for n in [0, 2, 3, 15, 17] {
            let mut t = parse(&sample(12, &[])).unwrap();
            t.cliffs = ids[..n].to_vec();
            for (i, c) in t.corners.iter_mut().enumerate() {
                c.cliff_texture = (i % 16) as u8;
            }
            let b = write(&t);
            let text = String::from_utf8(to_text(&b).unwrap()).unwrap();
            let names: Vec<String> = ids[..n].iter().map(|s| String::from_utf8_lossy(s).into_owned()).collect();
            assert!(text.contains(&format!("\ncliffs {}\n", names.join(" "))), "{text}");
            assert_eq!(from_text(text.as_bytes()).unwrap(), b, "{n} cliff types");
            assert_eq!(parse(&b).unwrap().corners[2].cliff_texture, 2);
        }
    }

    /// 11 to 12 and back gives the same bytes (and so does 12 to 11 to 12 where 11 holds the corners); only the corner
    /// layout changes: 7 bytes each in 11, 8 in 12.
    #[test]
    fn version_round_trips() {
        let (v11, v12) = (sample(11, &[7]), sample(12, &[7]));
        assert_eq!(with_version(&v11, 12).unwrap(), v12);
        assert_eq!(with_version(&v12, 11).unwrap(), v11);
        assert_eq!(with_version(&with_version(&v11, 12).unwrap(), 11).unwrap(), v11);
        assert_eq!(with_version(&v12, 12).unwrap(), v12, "the same version: the same bytes");
        assert_eq!(v12.len() - v11.len(), 5 * 3, "one byte more per corner");
        let (a, b) = (parse(&v11).unwrap(), parse(&with_version(&v11, 12).unwrap()).unwrap());
        assert!(a.corners == b.corners && a.ground == b.ground && a.trailer == b.trailer);
    }

    /// 12 to 11 is refused, naming why, where 11 can't hold the map: a texture past 15, texture bits, more than 16
    /// ground tiles. 13 isn't a version.
    #[test]
    fn version_11_refuses_what_it_cant_hold() {
        let base = parse(&sample(12, &[])).unwrap();
        let refused = |t: &Terrain, what: &str| {
            let e = with_version(&write(t), 11).unwrap_err().to_string();
            assert!(e.contains(what), "{e}");
        };
        let mut t = base.clone();
        t.corners[6].texture = 16;
        refused(&t, "corner 1, 1 has ground tile 16");
        let mut t = base.clone();
        t.corners[2].texture_bits = 1;
        refused(&t, "corner 2, 0 has texture bits 1");
        let mut t = base.clone();
        t.ground = vec![*b"Ldrt"; 17];
        refused(&t, "17 ground tiles");
        // Control: 16 tiles and texture 15 fit.
        let mut t = base.clone();
        t.ground = vec![*b"Ldrt"; 16];
        t.corners[6].texture = 15;
        assert_eq!(parse(&with_version(&write(&t), 11).unwrap()).unwrap().corners[6].texture, 15);
        assert!(with_version(&write(&base), 13).is_err());
    }

    #[test]
    fn a_size_too_large_to_multiply_is_an_error() {
        let mut b = sample(12, &[]);
        let at = b.len() - 3 * 5 * 8 - 16;
        b[at..at + 8].copy_from_slice(&[0, 0, 0, 0x40, 0, 0, 0, 0x40]);
        assert!(to_text(&b).is_err());
    }

    #[test]
    fn rejects_bad_text() {
        let t = String::from_utf8(to_text(&sample(12, &[])).unwrap()).unwrap();
        assert!(from_text(t.replace("20120\n01201", "2012\n01201").as_bytes()).is_err());
        assert!(from_text(t.replace("[layer] all 2", "[layer] all g").as_bytes()).is_err());
        assert!(from_text(t.replace("\n[flags]", "\n[flag]").as_bytes()).is_err());
    }

    /// The header takes the keys the writer writes, each once: a misspelt or doubled key (two sides of a merge, the
    /// later one winning) is refused, and so is a file with Git's conflict markers.
    #[test]
    fn header_takes_its_keys_once_and_no_conflict_markers() {
        let t = String::from_utf8(to_text(&sample(12, &[])).unwrap()).unwrap();
        assert!(from_text(t.as_bytes()).is_ok());
        let refused = |text: String, want: &str| {
            let e = from_text(text.as_bytes()).unwrap_err().to_string();
            assert!(e.contains(want), "{want}: {e}");
        };
        refused(t.replace("corners 5 3\n", "corners 5 3\ncorner 5 3\n"), "war3map.w3e: unknown header line \"corner 5 3\"");
        refused(t.replace("offset ", "note hi\noffset "), "unknown header line \"note hi\"");
        refused(t.replace("tileset L\n", "tileset L\ntileset A\n"), "war3map.w3e: \"tileset\" appears twice in the header");
        refused(
            t.replace("tileset L\n", "<<<<<<< HEAD\ntileset L\n=======\ntileset A\n>>>>>>> theirs\n"),
            "war3map.w3e.txt has merge conflict markers: resolve the conflict first",
        );
        refused(t.replace("[layer] all 2\n", "<<<<<<< ours\n[layer] all 2\n=======\n[layer] all 1\n>>>>>>> theirs\n"), "merge conflict markers");
    }

    /// A width of 0 with rows (or rows of 0) has no corners: its grids are written `all`, which reads back, not as
    /// sections without the rows the height asks for.
    #[test]
    fn a_terrain_without_corners_round_trips() {
        for (width, height) in [(0, 3), (4, 0), (0, 0)] {
            let mut t = parse(&sample(12, &[])).unwrap();
            (t.width, t.height, t.corners) = (width, height, Vec::new());
            let b = write(&t);
            let text = to_text(&b).unwrap();
            assert!(String::from_utf8_lossy(&text).contains("\n[height] all 0\n"), "{}", String::from_utf8_lossy(&text));
            assert_eq!(from_text(&text).unwrap(), b, "{width} x {height}");
        }
    }
}
