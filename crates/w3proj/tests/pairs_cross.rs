//! Cases shared with `app/src/lib/formats/crosspairs.test.ts` (tests/fixtures/cross): the archive-name <-> project-path
//! mapping (paths.rs / archivepath.ts), `UI\TriggerData.txt` argument counts (triggerdata.rs / triggerdata.ts) and the
//! string table's reading and pruning (wts.rs / wts.ts). The `*-inputs.json` files are the cases; `*.json` is what
//! this side answers for them, and the app's side must answer the same. `W3PROJ_WRITE_CROSS=1` writes the answers anew
//! (when a change to both sides is meant); without it they are compared.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use w3proj::paths::{to_archive_name, to_project_path};
use w3proj::triggerdata::TriggerData;
use w3proj::wts::{prune_strings, strings, StringNum};

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/cross")
}

fn input(name: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(dir().join(name)).unwrap()).unwrap()
}

/// The answers written to `name`, or checked against it.
fn settle(name: &str, got: Value) {
    let file = dir().join(name);
    if std::env::var_os("W3PROJ_WRITE_CROSS").is_some() {
        fs::write(&file, serde_json::to_string_pretty(&got).unwrap() + "\n").unwrap();
    }
    let want: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(got, want, "{name}");
}

#[test]
fn archive_names_and_project_paths_map_as_in_the_app() {
    let i = input("paths-inputs.json");
    let list = |k: &str| i[k].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>();
    let to_project: Vec<Value> = list("toProject").iter().map(|a| json!([a, to_project_path(a)])).collect();
    let to_archive: Vec<Value> = list("toArchive").iter().map(|p| json!([p, to_archive_name(p)])).collect();
    assert!(to_project.len() > 20 && to_archive.len() > 15, "control: the cases are there");
    settle("paths.json", json!({ "toProject": to_project, "toArchive": to_archive }));
}

#[test]
fn trigger_data_argument_counts_are_as_in_the_app() {
    let text = input("triggerdata-inputs.json")["text"].as_str().unwrap().to_string();
    let d = TriggerData::parse(&text);
    let mut names = BTreeSet::new();
    for line in text.lines() {
        if let Some((k, _)) = line.split_once('=') {
            names.insert(k.trim().trim_start_matches('\u{feff}').to_string());
        }
    }
    let mut counts = Vec::new();
    for n in &names {
        for kind in 0..4u32 {
            counts.push(json!([kind, n, d.arg_count(kind, n)]));
        }
    }
    assert!(counts.iter().any(|c| c[2].is_null()) && counts.iter().any(|c| c[2].as_u64() > Some(1)), "control");
    settle("triggerdata.json", json!({ "counts": counts }));
}

#[test]
fn string_tables_read_and_prune_as_in_the_app() {
    let cases = input("wts-inputs.json");
    let mut out = Vec::new();
    for c in cases.as_array().unwrap() {
        let text = c["text"].as_str().unwrap();
        let referenced: BTreeSet<StringNum> = c["referenced"].as_array().unwrap().iter().map(|n| StringNum::from_u64(n.as_u64().unwrap())).collect();
        let read: Vec<Value> = strings(text).into_iter().map(|(n, v)| json!([n.value(), v])).collect();
        let pruned = match prune_strings(text, &referenced) {
            Ok((t, dropped)) => json!({ "text": t, "dropped": dropped.iter().map(|n| n.value()).collect::<Vec<_>>() }),
            Err(e) => json!({ "error": e }),
        };
        out.push(json!({ "text": text, "referenced": c["referenced"], "strings": read, "pruned": pruned }));
    }
    assert!(out.len() >= 8, "control: the cases are there");
    settle("wts.json", Value::Array(out));
}
