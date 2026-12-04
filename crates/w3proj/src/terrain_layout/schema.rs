//! The layout file `terrain/terrain.json` and a subterrain's `terrain.txt`.

use super::*;

// ---- terrain.json ----

pub(crate) fn object<'a>(v: &'a Value, what: &str, keys: &[&str], optional: &[&str]) -> Result<&'a Map<String, Value>> {
    let o = v.as_object().ok_or_else(|| bad(format!("{what} isn't an object")))?;
    if let Some(k) = o.keys().find(|k| !keys.contains(&k.as_str()) && !optional.contains(&k.as_str())) {
        return Err(bad(format!("{what} has an unknown key \"{k}\"")));
    }
    if let Some(k) = keys.iter().find(|k| !o.contains_key(**k)) {
        return Err(bad(format!("{what} lacks \"{k}\"")));
    }
    Ok(o)
}

pub(crate) fn uint(v: &Value, what: &str, max: u64) -> Result<u64> {
    v.as_u64().filter(|&n| n <= max).ok_or_else(|| bad(format!("{what} isn't a whole number from 0 to {max}")))
}

pub(super) fn pair<'a>(v: &'a Value, what: &str) -> Result<[&'a Value; 2]> {
    match v.as_array().map(Vec::as_slice) {
        Some([a, b]) => Ok([a, b]),
        _ => Err(bad(format!("{what} isn't a list of two"))),
    }
}

pub(super) fn ids(v: &Value, what: &str) -> Result<Vec<[u8; 4]>> {
    v.as_array()
        .ok_or_else(|| bad(format!("{what} isn't a list")))?
        .iter()
        .map(|id| id.as_str().ok_or_else(|| bad(format!("{what} holds something other than a tile id"))).and_then(|s| w3e::id_parse(s).map_err(|e| bad(format!("{what}: {e}")))))
        .collect()
}

pub(super) fn offset(v: &Value) -> Result<f32> {
    let text = match v {
        Value::Number(n) if n.is_i64() => n.to_string(),
        Value::String(s) if s.starts_with("bits:") => s.clone(),
        _ => return Err(bad("offset holds something other than a whole number or \"bits:XXXXXXXX\"")),
    };
    w3e::parse_float(&text).map_err(|e| bad(e.to_string()))
}

pub(super) fn json_float(v: f32) -> String {
    let t = w3e::float_text(v);
    if t.starts_with("bits:") {
        format!("\"{t}\"")
    } else {
        t
    }
}

pub(super) fn hex(s: &str) -> Result<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.is_ascii() {
        return Err(bad("trailer isn't hex"));
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| bad("trailer isn't hex"))).collect()
}

/// A subterrain's `idRange`: one range `[min, max]`, or a list of them `[[min, max], …]` once one was full.
pub(super) fn id_ranges(v: &Value, what: &str) -> Result<Vec<[u32; 2]>> {
    let id = |v: &Value| uint(v, what, u32::MAX as u64).map(|v| v as u32);
    let list = v.as_array().ok_or_else(|| bad(format!("{what} isn't a list")))?;
    if list.iter().all(Value::is_array) && !list.is_empty() {
        list.iter()
            .map(|r| {
                let [lo, hi] = pair(r, what)?;
                Ok([id(lo)?, id(hi)?])
            })
            .collect()
    } else {
        let [lo, hi] = pair(v, what)?;
        Ok(vec![[id(lo)?, id(hi)?]])
    }
}

/// `idRange` as written: one range as `[min, max]` (as every terrain.json had it before ranges could be added), more
/// as `[[min, max], …]`.
pub(super) fn id_ranges_json(ranges: &[[u32; 2]]) -> String {
    match ranges {
        [r] => format!("[{}, {}]", r[0], r[1]),
        _ => format!("[{}]", ranges.iter().map(|r| format!("[{}, {}]", r[0], r[1])).collect::<Vec<_>>().join(", ")),
    }
}

/// Two id ranges that overlap (`Layout::range_overlaps`): the subterrains' names and the ranges.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct RangeOverlap {
    pub a: String,
    #[serde(rename = "aRange")]
    pub a_range: [u32; 2],
    pub b: String,
    #[serde(rename = "bRange")]
    pub b_range: [u32; 2],
}

impl std::fmt::Display for RangeOverlap {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        if self.a == self.b {
            write!(f, "two idRanges of \"{}\" overlap ({}–{} and {}–{})", self.a, self.a_range[0], self.a_range[1], self.b_range[0], self.b_range[1])
        } else {
            write!(f, "the idRanges of \"{}\" and \"{}\" overlap ({}–{} and {}–{})", self.a, self.b, self.a_range[0], self.a_range[1], self.b_range[0], self.b_range[1])
        }
    }
}

pub(super) const TOP: &[&str] =&["format", "tileset", "customTilesets", "ground", "cliffs", "corners", "offset", "w3eVersion", "trailer", "defaultCorner", "subterrains"];
pub(super) const SUB: &[&str] = &["name", "folder", "x", "y", "w", "h", "idRange"];
pub(super) const DOO: &[&str] = &["doodadsVersion", "doodadsSubversion", "unitsVersion", "unitsSubversion", "skinIds"];

impl Layout {
    /// Reads `terrain.json` without `check` (`w3proj terrain check` lists what is wrong rather than stopping at it).
    pub fn parse_unchecked(bytes: &[u8]) -> Result<Layout> {
        let doc = crate::json::strict_json(bytes).map_err(|e| bad(format!("isn't JSON: {e}")))?;
        let o = object(&doc, "the file", TOP, &["dooHeader", "objects"])?;
        if o["format"].as_str() != Some(FORMAT) {
            return Err(bad(format!("format isn't \"{FORMAT}\"")));
        }
        let version = uint(&o["w3eVersion"], "w3eVersion", u32::MAX as u64)? as u32;
        if version != 11 && version != 12 {
            return Err(bad(format!("w3eVersion {version} isn't 11 or 12")));
        }
        let tileset = match o["tileset"].as_str().map(str::as_bytes) {
            Some([c]) if c.is_ascii_graphic() => *c,
            _ => return Err(bad("tileset isn't one printable character")),
        };
        let custom_tilesets = uint(&o["customTilesets"], "customTilesets", u32::MAX as u64)? as u32;
        let [w, h] = pair(&o["corners"], "corners")?;
        let (width, height) = (uint(w, "corners", u32::MAX as u64)? as usize, uint(h, "corners", u32::MAX as u64)? as usize);
        let [ox, oy] = pair(&o["offset"], "offset")?;
        let trailer = hex(o["trailer"].as_str().ok_or_else(|| bad("trailer isn't a string"))?)?;
        let head = Terrain {
            version,
            tileset,
            custom_tilesets,
            ground: ids(&o["ground"], "ground")?,
            cliffs: ids(&o["cliffs"], "cliffs")?,
            width,
            height,
            offset: [offset(ox)?, offset(oy)?],
            corners: Vec::new(),
            trailer,
        };
        let names: Vec<&str> = w3e::FIELD_NAMES.iter().map(|(_, j)| *j).collect();
        let dc = object(&o["defaultCorner"], "defaultCorner", &names, &[])?;
        let mut default_corner = Corner::default();
        for (section, key) in w3e::FIELD_NAMES {
            let v = dc[*key].as_i64().ok_or_else(|| bad(format!("defaultCorner.{key} isn't a whole number")))?;
            w3e::field_set(&mut default_corner, section, v).map_err(|e| bad(format!("defaultCorner.{key}: {e}")))?;
        }
        let doo_header = match o.get("dooHeader") {
            None => None,
            Some(v) => {
                let d = object(v, "dooHeader", DOO, &[])?;
                let n = |k: &str| uint(&d[k], &format!("dooHeader.{k}"), u32::MAX as u64).map(|v| v as u32);
                Some(DooHeader {
                    doodads_version: n("doodadsVersion")?,
                    doodads_subversion: n("doodadsSubversion")?,
                    units_version: n("unitsVersion")?,
                    units_subversion: n("unitsSubversion")?,
                    skin_ids: d["skinIds"].as_bool().ok_or_else(|| bad("dooHeader.skinIds isn't true or false"))?,
                })
            }
        };
        let objects = match o.get("objects") {
            None => Heads::default(),
            Some(v) => Heads::parse(v, doo_header.as_ref())?,
        };
        let list = o["subterrains"].as_array().ok_or_else(|| bad("subterrains isn't a list"))?;
        let mut subterrains = Vec::with_capacity(list.len().min(1024));
        for (i, s) in list.iter().enumerate() {
            let what = format!("subterrains[{i}]");
            let s = object(s, &what, SUB, &[])?;
            let text = |k: &str| s[k].as_str().map(str::to_string).ok_or_else(|| bad(format!("{what}.{k} isn't a string")));
            let num = |k: &str| uint(&s[k], &format!("{what}.{k}"), u32::MAX as u64).map(|v| v as usize);
            subterrains.push(Subterrain {
                name: text("name")?,
                folder: text("folder")?,
                x: num("x")?,
                y: num("y")?,
                w: num("w")?,
                h: num("h")?,
                id_ranges: id_ranges(&s["idRange"], &format!("{what}.idRange"))?,
            });
        }
        Ok(Layout { head, default_corner, doo_header, objects, subterrains })
    }

    /// Reads and checks `terrain.json` (`check`).
    pub fn parse(bytes: &[u8]) -> Result<Layout> {
        let layout = Layout::parse_unchecked(bytes)?;
        layout.check()?;
        Ok(layout)
    }

    /// What loading checks: `check_shape`, and no two id ranges overlap (`range_overlaps`).
    pub fn check(&self) -> Result<()> {
        self.check_shape()?;
        match self.range_overlaps().first() {
            Some(o) => Err(bad(o.to_string())),
            None => Ok(()),
        }
    }

    /// Every two id ranges that overlap (of two subterrains, or two of one), in the order of their starts.
    pub fn range_overlaps(&self) -> Vec<RangeOverlap> {
        let mut ranges: Vec<(&[u32; 2], &str)> = self.subterrains.iter().flat_map(|s| s.id_ranges.iter().map(move |r| (r, s.name.as_str()))).collect();
        ranges.sort();
        let mut out = Vec::new();
        for (i, (a, an)) in ranges.iter().enumerate() {
            for (b, bn) in &ranges[i + 1..] {
                if b[0] > a[1] {
                    break;
                }
                out.push(RangeOverlap { a: an.to_string(), a_range: **a, b: bn.to_string(), b_range: **b });
            }
        }
        out
    }

    /// What loading checks besides the id ranges' overlaps: the canvas isn't too large, the default corner fits the
    /// version, there is at least one subterrain, names and folders are unique (folders also ignoring case) and
    /// safe, rectangles lie within the canvas and don't overlap, each subterrain has id ranges that start before they
    /// end.
    pub fn check_shape(&self) -> Result<()> {
        let (width, height) = (self.head.width, self.head.height);
        let n = width.checked_mul(height).filter(|&n| n <= w3e::MAX_CORNERS).ok_or_else(|| bad("the canvas is too large"))?;
        if self.head.version == 11 && (self.default_corner.texture > 15 || self.default_corner.texture_bits != 0) {
            return Err(bad("defaultCorner: version 11 holds textures 0–15 and no texture bits"));
        }
        if self.subterrains.is_empty() {
            return Err(bad("there is no subterrain"));
        }
        let (mut names, mut folders) = (HashSet::new(), HashSet::new());
        for s in &self.subterrains {
            if s.name.trim().is_empty() {
                return Err(bad("a subterrain's name is empty"));
            }
            if !names.insert(s.name.as_str()) {
                return Err(bad(format!("two subterrains are named \"{}\"", s.name)));
            }
            check_folder(&s.folder).map_err(|e| bad(format!("subterrain \"{}\": {e}", s.name)))?;
            if !folders.insert(s.folder.to_lowercase()) {
                return Err(bad(format!("two subterrains use folder \"{}\" (folder names are compared ignoring case)", s.folder)));
            }
            if s.w == 0 || s.h == 0 {
                return Err(bad(format!("subterrain \"{}\" is empty ({}×{} corners)", s.name, s.w, s.h)));
            }
            if s.x.checked_add(s.w).is_none_or(|r| r > width) || s.y.checked_add(s.h).is_none_or(|t| t > height) {
                return Err(bad(format!("subterrain \"{}\" ({},{} {}×{}) reaches past the canvas of {width}×{height} corners", s.name, s.x, s.y, s.w, s.h)));
            }
            if s.id_ranges.is_empty() {
                return Err(bad(format!("subterrain \"{}\" has no idRange", s.name)));
            }
            if s.id_ranges.iter().any(|r| r[0] > r[1]) {
                return Err(bad(format!("subterrain \"{}\": idRange starts after it ends", s.name)));
            }
        }
        // Painted one by one: the first corner painted twice is an overlap, so this never paints more
        // than the canvas.
        let mut owner = vec![u32::MAX; n];
        for (i, s) in self.subterrains.iter().enumerate() {
            for y in s.y..s.y + s.h {
                for o in &mut owner[y * width + s.x..y * width + s.x + s.w] {
                    if *o != u32::MAX {
                        let other = &self.subterrains[*o as usize].name;
                        return Err(bad(format!("subterrains \"{other}\" and \"{}\" overlap", s.name)));
                    }
                    *o = i as u32;
                }
            }
        }
        Ok(())
    }

    /// The canvas in corners.
    pub fn corners(&self) -> [usize; 2] {
        [self.head.width, self.head.height]
    }

    /// The world position of corner (0, 0), what ownership measures rectangles from (`terrain_objects::owner`).
    pub fn offset(&self) -> [f32; 2] {
        self.head.offset
    }

    /// `terrain.json` as written to disk (keys in a fixed order, short lists on one line).
    pub fn to_json(&self) -> Result<Vec<u8>> {
        let q = |s: &str| serde_json::to_string(s).expect("a string serializes");
        let list = |l: &[[u8; 4]]| -> Result<String> { Ok(l.iter().map(|id| w3e::id_text(id).map(|t| q(&t))).collect::<Result<Vec<_>>>()?.join(", ")) };
        let t = &self.head;
        let mut s = String::from("{\n");
        s += &format!("  \"format\": {},\n", q(FORMAT));
        s += &format!("  \"tileset\": {},\n", q(&(t.tileset as char).to_string()));
        s += &format!("  \"customTilesets\": {},\n", t.custom_tilesets);
        s += &format!("  \"ground\": [{}],\n", list(&t.ground)?);
        s += &format!("  \"cliffs\": [{}],\n", list(&t.cliffs)?);
        s += &format!("  \"corners\": [{}, {}],\n", t.width, t.height);
        s += &format!("  \"offset\": [{}, {}],\n", json_float(t.offset[0]), json_float(t.offset[1]));
        s += &format!("  \"w3eVersion\": {},\n", t.version);
        s += &format!("  \"trailer\": \"{}\",\n", t.trailer.iter().map(|b| format!("{b:02x}")).collect::<String>());
        let fields: Vec<String> = w3e::FIELD_NAMES
            .iter()
            .map(|(section, key)| format!("    \"{key}\": {}", w3e::field_get(&self.default_corner, section).unwrap_or(0)))
            .collect();
        s += &format!("  \"defaultCorner\": {{\n{}\n  }},\n", fields.join(",\n"));
        if let Some(d) = &self.doo_header {
            s += &format!(
                "  \"dooHeader\": {{\n    \"doodadsVersion\": {},\n    \"doodadsSubversion\": {},\n    \"unitsVersion\": {},\n    \"unitsSubversion\": {},\n    \"skinIds\": {}\n  }},\n",
                d.doodads_version, d.doodads_subversion, d.units_version, d.units_subversion, d.skin_ids
            );
        }
        s += &self.objects.to_json(self.doo_header.as_ref());
        let subs: Vec<String> = self
            .subterrains
            .iter()
            .map(|st| {
                format!(
                    "    {{\n      \"name\": {},\n      \"folder\": {},\n      \"x\": {},\n      \"y\": {},\n      \"w\": {},\n      \"h\": {},\n      \"idRange\": {}\n    }}",
                    q(&st.name),
                    q(&st.folder),
                    st.x,
                    st.y,
                    st.w,
                    st.h,
                    id_ranges_json(&st.id_ranges)
                )
            })
            .collect();
        s += &format!("  \"subterrains\": [\n{}\n  ]\n}}\n", subs.join(",\n"));
        Ok(s.into_bytes())
    }
}

// ---- terrain.txt ----

/// A subterrain's ground file: `corners w h`, then the grid sections of war3map.w3e.txt.
pub(crate) fn ground_text(corners: &[Corner], w: usize, h: usize, version: u32) -> Vec<u8> {
    let mut s = format!("corners {w} {h}\n");
    w3e::write_grids(&mut s, corners, w, version);
    s.into_bytes()
}

pub(crate) fn parse_ground(path: &str, bytes: &[u8], w: usize, h: usize, version: u32) -> Result<Vec<Corner>> {
    let what = format!("map/{path}");
    let text = std::str::from_utf8(bytes).map_err(|_| Error::Format(format!("{what}: not UTF-8")))?;
    let mut lines = w3e::text_lines(text);
    let mut size = None;
    while let Some(l) = lines.next_if(|l| !l.starts_with('[')) {
        let (k, v) = l.split_once(' ').unwrap_or((l, ""));
        if k != "corners" || size.is_some() {
            return Err(Error::Format(format!("{what}: expected one \"corners <w> <h>\" line before the grids, found \"{l}\"")));
        }
        let n: Vec<usize> = v.split_whitespace().filter_map(|n| n.parse().ok()).collect();
        size = Some(n);
    }
    if size.as_deref() != Some(&[w, h][..]) {
        return Err(Error::Format(format!("{what}: its \"corners\" line isn't the subterrain's size in terrain.json, {w} {h}")));
    }
    let (corners, _) = w3e::read_grids(&what, &mut lines, w, h, version, false)?;
    Ok(corners)
}

