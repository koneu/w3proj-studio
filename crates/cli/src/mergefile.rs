//! `w3proj merge-file` (the merge driver git runs), `w3proj git-setup` and `w3proj merge-conflicts`: the command line
//! over `w3proj::merge` and `backend::mergedriver`.

use std::path::Path;
use std::process::{Command, ExitCode};

use anyhow::{anyhow, Context, Result};
use w3proj::merge::{side, Choice};

/// The driver: `%O %A %B %P`. The merged file goes over `ours` (git's `%A`); exit 0 when it merged cleanly, 1 when
/// something is left open (git marks the file as conflicted, keeping what was written).
pub fn run(base: &Path, ours: &Path, theirs: &Path, path: &str) -> Result<ExitCode> {
    let read = |p: &Path| std::fs::read(p).with_context(|| format!("reading {}", p.display()));
    // An add/add merge has an empty base file.
    let b = if base.exists() { read(base)? } else { Vec::new() };
    let (o, t) = (read(ours)?, read(theirs)?);
    let top = std::env::current_dir().context("finding the folder git runs the driver in")?;
    let driven = match side::drive(&top, path, &b, &o, &t, &backend::mergedriver::origin(&top)) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("w3proj merge-file: {path}: {e}; git's text merge does it instead");
            None
        }
    };
    let Some(d) = driven else { return text_merge(base, ours, theirs, path) };
    w3proj::atomic::write(ours, &d.bytes).with_context(|| format!("writing {}", ours.display()))?;
    if d.conflicts == 0 && d.renumbered.is_empty() {
        return Ok(ExitCode::SUCCESS);
    }
    let mut said = Vec::new();
    if d.conflicts > 0 {
        said.push(format!("{} conflict(s) by entry, this side's kept for now", d.conflicts));
    }
    if !d.renumbered.is_empty() {
        said.push(format!("{} entry(s) both sides added under one number: the merged branch's renumbered ({})", d.renumbered.len(), d.renumbered.iter().map(|r| r.label()).collect::<Vec<_>>().join(", ")));
    }
    eprintln!(
        "w3proj merge-file: {path}: {}. The file is valid; {} lists what is open: W3Proj Studio's Problems view settles it, or `w3proj merge-conflicts {}`",
        said.join("; "),
        side::SIDE_FILE,
        d.project.display()
    );
    Ok(ExitCode::from(1))
}

/// git's own text merge into `ours` (`git merge-file`): its exit code, as git's conflict or not.
fn text_merge(base: &Path, ours: &Path, theirs: &Path, path: &str) -> Result<ExitCode> {
    let empty;
    let base = if base.exists() {
        base
    } else {
        empty = std::env::temp_dir().join(format!("w3proj-merge-empty-{}", std::process::id()));
        std::fs::write(&empty, b"")?;
        empty.as_path()
    };
    let status = Command::new("git")
        .args(["merge-file", "-L", path, "-L", "base", "-L", "theirs"])
        .arg(ours)
        .arg(base)
        .arg(theirs)
        .status()
        .context("running git merge-file")?;
    Ok(if status.success() { ExitCode::SUCCESS } else { ExitCode::from(1) })
}

pub fn setup(project: &Path, remove: bool) -> Result<ExitCode> {
    let me = std::env::current_exe().context("finding this program's path")?;
    let out = backend::mergedriver::setup(project, &me.to_string_lossy(), remove).map_err(|e| anyhow!(e))?;
    if out.action == "noGit" {
        return Err(anyhow!("{}", out.message));
    }
    println!("{} ({})", out.message, out.action);
    Ok(ExitCode::SUCCESS)
}

/// What `w3proj merge-conflicts` was asked to do.
pub struct Asked {
    pub settle: Vec<String>,
    pub theirs: bool,
    pub ours: bool,
    pub references: bool,
    pub forget: Vec<String>,
    pub stage: bool,
    pub json: bool,
}

pub fn conflicts(project: &Path, asked: &Asked) -> Result<ExitCode> {
    let mut done: Vec<String> = Vec::new();
    if !asked.settle.is_empty() {
        let choice = match (asked.theirs, asked.ours) {
            (true, _) => Choice::Theirs,
            (_, true) => Choice::Ours,
            _ => return Err(anyhow!("--settle needs --theirs or --ours")),
        };
        let entries = backend::mergedriver::entries(project).map_err(|e| anyhow!(e))?;
        for s in &asked.settle {
            let (file, ids) = match s.split_once('#') {
                Some((f, id)) => (f.to_string(), vec![id.to_string()]),
                None => (s.clone(), entries.iter().filter(|e| e.file == *s && e.kind == "conflict").map(|e| e.id.clone()).collect()),
            };
            let out = backend::mergedriver::settle(project, &file, &ids, choice).map_err(|e| anyhow!(e))?;
            done.extend(out.done);
        }
    }
    for f in &asked.forget {
        done.extend(backend::mergedriver::forget(project, f).map_err(|e| anyhow!(e))?.done);
    }
    if asked.references {
        let out = backend::mergedriver::follow_references(project).map_err(|e| anyhow!(e))?;
        for (f, n) in &out.rewritten {
            println!("{f}: {n} reference(s) now point at the new numbers");
        }
        for a in &out.ambiguous {
            eprintln!("left as it is: {a}");
        }
        done.extend(out.settled.done);
    }
    if asked.stage && !done.is_empty() {
        backend::mergedriver::stage(project, &done).map_err(|e| anyhow!(e))?;
        println!("staged: {}", done.join(", "));
    } else if !done.is_empty() {
        println!("settled: {} (git add them when the merge is done)", done.join(", "));
    }
    let entries = backend::mergedriver::entries(project).map_err(|e| anyhow!(e))?;
    if asked.json {
        println!("{}", serde_json::to_string_pretty(&entries)?);
    } else {
        for e in &entries {
            println!("{}#{}\t{}\t{}: {} (ours: {}; theirs: {})", e.file, e.id, e.kind, e.label, e.reason, e.ours, e.theirs);
        }
        if entries.is_empty() {
            println!("no merge conflicts are open");
        }
    }
    Ok(if entries.is_empty() { ExitCode::SUCCESS } else { ExitCode::from(1) })
}
