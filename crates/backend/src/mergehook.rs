//! `w3proj terrain merge-hook`: the opt-in git hook that runs Check Terrain Seams (`w3proj terrain seams`) after a
//! merge that touched two subterrains or `terrain.json` of a split project, and Check Trigger Tree (`w3proj triggers
//! --check`) after one that touched `map/triggers/`. Disjoint subterrain files stop textual
//! conflicts, not semantic ones: two branches editing near one seam can merge cleanly into a cliff or ramp no brush
//! would leave. The hook only reports (a post-merge hook can't undo the merge); nothing is changed.
//!
//! Installed into the repository's hooks folder as git names it (`git rev-parse --git-path hooks/post-merge`, so
//! worktrees and `core.hooksPath` are followed, as long as it stays in the repository's own folder) as a POSIX shell
//! script, which Git for Windows runs with its own sh.
//!
//! The hook is one block between [`BEGIN`] and [`END`], run in a subshell (its `exit`s end only the block). A
//! `post-merge` hook of someone else's (Git LFS installs one as soon as a project has LFS rules) keeps all its text: the
//! block goes in right after its `#!` line, so both run, and `--remove` takes only the block out again. A hook that
//! isn't an sh-like script (another `#!`, or none) is never touched: the command says so and prints the line to add.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// The line that marks a hook as this one (a later install replaces it, `--remove` removes it). A hook written before
/// the block existed is this line in a file of its own, without [`BEGIN`].
pub const MARK: &str = "# w3proj terrain merge-hook";
/// The first line of this hook's block.
pub const BEGIN: &str = "# >>> w3proj terrain merge-hook: begin >>>";
/// The last line of this hook's block.
pub const END: &str = "# <<< w3proj terrain merge-hook: end <<<";

/// The hook's text on its own (`#!/bin/sh` and [`hook_block`]).
pub fn hook_text(prefix: &str, w3proj: &str) -> String {
    format!("#!/bin/sh\n{}", hook_block(prefix, w3proj))
}

/// The hook's block, [`BEGIN`] to [`END`] with a newline after each line. `prefix`: the project's folder relative to
/// the repository's top (as `git rev-parse --show-prefix` gives it: forward slashes, a trailing one, empty at the
/// top); `w3proj`: the program to run (W3PROJ_BIN overrides it when the hook runs). Paths are written with forward
/// slashes whatever the system: sh on Windows takes them too. The subshell's `|| :` keeps a `set -e` of the script
/// around it from ending that script.
pub fn hook_block(prefix: &str, w3proj: &str) -> String {
    let slash = |s: &str| s.replace('\\', "/");
    let prefix = slash(prefix);
    let prefix = if prefix.is_empty() || prefix.ends_with('/') { prefix } else { format!("{prefix}/") };
    let quote = sh_quote;
    format!(
        "{BEGIN}\n\
         {MARK}\n\
         # Checks the terrain seams of a split W3Proj project after a merge that touched two of its subterrains (or\n\
         # map/terrain/terrain.json): `w3proj terrain seams`; and its trigger tree after a merge that touched\n\
         # map/triggers/: `w3proj triggers --check`. It only reports. Run `w3proj terrain merge-hook --remove`\n\
         # (or delete this block) to stop it; the rest of this file isn't part of it.\n\
         (\n\
         project={project}\n\
         default_w3proj={program}\n\
         w3proj=\"${{W3PROJ_BIN:-$default_w3proj}}\"\n\
         top=$(git rev-parse --show-toplevel) || exit 0\n\
         # What both sides changed since they parted: the merged branch (HEAD's second parent; a fast-forward: HEAD).\n\
         theirs=$(git rev-parse -q --verify HEAD^2 2>/dev/null || git rev-parse HEAD)\n\
         base=$(git merge-base ORIG_HEAD \"$theirs\" 2>/dev/null) || exit 0\n\
         # The trigger tree: disjoint files merge without a conflict into ids or variables held twice.\n\
         triggers=$(git --literal-pathspecs diff --name-only \"$base\" HEAD -- \"$top/${{project}}map/triggers\" 2>/dev/null) || triggers=\n\
         if [ -n \"$triggers\" ]; then\n\
         echo \"w3proj: the merged branches changed the trigger tree of ${{project:-.}}; checking it\"\n\
         \"$w3proj\" triggers \"$top/${{project}}.\" --check || echo \"w3proj: the merge left trigger tree issues (above): W3Proj Studio's Problems view lists them with their fixes (or: w3proj triggers --check --fix all)\"\n\
         fi\n\
         changed=$(git --literal-pathspecs diff --name-only \"$base\" HEAD -- \"$top/${{project}}map/terrain\" 2>/dev/null) || exit 0\n\
         [ -n \"$changed\" ] || exit 0\n\
         # Which subterrain folders the two sides changed; terrain.json counts as all of them.\n\
         # The project's folder is taken as it is written, not as a pattern (a folder name may hold # [ . or *).\n\
         count=$(printf '%s\\n' \"$changed\" | while IFS= read -r f; do rest=${{f#\"$project\"map/terrain/}}; [ \"$rest\" != \"$f\" ] || continue; case $rest in */*) printf '%s\\n' \"${{rest%%/*}}\";; esac; done | sort -u | wc -l)\n\
         count=$((count))\n\
         if [ \"$count\" -lt 2 ] && ! printf '%s\\n' \"$changed\" | grep -qxF \"${{project}}map/terrain/terrain.json\"; then exit 0; fi\n\
         echo \"w3proj: the merged branches changed $count subterrain(s) of ${{project:-.}}; checking the seams\"\n\
         \"$w3proj\" terrain seams \"$top/${{project}}.\" || echo \"w3proj: the merge left terrain seam issues (above): fix them before packing (w3proj pack refuses errors)\"\n\
         exit 0\n\
         ) || :\n\
         {END}\n",
        project = quote(&prefix),
        program = quote(&slash(w3proj)),
    )
}

/// `s` as one word of sh, nothing in it expanded: in single quotes, a `'` in it closed, escaped and opened again.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// What `run` did. `action`: "installed", "updated", "removed", "none" (remove: there was no hook), "foreign" (a
/// `post-merge` hook that isn't this one: left as it is; `message` has the line to add to it) or "noGit" (git couldn't
/// be started).
#[derive(Serialize, Debug)]
pub struct Outcome {
    pub action: &'static str,
    pub git: bool,
    pub hook: String,
    pub message: String,
}

/// The project's folder relative to the repository's top and the hook's path, from git run in the project. `None`: git
/// can't be started.
fn locate(project: &Path) -> Result<Option<(String, PathBuf)>, String> {
    let git = |args: &[&str]| -> Result<Option<String>, String> {
        // git from PATH, never the project's own; the repository's own hooks folder (tools::git_lookup_command).
        let Ok(mut cmd) = crate::tools::git_lookup_command(project) else { return Ok(None) };
        let out = match cmd.args(args).output() {
            Ok(o) => o,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("running git: {e}")),
        };
        if !out.status.success() {
            return Err(format!("{} isn't in a git repository: {}", project.display(), String::from_utf8_lossy(&out.stderr).trim()));
        }
        Ok(Some(String::from_utf8_lossy(&out.stdout).trim_end_matches(['\n', '\r']).to_string()))
    };
    let Some(prefix) = git(&["rev-parse", "--show-prefix"])? else { return Ok(None) };
    let Some(hook) = git(&["rev-parse", "--git-path", "hooks/post-merge"])? else { return Ok(None) };
    let Some(common) = git(&["rev-parse", "--git-common-dir"])? else { return Ok(None) };
    let full = |p: String| {
        let p = PathBuf::from(p);
        if p.is_absolute() { p } else { project.join(p) }
    };
    let hook = full(hook);
    inside_repository(&hook, &full(common))?;
    Ok(Some((prefix, hook)))
}

/// Ok when `hook` (where a write to it would land: links followed, as w3proj::atomic::write follows them) lies in the
/// repository's own folder `common` (`git rev-parse --git-common-dir`). A core.hooksPath of the repository's config
/// can name any folder, and the install mustn't write a file outside the repository for it.
fn inside_repository(hook: &Path, common: &Path) -> Result<(), String> {
    let refused = || format!("{} is outside the repository's folder {} (core.hooksPath names it): the hook isn't installed there", hook.display(), common.display());
    let common = std::fs::canonicalize(common).map_err(|e| format!("{}: {e}", common.display()))?;
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    let mut at = hook;
    let real = loop {
        match std::fs::canonicalize(at) {
            Ok(real) => break rest.iter().rev().fold(real, |p, part| p.join(part)),
            // A link that leads nowhere: a write would make its target, wherever that is.
            Err(_) if at.symlink_metadata().is_ok() => return Err(refused()),
            // Not there yet: its folder, and so on up (a `..` that isn't there has no name: refused).
            Err(_) => {
                let (Some(name), Some(parent)) = (at.file_name(), at.parent()) else { return Err(refused()) };
                rest.push(name);
                at = parent;
            }
        }
    };
    if real.starts_with(&common) { Ok(()) } else { Err(refused()) }
}

/// What a `post-merge` hook on disk is, to this command.
#[derive(Debug, PartialEq)]
enum Found {
    /// This hook as written before the block existed: [`MARK`] in a file of its own. Its lines are this hook's
    /// ([`OLD_HOOK`]); lines someone added to the file aren't.
    Whole,
    /// This hook's block at these byte offsets (from the start of [`BEGIN`]'s line to past [`END`]'s line ending).
    Block(usize, usize),
    /// Someone else's sh-like script: the block can go in after its first line (its `#!`), at this byte offset.
    Shell(usize),
    /// Something this command doesn't change: why.
    Other(String),
}

/// The lines of `text` with their byte offsets (start, past the line ending), the line itself without "\r\n" / "\n".
fn lines_at(text: &str) -> impl Iterator<Item = (usize, usize, &str)> {
    let mut at = 0;
    text.split_inclusive('\n').map(move |l| {
        let start = at;
        at += l.len();
        (start, at, l.trim_end_matches('\n').trim_end_matches('\r'))
    })
}

/// Whether a `#!` line names a shell that runs this hook's block as sh would: sh, bash, dash, ash or ksh, directly or
/// through `env` (an `.exe` of them too, as Git for Windows might name one).
fn sh_like(shebang: &str) -> bool {
    let Some(rest) = shebang.strip_prefix("#!") else { return false };
    let mut words = rest.split_whitespace();
    let name = |w: &str| {
        let base = w.rsplit(['/', '\\']).next().unwrap_or(w);
        base.strip_suffix(".exe").unwrap_or(base).to_string()
    };
    let Some(first) = words.next().map(name) else { return false };
    let shell = if first == "env" { words.find(|w| !w.starts_with('-')).map(name).unwrap_or_default() } else { first };
    matches!(shell.as_str(), "sh" | "bash" | "dash" | "ash" | "ksh")
}

fn classify(text: &str) -> Found {
    let begin = lines_at(text).find(|l| l.2 == BEGIN);
    if let Some((start, _, _)) = begin {
        return match lines_at(text).skip_while(|l| l.0 <= start).find(|l| l.2 == END) {
            Some((_, end, _)) => Found::Block(start, end),
            None => Found::Other(format!("has the start of this hook's block (\"{BEGIN}\") but not its end (\"{END}\")")),
        };
    }
    if lines_at(text).any(|l| l.2 == MARK) {
        return Found::Whole;
    }
    match lines_at(text).next() {
        Some((_, end, first)) if sh_like(first) => Found::Shell(end),
        Some((_, _, first)) if first.starts_with("#!") => Found::Other(format!("isn't an sh script (it starts \"{first}\")")),
        _ => Found::Other("doesn't start with a #! line naming its shell".into()),
    }
}

/// The lines of the hook as written before the block existed (2026-11-22 to 11-25), after its `#!/bin/sh` line, as
/// that version wrote them. `true`: the line held the project's folder or the program and starts with this text.
const OLD_HOOK: [(&str, bool); 19] = [
    (MARK, false),
    ("# Checks the terrain seams of a split W3Proj project after a merge that touched two of its subterrains (or", false),
    ("# map/terrain/terrain.json): `w3proj terrain seams`. It only reports. Remove this file, or run", false),
    ("# `w3proj terrain merge-hook --remove`, to stop it.", false),
    ("project=", true),
    (r#"w3proj="${W3PROJ_BIN:-"#, true),
    ("top=$(git rev-parse --show-toplevel) || exit 0", false),
    ("# What both sides changed since they parted: the merged branch (HEAD's second parent; a fast-forward: HEAD).", false),
    ("theirs=$(git rev-parse -q --verify HEAD^2 2>/dev/null || git rev-parse HEAD)", false),
    (r#"base=$(git merge-base ORIG_HEAD "$theirs" 2>/dev/null) || exit 0"#, false),
    (r#"changed=$(git diff --name-only "$base" HEAD -- "$top/${project}map/terrain" 2>/dev/null) || exit 0"#, false),
    (r#"[ -n "$changed" ] || exit 0"#, false),
    ("# Which subterrain folders the two sides changed; terrain.json counts as all of them.", false),
    (r##"count=$(printf '%s\n' "$changed" | sed -n "s#^${project}map/terrain/\([^/]*\)/.*#\1#p" | sort -u | wc -l)"##, false),
    ("count=$((count))", false),
    (r#"if [ "$count" -lt 2 ] && ! printf '%s\n' "$changed" | grep -q "^${project}map/terrain/terrain.json$"; then exit 0; fi"#, false),
    (r#"echo "w3proj: the merged branches changed $count subterrain(s) of ${project:-.}; checking the seams""#, false),
    (r#""$w3proj" terrain seams "$top/${project}." || echo "w3proj: the merge left terrain seam issues (above): fix them before packing (w3proj pack refuses errors)""#, false),
    ("exit 0", false),
];

/// `text` (a hook written before the block existed) without that hook's own lines: the template's lines, in their
/// order, each taken out once where it comes next. Lines someone added (before, between or after) stay, and so does
/// the `#!` line.
fn without_old_hook(text: &str) -> String {
    let mut next = 0;
    let mut out = String::new();
    for (i, (start, end, line)) in lines_at(text).enumerate() {
        let ours = i > 0
            && OLD_HOOK.get(next).is_some_and(|(want, starts)| if *starts { line.starts_with(want) } else { line == *want });
        if ours {
            next += 1;
        } else {
            out.push_str(&text[start..end]);
        }
    }
    out
}

/// A hook's mode with execute bits added where it may be read (0o644 → 0o755, 0o600 → 0o700), nothing taken away.
#[cfg_attr(not(unix), allow(dead_code))]
fn runnable_mode(mode: u32) -> u32 {
    mode | ((mode & 0o444) >> 2)
}

/// Installs (or with `remove`, removes) the hook for `project`; `program` is the w3proj the hook runs. Someone else's
/// sh-like `post-merge` hook gets this hook's block after its `#!` line, its own text kept (action "installed"); one
/// that isn't sh-like is left as it is (action "foreign", the line to add to it in `message`). `remove` takes out only
/// the block (or an old hook's own lines), and removes the file only when nothing but its `#!` line is left.
pub fn run(project: &Path, remove: bool, program: &str) -> Result<Outcome, String> {
    // The block checks both: a project with a trigger tree gets it without split terrain too.
    let split = project.join("map").join("terrain").join("terrain.json").is_file();
    let triggers = project.join("map").join("triggers").is_dir();
    if !split && !triggers && !remove {
        return Err(format!("{} has no split terrain (map/terrain/terrain.json) and no trigger tree (map/triggers/): there is nothing to check after a merge", project.display()));
    }
    let Some((prefix, hook)) = locate(project)? else {
        return Ok(Outcome { action: "noGit", git: false, hook: String::new(), message: "git wasn't found (is it installed?)".into() });
    };
    let shown = hook.to_string_lossy().into_owned();
    let out = |action, message: String| Outcome { action, git: true, hook: shown.clone(), message };
    let existing = match std::fs::read_to_string(&hook) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("{} is there but can't be read: {e}", hook.display())),
    };
    let found = existing.as_deref().map(classify);
    let write = |text: &str| -> Result<(), String> {
        w3proj::atomic::write(&hook, text.as_bytes()).map_err(|e| format!("writing {shown}: {e}"))?;
        #[cfg(unix)]
        {
            // The file's own mode stays (atomic::write keeps it); only execute bits are added, where it is readable.
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&hook).map_err(|e| format!("reading {shown}: {e}"))?.permissions().mode() & 0o7777;
            let runnable = runnable_mode(mode);
            if runnable != mode {
                std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(runnable)).map_err(|e| format!("making {shown} runnable: {e}"))?;
            }
        }
        Ok(())
    };
    if remove {
        let text = existing.as_deref().unwrap_or_default();
        return match found {
            None => Ok(out("none", format!("there is no post-merge hook ({shown})"))),
            Some(Found::Shell(_)) | Some(Found::Other(_)) => Err(format!("{shown} isn't the one `w3proj terrain merge-hook` installs and has no block of it: left as it is")),
            Some(Found::Whole) => {
                // Only the old template's lines: what someone added to the file stays.
                let rest = without_old_hook(text);
                if rest.trim().is_empty() || rest.trim().lines().count() <= 1 && rest.trim_start().starts_with("#!") {
                    std::fs::remove_file(&hook).map_err(|e| format!("removing {shown}: {e}"))?;
                    Ok(out("removed", format!("removed {shown}")))
                } else {
                    write(&rest)?;
                    Ok(out("removed", format!("removed this hook's lines from {shown}; the rest of it is left as it was")))
                }
            }
            Some(Found::Block(start, end)) => {
                let rest = format!("{}{}", &text[..start], &text[end..]);
                // Only a `#!` line left (the hook was this one alone): the file goes.
                let only_shebang = rest.trim().lines().count() <= 1 && rest.trim_start().starts_with("#!");
                if rest.trim().is_empty() || only_shebang {
                    std::fs::remove_file(&hook).map_err(|e| format!("removing {shown}: {e}"))?;
                    Ok(out("removed", format!("removed {shown}")))
                } else {
                    write(&rest)?;
                    Ok(out("removed", format!("removed this hook's block from {shown}; the rest of it is left as it was")))
                }
            }
        };
    }
    let block = hook_block(&prefix, program);
    let (text, action, said) = match found {
        None => (hook_text(&prefix, program), "installed", format!("installed {shown}")),
        Some(Found::Whole) => {
            // The old hook's own lines go; what someone added stays, after the block (as with any sh hook).
            let rest = without_old_hook(existing.as_deref().unwrap_or_default());
            let text = match lines_at(&rest).next() {
                Some((_, at, first)) if sh_like(first) && !rest[at..].trim().is_empty() => format!("{}{}{block}{}", &rest[..at], if rest[..at].ends_with('\n') { "" } else { "\n" }, &rest[at..]),
                _ => hook_text(&prefix, program),
            };
            (text, "updated", format!("updated {shown}"))
        }
        Some(Found::Block(start, end)) => {
            let t = existing.as_deref().unwrap_or_default();
            (format!("{}{block}{}", &t[..start], &t[end..]), "updated", format!("updated {shown}"))
        }
        Some(Found::Shell(at)) => {
            let t = existing.as_deref().unwrap_or_default();
            let newline = if t[..at].ends_with('\n') { "" } else { "\n" };
            (
                format!("{}{newline}{block}{}", &t[..at], &t[at..]),
                "installed",
                format!("added to {shown}, before the hook that was there (it is kept and runs after this one)"),
            )
        }
        Some(Found::Other(why)) => {
            return Ok(out(
                "foreign",
                format!(
                    "{shown} is there and {why}: it is left as it is. To check the seams after merges, add this line to it:\n  {} terrain seams \"$(git rev-parse --show-toplevel)\"/{}",
                    sh_quote(&program.replace('\\', "/")),
                    sh_quote(&format!("{}.", prefix.replace('\\', "/")))
                ),
            ))
        }
    };
    if let Some(dir) = hook.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("making {}: {e}", dir.display()))?;
    }
    write(&text)?;
    // `git lfs install` writes no hook over one that is there, so a project that gets LFS later has to be told how.
    let lfs = if existing.is_none() { ". If a later `git lfs install` says \"Hook already exists\": run `git lfs install --force`, then install this hook again (both then run)" } else { "" };
    Ok(out(action, format!("{said} (it runs `w3proj terrain seams` after a merge that touched two subterrains and `w3proj triggers --check` after one that touched map/triggers/; W3PROJ_BIN names another w3proj){lfs}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hook's paths have forward slashes whatever the system gave (a Windows program path, a prefix written with
    /// backslashes), the prefix ends in one, a quote in it is escaped for sh, and the top of the repository is "".
    #[test]
    fn the_hook_text_takes_windows_and_linux_paths() {
        let win = hook_text("maps\\My Map\\", "C:\\Program Files\\W3Proj\\w3proj.exe");
        assert!(win.contains("project='maps/My Map/'"), "{win}");
        assert!(win.contains("default_w3proj='C:/Program Files/W3Proj/w3proj.exe'\nw3proj=\"${W3PROJ_BIN:-$default_w3proj}\""), "{win}");
        assert!(!win.contains("C:\\") && !win.contains("maps\\"), "{win}");
        let linux = hook_text("maps/one", "/home/me/.cargo/bin/w3proj");
        assert!(linux.contains("project='maps/one/'") && linux.contains("default_w3proj='/home/me/.cargo/bin/w3proj'"), "{linux}");
        assert!(hook_text("", "w3proj").contains("project=''"));
        assert!(hook_text("it's/", "w3proj").contains("project='it'\\''s/'"));
        assert!(linux.starts_with("#!/bin/sh\n") && linux.lines().any(|l| l == MARK));
        assert!(linux.lines().nth(1) == Some(BEGIN) && linux.ends_with(&format!("{END}\n")), "{linux}");
    }

    /// Which hooks get the block (sh-like `#!`, directly or through env, CRLF too) and which are refused; an old
    /// standalone hook is all ours; a block is found by its lines, and a begin without an end is refused.
    #[test]
    fn hooks_are_told_apart() {
        for ok in ["#!/bin/sh", "#!/usr/bin/env sh", "#!/bin/bash -e", "#!/usr/bin/env -S bash", "#!/usr/bin/dash", "#!C:/Git/bin/sh.exe"] {
            assert!(sh_like(ok), "{ok}");
        }
        for no in ["#!/usr/bin/env python3", "#!/usr/bin/perl", "#!/bin/zsh", "#!", "echo hi", "#!/usr/bin/env"] {
            assert!(!sh_like(no), "{no}");
        }
        let lfs = "#!/bin/sh\r\ngit lfs post-merge \"$@\"\r\n";
        assert_eq!(classify(lfs), Found::Shell(11));
        assert!(matches!(classify("#!/usr/bin/env python3\nprint(1)\n"), Found::Other(w) if w.contains("python3")));
        assert!(matches!(classify("echo hi\n"), Found::Other(_)));
        assert!(matches!(classify(""), Found::Other(_)));
        assert_eq!(classify(&format!("#!/bin/sh\n{MARK}\necho old\n")), Found::Whole);
        let block = hook_block("", "w3proj");
        let text = format!("#!/bin/sh\n{block}git lfs post-merge \"$@\"\n");
        assert_eq!(classify(&text), Found::Block(10, 10 + block.len()));
        assert!(matches!(classify(&format!("#!/bin/sh\n{BEGIN}\necho cut\n")), Found::Other(w) if w.contains("not its end")));
    }

    /// The hook as `w3proj terrain merge-hook` wrote it before the block existed (hook_text of 2f74364e to 1a39bae9^,
    /// kept as it was): the fixture for removing such a hook.
    fn old_hook_text(prefix: &str, w3proj: &str) -> String {
        let slash = |s: &str| s.replace('\\', "/");
        let prefix = slash(prefix);
        let prefix = if prefix.is_empty() || prefix.ends_with('/') { prefix } else { format!("{prefix}/") };
        let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
        format!(
            "#!/bin/sh\n\
             {MARK}\n\
             # Checks the terrain seams of a split W3Proj project after a merge that touched two of its subterrains (or\n\
             # map/terrain/terrain.json): `w3proj terrain seams`. It only reports. Remove this file, or run\n\
             # `w3proj terrain merge-hook --remove`, to stop it.\n\
             project={project}\n\
             w3proj=\"${{W3PROJ_BIN:-{program}}}\"\n\
             top=$(git rev-parse --show-toplevel) || exit 0\n\
             # What both sides changed since they parted: the merged branch (HEAD's second parent; a fast-forward: HEAD).\n\
             theirs=$(git rev-parse -q --verify HEAD^2 2>/dev/null || git rev-parse HEAD)\n\
             base=$(git merge-base ORIG_HEAD \"$theirs\" 2>/dev/null) || exit 0\n\
             changed=$(git diff --name-only \"$base\" HEAD -- \"$top/${{project}}map/terrain\" 2>/dev/null) || exit 0\n\
             [ -n \"$changed\" ] || exit 0\n\
             # Which subterrain folders the two sides changed; terrain.json counts as all of them.\n\
             count=$(printf '%s\\n' \"$changed\" | sed -n \"s#^${{project}}map/terrain/\\([^/]*\\)/.*#\\1#p\" | sort -u | wc -l)\n\
             count=$((count))\n\
             if [ \"$count\" -lt 2 ] && ! printf '%s\\n' \"$changed\" | grep -q \"^${{project}}map/terrain/terrain.json$\"; then exit 0; fi\n\
             echo \"w3proj: the merged branches changed $count subterrain(s) of ${{project:-.}}; checking the seams\"\n\
             \"$w3proj\" terrain seams \"$top/${{project}}.\" || echo \"w3proj: the merge left terrain seam issues (above): fix them before packing (w3proj pack refuses errors)\"\n\
             exit 0\n",
            project = quote(&prefix),
            program = slash(w3proj),
        )
    }

    /// P7 #10: removing an old hook takes out its own lines only; what someone added (before, inside, after) stays.
    #[test]
    fn removing_an_old_hook_keeps_the_lines_someone_added() {
        let old = old_hook_text("maps/it's here/", "C:\\Tools\\w3proj.exe");
        assert_eq!(without_old_hook(&old), "#!/bin/sh\n", "the whole old hook is ours");
        let (first, rest) = old.split_once("top=").unwrap();
        let edited = format!("{first}echo before\ntop={rest}git lfs post-merge \"$@\"\nexit 0\n");
        assert_eq!(classify(&edited), Found::Whole);
        assert_eq!(without_old_hook(&edited), "#!/bin/sh\necho before\ngit lfs post-merge \"$@\"\nexit 0\n");
        // Control: a file that only has the mark keeps everything else.
        assert_eq!(without_old_hook(&format!("#!/bin/sh\n{MARK}\necho old\n")), "#!/bin/sh\necho old\n");
    }

    #[test]
    fn a_hook_keeps_its_mode_and_only_gains_execute_bits() {
        assert_eq!(runnable_mode(0o644), 0o755);
        assert_eq!(runnable_mode(0o600), 0o700);
        assert_eq!(runnable_mode(0o750), 0o750);
        assert_eq!(runnable_mode(0o4700), 0o4700);
    }

    /// P7 #10: the block checks the trigger tree too, so a project with map/triggers/ and no split terrain gets the hook;
    /// one with neither is refused. An old hook's `--remove` keeps what someone added; the file's mode stays.
    #[test]
    fn a_project_with_triggers_alone_gets_the_hook_and_remove_keeps_foreign_lines() {
        use std::process::Command;
        if crate::tools::git_exe().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("w3proj-mergehook-triggers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        assert!(Command::new("git").args(["init", "-q"]).current_dir(&repo).output().unwrap().status.success());
        let err = run(&repo, false, "w3proj").unwrap_err();
        assert!(err.contains("no split terrain") && err.contains("no trigger tree"), "{err}");
        std::fs::create_dir_all(repo.join("map/triggers")).unwrap();
        let done = run(&repo, false, "w3proj").unwrap();
        assert_eq!(done.action, "installed", "{}", done.message);
        let hook = repo.join(".git/hooks/post-merge");
        std::fs::write(&hook, format!("{}echo mine\n", old_hook_text("", "w3proj"))).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let done = run(&repo, true, "w3proj").unwrap();
        assert_eq!(done.action, "removed", "{}", done.message);
        assert_eq!(std::fs::read_to_string(&hook).unwrap(), "#!/bin/sh\necho mine\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&hook).unwrap().permissions().mode() & 0o777, 0o700, "the hook's own mode stays");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// P5 #7: the install writes only into the repository's own folder: a core.hooksPath (or a hook that is a link)
    /// leading elsewhere is refused and nothing is written there; the repository's own hooks folder still takes it.
    #[test]
    fn the_hook_is_installed_only_inside_the_repository() {
        use std::process::Command;
        if crate::tools::git_exe().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("w3proj-mergehook-inside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        let outside = dir.join("outside");
        std::fs::create_dir_all(repo.join("map/terrain")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(repo.join("map/terrain/terrain.json"), "{}").unwrap();
        let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(&repo).output().unwrap().status.success(), "{args:?}");
        git(&["init", "-q"]);
        git(&["config", "core.hooksPath", &outside.to_string_lossy()]);
        let err = run(&repo, false, "w3proj").unwrap_err();
        assert!(err.contains("outside the repository's folder"), "{err}");
        assert!(!outside.join("post-merge").exists(), "written outside the repository");
        git(&["config", "core.hooksPath", "../outside"]);
        assert!(run(&repo, false, "w3proj").is_err(), "a relative core.hooksPath that climbs out");
        assert!(!outside.join("post-merge").exists());
        git(&["config", "--unset", "core.hooksPath"]);
        let hooks = repo.join(".git/hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("target"), hooks.join("post-merge")).unwrap();
            assert!(run(&repo, false, "w3proj").is_err(), "a hook that links out");
            assert!(!outside.join("target").exists());
            std::fs::remove_file(hooks.join("post-merge")).unwrap();
        }
        let done = run(&repo, false, "w3proj").unwrap();
        assert_eq!(done.action, "installed", "{}", done.message);
        assert!(hooks.join("post-merge").is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The hook, run by git after a real merge, takes the program's path and the project's folder as written: a `$(…)`
    /// in the program's path runs nothing, and a folder named with `#`, `[`, `.` and `*` still has its two changed
    /// subterrains counted (a pattern made of the name would break or match other folders).
    #[cfg(unix)]
    #[test]
    fn the_hook_runs_nothing_from_its_paths_and_counts_subterrains_of_any_folder_name() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        let dir = std::env::temp_dir().join(format!("w3proj-mergehook-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        let prefix = "m#[x].y*/";
        let terrain = repo.join(prefix).join("map").join("terrain");
        for sub in ["a", "b"] {
            std::fs::create_dir_all(terrain.join(sub)).unwrap();
            std::fs::write(terrain.join(sub).join("t.txt"), "0\n").unwrap();
        }
        // A look-alike folder, which the folder's name taken as a glob (git's pathspecs) or a pattern matches.
        let alike = repo.join("m#x.yQ").join("map");
        std::fs::create_dir_all(alike.join("terrain").join("c")).unwrap();
        std::fs::create_dir_all(alike.join("triggers")).unwrap();
        std::fs::write(alike.join("terrain").join("c").join("t.txt"), "0\n").unwrap();
        std::fs::write(alike.join("triggers").join("t.j"), "0\n").unwrap();
        let bin = dir.join("bin$(touch pwned)`touch pwned2`");
        std::fs::create_dir_all(&bin).unwrap();
        let log = dir.join("ran.log");
        let program = bin.join("w3proj");
        std::fs::write(&program, format!("#!/bin/sh\necho \"$@\" >> '{}'\n", log.display())).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let git = |args: &[&str]| {
            let o = Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(&repo)
                .env_remove("W3PROJ_BIN")
                .output()
                .expect("git runs");
            assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
            format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
        };
        git(&["init", "-q"]);
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "base"]);
        let hook = repo.join(".git").join("hooks").join("post-merge");
        std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
        std::fs::write(&hook, hook_text(prefix, &program.to_string_lossy())).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        git(&["checkout", "-q", "-b", "other"]);
        std::fs::write(terrain.join("b").join("t.txt"), "1\n").unwrap();
        git(&["commit", "-q", "-am", "b"]);
        git(&["checkout", "-q", "main"]);
        std::fs::write(terrain.join("a").join("t.txt"), "1\n").unwrap();
        git(&["commit", "-q", "-am", "a"]);
        let said = git(&["merge", "--no-edit", "-q", "other"]);
        assert!(!repo.join("pwned").exists() && !repo.join("pwned2").exists(), "the program's path ran a command: {said}");
        assert!(said.contains("changed 2 subterrain(s) of m#[x].y*/"), "{said}");
        let ran = std::fs::read_to_string(&log).unwrap_or_default();
        assert_eq!(ran.trim(), format!("terrain seams {}.", repo.join(prefix).display()), "{said}");
        // The look-alike folder's change alone, merged: one subterrain of this project's, none: silent.
        git(&["checkout", "-q", "-b", "alike"]);
        std::fs::write(alike.join("terrain").join("c").join("t.txt"), "1\n").unwrap();
        std::fs::write(alike.join("triggers").join("t.j"), "1\n").unwrap();
        git(&["commit", "-q", "-am", "c"]);
        git(&["checkout", "-q", "main"]);
        std::fs::write(terrain.join("a").join("t.txt"), "2\n").unwrap();
        git(&["commit", "-q", "-am", "a2"]);
        let said = git(&["merge", "--no-edit", "-q", "alike"]);
        assert!(!said.contains("w3proj:"), "{said}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
