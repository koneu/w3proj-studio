//! `w3proj fairness`: the start locations of a map side by side on what a player gets near the start: walking
//! distance to the own gold mine, the nearest expansion mine and each creep camp, the lumber within a walk, the free
//! building room. The numbers are the app's own TypeScript (`app/src/builtin/terrain-viewer/fairness.ts`, run in Node the
//! way `w3proj check` runs its code: rebuild.rs), so the command line shows what the Fairness Report tab and the MCP
//! tool `fairness_report` show. Nothing is written: this job's backend refuses every write.

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use crate::rebuild::{run_host, Server};

pub struct Options {
    pub project: PathBuf,
    /// Percent a measure may differ between starts before it is marked; None: the setting, else 15.
    pub tolerance: Option<f64>,
    /// Lumber: trees within this walking distance of a start (world units); None: the setting, else 1500.
    pub walk_range: Option<f64>,
    /// Room: buildable cells within this straight distance of a start (world units); None: the setting, else 900.
    pub radius: Option<f64>,
    pub json: bool,
    pub game: String,
    pub formats: Vec<PathBuf>,
}

/// The job for fairness.ts.
fn job(o: &Options, root: &str) -> Result<Value> {
    let mut job = json!({ "task": "fairness", "root": root, "settings": { "game.installDir": o.game } });
    for (name, key, value, zero_ok) in [("--tolerance", "tolerance", o.tolerance, true), ("--walk-range", "walkRange", o.walk_range, false), ("--radius", "radius", o.radius, false)] {
        if let Some(v) = value {
            if !v.is_finite() || v < 0.0 || (!zero_ok && v == 0.0) {
                bail!("{name} must be {}", if zero_ok { "0 or more" } else { "above 0" });
            }
            job[key] = json!(v);
        }
    }
    Ok(job)
}

/// The report as lines: a header with one column per start, one row per measure with the cells beyond the tolerance
/// marked `*` and the row `differs`, then the notes and what the marks go by.
pub fn lines(report: &Value) -> Vec<String> {
    let starts = report["starts"].as_array().map(Vec::as_slice).unwrap_or_default();
    let rows = report["rows"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut table: Vec<Vec<String>> = Vec::new();
    if !rows.is_empty() {
        let mut head = vec!["Measure".to_string()];
        head.extend(starts.iter().map(|s| format!("Start {} (player {})", s["index"], s["player"].as_i64().unwrap_or(0) + 1)));
        head.push(String::new());
        table.push(head);
        for r in rows {
            let mut line = vec![r["label"].as_str().unwrap_or("?").to_string()];
            for c in r["cells"].as_array().into_iter().flatten() {
                let mark = if c["marked"] == json!(true) { "*" } else { "" };
                line.push(format!("{}{mark}", c["text"].as_str().unwrap_or("?")));
            }
            line.push(match (r["differs"] == json!(true), r["spread"].as_f64()) {
                (true, Some(s)) => format!("differs ({s} %)"),
                (true, None) => "differs".to_string(),
                _ => String::new(),
            });
            table.push(line);
        }
    }
    let widths: Vec<usize> = (0..table.first().map_or(0, Vec::len)).map(|i| table.iter().map(|l| l[i].chars().count()).max().unwrap_or(0)).collect();
    let mut out = Vec::new();
    for l in &table {
        let cells: Vec<String> = l
            .iter()
            .enumerate()
            .map(|(i, c)| if i == 0 { format!("{c:<w$}", w = widths[i]) } else { format!("{c:>w$}", w = widths[i]) })
            .collect();
        out.push(cells.join("  ").trim_end().to_string());
    }
    for n in report["notes"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        out.push(format!("note: {n}"));
    }
    if !rows.is_empty() {
        out.push(format!(
            "{} of {} measures differ. * marks the starts at the ends of a measure that differs by more than {} % (a distance within 64 units or a count within 1 never does). Lumber: trees within a walk of {}; room: buildable free cells within {}.",
            report["differing"], rows.len(), report["tolerance"], report["walkRange"], report["radius"]
        ));
    }
    out
}

/// The fairness report (what `run` prints).
pub fn report(o: &Options) -> Result<Value> {
    let info = backend::open_project(&o.project.to_string_lossy())
        .map_err(anyhow::Error::msg)
        .with_context(|| format!("opening {}", o.project.display()))?;
    // The whole map, as the checks read it.
    w3proj::terrain_open::set_override(Some(w3proj::terrain_open::Choice::All));
    let server = Server { root: PathBuf::from(&info.root), formats: o.formats.clone(), game: backend::GameCache::default(), read_only: true, jasshelper: None };
    let report = run_host(&job(o, &info.root)?, &server)?;
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        bail!("the fairness report stopped: {e}");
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

    fn o() -> Options {
        Options { project: PathBuf::new(), tolerance: None, walk_range: None, radius: None, json: false, game: "g".into(), formats: Vec::new() }
    }

    #[test]
    fn the_job_carries_only_what_was_asked_and_refuses_bad_numbers() {
        let plain = job(&o(), "/p").unwrap();
        assert_eq!(plain["task"], "fairness");
        assert!(plain.get("tolerance").is_none() && plain.get("walkRange").is_none() && plain.get("radius").is_none(), "control: nothing asked, nothing set");
        let mut with = o();
        with.tolerance = Some(0.0);
        with.walk_range = Some(900.0);
        with.radius = Some(500.0);
        let j = job(&with, "/p").unwrap();
        assert_eq!((j["tolerance"].as_f64(), j["walkRange"].as_f64(), j["radius"].as_f64()), (Some(0.0), Some(900.0), Some(500.0)));
        for bad in [-1.0, f64::NAN, f64::INFINITY] {
            let mut b = o();
            b.tolerance = Some(bad);
            assert!(job(&b, "/p").is_err(), "{bad}");
        }
        let mut zero = o();
        zero.radius = Some(0.0);
        assert!(job(&zero, "/p").is_err(), "a radius of 0 holds nothing");
    }

    #[test]
    fn the_table_has_a_column_per_start_and_marks_the_ends_of_a_differing_row() {
        let r = json!({
            "starts": [{ "index": 1, "player": 0, "x": 0, "y": 0 }, { "index": 2, "player": 1, "x": 9, "y": 9 }],
            "tolerance": 15, "walkRange": 1500, "radius": 900, "differing": 1, "notes": ["No gold mine lies near."],
            "rows": [
                { "id": "mine.own", "label": "Walk to the own gold mine", "unit": "distance", "spread": 0.0, "differs": false, "cells": [{ "text": "500", "marked": false }, { "text": "500", "marked": false }] },
                { "id": "lumber", "label": "Trees", "unit": "count", "spread": 40.0, "differs": true, "cells": [{ "text": "30", "marked": true }, { "text": "50", "marked": true }] },
            ],
        });
        let l = lines(&r);
        assert_eq!(l[0], "Measure                    Start 1 (player 1)  Start 2 (player 2)");
        assert_eq!(l[1], "Walk to the own gold mine                 500                 500");
        assert_eq!(l[2], "Trees                                     30*                 50*  differs (40 %)");
        assert_eq!(l[3], "note: No gold mine lies near.");
        assert!(l[4].starts_with("1 of 2 measures differ. * marks"), "{}", l[4]);
        assert_eq!(l.len(), 5);
        // A map without starts has no table, only what it says.
        let none = json!({ "starts": [], "rows": [], "notes": ["This map has no start locations, so there is nothing to compare."], "differing": 0 });
        assert_eq!(lines(&none), vec!["note: This map has no start locations, so there is nothing to compare."]);
    }
}
