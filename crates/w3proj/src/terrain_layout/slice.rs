//! Assembling the subterrains into one terrain and slicing one back.

use super::*;

// ---- assemble and slice ----

/// The whole terrain from a layout and its subterrains' ground files (`ground`: path relative to
/// `map/` → bytes). A subterrain without its file is an error.
pub(super) fn assemble_terrain(layout: &Layout, ground: &dyn Fn(&str) -> Option<Vec<u8>>) -> Result<Terrain> {
    let mut t = layout.head.clone();
    t.corners = vec![layout.default_corner; t.width * t.height];
    for s in &layout.subterrains {
        let path = s.ground_path();
        let bytes = ground(&path).ok_or_else(|| Error::Format(format!("map/{path} is missing: subterrain \"{}\" has no ground file", s.name)))?;
        let corners = parse_ground(&path, &bytes, s.w, s.h, t.version)?;
        for row in 0..s.h {
            let at = (s.y + row) * t.width + s.x;
            t.corners[at..at + s.w].copy_from_slice(&corners[row * s.w..(row + 1) * s.w]);
        }
    }
    Ok(t)
}

/// The files of a layout (relative to `map/`) holding the whole terrain `t` and the flat object
/// files `flats` (kind → bytes): `terrain.json` with `t`'s header, the given subterrains and default
/// corner and the objects' headers (`doo_header` is kept when there are no doodads and units), each
/// subterrain's ground and object files. A corner outside every subterrain that isn't
/// `default_corner` can't be stored: an error. Creation numbers found twice: `kept` as for
/// `terrain_objects::slice` (None for an import, the project's list for a write over its files). The result is read
/// again and compared with `t` and `flats` before it is returned.
pub(super) fn slice_terrain(
    t: &Terrain,
    subterrains: Vec<Subterrain>,
    default_corner: Corner,
    doo_header: Option<DooHeader>,
    flats: &Flats,
    kept: Option<&objects::Twice>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut head = t.clone();
    head.corners = Vec::new();
    let mut layout = Layout { head, default_corner, doo_header, objects: Heads::default(), subterrains };
    layout.check()?;
    let (heads, object_files) = objects::slice(flats, &layout.subterrains, t.offset, kept)?;
    layout.doo_header = heads.doo_header().or(layout.doo_header);
    layout.objects = heads;
    let mut covered = vec![false; t.width * t.height];
    let mut files = BTreeMap::new();
    for s in &layout.subterrains {
        let mut corners = Vec::with_capacity(s.w * s.h);
        for row in 0..s.h {
            let at = (s.y + row) * t.width + s.x;
            corners.extend_from_slice(&t.corners[at..at + s.w]);
            covered[at..at + s.w].iter_mut().for_each(|c| *c = true);
        }
        files.insert(s.ground_path(), ground_text(&corners, s.w, s.h, t.version));
    }
    if let Some(i) = (0..covered.len()).find(|&i| !covered[i] && t.corners[i] != default_corner) {
        return Err(Error::Format(format!(
            "corner {},{} lies in no subterrain and differs from defaultCorner: it would be lost (make the subterrains cover it)",
            i % t.width,
            i / t.width
        )));
    }
    files.extend(object_files);
    files.insert(LAYOUT_FILE.to_string(), layout.to_json()?);
    // Never store what can't be read back as it was.
    let read = Layout::parse(&files[LAYOUT_FILE])?;
    let again = assemble_terrain(&read, &|p| files.get(p).cloned())?;
    if w3e::write(&again) != w3e::write(t) {
        return Err(Error::Format("the subterrains don't assemble into the same terrain again (nothing was written)".into()));
    }
    let merged = objects::assemble(&read.objects, &read.subterrains, &|p| files.get(p).cloned())?;
    for (kind, bytes) in flats {
        if !merged.get(kind).is_some_and(|m| objects::same(bytes, m)) {
            return Err(Error::Format(format!(
                "map/{} doesn't come back from the subterrains as it was (it isn't in the form unpack writes?), so it can't be split (nothing was written)",
                kind.flat()
            )));
        }
    }
    Ok(files)
}

/// The flat object files among project `files` (relative to `map/`) that go into the subterrains:
/// kind → its file's name there. A kind kept raw, or without a file, has none. A name in another
/// case than unpack writes it is an error (the merge would write it in that one).
pub(super) fn flat_objects(files: &BTreeMap<String, Vec<u8>>) -> Result<BTreeMap<Kind, String>> {
    let mut out = BTreeMap::new();
    for kind in KINDS {
        if let Some(k) = key(files, kind.flat()) {
            if k != kind.flat() {
                return Err(Error::Project(format!("map/{k} can't go into map/{DIR}/ under another name: rename it to {} first", kind.flat())));
            }
            out.insert(kind, k.clone());
        }
    }
    Ok(out)
}

/// The flat object files (`flat_objects`) of `files`: kind → bytes, and their names.
pub(super) fn flat_object_files(files: &BTreeMap<String, Vec<u8>>) -> Result<(Flats, Vec<String>)> {
    let names = flat_objects(files)?;
    let flats = names.iter().map(|(k, name)| (*k, files[name].clone())).collect();
    Ok((flats, names.into_values().collect()))
}

/// The corner most corners are (the first such in corner order on a tie).
pub(super) fn most_common(corners: &[Corner]) -> Corner {
    let mut count: HashMap<Corner, usize> = HashMap::new();
    for c in corners {
        *count.entry(*c).or_default() += 1;
    }
    let max = count.values().copied().max().unwrap_or(0);
    corners.iter().copied().find(|c| count[c] == max).unwrap_or_default()
}

/// New layout files for the whole terrain `t`, cut into `rects` (none: one subterrain `main` over
/// the whole canvas). Subterrain i gets idRange `[(i + 1) · 10000, (i + 1) · 10000 + 9999]`. The
/// default corner is the one every uncovered corner holds (they must all be alike), or with no
/// uncovered corner the most common one. The flat object files `flats` go into the subterrains.
pub(super) fn split_terrain(t: &Terrain, rects: &[Rect], flats: &Flats) -> Result<BTreeMap<String, Vec<u8>>> {
    let whole = [Rect { name: "main".into(), x: 0, y: 0, w: t.width, h: t.height }];
    let rects = if rects.is_empty() { &whole[..] } else { rects };
    let mut subterrains = Vec::with_capacity(rects.len());
    for (i, r) in rects.iter().enumerate() {
        let lo = u32::try_from(i + 1).ok().and_then(|n| n.checked_mul(10000)).ok_or_else(|| Error::Format("too many subterrains".into()))?;
        let hi = lo.checked_add(9999).ok_or_else(|| Error::Format("too many subterrains".into()))?;
        subterrains.push(Subterrain { name: r.name.clone(), folder: r.name.clone(), x: r.x, y: r.y, w: r.w, h: r.h, id_ranges: vec![[lo, hi]] });
    }
    let mut covered = vec![false; t.width * t.height];
    for s in &subterrains {
        for y in s.y..s.y.saturating_add(s.h).min(t.height) {
            for x in s.x..s.x.saturating_add(s.w).min(t.width) {
                covered[y * t.width + x] = true;
            }
        }
    }
    let uncovered: Vec<Corner> = (0..covered.len()).filter(|&i| !covered[i]).map(|i| t.corners[i]).collect();
    let default_corner = match uncovered.first() {
        Some(first) => *first,
        None => most_common(&t.corners),
    };
    slice_terrain(t, subterrains, default_corner, None, flats, None)
}

/// A 2×2 grid over the canvas (`sw`, `se`, `nw`, `ne`); a canvas narrower or lower than 2 corners
/// gets fewer.
pub fn grid_2x2(width: usize, height: usize) -> Vec<Rect> {
    let xs: Vec<(usize, usize, &str)> = if width >= 2 { vec![(0, width / 2, "w"), (width / 2, width - width / 2, "e")] } else { vec![(0, width, "w")] };
    let ys: Vec<(usize, usize, &str)> = if height >= 2 { vec![(0, height / 2, "s"), (height / 2, height - height / 2, "n")] } else { vec![(0, height, "s")] };
    let mut out = Vec::new();
    for (y, h, ny) in &ys {
        for (x, w, nx) in &xs {
            out.push(Rect { name: format!("{ny}{nx}"), x: *x, y: *y, w: *w, h: *h });
        }
    }
    out
}

/// The canvas of a flat project's terrain (`map/war3map.w3e.txt` under `map_dir`), in corners: what a split's
/// rectangles are measured in.
pub fn flat_canvas(map_dir: &Path) -> Result<[usize; 2]> {
    let bytes = fs::read(map_dir.join(FLAT_FILE)).map_err(|e| Error::Project(format!("map/{FLAT_FILE} can't be read: {e}")))?;
    let t = w3e::terrain_from_text(&bytes)?;
    Ok([t.width, t.height])
}

