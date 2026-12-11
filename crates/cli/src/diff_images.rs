//! `w3proj diff-images`: a map before and after as three top-down pictures, the third with the differences marked. The
//! two states of the map are read here (git commits and the working tree: `backend::gitflat`, the files Compare with
//! Commit reads in the app); the comparison and the drawing are the app's own TypeScript
//! (`app/src/builtin/terrain-viewer/mapdiff.ts`, `diffpicture.ts`, run in Node the way `w3proj check` runs its code:
//! rebuild.rs), which hands the PNGs back. Nothing is written to the project: this job's backend refuses every write;
//! the pictures go to the folder asked for.

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use crate::rebuild::{run_host, Server};

pub struct Options {
    pub project: PathBuf,
    /// The older commit; None: HEAD.
    pub from: Option<String>,
    /// The newer commit; None (or "working-tree"): what is saved on disk.
    pub to: Option<String>,
    pub out: PathBuf,
    /// The longest side of the pictures in pixels.
    pub size: u32,
    pub json: bool,
    pub game: String,
    pub formats: Vec<PathBuf>,
}

/// The most the pictures' longest side may be (diffpicture.ts MAX_PICTURE_SIDE) and the least.
const SIZES: std::ops::RangeInclusive<u32> = 8..=4096;
/// What `--to` says for the working tree.
const WORKING_TREE: &str = "working-tree";

/// The map as one side of the comparison holds it: its name and its flat files.
fn state(root: &str, rev: Option<&str>, what: &str) -> Result<Value> {
    let rev = rev.filter(|r| !(what == "--to" && *r == WORKING_TREE));
    let (label, flat) = match rev {
        Some(rev) => {
            let flat = backend::gitflat::flat_at(root, rev).map_err(anyhow::Error::msg).with_context(|| format!("reading {rev}"))?;
            (rev.to_string(), flat)
        }
        None => ("the working tree".to_string(), backend::gitflat::flat_worktree(root).map_err(anyhow::Error::msg)?),
    };
    let Some(flat) = flat else { bail!("the map didn't exist in {label} ({what}): there is nothing to compare") };
    if flat.terrain.is_none() {
        bail!("{label} has no readable terrain (map/war3map.w3e.txt or map/terrain/): only an unpacked project's terrain can be compared");
    }
    Ok(json!({ "label": label, "flat": flat }))
}

/// The job for diffimages.ts.
fn job(o: &Options, root: &str) -> Result<Value> {
    if !SIZES.contains(&o.size) {
        bail!("--size must be between {} and {} pixels", SIZES.start(), SIZES.end());
    }
    for (name, rev) in [("--from", &o.from), ("--to", &o.to)] {
        if rev.as_deref().is_some_and(|r| r.is_empty() || r.starts_with('-')) {
            bail!("{name}: {} is not a revision", rev.as_deref().unwrap_or(""));
        }
    }
    match backend::gitflat::is_repository(root) {
        Ok(true) => {}
        Ok(false) => bail!("{root} isn't in a git repository, so there is no earlier state to compare with"),
        Err(e) => bail!("{e}"),
    }
    Ok(json!({
        "task": "diffImages", "root": root, "size": o.size, "settings": { "game.installDir": o.game },
        "from": state(root, Some(o.from.as_deref().unwrap_or("HEAD")), "--from")?,
        "to": state(root, o.to.as_deref(), "--to")?,
        // The working tree is the default; named, it must not be a commit of that name.
    }))
}

/// Base64 (the standard alphabet, padded or not) as bytes.
fn base64(text: &str) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut have) = (0u32, 0u32);
    for c in text.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => bail!("a picture came back that isn't base64"),
        };
        bits = (bits << 6) | u32::from(v);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
            bits &= (1 << have) - 1;
        }
    }
    Ok(out)
}

/// The summary as lines (what is printed without --json).
pub fn lines(report: &Value) -> Vec<String> {
    let s = &report["summary"];
    let n = |v: &Value| v.as_u64().unwrap_or(0);
    let mut out = vec![format!("Comparing {} with {}", report["from"].as_str().unwrap_or("?"), report["to"].as_str().unwrap_or("?"))];
    if s["same"] == json!(true) {
        out.push("no differences".to_string());
    } else {
        let t = &s["tiles"];
        out.push(format!(
            "tiles changed: {} (height {}, ground tile {}, cliff {}, water {}, more than one kind {})",
            n(&t["total"]), n(&t["height"]), n(&t["tile"]), n(&t["cliff"]), n(&t["water"]), n(&t["mixed"])
        ));
        let o = &s["objects"];
        out.push(format!("objects: {} added, {} removed, {} moved or changed", n(&o["added"]), n(&o["removed"]), n(&o["moved"])));
    }
    if let Some(note) = s["note"].as_str() {
        out.push(format!("note: {note}"));
    }
    if report["colours"] == json!("palette") {
        out.push("note: the game folder wasn't found: the ground is drawn in a fixed palette, not the game's textures".to_string());
    }
    out
}

/// Draws the pictures and writes them with summary.json into the folder; the report (without the pictures) it ends with.
pub fn report(o: &Options) -> Result<Value> {
    let info = backend::open_project(&o.project.to_string_lossy())
        .map_err(anyhow::Error::msg)
        .with_context(|| format!("opening {}", o.project.display()))?;
    let job = job(o, &info.root)?;
    let server = Server { root: PathBuf::from(&info.root), formats: o.formats.clone(), game: backend::GameCache::default(), read_only: true, jasshelper: None };
    let mut report = run_host(&job, &server)?;
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        bail!("the pictures stopped: {e}");
    }
    std::fs::create_dir_all(&o.out).with_context(|| format!("making {}", o.out.display()))?;
    let pictures = report.as_object_mut().and_then(|r| r.remove("pictures")).unwrap_or(Value::Null);
    let mut files = serde_json::Map::new();
    for name in ["before", "after", "diff"] {
        let text = pictures[name].as_str().with_context(|| format!("the {name} picture didn't come back"))?;
        let path = o.out.join(format!("{name}.png"));
        std::fs::write(&path, base64(text)?).with_context(|| format!("writing {}", path.display()))?;
        files.insert(name.to_string(), json!(path.file_name().and_then(|n| n.to_str())));
    }
    report["files"] = Value::Object(files);
    let summary = Path::new(&o.out).join("summary.json");
    std::fs::write(&summary, serde_json::to_string_pretty(&report)? + "\n").with_context(|| format!("writing {}", summary.display()))?;
    Ok(report)
}

pub fn run(o: Options) -> Result<()> {
    let report = report(&o)?;
    if o.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        for l in lines(&report) {
            println!("{l}");
        }
        println!("pictures: {}", o.out.display());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn o() -> Options {
        Options { project: PathBuf::new(), from: None, to: None, out: PathBuf::new(), size: 1024, json: false, game: "g".into(), formats: Vec::new() }
    }

    #[test]
    fn base64_decodes_with_and_without_padding() {
        assert_eq!(base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64("aGVsbG8").unwrap(), b"hello");
        assert_eq!(base64("").unwrap(), b"");
        assert_eq!(base64("/+8A").unwrap(), [0xff, 0xef, 0x00]);
        assert!(base64("a*b").is_err(), "control: another character is refused");
    }

    #[test]
    fn bad_sizes_and_revisions_are_refused_before_git_is_asked() {
        for size in [0, 7, 4097] {
            let mut b = o();
            b.size = size;
            assert!(job(&b, "/p").unwrap_err().to_string().contains("--size must be between 8 and 4096"), "{size}");
        }
        let mut b = o();
        b.from = Some("--output=x".into());
        assert!(job(&b, "/p").unwrap_err().to_string().contains("not a revision"));
    }

    #[test]
    fn the_summary_says_what_differs_and_what_stays_the_same() {
        let same = json!({ "from": "HEAD", "to": "the working tree", "colours": "game", "summary": { "same": true, "note": null } });
        assert_eq!(lines(&same), vec!["Comparing HEAD with the working tree", "no differences"]);
        let diff = json!({
            "from": "abc", "to": "def", "colours": "palette",
            "summary": { "same": false, "note": "other size", "tiles": { "total": 5, "height": 2, "tile": 1, "cliff": 0, "water": 1, "mixed": 1 }, "objects": { "added": 3, "removed": 1, "moved": 2 } },
        });
        let l = lines(&diff);
        assert_eq!(l[1], "tiles changed: 5 (height 2, ground tile 1, cliff 0, water 1, more than one kind 1)");
        assert_eq!(l[2], "objects: 3 added, 1 removed, 2 moved or changed");
        assert_eq!(l[3], "note: other size");
        assert!(l[4].contains("fixed palette"), "{l:?}");
    }
}
