//! The merge driver end to end: a made-up project (the mini map, packed and unpacked into today's layout, with its
//! trigger folders) in a temporary git repository, set up by `w3proj git-setup`, two branches merged by `git merge`
//! with the driver git runs, then `w3proj check` and a pack of the result.
//!
//! - different objects, placed objects and triggers changed on each side: a merge without a conflict that keeps both
//!   sides, checks no worse than the base and packs;
//! - one field changed differently on both sides: git stops, the file stays valid (ours kept, `w3proj objects --check`
//!   reads it), build/merge-conflicts.json lists the entry, `w3proj merge-conflicts --settle … --theirs` takes theirs;
//! - a unit both sides placed under one number, the merged branch's trigger calling its own: renumbered, and
//!   `--references` points the trigger at the new number; `w3proj terrain check` finds no number twice;
//! - one GUI trigger changed on both sides in different events, conditions and actions (one inside an if/then/else):
//!   merged per ECA, checks and packs; both changing one action differently is one conflict, named, settled as theirs.
//!
//! Control: without the set-up the first merge conflicts as text (the placed units' file, two changes side by side).
//!
//! Without git it says so and passes (W3PROJ_REQUIRE_CORPUS=1 fails instead).

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::Value;

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() { copy_dir(&e.path(), &target) } else { fs::copy(e.path(), &target).unwrap(); }
    }
}

fn said(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

fn w3proj(args: &[&str], at: &Path) -> Output {
    common::w3proj_cmd().args(args).current_dir(at).output().unwrap()
}

fn git(root: &Path, args: &[&str]) -> Output {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root).args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"]).args(args);
    common::hermetic(&mut cmd);
    cmd.output().unwrap()
}

fn ok(o: Output, what: &str) -> Output {
    assert!(o.status.success(), "{what}: {}", said(&o));
    o
}

/// A repository holding the made-up project at `proj/` (today's layout: objects, terrain and triggers in folders),
/// committed on `master`; with `setup`, the driver set up and committed too.
fn repo(name: &str, setup: bool) -> (TestDir, PathBuf, PathBuf) {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("merge-driver-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map");
    let src = dir.join("src");
    copy_dir(&mini, &src);
    let map = dir.join("mini.w3x");
    ok(w3proj(&["pack", &src.to_string_lossy(), "-o", &map.to_string_lossy()], &dir), "pack the mini map");
    let root = dir.join("repo");
    let proj = root.join("proj");
    ok(w3proj(&["unpack", &map.to_string_lossy(), &proj.to_string_lossy()], &dir), "unpack it");
    // Its triggers as folders (the unpack keeps war3map.wtg raw without the game's TriggerData.txt).
    let _ = fs::remove_file(proj.join("map/war3map.wtg"));
    let _ = fs::remove_file(proj.join("map/war3map.wct"));
    copy_dir(&mini.join("map/triggers"), &proj.join("map/triggers"));
    ok(git(&root, &["init", "-q", "-b", "master"]), "git init");
    ok(git(&root, &["add", "-A"]), "git add");
    ok(git(&root, &["commit", "-qm", "base"]), "commit");
    if setup {
        let o = ok(w3proj(&["git-setup", "proj"], &root), "git-setup");
        assert!(said(&o).contains("installed"), "{}", said(&o));
        ok(git(&root, &["add", "-A"]), "git add");
        ok(git(&root, &["commit", "-qm", "merge driver"]), "commit");
    }
    (TestDir(dir), root, proj)
}

fn edit(path: &Path, from: &str, to: &str) {
    let text = fs::read_to_string(path).unwrap();
    assert!(text.contains(from), "{} lacks {from:?}", path.display());
    fs::write(path, text.replacen(from, to, 1)).unwrap();
}

fn json(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn write_json(path: &Path, v: &Value) {
    let mut out = serde_json::to_vec_pretty(v).unwrap();
    out.push(b'\n');
    fs::write(path, out).unwrap();
}

/// Adds a placed footman numbered `n` at `x` to the units' file.
fn add_unit(proj: &Path, n: u64, x: f64) {
    let path = proj.join("map/terrain/main/units.json");
    let mut doc = json(&path);
    let units = doc["units"].as_array_mut().unwrap();
    let mut u = units[0].clone();
    u["editorId"] = n.into();
    u["position"][0] = x.into();
    units.push(u);
    write_json(&path, &doc);
}

fn branch(root: &Path, name: &str, from: &str) {
    ok(git(root, &["checkout", "-q", "-b", name, from]), "checkout");
}

fn commit(root: &Path, msg: &str) {
    ok(git(root, &["commit", "-qam", msg]), "commit");
}

/// The problems `w3proj check` reports, as lines (check and message), sorted; and its exit code.
fn check(proj: &Path) -> (Option<i32>, Vec<String>) {
    let out = common::w3proj_cmd().arg("check").arg(proj).args(["--json", "--game"]).arg(proj.join("no-game-here")).output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    let report: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("not a JSON report ({e}): {text}\n{}", String::from_utf8_lossy(&out.stderr)));
    let mut rows: Vec<String> = report["rows"].as_array().unwrap().iter().map(|r| format!("{} {} {}", r["severity"], r["check"], r["message"])).collect();
    rows.sort();
    (out.status.code(), rows)
}

fn have_git() -> bool {
    if Command::new("git").arg("--version").output().is_err() {
        common::skip_or_fail("no git");
        return false;
    }
    true
}

/// The base's units with a second footman (so each side can change another one), on `master`.
fn two_units(root: &Path, proj: &Path) {
    add_unit(proj, 10000, 64.0);
    commit(root, "a second unit");
}

#[test]
fn different_entries_merge_without_a_conflict_and_the_result_checks_and_packs() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("clean", true);
    two_units(&root, &proj);
    let (base_code, base_rows) = check(&proj);
    // Theirs: the footman's attack targets, unit 2 moved, a trigger renamed, a variable added, a string changed.
    branch(&root, "theirs", "master");
    edit(&proj.join("map/objects/units/original/hfoo.json"), "ground,enemies", "ground,enemies,neutral");
    let units = proj.join("map/terrain/main/units.json");
    let mut doc = json(&units);
    doc["units"][0]["position"][0] = 16.0.into();
    write_json(&units, &doc);
    edit(&proj.join("map/triggers/Foo_Setup/Foo_Init.gui.json"), "\"name\": \"Foo Init\"", "\"name\": \"Foo Init Renamed\"");
    let vars = proj.join("map/triggers/variables.json");
    let mut text = fs::read_to_string(&vars).unwrap();
    text.push_str("{\"name\":\"theirCount\",\"type\":\"integer\",\"isArray\":false,\"arraySize\":1,\"initialized\":false,\"initialValue\":\"\",\"unknown\":1,\"node\":false}\n");
    fs::write(&vars, text).unwrap();
    commit(&root, "theirs");
    // Ours: the ability's level 1 value, unit 10000's hit points, another trigger, another variable.
    branch(&root, "ours", "master");
    edit(&proj.join("map/objects/abilities/original/AHbz~c.json"), "\"value\": 8", "\"value\": 9");
    let mut doc = json(&units);
    doc["units"][1]["hp"] = 50.into();
    write_json(&units, &doc);
    edit(&proj.join("map/triggers/Foo_Setup/Foo_Branch.gui.json"), "\"enabled\": true", "\"enabled\": false");
    let mut text = fs::read_to_string(&vars).unwrap();
    text.push_str("{\"name\":\"ourCount\",\"type\":\"integer\",\"isArray\":false,\"arraySize\":1,\"initialized\":false,\"initialValue\":\"\",\"unknown\":1,\"node\":false}\n");
    fs::write(&vars, text).unwrap();
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(merged.status.success(), "the merge conflicted: {}", said(&merged));
    // Both sides are in.
    assert!(fs::read_to_string(proj.join("map/objects/units/original/hfoo.json")).unwrap().contains("ground,enemies,neutral"));
    assert!(fs::read_to_string(proj.join("map/objects/abilities/original/AHbz~c.json")).unwrap().contains("\"value\": 9"));
    let doc = json(&units);
    assert_eq!((doc["units"][0]["position"][0].as_f64(), doc["units"][1]["hp"].as_i64()), (Some(16.0), Some(50)));
    let vars_text = fs::read_to_string(&vars).unwrap();
    assert!(vars_text.contains("ourCount") && vars_text.contains("theirCount"), "{vars_text}");
    assert!(fs::read_to_string(proj.join("map/triggers/Foo_Setup/Foo_Init.gui.json")).unwrap().contains("Foo Init Renamed"));
    assert!(!proj.join("build/merge-conflicts.json").exists());
    // The result checks as the base did and packs.
    let (code, rows) = check(&proj);
    assert_eq!((code, rows), (base_code, base_rows), "w3proj check of the merge");
    ok(w3proj(&["triggers", "proj", "--check"], &root), "Check Trigger Tree");
    ok(w3proj(&["objects", "proj", "--check"], &root), "Check Objects");
    let out = root.join("merged.w3x");
    ok(w3proj(&["pack", "proj", "-o", &out.to_string_lossy(), "--force-stale", "--keep-objects"], &root), "pack the merge");
    assert!(out.is_file());
}

#[test]
fn without_the_set_up_the_same_merge_conflicts_as_text() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("control", false);
    two_units(&root, &proj);
    let units = proj.join("map/terrain/main/units.json");
    branch(&root, "theirs", "master");
    let mut doc = json(&units);
    doc["units"][0]["hp"] = 7.into();
    write_json(&units, &doc);
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    let mut doc = json(&units);
    doc["units"][0]["mana"] = 7.into();
    write_json(&units, &doc);
    commit(&root, "ours");
    assert!(!git(&root, &["merge", "--no-edit", "theirs"]).status.success(), "git's text merge takes two changes on neighbouring lines for a conflict");
}

#[test]
fn a_real_conflict_leaves_the_file_valid_and_lists_the_entry() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("conflict", true);
    let hfoo = proj.join("map/objects/units/original/hfoo.json");
    branch(&root, "theirs", "master");
    edit(&hfoo, "ground,enemies", "air");
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    edit(&hfoo, "ground,enemies", "ground");
    edit(&proj.join("map/objects/abilities/original/AHbz~c.json"), "\"value\": 8", "\"value\": 9");
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(!merged.status.success(), "a conflict stops the merge: {}", said(&merged));
    // The file is valid, ours kept; no conflict markers.
    let text = fs::read_to_string(&hfoo).unwrap();
    assert!(text.contains("\"value\": \"ground\"") && !text.contains("<<<<<<<"), "{text}");
    ok(w3proj(&["objects", "proj", "--check"], &root), "Check Objects reads the conflicted file");
    // The side file lists the entry.
    let side = json(&proj.join("build/merge-conflicts.json"));
    let rec = &side["files"]["map/objects/units/original/hfoo.json"];
    assert_eq!(rec["conflicts"][0]["id"], "data/mods/ua1p", "{side}");
    let listed = w3proj(&["merge-conflicts", "proj"], &root);
    assert_eq!(listed.status.code(), Some(1));
    assert!(said(&listed).contains("map/objects/units/original/hfoo.json#data/mods/ua1p"), "{}", said(&listed));
    // Settled as theirs: theirs' value, the side file gone, the file staged; the merge commits.
    ok(w3proj(&["merge-conflicts", "proj", "--settle", "map/objects/units/original/hfoo.json", "--theirs", "--stage"], &root), "settle");
    assert!(fs::read_to_string(&hfoo).unwrap().contains("\"value\": \"air\""));
    assert!(!proj.join("build/merge-conflicts.json").exists());
    ok(git(&root, &["commit", "--no-edit"]), "commit the merge");
}

/// Puts a copy of the line holding `line_with` after it, `from` replaced by `to` in the copy.
fn add_line_after(path: &Path, line_with: &str, from: &str, to: &str) {
    let text = fs::read_to_string(path).unwrap();
    let mut out = Vec::new();
    let mut done = false;
    for l in text.lines() {
        out.push(l.to_string());
        if !done && l.contains(line_with) {
            let copy = l.replacen(from, to, 1);
            assert_ne!(copy, l, "{from:?} in {l:?}");
            // The line it follows may be the list's last one, without a comma.
            let last = out.pop().unwrap();
            out.push(if last.ends_with(',') { last } else { format!("{last},") });
            out.push(if l.ends_with(',') { copy } else { copy.trim_end_matches(',').to_string() });
            done = true;
        }
    }
    assert!(done, "{} has no line with {line_with:?}", path.display());
    fs::write(path, out.join("\n") + "\n").unwrap();
}

#[test]
fn a_trigger_merges_per_action() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("ecas", true);
    let (base_code, base_rows) = check(&proj);
    let trigger = proj.join("map/triggers/Foo_Setup/Foo_Branch.gui.json");
    // Theirs: the then-action's number, and a second event.
    branch(&root, "theirs", "master");
    edit(&trigger, "{\"type\":0,\"value\":\"2.5\"}", "{\"type\":0,\"value\":\"3.5\"}");
    add_line_after(&trigger, "\"FooTimerEvent\"", "\"5\"", "\"9\"");
    commit(&root, "theirs");
    // Ours: the condition's first number, and another then-action after the first.
    branch(&root, "ours", "master");
    edit(&trigger, "{\"type\":0,\"value\":\"1\"}", "{\"type\":0,\"value\":\"7\"}");
    add_line_after(&trigger, "\"DoFooThing\"", "\"2.5\"", "\"4.5\"");
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(merged.status.success(), "the merge conflicted: {}", said(&merged));
    let doc = json(&trigger);
    let ecas = doc["ecas"].as_array().unwrap();
    let events: Vec<&str> = ecas.iter().filter(|e| e["kind"] == 0).map(|e| e["params"][0]["value"].as_str().unwrap()).collect();
    assert_eq!(events, ["5", "9"]);
    let inside: Vec<String> = ecas[2]["children"].as_array().unwrap().iter().map(|c| format!("{} {}", c["name"].as_str().unwrap(), c["params"].as_array().unwrap().last().unwrap()["value"].as_str().unwrap())).collect();
    assert_eq!(inside, ["IsFooReady 2", "DoFooThing 3.5", "DoFooThing 4.5", "LogFoo fooList"]);
    assert_eq!(ecas[2]["children"][0]["params"][0]["value"], "7");
    assert!(!proj.join("build/merge-conflicts.json").exists());
    assert_eq!(check(&proj), (base_code, base_rows), "w3proj check of the merge");
    ok(w3proj(&["triggers", "proj", "--check"], &root), "Check Trigger Tree");
    let out = root.join("merged.w3x");
    ok(w3proj(&["pack", "proj", "-o", &out.to_string_lossy(), "--force-stale", "--keep-objects"], &root), "pack the merge");
}

#[test]
fn one_action_both_sides_changed_is_one_conflict() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("eca-conflict", true);
    let trigger = proj.join("map/triggers/Foo_Setup/Foo_Branch.gui.json");
    branch(&root, "theirs", "master");
    edit(&trigger, "{\"type\":0,\"value\":\"2.5\"}", "{\"type\":0,\"value\":\"3.5\"}");
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    edit(&trigger, "{\"type\":0,\"value\":\"2.5\"}", "{\"type\":0,\"value\":\"4.5\"}");
    edit(&trigger, "\"FooTimerEvent\",\"enabled\":true,\"params\":[{\"type\":0,\"value\":\"5\"}]", "\"FooTimerEvent\",\"enabled\":true,\"params\":[{\"type\":0,\"value\":\"6\"}]");
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(!merged.status.success(), "a conflict stops the merge: {}", said(&merged));
    let doc = json(&trigger);
    assert_eq!((doc["ecas"][0]["params"][0]["value"].as_str(), doc["ecas"][1]["children"][1]["params"][1]["value"].as_str()), (Some("6"), Some("4.5")));
    ok(w3proj(&["triggers", "proj", "--check"], &root), "Check Trigger Tree reads the conflicted trigger");
    let file = "map/triggers/Foo_Setup/Foo_Branch.gui.json";
    let side = json(&proj.join("build/merge-conflicts.json"));
    let c = &side["files"][file]["conflicts"];
    assert_eq!((c.as_array().unwrap().len(), c[0]["id"].as_str(), c[0]["label"].as_str()), (1, Some("ecas/b1/children/b1"), Some("trigger Foo Branch, action 1 > action 1")), "{side}");
    ok(w3proj(&["merge-conflicts", "proj", "--settle", &format!("{file}#ecas/b1/children/b1"), "--theirs", "--stage"], &root), "settle");
    let doc = json(&trigger);
    assert_eq!((doc["ecas"][0]["params"][0]["value"].as_str(), doc["ecas"][1]["children"][1]["params"][1]["value"].as_str()), (Some("6"), Some("3.5")));
    ok(git(&root, &["commit", "--no-edit"]), "commit the merge");
}

// ---- a campaign ----

/// A repository holding a made-up campaign at `proj/`: its own info (two chapters), object data and string table, and
/// two chapter maps (`maps/One.w3x`, `maps/Two.w3x`: the mini map, triggers as folders), committed with the driver
/// set up.
fn campaign_repo(name: &str) -> (TestDir, PathBuf, PathBuf) {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("merge-driver-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures");
    let src = dir.join("src");
    fs::create_dir_all(src.join("map")).unwrap();
    fs::copy(fixtures.join("mini-campaign/w3proj.toml"), src.join("w3proj.toml")).unwrap();
    fs::copy(fixtures.join("mini-campaign/map/war3campaign.w3u.json"), src.join("map/war3campaign.w3u.json")).unwrap();
    let mut info = json(&fixtures.join("mini-campaign/map/war3campaign.w3f.json"));
    let chapter = |n: &str, title: &str| serde_json::json!({"flags": 1, "chapter": n, "title": title, "map": format!("{title}.w3x")});
    info["chapters"] = serde_json::json!([chapter("Chapter One", "One"), chapter("Chapter Two", "Two")]);
    info["mapOrder"] = serde_json::json!([{"unknown": "", "map": "One.w3x"}, {"unknown": "", "map": "Two.w3x"}]);
    write_json(&src.join("map/war3campaign.w3f.json"), &info);
    fs::write(src.join("map/war3campaign.wts"), "STRING 1\n{\nCampaign one\n}\n\nSTRING 2\n{\nCampaign two\n}\n").unwrap();
    for c in ["One.w3x", "Two.w3x"] {
        copy_dir(&fixtures.join("mini-map"), &src.join("maps").join(c));
    }
    let w3n = dir.join("camp.w3n");
    ok(w3proj(&["pack", &src.to_string_lossy(), "-o", &w3n.to_string_lossy()], &dir), "pack the campaign");
    let root = dir.join("repo");
    let proj = root.join("proj");
    ok(w3proj(&["unpack", &w3n.to_string_lossy(), &proj.to_string_lossy()], &dir), "unpack it");
    for c in ["One.w3x", "Two.w3x"] {
        let chapter = proj.join("maps").join(c);
        assert!(chapter.join("w3proj.toml").is_file(), "{c} became a project");
        let _ = fs::remove_file(chapter.join("map/war3map.wtg"));
        let _ = fs::remove_file(chapter.join("map/war3map.wct"));
        copy_dir(&fixtures.join("mini-map/map/triggers"), &chapter.join("map/triggers"));
    }
    assert!(proj.join("map/objects/units/custom/h000.json").is_file(), "the campaign's object data in folders");
    ok(git(&root, &["init", "-q", "-b", "master"]), "git init");
    ok(git(&root, &["add", "-A"]), "git add");
    ok(git(&root, &["commit", "-qm", "base"]), "commit");
    let o = ok(w3proj(&["git-setup", "proj"], &root), "git-setup");
    assert!(said(&o).contains("installed") && said(&o).contains("2 chapter map(s)"), "{}", said(&o));
    ok(git(&root, &["add", "-A"]), "git add");
    ok(git(&root, &["commit", "-qm", "merge driver"]), "commit");
    (TestDir(dir), root, proj)
}

/// git's `merge` attribute of a path in the repository.
fn merge_attr(root: &Path, path: &str) -> String {
    let o = ok(git(root, &["check-attr", "merge", "--", path]), "check-attr");
    String::from_utf8_lossy(&o.stdout).trim().rsplit(": ").next().unwrap_or("").to_string()
}

#[test]
fn a_campaigns_chapters_and_own_files_merge_by_entry() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = campaign_repo("campaign");
    // The set-up names the campaign's files and each chapter's.
    for p in ["proj/map/war3campaign.w3f.json", "proj/map/war3campaign.wts", "proj/map/objects/units/custom/h000.json", "proj/maps/One.w3x/map/objects/units/original/hfoo.json", "proj/maps/Two.w3x/map/triggers/Foo_Setup/Foo_Init.gui.json", "proj/maps/Two.w3x/map/terrain/main/units.json"] {
        assert_eq!(merge_attr(&root, p), "w3proj", "{p}");
    }
    assert_eq!(merge_attr(&root, "proj/maps/One.w3x/map/war3map.j"), "unspecified", "control: a script stays git's");
    let (base_code, base_rows) = check(&proj);
    let (one, two) = (proj.join("maps/One.w3x"), proj.join("maps/Two.w3x"));
    // Theirs: chapter One's footman, chapter Two's trigger, the campaign's author, peasant name and string 1.
    branch(&root, "theirs", "master");
    edit(&one.join("map/objects/units/original/hfoo.json"), "ground,enemies", "ground,enemies,neutral");
    edit(&two.join("map/triggers/Foo_Setup/Foo_Init.gui.json"), "\"name\": \"Foo Init\"", "\"name\": \"Foo Init Renamed\"");
    edit(&proj.join("map/war3campaign.w3f.json"), "\"author\": \"the tests\"", "\"author\": \"theirs\"");
    edit(&proj.join("map/objects/units/custom/h000.json"), "Campaign Peasant", "Campaign Peasant Theirs");
    edit(&proj.join("map/war3campaign.wts"), "Campaign one", "Campaign one theirs");
    commit(&root, "theirs");
    // Ours: chapter One's ability (another object of the same chapter), the campaign's description and string 2.
    branch(&root, "ours", "master");
    edit(&one.join("map/objects/abilities/original/AHbz~c.json"), "\"value\": 8", "\"value\": 9");
    edit(&proj.join("map/war3campaign.w3f.json"), "\"description\": \"A campaign for tests.\"", "\"description\": \"ours\"");
    edit(&proj.join("map/war3campaign.wts"), "Campaign two", "Campaign two ours");
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(merged.status.success(), "the merge conflicted: {}", said(&merged));
    assert!(fs::read_to_string(one.join("map/objects/units/original/hfoo.json")).unwrap().contains("ground,enemies,neutral"));
    assert!(fs::read_to_string(one.join("map/objects/abilities/original/AHbz~c.json")).unwrap().contains("\"value\": 9"));
    assert!(fs::read_to_string(two.join("map/triggers/Foo_Setup/Foo_Init.gui.json")).unwrap().contains("Foo Init Renamed"));
    let info = json(&proj.join("map/war3campaign.w3f.json"));
    assert_eq!((info["author"].as_str(), info["description"].as_str()), (Some("theirs"), Some("ours")));
    assert!(fs::read_to_string(proj.join("map/objects/units/custom/h000.json")).unwrap().contains("Campaign Peasant Theirs"));
    let wts = fs::read_to_string(proj.join("map/war3campaign.wts")).unwrap();
    assert!(wts.contains("Campaign one theirs") && wts.contains("Campaign two ours"), "{wts}");
    assert!(!proj.join("build/merge-conflicts.json").exists());
    assert_eq!(check(&proj), (base_code, base_rows), "w3proj check of the merge");
    let out = root.join("merged.w3n");
    ok(w3proj(&["pack", "proj", "-o", &out.to_string_lossy(), "--force-stale", "--keep-objects"], &root), "pack the merge");
    // A chapter added later: set up again, its files are named too.
    copy_dir(&two, &proj.join("maps/Three.w3x"));
    assert_eq!(merge_attr(&root, "proj/maps/Three.w3x/map/war3map.w3i.json"), "unspecified");
    let o = ok(w3proj(&["git-setup", "proj"], &root), "git-setup again");
    assert!(said(&o).contains("updated") && said(&o).contains("3 chapter map(s)"), "{}", said(&o));
    assert_eq!(merge_attr(&root, "proj/maps/Three.w3x/map/war3map.w3i.json"), "w3proj");
    let attrs = fs::read_to_string(proj.join(".gitattributes")).unwrap();
    assert_eq!(attrs.matches(">>> w3proj merge driver: begin").count(), 1, "{attrs}");
}

#[test]
fn a_chapters_conflict_and_renumbering_stay_in_the_chapter() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = campaign_repo("campaign-conflict");
    let (one, two) = (proj.join("maps/One.w3x"), proj.join("maps/Two.w3x"));
    let hfoo2 = two.join("map/objects/units/original/hfoo.json");
    let (trig1, trig2) = (one.join("map/triggers/Foo_Setup/Foo_Init.gui.json"), two.join("map/triggers/Foo_Setup/Foo_Init.gui.json"));
    let hello = "{\"type\":3,\"value\":\"\\\"hello\\\"\"}";
    let unit = "{\"type\":1,\"value\":\"gg_unit_hfoo_10000\"}";
    // Theirs: chapter Two's attack targets; a unit 10000 in chapter One, which One's trigger names; Two's trigger names
    // that number too (Two's own object: not One's to follow).
    branch(&root, "theirs", "master");
    edit(&hfoo2, "ground,enemies", "air");
    add_unit(&one, 10000, 300.0);
    edit(&trig1, hello, unit);
    edit(&trig2, hello, unit);
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    edit(&hfoo2, "ground,enemies", "ground");
    add_unit(&one, 10000, 100.0);
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(!merged.status.success(), "a conflict stops the merge: {}", said(&merged));
    // One side file, the campaign's, naming each chapter's file; no chapter has one of its own.
    assert!(!two.join("build/merge-conflicts.json").exists() && !one.join("build/merge-conflicts.json").exists());
    let side = json(&proj.join("build/merge-conflicts.json"));
    assert_eq!(side["files"]["maps/Two.w3x/map/objects/units/original/hfoo.json"]["conflicts"][0]["id"], "data/mods/ua1p", "{side}");
    assert_eq!(side["files"]["maps/One.w3x/map/terrain/main/units.json"]["renumbered"][0]["to"], 10001, "{side}");
    let listed = w3proj(&["merge-conflicts", "proj", "--json"], &root);
    let entries: Value = serde_json::from_slice(&listed.stdout).unwrap_or_else(|e| panic!("{e}: {}", said(&listed)));
    let chapters: Vec<(&str, &str)> = entries.as_array().unwrap().iter().map(|e| (e["chapter"].as_str().unwrap_or("-"), e["kind"].as_str().unwrap())).collect();
    assert_eq!(chapters, [("One.w3x", "renumbered"), ("Two.w3x", "conflict")]);
    // The chapter's own numbers: 10001 is free in One.
    let doc = json(&one.join("map/terrain/main/units.json"));
    let placed: Vec<i64> = doc["units"].as_array().unwrap().iter().map(|u| u["editorId"].as_i64().unwrap()).collect();
    assert_eq!(placed, [2, 10000, 10001]);
    // References follow in chapter One only.
    let followed = w3proj(&["merge-conflicts", "proj", "--references", "--stage"], &root);
    assert_eq!(followed.status.code(), Some(1), "chapter Two's conflict is still open: {}", said(&followed));
    let (t1, t2) = (fs::read_to_string(&trig1).unwrap(), fs::read_to_string(&trig2).unwrap());
    assert!(t1.contains("gg_unit_hfoo_10001") && !t1.contains("gg_unit_hfoo_10000"), "{t1}");
    assert!(t2.contains("gg_unit_hfoo_10000") && !t2.contains("gg_unit_hfoo_10001"), "another chapter's reference is its own: {t2}");
    ok(w3proj(&["merge-conflicts", "proj", "--settle", "maps/Two.w3x/map/objects/units/original/hfoo.json", "--theirs", "--stage"], &root), "settle");
    assert!(fs::read_to_string(&hfoo2).unwrap().contains("\"value\": \"air\""));
    assert!(!proj.join("build/merge-conflicts.json").exists());
    ok(git(&root, &["add", "-A", "proj"]), "add");
    ok(git(&root, &["commit", "--no-edit"]), "commit the merge");
    ok(w3proj(&["terrain", "check", "proj/maps/One.w3x"], &root), "no creation number twice in chapter One");
}

#[test]
fn a_number_both_sides_placed_is_renumbered_and_its_references_follow() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("renumber", true);
    let trigger = proj.join("map/triggers/Foo_Setup/Foo_Init.gui.json");
    branch(&root, "theirs", "master");
    add_unit(&proj, 10000, 300.0);
    edit(&trigger, "{\"type\":3,\"value\":\"\\\"hello\\\"\"}", "{\"type\":1,\"value\":\"gg_unit_hfoo_10000\"}");
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    add_unit(&proj, 10000, 100.0);
    commit(&root, "ours");
    let merged = git(&root, &["merge", "--no-edit", "theirs"]);
    assert!(!merged.status.success(), "a renumbering stops the merge so references can follow: {}", said(&merged));
    let doc = json(&proj.join("map/terrain/main/units.json"));
    let placed: Vec<(i64, f64)> = doc["units"].as_array().unwrap().iter().map(|u| (u["editorId"].as_i64().unwrap(), u["position"][0].as_f64().unwrap())).collect();
    assert_eq!(placed, [(2, 0.0), (10000, 100.0), (10001, 300.0)]);
    // The trigger still names the old number until the references follow.
    assert!(fs::read_to_string(&trigger).unwrap().contains("gg_unit_hfoo_10000"));
    ok(w3proj(&["merge-conflicts", "proj", "--references", "--stage"], &root), "follow the references");
    let text = fs::read_to_string(&trigger).unwrap();
    assert!(text.contains("gg_unit_hfoo_10001") && !text.contains("gg_unit_hfoo_10000"), "{text}");
    assert!(!proj.join("build/merge-conflicts.json").exists());
    ok(git(&root, &["add", "-A", "proj/map"]), "add");
    ok(git(&root, &["commit", "--no-edit"]), "commit the merge");
    ok(w3proj(&["terrain", "check", "proj"], &root), "no creation number twice");
}

/// A conflict still open holds this side's text: the merged branch's, which names the old number, comes in when it is
/// settled. Following the references before that must not count the number as done, or the merged branch's text would
/// name this side's string.
#[test]
fn references_followed_before_a_conflict_is_settled_still_reach_what_settling_brings_in() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("references-first", true);
    let (info, wts) = (proj.join("map/war3map.w3i.json"), proj.join("map/war3map.wts"));
    let change = |text: &str, name: &str| {
        let mut table = fs::read_to_string(&wts).unwrap();
        table.push_str(&format!("\r\nSTRING 900\r\n{{\r\n{text}\r\n}}\r\n"));
        fs::write(&wts, table).unwrap();
        let mut doc = json(&info);
        doc["name"] = name.into();
        write_json(&info, &doc);
    };
    branch(&root, "theirs", "master");
    change("their name", "TRIGSTR_900");
    commit(&root, "theirs");
    branch(&root, "ours", "master");
    change("our string", "Our name");
    commit(&root, "ours");
    assert!(!git(&root, &["merge", "--no-edit", "theirs"]).status.success());

    let o = w3proj(&["merge-conflicts", "proj", "--references"], &root);
    assert!(said(&o).contains("map/war3map.w3i.json") && said(&o).contains("settle"), "says what to settle first: {}", said(&o));
    let side = json(&proj.join("build/merge-conflicts.json"));
    let to = side["files"]["map/war3map.wts"]["renumbered"][0]["to"].as_u64().unwrap_or_else(|| panic!("the renumbered string is forgotten: {side}"));
    let o = w3proj(&["merge-conflicts", "proj", "--settle", "map/war3map.w3i.json", "--theirs"], &root);
    assert!(said(&o).contains("settled: map/war3map.w3i.json"), "{}", said(&o));
    ok(w3proj(&["merge-conflicts", "proj", "--references"], &root), "follow the references again");
    assert_eq!(json(&info)["name"], format!("TRIGSTR_{to}"), "the name is the merged branch's string");
    assert!(!proj.join("build/merge-conflicts.json").exists());
}

/// Two branches off `master` that give the map another name each (`theirs`, `ours`, the last checked out).
fn two_names(root: &Path, proj: &Path) -> PathBuf {
    let info = proj.join("map/war3map.w3i.json");
    for name in ["theirs", "ours"] {
        branch(root, name, "master");
        rename_map(&info, name);
        commit(root, name);
    }
    info
}

fn rename_map(info: &Path, name: &str) {
    let mut doc = json(info);
    doc["name"] = name.into();
    write_json(info, &doc);
}

/// What `w3proj merge-conflicts` lists as open.
fn open(root: &Path) -> String {
    String::from_utf8_lossy(&w3proj(&["merge-conflicts", "proj"], root).stdout).into_owned()
}

#[test]
fn an_aborted_merges_conflicts_are_gone() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("abort", true);
    let info = two_names(&root, &proj);
    let settle = || w3proj(&["merge-conflicts", "proj", "--settle", "map/war3map.w3i.json#name", "--theirs"], &root);
    for (start, abort) in [(["merge", "theirs"], ["merge", "--abort"]), (["cherry-pick", "theirs"], ["cherry-pick", "--abort"]), (["rebase", "theirs"], ["rebase", "--abort"])] {
        assert!(!git(&root, &start).status.success(), "{start:?}");
        assert!(open(&root).contains("w3i.json#name"), "{start:?} in progress: listed");
        ok(git(&root, &abort), "abort");
        assert!(!settle().status.success(), "{abort:?}: nothing to settle");
        assert_eq!(json(&info)["name"], "ours", "{abort:?}: the file stays the branch's");
        assert!(open(&root).contains("no merge conflicts are open"), "{abort:?}: {}", open(&root));
        // An edit afterwards doesn't bring them back.
        let before = fs::read(&info).unwrap();
        rename_map(&info, "edited");
        assert!(open(&root).contains("no merge conflicts are open"), "{abort:?}, then an edit");
        fs::write(&info, before).unwrap();
    }
    // Aborted with nobody looking, then another branch merged: only that merge's conflicts.
    assert!(!git(&root, &["merge", "theirs"]).status.success());
    ok(git(&root, &["merge", "--abort"]), "abort");
    branch(&root, "other", "master");
    let hfoo = proj.join("map/objects/units/original/hfoo.json");
    edit(&hfoo, "ground,enemies", "air");
    commit(&root, "other");
    ok(git(&root, &["checkout", "-q", "ours"]), "checkout");
    edit(&hfoo, "ground,enemies", "ground");
    commit(&root, "ours too");
    assert!(!git(&root, &["merge", "other"]).status.success());
    let listed = open(&root);
    assert!(listed.contains("hfoo.json#") && !listed.contains("w3i.json"), "{listed}");
}

/// What isn't abandoned stays listed: a squash (git records no merge in progress) and a merge committed as it was left.
#[test]
fn a_squash_and_a_merge_committed_unsettled_keep_their_conflicts() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("keep", true);
    let info = two_names(&root, &proj);
    assert!(!git(&root, &["merge", "--squash", "theirs"]).status.success());
    assert!(open(&root).contains("w3i.json#name"), "a squash");
    ok(git(&root, &["reset", "-q", "--hard"]), "reset");
    assert!(!git(&root, &["merge", "theirs"]).status.success());
    ok(git(&root, &["add", "-A"]), "add");
    ok(git(&root, &["commit", "-q", "--no-edit"]), "commit the merge unsettled");
    assert!(open(&root).contains("w3i.json#name"), "a committed merge");
    w3proj(&["merge-conflicts", "proj", "--settle", "map/war3map.w3i.json#name", "--theirs"], &root);
    assert_eq!(json(&info)["name"], "theirs", "still settled as theirs");
}

/// Branches that merged each other before have two merge bases, which git merges first: that merge isn't the user's.
#[test]
fn merging_the_merge_bases_leaves_no_conflict_behind() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("criss-cross", true);
    let info = two_names(&root, &proj);
    ok(git(&root, &["tag", "ours-1", "ours"]), "tag");
    for (on, with) in [("ours", "theirs"), ("theirs", "ours-1")] {
        ok(git(&root, &["checkout", "-q", on]), "checkout");
        assert!(!git(&root, &["merge", with]).status.success());
        rename_map(&info, "both");
        let _ = fs::remove_file(proj.join("build/merge-conflicts.json"));
        ok(git(&root, &["add", "-A"]), "add");
        ok(git(&root, &["commit", "-q", "--no-edit"]), "commit");
    }
    let bases = git(&root, &["merge-base", "--all", "ours", "theirs"]);
    assert_eq!(String::from_utf8_lossy(&bases.stdout).lines().count(), 2, "two merge bases");
    ok(git(&root, &["merge", "--no-edit", "ours"]), "the merge has no conflict");
    assert!(open(&root).contains("no merge conflicts are open"), "{}", open(&root));
}

/// A merge committed with conflicts open is another branch's business while that one is checked out, and there again
/// afterwards; also when the other branch is at the very commit the merge began on.
#[test]
fn switching_branches_keeps_the_other_branchs_conflicts() {
    if !have_git() {
        return;
    }
    let (_dir, root, proj) = repo("switch", true);
    let info = two_names(&root, &proj);
    ok(git(&root, &["branch", "before", "ours"]), "branch");
    let settle = || w3proj(&["merge-conflicts", "proj", "--settle", "map/war3map.w3i.json#name", "--theirs"], &root);
    assert!(!git(&root, &["merge", "theirs"]).status.success());
    ok(git(&root, &["add", "-A"]), "add");
    ok(git(&root, &["commit", "-q", "--no-edit"]), "commit the merge unsettled");
    for other in ["master", "before"] {
        ok(git(&root, &["checkout", "-q", other]), "checkout");
        assert!(open(&root).contains("no merge conflicts are open"), "{other}: {}", open(&root));
        let before = fs::read(&info).unwrap();
        assert!(!settle().status.success(), "{other}: not to settle here");
        assert_eq!(fs::read(&info).unwrap(), before, "{other}: the file stays");
        ok(git(&root, &["checkout", "-q", "ours"]), "checkout");
        assert!(open(&root).contains("w3i.json#name"), "back from {other}");
    }
    settle();
    assert_eq!(json(&info)["name"], "theirs", "settled on its own branch");
}
