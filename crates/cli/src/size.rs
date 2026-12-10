//! `w3proj size`: what the packed map weighs, file by file, largest first, with the imports nothing refers to marked
//! "unused". The sizes are the backend's `pack_sizes` (the blocks a pack writes, so the files and the archive's own
//! overhead add up to the packed map's size), which imports are used is the app's own TypeScript
//! (`app/src/lib/sizereport.ts`, run in Node the way `w3proj check` runs its code: rebuild.rs) so the command line shows
//! what the app's Size Report tab shows. Nothing is written: this job's backend refuses every write.

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use crate::rebuild::{run_host, Server};

pub struct Options {
    pub project: PathBuf,
    /// As `w3proj pack --attributes` and `--list-locale-tables`: the sizes are those of a pack with them.
    pub attributes: bool,
    pub list_locale_tables: bool,
    pub json: bool,
    /// Game install folder: its files tell an import that replaces one of them. "none" to skip.
    pub game: String,
    pub formats: Vec<PathBuf>,
}

/// The job for size.ts.
fn job(o: &Options, root: &str) -> Value {
    let mut job = json!({ "task": "size", "root": root, "settings": { "game.installDir": o.game } });
    if o.attributes {
        job["attributes"] = json!(true);
    }
    if o.list_locale_tables {
        job["listLocaleTables"] = json!(true);
    }
    job
}

fn share(packed: u64, total: u64) -> String {
    if total == 0 {
        return "  0.0%".into();
    }
    format!("{:>5.1}%", packed as f64 * 100.0 / total as f64)
}

/// The report as lines, for grep: packed bytes, share, the file and what marks it; then the archive's overhead and the
/// total (what the packed map's file weighs).
pub fn lines(report: &Value) -> Vec<String> {
    let n = |v: &Value| v.as_u64().unwrap_or(0);
    let total = n(&report["total"]);
    let mut out = Vec::new();
    for r in report["rows"].as_array().into_iter().flatten() {
        let mark = if r["unused"] == json!(true) { "  unused".to_string() } else { r["note"].as_str().map(|s| format!("  ({s})")).unwrap_or_default() };
        out.push(format!("{:>12}  {}  {}{mark}", n(&r["packed"]), share(n(&r["packed"]), total), r["name"].as_str().unwrap_or("?")));
    }
    out.push(format!("{:>12}  {}  (archive overhead: headers and tables)", n(&report["overhead"]), share(n(&report["overhead"]), total)));
    let files = report["rows"].as_array().map_or(0, Vec::len);
    let unused = &report["unused"];
    out.push(format!("{total:>12}  100.0%  total: {files} files, {} unused imports ({} bytes)", n(&unused["count"]), n(&unused["packed"])));
    if report["gameChecked"] == json!(false) {
        out.push("note: the game's files weren't looked up, so an unused import outside war3mapImported may replace one of them".to_string());
    }
    out
}

/// The size report (what `run` prints), for `w3proj release` too.
pub fn report(o: &Options) -> Result<Value> {
    let info = backend::open_project(&o.project.to_string_lossy())
        .map_err(anyhow::Error::msg)
        .with_context(|| format!("opening {}", o.project.display()))?;
    // The whole map, as the pack packs it.
    w3proj::terrain_open::set_override(Some(w3proj::terrain_open::Choice::All));
    let server = Server { root: PathBuf::from(&info.root), formats: o.formats.clone(), game: backend::GameCache::default(), read_only: true, jasshelper: None };
    let report = run_host(&job(o, &info.root), &server)?;
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        bail!("{e}");
    }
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
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_give_packed_share_name_and_mark_and_end_with_overhead_and_total() {
        let r = json!({
            "rows": [
                { "name": "a.mdx", "size": 900, "packed": 600, "share": 0.6, "unused": true },
                { "name": "b.blp", "size": 300, "packed": 300, "share": 0.3, "unused": false, "note": "loaded by name" },
                { "name": "c.txt", "size": 50, "packed": 50, "share": 0.05, "unused": false },
            ],
            "overhead": 50, "total": 1000, "unused": { "count": 1, "packed": 600 }, "gameChecked": true,
        });
        let l = lines(&r);
        assert_eq!(l[0], "         600   60.0%  a.mdx  unused");
        assert_eq!(l[1], "         300   30.0%  b.blp  (loaded by name)");
        assert_eq!(l[2], "          50    5.0%  c.txt");
        assert_eq!(l[3], "          50    5.0%  (archive overhead: headers and tables)");
        assert_eq!(l[4], "        1000  100.0%  total: 3 files, 1 unused imports (600 bytes)");
        assert_eq!(l.len(), 5, "control: with the game looked up there is no note");
        let mut blind = r.clone();
        blind["gameChecked"] = json!(false);
        assert!(lines(&blind).last().unwrap().starts_with("note: the game's files"));
        assert_eq!(lines(&json!({})).len(), 2, "an empty report is only its overhead and total");
    }

    #[test]
    fn the_job_carries_the_pack_options_only_when_asked() {
        let o = |a, l| Options { project: PathBuf::new(), attributes: a, list_locale_tables: l, json: false, game: "g".into(), formats: Vec::new() };
        let plain = job(&o(false, false), "/p");
        assert!(plain.get("attributes").is_none() && plain.get("listLocaleTables").is_none());
        assert_eq!(plain["task"], "size");
        let both = job(&o(true, true), "/p");
        assert_eq!((both["attributes"].clone(), both["listLocaleTables"].clone()), (json!(true), json!(true)));
    }
}
