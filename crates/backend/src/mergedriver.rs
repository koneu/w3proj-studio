//! The git side of the merge driver for unpacked maps (`w3proj::merge`): setting it up (`w3proj git-setup`, Studio's
//! Project: Set Up Git Merge), the open conflicts it left (`build/merge-conflicts.json`, `w3proj::merge::side`) and
//! settling them, references following a renumbered entry, and `git add` of what is settled.
//!
//! **Set up** writes a block of lines between [`BEGIN`] and [`END`] into the project's own `.gitattributes`
//! (`<pattern> merge=w3proj` for the files the driver merges by entry; everything else keeps git's own merge), and
//! `merge.w3proj.name` / `merge.w3proj.driver` / `merge.w3proj.recursive` into the repository's own config (`git config --local`): the driver is
//! `'<w3proj>' merge-file %O %A %B %P`, the program with forward slashes in sh's single quotes (git runs a driver
//! through sh, Git for Windows through its own). Studio refuses a repository whose own config names a program git
//! would run ([`crate::tools::check_repo_config`]); this one line is let through when it names the w3proj next to
//! the running program or `w3proj` from PATH ([`trusted_driver`]), as Git LFS's own lines are.
//!
//! **References** of a renumbered entry follow once git stopped (the driver exits as for a conflict when it
//! renumbered): in the files the merged branch changed since the merge base (MERGE_HEAD, CHERRY_PICK_HEAD, REBASE_HEAD
//! or REVERT_HEAD against HEAD) every reference to the old number points at the new one, unless the current branch's
//! version of that file refers to the old number too (then it can't be told whose object is meant: left as it is and
//! said). A file with open conflicts whose incoming side refers to the old number is left until they are settled, and
//! the entry stays listed until then. In a campaign, a chapter's renumbered entry's references follow in that chapter's files only
//! (`maps/<chapter>/…`); the campaign's own in its own files (a chapter's file naming the old string number is said).
//! The block names the campaign's chapters one by one, so set-up runs again after a chapter was added.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use w3proj::merge::{self, side, Choice, RefKind};

use crate::CmdResult;

/// The driver's name in `.gitattributes` and the config (`merge.w3proj.*`).
pub const NAME: &str = "w3proj";
/// The first line of the block in `.gitattributes`.
pub const BEGIN: &str = "# >>> w3proj merge driver: begin >>>";
/// The last line of the block.
pub const END: &str = "# <<< w3proj merge driver: end <<<";

/// The files merged by entry, as `.gitattributes` patterns from the project's folder (`w3proj::merge::kind_of`).
pub const PATTERNS: &[&str] = &[
    "map/objects/objects.json",
    "map/objects/*/*/*.json",
    "map/objects/*/*/order.txt",
    "map/terrain/terrain.json",
    "map/terrain/*/units.json",
    "map/terrain/*/doodads.json",
    "map/terrain/*/regions.json",
    "map/war3map.w3c.json",
    "map/war3map.w3s.json",
    "map/war3map.w3i.json",
    "map/war3campaign.w3f.json",
    "map/war3map.wts",
    "map/war3campaign.wts",
    "map/triggers/**/*.json",
    "map/triggers/**/order.txt",
];

/// A chapter folder's name as a `.gitattributes` pattern: what would be read as a glob or end the pattern (a space, a
/// quote, a backslash, `*?[]`, a leading `#` or `!`) stands as `?`, which matches it.
fn pattern_name(name: &str) -> String {
    name.chars().enumerate().map(|(i, c)| if c.is_whitespace() || c.is_control() || matches!(c, '"' | '\\' | '*' | '?' | '[' | ']') || i == 0 && matches!(c, '#' | '!') { '?' } else { c }).collect()
}

/// A campaign's chapter maps: the folders under `maps/` that are projects of their own (a `w3proj.toml`), by name;
/// none for a map. A `maps/` that can't be listed is an error: the block would leave its chapters out.
pub fn chapters(project: &Path) -> CmdResult<Vec<String>> {
    let maps = project.join(w3proj::project::MAPS_DIR);
    let list = match std::fs::read_dir(&maps) {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{} can't be listed: {e}", maps.display())),
    };
    let mut out = Vec::new();
    for e in list {
        let e = e.map_err(|e| format!("{} can't be listed: {e}", maps.display()))?;
        if e.path().join(w3proj::project::MANIFEST).is_file() {
            out.push(e.file_name().to_string_lossy().into_owned());
        }
    }
    out.sort();
    Ok(out)
}

/// The block for `.gitattributes`, [`BEGIN`] to [`END`], each line ending in a line feed: the patterns for the
/// project's own `map/`, and for each chapter map of a campaign (`maps/<chapter>/map/…`).
pub fn attributes_block(chapters: &[String]) -> String {
    let mut s = format!("{BEGIN}\n# W3Proj Studio merges these files of the unpacked map by entry (`w3proj git-setup`; `--remove` takes this out).\n");
    for p in PATTERNS {
        s.push_str(&format!("{p} merge={NAME}\n"));
    }
    for c in chapters {
        let c = pattern_name(c);
        s.push_str(&format!("# chapter {c} (set up again after adding a chapter)\n"));
        for p in PATTERNS {
            s.push_str(&format!("{}/{c}/{p} merge={NAME}\n", w3proj::project::MAPS_DIR));
        }
    }
    s.push_str(END);
    s.push('\n');
    s
}

/// `s` as one word of sh, nothing in it expanded.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The config's driver line for a program.
pub fn driver_line(program: &str) -> String {
    format!("{} merge-file %O %A %B %P", sh_quote(&program.replace('\\', "/")))
}

/// The w3proj next to the running program (the CLI itself; the app's bridge).
fn next_to_me() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let me = exe.parent()?.join(if cfg!(windows) { "w3proj.exe" } else { "w3proj" });
    Some(me.to_string_lossy().into_owned())
}

/// Whether a repository's `merge.w3proj.driver` is a line set up here: the w3proj next to the running program, or
/// `w3proj` from PATH. Any other program is refused as any other config naming one.
pub fn trusted_driver(value: &str) -> bool {
    let v = value.trim();
    v == driver_line("w3proj") || next_to_me().is_some_and(|me| v == driver_line(&me))
}

/// git to run in `cwd` for what runs no program of the repository's (`rev-parse`, `config`, `cat-file`, `diff
/// --name-only`): with [`crate::tools::git_safety`], without the config check (a set-up must be able to replace a
/// driver line another w3proj wrote).
fn plain_git(cwd: &Path) -> CmdResult<Command> {
    let mut cmd = Command::new(crate::tools::git_exe()?);
    cmd.args(crate::tools::git_safety(true)).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").env("GIT_PAGER", "cat");
    crate::tools::no_window(&mut cmd);
    Ok(cmd)
}

/// git's output (stdout) when it succeeded, else None (with `quiet`) or the error.
fn git_out(cwd: &Path, args: &[&str], quiet: bool) -> CmdResult<Option<Vec<u8>>> {
    let out = plain_git(cwd)?.args(args).output().map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        return Ok(Some(out.stdout));
    }
    if quiet {
        return Ok(None);
    }
    Err(format!("git {}: {}", args.first().copied().unwrap_or(""), String::from_utf8_lossy(&out.stderr).trim()))
}

fn line(b: Vec<u8>) -> String {
    String::from_utf8_lossy(&b).trim_end_matches(['\n', '\r']).to_string()
}

/// What `setup` did.
#[derive(Serialize, Debug)]
pub struct Setup {
    /// "installed", "updated" (it was set up: the lines written again), "removed", "none" (remove: it wasn't set up)
    /// or "noGit" (git couldn't be started).
    pub action: &'static str,
    pub git: bool,
    /// The `.gitattributes` written.
    pub attributes: String,
    /// The config's driver line.
    pub driver: String,
    pub message: String,
}

/// The byte range of the block in a `.gitattributes`' text: from [`BEGIN`]'s line to past [`END`]'s.
fn block_at(text: &str) -> Option<(usize, usize)> {
    let start = text.match_indices(BEGIN).map(|(i, _)| i).find(|&i| i == 0 || text.as_bytes()[i - 1] == b'\n')?;
    let end = text[start..].find(END)? + start + END.len();
    let end = text[end..].find('\n').map_or(text.len(), |n| end + n + 1);
    Some((start, end))
}

/// Sets the driver up for the project (`program`: the w3proj the driver line names), or takes it out (`remove`).
pub fn setup(project: &Path, program: &str, remove: bool) -> CmdResult<Setup> {
    let attributes = project.join(".gitattributes");
    let shown = attributes.display().to_string();
    let driver = driver_line(program);
    if crate::tools::git_exe().is_err() {
        return Ok(Setup { action: "noGit", git: false, attributes: shown, driver, message: "git wasn't found (is it installed and on PATH?)".into() });
    }
    git_out(project, &["rev-parse", "--show-toplevel"], false).map_err(|e| format!("{} isn't in a git repository ({e})", project.display()))?;
    let text = match std::fs::read(&attributes) {
        Ok(b) => String::from_utf8(b).map_err(|_| format!("{shown} isn't UTF-8 text: it is left as it is"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("{shown} can't be read: {e}")),
    };
    let found = block_at(&text);
    if remove {
        let had_config = git_out(project, &["config", "--local", "--get", &format!("merge.{NAME}.driver")], true)?.is_some();
        if had_config {
            git_out(project, &["config", "--local", "--remove-section", &format!("merge.{NAME}")], false)?;
        }
        if let Some((s, e)) = found {
            let out = format!("{}{}", &text[..s], &text[e..]);
            w3proj::atomic::write(&attributes, out.as_bytes()).map_err(|e| format!("{shown} can't be written: {e}"))?;
        }
        let action = if found.is_some() || had_config { "removed" } else { "none" };
        let message = if action == "removed" { format!("the merge driver is taken out ({shown}, the repository's config): git merges these files by line again") } else { "the merge driver wasn't set up".into() };
        return Ok(Setup { action, git: true, attributes: shown, driver, message });
    }
    let chapters = chapters(project)?;
    let block = attributes_block(&chapters);
    let out = match found {
        Some((s, e)) => format!("{}{block}{}", &text[..s], &text[e..]),
        None if text.is_empty() || text.ends_with('\n') => format!("{text}{block}"),
        None => format!("{text}\n{block}"),
    };
    if out != text {
        w3proj::atomic::write(&attributes, out.as_bytes()).map_err(|e| format!("{shown} can't be written: {e}"))?;
    }
    git_out(project, &["config", "--local", &format!("merge.{NAME}.name"), "W3Proj Studio: unpacked map files by entry"], false)?;
    git_out(project, &["config", "--local", &format!("merge.{NAME}.driver"), &driver], false)?;
    // Two merge bases are merged first, into a file nobody sees: the driver would list that merge's conflicts as the
    // user's. git's binary driver takes one side's whole file there, which stays valid.
    git_out(project, &["config", "--local", &format!("merge.{NAME}.recursive"), "binary"], false)?;
    let action = if found.is_some() { "updated" } else { "installed" };
    Ok(Setup {
        action,
        git: true,
        attributes: shown,
        driver: driver.clone(),
        message: format!(
            "git merges the map's data files by entry now ({} patterns{}): commit .gitattributes so others get it too; each clone runs the set-up once for its own config",
            PATTERNS.len() * (1 + chapters.len()),
            if chapters.is_empty() { String::new() } else { format!(", the campaign's and its {} chapter map(s)'; set up again after adding a chapter", chapters.len()) }
        ),
    })
}

/// The merge git runs the driver for (`cwd`: the folder it runs it in): HEAD, and the commit `git merge` names in its
/// environment (`GITHEAD_<commit>`; MERGE_HEAD is written only once the merge stopped).
pub fn origin(cwd: &Path) -> side::Origin {
    let mut named = std::env::vars_os().filter_map(|(k, _)| k.to_str()?.strip_prefix("GITHEAD_").map(str::to_ascii_lowercase));
    let incoming = named.next().filter(|_| named.next().is_none());
    side::Origin { head: head(cwd), incoming }
}

fn head(project: &Path) -> Option<String> {
    git_out(project, &["rev-parse", "-q", "--verify", "HEAD^{commit}"], true).ok().flatten().map(line)
}

/// Whether commit `a` is in the history of `b` (or is it).
fn in_history(project: &Path, a: &str, b: &str) -> bool {
    git_out(project, &["merge-base", "--is-ancestor", a, b], true).is_ok_and(|o| o.is_some())
}

/// Whether git holds `file` as HEAD has it: nothing changed, nothing unmerged. False when that can't be told.
fn unchanged(project: &Path, file: &str) -> bool {
    let Ok(mut cmd) = crate::tools::git_command(project) else { return false };
    cmd.args(["status", "--porcelain", "--", &format!(":(literal){file}")]).output().is_ok_and(|o| o.status.success() && o.stdout.is_empty())
}

/// Whether a commit has these parents (`theirs`: the merged one, when known), on any branch.
fn committed(project: &Path, was: &str, theirs: Option<&str>) -> bool {
    let Ok(Some(out)) = git_out(project, &["rev-list", "--all", "--parents", &format!("^{was}")], true) else { return true };
    String::from_utf8_lossy(&out).lines().any(|l| {
        let parents: Vec<&str> = l.split(' ').skip(1).collect();
        parents.contains(&was) && theirs.is_none_or(|t| parents.contains(&t))
    })
}

/// What has become of the merge a record comes from.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Fate {
    /// Its conflicts are (or may be) in the files.
    Open,
    /// It belongs to another branch than the one checked out.
    Away,
    /// It was given up (`git merge --abort`, a reset).
    Gone,
}

/// `now`: HEAD, `running`: the commit an operation in progress merges in. In doubt a record is open.
fn fate(project: &Path, file: &str, origin: &side::Origin, now: &str, running: Option<&str>) -> Fate {
    let Some(was) = origin.head.as_deref() else { return Fate::Open };
    let theirs = origin.incoming.as_deref();
    if running.is_some_and(|r| theirs.is_none_or(|t| t == r)) || theirs.is_some_and(|t| in_history(project, t, now)) {
        return Fate::Open;
    }
    if was != now {
        if !in_history(project, was, now) {
            return Fate::Away;
        }
        // Commits since: a cherry-pick's or a squash's own may be among them.
        let path = format!(":(literal){file}");
        let same = git_out(project, &["diff", "--name-only", "--relative", was, "--", &path], true).is_ok_and(|o| o.is_some_and(|o| o.is_empty()));
        if theirs.is_none() || !same {
            return Fate::Open;
        }
    }
    // Still changed or unmerged: a squash, a stash.
    if !unchanged(project, file) {
        return Fate::Open;
    }
    if committed(project, was, theirs) { Fate::Away } else { Fate::Gone }
}

/// Takes the records of merges given up out of the side file: their conflicts are no longer in the files, and settling
/// one would write the abandoned branch's value. Returns the files whose records belong to another branch: they stay
/// in the side file for when it is checked out again, but aren't open here.
fn sort_out(project: &Path) -> CmdResult<Vec<String>> {
    let Some(mut side_file) = side::read(project).map_err(|e| e.to_string())? else { return Ok(Vec::new()) };
    let Some(now) = head(project) else { return Ok(Vec::new()) };
    let running = incoming(project)?;
    let before = side_file.files.len();
    let mut away = Vec::new();
    side_file.files.retain(|file, r| {
        let fate = fate(project, file, &r.origin, &now, running.as_deref());
        if fate == Fate::Away {
            away.push(file.clone());
        }
        fate != Fate::Gone
    });
    if side_file.files.len() != before {
        side::write(project, &side_file).map_err(|e| e.to_string())?;
    }
    Ok(away)
}

/// `settled` with what is left open on this branch only.
fn here(project: &Path, mut settled: side::Settled) -> CmdResult<side::Settled> {
    settled.remaining = entries(project)?.len();
    Ok(settled)
}

/// The open conflicts and renumbered entries of the project's last merge (none without a side file).
pub fn entries(project: &Path) -> CmdResult<Vec<side::Entry>> {
    let away = sort_out(project)?;
    let mut all = side::entries(project).map_err(|e| e.to_string())?;
    all.retain(|e| !away.contains(&e.file));
    Ok(all)
}

/// Settles conflicts of one file as ours or theirs (`side::settle`).
pub fn settle(project: &Path, file: &str, ids: &[String], choice: Choice) -> CmdResult<side::Settled> {
    if sort_out(project)?.iter().any(|f| f == file) {
        return Err(format!("{file}: its open conflicts belong to a merge on another branch: check that branch out to settle them"));
    }
    here(project, side::settle(project, file, ids, choice).map_err(|e| e.to_string())?)
}

/// Takes a file out of the side file as it is (`side::forget`).
pub fn forget(project: &Path, file: &str) -> CmdResult<side::Settled> {
    here(project, side::forget(project, file).map_err(|e| e.to_string())?)
}

/// What following the references did.
#[derive(Serialize, Debug, Default)]
pub struct Followed {
    /// Files written (from the project's root) and how many references each now points at a new number.
    pub rewritten: Vec<(String, usize)>,
    /// What was left as it is, and why.
    pub ambiguous: Vec<String>,
    pub settled: side::Settled,
}

/// The project's folder from the repository's top (`/`, a trailing one, empty at the top).
fn prefix(project: &Path) -> CmdResult<String> {
    Ok(line(git_out(project, &["rev-parse", "--show-prefix"], false)?.unwrap_or_default()))
}

/// The merged branch of the merge (or cherry-pick, rebase step, revert) git stopped in.
fn incoming(project: &Path) -> CmdResult<Option<String>> {
    for head in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REBASE_HEAD", "REVERT_HEAD"] {
        if let Some(out) = git_out(project, &["rev-parse", "-q", "--verify", &format!("{head}^{{commit}}")], true)? {
            return Ok(Some(line(out)));
        }
    }
    Ok(None)
}

/// How often a file's bytes refer to a renumbered entry's old number (a region's: by units' waygates).
fn refers(bytes: &[u8], r: &merge::Renumbered) -> usize {
    if r.kind == RefKind::Region { merge::waygates(bytes, r, false).map_or(0, |(n, _)| n) } else { merge::references(bytes, r).len() }
}

/// Points the references of every renumbered entry at its new number (see the module), and takes the entries whose
/// references all followed out of the side file.
pub fn follow_references(project: &Path) -> CmdResult<Followed> {
    let away = sort_out(project)?;
    let Some(mut side_file) = side::read(project).map_err(|e| e.to_string())? else { return Ok(Followed::default()) };
    side_file.files.retain(|f, _| !away.contains(f));
    let pending: Vec<(String, merge::Renumbered)> = side_file.files.iter().flat_map(|(f, r)| r.renumbered.iter().map(move |n| (f.clone(), n.clone()))).collect();
    if pending.is_empty() {
        return Ok(Followed::default());
    }
    let theirs = incoming(project)?.ok_or_else(|| {
        "no merge is in progress (no MERGE_HEAD): which files the merged branch changed can't be told; point the references at the new numbers by hand and Forget the entries".to_string()
    })?;
    let base = line(git_out(project, &["merge-base", "HEAD", &theirs], false)?.unwrap_or_default());
    let prefix = prefix(project)?;
    let changed = git_out(project, &["diff", "--name-only", "-z", "--no-renames", "--relative", &base, &theirs, "--", "."], false)?.unwrap_or_default();
    let changed: Vec<String> = changed.split(|b| *b == 0).filter(|p| !p.is_empty()).map(|p| String::from_utf8_lossy(p).into_owned()).collect();
    let mut out = Followed::default();
    let mut followed: Vec<(String, String)> = Vec::new();
    // The files as they are now, written once with every renumbering applied.
    let mut now: std::collections::BTreeMap<String, Vec<u8>> = std::collections::BTreeMap::new();
    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for (file, r) in &pending {
        let mut clean = true;
        // A campaign's chapter numbers its own objects and strings: references follow in its files only.
        let scope = side::chapter_of(file);
        for c in changed.iter().filter(|c| *c != file) {
            let region = r.kind == RefKind::Region;
            if region && merge::split_map_path(c).map(|(_, _, k)| k) != Some(merge::FileKind::Placed(w3proj::terrain_objects::Kind::Units)) {
                continue;
            }
            let elsewhere = side::chapter_of(c) != scope;
            // The campaign's own string may be named in a chapter's files too (where the chapter's own string of
            // that number would be meant as well): looked at, never rewritten. Anything else of another chapter isn't.
            if elsewhere && !(scope.is_none() && r.kind == RefKind::String) {
                continue;
            }
            // A conflict still open there may bring the merged branch's text in later, old number and all: the file is left
            // (settling needs it as the merge left it), and so is the entry, to follow again once that is settled.
            let open = side_file.files.get(c).filter(|f| !elsewhere && !f.conflicts.is_empty());
            if open.is_some_and(|f| refers(f.theirs.as_bytes(), r) > 0) {
                clean = false;
                out.ambiguous.push(format!("{c}: its open conflicts may refer to {} {}: settle them first, then update the references again", if region { "region" } else { "number" }, r.from));
                continue;
            }
            let bytes = match now.get(c) {
                Some(b) => b.clone(),
                None => match std::fs::read(w3proj::paths::join_rel(project, c)) {
                    Ok(b) => b,
                    Err(_) => continue,
                },
            };
            let found = refers(&bytes, r);
            if found == 0 {
                continue;
            }
            if elsewhere {
                clean = false;
                out.ambiguous.push(format!("{c}: a chapter's file names string {}, which may be the chapter's own string or the campaign's", r.from));
                continue;
            }
            let head = git_out(project, &["cat-file", "blob", &format!("HEAD:{prefix}{c}")], true)?.unwrap_or_default();
            let in_head = refers(&head, r);
            let text = !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok();
            if in_head > 0 || !text {
                clean = false;
                out.ambiguous.push(if text {
                    format!("{c}: the current branch refers to {} {} there too, so whose is meant can't be told", if region { "region" } else { "number" }, r.from)
                } else {
                    format!("{c} refers to {} but isn't a text file", r.from)
                });
                continue;
            }
            let new = if region { merge::waygates(&bytes, r, true).and_then(|(_, b)| b).unwrap_or(bytes) } else { merge::rewrite_references(&bytes, r) };
            now.insert(c.clone(), new);
            *counts.entry(c.clone()).or_default() += found;
        }
        if clean {
            followed.push((file.clone(), r.id.clone()));
        }
    }
    for (c, bytes) in &now {
        w3proj::atomic::write(&w3proj::paths::join_rel(project, c), bytes).map_err(|e| format!("{c} can't be written: {e}"))?;
    }
    out.rewritten = counts.into_iter().collect();
    out.settled = here(project, side::references_followed(project, &followed).map_err(|e| e.to_string())?)?;
    Ok(out)
}

/// `git add` of files settled (from the project's root).
pub fn stage(project: &Path, files: &[String]) -> CmdResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut cmd = crate::tools::git_command(project)?;
    cmd.args(["add", "--"]).args(files);
    let out = cmd.output().map_err(|e| format!("git add: {e}"))?;
    if !out.status.success() {
        return Err(format!("git add: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(())
}

/// The project's root for a folder (`side::project_root`).
pub fn project_of(dir: &Path) -> PathBuf {
    side::project_root(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_block_is_found_and_replaced() {
        let text = format!("* -text\n{}tail\n", attributes_block(&[]));
        let (s, e) = block_at(&text).unwrap();
        assert_eq!(&text[..s], "* -text\n");
        assert_eq!(&text[e..], "tail\n");
        // A campaign's block: its chapters' lines too, a name git would read otherwise as a glob or two words matched.
        let block = attributes_block(&["One.w3x".into(), "Two [b] w3x".into()]);
        assert!(block.contains("\nmaps/One.w3x/map/objects/*/*/*.json merge=w3proj\n"), "{block}");
        assert!(block.contains("\nmaps/Two??b??w3x/map/triggers/**/*.json merge=w3proj\n"), "{block}");
        assert_eq!(block.lines().filter(|l| l.ends_with("merge=w3proj")).count(), 3 * PATTERNS.len());
        assert_eq!(pattern_name("#a!*"), "?a!?");
        assert!(block_at("* -text\n").is_none());
        assert_eq!(driver_line("C:\\Program Files\\W3Proj Studio\\w3proj.exe"), "'C:/Program Files/W3Proj Studio/w3proj.exe' merge-file %O %A %B %P");
        assert_eq!(driver_line("/opt/it's/w3proj"), "'/opt/it'\\''s/w3proj' merge-file %O %A %B %P");
        assert!(trusted_driver(&driver_line("w3proj")));
        assert!(trusted_driver(&driver_line(&next_to_me().unwrap())));
        assert!(!trusted_driver(&driver_line("/tmp/evil/w3proj")));
        assert!(!trusted_driver("w3proj merge-file %O %A %B %P; rm -rf ~"));
    }

    /// Every pattern names files the driver merges.
    #[test]
    fn the_patterns_are_the_drivers_kinds() {
        let samples = [
            "map/objects/objects.json",
            "map/objects/units/custom/h000.json",
            "map/objects/units/original/order.txt",
            "map/terrain/terrain.json",
            "map/terrain/main/units.json",
            "map/terrain/main/doodads.json",
            "map/terrain/main/regions.json",
            "map/war3map.w3c.json",
            "map/war3map.w3s.json",
            "map/war3map.w3i.json",
            "map/war3campaign.w3f.json",
            "map/war3map.wts",
            "map/war3campaign.wts",
            "map/triggers/Setup/Made_Up.gui.json",
            "map/triggers/order.txt",
        ];
        assert_eq!(samples.len(), PATTERNS.len());
        for s in samples {
            assert!(merge::kind_of(s.strip_prefix("map/").unwrap()).is_some(), "{s}");
        }
    }
}
