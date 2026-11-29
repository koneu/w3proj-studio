//! `w3proj game object|objects|field|model`: the game's object data (ids, names, fields with rawcodes, types and the
//! game's values, models and their textures) as the Object Editor reads it, for an AI or a script that knows nothing of
//! the SLK layouts. The reading is the app's own TypeScript (`app/src/headless/gamedata.ts`, lib/objects/metadata.ts),
//! run in Node the way `w3proj check` runs its code (rebuild.rs: the bundle, the pipe, the backend crate's answers).
//! Nothing is written: this job's backend refuses every write.

use std::path::{Path, PathBuf};

use anyhow::{bail, Result};
use serde_json::{json, Value};

use crate::rebuild::{run_host, Server};

/// What to look up.
pub struct Query {
    pub op: &'static str,
    pub arg: Option<String>,
    pub kind: Option<String>,
    pub search: Option<String>,
    /// sd, hd or de; None: the command's default (`model`: all three).
    pub mode: Option<String>,
    pub all: bool,
    pub json: bool,
}

/// Runs the query against the game in `install`, printing the lines (or the JSON).
pub fn run(install: &Path, q: Query, formats: &[PathBuf]) -> Result<()> {
    if let Some(m) = &q.mode {
        backend::mode(m).map_err(anyhow::Error::msg)?;
    }
    let mut job = json!({ "task": "gamedata", "op": q.op, "settings": { "game.installDir": install.to_string_lossy() }, "all": q.all });
    for (key, value) in [("arg", &q.arg), ("kind", &q.kind), ("search", &q.search), ("mode", &q.mode)] {
        if let Some(v) = value {
            job[key] = json!(v);
        }
    }
    let server = Server { root: std::env::current_dir()?, formats: formats.to_vec(), game: backend::GameCache::default(), read_only: true, jasshelper: None };
    let report = run_host(&job, &server)?;
    if let Some(e) = report.get("error").and_then(Value::as_str) {
        bail!("{e}");
    }
    if q.json {
        println!("{}", serde_json::to_string_pretty(&report["data"])?);
    } else {
        for l in report["lines"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            println!("{l}");
        }
    }
    Ok(())
}
